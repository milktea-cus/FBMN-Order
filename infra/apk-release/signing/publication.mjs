import {validPolicy,signerFingerprint} from './instance-policy.mjs';
const HASH = /^[a-f0-9]{64}$/;
const MAX_APK = 100 * 1024 * 1024;
const NO_STORE = {'cache-control':'no-store','x-content-type-options':'nosniff'};
const dec = new TextDecoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
const json = (value,status=200) => Response.json(value,{status,headers:NO_STORE});
const error = (status,code) => json({error:code},status);
const createOnly = () => ({etagDoesNotMatch:'*'});
const validCode = n => Number.isSafeInteger(n) && n > 0 && n <= 2100000000;
const apkKey = (ch,v) => ch+'/releases/'+v+'/fbmn-'+ch+'.apk';
const historyKey = (ch,v) => ch+'/releases/'+v+'/manifest.json';
export function validateManifest(m,ch,v,policy) {
  return validPolicy(policy) && m && ch===policy.channel && ['admin','customer-app'].includes(ch) && (ch!=='customer-app'||v%2===0) && m.schema === 1 && m.app === ch && m.channel === ch &&
    m.packageName === policy.applicationId && m.signerSha256 === signerFingerprint(policy) && validCode(v) && m.versionCode === v &&
    typeof m.versionName === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?$/.test(m.versionName) &&
    m.versionName.length <= 64 && validCode(m.minSupportedVersionCode) && m.minSupportedVersionCode <= v &&
    (ch!=='customer-app'||m.minSupportedVersionCode===1) &&
    Number.isSafeInteger(m.size) && m.size > 0 && m.size <= MAX_APK &&
    typeof m.sha256 === 'string' && HASH.test(m.sha256) && typeof m.signerSha256 === 'string' && HASH.test(m.signerSha256) &&
    m.objectKey === apkKey(ch,v) && typeof m.notes === 'string' && m.notes.length >= 1 && m.notes.length <= 2000 &&
    typeof m.releasedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(m.releasedAt) &&
    Number.isFinite(Date.parse(m.releasedAt));
}
function cleanManifest(m) {
  const {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt}=m;
  return {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt};
}
async function readLatest(bucket,ch,policy) {
  const obj = await bucket.get(ch+'/latest.json');
  if (!obj) return null;
  if (!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>16384) throw Error('invalid manifest size');
  const value = await obj.json();
  if (!validateManifest(value,ch,value.versionCode,policy)) throw Error('invalid manifest');
  return {value,etag:obj.etag};
}
async function boundedJson(req,max) {
  const len = Number(req.headers.get('content-length'));
  if (!Number.isSafeInteger(len) || len <= 0 || len > max) throw Error('invalid length');
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength !== len) throw Error('length mismatch');
  return JSON.parse(dec.decode(bytes));
}
export function parseRange(value,size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1]&&!match[2])) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start) return false;
  return {offset:start,length:end-start+1};
}
function objectMatches(obj,size,sha) {
  return !!obj && obj.size === size && !!obj.checksums?.sha256 && hex(obj.checksums.sha256) === sha;
}
async function download(req,bucket,key,head,cache='no-store') {
  const h = new Headers({...NO_STORE,'cache-control':cache,'content-type':'application/vnd.android.package-archive',
    'accept-ranges':'bytes','etag':head.httpEtag,'content-disposition':'attachment; filename="'+key.split('/').at(-1)+'"'});
  const range = req.method!=='GET' || (req.headers.has('if-range') && req.headers.get('if-range')!==head.httpEtag) ? null : parseRange(req.headers.get('range'),head.size);
  if (range===false) {h.set('content-range','bytes */'+head.size);return new Response(null,{status:416,headers:h});}
  h.set('content-length',String(range?range.length:head.size));
  if(range) h.set('content-range','bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+head.size);
  const status=range?206:200;
  if(req.method==='HEAD') return new Response(null,{status,headers:h});
  const obj = await bucket.get(key,range?{range,onlyIf:{etagMatches:head.etag}}:{onlyIf:{etagMatches:head.etag}});
  if(!obj?.body) return error(409,'object_changed');
  // Workers ignores a manual Content-Length on a generic ReadableStream.
  // FixedLengthStream provides the actual length and errors on truncated/oversize bodies.
  const {readable,writable}=new FixedLengthStream(range?range.length:head.size);
  // pipeTo propagates source/length errors to the response; do not await before returning.
  void obj.body.pipeTo(writable).catch(()=>{});
  return new Response(readable,{status,headers:h});
}
// Bind an immutable signed object to the exact reviewed unsigned candidate
// and source. The same authorized release can recover after any lost response;
// a different commit, candidate, version or signer cannot adopt the object.
const candidateHash=req=>req.headers.get('x-candidate-sha256')||'';
function stageIdentity(head,claims,policy,candidate){
  return !!head && HASH.test(candidate) && Number.isSafeInteger(head.size) &&
    head.size>0 && head.size<=MAX_APK && !!head.checksums?.sha256 &&
    HASH.test(hex(head.checksums.sha256)) &&
    head.customMetadata?.sourceSha===claims.sha &&
    head.customMetadata?.candidateSha256===candidate &&
    head.customMetadata?.signerSha256===signerFingerprint(policy);
}
function sameManifest(a,b,ignoreTime=false){
  const x=cleanManifest(a),y=cleanManifest(b);
  return Object.keys(x).every(k=>(ignoreTime&&k==='releasedAt')||x[k]===y[k]);
}
async function readHistory(bucket,ch,v){
  const obj=await bucket.get(historyKey(ch,v));
  if(!obj)return null;
  if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>16384)throw Error('invalid history size');
  return await obj.json();
}
function historyMatches(history,head,ch,v,claims,policy,candidate){
  return !!history && validateManifest(history,ch,v,policy) &&
    history.sourceSha===claims.sha && history.candidateSha256===candidate &&
    typeof history.runId==='string' && /^[0-9]+$/.test(history.runId) &&
    objectMatches(head,history.size,history.sha256);
}
async function releaseState(req,bucket,ch,v,claims,policy){
  const candidate=candidateHash(req);
  if(!HASH.test(candidate))return error(400,'invalid_candidate');
  const current=await readLatest(bucket,ch,policy);
  if(current&&v<current.value.versionCode)return error(409,'non_monotonic_version');
  const head=await bucket.head(apkKey(ch,v)), history=await readHistory(bucket,ch,v);
  if(!head){
    if(history||current?.value.versionCode===v)return error(409,'release_state_conflict');
    return json({status:'missing'});
  }
  if(!stageIdentity(head,claims,policy,candidate))return error(409,'immutable_apk');
  if(history&&!historyMatches(history,head,ch,v,claims,policy,candidate))
    return error(409,'immutable_manifest');
  const published=current?.value.versionCode===v;
  if(published&&(!history||!sameManifest(current.value,history)))
    return error(409,'release_state_conflict');
  return json({status:published?'published':history?'recorded':'staged',
    size:head.size,sha256:hex(head.checksums.sha256),
    ...(history?{manifest:cleanManifest(history)}:{})});
}
async function stage(req,bucket,ch,v,claims,policy) {
  const size=Number(req.headers.get('content-length')), sha=req.headers.get('x-apk-sha256')||'', candidate=candidateHash(req);
  if (!Number.isSafeInteger(size)||size<=0||size>MAX_APK||!HASH.test(sha)||!HASH.test(candidate)||!req.body)
    return error(400,'invalid_apk');
  const current=await readLatest(bucket,ch,policy);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  const key=apkKey(ch,v), old=await bucket.head(key);
  if(old) return stageIdentity(old,claims,policy,candidate)&&objectMatches(old,size,sha)
    ?json({size,sha256:sha,alreadyStaged:true}):error(409,'immutable_apk');
  if(await readHistory(bucket,ch,v))return error(409,'release_state_conflict');
  const saved=await bucket.put(key,req.body,{onlyIf:createOnly(),sha256:sha,
    customMetadata:{sourceSha:claims.sha,candidateSha256:candidate,signerSha256:signerFingerprint(policy)},
    httpMetadata:{contentType:'application/vnd.android.package-archive'}});
  if(!saved) return error(409,'immutable_apk');
  if(!stageIdentity(saved,claims,policy,candidate)||!objectMatches(saved,size,sha))return error(409,'checksum_mismatch');
  return json({size,sha256:sha},201);
}
async function promote(req,bucket,ch,v,claims,policy) {
  const raw=await boundedJson(req,12000), candidate=candidateHash(req);
  if(!HASH.test(candidate)||!validateManifest(raw,ch,v,policy)) return error(400,'invalid_manifest');
  let m=cleanManifest(raw);
  const current=await readLatest(bucket,ch,policy);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  if(current && m.minSupportedVersionCode<current.value.minSupportedVersionCode) return error(409,'min_version_regression');
  if(current && current.value.signerSha256!==m.signerSha256)return error(409,'signer_mismatch');
  const head=await bucket.head(m.objectKey);
  if(!stageIdentity(head,claims,policy,candidate)||!objectMatches(head,m.size,m.sha256))
    return error(409,'artifact_not_verified');
  const history={...m,sourceSha:claims.sha,candidateSha256:candidate,runId:claims.run_id};
  const hk=historyKey(ch,v);
  if(!await bucket.put(hk,JSON.stringify(history),{onlyIf:createOnly()})) {
    const prior=await readHistory(bucket,ch,v);
    if(!historyMatches(prior,head,ch,v,claims,policy,candidate)||!sameManifest(prior,m,true))
      return error(409,'immutable_manifest');
    // Preserve the first immutable history's time and provenance. A retry
    // neither replaces that history nor bypasses the latest CAS.
    m=cleanManifest(prior);
  }
  const saved=await bucket.put(ch+'/latest.json',JSON.stringify(m),{onlyIf:current?{etagMatches:current.etag}:createOnly(),
    httpMetadata:{contentType:'application/json',cacheControl:'no-store'}});
  if(!saved) return error(409,'latest_conflict');
  return json(m);
}

