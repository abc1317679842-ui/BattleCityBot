[简体中文](第一个方案的复盘.md) | **English**

# Post-mortem: why the pure-vision PPO approach was abandoned

> This document records the full decision process behind BattleCityBot's earlier technical route: how it was chosen, how far it got, what broke, and why it was finally abandoned.
> It is kept not to re-litigate the past, but to make the decision "why search instead of neural networks" traceable.

---

## 1. The choice at the time

The original goal was a neural network that could clear all 35 Famicom Battle City stages. The acceptance bar was set high: **≥90 full clears out of 100 independent runs, 35 stages in sequence**.

The route: feed raw game frames into a **CNN + GRU**, trained end-to-end with **PPO**. We built the whole training stack — headless simulator, deterministic replay, demonstration collection, BC pretraining, reward shaping, curriculum learning, and visual dashboards. The judgement at the time was that deep RL is the mainstream approach to game AI, so the difficulty is engineering, not direction.

---

## 2. How far it got

The infrastructure was actually complete. It was not "we never built it" — it was "we built it, but the policy wouldn't learn":

- **Headless simulator**: derived from the original `game.js`; seeded RNG, rAF decoupling, `save/load`, full-state `aiState`; deterministic replay, byte-identical; single-env pure-logic throughput measured at **151,973 steps/s** (action steps, no rendering).
- **Data and BC**: 70 episodes (35 stages × 2 seeds), **263,310 transitions** (263k frames at 256×240, 486 MB). BC pretraining collapsed in all three retrainings — validation accuracy fell to the always-"idle" baseline (0.5017, i.e. the noop baseline), with recall left in a single action class.
- **PPO training**: multiple versions (a5/a6/a7 etc.), accumulated to **24M steps** without progress; a6 at 1.95M steps scored only 2 clears in 60 episodes, with 48 losses to base destruction. Added reward shaping, curriculum learning, action repeat, KL anchoring, gradient gates.
- **Visualization**: AI Brain Lab (CNN/GRU internals, logits, entropy, critic, attribution), a training center and a play center; live spectating, replay scrubber, sci-fi front end.
- **Engineering discipline**: entry isolation, data-version isolation, state contracts, BPTT segmented regression, boundary tests — all passing.

In other words: **the pipeline worked, and the gradient gates were all green — but that only proved there was no NaN and no explosion, not that gradients weren't severed.** For a long time we believed the problem was "learning dynamics" (the judgement in 3.2 below), until we printed per-layer gradients and found the real root cause described in 3.3.

---

## 3. Evidence for stopping

Stopping was not "we got tired of tuning". Three lines of evidence pointed the same way.

### 3.1 Self-measurement: plateau + defensive collapse

- a6 at **1.95M steps** scored only 0–2 clears in 60 episodes, with **48 losses to base destruction**.
- Behaviourally: the policy learned to camp and kill, but never fell back to defend the base.
- BC initialization never worked — the teacher (rule-based) sees global state while the student only sees frames, so **information the teacher has cannot be inferred from the image**. A fundamental mismatch for imitation learning.

### 3.2 Mechanism: the local-optimum attractor

Camping and killing yields stable short-term reward, while the payoff from defending only arrives much later — outside the ~100-step horizon implied by γ=0.99. To PPO, "defend first, then kill" is invisible; the immediate kill reward is solid.

Conclusion: **a learning-dynamics problem, not a network-capacity problem**. A bigger network only sharpens the attractor.

### 3.3 The mechanistic root cause: un-normalized CNN→GRU interface (the hardest evidence)

More valuable than the attractor story is this bug — it explains both the 24M-step plateau and the three BC collapses.

**The failure chain**: `cnn_flat` output was concatenated straight into `action_input` for the GRU with **no normalization**. BC training amplified CNN weights by 4–5 orders of magnitude, so the `feat` standard deviation became scratch=0.008 / bc_v2_w3=144 / bc_stage2=495 — all 768 gating pre-activations pushed past `|x|>20`, where **the sigmoid derivative is exactly 0 in float32**. The result:

| Location | Gradient | Meaning |
|---|---|---|
| `dL/drnn_out` | 1.7e-3 | normal |
| `dL/dfeat` | 6.1e-15 | severed |
| `rnn.weight_hh_l0` | **exactly 0.000** | GRU learns nothing |
| `cnn.0.weight` | 5.8e-14 | CNN barely learns |

