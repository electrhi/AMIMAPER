// Isolated, trusted-process handoff. Not a public endpoint or identity verifier.
const {randomBytes,createHash,createCipheriv,createDecipheriv,timingSafeEqual}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=b=>createHash('sha256').update(b).digest();
const validTarget=v=>typeof v==='string'&&v===v.trim()&&Buffer.byteLength(v)>=1&&Buffer.byteLength(v)<=64&&!/[\u0000-\u001f\u007f-\u009f]/u.test(v);
function createCredentialHandoff({api,ttlMs=600000,maxRecords=256}={}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=='true'||api!=='http://127.0.0.1:54321')throw Error('ISOLATED_ONLY');
 if(!Number.isInteger(ttlMs)||ttlMs<1||ttlMs>600000||!Number.isInteger(maxRecords)||maxRecords<1||maxRecords>256)throw Error('INVALID_LIMIT');
 const records=new Map();let closed=false;
 const aad=r=>Buffer.from(JSON.stringify([1,r.operationId,r.authId,r.target]));
 const retire=(r,state)=>{
  if(r.state!=='pending')return;
  clearTimeout(r.timer);r.timer=null;
  for(const k of ['ciphertext','iv','tag','proof']){r[k]?.fill(0);r[k]=null;}
  r.state=state;r.endedAt=Date.now();
 };
 const expire=r=>{if(r.state==='pending'&&performance.now()>=r.deadline)retire(r,'expired');};
 const assertAvailable=operationId=>{
  if(closed||typeof operationId!=='string'||!uuid.test(operationId)||records.has(operationId)||records.size>=maxRecords)throw Error('HANDOFF_UNAVAILABLE');
 };
 function issue({operationId,authId,target,password}){
  assertAvailable(operationId);
  if(typeof authId!=='string'||!uuid.test(authId)||!validTarget(target)||typeof password!=='string'||!/^[0-9a-f]{48}$/.test(password))throw Error('INVALID_HANDOFF');
  const key=randomBytes(32),plain=Buffer.from(password,'utf8');
  try{
   const r={operationId,authId,target,state:'pending',issuedAt:Date.now(),attempts:0,iv:randomBytes(12),proof:digest(key)};
   r.expiresAt=r.issuedAt+ttlMs;r.deadline=performance.now()+ttlMs;
   const cipher=createCipheriv('aes-256-gcm',key,r.iv,{authTagLength:16});
   cipher.setAAD(aad(r));r.ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);r.tag=cipher.getAuthTag();
   const claimCode=key.toString('hex');
   records.set(operationId,r);
   r.timer=setTimeout(()=>retire(r,'expired'),ttlMs);r.timer.unref();
   return Object.freeze({operationId,authId,target,claimCode,expiresAt:r.expiresAt});
  }finally{key.fill(0);plain.fill(0);}
 }
 function claim({operationId,authId,target,claimCode,recipientVerified}={}){
  const denied=()=>{throw Error('HANDOFF_UNAVAILABLE');};
  if(closed||recipientVerified!==true||typeof operationId!=='string'||typeof claimCode!=='string'||!/^[0-9a-f]{64}$/.test(claimCode))return denied();
  const r=records.get(operationId);if(!r)return denied();expire(r);
  if(r.state!=='pending'||r.authId!==authId||r.target!==target)return denied();
  const key=Buffer.from(claimCode,'hex'),proof=digest(key);let plain;
  try{
   if(!timingSafeEqual(proof,r.proof)){
    r.attempts++;if(r.attempts>=5)retire(r,'attempts_exhausted');return denied();
   }
   // Synchronous consumption before decryption/return: no await or replay
   // window. A lost result never reopens the record.
   const {ciphertext,iv,tag}=r;r.ciphertext=r.iv=r.tag=null;retire(r,'consumed');
   let chunk,tail;
   try{
    const decipher=createDecipheriv('aes-256-gcm',key,iv,{authTagLength:16});
    decipher.setAAD(aad(r));decipher.setAuthTag(tag);
    chunk=decipher.update(ciphertext);tail=decipher.final();plain=Buffer.concat([chunk,tail]);return plain.toString('utf8');
   }catch{r.state='failed';r.endedAt=Date.now();return denied();}
   finally{chunk?.fill(0);tail?.fill(0);ciphertext.fill(0);iv.fill(0);tag.fill(0);}
  }finally{key.fill(0);proof.fill(0);plain?.fill(0);}
 }
 function cancel(operationId){const r=records.get(operationId);if(!r)return false;expire(r);if(r.state!=='pending')return false;retire(r,'cancelled');return true;}
 function audit(){return [...records.values()].map(r=>{expire(r);return {operationId:r.operationId,state:r.state,issuedAt:r.issuedAt,expiresAt:r.expiresAt,endedAt:r.endedAt??null,attempts:r.attempts};});}
 function close(){closed=true;for(const r of records.values())retire(r,'cancelled');}
 return Object.freeze({assertAvailable,issue,claim,cancel,audit,close});
}
// Preserve the old server-only primitive and all existing callers. New
// issuance returns only a one-time claim descriptor to the trusted operator.
async function provisionLocalWorkerForHandoff({api,caller,service,handoff},{target,operationId}){
 if(process.env.AMIMAPER_ISOLATED_STACK_TEST!=='true'||api!=='http://127.0.0.1:54321')throw Error('ISOLATED_ONLY');
 handoff.assertAvailable(operationId);
 const issued=await require('./auth-provision-local-candidate.cjs').provisionLocalWorker({api,caller,service},{target,operationId});
 try{return await handoff.issue({...issued,target,purpose:'worker_provision'});}catch{throw Error('HANDOFF_PENDING_REVIEW');}
}
module.exports={createCredentialHandoff,provisionLocalWorkerForHandoff};
