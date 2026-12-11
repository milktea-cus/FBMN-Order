import assert from "node:assert/strict";
import {test} from "node:test";
import {handleRequest} from "./proxy.mjs";
const WEB_ORIGIN = "https://app.example.invalid";
const env = {FBMN_WEB_ORIGIN:WEB_ORIGIN,FBMN_API_ORIGIN:"https://api.example.invalid"};
const cookie = "__Host-tando-session";
const flags = "; Path=/; Secure; HttpOnly; SameSite=Strict";
const persistent = flags + "; Max-Age=34560000";
const customer = {id:"customer1",role:"CUSTOMER",email:"a@example.invalid"};
const header = (token) => ({"Set-Cookie":cookie+"="+token+flags});
function request(path, opts={}) {
  const method = opts.method ?? "GET";
  const headers = {"X-Tando-Client":"web", ...(method === "GET" ? {} : {"Origin":WEB_ORIGIN,"Content-Type":"application/json"}),
    ...(opts.headers ?? {})};
  return new Request(WEB_ORIGIN + path,{method,headers,
    ...(method === "GET" ? {} : {body:JSON.stringify(opts.body ?? {})})});
}
test("same-origin only; no admin, redirects, bearer, path escapes or cross-site mutations",async()=>{
  let calls=0;const upstream=()=>{calls++;throw Error("must not dispatch")};
  for (const r of [
    request("/api/v1/auth/login",{method:"POST",headers:{Origin:"https://evil.invalid"}}),
    request("/api/v1/auth/login",{method:"POST",headers:{"Sec-Fetch-Site":"same-site"}}),
    request("/api/v1/me",{headers:{Authorization:"Bearer fixture.signed"}}),
    request("/api/v1/me",{headers:{"X-Tando-Client":"android"}}),
    request("/api/v1/admin/session"),request("/api/v1/me/devices/revoke"),
    request("/api/v1/me?x=1"),request("/api/v1/catalog/%2fadmin"),
    new Request("https://preview.pages.dev/api/v1/me",{headers:{"X-Tando-Client":"web"}}),
    new Request(WEB_ORIGIN+"/api/v1/auth/login",{method:"POST",headers:{"X-Tando-Client":"web","Content-Type":"application/json"},body:"{}"})
  ]) assert.ok((await handleRequest(r,env,upstream)).status>=400);
  assert.equal(calls,0);
  const redirect=await handleRequest(request("/api/v1/auth/login",{method:"POST"}),env,async(_,init)=>{
    assert.equal(init.redirect,"manual");return new Response(null,{status:302,headers:{Location:"https://evil.invalid"}});
  });
  assert.equal(redirect.status,502);
});
test("login, account binding, renewal, error and logout do not expose credentials",async()=>{
  const calls=[];
  const provider=async(url,init)=>{
    calls.push({url,headers:init.headers,body:init.body});
    assert.ok(url.startsWith(env.FBMN_API_ORIGIN+"/api/v1/"));
    assert.equal(init.headers.get("origin"),WEB_ORIGIN);
    assert.equal(init.headers.get("authorization"),null);
    if(url.endsWith("/auth/login"))return Response.json({user:customer},{headers:header("first.signed")});
    if(url.endsWith("/auth/logout"))throw Error("provider outage");
    if(url.endsWith("/me"))return Response.json({user:customer},{headers:header("renewed.signed")});
    if(url.endsWith("/me/profile"))return Response.json({error:"invalid_field"},{status:400,headers:header("again.signed")});
    return Response.json({ok:true});
  };
  const logged=await handleRequest(request("/api/v1/auth/login",{method:"POST",body:{email:customer.email,password:"fixture"}}),env,provider);
  assert.equal(logged.status,200);
  const loginData=await logged.json();
  const generation=loginData.session.split(".")[2];
  const bound={"X-Tando-Account":customer.id,"X-Tando-Login-Id":generation};
  assert.deepEqual(loginData,{user:customer,session:"web.customer1."+generation});
  assert.match(generation,/^[0-9a-f-]{36}$/);
  assert.equal(logged.headers.get("x-tando-session"),null);
  const first=cookie+"=customer1:"+generation+":first.signed";
  assert.equal(logged.headers.get("set-cookie"),first+persistent);
  assert.match(logged.headers.get("cache-control"),/no-store/);
  const snapshot=await handleRequest(request("/api/v1/auth/session",{headers:{Cookie:first}}),env,()=>{throw Error("must not dispatch")});
  assert.deepEqual(await snapshot.json(),{session:loginData.session});
  const restored=await handleRequest(request("/api/v1/me",{headers:{Cookie:first,...bound}}),env,provider);
  assert.equal(restored.status,200);
  assert.deepEqual(await restored.json(),loginData);
  assert.equal(restored.headers.get("set-cookie"),cookie+"=customer1:"+generation+":renewed.signed"+persistent);
  assert.equal(calls.at(-1).headers.get("cookie"),cookie+"=first.signed");
  assert.equal(calls.at(-1).headers.get("x-tando-account"),"customer1");
  const retained=await handleRequest(request("/api/v1/me",{headers:{Cookie:first,...bound}}),env,async()=>Response.json({user:customer}));
  assert.equal(retained.status,200);
  assert.equal(retained.headers.get("set-cookie"),first+persistent);
  const before=calls.length;
  const blocked=await handleRequest(request("/api/v1/auth/login",{method:"POST",headers:{Cookie:first}}),env,provider);
  assert.equal(blocked.status,409);
  assert.deepEqual(await blocked.json(),{error:"browser_session_exists"});
  assert.equal(blocked.headers.get("set-cookie"),null);
  assert.equal(calls.length,before);
  // A replacement is possible only after the browser no longer has the old cookie.
  const replacement=await handleRequest(request("/api/v1/auth/login",{method:"POST"}),env,provider);
  const replacementData=await replacement.json();
  const nextCookie=replacement.headers.get("set-cookie").split(";")[0];
  assert.notEqual(replacementData.session,loginData.session);
  for(const headers of [{Cookie:first},{Cookie:first,...bound,"X-Tando-Account":"other"},{Cookie:nextCookie,...bound}]){
    const rejected=await handleRequest(request("/api/v1/me/profile",{headers}),env,provider);
    assert.equal(rejected.status,401);
  }
  const unbound=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers:{Cookie:first}}),env,provider);
  assert.equal(unbound.status,409);assert.equal(unbound.headers.get("set-cookie"),null);
  for (const headers of [{Cookie:first,...bound,"X-Tando-Account":"other"},{Cookie:nextCookie,...bound}]) {
    const stale=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers}),env,provider);
    assert.equal(stale.status,200);assert.equal(stale.headers.get("set-cookie"),null);
    assert.deepEqual(await stale.json(),{ok:true,outcome:"superseded",revocationConfirmed:false});
  }
  assert.equal(calls.length,before+1);
  const business=await handleRequest(request("/api/v1/me/profile",{method:"PATCH",headers:{Cookie:first,...bound}}),env,provider);
  assert.equal(business.status,400);
  assert.equal(business.headers.get("set-cookie"),cookie+"=customer1:"+generation+":again.signed"+persistent);
  const logout=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers:{Cookie:first,...bound}}),env,provider);
  assert.deepEqual(await logout.json(),{ok:true,outcome:"expired",revocationConfirmed:false});
  assert.equal(logout.headers.get("set-cookie"),cookie+"="+flags+"; Max-Age=0");
  const absent=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers:bound}),env,provider);
  assert.deepEqual(await absent.json(),{ok:true,outcome:"absent",revocationConfirmed:false});
  assert.equal(absent.headers.get("set-cookie"),cookie+"="+flags+"; Max-Age=0");
  const missing=await handleRequest(request("/api/v1/auth/session"),env,provider);
  assert.deepEqual(await missing.json(),{session:null});
});
test("only price-approval business denial renews a bound customer cookie on 403",async()=>{
  const generation="12345678-1234-4234-8234-123456789abc";
  const headers={Cookie:cookie+"=customer1:"+generation+":first.signed",
    "X-Tando-Account":"customer1","X-Tando-Login-Id":generation};
  for(const [status,error] of [[403,"price_approval_required"],[403,"wrong_role"],
    [403,"account_unavailable"],[403,"forbidden"],[401,"price_approval_required"]]){
    const denied=await handleRequest(request("/api/v1/me/cart",{headers}),env,async(_,init)=>{
      assert.equal(init.headers.get("cookie"),cookie+"=first.signed");
      return Response.json({error},{status,headers:header("rotated.signed")});
    });
    assert.equal(denied.status,status);
    assert.deepEqual(await denied.json(),{error});
    assert.equal(denied.headers.get("set-cookie"),status===403&&error==="price_approval_required"
      ?cookie+"=customer1:"+generation+":rotated.signed"+persistent:null);
    assert.equal(denied.headers.get("x-tando-session"),null);
  }
});
test("reject admin login and unexpected upstream credential channels; OTP routes remain public",async()=>{
  const denied=await handleRequest(request("/api/v1/auth/login",{method:"POST"}),env,async()=>Response.json({user:{...customer,role:"ADMIN"}},{headers:header("admin.signed")}));
  assert.equal(denied.status,403);assert.equal(denied.headers.get("set-cookie"),null);
  const leak=await handleRequest(request("/api/v1/auth/login",{method:"POST"}),env,async()=>Response.json({user:customer},{headers:{"X-Tando-Session":"fixture.signed"}}));
  assert.equal(leak.status,502);assert.equal(leak.headers.get("x-tando-session"),null);
  for(const action of ["signup","verify-email","resend-verification","forgot-password","reset-password"]){
    const result=await handleRequest(request("/api/v1/auth/"+action,{method:"POST"}),env,async(_,init)=>{
      assert.equal(init.headers.get("cookie"),null);return Response.json({ok:true});
    });
    assert.equal(result.status,200);assert.equal(result.headers.get("set-cookie"),null);
  }
});


