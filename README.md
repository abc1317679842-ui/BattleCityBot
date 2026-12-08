[简体中文](README.zh.md) | **English**

# BattleCityBot

**A reactive AI for the Famicom classic Battle City — zero neural training, all 35 stages cleared, real-time playable.**

A clean-room web rewrite of the 1985 Famicom game *Battle City* (Namco), plus a bot that clears all 35 stages under random seeds. No PyTorch, no CUDA, no neural networks — just deterministic rollouts in a shadow copy of the engine, combined with reusable navigation primitives. Ships with a sci-fi styled live dashboard: the pixel-perfect game on the left, every AI decision on the right.

![Live dashboard: the original game on the left, AI decision panels on the right](docs/hero-running.png)

---

## Results

| Metric | Result | Notes |
|---|---|---|
| **35/35 stages cleared** | all ≥80% | 12 hard + 23 normal stages; 30 random seeds × 2 independent batches |
| **Worst-stage pass rate** | 24/30 (80%) | the two hardest, L17 and L32; all others 29–30/30 |
| **Batch consistency** | no regression | seeds 1–30 and 101–130 both fully passing |
| **Decision latency** | mean 4.83 ms / P99 14.57 ms / max 21.08 ms | 35,774 decisions across 13 stages; 33 ms real-time budget |
| **Frame rate** | 60 game-fps | drift-compensated clock, locked to original speed |
| **Determinism** | byte-identical | three independent runs across 13 stages produce the same actionSha256 |

Every number comes from the evaluation JSON under `eval/runs/`. Reproduce it yourself:

```bash
node eval/sweep_parallel.mjs        # sweep all 35 stages
node eval/batch_eval.mjs --bot bot/gateB.mjs --level 1 --seeds 30
```

Aggregate result: `eval/runs/sweep-gateB-final-35.json` (`allOk: true`). Unloaded timing: `eval/runs/decide-clean-seed1.json`.

---

## Quick start

**Zero dependencies** (Node.js 18+, no `npm install`):

```bash
node server/live.mjs
# open http://127.0.0.1:8765
```

Press **Start**. Jump to any stage from the timeline or pin a seed. The left pane is the game; the right pane shows live status, the current frame's decision (with latency and decision source), a time scrubber, enemy details, and an event stream. Includes a Chinese/English toggle, volume control, pause and restart.

