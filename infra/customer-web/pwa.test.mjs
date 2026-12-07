import assert from "node:assert/strict";
import {test} from "node:test";
import {createServer} from "node:http";
import {once} from "node:events";
import {spawn,spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cp, mkdtemp, readFile, writeFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve, extname} from "node:path";
import {fileURLToPath} from "node:url";

const here=fileURLToPath(new URL(".",import.meta.url));
const mobile=resolve(here,"../../apps/mobile");
const raw=join(mobile,"build/web"), packaged=join(mobile,"build/pwa");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(probe, message, limit=300) {
  let last;
  for(let i=0;i<limit;i++) {
    try { if(await probe())return; } catch(e){last=e;}
    await sleep(100);
  }
  throw Error(message+(last?": "+last.message:""));
}
const types={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",
  ".css":"text/css",".wasm":"application/wasm",".webmanifest":"application/manifest+json",
  ".png":"image/png",".json":"application/json",".webp":"image/webp",
  ".otf":"font/otf",".ttf":"font/ttf"};
function hash(bytes){return createHash("sha256").update(bytes).digest("hex");}
function manifestFromWorker(worker){
  return JSON.parse(worker.match(/const ASSETS = new Map\((.+)\);/)[1]);
}
async function connect(url){
  const socket=new WebSocket(url);
  await new Promise((r,j)=>{socket.addEventListener("open",r,{once:true});socket.addEventListener("error",j,{once:true});});
  let id=0;const pending=new Map();
  socket.addEventListener("message",e=>{
    const msg=JSON.parse(e.data),p=pending.get(msg.id);if(!p)return;
    pending.delete(msg.id);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result);
  });
  socket.addEventListener("close",()=>{for(const p of pending.values())p.reject(Error("Chrome closed"));pending.clear();});
  return {socket,send(method,params={}){
    const n=++id;
    return new Promise((resolve,reject)=>{pending.set(n,{resolve,reject});socket.send(JSON.stringify({id:n,method,params}));});
  }};
}

