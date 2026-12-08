// Gate A: deterministic short-horizon MPC over the original keyboard action path.
// Every candidate is rolled out in the provided shadow environment; the live env is never touched.
const DX = [0, -1, 0, 1];
const DY = [-1, 0, 1, 0];
const EAGLE = { x: 120, y: 216 };
const DIRS = [-1, 0, 1, 2, 3];
const HORIZON = 40; // physics frames; actions are held for two frames

let CTX = null;
let lastDir = -1;
let lastFire = false;
let calls = 0;

export function init(seed, ctx) {
  CTX = ctx;
  lastDir = -1;
  lastFire = false;
  calls = 0;
}

function enemiesOf(s) {
  return (s.enemies || []).filter(e => e && e.alive && e.spawnAnim === 0);
}
function killsOf(s) {
  return s.killCounts ? s.killCounts.reduce((a, b) => a + b, 0) : 0;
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

// A terminal potential: actual kills/lives dominate; geometry only breaks no-kill ties.
function potential(s, initialLives, initialKills, dir) {
  if (!s.eagleAlive) return -1e9 + s.frame;
  if (s.phase === 'clear' || s.phase === 'victory') return 1e9 - s.frame;
  const self = s.self;
  const livesLost = initialLives - s.players.lives;
  let v = (killsOf(s) - initialKills) * 120000 - livesLost * 500000;
  if (!self || !self.alive) return v - 200000;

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
      if (de < 150) basePressure += 150 - de;
    }
    v -= bestCombat * 7 + basePressure * 13;
    v -= Math.max(0, nearestBase - 220) * 0.5;
  } else if (s.enemiesLeft > 0) {
    // Between waves, take a central interception position without wandering far from base.
    v -= (Math.abs(self.x - 120) + Math.abs(self.y - 168)) * 1.5;
  }

  // Prefer an immediate firing lane and safe proximity over an unaligned approach.
  let aligned = false;
  for (const e of enemies) {
    if ((Math.abs(e.x - self.x) <= 8 || Math.abs(e.y - self.y) <= 8)) {
      const d = Math.hypot(e.x - self.x, e.y - self.y);
      if (steelBetween(s.grid, self, e)) {
        v -= 4000; // an unbreakable steel lane is not a firing opportunity
      } else {
        aligned = true;
        v += Math.max(0, 180 - d) * 5;
      }
    }
  }
  if (!aligned) v -= 80;

  // Look slightly beyond the rollout: an incoming bullet at the horizon is still dangerous.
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
  if (dir === lastDir) v += 1; // deterministic hysteresis, deliberately tiny
  return v;
}

function safeFire(s, dir) {
  if (!s.self || !s.self.alive || s.self.spawnAnim > 0 || dir < 0) return false;
  return !shotCrossesEagle(s.self, dir);
}

function rollout(snapshot, dir) {
  const sim = CTX.sim;
  sim.load(snapshot);
  let s = sim.state();
  const initialLives = s.players.lives, initialKills = killsOf(s);
  let best = -Infinity;
  for (let t = 0; t < HORIZON / 2; t++) {
    // Releasing on alternate decisions guarantees a fresh fire edge.
    const fire = (t & 1) === 1 && safeFire(s, dir);
    sim.act(dir, fire, 2);
    s = sim.state();
    const value = potential(s, initialLives, initialKills, dir);
    if (value > best) best = value;
    if (!s.eagleAlive || s.phase !== 'play' || s.players.lives < 0) break;
  }
  // Use the best reachable state, not just the endpoint: turning toward a shot counts.
  return best;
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
  const fire = !lastFire && !shotCrossesEagle(self, dir);
  return { dir, fire };
}

export function decide(s, ctx) {
  CTX = ctx || CTX;
  calls++;
  if (!s.self || !s.self.alive || s.self.spawnAnim > 0 || s.phase !== 'play') {
    lastFire = false;
    return { dir: -1, fire: false };
  }
  if (!CTX || !CTX.sim || !CTX.save) return fallback(s);

  const snapshot = CTX.save();
  let bestDir = lastDir, bestValue = -Infinity;
  for (const dir of DIRS) {
    const value = rollout(snapshot, dir);
    if (value > bestValue) { bestValue = value; bestDir = dir; }
  }

  // The first action already belongs to the winning trajectory. Fire on alternating
  // real decisions; safeFire is checked against the actual, not predicted, state.
  const fire = !lastFire && safeFire(s, bestDir);
  lastDir = bestDir;
  lastFire = fire;
  return { dir: bestDir, fire };
}
