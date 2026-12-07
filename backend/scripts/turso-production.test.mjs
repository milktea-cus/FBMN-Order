import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { decodeInitialCatalog, initialCatalogOperation } from "./initial-catalog.mjs";
import { decodePackCommand, importPackCatalog } from "./pack-catalog.mjs";
import { priceAccessPlan, migratePriceAccess, packPlan, migratePacks, homePlan, migrateHome, salesPolishPlan, migrateSalesPolish, directSalesPlan, contactPlan, migrateContact, intakePlan, migrateIntake, orderingPlan, migrateOrdering, migrateOrderingWithProviderRecovery, rehearseOrderingRecovery, catalogPlan, migrateCatalog, startAfterAdminGrant, grantInitialAdmin, adminGrantFingerprint, initialize, inspect, reviewedPlan, TARGET, safeDiagnostic, probeHttp, runMaintenance, databaseToken, classifyHttpBody, credentialParts, mintScopedDbJwt, resolveMigrationToken } from "./turso-production.mjs";

async function local(run) {
  const dir = await mkdtemp(join(tmpdir(), "tando-baseline-"));
  const db = createClient({url: pathToFileURL(join(dir, "test.db")).href});
  try { await run(db); } finally { db.close(); await rm(dir, {recursive:true, force:true}); }
}

test("reviewed baseline is pinned to the original schema and fixed target", () => {
  assert.equal(TARGET, "https://tan-do-tando.aws-ap-southeast-1.turso.io");
  const plan = reviewedPlan();
  assert.equal(plan.schema.filter(x => x.type === "table").length, 11);
  assert.match(plan.sha256, /^[0-9a-f]{64}$/);
});

test("initialize only an empty local database, verify exact DDL, and reject reruns", async () => local(async db => {
  assert.deepEqual(await inspect(db), {state:"EMPTY", objects:0});
  const result = await initialize(db);
  assert.equal(result.state, "INITIALIZED");
  assert.equal((await inspect(db)).state, "INITIALIZED");
  await assert.rejects(initialize(db), /schema is not empty/);
  assert.equal((await db.execute('SELECT count(*) AS n FROM "users"')).rows[0].n, 0);
}));

test("refuse every nonempty schema and preserve existing data", async () => local(async db => {
  await db.execute("CREATE TABLE existing (id INTEGER PRIMARY KEY)");
  await db.execute("INSERT INTO existing VALUES (42)");
  assert.equal((await inspect(db)).state, "NONEMPTY_OR_DIFFERENT");
  await assert.rejects(initialize(db), /schema is not empty/);
  assert.equal((await db.execute("SELECT id FROM existing")).rows[0].id, 42);
}));

test("a failed DDL statement rolls back all prior DDL", async () => local(async db => {
  const plan = reviewedPlan();
  await assert.rejects(initialize(db, {...plan, steps:[...plan.steps, "CREATE TABLE \"users\" (id TEXT)"]}));
  assert.deepEqual(await inspect(db), {state:"EMPTY", objects:0});
}));

test("inspect refuses a changed schema or receipt", async () => local(async db => {
  await initialize(db);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong'");
  assert.equal((await inspect(db)).state, "RECEIPT_MISMATCH");
  await db.execute("ALTER TABLE users ADD COLUMN extra TEXT");
  assert.equal((await inspect(db)).state, "NONEMPTY_OR_DIFFERENT");
}));

test("an internal sqlite_sequence alone is not a fresh empty database", async () => local(async db => {
  await db.execute("CREATE TABLE previous (id INTEGER PRIMARY KEY AUTOINCREMENT)");
  await db.execute("INSERT INTO previous DEFAULT VALUES");
  await db.execute("DROP TABLE previous");
  assert.equal((await inspect(db)).state, "NONEMPTY_OR_DIFFERENT");
  await assert.rejects(initialize(db), /schema is not empty/);
}));

test("one-shot owner initialization is safe to repeat after a confirmed commit", async () => local(async db => {
  assert.equal((await runMaintenance(db, "initialize-empty")).state, "INITIALIZED");
  assert.equal((await runMaintenance(db, "initialize-empty")).state, "INITIALIZED");
}));

test("diagnostics reveal only approved status labels, not arbitrary upstream strings", () => {
  const secret = "do-not-log-this-secret";
  const err = Object.assign(new Error("SERVER_ERROR: Server returned HTTP status 401: " + secret), {
    code: "SERVER_ERROR", cause: {code:"ENOTFOUND", message: secret}
  });
  assert.equal(safeDiagnostic(err), "SERVER_ERROR, HTTP_401, ENOTFOUND");
  assert.equal(safeDiagnostic({code:secret,message:secret}), "UNCLASSIFIED");
});

test("HTTP probe is read-only, fixed-origin and suppresses credentials and response bodies", async () => {
  const token = "synthetic-token";
  const status = await probeHttp(token, async (url, options) => {
    assert.equal(url, TARGET + "/v2/pipeline");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(JSON.parse(options.body).requests[0].stmt.sql, "SELECT 1 AS probe");
    return new Response("never print this body", {status:401});
  });
  assert.equal(status, "HTTP_401_UNCLASSIFIED");
  assert.equal(await probeHttp(token, async () => Response.json({results:[{
    type:"ok",response:{type:"execute",result:{rows:[[{type:"integer",value:"1"}]]}}
  }]})), "HTTP_SELECT_1_OK");
});

test("normalizes only known pasted credential wrappers and never logs token", () => {
  const jwt = "eyJhIjoiYiJ9.eyJzY29wZSI6ImRiIn0.signature";
  assert.equal(databaseToken(jwt), jwt);
  assert.equal(databaseToken('"' + jwt + '"'), jwt);
  assert.equal(databaseToken("'Bearer " + jwt + "'"), jwt);
  assert.equal(databaseToken("Bearer " + jwt), jwt);
  assert.throws(() => databaseToken("turso_pat_example"), /not a Turso database JWT/);
  assert.throws(() => databaseToken(""), /secret is missing/);
});

