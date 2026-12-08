// Tactical route hint for the 13x13 Battle City map. Coordinates are NES pixels.
const directions = [
  { name: 'up', dx: 0, dy: -1 },
  { name: 'left', dx: -1, dy: 0 },
  { name: 'down', dx: 0, dy: 1 },
  { name: 'right', dx: 1, dy: 0 },
];
const steelMasks = [0b1010, 0b1100, 0b0101, 0b0011];

function blockedAt(state, x, y) {
  const col = Math.floor((x - 16) / 16);
  const row = Math.floor((y - 16) / 16);
  if (col < 0 || col >= 13 || row < 0 || row >= 13) return true;
  const tile = state.grid?.[row]?.[col];
  if (tile === undefined) return true;
  if (tile === 11 || tile === 12 || tile === 13) return false;
  const qx = Math.floor(((x - 16) % 16) / 8);
  const qy = Math.floor(((y - 16) % 16) / 8);
  const bit = 1 << (qy * 2 + qx);
  if (tile >= 0 && tile <= 4) return !!((state.brickBits?.[row]?.[col] ?? 15) & bit);
  if (tile >= 5 && tile <= 8) return !!(steelMasks[tile - 5] & bit);
  return true; // Steel or water.
}

export function tankCanOccupy(state, x, y) {
  if (x < 24 || x > 216 || y < 24 || y > 216) return false;
  if (state.eagleAlive && x > 104 && x < 136 && y > 200 && y < 232) return false;
  return !blockedAt(state, x - 8, y - 8) && !blockedAt(state, x + 7, y - 8) &&
    !blockedAt(state, x - 8, y + 7) && !blockedAt(state, x + 7, y + 7);
}

function alignedDirection(x, y, target) {
  const dx = target.x - x;
  const dy = target.y - y;
  if (Math.abs(dx) <= 8 && Math.abs(dy) >= 12) return dy < 0 ? 'up' : 'down';
  if (Math.abs(dy) <= 8 && Math.abs(dx) >= 12) return dx < 0 ? 'left' : 'right';
  return null;
}

function shotOriginAfterTurn(self, direction) {
  const nextDir = directions.findIndex(item => item.name === direction);
  // The game snaps both coordinates to the 8 px grid on a perpendicular
  // turn. Side shots must be checked from that actual barrel position.
  if (nextDir >= 0 && self.dir != null && nextDir !== self.dir &&
      nextDir !== (self.dir ^ 2)) {
    return { ...self, x: (self.x + 4) & ~7, y: (self.y + 4) & ~7 };
  }
  return self;
}

function clearShot(state, x, y, target) {
  const direction = alignedDirection(x, y, target);
  if (!direction) return null;
  const trace = traceShot(state, { x, y, starLevel: state.self?.starLevel || 0 }, direction, target);
  return trace.outcome === 'enemy' ? direction : null;
}

function bulletSurfaceAt(state, x, y) {
  const col = Math.floor((x - 16) / 16);
  const row = Math.floor((y - 16) / 16);
  if (col < 0 || col >= 13 || row < 0 || row >= 13) return 'edge';
  const tile = state.grid?.[row]?.[col];
  if (tile === undefined) return 'edge';
  const qx = Math.floor(((x - 16) % 16) / 8);
  const qy = Math.floor(((y - 16) % 16) / 8);
  const bit = 1 << (qy * 2 + qx);
  if (tile >= 0 && tile <= 4)
    return ((state.brickBits?.[row]?.[col] ?? 15) & bit) ? 'brick' : 'open';
  if (tile >= 5 && tile <= 8) return (steelMasks[tile - 5] & bit) ? 'steel' : 'open';
  if (tile === 9) return 'steel';
  // Water, forest, ice and empty tiles all let bullets pass in this port.
  return 'open';
}

