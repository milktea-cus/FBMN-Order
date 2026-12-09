import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createDb } from "../src/db";
import { readConfig } from "../src/config";
import { createApi } from "../src/server";
import { createAuthRoutes } from "../src/auth-routes";
import { NeonAuth, readNeonConfig } from "../src/neon-auth";

const config = {baseUrl: "https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth", origin: "https://app.example.invalid"};
test("Neon configuration is HTTPS, explicit and fail closed", () => {
  assert.equal(readNeonConfig({}), undefined);
  assert.deepEqual(readNeonConfig({NEON_AUTH_BASE_URL: config.baseUrl, TANDO_AUTH_ORIGIN: config.origin}), config);
  const prod = {NODE_ENV:"production", NEON_AUTH_BASE_URL:config.baseUrl, FBMN_AUTH_ORIGIN:config.origin,
    FBMN_EXPECTED_NEON_AUTH_URL:config.baseUrl, FBMN_EXPECTED_AUTH_ORIGIN:config.origin};
  assert.deepEqual(readNeonConfig(prod), config);
  assert.throws(()=>readNeonConfig({...prod,FBMN_AUTH_ORIGIN:undefined,TANDO_AUTH_ORIGIN:config.origin}));
  assert.throws(()=>readNeonConfig({...prod,TANDO_AUTH_ORIGIN:"https://other.example.invalid"}));
  assert.throws(() => readNeonConfig({...prod,FBMN_EXPECTED_AUTH_ORIGIN:"https://other.example.com"}));
  assert.throws(() => readNeonConfig({NEON_AUTH_BASE_URL: config.baseUrl}));
  assert.throws(() => readNeonConfig({NEON_AUTH_BASE_URL: "https://evil.invalid/neondb/auth", TANDO_AUTH_ORIGIN: config.origin}));
});
test("auth endpoints verify live identity, reject role injection and isolate profiles and addresses", async () => {
  const runtime = readConfig(process.env);
  assert.ok(runtime.url.startsWith("file:"));
  const db = createDb(runtime);
  const subject = (key: string) => "lot03-auth-" + key;
  const revoked: string[] = [];
  const rejectedRenewals: string[] = [];
  let loginCalls = 0, providerChecks = 0, transientChecks = 0;
  const provider = new NeonAuth(config, async (url, init) => {
    const path = new URL(String(url)).pathname;
    const h = new Headers(init?.headers);
    assert.equal(h.get("origin"), config.origin);
    if (path.endsWith("/sign-in/email")) {
      loginCalls++;
      const body = JSON.parse(String(init?.body));
      if (body.password !== "test-password") return Response.json({code: "INVALID_PASSWORD"}, {status: 401});
      return Response.json({}, {headers: {"Set-Cookie": "__Secure-neon-auth.session_token=" +
        (body.email === "admin@lot03.example.invalid" ? "admin.signed" : "a.signed") + "; Secure; HttpOnly"}});
    }
    if (path.endsWith("/sign-out")) {
      const token = h.get("cookie");
      if (token === "__Secure-neon-auth.session_token=expired.signed") return Response.json({code: "INVALID_SESSION"}, {status: 401});
      if (token === "__Secure-neon-auth.session_token=unavailable.signed") return Response.json({}, {status: 503});
      if (token === "__Secure-neon-auth.session_token=rotated.signed") {
        rejectedRenewals.push(token);
        return Response.json({ok: true});
      }
      if (token === "__Secure-neon-auth.session_token=admin.signed") {
        return Response.json({ok:true});
      }
      assert.equal(token, "__Secure-neon-auth.session_token=a.signed");
      revoked.push(token);
      return Response.json({ok: true});
    }
    if (path.endsWith("/get-session")) {
      providerChecks++;
      if (transientChecks > 0) {
        transientChecks--;
        return Response.json({}, {status: 503});
      }
      const key = h.get("cookie")?.split("=")[1]?.split(".")[0];
      if (key === "provider-forbidden") return Response.json({code:"ORIGIN_NOT_ALLOWED"}, {status:403});
      if (key === "malformed") return Response.json({unexpected:true});
      if (!key || !["a","b","admin","unverified","expired","disabled","collision","renew","rotated"].includes(key)) return Response.json(null);
      return Response.json({
        user: {id: subject(key === "rotated" ? "renew" : key), email: (key === "collision" ? "admin" : key === "rotated" ? "renew" : key) + "@lot03.example.invalid",
          name: key, emailVerified: key !== "unverified", role: "ADMIN"},
        session: {userId: subject(key === "rotated" ? "renew" : key), expiresAt: new Date(Date.now() + (key === "expired" ? -1000 : 60000)).toISOString()},
      }, key === "renew" ? {headers:{"Set-Cookie":"__Secure-neon-auth.session_token=rotated.signed; Secure; HttpOnly; Max-Age=3600"}} : undefined);
    }
    return Response.json({ok: true});
  });
  const server = createApi(async () => {}, createAuthRoutes(db, provider));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/api/v1";
  async function request(path: string, key?: string, method = "GET", body?: object, extra?: Record<string, string>) {
    return fetch(base + path, {method, headers: {"X-Tando-Client": "android",
      ...(key ? {Authorization: "Bearer " + key + ".signed"} : {}),
      ...(body ? {"Content-Type": "application/json"} : {}), ...extra},
      ...(body ? {body: JSON.stringify(body)} : {})});
  }
  try {
    await createFixtureOwner(db,{data: {authSubject: subject("admin"), email: "admin@lot03.example.invalid", role: "ADMIN"}});
    await db.user.create({data: {authSubject: subject("disabled"), email: "disabled@lot03.example.invalid", active: false}});
    assert.equal((await request("/me")).status, 401);
    assert.equal((await request("/me", "fake")).status, 401);
    assert.equal((await request("/me", "expired")).status, 401);
    assert.equal((await request("/me", "provider-forbidden")).status, 503);
    assert.equal((await request("/me", "malformed")).status, 503);
    const traces: string[] = [];
    const originalLog = console.info;
    console.info = (value: string) => { traces.push(value); };
    let refreshed: Response;
    try {
      refreshed = await request("/me", "renew");
    } finally {
      console.info = originalLog;
    }
    assert.equal(refreshed.status, 200);
    assert.equal(traces.length, 1);
    const trace = JSON.parse(traces[0]!);
    assert.equal(trace.route, "customer_session");
    assert.equal(trace.status, 200);
    assert.deepEqual(trace.stages.map((s: {stage:string;ok:boolean}) => [s.stage,s.ok]),
      [["provider_session",true],["local_account",true],["local_account",true]]);
    assert.equal(refreshed.headers.get("x-tando-session"), "rotated.signed");
    const rotated = await request("/me", "rotated");
    assert.equal(rotated.status, 200);
    assert.deepEqual(await rotated.json(), await refreshed.json());
    assert.equal(rotated.headers.get("x-tando-session"), null);
    // Pending price access is a business denial after live identity checks.
    const pendingCart = await request("/me/cart", "renew");
    assert.equal(pendingCart.status,403);
    assert.deepEqual(await pendingCart.json(),{error:"price_approval_required"});
    assert.equal(pendingCart.headers.get("x-tando-session"),"rotated.signed");
    const renewUser = await db.user.findUniqueOrThrow({where:{authSubject:subject("renew")}});
    const installationId="12345678-1234-4234-8234-123456789abc";
    const relay=await request("/me/devices/register","renew","POST",{installationId,token:"synthetic-customer-token"});
    assert.equal(relay.status,403);
    assert.deepEqual(await relay.json(),{error:"customer_push_relay_required"});
    assert.equal(relay.headers.get("x-tando-session"),"rotated.signed");
    assert.equal(await db.deviceToken.findUnique({where:{id:installationId}}),null);
    const pendingWeb = await request("/me/cart",undefined,"GET",undefined,{
      Origin:config.origin,"X-Tando-Client":"web",
      Cookie:"__Host-tando-session=renew.signed","X-Tando-Account":renewUser.id});
    assert.equal(pendingWeb.status,403);
    assert.deepEqual(await pendingWeb.json(),{error:"price_approval_required"});
    assert.match(pendingWeb.headers.get("set-cookie")??"",/^__Host-tando-session=rotated\.signed; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    assert.equal(pendingWeb.headers.get("x-tando-session"),null);
    const wrongApp = await request("/admin/session", "renew");
    assert.equal(wrongApp.status, 403);
    assert.equal(wrongApp.headers.get("x-tando-session"), null);
    assert.deepEqual(await wrongApp.json(), {error:"wrong_role"});
    const businessError = await request("/me/profile", "renew", "PATCH", {bad:true});
    assert.equal(businessError.status, 400);
    assert.equal(businessError.headers.get("x-tando-session"), "rotated.signed");
    // The customer is promoted after login, just as Neon renews the session.
    // The customer endpoint must deny access, suppress the header, and clean
    // up the rotated provider credential rather than losing track of it.
    await db.user.update({where:{authSubject:subject("renew")},data:{role:"ADMIN"}});
    const promoted = await request("/me", "renew");
    assert.equal(promoted.status, 403);
    assert.deepEqual(await promoted.json(), {error:"account_unavailable"});
    assert.equal(promoted.headers.get("x-tando-session"), null);
    assert.equal(promoted.headers.get("set-cookie"), null);
    assert.deepEqual(rejectedRenewals, [
      "__Secure-neon-auth.session_token=rotated.signed",
      "__Secure-neon-auth.session_token=rotated.signed",
    ]);
    assert.equal((await request("/me", "admin")).status, 403);
    await db.user.update({where:{authSubject:subject("renew")},data:{role:"CUSTOMER"}});
    assert.equal((await request("/me", "unverified")).status, 403);
    assert.equal((await request("/me", "disabled")).status, 403);
    assert.equal((await request("/me", "collision")).status, 409);
    assert.equal((await request("/auth/signup", undefined, "POST", {email: "a@example.invalid", password: "test-password", name: "A", role: "ADMIN"})).status, 400);
    transientChecks = 1;
    const previousLogins = loginCalls, previousChecks = providerChecks;
    const login = await request("/auth/login", undefined, "POST", {email: "a@lot03.example.invalid", password: "test-password"});
    assert.equal(login.status, 200);
    assert.equal(loginCalls - previousLogins, 1);
    assert.equal(providerChecks - previousChecks, 2);
    assert.equal(login.headers.get("x-tando-session"), "a.signed");
    assert.equal((await login.json()).user.role, "CUSTOMER");
    const web = await request("/auth/login", undefined, "POST", {email: "a@lot03.example.invalid", password: "test-password"}, {Origin: config.origin});
    assert.equal(web.status, 200);
    assert.equal(web.headers.get("x-tando-session"), null);
    assert.match(web.headers.get("set-cookie") ?? "", /^__Host-tando-session=a\.signed; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    const webUser = (await web.json()).user;
    const browserHeaders = {Origin:config.origin,"X-Tando-Client":"web",Cookie:"__Host-tando-session=a.signed","X-Tando-Account":webUser.id};
    const webMe = await request("/me",undefined,"GET",undefined,browserHeaders);
    assert.equal(webMe.status,200);
    assert.deepEqual((await webMe.json()).user,webUser);
    const wrongBrowser = await request("/me/profile",undefined,"GET",undefined,{...browserHeaders,"X-Tando-Account":"other"});
    assert.equal(wrongBrowser.status,401);
    assert.equal(wrongBrowser.headers.get("set-cookie"),null);
    assert.equal((await request("/me",undefined,"GET",undefined,{...browserHeaders,Origin:"https://evil.invalid"})).status,403);
    const browserAdmin = await request("/auth/login",undefined,"POST",{email:"admin@lot03.example.invalid",password:"test-password"},
      {Origin:config.origin,"X-Tando-Client":"web"});
    assert.equal(browserAdmin.status,403);
    assert.equal(browserAdmin.headers.get("set-cookie"),null);
    assert.equal(browserAdmin.headers.get("x-tando-session"),null);
    assert.equal((await request("/admin/session",undefined,"GET",undefined,{Origin:config.origin,Cookie:"__Host-tando-session=admin.signed"})).status,403);
    const nativeAdmin = await request("/auth/admin-login",undefined,"POST",{email:"admin@lot03.example.invalid",password:"test-password"});
    assert.equal(nativeAdmin.status,200);
    assert.equal(nativeAdmin.headers.get("x-tando-session"),"admin.signed");
    assert.equal((await nativeAdmin.json()).user.role,"ADMIN");
    assert.equal((await request("/auth/login", undefined, "POST", {email: "a@lot03.example.invalid", password: "test-password"}, {Origin: "https://evil.invalid"})).status, 403);
    assert.equal((await request("/admin/session", "a")).status, 403);
    assert.equal((await request("/admin/session", "admin")).status, 200);
    assert.equal((await request("/me/profile", "admin")).status, 403);
    assert.equal((await request("/me/profile", "a", "PATCH", {name:"Customer A", role:"ADMIN"})).status, 400);
    assert.equal((await request("/me/profile", "a", "PATCH", {name:"Customer A"})).status, 200);
    const created = await request("/me/addresses", "a", "POST", {label: "Home", recipient: "A", phone: "000", address: "Synthetic"});
    assert.equal(created.status, 201);
    const id = (await created.json()).address.id;
    assert.equal((await request("/me/invoice","a","PUT",{legalName:"Synthetic company",taxCode:"000",billingAddress:"Synthetic",invoiceEmail:"a@example.invalid"})).status,200);
    assert.equal((await (await request("/me/invoice","a")).json()).invoice.taxCode,"000");
    assert.equal((await (await request("/me/invoice","b")).json()).invoice,null);
    assert.equal((await request("/me/invoice","admin")).status,403);
    assert.equal((await request("/me/addresses/"+id,"a","PUT",{label:"Home",recipient:"A",phone:"000",address:"Synthetic",latitude:9,longitude:105})).status,200);
    assert.equal((await (await request("/me/address-locations","a")).json()).locations[0].latitude,9);
    assert.deepEqual((await (await request("/me/address-locations","b")).json()).locations,[]);
    assert.equal((await request("/me/addresses/"+id,"b","PUT",{label:"Home",recipient:"A",phone:"000",address:"Synthetic",latitude:9,longitude:105})).status,404);
    assert.equal((await request("/me/addresses/"+id,"a","PUT",{label:"Home",recipient:"A",phone:"000",address:"Synthetic",latitude:91,longitude:105})).status,400);
    assert.equal((await request("/me/addresses/"+id,"a","PUT",{label:"Home",recipient:"A",phone:"000",address:"Changed by old app"})).status,200);
    assert.deepEqual((await (await request("/me/address-locations","a")).json()).locations,[]);
    const second=await request("/me/addresses","a","POST",{label:"Shop",recipient:"A",phone:"000",address:"Synthetic 2",latitude:10,longitude:106});
    assert.equal(second.status,201);
    const secondId=(await second.json()).address.id;
    assert.equal((await (await request("/me/addresses","a")).json()).addresses.length,2);
    assert.equal((await request("/me/addresses/"+secondId,"a","DELETE")).status,200);
    const listB = await request("/me/addresses", "b");
    assert.equal(listB.status, 200);
    assert.deepEqual((await listB.json()).addresses, []);
    assert.equal((await request("/me/addresses/" + id, "b", "DELETE")).status, 404);
    assert.equal((await request("/me/addresses/" + id, "b", "PUT", {label:"x",recipient:"x",phone:"x",address:"x"})).status, 404);
    const listA = await request("/me/addresses", "a");
    assert.equal((await listA.json()).addresses[0].id, id);
    assert.equal((await request("/me/addresses/" + id, "a", "DELETE")).status, 200);
    assert.equal((await request("/auth/verify-email", undefined, "POST", {email: "a@example.invalid", otp: "wrong"})).status, 400);
    assert.equal((await request("/auth/verify-email", undefined, "POST", {email: "a@example.invalid", otp: "123456"})).status, 200);
    assert.equal((await request("/auth/logout", "a", "POST", {})).status, 200);
    for (const [token, status] of [["a.signed", 200], ["expired.signed", 400], ["unavailable.signed", 503], ["invalid token", 401]] as const) {
      const logout = await request("/auth/logout", undefined, "POST", {}, {
        Origin: config.origin, Cookie: "__Host-tando-session=" + token,
      });
      assert.equal(logout.status, status);
      assert.match(logout.headers.get("set-cookie") ?? "", /^__Host-tando-session=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0$/);
      assert.equal(logout.headers.get("x-tando-session"), null);
    }
    assert.equal(revoked.length, 2);
    const crossSiteLogout = await request("/auth/logout", undefined, "POST", {}, {
      Origin: "https://evil.invalid", Cookie: "__Host-tando-session=a.signed",
    });
    assert.equal(crossSiteLogout.status, 403);
    assert.equal(crossSiteLogout.headers.get("set-cookie"), null);
  } finally {
    await new Promise<void>((resolve,reject) => server.close(err=>err?reject(err):resolve()));
    await db.customerAddress.deleteMany({where:{customer:{user:{authSubject:{startsWith:"lot03-auth-"}}}}});
    await db.customer.deleteMany({where:{user:{authSubject:{startsWith:"lot03-auth-"}}}});
    await db.adminGrant.deleteMany({where:{user:{authSubject:{startsWith:"lot03-auth-"}}}});
    await db.user.deleteMany({where:{authSubject:{startsWith:"lot03-auth-"}}});
    await db.$disconnect();
  }
});
