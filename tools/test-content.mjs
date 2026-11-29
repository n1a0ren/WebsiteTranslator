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

function boot({ autoTranslate = false, targetLang = '繁體中文', body } = {}) {
  const env = { calls: [], onMessage: null, onChanged: null, failCalls: new Set(), slowCalls: new Set() };
  const doc = makeDocument(body);

  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        env.calls.push(msg);
        const delay = env.slowCalls.has(env.calls.length) ? 60 : 0;
        setTimeout(() => {
          if (env.failCalls.has(env.calls.length)) {
            chrome.runtime.lastError = { message: '模擬失敗' };
            cb(undefined);
            chrome.runtime.lastError = undefined;
            return;
          }
          cb({
            ok: true,
            items: msg.items.map((it) => ({ id: it.id, text: '【譯】' + it.text }))
          });
        }, delay);
      },
      onMessage: { addListener(fn) { env.onMessage = fn; } }
    },
    storage: {
      sync: {
        get(defaults, cb) { cb({ ...defaults, autoTranslate }); }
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
    setTimeout: (fn, ms) => setTimeout(fn, Math.max(1, Math.round(ms / 100))),
    setInterval: (fn, ms) => setInterval(fn, Math.max(1, Math.round(ms / 100))),
    location: { href: 'https://example.com/' },
    WT: { ui: { progress: noop, done: noop, error: noop, hide: noop } }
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
  check('再按一次回報已翻譯', res2.count === 0 && /已經翻譯/.test(res2.note), JSON.stringify(res2));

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
  await until(() => env.calls.length >= 2, 500);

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
