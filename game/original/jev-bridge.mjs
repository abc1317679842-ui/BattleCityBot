#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { navigationHint, tankCanOccupy, traceShot } from './navigation.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const port = Number(process.env.PORT || 8000);
const key = process.env.JEV_API_KEY || '';
const model = process.env.JEV_MODEL || 'jev-latest';
const decisionIntervalMs = Number(process.env.JEV_DECISION_MS || 1500);
let browser = null;
let latestState = null;
let latestStateAt = 0;
let lastDecisionAt = 0;
let decisionPending = false;
let currentPlan = { strategy: 'defend_center', mode: 'defend', lane: 'center', source: 'initial' };
let lastGuidanceAt = 0;
let lastActionAt = 0;
let lastDirection = 'none';
let lastFireFrame = -1000;
let lastMoveChangeAt = 0;
let lastTargetSignature = '';
let lastWaypointSignature = '';
let powerupProgressAt = 0;
let powerupBestDistance = Infinity;
let avoidPowerupUntil = 0;
let committedGuardX = null;
let committedGuardY = null;
let guardCommitUntil = 0;
let lastProgressAt = 0;
let lastScore = null;
let lastEnemiesRemaining = null;
let lastBreakoutLogAt = 0;
let lastFireFailureLogAt = 0;
let lastPostChangeAt = 0;

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json',
};

const server = http.createServer((req, res) => {
  const requestPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end('Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(err.code === 'ENOENT' ? 404 : 500).end('Not found');
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ai' });
wss.on('connection', socket => {
  browser = socket;
  latestState = null;
  latestStateAt = 0;
  lastDecisionAt = 0;
  currentPlan = { strategy: 'defend_center', mode: 'defend', lane: 'center', source: 'initial' };
  lastDirection = 'none';
  lastActionAt = 0;
  lastFireFrame = -1000;
  lastMoveChangeAt = 0;
  lastTargetSignature = '';
  lastWaypointSignature = '';
  powerupProgressAt = 0;
  powerupBestDistance = Infinity;
  avoidPowerupUntil = 0;
  committedGuardX = null;
  committedGuardY = null;
  guardCommitUntil = 0;
  lastProgressAt = Date.now();
  lastScore = null;
  lastEnemiesRemaining = null;
  lastBreakoutLogAt = 0;
  lastFireFailureLogAt = 0;
  lastPostChangeAt = 0;
  console.log('[browser] connected');
  socket.send(JSON.stringify({ type: 'plan', ...currentPlan }));
  socket.on('message', data => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'state' && browser === socket) {
        if (latestState?.stage && msg.state?.stage && msg.state.stage !== latestState.stage) {
          currentPlan = { strategy: 'defend_center', mode: 'defend', lane: 'center', source: 'stage-start' };
          lastDecisionAt = 0;
          // The game resets frameCount for each stage. Keeping the previous
          // stage's fire frame can suppress every shot for several minutes.
          lastFireFrame = -1000;
          committedGuardX = null;
          committedGuardY = null;
          guardCommitUntil = 0;
          lastPostChangeAt = 0;
          socket.send(JSON.stringify({ type: 'plan', ...currentPlan }));
          console.log(`[game] stage=${msg.state.stage} auto-continue; planning reset`);
          lastProgressAt = Date.now();
          lastScore = null;
          lastEnemiesRemaining = null;
        }
        const score = msg.state?.players?.score;
        const remaining = (msg.state?.enemiesLeft ?? 0) + (msg.state?.activeEnemyCount ?? 0);
        if (lastScore === null || score !== lastScore || lastEnemiesRemaining === null ||
            remaining < lastEnemiesRemaining) lastProgressAt = Date.now();
        lastScore = score;
        lastEnemiesRemaining = remaining;
        latestState = msg.state;
        latestStateAt = Date.now();
        if (msg.state?.phase === 'play' && msg.state.frame % 600 === 0)
          console.log(`[progress] stage=${msg.state.stage} frame=${msg.state.frame} score=${score} lives=${msg.state.players?.lives} remaining=${remaining} self=${msg.state.self?.x},${msg.state.self?.y} plan=${currentPlan.label || currentPlan.strategy}`);
      }
      if (msg.type === 'effect' && msg.effect === 'fire' && browser === socket) {
        if (msg.fired || msg.reason !== 'bullet_busy' || Date.now() - lastFireFailureLogAt >= 2000) {
          console.log(`[game] fire=${msg.fired ? 'fired' : msg.reason} dir=${msg.direction ?? '-'} pos=${msg.x ?? '-'},${msg.y ?? '-'} frame=${msg.frame}`);
          if (!msg.fired) lastFireFailureLogAt = Date.now();
        }
      }
      if (msg.type === 'effect' && msg.effect === 'dodge' && browser === socket) {
        console.log(`[game] dodge=${msg.direction} frame=${msg.frame}`);
      }
      if (msg.type === 'effect' && msg.effect === 'eagle_hit' && browser === socket) {
        console.error(`[game] EAGLE_HIT owner=${msg.owner} bullet=${msg.x},${msg.y} direction=${msg.direction} frame=${msg.frame}`);
        const s = latestState;
        if (s) console.error(`[game] at_hit self=${s.self?.x},${s.self?.y} alive=${s.self?.alive} enemies=${JSON.stringify((s.enemies || []).filter(e => e?.alive).map(e => [e.x, e.y, e.dir]))} bullets=${JSON.stringify((s.bullets || []).filter(b => b.owner >= 2).map(b => [b.x, b.y, b.dir]))}`);
      }
      if (msg.type === 'effect' && msg.effect === 'player_hit' && browser === socket) {
        console.error(`[game] PLAYER_HIT stage=${msg.stage} lives=${msg.lives} tank=${msg.x},${msg.y} bullet=${msg.bulletX},${msg.bulletY} dir=${msg.bulletDir} owner=${msg.owner} frame=${msg.frame} blocked_base=${!!msg.blockedBaseShot} base=${latestState?.eagleAlive} dodge=${msg.dodge} dodge_age=${msg.dodgeAge} exits=${JSON.stringify(msg.exits)} enemies=${JSON.stringify(msg.nearbyEnemies)}`);
      }
      if (msg.type === 'effect' && msg.effect === 'powerup_collected' && browser === socket) {
        console.log(`[game] powerup_collected type=${msg.powerupType} at=${msg.x},${msg.y} frame=${msg.frame}`);
      }
    } catch (_) { /* Ignore malformed browser messages. */ }
  });
  socket.on('close', () => {
    if (browser === socket) browser = null;
    if (!browser) latestState = null;
    console.log('[browser] disconnected');
  });
});

