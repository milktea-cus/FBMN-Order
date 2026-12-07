import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";

// Fixed production database; no caller-supplied URL, SQL, or migration filename.
export const TARGET = "https://tan-do-tando.aws-ap-southeast-1.turso.io";
const MIGRATION = "20261130000000_initial";
// Reviewed one-time data operation. Only a digest of the verified Neon subject
// and normalized email is committed; the identity itself is in Compute's encrypted input.
const ADMIN_GRANT = "20261201_initial_admin_grant";
const ADMIN_GRANT_FINGERPRINT = "a30be7637099f9005cfdd4c1b2697a46668016ed3c6793a05e5fa8ff1b05161d";
const BLOB = "cf28df4891f6d1b31ea0a404eadd49f0cc522d0f";
const CATALOG_MIGRATION = "20261201000000_catalog_account";
const CATALOG_BLOB = "a253a6d9b315f20b3b196faf446c94f329e24789";
const ORDERING_MIGRATION = "20261201010000_ordering";
const ORDERING_BLOB = "aaf2bbd8231b3f2c84720c127d3f366d33fd013b";
const INTAKE_MIGRATION = "20261202000000_intake";
const INTAKE_BLOB = "2b1f1c59f97df7dde387e650a0836c01db858c4b";
const CONTACT_MIGRATION = "20261202010000_sales_contact";
const CONTACT_BLOB = "5276ae43a3cfa68604070ad31f12c0fc0206577c";
const DIRECT_MIGRATION = "20261202020000_direct_sales";
const DIRECT_BLOB = "b505ecc2881807b9fd852ab760d65d3e4816b48d";
const POLISH_MIGRATION = "20261202030000_customer_contacts";
const POLISH_BLOB = "fbc184aa32278b2e96b943b9897aeb489a964e25";
const HOME_MIGRATION = "20261202040000_home_content";
const HOME_BLOB = "88734a4da8dea023b3bfe13902a2192ec92bb2ce";
const PACK_MIGRATION = "20261205000000_product_packs";
const PRICE_ACCESS_MIGRATION = "20261206000000_customer_price_access";
const PRICE_ACCESS_BLOB = "35f1ab5285cfd5d5d46ca30e9ab72b567484cb7b";
const PACK_BLOB = "c86e31602bdb4af0ef6e58babf7413d4cac6aa7d";
// Reviewed one-time private data-operation receipts, not schema changes.
export const PACK_CATALOG_DIGEST = "a70e8d859478ac9958dd11dd0c54dcb90e69a3d2ff806eff4d107242c6b2937c";
export const PACK_CATALOG_STAGE = "20261205_pack_catalog_stage";
export const PACK_CATALOG_ACTIVATE = "20261205_pack_catalog_activate";
const marker = "CREATE TABLE \"tando_schema_migrations\" (\"migration\" TEXT NOT NULL PRIMARY KEY, \"sha256\" TEXT NOT NULL, \"appliedAt\" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)";
const ALL_OBJECTS = "SELECT count(*) AS n FROM sqlite_master";
const SCHEMA = "SELECT type, name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name";
const normalize = s => s.trim().replace(/\s+/g, " ").replace(/;$/, "");
class Refusal extends Error {}

export function reviewedPlan() {
  const raw = readFileSync(new URL("../prisma/migrations/20261130000000_initial/migration.sql", import.meta.url));
  const blob = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
  if (blob !== BLOB) throw new Refusal("Baseline does not match the reviewed Git blob.");
  // The pinned migration contains no triggers, embedded semicolons or dynamic SQL.
  const steps = raw.toString("utf8").replace(/^--[^\r\n]*$/gm, "")
    .split(";").map(s => s.trim()).filter(Boolean);
  const schema = [...steps, marker].map(sql => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    if (!match) throw new Refusal("Unexpected baseline statement.");
    return { type: match[1] === "TABLE" ? "table" : "index", name: match[2], sql: normalize(sql) };
  });
  if (schema.filter(x => x.type === "table").length !== 11 ||
      new Set(schema.map(x => x.name)).size !== schema.length) {
    throw new Refusal("Unexpected baseline object set.");
  }
  return { steps, schema, sha256: createHash("sha256").update(raw).digest("hex"), adminGrantFingerprint: ADMIN_GRANT_FINGERPRINT };
}

