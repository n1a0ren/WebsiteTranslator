import fs from 'node:fs';
import vm from 'node:vm';
import { T, E, makeDocument, computedStyle } from './fake-dom.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 500) {
  const t = Date.now();
  while (!fn() && Date.now() - t < ms) await wait(2);
  return fn();
}

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ? `→ ${extra}` : ''); }
}

const noop = () => {};

function boot({ autoTranslate = false, targetLang = '繁體中文', body, overrides = {} } = {}) {
  const env = {
    calls: [], onMessage: null, onChanged: null,
    failCalls: new Set(), slowCalls: new Set(),
    failMessage: '模擬失敗', aborts: 0,
    notes: [], dones: [], syncWrites: [], handlers: null, uiLang: null, auto: null,
    observing: false, observerCb: null,
    // 測試用：模擬頁面「又長出新內容」→ 觸發 MutationObserver 的回呼
    mutate() { if (env.observing && env.observerCb) env.observerCb([]); }
  };
  const doc = makeDocument(body);

  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        // 停止／還原時 content 會叫背景砍請求；這不是翻譯請求，不記在 calls 裡
        if (msg.type === 'WT_ABORT') {
          env.aborts++;
          setTimeout(() => cb({ ok: true, aborted: 0 }), 0);
          return;
        }

        env.calls.push(msg);
        const n = env.calls.length;
        const delay = env.slowCalls.has(n) ? 60 : 0;
        setTimeout(() => {
          if (env.failCalls.has(n)) {
            chrome.runtime.lastError = { message: env.failMessage };
            cb(undefined);
            chrome.runtime.lastError = undefined;
            return;
          }
          cb({
            ok: true,
            items: msg.items.map((it) => ({ id: it.id, text: '【譯】' + it.text })),
            cached: env.allCached ? msg.items.length : 0
          });
        }, delay);
      },
      onMessage: { addListener(fn) { env.onMessage = fn; } }
    },
    storage: {
      sync: {
        // 模擬 main.js 傳進來的預設值 + 使用者存過的設定
        get(defaults, cb) { cb({ ...defaults, autoTranslate, targetLang, ...overrides }); },
        set(obj, cb) { env.syncWrites.push(obj); if (cb) cb(); }
      },
      onChanged: { addListener(fn) { env.onChanged = fn; } }
    }
  };

  const sandbox = {
    document: doc,
    chrome,
    console,
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: computedStyle,
    // 只要「有在監聽、有回呼」就夠了：真正的變動由 env.mutate() 手動觸發
    MutationObserver: class {
      constructor(cb) { env.observerCb = cb; }
      observe() { env.observing = true; }
      disconnect() { env.observing = false; env.observerCb = null; }
    },
    setTimeout: (fn, ms) => setTimeout(fn, Math.max(1, Math.round(ms / 100))),
    setInterval: (fn, ms) => setInterval(fn, Math.max(1, Math.round(ms / 100))),
    location: { href: 'https://example.com/' },
    // 假的面板：記錄它被叫了什麼，UI 本身不在這裡測（那要真的瀏覽器才看得出好不好看）
    WT: {
      // 介面文字：真的字典在 ui.js，這裡回 key 就好，測試只驗「有沒有叫對」
      t: (key) => key,
      ui: {
        progress: noop, done: (t) => env.dones.push(t), error: noop, hide: noop,
        note: (t) => env.notes.push(t), hint: (t) => env.notes.push(t),
        setLanguage: (l) => { env.uiLang = l; },
        setAuto: (on) => { env.auto = on; },
        init: (h) => { env.handlers = h; }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  sandbox.__targetLang = targetLang;

  vm.runInContext(fs.readFileSync('src/content/extract.js', 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync('src/content/main.js', 'utf8'), sandbox);
  return { env, sandbox, body };
}

const ask = (env, msg) =>
  new Promise((resolve) => env.onMessage(msg, {}, resolve));

const page = (...children) => E('body', children);

// 1. 抽取：該翻的留下，不該翻的（程式碼、隱藏、純數字、已經是同語言）全部略過
{
  const body = page(
    E('div', [E('p', [T('Hello world')])]),
    E('script', [T('var a = 1;')]),
    E('pre', [T('npm install foo')]),
    E('div', [T('Hidden text')], { display: 'none' }),
    E('span', [T('   ')]),
    E('span', [T('12345')]),
    E('div', [T('Secret')], { 'aria-hidden': 'true' }),
    E('p', [T('這是中文')])
  );
  const { sandbox } = boot({ body });
  const items = sandbox.WT.collect(body, { targetLang: '繁體中文' });
  check('只留下該翻的文字', items.length === 1 && items[0].text === 'Hello world',
    JSON.stringify(items.map((i) => i.text)));
}

// 2. 前後空白要保留（不然相鄰節點會黏在一起）
{
  const body = page(E('p', [T('  Hello  ')]));
  const { sandbox } = boot({ body });
  const [item] = sandbox.WT.collect(body, { targetLang: 'en' });
  check('保留前後空白', item.lead === '  ' && item.trail === '  ' && item.text === 'Hello',
    JSON.stringify([item.lead, item.trail]));
}

// 3. 短句要附上下文
{
  const body = page(E('p', [T('Go'), T(' to the site')]));
  const { sandbox } = boot({ body });
  const items = sandbox.WT.collect(body, { targetLang: 'en' });
  const go = items.find((i) => i.text === 'Go');
  check('短句附上段落上下文', !!go && go.ctx === 'Go to the site', go && go.ctx);
}

// 4. 分批：20 項一批、1800 字一批
{
  const { sandbox } = boot({ body: page() });
  const many = Array.from({ length: 25 }, (_, i) => ({ text: 'x'.repeat(10), i }));
  const b1 = sandbox.WT.buildBatches(many);
  check('每批最多 20 項', b1.length === 2 && b1[0].length === 20 && b1[1].length === 5,
    b1.map((b) => b.length).join('/'));

  const long = Array.from({ length: 40 }, () => ({ text: 'y'.repeat(100) }));
  const b2 = sandbox.WT.buildBatches(long);
  check('每批最多 1800 字', b2.every((b) => b.reduce((n, it) => n + it.text.length, 0) <= 1800),
    b2.map((b) => b.length).join('/'));
}

// 5. 整頁翻譯：兩段文字都翻好，且空格沒黏在一起
{
  const body = page(E('div', [E('p', [T('Hello'), T(' world')]), E('p', [T('Second line')])]));
  const { env } = boot({ body });
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('整頁翻譯成功', res.ok === true && res.count === 3, JSON.stringify(res));
  check('譯文填回畫面', body.textContent === '【譯】Hello 【譯】world【譯】Second line', body.textContent);
  check('兩批以內只呼叫一次 API', env.calls.length === 1, 'calls=' + env.calls.length);

  const res2 = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('再按一次回報已翻譯', res2.count === 0 && res2.note === 'already', JSON.stringify(res2));

  const res3 = await ask(env, { type: 'WT_RESTORE_PAGE' });
  check('還原回原文', res3.count === 3 && body.textContent === 'Hello worldSecond line', body.textContent);
}

// 6. 一批失敗不影響其他批
{
  const body = page(E('div', Array.from({ length: 25 }, (_, i) => E('p', [T('Line number ' + i)]))));
  const { env } = boot({ body });
  env.failCalls = new Set([1]);
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('失敗的批不中斷流程', res.ok === true && res.failed === 20 && res.count === 5, JSON.stringify(res));

  env.failCalls = new Set();
  const res2 = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('補跑只翻沒翻到的', res2.count === 20, JSON.stringify(res2));
}

// 7. 翻譯到一半按「還原」：後面的批次要立刻停手，不能翻回來
{
  const body = page(E('div', Array.from({ length: 25 }, (_, i) => E('p', [T('Line number ' + i)]))));
  const { env } = boot({ body });
  env.slowCalls = new Set([2]);          // 第二批要等 60ms 才回來，製造「翻譯中」的窗口
  const p = ask(env, { type: 'WT_TRANSLATE_PAGE' });
  // 併發之後兩批會「同時」出發，要等第一批真的填回畫面再按還原，否則還原到的是空的
  await until(() => env.calls.length >= 2 && body.textContent.includes('【譯】Line number 0'), 500);

  const restored = await ask(env, { type: 'WT_RESTORE_PAGE' });
  const res = await p;
  await wait(120);

  check('還原當下把已翻好的段落還原', restored.count === 20, JSON.stringify(restored));
  check('還原會中止後續批次', env.calls.length === 2, 'calls=' + env.calls.length);
  check('取消後畫面沒有殘留譯文', !body.textContent.includes('【譯】'), body.textContent.slice(0, 60));
  check('翻譯回報已停止', res.ok === true && res.cancelled === true, JSON.stringify(res));

  env.slowCalls = new Set();
  const again = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('取消後可以重新翻譯', again.ok === true && again.count === 25, JSON.stringify(again));
}

// 8. 沒東西可翻的頁面
{
  const body = page(E('div', []));
  const { env } = boot({ body });
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('沒有文字時回報而非報錯', res.ok === true && res.count === 0, JSON.stringify(res));
}

// 8. 開著自動翻譯：載入就翻，不用開 popup
{
  const body = page(E('p', [T('This page has enough text to be translated automatically on load.')]));
  const { env } = boot({ body, autoTranslate: true });
  const ok = await until(() => body.textContent.startsWith('【譯】'), 800);
  check('自動翻譯生效', ok, body.textContent);
  check('自動翻譯只跑一次', env.calls.length === 1, 'calls=' + env.calls.length);
}

// 9. SPA 換網址（頁面不會重新載入）
{
  const body = page(E('p', [T('Home page with a reasonably long sentence for the test.')]));
  const { env, sandbox } = boot({ body, autoTranslate: true });
  await until(() => body.textContent.startsWith('【譯】'), 800);

  sandbox.location.href = 'https://example.com/other';
  body.children = [E('p', [T('Other page with a reasonably long sentence for the test.')])];
  body.children[0].parentElement = body;

  const ok = await until(() => body.textContent.startsWith('【譯】Other page'), 800);
  check('SPA 換網址後自動翻譯', ok, body.textContent);
}

// 10. 併發：45 段 = 3 批，三批要同時在飛，不是排隊等
{
  const body = page(E('div', Array.from({ length: 45 }, (_, i) => E('p', [T('Line number ' + i)]))));
  const { env } = boot({ body });
  env.slowCalls = new Set([1, 2, 3]);    // 三批都慢 60ms
  const p = ask(env, { type: 'WT_TRANSLATE_PAGE' });

  await wait(5);
  check('同時最多 3 批在飛', env.calls.length === 3, 'calls=' + env.calls.length);

  const res = await p;
  check('併發跑完 45 段', res.ok === true && res.count === 45, JSON.stringify(res));
}

// 11. 限流（429）會自己重試
{
  const body = page(E('p', [T('Hello world, this is one line.')]));
  const { env } = boot({ body });
  env.failCalls = new Set([1]);
  env.failMessage = 'HTTP 429：rate limited';

  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('429 重試後成功', res.ok === true && res.count === 1 && env.calls.length === 2,
    JSON.stringify(res) + ' calls=' + env.calls.length);
}

// 12. 金鑰錯（401）不要重試，重試一萬次也不會好
{
  const body = page(E('p', [T('Hello world, this is one line.')]));
  const { env } = boot({ body });
  env.failCalls = new Set([1]);
  env.failMessage = 'HTTP 401：bad key';

  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('401 不重試、直接回報', res.ok === false && env.calls.length === 1,
    JSON.stringify(res) + ' calls=' + env.calls.length);
}

// 13. 按「停止」：已翻好的留著，剩下的不再送
{
  const body = page(E('div', Array.from({ length: 25 }, (_, i) => E('p', [T('Line number ' + i)]))));
  const { env } = boot({ body });
  env.slowCalls = new Set([2]);          // 第二批卡住 60ms
  const p = ask(env, { type: 'WT_TRANSLATE_PAGE' });
  // 等第一批真的翻好再按停止，才驗得到「保留已翻好的」這件事
  await until(() => body.textContent.includes('【譯】Line number 0'), 500);

  const stopped = await ask(env, { type: 'WT_STOP_PAGE' });
  const res = await p;
  await wait(120);

  check('停止後保留已翻好的', stopped.wasRunning === true && res.cancelled === true
    && body.textContent.includes('【譯】Line number 0'), JSON.stringify({ stopped, res }));
  check('停止後不再送新批次', env.calls.length === 2, 'calls=' + env.calls.length);
  check('停止時通知背景砍請求', env.aborts > 0, 'aborts=' + env.aborts);

  const restored = await ask(env, { type: 'WT_RESTORE_PAGE' });
  check('停止後按還原仍可回復', restored.count === 20, JSON.stringify(restored));
}

// 14. 沒在翻譯時按停止：不要報錯
{
  const body = page(E('p', [T('Nothing running here.')]));
  const { env } = boot({ body });
  const stopped = await ask(env, { type: 'WT_STOP_PAGE' });
  check('閒置時按停止安全', stopped.ok === true && stopped.wasRunning === false, JSON.stringify(stopped));
}

// 15. 快取命中：background 說有幾段是快取的，content 要把它算進結果回報
{
  const body = page(E('p', [T('Cached line one')]), E('p', [T('Cached line two')]));
  const { env } = boot({ body });
  env.allCached = true;
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('回報快取段數', res.ok === true && res.cached === 2 && res.count === 2, JSON.stringify(res));
}

// 16. 進階設定：併發設成 1 時，一次只能有一批在飛
{
  const body = page(E('div', Array.from({ length: 45 }, (_, i) => E('p', [T('Concurrency line ' + i)]))));
  const { env } = boot({ body, overrides: { concurrency: 1 } });
  env.slowCalls = new Set([1, 2, 3]);
  const p = ask(env, { type: 'WT_TRANSLATE_PAGE' });

  await wait(5);
  check('併發設成 1 時一次只送一批', env.calls.length === 1, 'calls=' + env.calls.length);

  const res = await p;
  check('併發 1 仍翻完整頁', res.ok === true && res.count === 45, JSON.stringify(res));
}

// 17. 進階設定：每批段數設成 5，分批就要真的變小
{
  const body = page(E('div', Array.from({ length: 25 }, (_, i) => E('p', [T('Batch size line ' + i)]))));
  const { env } = boot({ body, overrides: { batchItems: 5 } });

  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('每批 5 段時分成 5 批',
    env.calls.length === 5 && env.calls[0].items.length === 5 && res.count === 25,
    'calls=' + env.calls.length + ' first=' + (env.calls[0] || {}).items?.length);
}

// 18. 頁面面板：換語言會存回設定，且不會偷偷重翻（要錢）
{
  const body = page(E('p', [T('Hello world here.')]));
  const { env } = boot({ body });
  await ask(env, { type: 'WT_TRANSLATE_PAGE' });

  check('面板初始化時接到處理函式',
    !!env.handlers && typeof env.handlers.translate === 'function');
  check('啟動時把語言同步給面板', env.uiLang === '繁體中文', String(env.uiLang));

  env.handlers.onLanguage('日本語');
  check('面板換語言會存進設定',
    env.syncWrites.some((w) => w.targetLang === '日本語'), JSON.stringify(env.syncWrites));
  check('已翻譯時只提示、不自動重翻',
    env.notes.includes('langChanged') && env.calls.length === 1,
    JSON.stringify(env.notes) + ' calls=' + env.calls.length);

  env.handlers.restore();
  check('面板的還原可用', !body.textContent.includes('【譯】'), body.textContent);
}

// 19. 介面文字跟著目標語言：英文目標時面板也要收到 English；完成的訊息由 key 組出來
{
  const body = page(E('p', [T('Hello world here.')]));
  const { env } = boot({ body, targetLang: 'English' });
  env.allCached = true;
  const res = await ask(env, { type: 'WT_TRANSLATE_PAGE' });

  check('目標語言是英文時面板也切成英文', env.uiLang === 'English', String(env.uiLang));
  check('完成訊息是用字典 key 組的（含快取段）',
    env.dones.some((m) => m.includes('done') && m.includes('doneCached')),
    JSON.stringify(env.dones));
  check('英文目標也要回報快取', res.cached === 1 && res.count === 1, JSON.stringify(res));
}

// 20. 面板的自動翻譯開關：寫回 sync（跟 popup 同一個 key）、小球變色、打開時順便翻當前頁
{
  const body = page(E('p', [T('Hello world here.')]));
  const { env } = boot({ body });

  env.handlers.onAutoTranslate(true);
  check('開啟自動翻譯會寫回設定',
    env.syncWrites.some((w) => w.autoTranslate === true), JSON.stringify(env.syncWrites));
  check('開啟時小球會變綠（setAuto(true)）', env.auto === true, String(env.auto));

  await new Promise((r) => setTimeout(r, 300));
  check('開啟自動翻譯會順便翻當前頁', env.calls.length === 1, 'calls=' + env.calls.length);

  env.handlers.onAutoTranslate(false);
  check('關閉時小球變回紅（setAuto(false)）', env.auto === false, String(env.auto));
  check('關閉也要寫回設定',
    env.syncWrites.some((w) => w.autoTranslate === false), JSON.stringify(env.syncWrites));
}

// 21. 右鍵選單／快捷鍵送進來的訊息：切換自動翻譯要真的改設定、回報狀態
{
  const body = page(E('p', [T('Hello world here.')]));
  const { env } = boot({ body });

  const on = await ask(env, { type: 'WT_TOGGLE_AUTO' });
  check('快捷鍵可切換自動翻譯（開）', on.ok === true && on.on === true, JSON.stringify(on));
  check('切換後設定有寫回 sync',
    env.syncWrites.some((w) => w.autoTranslate === true), JSON.stringify(env.syncWrites));
  check('切換後小球變綠', env.auto === true, String(env.auto));

  const off = await ask(env, { type: 'WT_SET_AUTO', on: false });
  check('指定關閉也有效', off.ok === true && off.on === false, JSON.stringify(off));
  check('關閉後小球變回紅', env.auto === false, String(env.auto));
}

// 22. 動態內容（自動模式）：滑出來的新內容自己翻
{
  const body = page(E('p', [T('First paragraph')]));
  const { env } = boot({ autoTranslate: true, body });

  await until(() => env.calls.length >= 1, 500);
  check('自動模式會先翻現有內容', env.calls.length === 1, 'calls=' + env.calls.length);
  check('翻完就開始監聽動態內容', env.observing === true, String(env.observing));

  const p = E('p', [T('Second paragraph')]);
  p.parentElement = body;
  body.children.push(p);

  const before = env.calls.length;
  env.mutate();
  // 等「填回畫面」而不是等「送出請求」：送出不代表回應已經處理完
  await until(() => p.textContent.includes('【譯】'), 500);
  check('新長出來的內容會自動翻', env.calls.length === before + 1, 'calls=' + env.calls.length);
  check('新內容有填回畫面', p.textContent.includes('【譯】Second paragraph'), p.textContent);
}

// 23. 動態內容（手動模式）：只提示，不花錢；按翻譯才補
{
  const body = page(E('p', [T('First paragraph')]));
  const { env } = boot({ autoTranslate: false, body });

  const r = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('手動模式先翻現有內容', r.ok && r.count === 1, JSON.stringify(r));
  check('手動模式翻完也會監聽', env.observing === true, String(env.observing));

  const p = E('p', [T('Later loaded text')]);
  p.parentElement = body;
  body.children.push(p);

  const before = env.calls.length;
  env.mutate();
  await wait(60);
  check('手動模式偵測到新內容也不花錢', env.calls.length === before, 'calls=' + env.calls.length);
  check('手動模式會提示有新內容', env.notes.includes('newContent'), JSON.stringify(env.notes));

  const r2 = await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('按翻譯只補新的段落', r2.ok && r2.count === 1 && env.calls.length === before + 1,
    `count=${r2.count} calls=${env.calls.length}`);
  check('新段落翻好了', p.textContent.includes('【譯】'), p.textContent);
}

// 24. 還原之後不再監聽：否則還原本身也會被當成「新內容」
{
  const body = page(E('p', [T('First paragraph')]));
  const { env } = boot({ autoTranslate: false, body });

  await ask(env, { type: 'WT_TRANSLATE_PAGE' });
  check('翻譯後在監聽', env.observing === true, String(env.observing));

  await ask(env, { type: 'WT_RESTORE_PAGE' });
  check('還原後停止監聽', env.observing === false, String(env.observing));

  const p = E('p', [T('After restore')]);
  p.parentElement = body;
  body.children.push(p);
  const before = env.calls.length;
  env.mutate();
  await wait(40);
  check('還原後不會自己翻回來', env.calls.length === before, 'calls=' + env.calls.length);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
