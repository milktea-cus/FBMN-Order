import type { IncomingMessage, ServerResponse } from "node:http";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
export type Identity = { subject: string; email: string; name: string; sessionCreatedAt?: Date; renewedToken?: string };
export type NeonConfig = { baseUrl: string; origin: string };
export function readNeonConfig(env: NodeJS.ProcessEnv): NeonConfig | undefined {
  const base = env.NEON_AUTH_BASE_URL?.trim();
  const currentOrigin = env.FBMN_AUTH_ORIGIN?.trim();
  const legacyOrigin = env.TANDO_AUTH_ORIGIN?.trim();
  if(currentOrigin && legacyOrigin && currentOrigin!==legacyOrigin)throw Error("Conflicting auth origins");
  const origin = currentOrigin ?? (env.NODE_ENV==="production"?undefined:legacyOrigin);
  if (env.NODE_ENV === "production" &&
      (!base || !origin || base !== env.FBMN_EXPECTED_NEON_AUTH_URL ||
       origin !== env.FBMN_EXPECTED_AUTH_ORIGIN ||
       /tando|tan-do|ik5uf7pptx22qo81b0vzfr2e/i.test(base + " " + origin))) {
    throw new Error("Production requires the exact verified instance auth target");
  }
  if (!base && !origin) return undefined;
  if (!base || !origin) throw new Error("Both auth URL and app origin are required");
  const url = new URL(base);
  const site = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      url.port || !/^[a-z0-9-]+\.neonauth\.[a-z0-9.-]+\.neon\.(tech|build)$/.test(url.hostname) ||
      !/^\/[a-zA-Z0-9_-]+\/auth\/?$/.test(url.pathname)) throw new Error("Invalid Neon Auth URL");
  if (site.protocol !== "https:" || site.username || site.password || site.origin !== origin) {
    throw new Error("Invalid FBMN auth origin");
  }
  return {baseUrl: url.href.replace(/\/$/, ""), origin: site.origin};
}
const NEON_COOKIE = "__Secure-neon-auth.session_token";
const APP_COOKIE = "__Host-tando-session";
function validToken(value: string): boolean {
  return value.length > 0 && value.length <= 2048 && /^[A-Za-z0-9._~%+=/-]+$/.test(value);
}
function getCookie(header: string | undefined, name: string): string | undefined {
  const matches = (header ?? "").split(";").map(x => x.trim()).filter(x => x.startsWith(name + "="));
  if (matches.length > 1) throw new ApiError(400, "invalid_session");
  return matches[0]?.slice(name.length + 1);
}
export function native(req: IncomingMessage) {
  return req.headers.origin === undefined && req.headers["sec-fetch-site"] === undefined &&
    req.headers["x-tando-client"] === "android";
}
export function sessionToken(req: IncomingMessage): string | undefined {
  const cookie = getCookie(req.headers.cookie, APP_COOKIE);
  const auth = req.headers.authorization;
  if (auth !== undefined && (cookie !== undefined || !native(req))) throw new ApiError(400, "invalid_session");
  if (auth !== undefined && !auth.startsWith("Bearer ")) throw new ApiError(401, "unauthorized");
  const token = auth === undefined ? cookie : auth.slice(7);
  if (token !== undefined && !validToken(token)) throw new ApiError(401, "unauthorized");
  return token;
}
export function checkOrigin(req: IncomingMessage, origin: string) {
  const supplied = req.headers.origin;
  if (req.headers["x-tando-client"] === "web" && supplied !== origin)
    throw new ApiError(403, "origin_required");
  if ((supplied !== undefined && supplied !== origin) || req.headers["sec-fetch-site"] === "cross-site") {
    throw new ApiError(403, "origin_not_allowed");
  }
  if (req.method !== "GET" && supplied !== origin &&
      (!native(req) || req.headers.cookie !== undefined)) throw new ApiError(403, "origin_required");
}
export function setClientSession(req: IncomingMessage, res: ServerResponse, token: string) {
  if (native(req)) res.setHeader("X-Tando-Session", token);
  else res.setHeader("Set-Cookie", APP_COOKIE + "=" + token + "; Path=/; Secure; HttpOnly; SameSite=Strict");
}
export function clearClientSession(res: ServerResponse) {
  res.setHeader("Set-Cookie", APP_COOKIE + "=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0");
}
// Only stage a renewal after live identity, local account and route role checks.
const renewals = new WeakMap<ServerResponse, {req: IncomingMessage; token: string}>();
export function stageSessionRenewal(req: IncomingMessage, res: ServerResponse, token: string) {
  renewals.set(res, {req, token});
}
export function applySessionRenewal(res: ServerResponse, status: number, errorCode?: unknown) {
  const renewal = renewals.get(res);
  renewals.delete(res);
  // Keep the already validated session on explicit business-only denials.
  // Native Customer push requires the future relay, not a different identity.
  // Authentication/role/origin rejections still must not expose a credential.
  if (renewal && status !== 401 && (status !== 403 || errorCode === "price_approval_required" ||
      (errorCode === "customer_push_relay_required" && native(renewal.req))))
    setClientSession(renewal.req, res, renewal.token);
}
function renewedCookie(response: Response): string | undefined {
  const cookies = response.headers.getSetCookie().filter(x => x.startsWith(NEON_COOKIE + "="));
  if (!cookies.length) return undefined;
  const cookie = cookies[0]!;
  const value = cookie.split(";")[0]?.slice(NEON_COOKIE.length + 1);
  if (cookies.length !== 1 || !value || !validToken(value) ||
      /;\s*Max-Age\s*=\s*(?:0|-[0-9]+)\s*(?:;|$)/i.test(cookie)) {
    throw new ApiError(503, "auth_unavailable");
  }
  const expiry = /;\s*Expires\s*=\s*([^;]+)/i.exec(cookie)?.[1];
  if (expiry && (!Number.isFinite(Date.parse(expiry)) || Date.parse(expiry) <= Date.now()))
    throw new ApiError(503, "auth_unavailable");
  return value;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}
