import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectProjects,selectionEvidence,ProjectSelectionError,controlProjectId} from './prisma-project-selection.mjs';
const order={name:'fbmn-order',id:'o'.repeat(24)};
const control={name:'fbmn-control',id:controlProjectId};
function failure(rows,code,target){
  let caught;
  try{selectProjects(rows);}catch(e){caught=e;}
  assert.ok(caught instanceof ProjectSelectionError);
  assert.equal(caught.code,code);assert.equal(caught.phase,'projects');assert.equal(caught.target,target);
  return caught;
}
test('selection remains exact-name and pinned-Control; no guessed casing fallback',()=>{
  assert.deepEqual(selectProjects([order,control]),[order,control]);
  const e=failure([{...order,name:'FBMN-Order'},control],'project_not_found','fbmn-order');
  assert.equal(e.selection.expected[0].exactNameMatches,0);
  assert.equal(e.selection.expected[0].caseOnlyMatches,1);
  assert.equal(e.selection.fbmnCandidates[0].name,'FBMN-Order');
});
test('missing, duplicate, invalid ID, wrong Control and alias collision are distinct',()=>{
  failure([control],'project_not_found','fbmn-order');
  failure([order,order,control],'project_name_ambiguous','fbmn-order');
  const e=failure([{...order,id:'other:format'},control],'project_id_invalid','fbmn-order');
  assert.deepEqual(e.selection.expected[0].idFormats,['unsupported']);
  failure([order,{...control,id:'x'.repeat(24)}],'control_project_mismatch','fbmn-control');
  failure([{...order,id:'proj_'+controlProjectId},control],'project_alias_collision');
});
test('only explicit FBMN metadata is retained; secrets, arbitrary URLs and unrelated projects are not',()=>{
  const evidence=selectionEvidence([null,42,{...order,private_key:'PRIVATE-CANARY',token:'PRIVATE-CANARY'},
    {...control,value:'PRIVATE-CANARY'},{name:'other-private-project',id:'PRIVATE-CANARY'},
    {name:'fbmn-invalid\nPRIVATE-CANARY',id:'https://private.invalid/PRIVATE-CANARY'}]);
  const text=JSON.stringify(evidence);
  assert.ok(!text.includes('PRIVATE-CANARY'));assert.ok(!text.includes('other-private-project'));
  assert.equal(evidence.totalProjects,6);assert.equal(evidence.fbmnCandidates.length,3);
  assert.deepEqual(evidence.fbmnCandidates[2],{name:null,id:null,idSupported:false});
});
test('empty lists and bounded diagnostics do not invent a successful inventory',()=>{
  failure([],'project_not_found','fbmn-order');
  assert.deepEqual(selectionEvidence({token:'PRIVATE-CANARY'}),{invalidList:true});
  assert.deepEqual(selectionEvidence(Array(1001).fill(order)),{invalidList:true});
  const e=selectionEvidence(Array(40).fill(order));
  assert.equal(e.expected[0].exactNameMatches,40);assert.equal(e.expected[0].idFormats.length,10);
  assert.equal(e.fbmnCandidates.length,20);
});
