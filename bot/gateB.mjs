// Gate B: deterministic MPC with long-range eagle defense and anti-stuck safeguards.
// Derived from gateA, kept as a separate file for sweep cache correctness.
import { navigationHint } from '../game/original/navigation.mjs';
import * as gateA from './gateA.mjs';
const DX = [0, -1, 0, 1];
const DY = [-1, 0, 1, 0];
const EAGLE = { x: 120, y: 216 };
const DIRS = [-1, 0, 1, 2, 3];
const NORMAL_HORIZON = 40;
const DEFENSE_HORIZON = 120;
const ANCHOR_STAGES = new Set([5, 6, 21, 24, 27, 28, 32, 33]);
const ANCHOR_ALWAYS = new Set([11, 13, 34]);
const ESCAPE_STAGES = new Set([21]);
const WEAK_STAGES = new Set([5, 6, 11, 12, 13, 17, 21, 24, 27, 28, 32, 33, 34]);
const TUNE = JSON.parse(process.env.GATEB_TUNE || '{}');
const BASE_TUNE = { ...TUNE };
const PORTFOLIOS = {
  5: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 100, macro: true },
    { horizon: 80, macro: true, powerup: 100 }, { horizon: 80, macro: true, anchor: 20 },
  ],
  6: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 100, macro: true },
    { horizon: 80, macro: true, powerup: 100 }, { horizon: 80, macro: true, anchor: 20 },
  ],
  11: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 80, macro: true, powerup: 100 },
  ],
  12: [
    { delegateA: true }, { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 100, macro: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  13: [
    {}, { horizon: 80, macro: true }, { navigation: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  17: [
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 2 },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 4 },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 3 },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 6 },
    { horizon: 80, macro: true, adaptive17: true, escape: true },
    { horizon: 80, macro: true, adaptive17: true, escape: true, endgameAnchor: 100, endgameKills: 18 },
    { horizon: 80, macro: true, powerup: 100, escape: true },
    { navigation: true },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 7 },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 8 },
    { horizon: 80, macro: true, escape: true, jitter: 30000, jitterSeed: 5 },
  ],
  21: [
    { horizon: 80, macro: true, opening21: true, openingX: 115 },
    { horizon: 80, macro: true, opening21: true, openingX: 111 },
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  24: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 100, macro: true },
    { horizon: 80, macro: true, powerup: 100 }, { horizon: 80, macro: true, anchor: 20 },
  ],
  27: [
    {}, { horizon: 80, macro: true }, { navigation: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  28: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  32: [
    { navigation: true, navigationUntilKills: 15, horizon: 80, macro: true },
    { navigation: true, navigationGuardX: 168, navigationGuardY: 216, navigationUntilKills: 15, horizon: 80, macro: true },
    { navigation: true, navigationGuardX: 200, navigationGuardY: 216, navigationUntilKills: 12, horizon: 80, macro: true },
    { navigation: true, navigationGuardX: 88, navigationGuardY: 216 },
    { navigation: true, navigationGuardX: 88, navigationGuardY: 216, navigationUntilKills: 12, horizon: 120, macro: true, bottomEmergency: true },
    { navigation: true, navigationUntilKills: 12, horizon: 120, macro: true, bottomEmergency: true },
    { horizon: 80, macro: true, anchor: 60 },
    { horizon: 80, macro: true, anchor: 40 },
    { horizon: 120, macro: true, anchor: 60 },
    { horizon: 80, macro: true, jitter: 30000, jitterSeed: 4 },
    { horizon: 80, macro: true },
    { navigation: true },
    { navigation: true, navigationUntilKills: 4, horizon: 80, macro: true },
  ],
  33: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 80, macro: true, powerup: 100 },
  ],
  34: [
    { horizon: 80, macro: true }, { navigation: true },
    { horizon: 60, macro: true }, { horizon: 100, macro: true },
    { horizon: 80, macro: true, powerup: 100 }, { horizon: 80, macro: true, anchor: 20 },
  ],
};

let CTX = null;

/* 候选参数 → 人读标签（选型进度面板用），中英各一份，由前端按当前语言挑 */
function profileLabel(p = {}) {
  const z = [], e = [];
  const push = (a, b) => { z.push(a); e.push(b); };
  if (p.delegateA) push('交给 gateA', 'gateA takeover');
  if (p.navigation) push('导航寻路', 'navigation');
  if (p.horizon != null) push('前瞻 ' + p.horizon, 'horizon ' + p.horizon);
  if (p.macro) push('宏观', 'macro');
  if (p.powerup != null) push('道具优先 ' + p.powerup, 'powerup ' + p.powerup);
  if (p.anchor != null) push('锚分 ' + p.anchor, 'anchor ' + p.anchor);
  if (p.escape) push('脱困', 'escape');
  if (p.adaptive17) push('自适应', 'adaptive');
  if (p.opening21) push('开局位 X' + p.openingX, 'opening X' + p.openingX);
  if (p.jitter != null) push('抖动 #' + (p.jitterSeed ?? '?'), 'jitter #' + (p.jitterSeed ?? '?'));
  if (p.navigationGuardX != null) push('守点 (' + p.navigationGuardX + ',' + p.navigationGuardY + ')', 'guard (' + p.navigationGuardX + ',' + p.navigationGuardY + ')');
  if (p.navigationUntilKills != null) push('导航至 ' + p.navigationUntilKills + ' 杀', 'navigate to ' + p.navigationUntilKills + ' kills');
  if (p.endgameKills != null) push('终局 ' + p.endgameKills + ' 杀', 'endgame ' + p.endgameKills + ' kills');
  if (p.bottomEmergency) push('底部危急', 'bottom emergency');
  return {
    zh: z.length ? z.join(' · ') : '默认参数',
    en: e.length ? e.join(' · ') : 'default profile',
  };
}
/* 同一候选的中英两份标签（profileLabel 内部两套都算好，这里直接给对象） */
function profileLabels(p = {}) {
  return profileLabel(p);
}
function bestInfo(b) {
  return b ? { label: profileLabels(b.profile), outcome: b.result.outcome, frames: b.result.frames, kills: b.result.kills } : null;
}
let lastDir = -1;
let lastFire = false;
let defenseRoute = [], defenseIndex = 0, defenseKey = '';
let progressX = -1, progressY = -1, progressFrame = 0, escapeDir = -1, escapeUntil = 0;
let openingPhase = 0;
let adaptiveProfile = 0;
let portfolioChoice = null;

