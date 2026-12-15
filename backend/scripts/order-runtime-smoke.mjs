import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {createClient} from '@libsql/client';
import {initializeFresh,previousOrderPricePlan,orderPriceMigration,orderPriceSql,previousOrderInvitationPlan,orderInvitationMigration,orderInvitationSql} from './first-schema-core.mjs';
import {verifyExistingOrderSchema,checkedConfig,recoveryServer,listenRecovery,reportRuntimeFailure} from './order-runtime-boot.mjs';
const require=createRequire(import.meta.url);
const {createDb}=require('./dist/src/db.js');
const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
const profile=JSON.parse(readFileSync(new URL('./dist/instance.public.json',import.meta.url),'utf8'));
const inv=profile.inventory;
const env={FBMN_PRODUCTION_ENABLED:'true',DATABASE_URL:inv.tursoUrl,TURSO_AUTH_TOKEN:'fixture-only',FBMN_CONTROL_ORIGIN:profile.controlOrigin,
 FBMN_EXPECTED_TURSO_URL:inv.tursoUrl,FBMN_EXPECTED_IMAGE_ORIGIN:inv.imageOrigin,FBMN_EXPECTED_NEON_AUTH_URL:inv.neonAuthUrl,FBMN_EXPECTED_AUTH_ORIGIN:inv.pagesOrigin};
const {privateKey:rsa}=generateKeyPairSync('rsa',{modulusLength:2048});
const {privateKey:ec}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const secret=()=>randomBytes(32).toString('base64url');
const business={...env,FBMN_CONTROL_WRAP_KEY:secret(),FBMN_CONTROL_ENROLLMENT_SECRET:secret(),FBMN_CUSTOMER_RELAY_TOKEN:secret(),
 FBMN_CUSTOMER_RELAY_ORIGIN:'https://n2bixfpxboeo1wg6u3kyc1v9.sin.prisma.build',
 FBMN_ADMIN_FCM_SERVICE_ACCOUNT:JSON.stringify({type:'service_account',project_id:inv.firebaseAdminProjectId,
 client_email:'fixture@'+inv.firebaseAdminProjectId+'.iam.gserviceaccount.com',private_key:rsa.export({type:'pkcs8',format:'pem'})}),
 FBMN_WEB_PUSH_EDGE_KEY:randomBytes(32).toString('hex'),FBMN_WEB_PUSH_VAPID_JWK:JSON.stringify(ec.export({format:'jwk'}))};
