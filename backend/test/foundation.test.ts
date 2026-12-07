import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { readConfig } from "../src/config";
import { createApi } from "../src/server";
import { createDb } from "../src/db";

test("production config refuses local DB, missing token and invalid port", () => {
  assert.throws(() => readConfig({NODE_ENV:"production",TURSO_DATABASE_URL:"file:local.db"}));
  assert.throws(() => readConfig({NODE_ENV:"production",TURSO_DATABASE_URL:"libsql://example.invalid"}));
  assert.throws(() => readConfig({TURSO_DATABASE_URL:"file:local.db",PORT:"0"}));
  assert.throws(() => readConfig({TURSO_DATABASE_URL:"libsql://example.invalid",TURSO_AUTH_TOKEN:"synthetic"}));
  const target = "libsql://db-a.example.turso.io";
  const production = {NODE_ENV:"production", FBMN_INSTANCE_ID:"npp-a",
    FBMN_PRODUCTION_ENABLED:"true", FBMN_EXPECTED_TURSO_URL:target,
    TURSO_DATABASE_URL:target, TURSO_AUTH_TOKEN:"synthetic"};
  assert.equal(readConfig(production).port,8080);
  assert.throws(() => readConfig({...production,FBMN_PRODUCTION_ENABLED:"false"}));
  assert.throws(() => readConfig({...production,FBMN_INSTANCE_ID:undefined}));
  assert.throws(() => readConfig({...production,FBMN_EXPECTED_TURSO_URL:undefined}));
  assert.throws(() => readConfig({...production,TURSO_DATABASE_URL:"libsql://db-b.example.turso.io"}));
  for (const unsafe of ["libsql://tan-do-tando.aws-ap-southeast-1.turso.io",
    "libsql://db-a.example.turso.io?token=synthetic", "libsql://user:pass@db-a.example.turso.io",
    "libsql://db-a.example.turso.io/", "libsql://localhost"]) {
    assert.throws(() => readConfig({...production,TURSO_DATABASE_URL:unsafe,FBMN_EXPECTED_TURSO_URL:unsafe}));
  }
});

test("HTTP liveness, readiness, closed routes and method guards", async () => {
  let healthy = true;
  const server = createApi(async () => { if (!healthy) throw new Error("unavailable"); });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:"+addr.port;
  try {
    assert.equal((await fetch(base+"/healthz")).status,200);
    assert.equal((await fetch(base+"/readyz")).status,200);
    healthy=false;
    const failed=await fetch(base+"/readyz");
    assert.equal(failed.status,503);
    assert.deepEqual(await failed.json(),{status:"not_ready"});
    assert.equal((await fetch(base+"/api/v1/orders")).status,404);
    assert.equal((await fetch(base+"/healthz",{method:"POST"})).status,405);
  } finally {
    await new Promise<void>((resolve,reject) => server.close(err=>err?reject(err):resolve()));
  }
});

test("libSQL adapter reads migrated SQLite and enforces unique subject", async () => {
  const config=readConfig(process.env);
  assert.ok(config.url.startsWith("file:"),"tests may use only disposable file DB");
  const db=createDb(config);
  try {
    await db.$queryRaw`SELECT 1 FROM "users" LIMIT 1`;
    const user=await db.user.create({data:{email:"lot00-test@example.invalid",authSubject:"lot00-test"}});
    assert.equal(user.role,"CUSTOMER");
    await assert.rejects(db.user.create({data:{email:"duplicate@example.invalid",authSubject:"lot00-test"}}));
    await db.user.delete({where:{id:user.id}});
  } finally { await db.$disconnect(); }
});

test("SQLite rejects fractional VND and quantities even via raw SQL", async () => {
  const config=readConfig(process.env);
  assert.ok(config.url.startsWith("file:"),"tests may use only disposable file DB");
  const db=createDb(config);
  const id="lot00-integer-constraint";
  try {
    await db.user.create({data:{id,email:"lot00-integers@example.invalid",authSubject:id}});
    await db.customer.create({data:{id,userId:id,code:id,name:"Synthetic customer"}});
    await db.productGroup.create({data:{id,name:id}});
    await db.product.create({data:{id,groupId:id,sku:id,name:"Synthetic product",unit:"unit",priceVnd:10n}});
    await db.order.create({data:{id,customerId:id,code:id,idempotencyKey:id,totalVnd:20n,recipient:"Synthetic",phone:"000",addressSnapshot:"Synthetic"}});
    await db.orderItem.create({data:{id,orderId:id,productId:id,skuSnapshot:id,nameSnapshot:"Synthetic product",unitSnapshot:"unit",quantity:2,unitPriceVnd:10n,lineTotalVnd:20n}});
    await assert.rejects(db.$executeRaw`UPDATE "products" SET "priceVnd"=1.5 WHERE "id"=${id}`);
    await assert.rejects(db.$executeRaw`UPDATE "orders" SET "totalVnd"=1.5 WHERE "id"=${id}`);
    await assert.rejects(db.$executeRaw`UPDATE "order_items" SET "quantity"=1.5 WHERE "id"=${id}`);
    await assert.rejects(db.$executeRaw`UPDATE "order_items" SET "unitPriceVnd"=1.5 WHERE "id"=${id}`);
    await assert.rejects(db.$executeRaw`UPDATE "order_items" SET "lineTotalVnd"=1.5 WHERE "id"=${id}`);
    assert.equal((await db.product.findUniqueOrThrow({where:{id}})).priceVnd,10n);
    assert.equal((await db.order.findUniqueOrThrow({where:{id}})).totalVnd,20n);
    const item=await db.orderItem.findUniqueOrThrow({where:{id}});
    assert.equal(item.quantity,2);
    assert.equal(item.unitPriceVnd,10n);
    assert.equal(item.lineTotalVnd,20n);
  } finally {
    try {
      await db.orderItem.deleteMany({where:{id}});
      await db.order.deleteMany({where:{id}});
      await db.product.deleteMany({where:{id}});
      await db.productGroup.deleteMany({where:{id}});
      await db.customer.deleteMany({where:{id}});
      await db.user.deleteMany({where:{id}});
    } finally { await db.$disconnect(); }
  }
});
