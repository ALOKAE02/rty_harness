// Streakline browser game: pseudo-3D rendering, input, UI. Exposes window.streakline (contract v1, see PLAN.md).
import { createEngine, PARAMS } from "./engine.js";

const $ = (id) => document.getElementById(id);
const W = 960, H = 560, CX = W / 2, HY = H * 0.33, BY = H * 0.88, LANE_W = 200, S = 92; // S = pixels per metre at depth 1
const K = 0.05; // perspective strength
const cv = $("scene"), g = cv.getContext("2d");
const engine = createEngine({ autoStart: false });
let agentActive = false, vlane = 1, shake = 0, flash = 0, best = Number(localStorage.getItem("streakline.best") || 0);
const particles = [];
let last = 0, acc = 0, runPhase = 0;

// ---------- depth projection ----------
const f = (z) => 1 / (1 + Math.max(z, -1.2) * K);
const yGround = (ff) => HY + (BY - HY) * ff;
const xLane = (lane, ff) => CX + (lane - 1) * LANE_W * ff;
const hash = (n) => { let x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ---------- contract ----------
const api = {
  version: "1",
  params: PARAMS,
  getState: () => engine.getState(),
  input(action) { const ok = engine.input(action); if (ok) onInput(action); return ok; },
  start(opts) { audio.unlock(); engine.start(opts || {}); vlane = 1; particles.length = 0; acc = 0; shake = 0; ui(); },
  reset() { engine.reset(); ui(); },
  pause() { engine.pause(); ui(); },
  resume() { engine.resume(); ui(); },
  on: (n, cb) => engine.on(n, cb),
  setAgentActive(on) { agentActive = !!on; $("ai-badge").hidden = !agentActive; document.body.classList.toggle("ai-on", agentActive); ui(); },
  createEngine: (o) => createEngine(o),
};
window.streakline = api;

// ---------- tiny synth audio ----------
let muted = localStorage.getItem("streakline.muted") === "1", actx = null;
const audio = {
  unlock() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } if (actx && actx.state === "suspended") actx.resume(); },
  tone(fr, d, type = "sine", v = 0.05, to = null, delay = 0) {
    if (muted || !actx) return; const t = actx.currentTime + delay, o = actx.createOscillator(), gn = actx.createGain();
    o.type = type; o.frequency.setValueAtTime(fr, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + d);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(gn).connect(actx.destination); o.start(t); o.stop(t + d + 0.02);
  },
};
let lastCoinSnd = 0;
const sfx = {
  coin() { const n = performance.now(); if (n - lastCoinSnd < 50) return; lastCoinSnd = n; audio.tone(880, 0.08, "square", 0.03, 1320); },
  jump: () => audio.tone(300, 0.18, "triangle", 0.05, 640),
  roll: () => audio.tone(200, 0.16, "sawtooth", 0.03, 90),
  lane: () => audio.tone(420, 0.05, "square", 0.02),
  crash() { audio.tone(140, 0.4, "sawtooth", 0.1, 40); audio.tone(70, 0.5, "square", 0.08, 30); },
  start: () => [330, 494, 659].forEach((fr, i) => audio.tone(fr, 0.12, "triangle", 0.05, null, i * 0.07)),
};

function onInput(a) {
  if (a === "jump") sfx.jump(); else if (a === "roll") sfx.roll(); else sfx.lane();
}

// ---------- events -> juice ----------
api.on("start", () => sfx.start());
api.on("coin", () => { sfx.coin(); const s = engine.getState(); burst(xLane(s.runner.lane, 1), BY - 90, "#ffd24a", 6, 0.6); });
api.on("gameover", (r) => {
  sfx.crash(); shake = 1; flash = 1;
  const s = engine.getState(); burst(xLane(s.runner.lane, 1), BY - 70, "#ff6a5a", 40, 1.4);
  const isBest = r.score > best; if (isBest) { best = r.score; localStorage.setItem("streakline.best", String(best)); }
  $("over-score").textContent = r.score.toLocaleString(); $("over-best").hidden = !isBest;
  $("over-stats").textContent = `${r.distance} m · ${r.coins} coins · hit a ${r.cause === "train" ? "train" : r.cause === "low" ? "low barrier" : "high barrier"}`;
  api.setAgentActive(false); // hand control back to the human
  window.dispatchEvent(new CustomEvent("streakline:gameover", { detail: r }));
});

