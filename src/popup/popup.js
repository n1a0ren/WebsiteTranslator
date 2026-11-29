const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  baseURL: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  targetLang: '繁體中文',
  batchItems: 20,
  batchChars: 1800,
  concurrency: 3
};

// 跟 content script 的 clampInt 用同一組範圍。兩邊不一致的話，
// popup 顯示 999 段、背景實際上只送 20 段，會很難查。
const RANGES = {
  batchItems: [5, 50],
  batchChars: [300, 4000],
  concurrency: [1, 5]
};

// 使用者可能亂填（0、負數、9999）；這裡直接夾回範圍並改寫輸入框，
// 讓他看到的數字就是實際會用的數字
function clampNumber(id, fallback) {
  const [min, max] = RANGES[id];
  const n = Math.round(Number($(id).value));
  const v = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  $(id).value = v;
  return v;
}

function setStatus(text) {
  $('status').textContent = text;
}

// popup 每次打開都會重新執行這個檔案，所以先把已存的設定填回表單
async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');
  $('baseURL').value = s.baseURL;
  $('model').value = s.model;
  $('targetLang').value = s.targetLang;
  $('batchItems').value = s.batchItems;
  $('batchChars').value = s.batchChars;
  $('concurrency').value = s.concurrency;
  $('apiKey').value = apiKey;
}

$('save').addEventListener('click', async () => {
  // 非機密的設定放 sync（可跨電腦同步），金鑰只放 local
  await chrome.storage.sync.set({
    baseURL: $('baseURL').value.trim(),
    model: $('model').value.trim(),
    targetLang: $('targetLang').value,
    batchItems: clampNumber('batchItems', DEFAULTS.batchItems),
    batchChars: clampNumber('batchChars', DEFAULTS.batchChars),
    concurrency: clampNumber('concurrency', DEFAULTS.concurrency)
  });
  await chrome.storage.local.set({ apiKey: $('apiKey').value.trim() });
  setStatus('已儲存');
});

$('test').addEventListener('click', async () => {
  setStatus('測試中…');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'WT_TEST' });
    if (res.ok) {
      setStatus(`連線成功（${res.latency} ms）\n模型回覆：${res.text}`);
    } else {
      setStatus('失敗：' + res.error);
    }
  } catch (e) {
    setStatus('失敗：' + e.message);
  }
});

// ---------- 以下開始碰網頁本體 ----------

// popup 只管「目前是哪個分頁」，實際工作交給該分頁的 content script
async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) throw new Error('找不到目前的分頁');
  return tab.id;
}

async function sendToPage(msg) {
  const tabId = await activeTabId();
  try {
    const res = await chrome.tabs.sendMessage(tabId, msg);
    if (!res) throw new Error('頁面沒有回應');
    return res;
  } catch (e) {
    throw new Error(
      '這一頁無法操作（' + e.message + '）。\n' +
      '請確認：這是普通網頁，不是 edge:// 或擴充功能頁；' +
      '改過程式後要重新載入擴充功能，並重新整理這個頁面。'
    );
  }
}

$('translate').addEventListener('click', async () => {
  setStatus('翻譯中…（翻譯在網頁裡進行，關掉這個面板也不會中斷）');
  startStatusPolling();
  try {
    const res = await sendToPage({ type: 'WT_TRANSLATE_PAGE' });
    if (res.cancelled) setStatus('已停止翻譯');
    else if (res.ok) {
      const hit = res.cached ? `（${res.cached} 段來自快取，沒花錢）` : '';
      setStatus(res.count ? `完成：翻譯了 ${res.count} 段${hit}` : (res.note || '沒有需要翻譯的內容'));
      loadCacheInfo();
    } else {
      setStatus('失敗：' + res.error);
    }
  } catch (e) {
    setStatus('失敗：' + e.message);
  }
});

$('restore').addEventListener('click', async () => {
  try {
    const res = await sendToPage({ type: 'WT_RESTORE_PAGE' });
    setStatus(res.count ? `已還原 ${res.count} 段` : '目前沒有翻譯過的內容');
  } catch (e) {
    setStatus('失敗：' + e.message);
  }
});

// 停止：已經翻好的留著，只是不再繼續往下翻
$('stop').addEventListener('click', async () => {
  setStatus('正在停止…');
  try {
    const res = await sendToPage({ type: 'WT_STOP_PAGE' });
    setStatus(res.wasRunning ? `已停止（已翻好的 ${res.count} 段保留）` : '目前沒有在翻譯');
  } catch (e) {
    setStatus('失敗：' + e.message);
  }
});

// popup 關掉就結束了，所以翻譯進度放在網頁裡；每次打開 popup 問一下跑到哪
let statusTimer = 0;
let wasRunning = false;
let statusMisses = 0;

