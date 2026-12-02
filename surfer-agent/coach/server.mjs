// Surfer Agent coach server: runs on your machine, holds the OpenAI key (from
// ../../.env or the OPENAI_API_KEY env var), and lets a vision model TEACH the
// fast in-browser agent. The model never steers live (too slow); it labels
// frames, calibrates the lanes and reads the screen between runs.
//
//   POST /calibrate {image}            → lane geometry for the agent's vision
//   POST /label     {image, lanes, cfg} → what's in each lane (stored as training data)
//   POST /screen    {image}            → running / crashed / menu + where to click PLAY
//   POST /train                        → fit the agent's detector to the model's labels
//   GET  /stats
//
// Run: node surfer-agent/coach/server.mjs     (port 8787, localhost only)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, "data");
fs.mkdirSync(DATA, { recursive: true });
const SAMPLES = path.join(DATA, "samples.jsonl");

function loadKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  try {
    const env = fs.readFileSync(path.join(here, "..", "..", ".env"), "utf8");
    const m = env.match(/^OPENAI_API_KEY=(.+)$/m);
    if (m) return m[1].trim();
  } catch { /* none */ }
  return null;
}
const KEY = loadKey();
const MODEL = process.env.COACH_MODEL || "gpt-4.1-mini";
const MAX_CALLS = Number(process.env.COACH_MAX_CALLS || 400); // spending guardrail
let calls = 0;

async function vision(system, text, image, schema) {
  if (!KEY) throw new Error("no OPENAI_API_KEY");
  if (calls >= MAX_CALLS) throw new Error(`call budget of ${MAX_CALLS} used up (set COACH_MAX_CALLS to raise)`);
  calls++;
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        { role: "user", content: [{ type: "text", text }, { type: "image_url", image_url: { url: image, detail: "low" } }] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema } },
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error ? j.error.message : `HTTP ${res.status}`);
  return JSON.parse(j.choices[0].message.content);
}

const GAME = "a 3D endless-runner video game: a runner sprints away from the camera along three parallel train tracks (left, middle, right lane) that converge toward the horizon.";

// ---------- calibrate ----------
const CAL_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    is_gameplay: { type: "boolean" },
    vanishing_x: { type: "number" }, vanishing_y: { type: "number" },
    runner_left: { type: "number" }, runner_right: { type: "number" }, runner_top: { type: "number" }, runner_bottom: { type: "number" },
    left_lane_x_at_feet: { type: "number" }, right_lane_x_at_feet: { type: "number" },
  },
  required: ["is_gameplay", "vanishing_x", "vanishing_y", "runner_left", "runner_right", "runner_top", "runner_bottom", "left_lane_x_at_feet", "right_lane_x_at_feet"],
};
async function calibrate(image) {
  const a = await vision(
    `You measure screenshots of ${GAME} Give all coordinates as fractions of the image: x from 0 (left edge) to 1 (right edge), y from 0 (top) to 1 (bottom).`,
    "Measure: the point where the tracks converge (vanishing point); the runner character's bounding box; and, at the height of the runner's feet, the x position of the centre of the LEFT lane and of the RIGHT lane. If this is a menu or dialog, not gameplay, set is_gameplay false.",
    image, CAL_SCHEMA);
  if (!a.is_gameplay) return { ok: false, reason: "not gameplay", raw: a };
  const midX = (a.runner_left + a.runner_right) / 2;
  const cfg = {
    vpX: clamp(a.vanishing_x, 0.3, 0.7),
    vpY: clamp(a.vanishing_y, 0.1, 0.6),
    bottomY: clamp(a.runner_bottom, 0.6, 1.0),
    spread: clamp((a.right_lane_x_at_feet - a.left_lane_x_at_feet) / 2, 0.1, 0.6),
    height: clamp(a.runner_bottom - a.runner_top, 0.15, 0.8),
  };
  return { ok: true, cfg, runnerX: midX, raw: a };
}

