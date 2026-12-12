import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {createClient} from '@libsql/client';
import {initializeFresh} from './first-schema-core.mjs';
import {verifyExistingOrderSchema,checkedConfig} from './order-runtime-boot.mjs';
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
assert.throws(()=>checkedConfig({...business,FBMN_ADMIN_FCM_SERVICE_ACCOUNT:undefined},plan,profile,'business'));
const dir=mkdtempSync(join(tmpdir(),'order-runtime-smoke-')),db=createClient({url:'file:'+join(dir,'fixture.db')});
try{
 await assert.rejects(()=>verifyExistingOrderSchema(db,plan));
 await initializeFresh(db,plan);
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:true,revision:1});
 await db.execute('UPDATE "npp_access_state" SET paused=0,revision=2 WHERE id=\'local\'');
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:false,revision:2});
 assert.deepEqual(await verifyExistingOrderSchema(db,plan),{paused:false,revision:2});
 await db.execute('UPDATE "fbmn_schema_receipts" SET sha256=\''+'0'.repeat(64)+'\'');
 await assert.rejects(()=>verifyExistingOrderSchema(db,plan));
 console.log('FBMN Order production handoff: exact profile/config, existing schema and compatible recovery PASS');
}finally{db.close();rmSync(dir,{recursive:true,force:true});}