async function refreshStatus() {
  let res;
  try {
    res = await sendToPage({ type: 'WT_STATUS' });
    statusMisses = 0;
  } catch (e) {
    // 這一頁沒有 content script（edge://、擴充功能頁、剛載入還沒注入）。
    // 連續三次都問不到就停止輪詢，免得每分鐘丟一堆錯誤。
    if (++statusMisses >= 3) stopStatusPolling();
    return;
  }

  if (res.running) {
    wasRunning = true;
    setStatus(`翻譯中 ${res.done}/${res.total}…（可按「停止」，已翻好的會保留）`);
    return;
  }

  if (wasRunning && $('status').textContent.startsWith('翻譯中')) setStatus('翻譯結束');
  wasRunning = false;
  stopStatusPolling();   // 沒在翻就不用每秒問了
}

function stopStatusPolling() {
  if (!statusTimer) return;
  clearInterval(statusTimer);
  statusTimer = 0;
}

// 開始翻譯時才需要輪詢：popup 關掉後進度只存在網頁裡，重新打開時再問一次
function startStatusPolling() {
  if (!statusTimer) statusTimer = setInterval(refreshStatus, 1000);
  refreshStatus();
}

// ---------- 自動翻譯開關 ----------

// 開關旁邊的「開啟／關閉」：跟面板一樣，狀態一眼看得出來
function paintAuto(on) {
  const el = $('autoState');
  if (!el) return;
  el.textContent = on ? '開啟' : '關閉';
  el.style.color = on ? '#1a9d5a' : '#8a9099';
}

async function loadAuto() {
  const { autoTranslate } = await chrome.storage.sync.get({ autoTranslate: false });
  $('autoTranslate').checked = !!autoTranslate;
  paintAuto(!!autoTranslate);
}

$('autoTranslate').addEventListener('change', async () => {
  const on = $('autoTranslate').checked;
  paintAuto(on);
  await chrome.storage.sync.set({ autoTranslate: on });

  if (!on) {
    // 只停止「以後自動翻」，目前頁面維持翻譯後的樣子，要回復請按「還原」
    setStatus('已關閉自動翻譯');
    return;
  }

  // 剛打開時，目前這一頁也順便翻一下，才不會看起來像沒反應
  setStatus('已開啟自動翻譯');
  startStatusPolling();
  const WARN = '（注意：之後每開一頁都會呼叫 API；翻過的段落有快取，不會重複花錢）';
  try {
    const res = await sendToPage({ type: 'WT_TRANSLATE_PAGE' });
    if (res.ok && res.count) setStatus('已開啟自動翻譯，並翻譯了這一頁' + WARN);
    else if (res.ok) setStatus('已開啟自動翻譯' + WARN);
    else setStatus('已開啟自動翻譯。這一頁沒翻：' + res.error);
  } catch (e) {
    // 在 edge:// 或擴充功能頁上叫不到 content script，這不算錯誤
    setStatus('已開啟自動翻譯（這一頁無法翻譯，切到一般網頁就會自動翻）' + WARN);
  }
});

// ---------- 頁面小球 ----------

// 小球是 content script 畫在網頁上的；它自己會讀這兩個值。
// 這裡只負責「顯示目前狀態」與「重新叫出來」。
async function loadBallState() {
  const { ballHidden } = await chrome.storage.local.get({ ballHidden: false });
  $('ballState').textContent = ballHidden ? '頁面小球：已隱藏' : '頁面小球：顯示中';
  $('showBall').disabled = !ballHidden;
}

$('showBall').addEventListener('click', async () => {
  // 設成 false 後，所有已開分頁的 content script 會透過 storage.onChanged 立刻把小球畫回來
  await chrome.storage.local.set({ ballHidden: false });
  loadBallState();
  setStatus('已顯示頁面小球');
});

// ---------- 快取 ----------

function formatMB(bytes) {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  if (mb < 0.1) return '不到 0.1 MB';
  return `約 ${mb.toFixed(1)} MB`;
}

async function loadCacheInfo() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'WT_CACHE_STATS' });
    if (res && res.ok) {
      if (!res.count) {
        $('cacheInfo').textContent = '快取是空的';
      } else {
        const limit = res.limit ? `，上限 ${formatMB(res.limit)}` : '';
        $('cacheInfo').textContent =
          `快取 ${res.count} 段譯文・${formatMB(res.bytes)}${limit}（同樣的內容不會再花錢）`;
      }
    }
  } catch (e) {
    $('cacheInfo').textContent = '';
  }
}

$('clearCache').addEventListener('click', async () => {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'WT_CACHE_CLEAR' });
    $('cacheInfo').textContent = res && res.ok ? `已清除 ${res.removed} 筆快取` : '清除失敗';
  } catch (e) {
    $('cacheInfo').textContent = '清除失敗：' + e.message;
  }
});

load();
loadAuto();
loadBallState();
loadCacheInfo();

// 打開 popup 時問一次：如果這一頁還在翻譯，就顯示目前進度
startStatusPolling();