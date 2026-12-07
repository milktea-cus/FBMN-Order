import { createServer, type ServerResponse, type IncomingMessage } from "node:http";
import { ApiError, applySessionRenewal } from "./neon-auth";
import { trustedPushEdge } from "./web-push";
type ReleaseIdentity = {revision:string; origin:string; edgeKey?:string; webPushReady:boolean};
type Routes = (req: IncomingMessage, res: ServerResponse, respond: typeof send) => Promise<boolean>;

function send(res: ServerResponse, status: number, body: Record<string, unknown>) {
  applySessionRenewal(res, status, body.error);
  res.writeHead(status, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"});
  res.end(JSON.stringify(body));
}

async function ready(check: () => Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("readiness timeout")), 3000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createApi(check: () => Promise<void>, routes?: Routes, release?: ReleaseIdentity) {
  return createServer(async (req, res) => {
    const route = req.url?.split("?")[0];
    // Read-only deployment proof, separate from customer authentication.
    // Never return the issuer credential, public key, account or provider data.
    if (route === "/api/v1/release-check") {
      if (!release || req.url !== route) {send(res,404,{error:"not_found"});return;}
      if (req.method !== "GET") {send(res,405,{error:"method_not_allowed"});return;}
      if (req.headers.origin !== release.origin || req.headers["x-tando-client"] !== "web" ||
          req.headers.cookie || req.headers.authorization ||
          !trustedPushEdge(release.edgeKey,req.headers["x-tando-push-edge"])) {
        send(res,403,{error:"forbidden"});return;
      }
      send(res,200,{revision:release.revision,webPush:release.webPushReady?"ready":"paused"});
      return;
    }
    if (route !== "/healthz" && route !== "/readyz") {
      try {
        if (routes && await routes(req, res, send)) return;
        send(res, 404, {error: "not_found"});
      } catch (error) {
        if (res.headersSent) { res.destroy(); return; }
        res.removeHeader("X-Tando-Session");
        res.removeHeader("Set-Cookie");
        if (error instanceof ApiError) send(res, error.status, {error: error.code});
        else send(res, 503, {error: "service_unavailable"});
      }
      return;
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      send(res, 405, {error: "method_not_allowed"});
      return;
    }
    if (route === "/healthz") {
      if (release) res.setHeader("X-Tando-Revision", release.revision);
      send(res, 200, {status: "ok", service: "tando-api"});
      return;
    }
    const ok = await ready(check);
    send(res, ok ? 200 : 503, {status: ok ? "ready" : "not_ready"});
  });
}
