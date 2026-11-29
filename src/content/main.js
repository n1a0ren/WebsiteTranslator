// content script：活在網頁裡面，負責「找文字」和「把翻譯填回去」。
// 它不能直接呼叫 API（會被頁面的 CSP / CORS 擋），只能傳訊息請背景程式去抓。
// 依賴：extract.js（WT.collect / WT.buildBatches）、ui.js（WT.ui），都要在 manifest 裡排在前面。
if (window.top === window) {
  const WT = window.WT || {};
  const ui = WT.ui || { progress() {}, done() {}, error() {}, hide() {} };

  // 文字節點 -> { original, text }
  //   original = 翻譯前的完整內容（含前後空白），還原時原封不動放回去
  //   text     = 我們填進去的內容，用來判斷「畫面上現在是不是我們的譯文」
  const translated = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let settings = { autoTranslate: false, targetLang: '繁體中文' };
  let running = false;
  let pending = false;      // 翻譯到一半又被要求翻一次，先排隊
  let aborted = false;      // 使用者按了「還原」：剩下的批次全部不要了
  let lastUrl = location.href;

  // 只有「紀錄還在、節點還活著、畫面顯示的還是我們的譯文」才算真的翻譯過。
  // 很多網站（React / Vue）會在載入後重建節點，把我們填的內容蓋掉，
  // 這時紀錄還在、畫面卻是原文——只看紀錄就會永遠卡在「已翻譯」。
  function translatedNodes() {
    const set = new Set();
    for (const [node, rec] of translated) {
      if (node.isConnected && node.nodeValue === rec.text) set.add(node);
    }
    return set;
  }

  // 節點被頁面丟掉之後，紀錄也該跟著清掉，不然會一直累積
  function prune() {
    for (const node of [...translated.keys()]) {
      if (!node.isConnected) translated.delete(node);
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

  // 把一批一批送出去、翻譯、填回畫面。
  // 一批失敗不會拖垮其他批：記下來、繼續跑下一批，最後再回報。
  // 每批前後都檢查 aborted：使用者按了「還原」就立刻收手。
  async function runBatches(items) {
    const batches = WT.buildBatches(items);
    let ok = 0;
    let failed = 0;
    let firstError = '';
    let cancelled = false;

    for (let i = 0; i < batches.length; i++) {
      if (aborted) { cancelled = true; break; }

      const batch = batches[i];
      try {
        const res = await askBackground(
          batch.map((it, j) => (it.ctx
            ? { id: String(j), text: it.text, ctx: it.ctx }
            : { id: String(j), text: it.text }))
        );

        // 等回應的期間可能已經被取消：這批結果直接丟掉，不要填回畫面
        if (aborted) { cancelled = true; break; }

        if (!res) throw new Error('背景程式沒有回應');
        if (!res.ok) throw new Error(res.error || '翻譯失敗');

        for (const got of res.items) {
          const it = batch[Number(got.id)];
          if (!it || !got.text) continue;
          const value = it.lead + got.text + it.trail;
          translated.set(it.node, { original: it.node.nodeValue, text: value });
          it.node.nodeValue = value;
          ok++;
        }
      } catch (e) {
        failed += batch.length;
        if (!firstError) firstError = e.message;
        console.warn('[WT] 這一批失敗：', e.message);
      }
      if (aborted) { cancelled = true; break; }
      ui.progress(i + 1, batches.length);
    }

    return { ok, failed, firstError, cancelled };
  }

  async function translatePage() {
    if (!document.body) return { ok: false, error: '這一頁還沒有內容，稍後再試' };

    // 例如翻到一半使用者按了下一個頁面（SPA 換網址）：
    // 直接拒絕會讓新頁面永遠沒被翻，所以排隊，等這一輪結束再跑一次。
    if (running) {
      pending = true;
      return { ok: false, error: '正在翻譯中，請稍候', queued: true };
    }

    running = true;
    aborted = false;   // 新的一輪開始：清掉上一次的取消狀態
    try {
      prune();
      const already = translatedNodes();
      const items = WT.collect(document.body, { targetLang: settings.targetLang, already });

      if (!items.length) {
        return {
          ok: true,
          count: 0,
          note: already.size ? '這一頁已經翻譯過了' : '沒有找到可翻譯的文字'
        };
      }

      ui.progress(0, 1);
      const first = await runBatches(items);
      if (first.cancelled) {
        return { ok: true, count: first.ok, cancelled: true, note: '已停止' };
      }

      // 有些網站在載入後會整個重繪，把翻譯蓋掉。這裡只補「少量漏掉的」；
      // 若幾乎整頁都被重繪（代表補也補不完），就放棄——避免同一頁花兩倍錢。
      await sleep(1200);
      if (aborted) {
        return { ok: true, count: first.ok, cancelled: true, note: '已停止' };
      }
      let second = { ok: 0, failed: 0, cancelled: false };
      const left = WT.collect(document.body, {
        targetLang: settings.targetLang,
        already: translatedNodes()
      });
      if (left.length && left.length * 4 <= items.length) {
        ui.progress(0, 1);
        second = await runBatches(left);
      } else if (left.length) {
        console.warn(`[WT] 頁面在翻譯後重繪了 ${left.length} 段，放棄補譯（會花兩倍錢）`);
      }

      if (second.cancelled) {
        return { ok: true, count: first.ok + second.ok, cancelled: true, note: '已停止' };
      }

      const ok = first.ok + second.ok;
      const failed = first.failed + second.failed;
      if (!ok && failed) return { ok: false, error: first.firstError || '翻譯失敗' };

      ui.done(`已翻譯 ${ok} 段` + (failed ? `，${failed} 段失敗` : ''));
      return { ok: true, count: ok, failed };
    } finally {
      running = false;
      if (pending) {
        pending = false;
        setTimeout(() => translatePage().catch(() => {}), 0);
      }
    }
  }

  function restorePage() {
    // 按還原 = 停止：正在排隊或進行中的批次全部作廢，
    // 否則「還原了、但後面幾批又翻譯回來」會變成永遠關不掉的 bug。
    aborted = true;
    pending = false;

    let count = 0;
    for (const [node, rec] of translated) {
      if (!node.isConnected) continue;
      node.nodeValue = rec.original;
      count++;
    }
    translated.clear();
    ui.hide();
    return { ok: true, count };
  }

  // 自動模式：等頁面真的畫出東西再翻（有些網站是載入後才用 JS 生內容）
  async function autoTranslate() {
    if (!settings.autoTranslate) return;

    for (let i = 0; i < 10; i++) {
      const text = document.body ? (document.body.textContent || '').trim() : '';
      if (text.length > 50) break;
      await sleep(300);
    }

    try {
      const r = await translatePage();
      if (r.queued) return;
      if (!r.ok) console.warn('[WT] 自動翻譯：', r.error);
      else if (r.count === 0) console.warn('[WT] 自動翻譯：', r.note);
    } catch (e) {
      console.warn('[WT] 自動翻譯失敗：', e.message);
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

  // popup 切換開關、改目標語言時，這裡不用重新載入頁面也能知道
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.autoTranslate) settings.autoTranslate = !!changes.autoTranslate.newValue;
    if (changes.targetLang) settings.targetLang = changes.targetLang.newValue || '繁體中文';
  });

  // 單頁應用程式（YouTube、X、GitHub…）換頁時不會重新載入頁面，
  // content script 也不會重跑，所以這裡自己盯著網址變化。
  // 輪詢很土，但比攔截 history API 不容易壞。
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    if (settings.autoTranslate) autoTranslate();
  }, 1000);

  // 頁面載入時讀一次設定：開著就自己翻，不用開 popup
  // 注意回呼參數不要也叫 autoTranslate，會把上面的函式名稱蓋掉（這裡踩過一次）
  chrome.storage.sync.get({ autoTranslate: false, targetLang: '繁體中文' }, (s) => {
    settings = {
      autoTranslate: !!s.autoTranslate,
      targetLang: s.targetLang || '繁體中文'
    };
    if (settings.autoTranslate) autoTranslate();
  });
}
