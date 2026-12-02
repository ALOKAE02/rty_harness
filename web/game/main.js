// Blockfall browser game: rendering, input, juice, UI. Exposes window.blockfall (contract v1, see PLAN.md).
import { createEngine, PIECES, TYPE_INDEX, WIDTH, HEIGHT } from "./engine.js";
import { audio, sfx, Particles } from "./fx.js";

const CELL = 48; // internal canvas px per cell (CSS scales it)
// 1984-style green phosphor: one hue, brightness does the work
const GREEN = { hi: "#9dffb0", mid: "#33ff66", lo: "#1c9c40", dim: "#0f5a26" };
const AMBER = { hi: "#ffe29a", mid: "#ffb000", lo: "#b87800", dim: "#6b4600" };
const theme = () => (agentActive ? AMBER : GREEN);
const $ = (id) => document.getElementById(id);

const engine = createEngine({ autoStart: false });
const fx = new Particles();
let agentActive = false;
let acc = 0, last = 0;
let best = Number(localStorage.getItem("blockfall.best") || 0);
let combo = -1, shownScore = 0, prevLevel = 1, flashRows = [], flashT = 0, shakeT = 0;

// ---------------- contract (frozen v1) ----------------
const blockfall = {
  version: "1",
  pieces: PIECES,
  getState: () => engine.getState(),
  input(action) {
    const s = engine.getState();
    const before = s.piece && action === "hard_drop" ? { ...s.piece } : null;
    const ok = engine.input(action);
    if (ok) onInput(action, before);
    return ok;
  },
  start(opts) { audio.unlock(); engine.start(opts || {}); acc = 0; combo = -1; shownScore = 0; prevLevel = 1; flashRows = []; sfx.start(); ui(); },
  reset() { engine.reset(); acc = 0; combo = -1; ui(); },
  pause() { engine.pause(); ui(); },
  resume() { engine.resume(); ui(); },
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

// ---------------- helpers ----------------
const cv = $("board"), g = cv.getContext("2d");
const nx = $("next"), ng = nx.getContext("2d");
const wrap = $("board-wrap");

function popup(text, cls = "") {
  wrap.querySelectorAll(".popup." + (cls || "line")).forEach((e) => e.remove());
  const d = document.createElement("div");
  d.className = "popup " + (cls || "line"); d.textContent = text;
  wrap.appendChild(d); setTimeout(() => d.remove(), 1100);
}
function shake(level) {
  wrap.classList.remove("shake1", "shake2"); void wrap.offsetWidth;
  wrap.classList.add(level > 1 ? "shake2" : "shake1");
}
const colorOf = () => theme().mid;

function onInput(action, before) {
  if (action === "left" || action === "right") sfx.move();
  else if (action === "rotate_cw" || action === "rotate_ccw") sfx.rotate();
  else if (action === "soft_drop") sfx.soft();
  else if (action === "hard_drop" && before) {
    sfx.drop(); shake(1);
    const idx = TYPE_INDEX[before.type];
    for (const [dx] of PIECES[before.type][before.rotation]) {
      fx.streak((before.x + dx + 0.5) * CELL, before.y * CELL, (before.y + 6) * CELL, colorOf(idx));
    }
  }
}

// ---------------- game events -> juice ----------------
blockfall.on("lock", () => {
  // the engine emits 'lock' before it removes full rows, so we can see which rows are about to clear
  const s = engine.getState();
  const full = [];
  s.board.forEach((row, y) => { if (row.every((v) => v)) full.push(y); });
  if (!full.length) { combo = -1; return; }
  combo++;
  flashRows = full; flashT = 0.28;
  full.forEach((y) => s.board[y].forEach((v, x) => fx.burst((x + 0.5) * CELL, (y + 0.5) * CELL, colorOf(v), 3 + full.length * 2, 0.8 + full.length * 0.2)));
  sfx.clear(full.length); shake(full.length >= 3 ? 2 : 1);
  popup(["", "SINGLE", "DOUBLE", "TRIPLE", "** QUAD **"][full.length], full.length === 4 ? "quad" : "");
  if (combo >= 1) { const c = combo; sfx.combo(c); setTimeout(() => popup(`COMBO x${c + 1}`, "combo"), 220); }
});
blockfall.on("lines", () => {
  const lvl = engine.getState().level;
  if (lvl > prevLevel) { prevLevel = lvl; sfx.level(); popup(`LEVEL ${lvl}`, "level"); }
});
blockfall.on("gameover", (r) => {
  sfx.over(); shake(2);
  if (r.score > best) { best = r.score; localStorage.setItem("blockfall.best", String(best)); $("over-best").hidden = false; }
  else $("over-best").hidden = true;
  blockfall.setAgentActive(false); // hand control back to the human
  ui();
  window.dispatchEvent(new CustomEvent("blockfall:gameover", { detail: r }));
});

// ---------------- rendering ----------------
// a block is a pair of brackets "[]", like the original terminal version
function tile(ctx, x, y, size, _v, alpha = 1, glow = 12, tone = "mid") {
  const c = theme()[tone], m = size * 0.1, t = Math.max(3, size * 0.1), w = size * 0.26;
  ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = c; ctx.lineWidth = t; ctx.lineCap = "square";
  ctx.shadowColor = c; ctx.shadowBlur = glow;
  const top = y + m + 2, bot = y + size - m - 2;
  ctx.beginPath();
  ctx.moveTo(x + m + w, top); ctx.lineTo(x + m, top); ctx.lineTo(x + m, bot); ctx.lineTo(x + m + w, bot);
  ctx.moveTo(x + size - m - w, top); ctx.lineTo(x + size - m, top); ctx.lineTo(x + size - m, bot); ctx.lineTo(x + size - m - w, bot);
  ctx.stroke();
  ctx.restore();
}

function draw(dt) {
  const s = engine.getState();
  g.clearRect(0, 0, cv.width, cv.height);
  // faint phosphor dots at cell centres
  g.fillStyle = "rgba(80,255,120,.16)";
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) g.fillRect((x + .5) * CELL - 1.5, (y + .5) * CELL - 1.5, 3, 3);
  s.board.forEach((row, y) => row.forEach((v, x) => { if (v) tile(g, x * CELL, y * CELL, CELL, v, 1, 8, "lo"); }));
  if (s.piece && s.status !== "over") {
    const gy = engine.ghostY(), idx = TYPE_INDEX[s.piece.type], cells = PIECES[s.piece.type][s.piece.rotation];
    if (gy > s.piece.y) { // ghost: dim brackets where the piece will land
      for (const [dx, dy] of cells) tile(g, (s.piece.x + dx) * CELL, (gy + dy) * CELL, CELL, idx, 0.45, 0, "dim");
    }
    for (const [dx, dy] of cells) tile(g, (s.piece.x + dx) * CELL, (s.piece.y + dy) * CELL, CELL, idx, 1, 20, "hi");
  }
  if (flashT > 0) { // line-clear flash (rows are already gone from the board; this is a lingering sweep)
    const a = flashT / 0.28;
    flashRows.forEach((y) => { g.globalAlpha = 0.8 * a; g.fillStyle = theme().hi; g.fillRect(0, y * CELL, WIDTH * CELL, CELL); g.globalAlpha = 1; });
  }
  fx.draw(g);
  // next queue
  ng.clearRect(0, 0, nx.width, nx.height);
  s.next.slice(0, 3).forEach((t, i) => {
    const cells = PIECES[t][0], sz = 30, idx = TYPE_INDEX[t];
    const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
    const w = (Math.max(...xs) - Math.min(...xs) + 1) * sz;
    const ox = (nx.width - w) / 2 - Math.min(...xs) * sz, oy = 14 + i * 84 - Math.min(...ys) * sz;
    for (const [dx, dy] of cells) tile(ng, ox + dx * sz, oy + dy * sz, sz, idx, i === 0 ? 1 : 0.6, 6, i === 0 ? "hi" : "mid");
  });
}

