// Surfer Agent step 1 popup: polls the game frame for a preview, sends test keys.
const $ = (id) => document.getElementById(id);
let tabId = null;

async function send(msg) {
  if (tabId === null) return null;
  try { return await chrome.tabs.sendMessage(tabId, msg); }
  catch { return null; } // no content script / no game frame answered
}

function render(r) {
  if (!r) {
    $("status").textContent = "No game found. Open Subway Surfers on poki.com, let it load, then reopen this.";
    $("status").className = "bad";
    return;
  }
  $("host").textContent = r.host + (r.isTop ? " (top page)" : " (game frame)");
  $("size").textContent = r.size;
  $("ctx").textContent = r.ctx;
  if (r.error) {
    $("status").textContent = "Found the canvas but can't read it: " + r.error;
    $("status").className = "bad";
  } else if (r.blank) {
    $("status").textContent = "Found the canvas, but frames read as blank. Reload the game page with the extension on.";
    $("status").className = "bad";
  } else {
    $("status").textContent = "✓ Seeing the game (preview below updates live)";
    $("status").className = "ok";
  }
  if (r.preview) $("preview").src = r.preview;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;

  document.querySelectorAll("[data-key]").forEach((b) => {
    b.onclick = async () => {
      const r = await send({ cmd: "key", key: b.dataset.key });
      $("keymsg").textContent = r ? `Sent ${b.dataset.key}. Did the runner move?` : "No game frame to send keys to.";
    };
  });
  $("seq").onclick = async () => {
    const r = await send({ cmd: "sequence" });
    $("keymsg").textContent = r ? "Sequence sent over ~4 s. Watch the runner: left, right, right, left, jump, roll." : "No game frame to send keys to.";
  };

  // diagnostics: collect a report from every frame our scripts run in
  const frames = new Map();
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || !msg.diag || !sender.tab || sender.tab.id !== tabId) return;
    frames.set(sender.frameId, msg.diag);
    const rows = [...frames.entries()].sort((a, b) => a[0] - b[0]).map(([id, d]) =>
      `#${id} ${d.isTop ? "TOP " : ""}${d.url}\n   canvases: ${d.canvases.join(", ") || "none"}\n   iframes: ${d.iframes.join(", ") || "none"}`);
    $("diag").textContent = rows.join("\n");
    $("diag").style.whiteSpace = "pre-wrap";
  });
  const askDiag = () => { if (tabId !== null) chrome.tabs.sendMessage(tabId, { cmd: "diag" }).catch(() => {}); };
  askDiag();
  setInterval(askDiag, 2000);
  setTimeout(() => { if (!frames.size) $("diag").textContent = "No frames answered: the extension isn't running on this page. Reload the page."; }, 1500);

  const tick = async () => render(await send({ cmd: "probe" }));
  await tick();
  setInterval(tick, 400);
}

init();
