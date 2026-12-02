# NPCs · Build Plan v2 (RTY Buildathon #2)

`roadtoycmu` · Track 01 · A popular game · Deadline **7:00 PM IST**

> v2: we switched from the falling-block game to a three-lane runner. Old code is in git history (up to `9f861ba`).

## What we're building

**Streakline**: our own endless three-lane runner in the browser (switch lanes, jump over low barriers, roll under high ones, dodge trains, grab coins), plus an **AI agent that plays it live**, from a "Let the AI run" button on the page or from a Chrome extension. A **"Race the AI"** mode runs you and the agent on the same seed side by side.

**Originality rule:** the game is ours. Never use the name "Subway Surfers" (or any other game's name), its characters, art, music or exact look. Generic words only: lanes, runner, trains, barriers, coins.

### The agent is a real harness, not one prompt

| Part | What it does |
|---|---|
| **Observe** | Reads the game through `window.streakline.getState()`: lane, height, speed, every obstacle and coin in the next ~80 m |
| **Plan** | **Model-based look-ahead**: clones the real engine, rolls out candidate action sequences about 1.5 s ahead, scores survival + coins + risk, picks the best first move. It plays against the same rules the game uses, so there is no guessing |
| **Act** | Presses keys through `input()` |
| **Verify** | After each action, checks the real state matches the predicted one; if not, re-plans |
| **Memory** | Logs every run (score, distance, coins, cause of death, weights used) |
| **Self-improvement** | Between runs, plays fast headless seeds with `createEngine()` and keeps risk-weight changes that score better |
| **Guardrails** | Runs only on our game (`version` check) and our domain. Esc or Stop hands control back instantly. No personal data. Never spends money or posts anything without a human OK |
| **Stretch** | A Claude "coach" reads the crash log after a run and suggests weight changes (key kept server-side, human approves spend) |

**Why not a model playing live?** A model call takes 1–3 s; the game moves faster than that. The fast loop is code; the model, if used, works between runs.

---

## Who owns what

| Owner | Folder | Builds |
|---|---|---|
| **Kelly** | `web/` except `web/agent/` | Engine, rendering, controls, page UI, Race mode, Vercel deploy |
| **Alok** | `extension/`, `web/agent/`, `scripts/` | Planner, runner, tuner, memory, Chrome extension |
| Both | `README.md`, `PLAN.md` | Edit only your own sections; tell the other person when the contract changes |

Never touch `RTY-BRIEF.md` or `START.md`. Never rewrite pushed history.

```
web/                   ← Vercel deploys this folder (Kelly)
  index.html, style.css
  game/engine.js       ← pure deterministic logic, no DOM (Kelly)
  game/main.js         ← rendering, input, UI, exposes window.streakline (Kelly)
  agent/               ← Alok: planner.js, runner.js, tuner.js, memory.js, panel.js
extension/             ← Chrome MV3 extension (Alok)
```

---

## THE CONTRACT: `window.streakline` (v1, frozen)

Kelly implements it; Alok's agent uses it. Change it only after telling the other person; bump `version` and edit this section in the same commit.

### World
- **3 lanes**: `0` left, `1` middle, `2` right.
- `z` = distance **ahead of the runner** in metres (0 = the runner). Obstacles move toward z = 0 as the game runs.
- Fixed physics step `dt = 1/60` s. The engine is fully deterministic from its `seed`.

### Obstacles (`type`)
| type | how to pass it |
|---|---|
| `low` | **jump** over it (be airborne when it reaches you). Rolling or running into it crashes |
| `high` | **roll** under it. Jumping into it crashes |
| `train` | **change lane**. It is a long solid block (`len` metres); there is no way over or under it |
| `coin` | collect by being in its lane at z≈0 (any height) |

The generator always leaves at least one lane passable (possibly needing a jump or roll). Obstacles occupy `[z, z + len]`; `low`/`high` have `len = 1`.

### API
```js
window.streakline = {
  version: "1",
  params,                 // { lanes:3, dt, jumpTime, rollTime, runnerLen, horizon, ... } physics numbers; agents read, never hard-code
  getState(),             // → State (fresh copy)
  input(action),          // → boolean (did it take effect). "left" | "right" | "jump" | "roll"
  start(opts?),           // opts.seed (number): same seed → same course
  reset(), pause(), resume(),
  on(event, cb),          // → unsubscribe fn
  setAgentActive(bool),   // true: show "AI RUNNING" badge, ignore the human's game keys (except Esc)
  createEngine(opts?),    // → headless engine, no rendering/timers:
                          //   { getState, input, step(n=1), clone(), start(opts) }
                          //   step(n) advances n fixed steps; clone() is an independent copy (for look-ahead)
}

State = {
  status: "ready" | "playing" | "paused" | "over",
  t: number,              // seconds of game time
  distance: number,       // metres run
  speed: number,          // m/s now
  coins: number, score: number,
  runner: { lane: 0|1|2, y: number,        // y = height above ground (m), 0 = on ground
            airborne: boolean, rolling: boolean },
  obstacles: [{ id, type: "low"|"high"|"train", lane, z, len }],   // within params.horizon (m) ahead
  coinsAhead: [{ id, lane, z }],
  cause?: "low"|"high"|"train"            // set when status === "over"
}
```
`input("left"|"right")` moves one lane instantly (rendered smoothly); returns false at the edge. `"jump"` returns false while airborne; `"roll"` returns false while rolling or airborne.

### Events (`on(name, cb)`)
| Event | Payload |
|---|---|
| `"start"` | `{ seed }` |
| `"coin"` | `{ coins }` |
| `"gameover"` | `{ score, distance, coins, cause, durationMs, seed }` |

**Esc when the agent is active:** the game dispatches `window.dispatchEvent(new CustomEvent("streakline:stop-agent"))` and calls `setAgentActive(false)`. The agent must stop at once. **Required guardrail.**

---

## Part A · Game (Kelly)
- **17:55** engine + `window.streakline` match the contract (plain graphics OK). **Push**: Alok builds against it.
- **18:15** looks good, human controls (keys + swipe), Race mode, deployed to Vercel.
- **18:30** polish, AI buttons + stats panel wired, feature freeze.

## Part B · Agent + extension (Alok)
- **17:55** planner working against `createEngine()` headless.
- **18:15** runner plays the page; memory + stats panel.
- **18:30** tuner; extension takes over on the deployed URL; freeze.
- **18:30–18:50** README, demo video (1–2 min), check every link logged-out.

## Sync
Small commits, `git pull --rebase` before each push, stay in your folders. The contract above is the source of truth.

## Links
- Live game: _TBD (Kelly)_ · Demo video: _TBD_ (Drive: "Anyone with the link: Viewer") · Extension zip: _TBD (Alok)_