So CNN+GRU learned nothing at all; only `actor_head` performed a linear readout on saturated features. Of course the policy only ever idled or camped.

**The fix**: `BattleCityActor.feat_norm = nn.LayerNorm(hidden)`, placed after `cnn_flat` and before concatenating the action; `actor_critic_params` must include it (otherwise it is silently frozen). After the fix: `feat std=1.00`, `dL/dfeat` 2.4e-4, `weight_hh` gradient 1.3e-3, `cnn.0` gradient 6.7e-6 — 6–10 orders of magnitude better. The guardrail left behind is `gate_grad_health.py` (3 initializations × 6 assertions), mandatory after any model change.

**The lesson worth more than the bug**: this is the **first** item on PyTorch's official RL debugging checklist ("check input normalization / whether gradients are severed"). We spent hours instrumenting gradients layer by layer before locating it. **Searching for the standard name and official checklist first** is an order of magnitude faster than experimenting from scratch — this later became a hard rule in the project.

### 3.4 Public precedents: we were not alone

A survey of comparable work found none where pure-vision RL reached high clear rates across all stages in Battle City:

| Source | Result |
|---|---|
| UPM master's project (SB3-PPO) | 15 experiment rounds; at best "early stages cleared with reasonable probability, still worse than their own A* bot"; their A* bot reached stage 5 |
| Stanford CS221 | below human level |
| sb3-contrib #224 | PPO learned to kill but not to defend, camping at the spawn point — the same local optimum |
| munhouiani/AI-Battle-City | A* + threat ordering + nearest-bullet dodging, reached stage 4 |
| Community FSM bots | survive > defend > kill > patrol, self-reported 90%+ (self-reported, no rigorous evaluation) |

**"Rule/search bots stop at stages 4–5 on the original game" is a real signal, but what they lack are solvable engineering gaps; while "clearing most stages reliably" is an engineering goal, not a research bet.**

---

## 4. Decision: change course

Three reasons stacked up:

1. More network capacity, more hyperparameter search, more data would only extend a research-level bet — **success rate uncontrollable, time cost unbounded**.
2. Rules/search converts that **research risk** into a **debuggable, falsifiable engineering problem**: every failure can be replayed with `save/load` and traced to a specific heuristic, instead of "loss won't drop and we don't know why".
3. The game code *is* a perfect deterministic simulator — **if you can simulate the future exactly, there is no need to make a network approximate it**.

So the project restarted on the current route: reactive rules + short-horizon search. None of the first project's code, data or checkpoints were migrated, but **design docs, pitfall records and verified environment facts** (determinism, throughput, terrain tiers per stage, tank attributes) were all reused.

---

## 5. Pitfalls (still valuable today)

These lessons went straight into the new project's discipline:

- **Drifting acceptance criteria**: the bar was lowered several times (from "35 consecutive clears" to "per-stage clear rate"), and each revision invalidated the comparability of prior work. → The new project freezes the acceptance criteria before starting.
- **Building the UI first**: early effort went into a sci-fi interface before the functionality worked. → New rule: debug functionality first, polish the shell last.
- **Hardcoded defensive positions**: the teacher bot defended a fixed spot, which deadlocked stages 6/13/21/28. → The new project uses dynamic interception points.
- **Changing two variables at once**: a7 changed two things together and the result could not be attributed. → One variable per experiment.
- **Confusing throughput definitions**: training throughput including the GPU update (1536 steps/s) was mistaken for simulator throughput, throwing the MPC budget off by an order of magnitude. Real pure-logic throughput is **152k steps/s**; effective throughput including PPO updates is only ~11.4k steps/s — these two must never be mixed. → Budget from conservative measurements.
- **BC teacher/student information mismatch**: the teacher sees global state, the student sees frames; the information cannot be inferred. → The new project avoids imitation learning entirely.
- **Debugging before searching**: normalization/gating-saturation problems have standard diagnostic checklists in official docs and papers; instrumenting gradients by hand is reinventing the wheel. → New rule: search for the standard solution first, measure only when nothing exists; after 3 consecutive failures in one direction, stop and change course.

---

## 6. One-line summary

**The first approach was not "poorly tuned" — the route was wrong:** on a deterministic, perfect simulator, computing a few steps of the future beats letting a network grope around inside a local optimum. After switching, stage 1 went from 20% (FSM) to 30/30 (MPC), then to all 35 stages passing — that result is itself the evidence for the decision.