function applyTune(profile = {}) {
  for (const key of Object.keys(TUNE)) delete TUNE[key];
  Object.assign(TUNE, BASE_TUNE, profile);
}
function resetPlannerState() {
  lastDir = -1;
  lastFire = false;
  defenseRoute = []; defenseIndex = 0; defenseKey = '';
  progressX = progressY = -1; progressFrame = 0; escapeDir = -1; escapeUntil = 0;
  openingPhase = 0;
  adaptiveProfile = 0;
}
function simulateProfile(ctx, initial, onTick) {
  const sim = ctx.sim;
  sim.load(initial);
  let outerSnapshot = sim.save();
  const planningCtx = { seed: ctx.seed, level: ctx.level, save: () => outerSnapshot, sim };
  CTX = planningCtx;
  if (TUNE.delegateA && gateA.init) gateA.init(ctx.seed, planningCtx);
  const maxF = TUNE.portfolioMax ?? 30000;
  let frames = 0, outcome = 'timeout', nextTick = 120;
  while (frames < maxF) {
    outerSnapshot = sim.save();
    const state = sim.state();
    const action = decide(state, planningCtx) || { dir: -1, fire: false };
    sim.load(outerSnapshot);
    sim.act(Number.isInteger(action.dir) ? action.dir : -1, !!action.fire, 2);
    frames += 2;
    const after = sim.state();
    // 心跳：让面板能看见"真在算"，每 ~120 帧（约 2 秒游戏时间）报一次
    if (onTick && frames >= nextTick) {
      nextTick = frames + 120;
      onTick({ frames, max: maxF, kills: killsOf(after), left: after.enemiesLeft ?? null, alive: after.activeEnemyCount ?? null });
    }
    if (after.phase !== 'play') {
      outcome = (after.phase === 'clear' || after.phase === 'victory') ? 'clear' : 'phase:' + after.phase;
      break;
    }
    if (!after.eagleAlive) { outcome = 'base_destroyed'; break; }
    if (after.players.lives < 0) { outcome = 'lives_exhausted'; break; }
  }
  const state = sim.state();
  const kills = killsOf(state);
  return { outcome, frames, kills, score: (outcome === 'clear' ? 1e12 - frames : kills * 10000 + frames) };
}

export function init(seed, ctx) {
  if (!WEAK_STAGES.has(ctx.level)) {
    if (gateA.init) gateA.init(seed, ctx);
    return;
  }
  CTX = ctx;
  applyTune();
  resetPlannerState();
  portfolioChoice = null;
  const profiles = TUNE.portfolio === false ? null : (TUNE.profiles || PORTFOLIOS[ctx.level]);
  if (profiles?.length && ctx.save && ctx.sim) {
    const initial = ctx.save();
    let best = null;
    const post = ctx.onProgress;
    const labels = profiles.map(p => profileLabel(p));
    if (post) post({ phase: 'start', n: profiles.length, all: labels });
    for (let i = 0; i < profiles.length; i++) {
      applyTune(profiles[i]);
      resetPlannerState();
      if (post) post({ phase: 'run', i: i, n: profiles.length, label: labels[i], best: bestInfo(best) });
      const tick = t => { if (post) post({ phase: 'tick', i: i, n: profiles.length, best: bestInfo(best), ...t }); };
      const result = simulateProfile(ctx, initial, tick);
      if (!best || result.score > best.result.score) best = { profile: profiles[i], result, index: i };
      if (post) post({ phase: 'tried', i: i + 1, n: profiles.length, label: labels[i],
                       outcome: result.outcome, frames: result.frames, kills: result.kills,
                       best: bestInfo(best) });
      if (result.outcome === 'clear') {
        // 第一个通关就停：剩余候选不再评估，明确告知前端"跳过"，免得列表停在"待评估"
        if (post) post({ phase: 'end', i: i + 1, n: profiles.length, reason: 'clear', best: bestInfo(best) });
        break;
      }
    }
    applyTune(best.profile);
    resetPlannerState();
    if (TUNE.delegateA && gateA.init) gateA.init(seed, ctx);
    portfolioChoice = { index: best.index, outcome: best.result.outcome, frames: best.result.frames, kills: best.result.kills };
    ctx.sim.load(initial);
    CTX = ctx;
  }
}

function enemiesOf(s) {
  return (s.enemies || []).filter(e => e && e.alive && e.spawnAnim === 0);
}
function killsOf(s) {
  return s.killCounts ? s.killCounts.reduce((a, b) => a + b, 0) : 0;
}
function outward(self, dir) {
  return (dir === 0 && self.y <= 24) || (dir === 1 && self.x <= 24) ||
    (dir === 2 && self.y >= 216) || (dir === 3 && self.x >= 216);
}
function shotCrossesEagle(self, dir) {
  if (!self || dir < 0) return false;
  const bx = self.x + DX[dir] * 8, by = self.y + DY[dir] * 8;
  if (dir === 0) return Math.abs(bx - EAGLE.x) < 12 && by >= EAGLE.y - 8;
  if (dir === 2) return Math.abs(bx - EAGLE.x) < 12 && by <= EAGLE.y + 8;
  if (dir === 1) return Math.abs(by - EAGLE.y) < 8 && bx >= EAGLE.x - 12;
  return Math.abs(by - EAGLE.y) < 8 && bx <= EAGLE.x + 12;
}
function steelBetween(grid, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.max(Math.abs(dx), Math.abs(dy));
  if (dist < 12) return false;
  const n = Math.ceil(dist / 4);
  for (let i = 1; i < n; i++) {
    const x = a.x + dx * i / n, y = a.y + dy * i / n;
    const c = Math.floor((x - 16) / 16), r = Math.floor((y - 16) / 16);
    if (r >= 0 && r < 13 && c >= 0 && c < 13) {
      const t = grid[r][c];
      if (t >= 5 && t <= 9) return true;
    }
  }
  return false;
}
function baseBulletEta(s, b) {
  if (b.owner < 2) return Infinity;
  const speed = b.powered ? 4 : 2;
  if (b.dir === 2 && Math.abs(b.x - EAGLE.x) < 12 && b.y < 208) {
    if (steelBetween(s.grid, b, { x: b.x, y: 208 })) return Infinity;
    return (208 - b.y) / speed;
  }
  if (b.dir === 3 && Math.abs(b.y - EAGLE.y) < 12 && b.x < 112) {
    if (steelBetween(s.grid, b, { x: 112, y: b.y })) return Infinity;
    return (112 - b.x) / speed;
  }
  if (b.dir === 1 && Math.abs(b.y - EAGLE.y) < 12 && b.x > 128) {
    if (steelBetween(s.grid, b, { x: 128, y: b.y })) return Infinity;
    return (b.x - 128) / speed;
  }
  return Infinity;
}
function baseAlert(s) {
  for (const b of s.bullets || []) if (baseBulletEta(s, b) < 100) return true;
  for (const e of enemiesOf(s)) {
    if (e.dir === 2 && Math.abs(e.x - EAGLE.x) < 12 && e.y < 208 &&
      !steelBetween(s.grid, e, { x: e.x, y: 208 })) return true;
    if (Math.abs(e.y - EAGLE.y) < 12 &&
      ((e.dir === 3 && e.x < 112) || (e.dir === 1 && e.x > 128)) &&
      !steelBetween(s.grid, e, EAGLE)) return true;
  }
  return false;
}

