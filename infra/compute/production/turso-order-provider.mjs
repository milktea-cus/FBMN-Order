// Existing Turso platform authorization; only Order and its recovery copies.
const target='fbmn-order',host='-milktea.aws-ap-southeast-1.turso.io';
const need=(ok,code)=>{if(!ok)throw Error(code);};
export async function orderProvider(token,request=fetch){
 need(typeof token==='string'&&token.length>=16&&token.length<=8192&&token===token.trim()&&!/[\x00-\x20\x7f]/.test(token),'turso_credential_missing');
 const base='https://api.turso.tech/v1/organizations/milktea/databases';
 const backupName=n=>typeof n==='string'&&/^fbmn-order-(?:cat|invite)-backup-[0-9]{1,20}$/.test(n);
 const allowed=n=>n===target||backupName(n);
 async function call(path,method='GET',body){
  const r=await request(base+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  need(r.ok,'turso_provider_failed');return r.json();
 }
 async function info(name){
  need(allowed(name),'turso_target_mismatch');
  const db=(await call('/'+name)).database,group=db?.group??db?.Group,hostname=db?.Hostname??db?.hostname;
  need((db?.Name??db?.name)===name&&hostname===name+host&&typeof group==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(group),'turso_target_mismatch');
  return {name,hostname,group};
 }
 async function jwt(name,readOnly){
  need(allowed(name)&&(readOnly===true||name===target&&readOnly===false),'turso_target_mismatch');
  const value=(await call('/'+name+'/auth/tokens?expiration=1h&authorization='+(readOnly?'read-only':'full-access'),'POST',{})).jwt;
  need(typeof value==='string'&&value.length<=8192&&/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value),'turso_token_invalid');
  return value;
 }
 async function backup(name,source){
  need(backupName(name)&&source.name===target&&source.hostname===target+host,'turso_target_mismatch');
  await call('','POST',{name,group:source.group,seed:{type:'database',name:target}});
  const copy=await info(name);need(copy.group===source.group,'turso_backup_mismatch');return copy;
 }
 return {info,jwt,backup};
}