test("Web Push generation comes from matched cookie; stale tabs cannot bind or revoke",async()=>{
  const gen="12345678-1234-4234-8234-123456789abc";
  const other="abcdefab-1234-4234-8234-123456789abc";
  const headers={"Cookie":cookie+"=customer1:"+gen+":fixture.signed",
    "X-Tando-Account":"customer1","X-Tando-Login-Id":gen};
  const endpoint="https://web.push.apple.com/"+"a".repeat(40);
  let calls=0;
  const upstream=async(url,init)=>{
    calls++;
    assert.equal(init.headers.get("x-tando-login-id"),gen);
    assert.equal(init.headers.get("x-tando-push-edge"),"a".repeat(64));
    assert.equal(init.headers.get("x-tando-account"),"customer1");
    assert.equal(init.headers.get("cookie"),cookie+"=fixture.signed");
    assert.ok(url.startsWith(env.FBMN_API_ORIGIN+"/api/v1/me/web-push/"));
    return Response.json({ok:true});
  };
  const pushEnv={...env,FBMN_WEB_PUSH_EDGE_KEY:"a".repeat(64)};
  assert.equal((await handleRequest(request("/api/v1/me/web-push/register",
    {method:"POST",body:{endpoint},headers}),env,upstream)).status,503);
  assert.equal((await handleRequest(request("/api/v1/me/web-push/register",
    {method:"POST",body:{endpoint},headers:{...headers,"X-Tando-Push-Edge":"b".repeat(64)}}),pushEnv,upstream)).status,200);
  for(const action of ["register","revoke"]){
    assert.equal((await handleRequest(request("/api/v1/me/web-push/"+action,
      {method:"POST",headers:{...headers,"X-Tando-Login-Id":other}}),pushEnv,upstream)).status,401);
  }
  assert.equal(calls,1);
});

