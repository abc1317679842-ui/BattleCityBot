// Parallel full sweep: reuse completed per-level JSONs from eval/runs, run missing levels
// with a worker pool (one child process per level, N concurrent), aggregate same schema as sweep_all.
// node eval/sweep_parallel.mjs --bot bot/gateA.mjs --seeds 30 [--first-seed 1] [--workers 12] [--out eval/runs/sweep-all.json]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i === -1 ? d : process.argv[i + 1]; };
const bot = String(arg('bot', 'bot/gateA.mjs'));
const botBase = path.basename(bot);
const seeds = Number(arg('seeds', 30));
const firstSeed = Number(arg('first-seed', 1));
const workers = Number(arg('workers', Math.max(4, Math.min(12, os.cpus().length - 4))));
const outFile = path.resolve(ROOT, String(arg('out', 'eval/runs/sweep-all.json')));
const runsDir = path.join(ROOT, 'eval', 'runs');
const rowFrom = s => ({ level: s.level, passRate: s.passRate, clears: s.clears, breakdown: s.breakdown, meanKills: s.meanKills, meanFrames: s.meanFrames });

// 1) Reuse scan: only accept runs with identical protocol (bot/seeds/firstSeed/repeat/maxFrames).
const rows = new Map();
const reusedFiles = new Map();
for (const f of fs.readdirSync(runsDir)) {
  if (!f.startsWith(`eval-${botBase}-L`) || !f.endsWith('.json')) continue;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8'));
    const s = j.summary;
    if (!s || s.bot !== botBase || s.seeds !== seeds || s.firstSeed !== firstSeed || s.repeat !== 2 || s.maxFrames !== 30000) continue;
    const prev = reusedFiles.get(s.level);
    if (!prev || f > prev) { reusedFiles.set(s.level, f); rows.set(s.level, rowFrom(s)); }
  } catch { /* skip unreadable */ }
}
const missing = [];
for (let lv = 1; lv <= 35; lv++) if (!rows.has(lv)) missing.push(lv);
console.log(`cpus=${os.cpus().length} workers=${workers} reuse=${rows.size}/35 missing=[${missing.join(',')}]`);
for (const lv of [...rows.keys()].sort((a, b) => a - b)) {
  const r = rows.get(lv);
  console.log(`L${String(lv).padStart(2)} ${(r.passRate * 100).toFixed(0).padStart(3)}%  ${JSON.stringify(r.breakdown)}  kills=${r.meanKills.toFixed(1)}  [reused]`);
}

// 2) Worker pool over missing levels.
const t0 = Date.now();
if (missing.length) {
  await new Promise((resolve, reject) => {
    let idx = 0, active = 0, done = 0, failed = false;
    const pump = () => {
      while (!failed && active < workers && idx < missing.length) {
        const lv = missing[idx++]; active++;
        const child = spawn(process.execPath, [
          path.join(HERE, 'batch_eval.mjs'), '--bot', bot, '--level', String(lv),
          '--seeds', String(seeds), '--first-seed', String(firstSeed),
        ], { cwd: ROOT });
        let out = '', err = '';
        child.stdout.on('data', d => out += d);
        child.stderr.on('data', d => err += d);
        child.on('error', e => { failed = true; reject(e); });
        child.on('close', code => {
          active--;
          if (failed) return;
          if (code !== 0) { failed = true; reject(new Error(`L${lv} exit ${code}: ${err.slice(-2000)}`)); return; }
          try {
            const s = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
            rows.set(lv, rowFrom(s));
            done++;
            console.log(`L${String(lv).padStart(2)} ${(s.passRate * 100).toFixed(0).padStart(3)}%  ${JSON.stringify(s.breakdown)}  kills=${s.meanKills.toFixed(1)}  [${((Date.now() - t0) / 1000).toFixed(0)}s] (${done}/${missing.length})`);
          } catch (e) { failed = true; reject(e); return; }
          if (rows.size === 35) resolve(); else pump();
        });
      }
    };
    pump();
  });
}

// 3) Aggregate, same schema as sweep_all.mjs (+ workers/reused info).
const levels = [...rows.values()].sort((a, b) => a.level - b.level);
const pass80 = levels.filter(r => r.passRate >= 0.8).length;
const result = { bot, seeds, firstSeed, levels, pass80Count: pass80, totalLevels: 35, wallSec: Math.round((Date.now() - t0) / 1000), workers, reusedLevels: [...reusedFiles.keys()].sort((a, b) => a - b) };
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(`\n≥80% levels: ${pass80}/35  (target ≥25). saved ${outFile}`);