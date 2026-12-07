import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";

const source = await readFile(new URL("../../apps/mobile/web/tando_pwa.js", import.meta.url), "utf8");

function fixture({supported = true} = {}) {
  const window = new EventTarget();
  const viewport = Object.assign(new EventTarget(), {height: 648, offsetTop: 0, scale: 1});
  if (supported) window.visualViewport = viewport;
  const rect = {top: 48, height: 600};
  const host = {getBoundingClientRect: () => ({...rect})};
  const frames = new Map();
  let next = 0, observer, disconnected = false;
  class ResizeObserver {
    constructor(callback) { observer = callback; }
    observe(element) { assert.equal(element, host); }
    disconnect() { disconnected = true; }
  }
  runInNewContext(source, {
    window, navigator: {standalone: false},
    document: {
      querySelector: () => ({content: "./"}),
      getElementById: id => id === "tando-flutter" ? host : {hidden: false},
    },
    matchMedia: () => ({matches: false, addEventListener() {}}),
    requestAnimationFrame: callback => { frames.set(++next, callback); return next; },
    cancelAnimationFrame: id => frames.delete(id),
    ResizeObserver,
  });
  const flush = () => { const ready = [...frames.values()]; frames.clear(); ready.forEach(f => f()); };
  return {window, viewport, rect, frames, flush,
    hostResize: () => observer?.(), disconnected: () => disconnected};
}

test("auth viewport accounts for keyboard, Safari pan, shell banners and restoration without changing zoom", () => {
  const f = fixture(), seen = [];
  const listener = (top, bottom) => seen.push([top, bottom]);
  f.window.tandoWatchAuthViewport(listener);
  f.flush();
  assert.deepEqual(seen.at(-1), [0, 600]);
  f.viewport.height = 280;
  f.viewport.dispatchEvent(new Event("resize"));
  f.viewport.dispatchEvent(new Event("scroll"));
  assert.equal(f.frames.size, 1);
  f.flush();
  assert.deepEqual(seen.at(-1), [0, 232]);
  f.viewport.offsetTop = 90;
  f.viewport.dispatchEvent(new Event("scroll"));
  f.flush();
  assert.deepEqual(seen.at(-1), [42, 322]);
  f.viewport.scale = 2;
  f.viewport.dispatchEvent(new Event("resize"));
  f.flush();
  assert.deepEqual(seen.at(-1), [0, 600]);
  f.viewport.scale = 1;
  f.viewport.offsetTop = 0;
  f.viewport.height = 648;
  f.rect.top = 88;
  f.rect.height = 560;
  f.hostResize();
  f.flush();
  assert.deepEqual(seen.at(-1), [0, 560]);
  f.viewport.dispatchEvent(new Event("resize"));
  f.window.tandoUnwatchAuthViewport(listener);
  assert.equal(f.disconnected(), true);
  assert.equal(f.frames.size, 0);
  f.viewport.dispatchEvent(new Event("scroll"));
  f.window.dispatchEvent(new Event("resize"));
  f.flush();
  assert.equal(f.frames.size, 0);
  assert.deepEqual(seen.at(-1), [0, 560]);
});

test("without VisualViewport the shell retains its normal fallback layout", () => {
  const f = fixture({supported: false});
  const listener = () => assert.fail("unexpected viewport measurement");
  f.window.tandoWatchAuthViewport(listener);
  f.flush();
  f.window.tandoUnwatchAuthViewport(listener);
  assert.equal(f.frames.size, 0);
});
