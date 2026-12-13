import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,createHash} from "node:crypto";
import {handle} from "./worker.mjs";
import {claimsAllowed} from "./oidc.mjs";

const now=Math.floor(Date.now()/1000);
const payload="YWJj";
const policy={schema:1,environment:"fbmn-instance-production",repository:{fullName:"milktea-cus/FBMN-Order",id:1487165614,ownerId:301684921,releaseActorId:301684921},sourceSha:"a".repeat(40),authorizedRunId:"123",encodedSha256:createHash("sha256").update(payload).digest("hex"),expiresAt:now+300};
const workflow="milktea-cus/FBMN-Order/.github/workflows/catalog-import.yml@refs/heads/main";
const claims={iss:"https://token.actions.githubusercontent.com",aud:"fbmn-catalog-import",sub:"repo:milktea-cus/FBMN-Order:environment:fbmn-instance-production",repository:"milktea-cus/FBMN-Order",repository_id:"1487165614",repository_owner_id:"301684921",actor_id:"301684921",run_attempt:"1",runner_environment:"github-hosted",ref_type:"branch",workflow_sha:policy.sourceSha,sha:policy.sourceSha,ref:"refs/heads/main",event_name:"issue_comment",workflow_ref:workflow,environment:policy.environment,run_id:"123",exp:now+120,nbf:now-5,iat:now-5};
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const jwk={...publicKey.export({format:"jwk"}),kid:"fixture",alg:"RS256",use:"sig"};
const fetcher=async()=>new Response(JSON.stringify({keys:[jwk]}));
const enc=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
function token(c=claims){const s=enc({alg:"RS256",kid:"fixture"})+"."+enc(c);return s+"."+sign("RSA-SHA256",Buffer.from(s),privateKey).toString("base64url");}
function req(auth,path="/v1/payload"){return new Request("https://example.test"+path,{headers:auth?{Authorization:"Bearer "+auth}:{}});}
const env={FBMN_CATALOG_INPUT_POLICY:JSON.stringify(policy),FBMN_CATALOG_PAYLOAD:payload};
test("exact workflow can read private input, no caching or public disclosure",async()=>{
 assert.equal((await handle(req(null),env,fetcher)).status,403);
 assert.equal((await handle(req(token(),"/"),env,fetcher)).status,404);
 const res=await handle(req(token()),env,fetcher);
 assert.equal(res.status,200);assert.equal(await res.text(),payload);assert.equal(res.headers.get("Cache-Control"),"no-store");
 assert.equal((await handle(req(token()),{...env,FBMN_CATALOG_PAYLOAD:"d3Jvbmc="},fetcher)).status,503);
});
test("read-only environment is distinct from production publish authorization",async()=>{
 const reader={...policy,environment:"fbmn-catalog-read"};
 const readClaims={...claims,environment:"fbmn-catalog-read",sub:"repo:milktea-cus/FBMN-Order:environment:fbmn-catalog-read"};
 const readEnv={...env,FBMN_CATALOG_INPUT_POLICY:JSON.stringify(reader)};
 assert.equal((await handle(req(token(readClaims)),readEnv,fetcher)).status,200);
 assert.equal((await handle(req(token(claims)),readEnv,fetcher)).status,403);
 assert.equal((await handle(req(token(readClaims)),env,fetcher)).status,403);
});
test("different run, SHA, actor, workflow, expiry, signature refuse",async()=>{
 for(const c of [{...claims,run_id:"124"},{...claims,actor_id:"1"},{...claims,workflow_ref:workflow.replace("catalog-import","apk-release")},{...claims,sha:"b".repeat(40),workflow_sha:"b".repeat(40)},{...claims,exp:now-1}]){
  assert.equal(claimsAllowed(c,policy),false);
  assert.equal((await handle(req(token(c)),env,fetcher)).status,403);
 }
 const t=token(),parts=t.split(".");parts[2]=(parts[2][0]==="a"?"b":"a")+parts[2].slice(1);
 assert.equal((await handle(req(parts.join(".")),env,fetcher)).status,403);
 assert.equal((await handle(req(t),{...env,FBMN_CATALOG_INPUT_POLICY:JSON.stringify({...policy,expiresAt:now-1})},fetcher)).status,403);
});
