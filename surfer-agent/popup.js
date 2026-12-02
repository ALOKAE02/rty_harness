// Surfer Agent popup: Take over / Stop, live view with lane overlay,
// calibration sliders (saved), run memory, diagnostics. textContent only.
const $ = (id) => document.getElementById(id);
let tabId = null;

const SLIDERS = [
  ["vpY", "Horizon height", 0.1, 0.6, 0.01],
  ["vpX", "Horizon left/right", 0.3, 0.7, 0.01],
  ["bottomY", "Runner's feet", 0.6, 1.0, 0.01],
  ["spread", "Lane spacing", 0.1, 0.6, 0.01],
  ["height", "Runner height", 0.2, 0.8, 0.01],
  ["near", "Look from", 0.1, 0.8, 0.01],
  ["far", "Look to", 0.3, 0.95, 0.01],
  ["sens", "Sensitivity", 0, 1, 0.05],
];

let cfg = loadCfg();
let dirty = false, synced = false;
function loadCfg() {
  try { return { ...SurferVision.DEFAULT_CFG, ...JSON.parse(localStorage.getItem("cfg") || "{}") }; }
  catch { return { ...SurferVision.DEFAULT_CFG }; }
}
function saveCfg() { try { localStorage.setItem("cfg", JSON.stringify(cfg)); } catch { /* fine */ } }

function buildSliders() {
  const host = $("sliders");
  host.replaceChildren();
  for (const [key, label, min, max, step] of SLIDERS) {
    const row = document.createElement("label");
    row.className = "slider";
    const name = document.createElement("span"); name.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { type: "range", min, max, step, value: cfg[key] });
    const val = document.createElement("span"); val.textContent = (+cfg[key]).toFixed(2);
    input.oninput = () => { cfg[key] = +input.value; val.textContent = (+input.value).toFixed(2); saveCfg(); dirty = true; };
    row.append(name, input, val);
    host.append(row);
  }
}

async function send(msg) {
  if (tabId === null) return null;
  const out = dirty ? { ...msg, cfg } : msg; dirty = false;
  try { return await chrome.tabs.sendMessage(tabId, out); }
  catch { return null; }
}

function render(r) {
  if (!r) {
    $("status").textContent = "No game found. Open the runner game on poki.com, let it load (reload once), then reopen this.";
    $("status").className = "bad";
    $("take").disabled = true; $("stop").disabled = true;
    return;
  }
  if (r.error) { $("status").textContent = "Can't read the game frame: " + r.error; $("status").className = "bad"; }
  else if (r.running) { $("status").textContent = `● Agent is playing (lane ${["left", "middle", "right"][r.lane]})`; $("status").className = "ai"; }
  else { $("status").textContent = "✓ Game found. You're in control."; $("status").className = "ok"; }
  $("take").disabled = r.running;
  $("stop").disabled = !r.running;
  if (r.preview) $("preview").src = r.preview;
  if (r.cfg && !synced) { cfg = { ...cfg, ...r.cfg }; synced = true; buildSliders(); }
  if (r.running && r.mode === "learn") { $("status").textContent = `● Learning on repeat (lane ${["left", "middle", "right"][r.lane]})`; $("status").className = "ai"; }
  const c = r.coach || {};
  $("coach").textContent = [
    `labels from AI: ${c.labels || 0}${c.calibrated ? " · calibrated" : ""}${r.repeat ? " · repeat on" : ""}`,
    c.lastLabel ? `AI sees → L: ${c.lastLabel.left}, M: ${c.lastLabel.middle}, R: ${c.lastLabel.right}` : "",
    c.advice ? `AI coach: ${c.advice}` : "",
    c.trained ? `trained: ${Math.round(c.trained.acc * 100)}% agreement on ${c.trained.frames} frames` : "",
    c.error ? `⚠ ${c.error}` : "",
  ].filter(Boolean).join("\n");
  (r.lanes || []).forEach((l, i) => {
    const bar = $("b" + i);
    bar.style.width = Math.min(100, Math.round(l.danger * 200)) + "%";
    bar.style.background = l.nearest ? (l.nearest.kind === "block" ? "#ff3b30" : l.nearest.kind === "low" ? "#ffcc00" : "#5ac8fa") : "#3fb950";
  });
  $("why").textContent = r.lastWhy || "-";
  $("runsec").textContent = r.runSeconds !== null ? r.runSeconds + " s" : "-";
}

async function renderMemory() {
  try {
    const { runs = [] } = await chrome.storage.local.get("runs");
    $("runs").textContent = runs.length;
    if (!runs.length) return;
    const best = runs.reduce((a, b) => (b.seconds > a.seconds ? b : a));
    const last = runs[runs.length - 1];
    $("best").textContent = best.seconds + " s";
    $("last").textContent = `${last.seconds} s · ${last.reason}`;
  } catch { /* fine */ }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  buildSliders();

  $("take").onclick = async () => render(await send({ cmd: "start" }));
  $("stop").onclick = async () => { render(await send({ cmd: "stop" })); setTimeout(renderMemory, 300); };
  $("learn").onclick = async () => render(await send({ cmd: "learn" }));
  $("calib").onclick = async () => { $("coach").textContent = "Asking the vision model to calibrate…"; render(await send({ cmd: "calibrate" })); synced = false; };
  $("trainbtn").onclick = async () => render(await send({ cmd: "train" }));
  $("reset").onclick = () => { cfg = { ...SurferVision.DEFAULT_CFG }; saveCfg(); buildSliders(); };

  // diagnostics from every frame
  const frames = new Map();
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || !msg.diag || !sender.tab || sender.tab.id !== tabId) return;
    frames.set(sender.frameId, msg.diag);
    $("diag").textContent = [...frames.entries()].sort((a, b) => a[0] - b[0]).map(([id, d]) =>
      `#${id} ${d.isTop ? "TOP " : ""}${d.url}\n   canvases: ${d.canvases.join(", ") || "none"}\n   iframes: ${d.iframes.join(", ") || "none"}`).join("\n");
  });
  if (tabId !== null) chrome.tabs.sendMessage(tabId, { cmd: "diag" }).catch(() => {});

  const tick = async () => render(await send({ cmd: "status" }));
  await tick();
  renderMemory();
  setInterval(tick, 250);
  setInterval(renderMemory, 2000);
}

init();