assert.equal(checkedConfig(env,plan,profile,'recovery').configured.FBMN_BUILD_SHA,plan.sourceSha);
assert.equal(checkedConfig(business,plan,profile,'business').configured.FBMN_BUILD_SHA,plan.sourceSha);
assert.throws(()=>checkedConfig({},plan,profile,'recovery'));
assert.throws(()=>checkedConfig({...business,FBMN_PRODUCTION_ENABLED:'false'},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_CONTROL_ORIGIN:'https://other.example.com'},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_EXPECTED_TURSO_URL:'libsql://other.turso.io'},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_BUILD_SHA:'0'.repeat(40)},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_WEB_PUSH_EDGE_KEY:undefined},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_CUSTOMER_RELAY_TOKEN:undefined},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_CUSTOMER_RELAY_ORIGIN:'https://other.example.com'},plan,profile,'business'));
assert.throws(()=>checkedConfig({...business,FBMN_ADMIN_FCM_SERVICE_ACCOUNT:undefined},plan,profile,'business'));
// Startup must stay pending until listening, not merely until listen() returns.
{
 const fake=new EventEmitter();let completed=false;
 fake.listen=(port,host)=>{assert.equal(port,8080);assert.equal(host,'0.0.0.0');return fake;};
 const pending=listenRecovery(fake).then(()=>{completed=true;});
 await Promise.resolve();assert.equal(completed,false);
 fake.emit('listening');await pending;assert.equal(completed,true);
 assert.equal(fake.listenerCount('error'),0);assert.equal(fake.listenerCount('listening'),0);
}
for(const synchronous of [false,true]){
 const fake=new EventEmitter(),fault=Object.assign(Error('PRIVATE_STARTUP_MESSAGE'),{code:'EADDRINUSE'});
 const observer=()=>{};fake.on('error',observer);
 fake.listen=()=>{if(synchronous)throw fault;queueMicrotask(()=>fake.emit('error',fault));return fake;};
 await assert.rejects(listenRecovery(fake),error=>error===fault);
 assert.deepEqual(fake.listeners('error'),[observer]);assert.equal(fake.listenerCount('listening'),0);
}
{
 const output=[],write=line=>output.push(line);
 assert.deepEqual(reportRuntimeFailure('listen',Object.assign(Error('PRIVATE_TOKEN user@example.invalid'),{code:'EADDRINUSE'}),write),
  {phase:'listen',name:'Error',code:'EADDRINUSE'});
 assert.deepEqual(output,['FBMN_ORDER_RUNTIME_REFUSED','error listen Error EADDRINUSE']);
 output.length=0;
 assert.deepEqual(reportRuntimeFailure('PRIVATE_PHASE',{name:'PRIVATE_NAME',code:'PRIVATE_CODE',message:'PRIVATE_TOKEN'},write),
  {phase:'runtime',name:'Error',code:'UNKNOWN'});
 assert.deepEqual(reportRuntimeFailure('schema',{get name(){throw Error('PRIVATE_GETTER');}},write),
  {phase:'schema',name:'Error',code:'UNKNOWN'});
 assert.ok(!output.join('\n').includes('PRIVATE'));
}
const dir=mkdtempSync(join(tmpdir(),'order-runtime-smoke-')),url='file:'+join(dir,'fixture.db'),db=createClient({url});
let prisma,server,collision;
try{
 await assert.rejects(()=>verifyExistingOrderSchema(db,plan));
 // The exact production artifact must actually operate on the old schema
 // before migration, then continue on the new schema with existing rows.
 await initializeFresh(db,previousOrderPricePlan(previousOrderInvitationPlan(plan)));
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:true,revision:1});
 const compatibility=createDb({port:8080,url});
 const {unitPriceVisibility,setUnitPriceVisibility}=require('./dist/src/catalog-unit-price.js');
 try{
  const group=await compatibility.productGroup.create({data:{name:'Compatibility fixture',active:true}});
  const product=await compatibility.product.create({data:{groupId:group.id,sku:'COMPAT',name:'Compatibility fixture',unit:'Quyển',priceVnd:9800n,active:true,retailEnabled:false}});
  assert.equal((await unitPriceVisibility(compatibility,[product.id])).get(product.id),true);
  await assert.rejects(()=>setUnitPriceVisibility(compatibility,product.id,false,true));
  assert.equal((await compatibility.product.findUniqueOrThrow({where:{id:product.id}})).priceVnd,9800n);
  const tx=await db.transaction('write');
  try{
   await tx.execute(orderPriceSql);
   await tx.execute({sql:'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)',args:[orderPriceMigration.migration,orderPriceMigration.sha256]});
   await tx.commit();
  }finally{tx.close();}
  assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:true,revision:1});
  assert.equal((await unitPriceVisibility(compatibility,[product.id])).get(product.id),true);
  await setUnitPriceVisibility(compatibility,product.id,false,true);
  assert.equal((await unitPriceVisibility(compatibility,[product.id])).get(product.id),false);
  await assert.rejects(()=>setUnitPriceVisibility(compatibility,product.id,true,true));
  assert.equal((await compatibility.product.findUniqueOrThrow({where:{id:product.id}})).priceVnd,9800n);
  const inviteTx=await db.transaction('write');
  try{
   await inviteTx.execute(orderInvitationSql);
   await inviteTx.execute({sql:'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)',args:[orderInvitationMigration.migration,orderInvitationMigration.sha256]});
   await inviteTx.commit();
  }finally{inviteTx.close();}
  assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:true,revision:1});
  assert.equal((await unitPriceVisibility(compatibility,[product.id])).get(product.id),false);
  assert.equal((await compatibility.product.findUniqueOrThrow({where:{id:product.id}})).priceVnd,9800n);
  await compatibility.product.delete({where:{id:product.id}});
  await compatibility.productGroup.delete({where:{id:group.id}});
 }finally{await compatibility.$disconnect();}
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:true,revision:1});
 await db.execute('UPDATE "npp_access_state" SET paused=0,revision=2 WHERE id=\'local\'');
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:false,revision:2});
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:false,revision:2});
 prisma=createDb({port:8080,url});
 const recovery=recoveryServer(prisma,plan);
 server=recovery.server;
 await recovery.check();
 await listenRecovery(server,0,'127.0.0.1');
 const base='http://127.0.0.1:'+server.address().port;
 collision=recoveryServer(prisma,plan).server;
 await assert.rejects(listenRecovery(collision,server.address().port,'127.0.0.1'),error=>error?.code==='EADDRINUSE');
 assert.equal(collision.listening,false);
 assert.equal(collision.listenerCount('error'),0);assert.equal(collision.listenerCount('listening'),0);
 assert.deepEqual(await (await fetch(base+'/api/v1/commissioning')).json(),recovery.proof);
 assert.equal((await fetch(base+'/readyz')).status,200);
 for(const path of ['/api/v1/auth/admin-login','/api/v1/me/orders','/api/v1/auth/signup']){
  const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(response.status,503);assert.equal(response.headers.get('set-cookie'),null);await response.arrayBuffer();
 }
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:false,revision:2});
 await db.execute('UPDATE "fbmn_schema_receipts" SET sha256=\''+'0'.repeat(64)+'\'');
 await assert.rejects(()=>verifyExistingOrderSchema(db,plan));
 console.log('FBMN Order production handoff: exact profile/config, existing schema and compatible recovery PASS');
 console.log('FBMN Order recovery lifecycle: awaited bind, real busy port and fixed failure diagnostics PASS');
}finally{
 if(collision?.listening)await new Promise(resolve=>collision.close(resolve));
 if(server?.listening)await new Promise(resolve=>server.close(resolve));
 await prisma?.$disconnect();db.close();rmSync(dir,{recursive:true,force:true});
}
