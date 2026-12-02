"""
Lane agent v2: learns from YOUR gameplay AND from its own deaths, then plays by itself.

  pip install mss pillow numpy pyautogui pynput
  (Mac: allow Screen Recording + Accessibility for your terminal.)

  python3 lane_agent.py zones   --region L,T,W,H      # 0. check the three lane boxes -> zones.png
  python3 lane_agent.py collect --region L,T,W,H      # 1. play yourself 3-4 min (arrow keys; F8 pauses)
  python3 lane_agent.py check                         # 2. does it separate the classes?
  python3 lane_agent.py play    --region L,T,W,H [--restart-xy X,Y]   # 3. it plays + learns from every death
  python3 lane_agent.py report                        # 4. what killed it (reads deaths/)

What changed vs v1 (each fixes a way v1 could die or do nothing):
  * keys are HELD for ~60 ms. v1 sent key-down+key-up in the same instant, which many WebGL games
    never see (they poll once per frame), so the agent "pressed" keys that did nothing.
  * run/crash is detected from screen MOTION (no state_detector.py needed; --gate still works).
  * training is balanced (v1 had CLEAR crops outnumber actions ~10:1, so k-NN almost always said CLEAR
    and MIN_CONF=0.6 then made it do nothing) and each key press labels a WINDOW of frames, not one.
  * actions fire at a lower confidence than "do nothing" (missing an obstacle costs a life, a spare
    jump costs nothing); cooldowns are per action so it can swerve right after a jump.
  * LEARNING FROM DEATHS: every decision is remembered with what the screen looked like. After a crash
    the most obstacle-looking decisions just before it are marked bad; next time something similar
    appears the agent vetoes that choice and tries a different action. Memory persists (experience.npz).
  * every death saves the last ~2 s of frames + decisions to deaths/<n>/ so you can SEE why it died.
"""
import argparse, json, sys, time
from collections import Counter, deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance

# ---- EDIT ME: lane boxes as fractions of the GAME CANVAS (x0, y0, x1, y1) ------------------
# Set --region to the game canvas only (exclude Poki's page: the white strip and ads under the game).
# Calibrated from 3 reference photos (jump barrier, duck barrier, train): at the moment a human should
# act, the obstacle's near edge is ~55-62% of the way down the canvas and the runner's head ~70%.
# MID = the runner's lane from just above that trigger line up to the horizon; LEFT/RIGHT = neighbours.
ZONES = {
    "LEFT":  (0.02, 0.30, 0.32, 0.63),
    "MID":   (0.32, 0.30, 0.68, 0.63),
    "RIGHT": (0.68, 0.30, 0.98, 0.63),
}
CLASSES = ["CLEAR", "JUMP", "ROLL", "SWERVE"]
ACTIONS = ["JUMP", "ROLL", "SWERVE"]
LAG = 0.30                         # s: a key press reacts to what was on screen this long ago
HOLD = 0.06                        # s a key is held down (see note above)
ACT_THRESH = 0.35                  # P(action) needed to act (lower than 0.5 on purpose)
TICK = 0.08                        # s between decisions
KEYS = {"LEFT": "left", "RIGHT": "right", "JUMP": "up", "ROLL": "down"}
# after an action, which actions are blocked for how long (s)
BLOCK = {"JUMP": {"JUMP": 0.55, "ROLL": 0.45, "LEFT": 0.0, "RIGHT": 0.0},
         "ROLL": {"JUMP": 0.45, "ROLL": 0.55, "LEFT": 0.0, "RIGHT": 0.0},
         "LEFT": {"LEFT": 0.22, "RIGHT": 0.22, "JUMP": 0.0, "ROLL": 0.0},
         "RIGHT": {"LEFT": 0.22, "RIGHT": 0.22, "JUMP": 0.0, "ROLL": 0.0}}
STOP_SECS, MOTION_T = 1.0, 0.010   # screen frozen this long (mean |diff| below MOTION_T) = run over


# ------------------------------------------------------------------ capture helpers
def grab_fn(region):
    import mss
    sct = mss.mss()
    if region:
        l, t, w, h = [int(x) for x in region.split(",")]
        box = {"left": l, "top": t, "width": w, "height": h}
    else:
        box = sct.monitors[1]

    def grab():
        s = sct.grab(box)
        return Image.frombytes("RGB", s.size, s.bgra, "raw", "BGRX")
    return grab


def crop(img, zone):
    w, h = img.size
    x0, y0, x1, y1 = ZONES[zone]
    return img.crop((int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h)))