// ---------------- UI ----------------
function ui() {
  const s = engine.getState();
  $("lines").textContent = s.lines;
  $("level").textContent = s.level;
  $("best").textContent = Math.max(best, s.score).toLocaleString();
  $("lvlbar").style.width = `${(s.lines % 10) * 10}%`;
  $("combo").textContent = combo >= 1 ? `x${combo + 1}` : "--";
  $("combo").classList.toggle("hot", combo >= 1);
  $("btn-ai").hidden = agentActive;
  $("btn-stop-ai").hidden = !agentActive;
  $("btn-start").hidden = s.status === "ready";
  const ov = $("overlay");
  ov.dataset.state = s.status;
  ov.hidden = s.status === "playing";
  $("over-score").textContent = s.score.toLocaleString();
  $("over-best-val").textContent = best.toLocaleString();
  $("btn-play").textContent = s.status === "over" ? "> PLAY AGAIN" : s.status === "paused" ? "> RESUME" : "> START";
  $("sound").textContent = audio.muted ? "SND OFF" : "SND ON";
}

// ---------------- main loop (gravity + smooth key repeat + fx) ----------------
const interval = (level) => Math.max(80, 820 - (level - 1) * 68);
const held = {};              // key -> time held (ms) and repeat accumulator
const DAS = 150, ARR = 42, SOFT = 34;
function repeatKeys(dt) {
  if (agentActive || engine.getState().status !== "playing") return;
  for (const k of ["ArrowLeft", "ArrowRight", "ArrowDown"]) {
    const h = held[k]; if (!h) continue;
    h.t += dt;
    const delay = k === "ArrowDown" ? 0 : DAS, rate = k === "ArrowDown" ? SOFT : ARR;
    if (h.t >= delay) {
      h.acc += dt;
      while (h.acc >= rate) { h.acc -= rate; blockfall.input(k === "ArrowLeft" ? "left" : k === "ArrowRight" ? "right" : "soft_drop"); }
    }
  }
}
function frame(t) {
  const dt = Math.min(t - last, 100); last = t;
  const s = engine.getState();
  if (s.status === "playing") {
    acc += dt; const iv = interval(s.level);
    while (acc >= iv) { acc -= iv; engine.tick(); }
    repeatKeys(dt);
  }
  fx.update(dt / 1000); flashT = Math.max(0, flashT - dt / 1000);
  const sc = engine.getState().score;
  shownScore += (sc - shownScore) * Math.min(1, dt / 90); if (Math.abs(sc - shownScore) < 1) shownScore = sc;
  $("score").textContent = Math.round(shownScore).toLocaleString();
  if (s.status === "playing") ui();
  draw(dt);
  requestAnimationFrame(frame);
}

