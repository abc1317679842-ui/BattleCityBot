'use strict';
/* ================================================================
 * Battle City — NES APU Sound Engine (Web Audio API)
 * ROM-accurate reimplementation of $EA7E SoundEngineTick:
 *   - Two-pass architecture (sequence processing → APU write)
 *   - Channel priority: lower slot number wins per hw channel
 *   - Volume envelope decay (NES APU quarter-frame clocked)
 *   - Frequency sweep for pulse channels
 *   - Called every frame from NMI (all game phases)
 * ================================================================ */

// ─── NES APU constants ──────────────────────────────────────────
const NES_CPU_CLOCK = 1789773;  // NTSC CPU clock Hz

// ROM $EE8B pitch table: 12 notes A1-G#2 (11-bit timer periods)
const NES_PITCH = [2034,1920,1812,1710,1603,1524,1438,1358,1282,1210,1142,1078];

// ROM $400E noise periods (NTSC)
const NES_NOISE_PERIODS = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];

// Convert NES timer period to frequency
// Pulse/noise: freq = CPU / (16 * (period + 1))
// Triangle:    freq = CPU / (32 * (period + 1))
function periodToFreq(period, isTriangle) {
  if (period <= 0) return 440;
  const div = isTriangle ? 32 : 16;
  return NES_CPU_CLOCK / (div * (period + 1));
}

// Decode note byte → NES timer period
function noteToPeriod(noteByte) {
  const semi = (noteByte >> 3) & 0x0F;
  const oct  = noteByte & 0x07;
  if (semi >= 12) return 0;
  let period = NES_PITCH[semi];
  period >>= oct;
  return period;
}

// Decode note byte → frequency
function noteToFreq(noteByte, isTriangle) {
  const period = noteToPeriod(noteByte);
  return periodToFreq(period, isTriangle);
}