test("safe HTTP error category classifies authentication versus request shape without printing body", async () => {
  assert.equal(classifyHttpBody({error: "Invalid JWT: secret eyJfake"}), "AUTH_TOKEN");
  assert.equal(classifyHttpBody({error: "Invalid request baton"}), "PROTOCOL_REQUEST");
  assert.equal(classifyHttpBody({error: "Unknown database name"}), "DATABASE_TARGET");
  assert.equal(classifyHttpBody({error: "some secret value"}), "UNCLASSIFIED");
  const result = await probeHttp("synthetic-token", async () =>
    Response.json({error: "Invalid JWT: sensitive-value"}, {status:400}), "v3");
  assert.equal(result, "HTTP_400_AUTH_TOKEN");
});

test("read-only HTTP v3 probe never changes host or SQL", async () => {
  const status = await probeHttp("synthetic-token", async (url, opts) => {
    assert.equal(url, TARGET + "/v3/pipeline");
    assert.equal(opts.redirect, "error");
    assert.equal(JSON.parse(opts.body).requests[0].stmt.sql, "SELECT 1 AS probe");
    return Response.json({error:"Unexpected request shape"}, {status:400});
  }, "v3");
  assert.equal(status, "HTTP_400_PROTOCOL_REQUEST");
});

test("accepts exact database JWT from environment assignment and official API JSON without changing JWT", () => {
  const jwt = "eyJhIjoiYiJ9.eyJzY29wZSI6ImRiIn0.signature";
  assert.equal(databaseToken("TURSO_AUTH_TOKEN=" + jwt), jwt);
  assert.equal(databaseToken("export TURSO_MIGRATION_TOKEN='" + jwt + "'"), jwt);
  assert.equal(databaseToken(JSON.stringify({jwt})), jwt);
  assert.equal(databaseToken(JSON.stringify({token:jwt})), jwt);
  assert.equal(credentialParts("turso_pat_" + "a".repeat(32)).kind, "platform");
  assert.throws(() => credentialParts("github_pat_" + "a".repeat(40)), /not a Turso database JWT/);
  assert.throws(() => credentialParts("turso_pat_example"), /not a Turso database JWT/);
});

test("short-lived Turso JWT exchange verifies exact existing database before mint", async () => {
  const platform = "turso_pat_" + "a".repeat(32);
  const minted = "header.payload.signature";
  const paths = [];
  const fake = async (url, opts) => {
    paths.push([url, opts.method]);
    assert.equal(opts.headers.Authorization, "Bearer " + platform);
    assert.equal(opts.redirect, "error");
    if (opts.method === "GET") return Response.json({database:{
      Name:"tan-do", Hostname:new URL(TARGET).hostname, block_writes:false
    }});
    return Response.json({jwt: minted});
  };
  assert.equal(await mintScopedDbJwt(platform, fake), minted);
  assert.deepEqual(paths, [
    ["https://api.turso.tech/v1/organizations/tando/databases/tan-do","GET"],
    ["https://api.turso.tech/v1/organizations/tando/databases/tan-do/auth/tokens?expiration=2h&authorization=full-access","POST"]
  ]);
});

test("mismatched platform database blocks mint", async () => {
  let called = 0;
  await assert.rejects(mintScopedDbJwt("turso_pat_"+"a".repeat(32), async (url, opts) => {
    called++;
    return Response.json({database:{Name:"another",Hostname:new URL(TARGET).hostname}});
  }), /identity\/hostname differs/);
  assert.equal(called, 1);
});

test("bad platform auth produces only HTTP status and does not echo token", async () => {
  await assert.rejects(mintScopedDbJwt("turso_pat_"+"secret".repeat(8), async () =>
    Response.json({error:"sensitive"}, {status:403})), /HTTP_403/);
});

test("existing database JWT is reused without contacting Turso Platform API", async () => {
  const jwt="header.payload.signature";
  let platformCalls=0,closed=0;
  const result=await resolveMigrationToken(jwt, async () => {
    platformCalls++;throw Error("should never call platform");
  }, () => ({
    execute: async sql => {assert.equal(sql, "SELECT 1 AS probe");return {rows:[{probe:1}]};},
    close: () => {closed++}
  }));
  assert.equal(result,jwt);
  assert.equal(platformCalls,0);
  assert.equal(closed,1);
});

test("JWT failing only SQL preflight can exchange as Turso Platform token", async () => {
  const jwt="header.payload.signature";
  const fake=async (url,opts) => opts.method==="GET" ?
    Response.json({database:{Name:"tan-do",Hostname:new URL(TARGET).hostname}}) :
    Response.json({jwt:"new.header.signature"});
  const result=await resolveMigrationToken(jwt,fake,()=>({
    execute:async()=>{throw Object.assign(new Error("Server returned HTTP status 400"),{code:"SERVER_ERROR"});},
    close:()=>{}
  }));
  assert.equal(result,"new.header.signature");
});

test("network errors do not cause Turso platform credential exchange", async () => {
  const jwt="header.payload.signature";
  let called=0;
  await assert.rejects(resolveMigrationToken(jwt,async()=>{called++;},()=>({
    execute:async()=>{throw Object.assign(new Error("temporary timeout"),{code:"ETIMEDOUT"});},
    close:()=>{}
  })), /temporary timeout/);
  assert.equal(called,0);
});


// Disposable synthetic subjects; never read or embed the production input.
const ownerFixture = {subject:"00000000-0000-4000-8000-000000000001",email:"owner@example.invalid"};
const otherFixture = {subject:"00000000-0000-4000-8000-000000000002",email:"customer@example.invalid"};
const grantPlan = () => ({...reviewedPlan(),adminGrantFingerprint:adminGrantFingerprint(ownerFixture.subject,ownerFixture.email)});
const grantRaw = JSON.stringify(ownerFixture);
const insertUser = (db, identity, role="CUSTOMER", active=1) => db.execute({
  sql:'INSERT INTO users (id,"authSubject",email,role,active,"createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)',
  args:[identity.subject,identity.subject,identity.email,role,active,"2026-12-01T00:00:00.000Z","2026-12-01T00:00:00.000Z"],
});
const roleFor = async (db, identity) => (await db.execute({
  sql:'SELECT role,active FROM users WHERE "authSubject"=?',args:[identity.subject],
})).rows[0]?.role;

