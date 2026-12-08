// Diagnostic: play one seed with a bot, dump per-decision trace + death context.
// node game/tests/diag.mjs --bot bot/fsm.mjs --level 1 --seed 1 [--tail 40]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createEnv } from '../headless/run.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i === -1 ? d : process.argv[i + 1]; };
const bot = await import(pathToFileURL(path.resolve(ROOT, String(arg('bot', 'bot/fsm.mjs')))).href);
const level = Number(arg('level', 1)), seed = Number(arg('seed', 1)), tail = Number(arg('tail', 40));
const env = createEnv({ seed }); env.start(level);
let _sim = null;
const ctx = { seed, level, save: () => env.save(), get sim() { return _sim || (_sim = createEnv({ seed })); } };
if (bot.init) bot.init(seed, ctx);
const trace = [];
let frames = 0, outcome = 'timeout';
while (frames < 30000) {
  const st = env.state();
  const a = bot.decide(st, ctx) || {};
  const rec = {
    f: st.frame, dir: a.dir, fire: !!a.fire,
    me: st.self && [st.self.x, st.self.y, st.self.dir, st.self.shieldTimer],
    en: (st.enemies || []).filter(e => e && e.alive).map(e => [e.x, e.y, e.dir, e.type]),
    bu: (st.bullets || []).map(b => [b.owner, b.dir, b.x, b.y]),
    eagle: st.eagleAlive, lives: st.players.lives, kills: st.killCounts.reduce((x, y) => x + y, 0),
    left: st.enemiesLeft,
    debug: bot.debugState ? bot.debugState(st) : undefined,
  };
  trace.push(rec);
  env.act(Number.isInteger(a.dir) ? a.dir : -1, !!a.fire, 2); frames += 2;
  const s = env.state();
  if (s.phase !== 'play') { outcome = (s.phase === 'clear' || s.phase === 'victory') ? 'clear' : 'phase:' + s.phase; break; }
  if (!s.eagleAlive) { outcome = 'base_destroyed'; break; }
  if (s.players.lives < 0) { outcome = 'lives_exhausted'; break; }
}
const out = path.join(ROOT, 'eval', 'runs', `diag-${path.basename(String(arg('bot', 'fsm')), '.mjs')}-L${level}-s${seed}.jsonl`);
fs.writeFileSync(out, trace.map(r => JSON.stringify(r)).join('\n') + '\n');
console.log(`seed=${seed} outcome=${outcome} frames=${frames} decisions=${trace.length} kills=${trace[trace.length - 1].kills}`);
console.log('--- last ' + tail + ' decisions ---');
for (const r of trace.slice(-tail)) console.log(JSON.stringify(r));
console.log('saved ' + out);