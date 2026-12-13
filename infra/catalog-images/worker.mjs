function httpsOrigin(value) {
  if(typeof value!=='string'||!/^https:\/\/[a-z0-9.-]+$/.test(value))return null;
  try{
    const url=new URL(value);
    if(url.origin!==value||!url.hostname.includes('.')||/^\d/.test(url.hostname.split('.').at(-1))||/tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(url.hostname))return null;
    return url.origin;
  }catch{return null;}
}
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$/;
const TOKEN = /^[A-Za-z0-9._~%+=/-]{1,2048}$/;
const MAX = 2 * 1024 * 1024;
const noStore={'cache-control':'no-store','x-content-type-options':'nosniff'};
const json=(body,status=200,renewed)=>Response.json(body,{status,headers:renewed?{...noStore,'x-tando-session':renewed}:noStore});
const error=(status,code,renewed)=>json({error:code},status,renewed);
const objectKey=key=>'catalog/'+key;
const contentTypeFor=key=>key.endsWith('.png')?'image/png':'image/jpeg';
const pngSignature=[137,80,78,71,13,10,26,10];
function validPng(bytes) {
  if(bytes.length<45 || !pngSignature.every((value,i)=>bytes[i]===value)) return false;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let offset=8, first=true, hasData=false;
  while(offset+12<=bytes.length) {
    const length=view.getUint32(offset);
    const next=offset+12+length;
    if(next>bytes.length) return false;
    const type=view.getUint32(offset+4);
    if(first) {
      if(type!==0x49484452 || length!==13) return false; // IHDR
      const width=view.getUint32(offset+8),height=view.getUint32(offset+12);
      if(width<1||height<1||width>2048||height>2048) return false;
      first=false;
    } else if(type===0x49484452) return false;
    if(type===0x49444154 && length>0) hasData=true; // IDAT
    if(type===0x49454e44) return length===0&&hasData&&next===bytes.length; // IEND
    offset=next;
  }
  return false;
}
function validImage(bytes,type) {
  if(type==='image/png') return validPng(bytes);
  const n=bytes.length;
  return bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff&&bytes[n-2]===0xff&&bytes[n-1]===0xd9;
}

