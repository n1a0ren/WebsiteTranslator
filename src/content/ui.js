// 頁面上的進度提示。刻意做得極簡：M5 會換成 Shadow DOM 的正式面板，
// 現在只需要讓使用者知道「還在跑、跑到哪」。
(function () {
  const WT = (window.WT = window.WT || {});
  let box = null;
  let timer = null;

  function ensure() {
    if (box && box.isConnected) return box;

    box = document.createElement('div');
    box.setAttribute('data-wt-ui', '1');   // 抽取時會跳過帶這個屬性的區域
    box.style.cssText = [
      'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483647',
      'max-width:320px', 'padding:8px 12px', 'border-radius:8px',
      'background:rgba(17,17,17,.88)', 'color:#fff',
      'font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif',
      'box-shadow:0 4px 16px rgba(0,0,0,.25)', 'pointer-events:none'
    ].join(';');
    (document.body || document.documentElement).appendChild(box);
    return box;
  }

  function show(text) {
    const b = ensure();
    b.textContent = text;
    b.style.display = 'block';
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function hideLater(ms) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (box) box.style.display = 'none';
    }, ms);
  }

  WT.ui = {
    progress(done, total) {
      show(`翻譯中… ${done}/${total}`);
    },
    done(text) {
      show(text);
      hideLater(3000);
    },
    error(text) {
      show(text);
      hideLater(6000);
    },
    hide() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (box) box.style.display = 'none';
    }
  };
})();
