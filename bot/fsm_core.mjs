// BattleCityBot — shared helpers (pixel-accurate geometry + A*).
export const FX = 16, FY = 16, META = 16, GW = 13, GH = 13;
export const DX = [0, -1, 0, 1], DY = [-1, 0, 1, 0];
export const FIELD_W = GW * META, FIELD_H = GH * META;
export const cx = c => FX + c * META + 8;
export const cy = r => FY + r * META + 8;
export const colOf = x => Math.floor((x - 8 - FX) / META);
export const rowOf = y => Math.floor((y - 8 - FY) / META);
export const inb = (r, c) => r >= 0 && r < GH && c >= 0 && c < GW;
export const isEmptyish = t => t >= 13 || t === 12 || t === 11;
export const isBrick = t => t >= 0 && t <= 4;
export const isSteel = t => t >= 5 && t <= 9;
export const EAGLE = { x: 120, y: 216, x0: 112, y0: 208, x1: 128, y1: 224 };

export function tileAt(grid, x, y) {
  const c = colOf(x), r = rowOf(y);
  return inb(r, c) ? grid[r][c] : 9;
}
// tile directly ahead of entity in dir d (probe ~10px forward)
export function aheadTile(grid, e, d) {
  return tileAt(grid, e.x + DX[d] * 10, e.y + DY[d] * 10);
}
// distance a bullet travels from (x,y) in dir before hitting brick/steel or leaving field
export function bulletRange(grid, x, y, dir) {
  let d = 0;
  for (let i = 0; i < 130; i++) {
    x += DX[dir] * 2; y += DY[dir] * 2; d += 2;
    if (x < FX || x > FX + FIELD_W || y < FY || y > FY + FIELD_H) return d;
    const t = tileAt(grid, x, y);
    if (isBrick(t) || isSteel(t)) return d;
  }
  return d;
}
// cardinal dir from a to b if lane-aligned within tol, else -1
export function laneDir(a, b, tol = 8) {
  if (Math.abs(a.y - b.y) <= tol) return b.x > a.x ? 3 : (b.x < a.x ? 1 : -1);
  if (Math.abs(a.x - b.x) <= tol) return b.y > a.y ? 2 : (b.y < a.y ? 0 : -1);
  return -1;
}
// clear bullet lane between two lane-aligned points?
export function laneClear(grid, a, b) {
  const d = laneDir(a, b);
  if (d === -1) return false;
  const need = Math.hypot(a.x - b.x, a.y - b.y);
  return bulletRange(grid, a.x, a.y, d) >= need - 6;
}
// would a shot from self in dir hit the eagle before terrain?
export function shotCrossesEagle(grid, self, dir) {
  // is eagle ahead on this lane?
  const e = EAGLE;
  let aligned = false, need = 0;
  if (dir === 0 || dir === 2) {
    if (self.x >= e.x0 - 2 && self.x <= e.x1 + 2) {
      const ahead = dir === 2 ? e.y0 - self.y : self.y - e.y1;
      if (ahead > -8) { aligned = true; need = Math.max(0, ahead); }
    }
  } else {
    if (self.y >= e.y0 - 2 && self.y <= e.y1 + 2) {
      const ahead = dir === 3 ? e.x0 - self.x : self.x - e.x1;
      if (ahead > -8) { aligned = true; need = Math.max(0, ahead); }
    }
  }
  if (!aligned) return false;
  return bulletRange(grid, self.x, self.y, dir) >= need - 2;
}
// enemy bullet incoming toward point p within dist on a clear lane
export function bulletThreat(bullets, grid, p, dist_) {
  for (const b of bullets) {
    if (b.owner < 2) continue;
    const d = b.dir;
    if (d === 0 || d === 2) {
      if (Math.abs(b.x - p.x) > 10) continue;
      const ahead = d === 2 ? p.y - b.y : b.y - p.y;
      if (ahead <= 0 || ahead > dist_) continue;
      if (bulletRange(grid, b.x, b.y, d) >= ahead - 4) return { b, axis: 'v' };
    } else {
      if (Math.abs(b.y - p.y) > 10) continue;
      const ahead = d === 3 ? p.x - b.x : b.x - p.x;
      if (ahead <= 0 || ahead > dist_) continue;
      if (bulletRange(grid, b.x, b.y, d) >= ahead - 4) return { b, axis: 'h' };
    }
  }
  return null;
}
// can enemy e shoot the eagle right now (aligned + clear lane)?
export function enemyThreatensEagle(grid, e) {
  const d = laneDir(e, EAGLE, 12);
  if (d === -1) return false;
  return laneClear(grid, e, EAGLE);
}
// an enemy aligned & facing toward point p on a clear lane within dist (preemptive threat)
export function enemyAimThreat(grid, enemies, p, dist_) {
  for (const e of enemies) {
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (d > dist_ || d < 4) continue;
    if (e.dir === 0 || e.dir === 2) {
      if (Math.abs(e.x - p.x) > 9) continue;
      const ahead = e.dir === 2 ? p.y - e.y : e.y - p.y;
      if (ahead > 0 && bulletRange(grid, e.x, e.y, e.dir) >= ahead - 4) return { e, axis: 'v' };
    } else {
      if (Math.abs(e.y - p.y) > 9) continue;
      const ahead = e.dir === 3 ? p.x - e.x : e.x - p.x;
      if (ahead > 0 && bulletRange(grid, e.x, e.y, e.dir) >= ahead - 4) return { e, axis: 'h' };
    }
  }
  return null;
}

const COST = { brick: 7, armorSteel: 9 };
function tileCost(t, armor) {
  if (isEmptyish(t)) return 1;
  if (isBrick(t)) return COST.brick;
  if (isSteel(t)) return armor ? COST.armorSteel : Infinity;
  return Infinity;
}
export function astar(grid, sr, sc, tr, tc, armor) {
  if (!inb(sr, sc) || !inb(tr, tc)) return null;
  if (sr === tr && sc === tc) return [];
  const key = (r, c) => r * GW + c;
  const open = [{ r: sr, c: sc, g: 0, f: 0 }];
  const g = new Map([[key(sr, sc), 0]]);
  const came = new Map(), closed = new Set();
  const h = (r, c) => Math.abs(r - tr) + Math.abs(c - tc);
  while (open.length) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift(); const ck = key(cur.r, cur.c);
    if (closed.has(ck)) continue; closed.add(ck);
    if (cur.r === tr && cur.c === tc) {
      const path = []; let k = ck;
      while (came.has(k)) { path.push({ r: Math.floor(k / GW), c: k % GW }); k = came.get(k); }
      return path.reverse();
    }
    for (let d = 0; d < 4; d++) {
      const nr = cur.r + DY[d], nc = cur.c + DX[d];
      if (!inb(nr, nc)) continue;
      const nk = key(nr, nc); if (closed.has(nk)) continue;
      const cost = tileCost(grid[nr][nc], armor); if (!isFinite(cost)) continue;
      const ng = cur.g + cost;
      if (ng < (g.get(nk) ?? Infinity)) { g.set(nk, ng); came.set(nk, ck); open.push({ r: nr, c: nc, g: ng, f: ng + h(nr, nc) }); }
    }
  }
  return null;
}