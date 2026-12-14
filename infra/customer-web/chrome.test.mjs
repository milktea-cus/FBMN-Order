import assert from "node:assert/strict";
import {test} from "node:test";
import {createServer} from "node:https";
import {once} from "node:events";
import {spawn,spawnSync} from "node:child_process";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {handleRequest} from "./proxy.mjs";

const env={FBMN_API_ORIGIN:"https://api.example.invalid"};
const user={id:"customer1",email:"fixture@example.invalid",role:"CUSTOMER"};
const name="__Host-tando-session";
const flags="; Path=/; Secure; HttpOnly; SameSite=Strict";
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function until(probe,attempts=100) {
  for(let i=0;i<attempts;i++) {
    try {const value=await probe();if(value)return value;}catch{}
    await sleep(100);
  }
  throw Error("Chrome startup/navigation did not complete");
}
async function connect(url) {
  const socket=new WebSocket(url);
  await new Promise((resolve,reject)=>{
    socket.addEventListener("open",resolve,{once:true});
    socket.addEventListener("error",reject,{once:true});
  });
  let next=0;
  const pending=new Map();
  socket.addEventListener("message",event=>{
    const msg=JSON.parse(event.data);
    if(!pending.has(msg.id))return;
    const {resolve,reject}=pending.get(msg.id);pending.delete(msg.id);
    if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
  });
  socket.addEventListener("close",()=>{
    for(const {reject} of pending.values())reject(Error("Chrome closed"));
    pending.clear();
  });
  return {socket,send(method,params={}){
    const id=++next;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject});
      socket.send(JSON.stringify({id,method,params}));
    });
  }};
}

