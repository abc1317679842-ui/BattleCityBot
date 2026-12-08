/* 重打便携包：沿用旧 zip 的条目清单与 runtime 原始压缩块，只换掉源文件。
   用法：node tools/pack.cjs <旧 zip> <平台根目录名> */
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

const OLD = process.argv[2];
const ROOT = process.argv[3];           // 例如 BattleCityBot-win
const SRC = 'D:\\BattleCityBot';
const LIVE = ['server/', 'game/', 'bot/', 'frontend/', 'tools/'];

/* ---- crc32 ---- */
const TBL = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = TBL[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---- 读旧 zip 中央目录 ---- */
const old = fs.readFileSync(OLD);
let eocd = -1;
for (let i = old.length - 22; i >= Math.max(0, old.length - 65557); i--) {
  if (old.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
}
if (eocd < 0) throw new Error('EOCD not found');
const nEntries = old.readUInt16LE(eocd + 10);
const cdSize = old.readUInt32LE(eocd + 12);
const cdOff = old.readUInt32LE(eocd + 16);

const entries = [];
let p = cdOff;
for (let i = 0; i < nEntries; i++) {
  if (old.readUInt32LE(p) !== 0x02014b50) throw new Error('bad CD sig at ' + p);
  const verMade = old.readUInt16LE(p + 4), verNeed = old.readUInt16LE(p + 6);
  const flags = old.readUInt16LE(p + 8), method = old.readUInt16LE(p + 10);
  const time = old.readUInt16LE(p + 12), date = old.readUInt16LE(p + 14);
  const crc = old.readUInt32LE(p + 16);
  const csize = old.readUInt32LE(p + 20), usize = old.readUInt32LE(p + 24);
  const nameLen = old.readUInt16LE(p + 28), extraLen = old.readUInt16LE(p + 30);
  const cmtLen = old.readUInt16LE(p + 32);
  const extAttr = old.readUInt32LE(p + 38);
  const lhOff = old.readUInt32LE(p + 42);
  const name = old.toString('utf8', p + 46, p + 46 + nameLen);
  entries.push({ verMade, verNeed, flags, method, time, date, crc, csize, usize, name, extAttr, lhOff });
  p += 46 + nameLen + extraLen + cmtLen;
}

/* ---- 组装新 zip ---- */
const out = [];
const cd = [];
let offset = 0;
function put(buf) { out.push(buf); offset += buf.length; }
function dosNow() {
  const d = new Date();
  const t = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const dt = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return [t, dt];
}

function addEntry(name, data, method, crc, csize, usize, time, date) {
  const nb = Buffer.from(name, 'utf8');
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0, 6);
  lh.writeUInt16LE(method, 8);
  lh.writeUInt16LE(time, 10);
  lh.writeUInt16LE(date, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(csize, 18);
  lh.writeUInt32LE(usize, 22);
  lh.writeUInt16LE(nb.length, 26);
  lh.writeUInt16LE(0, 28);
  const headOff = offset;
  put(lh); put(nb); put(data);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0, 8); ch.writeUInt16LE(method, 10);
  ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
  ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(csize, 20); ch.writeUInt32LE(usize, 24);
  ch.writeUInt16LE(nb.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
  ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
  ch.writeUInt32LE(0, 38);
  ch.writeUInt32LE(headOff, 42);
  cd.push(Buffer.concat([ch, nb]));
}

const stats = { kept: 0, replaced: 0, added: 0, bytesIn: 0 };
const seen = new Set();

for (const e of entries) {
  seen.add(e.name);
  const rel = e.name.startsWith(ROOT + '/') ? e.name.slice(ROOT.length + 1) : '';
  const isLive = rel && LIVE.some(pre => rel.startsWith(pre));
  if (!isLive) {
    // 原样复制（runtime 二进制不动，直接搬已压缩的数据块）
    const lhNameLen = old.readUInt16LE(e.lhOff + 26);
    const lhExtraLen = old.readUInt16LE(e.lhOff + 28);
    const dataStart = e.lhOff + 30 + lhNameLen + lhExtraLen;
    const data = old.slice(dataStart, dataStart + e.csize);
    addEntry(e.name, data, e.method, e.crc, e.csize, e.usize, e.time, e.date);
    stats.kept++;
    stats.bytesIn += e.csize;
    continue;
  }
  const disk = path.join(SRC, rel.replace(/\//g, '\\'));
  if (!fs.existsSync(disk)) { console.log('MISSING ' + rel); continue; }
  const raw = fs.readFileSync(disk);
  const comp = zlib.deflateRawSync(raw, { level: 9 });
  const [t, d] = dosNow();
  addEntry(e.name, comp, 8, crc32(raw), comp.length, raw.length, t, d);
  stats.replaced++;
}

/* 新增条目：tools/guards.mjs（旧包里没有） */
{
  const name = ROOT + '/tools/guards.mjs';
  if (!seen.has(name)) {
    const disk = path.join(SRC, 'tools\\guards.mjs');
    if (fs.existsSync(disk)) {
      const raw = fs.readFileSync(disk);
      const comp = zlib.deflateRawSync(raw, { level: 9 });
      const [t, d] = dosNow();
      addEntry(name, comp, 8, crc32(raw), comp.length, raw.length, t, d);
      stats.added++;
    }
  }
}

const cdBuf = Buffer.concat(cd);
const cdOffset = offset;
put(cdBuf);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
end.writeUInt16LE(cd.length, 8); end.writeUInt16LE(cd.length, 10);
end.writeUInt32LE(cdBuf.length, 12);
end.writeUInt32LE(cdOffset, 16);
end.writeUInt16LE(0, 20);
put(end);

const target = OLD.replace(/\.zip$/, '.new.zip');
fs.writeFileSync(target, Buffer.concat(out));
console.log(JSON.stringify({ file: path.basename(target), size: fs.statSync(target).size, stats }));
