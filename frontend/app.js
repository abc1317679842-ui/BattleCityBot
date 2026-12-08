/* TANK BATTLE · FC 经典网页版 — 前端渲染与数据面板
 * 后端契约（server/live.mjs，只读）：
 *   GET /stream  SSE 快照流；GET /state 一次性快照；POST /control {action,...}
 * 快照：{type,level,seed,running,outcome,lastAction,selecting,initMs,decideMs,fps,
 *        state:{grid,brickBits,self,enemies,bullets,powerUp,eagle,eagleAlive,frame,...},
 *        stats:{deaths,pickups,sec}, campaign:[...]}
 *
 * 战场一律贴图（assets/ 下 39 个 HD 像素 sprite），不再用程序化色块。
 * 世界坐标 = NES 坐标：战场占据 [16,224)，画布裁到该区域后铺满。
 * 口径：无血条；命数 = 场上 1 + 备用；装甲敌坦 4 发命中计数。
 */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ───────────── 常量 ───────────── */
  const DX = [0, -1, 0, 1], DY = [-1, 0, 1, 0];
  const DIRNAME = ['上', '左', '下', '右'];
// 决策分支（与 server/bot_worker.mjs 的 TAG_CODES 顺序严格一致）
const BRANCH_LABEL = [
  '待机（非对战帧）', '兜底', '基础 FSM', '开局固定路线', '寻路推进',
  '守基地正面', '守底部走廊', '守侧翼', '脱困闪避', '方向保持', '滚动模拟打分', '反应式追击',
];
  const ENEMY_COL = ['#4ade80', '#58a6ff', '#fbbf24', '#bc8cff'];
  // 原版 ROM 敌坦四型（Basic / Fast / Power / Armor），型号名 + 关键性能，避免只冒一个"快速"看不出是什么
  const ENEMY_NAME = ['普通型', '快速型', '火力型', '装甲型'];
  const ENEMY_TRAIT = ['速度 1× · 1 发', '速度 2× · 1 发', '弹速 2× · 1 发', '装甲 4 发'];
  const ENEMY_DESC = [
    '基础型号，移动与弹速都是标准值',
    '移动速度约为普通的 2 倍（同一发子弹即可击毁）',
    '子弹飞行速度约为普通的 2 倍（同一发击毁）',
    '需连续命中 4 发才击毁，装甲值随命中的每一发递减',
  ];
  const PU_NAME = ['护盾', '定时', '加固', '火力', '手雷', '1UP'];
  const PU_SUB = ['shield', 'clock', 'pick', 'star', 'grenade', 'tank'];
  const PU_EFFECT = ['短时间内免疫子弹', '冻结全部敌坦', '基地砖墙变钢墙', '火力升 1 级', '全灭在场敌坦', '命数 +1'];
  const OUTCOME_TXT = { clear: '通关', base_destroyed: '基地被毁', lives_exhausted: '命尽', timeout: '超时', bot_error: '机器人错误' };
  const PHASE_TXT = { title: '标题', curtain: '幕间', select: '选关', start: '开局', play: '战斗中', clear: '过关', gameover_tally: '结算', gameover: '游戏结束', victory: '全通', edit: '编辑' };
  function outcomeInfo(o) {
    if (!o) return { t: '—', c: '' };
    if (OUTCOME_TXT[o]) return { t: OUTCOME_TXT[o], c: o === 'clear' ? 'ok' : (o === 'timeout' ? 'warn' : 'bad') };
    const s = String(o);
    if (s.indexOf('phase:') === 0) return { t: '中断（' + s.slice(6) + '）', c: 'bad' };
    return { t: s, c: 'bad' };
  }

  /* ───────────── DOM 小工具 ───────────── */
  const els = {}, last = {};
  const el = id => els[id] || (els[id] = $(id));
  function tr(v) { return window.I18N ? I18N.tr(v) : v; }
  function trH(v) { return window.I18N ? I18N.trHtml(v) : v; }
  function setText(id, v) { const s = String(v); if (last[id] !== s) { last[id] = s; const e = el(id); if (e) e.textContent = tr(s); } }
  function setHtml(id, v) { const s = String(v); if (last['h' + id] !== s) { last['h' + id] = s; const e = el(id); if (e) e.innerHTML = trH(s); } }
  function setClass(id, cls, on) {
    const k = id + '.' + cls;
    if (last[k] !== on) { last[k] = on; const e = el(id); if (e) e.classList.toggle(cls, on); }
  }
  function setWidth(id, pct) {
    const v = pct.toFixed(1) + '%';
    if (last['w' + id] !== v) { last['w' + id] = v; const e = el(id); if (e) e.style.width = v; }
  }
  // 切换语言后重放所有已写过的文本（缓存里存的是中文原文，可双向翻译）
  if (window.I18N) I18N.onchange(() => {
    try {
      for (const k in last) {
        const v = last[k];
        if (v == null) continue;
        if (k[0] === 'h') { const e = el(k.slice(1)); if (e) e.innerHTML = trH(String(v)); }
        else if (k.indexOf('.') >= 0) continue;           // setClass 标记
        else if (k[0] === 'w') continue;                  // setWidth 键
        else if (k[0] === '~') continue;                  // 内部状态键（去重/颜色），不是文本
        else { const e = el(k); if (e) e.textContent = tr(String(v)); }
      }
      // 敌情明细行是直接写 textContent（绕过 setText 缓存），清掉去重键让下一帧按新语言重绘
      for (let i = 0; i < 4; i++) delete last['~e' + i];
    } catch (e) { if (window.console) console.warn('i18n replay failed:', e); }
    if (window.I18N) I18N.sweep();
  });
  function nowStr() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function log(t, cls, frame) {
    const box = $('log'); if (!box) return;
    const d = document.createElement('div');
    if (cls) d.className = cls;
    const ts = document.createElement('span');
    ts.textContent = frame != null ? tr('帧 ' + frame) : nowStr();
    d.appendChild(ts);
    d.appendChild(document.createTextNode(tr(t)));
    box.prepend(d);
    while (box.children.length > 80) box.lastChild.remove();
  }

  /* ───────────── 精灵表：加载 + 裁边（填充率归一，坦克不偏小） ─────────────
   * 生成图每格都有留白，直接铺会把坦克画小。加载后按 alpha 包围盒裁一次，
   * 之后所有 sf 都按「内容满格」绘制。
   */
  const SPR = {};
  const SPRITES = {
    brick: 'assets/brick.png', steel: 'assets/steel.png',
    water: 'assets/water.png', water2: 'assets/water_f2.png',
    tree: 'assets/tree.png', ice: 'assets/ice.png', bullet: 'assets/bullet.png',
    pU: 'assets/tank_p_up.png', pD: 'assets/tank_p_down.png',
    pL: 'assets/tank_p_left.png', pR: 'assets/tank_p_right.png',
    pU2: 'assets/tank_p_up_f2.png', pR2: 'assets/tank_p_right_f2.png',
    eU: 'assets/tank_e_up.png', eD: 'assets/tank_e_down.png',
    eL: 'assets/tank_e_left.png', eR: 'assets/tank_e_right.png',
    eD2: 'assets/tank_e_down_f2.png', eR2: 'assets/tank_e_right_f2.png',
    eFast: 'assets/tank_efast_down.png', ePow: 'assets/tank_epower_down.png', eArm: 'assets/tank_earmor_down.png',
    eagle: 'assets/eagle.png', eagleDead: 'assets/eagle_dead.png',
    shield1: 'assets/shield1.png', shield2: 'assets/shield2.png',
    sp1: 'assets/spawn1.png', sp2: 'assets/spawn2.png', sp3: 'assets/spawn3.png', sp4: 'assets/spawn4.png',
    x1: 'assets/expl1.png', x2: 'assets/expl2.png', x3: 'assets/expl3.png',
    star: 'assets/pu_star.png', shieldPu: 'assets/pu_shield.png', pick: 'assets/pu_pick.png',
    tankPu: 'assets/pu_tank.png', grenade: 'assets/pu_grenade.png', clock: 'assets/pu_clock.png',
  };
  const PU_SPR = ['shieldPu', 'clock', 'pick', 'star', 'grenade', 'tankPu'];
  let sprTotal = 0, sprLoaded = 0, sprReady = false;
  // 只有「物件」类贴图需要抠掉纯黑底（地形贴图是满幅纹理，不能抠）
  const KEYED = new Set(['pU', 'pD', 'pL', 'pR', 'pU2', 'pR2', 'eU', 'eD', 'eL', 'eR', 'eD2', 'eR2',
    'eFast', 'ePow', 'eArm', 'eagle', 'eagleDead', 'shield1', 'shield2',
    'sp1', 'sp2', 'sp3', 'sp4', 'x1', 'x2', 'x3', 'star', 'shieldPu', 'pick', 'tankPu', 'grenade', 'clock']);
  const TINT = ['#5cf08a', '#58a6ff', '#fbbf24', '#bc8cff'];
  const ENEMY_SPR = ['eU', 'eD', 'eL', 'eR', 'eD2', 'eR2', 'eFast', 'ePow', 'eArm'];

  function keyBackground(x, W, H) {
    const im = x.getImageData(0, 0, W, H), d = im.data;
    const c0 = [d[0], d[1], d[2]];
    const tol = (c0[0] + c0[1] + c0[2]) > 9 ? 6 : 3;   // 底板非纯黑时容差放大，描边不会被吃掉
    const seen = new Uint8Array(W * H), stack = [];
    const like = i => Math.abs(d[i] - c0[0]) <= tol && Math.abs(d[i + 1] - c0[1]) <= tol && Math.abs(d[i + 2] - c0[2]) <= tol;
    for (let k = 0; k < W; k++) { stack.push(k, (H - 1) * W + k); }
    for (let y = 0; y < H; y++) { stack.push(y * W, y * W + W - 1); }
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      if (d[i + 3] > 8 && !like(i)) continue;
      d[i + 3] = 0;
      const px = p % W, py = (p - px) / W;
      if (px > 0) stack.push(p - 1);
      if (px < W - 1) stack.push(p + 1);
      if (py > 0) stack.push(p - W);
      if (py < H - 1) stack.push(p + W);
    }
    x.putImageData(im, 0, 0);
  }

  function trimSprite(img, key) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    const W = c.width, H = c.height;
    if (key) keyBackground(x, W, H);
    const d = x.getImageData(0, 0, W, H).data;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      const row = y * W * 4;
      for (let k = 0; k < W; k++) {
        if (d[row + k * 4 + 3] > 24) {
          if (k < minX) minX = k;
          if (k > maxX) maxX = k;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const src = key ? c : img;
    if (maxX < 0) return { img: src, x: 0, y: 0, w: W, h: H };
    return { img: src, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  /* 给敌坦上色（保留明暗的 source-atop 罩色），对应 普通/快速/火力/装甲 */
  function tintCopy(spr, color) {
    const c = document.createElement('canvas');
    c.width = spr.w; c.height = spr.h;
    const x = c.getContext('2d');
    x.drawImage(spr.img, spr.x, spr.y, spr.w, spr.h, 0, 0, spr.w, spr.h);
    x.globalCompositeOperation = 'source-atop';
    x.globalAlpha = 0.52;
    x.fillStyle = color;
    x.fillRect(0, 0, c.width, c.height);
    return { img: c, x: 0, y: 0, w: spr.w, h: spr.h };
  }

  for (const k of Object.keys(SPRITES)) {
    sprTotal++;
    const img = new Image();
    img.onload = () => {
      SPR[k] = trimSprite(img, KEYED.has(k));
      sprLoaded++;
      if (sprLoaded === sprTotal) { sprReady = true; buildLegendAll(); fit(); }
    };
    img.onerror = () => { sprLoaded++; if (sprLoaded === sprTotal) sprReady = true; };
    img.src = SPRITES[k];
  }

  /* ───────────── 原版 CHR 图集接管 ─────────────
   * chr.js 用原版 FC ROM 的 8KB CHR + 原版调色表生成贴图，覆盖上面那批生成图。
   * 坦克四向 × 两帧全部是原生画面（不再是旋转派生，所以不会有晃动感）。
   */
  const CHR = window.CHR || null;
  const CHR_ALIAS = {
    pU: 'ts0_0_0', pL: 'ts0_1_0', pD: 'ts0_2_0', pR: 'ts0_3_0',
    pU2: 'ts0_0_1', pL2: 'ts0_1_1', pD2: 'ts0_2_1', pR2: 'ts0_3_1',
    eU: 'tk1_0_0', eL: 'tk1_1_0', eD: 'tk1_2_0', eR: 'tk1_3_0',
    eU2: 'tk1_0_1', eL2: 'tk1_1_1', eD2: 'tk1_2_1', eR2: 'tk1_3_1',
    eFast: 'tk2_2_0', ePow: 'tk3_2_0', eArm: 'tk4_2_0',
    eagle: 'egOk', eagleDead: 'egDead',
    x1: 'ex1', x2: 'ex2', x3: 'ex3',
    sp1: 'spw1', sp2: 'spw2', sp3: 'spw3', sp4: 'spw4',
    shield1: 'sh1', shield2: 'sh2',
    star: 'pu3', shieldPu: 'pu0', clock: 'pu1', pick: 'pu2', grenade: 'pu4', tankPu: 'pu5',
  };
  let chrOn = false;
  if (CHR) {
    CHR.load(() => {
      const gen = CHR.build();
      if (gen) {
        for (const k of Object.keys(gen)) {
          const cv = gen[k];
          SPR[k] = { img: cv, x: 0, y: 0, w: cv.width, h: cv.height };
        }
        for (const k of Object.keys(CHR_ALIAS)) if (SPR[CHR_ALIAS[k]]) SPR[k] = SPR[CHR_ALIAS[k]];
        // 地形
        SPR.brick = { img: gen.tBrick, x: 0, y: 0, w: 16, h: 16 };
        SPR.steel = { img: gen.tSteel, x: 0, y: 0, w: 16, h: 16 };
        SPR.water = { img: gen.tWater1, x: 0, y: 0, w: 16, h: 16 };
        SPR.water2 = { img: gen.tWater2, x: 0, y: 0, w: 16, h: 16 };
        SPR.tree = { img: gen.tTree, x: 0, y: 0, w: 16, h: 16 };
        SPR.ice = { img: gen.tIce, x: 0, y: 0, w: 16, h: 16 };
        SPR.tSteelR = { img: gen.tSteelR, x: 0, y: 0, w: 16, h: 16 };
        SPR.tSteelB = { img: gen.tSteelB, x: 0, y: 0, w: 16, h: 16 };
        SPR.tSteelL = { img: gen.tSteelL, x: 0, y: 0, w: 16, h: 16 };
        SPR.tSteelT = { img: gen.tSteelT, x: 0, y: 0, w: 16, h: 16 };
        chrOn = true;
      }
      sprReady = true;
      buildLegendAll();
      fit();
      // CHR 就绪前已经画出来的卡片（道具槽 / 场内 chip）要按新贴图重建一次
      for (const k in last) delete last[k];
      puDirty = true;
      if (latest) {
        updateDom(latest, latest.state);
        renderPickups(latest);
        renderToasts(latest, latest.state);
        render(latest.state);
        drawOverlay(latest.state, latest);
      }
      drawTitleTank();
    });
  }

  /* 绘制一个 sprite：dx,dy,dw,dh 为 NES 单位；rot 为弧度（绕中心） */
  function sf(c, name, dx, dy, dw, dh, rot, alpha) {
    const s = SPR[name];
    if (!s) return false;
    c.save();
    if (alpha != null) c.globalAlpha = alpha;
    if (rot) {
      c.translate(dx + dw / 2, dy + dh / 2);
      c.rotate(rot);
      c.drawImage(s.img, s.x, s.y, s.w, s.h, -dw / 2, -dh / 2, dw, dh);
    } else {
      c.drawImage(s.img, s.x, s.y, s.w, s.h, dx, dy, dw, dh);
    }
    c.restore();
    return true;
  }
  /* 只画 sprite 的某一块（砖的四个子象限） */
  function sfPart(c, name, qx, qy, dx, dy, dw, dh) {
    const s = SPR[name]; if (!s) return false;
    const hw = s.w / 2, hh = s.h / 2;
    c.drawImage(s.img, s.x + qx * hw, s.y + qy * hh, hw, hh, dx, dy, dw, dh);
    return true;
  }

  /* ───────────── 画布：208 逻辑格（战场区） + 2× 后备缓冲 ───────────── */
  const B = 2;
  const FIELD = 208;                 // 13 × 16
  const cv = $('game'), gv = cv.getContext('2d');
  const ov = $('overlay'), og = ov.getContext('2d');
  const buf = document.createElement('canvas');
  buf.width = FIELD * B; buf.height = FIELD * B;
  const g = buf.getContext('2d');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  let SC = 4;            // 每 NES px 的 CSS px：布局、字体、装饰用
  let SCD = 4;           // 每 NES px 的位图 px：渲染用（= CSS × dpr 取整）
  function applyScale() {
    const px = FIELD * SC;                                  // 布局标称尺寸
    // 实际显示宽会被外层容器压缩（窄屏），要按真实 CSS 宽算，否则位图与屏上像素错倍
    const rectW = Math.round((cv.getBoundingClientRect ? cv.getBoundingClientRect().width : 0) || 0);
    const cssW = rectW > 40 ? Math.min(px, rectW) : px;
    const dpr = clamp(window.devicePixelRatio || 1, 1, 3);
    // 位图按物理像素整数倍放大，画布不再被浏览器做非整数插值（手机屏糊像素的根因）
    const k = clamp(Math.round((cssW * dpr) / FIELD), Math.min(SC, 2), 12);
    const bw = FIELD * k;
    SCD = k;
    cv.width = bw; cv.height = bw;
    ov.width = bw; ov.height = bw;
    // 缓冲与画布同分辨率：单位→像素只采样一次，避免「先缩后放」的糊边
    buf.width = bw; buf.height = bw;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    gv.setTransform(1, 0, 0, 1, 0, 0);
    gv.imageSmoothingEnabled = false;
    og.setTransform(SCD, 0, 0, SCD, -16 * SCD, -16 * SCD);   // 叠加层同样用 NES 坐标
    og.imageSmoothingEnabled = true;
    const root = document.documentElement;
    root.style.setProperty('--stageW', px + 'px');
    root.style.setProperty('--px', SC + 'px');
  }

  /* ───────────── 战场绘制 ───────────── */
  function drawTile(c, t, bits, px, py) {
    if (t > 12) return;
    const X = px, Y = py;
    if (t <= 4) {                                   // 砖：4 子象限，按 brickBits 逐块消（原版 $0F 瓦片）
      if (bits === 0) return;
      for (let q = 0; q < 4; q++) {
        if (!(bits & (1 << q))) continue;
        sfPart(c, 'brick', q % 2, q >= 2 ? 1 : 0, X + (q % 2) * 8, Y + (q >= 2 ? 8 : 0), 8, 8);
      }
      return;
    }
    if (t <= 9) {                                   // 钢：5-8 是残缺块（原版 $20/$10 组合）
      const sn = t === 5 ? 'tSteelR' : t === 6 ? 'tSteelB' : t === 7 ? 'tSteelL' : t === 8 ? 'tSteelT' : 'steel';
      sf(c, SPR[sn] ? sn : 'steel', X, Y, 16, 16);
      return;
    }
    if (t === 10) { sf(c, ((curFrame >> 5) & 1) ? 'water2' : 'water', X, Y, 16, 16); return; }
    if (t === 11) return;                            // 树丛最后单独压在物件上（原版优先级）
    if (t === 12) { sf(c, 'ice', X, Y, 16, 16); return; }
  }

  /* 坦克 sprite：CHR 模式下四向 × 两帧全是原生瓦片，不再旋转派生 */
  function tankSprite(kind, dir, f2, starLevel) {
    if (chrOn) {
      const f = f2 ? 1 : 0;
      if (kind === 0) {
        const star = clamp(((starLevel | 0) / 0x20) | 0, 0, 3);
        const key = 'ts' + star + '_' + dir + '_' + f;
        return [SPR[key] ? key : ('ts0_' + dir + '_' + f), 0];
      }
      const key = 'tk' + kind + '_' + dir + '_' + f;
      if (SPR[key]) return [key, 0];
      return ['tk1_' + dir + '_' + f, 0];
    }
    const PI = Math.PI;
    if (kind === 0) return [['pU', 0], ['pL', 0], ['pD', 0], ['pR', 0]][dir];
    if (kind === 1) return [['eU', 0], ['eL', 0], ['eD', 0], ['eR', 0]][dir];
    const base = kind === 2 ? 'eFast' : (kind === 3 ? 'ePow' : 'eArm');
    const rot = dir === 2 ? 0 : (dir === 0 ? PI : (dir === 1 ? PI / 2 : -PI / 2));
    return [base, rot];
  }

  /* 护盾：像素图直接写死在这里，不读图集、不读 SPR 表、不读 assets/*.png。
     原因：这条链上游有三套素材（CHR 图集 / assets/shield1.png 那张 886×886 青色 AI 圆环 /
     assets/*.png 兜底位图），任何一套在加载时序上抢到 SPR.shield1，屏幕上的护盾就换一张脸，
     于是同一份代码在不同时候会分别显示"青圈""四角缺口环""正常点环"。
     现在形状锁死成 ROM $29 组的 16×16 点环，闪烁只改亮度，形状永不变。 */
  const SHIELD_PIX = [
    '......####......',
    '.....#....#.....',
    '....#......#....',
    '....#......#....',
    '..##........##..',
    '.#............#.',
    '#..............#',
    '#..............#',
    '#..............#',
    '#..............#',
    '.#............#.',
    '..##........##..',
    '....#......#....',
    '....#......#....',
    '.....#....#.....',
    '......####......',
  ];
  let shieldTex = null;
  function shieldCanvas() {
    if (shieldTex) return shieldTex;
    const c = document.createElement('canvas');
    c.width = 16; c.height = 16;
    const x = c.getContext('2d');
    const im = x.createImageData(16, 16);
    for (let y = 0; y < 16; y++) {
      for (let xx = 0; xx < 16; xx++) {
        if (SHIELD_PIX[y][xx] !== '#') continue;
        const i = (y * 16 + xx) * 4;
        im.data[i] = 0xF8; im.data[i + 1] = 0xF8; im.data[i + 2] = 0xF8; im.data[i + 3] = 255;
      }
    }
    x.putImageData(im, 0, 0);
    shieldTex = c;
    return c;
  }
  function drawShield(c, e) {
    const f = (curFrame >> 1) & 1;
    c.save();
    c.globalAlpha = f ? 0.55 : 1;
    c.imageSmoothingEnabled = false;
    c.drawImage(shieldCanvas(), 0, 0, 16, 16, e.x - 8, e.y - 8, 16, 16);
    c.restore();
  }

  function drawTankSprite(c, e, kind) {
    if (!e || !e.alive) return;
    const X = e.x - 8, Y = e.y - 8;
    if (e.spawnAnim > 0) {
      const a = e.spawnAnim;
      const n = a > 9 ? 'sp1' : (a > 6 ? 'sp2' : (a > 3 ? 'sp3' : 'sp4'));
      sf(c, n, X, Y, 16, 16);
      // 出生瞬间护盾就该在：原版 $E330 对 shieldTimer>0 的对象一律叠气泡，与出生星帧无关
      if (e.shieldTimer > 0) drawShield(c, e);
      return;
    }
    // 原版每 8px 位移翻一次履带帧（$B0,X 的 animBit）
    const phase = ((curFrame >> 3) & 1) === 1;
    const [name, rot] = tankSprite(kind, e.dir | 0, phase, e.starLevel);
    sf(c, name, X, Y, 16, 16, rot);
    if (e.shieldTimer > 0) drawShield(c, e);
  }

  function drawPuSprite(c, pu) {
    const X = pu.x - 8, Y = pu.y - 8, t = pu.type | 0;
    if (((curFrame >> 3) & 1) === 0) {             // 闪烁：隔帧隐
      sf(c, PU_SPR[t] || 'star', X, Y, 16, 16);
    }
  }

  function drawEagleSprite(c, x, y, alive) {
    sf(c, alive ? 'eagle' : 'eagleDead', x - 8, y - 8, 16, 16);
  }

  /* 爆炸（前端本地动画：击毁/阵亡时触发） */
  const booms = [];
  function addBoom(x, y) {
    booms.push({ x, y, t0: performance.now() });
    if (booms.length > 12) booms.shift();
  }
  function drawBooms(c) {
    const now = performance.now();
    for (let i = booms.length - 1; i >= 0; i--) {
      const b = booms[i], age = now - b.t0;
      if (age > 420) { booms.splice(i, 1); continue; }
      const n = age < 140 ? 'x1' : (age < 280 ? 'x2' : 'x3');
      const sz = age < 140 ? 14 : (age < 280 ? 18 : 22);
      sf(c, n, b.x - sz / 2, b.y - sz / 2, sz, sz);
    }
  }

  let curFrame = 0;
  let latest = null;
  let fireFlash = 0;
  let engineOn = false;
  let engineT = 0;

  /* 时间回看：环形缓冲最近 480 帧（≈8s），拖动滑杆可回看历史帧 */
  const rpBuf = [];
  const RP_MAX = 480;
  let rpMode = false, rpIdx = 0;

  /* 回看工作台：事件标记 / 快捷跳点 / 回看信息 / 关卡速跳 */
  const rpMarks = [];
  const RP_T = { kill: '击毁', hit: '受击', pick: '拾取' };
  let rpPrev = { kills: null, lives: null, pu: false };
  function rpNote(i, t, f) {
    const last = rpMarks[rpMarks.length - 1];
    // 同类事件 0.75 秒内只留一个：页面丢帧时 powerUp/命数会来回闪，否则轨道上会连成一整块
    if (last && last.t === t && f != null && last.f != null && f >= last.f && f - last.f <= 45) return;
    if (last && last.t === t && Math.abs(i - last.i) <= 8) return;
    rpMarks.push({ i, t, f });
    while (rpMarks.length > 80) rpMarks.shift();
  }
  function rpObserve(s) {
    if (!s) return;
    const kc = s.killCounts;
    const k = kc ? ((kc[0] | 0) + (kc[1] | 0) + (kc[2] | 0) + (kc[3] | 0)) : null;
    const lv = s.players ? (s.players.lives | 0) : null;
    const i = rpBuf.length - 1;
    const f = s.frame | 0;
    if (rpPrev.kills != null && k != null && k > rpPrev.kills) rpNote(i, 'kill', f);
    if (rpPrev.lives != null && lv != null && lv < rpPrev.lives) rpNote(i, 'hit', f);
    if (!rpPrev.pu && s.powerUp) rpNote(i, 'pick', f);
    rpPrev = { kills: k, lives: lv, pu: !!s.powerUp };
  }
  let rpLastFrac = -1, rpLastKey = '';
  function rpSync() {
    const n = rpBuf.length;
    if (!n) return;
    const frac = rpMode ? rpIdx / Math.max(1, n - 1) : 1;
    if (frac !== rpLastFrac) {
      rpLastFrac = frac;
      const fill = $('rpFill'), head = $('rpHead');
      if (fill) fill.style.width = (frac * 100).toFixed(2) + '%';
      if (head) head.style.left = (frac * 100).toFixed(2) + '%';
    }
    const marks = $('rpMarks');
    if (marks) {
      const lastI = rpMarks.length ? rpMarks[rpMarks.length - 1].i : -1;
      const key = rpMarks.length + '|' + lastI + '|' + (n >= RP_MAX ? 'F' : n);
      if (key !== rpLastKey) {
        rpLastKey = key;
        // 用 <b> 而不是 <i>：面板里 .pill i 会给 i 元素 30px 宽，标记会被撑成大色块
        marks.innerHTML = rpMarks.map(m => '<b class="rpMk ' + (m.t === 'pick' ? 'kpick' : m.t) + '" style="left:' +
          ((m.i / Math.max(1, n - 1)) * 100).toFixed(2) + '%;width:2px;height:12px;top:5px" title="' + tr(RP_T[m.t] || '') + '"></b>').join('');
      }
    }
    const idxCur = rpMode ? clamp(rpIdx, 0, n - 1) : n - 1;
    const cur = rpBuf[idxCur];
    const live = rpBuf[n - 1];
    const kc = cur && cur.killCounts;
    setText('rpFrame', cur && cur.frame != null ? cur.frame : '—');
    setText('rpAgo', (live && cur && cur.frame != null) ? ((Math.max(0, (live.frame - cur.frame)) / 60).toFixed(1) + ' s') : '0.0 s');
    setText('rpLK', (cur && cur.players)
      ? ((cur.players.lives | 0) + ' / ' + (kc ? ((kc[0] | 0) + (kc[1] | 0) + (kc[2] | 0) + (kc[3] | 0)) : 0))
      : '—');
    setText('rpRest', cur && cur.enemiesLeft != null ? cur.enemiesLeft : '—');
    const meta = $('rpMeta');
    if (meta) meta.textContent = tr(rpMode ? ('回看 · 缓冲第 ' + (rpIdx + 1) + ' / ' + n + ' 帧') : '实时');
  }
  function setRp(v) {
    const n = rpBuf.length;
    rpMode = v < 99.5;
    rpIdx = clamp(Math.floor((v / 100) * Math.max(0, n - 1)), 0, Math.max(0, n - 1));
    rpSync();
  }
  function rpJumpTo(idx) {
    const n = rpBuf.length; if (!n) return;
    idx = clamp(idx, 0, n - 1);
    const v = (idx / Math.max(1, n - 1)) * 100;
    const sl = $('rpSlider');
    rpMode = idx < n - 1;
    rpIdx = idx;
    if (sl) sl.value = String(rpMode ? v : 100);
    rpSync();
  }
  // 从当前条目沿索引方向推进 delta 帧：跨过目标即停，避免缓冲采样不匀时跳不准
  function rpStepIdx(base, delta) {
    const n = rpBuf.length; if (!n) return 0;
    base = clamp(base, 0, n - 1);
    if (!delta) return base;
    const f0 = rpBuf[base] && rpBuf[base].frame;
    if (f0 == null) return base;
    const target = f0 + delta, dir = delta > 0 ? 1 : -1;
    let best = base;
    for (let i = base; i >= 0 && i < n; i += dir) {
      const f = rpBuf[i].frame;
      if (f == null) break;
      best = i;
      if ((dir > 0 && f >= target) || (dir < 0 && f <= target)) break;
    }
    return best;
  }
  // 本次战局记录：只列本次会话真实打过的关（来自服务端 campaign），
  // 点任意一行 = 用那一关当时的种子回退重开；当前关置顶且不可点。
  let rpRecKey = '';
  function rpRecRender() {
    const box = $('rpRec'); if (!box) return;
    // 没点开始、或服务端没有对局：只显示空状态，服务端进程可能还在跑上一局（不是本次对局）
    if (!userStarted || !latest || !latest.running || !latest.state) {
      if (rpRecKey !== 'empty') {
        rpRecKey = 'empty';
        box.innerHTML = '<div class="rpRecEmpty">本次对局还未开始 · 点上方「开始」</div>';
        setText('rpJumpNow', '未开局');
        const fl = $('rpFill'), hd = $('rpHead');
        if (fl) fl.style.width = '0%';      // 未开局：轨道不显示任何进度
        if (hd) hd.style.left = '0%';
      }
      return;
    }
    const lv = latest.level, seed = latest.seed, camp = latest.campaign || [];
    const rows = [{ level: lv, seed, outcome: latest.outcome, running: latest.running, live: true }];
    const byLv = new Map();
    camp.forEach(r => { if (!(r.level === lv && r.seed === seed)) byLv.set(r.level, r); });
    Array.from(byLv.values()).sort((a, b) => b.level - a.level).forEach(r => rows.push(r));
    const key = rows.map(r => [r.level, r.seed, r.outcome || '', r.live ? (r.running ? 'R' : 'S') : '', r.sec || '', r.kills || '', r.score || ''].join(':')).join('|');
    if (key === rpRecKey) return;
    rpRecKey = key;
    box.innerHTML = rows.map(r => {
      const cle = r.outcome === 'clear';
      const tag = (r.live && r.running && !r.outcome) ? 'run' : (cle ? 'ok' : 'bad');
      const word = tag === 'run' ? '进行中' : (cle ? '通关' : '中断');
      const det = r.live ? ('种子 ' + r.seed)
        : ('种子 ' + r.seed + ' · ' + (r.sec || 0) + 's · ' + (r.kills || 0) + ' 杀 · ' + (r.score || 0) + ' 分');
      return '<button class="rpRecRow' + (r.live ? ' on' : '') + '" data-lv="' + r.level + '" data-seed="' + r.seed + '"' +
        (r.live ? ' disabled' : '') + '><b>第 ' + r.level + ' 关</b><em class="tag ' + tag + '">' + word + '</em>' +
        '<u>' + det + '</u></button>';
    }).join('');
    box.querySelectorAll('.rpRecRow').forEach(b => {
      if (b.disabled) return;
      b.onclick = () => {
        const l2 = +b.getAttribute('data-lv'), s2 = +b.getAttribute('data-seed');
        log('回退：用种子 ' + s2 + ' 重开第 ' + l2 + ' 关', 'ev', null);
        startLevel(l2, s2, { keep: true });
      };
    });
    const lvN = new Set(byLv.keys()); lvN.add(lv);
    setText('rpJumpNow', '第 ' + lv + ' 关 · 已打 ' + lvN.size + ' 关');
  }
  let puDirty = false;   // CHR 就绪后强制重建道具槽

  /* 选型期静态地图：慢关 init 时不再黑屏 */
  function staticGrid(level) {
    if (typeof LEVEL_MAPS === 'undefined') return null;
    const gd = LEVEL_MAPS[(clamp(level, 1, 35) - 1)];
    return gd || null;
  }
  function drawStatic(c, level) {
    const grid = staticGrid(level);
    if (!grid) return;
    for (let r = 0; r < 13; r++) for (let k = 0; k < 13; k++) drawTile(c, grid[r][k], 15, 16 + k * 16, 16 + r * 16);
    drawEagleSprite(c, 120, 216, true);
  }

  /* 子弹：按 ROM 原版图形（8×8 sprite，tile $B1+dir*2，PT1，palette 2）。
     实测像素：沿飞行方向 —— 前段 2×2 窄颈，后段 6×6 主体，单色 #C6C6C6，无描边无尾翼。
     整条占 8 高 × 6 宽；四方向同一图案旋转 90°，窄颈永远朝前。 */
  function drawBullets(c, list) {
    if (!list) return;
    const COL = '#C6C6C6';
    for (const b of list) {
      const d = b.dir | 0;
      const vx = d === 1 ? -1 : (d === 3 ? 1 : 0);
      const vy = d === 0 ? -1 : (d === 2 ? 1 : 0);
      const bx = b.x, by = b.y;
      // s：沿飞行方向的相对坐标，正数在前方；矩形按方向向量铺，四方向不用各写一套
      const seg = (s0, s1, w) => {
        c.fillStyle = COL;
        if (vx) {
          const a = bx + vx * s0, e = bx + vx * s1;
          c.fillRect(Math.min(a, e), by - (w >> 1), Math.abs(e - a), w);
        } else {
          const a = by + vy * s0, e = by + vy * s1;
          c.fillRect(bx - (w >> 1), Math.min(a, e), w, Math.abs(e - a));
        }
      };
      seg(-2, 1, 3);   // 主体 3×3（在后）
      seg(1, 2, 1);    // 窄颈 1×1（在前）
    }
  }

  function render(s) {
    g.setTransform(SCD, 0, 0, SCD, -16 * SCD, -16 * SCD);   // NES 坐标 → 战场区缓冲
    g.imageSmoothingEnabled = !chrOn;                   // CHR 模式最近邻，像素画保持锐利
    g.imageSmoothingQuality = 'low';
    g.fillStyle = '#000';
    g.fillRect(16, 16, FIELD, FIELD);
    if (s && s.grid) {
      const grid = s.grid, bits = s.brickBits, frame = s.frame | 0;
      curFrame = frame;
      for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) drawTile(g, grid[r][c], bits ? bits[r][c] : 15, 16 + c * 16, 16 + r * 16);
      drawEagleSprite(g, s.eagle ? s.eagle.x : 120, s.eagle ? s.eagle.y : 216, !!s.eagleAlive);
      if (s.powerUp) drawPuSprite(g, s.powerUp);
      drawTankSprite(g, s.self, 0);
      for (const e of s.enemies || []) drawTankSprite(g, e, clamp((e.type | 0) + 1, 1, 4));
      drawBullets(g, s.bullets);
      drawBooms(g);
      // 树丛：原版把物件画在树后面（priority-behind），所以最后盖上去
      for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) {
        if (grid[r][c] === 11) sf(g, 'tree', 16 + c * 16, 16 + r * 16, 16, 16);
      }
    } else {
      drawStatic(g, latest ? latest.level : 1);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    gv.imageSmoothingEnabled = false;
    gv.drawImage(buf, 0, 0);
  }

  /* ───────────── 叠加层：AI 视觉（可关）+ 跳字 ───────────── */
  let hudOn = false;
  const popups = [];
  function addPopup(x, y, text, col) {
    if (!settings.popup) return;
    if (popups.length > 12) popups.shift();
    popups.push({ x, y, t0: performance.now(), text, col });
  }
  function drawOverlay(s, m) {
    og.clearRect(16, 16, FIELD, FIELD);
    // 选型/初始化期间快照里的 state 是 null（服务端建 env 需要几百毫秒），
    // 这里必须先挡掉，否则 s.self 直接抛 "Cannot read properties of null"
    if (!s) return;
    const now = performance.now();
    for (let i = popups.length - 1; i >= 0; i--) {
      const p = popups[i], age = now - p.t0;
      if (age > 700) { popups.splice(i, 1); continue; }
      const k = age / 700;
      og.globalAlpha = 1 - k * k;
      og.font = '700 5px system-ui, sans-serif';
      og.textAlign = 'center'; og.textBaseline = 'middle';
      og.fillStyle = '#000';
      og.fillText(p.text, p.x + 0.4, p.y - 10 - k * 6 + 0.4);
      og.fillStyle = p.col;
      og.fillText(p.text, p.x, p.y - 10 - k * 6);
      og.globalAlpha = 1;
    }
    // AI 意向叠加：目标十字 + 自机→目标虚线 + 就地文字（原雷达缩略图的替代）
    // 受设置开关控制（默认关，避免强开盖住战场）
    const it = settings.intent && m && m.intent && Number.isFinite(m.intent.tx) && m.intent.tx >= 0 ? m.intent : null;
    // 护盾期间整块跳过：自机身上有白色气泡环时，任何青色准星/刻线都不画，避免两个图形叠一起
    const shielded = s.self && s.self.alive && (s.self.shieldTimer | 0) > 0;
    if (it && !shielded) {
      const se = s.self && s.self.alive ? s.self : null;
      // 半径固定：早前这里用 r = 9 * (1 + sin(now/320)*0.12) 做"呼吸"，
      // 结果这个青圈和目标附近的自机护盾气泡叠在一起，看起来就是"护盾在不停变大变小"。
      // 顺带：目标离自机很近时干脆不画整圈（只留四角刻线与虚线），彻底避开护盾区域。
      const r = 9;
      const nearSelf = se && Math.hypot(it.tx - se.x, it.ty - se.y) < 18;
      og.strokeStyle = 'rgba(56,189,248,.95)';
      og.lineWidth = 1;
      for (let k = 0; k < 4; k++) {
        const a = Math.PI / 4 + k * Math.PI / 2;
        og.beginPath();
        og.moveTo(it.tx + Math.cos(a) * (r - 3), it.ty + Math.sin(a) * (r - 3));
        og.lineTo(it.tx + Math.cos(a) * (r + 4), it.ty + Math.sin(a) * (r + 4));
        og.stroke();
      }
      if (!nearSelf) {
        og.beginPath(); og.arc(it.tx, it.ty, r, 0, 6.2832); og.stroke();
      }
      if (se) {
        og.strokeStyle = 'rgba(56,189,248,.5)';
        og.setLineDash([2, 3]);
        og.beginPath(); og.moveTo(se.x, se.y); og.lineTo(it.tx, it.ty); og.stroke();
        og.setLineDash([]);
      }
      const lab = it.code === 1 ? '拦敌弹' : it.code === 4 ? '拦贴基坦' : '清图目标';
      const dist = se ? Math.round(Math.hypot(it.tx - se.x, it.ty - se.y)) : null;
      const text = tr('AI 意向 · ') + tr(lab) + (dist != null ? ' ' + dist + 'px' : '');
      og.font = '700 6px system-ui, sans-serif';
      og.textAlign = 'left'; og.textBaseline = 'middle';
      const tw = og.measureText(text).width;
      let lx = it.tx + 13, ly = it.ty - 13;
      if (lx + tw + 4 > 224) lx = it.tx - 13 - tw;
      if (ly < 20) ly = it.ty + 15;
      og.fillStyle = 'rgba(4,10,18,.85)';
      og.fillRect(lx - 2, ly - 4.5, tw + 4, 9);
      og.fillStyle = '#7dd3fc';
      og.fillText(text, lx, ly);
    }
    if (!hudOn || !s || !s.grid) return;
    const self = s.self && s.self.alive ? s.self : null;
    for (const e of s.enemies || []) {
      if (!e || !e.alive) continue;
      og.strokeStyle = 'rgba(248,113,113,.85)';
      const x = e.x - 10, y = e.y - 10;
      og.beginPath();
      og.moveTo(x, y + 4); og.lineTo(x, y); og.lineTo(x + 4, y);
      og.moveTo(x + 16, y); og.lineTo(x + 20, y); og.lineTo(x + 20, y + 4);
      og.moveTo(x + 20, y + 16); og.lineTo(x + 20, y + 20); og.lineTo(x + 16, y + 20);
      og.moveTo(x + 4, y + 20); og.lineTo(x, y + 20); og.lineTo(x, y + 16);
      og.stroke();
    }
    for (const b of s.bullets || []) {
      og.strokeStyle = (b.owner | 0) >= 2 ? 'rgba(248,113,113,.9)' : 'rgba(88,166,255,.9)';
      og.beginPath();
      og.moveTo(b.x, b.y);
      og.lineTo(b.x + DX[b.dir | 0] * 22, b.y + DY[b.dir | 0] * 22);
      og.stroke();
    }
    if (self) {
      // 自机只画朝向箭头，不画圆环：圆环会和 ROM 护盾气泡叠成一团“青圈+白环”，看着像护盾坏了
      const d = self.dir | 0;
      const ax = self.x + DX[d] * 8, ay = self.y + DY[d] * 8;
      const bx = self.x + DX[d] * 13, by = self.y + DY[d] * 13;
      const nx = DY[d] * 3, ny = DX[d] * 3;        // 垂直方向偏移，画出箭头两臂
      og.strokeStyle = 'rgba(88,166,255,.85)';
      og.beginPath();
      og.moveTo(ax, ay); og.lineTo(bx, by);
      og.moveTo(bx, by); og.lineTo(bx - DX[d] * 3 + nx, by - DY[d] * 3 + ny);
      og.moveTo(bx, by); og.lineTo(bx - DX[d] * 3 - nx, by - DY[d] * 3 - ny);
      og.stroke();
    }
  }

  /* ───────────── 仪表画布 ───────────── */
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const sizes = {};
  function prep(key) {
    const c = $(key); if (!c) return;
    const w = c.clientWidth || 0;
    if (w < 40) { sizes[key] = null; return; }
    const h = c.clientHeight || 60;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const x = c.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    sizes[key] = { w, h, x };
  }

  const msHist = [];
  function drawSpark() {
    const c = sizes.spark; if (!c) return;
    const x = c.x, W = c.w, H = c.h;
    x.clearRect(0, 0, W, H);
    let mx = 4;
    for (const v of msHist) if (v > mx) mx = v;
    mx *= 1.2;
    x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 1;
    for (let i = 1; i < 4; i++) { const y = Math.round(H * i / 4) + .5; x.beginPath(); x.moveTo(0, y); x.lineTo(W, y); x.stroke(); }
    const n = msHist.length;
    if (!n) return;
    x.fillStyle = '#5d6b7c'; x.font = '10px system-ui, sans-serif';
    x.textAlign = 'left'; x.textBaseline = 'top';
    x.fillText(mx.toFixed(1) + ' ms', 4, 3);
    x.beginPath();
    for (let i = 0; i < n; i++) {
      const px = n === 1 ? W : (W - 2) * i / (n - 1) + 1;
      const py = H - 3 - (H - 18) * Math.min(1, msHist[i] / mx);
      if (i) x.lineTo(px, py); else x.moveTo(px, py);
    }
    x.strokeStyle = '#58a6ff'; x.lineWidth = 1.5; x.stroke();
    x.lineTo(W, H); x.lineTo(0, H); x.closePath();
    x.fillStyle = 'rgba(88,166,255,.12)'; x.fill();
  }

  /* 方向流：每 4 帧落一格（16 格 ≈ 64 帧 ≈ 1.07s），格内箭头=该窗口最后方向，格顶红条=窗口内开过火 */
  const dirHist = [];
  const DIR_COL = { ['-1']: '#7c8798', '0': '#60a5fa', '1': '#f0a04b', '2': '#4ade80', '3': '#c084fc' };
  const DIR_N = 16;
  function pushDirHist(d, fire, frame) {
    const slot = Math.floor(((frame | 0) || 0) / 4);
    const last = dirHist[dirHist.length - 1];
    if (last && last.slot === slot) {
      if (d !== -1) last.d = d;
      if (fire) last.f = true;
      return;
    }
    dirHist.push({ d, f: !!fire, slot });
    if (dirHist.length > DIR_N) dirHist.shift();
  }
  function dirArrow(x, cx, cy, dir, s, col) {
    const ang = dir === 0 ? -Math.PI / 2 : dir === 1 ? Math.PI : dir === 2 ? Math.PI / 2 : 0;
    x.save(); x.translate(cx, cy); x.rotate(ang);
    x.beginPath();
    x.moveTo(s * 1.25, 0);
    x.lineTo(-s * 0.85, -s * 0.95);
    x.lineTo(-s * 0.85, s * 0.95);
    x.closePath();
    x.fillStyle = col; x.fill();
    x.restore();
  }
  function drawDirFlow() {
    const c = sizes.dirFlow; if (!c) return;
    const x = c.x, W = c.w, H = c.h;
    x.clearRect(0, 0, W, H);
    const n = DIR_N, gap = 2;
    const bw = Math.max(4, (W - gap * (n - 1)) / n);
    const top = 6, bh = Math.max(8, H - top - 2);
    for (let i = 0; i < n; i++) {
      const p = i * (bw + gap);
      const h = dirHist[i];
      if (!h) {
        // 还没采到的格只留虚线框，不画底填充，避免被误读成"停"
        x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 1;
        x.setLineDash([2, 3]);
        x.strokeRect(p + .5, top + .5, bw - 1, bh - 1);
        x.setLineDash([]);
        continue;
      }
      const col = DIR_COL[String(h.d)] || '#64748b';
      const cx = p + bw / 2, cy = top + bh / 2 + 1;
      const s = Math.max(2.6, Math.min(bw * 0.36, bh * 0.34));
      // 底色淡填充，让方向一眼可辨；箭头同色加深轮廓
      x.globalAlpha = 0.26; x.fillStyle = col; x.fillRect(p, top, bw, bh); x.globalAlpha = 1;
      if (h.d === -1) {
        x.fillStyle = col;
        x.fillRect(cx - s * 1.6, cy - 1.2, s * 3.2, 2.4);
      } else {
        dirArrow(x, cx, cy, h.d, s, col);
      }
      if (h.f) { x.fillStyle = 'rgba(248,113,113,.85)'; x.fillRect(p, 0, bw, 2.5); }
      x.strokeStyle = 'rgba(255,255,255,.09)'; x.lineWidth = 1;
      x.strokeRect(p + .5, top + .5, bw - 1, bh - 1);
    }
  }

  /* 决策耗时时序条：最近 60 次单帧决策，高度按 33ms 预算归一，颜色分档 */
  function drawDecMs() {
    const c = sizes.decMs; if (!c) return;
    const x = c.x, W = c.w, H = c.h;
    x.clearRect(0, 0, W, H);
    const n = 60, bw = W / n;
    x.strokeStyle = 'rgba(255,255,255,.14)'; x.lineWidth = 1;
    const yB = Math.round(H - (H - 2) * (16.7 / 33)) + .5;
    x.beginPath(); x.moveTo(0, yB); x.lineTo(W, yB); x.stroke();
    const hist = msHist.slice(-n);
    const off = n - hist.length;
    for (let i = 0; i < hist.length; i++) {
      const v = hist[i] || 0;
      const hh = Math.max(1, (H - 2) * Math.min(1, v / 33));
      x.fillStyle = v > 25 ? '#ef4444' : v > 16.7 ? '#eab308' : '#22c55e';
      x.fillRect((off + i) * bw, H - hh, Math.max(1.2, bw - 0.8), hh);
    }
  }

  const scoreHist = [];
  let scoreLastF = -1;  function drawScoreChart() {
    const c = sizes.scoreChart; if (!c) return;
    const x = c.x, W = c.w, H = c.h;
    const padL = 44, padR = 10, padT = 10, padB = 18;
    const pw = W - padL - padR, ph = H - padT - padB;
    x.clearRect(0, 0, W, H);
    let mx = 100;
    for (const p of scoreHist) if (p.v > mx) mx = p.v;
    mx = Math.ceil(mx / 100) * 100;
    x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 1;
    x.font = '10px system-ui, sans-serif';
    x.textAlign = 'right'; x.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) {
      const y = Math.round(padT + ph * i / 3) + .5;
      x.beginPath(); x.moveTo(padL, y); x.lineTo(W - padR, y); x.stroke();
      x.fillStyle = '#5d6b7c';
      x.fillText(String(Math.round(mx * (1 - i / 3))), padL - 8, padT + ph * i / 3);
    }
    const n = scoreHist.length;
    x.textBaseline = 'top'; x.fillStyle = '#5d6b7c';
    if (n) {
      x.textAlign = 'left'; x.fillText((scoreHist[0].f / 60).toFixed(0) + 's', padL, H - padB + 4);
      x.textAlign = 'right'; x.fillText((scoreHist[n - 1].f / 60).toFixed(0) + 's', W - padR, H - padB + 4);
    }
    if (n < 2) return;
    x.beginPath();
    for (let i = 0; i < n; i++) {
      const px = padL + pw * i / (n - 1);
      const py = padT + ph * (1 - Math.min(1, scoreHist[i].v / mx));
      if (i) x.lineTo(px, py); else x.moveTo(px, py);
    }
    x.strokeStyle = '#f5c518'; x.lineWidth = 1.8; x.stroke();
    x.lineTo(padL + pw, padT + ph); x.lineTo(padL, padT + ph); x.closePath();
    x.fillStyle = 'rgba(245,197,24,.12)'; x.fill();
    const lx = padL + pw, ly = padT + ph * (1 - Math.min(1, scoreHist[n - 1].v / mx));
    x.fillStyle = '#f5c518';
    x.beginPath(); x.arc(lx, ly, 3, 0, 6.2832); x.fill();
  }

  /* ───────────── 战术地图 / 下一关 mini ───────────── */
  function tileColor(t, bits) {
    if (t > 12) return null;
    if (t <= 4) return (bits == null || (bits & 15)) ? '#c2410c' : null;
    if (t <= 9) return '#cfd8e3';
    if (t === 10) return '#1d6ef8';
    if (t === 11) return '#15803d';
    if (t === 12) return '#e5e7eb';
    return null;
  }
  function drawGridMini(c, grid, W, H, self, enemies, eagle, eagleAlive, bits) {
    const x = c.x;
    x.clearRect(0, 0, W, H);
    x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    const T = Math.floor(Math.min(W, H) / 13);
    const ox = Math.floor((W - T * 13) / 2), oy = Math.floor((H - T * 13) / 2);
    for (let r = 0; r < 13; r++) for (let k = 0; k < 13; k++) {
      if (!grid[r]) continue;
      const col = tileColor(grid[r][k], bits ? bits[r][k] : 15);
      if (col) { x.fillStyle = col; x.fillRect(ox + k * T, oy + r * T, T, T); }
    }
    const P = v => [ox + (v.x - 8 - 16) / 16 * T, oy + (v.y - 8 - 16) / 16 * T];
    if (eagle) { const [X, Y] = P(eagle); x.fillStyle = eagleAlive ? '#e5e7eb' : '#7f1d1d'; x.fillRect(X, Y, T, T); }
    for (const e of enemies || []) {
      if (!e || !e.alive || e.spawnAnim > 0) continue;
      const [X, Y] = P(e); x.fillStyle = '#f87171'; x.fillRect(X, Y, T, T);
    }
    if (self && self.alive && !(self.spawnAnim > 0)) {
      const [X, Y] = P(self); x.fillStyle = '#f5c518'; x.fillRect(X, Y, T, T);
    }
  }
  function drawMini(s) {
    const c = sizes.mapCv; if (!c) return;
    if (s && s.grid) {
      drawGridMini(c, s.grid, c.w, c.h, s.self, s.enemies, s.eagle || { x: 120, y: 216 }, s.eagleAlive, s.brickBits);
    } else {
      const grid = staticGrid(latest ? latest.level : 1);
      if (grid) drawGridMini(c, grid, c.w, c.h, null, null, { x: 120, y: 216 }, true, null);
    }
  }
  /* MPC rollout 示意 */
  const TREE_DIRS = [-1, 0, 1, 2, 3];
  function drawTree(m) {
    const c = sizes.tree; if (!c) return;
    const x = c.x, W = c.w, H = c.h;
    x.clearRect(0, 0, W, H);
    const dir = m && m.lastAction ? m.lastAction.dir : -1;
    const fire = m && m.lastAction ? !!m.lastAction.fire : false;
    const x0 = 48, x1 = Math.max(x0 + 60, W - 100), y0 = H / 2;
    const ys = [];
    for (let i = 0; i < 5; i++) ys.push(18 + (H - 36) * i / 4);
    const c1 = x0 + (x1 - x0) * 0.45;
    const bez = (i, t) => {
      const u = 1 - t;
      const bx = u * u * u * x0 + 3 * u * u * t * c1 + 3 * u * t * t * c1 + t * t * t * x1;
      const by = u * u * u * y0 + 3 * u * u * t * y0 + 3 * u * t * t * ys[i] + t * t * t * ys[i];
      return [bx, by];
    };
    for (let i = 0; i < 5; i++) {
      const d = TREE_DIRS[i], on = d === dir;
      x.strokeStyle = on ? 'rgba(88,166,255,.95)' : 'rgba(255,255,255,.12)';
      x.lineWidth = on ? 2 : 1;
      x.beginPath(); x.moveTo(x0, y0); x.bezierCurveTo(c1, y0, c1, ys[i], x1, ys[i]); x.stroke();
      x.fillStyle = on ? '#58a6ff' : 'rgba(255,255,255,.2)';
      x.beginPath(); x.arc(x1, ys[i], on ? 4.5 : 3, 0, 6.2832); x.fill();
      x.font = (on ? '700 ' : '400 ') + '11px system-ui, sans-serif';
      x.fillStyle = on ? '#e9eef5' : '#5d6b7c';
      x.textAlign = 'left'; x.textBaseline = 'alphabetic';
      x.fillText(tr(d < 0 ? '停' : DIRNAME[d]), x1 + 12, ys[i] + 4);
      if (on) { x.fillStyle = '#f5c518'; x.fillText(tr(fire ? '执行 + 开火' : '执行'), x1 + 34, ys[i] + 4); }
    }
    x.fillStyle = '#58a6ff';
    x.beginPath(); x.arc(x0, y0, 5, 0, 6.2832); x.fill();
    x.fillStyle = '#5d6b7c'; x.font = '10px system-ui, sans-serif';
    x.textAlign = 'left'; x.textBaseline = 'alphabetic';
    x.fillText('s_t', 6, y0 + 4);
  }

  /* ───────────── sprite 图标（图例 / 装甲 / 命数） ───────────── */
  function sprIcon(name, size, rot) {
    const c = document.createElement('canvas');
    c.width = size * B; c.height = size * B;
    c.style.width = size + 'px'; c.style.height = size + 'px';
    const x = c.getContext('2d');
    x.setTransform(B, 0, 0, B, 0, 0);
    x.imageSmoothingEnabled = false;
    sf(x, name, 0, 0, size, size, rot || 0);
    return c;
  }
  function puCanvas(type) {
    const c = document.createElement('canvas');
    c.width = 16 * B; c.height = 16 * B;
    const x = c.getContext('2d');
    x.setTransform(B, 0, 0, B, 0, 0);
    x.imageSmoothingEnabled = false;
    sf(x, PU_SPR[type] || 'star', 0, 0, 16, 16);
    return c;
  }
  function puChip(type, sub, cls) {
    const d = document.createElement('div');
    d.className = 'tt' + (cls ? ' ' + cls : '');
    d.appendChild(puCanvas(type));
    d.appendChild(document.createTextNode(PU_NAME[type] || String(type)));
    if (sub) { const sp = document.createElement('span'); sp.className = 'fr'; sp.textContent = sub; d.appendChild(sp); }
    return d;
  }
  function puTile(type, sub, title, empty) {
    const d = document.createElement('div');
    d.className = 'ptile' + (empty ? ' slot-empty' : '');
    if (title) d.title = title;
    d.appendChild(puCanvas(type));
    const b = document.createElement('b');
    b.textContent = PU_NAME[type] || String(type);
    d.appendChild(b);
    const sp = document.createElement('span');
    sp.textContent = empty ? '' : (sub || '');
    d.appendChild(sp);
    return d;
  }

  /* ───────────── 图例（10 项一行排布） ───────────── */
  function buildLegendAll() {
    const lg = $('lgAll');
    if (!lg) return;
    lg.innerHTML = '';
    const rows = [];
    const ic = ['eD', 'eFast', 'ePow', 'eArm'];
    for (let i = 0; i < 4; i++) rows.push({ icon: ic[i], name: ENEMY_NAME[i], desc: ENEMY_TRAIT[i] });
    for (let t = 0; t < 6; t++) rows.push({ icon: PU_SPR[t], name: PU_NAME[t], desc: PU_EFFECT[t] });
    for (const r of rows) {
      const li = document.createElement('li');
      li.title = r.name + ' · ' + r.desc;
      li.appendChild(sprIcon(r.icon, 18));
      const n = document.createElement('span');
      n.className = 'lgName'; n.textContent = r.name;
      const d = document.createElement('span');
      d.className = 'lgDesc'; d.textContent = r.desc;
      li.appendChild(n); li.appendChild(d);
      lg.appendChild(li);
    }
  }
  const lgT = $('legendToggle'), lgB = $('legendBody');
  function toggleLegend() {
    if (!lgB) return;
    const closed = lgB.classList.toggle('collapsed');
    if (lgT) { lgT.classList.toggle('closed', closed); const em = lgT.querySelector('em'); if (em) em.textContent = '敌坦四型 · 道具六种 · ' + (closed ? '点击展开' : '点击收起'); }
  }
  if (lgT) { lgT.onclick = toggleLegend; lgT.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLegend(); } }; }

  /* ───────────── 35 关时间轴 ───────────── */
  const cleared = new Set();
  const LS_KEY = 'battlecitybot.cleared';
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    if (Array.isArray(raw)) raw.forEach(n => { if (n >= 1 && n <= 35) cleared.add(n | 0); });
  } catch (e) { /* 忽略 */ }
  function saveCleared() { try { localStorage.setItem(LS_KEY, JSON.stringify(Array.from(cleared))); } catch (e) { /* 忽略 */ } }
  const tlBtns = [], segEls = [];
  (function buildTl() {
    const box = $('tl'), seg = $('progSeg');
    if (!box || !seg) return;
    for (let i = 1; i <= 35; i++) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'node';
      b.title = '第 ' + i + ' 关（点击开始，沿用当前种子）';
      b.innerHTML = '<span class="n">' + i + '</span><i class="d"></i>';
      b.onclick = () => startLevel(i, +$('seed').value || 1);
      box.appendChild(b); tlBtns.push(b);
      const s = document.createElement('i');
      s.title = '第 ' + i + ' 关';
      seg.appendChild(s); segEls.push(s);
    }
  })();
  let tlKey = '';
  function syncTl(level) {
    const key = level + '|' + Array.from(cleared).join(',');
    if (key === tlKey) return;
    tlKey = key;
    for (let i = 0; i < tlBtns.length; i++) {
      const on = i + 1 === level, done = cleared.has(i + 1);
      tlBtns[i].classList.toggle('cur', on);
      tlBtns[i].classList.toggle('done', done);
      segEls[i].classList.toggle('on', done);
      segEls[i].classList.toggle('cur', on);
    }
    setText('sDone', cleared.size);
    setText('pDone', cleared.size);
    setText('pPct', Math.round(cleared.size / 35 * 100) + '%');
    rpRecRender();
  }

  /* ───────────── 设置 ───────────── */
  const SET_KEY = 'battlecitybot.settings.v4';
  const CARD_KEYS = ['battle', 'replay', 'score', 'enemy', 'inspector', 'legend', 'log', 'campaign'];
  const settings = { sfx: true, bgm: true, hud: false, intent: false, decor: true, popup: true, vol: 70, cards: {} };
  // 默认只开战况区 7 卡 + 图例 + 事件流；下一关/得分曲线/战役记录在设置里可开
  const CARD_ON = ['battle', 'replay', 'enemy', 'inspector', 'legend', 'log'];
  CARD_KEYS.forEach(k => { settings.cards[k] = CARD_ON.indexOf(k) >= 0; });
  try {
    const raw = JSON.parse(localStorage.getItem(SET_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (typeof raw.sfx === 'boolean') settings.sfx = raw.sfx;
      if (typeof raw.bgm === 'boolean') settings.bgm = raw.bgm;
      // hud / intent（战场叠加：敌坦四角框、弹道线、自机箭头、AI 意向准星）故意不恢复：
      // 它们会画在自机周围，和 ROM 的白色护盾气泡糊成一个"会动的圆/四个角"，被当成护盾坏了。
      // 每次打开默认关；要看得在设置里当场点开（刷新即失效）。
      if (typeof raw.decor === 'boolean') settings.decor = raw.decor;
      if (typeof raw.popup === 'boolean') settings.popup = raw.popup;
      if (typeof raw.vol === 'number') settings.vol = raw.vol;
      if (raw.cards && typeof raw.cards === 'object') for (const k of CARD_KEYS) if (typeof raw.cards[k] === 'boolean') settings.cards[k] = raw.cards[k];
    }
  } catch (e) { /* 忽略 */ }
  function saveSettings() { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch (e) { /* 忽略 */ } }
  function applySettings() {
    hudOn = settings.hud;
    document.body.classList.toggle('noDecor', !settings.decor);
    for (const k of CARD_KEYS) {
      const node = document.querySelector('.card[data-card="' + k + '"]');
      if (node) node.hidden = !settings.cards[k];
    }
    const os = $('optSfx'); if (os) os.checked = settings.sfx;
    const ob = $('optBgm'); if (ob) ob.checked = settings.bgm;
    const oh = $('optHud'); if (oh) oh.checked = settings.hud;
    const oi = $('optIntent'); if (oi) oi.checked = settings.intent;
    const od = $('optDecor'); if (od) od.checked = settings.decor;
    const op = $('optPopup'); if (op) op.checked = settings.popup;
    const ovo = $('optVol'); if (ovo) ovo.value = String(settings.vol);
    const ovv = $('volVal'); if (ovv) ovv.textContent = String(settings.vol);
    const tv = $('topVol'); if (tv) tv.value = String(settings.vol);
    const tvv = $('topVolVal'); if (tvv) tvv.textContent = String(settings.muted ? 0 : settings.vol);
    const tm = $('btnMute');
    if (tm) { tm.textContent = settings.muted ? '取消静音' : '静音'; tm.setAttribute('aria-pressed', settings.muted ? 'true' : 'false'); tm.classList.toggle('on', !!settings.muted); }
    document.querySelectorAll('.settings input[data-card]').forEach(i => {
      i.checked = settings.cards[i.getAttribute('data-card')];
    });
    if (!hudOn) og.clearRect(16, 16, FIELD, FIELD);
    if (!settings.bgm) stopBgm();
    setVol();
    fit();
  }

  /* ───────────── 原版音频：NES APU 引擎（assets/nes-sound.js，ROM 序列） ─────────────
   * 不再自己合成旋律：直接跑原版 ROM 的音效序列表（$EA7E SoundEngineTick），
   * 每帧 tick 一次，四个 APU 通道按 ROM 优先级抢占。
   */
  // 100% 音量时的主增益。原值 0.3 太低（pulse 满幅只有 0.15），用户开到
  // 100 仍嫌小 → 抬到 0.8 满幅，削波由 nes-sound.js 里的压缩限幅兜住。
  const AUDIO_MAX = 1.0;
  function audioVol() {
    if (settings.muted) return 0;
    // 标题页演示不发声：masterGain 直接压到 0，点「开始」后 startLevel 里 ensureAudio() 会把音量重设回来
    if (!userStarted) return 0;
    return clamp((settings.vol == null ? 70 : settings.vol) / 100, 0, 1);
  }
  function ensureAudio() {
    if (typeof initAudio !== 'function') return false;
    try { initAudio(); } catch (e) { return false; }
    if (typeof masterGain !== 'undefined' && masterGain) masterGain.gain.value = AUDIO_MAX * audioVol();
    if (typeof audioCtx !== 'undefined' && audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    return true;
  }
  function setVol() {
    if (typeof masterGain !== 'undefined' && masterGain) masterGain.gain.value = AUDIO_MAX * audioVol();
  }
  // 同种音效去重：原版一帧只写一次音效寄存器，网页若一帧内连打 3 发
  // 会把同一条 3~4 步的打击序列反复重启，听起来就是“咔咔”断音。
  const SFX_GAP = { fire: 70, boom: 60, brick: 25, steel: 25, armor: 80, pick: 150, appear: 250, alarm: 400, fail: 500, clear: 500 };
  const sfxLastT = {};
  function sfxGate(kind) {
    const gap = SFX_GAP[kind];
    if (!gap) return true;
    const t = performance.now();
    if (sfxLastT[kind] != null && t - sfxLastT[kind] < gap) return false;
    sfxLastT[kind] = t;
    return true;
  }
  function sfx(kind, ev) {
    if (!userStarted) return;            // 标题页演示：一律不出声（点「开始」之后的正式局才播）
    if (!settings.sfx) return;
    if (!ev && !sfxGate(kind)) return;   // ev=true：服务端精确事件，不再按墙上时间节流
    if (!ensureAudio()) return;
    try {
      if (kind === 'fire') sfxPlayerFire();
      else if (kind === 'killEnemy') sfxEnemyKill();      // 槽 10 敌坦爆炸（短噪声）
      else if (kind === 'killPlayer') sfxPlayerKill();    // 槽 7  玩家坦爆炸（长扫频）
      else if (kind === 'killHQ') sfxHQKill();            // 槽 11+7 基地爆炸
      else if (kind === 'brick') sfxBrickHit();
      else if (kind === 'steel') sfxSteelHit();
      else if (kind === 'armor') sfxArmorHit();
      else if (kind === 'pick') sfxPowerUpCollect();
      else if (kind === 'appear') sfxPowerUpAppear();
      else if (kind === 'start') { if (settings.bgm) startBGM(); sfxEngineStart(); }
      else if (kind === 'clear') sfxStageClear();
      else if (kind === 'fail') sfxGameOver();
      else if (kind === 'lifeUp') sfxLifeUp(0);
      else if (kind === 'victory') sfxVictory();
      else if (kind === 'tallyTick') sfxTallyTick();
      else if (kind === 'tallyDone') sfxTallyDone();
      else if (kind === 'bgm') { if (settings.bgm) startBgm(); }
      else if (kind === 'engineStart') sfxEngineStart();
    } catch (e) { /* 静默 */ }
  }

  /* ── 服务端音效事件 ────────────────────────────────────────────────
     无头游戏核心在 ROM 的真实触发点把音效名入队，服务端随快照下发。
     这里按单调 id 去重后播放；收到事件流后，前端的「快照差分音效」全部关掉，
     只保留服务端没有对应事件的项（BGM/引擎启动、玩家爆炸、基地爆炸里的槽 7）。
     之前音效全靠 30Hz 快照差分反推，开火、砖/钢命中、装甲命中这类单帧事件
     经常整段漏掉，这是「吞声音」的根因。 */
  const SFX_EVT_MAP = {
    sfxPlayerFire: 'fire', sfxBrickHit: 'brick', sfxSteelHit: 'steel',
    sfxArmorHit: 'armor', sfxEntityKill: 'killEnemy', sfxEagleHit: 'killHQ',
    sfxPowerUpAppear: 'appear', sfxPowerUpCollect: 'pick', sfxLifeUp: 'lifeUp',
    sfxStageClear: 'clear', sfxGameOver: 'fail', sfxVictory: 'victory',
    sfxTallyTick: 'tallyTick', sfxTallyDone: 'tallyDone',
    startBGM: 'bgm', sfxEngineStart: 'engineStart',
  };
  let lastEvId = 0, serverSfx = false, evInit = false;
  function playServerSfx(m) {
    if (!m || !Array.isArray(m.sfx)) return;
    serverSfx = true;
    if ((m.sfxSeq | 0) < lastEvId) lastEvId = 0;
    if (!evInit) {                        // 首帧只对齐游标：历史音效已经过去了，不该再补播
      evInit = true;
      if (m.sfx.length) lastEvId = Math.max(lastEvId, m.sfx[m.sfx.length - 1].i | 0);
      return;
    }
    const seen = new Set();          // 同一游戏帧同类只响一次（原版一帧只写一次音效寄存器）
    for (let k = 0; k < m.sfx.length; k++) {
      const e = m.sfx[k];
      const id = e.i | 0;
      if (id <= lastEvId) continue;
      if (id - lastEvId > 120) { lastEvId = id; continue; }   // 落后太多：只追游标，不补放陈旧音效
      lastEvId = id;
      const kind = SFX_EVT_MAP[e.n];
      if (!kind) continue;
      const key = kind + '@' + (e.f | 0);
      if (seen.has(key)) continue;
      seen.add(key);
      sfx(kind, true);
    }
  }
  function sfxEv(kind) { if (!serverSfx) sfx(kind); }
  let sndClock = null;
  function startSoundClock() {
    if (sndClock) return;
    sndClock = setInterval(() => {
      if (!settings.sfx) return;
      try { if (typeof soundTick === 'function' && typeof audioCtx !== 'undefined' && audioCtx) soundTick(); } catch (e) {}
    }, 16);
  }

  /* 原版 BGM：ROM $81C5 只在开场触发一次、放完即止（没有循环 BGM） */
  function startBgm() {
    if (!userStarted) return;            // 演示期不启动 ROM 音序器
    if (!settings.bgm || !settings.sfx) return;
    if (!ensureAudio()) return;
    try { startBGM(); } catch (e) {}
  }
  function stopBgm() { try { stopBGM(); } catch (e) {} }
  // 首次手势解锁音频
  ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, () => {
    ensureAudio();
    startSoundClock();
  }, { once: false }));
  startSoundClock();

  /* ───────────── 布局 ───────────── */
  function fit() {
    const W = window.innerWidth, H = window.innerHeight;
    const topH = (document.querySelector('.top') || {}).offsetHeight || 64;
    const sideMin = 470;                          // 右栏最小可读宽度
    // 竖屏/窄窗：单列（整页滚动，见 shell.css 的 1320px 断点）
    if (W < 1100) {
      const sc1 = clamp(Math.round((W - 56) / FIELD), 1, 6);
      if (sc1 !== SC) { SC = sc1; applyScale(); }
      const lay = $('layout'); if (lay) lay.style.gridTemplateColumns = 'minmax(0,1fr)';
      refitAux();
      return;
    }
    // 双列：战场必须同时塞进「剩余高度」和「总宽 - 右栏最小宽」
    const legH = H > 860 ? 54 : 0;                 // 矮屏隐藏图例条（见 shell.css）
    const availH = H - topH - 26 - 22 - legH;
    const availW = W - sideMin - 70;
    const sc = clamp(Math.floor(Math.min(availW, availH) / FIELD), 2, 6);
    if (sc !== SC) { SC = sc; applyScale(); }
    const wide = W - (FIELD * sc + 20 + 40) >= sideMin;
    const lay = $('layout');
    if (lay) {
      lay.style.gridTemplateColumns = wide
        ? 'calc(var(--stageW) + 20px) minmax(0,1fr)'
        : 'minmax(0,1fr)';
    }
    refitAux();
  }

  function fitLogFill() {
    const side = el('side'); if (!side) return;
    const card = side.querySelector('[data-card=\"log\"]'); if (!card) return;
    card.style.height = '';
    const sr = side.getBoundingClientRect(), cr = card.getBoundingClientRect();
    const restBelow = Math.round(sr.bottom - cr.bottom - 18);
    if (restBelow > 24) card.style.height = Math.round(cr.height + restBelow) + 'px';
  }

  function refitAux() {
    prep('spark'); prep('tree'); prep('scoreChart'); prep('mapCv'); prep('dirFlow'); prep('decMs');
    fitLogFill();
    if (latest) {
      drawSpark(); drawTree(latest); drawScoreChart();
      drawMini(latest.state);
      render(latest.state);
      drawOverlay(latest.state, latest);
    }
  }

  /* ───────────── 基地告急：连续 20 帧才成立，杜绝进出阈值抖动 ───────────── */
  function alarmRaw(s) {
    if (!s || !s.grid) return '';
    const eagle = s.eagle || { x: 120, y: 216 };
    for (const b of s.bullets || []) {
      if ((b.owner | 0) >= 2 && (b.dir | 0) === 2 && Math.abs(b.x - eagle.x) <= 8 && b.y >= 200) {
        return '敌弹已进入基地走廊';
      }
    }
    let nd = Infinity;
    for (const e of s.enemies || []) {
      if (!e || !e.alive) continue;
      const d = Math.hypot(e.x - eagle.x, e.y - eagle.y);
      if (d < nd) nd = d;
    }
    if (nd < 32) return '敌坦贴近基地 ' + Math.round(nd) + 'px';
    return '';
  }
  let alarmRun = 0, alarmOn = false, alarmWhy = '';
  function updateAlarm(s) {
    const why = alarmRaw(s);
    alarmRun = why ? alarmRun + 1 : 0;
    const on = alarmRun >= 20;
    if (why) alarmWhy = why;
    if (on !== alarmOn) {
      alarmOn = on;
      setClass('alarmFrame', 'on', on);
      const banner = $('alarmBanner');
      if (banner) banner.hidden = !on;
      // 原版没有“告急哨音”，这里只保留红框视觉，不发声
    }
    if (on) setText('alarmText', alarmWhy);
  }

  /* ───────────── 快照 → DOM ───────────── */
  let prev = null;
  let rxCount = 0, rxRate = 0, rxT0 = performance.now();
  let fBase = -1, fT0 = 0, fpsMeasured = 0;
  let continuous = true, heldClear = false;
  let campKey = '', shownResultKey = '';
  let armKey = '', toastKey = '', pkKey = '';
  let wasSelecting = false, selT0 = 0;

  function resetLevelState() {
    scoreHist.length = 0; scoreLastF = -1;
    heldClear = false; prev = null; shownResultKey = '';
    armKey = ''; toastKey = ''; pkKey = '';
    alarmRun = 0; alarmOn = false; setClass('alarmFrame', 'on', false);
    const banner = $('alarmBanner'); if (banner) banner.hidden = true;
    booms.length = 0;
  }

  function noteEvents(m, s) {
    const frame = s ? (s.frame | 0) : null;
    if (!prev) prev = {};
    if (prev.level !== undefined && prev.level !== m.level) {
      log('进入第 ' + m.level + ' 关（种子 ' + m.seed + '）', 'ev', frame);
      scoreHist.length = 0; scoreLastF = -1;
      prev.pkLen = undefined; prev.deaths = undefined; prev.kills = null; prev.bits = null;
      heldClear = false;
      if (!serverSfx) sfx('start');     // 服务端会随开局下发 BGM/引擎事件，事件模式下不再重复播
    }
    if (s && prev.eagleAlive === true && s.eagleAlive === false) {
      log('基地被毁', 'bad', frame);
      if (serverSfx) sfxPlayerKill();   // 槽 11 由服务端事件播，这里只补原版的槽 7 玩家爆炸
      else sfx('killHQ');               // 槽 11 HQExplode + 槽 7 PlayerExplode
    }
    if (m.outcome && m.outcome !== prev.outcome) {
      const oi = outcomeInfo(m.outcome);
      if (m.outcome === 'clear') {
        cleared.add(m.level); saveCleared();
        log('第 ' + m.level + ' 关通关' + (m.level < 35 ? (continuous ? ' → 自动进入下一关' : ' → 停在结算') : '，35 关全部完成'), 'good', frame);
        sfxEv('clear');
      } else { log('第 ' + m.level + ' 关结束：' + oi.t, 'bad', frame); sfxEv('fail'); }
    }
    if (s && s.killCounts && prev.kills) {
      for (let i = 0; i < 4; i++) {
        const d = (s.killCounts[i] | 0) - (prev.kills[i] | 0);
        if (d > 0) {
          log('击毁 ' + ENEMY_NAME[i] + ' 敌坦 ×' + d, 'ev', frame);
          sfxEv('killEnemy');
          const pe = prev.enemyPos;
          if (pe) {
            for (let k = 0; k < pe.length; k++) {
              const cur = (s.enemies || [])[k];
              if (pe[k] && !(cur && cur.alive)) {
                addPopup(pe[k].x, pe[k].y, tr('击毁 ' + ENEMY_NAME[i]), ENEMY_COL[i]);
                addBoom(pe[k].x, pe[k].y);
              }
            }
          }
        }
      }
    }
    const deaths = m.stats ? (m.stats.deaths | 0) : 0;
    if (prev.deaths !== undefined && deaths > prev.deaths) {
      log('阵亡 +' + (deaths - prev.deaths) + '（本关累计 ' + deaths + ' 次）', 'warn', frame);
      sfx('killPlayer');
      if (s && s.self) addBoom(s.self.x, s.self.y);
    }
    const pk = (m.stats && m.stats.pickups) ? m.stats.pickups : [];
    if (prev.pkLen !== undefined && pk.length > prev.pkLen) {
      for (let i = prev.pkLen; i < pk.length; i++) {
        const t = pk[i].type | 0;
        log('拾取道具：' + (PU_NAME[t] || t) + '（' + (PU_EFFECT[t] || '') + '）', 'good', pk[i].frame != null ? pk[i].frame : frame);
        sfxEv('pick');
        if (s && s.self) addPopup(s.self.x, s.self.y, '+' + (PU_NAME[t] || t), '#f5c518');
      }
    }
    // ROM $E693 BulletHitCheck 的两条音效，只有玩家子弹(owner<2)才触发：
    //   命中钢 → $030D=1 → STEEL_HIT（金属弹开音）
    //   命中砖（该象限还在）→ $030C=1 → BRICK_HIT（碎砖闷响）
    // 敌方子弹打墙在原版里完全无声，之前对全员发声是“听着不对”的主因。
    if (s && s.grid && s.brickBits && prev.bullets && prev.level === m.level) {
      const now = s.bullets || [];
      const cnt = new Map();
      for (const b of now) {
        const k = (b.owner | 0) + '/' + (b.dir | 0);
        cnt.set(k, (cnt.get(k) || 0) + 1);
      }
      // 按 ROM 口径判一个点撞到什么：砖看 brickBits 象限，钢看残缺块的 STEEL_BLOCK 掩码
      const STEEL_BLOCK = [0b1010, 0b1100, 0b0101, 0b0011];
      const hitKind = (px, py) => {
        const col = Math.floor((px - 16) / 16), row = Math.floor((py - 16) / 16);
        if (col < 0 || col > 12 || row < 0 || row > 12) return null;
        // 一律对照上一帧的地图/砖位：这一帧被这发打掉的格子已经变了
        const prow = prev.grid && prev.grid[row];
        const t = prow ? prow[col] : (s.grid[row] ? s.grid[row][col] : 13);
        if (!(t >= 0) || t > 12) return null;                      // 13 = 空
        const lx = px - (16 + col * 16), ly = py - (16 + row * 16);
        const bit = 1 << ((ly >= 8 ? 1 : 0) * 2 + (lx >= 8 ? 1 : 0));
        if (t === 9) return 'steel';
        if (t >= 5 && t <= 8) return (STEEL_BLOCK[t - 5] & bit) ? 'steel' : null;
        if (t <= 4) {
          const br = prev.bits && prev.bits[row];
          return (br && (br[col] & bit)) ? 'brick' : null;
        }
        return null;                                               // 水/树/冰：子弹穿过
      };
      for (const pb of prev.bullets) {
        const k = pb.owner + '/' + pb.dir;
        const n = cnt.get(k) || 0;
        if (n > 0) { cnt.set(k, n - 1); continue; }
        if (pb.owner >= 2) continue;                               // 敌弹无声
        const hor = pb.dir & 1;                                    // 1=left 3=right
        const ppx = hor ? 0 : 1, ppy = hor ? 1 : 0;                // 垂直方向偏移
        const dx = pb.dir === 1 ? -1 : pb.dir === 3 ? 1 : 0;
        const dy = pb.dir === 0 ? -1 : pb.dir === 2 ? 1 : 0;
        let steel = false, brick = false;
        // 探针 A：弹体本身；再补一个沿飞行方向前探 3px（子弹每帧最多走 4px，落点常在下一格）
        // 探针 C：ROM 的垂直 -1 探针（子弹卡在格缝时靠它判命中）
        for (const [qx, qy] of [[pb.x, pb.y], [pb.x + dx * 3, pb.y + dy * 3], [pb.x - ppx, pb.y - ppy]]) {
          const kind = hitKind(qx, qy);
          if (kind === 'steel') steel = true;
          else if (kind === 'brick') brick = true;
        }
        if (steel) sfxEv('steel');
        else if (brick) sfxEv('brick');
      }
    }
    // 装甲敌坦每挨一发玩家子弹（未被击毁）→ 原版 ARMOR_HIT $030E
    if (s && prev.arm && prev.level === m.level) {
      const arm = (s.enemies || []).map(e => (e && e.alive && e.type === 3) ? (e.armorHits | 0) : -1);
      for (let i = 0; i < arm.length; i++) {
        if (prev.arm[i] >= 0 && arm[i] > prev.arm[i]) { sfxEv('armor'); break; }
      }
    }
    let own = 0;
    for (const b of (s && s.bullets) || []) if ((b.owner | 0) < 2) own++;
    if (prev.own !== undefined && own > prev.own) { sfxEv('fire'); fireFlash = performance.now(); }
    // 敌方开火：ROM 里 Snd_Shoot 只在玩家分支置位（源码注释 "Enemy shots don't sound"），此处不发声
    // 场上出现道具 → 原版 POWERUP_APPEAR
    const puId = (s && s.powerUp) ? ((s.powerUp.type | 0) + '@' + (s.powerUp.x | 0) + ',' + (s.powerUp.y | 0)) : '';
    if (prev.puId !== undefined && puId && puId !== prev.puId) sfxEv('appear');
    if (prev.running !== undefined && prev.running !== m.running && !m.outcome) log(m.running ? '继续运行' : '已暂停', '', frame);
    // 引擎声（ROM $9B34 TANK_ENGINE）：原版是「移动时持续响的循环音」，不是每步重播
    // AI 是逐帧微操，若每帧一顿就 stop/start，引擎会碎成一串噪音 → 200ms 迟滞
    if (s && s.self) {
      const moved = prev.selfX !== undefined && (s.self.x !== prev.selfX || s.self.y !== prev.selfY) && s.self.alive && !(s.self.spawnAnim > 0);
      if (moved) engineT = performance.now();
      if (!engineOn && moved) { engineOn = true; if (settings.sfx && userStarted) { ensureAudio(); try { sfxStartEngine(); } catch (e) {} } }
      else if (engineOn && performance.now() - engineT > 200) { engineOn = false; try { sfxStopEngine(); } catch (e) {} }
    }
    prev = {
      level: m.level, outcome: m.outcome, running: m.running,
      kills: s && s.killCounts ? s.killCounts.slice() : null,
      enemyPos: (s && s.enemies) ? s.enemies.map(e => (e && e.alive) ? { x: e.x, y: e.y } : null) : null,
      bits: s && s.brickBits ? s.brickBits : null,
      grid: s && s.grid ? s.grid.map(r => r.slice()) : null,
      bullets: (s && s.bullets) ? s.bullets.map(b => ({ owner: b.owner | 0, dir: b.dir | 0, x: b.x | 0, y: b.y | 0 })) : null,
      arm: (s && s.enemies) ? s.enemies.map(e => (e && e.alive && e.type === 3) ? (e.armorHits | 0) : -1) : null,
      deaths, pkLen: pk.length, own,
      selfX: s && s.self ? s.self.x : undefined,
      selfY: s && s.self ? s.self.y : undefined,
      foe: (s && s.bullets) ? s.bullets.filter(b => (b.owner | 0) >= 2).length : 0,
      puId: (s && s.powerUp) ? ((s.powerUp.type | 0) + '@' + (s.powerUp.x | 0) + ',' + (s.powerUp.y | 0)) : '',
    };
  }

  function renderCampaign(camp) {
    const key = (camp ? camp.length : 0) + '|' + (camp && camp.length ? (camp[camp.length - 1].level + ',' + camp[camp.length - 1].frames + ',' + camp[camp.length - 1].score) : '');
    if (key === campKey) return;
    campKey = key;
    const body = $('campBody'); if (!body) return;
    let nClear = 0;
    if (camp) for (const c of camp) if (c.outcome === 'clear') nClear++;
    setText('pCampDone', nClear);
    if (!camp || !camp.length) {
      body.innerHTML = '<tr class="empty"><td colspan="8">暂无记录</td></tr>';
      setText('campSum', 0); setText('campClear', 0); setText('sCamp', 0);
      return;
    }
    let html = '';
    for (let i = 0; i < camp.length; i++) {
      const c = camp[i], oi = outcomeInfo(c.outcome);
      html += '<tr><td>' + (i + 1) + '</td><td>' + c.level + '</td><td>' + c.seed + '</td>' +
        '<td class="res ' + oi.c + '">' + oi.t + '</td>' +
        '<td>' + (c.sec != null ? Number(c.sec).toFixed(1) + 's' : '—') + '</td>' +
        '<td>' + (c.kills | 0) + '</td><td>' + (c.deaths | 0) + '</td><td>' + (c.score | 0) + '</td></tr>';
    }
    body.innerHTML = html;
    setText('campSum', camp.length); setText('campClear', nClear); setText('sCamp', camp.length);
  }

  function renderResult(m) {
    const card = $('resultCard'); if (!card) return;
    const camp = m.campaign || [];
    let rec = null;
    if (m.outcome) for (let i = camp.length - 1; i >= 0; i--) if (camp[i].level === m.level && camp[i].seed === m.seed) { rec = camp[i]; break; }
    const key = rec ? (rec.level + '|' + rec.seed + '|' + rec.frames + '|' + rec.outcome) : 'none';
    if (key === shownResultKey) return;
    shownResultKey = key;
    if (!rec) { card.hidden = true; return; }
    const oi = outcomeInfo(rec.outcome);
    card.hidden = false;
    card.className = 'card result c12 ' + oi.c;
    setText('rMeta', '第 ' + rec.level + ' 关 · 种子 ' + rec.seed);
    setText('rOutcome', oi.t);
    setText('rSec', rec.sec != null ? Number(rec.sec).toFixed(1) + 's' : '—');
    setText('rKills', rec.kills | 0); setText('rDeaths', rec.deaths | 0); setText('rScore', rec.score | 0);
    const kt = rec.killsByType || [0, 0, 0, 0];
    let h = '击杀分型：';
    for (let i = 0; i < 4; i++) h += ENEMY_NAME[i] + ' <b>' + (kt[i] | 0) + '</b>' + (i < 3 ? ' · ' : '');
    setHtml('rTypes', h);
    const pks = rec.pickups || [];
    setText('rPick', pks.length ? ('拾取道具（' + pks.length + '）：' + pks.map(p => PU_NAME[p.type | 0] || p.type).join('、')) : '拾取道具：无');
  }

  /* 道具拾取：恒定 8 槽（未拾取灰置） */
  function renderPickups(m) {
    const pk = (m.stats && m.stats.pickups) ? m.stats.pickups : [];
    const key = m.level + '|' + m.seed + '|' + pk.length;
    if (key === pkKey && !puDirty) return;
    pkKey = key;
    puDirty = false;
    const box = $('pickups'); if (!box) return;
    box.innerHTML = '';
    for (let i = 0; i < 8; i++) {
      if (i < pk.length) {
        const t = pk[i].type | 0;
        box.appendChild(puTile(t, pk[i].frame != null ? ('帧 ' + pk[i].frame) : '', '', false));
      } else {
        box.appendChild(puTile(i % 6, '', '', true));
      }
    }
  }

  /* 场内 chip 排：场上道具 + 最近拾取 */
  function renderToasts(m, s) {
    const pk = (m.stats && m.stats.pickups) ? m.stats.pickups : [];
    const onField = (s && s.powerUp) ? (s.powerUp.type | 0) : -1;
    const key = m.level + '|' + m.seed + '|' + pk.length + '|' + onField;
    if (key === toastKey) return;
    toastKey = key;
    const box = $('toasts'); if (!box) return;
    box.innerHTML = '';
    if (onField >= 0) box.appendChild(puChip(onField, '场上', 'onfield'));
    const from = Math.max(0, pk.length - 3);
    for (let i = pk.length - 1; i >= from; i--) box.appendChild(puChip(pk[i].type | 0, pk[i].frame != null ? ('帧 ' + pk[i].frame) : '', ''));
    while (box.children.length < 4) {
      const e = document.createElement('div');
      e.className = 'tt empty';
      e.appendChild(puCanvas((box.children.length) % 6));
      const t = document.createElement('span');
      t.textContent = tr(PU_NAME[(box.children.length) % 6]);
      e.appendChild(t);
      box.appendChild(e);
    }
  }

  function renderArmor(s) {
    const list = [];
    if (s && s.enemies) for (const e of s.enemies) if (e && e.alive && (e.type | 0) === 3) list.push(e);
    const key = list.length ? list.map(e => (e.armorHits | 0) + ':' + (e.dir | 0)).join(',') : 'none';
    if (key === armKey) return;
    armKey = key;
    const box = $('armorRows'); if (!box) return;
    box.innerHTML = '';
    const rows = list.slice(0, 3);
    for (const e of rows) {
      const row = document.createElement('div');
      row.className = 'arow';
      row.appendChild(sprIcon('eArm', 30));
      const seg = document.createElement('div');
      seg.className = 'seg4';
      const taken = clamp(3 - (e.armorHits | 0), 0, 4);
      for (let i = 0; i < 4; i++) { const u = document.createElement('i'); if (i < taken) u.className = 'on'; seg.appendChild(u); }
      row.appendChild(seg);
      const note = document.createElement('div');
      note.className = 'armNote';
      note.innerHTML = '命中 <b>' + taken + '</b> / 4';
      row.appendChild(note);
      box.appendChild(row);
    }
    if (!rows.length) {
      const row = document.createElement('div');
      row.className = 'arow';
      row.appendChild(sprIcon('eArm', 30));
      const seg = document.createElement('div');
      seg.className = 'seg4';
      for (let i = 0; i < 4; i++) seg.appendChild(document.createElement('i'));
      row.appendChild(seg);
      const note = document.createElement('div');
      note.className = 'armNote';
      note.textContent = '场上无装甲敌坦';
      row.appendChild(note);
      box.appendChild(row);
    }
  }

  let livesIconN = -1;
  function syncLivesIcons(n) {
    n = clamp(n | 0, 0, 6);
    if (n === livesIconN) return;
    livesIconN = n;
    const box = $('icoLives'); if (!box) return;
    box.innerHTML = '';
    for (let i = 0; i < n; i++) box.appendChild(sprIcon('pU', 12));
  }

  function updateDom(m, s) {
    setText('bRun', !s ? '待命' : (m.running ? '运行中' : (m.outcome ? '已结束' : '已暂停')));
    setClass('bRun', 'ok', !!s && m.running);
    setClass('bRun', 'warn', !!s && !m.running && !m.outcome);
    setClass('bRun', 'bad', !!s && !m.running && !!m.outcome);
    const oi = outcomeInfo(m.outcome);
    setText('bOut', m.outcome ? oi.t : (s ? '进行中' : '—'));
    setClass('bOut', 'ok', !m.outcome && !!s);
    setClass('bOut', 'bad', !!m.outcome && m.outcome !== 'clear');
    setText('campSub', '第 ' + m.level + ' 关 · 种子 ' + m.seed);

    const pb = el('btnPause');
    const canPause = !!s && !m.outcome;
    if (pb && last.pauseDis !== !canPause) { last.pauseDis = !canPause; pb.disabled = !canPause; }
    setText('btnPause', !canPause ? '暂停' : (m.running ? '暂停' : '继续'));

    setText('cPu', s && s.powerUp ? (PU_NAME[s.powerUp.type] || s.powerUp.type) : '—');
    setText('cStar', s && s.self && s.self.alive ? (() => {
      const n = clamp(((s.self.starLevel | 0) / 32) | 0, 0, 3);
      return '★'.repeat(n) + '☆'.repeat(3 - n);
    })() : '—');

    updateAlarm(s);

    setText('mStage', m.level); setText('mSeed', m.seed);
    setText('mPhase', m.selecting ? '策略选型中' : (s ? (PHASE_TXT[s.phase] || s.phase) : '—'));
    setText('mFrame', s ? s.frame : '—');
    setText('mFps', fpsMeasured ? (fpsMeasured.toFixed(1) + ' / ' + (m.fps || 60)) : '—');
    setText('mHz', rxRate ? rxRate + ' Hz' : '—');
    setText('mMs', m.decideMs ? m.decideMs.toFixed(1) + ' ms' : '—');
    const kc = s ? (s.killCounts || [0, 0, 0, 0]) : [0, 0, 0, 0];
    const tot = kc.reduce((a, b) => a + b, 0);
    if (s) {
      setText('mKills', tot); setText('mLeft', s.enemiesLeft);
      setText('mActive', s.activeEnemyCount); setText('mLives', Math.max(0, s.players.lives));
      setText('mScore', s.players.score);
    } else {
      setText('mKills', 0); setText('mLeft', '—'); setText('mActive', '—'); setText('mLives', '—'); setText('mScore', 0);
    }

    const st = m.stats || { deaths: 0, sec: 0, pickups: [] };
    const spare = s ? Math.max(0, s.players.lives | 0) : null;
    const onFieldN = (s && s.self && s.self.alive) ? 1 : 0;
    setText('vLives', spare == null ? '—' : (spare + onFieldN));
    setClass('vLives', 'none', spare == null);
    setText('vLivesSpare', spare == null ? '—' : spare);
    syncLivesIcons(spare == null ? 0 : (spare + onFieldN));
    setText('battleMeta', m.level + ' / 35');
    setText('vKills', tot);
    setText('vActive', s ? s.activeEnemyCount : '—');
    setText('vSec', Number(st.sec || 0).toFixed(1) + 's');
    setText('vDeaths', st.deaths | 0);
    setText('vScore', s ? s.players.score : 0);
    setText('vLeft', s && s.enemiesLeft != null ? s.enemiesLeft : '—');
    renderPickups(m);
    renderToasts(m, s);
    renderArmor(s);

    for (let i = 0; i < 4; i++) setText('kN' + i, kc[i] | 0);
    setText('kTot', tot);

    const d = m.lastAction ? m.lastAction.dir : -1;
    const fire = m.lastAction ? !!m.lastAction.fire : false;
    setClass('padU', 'on', d === 0); setClass('padL', 'on', d === 1);
    setClass('padD', 'on', d === 2); setClass('padR', 'on', d === 3);
    setClass('padS', 'on', d < 0);
    setText('aDir', d >= 0 ? DIRNAME[d] : '停');
    setText('aFire', fire ? '是' : '否');
    setClass('lampFire', 'on', fire);
    setText('aCan', s ? (s.canFire ? '是' : '否') : '—');
    // 本帧意向：与战场叠加标记同一数据源（worker 回传的 aiIntent）
    const itn = m.intent;
    setText('aWhy', itn && itn.tx >= 0
      ? (itn.code === 1 ? '护基 · 拦敌弹' : itn.code === 4 ? '护基 · 拦贴基敌坦' : '清图 · 最近敌坦')
      : '—');
    // 决策来源：gateB 各分支打的 tag，经 worker 以数字码回传
    const bcode = m.branch | 0;
    setText('aBranch', BRANCH_LABEL[bcode] || '—');
    // 意向目标物
    if (itn && itn.tx >= 0) {
      const dist = (s && s.self && s.self.alive) ? Math.round(Math.hypot(itn.tx - s.self.x, itn.ty - s.self.y)) : null;
      setText('aTgt', (itn.code === 1 ? '在飞敌弹' : itn.code === 4 ? '贴基敌坦' : '敌坦')
        + ' @(' + Math.round(itn.tx) + ',' + Math.round(itn.ty) + ')'
        + (Number.isFinite(dist) ? ' · ' + dist + 'px' : ''));
    } else setText('aTgt', '—');
    setText('aAvg', m.decideMs ? (m.decideMs).toFixed(2) + ' ms' : '—');
    // 方向流：每 4 帧落一格（24 格约 1.6 秒，不至于几条指令后大片留空）
    pushDirHist(d, fire, s ? s.frame : 0);
    drawDirFlow();
    drawDecMs();
    // 开火灯改成脉冲：只有最近 220ms 内真的打出过子弹才亮（AI 几乎每帧可开火，常亮就看不出开火）
    const firing = performance.now() - fireFlash < 220;
    setClass('lampCan', 'on', firing);

    const ms = m.decideMs || 0;
    setText('aMs', ms.toFixed(2));
    const pct = Math.min(100, ms / 33 * 100);
    setWidth('aMsBar', pct);
    setText('aPct', pct.toFixed(1) + '%');
    setText('aHead', ms > 0 ? (33 / ms).toFixed(1) + '×' : '—');
    if (last['~msHot'] !== (pct > 60)) { last['~msHot'] = pct > 60; const b = el('aMsBar'); if (b && b.parentNode) b.parentNode.classList.toggle('hot', pct > 60); }

    if (s) {
      const me = s.self && s.self.alive ? s.self : null;
      const eagle = s.eagle || { x: 120, y: 216 };
      const live = [];
      for (const e of s.enemies || []) if (e && e.alive) live.push(e);
      // 固定 4 个槽位（原版同屏上限 4 台）：台数变化只改内容，不改行数，卡片高度恒定
      for (let row = 0; row < 4; row++) {
        const r = el('e' + row);
        const e = live[row];
        if (!e) {
          const key = 'empty';
          if (r && last['~e' + row] !== key) {
            last['~e' + row] = key;
            r.classList.add('empty');
            const c = r.children;
            if (c[0]) c[0].style.background = '#2b3846';
            if (c[1]) c[1].textContent = '空位 · 无在场敌坦';
            if (c[2]) c[2].textContent = '—';
            if (c[3]) c[3].textContent = '—';
            r.removeAttribute('title');
          }
          continue;
        }
        if (r && r.classList.contains('empty')) r.classList.remove('empty');
        const dS = me ? Math.round(Math.hypot(e.x - me.x, e.y - me.y)) : null;
        const dE = Math.round(Math.hypot(e.x - eagle.x, e.y - eagle.y));
        const armLeft = (e.type | 0) === 3 ? Math.max(0, 4 - (e.armorHits | 0)) : -1;
        const key = e.type + '|' + dS + '|' + dE + '|' + armLeft;
        if (r && last['~e' + row] !== key) {
          last['~e' + row] = key;
          const c = r.children;
          const t = e.type | 0;
          if (c[0]) c[0].style.background = ENEMY_COL[t] || '#c8c8c8';
          if (c[1]) {
            c[1].textContent = tr((ENEMY_NAME[t] || ('型' + t)) + ' · ' + (ENEMY_TRAIT[t] || '') +
              (armLeft >= 0 ? '（剩 ' + armLeft + '/4）' : ''));
          }
          if (c[2]) c[2].textContent = dS != null ? dS + 'px' : '—';
          if (c[3]) c[3].textContent = dE + 'px';
          r.setAttribute('title', tr((ENEMY_NAME[t] || '') + '：' + (ENEMY_DESC[t] || '') +
            (armLeft >= 0 ? '；当前剩余装甲 ' + armLeft + '/4' : '') +
            '；距自机 ' + (dS != null ? dS : '—') + 'px，距基地 ' + dE + 'px'));
        }
      }
      let near = Infinity, nearE = Infinity;
      for (const e of s.enemies || []) {
        if (!e || !e.alive) continue;
        if (me) near = Math.min(near, Math.hypot(e.x - me.x, e.y - me.y));
        nearE = Math.min(nearE, Math.hypot(e.x - eagle.x, e.y - eagle.y));
      }
      setText('rEnemy', near < Infinity ? Math.round(near) + 'px' : '—');
      setText('rEagleE', nearE < Infinity ? Math.round(nearE) + 'px' : '—');
      let eta = Infinity;
      if (me) for (const b of s.bullets || []) {
        if ((b.owner | 0) < 2) continue;
        let e2 = Infinity;
        if ((b.dir === 0 || b.dir === 2) && Math.abs(b.x - me.x) < 10) {
          const ahead = b.dir === 2 ? me.y - b.y : b.y - me.y;
          if (ahead >= -4) e2 = ahead / (b.powered ? 4 : 2);
        } else if ((b.dir === 1 || b.dir === 3) && Math.abs(b.y - me.y) < 10) {
          const ahead = b.dir === 3 ? me.x - b.x : b.x - me.x;
          if (ahead >= -4) e2 = ahead / (b.powered ? 4 : 2);
        }
        if (e2 < eta) eta = e2;
      }
      setText('rEta', eta < Infinity ? Math.ceil(eta) + ' 帧' : '—');
      setText('rEagle', me ? Math.round(Math.hypot(me.x - eagle.x, me.y - eagle.y)) + 'px' : '—');
    }

    renderCampaign(m.campaign || []);
    renderResult(m);
    syncTl(m.level);
  }

  /* ───────────── 选型遮罩（进度 + 候选清单） ───────────── */
  // 计时起点在「真正进入选型」那一帧重置：之前用模块级 0 作起点，
  // 显示的是页面自打开以来的秒数（一进来就是几十秒）。
  let selLabels = [], selDone = 0, selCur = 0, selStat = [], selKey = '', selListKey = '', selN = 0;
  // 候选标签由服务端按中英两套下发（{zh,en}），这里按当前语言挑一份
  function isEn() { return !!(window.I18N && I18N.lang === 'en'); }
  function pickL(v) {
    if (v && typeof v === 'object') return (isEn() ? (v.en || v.zh) : (v.zh || v.en)) || '';
    return v == null ? '' : String(v);
  }
  function selOutcomeTxt(o) {
    if (!o) return '';
    const en = isEn();
    if (o === 'clear') return en ? 'cleared' : '通关';
    if (o === 'timeout') return en ? 'timeout' : '超时';
    if (o === 'base_destroyed') return en ? 'base destroyed' : '基地被毁';
    if (o === 'lives_exhausted') return en ? 'lives out' : '命耗尽';
    if (o.indexOf('phase:') === 0) return o.slice(6);
    return o;
  }
  function selEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // 服务端下发的是「累积态」：all=候选清单、done=已完成结果数组，页面中途打开也能补全
  function applySelProg(p) {
    if (!p) return;
    const k = (p.phase || '') + '|' + (p.i == null ? '' : p.i) + '|' + (p.n || 0) + '|' +
      (p.outcome || '') + '|' + ((p.done && p.done.length) || 0) + '|' + ((p.all && p.all.length) || 0);
    if (k === selKey) return;
    selKey = k;
    if (p.all && p.all.length) { selLabels = p.all.slice(); selN = p.all.length; }
    if (p.n) selN = p.n;
    if (p.done) { selStat = p.done.slice(); selDone = selStat.filter(x => x && !x.skipped).length; }
    if (p.phase === 'run' && p.i != null) selCur = p.i | 0;
    else if (p.phase === 'tried' && p.i != null) { selDone = Math.max(selDone, p.i | 0); selCur = selDone; }
    if (selN && selDone >= selN) selCur = selN;
  }
  function pct(v) { return v == null ? '—' : String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  let selHoldT = 0, selFinalDone = false, selLive = false;  function renderSel(m) {
    applySelProg(m.selProg);
    const n = selN || selLabels.length || 0;
    const ms = m.selecting
      ? (m.selMs > 0 ? m.selMs : performance.now() - selT0)
      : (m.initMs > 0 ? m.initMs : performance.now() - selT0);
    const el2 = ms / 1000;
    setText('selStage', '第 ' + m.level + ' 关');
    setText('selElapsed', '已等 ' + el2.toFixed(1) + 's');
    setText('selNowIdx', (m.selecting ? ((selCur + 1) + ' / ' + n) : (selDone + ' / ' + n)));
    setWidth('selBar', n ? Math.max(4, Math.min(100, selDone * 100 / n)) : 8);
    const cur = selCur < n ? pickL(selLabels[selCur]) : '';
    setText('selNowLb', m.selecting ? ('第 ' + (n ? (selCur + 1) : 1) + ' / ' + (n || '?') + ' 套') : (isEn() ? 'picked' : '已选定'));
    setText('selNowName', m.selecting ? (cur || '后台计算中…') : (cur || '—'));
    // 心跳：当前候选已模拟到第几帧 / 上限 / 击杀 / 剩余敌人，让"到底有没有在算"可见
    const pg = m.selProg || {};
    const tk = (m.selecting && pg.frames != null) ? pg : null;
    if (m.selecting) {
      const en = isEn();
      setText('selTick', tk
        ? (en
          ? ('simulated ' + pct(tk.frames) + ' / ' + pct(tk.max) + ' frames (≈' + Math.round(tk.frames / 60) + 's of gameplay) · kills ' +
             (tk.kills || 0) + (tk.left != null ? ' · ' + tk.left + ' enemies left' : ''))
          : ('已模拟 ' + pct(tk.frames) + ' / ' + pct(tk.max) + ' 帧（约 ' + Math.round(tk.frames / 60) + ' 秒游戏时间）· 已击杀 ' +
             (tk.kills || 0) + (tk.left != null ? ' · 还剩 ' + tk.left + ' 台敌' : '')))
        : (en ? 'loading the stage into the simulator…' : '正在把开局画面载入模拟器…'));
    } else {
      const en = isEn();
      const skippedN = selStat.filter(x => x && x.skipped).length;
      setText('selTick', skippedN
        ? (en
          ? ('candidate ' + selDone + ' cleared it, the other ' + skippedN + ' skipped (a clear is already the best score)')
          : ('第 ' + selDone + ' 套就通关，剩下 ' + skippedN + ' 套不再评估（通关即最优，再跑只会更慢）'))
        : (selN ? (en ? ('all ' + selN + ' candidates evaluated') : ('全部 ' + selN + ' 套评估完毕')) : ''));
    }
    const lk = n + '|' + selDone + '|' + (isEn() ? 'e' : 'z') + '|' + (tk ? tk.frames + ':' + tk.kills : '-') + '|' +
      selStat.map(x => (x ? (x.skipped ? 's' : x.outcome) : '-')).join(',');
    if (lk !== selListKey) {
      selListKey = lk;
      let h = '';
      for (let i = 0; i < n; i++) {
        const st = selStat[i];
        const run = !st && i === selDone;
        const cls = st ? (st.skipped ? 'skip' : (st.outcome === 'clear' ? 'ok' : 'bad')) : (run ? 'run' : '');
        const res = st
          ? (st.skipped ? (isEn() ? 'skipped' : '跳过')
            : (selOutcomeTxt(st.outcome) + ' · ' + (st.frames / 60).toFixed(1) + 's · ' + (st.kills || 0) + (isEn() ? ' kills' : ' 击杀')))
          : (run
            ? (tk
              ? (isEn() ? ('frame ' + pct(tk.frames) + ' · kills ' + (tk.kills || 0)) : ('模拟 ' + pct(tk.frames) + ' 帧 · 击 ' + (tk.kills || 0)))
              : (isEn() ? 'running…' : '评估中…'))
            : (isEn() ? 'pending' : '待评估'));
        h += '<li class="' + cls + '" title="' + selEsc(pickL(selLabels[i])) + '"><span class="ix">' + String(i + 1).padStart(2, '0') +
             '</span><span class="nm">' + (run ? '▶ ' : '') + selEsc(pickL(selLabels[i])) + '</span><span class="rs">' + selEsc(res) + '</span></li>';
      }
      setHtml('selList', h);
      // 候选多（第 32 关 13 套）时列表会滚动：把正在评估的那行滚进视野
      const runLi = $('selList') && $('selList').querySelector('li.run');
      if (runLi && runLi.scrollIntoView) runLi.scrollIntoView({ block: 'nearest' });
    }
    const b = m.selProg && m.selProg.best;
    setText('selBest', b ? ('最优 · ' + selOutcomeTxt(b.outcome) + ' · ' + (b.frames / 60).toFixed(1) + 's') : '');
  }
  function updateSelMask(m) {
    const mask = $('selMask'); if (!mask) return;
    // 只有"用户已经点过开始 + 这一关真的有候选池在评估"时才弹选型面板。
    // 否则（标题页演示、非弱关开局的那 1 秒 selecting）一律不显示，避免遮罩糊住标题页。
    const hasPool = !!(m.selProg && (m.selProg.n | 0) > 0);
    if (!userStarted || !hasPool) {
      selLive = false;
      if (!selFinalDone) mask.hidden = true;
      return;
    }
    selLive = !!m.selecting;
    if (!m.selecting) {
      // 选型刚结束：把最终结果（含"跳过"行）留在屏幕上 1.2s 再收起，别让结果一闪就没
      if (!mask.hidden && !selFinalDone && m.selProg && (selN || (m.selProg.all && m.selProg.all.length))) {
        selFinalDone = true;
        renderSel(m);
        clearTimeout(selHoldT);
        selHoldT = setTimeout(() => { if (!selLive) mask.hidden = true; }, 1200);
        return;
      }
      if (!selFinalDone) mask.hidden = true;   // 从未进过选型：直接按状态隐藏
      return;                                   // 已展示终态：等 1.2s 计时器收起
    }
    selFinalDone = false;
    mask.hidden = false;
    renderSel(m);
  }

  let lastChartT = 0;
  /* ───────────── 进入页 = 原版标题态（不自动开局、不自动播我们自己的演示） ───────────── */
  let userStarted = false, attractInited = false;
  let demoAt = 0, demoLevel = 0, demoSeedV = 1;
  function setTitle(on) {
    const t = $('titleCard'); if (t) t.hidden = !on;
  }
  /* 进页演示（原版 attract 观感）：从 35 关里随机挑一关、再从该关评测集里随机挑种子。
     唯一限制是跳开弱关——那些关服务端会真的跑策略选型（几十秒只有选型面板，没有对局可看），
     清单与 bot/gateB.mjs 的 WEAK_STAGES 一致，guards 会逐项比对。
     演示不算"用户已开局"，标题卡照旧盖在上面，点「开始」才从设置里的关卡（默认第 1 关）开正式局。 */
  const DEMO_SKIP = [5, 6, 11, 12, 13, 17, 21, 24, 27, 28, 32, 33, 34];
  function demoPick() {
    for (let t = 0; t < 40; t++) {
      const c = 1 + Math.floor(Math.random() * 35);
      if (DEMO_SKIP.indexOf(c) < 0 && c !== demoLevel) return c;
    }
    return 1;
  }
  function demoKick(force) {
    const now = performance.now();
    if (!force && now - demoAt < 3000) return;
    demoAt = now;
    const lv = demoPick();
    const d = (window.BC_SEED || []).find(o => o.lv === lv) || null;
    const list = d && d.seeds && d.seeds.length ? d.seeds.map(x => x.s) : Array.from({ length: 30 }, (_, i) => i + 1);
    const sd = list[Math.floor(Math.random() * list.length)] || 1;
    demoLevel = lv; demoSeedV = sd;
    setText('demoBadge', tr('演示中 · 第 ' + lv + ' 关'));
    resetLevelState();
    rpBuf.length = 0; rpMarks.length = 0;     // 演示重开：回看轨道的上一局帧一起丢掉，免得两局混在一条轨上
    ctrl({ action: 'start', level: lv, seed: sd, fresh: true });
  }
  function syncAttract(m) {
    if (!attractInited) {
      attractInited = true;
      setTitle(true);
      drawTitleTank();
      demoKick(true);       // 进页第一帧就开演示局，不等任何点击
      return;
    }
    if (userStarted) return;
    setTitle(true);
    // 演示局打完（clear/失败）或被服务端连续闯关带到别的关：拉回第 1 关续播
    if (m && (m.outcome || ((m.level | 0) !== demoLevel))) demoKick();
  }

  /* 标题页的装饰坦克已撤掉：它读 SPR.pU，在 CHR 图集就绪前会拿到 assets/tank_p_up.png
     这种 AI 大图，按图集坐标裁一块出来就是一坨纯色方块（截图里战场右中那块黄）。
     进页演示本身就在后面跑，标题卡不再需要这个装饰。 */
  function drawTitleTank() { /* no-op：保留函数名，调用点不用改 */ }

  function onSnap(m) {
    latest = m;
    syncAttract(m);
    // 选型事件只在"用户已开局 + 真有候选池"时写事件流：第 1 关这类非弱关也会短暂 selecting，
    // 但它根本不做选型，写一条"策略选型中"纯属误导
    const pool = !!(m.selProg && (m.selProg.n | 0) > 0);
    if (m.selecting && !wasSelecting && userStarted && pool) log('AI 策略选型中（后台计算，实时循环不中断）…', 'ev', null);
    if (!m.selecting && wasSelecting && userStarted && pool) log('策略选型完成（' + ((m.initMs || 0) / 1000).toFixed(1) + 's），开局', 'good', null);
    const wasSel = wasSelecting;
    wasSelecting = !!m.selecting;
    if (m.selecting && !wasSel) selT0 = performance.now();     // 进入选型的那一帧才清零
    if (m.selecting || wasSel !== wasSelecting) updateSelMask(m);

    const s = m.state || null;
    rxCount++;
    const now = performance.now();
    if (now - rxT0 >= 1000) { rxRate = Math.round(rxCount * 1000 / (now - rxT0)); rxCount = 0; rxT0 = now; }
    if (s && m.running) {
      if (fBase < 0 || s.frame < fBase) { fBase = s.frame; fT0 = now; }
      else if (now - fT0 >= 1000) { fpsMeasured = (s.frame - fBase) * 1000 / (now - fT0); fBase = s.frame; fT0 = now; }
      const f = s.frame | 0;
      if (f < scoreLastF) { scoreHist.length = 0; scoreLastF = -1; }
      if (scoreLastF < 0 || f - scoreLastF >= 30) {
        if (scoreHist.length >= 600) scoreHist.shift();
        scoreHist.push({ f, v: s.players ? (s.players.score | 0) : 0 });
        scoreLastF = f;
      }
    } else { fBase = -1; fpsMeasured = 0; }

    playServerSfx(m);          // 服务端音效事件（ROM 真实触发点），先于差分逻辑
    noteEvents(m, s);
    if (userStarted && !continuous && m.outcome === 'clear' && m.running && !heldClear) {
      heldClear = true;
      ctrl({ action: 'pause' });
      log('连续闯关已关：停在第 ' + m.level + ' 关结算', 'ev', s ? s.frame : null);
    }
    if (!m.outcome) heldClear = false;

    updateDom(m, s);
    updateSelMask(m);
    if (s) {
      rpBuf.push(s);
      while (rpBuf.length > RP_MAX) {
        rpBuf.shift();
        for (let i = 0; i < rpMarks.length; i++) rpMarks[i].i--;
        while (rpMarks.length && rpMarks[0].i < 0) rpMarks.shift();
      }
      rpObserve(s);
      rpSync();
      rpRecRender();
    }
    if (rpMode && rpBuf.length) render(rpBuf[clamp(rpIdx, 0, rpBuf.length - 1)]);
    else render(s);
    drawOverlay(s, m);
    if (msHist.length >= 120) msHist.shift();
    msHist.push(m.decideMs || 0);
    drawSpark();
    drawMini(s);
    drawTree(m);
    if (now - lastChartT > 180) { lastChartT = now; drawScoreChart(); }
  }

  /* ───────────── 控制 ───────────── */
  async function ctrl(body) {
    try {
      const r = await fetch('/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) log('控制指令失败 HTTP ' + r.status, 'bad', null);
    } catch (e) { log('控制指令异常：' + e.message, 'bad', null); }
  }
  const clampLevel = v => Math.min(35, Math.max(1, v | 0 || 1));
  const clampSeed = v => Math.min(99999, Math.max(1, v | 0 || 1));
  function startLevel(lv, sd, opts) {
    userStarted = true; setTitle(false);
    lv = clampLevel(lv); sd = clampSeed(sd);
    if ($('level')) $('level').value = lv;
    if ($('seed')) $('seed').value = sd;
    syncPick();
    log('开始：关 ' + lv + ' 种子 ' + sd, 'ev', null);
    resetLevelState();
    ensureAudio(); sfx('start');   // 原版 Start_Level 置 Snd_Engine(槽 18)：每次开局一次
    ctrl({ action: 'start', level: lv, seed: sd, fresh: !(opts && opts.keep) });
  }
  const curLevel = () => latest ? latest.level : clampLevel(+$('level').value);
  const curSeed = () => latest ? latest.seed : clampSeed(+$('seed').value);
  function togglePause() {
    if (!latest || !latest.state || latest.outcome) return;
    ctrl({ action: latest.running ? 'pause' : 'resume' });
  }

  if ($('btnStart')) $('btnStart').onclick = () => startLevel(+$('level').value, +$('seed').value);
  if ($('menuStart')) $('menuStart').onclick = () => {
    const lv = clampLevel(+($('level') && $('level').value) || 1);
    const sd = clampSeed(+($('seed') && $('seed').value) || 1);
    startLevel(lv, sd);
  };
  if ($('menuPick')) $('menuPick').onclick = () => { const s = $('settings'); if (s) s.hidden = false; };
  if ($('randSeed')) $('randSeed').onclick = () => {
    const lv = clampLevel(+($('level') && $('level').value || 1));
    const d = SEEDDATA[lv];
    const list = d ? d.seeds.map(x => x.s) : Array.from({ length: 60 }, (_, i) => (i < 30 ? i + 1 : i + 71));
    const sd = clampSeed(list[Math.floor(Math.random() * list.length)]);
    $('seed').value = sd;
    syncPick();
    log('随机种子 → ' + sd + '（第 ' + lv + ' 关评测集）', 'ev', null);
  };
  if ($('prevLv')) $('prevLv').onclick = () => startLevel(curLevel() - 1, curSeed());
  if ($('nextLv')) $('nextLv').onclick = () => startLevel(curLevel() + 1, curSeed());
  if ($('from1')) $('from1').onclick = () => startLevel(1, +$('seed').value || 1);

  /* ───────────── 关卡 / 种子：弹出式选择（带通过率与每种子特点） ───────────── */
  const SEEDDATA = (window.BC_SEED || []).reduce((a, o) => { a[o.lv] = o; return a; }, {});
  const tierOf = v => (v >= 0.97 ? 'hi' : v >= 0.9 ? 'mid' : 'lo');
  function syncPick() {
    const lv = clampLevel(+($('level') && $('level').value || 1));
    const sd = clampSeed(+($('seed') && $('seed').value || 1));
    setText('levelVal', lv); setText('seedVal', sd);
    // 标题按钮跟着所选关卡走，别再写死"第 1 关"（选到第 5 关却显示第 1 关就是撕裂）
    const ms = $('menuStart'); if (ms) ms.textContent = tr('开始 · 第 ' + lv + ' 关');
    const d = SEEDDATA[lv];
    const lb = $('levelBtn'); if (lb) lb.classList.toggle('weak', !!(d && d.weak));
    const sb = $('seedBtn');
    if (sb) sb.classList.toggle('frag', !!(d && d.seeds.some(x => x.s === sd && x.ok < 1)));
  }
  function closePickers() { ['levelPicker', 'seedPicker'].forEach(k => { const n = $(k); if (n) n.hidden = true; }); }
  function openPicker(id) { closePickers(); const n = $(id); if (n) n.hidden = false; }
  function renderLevelGrid() {
    const box = $('levelGrid'); if (!box) return;
    const cur = clampLevel(Number($('level') && $('level').value) || 1);
    box.innerHTML = Array.from({ length: 35 }, (_, i) => {
      const lv = i + 1, d = SEEDDATA[lv];
      const p = d ? Math.round(d.pass * 100) + '%' : '—';
      const cls = 'pkCell' + (d ? ' ' + tierOf(d.pass) : '') + (lv === cur ? ' on' : '');
      return '<button class="' + cls + '" data-lv="' + lv + '" title="' + tr(d ? (d.weak ? '弱关 · ' : '') + '30 种子平均通过 ' + p : '无评测数据') + '">' +
        '<b>' + lv + '</b><i>' + (d && d.weak ? '⚠ ' : '') + p + '</i></button>';
    }).join('');
  }
  function renderSeedList() {
    const box = $('seedList'); if (!box) return;
    const lv = clampLevel(+($('level') && $('level').value || 1));
    const cur = clampSeed(+($('seed') && $('seed').value || 1));
    const d = SEEDDATA[lv];
    const t = $('seedPickTitle');
    if (t) t.textContent = tr('第 ' + lv + ' 关 · 选择种子' + (d ? '（本关 60 组平均通过 ' + Math.round(d.pass * 100) + '%）' : ''));
    const arr = d ? d.seeds : Array.from({ length: 60 }, (_, i) => ({ s: i < 30 ? i + 1 : i + 71, ok: 1, f: 0, l: 0 }));
    let html = '<div class="pkSplit">' + tr('批次 A · 种子 1–30') + '</div>';
    arr.forEach((x, i) => {
      if (i && arr[i - 1].s <= 30 && x.s > 30) html += '<div class="pkSplit">' + tr('批次 B · 种子 101–130') + '</div>';
      const ok = x.ok >= 1;
      return (html += '<button class="pkRow' + (x.s === cur ? ' on' : '') + '" data-seed="' + x.s + '">' +
        '<b>' + x.s + '</b>' +
        '<i class="st ' + (ok ? 'ok' : 'bad') + '">' + (ok ? '✔' : '✘') + '</i>' +
        '<span>' + (ok && x.f ? (x.f / 60).toFixed(0) + 's' : '—') + '</span>' +
        '<span class="lives">' + (ok ? tr('余命 ' + x.l) : '—') + '</span>' +
        '<i class="tag ' + (ok ? 'ok' : 'bad') + '">' + tr(ok ? '通关' : '未通关') + '</i>' +
        '<i class="pct">' + (ok ? '100%' : '0%') + '</i></button>');
    });
    box.innerHTML = html;
  }
  if ($('levelBtn')) $('levelBtn').onclick = () => { renderLevelGrid(); openPicker('levelPicker'); };
  if ($('seedBtn')) $('seedBtn').onclick = () => { renderSeedList(); openPicker('seedPicker'); };
  if ($('levelGrid')) $('levelGrid').onclick = e => {
    const b = e.target.closest && e.target.closest('[data-lv]'); if (!b) return;
    const lv = +b.getAttribute('data-lv');
    $('level').value = lv; syncPick(); closePickers();
    startLevel(lv, +$('seed').value || 1);
  };
  if ($('seedList')) $('seedList').onclick = e => {
    const b = e.target.closest && e.target.closest('[data-seed]'); if (!b) return;
    const sd = +b.getAttribute('data-seed');
    $('seed').value = sd; syncPick(); closePickers();
    startLevel(+$('level').value || 1, sd);
  };
  document.addEventListener('click', e => {
    const c = e.target.closest && e.target.closest('[data-close]');
    if (c) { const n = $(c.getAttribute('data-close')); if (n) n.hidden = true; return; }
    // 点弹层外部（且不是触发按钮）时收起，避免浮层一直压着设置项
    if (e.target.closest && (e.target.closest('.picker') || e.target.closest('#levelBtn') || e.target.closest('#seedBtn'))) return;
    if (($('levelPicker') && !$('levelPicker').hidden) || ($('seedPicker') && !$('seedPicker').hidden)) closePickers();
  }, true);
  syncPick();
  if ($('btnRestart')) $('btnRestart').onclick = () => startLevel(curLevel(), curSeed());
  if ($('btnPause')) $('btnPause').onclick = togglePause;
  if ($('nextGo')) $('nextGo').onclick = () => startLevel((curLevel() >= 35 ? 1 : curLevel() + 1), curSeed());
  if ($('cont')) $('cont').onchange = e => {
    continuous = e.target.checked;
    log('连续闯关：' + (continuous ? '开（通关自动进下一关）' : '关（通关停在本关结算）'), 'ev', null);
  };
  if ($('clearLog')) $('clearLog').onclick = () => { ctrl({ action: 'clearLog' }); log('已请求清空战役记录', 'ev', null); };
  if ($('gear')) $('gear').onclick = () => { $('settings').hidden = !$('settings').hidden; };
  if ($('setClose')) $('setClose').onclick = () => { $('settings').hidden = true; closePickers(); };
  if ($('optSfx')) $('optSfx').onchange = e => { settings.sfx = e.target.checked; saveSettings(); applySettings(); if (settings.sfx) sfx('pick'); };
  if ($('optBgm')) $('optBgm').onchange = e => { settings.bgm = e.target.checked; saveSettings(); applySettings(); };
  if ($('optHud')) $('optHud').onchange = e => { settings.hud = e.target.checked; saveSettings(); applySettings(); };
  if ($('optIntent')) $('optIntent').onchange = e => { settings.intent = e.target.checked; saveSettings(); applySettings(); };
  if ($('optDecor')) $('optDecor').onchange = e => { settings.decor = e.target.checked; saveSettings(); applySettings(); };
  if ($('optPopup')) $('optPopup').onchange = e => {
    settings.popup = e.target.checked; saveSettings();
    if (!settings.popup) popups.length = 0;   // 关掉时把已在空中的跳字立刻清掉，不等它飘完
    applySettings();
  };
  if ($('optVol')) $('optVol').oninput = e => {
    settings.vol = +e.target.value;
    if (settings.muted && settings.vol > 0) settings.muted = false;
    const vv = $('volVal'); if (vv) vv.textContent = String(settings.vol);
    setVol(); saveSettings(); syncVolUI();
  };
  if ($('topVol')) $('topVol').oninput = e => {
    settings.vol = +e.target.value;
    if (settings.muted && settings.vol > 0) settings.muted = false;
    const ovo = $('optVol'); if (ovo) ovo.value = String(settings.vol);
    setVol(); saveSettings(); syncVolUI();
  };
  if ($('btnMute')) $('btnMute').onclick = () => {
    settings.muted = !settings.muted;
    setVol(); saveSettings(); syncVolUI();
    log(settings.muted ? '已静音（主音量 0）' : '取消静音 · 音量 ' + settings.vol, 'ev', null);
  };
  function syncVolUI() {
    const tv = $('topVol'); if (tv) tv.value = String(settings.vol);
    const tvv = $('topVolVal'); if (tvv) tvv.textContent = String(settings.muted ? 0 : settings.vol);
    const ovo = $('optVol'); if (ovo) ovo.value = String(settings.vol);
    const ovv = $('volVal'); if (ovv) ovv.textContent = String(settings.vol);
    const tm = $('btnMute');
    if (tm) { tm.textContent = settings.muted ? '取消静音' : '静音'; tm.setAttribute('aria-pressed', settings.muted ? 'true' : 'false'); tm.classList.toggle('on', !!settings.muted); }
  }
  syncVolUI();
  rpRecRender();
  if ($('rpSlider')) $('rpSlider').oninput = e => setRp(+e.target.value);
  if ($('rpLive')) $('rpLive').onclick = () => { rpMode = false; rpIdx = 0; if ($('rpSlider')) $('rpSlider').value = '100'; rpSync(); };
  // 轨道直接点击定位：按点击处的横向比例跳到对应帧
  if ($('rpRail')) $('rpRail').onclick = e => {
    if (!rpBuf.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
    setRp(frac * 100);
    if ($('rpSlider')) $('rpSlider').value = String((frac * 100).toFixed(1));
  };
  document.querySelectorAll('[data-rp]').forEach(b => {
    b.onclick = () => {
      const a = b.getAttribute('data-rp');
      const n = rpBuf.length; if (!n) return;
      const base = rpMode ? rpIdx : n - 1;
      let idx = null;
      if (a === 'step-') idx = base - 1;
      else if (a === 'step+') idx = base + 1;
      else { const m = rpMarks.filter(x => x.t === a).pop(); idx = m ? m.i : null; }
      if (idx == null) return;
      rpJumpTo(idx);
    };
  });
  document.querySelectorAll('.settings input[data-card]').forEach(i => {
    i.onchange = () => { settings.cards[i.getAttribute('data-card')] = i.checked; saveSettings(); applySettings(); };
  });
  if ($('resetCleared')) $('resetCleared').onclick = () => {
    cleared.clear();
    try { localStorage.removeItem(LS_KEY); } catch (e) { /* 忽略 */ }
    tlKey = ''; syncTl(latest ? latest.level : clampLevel(+$('level').value));
    log('已重置本机通关标记', 'ev', null);
  };

  window.addEventListener('keydown', e => {
    const t = e.target;
    if (t && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    else if (e.key === 'r' || e.key === 'R') startLevel(curLevel(), curSeed());
    else if (e.key === 'n' || e.key === 'N') startLevel(curLevel() + 1, curSeed());
  });

  /* ───────────── SSE ───────────── */
  const es = new EventSource('/stream');
  es.onopen = () => { setText('bLink', 'SSE 已连接'); setClass('bLink', 'ok', true); };
  es.onerror = () => { setText('bLink', 'SSE 断开'); setClass('bLink', 'ok', false); };
  es.onmessage = e => { try { onSnap(JSON.parse(e.data)); } catch (err) { log('快照解析失败：' + err.message, 'bad', null); } };

  window.addEventListener('resize', fit);
  window.addEventListener('load', fit);

  (function drawKillIcon() {
    const box = $('icoKills');
    if (box) box.appendChild(sprIcon('eD', 12));
  })();

  applyScale();
  applySettings();
  fit();
  log('看板就绪：设置里选关开始；快捷键 空格/R/N', 'ev', null);
})();
