// Blockfall agent: fills the page's #agent-stats panel (if the page has one).
// Plain text lines so it inherits the game's own theme. textContent only.

import { summary } from "./memory.js";

function line(label, value) {
  const row = document.createElement("div");
  const l = document.createElement("span");
  l.className = "note";
  l.textContent = label + " ";
  const v = document.createElement("span");
  v.textContent = value;
  row.append(l, v);
  return row;
}

const fmtW = (w) =>
  `hgt ${w.height.toFixed(2)} · lns ${w.lines.toFixed(2)} · hol ${w.holes.toFixed(2)} · bmp ${w.bumpiness.toFixed(2)}`;

/** live: the runner's getStats() while playing, or null */
export function render(live) {
  const el = typeof document !== "undefined" && document.getElementById("agent-stats");
  if (!el) return;
  const m = summary();
  const rows = [];
  if (live) {
    const checked = live.verified + live.mismatches;
    rows.push(line("now:", `${live.pieces} pcs · ${checked ? live.verified + "/" + checked : "-"} verified · ${live.avgPlanMs} ms/plan · ${live.replans} replans`));
  }
  if (!m.games && !live) {
    el.replaceChildren(line("", "No AI games yet."));
    return;
  }
  if (m.games) {
    rows.push(line("games:", `${m.games} · best ${m.bestLines} lines (${m.bestScore.toLocaleString()} pts)`));
    rows.push(line("avg last 5:", `${m.avgLinesLast5} lines`));
    if (m.last) rows.push(line("last:", `${m.last.lines} lines · ${m.last.cause}`));
    if (m.verifiedPct !== null) rows.push(line("plan match:", `${m.verifiedPct}%`));
  }
  rows.push(line("weights:", fmtW(m.weights)));
  if (m.tunings) rows.push(line("self-tuned:", `${m.tunings}×`));
  el.replaceChildren(...rows);
}

export default { render };
