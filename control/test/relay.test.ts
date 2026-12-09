import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {generateKeyPairSync,sign,createHash,randomUUID,randomBytes} from "node:crypto";
import {Relay} from "../src/relay";
import {Fault,newSecret,digest} from "../src/validation";

test("Relay: signed installation switch, replay, revocation, cross-NPP and outage isolation",async()=>{
  const {createClient}=await import("@libsql/client");
  const dir=mkdtempSync(join(tmpdir(),"fbmn-relay-")),db=createClient({url:"file:"+join(dir,"relay.db")});
  await db.executeMultiple(readFileSync("relay/schema.sql","utf8"));
  const a=newSecret(),b=newSecret(),wrap=randomBytes(32),scopes=[{instanceId:"npp-a",credentialHash:digest(a)},{instanceId:"npp-b",credentialHash:digest(b)}];
  const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"}),der=pair.publicKey.export({type:"spki",format:"der"});
  const installationId=createHash("sha256").update(der).digest("hex"),publicKey=der.toString("base64url"),token="test-token-abcdef-12345678901234567890";
  let now=Date.now(),offline=true;
  const sent:{instanceId:string;bindingRevision:number;token:string}[]=[];
  const sender=async(m:typeof sent[number])=>{if(offline)return "retry" as const;sent.push(m);return "accepted" as const;};
  let relay=new Relay(db,scopes,wrap,sender,()=>now);
  function proof(endpoint:string,id:string,revision:number,rawToken=token){
    const p={instanceId:id,requestId:randomUUID(),issuedAt:new Date(now).toISOString(),userId:"same-user-id",installationId,publicKey,expectedRevision:revision};
    const canonical=JSON.stringify(["fbmn-relay-v1",endpoint,id,p.requestId,p.issuedAt,installationId,p.userId,revision,endpoint==="register"?rawToken:null]);
    return {...p,...(endpoint==="register"?{token:rawToken}:{}),signature:sign("sha256",Buffer.from(canonical),pair.privateKey).toString("base64url")};
  }
  const enqueue=(id:string,revision:number,deliveryId=randomUUID())=>({instanceId:id,requestId:randomUUID(),issuedAt:new Date(now).toISOString(),userId:"same-user-id",installationId,bindingRevision:revision,deliveryId});
  try{
    const reg=proof("register","npp-a",0);
    await assert.rejects(relay.call("register",reg,b),(e:unknown)=>e instanceof Fault&&e.status===401);
    assert.deepEqual(await relay.call("register",reg,a),{bindingRevision:1,active:true});
    await assert.rejects(relay.call("register",reg,a));
    const row=(await db.execute("SELECT * FROM relay_registration")).rows[0]!;
    assert.ok(!JSON.stringify(row).includes(token));assert.notEqual(row.user_hash,"same-user-id");
    assert.deepEqual(await relay.call("status",proof("status","npp-a",0),a),{bindingRevision:1,active:true});
    await assert.rejects(relay.call("enqueue",enqueue("npp-b",1),b));
    const first=enqueue("npp-a",1);
    await relay.call("enqueue",first,a);await relay.drainOnce();assert.equal(sent.length,0);
    await assert.rejects(relay.call("register",{...proof("register","npp-a",1),instanceId:"npp-b"},b));
    assert.deepEqual(await relay.call("register",proof("register","npp-b",1),b),{bindingRevision:2,active:true});
    offline=false;now+=31000;await relay.drainOnce();assert.equal(sent.length,0);
    await assert.rejects(relay.call("enqueue",enqueue("npp-a",1),a));
    const second=enqueue("npp-b",2);await relay.call("enqueue",second,b);
    // Restart with the same durable registry and encryption key.
    relay=new Relay(db,scopes,wrap,sender,()=>now);
    await relay.drainOnce();assert.deepEqual(sent,[{instanceId:"npp-b",bindingRevision:2,token}]);
    assert.deepEqual(await relay.call("enqueue",{...second,requestId:randomUUID(),issuedAt:new Date(now).toISOString()},b),{state:"ACCEPTED"});
    await relay.call("revoke",proof("revoke","npp-b",2),b);
    await assert.rejects(relay.call("enqueue",enqueue("npp-b",2),b));
    assert.deepEqual(await relay.call("status",proof("status","npp-b",2),b),{bindingRevision:3,active:false});
    assert.equal((await db.execute("SELECT token_box FROM relay_registration")).rows[0]?.token_box,null);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
