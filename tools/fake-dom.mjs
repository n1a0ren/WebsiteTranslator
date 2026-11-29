// 測試用的極簡 DOM：只實作 content script 真的會用到的那些部分。
// 目的不是模擬瀏覽器，而是讓我們能在 Node 裡跑「抽取 → 翻譯 → 回填 → 還原」這條流程。

let seq = 0;

export function T(value) {
  return { nodeType: 3, nodeValue: value, parentElement: null, isConnected: true, _id: ++seq };
}

export function E(tag, children = [], attrs = {}) {
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    children,
    attrs,
    parentElement: null,
    isConnected: true,
    get textContent() {
      return this.children.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    closest(sel) {
      const parts = sel.split(',').map((s) => s.trim());
      for (let n = this; n && n.nodeType === 1; n = n.parentElement) {
        for (const p of parts) {
          if (p.startsWith('[')) {
            const m = p.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
            if (!m) continue;
            const cur = n.attrs[m[1]];
            if (cur === undefined) continue;
            if (m[2] === undefined || cur === m[2]) return n;
          } else if (n.tagName === p.toUpperCase()) {
            return n;
          }
        }
      }
      return null;
    },
    getClientRects() {
      for (let n = this; n; n = n.parentElement) {
        if (n.attrs && n.attrs.display === 'none') return [];
      }
      return [{}];
    }
  };
  for (const c of children) c.parentElement = node;
  return node;
}

function walker(root) {
  const stack = [root];
  return {
    nextNode() {
      while (stack.length) {
        const n = stack.pop();
        if (n.nodeType === 3) return n;
        const kids = n.children || [];
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
      return null;
    }
  };
}

export function makeDocument(body) {
  return {
    body,
    documentElement: body,
    createTreeWalker(root) { return walker(root); }
  };
}

export const computedStyle = (el) => ({
  display: (el.attrs && el.attrs.display) || 'block',
  visibility: (el.attrs && el.attrs.visibility) || 'visible',
  opacity: (el.attrs && el.attrs.opacity) || '1'
});
