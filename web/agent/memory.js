// Blockfall agent: memory. What the agent remembers between games.
//
// Stored in the game page's localStorage, so the "Let the AI play" button and
// the Chrome extension (which runs the same agent code inside the page) share
// one memory. It only holds game numbers and strategy weights: no personal data.

import { DEFAULT_WEIGHTS, features } from "./planner.js";

const KEY = "blockfall-agent-memory-v1";
const MAX_GAMES = 50;

function blank() {
  return {
    version: 1,
    games: [],                       // newest last, capped at MAX_GAMES
    weights: { ...DEFAULT_WEIGHTS }, // weights the agent plays with next
    best: null,                      // { weights, lines, score, at }
    totals: { games: 0, lines: 0, pieces: 0 },
    tuning: [],                      // tuner log: { at, from, to, gainLines }
  };
}

// storage can be missing or throw (private mode, blocked site data): fall back to RAM
let ram = null;
function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const m = JSON.parse(raw);
      if (m && m.version === 1) return { ...blank(), ...m };
    }
  } catch { /* fall through */ }
  return ram ? structuredClone(ram) : blank();
}
function write(m) {
  ram = structuredClone(m);
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* RAM only */ }
  window.dispatchEvent(new CustomEvent("blockfall-agent:memory", { detail: summary(m) }));
}

export function load() { return read(); }

export function getWeights() {
  return { ...DEFAULT_WEIGHTS, ...read().weights };
}

export function setWeights(weights, note) {
  const m = read();
  const from = m.weights;
  m.weights = { ...DEFAULT_WEIGHTS, ...weights };
  if (note) m.tuning = [...m.tuning, { at: Date.now(), from, to: m.weights, ...note }].slice(-MAX_GAMES);
  write(m);
}

// Describe why a game ended, from the final board.
export function causeOfDeath(board) {
  if (!board) return "unknown";
  const f = features(board);
  if (f.holes >= 8) return `buried: ${f.holes} holes under the stack`;
  if (f.bumpiness >= 20) return `jagged stack (bumpiness ${f.bumpiness})`;
  if (f.maxHeight >= board.length - 1) return "topped out";
  return `stack too high (max ${f.maxHeight} rows)`;
}

/** Record a finished game. `game` comes from the runner's gameover event. */
export function recordGame(game) {
  const m = read();
  const entry = {
    at: Date.now(),
    score: game.score | 0,
    lines: game.lines | 0,
    level: game.level | 0,
    pieces: game.pieces | 0,
    durationMs: game.durationMs | 0,
    verified: game.verified | 0,
    mismatches: game.mismatches | 0,
    replans: game.replans | 0,
    forcedDrops: game.forcedDrops | 0,
    cause: game.cause || "unknown",
    weights: game.weights || m.weights,
  };
  m.games = [...m.games, entry].slice(-MAX_GAMES);
  m.totals.games += 1;
  m.totals.lines += entry.lines;
  m.totals.pieces += entry.pieces;
  if (!m.best || entry.lines > m.best.lines || (entry.lines === m.best.lines && entry.score > m.best.score)) {
    m.best = { weights: entry.weights, lines: entry.lines, score: entry.score, at: entry.at };
  }
  write(m);
  return entry;
}

export function summary(m = read()) {
  const last = m.games[m.games.length - 1] || null;
  const recent = m.games.slice(-5);
  const avg = recent.length ? Math.round(recent.reduce((s, g) => s + g.lines, 0) / recent.length) : 0;
  const ver = m.games.reduce((s, g) => s + g.verified, 0);
  const mis = m.games.reduce((s, g) => s + g.mismatches, 0);
  return {
    games: m.totals.games,
    totalLines: m.totals.lines,
    bestLines: m.best ? m.best.lines : 0,
    bestScore: m.best ? m.best.score : 0,
    avgLinesLast5: avg,
    verifiedPct: ver + mis ? Math.round((100 * ver) / (ver + mis)) : null,
    last,
    weights: { ...DEFAULT_WEIGHTS, ...m.weights },
    tunings: m.tuning.length,
  };
}

/** Wipe the agent's memory (only when a human asks for it). */
export function clear() {
  ram = null;
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  write(blank());
}

export default { load, getWeights, setWeights, recordGame, summary, causeOfDeath, clear };