function defenseTarget(s) {
  let best = null, bestEta = Infinity;
  for (const b of s.bullets || []) {
    const eta = baseBulletEta(s, b);
    if (eta < bestEta) { bestEta = eta; best = { x: b.x, y: b.y, eta, bullet: true }; }
  }
  for (const e of enemiesOf(s)) {
    if (e.dir !== 2 || Math.abs(e.x - EAGLE.x) >= 12 || e.y >= 208 ||
      steelBetween(s.grid, e, { x: e.x, y: 208 })) continue;
    const eta = (208 - e.y) / (e.type === 1 ? 1 : 0.5) + 30;
    if (eta < bestEta) { bestEta = eta; best = { x: e.x, y: e.y, eta, bullet: false }; }
  }
  return best;
}

function jitterValue(s, dir, channel = 0) {
  const amount = TUNE.jitter ?? 0;
  if (!amount) return 0;
  let x = ((s.frame / 40) | 0) + (dir + 2) * 131 + channel * 997 + (TUNE.jitterSeed ?? 0) * 7919 + s.stage * 37;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = (x ^ (x >>> 16)) >>> 0;
  return (x / 4294967295 - 0.5) * amount;
}

function potential(s, initialLives, initialKills, dir) {
  if (!s.eagleAlive) return -1e9 + s.frame;
  if (s.phase === 'clear' || s.phase === 'victory') return 1e9 - s.frame;
  const self = s.self;
  const livesLost = initialLives - s.players.lives;
  let v = (killsOf(s) - initialKills) * 120000 - livesLost * (TUNE.life ?? 500000);
  if (!self || !self.alive) return v - 200000;
  if (s.powerUp && (TUNE.powerup ?? 0) > 0) {
    v -= (Math.abs(self.x - s.powerUp.x) + Math.abs(self.y - s.powerUp.y)) * TUNE.powerup;
  }
  const anchorActive = ANCHOR_ALWAYS.has(s.stage) || TUNE.alwaysAnchor ||
    ((ANCHOR_STAGES.has(s.stage) || TUNE.forceAnchor) && (baseAlert(s) || enemiesOf(s).some(e =>
      Math.abs(e.x - EAGLE.x) + Math.abs(e.y - EAGLE.y) < 170)));
  if (anchorActive) {
    v -= (Math.abs(self.x - 120) + Math.abs(self.y - 168)) * (TUNE.anchor ?? 50);
  }
  if (TUNE.endgameAnchor && killsOf(s) >= (TUNE.endgameKills ?? 18)) {
    v -= (Math.abs(self.x - 120) + Math.abs(self.y - 120)) * TUNE.endgameAnchor;
  }
  if (outward(self, dir) || (dir < 0 && outward(self, self.dir))) v -= 10000;

  const enemies = enemiesOf(s);
  if (enemies.length) {
    let bestCombat = Infinity;
    let nearestBase = Infinity;
    let basePressure = 0;
    for (const e of enemies) {
      const dx = Math.abs(e.x - self.x), dy = Math.abs(e.y - self.y);
      const misalign = Math.min(dx, dy);
      const blocked = misalign <= 8 && steelBetween(s.grid, self, e);
      const combat = dx + dy + misalign * 5 - e.y * 0.45 + (blocked ? 90 : 0);
      if (combat < bestCombat) bestCombat = combat;
      const de = Math.abs(e.x - EAGLE.x) + Math.abs(e.y - EAGLE.y);
      if (de < nearestBase) nearestBase = de;
      if (de < 170) basePressure += 170 - de;
      if (e.dir === 2 && Math.abs(e.x - EAGLE.x) < 12 && e.y < 208 &&
        !steelBetween(s.grid, e, { x: e.x, y: 208 })) {
        const eta = (208 - e.y) / (e.type === 1 ? 1 : 0.5);
        v -= 500000 / (eta + 20);
      }
    }
    v -= bestCombat * 7 + basePressure * 26;
    v -= Math.max(0, nearestBase - 220) * 0.5;
    if (nearestBase < 100) v -= (100 - nearestBase) * 100;
  } else if (s.enemiesLeft > 0) {
    v -= (Math.abs(self.x - 120) + Math.abs(self.y - 168)) * 1.5;
  }

  // Eagle-bound bullets matter even before they enter the rollout horizon.
  let nearestBullet = Infinity;
  for (const b of s.bullets || []) {
    const eta = baseBulletEta(s, b);
    if (eta < nearestBullet) nearestBullet = eta;
    if (eta < 100) v -= 3000000 / (eta + 8);
  }
  // Move to a point below the incoming threat, then fire upward to cancel/kill it.
  const dt = defenseTarget(s);
  if (dt && (!dt.bullet || dt.eta < 120)) {
    const iy = 168; // above the eagle-wall top; crossing at 184–200 traps the tank in the spawn pocket
    const dx = Math.abs(self.x - dt.x), dy = Math.abs(self.y - iy);
    v -= (dx + dy) * 1000;
    if (dx <= 8 && self.y >= dt.y) v += dt.bullet ? 80000 : 50000;
  }

  let aligned = false;
  for (const e of enemies) {
    if ((Math.abs(e.x - self.x) <= 8 || Math.abs(e.y - self.y) <= 8)) {
      const d = Math.hypot(e.x - self.x, e.y - self.y);
      if (steelBetween(s.grid, self, e)) v -= 4000;
      else {
        aligned = true;
        v += Math.max(0, 180 - d) * 5;
      }
    }
  }
  if (!aligned) v -= 80;

  if (self.shieldTimer <= 0) {
    for (const b of s.bullets || []) {
      if (b.owner < 2) continue;
      let eta = Infinity;
      if ((b.dir === 0 || b.dir === 2) && Math.abs(b.x - self.x) < 10) {
        const ahead = b.dir === 2 ? self.y - b.y : b.y - self.y;
        if (ahead >= -4) eta = ahead / (b.powered ? 4 : 2);
      } else if ((b.dir === 1 || b.dir === 3) && Math.abs(b.y - self.y) < 10) {
        const ahead = b.dir === 3 ? self.x - b.x : b.x - self.x;
        if (ahead >= -4) eta = ahead / (b.powered ? 4 : 2);
      }
      if (eta < 40) v -= 90000 / (eta + 3);
    }
  }
  if (dir === lastDir) v += 1;
  return v;
}

