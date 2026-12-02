# Surfer Agent

`roadtoycmu` · Team NPCs · RTY Buildathon #2

A browser extension with an AI agent that plays the three-lane runner game on Poki for you. A vision model coaches it: it labels what's in each lane, reads crash and score screens to restart runs, and the agent learns from its own crashes which move to make in each situation. It also uses a playbook distilled from an expert's public gameplay video ([PLAYBOOK.md](PLAYBOOK.md)).

It's an experiment: runs typically last 5–20 seconds. The vision model answers about 1 second behind the game, which is the main limit.

## What you need
- Chrome, Brave or Edge (Chromium-based)
- [Node.js](https://nodejs.org) 18 or newer
- Your **own** OpenAI API key. Model calls cost money; the coach server stops after 400 calls per start (set `COACH_MAX_CALLS` to change that).

## Install (about 3 minutes)
1. Download `surfer-agent.zip` from the [latest release](https://github.com/ALOKAE02/rty_harness/releases/latest) and unzip it.
2. Create a file called `.env` **next to** the `surfer-agent` folder (in the folder that contains it) with this line:
   ```
   OPENAI_API_KEY=your-key-here
   ```
   Or set `OPENAI_API_KEY` as an environment variable instead. Never share this file.
3. Start the coach server (it only listens on your own computer, 127.0.0.1:8787):
   ```
   node surfer-agent/coach/server.mjs
   ```
4. Open `chrome://extensions` (or `brave://extensions`), turn on **Developer mode**, click **Load unpacked** and pick the `surfer-agent` folder.
5. Open the game on poki.com, **reload the page once**, start a run, click the Surfer Agent icon and press **Learn on repeat** (or **Take over**).

## Controls and guardrails
- **Esc** on the page or **■ Stop** in the popup stops it immediately.
- It only runs on poki.com pages and only presses the arrow keys (and Space to start a new run from the score screen).
- It never touches the "Save me" dialog (keys/ads) or anything that spends coins. Hoverboard use is off by default.
- The API key stays on your machine in `.env`; the extension itself never holds it.
- It sees only game frames: no personal data, nothing about people, so there's nothing it could treat differently by gender, caste, religion, region, age or disability.

## How it works
| Part | File | Role |
|---|---|---|
| Page hook | `page-hook.js` | Makes WebGL frames readable; sends arrow keys |
| Fast vision | `vision.js` | Learns what plain track looks like and flags sudden changes per lane |
| Agent | `agent.js` | Live loop; rules + crash memory; auto-restart on repeat |
| Coach server | `coach/server.mjs` | Calls OpenAI `gpt-4.1-mini` to label frames, read screens, calibrate, train, and learn from a video |
| Relay | `background.js`, `demo-relay.js` | Passes requests from the page to the local coach server |

Please check the game site's terms before using an auto-player there.

Built with Claude Code (Claude Opus 5.5) and OpenAI `gpt-4.1-mini`. No other libraries.
