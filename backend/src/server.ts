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

// One settlement handler per underlying operation, not per HTTP request.
// Timeout removes the listener and its timer; a stalled flight cannot retain
// arbitrarily many expired Promise.race callbacks.
export function flightObserver<T>(success:(value:T)=>boolean,maxWaiters:number){
  type Listener=(ok:boolean)=>void;
  type State={result?:boolean;listeners:Set<Listener>};
  const flights=new WeakMap<Promise<T>,State>();
  return (flight:Promise<T>,timeoutMs:number):Promise<boolean>=>{
    let state=flights.get(flight);
    if(!state){
      const fresh:State={listeners:new Set()};
      flights.set(flight,fresh);state=fresh;
      function settle(ok:boolean){
        fresh.result=ok;
        for(const notify of fresh.listeners)notify(ok);
        fresh.listeners.clear();
      }
      void flight.then(value=>settle(success(value)),()=>settle(false));
    }
    const tracked=state;
    if(tracked.result!==undefined)return Promise.resolve(tracked.result);
    if(tracked.listeners.size>=maxWaiters)return Promise.resolve(false);
    return new Promise<boolean>(resolve=>{
      const timer=setTimeout(()=>finish(false),timeoutMs);
      function finish(ok:boolean){
        clearTimeout(timer);tracked.listeners.delete(finish);resolve(ok);
      }
      tracked.listeners.add(finish);
    });
  };
}

// A read that outlives the HTTP deadline must not prevent a fresh check.
// Permit at most two unresolved read-only flights; never retry mutations.
// If both hang, report unavailable until one settles rather than piling up.
export function readinessFlight(check:()=>Promise<void>,wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms)),now=Date.now){
  let active:{promise:Promise<void>;started:number}|undefined;
  const pending=new Set<Promise<void>>();
  return ()=>{
    if(active&&(now()-active.started<3000||pending.size>=2))return active.promise;
    const promise=Promise.resolve().then(check).catch(async()=>{await wait(150);await check();})
      .finally(()=>{pending.delete(promise);if(active?.promise===promise)active=undefined;});
    pending.add(promise);active={promise,started:now()};
    return promise;
  };
}
export function createApi(check: () => Promise<void>, routes?: Routes, release?: ReleaseIdentity,maintenance?:()=>Promise<boolean>) {
  const checkOnce=readinessFlight(check);
  const observeReadiness=flightObserver<void>(()=>true,32);
  const observeMaintenance=flightObserver<boolean>(value=>value===true,2);
  let maintenanceWaiters=0;
  return createServer(async (req, res) => {
    const route = req.url?.split("?")[0];
    // Public input-free wake signal, not a command or identity API.
    // Actual Connector operations are independently authenticated.
    // Recovery/commissioning never receive this callback.
    if(route==="/maintenance/tick"&&maintenance){
      if(req.url!==route){send(res,404,{error:"not_found"});return;}
      if(req.method!=="POST"){res.setHeader("Allow","POST");send(res,405,{error:"method_not_allowed"});return;}
      if(req.headers.authorization||req.headers.cookie||req.headers["transfer-encoding"]||
        (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0")){
        send(res,400,{error:"invalid_request"});return;
      }
      if(maintenanceWaiters>=2){send(res,429,{status:"retry"});return;}
      maintenanceWaiters++;
      try{
        let ok=false;
        try{ok=await observeMaintenance(maintenance(),42000);}catch{}
        send(res,ok?200:503,{status:ok?"synced":"retry"});
      }finally{maintenanceWaiters--;}
      return;
    }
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
    const ok = await observeReadiness(checkOnce(),3000);
    send(res, ok ? 200 : 503, {status: ok ? "ready" : "not_ready"});
  });
}