test("initial grant creates only the reviewed verified identity's business admin; receipt is durable",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await insertUser(db,otherFixture);
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"GRANTED");
  assert.equal(await roleFor(db,ownerFixture),"ADMIN");
  assert.equal(await roleFor(db,otherFixture),"CUSTOMER");
  assert.equal((await inspect(db,plan)).state,"INITIALIZED");
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"ALREADY_GRANTED");
  assert.equal((await db.execute('SELECT count(*) AS n FROM tando_schema_migrations')).rows[0].n,2);
}));

test("existing matching customer is promoted without deleting associated business profile",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await insertUser(db,ownerFixture);
  await db.execute({sql:'INSERT INTO customers (id,"userId",code,name,"updatedAt") VALUES (?,?,?,?,?)',
    args:["profile",ownerFixture.subject,"KH-test","Synthetic owner","2026-12-01T00:00:00.000Z"]});
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"GRANTED");
  assert.equal((await db.execute('SELECT name FROM customers WHERE id=\'profile\'')).rows[0].name,"Synthetic owner");
  await db.execute({sql:'UPDATE users SET role=\'CUSTOMER\' WHERE "authSubject"=?',args:[ownerFixture.subject]});
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"CONSUMED");
  assert.equal(await roleFor(db,ownerFixture),"CUSTOMER");
}));

test("consumed grant never reactivates, restores deleted accounts, or repeats a grant",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await grantInitialAdmin(db,grantRaw,plan);
  await db.execute('UPDATE users SET active=0');
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"CONSUMED");
  assert.equal((await db.execute('SELECT active FROM users')).rows[0].active,0);
  await db.execute('DELETE FROM users');
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"CONSUMED");
  assert.equal((await db.execute('SELECT count(*) AS n FROM users')).rows[0].n,0);
}));

test("grant refuses wrong fingerprint, extra input, empty schema, conflicts, disabled account and preexisting admin",async()=>{
  const plan=grantPlan();
  await local(async db=>{
    await assert.rejects(grantInitialAdmin(db,grantRaw,plan),/initialized schema/);
    assert.deepEqual(await inspect(db,plan),{state:"EMPTY",objects:0});
    await initialize(db,plan);
    for(const raw of [JSON.stringify(otherFixture),JSON.stringify({...ownerFixture,role:"ADMIN"}),"{",JSON.stringify({...ownerFixture,email:ownerFixture.email.toUpperCase()})]){
      await assert.rejects(grantInitialAdmin(db,raw,plan),/initial admin grant input|Initial admin identity/);
    }
    await insertUser(db,{...otherFixture,email:ownerFixture.email});
    await assert.rejects(grantInitialAdmin(db,grantRaw,plan),/identity conflict/);
    assert.equal(await roleFor(db,otherFixture),"CUSTOMER");
    assert.equal((await db.execute('SELECT count(*) AS n FROM tando_schema_migrations')).rows[0].n,1);
  });
  await local(async db=>{
    await initialize(db,plan);
    await insertUser(db,ownerFixture,"CUSTOMER",0);
    await assert.rejects(grantInitialAdmin(db,grantRaw,plan),/not an active customer/);
    assert.equal(await roleFor(db,ownerFixture),"CUSTOMER");
  });
  await local(async db=>{
    await initialize(db,plan);
    await insertUser(db,otherFixture,"ADMIN");
    await assert.rejects(grantInitialAdmin(db,grantRaw,plan),/admin already exists/);
    assert.equal(await roleFor(db,ownerFixture),undefined);
  });
});

test("unknown or tampered grant receipt makes baseline inspection fail closed",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await grantInitialAdmin(db,grantRaw,plan);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261201_initial_admin_grant'");
  assert.equal((await inspect(db,plan)).state,"RECEIPT_MISMATCH");
  await assert.rejects(grantInitialAdmin(db,grantRaw,plan),/initialized schema/);
}));


test("production startup waits for grant readback and closes maintenance before starting API",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  let closed=false, started=0;
  const maintenance={
    execute:(...args)=>db.execute(...args),
    transaction:(...args)=>db.transaction(...args),
    close:()=>{closed=true;},
  };
  const start=async()=>{
    assert.equal(closed,true);
    assert.equal(await roleFor(db,ownerFixture),"ADMIN");
    assert.equal((await db.execute("SELECT count(*) AS n FROM tando_schema_migrations")).rows[0].n,2);
    started++;
  };
  assert.equal(await startAfterAdminGrant(maintenance,()=>grantRaw,start,plan),"GRANTED");
  assert.equal(started,1);
  await db.execute('UPDATE users SET role=\'CUSTOMER\'');
  const restart=async()=>{assert.equal(await roleFor(db,ownerFixture),"CUSTOMER"); started++;};
  assert.equal(await startAfterAdminGrant(maintenance,()=>grantRaw,restart,plan),"CONSUMED");
  assert.equal(started,2);
}));

test("production startup never exposes HTTP after missing, invalid, conflicting or rejected grant",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  let started=0,closed=0;
  const start=()=>{started++;};
  const maintenance={
    execute:(...args)=>db.execute(...args),
    transaction:(...args)=>db.transaction(...args),
    close:()=>{closed++;},
  };
  await assert.rejects(startAfterAdminGrant(maintenance,()=>{throw Error("missing input");},start,plan),/missing input/);
  await assert.rejects(startAfterAdminGrant(maintenance,()=>"{",start,plan),/Invalid initial admin grant/);
  await insertUser(db,{...otherFixture,email:ownerFixture.email});
  await assert.rejects(startAfterAdminGrant(maintenance,()=>grantRaw,start,plan),/identity conflict/);
  await assert.rejects(startAfterAdminGrant({...maintenance,transaction:async()=>{throw Error("transaction refused");}},()=>grantRaw,start,plan),/transaction refused/);
  assert.equal(started,0);
  assert.equal(closed,4);
  assert.equal((await db.execute('SELECT count(*) AS n FROM users WHERE role=\'ADMIN\'')).rows[0].n,0);
  assert.equal((await db.execute('SELECT count(*) AS n FROM tando_schema_migrations')).rows[0].n,1);
}));

test("startup refuses an empty database without creating a schema or starting API",async()=>local(async db=>{
  let started=false,closed=false;
  const maintenance={execute:(...args)=>db.execute(...args),close:()=>{closed=true;}};
  await assert.rejects(startAfterAdminGrant(maintenance,()=>grantRaw,()=>{started=true;},grantPlan()),/First schema not confirmed/);
  assert.equal(started,false);
  assert.equal(closed,true);
  assert.deepEqual(await inspect(db,grantPlan()),{state:"EMPTY",objects:0});
}));


