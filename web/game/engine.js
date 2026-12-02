// Streakline engine: pure, deterministic, headless. No DOM, no timers, no window.
// Same module runs the browser game AND the agent's look-ahead / tuning (see PLAN.md contract).

export const PARAMS = {
  lanes: 3, dt: 1 / 60,
  jumpTime: 0.62, jumpHeight: 1.6, lowClear: 0.9,   // must be higher than lowClear over a low barrier
  rollTime: 0.55,
  runnerHalf: 0.4,                                  // runner occupies z in [-0.4, +0.4]
  horizon: 80,
  speedStart: 14, speedMax: 34, speedRamp: 0.018,   // m/s, m/s per metre run
};

class RNG { // mulberry32 with copyable state
  constructor(seed) { this.s = seed >>> 0; }
  next() {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(a, b) { return a + Math.floor(this.next() * (b - a + 1)); }
}

export function createEngine(opts = {}) {
  const P = PARAMS;
  const listeners = {};
  const emit = (n, p) => (listeners[n] || []).slice().forEach((cb) => cb(p));
  const on = (n, cb) => { (listeners[n] = listeners[n] || []).push(cb); return () => { listeners[n] = listeners[n].filter((f) => f !== cb); }; };
  let st;

  function fresh(seed, status) {
    return { status, seed, rng: new RNG(seed), t: 0, distance: 0, speed: P.speedStart, coins: 0,
             lane: 1, jumpT: -1, rollT: -1, obstacles: [], coinList: [], nextId: 1, nextRow: 28,
             trainEnd: [-1, -1, -1], cause: null, startedAt: Date.now() };
  }

  // ---------- course generation (deterministic from seed, always leaves a passable lane) ----------
  function addObs(type, lane, d, len) { st.obstacles.push({ id: st.nextId++, type, lane, d, len }); }
  function addCoins(lane, d, n) { for (let i = 0; i < n; i++) st.coinList.push({ id: st.nextId++, lane, d: d + i * 3 }); }

  function spawnRow() {
    const r = st.rng, d = st.nextRow;
    const blocked = [0, 1, 2].filter((l) => st.trainEnd[l] > d - 1); // lanes still occupied by an earlier train
    const free = [0, 1, 2].filter((l) => !blocked.includes(l));
    const kind = r.next();
    const pick = (arr) => arr[r.int(0, arr.length - 1)];
    let extra = 0;
    if (kind < 0.30) {                       // one or two low barriers
      const l = pick(free); addObs("low", l, d, 1);
      if (r.next() < 0.4 && free.length > 1) addObs("low", pick(free.filter((x) => x !== l)), d, 1);
      if (r.next() < 0.5) addCoins(pick(free), d + 4, 4);
    } else if (kind < 0.50) {                // high barrier(s)
      const l = pick(free); addObs("high", l, d, 1);
      if (r.next() < 0.4 && free.length > 1) addObs("high", pick(free.filter((x) => x !== l)), d, 1);
    } else if (kind < 0.78 && free.length >= 2) { // train in one lane (two if a spare lane stays open)
      const len = r.int(10, 22), l = pick(free);
      addObs("train", l, d, len); st.trainEnd[l] = d + len;
      const rest = free.filter((x) => x !== l);
      if (rest.length >= 2 && r.next() < 0.35) { const l2 = pick(rest); addObs("train", l2, d, len); st.trainEnd[l2] = d + len; }
      const open = [0, 1, 2].filter((x) => st.trainEnd[x] <= d);
      if (open.length && r.next() < 0.6) addCoins(pick(open), d, Math.floor(len / 3));
      extra = len * 0.4;
    } else if (kind < 0.90 && free.length >= 2) { // mixed: train + low/high in another lane, one lane open
      const len = r.int(8, 16), lt = pick(free), others = free.filter((x) => x !== lt), lo = pick(others);
      addObs("train", lt, d, len); st.trainEnd[lt] = d + len;
      addObs(r.next() < 0.5 ? "low" : "high", lo, d + 2, 1);
    } else {                                 // coin line
      addCoins(pick(free), d, 6);
    }
    st.nextRow += r.int(18, 28) + st.speed * 0.25 + extra;
  }
  const ensureCourse = () => { while (st.nextRow < st.distance + P.horizon + 30) spawnRow(); };

  // ---------- simulation ----------
  const heightAt = () => (st.jumpT < 0 ? 0 : (() => { const x = st.jumpT / P.jumpTime; return 4 * P.jumpHeight * x * (1 - x); })());

  function step(n = 1) {
    for (let i = 0; i < n; i++) {
      if (st.status !== "playing") return;
      const dt = P.dt;
      st.t += dt;
      st.speed = Math.min(P.speedMax, P.speedStart + st.distance * P.speedRamp);
      st.distance += st.speed * dt;
      if (st.jumpT >= 0) { st.jumpT += dt; if (st.jumpT >= P.jumpTime) st.jumpT = -1; }
      if (st.rollT >= 0) { st.rollT += dt; if (st.rollT >= P.rollTime) st.rollT = -1; }
      ensureCourse();
      const y = heightAt(), rolling = st.rollT >= 0;
      for (const o of st.obstacles) {
        if (o.lane !== st.lane) continue;
        const z = o.d - st.distance;
        if (z > P.runnerHalf || z + o.len < -P.runnerHalf) continue;
        const hit = o.type === "train" || (o.type === "low" && y < P.lowClear) || (o.type === "high" && !rolling);
        if (hit) { crash(o.type); return; }
      }
      for (let k = st.coinList.length - 1; k >= 0; k--) {
        const c = st.coinList[k], z = c.d - st.distance;
        if (c.lane === st.lane && Math.abs(z) < 0.7) { st.coinList.splice(k, 1); st.coins++; emit("coin", { coins: st.coins }); }
      }
      // forget things well behind us
      if (st.obstacles.length && st.obstacles[0].d + st.obstacles[0].len < st.distance - 5) st.obstacles = st.obstacles.filter((o) => o.d + o.len >= st.distance - 5);
      if (st.coinList.length && st.coinList[0].d < st.distance - 5) st.coinList = st.coinList.filter((c) => c.d >= st.distance - 5);
    }
  }

  function crash(cause) {
    st.status = "over"; st.cause = cause;
    emit("gameover", { score: score(), distance: Math.floor(st.distance), coins: st.coins, cause, durationMs: Date.now() - st.startedAt, seed: st.seed });
  }
  const score = () => Math.floor(st.distance) + st.coins * 10;

  function input(action) {
    if (st.status !== "playing") return false;
    switch (action) {
      case "left": if (st.lane === 0) return false; st.lane--; return true;
      case "right": if (st.lane === 2) return false; st.lane++; return true;
      case "jump": if (st.jumpT >= 0) return false; st.jumpT = 0; st.rollT = -1; return true;
      case "roll": if (st.rollT >= 0 || st.jumpT >= 0) return false; st.rollT = 0; return true;
      default: return false;
    }
  }

  function getState() {
    return {
      status: st.status, t: st.t, distance: st.distance, speed: st.speed, coins: st.coins, score: score(),
      runner: { lane: st.lane, y: heightAt(), airborne: st.jumpT >= 0, rolling: st.rollT >= 0 },
      obstacles: st.obstacles.map((o) => ({ id: o.id, type: o.type, lane: o.lane, z: o.d - st.distance, len: o.len }))
                             .filter((o) => o.z < P.horizon && o.z + o.len > -3),
      coinsAhead: st.coinList.map((c) => ({ id: c.id, lane: c.lane, z: c.d - st.distance })).filter((c) => c.z < P.horizon && c.z > -3),
      cause: st.cause || undefined,
    };
  }

  function start(o = {}) {
    const seed = o.seed !== undefined ? o.seed : opts.seed !== undefined ? opts.seed : (Math.random() * 2 ** 32) >>> 0;
    st = fresh(seed, "playing"); ensureCourse(); emit("start", { seed });
  }
  function reset() { st = fresh(0, "ready"); ensureCourse(); }
  function pause() { if (st.status === "playing") st.status = "paused"; }
  function resume() { if (st.status === "paused") st.status = "playing"; }

  /** independent copy (no listeners) for look-ahead planning */
  function clone() {
    const c = createEngine({ autoStart: false });
    c._load(JSON.parse(JSON.stringify({ ...st, rng: st.rng.s })));
    return c;
  }
  function _load(raw) { const rng = new RNG(raw.rng); st = { ...raw, rng }; }

  reset();
  if (opts.autoStart !== false) start();
  return { getState, input, step, start, reset, pause, resume, on, clone, _load, params: P };
}