test("matched logout revokes push even without local binding; failed revoke never blocks logout",async()=>{
  const gen="12345678-1234-4234-8234-123456789abc";
  const headers={"Cookie":cookie+"=customer1:"+gen+":fixture.signed",
    "X-Tando-Account":"customer1","X-Tando-Login-Id":gen};
  const pushEnv={...env,FBMN_WEB_PUSH_EDGE_KEY:"a".repeat(64)};
  for(const failRevoke of [false,true]){
    const seen=[];
    const r=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers}),pushEnv,async(url,init)=>{
      seen.push(url);
      if(url.endsWith("/web-push/revoke")){
        assert.equal(init.headers.get("x-tando-login-id"),gen);
        assert.equal(init.headers.get("x-tando-push-edge"),pushEnv.FBMN_WEB_PUSH_EDGE_KEY);
        if(failRevoke)throw Error("offline");
        return Response.json({ok:true},{headers:{"Set-Cookie":cookie+"=renewed.signed; Path=/; Secure; HttpOnly; SameSite=Strict"}});
      }
      assert.ok(url.endsWith("/auth/logout"));
      assert.equal(init.headers.get("x-tando-push-edge"),null);
      assert.equal(init.headers.get("cookie"),cookie+"="+(failRevoke?"fixture.signed":"renewed.signed"));
      return Response.json({ok:true});
    });
    assert.equal(r.status,200);
    assert.equal(seen.length,2);
    assert.match(r.headers.get("set-cookie"),/Max-Age=0/);
  }
});

