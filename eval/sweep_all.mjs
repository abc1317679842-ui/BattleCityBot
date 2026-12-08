// Full acceptance sweep: all 35 levels × N seeds with a given bot, aggregate table.
// node eval/sweep_all.mjs --bot bot/gateA.mjs --seeds 30 [--first-seed 1] [--out eval/runs/sweep-all.json]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i === -1 ? d : process.argv[i + 1]; };
const bot = String(arg('bot', 'bot/gateA.mjs'));
const seeds = Number(arg('seeds', 30));
const firstSeed = Number(arg('first-seed', 1));
const outFile = path.resolve(ROOT, String(arg('out', 'eval/runs/sweep-all.json')));
const rows = [];
const t0 = Date.now();
for (let level = 1; level <= 35; level++) {
  const out = execFileSync(process.execPath, [
    path.join(HERE, 'batch_eval.mjs'), '--bot', bot, '--level', String(level),
    '--seeds', String(seeds), '--first-seed', String(firstSeed),
  ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const summary = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  rows.push({ level, passRate: summary.passRate, clears: summary.clears, breakdown: summary.breakdown, meanKills: summary.meanKills, meanFrames: summary.meanFrames });
  const pct = (summary.passRate * 100).toFixed(0);
  console.log(`L${String(level).padStart(2)} ${pct.padStart(3)}%  ${JSON.stringify(summary.breakdown)}  kills=${summary.meanKills.toFixed(1)}  [${((Date.now() - t0) / 1000).toFixed(0)}s]`);
}
const pass80 = rows.filter(r => r.passRate >= 0.8).length;
const result = { bot, seeds, firstSeed, levels: rows, pass80Count: pass80, totalLevels: 35, wallSec: Math.round((Date.now() - t0) / 1000) };
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(`\n≥80% levels: ${pass80}/35  (target ≥25). saved ${outFile}`);