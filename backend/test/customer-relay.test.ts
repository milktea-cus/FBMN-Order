import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign} from "node:crypto";
import {CustomerRelay,readCustomerRelayConfig,validateRelayProof,type RelayEndpoint} from "../src/customer-relay";
import {decodeRelayReference,relayReference} from "../src/relay-reference";
const key=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const publicKey=key.publicKey.export({format:"der",type:"spki"}).toString("base64url");
const installationId=createHash("sha256").update(Buffer.from(publicKey,"base64url")).digest("hex");
const credential=randomBytes(32).toString("base64url");
const config={instanceId:"npp-a",origin:"https://relay.example.com",credential};
function proof(endpoint:RelayEndpoint,extra:Record<string,unknown>={}){
  const b:Record<string,unknown>={instanceId:"npp-a",requestId:randomUUID(),issuedAt:new Date().toISOString(),
    userId:"customer-a",installationId,publicKey,expectedRevision:0,...extra};
  if(endpoint==="register"||endpoint==="challenge")b.token="fcm_"+"x".repeat(40);
  const message=JSON.stringify(["fbmn-relay-v1",endpoint,b.instanceId,b.requestId,b.issuedAt,installationId,b.userId,b.expectedRevision,b.token??null,
    ...(b.challengeId?[b.challengeId,b.challengeNonce]:[])]);
  return {...b,signature:sign("sha256",Buffer.from(message),key.privateKey).toString("base64url")};
}
test("Customer Relay requires independent protected target and per-NPP credential",()=>{
  assert.equal(readCustomerRelayConfig({NODE_ENV:"test"}),null);
  assert.throws(()=>readCustomerRelayConfig({NODE_ENV:"production"}));
  const env={NODE_ENV:"production",FBMN_INSTANCE_ID:"npp-a",FBMN_CUSTOMER_RELAY_ORIGIN:config.origin,FBMN_CUSTOMER_RELAY_TOKEN:credential};
  assert.deepEqual(readCustomerRelayConfig(env),config);
  assert.throws(()=>readCustomerRelayConfig({...env,FBMN_CONTROL_ORIGIN:config.origin}));
  assert.throws(()=>readCustomerRelayConfig({...env,FBMN_CONTROL_WRAP_KEY:credential}));
  assert.throws(()=>readCustomerRelayConfig({...env,FBMN_CUSTOMER_RELAY_ORIGIN:"http://localhost"}));
});
test("native P-256 proof is bound to endpoint, NPP, user, revision, token and nonce",()=>{
  for(const endpoint of ["status","challenge","register","revoke"] as const){
    const b=proof(endpoint);
    assert.equal(validateRelayProof(endpoint,b,"npp-a","customer-a").installationId,installationId);
    assert.throws(()=>validateRelayProof(endpoint,b,"npp-b","customer-a"));
    assert.throws(()=>validateRelayProof(endpoint,b,"npp-a","customer-b"));
    assert.throws(()=>validateRelayProof(endpoint,{...b,expectedRevision:1},"npp-a","customer-a"));
    assert.throws(()=>validateRelayProof(endpoint,{...b,credential:"forbidden"},"npp-a","customer-a"));
    assert.throws(()=>validateRelayProof(endpoint,b,"npp-a","customer-a",Date.now()+120000));
  }
  const b=proof("register",{challengeId:"challenge-a",challengeNonce:randomBytes(32).toString("base64url")});
  assert.doesNotThrow(()=>validateRelayProof("register",b,"npp-a","customer-a"));
  assert.throws(()=>validateRelayProof("register",{...b,challengeNonce:randomBytes(32).toString("base64url")},"npp-a","customer-a"));
  assert.throws(()=>validateRelayProof("revoke",proof("status"),"npp-a","customer-a"));
});
test("Relay transport sends only the scoped credential; provider errors cannot invalidate a Customer session",async()=>{
  const calls:{url:string;init:RequestInit}[]=[];
  const request:typeof fetch=async(input,init)=>{calls.push({url:String(input),init:init!});
    return new Response(JSON.stringify({bindingRevision:0,active:false}),{status:200});};
  const client=new CustomerRelay(config,request),b=proof("status");
  assert.deepEqual(await client.call("status",b),{bindingRevision:0,active:false});
  assert.equal(calls[0]!.url,config.origin+"/v1/relay/status");
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"),"Bearer "+credential);
  assert.equal(calls[0]!.init.redirect,"error");assert.equal(calls[0]!.init.cache,"no-store");
  const broken=new CustomerRelay(config,async()=>new Response(JSON.stringify({error:"unauthorized"}),{status:401}));
  await assert.rejects(broken.call("status",b),(e:unknown)=>!!e&&typeof e==="object"&&"status" in e&&e.status===503);
  const oversized=new CustomerRelay(config,async()=>new Response("x".repeat(17000)));
  await assert.rejects(oversized.call("status",b));
});
test("NPP outbox stores only an installation/revision reference and enqueues idempotently",async()=>{
  const sent:Record<string,unknown>[]=[];
  const client=new CustomerRelay(config,async(_url,init)=>{sent.push(JSON.parse(String(init?.body)));return new Response('{"state":"PENDING"}');});
  const token=relayReference(installationId,2);
  assert.deepEqual(decodeRelayReference(token),{installationId,revision:2});
  assert.equal(decodeRelayReference("relay/"+installationId+"/0"),null);
  const message={token,notificationId:"private-order-notification",recipientId:"customer-a",channel:"CUSTOMER"};
  assert.equal(await client.sender(message),"accepted");assert.equal(await client.sender(message),"accepted");
  assert.equal(sent[0]!.deliveryId,sent[1]!.deliveryId);assert.notEqual(sent[0]!.requestId,sent[1]!.requestId);
  assert.equal(sent[0]!.bindingRevision,2);assert.equal(sent[0]!.token,undefined);
  assert.ok(!JSON.stringify(sent).includes(message.notificationId));
  assert.equal(await client.sender({...message,channel:"ADMIN"}),"retry");
});
