// background（service worker）的測試：這裡驗的是「快取有沒有真的省到 API 呼叫」。
// 做法：在 Node 的 vm 裡跑真正的 service-worker.js，只把 chrome、fetch 換成假的。
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0;
let fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ? `→ ${extra}` : ''); }
}

// 假的 chrome.storage：MV3 的 API 回傳 Promise，所以這裡也回傳 Promise
function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get(keys) {
      const out = {};
      if (keys === null || keys === undefined) {
        for (const [k, v] of map) out[k] = v;
      } else if (typeof keys === 'string') {
        if (map.has(keys)) out[keys] = map.get(keys);
      } else if (Array.isArray(keys)) {
        for (const k of keys) if (map.has(k)) out[k] = map.get(k);
      } else {
        for (const [k, d] of Object.entries(keys)) out[k] = map.has(k) ? map.get(k) : d;
      }
      return Promise.resolve(out);
    },
    set(obj) { for (const [k, v] of Object.entries(obj)) map.set(k, v); return Promise.resolve(); },
    remove(keys) { for (const k of [].concat(keys)) map.delete(k); return Promise.resolve(); },
    clear() { map.clear(); return Promise.resolve(); },
    // 真實 API 是算「這個 key 底下的字串佔多少 bytes」，這裡用 JSON 長度近似
    getBytesInUse(keys) {
      let n = 0;
      for (const [k, v] of map) {
        if (keys !== null && keys !== undefined && ![].concat(keys).includes(k)) continue;
        n += k.length + JSON.stringify(v).length;
      }
      return Promise.resolve(n);
    },
    _map: map
  };
}

const MARKER = '待翻譯內容：\n';

function boot({ model = 'deepseek-chat', targetLang = '繁體中文', failTexts = new Set(), hangTexts = new Set() } = {}) {
  const env = {
    fetches: 0, onMessage: null, failTexts, hangTexts, rewrite: {},
    menus: [], sent: [], activeTabs: [{ id: 7 }]
  };
  env.local = makeStorage({ apiKey: 'sk-test' });
  env.sync = makeStorage({ baseURL: 'https://api.test/v1', model, targetLang });

  const chrome = {
    runtime: {
      onMessage: { addListener(fn) { env.onMessage = fn; } },
      onInstalled: { addListener(fn) { env.onInstalled = fn; } },
      onStartup: { addListener(fn) { env.onStartup = fn; } }
    },
    storage: { sync: env.sync, local: env.local },
    // 右鍵選單與快捷鍵：這裡只驗「有沒有註冊」，真正的點擊要人工在瀏覽器裡試
    contextMenus: {
      removeAll(cb) { if (cb) cb(); },
      create(item) { env.menus.push(item); },
      onClicked: { addListener(fn) { env.onMenuClick = fn; } }
    },
    commands: { onCommand: { addListener(fn) { env.onCommand = fn; } } },
    tabs: {
      sendMessage(tabId, msg, cb) { env.sent.push({ tabId, msg }); if (cb) cb(); },
      query(_q, cb) { cb(env.activeTabs); }
    }
  };

  const sandbox = {
    chrome,
    console,
    crypto,
    TextEncoder,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async (url, opts) => {
      env.fetches++;
      const body = JSON.parse(opts.body);
      const user = body.messages[body.messages.length - 1].content;
      const items = JSON.parse(user.slice(user.indexOf(MARKER) + MARKER.length));

      // 模擬「一直不回來的請求」：只能靠 abort 結束，用來測停止功能
      if (items.some((it) => env.hangTexts.has(it.text))) {
        return new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        });
      }

      const out = items
        .filter((it) => !env.failTexts.has(it.text))
        .map((it) => ({ id: it.id, text: env.rewrite[it.text] || '【譯】' + it.text }));
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: out }) } }] })
      };
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('src/background/service-worker.js', 'utf8'), sandbox);
  return env;
}

const ask = (env, msg, sender = { tab: { id: 1 } }) =>
  new Promise((resolve) => env.onMessage(msg, sender, resolve));

const translate = (env, texts) =>
  ask(env, {
    type: 'WT_TRANSLATE',
    items: texts.map((text, i) => ({ id: String(i), text }))
  });

// 1. 第一次翻：真的打 API，並把結果寫進快取
{
  const env = boot();
  const res = await translate(env, ['Hello world', 'Second line']);
  check('第一次翻譯會呼叫 API', env.fetches === 1, 'fetches=' + env.fetches);
  check('第一次翻譯 cached = 0', res.ok && res.cached === 0, JSON.stringify(res));
  check('回傳譯文正確', res.items[0].text === '【譯】Hello world', JSON.stringify(res.items));
}