function burst(x, y, color, n, power) {
  for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, sp = (60 + Math.random() * 260) * power;
    particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120, life: 0.5 + Math.random() * 0.5, age: 0, size: 2 + Math.random() * 4, color }); }
}

// ---------- drawing ----------
function drawSky(t) {
  const sk = g.createLinearGradient(0, 0, 0, HY + 20);
  sk.addColorStop(0, "#1a1040"); sk.addColorStop(0.55, "#7a2a73"); sk.addColorStop(1, "#ff8a5c");
  g.fillStyle = sk; g.fillRect(0, 0, W, HY + 20);
  g.fillStyle = "rgba(255,214,150,.9)"; g.beginPath(); g.arc(CX, HY - 6, 58, Math.PI, 0); g.fill();       // low sun
  g.fillStyle = "rgba(255,255,255,.6)"; for (let i = 0; i < 40; i++) g.fillRect(hash(i) * W, hash(i + 90) * HY * 0.6, 1.5, 1.5);
  // distant skyline
  g.fillStyle = "#2a1650";
  for (let i = 0; i < 26; i++) { const x = i * 40 - (t * 4 % 40), h = 14 + hash(i + Math.floor(t * 4 / 40)) * 50; g.fillRect(x, HY - h, 34, h + 4); }
}
function drawGround(dist) {
  const gr = g.createLinearGradient(0, HY, 0, H); gr.addColorStop(0, "#2a1a46"); gr.addColorStop(1, "#171028");
  g.fillStyle = gr; g.fillRect(0, HY, W, H - HY);
  const half = 1.5 * LANE_W, fb = (H - HY) / (BY - HY);
  // track bed
  g.fillStyle = "#3a2b52"; g.beginPath(); g.moveTo(CX, HY); g.lineTo(CX - half * fb, H); g.lineTo(CX + half * fb, H); g.closePath(); g.fill();
  // lane rails
  g.strokeStyle = "rgba(210,200,255,.55)"; g.lineWidth = 2;
  for (let l = 0; l < 3; l++) for (const off of [-0.3, 0.3]) { const xo = (l - 1) * LANE_W + off * LANE_W; g.beginPath(); g.moveTo(CX, HY); g.lineTo(CX + xo * fb, H); g.stroke(); }
  // sleepers scrolling toward the camera
  for (let z = -(dist % 3); z < 90; z += 3) { const ff = f(z); if (ff > 1.3) continue; const y = yGround(ff), w = half * ff;
    g.fillStyle = `rgba(30,18,48,${Math.min(0.8, ff * 1.2)})`; g.fillRect(CX - w, y, w * 2, Math.max(1, 5 * ff)); }
}
function drawBuildings(dist) {
  for (const side of [-1, 1]) {
    for (let k = 14; k >= 0; k--) {
      const idx = Math.floor(dist / 16) + k, zn = k * 16 - (dist % 16);
      const hh = 6 + hash(idx * (side + 3)) * 22, ww = 5 + hash(idx + 7 * side) * 5, gap = 2.2 + hash(idx + 3) * 2.5;
      const ff = f(zn), ff2 = f(zn + 14); if (ff > 1.2 || ff < 0.05) continue;
      const xi = CX + side * (1.9 * LANE_W + gap * LANE_W * 0.4) * ff, xo = xi + side * ww * LANE_W * 0.5 * ff;
      const yb = yGround(ff), top = yb - hh * S * ff;
      g.fillStyle = side < 0 ? "#2b1d4d" : "#33235a"; g.fillRect(Math.min(xi, xo), top, Math.abs(xo - xi), yb - top);
      g.fillStyle = "rgba(255,214,120,.55)";
      const cols = 3, rows = Math.floor(hh / 2.2);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (hash(idx * 13 + r * 5 + c + side) > 0.45) {
        const wx = Math.min(xi, xo) + (c + 0.3) * Math.abs(xo - xi) / cols, wy = top + (r + 0.4) * 2.2 * S * ff;
        g.fillRect(wx, wy, Math.abs(xo - xi) / cols * 0.4, 1.1 * S * ff);
      }
    }
  }
}
function quad(a, b, c, d, fill) { g.fillStyle = fill; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.lineTo(...c); g.lineTo(...d); g.closePath(); g.fill(); }