// ─── Sound sequence data (extracted from ROM) ───────────────────
// Format: [channel, duty/vol, sweep, timerHi, (noiseReg if ch=4), ...commands..., 0xE8]
const SOUND_SEQ = [
  /* slot  0 $EE2C pause toggle */
  [0x02,0x82,0x7F,0x40, 0x64,0x1B,0x2B,0x3B,0x1C,0x2C,0x3C,0x6C,0x53,0xE8],
  /* slot  1 $ED36 BGM pulse1 (one-shot) */
  [0x01,0x81,0x7F,0x40, 0xEF,0x68,0x1B,0x2B,0x33,0xF0,0x02,0x06,0x33,0x43,0x53,0xF0,0x02,0x0C,0x43,0x53,0x04,0xF0,0x02,0x12,0x5B,0x0C,0x1C,0xF0,0x02,0x18,0x78,0x1C,0x68,0x1C,0x1C,0x1C,0x78,0x1C,0xE8],
  /* slot  2 $ED5D BGM triangle (one-shot) */
  [0x03,0x10,0x7F,0x08, 0x78,0x1A,0x68,0x1A,0xF1,0x03,0x07,0x78,0x32,0x68,0x32,0xF1,0x03,0x0E,0x78,0x42,0x68,0x42,0xF1,0x03,0x15,0x5A,0xF1,0x03,0x19,0x0B,0xF1,0x03,0x1D,0x78,0x52,0x68,0x52,0xF1,0x03,0x24,0x78,0x52,0xE8],
  /* slot  3 $ED88 BGM pulse2 (one-shot) */
  [0x02,0x81,0x7F,0x40, 0x78,0x51,0x68,0x51,0xF2,0x03,0x07,0x78,0x0A,0x68,0x0A,0xF2,0x03,0x0E,0x78,0x1A,0x68,0x1A,0xF2,0x03,0x15,0x32,0xF2,0x03,0x19,0x42,0xF2,0x03,0x1D,0x78,0x3A,0x68,0x3A,0xF2,0x03,0x24,0x78,0x3A,0xE8],
  /* slot  4 $EE9F life-up P1 */
  [0x01,0xA0,0x7F,0x40, 0x66,0x1C,0x3C,0x1C,0x53,0x1C,0x3C,0x05,0x72,0x54,0xE8],
  /* slot  5 $EEAE life-up P2 */
  [0x02,0x90,0x7F,0x40, 0x62,0x38,0x66,0xEA,0x20,0x3B,0x53,0x3B,0x1B,0x3B,0x53,0x1C,0x6A,0x14,0xE8],
  /* slot  6 $EE19 powerup collect */
  [0x02,0x80,0x7F,0x40, 0x63,0x52,0x1B,0x3B,0x53,0x4A,0x13,0x33,0x4B,0x1B,0x3B,0x53,0x1C,0x3C,0xE8],
  /* slot  7 $EDB3 noise explosion */
  [0x04,0x1F,0x7F,0x30,0x0A, 0x62,0x49,0x49,0xEA,0x1E,0x49,0x49,0xEA,0x1D,0x49,0x49,0xEA,0x1C,0x49,0x49,0xEA,0x1B,0x49,0x49,0xEA,0x1A,0x49,0xEA,0x19,0x49,0xEA,0x18,0x49,0xE8],
  /* slot  8 $EDD5 (unused in ROM) */
  [0x02,0x1F,0x7F,0x30, 0x62,0x00,0x01,0x00,0xEA,0x1E,0x01,0x00,0xEA,0x1D,0x01,0x00,0x01,0x00,0xEA,0x1C,0x01,0xEA,0x1B,0x00,0xEA,0x1A,0x01,0xEA,0x19,0x00,0xE8],
  /* slot  9 $EE48 powerup appear */
  [0x02,0x60,0x7F,0x40, 0x64,0x52,0x3A,0x52,0x03,0x52,0x03,0x13,0x1B,0xE8],
  /* slot 10 $EE03 entity kill noise */
  [0x04,0x1F,0x7F,0x40,0x0A, 0x62,0x51,0xEA,0x1E,0x51,0xEA,0x08,0x6A,0x51,0xE8],
  /* slot 11 $EDF4 eagle hit */
  [0x02,0x20,0x7F,0x30, 0x63,0x1A,0x12,0x51,0x31,0x19,0x11,0x50,0x30,0x18,0xE8],
  /* slot 12 $EE5E brick hit */
  [0x03,0x07,0x7F,0x08, 0x61,0x3A,0x13,0x22,0xE8],
  /* slot 13 $EE56 steel/water hit */
  [0x02,0xD5,0x7F,0x00, 0x62,0x1C,0x1D,0xE8],
  /* slot 14 $EE67 armor hit */
  [0x02,0x40,0x7F,0x00, 0x61,0x3D,0x62,0x45,0xEA,0x10,0x28,0xE8],
  /* slot 15 $EE12 player fire (sweep) */
  [0x01,0x8F,0x82,0x10, 0x6F,0x2C,0xE8],
  /* slot 16 $EE95 enemy fire */
  [0x01,0x1F,0x7F,0x28, 0x61,0x22,0x42,0x5A,0x1B,0xE8],
  /* slot 17 $EE8C tank engine (loops via F9) */
  [0x02,0x80,0x94,0x48, 0x62,0x40,0x48,0xF9,0x05,0xE8],
  /* slot 18 $EE82 eagle alarm (loops via F9) */
  [0x02,0x8C,0x94,0x40, 0x61,0x10,0x64,0x18,0xF9,0x05,0xE8],
  /* slot 19 $EE73 tally tick */
  [0x02,0x80,0x7F,0x18, 0x61,0x39,0xE8],
  /* slot 20 $EE7A tally tick noise */
  [0x04,0x00,0x7F,0x28,0x0A, 0x61,0x28,0xE8],
  /* slot 21 $EEC1 stage clear melody */
  [0x01,0xB8,0x7F,0x40, 0xEF,0x65,0x0C,0x53,0xF0,0x0C,0x05,0x0C,0x53,0xF0,0x0C,0x0B,0x34,0x24,0xF0,0x08,0x10,0xEA,0x30,0xB0,0x50,0xEA,0x20,0x9C,0x54,0xE8],
  /* slot 22 $EEDF stage clear harmony */
  [0x02,0xB8,0x7F,0x40, 0x65,0x43,0x33,0xF1,0x0C,0x04,0x43,0x33,0xF1,0x0C,0x0A,0x14,0x4B,0xF1,0x08,0x0F,0xEA,0x3A,0x30,0x50,0x09,0x29,0x31,0x51,0x0A,0x2A,0x32,0x52,0x0B,0x2B,0x33,0x53,0x0C,0x2C,0x9C,0xEA,0x20,0x2C,0xE8],
  /* slot 23 $EF0A stage clear bass */
  [0x03,0x00,0x7F,0x08, 0xA1,0x01,0x01,0xEE,0x15,0x6A,0x0B,0x0B,0x0B,0xEE,0x22,0x6F,0x33,0x65,0x43,0x7E,0xEE,0x33,0x53,0x6A,0xEE,0x15,0x43,0x33,0x53,0x6F,0xEE,0x22,0x13,0x65,0x23,0x7E,0xEE,0x33,0x33,0x6A,0xEE,0x15,0x23,0x13,0x4A,0x9C,0xEE,0xFF,0x32,0xE8],
  /* slot 24 $EF3C victory melody */
  [0x01,0x42,0x7F,0x40, 0x66,0x1B,0x0B,0x78,0x1B,0x68,0x52,0x42,0x32,0x1A,0x1A,0x1A,0x78,0x1A,0xE8],
  /* slot 25 $EF4F victory harmony */
  [0x02,0x82,0x7F,0x40, 0x66,0x52,0x52,0x78,0x52,0x68,0x32,0x2A,0x12,0x1A,0x1A,0x1A,0x78,0x1A,0xE8],
  /* slot 26 $EF62 victory bass */
  [0x03,0x10,0x7F,0x08, 0x66,0x3B,0x33,0x78,0x3B,0x68,0x1B,0x0B,0x52,0x52,0x52,0x52,0x78,0x52,0xE8],
  /* slot 27 $EE3A tally complete */
  [0x02,0x82,0x7F,0x40, 0x63,0x53,0x1B,0x1C,0x3B,0x3C,0x53,0x6A,0x54,0xE8],
];

