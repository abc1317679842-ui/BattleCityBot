#!/usr/bin/env node
/**
 * 回归护栏：把这些轮反复踩到的坑固化成断言，改完代码跑一遍，避免"修好又改回去"。
 * 用法：node tools/guards.mjs          （静态检查，秒级，不需要服务）
 *      node tools/guards.mjs --live    （额外检查 8765 服务的 /state 契约，只读，不打断对局）
 * 退出码：有 FAIL 则 1。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = process.argv.includes('--live');
const results = [];
const ok = (name, extra) => results.push({ ok: true, name, extra });
const bad = (name, extra) => results.push({ ok: false, name, extra });
const read = p => readFileSync(join(ROOT, p), 'utf8');

/* ── 1. 语法：所有 js / mjs ───────────────────────────────────────── */
function walk(dir, out = []) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) { if (!/^(dist|node_modules|\.git)$/.test(e.name)) walk(rel, out); }
    else if (/\.(mjs|cjs|js)$/.test(e.name)) out.push(rel);
  }
  return out;
}
{
  const files = ['frontend', 'server', 'bot', 'game', 'tools'].flatMap(d => existsSync(join(ROOT, d)) ? walk(d) : []);
  const offenders = [];
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) offenders.push(f + ': ' + (r.stderr || '').split('\n').slice(0, 2).join(' ').trim());
  }
  offenders.length ? bad('语法检查 (' + files.length + ' 个文件)', offenders.join(' | ')) : ok('语法检查 (' + files.length + ' 个文件)');
}

/* ── 2. index.html：id 唯一 + 关键 id 存在 ────────────────────────── */
{
  const html = read('frontend/index.html');
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
  const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
  dup.length ? bad('index.html id 唯一', '重复: ' + [...new Set(dup)].join(',')) : ok('index.html id 唯一 (' + ids.length + ' 个)');

  const required = ['selMask', 'selStage', 'selBar', 'selNowLb', 'selNowName', 'selNowIdx', 'selTick', 'selList',
    'selElapsed', 'selBest', 'selTip', 'titleCard', 'game', 'overlay', 'btnStart', 'btnPause', 'tl'];
  const missing = required.filter(id => !ids.includes(id));
  missing.length ? bad('选型/主界面关键 id 齐全', '缺: ' + missing.join(',')) : ok('选型/主界面关键 id 齐全 (' + required.length + ' 个)');
}