test("catalog migration is additive, requires verified grant, preserves data and is repeatable", async()=>local(async db=>{
  const plan=grantPlan();
  assert.equal(catalogPlan().schema.filter(x=>x.type==="table").length,4);
  await initialize(db,plan);
  await assert.rejects(migrateCatalog(db,plan),/administrator receipt/);
  await grantInitialAdmin(db,grantRaw,plan);
  await db.execute("INSERT INTO product_groups (id,name,updatedAt) VALUES ('g','Synthetic group',CURRENT_TIMESTAMP)");
  await db.execute("INSERT INTO products (id,groupId,sku,name,unit,priceVnd,updatedAt) VALUES ('p','g','SKU','Synthetic product','Chai',100,CURRENT_TIMESTAMP)");
  const before=await db.execute("SELECT * FROM products");
  assert.equal((await migrateCatalog(db,plan)).catalog,true);
  assert.equal((await migrateCatalog(db,plan)).catalog,true);
  assert.deepEqual((await db.execute("SELECT * FROM products")).rows,before.rows);
  await assert.rejects(db.execute("INSERT INTO product_variants (id,productId,sku,value1,priceVnd) VALUES ('v','p','VAR','A',1.5)"));
  assert.equal(await grantInitialAdmin(db,grantRaw,plan),"ALREADY_GRANTED");
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261201000000_catalog_account'");
  assert.equal((await inspect(db,plan)).state,"RECEIPT_MISMATCH");
  await assert.rejects(migrateCatalog(db,plan),/exact initialized schema/);
}));

test("empty ordering recovery rehearses and rolls back DDL, refuses business rows", async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);
  const before=await inspect(db,plan);
  await rehearseOrderingRecovery(db,plan);
  assert.deepEqual(await inspect(db,plan),before);
  await db.execute("INSERT INTO product_groups (id,name,updatedAt) VALUES ('g','Synthetic group',CURRENT_TIMESTAMP)");
  await assert.rejects(migrateOrdering(db,plan,{emptyRecovery:true}),/verified backup\/recovery required/);
  assert.deepEqual(await inspect(db,plan),before);
  assert.equal((await db.execute('SELECT count(*) AS n FROM product_groups')).rows[0].n,1);
  await db.execute("DELETE FROM product_groups WHERE id='g'");
  assert.equal((await migrateOrdering(db,plan,{emptyRecovery:true})).ordering,true);
  assert.equal((await migrateOrdering(db,plan,{emptyRecovery:true})).ordering,true);
  assert.equal(Number((await db.execute('SELECT count(*) AS n FROM users')).rows[0].n),1);
}));

test("intake migration requires ordering receipts, preserves existing data and rejects altered receipts", async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan); await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan); await migrateCatalog(db,plan);
  await assert.rejects(migrateIntake(db,plan),/verified LOT 05/);
  await migrateOrdering(db,plan);
  await db.execute("INSERT INTO product_groups (id,name,updatedAt) VALUES ('g','Synthetic group',CURRENT_TIMESTAMP)");
  const before=await inspect(db,plan);
  await assert.rejects(runMaintenance(db,"verify-intake",plan),/Verified LOT 06/);
  assert.deepEqual(await inspect(db,plan),before);
  assert.equal(intakePlan().schema.length,4);
  const after=await migrateIntake(db,plan);
  assert.equal(after.objects,before.objects+4);assert.equal(after.intake,true);
  assert.deepEqual(await migrateIntake(db,plan),after);
  const readOnly={execute:async(sql)=>{
    const statement=typeof sql==="string"?sql:sql.sql;
    assert.match(statement,/^\s*(SELECT|PRAGMA foreign_key_check)/i);
    return db.execute(sql);
  }};
  assert.deepEqual(await runMaintenance(readOnly,"verify-intake",plan),after);
  assert.equal(Number((await db.execute('SELECT count(*) AS n FROM product_groups')).rows[0].n),1);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261202000000_intake'");
  await assert.rejects(migrateIntake(db,plan));
  await assert.rejects(runMaintenance(db,"verify-intake",plan));
}));

test("provider recovery requires a fresh parent-verified readable fork and matching source counts before DDL", async()=>local(async source=>local(async backup=>{
  const plan=grantPlan();
  for (const db of [source,backup]) {
    await initialize(db,plan);
    await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
    await migrateCatalog(db,plan);
    await db.execute("INSERT INTO product_groups (id,name,updatedAt) VALUES ('g','Synthetic group',CURRENT_TIMESTAMP)");
  }
  const runId="123456", name="tan-do-lot05-recovery-"+runId;
  const collection="https://api.turso.tech/v1/organizations/tando/databases";
  const host=name+"-tando.aws-ap-southeast-1.turso.io";
  const raw="turso_pat_"+ "x".repeat(20);
  const created={Name:name,DbId:"backup-id",Hostname:host};
  const calls=[];
  const mock=(failure)=>async(url,opts)=>{
    assert.equal(opts.headers.Authorization,"Bearer "+raw);
    assert.equal(opts.redirect,"error");
    calls.push([url,opts.method]);
    if (url===collection+"/tan-do" && opts.method==="GET")
      return Response.json({database:{Name:"tan-do",DbId:"source-id",Hostname:new URL(TARGET).hostname,group:"default"}});
    if (url===collection && opts.method==="POST") {
      assert.deepEqual(JSON.parse(opts.body),{name,group:"default",seed:{type:"database",name:"tan-do"}});
      return failure==="permission"?new Response("denied",{status:403}):Response.json({database:created});
    }
    if (url===collection+"/"+name && opts.method==="GET")
      return Response.json({database:{...created,group:"default",parent:{
        id:failure==="parent"?"other":"source-id",name:"tan-do",branched_at:new Date().toISOString()}}});
    if (url===collection+"/"+name+"/auth/tokens?expiration=1h&authorization=read-only" && opts.method==="POST")
      return Response.json({jwt:"aaa.bbb.ccc"});
    throw new Error("Unexpected mocked URL");
  };
  const factory=opts=>{
    assert.deepEqual(opts,{url:"https://"+host,authToken:"aaa.bbb.ccc"});
    return {execute:(...a)=>backup.execute(...a),batch:(...a)=>backup.batch(...a),close:()=>{}};
  };
  for (const failure of ["permission","parent"]) {
    await assert.rejects(migrateOrderingWithProviderRecovery(source,raw,runId,plan,mock(failure),factory));
    assert.equal((await inspect(source,plan)).ordering,undefined);
  }
  await source.execute("INSERT INTO product_groups (id,name,updatedAt) VALUES ('g2','New group',CURRENT_TIMESTAMP)");
  await assert.rejects(migrateOrderingWithProviderRecovery(source,raw,runId,plan,mock(),factory),/row counts changed/);
  assert.equal((await inspect(source,plan)).ordering,undefined);
  await source.execute("DELETE FROM product_groups WHERE id='g2'");
  assert.equal((await migrateOrderingWithProviderRecovery(source,raw,runId,plan,mock(),factory)).ordering,true);
  assert.equal((await inspect(backup,plan)).ordering,undefined);
  const n=calls.length;
  assert.equal((await migrateOrderingWithProviderRecovery(source,raw,runId,plan,mock(),factory)).ordering,true);
  assert.equal(calls.length,n);
})));