function usefulFire(s, aim) {
  const self = s.self;
  for (const e of enemiesOf(s)) {
    const dx = e.x - self.x, dy = e.y - self.y;
    const aligned = (aim === 0 && dy < 0 && Math.abs(dx) < 10) ||
      (aim === 2 && dy > 0 && Math.abs(dx) < 10) ||
      (aim === 1 && dx < 0 && Math.abs(dy) < 10) ||
      (aim === 3 && dx > 0 && Math.abs(dy) < 10);
    if (aligned && !steelBetween(s.grid, self, e)) return true;
  }
  for (const b of s.bullets || []) {
    if (b.owner < 2) continue;
    const dx = b.x - self.x, dy = b.y - self.y;
    if ((aim === 0 && b.dir === 2 && dy < 0 && Math.abs(dx) < 6) ||
      (aim === 2 && b.dir === 0 && dy > 0 && Math.abs(dx) < 6) ||
      (aim === 1 && b.dir === 3 && dx < 0 && Math.abs(dy) < 6) ||
      (aim === 3 && b.dir === 1 && dx > 0 && Math.abs(dy) < 6)) return true;
  }
  const px = self.x + DX[aim] * 12, py = self.y + DY[aim] * 12;
  const c = Math.floor((px - 16) / 16), r = Math.floor((py - 16) / 16);
  return r >= 0 && r < 13 && c >= 0 && c < 13 && s.grid[r][c] <= 4;
}

function safeFire(s, dir) {
  if (!s.self || !s.self.alive || s.self.spawnAnim > 0) return false;
  const aim = dir < 0 ? s.self.dir : dir;
  if (aim < 0 || outward(s.self, aim)) return false;
  if (shotCrossesEagle(s.self, aim)) return false;
  return !TUNE.disciplinedFire || usefulFire(s, aim);
}

function rollout(snapshot, dir, horizon) {
  const sim = CTX.sim;
  sim.load(snapshot);
  let s = sim.state();
  const initialLives = s.players.lives, initialKills = killsOf(s);
  let best = -Infinity;
  for (let t = 0; t < horizon / 2; t++) {
    const fire = (t & 1) === 1 && safeFire(s, dir);
    sim.act(dir, fire, 2);
    s = sim.state();
    const value = potential(s, initialLives, initialKills, dir);
    // Catastrophic outcomes must override every earlier shaping high-score.
    if (!s.eagleAlive || s.players.lives < initialLives || s.phase !== 'play') return value;
    if (value > best) best = value;
  }
  return best;
}

function tileRC(x, y) {
  return {
    c: Math.max(0, Math.min(12, Math.floor((x - 24) / 16))),
    r: Math.max(0, Math.min(12, Math.floor((y - 24) / 16))),
  };
}
function defensePath(s, tx, ty) {
  const start = tileRC(s.self.x, s.self.y), goal = tileRC(tx, ty);
  const key = (r, c) => r * 13 + c;
  const open = [{ r: start.r, c: start.c, g: 0, f: 0 }];
  const gs = new Map([[key(start.r, start.c), 0]]), came = new Map(), closed = new Set();
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
    const cur = open.splice(bi, 1)[0], ck = key(cur.r, cur.c);
    if (closed.has(ck)) continue;
    closed.add(ck);
    if (cur.r === goal.r && cur.c === goal.c) {
      const out = [];
      let k = ck;
      while (came.has(k)) {
        out.push({ x: 24 + 16 * (k % 13), y: 24 + 16 * Math.floor(k / 13) });
        k = came.get(k);
      }
      out.reverse();
      const startCenter = { x: 24 + 16 * start.c, y: 24 + 16 * start.r };
      if (Math.abs(s.self.x - startCenter.x) > 8 || Math.abs(s.self.y - startCenter.y) > 8) out.unshift(startCenter);
      out.push({ x: tx, y: ty });
      return out;
    }
    for (let d = 0; d < 4; d++) {
      const r = cur.r + DY[d], c = cur.c + DX[d];
      if (r < 0 || r >= 13 || c < 0 || c >= 13) continue;
      const nk = key(r, c);
      if (closed.has(nk)) continue;
      const t = s.grid[r][c];
      if ((t >= 5 && t <= 10) || (r === 12 && c === 6)) continue;
      const cost = t <= 4 ? 7 : 1;
      const ng = cur.g + cost;
      if (ng < (gs.get(nk) ?? Infinity)) {
        gs.set(nk, ng); came.set(nk, ck);
        open.push({ r, c, g: ng, f: ng + Math.abs(r - goal.r) + Math.abs(c - goal.c) });
      }
    }
  }
  return null;
}
function defensiveAction(s, dt) {
  const self = s.self;
  // Once aligned below the threat, hold the vertical lane and shoot upward.
  if (Math.abs(self.x - dt.x) <= 9 && self.y <= 172 && self.y > dt.y) {
    const dir = self.dir === 0 ? -1 : 0;
    return { dir, fire: !lastFire && safeFire(s, 0) };
  }
  const key = `${s.stage}:${Math.round(dt.x / 8)}:168`;
  if (key !== defenseKey || defenseIndex >= defenseRoute.length) {
    defenseRoute = defensePath(s, dt.x, 168) || [];
    defenseIndex = 0;
    defenseKey = key;
  }
  if (!defenseRoute.length) return null;
  while (defenseIndex < defenseRoute.length) {
    const p = defenseRoute[defenseIndex];
    if (Math.abs(p.x - self.x) > 7 || Math.abs(p.y - self.y) > 7) break;
    defenseIndex++;
  }
  if (defenseIndex >= defenseRoute.length) return null;
  const wp = defenseRoute[defenseIndex];
  const dx = wp.x - self.x, dy = wp.y - self.y;
  let dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 3 : 1) : (dy > 0 ? 2 : 0);
  if (Math.abs(dx) <= 3) dir = dy > 0 ? 2 : 0;
  if (Math.abs(dy) <= 3) dir = dx > 0 ? 3 : 1;
  const names = ['up', 'left', 'down', 'right'];
  if (s.legalDirections && !s.legalDirections[names[dir]]) {
    const ahead = { x: self.x + DX[dir] * 12, y: self.y + DY[dir] * 12 };
    const rc = tileRC(ahead.x, ahead.y);
    if (s.grid[rc.r][rc.c] <= 4) return { dir, fire: !lastFire && safeFire(s, dir) };
    let alt = -1, bd = Infinity;
    for (let d = 0; d < 4; d++) {
      if (!s.legalDirections[names[d]]) continue;
      const nd = Math.abs(self.x + DX[d] * 8 - wp.x) + Math.abs(self.y + DY[d] * 8 - wp.y);
      if (nd < bd) { bd = nd; alt = d; }
    }
    if (alt < 0) return null;
    dir = alt;
  }
  return { dir, fire: false };
}

