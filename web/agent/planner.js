// Blockfall agent: planner. Pure ES module, no DOM or window.
// Given a game state (contract v1), find the best place for the current piece
// and the exact key sequence that gets it there.
//
// Model of play (matches the engine: no wall kicks, cw = rotation + 1):
//   rotate in place at the current (x, y) → shift left/right at that y → hard_drop.
// A placement is only a candidate if every step of that path is legal, so the
// runner never tries a move the game will reject (unless gravity moved the piece
// in between, which the runner's verify step handles).

// Default weights: a well-known linear evaluation for falling-block games
// (aggregate height, lines, holes, bumpiness), plus small extra terms.
// The tuner adjusts these at runtime; memory stores the best set.
export const DEFAULT_WEIGHTS = Object.freeze({
  height: -0.510066,   // sum of column heights
  lines: 0.760666,     // lines cleared by the placement
  holes: -0.35663,     // empty cells with a filled cell somewhere above
  bumpiness: -0.184483, // sum of |height difference| between neighbouring columns
  maxHeight: -0.05,    // tallest column (extra danger near the top)
  wells: -0.05,        // depth of wells deeper than 2 (except the deepest one)
});

const GAME_OVER_SCORE = -1e9;

// ---------- board helpers ----------

export function fits(board, cells, x, y) {
  const h = board.length, w = board[0].length;
  for (const [dx, dy] of cells) {
    const cx = x + dx, cy = y + dy;
    if (cx < 0 || cx >= w || cy >= h) return false;
    if (cy >= 0 && board[cy][cx]) return false;
  }
  return true;
}

export function dropY(board, cells, x, y) {
  while (fits(board, cells, x, y + 1)) y++;
  return y;
}

// Place cells and clear full rows. Returns { board, lines, overflow }.
// overflow = a locked cell is above the top of the board (counts as losing).
export function placeAndClear(board, cells, x, y) {
  const w = board[0].length;
  const next = board.map((r) => r.slice());
  let overflow = false;
  for (const [dx, dy] of cells) {
    const cy = y + dy;
    if (cy < 0) overflow = true;
    else next[cy][x + dx] = 9;
  }
  const kept = next.filter((row) => !row.every((v) => v));
  const lines = next.length - kept.length;
  while (kept.length < next.length) kept.unshift(new Array(w).fill(0));
  return { board: kept, lines, overflow };
}

export function features(board) {
  const h = board.length, w = board[0].length;
  const heights = new Array(w).fill(0);
  let holes = 0;
  for (let c = 0; c < w; c++) {
    let seen = false;
    for (let r = 0; r < h; r++) {
      if (board[r][c]) {
        if (!seen) { heights[c] = h - r; seen = true; }
      } else if (seen) holes++;
    }
  }
  let height = 0, bumpiness = 0, maxHeight = 0;
  for (let c = 0; c < w; c++) {
    height += heights[c];
    if (heights[c] > maxHeight) maxHeight = heights[c];
    if (c > 0) bumpiness += Math.abs(heights[c] - heights[c - 1]);
  }
  // wells: columns lower than both neighbours (walls count as tall).
  const depths = [];
  for (let c = 0; c < w; c++) {
    const left = c === 0 ? Infinity : heights[c - 1];
    const right = c === w - 1 ? Infinity : heights[c + 1];
    const d = Math.min(left, right) - heights[c];
    if (d > 0 && d !== Infinity) depths.push(d);
  }
  depths.sort((a, b) => b - a);
  // one deep well is fine (it's where the long piece goes); penalise the rest
  const wells = depths.slice(1).reduce((s, d) => s + (d > 2 ? d - 2 : 0), 0);
  return { heights, height, holes, bumpiness, maxHeight, wells };
}

export function evaluate(board, lines, weights = DEFAULT_WEIGHTS) {
  const f = features(board);
  return (
    weights.height * f.height +
    weights.lines * lines +
    weights.holes * f.holes +
    weights.bumpiness * f.bumpiness +
    (weights.maxHeight || 0) * f.maxHeight +
    (weights.wells || 0) * f.wells
  );
}

