// Surfer Agent: frame probe (extension's isolated world, in every Poki frame).
// Only the frame that actually contains the game's WebGL canvas answers the popup.
// It can grab a small preview of the current frame and ask page-hook.js to press keys.
(() => {
  const PREVIEW_W = 192, PREVIEW_H = 108;
  const off = document.createElement("canvas");
  off.width = PREVIEW_W; off.height = PREVIEW_H;
  const octx = off.getContext("2d", { willReadFrequently: true });

  function gameCanvas() {
    const list = [...document.querySelectorAll("canvas")].filter((c) => c.width * c.height >= 200 * 150);
    if (!list.length) return null;
    // prefer WebGL canvases we saw being created, then the biggest
    list.sort((a, b) => (!!b.dataset.surferCtx - !!a.dataset.surferCtx) || (b.width * b.height - a.width * a.height));
    return list[0];
  }

  function probe() {
    const c = gameCanvas();
    if (!c) return null;
    let blank = null, preview = null, error = null;
    try {
      octx.drawImage(c, 0, 0, PREVIEW_W, PREVIEW_H);
      const d = octx.getImageData(0, 0, PREVIEW_W, PREVIEW_H).data;
      // blank = almost no variation across sampled pixels
      let min = 255, max = 0;
      for (let i = 0; i < d.length; i += 4 * 37) {
        const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      blank = max - min < 8;
      preview = off.toDataURL("image/jpeg", 0.7);
    } catch (e) {
      error = String(e && e.message || e);
    }
    return {
      found: true,
      host: location.host,
      isTop: window === window.top,
      size: `${c.width}×${c.height}`,
      ctx: c.dataset.surferCtx || "unknown (created before hook?)",
      blank, preview, error,
    };
  }

  function press(key, holdMs) {
    window.postMessage({ source: "surfer-probe", type: "press", key, holdMs }, location.origin);
  }

  const SEQUENCE = [
    ["ArrowLeft", 0], ["ArrowRight", 600], ["ArrowRight", 1200], ["ArrowLeft", 1800],
    ["ArrowUp", 2600], ["ArrowDown", 3600],
  ];

  // Diagnostics: every frame we run in reports where it is, its canvases and
  // its child frames, straight to the popup (no reply needed).
  function diag() {
    const host = (u) => { try { return new URL(u, location.href).host || u.slice(0, 40); } catch { return String(u).slice(0, 40); } };
    chrome.runtime.sendMessage({
      diag: {
        url: location.href.slice(0, 90),
        isTop: window === window.top,
        canvases: [...document.querySelectorAll("canvas")].map((c) => `${c.width}×${c.height}${c.dataset.surferCtx ? " " + c.dataset.surferCtx : ""}`),
        iframes: [...document.querySelectorAll("iframe")].map((f) => host(f.src || f.getAttribute("src") || "(no src)")),
      },
    }).catch(() => {});
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.cmd) return;
    if (msg.cmd === "diag") { diag(); return; }
    const info = probe();
    if (!info) return; // not the game frame: stay silent so the game frame answers
    if (msg.cmd === "key") press(msg.key, 60);
    if (msg.cmd === "sequence") SEQUENCE.forEach(([k, t]) => setTimeout(() => press(k, 60), t));
    sendResponse(info);
  });
})();
