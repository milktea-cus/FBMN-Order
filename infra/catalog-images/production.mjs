// First NPP's independently verified public targets. This entrypoint is
// selected explicitly by the production Worker deployment, not by the generic
// template or a PR build. No new credentials or runtime flags are required.
import {handler} from './worker.mjs';
export const target=Object.freeze({origin:'https://fbmn-order-images.milktea-cus.workers.dev',apiOrigin:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',pagesOrigin:'https://fbmn-order.pages.dev'});
// The generic template remains fail-closed. Only this independently pinned
// production service activates the existing Owner-authorized image contract.
export function productionHandler(transport=fetch){
 const app=handler(transport);
 return {
 async fetch(request,env){
  if(new URL(request.url).origin!==target.origin||!env.IMAGES)
   return Response.json({error:'not_configured'},{status:503,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
  // Narrow allowlist: immutable raster objects only, no bucket listing, arbitrary
  // paths, deletes or browser writes. The shared handler validates Owner live.
  const url=new URL(request.url),path=url.pathname,method=request.method;
  const publicKey=/^\/v1\/images\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$/.test(path);
  const allowed=(path==='/health'&&method==='GET')||
   (path==='/branding/fbmn-transparent-logo.webp'&&['GET','HEAD'].includes(method))||
   (path==='/v1/images'&&method==='POST')||(publicKey&&['GET','HEAD'].includes(method));
  if(url.search||!allowed)
   return Response.json({error:'not_found'},{status:404,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
  // Verify the applied provider bucket binding before enabling the stable URL.
  return app(request,{IMAGES:env.IMAGES,FBMN_API_ORIGIN:target.apiOrigin,FBMN_WEB_ORIGIN:target.pagesOrigin});
 }
 };
}
export default productionHandler();
