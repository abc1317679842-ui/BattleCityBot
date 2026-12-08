/* CHR 图集引擎 —— 直接使用原版 FC《Battle City》8KB CHR ROM（chr_all.png）
 * 图集：32 列 × 16 行，9px 格（8px + 1px 边框）；BG 库 = abs 0..255，精灵库 = abs 256..511
 * 调色：NES 2C02 主调色板 + 原版 BG/Sprite 调色表（与 ROM $D565 / $D555 一致）
 * 用法：CHR.tile / CHR.meta2x2 / CHR.build()（返回 name→canvas 映射）
 */
(() => {
  'use strict';

  const MASTER = ['#7C7C7C','#0000FC','#0000BC','#4428BC','#940084','#A80020','#A81000','#881400','#503000','#007800','#006800','#005800','#004058','#000000','#000000','#000000','#BCBCBC','#0078F8','#0058F8','#6844FC','#D800CC','#E40058','#F83800','#E45C10','#AC7C00','#00B800','#00A800','#00A844','#008888','#000000','#000000','#000000','#F8F8F8','#3CBCFC','#6888FC','#9878F8','#F878F8','#F85898','#F87858','#FCA044','#F8B800','#B8F818','#58D854','#58F898','#00E8D8','#787878','#000000','#000000','#FCFCFC','#A4E4FC','#B8B8F8','#D8B8F8','#F8B8F8','#F8A4C0','#F0D0B0','#FCE0A8','#F8D878','#D8F878','#B8F8B8','#B8F8D8','#00FCFC','#F8D8F8','#000000','#000000'];

  const BG_SETS = [
    [[0x0F,0x17,0x06,0x00],[0x0F,0x3C,0x10,0x12],[0x0F,0x29,0x09,0x0B],[0x0F,0x00,0x10,0x20]],
    [[0x0F,0x17,0x06,0x00],[0x0F,0x3C,0x12,0x12],[0x0F,0x29,0x09,0x0B],[0x0F,0x00,0x10,0x20]],
    [[0x0F,0x17,0x06,0x00],[0x0F,0x12,0x3C,0x12],[0x0F,0x29,0x09,0x0B],[0x0F,0x00,0x10,0x20]],
  ];
  const SP_SETS = [
    [0x0F,0x18,0x27,0x38],
    [0x0F,0x0A,0x1B,0x3B],
    [0x0F,0x0C,0x10,0x20],
    [0x0F,0x16,0x27,0x28],
  ];

  const CELL = 9, BORDER = 1;
  let sheet = null, sctx = null;
  const cache = new Map();
  let ready = false;

  function grayIdx(v) { return v < 0x2B ? 0 : v < 0x7F ? 1 : v < 0xD5 ? 2 : 3; }

  function palOf(slot, set) {
    if (slot >= 4) return SP_SETS[slot - 4] || SP_SETS[2];
    return (BG_SETS[set || 0] || BG_SETS[0])[slot] || BG_SETS[0][0];
  }

  /* 单块 8×8 瓦片 → 8×8 canvas（transp=true 时把调色索引 0 设为透明） */
  function tile(abs, slot, set, transp) {
    const key = abs + '|' + slot + '|' + (set || 0) + '|' + (transp ? 1 : 0);
    const hit = cache.get(key);
    if (hit) return hit;
    if (!ready) return null;
    const col = abs % 32, row = (abs / 32) | 0;
    const px = col * CELL + BORDER, py = row * CELL + BORDER;
    const src = sctx.getImageData(px, py, 8, 8).data;
    const pal = palOf(slot, set);
    const c = document.createElement('canvas');
    c.width = 8; c.height = 8;
    const x = c.getContext('2d');
    const im = x.createImageData(8, 8);
    for (let i = 0; i < 64; i++) {
      const ci = grayIdx(src[i * 4]);
      if (transp && ci === 0) continue;
      const hex = MASTER[pal[ci] & 0x3F] || '#000000';
      im.data[i * 4] = parseInt(hex.slice(1, 3), 16);
      im.data[i * 4 + 1] = parseInt(hex.slice(3, 5), 16);
      im.data[i * 4 + 2] = parseInt(hex.slice(5, 7), 16);
      im.data[i * 4 + 3] = 255;
    }
    x.putImageData(im, 0, 0);
    cache.set(key, c);
    return c;
  }

  /* 2×2 元瓦片 [TL,TR,BL,BR] → 16×16 canvas */
  function meta(tiles, slot, set, transp) {
    const c = document.createElement('canvas');
    c.width = 16; c.height = 16;
    const x = c.getContext('2d');
    const at = [[0, 0], [8, 0], [0, 8], [8, 8]];
    for (let i = 0; i < 4; i++) {
      const t = tiles[i];
      if (t == null) continue;
      const img = tile(t, slot, set, transp);
      if (img) x.drawImage(img, at[i][0], at[i][1]);
    }
    return c;
  }

  /* 8×16 OAM 对（T 为 8×16 模式下的瓦片字节：上半 = T&0xFE，下半 = T|1） */
  function sprite16(base, rightBase, bank, slot, transp) {
    const c = document.createElement('canvas');
    c.width = 16; c.height = 16;
    const x = c.getContext('2d');
    const pair = (t, ox) => {
      const top = bank + (t & 0xFE), bot = bank + (t | 0x01);
      const a = tile(top, slot, 0, transp), b = tile(bot, slot, 0, transp);
      if (a) x.drawImage(a, ox, 0);
      if (b) x.drawImage(b, ox, 8);
    };
    pair(base, 0);
    pair(rightBase, 8);
    return c;
  }

  /* 坦克：T = base + dir*8 + frame*4（ROM $DB02 DrawTank2x2），2×2 布局 [T,T+2,T+1,T+3] */
  function tank(base, dir, frame, slot) {
    const T = base + dir * 8 + frame * 4;
    const bank = 256;
    const c = document.createElement('canvas');
    c.width = 16; c.height = 16;
    const x = c.getContext('2d');
    const put = (t, ox, oy) => { const im = tile(bank + t, slot, 0, true); if (im) x.drawImage(im, ox, oy); };
    put(T, 0, 0); put(T + 2, 8, 0); put(T + 1, 0, 8); put(T + 3, 8, 8);
    return c;
  }

  function explodeSet(tileBase, slot) {   // 16×16 爆炸/火花：0xF0 / 0xF4 / 0xF8 起
    return meta([tileBase, tileBase + 2, tileBase + 1, tileBase + 3], slot, 0, true);
  }

  /* 所有 sprite 一次性构建 */
  function build() {
    if (!ready) return null;
    const out = {};
    const ENEMY_KIND = { 1: 0x80, 2: 0xA0, 3: 0xC0, 4: 0xE0 };
    for (let dir = 0; dir < 4; dir++) {
      for (let f = 0; f < 2; f++) {
        for (let star = 0; star < 4; star++) out['ts' + star + '_' + dir + '_' + f] = tank(star * 0x20, dir, f, 4);
        for (const k in ENEMY_KIND) out['tk' + k + '_' + dir + '_' + f] = tank(ENEMY_KIND[k], dir, f, 6);
      }
    }
    // 道具：base = 0x81 + type*4（8×16 OAM，奇数字节 → BG 库，不 +256）
    for (let t = 0; t < 6; t++) {
      const base = 0x81 + t * 4;
      out['pu' + t] = sprite16(base & 0xFE, (base + 2) & 0xFE, 0, 6, true);
    }
    // 老鹰：完好 $C8/$CA/$C9/$CB（BG0）；损毁 $CC/$CE/$CD/$CF
    out.egOk = meta([0xC8, 0xCA, 0xC9, 0xCB], 0, 0, false);
    out.egDead = meta([0xCC, 0xCE, 0xCD, 0xCF], 0, 0, false);
    out.egX1 = explodeSet(0xF0, 7);
    out.egX2 = explodeSet(0xF4, 7);
    out.egX3 = explodeSet(0xF8, 7);
    out.ex1 = explodeSet(0xF0, 7);
    out.ex2 = explodeSet(0xF4, 7);
    out.ex3 = explodeSet(0xF8, 7);
    // 出生星：$F1/$F5/$F9 三档 + 空
    out.spw1 = explodeSet(0xF0, 7);
    out.spw2 = explodeSet(0xF4, 7);
    out.spw3 = explodeSet(0xF8, 7);
    out.spw4 = explodeSet(0xF0, 7);
    // 护盾（BG 库 $29/$2D 起，SP2）
    // 原版 $E330 两帧换 tile 只是"相位差"，但 $2D 起那组在 CHR 里是缺口的粗环，
    // 两帧形状差太大 → 观感上"护盾一会儿一个样"。固定用 $29 组，闪烁交给亮度（app.js drawShield）
    out.sh1 = sprite16(0x29, 0x2B, 0, 6, true);
    out.sh2 = sprite16(0x29, 0x2B, 0, 6, true);
    // 子弹爆炸（$B0/$B2/$B4/$B6 起 8×16，BG 库，SP3）
    for (let d = 0; d < 4; d++) {
      const T = (0xB1 + d * 2) & 0xFE;
      const c = document.createElement('canvas');
      c.width = 8; c.height = 16;
      const x = c.getContext('2d');
      const a = tile(T, 7, 0, true), b = tile(T + 1, 7, 0, true);
      if (a) x.drawImage(a, 0, 0);
      if (b) x.drawImage(b, 0, 8);
      out['bx' + d] = c;
    }
    // 地形（BG 库）
    out.tBrick = meta([0x0F, 0x0F, 0x0F, 0x0F], 0, 0, false);
    out.tSteel = meta([0x10, 0x10, 0x10, 0x10], 3, 0, false);
    out.tSteelR = meta([0x20, 0x10, 0x20, 0x10], 3, 0, false);
    out.tSteelB = meta([0x20, 0x20, 0x10, 0x10], 3, 0, false);
    out.tSteelL = meta([0x10, 0x20, 0x10, 0x20], 3, 0, false);
    out.tSteelT = meta([0x10, 0x10, 0x20, 0x20], 3, 0, false);
    out.tWater1 = meta([0x12, 0x12, 0x12, 0x12], 1, 1, false);
    out.tWater2 = meta([0x12, 0x12, 0x12, 0x12], 1, 2, false);
    out.tTree = meta([0x22, 0x22, 0x22, 0x22], 2, 0, true);
    out.tIce = meta([0x21, 0x21, 0x21, 0x21], 3, 0, false);
    if (typeof window !== 'undefined' && window.CHR_DEBUG) window.CHR_SPR = out;
    return out;
  }

  function load(cb) {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      sctx = c.getContext('2d', { willReadFrequently: true });
      sctx.imageSmoothingEnabled = false;
      sctx.drawImage(img, 0, 0);
      sheet = c;
      ready = true;
      cb && cb();
    };
    img.onerror = () => { ready = false; cb && cb(); };
    img.src = 'assets/chr_all.png';
  }

  window.CHR = {
    load, build, tile, meta,
    isReady: () => ready,
    px: 8,
  };
})();
