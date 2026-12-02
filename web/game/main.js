// Blockfall browser game: rendering, keyboard, UI. Exposes window.blockfall (contract v1, see PLAN.md).
import { createEngine, PIECES, TYPES, TYPE_INDEX, WIDTH, HEIGHT } from "./engine.js";

const CELL = 30;
const COLORS = [null, "#f472b6", "#5eead4", "#fbbf24", "#a3e635", "#fb7185", "#818cf8", "#38bdf8"]; // by TYPE_INDEX
const $ = (id) => document.getElementById(id);

const engine = createEngine({ autoStart: false });
let agentActive = false;
let last = 0, acc = 0;

// ---------------- contract ----------------
const blockfall = {
  version: "1",
  pieces: PIECES,
  getState: () => engine.getState(),
  input(action) {
    const ok = engine.input(action);
    if (ok) draw();
    return ok;
  },
  start(opts) { engine.start(opts || {}); acc = 0; ui(); draw(); },
  reset() { engine.reset(); acc = 0; ui(); draw(); },
  pause() { engine.pause(); ui(); draw(); },
  resume() { engine.resume(); ui(); draw(); },
  on: (name, cb) => engine.on(name, cb),
  setAgentActive(on) {
    agentActive = !!on;
    $("ai-badge").hidden = !agentActive;
    document.body.classList.toggle("ai-on", agentActive);
    ui();
  },
  createEngine: (opts) => createEngine(opts), // headless engine for the tuner
};
window.blockfall = blockfall;

// ---------------- rendering ----------------
const cv = $("board"), g = cv.getContext("2d");
const nx = $("next"), ng = nx.getContext("2d");

function tile(ctx, x, y, size, color, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x + 1.5, y + 1.5, size - 3, size - 3, 6);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  ctx.fillRect(x + 5, y + 4, size - 10, 3);
  ctx.globalAlpha = 1;
}

function draw() {
  const s = engine.getState();
  g.clearRect(0, 0, cv.width, cv.height);
  g.strokeStyle = "rgba(255,255,255,0.05)";
  g.lineWidth = 1;
  for (let x = 1; x < WIDTH; x++) { g.beginPath(); g.moveTo(x * CELL, 0); g.lineTo(x * CELL, HEIGHT * CELL); g.stroke(); }
  for (let y = 1; y < HEIGHT; y++) { g.beginPath(); g.moveTo(0, y * CELL); g.lineTo(WIDTH * CELL, y * CELL); g.stroke(); }
  s.board.forEach((row, y) => row.forEach((v, x) => { if (v) tile(g, x * CELL, y * CELL, CELL, COLORS[v]); }));
  if (s.piece && s.status !== "over") {
    const gy = engine.ghostY();
    const cells = PIECES[s.piece.type][s.piece.rotation], col = COLORS[TYPE_INDEX[s.piece.type]];
    for (const [dx, dy] of cells) tile(g, (s.piece.x + dx) * CELL, (gy + dy) * CELL, CELL, col, 0.2);
    for (const [dx, dy] of cells) tile(g, (s.piece.x + dx) * CELL, (s.piece.y + dy) * CELL, CELL, col);
  }
  // overlay
  const msg = { ready: ["BLOCKFALL", "Press Enter to start"], paused: ["PAUSED", "Press P to resume"],
                over: ["GAME OVER", `Score ${s.score} · Enter to play again`] }[s.status];
  if (msg) {
    g.fillStyle = "rgba(10,12,22,0.72)"; g.fillRect(0, 0, cv.width, cv.height);
    g.fillStyle = "#fff"; g.textAlign = "center";
    g.font = "700 30px system-ui, sans-serif"; g.fillText(msg[0], cv.width / 2, cv.height / 2 - 8);
    g.font = "15px system-ui, sans-serif"; g.fillStyle = "#c7cbe0"; g.fillText(msg[1], cv.width / 2, cv.height / 2 + 22);
  }
  // next queue
  ng.clearRect(0, 0, nx.width, nx.height);
  s.next.slice(0, 3).forEach((t, i) => {
    const cells = PIECES[t][0], sz = 20;
    const minx = Math.min(...cells.map((c) => c[0])), maxx = Math.max(...cells.map((c) => c[0]));
    const miny = Math.min(...cells.map((c) => c[1]));
    const ox = (nx.width - (maxx - minx + 1) * sz) / 2 - minx * sz;
    for (const [dx, dy] of cells) tile(ng, ox + dx * sz, 16 + i * 62 + (dy - miny) * sz, sz, COLORS[TYPE_INDEX[t]]);
  });
}

