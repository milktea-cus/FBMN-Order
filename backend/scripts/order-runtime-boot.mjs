// Compatible Order runtime package. The existing commissioning entrypoint
// remains unchanged. Only the protected deployment path may explicitly select
// this entrypoint and enable production. No schema writes or seed here.
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createClient} from '@libsql/client/web';
import {validatePlan,runtimeConfig,schemaQuery,canonical,previousOrderPricePlan,previousOrderInvitationPlan} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const {readPublicProfile,applyPublicProfile}=require('./dist/src/public-runtime.js');
const {readConfig,readImageOrigin}=require('./dist/src/config.js');
const {readNeonConfig}=require('./dist/src/neon-auth.js');
const {readConnectorConfig}=require('./dist/src/control-connector.js');
const {readCustomerRelayConfig}=require('./dist/src/customer-relay.js');
const {createFcmSender}=require('./dist/src/push-worker.js');
const {createWebPushSender,validPushEdgeKey}=require('./dist/src/web-push.js');
const {createDb}=require('./dist/src/db.js');
const {createApi}=require('./dist/src/server.js');
const expectedSchema='33ee840fd3b00a0f568d51b8921e4161d11969c0fdb630295eb560bacdc477fd';
const fail=()=>Error('order_runtime_refused');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function orderPlan(raw){
 const p=validatePlan(raw);
 if(p.instance!=='fbmn-order'||previousOrderPricePlan(p.receipts.length===15?previousOrderInvitationPlan(p):p).sha256!==expectedSchema)throw fail();
 return p;
}
export async function verifyExistingOrderSchema(client,raw){
 const plan=orderPlan(raw),tx=await client.transaction('read');
 try{
  const schema=canonical((await tx.execute(schemaQuery)).rows);
  const receipts=(await tx.execute('SELECT migration,sha256 FROM "fbmn_schema_receipts" ORDER BY migration')).rows.map(({migration,sha256})=>({migration,sha256}));
  const prior=plan.receipts.length===15?previousOrderInvitationPlan(plan):plan;
  const previous=previousOrderPricePlan(prior);
  if(![plan,prior,previous].some(p=>same(schema,p.schema)&&same(receipts,p.receipts)))throw fail();
  const rows=(await tx.execute('SELECT id,paused,revision FROM "npp_access_state"')).rows;
  if(rows.length!==1||rows[0].id!=='local'||rows[0].paused==null||![0,1].includes(Number(rows[0].paused))||
    rows[0].revision==null||!Number.isSafeInteger(Number(rows[0].revision))||Number(rows[0].revision)<1||
    (await tx.execute('PRAGMA foreign_key_check')).rows.length)throw fail();
  await tx.commit();
  return {paused:Number(rows[0].paused)===1,revision:Number(rows[0].revision)};
 }finally{tx.close();}
}
export function checkedConfig(env,raw,rawProfile,mode){
 const plan=orderPlan(raw),profile=readPublicProfile(rawProfile);
 if(!['recovery','business'].includes(mode)||profile.instanceId!==plan.instance||
   env.FBMN_PRODUCTION_ENABLED!=='true'||
   (env.FBMN_BUILD_SHA!==undefined&&env.FBMN_BUILD_SHA!==plan.sourceSha)||
   (env.PORT!==undefined&&env.PORT!=='8080'))throw fail();
 // Provider DB URL must already be configured. Do not source trusted expected
 // targets, production permission, or credentials from the public profile.
 const db=runtimeConfig(env,plan);
 const configured=applyPublicProfile({...env,NODE_ENV:'production',PORT:'8080',FBMN_BUILD_SHA:plan.sourceSha},profile);
 const config=readConfig(configured);
 if(config.url!==db.url||config.authToken!==db.authToken)throw fail();
 if(mode==='business'){
  // The scoped token is sent only to the independently deployed Relay.
  if(configured.FBMN_CUSTOMER_RELAY_ORIGIN!=='https://n2bixfpxboeo1wg6u3kyc1v9.sin.prisma.build')throw fail();
  readImageOrigin(configured);const auth=readNeonConfig(configured);
  if(!readConnectorConfig(configured)||!readCustomerRelayConfig(configured)||
    !createFcmSender(configured.FBMN_ADMIN_FCM_SERVICE_ACCOUNT,fetch,configured.FBMN_ADMIN_FIREBASE_PROJECT_ID)||
    !validPushEdgeKey(configured.FBMN_WEB_PUSH_EDGE_KEY)||
    !createWebPushSender(configured.FBMN_WEB_PUSH_VAPID_JWK,fetch,auth.origin))throw fail();
 }
 return {configured,config,db};
}
// Values and messages from provider errors never enter diagnostics. These
// fixed words/codes are understood by the existing Control log classifier.
const failurePhases=new Set(['configuration','schema','database','listen','runtime']);
const failureNames=new Set(['Error','TypeError','SyntaxError','RangeError','ReferenceError']);
const failureCodes=new Set(['EADDRINUSE','EACCES','EPERM','EINVAL','ENOMEM','ENOENT','EIO','EPIPE',
 'ECONNREFUSED','ECONNRESET','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ERR_SERVER_ALREADY_LISTEN',
 'SQLITE_AUTH','SQLITE_BUSY','SQLITE_CANTOPEN','SQLITE_ERROR','LIBSQL_AUTH','HRANA_PROTO_ERROR',
 'SERVER_ERROR','FETCH_FAILED','P1000','P1001','P1002','P1003','P1008','P1010','P1012','P1017','P2021','P2022']);
