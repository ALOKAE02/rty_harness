# Playbook learned from expert gameplay

Distilled by gpt-4.1-mini from 28 labelled moments of a public gameplay video.

| Situation | Action | Timing | Why | Examples |
|---|---|---|---|---|
| obstacle-in-my-lane=close AND obstacle type is low_barrier | **jump** | immediate | Jump to avoid hitting the low barrier and collect coins above it (supported by 5 examples). | 5 |
| obstacle-in-my-lane=close AND obstacle type is train | **move_right if right lane is clear else move_left** | immediate | Move to a clear lane to avoid collision with the train (supported by 6 examples). | 6 |
| obstacle-in-my-lane=close AND obstacle type is low_barrier requiring rolling | **roll** | immediate | Roll under the low barrier to avoid collision (supported by 2 examples). | 2 |
| obstacle-in-my-lane=none AND coins in current lane | **keep_running** | continuous | Continue running straight to collect coins safely when no obstacles are ahead (supported by 9 examples). | 9 |
| on roof lane AND obstacle-in-my-lane=close or medium or far | **keep_running** | continuous | Keep running on the roof lane to avoid obstacles on tracks below and collect coins (supported by 3 examples). | 3 |
| obstacle-in-my-lane=close AND obstacle type is ramp | **jump** | immediate | Jump onto the ramp to avoid collision and collect coins on the train roof (supported by 2 examples). | 2 |

## Summary

The bot should jump immediately to avoid low barriers and ramps, move sideways to avoid trains when close, roll under low barriers requiring rolling, and keep running straight when no obstacles are present or when on roof lanes to safely collect coins and avoid collisions.

## Observed actions

- jump: 6
- move_right: 5
- keep_running: 14
- roll: 2
- move_left: 1