function drawTrain(o) {
  const zn = Math.max(o.z, -1.2), zf = o.z + o.len, fn = f(zn), ff = f(zf), th = 2.6;
  const wN = 0.86 * LANE_W * fn / 2, wF = 0.86 * LANE_W * ff / 2, xN = xLane(o.lane, fn), xF = xLane(o.lane, ff);
  const yN = yGround(fn), yF = yGround(ff), hN = th * S * fn, hF = th * S * ff;
  if (o.lane !== 1) { // side face towards the centre
    const sgn = o.lane === 0 ? 1 : -1;
    quad([xN + sgn * wN, yN], [xN + sgn * wN, yN - hN], [xF + sgn * wF, yF - hF], [xF + sgn * wF, yF], "#2e5a7a");
    g.fillStyle = "rgba(255,230,150,.75)";
    for (let z = zn + 1.5; z < zf - 1; z += 3) { const fa = f(z), fb2 = f(z + 1.6); quad([xLane(o.lane, fa) + sgn * wN * fa / fn, yGround(fa) - 1.5 * S * fa], [xLane(o.lane, fa) + sgn * wN * fa / fn, yGround(fa) - 2.2 * S * fa], [xLane(o.lane, fb2) + sgn * wN * fb2 / fn, yGround(fb2) - 2.2 * S * fb2], [xLane(o.lane, fb2) + sgn * wN * fb2 / fn, yGround(fb2) - 1.5 * S * fb2], "rgba(255,230,150,.7)"); }
  }
  quad([xN - wN, yN - hN], [xN + wN, yN - hN], [xF + wF, yF - hF], [xF - wF, yF - hF], "#5fa3c9"); // roof
  quad([xN - wN, yN], [xN + wN, yN], [xN + wN, yN - hN], [xN - wN, yN - hN], "#3f7fa6");              // front
  if (o.z > -1) { g.fillStyle = "#12263a"; g.fillRect(xN - wN * 0.8, yN - hN * 0.9, wN * 1.6, hN * 0.38); // windscreen
    g.fillStyle = "#ffe9a6"; g.beginPath(); g.arc(xN - wN * 0.6, yN - hN * 0.22, 7 * fn, 0, 7); g.arc(xN + wN * 0.6, yN - hN * 0.22, 7 * fn, 0, 7); g.fill(); }
}
function drawLow(o) {
  const ff = f(o.z), x = xLane(o.lane, ff), y = yGround(ff), w = 0.82 * LANE_W * ff / 2, h = 0.9 * S * ff;
  g.fillStyle = "#e8e8f2"; g.fillRect(x - w, y - h, w * 2, h);
  g.fillStyle = "#ff5a3c"; for (let i = 0; i < 6; i++) { g.beginPath(); const sx = x - w + i * w / 3; g.moveTo(sx, y - h); g.lineTo(sx + w / 6, y - h); g.lineTo(sx + w / 6 - h * 0.35, y); g.lineTo(sx - h * 0.35, y); g.fill(); }
  g.strokeStyle = "#1b1030"; g.lineWidth = 2 * ff; g.strokeRect(x - w, y - h, w * 2, h);
}
function drawHigh(o) {
  const ff = f(o.z), x = xLane(o.lane, ff), y = yGround(ff), w = 0.82 * LANE_W * ff / 2;
  g.fillStyle = "#6c6a86"; g.fillRect(x - w, y - 2.4 * S * ff, 6 * ff, 2.4 * S * ff); g.fillRect(x + w - 6 * ff, y - 2.4 * S * ff, 6 * ff, 2.4 * S * ff);
  g.fillStyle = "#ffcf3a"; g.fillRect(x - w, y - 1.7 * S * ff, w * 2, 0.8 * S * ff);
  g.fillStyle = "#1b1030"; for (let i = 0; i < 8; i++) g.fillRect(x - w + i * w / 4, y - 1.7 * S * ff, w / 8, 0.8 * S * ff);
}
function drawCoin(c, t) {
  const ff = f(c.z), x = xLane(c.lane, ff), y = yGround(ff) - 0.7 * S * ff, r = 0.26 * S * ff, sq = Math.abs(Math.cos(t * 5 + c.id));
  g.fillStyle = "#ffd24a"; g.shadowColor = "#ffb800"; g.shadowBlur = 10 * ff; g.beginPath(); g.ellipse(x, y, Math.max(1, r * sq), r, 0, 0, 7); g.fill(); g.shadowBlur = 0;
  g.strokeStyle = "#b8800a"; g.lineWidth = 1.5 * ff; g.stroke();
}
function drawRunner(s, dt) {
  vlane += (s.runner.lane - vlane) * Math.min(1, dt * 16);
  const x = xLane(vlane, 1), base = BY, h = s.runner.y * S, rolling = s.runner.rolling;
  g.fillStyle = "rgba(0,0,0,.35)"; g.beginPath(); g.ellipse(x, base + 4, 30 - h * 0.12, 9, 0, 0, 7); g.fill();
  const y = base - h;
  if (rolling) { // tucked ball
    g.save(); g.translate(x, y - 30); g.rotate(s.t * 18); g.fillStyle = "#2ec4b6"; g.beginPath(); g.arc(0, 0, 30, 0, 7); g.fill();
    g.fillStyle = "#ff7a45"; g.fillRect(-6, -30, 12, 20); g.restore(); return;
  }
  const sw = s.runner.airborne ? 0.9 : Math.sin(runPhase * 1.0);
  g.strokeStyle = "#241a3c"; g.lineWidth = 11; g.lineCap = "round";
  g.beginPath(); g.moveTo(x - 7, y - 52); g.lineTo(x - 7 + sw * 20, y - 6); g.moveTo(x + 7, y - 52); g.lineTo(x + 7 - sw * 20, y - 6); g.stroke();
  g.fillStyle = "#2ec4b6"; g.beginPath(); g.roundRect(x - 19, y - 112, 38, 66, 14); g.fill();            // torso
  g.fillStyle = "#ff7a45"; g.fillRect(x - 19, y - 84, 38, 9);                                          // stripe
  g.strokeStyle = "#2ec4b6"; g.lineWidth = 9; g.beginPath(); g.moveTo(x - 17, y - 100); g.lineTo(x - 28 - sw * 8, y - 74); g.moveTo(x + 17, y - 100); g.lineTo(x + 28 + sw * 8, y - 74); g.stroke();
  g.fillStyle = "#f2c9a0"; g.beginPath(); g.arc(x, y - 128, 16, 0, 7); g.fill();                        // head
  g.fillStyle = "#ff3d6e"; g.beginPath(); g.arc(x, y - 132, 17, Math.PI, 0); g.fill(); g.fillRect(x - 3, y - 134, 24, 6); // cap
}
function render(dt) {
  const s = engine.getState();
  g.save();
  if (shake > 0) { g.translate((Math.random() - 0.5) * 16 * shake, (Math.random() - 0.5) * 12 * shake); shake = Math.max(0, shake - dt * 2.5); }
  drawSky(s.t); drawBuildings(s.distance); drawGround(s.distance);
  const items = [...s.obstacles.map((o) => ({ k: "o", z: o.z, o })), ...s.coinsAhead.map((c) => ({ k: "c", z: c.z, c }))].sort((a, b) => b.z - a.z);
  for (const it of items) { if (it.k === "c") drawCoin(it.c, s.t); else if (it.o.type === "train") drawTrain(it.o); else if (it.o.type === "low") drawLow(it.o); else drawHigh(it.o); }
  drawRunner(s, dt);
  for (const p of particles) { g.globalAlpha = Math.max(0, 1 - p.age / p.life); g.fillStyle = p.color; g.fillRect(p.x, p.y, p.size, p.size); } g.globalAlpha = 1;
  if (s.speed > 22 && s.status === "playing") { g.strokeStyle = `rgba(255,255,255,${(s.speed - 22) / 60})`; g.lineWidth = 1.5; for (let i = 0; i < 14; i++) { const x = hash(i + Math.floor(s.t * 20)) * W, y1 = HY + hash(i + 50) * (H - HY); g.beginPath(); g.moveTo(x, y1); g.lineTo(x + (x - CX) * 0.08, y1 + 30); g.stroke(); } }
  if (flash > 0) { g.fillStyle = `rgba(255,255,255,${flash * 0.6})`; g.fillRect(0, 0, W, H); flash = Math.max(0, flash - dt * 4); }
  g.restore();
}

