// A candidate may prove configuration and read-only DB readiness, but must
// not start business routes, Connector or push workers before stable routing.
// The stable origin is taken from the reviewed profile, not an HTTP caller.
import {createRequire} from 'node:module';
import {createClient} from '@libsql/client/web';
import {checkedConfig,verifyExistingOrderSchema,listenRecovery} from './order-runtime-boot.mjs';
const require=createRequire(import.meta.url);
const {createApi}=require('./dist/src/server.js');
import {waitForStable} from './order-stable-routing.mjs';
export function readOnlyCandidateServer(readAccess,release){
 return createApi(async()=>{await readAccess();},async(req,res,send)=>{
  if(req.method==='GET'&&req.url==='/api/v1/me'&&!req.headers.authorization&&!req.headers.cookie){
   const state=await readAccess();
   send(res,state.paused?503:401,{error:state.paused?'npp_paused':'unauthorized'});return true;
  }
  return false;
 },release);
}
export async function runReadOnlyCandidate(plan,profile,env){
 const {configured,db}=checkedConfig(env,plan,profile,'business');
 const origin=profile.inventory.apiOrigin;
 if(typeof origin!=='string'||!/^https:\/\/[a-z0-9.-]+\.prisma\.(?:build|app)$/.test(origin))
  throw Error('order_candidate_origin');
 // The temporary listener permits provider readiness and reattachment.
 // No business callback is reachable before the stable origin proves this revision.
 const client=createClient(db);
 let server;
 try{
  await verifyExistingOrderSchema(client,plan);
  const readAccess=async()=>verifyExistingOrderSchema(client,plan);
  server=readOnlyCandidateServer(readAccess,{revision:plan.sourceSha,origin:profile.inventory.pagesOrigin,
   edgeKey:configured.FBMN_WEB_PUSH_EDGE_KEY,webPushReady:true});
  await listenRecovery(server,8080,'0.0.0.0');
  console.log('FBMN_ORDER_CANDIDATE_READ_ONLY');
  await waitForStable(origin,plan.sourceSha);
  await new Promise((resolve,reject)=>{
   server.close(error=>error?reject(error):resolve());
   server.closeIdleConnections?.();
  });
  console.log('FBMN_ORDER_STABLE_ROUTING_VERIFIED');
 }finally{client.close();if(server?.listening)server.close();}
}
