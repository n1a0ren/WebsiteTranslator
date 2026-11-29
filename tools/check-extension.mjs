// 擴充功能的「載入前」健檢：manifest 能不能解析、指到的檔案在不在、JS 有沒有語法錯。
// 為什麼需要這支：manifest.json 只要少一個引號，Edge 就會整包拒絕載入，
// 但我們的單元測試根本不會碰到它——2026-11-29 就真的發生過一次（PowerShell 把
// 檔案編碼弄壞，description 的結尾引號被吃掉）。
//
// 用法：node tools/check-extension.mjs
import fs from 'node:fs';
import vm from 'node:vm';

let bad = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log('PASS', name);
  else { bad++; console.log('FAIL', name, extra); }
};

const raw = fs.readFileSync('manifest.json');
const text = raw.toString('utf8');

ok('manifest 沒有 BOM', !(raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF));
ok('manifest 是合法 UTF-8（沒有替換字元）', !text.includes('\uFFFD'));

let m = null;
try {
  m = JSON.parse(text);
  ok('manifest 是合法 JSON', true);
} catch (e) {
  ok('manifest 是合法 JSON', false, e.message);
}

if (m) {
  ok('有 name', typeof m.name === 'string' && m.name.length > 0);
  ok('version 形如 1.2.3 或 1.2', /^\d+(\.\d+){1,3}$/.test(m.version || ''), String(m.version));
  ok('manifest_version 是 3', m.manifest_version === 3);
  ok('description 沒有被截斷', typeof m.description === 'string' && m.description.length > 0);

  const refs = [];
  if (m.background?.service_worker) refs.push(m.background.service_worker);
  if (m.action?.default_popup) refs.push(m.action.default_popup);
  for (const cs of m.content_scripts || []) {
    for (const f of cs.js || []) refs.push(f);
    for (const f of cs.css || []) refs.push(f);
  }
  // 圖示是最容易被改壞的地方（改名、忘了 commit），一起檢查
  for (const f of Object.values(m.icons || {})) refs.push(f);
  for (const f of Object.values(m.action?.default_icon || {})) refs.push(f);

  for (const r of Array.from(new Set(refs))) {
    ok('檔案存在 ' + r, fs.existsSync(r));
  }

  // 圖示必須是 PNG：Edge 不吃 SVG，也不吃改過副檔名的東西
  for (const r of Object.keys(m.icons || {})) {
    const f = m.icons[r];
    const head = fs.existsSync(f) ? fs.readFileSync(f).subarray(0, 4) : null;
    const isPng = head && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47;
    ok(`圖示 ${f} 是 PNG`, !!isPng);
  }

  // 快捷鍵：一定要有描述，不然 edge://extensions/shortcuts 會顯示空白
  for (const [name, cmd] of Object.entries(m.commands || {})) {
    ok(`快捷鍵 ${name} 有 description`, typeof cmd.description === 'string' && cmd.description.length > 0);
  }

  // 所有會被瀏覽器執行的 JS 都先編譯一次，語法錯在這裡就會現形（不用開瀏覽器）
  for (const r of Array.from(new Set(refs.filter((f) => f.endsWith('.js'))))) {
    try {
      new vm.Script(fs.readFileSync(r, 'utf8'), { filename: r });
      ok('語法正確 ' + r, true);
    } catch (e) {
      ok('語法正確 ' + r, false, e.message);
    }
  }
}

console.log(bad ? `\n${bad} 個問題` : '\n擴充功能可以載入');
process.exit(bad ? 1 : 0);