function reactiveTarget(s, mode) {
  const self = s.self, enemies = enemiesOf(s);
  if (!enemies.length) return null;
  let best = null, bs = Infinity;
  for (const e of enemies) {
    const dx = Math.abs(e.x - self.x), dy = Math.abs(e.y - self.y);
    const de = Math.abs(e.x - EAGLE.x) + Math.abs(e.y - EAGLE.y);
    const score = mode === 'base' ? de * 4 + dx + dy : dx + dy + Math.min(dx, dy) * 5 - e.y * 0.45;
    if (score < bs) { bs = score; best = e; }
  }
  return best;
}
function selfDanger(s, x, y) {
  let danger = 0;
  for (const b of s.bullets || []) {
    if (b.owner < 2) continue;
    let eta = Infinity;
    const speed = b.powered ? 4 : 2;
    if ((b.dir === 0 || b.dir === 2) && Math.abs(b.x - x) < 10) {
      const ahead = b.dir === 2 ? y - b.y : b.y - y;
      if (ahead >= -4) eta = ahead / speed;
    } else if ((b.dir === 1 || b.dir === 3) && Math.abs(b.y - y) < 10) {
      const ahead = b.dir === 3 ? x - b.x : b.x - x;
      if (ahead >= -4) eta = ahead / speed;
    }
    if (eta < 50) danger += 1000 / (eta + 2);
  }
  for (const e of enemiesOf(s)) {
    const d = Math.abs(e.x - x) + Math.abs(e.y - y);
    if (d < 32) danger += (32 - d) * 2;
  }
  return danger;
}
function dodgeAction(s, fireEdge) {
  const self = s.self;
  if (selfDanger(s, self.x, self.y) < 8) return reactiveAction(s, 'hunt', fireEdge);
  const target = reactiveTarget(s, 'hunt');
  const names = ['up', 'left', 'down', 'right'];
  let best = { dir: -1, fire: false }, bs = Infinity;
  for (const dir of DIRS) {
    if (dir >= 0 && s.legalDirections && !s.legalDirections[names[dir]]) continue;
    const nx = self.x + (dir < 0 ? 0 : DX[dir] * 6), ny = self.y + (dir < 0 ? 0 : DY[dir] * 6);
    let score = selfDanger(s, nx, ny) * 100;
    if (dir >= 0 && outward(self, dir)) score += 1e6;
    if (target) score += Math.min(Math.abs(target.x - nx), Math.abs(target.y - ny)) * 3;
    if (dir === self.dir) score -= 0.1;
    if (score < bs) {
      bs = score;
      best = { dir, fire: fireEdge && dir >= 0 && safeFire(s, dir) && usefulFire(s, dir) };
    }
  }
  return best;
}

function reactiveAction(s, mode, fireEdge) {
  if (mode === 'dodge') return dodgeAction(s, fireEdge);
  const self = s.self;
  if (mode === 'spawn') {
    if (Math.abs(self.x - 120) <= 9 && self.y <= 64) {
      return { dir: self.dir === 0 ? -1 : 0, fire: fireEdge && safeFire(s, 0) };
    }
    const path = defensePath(s, 120, 56);
    if (path && path.length) {
      let index = 0;
      if (path.length > 1 && Math.abs(path[0].x - self.x) <= 4 && Math.abs(path[0].y - self.y) <= 4) index = 1;
      const wp = path[index], wx = wp.x - self.x, wy = wp.y - self.y;
      const dir = Math.abs(wx) >= Math.abs(wy) ? (wx > 0 ? 3 : 1) : (wy > 0 ? 2 : 0);
      return { dir, fire: fireEdge && safeFire(s, dir) };
    }
  }
  const target = reactiveTarget(s, mode === 'base' ? 'base' : 'hunt');
  if (!target) return { dir: -1, fire: false };
  const dx = target.x - self.x, dy = target.y - self.y;
  if (mode === 'huntAstar' && (Math.abs(dx) > 9 && Math.abs(dy) > 9 || steelBetween(s.grid, self, target))) {
    const path = defensePath(s, target.x, target.y);
    if (path && path.length) {
      let index = 0;
      if (path.length > 1 && Math.abs(path[0].x - self.x) <= 4 && Math.abs(path[0].y - self.y) <= 4) index = 1;
      const wp = path[index], wx = wp.x - self.x, wy = wp.y - self.y;
      const dir = Math.abs(wx) >= Math.abs(wy) ? (wx > 0 ? 3 : 1) : (wy > 0 ? 2 : 0);
      return { dir, fire: fireEdge && safeFire(s, dir) };
    }
  }
  const names = ['up', 'left', 'down', 'right'];
  if (Math.abs(dx) <= 9 || Math.abs(dy) <= 9) {
    const aim = Math.abs(dx) <= 9 ? (dy > 0 ? 2 : 0) : (dx > 0 ? 3 : 1);
    if (!steelBetween(s.grid, self, target)) {
      return { dir: self.dir === aim ? -1 : aim, fire: fireEdge && safeFire(s, aim) };
    }
  }
  // Align the cheaper axis first; when blocked, try the other axis and shoot brick.
  let dirs;
  if (Math.abs(dx) < Math.abs(dy)) dirs = [dx > 0 ? 3 : 1, dy > 0 ? 2 : 0];
  else dirs = [dy > 0 ? 2 : 0, dx > 0 ? 3 : 1];
  let dir = dirs[0];
  if (s.legalDirections && !s.legalDirections[names[dir]]) {
    const px = self.x + DX[dir] * 12, py = self.y + DY[dir] * 12;
    const c = Math.floor((px - 16) / 16), r = Math.floor((py - 16) / 16);
    if (r >= 0 && r < 13 && c >= 0 && c < 13 && s.grid[r][c] <= 4) {
      return { dir, fire: fireEdge && safeFire(s, dir) };
    }
    dir = dirs[1];
  }
  return { dir, fire: false };
}
function rolloutReactive(snapshot, mode, horizon) {
  const sim = CTX.sim;
  sim.load(snapshot);
  let s = sim.state();
  const initialLives = s.players.lives, initialKills = killsOf(s);
  let best = -Infinity, first = null, priorFire = lastFire;
  for (let t = 0; t < horizon / 2; t++) {
    const action = reactiveAction(s, mode, !priorFire);
    if (!first) first = action;
    sim.act(action.dir, action.fire, 2);
    priorFire = action.fire;
    s = sim.state();
    const value = potential(s, initialLives, initialKills, action.dir);
    if (!s.eagleAlive || s.players.lives < initialLives || s.phase !== 'play') return { value, first };
    if (value > best) best = value;
  }
  return { value: best, first };
}