test("real Chrome: host-only HttpOnly cookie, renewal serialization, expiry and logout",{timeout:90000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),"tando-chrome-"));
  let server,chrome,cdp;
  try {
    const key=join(dir,"key.pem"),cert=join(dir,"cert.pem");
    const openssl=spawnSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes",
      "-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost",
      "-addext","subjectAltName=DNS:localhost"],{stdio:"ignore"});
    assert.equal(openssl.status,0,"local TLS certificate generation failed");
    const bridge=await readFile(new URL("../../apps/mobile/web/tando_auth.js",import.meta.url));
    const offlineBridge=await readFile(new URL("../../apps/mobile/web/tando_offline.js",import.meta.url));
    let origin,renewals=0,revocations=0;
    const seen=[], revoked=[];
    const provider=async(url,init)=>{
      const path=new URL(url).pathname;
      const cookie=init.headers.get("cookie");
      assert.equal(init.headers.get("authorization"),null);
      assert.equal(init.headers.get("origin"),origin);
      if(path.endsWith("/auth/login")) {
        assert.equal(cookie,null);
        return Response.json({user},{headers:{"Set-Cookie":name+"=first.signed"+flags}});
      }
      if(path.endsWith("/auth/logout")) {
        assert.ok([name+"=first.signed",name+"=renewed.signed"].includes(cookie));
        revoked.push(cookie);
        revocations++;
        return Response.json({ok:true});
      }
      if(path.endsWith("/me")) {
        assert.equal(init.headers.get("x-tando-account"),user.id);
        seen.push(cookie);
        if(cookie===name+"=first.signed"){
          renewals++;
          await sleep(50);
          return Response.json({user},{headers:{"Set-Cookie":name+"=renewed.signed"+flags}});
        }
        assert.equal(cookie,name+"=renewed.signed");
        return Response.json({user});
      }
      return Response.json({error:"not_found"},{status:404});
    };
    server=createServer({key:await readFile(key),cert:await readFile(cert)},async(req,res)=>{
      try{
        if(req.url==="/"){
          res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
          return res.end('<!doctype html><meta charset="UTF-8"><script src="/tando_offline.js"></script><script src="/tando_auth.js"></script>fixture');
        }
        if(req.url==="/tando_offline.js"){
          res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8"});
          return res.end(offlineBridge);
        }
        if(req.url==="/tando_auth.js"){
          res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8"});
          return res.end(bridge);
        }
        if(!req.url?.startsWith("/api/v1/")){res.writeHead(404);return res.end();}
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const headers=new Headers();
        for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(","):v);
        const request=new Request(origin+req.url,{method:req.method,headers,
          ...(req.method==="GET"?{}:{body:Buffer.concat(chunks)})});
        const reply=await handleRequest(request,env,provider,origin);
        res.writeHead(reply.status,Object.fromEntries(reply.headers));
        res.end(Buffer.from(await reply.arrayBuffer()));
      }catch{
        res.writeHead(500,{"Content-Type":"application/json"});res.end('{"error":"fixture_failed"}');
      }
    });
    server.listen(0,"127.0.0.1");await once(server,"listening");
    origin="https://localhost:"+server.address().port;
    const profile=join(dir,"profile");
    chrome=spawn(process.env.CHROME_EXECUTABLE||"google-chrome",[
      "--headless=new","--no-sandbox","--disable-dev-shm-usage","--disable-gpu",
      "--ignore-certificate-errors","--disable-background-networking","--no-first-run",
      "--remote-debugging-port=0","--remote-allow-origins=*","--user-data-dir="+profile,"about:blank"
    ],{stdio:"ignore"});
    let launchError;
    chrome.on("error",error=>{launchError=error;});
    const port=await until(async()=>{
      if(launchError)throw launchError;
      return (await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0];
    },300);
    const target=await until(async()=>{
      const list=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
      return list.find(t=>t.type==="page");
    });
    cdp=await connect(target.webSocketDebuggerUrl);
    const evaluate=async expression=>{
      const reply=await cdp.send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
      assert.equal(reply.exceptionDetails,undefined,JSON.stringify(reply.exceptionDetails));
      return reply.result.value;
    };
    await cdp.send("Page.navigate",{url:origin});
    await until(()=>evaluate("typeof globalThis.tandoBrowserRequest === 'function'"));
    assert.equal(await evaluate("isSecureContext && !!navigator.locks"),true);
    // Match the production PWA document encoding before checking Vietnamese pack units.
    assert.equal(await evaluate("document.characterSet"),"UTF-8");
    const login=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST',JSON.stringify({email:'fixture@example.invalid',password:'fixture'}),null).then(JSON.parse)");
    const handle=login.body.session;
    const generation=handle.split(".")[2];
    assert.deepEqual(login,{status:200,body:{user,session:handle}});
    const snapshot=await evaluate("tandoBrowserRequest('/api/v1/auth/session','GET',null,null).then(JSON.parse)");
    assert.deepEqual(snapshot,{status:200,body:{session:handle}});
    const offline=async(op,scope,key,value=null)=>evaluate(
      "tandoOfflineRequest("+[op,scope,key,value===null?null:JSON.stringify(value)].map(JSON.stringify).join(",")+").then(JSON.parse)");
    const groups=[{id:"g1",name:"Siro",active:true,sortOrder:0,line:"STATIONERY",code:"G1",iconKey:"12345678-1234-4123-8123-123456789abc.png"}];
    const catalog=[{id:"p1",groupId:"g1",groupName:"Siro",sku:"P1",name:"Siro dâu",unit:"Chai",
      active:true,groupActive:true,imageKey:null,priceVnd:10000,minPriceVnd:11000,maxPriceVnd:11000,
      sellableMinPriceVnd:11000,sellableMaxPriceVnd:11000,hasVariants:true,
      searchVariants:[{id:"v1",sku:"DAU",value1:"Dâu",value2:"",active:true,priceVnd:11000}]}];
    const hiddenCatalog=catalog.map(p=>({...p,priceVnd:null,minPriceVnd:null,maxPriceVnd:null,
      sellableMinPriceVnd:null,sellableMaxPriceVnd:null,searchVariants:p.searchVariants.map(v=>({...v,priceVnd:null}))}));
    assert.equal((await offline("write",handle,"groups",groups)).state,"ok");
    assert.equal((await offline("write",handle,"catalog",catalog)).state,"ok");
    // Low integer prices grow when replaced with null. Reject before committing
    // a masked record too large to be read, preserving the previous snapshot.
    const oversizedMask=await evaluate(`(async()=>{
      const fields=["priceVnd","minPriceVnd","maxPriceVnd","sellableMinPriceVnd","sellableMaxPriceVnd"];
      const row={...JSON.parse(${JSON.stringify(JSON.stringify(catalog[0]))}),id:"p0000",
        sku:"S".repeat(512),name:"N".repeat(160),groupName:"G".repeat(120),
        ...Object.fromEntries(fields.map(key=>[key,1])),searchVariants:[],hasVariants:false};
      const n=Math.floor((4*1024*1024-1)/(JSON.stringify(row).length+1));
      const rows=Array.from({length:n},(_,i)=>({...row,id:"p"+String(i).padStart(4,"0")}));
      const raw=JSON.stringify(rows),masked=JSON.stringify(rows.map(p=>({...p,...Object.fromEntries(fields.map(key=>[key,null]))})));
      const result=JSON.parse(await tandoOfflineRequest("write",${JSON.stringify(handle)},"catalog",raw));
      return {raw:raw.length,masked:masked.length,state:result.state};
    })()`);
    assert.ok(oversizedMask.raw<=4*1024*1024);
    assert.ok(oversizedMask.masked>4*1024*1024);
    assert.equal(oversizedMask.state,"too_large");
    assert.deepEqual((await offline("read",handle,"catalog")).value.data,hiddenCatalog);
    assert.equal((await offline("write",handle,"groups",[{...groups[0],email:"private@example.invalid"}])).state,"too_large");
    assert.deepEqual((await offline("read",handle,"groups")).value.data,groups);
    // Actual current Dart projection: preserve box identity and sales flags,
    // but never persist prices (including reference/variant/pack prices).
    const boxCatalog=[{...catalog[0],productLine:"STATIONERY",groupCode:"G1",
      retailEnabled:false,retailOrderable:false,sellableAvailable:true,showUnitPrice:true,
      unitPriceVnd:10000,minUnitPriceVnd:11000,maxUnitPriceVnd:11000,
      searchVariants:[{...catalog[0].searchVariants[0],retailOrderable:false,unitPriceVnd:11000,imageKey:null}],
      packs:[{productId:"box1",baseVariantId:"v1",sku:"DAU-HOP",unit:"Hộp",unitsPerCarton:12,priceVnd:120000}]}];
    const hiddenBox=[{...hiddenCatalog[0],productLine:"STATIONERY",groupCode:"G1",
      retailEnabled:false,retailOrderable:false,sellableAvailable:true,showUnitPrice:true,
      unitPriceVnd:null,minUnitPriceVnd:null,maxUnitPriceVnd:null,
      searchVariants:[{...hiddenCatalog[0].searchVariants[0],retailOrderable:false,unitPriceVnd:null,imageKey:null}],
      packs:[{...boxCatalog[0].packs[0],priceVnd:null}]}];
    assert.equal((await offline("write",handle,"catalog",boxCatalog)).state,"ok");
    assert.deepEqual((await offline("read",handle,"catalog")).value.data,hiddenBox);
    for(const invalid of [{...boxCatalog[0],productLine:"NOTEBOOK"},{...boxCatalog[0],retailOrderable:"false"},
      {...boxCatalog[0],minUnitPriceVnd:-1},{...boxCatalog[0],privateToken:"forbidden"}]){
      assert.equal((await offline("write",handle,"catalog",[invalid])).state,"too_large");
    }
    assert.deepEqual((await offline("read",handle,"catalog")).value.data,hiddenBox);
    assert.equal((await offline("write",handle,"groups",[{...groups[0],iconKey:"https://invalid.example/icon.png"}])).state,"too_large");
    assert.deepEqual((await offline("read",handle,"groups")).value.data,groups);
    const line={productId:"p1",variantId:"v1",quantity:2,name:"Siro dâu",variantName:"Dâu"};
    const firstDraft=await offline("draftAdd",handle,"draft",[line]);
    assert.equal(firstDraft.state,"ok");
    const secondDraft=await offline("draftAdd",handle,"draft",[line]);
    assert.equal(secondDraft.value.items[0].quantity,4);
    assert.equal((await offline("draftReplace",handle,"draft",{version:firstDraft.value.version,items:[]})).state,"conflict");
    assert.equal((await offline("draftAdd",handle,"draft",[{...line,quantity:999}])).state,"limit");
    await cdp.send("Page.reload");
    await until(()=>evaluate("typeof globalThis.tandoOfflineRequest === 'function'"));
    assert.deepEqual((await offline("read",handle,"catalog")).value.data,hiddenBox);
    assert.deepEqual((await offline("read",handle,"groups")).value.data,groups);
    assert.equal((await offline("read",handle,"draft")).value.data.items[0].quantity,4);
    // Disable network, read/edit local data without dispatching an API call.
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    assert.deepEqual((await offline("read",handle,"catalog")).value.data,hiddenBox);
    const edited=await offline("draftReplace",handle,"draft",{version:secondDraft.value.version,items:[{...line,quantity:7}]});
    assert.equal(edited.value.items[0].quantity,7);
    await cdp.send("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    // Age a persisted catalog record and ensure it is not returned.
    await evaluate("new Promise((resolve,reject)=>{const req=indexedDB.open('tando-customer-offline',1);req.onsuccess=()=>{const db=req.result,tx=db.transaction('records','readwrite'),store=tx.objectStore('records'),get=store.get('catalog-v3');get.onsuccess=()=>{const row=get.result;row.savedAt-=2*86400000;row.expiresAt-=2*86400000;store.put(row);};tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=reject;};req.onerror=reject;})");
    assert.equal((await offline("read",handle,"catalog")).value,null);
    assert.equal(await evaluate("document.cookie.includes('__Host-tando-session')"),false);
    const cookies=async()=> (await cdp.send("Network.getCookies",{urls:[origin]})).cookies.filter(c=>c.name===name);
    let stored=await cookies();
    assert.equal(stored.length,1);assert.equal(stored[0].httpOnly,true);
    assert.equal(stored[0].secure,true);assert.equal(stored[0].sameSite,"Strict");
    assert.equal(stored[0].domain,"localhost");assert.equal(stored[0].path,"/");
    assert.equal(stored[0].value,"customer1:"+generation+":first.signed");
    // Both requests start together. The second must see the first renewal,
    // not an older cookie, because the real browser lock fences dispatch.
    const results=await evaluate(`Promise.all([tandoBrowserRequest('/api/v1/me','GET',null,${JSON.stringify(handle)}),tandoBrowserRequest('/api/v1/me','GET',null,${JSON.stringify(handle)})]).then(values=>values.map(JSON.parse))`);
    assert.deepEqual(results,[{status:200,body:{user,session:handle}},{status:200,body:{user,session:handle}}]);
    assert.equal(renewals,1);assert.deepEqual(seen,[name+"=first.signed",name+"=renewed.signed"]);
    stored=await cookies();assert.equal(stored[0].value,"customer1:"+generation+":renewed.signed");
    const unbound=await evaluate("tandoBrowserRequest('/api/v1/auth/logout','POST','{}',null).then(JSON.parse)");
    assert.equal(unbound.status,409);
    assert.equal((await cookies()).length,1);
    const blocked=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    assert.deepEqual(blocked,{status:409,body:{error:"browser_session_exists"}});
    assert.equal((await cookies())[0].value,"customer1:"+generation+":renewed.signed");
    assert.equal(revocations,0);
    const logout=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(handle)}).then(JSON.parse)`);
    assert.deepEqual(logout,{status:200,body:{ok:true,outcome:"expired",revocationConfirmed:true}});
    assert.equal(revocations,1);assert.deepEqual(await cookies(),[]);
    assert.deepEqual(revoked,[name+"=renewed.signed"]);
    assert.equal((await offline("read",handle,"draft")).state,"blocked");
    assert.equal((await offline("draftAdd",handle,"draft",[line])).state,"blocked");
    const restored=await evaluate("tandoBrowserRequest('/api/v1/auth/session','GET',null,null).then(JSON.parse)");
    assert.deepEqual(restored,{status:200,body:{session:null,offlineCleanupConfirmed:true}});
    // A new login for the SAME account must survive an old tab's retry.
    const next=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    const nextHandle=next.body.session;
    assert.notEqual(nextHandle,handle);
    assert.equal((await offline("read",nextHandle,"draft")).value,null);
    assert.equal((await offline("draftAdd",nextHandle,"draft",[line])).state,"ok");
    assert.equal((await offline("purge",handle,"")).state,"ok");
    assert.equal((await offline("read",nextHandle,"draft")).value.data.items[0].quantity,2);
    const stale=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(handle)}).then(JSON.parse)`);
    assert.deepEqual(stale,{status:200,body:{ok:true,outcome:"superseded",revocationConfirmed:false}});
    assert.equal(revocations,1);
    assert.equal((await cookies()).length,1);
    const nextRestore=await evaluate("tandoBrowserRequest('/api/v1/auth/session','GET',null,null).then(JSON.parse)");
    assert.deepEqual(nextRestore,{status:200,body:{session:nextHandle}});
    const nextDraft=(await offline("read",nextHandle,"draft")).value.data;
    assert.equal((await offline("draftClear",nextHandle,"draft",{version:"obsolete"})).state,"conflict");
    assert.equal((await offline("draftClear",nextHandle,"draft",{version:nextDraft.version})).state,"ok");
    assert.equal((await offline("read",nextHandle,"draft")).value,null);
    assert.equal((await offline("draftAdd",nextHandle,"draft",[line])).state,"ok");
    // Competing claims for one revision cannot both win, even with two
    // concurrent IndexedDB transactions. A claimed draft survives reload
    // without allowing another send or edit.
    const claimSource=(await offline("read",nextHandle,"draft")).value.data;
    const claims=await Promise.all([
      offline("draftClaim",nextHandle,"draft",{version:claimSource.version}),
      offline("draftClaim",nextHandle,"draft",{version:claimSource.version})
    ]);
    assert.deepEqual(claims.map(c=>c.state).sort(),["conflict","ok"]);
    const claimed=claims.find(c=>c.state==="ok").value;
    assert.equal(claimed.claimed,true);
    assert.equal((await offline("draftAdd",nextHandle,"draft",[line])).state,"claimed");
    assert.equal((await offline("draftReplace",nextHandle,"draft",{version:claimed.version,items:[line]})).state,"claimed");
    assert.equal((await offline("read",nextHandle,"draft")).value.data.claimed,true);
    assert.equal((await offline("draftDiscard",nextHandle,"draft",{version:claimed.version})).state,"in_flight");
    assert.equal((await offline("read",nextHandle,"draft")).value.data.items[0].quantity,2);
    await cdp.send("Page.reload");
    await until(()=>evaluate("typeof globalThis.tandoOfflineRequest === 'function'"));
    assert.equal((await offline("read",nextHandle,"draft")).value.data.claimed,true);
    assert.equal((await offline("draftClaim",nextHandle,"draft",{version:claimed.version})).state,"conflict");
    // A known server rejection can release only the exact claim.
    assert.equal((await offline("draftRelease",nextHandle,"draft",{version:"obsolete"})).state,"conflict");
    const released=await offline("draftRelease",nextHandle,"draft",{version:claimed.version});
    assert.equal(released.state,"ok");
    assert.equal(released.value.claimed,false);
    assert.deepEqual(released.value.items,claimed.items);
    assert.notEqual(released.value.version,claimed.version);
    assert.equal((await offline("draftClaim",nextHandle,"draft",{version:claimed.version})).state,"conflict");
    const claimedAgain=await offline("draftClaim",nextHandle,"draft",{version:released.value.version});
    assert.equal(claimedAgain.state,"ok");
    assert.equal((await offline("draftDiscard",nextHandle,"draft",{version:claimedAgain.value.version})).state,"in_flight");
    assert.equal((await offline("draftFinish",nextHandle,"draft",{version:claimedAgain.value.version})).state,"ok");
    assert.equal((await offline("draftDiscard",nextHandle,"draft",{version:claimedAgain.value.version})).state,"ok");
    assert.equal((await offline("read",nextHandle,"draft")).value,null);
    assert.equal((await offline("draftAdd",nextHandle,"draft",[line])).state,"ok");
    // Failed durable purge must not prevent the server from expiring the cookie.
    // The independent generation fence blocks new local accesses while the
    // pending cleanup is reported and remains retryable.
    await evaluate("globalThis.originalOfflineRequest=tandoOfflineRequest; globalThis.tandoOfflineRequest=(...args)=>args[0]==='purge'?Promise.resolve(JSON.stringify({state:'error'})):originalOfflineRequest(...args); true");
    const failedCleanup=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(nextHandle)}).then(JSON.parse)`);
    assert.deepEqual(failedCleanup,{status:503,body:{error:"offline_cleanup_pending"}});
    assert.deepEqual(await cookies(),[]);
    assert.equal(revocations,2);
    assert.equal(await evaluate("localStorage.getItem('tando.offline.generation.v1')"),"blocked:*");
    assert.equal((await offline("read",nextHandle,"draft")).state,"blocked");
    assert.equal((await offline("draftAdd",nextHandle,"draft",[line])).state,"blocked");
    await evaluate("globalThis.tandoOfflineRequest=originalOfflineRequest; true");
    const retryCleanup=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(nextHandle)}).then(JSON.parse)`);
    assert.deepEqual(retryCleanup,{status:200,body:{ok:true,outcome:"absent",revocationConfirmed:false}});
    assert.equal((await offline("read",nextHandle,"draft")).state,"blocked");
    assert.equal(revocations,2);
    assert.deepEqual(revoked,[name+"=renewed.signed",name+"=first.signed"]);
    // Independently deleted cookie (expiry/legacy rollback) is distinguishable
    // from confirmed local cleanup. Verify recovery under the cookie lock.
    const third=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    const thirdHandle=third.body.session;
    assert.equal((await offline("draftAdd",thirdHandle,"draft",[line])).state,"ok");
    await cdp.send("Network.deleteCookies",{name,url:origin});
    await evaluate("globalThis.originalOfflineRequest=tandoOfflineRequest; globalThis.tandoOfflineRequest=(...args)=>args[0]==='purgeAbsent'?Promise.resolve(JSON.stringify({state:'error'})):originalOfflineRequest(...args); true");
    const absentFailed=await evaluate("tandoBrowserRequest('/api/v1/auth/session','GET',null,null).then(JSON.parse)");
    assert.deepEqual(absentFailed,{status:200,body:{session:null,offlineCleanupConfirmed:false}});
    await evaluate("globalThis.tandoOfflineRequest=originalOfflineRequest; true");
    const absentClean=await evaluate("tandoBrowserRequest('/api/v1/auth/session','GET',null,null).then(JSON.parse)");
    assert.deepEqual(absentClean,{status:200,body:{session:null,offlineCleanupConfirmed:true}});
    assert.equal((await offline("read",thirdHandle,"draft")).state,"blocked");
    // Both persistent logout fences can fail. A second already-open document
    // must receive the volatile generation revocation independently of disk.
    const fourth=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    const fourthHandle=fourth.body.session;
    assert.equal((await offline("draftAdd",fourthHandle,"draft",[line])).state,"ok");
    await evaluate("new Promise((resolve,reject)=>{const frame=document.createElement('iframe');frame.id='second-document';frame.onload=()=>resolve(true);frame.onerror=reject;frame.src='/';document.body.appendChild(frame)})");
    const secondOffline=async(op,key,value=null)=>evaluate(
      "document.getElementById('second-document').contentWindow.tandoOfflineRequest("+
      [op,fourthHandle,key,value===null?null:JSON.stringify(value)].map(JSON.stringify).join(",")+").then(JSON.parse)");
    assert.equal((await secondOffline("read","draft")).value.data.items[0].quantity,2);
    await evaluate("globalThis.originalSetItem=Storage.prototype.setItem; globalThis.originalRemoveItem=Storage.prototype.removeItem; Storage.prototype.setItem=function(key,value){if(key==='tando.offline.generation.v1')throw new DOMException('fixture','QuotaExceededError');return originalSetItem.call(this,key,value);}; Storage.prototype.removeItem=function(key){if(key==='tando.offline.generation.v1')throw new DOMException('fixture','QuotaExceededError');return originalRemoveItem.call(this,key);}; globalThis.originalOfflineRequest=tandoOfflineRequest; globalThis.tandoOfflineRequest=(...args)=>args[0]==='purge'?Promise.resolve(JSON.stringify({state:'error'})):originalOfflineRequest(...args); true");
    const bothFailed=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(fourthHandle)}).then(JSON.parse)`);
    assert.deepEqual(bothFailed,{status:503,body:{error:"offline_cleanup_pending"}});
    assert.deepEqual(await cookies(),[]);
    assert.equal(await evaluate("localStorage.getItem('tando.offline.generation.v1')"),"active:"+fourthHandle.slice(-36));
    // A successful DB read cannot be used after the live logout broadcast.
    await until(async()=> (await secondOffline("read","draft")).state==="blocked");
    assert.equal((await secondOffline("draftAdd","draft",[line])).state,"blocked");
    assert.equal((await offline("read",fourthHandle,"draft")).state,"blocked");
    await evaluate("Storage.prototype.setItem=originalSetItem; Storage.prototype.removeItem=originalRemoveItem; globalThis.tandoOfflineRequest=originalOfflineRequest; true");
    const fourthCleanup=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(fourthHandle)}).then(JSON.parse)`);
    assert.deepEqual(fourthCleanup,{status:200,body:{ok:true,outcome:"absent",revocationConfirmed:false}});
    assert.equal(revocations,3);
    // A replacement sign-in may succeed online even if its IDB activation
    // aborts. Its logout must not resurrect a previously retained generation.
    const fifth=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    const fifthHandle=fifth.body.session;
    assert.equal((await offline("draftAdd",fifthHandle,"draft",[line])).state,"ok");
    await cdp.send("Network.deleteCookies",{name,url:origin});
    await evaluate("globalThis.originalClear=IDBObjectStore.prototype.clear; IDBObjectStore.prototype.clear=function(){throw new DOMException('fixture','QuotaExceededError');}; true");
    const replacement=await evaluate("tandoBrowserRequest('/api/v1/auth/login','POST','{}',null).then(JSON.parse)");
    const replacementHandle=replacement.body.session;
    assert.notEqual(replacementHandle,fifthHandle);
    assert.equal((await offline("read",replacementHandle,"draft")).state,"blocked");
    assert.equal(await evaluate("localStorage.getItem('tando.offline.generation.v1')"),"active:"+replacementHandle.slice(-36));
    await evaluate("IDBObjectStore.prototype.clear=originalClear; true");
    // Simulate a document that missed the earlier live revocation message.
    // The persistent fence alone must reject the old handle.
    await evaluate("new Promise((resolve,reject)=>{const frame=document.createElement('iframe');frame.id='late-document';frame.onload=()=>resolve(true);frame.onerror=reject;frame.src='/';document.body.appendChild(frame)})");
    const lateOffline=async()=>evaluate(
      "document.getElementById('late-document').contentWindow.tandoOfflineRequest("+
      ["read",fifthHandle,"draft",null].map(JSON.stringify).join(",")+").then(JSON.parse)");
    assert.equal((await lateOffline()).state,"blocked");
    // Inject an orphan-cleanup failure to prove the blocked marker alone
    // prevents a stale document from accessing still-present IDB data.
    await evaluate("globalThis.originalOfflineRequest=tandoOfflineRequest; globalThis.tandoOfflineRequest=(...args)=>args[0]==='purgeAbsent'?Promise.resolve(JSON.stringify({state:'error'})):originalOfflineRequest(...args); true");
    const replacementLogout=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(replacementHandle)}).then(JSON.parse)`);
    assert.deepEqual(replacementLogout,{status:503,body:{error:"offline_cleanup_pending"}});
    assert.deepEqual(await cookies(),[]);
    assert.equal(await evaluate("localStorage.getItem('tando.offline.generation.v1')"),"blocked:*");
    assert.equal((await lateOffline()).state,"blocked");
    assert.equal(await evaluate("new Promise((resolve,reject)=>{const req=indexedDB.open('tando-customer-offline',1);req.onsuccess=()=>{const db=req.result,tx=db.transaction('records','readonly'),get=tx.objectStore('records').get('draft');get.onsuccess=()=>resolve(!!get.result);get.onerror=reject;tx.oncomplete=()=>db.close();};req.onerror=reject;})"),true);
    await evaluate("globalThis.tandoOfflineRequest=originalOfflineRequest; true");
    const repaired=await evaluate(`tandoBrowserRequest('/api/v1/auth/logout','POST','{}',${JSON.stringify(replacementHandle)}).then(JSON.parse)`);
    assert.deepEqual(repaired,{status:200,body:{ok:true,outcome:"absent",revocationConfirmed:false}});
    assert.equal(await evaluate("new Promise((resolve,reject)=>{const req=indexedDB.open('tando-customer-offline',1);req.onsuccess=()=>{const db=req.result,tx=db.transaction('records','readonly'),get=tx.objectStore('records').get('draft');get.onsuccess=()=>resolve(!!get.result);get.onerror=reject;tx.oncomplete=()=>db.close();};req.onerror=reject;})"),false);
    assert.equal((await lateOffline()).state,"blocked");
    assert.equal(revocations,4);
  }finally{
    cdp?.socket.close();
    if(chrome && chrome.exitCode===null && chrome.signalCode===null){
      const exited=once(chrome,"exit");chrome.kill("SIGKILL");await Promise.race([exited,sleep(2000)]).catch(()=>{});
    }
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
  }
});