// The original migration remains byte-for-byte pinned. The only additional
// allowed schema is the independently reviewed additive LOT 04A migration.
export function catalogPlan() {
  const raw = readFileSync(new URL("../prisma/migrations/20261201000000_catalog_account/migration.sql", import.meta.url));
  const blob = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
  if (blob !== CATALOG_BLOB) throw new Refusal("Catalog migration does not match reviewed Git blob.");
  const steps = raw.toString("utf8").replace(/^--[^\r\n]*$/gm, "").split(";").map(s=>s.trim()).filter(Boolean);
  const schema = steps.map(sql => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    if (!match) throw new Refusal("Unexpected catalog migration statement.");
    return {type:match[1]==="TABLE"?"table":"index",name:match[2],sql:normalize(sql)};
  });
  if (schema.filter(x=>x.type==="table").length!==4 || schema.length!==7 ||
      new Set(schema.map(x=>x.name)).size!==schema.length) throw new Refusal("Unexpected catalog object set.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function orderingPlan() {
  const raw = readFileSync(new URL("../prisma/migrations/20261201010000_ordering/migration.sql", import.meta.url));
  const blob = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
  if (blob !== ORDERING_BLOB) throw new Refusal("Ordering migration does not match reviewed Git blob.");
  const steps = raw.toString("utf8").replace(/^--[^\r\n]*$/gm, "").split(";").map(s=>s.trim()).filter(Boolean);
  const schema = steps.map(sql => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    if (!match) throw new Refusal("Unexpected ordering migration statement.");
    return {type:match[1]==="TABLE"?"table":"index",name:match[2],sql:normalize(sql)};
  });
  if (schema.filter(x=>x.type==="table").length!==2 || schema.length!==2 ||
      new Set(schema.map(x=>x.name)).size!==schema.length) throw new Refusal("Unexpected ordering object set.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function intakePlan() {
  const raw = readFileSync(new URL("../prisma/migrations/20261202000000_intake/migration.sql", import.meta.url));
  const blob = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
  if (blob !== INTAKE_BLOB) throw new Refusal("Intake migration does not match reviewed Git blob.");
  const steps = raw.toString("utf8").replace(/^--[^\r\n]*$/gm, "").split(";").map(s=>s.trim()).filter(Boolean);
  const schema = steps.map(sql => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    if (!match) throw new Refusal("Unexpected intake migration statement.");
    return {type:match[1]==="TABLE"?"table":"index",name:match[2],sql:normalize(sql)};
  });
  if (schema.filter(x=>x.type==="table").length!==2 || schema.length!==4 ||
      new Set(schema.map(x=>x.name)).size!==schema.length) throw new Refusal("Unexpected intake object set.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function contactPlan() {
  const raw = readFileSync(new URL("../prisma/migrations/20261202010000_sales_contact/migration.sql", import.meta.url));
  const blob = createHash("sha1").update("blob " + raw.length + "\0").update(raw).digest("hex");
  if (blob !== CONTACT_BLOB) throw new Refusal("Contact migration does not match reviewed Git blob.");
  const steps = raw.toString("utf8").replace(/^--[^\r\n]*$/gm, "").split(";").map(s=>s.trim()).filter(Boolean);
  const schema = steps.map(sql => {
    const match = /^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    if (!match) throw new Refusal("Unexpected contact migration statement.");
    return {type:match[1]==="TABLE"?"table":"index",name:match[2],sql:normalize(sql)};
  });
  if (schema.filter(x=>x.type==="table").length!==1 || schema.length!==1 ||
      new Set(schema.map(x=>x.name)).size!==schema.length) throw new Refusal("Unexpected contact object set.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

// The reviewed rebuild preserves every dependent row; only customer nullability and
// the activation/audit tables differ. BEGIN/COMMIT belong to local Prisma migration;
// the remote runner owns the single libSQL write transaction.
export function directSalesPlan() {
  const raw=readFileSync(new URL("../prisma/migrations/20261202020000_direct_sales/migration.sql",import.meta.url));
  const blob=createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
  if(blob!==DIRECT_BLOB)throw new Refusal("Direct sales migration does not match reviewed Git blob.");
  const all=raw.toString("utf8").replace(/^--[^\r\n]*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
  if(all[0]!=="BEGIN IMMEDIATE"||all.at(-1)!=="COMMIT")throw new Refusal("Unexpected direct sales transaction.");
  const steps=all.slice(1,-1);
  const allowed=new Set(["customers","customer_activations","customer_activations_email_key","customer_changes","customer_changes_customerId_createdAt_idx"]);
  const schema=steps.flatMap(sql=>{
    const match=/^CREATE (TABLE|(?:UNIQUE )?INDEX) "([A-Za-z0-9_]+)"\s/i.exec(sql);
    return match&&allowed.has(match[2])?[{type:match[1]==="TABLE"?"table":"index",name:match[2],sql:normalize(sql)}]:[];
  });
  if(schema.length!==5||new Set(schema.map(x=>x.name)).size!==5)throw new Refusal("Unexpected direct sales objects.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function salesPolishPlan(){
  const raw=readFileSync(new URL("../prisma/migrations/20261202030000_customer_contacts/migration.sql",import.meta.url));
  const blob=createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
  if(blob!==POLISH_BLOB)throw new Refusal("Customer contact migration does not match reviewed Git blob.");
  const steps=raw.toString("utf8").replace(/^--[^\r\n]*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
  if(steps.length!==1||!steps[0].startsWith('CREATE TABLE "customer_contacts" ('))throw new Refusal("Unexpected customer contact schema.");
  return {steps,schema:[{type:"table",name:"customer_contacts",sql:normalize(steps[0])}],sha256:createHash("sha256").update(raw).digest("hex")};
}

export function homePlan(){
  const raw=readFileSync(new URL("../prisma/migrations/20261202040000_home_content/migration.sql",import.meta.url));
  const blob=createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
  if(blob!==HOME_BLOB)throw new Refusal("Home migration does not match reviewed Git blob.");
  const steps=raw.toString("utf8").replace(/^--[^\r\n]*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
  const schema=steps.map(sql=>{
    const match=/^CREATE TABLE "(home_content|home_popup_dismissals)" \(/.exec(sql);
    if(!match)throw new Refusal("Unexpected home migration statement.");
    return {type:"table",name:match[1],sql:normalize(sql)};
  });
  if(schema.length!==2||new Set(schema.map(x=>x.name)).size!==2)throw new Refusal("Unexpected home schema.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function packPlan(){
  const raw=readFileSync(new URL("../prisma/migrations/20261205000000_product_packs/migration.sql",import.meta.url));
  const blob=createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
  if(blob!==PACK_BLOB)throw new Refusal("Pack migration does not match reviewed Git blob.");
  const steps=raw.toString("utf8").replace(/^--[^\r\n]*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
  const schema=steps.map(sql=>{
    const match=/^CREATE (TABLE|INDEX) "(product_packs|product_packs_baseProductId_baseVariantId_idx)"\s*\(/.exec(sql);
    // SQLite CREATE INDEX has ON between the index name and columns.
    const index=/^CREATE INDEX "(product_packs_baseProductId_baseVariantId_idx)" ON "product_packs"\(/.exec(sql);
    if(index)return {type:"index",name:index[1],sql:normalize(sql)};
    if(!match||match[1]!=="TABLE"||match[2]!=="product_packs")throw new Refusal("Unexpected pack migration statement.");
    return {type:"table",name:match[2],sql:normalize(sql)};
  });
  if(schema.length!==2||new Set(schema.map(x=>x.name)).size!==2)throw new Refusal("Unexpected pack schema.");
  return {steps,schema,sha256:createHash("sha256").update(raw).digest("hex")};
}

export function priceAccessPlan(){
  const raw=readFileSync(new URL("../prisma/migrations/20261206000000_customer_price_access/migration.sql",import.meta.url));
  const blob=createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
  if(blob!==PRICE_ACCESS_BLOB)throw new Refusal("Price access migration does not match reviewed Git blob.");
  const steps=raw.toString("utf8").replace(/^--[^\r\n]*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
  if(steps.length!==1||!steps[0].startsWith('CREATE TABLE "customer_price_access" ('))
    throw new Refusal("Unexpected price access migration.");
  return {steps,schema:[{type:"table",name:"customer_price_access",sql:normalize(steps[0])}],sha256:createHash("sha256").update(raw).digest("hex")};
}

function exactSchema(rows, plan) {
  return rows.length === plan.schema.length && plan.schema.every(expected =>
    rows.some(row => row.type === expected.type && row.name === expected.name &&
      typeof row.sql === "string" && normalize(row.sql) === expected.sql));
}

export async function inspect(client, plan = reviewedPlan()) {
  const { rows } = await client.execute(SCHEMA);
  if (rows.length === 0) {
    const all = await client.execute(ALL_OBJECTS);
    return all.rows.length === 1 && Number(all.rows[0].n) === 0
      ? { state: "EMPTY", objects: 0 }
      : { state: "NONEMPTY_OR_DIFFERENT", objects: Number(all.rows[0]?.n ?? 1) };
  }
  const extension = catalogPlan();
  const ordering = orderingPlan();
  const intake = intakePlan();
  const contact = contactPlan();
  const direct=directSalesPlan();
  const contactSchema=[...plan.schema,...extension.schema,...ordering.schema,...intake.schema,...contact.schema];
  const polish=salesPolishPlan();
  const directSchema=[...contactSchema.filter(x=>x.name!=="customers"),...direct.schema];
  const home=homePlan();
  const polishSchema=[...directSchema,...polish.schema];
  const pack=packPlan();
  const homeSchema=[...polishSchema,...home.schema];
  const priceAccess=priceAccessPlan();
  const packSchema=[...homeSchema,...pack.schema];
  const hasPriceAccess=exactSchema(rows,{schema:[...packSchema,...priceAccess.schema]});
  const hasPacks=hasPriceAccess||exactSchema(rows,{schema:packSchema});
  const hasHome=hasPacks||exactSchema(rows,{schema:homeSchema});
  const hasPolish=hasHome||exactSchema(rows,{schema:polishSchema});
  const hasDirect=hasPolish||exactSchema(rows,{schema:directSchema});
  const hasContact = hasDirect || exactSchema(rows, {schema:contactSchema});
  const hasIntake = hasContact || exactSchema(rows, {schema:[...plan.schema,...extension.schema,...ordering.schema,...intake.schema]});
  const hasOrdering = hasIntake || exactSchema(rows, {schema:[...plan.schema,...extension.schema,...ordering.schema]});
  const hasCatalog = hasOrdering || exactSchema(rows, {schema:[...plan.schema,...extension.schema]});
  if (!hasCatalog && !exactSchema(rows, plan)) return { state: "NONEMPTY_OR_DIFFERENT", objects: rows.length };
  const receipt = await client.execute({
    sql: 'SELECT migration, sha256 FROM "tando_schema_migrations"',
    args: [],
  });
  const baseline = receipt.rows.find(row => row.migration === MIGRATION);
  const admin = receipt.rows.find(row => row.migration === ADMIN_GRANT);
  const catalog = receipt.rows.find(row => row.migration === CATALOG_MIGRATION);
  const orderReceipt = receipt.rows.find(row => row.migration === ORDERING_MIGRATION);
  const intakeReceipt = receipt.rows.find(row => row.migration === INTAKE_MIGRATION);
  const contactReceipt = receipt.rows.find(row => row.migration === CONTACT_MIGRATION);
  const directReceipt=receipt.rows.find(row=>row.migration===DIRECT_MIGRATION);
  const polishReceipt=receipt.rows.find(row=>row.migration===POLISH_MIGRATION);
  const homeReceipt=receipt.rows.find(row=>row.migration===HOME_MIGRATION);
  const packReceipt=receipt.rows.find(row=>row.migration===PACK_MIGRATION);
  const priceReceipt=receipt.rows.find(row=>row.migration===PRICE_ACCESS_MIGRATION);
  const stageReceipt=receipt.rows.find(row=>row.migration===PACK_CATALOG_STAGE);
  const activationReceipt=receipt.rows.find(row=>row.migration===PACK_CATALOG_ACTIVATE);
  const packDigest=plan.packCatalogDigest??PACK_CATALOG_DIGEST;
  const applied = baseline?.sha256 === plan.sha256 &&
    receipt.rows.length === 1 + Number(!!admin) + Number(hasCatalog) + Number(hasOrdering) + Number(hasIntake) + Number(hasContact) + Number(hasDirect) + Number(hasPolish) + Number(hasHome) + Number(hasPacks) + Number(hasPriceAccess) + Number(!!stageReceipt) + Number(!!activationReceipt) &&
    (!admin || admin.sha256 === plan.adminGrantFingerprint) &&
    (hasCatalog ? !!admin && catalog?.sha256 === extension.sha256 : !catalog) &&
    (hasOrdering ? orderReceipt?.sha256 === ordering.sha256 : !orderReceipt) &&
    (hasIntake ? intakeReceipt?.sha256 === intake.sha256 : !intakeReceipt) &&
    (hasContact ? contactReceipt?.sha256 === contact.sha256 : !contactReceipt) &&
    (hasDirect ? directReceipt?.sha256===direct.sha256 : !directReceipt) &&
    (hasPolish ? polishReceipt?.sha256===polish.sha256 : !polishReceipt) &&
    (hasHome ? homeReceipt?.sha256===home.sha256 : !homeReceipt) &&
    (hasPacks ? packReceipt?.sha256===pack.sha256 : !packReceipt) &&
    (hasPriceAccess ? priceReceipt?.sha256===priceAccess.sha256 : !priceReceipt) &&
    (!stageReceipt || (hasPacks && stageReceipt.sha256===packDigest)) &&
    (!activationReceipt || (!!stageReceipt && activationReceipt.sha256===packDigest));
  return { state: applied ? "INITIALIZED" : "RECEIPT_MISMATCH", objects: rows.length,
    ...(hasCatalog && applied ? {catalog:true} : {}),
    ...(hasOrdering && applied ? {ordering:true} : {}),
    ...(hasIntake && applied ? {intake:true} : {}),
    ...(hasContact && applied ? {contact:true} : {}),
    ...(hasDirect && applied ? {directSales:true} : {}),
    ...(hasPolish && applied ? {salesPolish:true} : {}),
    ...(hasHome && applied ? {home:true} : {}),
    ...(hasPacks && applied ? {packs:true} : {}),
    ...(hasPriceAccess && applied ? {priceAccess:true} : {}),
    ...(stageReceipt && applied ? {packCatalogStaged:true} : {}),
    ...(activationReceipt && applied ? {packCatalogActivated:true} : {}) };
}

// Not an HTTP endpoint, not a login hook, and not an email allowlist. The
// operator reviews a verified Neon identity, stores it as a redacted service
// input, and authorizes an exact CI-reviewed production deployment.
export function adminGrantFingerprint(subject, email) {
  return createHash("sha256").update(subject + "\n" + email, "utf8").digest("hex");
}

function grantIdentity(raw, plan) {
  let value;
  try {
    if (typeof raw !== "string" || raw.length > 1024) throw new Error();
    value = JSON.parse(raw);
  } catch { throw new Refusal("Invalid initial admin grant input."); }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "email,subject" ||
      typeof value.subject !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.subject) ||
      typeof value.email !== "string" || value.email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) ||
      value.email !== value.email.trim().toLowerCase() ||
      adminGrantFingerprint(value.subject, value.email) !== plan.adminGrantFingerprint) {
    throw new Refusal("Initial admin identity differs from reviewed fingerprint.");
  }
  return value;
}

async function matchingAccount(client, identity) {
  const result = await client.execute({
    sql: 'SELECT id, "authSubject", email, role, active FROM users WHERE "authSubject"=? OR lower(email)=?',
    args: [identity.subject, identity.email],
  });
  if (result.rows.length > 1 || (result.rows.length === 1 &&
      (result.rows[0].authSubject !== identity.subject || result.rows[0].email !== identity.email))) {
    throw new Refusal("Initial admin account identity conflict.");
  }
  return result.rows[0];
}
const activeAdmin = row => row?.role === "ADMIN" && Number(row.active) === 1;

export async function grantInitialAdmin(client, raw, plan = reviewedPlan()) {
  const identity = grantIdentity(raw, plan);
  const tx = await client.transaction("write");
  let committed = false, result;
  try {
    if ((await inspect(tx, plan)).state !== "INITIALIZED")
      throw new Refusal("Initial admin grant requires reviewed initialized schema.");
    const receipt = await tx.execute({sql:'SELECT sha256 FROM "tando_schema_migrations" WHERE migration=?', args:[ADMIN_GRANT]});
    const account = await matchingAccount(tx, identity);
    if (receipt.rows.length === 1) {
      // A consumed grant must never restore revoked, disabled or deleted access.
      result = activeAdmin(account) ? "ALREADY_GRANTED" : "CONSUMED";
    } else {
      const existingAdmins = await tx.execute('SELECT count(*) AS n FROM users WHERE role=\'ADMIN\'');
      if (Number(existingAdmins.rows[0]?.n) !== 0)
        throw new Refusal("An admin already exists; separate operator review required.");
      const now = new Date().toISOString();
      if (account) {
        if (account.role !== "CUSTOMER" || Number(account.active) !== 1)
          throw new Refusal("Existing account is not an active customer.");
        const changed = await tx.execute({
          sql: 'UPDATE users SET role=\'ADMIN\', "updatedAt"=? WHERE id=? AND "authSubject"=? AND email=? AND role=\'CUSTOMER\' AND active=1',
          args: [now, account.id, identity.subject, identity.email],
        });
        if (changed.rowsAffected !== 1) throw new Refusal("Admin role update did not affect exactly one row.");
      } else {
        // No fabricated provider account: the subject/email were independently
        // verified in Neon. A business admin does not need a customer profile.
        const inserted = await tx.execute({
          sql: 'INSERT INTO users (id,"authSubject",email,role,active,"createdAt","updatedAt") VALUES (?,?,?,\'ADMIN\',1,?,?)',
          args: [randomUUID(), identity.subject, identity.email, now, now],
        });
        if (inserted.rowsAffected !== 1) throw new Refusal("Admin insert did not affect exactly one row.");
      }
      if (!activeAdmin(await matchingAccount(tx, identity)))
        throw new Refusal("Initial admin verification failed under lock.");
      const recorded = await tx.execute({
        sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',
        args:[ADMIN_GRANT,plan.adminGrantFingerprint],
      });
      if (recorded.rowsAffected !== 1 || (await inspect(tx, plan)).state !== "INITIALIZED")
        throw new Refusal("Admin grant receipt verification failed.");
      result = "GRANTED";
    }
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) { try { await tx.rollback(); } catch {} }
    tx.close();
  }
  if ((await inspect(client, plan)).state !== "INITIALIZED")
    throw new Refusal("Admin grant receipt readback failed.");
  if (result !== "CONSUMED" && !activeAdmin(await matchingAccount(client, identity)))
    throw new Refusal("Admin role readback failed; inspect before retrying.");
  return result;
}

// The deployment must not listen on HTTP until the one-time operation has
// returned its verified outcome. Close the maintenance connection on every path.
// CONSUMED means a durable, valid grant receipt exists but access was subsequently
// revoked: permit ordinary service restart without restoring the role.
export async function startAfterAdminGrant(client, readGrant, startApi, plan = reviewedPlan()) {
  let grant;
  try {
    const result = await runMaintenance(client, "inspect", plan);
    if (result.state !== "INITIALIZED") throw new Refusal("First schema not confirmed.");
    grant = await grantInitialAdmin(client, readGrant(), plan);
    if (!["GRANTED", "ALREADY_GRANTED", "CONSUMED"].includes(grant))
      throw new Refusal("Unknown initial admin grant outcome.");
  } finally {
    client.close();
  }
  console.log("Tân Đô production first schema: verified");
  console.log("Tân Đô initial administrator grant: " + grant);
  await startApi();
  return grant;
}

export async function initialize(client, plan = reviewedPlan()) {
  // No read-only replica check can authorize writes: recheck under BEGIN IMMEDIATE.
  const tx = await client.transaction("write");
  let committed = false;
  try {
    const before = await tx.execute(ALL_OBJECTS);
    if (before.rows.length !== 1 || Number(before.rows[0].n) !== 0)
      throw new Refusal("Refused: production schema is not empty. Run inspect.");
    // An entirely empty sqlite_master proves there is no existing table or
    // index data to export. This is not a claim of a physical provider backup.
    console.log("Preflight PASS: zero schema objects (including internal tables) under write lock. Logical recovery baseline: empty database.");
    const results = await tx.batch([
      ...plan.steps, marker,
      {sql: 'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',
       args: [MIGRATION, plan.sha256]},
      SCHEMA, "PRAGMA foreign_key_check",
    ]);
    const schema = results.at(-2);
    const fk = results.at(-1);
    if (!schema || !fk || !exactSchema(schema.rows, plan) || fk.rows.length !== 0) {
      throw new Refusal("Baseline verification failed; no commit.");
    }
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) {
      try { await tx.rollback(); } catch { /* outcome must be inspected if the connection failed */ }
    }
    tx.close();
  }
  const result = await inspect(client, plan);
  if (result.state !== "INITIALIZED") throw new Refusal("Post-commit receipt not confirmed. Inspect before retrying.");
  return result;
}

// Explicit owner maintenance only; never execute on API startup. The new API
// runtime accepts baseline and migrated schemas, so deploy it before applying.
export async function migrateCatalog(client, plan = reviewedPlan()) {
  const extension = catalogPlan();
  const tx = await client.transaction("write");
  let committed = false;
  try {
    const before = await inspect(tx, plan);
    if (before.state !== "INITIALIZED") throw new Refusal("Catalog migration requires exact initialized schema.");
    const receipt = await tx.execute({sql:'SELECT sha256 FROM "tando_schema_migrations" WHERE migration=?',args:[ADMIN_GRANT]});
    if (receipt.rows.length!==1 || receipt.rows[0].sha256!==plan.adminGrantFingerprint)
      throw new Refusal("Verified administrator receipt required before catalog migration.");
    if (!before.catalog) {
      await tx.batch([...extension.steps,
        {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[CATALOG_MIGRATION,extension.sha256]}]);
    }
    const after = await inspect(tx, plan);
    const fk = await tx.execute("PRAGMA foreign_key_check");
    if (after.state!=="INITIALIZED" || after.catalog!==true || fk.rows.length!==0)
      throw new Refusal("Catalog migration readback failed; no commit.");
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) { try { await tx.rollback(); } catch {} }
    tx.close();
  }
  const after = await inspect(client,plan);
  if (after.state!=="INITIALIZED" || after.catalog!==true)
    throw new Refusal("Catalog post-commit receipt not confirmed; inspect before retry.");
  console.log("LOT 04A additive schema verified");
  return after;
}


// Separately authorized additive migration. Existing catalog and admin receipts
// must match before writing; all DDL and receipts share one write transaction.
async function requireEmptyOrderingBaseline(tx, plan) {
  // Exact schema and receipts have already been checked under a write lock.
  // Every existing business table must be empty. Only the known administrator
  // identity and migration receipts may remain; no row values leave the runner.
  const tables = [...plan.schema, ...catalogPlan().schema].filter(x => x.type === "table" && !["users", "tando_schema_migrations"].includes(x.name));
  const results = await tx.batch([
    'SELECT "authSubject",email,role,active FROM users LIMIT 2',
    ...tables.map(x => 'SELECT 1 FROM "' + x.name + '" LIMIT 1'),
    'PRAGMA foreign_key_check',
  ]);
  const admin = results[0]?.rows;
  if (results.length !== tables.length + 2 || admin?.length !== 1 ||
      admin[0].role !== "ADMIN" || Number(admin[0].active) !== 1 ||
      adminGrantFingerprint(admin[0].authSubject, admin[0].email) !== plan.adminGrantFingerprint ||
      results.slice(1).some(x => x.rows.length !== 0))
    throw new Refusal("Empty recovery unavailable: existing business data or unexpected administrator/integrity state; verified backup/recovery required.");
}

async function applyOrderingSchema(tx, extension) {
  await tx.batch([...extension.steps,
    {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[ORDERING_MIGRATION,extension.sha256]}]);
}

async function requireOrderingReadback(tx, plan) {
  const after = await inspect(tx,plan);
  const fk = await tx.execute("PRAGMA foreign_key_check");
  if(after.state!=="INITIALIZED" || after.ordering!==true || fk.rows.length!==0)
    throw new Refusal("Ordering migration readback failed; no commit.");
}

// For a verified empty business-data baseline, rehearse the exact pinned DDL
// plus receipt and explicitly roll it back. No backup or successful rollback
// is claimed until the original schema and empty baseline are read back.
export async function rehearseOrderingRecovery(client, plan = reviewedPlan()) {
  const tx = await client.transaction("write");
  let rolledBack = false;
  try {
    const before = await inspect(tx, plan);
    if (before.state !== "INITIALIZED" || before.catalog !== true)
      throw new Refusal("Ordering recovery requires verified catalog and administrator receipts.");
    if (before.ordering) {
      await tx.rollback();
      rolledBack = true;
      return;
    }
    await requireEmptyOrderingBaseline(tx, plan);
    await applyOrderingSchema(tx, orderingPlan());
    await requireOrderingReadback(tx, plan);
    await tx.rollback();
    rolledBack = true;
  } finally {
    if (!rolledBack) { try { await tx.rollback(); } catch {} }
    tx.close();
  }
  const check = await client.transaction("write");
  try {
    const restored = await inspect(check, plan);
    if (restored.state !== "INITIALIZED" || restored.catalog !== true || restored.ordering)
      throw new Refusal("Ordering recovery rehearsal did not restore the original schema and receipts.");
    await requireEmptyOrderingBaseline(check, plan);
    await check.rollback();
  } finally { check.close(); }
  console.log("LOT 05 empty business baseline and transactional rollback verified; no physical backup claimed.");
}

export async function migrateOrdering(client, plan = reviewedPlan(), {emptyRecovery = false, providerRecovery = null} = {}) {
  if (emptyRecovery) await rehearseOrderingRecovery(client, plan);
  const extension = orderingPlan();
  const tx = await client.transaction("write");
  let committed = false;
  try {
    const before = await inspect(tx, plan);
    if (before.state !== "INITIALIZED" || before.catalog !== true)
      throw new Refusal("Ordering migration requires verified catalog and administrator receipts.");
    if (!before.ordering) {
      // Recheck under the actual migration lock to close the rehearsal/write race.
      if (emptyRecovery) await requireEmptyOrderingBaseline(tx, plan);
      if (providerRecovery) {
        const age = Date.now() - providerRecovery.branchedAt;
        if (!Number.isFinite(age) || age < -60000 || age > 300000)
          throw new Refusal("Recovery branch is no longer a fresh pre-migration snapshot.");
        const actual = await orderingBaselineCounts(tx, plan);
        if (JSON.stringify(actual) !== JSON.stringify(providerRecovery.counts))
          throw new Refusal("Production row counts changed after recovery snapshot; no migration applied.");
      }
      await applyOrderingSchema(tx, extension);
    }
    await requireOrderingReadback(tx, plan);
    await tx.commit();
    committed = true;
  } finally {
    if(!committed) {try {await tx.rollback();} catch {}}
    tx.close();
  }
  const after = await inspect(client,plan);
  if(after.state!=="INITIALIZED" || after.ordering!==true)
    throw new Refusal("Ordering post-commit receipt not confirmed; inspect before retry.");
  console.log("LOT 05 additive schema verified");
  return after;
}

// LOT 06 is additive; all preceding receipts must match. No backup waiver.
export async function migrateIntake(client, plan = reviewedPlan()) {
  const extension = intakePlan();
  const tx = await client.transaction("write");
  let committed = false;
  try {
    const before = await inspect(tx, plan);
    if (before.state !== "INITIALIZED" || before.ordering !== true)
      throw new Refusal("Intake requires verified LOT 05 schema and receipts.");
    if (!before.intake) await tx.batch([...extension.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[INTAKE_MIGRATION,extension.sha256]}]);
    const after = await inspect(tx,plan);
    const fk = await tx.execute("PRAGMA foreign_key_check");
    if (after.state !== "INITIALIZED" || after.intake !== true || fk.rows.length !== 0)
      throw new Refusal("Intake migration readback failed; no commit.");
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) {try {await tx.rollback();} catch {}}
    tx.close();
  }
  const after = await inspect(client,plan);
  if (after.state !== "INITIALIZED" || after.intake !== true)
    throw new Refusal("Intake post-commit receipt not confirmed; inspect before retry.");
  console.log("LOT 06 additive schema verified");
  return after;
}

export async function migrateContact(client, plan = reviewedPlan()) {
  const extension = contactPlan();
  const tx = await client.transaction("write");
  let committed = false;
  try {
    const before = await inspect(tx, plan);
    if (before.state !== "INITIALIZED" || before.intake !== true)
      throw new Refusal("Contact requires verified LOT 06 schema and receipts.");
    if (!before.contact) await tx.batch([...extension.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[CONTACT_MIGRATION,extension.sha256]}]);
    const after = await inspect(tx,plan);
    const fk = await tx.execute("PRAGMA foreign_key_check");
    if (after.state !== "INITIALIZED" || after.contact !== true || fk.rows.length !== 0)
      throw new Refusal("Contact migration readback failed; no commit.");
    await tx.commit();
    committed = true;
  } finally {
    if (!committed) {try {await tx.rollback();} catch {}}
    tx.close();
  }
  const after = await inspect(client,plan);
  if (after.state !== "INITIALIZED" || after.contact !== true)
    throw new Refusal("Contact post-commit receipt not confirmed; inspect before retry.");
  console.log("Sales contact additive schema verified");
  return after;
}

// The owner may have pasted a Turso CLI environment assignment or the JSON
// response of the official database-token API rather than the bare JWT.
// Never print the secret or its decoded content.
export function credentialParts(raw) {
  let value = typeof raw === "string" ? raw.trim() : "";
  if (!value) throw new Refusal("TURSO_MIGRATION_TOKEN secret is missing.");
  if (value.length > 8192) throw new Refusal("Turso credential is unexpectedly large.");
  for (let i = 0; i < 8; i++) {
    const previous = value;
    if (/^(?:export\s+)?(?:TURSO_AUTH_TOKEN|TURSO_MIGRATION_TOKEN)\s*=/i.test(value))
      value = value.replace(/^(?:export\s+)?(?:TURSO_AUTH_TOKEN|TURSO_MIGRATION_TOKEN)\s*=/i, "").trim();
    else if ((value.startsWith('"') && value.endsWith('"')) ||
             (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1).trim();
    else if (/^Bearer\s+/i.test(value))
      value = value.replace(/^Bearer\s+/i, "").trim();
    else if (value.startsWith("{") && value.endsWith("}")) {
      let json;
      try { json = JSON.parse(value); }
      catch { throw new Refusal("Turso secret JSON is not parseable."); }
      value = typeof json.jwt === "string" ? json.jwt.trim() :
              typeof json.token === "string" ? json.token.trim() : "";
    }
    if (value === previous) break;
  }
  if (/^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/.test(value))
    return {kind:"jwt", value};
  // Only the recognizable official-service token family is eligible for an
  // in-memory exchange. An unrelated opaque credential is never forwarded.
  if (/^turso_(?:pat|api)_[A-Za-z0-9_-]{16,}$/.test(value))
    return {kind:"platform", value};
  throw new Refusal("GitHub migration secret is not a Turso database JWT or recognized Turso Platform credential.");
}

const PLATFORM_URL = "https://api.turso.tech";
const DATABASE_PATH = "/v1/organizations/tando/databases/tan-do";
const databaseJwtShape = value => typeof value === "string" &&
  /^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/.test(value);

// Turso's official Platform API can mint a short-lived database JWT when the
// owner accidentally supplied a platform credential. Require read-only
// confirmation that it identifies exactly the pre-approved database first.
// No token is ever printed, saved, or exported from this process.
export async function mintScopedDbJwt(platformCredential, request = fetch, {readOnly=false} = {}) {
  const opts = {headers: {Authorization: "Bearer " + platformCredential,
    Accept: "application/json"}, redirect: "error", signal: AbortSignal.timeout(12000)};
  const info = await request(PLATFORM_URL + DATABASE_PATH, {method:"GET", ...opts});
  if (!info.ok) {
    await info.body?.cancel();
    throw new Refusal("Turso Platform API cannot verify the existing database (HTTP_" + info.status + "). Database JWT is required.");
  }
  const metadata = await info.json();
  const db = metadata?.database;
  if ((db?.Name ?? db?.name) !== "tan-do" ||
      (db?.Hostname ?? db?.hostname) !== new URL(TARGET).hostname ||
      (!readOnly && db?.block_writes === true)) {
    throw new Refusal("Turso Platform database identity/hostname differs from reviewed production target.");
  }
  const tokenPath = readOnly
    ? "/auth/tokens?expiration=1h&authorization=read-only"
    : "/auth/tokens?expiration=2h&authorization=full-access";
  const issued = await request(PLATFORM_URL + DATABASE_PATH + tokenPath, {method:"POST", ...opts});
  if (!issued.ok) {
    await issued.body?.cancel();
    throw new Refusal("Turso Platform API cannot issue scoped JWT (HTTP_" + issued.status + ").");
  }
  const token = (await issued.json())?.jwt;
  if (!databaseJwtShape(token) || token.length > 4096)
    throw new Refusal("Platform returned an unexpected database-token format.");
  return token;
}

// A JWT might be a database token or a Turso Platform API token. Test only
// SELECT 1 first. If it fails specifically as an authorization/bad-request
// response, attempt the fixed-scope credential exchange; never continue after
// any failed schema inspection or transaction.
export async function resolveMigrationToken(raw, request = fetch, clientFactory = createClient, {readOnly=false} = {}) {
  const parsed = credentialParts(raw);
  if (parsed.kind === "platform") return mintScopedDbJwt(parsed.value, request, {readOnly});
  const probe = clientFactory({url: TARGET, authToken: parsed.value});
  try {
    const result = await probe.execute("SELECT 1 AS probe");
    if (result.rows.length !== 1 || Number(result.rows[0].probe) !== 1)
      throw new Refusal("Database SELECT 1 returned an unexpected result.");
    return parsed.value;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const diagnostic = safeDiagnostic(error);
    if (!/(?:HTTP_400|HTTP_401|HTTP_403|SQLITE_AUTH|AUTHORIZATION_FAILED)/.test(diagnostic))
      throw error;
    return mintScopedDbJwt(parsed.value, request, {readOnly});
  } finally { probe.close(); }
}

export function databaseToken(raw) {
  const parsed = credentialParts(raw);
  if (parsed.kind !== "jwt")
    throw new Refusal("Credential does not have database JWT shape.");
  return parsed.value;
}

// Extract only fixed diagnostic labels/status numbers, never server message
// text, authorization headers, URLs from errors, response bodies, or tokens.
export function safeDiagnostic(error) {
  const allowed = new Set(["AUTH_TOKEN_EXPIRED", "AUTHORIZATION_FAILED", "SQLITE_AUTH",
    "SQLITE_BUSY", "SQLITE_ERROR", "SERVER_ERROR", "HTTP_ERROR", "TRANSACTION_CLOSED",
    "FETCH_ERROR", "SQLITE_CONSTRAINT", "SQLITE_READONLY", "ENOTFOUND", "ECONNREFUSED",
    "ETIMEDOUT", "ECONNRESET", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID"]);
  const labels = new Set();
  const seen = new Set();
  for (let e = error; e && typeof e === "object" && !seen.has(e) && seen.size < 8; e = e.cause) {
    seen.add(e);
    if (allowed.has(e.code)) labels.add(e.code);
    const match = typeof e.message === "string" &&
      /\b(?:Server returned HTTP status|HTTP status code|HTTP status)\s+([1-5]\d{2})\b/i.exec(e.message);
    if (match) labels.add("HTTP_" + match[1]);
    for (const n of [e.status, e.statusCode])
      if (Number.isInteger(n) && n >= 100 && n <= 599) labels.add("HTTP_" + n);
    if (e.name === "TimeoutError" || e.name === "AbortError") labels.add("TIMEOUT");
  }
  return [...labels].join(", ") || "UNCLASSIFIED";
}

export function classifyHttpBody(responseBody) {
  const error = (responseBody && typeof responseBody === "object") ?
    (responseBody.error || responseBody.message || "") : "";
  if (typeof error !== "string") return "UNCLASSIFIED";
  if (/\b(jwt|token|signature|credentials?|authentication|authorization)\b/i.test(error))
    return "AUTH_TOKEN";
  if (/\b(database|namespace|tenant|organization|libsql)\b/i.test(error))
    return "DATABASE_TARGET";
  if (/\b(baton|stream|protocol|request|json|syntax|malformed)\b/i.test(error))
    return "PROTOCOL_REQUEST";
  return "UNCLASSIFIED";
}

export async function probeHttp(token, request = fetch, protocol = "v2") {
  // Read-only protocol probe on the exact approved host. Redirects are
  // refused, so the database bearer credential cannot leave this origin.
  try {
    if (!["v2", "v3"].includes(protocol)) throw new Refusal("Unsupported read-only probe protocol.");
    const response = await request(TARGET + "/" + protocol + "/pipeline", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [
        { type: "execute", stmt: { sql: "SELECT 1 AS probe" } },
        { type: "close" },
      ] }),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      let kind = "UNCLASSIFIED";
      try {
        if (response.headers.get("content-type")?.includes("json")) {
          const body = await response.json();
          kind = classifyHttpBody(body);
        } else { await response.body?.cancel(); }
      } catch { /* never print the untrusted response */ }
      return "HTTP_" + response.status + "_" + kind;
    }
    const value = await response.json();
    const result = value?.results?.[0];
    const cell = result?.response?.result?.rows?.[0]?.[0];
    if (result?.type === "ok" && result.response?.type === "execute" &&
        cell?.type === "integer" && cell.value === "1") return "HTTP_SELECT_1_OK";
    const code = result?.error?.code;
    const allowed = new Set(["SQLITE_AUTH", "SQLITE_ERROR", "SQLITE_READONLY", "SQLITE_BUSY",
      "AUTHORIZATION_FAILED", "SERVER_ERROR", "DATABASE_NOT_FOUND", "AUTH_TOKEN_EXPIRED"]);
    return allowed.has(code) ? "HTTP_SQL_" + code : "HTTP_UNEXPECTED_PROTOCOL_RESULT";
  } catch (error) { return safeDiagnostic(error); }
}

// Only aggregate counts are read; never return or log business row values.
// The counts are an additional completeness/concurrency check, not a data hash.
// The provider's parent identity and branch timestamp establish snapshot origin.
async function orderingBaselineCounts(client, plan) {
  const tables = [...plan.schema, ...catalogPlan().schema].filter(x => x.type === "table");
  const result = await client.batch(tables.map(x => 'SELECT count(*) AS n FROM "' + x.name + '"'));
  if (result.length !== tables.length || result.some(x =>
      x.rows.length !== 1 || !/^\d+$/.test(String(x.rows[0].n))))
    throw new Refusal("Recovery table-count verification failed.");
  return result.map(x => String(x.rows[0].n));
}

export async function createOrderingRecovery(raw, runId, plan = reviewedPlan(), request = fetch, clientFactory = createClient, purpose = "ordering") {
  if(purpose!=="ordering"&&purpose!=="packaging")throw new Refusal("Unknown recovery purpose.");
  if (typeof runId !== "string" || !/^[1-9][0-9]{0,19}$/.test(runId))
    throw new Refusal("Fresh GitHub production run ID required for recovery branch.");
  const credential = credentialParts(raw).value;
  const collection = "/v1/organizations/tando/databases";
  const name = (purpose==="packaging"?"tan-do-bb-recovery-":"tan-do-lot05-recovery-") + runId;
  const path = collection + "/" + name;
  async function call(endpoint, method = "GET", body) {
    const response = await request(PLATFORM_URL + endpoint, {
      method, redirect: "error", signal: AbortSignal.timeout(20000),
      headers: {Authorization: "Bearer " + credential, Accept: "application/json",
        ...(body ? {"Content-Type": "application/json"} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Refusal("Turso recovery Platform API refused request (HTTP_" + response.status + "). A platform credential with database-create permission or independently verified recovery is required.");
    }
    try { return await response.json(); }
    catch { throw new Refusal("Turso recovery Platform API returned an invalid response."); }
  }
  const source = (await call(DATABASE_PATH))?.database;
  if (source?.Name !== "tan-do" || source.Hostname !== new URL(TARGET).hostname ||
      typeof source.DbId !== "string" || !source.DbId ||
      typeof source.group !== "string" || !/^[a-z0-9-]{1,64}$/.test(source.group) ||
      source.block_reads === true || source.block_writes === true)
    throw new Refusal("Recovery source does not match the fixed production database.");
  const started = Date.now();
  // One new provider-native snapshot in the existing group, never overwrite,
  // delete, upload a dump or point production traffic to this branch.
  console.log("Creating private Turso recovery branch: " + name);
  const created = (await call(collection, "POST", {
    name, group:source.group, seed:{type:"database",name:"tan-do"},
  }))?.database;
  const branch = (await call(path))?.database;
  const host = branch?.Hostname;
  const allowedHosts = [name + "-tando.turso.io", name + "-tando.aws-ap-southeast-1.turso.io"];
  const branchedAt = Date.parse(branch?.parent?.branched_at);
  if (created?.Name !== name || branch?.Name !== name || !branch.DbId ||
      created.DbId !== branch.DbId || branch.DbId === source.DbId ||
      created.Hostname !== host || !allowedHosts.includes(host) || branch.group !== source.group ||
      branch.parent?.id !== source.DbId || branch.parent?.name !== "tan-do" ||
      branch.block_reads === true || !Number.isFinite(branchedAt) ||
      branchedAt < started - 60000 || branchedAt > Date.now() + 60000)
    throw new Refusal("Recovery branch identity, parent or snapshot time could not be verified; production unchanged.");
  const token = (await call(path + "/auth/tokens?expiration=1h&authorization=read-only", "POST"))?.jwt;
  if (!databaseJwtShape(token) || token.length > 4096)
    throw new Refusal("Recovery branch read-only token invalid.");
  const backup = clientFactory({url:"https://" + host,authToken:token});
  let counts,catalogDigest;
  try {
    const state = await inspect(backup, plan);
    const fk = await backup.execute("PRAGMA foreign_key_check");
    if (state.state !== "INITIALIZED" || state.catalog !== true || fk.rows.length !== 0 ||
        (purpose==="ordering"?!!state.ordering:!(state.packs&&state.ordering&&state.home&&state.salesPolish)))
      throw new Refusal("Recovery branch schema, receipts or foreign keys invalid; production unchanged.");
    if(purpose==="ordering")counts=await orderingBaselineCounts(backup,plan);
    else {
      const {packagingSnapshot,packagingDigest}=await import("./packaging-regroup.mjs");
      const tx=await backup.transaction("read");
      try{catalogDigest=packagingDigest(await packagingSnapshot(tx));await tx.rollback();}finally{tx.close();}
    }
  } finally { backup.close(); }
  console.log("Verified Turso recovery branch: " + name + "; snapshot UTC " + new Date(branchedAt).toISOString());
  return purpose==="ordering"?{name,branchedAt,counts}:{name,branchedAt,catalogDigest};
}

export async function migrateOrderingWithProviderRecovery(client, raw, runId, plan = reviewedPlan(), request = fetch, clientFactory = createClient) {
  const state = await inspect(client,plan);
  if (state.state !== "INITIALIZED" || state.catalog !== true)
    throw new Refusal("Provider recovery requires verified original catalog schema and receipts.");
  if (state.ordering) return migrateOrdering(client,plan);
  const recovery = await createOrderingRecovery(raw,runId,plan,request,clientFactory);
  return migrateOrdering(client,plan,{providerRecovery:recovery});
}

// Combined LOT 07A+07B release: one backup, one write transaction, both receipts.
export async function migrateSalesPolish(client,plan=reviewedPlan()){
  const direct=directSalesPlan(),polish=salesPolishPlan();
  const tx=await client.transaction("write");
  try{
    const before=await inspect(tx,plan);
    if(before.state!=="INITIALIZED"||before.contact!==true)throw new Refusal("Combined sales migration requires verified sales contact receipts.");
    const fkBefore=await tx.execute("PRAGMA foreign_key_check");
    if(fkBefore.rows.length)throw new Refusal("Existing foreign key violation; no migration.");
    if(!before.directSales)await tx.batch([...direct.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[DIRECT_MIGRATION,direct.sha256]}]);
    if(!before.salesPolish)await tx.batch([...polish.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[POLISH_MIGRATION,polish.sha256]}]);
    const after=await inspect(tx,plan),fk=await tx.execute("PRAGMA foreign_key_check");
    if(after.state!=="INITIALIZED"||!after.directSales||!after.salesPolish||fk.rows.length)throw new Refusal("Combined sales readback failed; no commit.");
    await tx.commit();
  }catch(e){try{await tx.rollback();}catch{}throw e;}finally{tx.close();}
  const after=await inspect(client,plan);
  if(after.state!=="INITIALIZED"||!after.salesPolish)throw new Refusal("Combined sales post-commit verification failed; inspect before retry.");
  console.log("Combined LOT 07A and LOT 07B schema, preserved rows and receipts verified");
  return after;
}
// Only the separately authorized owner command may execute the additive DDL.
export async function migrateHome(client,plan=reviewedPlan()){
  const extension=homePlan(),tx=await client.transaction("write");
  try{
    const before=await inspect(tx,plan);
    if(before.state!=="INITIALIZED"||!before.salesPolish)throw new Refusal("Home requires verified combined sales schema and receipts.");
    const fkBefore=await tx.execute("PRAGMA foreign_key_check");
    if(fkBefore.rows.length)throw new Refusal("Existing foreign key violation; no migration.");
    if(!before.home)await tx.batch([...extension.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[HOME_MIGRATION,extension.sha256]}]);
    const after=await inspect(tx,plan),fk=await tx.execute("PRAGMA foreign_key_check");
    if(after.state!=="INITIALIZED"||!after.home||fk.rows.length)throw new Refusal("Home migration readback failed; no commit.");
    await tx.commit();
  }catch(e){try{await tx.rollback();}catch{}throw e;}finally{tx.close();}
  const after=await inspect(client,plan);
  if(after.state!=="INITIALIZED"||!after.home)throw new Refusal("Home post-commit verification failed; inspect before retry.");
  console.log("LOT 09B additive schema and receipts verified");
  return after;
}
export async function migratePacks(client,plan=reviewedPlan()){
  const extension=packPlan(),tx=await client.transaction("write");
  try{
    const before=await inspect(tx,plan);
    if(before.state!=="INITIALIZED"||!before.home)throw new Refusal("Packs require verified home schema and receipts.");
    if((await tx.execute("PRAGMA foreign_key_check")).rows.length)throw new Refusal("Existing foreign key violation; no migration.");
    if(!before.packs)await tx.batch([...extension.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[PACK_MIGRATION,extension.sha256]}]);
    const after=await inspect(tx,plan),fk=await tx.execute("PRAGMA foreign_key_check");
    if(after.state!=="INITIALIZED"||!after.packs||fk.rows.length)throw new Refusal("Pack migration readback failed; no commit.");
    await tx.commit();
  }catch(e){try{await tx.rollback();}catch{}throw e;}finally{tx.close();}
  const after=await inspect(client,plan);
  if(after.state!=="INITIALIZED"||!after.packs)throw new Refusal("Pack post-commit verification failed; inspect before retry.");
  return after;
}

// Owner-authorized additive permission table; no automatic backfill or grant.
export async function migratePriceAccess(client,plan=reviewedPlan()){
  const extension=priceAccessPlan(),tx=await client.transaction("write");
  try{
    const before=await inspect(tx,plan);
    if(before.state!=="INITIALIZED"||!before.packs)throw new Refusal("Price access requires verified pack schema and receipts.");
    if((await tx.execute("PRAGMA foreign_key_check")).rows.length)throw new Refusal("Existing foreign key violation; no migration.");
    if(!before.priceAccess)await tx.batch([...extension.steps,
      {sql:'INSERT INTO "tando_schema_migrations" (migration,sha256) VALUES (?,?)',args:[PRICE_ACCESS_MIGRATION,extension.sha256]}]);
    const after=await inspect(tx,plan),fk=await tx.execute("PRAGMA foreign_key_check");
    if(after.state!=="INITIALIZED"||!after.priceAccess||fk.rows.length)throw new Refusal("Price access migration readback failed; no commit.");
    await tx.commit();
  }catch(e){try{await tx.rollback();}catch{}throw e;}finally{tx.close();}
  const after=await inspect(client,plan);
  if(after.state!=="INITIALIZED"||!after.priceAccess)throw new Refusal("Price access post-commit verification failed; inspect before retry.");
  return after;
}

export async function runMaintenance(client, mode, plan = reviewedPlan()) {
  // Standalone LOT 07A migration/verification is no longer an authorized path.
  if(mode==="migrate-direct-sales"||mode==="verify-direct-sales")
    throw new Refusal("Use combined sales migration or verification.");
  // A single owner command can finish first-time initialization or stop
  // cleanly on an already-initialized database; no repeated DDL on retry.
  const connectivity = await client.execute("SELECT 1 AS probe");
  if (connectivity.rows.length !== 1 || Number(connectivity.rows[0].probe) !== 1)
    throw new Refusal("Unexpected connection probe result.");
  console.log("Turso SELECT 1 PASS");
  const before = await inspect(client, plan);
  console.log("Turso preflight state: " + before.state + "; schema objects: " + before.objects);
  if (!["EMPTY", "INITIALIZED"].includes(before.state))
    throw new Refusal("Unexpected schema. No automatic repair.");
  if (mode === "verify-intake") {
    // LOT 07 uses exactly the LOT 06 schema. Verify all pinned receipts and
    // integrity without a write transaction, DDL, or backup assertion.
    if (before.state !== "INITIALIZED" || before.intake !== true)
      throw new Refusal("Verified LOT 06 intake schema and receipts required.");
    const fk = await client.execute("PRAGMA foreign_key_check");
    if (fk.rows.length !== 0) throw new Refusal("Intake foreign key check failed.");
    console.log("LOT 06 intake schema, receipts and foreign keys verified (read only)");
    return before;
  }
  if (mode === "verify-contact") {
    if (before.state !== "INITIALIZED" || before.contact !== true)
      throw new Refusal("Verified sales contact schema and receipts required.");
    const fk = await client.execute("PRAGMA foreign_key_check");
    if (fk.rows.length !== 0) throw new Refusal("Contact foreign key check failed.");
    console.log("Sales contact schema and receipts verified (read only)");
    return before;
  }
  if(mode==="verify-packs"){
    if(before.state!=="INITIALIZED"||!before.packs)throw new Refusal("Verified pack schema and receipts required.");
    if((await client.execute("PRAGMA foreign_key_check")).rows.length)throw new Refusal("Pack foreign key check failed.");
    console.log("Pack schema, receipts and foreign keys verified (read-only)");
    return before;
  }
  if(mode==="migrate-packs")return migratePacks(client,plan);
  if(mode==="verify-price-access"){
    if(before.state!=="INITIALIZED"||!before.priceAccess)throw new Refusal("Verified price access schema and receipts required.");
    if((await client.execute("PRAGMA foreign_key_check")).rows.length)throw new Refusal("Price access foreign key check failed.");
    return before;
  }
  if(mode==="migrate-price-access")return migratePriceAccess(client,plan);
  if(mode==="verify-home"){
    if(before.state!=="INITIALIZED"||!before.home)throw new Refusal("Verified home schema and receipts required.");
    if((await client.execute("PRAGMA foreign_key_check")).rows.length)throw new Refusal("Home foreign key check failed.");
    return before;
  }
  if(mode==="migrate-home")return migrateHome(client,plan);
  if(mode==="verify-sales-polish"){
    if(before.state!=="INITIALIZED"||!before.salesPolish)throw new Refusal("Verified combined sales schema and receipts required.");
    const fk=await client.execute("PRAGMA foreign_key_check");
    if(fk.rows.length)throw new Refusal("Combined sales foreign key check failed.");
    return before;
  }
  if(mode==="migrate-sales-polish")return migrateSalesPolish(client,plan);
  if (mode === "migrate-contact") return migrateContact(client,plan);
  if (mode === "migrate-catalog") return migrateCatalog(client, plan);
  if (mode === "migrate-intake") return migrateIntake(client, plan);
  if (mode === "migrate-ordering") return migrateOrdering(client, plan);
  if (mode === "migrate-ordering-empty-recovery") return migrateOrdering(client, plan, {emptyRecovery:true});
  if (mode === "migrate-ordering-provider-recovery") return migrateOrderingWithProviderRecovery(client, process.env.TURSO_MIGRATION_TOKEN, process.env.GITHUB_RUN_ID, plan);
  if (mode === "inspect" || before.state === "INITIALIZED") return before;
  return initialize(client, plan);
}

// Keep the original maintenance secret in the existing credential launcher.
// This is process/environment separation, not an OS sandbox.
export async function launchCatalogAudit(raw, {request=fetch,clientFactory=createClient,spawn=spawnSync}={}){
  const token=await resolveMigrationToken(raw,request,clientFactory,{readOnly:true});
  const result=spawn(process.execPath,[fileURLToPath(new URL("./catalog-audit.mjs",import.meta.url))],{
    env:{}, input:token, stdio:["pipe","inherit","inherit"], timeout:90000,
  });
  if(result.error||result.status!==0)throw new Refusal("Read-only catalog audit did not complete.");
}

async function main() {
  const mode = process.argv[2];
  if(process.argv.length===3&&mode==="audit-catalog"){
    await launchCatalogAudit(process.env.TURSO_MIGRATION_TOKEN);
    return;
  }
  if(process.argv.length===3&&mode==="regroup-packaging"){
    const plan=reviewedPlan();
    const raw=process.env.TURSO_MIGRATION_TOKEN;
    const token=await resolveMigrationToken(raw);
    const client=createClient({url:TARGET,authToken:token,intMode:"bigint"});
    try{
      const {packagingPreflight,regroupPackaging}=await import("./packaging-regroup.mjs");
      const preflight=await packagingPreflight(client,plan);
      console.log("Packaging preflight counts only: "+JSON.stringify(preflight));
      const recovery=await createOrderingRecovery(raw,process.env.GITHUB_RUN_ID,plan,fetch,createClient,"packaging");
      const result=await regroupPackaging(client,recovery.catalogDigest,plan);
      console.log("Packaging regroup committed and verified (counts only): "+JSON.stringify(result));
    }finally{client.close();}
    return;
  }
  if (process.argv.length !== 3 || !["inspect", "initialize", "initialize-empty", "migrate-catalog", "migrate-ordering", "migrate-ordering-empty-recovery", "migrate-ordering-provider-recovery", "migrate-intake", "verify-intake", "migrate-contact", "verify-contact", "migrate-sales-polish", "verify-sales-polish", "migrate-home", "verify-home", "migrate-packs", "verify-packs", "migrate-price-access", "verify-price-access"].includes(mode))
    throw new Refusal("Use an authorized inspect or initialize command.");
  const plan = reviewedPlan();
  console.log("Fixed Turso target: tan-do-tando; reviewed migration SHA256: " + plan.sha256);
  const token = await resolveMigrationToken(process.env.TURSO_MIGRATION_TOKEN);
  console.log("Turso database token verified for fixed target (no credential output).");
  const client = createClient({ url: TARGET, authToken: token });
  try {
    const result = await runMaintenance(client, mode, plan);
    console.log("Turso state: " + result.state + "; schema objects: " + result.objects);
  } catch (error) {
    if (!(error instanceof Refusal)) {
      console.error("Turso SDK diagnostic: " + safeDiagnostic(error));
      console.error("Turso read-only HTTP v2 diagnostic: " + await probeHttp(token));
      console.error("Turso read-only HTTP v3 diagnostic: " + await probeHttp(token, fetch, "v3"));
    }
    throw error;
  } finally { client.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Never print upstream messages, request headers, credentials, or row values.
    console.error(error instanceof Refusal ? error.message :
      "Turso operation failed (" + safeDiagnostic(error) + "). Inspect database state before any retry.");
    process.exitCode = 1;
  });
}