// ---------- label ----------
const KINDS = ["clear", "train", "low_barrier", "high_barrier", "ramp"];
const LABEL_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    is_gameplay: { type: "boolean" },
    runner_lane: { type: "string", enum: ["left", "middle", "right"] },
    left: { type: "string", enum: KINDS }, middle: { type: "string", enum: KINDS }, right: { type: "string", enum: KINDS },
    distance_in_my_lane: { type: "string", enum: ["none", "far", "medium", "close"] },
    on_train_roof: { type: "boolean" },
    coins_in: { type: "string", enum: ["none", "left", "middle", "right"] },
    advice: { type: "string" },
  },
  required: ["is_gameplay", "runner_lane", "left", "middle", "right", "distance_in_my_lane", "on_train_roof", "coins_in", "advice"],
};
async function label(image) {
  return vision(
    `You are a coach labelling screenshots of ${GAME} Obstacle types: "train" = a train car or wall filling the lane (must change lane, or be on top of it); "low_barrier" = a short barrier the runner must JUMP over; "high_barrier" = an overhead sign/barrier the runner must ROLL under; "clear" = nothing dangerous. "ramp" = a ramp/ladder leading up onto a train roof. Coins and scenery are "clear".`,
    "Also say which lane has the nearest coins ahead (or none). For each lane, what is the NEAREST obstacle in the stretch just ahead of the runner (roughly the nearer half of the visible track)? Which lane is the runner in? Give one short sentence of advice (what the runner should do now). If this is a menu, dialog or crash screen, set is_gameplay false.",
    image, LABEL_SCHEMA);
}

// ---------- screen ----------
const SCREEN_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    state: { type: "string", enum: ["running", "crash_dialog", "score_screen", "menu", "other"] },
    play_button_visible: { type: "boolean" }, play_x: { type: "number" }, play_y: { type: "number" },
  },
  required: ["state", "play_button_visible", "play_x", "play_y"],
};
async function screen(image) {
  return vision(
    `You read screenshots of ${GAME} Coordinates are fractions of the image (0..1).`,
    "What screen is this? If a button that starts a new run is visible (e.g. a green PLAY button, or 'tap to play'), give the centre of that button; otherwise play_button_visible false and 0,0. Do NOT pick buttons that watch ads, spend keys or coins.",
    image, SCREEN_SCHEMA);
}


