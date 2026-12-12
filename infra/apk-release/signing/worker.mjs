import {authorize,claimsAllowed,bytes64,JWKS_SNAPSHOT_KEY,JWKS_MAX_BYTES} from './oidc.mjs';
import {validPolicy,verifyBinding,signerFingerprint} from './instance-policy.mjs';
import {publicAdminRelease,adminRelease,customerBundle} from './publication.mjs';
const HASH=/^[a-f0-9]{64}$/;
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=bytes=>btoa(String.fromCharCode(...bytes));
const signingKey=ch=>'_private/signing/'+ch+'.json';
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const createOnly=()=>({etagDoesNotMatch:'*'});
async function boundedJson(req,max){
 const len=Number(req.headers.get('content-length'));
 if(!Number.isSafeInteger(len)||len<1||len>max)throw Error('invalid length');
 const reader=req.body?.getReader();if(!reader)throw Error('missing body');
 const data=new Uint8Array(len);let offset=0;
 try{for(;;){const r=await reader.read();if(r.done)break;if(offset+r.value.length>len){await reader.cancel();throw Error('oversized body');}data.set(r.value,offset);offset+=r.value.length;}
 if(offset!==len)throw Error('length mismatch');return JSON.parse(dec.decode(data));}finally{reader.releaseLock();}
}
async function wrappingKey(env,policy){
 const secret=await env.SIGNER_WRAP_KEY.get();
 if(!validPolicy(policy)||typeof secret!=='string'||!HASH.test(secret))throw Error('wrap config');
 return crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),s=>parseInt(s,16)),'AES-GCM',false,['encrypt','decrypt']);
}
function validSigning(s) {
  return s && typeof s.p12 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(s.p12) &&
    s.p12.length <= 40000 && typeof s.password === 'string' && /^[a-f0-9]{48}$/.test(s.password) &&
    typeof s.signerSha256 === 'string' && HASH.test(s.signerSha256);
}
const aad=(policy,ch)=>enc.encode(policy.instanceId+':'+policy.repository.id+':'+signingKey(ch));
async function readSigningRecord(bucket,ch,policy){
 const obj=await bucket.get(signingKey(ch));
 if(!obj)return null;
 if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>100000)throw Error('signing record size');
 const text=await obj.text(), record=JSON.parse(text);
 if(record.schema!==1||record.instanceId!==policy.instanceId||typeof record.iv!=='string'||
    typeof record.ciphertext!=='string'||bytes64(record.iv).length!==12)throw Error('signing record shape');
 return {text,record};
}
async function copySigner(bucket,ch,text,policy){
 const put=await bucket.put(signingKey(ch),text,{onlyIf:createOnly()});
 if(!put){
  const found=await readSigningRecord(bucket,ch,policy);
  if(found?.text!==text)throw Error('signing conflict');
 }
}
async function loadSigning(bucket,env,ch,policy,repair=false){
 const backup=env.SIGNING_BACKUP;
 let [a,b]=await Promise.all([readSigningRecord(bucket,ch,policy),readSigningRecord(backup,ch,policy)]);
 if(!a&&!b){if(await bucket.head(ch+'/latest.json'))throw Error('existing release without signer');return null;}
 if(a&&b&&a.text!==b.text)throw Error('signing copies disagree');
 const {text,record}=a??b;
 const key=await wrappingKey(env,policy);
 const value=JSON.parse(dec.decode(await crypto.subtle.decrypt(
   {name:'AES-GCM',iv:bytes64(record.iv),additionalData:aad(policy,ch)},key,bytes64(record.ciphertext))));
 if(!validSigning(value)||(policy.mode!=='bootstrap'&&value.signerSha256!==signerFingerprint(policy)))throw Error('invalid signing record');
 // A crash after one immutable write never generates a second key. Repair
 // only during bootstrap after authenticating/decrypting the existing record.
 if(!a||!b){
  if(!repair)throw Error('signing backup missing');
  if(!a)await copySigner(bucket,ch,text,policy);
  if(!b)await copySigner(backup,ch,text,policy);
  [a,b]=await Promise.all([readSigningRecord(bucket,ch,policy),readSigningRecord(backup,ch,policy)]);
  if(a?.text!==text||b?.text!==text)throw Error('signing backup unverified');
 }
 return value;
}
async function initSigning(req,bucket,env,ch,policy){
 if(await bucket.head(signingKey(ch))||await env.SIGNING_BACKUP.head(signingKey(ch))||await bucket.head(ch+'/latest.json'))
   return error(409,'signing_already_initialized');
 const s=await boundedJson(req,50000);
 if(!validSigning(s))return error(400,'invalid_signing');
 const key=await wrappingKey(env,policy),iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(policy,ch)},key,
   enc.encode(JSON.stringify({p12:s.p12,password:s.password,signerSha256:s.signerSha256})));
 const text=JSON.stringify({schema:1,instanceId:policy.instanceId,iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))});
 // The independent backup is written create-only first, then mirrored to the
 // release bucket. No public route exposes either record, even encrypted.
 const saved=await env.SIGNING_BACKUP.put(signingKey(ch),text,{onlyIf:createOnly()});
 if(!saved)return error(409,'signing_already_initialized');
 await copySigner(bucket,ch,text,policy);
 const restored=await loadSigning(bucket,env,ch,policy);
 if(restored?.signerSha256!==s.signerSha256)throw Error('signing readback');
 return json({signerSha256:s.signerSha256},201);
}