export async function publicAdminRelease(req,bucket,policy){
 const m=/^\/v1\/apps\/(admin|customer-app)\/(latest|install\.apk|download\/(\d+)\.apk)$/.exec(new URL(req.url).pathname);
 if(!m||!['GET','HEAD'].includes(req.method)||m[1]!==policy.channel||!(['publish','serve'].includes(policy.mode)||policy.channel==='customer-app'&&policy.mode==='prepare'))return error(404,'not_found');
 const [,ch,op,ver]=m,current=await readLatest(bucket,ch,policy);
 if(!current)return error(404,'no_release');
 const latest=current.value;
 if(op==='latest')return req.method==='HEAD'?new Response(null,{headers:NO_STORE}):json({...cleanManifest(latest),downloadUrl:'/v1/apps/'+ch+'/download/'+latest.versionCode+'.apk'});
 if(ver&&ver!==String(latest.versionCode))return error(404,'version_not_current');
 const head=await bucket.head(latest.objectKey);
 if(!objectMatches(head,latest.size,latest.sha256))return error(503,'artifact_unavailable');
 return await download(req,bucket,latest.objectKey,head);
}
export async function adminRelease(req,bucket,claims,policy){
 const m=/^\/internal\/v1\/(admin|customer-app)\/releases\/(\d+)\/(apk|promote|state)$/.exec(new URL(req.url).pathname);
 if(!m||m[1]!==policy.channel||policy.mode!=='publish')return error(404,'not_found');
 const [,ch,raw,action]=m,v=Number(raw);
 if(!validCode(v)||String(v)!==raw||(ch==='customer-app'&&v%2!==0))return error(400,'invalid_version');
 if(action==='state'&&req.method==='GET')return releaseState(req,bucket,ch,v,claims,policy);
 if(action==='apk'&&req.method==='PUT')return stage(req,bucket,ch,v,claims,policy);
 if(action==='apk'&&req.method==='GET'){
  const key=apkKey(ch,v),head=await bucket.head(key);
  if(!head)return error(404,'not_staged');
  if(!stageIdentity(head,claims,policy,candidateHash(req)))return error(409,'immutable_apk');
  return download(req,bucket,key,head);
 }
 if(action==='promote'&&req.method==='POST')return promote(req,bucket,ch,v,claims,policy);
 return error(405,'method_not_allowed');
}
// Customer upload bundles stay PRIVATE, not an APK updater or a Play release.
// The unsigned candidate digest and exact main source make retries immutable.
export async function customerBundle(req,bucket,claims,policy){
 const m=/^\/internal\/v1\/customer-upload\/bundles\/(\d+)\/(aab|state)$/.exec(new URL(req.url).pathname);
 if(!m||policy.channel!=='customer-upload'||policy.mode!=='prepare')return error(404,'not_found');
 const v=Number(m[1]),action=m[2],candidate=candidateHash(req);
 if(!validCode(v)||String(v)!==m[1]||!HASH.test(candidate))return error(400,'invalid_candidate');
 const key='_private/play/'+v+'/fbmn-order.aab',head=await bucket.head(key);
 if(head&&!stageIdentity(head,claims,policy,candidate))return error(409,'immutable_bundle');
 if(action==='state'&&req.method==='GET')return head?json({status:'staged',size:head.size,sha256:hex(head.checksums.sha256)}):json({status:'missing'});
 if(action==='aab'&&req.method==='GET')return head?download(req,bucket,key,head):error(404,'not_staged');
 if(action==='aab'&&req.method==='PUT'){
  const size=Number(req.headers.get('content-length')),sha=req.headers.get('x-apk-sha256')||'';
  if(!Number.isSafeInteger(size)||size<1||size>MAX_APK||!HASH.test(sha)||!req.body)return error(400,'invalid_bundle');
  if(head)return objectMatches(head,size,sha)?json({size,sha256:sha}):error(409,'immutable_bundle');
  const saved=await bucket.put(key,req.body,{onlyIf:createOnly(),sha256:sha,customMetadata:{sourceSha:claims.sha,candidateSha256:candidate,signerSha256:signerFingerprint(policy)},httpMetadata:{contentType:'application/octet-stream'}});
  if(!stageIdentity(saved,claims,policy,candidate)||!objectMatches(saved,size,sha))return error(409,'bundle_not_verified');
  return json({size,sha256:sha},201);
 }
 return error(405,'method_not_allowed');
}
