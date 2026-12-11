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
  // The provider must bind IMAGES to the exact private bucket in the contract.
  // The reviewed handler still authenticates OWNER uploads against the fixed
  // API, and never exposes arbitrary R2 paths or credentials.
  return app(request,{IMAGES:env.IMAGES,FBMN_API_ORIGIN:target.apiOrigin,FBMN_WEB_ORIGIN:target.pagesOrigin});
 }
};