export function traceShot(state, origin, direction, target = null, offset = 8, ignoreBricks = false) {
  const dir = directions.find(d => d.name === direction);
  if (!dir) return { outcome: 'invalid', distance: 0 };
  const armor = (origin.starLevel || 0) >= 0x60;
  const speed = (origin.starLevel || 0) >= 0x20 ? 4 : 2;
  const perpX = dir.dy ? 1 : 0;
  const perpY = dir.dx ? 1 : 0;
  for (let distance = offset + 2; distance <= 240; distance += 2) {
    const x = origin.x + dir.dx * distance;
    const y = origin.y + dir.dy * distance;
    const surface = bulletSurfaceAt(state, x, y);
    if (surface === 'edge') return { outcome: 'open', distance, travelFrames: distance / speed };
    if (state.eagleAlive && Math.abs(x - 120) < 12 && Math.abs(y - 216) < 8)
      return { outcome: 'base', distance, travelFrames: distance / speed };
    const adjacent = bulletSurfaceAt(state, x - perpX, y - perpY);
    if (surface === 'steel' || adjacent === 'steel')
      return { outcome: armor ? 'steel_breakable' : 'steel_blocked', distance, travelFrames: distance / speed };
    if (surface === 'brick' || adjacent === 'brick') {
      if (!ignoreBricks) return { outcome: 'brick_clearable', distance, travelFrames: distance / speed };
      continue;
    }
    if (target && Math.abs(x - target.x) < 10 && Math.abs(y - target.y) < 10)
      return { outcome: 'enemy', distance, travelFrames: distance / speed };
  }
  return { outcome: 'open', distance: 240, travelFrames: 240 / speed };
}