test("ordering migration requires catalog receipt, preserves existing data and rejects tampering", async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);
  await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await assert.rejects(migrateOrdering(db,plan),/verified catalog/);
  await migrateCatalog(db,plan);
  assert.equal(orderingPlan().schema.length,2);
  assert.equal((await migrateOrdering(db,plan)).ordering,true);
  assert.equal((await migrateOrdering(db,plan)).ordering,true);
  assert.equal((await inspect(db,plan)).catalog,true);
  assert.equal(Number((await db.execute("SELECT count(*) AS n FROM users WHERE role='ADMIN'")).rows[0].n),1);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261201010000_ordering'");
  assert.equal((await inspect(db,plan)).state,"RECEIPT_MISMATCH");
  await assert.rejects(migrateOrdering(db,plan));
}));

test("contact migration is additive and requires exact intake receipts",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);
  await assert.rejects(migrateContact(db,plan),/verified LOT 06/);
  await migrateIntake(db,plan);
  const before=await inspect(db,plan);
  await assert.rejects(runMaintenance(db,"verify-contact",plan),/Verified sales contact/);
  assert.equal(contactPlan().schema.length,1);
  const after=await migrateContact(db,plan);
  assert.equal(after.contact,true);assert.equal(after.objects,before.objects+1);
  await db.execute("INSERT INTO sales_contact (id,phone) VALUES ('sales','0900000000')");
  assert.deepEqual(await migrateContact(db,plan),after);
  const readOnly={execute:async(sql)=>{
    const statement=typeof sql==="string"?sql:sql.sql;
    assert.match(statement,/^\s*(SELECT|PRAGMA foreign_key_check)/i);
    return db.execute(sql);
  }};
  assert.deepEqual(await runMaintenance(readOnly,"verify-contact",plan),after);
  assert.equal((await db.execute("SELECT phone FROM sales_contact WHERE id='sales'")).rows[0].phone,"0900000000");
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261202010000_sales_contact'");
  await assert.rejects(runMaintenance(db,"verify-contact",plan));
  await assert.rejects(migrateContact(db,plan));
}));

test("direct sales rebuild preserves dependent rows, null identity and pinned receipts",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await assert.rejects(migrateSalesPolish(db,plan),/verified sales contact/);
  await migrateContact(db,plan);
  const admin=(await db.execute("SELECT id FROM users WHERE role='ADMIN'")).rows[0].id;
  await db.execute("INSERT INTO users(id,authSubject,email,updatedAt) VALUES ('fixture-user','fixture-subject','fixture@example.invalid','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO customers(id,userId,code,name,updatedAt) VALUES ('fixture-customer','fixture-user','KH-fixture','Fixture','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO customer_addresses(id,customerId,label,recipient,phone,address,updatedAt) VALUES ('addr','fixture-customer','Home','Fixture','000','Synthetic','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO address_locations VALUES ('addr',10.1,105.2)");
  await db.execute("INSERT INTO customer_invoices(customerId,legalName) VALUES ('fixture-customer','Fixture')");
  await db.execute("INSERT INTO customer_carts VALUES ('fixture-customer','version','[]','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO orders(id,customerId,code,idempotencyKey,totalVnd,recipient,phone,addressSnapshot,updatedAt) VALUES ('order','fixture-customer','DH-fixture','idem',400,'Fixture','000','Synthetic','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO order_items(id,orderId,skuSnapshot,nameSnapshot,unitSnapshot,quantity,unitPriceVnd,lineTotalVnd) VALUES ('line','order','SKU','Fixture','Cai',2,200,400)");
  await db.execute({sql:"INSERT INTO order_status_history(id,orderId,actorId,toStatus) VALUES ('history','order',?,'NEW')",args:[admin]});
  await db.execute("INSERT INTO order_checkouts VALUES ('order','hash','{}')");
  await db.execute({sql:"INSERT INTO order_revisions(id,orderId,actorId,requestHash,kind,reason,beforeJson,afterJson) VALUES ('revision','order',?,'hash','EDIT','fixture','{}','{}')",args:[admin]});
  const tables=["customers","customer_addresses","address_locations","customer_invoices","customer_carts","orders","order_items","order_status_history","order_checkouts","order_revisions"];
  const before=await Promise.all(tables.map(async t=>(await db.execute('SELECT * FROM "'+t+'"')).rows));
  assert.equal(directSalesPlan().schema.length,5);
  const migrated=await migrateSalesPolish(db,plan);
  assert.equal(migrated.directSales,true);
  assert.equal(migrated.salesPolish,true);
  const after=await Promise.all(tables.map(async t=>(await db.execute('SELECT * FROM "'+t+'"')).rows));
  assert.deepEqual(after,before);
  await db.execute("INSERT INTO customers(id,name,updatedAt) VALUES ('manual-a','Manual A','2026-12-02T00:00:00Z'),('manual-b','Manual B','2026-12-02T00:00:00Z')");
  assert.equal((await db.execute("SELECT count(*) AS n FROM customers WHERE userId IS NULL AND code IS NULL")).rows[0].n,2);
  assert.deepEqual(await migrateSalesPolish(db,plan),migrated);
  const readOnly={execute:async(sql)=>{
    const statement=typeof sql==="string"?sql:sql.sql;
    assert.match(statement,/^\s*(SELECT|PRAGMA foreign_key_check)/i);
    return db.execute(sql);
  }};
  assert.deepEqual(await runMaintenance(readOnly,"verify-sales-polish",plan),migrated);
  assert.equal((await db.execute("PRAGMA foreign_key_check")).rows.length,0);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261202020000_direct_sales'");
  await assert.rejects(runMaintenance(db,"verify-sales-polish",plan));
  await assert.rejects(migrateSalesPolish(db,plan));
}));

