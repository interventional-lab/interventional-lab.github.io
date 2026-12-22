// Mobil-Ansicht: Station (Bild) und Handy-Bedienfeld zusammen auf einem Handy. Beide laufen unverändert
// in Rahmen und sprechen lokal miteinander (link.js, ?solo=). Dazu Fallauswahl und eine Befundliste zum Testen.
(function () {
  const $ = (id) => document.getElementById(id), root = document.documentElement;
  const esc = (t) => String(t).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const get = (k, d) => { try { const v = JSON.parse(localStorage.getItem('cathsim.mobil.' + k)); return v === null ? d : v; } catch (e) { return d; } };
  const put = (k, v) => { try { localStorage.setItem('cathsim.mobil.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const O = Object.assign({ stage: 2, diff: 1, seed: 'new' }, get('start', {}));
  let finds = get('finds', []), cur = null, now = '', errs = [], filter = 'all', verdict = '', saved = false, shot = '';
  const code = Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.random() * 32 | 0]).join('');
  const q = `?solo=${code}` + (window.CATHSIM_BUILD ? '&v=' + window.CATHSIM_BUILD : '');
  const CS = () => { try { return $('fImg').contentWindow.CS; } catch (e) { return null; } };

  // ---------- Rahmen ----------
  function watch(f, name) { try { const w = f.contentWindow; w.addEventListener('error', (e) => note(name, e.message)); w.addEventListener('unhandledrejection', (e) => note(name, e.reason && e.reason.message || e.reason)); } catch (e) {} }
  function note(name, t) { if (t) { errs.push(`${name}: ${String(t).slice(0, 200)}`); errs = errs.slice(-10); } }
  $('fImg').addEventListener('load', () => { watch($('fImg'), 'Bild'); root.classList.remove('ready'); wait(); });
  $('fCtl').addEventListener('load', () => { watch($('fCtl'), 'Bedienfeld'); });
  $('fImg').src = 'index.html' + q;
  // Erst Anmeldung und Laden in voller Größe, dann erscheint die Leiste
  function wait() {
    clearInterval(wait.t); wait.t = setInterval(() => { const cs = CS(); if (!cs || !cs.S || !cs.S.catalog || !cs.solo || !cs.L || !cs.L.link) return;
      clearInterval(wait.t); if ($('fCtl').getAttribute('src') !== 'controller.html' + q) $('fCtl').src = 'controller.html' + q;
      sections(); root.classList.add('ready'); view(cur ? 'ctl' : 'cases'); }, 200);
  }
  // Ein Reiter ist immer aktiv: Fälle und Befund sind eigene Seiten, Bedienen und Station zeigen den laufenden Fall
  function view(v) {
    if (!cur && v !== 'cases') v = 'cases';
    if (v === 'flag' && now !== 'flag') openFlag(); if (v === 'cases' && now !== 'cases') { renderStart(); renderCases(); }
    now = v; const play = v === 'ctl' || v === 'panel' || v === 'full';
    root.classList.toggle('play', play); $('cases').classList.toggle('on', v === 'cases'); $('flag').classList.toggle('on', v === 'flag');
    if (play) { root.classList.toggle('ctl', v === 'ctl'); $('bFull').firstElementChild.firstElementChild.setAttribute('href', v === 'full' ? '#ic-shrink' : '#ic-expand'); try { const c = $('fImg').contentDocument.documentElement.classList; c.toggle('panel', v === 'panel'); c.toggle('klar', v !== 'full'); c.toggle('voll', v === 'full'); } catch (e) {} const cs = CS(); if (cs) cs.T.dirty = true; }
    for (const b of $('tabs').children) { b.classList.toggle('on', b.dataset.v === (v === 'full' ? 'ctl' : v)); b.disabled = !cur && b.dataset.v !== 'cases'; }
  }
  $('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) view(b.dataset.v); };
  // Ganzes Bild: Knopf oben oder Doppeltipp ins Bild, genauso zurück
  const full = () => view(now === 'full' ? 'ctl' : 'full'); $('bFull').onclick = full;
  window.addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.solo === 'voll' && cur) full(); });
  window.addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.solo === 'faelle') view('cases'); });
  // Seitenleiste der Station in Abschnitte teilen. Vorschub und Aufnahmeknöpfe entfallen, die hat das Bedienfeld.
  function sections() {
    const d = $('fImg').contentDocument, side = d.getElementById('side'); if (d.getElementById('sideTabs')) return;
    const kinds = [['mat', '#devices'], ['weg', '[data-adv]'], ['weg', '#bFluoro'], ['ser', '#seriesList'], ['geo', '[data-lao]'], ['log', '#events']];
    const groups = [[]]; for (const el of [...side.children]) { if (el.tagName === 'H4') groups.push([]); groups[groups.length - 1].push(el); }
    const sec = groups.map(g => { const k = kinds.find(([, q]) => g.some(el => el.matches(q) || el.querySelector(q))); return k ? k[0] : 'fall'; });
    const bar = d.createElement('div'); bar.id = 'sideTabs'; bar.innerHTML = [['mat', 'Material'], ['ser', 'Serien'], ['geo', 'C-Bogen'], ['fall', 'Fall'], ['log', 'Protokoll']].map(([k, t]) => `<button data-sec="${k}">${t}</button>`).join('');
    groups.forEach((g, i) => { if (sec[i] !== 'fall' && sec.filter(x => x === sec[i]).length === 1 && g[0] && g[0].tagName === 'H4') g[0].classList.add('secone'); });
    const show = (k) => { groups.forEach((g, i) => g.forEach(el => el.classList.toggle('secoff', sec[i] !== k))); for (const b of bar.children) b.classList.toggle('on', b.dataset.sec === k); side.scrollTop = 0; };
    bar.onclick = (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.sec); }; side.insertBefore(bar, side.firstChild); show('mat');
  }

  // ---------- Fälle ----------
  const list = () => { const cs = CS(); return cs.S.catalog.scenarios.map((s, i) => ({ s, i })).filter(({ s }) => s.playable !== false && cs.solo.caseAllowed(s)); };
  const state = (id) => { const f = finds.filter(x => x.id === id); return !f.length ? 'open' : f[f.length - 1].r; };
  const mark = (st) => st === 'ok' ? '<span class="ok st">' + ic('check') + '</span>' : st === 'bad' ? '<span class="bad st">' + ic('warn') + '</span>' : '<span class="open st">' + ic('circle') + '</span>';
  function renderStart() {
    const c = CS().S.catalog, on = (a, b) => a === b ? 'on' : '';
    $('sStage').innerHTML = c.stages.map((x, i) => `<button data-v="${i}" class="${on(i, O.stage)}">${esc(x.label)}</button>`).join('');
    $('sDiff').innerHTML = c.difficulties.map((x, i) => `<button data-v="${i}" class="${on(i, O.diff)}">${esc(x.name.replace('Fortgeschritten', 'Fortgeschr.'))}</button>`).join('');
    for (const b of $('sSeed').children) b.classList.toggle('on', b.dataset.v === O.seed);
    $('optSum').textContent = `${c.stages[O.stage].label} · ${c.difficulties[O.diff].name} · ${O.seed === 'same' ? 'gleiche' : 'neue'} Anatomie`;
    const left = list().filter(x => state(x.s.id) === 'open').length; $('bNext').textContent = left ? `Nächster offener Fall (${left})` : 'Alle Fälle bewertet'; $('bNext').disabled = !left;
  }
  // Je Modul eine Karte: Thema groß, Modulkennung klein, dahinter der Stand
  function renderCases() {
    $('sFilter').classList.toggle('leer', !finds.length); if (!finds.length) filter = 'all';
    const t = $('q').value.trim().toLowerCase(), groups = new Map(), all = list(), narrowed = !!t || filter !== 'all';
    for (const x of all) { const st = state(x.s.id), g = x.s.module || x.s.domain; if (filter !== 'all' && st !== filter || t && !(x.s.title + ' ' + g).toLowerCase().includes(t)) continue; if (!groups.has(g)) groups.set(g, []); groups.get(g).push([x, st]); }
    $('caseList').innerHTML = [...groups].map(([g, xs]) => { const [a, ...r] = g.split(' · '), name = r.join(' · ') || a, tot = all.filter(x => (x.s.module || x.s.domain) === g), done = tot.filter(x => state(x.s.id) !== 'open').length, here = cur && xs.some(([x]) => x.i === cur.i);
      return `<details class="card" ${narrowed || here || groups.size === 1 ? 'open' : ''}><summary><span><b>${esc(name)}</b>${r.length ? `<small>${esc(a)}</small>` : ''}</span><em>${done} / ${tot.length}</em>${ic('chevR')}</summary>` + xs.map(([x, st]) => `<button class="item" data-i="${x.i}">${mark(st)}<span class="${cur && cur.i === x.i ? 'cur' : ''}">${esc(x.s.title)}</span></button>`).join('') + '</details>'; }).join('') || '<p class="note">Kein Fall passt.</p>';
  }
  function start(i, keep) {
    const cs = CS(), sc = cs.S.catalog.scenarios[i], n = (a) => a.length - 1;
    const stage = Math.min(O.stage, n(cs.solo.stagesFor(sc))), diff = Math.min(O.diff, n(cs.solo.diffsFor(sc)));
    const seed = (keep || O.seed === 'same') && get('seed', 0) || 1 + Math.floor(Math.random() * 2147483646); put('seed', seed);
    cur = { i, id: sc.id, title: sc.title, stage, diff, seed, stageName: cs.solo.stagesFor(sc)[stage].label, diffName: cs.solo.diffsFor(sc)[diff].name }; errs = [];
    $('caseName').textContent = sc.title; $('caseSub').textContent = `${cur.stageName} · ${cur.diffName}`;
    // CT-Interventionen planen in der Seitenleiste der Station, alles andere steuert das Bedienfeld
    root.classList.toggle('hoch', !!(sc.ct || sc.us)); view(sc.ct ? 'panel' : 'ctl');
    try { cs.solo.start(i, diff, stage, seed); } catch (e) { note('Start', e.message); $('caseName').textContent = 'Start fehlgeschlagen – ' + sc.title; }
  }
  const keepStart = () => { put('start', O); renderStart(); };
  const pick = (id, f) => { $(id).onclick = (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); f(b.dataset.v); }; };
  pick('sStage', (v) => { O.stage = +v; keepStart(); }); pick('sDiff', (v) => { O.diff = +v; keepStart(); }); pick('sSeed', (v) => { O.seed = v; keepStart(); }); pick('sFilter', (v) => { filter = v; renderCases(); });
  $('q').oninput = renderCases;
  $('caseList').onclick = (e) => { const b = e.target.closest('button[data-i]'); if (b) start(+b.dataset.i); };
  $('bAgain').onclick = () => { if (cur) start(cur.i); };
  const next = () => { const l = list(), from = cur ? l.findIndex(x => x.i === cur.i) + 1 : 0, o = l.slice(from).concat(l.slice(0, from)).find(x => state(x.s.id) === 'open'); if (o) start(o.i); else view('cases'); };
  $('bNext').onclick = next;

  // ---------- Befunde ----------
  // Bildrate der laufenden Darstellung: zeigt, ob das Handy mitkommt
  const F = { n: 0, t: performance.now(), fps: 0 };
  (function tick() { F.n++; const now = performance.now(); if (now - F.t > 2000) { F.fps = Math.round(F.n * 1000 / (now - F.t)); F.n = 0; F.t = now; } requestAnimationFrame(tick); })();
  function snapshot() {
    try { const d = $('fImg').contentDocument, st = d.getElementById('station').classList, id = st.contains('ct') ? 'ctCanvas' : st.contains('us') ? 'usCanvas' : d.getElementById('v3d').classList.contains('on') ? 'v3dCanvas' : d.getElementById('sv').classList.contains('on') ? 'svCanvas' : 'fluoro';
      const c = d.getElementById(id), k = Math.min(1, 560 / c.width), o = document.createElement('canvas'); o.width = Math.round(c.width * k); o.height = Math.round(c.height * k); const g = o.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, 0, 0, o.width, o.height); return o.toDataURL('image/jpeg', .72); } catch (e) { return ''; }
  }
  function situation() {
    const cs = CS(), sc = cur && cs.S.catalog.scenarios[cur.i], h = cs.T.hud; if (!cur) return {};
    const base = { fps: F.fps, build: window.CATHSIM_BUILD || 'lokal', errs: errs.slice() };
    if (sc.ct || sc.us || !h) return base;
    const s = cs.T.stats || {}, ms = (a, n) => n ? +(a / n).toFixed(1) : 0;
    return Object.assign(base, { ms: [ms(s.frame, s.frameN), ms(s.render, s.renderN)], carm: [Math.round(h.carm.lao), Math.round(h.carm.cranial), Math.round(h.carm.fov)],
      dev: h.devices.filter(d => d.inserted).map(d => `${d.id} ${d.ins.toFixed(0)} mm ${d.loc || ''}`.trim()), ev: (h.events || []).slice(-6).map(e => e.t) });
  }
  function openFlag() { shot = snapshot(); $('shot').src = shot; verdict = ''; saved = false; $('fText').value = ''; $('fState').textContent = ''; paintVerdict(); $('fName').textContent = cur.title; $('fWhere').textContent = `${cur.stageName} · ${cur.diffName}`; renderFinds(); }
  const paintVerdict = () => { document.querySelectorAll('#flag [data-r]').forEach(b => b.classList.toggle('sel', b.dataset.r === verdict)); $('fSave').textContent = saved && !verdict ? 'Weiter zum nächsten Fall' : 'Speichern'; $('fSave').disabled = !(verdict || saved); };
  function renderFinds() { $('fHead').textContent = finds.length ? `Gespeichert (${finds.length})` : 'Noch nichts gespeichert'; $('fActs').style.display = finds.length ? '' : 'none';
    $('fList').innerHTML = finds.map((f, k) => `<button class="item" data-k="${k}">${mark(f.r)}<span>${esc(f.title)}<small>${esc(f.text || (f.r === 'ok' ? 'In Ordnung' : 'Auffällig'))}</small></span></button>`).reverse().join(''); }
  document.querySelectorAll('#flag [data-r]').forEach(b => { b.onclick = () => { verdict = b.dataset.r; paintVerdict(); }; });
 
  $('fSave').onclick = () => {
    if (saved && !verdict) { next(); return; } if (!cur || !verdict) return; const f = Object.assign({ t: Date.now(), r: verdict, text: $('fText').value.trim(), img: verdict === 'bad' ? shot : '' }, cur, situation());
    finds.push(f); if (!put('finds', finds)) { f.img = ''; if (!put('finds', finds)) { finds.pop(); $('fState').textContent = 'Speicher voll – bitte Bericht teilen und Liste löschen.'; return; } $('fState').textContent = 'Speicher fast voll – Befund ohne Bild gespeichert.'; }
    verdict = ''; saved = true; $('fText').value = ''; paintVerdict(); renderFinds(); $('fState').textContent = $('fState').textContent || 'Gespeichert.';
  };
  // Antippen lädt genau diese Lage wieder: Fall, Start, Schwierigkeit und Anatomie
  $('fList').onclick = (e) => { const b = e.target.closest('button[data-k]'); if (!b) return; const f = finds[+b.dataset.k], i = CS().S.catalog.scenarios.findIndex(s => s.id === f.id); if (i < 0) return; const was = [O.stage, O.diff]; O.stage = f.stage; O.diff = f.diff; put('seed', f.seed); start(i, true); [O.stage, O.diff] = was; };
  function report() { const d = (t) => new Date(t).toLocaleString('de-DE');
    return `Interventional Lab – Testbericht\n${finds.filter(f => f.r === 'ok').length} in Ordnung, ${finds.filter(f => f.r === 'bad').length} auffällig\nBildschirm ${screen.width}×${screen.height}@${devicePixelRatio}\n\n` + finds.slice().sort((a, b) => (a.r === 'bad' ? 0 : 1) - (b.r === 'bad' ? 0 : 1)).map(f =>
      `${f.r === 'bad' ? 'AUFFÄLLIG' : 'OK'} · ${f.title}\n` + (f.text ? `  ${f.text}\n` : '') + `  Fall ${f.id}, Start ${f.stage} (${f.stageName}), Stufe ${f.diff} (${f.diffName}), Anatomie ${f.seed}, Build ${f.build}, ${d(f.t)}\n` +
      (f.r === 'bad' ? (f.carm ? `  LAO ${f.carm[0]}, CRAN ${f.carm[1]}, FOV ${f.carm[2]} · ${f.fps} Bilder/s, Rechnen ${f.ms[0]} ms, Zeichnen ${f.ms[1]} ms\n  Instrumente: ${(f.dev || []).join(' | ')}\n  Meldungen: ${(f.ev || []).join(' // ')}\n` : `  ${f.fps} Bilder/s\n`) : '') + ((f.errs || []).length ? `  Fehler: ${f.errs.join(' // ')}\n` : '')).join('\n'); }
  function file(f, k) { const [h, b] = f.img.split(','), s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new File([u], `${k + 1}_${f.id}.jpg`, { type: 'image/jpeg' }); }
  $('fShare').onclick = async () => {
    if (!finds.length) { $('fState').textContent = 'Noch nichts gespeichert.'; return; }
    const text = report(), files = finds.map((f, k) => f.img ? file(f, k) : null).filter(Boolean);
    try { if (navigator.share) { const all = { text, files }; await navigator.share(files.length && navigator.canShare && navigator.canShare(all) ? all : { text }); $('fState').textContent = 'Bericht geteilt.'; return; } } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text); $('fState').textContent = 'Bericht in die Zwischenablage kopiert.'; } catch (e) { $('fText').value = text; $('fState').textContent = 'Der Bericht steht oben im Textfeld – dort markieren und kopieren.'; }
  };
  $('fClear').onclick = () => { if (finds.length && confirm('Alle gespeicherten Befunde löschen?')) { finds = []; put('finds', finds); renderFinds(); } };
  // Neue Version veröffentlicht? Einmal frisch laden.
  (async () => { if (!window.CATHSIM_BUILD) return; try { const v = (await (await fetch('version.txt', { cache: 'no-store' })).text()).trim(); if (v && v !== window.CATHSIM_BUILD && sessionStorage.getItem('cathsim.mobil.neu') !== v) { sessionStorage.setItem('cathsim.mobil.neu', v); await fetch(location.pathname, { cache: 'reload' }); location.reload(); } } catch (e) {} })();
})();
