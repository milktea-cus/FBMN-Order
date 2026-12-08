// Trusted policy comes from verified provider configuration, not request data.
// No default repo, instance, bucket, origin, package, signer or audience.
const slug=/^[a-z][a-z0-9-]{1,62}$/;
const packageId=/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,}$/;
const hash=/^[a-f0-9]{64}$/;
const legacy=/tando|tan-do|doduytan750-arch|1477542537|362975011|5ee87140bed4c1c37a2f66dfee6436eb|ik5uf7pptx22qo81b0vzfr2e/i;
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,fields)=>record(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const valid=(v,pattern)=>typeof v==='string'&&pattern.test(v)&&!legacy.test(v);
const id=v=>Number.isSafeInteger(v)&&v>0&&!legacy.test(String(v));
export const INSTANCE_MARKER='_private/fbmn-instance.json';
export function validPolicy(p){
  if(!exact(p,['schemaVersion','productionEnabled','instanceId','repository','environment',
               'applicationId','signerSha256','accountId','bucket','worker','origin'])||
     p.schemaVersion!==1||p.productionEnabled!==true||p.environment!=='fbmn-instance-production'||
     !valid(p.instanceId,slug)||!valid(p.applicationId,packageId)||
     ['vn.fbmn.order','vn.fbmn.control'].includes(p.applicationId)||
     !valid(p.signerSha256,hash)||!valid(p.accountId,/^[a-f0-9]{32}$/)||
     !valid(p.bucket,slug)||!valid(p.worker,slug)||
     !exact(p.repository,['fullName','id','ownerId','ownerType','releaseActorId'])||
     !valid(p.repository.fullName,/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)||
     !id(p.repository.id)||!id(p.repository.ownerId)||!id(p.repository.releaseActorId)||
     !['User','Organization'].includes(p.repository.ownerType)||
     (p.repository.ownerType==='User' ? p.repository.ownerId!==p.repository.releaseActorId : p.repository.ownerId===p.repository.releaseActorId)||
     !valid(p.origin,/^https:\/\/[a-z0-9.-]+$/))return false;
  try{
    const u=new URL(p.origin), labels=u.hostname.split('.');
    return u.origin===p.origin&&labels.length>=2&&labels.every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))&&
      /^[a-z]/.test(labels.at(-1))&&!['local','localhost','internal','test'].includes(labels.at(-1));
  }catch{return false;}
}
export function audience(p,event){
  if(!validPolicy(p)||!['workflow_dispatch','issue_comment'].includes(event))return null;
  return 'fbmn-admin-apk-v1:'+p.instanceId+':'+p.repository.id+':'+(event==='issue_comment'?'issue':'dispatch');
}
export function marker(p){
  if(!validPolicy(p))throw Error('invalid policy');
  const {instanceId,repository,accountId,bucket,worker,origin,applicationId,signerSha256}=p;
  return {schemaVersion:1,instanceId,repositoryId:repository.id,ownerId:repository.ownerId,
    accountId,bucket,worker,origin,applicationId,signerSha256};
}
export async function verifyBinding(bucket,p){
  if(!bucket||!validPolicy(p))return false;
  const object=await bucket.get(INSTANCE_MARKER);
  if(!object||!Number.isSafeInteger(object.size)||object.size<1||object.size>4096)return false;
  try{
    const found=await object.json(), expected=marker(p);
    return exact(found,Object.keys(expected))&&Object.keys(expected).every(k=>found[k]===expected[k]);
  }catch{return false;}
}
