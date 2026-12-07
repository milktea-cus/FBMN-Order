// Build-only placeholders replaced by package_pwa.py.
// This worker has no runtime API cache and no access to the IndexedDB protocol.
const VERSION = "__TANDO_VERSION__";
const PREFIX = "tando-customer-static-v1-";
const CACHE = PREFIX + VERSION;
const ASSETS = new Map(__TANDO_PRECACHE__);
const ROOT = "/";
const MAX_FILE = 25 * 1024 * 1024;
const MAX_TOTAL = 96 * 1024 * 1024;
const MAX_FILES = 512;

async function verified(path) {
  const expected = ASSETS.get(path);
  if (!expected || expected.size < 1 || expected.size > MAX_FILE) throw Error("invalid asset");
  const response = await fetch(new URL(path, self.location.origin), {
    credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store"
  });
  if (!response.ok || !response.body) throw Error("asset unavailable");
  // Stop reading if the response exceeds its exact build-time size.
  const reader = response.body.getReader();
  const bytes = new Uint8Array(expected.size);
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) throw Error("asset too large");
      bytes.set(value, length);
      length += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (length !== bytes.length) throw Error("asset size mismatch");
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    n => n.toString(16).padStart(2, "0")).join("");
  if (digest !== expected.sha256) throw Error("asset hash mismatch");
  // The network representation may be compressed; never copy its encoding
  // or transfer-length headers onto the verified, decoded bytes.
  return new Response(bytes, {
    headers: {"Content-Type": expected.type, "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"}
  });
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    if (ASSETS.size > MAX_FILES || !ASSETS.has(ROOT) ||
        [...ASSETS.values()].reduce((sum, a) => sum + a.size, 0) > MAX_TOTAL) {
      throw Error("static budget exceeded");
    }
    // VERSION covers the complete input and worker template. Do not delete a
    // valid active cache if the same immutable build is reinstalled.
    const existed = await caches.has(CACHE);
    const cache = await caches.open(CACHE);
    try {
      for (const path of ASSETS.keys()) await cache.put(path, await verified(path));
    } catch (error) {
      // Don't accumulate partial new versions after a failed installation.
      // Preserve a pre-existing same-version cache: it may belong to a
      // still-open client, and every previously written entry is verified.
      if (!existed) await caches.delete(CACHE).catch(() => {});
      throw error;
    }
  })());
});
self.addEventListener("activate", event => {
  // Browser activation waits for old controlled documents to close.
  // No clients.claim() and no skipWaiting(), and no unrelated cache deletion.
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
  })());
});
self.addEventListener("fetch", event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin ||
      url.search || req.headers.has("range")) return;
  // Only the root shell navigation and exact build-generated static paths.
  // /api, auth, uploads, customer data, product images, arbitrary URLs and
  // cross-origin requests always pass through without touching CacheStorage.
  const path = req.mode === "navigate" && (url.pathname === "/" || url.pathname === "/index.html")
    ? ROOT : url.pathname;
  if (path === ROOT && req.mode !== "navigate") return;
  if (!ASSETS.has(path)) return;
  event.respondWith((async () => {
    try {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(path);
      if (hit) return hit;
      // Eviction recovery: only accept bytes for this exact version.
      const fresh = await verified(path);
      try { await cache.put(path, fresh.clone()); } catch (_) {}
      return fresh;
    } catch (_) {
      return new Response("Không mở được bản Tân Đô này. Kiểm tra mạng, đóng tất cả cửa sổ rồi mở lại.", {
        status: 503, headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store"}
      });
    }
  })());
});

// Every push is visible and deliberately generic. No account/order payload is
// consumed, no cached API result, and no silent background network access.
self.addEventListener("push", event => {
  const notice=self.registration.showNotification("Tân Đô Order",{
    body:"Mở Tân Đô để kiểm tra thông báo.",
    tag:"tando-update",
    icon:"/_tando/"+VERSION+"/icons/icon-192.png"
  });
  const signal=(async()=>{
    // A generic badge dot only; exact counts come from the authorized inbox.
    // If logout is holding the cookie lock, do not set a background dot.
    if(self.navigator?.locks&&self.navigator.setAppBadge){
      await self.navigator.locks.request("tando-cookie-session-v1",{ifAvailable:true},async lock=>{
        if(!lock)return;
        let deadline,expired=false;
        try{
          await Promise.race([(async()=>{
            if(await self.registration.pushManager.getSubscription()&&!expired)
              await self.navigator.setAppBadge();
          })(),new Promise(resolve=>{deadline=setTimeout(()=>{expired=true;resolve();},1000);})]);
        }finally{clearTimeout(deadline);}
      });
    }
  })().catch(()=>{});
  const refresh=self.clients.matchAll({type:"window"}).then(clients=>{
    for(const client of clients)client.postMessage("tando-notification-changed");
  }).catch(()=>{});
  event.waitUntil(Promise.all([notice,signal,refresh]));
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const existing=clients.find(client=>{
      const url=new URL(client.url);
      return url.origin===self.location.origin&&url.pathname==="/";
    });
    if(existing)await existing.focus();
    else await self.clients.openWindow(new URL("/",self.location.origin).href);
  })());
});
