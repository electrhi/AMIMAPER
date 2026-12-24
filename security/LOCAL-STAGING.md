# Local security staging (not production)

Use a separate checkout, Docker Engine and Supabase CLI. No production credentials or customer data.
Run `supabase --help`, `supabase init --help`, `supabase start --help`, `supabase status --help` first.
From this checkout run `supabase init` if no config exists, then `supabase start` and `supabase status`.
Do not run supabase link, db push, or use a remote DB URL.
The local stack is not yet a replica of AMIMAPER: schema, constraints, triggers, views, storage policies and realtime publication must be recreated and tested before running the app.
Use synthetic accounts and Excel/GeoCache files only.
Set VITE_SUPABASE_URL to http://127.0.0.1:54321 (or the local API URL reported by status), VITE_SUPABASE_KEY to the local anon key, and VITE_KAKAO_JAVASCRIPT_KEY to a development key in .env.local. Never use a service key in Vite.
Run npm install, npm run build, npm run dev -- --host 127.0.0.1.
Before testing ExcelOpsStudio, back up its settings and use a separate copy with local API URL and local service key. Never point destructive tests at production.
Acceptance: anonymous access denied; worker A cannot read/write worker B file; worker cannot modify own role; admin CRUD; logout and expired session; private bucket access; same-file realtime; location permissions; marker/filter/copy/masking/UI parity; ExcelOps upload/download/merge/delete using synthetic files.
This is setup guidance, not a completed migration. Do not merge or deploy as a complete security fix.
