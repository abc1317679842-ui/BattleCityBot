// BattleCityBot — Gate 0 smoke tests. Run: node game/tests/smoke_test.mjs
// T1 env creation · T2 35 levels load · T3 determinism (same seed, byte-identical)
// T4 seed sensitivity (per-entity coords, NOT aggregates) · T5 aiState fields
// T6 save/load round-trip incl. RNG · T7 throughput
import { createEnv } from '../headless/run.mjs';

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
}
// Independent deterministic action source (NOT the game RNG).
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function randomActions(r) { return { dir: Math.floor(r() * 5) - 1, fire: r() < 0.3 }; }

// T1
let env;
try { env = createEnv({ seed: 42 }); env.start(1); check('T1 env creation', true); }
catch (e) { check('T1 env creation', false, e.stack); process.exit(1); }

// T2
{
  let ok = true, bad = [];
  for (let lv = 1; lv <= 35; lv++) {
    const e = createEnv({ seed: 1 }); e.start(lv);
    const s = e.state();
    if (!s.grid || s.grid.length !== 13 || s.grid[0].length !== 13 ||
        s.enemiesLeft !== 20 || s.phase !== 'play' || !s.eagleAlive || s.stage !== lv) { ok = false; bad.push(lv); }
  }
  check('T2 35 levels load', ok, JSON.stringify(bad));
}

// T3 determinism: two envs, same seed, identical action stream → byte-identical states
{
  const a = createEnv({ seed: 42 }); a.start(1);
  const b = createEnv({ seed: 42 }); b.start(1);
  const ra = lcg(7), rb = lcg(7);
  let ok = true, firstDiff = -1;
  for (let i = 0; i < 300; i++) {
    const aa = randomActions(ra), bb = randomActions(rb);
    a.act(aa.dir, aa.fire, 2); b.act(bb.dir, bb.fire, 2);
    if (JSON.stringify(a.state()) !== JSON.stringify(b.state())) { ok = false; firstDiff = i; break; }
  }
  check('T3 determinism 300 decisions', ok, `firstDiff=${firstDiff}`);
}

// T4 seed sensitivity: different seed, same actions → enemy coords must diverge
{
  const a = createEnv({ seed: 42 }); a.start(1);
  const c = createEnv({ seed: 43 }); c.start(1);
  const ra = lcg(7), rc = lcg(7);
  let diverged = false, at = -1;
  for (let i = 0; i < 300 && !diverged; i++) {
    const aa = randomActions(ra), cc = randomActions(rc);
    a.act(aa.dir, aa.fire, 2); c.act(cc.dir, cc.fire, 2);
    const sa = a.state(), sc = c.state();
    if (JSON.stringify(sa.enemies.map(e => e && [e.x, e.y, e.dir])) !== JSON.stringify(sc.enemies.map(e => e && [e.x, e.y, e.dir]))) { diverged = true; at = i; }
  }
  check('T4 seed sensitivity (entity coords)', diverged, `no divergence in 300 decisions`);
  if (diverged) console.log(`  diverged at decision ${at}`);
}

// T5 aiState fields
{
  const s = env.state();
  const need = ['phase', 'stage', 'frame', 'players', 'eagleAlive', 'enemiesLeft', 'activeEnemyCount',
    'powerUp', 'eagle', 'self', 'canFire', 'legalDirections', 'enemies', 'bullets', 'grid', 'brickBits', 'killCounts'];
  const missing = need.filter(k => !(k in s));
  check('T5 aiState fields', missing.length === 0, JSON.stringify(missing));
}

// T6 save/load round-trip incl. RNG state
{
  const a = createEnv({ seed: 99 }); a.start(1);
  const ra = lcg(13);
  for (let i = 0; i < 100; i++) { const x = randomActions(ra); a.act(x.dir, x.fire, 2); }
  const snap = a.save();
  const ra2 = lcg(13); for (let i = 0; i < 100; i++) randomActions(ra2); // align action stream
  const futureA = [];
  for (let i = 0; i < 50; i++) { const x = randomActions(ra2); a.act(x.dir, x.fire, 2); futureA.push(JSON.stringify(a.state())); }
  const b = createEnv({ seed: 99 }); b.start(1);
  const rb = lcg(13); for (let i = 0; i < 100; i++) { const x = randomActions(rb); b.act(x.dir, x.fire, 2); }
  b.load(JSON.parse(JSON.stringify(snap)));
  let ok = true, at = -1;
  for (let i = 0; i < 50; i++) {
    const x = randomActions(rb); b.act(x.dir, x.fire, 2);
    if (JSON.stringify(b.state()) !== futureA[i]) { ok = false; at = i; break; }
  }
  check('T6 save/load round-trip + RNG', ok, `firstDiff=${at}`);
}

// T7 throughput (raw physics frames, noop input)
{
  const e = createEnv({ seed: 1 }); e.start(1);
  const N = 30000;
  const t0 = process.hrtime.bigint();
  e.step(N);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const fps = Math.round(N / (ms / 1000));
  check('T7 throughput >= 5000 fps', fps >= 5000, `${fps} fps`);
  console.log(`  throughput: ${fps} frames/s (${ms.toFixed(1)} ms for ${N} frames)`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);