function sendAction(direction, fire, source, details = {}) {
  if (!browser || browser.readyState !== 1) return;
  browser.send(JSON.stringify({ type: 'action', direction, fire: !!fire, source, ...details }));
  console.log(`[${source}] move=${direction} fire=${fire ? details.shotReason || 'yes' : 'no'} pos=${details.position ? `${details.position.x},${details.position.y}` : '-'} target=${details.route?.target.kind || '-'}:${details.route?.target.x ?? '-'},${details.route?.target.y ?? '-'} steps=${details.route?.pathSteps ?? '-'} suggested=${details.route?.suggestedDirection ?? '-'} override=${details.route?.overrideReason || '-'} plan=${details.plan || '-'}`);
}

function tacticalPosts(state) {
  const enemies = (state.enemies || []).filter(e => e?.alive);
  const centerBlock = traceShot(state, { x: 120, y: 184, starLevel: state.self.starLevel || 0 },
    'up', null, 8, true);
  const centerPressure = centerBlock.outcome === 'steel_blocked' && centerBlock.distance < 80 &&
    enemies.some(e => Math.abs(e.x - 120) <= 32 && e.y >= 56);
  const columns = new Set([64, 88, 120, 152, 176]);
  for (const enemy of enemies) columns.add(Math.max(24, Math.min(216, Math.round(enemy.x / 8) * 8)));
  const posts = [];
  for (const x of columns) for (const y of [184, 160]) {
    if (Math.abs(x - 120) > (centerPressure ? 32 : 56) || !tankCanOccupy(state, x, y)) continue;
    const route = navigationHint(state, { mode: 'defend', lane: 'center', post: { x, y } });
    if (!route?.reachable || route.target.x !== x || route.target.y !== y) continue;
    const shots = enemies.map(e => {
      const dx = e.x - x, dy = e.y - y;
      const direction = Math.abs(dx) <= 8 && dy <= -24 ? 'up' :
        Math.abs(dy) <= 8 && dx <= -24 ? 'left' :
        Math.abs(dy) <= 8 && dx >= 24 ? 'right' : null;
      if (!direction) return null;
      const shot = traceShot(state, { x, y, starLevel: state.self.starLevel || 0 }, direction, e);
      return ['enemy', 'brick_clearable', 'steel_breakable'].includes(shot.outcome)
        ? { enemy: [e.x, e.y], direction, outcome: shot.outcome } : null;
    }).filter(Boolean);
    const distance = (route.pathSteps ?? 30) * 8;
    posts.push({ x, y, shots, score: shots.length * 100 + (x === 120 ? 15 : 0) - distance * 0.2 - (184 - y) });
  }
  return posts.sort((a, b) => b.score - a.score).slice(0, 5);
}

