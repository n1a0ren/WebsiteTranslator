// content script：活在網頁裡面，負責「找文字」和「把翻譯填回去」。
// 它不能直接呼叫 API（會被頁面的 CSP / CORS 擋），只能傳訊息請背景程式去抓。
// 依賴：extract.js（WT.collect / WT.buildBatches）、ui.js（WT.ui），都要在 manifest 裡排在前面。
if (window.top === window) {
  const WT = window.WT || {};
  const ui = WT.ui || {
    progress() {}, done() {}, error() {}, hide() {}, note() {}, setLanguage() {}, init() {}
  };

  // 介面文字跟著目標語言走（字典在 ui.js）；萬一 ui.js 沒載入就顯示 key，至少不會爆掉
  const t = (key, vars) => (typeof WT.t === 'function' ? WT.t(key, vars) : key);

  // 文字節點 -> { original, text }
  //   original = 翻譯前的完整內容（含前後空白），還原時原封不動放回去
  //   text     = 我們填進去的內容，用來判斷「畫面上現在是不是我們的譯文」
  const translated = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 批次大小與併發數可以在 popup 的「進階」調整；這裡的值只是「還沒讀到設定時」的預設。
  // 範圍要跟 popup 的 input min/max 一致，否則使用者把值改成 999 會把 API 打爆。
  const DEFAULT_BATCH_ITEMS = 20;
  const DEFAULT_BATCH_CHARS = 1800;
  const DEFAULT_CONCURRENCY = 3;

  let settings = {
    autoTranslate: false,
    targetLang: '繁體中文',
    batchItems: DEFAULT_BATCH_ITEMS,
    batchChars: DEFAULT_BATCH_CHARS,
    concurrency: DEFAULT_CONCURRENCY
  };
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

  // ── 重試參數 ────────────────────────────────────
  // 失敗最多再試 2 次（共 3 次），間隔倍增：0.8s → 1.6s。
  // 併發數（同時幾個請求在飛）改成從設定讀，見 settings.concurrency。
  const MAX_RETRY = 2;

  // 進度（popup 可以透過 WT_STATUS 查詢目前跑到哪）
  let progress = { done: 0, total: 0 };

  // 只有「等一下可能就好」的錯誤才值得重試：限流、伺服器臨時出錯、網路斷線。
  // 金鑰錯誤（401）、模型不存在（404）、請求格式錯（400）重試一萬次也不會好。
  // 注意別把「連不到背景程式」也算進來：那代表背景根本沒回應（例如擴充功能剛重新載入），
  // 而且它會包住真正的錯誤訊息，算進來的話連 401 都會被重試。
  function isRetryable(message) {
    return /HTTP (429|5\d\d)/.test(message)
      || /Failed to fetch|NetworkError|network|timeout|逾時/i.test(message);
  }

  function buildRequest(batch) {
    return batch.map((it, j) => (it.ctx
      ? { id: String(j), text: it.text, ctx: it.ctx }
      : { id: String(j), text: it.text }));
  }

  async function requestBatch(batch) {
    const res = await askBackground(buildRequest(batch));
    if (!res) throw new Error('背景程式沒有回應');
    if (!res.ok) throw new Error(res.error || '翻譯失敗');
    return res;   // { items, cached }
  }

  async function requestBatchWithRetry(batch) {
    for (let attempt = 0; ; attempt++) {
      if (aborted) throw new Error('已停止');
      try {
        return await requestBatch(batch);
      } catch (e) {
        if (aborted) throw new Error('已停止');
        if (attempt >= MAX_RETRY || !isRetryable(e.message)) throw e;
        const delay = 800 * 2 ** attempt;
        console.warn(`[WT] 失敗（${e.message}），${delay}ms 後重試`);
        await sleep(delay);
      }
    }
  }

  // 請背景把這個分頁還在飛的請求砍掉。砍不掉（例如背景剛好重啟）也沒關係：
  // 我們這邊一樣會把結果丟掉，只是那一批的 token 已經花了。
  function askAbort() {
    try {
      chrome.runtime.sendMessage({ type: 'WT_ABORT' }, () => void chrome.runtime.lastError);
    } catch (e) { /* 背景不在，忽略 */ }
  }

  // 把一批一批送出去、翻譯、填回畫面。
  // 用「固定幾個工人搶工作」的寫法：同時最多 CONCURRENCY 批在飛，
  // 誰先回來誰先填，所以畫面是邊翻邊顯示，不用等整頁翻完。
  // 一批失敗不會拖垮其他批；按停止／還原就把剩下的全部作廢。
  async function runBatches(items) {
    // 批次大小從設定來：段數少 → 請求多但不容易漏項；段數多 → 省錢但模型容易漏。
    const batches = WT.buildBatches(items, {
      maxItems: settings.batchItems || DEFAULT_BATCH_ITEMS,
      maxChars: settings.batchChars || DEFAULT_BATCH_CHARS
    });
    progress = { done: 0, total: batches.length };
    ui.progress(0, batches.length);

    let next = 0;          // 下一個還沒人認領的批次編號
    let ok = 0;
    let cached = 0;        // 這一批有幾段是直接從快取拿的（沒花錢）
    let failed = 0;
    let firstError = '';

    async function worker() {
      while (!aborted) {
        const i = next++;  // 取號是同步的，不會有兩個工人搶到同一批
        if (i >= batches.length) return;

        const batch = batches[i];
        try {
          const got = await requestBatchWithRetry(batch);
          if (aborted) return;   // 等回應期間被取消：結果丟掉，不要填回畫面
          cached += got.cached || 0;

          for (const item of got.items) {
            const it = batch[Number(item.id)];
            if (!it || !item.text) continue;
            const value = it.lead + item.text + it.trail;
            translated.set(it.node, { original: it.node.nodeValue, text: value });
            it.node.nodeValue = value;
            ok++;
          }
        } catch (e) {
          if (aborted) return;
          failed += batch.length;
          if (!firstError) firstError = e.message;
          console.warn('[WT] 這一批失敗：', e.message);
        }

        progress.done++;
        if (!aborted) ui.progress(progress.done, progress.total);
      }
    }

    const workers = Math.min(settings.concurrency || DEFAULT_CONCURRENCY, batches.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));

    return { ok, cached, failed, firstError, cancelled: aborted };
  }

  // ── 動態內容（無限滾動、載入後才生成的內容）─────────────
  // X／YouTube／電商評論是「滾到哪才載入」，翻完當下看到的只是冰山一角。
  // 這裡監聽 DOM 變動，等頁面安靜 700ms 後只掃「還沒翻的」節點。
  // 監聽只在兩種情況開著：自動翻譯開著，或這一頁已經翻過（見 armObserver）。
  // 我們的回填也會觸發 mutation，但掃描時 already 會把譯文排除掉，掃到 0 段就結束。
  const SCAN_DELAY = 700;
  let observer = null;
  let observerTarget = null;   // 監聽的是哪個 body：SPA 換頁時 body 可能整個被換掉
  let scanTimer = 0;

  function armObserver() {
    if (!document.body) return;
    if (observer && observerTarget === document.body) return;
    if (observer) { observer.disconnect(); observer = null; }
    observer = new MutationObserver(() => {
      if (aborted) return;        // 已經停止／還原：不要再自己動起來
      scheduleScan();
    });
    // characterData：有些網站不是新增節點，而是把舊節點的文字換掉
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    observerTarget = document.body;
  }

  function disarmObserver() {
    if (observer) { observer.disconnect(); observer = null; }
    observerTarget = null;
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
  }

  function scheduleScan() {
    if (scanTimer) return;    // 無限滾動會連續觸發，合併成一次
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanNewContent().catch((e) => console.warn('[WT] 掃描新內容失敗：', e.message));
    }, SCAN_DELAY);
  }

  async function scanNewContent() {
    if (aborted || !document.body) return;
    if (running) { scheduleScan(); return; }   // 等這一輪翻完再掃

    prune();
    const already = translatedNodes();
    // 沒翻過的頁面不要雞婆：使用者可能只是路過
    if (!already.size && !settings.autoTranslate) return;

    const items = WT.collect(document.body, { targetLang: settings.targetLang, already });
    if (!items.length) return;

    if (!settings.autoTranslate) {
      // 手動模式：只提醒，不花錢。使用者按「翻譯」時就只會翻這些新的段落
      // 用 hint（會把面板打開）而不是 note：剛翻完時面板是收起來的，只寫訊息沒人看得到
      const tell = typeof ui.hint === 'function' ? ui.hint : ui.note;
      tell.call(ui, t('newContent', { n: items.length }));
      return;
    }

    // 自動模式：直接翻，刻意不設上限——使用者要的就是「滑到哪翻到哪」
    running = true;
    try {
      const r = await runBatches(items);
      if (r.cancelled) return;
      let msg = t('done', { n: r.ok });
      if (r.cached) msg += t('doneCached', { c: r.cached });
      if (r.failed) msg += t('doneFailed', { f: r.failed });
      ui.done(msg);
    } finally {
      running = false;
    }
  }

  async function translatePage() {
    if (!document.body) return { ok: false, error: t('emptyPage') };

    // 例如翻到一半使用者按了下一個頁面（SPA 換網址）：
    // 直接拒絕會讓新頁面永遠沒被翻，所以排隊，等這一輪結束再跑一次。
    if (running) {
      pending = true;
      return { ok: false, error: t('queued'), queued: true };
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
          note: already.size ? t('already') : t('noText')
        };
      }

      const first = await runBatches(items);
      if (first.cancelled) {
        return { ok: true, count: first.ok, cancelled: true, note: t('stopped') };
      }

      // 有些網站在載入後會整個重繪，把翻譯蓋掉。這裡只補「少量漏掉的」；
      // 若幾乎整頁都被重繪（代表補也補不完），就放棄——避免同一頁花兩倍錢。
      await sleep(1200);
      if (aborted) {
        return { ok: true, count: first.ok, cancelled: true, note: t('stopped') };
      }
      let second = { ok: 0, cached: 0, failed: 0, cancelled: false };
      const left = WT.collect(document.body, {
        targetLang: settings.targetLang,
        already: translatedNodes()
      });
      if (left.length && left.length * 4 <= items.length) {
        second = await runBatches(left);
      } else if (left.length) {
        console.warn(`[WT] 還有 ${left.length} 段沒翻到（可能被頁面重繪），放棄補譯：會花兩倍錢`);
      }

      if (second.cancelled) {
        return { ok: true, count: first.ok + second.ok, cancelled: true, note: t('stopped') };
      }

      const ok = first.ok + second.ok;
      const cached = first.cached + second.cached;
      const failed = first.failed + second.failed;
      if (!ok && failed) return { ok: false, error: first.firstError || t('failed') };

      // 快取率是這個專案最重要的省錢指標，直接顯示給使用者看
      let msg = t('done', { n: ok });
      if (cached) msg += t('doneCached', { c: cached });
      if (failed) msg += t('doneFailed', { f: failed });
      ui.done(msg);
      return { ok: true, count: ok, cached, failed };
    } finally {
      running = false;
      // 翻完了才開始監聽動態內容：沒翻過的頁面監聽只是白費效能
      if (translated.size) armObserver();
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
    askAbort();
    // 還原後不要再監聽：還原本身也是一堆 mutation，會立刻跳出「有 N 段新內容」
    disarmObserver();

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

  // 停止：跟還原的差別是「已經翻好的部分留著」。
  // 兩者都會讓還在跑的批次立刻收手。
  function stopPage() {
    const wasRunning = running;
    aborted = true;
    pending = false;
    askAbort();

    if (wasRunning) ui.done(t('stopped'));
    return { ok: true, wasRunning, count: translated.size };
  }

  // 面板上換語言：存進設定，所有分頁一起生效（storage.onChanged 會通知大家）。
  // 已經翻好的段落不會自動重翻——那等於沒問過你就再花一次錢，
  // 所以只提示「要重翻請先還原，再按翻譯」。
  function changeLanguage(lang) {
    if (!lang || lang === settings.targetLang) return { ok: true, changed: false };
    settings.targetLang = lang;
    chrome.storage.sync.set({ targetLang: lang });
    ui.setLanguage(lang);

    if (translatedNodes().size) {
      ui.note(t('langChanged', { lang }));
    } else {
      ui.note(t('langSet', { lang }));
    }
    return { ok: true, changed: true };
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

    if (msg.type === 'WT_STOP_PAGE') {
      sendResponse(stopPage());
    }

    // 右鍵選單／快捷鍵切換自動翻譯（面板上的開關也是走同一條路）
    if (msg.type === 'WT_TOGGLE_AUTO') {
      setAutoTranslate(!settings.autoTranslate);
      sendResponse({ ok: true, on: settings.autoTranslate });
    }

    if (msg.type === 'WT_SET_AUTO') {
      setAutoTranslate(!!msg.on);
      sendResponse({ ok: true, on: settings.autoTranslate });
    }

    // popup 每次打開都可以問一下「現在在翻嗎、跑到幾分之幾」
    if (msg.type === 'WT_STATUS') {
      sendResponse({ ok: true, running, done: progress.done, total: progress.total });
    }
  });

  // 設定值的範圍要跟 popup 的 input 一致：使用者亂填、或舊版沒這個欄位，都不會出大事
  function clampInt(value, min, max, fallback) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function applySettings(s) {
    settings = {
      autoTranslate: !!s.autoTranslate,
      targetLang: s.targetLang || '繁體中文',
      batchItems: clampInt(s.batchItems, 5, 50, DEFAULT_BATCH_ITEMS),
      batchChars: clampInt(s.batchChars, 300, 4000, DEFAULT_BATCH_CHARS),
      concurrency: clampInt(s.concurrency, 1, 5, DEFAULT_CONCURRENCY)
    };
    ui.setLanguage(settings.targetLang);
    // 小球顏色由自動翻譯狀態決定（綠＝開、紅＝關）
    if (typeof ui.setAuto === 'function') ui.setAuto(settings.autoTranslate);
    // 自動翻譯開著：即使這一頁還沒翻過，也要盯動態內容（內容可能是慢慢長出來的）
    if (settings.autoTranslate) armObserver();
  }

  // popup 或面板改了設定時，這裡不用重新載入頁面也能知道
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.autoTranslate) {
      settings.autoTranslate = !!changes.autoTranslate.newValue;
      if (typeof ui.setAuto === 'function') ui.setAuto(settings.autoTranslate);
      if (settings.autoTranslate) armObserver();
    }
    if (changes.targetLang) {
      settings.targetLang = changes.targetLang.newValue || '繁體中文';
      ui.setLanguage(settings.targetLang);
    }
    if (changes.batchItems) {
      settings.batchItems = clampInt(changes.batchItems.newValue, 5, 50, DEFAULT_BATCH_ITEMS);
    }
    if (changes.batchChars) {
      settings.batchChars = clampInt(changes.batchChars.newValue, 300, 4000, DEFAULT_BATCH_CHARS);
    }
    if (changes.concurrency) {
      settings.concurrency = clampInt(changes.concurrency.newValue, 1, 5, DEFAULT_CONCURRENCY);
    }
  });

  // 單頁應用程式（YouTube、X、GitHub…）換頁時不會重新載入頁面，
  // content script 也不會重跑，所以這裡自己盯著網址變化。
  // 輪詢很土，但比攔截 history API 不容易壞。
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    if (settings.autoTranslate) autoTranslate();
  }, 1000);

  // 面板上的自動翻譯開關：跟 popup 用同一個 storage key，兩邊永遠同步
  function setAutoTranslate(on) {
    settings.autoTranslate = !!on;
    ui.setAuto(settings.autoTranslate);
    chrome.storage.sync.set({ autoTranslate: settings.autoTranslate });
    if (settings.autoTranslate) {
      armObserver();            // 自動模式：一載入就開始盯動態內容
      autoTranslate();          // 打開就順便翻當前頁，跟 popup 的行為一致
    } else {
      ui.note(t('autoOff'));
    }
  }

  // 面板上的按鈕接回這裡的函式：面板只負責顯示與收指令，翻譯流程還是在這支檔案裡
  ui.init({
    translate: () => {
      translatePage()
        .then((r) => {
          if (!r.ok) ui.error(r.error || t('failed'));
          else if (r.cancelled) ui.done(r.note || t('stopped'));
          else if (r.count === 0) ui.note(r.note || t('noText'));
        })
        .catch((e) => ui.error(e.message));
    },
    stop: () => stopPage(),
    restore: () => {
      const r = restorePage();
      if (!r.count) ui.note(t('nothingToRestore'));
    },
    onLanguage: (lang) => changeLanguage(lang),
    onAutoTranslate: (on) => setAutoTranslate(on)
  });

  // 頁面載入時讀一次設定：開著就自己翻，不用開 popup
  // 注意回呼參數不要也叫 autoTranslate，會把上面的函式名稱蓋掉（這裡踩過一次）
  chrome.storage.sync.get({
    autoTranslate: false,
    targetLang: '繁體中文',
    batchItems: DEFAULT_BATCH_ITEMS,
    batchChars: DEFAULT_BATCH_CHARS,
    concurrency: DEFAULT_CONCURRENCY
  }, (s) => {
    applySettings(s);
    if (settings.autoTranslate) autoTranslate();
  });
}