// ─── Named sound slots for readability ──────────────────────────
const SND = {
  PAUSE:          0,  // ROM $8218: Select button toggles pause
  BGM_SQ1:        1,  // ROM $81C7: one-shot stage BGM
  BGM_TRI:        2,  // ROM $81CA
  BGM_SQ2:        3,  // ROM $81CD
  LIFE_UP_P1:     4,  // ROM $9163/$AA42
  LIFE_UP_P2:     5,  // ROM $9166/$AA45
  POWERUP_COLLECT: 6, // ROM $A9C7: powerup picked up
  EXPLOSION:      7,  // 槽 7  sound_PlayerExplode（玩家坦爆炸：长噪声扫频）
  UNUSED8:        8,  // 槽 8  sound_Unknown1（ROM 中从不触发）
  POWERUP_APPEAR: 9,  // 槽 9  sound_BonusAppears
  ENTITY_KILL:    10, // 槽 10 sound_EnemyExplode（敌坦爆炸：短噪声，4 字节序列）
  EAGLE_HIT:      11, // 槽 11 sound_HQExplode（基地爆炸）
  BRICK_HIT:      12, // 槽 12 sound_BrickRicochet（仅玩家弹打砖）
  STEEL_HIT:      13, // 槽 13 sound_ArmourRicochetWall（仅玩家弹打钢墙弹开）
  ARMOR_HIT:      14, // 槽 14 sound_ArmourRicochetTank（装甲坦被命中未毁）
  PLAYER_FIRE:    15, // 槽 15 sound_Shoot（仅玩家开火；敌方开火原版无声）
  ICE_SLIDE:      16, // 槽 16 sound_Ice（玩家在冰面打滑）
  MOVE:           17, // 槽 17 sound_Move（玩家移动循环音，无结束字节）
  ENGINE_START:   18, // 槽 18 sound_Engine（关卡开场的一次性引擎启动）
  TALLY_TICK:     19, // ROM $8D2A/$8D48: result screen tick
  TALLY_TICK2:    20, // ROM $8D2D/$8D4B: result screen tick noise
  STAGE_CLEAR1:   21, // ROM $847D
  STAGE_CLEAR2:   22, // ROM $8480
  STAGE_CLEAR3:   23, // ROM $8483
  VICTORY1:       24, // ROM $861B
  VICTORY2:       25, // ROM $861E
  VICTORY3:       26, // ROM $8621
  TALLY_DONE:     27, // ROM $8E7E/$8ED9: tally complete jingle
};

// ─── Audio context and channels ─────────────────────────────────
let audioCtx = null;
let masterGain = null;
let limiter = null;
let recordDest = null;
let soundEnabled = true;
let audioInited = false;

// 4 APU channels: pulse1(0), pulse2(1), triangle(2), noise(3)
const channels = [null, null, null, null];

// Noise buffer for noise channel
let noiseBuffer = null;

// ─── NES APU Waveform Generation ────────────────────────────────

const dutyWaves = [null, null, null, null];

function initWaves() {
  // Duty cycles: 0=12.5%, 1=25%, 2=50%, 3=25% negated
  const duties = [0.125, 0.25, 0.5, 0.75];
  for (let d = 0; d < 4; d++) {
    const n = 64;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      real[i] = (2 / (i * Math.PI)) * Math.sin(i * Math.PI * duties[d]);
    }
    dutyWaves[d] = audioCtx.createPeriodicWave(real, imag);
  }

  // Create 15-bit LFSR long-mode noise buffer
  const len = 32767;
  noiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  let shiftReg = 1;
  for (let i = 0; i < len; i++) {
    const feedback = (shiftReg & 1) ^ ((shiftReg >> 1) & 1);
    shiftReg = (shiftReg >> 1) | (feedback << 14);
    data[i] = (shiftReg & 1) ? -1 : 1;
  }
}

function initAudio() {
  if (audioInited) return;
  audioInited = true;

  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  } catch (e) {
    soundEnabled = false;
    return;
  }

  initWaves();

  masterGain = audioCtx.createGain();
  // 0.15 是原版「安静」口径；网页侧由 app.js 的 setVol() 覆盖成 0.8×音量百分比。
  // 100% 时要能到 0.8 满幅（原来最高只有 0.3，这就是「开到 100 还嫌小」的原因）。
  masterGain.gain.value = 0.5;
  // 四通道同时满幅时峰值可能到 ~1.5，加一级压缩器兜削波，避免爆音/失真
  // 阈值别压太低：原版是模拟加法混音，没有压缩；-4dB(0.63) 时两条音效叠加就会
  // 被 6:1 压掉，听起来像"最响的那个被吞了"。放到 -2dB、4:1，只在四路齐满时兜底。
  limiter = audioCtx.createDynamicsCompressor();
  limiter.threshold.value = -2;    // 约 0.79 以上才压
  limiter.knee.value = 0;
  limiter.ratio.value = 4;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.15;
  masterGain.connect(limiter);
  limiter.connect(audioCtx.destination);

  // Recording tap: parallel audio destination for MediaRecorder
  recordDest = audioCtx.createMediaStreamDestination();
  masterGain.connect(recordDest);

  // Initialize 4 channels
  for (let i = 0; i < 4; i++) {
    channels[i] = {
      osc: null,
      gain: null,
      type: i < 2 ? 'pulse' : i === 2 ? 'triangle' : 'noise',
      active: false,
    };
    createChannelNodes(i);
  }
}