test("one combined migration from LOT 07, preserves prior customers and both receipts",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await assert.rejects(migrateSalesPolish(db,plan),/verified sales contact/);
  await migrateContact(db,plan);
  await assert.rejects(runMaintenance(db,"verify-sales-polish",plan));
  await db.execute("INSERT INTO users(id,authSubject,email,updatedAt) VALUES ('combined-user','combined-subject','combined@example.invalid','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO customers(id,userId,code,name,updatedAt) VALUES ('combined-customer','combined-user','KH-combined','Fixture','2026-12-02T00:00:00Z')");
  const original=(await db.execute("SELECT * FROM customers")).rows;
  const prior=await inspect(db,plan);
  for(const retired of ["migrate-direct-sales","verify-direct-sales"]){
    await assert.rejects(runMaintenance(db,retired,plan),/combined sales/);
    assert.deepEqual(await inspect(db,plan),prior);
  }
  assert.equal(salesPolishPlan().schema.length,1);
  const result=await migrateSalesPolish(db,plan);
  assert.equal(result.directSales,true);assert.equal(result.salesPolish,true);
  assert.deepEqual((await db.execute("SELECT * FROM customers")).rows,original);
  await db.execute("INSERT INTO customer_contacts VALUES ('combined-customer','0900000000')");
  await assert.rejects(db.execute("UPDATE customer_contacts SET zalo='invalid'"));
  assert.deepEqual(await migrateSalesPolish(db,plan),result);
  assert.deepEqual(await runMaintenance(db,"verify-sales-polish",plan),result);
  assert.equal((await db.execute("SELECT zalo FROM customer_contacts")).rows[0].zalo,"0900000000");
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261202030000_customer_contacts'");
  await assert.rejects(runMaintenance(db,"verify-sales-polish",plan));
  await assert.rejects(migrateSalesPolish(db,plan));
}));


test("LOT 09B pinned additive migration preserves existing rows, verifies receipts and refuses tampering",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);await migrateContact(db,plan);
  await assert.rejects(migrateHome(db,plan),/combined sales/);
  await migrateSalesPolish(db,plan);
  await assert.rejects(runMaintenance(db,"verify-home",plan),/home schema/);
  const original=(await db.execute("SELECT * FROM users")).rows;
  assert.equal(homePlan().schema.length,2);
  const migrated=await migrateHome(db,plan);
  assert.equal(migrated.home,true);
  assert.deepEqual((await db.execute("SELECT * FROM users")).rows,original);
  assert.equal((await db.execute("SELECT count(*) AS n FROM home_content")).rows[0].n,0);
  assert.equal((await db.execute("SELECT count(*) AS n FROM home_popup_dismissals")).rows[0].n,0);
  assert.deepEqual(await migrateHome(db,plan),migrated);
  assert.deepEqual(await runMaintenance(db,"verify-home",plan),migrated);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261202040000_home_content'");
  await assert.rejects(runMaintenance(db,"verify-home",plan));
  await assert.rejects(migrateHome(db,plan));
}));

test("initial catalog seed preserves company SKU identity, per-variant prices, pack notes and existing rows",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await migrateContact(db,plan);await migrateSalesPolish(db,plan);await migrateHome(db,plan);
  const fixture={format:1,groups:[[1,"Synthetic"]],products:[
    [1,"FIXTURE-A","Synthetic single","Chai",1100,null,"1 thùng: 12 chai",[]],
    [1,"TD-FAM-AABBCCDDEEFF","Synthetic family","Chai",2100,"Hương vị","",[
      ["FIXTURE-B","A",2100,"1 thùng: 6 chai"],["FIXTURE-C","B",3100,"1 thùng: 12 chai"]]],
  ]};
  const encoded=Buffer.from(JSON.stringify(fixture));
  const expected={sha256:createHash("sha256").update(encoded).digest("hex"),groups:1,products:2,variants:2,sellable:3};
  const data=decodeInitialCatalog(gzipSync(encoded).toString("base64"),expected);
  assert.throws(()=>decodeInitialCatalog(gzipSync(encoded).toString("base64")),/digest/);
  await db.execute("INSERT INTO product_groups(id,name,updatedAt) VALUES ('existing','Existing','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO products(id,groupId,sku,name,unit,priceVnd,updatedAt) VALUES ('existing','existing','OTHER','Existing','Chai',800,'2026-12-02T00:00:00Z')");
  const before=await initialCatalogOperation(db,data,{plan});
  assert.equal(before.sellable,3);assert.equal(before.newProducts,2);
  assert.equal((await db.execute("SELECT count(*) n FROM products")).rows[0].n,1);
  const seeded=await initialCatalogOperation(db,data,{plan,write:true});
  assert.deepEqual(seeded,before);
  assert.equal((await db.execute("SELECT priceVnd FROM products WHERE sku='OTHER'")).rows[0].priceVnd,800);
  const prices=(await db.execute("SELECT sku,priceVnd FROM product_variants ORDER BY sku")).rows;
  assert.deepEqual(prices.map(r=>[r.sku,Number(r.priceVnd)]),[["FIXTURE-B",2100],["FIXTURE-C",3100]]);
  assert.match((await db.execute("SELECT description FROM product_details WHERE optionName1 IS NOT NULL")).rows[0].description,/SKU FIXTURE-C: 1 thùng: 12 chai/);
  const repeat=await initialCatalogOperation(db,data,{plan,write:true});
  assert.equal(repeat.newProducts,0);assert.equal(repeat.newVariants,0);
  await db.execute("UPDATE product_variants SET priceVnd=9900 WHERE sku='FIXTURE-B'");
  await assert.rejects(initialCatalogOperation(db,data,{plan,write:true}),/conflicts/);
  assert.equal(Number((await db.execute("SELECT priceVnd FROM product_variants WHERE sku='FIXTURE-B'")).rows[0].priceVnd),9900);
}));