def crops(img):
    return {z: crop(img, z) for z in ZONES}


class MotionGate:
    """RUNNING while the screen keeps changing; STOPPED once it has been frozen for STOP_SECS."""
    def __init__(self, thresh=MOTION_T):
        self.prev, self.thresh, self.still_since, self.diff = None, thresh, None, 0.0

    def update(self, img, now=None):
        now = time.time() if now is None else now
        g = np.asarray(img.convert("L").resize((64, 36), Image.BILINEAR), dtype=np.float32) / 255
        self.diff = 1.0 if self.prev is None else float(np.abs(g - self.prev).mean())
        self.prev = g
        if self.diff >= self.thresh:
            self.still_since = None
            return "RUNNING"
        self.still_since = self.still_since or now
        return "STOPPED" if now - self.still_since >= STOP_SECS else "RUNNING"


# ------------------------------------------------------------------ features + classifier
def features(img):
    """Position-tolerant features: colour histograms + where (top to bottom) edges/brightness sit + coarse layout."""
    small = img.convert("RGB").resize((32, 32), Image.BILINEAR)
    hsv = np.asarray(small.convert("HSV"), dtype=np.float32)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    hist = np.concatenate([np.histogram(h, 12, (0, 256))[0], np.histogram(s, 4, (0, 256))[0],
                           np.histogram(v, 4, (0, 256))[0]]).astype(np.float32) / h.size
    g = np.asarray(small.convert("L"), dtype=np.float32) / 255
    gx, gy = np.abs(np.diff(g, axis=1))[:-1], np.abs(np.diff(g, axis=0))[:, :-1]
    edges = (gx + gy)[:30].reshape(10, 3, -1).mean(axis=(1, 2))
    bright = g.reshape(8, 4, 32).mean(axis=(1, 2))
    coarse = np.asarray(small.resize((6, 6), Image.BILINEAR), dtype=np.float32).ravel() / 255 * 0.5
    return np.concatenate([hist, edges, bright, coarse])


def jitter(img, rng):
    """Small shift/zoom + brightness change so each rare example stands in for its neighbours in time."""
    w, h = img.size
    dx, dy = int(rng.uniform(-0.06, 0.06) * w), int(rng.uniform(-0.06, 0.06) * h)
    out = img.crop((max(0, dx), max(0, dy), min(w, w + dx), min(h, h + dy))).resize((w, h), Image.BILINEAR)
    return ImageEnhance.Brightness(out).enhance(rng.uniform(0.85, 1.15))


class LaneClassifier:
    def __init__(self, data_dir="lanes", k=7, augment=2, seed=0):
        rng = np.random.default_rng(seed)
        files = {c: sorted((Path(data_dir) / c).glob("*.png")) for c in CLASSES}
        n_act = [len(files[c]) for c in ACTIONS]
        if sum(n_act) == 0:
            raise SystemExit(f"No JUMP/ROLL/SWERVE crops in {data_dir}/ - run the 'collect' step first.")
        clear = list(files["CLEAR"]); rng.shuffle(clear)
        files["CLEAR"] = clear[: max(200, 2 * max(n_act))]        # balance: don't let CLEAR drown the actions
        X, y, src = [], [], []
        for c in CLASSES:
            for i, f in enumerate(files[c]):
                img = Image.open(f).convert("RGB")
                X.append(features(img)); y.append(c); src.append((c, i))
                if c != "CLEAR":
                    for _ in range(augment):
                        X.append(features(jitter(img, rng))); y.append(c); src.append((c, i))
        X = np.stack(X)
        self.mu, self.sd = X.mean(0), X.std(0) + 1e-3
        self.X, self.y, self.k = (X - self.mu) / self.sd, np.array(y), k
        self.src = np.array([hash(s) for s in src])
        self.counts = Counter(map(str, self.y))
        self.nn_scale = self._nn_scale()

    def _nn_scale(self):
        idx = np.random.default_rng(1).choice(len(self.X), min(300, len(self.X)), replace=False)
        ds = []
        for i in idx:
            d = np.linalg.norm(self.X - self.X[i], axis=1); d[self.src == self.src[i]] = np.inf
            ds.append(d.min())
        return float(np.median(ds))

    def norm(self, img):
        return (features(img) - self.mu) / self.sd

    def probs(self, img=None, v=None):
        """→ {class: probability} from distance-weighted k-NN votes."""
        v = self.norm(img) if v is None else v
        d = np.linalg.norm(self.X - v, axis=1)
        idx = np.argsort(d)[: self.k]
        w = 1.0 / (d[idx] + 1e-2)
        out = {c: 0.0 for c in CLASSES}
        for i, wi in zip(idx, w):
            out[str(self.y[i])] += wi
        s = sum(out.values())
        return {c: out[c] / s for c in CLASSES}

    def check(self):
        ok, conf = 0, Counter()
        for i in range(len(self.X)):
            d = np.linalg.norm(self.X - self.X[i], axis=1); d[self.src == self.src[i]] = np.inf   # no leakage from augmented twins
            idx = np.argsort(d)[: self.k]
            votes = Counter()
            for j in idx:
                votes[str(self.y[j])] += 1 / (d[j] + 1e-2)
            pred = votes.most_common(1)[0][0]
            ok += pred == self.y[i]; conf[(str(self.y[i]), pred)] += 1
        n = len(self.X)
        print(f"{n} samples {dict(self.counts)}  (actions augmented, CLEAR balanced)")
        print(f"leave-one-out accuracy {ok}/{n} = {ok / n:.1%}")
        for c in CLASSES:
            tot = sum(conf[(c, p)] for p in CLASSES)
            row = {p: conf[(c, p)] for p in CLASSES if conf[(c, p)]}
            print(f"  true {c:7s} recall {conf[(c, c)] / max(tot, 1):5.1%}  predicted as {row}")
        print("Aim for action recall > 70%. If SWERVE/JUMP/ROLL recall is low, collect more of those (or check 'zones').")


