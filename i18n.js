// Sprache der Oberfläche. Alle Texte im Code und in der Engine bleiben deutsch; für Englisch
// übersetzt diese Schicht, was angezeigt wird (DOM-Texte, title/placeholder, Canvas-Text, Dialoge)
// über das Wörterbuch lang_en.js. Fehlende Einträge bleiben deutsch; `tools/i18n_extract.js` listet sie.
(function () {
  'use strict';
  const KEY = 'cathsim.lang';
  let lang = 'de';
  try { lang = localStorage.getItem(KEY) === 'en' ? 'en' : 'de'; } catch (e) {}
  const api = window.CathSimLang = {
    lang,
    t: s => s,
    set(l) { try { localStorage.setItem(KEY, l === 'en' ? 'en' : 'de'); } catch (e) {} location.reload(); },
    start
  };
  function bind() {
    document.querySelectorAll('[data-lang]').forEach(b => {
      b.textContent = lang === 'en' ? 'Deutsch' : 'English';
      b.title = lang === 'en' ? 'Sprache: Deutsch' : 'Language: English';
      b.onclick = e => { e.preventDefault(); api.set(lang === 'en' ? 'de' : 'en'); };
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
  if (lang !== 'en') return;
  document.documentElement.lang = 'en';
  document.write('<script src="lang_en.js"><\/script>');

  const NUM = /\d+(?:[.,]\d+)?/g;
  const WORD = /[A-Za-zÄÖÜäöüß]{2}/;
  const dec = n => n.replace(/^(\d+),(\d+)$/, '$1.$2');
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nums = s => (s.match(NUM) || []).map(dec).join('|');

  function start(D) {
    const X = new Map(), RAW = new Map(), TPL = [], FR = [];
    for (const k in D) {
      const v = D[k];
      if (typeof v !== 'string' || v === k) continue;
      if (k.includes('{}')) {
        const parts = k.split('{}');
        if (parts.join('').replace(/[^A-Za-zÄÖÜäöüß]/g, '').length < 3) continue;
        let i = 0;
        const out = v.replace(/\{\}/g, () => '{' + (++i) + '}');
        TPL.push({ re: new RegExp('^' + parts.map(p => esc(p.replace(NUM, '#'))).join('(.*?)') + '$'), raw: out, out: null, n: parts.join('').length, fix: nums(parts.join(' ')) === nums(v.replace(/\{\d*\}/g, ' ')) });
        continue;
      }
      if (nums(k) === nums(v)) {
        const nk = k.replace(NUM, '#');
        X.set(nk, v.replace(NUM, '#'));
        if (nk.length >= 8 && / /.test(nk)) FR.push(nk);
      } else RAW.set(k, v);
    }
    // Überschriften in Großbuchstaben (im Code per toUpperCase oder so geschrieben)
    for (const [k, v] of [...X]) { const u = k.toUpperCase(); if (u !== k && !X.has(u)) X.set(u, v.toUpperCase()); }
    TPL.sort((a, b) => b.n - a.n);
    FR.sort((a, b) => b.length - a.length);
    // Platzhalternummern in Vorlagen bleiben Ziffern; alle anderen Zahlen laufen als # durch
    for (const T of TPL) T.out = T.fix ? T.raw.replace(/\{(\d+)\}|\d+(?:[.,]\d+)?/g, (m, g) => g ? m : '#') : null;

    const cache = new Map();
    const edge = c => !c || !/[A-Za-zÄÖÜäöüß0-9#]/.test(c);

    // s ist bereits zahlenfrei (#); gibt die Übersetzung oder null
    let part = false;   // Treffer nur über ein Textstück: Rest kann deutsch geblieben sein
    function core(s, depth) {
      let r = X.get(s);
      if (r != null) return r;
      if (!WORD.test(s)) return null;
      let m = /^(.*[^\s.:!?…])([.:!?…]+)$/.exec(s);
      if (m && (r = X.get(m[1])) != null) return r + m[2];
      m = /^(#[.)]\s+|[^A-Za-zÄÖÜäöüß#]+\s*)(.+)$/.exec(s);
      if (m && depth < 3 && (r = core(m[2], depth + 1)) != null) return m[1] + r;
      for (const T of TPL) {
        if (!T.out) continue;
        m = T.re.exec(s);
        if (m) return T.out.replace(/\{(\d+)\}/g, (_, i) => sub(m[+i] || '', depth));
      }
      for (const sep of [' · ', '. ', ' – ', ': ', ' | ']) {
        if (!s.includes(sep)) continue;
        const p = sep === '. ' ? s.split(/(?<=\.) /) : s.split(sep), j = sep === '. ' ? ' ' : sep; let hit = 0;
        const q = p.map(x => { const y = depth < 3 ? core(x.trim(), depth + 1) : null; if (y != null) hit++; return y != null ? y : x; });
        if (hit === p.length || (hit && sep === ' · ')) return q.join(j);
      }
      if (depth === 0) for (const k of FR) {
        const i = s.indexOf(k);
        if (i < 0 || k.length === s.length || !edge(s[i - 1]) || !edge(s[i + k.length])) continue;
        part = true;
        return sub(s.slice(0, i), depth) + X.get(k) + sub(s.slice(i + k.length), depth);
      }
      return null;
    }
    function sub(x, depth) {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(x);
      if (!m[2]) return x;
      const r = depth < 3 ? core(m[2], depth + 1) : null;
      return r == null ? x : m[1] + r + m[3];
    }
    function t(s) {
      if (typeof s !== 'string' || s.length < 2 || !WORD.test(s)) return s;
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s), body = m[2].replace(/\s+/g, ' ');
      if (m[2].includes('\n') && !X.has(body.replace(NUM, '#')) && !RAW.has(body)) return m[1] + m[2].split('\n').map(t).join('\n') + m[3];
      let r = RAW.get(body);
      if (r != null) return m[1] + r + m[3];
      const n = body.match(NUM), k = n ? body.replace(NUM, '#') : body;
      r = cache.get(k);
      if (r === undefined) { part = false; r = core(k, 0); if (part && window.__i18nLog) window.__i18nLog('~' + body); if (cache.size > 8000) cache.clear(); cache.set(k, r); }
      if (r == null) { const lg = api.log || window.__i18nLog; if (lg) lg(body); return s; }
      if (n) { let i = 0; r = r.replace(/#/g, () => i < n.length ? dec(n[i++]) : '#'); }
      return m[1] + r + m[3];
    }
    api.t = t;

    // ---- DOM ----
    const done = new WeakMap();
    const ATTR = ['title', 'placeholder', 'aria-label', 'alt'];
    const skip = el => el.nodeType === 1 && (/^(SCRIPT|STYLE|TEXTAREA|NOSCRIPT)$/i.test(el.tagName) || el.hasAttribute('data-noi18n') || el.hasAttribute('data-lang') || el.isContentEditable);
    function text(n) {
      const v = n.nodeValue;
      if (done.get(n) === v) return;
      const r = t(v);
      done.set(n, r);
      if (r !== v) n.nodeValue = r;
    }
    function attrs(el) {
      for (const a of ATTR) {
        const v = el.getAttribute(a);
        if (v) { const r = t(v); if (r !== v) el.setAttribute(a, r); }
      }
      if (el.tagName === 'INPUT' && /^(button|submit)$/.test(el.type) && el.value) { const r = t(el.value); if (r !== el.value) el.value = r; }
    }
    function walk(root) {
      if (root.nodeType === 3) { if (root.parentNode && !shut(root.parentNode)) text(root); return; }
      if (root.nodeType !== 1 || shut(root)) return;
      attrs(root);
      const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: n => skip(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
      for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? text(n) : attrs(n);
    }
    function shut(el) { for (let e = el; e && e.nodeType === 1; e = e.parentNode) if (skip(e)) return true; return false; }
    new MutationObserver(list => {
      for (const m of list) {
        if (m.type === 'characterData') { if (m.target.parentNode && !shut(m.target.parentNode)) text(m.target); }
        else if (m.type === 'attributes') { if (!shut(m.target)) attrs(m.target); }
        else for (const n of m.addedNodes) walk(n);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTR });
    walk(document.documentElement);

    // ---- Canvas und Dialoge ----
    const C = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
    if (C) for (const f of ['fillText', 'strokeText', 'measureText']) {
      const o = C[f];
      C[f] = function (s, ...a) { return o.call(this, typeof s === 'string' ? t(s) : s, ...a); };
    }
    for (const f of ['alert', 'confirm', 'prompt']) {
      const o = window[f];
      window[f] = function (s, ...a) { return o.call(window, typeof s === 'string' ? s.split('\n').map(t).join('\n') : s, ...a); };
    }
  }
})();
