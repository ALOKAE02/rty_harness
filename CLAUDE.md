# Instructions for coding agents in this repo

Team **NPCs** (Alok Ae, Kelly Martin), RTY Buildathon #2, track 01. Hard deadline **7:00 PM IST, 2 Dec 2026**.

**Read `PLAN.md` before doing anything.** It has the full plan, who owns which folder, and the `window.streakline` contract both halves depend on.

## Rules
1. Never modify, rename or delete `RTY-BRIEF.md` or `START.md`. Never rewrite history: no force-push, amend or rebase of pushed commits, or squash.
2. Stay in your person's folders:
   - **Kelly → the game:** `web/` except `web/agent/`
   - **Alok → the agent and extension:** `web/agent/`, `extension/`, `scripts/`
   If you need a change in the other person's area, tell your human instead of making it.
3. The **`window.streakline` contract in PLAN.md is frozen at v1**. Implement or use it exactly. If it truly must change, ask your human first, then bump `version` and update PLAN.md in the same commit.
4. Our game is original: never use the name "Subway Surfers" or "Tetris", or any other game's name, characters, art, music or exact look.
5. No secrets in the repo (use env vars and `.env.example`). No personal data. Ask the human before anything that spends money, posts publicly or changes real data.
6. `README.md` must keep the word `roadtoycmu`.
7. Small commits, `git pull --rebase` before each push, and push often so the other half can integrate.
8. Put a working end-to-end demo ahead of extra features. Keep to the PLAN.md milestones.
