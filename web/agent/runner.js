// Blockfall agent: runner. The live loop that plays the game in the page.
//
//   look   → blockfall.getState()
//   plan   → planner.bestMove() gives a target pose and a key path
//   act    → press one key every `speedMs` via blockfall.input()
//   verify → a rejected key or a wrong pose before the drop triggers a re-plan
//            from wherever the piece really is (gravity keeps moving it);
//            after the drop, the lines actually cleared are compared to the plan.
//
// Guardrails: only runs against contract v1, stops instantly on Esc
// (blockfall:stop-agent), on game over, or on stop(). It only ever calls the
// game's own input API: no network, no storage of personal data.

import { bestMove, DEFAULT_WEIGHTS } from "./planner.js";
import * as memory from "./memory.js";
import { render as renderPanel } from "./panel.js";

const MAX_REPLANS = 3;

let running = false;
let timer = null;
let game = null;
let speedMs = 60;
let weights = { ...DEFAULT_WEIGHTS };
let unsubs = [];

// per-piece plan
let plan = null;        // { pieceId, rotation, x, lines, queue: [...actions] }
let replans = 0;
let pendingCheck = null; // { pieceId, expectedLines }
let linesThisDrop = 0;

const stats = newStats();
function newStats() {
  return {
    pieces: 0, keys: 0, replans: 0, forcedDrops: 0,
    verified: 0, mismatches: 0, planMsTotal: 0, startedAt: 0,
  };
}

function emit(type, detail) {
  window.dispatchEvent(new CustomEvent("blockfall-agent:" + type, { detail }));
}

function makePlan(state) {
  const t0 = performance.now();
  const m = bestMove(state, game.pieces, weights);
  stats.planMsTotal += performance.now() - t0;
  if (!m) return null;
  return { pieceId: state.pieceId, rotation: m.rotation, x: m.x, lines: m.lines, queue: m.path.slice() };
}

function step() {
  timer = null;
  if (!running) return;
  const s = game.getState();

  if (s.status === "over") return finish("gameover");
  if (s.status !== "playing" || !s.piece) return schedule();

  // a new piece has spawned: check the previous drop, then plan this one
  if (!plan || plan.pieceId !== s.pieceId) {
    if (pendingCheck) {
      if (linesThisDrop === pendingCheck.expectedLines) stats.verified++;
      else stats.mismatches++;
      pendingCheck = null;
    }
    plan = makePlan(s);
    replans = 0;
    if (!plan) return schedule();
  }

  let action = plan.queue[0];

  // verify the pose before committing the drop
  if (action === "hard_drop" && (s.piece.rotation !== plan.rotation || s.piece.x !== plan.x)) {
    if (!replan(s)) return schedule();
    action = plan.queue[0];
  }

  // hard_drop locks and clears lines synchronously, so reset the counter first
  if (action === "hard_drop") linesThisDrop = 0;
  const ok = game.input(action);
  stats.keys++;
  if (!ok) {
    // the game rejected the key (the piece fell or the board changed): re-plan
    replan(game.getState());
    return schedule();
  }
  plan.queue.shift();

  if (action === "hard_drop") {
    stats.pieces++;
    pendingCheck = { pieceId: plan.pieceId, expectedLines: plan.lines };
    emit("move", { pieceId: plan.pieceId, rotation: plan.rotation, x: plan.x, lines: plan.lines });
    renderPanel(getStats());
  }
  schedule();
}

// Re-plan from the piece's current pose. After MAX_REPLANS, just drop it.
function replan(state) {
  stats.replans++;
  replans++;
  if (replans > MAX_REPLANS || !state.piece) {
    stats.forcedDrops++;
    plan = { pieceId: state.pieceId, rotation: state.piece?.rotation, x: state.piece?.x, lines: 0, queue: ["hard_drop"] };
    return true;
  }
  const p = makePlan(state);
  if (!p) return false;
  plan = p;
  return true;
}

function schedule() {
  if (running && timer === null) timer = setTimeout(step, speedMs);
}

function onStopEvent() { stop("esc"); }

function finish(reason) {
  const s = game ? game.getState() : null;
  const summary = getStats();
  stop(reason);
  if (reason === "gameover" && s) {
    const entry = memory.recordGame({
      ...summary, score: s.score, lines: s.lines, level: s.level,
      weights: { ...weights }, cause: memory.causeOfDeath(s.board),
    });
    renderPanel(null);
    emit("gameover", entry);
  }
}

/**
 * Start playing. Returns true if the agent started.
 * opts: { speedMs = 60, weights = DEFAULT_WEIGHTS }
 */
export function start(opts = {}) {
  if (running) return true;
  game = window.blockfall;
  if (!game || game.version !== "1") {
    console.warn("[blockfall-agent] window.blockfall contract v1 not found; refusing to run.");
    return false;
  }
  if (typeof opts.speedMs === "number") speedMs = Math.max(0, opts.speedMs);
  // play with what memory says is the current strategy, unless told otherwise
  weights = opts.weights ? { ...DEFAULT_WEIGHTS, ...opts.weights } : memory.getWeights();

  Object.assign(stats, newStats(), { startedAt: Date.now() });
  plan = null; pendingCheck = null; linesThisDrop = 0;

  if (game.getState().status !== "playing") game.start();
  game.setAgentActive(true);

  unsubs = [
    game.on("lines", (e) => { linesThisDrop += e.count; }),
    game.on("gameover", () => { if (running) finish("gameover"); }),
  ];
  window.addEventListener("blockfall:stop-agent", onStopEvent);

  running = true;
  emit("start", { speedMs, weights: { ...weights } });
  renderPanel(getStats());
  schedule();
  return true;
}

/** Stop immediately and hand control back to the human. */
export function stop(reason = "stopped") {
  if (!running) return;
  running = false;
  if (timer !== null) { clearTimeout(timer); timer = null; }
  unsubs.forEach((u) => u && u());
  unsubs = [];
  window.removeEventListener("blockfall:stop-agent", onStopEvent);
  if (game && reason !== "esc" && reason !== "gameover") game.setAgentActive(false);
  emit("stop", { reason, ...getStats() });
  if (reason !== "gameover") renderPanel(null);
}

export function isRunning() { return running; }
export function setSpeed(ms) { speedMs = Math.max(0, ms); }
export function setWeights(w) { weights = { ...DEFAULT_WEIGHTS, ...w }; }
export function getWeights() { return { ...weights }; }

export function getStats() {
  return {
    ...stats,
    avgPlanMs: stats.pieces ? +(stats.planMsTotal / Math.max(1, stats.pieces)).toFixed(2) : 0,
    durationMs: stats.startedAt ? Date.now() - stats.startedAt : 0,
  };
}

export { memory };
export default { start, stop, isRunning, setSpeed, setWeights, getWeights, getStats, memory };

// show remembered stats as soon as the agent code loads
renderPanel(null);
