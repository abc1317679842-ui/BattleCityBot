// Reproducible full-game browser evaluation. Run with an isolated bridge and
// a CDP Chrome tab. The bridge may have a JEV key or use local fallback.
import WebSocket from 'ws';

const cdpPort = Number(process.env.CDP_PORT || 63455);
const gamePort = Number(process.env.GAME_PORT || 18006);
const runs = Number(process.env.BATTLE_RUNS || 5);
const seconds = Number(process.env.BATTLE_SECONDS || 180);
const firstSeed = Number(process.env.BATTLE_SEED || 1);
const startStage = Number(process.env.BATTLE_STAGE || 1);
const pollMs = Number(process.env.BATTLE_POLL_MS || 10000);
const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
const target = targets.find(t => t.url.startsWith(`http://127.0.0.1:${gamePort}/`));
if (!target) throw new Error(`No game tab on port ${gamePort}`);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
let nextId = 0;
const pending = new Map();
ws.on('message', raw => {
  const message = JSON.parse(raw);
  if (!message.id || !pending.has(message.id)) return;
  pending.get(message.id)(message);
  pending.delete(message.id);
});
const call = (method, params = {}) => new Promise(resolve => {
  const id = ++nextId;
  pending.set(id, resolve);
  ws.send(JSON.stringify({ id, method, params }));
});

await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  let seed = Number(new URLSearchParams(location.search).get('seed')) || 1;
  Math.random = () => {
    seed += 0x6D2B79F5;
    let value = seed;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
})()` });

const results = [];
try {
  for (let run = 0; run < runs; run++) {
    const seed = firstSeed + run;
    await call('Page.navigate', { url: `http://127.0.0.1:${gamePort}/?ai=1&seed=${seed}` });
    await new Promise(resolve => setTimeout(resolve, 2500));
    if (startStage > 1)
      await call('Runtime.evaluate', { expression: `initLevel(${startStage - 1}); gamePhase = 'play'` });
    await call('Runtime.evaluate', { expression: `(() => {
      window.__battleEval = { shots: [0, 0, 0, 0], playerHits: 0, baseHits: 0 };
      const ui = window.BattleCityDecisionUI;
      if (ui?.onEffect) {
        const original = ui.onEffect;
        ui.onEffect = effect => {
          if (effect.effect === 'fire' && effect.fired && effect.direction >= 0)
            window.__battleEval.shots[effect.direction]++;
          if (effect.effect === 'player_hit') window.__battleEval.playerHits++;
          if (effect.effect === 'eagle_hit') window.__battleEval.baseHits++;
          original(effect);
        };
      }
      return true;
    })()`, returnByValue: true });
    let maxStage = startStage;
    let firstClearAt = null;
    let last = null;
    for (let elapsedMs = pollMs; elapsedMs <= seconds * 1000; elapsedMs += pollMs) {
      await new Promise(resolve => setTimeout(resolve, pollMs));
      const response = await call('Runtime.evaluate', { expression: `JSON.stringify({
        phase:gamePhase,stage:stageIdx+1,frame:frameCount,base:eagleAlive,
        score:p1Score,lives:p1Lives,remaining:enemiesLeft+activeEnemyCount,
        self:entities?.[0]&&{x:entities[0].x,y:entities[0].y},
        telemetry:window.__battleEval
      })`, returnByValue: true });
      last = JSON.parse(response.result.result.value);
      maxStage = Math.max(maxStage, last.stage);
      if (maxStage > startStage && firstClearAt == null) firstClearAt = elapsedMs / 1000;
      if (elapsedMs % 30000 === 0 || !last.base || maxStage > startStage)
        console.log(JSON.stringify({ seed, elapsed: elapsedMs / 1000, ...last }));
      if (!last.base || last.phase === 'gameover' || last.phase === 'gameover_tally' ||
          last.phase === 'title' && last.frame > 300 ||
          process.env.BATTLE_STOP_ON_CLEAR === '1' && maxStage > startStage) break;
    }
    const result = { seed, startStage, stageClear: maxStage > startStage, maxStage,
      firstClearAt, ...last };
    results.push(result);
    console.log(`run=${JSON.stringify(result)}`);
  }
} finally {
  ws.close();
}
const wins = results.filter(result => result.stageClear).length;
console.log(`summary=${JSON.stringify({ runs: results.length, startStage, stageClears: wins,
  stageWinRate: wins / results.length,
  meanScore: Math.round(results.reduce((sum, result) => sum + result.score, 0) / results.length),
  seeds: results.map(result => result.seed) })}`);
