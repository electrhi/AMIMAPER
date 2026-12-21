import os, subprocess, time
assert os.environ["PGHOST"] == "127.0.0.1" and os.environ["PGDATABASE"] == "amimaper_fixture"
def run(sql):
    return subprocess.check_output(["psql","-XAt","-v","ON_ERROR_STOP=1","-c",sql],text=True).strip()
def session(name,sql):
    return subprocess.Popen(["psql","-XAt","-v","ON_ERROR_STOP=1","-c",sql],env={**os.environ,"PGAPPNAME":name},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
def wait_for(sql):
    for _ in range(100):
        if run(sql)=="t": return
        time.sleep(.05)
    raise AssertionError("Expected session state not observed")
def finish(p):
    out,err=p.communicate(timeout=20)
    assert p.returncode==0,(out,err)
    return out
rows='[{"meter_id":"003","address":"신규","no_coord":false,"lat":36,"lng":127}]'
def seed():
    run("INSERT INTO storage.objects VALUES ('excels','a.xlsx');")
    run(f"SELECT public.amimaper_publish_generation('a.xlsx',public.amimaper_begin_inventory('a.xlsx'),'{rows}');")
actor="SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);"
save="SELECT * FROM public.amimaper_save_status('a.xlsx','[{\"meter_id\":\"003\",\"address\":\"신규\",\"lat\":36,\"lng\":127}]','완료',false);"
deny="""DO $$ BEGIN BEGIN """+save.replace("SELECT * FROM","PERFORM")+""" EXCEPTION WHEN insufficient_privilege THEN RETURN; END; RAISE EXCEPTION 'Stale save accepted'; END $$;"""
seed()
a=session("fixture_storage","BEGIN; UPDATE storage.objects SET name=name WHERE bucket_id='excels' AND name='a.xlsx'; SELECT pg_sleep(4); COMMIT;")
try:
    wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='fixture_storage' AND wait_event='PgSleep')")
    b=session("fixture_save",actor+deny)
    wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='fixture_save' AND wait_event_type='Lock')")
    finish(a);finish(b)
finally:
    if a.poll() is None: a.kill()
print("PASS concurrent Storage commit blocks stale status save")
run(f"SELECT public.amimaper_publish_generation('a.xlsx',public.amimaper_begin_inventory('a.xlsx'),'{rows}');")
a=session("fixture_storage","BEGIN; UPDATE storage.objects SET name=name WHERE bucket_id='excels' AND name='a.xlsx'; SELECT pg_sleep(4); ROLLBACK;")
try:
    wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='fixture_storage' AND wait_event='PgSleep')")
    b=session("fixture_save",actor+save)
    wait_for("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='fixture_save' AND wait_event_type='Lock')")
    finish(a);finish(b)
finally:
    if a.poll() is None: a.kill()
assert run("SELECT status FROM public.meters WHERE data_file='a.xlsx' AND meter_id='003'")=="완료"
print("PASS concurrent Storage rollback permits valid status save")
