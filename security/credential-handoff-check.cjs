const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {createCredentialHandoff}=require('./credential-handoff-local.cjs');
const api='http://127.0.0.1:54321',env=process.env.AMIMAPER_ISOLATED_STACK_TEST;
const denied=/HANDOFF_UNAVAILABLE/;
const create=opts=>createCredentialHandoff({api,...opts});
const sample=()=>({operationId:randomUUID(),authId:randomUUID(),target:'fixture-작업자',password:randomBytes(24).toString('hex')});
const open=(v,r,extra={})=>v.claim({...r,recipientVerified:true,...extra});
async function main(){
 delete process.env.AMIMAPER_ISOLATED_STACK_TEST;
 assert.throws(()=>create(),/ISOLATED_ONLY/);
 process.env.AMIMAPER_ISOLATED_STACK_TEST='true';
 assert.throws(()=>createCredentialHandoff({api:'https://example.com'}),/ISOLATED_ONLY/);
 assert.throws(()=>create({ttlMs:600001}),/INVALID_LIMIT/);
 const v=create({maxRecords:4});
 try{
  const a=sample(),r=v.issue(a);
  assert.equal(r.claimCode.length,64);assert.notEqual(r.claimCode,a.password);assert(!('password' in r));
  assert.throws(()=>v.issue(a),denied);
  assert.throws(()=>open(v,r,{recipientVerified:false}),denied);
  assert.throws(()=>open(v,r,{authId:randomUUID()}),denied);
  assert.throws(()=>open(v,r,{target:'other'}),denied);
  assert.throws(()=>open(v,r,{operationId:randomUUID()}),denied);
  assert.throws(()=>open(v,r,{claimCode:'0'.repeat(64)}),denied);
  // Multiple simultaneous caller attempts: JS sync state transition consumes once.
  const results=await Promise.allSettled(Array.from({length:32},()=>Promise.resolve().then(()=>open(v,r))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='fulfilled').value,a.password);
  assert(results.filter(x=>x.status==='rejected').every(x=>denied.test(x.reason.message)));
  assert.throws(()=>v.issue(a),denied);
  assert.throws(()=>open(v,r),denied);
  const audit=v.audit();assert.equal(audit[0].state,'consumed');assert.equal(audit[0].attempts,1);
  assert.deepEqual(Object.keys(audit[0]).sort(),['attempts','endedAt','expiresAt','issuedAt','operationId','state']);
  const auditJson=JSON.stringify(audit);for(const secret of [a.password,r.claimCode,a.authId,a.target])assert(!auditJson.includes(secret));
  const b=v.issue(sample());for(let i=0;i<5;i++)assert.throws(()=>open(v,b,{claimCode:'f'.repeat(64)}),denied);
  assert.throws(()=>open(v,b),denied);assert.equal(v.audit()[1].state,'attempts_exhausted');
  const c=v.issue(sample());assert.equal(v.cancel(c.operationId),true);assert.equal(v.cancel(c.operationId),false);assert.throws(()=>open(v,c),denied);
  const d=v.issue(sample());assert.throws(()=>v.issue(sample()),denied);v.close();assert.throws(()=>open(v,d),denied);assert.throws(()=>v.issue(sample()),denied);
  assert.deepEqual(v.audit().map(x=>x.state),['consumed','attempts_exhausted','cancelled','cancelled']);
 }finally{v.close();}
 const expiry=create({ttlMs:15});try{const r=expiry.issue(sample());await new Promise(r=>setTimeout(r,40));assert.throws(()=>open(expiry,r),denied);assert.equal(expiry.audit()[0].state,'expired');}finally{expiry.close();}
 const restart=create();const second=create();try{const r=restart.issue(sample());restart.close();assert.throws(()=>open(second,r),denied);}finally{restart.close();second.close();}
 console.log('PASS local one-time handoff: identity binding, 32 concurrent claims, replay, expiry, attempt cap, cancellation, bounded audit and restart denial');
}
main().catch(e=>{console.error('Credential handoff fixture failed:',e.code||e.name);process.exitCode=1;}).finally(()=>{if(env===undefined)delete process.env.AMIMAPER_ISOLATED_STACK_TEST;else process.env.AMIMAPER_ISOLATED_STACK_TEST=env;});
