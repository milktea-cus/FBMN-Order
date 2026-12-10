import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createClient} from "@libsql/client";
import {baselinePlan,initializeEmptyBaseline,inspectBaseline,migrations} from "./fbmn-baseline.mjs";
test("reviewed full FBMN baseline includes access and catalog constraints; atomic empty-only repeat",async()=>{
 const tmp=mkdtempSync(join(tmpdir(),"fbmn-schema-"));
 const db=createClient({url:"file:"+join(tmp,"fresh.db")}),bad=createClient({url:"file:"+join(tmp,"legacy.db")});
 try{
  const plan=baselinePlan();
  assert.equal(plan.receipts.length,migrations.length);assert.equal(migrations.length,13);
  assert.ok(plan.schema.some(x=>x.name==="orders_sales_staff_immutable"&&x.type==="trigger"));
  assert.ok(plan.schema.some(x=>x.name==="order_items_fbmn_snapshot_immutable"&&x.type==="trigger"));
  assert.equal((await inspectBaseline(db,plan)).state,"EMPTY");
  assert.equal((await initializeEmptyBaseline(db,plan)).state,"INITIALIZED");
  assert.deepEqual(await inspectBaseline(db,plan),{state:"INITIALIZED",sha256:plan.sha256});
  const state=(await db.execute('SELECT id,paused,revision FROM "npp_access_state"')).rows[0];
  assert.equal(state.id,"local");assert.equal(Number(state.paused),1);assert.equal(Number(state.revision),1);
  for(const name of ["users","admin_grants","customers","products","orders","order_items","staff_invitations","control_connector_state","control_command_receipts","control_owner_invites"]){
   assert.equal(Number((await db.execute('SELECT count(*) AS n FROM "'+name+'"')).rows[0].n),0);
  }
  assert.equal((await initializeEmptyBaseline(db,plan)).state,"INITIALIZED");
  await bad.execute('CREATE TABLE "users" (id TEXT PRIMARY KEY)');
  await bad.execute("INSERT INTO users VALUES ('synthetic')");
  await assert.rejects(()=>initializeEmptyBaseline(bad,plan),/baseline mismatch/);
  assert.equal(Number((await bad.execute("SELECT count(*) AS n FROM users")).rows[0].n),1);
  assert.equal((await bad.execute("SELECT name FROM sqlite_schema WHERE name='fbmn_schema_receipts'")).rows.length,0);
  await db.execute({sql:"DELETE FROM fbmn_schema_receipts WHERE migration=?",args:[migrations[0][0]]});
  await assert.rejects(()=>inspectBaseline(db,plan),/baseline mismatch/);
  await assert.rejects(()=>initializeEmptyBaseline(db,plan),/baseline mismatch/);
 }finally{db.close();bad.close();rmSync(tmp,{recursive:true,force:true});}
});

test("internal-only SQLite schema is not a fresh empty production database",async()=>{
 const tmp=mkdtempSync(join(tmpdir(),"fbmn-internal-schema-"));
 const db=createClient({url:"file:"+join(tmp,"old.db")});
 try{
  await db.execute('CREATE TABLE retired (id INTEGER PRIMARY KEY AUTOINCREMENT)');
  await db.execute('INSERT INTO retired DEFAULT VALUES');
  await db.execute('DROP TABLE retired');
  assert.ok((await db.execute("SELECT name FROM sqlite_schema")).rows.some(x=>x.name==="sqlite_sequence"));
  await assert.rejects(()=>inspectBaseline(db),/baseline mismatch/);
  await assert.rejects(()=>initializeEmptyBaseline(db),/baseline mismatch/);
  assert.deepEqual((await db.execute("SELECT name FROM sqlite_schema ORDER BY name")).rows.map(x=>x.name),["sqlite_sequence"]);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
