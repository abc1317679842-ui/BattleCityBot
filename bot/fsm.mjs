// BattleCityBot — reactive FSM bot v3 (Gate A). Pixel geometry + committed waypoints.
// decide(state) → {dir, fire}. Module state reset via init(seed).
import { astar, laneClear, laneDir, shotCrossesEagle, bulletThreat, enemyThreatensEagle,
         enemyAimThreat, isEmptyish, isBrick, aheadTile, colOf, rowOf, cx, cy, inb, DX, DY, GW, GH, EAGLE } from './fsm_core.mjs';

export const P = {
  dodgeDist: 76, dodgeHold: 14,
  baseThreatDist: 170, huntRange: 280, fireAlign: 8,
  powerupDetour: 34, reachTol: 3,
};
const DIRNAME = ['up', 'left', 'down', 'right'];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

let path = [], pathIdx = 0, pathKey = '', dodgeUntil = -1, dodgeDir = -1, frame = 0;
export function init() { path = []; pathIdx = 0; pathKey = ''; dodgeUntil = -1; dodgeDir = -1; frame = 0; }

function legalDir(legal, d) { return !legal || legal[DIRNAME[d]]; }

// desired direction toward a pixel waypoint (ignores legality; caller handles blocked→shoot)
function desiredDir(self, wp) {
  const dx = wp.x - self.x, dy = wp.y - self.y;
  if (Math.abs(dx) <= P.reachTol && Math.abs(dy) <= P.reachTol) return -2; // reached
  const vdir = dy > 0 ? 2 : 0, hdir = dx > 0 ? 3 : 1;
  const order = Math.abs(dy) >= Math.abs(dx) ? [vdir, hdir] : [hdir, vdir];
  const closes = d => {
    const nx = self.x + DX[d] * 4, ny = self.y + DY[d] * 4;
    return Math.hypot(nx - wp.x, ny - wp.y) < Math.hypot(self.x - wp.x, self.y - wp.y) - 0.1;
  };
  if (self.dir >= 0 && closes(self.dir)) return self.dir; // commit current dir
  for (const d of order) if (closes(d)) return d;
  for (let d = 0; d < 4; d++) if (closes(d)) return d;
  return -1;
}

// move toward waypoint (pure movement; blocked → replan). Wall-shooting disabled:
// standing still to fire brick proved fatal (v3.3/v4 dropped to ~20% vs v3.1 30%).
function stepToward(s, self, legal, grid, wp) {
  const m = desiredDir(self, wp);
  if (m === -2) return { dir: -1, fire: false, reached: true };
  if (m >= 0 && legalDir(legal, m)) return { dir: m, fire: false };
  return { dir: -1, fire: false, blocked: true };
}

function buildPath(grid, self, goalR, goalC, armor) {
  const sr = rowOf(self.y), sc = colOf(self.x);
  const tiles = astar(grid, sr, sc, goalR, goalC, armor);
  if (!tiles) return null;
  return tiles.map(t => ({ x: cx(t.c), y: cy(t.r) }));
}

// best firing tile aligned with target (reachable, LOS); returns {r,c} or null
function firingTile(grid, self, target, armor) {
  const tr = rowOf(target.y), tc = colOf(target.x), sr = rowOf(self.y), sc = colOf(self.x);
  let best = null, bl = Infinity;
  const cand = [];
  for (let c = 0; c < GW; c++) cand.push({ r: tr, c });
  for (let r = 0; r < GH; r++) cand.push({ r, c: tc });
  for (const t of cand) {
    if ((t.r === tr && t.c === tc) || !inb(t.r, t.c) || !isEmptyish(grid[t.r][t.c])) continue;
    if (!laneClear(grid, { x: cx(t.c), y: cy(t.r) }, target)) continue;
    const p = astar(grid, sr, sc, t.r, t.c, armor);
    if (p && p.length < bl) { bl = p.length; best = t; }
  }
  return best;
}