// ---------- learn from an expert's gameplay video ----------
const DEMOS = path.join(DATA, "demos.jsonl");
const DEMO_KINDS = ["clear", "train", "low_barrier", "high_barrier", "ramp"];
const DEMO_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    is_gameplay: { type: "boolean" },
    runner_lane: { type: "string", enum: ["left", "middle", "right"] },
    on_train_roof: { type: "boolean" },
    left: { type: "string", enum: DEMO_KINDS }, middle: { type: "string", enum: DEMO_KINDS }, right: { type: "string", enum: DEMO_KINDS },
    distance_to_obstacle_in_my_lane: { type: "string", enum: ["none", "far", "medium", "close"] },
    coins_in: { type: "string", enum: ["none", "left", "middle", "right"] },
    player_action: { type: "string", enum: ["keep_running", "move_left", "move_right", "jump", "roll", "unclear"] },
    reason: { type: "string" },
  },
  required: ["is_gameplay", "runner_lane", "on_train_roof", "left", "middle", "right", "distance_to_obstacle_in_my_lane", "coins_in", "player_action", "reason"],
};
async function demo(a, b) {
  if (!KEY) throw new Error("no OPENAI_API_KEY");
  if (calls >= MAX_CALLS) throw new Error("call budget used up");
  calls++;
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL, temperature: 0,
      messages: [
        { role: "system", content: `You study an expert playing ${GAME} "train" = train car or wall filling a lane; "low_barrier" = must JUMP; "high_barrier" = must ROLL under; "ramp" = slope up onto train roofs. Coins and scenery are not obstacles.` },
        { role: "user", content: [
          { type: "text", text: "Two frames ~0.4 s apart. Describe the situation in FRAME 1 (lane contents = nearest thing in the nearer half of the track), then what the player DID between frame 1 and frame 2 (compare the runner's lane and pose), and a short reason why that was right. If not gameplay (menus, ads, crash), is_gameplay=false." },
          { type: "text", text: "FRAME 1:" }, { type: "image_url", image_url: { url: a, detail: "low" } },
          { type: "text", text: "FRAME 2:" }, { type: "image_url", image_url: { url: b, detail: "low" } },
        ] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "demo", strict: true, schema: DEMO_SCHEMA } },
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error ? j.error.message : `HTTP ${res.status}`);
  return JSON.parse(j.choices[0].message.content);
}
async function playbook() {
  let rows = [];
  try { rows = fs.readFileSync(DEMOS, "utf8").trim().split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.is_gameplay && r.player_action !== "unclear"); } catch { /* none */ }
  if (rows.length < 5) return { ok: false, reason: `need at least 5 gameplay demos, have ${rows.length}` };
  const lines = rows.map((r) => `lane=${r.runner_lane}${r.on_train_roof ? " (on roof)" : ""} | L=${r.left} M=${r.middle} R=${r.right} | obstacle-in-my-lane=${r.distance_to_obstacle_in_my_lane} | coins=${r.coins_in} => ${r.player_action} (${r.reason})`).join("\n");
  calls++;
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL, temperature: 0,
      messages: [
        { role: "system", content: "You turn observed expert gameplay into a compact decision playbook for a bot that plays a 3-lane endless runner. Only state rules the examples support; say how many examples back each rule." },
        { role: "user", content: `Observed expert moves (one per line):
${lines}

Write the playbook.` },
      ],
      response_format: { type: "json_schema", json_schema: { name: "playbook", strict: true, schema: {
        type: "object", additionalProperties: false,
        properties: {
          rules: { type: "array", items: { type: "object", additionalProperties: false,
            properties: { situation: { type: "string" }, action: { type: "string" }, timing: { type: "string" }, why: { type: "string" }, examples: { type: "integer" } },
            required: ["situation", "action", "timing", "why", "examples"] } },
          summary: { type: "string" },
        }, required: ["rules", "summary"] } } },
    }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error ? j.error.message : `HTTP ${res.status}`);
  const pb = { ...JSON.parse(j.choices[0].message.content), demos: rows.length, at: Date.now() };
  fs.writeFileSync(path.join(DATA, "playbook.json"), JSON.stringify(pb, null, 2));
  const counts = {};
  for (const r of rows) counts[r.player_action] = (counts[r.player_action] || 0) + 1;
  const md = ["# Playbook learned from expert gameplay", "", `Distilled by ${MODEL} from ${rows.length} labelled moments of a public gameplay video.`, "", "| Situation | Action | Timing | Why | Examples |", "|---|---|---|---|---|",
    ...pb.rules.map((r) => `| ${r.situation} | **${r.action}** | ${r.timing} | ${r.why} | ${r.examples} |`), "", "## Summary", "", pb.summary, "", "## Observed actions", "", ...Object.entries(counts).map(([k, v]) => `- ${k}: ${v}`), ""].join(String.fromCharCode(10));
  fs.writeFileSync(path.join(here, "..", "PLAYBOOK.md"), md);
  return { ok: true, ...pb, counts };
}