test("Customer PWA artifact and real Chrome: install, exact static cache, safe waiting update", {timeout:180000}, async()=>{
  const dir=await mkdtemp(join(tmpdir(),"tando-pwa-"));
  let server,chrome,cdp;
  try{
    const worker=await readFile(join(packaged,"tando-sw.js"),"utf8");
    const entries=manifestFromWorker(worker),paths=entries.map(([p])=>p);
    const version=worker.match(/const VERSION = "([a-f0-9]{64})"/)[1];
    const prefix="/_tando/"+version+"/";
    assert.ok(paths.includes("/"));
    assert.ok(paths.every(p=>p==="/"||p.startsWith(prefix)));
    assert.ok(paths.includes(prefix+"tando_auth.js")&&paths.includes(prefix+"tando_offline.js"));
    assert.ok(paths.includes(prefix+"tando_capabilities.js"));
    assert.ok(entries.length<=512&&entries.reduce((n,[,a])=>n+a.size,0)<=96*1024*1024);
    for(const [path,entry] of entries){
      const bytes=await readFile(join(packaged,path==="/"?"index.html":path.slice(1)));
      assert.equal(bytes.length,entry.size);assert.equal(hash(bytes),entry.sha256);
    }
    const manifest=JSON.parse(await readFile(join(packaged,prefix.slice(1),"manifest.webmanifest"),"utf8"));
    assert.equal(manifest.id,"/");assert.equal(manifest.start_url,"/");assert.equal(manifest.scope,"/");
    assert.equal(manifest.display,"standalone");
    for(const [icon,size] of [["icon-192.png",192],["icon-512.png",512],["maskable-512.png",512],["apple-touch.png",180]]){
      const bytes=await readFile(join(packaged,prefix.slice(1),"icons",icon));
      assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);
    }
    // Create a second real package with a new shell fingerprint. The old
    // version's assets disappear from the network, like a Pages cutover.
    const nextRaw=join(dir,"raw"),next=join(dir,"next");
    await cp(raw,nextRaw,{recursive:true});
    await writeFile(join(nextRaw,"index.html"),(await readFile(join(raw,"index.html"),"utf8"))+"\n<!-- update fixture -->\n");
    const pack=spawnSync("python3",[join(here,"package_pwa.py"),"--source",nextRaw,"--output",next,
      "--logo",join(mobile,"assets/branding/customer.webp")],{encoding:"utf8"});
    assert.equal(pack.status,0,pack.stderr);
    const nextVersion=(await readFile(join(next,"tando-sw.js"),"utf8")).match(/const VERSION = "([a-f0-9]{64})"/)[1];
    assert.notEqual(nextVersion,version);
    let root=packaged,offline=false,blockEntrypoint=false;
    const requests=[];
    server=createServer(async(req,res)=>{
      const u=new URL(req.url,"http://localhost");
      requests.push({path:u.pathname,method:req.method});
      if(offline || (blockEntrypoint && u.pathname===prefix+"main.dart.js")){
        res.writeHead(503,{"Cache-Control":"no-store"});return res.end("offline fixture");
      }
      if(u.pathname.startsWith("/api/")){
        res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
        return res.end(JSON.stringify(u.pathname==="/api/v1/auth/session"?{session:null}:{fixture:requests.length}));
      }
      try{
        const path=u.pathname==="/"?"index.html":u.pathname.slice(1);
        if(!/^[A-Za-z0-9_./-]+$/.test(path)||path.split("/").includes(".."))throw Error("path");
        const bytes=await readFile(join(root,path));
        res.writeHead(200,{"Content-Type":types[extname(path)]||"application/octet-stream","Cache-Control":"no-store"});
        res.end(bytes);
      }catch{res.writeHead(404);res.end();}
    });
    server.listen(0,"127.0.0.1");await once(server,"listening");
    const origin="http://127.0.0.1:"+server.address().port;
    const profile=join(dir,"profile");
    chrome=spawn(process.env.CHROME_EXECUTABLE||"google-chrome",[
      "--headless=new","--no-sandbox","--disable-dev-shm-usage","--use-angle=swiftshader",
      "--enable-unsafe-swiftshader","--disable-background-networking","--no-first-run",
      "--remote-debugging-port=0","--remote-allow-origins=*","--user-data-dir="+profile,"about:blank"
    ],{stdio:"ignore"});
    let launchError;
    chrome.on("error",e=>{launchError=e;});
    let port,target;
    await until(async()=>{if(launchError)throw launchError;port=(await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0];return port;},"Chrome startup");
    await until(async()=>{target=(await (await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(t=>t.type==="page");return target;},"Chrome target");
    cdp=await connect(target.webSocketDebuggerUrl);
    const evaluate=async expression=>{
      const reply=await cdp.send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
      assert.equal(reply.exceptionDetails,undefined,JSON.stringify(reply.exceptionDetails));return reply.result.value;
    };
    // A failed entrypoint download must expose the error rather than hang on
    // the splash. Use a fresh profile before any worker can cache the script.
    blockEntrypoint=true;
    await cdp.send("Page.navigate",{url:origin});
    await until(()=>evaluate('document.getElementById("tando-load-error")?.hidden === false'),
      "entrypoint download failure did not show the splash error");
    assert.notEqual(await evaluate('document.documentElement.dataset.tandoReady'),"true");
    blockEntrypoint=false;
    await cdp.send("Page.reload");
    await until(()=>evaluate('document.documentElement.dataset.tandoReady === "true"'),"real Flutter app did not boot");
    assert.equal(await evaluate('document.getElementById("tando-splash").hidden'),true);
    assert.equal(await evaluate('document.getElementById("tando-load-error").hidden'),true);
    assert.equal(await evaluate('!!document.querySelector("#tando-flutter flutter-view")'),true);
    await until(()=>requests.some(r=>r.path==="/api/v1/auth/session"),"browser auth did not reach network");
    await until(()=>evaluate('navigator.serviceWorker.getRegistration().then(r=>r?.active?.state==="activated")'),"worker did not install");
    await cdp.send("Page.reload");
    await until(()=>evaluate('document.documentElement.dataset.tandoReady==="true" && !!navigator.serviceWorker.controller'),"controlled Flutter boot");
    assert.equal(await evaluate('document.querySelector("meta[name=tando-asset-base]").content'),prefix);
    await cdp.send("Browser.grantPermissions",{origin,permissions:["geolocation"]});
    await cdp.send("Emulation.setGeolocationOverride",{latitude:17.5,longitude:106.6,accuracy:15});
    assert.equal(await evaluate('tandoWebCapability("location")'),true);
    const gps=JSON.parse(await evaluate('tandoWebLocation()'));
    assert.equal(gps.latitude,17.5);assert.equal(gps.longitude,106.6);
    // Real browser canvas and File; the platform share sheet is an isolated
    // stub (headless Chrome cannot display the OS chooser).
    const share=await evaluate(`(async()=>{
      let received=null;
      Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>true});
      Object.defineProperty(navigator,"share",{configurable:true,value:async data=>{received=data;}});
      const status=await tandoWebShare("TÂN ĐÔ — ĐƠN HÀNG\\nTỔNG CỘNG: 10.000 đ",true);
      const file=received?.files?.[0];
      return {status,type:file?.type,bytes:file?.size};
    })()`);
    assert.equal(share.status,"shared");assert.equal(share.type,"image/png");assert.ok(share.bytes>100);
    const cached=await evaluate('caches.open("tando-customer-static-v1-'+version+'").then(async c=>(await c.keys()).map(k=>new URL(k.url).pathname).sort())');
    assert.deepEqual(cached,[...paths].sort());
    const first=await evaluate('fetch("/api/v1/me",{cache:"no-store"}).then(r=>r.json())');
    const second=await evaluate('fetch("/api/v1/me",{cache:"no-store"}).then(r=>r.json())');
    assert.notEqual(first.fixture,second.fixture);
    assert.equal(await evaluate('fetch("/api/v1/me/cart",{method:"POST",body:"fixture"}).then(r=>r.status)'),200);
    assert.ok(requests.some(r=>r.path==="/api/v1/me/cart"&&r.method==="POST"));
    offline=true;
    assert.equal(await evaluate('fetch("/api/v1/me",{cache:"no-store"}).then(r=>r.status)'),503);
    const before=requests.length;
    assert.equal(await evaluate('fetch("'+prefix+'tando_auth.js").then(r=>r.status)'),200);
    assert.equal(requests.length,before);
    assert.equal(await evaluate('fetch("'+prefix+'tando_auth.js?unknown=1").then(r=>r.status)'),503);
    await cdp.send("Page.reload");
    await until(()=>evaluate('document.documentElement.dataset.tandoReady==="true"'),"offline cached Flutter shell");
    assert.equal(await evaluate('document.querySelector("meta[name=tando-asset-base]").content'),prefix);
    offline=false;root=next;
    await evaluate('navigator.serviceWorker.getRegistration().then(r=>r.update()).then(()=>true)');
    await until(()=>evaluate('navigator.serviceWorker.getRegistration().then(r=>!!r.waiting)'),"new version must wait");
    await until(()=>evaluate('!document.getElementById("tando-update").hidden'),"waiting update notice");
    assert.equal(await evaluate('document.querySelector("meta[name=tando-asset-base]").content'),prefix);
    assert.equal(await evaluate('fetch("'+prefix+'tando_auth.js").then(r=>r.status)'),200);
    // Navigate away to release the only controlled client, then reopen.
    await cdp.send("Page.navigate",{url:"about:blank"});
    await until(()=>evaluate('location.href==="about:blank"'),"close old document");
    await sleep(1500);
    await cdp.send("Page.navigate",{url:origin});
    await until(()=>evaluate('document.documentElement.dataset.tandoReady==="true" && document.querySelector("meta[name=tando-asset-base]").content==="/_tando/'+nextVersion+'/"'),"new Flutter version did not activate");
    await until(()=>evaluate('caches.keys().then(k=>k.includes("tando-customer-static-v1-'+nextVersion+'")&&!k.includes("tando-customer-static-v1-'+version+'"))'),"old static cache not pruned");
  }finally{
    cdp?.socket.close();
    if(chrome&&chrome.exitCode===null){chrome.kill("SIGKILL");await once(chrome,"exit").catch(()=>{});}
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
