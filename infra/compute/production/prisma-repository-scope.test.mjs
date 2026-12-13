import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repositoryProject} from './prisma-repository-scope.mjs';
import {selectProjects,controlProjectId} from './prisma-project-selection.mjs';
const env={GITHUB_REPOSITORY:'milktea-cus/FBMN-Control',GITHUB_REPOSITORY_ID:'1489891113',
  GITHUB_REPOSITORY_OWNER_ID:'301684921',GITHUB_ACTOR_ID:'301684921',GITHUB_EVENT_NAME:'workflow_dispatch',
  GITHUB_REF:'refs/heads/main',GITHUB_SHA:'a'.repeat(40)};
const orderEnv={...env,GITHUB_REPOSITORY:'milktea-cus/FBMN-Order',GITHUB_REPOSITORY_ID:'1487165614'};
test('actual Control visibility of one project is sufficient for its own repository',()=>{
  // Exact public row observed in run 48493631670; no synthetic second project.
  const control={name:'fbmn-control',id:'proj_'+controlProjectId};
  assert.equal(repositoryProject(env),'fbmn-control');
  assert.deepEqual(selectProjects([control],[repositoryProject(env)]),[control]);
  assert.throws(()=>selectProjects([control],[repositoryProject(orderEnv)]),/project_not_found/);
});
test('Order uses its own repository identity, never Control credentials or an arbitrary project',()=>{
  const order={name:'fbmn-order',id:'o'.repeat(24)};
  assert.equal(repositoryProject(orderEnv),'fbmn-order');
  assert.deepEqual(selectProjects([order],[repositoryProject(orderEnv)]),[order]);
  assert.throws(()=>selectProjects([order],[repositoryProject(env)]),/project_not_found/);
  assert.throws(()=>selectProjects([order],['other']),/invalid_inventory_shape/);
  assert.throws(()=>selectProjects([order],['fbmn-order','fbmn-order']),/invalid_inventory_shape/);
});
test('canonical repository names must match numeric identities and owner-only main context',()=>{
  for(const original of [env,orderEnv]){
    for(const replacement of [{GITHUB_REPOSITORY:'clone/control'},{GITHUB_REPOSITORY_ID:'1'},
      {GITHUB_REPOSITORY_OWNER_ID:'1'},{GITHUB_ACTOR_ID:'1'},{GITHUB_EVENT_NAME:'pull_request'},
      {GITHUB_REF:'refs/heads/feature'},{GITHUB_HEAD_REF:'feature'},{GITHUB_SHA:'bad'},{PRISMA_SERVICE_TOKEN:'old-token'}])
      assert.throws(()=>repositoryProject({...original,...replacement}),/untrusted_context/);
  }
  assert.throws(()=>repositoryProject({...orderEnv,GITHUB_REPOSITORY_ID:env.GITHUB_REPOSITORY_ID}),/untrusted_context/);
});
test('the existing exact owner comment trigger works independently in both repositories',()=>{
  for(const original of [env,orderEnv]){
    const context={...original,GITHUB_EVENT_NAME:'issue_comment'};
    const user={id:301684921,type:'User'};
    const event={action:'created',repository:{id:Number(context.GITHUB_REPOSITORY_ID),full_name:context.GITHUB_REPOSITORY,
      default_branch:'main'},sender:user,comment:{user,body:'/inspect fbmn providers '+context.GITHUB_SHA}};
    assert.equal(repositoryProject(context,event),repositoryProject(original));
    assert.throws(()=>repositoryProject(context,{...event,comment:{...event.comment,body:event.comment.body+'\nextra'}}),/untrusted_context/);
    assert.throws(()=>repositoryProject(context,{...event,sender:{id:301684921,type:'Bot'}}),/untrusted_context/);
  }
});

test('auth activation is exact owner main comment and Control only',()=>{
 const ctx={...env,GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1'};
 const user={id:301684921,type:'User'};
 const e={action:'created',repository:{id:1489891113,full_name:ctx.GITHUB_REPOSITORY,default_branch:'main'},issue:{number:19},sender:user,comment:{user,body:'/deploy fbmn auth '+ctx.GITHUB_SHA}};
 assert.equal(repositoryProject(ctx,e,'activate-auth'),'fbmn-control');
 assert.throws(()=>repositoryProject(ctx,e,'deploy-api'));
 const order={...orderEnv,GITHUB_EVENT_NAME:'issue_comment',GITHUB_RUN_ATTEMPT:'1'};
 assert.throws(()=>repositoryProject(order,{...e,repository:{id:1487165614,full_name:order.GITHUB_REPOSITORY,default_branch:'main'},issue:{number:2,state:'open'}},'activate-auth'));
 assert.throws(()=>repositoryProject(ctx,{...e,comment:{...e.comment,body:e.comment.body+' extra'}},'activate-auth'));
});
