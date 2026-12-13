// Initial real production API: the same reviewed HTTP/Prisma application is
// packaged, but its business routes remain closed until activation is reviewed.
// This entrypoint has no migration, seed, connector or push. Only the
// Control account-setup and read-only authenticated registry are enabled.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createClient} from '@libsql/client/web';
import {runtimeConfig,validatePlan,inspectFresh} from './first-schema-core.mjs';
const require=createRequire(import.meta.url);
const plan=validatePlan(JSON.parse(readFileSync(new URL('./plan.json',import.meta.url),'utf8')));
const {createDb}=require('./dist/src/db.js');
const {commissioningServer}=require('./dist/src/commissioning.js');
async function main(){
 const controlModule=plan.instance==='fbmn-control'?await import('./production-control-config.mjs'):null;
 const control=controlModule?.readonlyControlConfig(process.env,plan);
 const config=control?.config??runtimeConfig(process.env,plan);
 const client=createClient(config);
 try{
  if(control)await controlModule.verifyControlSchema(client,plan);
  else{
   const read=await client.transaction('read');
   try{
    if(await inspectFresh(read,plan)!=='INITIALIZED')throw Error('existing_schema_required');
    await read.commit();
   }finally{read.close();}
  }
 }finally{client.close();}
 const db=createDb(control?config.url:{port:8080,...config},config.authToken);
 try{
  const proof={status:'ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,businessEnabled:false,...(control?{authEnabled:true}:{})};
  const {server,check}=control?controlModule.readonlyControlServer(db,plan,control.admin,control.linkOrigin):commissioningServer(db,proof);
  await check();
  server.once('error',()=>{void db.$disconnect().finally(()=>process.exit(1));});
  server.listen(8080,'0.0.0.0',()=>console.log('FBMN_PRODUCTION_API_READY '+JSON.stringify(proof)));
  const stop=()=>server.close(()=>{void db.$disconnect().finally(()=>process.exit(0));});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
 }catch(error){await db.$disconnect();throw error;}
}
main().catch(()=>{console.error('FBMN_PRODUCTION_API_REFUSED');process.exit(1);});
