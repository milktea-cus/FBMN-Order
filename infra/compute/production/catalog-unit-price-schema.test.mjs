import test from 'node:test';
import assert from 'node:assert/strict';
import {orderPriceSql,orderPriceMigration,previousOrderPricePlan} from './first-schema-core.mjs';
import {applyPriceSchema,schemaState} from './catalog-unit-price-schema.mjs';
const old={schema:[{type:'table',name:'products',tbl_name:'products',sql:'CREATE TABLE "products" (id TEXT PRIMARY KEY)'}],receipts:[]};
const next={schema:[{...old.schema[0],sql:'CREATE TABLE "products" (id TEXT PRIMARY KEY, "showUnitPrice" BOOLEAN NOT NULL DEFAULT true)'}],receipts:[orderPriceMigration]};
function fixture({bad=false,current=false}={}){
 let state=current?'current':'previous',commits=0,rolled=false,mutations=[];
 const tx={execute:async query=>{
  const sql=typeof query==='string'?query:query.sql;
  if(sql.startsWith('SELECT type,name'))return {rows:(state==='current'?next:old).schema};
  if(sql.startsWith('SELECT migration'))return {rows:bad?[{migration:'foreign',sha256:'x'}]:(state==='current'?next:old).receipts};
  if(sql.includes('npp_access_state'))return {rows:[{id:'local',paused:0,revision:1}]};
  if(sql==='PRAGMA foreign_key_check')return {rows:[]};
  mutations.push(sql);
  if(sql.startsWith('INSERT INTO "fbmn_schema_receipts"'))state='current';
  return {rows:[]};
 },commit:async()=>{commits++;},rollback:async()=>{rolled=true;},close(){}};
 return {db:{transaction:async()=>tx},mutations,stats:()=>({commits,rolled})};
}
test('price migration is a single DDL plus receipt and is idempotent',async()=>{
 const f=fixture();await applyPriceSchema(f.db,old,next);
 assert.deepEqual(f.mutations,[orderPriceSql,'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)']);
 assert.deepEqual(f.stats(),{commits:2,rolled:false});
 const done=fixture({current:true});await applyPriceSchema(done.db,old,next);assert.deepEqual(done.mutations,[]);
});
test('unknown schema or receipts are refused without writes',async()=>{
 const f=fixture({bad:true});await assert.rejects(()=>applyPriceSchema(f.db,old,next),/rollout_price_schema/);
 assert.deepEqual(f.mutations,[]);assert.equal(f.stats().rolled,true);
 assert.throws(()=>previousOrderPricePlan({instance:'fbmn-order',receipts:Array(14).fill(orderPriceMigration),schema:next.schema}),/first_schema_refused/);
});
