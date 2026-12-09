import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {createApi} from "../src/server";
import {createOtpWebhook,createOtpVerifier,otpWebhookPath} from "../src/auth-email-webhook";

const config={baseUrl:"https://ep-fixture-a.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"};
const imageOrigin="https://images.example.invalid";
const keyPair=generateKeyPairSync("ed25519");
const kid="fixture-a";
const jwk={...keyPair.publicKey.export({format:"jwk"}),kid,alg:"EdDSA",use:"sig"};
const now=Date.parse("2026-12-09T00:00:00Z");
function event(purpose="email-verification"){
  return {event_id:randomUUID(),event_type:"send.otp",timestamp:new Date(now).toISOString(),
    context:{endpoint_id:"ep-fixture-a",project_name:"Fixture"},user:{email:"user@example.invalid",name:"<script>unsafe</script>"},
    event_data:{otp_code:"123456",otp_type:purpose,expires_at:new Date(now+300000).toISOString(),delivery_preference:"email"}};
}
function signed(raw:string,id:string,stamp=String(now),selectedKid=kid){
  const head=Buffer.from(JSON.stringify({alg:"EdDSA",kid:selectedKid,typ:"JWT"})).toString("base64url");
  const input=head+"."+Buffer.from(stamp+"."+Buffer.from(raw).toString("base64url")).toString("base64url");
  return {"content-type":"application/json","neon-better-auth-signature":head+".."+sign(null,Buffer.from(input),keyPair.privateKey).toString("base64url"),
    "neon-better-auth-signature-kid":selectedKid,"neon-better-auth-timestamp":stamp,
    "neon-better-auth-event-type":"send.otp","neon-better-auth-event-id":id,"neon-better-auth-delivery-attempt":"1"};
}
test("Neon signed OTP -> branded Resend message; failures, retry identity and tenant boundary",async()=>{
  let jwksCalls=0,sendCalls=0,status=200;
  const accepted=new Map<string,string>();
  const attempts:{key:string;body:Record<string,unknown>}[]=[];
  const request:typeof fetch=async(url,init)=>{
    assert.equal(init?.redirect,"error");
    if(String(url)===config.baseUrl+"/.well-known/jwks.json"){
      jwksCalls++;
      return Response.json({keys:[jwk]});
    }
    assert.equal(String(url),"https://api.resend.com/emails");
    assert.equal(new Headers(init?.headers).get("Authorization"),"Bearer re_synthetic_fixture");
    const id=new Headers(init?.headers).get("Idempotency-Key")!;
    assert.match(id,/^fbmn-neon-otp\/[a-f0-9]{64}$/);
    const body=JSON.parse(String(init?.body));
    attempts.push({key:id,body});sendCalls++;
    if(status!==200)return Response.json({message:"do-not-leak-provider-detail"},{status});
    if(accepted.has(id))assert.equal(accepted.get(id),String(init?.body));
    else accepted.set(id,String(init?.body));
    return Response.json({id:"accepted-fixture"});
  };
  assert.equal(createOtpWebhook(config,undefined,imageOrigin,request),undefined);
  assert.equal(createOtpWebhook(config,"re_synthetic_fixture",undefined,request),undefined);
  assert.equal(createOtpWebhook(config,"re_synthetic_fixture","https://tando.example.invalid",request),undefined);
  assert.equal(createOtpWebhook(config,"malformed-optional-secret",imageOrigin,request),undefined);
  const webhook=createOtpWebhook(config,"re_synthetic_fixture",imageOrigin,request,()=>now)!;
  const server=createApi(async()=>{},webhook);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+(server.address() as {port:number}).port;
  const send=async(e:ReturnType<typeof event>,mutate?:Record<string,string>,body?:string,stamp?:string,selectedKid?:string)=>{
    const raw=JSON.stringify(e);
    return fetch(base+otpWebhookPath,{method:"POST",headers:{...signed(raw,e.event_id,stamp,selectedKid),...mutate},body:body??raw});
  };
  try{
    assert.equal((await fetch(base+otpWebhookPath)).status,405);
    assert.equal((await fetch(base+otpWebhookPath,{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,401);
    const a=event(),first=await send(a);
    assert.equal(first.status,200);assert.deepEqual(await first.json(),{ok:true});
    assert.equal(jwksCalls,1);assert.equal(sendCalls,1);
    const mail=attempts[0]!.body;
    assert.equal(mail.from,"Futurebook Miền Nam <otp@fbmn.vn>");
    assert.deepEqual(mail.to,["user@example.invalid"]);
    for(const value of ["123456",imageOrigin+"/branding/fbmn-transparent-logo.webp","info@futurebook.vn","090 154 77 45","1092A Lê Đức Anh","https://facebook.com/futurebook.miennam"])assert.ok(String(mail.html).includes(value));
    assert.ok(String(mail.text).includes("123456"));
    assert.ok(!String(mail.html).includes("<script>"));
    assert.equal((await send(a,{"neon-better-auth-delivery-attempt":"2"})).status,200);
    assert.equal(attempts[0]!.key,attempts[1]!.key);assert.equal(accepted.size,1);
    const reset=event("forget-password");status=503;
    const failed=await send(reset);assert.equal(failed.status,503);assert.deepEqual(await failed.json(),{error:"auth_email_unavailable"});
    status=200;assert.equal((await send(reset,{"neon-better-auth-delivery-attempt":"2"})).status,200);
    assert.equal(attempts[2]!.key,attempts[3]!.key);assert.match(String(attempts[3]!.body.subject),/đặt lại mật khẩu/);
    assert.equal(accepted.size,2);
    const before=sendCalls;
    assert.equal((await send(a,undefined,JSON.stringify({...a,user:{email:"other@example.invalid"}}))).status,401);
    assert.equal((await send(a,undefined,undefined,String(now-300001))).status,401);
    assert.equal((await send(a,undefined,undefined,String(now+30001))).status,401);
    assert.equal((await send(a,{"neon-better-auth-event-id":randomUUID()})).status,400);
    assert.equal((await send(a,undefined,undefined,String(now),"unknown")).status,401);
    const other=event();other.context.endpoint_id="ep-fixture-b";assert.equal((await send(other)).status,400);
    const sms=event();sms.event_data.delivery_preference="sms";assert.equal((await send(sms)).status,400);
    const expiry=event();expiry.event_data.expires_at=new Date(now-1).toISOString();assert.equal((await send(expiry)).status,400);
    const injection=event();injection.user.email="user@example.invalid,another@example.invalid";assert.equal((await send(injection)).status,400);
    const malformed=event();malformed.event_data.otp_code="<html>";assert.equal((await send(malformed)).status,400);
    assert.equal(sendCalls,before);assert.equal(jwksCalls,1);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("cold JWKS outage permits immediate bounded retries and coalesces concurrent requests",async()=>{
  let calls=0,clock=now,healthy=false;
  const verifyOtp=createOtpVerifier(config.baseUrl,async(url,opts)=>{
    assert.equal(String(url),config.baseUrl+"/.well-known/jwks.json");
    assert.equal(opts?.redirect,"error");calls++;
    return healthy?Response.json({keys:[jwk]}):new Response(null,{status:503});
  },()=>clock);
  const a=event(),raw=JSON.stringify(a),bytes=Buffer.from(raw),headers=signed(raw,a.event_id);
  const denied=(e:unknown)=>e instanceof Error&&"status" in e&&e.status===503;
  const first=await Promise.allSettled(Array.from({length:6},()=>verifyOtp(bytes,headers)));
  assert.ok(first.every(r=>r.status==="rejected"&&denied(r.reason)));assert.equal(calls,1);
  healthy=true;
  assert.equal((await verifyOtp(bytes,headers)).id,a.event_id);assert.equal(calls,2);
  const unknown=signed(raw,a.event_id,String(clock),"unknown");
  await assert.rejects(()=>verifyOtp(bytes,unknown),{status:401});assert.equal(calls,2);
  const cold=createOtpVerifier(config.baseUrl,async()=>{
    calls++;return new Response(null,{status:503});
  },()=>clock);
  for(let i=0;i<7;i++)await assert.rejects(()=>cold(bytes,headers),{status:503});
  assert.equal(calls,5); // at most three attempts in the failed window
  clock+=10001;
  await assert.rejects(()=>cold(bytes,signed(raw,a.event_id,String(clock))),{status:503});
  assert.equal(calls,6);
});
