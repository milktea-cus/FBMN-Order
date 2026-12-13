import {readFileSync} from 'node:fs';
const scopes=Object.freeze({
  'milktea-cus/FBMN-Control':{id:'1489891113',project:'fbmn-control'},
  'milktea-cus/FBMN-Order':{id:'1487165614',project:'fbmn-order'},
});
// Each canonical repository's OIDC credential inspects only its own project.
// There is no caller-provided project selector or long-lived-token fallback.
export function repositoryProject(env,event,operation='inspect'){
  const scope=Object.hasOwn(scopes,env.GITHUB_REPOSITORY??'')?scopes[env.GITHUB_REPOSITORY]:null;
  if(!['inspect','prepare-service','bootstrap-db','reconcile-db','deploy-api','activate-auth','provision-platform','activate-business'].includes(operation)||!scope||env.GITHUB_REPOSITORY_ID!==scope.id||env.GITHUB_REPOSITORY_OWNER_ID!=='301684921'||
    env.GITHUB_ACTOR_ID!=='301684921'||!['workflow_dispatch','issue_comment'].includes(env.GITHUB_EVENT_NAME)||
    env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_HEAD_REF||! /^[a-f0-9]{40}$/.test(env.GITHUB_SHA??'')||
    env.PRISMA_SERVICE_TOKEN)throw Error('untrusted_context');
  if(['activate-auth','provision-platform','activate-business'].includes(operation)&&scope.project!=='fbmn-control')throw Error('untrusted_context');
  if(operation!=='inspect'&&(env.GITHUB_EVENT_NAME!=='issue_comment'||env.GITHUB_RUN_ATTEMPT!=='1'))throw Error('untrusted_context');
  if(env.GITHUB_EVENT_NAME==='issue_comment'){
    const e=event??JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
    // Control #1 is the already-merged bootstrap PR, not an ordinary issue.
    // Only its closed discussion is a command surface; checkout/CI always use
    // the current default-branch SHA, never this PR's historical or fork head.
    if(['provision-platform','activate-business'].includes(operation)&&(e.issue?.number!==1||e.issue.state!=='closed'||e.issue.pull_request?.url!=='https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1'))throw Error('untrusted_context');
    const prefix=operation==='activate-business'?'/activate fbmn control ':operation==='provision-platform'?'/provision fbmn platform ':operation==='activate-auth'?'/deploy fbmn auth ':operation==='deploy-api'?'/deploy fbmn api ':operation==='reconcile-db'?'/turso reconcile ':operation==='bootstrap-db'?'/turso bootstrap ':operation==='prepare-service'?'/prepare fbmn api-service ':'/inspect fbmn providers ';
    if(operation!=='inspect'&&(!Number.isSafeInteger(e.issue?.number)||e.issue.number<1||
      (scope.project==='fbmn-order'&&(e.issue.number!==2||e.issue.state!=='open'||e.issue.pull_request))))throw Error('untrusted_context');
    const command=prefix+env.GITHUB_SHA;
    const body=e.comment?.body;
    const matches=operation==='reconcile-db'?typeof body==='string'&&body.startsWith(command+' ')&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(body.slice(command.length+1)):body===command;
    if(e.action!=='created'||!matches||
      e.repository?.id!==Number(scope.id)||e.repository?.full_name!==env.GITHUB_REPOSITORY||
      e.repository?.default_branch!=='main'||
      [e.sender,e.comment?.user].some(u=>u?.id!==301684921||u?.type!=='User'))throw Error('untrusted_context');
  }
  return scope.project;
}
