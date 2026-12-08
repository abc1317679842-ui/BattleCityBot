// BattleCityBot — bot worker: runs gateB init (portfolio selection) and decide() off the main thread.
// init can take 10-94s on weak levels; keeping it here means the live 60fps loop never stalls.
// decide RPC: main posts {state, save}, blocks on Atomics.wait; worker writes action into SAB and notifies.
import { parentPort, workerData } from 'node:worker_threads';
import { createEnv } from '../game/headless/run.mjs';
import * as bot from '../bot/gateB.mjs';

const ia = new Int32Array(workerData.sab);    // [0]=flag, [1]=dir, [2]=fire, [3]=intent code, [4]=intent have, [5]=branch
const fa = new Float32Array(workerData.sab);  // [6]=decide ms, [7]=intent tx, [8]=intent ty（byte 24..35，避开 ia）

// 决策分支标签（与前端 BRANCH_LABEL 一一对应）
const TAG_CODES = ['idle', 'fallback', 'gateA', 'opening', 'nav', 'guardBody', 'guardBottom', 'guardSide', 'escape', 'hold', 'rollout', 'reactive'];
let ctx = null, latestSave = null;

parentPort.on('message', m => {
  try {
    if (m.type === 'init') {
      latestSave = null;
      const env = createEnv({ seed: m.seed });
      env.start(m.level);
      let _sim = null;
      ctx = {
        seed: m.seed, level: m.level, save: () => latestSave || env.save(),
        get sim() { return _sim || (_sim = createEnv({ seed: m.seed })); },
        // 选型进度：每评估一个候选就往主线程发一条（前端进度面板用）
        onProgress: p => { try { parentPort.postMessage({ type: 'progress', p }); } catch (e) {} },
      };
      const t0 = Date.now();
      bot.init(m.seed, ctx);
      parentPort.postMessage({ type: 'ready', initMs: Date.now() - t0 });
    } else if (m.type === 'decide') {
      latestSave = m.save;
      const t0 = process.hrtime.bigint();
      const a = bot.decide(m.state, ctx) || {};
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      ia[1] = Number.isInteger(a.dir) ? a.dir : -1;
      ia[2] = a.fire ? 1 : 0;
      fa[6] = ms;
      // AI 意向目标（baseAlert → 护基拦截对象；否则最近敌坦）
      let it = null;
      try { it = bot.aiIntent ? bot.aiIntent(m.state) : null; } catch (e) { it = null; }
      ia[3] = it ? (it.code | 0) : 0;
      ia[4] = it && it.have ? 1 : 0;
      fa[7] = it && Number.isFinite(it.tx) ? it.tx : -1;
      fa[8] = it && Number.isFinite(it.ty) ? it.ty : -1;
      const bi = TAG_CODES.indexOf(a.tag || 'idle');
      ia[5] = bi < 0 ? 0 : bi;
      Atomics.store(ia, 0, 1);
      Atomics.notify(ia, 0);
    }
  } catch (e) {
    parentPort.postMessage({ type: 'error', error: String((e && e.stack) || e) });
  }
});