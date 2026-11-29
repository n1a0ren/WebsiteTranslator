const DEFAULTS = {
  baseURL: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  targetLang: '繁體中文'
};

// 翻譯用的系統提示。要求模型只吐 JSON，後續才好程式化處理。
const TRANSLATE_SYSTEM = [
  '你是專業的翻譯員。使用者會給你一段 JSON 陣列，每項有 id 與 text，有些還有 ctx（該句所在段落的完整內容）。',
  '請把每一項的 text 翻成使用者指定的目標語言，保持原本的語氣、標點與換行。',
  'ctx 只拿來理解上下文，不要翻譯 ctx，也不要把 ctx 的內容寫進譯文。',
  '每一項都必須原樣帶回同一個 id，不可漏項、不可新增項目。',
  '只輸出 JSON，不要任何說明、不要 markdown 程式碼區塊，格式為：',
  '{"items":[{"id":"原本的 id","text":"翻譯後的文字"}]}',
  '專有名詞、品牌名、程式碼保留原文；不要增加或刪減內容。',
  '所有數字一律用半形阿拉伯數字表示（0-9）：例如「一千」寫成 1000、「１２」寫成 12、「百分之五十」寫成 50%；不要用中文數字或全形數字。'
].join('\n');

async function getSettings() {
  const sync = await chrome.storage.sync.get(DEFAULTS);
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');
  return { ...sync, apiKey };
}

async function callChat(messages, signal) {
  const s = await getSettings();
  if (!s.apiKey) throw new Error('尚未設定 API Key，請先在 popup 儲存');

  const url = s.baseURL.replace(/\/+$/, '') + '/chat/completions';

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + s.apiKey
    },
    body: JSON.stringify({
      model: s.model,
      temperature: 0,
      messages
    }),
    signal
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status}：${body.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') {
    throw new Error('回應格式看不懂：' + JSON.stringify(data).slice(0, 200));
  }
  return text;
}

// 模型有時會把 JSON 包在 ```json 圍欄裡，或前後多講幾句話。
// 這裡把最外層的 { ... } 抓出來再解析，比要求模型「一定乖乖」可靠得多。
function parseItems(raw) {
  let s = String(raw).trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('模型沒有回傳 JSON：' + s.slice(0, 120));
  }

  let obj;
  try {
    obj = JSON.parse(s.slice(start, end + 1));
  } catch (e) {
    throw new Error('模型回傳的不是合法 JSON：' + s.slice(0, 120));
  }

  if (!Array.isArray(obj.items)) {
    throw new Error('JSON 裡沒有 items 陣列：' + s.slice(0, 120));
  }

  const map = new Map();
  for (const it of obj.items) {
    map.set(String(it.id), String(it.text ?? ''));
  }
  return map;
}

