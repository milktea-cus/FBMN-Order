// First NPP's independently verified public targets. This entrypoint is
// selected explicitly by the production Worker deployment, not by the generic
// template or a PR build. No new credentials or runtime flags are required.
import {handler} from './worker.mjs';
export const target=Object.freeze({origin:'https://fbmn-order-images.milktea-cus.workers.dev',apiOrigin:'https://mzp3zeom4lzm4lze5j4c71y3.sin.prisma.build',pagesOrigin:'https://fbmn-order.pages.dev'});
const app=handler();
export default {
 async fetch(request,env){
  if(new URL(request.url).origin!==target.origin||!env.IMAGES)
   return Response.json({error:'not_configured'},{status:503,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
  // Commissioning exposes only health and the fixed public brand asset.
  // Catalog reads and writes require a separately reviewed business activation.
  const path=new URL(request.url).pathname;
  if(path!=='/health'&&path!=='/branding/fbmn-transparent-logo.webp')
   return Response.json({error:'not_found'},{status:404,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
  // Verify the applied provider bucket binding before enabling the stable URL.
  return app(request,{IMAGES:env.IMAGES,FBMN_API_ORIGIN:target.apiOrigin,FBMN_WEB_ORIGIN:target.pagesOrigin});
 }
};
