// Surfer Agent: the live agent (extension's isolated world, in every Poki frame).
// Only the frame that holds the game's WebGL canvas plays.
//
// Fast loop (every animation frame while running):
//   look → see (SurferVision.analyze) → decide → act (arrow keys, rate-limited)
// Slow loop, the COACH (a vision model behind the local coach server):
//   calibrate → reads lane geometry off a frame and sets the agent's cfg
//   label     → every ~1.2 s while running, labels what's in each lane; stored
//               with the agent's own raw readings as training data
//   train     → every 10 labels, fits the agent's detector (sensitivity,
//               reaction distance) to agree with the model's labels
//   screen    → after a crash, reads the screen and finds the PLAY button,
//               so the agent can play on repeat
// Guardrails: Esc or Stop halts it; only arrow keys and clicks on a PLAY button
// the model found (never ads, keys or coins); model calls are capped server-side.
(() => {
  const V = SurferVision;
  const W = 320, H = 180;
  const isTop = window === window.top;
  const buf = document.createElement("canvas"); buf.width = W; buf.height = H;
  const bctx = buf.getContext("2d", { willReadFrequently: true });
  const view = document.createElement("canvas"); view.width = W; view.height = H;
  const vctx = view.getContext("2d");
  const big = document.createElement("canvas"); big.width = 512; big.height = 288;
  const gctx = big.getContext("2d");

  let cfg = { ...V.DEFAULT_CFG };
  chrome.storage.local.get("cfg").then(({ cfg: c }) => { if (c) cfg = { ...V.DEFAULT_CFG, ...c }; }).catch(() => {});

  let running = false, raf = null, mode = "play"; // play | learn
  let repeat = false;
  let lane = 1, lastLane = 0, lastVertical = 0, lastAction = null, lastWhy = "";
  let lanes = null, prevPixels = null, stillSince = 0, motionAt = 0, lastMotion = 1;
  let lastHover = 0, hoverPresses = 0; // hoverboard: survive a hit (uses an in-game item, never money)
  let vstate = V.newState(), idleState = V.newState();
  let run = null, runsThisSession = 0;
  let coach = { inflight: 0, lastActedOn: 0, labels: 0, sinceTrain: 0, lastAdvice: "", lastLabel: null, trained: null, busy: false, lastSent: 0, error: "", calibrated: null };
  let restarting = false;

  const gameCanvas = () => {
    const list = [...document.querySelectorAll("canvas")].filter((c) => c.width * c.height >= 200 * 150);
    list.sort((a, b) => (!!b.dataset.surferCtx - !!a.dataset.surferCtx) || (b.width * b.height - a.width * a.height));
    return list[0] || null;
  };
  const isGameFrame = () => !!gameCanvas();
  const press = (key) => window.postMessage({ source: "surfer-probe", type: "press", key, holdMs: 50 }, location.origin);
  const askCoach = (path, body) => chrome.runtime.sendMessage({ coach: { path, body } }).catch((e) => ({ error: String(e) }));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function grab() {
    const c = gameCanvas(); if (!c) return null;
    bctx.drawImage(c, 0, 0, W, H);
    return bctx.getImageData(0, 0, W, H);
  }
  function snapshot() {
    const c = gameCanvas(); if (!c) return null;
    gctx.drawImage(c, 0, 0, 512, 288);
    return big.toDataURL("image/jpeg", 0.75);
  }
  function setCfg(patch, persist = true) {
    cfg = { ...V.DEFAULT_CFG, ...cfg, ...patch };
    if (persist) chrome.storage.local.set({ cfg }).catch(() => {});
  }

  // ---------- coach ----------
  async function calibrate() {
    const res = await askCoach("/calibrate", { image: snapshot() });
    if (res && res.ok) { setCfg(res.cfg); coach.calibrated = { at: Date.now(), cfg: res.cfg }; lastWhy = "calibrated by the vision model"; }
    else coach.error = (res && (res.error || res.reason)) || "calibration failed";
    return res;
  }

  async function sendLabel() {
    coach.inflight = (coach.inflight || 0) + 1;
    const sentAt = performance.now();
    const thr = V.threshold(cfg);
    const raw = (lanes || []).map((l) => l.samples.map((s) => ({ t: +s.t.toFixed(3), lo: +(s.lo * thr).toFixed(1), hi: +(s.hi * thr).toFixed(1) })));
    const res = await askCoach("/label", { image: snapshot(), lanes: raw, cfg, agentLane: lane });
    coach.inflight--;
    if (!res || res.error) { coach.error = res ? res.error : "no reply"; return; }
    coach.error = "";
    coach.labels++; coach.sinceTrain++;
    coach.lastLabel = { left: res.left, middle: res.middle, right: res.right, lane: res.runner_lane, gameplay: res.is_gameplay };
    coach.lastAdvice = res.advice;
    // the model can see which lane the runner is really in: correct our lane counter
    if (res.is_gameplay) {
      const seen = { left: 0, middle: 1, right: 2 }[res.runner_lane];
      if (seen !== undefined && seen !== lane && performance.now() - lastLane > 1500) lane = seen;
    }
    if (res.is_gameplay && running && sentAt > coach.lastActedOn) {
      coach.lastActedOn = sentAt;
      decideFromLabel(res);
    }
    if (coach.sinceTrain >= 10) { coach.sinceTrain = 0; await trainNow(); }
  }

  // ---------- learning from crashes ----------
  // lessons[situation][move] = { tries, crashes }. Before each move we pick the one with
  // the lowest crash rate for this situation (the video playbook's move starts as the
  // favourite); when a run ends, the moves of the last few seconds take the blame.
  let lessons = {};
  chrome.storage.local.get("lessons").then((r) => { lessons = r.lessons || {}; }).catch(() => {});
  const recentMoves = [];
  let lastLesson = "";
  const NAMES = ["left", "middle", "right"];

  function choose(situation, candidates, favourite) {
    const row = lessons[situation] || {};
    let best = null;
    for (const m of candidates) {
      const s = row[m] || { tries: 0, crashes: 0 };
      const bonus = m === favourite ? 2 : 0; // the playbook's move gets 2 free "safe" tries
      const risk = (s.crashes + 0.5) / (s.tries + bonus + 1);
      if (!best || risk < best.risk - 1e-9) best = { m, risk };
    }
    return best.m;
  }
  function remember(situation, move) {
    const row = (lessons[situation] = lessons[situation] || {});
    const s = (row[move] = row[move] || { tries: 0, crashes: 0 });
    s.tries++;
    recentMoves.push({ situation, move, at: performance.now() });
    while (recentMoves.length > 30) recentMoves.shift();
  }
  function blameCrash() {
    // the crash is detected ~2 s after the screen freezes: blame moves from the 4.5 s before
    const now = performance.now();
    const blamed = recentMoves.filter((r) => now - r.at < 4500);
    for (const r of blamed) lessons[r.situation][r.move].crashes++;
    const last = blamed[blamed.length - 1];
    lastLesson = last ? `crashed after "${last.move}" when ${last.situation}: will avoid it there` : "crashed with no recent move: nothing to blame";
    recentMoves.length = 0;
    chrome.storage.local.set({ lessons }).catch(() => {});
  }
  function topLessons() {
    const out = [];
    for (const [sit, row] of Object.entries(lessons)) for (const [m, s] of Object.entries(row)) if (s.tries >= 2) out.push(`${sit} → ${m}: ${s.crashes}/${s.tries} crashed`);
    return out.sort().slice(0, 12);
  }

  // A move is one of: jump, roll, switch (to a clear lane, coins first, right first), stay, follow_coins
  function perform(move, situation, why, res) {
    const now = performance.now();
    if (move === "jump") act("ArrowUp", why, now);
    else if (move === "roll") act("ArrowDown", why, now);
    else if (move === "switch" || move === "follow_coins") {
      const clear = [lane + 1, lane - 1].filter((l) => l >= 0 && l <= 2 && res[NAMES[l]] === "clear");
      clear.sort((x, y) => (res.coins_in === NAMES[y]) - (res.coins_in === NAMES[x]));
      if (!clear.length) return;
      act(clear[0] < lane ? "ArrowLeft" : "ArrowRight", why, now);
    } else lastWhy = why; // stay
    remember(situation, move);
  }

  // Your rules (pre-states), each with a choice the agent learns from crashes:
  //  barrier in my lane      → try jump or duck; learn which survives (per barrier type)
  //  nothing in my lane      → keep going, no unnecessary jumps/rolls
  //  train in my lane        → go left or right; learn which (per lane); a ramp beside me wins
  //  ramp ("ladder") ahead   → take it (stay in lane and run up)
  //  coins in a clear lane   → follow them
  let lastBarrier = null; // { kind, at } from the AI's latest label, used to time jump/duck
  function laneMove(target, why) {
    act(target < lane ? "ArrowLeft" : "ArrowRight", why, performance.now());
  }
  function barrierMove(kind) {
    const sit = `${kind.replace("_", " ")} in my lane`;
    const m = choose(sit, ["jump", "duck"], kind === "low_barrier" ? "jump" : "duck");
    act(m === "jump" ? "ArrowUp" : "ArrowDown", `learned: ${sit} → ${m}`, performance.now());
    remember(sit, m);
  }
  function decideFromLabel(res) {
    const mine = res[NAMES[lane]];
    const dist = res.distance_in_my_lane; // none | far | medium | close
    const side = [lane - 1, lane + 1].filter((l) => l >= 0 && l <= 2);
    lastBarrier = null;
    if (res.on_train_roof) { lastWhy = "on a roof → keep going"; return; }
    if (mine === "ramp") { lastWhy = "ramp ahead → take it"; return; }
    if (mine === "train") {
      const ramp = side.find((l) => res[NAMES[l]] === "ramp");
      if (ramp !== undefined) return laneMove(ramp, "train in my lane, ramp beside → take the ramp");
      const open = side.filter((l) => res[NAMES[l]] !== "train");
      if (!open.length) { if (dist === "close") act("ArrowUp", "trains everywhere → jump", performance.now()); return; }
      const sit = `train in my lane (I'm ${NAMES[lane]})`;
      const names = open.map((l) => (l < lane ? "left" : "right"));
      const coinSide = res.coins_in !== "none" && open.includes(NAMES.indexOf(res.coins_in)) ? (NAMES.indexOf(res.coins_in) < lane ? "left" : "right") : null;
      const m = choose(sit, names, coinSide || (names.includes("right") ? "right" : names[0]));
      remember(sit, m);
      return laneMove(m === "left" ? lane - 1 : lane + 1, `learned: ${sit} → go ${m}`);
    }
    if (mine === "low_barrier" || mine === "high_barrier") {
      lastBarrier = { kind: mine, at: performance.now() };
      if (dist === "close" || dist === "medium") barrierMove(mine); // label is ~1 s old
      return;
    }
    // my lane is clear: follow coins if they're in a clear neighbour, else keep going
    const coinLane = NAMES.indexOf(res.coins_in);
    if (coinLane >= 0 && side.includes(coinLane) && res[NAMES[coinLane]] === "clear") return laneMove(coinLane, "lane clear, coins beside → follow the coins");
    lastWhy = "nothing in the way → keep going";
  }

  async function trainNow() {
    const res = await askCoach("/train");
    if (res && res.ok) { setCfg({ sens: res.sens, trigger: res.trigger }); coach.trained = res; }
    else if (res) coach.error = res.reason || res.error || "";
    return res;
  }

  // after a crash: let the model read the screen and press PLAY, then resume
  async function restartLoop() {
    if (restarting) return;
    restarting = true;
    for (let i = 0; i < 12 && repeat && !running; i++) {
      await sleep(2500);
      if (!repeat) break;
      const res = await askCoach("/screen", { image: snapshot() });
      if (!res || res.error) { coach.error = res ? res.error : "no reply"; continue; }
      lastWhy = `coach sees: ${res.state}`;
      if (res.state === "running") { start(); break; }
      if (res.state === "score_screen" || res.state === "menu") { press(" "); lastWhy = "coach saw " + res.state + ": pressed Space to start a new run"; await sleep(2500); start(); break; }
      // crash dialog: never touch it (it spends keys or plays ads); it times out by itself
    }
    restarting = false;
  }

  function click(fx, fy) {
    const c = gameCanvas(); if (!c) return;
    const r = c.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, clientX: r.left + fx * r.width, clientY: r.top + fy * r.height, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
    for (const t of ["pointerdown", "mousedown"]) c.dispatchEvent(t.startsWith("pointer") ? new PointerEvent(t, opts) : new MouseEvent(t, opts));
    setTimeout(() => { for (const t of ["pointerup", "mouseup", "click"]) c.dispatchEvent(t.startsWith("pointer") ? new PointerEvent(t, opts) : new MouseEvent(t, opts)); }, 60);
  }

  // ---------- fast loop ----------
  function act(action, why, now) {
    lastWhy = why;
    if (!action) return;
    const lateral = action === "ArrowLeft" || action === "ArrowRight";
    if (lateral && now - lastLane < 220) return;
    if (!lateral && now - lastVertical < 500) return;
    press(action);
    lastAction = action;
    if (action === "ArrowLeft") lane = Math.max(0, lane - 1);
    if (action === "ArrowRight") lane = Math.min(2, lane + 1);
    if (lateral) lastLane = now; else lastVertical = now;
    if (run) run.actions[action] = (run.actions[action] || 0) + 1;
  }

  // The camera follows the runner, so the screen-centre lane is always MY lane and
  // the side lines are my neighbours. Map them onto absolute lanes 0..2; off-track = wall.
  const WALL = { danger: 1, nearest: { kind: "block", t: 0 }, samples: [] };
  function relative(L) {
    const rel = [WALL, WALL, WALL];
    rel[lane] = L[1];
    if (lane - 1 >= 0) rel[lane - 1] = L[0];
    if (lane + 1 <= 2) rel[lane + 1] = L[2];
    return rel;
  }

  function step(now) {
    raf = null;
    if (!running) return;
    const img = grab();
    if (img) {
      // the game renders slower than we sample: measure movement over ~120 ms, not frame to frame
      if (now - motionAt >= 120) { lastMotion = V.motion(prevPixels, img.data); prevPixels = img.data; motionAt = now; }
      const m = lastMotion;
      lanes = V.analyze(img, cfg, vstate);
      if (vstate.frames <= V.WARMUP) lastWhy = "learning what the track looks like…";
      else if (m < 0.004) lastWhy = "screen not moving: waiting";
      else {
        const d = V.decide(relative(lanes), lane, cfg);
        const vertical = d.action === "ArrowUp" || d.action === "ArrowDown";
        if (vertical && lastBarrier && performance.now() - lastBarrier.at < 1800 && performance.now() - lastVertical > 500) {
          barrierMove(lastBarrier.kind); lastBarrier = null; // AI said what, the fast eye says when
        } else lastWhy = d.why;
      }
      // keep a hoverboard on: Space only activates one when none is active, so pressing
      // every 3 s re-activates right after a board breaks (while the player has boards left)
      if (cfg.hoverboard === true && vstate.frames > V.WARMUP && m > 0.004 && now - lastHover > 3000) {
        press(" "); lastHover = now; hoverPresses++;
        if (run) run.actions.hoverboard = (run.actions.hoverboard || 0) + 1;
      }
      if (mode === "learn" && coach.inflight < 2 && now - coach.lastSent > 600 && vstate.frames > V.WARMUP && m > 0.004) {
        coach.lastSent = now; sendLabel();
      }
      if (m > 0.004) stillSince = now;
      else if (now - stillSince > 2000) { blameCrash(); stop("crashed (screen stopped moving)"); if (repeat) restartLoop(); return; }
    }
    raf = requestAnimationFrame(step);
  }

  async function logRun(reason) {
    if (!run) return;
    const entry = { at: Date.now(), seconds: +((Date.now() - run.start) / 1000).toFixed(1), reason, actions: run.actions, sens: cfg.sens, trigger: cfg.trigger, labels: coach.labels };
    run = null;
    try {
      const { runs = [] } = await chrome.storage.local.get("runs");
      runs.push(entry);
      await chrome.storage.local.set({ runs: runs.slice(-100) });
    } catch { /* skip */ }
  }

  function start() {
    if (running || !isGameFrame()) return;
    running = true; lane = 1; vstate = V.newState(); prevPixels = null; motionAt = 0; lastMotion = 1;
    lastHover = performance.now() - 2000; // first board ~1 s after the run starts
    stillSince = performance.now();
    run = { start: Date.now(), actions: {} }; runsThisSession++;
    raf = requestAnimationFrame(step);
  }
  function stop(reason = "stopped") {
    if (!running) return;
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = null;
    lastWhy = "stopped: " + reason;
    logRun(reason);
  }

  // ---------- commands (from popup, or from the page via the top frame) ----------
  async function command(cmd, extra = {}) {
    if (!isGameFrame()) return;
    if (cmd === "setcfg" && extra.cfg) { setCfg(extra.cfg); lastWhy = "calibration set"; }
    if (cmd === "start") { mode = "learn"; start(); }
    if (cmd === "learn") { mode = "learn"; repeat = true; start(); }
    if (cmd === "repeat-on") repeat = true;
    if (cmd === "repeat-off") repeat = false;
    if (cmd === "stop") { repeat = false; stop("Stop"); }
    if (cmd === "calibrate") await calibrate();
    if (cmd === "train") await trainNow();
  }

  // Esc in ANY Poki frame stops everything (including repeat)
  window.addEventListener("keydown", (e) => {
    if (e.isTrusted && e.key === "Escape") chrome.storage.local.set({ surferStop: Date.now() }).catch(() => {});
  }, true);
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.surferStop) { repeat = false; stop("Esc pressed"); }
    if (ch.cfg && ch.cfg.newValue) cfg = { ...V.DEFAULT_CFG, ...ch.cfg.newValue };
    if (ch.surferCmd && ch.surferCmd.newValue) command(ch.surferCmd.newValue.cmd, ch.surferCmd.newValue);
    if (isTop && ch.surferStatus && ch.surferStatus.newValue) {
      document.documentElement.setAttribute("data-surfer-status", JSON.stringify(ch.surferStatus.newValue));
    }
  });
  // the page (or Claude driving the browser) can send commands to the top frame
  if (isTop) {
    window.addEventListener("message", (e) => {
      if (e.source !== window || !e.data || e.data.source !== "surfer-ctl") return;
      chrome.storage.local.set({ surferCmd: { cmd: e.data.cmd, cfg: e.data.cfg || null, at: Date.now() } }).catch(() => {});
    });
  }

  function brief() {
    return {
      running, mode, repeat, lane, lastAction, lastWhy, runsThisSession,
      runSeconds: run ? +((Date.now() - run.start) / 1000).toFixed(1) : null,
      cfg: Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, +(+v).toFixed(3)])),
      coach: { labels: coach.labels, lastLabel: coach.lastLabel, advice: coach.lastAdvice, error: coach.error,
               trained: coach.trained && { acc: coach.trained.balancedAccuracy, frames: coach.trained.frames, perClass: coach.trained.perClass },
               calibrated: !!coach.calibrated },
      lastLesson, lessons: topLessons(),
    };
  }
  // the game frame publishes its status so the top page can show/read it
  setInterval(() => { if (isGameFrame()) chrome.storage.local.set({ surferStatus: { ...brief(), at: Date.now() } }).catch(() => {}); }, 700);

  // ---------- popup view ----------
  function drawView() {
    const c = gameCanvas(); if (!c) return null;
    vctx.drawImage(c, 0, 0, W, H);
    const L = lanes; if (!L) return { preview: view.toDataURL("image/jpeg", 0.7), lanes: null };
    const colour = { block: "#ff3b30", low: "#ffcc00", high: "#5ac8fa" };
    for (let l = 0; l < 3; l++) {
      vctx.lineWidth = l === lane && running ? 3 : 1.5;
      vctx.strokeStyle = l === lane && running ? "#ffffff" : "rgba(255,255,255,0.6)";
      vctx.beginPath();
      L[l].samples.forEach((s, i) => { const p = V.lanePoint(cfg, l, s.t); if (i) vctx.lineTo(p.x * W, p.y * H); else vctx.moveTo(p.x * W, p.y * H); });
      vctx.stroke();
      for (const s of L[l].samples) {
        if (!s.kind) continue;
        const p = V.lanePoint(cfg, l, s.t);
        vctx.fillStyle = colour[s.kind]; vctx.beginPath(); vctx.arc(p.x * W, p.y * H, 3.5, 0, Math.PI * 2); vctx.fill();
      }
    }
    const f = V.lanePoint(cfg, 1, 0);
    vctx.strokeStyle = "rgba(0,255,120,0.8)"; vctx.lineWidth = 1;
    vctx.strokeRect((f.x - cfg.spread * 0.15) * W, (f.y - cfg.height) * H, cfg.spread * 0.3 * W, cfg.height * H);
    return { preview: view.toDataURL("image/jpeg", 0.7), lanes: L.map((x) => ({ danger: +x.danger.toFixed(2), nearest: x.nearest })) };
  }
  function status() {
    const c = gameCanvas(); if (!c) return null;
    let v = null, error = null;
    try {
      if (!running) { const img = grab(); lanes = img ? V.analyze(img, cfg, idleState) : null; }
      v = drawView();
    } catch (e) { error = String(e && e.message || e); }
    return { found: true, host: location.host, size: `${c.width}×${c.height}`, ctx: c.dataset.surferCtx || "unknown", error,
             preview: v && v.preview, lanes: v && v.lanes, ...brief() };
  }

  function diag() {
    const host = (u) => { try { return new URL(u, location.href).host || u.slice(0, 40); } catch { return String(u).slice(0, 40); } };
    chrome.runtime.sendMessage({ diag: { url: location.href.slice(0, 90), isTop,
      canvases: [...document.querySelectorAll("canvas")].map((c) => `${c.width}×${c.height}${c.dataset.surferCtx ? " " + c.dataset.surferCtx : ""}`),
      iframes: [...document.querySelectorAll("iframe")].map((f) => host(f.src || "(no src)")) } }).catch(() => {});
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.cmd) return;
    if (msg.cmd === "diag") { diag(); return; }
    if (!isGameFrame()) return;
    if (msg.cfg) setCfg(msg.cfg);
    if (msg.cmd === "status") { sendResponse(status()); return; }
    if (msg.cmd === "key" && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(msg.key)) press(msg.key);
    command(msg.cmd).then(() => sendResponse(status()));
    return true;
  });
})();
