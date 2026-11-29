// content script：活在網頁裡面，負責「找文字」和「把翻譯填回去」。
// 它不能直接呼叫 API（會被頁面的 CSP / CORS 擋），只能傳訊息請背景程式去抓。
if (window.top === window) {
  // el -> { original, text }。用元素本身當 key，還原時才知道要還給誰。
  const translated = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let autoEnabled = false;

  const heading = () => document.querySelector('h1');
  const recordOf = (el) => (el ? translated.get(el) : undefined);

  // 判斷「已經翻譯過」不能只看紀錄，還要看畫面上真的還是我們的譯文。
  // 有些網站（React / Vue 之類）會在稍後重建節點，把我們填的內容蓋掉，
  // 這時紀錄還在、畫面卻是原文——只看紀錄就會永遠卡在「已翻譯」。
  function alreadyTranslated(el) {
    const rec = recordOf(el);
    return !!rec && el.isConnected && el.textContent === rec.text;
  }

  // 清掉已經被頁面移除的節點，避免紀錄無限長大
  function prune() {
    for (const el of [...translated.keys()]) {
      if (!el.isConnected) translated.delete(el);
    }
  }

  function askBackground(items) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'WT_TRANSLATE', items }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error('連不到背景程式：' + err.message));
        resolve(res);
      });
    });
  }

  // checkpoint B：先只處理第一個 h1，確認「訊息 → 翻譯 → 回填」這條路是通的
  async function translatePage() {
    prune();

    const el = heading();
    if (!el) return { ok: false, error: '這一頁找不到 h1' };
    if (alreadyTranslated(el)) {
      return { ok: true, count: 0, note: '這一頁已經翻譯過了（若畫面沒變，按「還原」再翻譯一次）' };
    }

    const text = el.textContent.trim();
    if (!text) return { ok: false, error: 'h1 是空的，沒有東西可翻' };

    const res = await askBackground([{ id: '1', text }]);
    if (!res) throw new Error('背景程式沒有回應');
    if (!res.ok) throw new Error(res.error || '翻譯失敗');

    const got = res.items.find((it) => it.id === '1');
    if (!got || !got.text) throw new Error('模型沒有回傳這一段的翻譯');

    translated.set(el, { original: el.textContent, text: got.text });
    el.textContent = got.text;
    return { ok: true, count: 1 };
  }

  function restorePage() {
    let count = 0;
    for (const [el, rec] of translated) {
      if (!el.isConnected) continue;
      el.textContent = rec.original;
      count++;
    }
    translated.clear();
    return { ok: true, count };
  }

  // 自動模式：等頁面真的畫出來再翻，並在被蓋掉時補翻一次
  async function autoTranslate() {
    // 有些網站的 h1 是載入後才用 JS 生成的，等它出現（最多約 3 秒）
    for (let i = 0; i < 10; i++) {
      const el = heading();
      if (el && el.textContent.trim()) break;
      await sleep(300);
    }

    const el = heading();
    if (!el) {
      console.warn('[WT] 自動翻譯：等不到 h1，放棄');
      return;
    }
    if (alreadyTranslated(el)) return;

    try {
      const r = await translatePage();
      if (!r.ok) return console.warn('[WT] 自動翻譯失敗：', r.error);
    } catch (e) {
      return console.warn('[WT] 自動翻譯失敗：', e.message);
    }

    // 翻譯完 1.5 秒後再看一眼：如果頁面把節點重建了，補翻一次就好。
    // 只補一次是刻意的，避免跟會不停重繪的網站互相打架。
    await sleep(1500);
    const now = heading();
    if (!now) return;
    if (alreadyTranslated(now)) return;
    if (!now.textContent.trim()) return;

    try {
      await translatePage();
      console.warn('[WT] 頁面稍後重建了 h1，已補翻一次');
    } catch (e) {
      console.warn('[WT] 補翻失敗：', e.message);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'WT_TRANSLATE_PAGE') {
      translatePage()
        .then(sendResponse)
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;   // 非同步回應
    }

    if (msg.type === 'WT_RESTORE_PAGE') {
      sendResponse(restorePage());
    }
  });

  // popup 切換開關時，這裡不用重新載入頁面也能知道最新狀態。
  // 注意：只在「之後載入的頁面」生效，不會回頭翻其他已開啟的分頁。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.autoTranslate) {
      autoEnabled = !!changes.autoTranslate.newValue;
    }
  });

  // 單頁應用程式（YouTube、X、GitHub…）換頁時不會重新載入頁面，
  // content script 也不會重跑，所以這裡自己盯著網址變化。
  // 輪詢很土，但比攔截 history API 不容易壞。
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    if (autoEnabled) autoTranslate();
  }, 1000);

  // 頁面載入時讀一次設定：開著就自己翻，不用開 popup
  // 注意參數不要也叫 autoTranslate，會把上面的函式名稱蓋掉（這裡踩過一次）
  chrome.storage.sync.get({ autoTranslate: false }, (settings) => {
    autoEnabled = !!settings.autoTranslate;
    if (autoEnabled) autoTranslate();
  });
}
