// 頁面右下角的浮動小球（Shadow DOM）：不開 popup 也能翻譯、停止、還原、換語言。
//
// 為什麼要用 Shadow DOM：頁面的 CSS 選不到 shadow 樹裡的東西，我們的面板也不會
// 把頁面樣式搞壞——這是「在別人的網站上放 UI」最乾淨的做法。
// 面板裡的文字因為在 shadow 樹裡，本來就不會被 TreeWalker 抽到，不會自己翻自己。
window.WT = window.WT || {};
(function (WT) {
  const LANGS = ['繁體中文', '简体中文', 'English', '日本語', '한국어'];

  // 介面文字跟著「目標語言」走：你要日文，按鈕和訊息就是日文。
  // 這五種語言就是 popup 下拉選單裡的全部選項，對不到就用繁中。
  const CODES = {
    '繁體中文': 'zhHant',
    '简体中文': 'zhHans',
    'English': 'en',
    '日本語': 'ja',
    '한국어': 'ko'
  };

  const STRINGS = {
    zhHant: {
      brand: 'AI 翻譯',
      idle: '按「翻譯」開始',
      preparing: '準備翻譯…',
      progress: '翻譯中 {done}/{total}（{pct}%）',
      btnTranslate: '翻譯',
      btnStop: '停止',
      btnRestore: '還原',
      hideBall: '隱藏小球',
      close: '關閉',
      pickLang: '目標語言',
      auto: '自動翻譯',
      autoOn: '已開啟自動翻譯',
      autoOff: '已關閉自動翻譯',
      stateOn: '開啟',
      stateOff: '關閉',
      done: '已翻譯 {n} 段',
      doneCached: '，{c} 段來自快取',
      doneFailed: '，{f} 段失敗',
      stopped: '已停止（已翻好的保留）',
      already: '這一頁已經翻譯過了',
      queued: '正在翻譯中，請稍候',
      noText: '沒有找到可翻譯的文字',
      emptyPage: '這一頁還沒有內容，稍後再試',
      failed: '翻譯失敗',
      nothingToRestore: '這一頁沒有翻譯過的內容',
      newContent: '有 {n} 段新內容，按「翻譯」補上',
      langChanged: '目標語言改為「{lang}」\n按「還原」再按「翻譯」才會用新語言重翻',
      langSet: '目標語言：{lang}\n按「翻譯」開始',
      chipIdle: '譯'
    },
    zhHans: {
      brand: 'AI 翻译',
      idle: '按「翻译」开始',
      preparing: '准备翻译…',
      progress: '翻译中 {done}/{total}（{pct}%）',
      btnTranslate: '翻译',
      btnStop: '停止',
      btnRestore: '还原',
      hideBall: '隐藏小球',
      close: '关闭',
      pickLang: '目标语言',
      auto: '自动翻译',
      autoOn: '已开启自动翻译',
      autoOff: '已关闭自动翻译',
      stateOn: '开启',
      stateOff: '关闭',
      done: '已翻译 {n} 段',
      doneCached: '，{c} 段来自缓存',
      doneFailed: '，{f} 段失败',
      stopped: '已停止（已翻好的保留）',
      already: '这一页已经翻译过了',
      queued: '正在翻译中，请稍候',
      noText: '没有找到可翻译的文字',
      emptyPage: '这一页还没有内容，请稍后再试',
      failed: '翻译失败',
      nothingToRestore: '这一页没有翻译过的内容',
      newContent: '有 {n} 段新内容，按「翻译」补上',
      langChanged: '目标语言改为「{lang}」\n按「还原」再按「翻译」才会用新语言重翻',
      langSet: '目标语言：{lang}\n按「翻译」开始',
      chipIdle: '译'
    },
    en: {
      brand: 'AI Translate',
      idle: 'Press "Translate" to start',
      preparing: 'Preparing…',
      progress: 'Translating {done}/{total} ({pct}%)',
      btnTranslate: 'Translate',
      btnStop: 'Stop',
      btnRestore: 'Restore',
      hideBall: 'Hide ball',
      close: 'Close',
      pickLang: 'Target language',
      auto: 'Auto-translate',
      autoOn: 'Auto-translate turned on',
      autoOff: 'Auto-translate turned off',
      stateOn: 'On',
      stateOff: 'Off',
      done: 'Translated {n} segments',
      doneCached: ', {c} from cache',
      doneFailed: ', {f} failed',
      stopped: 'Stopped (translated parts kept)',
      already: 'This page is already translated',
      queued: 'A translation is already running, please wait',
      noText: 'No text found to translate',
      emptyPage: 'This page has no content yet, try again later',
      failed: 'Translation failed',
      nothingToRestore: 'Nothing to restore on this page',
      newContent: '{n} new passages loaded — press Translate to add them',
      langChanged: 'Target language changed to "{lang}"\nPress Restore, then Translate, to redo it',
      langSet: 'Target language: {lang}\nPress Translate to start',
      chipIdle: 'A'
    },
    ja: {
      brand: 'AI 翻訳',
      idle: '「翻訳」を押して開始',
      preparing: '準備中…',
      progress: '翻訳中 {done}/{total}（{pct}%）',
      btnTranslate: '翻訳',
      btnStop: '停止',
      btnRestore: '元に戻す',
      hideBall: 'ボールを隠す',
      close: '閉じる',
      pickLang: '翻訳先の言語',
      auto: '自動翻訳',
      autoOn: '自動翻訳をオンにしました',
      autoOff: '自動翻訳をオフにしました',
      stateOn: 'オン',
      stateOff: 'オフ',
      done: '{n} 件を翻訳しました',
      doneCached: '、{c} 件はキャッシュ',
      doneFailed: '、{f} 件失敗',
      stopped: '停止しました（翻訳済みは保持）',
      already: 'このページは翻訳済みです',
      queued: '翻訳中です。しばらくお待ちください',
      noText: '翻訳できるテキストが見つかりません',
      emptyPage: 'このページはまだ内容がありません',
      failed: '翻訳に失敗しました',
      nothingToRestore: 'このページに戻せる翻訳はありません',
      newContent: '新しい文章が {n} 件あります。「翻訳」を押してください',
      langChanged: '翻訳先を「{lang}」に変更しました\n「元に戻す」→「翻訳」でやり直せます',
      langSet: '翻訳先：{lang}\n「翻訳」を押して開始',
      chipIdle: 'あ'
    },
    ko: {
      brand: 'AI 번역',
      idle: '"번역"을 눌러 시작하세요',
      preparing: '준비 중…',
      progress: '번역 중 {done}/{total} ({pct}%)',
      btnTranslate: '번역',
      btnStop: '중지',
      btnRestore: '복원',
      hideBall: '공 숨기기',
      close: '닫기',
      pickLang: '대상 언어',
      auto: '자동 번역',
      autoOn: '자동 번역을 켰습니다',
      autoOff: '자동 번역을 껐습니다',
      stateOn: '켜짐',
      stateOff: '꺼짐',
      done: '{n}개 문단 번역 완료',
      doneCached: ', {c}개는 캐시에서',
      doneFailed: ', {f}개 실패',
      stopped: '중지됨 (번역된 부분 유지)',
      already: '이 페이지는 이미 번역되었습니다',
      queued: '이미 번역 중입니다. 잠시 기다려 주세요',
      noText: '번역할 텍스트를 찾지 못했습니다',
      emptyPage: '이 페이지에는 아직 내용이 없습니다',
      failed: '번역 실패',
      nothingToRestore: '되돌릴 번역이 없습니다',
      newContent: '새 문장이 {n}개 있습니다. "번역"을 누르세요',
      langChanged: '대상 언어를 "{lang}"(으)로 변경했습니다\n"복원" 후 "번역"을 눌러 다시 번역하세요',
      langSet: '대상 언어: {lang}\n"번역"을 눌러 시작',
      chipIdle: '가'
    }
  };

  let langKey = 'zhHant';

  // WT.t('done', { n: 12 }) → 「已翻譯 12 段」
  // 沒帶到對應語言（以後加了新語言但還沒翻譯）就退回繁中，而不是顯示英文 key
  WT.t = function (key, vars) {
    const dict = STRINGS[langKey] || STRINGS.zhHant;
    const text = dict[key] ?? STRINGS.zhHant[key] ?? key;
    return String(text).replace(/\{(\w+)\}/g, (m, k) =>
      (vars && k in vars ? String(vars[k]) : m));
  };

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .chip { position: absolute; left: 0; top: 0; display: flex; align-items: center;
            justify-content: center; width: 46px; height: 46px; padding: 0 2px;
            border: 0; border-radius: 23px; background: #d9473f; color: #fff;
            font: 600 13px/1 system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.22);
            cursor: grab; user-select: none; touch-action: none; }
    /* 自動翻譯開＝綠、關（預設）＝紅，一眼看得出現在是哪種模式 */
    :host(.auto) .chip { background: #1a9d5a; }
    .chip:active { cursor: grabbing; }
    :host(.open) .chip { display: none; }
    .panel { position: absolute; left: 0; top: 0; display: none; width: 244px;
             background: #fff; color: #222; border-radius: 12px;
             box-shadow: 0 8px 28px rgba(0,0,0,.18);
             font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft JhengHei", sans-serif;
             overflow: hidden; }
    :host(.open) .panel { display: block; }
    .head { display: flex; align-items: center; gap: 7px; padding: 9px 11px;
            background: #f5f6f8; border-bottom: 1px solid #e7e9ec; cursor: grab;
            user-select: none; touch-action: none; }
    .head:active { cursor: grabbing; }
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
    /* 自動翻譯開關：紅＝關、綠＝開，跟右下角小球同色 */
    .auto { display: flex; align-items: center; justify-content: space-between; gap: 8px;
            margin: 0 0 8px; color: #333; cursor: pointer; user-select: none; }
    .auto-right { display: flex; align-items: center; gap: 7px; }
    .auto-state { font-size: 11px; color: #8a9099; }
    .auto-state.on { color: #1a9d5a; font-weight: 600; }
    .auto-in { -webkit-appearance: none; appearance: none; flex: none; width: 34px; height: 20px;
               margin: 0; border-radius: 10px; background: #d9473f; position: relative;
               cursor: pointer; transition: background .15s; }
    .auto-in::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
                      border-radius: 50%; background: #fff; transition: left .15s; }
    .auto-in:checked { background: #1a9d5a; }
    .auto-in:checked::after { left: 16px; }
    .row { display: flex; gap: 6px; margin-top: 9px; }
    button.act { flex: 1; padding: 6px 4px; border: 1px solid #d6dae0; background: #fff;
                 border-radius: 7px; cursor: pointer; font: inherit; color: #222; }
    button.act.primary { background: #2b7de9; border-color: #2b7de9; color: #fff; font-weight: 600; }
    button.act:disabled { opacity: .45; cursor: default; }
    .foot { margin-top: 8px; }
    .foot-btn { width: 100%; color: #8a5a00; border-color: #e8d9b8; background: #fffaf0; }
    .foot-btn:hover { background: #fff2d9; }
  `;

  const HTML = `
    <button class="chip" data-act="expand" title="AI 翻譯">譯</button>
    <div class="panel">
      <div class="head" data-drag="panel">
        <span class="dot"></span>
        <span class="title"></span>
        <button class="icon" data-act="collapse" title="關閉">✕</button>
      </div>
      <div class="body">
        <div class="msg"></div>
        <div class="bar"><i></i></div>
        <label class="auto">
          <span class="auto-txt"></span>
          <span class="auto-right">
            <span class="auto-state"></span>
            <input type="checkbox" class="auto-in" />
          </span>
        </label>
        <select data-act="lang" title="目標語言">
          ${LANGS.map((l) => `<option>${l}</option>`).join('')}
        </select>
        <div class="row">
          <button class="act primary" data-act="translate">翻譯</button>
          <button class="act" data-act="stop" disabled>停止</button>
          <button class="act" data-act="restore">還原</button>
        </div>
        <div class="foot">
          <button class="act foot-btn" data-act="hideBall">隱藏小球</button>
        </div>
      </div>
    </div>
  `;

  const CHIP_W = 46;
  const CHIP_H = 46;

  let host = null;
  let el = {};
  let handlers = {};
  let open = false;
  let hidden = false;
  let pos = { left: null, top: null };   // null = 預設停在右下角
  let collapseTimer = 0;
  let userCollapsed = false;             // 使用者自己收起來的，就不要每一批都幫他打開
  let autoOn = false;                    // 自動翻譯狀態：決定小球是綠色還是紅色
  let dragging = null;
  let dragEndAt = 0;                     // 最近一次「真的拖動」結束的時間，用來吃掉緊接而來的 click

  // ── 位置 ──────────────────────────────────────────

  function viewport() {
    return {
      w: window.innerWidth || 1024,
      h: window.innerHeight || 768
    };
  }

  function clamp(v, min, max) {
    return Math.min(Math.max(min, v), Math.max(min, max));
  }

  // 小球的位置：只保證「整顆小球在畫面內」，被拖到一半跑出螢幕才不會找不回來。
  // 沒拖過的話預設停在左下角（不擋閱讀起點，也不壓在常見的浮動元件上）。
  function chipPos() {
    const { w, h } = viewport();
    const left = pos.left == null ? 16 : pos.left;
    const top = pos.top == null ? h - CHIP_H - 16 : pos.top;
    return {
      left: Math.round(clamp(left, 8, w - CHIP_W - 8)),
      top: Math.round(clamp(top, 8, h - CHIP_H - 8))
    };
  }

  // 面板比小球大，打開時要另外夾一次，否則貼在右邊的小球一展開就爆出畫面
  function panelPos() {
    const { w, h } = viewport();
    const p = chipPos();
    const pw = el.panel ? (el.panel.offsetWidth || 244) : 244;
    const ph = el.panel ? (el.panel.offsetHeight || 210) : 210;
    return {
      left: Math.round(clamp(p.left, 8, w - pw - 8)),
      top: Math.round(clamp(p.top, 8, h - ph - 8))
    };
  }

  function applyPos() {
    if (!host) return;
    const p = chipPos();
    el.chip.style.left = `${p.left}px`;
    el.chip.style.top = `${p.top}px`;
    if (open) {
      const q = panelPos();
      el.panel.style.left = `${q.left}px`;
      el.panel.style.top = `${q.top}px`;
    }
  }

  function savePos() {
    try {
      chrome.storage.local.set({ ballPos: { left: pos.left, top: pos.top } });
    } catch (e) { /* 存不了就只是下次回到預設位置 */ }
  }

  // ── 建立與銷毀 ────────────────────────────────────

  function renderTexts() {
    if (!host) return;
    el.title.textContent = WT.t('brand');
    el.translate.textContent = WT.t('btnTranslate');
    el.stop.textContent = WT.t('btnStop');
    el.restore.textContent = WT.t('btnRestore');
    el.lang.title = WT.t('pickLang');
    el.autoTxt.textContent = WT.t('auto');
    applyAutoState();
    el.collapse.title = WT.t('close');
    // 底部那條「隱藏小球」是唯一的隱藏入口（放這裡才不會像以前一樣手一滑就點到）
    el.hide.textContent = WT.t('hideBall');
    el.hide.title = WT.t('hideBall');
    el.chip.title = WT.t('brand');
    el.chip.textContent = WT.t('chipIdle');
    // 只有還沒講過話時才填預設提示；否則換語言會把剛顯示的狀態洗掉
    if (!el.msg.textContent.trim()) el.msg.textContent = WT.t('idle');
  }

  // 開關旁邊那兩個字：開＝綠「開啟」、關＝灰「關閉」，五種語言都有
  function applyAutoState() {
    if (!host || !el.autoState) return;
    el.autoState.textContent = autoOn ? WT.t('stateOn') : WT.t('stateOff');
    el.autoState.classList.toggle('on', autoOn);
  }

  function ensure() {
    if (hidden) return false;
    if (host) {
      // SPA 換頁時 body 可能整個被換掉，面板會跟著消失——重新掛回去
      if (!host.isConnected && document.body) document.body.appendChild(host);
      return true;
    }
    if (!document.body) return false;

    host = document.createElement('div');
    host.setAttribute('data-wt-ui', '1');   // extract.js 會跳過這個標記
    host.style.cssText =
      'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>${CSS}</style>${HTML}`;

    el = {
      msg: shadow.querySelector('.msg'),
      bar: shadow.querySelector('.bar i'),
      chip: shadow.querySelector('.chip'),
      head: shadow.querySelector('.head'),
      title: shadow.querySelector('.title'),
      panel: shadow.querySelector('.panel'),
      translate: shadow.querySelector('[data-act="translate"]'),
      stop: shadow.querySelector('[data-act="stop"]'),
      restore: shadow.querySelector('[data-act="restore"]'),
      collapse: shadow.querySelector('[data-act="collapse"]'),
      hide: shadow.querySelector('[data-act="hideBall"]'),
      lang: shadow.querySelector('[data-act="lang"]'),
      auto: shadow.querySelector('.auto-in'),
      autoTxt: shadow.querySelector('.auto-txt'),
      autoState: shadow.querySelector('.auto-state')
    };

    el.lang.value = langOption();
    el.auto.checked = autoOn;
    host.classList.toggle('auto', autoOn);

    shadow.addEventListener('click', (e) => {
      // 剛拖完就放手，瀏覽器還是會補送一個 click；不擋掉的話「拖到別的位置」
      // 會被當成「點一下」而展開面板。
      if (Date.now() - dragEndAt < 400) return;

      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;

      if (act === 'expand') { userCollapsed = false; setOpen(true); return; }
      if (act === 'collapse') { userCollapsed = true; setOpen(false); return; }
      if (act === 'hideBall') { hideBall(); return; }
      // 按下「翻譯」就立刻收成小球：進度會用百分比顯示在小球上，想細看再點開
      if (act === 'translate') {
        userCollapsed = true;
        if (typeof handlers.translate === 'function') handlers.translate();
        setOpen(false);
        return;
      }
      if (typeof handlers[act] === 'function') handlers[act]();
    });

    shadow.addEventListener('change', (e) => {
      if (e.target === el.auto) {
        autoOn = !!el.auto.checked;
        host.classList.toggle('auto', autoOn);
        applyAutoState();
        if (typeof handlers.onAutoTranslate === 'function') handlers.onAutoTranslate(autoOn);
        return;
      }
      if (e.target !== el.lang) return;
      const lang = el.lang.value;
      if (typeof handlers.onLanguage === 'function') handlers.onLanguage(lang);
    });

    // 拖動：小球拖自己、面板拖標題列；按鈕上按下不算拖動
    el.chip.addEventListener('pointerdown', (e) => startDrag(e, 'chip'));
    el.head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      startDrag(e, 'panel');
    });

    // 頁面自己的點擊／鍵盤處理器不要吃到我們的操作
    for (const type of ['click', 'mousedown', 'keydown']) {
      shadow.addEventListener(type, (e) => e.stopPropagation());
    }

    renderTexts();
    applyPos();               // 先擺好位置再掛上去，避免第一格畫面閃在左上角
    host.classList.remove('open');
    document.body.appendChild(host);
    window.addEventListener('resize', applyPos);
    return true;
  }

  // 語言下拉的選項值（我們只存顯示字串，跟 popup 保持一致）
  function langOption() {
    return LANGS.find((l) => CODES[l] === langKey) || '繁體中文';
  }

  function destroy() {
    if (host && host.isConnected) host.remove();
    host = null;
    el = {};
    open = false;
  }

  function setOpen(v) {
    if (!ensure()) return;
    open = v;
    host.classList.toggle('open', v);
    if (v) {
      clearTimeout(collapseTimer);
      applyPos();   // 面板現在才量得到高度，夾一次，免得展開後跑出畫面
    }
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

  // ── 拖動 ──────────────────────────────────────────

  function startDrag(e, who) {
    if (e.button !== undefined && e.button !== 0) return;
    const base = who === 'chip'
      ? chipPos()
      : { left: el.panel.offsetLeft, top: el.panel.offsetTop };

    dragging = {
      who,
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      baseLeft: base.left,
      baseTop: base.top,
      moved: false,
      left: base.left,
      top: base.top
    };

    e.preventDefault();
    window.addEventListener('pointermove', onDragMove, true);
    window.addEventListener('pointerup', onDragEnd, true);
    window.addEventListener('pointercancel', onDragEnd, true);
  }

  function onDragMove(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;

    // 手抖幾像素不算拖動，不然「點一下展開」會變成「拖到別的地方」
    if (!dragging.moved) {
      if (Math.abs(dx) + Math.abs(dy) < 5) return;
      dragging.moved = true;
    }

    const { w, h } = viewport();
    const target = dragging.who === 'chip' ? el.chip : el.panel;
    const tw = dragging.who === 'chip' ? CHIP_W : (el.panel.offsetWidth || 244);
    const th = dragging.who === 'chip' ? CHIP_H : (el.panel.offsetHeight || 210);

    dragging.left = Math.round(clamp(dragging.baseLeft + dx, 8, w - tw - 8));
    dragging.top = Math.round(clamp(dragging.baseTop + dy, 8, h - th - 8));

    target.style.left = `${dragging.left}px`;
    target.style.top = `${dragging.top}px`;
  }

  function onDragEnd(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    window.removeEventListener('pointermove', onDragMove, true);
    window.removeEventListener('pointerup', onDragEnd, true);
    window.removeEventListener('pointercancel', onDragEnd, true);

    const d = dragging;
    dragging = null;

    if (!d.moved) {
      // 只是點一下：小球 → 展開面板
      if (d.who === 'chip') { userCollapsed = false; setOpen(true); }
      return;
    }

    // 真的拖動過：記下時間，讓緊接著的 click 事件被忽略（否則一放手就展開）
    dragEndAt = Date.now();

    // 記住位置：下次開任何網頁都停在你放的地方
    pos = { left: d.left, top: d.top };
    savePos();
    if (host && d.who === 'panel') {
      // 拖的是面板：收起來時小球也要出現在同一個角落
      el.chip.style.left = `${d.left}px`;
      el.chip.style.top = `${d.top}px`;
    }
  }

  function hideBall() {
    hidden = true;
    try { chrome.storage.local.set({ ballHidden: true }); } catch (e) { /* 忽略 */ }
    destroy();
  }

  WT.ui = {
    // main.js 啟動時把自己的函式交進來，面板上的按鈕才知道要叫誰
    init(h) {
      handlers = h || {};
      try {
        chrome.storage.local.get({ ballPos: null, ballHidden: false }, (s) => {
          pos = s.ballPos || { left: null, top: null };
          hidden = !!s.ballHidden;
          if (!hidden) ensure();     // 預設就常駐在右下角，不用等 popup
        });
      } catch (e) {
        ensure();
      }
    },

    setLanguage(l) {
      if (!l) return;
      langKey = CODES[l] || 'zhHant';
      if (!host) return;
      el.lang.value = langOption();
      renderTexts();
    },

    // 小球顏色＝自動翻譯狀態：綠＝開、紅＝關（預設）
    setAuto(on) {
      autoOn = !!on;
      if (!host) return;
      el.auto.checked = autoOn;
      host.classList.toggle('auto', autoOn);
      applyAutoState();
    },

    // 開始／進行中的進度。total 用「批數」算，使用者看到的是「第幾批」。
    progress(done, total) {
      if (!ensure()) return;
      if (done === 0) {
        setBar(0);
        setMsg(WT.t('preparing'));
        // 使用者剛自己按下「翻譯」把面板收起，就不要再幫他彈開
        if (!userCollapsed) setOpen(true);
      } else if (!userCollapsed) {
        setOpen(true);
      }
      setStatus('running');
      setRunning(true);

      const pct = total ? Math.round((done / total) * 100) : 0;
      setMsg(WT.t('progress', { done, total, pct }));
      setBar(total ? done / total : 0);
      el.chip.textContent = `${pct}%`;
    },

    done(text) {
      if (!ensure()) return;
      setStatus('ok');
      setRunning(false);
      setMsg(text || WT.t('done', { n: 0 }));
      setBar(1);
      el.chip.textContent = '✓';
      clearTimeout(collapseTimer);
      collapseTimer = setTimeout(() => setOpen(false), 6000);
    },

    error(text) {
      if (!ensure()) return;
      setStatus('err');
      setRunning(false);
      setMsg(text || WT.t('failed'));
      el.chip.textContent = '!';
      setOpen(true);
    },

    // 不改變狀態的小提示（例如「目標語言改好了，要重翻請按還原再翻」）
    note(text) {
      setMsg(text);
    },

    // 需要使用者真的看到的提示（例如「有 3 段新內容」）：跟 note 不同，它會把面板打開。
    // 使用者剛按完翻譯時面板是收起來的，只寫進訊息等於沒人看到。
    hint(text) {
      if (!ensure()) return;
      setMsg(text);
      setOpen(true);
    },

    // 收成小圓球，但不會消失——不然就沒辦法再打開了
    hide() {
      if (!ensure()) return;
      setOpen(false);
      el.chip.textContent = WT.t('chipIdle');
      setStatus('');
    },

    show() {
      userCollapsed = false;
      setOpen(true);
    },

    hideBall,
    showBall() {
      hidden = false;
      try { chrome.storage.local.set({ ballHidden: false }); } catch (e) { /* 忽略 */ }
      ensure();
    },
    isHidden() {
      return hidden;
    }
  };

  // 在 popup 按「顯示小球」時，所有已開的分頁也要立刻回來（不只重新整理後的那頁）
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.ballHidden) return;
      if (changes.ballHidden.newValue) {
        hidden = true;
        destroy();
      } else {
        hidden = false;
        ensure();
      }
    });
  } catch (e) { /* 沒有 storage 權限時就只是不能記住隱藏狀態 */ }
})(window.WT = window.WT || {});
