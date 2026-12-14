// Customer-only local data. Never store credentials or arbitrary API responses.
(() => {
  const DB="tando-customer-offline", VERSION=1, SCHEMA=1;
  const scopePattern=/^web\.[A-Za-z0-9_-]{1,100}\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const idPattern=/^[A-Za-z0-9_-]{1,100}$/;
  // Cross-tab fence contains only the random, noncredential login generation,
  // never a token, account ID or catalog/draft content. Auth updates it under
  // the cookie lock; IDB remains the authority for durable records.
  const fenceKey="tando.offline.generation.v1";
  const generation=scope=>scope.slice(-36);
  const generationPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  // A live document must not depend solely on a successful storage write to
  // learn of logout. Broadcast the exact noncredential generation, including
  // when localStorage and IndexedDB both reject the logout writes.
  const revoked=new Set();
  let fenceChannel=null;
  try{
    fenceChannel=new BroadcastChannel("tando-offline-fence-v1");
    fenceChannel.onmessage=event=>{
      if(typeof event.data==="string"&&generationPattern.test(event.data)){
        revoked.add(event.data);
      }
    };
  }catch{}
  function revoke(gen){
    if(!generationPattern.test(gen))return;
    revoked.add(gen);
    try{fenceChannel?.postMessage(gen);}catch{}
  }
  function readFence(){
    try{return localStorage.getItem(fenceKey);}catch{return null;}
  }
  function writeFence(value){
    try{localStorage.setItem(fenceKey,value);}catch{
      // A failed replacement write must not leave a stale active marker.
      try{localStorage.removeItem(fenceKey);}catch{}
    }
  }
  function fenced(scope){
    const marker=readFence(), gen=generation(scope);
    // The shared marker describes the origin's current session, not a
    // per-generation allowlist. Any blocked marker means no active session.
    return revoked.has(gen)||marker?.startsWith("blocked:")===true||
      (marker?.startsWith("active:")&&marker!=="active:"+gen);
  }
  globalThis.tandoOfflineFence=(op,scope)=>{
    if(op==="absent"&&scope===null){
      const marker=readFence();
      if(marker?.startsWith("active:"))revoke(marker.slice(7));
      writeFence("blocked:*");return;
    }
    if(typeof scope!=="string"||!scopePattern.test(scope))return;
    const gen=generation(scope), marker=readFence();
    if(op==="activate"){
      // A pending logout of this exact generation cannot be reactivated by /me.
      if(!revoked.has(gen)&&marker!=="blocked:"+gen){
        if(marker?.startsWith("active:")&&marker!=="active:"+gen)revoke(marker.slice(7));
        writeFence("active:"+gen);
      }
    }else if(op==="logout"){
      revoke(gen);
      // Never fence a replacement generation during a stale logout retry.
      if(!marker||marker==="active:"+gen||marker==="blocked:"+gen){
        writeFence("blocked:"+gen);
      }
    }
  };
  const DAY=86400000;
  const limits={catalog:4*1024*1024,groups:128*1024,draft:64*1024};
  const ttl={catalog:DAY,groups:DAY,draft:7*DAY};
  const empty=()=>({version:null,items:[],claimed:false});
  const status=(state,value=null)=>({state,value});
  const text=(v,n)=>typeof v==="string"&&v.length<=n;
  const id=v=>typeof v==="string"&&idPattern.test(v);
  const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
  const price=v=>v===null||integer(v,0,1000000000000);
  const record=v=>v&&typeof v==="object"&&!Array.isArray(v);
  const exact=(v,keys)=>record(v)&&Object.keys(v).every(k=>keys.includes(k));
  const image=v=>v===null||text(v,256);
  // Match the Dart offline projection, not arbitrary API response fields.
  const optional=(v,key,check)=>!Object.hasOwn(v,key)||check(v[key]);
  const line=v=>v===null||["NOTEBOOK","STATIONERY"].includes(v);
  const bool=v=>typeof v==="boolean";
  const mediaKey=v=>v===null||(typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$/.exec(v)?.[0]===v);
  const referencePriceFields=["unitPriceVnd","minUnitPriceVnd","maxUnitPriceVnd"];
  const flags=["retailEnabled","retailOrderable","sellableAvailable","showUnitPrice"];
  const variantKeys=["id","sku","value1","value2","active","priceVnd","unitPriceVnd","retailOrderable","imageKey"];
  const productKeys=["id","groupId","groupName","sku","name","unit","active","imageKey","priceVnd",
    "minPriceVnd","maxPriceVnd","hasVariants","groupActive","sellableMinPriceVnd","sellableMaxPriceVnd","searchVariants","packs",
    "productLine","groupCode",...referencePriceFields,...flags];
  const packKeys=["productId","baseVariantId","sku","unit","unitsPerCarton","priceVnd"];
  function packs(p){
    if(p.packs===undefined)return true;
    return Array.isArray(p.packs)&&p.packs.length<=200&&
      new Set(p.packs.map(x=>x?.productId)).size===p.packs.length&&
      p.packs.every(x=>exact(x,packKeys)&&id(x.productId)&&x.productId!==p.id&&
        (p.hasVariants?p.searchVariants.some(v=>v.id===x.baseVariantId):x.baseVariantId===null)&&
        typeof x.sku==="string"&&/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(x.sku)&&
        ["Thùng","Cây","Bao","Hộp"].includes(x.unit)&&(p.productLine!=="NOTEBOOK"||x.unit==="Thùng")&&integer(x.unitsPerCarton,1,1000000)&&
        (x.priceVnd===null||integer(x.priceVnd,1,1000000000000)));
  }
  function catalog(v){
    return Array.isArray(v)&&v.length<=5000&&v.every(p=>exact(p,productKeys)&&id(p.id)&&id(p.groupId)&&
      text(p.groupName,120)&&text(p.sku,512)&&text(p.name,160)&&text(p.unit,40)&&p.active===true&&
      p.groupActive===true&&image(p.imageKey)&&price(p.priceVnd)&&price(p.minPriceVnd)&&price(p.maxPriceVnd)&&
      price(p.sellableMinPriceVnd)&&price(p.sellableMaxPriceVnd)&&typeof p.hasVariants==="boolean"&&
      optional(p,"productLine",line)&&optional(p,"groupCode",v=>v===null||text(v,32))&&
      referencePriceFields.every(k=>optional(p,k,price))&&flags.every(k=>optional(p,k,bool))&&
      Array.isArray(p.searchVariants)&&p.searchVariants.length<=40&&p.hasVariants===(p.searchVariants.length>0)&&
      p.searchVariants.every(x=>exact(x,variantKeys)&&id(x.id)&&text(x.sku,512)&&text(x.value1,60)&&
        (x.value2===null||text(x.value2,60))&&x.active===true&&price(x.priceVnd)&&
        optional(x,"unitPriceVnd",price)&&optional(x,"retailOrderable",bool)&&optional(x,"imageKey",image))&&packs(p));
  }
  const priceFields=["priceVnd","minPriceVnd","maxPriceVnd","sellableMinPriceVnd","sellableMaxPriceVnd"];
  function hiddenCatalog(rows){
    return rows.map(p=>({...p,...Object.fromEntries(priceFields.map(key=>[key,null])),
      ...Object.fromEntries(referencePriceFields.filter(key=>Object.hasOwn(p,key)).map(key=>[key,null])),
      searchVariants:p.searchVariants.map(v=>({...v,priceVnd:null,...(Object.hasOwn(v,"unitPriceVnd")?{unitPriceVnd:null}:{})})),
      ...(p.packs?{packs:p.packs.map(v=>({...v,priceVnd:null}))}:{})}));
  }
  function unpriced(rows){
    return rows.every(p=>priceFields.every(key=>p[key]===null)&&
      referencePriceFields.every(key=>optional(p,key,v=>v===null))&&
      p.searchVariants.every(v=>v.priceVnd===null&&optional(v,"unitPriceVnd",x=>x===null))&&
      (!p.packs||p.packs.every(v=>v.priceVnd===null)));
  }
  function groups(v){
    return Array.isArray(v)&&v.length<=300&&v.every(g=>exact(g,["id","name","active","sortOrder","line","code","iconKey"])&&
      id(g.id)&&text(g.name,120)&&g.active===true&&integer(g.sortOrder,0,100000)&&
      optional(g,"line",line)&&optional(g,"code",x=>x===null||text(x,32))&&optional(g,"iconKey",mediaKey));
  }
  const itemKeys=["productId","variantId","quantity","name","variantName"];
  function items(v){
    return Array.isArray(v)&&v.length<=40&&v.every(x=>exact(x,itemKeys)&&id(x.productId)&&
      (x.variantId===null||id(x.variantId))&&integer(x.quantity,1,999)&&text(x.name,160)&&text(x.variantName,180))&&
      new Set(v.map(x=>JSON.stringify([x.productId,x.variantId]))).size===v.length;
  }
  const valid=(key,v)=>key==="catalog"?catalog(v):key==="groups"?groups(v):
    key==="draft"&&exact(v,["version","items","claimed"])&&typeof v.version==="string"&&text(v.version,64)&&
    (v.claimed===undefined||typeof v.claimed==="boolean")&&items(v.items);
  const sizeOk=(key,v)=>new TextEncoder().encode(JSON.stringify(v)).length<=limits[key];
  let opening;
  function database(){
    if(opening)return opening;
    opening=new Promise((resolve,reject)=>{
      let req,finished=false;
      const timer=setTimeout(()=>{finished=true;reject(Error("open timeout"));},1200);
      try{req=indexedDB.open(DB,VERSION);}catch(e){clearTimeout(timer);reject(e);return;}
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("records"))req.result.createObjectStore("records",{keyPath:"key"});};
      req.onerror=req.onblocked=()=>{clearTimeout(timer);finished=true;reject(Error("open unavailable"));};
      req.onsuccess=()=>{
        clearTimeout(timer);
        if(finished){req.result.close();return;}
        const db=req.result;
        db.onversionchange=()=>{db.close();opening=undefined;};
        resolve(db);
      };
    }).catch(e=>{opening=undefined;throw e;});
    return opening;
  }
  function request(req){return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
  // Isolate the pack-bearing catalog from the previous bridge's strict
  // allowlist. Keep the same scope, purge and draft keys across releases.
  const storageKey=key=>key==="catalog"?"catalog-v3":key;
  function entry(scope,key,value){
    const savedAt=Date.now();
    return {key:storageKey(key),scope,schema:SCHEMA,savedAt,expiresAt:savedAt+ttl[key],value};
  }
  function usable(e,scope,key,now){
    return e&&e.scope===scope&&e.schema===SCHEMA&&Number.isSafeInteger(e.savedAt)&&
      e.savedAt<=now&&e.expiresAt===e.savedAt+ttl[key]&&e.expiresAt>now&&valid(key,e.value)&&sizeOk(key,e.value)&&(key!=="catalog"||unpriced(e.value));
  }
  async function operate(op,scope,key,payload){
    if(op==="purgeAbsent"?scope!==null:typeof scope!=="string"||!scopePattern.test(scope))return status("blocked");
    let db;
    try{db=await database();}catch{return status("disabled");}
    let tx;
    try{tx=db.transaction("records","readwrite");}catch{return status("disabled");}
    const store=tx.objectStore("records");
    let result=status("error"), abortState="error";
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{try{tx.abort();}catch{}},1800);
      const finish=value=>{clearTimeout(timer);resolve(value);};
      tx.oncomplete=()=>finish(result);
      tx.onabort=()=>finish(status(tx.error?.name==="QuotaExceededError"?"quota":abortState));
      // Preserve the request error while allowing the transaction's default
      // atomic abort, rather than converting a quota error to AbortError.
      tx.onerror=event=>{if(event.target?.error?.name==="QuotaExceededError")abortState="quota";};
      (async()=>{
        const meta=await request(store.get("@scope"));
        if(op==="purgeAbsent"){
          // Called only while the same-origin cookie lock is held and the
          // edge has confirmed no session. Preserve a tombstone for old tabs.
          await request(store.clear());
          await request(store.put({key:"@scope",scope:meta?.scope??null,blocked:true}));
          result=status("ok");return;
        }
        if(op==="activate"){
          if(meta?.scope===scope){
            if(!meta.blocked){
              await request(store.delete("catalog"));
              await request(store.delete("catalog-v2"));
            }
            result=status(meta.blocked?"blocked":"ok");return;
          }
          await request(store.clear());
          await request(store.put({key:"@scope",scope,blocked:false}));
          result=status("ok");return;
        }
        if(op==="purge"){
          // A late logout cannot remove a replacement sign-in's data.
          if(!meta||meta.scope===scope){
            await request(store.clear());
            await request(store.put({key:"@scope",scope,blocked:true}));
          }
          // A mismatched scope is safe to leave untouched only while a
          // replacement cookie exists. Tell auth so an acknowledged absent
          // cookie can instead clear orphaned records under the cookie lock.
          result=status("ok",meta&&meta.scope!==scope?"different_scope":null);return;
        }
        if(!meta){result=status("disabled");return;}
        if(meta.scope!==scope||meta.blocked){result=status("blocked");return;}
        if(!Object.hasOwn(limits,key)){result=status("error");return;}
        if(key==="catalog"){
          await request(store.delete("catalog"));
          await request(store.delete("catalog-v2"));
        }
        let old=await request(store.get(storageKey(key)));
        if(!usable(old,scope,key,Date.now())){
          if(old)await request(store.delete(storageKey(key)));
          old=null;
        }
        if(op==="read"){result=status("ok",old?{savedAt:old.savedAt,data:old.value}:null);return;}
        if(op==="write"&&key!=="draft"){
          if(!valid(key,payload)){result=status("too_large");return;}
          const value=key==="catalog"?hiddenCatalog(payload):payload;
          if(!sizeOk(key,value)){result=status("too_large");return;}
          const saved=entry(scope,key,value);
          await request(store.put(saved));result=status("ok",saved.savedAt);return;
        }
        if(key!=="draft"){result=status("error");return;}
        const draft=old?.value??empty();
        if(op==="draftClear"){
          if(!record(payload)||payload.version!==draft.version){result=status("conflict");return;}
          // Delete rather than allocate a new record (also avoids quota on clear).
          if(old)await request(store.delete("draft"));
          result=status("ok");return;
        }
        if(op==="draftClaim"){
          if(!old||draft.claimed===true||!record(payload)||payload.version!==draft.version||draft.items.length===0){
            result=status("conflict");return;
          }
          // Exactly one tab may claim the selected revision. A new revision
          // remains locked even if the server response or tab is lost.
          const value={version:crypto.randomUUID(),items:draft.items,claimed:true};
          await request(store.put(entry(scope,"draft",value)));
          result=status("ok",value);return;
        }
        if(op==="draftRelease"){
          if(!old||draft.claimed!==true||!record(payload)||payload.version!==draft.version){
            result=status("conflict");return;
          }
          // Only a definitive server rejection permits releasing a claim.
          // Preserve every item and rotate the revision so stale tabs cannot
          // claim or clear the newly editable draft.
          const value={version:crypto.randomUUID(),items:draft.items,claimed:false};
          await request(store.put(entry(scope,"draft",value)));
          result=status("ok",value);return;
        }
        if(draft.claimed===true){result=status("claimed");return;}
        let next;
        if(op==="draftAdd"&&items(payload)){
          next=draft.items.map(x=>({...x}));
          for(const item of payload){
            const existing=next.find(x=>x.productId===item.productId&&x.variantId===item.variantId);
            if(existing)existing.quantity+=item.quantity;else next.push({...item});
          }
        }else if(op==="draftReplace"&&record(payload)&&items(payload.items)){
          if(payload.version!==draft.version){result=status("conflict");return;}
          next=payload.items;
        }else{result=status("error");return;}
        if(!items(next)){result=status("limit");return;}
        const value={version:crypto.randomUUID(),items:next,claimed:false};
        if(!sizeOk("draft",value)){result=status("limit");return;}
        await request(store.put(entry(scope,"draft",value)));
        result=status("ok",value);
      })().catch(error=>{
        if(error?.name==="QuotaExceededError")abortState="quota";
        try{tx.abort();}catch{}
      });
    });
  }
  // Hold a browser lock across the claim/online PUT/final cleanup. A separate
  // tab cannot discard a live transfer's only durable copy. Closing the
  // owning document releases its Web Lock; the durable claim survives.
  const transfers=new Map();
  const transferLock=scope=>"tando-draft-transfer:"+generation(scope);
  function finishTransfer(scope,version){
    const held=transfers.get(scope);
    if(held?.version!==version||!held)return;
    transfers.delete(scope);
    held.release();
  }
  function claimTransfer(scope,key,payload){
    if(!navigator.locks)return Promise.resolve(status("error"));
    return new Promise(resolve=>{
      navigator.locks.request(transferLock(scope),{ifAvailable:true},async lock=>{
        if(!lock){resolve(status("conflict"));return;}
        const result=await operate("draftClaim",scope,key,payload);
        if(result.state!=="ok"){resolve(result);return;}
        await new Promise(release=>{
          transfers.set(scope,{version:result.value.version,release});
          resolve(result);
        });
      }).catch(()=>resolve(status("error")));
    });
  }
  async function discardTransfer(scope,key,payload){
    if(!navigator.locks)return status("error");
    return navigator.locks.request(transferLock(scope),{ifAvailable:true},lock=>
      lock?operate("draftClear",scope,key,payload):status("in_flight"));
  }

  globalThis.tandoOfflineRequest=async(op,scope,key,payload)=>{
    try{
      const bound=typeof scope==="string"&&scopePattern.test(scope);
      const special=["activate","purge","purgeAbsent"].includes(op);
      const data=payload==null?null:JSON.parse(payload);
      if(op==="draftFinish"){
        if(!bound||key!=="draft"||typeof data?.version!=="string")return JSON.stringify(status("error"));
        finishTransfer(scope,data.version);
        return JSON.stringify(status("ok"));
      }
      if(bound&&op==="activate"&&(revoked.has(generation(scope))||readFence()==="blocked:"+generation(scope))){
        return JSON.stringify(status("blocked"));
      }
      if(op==="purge")globalThis.tandoOfflineFence("logout",scope);
      if(op==="purgeAbsent")globalThis.tandoOfflineFence("absent",scope);
      if(bound&&!special&&fenced(scope))return JSON.stringify(status("blocked"));
      // Unsupported browsers can use public catalog RAM/cache, but not
      // customer drafts without the live cross-document revocation channel.
      if(bound&&!special&&key==="draft"&&(!fenceChannel||readFence()!=="active:"+generation(scope))){
        return JSON.stringify(status("fence_unavailable"));
      }
      const result=bound&&key==="draft"&&op==="draftClaim"
        ?await claimTransfer(scope,key,data)
        :bound&&key==="draft"&&op==="draftDiscard"
          ?await discardTransfer(scope,key,data)
          :await operate(op,scope,key,data);
      if(bound&&op==="activate"){
        globalThis.tandoOfflineFence(result.state==="blocked"?"logout":"activate",scope);
      }
      if(bound&&!special){
        if(fenced(scope)){
          if(op==="draftClaim"&&result.state==="ok")finishTransfer(scope,result.value.version);
          return JSON.stringify(status("blocked"));
        }
        // A readable localStorage marker can be stale if its logout write
        // failed. Draft data requires a successful IDB scope probe, including
        // when a quota failure has forced its editable copy into RAM.
        if(key==="draft"&&(result.state==="disabled"||readFence()!=="active:"+generation(scope))){
          if(op==="draftClaim"&&result.state==="ok")finishTransfer(scope,result.value.version);
          return JSON.stringify(status("fence_unavailable"));
        }
      }
      return JSON.stringify(result);
    }catch{return JSON.stringify(status("error"));}
  };
})();
