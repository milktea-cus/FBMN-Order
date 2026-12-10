import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {orderPlan} from './first-schema-plan.mjs';
import {inspectBaseline} from './fbmn-baseline.mjs';
import {initializeFresh,inspectFresh,runtimeConfig,healthResponse,targets} from '../../shared-first-schema/scripts/first-schema-core.mjs';
const plan=orderPlan('a'.repeat(40));
test('shared production bootstrap applies exactly the existing Order plan, keeps NPP paused and has no business rows',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'fbmn-order-bootstrap-'));
 const db=createClient({url:'file:'+join(tmp,'fresh.db')});
 try{
  assert.equal(await inspectFresh(db,plan),'EMPTY');
  const receipt=await initializeFresh(db,plan);
  assert.equal(receipt.initialized,true);assert.equal(receipt.businessEnabled,false);
  assert.equal(receipt.schemaSha256,plan.sha256);
  assert.deepEqual(await inspectBaseline(db),{state:'INITIALIZED',sha256:plan.sha256});
  assert.equal((await initializeFresh(db,plan)).initialized,false);
  const state=(await db.execute('SELECT id,paused,revision FROM npp_access_state')).rows[0];
  assert.equal(state.id,'local');assert.equal(Number(state.paused),1);assert.equal(Number(state.revision),1);
  await db.execute('UPDATE npp_access_state SET paused=0 WHERE id=\'local\'');
  await assert.rejects(()=>initializeFresh(db,plan),/first_schema_refused/);
  assert.equal(Number((await db.execute('SELECT paused FROM npp_access_state')).rows[0].paused),0);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
test('unexpected nonempty schema is preserved, wrong provider target is refused, HTTP never writes',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'fbmn-order-bootstrap-'));
 const db=createClient({url:'file:'+join(tmp,'other.db')});
 try{
  await db.execute('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
  await db.execute('INSERT INTO unrelated VALUES (1)');
  await assert.rejects(()=>initializeFresh(db,plan));
  assert.equal(Number((await db.execute('SELECT count(*) AS n FROM unrelated')).rows[0].n),1);
  assert.equal((await db.execute('SELECT name FROM sqlite_schema ORDER BY name')).rows.length,1);
  assert.throws(()=>runtimeConfig({DATABASE_URL:targets['fbmn-control'],TURSO_AUTH_TOKEN:'fixture'},plan));
  assert.equal(healthResponse('POST','/healthz',null).status,404);
 }finally{db.close();rmSync(tmp,{recursive:true,force:true});}
});