function rolloutMacro(snapshot, firstDir, horizon) {
  const sim = CTX.sim;
  sim.load(snapshot);
  let s = sim.state();
  const initialLives = s.players.lives, initialKills = killsOf(s);
  let best = -Infinity, first = null, priorFire = lastFire;
  for (let t = 0; t < horizon / 2; t++) {
    const action = t < (TUNE.macroHold ?? 4)
      ? { dir: firstDir, fire: !priorFire && firstDir >= 0 && safeFire(s, firstDir) && usefulFire(s, firstDir) }
      : reactiveAction(s, 'dodge', !priorFire);
    if (!first) first = action;
    sim.act(action.dir, action.fire, 2);
    priorFire = action.fire;
    s = sim.state();
    const value = potential(s, initialLives, initialKills, action.dir);
    if (!s.eagleAlive || s.players.lives < initialLives || s.phase !== 'play') return { value, first };
    if (value > best) best = value;
  }
  return { value: best, first };
}

function fallback(s) {
  const self = s.self;
  if (!self || !self.alive || self.spawnAnim > 0) return { dir: -1, fire: false };
  const enemies = enemiesOf(s);
  let target = null, bd = Infinity;
  for (const e of enemies) {
    const d = Math.abs(e.x - self.x) + Math.abs(e.y - self.y) - e.y * 0.4;
    if (d < bd) { bd = d; target = e; }
  }
  if (!target) return { dir: self.y > 168 ? 0 : -1, fire: false };
  const dx = target.x - self.x, dy = target.y - self.y;
  let dir;
  if (Math.abs(dx) <= 8) dir = dy > 0 ? 2 : 0;
  else if (Math.abs(dy) <= 8) dir = dx > 0 ? 3 : 1;
  else dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 1) : (dy > 0 ? 2 : 0);
  const fire = !lastFire && safeFire(s, dir);
  return { dir, fire };
}

function stuckEscape(s) {
  const self = s.self;
  if (progressX < 0 || Math.abs(self.x - progressX) > 3 || Math.abs(self.y - progressY) > 3) {
    progressX = self.x; progressY = self.y; progressFrame = s.frame;
  }
  const names = ['up', 'left', 'down', 'right'];
  if (escapeDir >= 0 && s.frame < escapeUntil) {
    return { dir: escapeDir, fire: !lastFire && safeFire(s, escapeDir) };
  }
  if (s.frame - progressFrame < (TUNE.stuckFrames ?? 60)) return null;
  let order;
  if (self.y > 200 && self.x >= 80 && self.x < 120) order = [1, 0, 3, 2];
  else if (self.y > 200 && self.x > 120 && self.x <= 160) order = [3, 0, 1, 2];
  else if (self.x <= 40) order = [3, 0, 2, 1];
  else if (self.x >= 200) order = [1, 0, 2, 3];
  else order = self.x < 120 ? [1, 0, 2, 3] : [3, 0, 2, 1];
  escapeDir = order.find(d => !s.legalDirections || s.legalDirections[names[d]]) ?? order[0];
  escapeUntil = s.frame + (TUNE.escapeFrames ?? 40);
  progressFrame = s.frame;
  return { dir: escapeDir, fire: !lastFire && safeFire(s, escapeDir) };
}

function navigationAction(s) {
  if (!TUNE.navigation || killsOf(s) >= (TUNE.navigationUntilKills ?? 21)) return null;
  if (s.stage === 32 && TUNE.bottomEmergency) {
    const self = s.self;
    const threat = enemiesOf(s).filter(e => e.y >= 200 &&
      ((e.dir === 3 && e.x < 120) || (e.dir === 1 && e.x > 120)))
      .sort((a, b) => Math.abs(a.x - 120) - Math.abs(b.x - 120))[0];
    if (threat && self?.alive && self.y >= 192) {
      const dy = threat.y - self.y;
      if (dy !== 0) return { dir: dy > 0 ? 2 : 0, fire: false };
      const aim = threat.x < self.x ? 1 : 3;
      return { dir: self.dir === aim ? -1 : aim, fire: !lastFire && safeFire(s, aim) };
    }
  }
  const hint = navigationHint(s, null, {
    breakStalemate: TUNE.navigationBreakStalemate ?? true,
    allowPowerup: TUNE.navigationPowerup ?? true,
    preferredGuardX: TUNE.navigationGuardX,
    preferredGuardY: TUNE.navigationGuardY,
  });
  if (!hint) return null;
  let name = hint.suggestedDirection, fire = false;
  if (hint.counterBullet) { name = hint.counterBullet; fire = true; }
  else if (hint.leadShot) { name = hint.leadShot.direction; fire = true; }
  else if (hint.flankShot) { name = hint.flankShot.direction; fire = true; }
  else if (hint.firingLane) { name = hint.firingLane; fire = true; }
  else if (hint.coverShot) { name = hint.coverShot.direction; fire = true; }
  const dir = { up: 0, left: 1, down: 2, right: 3, none: -1 }[name] ?? -1;
  return { dir, fire: fire && !lastFire && safeFire(s, dir) };
}