// 2. 同樣的內容再翻一次：一次 API 都不打
{
  const env = boot();
  await translate(env, ['Hello world', 'Second line']);
  const before = env.fetches;
  const res = await translate(env, ['Hello world', 'Second line']);

  check('第二次翻譯不再呼叫 API', env.fetches === before, `fetches ${before} → ${env.fetches}`);
  check('第二次全部來自快取', res.ok && res.cached === 2, JSON.stringify(res));
  check('快取回來的譯文一樣', res.items[1].text === '【譯】Second line', JSON.stringify(res.items));
}

// 3. 同一頁只改一段：只有那一段會打 API
{
  const env = boot();
  await translate(env, ['Hello world', 'Second line']);
  const before = env.fetches;
  const res = await translate(env, ['Hello world', 'Brand new sentence']);

  check('只送沒快取的那一段', env.fetches === before + 1, 'fetches=' + env.fetches);
  check('部分命中回報 1', res.ok && res.cached === 1, JSON.stringify(res));
}

// 4. 換目標語言 = 不同結果，不能共用快取
{
  const env = boot();
  await translate(env, ['Hello world']);
  env.sync._map.set('targetLang', '日本語');
  const before = env.fetches;
  const res = await translate(env, ['Hello world']);

  check('換語言要重新翻譯', env.fetches === before + 1, 'fetches=' + env.fetches);
  check('換語言 cached = 0', res.cached === 0, JSON.stringify(res));
}

// 5. 換模型也一樣
{
  const env = boot();
  await translate(env, ['Hello world']);
  env.sync._map.set('model', 'another-model');
  const before = env.fetches;
  await translate(env, ['Hello world']);
  check('換模型要重新翻譯', env.fetches === before + 1, 'fetches=' + env.fetches);
}

// 6. 模型漏項：沿用原文，而且不寫快取（下次還有機會翻對）
{
  const env = boot({ failTexts: new Set(['Broken line']) });
  const res = await translate(env, ['Broken line']);

  check('漏項沿用原文', res.ok && res.items[0].text === 'Broken line', JSON.stringify(res.items));
  check('漏項不寫快取', ![...env.local._map.keys()].some((k) => k.startsWith('wt:')),
    String([...env.local._map.keys()]));

  const before = env.fetches;
  await translate(env, ['Broken line']);
  check('漏項下次仍會重試', env.fetches === before + 1, 'fetches=' + env.fetches);
}

// 7. 快取 key 是雜湊，不會把原文塞進 storage 的 key
{
  const env = boot();
  await translate(env, ['Hello world']);
  const keys = [...env.local._map.keys()].filter((k) => k.startsWith('wt:'));
  check('快取 key 是 sha256', keys.length === 1 && /^wt:[0-9a-f]{64}$/.test(keys[0]), keys[0]);
}

// 8. 清除快取 + 統計
{
  const env = boot();
  await translate(env, ['A line', 'B line']);

  const stats = await ask(env, { type: 'WT_CACHE_STATS' });
  check('統計快取筆數', stats.ok && stats.count === 2, JSON.stringify(stats));

  const cleared = await ask(env, { type: 'WT_CACHE_CLEAR' });
  check('清除快取回報筆數', cleared.ok && cleared.removed === 2, JSON.stringify(cleared));

  const before = env.fetches;
  await translate(env, ['A line', 'B line']);
  check('清掉後會重新打 API', env.fetches === before + 1, 'fetches=' + env.fetches);
  check('清除不會誤刪 API Key', env.local._map.get('apiKey') === 'sk-test',
    String(env.local._map.get('apiKey')));
}

// 9. 沒有 API Key 時要明確報錯，不要靜靜失敗
{
  const env = boot();
  env.local._map.delete('apiKey');
  const res = await translate(env, ['Hello world']);
  check('沒金鑰要報錯', res.ok === false && /API Key/.test(res.error), JSON.stringify(res));
}

// 10. 停止：砍掉還在飛的請求，回報「已取消」，而且不寫快取
{
  const env = boot({ hangTexts: new Set(['Slow line']) });
  const p = translate(env, ['Slow line']);
  await new Promise((r) => setTimeout(r, 10));
  const aborted = await ask(env, { type: 'WT_ABORT' });
  const res = await p;

  check('停止會砍掉請求', aborted.ok === true && aborted.aborted === 1, JSON.stringify(aborted));
  check('停止後回報已取消', res.ok === false && res.error === '已取消', JSON.stringify(res));
  check('取消的內容不寫快取', ![...env.local._map.keys()].some((k) => k.startsWith('wt:')),
    String([...env.local._map.keys()]));
}