function createChannelNodes(chIdx) {
  const ch = channels[chIdx];
  if (!ch || !audioCtx) return;

  // Clean up old nodes
  if (ch.osc) { try { ch.osc.stop(); } catch(e){} }
  if (ch.lp) { try { ch.lp.disconnect(); } catch(e){} }
  if (ch.gain) { try { ch.gain.disconnect(); } catch(e){} }

  ch.gain = audioCtx.createGain();
  ch.gain.gain.value = 0;
  ch.gain.connect(masterGain);

  if (chIdx < 2) {
    // Pulse wave
    ch.osc = audioCtx.createOscillator();
    ch.osc.setPeriodicWave(dutyWaves[2]); // Default 50%
    ch.osc.frequency.value = 440;
    ch.osc.connect(ch.gain);
    ch.osc.start();
  } else if (chIdx === 2) {
    // Triangle wave
    ch.osc = audioCtx.createOscillator();
    ch.osc.type = 'triangle';
    ch.osc.frequency.value = 440;
    ch.osc.connect(ch.gain);
    ch.osc.start();
  } else {
    // Noise channel
    ch.osc = audioCtx.createBufferSource();
    ch.osc.buffer = noiseBuffer;
    ch.osc.loop = true;
    // 电视喇叭低通：NES 噪声的 LFSR 时钟到 224kHz（槽 10 敌坦爆炸），频谱一直铺到
    // 硬件上限。网页直出是一片"静电嘶"，加 10kHz 低通才落成 CRT 上听到的"噗/嘶"。
    // 槽 7 玩家爆炸的周期只有 7kHz，本就在这条线以下，音色不受这条滤波影响。
    ch.lp = audioCtx.createBiquadFilter();
    ch.lp.type = 'lowpass';
    ch.lp.frequency.value = 10000;
    ch.lp.Q.value = 0.707;
    ch.osc.connect(ch.lp);
    ch.lp.connect(ch.gain);
    ch.osc.start();
  }
  ch.active = true;
}

// 噪声源重开：NES 的 LFSR 是自由连续运行的，每次爆炸的噪声起点都是随机的。
// 网页若一直复用同一条 bufferSource（loop 播同一段 0.68s 采样），
// 每次击毁听到的是完全相同的波形——连续击杀会明显"电子、机械"，这也是听感怪的一条。
function restartNoiseSource() {
  const ch = channels[3];
  if (!ch || !audioCtx || !noiseBuffer) return;
  try { ch.osc.stop(); } catch (e) {}
  try { ch.osc.disconnect(); } catch (e) {}
  const src = audioCtx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  if (ch.lp) src.connect(ch.lp); else src.connect(ch.gain);
  src.start(0, Math.random() * noiseBuffer.duration);
  ch.osc = src;
  hwFreq[3] = null;      // 强制下一个 tick 重新写 playbackRate（新 source 默认 1.0）
}

// ─── Sound slot state ───────────────────────────────────────────
let sfxStamp = 0;   // 触发时间戳：同一硬件通道上「后触发的音效优先」
const slots = [];
const SND_PRIO_MUSIC = new Set([1, 2, 3]);      // BGM 三段
const SND_PRIO_SUSTAIN = new Set([17, 18]);     // 引擎、鹰告警（持续音）
function sndPrioOf(i) { return SND_PRIO_MUSIC.has(i) ? 1 : (SND_PRIO_SUSTAIN.has(i) ? 2 : 0); }
const hwFreq = [null, null, null, null];        // 每条硬件通道当前已写入的音高，防止仲裁切换后音高残留
for (let i = 0; i < 28; i++) {
  slots.push({
    active: false,
    channel: 0,       // 0-3 mapped from NES ch 1-4
    seq: null,         // reference to SOUND_SEQ[i]
    pos: 0,            // current position in command stream
    dur: 0,            // frames remaining for current note
    durSaved: 0,       // saved duration for HOLD
    vol: 0,            // volume 0-15 (constant-volume mode)
    freq: 0,           // current frequency Hz
    period: 0,         // NES timer period (for sweep computation)
    noisePeriodIdx: 0, // noise period index ($400E bits 3-0)
    duty: 2,           // duty cycle index 0-3
    volByte: 0,        // raw duty/vol register byte
    loopCtr: [0,0,0],  // 3-level loop counters
    needsWrite: false,  // flag: new note ready, write to APU next pass
    // Envelope state (NES APU hardware envelope simulation)
    useEnvelope: false, // true when volByte bit4=0
    envVol: 15,         // current envelope volume (15→0)
    envDivider: 0,      // envelope divider counter
    envPeriod: 0,       // envelope period (volByte bits 3-0)
    envLoop: false,     // envelope loop flag (volByte bit5)
    envStartFlag: false, // restart envelope on next clock
    // Sweep state (NES APU sweep unit simulation, pulse channels only)
    sweepEnabled: false,
    sweepPeriod: 0,     // sweep divider reload
    sweepNegate: false,
    sweepShift: 0,
    sweepDivider: 0,
  });
}

// ─── Helper: update vol/envelope state from volByte ─────────────
function updateVolState(s) {
  const constVol = !!(s.volByte & 0x10);
  s.useEnvelope = !constVol;
  s.duty = (s.volByte >> 6) & 3;
  if (constVol) {
    s.vol = s.volByte & 0x0F;
  } else {
    s.envPeriod = s.volByte & 0x0F;
    s.envLoop = !!(s.volByte & 0x20);
    // Don't reset envVol here — only on note start
  }
}

