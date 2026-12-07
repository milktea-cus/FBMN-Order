import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { inspect, reviewedPlan, resolveMigrationToken, safeDiagnostic, TARGET } from "./turso-production.mjs";

// Only this reviewed, privately supplied initial catalog is authorized.
// No product, SKU, price or customer data in public Git or Actions logs.
const production = Object.freeze({
  sha256: "f4edd3eff2c9d12bec3a9e40ca71ed7e41bbb1941bedb8a7415e4b62b7172a68",
  groups: 11, products: 354, variants: 334, sellable: 648,
});
class Refusal extends Error {}
function require(ok, message) { if (!ok) throw new Refusal(message); }
const hash = value => createHash("sha256").update(value).digest("hex");
const canonical = value => String(value).replace(/^[\x09-\x0d ]+|[\x09-\x0d ]+$/g,"").replace(/[a-z]/g,c=>c.toUpperCase());
const text = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max && s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
const price = p => Number.isSafeInteger(p) && p > 0 && p <= 1_000_000_000_000;
const note = n => n === "" || (typeof n === "string" && /^1 thùng: [1-9][0-9]{0,5} [\p{L}]+$/u.test(n));
const internal = s => /^TD-FAM-[A-F0-9]{12}$/.test(s);
const id = (kind, value) => "td-seed-" + kind + "-" + hash(value).slice(0,32);

export function decodeInitialCatalog(encoded, expected = production) {
  require(typeof encoded === "string", "Missing private initial catalog secret.");
  const value = encoded.trim();
  require(value.length > 0 && value.length <= 48000 && /^[A-Za-z0-9+/]+={0,2}$/.test(value),
    "Invalid initial catalog encoding.");
  let bytes;
  try { bytes = gunzipSync(Buffer.from(value,"base64"), {maxOutputLength: 200000}); }
  catch { throw new Refusal("Invalid compressed initial catalog."); }
  require(hash(bytes) === expected.sha256, "Initial catalog digest differs from reviewed payload.");
  let data;
  try { data = JSON.parse(bytes.toString("utf8")); }
  catch { throw new Refusal("Invalid initial catalog JSON."); }
  require(data && data.format === 1 && Array.isArray(data.groups) && Array.isArray(data.products) &&
    data.groups.length === expected.groups && data.products.length === expected.products,
    "Initial catalog counts or format differ from reviewed payload.");
  const groupNames = new Set();
  for (const [index,g] of data.groups.entries()) {
    require(Array.isArray(g) && g.length === 2 && g[0] === index+1 && text(g[1],100) &&
      !groupNames.has(g[1].toLowerCase()), "Invalid initial catalog group.");
    groupNames.add(g[1].toLowerCase());
  }
  const skus = new Set();
  const addSku = sku => {
    require(typeof sku === "string" && /^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(sku) && !skus.has(canonical(sku)),
      "Invalid or duplicated catalog SKU.");
    skus.add(canonical(sku));
  };
  let variants = 0, sellable = 0;
  for (const p of data.products) {
    require(Array.isArray(p) && p.length === 8, "Invalid catalog product shape.");
    const [group,sku,name,unit,base,option,pack,children] = p;
    addSku(sku);
    require(Number.isInteger(group) && group >= 1 && group <= data.groups.length && text(name,160) &&
      text(unit,40) && !/thùng|carton|case|c\/t/i.test(unit) && price(base) && note(pack) &&
      Array.isArray(children) && children.length <= 40, "Invalid retail catalog product.");
    require(children.length ? internal(sku) && text(option,40) : !internal(sku) && option === null,
      "Invalid internal product group or sellable SKU.");
    const labels = new Set();
    for (const v of children) {
      require(Array.isArray(v) && v.length === 4, "Invalid variant shape.");
      addSku(v[0]);
      require(!internal(v[0]) && text(v[1],60) && !labels.has(v[1].toLowerCase()) &&
        price(v[2]) && note(v[3]) && (!pack || pack === v[3]), "Invalid retail catalog variant.");
      labels.add(v[1].toLowerCase());
    }
    require(!children.length || base === Math.min(...children.map(v=>v[2])),
      "Parent reference price differs from lowest sellable variant.");
    const description = descriptionFor(p);
    require(description.length <= 1000, "Catalog description exceeds existing schema contract.");
    variants += children.length;
    sellable += children.length || 1;
  }
  require(variants === expected.variants && sellable === expected.sellable,
    "Initial catalog variant or sellable counts differ from reviewed payload.");
  return data;
}