// 11. 數字：模型吐全形數字時，第二道保險要轉成半形，而且快取裡存的也是半形
{
  const env = boot();
  env.rewrite['Count １２ items'] = '共 １２ 項（約 ３ 成）';
  const res = await translate(env, ['Count １２ items']);
  check('全形數字會轉成半形', res.items[0].text === '共 12 項（約 3 成）', res.items[0].text);

  const again = await translate(env, ['Count １２ items']);
  check('快取裡存的也是半形',
    again.items[0].text === '共 12 項（約 3 成）' && env.fetches === 1,
    again.items[0].text + ' fetches=' + env.fetches);
}

// 12. 右鍵選單與快捷鍵：註冊了，而且點下去／按下去會把訊息轉給分頁
{
  const env = boot();
  env.onInstalled();
  check('安裝時會建立右鍵選單',
    env.menus.some((m) => m.id === 'wt-translate') && env.menus.filter((m) => m.type === 'separator').length === 1,
    JSON.stringify(env.menus.map((m) => m.id)));

  env.onMenuClick({ menuItemId: 'wt-translate' }, { id: 42 });
  check('右鍵「翻譯此頁」會通知該分頁',
    env.sent.some((s) => s.tabId === 42 && s.msg.type === 'WT_TRANSLATE_PAGE'), JSON.stringify(env.sent));

  env.onCommand('translate-page');
  check('快捷鍵翻譯會找當前分頁',
    env.sent.some((s) => s.tabId === 7 && s.msg.type === 'WT_TRANSLATE_PAGE'), JSON.stringify(env.sent));

  const before = env.sent.length;
  env.onCommand('no-such-command');
  check('未知的快捷鍵不會亂送訊息', env.sent.length === before, String(env.sent.length));

  const before2 = env.sent.length;
  env.onMenuClick({ menuItemId: 'no-such-menu' }, { id: 42 });
  check('未知的選單項目也不會亂送', env.sent.length === before2, String(env.sent.length));
}

// 13. 舊格式相容：v0.7.0 以前存的是純字串，現在仍要能命中（不能因為升級就全部重翻）
{
  const env = boot();
  await translate(env, ['Old line']);
  const key = [...env.local._map.keys()].find((k) => k.startsWith('wt:'));
  check('新寫入的是 JSON（帶時間戳）',
    typeof env.local._map.get(key) === 'string' && JSON.parse(env.local._map.get(key)).v === '【譯】Old line',
    String(env.local._map.get(key)));

  env.local._map.set(key, '【譯】Old line');   // 模擬升級前留下的舊資料
  const before = env.fetches;
  const res = await translate(env, ['Old line']);
  check('舊格式的快取仍能命中', env.fetches === before && res.items[0].text === '【譯】Old line',
    `fetches=${env.fetches} text=${res.items[0].text}`);
}

// 14. 容量上限：超過就淘汰最舊的，不能讓 storage 滿到寫不進去
{
  const env = boot();
  const lines = ['A line', 'B line', 'C line', 'D line', 'E line', 'F line'];
  for (const l of lines) await translate(env, [l]);
  const countKeys = () => [...env.local._map.keys()].filter((k) => k.startsWith('wt:')).length;
  check('先寫滿 6 筆快取', countKeys() === 6, String(countKeys()));

  // 只讓第一次量測回報「爆表」，模擬真的超過 8MB；之後回真實值，淘汰就會停
  const real = env.local.getBytesInUse;
  let once = true;
  env.local.getBytesInUse = async (keys) => (once ? ((once = false), 9 * 1024 * 1024) : real(keys));

  await translate(env, ['G line']);
  check('超過上限會淘汰 30%', countKeys() === 4, String(countKeys()));

  const before = env.fetches;
  const evicted = await translate(env, ['A line']);   // 最舊的應該被踢掉
  check('最舊的被淘汰（要重翻）', env.fetches === before + 1, `fetches ${before} → ${env.fetches}`);
  check('淘汰後重翻仍正確', evicted.items[0].text === '【譯】A line', evicted.items[0].text);

  const before2 = env.fetches;
  await translate(env, ['G line']);                    // 最新的應該還在
  check('最新的沒有被淘汰', env.fetches === before2, `fetches ${before2} → ${env.fetches}`);

  const stats = await ask(env, { type: 'WT_CACHE_STATS' });
  check('統計會回報佔用 bytes 與上限',
    stats.ok && typeof stats.bytes === 'number' && stats.bytes > 0 && stats.limit === 8 * 1024 * 1024,
    JSON.stringify(stats));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
