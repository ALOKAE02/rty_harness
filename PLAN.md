# NPCs · Build Plan (RTY Buildathon #2)

`roadtoycmu` · Track 01 · A popular game · Deadline **7:00 PM IST**

## What we're building

**Blockfall**: our own falling-block puzzle game in the browser, plus an **AI agent that takes over and plays it live**, either from a Chrome extension or from a "Let the AI play" button on the page.

The agent is a real harness, not one prompt:

| Part | What it does |
|---|---|
| **Tools** | Reads the board through the game's API, simulates every placement, presses keys |
| **Loop** | Look → plan → act → verify (did the piece land where planned? if not, re-plan) |
| **Memory** | Logs every game (score, lines, cause of death) and the strategy weights it used |
| **Self-improvement** | Between games it plays fast headless games and keeps weight changes that score better |
| **Guardrails** | Runs only on our game's domain. Esc or Stop gives control back instantly. No personal data. Never spends money or posts anything |

**Why not an AI model playing live?** A model call takes 1–3 s and a piece has to be placed in under 1 s, so the fast moves come from code in the browser. The harness around that code (memory, the tuning loop, verification, guardrails) is what makes it an agent.

**Originality rule:** this is *our* game. Never use the name "Tetris", its logo, its colour scheme, its music, or its exact look. Use generic terms: "falling blocks", "pieces", and the shapes' letter names I, O, T, S, Z, J, L.

---

## Who owns what

| Owner | Folder | Builds |
|---|---|---|
| **Kelly** | `web/` (except `web/agent/`) | The game: engine, rendering, controls, page UI, Vercel deploy |
| **Alok** | `extension/`, `web/agent/` | The agent (planner, runner, tuner, memory) and the Chrome extension |
| Both | `README.md`, `PLAN.md` | Only edit your own sections. Tell the other person when you change the contract |

**Never touch** `RTY-BRIEF.md` or `START.md`, and never rewrite git history (no force-push, rebase of pushed commits, or squash).

```
web/                   ← Vercel deploys this folder (Kelly)
  index.html
  style.css
  game/engine.js       ← pure game logic, no DOM (Kelly)
  game/main.js         ← rendering, keyboard, UI, exposes window.blockfall (Kelly)
  agent/               ← agent code (Alok)
    planner.js         ← bestMove(state, pieces, weights)
    runner.js          ← look/plan/act/verify loop against window.blockfall
    tuner.js           ← headless self-improvement using createEngine()
    memory.js          ← game log + weights (localStorage / chrome.storage)
extension/             ← Chrome MV3 extension (Alok)
  manifest.json
  popup.html / popup.js
  content.js           ← isolated-world bridge, injects web-accessible agent/runner.js as a module
  agent/               ← copied from web/agent by scripts/sync-agent.sh
scripts/sync-agent.sh  ← copies web/agent → extension/agent (Alok)
```

---

## THE CONTRACT: `window.blockfall` (v1, frozen)

This is the only thing the two halves share. Kelly implements it; Alok's agent uses it. **Do not change it without telling the other person**. If you must, bump `version` and update this section in the same commit.

### Board and coordinates
- `board[row][col]`: **20 rows × 10 columns**. Row 0 is the **top**, col 0 is the **left**.
- `0` = empty; `1`–`7` = filled (piece-type index, used only for colour).
- A piece has an origin `(x, y)` = column and row of the top-left of its shape box. A cell at offset `[dx, dy]` is on the board at `(x + dx, y + dy)`.
- Pieces spawn at **rotation 0, x = 3, y = 0**. If a spawned piece overlaps filled cells, the game is over.

### Piece definitions
- Exposed as `blockfall.pieces`: `{ I: [rot0, rot1, rot2, rot3], O: [...], ... }`. Each `rotN` is an array of 4 `[dx, dy]` cell offsets.
- Rotation keeps the origin `(x, y)` and switches to the next rotation's offsets. **No wall kicks:** if the rotated piece would overlap a wall or a block, the rotation fails (returns `false`).
- **The agent reads shapes from `blockfall.pieces` and never hard-codes them.**

### API
```js
window.blockfall = {
  version: "1",
  pieces,                        // see above
  getState(),                    // → State (a fresh copy, safe to mutate)
  input(action),                 // → boolean: did the move happen? Applied synchronously.
                                 //   actions: "left" | "right" | "rotate_cw" | "rotate_ccw"
                                 //            | "soft_drop" | "hard_drop"
                                 //   hard_drop locks immediately, clears lines, spawns the next piece.
  start(opts?),                  // opts.seed (number) → same seed = same piece order
  reset(),
  pause(), resume(),
  on(event, cb),                 // → unsubscribe fn. events below
  setAgentActive(bool),          // true: show "AI PLAYING" badge and ignore the human's
                                 //   game keys (except Esc)
  createEngine(opts?)            // → headless engine for the tuner: same getState/input/
                                 //   start API, no rendering, no timers, no gravity (inputs only)
}

State = {
  status: "ready" | "playing" | "paused" | "over",
  width: 10, height: 20,
  board: number[][],
  piece: { type: "I"|"O"|"T"|"S"|"Z"|"J"|"L", rotation: 0|1|2|3, x, y } | null,
  next: string[],                // upcoming piece types, at least 1
  pieceId: number,               // +1 every spawn (lets the agent detect a new piece)
  score: number, lines: number, level: number
}
```

