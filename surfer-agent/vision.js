// Surfer Agent: vision. Pure functions, no DOM, so they can be tested in Node.
//
// The camera sits behind the runner and the 3 lanes converge toward a vanishing
// point. For each lane we walk from just ahead of the runner (t = near) toward
// the horizon (t = far). At each depth we look at two bands above the ground:
//   low band  (ground → 35% of runner height)  → something to JUMP over
//   high band (55% → 100% of runner height)    → something to ROLL under
//   both                                        → a train/wall: SWITCH lanes
//
// v2: the game is colourful everywhere, so "colourful = obstacle" fails. Instead
// the agent LEARNS what each band normally looks like (a slow running average of
// its mean colour) and flags a band only when it suddenly differs from that,
// which is what an obstacle rushing toward the runner does.

const SurferVision = (() => {
  const DEFAULT_CFG = Object.freeze({
    vpX: 0.5,      // vanishing point x (fraction of width)
    vpY: 0.30,     // vanishing point y (fraction of height)
    bottomY: 0.95, // ground line at the runner's feet
    spread: 0.30,  // distance between lane centres at bottomY (fraction of width)
    height: 0.55,  // runner height at bottomY (fraction of height)
    near: 0.40,    // start of the look zone (0 = feet, 1 = horizon)
    far: 0.80,     // end of the look zone
    sens: 0.30,    // 0..1: higher = smaller colour changes count as obstacles
    trigger: 0.62, // react to low/high barriers closer than this (t units)
  });

  const STEPS = 12;
  const WARMUP = 15; // frames before the baseline is trusted

  function lanePoint(cfg, lane, t) {
    const k = 1 - t;
    return { x: cfg.vpX + (lane - 1) * cfg.spread * k, y: cfg.bottomY + (cfg.vpY - cfg.bottomY) * t, k };
  }

  const threshold = (cfg) => 20 + (1 - cfg.sens) * 60; // summed RGB difference

  function newState() { return { base: null, frames: 0 }; }

  /**
   * img: {data, width, height} RGBA. state: from newState(), updated in place.
   * Returns one entry per lane: { danger, nearest: {kind, t} | null, samples }.
   */
  function analyze(img, cfg = DEFAULT_CFG, state = newState()) {
    const { data: d, width: W, height: H } = img;
    const mean = (p, hw, hh, from, to, out) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let xi = -2; xi <= 2; xi++) {
        const xx = Math.round((p.x + (hw * xi) / 2) * (W - 1));
        if (xx < 0 || xx >= W) continue;
        for (let yi = 0; yi < 5; yi++) {
          const yy = Math.round((p.y - hh * (from + ((to - from) * yi) / 4)) * (H - 1));
          if (yy < 0 || yy >= H) continue;
          const i = (yy * W + xx) * 4;
          r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
        }
      }
      out[0] = n ? r / n : 0; out[1] = n ? g / n : 0; out[2] = n ? b / n : 0;
    };

    const fresh = !state.base;
    if (fresh) state.base = new Float32Array(3 * STEPS * 2 * 3);
    const base = state.base, thr = threshold(cfg), cur = [0, 0, 0];
    const warm = state.frames >= WARMUP;

    const compare = (slot) => {
      const o = slot * 3;
      if (fresh) { base[o] = cur[0]; base[o + 1] = cur[1]; base[o + 2] = cur[2]; return 0; }
      const dev = Math.abs(cur[0] - base[o]) + Math.abs(cur[1] - base[o + 1]) + Math.abs(cur[2] - base[o + 2]);
      // learn fast while normal, slowly while flagged (so a new level is accepted in ~2 s)
      const a = dev > thr ? 0.01 : 0.06;
      base[o] += a * (cur[0] - base[o]); base[o + 1] += a * (cur[1] - base[o + 1]); base[o + 2] += a * (cur[2] - base[o + 2]);
      return dev;
    };

    const lanes = [];
    for (let lane = 0; lane < 3; lane++) {
      let nearest = null, sum = 0;
      const samples = [];
      for (let s = 0; s < STEPS; s++) {
        const t = cfg.near + ((cfg.far - cfg.near) * s) / (STEPS - 1);
        const p = lanePoint(cfg, lane, t);
        const hw = cfg.spread * 0.3 * p.k, hh = cfg.height * p.k;
        const slot = (lane * STEPS + s) * 2;
        mean(p, hw, hh, 0.02, 0.35, cur); const lo = compare(slot);
        mean(p, hw, hh, 0.55, 1.0, cur); const hi = compare(slot + 1);
        samples.push({ t, y: p.y, top: p.y - hh, mid: p.y - hh * 0.55, lo: lo / thr, hi: hi / thr, L: warm && lo > thr, Hh: warm && hi > thr });
        sum += Math.min(1, Math.max(lo, hi) / thr);
      }
      // Known limitation: from one camera image a FARTHER object on the ground and a
      // NEARER overhead sign can cover the same pixels. We don't try to separate
      // them: a needless roll is harmless, a missed one is fatal.
      for (let s = 0; s < STEPS; s++) {
        const sm = samples[s];
        sm.kind = sm.L && sm.Hh ? "block" : sm.L ? "low" : sm.Hh ? "high" : null;
        if (sm.kind && !nearest) nearest = { kind: sm.kind, t: sm.t };
      }
      lanes.push({ danger: sum / STEPS, nearest, samples });
    }
    state.frames++;
    return lanes;
  }

  /** How much two frames differ (0..1), sampled. Used to notice a frozen screen. */
  function motion(a, b) {
    if (!a || !b || a.length !== b.length) return 1;
    let diff = 0, n = 0;
    for (let i = 0; i < a.length; i += 4 * 53) { diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]); n += 2; }
    return n ? diff / n / 255 : 0;
  }

  /**
   * Decide one action. lanes from analyze(); lane = current lane 0..2.
   * trigger: react when the threat is closer than this (in t units).
   */
  function decide(lanes, lane, cfg = DEFAULT_CFG, trigger = cfg.trigger || 0.62) {
    const cur = lanes[lane].nearest;
    if (!cur) return { action: null, why: "lane clear" };
    if (lanes.every((l) => l.nearest && l.nearest.kind === "block")) {
      // everything "blocked" usually means the picture changed (menu, new area): don't guess
      return { action: null, why: "all lanes look blocked: unsure, holding" };
    }
    if (cur.kind === "block") {
      const options = [lane - 1, lane + 1]
        .filter((l) => l >= 0 && l <= 2)
        .map((l) => ({ l, n: lanes[l].nearest, danger: lanes[l].danger }))
        .filter((o) => !o.n || o.n.kind !== "block" || o.n.t > cur.t + 0.08)
        .sort((a, b) => (a.n ? 1 : 0) - (b.n ? 1 : 0) || a.danger - b.danger);
      if (options.length) return { action: options[0].l < lane ? "ArrowLeft" : "ArrowRight", why: `train ahead, lane ${options[0].l} is clearer` };
      return { action: null, why: "train ahead, no clear lane next to me" };
    }
    if (cur.t > trigger) return { action: null, why: `${cur.kind} obstacle, not close yet` };
    if (cur.kind === "low") return { action: "ArrowUp", why: "low barrier: jump" };
    return { action: "ArrowDown", why: "high barrier: roll" };
  }

  return { DEFAULT_CFG, STEPS, WARMUP, lanePoint, newState, analyze, motion, decide, threshold };
})();

if (typeof module !== "undefined") module.exports = SurferVision;
