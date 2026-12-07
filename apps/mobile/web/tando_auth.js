// No credential access: the browser alone sends/updates the HttpOnly cookie.
// Serialize all cookie-bearing requests across tabs, including login/logout.
globalThis.tandoBrowserRequest = async function(path, method, body, handle) {
  const failure = (status, error) => JSON.stringify({status, body: {error}});
  const match = typeof handle === "string" ? /^web\.([A-Za-z0-9_-]{1,100})\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(handle) : null;
  if (!/^\/api\/v1\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) ||
      !["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method) ||
      (handle != null && (!match || match[0] !== handle))) {
    return failure(400, "invalid_response");
  }
  if (!globalThis.isSecureContext || !navigator.locks) {
    return failure(503, "browser_unsupported");
  }
  const controller = new AbortController();
  const logout = path === "/api/v1/auth/logout" && method === "POST" && !!match;
  const sessionSnapshot = path === "/api/v1/auth/session" && method === "GET";
  const login = path === "/api/v1/auth/login" && method === "POST";
  // A cleanup/snapshot can queue behind a slow login plus bounded local
  // activation and push cleanup. Allow that holder to finish, without
  // bypassing the lock or acknowledging cleanup before it really commits.
  let timer = setTimeout(() => controller.abort(), logout || sessionSnapshot ? 100000 : 30000);
  try {
    return await navigator.locks.request("tando-cookie-session-v1", {signal: controller.signal}, async () => {
      // Always attempt server logout, even if browser storage is unavailable.
      // Fence old tabs before dispatch, try durable cleanup again after the
      // cookie response, and never acknowledge cleanup that did not commit.
      // Separate acquisition from the network deadline for login and the
      // local session snapshot. Logout resets its deadline after local cleanup.
      if (login || sessionSnapshot) {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), login ? 55000 : 30000);
      }
      const purge = async (op,scope) => {
        try {
          const result = JSON.parse(await globalThis.tandoOfflineRequest(op, scope, "", null));
          return result.state === "ok" ? result : null;
        } catch (_) { return null; }
      };
      if(logout){
        // Separate the bounded lock wait/IDB cleanup from the logout fetch
        // deadline. A reachable endpoint gets its full network budget.
        clearTimeout(timer);
        try{globalThis.tandoOfflineFence?.("logout",handle);}catch(_){}
        try{await globalThis.tandoWebPushCleanup?.("logout",handle);}catch(_){}
      }
      if(path==="/api/v1/me/web-push/register" &&
          globalThis.tandoWebPushRegisterAllowed?.(handle)!==true)
        return failure(409,"session_changed");
      const purged=logout?await purge("purge",handle):null;
      if(logout)timer=setTimeout(()=>controller.abort(),30000);
      const headers = {"Accept": "application/json", "X-Tando-Client": "web", "X-Tando-Price-View": "1"};
      if (match) {
        headers["X-Tando-Account"] = match[1];
        headers["X-Tando-Login-Id"] = match[2];
      }
      if (body != null) headers["Content-Type"] = "application/json";
      const response = await fetch(new URL(path, location.origin), {
        method, headers, body: body ?? undefined, signal: controller.signal,
        mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store"
      });
      if (!response.headers.get("content-type")?.toLowerCase().startsWith("application/json") ||
          !response.body) {
        await response.body?.cancel().catch(() => {});
        return failure(503, "invalid_response");
      }
      const limit = path === "/api/v1/me/home" ? 768 * 1024 : 256 * 1024;
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", {fatal: true});
      let text = "", size = 0;
      try {
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) return failure(503, "invalid_response");
          text += decoder.decode(value, {stream: true});
        }
        text += decoder.decode();
        const data = JSON.parse(text);
        if (!data || typeof data !== "object" || Array.isArray(data)) return failure(503, "invalid_response");
        // IDB scope changes share the cookie request lock.
        try {
          if (response.ok && (path === "/api/v1/auth/login" || path === "/api/v1/me") && typeof data.session === "string"){
            await globalThis.tandoOfflineRequest?.("activate", data.session, "", null);
            await globalThis.tandoWebPushSession?.(data.session);
          }
        } catch (_) {}
        if(response.ok&&logout&&data.ok===true){
          const absent=data.outcome==="expired"||data.outcome==="absent";
          let cleaned=purged??await purge("purge",handle);
          if(absent){
            try{globalThis.tandoOfflineFence?.("absent",null);}catch(_){}
            try{await globalThis.tandoWebPushCleanup?.("absent",null);}catch(_){}
            // A bound purge intentionally preserves mismatched data before
            // knowing whether a newer cookie exists. Once the edge confirms
            // absence, there is no replacement session to protect.
            if(cleaned?.value==="different_scope")cleaned=await purge("purgeAbsent",null);
          }
          if(!cleaned)return failure(503,"offline_cleanup_pending");
        }
        // Recover orphaned records if the cookie disappeared independently
        // (expiry, older browser build, cleared cookie, or lost tab marker).
        // This is safe only under the cookie lock after the edge confirms
        // absence. Normal login can still work if IDB is unavailable; explicit
        // device clear must check this result before acknowledging cleanup.
        if (response.ok && path === "/api/v1/auth/session" && data.session === null) {
          try{globalThis.tandoOfflineFence?.("absent",null);}catch(_){}
          try{await globalThis.tandoWebPushCleanup?.("absent",null);}catch(_){}
          data.offlineCleanupConfirmed = !!await purge("purgeAbsent",null);
        }
        return JSON.stringify({status: response.status, body: data});
      } finally {
        await reader.cancel().catch(() => {});
      }
    });
  } catch (_) {
    return failure(503, "unavailable");
  } finally {
    clearTimeout(timer);
  }
};
