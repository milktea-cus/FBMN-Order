import {Registry} from "./registry";
import {Connector} from "./connector";
import {AdminAuth} from "./admin-auth";
import {server,limitedJson,Limiter} from "./http";
import {Fault,object,exact,instanceId,integer,string,secret,digest,matches,denied,missing,invalid,checkedOrigin,publicLogo} from "./validation";
export function controlService(registry:Registry,connector:Connector,admin:AdminAuth,resolverSecret:string){
  const hash=digest(secret(resolverSecret));
  const loginLimit=new Limiter();
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method!=="POST")throw missing();
    if(path.startsWith("/v1/connector/")){
      if(!bearer)throw denied();return connector.call(path.slice("/v1/connector/".length),body,bearer);
    }
    if(path==="/internal/v1/resolve"){
      if(!bearer||!matches(bearer,hash))throw denied();return registry.resolve(body);
    }
    if(!path.startsWith("/admin/v1/"))throw missing();
    if(path==="/admin/v1/sign-in"){
      if(bearer!==undefined)throw denied();
      loginLimit.check(req.socket.remoteAddress??"unknown",60);
      return admin.signIn(body);
    }
    if(path==="/admin/v1/sign-out"){exact(object(body),[]);return admin.signOut(bearer);}
    const read=path==="/admin/v1/list"||path==="/admin/v1/detail";
    const actor=await admin.verify(bearer,!read);
    const b=object(body);
    if(path==="/admin/v1/list"){
      exact(b,Object.hasOwn(b,"filter")?["query","offset","filter"]:["query","offset"]);
      return registry.list(b.query===""?"":string(b.query,80),integer(b.offset,0),Object.hasOwn(b,"filter")?string(b.filter,16):"ALL");
    }
    if(path==="/admin/v1/detail"){exact(b,["instanceId"]);return registry.detail(instanceId(b.instanceId));}
    if(path==="/admin/v1/create")return registry.create(b,actor);
    if(path==="/admin/v1/pair"){exact(b,["instanceId"]);return registry.pairing(instanceId(b.instanceId),actor);}
    if(path==="/admin/v1/attest-initial-owner"){
      exact(b,["instanceId","ownerId","email","active","verificationRef"]);
      return registry.attestInitialOwner(instanceId(b.instanceId),{ownerId:b.ownerId,email:b.email,active:b.active,verificationRef:b.verificationRef},actor);
    }
    if(path==="/admin/v1/command"){exact(b,["instanceId","command"]);return registry.enqueue(instanceId(b.instanceId),b.command,actor);}
    if(path==="/admin/v1/route"){exact(b,["instanceId","action","expectedRevision","expectedCode","expectedState"]);return registry.route(instanceId(b.instanceId),{action:b.action,expectedRevision:b.expectedRevision,expectedCode:b.expectedCode,expectedState:b.expectedState},actor);}
    throw missing();
  });
}
export function resolverService(controlOrigin:string,resolverSecret:string,transport:typeof fetch=fetch){
  checkedOrigin(controlOrigin);secret(resolverSecret);
  return server(async(req,path,body,bearer)=>{
    if(req.method==="GET"&&path==="/health")return {ok:true};
    if(req.method!=="POST"||path!=="/api/v1/resolve"||bearer!==undefined)throw missing();
    const b=object(body);exact(b,["code","protocolVersion"]);
    if(b.protocolVersion!==1||typeof b.code!=="string"||!/^[A-Z0-9][A-Z0-9_-]{2,47}$/.test(b.code))throw invalid();
    let response:Response;
    try{response=await transport(controlOrigin+"/internal/v1/resolve",{
      method:"POST",headers:{Authorization:"Bearer "+resolverSecret,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify(b),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000)});}
    catch{throw new Fault(503,"resolver_unavailable");}
    if(response.status===404){await response.body?.cancel();throw missing();}
    if(!response.ok){await response.body?.cancel();throw new Fault(503,"resolver_unavailable");}
    const data=object(await limitedJson(response));exact(data,["route"]);
    const r=object(data.route);
    const fields=["status","instanceId","code","name","apiOrigin","authOrigin","authIssuer","imageOrigin","revision","expiresAt","protocolVersion","apiVersion"];
    exact(r,Object.hasOwn(r,"logoKey")?[...fields,"logoKey"]:fields);
    if(r.status!=="active"||r.code!==b.code||r.protocolVersion!==1||r.apiVersion!==1)throw new Fault(503,"resolver_unavailable");
    instanceId(r.instanceId);integer(r.revision);string(r.name,80);checkedOrigin(r.apiOrigin);checkedOrigin(r.authOrigin);checkedOrigin(r.imageOrigin);
    const issuer=string(r.authIssuer,300),expires=Date.parse(string(r.expiresAt,40));
    if(!/^https:\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9_-]+)*$/.test(issuer)||new URL(issuer).origin!==r.authOrigin||
      !Number.isFinite(expires)||expires<=Date.now()||expires>Date.now()+86400000)throw new Fault(503,"resolver_unavailable");
    if(Object.hasOwn(r,"logoKey")&&publicLogo(r.logoKey)===null)throw invalid();
    return {route:r};
  },60);
}