// ─── Trigger a sound ────────────────────────────────────────────
function playSound(slotIdx) {
  if (!soundEnabled || !audioCtx || slotIdx < 0 || slotIdx >= 28) return;
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const seq = SOUND_SEQ[slotIdx];
  if (!seq || seq.length < 5) return;

  const s = slots[slotIdx];
  s.active = true;
  s.seq = seq;
  s.t0 = ++sfxStamp;

  // Parse header
  const chSel = seq[0];  // 1=sq1, 2=sq2, 3=tri, 4=noise
  s.channel = (chSel >= 1 && chSel <= 4) ? chSel - 1 : 0;
  s.volByte = seq[1];    // duty/volume register

  // Initialize volume / envelope state
  const constVol = !!(seq[1] & 0x10);
  s.useEnvelope = !constVol;
  s.duty = (seq[1] >> 6) & 3;
  if (constVol) {
    s.vol = seq[1] & 0x0F;
  } else {
    s.envPeriod = seq[1] & 0x0F;
    s.envLoop = !!(seq[1] & 0x20);
    s.envVol = 15;
    s.envDivider = s.envPeriod;
    s.envStartFlag = true;
    s.vol = 15;
  }

  // Initialize sweep state (pulse channels only)
  s.sweepEnabled = false;
  if (s.channel < 2) {
    const sweep = seq[2];
    if (sweep & 0x80) {
      s.sweepEnabled = true;
      s.sweepPeriod = (sweep >> 4) & 7;
      s.sweepNegate = !!(sweep & 0x08);
      s.sweepShift = sweep & 7;
      s.sweepDivider = s.sweepPeriod;
    }
  }

  const hdrSize = chSel === 4 ? 5 : 4;
  s.pos = hdrSize;
  s.dur = 0;
  s.durSaved = 0;
  s.freq = 0;
  s.period = 0;
  // 噪声槽：header 第 5 字节就是 ROM 写进 $400E 的初值（第 4 字节是 $400F 的无关位）。
  // 之前固定从 0 起步，槽 10 的前两帧等于用错音高。
  s.noisePeriodIdx = (chSel === 4 && seq.length > 4) ? (seq[4] & 0x0F) : 0;
  s.needsWrite = false;
  s.loopCtr = [0, 0, 0];
  if (s.channel === 3) {
    restartNoiseSource();
    setChannelFreq(3, s.noisePeriodIdx);
    hwFreq[3] = s.noisePeriodIdx;
  }
}

function stopSound(slotIdx) {
  if (slotIdx < 0 || slotIdx >= 28) return;
  slots[slotIdx].active = false;
}

function stopAllSounds() {
  for (let i = 0; i < 28; i++) stopSound(i);
  for (let c = 0; c < 4; c++) silenceChannel(c);
}

// ─── Channel helpers ────────────────────────────────────────────
function setChannelFreq(chIdx, freqOrPeriod) {
  if (!channels[chIdx] || !channels[chIdx].active) return;
  const ch = channels[chIdx];
  if (chIdx < 3 && ch.osc) {
    const freq = Math.max(20, Math.min(freqOrPeriod, 20000));
    ch.osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
  }
  // Noise channel: vary playback rate for pitch approximation
  if (chIdx === 3 && ch.osc) {
    const period = NES_NOISE_PERIODS[freqOrPeriod & 0x0F];
    const freq = NES_CPU_CLOCK / period;
    // LFSR 时钟高于采样率时（槽 10 敌坦爆炸用的是 idx 1 ≈ 224kHz），原版在
    // 可听范围里就是一段宽带白噪。此时若按 rate=4.66 让浏览器加速播，重采样
    // 会插值低通：实测 14k/18k 带能量只剩白噪的 55% / 37%，RMS 从 0.62 掉到
    // 0.507，听感由"嘶"变"闷响"。所以 rate 锁 1，等价于 1:1 播白噪。
    const rate = Math.min(1, freq / audioCtx.sampleRate);
    ch.osc.playbackRate.setValueAtTime(rate, audioCtx.currentTime);
  }
}

function setChannelDuty(chIdx, dutyIdx) {
  if (chIdx >= 2 || !channels[chIdx] || !channels[chIdx].osc) return;
  channels[chIdx].osc.setPeriodicWave(dutyWaves[dutyIdx & 3]);
}

// ─── 通道基准增益：按「波形有效功率」而不是按峰值对齐 ─────────────
// NES 硬件四路混合，主观响度约等于各路有效功率。网页把峰值直接当增益，
// 方波峰值=RMS、三角/噪声峰值≠RMS，结果方波（脉冲通道）比噪声通道响 7dB 以上，
// 用户听到的就是「我方开火最响、爆炸/打击几乎听不见」。
// 这里把系数换成「峰值 × 波形 RMS」归一：pulse(RMS≈1.0)、triangle(≈0.577)、
// 噪声(白噪≈0.52)。噪声原本 0.4 被低估约 4dB，单独抬到 0.62。
const CH_BASE = [0.48, 0.48, 0.72, 0.62];  // [pulse1, pulse2, triangle, noise]

