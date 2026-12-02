// Blockfall engine: pure game logic. No DOM, no timers, no window.
// Same module runs the browser game and the agent's headless tuning.

export const WIDTH = 10;
export const HEIGHT = 20;
export const TYPES = ["I", "O", "T", "S", "Z", "J", "L"];
export const TYPE_INDEX = { I: 1, O: 2, T: 3, S: 4, Z: 5, J: 6, L: 7 };

// rotation-0 cells inside an n×n box, [dx, dy]
const BASE = {
  I: { n: 4, c: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { n: 2, c: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  T: { n: 3, c: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { n: 3, c: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { n: 3, c: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { n: 3, c: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { n: 3, c: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

function buildPieces() {
  const out = {};
  for (const t of TYPES) {
    const { n, c } = BASE[t];
    const rots = [c.map(([x, y]) => [x, y])];
    for (let r = 1; r < 4; r++) {
      // rotate previous clockwise inside the n×n box
      rots.push(rots[r - 1].map(([x, y]) => [n - 1 - y, x]));
    }
    out[t] = rots;
  }
  return out;
}
export const PIECES = buildPieces();

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINE_POINTS = [0, 100, 300, 500, 800];

export function createEngine(opts = {}) {
  const autoStart = opts.autoStart !== false;
  const listeners = {};
  let st;

  function emit(name, payload) {
    (listeners[name] || []).slice().forEach((cb) => cb(payload));
  }
  function on(name, cb) {
    (listeners[name] = listeners[name] || []).push(cb);
    return () => { listeners[name] = listeners[name].filter((f) => f !== cb); };
  }

  function emptyBoard() {
    return Array.from({ length: HEIGHT }, () => new Array(WIDTH).fill(0));
  }

  function refill() {
    while (st.queue.length < 8) {
      const bag = TYPES.slice();
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(st.rng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      st.queue.push(...bag);
    }
  }

  function collides(type, rotation, x, y) {
    for (const [dx, dy] of PIECES[type][rotation]) {
      const cx = x + dx, cy = y + dy;
      if (cx < 0 || cx >= WIDTH || cy >= HEIGHT) return true;
      if (cy >= 0 && st.board[cy][cx]) return true;
    }
    return false;
  }

  function spawn() {
    refill();
    const type = st.queue.shift();
    refill();
    st.piece = { type, rotation: 0, x: 3, y: 0 };
    st.pieceId += 1;
    if (collides(type, 0, 3, 0)) {
      st.status = "over";
      emit("spawn", { pieceId: st.pieceId, piece: { ...st.piece } });
      emit("gameover", {
        score: st.score, lines: st.lines, level: level(),
        durationMs: Date.now() - st.startedAt, pieceCount: st.pieceId - 1,
      });
      return;
    }
    emit("spawn", { pieceId: st.pieceId, piece: { ...st.piece } });
  }

  const level = () => Math.floor(st.lines / 10) + 1;

  function lock() {
    const p = st.piece;
    const idx = TYPE_INDEX[p.type];
    for (const [dx, dy] of PIECES[p.type][p.rotation]) {
      const cy = p.y + dy;
      if (cy >= 0) st.board[cy][p.x + dx] = idx;
    }
    const lockedId = st.pieceId;
    st.piece = null;
    emit("lock", { pieceId: lockedId });
    let cleared = 0;
    for (let r = HEIGHT - 1; r >= 0; r--) {
      if (st.board[r].every((v) => v)) {
        st.board.splice(r, 1);
        st.board.unshift(new Array(WIDTH).fill(0));
        cleared++;
        r++; // re-check same index
      }
    }
    if (cleared) {
      st.score += LINE_POINTS[cleared] * level();
      st.lines += cleared;
      emit("lines", { count: cleared });
    }
    spawn();
  }

  function start(o = {}) {
    const seed = o.seed !== undefined ? o.seed : (opts.seed !== undefined ? opts.seed : (Math.random() * 2 ** 32) >>> 0);
    st = {
      status: "playing", board: emptyBoard(), piece: null, queue: [],
      pieceId: 0, score: 0, lines: 0, seed, rng: mulberry32(seed), startedAt: Date.now(),
    };
    emit("start", { seed });
    spawn();
  }

  function reset() {
    st = {
      status: "ready", board: emptyBoard(), piece: null, queue: [], pieceId: 0,
      score: 0, lines: 0, seed: 0, rng: mulberry32(0), startedAt: Date.now(),
    };
    refill();
  }

  function getState() {
    return {
      status: st.status, width: WIDTH, height: HEIGHT,
      board: st.board.map((r) => r.slice()),
      piece: st.piece ? { ...st.piece } : null,
      next: st.queue.slice(0, 3),
      pieceId: st.pieceId, score: st.score, lines: st.lines, level: level(),
    };
  }

  function input(action) {
    if (st.status !== "playing" || !st.piece) return false;
    const p = st.piece;
    switch (action) {
      case "left": if (collides(p.type, p.rotation, p.x - 1, p.y)) return false; p.x -= 1; return true;
      case "right": if (collides(p.type, p.rotation, p.x + 1, p.y)) return false; p.x += 1; return true;
      case "rotate_cw":
      case "rotate_ccw": {
        const r = (p.rotation + (action === "rotate_cw" ? 1 : 3)) % 4; // no wall kicks
        if (collides(p.type, r, p.x, p.y)) return false;
        p.rotation = r; return true;
      }
      case "soft_drop":
        if (collides(p.type, p.rotation, p.x, p.y + 1)) return false;
        p.y += 1; st.score += 1; return true;
      case "hard_drop": {
        let rows = 0;
        while (!collides(p.type, p.rotation, p.x, p.y + 1)) { p.y += 1; rows++; }
        st.score += rows * 2;
        lock();
        return true;
      }
      default: return false;
    }
  }

  // gravity step: one row down, lock if it can't. Only the browser calls this (on a timer).
  function tick() {
    if (st.status !== "playing" || !st.piece) return;
    const p = st.piece;
    if (collides(p.type, p.rotation, p.x, p.y + 1)) lock(); else p.y += 1;
  }

  function pause() { if (st.status === "playing") st.status = "paused"; }
  function resume() { if (st.status === "paused") st.status = "playing"; }

  // where the current piece would land (for the ghost); not part of the frozen contract
  function ghostY() {
    if (!st.piece) return null;
    const p = st.piece; let y = p.y;
    while (!collides(p.type, p.rotation, p.x, y + 1)) y++;
    return y;
  }

  reset();
  if (autoStart) start();

  return { pieces: PIECES, getState, input, tick, start, reset, pause, resume, on, ghostY };
}
