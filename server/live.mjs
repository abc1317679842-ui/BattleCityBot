// BattleCityBot — zero-dependency real-time live runner (v2).
// gateB drives P1 via a worker thread: init (portfolio selection, 10-94s on weak levels)
// runs async (SSE keeps flowing, snapshot.selecting=true), decide() is a blocking SAB RPC
// (~5ms avg, inside the 33ms budget) so the 60 game-fps loop keeps exact average rate.
// Run: node server/live.mjs  → open http://localhost:8765
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createEnv } from '../game/headless/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const PORT = Number(process.env.PORT || 8765);
const TICK_MS = 1000 / 30;     // 33.333ms target; 2 frames/tick = 60 game-fps.
// Drift-compensated setTimeout chain: Windows 15.625ms timer granularity quantizes
// setInterval(33) to 46.875ms (43fps); anchoring to an ideal grid locks the average.

let env = null, level = 1, seed = 1;
let running = false, outcome = null, lastAction = { dir: -1, fire: false };
let lastIntent = null, lastBranch = 0;
let clearHold = 0, decisions = 0, decideMs = 0;
let fpsFrames = 0, fpsT0 = Date.now(), fpsMeasured = 0;
let selecting = false, initMs = 0, rpcTimeouts = 0;
let selProg = null, selAll = null, selDoneList = [], selStartT = 0;   // 选型进度：当前态 + 候选清单 + 已完成结果
function selSnapshot() {
  if (!selProg && !selAll) return null;
  const base = selProg || { phase: 'start', n: selAll ? selAll.length : 0 };
  return { ...base, all: base.all || selAll || undefined, done: selDoneList.slice() };
}
let stats = { deaths: 0, pickups: [] }, campaign = [], levelRecorded = false;
const clients = new Set();
// 音效事件：由无头游戏核心（ROM 的真实触发点）产生，随快照下发，
// 前端按单调 id 去重后播放。之前前端靠快照差分反推音效，
// 30Hz 采样下开火/砖/钢/装甲这类单帧事件会被整段漏掉（用户听到的"吞声音"）。
let sfxEvents = [], sfxSeq = 0;
const SFX_KEEP = 60;          // 快照里保留最近 60 条，约 2 秒，够前端卡顿后补播

// ---- worker RPC (SAB 40B: ia[0]=flag, ia[1]=dir, ia[2]=fire, ia[3]=intent code, ia[4]=intent have,
//      fa[6]=decide ms, fa[7]=intent tx, fa[8]=intent ty) 用 Float32 视图，索引 6/7/8 落在 byte 24..35，避开 ia 的 0..23 ----
const sab = new SharedArrayBuffer(40);
const ia = new Int32Array(sab);
const fa = new Float32Array(sab);
let worker = null;
function spawnWorker() {
  if (worker) worker.terminate();
  ia[0] = 0;
  worker = new Worker(new URL('./bot_worker.mjs', import.meta.url), { workerData: { sab } });
  worker.on('message', m => {
    if (m.type === 'ready') { selecting = false; initMs = m.initMs; }
    else if (m.type === 'progress') {
      const p = m.p || {};
      if (p.all) selAll = p.all;
      if (p.phase === 'tried' && p.i > 0) selDoneList[p.i - 1] = { label: p.label, outcome: p.outcome, frames: p.frames, kills: p.kills };
      if (p.phase === 'end') {
        for (let k = (p.i | 0); k < (p.n | 0); k++) if (!selDoneList[k]) selDoneList[k] = { skipped: true, reason: p.reason || '' };
      }
      selProg = p;
    }
    else if (m.type === 'error') { selecting = false; outcome = 'bot_error'; running = false; console.error('[bot worker]', m.error); }
  });
  worker.on('error', e => { selecting = false; outcome = 'bot_error'; running = false; console.error('[bot worker]', e); });
}
spawnWorker();

function startLevel(lv, sd) {
  level = lv; seed = sd;
  env = createEnv({ seed });
  env.start(level);
  running = true; outcome = null; clearHold = 0; decisions = 0; decideMs = 0;
  lastAction = { dir: -1, fire: false };
  lastIntent = null; lastBranch = 0;
  selecting = true; initMs = 0; selProg = null; selAll = null; selDoneList = []; selStartT = Date.now();
  stats = { deaths: 0, pickups: [] }; levelRecorded = false;
  sfxEvents = [];
  // 无头核心直接跳过了开场的 180 帧 banner（因此 game.js 第 2233 行的 startBGM 从不执行），
  // 由服务端补发两条开局音效：开场 BGM 与 ROM Start_Level 的引擎启动音（槽 18）。
  sfxEvents.push({ i: ++sfxSeq, n: 'startBGM', f: 0 });
  sfxEvents.push({ i: ++sfxSeq, n: 'sfxEngineStart', f: 0 });
  spawnWorker();
  worker.postMessage({ type: 'init', level, seed });
}
function decideSync(s) {
  ia[0] = 0;
  worker.postMessage({ type: 'decide', state: s, save: env.save() });
  const r = Atomics.wait(ia, 0, 0, 250);
  if (r !== 'ok' || ia[0] !== 1) { rpcTimeouts++; return { dir: -1, fire: false, ms: 0, intent: null, branch: 0 }; }
  const have = ia[4] === 1;
  return {
    dir: ia[1], fire: !!ia[2], ms: fa[6], branch: ia[5] | 0,
    intent: have ? { code: ia[3] | 0, tx: fa[7], ty: fa[8] } : { code: ia[3] | 0, tx: -1, ty: -1, none: true },
  };
}