/* ── 3. 死写入：app.js 里 setText/setHtml/setWidth 的 id 必须存在 ──── */
{
  const app = read('frontend/app.js');
  const html = read('frontend/index.html');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const calls = [...app.matchAll(/set(?:Text|Html|Width|Class)\('([^']+)'(\s*\+\s*(?:i|idx|\d+))?/g)]
    .filter(m => !m[1].startsWith('~') && !/^[w.]/.test(m[1]))
    .map(m => m[2] ? m[1] + '0|' + m[1] + '1|' + m[1] + '2|' + m[1] + '3' : m[1])
    .flatMap(v => v.split('|'));
  const dead = [...new Set(calls)].filter(id => !ids.has(id) && !ids.has(id.split('.')[0]));
  dead.length ? bad('无死写入（setText 目标 id 都存在）', '目标不存在: ' + dead.join(',')) : ok('无死写入 (' + new Set(calls).size + ' 个 id 全部命中)');
}

/* ── 4. i18n：字典键不重复 ──────────────────────────────────────── */
{
  const i18 = read('frontend/i18n.js');
  const keys = [...i18.matchAll(/^\s{2,4}'([^']+)':/gm)].map(m => m[1]);
  const dup = keys.filter((v, i) => keys.indexOf(v) !== i);
  dup.length ? bad('i18n 字典键不重复', '重复: ' + [...new Set(dup)].join(' | ')) : ok('i18n 字典键不重复 (' + keys.length + ' 条)');
}

/* ── 5. 护盾：两帧必须同一 tile 组 + 形状固定 + 只画两次 ───────────── */
{
  const chr = read('frontend/chr.js');
  const app = read('frontend/app.js');
  const m1 = chr.match(/out\.sh1 = sprite16\(([^)]*)\)/);
  const m2 = chr.match(/out\.sh2 = sprite16\(([^)]*)\)/);
  if (!m1 || !m2) bad('护盾 sprite 定义存在', '未找到 out.sh1 / out.sh2');
  else if (m1[1].replace(/\s/g, '') !== m2[1].replace(/\s/g, ''))
    bad('护盾两帧同 tile 组（防"一会儿一个样"）', 'sh1=' + m1[1] + ' / sh2=' + m2[1]);
  else ok('护盾两帧同 tile 组 (' + m1[1] + ')');

  const draws = (app.match(/if \(e\.shieldTimer > 0\) drawShield\(c, e\);/g) || []).length;
  draws === 2 ? ok('护盾只在出生帧/正常帧各画一次') : bad('护盾绘制调用点唯一', '调用点 ' + draws + ' 个（应为 2）');

  const fn = app.match(/function drawShield\(c, e\) \{[\s\S]{0,400}?\n  \}/);
  const usesPix = fn && /shieldCanvas\(\)/.test(fn[0]) && /0\.55/.test(fn[0]) && !/shield1|SPR\[/.test(fn[0]);
  usesPix ? ok('护盾形状锁死在代码内（不读图集/素材，闪烁只改 alpha）')
    : bad('护盾绘制必须用代码内像素图', 'drawShield 不得再引用 shield1/SPR 素材');

  /* 位图本身做环形断言：16×16、中心 4×4 全空、外框四角空、四边有像素、左右上下镜像一致 */
  const pixSrc = app.match(/const SHIELD_PIX = \[([\s\S]*?)\];/);
  if (!pixSrc) bad('护盾像素图内联', '未找到 SHIELD_PIX');
  else {
    const rows = (pixSrc[1].match(/'[.#]{16}'/g) || []).map(s => s.slice(1, -1));
    let err = '';
    if (rows.length !== 16) err = '行数 ' + rows.length;
    else if (rows.some(r => r.length !== 16)) err = '存在非 16 列的行';
    else {
      let ring = 0, cen = 0, mir = 0;
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const v = rows[y][x] === '#' ? 1 : 0;
        ring += v;
        if (x >= 6 && x <= 9 && y >= 6 && y <= 9) cen += v;
      }
      for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) {
        if ((rows[y][x] === '#' ? 1 : 0) !== (rows[y][15 - x] === '#' ? 1 : 0)) mir++;
        if ((rows[y][x] === '#' ? 1 : 0) !== (rows[15 - y][x] === '#' ? 1 : 0)) mir++;
      }
      const corners = [[0, 0], [0, 15], [15, 0], [15, 15]].filter(([y, x]) => rows[y][x] === '#').length;
      if (cen !== 0) err = '中心 4×4 有 ' + cen + ' 个像素（应是空的）';
      else if (corners !== 0) err = '外框四角有 ' + corners + ' 个像素（缺口被填死了）';
      else if (mir !== 0) err = '左右/上下镜像不对称 ' + mir + ' 处';
      else if (ring < 24 || ring > 60) err = '环像素数 ' + ring + '（应 24–60）';
      if (err) bad('护盾是完整点环（中心空/四角空/四向对称）', err);
      else ok('护盾像素图：完整点环，' + ring + ' 像素，中心与四角全空、四向镜像一致');
    }
    if (rows.length !== 16 || rows.some(r => r.length !== 16)) bad('护盾像素图尺寸', '应为 16 行 × 16 列');
  }

  /* 前端脚本必须带版本参数，否则浏览器旧缓存会让屏幕和代码对不上 */
  {
    const html = read('frontend/index.html');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))(\?[^"]*)?"/g)];
    const noVer = refs.filter(m => !m[2] || !m[2].includes('v=')).map(m => m[1]);
    if (refs.length === 0) bad('前端脚本版本戳', '未找到 js/css 引用');
    else if (noVer.length) bad('前端脚本版本戳（防旧缓存导致"改了没变"）', noVer.join(', ') + ' 缺 ?v=');
    else ok('前端脚本带版本戳（' + refs.length + ' 个引用）');
  }
}

