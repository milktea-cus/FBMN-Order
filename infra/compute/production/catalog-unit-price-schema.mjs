// Add exactly one presentation flag. No price, SKU, pack, order or customer
// rows are rewritten. Use the established owner-only serialized rollout,
// scoped DB tokens and verified provider recovery copy. The compatible
// runtime is already live. Recovery retries this additive DDL on the live DB;
// the backup is for disaster recovery, never an automatic database rollback.
import {isDeepStrictEqual as equal} from 'node:util';
import {schemaQuery,canonical,validatePlan,previousOrderPricePlan,orderPriceMigration,orderPriceSql,previousOrderInvitationPlan,orderInvitationMigration,orderInvitationSql,targets} from './first-schema-core.mjs';
const need=(value,code='rollout_price_schema')=>{if(!value)throw Error(code);};
export async function schemaState(db,oldPlan,newPlan){
 const schema=canonical((await db.execute(schemaQuery)).rows);
 const receipts=(await db.execute('SELECT migration,sha256 FROM "fbmn_schema_receipts" ORDER BY migration')).rows.map(({migration,sha256})=>({migration,sha256}));
 const state=equal(schema,newPlan.schema)&&equal(receipts,newPlan.receipts)?'current':
  equal(schema,oldPlan.schema)&&equal(receipts,oldPlan.receipts)?'previous':null;
 need(state);
 const rows=(await db.execute('SELECT id,paused,revision FROM "npp_access_state"')).rows;
 need(rows.length===1&&rows[0].id==='local'&&[0,1].includes(Number(rows[0].paused))&&
  Number.isSafeInteger(Number(rows[0].revision))&&Number(rows[0].revision)>=1);
 need(!(await db.execute('PRAGMA foreign_key_check')).rows.length);
 return state;
}
async function inspect(db,oldPlan,newPlan){
 const tx=await db.transaction('read');
 try{const state=await schemaState(tx,oldPlan,newPlan);await tx.commit();return state;}
 finally{tx.close();}
}
async function applySchema(db,oldPlan,newPlan,sql,migration){
 const tx=await db.transaction('write');
 try{
  const state=await schemaState(tx,oldPlan,newPlan);
  if(state==='previous'){
   await tx.execute(sql);
   await tx.execute({sql:'INSERT INTO "fbmn_schema_receipts" (migration,sha256) VALUES (?,?)',args:[migration.migration,migration.sha256]});
  }
  need(await schemaState(tx,oldPlan,newPlan)==='current');
  await tx.commit();
 }catch(e){try{await tx.rollback();}catch{}throw e;}finally{tx.close();}
 need(await inspect(db,oldPlan,newPlan)==='current');
}
export const applyPriceSchema=(db,oldPlan,newPlan)=>applySchema(db,oldPlan,newPlan,orderPriceSql,orderPriceMigration);
export const applyInvitationSchema=(db,oldPlan,newPlan)=>applySchema(db,oldPlan,newPlan,orderInvitationSql,orderInvitationMigration);
export async function ensureCatalogUnitPriceSchema(plan,options){
 validatePlan(plan);return ensureSchema(plan,previousOrderPricePlan(plan),applyPriceSchema,'cat',options);
}
export async function ensureCustomerInvitationSchema(plan,options){
 validatePlan(plan);return ensureSchema(plan,previousOrderInvitationPlan(plan),applyInvitationSchema,'invite',options);
}
async function ensureSchema(plan,old,apply,kind,{provider,connect,runId,recheck,emit=console.log}){
 need(/^[0-9]{1,20}$/.test(runId??''));
 const target=targets['fbmn-order'],source=await provider.info('fbmn-order');
 need('libsql://'+source.hostname===target);
 const open=async(name,url,readOnly)=>connect({url,authToken:await provider.jwt(name,readOnly)});
 const live=await open('fbmn-order',target,true);
 let state;
 try{state=await inspect(live,old,plan);}finally{live.close();}
 if(state==='current'){emit('FBMN Order additive schema already verified');return;}
 await recheck();
 const backupName='fbmn-order-'+kind+'-backup-'+runId;
 const backup=await provider.backup(backupName,source);
 emit('FBMN Order additive recovery copy created: '+backupName);
 const copy=await open(backup.name,'libsql://'+backup.hostname,true);
 try{need(await inspect(copy,old,plan)==='previous','rollout_price_backup');}finally{copy.close();}
 emit('FBMN Order additive recovery copy verified: '+backupName);
 await recheck();
 const db=await open('fbmn-order',target,false);
 try{await apply(db,old,plan);}finally{db.close();}
 emit('FBMN Order additive schema applied and read back');
}