function bodyBlock(s) {
  if (!TUNE.bodyBlock) return null;
  let bullet = null, best = Infinity;
  for (const b of s.bullets || []) {
    const eta = baseBulletEta(s, b);
    if (eta < 40 && (b.dir === 1 || b.dir === 3) && eta < best) { best = eta; bullet = b; }
  }
  if (!bullet) return null;
  const targetX = bullet.dir === 3 ? 104 : 136;
  const self = s.self;
  if (self.y < 208 && self.x >= 104 && self.x <= 136) {
    const dir = targetX < self.x ? 1 : 3;
    return { dir, fire: false };
  }
  if (self.y < 208) return { dir: 2, fire: false };
  if (Math.abs(self.x - targetX) > 3) return { dir: targetX < self.x ? 1 : 3, fire: false };
  return { dir: -1, fire: false };
}

function bottomGuard(s) {
  if (s.stage !== 32 || !TUNE.bottomGuard) return null;
  const self = s.self, enemies = enemiesOf(s);
  if (!enemies.length) return { dir: -1, fire: false };
  const target = enemies.slice().sort((a, b) =>
    (Math.abs(a.x - 120) + Math.abs(a.y - 216)) - (Math.abs(b.x - 120) + Math.abs(b.y - 216)))[0];
  let desiredX = Math.max(32, Math.min(208, target.x));
  if (target.y >= 200) desiredX = Math.max(32, Math.min(208, target.x + (target.x < 120 ? 32 : -32)));
  const selfSide = self.x < 120 ? -1 : 1;
  const targetSide = desiredX < 112 ? -1 : desiredX > 128 ? 1 : selfSide;
  const crossing = selfSide !== targetSide || (self.x >= 104 && self.x <= 136 && self.y <= 200);
  if (crossing) {
    if (self.y > 201) return { dir: 0, fire: !lastFire && safeFire(s, 0) };
    if (self.x >= 104 && self.x <= 136) {
      const dir = selfSide !== targetSide ? (desiredX > self.x ? 3 : 1) : (self.x < 120 ? 1 : 3);
      return { dir, fire: !lastFire && safeFire(s, dir) };
    }
    if (selfSide !== targetSide && Math.abs(self.x - desiredX) > 8) {
      const dir = desiredX > self.x ? 3 : 1;
      return { dir, fire: !lastFire && safeFire(s, dir) };
    }
    return { dir: 2, fire: !lastFire && safeFire(s, 2) };
  }
  if (self.y < 208) return { dir: 2, fire: !lastFire && safeFire(s, 2) };
  const dx = target.x - self.x, dy = target.y - self.y;
  if (Math.abs(dx) <= 9 || (target.y >= 200 && Math.abs(dx) <= 48)) {
    const aim = Math.abs(dx) <= 9 ? (dy > 0 ? 2 : 0) : (dx > 0 ? 3 : 1);
    return { dir: self.dir === aim ? -1 : aim, fire: !lastFire && safeFire(s, aim) };
  }
  const dir = desiredX > self.x ? 3 : 1;
  return { dir, fire: !lastFire && safeFire(s, dir) };
}

function sideDefense(s) {
  if (!TUNE.sideDefense) return null;
  const threats = enemiesOf(s).filter(e => e.y >= (TUNE.sideDefenseY ?? 192) &&
    ((e.dir === 3 && e.x < 120) || (e.dir === 1 && e.x > 120)));
  const bullets = (s.bullets || []).filter(b => b.owner >= 2 && Math.abs(b.y - 216) < 12 &&
    ((b.dir === 3 && b.x < 120) || (b.dir === 1 && b.x > 120)));
  if (!threats.length && !bullets.length) return null;
  const target = threats.sort((a, b) => Math.abs(a.x - 120) - Math.abs(b.x - 120))[0] ||
    { x: bullets[0].x, y: 216, dir: bullets[0].dir };
  const self = s.self;
  if (self.y < 208) {
    if (self.x > 80 && self.x < 160) return { dir: 1, fire: !lastFire && safeFire(s, 1) };
    return { dir: 2, fire: !lastFire && safeFire(s, 2) };
  }
  const dx = target.x - self.x;
  if (Math.abs(dx) > 32) return { dir: dx > 0 ? 3 : 1, fire: false };
  const aim = dx > 0 ? 3 : 1;
  return { dir: self.dir === aim ? -1 : aim, fire: !lastFire && safeFire(s, aim) };
}

function opening21(s) {
  if (s.stage !== 21 || !TUNE.opening21 || openingPhase >= 3 || killsOf(s) > 0) return null;
  const self = s.self;
  if (openingPhase === 0) {
    if (self.x > 57) return { dir: 1, fire: false };
    openingPhase = 1;
  }
  if (openingPhase === 1) {
    if (self.y > 137) return { dir: 0, fire: !lastFire && safeFire(s, 0) };
    openingPhase = 2;
  }
  if (openingPhase === 2) {
    if (self.x < (TUNE.openingX ?? 119)) return { dir: 3, fire: false };
    openingPhase = 3;
    return { dir: 0, fire: !lastFire && safeFire(s, 0) };
  }
  return null;
}

function opening32(s) {
  if (s.stage !== 32 || !TUNE.opening32 || openingPhase >= 3 || killsOf(s) > 0) return null;
  const self = s.self;
  if (openingPhase === 0) {
    if (self.x > 73) return { dir: 1, fire: false };
    openingPhase = 1;
  }
  if (openingPhase === 1) {
    if (self.y > (TUNE.opening32Y ?? 169)) return { dir: 0, fire: !lastFire && safeFire(s, 0) };
    openingPhase = 2;
  }
  if (openingPhase === 2) {
    if (self.x < (TUNE.opening32X ?? 115)) return { dir: 3, fire: !lastFire && safeFire(s, 3) };
    openingPhase = 3;
    return { dir: 0, fire: !lastFire && safeFire(s, 0) };
  }
  return null;
}

export function debugState(s) {
  return { alert: baseAlert(s), target: defenseTarget(s), openingPhase, portfolioChoice, defenseKey, defenseIndex, next: defenseRoute.slice(defenseIndex, defenseIndex + 3) };
}