export type NeonAction = "/sign-up/email" | "/sign-in/email" | "/email-otp/send-verification-otp" |
  "/email-otp/verify-email" | "/email-otp/request-password-reset" | "/email-otp/reset-password" | "/sign-out";

export class NeonAuth {
  constructor(readonly config: NeonConfig, private readonly transport: typeof fetch = fetch) {}
  private async call(path: NeonAction | "/get-session?disableCookieCache=true", body?: Record<string, unknown>, token?: string) {
    const headers: Record<string, string> = {Origin: this.config.origin, Accept: "application/json"};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token !== undefined) {
      if (!validToken(token)) throw new ApiError(401, "unauthorized");
      headers.Cookie = NEON_COOKIE + "=" + token;
    }
    try {
      const response = await this.transport(this.config.baseUrl + path, {
        method: body === undefined ? "GET" : "POST", headers,
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      });
      if (response.status === 429) throw new ApiError(429, "try_later");
      if (response.status >= 500 || response.status === 404) throw new ApiError(503, "auth_unavailable");
      const data: unknown = await response.json();
      return {response, data: record(data), empty: data === null};
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "auth_unavailable");
    }
  }
  async identity(token: string): Promise<Identity> {
    const {response, data, empty} = await this.call("/get-session?disableCookieCache=true", undefined, token);
    if (response.status === 401 || (response.ok && (empty || (data?.user === null && data.session === null))))
      throw new ApiError(401, "unauthorized");
    if (response.status === 403 && data?.code === "EMAIL_NOT_VERIFIED")
      throw new ApiError(403, "email_not_verified");
    if (!response.ok) throw new ApiError(503, "auth_unavailable");
    const user = record(data?.user);
    const session = record(data?.session);
    if (!user || !session || typeof user.id !== "string" || !user.id || user.id.length > 200 ||
        session.userId !== user.id || typeof session.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(session.expiresAt)) ||
        typeof user.email !== "string" || !user.email.trim() || user.email.length > 254 ||
        typeof user.emailVerified !== "boolean") {
      throw new ApiError(503, "auth_unavailable");
    }
    if (Date.parse(session.expiresAt) <= Date.now()) throw new ApiError(401, "unauthorized");
    if (user.emailVerified !== true) throw new ApiError(403, "email_not_verified");
    const email = user.email.trim().toLowerCase();
    const name = typeof user.name === "string" && user.name.trim() ? user.name.trim().slice(0, 120) : email;
    const refreshed = renewedCookie(response);
    const created=typeof session.createdAt==="string"?Date.parse(session.createdAt):NaN;
    const sessionCreatedAt=Number.isFinite(created)&&created<=Date.now()?new Date(created):undefined;
    return {subject: user.id, email, name, ...(sessionCreatedAt?{sessionCreatedAt}:{}), ...(refreshed && refreshed !== token ? {renewedToken: refreshed} : {})};
  }
  async action(path: NeonAction, body: Record<string, unknown>, token?: string): Promise<string | undefined> {
    const {response, data} = await this.call(path, body, token);
    if (!response.ok) {
      if (path === "/sign-in/email" && data?.code === "EMAIL_NOT_VERIFIED") throw new ApiError(403, "email_not_verified");
      if ((path === "/email-otp/request-password-reset" || path === "/email-otp/send-verification-otp") &&
          (data?.code === "USER_NOT_FOUND" || data?.code === "EMAIL_ALREADY_VERIFIED")) return undefined;
      if (path === "/sign-up/email" && (data?.code === "USER_ALREADY_EXISTS" ||
          data?.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL")) return undefined;
      throw new ApiError(path === "/sign-in/email" ? 401 : 400, "auth_rejected");
    }
    if (path !== "/sign-in/email") return undefined;
    const signed = renewedCookie(response);
    if (!signed) throw new ApiError(503, "auth_unavailable");
    return signed;
  }
}