# ------------------------------------------------------------------ learning from deaths
class Experience:
    """Remembers (what the screen looked like, what I did, did I live?). Used to veto actions that got me killed."""
    def __init__(self, path="experience.npz", cap=6000):
        self.path, self.cap = Path(path), cap
        self.V, self.A, self.R = [], [], []
        if self.path.exists():
            z = np.load(self.path, allow_pickle=True)
            self.V, self.A, self.R = list(z["V"]), list(z["A"]), list(z["R"])

    def add(self, v, action, reward):
        self.V.append(v); self.A.append(action); self.R.append(reward)
        if len(self.V) > self.cap:
            self.V, self.A, self.R = self.V[-self.cap:], self.A[-self.cap:], self.R[-self.cap:]

    def q(self, v, action, radius, min_n=1):
        """mean reward of similar past situations where I did `action`; None if never tried here."""
        if not self.V:
            return None
        V = np.stack(self.V)
        d = np.linalg.norm(V - v, axis=1)
        sel = [i for i in np.where(d < radius)[0] if self.A[i] == action]
        return float(np.mean([self.R[i] for i in sel])) if len(sel) >= min_n else None

    def save(self):
        if self.V:
            np.savez(self.path, V=np.stack(self.V), A=np.array(self.A, dtype=object), R=np.array(self.R))


class Brain:
    def __init__(self, clf, exp):
        self.clf, self.exp = clf, exp
        self.radius = clf.nn_scale * 1.6
        self.hist = deque(maxlen=400)   # (t, v_mid, action_name, p_clear, settled)

    def propose(self, p_mid, p_l, p_r, lane):
        """Prior from the classifier. Returns 'JUMP' | 'ROLL' | 'LEFT' | 'RIGHT' | None."""
        best = max(ACTIONS, key=lambda c: p_mid[c])
        if p_mid[best] < ACT_THRESH:
            return None
        return best if best != "SWERVE" else self._side(p_l, p_r, lane)

    @staticmethod
    def _side(p_l, p_r, lane):
        options = []
        if lane > 0: options.append(("LEFT", p_l["CLEAR"]))
        if lane < 2: options.append(("RIGHT", p_r["CLEAR"]))
        return max(options, key=lambda o: o[1])[0] if options else "JUMP"

    def decide(self, cr, lane):
        """cr = {'LEFT','MID','RIGHT'} crops. → (action or None, info dict)."""
        v = self.clf.norm(cr["MID"])
        p_mid = self.clf.probs(v=v)
        p_l, p_r = self.clf.probs(cr["LEFT"]), self.clf.probs(cr["RIGHT"])
        action = self.propose(p_mid, p_l, p_r, lane)
        info = {"p": {c: round(p_mid[c], 2) for c in CLASSES}, "prior": action, "vetoed": False}
        name = action or "NONE"
        q = self.exp.q(v, name, self.radius)
        if q is not None and q <= -0.5:                       # last time I did this here, I died
            info["vetoed"] = True
            order = sorted(ACTIONS, key=lambda c: -p_mid[c])
            alts = [self._side(p_l, p_r, lane) if c == "SWERVE" else c for c in order]
            alts = [a for a in alts if a != action]
            scored = [(self.exp.q(v, a, self.radius), a) for a in alts]
            good = [s for s in scored if s[0] is not None and s[0] > 0]
            untried = [s for s in scored if s[0] is None]
            action = max(good)[1] if good else (untried[0][1] if untried else None)
        self.hist.append((time.time(), v, action or "NONE", p_mid["CLEAR"], False))
        return action, info

    def survive(self, now):
        """decisions older than 1.5 s didn't kill me → mild positive reward (actions always, idle sometimes)."""
        for i, (t, v, a, pc, done) in enumerate(self.hist):
            if not done and now - t > 1.5:
                if a != "NONE" or np.random.rand() < 0.10:
                    self.exp.add(v, a, 1.0 if a != "NONE" else 0.2)
                self.hist[i] = (t, v, a, pc, True)

    def crash(self, t_crash):
        """the 3 most obstacle-looking decisions 0.2-0.9 s before the crash get reward -1."""
        window = [(1 - pc, i) for i, (t, v, a, pc, done) in enumerate(self.hist) if not done and 0.2 <= t_crash - t <= 0.9]
        for _, i in sorted(window, reverse=True)[:3]:
            t, v, a, pc, _ = self.hist[i]
            self.exp.add(v, a, -1.0)
        self.hist.clear()
        self.exp.save()
        return len(window)