async function readSnapshot(bucket){
 const o=await bucket.get(JWKS_SNAPSHOT_KEY);
 if(!o)return null;
 if(!Number.isSafeInteger(o.size)||o.size<1||o.size>JWKS_MAX_BYTES)throw Error('invalid snapshot size');
 return o.json();
}
export function handler(config,auth=authorize){
 const policy=validPolicy(config)?structuredClone(config):null;
 return async(req,env)=>{
 try{
  if(!policy)return error(503,'not_configured');
  const u=new URL(req.url),bucket=env.RELEASES,backup=env.SIGNING_BACKUP,ch=policy.channel;
  const apkChannel=ch==='admin'||ch==='customer-app';
  const publicRead=apkChannel&&['publish','serve'].includes(policy.mode)&&['GET','HEAD'].includes(req.method)&&new RegExp('^/v1/apps/'+ch+'/(?:latest|install\\.apk|download/\\d+\\.apk);
  if(u.origin!==policy.origin||(!publicRead&&u.search))return error(403,'wrong_origin');
  if(!await verifyBinding(bucket,policy,'release'))return error(503,'wrong_binding');
  if(req.method==='GET'&&u.pathname==='/health')return json({ok:true});
  if(publicRead)return await publicAdminRelease(req,bucket,policy);
  if(!['bootstrap','prepare','publish'].includes(policy.mode))return error(403,'bootstrap_disabled');
  if(!await verifyBinding(backup,policy,'backup'))return error(503,'wrong_backup_binding');
  const verify=u.pathname==='/internal/v1/verify'&&req.method==='GET';
  const signing=u.pathname==='/internal/v1/'+ch+'/signing';
  const publishing=apkChannel&&policy.mode==='publish'&&new RegExp('^/internal/v1/'+ch+'/releases/\\d+/(?:apk|promote|state)
  const bundle=ch==='customer-upload'&&policy.mode==='prepare'&&/^\/internal\/v1\/customer-upload\/bundles\/\d+\/(?:aab|state)$/.test(u.pathname);
  if(!verify&&!signing&&!publishing&&!bundle)return error(404,'not_found');
  let reason='unauthorized';
  const claims=await auth(req,undefined,r=>{reason=r;},{policy,loadSnapshot:()=>readSnapshot(bucket)});
  if(!claimsAllowed(claims,policy))return json({error:'unauthorized',stage:reason},401);
  if(verify){
   await wrappingKey(env,policy);
   return json({ok:true,channel:ch,sourceSha:policy.sourceSha,mode:policy.mode,wrapKeysReady:true,
   signerSha256:policy.mode==='bootstrap'?null:signerFingerprint(policy),
   signingInitialized:!!await bucket.head(signingKey(ch)),backupInitialized:!!await backup.head(signingKey(ch))});
  }
  if(signing){
   if(req.method==='GET'){const s=await loadSigning(bucket,env,ch,policy,policy.mode==='bootstrap');return s?json(s):error(404,'signing_missing');}
   if(req.method==='PUT')return policy.mode==='bootstrap'?await initSigning(req,bucket,env,ch,policy):error(403,'bootstrap_disabled');
   return error(405,'method_not_allowed');
  }
  // No release write without matching, decryptable primary and backup keys.
  const restored=await loadSigning(bucket,env,ch,policy,false);
  if(!restored)return error(503,'signing_missing');
  return publishing?await adminRelease(req,bucket,claims,policy):await customerBundle(req,bucket,claims,policy);
 }catch{return error(500,'signing_operation_failed');}
 };
}
export default {fetch(req,env){
 try{if(typeof env.FBMN_SIGNER_POLICY!=='string'||env.FBMN_SIGNER_POLICY.length>8192)return error(503,'not_configured');
 return handler(JSON.parse(env.FBMN_SIGNER_POLICY))(req,env);}catch{return error(503,'not_configured');}
}};
).test(u.pathname);
  if(u.origin!==policy.origin||(!publicRead&&u.search))return error(403,'wrong_origin');
  if(!await verifyBinding(bucket,policy,'release'))return error(503,'wrong_binding');
  if(req.method==='GET'&&u.pathname==='/health')return json({ok:true});
  if(publicRead)return await publicAdminRelease(req,bucket,policy);
  if(!['bootstrap','prepare','publish'].includes(policy.mode))return error(403,'bootstrap_disabled');
  if(!await verifyBinding(backup,policy,'backup'))return error(503,'wrong_backup_binding');
  const verify=u.pathname==='/internal/v1/verify'&&req.method==='GET';
  const signing=u.pathname==='/internal/v1/'+ch+'/signing';
  const publishing=ch==='admin'&&policy.mode==='publish'&&/^\/internal\/v1\/admin\/releases\/\d+\/(?:apk|promote|state)$/.test(u.pathname);
  const bundle=ch==='customer-upload'&&policy.mode==='prepare'&&/^\/internal\/v1\/customer-upload\/bundles\/\d+\/(?:aab|state)$/.test(u.pathname);
  if(!verify&&!signing&&!publishing&&!bundle)return error(404,'not_found');
  let reason='unauthorized';
  const claims=await auth(req,undefined,r=>{reason=r;},{policy,loadSnapshot:()=>readSnapshot(bucket)});
  if(!claimsAllowed(claims,policy))return json({error:'unauthorized',stage:reason},401);
  if(verify){
   await wrappingKey(env,policy);
   return json({ok:true,channel:ch,sourceSha:policy.sourceSha,mode:policy.mode,wrapKeysReady:true,
   signerSha256:policy.mode==='bootstrap'?null:signerFingerprint(policy),
   signingInitialized:!!await bucket.head(signingKey(ch)),backupInitialized:!!await backup.head(signingKey(ch))});
  }
  if(signing){
   if(req.method==='GET'){const s=await loadSigning(bucket,env,ch,policy,policy.mode==='bootstrap');return s?json(s):error(404,'signing_missing');}
   if(req.method==='PUT')return policy.mode==='bootstrap'?await initSigning(req,bucket,env,ch,policy):error(403,'bootstrap_disabled');
   return error(405,'method_not_allowed');
  }
  // No release write without matching, decryptable primary and backup keys.
  const restored=await loadSigning(bucket,env,ch,policy,false);
  if(!restored)return error(503,'signing_missing');
  return publishing?await adminRelease(req,bucket,claims,policy):await customerBundle(req,bucket,claims,policy);
 }catch{return error(500,'signing_operation_failed');}
 };
}
export default {fetch(req,env){
 try{if(typeof env.FBMN_SIGNER_POLICY!=='string'||env.FBMN_SIGNER_POLICY.length>8192)return error(503,'not_configured');
 return handler(JSON.parse(env.FBMN_SIGNER_POLICY))(req,env);}catch{return error(503,'not_configured');}
}};
).test(u.pathname);
  const bundle=ch==='customer-upload'&&policy.mode==='prepare'&&/^\/internal\/v1\/customer-upload\/bundles\/\d+\/(?:aab|state)$/.test(u.pathname);
  if(!verify&&!signing&&!publishing&&!bundle)return error(404,'not_found');
  let reason='unauthorized';
  const claims=await auth(req,undefined,r=>{reason=r;},{policy,loadSnapshot:()=>readSnapshot(bucket)});
  if(!claimsAllowed(claims,policy))return json({error:'unauthorized',stage:reason},401);
  if(verify){
   await wrappingKey(env,policy);
   return json({ok:true,channel:ch,sourceSha:policy.sourceSha,mode:policy.mode,wrapKeysReady:true,
   signerSha256:policy.mode==='bootstrap'?null:signerFingerprint(policy),
   signingInitialized:!!await bucket.head(signingKey(ch)),backupInitialized:!!await backup.head(signingKey(ch))});
  }
  if(signing){
   if(req.method==='GET'){const s=await loadSigning(bucket,env,ch,policy,policy.mode==='bootstrap');return s?json(s):error(404,'signing_missing');}
   if(req.method==='PUT')return policy.mode==='bootstrap'?await initSigning(req,bucket,env,ch,policy):error(403,'bootstrap_disabled');
   return error(405,'method_not_allowed');
  }
  // No release write without matching, decryptable primary and backup keys.
  const restored=await loadSigning(bucket,env,ch,policy,false);
  if(!restored)return error(503,'signing_missing');
  return publishing?await adminRelease(req,bucket,claims,policy):await customerBundle(req,bucket,claims,policy);
 }catch{return error(500,'signing_operation_failed');}
 };
}
export default {fetch(req,env){
 try{if(typeof env.FBMN_SIGNER_POLICY!=='string'||env.FBMN_SIGNER_POLICY.length>8192)return error(503,'not_configured');
 return handler(JSON.parse(env.FBMN_SIGNER_POLICY))(req,env);}catch{return error(503,'not_configured');}
}};
).test(u.pathname);
  if(u.origin!==policy.origin||(!publicRead&&u.search))return error(403,'wrong_origin');
  if(!await verifyBinding(bucket,policy,'release'))return error(503,'wrong_binding');
  if(req.method==='GET'&&u.pathname==='/health')return json({ok:true});
  if(publicRead)return await publicAdminRelease(req,bucket,policy);
  if(!['bootstrap','prepare','publish'].includes(policy.mode))return error(403,'bootstrap_disabled');
  if(!await verifyBinding(backup,policy,'backup'))return error(503,'wrong_backup_binding');
  const verify=u.pathname==='/internal/v1/verify'&&req.method==='GET';
  const signing=u.pathname==='/internal/v1/'+ch+'/signing';
  const publishing=ch==='admin'&&policy.mode==='publish'&&/^\/internal\/v1\/admin\/releases\/\d+\/(?:apk|promote|state)$/.test(u.pathname);
  const bundle=ch==='customer-upload'&&policy.mode==='prepare'&&/^\/internal\/v1\/customer-upload\/bundles\/\d+\/(?:aab|state)$/.test(u.pathname);
  if(!verify&&!signing&&!publishing&&!bundle)return error(404,'not_found');
  let reason='unauthorized';
  const claims=await auth(req,undefined,r=>{reason=r;},{policy,loadSnapshot:()=>readSnapshot(bucket)});
  if(!claimsAllowed(claims,policy))return json({error:'unauthorized',stage:reason},401);
  if(verify){
   await wrappingKey(env,policy);
   return json({ok:true,channel:ch,sourceSha:policy.sourceSha,mode:policy.mode,wrapKeysReady:true,
   signerSha256:policy.mode==='bootstrap'?null:signerFingerprint(policy),
   signingInitialized:!!await bucket.head(signingKey(ch)),backupInitialized:!!await backup.head(signingKey(ch))});
  }
  if(signing){
   if(req.method==='GET'){const s=await loadSigning(bucket,env,ch,policy,policy.mode==='bootstrap');return s?json(s):error(404,'signing_missing');}
   if(req.method==='PUT')return policy.mode==='bootstrap'?await initSigning(req,bucket,env,ch,policy):error(403,'bootstrap_disabled');
   return error(405,'method_not_allowed');
  }
  // No release write without matching, decryptable primary and backup keys.
  const restored=await loadSigning(bucket,env,ch,policy,false);
  if(!restored)return error(503,'signing_missing');
  return publishing?await adminRelease(req,bucket,claims,policy):await customerBundle(req,bucket,claims,policy);
 }catch{return error(500,'signing_operation_failed');}
 };
}
export default {fetch(req,env){
 try{if(typeof env.FBMN_SIGNER_POLICY!=='string'||env.FBMN_SIGNER_POLICY.length>8192)return error(503,'not_configured');
 return handler(JSON.parse(env.FBMN_SIGNER_POLICY))(req,env);}catch{return error(503,'not_configured');}
}};