function compactState(state, posts) {
  const enemies = (state.enemies || []).filter(e => e?.alive).map(e => ({ x: e.x, y: e.y, dir: ['up', 'left', 'down', 'right'][e.dir], type: e.type }));
  const lanes = Object.fromEntries([['left', 24], ['center', 120], ['right', 216]].map(([name, x]) => {
    const inLane = enemies.filter(e => Math.abs(e.x - x) <= 12);
    const closest = inLane.sort((a, b) => b.y - a.y)[0] || null;
    const shot = traceShot(state, { x, y: 184, starLevel: state.self.starLevel || 0 }, 'up', closest);
    return [name, { enemyY: closest?.y ?? -1, shot: shot.outcome }];
  }));
  const recommendedLane = Object.entries(lanes)
    .filter(([, info]) => info.enemyY >= 0 && ['enemy', 'brick_clearable', 'steel_breakable'].includes(info.shot))
    .sort((a, b) => (b[1].enemyY + (b[1].shot === 'enemy' ? 40 : 0)) -
      (a[1].enemyY + (a[1].shot === 'enemy' ? 40 : 0)))[0]?.[0] || 'center';
  return {
    stage: state.stage,
    baseAlive: state.eagleAlive,
    lives: state.players?.lives,
    score: state.players?.score,
    player: { x: state.self.x, y: state.self.y, weapon: 1 + (state.self.starLevel || 0) / 0x20,
      shield: (state.self.shieldTimer || 0) > 0 },
    enemies,
    powerUp: state.powerUp,
    enemyBullets: (state.bullets || []).filter(b => b.owner >= 2).map(b =>
      ({ x: b.x, y: b.y, dir: ['up', 'left', 'down', 'right'][b.dir], powered: b.powered })),
    candidatePosts: posts.map((post, index) => ({ choice: `post_${index}`, x: post.x, y: post.y, shots: post.shots })),
    lanes,
    recommendedLane,
    note: 'Base=(120,216); y grows down. Pick a reachable candidate post with an enemy or clearable shot. Local motor handles aim, dodge and urgent defense.',
  };
}

