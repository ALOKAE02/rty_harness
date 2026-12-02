# vision-learner: lane agent v2

Learns obstacle handling (jump / roll / swerve) from screen crops, from your own play and from its own deaths.
Based on `lane_agent.py` (v1). Run order and flags are in the docstring at the top of `lane_agent.py`.

```
pip install mss pillow numpy pyautogui pynput     # Mac: allow Screen Recording + Accessibility
python3 lane_agent.py zones   --region L,T,W,H     # boxes must sit on the track just ahead of the runner
python3 lane_agent.py collect --region L,T,W,H     # play 3-4 min with the arrow keys (F8 pauses)
python3 lane_agent.py check                         # per-class recall; aim for > 70% on JUMP/ROLL/SWERVE
python3 lane_agent.py play    --region L,T,W,H --restart-xy X,Y
python3 lane_agent.py report                        # what killed it (deaths/<n>/ has the last ~2 s of frames)
```
**Before you record**
- Set `--region` to the game canvas only. Poki puts a white strip and ads under the game; if they're in the region, every zone is wrong.
- Play through the in-game tutorial once first. During it the game prints "Press Arrow Key Right/Down" across the middle of the track, which would end up inside the crops.
- Reference moments the default zones are built around (obstacle's near edge ~55-62% down the canvas): low striped barrier = JUMP (up), overhead barrier with a down-arrow = ROLL (down), train in your lane with an open neighbour = SWERVE (left/right).

Existing `lanes/<CLASS>/*.png` crops from v1 still work. Generated data (`lanes/`, `deaths/`, `experience.npz`, logs) is git-ignored.