export function decide(s) {
  frame = s.frame;
  const self = s.self;
  if (!self || !self.alive || self.spawnAnim > 0) return { dir: -1, fire: false };
  const grid = s.grid, legal = s.legalDirections, armor = self.starLevel >= 0x60;
  const enemies = (s.enemies || []).filter(e => e && e.alive && e.spawnAnim === 0);
  const bullets = s.bullets || [];

  // 1) committed dodge
  if (frame < dodgeUntil && dodgeDir >= 0) {
    if (legalDir(legal, dodgeDir)) return { dir: dodgeDir, fire: false };
    dodgeUntil = -1;
  }
  const threat = bulletThreat(bullets, grid, self, P.dodgeDist);
  if (threat && self.shieldTimer <= 0) {
    const opts = threat.axis === 'v' ? [1, 3] : [0, 2];
    let dd = -1;
    for (const d of opts) if (legalDir(legal, d)) { dd = d; break; }
    // perpendicular blocked → flee along bullet travel direction (away from source), never into it
    if (dd === -1 && legalDir(legal, threat.b.dir)) dd = threat.b.dir;
    if (dd !== -1) { dodgeDir = dd; dodgeUntil = frame + P.dodgeHold; pathKey = ''; return { dir: dd, fire: false }; }
  }

  // 2) target: base-proximity guard priority (LOS or just close), else nearest weighted
  let guard = null, gd = Infinity;
  for (const e of enemies) {
    const de = dist(e, EAGLE);
    if (de < 100 || enemyThreatensEagle(grid, e)) {
      if (de < P.baseThreatDist && de < gd) { guard = e; gd = de; }
    }
  }
  let target = guard;
  if (!target) {
    let best = null, bs = Infinity;
    for (const e of enemies) {
      const d = dist(self, e); if (d > P.huntRange) continue;
      const de = dist(e, EAGLE);
      const score = d + de * 0.8 + (e.type === 3 ? 25 : 0);
      if (score < bs) { bs = score; best = e; }
    }
    target = best;
  }

  // 3) fire if aligned & base-safe
  if (target && s.canFire) {
    const ad = laneDir(self, target, P.fireAlign);
    if (ad !== -1 && laneClear(grid, self, target) && !shotCrossesEagle(grid, self, ad)) {
      return self.dir === ad ? { dir: -1, fire: true } : { dir: ad, fire: true };
    }
  }

  // 4) power-up opportunism
  if (!guard && s.powerUp && !threat) {
    const pu = s.powerUp, dPu = dist(self, pu), dT = target ? dist(self, target) : Infinity;
    if (dPu < dT + P.powerupDetour && dPu < 150) {
      const r = stepToward(s, self, legal, grid, pu);
      return { dir: r.dir, fire: r.fire };
    }
  }

  // 5) navigate to firing tile (committed path)
  let goalR, goalC, key;
  if (target) {
    const ft = firingTile(grid, self, target, armor);
    if (ft) { goalR = ft.r; goalC = ft.c; key = `T${target.x >> 4}_${target.y >> 4}_F${ft.r}_${ft.c}`; }
    else { goalR = rowOf(target.y); goalC = colOf(target.x); key = `T${target.x >> 4}_${target.y >> 4}_D`; }
  } else { goalR = 10; goalC = 6; key = 'HOLD'; }

  if (key !== pathKey || pathIdx >= path.length) {
    const np = buildPath(grid, self, goalR, goalC, armor);
    if (np && np.length) { path = np; pathIdx = 0; pathKey = key; }
    else if (target) { path = [{ x: target.x, y: target.y }]; pathIdx = 0; pathKey = key; }
    else { path = []; pathKey = key; }
  }
  if (pathIdx < path.length) {
    let wp = path[pathIdx];
    let r = stepToward(s, self, legal, grid, wp);
    if (r.reached) {
      pathIdx++;
      if (pathIdx < path.length) { wp = path[pathIdx]; r = stepToward(s, self, legal, grid, wp); }
      else r = { dir: -1, fire: false };
    }
    if (r.blocked) pathKey = ''; // replan next decision
    return { dir: r.dir, fire: r.fire };
  }
  return { dir: -1, fire: false };
}