export function navigationHint(state, plan = null, options = {}) {
  const self = state?.self;
  if (!self?.alive || !state.grid || !state.brickBits) return null;
  const enemies = (state.enemies || []).filter(e => e?.alive);
  // A tank in the lower half can destroy the base before the next model call.
  // Treat this as an interrupt, not as a suggestion to the strategic planner.
  // The center corridor has a straight firing line to the eagle. A center
  // enemy is urgent even while still in the upper half of the field.
  const baseThreats = enemies.filter(e => {
    const heading = ['up', 'left', 'down', 'right'][e.dir];
    const directBaseShot = heading && traceShot(state, e, heading).outcome === 'base';
    const centerApproach = traceShot(state, e, 'down').outcome !== 'steel_blocked';
    // Give the strategic planner room while enemies are still near spawn.
    // A center shooter becomes a local interrupt once it enters mid-map.
    return (directBaseShot && e.y >= 96) ||
      (Math.abs(e.x - 120) <= 32 ? e.y >= 96 && centerApproach : e.y >= 152);
  });
  const advancingEnemy = enemies.reduce((best, enemy) => !best || enemy.y > best.y ? enemy : best, null);
  const guardLanes = [24, 120, 216];
  const automaticGuardX = advancingEnemy
    ? guardLanes.reduce((best, x) => Math.abs(x - advancingEnemy.x) < Math.abs(best - advancingEnemy.x) ? x : best)
    : 88;
  let guardX = ({ left: 24, center: 120, right: 216 })[plan?.lane] ?? automaticGuardX;
  const permanentBlock = x => traceShot(state, { x, y: 184, starLevel: self.starLevel || 0 },
    'up', null, 8, true);
  const chosenBlock = permanentBlock(guardX);
  const centerBlock = permanentBlock(120);
  const centerBarrier = centerBlock.outcome === 'steel_blocked' && centerBlock.distance < 80;
  const centerPressure = centerBarrier && enemies.some(e =>
    Math.abs(e.x - 120) <= 32 && e.y >= 56);
  if (chosenBlock.outcome === 'steel_blocked' && chosenBlock.distance < 80) {
    const alternatives = [88, 104, 136, 152, 168].filter(x => tankCanOccupy(state, x, 184))
      .map(x => ({ x, block: permanentBlock(x) }))
      .filter(item => item.block.outcome !== 'steel_blocked' || item.block.distance >= 80)
      .sort((a, b) => (Math.abs(a.x - self.x) + Math.abs(a.x - 120) * 0.4 +
        ([104, 136].includes(a.x) ? 24 : 0)) -
        (Math.abs(b.x - self.x) + Math.abs(b.x - 120) * 0.4 +
        ([104, 136].includes(b.x) ? 24 : 0)));
    if (alternatives[0]) guardX = alternatives[0].x;
  }
  const topUrgent = baseThreats.reduce((best, e) => {
    const score = e.y * 2 + (Math.abs(e.x - 120) <= 32 ? 60 : 0) -
      Math.abs(e.x - 120) * 0.45 - Math.abs(e.x - self.x) * 0.1;
    return !best || score > best.score ? { x: e.x, y: e.y, kind: 'enemy', score } : best;
  }, null);
  const baseBullet = (state.bullets || []).filter(b => b.owner >= 2).map(b => {
    const direction = ['up', 'left', 'down', 'right'][b.dir];
    const path = traceShot(state, { x: b.x, y: b.y, starLevel: b.powered ? 0x20 : 0 }, direction, null, 0);
    return path.outcome === 'base' && path.travelFrames <= 55
      ? { x: b.x, y: b.y, dir: b.dir, travelFrames: Math.ceil(path.travelFrames) } : null;
  }).filter(Boolean).sort((a, b) => a.travelFrames - b.travelFrames)[0] || null;
  // Stage side corridors contain brick. Occupy the inner firing lane while
  // a descending flank tank is still high enough to intercept.
  const flankApproach = enemies.filter(e => e.y >= 96 && e.y < 192 && (
    (e.x < 80 || e.x > 160) && (e.dir === 2 || e.y >= 144) ||
    e.x < 112 && e.dir === 3 || e.x > 128 && e.dir === 1))
    .sort((a, b) => {
      const held = e => options.preferredGuardX != null &&
        (options.preferredGuardX <= 104 && e.x < 120 ||
          options.preferredGuardX >= 136 && e.x > 120) ? 24 : 0;
      return (b.y + held(b)) - (a.y + held(a));
    })[0] || null;
  const centerShooter = baseThreats.some(e => Math.abs(e.x - 120) <= 16 &&
    e.y >= 96 && ['up', 'left', 'down', 'right'][e.dir] &&
    traceShot(state, e, ['up', 'left', 'down', 'right'][e.dir]).outcome === 'base');
  const flankPostX = flankApproach &&
    (flankApproach.dir === 3 && flankApproach.x >= 80 ||
      flankApproach.dir === 1 && flankApproach.x <= 160
      ? [120, 104, 136] : flankApproach.x < 120 ? [88, 104, 72] : [152, 136, 168])
      .find(x => tankCanOccupy(state, x, 184));
  let flankPrep = !baseBullet && !centerShooter && flankApproach && flankPostX != null
    ? { enemy: flankApproach, x: flankPostX, y: 184 } : null;
  // Choose a coarse firing post near the attacker. Chasing its exact pixel
  // position caused constant reversals; the three old fixed posts were too
  // far away to stop side attackers before they reached the eagle.
  const committedLane = options.preferredGuardX ??
    ({ left: 24, center: 120, right: 216 })[options.preferredGuardLane];
  // The center spawn column is the shortest straight shot at the eagle.
  // Staying on that line beats chasing a side tank while a center tank is
  // already descending; the previous sortie left an unobstructed center shot.
  const centerThreat = baseThreats.filter(e => Math.abs(e.x - 120) <= 16)
    .sort((a, b) => b.y - a.y)[0];
  const heldThreat = baseThreats
    .filter(e => Math.abs(e.x - committedLane) <= 24 &&
      e.y >= (topUrgent?.y ?? 0) - 40 &&
      (topUrgent?.y < 176 || e.y >= 168))
    .sort((a, b) => b.y - a.y)[0];
  // A side tank already lined up with the eagle can fire across the last row
  // before a distant center tank arrives. It must outrank the center guard.
  const directShooter = baseThreats.filter(e => {
    const heading = ['up', 'left', 'down', 'right'][e.dir];
    return heading && traceShot(state, e, heading).outcome === 'base';
  }).sort((a, b) => b.y - a.y)[0];
  const lowerFlank = baseThreats.filter(e => e.y >= 176 && Math.abs(e.x - 120) > 16)
    .sort((a, b) => b.y - a.y)[0];
  // Once a side tank reaches the eagle row, its horizontal shot can hit the
  // base in a few frames. Do not keep preparing for a higher flank tank.
  if (enemies.some(e => e.y >= 192) || directShooter?.y >= 184) flankPrep = null;
  const urgentEnemy = directShooter?.y >= 184 ? directShooter :
    centerThreat?.y >= 160 ? centerThreat : lowerFlank ||
    (centerThreat && (topUrgent?.y ?? 0) < 176 ? centerThreat : heldThreat || topUrgent);
  const urgentPostX = urgentEnemy && (Math.abs(urgentEnemy.x - 120) <= 16 ? 120 : [0, -16, 16, -32, 32]
    .map(delta => Math.max(24, Math.min(216, Math.round(urgentEnemy.x / 16) * 16 + delta)))
    .find(x => tankCanOccupy(state, x, 184)));
  const urgentLane = urgentPostX ?? (urgentEnemy && guardLanes.reduce((best, x) =>
    Math.abs(x - urgentEnemy.x) < Math.abs(best - urgentEnemy.x) ? x : best));
  const sideInterceptX = urgentEnemy?.y >= 152 && urgentEnemy.x < 104
    ? (urgentEnemy.x < 72 ? 88 : 104)
    : urgentEnemy?.y >= 152 && urgentEnemy.x > 136
      ? (urgentEnemy.x > 168 ? 152 : 136) : null;
  const sideIntercept = sideInterceptX && urgentEnemy.y >= 152 &&
    tankCanOccupy(state, sideInterceptX, 216);
  const bulletInterceptX = baseBullet?.dir === 3 ? 104 :
    baseBullet?.dir === 1 ? 136 : null;
  const bulletIntercept = bulletInterceptX && tankCanOccupy(state, bulletInterceptX, 216);
  const safetyTarget = baseBullet ? {
    x: bulletIntercept ? bulletInterceptX : 120,
    y: bulletIntercept ? 216 : 184, kind: 'guard',
  } : flankPrep ? { x: flankPrep.x, y: flankPrep.y, kind: 'guard' } : urgentEnemy ? {
    x: sideIntercept ? sideInterceptX : guardLanes.includes(committedLane) && urgentEnemy.y < 152 &&
      Math.abs(committedLane - urgentEnemy.x) <= 24 ? committedLane : urgentLane,
    y: sideIntercept ? 216 : urgentEnemy.y >= 192 && Math.abs(urgentLane - 120) > 24 &&
      tankCanOccupy(state, urgentLane, 216) ? 216 : 184, kind: 'guard',
  } : null;
  // Entity collision is disabled in the original game. At point-blank range
  // our bullet spawns 8px ahead of the muzzle and can pass the overlapping
  // enemy. Step into a real firing post instead of repeatedly shooting there.
  const overlapping = enemies.filter(e => Math.abs(e.x - self.x) < 20 && Math.abs(e.y - self.y) < 20);
  const hardBaseThreat = baseBullet || !!lowerFlank || !!flankPrep || enemies.some(e => {
    const heading = ['up', 'left', 'down', 'right'][e.dir];
    return e.y >= 176 && heading && traceShot(state, e, heading).outcome === 'base';
  });
  const breakoutEnemies = !hardBaseThreat && (overlapping.length ? overlapping :
    options.breakStalemate && !plan?.post ? enemies : []);
  let breakout = null;
  if (breakoutEnemies.length) {
    const posts = [];
    for (const e of breakoutEnemies) {
      for (const [dx, dy, shot] of [[0, 32, 'up'], [-32, 0, 'right'], [32, 0, 'left'], [0, -32, 'down'],
        [0, 48, 'up'], [-48, 0, 'right'], [48, 0, 'left']]) {
        const x = Math.round((e.x + dx) / 8) * 8;
        const y = Math.round((e.y + dy) / 8) * 8;
        // A no-progress sortie must stay near the defense line. The old
        // search picked posts around y=80 and chased enemies upfield.
        if (y < 152 || y > 184 || Math.abs(x - 120) > (centerPressure ? 32 : 56) ||
            Math.abs(x - self.x) + Math.abs(y - self.y) > 96 ||
            !tankCanOccupy(state, x, y)) continue;
        const path = traceShot(state, { x, y, starLevel: self.starLevel || 0 }, shot, e);
        if (path.outcome !== 'enemy' && path.outcome !== 'brick_clearable') continue;
        const distance = Math.abs(x - self.x) + Math.abs(y - self.y);
        posts.push({ x, y, kind: 'guard', score: distance + Math.max(0, 152 - y) * 0.7 -
          e.y * 0.2 +
          Math.abs(x - 120) * 0.15 + (path.outcome === 'enemy' ? 0 : 35) -
          (Math.abs(x - options.preferredGuardX) <= 8 &&
            Math.abs(y - options.preferredGuardY) <= 8 ? 24 : 0) });
      }
    }
    posts.sort((a, b) => a.score - b.score);
    const heldPost = options.preferredGuardX != null && options.preferredGuardY != null &&
      options.preferredGuardY >= 136 && tankCanOccupy(state, options.preferredGuardX, options.preferredGuardY) &&
      breakoutEnemies.some(e => {
        const direction = alignedDirection(options.preferredGuardX, options.preferredGuardY, e);
        if (!direction) return false;
        return ['enemy', 'brick_clearable'].includes(traceShot(state,
          { x: options.preferredGuardX, y: options.preferredGuardY, starLevel: self.starLevel || 0 },
          direction, e).outcome);
      });
    breakout = heldPost ? { x: options.preferredGuardX, y: options.preferredGuardY, kind: 'guard' } : posts[0] || null;
  }
  const pu = state.powerUp;
  const puDistance = pu ? Math.abs(pu.x - self.x) + Math.abs(pu.y - self.y) : Infinity;
  const puValue = pu ? [self.shieldTimer > 2 ? 20 : 88, 70, 86,
    self.starLevel >= 0x60 ? 15 : 95, 90, 95][pu.type] ?? 0 : 0;
  const puContested = pu && !self.shieldTimer && enemies.some(e =>
    Math.abs(e.x - pu.x) + Math.abs(e.y - pu.y) < 36);
  const collectPowerup = options.allowPowerup !== false && pu && !puContested &&
    (puDistance <= Math.min(puValue + 16, 112) || plan?.mode === 'powerup' && puDistance <= 136);
  const engagementCandidates = [];
  for (const e of enemies.filter(e => e.y >= 56 && e.y < 176)) {
    const centerX = Math.round(e.x / 8) * 8;
    for (const aimX of [centerX - 8, centerX, centerX + 8]) {
      for (const aimY of [184, 168, 152]) {
        if (Math.abs(aimX - 120) > (centerPressure ? 32 : 56) ||
            Math.abs(aimX - self.x) + Math.abs(aimY - self.y) > 96 ||
            aimY < e.y + 32 || !tankCanOccupy(state, aimX, aimY)) continue;
        const path = traceShot(state, { x: aimX, y: aimY, starLevel: self.starLevel || 0 }, 'up', e);
        if (!['enemy', 'brick_clearable', 'steel_breakable'].includes(path.outcome)) continue;
        const score = e.y + (path.outcome === 'enemy' ? 42 : 0) -
          Math.abs(aimX - self.x) * 0.18 - (184 - aimY) * 0.35 - Math.abs(aimX - e.x) * 1.5;
        engagementCandidates.push({ x: aimX, y: aimY, kind: 'guard', score });
      }
    }
  }
  engagementCandidates.sort((a, b) => b.score - a.score);
  const preferredEngagement = engagementCandidates.find(e => e.x === committedLane);
  const unconstrainedEngagement = preferredEngagement && preferredEngagement.score >= engagementCandidates[0]?.score - 32
    ? preferredEngagement : engagementCandidates[0] || null;
  // A center defender should not abandon the eagle for a speculative shot on
  // the far edge. Side threats still interrupt above when actually dangerous.
  const engagement = plan?.mode !== 'intercept' && Math.abs(self.x - 120) <= 16 && self.y >= 160 &&
    Math.abs((unconstrainedEngagement?.x ?? 120) - 120) > 40
    ? null : unconstrainedEngagement;
  const plannedPost = plan?.post && (!centerPressure || Math.abs(plan.post.x - 120) <= 32) &&
    tankCanOccupy(state, plan.post.x, plan.post.y)
    ? { ...plan.post, kind: 'guard' } : null;
  const target = baseBullet ? safetyTarget : breakout || safetyTarget || (collectPowerup
    ? { x: state.powerUp.x, y: state.powerUp.y, kind: 'powerup' }
    : plannedPost
    ? plannedPost
    : engagement
    ? engagement
    : { x: options.preferredGuardX ?? guardX,
      y: options.preferredGuardY ?? 184, kind: 'guard' });

  // The game moves one pixel at a time, but the route graph is on an 8 px
  // grid. Start from reachable grid points, preserving the first pixel step.
  // Rounding the tank position directly invented turns through nearby walls.
  const axes = value => [...new Set([Math.floor(value / 8) * 8, Math.ceil(value / 8) * 8])]
    .filter(value => value >= 24 && value <= 216);
  const accessPath = (x, y, horizontalFirst) => {
    let px = self.x, py = self.y, first = 'none';
    const moves = horizontalFirst ? [[x, py], [x, y]] : [[px, y], [x, y]];
    for (const [tx, ty] of moves) {
      while (px !== tx || py !== ty) {
        const dir = px !== tx ? (tx > px ? directions[3] : directions[1]) :
          (ty > py ? directions[2] : directions[0]);
        px += dir.dx; py += dir.dy;
        if (!tankCanOccupy(state, px, py)) return null;
        if (first === 'none') first = dir.name;
      }
    }
    return { x, y, first, waypoint: { x, y },
      steps: (Math.abs(x - self.x) + Math.abs(y - self.y)) / 8 };
  };
  const starts = [];
  for (const x of axes(self.x)) for (const y of axes(self.y)) {
    const viaX = accessPath(x, y, true);
    const viaY = accessPath(x, y, false);
    const start = viaX || viaY;
    if (start) starts.push(start);
  }
  starts.sort((a, b) => a.steps - b.steps);
  const queue = starts.length ? starts : [{ x: self.x, y: self.y, first: 'none', steps: 0 }];
  const visited = new Set(queue.map(node => `${node.x},${node.y}`));
  let best = null;
  let reachedGoal = false;

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    const distance = Math.abs(node.x - target.x) + Math.abs(node.y - target.y);
    const shot = target.kind === 'enemy' ? clearShot(state, node.x, node.y, target) : null;
    // Prefer reaching an actual reachable goal over a cheap-looking dead end.
    // The previous weighted sum stayed near the spawn whenever a maze detour
    // temporarily increased distance to the target.
    const score = target.kind === 'enemy'
      ? shot ? node.steps + Math.max(0, 136 - node.y) * 2
        : 10000 + distance * 100 + node.steps
      : distance * 100 + node.steps;
    if (!best || score < best.score) best = { ...node, score, shot };
    if (target.kind === 'enemy' ? !!shot : distance <= 8) reachedGoal = true;
    for (const direction of directions) {
      const nx = node.x + direction.dx * 8;
      const ny = node.y + direction.dy * 8;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      let open = true;
      for (let step = 1; step <= 8; step++) {
        if (!tankCanOccupy(state, node.x + direction.dx * step, node.y + direction.dy * step)) {
          open = false;
          break;
        }
      }
      if (!open) continue;
      visited.add(key);
      queue.push({ x: nx, y: ny, parent: node,
        first: node.first === 'none' ? direction.name : node.first,
        waypoint: node.first === 'none' ? { x: nx, y: ny } : node.waypoint,
        steps: node.steps + 1 });
    }
  }

  // A guard post reached only by circling through the upper map is too late
  // to defend the eagle. Stay at a nearby reachable post until the threat or
  // map changes instead of leaving the entire lower field uncovered.
  if (target.kind === 'guard' && best?.steps > 24) {
    const nearby = queue.filter(node => node.steps <= 12 && node.y >= 152)
      .sort((a, b) => (Math.abs(a.x - target.x) + Math.abs(a.y - target.y)) * 2 + a.steps -
        ((Math.abs(b.x - target.x) + Math.abs(b.y - target.y)) * 2 + b.steps))[0];
    if (nearby) {
      best = nearby;
      reachedGoal = false;
    }
  }

  let visibleEnemy = null;
  let currentShot = null;
  let coverShot = null;
  for (const enemy of enemies) {
    for (const { name: direction } of directions) {
      const shotOrigin = shotOriginAfterTurn(self, direction);
      const trace = traceShot(state, shotOrigin, direction, enemy);
      if (trace.outcome === 'enemy' && trace.distance >= 10 &&
          (!visibleEnemy || trace.distance < visibleEnemy.distance)) {
        visibleEnemy = { x: enemy.x, y: enemy.y, distance: trace.distance };
        currentShot = direction;
      } else if (alignedDirection(shotOrigin.x, shotOrigin.y, enemy) === direction &&
          (trace.outcome === 'brick_clearable' || trace.outcome === 'steel_breakable')) {
        // Clear cover only if the enemy is actually reachable beyond it.
        // Otherwise a brick in front of permanent steel wastes every shot.
        const beyond = traceShot(state, shotOrigin, direction, enemy, 8, true);
        if (beyond.outcome !== 'enemy' && trace.outcome !== 'steel_breakable') continue;
        const lateral = direction === 'left' || direction === 'right';
        const score = enemy.y + (lateral ? 24 : 0) - trace.distance * 0.4 -
          (Math.abs(enemy.x - self.x) + Math.abs(enemy.y - self.y)) * 0.25;
        if (!coverShot || score > coverShot.score) {
          coverShot = { direction, obstacle: trace.outcome, distance: trace.distance,
            target: { x: enemy.x, y: enemy.y }, score };
        }
      }
    }
  }
  const forwardTrace = traceShot(state, self, 'up');
  let flankShot = null;
  if (flankPrep && Math.abs(self.x - flankPrep.x) <= 3 &&
      Math.abs(self.y - flankPrep.y) <= 3) {
    const direction = flankPrep.enemy.x < self.x ? 'left' : 'right';
    const origin = shotOriginAfterTurn(self, direction);
    const crossing = { x: flankPrep.enemy.x, y: origin.y };
    const path = traceShot(state, origin, direction, crossing);
    const throughBrick = traceShot(state, origin, direction, crossing, 8, true);
    if ((path.outcome === 'brick_clearable' && throughBrick.outcome === 'enemy') ||
        path.outcome === 'steel_breakable') {
      flankShot = { direction, reason: 'clear_flank', enemy: { x: flankPrep.enemy.x, y: flankPrep.enemy.y } };
    } else if (path.outcome === 'enemy' && flankPrep.enemy.dir === 2) {
      const bulletSpeed = (self.starLevel || 0) >= 0x20 ? 4 : 2;
      const enemySpeed = flankPrep.enemy.type === 1 ? 1 : 0.5;
      const travelFrames = Math.max(0, Math.abs(flankPrep.enemy.x - origin.x) - 10) / bulletSpeed;
      const lead = travelFrames * enemySpeed;
      if (Math.abs((origin.y - flankPrep.enemy.y) - lead) <= 8)
        flankShot = { direction, reason: 'lead_flank', enemy: { x: flankPrep.enemy.x, y: flankPrep.enemy.y }, lead };
    }
    const inward = flankPrep.enemy.x < self.x ? flankPrep.enemy.dir === 3 : flankPrep.enemy.dir === 1;
    if (inward && !flankShot && flankPrep.enemy.y < self.y - 16) {
      const upOrigin = shotOriginAfterTurn(self, 'up');
      const bulletSpeed = (self.starLevel || 0) >= 0x20 ? 4 : 2;
      const enemySpeed = flankPrep.enemy.type === 1 ? 1 : 0.5;
      const travelFrames = Math.max(0, upOrigin.y - flankPrep.enemy.y - 10) / bulletSpeed;
      const projectedX = flankPrep.enemy.x +
        (flankPrep.enemy.dir === 3 ? 1 : -1) * travelFrames * enemySpeed;
      if (Math.abs(projectedX - upOrigin.x) <= 8) {
        const crossing = { x: upOrigin.x, y: flankPrep.enemy.y };
        const upPath = traceShot(state, upOrigin, 'up', crossing);
        const pastBrick = traceShot(state, upOrigin, 'up', crossing, 8, true);
        if (upPath.outcome === 'enemy' ||
            upPath.outcome === 'brick_clearable' && pastBrick.outcome === 'enemy')
          flankShot = { direction: 'up', reason: upPath.outcome === 'enemy' ? 'lead_flank' : 'clear_flank',
            enemy: { x: flankPrep.enemy.x, y: flankPrep.enemy.y }, lead: projectedX - flankPrep.enemy.x };
      }
    }
  }
  // A moving tank must be aimed at where it will cross the bullet lane.
  // Requiring its current coordinates to align misses horizontal movers and
  // descending tanks near the eagle even when the lane is already clear.
  let leadShot = null;
  const bulletSpeed = (self.starLevel || 0) >= 0x20 ? 4 : 2;
  for (const enemy of enemies.filter(e => !e.spawnAnim && e.y >= 56)) {
    const enemySpeed = enemy.type === 1 ? 1 : 0.5;
    let direction = null;
    let travelFrames = 0;
    let error = Infinity;
    let crossing = null;
    if ((enemy.dir === 1 || enemy.dir === 3) && enemy.y < self.y - 16) {
      direction = 'up';
      const origin = shotOriginAfterTurn(self, direction);
      travelFrames = Math.max(0, origin.y - enemy.y - 10) / bulletSpeed;
      const predictedX = enemy.x + (enemy.dir === 3 ? 1 : -1) * travelFrames * enemySpeed;
      error = Math.abs(predictedX - origin.x);
      crossing = { x: origin.x, y: enemy.y };
    } else if (enemy.dir === 2 && enemy.y < self.y &&
        Math.abs(enemy.x - self.x) >= 16) {
      direction = enemy.x < self.x ? 'left' : 'right';
      const origin = shotOriginAfterTurn(self, direction);
      travelFrames = Math.max(0, Math.abs(enemy.x - origin.x) - 10) / bulletSpeed;
      error = Math.abs(enemy.y + travelFrames * enemySpeed - origin.y);
      crossing = { x: enemy.x, y: origin.y };
    }
    if (!direction || error > 7) continue;
    const origin = shotOriginAfterTurn(self, direction);
    if (traceShot(state, origin, direction, crossing).outcome !== 'enemy') continue;
    const score = enemy.y - travelFrames * 0.15 - error;
    if (!leadShot || score > leadShot.score)
      leadShot = { direction, enemy: { x: enemy.x, y: enemy.y }, travelFrames, score };
  }
  const counterBullet = baseBullet &&
    ((baseBullet.dir === 2 && Math.abs(baseBullet.x - self.x) <= 8 && baseBullet.y < self.y - 16) ? 'up' :
      (baseBullet.dir === 0 && Math.abs(baseBullet.x - self.x) <= 8 && baseBullet.y > self.y + 16) ? 'down' :
      (baseBullet.dir === 3 && Math.abs(baseBullet.y - self.y) <= 8 && baseBullet.x < self.x - 16) ? 'left' :
      (baseBullet.dir === 1 && Math.abs(baseBullet.y - self.y) <= 8 && baseBullet.x > self.x + 16) ? 'right' : null);
  const suggestedDirection = best?.first === 'none' && currentShot ? currentShot : (best?.first ?? 'none');
  // Keep driving through a straight corridor. A waypoint at every 8 px node
  // made the browser stop and wait for another state packet after each cell.
  let waypoint = best?.waypoint ?? null;
  if (best && suggestedDirection !== 'none') {
    const chain = [];
    for (let node = best; node; node = node.parent) chain.unshift(node);
    const axis = suggestedDirection === 'up' || suggestedDirection === 'down' ? 'y' : 'x';
    const other = axis === 'x' ? 'y' : 'x';
    const sign = suggestedDirection === 'up' || suggestedDirection === 'left' ? -1 : 1;
    let previous = self;
    for (const node of chain) {
      if (node[other] !== previous[other] || (node[axis] - previous[axis]) * sign < 0) break;
      if (node[axis] !== previous[axis]) waypoint = { x: node.x, y: node.y };
      previous = node;
    }
  }
  return {
    target: { kind: target.kind, x: target.x, y: target.y },
    interrupted: !!breakout || !!safetyTarget || !!collectPowerup && plan?.mode !== 'powerup' || !!engagement && !safetyTarget && !collectPowerup,
    overrideReason: baseBullet ? 'base_bullet' : breakout ? 'breakout' : flankPrep ? 'flank' : safetyTarget ? 'base' : collectPowerup && plan?.mode !== 'powerup' ? 'powerup' : engagement && !collectPowerup ? 'engage' : null,
    suggestedDirection,
    waypoint,
    pathSteps: best?.steps ?? null,
    reachable: reachedGoal,
    firingLane: currentShot,
    coverShot,
    flankShot,
    leadShot,
    forwardTrace: { outcome: forwardTrace.outcome, distance: forwardTrace.distance },
    baseBullet,
    counterBullet,
    targetVisible: !!currentShot,
    visibleEnemy: visibleEnemy ? { x: visibleEnemy.x, y: visibleEnemy.y } : null,
  };
}
