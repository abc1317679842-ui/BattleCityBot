// BattleCityBot — headless environment runner (vm sandbox + DOM/sound stubs).
// levels.js + game.headless.js are concatenated into ONE vm script so top-level
// const/let share a single lexical scope (vm scripts do not share scope across runs).
//
// API: createEnv({seed}) → { start(level,opts), step(n), act(dir,fire,repeat),
//                            state(), save(), load(s), raw }
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEVELS_SRC = fs.readFileSync(path.join(HERE, '..', 'original', 'levels.js'), 'utf8');
const GAME_PATH = path.join(HERE, 'game.headless.js');
if (!fs.existsSync(GAME_PATH)) throw new Error('game.headless.js missing — run build_headless.mjs first');
const GAME_SRC = fs.readFileSync(GAME_PATH, 'utf8');
const BUNDLE = LEVELS_SRC + '\n;\n' + GAME_SRC;

// ── 2D context stub: stores set properties, no-ops every method ──
function makeCtx(canvasEl) {
  const store = { canvas: canvasEl };
  return new Proxy(store, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return () => ({ width: 0 });
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern')
        return () => ({ addColorStop() {} });
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), width: 0, height: 0,
    style: {}, dataset: {}, children: [], value: '', textContent: '', innerHTML: '',
    checked: false, disabled: false, hidden: false, parentNode: null,
    offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {},
    appendChild() {}, removeChild() {}, insertBefore() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    click() {}, focus() {}, blur() {}, remove() {},
    getContext() { return el.__ctx || (el.__ctx = makeCtx(el)); },
    toDataURL() { return ''; },
  };
  return el;
}

class ImageStub {
  constructor() { this.width = 0; this.height = 0; this.onload = null; this.onerror = null; this._src = ''; }
  set src(v) { this._src = v; /* never fires onload: chrOff stays null → fallback rendering */ }
  get src() { return this._src; }
}

const SFX_NAMES = [
  'sfxStartEngine', 'sfxStopEngine', 'sfxPlayerFire', 'sfxEnemyFire', 'sfxEagleHit',
  'sfxSteelHit', 'sfxBrickHit', 'sfxArmorHit', 'sfxLifeUp', 'sfxEntityKill',
  'sfxPowerUpAppear', 'sfxPowerUpCollect', 'sfxStageClear', 'sfxTallyTick',
  'sfxTallyDone', 'sfxVictory', 'sfxGameOver',
];

function makeSandbox() {
  const elements = new Map();
  const getEl = id => { if (!elements.has(id)) elements.set(id, makeEl(id === 'game' ? 'canvas' : 'div')); return elements.get(id); };
  const slots = Array.from({ length: 32 }, () => ({ active: false }));
  // 音效事件队列：game.js 的每个 sfx 调用都是 ROM 里的真实触发点，
  // 无头侧不发声，但必须把它们记下来，否则前端只能靠 30Hz 快照差分反推，
  // 单帧事件（开火、砖/钢命中、装甲命中）会被整段漏掉——这就是"吞声音"。
  const sfxEvents = [];
  let curFrame = 0;               // 游戏帧号（每 update 一帧 +1），事件按帧去重
  const sandbox = {
    console,
    URLSearchParams,
    JSON, Math, Array, Object, Number, String, Boolean, Map, Set, Proxy, Reflect,
    Uint8ClampedArray, Float32Array, Int32Array, Uint8Array, Uint32Array,
    parseInt, parseFloat, isNaN, isFinite, NaN, Infinity, undefined,
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    setTimeout: () => 0, clearTimeout: () => {},
    setInterval: () => 0, clearInterval: () => {},
    Image: ImageStub,
    navigator: { userAgent: 'node-headless', maxTouchPoints: 0 },
    location: { search: '', protocol: 'http:', host: 'localhost', href: 'http://localhost/' },
    document: {
      getElementById: getEl,
      createElement: makeEl,
      body: makeEl('body'),
      documentElement: makeEl('html'),
      fullscreenElement: null, webkitFullscreenElement: null,
      addEventListener() {}, removeEventListener() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
    },
    addEventListener() {}, removeEventListener() {},
    scrollTo() {},
    // ── sound.js stubs (external file not present; game.js calls these as globals) ──
    audioCtx: null, soundEnabled: false,
    slots, SND: { TANK_ENGINE: 0 },
    initAudio() {}, toggleSound() {}, startBGM() {}, stopBGM() {}, stopAllSounds() {},
    soundTick() {}, tickBGM() {},
  };
  for (const name of SFX_NAMES) sandbox[name] = () => { sfxEvents.push({ n: name, f: curFrame }); };
  sandbox.sfxStartEngine = () => { slots[0].active = true; sfxEvents.push({ n: 'sfxStartEngine', f: curFrame }); };
  sandbox.sfxStopEngine = () => { slots[0].active = false; sfxEvents.push({ n: 'sfxStopEngine', f: curFrame }); };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.__sfxEvents = sfxEvents;
  sandbox.__bumpFrame = () => { curFrame++; };
  return sandbox;
}

export function createEnv({ seed = 1 } = {}) {
  const sandbox = makeSandbox();
  vm.createContext(sandbox);
  vm.runInContext(BUNDLE, sandbox, { filename: 'battlecity-headless.js' });
  const H = sandbox.__BC_HEADLESS__;
  if (!H) throw new Error('__BC_HEADLESS__ export missing');
  H.setSeed(seed);
  return {
    seed,
    /** level is 1-based (1..35). opts: {score, lives} for campaign carry-over. */
    start(level, opts) { H.startPlay(level - 1, opts); },
    /** advance n raw physics frames (no action change). */
    step(n = 1) { for (let i = 0; i < n; i++) { sandbox.__bumpFrame(); H.update(); } },
    /** apply one bot action and advance `repeat` physics frames (default 2 → 30 Hz decisions). */
    act(dir, fire, repeat = 2) { H.applyAction(dir, fire); for (let i = 0; i < repeat; i++) { sandbox.__bumpFrame(); H.update(); } },
    state() { return H.aiStateFull(); },
    save() { return H.saveState(); },
    load(s) { H.loadState(JSON.parse(JSON.stringify(s))); },
    /** 取走并清空自上次 drain 以来游戏逻辑真实触发的音效事件名 */
    drainSfx() { const q = sandbox.__sfxEvents; const out = q.slice(); q.length = 0; return out; },
    raw: H,
  };
}