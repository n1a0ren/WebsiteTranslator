import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync('src/content/main.js', 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 等到條件成立（測試用；避免依賴脆弱的固定延遲）
async function until(fn, ms = 500) {
  const t = Date.now();
  while (!fn() && Date.now() - t < ms) await wait(2);
  return fn();
}

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}

const el = (text) => ({ textContent: text, isConnected: true });

function boot({ autoTranslate = true } = {}) {
  const env = { calls: [], h1: null, onMessage: null, onChanged: null, render: null };

  const document = {
    get readyState() { return 'complete'; },
    querySelector(sel) { return sel === 'h1' ? env.h1 : null; }
  };

  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        env.calls.push(msg);
        setTimeout(() => {
          cb({ ok: true, items: [{ id: '1', text: '【譯】' + msg.items[0].text }] });
        }, 0);
      },
      onMessage: { addListener(fn) { env.onMessage = fn; } }
    },
    storage: {
      sync: { get(defaults, cb) { cb({ autoTranslate }); } },
      onChanged: { addListener(fn) { env.onChanged = fn; } }
    }
  };

  const sandbox = {
    document, chrome, console,
    setTimeout: (fn, ms) => setTimeout(fn, Math.max(1, Math.round(ms / 100))),
    setInterval: (fn, ms) => setInterval(fn, Math.max(1, Math.round(ms / 100))),
    location: { href: 'https://example.com/' }
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { env, sandbox };
}

const ask = (env, msg) =>
  new Promise((resolve) => {
    const ret = env.onMessage(msg, {}, resolve);
    if (ret !== true && msg.type === 'WT_TRANSLATE_PAGE') console.log('  (warning: listener 沒回傳 true)');
  });

// 1. 自動翻譯：開著 + 頁面有 h1
{
  const { env } = boot({ autoTranslate: true });
  env.h1 = el('Example Domain');
  await wait(60);
  check('自動翻譯生效', env.h1.textContent === '【譯】Example Domain', env.h1.textContent);
  check('自動翻譯只呼叫一次 API', env.calls.length === 1, 'calls=' + env.calls.length);
}

// 2. 框架在稍後把 h1 換成新節點（原文）→ 應該補翻一次
{
  const { env } = boot({ autoTranslate: true });
  env.h1 = el('Example Domain');
  const ok1 = await until(() => env.h1.textContent.startsWith('【譯】'));
  check('先翻好', ok1, env.h1.textContent);
  env.h1 = el('Example Domain');      // 模擬 React/Vue 重建節點（在 1.5 秒檢查之前）
  await wait(120);
  check('重建後自動補翻', env.h1.textContent === '【譯】Example Domain', env.h1.textContent);
}

// 3. 已經翻好的頁面：手動按鈕應回報「已翻譯」
{
  const { env } = boot({ autoTranslate: false });
  env.h1 = el('Hello');
  await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('重複點擊回報已翻譯', res.ok === true && res.count === 0 && /已經翻譯/.test(res.note), JSON.stringify(res));
}

// 4. 使用者遇到的 bug：記錄還在，但畫面上是新的英文節點
{
  const { env } = boot({ autoTranslate: false });
  env.h1 = el('Hello');
  await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  env.h1 = el('Hello');               // 頁面把節點換掉，翻譯被抹除
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('節點被換掉後手動翻譯不再誤判', res.ok === true && res.count === 1, JSON.stringify(res));
  check('內容真的翻成中文', env.h1.textContent === '【譯】Hello', env.h1.textContent);
}

// 5. 還原
{
  const { env } = boot({ autoTranslate: false });
  env.h1 = el('Hello');
  await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  const res = await ask(env, { type: 'WT_RESTORE_PAGE' });
  check('還原成功', res.ok === true && env.h1.textContent === 'Hello', env.h1.textContent + ' ' + JSON.stringify(res));
}

// 6. 沒有 h1 的頁面不應炸掉
{
  const { env } = boot({ autoTranslate: true });
  env.h1 = null;
  await wait(40);
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('沒有 h1 時回報錯誤而非拋出', res.ok === false && /找不到 h1/.test(res.error), JSON.stringify(res));
}

// 7. 單頁應用程式換網址（不會重新載入頁面）也要能自動翻
{
  const { env, sandbox } = boot({ autoTranslate: true });
  env.h1 = el('Home');
  await until(() => env.h1.textContent.startsWith('【譯】'));
  sandbox.location.href = 'https://example.com/other';   // 模擬 SPA 換頁
  env.h1 = el('Other page');
  const ok = await until(() => env.h1.textContent === '【譯】Other page', 800);
  check('SPA 換網址後自動翻譯', ok, env.h1.textContent);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
