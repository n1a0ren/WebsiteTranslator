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
  '專有名詞、品牌名、程式碼保留原文；不要增加或刪減內容。'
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

async function translateItems(items, targetLang, signal) {
  const raw = await callChat([
    { role: 'system', content: TRANSLATE_SYSTEM },
    {
      role: 'user',
      content: `目標語言：${targetLang}\n\n待翻譯內容：\n${JSON.stringify(items)}`
    }
  ], signal);
  return parseItems(raw);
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
          sendResponse({ ok: true, items: [] });
          return;
        }
        const s = await getSettings();
        const map = await translateItems(items, s.targetLang, controller.signal);

        // 逐項比對回傳結果：模型漏掉的項目就沿用原文，不要讓它變成空白
        sendResponse({
          ok: true,
          items: items.map((it) => ({
            id: String(it.id),
            text: map.get(String(it.id)) || it.text
          }))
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
});
