// Same-origin Customer BFF; each instance must explicitly configure its site.
const COOKIE = "__Host-tando-session";
const FLAGS = "; Path=/; Secure; HttpOnly; SameSite=Strict";
const EXPIRED = COOKIE + "=" + FLAGS + "; Max-Age=0";
// Browser storage retention only; Neon and the backend still authorize every
// request and enforce provider expiry/revocation. Do not store tokens in JS.
const PERSISTENT = FLAGS + "; Max-Age=34560000";
const idPattern = /^[A-Za-z0-9_-]{1,100}$/;
const generationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokenPattern = /^[A-Za-z0-9._~%+=/-]{1,2048}$/;
const authPaths = new Set(["signup","login","verify-email","resend-verification",
  "forgot-password","reset-password","logout"]);
const methods = new Set(["GET","POST","PATCH","PUT","DELETE"]);
const MAX_REQUEST = 256 * 1024;
// Pages compatibility dates before 2026-12-22 do not support redirect:error
// without an opt-in flag. Manual mode never follows an upstream redirect;
// reject every 3xx before consuming cookies or data.
const isRedirect = status => status >= 300 && status < 400;

function respond(status, data, cookie) {
  const headers = new Headers({"Content-Type":"application/json; charset=utf-8",
    "Cache-Control":"no-store, private", "X-Content-Type-Options":"nosniff"});
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(JSON.stringify(data), {status, headers});
}
const fail = (status, error) => respond(status, {error});
function httpsOrigin(value) {
  if (typeof value !== "string" || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.origin !== value || !u.hostname.includes(".") || /^\d/.test(u.hostname.split(".").at(-1)) || /tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}
function session(header) {
  const values = (header ?? "").split(";").map(v => v.trim()).filter(v => v.startsWith(COOKIE + "="));
  if (values.length !== 1) return null;
  const wrapped = values[0].slice(COOKIE.length + 1);
  const [id, generation, token, ...extra] = wrapped.split(":");
  return extra.length === 0 && typeof token === "string" && idPattern.test(id) &&
    generationPattern.test(generation) && tokenPattern.test(token) ? {id, generation, token} : null;
}
function handle(s) { return "web." + s.id + "." + s.generation; }
function issueCookie(id, generation, token) { return COOKIE + "=" + id + ":" + generation + ":" + token + PERSISTENT; }
function upstreamCookie(headers) {
  const value = headers.get("set-cookie");
  if (value === null) return null;
  // The backend issues exactly one documented session cookie, with no Domain.
  if (!value.startsWith(COOKIE + "=") || !value.endsWith(FLAGS)) throw Error("invalid cookie");
  const token = value.slice(COOKIE.length + 1, -FLAGS.length);
  if (!tokenPattern.test(token)) throw Error("invalid cookie");
  return token;
}
async function readLimited(body, limit) {
  if (!body) return "";
  const reader = body.getReader();
  let size = 0, text = "";
  const decoder = new TextDecoder("utf-8", {fatal:true});
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new RangeError("limit");
      text += decoder.decode(value, {stream:true});
    }
    return text + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
}
function publicCustomer(data) {
  const user = data?.user;
  if (!user || typeof user.id !== "string" || !idPattern.test(user.id) ||
      typeof user.email !== "string" || !user.email || user.email.length > 254 ||
      user.role !== "CUSTOMER") return null;
  const approval = user.canViewPrice, revision = user.priceAccessRevision;
  if ((approval !== undefined || revision !== undefined) &&
      (typeof approval !== "boolean" || !Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647)) return null;
  return {id:user.id,email:user.email,role:"CUSTOMER",
    ...(approval !== undefined ? {canViewPrice:approval,priceAccessRevision:revision} : {})};
}
function isRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