// 对外暴露「AI 当前意向目标」，供前端雷达显示。
// 口径（与 decide 内部一致的两条依据）：
//   code 1 = 基地告警（baseAlert）成立 → 意向对象是 defenseTarget() 算出的
//            「最早打到基地的那发敌弹 / 最先贴到基地的那台敌坦」；
//   code 2 = 无基地告警 → 意向对象是离自机最近的敌坦（清图推进时的实际交战对象）。
// 注意：decide 的方向选择是 rollout 打分，不存在单一“锁定目标”变量，
// 这里给的是决策前置判据指向的对象，不是 rollout 内部的隐变量。
export function aiIntent(s) {
  const self = s && s.self && s.self.alive && !(s.self.spawnAnim > 0) ? s.self : null;
  if (!s || s.phase !== 'play' || !self) return { code: 0, why: '非对战帧', tx: -1, ty: -1, have: false };
  const alert = baseAlert(s);
  const dt = defenseTarget(s);
  if (alert && dt) {
    return {
      code: dt.bullet ? 1 : 4, have: true, tx: dt.x, ty: dt.y,
      why: dt.bullet ? '基地告警 · 拦最早到基地的敌弹' : '基地告警 · 拦最先贴到基地的敌坦',
      eta: Number.isFinite(dt.eta) ? Math.round(dt.eta) : null,
    };
  }
  let best = null, bd = Infinity;
  for (const e of enemiesOf(s)) {
    const d = Math.hypot(e.x - self.x, e.y - self.y);
    if (d < bd) { bd = d; best = e; }
  }
  if (best) return { code: 2, have: true, tx: best.x, ty: best.y, why: '清图推进 · 离自机最近的敌坦', dist: Math.round(bd), etype: best.type | 0 };
  return { code: 3, why: '场上暂无敌坦', tx: -1, ty: -1, have: false };
}

function adapt17(s) {
  if (s.stage !== 17 || !TUNE.adaptive17) return;
  const kills = killsOf(s);
  let next = 0;
  if (s.frame >= 1200 && kills < 8) next = 1;
  if (s.frame >= 2400 && kills < 12) next = 2;
  if (TUNE.adaptiveReactive !== false && s.frame >= (TUNE.adaptiveReactiveFrame ?? 3600) && kills < 16) next = 3;
  if (next <= adaptiveProfile) return;
  adaptiveProfile = next;
  if (next === 1) Object.assign(TUNE, { horizon: 80, macroHold: 6, reactive: false });
  if (next === 2) Object.assign(TUNE, { horizon: 120, macroHold: 4, reactive: false });
  if (next === 3) Object.assign(TUNE, { horizon: 80, macroHold: 4, reactive: true });
}

export function decide(s, ctx) {
  if (!WEAK_STAGES.has(s.stage)) return mark(gateA.decide(s, ctx), 'gateA');
  if (TUNE.delegateA) return mark(gateA.decide(s, ctx), 'gateA');
  CTX = ctx || CTX;
  if (!s.self || !s.self.alive || s.self.spawnAnim > 0 || s.phase !== 'play') {
    lastFire = false;
    return { dir: -1, fire: false, tag: 'idle' };
  }
  if (!CTX || !CTX.sim || !CTX.save) return mark(fallback(s), 'fallback');
  adapt17(s);

  const opening = opening21(s) || opening32(s);
  if (opening) {
    lastDir = opening.dir; lastFire = opening.fire;
    return mark(opening, 'opening');
  }

  const nav = navigationAction(s);
  if (nav) {
    lastDir = nav.dir; lastFire = nav.fire;
    return mark(nav, 'nav');
  }

  const block = bodyBlock(s);
  if (block) {
    lastDir = block.dir; lastFire = block.fire;
    return mark(block, 'guardBody');
  }

  const guard = bottomGuard(s);
  if (guard) {
    lastDir = guard.dir; lastFire = guard.fire;
    return mark(guard, 'guardBottom');
  }

  const side = sideDefense(s);
  if (side) {
    lastDir = side.dir; lastFire = side.fire;
    return mark(side, 'guardSide');
  }

  const escape = !TUNE.disableEscape && (ESCAPE_STAGES.has(s.stage) || TUNE.escape) ? stuckEscape(s) : null;
  if (escape) {
    lastDir = escape.dir; lastFire = escape.fire;
    return mark(escape, 'escape');
  }

  const dt = defenseTarget(s);
  if (!dt) defenseKey = '';

  const planEvery = TUNE.planEvery ?? 1;
  if (planEvery > 1 && s.frame % planEvery !== 0) {
    const fire = !lastFire && safeFire(s, lastDir);
    lastFire = fire;
    return { dir: lastDir, fire, tag: 'hold' };
  }

  const snapshot = CTX.save();
  const horizon = baseAlert(s) ? (TUNE.defenseHorizon ?? DEFENSE_HORIZON) : (TUNE.horizon ?? NORMAL_HORIZON);
  let bestDir = lastDir, bestValue = -Infinity, reactiveChoice = null;
  for (const dir of DIRS) {
    const value = rollout(snapshot, dir, horizon) + jitterValue(s, dir, 0);
    if (value > bestValue) { bestValue = value; bestDir = dir; reactiveChoice = null; }
  }
  if (TUNE.reactive) {
    for (const mode of ['hunt', 'base', 'dodge']) {
      const result = rolloutReactive(snapshot, mode, horizon);
      if (result.first && result.value > bestValue) {
        bestValue = result.value; bestDir = result.first.dir; reactiveChoice = result.first;
      }
    }
  }
  if (TUNE.astarHunt) {
    const result = rolloutReactive(snapshot, 'huntAstar', horizon);
    if (result.first && result.value > bestValue) {
      bestValue = result.value; bestDir = result.first.dir; reactiveChoice = result.first;
    }
  }
  if (TUNE.spawnCamp) {
    const result = rolloutReactive(snapshot, 'spawn', horizon);
    if (result.first && result.value > bestValue) {
      bestValue = result.value; bestDir = result.first.dir; reactiveChoice = result.first;
    }
  }
  if (TUNE.macro) {
    for (const dir of DIRS) {
      const result = rolloutMacro(snapshot, dir, horizon);
      const value = result.value + jitterValue(s, dir, 1);
      if (result.first && value > bestValue) {
        bestValue = value; bestDir = result.first.dir; reactiveChoice = result.first;
      }
    }
  }
  const fire = reactiveChoice ? reactiveChoice.fire : (!lastFire && safeFire(s, bestDir));
  lastDir = bestDir;
  lastFire = fire;
  return { dir: bestDir, fire, tag: reactiveChoice ? 'reactive' : 'rollout' };
}

// 给行动对象打上决策来源标签（前端"决策来源"一行用）
function mark(a, tag) {
  if (!a || typeof a !== 'object') return a;
  a.tag = tag;
  return a;
}