// ─── 逐音效补偿表（偏离 ROM 原始电平，按用户听感平衡） ───────────
// 依据：离线模拟每条 SOUND_SEQ 的 envelope×通道系数，算出相对 RMS。
// 原始相对响度（以开火=1.00 计）：开火 1.00 / 移动 0.76 / 打砖 0.74 /
// 装甲 0.78 / 道具拾取 0.66 / 道具出现 0.59 / 基地 0.66 / 敌毁 0.44 /
// 玩家爆炸 0.44 / 打钢 0.36 / 过关贝斯 0.18。目标是把 0.18~1.00 压到 0.55~0.75。
const SFX_TRIM = [
  1.00, 1.00, 1.00, 1.00,  // 0 暂停 1-3 BGM
  1.00, 1.00,              // 4 5 1UP
  1.00,                    // 6 道具拾取
  1.05,                    // 7 玩家坦爆炸（长噪声，稍抬）
  1.00,                    // 8 未用
  1.15,                    // 9 道具出现
  1.00,                    // 10 敌坦击毁
  1.00,                    // 11 基地被击
  0.78,                    // 12 打砖（触发极密，压低防盖住其他）
  2.40,                    // 13 打钢/水（ROM const-vol=5，实测峰值只有开火的 55%）
  1.15,                    // 14 装甲命中
  0.68,                    // 15 玩家开火（原本最响，压 3.3dB）
  0.62,                    // 16 冰面打滑
  0.45,                    // 17 引擎/移动（持续音累积最占耳朵，压 7dB）
  0.65,                    // 18 引擎启动/鹰告警
  1.00, 1.00,              // 19 20 结算 tick
  1.20, 1.20,              // 21 22 过关旋律
  2.20,                    // 23 过关贝斯（三角低音原始只有开火 18%）
  1.00, 1.00,              // 24 25 胜利
  1.00,                    // 26
  0.80,                    // 27 结算完成
];

function setChannelVol(chIdx, vol4bit, trim) {
  if (!channels[chIdx] || !channels[chIdx].gain) return;
  const t = trim == null ? 1 : trim;
  let gain;
  if (chIdx === 2) {
    // Triangle has no volume control in NES — it's on or off
    gain = vol4bit > 0 ? CH_BASE[2] * t : 0;
  } else if (chIdx === 3) {
    gain = (vol4bit / 15) * CH_BASE[3] * t;
  } else {
    gain = (vol4bit / 15) * CH_BASE[chIdx] * t;
  }
  channels[chIdx].gain.gain.setValueAtTime(gain, audioCtx.currentTime);
}

function silenceChannel(chIdx) {
  setChannelVol(chIdx, 0);
}

