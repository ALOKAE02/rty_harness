// Planner tests. Run: node --test scripts/
import test from "node:test";
import assert from "node:assert/strict";
import {
  bestMove, candidates, features, fits, placeAndClear, DEFAULT_WEIGHTS,
} from "../web/agent/planner.js";
import { createEngine, PIECES } from "../web/game/engine.js";

const W = 10, H = 20;
const empty = () => Array.from({ length: H }, () => new Array(W).fill(0));
const spawn = (type) => ({ type, rotation: 0, x: 3, y: 0 });

// Replay a path with the engine's rules; returns the final piece or throws.
function replay(board, piece, path) {
  let p = { ...piece };
  for (const a of path) {
    const n = { ...p };
    if (a === "left") n.x--;
    else if (a === "right") n.x++;
    else if (a === "rotate_cw") n.rotation = (n.rotation + 1) % 4;
    else if (a === "rotate_ccw") n.rotation = (n.rotation + 3) % 4;
    else if (a === "hard_drop") {
      while (fits(board, PIECES[n.type][n.rotation], n.x, n.y + 1)) n.y++;
    }
    assert.ok(fits(board, PIECES[n.type][n.rotation], n.x, n.y), `illegal step ${a} in ${path}`);
    p = n;
  }
  return p;
}

test("empty board: returns a legal move ending in hard_drop", () => {
  for (const t of Object.keys(PIECES)) {
    const m = bestMove({ board: empty(), piece: spawn(t), next: ["T"] }, PIECES);
    assert.ok(m, t);
    assert.equal(m.path.at(-1), "hard_drop");
    const end = replay(empty(), spawn(t), m.path);
    assert.equal(end.x, m.x);
    assert.equal(end.y, m.y);
    assert.equal(end.rotation, m.rotation);
  }
});

test("takes an open 4-line clear with the long piece", () => {
  const b = empty();
  for (let r = 16; r < 20; r++) for (let c = 0; c < 9; c++) b[r][c] = 1; // col 9 open
  const m = bestMove({ board: b, piece: spawn("I"), next: ["O"] }, PIECES);
  assert.equal(m.lines, 4);
});

test("does not create a hole when a hole-free spot exists", () => {
  const b = empty();
  for (let c = 0; c < 5; c++) b[19][c] = 1; // a step: left half one high
  const m = bestMove({ board: b, piece: spawn("O"), next: ["I"] }, PIECES, DEFAULT_WEIGHTS, { lookahead: false });
  const res = placeAndClear(b, PIECES.O[m.rotation], m.x, m.y);
  assert.equal(features(res.board).holes, 0);
});

test("every candidate path is legal on random boards (no wall kicks)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 200; i++) {
    const b = empty();
    for (let c = 0; c < W; c++) {
      const h = Math.floor(rnd() * 14);
      for (let r = H - h; r < H; r++) if (rnd() < 0.85) b[r][c] = 1;
    }
    for (const t of Object.keys(PIECES)) {
      if (!fits(b, PIECES[t][0], 3, 0)) continue;
      for (const c of candidates(b, PIECES, spawn(t))) {
        const end = replay(b, spawn(t), c.path);
        assert.equal(end.x, c.x); assert.equal(end.y, c.y);
      }
    }
  }
});

test("respects blocked paths: a tall wall stops sideways moves", () => {
  const b = empty();
  for (let r = 2; r < H; r++) b[r][2] = 1; // wall in column 2 from row 2 down
  const cands = candidates(b, PIECES, spawn("I"));
  // flat I at y=0 sits on row 1, so it can slide over the wall; but nothing may
  // end up overlapping the wall or the walls of the board
  for (const c of cands) replay(b, spawn("I"), c.path);
  assert.ok(cands.length > 0);
});

test("features: heights, holes, bumpiness", () => {
  const b = empty();
  b[18][0] = 1; // column 0 height 2 with a hole under it
  b[19][1] = 1;
  const f = features(b);
  assert.equal(f.heights[0], 2);
  assert.equal(f.heights[1], 1);
  assert.equal(f.holes, 1);
  assert.equal(f.bumpiness, 1 + 1);
});

test("plays full games on Kelly's real engine and clears lots of lines", () => {
  const results = [];
  for (const seed of [1, 2, 3]) {
    const eng = createEngine({ seed });
    let pieces = 0;
    while (eng.getState().status === "playing" && pieces < 500) {
      const s = eng.getState();
      const m = bestMove(s, eng.pieces);
      assert.ok(m, "no move");
      for (const a of m.path) assert.ok(eng.input(a), `engine rejected ${a}`);
      pieces++;
    }
    const s = eng.getState();
    results.push({ seed, pieces, lines: s.lines, status: s.status });
  }
  console.log("full games:", results);
  for (const r of results) {
    assert.equal(r.status, "playing", `died on seed ${r.seed} after ${r.pieces} pieces`);
    assert.ok(r.lines >= 150, `only ${r.lines} lines on seed ${r.seed}`);
  }
});

test("fast enough for live play (< 15 ms per decision)", () => {
  const eng = createEngine({ seed: 42 });
  for (let i = 0; i < 60; i++) {
    const m = bestMove(eng.getState(), eng.pieces);
    for (const a of m.path) eng.input(a);
  }
  const t0 = performance.now();
  const N = 200;
  for (let i = 0; i < N; i++) bestMove(eng.getState(), eng.pieces);
  const ms = (performance.now() - t0) / N;
  console.log(`avg decision time: ${ms.toFixed(2)} ms`);
  assert.ok(ms < 15);
});