// ---------- candidate generation ----------

// All reachable final placements for `piece` on `board`, with the key path.
export function candidates(board, pieces, piece) {
  const rots = pieces[piece.type];
  if (!rots) return [];
  const out = [];
  const seen = new Set();
  const { x: x0, y: y0 } = piece;
  const r0 = piece.rotation || 0;
  if (!fits(board, rots[r0], x0, y0)) return out;

  for (let delta = 0; delta < 4; delta++) {
    // delta 1,2 → cw steps; delta 3 → one ccw step
    const steps = delta === 3 ? ["rotate_ccw"] : Array(delta).fill("rotate_cw");
    let r = r0, ok = true;
    for (const s of steps) {
      r = (r + (s === "rotate_cw" ? 1 : 3)) % 4;
      if (!fits(board, rots[r], x0, y0)) { ok = false; break; }
    }
    if (!ok) continue;
    const cells = rots[r];
    const shapeKey = cells.map(([a, b]) => a + "," + b).sort().join(";");

    // sweep left and right from x0 at height y0
    for (const dir of [0, -1, 1]) {
      let x = x0;
      const moves = [];
      while (true) {
        if (dir !== 0) {
          if (!fits(board, cells, x + dir, y0)) break;
          x += dir;
          moves.push(dir < 0 ? "left" : "right");
        }
        const y = dropY(board, cells, x, y0);
        // de-duplicate identical final cell sets (e.g. the square piece's 4 rotations)
        const key = shapeKey + "@" + cells.map(([a, b]) => (x + a) + "," + (y + b)).sort().join(";");
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            rotation: r, x, y, cells,
            path: [...steps, ...moves, "hard_drop"],
          });
        }
        if (dir === 0) break;
      }
    }
  }
  return out;
}

// ---------- search ----------

function spawnPiece(type) {
  return { type, rotation: 0, x: 3, y: 0 };
}

// Best score achievable with the next piece on `board` (one-ply lookahead).
function bestFollowUp(board, pieces, nextType, weights, linesSoFar) {
  const spawn = spawnPiece(nextType);
  if (!fits(board, pieces[nextType][0], spawn.x, spawn.y)) return GAME_OVER_SCORE;
  let best = GAME_OVER_SCORE;
  for (const c of candidates(board, pieces, spawn)) {
    const res = placeAndClear(board, c.cells, c.x, c.y);
    if (res.overflow) continue;
    const s = evaluate(res.board, linesSoFar + res.lines, weights);
    if (s > best) best = s;
  }
  return best;
}

/**
 * Choose the best move for the current piece.
 * @param {object} state   contract v1 State (needs board, piece, next)
 * @param {object} pieces  blockfall.pieces (never hard-coded here)
 * @param {object} weights evaluation weights (DEFAULT_WEIGHTS if omitted)
 * @param {object} opts    { lookahead: true }
 * @returns {{rotation,x,y,path,lines,score}|null} null if there's no piece
 */
export function bestMove(state, pieces, weights = DEFAULT_WEIGHTS, opts = {}) {
  const lookahead = opts.lookahead !== false;
  const { board, piece } = state;
  if (!piece || !board || !pieces) return null;
  const nextType = lookahead && state.next && state.next[0] && pieces[state.next[0]] ? state.next[0] : null;

  let best = null;
  for (const c of candidates(board, pieces, piece)) {
    const res = placeAndClear(board, c.cells, c.x, c.y);
    let score;
    if (res.overflow) score = GAME_OVER_SCORE;
    else if (nextType) score = bestFollowUp(res.board, pieces, nextType, weights, res.lines);
    else score = evaluate(res.board, res.lines, weights);
    // tie-break: fewer key presses, then leftmost (keeps behaviour deterministic)
    if (
      !best ||
      score > best.score ||
      (score === best.score && c.path.length < best.path.length)
    ) {
      best = { rotation: c.rotation, x: c.x, y: c.y, path: c.path, lines: res.lines, score };
    }
  }
  return best;
}
