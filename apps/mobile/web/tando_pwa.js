(() => {
  const base = document.querySelector('meta[name="tando-asset-base"]').content;
  const install = document.getElementById("tando-install");
  const update = document.getElementById("tando-update");
  const standalone = matchMedia("(display-mode: standalone)");
  const refreshInstall = () => {
    install.hidden = standalone.matches || navigator.standalone === true;
  };
  refreshInstall();
  standalone.addEventListener?.("change", refreshInstall);
  // Flutter 3.35's embedded mobile view preserves its old physical size
  // while editing and reports zero keyboard insets. Report the actual visible
  // host rectangle to the signed-out Flutter form; do not resize the canvas
  // or alter the authenticated screens, safe areas, or browser zoom.
  const viewport = window.visualViewport;
  const host = document.getElementById("tando-flutter");
  const viewportWatches = new Map();
  window.tandoWatchAuthViewport = listener => {
    if (!viewport || !host || viewportWatches.has(listener)) return;
    let pending = null;
    let previous = null;
    const measure = () => {
      pending = null;
      const rect = host.getBoundingClientRect();
      if (!Number.isFinite(rect.height) || rect.height <= 0) return;
      let top = 0, bottom = rect.height;
      // Do not fight intentional pinch zoom or horizontal/vertical panning.
      if (Math.abs(viewport.scale - 1) < 0.01 &&
          Number.isFinite(viewport.offsetTop) && Number.isFinite(viewport.height)) {
        top = Math.max(0, Math.min(rect.height, viewport.offsetTop - rect.top));
        bottom = Math.max(top, Math.min(rect.height, viewport.offsetTop + viewport.height - rect.top));
      }
      if (previous && previous[0] === top && previous[1] === bottom) return;
      previous = [top, bottom];
      listener(top, bottom);
    };
    const schedule = () => {
      if (pending === null) pending = requestAnimationFrame(measure);
    };
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    observer?.observe(host);
    viewportWatches.set(listener, () => {
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (pending !== null) cancelAnimationFrame(pending);
    });
    schedule();
  };
  window.tandoUnwatchAuthViewport = listener => {
    viewportWatches.get(listener)?.();
    viewportWatches.delete(listener);
  };

  // The raw Flutter development build deliberately has no registered worker.
  if (!/^\/_tando\/[a-f0-9]{64}\/$/.test(base) ||
      !isSecureContext || !("serviceWorker" in navigator)) return;

  navigator.serviceWorker.register("/tando-sw.js", {
    scope: "/", updateViaCache: "none"
  }).then(reg => {
    const showWaiting = () => {
      if (reg.waiting && navigator.serviceWorker.controller) update.hidden = false;
    };
    const watch = worker => {
      if (worker) worker.addEventListener("statechange", showWaiting);
    };
    showWaiting();
    watch(reg.installing);
    reg.addEventListener("updatefound", () => watch(reg.installing));
    // Only ask the browser to check. Never reload, skipWaiting, or activate
    // a new application in the middle of a customer's draft/checkout.
    let last = 0;
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 60000) return;
      last = Date.now();
      reg.update().then(showWaiting).catch(() => {});
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
  }).catch(() => {
    // A quota/policy/connection failure does not block normal online use.
  });
})();