# ------------------------------------------------------------------ key press that the game actually sees
def press(pg, act):
    pg.keyDown(KEYS[act]); time.sleep(HOLD); pg.keyUp(KEYS[act])


# ------------------------------------------------------------------ commands
def cmd_zones(a):
    img = grab_fn(a.region)()
    d = ImageDraw.Draw(img)
    for name, (x0, y0, x1, y1) in ZONES.items():
        w, h = img.size
        d.rectangle([x0 * w, y0 * h, x1 * w, y1 * h], outline=(255, 0, 255), width=3)
        d.text((x0 * w + 6, y0 * h + 6), name, fill=(255, 255, 255))
    img.save("zones.png"); print("saved zones.png - MID must sit on the track just ahead of the runner,")
    print("where obstacles are ~0.3 s away. LEFT/RIGHT are the neighbouring lanes at the same depth.")


presses_log = []


def cmd_collect(a):
    from pynput import keyboard
    grab = grab_fn(a.region)
    gate = MotionGate(a.motion)
    for c in CLASSES:
        (Path("lanes") / c).mkdir(parents=True, exist_ok=True)
    frames, presses, rec = deque(), [], {"on": True}
    names = {keyboard.Key.up: "JUMP", keyboard.Key.down: "ROLL", keyboard.Key.left: "LEFT", keyboard.Key.right: "RIGHT"}

    def on_press(key):
        if key == keyboard.Key.f8:
            rec["on"] = not rec["on"]; print("\nrecording:", rec["on"]); return
        if key in names and rec["on"]:
            presses.append((time.time(), names[key])); presses_log.append(time.time())
    keyboard.Listener(on_press=on_press).start()

    def save(img, label):
        img.save(Path("lanes") / label / f"{label}_{int(time.time() * 1000)}_{np.random.randint(9999)}.png")
    n = Counter()
    print("recording - play now. F8 pauses. Ctrl+C stops.")
    try:
        while True:
            t = time.time(); img = grab()
            if rec["on"] and gate.update(img, t) == "RUNNING":
                frames.append((t, crops(img)))
            while presses:
                tp, act = presses.pop(0)
                label = {"JUMP": "JUMP", "ROLL": "ROLL", "LEFT": "SWERVE", "RIGHT": "SWERVE"}[act]
                for tf, cr in [f for f in frames if abs(f[0] - (tp - LAG)) <= 0.12]:   # a WINDOW of frames, not one
                    save(cr["MID"], label); n[label] += 1
                    if act in ("LEFT", "RIGHT"):
                        save(cr[act], "CLEAR"); n["CLEAR"] += 1                         # the lane I moved into was clear
            while frames and t - frames[0][0] > 1.3:
                tf, cr = frames.popleft()
                if not any(abs(tp - LAG - tf) < 0.9 for tp in presses_log[-50:]) and np.random.rand() < 0.3:
                    save(cr["MID"], "CLEAR"); n["CLEAR"] += 1
            print(f"\r{dict(n)}  motion={gate.diff:.3f}", end="")
            time.sleep(max(0, 0.1 - (time.time() - t)))
    except KeyboardInterrupt:
        print("\nstopped", dict(n))