async function askJevPlan(state) {
  const posts = tacticalPosts(state);
  const criteria = Object.fromEntries(posts.map((post, index) => [`post_${index}`,
    `Defend from (${post.x},${post.y}); shots: ${post.shots.map(s => `${s.direction} to ${s.enemy.join(',')}:${s.outcome}`).join('; ') || 'none'}.`]));
  criteria.defend_center = 'Hold the center defense line when no candidate post has a useful shot.';
  criteria.intercept = 'Intercept an enemy already near the base.';
  criteria.powerup = 'Collect a useful reachable power-up if defense is safe.';
  const response = await fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    signal: AbortSignal.timeout(2500),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      state: compactState(state, posts),
      questions: {
        strategy: {
          type: 'choice',
          instructions: 'Choose a tactical objective for the next 2 seconds. Favor a nearby candidate post with a real shot; avoid repeatedly holding a blocked or empty lane. Protect the base above scoring. Enemy bullets and lower-map enemies are urgent.',
          criteria,
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`JEV HTTP ${response.status}`);
  const data = await response.json();
  const raw = data.answers?.strategy?.choice;
  const allowed = new Set([...Object.keys(criteria)]);
  const strategy = allowed.has(raw) ? raw : 'defend_center';
  const post = strategy.startsWith('post_') ? posts[Number(strategy.slice(5))] : null;
  const hasThreat = (state.enemies || []).some(e => e?.alive && e.y >= 120);
  const flank = strategy === 'defend_left' ? 'left' : strategy === 'defend_right' ? 'right' : null;
  const flankThreat = flank && (state.enemies || []).some(e => e?.alive && e.y >= 120 &&
    (flank === 'left' ? e.x < 88 : e.x > 152));
  const effective = strategy === 'intercept' && !hasThreat || strategy === 'powerup' && !state.powerUp ||
    flank && !flankThreat
    ? 'defend_center' : strategy;
  return {
    strategy: effective,
    requestedStrategy: strategy,
    mode: effective === 'intercept' ? 'intercept' : effective === 'powerup' ? 'powerup' : 'defend',
    lane: effective.startsWith('defend_') ? effective.slice(7) : currentPlan.lane,
    post: effective === strategy && post ? { x: post.x, y: post.y } : null,
    label: effective === strategy && post ? `守射击位 (${post.x},${post.y})` : null,
    source: 'jev',
    confidence: data.answers?.strategy?.confidence,
    model: data.model,
    usage: data.usage,
  };
}

function motorDirection(state, route) {
  const self = state.self;
  const legal = state.legalDirections || {};
  let direction = route?.suggestedDirection || 'none';
  if (route?.target.kind === 'guard') {
    const nearGuard = Math.abs(self.x - route.target.x) <= 8 && Math.abs(self.y - route.target.y) <= 8;
    if (nearGuard) direction = 'none';
  }
  // Aim/fire is a one-frame interrupt below. It must not replace the route
  // for several seconds; that previously pulled the tank away from the eagle.
  if (direction !== 'none' && !legal[direction]) {
    direction = legal[lastDirection] ? lastDirection : Object.keys(legal).find(d => legal[d]) || 'none';
  }
  return direction;
}

function safeToFire(state, direction) {
  const self = state.self;
  const heading = direction !== 'none' ? direction : ['up', 'left', 'down', 'right'][self.dir];
  if (!state.eagleAlive) return false;
  if (heading === 'down' && Math.abs(self.x - 120) < 12 && self.y < 216) {
    const speed = (self.starLevel || 0) >= 0x20 ? 4 : 2;
    const firstBulletY = self.y + 8 + speed;
    const certainIntercept = firstBulletY <= 208 && (state.enemies || []).some(enemy =>
      enemy?.alive && !enemy.spawnAnim && Math.abs(enemy.x - self.x) <= 8 &&
      Math.abs(enemy.y - firstBulletY) <= 7);
    if (!certainIntercept) return false;
  }
  if (heading === 'left' && Math.abs(self.y - 216) < 9 && self.x > 120) return false;
  if (heading === 'right' && Math.abs(self.y - 216) < 9 && self.x < 120) return false;
  return true;
}

setInterval(() => {
  if (!browser || !latestState || Date.now() - latestStateAt > 1000 || Date.now() - lastGuidanceAt < 50) return;
  lastGuidanceAt = Date.now();
  const state = latestState;
  if (state.phase !== 'play' || !state.self?.alive || state.self.spawnAnim > 0) {
    if (lastDirection !== 'none') sendAction('none', false, 'waiting', { phase: state.phase });
    lastDirection = 'none';
    return;
  }
  const now = Date.now();
  const liveEnemies = (state.enemies || []).filter(e => e?.alive);
  const breakStalemate = liveEnemies.length > 0 && now - lastProgressAt >= 12000;
  let route = navigationHint(state, currentPlan, {
    allowPowerup: now >= avoidPowerupUntil,
    preferredGuardX: now < guardCommitUntil ? committedGuardX : null,
    preferredGuardY: now < guardCommitUntil ? committedGuardY : null,
    breakStalemate,
  });
  if (route?.overrideReason === 'breakout' && now - lastBreakoutLogAt >= 5000) {
    console.log(`[tactic] breakout enemies=${JSON.stringify(liveEnemies.map(e => [e.x, e.y, e.dir]))} no_progress_ms=${now - lastProgressAt} post=${route.target.x},${route.target.y}`);
    lastBreakoutLogAt = now;
  }
  if (['base', 'flank', 'engage', 'breakout'].includes(route?.overrideReason) && route.target.kind === 'guard') {
    if (route.target.x !== committedGuardX || route.target.y !== committedGuardY) {
      committedGuardX = route.target.x;
      committedGuardY = route.target.y;
    }
    guardCommitUntil = now + 3000;
  } else if (now >= guardCommitUntil) {
    committedGuardX = null;
    committedGuardY = null;
  }
  if (route?.target.kind === 'powerup') {
    const distance = Math.abs(state.self.x - route.target.x) + Math.abs(state.self.y - route.target.y);
    if (distance < powerupBestDistance - 5) {
      powerupBestDistance = distance;
      powerupProgressAt = now;
    } else if (powerupProgressAt && now - powerupProgressAt > 3000) {
      avoidPowerupUntil = now + 5000;
      powerupProgressAt = 0;
      route = navigationHint(state, currentPlan, { allowPowerup: false });
    }
  } else {
    powerupProgressAt = 0;
    powerupBestDistance = Infinity;
  }
  let direction = motorDirection(state, route);
  const targetSignature = route ? `${route.target.kind}:${route.target.x},${route.target.y}` : '';
  const waypointSignature = route?.waypoint ? `${route.waypoint.x},${route.waypoint.y}` : '';
  // A fresh route may need an immediate U-turn. Holding the old direction
  // sent the tank from the defense line into the upper map in the live log.
  if (direction !== lastDirection) lastMoveChangeAt = now;
  lastTargetSignature = targetSignature;
  const atGuard = route?.target.kind === 'guard' &&
    Math.abs(state.self.x - route.target.x) <= 9 && Math.abs(state.self.y - route.target.y) <= 9;
  const holdingFlank = route?.overrideReason === 'flank';
  const aimed = !!route?.firingLane;
  const counter = !!route?.counterBullet;
  const clearing = !!route?.coverShot && (atGuard ||
    route.coverShot.target.y >= 96 && route.coverShot.distance <= 64 ||
    route?.target.kind === 'enemy' && route.coverShot.distance <= 80);
  const openingLane = atGuard && ['brick_clearable', 'steel_breakable'].includes(route?.forwardTrace?.outcome);
  // Keep the bullet slot free while a corridor is empty. A speculative shot
  // can stay active for ~80 frames and delay the shot that would stop a tank.
  const shotDirection = counter ? route.counterBullet : route?.flankShot ? route.flankShot.direction :
    holdingFlank ? null : aimed ? route.firingLane : route?.leadShot ? route.leadShot.direction :
      clearing ? route.coverShot.direction : openingLane ? 'up' : null;
  const fire = !!(state.canFire && shotDirection &&
    safeToFire(state, shotDirection) && state.frame - lastFireFrame >= 12);
  if (fire) lastFireFrame = state.frame;
  // Keep moving while firing along the current route. The browser pauses
  // only when it needs to turn before taking the shot.
  const actionDirection = direction;
  if (actionDirection !== lastDirection || waypointSignature !== lastWaypointSignature ||
      fire || Date.now() - lastActionAt >= 900) {
    sendAction(actionDirection, fire, 'motor', {
      route,
      aimDirection: fire ? shotDirection : null,
      plan: currentPlan.strategy,
      planLabel: currentPlan.label,
      fireSource: fire ? 'motor' : 'none',
      shotReason: counter ? 'counter_bullet' : route?.flankShot ? route.flankShot.reason :
        aimed ? 'direct' : route?.leadShot ? 'lead_enemy' : clearing ? route.coverShot.obstacle :
        openingLane ? 'opening_lane' : 'hold',
      position: { x: state.self.x, y: state.self.y },
      phase: state.phase,
    });
    lastDirection = actionDirection;
    lastWaypointSignature = waypointSignature;
    lastActionAt = Date.now();
  }
}, 50);

setInterval(async () => {
  if (!key || !browser || !latestState || decisionPending || latestState.phase !== 'play' ||
      !latestState.self?.alive || Date.now() - latestStateAt > 1000 ||
      Date.now() - lastDecisionAt < decisionIntervalMs) return;
  decisionPending = true;
  const targetBrowser = browser;
  const state = latestState;
  const startedAt = Date.now();
  try {
    let plan = await askJevPlan(state);
    if (browser === targetBrowser) {
      const previousPost = currentPlan.post;
      const changedPost = previousPost &&
        (!plan.post || plan.post.x !== previousPost.x || plan.post.y !== previousPost.y);
      const previousUseful = changedPost && tacticalPosts(state).some(post =>
        post.x === previousPost.x && post.y === previousPost.y && post.shots.length);
      if (previousUseful && Date.now() - lastPostChangeAt < 6000)
        plan = { ...currentPlan, requestedStrategy: plan.strategy, held: true };
      else if (plan.post && (!previousPost || changedPost)) lastPostChangeAt = Date.now();
      currentPlan = plan;
      browser.send(JSON.stringify({ type: 'plan', ...plan, latencyMs: Date.now() - startedAt }));
      console.log(`[jev] strategy=${plan.strategy} requested=${plan.requestedStrategy} confidence=${plan.confidence ?? '-'} tokens=${(plan.usage?.input_tokens ?? 0) + (plan.usage?.output_tokens ?? 0)}`);
    }
  } catch (error) {
    console.error(`[jev] plan error: ${error.message}`);
  } finally {
    lastDecisionAt = Date.now();
    decisionPending = false;
  }
}, 100);

const host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log(`Battle City: http://${host}:${port}/`);
  console.log(`JEV mode:    http://${host}:${port}/?ai=1`);
  console.log(key ? `JEV API:     enabled (${model})` : 'JEV API:     disabled; using local fallback controller');
});