test("release check uses only the configured issuer and sanitizes upstream proof",async()=>{
  const key="a".repeat(64),revision="b".repeat(40),path="/api/v1/release-check";
  const bindings={...env,FBMN_WEB_PUSH_EDGE_KEY:key};
  const bad=await handleRequest(request(path),env,()=>{throw Error("must not dispatch")});
  assert.equal(bad.status,503);
  for(const webPush of ["ready","paused"]){
    const result=await handleRequest(request(path,{headers:{Cookie:"fixture","X-Tando-Push-Edge":"wrong","X-Tando-Account":"fixture"}}),bindings,async(url,init)=>{
      assert.equal(url,env.FBMN_API_ORIGIN+path);assert.equal(init.method,"GET");
      assert.equal(init.headers.get("x-tando-push-edge"),key);
      assert.equal(init.headers.get("origin"),WEB_ORIGIN);
      assert.equal(init.headers.get("cookie"),null);assert.equal(init.headers.get("x-tando-account"),null);
      assert.equal(init.redirect,"manual");
      return Response.json({revision,webPush,unexpected:key},{headers:{"Set-Cookie":"fixture"}});
    });
    assert.equal(result.status,200);assert.deepEqual(await result.json(),{revision,webPush});
    assert.equal(result.headers.get("set-cookie"),null);assert.match(result.headers.get("cache-control"),/no-store/);
  }
  const mismatch=await handleRequest(request(path),bindings,async()=>Response.json({error:"forbidden"},{status:403}));
  assert.equal(mismatch.status,503);
  const invalid=await handleRequest(request(path),bindings,async()=>Response.json({revision:key,webPush:"ready"}));
  assert.equal(invalid.status,502);
  const denied=await handleRequest(request(path,{method:"POST"}),bindings,()=>{throw Error("must not dispatch")});
  assert.equal(denied.status,405);
});

test("manual redirect mode works without a Pages opt-in flag and never consumes redirect cookies",async()=>{
  const gen="12345678-1234-4234-8234-123456789abc";
  const headers={Cookie:cookie+"=customer1:"+gen+":original.signed","X-Tando-Account":"customer1","X-Tando-Login-Id":gen};
  const bindings={...env,FBMN_WEB_PUSH_EDGE_KEY:"a".repeat(64)};
  const seen=[];
  const provider=async(url,init)=>{
    seen.push({url,redirect:init.redirect,cookie:init.headers.get("cookie")});
    return new Response(null,{status:302,headers:{Location:"https://elsewhere.invalid","Set-Cookie":cookie+"=redirect.signed"+flags}});
  };
  const proof=await handleRequest(request("/api/v1/release-check"),bindings,provider);
  assert.equal(proof.status,503);
  const logout=await handleRequest(request("/api/v1/auth/logout",{method:"POST",headers}),bindings,provider);
  assert.deepEqual(await logout.json(),{ok:true,outcome:"expired",revocationConfirmed:false});
  assert.match(logout.headers.get("set-cookie"),/Max-Age=0/);
  assert.deepEqual(seen.map(call=>call.url),[
    env.FBMN_API_ORIGIN+"/api/v1/release-check",
    env.FBMN_API_ORIGIN+"/api/v1/me/web-push/revoke",
    env.FBMN_API_ORIGIN+"/api/v1/auth/logout"
  ]);
  assert.ok(seen.every(call=>call.redirect==="manual"));
  assert.equal(seen[2].cookie,cookie+"=original.signed");
});

test("unconfigured or inherited Pages and API origins never dispatch",async()=>{
  let calls=0;const upstream=()=>{calls++;throw Error("must not dispatch")};
  for(const config of [{...env,FBMN_API_ORIGIN:undefined,TANDO_API_ORIGIN:"https://api.example.invalid"},{...env,FBMN_WEB_ORIGIN:undefined},{...env,FBMN_WEB_ORIGIN:"https://tando-web-4kk.pages.dev"},{...env,FBMN_API_ORIGIN:"https://ik5uf7pptx22qo81b0vzfr2e.sin.prisma.build"}]){
    assert.equal((await handleRequest(request("/api/v1/auth/login",{method:"POST"}),config,upstream)).status,503);
  }
  assert.equal(calls,0);
});
