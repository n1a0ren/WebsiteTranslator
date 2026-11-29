const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  baseURL: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  targetLang: '繁體中文'
};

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
  $('apiKey').value = apiKey;
}

$('save').addEventListener('click', async () => {
  // 非機密的設定放 sync（可跨電腦同步），金鑰只放 local
  await chrome.storage.sync.set({
    baseURL: $('baseURL').value.trim(),
    model: $('model').value.trim(),
    targetLang: $('targetLang').value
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
  try {
    const res = await sendToPage({ type: 'WT_TRANSLATE_PAGE' });
    if (res.ok) {
      setStatus(res.count ? `完成：翻譯了 ${res.count} 段` : (res.note || '沒有需要翻譯的內容'));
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

load();