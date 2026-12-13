// Reviewed immutable wrapper: prove injected configuration equals the
// independently retained values before either Order entrypoint can touch DB.
import {createHash,timingSafeEqual,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
const keys=Object.freeze(['FBMN_PRODUCTION_ENABLED','FBMN_EXPECTED_TURSO_URL',
 'FBMN_EXPECTED_NEON_AUTH_URL','FBMN_EXPECTED_AUTH_ORIGIN','FBMN_EXPECTED_IMAGE_ORIGIN',
 'FBMN_CONTROL_ORIGIN','FBMN_CUSTOMER_RELAY_ORIGIN','FBMN_CUSTOMER_RELAY_TOKEN',
 'FBMN_CONTROL_WRAP_KEY','FBMN_WEB_PUSH_EDGE_KEY','FBMN_WEB_PUSH_VAPID_JWK'].sort());
const fail=()=>Error('order_configuration_mismatch');
const modes=['recovery','business'];
// One explicit listener contract for the prebuilt deployment and Order runtime.
export const orderHttpPort=8080;
function digest(mode,sourceSha,salt,env){
 const entries=keys.map(k=>{
  const v=env[k];if(typeof v!=='string'||!v||Buffer.byteLength(v)>8192)throw fail();
  return [k,v];
 });
 return createHash('sha256').update(JSON.stringify({mode,sourceSha,salt,entries})).digest('hex');
}
export function makeHandoffProof(mode,sourceSha,env){
 if(!modes.includes(mode)||! /^[a-f0-9]{40}$/.test(sourceSha))throw fail();
 const salt=randomBytes(32).toString('hex');
 return {schema:1,mode,sourceSha,salt,digest:digest(mode,sourceSha,salt,env)};
}
export function verifyHandoffProof(proof,plan,env){
 if(!proof||Object.keys(proof).sort().join(',')!=='digest,mode,salt,schema,sourceSha'||
  proof.schema!==1||!modes.includes(proof.mode)||! /^[a-f0-9]{40}$/.test(proof.sourceSha??'')||
  ! /^[a-f0-9]{64}$/.test(proof.salt??'')||! /^[a-f0-9]{64}$/.test(proof.digest??'')||
  plan?.instance!=='fbmn-order'||plan.sourceSha!==proof.sourceSha)throw fail();
 const actual=digest(proof.mode,proof.sourceSha,proof.salt,env);
 if(!timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(proof.digest,'hex')))throw fail();
 return proof.mode;
}
// This runs only after verification of the immutable proof. The deployed
// profile is checked against the reviewed source before upload. A duplicate
// legacy public Auth URL or a provider-supplied PORT cannot select another
// service or listener. Never derive DB credentials or trust pins here.
export function resolveOrderLaunchInputs(proof,plan,profile,env){
 const mode=verifyHandoffProof(proof,plan,env);
 if(profile?.schemaVersion!==1||profile.instanceId!==plan.instance||
   profile.controlOrigin!==env.FBMN_CONTROL_ORIGIN||
   profile.inventory?.neonAuthUrl!==env.FBMN_EXPECTED_NEON_AUTH_URL||
   profile.inventory.tursoUrl!==env.FBMN_EXPECTED_TURSO_URL||
   profile.inventory.pagesOrigin!==env.FBMN_EXPECTED_AUTH_ORIGIN||
   profile.inventory.imageOrigin!==env.FBMN_EXPECTED_IMAGE_ORIGIN)throw fail();
 const port=String(orderHttpPort),neon=profile.inventory.neonAuthUrl;
 return {mode,port,neon,portNormalized:env.PORT!==undefined&&env.PORT!==port,
  neonNormalized:env.NEON_AUTH_BASE_URL!==undefined&&env.NEON_AUTH_BASE_URL!==neon};
}
// Explicit invocation from the provider entrypoint, not argv/path equality.
export async function runOrderHandoff(){
 console.info('FBMN_ORDER_BOOT_STARTED');
 const proof=JSON.parse(readFileSync(new URL('./order-handoff-proof.json',import.meta.url),'utf8'));
 const plan=JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8'));
 // Verify before reading further files or modifying runtime inputs.
 verifyHandoffProof(proof,plan,process.env);
 const profile=JSON.parse(readFileSync(new URL('./dist/instance.public.json',import.meta.url),'utf8'));
 const launch=resolveOrderLaunchInputs(proof,plan,profile,process.env);
 process.env.PORT=launch.port;
 process.env.NEON_AUTH_BASE_URL=launch.neon;
 console.info('FBMN_ORDER_CONFIGURATION_VERIFIED');
 if(launch.portNormalized)console.info('FBMN_ORDER_LAUNCH_PORT_NORMALIZED');
 if(launch.neonNormalized)console.info('FBMN_ORDER_LAUNCH_NEON_NORMALIZED');
 if(launch.mode==='recovery')await import('./order-recovery.mjs');
 else {
  // The reviewed Order-owned driver always packages the read-only guard.
  // Do not silently start business work if that guard is missing.
  const {runReadOnlyCandidate}=await import('./order-candidate-guard.mjs');
  await runReadOnlyCandidate(plan,profile,process.env);
  await import('./order-business.mjs');
 }
}
export const launcher=`import("./order-handoff-boot.mjs").then(m=>m.runOrderHandoff()).catch(()=>{console.error("FBMN_ORDER_CONFIGURATION_REFUSED");process.exit(1);});\n`;