/* ── 6. 层级：选型遮罩必须压在标题卡之上 ────────────────────────── */
{
  const css = read('frontend/shell.css');
  const z = re => { const m = css.match(new RegExp(re + '[\\s\\S]{0,120}?z-index:\\s*(\\d+)')); return m ? +m[1] : 0; };
  const sel = z('\\.selMask\\s*\\{'), title = z('\\.titleCard\\s*\\{');
  sel > title ? ok('.selMask 层级 ' + sel + ' > .titleCard ' + title) : bad('.selMask 层级高于标题卡', 'selMask=' + sel + ' titleCard=' + title);
}

/* ── 7. 选型面板必备元素/字段 ──────────────────────────────────── */
{
  const app = read('frontend/app.js');
  const need = ['applySelProg', 'renderSel', 'updateSelMask', 'pct(', 'selTick', 'scrollIntoView'];
  const miss = need.filter(s => !app.includes(s));
  miss.length ? bad('选型面板实现完整', '缺: ' + miss.join(',')) : ok('选型面板实现完整（进度/心跳/滚动）');

  const css = read('frontend/shell.css');
  /\.selList[\s\S]{0,160}max-height/.test(css) ? ok('候选列表限高可滚动') : bad('候选列表限高可滚动', '缺 max-height');
}

/* ── 8. 中文文案不夹英文技术词（选型相关 key） ───────────────────── */
{
  const i18 = read('frontend/i18n.js');
  const badKeys = [...i18.matchAll(/^\s{2,4}'([^']+)':/gm)].map(m => m[1])
    .filter(k => /h\d\d|horizon|macro|powerup|anchor|navigation/.test(k));
  badKeys.length ? bad('中文词条不含英文技术词', badKeys.join(' | ')) : ok('中文词条不含英文技术词');
}