// 模型偶爾還是會吐全形數字（１２３），這裡統一成半形。
// 只轉全形數字、不動其他字元：中文數字（一、兩）交給提示詞去處理，
// 因為「一」在中文裡到處都是，硬轉會把「一起」變成「1起」。
function normalizeDigits(s) {
  return String(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
}

async function translateItems(items, targetLang, signal) {
  const raw = await callChat([
    { role: 'system', content: TRANSLATE_SYSTEM },
    {
      role: 'user',
      content: `目標語言：${targetLang}\n\n待翻譯內容：\n${JSON.stringify(items)}`
    }
  ], signal);
  const map = parseItems(raw);
  const out = new Map();
  for (const [id, text] of map) out.set(id, normalizeDigits(text));
  return out;
}

// 每個分頁「還在飛」的請求。使用者按停止時只砍自己那一頁的，
// 不要波及同時在翻譯的另一個分頁。
const inflight = new Map();   // tabId -> Set<AbortController>

function trackController(tabId) {
  const controller = new AbortController();
  if (tabId == null) return { controller, cleanup() {} };

  let set = inflight.get(tabId);
  if (!set) { set = new Set(); inflight.set(tabId, set); }
  set.add(controller);

  return {
    controller,
    cleanup() {
      set.delete(controller);
      if (!set.size) inflight.delete(tabId);
    }
  };
}

function abortTab(tabId) {
  const set = tabId == null ? null : inflight.get(tabId);
  if (!set) return 0;
  let n = 0;
  for (const c of set) { c.abort(); n++; }
  return n;
}

// ── 快取 ───────────────────────────────────────────────
// 同一段文字 + 同一個模型 + 同一個目標語言 → 同一份譯文，不必再花錢。
// 改了提示詞或換模型都可能得到不同結果，所以把「版本號 + 模型 + 語言」也串進 key。
// 只存譯文（字串），key 是 sha256：storage.local 的 key 有長度限制，原文不能直接當 key。
// v2：提示詞加了「數字用阿拉伯數字」，舊譯文不再適用，整批作廢
const CACHE_VERSION = 2;
const CACHE_PREFIX = 'wt:';

// storage.local 的配額是 10MB（沒有申請 unlimitedStorage）。留 2MB 給設定與雜項，
// 快取最多用到 8MB；超過就淘汰最舊的。
// 為什麼一定要淘汰：爆掉之後 storage.local.set 會失敗，而我們只是 console.warn，
// 使用者不會知道，只知道「每次都重翻、每次都在花錢」。
const CACHE_MAX_BYTES = 8 * 1024 * 1024;

// 每筆存成 { t: 寫入時間, v: 譯文 }：t 給淘汰排序用，v 是內容。
// v0.7.0 以前存的是純字串，unpackCache 要能讀；淘汰時當成最舊（時間戳 0）。
function packCache(text) {
  return JSON.stringify({ t: Date.now(), v: text });
}

function cacheStamp(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{')) return 0;
  try {
    const n = JSON.parse(raw).t;
    return Number.isFinite(n) ? n : 0;
  } catch (e) {
    return 0;
  }
}

function unpackCache(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith('{')) return raw;        // 舊格式：值就是譯文
  try {
    const o = JSON.parse(raw);
    return o && typeof o.v === 'string' ? o.v : null;
  } catch (e) {
    return null;                               // 壞掉的資料當成沒快取，重新翻一次
  }
}

// 超過上限就按「寫入時間」淘汰最舊的 30%，最多跑 3 輪。
// 不用「最後使用時間」是因為每次命中都更新時間戳＝每次都要寫一次 storage，
// 比偶爾重翻一段還貴。
async function evictCacheIfNeeded() {
  try {
    for (let round = 0; round < 3; round++) {
      const used = await chrome.storage.local.getBytesInUse(null);
      if (used <= CACHE_MAX_BYTES) return;
      const all = await chrome.storage.local.get(null);
      const entries = Object.keys(all)
        .filter((k) => k.startsWith(CACHE_PREFIX))
        .map((k) => [k, cacheStamp(all[k])]);
      if (!entries.length) return;
      entries.sort((a, b) => a[1] - b[1]);     // 最舊的排前面
      const drop = entries.slice(0, Math.max(1, Math.ceil(entries.length * 0.3)));
      await chrome.storage.local.remove(drop.map(([k]) => k));
      console.info(`[WT] 快取超過上限，淘汰 ${drop.length} 筆（共 ${entries.length} 筆）`);
    }
  } catch (e) {
    // 清理失敗不能害翻譯失敗；下次再試
    console.warn('[WT] 清理快取失敗：', e.message);
  }
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function cacheKey(s, text) {
  return sha256Hex(`${CACHE_VERSION}|${s.model}|${s.targetLang}|${text}`)
    .then((h) => CACHE_PREFIX + h);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'WT_TEST') {
    (async () => {
      const t0 = Date.now();
      try {
        const text = await callChat([
          { role: 'user', content: '請只回覆兩個字：OK' }
        ]);
        sendResponse({ ok: true, text: text.trim(), latency: Date.now() - t0 });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;   // 關鍵：告訴瀏覽器「回應是非同步的，先別關閉通道」
  }

  if (msg.type === 'WT_TRANSLATE') {
    (async () => {
      const tabId = sender.tab ? sender.tab.id : null;
      const { controller, cleanup } = trackController(tabId);
      try {
        const items = Array.isArray(msg.items) ? msg.items : [];
        if (!items.length) {
          sendResponse({ ok: true, items: [], cached: 0 });
          return;
        }

        const s = await getSettings();

        // 先問快取：這一批裡有幾段以前翻過？翻過的就不要再送 API 了
        const keys = await Promise.all(items.map((it) => cacheKey(s, it.text)));
        const stored = await chrome.storage.local.get(keys);

        const result = new Array(items.length).fill(null);
        const misses = [];
        const missAt = [];
        items.forEach((it, i) => {
          const hit = unpackCache(stored[keys[i]]);
          if (hit != null) {
            result[i] = hit;
          } else {
            misses.push({ id: String(it.id), text: it.text, ...(it.ctx ? { ctx: it.ctx } : {}) });
            missAt.push(i);
          }
        });

        if (misses.length) {
          const map = await translateItems(misses, s.targetLang, controller.signal);

          const toSave = {};
          misses.forEach((m, j) => {
            const text = map.get(String(m.id));
            // 模型漏項就沿用原文，而且「不寫快取」——下次還有機會翻對
            if (typeof text !== 'string' || !text) return;
            result[missAt[j]] = text;
            toSave[keys[missAt[j]]] = packCache(text);
          });

          if (Object.keys(toSave).length) {
            try {
              await chrome.storage.local.set(toSave);
            } catch (e) {
              // 寫不進去（例如超過配額）也不能害翻譯失敗，只是下次要重翻
              console.warn('[WT] 寫入快取失敗：', e.message);
            }
            // 寫完才檢查容量；沒超過就只是一個很便宜的 getBytesInUse
            await evictCacheIfNeeded();
          }
        }

        sendResponse({
          ok: true,
          items: items.map((it, i) => ({
            id: String(it.id),
            text: result[i] || it.text
          })),
          cached: items.length - misses.length
        });
      } catch (e) {
        const aborted = e.name === 'AbortError';
        sendResponse({ ok: false, error: aborted ? '已取消' : e.message });
      } finally {
        cleanup();
      }
    })();
    return true;
  }

  // 使用者按停止／還原：把這個分頁還在飛的請求真的砍掉，別再燒 token
  if (msg.type === 'WT_ABORT') {
    sendResponse({ ok: true, aborted: abortTab(sender.tab ? sender.tab.id : null) });
  }

  // 清空快取（popup 的「清除快取」按鈕）
  if (msg.type === 'WT_CACHE_CLEAR') {
    (async () => {
      try {
        const all = await chrome.storage.local.get(null);
        const keys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
        if (keys.length) await chrome.storage.local.remove(keys);
        sendResponse({ ok: true, removed: keys.length });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }

  // 快取有幾筆、佔多少空間（popup 顯示用）
  if (msg.type === 'WT_CACHE_STATS') {
    (async () => {
      try {
        const all = await chrome.storage.local.get(null);
        const n = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX)).length;
        let bytes = 0;
        try {
          bytes = await chrome.storage.local.getBytesInUse(null);
        } catch (e) {
          bytes = 0;   // 有些環境不支援，顯示 0 就好，不要讓 popup 出錯
        }
        sendResponse({ ok: true, count: n, bytes, limit: CACHE_MAX_BYTES });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
    })();
    return true;
  }
});

// ── 快捷鍵與右鍵選單 ─────────────────────────────────────
// 兩者都只是「幫使用者按一下面板上那顆按鈕」：把訊息轉給分頁裡的 content script。
// 在 edge:// 或擴充功能頁上沒有 content script，送不到是正常的，不用報錯。

function sendToTab(tabId, type) {
  if (tabId == null || !type) return;
  chrome.tabs.sendMessage(tabId, { type }, () => {
    // 讀一次 lastError 讓瀏覽器不要把「收不到」當成未處理的錯誤
    void chrome.runtime.lastError;
  });
}

const MENUS = [
  { id: 'wt-translate', title: '翻譯此頁（AI）', contexts: ['page', 'frame', 'selection'] },
  { id: 'wt-restore', title: '還原原文', contexts: ['page', 'frame'] },
  { id: 'wt-stop', title: '停止翻譯', contexts: ['page', 'frame'] },
  { id: 'wt-sep', type: 'separator', contexts: ['page', 'frame'] },
  { id: 'wt-auto', title: '自動翻譯（開／關）', contexts: ['page', 'frame'] }
];

function createMenus() {
  // 先清再建：重裝或更新時才不會出現兩份一模一樣的選單
  chrome.contextMenus.removeAll(() => {
    for (const m of MENUS) chrome.contextMenus.create(m);
  });
}

chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.id == null) return;
  const map = {
    'wt-translate': 'WT_TRANSLATE_PAGE',
    'wt-restore': 'WT_RESTORE_PAGE',
    'wt-stop': 'WT_STOP_PAGE',
    'wt-auto': 'WT_TOGGLE_AUTO'
  };
  sendToTab(tab.id, map[info.menuItemId]);
});

// 快捷鍵：Alt+Shift+E 翻譯、Alt+Shift+R 還原、Alt+Shift+A 自動翻譯開關。
// 使用者可以在 edge://extensions/shortcuts 改（有些網站或輸入法會佔用這些組合）。
chrome.commands.onCommand.addListener((command) => {
  const map = {
    'translate-page': 'WT_TRANSLATE_PAGE',
    'restore-page': 'WT_RESTORE_PAGE',
    'toggle-auto': 'WT_TOGGLE_AUTO'
  };
  const type = map[command];
  if (!type) return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (tab) sendToTab(tab.id, type);
  });
});
