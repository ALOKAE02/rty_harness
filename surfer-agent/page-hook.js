// Surfer Agent: page hook (runs in the page's own JS world, before the game loads).
//
// 1. Forces preserveDrawingBuffer on WebGL contexts so the agent can read
//    frames (otherwise WebGL canvases often read back as blank).
// 2. Sends synthetic arrow/space key events when frame-probe.js asks.
//    This must happen in the page's world so legacy fields (keyCode/which)
//    are visible to the game's own listeners.
(() => {
  if (window.__surferHook) return;
  window.__surferHook = true;

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
      attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
      try { this.dataset.surferCtx = type; } catch { /* detached canvas */ }
    }
    return origGetContext.call(this, type, attrs);
  };

  const KEYS = {
    ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
    ArrowUp: { code: "ArrowUp", keyCode: 38 },
    ArrowRight: { code: "ArrowRight", keyCode: 39 },
    ArrowDown: { code: "ArrowDown", keyCode: 40 },
    " ": { code: "Space", keyCode: 32 },
  };

  function fire(type, key, target) {
    const k = KEYS[key];
    const ev = new KeyboardEvent(type, {
      key, code: k.code, bubbles: true, cancelable: true, composed: true, view: window,
    });
    Object.defineProperty(ev, "keyCode", { get: () => k.keyCode });
    Object.defineProperty(ev, "which", { get: () => k.keyCode });
    target.dispatchEvent(ev);
  }

  function press(key, holdMs = 60) {
    if (!KEYS[key]) return;
    // the biggest canvas is the game; events bubble from it to document and window
    const canvases = [...document.querySelectorAll("canvas")];
    const target = canvases.sort((a, b) => b.width * b.height - a.width * a.height)[0] || document.body || document;
    fire("keydown", key, target);
    setTimeout(() => fire("keyup", key, target), holdMs);
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.source !== "surfer-probe" || e.data.type !== "press") return;
    press(e.data.key, e.data.holdMs);
  });
})();
