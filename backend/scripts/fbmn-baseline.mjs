// Independent fresh FBMN schema; never invoke the Tân Đô maintenance recipe.
// No CLI, credential reads, provider requests or remote dispatch.
import {readFileSync,readdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";

export const migrations=Object.freeze([
 ["20261130000000_initial","cf28df4891f6d1b31ea0a404eadd49f0cc522d0f"],
 ["20261201000000_catalog_account","a253a6d9b315f20b3b196faf446c94f329e24789"],
 ["20261201010000_ordering","aaf2bbd8231b3f2c84720c127d3f366d33fd013b"],
 ["20261202000000_intake","2b1f1c59f97df7dde387e650a0836c01db858c4b"],
 ["20261202010000_sales_contact","5276ae43a3cfa68604070ad31f12c0fc0206577c"],
 ["20261202020000_direct_sales","b505ecc2881807b9fd852ab760d65d3e4816b48d"],
 ["20261202030000_customer_contacts","fbc184aa32278b2e96b943b9897aeb489a964e25"],
 ["20261202040000_home_content","88734a4da8dea023b3bfe13902a2192ec92bb2ce"],
 ["20261205000000_product_packs","c86e31602bdb4af0ef6e58babf7413d4cac6aa7d"],
 ["20261206000000_customer_price_access","35f1ab5285cfd5d5d46ca30e9ab72b567484cb7b"],
 ["20261208000000_owner_staff_access","95a0619745f6e5139b8d5092d01f242249be77d5"],
 ["20261208010000_fbmn_catalog","bcdd4d37d4f01530e04c2877451dbbc3602a614e"],
 ["20261209000000_control_connector","a1fc44810d99e6f860556a1fcdcf018a23ec3b32"],
 ["20261213000000_catalog_unit_price","8a3882612dd074943fa873adb223e04f70d77320"],
 ["20261215000000_control_customer_invitation","b70dabee51be4e62740c0bf704182531be565f5c"],
].map(pair=>Object.freeze(pair)));
const receiptSql='CREATE TABLE "fbmn_schema_receipts" ("migration" TEXT NOT NULL PRIMARY KEY, "sha256" TEXT NOT NULL)';
const query="SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE substr(name,1,7) != 'sqlite_' AND sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END, name";
const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
const gitBlob=bytes=>createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
const fail=()=>new Error("FBMN baseline mismatch or nonempty unverified target");
function quote(name){if(!/^[A-Za-z0-9_]+$/.test(name))throw fail();return '"'+name+'"';}
function canonical(rows){return rows.map(({type,name,tbl_name,sql})=>({type,name,tbl_name,sql}));}
function equal(a,b){return JSON.stringify(a)===JSON.stringify(b);}
export function baselinePlan(){
 const root=new URL("../prisma/migrations/",import.meta.url);
 const dirs=readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort();
 if(!equal(dirs,migrations.map(([name])=>name)))throw fail();
 const db=new DatabaseSync(":memory:");
 try{
  const receipts=[];
  for(const [name,blob] of migrations){
   const bytes=readFileSync(new URL(name+"/migration.sql",root));
   if(gitBlob(bytes)!==blob)throw fail();
   db.exec(bytes.toString("utf8"));
   receipts.push({migration:name,sha256:sha256(bytes)});
  }
  if(db.prepare("PRAGMA foreign_key_check").all().length)throw fail();
  const state=db.prepare('SELECT id,paused,revision FROM "npp_access_state"').all();
  if(state.length!==1||state[0].id!=="local"||state[0].paused!==1||state[0].revision!==1)throw fail();
  const initial=canonical(db.prepare(query).all());
  if(initial.some(x=>!["table","index","trigger"].includes(x.type)))throw fail();
  for(const table of initial.filter(x=>x.type==="table"&&x.name!=="npp_access_state")){
   if(db.prepare("SELECT count(*) AS n FROM "+quote(table.name)).get().n!==0)throw fail();
  }
  db.exec(receiptSql);
  const schema=canonical(db.prepare(query).all());
  return {schema,receipts,sha256:sha256(JSON.stringify({schema,receipts}))};
 }finally{db.close();}
}
export async function inspectBaseline(client,plan=baselinePlan()){
 const rows=canonical((await client.execute(query)).rows);
 if(!rows.length){
  // The plan comparison intentionally omits generated SQLite internals;
  // the first-write gate must not mistake a database containing only
  // internal objects (for example sqlite_sequence) for an empty database.
  const count=(await client.execute("SELECT count(*) AS n FROM sqlite_schema")).rows;
  if(count.length!==1||count[0].n==null||Number(count[0].n)!==0)throw fail();
  return {state:"EMPTY",sha256:plan.sha256};
 }
 if(!equal(rows,plan.schema))throw fail();
 const found=(await client.execute('SELECT migration,sha256 FROM "fbmn_schema_receipts" ORDER BY migration')).rows.map(({migration,sha256})=>({migration,sha256}));
 if(!equal(found,plan.receipts))throw fail();
 const states=(await client.execute('SELECT id FROM "npp_access_state"')).rows;
 if(states.length!==1||states[0].id!=="local"||(await client.execute("PRAGMA foreign_key_check")).rows.length)throw fail();
 return {state:"INITIALIZED",sha256:plan.sha256};
}
// Atomic empty-only initializer tested with isolated local libSQL. No OWNER
// bootstrap or data import. Production must independently verify the target,
// protected policy, scoped credential and recovery before calling this.
export async function initializeEmptyBaseline(client,plan=baselinePlan()){
 const tx=await client.transaction("write");
 try{
  const before=await inspectBaseline(tx,plan);
  if(before.state==="EMPTY"){
   for(const item of plan.schema)await tx.execute(item.sql);
   await tx.execute('INSERT INTO "npp_access_state" (id,paused,revision,updatedAt) VALUES (\'local\',true,1,CURRENT_TIMESTAMP)');
   for(const row of plan.receipts)await tx.execute({sql:'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)',args:[row.migration,row.sha256]});
  }
  const after=await inspectBaseline(tx,plan);
  if(after.state!=="INITIALIZED")throw fail();
  await tx.commit();
  return after;
 }catch(e){await tx.rollback();throw e;}
 finally{tx.close();}
}