export function reportRuntimeFailure(phase,error,write=console.error){
 let name,code;
 try{name=error?.name;code=error?.code;}catch{/* Do not evaluate arbitrary error getters again. */}
 const result={phase:failurePhases.has(phase)?phase:'runtime',
  name:failureNames.has(name)?name:'Error',code:failureCodes.has(code)?code:'UNKNOWN'};
 write('FBMN_ORDER_RUNTIME_REFUSED');
 write('error '+result.phase+' '+result.name+' '+result.code);
 return result;
}
export function listenRecovery(server,port=8080,host='0.0.0.0'){
 // listen() returns before binding finishes. Reject both synchronous failures
 // and asynchronous error events; never report successful startup beforehand.
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{server.removeListener('error',failed);server.removeListener('listening',ready);};
  const failed=error=>{cleanup();reject(error);};
  const ready=()=>{cleanup();resolve(server);};
  server.once('error',failed);server.once('listening',ready);
  try{server.listen(port,host);}catch(error){failed(error);}
 });
}
export async function startOrderRuntime(mode){
 let phase='configuration',prisma;
 try{
  const plan=orderPlan(JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8')));
  const profile=JSON.parse(readFileSync(new URL('./dist/instance.public.json',import.meta.url),'utf8'));
  const {configured,config,db}=checkedConfig(process.env,plan,profile,mode);
  phase='schema';
  const client=createClient(db);
  try{await verifyExistingOrderSchema(client,plan);}finally{client.close();}
  if(mode==='business'){
   phase='runtime';
   const {startApi}=require('./dist/src/bootstrap.js');
   await startApi(configured);
   return;
  }
  // Compatible read-only recovery for an already enrolled or populated DB.
  phase='database';prisma=createDb(config);
  const {server,check}=recoveryServer(prisma,plan);
  await check();
  phase='listen';let starting=true;
  // During startup listenRecovery owns error propagation. Keep a separate
  // handler for faults after binding, without swallowing the startup error.
  server.on('error',error=>{
   if(starting)return;
   reportRuntimeFailure('listen',error);
   void prisma.$disconnect().catch(()=>{}).finally(()=>process.exit(1));
  });
  await listenRecovery(server);
  starting=false;
  console.log('FBMN_ORDER_RECOVERY_READY');
  const stop=()=>server.close(()=>{void prisma.$disconnect().finally(()=>process.exit(0));});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){
  // Log before cleanup so a disconnect failure cannot hide the original phase.
  reportRuntimeFailure(phase,error);
  try{await prisma?.$disconnect();}catch{/* Keep the original startup refusal. */}
  throw fail();
 }
}
export function recoveryServer(prisma,raw){
 const plan=orderPlan(raw);
 const check=async()=>{
  const row=await prisma.nppAccessState.findUnique({where:{id:'local'},select:{id:true}});
  if(row?.id!=='local')throw fail();
 };
 const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false};
 const server=createApi(check,async(req,res,send)=>{
  if(req.method==='GET'&&req.url==='/api/v1/commissioning'){await check();send(res,200,proof);return true;}
  send(res,503,{error:'commissioning'});return true;
 });
 return {server,check,proof};
}