async function admin(req,transport,api,session) {
  const auth=session===undefined?(req.headers.get('authorization')??''):'Bearer '+session;
  if (!auth.startsWith('Bearer ') || !TOKEN.test(auth.slice(7))) return {status:401,code:'unauthorized'};
  if(req.headers.has('origin') || req.headers.has('cookie')) return {status:403,code:'forbidden'};
  try {
    const res=await transport(api+'/api/v1/admin/image-upload-session',{method:'GET',headers:{
      Authorization:auth,'X-Tando-Client':'android',Accept:'application/json',
    },redirect:'manual',signal:AbortSignal.timeout(10000)});
    if(res.status===401 || res.status===403) {
      let code=res.status===401?'unauthorized':'forbidden';
      // Only recognize explicit failures from the fixed, authenticated API.
      try {
        const data=await res.json();
        if(res.status===403 && ['wrong_role','account_unavailable','email_not_verified'].includes(data?.error)) code=data.error;
      } catch { /* retain the safe status */ }
      return {status:res.status,code};
    }
    if(res.status===503&&!res.redirected){
      let code='auth_unavailable';
      try{if((await res.json())?.error==='npp_paused')code='npp_paused';}catch{}
      if(code==='npp_paused'){
        const renewed=res.headers.get('x-tando-session');
        if(renewed!==null&&!TOKEN.test(renewed))return {status:503,code:'auth_unavailable'};
        return {status:503,code,renewed:renewed??undefined};
      }
      return {status:503,code};
    }
    if(res.status!==200 || res.redirected) {await res.body?.cancel();return {status:503,code:'auth_unavailable'};}
    const data=await res.json();
    if(data?.user?.role!=='ADMIN') return {status:403,code:'wrong_role'};
    const renewed=res.headers.get('x-tando-session');
    if(renewed!==null && !TOKEN.test(renewed)) return {status:503,code:'auth_unavailable'};
    // The fixed API has already authenticated a STAFF session successfully.
    // Reject only the write capability, but return its validated renewal.
    if(data.user.adminRole==='STAFF') return {status:403,code:'catalog_owner_required',renewed:renewed??undefined};
    if(data.user.adminRole!=='OWNER') return {status:403,code:'forbidden'};
    return {status:200,renewed:renewed??undefined};
  } catch {return {status:503,code:'auth_unavailable'};}
}
async function bounded(req,size) {
  if(!req.body) return null;
  const reader=req.body.getReader();
  const result=new Uint8Array(size);
  let offset=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done) break;
      if(offset+value.byteLength>size) {await reader.cancel();return null;}
      result.set(value,offset);offset+=value.byteLength;
    }
    return offset===size ? result : null;
  } finally { reader.releaseLock(); }
}
export function handler(transport=fetch) {
  return async(req,env)=>{
    let renewed;
    const uploadError=(status,code)=>error(status,code,renewed);
    try{
      const url=new URL(req.url);
      if(url.pathname==='/health'&&req.method==='GET') return json({ok:true});
      const api=httpsOrigin(env.FBMN_API_ORIGIN),site=httpsOrigin(env.FBMN_WEB_ORIGIN);
      if(!api||!site||api===site||!env.IMAGES)return error(503,'not_configured');
      const bucket=env.IMAGES;
      // Only this explicitly provisioned branding object is exposed; the
      // private R2 bucket itself is never public. No arbitrary branding upload.
      if(url.pathname==='/branding/fbmn-transparent-logo.webp'&&!url.search&&['GET','HEAD'].includes(req.method)){
        const key='branding/fbmn-transparent-logo.webp';
        const obj=req.method==='HEAD'?await bucket.head(key):await bucket.get(key);
        if(!obj||obj.httpMetadata?.contentType!=='image/webp'||obj.size<12||obj.size>256*1024)return error(404,'not_found');
        return new Response(req.method==='HEAD'?null:obj.body,{headers:{
          'content-type':'image/webp','content-length':String(obj.size),'cache-control':'public, max-age=3600',
          'access-control-allow-origin':site,'x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; sandbox",
        }});
      }
      if(url.pathname==='/v1/images'&&req.method==='POST'){
        const checked=await admin(req,transport,api);
        if(checked.status!==200) return error(checked.status,checked.code,checked.renewed);
        renewed=checked.renewed;
        const type=req.headers.get('content-type')?.trim().toLowerCase();
        if(type!=='image/jpeg'&&type!=='image/png') return uploadError(415,'invalid_image');
        const length=req.headers.get('content-length')??'';
        if(!/^\d{1,7}$/.test(length)) return uploadError(411,'invalid_image');
        const size=Number(length);
        if(size<4||size>MAX) return uploadError(413,'invalid_image');
        const bytes=await bounded(req,size);
        if(!bytes||!validImage(bytes,type)) return uploadError(400,'invalid_image');
        // Receiving the body can outlast a pause or Owner transfer. Keep
        // initial authorization before reading it and recheck immediately
        // before the immutable write, using the most recent session token.
        const confirmed=await admin(req,transport,api,renewed);
        if(confirmed.status!==200){
          const replacement=confirmed.renewed??(confirmed.code==='npp_paused'||confirmed.code==='auth_unavailable'?renewed:undefined);
          return error(confirmed.status,confirmed.code,replacement);
        }
        renewed=confirmed.renewed??renewed;
        const key=crypto.randomUUID()+(type==='image/png'?'.png':'.jpg');
        const stored=await bucket.put(objectKey(key),bytes,{onlyIf:{etagDoesNotMatch:'*'},
          httpMetadata:{contentType:type,cacheControl:'public, max-age=31536000, immutable'}});
        if(!stored||stored.size!==size) return uploadError(503,'image_unavailable');
        return json({imageKey:key},201,renewed);
      }
      const key=url.pathname.startsWith('/v1/images/')?url.pathname.slice('/v1/images/'.length):'';
      if(KEY.test(key)&&['GET','HEAD'].includes(req.method)){
        const obj=req.method==='HEAD'?await bucket.head(objectKey(key)):await bucket.get(objectKey(key));
        const type=contentTypeFor(key);
        if(!obj || obj.httpMetadata?.contentType!==type) return error(404,'not_found');
        return new Response(req.method==='HEAD'?null:obj.body,{headers:{
          'content-type':type,'cache-control':'public, max-age=31536000, immutable',
          // Public immutable raster images may be decoded by the production web app.
          // Keep upload authorization and all other routes unchanged.
          'access-control-allow-origin':site,
          'x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox",
          'content-length':String(obj.size),etag:obj.httpEtag,
        }});
      }
      return error(404,'not_found');
    }catch{return error(503,'image_unavailable',renewed);}
  };
}
// LOT 01: keep the deployed entrypoint fail-closed until actual provider
// account, bucket, origins and scoped deployment authorization are verified.
// The exported handler is retained for isolated local regression tests only.
export default {fetch:async()=>error(503,'not_configured')};