// Shared pack notes are short plain text. Only mixed-pack products need
// SKU-prefixed notes in the existing description (no schema migration).
export function descriptionFor(p) {
  return p[6] || p[7].filter(v=>v[3]).map(v=>"SKU "+v[0]+": "+v[3]).join("\n");
}

async function state(client, plan) {
  const s = await inspect(client,plan);
  require(s.state === "INITIALIZED" && s.home === true && s.salesPolish === true,
    "Verified existing production schema and receipts required.");
  require((await client.execute("PRAGMA foreign_key_check")).rows.length === 0,
    "Existing foreign key violation. No catalog writes.");
  return s;
}

async function snapshot(client) {
  const r = await client.batch([
    "SELECT id,name,active,sortOrder FROM product_groups",
    "SELECT id,groupId,sku,name,unit,priceVnd,active,imageKey FROM products",
    "SELECT productId,description,optionName1,optionName2 FROM product_details",
    "SELECT id,productId,sku,value1,value2,priceVnd,active,sortOrder,imageKey FROM product_variants",
  ]);
  return r.map(result=>result.rows);
}
const equal = (row, target) => row && Object.keys(target).every(key=>
  typeof target[key] === "number" ? Number(row[key]) === target[key] : row[key] === target[key]);
function plannedRows(data, current) {
  const [oldGroups, oldProducts, oldDetails, oldVariants] = current;
  const groups = [], products = [], details = [], variants = [];
  const groupsByOrder = new Map();
  for (const [order,name] of data.groups) {
    const matches = oldGroups.filter(g=>String(g.name).trim().toLowerCase() === name.toLowerCase());
    require(matches.length <= 1 && (!matches.length || (matches[0].name === name && Number(matches[0].active) === 1)),
      "Existing category name or active state conflicts with initial catalog.");
    const group = matches[0] ? {id:matches[0].id,name,active:1,sortOrder:Number(matches[0].sortOrder)} :
      {id:id("group",name),name,active:1,sortOrder:order};
    groups.push(group);
    groupsByOrder.set(order,group.id);
  }
  for (const p of data.products) {
    const [order,sku,name,unit,base,option,,children] = p;
    const productId = id("product",sku);
    products.push({id:productId,groupId:groupsByOrder.get(order),sku,name,unit,priceVnd:base,active:1,imageKey:null});
    details.push({productId,description:descriptionFor(p),optionName1:option,optionName2:null});
    children.forEach((v,index)=>variants.push({id:id("variant",v[0]),productId,sku:v[0],
      value1:v[1],value2:"",priceVnd:v[2],active:1,sortOrder:index,imageKey:null}));
  }
  const allOld = [...oldProducts,...oldVariants];
  const newProducts = [], newDetails = [], newVariants = [];
  const newGroups = groups.filter(g=>!oldGroups.some(o=>equal(o,g)));
  require(newGroups.every(g=>!oldGroups.some(o=>o.id===g.id)), "Existing category ID conflicts with initial catalog.");
  for (const [i,p] of products.entries()) {
    const d = details[i], children = variants.filter(v=>v.productId===p.id);
    const hits = allOld.filter(o=>canonical(o.sku)===canonical(p.sku));
    const old = oldProducts.find(o=>o.id===p.id);
    if (hits.length || old) {
      // A repeat is allowed only if the entire deterministic product family
      // still matches. Never overwrite an existing price, image or edit.
      require(hits.length===1 && equal(hits[0],p) && equal(old,p) &&
        equal(oldDetails.find(o=>o.productId===p.id),d) &&
        oldVariants.filter(o=>o.productId===p.id).length===children.length &&
        children.every(v=>allOld.filter(o=>canonical(o.sku)===canonical(v.sku)).length===1 &&
          equal(oldVariants.find(o=>o.id===v.id),v)), "Existing SKU or catalog edit conflicts; no overwrite.");
    } else {
      require(!oldDetails.some(o=>o.productId===p.id) &&
        children.every(v=>!allOld.some(o=>canonical(o.sku)===canonical(v.sku)||o.id===v.id)),
        "Existing variant SKU or ID conflicts; no overwrite.");
      newProducts.push(p); newDetails.push(d); newVariants.push(...children);
    }
  }
  const extraGroups = oldGroups.filter(o=>!groups.some(g=>g.id===o.id)).length;
  return {groups,products,details,variants,newGroups,newProducts,newDetails,newVariants,extraGroups};
}