export async function handleRequest(request, env, fetcher = fetch, site = httpsOrigin(env.FBMN_WEB_ORIGIN)) {
  if (!site) return fail(503,"not_configured");
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const h = request.headers;
  if (url.origin !== site || (h.has("origin") && h.get("origin") !== site) ||
      (h.has("sec-fetch-site") && h.get("sec-fetch-site") !== "same-origin") ||
      (method !== "GET" && h.get("origin") !== site) ||
      h.get("x-tando-client") !== "web" || h.has("authorization"))
    return fail(403, "origin_not_allowed");
  if (url.search || !/^\/api\/v1\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path))
    return fail(404, "not_found");
  const auth = path.startsWith("/api/v1/auth/") ? path.slice("/api/v1/auth/".length) : "";
  const isSession = auth === "session";
  const isAuth = authPaths.has(auth) || isSession;
  const isCustomer = path === "/api/v1/me" || path.startsWith("/api/v1/me/") || path.startsWith("/api/v1/catalog/");
  const isWebPush = ["/api/v1/me/web-push/config","/api/v1/me/web-push/register","/api/v1/me/web-push/revoke"].includes(path);
  const isReleaseCheck=path==="/api/v1/release-check";
  if ((!isAuth && !isCustomer && !isReleaseCheck) || path.startsWith("/api/v1/me/devices/"))
    return fail(404,"not_found");
  if (!methods.has(method) || (isSession || isReleaseCheck ? method !== "GET" : isAuth && method !== "POST"))
    return fail(405,"method_not_allowed");
  const api = httpsOrigin(env.FBMN_API_ORIGIN);
  // The same verified production Pages origin is the Neon/backend issuer.
  // No separate auth-origin binding that can drift or retain an old host.
  const authOrigin=site;
  if (!api || api === site) return fail(503,"not_configured");
  const pushEdge=typeof env.FBMN_WEB_PUSH_EDGE_KEY==="string"&&/^[a-f0-9]{64}$/.test(env.FBMN_WEB_PUSH_EDGE_KEY)?env.FBMN_WEB_PUSH_EDGE_KEY:null;
  if(isReleaseCheck){
    if(!pushEdge)return fail(503,"not_configured");
    try{
      // Only the server-side issuer is sent. Ignore all client session/issuer
      // headers, and return only the bounded deployment contract, not upstream data.
      const upstream=await fetcher(api+path,{method:"GET",headers:new Headers({
        Accept:"application/json",Origin:authOrigin,"X-Tando-Client":"web","X-Tando-Push-Edge":pushEdge
      }),redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(5000)});
      if(upstream.status!==200){await upstream.body?.cancel();return fail(503,"release_check_failed");}
      const data=JSON.parse(await readLimited(upstream.body,4096));
      if(!isRecord(data)||typeof data.revision!=="string"||!/^[a-f0-9]{40}$/.test(data.revision)||
          (data.webPush!=="ready"&&data.webPush!=="paused"))return fail(502,"invalid_response");
      return respond(200,{revision:data.revision,webPush:data.webPush});
    }catch{return fail(503,"release_check_failed");}
  }
  const current = session(h.get("cookie"));
  const expected = h.get("x-tando-account"), generation = h.get("x-tando-login-id");
  if ((expected === null) !== (generation === null) ||
      (expected !== null && (!idPattern.test(expected) || !generationPattern.test(generation))))
    return fail(400,"invalid_session");
  const matches = current && expected === current.id && generation === current.generation;
  if (isCustomer && !matches) return fail(401,"unauthorized");
  if(isWebPush&&!pushEdge)return fail(503,"not_configured");
  if (isAuth && auth !== "logout" && expected !== null) return fail(400,"invalid_session");
  // Snapshot the noncredential sign-in identity even when Compute/Neon is down.
  // A later bound request cannot act on a replacement cookie, including the same account.
  if (isSession) return respond(200,{session:current ? handle(current) : null},current ? undefined : EXPIRED);

  let body;
  if (method !== "GET") {
    if ((method !== "DELETE" || request.body) &&
        h.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return fail(415,"json_required");
    if (request.body) {
      try {
        body = await readLimited(request.body, MAX_REQUEST);
        if (!isRecord(JSON.parse(body))) return fail(400,"invalid_json");
      } catch (error) { return fail(error instanceof RangeError ? 413 : 400,
        error instanceof RangeError ? "body_too_large" : "invalid_json"); }
    }
    if (isAuth && !body) return fail(400,"invalid_json");
    if (auth === "logout" && Object.keys(JSON.parse(body)).length !== 0)
      return fail(400,"unknown_field");
  }
  // Never acknowledge an unbound logout: the caller must snapshot a sign-in first.
  if (auth === "logout" && expected === null) return fail(409,"session_check");
  // Never overwrite an existing sign-in and lose its revocation credential.
  // The user must end that browser session first. Web Locks serialize the
  // check with the cookie update for normal browser requests.
  if (auth === "login" && current) return fail(409,"browser_session_exists");
  if (auth === "logout" && !matches)
    return respond(200,{ok:true,outcome:current ? "superseded" : "absent",revocationConfirmed:false},
      current ? undefined : EXPIRED);
  // Only forward explicitly selected headers, never browser Authorization,
  // arbitrary Cookie headers, redirects or an attacker-selected destination.
  // Incoming Origin has been checked before using the configured backend origin.
  const headers = new Headers({"Accept":"application/json","Origin":authOrigin,"X-Tando-Client":"web"});
  if (h.get("x-tando-price-view") === "1") headers.set("X-Tando-Price-View","1");
  if (body !== undefined) headers.set("Content-Type","application/json");
  if ((isCustomer || auth === "logout") && current) {
    headers.set("Cookie",COOKIE + "=" + current.token);
    headers.set("X-Tando-Account",current.id);
    if(isWebPush){
      headers.set("X-Tando-Login-Id",current.generation);
      headers.set("X-Tando-Push-Edge",pushEdge);
    }
  }
  try {
    if(auth==="logout"&&current&&matches&&pushEdge){
      // Always try the exact matched generation, even if browser storage or
      // the subscription disappeared. Do not delay logout indefinitely.
      const revokeHeaders=new Headers(headers);
      revokeHeaders.set("X-Tando-Login-Id",current.generation);
      revokeHeaders.set("X-Tando-Push-Edge",pushEdge);
      revokeHeaders.set("Content-Type","application/json");
      try{
        const revoked=await fetcher(api+"/api/v1/me/web-push/revoke",{method:"POST",headers:revokeHeaders,body:"{}",redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(5000)});
        // A successful authenticated revoke may renew the Neon cookie. Use
        // only its backend-issued credential for the following sign-out.
        try{
          if(revoked.status>=200&&revoked.status<600&&!isRedirect(revoked.status)&&revoked.status!==401&&revoked.status!==403){
            const renewed=upstreamCookie(revoked.headers);
            if(renewed)headers.set("Cookie",COOKIE+"="+renewed);
          }
        }finally{await revoked.body?.cancel().catch(()=>{});}
      }catch{} // The existing sign-out must still proceed; lease bounds orphan alerts.
    }
    // Backend login work is capped at 35s, with up to 10s denial cleanup.
    // Allow transport margin; keep ordinary endpoint deadlines unchanged.
    const upstream = await fetcher(api + path,{method,headers,body,redirect:"manual",
      cache:"no-store",signal:AbortSignal.timeout(auth === "login" ? 50000 : 18000)});
    if (auth === "logout") {
      // Browser logout succeeds locally even when Neon revocation failed.
      await upstream.body?.cancel().catch(() => {});
      return respond(200,{ok:true,outcome:"expired",revocationConfirmed:upstream.ok},EXPIRED);
    }
    if (upstream.status < 200 || upstream.status >= 600 || isRedirect(upstream.status) ||
        !upstream.headers.get("content-type")?.toLowerCase().startsWith("application/json") ||
        upstream.headers.has("x-tando-session")) {
      await upstream.body?.cancel().catch(() => {});
      return fail(502,"invalid_response");
    }
    const data = JSON.parse(await readLimited(upstream.body,
      path === "/api/v1/me/home" ? 768 * 1024 : 256 * 1024));
    if (!isRecord(data)) return fail(502,"invalid_response");
    let cookie, result = data;
    const renewed = upstreamCookie(upstream.headers);
    if (upstream.ok && auth === "login") {
      const user = publicCustomer(data);
      if (!user) return fail(403,"wrong_role");
      if (!renewed) return fail(502,"invalid_response");
      const generation = crypto.randomUUID();
      cookie = issueCookie(user.id, generation, renewed);
      result = {user,session:handle({id:user.id,generation})};
    } else if (upstream.ok && path === "/api/v1/me") {
      const user = publicCustomer(data);
      if (!user || user.id !== current?.id) return fail(401,"unauthorized");
      result = {user,session:handle(current)};
      // Reissue only after the exact account was verified live. This also
      // upgrades existing session-only cookies even if Neon didn't rotate.
      cookie = issueCookie(current.id, current.generation, renewed ?? current.token);
    }
    if (isCustomer && current && renewed && upstream.status !== 401 &&
        (upstream.status !== 403 || data.error === "price_approval_required"))
      cookie = issueCookie(current.id, current.generation, renewed);
    if (isAuth && !upstream.ok) result = {error:typeof data.error === "string" ? data.error : "auth_rejected"};
    else if (isAuth && auth !== "login") result = {ok:true};
    return respond(upstream.status,result,cookie);
  } catch {
    if (auth === "logout") return respond(200,{ok:true,outcome:"expired",revocationConfirmed:false},EXPIRED);
    return fail(503,"unavailable");
  }
}
