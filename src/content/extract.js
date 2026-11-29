// 負責「找出頁面上哪些文字值得翻」，不做翻譯、不改 DOM。
// 抽出來的單位是「文字節點」，不是整個元素——這樣回填時只換文字，
// 連結、粗體、按鈕結構都不會被破壞。
(function () {
  const WT = (window.WT = window.WT || {});

  // 這些標籤裡的文字不是給人讀的（程式碼、表單、媒體），翻了只會壞事
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP',
    'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'CANVAS', 'IFRAME',
    'VIDEO', 'AUDIO', 'MATH'
  ]);

  // 至少含一個「文字」才算句子；純數字、標點、箭頭、emoji 直接跳過
  const LETTER = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
  const CJK = /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
  const LATIN = /[A-Za-z]/;

  function inSkippedTag(el) {
    for (let e = el; e; e = e.parentElement) {
      if (e.tagName && SKIP_TAGS.has(e.tagName)) return true;
    }
    return false;
  }

  function isHidden(el) {
    if (!el) return true;
    if (typeof el.closest === 'function') {
      if (el.closest('[data-wt-ui]')) return true;          // 我們自己的進度條
      if (el.closest('[aria-hidden="true"]')) return true;  // 給螢幕閱讀器隱藏的
      if (el.closest('[contenteditable=""],[contenteditable="true"]')) return true;
    }
    // 沒有排版盒就代表看不到（display:none、被收合的選單、未渲染的區域）
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return true;
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return true;
    return false;
  }

  // 回傳 [{ node, text, lead, trail, ctx }]
  //   text  = 去頭尾空白後的內容（送給模型的就是這個）
  //   lead / trail = 原文前後的空白，回填時要一起放回去，
  //                  否則 "Hello <b>world</b>" 會黏成 "Hellworld"
  //   ctx   = 短句才附的上下文（所在段落），幫助模型判斷語氣
  function collect(root, { targetLang = '', already = new Set() } = {}) {
    const items = [];
    if (!root || typeof document.createTreeWalker !== 'function') return items;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      const raw = node.nodeValue;
      if (!raw) continue;

      const text = raw.trim();
      if (text.length < 2) continue;
      if (already.has(node)) continue;
      if (!LETTER.test(text)) continue;

      const parent = node.parentElement;
      if (!parent) continue;
      if (inSkippedTag(parent) || isHidden(parent)) continue;

      // 目標是中文、這段又只有中文 → 翻了也是原地踏步，省一次成本
      if (targetLang.includes('中') && CJK.test(text) && !LATIN.test(text)) continue;

      const at = raw.indexOf(text);
      const lead = raw.slice(0, at);
      const trail = raw.slice(at + text.length);

      let ctx = '';
      if (text.length < 40 && typeof parent.closest === 'function') {
        const box = parent.closest('p,li,h1,h2,h3,h4,h5,h6,td,th,dd,dt,blockquote,figcaption,summary,label,button');
        if (box) {
          const t = (box.textContent || '').trim().replace(/\s+/g, ' ');
          if (t && t !== text) ctx = t.slice(0, 200);
        }
      }

      items.push({ node, text, lead, trail, ctx });
    }
    return items;
  }

  // 一批太少浪費請求次數，一批太多容易超時或讓模型漏項
  function buildBatches(items, { maxItems = 20, maxChars = 1800 } = {}) {
    const batches = [];
    let cur = [];
    let chars = 0;

    for (const it of items) {
      const len = it.text.length;
      if (cur.length && (cur.length >= maxItems || chars + len > maxChars)) {
        batches.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(it);
      chars += len;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  WT.collect = collect;
  WT.buildBatches = buildBatches;
})();
