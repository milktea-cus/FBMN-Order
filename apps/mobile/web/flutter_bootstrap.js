{{flutter_js}}
{{flutter_build_config}}

const tandoBase = new URL(
  document.querySelector('meta[name="tando-asset-base"]').content, location.href
).href;
const tandoConfig = {
  entrypointBaseUrl: tandoBase,
  assetBase: tandoBase,
  canvasKitBaseUrl: tandoBase + "canvaskit/",
  // Flutter 3.35.7 clears the host element during initialization.
  // Keep the splash and its error message outside that element.
  hostElement: document.getElementById("tando-flutter")
};
const tandoEntrypoint = new URL("main.dart.js", tandoBase).href;
function tandoBootFailed() {
  if (document.documentElement.dataset.tandoReady === "true") return;
  document.getElementById("tando-load-error").hidden = false;
}
function tandoEntrypointError(event) {
  if (event.target instanceof HTMLScriptElement && event.target.src === tandoEntrypoint) {
    tandoBootFailed();
  }
}
// The Flutter callback loader doesn't reject its load promise if the injected
// entrypoint script fails to download. Observe resource errors in capture phase.
window.addEventListener("error", tandoEntrypointError, true);
_flutter.loader.load({
  config: tandoConfig,
  onEntrypointLoaded: async engine => {
    try {
      const app = await engine.initializeEngine(tandoConfig);
      await app.runApp();
      document.getElementById("tando-splash").hidden = true;
      document.documentElement.dataset.tandoReady = "true";
      window.removeEventListener("error", tandoEntrypointError, true);
    } catch (_) { tandoBootFailed(); }
  }
}).catch(tandoBootFailed);
