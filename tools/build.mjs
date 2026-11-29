// tools/build.mjs — 把「瀏覽器真的需要的檔案」挑出來，打成可以直接解壓載入的 zip。
//
// 為什麼要挑：專案裡有 docs、tools、.git，這些都不該進安裝包
// （尤其是 tools/make-icons.py 需要 Pillow，一般使用者沒有）。
//
// 用法：node tools/build.mjs
// 產出：
//   dist/AI-WebTranslator-v<版本>/      ← 解壓後「載入未封裝」指這個資料夾
//   dist/AI-WebTranslator-v<版本>.zip   ← 給別人抓的檔案
//
// zip 是自己寫的（Node 內建只有 zlib，沒有 zip 容器），所以不用裝任何套件。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const p = (...parts) => path.join(ROOT, ...parts);

const manifest = JSON.parse(fs.readFileSync(p('manifest.json'), 'utf8'));
const version = manifest.version;
const pkgName = `AI-WebTranslator-v${version}`;
const DIST = p('dist');
const OUT_DIR = path.join(DIST, pkgName);
const ZIP = path.join(DIST, `${pkgName}.zip`);

// ── 1. 決定要打包哪些檔案 ──────────────────────────────────────────────
const INCLUDE_FILES = ['manifest.json', 'README.md'];
const INCLUDE_DIRS = ['src', 'icons'];

const files = [];
for (const f of INCLUDE_FILES) {
  if (!fs.existsSync(p(f))) throw new Error(`缺少必要檔案：${f}`);
  files.push(f);
}
for (const dir of INCLUDE_DIRS) {
  const walk = (rel) => {
    for (const entry of fs.readdirSync(p(rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else files.push(child);
    }
  };
  walk(dir);
}
files.sort();

// ── 2. 清掉舊的 dist，複製過去 ─────────────────────────────────────────
fs.rmSync(DIST, { recursive: true, force: true });
for (const rel of files) {
  const dest = path.join(OUT_DIR, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(p(rel), dest);
}

// ── 3. 最小 ZIP 寫入器（deflate + central directory）────────────────────
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// DOS 時間：固定 1980-01-01 00:00（時間戳對安裝包沒意義，固定值讓 zip 可重現）
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1; // 月=1、日=1、年=1980

const chunks = [];
const central = [];
let offset = 0;

for (const rel of files) {
  const data = fs.readFileSync(p(rel));
  const name = `${pkgName}/${rel}`;
  const nameBuf = Buffer.from(name, 'utf8');
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  // 小檔壓縮後反而變大時，用 store（method 0）
  const useStore = deflated.length >= data.length;
  const body = useStore ? data : deflated;
  const method = useStore ? 0 : 8;
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // 簽章
  local.writeUInt16LE(20, 4); // 需要版本
  local.writeUInt16LE(0x0800, 6); // flag：檔名是 UTF-8
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18); // 壓縮後大小
  local.writeUInt32LE(data.length, 22); // 原始大小
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28); // extra 長度

  chunks.push(local, nameBuf, body);

  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(20, 4); // 建立者版本
  cen.writeUInt16LE(20, 6); // 需要版本
  cen.writeUInt16LE(0x0800, 8);
  cen.writeUInt16LE(method, 10);
  cen.writeUInt16LE(DOS_TIME, 12);
  cen.writeUInt16LE(DOS_DATE, 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(body.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28);
  cen.writeUInt16LE(0, 30); // extra
  cen.writeUInt16LE(0, 32); // comment
  cen.writeUInt16LE(0, 34); // 磁碟編號
  cen.writeUInt16LE(0, 36); // 內部屬性
  cen.writeUInt32LE(0, 38); // 外部屬性
  cen.writeUInt32LE(offset, 42); // 資料起點
  central.push(cen, nameBuf);

  offset += local.length + nameBuf.length + body.length;
}

const centralBuf = Buffer.concat(central);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(centralBuf.length, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);

fs.writeFileSync(ZIP, Buffer.concat([...chunks, centralBuf, eocd]));

// ── 4. 回報 ─────────────────────────────────────────────────────────────
const total = files.reduce((sum, rel) => sum + fs.statSync(p(rel)).size, 0);
const zipSize = fs.statSync(ZIP).size;
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

console.log(`打包 ${manifest.name} v${version}`);
console.log(`  檔案 ${files.length} 個，原始 ${kb(total)} → zip ${kb(zipSize)}`);
for (const rel of files) console.log(`  · ${rel}  ${kb(fs.statSync(p(rel)).size)}`);
console.log('');
console.log(`資料夾：${path.relative(ROOT, OUT_DIR)}`);
console.log(`壓縮檔：${path.relative(ROOT, ZIP)}`);