function snapshot() {
  const s = env && !selecting ? env.state() : null;
  return {
    type: 'state', level, seed, running, outcome, lastAction, selecting, initMs,
    decideMs: decisions ? +(decideMs / decisions).toFixed(2) : 0,
    fps: fpsMeasured, state: s, intent: lastIntent, branch: lastBranch,
    stats: { deaths: stats.deaths, pickups: stats.pickups, sec: s ? +(s.frame / 60).toFixed(1) : 0 },
    campaign,
    sfx: sfxEvents, sfxSeq,
    selProg: selSnapshot(),
    selMs: selecting ? Date.now() - selStartT : 0,
  };
}
function recordLevel(ns) {
  campaign.push({
    level, seed, outcome, frames: ns.frame, sec: +(ns.frame / 60).toFixed(1),
    deaths: stats.deaths, pickups: stats.pickups.slice(),
    kills: (ns.killCounts || []).reduce((a, b) => a + b, 0),
    killsByType: ns.killCounts || [0, 0, 0, 0],
    score: ns.players.score,
  });
  if (campaign.length > 35) campaign.shift();
}
function broadcast() {
  const msg = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) { try { res.write(msg); } catch {} }
}

let nextTick = Date.now();
function tick() {
  if (env && running && !selecting) {
    const s = env.state();
    if (s.phase === 'play') {
      const a = decideSync(s);
      decideMs += a.ms; decisions++;
      lastAction = { dir: a.dir, fire: a.fire };
      lastIntent = a.intent; lastBranch = a.branch | 0;
      env.act(a.dir, a.fire, 2);
      fpsFrames += 2;
      const ns = env.state();
      if (ns.players.lives < s.players.lives) stats.deaths++;
      if (s.powerUp && !ns.powerUp && ns.phase === 'play') stats.pickups.push({ frame: ns.frame, type: s.powerUp.type });
      if (ns.phase !== 'play') {
        if (ns.phase === 'clear' || ns.phase === 'victory') { outcome = 'clear'; clearHold = 60; }
        else outcome = 'phase:' + ns.phase;
      } else if (!ns.eagleAlive) outcome = 'base_destroyed';
      else if (ns.players.lives < 0) outcome = 'lives_exhausted';
      if (outcome && outcome !== 'clear') running = false;
      if (outcome && !levelRecorded) { levelRecorded = true; recordLevel(ns); }
    } else if (outcome === 'clear' && clearHold > 0) {
      env.step(2); clearHold--; fpsFrames += 2;
      if (clearHold === 0) {
        if (level < 35) startLevel(level + 1, seed);
        else running = false;
      }
    }
  }
  // 取走本 tick 游戏核心真实触发的音效（含 decide 的 2 帧），带单调 id 供前端去重
  if (env && typeof env.drainSfx === 'function') {
    const ev = env.drainSfx();
    for (const e of ev) sfxEvents.push({ i: ++sfxSeq, n: (typeof e === 'string' ? e : e.n), f: (typeof e === 'string' ? 0 : (e.f | 0)) });
    if (sfxEvents.length > SFX_KEEP) sfxEvents.splice(0, sfxEvents.length - SFX_KEEP);
  }
  broadcast();
  const now = Date.now();
  if (now - fpsT0 >= 1000) { fpsMeasured = +(fpsFrames * 1000 / (now - fpsT0)).toFixed(1); fpsFrames = 0; fpsT0 = now; }
  nextTick += TICK_MS;
  setTimeout(tick, Math.max(0, nextTick - Date.now()));
}
setTimeout(tick, 0);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === '/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/state') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(snapshot()));
    return;
  }
  if (url.pathname === '/control' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const cmd = JSON.parse(body || '{}');
        if (cmd.action === 'start') {
          if (cmd.fresh !== false) campaign = [];   // 新开一局：清掉上一局的关卡记录
          startLevel(Math.min(35, Math.max(1, cmd.level || 1)), cmd.seed || 1);
        }
        else if (cmd.action === 'pause') running = false;
        else if (cmd.action === 'resume' && env && !outcome) running = true;
        else if (cmd.action === 'clearLog') campaign = [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, level, running, outcome, selecting }));
      } catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: String(e) })); }
    });
    return;
  }
  // static frontend
  let fp = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.join(ROOT, 'frontend', fp);
  if (!file.startsWith(path.join(ROOT, 'frontend')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
// 只绑回环：不对局域网开放端口，因此不会触发 Windows 防火墙弹窗
server.listen(PORT, '127.0.0.1', () => console.log(`BattleCityBot live → http://127.0.0.1:${PORT}`));