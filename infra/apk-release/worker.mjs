import { authorize, bytes64, AUDIENCE, ADMIN_ISSUE_AUDIENCE, JWKS_SNAPSHOT_KEY, JWKS_MAX_BYTES } from './oidc.mjs';
const PACKAGES = Object.freeze({admin:'vn.tando.sales', customer:'vn.tando.order'});
const HASH = /^[a-f0-9]{64}$/;
const MAX_APK = 100 * 1024 * 1024;
const NO_STORE = {'cache-control':'no-store','x-content-type-options':'nosniff'};
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes));
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
const json = (value,status=200) => Response.json(value,{status,headers:NO_STORE});
const error = (status,code) => json({error:code},status);
const exists = (obj,key) => Object.hasOwn(obj,key);
const createOnly = () => ({etagDoesNotMatch:'*'});
const validCode = n => Number.isSafeInteger(n) && n > 0 && n <= 2100000000;
const apkKey = (ch,v) => ch+'/releases/'+v+'/tando-'+ch+'.apk';
const historyKey = (ch,v) => ch+'/releases/'+v+'/manifest.json';
const signingKey = ch => '_private/signing/'+ch+'.json';
// Issue commands remain channel-scoped; both channels use the same production gates.
const issueChannel = claims => {
  if(claims.event_name!=='issue_comment' || claims.actor_id!=='362975011') return null;
  if(claims.aud===ADMIN_ISSUE_AUDIENCE) return 'admin';
  if(claims.aud===AUDIENCE) return 'customer';
  return null;
};
const normalAudience = claims => claims.aud===AUDIENCE;
const canBootstrap = (env,claims) => normalAudience(claims) &&
  claims.event_name==='workflow_dispatch' &&
  env.SIGNING_BOOTSTRAP_ENABLED==='true' && env.PUBLISH_ENABLED==='false';
