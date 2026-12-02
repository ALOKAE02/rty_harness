// Juice: synthesized sound (WebAudio, no assets) and particles. Pure presentation.
let actx = null;
let muted = localStorage.getItem("blockfall.muted") === "1";
const lastPlayed = {};

export const audio = {
  get muted() { return muted; },
  toggle() { muted = !muted; localStorage.setItem("blockfall.muted", muted ? "1" : "0"); return muted; },
  unlock() {
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no audio */ } }
    if (actx && actx.state === "suspended") actx.resume();
  },
};

function tone(freq, dur, type = "sine", vol = 0.05, slideTo = null, delay = 0) {
  if (muted || !actx) return;
  const t = actx.currentTime + delay;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + 0.02);
}
const throttled = (k, ms, fn) => { const n = performance.now(); if (n - (lastPlayed[k] || 0) >= ms) { lastPlayed[k] = n; fn(); } };

export const sfx = {
  move: () => throttled("move", 35, () => tone(260, 0.035, "square", 0.015)),
  rotate: () => throttled("rot", 35, () => tone(420, 0.07, "triangle", 0.04, 620)),
  soft: () => throttled("soft", 35, () => tone(180, 0.03, "square", 0.012)),
  drop: () => throttled("drop", 40, () => { tone(120, 0.14, "sine", 0.12, 45); tone(900, 0.03, "square", 0.02); }),
  clear: (n) => {
    const base = [523, 587, 659, 784, 1046];
    for (let i = 0; i < Math.min(n + 2, 5); i++) tone(base[i] * (n >= 4 ? 1.25 : 1), 0.16, "triangle", 0.06, null, i * 0.06);
  },
  combo: (c) => tone(440 * Math.pow(1.0595, Math.min(c, 12) * 2), 0.12, "sawtooth", 0.03, null, 0.2),
  level: () => [392, 523, 659, 784].forEach((f, i) => tone(f, 0.18, "square", 0.04, null, i * 0.08)),
  over: () => [392, 330, 262, 196].forEach((f, i) => tone(f, 0.3, "sawtooth", 0.05, f * 0.9, i * 0.16)),
  start: () => [330, 494, 659].forEach((f, i) => tone(f, 0.12, "triangle", 0.05, null, i * 0.07)),
};

export class Particles {
  constructor() { this.p = []; }
  burst(x, y, color, n = 10, power = 1) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = (60 + Math.random() * 260) * power;
      this.p.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 80, life: 0.5 + Math.random() * 0.5, age: 0,
                    size: 2 + Math.random() * 4, color });
    }
  }
  streak(x, y0, y1, color) { // hard-drop trail
    for (let i = 0; i < 6; i++) this.p.push({ x: x + (Math.random() - 0.5) * 14, y: y0 + Math.random() * (y1 - y0), vx: 0, vy: 40,
                                              life: 0.25, age: 0, size: 2 + Math.random() * 2, color, line: true });
  }
  update(dt) {
    for (const q of this.p) { q.age += dt; q.x += q.vx * dt; q.y += q.vy * dt; if (!q.line) q.vy += 520 * dt; }
    this.p = this.p.filter((q) => q.age < q.life);
  }
  draw(g) {
    for (const q of this.p) {
      const a = 1 - q.age / q.life;
      g.globalAlpha = a; g.fillStyle = q.color; g.shadowColor = q.color; g.shadowBlur = 12;
      if (q.line) g.fillRect(q.x, q.y, 2, 22 * a + 6); else g.fillRect(q.x, q.y, q.size, q.size);
    }
    g.globalAlpha = 1; g.shadowBlur = 0;
  }
}