function ui() {
  const s = engine.getState();
  $("score").textContent = s.score.toLocaleString();
  $("lines").textContent = s.lines;
  $("level").textContent = s.level;
  const playing = s.status === "playing" || s.status === "paused";
  $("btn-start").textContent = playing ? "Restart" : "Play yourself";
  $("btn-ai").hidden = agentActive;
  $("btn-stop-ai").hidden = !agentActive;
}

// ---------------- gravity loop ----------------
const interval = (level) => Math.max(90, 800 - (level - 1) * 65);
function frame(t) {
  const dt = Math.min(t - last, 250); last = t;
  const s = engine.getState();
  if (s.status === "playing") {
    acc += dt;
    const iv = interval(s.level);
    while (acc >= iv) { acc -= iv; engine.tick(); }
    ui(); draw();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame((t) => { last = t; frame(t); });

blockfall.on("gameover", (r) => {
  blockfall.setAgentActive(false); // hand control back to the human
  ui(); draw();
  window.dispatchEvent(new CustomEvent("blockfall:gameover", { detail: r }));
});

// ---------------- keyboard ----------------
const KEYS = { ArrowLeft: "left", ArrowRight: "right", ArrowDown: "soft_drop", ArrowUp: "rotate_cw",
               x: "rotate_cw", X: "rotate_cw", z: "rotate_ccw", Z: "rotate_ccw", " ": "hard_drop" };
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (agentActive) {
      window.dispatchEvent(new CustomEvent("blockfall:stop-agent"));
      blockfall.setAgentActive(false);
    }
    return;
  }
  if (agentActive) return; // human game keys are ignored while the AI plays
  const s = engine.getState();
  if (e.key === "Enter" || (e.key === " " && (s.status === "ready" || s.status === "over"))) {
    if (s.status === "ready" || s.status === "over") { blockfall.start(); e.preventDefault(); }
    return;
  }
  if (e.key === "p" || e.key === "P") { s.status === "paused" ? blockfall.resume() : blockfall.pause(); return; }
  const action = KEYS[e.key];
  if (action) { e.preventDefault(); if (!e.repeat || action !== "hard_drop") blockfall.input(action); }
});

// ---------------- buttons + AI hookup ----------------
let runnerApi = null;
const msg = (t) => { $("agent-msg").textContent = t || ""; };

$("btn-start").onclick = () => { blockfall.start(); $("btn-start").blur(); };
$("btn-ai").onclick = async () => {
  msg("");
  try {
    if (!runnerApi) {
      const mod = await import("../agent/runner.js");
      runnerApi = mod.default && mod.default.start ? mod.default : mod;
    }
  } catch (err) {
    msg("The AI agent isn't available yet (web/agent/runner.js failed to load).");
    console.error(err);
    return;
  }
  if (engine.getState().status !== "playing") blockfall.start();
  blockfall.setAgentActive(true);
  runnerApi.start();
};
$("btn-stop-ai").onclick = () => {
  if (runnerApi) runnerApi.stop();
  window.dispatchEvent(new CustomEvent("blockfall:stop-agent"));
  blockfall.setAgentActive(false);
};
window.addEventListener("blockfall:stop-agent", () => blockfall.setAgentActive(false));

ui(); draw();
