// Separate provider-controlled signer and release roles, preserving existing bucket markers.
const targets=Object.freeze({
  "admin": {
    "instanceId": "fbmn-order",
    "applicationId": "vn.fbmn.sales",
    "bucket": "fbmn-order-admin-releases",
    "backupBucket": "fbmn-order-admin-signing-backup",
    "worker": "fbmn-order-admin-release",
    "origin": "https://fbmn-order-admin-release.milktea-cus.workers.dev",
    "secretName": "ADMIN_WRAP_KEY"
  },
  "customer-upload": {
    "instanceId": "fbmn-customer",
    "applicationId": "vn.fbmn.order",
    "bucket": "fbmn-customer-upload-signing",
    "backupBucket": "fbmn-customer-upload-signing-backup",
    "worker": "fbmn-customer-upload-signing",
    "origin": "https://fbmn-customer-upload-signing.milktea-cus.workers.dev",
    "secretName": "FBMN_CUSTOMER_UPLOAD_WRAP_KEY"
  },
  "customer-app": {
    "instanceId": "fbmn-customer",
    "applicationId": "vn.fbmn.order",
    "bucket": "fbmn-customer-app-signing",
    "backupBucket": "fbmn-customer-app-signing-backup",
    "worker": "fbmn-customer-app-signing",
    "origin": "https://fbmn-customer-app-signing.milktea-cus.workers.dev",
    "secretName": "FBMN_CUSTOMER_APP_WRAP_KEY"
  }
});
export const signerFingerprints=Object.freeze({"admin":"0f0fd963464a8c92f95d112009e5005e0cd41119d4476327761e088a04d5e177","customer-upload":"725bd199072050fceca64d231ca7cba250b7c6087aa663fa685652d587cf9741","customer-app":"35d42ec9d2e7d0269c743f8ea8c0bdc27a7e15848ed53ad6b137c0d0e37585df"});
export const signerFingerprint=p=>signerFingerprints[p?.channel]??null;
const repo=Object.freeze({"fullName":"milktea-cus/FBMN-Order","id":1487165614,"ownerId":301684921,"ownerType":"User","releaseActorId":301684921});
const accountId='e29ec156139b3750d875a9c45ed477ec';
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export const INSTANCE_MARKER='_private/fbmn-instance.json';
export function validPolicy(p){
 if(!p||!Object.hasOwn(targets,p.channel))return false;
 const t=targets[p.channel],fields=['schemaVersion','channel','repository','environment','accountId','sourceSha','mode','authorizedRunId',...Object.keys(t)];
 const active=['bootstrap','prepare','publish'].includes(p.mode);
 if(active?(typeof p.authorizedRunId!=='string'||!(/^[1-9][0-9]{0,19}$/).test(p.authorizedRunId)):p.authorizedRunId!==null)return false;
 return exact(p,fields)&&p.schemaVersion===1&&p.accountId===accountId&&p.environment==='fbmn-instance-production'&&
 /^[a-f0-9]{40}$/.test(p.sourceSha??'')&&(p.channel==='admin'?['disabled','bootstrap','prepare','publish','serve']:p.channel==='customer-app'?['disabled','prepare','publish','serve']:['disabled','bootstrap','prepare']).includes(p.mode)&&
 exact(p.repository,Object.keys(repo))&&Object.entries(repo).every(([k,v])=>p.repository[k]===v)&&
 Object.entries(t).every(([k,v])=>p[k]===v);
}
export function audience(p,event){
 return validPolicy(p)&&['bootstrap','prepare','publish'].includes(p.mode)&&event==='issue_comment'
  ?'fbmn-order-signer-v1:1487165614:'+p.channel+(p.mode==='bootstrap'?'':':'+p.mode):null;
}
export function marker(p,role){
 if(!validPolicy(p)||!['release','backup'].includes(role))throw Error('invalid policy');
 return {schemaVersion:1,instanceId:p.instanceId,repositoryId:p.repository.id,ownerId:p.repository.ownerId,accountId:p.accountId,
 bucket:role==='release'?p.bucket:p.backupBucket,worker:p.worker,origin:p.origin,applicationId:p.applicationId,role};
}
export async function verifyBinding(bucket,p,role){
 if(!bucket||!validPolicy(p))return false;
 const o=await bucket.get(INSTANCE_MARKER);
 if(!o||!Number.isSafeInteger(o.size)||o.size<1||o.size>4096)return false;
 try{const found=await o.json(),expected=marker(p,role);return exact(found,Object.keys(expected))&&Object.entries(expected).every(([k,v])=>found[k]===v);}catch{return false;}
}
