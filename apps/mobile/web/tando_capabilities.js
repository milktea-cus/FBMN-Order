// Browser-only, no native permissions, storage of order data, or background GPS.
(() => {
  const scopePattern = /^web\.[A-Za-z0-9_-]{1,100}\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const bindingKey = "tando.push.generation.v1";
  const fenceKey = "tando.offline.generation.v1";
  const generation = handle => typeof handle === "string" && scopePattern.test(handle) ? handle.slice(-36) : null;
  const read = key => {try{return localStorage.getItem(key);}catch{return null;}};
  const active = handle => !!generation(handle) && read(fenceKey) === "active:" + generation(handle);
  const bounded = (promise, ms = 5000) => {
    let timer;
    return Promise.race([promise, new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("timeout")),ms);})])
      .finally(()=>clearTimeout(timer));
  };
  // Badge operations must never retain the cookie lock indefinitely.
  const clearBadge = async () => {try{await bounded(navigator.clearAppBadge?.(),1000);}catch{}};
  let renewedHandle=null, nextRenewal=0, renewing=false;
  let prepared = null, enabling = false, listener = null;
  globalThis.tandoWebPushListen=callback=>{listener=callback;};
  globalThis.tandoWebPushUnlisten=callback=>{if(listener===callback)listener=null;};
  navigator.serviceWorker?.addEventListener("message",event=>{
    if(event.source?.scriptURL===new URL("/tando-sw.js",location.origin).href &&
      event.data==="tando-notification-changed")listener?.();
  });
  const webPush = () => isSecureContext && !!navigator.serviceWorker && !!navigator.locks &&
    typeof PushManager !== "undefined" && typeof Notification !== "undefined";

  globalThis.tandoWebCapability = name => isSecureContext &&
    (name === "location" ? !!navigator.geolocation : name === "share");
  globalThis.tandoWebLocation = () => new Promise(resolve => {
    if (!isSecureContext || !navigator.geolocation) {resolve("null");return;}
    // The Geolocation API timeout does not include waiting for permission.
    let done=false;
    const finish=value=>{
      if(done)return;
      done=true;clearTimeout(deadline);resolve(value);
    };
    const deadline=setTimeout(()=>finish("null"),20000);
    try{
      navigator.geolocation.getCurrentPosition(({coords}) => {
        if(done)return;
        const {latitude,longitude} = coords;
        finish(Number.isFinite(latitude)&&Math.abs(latitude)<=90&&Number.isFinite(longitude)&&Math.abs(longitude)<=180
          ? JSON.stringify({latitude,longitude}) : "null");
      }, () => finish("null"), {enableHighAccuracy:true,timeout:15000,maximumAge:0});
    }catch{finish("null");}
  });

  // Render the authorized receipt text only, synchronously so Safari's
  // transient activation is still available for navigator.share.
  function receiptImage(text) {
    if(typeof text!=="string"||!text||text.length>24000)throw Error("receipt size");
    const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
    if(!ctx)throw Error("canvas");
    const width=720,pad=32,lineHeight=32;
    const lines=[];
    for(const [index,paragraph] of text.split("\n").entries()){
      const bold=index===0||paragraph.startsWith("TỔNG CỘNG:")||paragraph==="MẶT HÀNG";
      const font=(bold?"bold ":"")+"24px system-ui, sans-serif";
      ctx.font=font;
      let current="";
      // Wrap even an unbroken long Google Maps URL or SKU.
      for(const char of paragraph){
        if(current && ctx.measureText(current+char).width>width-2*pad){
          lines.push({text:current,font,bold});current="";
        }
        current+=char;
      }
      lines.push({text:current,font,bold});
      if(lines.length>280)throw Error("receipt height");
    }
    canvas.width=width;canvas.height=2*pad+lines.length*lineHeight;
    ctx.fillStyle="#ffffff";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.textBaseline="top";
    lines.forEach((line,i)=>{
      ctx.font=line.font;ctx.fillStyle=line.bold?"#18764c":"#172c21";
      ctx.fillText(line.text,pad,pad+i*lineHeight);
    });
    const data=canvas.toDataURL("image/png");
    if(!data.startsWith("data:image/png;base64,"))throw Error("image");
    const bytes=Uint8Array.from(atob(data.slice(data.indexOf(",")+1)),c=>c.charCodeAt(0));
    return new File([bytes],"tan-do-don-hang.png",{type:"image/png"});
  }
  globalThis.tandoWebShare = async (text,image) => {
    try{
      if(typeof text!=="string"||!text||text.length>24000)return "failed";
      if(!image){
        if(typeof navigator.share!=="function")return "unsupported";
        await navigator.share({title:"Tân Đô — Đơn hàng",text});
        return "shared";
      }
      const file=receiptImage(text);
      if(navigator.share && navigator.canShare?.({files:[file]})){
        await navigator.share({files:[file],title:"Tân Đô — Đơn hàng"});
        return "shared";
      }
      // Download is an explicit user-requested action, not an automatic
      // fallback after a canceled or rejected native share sheet.
      const url=URL.createObjectURL(file);
      const link=document.createElement("a");
      link.href=url;link.download=file.name;document.body.append(link);
      try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
      return "download";
    }catch(error){return error?.name==="AbortError"?"cancelled":"failed";}
  };

  // This hook is called only under the existing cookie/session Web Lock.
  // A stale logout must not unsubscribe a replacement login.
  // Called under the cookie lock immediately before a generation-bound request.
  globalThis.tandoWebPushRegisterAllowed=handle=>{
    const gen=generation(handle),bound=read(bindingKey);
    if(!gen||!active(handle)||(bound&&bound!==gen))return false;
    try{localStorage.setItem(bindingKey,gen);return read(bindingKey)===gen;}catch{return false;}
  };
  globalThis.tandoWebPushCleanup = async (mode,handle) => {
    const gen=generation(handle), bound=read(bindingKey), fence=read(fenceKey);
    const current=!!gen&&(fence==="active:"+gen||fence==="blocked:"+gen);
    if(mode==="logout"&&!current&&bound!==gen)return;
    if(mode==="replace"&&!active(handle))return;
    if(prepared&&(mode==="absent"||mode==="replace"||prepared.handle===handle))prepared=null;
    if(current||mode!=="logout")await clearBadge();
    // The trusted Pages logout handler separately attempts server revocation
    // for the matched generation, even when local binding storage was lost.
    if(mode==="logout"&&bound!==gen&&!current)return;
    if(mode==="replace"&&bound===gen)return;
    if(!navigator.serviceWorker)return;
    try{
      const reg=await bounded(navigator.serviceWorker.getRegistration("/"));
      const sub=reg&&await bounded(reg.pushManager?.getSubscription());
      if(read(bindingKey)!==bound)return;
      if(sub&&!await bounded(sub.unsubscribe()))return;
      if(read(bindingKey)===bound)localStorage.removeItem(bindingKey);
      if(reg?.getNotifications){
        for(const notice of await bounded(reg.getNotifications({tag:"tando-update"})))notice.close();
      }
      if(current||mode!=="logout")await clearBadge();
    }catch{} // Endpoint removal is best effort; push contains no account data.
  };
  globalThis.tandoWebPushSession = async handle => {
    if(active(handle)&&read(bindingKey)!==generation(handle)){
      await globalThis.tandoWebPushCleanup("replace",handle);
    }
  };

  // Fetch configuration and registration before the permission gesture. The
  // public key is not a credential. No permission request occurs here.
  globalThis.tandoWebPushPrepare = async (handle,publicKey) => {
    if(!webPush()||!active(handle)||!/^[A-Za-z0-9_-]{87}$/.test(publicKey))return "unsupported";
    try{
      const key=Uint8Array.from(atob(publicKey.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));
      if(key.length!==65||key[0]!==4)return "unconfigured";
      const reg=await bounded(navigator.serviceWorker.getRegistration("/"));
      if(!reg?.active||!reg.pushManager||!active(handle))return "not_ready";
      // Never reuse a subscription from another login. Serialize cleanup with
      // login/logout and leave no endpoint in storage.
      const ready=await navigator.locks.request("tando-cookie-session-v1",{ifAvailable:true},async lock=>{
        if(!lock||!active(handle))return false;
        const old=await bounded(reg.pushManager.getSubscription());
        const bound=read(bindingKey),gen=generation(handle);
        if(old && bound!==gen){
          if(!await bounded(old.unsubscribe()))return false;
        }
        if(!active(handle))return false;
        if(bound&&bound!==gen&&read(bindingKey)===bound)localStorage.removeItem(bindingKey);
        return active(handle)&&(!read(bindingKey)||read(bindingKey)===gen);
      });
      if(!ready)return "not_ready";
      prepared={handle,reg,key};return "ready";
    }catch{return "not_ready";}
  };

  globalThis.tandoWebPushEnable = async handle => {
    if(!webPush())return "unsupported";
    if(Notification.permission==="denied")return "denied";
    if(enabling||!prepared||prepared.handle!==handle||!active(handle))return "not_ready";
    const {reg,key}=prepared;
    enabling=true;
    try{
      const gen=generation(handle);
      // Subscribe immediately in the tap handler. Only the cookie-locked,
      // current generation may subsequently bind the endpoint to the server.
      const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      if(!active(handle)||(read(bindingKey)&&read(bindingKey)!==gen))return "session_changed";
      const result=JSON.parse(await globalThis.tandoBrowserRequest(
        "/api/v1/me/web-push/register","POST",JSON.stringify({endpoint:sub.endpoint}),handle));
      if(result.status===200&&result.body?.ok===true){
        renewedHandle=handle;nextRenewal=Date.now()+12*60*60*1000;
        return "enabled";
      }
      return "failed";
    }catch(error){return Notification.permission==="denied"?"denied":"failed";}
    finally{enabling=false;}
  };

  // Renew an already opted-in, live subscription from a verified foreground
  // inbox refresh only. Never call subscribe or prompt during renewal.
  globalThis.tandoWebPushRenew = async handle => {
    if(renewing||enabling||!prepared||prepared.handle!==handle||!active(handle)||
        read(bindingKey)!==generation(handle)||Notification.permission!=="granted")return "not_ready";
    if(renewedHandle===handle&&Date.now()<nextRenewal)return "ok";
    renewing=true;
    renewedHandle=handle;nextRenewal=Date.now()+60000;
    try{
      const sub=await bounded(prepared.reg.pushManager.getSubscription());
      if(!sub||!active(handle)||read(bindingKey)!==generation(handle))return "not_ready";
      const result=JSON.parse(await globalThis.tandoBrowserRequest(
        "/api/v1/me/web-push/register","POST",JSON.stringify({endpoint:sub.endpoint}),handle));
      if(result.status!==200||result.body?.ok!==true)return "failed";
      nextRenewal=Date.now()+12*60*60*1000;return "ok";
    }catch{return "failed";}
    finally{renewing=false;}
  };

  globalThis.tandoWebBadge = async (handle,count) => {
    if(!navigator.locks||!Number.isSafeInteger(count)||count<0)return "unsupported";
    try{
      return await navigator.locks.request("tando-cookie-session-v1",{signal:AbortSignal.timeout(5000)},async lock=>{
        if(!lock||!active(handle))return "not_ready";
        if(count===0)await clearBadge();
        else if(navigator.setAppBadge)await bounded(navigator.setAppBadge(Math.min(count,999)),1000);
        return "ok";
      });
    }catch{return "unsupported";}
  };
})();
