// BattleCityBot — headless conversion builder
// Reads ../original/game.js (untouched), applies 3 deterministic modifications,
// writes game.headless.js. Re-runnable; asserts the expected Math.random count.
//
// Modifications:
//   1. Insert mulberry32 seeded RNG after 'use strict' (seed=0 → native Math.random).
//   2. Replace all 15 Math.random() call sites with rnd().
//   3. Append __BC_HEADLESS__ export block (startPlay/update/aiStateFull/applyAction/save/load).
//
// Run: node game/headless/build_headless.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'original', 'game.js');
const OUT = path.join(HERE, 'game.headless.js');

const RNG_HEADER = `
// ─── Headless seeded RNG (mulberry32; seed=0 falls back to native Math.random) ───
let __rngState = 0;
let __rngSeeded = false;
function __setSeed(s) { __rngState = s >>> 0; __rngSeeded = __rngState !== 0; }
function rnd() {
  if (!__rngSeeded) return Math.random();
  __rngState = (__rngState + 0x6D2B79F5) >>> 0;
  let v = __rngState;
  v = Math.imul(v ^ (v >>> 15), v | 1);
  v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
  return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
}
`;

// Mutable top-level globals that define a complete game state (audited from game.js).
// keys is const {} → property replace; everything else is let → direct assign.
const FIELDS = [
  'stageIdx', 'selectedStage', 'curtainRow', 'curtainTarget',
  'frameCount', 'gamePhase', 'titleFrame', 'titleTimer', 'titleCursor',
  'titleDownHeld', 'titleUpHeld', 'titleFireHeld', 'demoMode', 'selectKeyHeld',
  'numPlayers', 'p1Score', 'p1Lives', 'p1NextLifeScore',
  'p2Score', 'p2Lives', 'p2NextLifeScore', 'hiScore', 'newHiScorePlayer',
  'enemiesLeft', 'activeEnemyCount', 'freezeTimer', 'shovelTimer',
  'eagleAlive', 'eagleExpTimer', 'spawnRot', 'spawnDelay', 'phaseTimer',
  'powerUp', 'puFlashTimer', 'puFlashPos', 'grenadeFlash',
  'grid', 'brickBits', 'entities', 'bullets', 'playerRespawnTimer',
  'goScrollX', 'goScrollY', 'goScrollDir', 'goScrollTimer', 'goScrollFrame',
  'killCounts', 'tallyState', 'victoryPhase', 'victoryTimer', 'victoryScrollX',
  'fireHeld', 'activeBGSet', 'customMap',
  'editX', 'editY', 'editTileType', 'editHoldCount', 'editACycleTimer', 'editBHoldTimer', 'editStartHeld',
];

const LOAD_ASSIGN = FIELDS.map(f => `    ${f} = s.${f};`).join('\n');

const EXPORT_BLOCK = `
// ─── Headless export block (BattleCityBot; appended by build_headless.mjs) ───
globalThis.__BC_HEADLESS__ = {
  setSeed: __setSeed,
  rngState: () => ({ state: __rngState, seeded: __rngSeeded }),
  // Start a level directly in 'play' (skip 180-frame banner). 1 player, no demo, no bridge.
  startPlay(idx, opts) {
    opts = opts || {};
    numPlayers = 1; demoMode = false; aiControl = false;
    p1Score = opts.score ?? 0; p1Lives = opts.lives ?? 2; p1NextLifeScore = 20000;
    p2Score = 0; p2Lives = 2; p2NextLifeScore = 20000;
    for (const k of Object.keys(keys)) delete keys[k];
    fireHeld = [false, false];
    initLevel(idx);
    gamePhase = 'play'; phaseTimer = 0;
  },
  update,
  aiState,
  // aiState + authoritative kill counters (original aiState lacks killCounts).
  aiStateFull() {
    const s = aiState();
    s.killCounts = killCounts ? killCounts.slice() : null;
    return s;
  },
  // Raw keyboard-path control (aiControl=false): dir -1|0up|1left|2down|3right, fire edge-triggered.
  applyAction(dir, fire) {
    keys['ArrowUp'] = dir === 0; keys['ArrowLeft'] = dir === 1;
    keys['ArrowDown'] = dir === 2; keys['ArrowRight'] = dir === 3;
    keys['Space'] = !!fire;
  },
  saveState() {
    return JSON.parse(JSON.stringify({
      v: 1,
      rng: { state: __rngState, seeded: __rngSeeded },
      keys,
      ${FIELDS.join(',\n      ')},
    }));
  },
  loadState(s) {
    if (!s || s.v !== 1) throw new Error('bad snapshot version');
    __rngState = s.rng.state >>> 0; __rngSeeded = !!s.rng.seeded;
${LOAD_ASSIGN}
    for (const k of Object.keys(keys)) delete keys[k];
    Object.assign(keys, s.keys);
  },
};
`;

const src = fs.readFileSync(SRC, 'utf8');
const sites = (src.match(/Math\.random\(\)/g) || []).length;
if (sites !== 15) throw new Error(`expected 15 Math.random() sites in original game.js, found ${sites}`);
if (!src.startsWith("'use strict';")) throw new Error('original game.js must start with use strict');

const replaced = src.replace(/Math\.random\(\)/g, 'rnd()');
const out = src.slice(0, "'use strict';".length) + RNG_HEADER + replaced.slice("'use strict';".length) + '\n' + EXPORT_BLOCK;
fs.writeFileSync(OUT, out);
console.log(`built ${OUT} (${out.length} bytes, ${sites} RNG sites replaced, ${FIELDS.length} state fields)`);