// ---------------- keyboard ----------------
const KEYS = { ArrowUp: "rotate_cw", x: "rotate_cw", X: "rotate_cw", z: "rotate_ccw", Z: "rotate_ccw", " ": "hard_drop" };
window.addEventListener("keydown", (e) => {
  audio.unlock();
  if (e.key === "Escape") {
    if (agentActive) { window.dispatchEvent(new CustomEvent("blockfall:stop-agent")); blockfall.setAgentActive(false); }
    return;
  }
  if (e.key === "m" || e.key === "M") { audio.toggle(); ui(); return; }
  if (agentActive) return; // human game keys are ignored while the AI plays
  const s = engine.getState();
  if (e.key === "Enter" || e.key === " ") {
    if (s.status === "ready" || s.status === "over") { blockfall.start(); e.preventDefault(); return; }
    if (e.key === "Enter" && s.status === "paused") { blockfall.resume(); return; }
  }
  if (e.key === "p" || e.key === "P") { s.status === "paused" ? blockfall.resume() : blockfall.pause(); return; }
  if (["ArrowLeft", "ArrowRight", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    if (!e.repeat) { held[e.key] = { t: 0, acc: 0 }; blockfall.input(e.key === "ArrowLeft" ? "left" : e.key === "ArrowRight" ? "right" : "soft_drop"); }
    return;
  }
  const action = KEYS[e.key];
  if (action) { e.preventDefault(); if (!e.repeat) blockfall.input(action); }
});
window.addEventListener("keyup", (e) => { delete held[e.key]; });
window.addEventListener("blur", () => { for (const k in held) delete held[k]; });
document.addEventListener("visibilitychange", () => { if (document.hidden && !agentActive) blockfall.pause(); });

// touch / click controls
document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("pointerdown", (e) => {
  e.preventDefault(); audio.unlock(); if (!agentActive) blockfall.input(b.dataset.act);
}));

// ---------------- buttons + AI hookup ----------------
let runnerApi = null;
const msg = (t) => { $("agent-msg").textContent = t || ""; };
$("btn-play").onclick = () => { const s = engine.getState().status; s === "paused" ? blockfall.resume() : blockfall.start(); };
$("btn-start").onclick = () => { blockfall.start(); $("btn-start").blur(); };
$("sound").onclick = () => { audio.unlock(); audio.toggle(); ui(); $("sound").blur(); };
$("btn-ai").onclick = async () => {
  msg(""); audio.unlock();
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
  runnerApi.start({ speedMs: Number($("ai-speed").value) });
};
$("ai-speed").onchange = (e) => { if (runnerApi && runnerApi.setSpeed) runnerApi.setSpeed(Number(e.target.value)); e.target.blur(); };
$("btn-stop-ai").onclick = () => {
  if (runnerApi) runnerApi.stop();
  window.dispatchEvent(new CustomEvent("blockfall:stop-agent"));
  blockfall.setAgentActive(false);
};
window.addEventListener("blockfall:stop-agent", () => blockfall.setAgentActive(false));

ui();
requestAnimationFrame((t) => { last = t; frame(t); });