// ─── Per-frame sound engine tick (ROM $EA7E) ────────────────────
// Two-pass architecture matching the ROM:
//   Pass 1 (processSequences): advance all active sequences
//   Pass 2 (writeAudio): lower slot number wins per hw channel
// Plus envelope/sweep ticking between passes.
function soundTick() {
  if (!soundEnabled || !audioCtx) return;

  // ── Pass 1: Process sequences ──────────────────────────────────
  for (let i = 0; i < 28; i++) {
    const s = slots[i];
    if (!s.active) continue;

    // Decrement duration
    if (s.dur > 0) {
      s.dur--;
      if (s.dur > 0) continue;
      // Duration expired — fall through to read next command
    }

    // Process command bytes
    const seq = s.seq;
    let safety = 40;
    while (s.pos < seq.length && safety-- > 0) {
      const b = seq[s.pos++];

      if (b <= 0x5F) {
        // NOTE: decode pitch
        if (s.channel < 2) {
          s.period = noteToPeriod(b);
          s.freq = periodToFreq(s.period, false);
        } else if (s.channel === 2) {
          s.period = noteToPeriod(b);
          s.freq = periodToFreq(s.period, true);
        } else {
          s.noisePeriodIdx = b & 0x0F;
        }
        // Restart envelope on new note (ROM: writing $4003/$4007 restarts envelope)
        s.envStartFlag = true;
        // Reset sweep divider on new note
        if (s.sweepEnabled) s.sweepDivider = s.sweepPeriod;
        s.needsWrite = true;
        // Use saved duration if we have one
        if (s.durSaved > 0 && s.dur === 0) {
          s.dur = s.durSaved;
        }
        break;  // one note per frame

      } else if (b === 0x60) {
        // HOLD: sustain current note with saved duration
        if (s.durSaved > 0) s.dur = s.durSaved;
        break;

      } else if (b >= 0x61 && b <= 0xE7) {
        // DURATION: set frames
        s.dur = b - 0x60;
        s.durSaved = s.dur;
        // Continue reading — duration is followed by a note

      } else if (b === 0xE8) {
        // STOP
        s.active = false;
        break;

      } else if (b === 0xE9) {
        // MODIFY VOL high-2 (ROM $EDC6: AND #$3F, ORA param)
        if (s.pos < seq.length) {
          const p = seq[s.pos++];
          s.volByte = (s.volByte & 0x3F) | p;
          updateVolState(s);
        }
      } else if (b === 0xEA) {
        // MODIFY VOL low-6 (ROM $EDD8: AND #$C0, ORA param)
        if (s.pos < seq.length) {
          const p = seq[s.pos++];
          s.volByte = (s.volByte & 0xC0) | p;
          updateVolState(s);
        }
      } else if (b === 0xEB) {
        // MODIFY VOL low-4 (ROM $EC45: AND #$F0 keeps high nibble, ORA param sets low nibble)
        if (s.pos < seq.length) {
          const p = seq[s.pos++];
          s.volByte = (s.volByte & 0xF0) | p;
          updateVolState(s);
        }
      } else if (b === 0xEC) {
        // SET SWEEP
        if (s.pos < seq.length) {
          const sweep = seq[s.pos++];
          if (s.channel < 2) {
            s.sweepEnabled = !!(sweep & 0x80);
            s.sweepPeriod = (sweep >> 4) & 7;
            s.sweepNegate = !!(sweep & 0x08);
            s.sweepShift = sweep & 7;
            s.sweepDivider = s.sweepPeriod;
          }
        }
      } else if (b === 0xED) {
        // SET TIMER-HI (ignored — period is computed from note)
        if (s.pos < seq.length) s.pos++;
      } else if (b === 0xEE) {
        // SET DUTY/VOL (full replace)
        if (s.pos < seq.length) {
          s.volByte = seq[s.pos++];
          updateVolState(s);
        }
      } else if (b === 0xEF) {
        // LOOP-RESET
        s.loopCtr = [0, 0, 0];

      } else if (b >= 0xF0 && b <= 0xF2) {
        // LOOP command (3 levels)
        const level = b - 0xF0;
        if (s.pos + 1 < seq.length) {
          const repeatCount = seq[s.pos++];
          const restartOff  = seq[s.pos++];
          s.loopCtr[level]++;
          if (s.loopCtr[level] >= repeatCount) {
            s.loopCtr[level] = 0;
          } else {
            const hdrSize = (s.seq[0] === 4) ? 5 : 4;
            s.pos = hdrSize + restartOff;
          }
        }

      } else if (b >= 0xF3 && b <= 0xF8) {
        // F3-F8: increment internal sub-counter (ROM $EC99: INC byte5)
        // No parameter byte consumed — just a NOP-like tick

      } else if (b === 0xF9) {
        // F9: set read offset = param (ROM $ECA5: absolute jump within sequence)
        // param is raw byte5 value (absolute offset from sequence start, includes header)
        if (s.pos < seq.length) {
          s.pos = seq[s.pos];
        }

      } else {
        // Unknown command — skip param byte
        if (s.pos < seq.length) s.pos++;
      }
    }
  }

  // ── Tick envelopes (~3 quarter-frame clocks per game frame) ─────
  // NES 5-step mode: 4 envelope clocks per 37282-cycle sequence,
  // NMI fires every ~29830 cycles → ~3.2 clocks per frame. Use 3.
  for (let i = 0; i < 28; i++) {
    const s = slots[i];
    if (!s.active) continue;
    if (!s.useEnvelope) continue;

    for (let q = 0; q < 3; q++) {
      if (s.envStartFlag) {
        // NES: start flag reloads divider + sets decay to 15, then clears flag.
        // This happens AT the clock edge, not consuming a clock cycle.
        s.envStartFlag = false;
        s.envVol = 15;
        s.envDivider = s.envPeriod;
        // Fall through to normal tick (don't skip this clock)
      }
      if (s.envDivider > 0) {
        s.envDivider--;
      } else {
        s.envDivider = s.envPeriod;
        if (s.envVol > 0) {
          s.envVol--;
        } else if (s.envLoop) {
          s.envVol = 15;
        }
      }
    }
  }

  // ── Tick sweeps (2 half-frame clocks per game frame, pulse only)
  for (let i = 0; i < 28; i++) {
    const s = slots[i];
    if (!s.active || !s.sweepEnabled || s.channel >= 2) continue;
    if (s.period <= 0) continue;

    for (let h = 0; h < 2; h++) {
      if (s.sweepDivider > 0) {
        s.sweepDivider--;
      } else {
        s.sweepDivider = s.sweepPeriod;
        if (s.sweepShift > 0) {
          const change = s.period >> s.sweepShift;
          let newPeriod;
          if (s.sweepNegate) {
            // Pulse 1: ones' complement (subtract + extra -1)
            // Pulse 2: two's complement (just subtract)
            newPeriod = s.period - change - (s.channel === 0 ? 1 : 0);
          } else {
            newPeriod = s.period + change;
          }
          if (newPeriod > 0 && newPeriod < 0x800) {
            s.period = newPeriod;
            s.freq = periodToFreq(s.period, false);
            s.needsWrite = true;
          } else if (newPeriod >= 0x800) {
            // Sweep overflow silences the channel (mute flag)
            s.active = false;
          }
        }
      }
    }
  }

  // ── Pass 2: 通道仲裁 ───────────────────────────────────────────
  // 原版硬件一条通道同一时刻只能发一个音，但原版是硬件混音，且 BGM 与音效
  // 复用同一通道时会互相压掉。网页版若照抄「槽号小的独占通道」，BGM（槽 1/2/3）
  // 就会把砖/钢/装甲/开火全吞掉——这就是用户听到的「吞声音、没实时性」。
  // 这里按优先级仲裁：
  //   0 打击/开火/爆炸等一次性音效（同通道后触发者胜，保证听感实时）
  //   1 BGM（只让位于一次性音效）
  //   2 持续音（引擎、鹰告警）——没有音效和 BGM 时才发声，绝不吞掉打击音
  const best = [null, null, null, null];
  for (let i = 0; i < 28; i++) {
    const s = slots[i];
    if (!s.active) continue;
    const ch = s.channel;
    const pr = sndPrioOf(i);
    const cur = best[ch];
    let win = false;
    if (!cur) win = true;
    else if (pr < cur.prio) win = true;
    else if (pr === cur.prio) {
      if (pr === 0) win = (s.t0 || 0) > (cur.slot.t0 || 0);   // 一次性音效：新的压旧的
      else win = i < cur.i;                                   // BGM/持续音：保持 ROM 槽号次序
    }
    if (win) best[ch] = { prio: pr, i, slot: s };
  }

  for (let ch = 0; ch < 4; ch++) {
    const b = best[ch];
    if (!b) { silenceChannel(ch); hwFreq[ch] = null; continue; }
    const s = b.slot;
    if (ch < 2) setChannelDuty(ch, s.duty);
    const target = ch < 3 ? s.freq : s.noisePeriodIdx;
    if (s.needsWrite || hwFreq[ch] !== target) {
      if (ch < 3) setChannelFreq(ch, s.freq);
      else setChannelFreq(3, s.noisePeriodIdx);
      hwFreq[ch] = target;
      s.needsWrite = false;
    }
    setChannelVol(ch, s.useEnvelope ? s.envVol : s.vol, SFX_TRIM[b.i]);
  }
  if (typeof window !== 'undefined' && window.SND_DEBUG) window.__sndWin = [best[0] && best[0].i, best[1] && best[1].i, best[2] && best[2].i, best[3] && best[3].i];
}