/* ── 9. AI 意向准星：半径不许随帧变化（会盖住护盾、看着像护盾在缩放） ── */
{
  const app = read('frontend/app.js');
  const seg = app.slice(app.indexOf('if (it && !shielded) {'), app.indexOf('if (!hudOn'));
  const bad1 = /Math\.sin\(now/.test(seg) || /pulse/.test(seg);
  const bad2 = !/nearSelf/.test(seg);
  const bad3 = !/if \(it && !shielded\)/.test(app);
  const bad4 = /raw\.intent|raw\.hud/.test(app);
  if (bad1 || bad2 || bad3 || bad4) bad('意向准星半径恒定且护盾期间不画', [bad1 && '半径随 sin 变化', bad2 && '未做贴近自机跳过', bad3 && '护盾期间未跳过整个意向块', bad4 && '叠加层开关仍被 localStorage 恢复'].filter(Boolean).join(' / '));
  else ok('意向准星半径恒定（' + (seg.match(/const r = (\d+)/) || [])[1] + 'px）、护盾期间整块不画、叠加层开关不持久化');
}

/* ── 9.5 战场浮字开关：设置里必须真的能关掉跳字（回退即 FAIL） ─────── */
{
  const app = read('frontend/app.js');
  const html = read('frontend/index.html');
  const i18 = read('frontend/i18n.js');
  const seg = app.slice(app.indexOf('function addPopup('), app.indexOf('function drawOverlay('));
  const checks = [
    ['开关默认开', /popup:\s*true/.test(app.slice(app.indexOf('const settings = {'), app.indexOf('const settings = {') + 200))],
    ['读设置恢复', /raw\.popup/.test(app)],
    ['面板复选同步', /optPopup/.test(app)],
    ['addPopup 内真实门控', /if \(!settings\.popup\) return;/.test(seg)],
    ['关掉时清空在空中的跳字', /popups\.length = 0/.test(app)],
    ['设置面板有该开关', /id="optPopup"/.test(html)],
    ['中英词条齐', /战场浮字（击毁提示 \/ 拾取提示）/.test(i18) && /Battlefield popups/.test(i18)],
  ];
  const miss = checks.filter(c => !c[1]).map(c => c[0]);
  miss.length ? bad('战场浮字开关可关', '缺: ' + miss.join(' / ')) : ok('战场浮字开关可关（默认开、可持久化、门控在 addPopup 内）');
}

/* ── 9.6 进页演示：固定第 1 关、自动开演、选型遮罩只在"用户已开局+有候选池"时出现 ── */
{
  const app = read('frontend/app.js');
  const html = read('frontend/index.html');
  const demo = app.slice(app.indexOf('const DEMO_SKIP'), app.indexOf('function syncAttract('));
  const selF = app.slice(app.indexOf('function updateSelMask('), app.indexOf('function updateSelMask(') + 400);
  // 演示跳开的弱关清单必须与 bot/gateB.mjs 的 WEAK_STAGES 完全一致，否则随机到弱关就会弹出选型面板
  const gbRaw = (read('bot/gateB.mjs').match(/WEAK_STAGES = new Set\(\[([^\]]+)\]\)/) || [])[1] || '';
  const gb = gbRaw.split(',').map(s => +s.trim()).filter(n => n > 0).sort((a, b) => a - b);
  const dmRaw = (demo.match(/DEMO_SKIP = \[([^\]]+)\]/) || [])[1] || '';
  const dm = dmRaw.split(',').map(s => +s.trim()).filter(n => n > 0).sort((a, b) => a - b);
  const sameSkip = gb.length > 0 && dm.length === gb.length && gb.every((v, i) => v === dm[i]);
  const checks = [
    ['演示跳关清单与 gateB 弱关一致', sameSkip],
    ['演示随机挑关（不固定第 1 关）', /1 \+ Math\.floor\(Math\.random\(\) \* 35\)/.test(demo)],
    ['演示不连播同一关', /c !== demoLevel/.test(demo)],
    ['进页首帧自动开演', /demoKick\(true\)/.test(app.slice(app.indexOf('function syncAttract('), app.indexOf('function syncAttract(') + 600))],
    ['演示跑完/被切关会拉回', /\(m\.level \| 0\) !== demoLevel/.test(app)],
    ['遮罩要求已开局且有候选池', /!userStarted \|\| !hasPool/.test(selF)],
    ['标题按钮默认第 1 关', html.includes('开始 · 第 1 关')],
    ['按钮文案跟随关卡', /tr\('开始 · 第 ' \+ lv \+ ' 关'\)/.test(app)],
    ['动态文案有英文正则', /开始 · 第 \(\\d\+\) 关/.test(read('frontend/i18n.js'))],
  ];
  const miss = checks.filter(c => !c[1]).map(c => c[0]);
  miss.length ? bad('进页演示与选型遮罩门控', '缺: ' + miss.join(' / '))
    : ok('进页随机演示（跳开 ' + dm.length + ' 个弱关，清单与 gateB 一致）、选型遮罩需已开局且有候选池');
}

/* ── 10. live：/state 契约（只读，不打断对局） ───────────────────── */
if (LIVE) {
  try {
    const s = await (await fetch('http://127.0.0.1:8765/state')).json();
    const keys = ['type', 'level', 'seed', 'running', 'selecting', 'selProg', 'selMs', 'initMs', 'decideMs'];
    const miss = keys.filter(k => !(k in s));
    miss.length ? bad('live: /state 顶层字段齐全', '缺: ' + miss.join(',')) : ok('live: /state 顶层字段齐全');
    if (s.selecting && s.selProg) {
      const p = s.selProg;
      const good = ['phase', 'n', 'all', 'done'].every(k => k in p);
      good ? ok('live: 选型累积态结构 (phase=' + p.phase + ' n=' + p.n + ' done=' + (p.done || []).length + ')')
        : bad('live: 选型累积态结构', '缺字段');
    } else ok('live: 当前未在选型（跳过累积态检查）');
    ok('live: 服务在跑 pid 未知，level=' + s.level + ' running=' + s.running);
  } catch (e) {
    bad('live: 8765 服务可达', String(e && e.message || e));
  }
}

/* ── 输出 ─────────────────────────────────────────────────────── */
let fails = 0;
for (const r of results) {
  if (!r.ok) fails++;
  console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '  → ' + r.extra : ''));
}
console.log('\n合计 ' + results.length + ' 项，' + (fails ? fails + ' 项 FAIL' : '全部 PASS'));
process.exit(fails ? 1 : 0);