function canPublish(env,ch,claims) {
  if(!exists(PACKAGES,ch) || env.PUBLISH_ENABLED!=='true' ||
    env.SIGNING_BOOTSTRAP_ENABLED!=='false') return false;
  if(claims.event_name==='issue_comment') return issueChannel(claims)===ch;
  return claims.event_name==='workflow_dispatch' && normalAudience(claims);
}
export function validateManifest(m,ch,v) {
  return m && exists(PACKAGES,ch) && m.schema === 1 && m.app === ch && m.channel === ch &&
    m.packageName === PACKAGES[ch] && validCode(v) && m.versionCode === v &&
    typeof m.versionName === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?$/.test(m.versionName) &&
    m.versionName.length <= 64 && validCode(m.minSupportedVersionCode) && m.minSupportedVersionCode <= v &&
    Number.isSafeInteger(m.size) && m.size > 0 && m.size <= MAX_APK &&
    typeof m.sha256 === 'string' && HASH.test(m.sha256) && typeof m.signerSha256 === 'string' && HASH.test(m.signerSha256) &&
    m.objectKey === apkKey(ch,v) && typeof m.notes === 'string' && m.notes.length <= 2000 &&
    typeof m.releasedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(m.releasedAt) &&
    Number.isFinite(Date.parse(m.releasedAt));
}
function cleanManifest(m) {
  const {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt}=m;
  return {schema,app,channel,packageName,versionCode,versionName,minSupportedVersionCode,size,sha256,signerSha256,objectKey,notes,releasedAt};
}
async function readLatest(bucket,ch) {
  const obj = await bucket.get(ch+'/latest.json');
  if (!obj) return null;
  const value = await obj.json();
  if (!validateManifest(value,ch,value.versionCode)) throw Error('invalid manifest');
  return {value,etag:obj.etag};
}
async function boundedJson(req,max) {
  const len = Number(req.headers.get('content-length'));
  if (!Number.isSafeInteger(len) || len <= 0 || len > max) throw Error('invalid length');
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength !== len) throw Error('length mismatch');
  return JSON.parse(dec.decode(bytes));
}
async function wrappingKey(env,ch) {
  const secret = ch === 'admin' ? env.ADMIN_WRAP_KEY : env.CUSTOMER_WRAP_KEY;
  if (typeof secret !== 'string' || !HASH.test(secret) || env.ADMIN_WRAP_KEY === env.CUSTOMER_WRAP_KEY) throw Error('wrap config');
  return crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),s=>parseInt(s,16)),'AES-GCM',false,['encrypt','decrypt']);
}
function validSigning(s) {
  return s && typeof s.p12 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(s.p12) &&
    s.p12.length <= 40000 && typeof s.password === 'string' && /^[a-f0-9]{48}$/.test(s.password) &&
    typeof s.signerSha256 === 'string' && HASH.test(s.signerSha256);
}
async function loadSigning(bucket,env,ch) {
  const obj = await bucket.get(signingKey(ch));
  if (!obj) return null;
  const record = await obj.json();
  if (record.schema !== 1) throw Error('signing schema');
  const key = await wrappingKey(env,ch);
  const value = JSON.parse(dec.decode(await crypto.subtle.decrypt(
    {name:'AES-GCM',iv:bytes64(record.iv),additionalData:enc.encode(signingKey(ch))},key,bytes64(record.ciphertext))));
  if (!validSigning(value)) throw Error('invalid signing record');
  return value;
}
async function initSigning(req,bucket,env,ch) {
  if (await bucket.head(signingKey(ch)) || await readLatest(bucket,ch)) return error(409,'signing_already_initialized');
  const s = await boundedJson(req,50000);
  if (!validSigning(s)) return error(400,'invalid_signing');
  const other = await loadSigning(bucket,env,ch==='admin'?'customer':'admin');
  if (other?.signerSha256 === s.signerSha256) return error(409,'shared_signer');
  const key = await wrappingKey(env,ch), iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(signingKey(ch))},key,
    enc.encode(JSON.stringify({p12:s.p12,password:s.password,signerSha256:s.signerSha256})));
  const saved = await bucket.put(signingKey(ch),JSON.stringify({schema:1,iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))}),{onlyIf:createOnly()});
  if (!saved) return error(409,'signing_already_initialized');
  return json({signerSha256:s.signerSha256},201);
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
  const range = req.headers.has('if-range') && req.headers.get('if-range')!==head.httpEtag ? null : parseRange(req.headers.get('range'),head.size);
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
async function stage(req,bucket,ch,v) {
  const size=Number(req.headers.get('content-length')), sha=req.headers.get('x-apk-sha256')||'';
  if (!Number.isSafeInteger(size)||size<=0||size>MAX_APK||!HASH.test(sha)||!req.body) return error(400,'invalid_apk');
  const current=await readLatest(bucket,ch);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  const key=apkKey(ch,v), old=await bucket.head(key);
  if(old) return objectMatches(old,size,sha)?json({size,sha256:sha,alreadyStaged:true}):error(409,'immutable_apk');
  const saved=await bucket.put(key,req.body,{onlyIf:createOnly(),sha256:sha,
    httpMetadata:{contentType:'application/vnd.android.package-archive'}});
  if(!saved) return error(409,'immutable_apk');
  if(!objectMatches(saved,size,sha)) return error(409,'checksum_mismatch');
  return json({size,sha256:sha},201);
}
async function promote(req,bucket,env,ch,v,claims) {
  const raw=await boundedJson(req,12000);
  if(!validateManifest(raw,ch,v)) return error(400,'invalid_manifest');
  const m=cleanManifest(raw), current=await readLatest(bucket,ch);
  if(current && v<=current.value.versionCode) return error(409,'non_monotonic_version');
  if(current && m.minSupportedVersionCode<current.value.minSupportedVersionCode) return error(409,'min_version_regression');
  const signing=await loadSigning(bucket,env,ch);
  if(!signing || signing.signerSha256!==m.signerSha256 || (current && current.value.signerSha256!==m.signerSha256)) return error(409,'signer_mismatch');
  if(!objectMatches(await bucket.head(m.objectKey),m.size,m.sha256)) return error(409,'artifact_not_verified');
  const history={...m,sourceSha:claims.sha,runId:claims.run_id};
  const hk=historyKey(ch,v);
  if(!await bucket.put(hk,JSON.stringify(history),{onlyIf:createOnly()})) {
    const prior=await bucket.get(hk);
    if(!prior || JSON.stringify(await prior.json())!==JSON.stringify(history)) return error(409,'immutable_manifest');
  }
  const saved=await bucket.put(ch+'/latest.json',JSON.stringify(m),{onlyIf:current?{etagMatches:current.etag}:createOnly(),
    httpMetadata:{contentType:'application/json',cacheControl:'no-store'}});
  if(!saved) return error(409,'latest_conflict');
  return json(m);
}
// Only the authenticated Cloudflare account operator can provision this public-key
// snapshot through the management plane. No Worker route writes this object.
async function readJwksSnapshot(bucket) {
  const object = await bucket.get(JWKS_SNAPSHOT_KEY);
  if (!object) return null;
  if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > JWKS_MAX_BYTES)
    throw Error('invalid snapshot size');
  return await object.json();
}
export function handler(auth=authorize) {
  return async (req,env) => {
    try {
      const url=new URL(req.url), bucket=env.RELEASES;
      if(url.pathname==='/health' && req.method==='GET') return json({ok:true});
      const pub=/^\/v1\/apps\/(admin|customer)\/(latest|install\.apk|download\/(\d+)\.apk)$/.exec(url.pathname);
      if(pub && ['GET','HEAD'].includes(req.method)) {
        const [,ch,op,ver]=pub, current=await readLatest(bucket,ch);
        if(!current) return error(404,'no_release');
        const m=current.value;
        if(op==='latest') return req.method==='HEAD'?new Response(null,{headers:NO_STORE}):json({...cleanManifest(m),downloadUrl:'/v1/apps/'+ch+'/download/'+m.versionCode+'.apk'});
        if(ver && ver!==String(m.versionCode)) return error(404,'version_not_current');
        const head=await bucket.head(m.objectKey);
        if(!objectMatches(head,m.size,m.sha256)) return error(503,'artifact_unavailable');
        return await download(req,bucket,m.objectKey,head);
      }
      // Read-only diagnostic. Never reads/decrypts signing material or mutates R2.
      // Fixed failure labels disclose no token, claim values, key data or exception text.
      if(url.pathname==='/internal/v1/verify' && req.method==='GET') {
        let reason='unauthorized', oidcKeySource='unknown';
        const claims=await auth(req,undefined,r=>{reason=r;},{
          loadSnapshot:()=>readJwksSnapshot(bucket), reportSource:s=>{oidcKeySource=s;}
        });
        if(!claims) return json({error:'unauthorized',stage:reason},401);
        let wrapKeysReady=false;
        try { await wrappingKey(env,'admin'); await wrappingKey(env,'customer'); wrapKeysReady=true; } catch {}
        return json({ok:true,wrapKeysReady,oidcKeySource,
          bootstrapEnabled:env.SIGNING_BOOTSTRAP_ENABLED==='true',
          publishEnabled:env.PUBLISH_ENABLED==='true',
          publishChannels:{admin:canPublish(env,'admin',claims),customer:canPublish(env,'customer',claims)},
          gatesValid:['true','false'].includes(env.SIGNING_BOOTSTRAP_ENABLED) &&
            ['true','false'].includes(env.PUBLISH_ENABLED) &&
            !(env.SIGNING_BOOTSTRAP_ENABLED==='true' && env.PUBLISH_ENABLED==='true'),
          signingInitialized:{admin:!!await bucket.head(signingKey('admin')),customer:!!await bucket.head(signingKey('customer'))}});
      }
      const path=/^\/internal\/v1\/(admin|customer)\/(signing|releases\/(\d+)\/(apk|promote))$/.exec(url.pathname);
      if(!path) return error(404,'not_found');
      const claims=await auth(req,undefined,undefined,{loadSnapshot:()=>readJwksSnapshot(bucket)});
      if(!claims) return error(401,'unauthorized');
      const [,ch,op,ver,action]=path;
      // Owner issue tokens are channel-scoped and can never initialize signing.
      if(claims.event_name==='issue_comment' &&
        (ch!==issueChannel(claims) || (op==='signing' && req.method!=='GET')))
        return error(403,'issue_command_channel_only');
      if(op==='signing') {
        if(req.method==='PUT') {
          if(!canBootstrap(env,claims)) return error(403,'bootstrap_disabled');
          return await initSigning(req,bucket,env,ch);
        }
        if(req.method==='GET') {
          if(!canBootstrap(env,claims) && !canPublish(env,ch,claims))
            return error(403,'signing_access_disabled');
          const s=await loadSigning(bucket,env,ch);
          return s?json(s):error(404,'signing_missing');
        }
        return error(405,'method_not_allowed');
      }
      const v=Number(ver);
      if(!validCode(v)||String(v)!==ver) return error(400,'invalid_version');
      if(!canPublish(env,ch,claims)) return error(403,'publish_disabled');
      if(action==='apk' && req.method==='PUT') return await stage(req,bucket,ch,v);
      if(action==='apk' && req.method==='GET') {
        const key=apkKey(ch,v),head=await bucket.head(key);
        return head?await download(req,bucket,key,head):error(404,'not_staged');
      }
      if(action==='promote' && req.method==='POST') return await promote(req,bucket,env,ch,v,claims);
      return error(405,'method_not_allowed');
    } catch { return error(500,'release_operation_failed'); }
  };
}
// LOT 01: keep the deployed entrypoint fail-closed until actual provider
// account, bucket, origins and scoped deployment authorization are verified.
// The exported handler is retained for isolated local regression tests only.
export default {fetch:async()=>error(503,'not_configured')};