// ---------- UI ----------
function ui() {
  const s = engine.getState();
  $("score").textContent = s.score.toLocaleString(); $("coins").textContent = s.coins; $("dist").textContent = Math.floor(s.distance) + " m";
  $("speedv").textContent = Math.round(s.speed * 3.6) + " km/h"; $("best").textContent = Math.max(best, s.score).toLocaleString();
  const ov = $("overlay"); ov.dataset.state = s.status; ov.hidden = s.status === "playing";
  $("btn-play").textContent = s.status === "over" ? "Run again" : s.status === "paused" ? "Resume" : "Play yourself";
  $("btn-ai").hidden = agentActive; $("btn-stop-ai").hidden = !agentActive; $("sound").textContent = muted ? "Sound off" : "Sound on";
}

function frame(t) {
  const dt = Math.min((t - last) / 1000, 0.1); last = t;
  const s = engine.getState();
  if (s.status === "playing") { acc += dt; while (acc >= PARAMS.dt) { acc -= PARAMS.dt; engine.step(1); } runPhase += dt * s.speed * 0.9; ui(); }
  for (const p of particles) { p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 600 * dt; }
  for (let i = particles.length - 1; i >= 0; i--) if (particles[i].age > particles[i].life) particles.splice(i, 1);
  render(dt);
  requestAnimationFrame(frame);
}

