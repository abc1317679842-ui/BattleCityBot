// 生成 frontend/seeddata.js：35 关 × 30 种子（两批评测合并）
const fs = require('fs');
const path = require('path');
const RUNS = 'D:/BattleCityBot/eval/runs';
const sweep = JSON.parse(fs.readFileSync(path.join(RUNS, 'sweep-gateB-final-35.json'), 'utf8'));

const out = [];
for (const row of sweep.rows) {
  const batches = [row.first && row.first.file, row.second && row.second.file].filter(Boolean);
  const per = new Map();   // seed -> {ok, frames[], lives[]}
  for (const f of batches) {
    const p = path.join(RUNS, f);
    if (!fs.existsSync(p)) continue;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const r of j.results || []) {
      const s = r.seed | 0;
      if (!per.has(s)) per.set(s, { clear: 0, n: 0, frames: 0, lives: 0 });
      const o = per.get(s);
      o.n++; if (r.clear) o.clear++;
      o.frames += r.frames || 0;
      o.lives = Math.max(o.lives, r.lives || 0);
    }
  }
  const seeds = [];
  let pass = 0;
  for (const [s, o] of [...per.entries()].sort((a, b) => a[0] - b[0])) {
    const rate = o.n ? o.clear / o.n : 0;
    pass += rate;
    const win = o.clear > 0;
    seeds.push({ s, ok: win ? 1 : 0, f: win ? Math.round(o.frames / Math.max(1, o.n)) : 0, l: win ? o.lives : 0 });
  }
  const n = seeds.length || 1;
  out.push({ lv: row.level, weak: !!row.weak, pass: +(pass / n).toFixed(3), clears: row.first.clears, seeds });
}

const js = '/* 自动生成：gateB 30 种子 ×2 批评测汇总（eval/runs/sweep-gateB-final-35.json）\n' +
  ' * pass = 该关 30 个种子的平均通过率；seeds[i].ok = 该种子两批平均通关率（1=都过，0.5=过一批，0=都没过）\n' +
  ' * f = 平均帧数（60fps 折算秒）；l = 两条批里最多剩余命 */\n' +
  'window.BC_SEED = ' + JSON.stringify(out) + ';\n';
fs.writeFileSync('D:/BattleCityBot/frontend/seeddata.js', js, 'utf8');
console.log('levels=' + out.length + ' bytes=' + js.length);
console.log('sample L1 ' + JSON.stringify(out[0]).slice(0, 260));
console.log('passRange ' + Math.min(...out.map(o => o.pass)) + '..' + Math.max(...out.map(o => o.pass)));
