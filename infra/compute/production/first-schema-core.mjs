// Shared first-schema runtime. Plans are generated from reviewed, pinned Git
// migrations during CI; no SQL, target, or mutation is supplied by HTTP.
import {createHash} from 'node:crypto';
export const schemaQuery="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END, name";
export const receiptSql='CREATE TABLE "fbmn_schema_receipts" ("migration" TEXT NOT NULL PRIMARY KEY, "sha256" TEXT NOT NULL)';
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const canonical=rows=>rows.map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fail=()=>Error('first_schema_refused');
const quote=name=>{if(typeof name!=='string'||! /^[A-Za-z0-9_]+$/.test(name))throw fail();return '"'+name+'"';};
export const targets=Object.freeze({
 'fbmn-control':'libsql://fbmn-control-milktea.aws-ap-southeast-1.turso.io',
 'fbmn-order':'libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io',
});
// A single reviewed, additive Order catalog-price setting. Keep all original
// schema pins intact; a 14-receipt plan must reduce exactly to the old plan.
export const orderPriceMigration=Object.freeze({migration:'20261213000000_catalog_unit_price',sha256:'1788626684b1e38f0425d4de5660dc0a4dc26106685ad358ef7c8289eafccc11'});
export const orderPriceSql="ALTER TABLE \"products\" ADD COLUMN \"showUnitPrice\" BOOLEAN NOT NULL DEFAULT true;";
export const legacyOrderSchema='33ee840fd3b00a0f568d51b8921e4161d11969c0fdb630295eb560bacdc477fd';
export function previousOrderPricePlan(plan){
 if(plan?.instance!=='fbmn-order'||plan.receipts?.length!==14||!equal(plan.receipts[13],orderPriceMigration))throw fail();
 const addition=', "showUnitPrice" BOOLEAN NOT NULL DEFAULT true';
 let matched=0;
 const schema=plan.schema.map(row=>{
  if(row.type!=='table'||row.name!=='products')return row;
  if(row.sql.split(addition).length!==2)throw fail();
  matched++;
  return {...row,sql:row.sql.replace(addition,'')};
 });
 const receipts=plan.receipts.slice(0,13),sha256=hash(JSON.stringify({schema,receipts}));
 if(matched!==1||sha256!==legacyOrderSchema)throw fail();
 return {...plan,schema,receipts,sha256};
}
export const orderInvitationMigration=Object.freeze({migration:'20261215000000_control_customer_invitation',sha256:'c635fc7a1b0dda34a95b2be7b8a8a68c1dcf7a0462e329222f9eed96c1b15fcb'});
export const orderInvitationSql="CREATE TABLE \"control_customer_invitation\" (\"id\" TEXT NOT NULL PRIMARY KEY CHECK (\"id\"='local'), \"instanceId\" TEXT NOT NULL, \"version\" INTEGER NOT NULL CHECK (\"version\">=1), \"ownerId\" TEXT, \"ownerLockRevision\" TEXT, \"accessRevision\" INTEGER NOT NULL CHECK (\"accessRevision\">=1), \"code\" TEXT, \"routeRevision\" INTEGER, CHECK ((\"ownerId\" IS NULL)=(\"ownerLockRevision\" IS NULL)), CHECK ((\"code\" IS NULL)=(\"routeRevision\" IS NULL)), CHECK (\"code\" IS NULL OR (\"ownerId\" IS NOT NULL AND \"routeRevision\">=1)));";
export function previousOrderInvitationPlan(plan){
 if(plan?.instance!=='fbmn-order'||plan.receipts?.length!==15||!equal(plan.receipts[14],orderInvitationMigration))throw fail();
 const name='control_customer_invitation',rows=plan.schema.filter(r=>r.name===name);
 if(rows.length!==1||!equal(rows[0],{type:'table',name,tbl_name:name,sql:orderInvitationSql.slice(0,-1)}))throw fail();
 const schema=plan.schema.filter(r=>r.name!==name),receipts=plan.receipts.slice(0,14);
 const prior={...plan,schema,receipts,sha256:hash(JSON.stringify({schema,receipts}))};
 previousOrderPricePlan(prior);return prior;
}
export function validatePlan(plan){
 if(!plan||!Object.hasOwn(targets,plan.instance)||! /^[a-f0-9]{40}$/.test(plan.sourceSha??'')||
  !Array.isArray(plan.schema)||!Array.isArray(plan.receipts)||!(plan.instance==='fbmn-order'?[13,14,15]:[1]).includes(plan.receipts.length)||
  plan.sha256!==hash(JSON.stringify({schema:plan.schema,receipts:plan.receipts}))||
  plan.schema.some(x=>!['table','index','trigger'].includes(x.type)||typeof x.sql!=='string')||
  !plan.schema.some(x=>x.name==='fbmn_schema_receipts'&&x.type==='table'&&x.sql===receiptSql)||
  plan.receipts.some(x=>typeof x.migration!=='string'||! /^[a-f0-9]{64}$/.test(x.sha256)))throw fail();
 if(plan.instance==='fbmn-order'&&plan.receipts.length===14)previousOrderPricePlan(plan);
 if(plan.instance==='fbmn-order'&&plan.receipts.length===15)previousOrderInvitationPlan(plan);
 return plan;
}
export function runtimeConfig(env,plan){
 validatePlan(plan);
 const expected=targets[plan.instance],token=env.TURSO_AUTH_TOKEN;
 if(env.DATABASE_URL!==expected||(env.TURSO_DATABASE_URL!==undefined&&env.TURSO_DATABASE_URL!==expected)||
   typeof token!=='string'||!token||token!==token.trim())throw Error('db_target_or_token_refused');
 return {url:expected,authToken:token};
}
async function count(db,sql){
 const rows=(await db.execute(sql)).rows;
 if(rows.length!==1||rows[0].n==null||!Number.isSafeInteger(Number(rows[0].n)))throw fail();
 return Number(rows[0].n);
}
async function inspectSchema(db,plan){
 validatePlan(plan);
 const rows=canonical((await db.execute(schemaQuery)).rows);
 if(!rows.length){
  if(await count(db,"SELECT count(*) AS n FROM sqlite_schema")!==0)throw fail();
  return 'EMPTY';
 }
 if(!equal(rows,plan.schema))throw fail();
 const receipts=(await db.execute('SELECT migration,sha256 FROM "fbmn_schema_receipts" ORDER BY migration')).rows.map(({migration,sha256})=>({migration,sha256}));
 if(!equal(receipts,plan.receipts))throw fail();
 if((await db.execute('PRAGMA foreign_key_check')).rows.length)throw fail();
 return 'INITIALIZED';
}
// Production Control restarts must verify the existing schema and receipts,
// not require the registry to remain empty after the first successful create.
// This cannot authorize a bootstrap or relax Order's empty/paused check.
export async function inspectRegistrySchema(db,plan){
 if(plan?.instance!=='fbmn-control'||await inspectSchema(db,plan)!=='INITIALIZED')throw fail();
 return 'INITIALIZED';
}
export async function inspectFresh(db,plan){
 if(await inspectSchema(db,plan)==='EMPTY')return 'EMPTY';
 for(const row of plan.schema.filter(x=>x.type==='table')){
  if(row.name==='fbmn_schema_receipts')continue;
  if(plan.instance==='fbmn-order'&&row.name==='npp_access_state'){
   const states=(await db.execute('SELECT id,paused,revision FROM "npp_access_state"')).rows;
   if(states.length!==1||states[0].id!=='local'||Number(states[0].paused)!==1||Number(states[0].revision)!==1)throw fail();
  }else if(await count(db,'SELECT count(*) AS n FROM '+quote(row.name))!==0)throw fail();
 }
 return 'INITIALIZED';
}
export async function initializeFresh(client,plan){
 validatePlan(plan);
 // A successful read-only check must precede the write transaction. Recheck
 // everything under the transaction so an intervening writer cannot race it.
 const read=await client.transaction('read');
 try{await inspectFresh(read,plan);await read.commit();}finally{read.close();}
 const tx=await client.transaction('write');
 let before;
 try{
  before=await inspectFresh(tx,plan);
  if(before==='EMPTY'){
   for(const item of plan.schema)await tx.execute(item.sql);
   if(plan.instance==='fbmn-order')await tx.execute("INSERT INTO \"npp_access_state\" (id,paused,revision,updatedAt) VALUES ('local',true,1,CURRENT_TIMESTAMP)");
   for(const receipt of plan.receipts)await tx.execute({sql:'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)',args:[receipt.migration,receipt.sha256]});
  }
  if(await inspectFresh(tx,plan)!=='INITIALIZED')throw fail();
  await tx.commit();
 }catch(error){try{await tx.rollback();}catch{}throw error;}finally{tx.close();}
 const verify=await client.transaction('read');
 try{if(await inspectFresh(verify,plan)!=='INITIALIZED')throw fail();await verify.commit();}finally{verify.close();}
 return {status:'schema-ready',instance:plan.instance,sourceSha:plan.sourceSha,schemaSha256:plan.sha256,initialized:before==='EMPTY',businessEnabled:false};
}
export function healthResponse(method,path,receipt){
 if(method!=='GET'||path!=='/healthz')return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
 return Response.json(receipt??{status:'locked'},{status:receipt?200:503,headers:{'Cache-Control':'no-store'}});
}