test("SKU-01 migration is additive, idempotent, and requires verified receipts",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await migrateContact(db,plan);await migrateSalesPolish(db,plan);
  await assert.rejects(migratePacks(db,plan),/home schema/);
  await migrateHome(db,plan);
  await db.execute("INSERT INTO product_groups(id,name,updatedAt) VALUES ('pack-group','Synthetic pack group','2026-12-02T00:00:00Z')");
  await db.execute("INSERT INTO products(id,groupId,sku,name,unit,priceVnd,updatedAt) VALUES ('pack-base','pack-group','PACK-BASE','Synthetic','Chai',800,'2026-12-02T00:00:00Z')");
  const old=(await db.execute("SELECT * FROM products")).rows;
  await assert.rejects(runMaintenance(db,"verify-packs",plan),/pack schema/);
  assert.equal(packPlan().schema.length,2);
  const result=await migratePacks(db,plan);
  assert.equal(result.packs,true);
  assert.deepEqual((await db.execute("SELECT * FROM products")).rows,old);
  assert.deepEqual(await migratePacks(db,plan),result);
  assert.deepEqual(await runMaintenance(db,"verify-packs",plan),result);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261205000000_product_packs'");
  await assert.rejects(runMaintenance(db,"verify-packs",plan));
  await assert.rejects(migratePacks(db,plan));
}));


test("private SKU pack import stages exact retail/variant links once, keeps local catalog, and activates only unchanged eligible source rows",async()=>local(async db=>{
  const fixture={format:1,rows:[
    ["BASE-A","BOX-A","Chai","Thùng",6,550,true],
    ["VAR-B","BOX-B","Chai","Thùng",12,1250,true],
    ["BASE-C","BOX-C","Chai","Thùng",6,null,true],
    ["BASE-D","BOX-D","Chai","Thùng",6,900,false],
    ["BASE-E","BOX-E","Hộp","Thùng",6,700,true],
    ["MISSING","BOX-F","Chai","Thùng",6,800,true],
    ["BASE-G","BOX-G","Chai","Thùng",6,800,true],
    ["BASE-H","BOX-H","Chai","Thùng",6,800,true],
  ]};
  const bytes=Buffer.from(JSON.stringify(fixture));
  const expected={sha256:createHash("sha256").update(bytes).digest("hex"),count:8,active:7,positiveActive:6};
  const plan={...grantPlan(),packCatalogDigest:expected.sha256};
  const revision="a".repeat(40),encoded=gzipSync(bytes).toString("base64");
  const command=mode=>decodePackCommand(mode+":"+revision+":"+encoded,revision,expected);
  assert.equal(decodePackCommand(encoded,revision,expected),null);
  assert.equal(decodePackCommand("disabled",revision,expected),null);
  assert.equal(decodePackCommand("stage:"+"b".repeat(40)+":"+encoded,revision,expected),null);
  assert.throws(()=>decodePackCommand("stage:"+revision+":"+encoded,revision),/digest/);
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await migrateContact(db,plan);await migrateSalesPolish(db,plan);await migrateHome(db,plan);
  await assert.rejects(importPackCatalog(db,command("stage"),plan),/migration receipt/);
  await migratePacks(db,plan);
  await assert.rejects(importPackCatalog(db,command("activate"),plan),/Stage receipt/);
  const stamp="2026-12-05T00:00:00Z";
  await db.execute({sql:"INSERT INTO product_groups(id,name,updatedAt) VALUES ('local-group','Local category',?)",args:[stamp]});
  for(const code of ["BASE-A","FAMILY","BASE-C","BASE-D","BASE-E","BASE-G","BASE-H","BOX-G"]){
    await db.execute({sql:"INSERT INTO products(id,groupId,sku,name,unit,priceVnd,active,updatedAt) VALUES (?,'local-group',?,'Local name','Chai',100,?,?)",
      args:[code,code,code==="BASE-H"?0:1,stamp]});
  }
  await db.execute("INSERT INTO product_variants(id,productId,sku,value1,priceVnd) VALUES ('variant-b','FAMILY','VAR-B','Local variant',125)");
  const groups=(await db.execute("SELECT * FROM product_groups")).rows;
  const base=(await db.execute("SELECT * FROM products ORDER BY id")).rows;
  const variants=(await db.execute("SELECT * FROM product_variants")).rows;
  const stage=await importPackCatalog(db,command("stage"),plan);
  assert.equal(stage.staged,5);assert.equal(stage.eligible,2);assert.equal(stage.conflict,1);
  assert.equal(stage.missingBase,1);assert.equal(stage.unitMismatch,1);
  assert.equal((await inspect(db,plan)).packCatalogStaged,true);
  assert.deepEqual((await db.execute("SELECT * FROM product_groups")).rows,groups);
  assert.deepEqual((await db.execute("SELECT * FROM products WHERE id NOT LIKE 'td-pack-%' ORDER BY id")).rows,base);
  assert.deepEqual((await db.execute("SELECT * FROM product_variants")).rows,variants);
  assert.equal((await db.execute("SELECT count(*) n FROM products WHERE id LIKE 'td-pack-%' AND active=1")).rows[0].n,0);
  assert.equal((await db.execute("SELECT baseVariantId FROM product_packs l JOIN products c ON c.id=l.cartonProductId WHERE c.sku='BOX-B'")).rows[0].baseVariantId,"variant-b");
  assert.deepEqual(await importPackCatalog(db,command("stage"),plan),{alreadyApplied:true});
  // An admin price edit must not be overwritten or silently activated.
  await db.execute("UPDATE products SET priceVnd=999 WHERE sku='BOX-B'");
  const activated=await importPackCatalog(db,command("activate"),plan);
  assert.equal(activated.activated,1);
  assert.equal((await db.execute("SELECT active FROM products WHERE sku='BOX-A'")).rows[0].active,1);
  assert.equal((await db.execute("SELECT active FROM products WHERE sku='BOX-B'")).rows[0].active,0);
  assert.equal((await db.execute("SELECT priceVnd FROM products WHERE sku='BOX-B'")).rows[0].priceVnd,999);
  assert.equal((await inspect(db,plan)).packCatalogActivated,true);
  await db.execute("UPDATE products SET active=0 WHERE sku='BOX-A'");
  assert.deepEqual(await importPackCatalog(db,command("activate"),plan),{alreadyApplied:true});
  assert.equal((await db.execute("SELECT active FROM products WHERE sku='BOX-A'")).rows[0].active,0);
  assert.deepEqual(await importPackCatalog(db,command("stage"),plan),{alreadyApplied:true});
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261205_pack_catalog_stage'");
  assert.equal((await inspect(db,plan)).state,"RECEIPT_MISMATCH");
}));


