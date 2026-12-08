/* ═══════════════════════════════════════════════════════════════
   i18n.js — 中英双语（UI 文案表 + 运行时替换）
   用法：
     I18N.tr(s)      把一条中文串翻成当前语言（无命中返回原串）
     I18N.trHtml(h)  把一段 HTML 里的中文串替换（用于 setHtml）
     I18N.sweep()    扫一遍 DOM，把残留中文的文本节点/属性替换（初始化与切语言时调用）
     I18N.setLang(l) 切换 'zh' | 'en'，持久化到 localStorage，触发 onchange
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── 精确词条：中文原文 → 英文 ───────────────────────────── */
  const D = {
    // 顶栏
    '战役': 'Campaign', '关': 'stages', '开始': 'START', '暂停': 'PAUSE', '重开本关': 'RE-STAGE',
    '设置': 'SETTINGS', '音量': 'VOL', '静音': 'MUTE', '取消静音': 'UNMUTE',
    // 战场叠加
    '基地告急': 'BASE ALERT', '策略选型中': 'SELECTING STRATEGY', '后台计算中…': 'computing…',
    '正在评估': 'evaluating', '评估中…': 'running…', '待评估': 'pending', '已选定': 'picked',
    '超时': 'timeout', '命耗尽': 'lives out', '跳过': 'skipped',
    '开始 · AI 托管第 1 关': 'START · AI plays stage 1', '选择关卡 / 改种子…': 'Pick stage / seed…',
    '点开始进入战局；关卡与种子在设置里改': 'Press START; stage & seed are in SETTINGS',
    '背景是自动演示（随机挑关、跳过弱关、随机种子）；点开始进入你的战局，关卡与种子在设置里改':
      'Background = auto demo (random non-weak stage, random seed); press START to play your own match; stage & seed are in SETTINGS',
    // 图例
    '图例': 'LEGEND', '护盾': 'Shield', '短时间内免疫子弹': 'Shell immunity',
    '定时': 'Clock', '冻结全部敌坦': 'Freeze enemies', '加固': 'Wall', '基地砖墙变钢墙': 'Base brick → steel',
    '火力': 'Power', '火力升 1 级': 'Weapon +1 level', '手雷': 'Grenade', '全灭在场敌坦': 'Wipe all enemies',
    '命数 +1': 'Life +1',
    // 战况卡
    '战况': 'STATUS', 'SSE 已连接': 'SSE connected', '已结束': 'ended', '基地被毁': 'base destroyed',
    '关卡': 'Stage', '命数': 'Lives', '备用': 'reserve', '击杀': 'Kills', '在场': 'active', '死亡': 'Deaths',
    '次数': 'times', '剩余敌坦': 'Tanks left', '未出场+在场': 'pending + active', '得分': 'Score', '当前': 'now',
    '用时': 'Elapsed', '本次': 'this stage', '自机火力': 'Player power', '场上道具': 'Field item',
    '击杀分型合计': 'Kills by type', '战役进度': 'Progress', '· 已通关': '· cleared',
    // 决策卡
    'AI 本帧决策': 'AI DECISION', '方向 / 开火 / 耗时 / 决策来源': 'dir / fire / cost / source',
    '上': 'UP', '下': 'DOWN', '左': 'LEFT', '右': 'RIGHT', '停': 'STOP', '移动': 'MOVE', '开火': 'FIRE',
    '是': 'yes', '否': 'no', '弹道空闲': 'Line clear', 'ms / 单帧决策': 'ms / per decision',
    '占 60fps 预算（16.7ms）': 'of 60fps budget (16.7ms)', '实时倍速': 'Realtime speed',
    '本关平均决策': 'Stage average', '最近 60 次决策耗时 · 绿≤16.7ms 黄≤25 红>25':
      'Last 60 decisions · green≤16.7ms yellow≤25 red>25',
    '决策来源': 'Source', 'AI 意向': 'Intent', '意向目标': 'Target',
    '移动指令流 · 最近 16 格（每格 4 帧 ≈ 1 秒，格顶红条=该格内开过火）':
      'Move stream · last 16 cells (4f≈1s; top red = fired)',
    '▲上': '▲UP', '◀左': '◀LEFT', '▼下': '▼DOWN', '▶右': '▶RIGHT', '▬停': '▬STOP', '▁红条=开火': '▁red = fired',
    // 决策分支（与 bot_worker TAG_CODES 对应）
    '待机（非对战帧）': 'idle (non-combat frame)', '兜底': 'fallback', '基础 FSM': 'base FSM',
    '开局固定路线': 'opening route', '寻路推进': 'path advance', '守基地正面': 'guard base front',
    '守底部走廊': 'guard bottom corridor', '守侧翼': 'guard flank', '脱困闪避': 'unstick dodge',
    '方向保持': 'hold direction', '滚动模拟打分': 'rolling rollout score', '反应式追击': 'reactive chase',
    // 意图
    '护基 · 拦敌弹': 'guard base · intercept shell', '护基 · 拦贴基敌坦': 'guard base · block close tank',
    '清图 · 最近敌坦': 'clear map · nearest tank', '拦敌弹': 'intercept shell', '拦贴基坦': 'block close tank',
    '清图目标': 'clear target', '在飞敌弹': 'incoming shell', '贴基敌坦': 'close tank', '敌坦': 'enemy tank',
    'AI 意向 · ': 'AI intent · ',
    // 告急
    '敌弹已进入基地走廊': 'enemy shell in base corridor',
    // 时间回看
    '时间回看': 'TIMELINE', '实时': 'live', '回到实时': 'Back to live', '拖到左侧回看最近 8 秒': 'Drag left to rewind last 8s',
    // 敌情
    '最近击毁': 'Last kill', '最近受击': 'Last hit', '最近拾取': 'Last pickup',
    '‹ 上一帧': '‹ prev', '下一帧 ›': 'next ›', '回看帧': 'Frame', '距实时': 'Behind live',
    '命数 / 击杀': 'Lives / kills', '剩余敌坦': 'Tanks left',
    '本次战局记录 · 点关回退': 'Run record · click to rewind',
    '敌情明细': 'ENEMY CONTACTS', '同屏最多 4 台 · 空位留行不塌': 'max 4 on screen · empty rows stay',
    '型号 · 特征': 'Type · trait', '距自机': 'to player', '距基地': 'to base', '空位': 'Empty',
    '空位 · 无在场敌坦': 'Empty · no tank', '最近敌距': 'Nearest enemy', '敌弹 ETA': 'Shell ETA',
    '自机 → 基地': 'Player → base', '敌坦 → 基地': 'Enemy → base',
    // 敌坦四型
    '普通型': 'Basic', '快速型': 'Fast', '火力型': 'Power', '装甲型': 'Armor',
    '速度 1× · 1 发': 'speed 1× · 1 shell', '速度 2× · 1 发': 'speed 2× · 1 shell',
    '弹速 2× · 1 发': 'shell 2× · 1 shell', '装甲 4 发': 'armor 4 hits',
    '基础型号，移动与弹速都是标准值': 'Baseline tank; standard move and shell speed',
    '移动速度约为普通的 2 倍（同一发子弹即可击毁）': 'Moves ~2× faster than Basic (still one shell to kill)',
    '子弹飞行速度约为普通的 2 倍（同一发击毁）': 'Shells fly ~2× faster than Basic (one shell to kill)',
    '需连续命中 4 发才击毁，装甲值随命中的每一发递减': 'Needs 4 consecutive hits; armor drops by one per hit',
    '基础型号，移动与弹速都是标准值；': 'Baseline tank; standard move and shell speed; ',
    // 事件流
    '事件流': 'EVENT LOG', '带帧号': 'with frame no.',
    '看板就绪：设置里选关开始；快捷键 空格/R/N': 'Board ready: pick a stage in SETTINGS; hotkeys Space/R/N',
    'AI 策略选型中（后台计算，实时循环不中断）…': 'AI selecting strategy (background, loop keeps running)…',
    '已暂停': 'Paused', '继续运行': 'Resumed', '继续': 'RESUME',
    // 得分曲线 / 记录
    '得分曲线': 'SCORE CURVE', '本关 · 实时': 'this stage · live', '战役记录': 'CAMPAIGN LOG', '上限 35 条': 'up to 35 rows',
    '种子': 'Seed', '结果': 'Result', '通关': 'Cleared', '合计': 'Total', '关 · 通关': 'stages · cleared',
    '暂无记录': 'no records yet', '清空记录': 'Clear log',
    // 结算
    '本关结算': 'STAGE RESULT', '击杀分型：': 'Kills by type: ', '拾取道具：无': 'Pickups: none', '拾取道具（': 'Pickups (',
    '本次战役记录': 'Campaign runs', '条 · 已通': 'runs · cleared',
    // 设置
    '对局控制': 'MATCH CONTROL', '随机种子': 'Random seed', '上一关': 'Prev stage', '下一关': 'Next stage',
    '从第 1 关开始': 'Start from stage 1',
    '选择关卡 · 括号内为 60 组评测的平均通过率': 'Select stage · brackets show average pass rate over 60 runs',
    '选择种子': 'Select seed',
    '数据来自 gateB 评测：每关两批各 30 个种子（1–30 / 101–130），共 60 组。✔ 通关 · ✘ 该种子未通关；秒数为通关耗时（失败的显示 —）':
      'Data from gateB evaluation: two batches of 30 seeds per stage (1–30 / 101–130), 60 runs total. ✔ cleared · ✘ failed; seconds = clear time (— when failed)',
    '连续闯关（通关后自动进下一关）': 'Auto-advance to next stage after a clear',
    '声音与视觉': 'SOUND & VISUALS',
    '音效（原版 ROM 序列，NES APU 还原）': 'SFX (original ROM sequences, NES APU emulation)',
    '关卡开场曲（原版 ROM 序列，非循环）': 'Stage jingle (original ROM sequence, non-looping)',
    '主音量': 'Master volume', '主音量：滑块拉到 0 即静音': 'Master volume: drag to 0 to mute',
    'AI 视觉叠加（标记框 / 弹道）': 'AI overlay (boxes / trajectory)',
    'AI 意向标注（战场准星 / 虚线 / 目标物）': 'Intent markers (reticle / dashed line / target)',
    '视口装饰（角标 / 告急边框）': 'Viewport decor (corners / alert frame)',
    '战场浮字（击毁提示 / 拾取提示）': 'Battlefield popups (kills / pickups)',
    '数据卡显隐': 'PANEL VISIBILITY', '战况': 'STATUS', '决策检查器': 'Decision inspector',
    '调试指标（原战术地图卡 12 项）': 'DEBUG METRICS',
    '阶段': 'Phase', '战斗中': 'in battle', '帧': 'Frame', '决策': 'Decide', '待刷': 'Pending',
    '标题': 'title', '幕间': 'curtain', '选关': 'select', '开局': 'start', '过关': 'clear', '结算': 'tally',
    '游戏结束': 'game over', '全通': 'all cleared', '编辑': 'edit',
    '命尽': 'lives out', '超时': 'timeout', '机器人错误': 'bot error', '中断': 'aborted',
    '重置通关标记': 'Reset cleared flags',
    '空格 暂停/继续 · R 重开本关 · N 下一关': 'Space pause/resume · R restart · N next',
    '空格快捷键': 'Space hotkey', 'R 快捷键': 'R hotkey', '关闭': 'Close', '×': '×',
    '按设置里的关卡/种子开始': 'Start with the stage/seed in SETTINGS',
    '点击关卡号直接开始该关（沿用当前种子）': 'Click a stage number to start it with the current seed',
    '移动速度约为普通的 2 倍': 'Moves ~2× faster than Basic',
    '子弹飞行速度约为普通的 2 倍': 'Shells fly ~2× faster than Basic',
    '需连续命中 4 发才击毁': 'Needs 4 consecutive hits',
    '击毁': 'Destroyed', '拾取道具': 'Pickup', '执行 + 开火': 'run + fire', '执行': 'run',
    '运行中': 'running', '进行中': 'in progress', '待命': 'standby', '未通关': 'failed',
    '弱关 · ': 'weak stage · ', '无评测数据': 'no eval data', '选中': 'selected',
    '未开局': 'not started',
    '本次对局还未开始 · 点上方「开始」': 'No match yet · press Start above',
    '候选＝同一关的多套策略参数，逐个从开局完整模拟 · 任一套通关就停（第一个通关的通常即最优）· 没通关的跑到 3 万帧上限（约 8 分 20 秒游戏时间）后计时':
      'candidates = several strategy parameter sets for this stage, each simulated from the very start · stops as soon as one clears (a clear is already the top score) · non-clearing ones run until the 30000-frame cap (≈8m20s of gameplay)',
    '前瞻＝往前模拟多少帧再决策 · 宏观＝按整条路线规划 · 道具优先 / 锚分＝评分时更看重道具或守点位置':
      'horizon = frames simulated ahead before deciding · macro = plan the whole route · powerup / anchor = score weights for items or hold positions',
    '道具': 'item', '锚分': 'anchor', '拾取': 'pickup',
  };

  /* ── 模板：正则 → 英文（长模式优先）───────────────────────── */
  const TPL = [
    [/^已等 ([\d.]+)s$/, m => `waiting ${m[1]}s`],
    [/^最优 · (.+) · ([\d.]+)s$/, m => `best · ${tr(m[1])} · ${m[2]}s`],
    [/^(通关|超时|基地被毁|命耗尽) · ([\d.]+)s · (\d+) 击杀$/, m => `${tr(m[1])} · ${m[2]}s · ${m[3]} kills`],
    [/^第 (\d+) 关 · 选择种子（本关 60 组平均通过 (\d+)%）$/, m => `Stage ${m[1]} · select seed (60 runs avg ${m[2]}%)`],
    [/^(普通型|快速型|火力型|装甲型)：(.+)；当前剩余装甲 (\d+)\/4；距自机 (.+)px，距基地 (.+)px$/,
      m => `${tr(m[1])}: ${tr(m[2])}; armor ${m[3]}/4 left; ${m[4]}px from player, ${m[5]}px from base`],
    [/^第 (\d+) 关通关 → 自动进入下一关$/, m => `Stage ${m[1]} cleared → next stage automatically`],
    [/^第 (\d+) 关通关 → 停在结算$/, m => `Stage ${m[1]} cleared → stopping at result`],
    [/^第 (\d+) 关通关，35 关全部完成$/, m => `Stage ${m[1]} cleared — all 35 stages done`],
    [/^第 (\d+) 关通关$/, m => `Stage ${m[1]} cleared`],
    [/^连续闯关已关：停在第 (\d+) 关结算$/, m => `Auto-advance off: stopping at stage ${m[1]} result`],
    [/^随机种子 → (\d+)（第 (\d+) 关评测集）$/, m => `Random seed → ${m[1]} (stage ${m[2]} eval set)`],
    [/^回看 · 缓冲第 (\d+) \/ (\d+) 帧$/, m => `replay · buffer ${m[1]}/${m[2]} frames`],
    [/^第 (\d+) 关 · 已等 ([\d.]+)s (.+)$/, m => `Stage ${m[1]} · waiting ${m[2]}s ${tr(m[3])}`],
    [/^第 (\d+) 关 · 已等 ([\d.]+)s$/, m => `Stage ${m[1]} · waiting ${m[2]}s`],
    [/^（弱关选型较慢，约 40–90s）$/, () => '(weak stage: selection may take 40–90s)'],
    [/^进入第 (\d+) 关（种子 (\d+)）$/, m => `Entering stage ${m[1]} (seed ${m[2]})`],
    [/^第 (\d+) 关 · 种子 (\d+)$/, m => `Stage ${m[1]} · Seed ${m[2]}`],
    [/^第 (\d+) 关（点击开始，沿用当前种子）$/, m => `Stage ${m[1]} (click to start, current seed)`],
    [/^第 (\d+) 关 · 已打 (\d+) 关$/, m => `Stage ${m[1]} · ${m[2]} stages played`],
    [/^种子 (\d+) · ([\d.]+)s · (\d+) 杀 · (\d+) 分$/, m => `Seed ${m[1]} · ${m[2]}s · ${m[3]} kills · ${m[4]} pts`],
    [/^种子 (\d+)$/, m => `Seed ${m[1]}`],
    [/^第 (\d+) 关$/, m => `Stage ${m[1]}`],
    [/^第 (\d+) 关结束：(.+)$/, m => `Stage ${m[1]} ended: ${tr(m[2])}`],
    [/^开始：关 (\d+) 种子 (\d+)$/, m => `Start: stage ${m[1]} seed ${m[2]}`],
    [/^策略选型完成（([\d.]+)s），开局$/, m => `Strategy selected (${m[1]}s), launching`],
    [/^弱关 · (\d+) 种子平均通过 (\d+)%$/, m => `weak stage · ${m[1]} seeds avg ${m[2]}%`],
    [/^(\d+) 种子平均通过 (\d+)%$/, m => `${m[1]} seeds avg ${m[2]}%`],
    [/^批次 ([AB]) · 种子 (\d+)–(\d+)$/, m => `Batch ${m[1]} · seeds ${m[2]}–${m[3]}`],
    [/^余命 (\d+)$/, m => `Lives ${m[1]}`],
    [/^(\d+) 帧$/, m => `${m[1]} frames`],
    [/^30 种子平均通过 (.+)$/, m => `30 seeds avg ${m[1]}`],
    [/^帧 (\d+)$/, m => `Frame ${m[1]}`],
    [/^合计 (\d+) 关 · 通关 (\d+)$/, m => `${m[1]} stages · cleared ${m[2]}`],
    [/^(\d+) 条 · 已通 (\d+)$/, m => `${m[1]} runs · cleared ${m[2]}`],
    [/^本次战役记录 (\d+) 条 · 已通 (\d+) 关$/, m => `${m[1]} campaign runs · ${m[2]} stages cleared`],
    [/^· 已通关 (\d+) 关$/, m => `· cleared ${m[1]} stages`],
    [/^敌坦贴近基地 (\d+)px$/, m => `Enemy tank ${m[1]}px from base`],
    [/^(在飞敌弹|贴基敌坦|敌坦|清图目标|拦敌弹|拦贴基坦) @\((-?\d+),(-?\d+)\)(?: · (\d+)px)?$/,
      m => `${tr(m[1])} @(${m[2]},${m[3]})${m[4] ? ' · ' + m[4] + 'px' : ''}`],
    [/^(普通型|快速型|火力型|装甲型|护盾|定时|加固|火力|手雷) · (.+)（剩 (\d+)\/(\d+)）$/,
      m => `${tr(m[1])} · ${tr(m[2])} (${m[3]}/${m[4]} left)`],
    [/^(普通型|快速型|火力型|装甲型|护盾|定时|加固|火力|手雷|1UP) · (.+)$/, m => `${tr(m[1])} · ${tr(m[2])}`],
    [/^第 (.+) 关 · 种子 (.+)$/, m => `Stage ${m[1]} · Seed ${m[2]}`],
    [/^开始 · 第 (\d+) 关$/, m => `START · STAGE ${m[1]}`],
    [/^演示中 · 第 (\d+) 关$/, m => `DEMO · STAGE ${m[1]}`],
    [/^拾取道具：(.+)$/, m => `Pickup: ${tr(m[1])}`],
    [/^(普通型|快速型|火力型|装甲型)：(.+)；距自机 (\d+)px，距基地 (\d+)px$/,
      m => `${tr(m[1])}: ${tr(m[2])}; ${m[3]}px from player, ${m[4]}px from base`],
    [/^击毁 (普通型|快速型|火力型|装甲型) 敌坦 ×(\d+)$/, m => `Destroyed ${tr(m[1])} ×${m[2]}`],
    [/^拾取道具（(\d+)）：(.+)$/, m => `Pickups (${m[1]}): ${m[2].split('、').map(tr).join(', ')}`],
    [/^(\d+) 型$/, m => `Type ${m[1]}`],
    [/^中断（(.+)）/, m => `aborted (${tr(m[1])})`],
    [/^击毁 (.+)$/, m => `Destroyed ${tr(m[1])}`],
  ];

  /* ── 语言状态 ────────────────────────────────────────────── */
  const KEY = 'bc_lang';
  let lang = 'zh';
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'zh') lang = saved;
    else lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch (e) { /* localStorage 不可用时按中文 */ }
  const listeners = [];

  function translateCore(core) {
    if (D[core] != null) return D[core];
    for (let i = 0; i < TPL.length; i++) {
      const m = core.match(TPL[i][0]);
      if (m) return TPL[i][1](m);
    }
    return core; // 未命中：保持原样
  }
  function tr(s) {
    if (s == null) return s;
    s = String(s);
    if (lang === 'zh' || !/[\u4e00-\u9fff]/.test(s)) return s;
    const core = s.trim();
    if (!core) return s;
    const at = s.indexOf(core);
    const r = translateCore(core);
    return r === core ? s : s.slice(0, at) + r + s.slice(at + core.length);
  }

  function trHtml(h) {
    if (lang === 'zh' || !h) return h;
    let out = String(h);
    for (const k in D) if (out.indexOf(k) >= 0) out = out.split(k).join(D[k]);
    for (let i = 0; i < TPL.length; i++) {
      out = out.replace(new RegExp(TPL[i][0].source, 'g'), (...a) => TPL[i][1](a.slice(0, a.length - 2)));
    }
    return out;
  }

  /* ── 扫 DOM：只翻"当前仍含中文"的节点，绝不按旧记忆回写（否则会覆盖动态更新） ── */
  const MISS = [];
  function noteMiss(src) { if (src && MISS.indexOf(src) < 0 && MISS.length < 400) MISS.push(src); }

  function sweep() {
    if (typeof document === 'undefined' || lang === 'zh') return 0;
    let n = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const cur = node.nodeValue;
      if (!cur || !/[\u4e00-\u9fff]/.test(cur)) continue;
      const core = cur.trim();
      if (!core) continue;
      const lead = cur.match(/^\s*/)[0], tail = cur.match(/\s*$/)[0];
      const r = translateCore(core);
      if (r === core) { noteMiss(core); continue; }
      node.__zh = core;
      node.nodeValue = lead + r + tail;
      n++;
    }
    for (const el of document.querySelectorAll('[title],[aria-label],[placeholder]')) {
      for (const a of ['title', 'aria-label', 'placeholder']) {
        const cur = el.getAttribute(a);
        if (cur == null || !/[\u4e00-\u9fff]/.test(cur)) continue;
        const r = translateCore(cur.trim());
        if (r === cur.trim()) { noteMiss(cur); continue; }
        el.__zhA = el.__zhA || {};
        el.__zhA[a] = cur;
        el.setAttribute(a, r);
        n++;
      }
    }
    return n;
  }

  /* 切回中文：把记住的中文原文写回去 */
  function restore() {
    if (typeof document === 'undefined') return 0;
    let n = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.__zh == null) continue;
      if (node.nodeValue.trim() === node.__zh) continue;
      const lead = node.nodeValue.match(/^\s*/)[0], tail = node.nodeValue.match(/\s*$/)[0];
      node.nodeValue = lead + node.__zh + tail;
      n++;
    }
    for (const el of document.querySelectorAll('[title],[aria-label],[placeholder]')) {
      if (!el.__zhA) continue;
      for (const a in el.__zhA) {
        if (el.getAttribute(a) !== el.__zhA[a]) { el.setAttribute(a, el.__zhA[a]); n++; }
      }
    }
    return n;
  }

  function applyDocLang() {
    try { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'; } catch (e) {}
    const t = document.querySelector('title');
    if (t && t.textContent) {
      t.textContent = lang === 'zh'
        ? 'TANK BATTLE · FC 经典网页版 · AI 实时通关'
        : 'TANK BATTLE · FC web edition · AI plays through';
    }
  }

  function setLang(l) {
    lang = l === 'en' ? 'en' : 'zh';
    try { localStorage.setItem(KEY, lang); } catch (e) {}
    applyDocLang();
    if (lang === 'zh') restore(); else sweep();
    for (const f of listeners) { try { f(lang); } catch (e) {} }
    updateBtn();
  }

  /* ── 顶栏语言按钮 ─────────────────────────────────────── */
  function updateBtn() {
    const b = document.getElementById('langBtn');
    if (!b) return;
    b.textContent = lang === 'zh' ? 'EN' : '中文';
    b.title = lang === 'zh' ? 'Switch to English' : 'Switch to Chinese';
  }
  function mountBtn() {
    if (document.getElementById('langBtn')) return;
    const bar = document.querySelector('.ctlBar');
    if (!bar) return;
    const b = document.createElement('button');
    b.id = 'langBtn';
    b.className = 'ghost small';
    b.type = 'button';
    b.onclick = () => setLang(lang === 'zh' ? 'en' : 'zh');
    bar.appendChild(b);
    updateBtn();
  }

  const I18N = {
    get lang() { return lang; },
    tr, trHtml, trH: trHtml, sweep, restore, setLang,
    onchange(f) { listeners.push(f); },
    miss: [], // 记录未命中（调试用）
  };
  window.I18N = I18N;

  function boot() {
    applyDocLang();
    mountBtn();
    if (lang === 'zh') restore(); else sweep();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // 英文模式兜底：每 800ms 只翻"仍含中文"的节点（不动已成英文的动态文本）
  setInterval(function () { if (lang === 'en') sweep(); }, 800);
})();