**No Node?** Grab a portable build from [Releases](https://github.com/abc1317679842-ui/BattleCityBot/releases):

- `BattleCityBot-Windows-Portable.zip` (43 MB)
- `BattleCityBot-macOS-Portable.zip` (83 MB)
- `BattleCityBot-Linux-Portable.zip` (95 MB)

Batch evaluation and the headless simulator are dependency-free too:

```bash
node game/headless/build_headless.mjs   # regenerate the headless build from the original game.js
node game/tests/smoke_test.mjs          # 7 checks: 35-stage load / determinism / save-load / throughput
```

---

## How it works

In one line: **instead of training a network, compute a few steps ahead in a perfect simulator.**

The game code *is* a deterministic simulator, so we search forward directly — far more controllable and debuggable than coaxing a network toward a policy.

```
game/original/   original source and level data (never modified)
game/headless/   seeded RNG + rAF decoupling + save/load + full aiState
bot/gateA.mjs    short-horizon MPC: 5 candidate directions × 40-frame shadow rollout
bot/gateB.mjs    hard-stage specialist: initialization-time shadow policy selection
eval/            batch evaluation / full sweep / determinism checks / replay logs
server/live.mjs  dependency-free live server (SSE snapshots + 60fps driver + worker RPC)
frontend/        vanilla HTML/CSS/JS sci-fi UI (no build step)
tools/guards.mjs static + live regression guardrails (16 assertions)
```

**Two key design choices:**

1. **Score candidates by simulating them, not by guessing with heuristics.** `gateA` snapshots the full state plus RNG, runs a 40-frame rollout for each candidate direction, and scores real outcomes (stage cleared / base alive / lives / kills). Steel walls are strictly distinguished from destructible brick, so the bot never wastes time shooting through steel.
2. **Hard stages use initialization-time selection, keeping slow work out of the real-time loop.** At stage start, `gateB` tries each candidate policy in a full outer episode and only adopts ones that actually clear the stage. During play, `decide()` holds at 4.83 ms mean.

The original `game/original/` has never been modified — every capability comes from an external bot plus the headless mirror.

---

## Design decisions: why this approach

This project changed direction twice. What you see now was forced by failure. **The full post-mortem of the first approach (pure vision PPO) — why it was picked, how far it got, what broke, and why it was stopped — is in [docs/first-approach-postmortem.md](docs/first-approach-postmortem.md).** The short version: PPO runs into structural obstacles here (a local-optimum attractor, every public precedent limited, 24M steps without progress), so throwing more network capacity and data at it would only be funding a research bet. We switched to search.

### Why search works

The first version was a hand-tuned FSM priority stack (survive > defend base > kill > pick up > patrol). After nine iterations, stage 1's pass rate was oscillating between 6.7%, 30% and 20% — fixing one failure mode just surfaced another. The breakthrough was **actually simulating the candidates**: take a full snapshot plus RNG, run each candidate direction in a cloned environment, and score by real outcome instead of letting heuristics fight each other. Stage 1 jumped from 20% to 30/30.

Hard stages then exposed the next problem: the general policy fails on steel walls, ice and water, while hardcoded defensive positions break other stages. That is what `gateB`'s **initialization-time shadow selection** solves — expensive computation runs at stage start, and the real-time loop only executes already-validated policies. That is where 35/35 comes from.

### Three principles throughout

- **No research bets, only engineering.** Every failure can be traced with save/load replays to a specific heuristic, never "loss won't drop and we don't know why."
- **One variable at a time.** Early on we changed two variables together and could not attribute the result. After that, one change per experiment.
- **Guardrails freeze past bugs.** The UI went through a dozen revisions with "invisible regressions" (dead writes, shield sprite mutations, out-of-sync button states). `tools/guards.mjs` freezes those into 16 assertions, run after every change.

---

## Known limitations

- Pass rates cover only seeds 1–30 and 101–130 (60 seeds) — **not arbitrary seeds**.
- `decide` latency was measured with no other load; running batch evaluation in parallel inflates it through CPU contention.
- Hard-stage initialization is slow in wall-clock terms (L32 ~67 s, L33 ~65 s). It is excluded from `decide` latency, but switching stages means waiting.
- The Linux / macOS portable builds have not been validated on real hardware (only script syntax and executable bits were checked).
- **The graphics are not original work**: `chr_all.png` and derived atlases are tiles exported from the original CHR ROM, copyright Namco. The MIT license covers code only, not these graphics.

---

## Layout

```
docs/            screenshots and technical notes
game/original/   original source and decoded level data
game/headless/   reproducible headless simulator build
bot/             noop / random / FSM / gateA / gateB
eval/            evaluator plus all raw results under eval/runs/
server/          live runner and bot worker
frontend/        zero-build sci-fi web UI
tools/           packaging scripts and regression guardrails
dist/            portable build artifacts (published in Releases)
```

---

## License

**MIT** — see [LICENSE](LICENSE).

`game/original/` retains the MIT license and attribution of the upstream [vgrichina/battlecity](https://github.com/vgrichina/battlecity).

> One exception: `frontend/assets/chr_all.png` and derived atlases are exported from the original CHR ROM, copyright Namco, and are not covered by the MIT license. To be fully compliant, replace them with redrawn tiles.

---

## Credits

This project did not start from zero. Thanks to:

- **[vgrichina/battlecity](https://github.com/vgrichina/battlecity)** — `game/original/` is based on this repository's browser rewrite and reverse-engineering work. Its 6502 disassembly, level data decoding and clean-room web implementation are the foundation of the whole project. MIT licensed, copyright the original author; we kept the original README and source-header attributions.
- **Namco / Bandai Namco Entertainment** — owners of *Battle City* (バトルシティー, 1985). This repository contains no `.nes` ROM file, but `chr_all.png` and related atlases are indeed exported from the original CHR ROM — the graphics remain Namco's copyright, and we state that plainly rather than pretending they are original art.
- **The JEV controller's author** — the JEV tactical planner, local real-time controller and Chinese combat panel preserved under `game/original/` come from later work upstream; this project only reuses the navigation pure functions (`navigation.mjs`) without modifying that file.
- **Researchers behind the public precedents** — the UPM SB3-PPO master's project, Stanford CS221, the sb3-contrib #224 discussion, munhouiani/AI-Battle-City, and community FSM bots. Their failures and successes are the evidence behind our route choice — without those public explorations, the decision to switch to search would have come much later.

If anything is missing, please open an issue and we'll add it.