test("BB-02 regroup preserves all retail and carton SKU data, converts exact IDs and rolls back on new references or drift",async()=>local(async db=>{
  const {packagingSnapshot,packagingDigest,buildPackagingRegroup,regroupPackaging}=await import("./packaging-regroup.mjs");
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await migrateContact(db,plan);await migrateSalesPolish(db,plan);await migrateHome(db,plan);await migratePacks(db,plan);
  await db.execute("INSERT INTO product_groups(id,name,updatedAt) VALUES('bb-g','Ly/Bao bì',CURRENT_TIMESTAMP)");
  const baseRows=[
    ["bb-6","SYNTHETIC-BB6","Ống hút đen phi 6",100,1],
    ["bb-8","SYNTHETIC-BB8","Hút đen phi 8",200,0],
    ["bb-12","SYNTHETIC-BB12","Hút đen phi 12",0,1],
  ];
  for(const [id,sku,name,price,active] of baseRows){
    await db.execute({sql:"INSERT INTO products(id,groupId,sku,name,unit,priceVnd,active,updatedAt) VALUES(?,'bb-g',?,?,'Bịch',?,?,CURRENT_TIMESTAMP)",args:[id,sku,name,price,active]});
  }
  await db.execute("INSERT INTO product_details(productId,description) VALUES('bb-6','Synthetic note')");
  await db.execute("INSERT INTO products(id,groupId,sku,name,unit,priceVnd,active,updatedAt) VALUES('bb-carton','bb-g','SYNTHETIC-CARTON','Synthetic carton','Thùng',0,0,CURRENT_TIMESTAMP)");
  await db.execute("INSERT INTO product_packs(cartonProductId,baseProductId,baseVariantId,unitsPerCarton) VALUES('bb-carton','bb-6',NULL,10)");
  const expected={retail:3,matched:3,cartons:1,families:{blackStraws:["Synthetic straws","Kích thước",3,1]}};
  const before=await packagingSnapshot(db),digest=packagingDigest(before);
  const planned=buildPackagingRegroup(before,new Date().toISOString(),expected);
  assert.equal(planned.newVariants.length,3);
  assert.deepEqual(planned.newVariants.map(v=>[v.sku,Number(v.priceVnd),v.active]),[
    ["SYNTHETIC-BB6",100,1],["SYNTHETIC-BB8",200,0],["SYNTHETIC-BB12",0,0]]);
  assert.equal(planned.newDetails[0].description,"Phi 6: Synthetic note");
  await assert.rejects(regroupPackaging(db,"0".repeat(64),plan,expected),/changed since recovery/);
  assert.equal(packagingDigest(await packagingSnapshot(db)),digest);
  await db.execute({sql:"INSERT INTO home_content(id,revision,draftJson,updatedAt) VALUES('test-home',1,?,CURRENT_TIMESTAMP)",args:[JSON.stringify({featuredProductIds:["bb-6"]})]});
  await assert.rejects(regroupPackaging(db,digest,plan,expected),/new or unreadable/);
  assert.equal(packagingDigest(await packagingSnapshot(db)),digest);
  await db.execute("DELETE FROM home_content WHERE id='test-home'");
  assert.deepEqual(await regroupPackaging(db,digest,plan,expected),{families:1,retailSkus:3,cartons:1});
  const after=await packagingSnapshot(db);
  assert.equal(after.products.length,2);
  assert.deepEqual(after.products.find(p=>p.id==="bb-carton"),before.products.find(p=>p.id==="bb-carton"));
  assert.equal(after.product_packs[0].cartonProductId,"bb-carton");
  assert.equal(after.product_packs[0].baseVariantId,"td-bbv-bb-6");
  assert.equal(Number(after.product_packs[0].unitsPerCarton),10);
  assert.deepEqual(after.product_variants.map(v=>v.id).sort(),["td-bbv-bb-12","td-bbv-bb-6","td-bbv-bb-8"]);
  assert.equal((await db.execute("PRAGMA foreign_key_check")).rows.length,0);
  await assert.rejects(regroupPackaging(db,digest,plan,expected));
}));

test("price access additive migration defaults to no grant, preserves existing data and receipt",async()=>local(async db=>{
  const plan=grantPlan();
  await initialize(db,plan);await grantInitialAdmin(db,JSON.stringify(ownerFixture),plan);
  await migrateCatalog(db,plan);await migrateOrdering(db,plan);await migrateIntake(db,plan);
  await migrateContact(db,plan);await migrateSalesPolish(db,plan);await migrateHome(db,plan);
  await assert.rejects(migratePriceAccess(db,plan),/pack schema/);
  await migratePacks(db,plan);
  await db.execute("INSERT INTO customers(id,name,updatedAt) VALUES ('price-fixture','Synthetic','2026-12-06T00:00:00Z')");
  const old=(await db.execute("SELECT * FROM customers")).rows;
  assert.equal(priceAccessPlan().schema.length,1);
  const result=await migratePriceAccess(db,plan);
  assert.equal(result.priceAccess,true);
  assert.deepEqual((await db.execute("SELECT * FROM customers")).rows,old);
  assert.equal((await db.execute("SELECT count(*) AS n FROM customer_price_access")).rows[0].n,0);
  assert.deepEqual(await migratePriceAccess(db,plan),result);
  assert.deepEqual(await runMaintenance(db,"verify-price-access",plan),result);
  await db.execute("UPDATE tando_schema_migrations SET sha256='wrong' WHERE migration='20261206000000_customer_price_access'");
  await assert.rejects(runMaintenance(db,"verify-price-access",plan));
}));