def save_death(n, frames, decisions, why):
    d = Path("deaths") / f"{n:03d}"; d.mkdir(parents=True, exist_ok=True)
    for i, (t, img) in enumerate(frames):
        img.save(d / f"f{i:02d}.jpg", quality=80)
    (d / "decisions.json").write_text(json.dumps({"why": why, "decisions": decisions}, indent=1))


def cmd_play(a):
    import pyautogui
    pyautogui.PAUSE = 0
    grab, clf, exp = grab_fn(a.region), LaneClassifier(), Experience()
    brain = Brain(clf, exp)
    gate = MotionGate(a.motion)
    xy = lambda s: tuple(int(v) for v in s.split(",")) if s else None
    restart_xy = xy(a.restart_xy)
    lane, blocked_until, last_tick = 1, {}, 0.0
    run_start, runs, state, last_state = None, [], "STOPPED", "STOPPED"
    recent, decisions = deque(maxlen=26), []
    log = open("play_log.jsonl", "w")
    print(f"playing - click the game window and start a run. {len(exp.V)} past experiences loaded. Ctrl+C stops.")
    try:
        while True:
            now = time.time(); img = grab()
            state = gate.update(img, now)
            small = img.resize((480, int(480 * img.size[1] / img.size[0])))
            recent.append((now, small))
            if state == "RUNNING" and last_state != "RUNNING":
                lane, run_start, decisions = 1, now, []
            if state == "STOPPED" and last_state == "RUNNING" and run_start:
                survived = now - run_start - STOP_SECS
                n_bad = brain.crash(now - STOP_SECS)
                runs.append({"seconds": round(survived, 1), "learned_from": n_bad})
                json.dump(runs, open("runs.json", "w"), indent=1)
                save_death(len(runs), [(t, im) for t, im in recent][-20:], decisions[-25:], "motion stopped")
                print(f"\nrun {len(runs)}: {survived:.1f}s (best {max(r['seconds'] for r in runs):.1f}s) - learned from {n_bad} decisions; saved deaths/{len(runs):03d}")
                run_start = None
                if restart_xy:
                    time.sleep(0.8); pyautogui.click(*restart_xy)
            last_state = state
            if state == "RUNNING" and now - last_tick >= TICK:
                last_tick = now
                action, info = brain.decide(crops(img), lane)
                brain.survive(now)
                decisions.append({"t": round(now - (run_start or now), 2), "lane": lane, "action": action, **info})
                if action and now >= blocked_until.get(action, 0):
                    press(pyautogui, action)
                    for other, dur in BLOCK[action].items():
                        blocked_until[other] = max(blocked_until.get(other, 0), time.time() + dur)
                    lane = max(0, min(2, lane + {"LEFT": -1, "RIGHT": 1}.get(action, 0)))
                    log.write(json.dumps({"t": round(now, 2), "action": action, "lane": lane, **info}) + "\n"); log.flush()
            time.sleep(0.01)
    except KeyboardInterrupt:
        brain.exp.save(); print("\nstopped.", f"{len(runs)} runs" if runs else "")


def cmd_report(a):
    runs = json.load(open("runs.json")) if Path("runs.json").exists() else []
    print("runs (seconds survived):", [r["seconds"] for r in runs])
    for d in sorted(Path("deaths").glob("*/decisions.json")):
        dec = json.loads(d.read_text())["decisions"][-8:]
        print(f"\n{d.parent.name}: last decisions before the crash")
        for x in dec:
            print(f"  t={x['t']:>5}s lane={x['lane']} did={x['action'] or '-':6s} P={x['p']}  {'(vetoed by experience)' if x.get('vetoed') else ''}")
    print("\nOpen deaths/<n>/f*.jpg to see the last ~2 s. If the obstacle was visible but P(CLEAR) was high, collect more of that obstacle.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["zones", "collect", "check", "play", "report"])
    ap.add_argument("--region", default="")
    ap.add_argument("--restart-xy", default="")
    ap.add_argument("--motion", type=float, default=MOTION_T, help="run/stopped threshold on mean frame difference")
    a = ap.parse_args()
    {"zones": cmd_zones, "collect": cmd_collect, "check": lambda a: LaneClassifier().check(), "play": cmd_play,
     "report": cmd_report}[a.cmd](a)