// ---------- input ----------
const KEYS = { ArrowLeft: "left", a: "left", A: "left", ArrowRight: "right", d: "right", D: "right", ArrowUp: "jump", w: "jump", W: "jump", " ": "jump", ArrowDown: "roll", s: "roll", S: "roll" };
window.addEventListener("keydown", (e) => {
  audio.unlock();
  if (e.key === "Escape") { if (agentActive) { window.dispatchEvent(new CustomEvent("streakline:stop-agent")); api.setAgentActive(false); } return; }
  if (e.key === "m" || e.key === "M") { muted = !muted; localStorage.setItem("streakline.muted", muted ? "1" : "0"); ui(); return; }
  if (agentActive) return; // human game keys are ignored while the AI runs
  const s = engine.getState();
  if (e.key === "Enter" || e.key === " ") { if (s.status === "ready" || s.status === "over") { api.start(); e.preventDefault(); return; } if (s.status === "paused" && e.key === "Enter") { api.resume(); return; } }
  if (e.key === "p" || e.key === "P") { s.status === "paused" ? api.resume() : api.pause(); return; }
  const a = KEYS[e.key]; if (a) { e.preventDefault(); if (!e.repeat) api.input(a); }
});
document.addEventListener("visibilitychange", () => { if (document.hidden && !agentActive) api.pause(); });
let tx = 0, ty = 0; // swipe
cv.addEventListener("pointerdown", (e) => { audio.unlock(); tx = e.clientX; ty = e.clientY; });
cv.addEventListener("pointerup", (e) => {
  if (agentActive) return; const dx = e.clientX - tx, dy = e.clientY - ty;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
  api.input(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy < 0 ? "jump" : "roll"));
});

// ---------- buttons + AI hookup ----------
let runnerApi = null;
const msg = (t) => { $("agent-msg").textContent = t || ""; };
$("btn-play").onclick = () => { engine.getState().status === "paused" ? api.resume() : api.start(); };
$("sound").onclick = () => { audio.unlock(); muted = !muted; localStorage.setItem("streakline.muted", muted ? "1" : "0"); ui(); $("sound").blur(); };
$("btn-ai").onclick = async () => {
  msg(""); audio.unlock();
  try { if (!runnerApi) { const mod = await import("../agent/runner.js"); runnerApi = mod.default && mod.default.start ? mod.default : mod; } }
  catch (err) { msg("The AI agent isn't available yet (web/agent/runner.js failed to load)."); console.error(err); return; }
  if (engine.getState().status !== "playing") api.start();
  api.setAgentActive(true);
  runnerApi.start({});
};
$("btn-stop-ai").onclick = () => { if (runnerApi) runnerApi.stop(); window.dispatchEvent(new CustomEvent("streakline:stop-agent")); api.setAgentActive(false); };
window.addEventListener("streakline:stop-agent", () => api.setAgentActive(false));

ui();
requestAnimationFrame((t) => { last = t; frame(t); });