// ─── BGM control ────────────────────────────────────────────────
// ROM $81C5: BGM is triggered once at stage start, plays through, and stops.
// No auto-restart — the short melody IS the complete BGM.
let bgmPlaying = false;

function startBGM() {
  if (!soundEnabled) return;
  bgmPlaying = true;
  playSound(SND.BGM_SQ1);
  playSound(SND.BGM_TRI);
  playSound(SND.BGM_SQ2);
}

function stopBGM() {
  bgmPlaying = false;
  stopSound(SND.BGM_SQ1);
  stopSound(SND.BGM_TRI);
  stopSound(SND.BGM_SQ2);
}

// No-op kept for call-site compatibility; ROM does not re-trigger BGM
function tickBGM() {}

// ─── High-level SFX helpers（槽位与 ROM $7803 Sound_PtrTbl 一一对应）─────
function sfxPlayerFire()   { playSound(SND.PLAYER_FIRE); }   // 槽 15 Shoot
function sfxBrickHit()     { playSound(SND.BRICK_HIT); }      // 槽 12
function sfxSteelHit()     { playSound(SND.STEEL_HIT); }      // 槽 13
function sfxArmorHit()     { playSound(SND.ARMOR_HIT); }      // 槽 14
// 敌坦击毁 = 槽 10；玩家坦击毁 = 槽 7；两者是两支不同序列（原版 sfx 库把两条一起播
// 会互相抢同一噪声通道，只剩一条，这是之前“敌我爆炸一个声”的根因）
function sfxEnemyKill()    { playSound(SND.ENTITY_KILL); }
function sfxPlayerKill()   { playSound(SND.EXPLOSION); }
// 基地被毁：ROM 同一处先置 Snd_HQExplode(11) 再置 Snd_PlayerExplode(7)
function sfxHQKill()       { playSound(SND.EAGLE_HIT); playSound(SND.EXPLOSION); }
function sfxPowerUpAppear() { playSound(SND.POWERUP_APPEAR); }
function sfxPowerUpCollect() { playSound(SND.POWERUP_COLLECT); }  // 槽 6
function sfxLifeUp(player) { playSound(player === 0 ? SND.LIFE_UP_P1 : SND.LIFE_UP_P2); }
function sfxStageClear()   { stopBGM(); sfxStopEngine(); playSound(SND.STAGE_CLEAR1); playSound(SND.STAGE_CLEAR2); playSound(SND.STAGE_CLEAR3); }
function sfxGameOver()     { stopBGM(); sfxStopEngine(); }
function sfxVictory()      { stopBGM(); sfxStopEngine(); playSound(SND.VICTORY1); playSound(SND.VICTORY2); playSound(SND.VICTORY3); }
function sfxTallyTick()    { playSound(SND.TALLY_TICK); playSound(SND.TALLY_TICK2); }
function sfxTallyDone()    { playSound(SND.TALLY_DONE); }
function sfxPause()        { playSound(SND.PAUSE); }

// 玩家移动循环音：槽 17 sound_Move（原版 Play_Snd_Move 按 Detect_Motion 开关）
function sfxStartEngine()  { playSound(SND.MOVE); }
function sfxStopEngine()   { stopSound(SND.MOVE); }
// 关卡开场：ROM Start_Level 里 STA Snd_Engine（槽 18）。
// 该序列末尾用 $F9 回跳（理论无限），网页版只放一次启动段，1.4s 后收掉，
// 避免整关持续底噪（原版靠关卡结束的 Stop sounds 才清）。
function sfxEngineStart() {
  playSound(SND.ENGINE_START);
  setTimeout(() => { try { stopSound(SND.ENGINE_START); } catch (e) {} }, 1400);
}

// ─── Toggle sound ───────────────────────────────────────────────
function toggleSound() {
  soundEnabled = !soundEnabled;
  if (!soundEnabled) stopAllSounds();
  return soundEnabled;
}
