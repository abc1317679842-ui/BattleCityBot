// BattleCityBot — batch evaluation harness (Gate 0 deliverable).
// Runs a bot over K seeds on one level, reports single-attempt clear rate.
//
// Usage:
//   node eval/batch_eval.mjs --bot bot/noop.mjs --level 1 --seeds 30
//     [--first-seed 1] [--max-frames 30000] [--repeat 2] [--replay] [--out eval/runs]
//
// Bot contract (ES module): export function decide(state) → {dir, fire};
//   optional export function init(seed) called before each episode.
//   state = aiStateFull() (see 数据契约 / game.js aiState + killCounts).
//
// Outcome taxonomy:
//   clear            phase play→clear/victory  (WIN)
//   base_destroyed   eagle destroyed (own bullets count too — original behavior)
//   lives_exhausted  players.lives < 0  (lives==0 still respawns!)
//   timeout          frame budget reached
//   phase:<other>    unexpected phase exit
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createEnv } from '../game/headless/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return (v === undefined || v.startsWith('--')) ? true : v;
}

const botPath = path.resolve(ROOT, String(arg('bot', 'bot/noop.mjs')));
const level = Number(arg('level', 1));
const seeds = Number(arg('seeds', 30));
const firstSeed = Number(arg('first-seed', 1));
const maxFrames = Number(arg('max-frames', 30000));
const repeat = Number(arg('repeat', 2));
const wantReplay = !!arg('replay', false);
const outDir = path.resolve(ROOT, String(arg('out', 'eval/runs')));
fs.mkdirSync(outDir, { recursive: true });

const bot = await import(pathToFileURL(botPath).href);
if (typeof bot.decide !== 'function') throw new Error('bot must export decide(state)');

function runEpisode(seed) {
  const env = createEnv({ seed });
  env.start(level);
  // ctx for search/MPC bots: save() = full live snapshot; sim = lazy shadow env to load+rollout.
  let _sim = null;
  const ctx = { seed, level, save: () => env.save(), get sim() { return _sim || (_sim = createEnv({ seed })); } };
  if (bot.init) bot.init(seed, ctx);
  const replay = wantReplay ? [] : null;
  let frames = 0, decisions = 0, outcome = 'timeout';
  while (frames < maxFrames) {
    const st = env.state();
    const a = bot.decide(st, ctx) || {};
    const dir = Number.isInteger(a.dir) ? a.dir : -1;
    const fire = !!a.fire;
    if (replay) replay.push({ f: st.frame, dir, fire, phase: st.phase, eagle: st.eagleAlive, lives: st.players.lives });
    env.act(dir, fire, repeat);
    frames += repeat; decisions++;
    const s = env.state();
    if (s.phase !== 'play') {
      outcome = (s.phase === 'clear' || s.phase === 'victory') ? 'clear' : 'phase:' + s.phase;
      break;
    }
    if (!s.eagleAlive) { outcome = 'base_destroyed'; break; }
    if (s.players.lives < 0) { outcome = 'lives_exhausted'; break; }
  }
  const s = env.state();
  const kills = s.killCounts ? s.killCounts.reduce((a, b) => a + b, 0) : null;
  const result = {
    seed, level, outcome, clear: outcome === 'clear', frames, decisions,
    score: s.players.score, lives: s.players.lives, kills,
    eagleAlive: s.eagleAlive, enemiesLeft: s.enemiesLeft,
  };
  if (replay) {
    const rp = path.join(outDir, `replay-${path.basename(botPath, '.mjs')}-L${level}-s${seed}.jsonl`);
    fs.writeFileSync(rp, replay.map(r => JSON.stringify(r)).join('\n') + '\n');
    result.replay = rp;
  }
  return result;
}

const t0 = process.hrtime.bigint();
const results = [];
for (let i = 0; i < seeds; i++) results.push(runEpisode(firstSeed + i));
const ms = Number(process.hrtime.bigint() - t0) / 1e6;

const clears = results.filter(r => r.clear).length;
const breakdown = {};
for (const r of results) breakdown[r.outcome] = (breakdown[r.outcome] || 0) + 1;
const summary = {
  bot: path.basename(botPath), level, seeds, firstSeed, repeat, maxFrames,
  clears, passRate: clears / seeds, breakdown,
  meanFrames: Math.round(results.reduce((a, r) => a + r.frames, 0) / seeds),
  meanKills: results.reduce((a, r) => a + (r.kills || 0), 0) / seeds,
  wallMs: Math.round(ms),
  fps: Math.round(results.reduce((a, r) => a + r.frames, 0) / (ms / 1000)),
};
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.join(outDir, `eval-${summary.bot}-L${level}-${stamp}.json`);
fs.writeFileSync(outFile, JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log('saved ' + outFile);