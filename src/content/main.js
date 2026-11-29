// content script：活在網頁裡面，負責「找文字」和「把翻譯填回去」。
// 它不能直接呼叫 API（會被頁面的 CSP / CORS 擋），只能傳訊息請背景程式去抓。
if (window.top === window) {
  // 記錄「哪個元素」被換成了什麼，還原時要用
  const original = new Map();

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
    if (original.size > 0) return { ok: true, count: 0, note: '這一頁已經翻譯過了' };

    const el = document.querySelector('h1');
    if (!el) return { ok: false, error: '這一頁找不到 h1' };

    const text = el.textContent.trim();
    if (!text) return { ok: false, error: 'h1 是空的，沒有東西可翻' };

    const res = await askBackground([{ id: '1', text }]);
    if (!res) throw new Error('背景程式沒有回應');
    if (!res.ok) throw new Error(res.error || '翻譯失敗');

    const got = res.items.find((it) => it.id === '1');
    if (!got || !got.text) throw new Error('模型沒有回傳這一段的翻譯');

    original.set(el, el.textContent);   // 先存原文，才還原得回去
    el.textContent = got.text;
    return { ok: true, count: 1 };
  }

  function restorePage() {
    const count = original.size;
    for (const [el, text] of original) el.textContent = text;
    original.clear();
    return { ok: true, count };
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

  // 「自動翻譯」開著時，頁面一載入就自己翻，不用開 popup。
  // 注意：這裡只讀設定，不會去改設定；設定是 popup 在管的。
  chrome.storage.sync.get({ autoTranslate: false }, ({ autoTranslate }) => {
    if (!autoTranslate) return;
    translatePage().catch((e) => {
      // 自動模式下失敗不適合跳提示干擾閱讀，只留在 console 供除錯
      console.warn('[WT] 自動翻譯失敗：', e.message);
    });
  });
}