function insertStatements(table, rows, timestamp) {
  if (!rows.length) return [];
  const columns = Object.keys(rows[0]);
  const stamped = table==="product_groups"||table==="products";
  if (stamped) columns.push("updatedAt");
  const statements = [];
  // Small bounded multi-row INSERTs keep the libSQL transaction short.
  for(let offset=0;offset<rows.length;offset+=40) {
    const batch=rows.slice(offset,offset+40);
    const marks="("+columns.map(()=>"?").join(",")+")";
    statements.push({sql:"INSERT INTO "+table+" ("+columns.map(c=>'"'+c+'"').join(",")+") VALUES "+
      batch.map(()=>marks).join(","),args:batch.flatMap(r=>columns.map(c=>c==="updatedAt"?timestamp:r[c]))});
  }
  return statements;
}
const report = p => ({groups:p.groups.length,products:p.products.length,variants:p.variants.length,
  sellable:p.products.length-new Set(p.variants.map(v=>v.productId)).size+p.variants.length,
  newGroups:p.newGroups.length,newProducts:p.newProducts.length,newVariants:p.newVariants.length,
  extraExistingGroups:p.extraGroups});
function pending(p) { return p.newGroups.length+p.newProducts.length+p.newDetails.length+p.newVariants.length; }

export async function initialCatalogOperation(client,data,{write=false,plan=reviewedPlan()}={}) {
  if (!write) {
    await state(client,plan);
    return report(plannedRows(data,await snapshot(client)));
  }
  const tx=await client.transaction("write");
  let committed=false;
  try {
    await state(tx,plan);
    const p=plannedRows(data,await snapshot(tx));
    const timestamp=new Date().toISOString();
    const statements=[
      ...insertStatements("product_groups",p.newGroups,timestamp),
      ...insertStatements("products",p.newProducts,timestamp),
      ...insertStatements("product_details",p.newDetails,timestamp),
      ...insertStatements("product_variants",p.newVariants,timestamp),
    ];
    if(statements.length) await tx.batch(statements);
    const after=plannedRows(data,await snapshot(tx));
    require(pending(after)===0,"Initial catalog transaction readback incomplete.");
    await state(tx,plan);
    await tx.commit(); committed=true;
    const result=report(p);
    await state(client,plan);
    require(pending(plannedRows(data,await snapshot(client)))===0,"Catalog post-commit verification incomplete. Inspect before retry.");
    return result;
  } catch(e) {
    if(!committed) {try{await tx.rollback();}catch{}}
    throw e;
  } finally {tx.close();}
}

async function main() {
  const mode=process.argv[2];
  require(process.argv.length===3 && ["check-catalog","seed-catalog"].includes(mode),"Invalid initial catalog command.");
  const data=decodeInitialCatalog(process.env.TANDO_INITIAL_CATALOG);
  const token=await resolveMigrationToken(process.env.TURSO_MIGRATION_TOKEN);
  const client=createClient({url:TARGET,authToken:token});
  try {
    const counts=await initialCatalogOperation(client,data,{write:mode==="seed-catalog"});
    console.log("Verified initial catalog counts only: "+JSON.stringify(counts));
    console.log(mode==="seed-catalog"?"Initial catalog commit/readback verified.":"Initial catalog read-only preflight passed.");
  } finally {client.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{
  console.error(e instanceof Refusal?e.message:"Initial catalog operation failed ("+safeDiagnostic(e)+"). Inspect before retry.");
  process.exitCode=1;
});
