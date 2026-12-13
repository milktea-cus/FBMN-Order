import {authorize} from "./oidc.mjs";
import {validPolicy} from "./catalog-policy.mjs";
const reply=(body,status=200)=>new Response(body,{status,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export async function handle(request,env,fetcher=globalThis.fetch){
 try{
  const url=new URL(request.url);
  if(request.method!=="GET"||url.pathname!=="/v1/payload"||url.search||url.hash)return reply("Not found",404);
  const policy=JSON.parse(env.FBMN_CATALOG_INPUT_POLICY??"null");
  if(!validPolicy(policy))return reply("Forbidden",403);
  const claims=await authorize(request,fetcher,()=>{},{policy,loadSnapshot:async()=>JSON.parse(env.GITHUB_JWKS_SNAPSHOT??"null")});
  if(!claims||!validPolicy(policy))return reply("Forbidden",403);
  const encoded=env.FBMN_CATALOG_PAYLOAD;
  if(typeof encoded!=="string"||encoded.length<1||encoded.length>48000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return reply("Unavailable",503);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(encoded))),x=>x.toString(16).padStart(2,"0")).join("");
  if(digest!==policy.encodedSha256)return reply("Unavailable",503);
  return reply(encoded);
 }catch{return reply("Forbidden",403);}
}
export default {fetch(request,env){return handle(request,env);}};
