// 頁面內的浮動面板（Shadow DOM）：不開 popup 也能翻譯、停止、還原、換語言。
//
// 為什麼要用 Shadow DOM：頁面的 CSS 選不到 shadow 樹裡的東西，我們的面板也不會
// 把頁面樣式搞壞——這是「在別人的網站上放 UI」最乾淨的做法。
// 面板裡的文字因為在 shadow 樹裡，本來就不會被 TreeWalker 抽到，不會自己翻自己。
window.WT = window.WT || {};
(function (WT) {
  const LANGS = ['繁體中文', '简体中文', 'English', '日本語', '한국어'];

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel { width: 244px; background: #fff; color: #222; border-radius: 12px;
             box-shadow: 0 8px 28px rgba(0,0,0,.18);
             font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft JhengHei", sans-serif;
             display: none; overflow: hidden; }
    :host(.open) .panel { display: block; }
    .head { display: flex; align-items: center; gap: 7px; padding: 9px 11px;
            background: #f5f6f8; border-bottom: 1px solid #e7e9ec; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #9aa3ad; flex: none; }
    :host(.running) .dot { background: #2b7de9; }
    :host(.ok) .dot { background: #1a9d5a; }
    :host(.err) .dot { background: #d9473f; }
    .title { flex: 1; font-weight: 600; font-size: 12px; }
    .icon { border: 0; background: transparent; cursor: pointer; color: #6b7480;
            font-size: 13px; line-height: 1; padding: 2px 4px; }
    .body { padding: 11px; }
    .msg { color: #555; min-height: 38px; white-space: pre-wrap; word-break: break-word; }
    :host(.err) .msg { color: #c0392b; }
    .bar { height: 4px; background: #eceef1; border-radius: 2px; margin: 4px 0 10px; overflow: hidden; }
    .bar i { display: block; height: 100%; width: 0; background: #2b7de9; transition: width .2s ease; }
    select { width: 100%; padding: 5px 6px; border: 1px solid #d6dae0; border-radius: 7px;
             background: #fff; color: #222; font: inherit; }
    .row { display: flex; gap: 6px; margin-top: 9px; }
    button.act { flex: 1; padding: 6px 4px; border: 1px solid #d6dae0; background: #fff;
                 border-radius: 7px; cursor: pointer; font: inherit; color: #222; }
    button.act.primary { background: #2b7de9; border-color: #2b7de9; color: #fff; font-weight: 600; }
    button.act:disabled { opacity: .45; cursor: default; }
    .chip { display: none; align-items: center; justify-content: center;
            min-width: 46px; height: 46px; padding: 0 11px; border: 0; border-radius: 23px;
            background: #2b7de9; color: #fff; font: 600 13px/1 system-ui, sans-serif;
            box-shadow: 0 4px 16px rgba(0,0,0,.22); cursor: pointer; }
    :host(.open) .chip { display: none; }
    :host(:not(.open)) .chip { display: flex; }
  `;

  const HTML = `
    <div class="panel">
      <div class="head">
        <span class="dot"></span>
        <span class="title">AI 翻譯</span>
        <button class="icon" data-act="collapse" title="收合">▾</button>
      </div>
      <div class="body">
        <div class="msg">按「翻譯」開始</div>
        <div class="bar"><i></i></div>
        <select data-act="lang" title="目標語言">
          ${LANGS.map((l) => `<option>${l}</option>`).join('')}
        </select>
        <div class="row">
          <button class="act primary" data-act="translate">翻譯</button>
          <button class="act" data-act="stop" disabled>停止</button>
          <button class="act" data-act="restore">還原</button>
        </div>
      </div>
    </div>
    <button class="chip" data-act="expand" title="AI 翻譯">譯</button>
  `;

  let host = null;
  let el = {};
  let handlers = {};
  let collapseTimer = 0;
  let userCollapsed = false;   // 使用者自己收起來的，就不要每一批都幫他打開
  let lang = '繁體中文';

  // 面板是「需要才建」：沒翻譯過的頁面不會憑空多一個東西擋在角落
  function ensure() {
    if (host) {
      // SPA 換頁時 body 可能整個被換掉，面板會跟著消失——重新掛回去
      if (!host.isConnected && document.body) document.body.appendChild(host);
      return true;
    }
    if (!document.body) return false;

    host = document.createElement('div');
    host.setAttribute('data-wt-ui', '1');   // extract.js 會跳過這個標記
    host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${CSS}</style>${HTML}`;

    el = {
      msg: shadow.querySelector('.msg'),
      bar: shadow.querySelector('.bar i'),
      chip: shadow.querySelector('.chip'),
      translate: shadow.querySelector('[data-act="translate"]'),
      stop: shadow.querySelector('[data-act="stop"]'),
      restore: shadow.querySelector('[data-act="restore"]'),
      lang: shadow.querySelector('[data-act="lang"]')
    };
    el.lang.value = lang;

    shadow.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;

      if (act === 'collapse') { userCollapsed = true; setOpen(false); return; }
      if (act === 'expand') { userCollapsed = false; setOpen(true); return; }
      if (typeof handlers[act] === 'function') handlers[act]();
    });

    shadow.addEventListener('change', (e) => {
      if (e.target !== el.lang) return;
      lang = el.lang.value;
      if (typeof handlers.onLanguage === 'function') handlers.onLanguage(lang);
    });

    // 頁面自己的點擊／鍵盤處理器不要吃到我們的操作
    for (const type of ['click', 'mousedown', 'keydown']) {
      shadow.addEventListener(type, (e) => e.stopPropagation());
    }

    document.body.appendChild(host);
    setOpen(false);
    return true;
  }

  function setOpen(open) {
    if (!ensure()) return;
    host.classList.toggle('open', open);
    if (open) clearTimeout(collapseTimer);
  }

  function setStatus(kind) {
    if (!ensure()) return;
    host.classList.remove('running', 'ok', 'err');
    if (kind) host.classList.add(kind);
  }

  function setRunning(running) {
    if (!ensure()) return;
    el.translate.disabled = running;
    el.stop.disabled = !running;
  }

  function setMsg(text) {
    if (!ensure()) return;
    el.msg.textContent = text;
  }

  function setBar(ratio) {
    if (!ensure()) return;
    const r = Math.max(0, Math.min(1, ratio));
    el.bar.style.width = `${Math.round(r * 100)}%`;
  }

  WT.ui = {
    // main.js 啟動時把自己的函式交進來，面板上的按鈕才知道要叫誰
    init(h) {
      handlers = h || {};
    },

    setLanguage(l) {
      lang = l || lang;
      if (el.lang) el.lang.value = lang;
    },

    // 開始／進行中的進度。total 用「批數」算，使用者看到的是「第幾批」。
    progress(done, total) {
      if (!ensure()) return;
      if (done === 0) {          // 新的一輪：無條件打開面板
        userCollapsed = false;
        setOpen(true);
        setBar(0);
        setMsg('準備翻譯…');
      } else if (!userCollapsed) {
        setOpen(true);
      }
      setStatus('running');
      setRunning(true);

      const pct = total ? Math.round((done / total) * 100) : 0;
      setMsg(`翻譯中 ${done}/${total}（${pct}%）`);
      setBar(total ? done / total : 0);
      el.chip.textContent = `${pct}%`;
    },

    done(text) {
      if (!ensure()) return;
      setStatus('ok');
      setRunning(false);
      setMsg(text || '完成');
      setBar(1);
      el.chip.textContent = '✓';
      clearTimeout(collapseTimer);
      collapseTimer = setTimeout(() => setOpen(false), 6000);
    },

    error(text) {
      if (!ensure()) return;
      setStatus('err');
      setRunning(false);
      setMsg(text || '發生錯誤');
      el.chip.textContent = '!';
      setOpen(true);
    },

    // 不改變狀態的小提示（例如「目標語言改好了，要重翻請按還原再翻」）
    note(text) {
      setMsg(text);
    },

    // 收成小圓球，但不會消失——不然就沒辦法再打開了
    hide() {
      if (!ensure()) return;
      setOpen(false);
      el.chip.textContent = '譯';
      setStatus('');
    },

    show() {
      userCollapsed = false;
      setOpen(true);
    }
  };
})(window.WT = window.WT || {});
