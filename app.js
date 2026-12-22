// Interventional Lab – Station im Browser: lädt die Engine (WebAssembly), das CT und bedient sie.
(function () {
  const cfg = window.CATHSIM_CONFIG;
  const $ = (id) => document.getElementById(id);

  const makeWasi = () => CathSimWasi.makeWasi();

  // ---------- Engine ----------
  const E = { ex: null, mem: null, dec: new TextDecoder(), enc: new TextEncoder() };
  E.result = () => JSON.parse(E.dec.decode(new Uint8Array(E.ex.memory.buffer, E.ex.cs_result_ptr(), E.ex.cs_result_len())));
  E.str = (s) => { const b = E.enc.encode(s); const p = E.ex.cs_alloc(b.length); new Uint8Array(E.ex.memory.buffer).set(b, p); return [p, b.length]; };

  // ---------- Ladeanimation ----------
  // Ladebalken aus vielen kleinen Strichen: sie füllen sich mit dem Ladestand blau, über den
  // gefüllten Teil läuft ein heller Puls.
  const LD = { n: 120, frac: 0, text: '', raf: 0, t0: 0 };
  function loaderInit() {
    const bar = $('ldTicks'); if (!bar) return;
    if (!bar.children.length) bar.innerHTML = Array.from({ length: LD.n }, () => '<i></i>').join('');
    LD.t0 = performance.now();
    const tick = () => {
      if (!$('loader').classList.contains('on')) { LD.raf = 0; return; }
      const t = (performance.now() - LD.t0) / 1000, lit = Math.round(LD.frac * LD.n), head = (t * 28) % (LD.n + 12);
      const ticks = bar.children;
      for (let i = 0; i < ticks.length; i++) {
        const on = i < lit, glow = on ? Math.max(0, 1 - Math.abs(i - head) / 6) : 0;
        ticks[i].className = on ? 'on' : ''; ticks[i].style.opacity = on ? (0.55 + 0.45 * glow).toFixed(2) : '';
      }
      LD.raf = requestAnimationFrame(tick);
    };
    if (!LD.raf) LD.raf = requestAnimationFrame(tick);
  }
  function setLoad(frac, text) {
    LD.frac = Math.max(LD.frac, Math.min(1, frac));
    if (text !== undefined) { LD.text = text; $('ldText').textContent = text; $('loadtext').textContent = ''; }
    $('progress').style.width = (LD.frac * 100) + '%';
  }
  function loaderShow() { LD.frac = 0; $('loader').classList.add('on'); loaderInit(); }
  function loaderHide() { $('loader').classList.remove('on'); $('progress').style.width = '0'; }
  async function fetchProgress(url, label, expect, base = 0, span = 1) {
    const r = await fetch(url, { cache: window.CATHSIM_BUILD ? 'default' : 'no-cache' }); if (!r.ok) throw new Error(`${label}: HTTP ${r.status}`);
    // Bei gzip-Auslieferung nennt content-length nur die gepackte Größe – dann zählt die erwartete Endgröße.
    const packed = !!r.headers.get('content-encoding'); const total = packed ? (expect || 0) : (+r.headers.get('content-length') || expect || 0);
    const reader = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length;
      const f = total ? Math.min(1, got / total) : 0.3; setLoad(base + span * f, `${label} ${(got / 1e6).toFixed(0)}${total ? ' / ' + (total / 1e6).toFixed(0) : ''} MB`); }
    const all = new Uint8Array(got); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    return all;
  }
  // Einmal geladen, bleibt es im Browser (Cache API, nach Version getrennt): beim nächsten
  // Öffnen kommen Engine und CT in Sekundenbruchteilen aus dem Speicher statt aus dem Netz.
  async function fetchCached(url, label, expect, base = 0, span = 1) {
    const ver = window.CATHSIM_BUILD || 'dev'; const key = `${url}?v=${ver}`; let cache = null;
    try { if (window.caches) { cache = await caches.open('cathsim-data'); const hit = await cache.match(key); if (hit) { setLoad(base + span * 0.9, `${label} aus dem Speicher …`); return new Uint8Array(await hit.arrayBuffer()); } } } catch (e) { cache = null; }
    // Aus dem Netz immer mit Versionsanhang: sonst liefert der HTTP-Cache (GitHub Pages: 10 min)
    // nach einer Veröffentlichung die alte Datei, und sie landete unter der neuen Version im Speicher.
    const bytes = await fetchProgress(`${url}?v=${encodeURIComponent(ver)}`, label, expect, base, span);
    if (cache) { try { await cache.put(key, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
      const base = new URL(url, location.href).pathname; for (const k of await cache.keys()) { const u = new URL(k.url); if (u.pathname === base && u.search !== `?v=${ver}`) cache.delete(k); } } catch (e) { console.warn('Cache', e); } }
    return bytes;
  }

  const W = { worker: null, ready: false, seq: 0, want: null };
  function startWorker(module, ct) {
    try {
      W.worker = new Worker('bodyworker.js');
      W.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') { W.ready = true; T.bodyKey = ''; T.dirty = true; return; }
        if (m.type === 'failed') { console.warn('Worker:', m.error); W.worker = null; W.ready = false; T.bodyKey = ''; T.dirty = true; return; }
        // Jede Antwort, die neuer ist als das stehende Bild und zur Bogenstellung passt, wird genommen –
        // auch wenn schon ein neuerer Auftrag läuft. Sonst bleibt bei langsamem Rechnen und laufendem
        // Tischfahren das allererste Bild stehen.
        const job = m.type === 'body' && W.jobs ? W.jobs[m.id] : null;
        if (job) { for (const k in W.jobs) if (+k <= m.id) delete W.jobs[k]; }
        const sn = T.snap;
        if (job && m.ok && m.id > (W.shown || 0) && (!sn || (sn.lao === job.lao && sn.cranial === job.cranial))) {
          const c = document.createElement('canvas'); c.width = c.height = m.size;
          c.getContext('2d').putImageData(new ImageData(m.rgba, m.size, m.size), 0, 0);
          W.shown = m.id;
          T.body = { canvas: c, coverage: job.coverage, pan: job.pan, sid: job.sid, sod: job.sod, fov: job.fov, size: m.size };
          T.dirty = true;
        }
      };
      W.worker.onerror = (e) => { console.warn('Worker-Fehler, Körperbild im Hauptthread', e); W.worker = null; W.ready = false; T.bodyKey = ''; T.dirty = true; };
      // Das fertig übersetzte Modul und die CT-Bytes gehen direkt an den Worker – nichts wird zweimal geladen.
      const ctCopy = ct.slice(); W.worker.postMessage({ type: 'init', module, ct: ctCopy }, [ctCopy.buffer]);
    } catch (e) { console.warn('Kein Worker, Körperbild im Hauptthread', e); W.worker = null; }
  }
  async function loadEngine() {
    const wasi = makeWasi();
    const bytes = await fetchCached(cfg.wasmFile, 'Materialien werden geladen', 54.6e6, 0, 0.55);
    setLoad(0.58, 'Simulation wird vorbereitet …');
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module, wasi.imports);
    wasi.setMemory(instance.exports.memory);
    instance.exports._initialize();
    E.ex = instance.exports;
    setLoad(0.66, 'Bilddaten werden geladen …');
    const ct = await fetchCached(cfg.ctFile, 'Bilddaten werden geladen', 39.0e6, 0.66, 0.3);
    const p = E.ex.cs_alloc(ct.length); new Uint8Array(E.ex.memory.buffer).set(ct, p);
    if (!E.ex.cs_set_volume(p, ct.length)) throw new Error('CT konnte nicht gelesen werden');
    startWorker(module, ct);
    setLoad(1, 'Fertig – Fall wählen');
    await new Promise(r => setTimeout(r, 450));
    loaderHide();
    E.ex.cs_catalog(); return E.result();
  }

  // ---------- Vorschaubild im Fallmenü ----------
  // Angiographische Fälle: die Engine liefert den Gefäßbaum um die Pathologie in der
  // Arbeitsprojektion; gezeichnet wird eine flache Skizze – weiße Gefäße, Pathologie in
  // Systemblau. CT- und Ultraschallfälle bekommen eine Skizze gleicher Machart.
  const PREV = {}, PVIMG = {};
  // Farben je Linienart: 0 Gefäß, 1 verschlossen, 2 Sack, 3 betroffenes Gefäß, 4 Geflecht,
  // 5 Coil, 6 Katheter, 7 Herd, 8 Blutung/Thrombus. Gefäße in Blau, das betroffene heller,
  // Material in Platin und Weiß – wie eine 3D-Rekonstruktion mit eingelegtem Material.
  // Zwei Paletten: ohne Implantat sind die Gefäße creme und das Zielgefäß blau; mit Implantat
  // bleiben alle Gefäße creme und das Material ist metallblau.
  const PVCOL = { 0: [0.68, 0.67, 0.63], 1: [0.24, 0.23, 0.21], 2: [0.05, 0.40, 0.95], 3: [0.05, 0.40, 0.95], 4: [0.34, 0.52, 0.86], 5: [0.32, 0.48, 0.80], 6: [0.05, 0.40, 0.95], 7: [0.62, 0.40, 0.40], 8: [0.62, 0.16, 0.16] };
  const PVCOL_IMPL = Object.assign({}, PVCOL, { 2: [0.68, 0.67, 0.63], 3: [0.68, 0.67, 0.63] });
  const PV = { gl: null, canvas: null, buf: null };
  // Gefäße als geschlossene, glatte Oberfläche (wie die 3D-Rekonstruktion: Abstandsfeld und
  // Surface Nets im Worker) – runde Abgänge und Enden statt Röhrenstücke mit Kanten. Bis die
  // Oberfläche da ist, stehen die Röhren; dann wird neu gezeichnet. Material bleibt Röhre.
  const PVGEO = {}; let PW = null, PWjob = 0; const PWwait = {};
  function previewSurface(key, k, tubes, center, fov, done) {
    const id = key + '|' + k; if (PVGEO[id]) return PVGEO[id];
    if (PWwait[id]) return null;
    if (!PW) { PW = new Worker('mesh.js' + (window.CATHSIM_BUILD ? '?v=' + window.CATHSIM_BUILD : '')); PW.onmessage = (e) => { const w = PWwait[e.data.tag]; if (!w) return; delete PWwait[e.data.tag]; PVGEO[e.data.tag] = e.data.geo || 'none'; w(); }; }
    PWwait[id] = done; const job = ++PWjob;
    // Der Sack (k = 2) fein (0,1 mm), damit Messlinien und Kontur zusammenpassen; die Gefäße gröber
    PW.postMessage({ id: job, tag: id, recon: { tubes, center }, opts: { h: k === 2 ? 0.1 : Math.max(0.16, Math.min(0.6, fov / 260)), smooth: k === 2 ? 25 : 0 } });
    return null;
  }
  // Alle Vorschauen im Hintergrund vorrechnen (eine nach der anderen), damit beim Anklicken
  // sofort das fertige Bild steht.
  function prefetchPreviews() {
    if (!S.catalog || !E.ex || !E.ex.cs_preview) return;
    const list = S.catalog.scenarios.map((sc, i) => [sc, i]).filter(([sc]) => !sc.ct && !sc.us);
    const next = () => {
      const it = list.shift(); if (!it) return;
      const [sc, i] = it;
      let d = PREV[sc.id]; if (!d) { try { E.ex.cs_preview(i); d = PREV[sc.id] = E.result(); } catch (e) { setTimeout(next, 0); return; } }
      const groups = {}; for (const r of d.runs) if (r.k <= 3) (groups[r.k] = groups[r.k] || []).push({ p: r.p, r: r.r });
      const ks = Object.keys(groups).map(Number); let left = ks.length;
      const one = () => { if (--left <= 0) { if (PREV.cur === sc.id) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); setTimeout(next, 30); } };
      if (!left) { setTimeout(next, 0); return; }
      for (const k of ks) { if (previewSurface(sc.id, k, groups[k], d.c, d.fov, one)) one(); }
    };
    setTimeout(next, 800);
  }
  function renderPreview3D(cv, d, W, H, dpr, key, opt = {}) {
    if (PV.gl === false) return false;
    if (!PV.canvas) { PV.canvas = document.createElement('canvas');
      // Verlorener Kontext (Speicherdruck, Grafiktreiber): beim nächsten Bild neu aufbauen statt schwarz bleiben
      PV.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); PV.gl = null; console.warn('Vorschau: WebGL-Kontext verloren – wird neu aufgebaut'); });
      PV.canvas.addEventListener('webglcontextrestored', () => { PV.gl = null; if (S.catalog && S.picked) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); }); }
    if (PV.gl && PV.gl.gl.isContextLost()) PV.gl = null;
    // Überabtastung: doppelt so groß rendern und herunterskalieren – glatte Kanten, feine Streben.
    // Auf Retina reicht 1,5-fach (das Bild ist schon doppelt so groß), sonst 2-fach – schont Speicher und Grafik.
    const ss = dpr >= 2 ? 1.5 : 2;
    PV.canvas.width = Math.round(W * ss); PV.canvas.height = Math.round(H * ss);
    if (!PV.gl) { PV.gl = makeGL(PV.canvas, { antialias: true, preserveDrawingBuffer: true }) || false; if (!PV.gl) return false; const g = PV.gl.gl; PV.buf = { pos: g.createBuffer(), nrm: g.createBuffer(), hid: g.createBuffer(), rad: g.createBuffer(), arc: g.createBuffer(), vel: g.createBuffer(), tri: g.createBuffer(), wire: g.createBuffer() }; }
    const G = PV.gl, gl = G.gl, Wd = PV.canvas.width, Hd = PV.canvas.height;
    const groups = {}; for (const r of (opt.runs || d.runs)) (groups[r.k] = groups[r.k] || []).push({ p: r.p, r: r.r });
    // Zusatzgeometrie (WEB der Planung): wird je Bild aus Röhren gebaut, nicht als Oberfläche vorgerechnet
    const extra = {}; for (const r of (opt.extra || [])) (extra[r.k] = extra[r.k] || []).push({ p: r.p, r: r.r });
    const pal = opt.pal || ((groups[4] || groups[5] || extra[4]) ? PVCOL_IMPL : PVCOL);
    gl.viewport(0, 0, Wd, Hd); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true); gl.useProgram(G.prog);
    const R = rot3(opt.lao == null ? d.lao : opt.lao, opt.cra == null ? d.cra : opt.cra), sc = Hd * 1.06 / d.fov;
    gl.uniformMatrix3fv(G.u.uR, false, [R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2]]);
    gl.uniform3f(G.u.uC, d.c[0], d.c[1], d.c[2]); gl.uniform1f(G.u.uSc, sc); gl.uniform2f(G.u.uWH, Wd, Hd); gl.uniform2f(G.u.uPan, 0, 0); gl.uniform1f(G.u.uExt, d.fov * 2.5);
    gl.uniform1f(G.u.uZcut, 1e9); gl.uniform1f(G.u.uZmin, -d.fov * 2.5); gl.uniform1f(G.u.uZmax, d.fov * 2.5); gl.uniform1f(G.u.uTime, 0); gl.uniform1f(G.u.uMode, 0); gl.uniform1f(G.u.uAlpha, 1);
    const bind = (name, buf, size) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(G.a[name]); gl.vertexAttribPointer(G.a[name], size, gl.FLOAT, false, 0, 0); };
    const redraw = () => { if (PREV.cur === key) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); };
    // Erst zeichnen, wenn alle Gefäßoberflächen fertig sind – sonst sähe man kurz die Röhren und
    // dann den Wechsel. Bis dahin bleibt das Bild schwarz (meist sind sie schon vorgerechnet).
    const surf = {}; let pending = false;
    for (const k of Object.keys(groups).map(Number)) if (k <= 3) { const g = previewSurface(key, k, groups[k], d.c, d.fov, redraw); if (!g) pending = true; surf[k] = g; }
    if (pending) { const ctx = cv.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return 'pending'; }
    const draw = (k, alpha, src) => {
      let geo = !src && k <= 3 ? surf[k] : null;
      if (!geo || geo === 'none') geo = build3D({ tubes: (src || groups)[k], center: d.c });
      if (!geo.tri.length) return;
      uploadGeo(PV.buf, geo, gl);
      bind('aPos', PV.buf.pos, 3); bind('aNrm', PV.buf.nrm, 3); bind('aHid', PV.buf.hid, 1); bind('aRad', PV.buf.rad, 1); bind('aArc', PV.buf.arc, 1); bind('aVel', PV.buf.vel, 1);
      const c = pal[k] || pal[0]; gl.uniform3f(G.u.uCol, c[0], c[1], c[2]); gl.uniform1f(G.u.uAlpha, alpha);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, PV.buf.tri); gl.drawElements(gl.TRIANGLES, geo.tri.length, gl.UNSIGNED_INT, 0);
    };
    // Erst alles Deckende, dann – wo Material darin liegt – der Aneurysmasack als Glas darüber:
    // man sieht das Coilpaket und trotzdem das Gefäß.
    // Mit Implantat werden Sack und Trägergefäß zu Glas: Stent, Retriever und Coils liegen ja darin.
    const impl = !!(groups[5] || groups[4] || extra[4]);
    const glassK = opt.glass || (impl ? [3, 2] : []), glass = (k) => glassK.includes(k), alphaOf = (k) => (opt.alpha && opt.alpha[k]) || (k === 2 ? 0.42 : 0.38);
    for (const k of Object.keys(groups).map(Number).sort((a, b) => a - b)) { if (glass(k)) continue; draw(k, 1); }
    for (const k of Object.keys(extra).map(Number)) draw(k, 1, extra);
    if (glassK.length) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); for (const k of glassK) if (groups[k]) draw(k, alphaOf(k)); gl.depthMask(true); gl.disable(gl.BLEND); }
    const ctx = cv.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(PV.canvas, 0, 0, cv.width, cv.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }
  // Ohne WebGL: Röhren als flache Striche, nach Tiefe sortiert
  function renderPreview2D(ctx, d, W, H) {
    const R = rot3(d.lao, d.cra), S0 = H * 1.06 / d.fov;
    const X = (p) => W / 2 + (R[0][0] * (p[0] - d.c[0]) + R[0][1] * (p[1] - d.c[1]) + R[0][2] * (p[2] - d.c[2])) * S0;
    const Y = (p) => H / 2 - (R[1][0] * (p[0] - d.c[0]) + R[1][1] * (p[1] - d.c[1]) + R[1][2] * (p[2] - d.c[2])) * S0;
    const Z = (p) => R[2][0] * (p[0] - d.c[0]) + R[2][1] * (p[1] - d.c[1]) + R[2][2] * (p[2] - d.c[2]);
    const pal = d.runs.some(r => r.k === 4 || r.k === 5) ? PVCOL_IMPL : PVCOL;
    const runs = d.runs.map(r => { const pts = []; let z = 0; for (let i = 0; i < r.r.length; i++) { const p = [r.p[3 * i], r.p[3 * i + 1], r.p[3 * i + 2]]; pts.push([X(p), Y(p), r.r[i] * 2 * S0]); z += Z(p); } return { k: r.k, pts, z: z / Math.max(1, r.r.length) }; }).sort((a, b) => a.z - b.z);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const r of runs) {
      const c = pal[r.k] || pal[0], col = `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
      for (let i = 1; i < r.pts.length; i++) { ctx.lineWidth = Math.max(0.8, Math.min(12, (r.pts[i - 1][2] + r.pts[i][2]) / 2)); ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(r.pts[i - 1][0], r.pts[i - 1][1]); ctx.lineTo(r.pts[i][0], r.pts[i][1]); ctx.stroke(); }
    }
  }
  function drawPreview(sc, idx) {
    const cv = $('casePreview'); if (!cv) return;
    const W = Math.max(200, cv.clientWidth || 300), H = Math.round(W * 0.6), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    const blue = '#0a84ff', white = 'rgba(255,255,255,';
    const cap = (t) => { ctx.font = '500 10px "SF Mono", Menlo, monospace'; ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.textAlign = 'left'; ctx.fillText(t, 12, H - 10); };
    // CT und Ultraschall: das echte Bild des Falls, die Zielstruktur in Systemblau. Das CT braucht
    // das Volumen; bis es da ist, steht die Skizze, dann wird neu gezeichnet.
    if (sc.ct || sc.us) {
      const key = sc.id + '|' + Math.round(W * dpr);
      let im = PVIMG[key];
      if (!im) { try { im = (sc.ct ? CathSimCT : CathSimUS).preview(sc, Math.round(W * dpr), Math.round(H * dpr)); } catch (e) { im = null; } if (im) PVIMG[key] = im; }
      if (im) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(im, 0, 0, cv.width, cv.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); cap(sc.ct ? 'CT · axial · Herd' : 'Ultraschall · Leiste quer · A. femoralis communis'); return; }
      if (sc.ct) setTimeout(() => { if (S.catalog && S.catalog.scenarios[S.scenario] === sc) drawPreview(sc, idx); }, 600);
    }
    if (sc.ct) {
      // Axialer CT-Schnitt: Körper, Wirbel, Leber, Herd und Nadelweg
      const cx = W / 2, cy = H * 0.52, rx = W * 0.36, ry = H * 0.4;
      ctx.lineWidth = 1.5; ctx.strokeStyle = white + '.5)'; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = white + '.1)'; ctx.beginPath(); ctx.ellipse(cx - rx * 0.42, cy - ry * 0.05, rx * 0.46, ry * 0.62, -0.25, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = white + '.35)'; ctx.beginPath(); ctx.arc(cx, cy + ry * 0.62, ry * 0.18, 0, Math.PI * 2); ctx.fill();
      const tx = cx - rx * (sc.id.includes('dome') ? 0.3 : 0.5), ty = cy - ry * (sc.id.includes('dome') ? 0.45 : 0.1);
      ctx.strokeStyle = white + '.85)'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(cx - rx * 0.82, cy - ry * 0.72); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.fillStyle = 'rgba(10,132,255,.4)'; ctx.strokeStyle = blue; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(tx, ty, Math.max(6, ry * 0.11), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      cap('CT · axial · Nadelweg'); return;
    }
    if (sc.us) {
      // Leiste im Querschnitt: Haut, Arterie, Vene, Nadel unter Sicht
      ctx.strokeStyle = white + '.4)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(0, H * 0.14); ctx.lineTo(W, H * 0.14); ctx.stroke();
      ctx.fillStyle = white + '.08)'; for (let i = 0; i < 160; i++) { ctx.fillRect(Math.random() * W, H * 0.14 + Math.random() * H * 0.84, 1.5, 1.5); }
      const ax = W * 0.46, ay = H * 0.6, r = Math.min(W, H) * 0.11;
      ctx.strokeStyle = white + '.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(ax, ay, r, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = white + '.55)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.ellipse(ax + r * 2.6, ay + r * 0.2, r * 1.15, r * 0.7, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = blue; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(W * 0.12, H * 0.14); ctx.lineTo(ax - r * 0.1, ay - r * 0.15); ctx.stroke();
      ctx.fillStyle = blue; ctx.beginPath(); ctx.arc(ax - r * 0.1, ay - r * 0.15, 2.4, 0, Math.PI * 2); ctx.fill();
      cap('Ultraschall · Leiste quer · Nadel unter Sicht'); return;
    }
    if (!E.ex || !E.ex.cs_preview) return;
    let d = PREV[sc.id];
    if (!d) { try { E.ex.cs_preview(idx); d = PREV[sc.id] = E.result(); } catch (e) { return; } }
    PREV.cur = sc.id;
    if (d.meas) { planPreview(sc, idx, d, cv, ctx, W, H, dpr); return; }
    const r3 = renderPreview3D(cv, d, W, H, dpr, sc.id);
    if (r3 === 'pending') return;
    if (!r3) renderPreview2D(ctx, d, W, H);
    cap(`LAO ${Math.round(d.lao)}° · CRA ${Math.round(d.cra)}° · ${Math.round(d.fov)} mm`);
  }
  // ---------- Planung der WEB-Testfälle in der Vorschau ----------
  // Fünf Schritte wie am Gerät: Serie über den distalen Zugangskatheter, 3D-Rotation mit der Messung
  // (Höhe senkrecht zur Halsebene, zwei senkrechte Breiten in der breitesten Schicht), Segmentierung des
  // Sacks, WEB-Wahl mit strengem Undersizing (Breite knapp über dem Sack, Höhe rund 1,5 mm unter der Kuppel, SL-Reihe) und das WEB im Sack.
  const PLAN = { names: ['Serie über den DAC', '3D-RA · Messung', 'Segmentierung', 'WEB-Wahl', 'WEB im Sack'], short: ['Serie', 'Messung', 'Segmentierung', 'WEB-Wahl', 'Im Sack'], cur: 0, key: '', timer: 0, auto: true, dlao: 0, dcra: 0, drag: null };
  const fmm = (v, d = 1) => Number(v).toFixed(d).replace('.', ',');
  function planPreview(sc, idx, d, cv, ctx, W, H, dpr) {
    if (PLAN.key !== sc.id) { PLAN.key = sc.id; PLAN.cur = 0; PLAN.auto = true; PLAN.dlao = 0; PLAN.dcra = 0; clearTimeout(PLAN.timer); }
    // Ziehen dreht die 3D-Schritte, Doppelklick setzt zurück
    if (!cv.dataset.rot) { cv.dataset.rot = '1'; cv.style.touchAction = 'none';
      cv.addEventListener('pointerdown', (e) => { if (PLAN.cur === 0) return; PLAN.drag = { x: e.clientX, y: e.clientY, lao: PLAN.dlao, cra: PLAN.dcra }; PLAN.auto = false; clearTimeout(PLAN.timer); cv.setPointerCapture(e.pointerId); });
      cv.addEventListener('pointermove', (e) => { if (!PLAN.drag) return; PLAN.dlao = PLAN.drag.lao + (e.clientX - PLAN.drag.x) * 0.5; PLAN.dcra = Math.max(-80, Math.min(80, PLAN.drag.cra - (e.clientY - PLAN.drag.y) * 0.5)); if (S.catalog) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); });
      const up = () => { PLAN.drag = null; }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('dblclick', () => { PLAN.dlao = 0; PLAN.dcra = 0; if (S.catalog) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); }); }
    // Schrittleiste unter dem Bild
    let bar = $('planBar');
    if (!bar || bar.previousElementSibling !== cv) { if (bar) bar.remove(); bar = document.createElement('div'); bar.id = 'planBar'; bar.className = 'seg3 plan'; cv.insertAdjacentElement('afterend', bar);
      bar.innerHTML = PLAN.short.map((t, i) => `<button data-plan="${i}" title="${PLAN.names[i]}">${t}</button>`).join(''); }
    bar.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === PLAN.cur));
    const m = d.meas, web = d.web, step = PLAN.cur;
    const again = () => { if (PREV.cur === sc.id && S.catalog && S.catalog.scenarios[S.scenario] === sc) drawPreview(sc, idx); };
    clearTimeout(PLAN.timer);
    if (PLAN.auto && PLAN.cur < PLAN.names.length - 1) PLAN.timer = setTimeout(() => { if (PLAN.key === sc.id && PLAN.auto) { PLAN.cur++; again(); } }, PLAN.cur === 0 ? 2600 : 3000);
    const lao = d.lao + (step ? PLAN.dlao : 0), cra = d.cra + (step ? PLAN.dcra : 0), rot = { lao, cra };
    const R = rot3(lao, cra), S0 = H * 1.06 / d.fov;
    const P = (p, fov) => { const k = fov ? H * 1.06 / fov : S0; return [W / 2 + (R[0][0] * (p[0] - d.c[0]) + R[0][1] * (p[1] - d.c[1]) + R[0][2] * (p[2] - d.c[2])) * k, H / 2 - (R[1][0] * (p[0] - d.c[0]) + R[1][1] * (p[1] - d.c[1]) + R[1][2] * (p[2] - d.c[2])) * k]; };
    const label = (t, x, y, col, align = 'left') => { ctx.font = '600 10px "SF Mono", Menlo, monospace'; ctx.textAlign = align; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.strokeText(t, x, y); ctx.fillStyle = col; ctx.fillText(t, x, y); };
    const cap = (t, col = 'rgba(235,235,245,.5)') => { ctx.font = '500 10px "SF Mono", Menlo, monospace'; ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.fillText(t, 12, H - 10); };
    const head = (t) => { ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif'; ctx.fillStyle = 'rgba(235,235,245,.7)'; ctx.textAlign = 'left'; ctx.fillText(`${step + 1} · ${PLAN.names[step]}`, 12, 18); };
    const tick = (a, b, col, dash) => { ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.setLineDash(dash ? [3, 3] : []); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
      const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1, ex = -dy / n * 3, ey = dx / n * 3; ctx.lineWidth = 1.2;
      for (const q of [a, b]) { ctx.beginPath(); ctx.moveTo(q[0] - ex, q[1] - ey); ctx.lineTo(q[0] + ex, q[1] + ey); ctx.stroke(); } };
    if (step === 0) {
      // DSA über den DAC: helles Bild, Gefäße und Sack schwarz, der Katheter als grauer Schlauch mit dunkler Spitze
      const fov = d.fov * (d.dsa ? 2.4 : 1.6), k = H * 1.06 / fov; ctx.fillStyle = '#d8d8dc'; ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const runs = (d.dsa || d.runs).filter(r => r.k <= 3).map(r => { const pts = []; for (let i = 0; i < r.r.length; i++) pts.push([...P([r.p[3 * i], r.p[3 * i + 1], r.p[3 * i + 2]], fov), r.r[i] * 2 * k]); return pts; });
      for (const pass of [[1.35, 'rgba(20,20,24,.14)'], [1.0, 'rgba(14,14,16,.95)']]) for (const pts of runs) for (let i = 1; i < pts.length; i++) { ctx.lineWidth = Math.max(0.7, (pts[i - 1][2] + pts[i][2]) / 2) * pass[0]; ctx.strokeStyle = pass[1]; ctx.beginPath(); ctx.moveTo(pts[i - 1][0], pts[i - 1][1]); ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke(); }
      for (const r of (d.dac || [])) { const pts = []; for (let i = 0; i < r.r.length; i++) pts.push(P([r.p[3 * i], r.p[3 * i + 1], r.p[3 * i + 2]], fov));
        ctx.lineWidth = Math.max(1.5, r.r[0] * 2 * k); ctx.strokeStyle = 'rgba(70,70,76,.9)'; ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.stroke();
        const t = pts[pts.length - 1]; if (t) { ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(t[0], t[1], Math.max(2, r.r[0] * 2.2 * k), 0, Math.PI * 2); ctx.fill(); } }
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif'; ctx.fillStyle = 'rgba(0,0,0,.65)'; ctx.textAlign = 'left'; ctx.fillText(`1 · ${PLAN.names[0]}`, 12, 18);
      cap(`DSA · 6 ml über den DAC · LAO ${Math.round(d.lao)}° · CRA ${Math.round(d.cra)}°`, 'rgba(0,0,0,.55)');
      return;
    }
    let r3;
    if (step === 1) r3 = renderPreview3D(cv, d, W, H, dpr, sc.id, { runs: d.runs.filter(r => r.k <= 3), pal: Object.assign({}, PVCOL, { 3: PVCOL[0] }), ...rot });
    else if (step === 2) r3 = renderPreview3D(cv, d, W, H, dpr, sc.id, { runs: d.runs.filter(r => r.k <= 3), glass: [0, 1, 3], alpha: { 0: 0.22, 1: 0.22, 3: 0.22 }, pal: Object.assign({}, PVCOL, { 3: PVCOL[0] }), ...rot });
    else if (step === 3) r3 = renderPreview3D(cv, d, W, H, dpr, sc.id, { runs: d.runs.filter(r => r.k === 2), glass: [2], alpha: { 2: 0.2 }, extra: web ? web.runs : [], pal: PVCOL_IMPL, ...rot });
    else r3 = renderPreview3D(cv, d, W, H, dpr, sc.id, { runs: d.runs.filter(r => r.k <= 3), extra: web ? web.runs : [], glass: [3, 2], ...rot });
    if (r3 === 'pending') return;
    if (!r3) renderPreview2D(ctx, d, W, H);
    head(); ctx.font = '500 9px "SF Mono", Menlo, monospace'; ctx.fillStyle = 'rgba(235,235,245,.4)'; ctx.textAlign = 'right'; ctx.fillText(`LAO ${Math.round(lao)}° · CRA ${Math.round(cra)}° · ziehen dreht`, W - 12, 18);
    if (step === 1) {
      // Beschriftung jeweils außen am Linienende, in Linienrichtung versetzt
      const out = (a, b, t, col) => { const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1; const x = b[0] + dx / n * 9, y = b[1] + dy / n * 9 + 3; label(t, x, y, col, dx < 0 ? 'right' : 'left'); };
      const n = P(m.neck), ap = P(m.apex); tick(n, ap, '#0a84ff'); out(n, ap, `H ${fmm(m.height)}`, '#8ec5ff');
      const a1 = P(m.w1[0]), b1 = P(m.w1[1]); tick(a1, b1, '#30d158'); out(a1, b1, `B ${fmm(m.wmax)}`, '#7ee29a');
      const a2 = P(m.w2[0]), b2 = P(m.w2[1]); tick(a2, b2, '#30d158', true); out(b2, a2, `B ${fmm(m.wperp)}`, '#7ee29a');
      ctx.fillStyle = '#ff9f0a'; ctx.beginPath(); ctx.arc(n[0], n[1], 2.4, 0, Math.PI * 2); ctx.fill();
      cap(`H ${fmm(m.height)} · B ${fmm(m.width)} (${fmm(m.wmax)} / ${fmm(m.wperp)}) · Hals ${fmm(m.neckW)} mm`);
    } else if (step === 2) {
      cap(`Volumen ${Math.round(m.vol)} mm³ · mittlere Breite ${fmm(m.mean)} mm`);
    } else if (step === 3 && web) {
      const lines = [[`Breite ${fmm(m.width)} → ${fmm(web.w, web.w % 1 ? 1 : 0)} · Höhe ${fmm(m.height)} → ${fmm(web.h, 0)} · strenges Undersizing`, 'rgba(235,235,245,.85)'],
        [`WEB SL ${web.label} · im Sack ≈ ${fmm(web.dw)} × ${fmm(web.dh)} mm`, '#8ec5ff'],
        [`${web.via} · ${web.viaLen} cm · ${web.viaTip}`, '#7ee29a'], [`Winkel Trägergefäß/Sack ${Math.round(web.angle)}°`, 'rgba(235,235,245,.6)']];
      lines.forEach(([t, c], i) => label(t, 12, 36 + i * 14, c));
      cap('Geflecht dehnt sich bis zur Wand: schmaler → länger');
    } else if (step === 4 && web) {
      cap(`WEB SL ${web.label} → ${fmm(web.dw)} × ${fmm(web.dh)} mm im Sack · ${web.via}`);
    }
  }
  document.addEventListener('click', (ev) => { const b = ev.target.closest('#planBar button'); if (!b) return; PLAN.cur = +b.dataset.plan; PLAN.auto = false; clearTimeout(PLAN.timer); if (S.catalog) drawPreview(S.catalog.scenarios[S.scenario], S.scenario); });

  // ---------- Startmenü ----------
  const S = { page: 0, domain: 'Neuro', scenario: 0, difficulty: 1, stage: 0, tray: [], catalog: null };
  const pages = [['Fall', 'list'], ['Bedingungen', 'sliders'], ['Material', 'tray'], ['Handy', 'phone']];
  const symbols = { 'circle.hexagongrid': 'aneurysm', 'octagon': 'thrombus', 'capsule.portrait': 'stent', 'drop': 'drop', 'magnifyingglass': 'search', 'target': 'target' };
  const US_STAGES = [{ label: 'Schallkopf aufsetzen', note: 'Leiste selbst absuchen, Höhe und Gefäß finden' }, { label: 'Gefäß im Bild', note: 'Der Schallkopf steht über dem Hüftkopf, die Nadel ist ausgerichtet' }];
  // Schwierigkeit heißt je Bereich etwas anderes: Angiographie (Anatomie, Puls) aus der Engine, Ultraschall und CT hier.
  const US_DIFFS = [{ name: 'Einsteiger', note: 'Arterie oberflächlich und groß, Vene deutlich daneben' }, { name: 'Standard', note: 'Übliche Lage der Gefäße' }, { name: 'Fortgeschritten', note: 'Arterie tiefer und kleiner, Vene überlappt' }, { name: 'Schwierig', note: 'Tiefe, kleine Arterie, Vene darüber, unruhiges Bild' }];
  const CT_DIFFS = [{ name: 'Einsteiger', note: 'Die Nadel läuft fast gerade, kaum Abweichung aus der Schicht' }, { name: 'Standard', note: 'Übliche Abweichung im Gewebe' }, { name: 'Fortgeschritten', note: 'Die Nadel weicht deutlich ab – öfter prüfen' }, { name: 'Schwierig', note: 'Starke Abweichung, viele Korrekturen nötig' }];
  const diffsFor = (sc) => sc && sc.ct ? CT_DIFFS : (sc && sc.us ? US_DIFFS : (S.catalog ? S.catalog.difficulties : []));
  const CT_STAGES = [{ label: 'Planung', note: 'Schicht, Einstich und Ziel selbst festlegen' }, { label: 'Nadel an der Haut', note: 'Der Weg ist geplant, die Nadel liegt an' }, { label: 'Nadel 3 cm tief', note: 'Die Nadel steckt schon – Lage prüfen und korrigieren' }];
  const ALL_DOMAINS = ['Neuro', 'Allgemeine Angiographie', 'CT-Intervention'];
  // Rubriken mit mindestens einem freigeschalteten Fall – die anderen sieht man gar nicht.
  let DOMAINS = ALL_DOMAINS.slice();
  // Der Kurs im Reiter „Lehre“ ist ein Modul wie die anderen: in der Verwaltung je Konto oder Benutzergruppe freischaltbar
  const LESSON_MOD = 'Lehre · Neuroradiologie';
  const domainsNow = () => { if (!S.catalog) return ALL_DOMAINS.slice(); const d = ALL_DOMAINS.filter(dom => S.catalog.scenarios.some(s => s.domain === dom && caseAllowed(s))); return (d.length ? d : ALL_DOMAINS.slice(0, 1)).concat(window.CathSimLesson && !moduleLocked(LESSON_MOD) ? ['Lehre'] : []); };
  function setDomain(dom) {
    if (!S.catalog || !DOMAINS.includes(dom) || dom === S.domain) return;
    S.slide = DOMAINS.indexOf(dom) > DOMAINS.indexOf(S.domain) ? 1 : -1; S.domain = dom; S.picked = false; S.lastMod = null;
    const first = S.catalog.scenarios.findIndex(s => s.domain === dom && caseAllowed(s));
    if (S.catalog.scenarios[S.scenario].domain !== dom && first >= 0) { S.scenario = first; S.tray = [...S.catalog.scenarios[first].recommended || []]; resetTray(); }
    renderSetup();
  }
  // Wischen über Segmentleiste oder Fallliste: nach links = nächster Bereich, nach rechts = voriger
  { let sw = null, swipedAt = 0; const col = $('domains').parentElement;
    col.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button !== 0) return; sw = { x: e.clientX, y: e.clientY, id: e.pointerId }; });
    col.addEventListener('pointerup', (e) => { if (!sw || e.pointerId !== sw.id) return; const dx = e.clientX - sw.x, dy = e.clientY - sw.y; sw = null;
      if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
      const i = DOMAINS.indexOf(S.domain) + (dx < 0 ? 1 : -1); if (i >= 0 && i < DOMAINS.length) { swipedAt = performance.now(); setDomain(DOMAINS[i]); } });
    col.addEventListener('pointercancel', () => { sw = null; });
    // Der Klick, der auf einen Wisch folgt, darf keinen Fall wählen
    col.addEventListener('click', (e) => { if (performance.now() - swipedAt < 400) { e.stopPropagation(); e.preventDefault(); } }, true); }
  function renderSetup() {
    $('steps').innerHTML = pages.map((p, i) => `<button class="${i === S.page ? 'lit' : ''}" data-page="${i}">${ic(p[1])}${p[0]}</button>${i < pages.length - 1 ? `<span style="color:rgba(255,255,255,.3)">${ic('chevR')}</span>` : ''}`).join('');
    document.querySelectorAll('.page').forEach((el, i) => el.classList.toggle('on', i === S.page));
    const cat = S.catalog;
    // Ist der gewählte Fall gesperrt oder aus einer anderen Rubrik, springt die Auswahl auf den ersten freien Fall der Rubrik.
    if (!caseAllowed(cat.scenarios[S.scenario]) || cat.scenarios[S.scenario].domain !== S.domain) { const k = cat.scenarios.findIndex(s => s.domain === S.domain && caseAllowed(s)); if (k >= 0 && k !== S.scenario) { S.scenario = k; S.tray = [...cat.scenarios[k].recommended || []]; resetTray(); } }
    const sc = cat.scenarios[S.scenario];
    // Drei gleichwertige Bereiche: Neuro, allgemeine Angiographie, CT-Intervention.
    // Segmentleiste wie in iOS: das helle Feld gleitet zum gewählten Bereich, Wischen über die Fallliste blättert.
    DOMAINS = domainsNow(); if (!DOMAINS.includes(S.domain)) S.domain = DOMAINS[0];
    const di = Math.max(0, DOMAINS.indexOf(S.domain));
    $('domains').style.display = DOMAINS.length > 1 ? '' : 'none';
    $('domains').innerHTML = `<i class="segind" style="transform:translateX(${di * 100}%);width:calc((100% - 4px) / ${DOMAINS.length})"></i>` + DOMAINS.map(d => `<button class="${S.domain === d ? 'on' : ''}" data-domain="${d}">${ic(d === 'Neuro' ? 'brain' : (d === 'CT-Intervention' ? 'target' : (d === 'Lehre' ? 'monitor' : 'body')))}<span>${d}</span></button>`).join('');
    if (S.slide) { const c = $('cases'); c.classList.remove('fromL', 'fromR'); void c.offsetWidth; c.classList.add(S.slide > 0 ? 'fromR' : 'fromL'); S.slide = 0; }
    // Fälle nach Modulen geordnet: A Sondierung, B Rekanalisation, C Okklusion und Embolisation
    const didCase = (id) => { const rows = (S.done || []).filter(r => r.caseId === id); if (!rows.length) return ''; const last = new Date(Math.max(...rows.map(r => r.t))); return `<div class="did">${ic('check')} ${rows.length}× absolviert · zuletzt ${last.getDate()}.${last.getMonth() + 1}.</div>`; };
    const caseCard = (s, i) => `<button class="card glass ${S.picked && i === S.scenario ? 'sel' : ''}${caseAllowed(s) ? '' : ' locked'}" data-sc="${i}"><span class="ico">${ic(symbols[s.symbol] || 'circle')}</span><span><div class="t">${s.title}</div><div class="s">${s.brief}</div>${caseAllowed(s) ? didCase(s.id) : `<div class="lock">${ic('stop')} für deine Benutzergruppe nicht freigegeben</div>`}</span>${s.playable ? '' : '<span class="s" style="color:#ffa030">in Vorbereitung</span>'}</button>`;
    const inDomain = cat.scenarios.map((s, i) => [s, i]).filter(([s]) => s.domain === S.domain);
    // Reihenfolge: DeGIR-Module A–F, danach die Zusatzmodule.
    // Reihenfolge: Zusatzmodul (Sondierung, Zugang) zuerst, dann die DeGIR-Module. Alles zugeklappt,
    // bis man selbst aufklappt – so bleibt die Liste übersichtlich.
    const modules = [...new Set(inDomain.map(([s]) => s.module || ''))].sort((a, b) => (b.startsWith('Zusatz') - a.startsWith('Zusatz')) || a.localeCompare(b));
    const curMod = '';
    // Nur freigeschaltete Module erscheinen. Weitere Module schaltet man unten mit einem Zugangscode frei.
    // Gesperrte Module tauchen nicht auf. Weitere Gruppen tritt man im Profil (Name oben rechts) mit einem Code bei.
    const shown = modules.filter(m => !m || !moduleLocked(m));
    const codebox = (S.me && !isAdmin() && !shown.length && S.domain !== 'Lehre') ? `<div class="modlock"><span>${ic('lock')} Für dieses Konto ist noch kein Modul freigeschaltet. Über deinen Namen oben rechts kannst du mit dem Zugangscode deines Kurses einer Benutzergruppe beitreten.</span></div>` : '';
    // Lehrmodul (Foliensatz mit Abstimmung und Fall) steht über den Modulen der Neuro-Fälle
    const lessonCard = S.domain === 'Lehre' ? `<button class="card glass lessoncard" data-lesson="stroke"><span class="ico">${ic('brain')}</span><span><div class="t">Neuroradiologie</div><div class="s">Fälle zu epiduraler, subduraler, subarachnoidaler und intrazerebraler Blutung, kurz Tumor, dann der ischämische Schlaganfall: CT, Perfusion, MRT, Lyse, Thrombektomie – mit Abstimmung am Handy, am Ende der Fall zum Selbstbehandeln</div></span></button>` : '';
    $('cases').innerHTML = lessonCard + shown.map(m => { const list = inDomain.filter(([s]) => (s.module || '') === m);
      if (!m) return list.map(([s, i]) => caseCard(s, i)).join('');
      const open = S.modOpen && m in S.modOpen ? S.modOpen[m] : m === curMod;
      const doneIds = new Set((S.done || []).map(r => r.caseId)); const nd = list.filter(([s]) => doneIds.has(s.id)).length;
      return `<details class="mod" data-mod="${m}"${open ? ' open' : ''}><summary>${ic('chevR')}${m}<span class="cnt">${nd} / ${list.length} Fälle</span><span class="mbar" title="${nd} von ${list.length} Fällen absolviert"><i style="width:${list.length ? nd / list.length * 100 : 0}%"></i></span></summary>${list.map(([s, i]) => caseCard(s, i)).join('')}</details>`; }).join('') + codebox;
    document.querySelectorAll('#cases .mod').forEach(d => d.addEventListener('toggle', () => { S.modOpen = S.modOpen || {}; S.modOpen[d.dataset.mod] = d.open; if (d.open && !S.picked && S.lastMod !== d.dataset.mod) { S.lastMod = d.dataset.mod; renderSetup(); } }));
    if (!S.picked) {
      const mod = S.lastMod || (inDomain[0] && inDomain[0][0].module) || S.domain, n = inDomain.filter(([s]) => (s.module || '') === mod).length;
      $('caseDetail').innerHTML = `<h3>${esc(S.domain).toUpperCase()}</h3><div style="font-size:16px;font-weight:700;margin-bottom:6px">${esc(mod)}</div><div style="color:rgba(255,255,255,.6)">${S.domain === 'Lehre' ? 'Vorlesungen mit animierten Folien, Abstimmung über die Handys und einem Fall zum Selbstbehandeln – links öffnen.' : (n ? `${n} ${n === 1 ? 'Fall' : 'Fälle'} – links einen Fall wählen.` : 'Links einen Fall wählen.')}</div>`;
    } else {
    $('caseDetail').innerHTML = `<h3>ABLAUF</h3><div style="font-size:16px;font-weight:700;margin-bottom:8px">${sc.title}</div><canvas id="casePreview" class="preview${sc.id.startsWith('orig_') ? ' wide' : ''}"></canvas><div style="color:rgba(255,255,255,.7);margin-bottom:12px">${sc.brief}</div>` +
      (sc.aneu ? `<div class="aneu"><div class="dims">${esc(sc.aneu.dims)}</div>${sc.aneu.advice.map(t => `<div class="adv">${esc(t)}</div>`).join('')}<div class="hint">Orientierung aus der Geometrie, keine Therapieentscheidung.</div></div>` : '') +
      sc.steps.map((st, i) => `<div style="font-size:11px;color:var(--dim);margin:3px 0">${i + 1}. ${st}</div>`).join('') +
      (sc.source ? `<div style="font-size:10px;color:var(--dim);margin-top:8px">Quelle: ${sc.source}</div>` : '') +
      sc.notes.map(n => `<div style="font-size:11px;color:rgba(255,220,100,.85);margin-top:6px">${ic('warn')} ${n}</div>`).join('');
    drawPreview(sc, S.scenario);
    }
    $('difficulties').innerHTML = diffsFor(sc).map((d, i) => `<button class="card glass ${i === S.difficulty ? 'sel' : ''}" data-diff="${i}"><span class="ico">${ic(['circle', 'fine', 'dot', 'flame'][i] || 'circle')}</span><span><div class="t">${d.name}</div><div class="s">${sc.domain === 'Allgemeine Angiographie' && d.noteGen ? d.noteGen : d.note}</div></span></button>`).join('');
    const stages = sc.ct ? CT_STAGES : (sc.us ? US_STAGES : cat.stages);
    $('stages').innerHTML = stages.map((s, i) => `<button class="card glass ${i === S.stage ? 'sel' : ''}" data-stage="${i}"><span class="ico">${ic(['flag', 'route', 'target'][i] || 'circle')}</span><span><div class="t">${s.label}</div><div class="s">${s.note}</div></span></button>`).join('');
    const matList = sc.ct ? CathSimCT.MATERIAL : (sc.us ? CathSimUS.MATERIAL : cat.catalog), matKey = sc.ct ? 'ct' : (sc.us ? 'us' : '');
    const cats = [...new Set(matList.map(d => d.cat))];
    // Ein Produkt, eine Karte: Skizze, Hersteller, Name, Bauart – und die Größen als Chips.
    PRODS = {};
    $('tray').innerHTML = cats.map(c => { const items = matList.filter(d => d.cat === c); const n = items.filter(d => S.tray.includes(d.id)).length;
      const groups = []; for (const d of items) { const key = `${d.vendor}|${d.product || d.short}`; let g = groups.find(x => x.key === key); if (!g) { g = { key, first: d, items: [] }; groups.push(g); } g.items.push(d); }
      for (const g of groups) PRODS[g.key] = g.items.map(d => d.id);
      return `<details><summary style="cursor:pointer;font-size:10px;letter-spacing:.1em;color:rgba(255,255,255,.55);margin:8px 0">${c.toUpperCase()} ${n ? `<span style="color:var(--accent)">${n}</span>` : ''} <span style="color:rgba(255,255,255,.3)">${groups.length}</span></summary>` +
        groups.map(g => { const any = g.items.some(d => S.tray.includes(d.id)); const f = g.first;
          return `<div class="card prod ${any ? 'sel' : ''}"><button class="phead" data-prod="${g.key}"><canvas class="sketch" data-i="${matList.indexOf(f)}"${matKey ? ` data-ml="${matKey}"` : ''} width="192" height="56"></canvas><span><div class="t">${vdot(f.vendor)}${f.product || f.short}</div><div class="s">${f.desc}${f.design ? ' · ' + f.design : ''}</div></span></button>` +
            `<div class="sizes">${g.items.map(d => `<button class="chip ${S.tray.includes(d.id) ? 'on' : ''}" data-tray="${d.id}" title="${d.name}">${d.variant || d.short}</button>`).join('')}</div></div>`; }).join('') + '</details>'; }).join('')
      ;
    document.querySelectorAll('#tray canvas.sketch').forEach(drawSketch);
    $('footInfo').innerHTML = !S.picked ? 'Links einen Fall wählen' : `<b>${sc.title}</b><br>${(diffsFor(sc)[S.difficulty] || diffsFor(sc)[0]).name} · Start: ${(stages[S.stage] || stages[0]).label} · ${S.tray.length} Teile auf dem Tisch`;
    $('back').style.visibility = S.page > 0 ? 'visible' : 'hidden'; $('next').style.display = S.page < pages.length - 1 ? '' : 'none'; $('next').disabled = !S.picked;
    // Der Fall startet erst am Ende des Wegs – jede Seite wird einmal gesehen.
    $('start').style.display = S.page === pages.length - 1 ? '' : 'none';
    if (S.page === pages.length - 1) ensureLink();
    $('start').disabled = !sc.playable || !S.tray.length || !caseAllowed(sc);
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b || !S.catalog) return;
    const d = b.dataset;
    if (d.page !== undefined) { if (+d.page > 0 && !S.picked) return; S.page = +d.page; }
    else if (d.domain) setDomain(d.domain);
    else if (d.sc !== undefined) { S.scenario = +d.sc; S.picked = true; resetTray(); }
    else if (d.diff !== undefined) S.difficulty = +d.diff;
    else if (d.stage !== undefined) S.stage = +d.stage;
    else if (d.tray) { const i = S.tray.indexOf(d.tray); if (i >= 0) S.tray.splice(i, 1); else S.tray.push(d.tray); }
    else if (d.prod) { const ids = PRODS[d.prod] || []; if (ids.some(id => S.tray.includes(id))) S.tray = S.tray.filter(id => !ids.includes(id)); else if (ids.length) S.tray.push(ids[0]); }
    else return;
    renderSetup();
  });
  function resetTray() { S.tray = [...(S.catalog.scenarios[S.scenario].recommended || [])]; }
  $('back').onclick = () => { S.page = Math.max(0, S.page - 1); renderSetup(); };
  $('next').onclick = () => { if (!S.picked) return; S.page = Math.min(pages.length - 1, S.page + 1); renderSetup(); };
  $('start').onclick = () => startCase();
  $('change').onclick = () => { if (CathSimLink.solo) { parent.postMessage({ solo: 'faelle' }, location.origin); return; } stopLoop(); CathSimCT.stop(); CathSimUS.stop(); $('station').classList.remove('on'); $('station').classList.remove('ct'); $('station').classList.remove('us'); $('setup').classList.add('on'); renderSetup(); };

  // ---------- Station ----------
  const T = { running: false, last: 0, snap: null, hud: null, body: null, bodyKey: '', bodyTimer: null, fine: false, noisePhase: 0, dirty: true, lastHud: 0 };
  const fluoro = $('fluoro');
  function startCase() {
    const sc = S.catalog.scenarios[S.scenario];
    if (sc && sc.ct) {
      // CT-Intervention: gleiche Station, anderes Bild – Nadel statt Katheter.
      $('setup').classList.remove('on'); $('station').classList.add('on'); $('station').classList.add('ct');
      V.open = false; $('v3d').classList.remove('on'); closeSeries(); debriefShown = false; endAutoSurvey(); $('doneModal').classList.remove('on');
      $('title').textContent = sc.title; CathSimCT.bind();
      caseT0 = Date.now(); logActivity('start');
      CathSimCT.start(sc, S.difficulty, S.stage, S.tray, (h) => { postDone(h); }).then(() => { T.dirty = true; });
      startLoop(); wakeLink(); return;
    }
    if (sc && sc.us) {
      $('setup').classList.remove('on'); $('station').classList.add('on'); $('station').classList.add('us');
      V.open = false; $('v3d').classList.remove('on'); closeSeries(); debriefShown = false; endAutoSurvey(); $('doneModal').classList.remove('on');
      $('title').textContent = sc.title; CathSimUS.bind();
      caseT0 = Date.now(); logActivity('start');
      CathSimUS.start(sc, S.difficulty, S.stage, S.tray, (h) => { postDone(h); });
      startLoop(); wakeLink(); return;
    }
    $('station').classList.remove('ct'); $('station').classList.remove('us');
    const [p, n] = E.str(S.tray.join(','));
    if (E.ex.cs_seed) E.ex.cs_seed(S.seed || (1 + Math.floor(Math.random() * 2147483646)));
    E.ex.cs_start(S.scenario, S.difficulty, S.stage, p, n);
    caseT0 = Date.now(); logActivity('start');
    E.ex.cs_refresh();
    $('setup').classList.remove('on'); $('station').classList.add('on');
    T.snap = null; T.body = null; T.bodyKey = ''; T.dirty = true;
    E.ex.cs_plane(planeStored()); V.open = false; $('v3d').classList.remove('on');
    SR.rec = null; SR.mask = null; closeSeries(); loadSeries(); debriefShown = false; endAutoSurvey(); $('doneModal').classList.remove('on');
    fillAddMenu(); startLoop(); wakeLink();
  }
  function fillAddMenu() {
    // Nachlegen im Fall: ein Klappmenü nach Kategorie, darin je Produkt eine Zeile mit den Größen –
    // nichts ist vorab aufgeklappt. Nur Angiographie-Material.
    const list = S.catalog.catalog, cats = [...new Set(list.map(d => d.cat))];
    $('addMenu').innerHTML = cats.map(c => { const items = list.filter(d => d.cat === c);
      const groups = []; for (const d of items) { const key = `${d.vendor}|${d.product || d.short}`; let g = groups.find(x => x.key === key); if (!g) { g = { key, first: d, items: [] }; groups.push(g); } g.items.push(d); }
      return `<details class="addcat"><summary>${esc(c)} <span>${groups.length}</span></summary>` + groups.map(g => `<div class="addprod"><div class="t">${vdot(g.first.vendor)}${esc(g.first.product || g.first.short)}</div><div class="sizes">${g.items.map(d => `<button class="chip" data-add="${d.id}" title="${esc(d.name)}">${esc(d.variant || d.short)}</button>`).join('')}</div></div>`).join('') + '</details>'; }).join('');
    $('addMenu').onclick = (e) => { const b = e.target.closest('button[data-add]'); if (!b) return; const [p, n] = E.str(b.dataset.add); E.ex.cs_add_device(p, n); T.dirty = true; $('addMenu').classList.remove('on'); $('addDevice').classList.remove('lit'); };
    $('addDevice').onclick = () => { const on = $('addMenu').classList.toggle('on'); $('addDevice').classList.toggle('lit', on); if (!on) $('addMenu').querySelectorAll('details').forEach(d => { d.open = false; }); };
  }
  function readFrame() { E.ex.cs_frame(); T.snap = E.result(); }
  function readHud() { E.ex.cs_hud(); T.hud = E.result(); }

  // Tischfahren rechnet das Körperbild nicht neu: es ist größer als das Bildfeld und wird
  // nur verschoben — erst wenn der Rand erreicht ist, kommt ein neues.
  function bodyKeyOf() { const sn = T.snap; if (!sn) return ''; const mag0 = sn.sid / sn.sod;
    // Verschoben wird das fertige Bild; neu gerechnet erst, wenn der mitgerechnete Rand halb aufgebraucht ist.
    const reach = (1.3 - 1) / 2 * sn.fov / mag0 * 0.96;
    // Verglichen wird mit der zuletzt *angeforderten* Tischstellung, nicht mit dem fertigen
    // Bild – sonst zählt jeder Aufruf hoch, solange der Worker noch rechnet, und keine
    // Antwort passt mehr zur Anfrage.
    const ref = T.bodyReq ? T.bodyReq.pan : (T.body ? T.body.pan : null);
    if (ref && Math.max(Math.abs(sn.pan[0] - ref[0]), Math.abs(sn.pan[1] - ref[1])) > reach * 0.5) T.panGen = (T.panGen || 0) + 1;
    return `${sn.lao}|${sn.cranial}|${sn.fov}|${T.panGen || 0}`; }
  function renderBody(size) {
    const sn = T.snap; const coverage = 1.3;
    // Tischstellung auf ein Achtel des Bildfelds gerastert — wie auf dem Mac
    const mag0 = sn.sid / sn.sod, step = sn.fov / 8 / mag0;
    const qx = Math.round(sn.pan[0] / step) * step, qy = Math.round(sn.pan[1] / step) * step;
    T.bodyReq = { pan: [qx, qy], lao: sn.lao, cranial: sn.cranial, fov: sn.fov };
    if (W.worker && W.ready) {
      // Im Hintergrund rechnen; das alte Bild bleibt stehen, bis das neue da ist.
      W.want = { id: ++W.seq, coverage, pan: [qx, qy], sid: sn.sid, sod: sn.sod, fov: sn.fov, lao: sn.lao, cranial: sn.cranial };
      (W.jobs = W.jobs || {})[W.seq] = W.want;
      W.worker.postMessage({ id: W.seq, size, coverage, lao: sn.lao, cranial: sn.cranial, fov: sn.fov, pan: [qx, qy], iso: sn.iso });
      return;
    }
    const ptr = E.ex.cs_body(size, coverage, sn.lao, sn.cranial, sn.fov, qx, qy); if (!ptr) return;
    const gray = new Uint8Array(E.ex.memory.buffer, ptr, size * size);
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d'); const img = ctx.createImageData(size, size);
    // Die Schwächungsrechnung liefert die Zeilen von unten nach oben (Core-Graphics-Konvention der Mac-App).
    for (let y = 0; y < size; y++) { const src = (size - 1 - y) * size; for (let x = 0; x < size; x++) { const g = gray[src + x]; const o = (y * size + x) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = g; img.data[o + 3] = 255; } }
    ctx.putImageData(img, 0, 0);
    T.body = { canvas: c, coverage, pan: [qx, qy], sid: sn.sid, sod: sn.sod, fov: sn.fov, size };
  }
  function updateBody() {
    if (T.pinch) return;   // während der Zoomgeste wird das vorhandene Bild skaliert, danach neu gerechnet
    if (!T.snap) return; const key = bodyKeyOf();
    if (key !== T.bodyKey) { T.bodyKey = key; renderBody(224); T.fine = false; clearTimeout(T.bodyTimer); T.bodyTimer = setTimeout(() => { if (T.bodyKey === key) { renderBody(448); T.fine = true; T.dirty = true; } }, 400); }
  }

  // Körperbild der zweiten Ebene: im Hauptthread, klein und erst fein, wenn die Stellung steht.
  function bodyFromEngine(sn, size) {
    const coverage = 1.3, mag0 = sn.sid / sn.sod, step = sn.fov / 8 / mag0;
    const qx = Math.round(sn.pan[0] / step) * step, qy = Math.round(sn.pan[1] / step) * step;
    const ptr = E.ex.cs_body(size, coverage, sn.lao, sn.cranial, sn.fov, qx, qy); if (!ptr) return null;
    const gray = new Uint8Array(E.ex.memory.buffer, ptr, size * size);
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d'); const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) { const src = (size - 1 - y) * size; for (let x = 0; x < size; x++) { const g = gray[src + x]; const o = (y * size + x) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = g; img.data[o + 3] = 255; } }
    ctx.putImageData(img, 0, 0);
    return { canvas: c, coverage, pan: [qx, qy], sid: sn.sid, sod: sn.sod, fov: sn.fov, size };
  }
  function updateBodyB() {
    const sn = T.snapB; if (!sn) return;
    const mag0 = sn.sid / sn.sod, step = sn.fov / 8 / mag0;
    const key = `${sn.lao}|${sn.cranial}|${sn.fov}|${Math.round(sn.pan[0] / step)}|${Math.round(sn.pan[1] / step)}`;
    if (key === T.bodyKeyB) return; T.bodyKeyB = key;
    T.bodyB = bodyFromEngine(sn, 224); clearTimeout(T.bodyTimerB);
    T.bodyTimerB = setTimeout(() => { if (T.bodyKeyB === key) { T.bodyB = bodyFromEngine(sn, 384); T.dirty = true; } }, 500);
  }

  // ---------- Serien ----------
  // Während einer Serie (subtrahiert) wird jedes Bild mitgeschnitten. Danach kann man durch die
  // Zeitpunkte blättern und ein Bild als Maske wählen: es liegt als Roadmap über der Durchleuchtung,
  // solange C-Bogen und Tisch dieselbe Stellung haben.
  const SR = { list: [], rec: null, open: null, idx: 0, play: false, mask: null, lastPlay: 0 };
  const sameView = (a, b) => a && b && Math.abs(a.lao - b.lao) < 0.6 && Math.abs(a.cranial - b.cranial) < 0.6 && Math.abs(a.fov - b.fov) < 0.6
    && Math.abs(a.pan[0] - b.pan[0]) < 0.6 && Math.abs(a.pan[1] - b.pan[1]) < 0.6;
  function recordSeries() {
    const sn = T.snap; if (!sn) return;
    // Ohne Durchleuchtung bleibt das letzte Bild als DSA stehen – zu Ende ist die Serie trotzdem (die Schleife ruft dann nach).
    if (sn.mode === 'dsa' && T.hud && T.hud.subtracted && !T.hud.rotating) {   // die 3D-Rotation ist keine Serie
      if (!SR.rec) SR.rec = { frames: [], t0: T.hud ? T.hud.elapsed : 0, body: T.body };
      const last = SR.rec.frames[SR.rec.frames.length - 1];
      if (!last || last.snap.gen !== sn.gen) SR.rec.frames.push({ snap: sn, t: (T.hud ? T.hud.elapsed : 0) - SR.rec.t0 });
    } else if (SR.rec) {
      const rec = SR.rec; SR.rec = null;
      if (rec.frames.length > 2) {
        const s0 = rec.frames[0].snap;
        rec.n = (SR.list.reduce((m, r) => Math.max(m, r.n || 0), 0)) + 1; rec.created = Date.now(); rec.caseKey = caseKey();
        rec.view = `${s0.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(s0.lao))}° / ${s0.cranial >= 0 ? 'CRA' : 'CAU'} ${Math.abs(Math.round(s0.cranial))}°`;
        rec.label = `Serie ${rec.n} · ${rec.view} · ${rec.frames.length} Bilder · ${stampOf(rec.created)}`;
        rec.best = bestFrame(rec); rec.thumb = thumbOf(rec.frames[rec.best].snap, rec.body);
        SR.list.push(rec); saveSeries(rec); renderSeriesList(); openSeries(SR.list.length - 1);
      }
    }
  }
  // Serien gehören zur laufenden Untersuchung: mit dem Fallstart beginnt ein leeres Archiv,
  // beim Fallwechsel ist es weg. Die letzten 16 je Fall bleiben im Speicher.
  const caseKey = () => (S.catalog && S.catalog.scenarios[S.scenario] ? S.catalog.scenarios[S.scenario].id : 'fall');
  function saveSeries(rec) { if (SR.list.length > 16) { const drop = SR.list[0]; SR.list.splice(0, 1); if (SR.open === drop) closeSeries(); renderSeriesList(); } }
  function deleteSeries(i) { const r = SR.list[i]; if (!r) return; SR.list.splice(i, 1); if (SR.open === r) closeSeries(); renderSeriesList(); }
  function loadSeries() { SR.list = []; renderSeriesList(); try { indexedDB.deleteDatabase('cathsim-series'); } catch (e) {} }
  function bestFrame(rec) { let bi = 0, bv = -1; rec.frames.forEach((f, i) => { const v = frameFill(f.snap); if (v > bv) { bv = v; bi = i; } }); return bi; }
  function thumbOf(sn, body) {
    const c = $('thumbCanvas'); try { CathSimFluoro.render(c, sn, body, { pulse: 0, fluoroOn: true, noisePhase: 0, motion: 1 }); return c.toDataURL('image/jpeg', 0.7); } catch (e) { return ''; }
  }
  // Datum und Uhrzeit, wie sie auf jeder Serie stehen
  const stampOf = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  function renderSeriesList() {
    const t = (ms) => stampOf(ms).slice(0, 6) + ' ' + stampOf(ms).slice(11, 16);
    $('seriesHead').style.display = SR.list.length ? '' : 'none';
    $('seriesList').innerHTML = SR.list.map((r, i) => `<div class="sc${SR.open === r ? ' on' : ''}${SR.mask && SR.mask.from === r ? ' mask' : ''}" data-series="${i}">${r.thumb ? `<img src="${r.thumb}" alt="">` : '<div class="ph"></div>'}<div class="st"><b>Serie ${r.n}</b>${SR.mask && SR.mask.from === r ? ' · Maske' : ''}<br>${r.view}<br>${r.frames.length} Bilder · ${t(r.created)}</div><button class="sx" data-sdel="${i}" title="Serie löschen">${ic('close')}</button></div>`).join('');
  }
  // Bestes Maskenbild: das mit der meisten Gefäßfüllung (arterielle Spitze)
  function frameFill(sn) { let v = 0; for (const r of sn.vessels) { let w = 0; for (const x of r.w) w += x; v += w * r.o; } for (const b of sn.sac) v += b[2] * b[3] * 20; return v; }
  function openSeries(i) { if (!SR.list[i]) return; svReset(); SR.open = SR.list[i]; if (!SR.open.meas) SR.open.meas = []; SR.ptA = null; $('svPrev').disabled = i <= 0; $('svNext').disabled = i >= SR.list.length - 1; renderSeriesList(); SR.idx = 0; SR.play = true; SR.lastPlay = performance.now(); $('svSlider').max = SR.open.frames.length - 1; $('svLabel').textContent = SR.open.label; $('sv').classList.add('on'); drawSeries(); }
  function closeSeries() { svReset(); SR.open = null; SR.play = false; $('sv').classList.remove('on'); T.dirty = true; renderSeriesList(); }
  function drawSeries() {
    if (!SR.open) return; const f = SR.open.frames[SR.idx];
    const cv = $('svCanvas');
    CathSimFluoro.render(cv, f.snap, SR.open.body, { pulse: 0, fluoroOn: true, noisePhase: SR.idx, motion: f.t });
    // Stempel wie an der Anlage: Datum, Uhrzeit, Serie, Bild, Projektion – und die Messungen
    { const ctx = cv.getContext('2d'), dpr = cv.width / cv.clientWidth, W = cv.clientWidth, H = cv.clientHeight, side = Math.min(W, H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.font = '600 12px ui-monospace, "SF Mono", Menlo, monospace'; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
      const lines = [stampOf(SR.open.created), `Serie ${SR.open.n} · Bild ${SR.idx + 1}/${SR.open.frames.length} · ${f.t.toFixed(1)} s`, `${SR.open.view} · FOV ${Math.round(f.snap.fov)} mm`];
      const solo = CathSimLink.solo; if (solo) { lines.splice(0, 3, `Serie ${SR.open.n} · ${SR.idx + 1}/${SR.open.frames.length}`); ctx.font = '600 11px -apple-system, system-ui, sans-serif'; }
      lines.forEach((l, i) => { const x = solo ? 10 : 16, y = solo ? 18 : H - 16 - (lines.length - 1 - i) * 17; ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillText(l, x + 1, y + 1); ctx.fillStyle = '#fff'; ctx.fillText(l, x, y); });
      const toPx = (p) => [W / 2 + p[0] * side, H / 2 + p[1] * side];
      const pill = (txt, x, y) => { ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; const tw = ctx.measureText(txt).width; ctx.fillStyle = '#0a84ff'; ctx.beginPath(); ctx.roundRect(x - tw / 2 - 7, y - 11, tw + 14, 22, 11); ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillText(txt, x, y); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; };
      const ring = (q) => { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1], 5, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(q[0], q[1], 2, 0, Math.PI * 2); ctx.fill(); };
      for (const m of SR.open.meas || []) { const a = toPx(m.a), b = toPx(m.b); ring(a); ring(b); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]); pill(`${m.mm.toFixed(1)} mm`, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 16); }
      if (SR.ptA) ring(toPx(SR.ptA));
    }
    $('svSlider').value = SR.idx; $('svInfo').textContent = `Bild ${SR.idx + 1}/${SR.open.frames.length} · ${f.t.toFixed(1)} s`;
    $('svPlay').textContent = SR.play ? '❚❚' : '▶︎';
  }
  function tickSeries(ts) {
    if (!SR.open || !SR.play) return;
    if (ts - SR.lastPlay > 140) { SR.lastPlay = ts; SR.idx = (SR.idx + 1) % SR.open.frames.length; drawSeries(); }
  }
  // Kleber: solange gedrückt, fließt er langsam und kontinuierlich (0,1 ml/s).
  // Das TACE-Gemisch kommt schneller (0,4 ml/s) – pulsweise, bis der Fluss steht.
  let glueTimer = null;
  const glueStop = () => { clearInterval(glueTimer); glueTimer = null; $('bGlue').classList.remove('lit'); };
  const glueML = () => { const a = T.hud && T.hud.devices[T.hud.active]; return a && a.kind === 'chemoEmbolic' ? 0.04 : 0.01; };
  $('bGlue').addEventListener('pointerdown', (e) => { e.preventDefault(); if (glueTimer) return; $('bGlue').classList.add('lit'); E.ex.cs_glue(glueML()); T.dirty = true; glueTimer = setInterval(() => { E.ex.cs_glue(glueML()); T.dirty = true; }, 100); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => $('bGlue').addEventListener(ev, glueStop));
  $('seriesList').addEventListener('click', (e) => { if (e.target.closest('.sx')) return; const c = e.target.closest('.sc'); if (c) openSeries(+c.dataset.series); });
  $('svSlider').addEventListener('input', () => { SR.play = false; SR.idx = +$('svSlider').value; drawSeries(); });
  // Messen auf der Serie: zwei Punkte, Abstand in mm – kalibriert auf das Isozentrum (Bildfeld = FOV).
  SR.measure = false; SR.ptA = null;
  function setSeriesMeasure(on) { SR.measure = on; SR.ptA = null; $('svMeasure').classList.toggle('lit', on); $('svCanvas').style.cursor = on ? 'crosshair' : ''; if (SR.open) drawSeries(); }
  // Gespeicherte Serie: zwei Finger vergrößern wie eine Lupe (das Format der Aufnahme steht fest), ein Finger verschiebt
  const SZ = { k: 1, x: 0, y: 0, p: new Map(), last: null };
  function svZoom() { const cv = $('svCanvas'), mx = cv.clientWidth * (SZ.k - 1) / 2, my = cv.clientHeight * (SZ.k - 1) / 2; SZ.x = Math.max(-mx, Math.min(mx, SZ.x)); SZ.y = Math.max(-my, Math.min(my, SZ.y)); cv.style.transform = SZ.k > 1.01 ? `translate(${SZ.x}px,${SZ.y}px) scale(${SZ.k})` : ''; }
  new ResizeObserver(() => { if (SR.open) { svReset(); drawSeries(); } }).observe($('sv'));
  function svReset() { SZ.k = 1; SZ.x = SZ.y = 0; SZ.p.clear(); SZ.last = null; svZoom(); }
  { const cv = $('svCanvas'), geo = () => { const a = [...SZ.p.values()], b = a[1] || a[0], r = $('sv').getBoundingClientRect(); return { n: a.length, d: Math.max(20, Math.hypot(a[0][0] - b[0], a[0][1] - b[1])), x: (a[0][0] + b[0]) / 2 - r.left - cv.clientWidth / 2, y: (a[0][1] + b[1]) / 2 - r.top - cv.clientHeight / 2 }; };
    cv.addEventListener('pointerdown', (e) => { SZ.p.set(e.pointerId, [e.clientX, e.clientY]); try { cv.setPointerCapture(e.pointerId); } catch (_) {} SZ.last = geo(); if (SZ.p.size === 2) SR.ptA = null; });
    cv.addEventListener('pointermove', (e) => { if (!SZ.p.has(e.pointerId)) return; SZ.p.set(e.pointerId, [e.clientX, e.clientY]); const g = geo(), l = SZ.last; SZ.last = g; if (!l || l.n !== g.n || (g.n < 2 && SR.measure)) return;
      const k = g.n > 1 ? Math.max(1, Math.min(5, SZ.k * g.d / l.d)) : SZ.k, q = k / SZ.k; SZ.x = g.x - (l.x - SZ.x) * q; SZ.y = g.y - (l.y - SZ.y) * q; SZ.k = k; svZoom(); });
    const up = (e) => { SZ.p.delete(e.pointerId); SZ.last = SZ.p.size ? geo() : null; }; cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); }
  $('svCanvas').addEventListener('pointerdown', (e) => {
    if (!SR.measure || !SR.open) return; e.preventDefault();
    const cv = $('svCanvas'), rc = cv.getBoundingClientRect(), W = rc.width, H = rc.height, side = Math.min(W, H);
    const p = [(e.clientX - rc.left - W / 2) / side, (e.clientY - rc.top - H / 2) / side];
    if (!SR.ptA) { SR.ptA = p; SR.play = false; }
    else { const fov = SR.open.frames[SR.idx].snap.fov; SR.open.meas.push({ a: SR.ptA, b: p, mm: Math.hypot(p[0] - SR.ptA[0], p[1] - SR.ptA[1]) * fov }); SR.ptA = null; }
    drawSeries();
  });
  $('svCanvas').addEventListener('dblclick', () => { if (SR.open) { SR.open.meas = []; SR.ptA = null; drawSeries(); } });
  function useMask(frame) {
    SR.mask = { snap: frame.snap, from: SR.open, view: { lao: frame.snap.lao, cranial: frame.snap.cranial, fov: frame.snap.fov, pan: frame.snap.pan, sid: frame.snap.sid, sod: frame.snap.sod } };
    closeSeries();
  }
  // Maske auf die aktuelle Tischstellung und Vergrößerung umrechnen: Tischfahrt verschiebt,
  // Zoom skaliert um die Bildmitte. Nur eine andere Angulation macht die Maske unbrauchbar.
  function placeMask(sn) {
    const v = SR.mask.view, k = v.fov / sn.fov, m0 = sn.sid / sn.sod;
    const ox = (sn.pan[0] - v.pan[0]) * m0 / sn.fov, oy = (sn.pan[1] - v.pan[1]) * m0 / sn.fov;
    if (Math.abs(k - 1) < 1e-6 && Math.abs(ox) < 1e-6 && Math.abs(oy) < 1e-6) return { runs: SR.mask.snap.vessels.concat(SR.mask.snap.veins || []), sac: SR.mask.snap.sac };
    const run = (r) => ({ o: r.o, w: r.w.map(w => w * k), p: r.p.map((u, i) => u * k + (i & 1 ? oy : ox)) });
    return { runs: SR.mask.snap.vessels.concat(SR.mask.snap.veins || []).map(run), sac: SR.mask.snap.sac.map(b => [b[0] * k + ox, b[1] * k + oy, b[2] * k, b[3]]) };
  }
  function withMask(sn) {
    if (!SR.mask || !sn || sn.mode !== 'fluoro') return sn;
    const v = SR.mask.view;
    if (Math.abs(sn.lao - v.lao) > 0.6 || Math.abs(sn.cranial - v.cranial) > 0.6) { SR.mask = null; renderSeriesList(); return sn; }   // andere Angulation: Maske passt nicht mehr
    const m = placeMask(sn);
    return Object.assign({}, sn, { mode: 'roadmapNat', roadmap: m.runs, sacRoadmap: m.sac });
  }

  // ---------- 3D-Rekonstruktion ----------
  // Gedreht wird wie am C-Bogen: erst LAO/RAO um die Körperlängsachse, dann CRAN/CAUD.
  // Die Gefäße sind echte Röhren (WebGL mit Tiefenpuffer und Glanzlicht): an Abgängen
  // durchdringen sie sich glatt, statt wie zusammengesteckte Rohre zu wirken. Ansichten:
  // glänzend rot oder Drahtgitter. Drehen, Verschieben, Zoomen; Schneiden mit Ebene oder
  // Freihand-Schere; Messen von Strecke, Winkel und Gefäßkaliber.
  const V3COL = { red: [0.78, 0.13, 0.15], blue: [0.04, 0.52, 1.0], bone: [0.90, 0.88, 0.84], green: [0.19, 0.82, 0.35], amber: [1.0, 0.62, 0.04] };
  const V = { col: 'red', glass: 0.45, flow: false, open: false, recon: null, lao: 0, cra: 0, drag: null, dragPan: false, anim: null, zoom: 1, pan: [0, 0], cut: 0, mode: 'rotate', view: 'solid', mtype: 'dist',
    meas: [], pts: [], hover: null, proj: [], pinch: null, pinchC: null, moved: 0, hidden: new Set(), lasso: null, gl: null, geo: null, zmin: -1, zmax: 1, zcut: 1, sc: 1 };
  // Der 3D-Lauf ist eine Momentaufnahme: Drähte, Katheter, Coils und Stents werden beim Start
  // der Rotation festgehalten und bewegen sich im 3D-Bild nicht mehr – auch kein Pulsieren.
  // 3D-Rotation: ist die 3D-Ansicht noch offen, erst schließen, damit die neue Rotation sichtbar läuft
  // und sich danach mit dem neuen Bild wieder öffnet.
  function run3D() { if (V.open) close3D(); E.ex.cs_run3d(); E.ex.cs_recon_live(); V.liveSnap = E.result(); T.dirty = true; logActivity('3d'); }
  function open3D() {
    E.ex.cs_recon(); const r = E.result(); if (!r) return;
    V.recon = r; V.liveKeys = {}; V.liveT = 0; V.lao = r.carm.lao; V.cra = r.carm.cranial; V.arc = r.arc && r.arc < 180 ? [-100, -100 + r.arc] : null; V.dir = 1; if (V.arc) { V.lao = (V.arc[0] + V.arc[1]) / 2; V.cra = 0; } V.open = true; V.zoom = 1; V.pan = [0, 0]; V.cut = 0; V.meas = []; V.pts = []; V.hidden = new Set(); V.lasso = null; V.auto = true; V.lastT = 0;
    // Die Gefäßhülle rechnet ein Worker (Abstandsfeld + Surface Nets): bis dahin bleibt das Bild leer.
    V.geo = null; V.geoC = r.coils && r.coils.length ? build3D({ tubes: r.coils, center: r.center }) : null;
    const job = ++V.job; meshWorker().postMessage({ id: job, recon: { tubes: r.tubes, center: r.center }, opts: {} });
    V.onMesh = (m) => { if (m.id !== job) return; V.geo = m.geo; if (V.gl && V.geo) upload3D(); hint3D(); $('v3dHint').style.opacity = ''; };
    // Bis die Hülle aus dem Worker da ist, stehen die Röhren der Mittellinien als Vorschau – so
    // ist nach dem Lauf sofort etwas zu sehen.
    V.geo = build3D({ tubes: r.tubes, center: r.center }); if (V.gl) upload3D();
    if (!V.liveSnap) { E.ex.cs_recon_live(); V.liveSnap = E.result(); }
    V.liveApplied = false;
    setMode3D('rotate'); setView3D(V.view);
    $('v3d').classList.add('on'); $('v3dLabel').textContent = V.arc ? `${r.label} · Teilrotation ${Math.round(r.arc)}° – nur dieser Winkelbereich` : r.label;
    $('v3dSug').style.display = r.suggest ? '' : 'none';
  }
  function close3D() { V.open = false; V.anim = null; $('v3d').classList.remove('on'); E.ex.cs_close3d(); T.dirty = true; }
  let MW = null; V.job = 0;
  function meshWorker() {
    if (!MW) { MW = new Worker('mesh.js' + (window.CATHSIM_BUILD ? '?v=' + window.CATHSIM_BUILD : '')); MW.onmessage = (e) => { if (V.onMesh) V.onMesh(e.data); }; }
    return MW;
  }
  function setMode3D(m) {
    V.mode = m; V.pts = []; V.lasso = null;
    document.querySelectorAll('#v3dModes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    $('v3dMeas').style.display = m === 'measure' ? '' : 'none';
    $('v3dCanvas').style.cursor = m === 'rotate' ? 'grab' : m === 'pan' ? 'move' : 'crosshair';
    hint3D();
  }
  function setMeasType(t) { V.mtype = t; V.pts = []; document.querySelectorAll('#v3dMeas button').forEach(b => b.classList.toggle('on', b.dataset.mt === t)); hint3D(); }
  function setView3D(v) { V.view = v; $('v3dMesh').classList.toggle('on', v === 'mesh'); }
  function setGlass3D(v) { V.glass = Math.min(Math.max(v, 0), 1); $('v3dAlpha').value = Math.round(V.glass * 100); const r = $('v3dGlassVal'); if (r) r.textContent = V.glass <= 0.02 ? 'WAND' : `GLAS ${Math.round(V.glass * 100)} %`; }
  function setFlow3D(on) { V.flow = !!on; $('v3dFlow').classList.toggle('on', V.flow); }
  function setCol3D(c) { V.col = c; document.querySelectorAll('#v3dColPop button').forEach(x => x.classList.toggle('on', x.dataset.col === c)); const b = $('v3dColBtn'); if (b) b.style.setProperty('--c', getComputedStyle(document.querySelector(`#v3dColPop button[data-col=${c}]`)).getPropertyValue('--c')); $('v3dColPop').classList.remove('open'); }
  function hint3D() {
    const m = V.mode;
    $('v3dHint').textContent = m === 'measure' ? ({ dist: 'Zwei Punkte auf dem Gefäß antippen: Strecke · Doppelklick löscht', angle: 'Drei Punkte antippen, der mittlere ist der Scheitel: Winkel · Doppelklick löscht', cal: 'Auf ein Gefäß zeigen: Kaliber · zwei Punkte: Abstand mit Kalibern · Doppelklick löscht' })[V.mtype]
      : m === 'cut' ? 'Mit dem Finger oder der Maus einen Kreis um das ziehen, was weg soll · Regler: Schnittebene' : m === 'pan' ? 'Ziehen verschiebt · Rad/Pinch zoomt · Doppelklick setzt zurück'
      : 'Ziehen dreht · Shift oder rechte Taste verschiebt · Rad/Pinch zoomt · Doppelklick setzt zurück';
  }
  function rot3(lao, cra) {
    const a = lao * Math.PI / 180, b = cra * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    // rx * ry (Zeilen)
    return [[ca, 0, sa], [-sb * -sa, cb, -sb * ca], [cb * -sa, sb, cb * ca]];
  }
  // Röhrengeometrie: um jeden Mittellinienpunkt ein Ring aus 12 Ecken, der Rahmen wird entlang
  // des Gefäßes mitgeführt (kein Verdrehen); Dreiecke zwischen den Ringen, Deckel an den Enden.
  // Hersteller einheitlich eingefärbt – im Materialschrank und in der Instrumentenliste.
  const VENDOR = { Medtronic: '#0a84ff', Stryker: '#ffd60a', MicroVention: '#30d158', Terumo: '#64d2ff', Balt: '#ff9f0a', 'Boston Scientific': '#ff453a', Acandis: '#ac8e68', phenox: '#40c8e0', Penumbra: '#ff375f', Cordis: '#98989d', Cook: '#d1a054', Abbott: '#e6e1d6', 'Rapid Medical': '#32ade6' };
  const vcol = (v) => VENDOR[v] || '#636366';
  const vdot = (v) => v ? `<span class="vend">${esc(v)}</span> ` : '';
  function build3D(r) {
    const pos = [], nrm = [], pid = [], rad = [], arc = [], vel = [], tri = [], wire = [], keys = [];
    // Geschwindigkeit: der Fluss einer Röhre (~ d^1.8 ihres typischen Kalibers) durch den
    // örtlichen Querschnitt – eng ist schnell (Stenose), weit ist langsam. Logarithmisch auf 0…1.
    // Geschwindigkeit nur aus dem örtlichen Kaliber, über ±5 Stützpunkte geglättet: so bleibt die
    // Farbe über Abgänge hinweg stetig, weite Gefäße sind langsam, enge Stellen schnell.
    const allR = r.tubes.flatMap(t => t.r).sort((a, b) => a - b), rref = allR[Math.floor(allR.length / 2)] || 1;
    // Geschwindigkeit aus der Engine (cm/s), feste Skala 8 bis 160 cm/s; ohne Angabe grob aus dem Radius.
    const hasV = r.tubes.length > 0 && r.tubes.every(t => t.v && t.v.length === t.r.length);
    const vraw = r.tubes.map(t => { if (hasV) return t.v.map(v => Math.max(v, 0.5)); const sm = t.r.map((_, i) => { let a = 0, n = 0; for (let k = Math.max(0, i - 5); k <= Math.min(t.r.length - 1, i + 5); k++) { a += t.r[k]; n++; } return a / n; });
      return sm.map(ri => Math.pow(rref / Math.max(ri, 0.2), 1.2)); });
    let lo, hi; if (hasV) { lo = Math.log(8); hi = Math.log(160); } else { const all = vraw.flat().map(Math.log).sort((a, b) => a - b); lo = all[Math.floor(all.length * 0.12)] || 0; hi = all[Math.floor(all.length * 0.94)] || 1; }
    const vnorm = (v) => { const x = Math.max(0, Math.min(1, (Math.log(v) - lo) / Math.max(hi - lo, 1e-6))); return x * x * (3 - 2 * x); };
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
    let maxR = 1;
    // Radien entlang der Röhre glätten (Gauß, ±2 Stützpunkte ≈ ±3 mm): die Rekonstruktion tastet das Kaliber
    // alle 1,5 mm ab, und gemessene Gefäße springen dabei von Punkt zu Punkt – sonst sieht man Zylinderstufen.
    // Eine Stenose (6–10 mm lang) bleibt dabei als Engstelle erhalten.
    const smoothR = (r) => { const n = r.length, w = [0.14, 0.6, 1, 0.6, 0.14]; return r.map((_, i) => { let a = 0, s = 0; for (let k = -2; k <= 2; k++) { const j = i + k; if (j < 0 || j >= n) continue; a += r[j] * w[k + 2]; s += w[k + 2]; } return a / s; }); };
    r.tubes.forEach((t, ti) => {
      const n = t.r.length; if (n < 2) return;
      t = Object.assign({}, t, { r: n >= 5 ? smoothR(t.r) : t.r });
      const N = Math.max(16, Math.min(36, Math.round(Math.max(...t.r) * 7)));
      const base = pos.length / 3; let u = null, tan = null, along = 0;
      for (let i = 0; i < n; i++) {
        const p = [t.p[3 * i], t.p[3 * i + 1], t.p[3 * i + 2]], a = Math.max(i - 1, 0), b = Math.min(i + 1, n - 1);
        if (i > 0) along += Math.hypot(p[0] - t.p[3 * i - 3], p[1] - t.p[3 * i - 2], p[2] - t.p[3 * i - 1]);
        tan = unit([t.p[3 * b] - t.p[3 * a], t.p[3 * b + 1] - t.p[3 * a + 1], t.p[3 * b + 2] - t.p[3 * a + 2]]);
        if (u) { const d = u[0] * tan[0] + u[1] * tan[1] + u[2] * tan[2]; u = [u[0] - d * tan[0], u[1] - d * tan[1], u[2] - d * tan[2]]; if (Math.hypot(...u) < 1e-4) u = null; }
        if (!u) u = cross(Math.abs(tan[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], tan);
        u = unit(u); const v = cross(tan, u);
        const k0 = keys.length; keys.push(ti + ':' + i);
        maxR = Math.max(maxR, Math.hypot(p[0] - r.center[0], p[1] - r.center[1], p[2] - r.center[2]) + t.r[i]);
        for (let k = 0; k < N; k++) {
          const ang = k / N * Math.PI * 2, cx = Math.cos(ang), sy = Math.sin(ang);
          const nx = u[0] * cx + v[0] * sy, ny = u[1] * cx + v[1] * sy, nz = u[2] * cx + v[2] * sy;
          pos.push(p[0] + nx * t.r[i], p[1] + ny * t.r[i], p[2] + nz * t.r[i]); nrm.push(nx, ny, nz); pid.push(k0); rad.push(t.r[i]); arc.push(along); vel.push(vnorm(vraw[ti][i]));
        }
        const B = base + i * N;
        for (let k = 0; k < N; k++) { const k2 = (k + 1) % N; wire.push(B + k, B + k2); }
        if (i > 0) { const A = B - N; for (let k = 0; k < N; k++) { const k2 = (k + 1) % N; tri.push(A + k, B + k, B + k2, A + k, B + k2, A + k2); wire.push(A + k, B + k); } }
        if (i === 0 || i === n - 1) {
          // Deckel: Mittelpunkt mit Normale entlang der Achse, Fächer über den Ring
          const s = i === 0 ? -1 : 1, ci = pos.length / 3;
          pos.push(p[0], p[1], p[2]); nrm.push(tan[0] * s, tan[1] * s, tan[2] * s); pid.push(k0); rad.push(t.r[i]); arc.push(along); vel.push(vnorm(vraw[ti][i]));
          for (let k = 0; k < N; k++) { const k2 = (k + 1) % N; if (s < 0) tri.push(ci, B + k2, B + k); else tri.push(ci, B + k, B + k2); }
        }
      }
    });
    return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), pid: new Uint32Array(pid), hid: new Float32Array(pos.length / 3), rad: new Float32Array(rad), arc: new Float32Array(arc), vel: new Float32Array(vel), tri: new Uint32Array(tri), wire: new Uint32Array(wire), keys, maxR };
  }
  function initGL() { return makeGL($('v3dCanvas'), { antialias: true }); }
  function makeGL(cv, opts) {
    const gl = cv.getContext('webgl2', opts) || cv.getContext('webgl', opts); if (!gl) return null;
    if (!gl.getExtension('OES_element_index_uint') && !(gl instanceof WebGL2RenderingContext)) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); } return s; };
    const vs = `attribute vec3 aPos; attribute vec3 aNrm; attribute float aHid; attribute float aRad; attribute float aArc; attribute float aVel;
      uniform mat3 uR; uniform vec3 uC; uniform float uSc; uniform vec2 uWH; uniform vec2 uPan; uniform float uExt;
      varying vec3 vN; varying float vZ; varying float vHid; varying float vRad; varying float vArc; varying float vVel;
      void main() { vec3 q = uR * (aPos - uC); vec2 s = vec2(uWH.x * 0.5 + q.x * uSc + uPan.x, uWH.y * 0.5 - q.y * uSc + uPan.y);
        gl_Position = vec4(s.x / uWH.x * 2.0 - 1.0, 1.0 - s.y / uWH.y * 2.0, -q.z / uExt, 1.0); vN = uR * aNrm; vZ = q.z; vHid = aHid; vRad = aRad; vArc = aArc; vVel = aVel; }`;
    const fs = `precision mediump float; varying vec3 vN; varying float vZ; varying float vHid; varying float vRad; varying float vArc; varying float vVel;
      uniform float uZcut; uniform float uZmin; uniform float uZmax; uniform vec3 uCol; uniform float uMode; uniform float uTime; uniform float uAlpha;
      void main() { if (vHid > 0.5 || vZ > uZcut) discard;
        if (uMode == 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
        float f = clamp((vZ - uZmin) / max(uZmax - uZmin, 1.0), 0.0, 1.0);
        if (uMode == 2.0) { gl_FragColor = vec4(vec3(0.45 + 0.55 * f), 1.0); return; }
        // Außenseite: Normale zeigt zum Betrachter. Innenwand (nach dem Schnitt sichtbar): matt und dunkler.
        bool outside = vN.z >= 0.0; vec3 n = normalize(outside ? vN : -vN);
        vec3 L = normalize(vec3(-0.45, 0.6, 0.72)); vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
        float diff = max(dot(n, L), 0.0); float spec = pow(max(dot(n, H), 0.0), 46.0);
        if (uMode == 3.0) {
          // Fluss, farbkodiert: Blau langsam, über Grün und Gelb nach Rot schnell – in einer
          // Stenose und in feinen Ästen steigt die Geschwindigkeit. Dazu laufen Bänder mit dem Blut.
          float v = clamp(vVel, 0.0, 1.0);
          // weiche Farbskala: tiefblau, türkis, grün, gelb, rot – die Übergänge fließen
          vec3 c0 = vec3(0.10, 0.32, 0.95), c1 = vec3(0.12, 0.72, 0.95), c2 = vec3(0.30, 0.85, 0.45), c3 = vec3(0.95, 0.80, 0.22), c4 = vec3(0.96, 0.22, 0.14);
          vec3 col = v < 0.25 ? mix(c0, c1, smoothstep(0.0, 0.25, v)) : v < 0.5 ? mix(c1, c2, smoothstep(0.25, 0.5, v)) : v < 0.75 ? mix(c2, c3, smoothstep(0.5, 0.75, v)) : mix(c3, c4, smoothstep(0.75, 1.0, v));
          float ph = fract((vArc - uTime * (25.0 + 45.0 * v)) / 12.0);
          float band = 0.88 + 0.12 * smoothstep(0.2, 0.5, ph) * smoothstep(0.8, 0.5, ph);
          vec3 cm = col * band * (0.3 + 0.7 * diff) + vec3(1.0) * spec * (outside ? 0.35 : 0.05);
          gl_FragColor = vec4(cm * (0.55 + 0.45 * f), uAlpha); return; }
        vec3 base = outside ? uCol * 1.5 : uCol * 0.7;
        vec3 c = base * (0.5 + 0.5 * diff) + vec3(1.0, 0.92, 0.9) * spec * (outside ? 0.5 : 0.08);
        gl_FragColor = vec4(c * (0.78 + 0.22 * f), uAlpha); }`;
    const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(prog)); return null; }
    const G = { gl, prog, a: {}, u: {}, buf: { pos: gl.createBuffer(), nrm: gl.createBuffer(), hid: gl.createBuffer(), rad: gl.createBuffer(), arc: gl.createBuffer(), vel: gl.createBuffer(), tri: gl.createBuffer(), wire: gl.createBuffer() } };
    for (const n of ['aPos', 'aNrm', 'aHid', 'aRad', 'aArc', 'aVel']) G.a[n] = gl.getAttribLocation(prog, n);
    for (const n of ['uR', 'uC', 'uSc', 'uWH', 'uPan', 'uExt', 'uZcut', 'uZmin', 'uZmax', 'uCol', 'uMode', 'uTime', 'uAlpha']) G.u[n] = gl.getUniformLocation(prog, n);
    return G;
  }
  function uploadGeo(buf, g, glArg) {
    const gl = glArg || V.gl.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.pos); gl.bufferData(gl.ARRAY_BUFFER, g.pos, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.nrm); gl.bufferData(gl.ARRAY_BUFFER, g.nrm, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.rad); gl.bufferData(gl.ARRAY_BUFFER, g.rad, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.arc); gl.bufferData(gl.ARRAY_BUFFER, g.arc, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.vel); gl.bufferData(gl.ARRAY_BUFFER, g.vel, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.hid); gl.bufferData(gl.ARRAY_BUFFER, g.hid, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.tri); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.tri, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.wire); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.wire, gl.STATIC_DRAW);
  }
  function upload3D() {
    const G = V.gl; if (!V.geo) return;
    uploadGeo(G.buf, V.geo); uploadHidden();
    if (V.geoC) { if (!G.bufC) G.bufC = { pos: G.gl.createBuffer(), nrm: G.gl.createBuffer(), hid: G.gl.createBuffer(), rad: G.gl.createBuffer(), arc: G.gl.createBuffer(), vel: G.gl.createBuffer(), tri: G.gl.createBuffer(), wire: G.gl.createBuffer() }; uploadGeo(G.bufC, V.geoC); }
  }
  // Name des Katheters wie eingraviert auf dem Schaft: Buchstabe für Buchstabe dem Verlauf
  // folgend, in Schaftbreite, etwas gestaucht wie auf einer Rundung – und erst zu lesen, wenn
  // man nahe genug heran ist. Beginnt 14 mm hinter der Spitze.
  function label3D(ctx, P, Wd, Hd) {
    const r = V.liveRaw; if (!r || V.view === 'mesh' || V.glass <= 0.02) return;
    for (const t of r.devices) {
      if (t.k !== 'c' || !t.n) continue;
      const n = t.p.length / 3; if (n < 4) continue;
      const rad = t.r * V.sc, fs = rad * 1.5; if (fs < 6.5) continue;
      const q = []; for (let i = n - 1; i >= 0; i--) q.push(P(t.p[3 * i], t.p[3 * i + 1], t.p[3 * i + 2]));
      const L = [0]; for (let i = 1; i < q.length; i++) L.push(L[i - 1] + Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]));
      ctx.save(); ctx.font = `600 ${fs.toFixed(1)}px -apple-system, "SF Pro Text", "Helvetica Neue", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const chars = [...t.n]; const widths = chars.map(ch => ctx.measureText(ch).width * 1.06); const total = widths.reduce((u, v) => u + v, 0);
      const start = 14 * V.sc;
      if (L[L.length - 1] < start + total) { ctx.restore(); continue; }
      const at = (sv) => { let i = 1; while (i < L.length - 1 && L[i] < sv) i++; const d = Math.max(L[i] - L[i - 1], 1e-6), u = (sv - L[i - 1]) / d; return [q[i - 1][0] + (q[i][0] - q[i - 1][0]) * u, q[i - 1][1] + (q[i][1] - q[i - 1][1]) * u, (q[i][0] - q[i - 1][0]) / d, (q[i][1] - q[i - 1][1]) / d]; };
      // Leserichtung: so, dass die Schrift nicht auf dem Kopf steht
      const a0 = at(start), a1 = at(start + total), rev = a1[0] < a0[0];
      const seq = rev ? chars.slice().reverse() : chars, sw = rev ? widths.slice().reverse() : widths;
      let sv = start;
      for (let k = 0; k < seq.length; k++) {
        const c = sv + sw[k] / 2; sv += sw[k];
        const g = at(c); let nx = -g[3], ny = g[2]; if (ny > 0) { nx = -nx; ny = -ny; }
        const x = g[0] + nx * rad * 0.28, y = g[1] + ny * rad * 0.28;
        if (x < -20 || x > Wd + 20 || y < -20 || y > Hd + 20 || seq[k] === ' ') continue;
        ctx.save(); ctx.translate(x, y); ctx.rotate(Math.atan2(g[3], g[2]) + (rev ? Math.PI : 0)); ctx.scale(1, 0.82);
        // Gravur: dunkel in den Schaft, mit einer feinen Lichtkante darunter
        ctx.fillStyle = 'rgba(255,255,255,.38)'; ctx.fillText(seq[k], 0.5, 0.7);
        ctx.fillStyle = 'rgba(52,52,58,.88)'; ctx.fillText(seq[k], 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }
  }
  let PRODS = {};
  // Skizze eines Produkts im Materialmenü: Drahtspitze, Katheterkurve, Markerbänder, Stentstreben
  // mit Schubdraht, Ballon, Coilschlinge, WEB-Käfig – so, wie man es aus der Packung kennt.
  function drawSketch(cv) {
    const d = (cv.dataset.ml === 'ct' ? CathSimCT.MATERIAL : cv.dataset.ml === 'us' ? CathSimUS.MATERIAL : S.catalog.catalog)[+cv.dataset.i]; if (!d) return;
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, cy = H / 2; ctx.clearRect(0, 0, W, H);
    const ink = 'rgba(235,235,245,.9)', dim = 'rgba(235,235,245,.42)', dark = 'rgba(235,235,245,.22)';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const path = (w, col, fn) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); fn(); ctx.stroke(); };
    const band = (x, w, h, col = ink, y = cy) => { ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, Math.min(w, h) / 2); ctx.fill(); };
    const dot = (x, y, r, col = ink) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); };
    const k = d.kind, name = (d.product || d.short).toLowerCase();
    if (k === 'sheath') {
      const w = Math.max(6, (d.fr || 6) * 1.2); path(w, dim, () => { ctx.moveTo(44, cy); ctx.lineTo(W - 10, cy); }); path(w * 0.7, 'rgba(10,132,255,.9)', () => { ctx.moveTo(W - 10, cy); ctx.lineTo(W - 4, cy); });
      ctx.fillStyle = 'rgba(235,235,245,.8)'; ctx.beginPath(); ctx.roundRect(10, cy - 11, 36, 22, 6); ctx.fill(); ctx.fillStyle = 'rgba(10,132,255,.9)'; ctx.beginPath(); ctx.roundRect(6, cy - 3, 10, 6, 2); ctx.fill();
    } else if (k === 'needle') {
      // Nadel mit Schliff und Ansatz; dünn für 22 G, kräftig für 17 G
      const w = Math.max(2.5, 9 - (d.g || 18) * 0.35), tipX = W - 20;
      path(w, ink, () => { ctx.moveTo(40, cy); ctx.lineTo(tipX - 8, cy); }); path(w * 0.9, ink, () => { ctx.moveTo(tipX - 8, cy - w / 2); ctx.lineTo(tipX, cy); ctx.lineTo(tipX - 8, cy + w / 2); });
      ctx.fillStyle = 'rgba(10,132,255,.9)'; ctx.beginPath(); ctx.roundRect(14, cy - 9, 28, 18, 4); ctx.fill();
      if (name.includes('koaxial')) { ctx.fillStyle = 'rgba(235,235,245,.5)'; ctx.beginPath(); ctx.roundRect(4, cy - 6, 10, 12, 3); ctx.fill(); }
    } else if (k === 'wire') {
      // Schaft, dichte weiche Spitze; gewinkelt oder als J
      const tipX = W - 44; path(5, 'rgba(235,235,245,.55)', () => { ctx.moveTo(8, cy); ctx.lineTo(tipX, cy); });
      const a = (d.ang || 0) * Math.PI / 180;
      if (d.ang >= 150) path(4, ink, () => { ctx.moveTo(tipX, cy); ctx.arc(tipX + 11, cy, 11, Math.PI, Math.PI * 2.15, false); });
      else path(4, ink, () => { ctx.moveTo(tipX, cy); ctx.lineTo(tipX + 16, cy); ctx.lineTo(tipX + 16 + 22 * Math.cos(a), cy - 22 * Math.sin(a)); });
    } else if (k === 'diagnosticCatheter') {
      const w = 6; ctx.strokeStyle = ink; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(8, cy);
      if (name.includes('simmons')) { const big = name.includes('2') ? 1.25 : 1; ctx.lineTo(W - 70 * big, cy); ctx.bezierCurveTo(W - 10, cy, W - 10, cy - 22 * big, W - 46, cy - 20 * big); ctx.lineTo(W - 70 * big, cy - 16 * big); }
      else if (name.includes('headhunter')) { ctx.lineTo(W - 62, cy); ctx.quadraticCurveTo(W - 40, cy, W - 36, cy - 10); ctx.quadraticCurveTo(W - 30, cy - 22, W - 10, cy - 14); }
      else if (name.includes('cobra')) { ctx.lineTo(W - 56, cy); ctx.bezierCurveTo(W - 8, cy + 2, W - 8, cy - 26, W - 44, cy - 24); }
      else { ctx.lineTo(W - 36, cy); ctx.lineTo(W - 10, cy - 16); }
      ctx.stroke();
    } else if (k === 'guideCatheter' || k === 'aspirationCatheter') {
      const w = Math.max(5, Math.min(10, (d.od || 2) * 3.4)); path(w, dim, () => { ctx.moveTo(8, cy); ctx.lineTo(W - 24, cy); });
      path(w, dark, () => { ctx.moveTo(W - 24, cy); ctx.lineTo(W - 8, cy); });
      if (name.includes('flowgate')) { ctx.fillStyle = 'rgba(10,132,255,.35)'; ctx.beginPath(); ctx.ellipse(W - 34, cy, 14, w, 0, 0, Math.PI * 2); ctx.fill(); }
      band(W - 11, 3, w + 2);
    } else if (k === 'microcatheter') {
      const w = 6, tipX = W - 34, shaft = 'rgba(235,235,245,.6)'; path(w, shaft, () => { ctx.moveTo(8, cy); ctx.lineTo(tipX, cy); });
      const a = (d.ang || 0) * Math.PI / 180, bent = (d.variant || '').includes('°') || /\b(45|90)\b/.test(name);
      const tl = 24;
      if (bent && d.ang > 5) path(w, shaft, () => { ctx.moveTo(tipX, cy); ctx.lineTo(tipX + tl * Math.cos(a), cy - tl * Math.sin(a)); });
      else path(w, shaft, () => { ctx.moveTo(tipX, cy); ctx.lineTo(tipX + tl, cy); });
      // zwei Platinbänder: an der Spitze und 3 cm dahinter
      if (d.mk !== 'oneBand') band(tipX - 56, 8, w + 6); if (!bent || d.ang <= 5) band(tipX + tl - 4, 8, w + 6); else band(tipX + (tl - 4) * Math.cos(a), 8, w + 6, ink, cy - (tl - 4) * Math.sin(a));
      if (name.includes('apollo')) { ctx.setLineDash([3, 3]); path(1.2, ink, () => { ctx.moveTo(tipX - 28, cy - 8); ctx.lineTo(tipX - 28, cy + 8); }); ctx.setLineDash([]); }
    } else if (k === 'stent' || k === 'flowDiverter' || k === 'stentRetriever') {
      const retr = k === 'stentRetriever'; const x0 = retr ? 46 : 14, x1 = W - 14;
      if (retr) { path(1.8, dim, () => { ctx.moveTo(6, cy); ctx.lineTo(x0, cy); }); }
      drawStrutsInto(ctx, +cv.dataset.i, x0, x1, cy, H - 14);
      const h = Math.min(H - 14, Math.max(14, (d.w || 4) * 5)) / 2;
      for (let m = 0; m < Math.min(d.dm || 0, 4); m++) dot(x1 - 1, cy - h + (2 * h) * ((m + 0.5) / Math.min(d.dm, 4)), 2);
      for (let m = 0; m < Math.min(d.pm || 0, 4); m++) dot(x0 + 1, cy - h + (2 * h) * ((m + 0.5) / Math.min(d.pm, 4)), 2);
      if (retr) { path(1.4, dim, () => { ctx.moveTo(x1, cy - h); ctx.lineTo(x1 + 8, cy); ctx.lineTo(x1, cy + h); }); }
    } else if (k === 'balloon') {
      const L = Math.max(30, Math.min(110, (d.bl || 20) * 3)), hh = Math.max(5, Math.min(13, (d.w || 3) * 2.2)), c = W / 2 + 10;
      path(2.6, dim, () => { ctx.moveTo(8, cy); ctx.lineTo(W - 8, cy); });
      ctx.fillStyle = 'rgba(10,132,255,.3)'; ctx.strokeStyle = 'rgba(10,132,255,.9)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(c - L / 2 - 8, cy); ctx.lineTo(c - L / 2, cy - hh); ctx.lineTo(c + L / 2, cy - hh); ctx.lineTo(c + L / 2 + 8, cy); ctx.lineTo(c + L / 2, cy + hh); ctx.lineTo(c - L / 2, cy + hh); ctx.closePath(); ctx.fill(); ctx.stroke();
      band(c - L / 2 + 2, 3, 7); band(c + L / 2 - 2, 3, 7);
    } else if (k === 'coil') {
      const shape = (d.desc || '').toLowerCase(); const R = 16 + Math.min(6, d.w || 4), c = W / 2 + 24;
      path(2, dim, () => { ctx.moveTo(6, cy); ctx.lineTo(c - R - 12, cy); }); band(c - R - 14, 4, 8);
      if (shape.includes('3d') || shape.includes('framing')) { for (let m = 0; m < 3; m++) { path(2, ink, () => { ctx.ellipse(c, cy, R, R * 0.55, m * Math.PI / 3, 0, Math.PI * 2); }); } }
      else { const L = R + 30, A = 11; path(2, ink, () => { for (let x = c - L; x <= c + L; x += 0.8) { const y = cy + Math.sin((x - c) * 0.5) * A; if (x === c - L) ctx.moveTo(x, y); else ctx.lineTo(x, y); } });
        if (shape.includes('fiber')) { ctx.strokeStyle = dim; ctx.lineWidth = 1.2; for (let x = c - L + 3; x <= c + L; x += 6) { const y = cy + Math.sin((x - c) * 0.5) * A; ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x + 3, y + 6); ctx.stroke(); } } }
    } else if (k === 'web' && /^Neqstent/.test(d.name || '')) {
      // Neqstent: flacher Geflechtkelch auf einem Stiel mit Marker
      const w = Math.max(22, Math.min(60, (d.w || 9) * 4.4)), h = w * 0.42, c = W / 2 + 8, x0 = c - h / 2;
      path(1.4, dim, () => { ctx.moveTo(6, cy); ctx.lineTo(x0, cy); });
      ctx.fillStyle = 'rgba(235,235,245,.12)'; ctx.strokeStyle = ink; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x0 + h, cy - w / 2); ctx.bezierCurveTo(x0 + h * .1, cy - w / 2, x0, cy - w * .2, x0, cy); ctx.bezierCurveTo(x0, cy + w * .2, x0 + h * .1, cy + w / 2, x0 + h, cy + w / 2); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = dark; ctx.lineWidth = 0.8; for (let q = -4; q <= 4; q++) { ctx.beginPath(); ctx.moveTo(x0, cy); ctx.quadraticCurveTo(x0 + h * .3, cy + q * w / 9, x0 + h, cy + q * w / 8.4); ctx.stroke(); }
      dot(x0, cy, 2.4);
    } else if (k === 'web') {
      const w = Math.max(16, Math.min(52, (d.w || 7) * 5)), h = Math.max(12, Math.min(40, ((d.len || 10) - (d.w || 7)) * 5)), c = W / 2 + 8;
      path(1.4, dim, () => { ctx.moveTo(6, cy); ctx.lineTo(c - w / 2 - 2, cy); });
      ctx.fillStyle = 'rgba(235,235,245,.12)'; ctx.strokeStyle = ink; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.roundRect(c - w / 2, cy - h / 2, w, h, Math.min(w, h) / 3); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = dark; ctx.lineWidth = 0.8; for (let q = -w / 2; q < w / 2 + h; q += 5) { ctx.beginPath(); ctx.moveTo(c + q, cy - h / 2); ctx.lineTo(c + q - h, cy + h / 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(c + q - h, cy - h / 2); ctx.lineTo(c + q, cy + h / 2); ctx.stroke(); }
      dot(c - w / 2 + 2, cy, 2.2); dot(c + w / 2 - 2, cy, 2.2);
    } else if (k === 'liquidEmbolic' || k === 'chemoEmbolic') {
      // Spritze; beim TACE-Gemisch mit Mikrosphären im Zylinder
      ctx.strokeStyle = ink; ctx.lineWidth = 1.6; ctx.fillStyle = 'rgba(235,235,245,.12)'; ctx.beginPath(); ctx.roundRect(W / 2 - 34, cy - 9, 56, 18, 4); ctx.fill(); ctx.stroke();
      path(1.6, ink, () => { ctx.moveTo(W / 2 + 22, cy); ctx.lineTo(W / 2 + 40, cy); ctx.moveTo(W / 2 - 34, cy); ctx.lineTo(W / 2 - 50, cy); ctx.moveTo(W / 2 - 50, cy - 7); ctx.lineTo(W / 2 - 50, cy + 7); });
      if (k === 'chemoEmbolic') { ctx.fillStyle = 'rgba(235,235,245,.55)'; for (let q = 0; q < 9; q++) { ctx.beginPath(); ctx.arc(W / 2 - 26 + (q % 5) * 10 + (q > 4 ? 5 : 0), cy - 4 + (q > 4 ? 8 : 0), 1.6, 0, Math.PI * 2); ctx.fill(); } }
      ctx.fillStyle = 'rgba(10,132,255,.9)'; ctx.beginPath(); ctx.arc(W / 2 + 48, cy + 3, 4, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Streben eines Implantats in eine Skizze zeichnen (Vorderseite kräftig, Rückseite blass).
  function drawStrutsInto(ctx, i, x0, x1, cy, hmax) {
    let d = SPREV.get(i); if (d === undefined) { E.ex.cs_struts(i, 60); d = E.result(); SPREV.set(i, d); }
    if (!d || !d.s) return;
    const sc = Math.min((x1 - x0) / d.l, hmax / d.d), R = d.d / 2, win = (x1 - x0) / sc, xs = x0;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const dense = d.s.length > 30;
    for (const front of [false, true]) for (const st of d.s) {
      const p = st.p; ctx.lineWidth = Math.max(st.w * sc * (dense ? 0.8 : 1.4), front ? (dense ? 0.6 : 1.0) : 0.6) * (st.k < 1 ? 0.75 : 1);
      ctx.strokeStyle = front ? (st.k < 1 ? 'rgba(235,235,245,.5)' : (dense ? 'rgba(235,235,245,.62)' : 'rgba(235,235,245,.92)')) : (st.k < 1 ? 'rgba(235,235,245,.12)' : 'rgba(235,235,245,.22)');
      ctx.beginPath(); let pen = false;
      for (let j = 2; j < p.length; j += 2) {
        const a0 = p[j - 2], f0 = p[j - 1], a1 = p[j], f1 = p[j + 1]; if (a0 > win || a1 > win) { pen = false; continue; }
        if ((Math.cos((f0 + f1) / 2) >= 0) !== front) { pen = false; continue; }
        const X0 = xs + a0 * sc, Y0 = cy - Math.sin(f0) * R * st.k * sc, X1 = xs + a1 * sc, Y1 = cy - Math.sin(f1) * R * st.k * sc;
        if (!pen) ctx.moveTo(X0, Y0); ctx.lineTo(X1, Y1); pen = true;
      }
      ctx.stroke();
    }
  }
  // Vorschau der Streben im Materialmenü: ein gerades Stück bei Nennweite, gebaut wie das Produkt –
  // Geflecht mit seinen Drähten oder lasergeschnittene Zellen. Vorderseite kräftig, Rückseite blass.
  const SPREV = new Map();
  function drawStrutPreview(cv) {
    const i = +cv.dataset.si; let d = SPREV.get(i);
    if (d === undefined) { E.ex.cs_struts(i, 24); d = E.result(); SPREV.set(i, d); }
    if (!d || !d.s) return;
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height; ctx.clearRect(0, 0, W, H);
    // Höhe = Nennweite, Länge füllt die Breite – bei kleinen Stents sieht man so mehr Zellen.
    const sc = (H - 8) / d.d, win = Math.min(d.l, (W - 10) / sc), x0 = 5, cy = H / 2, R = d.d / 2;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const front of [false, true]) {
      for (const st of d.s) {
        const p = st.p; ctx.lineWidth = Math.max(st.w * sc * 1.4, front ? 1.1 : 0.8) * (st.k < 1 ? 0.75 : 1);
        ctx.strokeStyle = front ? (st.k < 1 ? 'rgba(235,235,245,.6)' : 'rgba(235,235,245,.92)') : (st.k < 1 ? 'rgba(235,235,245,.14)' : 'rgba(235,235,245,.26)');
        ctx.beginPath(); let pen = false;
        for (let j = 2; j < p.length; j += 2) {
          const a0 = p[j - 2], f0 = p[j - 1], a1 = p[j], f1 = p[j + 1]; if (a0 > win || a1 > win) { pen = false; continue; }
          const vis = Math.cos((f0 + f1) / 2) >= 0;
          if (vis !== front) { pen = false; continue; }
          const X0 = x0 + a0 * sc, Y0 = cy - Math.sin(f0) * R * st.k * sc, X1 = x0 + a1 * sc, Y1 = cy - Math.sin(f1) * R * st.k * sc;
          if (!pen) ctx.moveTo(X0, Y0); ctx.lineTo(X1, Y1); pen = true;
        }
        ctx.stroke();
      }
    }
  }
  // Einliegendes Material (Drähte, Katheter, Coils, Stents) aus der Momentaufnahme als Röhren bauen.
  function applyLive3D(r) {
    if (!V.gl || !V.recon || !r) return;
    const G = V.gl, c = V.recon.center;
    // Nur neu bauen, was sich bewegt hat: beim Coilen ändert sich der Coil, nicht der Guider.
    V.liveKeys = V.liveKeys || {};
    const mk = () => ({ pos: G.gl.createBuffer(), nrm: G.gl.createBuffer(), hid: G.gl.createBuffer(), rad: G.gl.createBuffer(), arc: G.gl.createBuffer(), vel: G.gl.createBuffer(), tri: G.gl.createBuffer(), wire: G.gl.createBuffer() });
    // Gerätepfade vor dem Bau glätten: Catmull-Rom auf ~0,4 mm unterteilen, dann zweimal leicht
    // mitteln (Enden fest). Sonst zeigt der Schlauch an jedem groben Stützpunkt eine Ecke.
    const smoothPath = (p) => {
      const n = p.length / 3; if (n < 3) return p; const P = []; for (let i = 0; i < n; i++) P.push([p[3 * i], p[3 * i + 1], p[3 * i + 2]]);
      const out = [];
      for (let i = 0; i < n - 1; i++) {
        const p0 = P[Math.max(i - 1, 0)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(i + 2, n - 1)];
        const seg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]); const m = Math.max(1, Math.min(12, Math.ceil(seg / 0.4)));
        for (let k = 0; k < m; k++) { const t = k / m, t2 = t * t, t3 = t2 * t;
          out.push([0, 1, 2].map(j => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3))); }
      }
      out.push(P[n - 1]);
      for (let pass = 0; pass < 2; pass++) for (let i = 1; i < out.length - 1; i++) for (let j = 0; j < 3; j++) out[i][j] = (out[i - 1][j] + 2 * out[i][j] + out[i + 1][j]) / 4;
      return out.flat();
    };
    const toTubes = (list, smooth) => list.filter(t => t.p.length >= 6).map(t => { const p = smooth ? smoothPath(t.p) : t.p; return { p, r: new Array(p.length / 3).fill(t.r) }; });
    const set = (name, list) => { const key = JSON.stringify(list); if (V.liveKeys[name] === key) return; V.liveKeys[name] = key;
      const tubes = toTubes(list, /^[WDF]$/.test(name)); const geo = tubes.length ? build3D({ tubes, center: c }) : null; V['geo' + name] = geo; if (geo) { if (!G['buf' + name]) G['buf' + name] = mk(); uploadGeo(G['buf' + name], geo); } };
    V.liveRaw = r;
    set('W', r.devices.filter(t => t.k === 'w')); set('D', r.devices.filter(t => t.k === 'c')); set('F', r.devices.filter(t => t.k === 'f'));
    // Framing-Coils in Platin, Füllcoils einen Hauch wärmer, Finishing-Coils heller – man sieht, was wo liegt.
    set('C', r.coils.filter(t => t.n === 'framing' || t.k === 'l')); set('C2', r.coils.filter(t => t.n === 'filling' || t.n === 'fibered')); set('C3', r.coils.filter(t => t.n === 'finishing'));
    set('S', r.stents || []);
  }
  function uploadHidden() {
    const G = V.gl, g = V.geo; if (!G || !g) return;
    for (let i = 0; i < g.hid.length; i++) g.hid[i] = V.hidden.has(g.keys[g.pid[i]]) ? 1 : 0;
    G.gl.bindBuffer(G.gl.ARRAY_BUFFER, G.buf.hid); G.gl.bufferData(G.gl.ARRAY_BUFFER, g.hid, G.gl.DYNAMIC_DRAW);
  }
  function draw3D() {
    if (V.anim) { const k = 0.18; V.lao += (V.anim.lao - V.lao) * k; V.cra += (V.anim.cranial - V.cra) * k; if (Math.abs(V.anim.lao - V.lao) + Math.abs(V.anim.cranial - V.cra) < 0.2) { V.lao = V.anim.lao; V.cra = V.anim.cranial; V.anim = null; } }
    // Frisch erstellt dreht sich die Rekonstruktion langsam von selbst – bis man sie anfasst, dann bleibt sie, wo man sie lässt.
    { const now = performance.now(); if (V.auto && !V.drag && !V.anim && V.lastT) V.lao += Math.min(0.1, (now - V.lastT) / 1000) * 8 * (V.arc ? V.dir : 1); V.lastT = now; }
    // Teilrotation: nur der durchfahrene Winkelbereich in der Rotationsebene ist darstellbar.
    if (V.arc) { if (V.lao >= V.arc[1]) { V.lao = V.arc[1]; V.dir = -1; } if (V.lao <= V.arc[0]) { V.lao = V.arc[0]; V.dir = 1; } V.cra = 0; }
    if (V.lao > 180) V.lao -= 360; if (V.lao < -180) V.lao += 360;
    const cv = $('v3dCanvas'), ov = $('v3dOverlay'), dpr = Math.min(2, window.devicePixelRatio || 1), Wd = cv.clientWidth, Hd = cv.clientHeight; if (!Wd) return;
    if (cv.width !== Math.round(Wd * dpr)) { cv.width = ov.width = Math.round(Wd * dpr); cv.height = ov.height = Math.round(Hd * dpr); }
    if (V.gl === null) { V.gl = initGL() || false; if (V.gl && V.geo) upload3D(); }
    const r = V.recon, R = rot3(V.lao, V.cra), c = r.center, sc = Math.min(Wd, Hd) * 0.42 / r.extent * V.zoom;
    const P = (X, Y, Z) => { const x = X - c[0], y = Y - c[1], z = Z - c[2]; return [Wd / 2 + (R[0][0] * x + R[0][1] * y + R[0][2] * z) * sc + V.pan[0], Hd / 2 - (R[1][0] * x + R[1][1] * y + R[1][2] * z) * sc + V.pan[1], R[2][0] * x + R[2][1] * y + R[2][2] * z]; };
    // Mittellinienpunkte projiziert: fürs Messen, Schneiden und die Tiefenstaffelung
    const proj = []; let zmin = Infinity, zmax = -Infinity;
    r.tubes.forEach((t, ti) => {
      for (let i = 0; i < t.r.length; i++) {
        const key = ti + ':' + i; if (V.hidden.has(key)) continue;
        const X = t.p[3 * i], Y = t.p[3 * i + 1], Z = t.p[3 * i + 2], q = P(X, Y, Z); q.push(t.r[i], X, Y, Z, key);
        proj.push(q); zmin = Math.min(zmin, q[2]); zmax = Math.max(zmax, q[2]);
      }
    });
    if (!proj.length) { zmin = -1; zmax = 1; }
    V.proj = proj; V.sc = sc; V.P = P; V.R = R; V.zmin = zmin; V.zmax = zmax; V.zcut = zmax - V.cut * (zmax - zmin) + (V.cut > 0 ? 0 : 1e9);
    // Die Röhren
    const ctx = ov.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, Wd, Hd);
    if (V.gl) {
      const G = V.gl, gl = G.gl, g = V.geo;
      gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      $('v3dHint').style.opacity = g ? '' : '1'; if (!g) $('v3dHint').textContent = 'Rekonstruktion wird gerechnet …';
      if (g) {
      gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.useProgram(G.prog);
      const bind = (name, buf, size) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(G.a[name]); gl.vertexAttribPointer(G.a[name], size, gl.FLOAT, false, 0, 0); };
      const bindAll = (B) => { bind('aPos', B.pos, 3); bind('aNrm', B.nrm, 3); bind('aHid', B.hid, 1); bind('aRad', B.rad, 1); bind('aArc', B.arc, 1); bind('aVel', B.vel, 1); };
      gl.uniformMatrix3fv(G.u.uR, false, [R[0][0], R[1][0], R[2][0], R[0][1], R[1][1], R[2][1], R[0][2], R[1][2], R[2][2]]);
      gl.uniform3f(G.u.uC, c[0], c[1], c[2]); gl.uniform1f(G.u.uSc, sc); gl.uniform2f(G.u.uWH, Wd, Hd); gl.uniform2f(G.u.uPan, V.pan[0], V.pan[1]); gl.uniform1f(G.u.uExt, g.maxR * 1.5);
      gl.uniform1f(G.u.uZcut, V.zcut); gl.uniform1f(G.u.uZmin, zmin); gl.uniform1f(G.u.uZmax, zmax); gl.uniform1f(G.u.uTime, performance.now() / 1000);
      // 1. Einliegendes Material zuerst, deckend: Coils in Platingrau, Katheter hell, Drähte stahlgrau.
      //    Es wird laufend aus der Engine geholt – so sieht man den Coil wachsen und den Draht wandern.
      if (!V.liveApplied && V.liveSnap) { applyLive3D(V.liveSnap); V.liveApplied = true; }
      const solid = (buf, geo, r, gc, b) => { if (!geo || !buf) return; bindAll(buf); gl.uniform3f(G.u.uCol, r, gc, b); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.tri); gl.drawElements(gl.TRIANGLES, geo.tri.length, gl.UNSIGNED_INT, 0); };
      const material = () => {
        gl.disable(gl.BLEND); gl.uniform1f(G.u.uAlpha, 1); gl.uniform1f(G.u.uMode, 0);
        solid(G.bufC, V.geoC, 0.72, 0.72, 0.70); solid(G.bufC2, V.geoC2, 0.80, 0.75, 0.64); solid(G.bufC3, V.geoC3, 0.86, 0.86, 0.84);
        solid(G.bufD, V.geoD, 0.90, 0.90, 0.88); solid(G.bufW, V.geoW, 0.50, 0.52, 0.58); solid(G.bufF, V.geoF, 0.72, 0.72, 0.70); solid(G.bufS, V.geoS, 0.62, 0.64, 0.68);
      };
      // Ein Regler von Wand bis Fluss: ganz links die geschlossene Gefäßwand (das Material darin
      // bleibt verborgen), dazwischen Glas, rechts die Strömung – zunehmend deckend.
      // Regler von Wand (dicht, Material im Lumen verborgen) bis Glas; die Strömung ist ein eigener Modus.
      const flow = V.flow, alpha = V.glass <= 0.02 ? 1 : 1 - Math.min(V.glass, 1) * 0.88;
      if (alpha >= 0.999 && V.view !== 'mesh') {
        // Wand: zuerst die Gefäße mit Tiefe, dann das Material – es verschwindet im Lumen.
        bindAll(G.buf); { const col = V3COL[V.col] || V3COL.red; gl.uniform3f(G.u.uCol, col[0], col[1], col[2]); }
        gl.disable(gl.BLEND); gl.uniform1f(G.u.uMode, flow ? 3 : 0); gl.uniform1f(G.u.uAlpha, 1); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.buf.tri); gl.drawElements(gl.TRIANGLES, g.tri.length, gl.UNSIGNED_INT, 0);
        gl.disable(gl.CULL_FACE);
        material();
      } else {
      // 1. Einliegendes Material zuerst, deckend: Coils in Platingrau, Katheter hell, Drähte stahlgrau.
      material();
      // 2. Gefäße als Glas: Rückwände und Vorderwände geblendet, ohne in die Tiefe zu schreiben –
      //    das Material im Lumen und die Gefäße dahinter scheinen durch.
      bindAll(G.buf);
      { const col = V3COL[V.col] || V3COL.red; gl.uniform3f(G.u.uCol, col[0], col[1], col[2]); }
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      if (V.view === 'mesh') {
        gl.uniform1f(G.u.uMode, 2); gl.uniform1f(G.u.uAlpha, 1);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.buf.wire); gl.drawElements(gl.LINES, g.wire.length, gl.UNSIGNED_INT, 0);
      } else {
        gl.uniform1f(G.u.uMode, flow ? 3 : 0); gl.depthMask(false); gl.enable(gl.CULL_FACE);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, G.buf.tri);
        gl.cullFace(gl.FRONT); gl.uniform1f(G.u.uAlpha, alpha * 0.5); gl.drawElements(gl.TRIANGLES, g.tri.length, gl.UNSIGNED_INT, 0);
        gl.cullFace(gl.BACK); gl.uniform1f(G.u.uAlpha, alpha); gl.drawElements(gl.TRIANGLES, g.tri.length, gl.UNSIGNED_INT, 0);
        gl.disable(gl.CULL_FACE); gl.depthMask(true);
      }
      gl.disable(gl.BLEND);
      }
      }
      label3D(ctx, P, Wd, Hd);
    } else {
      // Ohne WebGL: flache Striche nach Tiefe sortiert
      const c2 = cv.getContext('2d'); c2.setTransform(dpr, 0, 0, dpr, 0, 0); c2.fillStyle = '#000'; c2.fillRect(0, 0, Wd, Hd); c2.lineCap = 'round';
      const byKey = new Map(proj.map(p => [p[7], p])); const segs = [];
      r.tubes.forEach((t, ti) => { let prev = null; for (let i = 0; i < t.r.length; i++) { const q = byKey.get(ti + ':' + i) || null; if (prev && q && q[2] <= V.zcut && prev[2] <= V.zcut) segs.push([prev, q]); prev = q; } });
      segs.sort((u, v) => (u[0][2] + u[1][2]) - (v[0][2] + v[1][2]));
      for (const [a, b] of segs) { const f = ((a[2] + b[2]) / 2 - zmin) / Math.max(zmax - zmin, 1); c2.strokeStyle = `hsl(358, 70%, ${Math.round(19 + 25 * f)}%)`; c2.lineWidth = Math.max(1, (a[3] + b[3]) * sc); c2.beginPath(); c2.moveTo(a[0], a[1]); c2.lineTo(b[0], b[1]); c2.stroke(); }
    }
    // Freihand-Schere: der Kreis, den man gerade zieht
    if (V.lasso && V.lasso.length > 1) {
      ctx.save(); ctx.setLineDash([6, 5]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.fillStyle = 'rgba(255,255,255,.08)';
      ctx.beginPath(); ctx.moveTo(V.lasso[0][0], V.lasso[0][1]); for (const p of V.lasso) ctx.lineTo(p[0], p[1]); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
    }
    // Messen: Punkte als Ringe, Maßband mit Abstand, Winkelbogen, Kaliberring
    const place = (p) => { const q = P(p.x, p.y, p.z); q.push(p.r); return q; };
    const ring = (q, col, rr) => { ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1], rr, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = col; ctx.beginPath(); ctx.arc(q[0], q[1], 2.5, 0, Math.PI * 2); ctx.fill(); };
    const dot = (q, col) => ring(q, col, 5);
    const calRing = (q, col) => ring(q, col, Math.max(4, q[3] * sc));
    const pill = (txt, x, y, bg) => { ctx.font = '600 12px ui-monospace, "SF Mono", Menlo, monospace'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; const tw = ctx.measureText(txt).width; ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x - tw / 2 - 7, y - 11, tw + 14, 22, 11); ctx.fill(); ctx.fillStyle = '#fff'; ctx.fillText(txt, x, y); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; };
    const dashed = (qa, qb, col) => { ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(qa[0], qa[1]); ctx.lineTo(qb[0], qb[1]); ctx.stroke(); ctx.setLineDash([]); };
    const dist = (A, B) => Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z);
    const drawMeas = (m, col, bg) => {
      const q = m.pts.map(place);
      if (m.type === 'cal') {
        q.forEach(p => calRing(p, col)); m.pts.forEach((p, i) => pill(`Ø ${(2 * p.r).toFixed(1)}`, q[i][0], q[i][1] + Math.max(4, q[i][3] * sc) + 16, 'rgba(28,28,30,.85)'));
        if (q.length === 2) { dashed(q[0], q[1], col); pill(`${dist(m.pts[0], m.pts[1]).toFixed(1)} mm`, (q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2 - 16, bg); }
      } else if (m.type === 'dist') {
        q.forEach(p => dot(p, col));
        if (q.length === 2) { dashed(q[0], q[1], col); pill(`${dist(m.pts[0], m.pts[1]).toFixed(1)} mm`, (q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2 - 16, bg); }
      } else {
        q.forEach(p => dot(p, col));
        if (q.length >= 2) dashed(q[0], q[1], col);
        if (q.length === 3) {
          dashed(q[1], q[2], col);
          const [A, B, C] = m.pts, u = [A.x - B.x, A.y - B.y, A.z - B.z], w = [C.x - B.x, C.y - B.y, C.z - B.z];
          const ang = Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w) || 1)))) * 180 / Math.PI;
          const a1 = Math.atan2(q[0][1] - q[1][1], q[0][0] - q[1][0]), a2 = Math.atan2(q[2][1] - q[1][1], q[2][0] - q[1][0]);
          let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
          ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(q[1][0], q[1][1], 22, a1, a1 + d, d < 0); ctx.stroke();
          const mid = a1 + d / 2; pill(`${ang.toFixed(0)}°`, q[1][0] + Math.cos(mid) * 40, q[1][1] + Math.sin(mid) * 40, bg);
        }
      }
    };
    for (const m of V.meas) drawMeas(m, '#fff', '#0a84ff');
    if (V.mode === 'measure') {
      const live = { type: V.mtype, pts: V.pts.concat(V.hover ? [V.hover] : []) };
      if (live.pts.length) drawMeas(live, 'rgba(255,255,255,.8)', 'rgba(10,132,255,.8)');
      if (V.mtype === 'cal' && !V.pts.length && V.hover) { const q = place(V.hover); pill(`Ø ${(2 * V.hover.r).toFixed(1)} mm`, q[0], q[1] + Math.max(4, q[3] * sc) + 16, 'rgba(28,28,30,.85)'); }
    }
    $('v3dAng').textContent = `${V.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(V.lao))}°  ${V.cra >= 0 ? 'CRAN' : 'CAUD'} ${Math.abs(Math.round(V.cra))}°${V.zoom !== 1 ? `  ×${V.zoom.toFixed(1)}` : ''}`;
    $('v3dReset').style.display = V.hidden.size || V.meas.length || V.cut > 0 ? '' : 'none';
  }
  // Nächster Gefäßpunkt (Mittellinie) zum Zeiger: innerhalb des Gefäßes oder bis 24 px daneben
  function nearest3D(cx, cy) {
    let best = null, bd = Infinity;
    for (const q of V.proj) { if (q[2] > V.zcut) continue; const d = Math.hypot(q[0] - cx, q[1] - cy) - Math.max(0, q[3] * V.sc - 2); if (d < bd) { bd = d; best = q; } }
    if (!best || bd > 24) return null;
    return { x: best[4], y: best[5], z: best[6], r: best[3], q: best };
  }
  // Punkt auf der Gefäßoberfläche unter dem Zeiger: seitlicher Versatz zur Mittellinie in der
  // Bildebene, dazu die Höhe der Röhre zum Betrachter hin – der Punkt bleibt beim Drehen an der Wand.
  function surface3D(cx, cy) {
    const n = nearest3D(cx, cy); if (!n) return null;
    const q = n.q, R = V.R, rr = q[3]; let dx = (cx - q[0]) / V.sc, dy = -(cy - q[1]) / V.sc;
    const d2 = dx * dx + dy * dy; let dz;
    if (d2 < rr * rr) dz = Math.sqrt(rr * rr - d2); else { const f = rr / Math.sqrt(d2); dx *= f; dy *= f; dz = 0; }
    // zurück in Weltkoordinaten: R ist orthonormal, also R^T
    return { x: n.x + R[0][0] * dx + R[1][0] * dy + R[2][0] * dz, y: n.y + R[0][1] * dx + R[1][1] * dy + R[2][1] * dz, z: n.z + R[0][2] * dx + R[1][2] * dy + R[2][2] * dz, r: rr };
  }
  function pick3D(cx, cy) {
    const p = V.mtype === 'cal' ? nearest3D(cx, cy) : surface3D(cx, cy); if (!p) return;
    V.pts.push({ x: p.x, y: p.y, z: p.z, r: p.r });
    const need = V.mtype === 'angle' ? 3 : 2;
    if (V.pts.length >= need) { V.meas.push({ type: V.mtype, pts: V.pts }); V.pts = []; }
  }
  function lassoCut() {
    const L = V.lasso; V.lasso = null; if (!L || L.length < 3) return;
    const inside = (x, y) => { let c = false; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const [xi, yi] = L[i], [xj, yj] = L[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
    let n = 0; for (const q of V.proj) if (q[2] <= V.zcut && inside(q[0], q[1])) { V.hidden.add(q[7]); n++; }
    if (n) { uploadHidden(); $('v3dHint').textContent = `${n} Punkte weggeschnitten – „Zurücksetzen“ holt alles zurück`; }
  }
  function zoom3D(f, cx, cy) {
    const z = Math.max(0.4, Math.min(8, V.zoom * f)), k = z / V.zoom; V.zoom = z;
    // um den Zeiger zoomen: der Punkt darunter bleibt stehen
    const Wd = $('v3dCanvas').clientWidth, Hd = $('v3dCanvas').clientHeight;
    if (cx !== undefined) { V.pan[0] = cx - Wd / 2 - (cx - Wd / 2 - V.pan[0]) * k; V.pan[1] = cy - Hd / 2 - (cy - Hd / 2 - V.pan[1]) * k; }
  }
  { const cv = $('v3dCanvas'); const ptrs = new Map(); const local = (e) => { const rc = cv.getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => { ptrs.set(e.pointerId, [e.clientX, e.clientY]); V.auto = false; if (ptrs.size === 1) { V.drag = [e.clientX, e.clientY]; V.dragPan = V.mode === 'pan' || e.button === 2 || e.shiftKey; V.moved = 0; V.anim = null; if (V.mode === 'cut') V.lasso = [local(e)]; } cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      if (V.mode === 'measure') V.hover = V.mtype === 'cal' ? nearest3D(...local(e)) : surface3D(...local(e));
      if (!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (ptrs.size >= 2) {
        // Zwei Finger: Pinch zoomt, gemeinsames Ziehen verschiebt
        V.lasso = null; const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]), cen = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const rc = cv.getBoundingClientRect();
        if (V.pinch) { zoom3D(d / V.pinch, cen[0] - rc.left, cen[1] - rc.top); V.pan[0] += cen[0] - V.pinchC[0]; V.pan[1] += cen[1] - V.pinchC[1]; }
        V.pinch = d; V.pinchC = cen; return;
      }
      if (!V.drag) return; const dx = e.clientX - V.drag[0], dy = e.clientY - V.drag[1]; V.drag = [e.clientX, e.clientY]; V.moved += Math.abs(dx) + Math.abs(dy);
      if (V.mode === 'cut' && V.lasso) { V.lasso.push(local(e)); return; }
      if (V.dragPan) { V.pan[0] += dx; V.pan[1] += dy; return; }
      V.lao = Math.max(-95, Math.min(95, V.lao + dx * 0.4)); V.cra = Math.max(-45, Math.min(45, V.cra + dy * 0.3)); });
    const up = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) { V.pinch = null; V.pinchC = null; } if (!ptrs.size) { if (V.mode === 'cut') lassoCut(); else if (V.drag && V.moved < 4 && V.mode === 'measure') pick3D(...local(e)); V.drag = null; V.dragPan = false; } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', () => { V.hover = null; });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); zoom3D(Math.exp(-e.deltaY * 0.0015), ...local(e)); }, { passive: false });
    cv.addEventListener('dblclick', () => { if (V.mode === 'measure') { V.meas = []; V.pts = []; } else { V.zoom = 1; V.pan = [0, 0]; } });
    $('v3dAlpha').addEventListener('input', () => setGlass3D(+$('v3dAlpha').value / 100)); setGlass3D(V.glass);
    $('v3dColBtn').addEventListener('click', (e) => { e.stopPropagation(); $('v3dColPop').classList.toggle('open'); });
    $('v3dColPop').addEventListener('click', (e) => { e.stopPropagation(); const b = e.target.closest('button'); if (b) setCol3D(b.dataset.col); });
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#v3dColPop, #v3dColBtn')) $('v3dColPop').classList.remove('open'); });
    $('v3dMesh').addEventListener('click', () => setView3D(V.view === 'mesh' ? 'solid' : 'mesh'));
    $('v3dFlow').addEventListener('click', () => setFlow3D(!V.flow));
    $('v3dModes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode3D(b.dataset.mode); });
    $('v3dMeas').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMeasType(b.dataset.mt); });
    $('v3dReset').addEventListener('click', () => { V.hidden = new Set(); uploadHidden(); V.meas = []; V.pts = []; V.cut = 0; setMode3D(V.mode); }); }
  function planeStored() { if (CathSimLink.solo) return 0; try { const v = localStorage.getItem('cathsim.plane'); return v === null ? 2 : +v; } catch (e) { return 2; } }

  function loop(ts) {
    if (!T.running) return;
    if (CathSimCT.active) { CathSimCT.render(T.dirty); T.dirty = false; requestAnimationFrame(loop); return; }
    if (CathSimUS.active) { const dtu = Math.min(0.1, (ts - T.last) / 1000 || 0.016); T.last = ts; CathSimUS.tick(dtu); if (!T.usLast || ts - T.usLast > 45) { T.usLast = ts; CathSimUS.render(); } requestAnimationFrame(loop); return; }
    const dt = Math.min(0.1, (ts - T.last) / 1000 || 0.016); T.last = ts;
    const t0 = performance.now(); const fresh = E.ex.cs_tick(dt); T.stats.tick += performance.now() - t0; T.stats.tickN++;
    if (fresh || T.dirty) { const t1 = performance.now(); readFrame(); T.noisePhase++; if (T.snap.mode === 'dsa') readHud(); recordSeries(); T.stats.frame += performance.now() - t1; T.stats.frameN++; }
    if (ts - T.lastHud > 60 || fresh || T.dirty) { const t0 = performance.now(); readHud(); T.lastHud = ts; updateBody(); updateHud(); if (SR.rec && !T.hud.subtracted) recordSeries(); T.stats.hud += performance.now() - t0; T.stats.hudN++; }
    if (fresh || T.dirty) {
      const t2 = performance.now();
      CathSimFluoro.render(fluoro, withMask(T.snap), T.body, { pulse: T.hud.pulse, fluoroOn: T.hud.fluoroOn, noisePhase: T.noisePhase, motion: SR.rec ? T.hud.elapsed - SR.rec.t0 : 0 });
      // Zweite Ebene: nur im Kopf-/Halsbereich oder wenn fest eingeschaltet
      const bi = !!(T.hud && T.hud.biplane); $('view').classList.toggle('bi', bi);
      if (bi) { E.ex.cs_frame_b(); T.snapB = E.result(); updateBodyB(); CathSimFluoro.render($('fluoroB'), T.snapB, T.bodyB, { pulse: T.hud.pulse, fluoroOn: T.hud.fluoroOn, noisePhase: T.noisePhase + 7, motion: SR.rec ? T.hud.elapsed - SR.rec.t0 : 0 });
        const cb = T.hud.carmB; $('labB').textContent = `B  ${cb.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(cb.lao))}°   ${cb.cranial >= 0 ? 'CRA' : 'CAU'} ${Math.abs(Math.round(cb.cranial))}°`; }
      T.dirty = false; T.stats.render += performance.now() - t2; T.stats.renderN++;
    }
    CathSimFluoro.renderStrip($('stripCanvas'), T.hud);
    if (T.hud && T.hud.show3D && !V.open) open3D();
    tickSeries(ts); $('bMaskOff').style.display = SR.mask ? '' : 'none';
    if (V.open) draw3D();
    const col = CathSimFluoro.renderECG($('ecg'), T.hud.vitals, T.hud.elapsed);
    requestAnimationFrame(loop);
  }
  function startLoop() { T.running = true; T.last = performance.now(); T.stats = { tick: 0, tickN: 0, frame: 0, frameN: 0, hud: 0, hudN: 0, render: 0, renderN: 0 }; requestAnimationFrame(loop); }
  function stopLoop() { T.running = false; }

  let pointerDown = false;
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { pointerDown = false; T.dirty = true; }, true);
  // Knopftext nur ändern, wenn er sich ändert und gerade niemand drückt – sonst ersetzt die Anzeige
  // den Text unter dem Mauszeiger mitten im Klick, und mancher Browser verwirft den Klick.
  function setText(id, t) { const el = $(id); if (pointerDown || el.textContent === t) return; el.textContent = t; }
  function setHTML(id, html) { const el = $(id); if (pointerDown || el.dataset.sig === html) return; el.dataset.sig = html; el.innerHTML = html; }
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const fmtD = (t) => { const d = new Date(t); return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`; };
  const FD = [48, 42, 31, 27, 22, 19, 15, 11];   // Detektorformate in cm; Bildfeld im Patienten = 7 mm je cm
  function updateHud() {
    if (T.hud) { const pm = { single: '0', biplane: '1', automatic: '2' }[T.hud.planeMode]; document.querySelectorAll('#planes button').forEach(b => b.classList.toggle('lit', b.dataset.plane === pm));
      $('bRot').textContent = T.hud.rotating ? '3D-Rotation läuft …' : '3D-Rotation'; }
    const h = T.hud, c = h.carm, m = T.snap ? T.snap.mode : 'fluoro';
    $('title').textContent = h.title;
    $('fluoro').classList.toggle('acq', !!h.subtracted); $('fluoroB').classList.toggle('acq', !!h.subtracted);
    $('hudTL').textContent = `${c.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(c.lao))}°   ${c.cranial >= 0 ? 'CRA' : 'CAU'} ${Math.abs(Math.round(c.cranial))}°\nFOV ${Math.round(c.fov)} mm\n${m === 'dsa' ? 'DSA' : (m.startsWith('roadmap') ? 'ROADMAP' : '')}\n${Math.round(h.pulse)} P/s   ${Math.round(h.hr)}/min`;
    $('hudTR').innerHTML = `<span style="color:${h.fluoroOn ? '#ff8a2a' : 'rgba(255,255,255,.35)'};font-weight:700">STRAHLUNG ${ic(h.fluoroOn ? 'dot' : 'circle')}</span>\n${fmt(h.caseTime)}\nDL ${h.fluoroSeconds.toFixed(1)} s\nDFP ${h.dap.toFixed(2)} Gy·cm²\nKa ${Math.round(h.ka)} mGy\nKM ${Math.round(h.km)} ml${h.hasAneurysm && (!CathSimLink.solo || h.packing > 0.005) ? `\n<span class="pk">Packung ${Math.round(h.packing * 100)} % · Verschluss ${Math.round((h.occl || 0) * 100)} %</span>` : ''}`;
    const act = h.devices[h.active];
    $('hudBL').innerHTML = `${h.tip}<br><span class="mono" style="font-weight:400;color:rgba(255,255,255,.5)">${act ? `${act.name} · ${Math.round(act.ins)} mm · ${Math.round(act.rot * 180 / Math.PI)}°${act.kind === 'flowDiverter' && act.deployed > 0 ? ` · Verdrehung ${Math.round((act.twist || 0) * 180 / Math.PI)}°` : ''}` : ''}</span>${act ? moveHTML(h.active) : ''}${L.allowed && !CathSimLink.solo ? `<br><span style="color:var(--accent2);font-weight:600">${ic('phone')} ${L.allowed} steuert</span>` : ''}`;
    const v = h.vitals; const cls = (v.shock > 0.55 || (v.arr || 0) >= 0.7) ? 'red' : ((v.shock > 0.25 || (v.arr || 0) > 0.25) ? 'orange' : '');
    $('vitals').className = cls; $('vHr').textContent = Math.round(v.hr); $('vRr').textContent = `${Math.round(v.sys)}/${Math.round(v.dia)}`; $('vSp').textContent = Math.round(v.spo2);
    $('vHr').style.color = v.hr > 110 ? (cls === 'red' ? '#ff5a5a' : '#ffa030') : '#fff'; $('vRr').style.color = v.sys < 95 ? (cls === 'red' ? '#ff5a5a' : '#ffa030') : '#fff';
    // Bilanz einmal von selbst öffnen – aber nicht mitten in eine Serie hinein.
    if ((h.completed || h.dead) && !debriefShown && !h.subtracted && !SR.open) { debriefShown = true; logActivity('end', { result: h.completed ? 'Ziel erreicht' : 'abgebrochen – Komplikation', dur: caseT0 ? Math.round((Date.now() - caseT0) / 1000) : 0 }); if (h.completed) postDone(h); else offerCaseSurvey(); setTimeout(() => { if (T.hud && (T.hud.completed || T.hud.dead) && !T.hud.subtracted && !SR.open) openDebrief(T.hud); }, 1500); }
    { const b = $('bDebrief'); const txt = h.completed ? 'Bilanz des Falls' : 'Stand des Falls'; if (b.dataset.txt !== txt) { b.dataset.txt = txt; b.innerHTML = `${ic('flag')} ${txt}`; b.classList.toggle('lit', !!h.completed); } }
    { const km = h.km, cls = km >= 300 ? 'bad' : (km >= 200 ? 'warn' : '');
      setHTML('stats', `<div><b class="${cls}">${Math.round(km)} ml</b><span>Kontrastmittel</span></div><div><b>${fmt(h.fluoroSeconds)}</b><span>Durchleuchtung</span></div><div><b>${h.dap.toFixed(2)}</b><span>DFP Gy·cm²</span></div>`); }
    setHTML('badges', (h.force > 0.15 ? `<span class="badge ${h.force > 0.7 ? 'red' : 'warn'}">${ic('warn')} Widerstand</span> ` : '') + (h.completed ? `<span class="badge ok">${ic('check')} Ziel erreicht</span>` : ''));
    const msg = $('msg'); if (h.dead) { msg.innerHTML = ic('stop') + ' Patient verstorben – Fall beenden'; msg.className = 'on danger'; } else if (h.alert) { msg.innerHTML = ic(h.alert.k === 'danger' ? 'stop' : (h.alert.k === 'success' ? 'check' : 'warn')) + ' ' + h.alert.t.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])); msg.className = 'on ' + h.alert.k; } else msg.className = '';
    setHTML('devices', h.devices.map(d => `<button class="dev ${d.i === h.active ? 'active' : ''}${d.inserted ? ' inserted' : ''}" data-dev="${d.i}"><span>${d.wire ? '╱' : '▭'}</span><span class="n">${vdot(d.vendor)}${d.name}<span class="d">${d.desc}</span></span><span class="mm">${d.inserted ? (d.kind === 'flowDiverter' && d.deployed > 0.01 && d.deployed < 0.999 ? `${Math.round(d.deployed * 100)} % frei${d.deployed < d.ponr ? ' · einfangbar' : ' · PONR'}` : Math.round(d.ins) + ' mm') : ''}</span></button>`).join(''));
    setHTML('shapes', act && act.shapeable ? `<span style="width:100%;font-size:9px;letter-spacing:.1em;color:rgba(255,255,255,.5)">SPITZE FORMEN${act.inserted ? ' · erst herausziehen' : ''}</span>` + h.shapes.map(s => `<button class="${(s.d < 0 ? act.stock : (!act.stock && Math.abs(act.tip - s.d) < 1)) ? 'lit' : ''}" data-shape="${s.d}">${s.l}</button>`).join('') : '');
    // Roadmap-Knopf blau, solange die Roadmap gewählt ist (Maske wird aufgenommen oder subtrahiert)
    $('bFluoro').classList.toggle('lit', h.fluoroOn); $('bRoad').classList.toggle('lit', !!(h.roadmapArmed || h.roadmapActive));
    // Befehle gehören zum aktiven Instrument – wie die Freisetzung beim Stent. Ablösen geht auch,
    // wenn gerade der Mikrokatheter gewählt ist: es betrifft den Coil, der in ihm steckt.
    const coilIn = (act && act.inserted && (act.kind === 'coil' || act.kind === 'web')) ? act : h.devices.find(x => x.inserted && (x.kind === 'coil' || x.kind === 'web'));
    const canDetach = !!coilIn;
    const canAsp = !!(act && act.inserted && act.kind === 'aspirationCatheter');
    $('bDetach').style.display = canDetach ? '' : 'none'; $('bAsp').style.display = canAsp ? '' : 'none';
    if (canDetach) { setText('bDetach', `${coilIn.name} ablösen`); $('bDetach').classList.toggle('lit', !!h.coilReady); }
    if (canAsp) setText('bAsp', `${act.name}: aspirieren`);
    // Karotisstent: Freisetzung durch Rückzug der Applikatorschleuse. Der Knopf gehört zum Stent,
    // der eingeführt ist – egal, welches Instrument gerade gewählt ist.
    const isCas = (x) => x && x.inserted && x.kind === 'stent' && x.od >= 1 && x.deployed < 0.999;
    const cas = isCas(act) ? act : h.devices.find(isCas);
    const canSheath = !!cas; T.sheathIdx = cas ? cas.i : -1;
    $('sheathRow').style.display = canSheath ? '' : 'none';
    if (canSheath) setText('bSheathBack', cas.deployed > 0.01 ? `Applikator zurück · ${Math.round(cas.deployed * 100)} % frei` : 'Applikator 2 mm zurück');
    // Ballon: der gewählte, sonst der eingeführte (ein gefüllter zuerst)
    const isBal = (x) => x && x.inserted && x.kind === 'balloon';
    const bal = isBal(act) ? act : (h.devices.find(x => isBal(x) && x.inflation > 0.05) || h.devices.find(isBal));
    T.balloonIdx = bal ? bal.i : -1;
    const canBalloon = !!bal;
    $('balloonRow').style.display = canBalloon ? '' : 'none';
    // Tigertriever: am Griff öffnen und schließen, Rastung für Rastung
    const isAdj = (x) => x && x.inserted && x.adj && x.deployed >= 0.99;
    const adj = isAdj(act) ? act : h.devices.find(isAdj);
    T.expandIdx = adj ? adj.i : -1;
    $('expandRow').style.display = adj ? '' : 'none';
    if (adj) setText('bOpen', `Öffnen · ${adj.exp}/${adj.expN} · ${adj.expMM.toFixed(1).replace('.', ',')} mm`);
    // Kleber (MMA) und TACE-Gemisch laufen über denselben Knopf: gedrückt halten, es fließt.
    const isChemo = !!(act && act.kind === 'chemoEmbolic'), canGlue = !!(act && (act.kind === 'liquidEmbolic' || isChemo)), g = T.hud.glue, ch = T.hud.chemo;
    $('glueRow').style.display = canGlue ? '' : 'none';
    setText('bGlue', isChemo ? 'Gemisch injizieren (gedrückt halten)' : 'Kleber injizieren (gedrückt halten)');
    $('glueInfo').classList.toggle('on', !!(ch ? (canGlue || ch.ml > 0) : (g && (canGlue || g.ml > 0))));
    if (ch) {
      // TACE: wie viel liegt wo, wie weit steht der Fluss, welcher Herd ist versorgt
      const el = $('glueInfo'), pct = Math.round(ch.frac * 100);
      const html = `Gemisch ${ch.ml.toFixed(1)} ml${ch.site ? ` · ${esc(ch.site)}: <span class="${ch.frac >= 0.999 ? 'bad' : (ch.frac > 0.5 ? 'warn' : '')}">${ch.frac >= 0.999 ? 'Stase' : 'Fluss ' + (100 - pct) + ' %'}</span>` : ''}${ch.reflux > 0.25 ? ' · <span class="bad">Reflux</span>' : ''}` +
        `<br>${ch.tumors.map(t => `<span class="${t.treated ? 'ok' : ''}">${t.treated ? ic('check') : ''} ${esc(t.name)}${t.treated ? '' : (t.frac > 0 ? ` ${Math.round(t.frac * 100)} %` : '')}</span>`).join(' · ')}`;
      if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
    } else if (g) { const el = $('glueInfo'), html = `Kleber ${g.ml.toFixed(2)} ml${g.active ? ` · Front ${Math.round(g.front)} mm · <span class="${g.reflux > 12 ? 'bad' : (g.reflux > 4 ? 'warn' : '')}">Reflux ${g.reflux.toFixed(0)} mm</span>` : ''}${g.stuck ? ' · <span class="bad">Katheter klebt</span>' : ''}${g.hasMembrane ? `<br>Membran erreicht: ${Math.round(g.membrane * 100)} %` : ''}`; if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; } }
    if (canBalloon) { setText('bInflate', bal.burst ? 'Ballon geplatzt' : `Füllen · ${Math.round(bal.atm)} atm`); $('bInflate').classList.toggle('lit', bal.inflation > 0.05); $('bInflate').disabled = !!bal.burst; }
    // Der Compliance-Zettel liegt bei, sobald gefüllt wird: welcher Durchmesser bei welchem Druck, und wo der Berstdruck ist.
    const showChart = canBalloon && (bal.inflation > 0.05 || bal.burst);
    $('balloonChart').style.display = showChart ? '' : 'none';
    if (showChart) {
      const rows = (act.chart || []).map(([atm, mm]) => { const cls = Math.abs(atm - act.rbp) < 0.01 ? 'rbp' : (Math.abs(atm - act.np) < 0.01 ? 'np' : ''); const now = !act.burst && Math.abs(atm - act.atm) <= (act.np >= 4 ? 1 : 0.25) ? ' now' : ''; return `<tr class="${cls}${now}"><td>${atm % 1 ? atm.toFixed(1) : atm} atm${cls === 'np' ? ' · NP' : cls === 'rbp' ? ' · RBP' : ''}</td><td>${mm.toFixed(2)} mm</td></tr>`; }).join('');
      setHTML('balloonChart', `<div class="ct"><span>COMPLIANCE ${esc(act.name)}</span><span>${act.burst ? '' : `${act.atm.toFixed(1)} atm · ${(act.mm || 0).toFixed(2)} mm`}</span></div><table>${rows}</table>${act.burst ? '<div class="burst">Ballon geplatzt – entfernen</div>' : (act.atm > act.rbp ? '<div class="burst">über dem Berstdruck</div>' : '')}`);
    }
    $('vLao').textContent = `${c.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(c.lao))}°`; $('vCra').textContent = `${c.cranial >= 0 ? 'CRAN' : 'CAUD'} ${Math.abs(Math.round(c.cranial))}°`;
    setHTML('fovs', FD.map(cm => `<button class="${Math.abs(c.fov - cm * 7) < 6 ? 'lit' : ''}" data-fov="${cm * 7}">${cm}</button>`).join(''));
    setHTML('events', h.events.slice().reverse().map(e => `<div class="${e.k}">${e.t}</div>`).join(''));
    $('stripLoc').textContent = h.tip;
  }

  // Bedienung
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return; const d = b.dataset; const ex = E.ex;
    if (d.allow !== undefined) { L.allowed = d.allow; L.lead = d.allow; renderWho(); return; }
    if (!T.running) return;
    try { stationCommand(b, d, ex); } catch (err) { engineFault(err, b.id || JSON.stringify(d)); }
  });
  // Ein Fehler in der Engine darf nicht stumm verpuffen: er steht im Meldungskasten und im Protokoll.
  function engineFault(err, what) {
    const t = `Fehler bei „${what}“: ${err && err.message ? err.message : err}`; console.error(t, err);
    const msg = $('msg'); msg.innerHTML = ic('stop') + ' ' + esc(t); msg.className = 'on danger'; setTimeout(() => { if (msg.innerHTML.includes('Fehler bei')) msg.className = ''; }, 12000);
    T.faults = (T.faults || []); T.faults.push({ t: Date.now(), what, err: String(err && err.stack || err) });
  }
  // Serie und 3D-Lauf laufen, solange der Auslöser gedrückt ist (Knopf, Taste D, Handy)
  // Serie läuft, solange der Knopf gehalten wird; ein kurzer Tipp ergibt eine kurze Serie (mindestens 1,5 s).
  const SH = { t0: 0, timer: 0 };
  function seriesHold(on) { if (!T.running) return; const ex = E.ex; if (!ex.cs_series) { if (on) ex.cs_dsa(); return; }
    clearTimeout(SH.timer); SH.timer = 0;
    if (on) { SH.t0 = performance.now(); ex.cs_series(1); return; }
    const rest = 1500 - (performance.now() - SH.t0);
    if (rest > 0) SH.timer = setTimeout(() => { SH.timer = 0; try { if (T.running) E.ex.cs_series(0); } catch (err) { engineFault(err, 'bDSA'); } }, rest); else ex.cs_series(0); }
  function rotHold(on) { if (!T.running) return; if (on) { if (!(T.hud && T.hud.rotating)) run3D(); } else if (E.ex.cs_run3d_stop) E.ex.cs_run3d_stop(); }
  function holdBtn(id, fn) { const b = $(id); if (!b) return; let on = false;
    const end = () => { if (!on) return; on = false; b.classList.remove('held'); try { fn(false); } catch (err) { engineFault(err, id); } };
    b.addEventListener('pointerdown', (e) => { if (!T.running || on) return; on = true; b.classList.add('held'); try { b.setPointerCapture(e.pointerId); } catch (_) {} try { fn(true); } catch (err) { engineFault(err, id); } });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, end);
    b.addEventListener('contextmenu', (e) => e.preventDefault()); window.addEventListener('blur', end); }
  holdBtn('bDSA', seriesHold); holdBtn('bRot', rotHold);
  function stationCommand(b, d, ex) {
    if (d.dev !== undefined) ex.cs_select(+d.dev);
    else if (d.adv) ex.cs_advance(+d.adv, -1);
    else if (d.tq) ex.cs_torque(+d.tq, -1);
    else if (d.lao) { const c = T.hud.carm; ex.cs_carm(c.lao + (+d.lao), c.cranial, c.fov); }
    else if (d.cra) { const c = T.hud.carm; ex.cs_carm(c.lao, c.cranial + (+d.cra), c.fov); }
    else if (d.fov) { const c = T.hud.carm; ex.cs_carm(c.lao, c.cranial, +d.fov); }
    else if (d.shape !== undefined) ex.cs_shape(T.hud.active, +d.shape);
    else if (b.id === 'bFluoro') ex.cs_fluoro(T.hud.fluoroOn ? 0 : 1);
    else if (b.id === 'bKM') ex.cs_inject(6);
    else if (b.id === 'bRoad') ex.cs_roadmap();
    else if (b.id === 'bAsp') ex.cs_aspirate();
    else if (b.id === 'bDetach') ex.cs_detach();
    else if (b.id === 'bWithdraw') ex.cs_withdraw(T.hud.active);
    else if (b.id === 'bCenter') ex.cs_center();
    else if (b.id === 'bRot') { /* gehaltener Knopf, siehe holdBtn */ }
    else if (d.sdel !== undefined) { deleteSeries(+d.sdel); return; }
    else if (b.id === 'svPrev' || b.id === 'svNext') { const i = SR.list.indexOf(SR.open) + (b.id === 'svPrev' ? -1 : 1); openSeries(i); return; }
    else if (b.id === 'svPlay') { SR.play = !SR.play; SR.lastPlay = performance.now(); drawSeries(); return; }
    else if (b.id === 'svBest') { if (SR.open) { let bi = 0, bv = -1; SR.open.frames.forEach((f, i) => { const v = frameFill(f.snap); if (v > bv) { bv = v; bi = i; } }); SR.play = false; SR.idx = bi; drawSeries(); } return; }
    else if (b.id === 'svMask') { if (SR.open) useMask(SR.open.frames[SR.idx]); }
    else if (b.id === 'svMeasure') { setSeriesMeasure(!SR.measure); return; }
    else if (b.id === 'svClose') { closeSeries(); return; }
    else if (b.id === 'bMaskOff') { SR.mask = null; renderSeriesList(); }
    else if (b.id === 'bSheathBack') ex.cs_sheath(T.sheathIdx >= 0 ? T.sheathIdx : T.hud.active, 2);
    else if (b.id === 'bInflate') ex.cs_inflate(T.balloonIdx >= 0 ? T.balloonIdx : T.hud.active, 0.125);
    else if (b.id === 'bDeflate') ex.cs_inflate(T.balloonIdx >= 0 ? T.balloonIdx : T.hud.active, -2);
    else if (b.id === 'bOpen' || b.id === 'bShut') ex.cs_expand(T.expandIdx >= 0 ? T.expandIdx : T.hud.active, b.id === 'bOpen' ? 1 : -1);
    else if (b.id === 'v3dSug') { if (V.recon && V.recon.suggest) { V.anim = V.recon.suggest; V.auto = false; } return; }
    else if (b.id === 'v3dAdopt') { ex.cs_adopt(V.lao, V.cra); close3D(); }
    else if (b.id === 'v3dClose') { close3D(); return; }
    else if (d.plane !== undefined) { ex.cs_plane(+d.plane); try { localStorage.setItem('cathsim.plane', d.plane); } catch (e) {} }
    else return;
    T.dirty = true;
  }
  const held = new Set();
  const keyT0 = {};
  // Tippt jemand in ein Textfeld (Feedback, Anmeldung, Kommentar) oder ist ein Fenster mit Eingabe offen,
  // gehören die Tasten dem Text – nicht der Steuerung.
  window.CS_typing = (ev) => { const t = ev.target; if (!t) return false; const tag = (t.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable || !!(t.closest && t.closest('.modal.on, #admin.on')); };
  document.addEventListener('keydown', (ev) => {
    if (!T.running || window.CS_typing(ev)) return;
    held.add(ev.key); const fine = held.has('f') || held.has('F'); const ex = E.ex; let used = true;
    // Pfeiltasten: erst feine Schritte, nach gut einer halben Sekunde Halten schnell
    if (!ev.repeat) keyT0[ev.key] = performance.now();
    const long = ev.repeat && performance.now() - (keyT0[ev.key] || 0) > 600;
    const stepMM = fine ? 0.5 : (long ? 4 : 1.5), stepRad = fine ? 0.03 : (long ? 0.2 : 0.08);
    switch (ev.key) {
      case 'ArrowUp': ex.cs_advance(stepMM, -1); break;
      case 'ArrowDown': ex.cs_advance(-stepMM, -1); break;
      case 'ArrowLeft': ex.cs_torque(-stepRad, -1); break;
      case 'ArrowRight': ex.cs_torque(stepRad, -1); break;
      case ' ': if (!ev.repeat) ex.cs_fluoro(T.hud.fluoroOn ? 0 : 1); break;
      case 'c': if (!ev.repeat) ex.cs_inject(6); break;
      case 'd': if (!ev.repeat) seriesHold(true); break;
      case 'r': if (!ev.repeat) ex.cs_roadmap(); break;
      case 'x': if (!ev.repeat) ex.cs_aspirate(); break;
      case 'a': if (!ev.repeat) ex.cs_detach(); break;
      case 'Tab': if (!ev.repeat) ex.cs_select((T.hud.active + 1) % T.hud.devices.length); break;
      case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': ex.cs_select(+ev.key - 1); break;
      default: used = false;
    }
    if (used) { ev.preventDefault(); T.dirty = true; }
  });
  document.addEventListener('keyup', (ev) => { held.delete(ev.key); if (ev.key === 'd' || ev.key === 'D') seriesHold(false); });
  // Ziehen im Bild fährt den Tisch. Zwei Finger zoomen um die Stelle zwischen den Fingern: während der Geste
  // stufenlos, beim Loslassen rastet das nächste Detektorformat (FD) ein. In einer laufenden Aufnahme bleibt es fest.
  let drag = null, pz = null, pzAnim = 0; const pts = new Map();
  const pzGeo = () => { const r = fluoro.getBoundingClientRect(), [a, b] = [...pts.values()]; return { d: Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1])), c: [(a[0] + b[0]) / 2 - r.left - r.width / 2, (a[1] + b[1]) / 2 - r.top - r.height / 2], side: Math.min(r.width, r.height) }; };
  const fdNext = (fov, from) => { const near = FD.reduce((m, cm) => Math.abs(Math.log(cm * 7 / fov)) < Math.abs(Math.log(m * 7 / fov)) ? cm : m);
    // Eine deutliche Geste wechselt mindestens ein Format, auch wenn das bisherige noch das nächste wäre
    if (Math.abs(near * 7 - from) < 6 && Math.abs(Math.log(fov / from)) > 0.08) { const k = FD.indexOf(near) + (fov < from ? 1 : -1); return FD[k] || near; } return near; };
  // Bildfeld ändern und den Tisch so mitführen, dass der Punkt unter q0 danach unter q1 liegt
  function zoomTo(fov, q0, q1, side) { const c = T.hud.carm, f = Math.max(FD[FD.length - 1] * 7, Math.min(FD[0] * 7, fov)), k = c.sod / c.sid / side;
    E.ex.cs_carm(c.lao, c.cranial, f); E.ex.cs_table(q1[0] * f * k - q0[0] * c.fov * k, q1[1] * f * k - q0[1] * c.fov * k, 0); readHud(); T.dirty = true; }
  function fdPill(t) { $('fdPill').textContent = t; $('fdPill').classList.add('on'); clearTimeout(fdPill.t); fdPill.t = setTimeout(() => $('fdPill').classList.remove('on'), 1100); }
  function pzEnd() { const g = pz; pz = null; if (!g) return; const from = T.hud.carm.fov, cm = fdNext(from, g.fov0), t0 = performance.now(); fdPill(`FD ${cm} cm`);
    (function step() { const u = Math.min(1, (performance.now() - t0) / 160); if (T.hud) zoomTo(from + (cm * 7 - from) * u, g.c, g.c, g.side); if (u < 1 && T.hud) pzAnim = requestAnimationFrame(step); else { T.pinch = false; pzAnim = 0; } })(); }
  fluoro.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, [e.clientX, e.clientY]); try { fluoro.setPointerCapture(e.pointerId); } catch (_) {}
    if (pts.size === 1) { drag = [e.clientX, e.clientY]; return; } drag = null;
    if (pts.size === 2 && T.hud && !T.hud.subtracted && !T.hud.rotating) { cancelAnimationFrame(pzAnim); const g = pzGeo(); pz = { d: g.d, c: g.c, side: g.side, fov0: T.hud.carm.fov }; T.pinch = true; } });
  fluoro.addEventListener('pointermove', (e) => { if (!pts.has(e.pointerId) || !T.hud) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pz && pts.size >= 2) { const g = pzGeo(); zoomTo(T.hud.carm.fov * pz.d / g.d, pz.c, g.c, g.side); pz.d = g.d; pz.c = g.c; fdPill(`FD ${fdNext(T.hud.carm.fov, pz.fov0)} cm`); return; }
    if (!drag) return; const c = T.hud.carm; const side = Math.min(fluoro.clientWidth, fluoro.clientHeight); const k = c.fov / side * c.sod / c.sid; E.ex.cs_table((e.clientX - drag[0]) * k, (e.clientY - drag[1]) * k, 0); drag = [e.clientX, e.clientY]; T.dirty = true; });
  const ptUp = (e) => { pts.delete(e.pointerId); drag = null; if (pts.size < 2) pzEnd(); };
  fluoro.addEventListener('pointerup', ptUp); fluoro.addEventListener('pointercancel', ptUp);
  for (const ev of ['gesturestart', 'gesturechange']) $('view').addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  // Mobil-Ansicht: Doppeltipp schaltet zwischen Bedienen und ganzem Bild um
  if (CathSimLink.solo) { let t = 0, at = [0, 0]; for (const id of ['fluoro', 'svCanvas']) $(id).addEventListener('click', (e) => { if (SR.measure && id === 'svCanvas') return; const now = performance.now(); if (now - t < 320 && Math.hypot(e.clientX - at[0], e.clientY - at[1]) < 30) { t = 0; parent.postMessage({ solo: 'voll' }, location.origin); } else { t = now; at = [e.clientX, e.clientY]; } }); }
  // Zweite Ebene: derselbe Tisch, gezogen im Rahmen dieser Ebene
  { const fB = $('fluoroB'); let dragB = null;
    fB.addEventListener('pointerdown', (e) => { dragB = [e.clientX, e.clientY]; fB.setPointerCapture(e.pointerId); });
    fB.addEventListener('pointermove', (e) => { if (!dragB || !T.hud) return; const c = T.hud.carmB; const side = Math.min(fB.clientWidth, fB.clientHeight); const k = c.fov / side * T.hud.carm.sod / T.hud.carm.sid; E.ex.cs_table((e.clientX - dragB[0]) * k, (e.clientY - dragB[1]) * k, 1); dragB = [e.clientX, e.clientY]; T.dirty = true; });
    fB.addEventListener('pointerup', () => { dragB = null; }); fB.addEventListener('pointercancel', () => { dragB = null; }); }
  window.addEventListener('resize', () => { T.dirty = true; });

  window.CS = { T, E, S, W, V, PV, PVGEO, loop, loader: { show: loaderShow, set: setLoad, hide: loaderHide }, updateHud, readHud, readFrame, bodyKeyOf, updateBody, pick3D, nearest3D, lassoCut, build3D, upload3D, setView3D };
  // ---------- Handy-Verbindung ----------
  const L = { link: null, code: null, lastStatus: 0, people: {}, lead: '', rejected: {}, allowed: '' };
  const sameName = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  // Wiedergabe im Takt des Handys: Über die öffentlichen Broker kommen Bewegungen oft gebündelt an –
  // eine Sekunde Funkloch, dann alles auf einmal. Sofort ausgeführt schießt der Draht los, obwohl
  // der Finger längst ruht. Darum trägt jede Bewegung die Uhrzeit des Handys und wird hier mit
  // denselben Abständen abgespielt, wie sie gewischt wurde; ein Rückstand wird langsam aufgeholt.
  const PB = { q: [], off: new Map(), lastTs: new Map(), timer: 0 };
  function scheduleMove(m) {
    const now = performance.now(), by = m.by || '', lag = now - m.ts;
    let off = PB.off.get(by); const lastTs = PB.lastTs.get(by);
    if (off === undefined || lastTs === undefined || m.ts - lastTs > 350 || m.ts < lastTs - 5) off = lag;   // neue Geste: Takt neu fassen
    else if (lag > off) off = lag;                     // kam später als die vorige: dahinter einreihen
    else off = Math.max(lag, off - 5);                 // Rückstand langsam aufholen
    off = Math.min(off, lag + 700);                    // nie mehr als 0,7 s hinterher
    PB.off.set(by, off); PB.lastTs.set(by, m.ts);
    PB.q.push({ at: m.ts + off, m });
    pumpMoves();
  }
  function pumpMoves() {
    const now = performance.now();
    while (PB.q.length && PB.q[0].at <= now + 2) { const it = PB.q.shift(); it.m._played = true; applyControl(it.m); }
    clearTimeout(PB.timer); if (PB.q.length) PB.timer = setTimeout(pumpMoves, Math.max(4, Math.min(30, PB.q[0].at - now)));
  }
  function applyControl(m) {
    const ex = E.ex;
    if ((m.t === 'adv' || m.t === 'tq' || m.t === 'sheath') && typeof m.ts === 'number' && !m._played) { if (m.by) L.people[m.by] = Date.now(); scheduleMove(m); return; }
    if (m.by) { L.people[m.by] = Date.now(); if (!L.allowed && sameName(idName(m.by), userName())) L.allowed = m.by; renderWho(); }
    if (m.t === 'tp' || m.t === 'tap') { mirrorInput(m); return; }
    if (m.t === 'act') mirrorInput({ t: 'tap', b: { fluoro: 'bFluoro', km: 'bKM', dsa: 'bDSA', road: 'bRoad', rot: 'bRot', center: 'bCenter', detach: 'bDetach', asp: 'bAsp' }[m.a], hold: m.hold });
    if (m.t === 'wd') mirrorInput({ t: 'tap', b: 'bWithdraw' });
    if (m.t === 'vote') { if (window.CathSimLesson) CathSimLesson.vote(m); return; }
    if (m.t === 'lsl' || m.t === 'lpt' || m.t === 'lwn') { if (window.CathSimLesson) CathSimLesson.remote(m); return; }
    if (m.t === 'survey' || m.t === 'surveySkip') { surveyFromPhone(m); return; }
    if (!T.running) return;
    if (m.t === 'hb') return;
    // Es steuert nur, wen die Station ausgewählt hat; alle anderen schauen zu.
    if (!m.by || !(m.by === L.allowed || (L.allowed && sameName(idName(m.by), idName(L.allowed))))) return;
    L.lead = m.by;
    if (CathSimCT.active) { CathSimCT.control(m); return; }
    if (CathSimUS.active) { CathSimUS.control(m); return; }
    noteMove(m);
    switch (m.t) {
      case 'adv': ex.cs_advance(m.mm, m.i ?? -1); break;
      case 'tq': ex.cs_torque(m.rad, m.i ?? -1); break;
      case 'sel': ex.cs_select(m.i); break;
      case 'wd': ex.cs_withdraw(m.i); break;
      case 'shape': ex.cs_shape(m.i, m.deg); break;
      case 'sheath': ex.cs_sheath(m.i, m.mm); break;
      case 'glue': ex.cs_glue(Math.min(0.05, Math.max(0, +m.ml || 0))); break;
      case 'expand': ex.cs_expand(m.i ?? -1, m.d > 0 ? 1 : -1); break;
      case 'carm': ex.cs_carm(m.lao, m.cra, m.fov); break;
      case 'table': ex.cs_table(m.dx, m.dy, m.plane === 1 ? 1 : 0); break;
      case 'act':
        if (m.a === 'fluoro') ex.cs_fluoro(T.hud && T.hud.fluoroOn ? 0 : 1); else if (m.a === 'km') ex.cs_inject(6); else if (m.a === 'dsa') { if (m.hold === undefined) ex.cs_dsa(); else seriesHold(!!m.hold); }
        else if (m.a === 'road') ex.cs_roadmap(); else if (m.a === 'asp') ex.cs_aspirate(); else if (m.a === 'detach') ex.cs_detach(); else if (m.a === 'center') ex.cs_center(); else if (m.a === 'rot') { if (m.hold === 0) rotHold(false); else rotHold(true); } else if (m.a === 'inflate') ex.cs_inflate(-1, 0.125); else if (m.a === 'deflate') ex.cs_inflate(-1, -2);
        break;
    }
    T.dirty = true;
  }
  // Was das Handy gerade überträgt, je Instrument und Zug (nach 1,5 s Ruhe beginnt ein neuer Zug)
  const MOVE = {};
  function noteMove(m) {
    if (m.t !== 'adv' && m.t !== 'tq' && m.t !== 'sheath') return;
    const i = m.i ?? (T.hud ? T.hud.active : -1), now = performance.now(); let v = MOVE[i];
    if (!v || now - v.t > 1500) v = MOVE[i] = { mm: 0, deg: 0, sh: 0, t: now };
    if (m.t === 'adv') v.mm += m.mm; else if (m.t === 'tq') v.deg += m.rad * 180 / Math.PI; else v.sh += m.mm;
    v.t = now;
  }
  function moveHTML(i) {
    const v = MOVE[i]; if (!v) return ''; const age = performance.now() - v.t; if (age > 6000) return '';
    const op = age < 1500 ? 1 : 0.5, sp = (t, c) => `<span style="color:${c}">${t}</span>`, parts = [];
    if (Math.abs(v.mm) > 0.05) parts.push(sp((v.mm >= 0 ? '▲ ' : '▼ ') + Math.abs(v.mm).toFixed(1) + ' mm', v.mm >= 0 ? '#30d158' : '#ff9f0a'));
    if (Math.abs(v.deg) > 0.5) parts.push(sp((v.deg >= 0 ? '↻ ' : '↺ ') + Math.abs(v.deg).toFixed(0) + '°', v.deg >= 0 ? '#0a84ff' : '#64d2ff'));
    if (v.sh > 0.05) parts.push(sp('◀ ' + v.sh.toFixed(1) + ' mm', '#ff9f0a'));
    return parts.length ? `<br><span class="mono" style="font-weight:500;opacity:${op}">${parts.join(' &nbsp;')}</span>` : '';
  }
  function peopleList() { const now = Date.now(); for (const k of Object.keys(L.people)) if (now - L.people[k] > 15000) delete L.people[k]; return Object.keys(L.people); }
  const esc = (t) => String(t).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  // Handys melden sich als „Name#kennung“: intern zählt die Kennung, angezeigt wird der Name –
  // bei zwei gleichen Namen mit Nummer, damit man das richtige Handy auswählt.
  const idName = (id) => String(id || '').replace(/#[a-z0-9]+$/i, '');
  function labelOf(id, ids) { const n = idName(id); const same = ids.filter(x => sameName(idName(x), n)); return same.length > 1 ? `${n} (${same.indexOf(id) + 1})` : n; }
  function renderWho() {
    const names = peopleList(); renderSurveyTrigger();
    if (L.allowed && !names.includes(L.allowed)) L.allowed = '';
    if (!L.allowed && names.length) L.allowed = names.find(n => sameName(idName(n), userName())) || names[0];
    // Im Fenster: alle Verbundenen als Chips, der Steuernde hervorgehoben
    const html = names.length
      ? names.map(n => `<button class="chip ${n === L.allowed ? 'lead' : ''}" data-allow="${esc(n)}">${ic(n === L.allowed ? 'phone' : 'eye')}${esc(labelOf(n, names))}${n === L.allowed ? ' · steuert' : ''}</button>`).join('')
      : `<div class="none">${ic('wifi')} noch kein Handy verbunden – Code ${esc(L.code || '')} eingeben oder QR-Code scannen</div>`;
    for (const w of document.querySelectorAll('.whobox')) { if (w.dataset.sig !== html && !pointerDown) { w.dataset.sig = html; w.innerHTML = html; } }
    // In der Seitenleiste nur eine Zeile
    const others = names.filter(n => n !== L.allowed);
    setHTML('linkWho', !L.link ? '' : `<span class="code">${esc(L.code)}</span> · ${names.length ? `<b>${esc(labelOf(L.allowed, names))}</b> steuert${others.length ? ` · ${others.map(n => esc(labelOf(n, names))).join(', ')} ${others.length > 1 ? 'schauen' : 'schaut'} zu` : ''}` : 'wartet auf Handys'}`);
    $('hudBL').dataset.who = idName(L.lead);
  }
  // Haptik am Handy: neue Warnungen und Gefahren (Dissektion, Perforation) als Zähler,
  // dazu die aktuelle Vorschubkraft. Das Handy vibriert, wenn ein Zähler springt.
  const HAP = { seen: new Map(), warn: 0, danger: 0 };
  function hapticCount(h) {
    const now = Date.now();
    for (const e of h.events || []) {
      if (e.age > 1.5 || (e.k !== 'danger' && e.k !== 'warning')) continue;
      const last = HAP.seen.get(e.t); HAP.seen.set(e.t, now);
      if (last && now - last < 3000) continue;
      if (e.k === 'danger') HAP.danger++; else HAP.warn++;
    }
    for (const [k, t] of HAP.seen) if (now - t > 10000) HAP.seen.delete(k);
  }
  function phoneStatus() { const st = phoneStatus0(); if (st) st.survey = surveyForPhones(); return st; }
  function phoneStatus0() {
    if (CathSimCT.active) return Object.assign(CathSimCT.status(), { people: peopleList(), lead: L.lead, allowed: L.allowed, user: userName(), hap: [0, 0] });
    if (CathSimUS.active) return Object.assign(CathSimUS.status(), { people: peopleList(), lead: L.lead, allowed: L.allowed, user: userName(), hap: [0, 0] });
    const h = T.hud; if (!h) return null;
    hapticCount(h); mirrorUpdate(h);
    return { guide: guideHint(h), mirror: MIR.on, title: h.title, km: h.km, force: h.force, hap: [HAP.warn, HAP.danger], tip: h.tip, active: h.active, fluoroOn: h.fluoroOn, acq: h.rotating ? 'rot' : (T.snap && T.snap.mode === 'dsa' ? 'dsa' : ''), roadmapArmed: h.roadmapArmed, roadmapActive: h.roadmapActive, completed: h.completed, coilReady: h.coilReady,
      alert: h.alert, vitals: h.vitals, shapes: h.shapes, carm: h.carm, people: peopleList(), lead: L.lead, allowed: L.allowed, user: userName(),
      glue: h.glue, chemo: h.chemo, devices: h.devices.map(d => ({ name: d.name, kind: d.kind, inserted: d.inserted, ins: d.ins, rot: d.rot, od: d.od, rank: d.rank, deployed: d.deployed, implant: d.implant, tip: d.tip, wire: d.wire, shapeable: d.shapeable, stock: d.stock, inflation: d.inflation, atm: d.atm, np: d.np, rbp: d.rbp, burst: d.burst, mm: d.mm, ponr: d.ponr, adj: d.adj, exp: d.exp, expN: d.expN, expMM: d.expMM })) };
  }
  // ---------- Hinweise für das Handy: der Schritt, der gerade sinnvoll ist (am Handy abschaltbar) ----------
  function guideHint(h) {
    try {
      if (!h || !h.devices) return null;
      if (h.completed) return { t: 'Ziel erreicht – Kontrollserie fahren, dann Material entfernen', b: 'bDSA' };
      const ins = h.devices.filter(d => d.inserted), act = h.devices[h.active];
      const tube = d => !d.wire && /atheter|heath|guide/i.test(d.kind);
      if (!ins.length) return { t: 'Oben den Draht antippen und nach links wischen – er läuft über die Schleuse ein', b: '' };
      if (!h.fluoroOn && !h.subtracted) return { t: 'Fluoro einschalten – ohne Bild wird nicht geschoben', b: 'bFluoro' };
      const lead = (f) => Math.max(0, ...ins.filter(f).map(d => d.ins));
      const wire = lead(d => d.wire), cath = lead(tube), hasWire = ins.some(d => d.wire), hasCath = ins.some(tube);
      if (act && !act.inserted) return { t: `${act.name} einführen: nach links wischen`, b: '' };
      if (hasWire && !hasCath && h.devices.some(d => tube(d) && !d.inserted) && wire > 120) return { t: 'Oben den Katheter antippen und über den Draht einführen', b: '' };
      if (hasWire && hasCath && wire - cath > 160) return { t: 'Katheter über den Draht nachführen – oben den Katheter antippen', b: '' };
      if (hasWire && hasCath && act && tube(act) && cath > wire + 8) return { t: 'Der Draht führt: erst den Draht vorschieben, dann den Katheter nachführen', b: '' };
      if (act && act.edge >= 1) return { t: `${act.name} hängt mit der Kante an der Wand: nach rechts wischen, dann den Mikrodraht vorlegen`, b: '' };
      if (act && act.blunt) return { t: `${act.name} ohne Draht: nicht zu steuern, Kante und Dissektion drohen – Mikrodraht vorlegen`, b: '' };
      if (h.ost && h.ost.reachable && h.ost.dist < 14) return h.ost.aligned
        ? { t: `Abgang ${h.ost.name}: die Spitze zeigt hinein – vorschieben`, b: '' }
        : { t: `Abgang ${h.ost.name} in Reichweite: senkrecht wischen, bis die Spitze hineinzeigt`, b: '' };
      if (hasCath && !hasWire && h.km < 1) return { t: 'Lage prüfen: KM kurz geben oder „Serie“ gedrückt halten', b: 'bKM' };
      if (act && act.wire) return { t: 'Draht vorschieben: nach links wischen · senkrecht dreht die Spitze', b: '' };
      return { t: 'Vorschieben: nach links wischen · Bild prüfen mit KM oder gehaltener „Serie“', b: '' };
    } catch (e) { return null; }
  }
  // ---------- Handy-Spiegel: zeigt an der Station, was am Handy getippt und gewischt wird (Kursfälle) ----------
  const MIR = { on: false, force: null, pts: [], taps: {}, held: {}, raf: 0, sig: '' };
  const MIRT = [['bCouple', 'koppeln', 'link'], ['bWithdraw', 'entfernen', 'eject'], ['bFine', 'grob · fein', 'dial'], ['bTable', 'Tisch', 'table'], ['bCenter', 'Zentrieren', 'target'], ['bFluoro', 'Fluoro', 'radiation'], ['bKM', 'KM', 'drop'], ['bDSA', 'Serie', 'camera2'], ['bRoad', 'Roadmap', 'route'], ['bRot', '3D', 'camera2']];
  function mirrorWanted() { if (!T.running || CathSimCT.active || CathSimUS.active) return false; if (MIR.force != null) return MIR.force; const k = $('lsBack'); return !!(k && k.style.display !== 'none'); }
  function mirrorUpdate(h) {
    const want = mirrorWanted(); let el = $('mirror');
    if (want !== MIR.on) { MIR.on = want; MIR.pts = []; MIR.sig = ''; }
    const tg = $('bMirror'); if (tg) tg.classList.toggle('on', MIR.on);
    if (!MIR.on) { if (el) el.style.display = 'none'; return; }
    if (!el) { el = document.createElement('div'); el.id = 'mirror';
      el.innerHTML = `<div class="mh">${ic('phone')}<b id="mirWho"></b></div><div class="md" id="mirDev"></div><div class="mp"><canvas id="mirPad" width="520" height="290"></canvas></div><div class="ml"><i style="background:#0a84ff"></i>vor<i style="background:#ff9f0a"></i>zurück<i style="background:#30d158"></i>drehen</div><div class="mb">${MIRT.map(([id, l, i]) => `<span data-mt="${id}">${ic(i)}<em>${l}</em></span>`).join('')}</div>`;
      document.body.appendChild(el); }
    el.style.display = ''; MIR.h = h; if (!MIR.raf) MIR.raf = requestAnimationFrame(mirrorDraw);
    const who = L.allowed ? labelOf(L.allowed, peopleList().map(p => p.id || p)) : '';
    const sig = `${who}|${h.active}|${h.devices.map(d => d.name + (d.inserted ? Math.round(d.ins) : '-')).join(',')}`;
    if (sig !== MIR.sig) { MIR.sig = sig; $('mirWho').textContent = who || 'kein Handy steuert';
      $('mirDev').innerHTML = h.devices.map((d, i) => `<span class="${i === h.active ? 'on' : ''}${d.inserted ? '' : ' out'}"><b>${esc(d.name)}</b><small>${d.inserted ? Math.round(d.ins) + ' mm' : '—'}</small></span>`).join('');
      const on = el.querySelector('#mirDev .on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    const now = performance.now(), lit = { bFluoro: h.fluoroOn && !h.subtracted, bDSA: h.subtracted && !h.rotating, bRot: h.rotating, bRoad: h.roadmapActive || h.roadmapArmed };
    el.querySelectorAll('[data-mt]').forEach(t => { const id = t.dataset.mt; t.className = (MIR.held[id] || now - (MIR.taps[id] || -1e9) < 450) ? 'tap' : (lit[id] ? 'lit' : ''); });
  }
  function mirrorInput(m) {
    if (!MIR.on || !m) return; const now = performance.now();
    if (m.t === 'tap') { if (!m.b) return; if (m.hold === 1) MIR.held[m.b] = true; else if (m.hold === 0) delete MIR.held[m.b]; MIR.taps[m.b] = now;
      const t = document.querySelector(`#mirror [data-mt="${m.b}"]`); if (t) t.className = 'tap'; return; }
    const c01 = v => Math.max(0, Math.min(1, +v || 0)); const p = { x: c01(m.x), y: c01(m.y), t: now, d: m.d ? 1 : 0, c: '#fff' }, q = MIR.pts[MIR.pts.length - 1];
    if (q && q.d && now - q.t < 400) { const dx = p.x - q.x, dy = (p.y - q.y) * 0.62; p.c = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? '#0a84ff' : '#ff9f0a') : '#30d158'; if (Math.abs(dx) + Math.abs(dy) < 0.004) p.c = q.c; }
    MIR.pts.push(p); if (MIR.pts.length > 60) MIR.pts.shift();
    if (!MIR.raf) MIR.raf = requestAnimationFrame(mirrorDraw);
  }
  // Zeichnet das Wischfeld wie am Handy: die eingeführten Instrumente als Schäfte, darüber die Wischspur.
  function mirrorDraw() {
    MIR.raf = 0; const cv = $('mirPad'); if (!cv || !MIR.on) return; const g = cv.getContext('2d'), W = cv.width, H = cv.height, now = performance.now();
    g.clearRect(0, 0, W, H); MIR.pts = MIR.pts.filter(p => now - p.t < 1600);
    const h = MIR.h, devs = h ? h.devices.map((d, i) => ({ ...d, i })).filter(d => d.inserted && !['coil', 'web', 'liquidEmbolic', 'chemoEmbolic'].includes(d.kind)).sort((a, b) => a.rank - b.rank) : [];
    if (devs.length) {
      const lead = Math.max(...devs.map(d => d.ins)), a = devs.find(d => d.i === h.active), act = a ? a.ins : lead;
      const win = Math.max(150, (lead - act) * 1.25 + 70), end = lead + win * 0.12, start = Math.max(end - win, 0), axis = H / 2, k = H / 150;
      const px = (mm) => W - (Math.min(Math.max((mm - start) / win, 0), 1) * (W - 40) + 12);
      const tick = win > 250 ? 50 : 10; g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1.5;
      for (let m = Math.ceil(start / tick) * tick; m <= end; m += tick) { const x = px(m); g.beginPath(); g.moveTo(x, axis - 34 * k); g.lineTo(x, axis + 34 * k); g.stroke(); }
      g.fillStyle = 'rgba(255,255,255,.14)'; g.beginPath(); g.roundRect(W - 30, axis - 30 * k, 40, 60 * k, 12); g.fill();
      for (const d of devs) { const hh = Math.max(3, Math.min(26, d.od * 7.5)) * k, x = px(d.ins), isA = d.i === h.active, col = isA ? '10,132,255' : (d.wire ? '142,142,147' : '209,209,214');
        g.fillStyle = `rgba(${col},${isA ? 1 : 0.7})`; g.beginPath(); g.roundRect(x, axis - hh, W + 20 - x, hh * 2, hh); g.fill();
        g.save(); g.clip(); g.strokeStyle = 'rgba(0,0,0,.22)'; g.lineWidth = 2;
        if (d.wire) { const sp = 12; let xx = ((d.rot / (2 * Math.PI)) * sp) % sp + x - sp; while (xx < W + 20) { g.beginPath(); g.moveTo(xx, axis - hh); g.lineTo(xx + hh * 1.4, axis + hh); g.stroke(); xx += sp; } }
        else for (let q = 0; q < 16; q++) { const phi = d.rot + q * Math.PI / 8; if (Math.cos(phi) <= 0.04) continue; const y = axis + hh * Math.sin(phi); g.beginPath(); g.moveTo(x, y); g.lineTo(W + 20, y); g.stroke(); }
        g.restore();
        if (isA) { g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 2.5; g.beginPath(); g.roundRect(x, axis - hh, W + 20 - x, hh * 2, hh); g.stroke(); } }
      if (a) { g.font = '600 19px -apple-system, system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = 'rgba(235,235,245,.6)'; g.fillText(`${(a.name || '').split(' ')[0]}  ${Math.round(a.ins)} mm  ${Math.round(a.rot * 180 / Math.PI)}°`, 16, H - 14); }
    }
    g.lineCap = 'round'; g.lineWidth = 11;
    for (let i = 1; i < MIR.pts.length; i++) { const a = MIR.pts[i - 1], b = MIR.pts[i]; if (!a.d || b.t - a.t > 400) continue;
      g.globalAlpha = Math.max(0, 1 - (now - b.t) / 1600); g.strokeStyle = b.c; g.beginPath(); g.moveTo(a.x * W, a.y * H); g.lineTo(b.x * W, b.y * H); g.stroke(); }
    const l = MIR.pts[MIR.pts.length - 1];
    if (l && l.d && now - l.t < 500) { g.globalAlpha = 1; g.fillStyle = '#fff'; g.beginPath(); g.arc(l.x * W, l.y * H, 17, 0, 7); g.fill(); g.fillStyle = l.c; g.beginPath(); g.arc(l.x * W, l.y * H, 11, 0, 7); g.fill(); }
    g.globalAlpha = 1; if (MIR.pts.length) MIR.raf = requestAnimationFrame(mirrorDraw);
  }
  { const b = $('bMirror'); if (b) b.onclick = () => { MIR.force = !mirrorWanted(); if (T.hud) mirrorUpdate(T.hud); }; }
  function controllerURL() { return `${location.origin}${location.pathname.replace(/[^/]*$/, '')}controller.html?code=${L.code}`; }
  const all = (cls) => Array.from(document.querySelectorAll('.' + cls));
  function ensureLink() {
    if (L.link) { renderWho(); return; }
    L.code = CathSimLink.solo || CathSimLink.makeCode();
    for (const q of all('qrbox')) { q.innerHTML = ''; try { new QRCode(q, { text: controllerURL(), width: 212, height: 212, correctLevel: QRCode.CorrectLevel.M }); } catch (e) {} }
    for (const c of all('codebox')) c.textContent = L.code;
    for (const u of all('urlbox')) u.textContent = controllerURL();
    const setState = (html, ok) => { for (const st of all('statebox')) { st.innerHTML = `<span class="led"></span>${html}`; st.classList.toggle('ok', ok); } };
    setState('verbinde …', false);
    L.link = CathSimLink.connect(L.code, 'station', (kind, msg) => {
      if (kind === 'ctrl') applyControl(msg);
      if (kind === 'hello' && msg.role === 'controller' && msg.name) {
        // Dasselbe Handy meldet sich oft unter neuer Kennung (Safari und die installierte App haben getrennte
        // Speicher, oder die Seite wurde neu geladen). Der Neuankömmling mit gleichem Namen übernimmt dann die
        // Steuerung, und ein gleichnamiger Eintrag, der seit Sekunden stumm ist, verschwindet.
        const now = Date.now(), fresh = !(msg.name in L.people), nm = idName(msg.name);
        for (const other of Object.keys(L.people)) {
          if (other === msg.name || !sameName(idName(other), nm)) continue;
          if (now - L.people[other] > 8000) { delete L.people[other]; if (L.allowed === other) L.allowed = msg.name; }
        }
        if (fresh && L.allowed && sameName(idName(L.allowed), nm)) L.allowed = msg.name;
        L.people[msg.name] = now; renderWho();
      }
    }, (st) => { const ok = st === 'verbunden'; setState(ok ? 'bereit – Code scannen oder eingeben' : esc(st), ok); });
    $('bLink').innerHTML = `${ic('phone')} Handys`; $('bLink').classList.add('lit');
    renderWho();
  }
  // Station im Hintergrund oder das Netz kurz weg: beim Zurückkommen sofort neu verbinden, damit die
  // Handys nicht neu scannen müssen. Raumcode und Handys bleiben dieselben.
  { let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenAt = Date.now(); else if (L.link && hiddenAt && Date.now() - hiddenAt > 2000) L.link.redial(); });
    window.addEventListener('online', () => { if (L.link) L.link.redial(); });
    // Wache: Handys melden sich alle 5 s. Kam von keinem mehr etwas, obwohl eben noch welche da waren
    // (typisch nach dem Fallstart, wenn die Station ein paar Sekunden rechnet und die Broker abreißen),
    // sofort neu verbinden – Raumcode und Handys bleiben.
    let lastPeople = 0, lastRedial = 0;
    setInterval(() => { if (!L.link) return; const now = Date.now(); if (Object.keys(L.people).length) lastPeople = now;
      const quiet = now - (L.link.lastIn || now);
      if ((quiet > 12000 && now - lastPeople < 90000 || !L.link.connected) && now - lastRedial > 10000) { lastRedial = now; L.link.redial(); } }, 3000); }
  // Nach dem Fallstart: die Handys sofort mit dem neuen Fall versorgen, statt auf den nächsten Takt zu warten.
  function wakeLink() { if (!L.link) return; L.lastStatus = 0; setTimeout(() => { if (!L.link) return; if (!L.link.connected) L.link.redial(); else { L.link.send({ role: 'station', t: Date.now() }, true); const st = phoneStatus(); if (st) L.link.send(st); } }, 600); }
  function openLink() { ensureLink(); $('linkModal').classList.add('on'); }
  // Ablauf des Falls: Kurzbeschreibung, Schritte, Hinweise – jederzeit während des Falls.
  function openPlan() {
    const sc = S.catalog.scenarios[S.scenario]; if (!sc) return;
    $('planBody').innerHTML = `<div class="pbrief">${esc(sc.brief)}</div><h4>VORGEHEN</h4>` +
      (sc.steps.length ? `<ol class="psteps">${sc.steps.map(st => `<li>${esc(st)}</li>`).join('')}</ol>` : '<div class="pbrief">Für diesen Fall ist noch kein Ablauf hinterlegt.</div>') +
      (sc.notes.length ? `<h4>WORAUF ES ANKOMMT</h4>${sc.notes.map(n => `<div class="pnote">${ic('warn')} ${esc(n)}</div>`).join('')}` : '');
    $('planTitle').textContent = sc.title; $('planModal').classList.add('on');
  }
  // Absolvierte Übung an den Server melden und in der Fallauswahl zeigen
  S.done = []; S.access = null;
  // Absolvierte Übungen liegen auch lokal (je Nutzer): dann sieht man seinen Fortschritt, selbst
  // wenn der Server gerade nicht erreichbar ist.
  const doneKey = () => 'cathsim.done.' + userName().toLowerCase();
  function doneLocal() { try { return JSON.parse(localStorage.getItem(doneKey()) || '[]'); } catch (e) { return []; } }
  function mergeDone(a, b) { const seen = new Set(); const out = []; for (const r of a.concat(b)) { const k = r.caseId + '|' + Math.round(r.t / 2000); if (!seen.has(k)) { seen.add(k); out.push(r); } } return out.sort((p, q) => p.t - q.t); }
  async function loadDone() {
    S.done = doneLocal();
    if (!EP() || !token()) return;
    try { const r = await fetch(EP() + '/done?x=' + Date.now(), { headers: { 'x-token': token() }, cache: 'no-store' }); if (r.ok) { const j = await r.json(); if (Array.isArray(j)) { S.done = mergeDone(S.done, j); try { localStorage.setItem(doneKey(), JSON.stringify(S.done.slice(-300))); } catch (e) {} } } } catch (e) {}
  }
  async function loadAccess() {
    S.access = null; S.me = null; if (!EP() || !token() || isAdmin()) return;
    try { const r = await fetch(EP() + '/access?x=' + Date.now(), { headers: { 'x-token': token() }, cache: 'no-store' }); if (r.ok) { const j = await r.json(); if (Array.isArray(j.cases)) S.access = new Set(j.cases); } } catch (e) {}
    renderSurveyTrigger();
    try { const r = await fetch(EP() + '/me?x=' + Date.now(), { headers: { 'x-token': token() }, cache: 'no-store' }); if (r.ok) { const j = await r.json(); S.me = { modules: new Set(j.modules || []), groups: j.groups || [], groupInfo: j.groupInfo || [], first: j.first || '', last: j.last || '', email: j.email || '', own: !!j.ownPassword, survey: !!j.survey, surveyQuestions: j.surveyQuestions || [] }; } } catch (e) {}
  }
  // Ein Modul ist offen, wenn eine Benutzergruppe des Kontos (oder eine Freigabe am Konto) es enthält –
  // alles andere ist gesperrt. Der Admin sieht alles.
  // Verglichen wird die Modulkennung (Teil vor dem „·“), damit umbenannte Modultitel weiter passen.
  const modKey = (m) => String(m || '').split('·')[0].trim().toLowerCase();
  const moduleLocked = (m) => !!(S.me && !isAdmin() && ![...S.me.modules].some(x => modKey(x) === modKey(m)));
  // Gruppenliste für das Beitrittsformular im Profil (ohne die eigenen Gruppen)
  async function fillJoinGroups(jf) {
    if (!EP()) return;
    try { const r = await fetch(EP() + '/groups?x=' + Date.now(), { cache: 'no-store' }); const list = await r.json(); if (!Array.isArray(list)) return;
      const mine = new Set((S.me && S.me.groups || []).map(g => g.toLowerCase()));
      jf.elements.group.innerHTML = '<option value="">Benutzergruppe wählen …</option>' + list.map(g => `<option value="${esc(g)}" ${mine.has(g.toLowerCase()) ? 'disabled' : ''}>${esc(g)}${mine.has(g.toLowerCase()) ? ' – schon Mitglied' : ''}</option>`).join('');
      if (!list.length) $('joinErr').textContent = 'Es gibt noch keine Benutzergruppen.';
    } catch (e) {}
  }
  async function redeemCode(code, m, group) {
    if (!EP() || !token()) return 'Anmeldeserver nicht eingerichtet';
    try { const r = await fetch(EP() + '/redeem', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(group ? { group, code } : { code }) }); const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) return j.error || 'Code nicht angenommen'; S.me.modules = new Set(j.modules || []); S.me.groups = j.groups || []; S.me.groupInfo = j.groupInfo || []; S.me.survey = !!j.survey; S.me.surveyQuestions = j.surveyQuestions || []; renderSetup(); return (!m || (j.modules || []).some(x => modKey(x) === modKey(m))) ? '' : 'Der Code gilt für ein anderes Modul'; }
    catch (e) { return 'Anmeldeserver nicht erreichbar'; }
  }
  async function postCatalog(wait) {
    if (!EP() || !token() || !S.catalog) return;
    const cases = S.catalog.scenarios.map(s => ({ id: s.id, title: s.title, module: s.module || '', domain: s.domain })).concat(window.CathSimLesson ? [{ id: 'kurs_neuroradiologie', title: 'Neuroradiologie (Kurs)', module: LESSON_MOD, domain: 'Lehre' }] : []);
    try { const pr = fetch(EP() + '/catalog', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ cases }) }); if (wait) await pr; else pr.catch(() => {}); } catch (e) {}
  }
  const caseAllowed = (s) => (!S.access || S.access.has(s.id)) && !moduleLocked(s.module || s.domain);
  function openProgress() {
    const cat = S.catalog; if (!cat) return;
    const mine = cat.scenarios.filter(s => s.playable && caseAllowed(s));
    const by = (id) => S.done.filter(r => r.caseId === id);
    const doneIds = new Set(S.done.map(r => r.caseId));
    const n = mine.filter(s => doneIds.has(s.id)).length;
    const mods = [...new Set(mine.map(s => s.module || s.domain))];
    $('progressBody').innerHTML = `<div class="prog"><b>${n} / ${mine.length}</b><div class="bar"><div style="width:${mine.length ? n / mine.length * 100 : 0}%"></div></div><span style="color:var(--dim);font-size:12px">Fälle absolviert · ${S.done.length} Durchgänge</span></div>` +
      mods.map(m => { const inMod = mine.filter(s => (s.module || s.domain) === m), nm = inMod.filter(s => doneIds.has(s.id)).length; return `<details class="pmodd"><summary>${ic('chevR')}<span class="t">${esc(m)}</span><span class="mbar big"><i style="width:${inMod.length ? nm / inMod.length * 100 : 0}%"></i></span><span class="cnt">${nm} / ${inMod.length}</span></summary><div class="plist">` + inMod.map(s => { const rows = by(s.id); const last = rows.length ? new Date(Math.max(...rows.map(r => r.t))) : null; const best = rows.length ? Math.min(...rows.map(r => r.caseTime || 1e9)) : 0;
        return `<span class="${rows.length ? 'done' : 'open'}">${rows.length ? ic('check') : ic('circle')} ${esc(s.title)}</span><span class="n" style="color:var(--dim)">${rows.length ? rows.length + '×' : '–'}</span><span class="n" style="color:var(--dim)">${last ? `${last.getDate()}.${last.getMonth() + 1}.` + (best < 1e9 ? ` · beste ${fmt(best)}` : '') : ''}</span>`; }).join('') + '</div></details>'; }).join('');
    // Einstellungen: Name, Passwort, Benutzergruppen
    const me = S.me || { groupInfo: [], first: '', last: '', own: true }; const canEdit = !!(EP() && token() && !isAdmin());
    $('progressBody').innerHTML += `<h4 style="margin-top:18px">MEINE BENUTZERGRUPPEN</h4>` +
      ((me.groupInfo || []).length ? `<div class="plist" style="grid-template-columns:1fr auto">` + me.groupInfo.map(g => `<span class="${g.active ? 'done' : 'open'}">${ic(g.active ? 'check' : 'circle')} ${esc(g.name)} <span style="color:var(--dim)">· ${(g.modules || []).map(m => esc(m.replace(/^DeGIR(\/DGNR)? /, '').split(' · ')[0])).join(', ') || 'keine Module'}</span></span><span class="n" style="color:var(--dim)">${g.until ? (g.active ? 'bis ' : 'abgelaufen ') + fmtD(g.until) : 'unbefristet'}</span>`).join('') + '</div>' : '<div style="color:var(--dim);font-size:12px">keine Benutzergruppe</div>') +
      (canEdit ? `<div style="color:var(--dim);font-size:12px;margin-top:10px">Weiterer Benutzergruppe beitreten: Gruppe wählen, Zugangscode aus dem Kurs eingeben, beitreten.</div><form id="joinForm" class="row" style="margin-top:6px;gap:6px;flex-wrap:wrap"><select name="group" style="flex:2;min-width:180px"><option value="">Benutzergruppe wählen …</option></select><input name="code" type="text" placeholder="Zugangscode" style="flex:1;min-width:120px;letter-spacing:.08em;text-transform:uppercase" autocomplete="off"><button class="lit" type="submit">Beitreten</button></form><div class="err" id="joinErr" style="font-size:11px"></div>
      <h4 style="margin-top:18px">EINSTELLUNGEN</h4>
      <form id="nameForm" class="row" style="gap:6px;flex-wrap:wrap"><input name="first" type="text" placeholder="Vorname" value="${esc(me.first)}" style="flex:1;min-width:120px"><input name="last" type="text" placeholder="Nachname" value="${esc(me.last)}" style="flex:1;min-width:120px"><button type="submit">Namen speichern</button><span class="state" style="font-size:11px;color:var(--dim)"></span></form>
      <form id="pwForm" class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px"><input name="p1" type="password" placeholder="Neues Passwort (mind. 8)" autocomplete="new-password" style="flex:1;min-width:120px"><input name="p2" type="password" placeholder="wiederholen" autocomplete="new-password" style="flex:1;min-width:120px"><button type="submit">Passwort ändern</button><span class="state" style="font-size:11px;color:var(--dim)"></span></form>` : '');
    const jf = $('joinForm'); if (jf) { fillJoinGroups(jf); jf.addEventListener('submit', async (ev) => { ev.preventDefault(); const group = jf.elements.group.value, code = jf.elements.code.value.trim();
      if (!group) { $('joinErr').textContent = 'Bitte zuerst die Benutzergruppe wählen'; return; } if (!code) { $('joinErr').textContent = 'Zugangscode der Gruppe eingeben'; return; }
      if ((S.me.groups || []).some(g => g.toLowerCase() === group.toLowerCase())) { $('joinErr').textContent = 'Du gehörst schon zu dieser Benutzergruppe'; return; }
      $('joinErr').textContent = '…'; const e = await redeemCode(code, '', group); $('joinErr').textContent = e || ''; if (!e) openProgress(); }); }
    const nf = $('nameForm'); if (nf) nf.addEventListener('submit', async (ev) => { ev.preventDefault(); const st = nf.querySelector('.state'); try { const r = await fetch(EP() + '/profile', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ first: nf.elements.first.value.trim(), last: nf.elements.last.value.trim() }) }); const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.error || 'Fehler'); try { localStorage.setItem('cathsim.user', j.name); } catch (e) {} $('setupUser').innerHTML = `${ic('users')} ${esc(j.name)}`; st.textContent = 'gespeichert'; } catch (e) { st.textContent = e.message; } });
    const pf = $('pwForm'); if (pf) pf.addEventListener('submit', async (ev) => { ev.preventDefault(); const st = pf.querySelector('.state'); const p1 = pf.elements.p1.value, p2 = pf.elements.p2.value; if (p1.length < 8) { st.textContent = 'mindestens 8 Zeichen'; return; } if (p1 !== p2) { st.textContent = 'stimmen nicht überein'; return; } try { const r = await fetch(EP() + '/password', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ password: p1 }) }); const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.error || 'Fehler'); pf.reset(); st.textContent = 'Passwort geändert'; } catch (e) { st.textContent = e.message; } });
    $('progressModal').classList.add('on');
  }
  $('progOpen').onclick = openProgress;
  // Benutzermenü: Fortschritt, Verwaltung, Anleitung, Sprache und Abmelden hinter dem Namen
  $('setupUser').onclick = (e) => { e.stopPropagation(); $('userMenu').classList.toggle('on'); };
  document.addEventListener('click', () => $('userMenu').classList.remove('on'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('userMenu').classList.remove('on'); }); $('progressClose').onclick = () => $('progressModal').classList.remove('on');
  $('progressModal').addEventListener('click', (e) => { if (e.target === $('progressModal')) $('progressModal').classList.remove('on'); });
  // Aktivität an den Worker: Fall gestartet / beendet / 3D-Rotation (nur mit Anmeldung)
  let caseT0 = 0;
  function logActivity(ev, extra) {
    if (!EP() || !token()) return;
    const sc = S.catalog && S.catalog.scenarios[S.scenario]; if (!sc) return;
    const stages = sc.ct ? CT_STAGES : (sc.us ? US_STAGES : S.catalog.stages);
    const row = Object.assign({ ev, caseId: sc.id, caseTitle: sc.title, difficulty: (diffsFor(sc)[S.difficulty] || {}).name || '', stage: (stages[S.stage] || {}).label || '', build: window.CATHSIM_BUILD || 'dev' }, extra || {});
    try { fetch(EP() + '/activity', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(row), keepalive: true }).catch(() => {}); } catch (e) {}
  }
  async function postDone(h) {
    const sc = S.catalog.scenarios[S.scenario]; if (!sc || !EP() || !token()) return;
    const row = { caseId: sc.id, caseTitle: sc.title, module: sc.module || '', difficulty: (diffsFor(sc)[S.difficulty] || {}).name || '', stage: ((sc.ct ? CT_STAGES : sc.us ? US_STAGES : S.catalog.stages)[S.stage] || {}).label || '',
      caseTime: h.caseTime, fluoro: h.fluoroSeconds, dap: h.dap, km: h.km, dangers: (h.dangers || []).length, build: window.CATHSIM_BUILD || 'dev' };
    S.done.push(Object.assign({ t: Date.now() }, row));
    try { localStorage.setItem(doneKey(), JSON.stringify(S.done.slice(-300))); } catch (e) {}
    try { await fetch(EP() + '/done', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(row), keepalive: true }); } catch (e) {}
    offerCaseSurvey();
  }
  // Evaluation am Ende des Falls – an alle Handys, die gerade an dieser Station hängen, und in die Bilanz.
  // Nur wenn eine Benutzergruppe des Kontos sie eingeschaltet hat; eine von Hand gestartete läuft weiter.
  function offerCaseSurvey() {
    const sc = S.catalog && S.catalog.scenarios[S.scenario];
    if (!sc || !(S.me && S.me.survey && (S.me.surveyQuestions || []).length) || (L.survey && (L.survey.manual || L.survey.caseId === sc.id))) return;
    openSurvey({ caseId: sc.id, caseTitle: sc.title, module: sc.module || '', difficulty: (diffsFor(sc)[S.difficulty] || {}).name || '', questions: S.me.surveyQuestions });
  }
  // ---------- Evaluation ----------
  // Ein Fragebogen ist offen, bis ein neuer Fall beginnt (automatisch nach dem Fall) oder die Station
  // ihn beendet (von Hand gestartet). Jedes verbundene Handy antwortet einmal, mit seinem Namen.
  const SVQ = { list: null };
  async function surveyQuestions() {
    if ((S.me && S.me.surveyQuestions || []).length) return S.me.surveyQuestions;
    if (SVQ.list) return SVQ.list;
    try { const r = await fetch(EP() + '/survey?x=' + Date.now(), { cache: 'no-store' }); const j = r.ok ? await r.json() : {}; SVQ.list = j.questions || []; } catch (e) { SVQ.list = []; }
    return SVQ.list;
  }
  function openSurvey(o) { L.survey = Object.assign({ id: Date.now(), done: new Set(), answers: 0 }, o); L.lastStatus = 0; renderSurveyBox(); renderSurveyTrigger(); }
  function closeSurvey() { L.survey = null; L.lastStatus = 0; renderSurveyBox(); renderSurveyTrigger(); }
  function endAutoSurvey() { if (L.survey && !L.survey.manual) closeSurvey(); }
  function surveyForPhones() { const sv = L.survey; return sv ? { id: sv.id, kind: sv.kind || '', caseTitle: sv.caseTitle, questions: sv.questions } : null; }
  async function sendSurvey(answers, comment, via, who) {
    const sv = L.survey; if (!sv) return; sv.answers++;
    if (sv.kind === 'kurs' && window.CathSimLesson) CathSimLesson.rated(answers || {});
    const body = { kind: sv.kind || '', caseId: sv.caseId, caseTitle: sv.caseTitle, module: sv.module, difficulty: sv.difficulty, answers: answers || {}, comment: String(comment || '').slice(0, 1000), via, who: who || '', manual: !!sv.manual, build: window.CATHSIM_BUILD || 'dev' };
    renderSurveyTrigger();
    let code = 0; try { const r = await fetch(EP() + '/survey', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(body), keepalive: true }); code = r.status; } catch (e) {}
    if (sv.kind === 'kurs' && window.CathSimLesson && CathSimLesson.saved) CathSimLesson.saved(code);
  }
  function surveyFromPhone(m) {
    const sv = L.survey; if (!sv || !m.by || sv.done.has(m.by)) return;
    sv.done.add(m.by);
    if (m.t === 'survey') sendSurvey(m.answers, m.comment, 'controller', idName(m.by)); else renderSurveyTrigger();
  }
  // Kursbewertung am Ende der Vorlesung: eigene Fragen (vom Worker, sonst diese), gespeichert je Station = Referent/in
  const KURS_Q = [{ key: 'k_gesamt', text: 'Wie hat dir der Kurs insgesamt gefallen?' }, { key: 'k_referent', text: 'Wie verständlich hat die Referentin / der Referent erklärt?' }, { key: 'k_faelle', text: 'Wie hilfreich waren die Fälle und Bilder?' }, { key: 'k_interaktiv', text: 'Wie gut haben Abstimmung, Scrollen und Simulator funktioniert?' }, { key: 'k_tempo', text: 'Wie passend waren Tempo und Niveau?' }];
  async function courseSurvey(on) {
    if (!on) { if (L.survey && L.survey.kind === 'kurs') closeSurvey(); return null; }
    if (L.survey && L.survey.kind === 'kurs') return L.survey.questions;
    // sofort starten – die Fragen stehen hier, der Start hängt nicht am Anmeldeserver
    ensureLink(); openSurvey({ manual: true, kind: 'kurs', caseId: 'kurs_neuroradiologie', caseTitle: 'Kurs Neuroradiologie', module: LESSON_MOD, difficulty: '', questions: KURS_Q }); return KURS_Q;
  }
  // Von Hand: die Station schickt den Fragebogen an alle verbundenen Handys – mitten im Kurs, ohne Fall.
  async function toggleManualSurvey() {
    if (L.survey && L.survey.manual) { closeSurvey(); return; }
    const questions = await surveyQuestions();
    if (!questions.length) { alert('Die Fragen kommen vom Anmeldeserver – bitte den Worker aktualisieren (wrangler deploy).'); return; }
    const sc = S.catalog && S.catalog.scenarios[S.scenario];
    const inCase = !!(sc && $('station').classList.contains('on'));
    openSurvey({ manual: true, caseId: inCase ? sc.id : '', caseTitle: inCase ? sc.title : 'Allgemeine Evaluation', module: inCase ? (sc.module || '') : '', difficulty: inCase ? ((diffsFor(sc)[S.difficulty] || {}).name || '') : '', questions });
  }
  function renderSurveyTrigger() {
    const sv = L.survey, phones = peopleList().length;
    const txt = sv && sv.manual ? `Evaluation läuft · ${sv.answers} ${sv.answers === 1 ? 'Antwort' : 'Antworten'} – beenden` : `Evaluation an ${phones ? (phones === 1 ? 'das verbundene Handy' : 'alle ' + phones + ' Handys') : 'die Handys'} senden`;
    const show = token() && EP() ? '' : 'none';
    document.querySelectorAll('.svtrig').forEach(b => { if (b.textContent !== txt) b.textContent = txt; b.classList.toggle('on', !!(sv && sv.manual)); if (b.style.display !== show) b.style.display = show; });
  }
  document.querySelectorAll('.svtrig').forEach(b => b.addEventListener('click', toggleManualSurvey));
  // ---------- Anwesenheit: wer gerade an welcher Station welchen Fall bearbeitet ----------
  // Gemeldet wird beim Wechsel (Fall begonnen, zurück im Menü, Handys dazu) und sonst alle 4 Minuten –
  // sparsam, weil jeder Eintrag ein Schreibzugriff im Speicher des Workers ist.
  const PRES = { sig: '', caseId: null, t: 0, since: Date.now() };
  function presenceTick(force) {
    if (!EP() || !token() || isAdmin()) return;
    const sc = S.catalog && S.catalog.scenarios[S.scenario], inCase = !!(sc && $('station').classList.contains('on'));
    const st = { state: inCase ? 'case' : 'menu', caseId: inCase ? sc.id : '', caseTitle: inCase ? sc.title : '', module: inCase ? (sc.module || '') : '', phones: [...new Set(peopleList().map(idName))].sort() };
    const now = Date.now(), sig = JSON.stringify(st), caseChanged = st.caseId !== PRES.caseId;
    if (!force && !caseChanged && (sig === PRES.sig ? now - PRES.t < 240000 : now - PRES.t < 60000)) return;
    if (caseChanged) PRES.since = now;
    PRES.sig = sig; PRES.caseId = st.caseId; PRES.t = now;
    fetch(EP() + '/presence', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(Object.assign(st, { since: PRES.since })), keepalive: true }).catch(() => {});
  }
  setInterval(presenceTick, 10000); setTimeout(() => presenceTick(true), 4000);
  // Derselbe Fragebogen in der Bilanz an der Station – für den Fall, dass kein Handy verbunden ist.
  function renderSurveyBox() {
    const box = $('doneSurvey'); if (!box) return; const sv = L.survey;
    if (!sv || sv.done.has('station')) { box.innerHTML = box.dataset.sent ? '<div class="dok">' + ic('check') + ' Danke für die Bewertung</div>' : ''; return; }
    if (box.dataset.id === String(sv.id)) return;
    box.dataset.id = String(sv.id); box.dataset.sent = '';
    box.innerHTML = '<h4>KURZE BEWERTUNG</h4><div class="pbrief">1 = gar nicht · 5 = sehr – auch am Handy möglich</div>' + sv.questions.map(q => `<div class="svq"><span>${esc(q.text)}</span><div class="svr" data-q="${esc(q.key)}">${[1, 2, 3, 4, 5].map(v => `<button type="button" data-v="${v}">${v}</button>`).join('')}</div></div>`).join('') +
      '<textarea class="svc" rows="2" placeholder="Anmerkung (freiwillig)"></textarea><div class="row" style="gap:8px;margin-top:8px"><button class="primary" type="button" data-svsend disabled>Absenden</button><button type="button" data-svskip>Überspringen</button></div>';
    const ans = {}; const send = box.querySelector('[data-svsend]');
    box.querySelectorAll('.svr').forEach(r => r.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; ans[r.dataset.q] = +b.dataset.v; r.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); send.disabled = Object.keys(ans).length < sv.questions.length; }));
    send.addEventListener('click', () => { sv.done.add('station'); box.dataset.sent = '1'; sendSurvey(ans, box.querySelector('.svc').value, 'station', userName()); renderSurveyBox(); });
    box.querySelector('[data-svskip]').addEventListener('click', () => { sv.done.add('station'); renderSurveyBox(); });
  }
  // Bilanz am Ende: Zeiten, Dosis, Kontrastmittel, was gelang und was schiefging.
  let debriefShown = false;
  function openDebrief(h) {
    const sc = S.catalog.scenarios[S.scenario] || { title: h.title, steps: [], notes: [] };
    const stat = (v, l) => `<div class="dstat"><b>${v}</b><span>${l}</span></div>`;
    const state = h.completed ? `<div class="dgoal ok">${ic('check')} Ziel erreicht</div>` : h.dead ? `<div class="dgoal bad">${ic('stop')} Patient verstorben – ${esc(h.goal || '')}</div>` : `<div class="dgoal open">${ic('warn')} Noch offen: ${esc(h.goal || '')}</div>`;
    $('doneHead').textContent = h.completed ? 'Bilanz des Falls' : 'Stand des Falls';
    $('doneBody').innerHTML = state + `<div class="dstats">${stat(fmt(h.caseTime), 'Eingriffsdauer')}${stat(fmt(h.fluoroSeconds), 'Durchleuchtung')}${stat(h.dap.toFixed(2) + ' Gy·cm²', 'Dosisflächenprodukt')}${stat(Math.round(h.km) + ' ml', 'Kontrastmittel')}</div>` +
      `<h4>WAS GELANG</h4>${(h.successes || []).length ? h.successes.map(t => `<div class="dok">${ic('check')} ${esc(t)}</div>`).join('') : '<div class="pbrief">–</div>'}` +
      `<h4>KOMPLIKATIONEN</h4>${(h.dangers || []).length ? h.dangers.map(t => `<div class="dbad">${ic('stop')} ${esc(t)}</div>`).join('') : '<div class="dok">' + ic('check') + ' keine</div>'}` +
      (sc.notes.length ? `<h4>ZUM MITNEHMEN</h4>${sc.notes.map(n => `<div class="pnote">${ic('warn')} ${esc(n)}</div>`).join('')}` : '');
    $('doneBody').insertAdjacentHTML('beforeend', '<div id="doneSurvey"></div>'); renderSurveyBox();
    $('doneTitle').textContent = sc.title; $('doneModal').classList.add('on');
  }
  $('bPlan').onclick = openPlan; $('planClose').onclick = () => $('planModal').classList.remove('on');
  $('planModal').addEventListener('click', (e) => { if (e.target === $('planModal')) $('planModal').classList.remove('on'); });
  $('doneClose').onclick = () => $('doneModal').classList.remove('on'); $('doneAgain').onclick = () => { $('doneModal').classList.remove('on'); $('change').click(); };
  $('doneModal').addEventListener('click', (e) => { if (e.target === $('doneModal')) $('doneModal').classList.remove('on'); });
  $('bDebrief').onclick = () => { if (T.hud) openDebrief(T.hud); };
  function dropLink() {
    if (L.link) { L.link.close(); L.link = null; }
    L.code = null; L.people = {}; L.lead = ''; L.allowed = '';
    $('bLink').innerHTML = `${ic('phone')} Handy verbinden`; $('bLink').classList.remove('lit'); $('linkModal').classList.remove('on'); renderWho();
  }
  $('bLink').onclick = openLink;
  Object.defineProperty(window.CS, 'L', { get: () => L }); Object.assign(window.CS, { renderWho, openLink, dropLink, ensureLink, courseSurvey });
  $('linkDrop').onclick = dropLink;
  $('linkClose').onclick = $('linkDone').onclick = () => $('linkModal').classList.remove('on');
  $('linkModal').addEventListener('click', (e) => { if (e.target === $('linkModal')) $('linkModal').classList.remove('on'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('linkModal').classList.contains('on')) $('linkModal').classList.remove('on'); });
  setInterval(() => { if (!L.link) return; if (T.running && !(window.CathSimLesson && CathSimLesson.isOpen)) { const st = phoneStatus(); if (st) L.link.send(st); } else if ((Date.now() / 1000 | 0) % 2 === 0) L.link.send({ waiting: true, people: peopleList(), lead: L.lead, allowed: L.allowed, user: userName(), survey: surveyForPhones(), poll: window.CathSimLesson ? CathSimLesson.pollForPhones() : null, lesson: window.CathSimLesson ? CathSimLesson.phoneState() : null }); }, 100);

  // ---------- Start ----------
  function gateOk() { try { return !!localStorage.getItem('cathsim.token') && !!localStorage.getItem('cathsim.user'); } catch (e) { return false; } }
  function userName() { try { return (localStorage.getItem('cathsim.user') || '').trim(); } catch (e) { return ''; } }
  function logout() { try { if (EP() && token() && !isAdmin()) fetch(EP() + '/presence', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ off: true }), keepalive: true }); } catch (e) {} try { ['cathsim.code', 'cathsim.user', 'cathsim.token', 'cathsim.role'].forEach(k => localStorage.removeItem(k)); } catch (e) {} location.reload(); }
  $('logout1').onclick = logout; $('logout2').onclick = logout;
  // Neue Version veröffentlicht? Dann einmal frisch laden, statt mit alten Skripten weiterzumachen.
  async function checkVersion() {
    if (!window.CATHSIM_BUILD) return;
    try { const v = (await (await fetch('version.txt', { cache: 'no-store' })).text()).trim();
      if (v && v !== window.CATHSIM_BUILD && sessionStorage.getItem('cathsim.reloaded') !== v) { sessionStorage.setItem('cathsim.reloaded', v); try { await fetch(location.pathname || '/', { cache: 'reload' }); } catch (e) {} location.reload(); }
    } catch (e) {}
  }
  checkVersion();
  { const b = window.CATHSIM_BUILD; const el = document.getElementById('buildTag'); if (el) el.textContent = b ? `Build ${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)} ${b.slice(8, 10)}:${b.slice(10, 12)}` : 'Build lokal'; }
  // ---------- Anmeldung über den Worker ----------
  const EP = () => (cfg.logEndpoint || '').replace(/\/$/, '');
  async function authRequest(body) {
    if (!EP()) throw new Error('Anmeldeserver nicht eingerichtet');
    let r; try { r = await fetch(EP() + '/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ build: window.CATHSIM_BUILD || 'dev' }, body)) }); }
    catch (e) { throw new Error('Anmeldeserver nicht erreichbar'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || 'Anmeldung fehlgeschlagen');
    return j;
  }
  const token = () => { try { return localStorage.getItem('cathsim.token') || ''; } catch (e) { return ''; } };
  // Ist der Anmeldeserver auf dem Stand der Seite? Sonst gehen Registrierung, Konten und Übungen ins Leere.
  let serverOK = null;
  async function checkServer() {
    if (!EP()) return;
    try { const r = await fetch(EP() + '/version?x=' + Date.now(), { cache: 'no-store' }); const j = r.ok ? await r.json() : {}; serverOK = (j.v || 0) >= CathSimAdmin.SERVER_V; S.serverV = j.v || 0; }
    catch (e) { serverOK = null; }
    const note = serverOK === false ? `Anmeldeserver veraltet (Version ${S.serverV}, die Seite braucht ${CathSimAdmin.SERVER_V}) – die aktuelle Datei worker/worker.js aus dem Repo mit „wrangler deploy“ hochladen` : '';
    for (const id of ['gateNote']) { const el = $(id); if (el) { el.textContent = note; el.style.display = note ? '' : 'none'; } }
  }
  checkServer();
  const isAdmin = () => { try { return localStorage.getItem('cathsim.role') === 'admin'; } catch (e) { return false; } };
  window.CS.renderSetup = renderSetup;
  // Zugriff für die Mobil-Ansicht (mobil.js): Fallauswahl und Start ohne den Assistenten der Station
  window.CS.solo = { caseAllowed, diffsFor, stagesFor: (sc) => sc.ct ? CT_STAGES : (sc.us ? US_STAGES : S.catalog.stages),
    start(i, difficulty, stage, seed) { stopLoop(); CathSimCT.stop(); CathSimUS.stop(); const sc = S.catalog.scenarios[i]; S.domain = sc.domain; S.scenario = i; S.picked = true; S.difficulty = difficulty; S.stage = stage; S.seed = seed; resetTray(); startCase(); } };
  // Die Verwaltung lebt in admin.js (auch als eigene Seite admin.html); hier nur eingehängt.
  CathSimAdmin.mount({ EP, token, userName, logout, loadCatalog, postCatalog: (f) => postCatalog(f),
    toStation: () => { $('admin').classList.remove('on'); if (!S.catalog) boot(); } });
  const adminGet = (p) => CathSimAdmin.get(p);
  // ---------- Kommentare zu Fällen (Testphase, später wieder abbauen) ----------
  function currentCase() { const sc = S.catalog && S.catalog.scenarios[S.scenario]; return sc ? { caseId: sc.id, caseTitle: sc.title } : { caseId: '', caseTitle: '' }; }
  $('bNote').onclick = () => { const c = currentCase(); $('noteCase').textContent = c.caseTitle ? `Fall: ${c.caseTitle}` : 'Allgemein'; $('noteState').textContent = 'Geht direkt an Jonathan. Testphase.'; $('noteModal').classList.add('on'); $('noteText').focus(); };
  $('noteClose').onclick = () => $('noteModal').classList.remove('on');
  $('noteModal').addEventListener('click', (e) => { if (e.target === $('noteModal')) $('noteModal').classList.remove('on'); });
  $('noteSend').onclick = async () => {
    const text = $('noteText').value.trim(); if (!text) { $('noteState').textContent = 'Bitte etwas schreiben'; return; }
    $('noteSend').disabled = true;
    try {
      const r = await fetch(EP() + '/comment', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(Object.assign({ text, build: window.CATHSIM_BUILD || 'dev' }, currentCase())) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Fehler');
      $('noteText').value = ''; $('noteState').textContent = 'Danke – angekommen.'; setTimeout(() => $('noteModal').classList.remove('on'), 900);
    } catch (e) { $('noteState').textContent = 'Nicht gesendet: ' + e.message; }
    $('noteSend').disabled = false;
  };
  $('adminOpen').onclick = () => CathSimAdmin.open();
  // Impressum: kleiner Link unten rechts auf der Startseite. Admins melden sich normal mit ihrer Admin-Adresse an.
  $('impressumOpen').onclick = () => $('impressumModal').classList.add('on');
  $('impressumClose').onclick = () => $('impressumModal').classList.remove('on');
  $('impressumModal').addEventListener('click', (e) => { if (e.target.id === 'impressumModal') $('impressumModal').classList.remove('on'); });
  // Anmeldung ins Protokoll schreiben (nur wenn ein Endpunkt eingerichtet ist)
  function logLogin(name, role) {
    if (!cfg.logEndpoint || !name) return Promise.resolve();
    try { return fetch(cfg.logEndpoint.replace(/\/$/, '') + '/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cathsim': cfg.logKey || '' }, body: JSON.stringify({ name, role, t: Date.now(), build: window.CATHSIM_BUILD || 'dev', ua: navigator.userAgent.slice(0, 80) }), keepalive: true }).catch(() => {}); } catch (e) { return Promise.resolve(); }
  }
  // ---------- Kurze Anleitung (Bildfolge) ----------
  // Erscheint einmal nach der Anmeldung, solange sie auf diesem Gerät für dieses Konto noch nicht
  // bis zum Ende angesehen wurde; danach jederzeit über „Anleitung“. INTRO_V hochzählen, wenn sie
  // allen noch einmal gezeigt werden soll.
  const INTRO_V = 1;
  const INTRO = [
    { ic: 'monitor', scene: 'overview', t: 'Interventional Lab in zwei Minuten', p: ['Das Bild läuft hier auf dem großen Bildschirm, gesteuert wird mit dem Handy – oder mit Tastatur und Maus an der Station.', 'Diese Anleitung zeigt die wichtigsten Schritte. Sie lässt sich jederzeit über „Anleitung“ im Menü wieder öffnen.'] },
    { ic: 'list', scene: 'choose', t: 'Fall wählen', p: ['Erst den Bereich (Angiographie, CT, Sono), dann Modul und Fall. Gesperrte Module öffnet der Zugangscode deiner Benutzergruppe – einzugeben unter deinem Namen oben rechts.', 'Danach Schwierigkeit und Startpunkt festlegen und den Materialtisch prüfen. Material lässt sich im Fall jederzeit nachlegen.'] },
    { ic: 'phone', scene: 'link', t: 'Handy als Bedienfeld', p: ['QR-Code mit der Kamera scannen, Namen eingeben – fertig. An der Station antippen, wer steuern darf; alle anderen sehen auf ihrem Handy zu.', 'Wischen schiebt und zieht das gewählte Instrument, Drehen torquet. Die Tasten Fluoro, KM, Serie und Roadmap liegen direkt unter dem Bild.'] },
    { ic: 'route', scene: 'steer', t: 'Draht und Katheter führen', p: ['Links in der Materialliste das Instrument wählen. Der Streifen „Koaxial“ zeigt, was in wem liegt und wie weit. Die Spitze folgt dem Gefäß – drehen lenkt sie in den Abgang.', 'Geduld hilft: kleine Schritte und viel Torque sind sicherer als Schub. Eine Spitze an der Wand zeigt das Bild – und der Fall merkt es sich.'], k: [['↑ ↓', 'schieben'], ['← →', 'torquen'], ['F', 'fein'], ['Tab', 'Instrument wechseln']] },
    { ic: 'radiation', scene: 'imaging', t: 'Bildgebung', p: ['Fluoro zeigt live, KM füllt die Gefäße, eine Serie ergibt die DSA; die Roadmap legt die letzte Serie unters Livebild. Die 3D-Rotation lässt sich drehen, messen und als Arbeitsprojektion übernehmen.', 'C-Bogen mit RAO/LAO und CRAN/CAUD einstellen, „Zentrieren“ holt das Instrument ins Bild. Aufgenommene Serien liegen in der Seitenleiste und lassen sich als Maske nutzen. Dosis und Kontrastmittel werden gezählt.'], k: [['Leer', 'Fluoro'], ['Serie', 'DSA'], ['Roadmap', 'Überlagerung']] },
    { ic: 'aneurysm', scene: 'treat', t: 'Behandeln', p: ['Coils werden aus dem Mikrokatheter ausgeschoben und abgelöst; Ballons füllen und entleeren. Stent, WEB und Flow Diverter entfalten sich, wenn der Mikrokatheter über dem Implantat zurückgezogen wird.', '„Weiteres Material“ legt Produkte nach – auch Alternativen wie Ballon oder Stent, wenn das Coiling nicht hält. Aspirieren hilft bei Thromben.'], k: [['A', 'Coil ablösen'], ['Füllen', 'Ballon'], ['Applikator zurück', 'Implantat freisetzen']] },
    { ic: 'body', scene: 'ctus', t: 'CT und Ultraschall', p: ['CT: Schicht wählen, Zielpunkt und Einstichstelle planen, einstechen – dann blind vorschieben und mit dem Dreischuss kontrollieren, bis die Nadel sitzt.', 'Sono: Der Schallkopf ist die zweite Hand. Nadel im Schallfenster halten, Gefäß treffen, Draht durch die Nadel, Nadel zurück, Schleuse über den Draht.'], k: [['Enter', 'einstechen'], ['Leer', 'Dreischuss / Kompression']] },
    { ic: 'flag', scene: 'progress', t: 'Stand, Bilanz und Fortschritt', p: ['„Ablauf“ listet die Schritte des Falls, „Stand des Falls“ zeigt jederzeit, wo du stehst und was noch fehlt. Am Ende kommt die Bilanz: Ergebnis, Zeit, Dosis, Komplikationen.', 'Abgeschlossene Fälle findest du unter deinem Namen. Über „Feedback zum Fall“ kannst du uns schreiben, was auffällt – das hilft beim Weiterbauen.'] },
  ];
  const introKey = () => 'cathsim.intro.' + userName().toLowerCase();
  const introSeen = () => { try { return +(localStorage.getItem(introKey()) || 0) >= INTRO_V; } catch (e) { return false; } };
  const markIntro = () => { try { localStorage.setItem(introKey(), String(INTRO_V)); } catch (e) {} };
  let introAt = 0;
  function renderIntro() {
    const s = INTRO[introAt], last = introAt === INTRO.length - 1;
    $('introBody').innerHTML = `<div class="iscene" id="introScene"></div><div class="itext"><h3>${esc(s.t)}</h3>${s.p.map(t => `<p>${esc(t)}</p>`).join('')}${s.k ? `<div class="keys">${s.k.map(([a, b]) => `<span><kbd>${esc(a)}</kbd>${esc(b)}</span>`).join('')}</div>` : ''}</div>`;
    if (window.CathSimIntro) CathSimIntro.play(s.scene, $('introScene'));
    $('introDots').innerHTML = INTRO.map((_, i) => `<i class="${i === introAt ? 'on' : ''}"></i>`).join('');
    $('introCount').textContent = `${introAt + 1} / ${INTRO.length}`;
    $('introPrev').style.visibility = introAt ? '' : 'hidden'; $('introSkip').style.display = last ? 'none' : '';
    $('introNext').innerHTML = last ? `${ic('check')} Los geht's` : `Weiter ${ic('chevR')}`;
  }
  function openIntro(at) { introAt = at || 0; renderIntro(); $('introModal').classList.add('on'); $('introNext').focus(); }
  function closeIntro() { markIntro(); $('introModal').classList.remove('on'); if (window.CathSimIntro) CathSimIntro.stop(); }
  $('introOpen').onclick = () => openIntro(0); $('introOpen2').onclick = () => openIntro(0);
  $('introClose').onclick = closeIntro; $('introSkip').onclick = closeIntro;
  $('introNext').onclick = () => { if (introAt >= INTRO.length - 1) closeIntro(); else { introAt++; renderIntro(); } };
  $('introPrev').onclick = () => { if (introAt > 0) { introAt--; renderIntro(); } };
  $('introModal').addEventListener('click', (e) => { if (e.target === $('introModal')) closeIntro(); });
  document.addEventListener('keydown', (e) => { if (!$('introModal').classList.contains('on')) return;
    if (e.key === 'Escape') closeIntro(); else if (e.key === 'ArrowRight' || e.key === 'Enter') $('introNext').click(); else if (e.key === 'ArrowLeft') $('introPrev').click(); else return; e.preventDefault(); });
  Object.assign(window.CS, { openIntro });
  async function boot() {
    $('gate').style.display = 'none';
    const whoBtn = () => { $('setupUser').innerHTML = `${ic('users')} <span class="nm">${esc(userName())}${S.me && S.me.email ? `<small>${esc(S.me.email)}</small>` : ''}</span>`; };
    Promise.all([loadDone(), loadAccess()]).then(() => { whoBtn(); if (S.catalog) renderSetup(); });
    whoBtn();
    $('adminOpen').style.display = isAdmin() ? '' : 'none';
    loaderShow(); setLoad(0.02, 'Materialien werden geladen …');
    try {
      await loadCatalog();
      resetTray(); $('setup').classList.add('on'); renderSetup(); postCatalog();
      if (CathSimLink.solo) ensureLink(); else if (!introSeen() && !isAdmin()) openIntro(0);
    } catch (err) { setLoad(LD.frac, 'Fehler: ' + err.message); $('ldSub').textContent = 'Seite neu laden und noch einmal versuchen'; console.error(err); }
  }
  // Engine und Fallliste laden – für die Station und, falls nötig, für die Verwaltung (Modulliste).
  async function loadCatalog() {
    if (S.catalog) return S.catalog;
    S.catalog = await loadEngine();
    // Empfohlenes Material steckt nicht im Katalog-JSON: über den Fall nachladen
    S.catalog.scenarios.forEach((s, i) => { s.recommended = s.recommended || []; });
    E.ex.cs_start(0, 1, 0, 0, 0); E.ex.cs_hud(); const h = E.result(); S.catalog.scenarios[0].recommended = h.devices.map(d => d.id);
    for (let i = 1; i < S.catalog.scenarios.length; i++) { E.ex.cs_start(i, 1, 0, 0, 0); E.ex.cs_hud(); S.catalog.scenarios[i].recommended = E.result().devices.map(d => d.id); }
    for (const c of CathSimCT.CASES.concat(CathSimUS.CASES)) S.catalog.scenarios.push(Object.assign({ notes: [], steps: [], source: '' }, c));
    prefetchPreviews();
    return S.catalog;
  }
  $('codeGo').onclick = async () => {
    const u = $('user').value.trim();
    if (!u) { $('codeErr').textContent = 'Bitte einen Namen eingeben'; return; }
    $('codeErr').textContent = ''; $('codeGo').disabled = true;
    try { const j = await authRequest({ name: u, password: $('code').value, role: 'station' });
      try { localStorage.setItem('cathsim.user', j.name); localStorage.setItem('cathsim.token', j.token); localStorage.setItem('cathsim.role', j.role); localStorage.setItem('cathsim.org', j.org || ''); } catch (e) {}
      $('code').value = '';
      // Altes Konto mit dem gemeinsamen Passwort: erst ein eigenes festlegen.
      if (j.needsPassword) { $('gateLogin').style.display = 'none'; $('gatePw').style.display = ''; $('pwNew').focus(); } else boot();
    } catch (e) { $('codeErr').textContent = e.message; }
    $('codeGo').disabled = false;
  };
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('codeGo').click(); });
  $('pwGo').onclick = async () => {
    const err = $('pwErr'); err.textContent = '';
    const p1 = $('pwNew').value, p2 = $('pwNew2').value;
    if (p1.length < 8) { err.textContent = 'Mindestens 8 Zeichen'; return; }
    if (p1 !== p2) { err.textContent = 'Die Passwörter stimmen nicht überein'; return; }
    $('pwGo').disabled = true;
    try { const r = await fetch(EP() + '/password', { method: 'POST', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ password: p1 }) }); const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.error || 'Speichern fehlgeschlagen'); $('pwNew').value = $('pwNew2').value = ''; boot(); }
    catch (e) { err.textContent = e.message; }
    $('pwGo').disabled = false;
  };
  $('pwNew2').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pwGo').click(); });
  // ---------- Registrierung ----------
  const showReg = (on) => { $('gateLogin').style.display = on ? 'none' : ''; $('gateReg').style.display = on ? '' : 'none'; $('tabLogin').classList.toggle('on', !on); $('tabReg').classList.toggle('on', on); if (on) { loadOrgs(); $('regFirst').focus(); } };
  $('tabLogin').onclick = () => showReg(false); $('tabReg').onclick = () => showReg(true);
  async function loadGroups() {
    if (!EP()) return;
    try { const r = await fetch(EP() + '/groups?x=' + Date.now(), { cache: 'no-store' }); const list = await r.json(); if (!Array.isArray(list)) return;
      $('regGroupRow').style.display = list.length ? '' : 'none'; S.groupsExist = list.length > 0;
      const sel = $('regGroup'), cur = sel.value; sel.innerHTML = '<option value="">Benutzergruppe wählen …</option>' + list.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join(''); if (cur) sel.value = cur;
    } catch (e) {}
  }
  async function loadOrgs() {
    loadGroups();
    if (!EP()) return;
    try { const r = await fetch(EP() + '/orgs?x=' + Date.now(), { cache: 'no-store' }); const list = await r.json(); if (!Array.isArray(list)) return;
      const sel = $('regOrg'), cur = sel.value; sel.innerHTML = '<option value="">Organisation wählen …</option>' + list.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('') + '<option value="__new">Andere Organisation …</option>'; sel.value = cur;
    } catch (e) {}
  }
  $('regOrg').addEventListener('change', () => { const n = $('regOrg').value === '__new'; $('regOrgNew').style.display = n ? '' : 'none'; if (n) $('regOrgNew').focus(); });
  $('regGo').onclick = async () => {
    const err = $('regErr'); err.className = 'err'; err.textContent = '';
    const org = '';
    const body = { first: $('regFirst').value.trim(), last: $('regLast').value.trim(), email: $('regEmail').value.trim(), org, password: $('regPw').value, group: $('regGroup').value, code: $('regCode').value.trim(), build: window.CATHSIM_BUILD || 'dev' };
    if (S.groupsExist && !body.group) { err.textContent = 'Bitte deine Benutzergruppe wählen'; return; }
    if (body.group && !body.code) { err.textContent = 'Für die Benutzergruppe fehlt der Zugangscode'; return; }
    if (!body.first || !body.last) { err.textContent = 'Vor- und Nachname eingeben'; return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) { err.textContent = 'Bitte eine gültige E-Mail-Adresse eingeben'; return; }
    if (body.password.length < 8) { err.textContent = 'Das Passwort braucht mindestens 8 Zeichen'; return; }
    if (body.password !== $('regPw2').value) { err.textContent = 'Die Passwörter stimmen nicht überein'; return; }
    if (!EP()) { err.textContent = 'Anmeldeserver nicht eingerichtet'; return; }
    $('regGo').disabled = true;
    try {
      const r = await fetch(EP() + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      // Antwort eines alten Workers, der noch Organisationen kennt: die Seite hat dieses Feld nicht mehr.
      if (!r.ok) { const j0 = await r.clone().json().catch(() => ({})); if (/Organisation/i.test(j0.error || '')) throw new Error('Der Anmeldeserver ist veraltet und verlangt noch eine Organisation – bitte die aktuelle Datei worker/worker.js aus dem Repo deployen'); }
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) throw new Error('Der Anmeldeserver kennt noch keine Registrierung – Worker aktualisieren');
      if (!r.ok || !j.ok) throw new Error(j.error || 'Registrierung fehlgeschlagen');
      if (j.token) {
        try { localStorage.setItem('cathsim.user', j.name); localStorage.setItem('cathsim.token', j.token); localStorage.setItem('cathsim.role', j.role || 'user'); localStorage.setItem('cathsim.org', j.org || ''); } catch (e) {}
        $('regPw').value = $('regPw2').value = ''; boot(); return;
      }
      err.className = 'err ok'; err.textContent = (j.note || 'Die Registrierung wartet noch auf die Freischaltung') + ' – diese Seite meldet sich von selbst, sobald der Admin dich freigeschaltet hat.';
      $('user').value = body.email;
      // Auf die Freischaltung warten: alle 8 s nachfragen; dann mit den eingegebenen Daten anmelden
      clearInterval(S.regPoll);
      const pw = body.password;
      S.regPoll = setInterval(async () => {
        try { const r = await fetch(EP() + '/regstatus?email=' + encodeURIComponent(body.email) + '&x=' + Date.now(), { cache: 'no-store' }); const j2 = await r.json();
          if (j2.status === 'approved') { clearInterval(S.regPoll); err.textContent = 'Freigeschaltet – du wirst angemeldet …';
            try { const a = await authRequest({ name: body.email, password: pw, role: 'station' });
              try { localStorage.setItem('cathsim.user', a.name); localStorage.setItem('cathsim.token', a.token); localStorage.setItem('cathsim.role', a.role || 'user'); localStorage.setItem('cathsim.org', a.org || ''); } catch (e) {}
              $('regPw').value = $('regPw2').value = ''; boot(); }
            catch (e) { err.textContent = 'Freigeschaltet – bitte jetzt anmelden.'; showReg(false); $('code').focus(); } }
          else if (j2.status === 'declined') { clearInterval(S.regPoll); err.className = 'err'; err.textContent = 'Die Registrierung wurde abgelehnt – bitte beim Admin melden.'; }
        } catch (e) {}
      }, 8000);
    } catch (e) { err.textContent = e.message; }
    $('regGo').disabled = false;
  };
  for (const id of ['regFirst', 'regLast', 'regEmail', 'regOrgNew', 'regPw', 'regPw2', 'regCode']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('regGo').click(); });
  $('user').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('code').focus(); });
  try { const n = localStorage.getItem('cathsim.user'); if (n) $('user').value = n; } catch (e) {}
  if (gateOk()) boot(); else $('user').focus();
})();