### Events (`blockfall.on(name, cb)`)
| Event | Payload |
|---|---|
| `"start"` | `{ seed }` |
| `"spawn"` | `{ pieceId, piece }` |
| `"lock"` | `{ pieceId }` |
| `"lines"` | `{ count }` |
| `"gameover"` | `{ score, lines, level, durationMs, pieceCount }` |

**Esc key:** when the agent is active, the game dispatches `window.dispatchEvent(new CustomEvent("blockfall:stop-agent"))` and calls `setAgentActive(false)`. The agent listens for this and stops at once. **This is a required guardrail.**

---

## Part A: Game (Kelly)

Goal: a fun, good-looking, original falling-block game that implements the contract exactly.

1. **`web/game/engine.js`**, pure ES module with no DOM, timers or `window`:
   - `createEngine({ seed })`: board, piece definitions, a seeded RNG (e.g. mulberry32) and a 7-bag randomiser, movement and rotation without kicks, line clears, scoring, levels, game over.
   - `tick()`: applies gravity (one row down; locks if it can't). Only the browser game calls `tick` on a timer; the tuner never does.
   - The same engine runs the browser game *and* the agent's headless tuning, so the rules can never drift apart.
2. **`web/game/main.js`**: canvas rendering, gravity timer that speeds up with level, keyboard controls (arrows, Z/X or Up to rotate, Space for hard drop, P to pause, Esc), score/lines/level/next-piece panel, game-over screen. Sets up `window.blockfall` per the contract, including `on()` events and `setAgentActive()` with the "AI PLAYING" badge.
3. **`web/index.html`**: the game, plus:
   - a **"Let the AI play"** button that runs `import("./agent/runner.js")` then `runner.start()` (Alok provides `runner.js`). A **"Stop AI"** button calls `runner.stop()`.
   - an **"Agent stats" panel** with a `<div id="agent-stats">` that Alok's runner fills in (games played, best score, current weights).
   - a short "How it works" blurb and the word `roadtoycmu` in the footer.
4. **Look:** our own palette and style. No Tetris colours or music. Should work on a laptop screen.
5. **Deploy** `web/` to Vercel as early as possible, then put the URL in this file under "Links".

**Kelly's milestones**
- **16:45:** the engine works and `window.blockfall` matches the contract (ugly is fine). **Push.** Alok develops against this.
- **17:15:** deployed to Vercel, URL in "Links", keyboard play works.
- **17:45:** polish, the AI buttons wired up, stats panel, badge, Esc to stop.
- **18:15:** feature freeze, then help with the README and video.

---

## Part B: Agent and extension (Alok)

1. **`web/agent/planner.js`**, pure: `bestMove(state, pieces, weights)`. For each rotation and each valid x, drop the piece, clear lines, and score the board using aggregate height, holes, bumpiness, lines cleared and well depth. Optionally look one piece ahead using `next[0]`. Returns `{ rotation, x, score }`.
2. **`web/agent/runner.js`**: `start()` and `stop()`. On each new `pieceId` (the `spawn` event, or polling `getState` each frame):
   - **plan:** `bestMove`
   - **act:** rotate to the target, step left/right to the target x, then `hard_drop`
   - **verify:** after each input, re-read the state. If the piece isn't where it was planned, re-plan; give up after 3 tries and hard-drop.
   - Stops on `blockfall:stop-agent`, on game over (logs it), or when `stop()` is called.
3. **`web/agent/memory.js`**: game log + current and best weights. Uses `localStorage` on the page and `chrome.storage.local` in the extension.
4. **`web/agent/tuner.js`**: between games, runs N headless games with `blockfall.createEngine({ seed })` on fixed seeds, nudges the weights (hill climbing), and keeps the changes that clear more lines. Updates `#agent-stats`.
5. **`extension/`** (Manifest V3):
   - The popup has **Take over / Stop** buttons and shows stats.
   - `content.js` (isolated world) injects the agent as a web-accessible module script into the page, then relays popup commands through `window.postMessage`.
   - **Guardrail:** `host_permissions` and `matches` are only our Vercel domain plus `http://localhost/*`. The agent also refuses to run if `window.blockfall?.version !== "1"`.
6. **README sections:** how the harness works, the bias statement (the agent only sees board cells; it never sees or scores people, has no personal data and no identity inputs), how to install the extension (zip + 3 steps), and the models/libraries used.

**Alok's milestones**
- **16:45:** planner working against a local mock state.
- **17:15:** runner plays Kelly's game in the page.
- **17:45:** extension takes over on the deployed URL; memory works.
- **18:15:** tuner + stats; feature freeze.
- **18:15–18:45:** README, demo video (1–2 min), check every link in a logged-out browser.

---

## Staying in sync
- Both push to `main` with small commits. Run `git pull --rebase` before every push. Each person stays in their own folders, so conflicts should be rare.
- The contract section above is the source of truth. If the code and this file disagree, fix the code or update both in one commit and tell the other person.
- Checkpoints in person: **16:45, 17:15, 17:45, 18:15**.

## Links (fill these in)
- Live game: _TBD (Kelly)_
- Demo video: _TBD_ (Drive → "Anyone with the link: Viewer")
- Extension zip: _TBD (Alok)_
