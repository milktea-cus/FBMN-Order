import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {handler} from './signing/worker.mjs';
import {marker,validPolicy,audience,INSTANCE_MARKER} from './signing/instance-policy.mjs';
import {claimsAllowed} from './signing/oidc.mjs';
const c=JSON.parse(readFileSync(new URL('./signing-contract.json',import.meta.url),'utf8')),sha='a'.repeat(40);
const policy=channel=>({schemaVersion:1,channel,accountId:c.accountId,repository:c.repository,environment:c.environment,...c.targets[channel],mode:'bootstrap',sourceSha:sha});
function claims(p){const now=Math.floor(Date.now()/1000);return {iss:'https://token.actions.githubusercontent.com',aud:audience(p,'issue_comment'),sub:'repo:'+p.repository.fullName+':environment:'+p.environment,repository:p.repository.fullName,repository_id:String(p.repository.id),repository_owner_id:String(p.repository.ownerId),actor_id:String(p.repository.releaseActorId),run_attempt:'1',runner_environment:'github-hosted',ref_type:'branch',workflow_sha:sha,sha,ref:'refs/heads/main',event_name:'issue_comment',workflow_ref:p.repository.fullName+'/.github/workflows/apk-release.yml@refs/heads/main',environment:p.environment,run_id:'123',iat:now,nbf:now-1,exp:now+300};}
class Bucket{
 rows=new Map();
 async head(k){return this.rows.get(k)??null;}
 async get(k){return this.head(k);}
 async put(k,v,o={}){if(o.onlyIf?.etagDoesNotMatch==='*'&&this.rows.has(k))return null;const b={size:new TextEncoder().encode(v).length,text:async()=>v,json:async()=>JSON.parse(v)};this.rows.set(k,b);return b;}
}
async function env(p){const e={RELEASES:new Bucket(),SIGNING_BACKUP:new Bucket(),SIGNER_WRAP_KEY:{get:async()=>p.channel==='admin'?'d'.repeat(64):'e'.repeat(64)}};await e.RELEASES.put(INSTANCE_MARKER,JSON.stringify(marker(p,'release')));await e.SIGNING_BACKUP.put(INSTANCE_MARKER,JSON.stringify(marker(p,'backup')));return e;}
const req=(p,path,method='GET',value)=>{const body=value===undefined?undefined:JSON.stringify(value);return new Request(p.origin+path,{method,body,headers:body?{'content-length':String(new TextEncoder().encode(body).length)}:{}});};
test('both exact isolated signer policies: cross-audience, SHA, repo, binding and disabled rejection',async()=>{
 const a=policy('admin'),b=policy('customer-upload');
 assert.ok(validPolicy(a)&&validPolicy(b));assert.ok(claimsAllowed(claims(a),a));
 assert.equal(claimsAllowed(claims(a),b),false);
 assert.equal(claimsAllowed({...claims(a),sha:'f'.repeat(40),workflow_sha:'f'.repeat(40)},a),false);
 assert.equal(validPolicy({...a,bucket:b.bucket}),false);
 const e=await env(a);
 assert.equal((await handler(b,async()=>claims(b))(req(b,'/health'),e)).status,503);
 assert.equal((await handler({...a,mode:'disabled'},async()=>claims(a))(req(a,'/internal/v1/admin/signing'),e)).status,403);
});
for(const ch of ['admin','customer-upload'])test(ch+' creates two encrypted immutable copies, recovers interruption and never publishes',async()=>{
 const p=policy(ch),e=await env(p),h=handler(p,async()=>claims(p)),path='/internal/v1/'+ch+'/signing',key='_private/signing/'+ch+'.json',fixture={p12:'ZmFrZQ==',password:'c'.repeat(48),signerSha256:'b'.repeat(64)};
 assert.equal((await handler(p,async()=>null)(req(p,path,'PUT',fixture),e)).status,401);
 assert.equal((await h(req(p,path),e)).status,404);
 assert.equal((await h(req(p,path,'PUT',fixture),e)).status,201);
 const primary=await (await e.RELEASES.get(key)).text(),backup=await (await e.SIGNING_BACKUP.get(key)).text();
 assert.equal(primary,backup);assert.ok(!primary.includes(fixture.password)&&!primary.includes(fixture.p12));
 assert.equal((await h(req(p,path,'PUT',fixture),e)).status,409);
 e.RELEASES.rows.delete(key);
 assert.deepEqual(await (await h(req(p,path),e)).json(),fixture);
 assert.equal(await (await e.RELEASES.get(key)).text(),backup);
 assert.equal((await h(req(p,'/'+key),e)).status,404);
 assert.equal((await h(req(p,'/v1/apps/admin/install.apk'),e)).status,404);
 assert.equal((await h(req(p,'/internal/v1/'+(ch==='admin'?'customer-upload':'admin')+'/signing'),e)).status,404);
 const other=await env(p);other.RELEASES.rows.set(key,e.RELEASES.rows.get(key));other.SIGNING_BACKUP.rows.set(key,{...e.SIGNING_BACKUP.rows.get(key),text:async()=>backup+' '});
 assert.equal((await h(req(p,path),other)).status,500);
});