// ---------- train ----------
// Re-derive the fast detector's verdict per lane from the stored raw band
// deviations, for many settings, and keep the one that best matches the model.
function verdict(samples, thr, trigger) {
  for (const s of samples) {
    if (s.t > trigger) break;
    const L = s.lo > thr, H = s.hi > thr;
    if (L && H) return "train";
    if (L) return "low_barrier";
    if (H) return "high_barrier";
  }
  return "clear";
}
function train() {
  const rows = readSamples().filter((r) => r.label && r.label.is_gameplay && r.lanes);
  if (rows.length < 8) return { ok: false, reason: `need at least 8 labelled gameplay frames, have ${rows.length}` };
  let best = null;
  for (let sens = 0; sens <= 1.0001; sens += 0.05) {
    const thr = 20 + (1 - sens) * 60;
    for (let trigger = 0.45; trigger <= 0.801; trigger += 0.05) {
      const hit = {}, tot = {};
      for (const r of rows) for (let i = 0; i < 3; i++) {
        // agent samples lanes relative to the runner (screen centre = runner's lane)
        const rl = { left: 0, middle: 1, right: 2 }[r.label.runner_lane];
        const abs = rl + i - 1;
        if (abs < 0 || abs > 2) continue;
        const want = r.label[["left", "middle", "right"][abs]];
        tot[want] = (tot[want] || 0) + 1;
        if (verdict(r.lanes[i], thr, trigger) === want) hit[want] = (hit[want] || 0) + 1;
      }
      // balanced accuracy: every obstacle type counts equally, not just "clear"
      const classes = Object.keys(tot);
      const score = classes.reduce((a, c) => a + (hit[c] || 0) / tot[c], 0) / classes.length;
      if (!best || score > best.score) best = { score, sens: +sens.toFixed(2), trigger: +trigger.toFixed(2), perClass: Object.fromEntries(classes.map((c) => [c, `${hit[c] || 0}/${tot[c]}`])) };
    }
  }
  const out = { ok: true, frames: rows.length, balancedAccuracy: +best.score.toFixed(3), sens: best.sens, trigger: best.trigger, perClass: best.perClass, at: Date.now() };
  fs.writeFileSync(path.join(DATA, "model.json"), JSON.stringify(out, null, 2));
  return out;
}

function readSamples() {
  try { return fs.readFileSync(SAMPLES, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, Number(v) || a));

// ---------- http ----------
const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-private-network": "true" });
    res.end(JSON.stringify(obj));
  };
  if (req.method === "OPTIONS") return send(204, {});
  try {
    let body = {};
    if (req.method === "POST") {
      let raw = "";
      for await (const chunk of req) { raw += chunk; if (raw.length > 4e6) throw new Error("body too large"); }
      body = raw ? JSON.parse(raw) : {};
    }
    const t0 = Date.now();
    if (req.url === "/calibrate") return send(200, await calibrate(body.image));
    if (req.url === "/label") {
      const lab = await label(body.image);
      fs.appendFileSync(SAMPLES, JSON.stringify({ at: Date.now(), label: lab, lanes: body.lanes, cfg: body.cfg, agentLane: body.agentLane }) + "\n");
      return send(200, { ...lab, ms: Date.now() - t0 });
    }
    if (req.url === "/screen") return send(200, await screen(body.image));
    if (req.url === "/demo") {
      const d = await demo(body.a, body.b);
      fs.appendFileSync(DEMOS, JSON.stringify({ at: Date.now(), t: body.t, ...d }) + String.fromCharCode(10));
      return send(200, d);
    }
    if (req.url === "/playbook") return send(200, await playbook());
    if (req.url === "/train") return send(200, train());
    if (req.url === "/stats") {
      const rows = readSamples();
      let model = null; try { model = JSON.parse(fs.readFileSync(path.join(DATA, "model.json"), "utf8")); } catch { /* none */ }
      return send(200, { model: MODEL, calls, maxCalls: MAX_CALLS, samples: rows.length, gameplay: rows.filter((r) => r.label && r.label.is_gameplay).length, trained: model });
    }
    send(404, { error: "not found" });
  } catch (e) {
    send(500, { error: String(e.message || e) });
  }
});
server.listen(8787, "127.0.0.1", () => console.log(`coach server on http://127.0.0.1:8787 · model ${MODEL} · key ${KEY ? "loaded" : "MISSING"} · budget ${MAX_CALLS} calls`));
