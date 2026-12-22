// Handy-Bedienfeld: Wischen schiebt und torquiert, Tasten lösen Aktionen aus. Der Zustand
// kommt von der Station; gezeichnet wird das koaxiale Bedienfeld wie in der iPhone-App.
(function () {
  const $ = (id) => document.getElementById(id);
  let link = null, status = null, fine = false, partner = null, coupling = false, holding = false, tableMode = false, swiped = 0, myName = '', myId = '';
  // Jedes Handy hat eine feste eigene Kennung (Name#xxxx): zwei Handys mit demselben Namen an einer
  // Station bleiben so unterscheidbar, und nur das ausgewählte steuert.
  const myPid = (() => { try { let v = localStorage.getItem('cathsim.pid'); if (!v) { v = Math.random().toString(36).slice(2, 6); localStorage.setItem('cathsim.pid', v); } return v; } catch (e) { return Math.random().toString(36).slice(2, 6); } })();
  const nm = (id) => String(id || '').replace(/#[a-z0-9]+$/i, '');
  let chipAct = -2, scanStream = null, scanning = false;
  // Bewegungen tragen die Uhrzeit des Handys: die Station spielt sie im selben Takt ab, auch wenn das Netz sie bündelt.
  const send = (o) => { noteMotion(o); const mv = o.t === 'adv' || o.t === 'tq' || o.t === 'sheath'; return link && link.send(Object.assign({ by: myId }, o, mv ? { ts: Math.round(performance.now()) } : {})); };
  // Was gerade übertragen wird, je Instrument und Zug: Vorschub, Torque, Schleuse. Nach kurzer Ruhe beginnt ein neuer Zug.
  var MOT = {};
  function noteMotion(o) {
    if (o.t !== 'adv' && o.t !== 'tq' && o.t !== 'sheath') return;
    const now = performance.now(); let m = MOT[o.i];
    if (!m || now - m.t > 1500) m = MOT[o.i] = { mm: 0, deg: 0, sh: 0, t0: now, t: now };
    if (o.t === 'adv') m.mm += o.mm; else if (o.t === 'tq') m.deg += o.rad * 180 / Math.PI; else m.sh += o.mm;
    m.t = now;
  }

  // Das Handy ist frei: nur ein Name, damit die Station zeigt, wer verbunden ist.
  // Kein Passwort, keine Liste – bei Vorträgen verbindet sich, wer will.
  function connectWith(code) {
    myName = $('name').value.trim().slice(0, 24).replace(/#/g, ''); if (!myName) { $('cstate').textContent = 'Bitte einen Namen eingeben'; return; } myId = `${myName}#${myPid}`;
    code = code.trim().toUpperCase(); if (code.length < 4) { $('cstate').textContent = 'Code zu kurz'; return; }
    if (!CathSimLink.solo) try { localStorage.setItem('cathsim.room', code); localStorage.setItem('cathsim.name', myName); localStorage.setItem('cathsim.roomT', String(Date.now())); } catch (e) {}
    let lastSt = '';
    link = CathSimLink.connect(code, 'controller', onMessage, (st, url) => {
      $('cstate').textContent = st; $('state').className = 'state' + (st === 'verbunden' ? ' ok' : '');
      if (st === 'verbunden' && lastSt !== st) sayHello(); lastSt = st;
    });
    $('roomcode').textContent = '· ' + code; $('me').textContent = '· ' + myName;

    stopScanner();
    $('connect').style.display = 'none'; $('app').classList.add('on');
    setInterval(() => { if (link && link.connected) send({ t: 'hb' }); }, 5000);
    // Wache: kommt von der Station ein paar Sekunden nichts (sie sendet laufend), ist die Verbindung
    // meist tot, ohne dass der Browser es merkt – dann selbst neu verbinden, statt neu scannen zu lassen.
    let lastRedial = 0;
    const redial = (why) => { const now = Date.now(); if (!link || now - lastRedial < 8000) return; lastRedial = now; $('cstate').textContent = 'verbinde neu …'; link.redial(); };
    setInterval(() => { if (link && document.visibilityState === 'visible' && Date.now() - link.lastIn > 7000) redial('still'); }, 2000);
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 2000) { lastRedial = 0; redial('wach'); } });
    window.addEventListener('pageshow', (e) => { if (e.persisted) { lastRedial = 0; redial('zurück'); } });
    window.addEventListener('online', () => { lastRedial = 0; redial('online'); });
    // Installierte App (Home-Bildschirm): beim Zurückkommen meldet iOS nicht immer visibilitychange – dann helfen
    // focus und resume. Und gleich die Station grüßen, damit sie das Handy wieder in der Liste führt.
    const back = () => { if (hiddenAt && Date.now() - hiddenAt > 2000) { hiddenAt = 0; lastRedial = 0; redial('zurück'); } else sayHello(); };
    window.addEventListener('focus', back); document.addEventListener('resume', back);
    draw();
    setTimeout(() => { if (cfg.mode === 'gest') startGestures(); }, 0);   // erst wenn alles weiter unten initialisiert ist
  }
  // Freigegeben ist, wer an der Station gewählt wurde – auch unter einer älteren Kennung desselben Namens
  // (Safari und installierte App, Neuladen: dasselbe Handy meldet sich mit neuer Nummer).
  const isMe = (id) => !!id && (id === myId || nm(id) === myName);
  function sayHello() { if (link && link.connected) link.send({ role: 'controller', name: myId, t: Date.now() }, true); }
  function onMessage(kind, msg) {
    if (kind === 'status') {
      // eben gegriffen: bis die Station den Wechsel bestätigt, bleibt das gegriffene Instrument aktiv
      if (pendingSel) { if (msg.active === pendingSel.i || performance.now() - pendingSel.t > 800) pendingSel = null; else msg.active = pendingSel.i; }
      // CT und Ultraschall kennen keine Instrumentenliste – der Wisch im Feld darf trotzdem nicht stolpern
      if (!Array.isArray(msg.devices)) { msg.devices = []; if (msg.active === undefined) msg.active = -1; }
      if (status && msg.active !== status.active) MOT = {};
      // Draht herausgezogen und wieder eingeführt: zurück in den groben Modus, damit man ihn
      // schnell bis an die Katheterspitze vorschiebt – fein wird erst am Ziel wieder gearbeitet.
      if (fine && status && Array.isArray(status.devices)) {
        const a = msg.devices[msg.active], was = status.devices[msg.active];
        if (a && was && a.wire && a.name === was.name && ((a.inserted && !was.inserted) || (a.inserted && was.ins > 30 && a.ins < 5))) { fine = false; lbl('bFine', 'grob'); $('bFine').className = 'tile'; }
      }
      status = msg; try { if (!msg.waiting && !msg.ct && !msg.us) feelStatus(msg); render(); } catch (e) {} try { showSurvey(msg.survey); } catch (e) {} showPoll(msg.waiting ? msg.poll : null); showLesson(msg.waiting ? msg.lesson : null); }
    if (kind === 'hello' && msg.role === 'station') { $('state').className = 'state ok'; sayHello(); }
  }
  // Vorlesung: Wer an der Station ausgewählt ist, scrollt hier durch die Schichten und zeigt mit dem Finger ins Bild
  const LP = { key: '', i: 0, n: 0, touch: 0, sent: 0, t: 1, wd: 1, mode: 'wn' };
  function showLesson(ls) {
    let el = $('lpad'); const on = !!(ls && ls.key && isMe(ls.ctrl));
    if (!ls) { if (el) el.classList.remove('on'); return; }
    if (!el) { el = document.createElement('div'); el.id = 'lpad'; el.innerHTML = '<div class="sheet info"><div class="lpk">Kurs</div><div class="lpt">Neuroradiologie</div><div class="lpc" id="lpCase"></div><div class="sub" id="lpHint"></div></div><div class="sheet pad"><div class="shead"><b>Du bist dran</b></div><div class="sub" id="lpSub"></div><div class="lpseg"><button data-m="wn" class="on">Scrollen · Fenstern</button><button data-m="pt">Zeigen</button><button data-m="rs">Zurück</button></div><div id="lpBox"><img id="lpImg" alt=""><i id="lpDot"></i><b id="lpWl"></b></div><input id="lpRange" type="range" min="0" max="1" step="1" value="0"><div class="plnote" id="lpNo"></div><svg width="0" height="0" style="position:absolute"><filter id="lpWf" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feComponentTransfer><feFuncR type="linear" slope="1" intercept="0"/><feFuncG type="linear" slope="1" intercept="0"/><feFuncB type="linear" slope="1" intercept="0"/></feComponentTransfer></filter></svg></div>'; document.body.appendChild(el);
      el.querySelector('.lpseg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.m === 'rs') { LP.t = LP.wd; LP.wt = performance.now(); paintWin(); send({ t: 'lwn', w: null }); return; } LP.mode = b.dataset.m; paintMode(); });
      paintMode();
      const box = $('lpBox'), pt = (e, up) => { const r = box.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, d = $('lpDot'); const now = performance.now();
        // Scrollen · Fenstern: die erste deutliche Bewegung entscheidet – senkrecht blättert durch die Schichten, waagrecht ändert das Fenster
        if (LP.mode === 'wn') { if (up) { if (LP.g && LP.g.ax === 'x') send({ t: 'lwn', w: +LP.t.toFixed(3) }); LP.g = null; return; } if (!LP.g) LP.g = { x: e.clientX, y: e.clientY, t: LP.t, i: LP.i, ax: '' }; const g = LP.g, dx = e.clientX - g.x, dy = e.clientY - g.y;
          if (!g.ax && Math.hypot(dx, dy) > 10) g.ax = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
          if (g.ax === 'x') { LP.t = Math.max(0, Math.min(3, g.t + dx * .012)); LP.wt = now; paintWin(); if (now - LP.sent > 60) { LP.sent = now; send({ t: 'lwn', w: +LP.t.toFixed(3) }); } }
          else if (g.ax === 'y') { const ni = Math.max(0, Math.min(LP.n - 1, Math.round(g.i + dy / 7))); if (ni !== LP.i) { LP.i = ni; LP.touch = now; $('lpRange').value = ni; paintLesson(); send({ t: 'lsl', i: ni }); } } return; }
        if (up) { d.style.display = 'none'; send({ t: 'lpt', x: -1, y: -1 }); return; } d.style.display = 'block'; d.style.left = (x * 100) + '%'; d.style.top = (y * 100) + '%';
        if (now - LP.sent > 60) { LP.sent = now; send({ t: 'lpt', x: +Math.max(0, Math.min(1, x)).toFixed(3), y: +Math.max(0, Math.min(1, y)).toFixed(3) }); } };
      box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); LP.down = true; pt(e); e.preventDefault(); });
      box.addEventListener('pointermove', (e) => { if (LP.down) pt(e); }); const end = (e) => { if (LP.down) { LP.down = false; pt(e, true); } }; box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
      $('lpRange').addEventListener('input', (e) => { LP.i = +e.target.value; LP.touch = performance.now(); paintLesson(); send({ t: 'lsl', i: LP.i }); }); }
    el.classList.add('on'); el.classList.toggle('ctl', on); $('lpCase').textContent = ls.title || ''; $('lpHint').textContent = (myName ? myName + ' · ' : '') + 'Schau nach vorn. Abstimmungen und Bilder erscheinen hier, wenn du dran bist.';
    if (!on) { LP.key = ''; return; }
    const fresh = ls.key !== LP.key; LP.key = ls.key; LP.n = ls.n; $('lpBox').style.aspectRatio = String(ls.a); $('lpBox').style.width = `min(100%, calc(56vh * ${ls.a}))`;
    LP.enc = !!ls.enc; LP.wd = ls.wd == null ? 1 : ls.wd; if (fresh || performance.now() - (LP.wt || 0) > 2500) { const t = ls.wt == null ? LP.wd : ls.wt; if (fresh || t !== LP.t || LP.enc !== LP.encP) { LP.t = t; LP.encP = LP.enc; paintWin(); } }
    if (fresh || performance.now() - LP.touch > 2500) { LP.i = ls.i; $('lpRange').max = Math.max(1, ls.n - 1); $('lpRange').value = ls.i; }
    el.classList.add('on'); paintLesson();
  }
  // Fenstern am Handy – dieselbe Rechnung wie an der Station (lesson.js: WP, DEC, winTable): t 0 Schlaganfall · 1 Hirn · 2 Subdural · 3 Knochen
  const WP = [[36, 40, 'Schlaganfall'], [40, 80, 'Hirn'], [70, 200, 'Subdural'], [500, 2000, 'Knochen']];
  const DEC = (v) => v < 1 ? -3000 : v <= 20 ? -200 + v * 9 : v <= 200 ? -20 + (v - 20) * 140 / 180 : 120 + (v - 200) * 1680 / 55;
  function paintWin() { const t = LP.t == null ? 1 : LP.t, f = document.querySelectorAll('#lpWf feComponentTransfer > *'), def = Math.abs(t - (LP.wd == null ? 1 : LP.wd)) < .03; let txt = '';
    if (LP.enc) { const i = Math.min(2, Math.floor(t)), q = t - i, a = WP[i], b = WP[i + 1], c = a[0] + (b[0] - a[0]) * q, w = a[1] * Math.pow(b[1] / a[1], q), lo = c - w / 2; let tb = ''; for (let k = 0; k < 256; k++) tb += Math.max(0, Math.min(1, (DEC(k) - lo) / w)).toFixed(3) + ' ';
      f.forEach(x => { x.setAttribute('type', 'table'); x.setAttribute('tableValues', tb); }); txt = WP[Math.round(t)][2]; }
    else { const sl = 1 / Math.pow(2, t - 1); f.forEach(x => { x.setAttribute('type', 'linear'); x.setAttribute('slope', sl.toFixed(3)); x.setAttribute('intercept', (.5 - .5 * sl).toFixed(3)); }); txt = ''; }
    if ($('lpWl')) $('lpWl').textContent = txt; }
  function paintMode() { const m = LP.mode || 'wn'; document.querySelectorAll('#lpad .lpseg button').forEach(b => b.classList.toggle('on', b.dataset.m === m)); if ($('lpSub')) $('lpSub').textContent = m === 'wn' ? 'Im Bild wischen: hoch/runter blättert durch die Schichten, links/rechts ändert das Fenster.' : 'Im Bild tippen und ziehen – der Punkt erscheint vorn auf der Folie.'; if ($('lpDot')) $('lpDot').style.display = 'none'; }
  function paintLesson() { $('lpImg').src = `lesson/ct/${LP.key}/${String(LP.i).padStart(2, '0')}.jpg${window.CATHSIM_BUILD ? '?v=' + window.CATHSIM_BUILD : ''}`; $('lpNo').textContent = `Schicht ${LP.i + 1} von ${LP.n}`; }
  // Abstimmung im Lehrmodul: die Station schickt Frage und Antworten, das Handy eine Stimme (änderbar bis zur Auflösung)
  const PL = { id: '', k: -1, p: null };
  function paintPoll() { const q = PL.p; if (!q) return; $('plSub').textContent = q.sub || ''; $('plQ').textContent = q.q;
    $('plOpts').innerHTML = q.opts.map((o, i) => `<button data-k="${i}" class="${i === PL.k ? 'on' : ''}${q.done && i === q.ok ? ' ok' : ''}" ${q.done ? 'disabled' : ''}><i>${'ABCDE'[i]}</i><span></span>${q.done && q.pct ? `<em>${q.pct[i]} %</em>` : ''}</button>`).join('');
    $('plOpts').querySelectorAll('span').forEach((s, i) => { s.textContent = q.opts[i]; });
    $('plNote').textContent = q.done ? (PL.k === q.ok ? 'Richtig.' : 'Aufgelöst – die richtige Antwort ist grün.') : (PL.k >= 0 ? 'Stimme gezählt – du kannst sie noch ändern.' : 'Antwort antippen'); }
  function showPoll(p) {
    let el = $('poll');
    if (!p) { if (el) el.classList.remove('on'); return; }
    if (!el) { el = document.createElement('div'); el.id = 'poll'; el.innerHTML = '<div class="sheet"><div class="shead"><b>Abstimmung</b></div><div class="sub" id="plSub"></div><div class="plq" id="plQ"></div><div id="plOpts"></div><div class="plnote" id="plNote"></div></div>'; document.body.appendChild(el);
      el.addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (!b || b.disabled) return; PL.k = +b.dataset.k; send({ t: 'vote', id: PL.id, k: PL.k }); if (navigator.vibrate) navigator.vibrate(10); paintPoll(); }); }
    const same = PL.p && p.id === PL.id && !!p.done === !!PL.p.done;
    if (p.id !== PL.id) { PL.id = p.id; PL.k = -1; }
    PL.p = p; el.classList.add('on'); if (!same) paintPoll();
  }
  // Evaluation nach einem erfolgreichen Fall – die Station schickt den Fragebogen mit, wenn die Benutzergruppe ihn eingeschaltet hat.
  const SV = { id: 0, done: 0, ans: {} };
  function showSurvey(sv) {
    if (!sv || sv.id === SV.done) { if (SV.id && (!sv || sv.id !== SV.id)) { $('survey').classList.remove('on'); SV.id = 0; } return; }
    if (sv.id === SV.id) return;
    SV.id = sv.id; SV.ans = {}; SV.n = sv.questions.length;
    if ($('svHead')) $('svHead').textContent = sv.kind === 'kurs' ? 'Wie war der Kurs?' : 'Wie war der Fall?';
    $('svCase').textContent = (sv.caseTitle || '') + ' · 1 = gar nicht, 5 = sehr';
    $('svQs').innerHTML = sv.questions.map(q => `<div class="q"><span></span><div class="rate" data-q="${q.key}">${[1, 2, 3, 4, 5].map(v => `<button data-v="${v}">${v}</button>`).join('')}</div><div class="ends"><i>gar nicht</i><i>sehr</i></div></div>`).join('');
    $('svQs').querySelectorAll('.q span').forEach((el, i) => { el.textContent = sv.questions[i].text; });
    $('svComment').value = ''; $('svSend').disabled = true; $('survey').classList.add('on');
  }
  $('svQs').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; const r = b.parentElement;
    SV.ans[r.dataset.q] = +b.dataset.v; r.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); if (navigator.vibrate) navigator.vibrate(8);
    $('svSend').disabled = Object.keys(SV.ans).length < SV.n; });
  const closeSurvey = () => { SV.done = SV.id; SV.id = 0; $('survey').classList.remove('on'); };
  $('svSend').onclick = () => { send({ t: 'survey', answers: SV.ans, comment: $('svComment').value.trim() }); closeSurvey(); };
  $('svSkip').onclick = () => { send({ t: 'surveySkip' }); closeSurvey(); };
  $('go').onclick = () => connectWith($('code').value);
  $('logout').onclick = () => { try { localStorage.removeItem('cathsim.name'); localStorage.removeItem('cathsim.room'); } catch (e) {} location.href = location.pathname; };
  (async () => { if (!window.CATHSIM_BUILD) return; try { const v = (await (await fetch('version.txt', { cache: 'no-store' })).text()).trim(); if (v && v !== window.CATHSIM_BUILD && sessionStorage.getItem('cathsim.reloaded') !== v) { sessionStorage.setItem('cathsim.reloaded', v); try { await fetch(location.pathname, { cache: 'reload' }); } catch (e) {} location.reload(); } } catch (e) {} })();
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') connectWith($('code').value); });
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('code').focus(); });
  try { const r = localStorage.getItem('cathsim.room'); if (r) $('code').value = r; const n = localStorage.getItem('cathsim.name'); if (n) $('name').value = n; } catch (e) {}
  // Code aus dem QR-Link übernehmen
  if (CathSimLink.solo) { let u = ''; try { u = localStorage.getItem('cathsim.user') || ''; } catch (e) {} $('name').value = u || 'Handy'; setTimeout(() => connectWith(CathSimLink.solo), 0); }
  // Mobil-Ansicht: C-Bogen, Bildfeld und Tisch liegen hinter einem Knopf
  $('bArm').onclick = (e) => { e.stopPropagation(); const on = $('app').classList.toggle('arm'); $('bArm').classList.toggle('lit', on); if (!on && tableMode) $('bTable').click(); };
  const qp = CathSimLink.solo || new URLSearchParams(location.search).get('code'); if (!CathSimLink.solo && qp) { $('code').value = qp.toUpperCase(); if ($('name').value) connectWith(qp); else $('name').focus(); }
  // Installierte App ohne Link: zuletzt genutzten Raum von selbst wieder verbinden (bis 10 Stunden), statt die
  // Eingabe zu zeigen – „abmelden" in der App löscht Raum und Namen, dann kommt die Eingabe wieder.
  const recent = (() => { try { const t = +localStorage.getItem('cathsim.roomT') || 0; return $('code').value && $('name').value && Date.now() - t < 36e5 * 10; } catch (e) { return false; } })();
  if (!qp && recent) { $('cstate').textContent = 'verbinde mit ' + $('code').value + ' …'; connectWith($('code').value); }

  // Kamera: beim Öffnen gleich nach dem QR-Code der Station suchen. Dekodiert wird
  // im Bild selbst (jsQR, lokal mitgeliefert); der BarcodeDetector des Browsers hilft
  // nur, wo er QR-Codes wirklich kann – Safari hat ihn nicht.
  const scanMsg = (t) => { $('scanText').textContent = t; };
  function takeCode(text) {
    const m = /code=([A-Z0-9]{4,8})/i.exec(text) || /^\s*([A-Z0-9]{6})\s*$/i.exec(text); if (!m) return false;
    const code = m[1].toUpperCase(); $('code').value = code; scanMsg('Code erkannt: ' + code);
    if (navigator.vibrate) navigator.vibrate(30); stopScanner();
    if ($('name').value.trim()) connectWith(code); else { $('name').focus(); $('cstate').textContent = 'Jetzt noch den Namen eingeben'; }
    return true;
  }
  async function startScanner() {
    if (link || scanning) return;
    if (!window.isSecureContext) { scanMsg('Kamera gibt es nur über https – Code eintippen'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { scanMsg('Kein Kamerazugriff in diesem Browser – Code eintippen'); return; }
    if (!window.jsQR && !('BarcodeDetector' in window)) { scanMsg('QR-Leser nicht geladen – Code eintippen'); return; }
    $('camGo').style.display = 'none'; scanMsg('Kamera startet …');
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) {
      scanMsg(e && e.name === 'NotAllowedError' ? 'Kamerazugriff abgelehnt – in den Einstellungen erlauben oder Code eintippen' : 'Kamera nicht verfügbar – Code eintippen');
      $('camGo').style.display = ''; return;
    }
    const video = $('cam'); video.setAttribute('playsinline', ''); video.muted = true; video.srcObject = scanStream;
    try { await video.play(); } catch (e) { $('camGo').style.display = ''; scanMsg('Zum Starten antippen'); stopScanner(); return; }
    scanning = true; scanMsg('QR-Code der Station vor die Kamera halten');
    const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let detector = null;
    try { if ('BarcodeDetector' in window && BarcodeDetector.getSupportedFormats) { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) detector = new BarcodeDetector({ formats: ['qr_code'] }); } } catch (e) {}
    let n = 0, lastErr = '';
    const tick = async () => {
      if (!scanning) return;
      if (video.readyState >= 2 && video.videoWidth) {
        let text = null;
        try {
          // Auf ~640 px verkleinern: schnell genug für 8 Bilder/s, fein genug für den Code
          const vw = video.videoWidth, vh = video.videoHeight; const k = Math.min(1, 640 / Math.max(vw, vh));
          const w = Math.round(vw * k), h = Math.round(vh * k); if (canvas.width !== w) { canvas.width = w; canvas.height = h; }
          ctx.drawImage(video, 0, 0, w, h);
          if (window.jsQR) { const img = ctx.getImageData(0, 0, w, h); const r = jsQR(img.data, w, h, { inversionAttempts: (n & 1) ? 'attemptBoth' : 'dontInvert' }); if (r && r.data) text = r.data; }
          if (!text && detector) { const codes = await detector.detect(canvas); if (codes.length) text = codes[0].rawValue; }
        } catch (e) { if (String(e) !== lastErr) { lastErr = String(e); console.warn('Scanner', e); } }
        n++;
        if (text && takeCode(text)) return;
        if (text && n % 8 === 0) scanMsg('Das ist kein Code der Station – den QR-Code der Station scannen');
      }
      setTimeout(tick, 120);
    };
    tick();
  }
  function stopScanner() { scanning = false; if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; } const v = $('cam'); if (v) v.srcObject = null; }
  $('camGo').onclick = startScanner;
  $('scanBox').addEventListener('click', () => { if (!scanning && !link) startScanner(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopScanner(); else if (!link) startScanner(); });
  if (!qp && !recent) startScanner();

  // ---------- Haptik ----------
  // Android kann vibrieren (Dauer in ms). iOS hat dafür keine Schnittstelle; Safari löst aber
  // beim Umschalten eines Schalters (<input switch>) einen kurzen Taptic-Impuls aus – das
  // ergibt einen Tick, längere Muster werden aus mehreren Ticks gebaut.
  const canVibrate = typeof navigator.vibrate === 'function';
  // Einstellungen (Menü oben rechts), bleiben auf dem Handy gespeichert.
  const DEF = { mode: 'touch', sound: true, haptic: true, hapStr: 1, hapPush: true, swipe: 1, grip: 0.32, gPush: 1, gTwist: 1, gSmooth: 0.45, gInv: false, gPrev: true, guide: true };
  var cfg = Object.assign({}, DEF);   // var: draw() kann schon beim Verbinden laufen
  try { Object.assign(cfg, JSON.parse(localStorage.getItem('cathsim.ctl') || '{}')); } catch (e) {}
  // Einstellungen von vor dem Bass-Ton als Vorgabe: einmal einschalten, danach entscheidet der Nutzer.
  if (!(cfg.v >= 2)) { cfg.sound = true; cfg.v = 2; }
  const saveCfg = () => { try { localStorage.setItem('cathsim.ctl', JSON.stringify(cfg)); } catch (e) {} };
  // Klick-Ton als Ersatz, wo nichts vibriert (iPhone ohne Taptic-Impuls, Gestenmodus ohne Fingertipp).
  let actx = null;
  // Aufnahmeton der Anlage: Serie und 3D-Rotation als Dauerton (verschiedene Höhe). Läuft unabhängig vom Klick-Ton.
  const ACQ = { kind: '', timer: 0, osc: null, gain: null };
  function acqAudio() { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state !== 'running') actx.resume(); return actx; } catch (e) { return null; } }
  function acqSound(kind) {
    if (kind === ACQ.kind) return; ACQ.kind = kind;
    if (ACQ.timer) { clearInterval(ACQ.timer); ACQ.timer = 0; }
    if (ACQ.osc) { try { const a = actx, t = a.currentTime; ACQ.gain.gain.setValueAtTime(ACQ.gain.gain.value, t); ACQ.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.08); ACQ.osc.stop(t + 0.1); } catch (e) {} ACQ.osc = null; ACQ.gain = null; }
    if (kind === 'dsa' || kind === 'rot') { const a = acqAudio(); if (!a || a.state !== 'running') return; const t = a.currentTime, o = a.createOscillator(), g = a.createGain(); o.type = 'square'; o.frequency.value = kind === 'dsa' ? 1320 : 980; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06, t + 0.02); o.connect(g); g.connect(a.destination); o.start(t); ACQ.osc = o; ACQ.gain = g; }
  }
  document.addEventListener('pointerdown', () => { acqAudio(); }, { capture: true, passive: true });
  function unlockAudio() { if (!cfg.sound) return; try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state !== 'running') actx.resume(); } catch (e) {} }
  // Bass-Puls statt Klick: tiefer Sinus mit fallender Tonhöhe (wie ein Kick), dazu die Oktave,
  // damit ihn auch kleine Handylautsprecher wiedergeben. Vorschub-Ticks ganz leise, Widerstand
  // tiefer und länger, Alarme kräftig.
  function click(ms) {
    if (!cfg.sound || !actx || actx.state !== 'running') return;
    const t = actx.currentTime, d = Math.min(0.3, 0.05 + ms / 600), f0 = ms > 30 ? 62 : 78;
    const vol = (ms <= 6 ? 0.12 : Math.min(0.55, 0.2 + ms / 250)) * cfg.hapStr;
    const out = actx.createGain(); out.connect(actx.destination);
    out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(vol, t + 0.004); out.gain.exponentialRampToValueAtTime(0.0001, t + d);
    for (const [mul, g0] of [[1, 1], [2, 0.45]]) {
      const o = actx.createOscillator(), g = actx.createGain(); o.type = 'sine';
      o.frequency.setValueAtTime(f0 * mul * 1.6, t); o.frequency.exponentialRampToValueAtTime(f0 * mul, t + 0.03);
      g.gain.value = g0; o.connect(g); g.connect(out); o.start(t); o.stop(t + d + 0.02);
    }
  }
  // Ein dauerhafter, unsichtbarer, aber gerenderter Schalter im Dokument: Safari gibt den
  // Impuls nur für Schalter, die wirklich im Layout stehen.
  let tapSw = null;
  function tick() {
    if (canVibrate) return;
    try {
      if (!tapSw) { const l = document.createElement('label'); l.ariaHidden = 'true'; l.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0.01;overflow:hidden;pointer-events:none'; const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); l.appendChild(i); document.body.appendChild(l); tapSw = l; }
      tapSw.click();
    } catch (e) {}
  }
  function buzz(pattern, force) {
    if (!cfg.haptic && !force) return;
    const p0 = Array.isArray(pattern) ? pattern : [pattern];
    for (let k = 0, t = 0; k < p0.length; k += 2) { const ms = p0[k]; if (t === 0) click(ms); else setTimeout(() => click(ms), t); t += p0[k] + (p0[k + 1] || 0); }
    if (canVibrate) { const k = cfg.hapStr; navigator.vibrate(Array.isArray(pattern) ? pattern.map((v, i) => i % 2 ? v : Math.max(1, Math.round(v * k))) : Math.max(1, Math.round(pattern * k))); return; }
    const p = Array.isArray(pattern) ? pattern : [pattern]; let t = 0;
    // Der erste Impuls muss synchron im Fingerereignis kommen, sonst verwirft Safari ihn.
    for (let k = 0; k < p.length; k += 2) { const n = Math.max(1, Math.round(p[k] / 40)); for (let j = 0; j < n; j++) { const at = t + j * 45; if (at === 0) tick(); else setTimeout(tick, at); } t += p[k] + (p[k + 1] || 0); }
  }
  // Vorschub fühlt sich an wie Draht durch das Ventil: alle paar Millimeter ein ganz feiner Tick,
  // bei Widerstand dichter und kräftiger.
  let feelMM = 0, lastFeel = 0, hapSeen = null, pendingAlarm = null;
  // Was dieser Wisch vorgeschoben hat – fürs iPhone, das nur beim Loslassen eines Fingers klicken darf.
  let swipeMM = 0;
  function feelAdvance(mm) {
    swipeMM += Math.abs(mm);
    if (!status || !cfg.haptic) return;
    const f = status.force || 0; feelMM += Math.abs(mm);
    const every = (fine ? 0.6 : 1.8) * (1 - 0.6 * Math.min(f, 1));
    if (feelMM < every) return; feelMM = 0;
    const now = performance.now(); if (now - lastFeel < 35) return; lastFeel = now;
    if (pendingAlarm) { const p = pendingAlarm; pendingAlarm = null; buzz(p); return; }   // iOS: Muster im Fingerereignis nachholen
    if (f > 0.15) buzz(Math.round(8 + 32 * Math.min(f, 1))); else if (cfg.hapPush) buzz(4);
  }
  function feelStatus(s) {
    const h = s.hap || [0, 0];
    if (hapSeen && (h[1] > hapSeen[1] || h[0] > hapSeen[0])) {
      const p = h[1] > hapSeen[1] ? [90, 50, 90, 50, 220] : [45, 60, 45];   // Dissektion/Perforation: kräftig; Warnung: doppelt
      buzz(p); if (!canVibrate) pendingAlarm = p;
    }
    hapSeen = h.slice();
  }

  // ---------- Anzeige ----------
  let pointerDown = false;
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { pointerDown = false; }, true);
  document.addEventListener('pointercancel', () => { pointerDown = false; }, true);
  const lbl = (id, text) => { const el = $(id); const l = el && el.querySelector('.l'); if (l) l.textContent = text; else if (el) el.textContent = text; };
  function setHTML(id, html) { const el = $(id); if (pointerDown || el.dataset.sig === html) return; el.dataset.sig = html; el.innerHTML = html; }
  { const b = $('bUsPress'); if (b) { b.addEventListener('pointerdown', (e) => { e.preventDefault(); send({ t: 'act', a: 'usPress' }); buzz(8); }); const rel = () => send({ t: 'act', a: 'usRelease' }); b.addEventListener('pointerup', rel); b.addEventListener('pointercancel', rel); b.addEventListener('pointerleave', rel); } }
  // Blut aus der Nadel: hellrot und pulsierend aus der Arterie, dunkel und stetig aus der Vene.
  const BL = { kind: '', hr: 72, drops: [], raf: 0, t: 0 };
  // Blut über das ganze Handy: bei der Arterie spritzt es mit jedem Herzschlag aus dem Nadelansatz,
  // Tropfen klatschen aufs Glas und laufen herunter; die Vene sickert dunkel und stetig.
  const stain = document.createElement('canvas'); let stainCtx = null;
  function splat(x, y, r, col) {
    if (!stainCtx) return; const c = stainCtx;
    // Klecks: unregelmäßiger Rand, in Flugrichtung ausgezogen, mit Spritzern drumherum
    const dir = Math.random() * Math.PI * 2, n = 14; c.fillStyle = col; c.beginPath();
    for (let k = 0; k <= n; k++) { const a = k / n * Math.PI * 2, rr = r * (0.75 + 0.45 * Math.random()) * (1 + 0.5 * Math.max(0, Math.cos(a - dir))); const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr; if (k) c.lineTo(px, py); else c.moveTo(px, py); }
    c.closePath(); c.fill();
    const sat = 2 + Math.round(Math.random() * 5);
    for (let k = 0; k < sat; k++) { const a = dir + (Math.random() - 0.5) * 1.6, d = r * (1.2 + Math.random() * 2.2), rr = r * (0.12 + Math.random() * 0.35); c.beginPath(); c.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, rr, 0, Math.PI * 2); c.fill(); }
    c.fillStyle = 'rgba(0,0,0,.22)'; c.beginPath(); c.arc(x + r * 0.25, y + r * 0.25, r * 0.45, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(255,255,255,.16)'; c.beginPath(); c.arc(x - r * 0.3, y - r * 0.3, r * 0.25, 0, Math.PI * 2); c.fill();
    if (r > 3.5 && Math.random() < 0.6) BL.drips.push({ x: x + (Math.random() - 0.5) * r, y: y + r * 0.6, len: 0, max: r * (4 + Math.random() * 10), v: 6 + Math.random() * 18, w: Math.max(1.5, r * 0.45), col });
  }
  function bloodAnim(kind, hr, keep) {
    BL.hr = hr; const cv = $('blood'); if (!cv) return;
    if (!kind) {
      // Blutung vorbei: Tropfen laufen noch herunter und das Blut trocknet an (dunkelt nach); bleibt bis zum Fallende
      if (BL.kind && keep !== false) { if (BL.kind !== 'dry') { BL.kind = 'dry'; BL.dryT = performance.now(); } return; }
      BL.kind = ''; cv.style.display = 'none'; if (BL.raf) cancelAnimationFrame(BL.raf); BL.raf = 0; BL.drops = []; BL.drips = []; stainCtx = null; return; }
    if (BL.kind === kind && BL.raf) return; BL.kind = kind; cv.style.display = ''; if (BL.raf) cancelAnimationFrame(BL.raf); BL.drips = BL.drips || []; BL.lastBeat = -1;
    const step = (ts) => {
      if (!BL.kind) return; const dpr = Math.min(2, window.devicePixelRatio || 1); const W = window.innerWidth, H = window.innerHeight;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); stain.width = cv.width; stain.height = cv.height; stainCtx = stain.getContext('2d'); stainCtx.setTransform(dpr, 0, 0, dpr, 0, 0); }
      if (!stainCtx) { stain.width = cv.width; stain.height = cv.height; stainCtx = stain.getContext('2d'); stainCtx.setTransform(dpr, 0, 0, dpr, 0, 0); }
      const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
      const dt = BL.t ? Math.min(0.05, (ts - BL.t) / 1000) : 0.016; BL.t = ts;
      const dry = BL.kind === 'dry', art = BL.kind === 'art', col = art ? '#b3121b' : '#4a0a10';
      if (dry) { const age = (ts - BL.dryT) / 1000; if (age < 8 && stainCtx && Math.random() < 0.5) { stainCtx.fillStyle = 'rgba(40,6,8,.012)'; stainCtx.fillRect(0, 0, W, H); } if (age > 12 && !BL.drops.length && !BL.drips.some(d => d.len < d.max)) { c.drawImage(stain, 0, 0, W, H); BL.raf = 0; return; } }
      // Quelle: der Nadelansatz im rechten Teil des Felds
      const r = stage.getBoundingClientRect(); const x0 = r.left + r.width * 0.84, y0 = r.top + r.height * 0.3;
      const beat = Math.floor(ts / 1000 * BL.hr / 60), phase = (ts / 1000 * BL.hr / 60) % 1;
      if (dry) { /* keine neuen Tropfen */ } else if (art && beat !== BL.lastBeat) { BL.lastBeat = beat;
        // Systole: ein Schwall aus vielen Tropfen, nach links oben, mit Streuung
        const n = 12 + Math.round(Math.random() * 10), base = -2.3 + (Math.random() - 0.5) * 0.7;
        for (let k = 0; k < n; k++) { const a = base + (Math.random() - 0.5) * 0.6, v = 380 + Math.random() * 700; BL.drops.push({ x: x0, y: y0, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 0.8 + Math.pow(Math.random(), 2.2) * 7, a: 1, t: 0 }); }
        for (let k = 0; k < 10; k++) { const a = base + (Math.random() - 0.5) * 1.4, v = 200 + Math.random() * 500; BL.drops.push({ x: x0, y: y0, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 0.5 + Math.random() * 0.9, a: 1, t: 0 }); } }
      if (!art && !dry && Math.random() < 0.25) BL.drops.push({ x: x0 + (Math.random() - 0.5) * 6, y: y0, vx: (Math.random() - 0.5) * 20, vy: 10 + Math.random() * 30, r: 2 + Math.random() * 3, a: 1, t: 0 });
      // Tropfen fliegen, treffen das Glas oder fallen aus dem Bild
      for (const d of BL.drops) { d.vy += 1100 * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.t += dt;
        if (d.a > 0 && d.t > 0.15 && Math.random() < (art ? 0.018 : 0.2) * (0.5 + d.r) * dt * 20) { splat(d.x, d.y, d.r * (1.3 + Math.random() * 0.8), col); d.a = 0; }
        if (d.y > H + 10 || d.x < -20 || d.x > W + 20) d.a = 0; }
      BL.drops = BL.drops.filter(d => d.a > 0).slice(-900);
      // Rinnsale wachsen
      for (const dr of BL.drips) { if (dr.len < dr.max) { const g = dr.v * dt; stainCtx.strokeStyle = dr.col; stainCtx.lineWidth = dr.w; stainCtx.lineCap = 'round'; stainCtx.beginPath(); stainCtx.moveTo(dr.x, dr.y + dr.len); stainCtx.lineTo(dr.x, dr.y + dr.len + g); stainCtx.stroke(); dr.len += g; } }
      BL.drips = BL.drips.filter(dr => dr.len < dr.max).slice(-120);
      // Das Blut läuft langsam am Glas herunter und wird dünner – die Bedienung bleibt sichtbar.
      if (stainCtx && !dry) { BL.slide = (BL.slide || 0) + 14 * dt; if (BL.slide >= 1) { const sh = Math.floor(BL.slide); BL.slide -= sh; const k = stain.width / W;
          stainCtx.save(); stainCtx.setTransform(1, 0, 0, 1, 0, 0); stainCtx.globalCompositeOperation = 'copy'; stainCtx.drawImage(stain, 0, Math.round(sh * k)); stainCtx.restore(); }
        stainCtx.save(); stainCtx.setTransform(1, 0, 0, 1, 0, 0); stainCtx.globalCompositeOperation = 'destination-out'; stainCtx.fillStyle = `rgba(0,0,0,${(0.05 * dt).toFixed(4)})`; stainCtx.fillRect(0, 0, stain.width, stain.height); stainCtx.restore(); }
      c.globalAlpha = 0.8; c.drawImage(stain, 0, 0, W, H); c.globalAlpha = 1;
      // fliegende Tropfen als Streifen entlang ihrer Bahn
      c.fillStyle = art ? '#d6141f' : '#5a0c12';
      for (const d of BL.drops) { const sp = Math.hypot(d.vx, d.vy), st = Math.min(4, sp / 250); c.save(); c.translate(d.x, d.y); c.rotate(Math.atan2(d.vy, d.vx)); c.beginPath(); c.ellipse(0, 0, d.r * (1 + st), d.r, 0, 0, Math.PI * 2); c.fill(); c.restore(); }
      // Strahl aus dem Ansatz in der Systole
      if (art && !dry && phase < 0.22) { const sy = Math.sin(phase / 0.22 * Math.PI); c.strokeStyle = 'rgba(214,20,31,.9)'; c.lineWidth = 3 + 5 * sy; c.lineCap = 'round'; c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo(x0 - 90 * sy, y0 - 160 * sy, x0 - 220 * sy, y0 - 120 * sy); c.stroke(); }
      BL.raf = requestAnimationFrame(step);
    };
    BL.raf = requestAnimationFrame(step);
  }
  function render() {
    const s = status; if (!s) return;
    // Hinweis zum nächsten Schritt (kommt von der Station, in den Einstellungen abschaltbar)
    { const gd = !s.waiting && !s.ct && !s.us && cfg.guide && s.guide && isMe(s.allowed) ? s.guide : null, ge = $('guide');
      if (ge) { ge.classList.toggle('on', !!gd); if (gd && $('guideText').textContent !== gd.t) $('guideText').textContent = gd.t; }
      document.querySelectorAll('[data-gnext]').forEach(x => { if (!gd || x.id !== gd.b) x.removeAttribute('data-gnext'); }); if (gd && gd.b && $(gd.b)) $(gd.b).setAttribute('data-gnext', '1'); }
    if (s.waiting) {
      // Station steht noch im Startmenü: nur zeigen, dass man gesehen wird.
      $('title').textContent = 'Interventional Lab'; $('tip').textContent = 'Station ist im Startmenü – der Fall startet gleich';
      const others = (s.people || []).filter(n => n !== myId).map(nm); const esc = (t) => String(t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
      setHTML('who', (isMe(s.allowed) ? `${ic('phone')} Du wirst steuern` : (s.allowed ? `${ic('eye')} ${esc(nm(s.allowed))} steuert · du schaust zu` : 'verbunden')) + (others.length ? ` <span class="others">· auch verbunden: ${others.map(esc).join(', ')}</span>` : ''));
      return;
    }
    $('title').textContent = s.title || 'Interventional Lab';
    $('tip').textContent = s.tip || '';
    const others = (s.people || []).filter(n => n !== myId).map(nm);
    // Leistenpunktion: Wischen = Nadel, Drehen = Winkel; Kacheln für Schallkopf, Kompression, seitlich, Draht, Schleuse. Blut spritzt im Feld.
    const usMode = !!s.us; $('app').classList.toggle('us', usMode); $('usActs').style.display = usMode ? '' : 'none';
    if (usMode) {
      for (const id of ['genActs', 'devActs', 'shapes', 'sheath', 'unsheath', 'ctActs', 'ctView']) { const el = $(id); if (el) el.style.display = 'none'; }
      $('chips').style.display = '';
      const usDev = s.dev || 'needle', devs = [['needle', 'Nadel', s.needleOut ? 'draußen' : `${Math.round(s.depth || 0)} mm`], ['wire', 'Draht', `${Math.round(s.wireLen || 0)} mm`], ['sheath', 'Schleuse', `${Math.round(s.sheathLen || 0)} mm`]];
      setHTML('chips', devs.map(([k, n, v]) => `<button class="${k === usDev ? 'on' : ''}" data-usdev="${k}">${n}<small>${v}</small></button>`).join(''));
      const sl = document.querySelector('#stage .slabel'); if (sl) sl.textContent = 'LEISTE';
      const viewerUS = !!s.allowed && !isMe(s.allowed); $('app').classList.toggle('viewer', viewerUS);
      setHTML('who', viewerUS ? `${ic('eye')} ${String(nm(s.allowed)).replace(/[<>&]/g, '')} steuert · du schaust zu` : `${ic('phone')} Du punktierst – links Schallkopf, rechts Nadel`);
      $('alert').className = s.alert ? s.alert.k : ''; $('alert').textContent = s.alert ? s.alert.t : '';
      $('readout').textContent = `${Math.round(s.depth)} mm · ${Math.round(s.theta)}° · ${s.u >= 0 ? 'lat' : 'med'} ${Math.abs(Math.round(s.u))} mm · Kopf ${s.z >= 0 ? '+' : ''}${s.z.toFixed(1)} cm${Math.abs(s.tilt || 0) > 1 ? ` · ${Math.round(s.tilt)}°` : ''}`;
      const dv = s.dev || 'needle'; $('hint').textContent = s.phase === 'done' ? 'Schleuse liegt' : dv === 'wire' ? (s.blood === 'art' || s.wireLen > 0 ? 'nach links wischen: Draht durch die Nadel ins Gefäß' : 'Draht erst, wenn pulsierendes Blut kommt') : dv === 'sheath' ? (s.needleOut ? 'nach links wischen: Dilatator und Schleuse über den Draht' : 'Schleuse erst, wenn die Nadel draußen ist') : s.wire ? 'nach rechts wischen: Nadel über den Draht zurück' : s.blood === 'ven' ? 'Dunkles Blut: Vene – zurück, komprimieren, neu' : 'links: Finger hoch/runter = Schallkopf · rechts: nach links = Nadel vor · hoch = lateral, runter = medial';
      for (const id of ['bUsFlat', 'bUsSteep']) $(id).style.display = (s.dev || 'needle') === 'needle' && !s.wire ? '' : 'none';
      $('bUsPress').className = 'tile ' + (s.press ? 'lit' : '');
      acqSound('');
      bloodAnim(s.blood, s.hr || 72, true);
      if (!(gest && gest.on)) draw();
      return;
    }
    bloodAnim('', 72, false);
    if (s.ct) acqSound('');
    // CT-Intervention: die Nadel schiebt man wie den Katheter, dazu Dreischuss, Kippen, Biopsie.
    const ctMode = !!s.ct;
    if (!ctMode) $('ctView').style.display = 'none';
    for (const [id, show] of [['ctActs', ctMode], ['genActs', !ctMode], ['devActs', !ctMode], ['chips', !ctMode], ['shapes', false], ['sheath', !ctMode], ['unsheath', !ctMode]]) { const el = $(id); if (el && ctMode !== undefined) el.style.display = show ? '' : 'none'; }
    const sl = document.querySelector('#stage .slabel'); if (sl) sl.textContent = ctMode ? 'NADEL' : 'KATHETER';
    $('app').classList.toggle('ct', ctMode);
    if (ctMode) {
      const viewerCT = !!s.allowed && !isMe(s.allowed); $('app').classList.toggle('viewer', viewerCT);
      const escT = (t) => String(t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
      setHTML('who', viewerCT ? `${ic('eye')} ${escT(nm(s.allowed))} steuert · du schaust zu` : `${ic('phone')} Du steuerst die Nadel`);
      $('alert').className = s.alert ? s.alert.k : ''; $('alert').textContent = s.alert ? s.alert.t : '';
      // Blind: das Handy zeigt nur, was man am Patienten sieht – wie viel Nadel noch draußen ist und was seit dem Dreischuss bewegt wurde
      $('readout').textContent = !s.planned ? 'erst planen (an der Station)' : !s.stuck ? 'Nadel an der Haut' : `außen ${Math.round(s.outside || 0)} mm · seit Dreischuss ${Math.round(s.sinceShot || 0)} mm`;
      $('hint').textContent = !s.planned ? 'Einstich und Ziel werden an der Station gesetzt' : !s.stuck ? 'Einstechen – der erste Dreischuss folgt sofort' : ctView === 'top' ? 'Ansatz mit dem Finger bewegen – die Spitze geht entgegengesetzt' : 'nach links wischen = Nadel vor · dann Dreischuss';
      $('ctView').style.display = s.stuck ? '' : 'none'; document.querySelectorAll('#ctView button').forEach(b => b.classList.toggle('lit', b.dataset.ctview === ctView));
      $('bCtStick').style.display = s.planned && !s.stuck ? '' : 'none'; $('bCtShot').style.display = s.stuck ? '' : 'none';
      for (const id of ['bCtBiopsy', 'bCtBack']) $(id).style.display = s.stuck ? '' : 'none';
      for (const id of ['bCtDown', 'bCtUp']) $(id).style.display = 'none';   // gerichtet wird in der Aufsicht
      if (!(gest && gest.on)) draw();
      $('bCtBiopsy').className = 'tile wide ' + (s.alert && s.alert.k === 'success' ? 'orange' : '');
      return;
    }
    acqSound(s.acq || '');
    const viewer = !!s.allowed && !isMe(s.allowed); $('app').classList.toggle('viewer', viewer);
    const esc = (t) => String(t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const also = others.length ? ` <span class="others">· auch verbunden: ${others.map(esc).join(', ')}</span>` : '';
    setHTML('who', viewer ? `${ic('eye')} ${esc(nm(s.allowed))} steuert · du schaust zu` : (isMe(s.allowed) ? `${ic('phone')} Du steuerst` + also : (s.lead ? (isMe(s.lead) ? `${ic('phone')} Du steuerst` : `${ic('phone')} ${esc(nm(s.lead))} steuert`) : 'noch niemand hat gesteuert') + also));
    $('alert').className = s.alert ? s.alert.k : '';
    setHTML('alert', s.alert ? (ic(s.alert.k === 'danger' ? 'stop' : (s.alert.k === 'success' ? 'check' : 'warn')) + ' ' + String(s.alert.t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))) : (s.completed ? ic('check') + ' Ziel erreicht' : ''));
    const active = s.active;
    setHTML('chips', s.devices.map((d, i) => `<button class="${i === active ? 'on' : (partner === i ? 'coupled' : '')}${d.inserted ? ' in' : ''}" data-dev="${i}">${d.name}<small>${d.inserted ? Math.round(d.ins) + ' mm' : (CathSimLink.solo ? '' : d.shapeable ? 'halten = Form' : '—')}</small></button>`).join(''));
    if (CathSimLink.solo && chipAct !== active) { chipAct = active; const b = $('chips').querySelector('button.on'); if (b) $('chips').scrollLeft = Math.max(0, b.offsetLeft - $('chips').offsetLeft - 12); }
    const a = s.devices[active];
    // Spitzenform: kein fester Platz mehr – langes Tippen auf das Instrument öffnet die Auswahl.
    { const sd = shapeFor != null ? s.devices[shapeFor] : null; if (!sd || !sd.shapeable) shapeFor = null;
      $('shapes').style.display = shapeFor != null ? 'flex' : 'none';
      if (shapeFor != null) setHTML('shapes', `<span class="st">Spitze formen · ${sd.name}${sd.inserted ? ' · erst herausziehen' : ''}</span>` + s.shapes.map(sh => `<button class="${(sh.d < 0 ? sd.stock : (!sd.stock && Math.abs(sd.tip - sh.d) < 1)) ? 'lit' : ''}" data-shape="${sh.d}">${sh.l}</button>`).join('')); }
    $('bFluoro').className = 'tile ' + (s.fluoroOn ? 'on' : ''); $('bRoad').className = 'tile ' + ((s.roadmapArmed || s.roadmapActive) ? 'on' : '');
    lbl('bCouple', partner !== null ? 'gekoppelt' : (coupling ? 'Partner wählen' : 'koppeln')); $('bCouple').className = 'tile ' + (partner !== null ? 'orange' : (coupling ? 'lit' : ''));
    // Befehle gehören zum aktiven Instrument: Ablösen nur bei Coil/WEB, Aspiration nur am Aspirationskatheter.
    const canDetach = !!(a && a.inserted && (a.kind === 'coil' || a.kind === 'web'));
    const canAsp = !!(a && a.inserted && a.kind === 'aspirationCatheter');
    $('bDetach').style.display = canDetach ? '' : 'none'; $('bAsp').style.display = canAsp ? '' : 'none';
    const canBalloon = !!(a && a.inserted && a.kind === 'balloon');
    $('bInflate').style.display = canBalloon ? '' : 'none'; $('bDeflate').style.display = canBalloon ? '' : 'none';
    if (canBalloon) { lbl('bInflate', a.burst ? 'Ballon geplatzt' : `Füllen · ${(a.atm || 0).toFixed(a.np >= 4 ? 0 : 1)} atm${a.np ? ` · NP ${a.np} / RBP ${a.rbp}` : ''}`); $('bInflate').className = 'tile wide ' + (a.burst ? 'orange' : a.inflation > 0.05 ? 'lit' : ''); }
    const isChemo = !!(a && a.kind === 'chemoEmbolic'), canGlue = !!(a && (a.kind === 'liquidEmbolic' || isChemo)), g = s.glue, c = s.chemo;
    // Flüssigembolisat und TACE-Gemisch: statt Taste eine Spritze, deren Kolben man mit dem Daumen vorschiebt.
    $('bGlue').style.display = 'none';
    syrUpdate(canGlue ? { chemo: isChemo, name: a.name, info: isChemo && c ? `${c.ml.toFixed(1)} ml${c.site ? ` · ${c.frac >= 0.999 ? 'Stase' : 'Fluss ' + Math.round((1 - c.frac) * 100) + ' %'}` : ''}${c.reflux > 0.25 ? ' · Reflux' : ''}`
      : g ? (g.stuck ? 'Katheter klebt fest' : `${g.ml.toFixed(2)} ml${g.active ? ` · Reflux ${g.reflux.toFixed(0)} mm` : ''}`) : '', warn: isChemo ? !!(c && (c.frac >= 0.999 || c.reflux > 0.25)) : !!(g && (g.stuck || g.reflux > 3)), stuck: !!(g && g.stuck && !isChemo) } : null);
    $('devActs').className = 'tiles' + (canDetach || canAsp || canBalloon ? ' on' : '');
    tthUpdate(a && a.inserted && a.adj && a.deployed >= 0.99 ? a : null);
    if (canDetach) { lbl('bDetach', `${a.name} ablösen`); $('bDetach').className = 'tile wide ' + (s.coilReady ? 'orange' : ''); }
    if (canAsp) lbl('bAsp', `${a.name}: aspirieren`);
    $('readout').textContent = a ? `${Math.round(a.ins)} mm · ${Math.round(a.rot * 180 / Math.PI)}°` : '';
    const stent = a && a.inserted && a.kind === 'stent' && a.od >= 1 && a.implant > 0 && a.deployed < 0.999;   // Karotisstent: Schleuse
    $('sheath').className = stent ? 'on' : '';
    if (stent) { $('sheathFill').style.width = (a.deployed * 100) + '%'; $('sheathText').textContent = a.deployed < 0.02 ? 'Applikator zurückziehen' : `entfaltet ${Math.round(a.deployed * 100)} %`; }
    const fd = a && a.inserted && (a.kind === 'flowDiverter' || a.kind === 'stentRetriever' || (a.kind === 'stent' && a.od < 1)) && a.deployed < 0.999;
    $('unsheath').className = fd ? 'on' : ''; if (fd) $('unsheath').textContent = a.deployed < 0.02 ? `Freisetzen: Mikrokatheter zurückziehen, ${a.name} halten` : `${a.name} zu ${Math.round(a.deployed * 100)} % frei – ${a.ponr && a.deployed < a.ponr ? 'Mikrokatheter weiter zurück; Einfangen: Mikrokatheter vor oder Transportdraht zurück' : 'Point of no Return passiert – nur noch freisetzen'}`;
    if (s.carm) { $('stLao').textContent = `${s.carm.lao >= 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(s.carm.lao))}°`; $('stCra').textContent = `${s.carm.cranial >= 0 ? 'CRAN' : 'CAUD'} ${Math.abs(Math.round(s.carm.cranial))}°`; $('stFov').textContent = `${Math.round(s.carm.fov / 7)} cm`; }
    const v = s.vitals; $('vit').className = (v.shock > 0.55 || (v.arr || 0) >= 0.7) ? 'red' : ((v.shock > 0.25 || (v.arr || 0) > 0.25) ? 'warn' : '');
    $('vKm').textContent = Math.round(s.km || 0); $('vKm').style.color = (s.km || 0) >= 300 ? '#ff453a' : ((s.km || 0) >= 200 ? '#ff9f0a' : '');
    $('vHr').textContent = Math.round(v.hr); $('vRr').textContent = `${Math.round(v.sys)}/${Math.round(v.dia)}`; $('vSp').textContent = Math.round(v.spo2);
    if (!tableMode) $('hint').textContent = gest.on && gest.msg ? gest.msg : partner !== null ? 'beide schieben · nur das aktive torquen' : CathSimLink.solo && swiped ? '' : 'nach links = vor · senkrecht torquen · zwei Finger = Tisch';
    draw();
  }

  // Bühne: gespiegelt — Schleuse rechts, Spitzen nach links (man steht rechts am Patienten).
  // Oben die ganze Länge von der Schleuse bis zur Spitze, darunter der Ausschnitt, der immer
  // die führende Spitze und das aktive Instrument zeigt.
  const deck = $('deck');
  // Leistenpunktion am Handy: links der Schallkopf auf dem Bein (Leistenband, Hüftkopf, Bifurkation), rechts die Nadel
  function drawUS(ctx, W, H, s) {
    const mid = W / 2;
    ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(mid, 44); ctx.lineTo(mid, H - 48); ctx.stroke();
    ctx.font = '600 10px -apple-system, "SF Pro Text", sans-serif'; ctx.fillStyle = 'rgba(235,235,245,.5)'; ctx.textAlign = 'center';
    ctx.fillText('SCHALLKOPF', mid / 2, 52); ctx.fillText('NADEL', mid + mid / 2, 52);
    // Bein von oben: Leistenband oben, Bifurkation unten; Schallkopf als Querbalken an seiner Höhe
    const x0 = mid / 2, top = 80, bot = H - 104, zy = (z) => top + (z + 1.5) / 6.5 * (bot - top);
    ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(x0 - 50, zy(0)); ctx.lineTo(x0 + 50, zy(0)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.font = '9px -apple-system, sans-serif'; ctx.fillText('Leistenband', x0, zy(0) - 5);
    ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.beginPath(); ctx.roundRect(x0 - 26, zy(0.4), 52, zy(3.2) - zy(0.4), 10); ctx.fill(); ctx.fillStyle = 'rgba(235,235,245,.35)'; ctx.fillText('Hüftkopf', x0, zy(1.8) + 3);
    // Gefäße zeigt das Sonobild – hier nur die Höhe der Bifurkation
    ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(x0 - 50, zy(3.6)); ctx.lineTo(x0 + 50, zy(3.6)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.fillText('Bifurkation', x0, zy(3.6) + 12);
    const z = typeof s.z === 'number' ? s.z : 1.2, py = zy(Math.max(-1.5, Math.min(5, z)));
    ctx.save(); ctx.translate(x0, py); ctx.rotate((s.tilt || 0) * Math.PI / 180 * 0.3);
    ctx.fillStyle = s.press ? '#0a84ff' : '#fff'; ctx.beginPath(); ctx.roundRect(-34, -7, 68, 14, 4); ctx.fill(); ctx.restore();
    ctx.fillStyle = 'rgba(235,235,245,.6)'; ctx.font = '500 11px ui-monospace, Menlo, monospace'; ctx.fillText(`${z >= 0 ? z.toFixed(1) + ' cm unter' : (-z).toFixed(1) + ' cm über'} dem Band`, x0, bot + 16);
    // Schritte unten über die ganze Breite
    const ph = s.phase || 'punct', steps = [['punct', 'Punktion'], ['wire', 'Draht'], ['out', 'Nadel raus'], ['sheath', 'Schleuse']], cur = Math.max(0, steps.findIndex(x => x[0] === ph));
    ctx.font = '600 10px -apple-system, "SF Pro Text", sans-serif';
    for (let i = 0; i < steps.length; i++) { const sx = W / 2 + (i - 1.5) * (W / 4.4); const on = i === cur, done = i < cur || ph === 'done'; ctx.fillStyle = on ? '#0a84ff' : done ? 'rgba(48,209,88,.9)' : 'rgba(118,118,128,.35)'; ctx.beginPath(); ctx.arc(sx - 30, H - 46, 5, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = on ? '#fff' : 'rgba(235,235,245,.55)'; ctx.textAlign = 'left'; ctx.fillText(`${i + 1} ${steps[i][1]}`, sx - 21, H - 42); }
    // Rechts: die drei Instrumente als Balken, wie weit sie drin sind – das gewählte blau
    const nx = mid + mid / 2, dv = s.dev || 'needle';
    const rows = [['needle', 'Nadel', s.needleOut ? 0 : Math.min(1, (s.depth || 0) / 70), s.needleOut ? 'draußen' : `${Math.round(s.depth || 0)} mm`], ['wire', 'Draht', Math.min(1, (s.wireLen || 0) / 150), `${Math.round(s.wireLen || 0)} mm`], ['sheath', 'Schleuse', Math.min(1, (s.sheathLen || 0) / 100), `${Math.round(s.sheathLen || 0)} mm`]];
    const bw = mid - 56, bx = mid + 28, rowY0 = 100, rowH = 52;
    ctx.font = '600 11px -apple-system, "SF Pro Text", sans-serif';
    rows.forEach(([k, n, f, v], i) => { const y = rowY0 + i * rowH, on = k === dv;
      ctx.fillStyle = on ? '#fff' : 'rgba(235,235,245,.5)'; ctx.textAlign = 'left'; ctx.fillText(n, bx, y); ctx.textAlign = 'right'; ctx.font = '500 11px ui-monospace, Menlo, monospace'; ctx.fillText(v, bx + bw, y); ctx.font = '600 11px -apple-system, "SF Pro Text", sans-serif';
      ctx.fillStyle = 'rgba(118,118,128,.24)'; ctx.beginPath(); ctx.roundRect(bx, y + 8, bw, 10, 5); ctx.fill();
      if (f > 0) { ctx.fillStyle = on ? '#0a84ff' : (k === 'needle' && s.blood === 'art' ? '#ff453a' : 'rgba(235,235,245,.55)'); ctx.beginPath(); ctx.roundRect(bx + bw * (1 - f), y + 8, bw * f, 10, 5); ctx.fill(); } });
    ctx.fillStyle = 'rgba(235,235,245,.35)'; ctx.font = '9px -apple-system, sans-serif'; ctx.textAlign = 'right'; ctx.fillText('Ansatz', bx + bw, rowY0 + 3 * rowH - 10); ctx.textAlign = 'left'; ctx.fillText('Spitze', bx, rowY0 + 3 * rowH - 10);
    // seitliche Lage der Nadel: Skala medial … lateral (Wisch hoch = lateral)
    if (dv === 'needle' && !s.wire) { const sy = rowY0 + 3 * rowH + 40, u = Math.max(-1.5, Math.min(1.5, (s.u || 0) / 10)); ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(nx - 60, sy); ctx.lineTo(nx + 60, sy); ctx.stroke(); ctx.fillStyle = '#0a84ff'; ctx.beginPath(); ctx.arc(nx + u / 1.5 * 60, sy, 5, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.font = '9px -apple-system, sans-serif'; ctx.textAlign = 'left'; ctx.fillText('medial', nx - 60, sy + 14); ctx.textAlign = 'right'; ctx.fillText('lateral', nx + 60, sy + 14); ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(235,235,245,.6)'; ctx.font = '500 11px ui-monospace, Menlo, monospace'; ctx.fillText(`Winkel ${Math.round(s.theta || 45)}°`, nx, sy + 34); }
  }
  // Aufsicht: man schaut entlang der Nadel auf den Einstich. Kreuz = Einstich, blaue Scheibe = Ansatz;
  // je weiter der Ansatz aus der Mitte, desto schräger die Nadel. Die Spitze zeigt entgegengesetzt (gestrichelt).
  function drawCTTop(ctx, W, H, s) {
    const cx = W / 2, cy = H / 2 - 6, Rm = Math.min(W, H) * 0.36, k = Rm / 15;   // 15° am Rand
    ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.lineWidth = 1;
    for (const d of [5, 10, 15]) { ctx.beginPath(); ctx.arc(cx, cy, d * k, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(cx - Rm - 8, cy); ctx.lineTo(cx + Rm + 8, cy); ctx.moveTo(cx, cy - Rm - 8); ctx.lineTo(cx, cy + Rm + 8); ctx.stroke();
    ctx.font = '600 10px -apple-system, "SF Pro Text", sans-serif'; ctx.fillStyle = 'rgba(235,235,245,.5)'; ctx.textAlign = 'center';
    ctx.fillText('KRANIAL', cx, cy - Rm - 14); ctx.fillText('KAUDAL', cx, cy + Rm + 22);
    ctx.save(); ctx.translate(cx - Rm - 16, cy); ctx.rotate(-Math.PI / 2); ctx.fillText('IN DER SCHICHT', 0, 0); ctx.restore();
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(235,235,245,.35)'; ctx.textAlign = 'left'; ctx.fillText('5°', cx + 5 * k + 3, cy - 3); ctx.fillText('10°', cx + 10 * k + 3, cy - 3); ctx.fillText('15°', cx + 15 * k + 3, cy - 3);
    const phi = s.phi || 0, psi = s.psi || 0, cl = (v) => Math.max(-17, Math.min(17, v));
    const hx = cx - cl(psi) * k, hy = cy + cl(phi) * k;      // Ansatz: entgegengesetzt zur Spitze (phi > 0 = Spitze kranial)
    const tx = cx + cl(psi) * k * 0.7, ty = cy - cl(phi) * k * 0.7;
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(255,159,10,.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#ff9f0a'; ctx.beginPath(); ctx.arc(tx, ty, 3, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#e5e5ea'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0a84ff'; ctx.beginPath(); ctx.arc(hx, hy, 13, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill();
    const f = (v) => (v > 0 ? '+' : '') + v.toFixed(0) + '°';
    ctx.font = '500 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(235,235,245,.6)'; ctx.textAlign = 'center';
    ctx.fillText(`Spitze ${Math.abs(phi) < 0.5 ? 'in der Ebene' : (phi > 0 ? 'kranial ' : 'kaudal ') + Math.abs(phi).toFixed(0) + '°'} · in der Schicht ${f(psi)}`, W / 2, H - 46);
  }
  function drawCT(ctx, W, H, s) {
    if (!s.planned) return;
    if (s.stuck && ctView === 'top') { drawCTTop(ctx, W, H, s); return; }
    const skinY = H * 0.68, pad = 24; ctx.fillStyle = 'rgba(118,118,128,.16)'; ctx.fillRect(pad, skinY, W - 2 * pad, H - skinY - 40);
    ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(pad, skinY); ctx.quadraticCurveTo(W / 2, skinY - 6, W - pad, skinY); ctx.stroke();
    const out = s.stuck ? (s.outside || 0) : 100, scale = Math.min(2.2, (skinY - 70) / 100), ang = -65 * Math.PI / 180, ex = W * 0.42, ux = Math.cos(ang), uy = Math.sin(ang);
    const hx = ex + ux * out * scale, hy = skinY + uy * out * scale;
    if (s.stuck) { ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(ex, skinY); ctx.lineTo(ex - ux * 18, skinY - uy * 18); ctx.stroke(); ctx.setLineDash([]); }
    ctx.strokeStyle = '#e5e5ea'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(ex, skinY); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.save(); ctx.translate(hx, hy); ctx.rotate(ang); ctx.fillStyle = '#0a84ff'; ctx.beginPath(); ctx.roundRect(0, -7, 20, 14, 4); ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(20, -5, 7, 10); ctx.restore();
    ctx.font = '500 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(235,235,245,.6)'; ctx.textAlign = 'center';
    ctx.fillText(s.stuck ? `außerhalb noch ${Math.round(out)} mm` : 'Nadel an der Haut', W / 2, H - 46);
    // Kippung aus der Schicht: Skala kaudal … kranial (Wisch hoch = kranial)
    if (s.stuck) { const kx = W - 44, k0 = 70, k1 = skinY - 30, phi = Math.max(-12, Math.min(12, s.phi || 0)); ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(kx, k0); ctx.lineTo(kx, k1); ctx.stroke(); ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.beginPath(); ctx.moveTo(kx - 6, (k0 + k1) / 2); ctx.lineTo(kx + 6, (k0 + k1) / 2); ctx.stroke(); const ky = (k0 + k1) / 2 - phi / 12 * (k1 - k0) / 2; ctx.fillStyle = Math.abs(phi) < 1.5 ? '#30d158' : '#ff9f0a'; ctx.beginPath(); ctx.arc(kx, ky, 5, 0, Math.PI * 2); ctx.fill(); ctx.font = '9px -apple-system, sans-serif'; ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.textAlign = 'center'; ctx.fillText('kranial', kx, k0 - 8); ctx.fillText('kaudal', kx, k1 + 14); ctx.font = '500 10px ui-monospace, Menlo, monospace'; ctx.fillText(`${phi > 0 ? '+' : ''}${phi.toFixed(0)}°`, kx, ky - 10); }
  }
  function draw() {
    const s = status; const dpr = window.devicePixelRatio || 1; const W = deck.clientWidth, H = deck.clientHeight; if (!W) return;
    if (deck.width !== Math.round(W * dpr) || deck.height !== Math.round(H * dpr)) { deck.width = Math.round(W * dpr); deck.height = Math.round(H * dpr); }
    const ctx = deck.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const G = gest && gest.on ? handLayer(ctx, W, H) : null;
    if (!s) return;
    // Beim Katheter keine Kopfzeile und keine Gesamtübersicht – das ganze Feld ist Wischfläche.
    $('stage').classList.toggle('cath', !s.us && !s.ct);
    if (s.us) { drawUS(ctx, W, H, s); return; }
    if (s.ct) { drawCT(ctx, W, H, s); return; }
    const devs = s.devices.map((d, i) => ({ ...d, i })).filter(d => d.inserted && !['coil', 'web', 'liquidEmbolic', 'chemoEmbolic'].includes(d.kind)).sort((a, b) => a.rank - b.rank);
    if (!devs.length) return;
    const lead = Math.max(...devs.map(d => d.ins));
    const a = devs.find(d => d.i === s.active); const act = a ? a.ins : lead;
    const colOf = (d) => d.i === s.active ? '10,132,255' : (d.wire ? '142,142,147' : '209,209,214');

    // Ausschnitt: führende Spitze vorn, aktives Instrument und etwas Weg dahinter
    const win = Math.max(150, (lead - act) * 1.25 + 70);
    const end = lead + win * 0.12, start = Math.max(end - win, 0);
    const axis = H / 2 - 4;
    const px = (mm) => W - (Math.min(Math.max((mm - start) / win, 0), 1) * (W - 26) + 8);
    // Maßstab: Striche alle 1 cm (ab 25 cm Fenster alle 5 cm)
    const tick = win > 250 ? 50 : 10; ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
    for (let m = Math.ceil(start / tick) * tick; m <= end; m += tick) { const x = px(m); ctx.beginPath(); ctx.moveTo(x, axis - 34); ctx.lineTo(x, axis + 34); ctx.stroke(); }
    ctx.fillStyle = 'rgba(255,255,255,.14)'; ctx.beginPath(); ctx.roundRect(W - 20, axis - 30, 26, 60, 8); ctx.fill();
    for (const d of devs) {
      const hh = Math.max(3, Math.min(26, d.od * 7.5)), tipX = px(d.ins), isA = d.i === s.active, col = colOf(d);
      ctx.fillStyle = `rgba(${col},${isA ? 1 : 0.7})`; ctx.beginPath(); ctx.roundRect(tipX, axis - hh, W + 14 - tipX, hh * 2, hh); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.4)'; ctx.lineWidth = 0.9; ctx.stroke();
      ctx.save(); ctx.clip();
      if (d.wire) { const sp = 7; let x = ((d.rot / (2 * Math.PI)) * sp) % sp + tipX - sp; ctx.strokeStyle = 'rgba(0,0,0,.22)'; ctx.lineWidth = 1.2; while (x < W + 14) { ctx.beginPath(); ctx.moveTo(x, axis - hh); ctx.lineTo(x + hh * 1.4, axis + hh); ctx.stroke(); x += sp; } }
      else { ctx.strokeStyle = 'rgba(0,0,0,.2)'; for (let k = 0; k < 16; k++) { const phi = d.rot + k * 2 * Math.PI / 16; if (Math.cos(phi) <= 0.04) continue; const y = axis + hh * Math.sin(phi); ctx.beginPath(); ctx.moveTo(tipX, y); ctx.lineTo(W + 14, y); ctx.stroke(); } }
      ctx.restore();
      if (d.implant > 0 && d.deployed > 0.01) { const len = d.implant * d.deployed / (win / (W - 26)); ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = 'rgba(255,159,10,.85)'; ctx.lineWidth = 1.6; ctx.strokeRect(tipX, axis - hh * 1.9, len, hh * 3.8); ctx.restore(); }
      if (isA) { ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.roundRect(tipX, axis - hh, W + 14 - tipX, hh * 2, hh); ctx.stroke(); }
    }
    if (G) {
      if (G.inner && a) drawClamp(ctx, G.inner, a, px(a.ins), axis, W, '#0a84ff');
      if (G.outer && gest.two) { const o = devs.find(d => d.i === gest.two.outer); if (o) drawClamp(ctx, G.outer, o, px(o.ins) + (o === a ? (o.implant || 0) * (W - 26) / win : 0), axis, W, '#ff9f0a'); }
    }
    drawValues(ctx, W, H, s, G);
    // Beschriftung direkt auf dem Katheter, kurz hinter der Spitze: Name und Abstand zur führenden Spitze
    ctx.font = '600 10px -apple-system, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    let right = -Infinity;
    devs.slice().sort((p, q) => q.ins - p.ins).forEach((d) => {
      const hh = Math.max(3, Math.min(26, d.od * 7.5)), x0 = px(d.ins);
      const gap = lead - d.ins, name = (d.name || '').split(' ')[0];
      const text = gap > 0.5 ? `${name}  −${Math.round(gap)} mm` : name;
      const tw = ctx.measureText(text).width;
      // Etikett auf dem eigenen Schaft, hinter der Spitze; liegt dort schon eins, rückt es weiter zur Schleuse.
      const x = Math.min(Math.max(x0 + Math.min(hh, 8) + 4, right + 12, 6), W - 26 - tw); right = x + tw;
      const pill = hh < 8;
      if (pill) { ctx.fillStyle = 'rgba(28,28,30,.88)'; ctx.beginPath(); ctx.roundRect(x - 5, axis - 8, tw + 10, 16, 8); ctx.fill(); ctx.strokeStyle = `rgba(${colOf(d)},.9)`; ctx.lineWidth = 1; ctx.stroke(); }
      ctx.fillStyle = pill ? (d.i === s.active ? '#0a84ff' : 'rgba(235,235,245,.85)') : (d.i === s.active ? '#fff' : 'rgba(0,0,0,.75)');
      ctx.fillText(text, x, axis + 0.5);
    });
    ctx.textBaseline = 'alphabetic';
  }
  window.addEventListener('resize', draw);

  var deckGeom = null, pendingSel = null;

  // Gestenmodus: Kamerabild ganz blass hinter den Kathetern, darüber das Handskelett und
  // ein paar Messwerte an der Hand. Liefert die Lage des Griffs in Bühnenkoordinaten.
  const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
  // Farben der Werte: vor grün, zurück orange; Torque im Uhrzeigersinn blau, gegen ihn hellblau.
  const colMM = (v) => v >= 0 ? '#30d158' : '#ff9f0a', colTQ = (v) => v >= 0 ? '#0a84ff' : '#64d2ff';
  function handLayer(ctx, W, H) {
    const v = $('gcam'); const vw = v.videoWidth || 640, vh = v.videoHeight || 480;
    const k = Math.max(W / vw, H / vh), dw = vw * k, dh = vh * k, ox = (W - dw) / 2, oy = (H - dh) / 2;
    const at = (q) => [ox + q[0] * dw, oy + q[1] * dh]; gest.toStage = at;
    if (cfg.gPrev && v.readyState >= 2) {
      ctx.save(); ctx.beginPath(); ctx.roundRect(0, 0, W, H, 20); ctx.clip();
      ctx.globalAlpha = 0.17; if ('filter' in ctx) ctx.filter = 'grayscale(1) contrast(1.15)';
      ctx.translate(ox + dw, oy); ctx.scale(-1, 1); ctx.drawImage(v, 0, 0, dw, dh); ctx.restore();
    }
    const out = {};
    for (const role of ['outer', 'inner']) {
      const st = gest.H[role], h = st.pts; if (!h) continue;
      const grip = st.grip, col = grip ? (role === 'outer' ? '255,159,10' : '10,132,255') : '235,235,245';
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(${col},${grip ? 0.55 : 0.32})`; ctx.lineWidth = 1.5; ctx.beginPath();
      for (const [i, j] of BONES) { const p = at(h[i]), q = at(h[j]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); } ctx.stroke();
      ctx.fillStyle = `rgba(${col},${grip ? 0.8 : 0.5})`;
      for (let i = 0; i < 21; i++) { const p = at(h[i]); ctx.beginPath(); ctx.arc(p[0], p[1], i % 4 === 0 && i ? 2.6 : 1.8, 0, 2 * Math.PI); ctx.fill(); }
      // Griff: Ring zwischen Daumen und Zeigefinger, füllt sich bis zur Greifschwelle
      const t = at(h[4]), f = at(h[8]), g = [(t[0] + f[0]) / 2, (t[1] + f[1]) / 2];
      ctx.strokeStyle = `rgba(${col},.7)`; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(t[0], t[1]); ctx.lineTo(f[0], f[1]); ctx.stroke(); ctx.setLineDash([]);
      const fill = Math.max(0, Math.min(1, (cfg.grip * 2.2 - st.pinch) / (cfg.grip * 1.2)));
      ctx.strokeStyle = 'rgba(118,118,128,.5)'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(g[0], g[1], 11, 0, 2 * Math.PI); ctx.stroke();
      ctx.strokeStyle = grip ? `rgb(${col})` : 'rgba(235,235,245,.85)'; ctx.beginPath(); ctx.arc(g[0], g[1], 11, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * (grip ? 1 : fill)); ctx.stroke();
      if (grip) {
        ctx.fillStyle = `rgb(${col})`; ctx.beginPath(); ctx.arc(g[0], g[1], 4, 0, 2 * Math.PI); ctx.fill();
        // Torque: zwei gebogene Pfeile um den Griff, sie drehen sich mit dem übertragenen Winkel
        if (Math.abs(st.w) > 0.12) {
          const dir = st.w > 0 ? 1 : -1, r = 18, rot = st.sRad, c = colTQ(st.w);
          ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = 2;
          for (const base of [0, Math.PI]) {
            const a0 = base + rot, a1 = a0 + dir * 1.1;
            ctx.beginPath(); ctx.arc(g[0], g[1], r, a0, a1, dir < 0); ctx.stroke();
            const hx = g[0] + r * Math.cos(a1), hy = g[1] + r * Math.sin(a1), tx = -Math.sin(a1) * dir, ty = Math.cos(a1) * dir, nx = Math.cos(a1), ny = Math.sin(a1);
            ctx.beginPath(); ctx.moveTo(hx + tx * 5, hy + ty * 5); ctx.lineTo(hx - tx * 1 + nx * 3.5, hy - ty * 1 + ny * 3.5); ctx.lineTo(hx - tx * 1 - nx * 3.5, hy - ty * 1 - ny * 3.5); ctx.closePath(); ctx.fill();
          }
        }
      }
      ctx.restore();
      out[role] = { x: g[0], y: g[1], grip, st };
    }
    return out;
  }
  // Werte dezent unten im Feld, farbkodiert: aktives Instrument immer, im Zwei-Hand-Schritt
  // auch das äußere. Grün vor, orange zurück, blau/hellblau Torque; nach einer Pause verblassen sie.
  function drawValues(ctx, W, H, s, G) {
    const el = $('vals'); const a = s.devices[s.active];
    if (!a || !a.inserted) { if (el.dataset.sig !== '') { el.dataset.sig = ''; el.innerHTML = ''; } return; }
    const two = (gest && gest.on && twoHand()) || (isCarotidStent(a) ? { kind: 'sheath', outer: s.active } : null);
    const rows = [];
    if (two && two.kind === 'sheath') rows.push({ side: 'L', name: 'Applikator', m: MOT[s.active], sheath: true, col: '#ff9f0a', st: G && G.outer && G.outer.st });
    else if (two) rows.push({ side: 'L', name: s.devices[two.outer].name, m: MOT[two.outer], col: '#ff9f0a', st: G && G.outer && G.outer.st });
    rows.push({ side: two ? 'R' : '', name: a.name, m: MOT[s.active], col: '#0a84ff', st: G && G.inner && G.inner.st });
    const now = performance.now(), esc = (t) => String(t).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const html = rows.map(r => {
      const m = r.m, live = m && now - m.t < 1500, dim = m && !live && now - m.t > 4000;
      const pill = (txt, c, on) => `<span class="vp${on ? '' : ' off'}"${on ? ` style="color:${c}"` : ''}>${txt}</span>`;
      let p = '';
      if (r.sheath) { const v = m ? m.sh : 0; p = pill('◀ ' + v.toFixed(1) + ' mm', '#ff9f0a', v > 0.05); }
      else {
        const mm = m ? m.mm : 0, deg = m ? m.deg : 0;
        p = pill((mm >= 0 ? '▲ ' : '▼ ') + Math.abs(mm).toFixed(1) + ' mm', colMM(mm), Math.abs(mm) > 0.05) + pill((deg >= 0 ? '↻ ' : '↺ ') + Math.abs(deg).toFixed(0) + '°', colTQ(deg), Math.abs(deg) > 0.5);
      }
      const sp = live ? Math.abs((r.sheath ? m.sh : m.mm) / Math.max(0.2, (m.t - m.t0) / 1000)).toFixed(0) + ' mm/s' : '';
      return `<div class="vr${dim ? ' dim' : ''}"><b${r.st && r.st.grip ? ` style="color:${r.col}"` : ''}>${esc((r.side ? r.side + ' · ' : '') + r.name.split(' ')[0])}</b>${p}<em>${sp}</em></div>`;
    }).join('');
    if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
  }
  // Klemme am gehaltenen Instrument, dort, wo die Hand steht. Beim Greifen schließen sich die Backen;
  // Pfeile laufen in Schubrichtung, ein Bogen zeigt den Torque.
  function drawClamp(ctx, C, d, tipX, axis, W, color) {
    const st = C.st, hh = Math.max(3, Math.min(26, d.od * 7.5)), x = Math.min(Math.max(C.x, tipX + 16), W - 30);
    const gap = C.grip ? 1.5 : 7, col = C.grip ? color : 'rgba(235,235,245,.55)';
    ctx.save();
    ctx.strokeStyle = C.grip ? 'rgba(255,255,255,.25)' : 'rgba(235,235,245,.18)'; ctx.setLineDash([2, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(C.x, C.y); ctx.lineTo(x, axis + (C.y < axis ? -hh - gap - 6 : hh + gap + 6)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.roundRect(x - 9, axis - hh - gap - 6, 18, 6, 3); ctx.fill();
    ctx.beginPath(); ctx.roundRect(x - 9, axis + hh + gap, 18, 6, 3); ctx.fill();
    if (C.grip && Math.abs(st.v) > 2) {
      const dir = st.v > 0 ? -1 : 1, ph = ((performance.now() / 1000 * Math.min(Math.abs(st.v), 60) * 0.8) % 14);
      ctx.strokeStyle = colMM(st.v); ctx.lineWidth = 1.6;
      for (let j = 0; j < 3; j++) { const cx = x + dir * (16 + j * 14 + ph); if (cx < tipX || cx > W - 14) continue; ctx.beginPath(); ctx.moveTo(cx - dir * 3, axis - 3.5); ctx.lineTo(cx + dir * 1.5, axis); ctx.lineTo(cx - dir * 3, axis + 3.5); ctx.stroke(); }
    }
    if (C.grip && Math.abs(st.w) > 0.15) {
      const r = hh + gap + 12, sw = Math.max(-2.4, Math.min(2.4, st.w * 0.6));
      ctx.strokeStyle = colTQ(st.w); ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(x, axis, r * 0.45, r, 0, -Math.PI / 2, -Math.PI / 2 + sw, sw < 0); ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Steuerung ----------
  // Ein Mikrodraht wird von selbst feiner geführt als ein Guider; „fein“ halbiert noch einmal.
  const micro = () => { const a = status && status.devices[status.active]; return !!(a && a.wire && a.od < 0.5); };
  // Nadel (CT, Ultraschall): ein Wisch über das Feld sind rund 10 cm, nicht 35 wie beim Katheter
  const needle = () => !!(status && (status.ct || status.us));
  const mmPerPt = () => (fine ? 0.1 : needle() ? 0.25 : micro() ? 0.35 : 0.9) * cfg.swipe, degPerPt = () => (fine ? 0.25 : needle() ? 0.8 : micro() ? 0.8 : 1.5) * cfg.swipe;
  let ctView = 'top'; const ctAcc = { phi: 0, psi: 0 };
  document.addEventListener('click', (e) => { const b = e.target.closest('#ctView button'); if (!b) return; ctView = b.dataset.ctview; buzz(5); render(); });
  let last = null, acc = { mm: 0, rad: 0 }, accO = { mm: 0, rad: 0, i: -1 }, flushTimer = null;
  function flush() {
    if (!status) return;
    if (status.ct && (Math.abs(ctAcc.phi) > 0.02 || Math.abs(ctAcc.psi) > 0.02)) { send({ t: 'ctTilt', phi: +ctAcc.phi.toFixed(2), psi: +ctAcc.psi.toFixed(2) }); ctAcc.phi = 0; ctAcc.psi = 0; }
    if (status.us || status.ct) { if (Math.abs(acc.mm) > 0.05) send({ t: 'adv', mm: +acc.mm.toFixed(2) }); if (Math.abs(acc.rad) > 0.001) send({ t: 'tq', rad: +acc.rad.toFixed(4) }); if (Math.abs(probeAcc) > 0.005) send({ t: 'probe', dz: +probeAcc.toFixed(3) }); if (Math.abs(latAcc) > 0.005) send({ t: 'lat', cm: +latAcc.toFixed(3) }); acc.mm = 0; acc.rad = 0; probeAcc = 0; latAcc = 0; return; }
    const active = status.active;
    if (Math.abs(acc.mm) > 0.05) {
      let both = [active]; if (partner !== null && partner !== active && status.devices[partner] && status.devices[partner].inserted) both.push(partner);
      both.sort((x, y) => (status.devices[x].ins > status.devices[y].ins) === (acc.mm > 0) ? -1 : 1);
      for (const i of both) send({ t: 'adv', mm: +acc.mm.toFixed(2), i });
    }
    if (Math.abs(acc.rad) > 0.001) send({ t: 'tq', rad: +acc.rad.toFixed(4), i: active });
    acc = { mm: 0, rad: 0 };
    // zweite Hand: äußeres Instrument
    if (accO.i >= 0 && status.devices[accO.i]) {
      if (Math.abs(accO.mm) > 0.05) send({ t: 'adv', mm: +accO.mm.toFixed(2), i: accO.i });
      if (Math.abs(accO.rad) > 0.001) send({ t: 'tq', rad: +accO.rad.toFixed(4), i: accO.i });
    }
    accO = { mm: 0, rad: 0, i: -1 };
    if (!(gest && gest.on)) draw();
  }
  const stage = $('stage'); const pointers = new Map(); let tableAcc = { dx: 0, dy: 0 }, tableTimer = null;
  function flushTable() { if (Math.abs(tableAcc.dx) + Math.abs(tableAcc.dy) > 0.1) send({ t: 'table', dx: +tableAcc.dx.toFixed(1), dy: +tableAcc.dy.toFixed(1) }); tableAcc = { dx: 0, dy: 0 }; }
  // Leistenpunktion: linke Feldhälfte = Schallkopf (Finger hoch/runter fährt ihn am Bein), rechte = Nadel
  const probeSide = new Set(); let probeAcc = 0, latAcc = 0;
  const isProbeSide = (e) => { if (!(status && status.us)) return false; const r = stage.getBoundingClientRect(); return e.clientX - r.left < r.width / 2; };
  // Achsensperre: ein Wisch ist entweder Vorschub oder Drehung. Nach den ersten Millimetern
  // entscheidet die Hauptrichtung; schräge Wische (beides deutlich) bleiben kombiniert.
  // So dreht ein Vorschub nicht nebenbei die Spitze, und ein Torque schiebt nicht mit.
  const AX = new Map();
  stage.addEventListener('pointerup', () => { swiped++; });   // Wischhinweis der Mobil-Ansicht verschwindet nach der ersten Bewegung
  stage.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return;
    AX.set(e.pointerId, { x: 0, y: 0, lock: null, held: { mm: 0, rad: 0 } }); swipeMM = 0;
    pointers.set(e.pointerId, [e.clientX, e.clientY]); last = [e.clientX, e.clientY]; stage.setPointerCapture(e.pointerId); unlockAudio(); buzz(5); mirrorTouch(e, 1, true);
    if (isProbeSide(e)) probeSide.add(e.pointerId); });
  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId); const dx = e.clientX - prev[0], dy = e.clientY - prev[1]; pointers.set(e.pointerId, [e.clientX, e.clientY]); mirrorTouch(e, 1);
    if (probeSide.has(e.pointerId)) { probeAcc += dy * 0.015; if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 40); return; }
    // Zwei Finger oder Tisch-Modus: der Patient wird unter dem Bild verschoben (Bildpunkt ≈ 0,5 mm)
    const needleFingers = [...pointers.keys()].filter(id => !probeSide.has(id)).length;
    if (tableMode || needleFingers >= 2) { if (!e.isPrimary && needleFingers >= 2) return; tableAcc.dx += dx * 0.5; tableAcc.dy += dy * 0.5; if (!tableTimer) tableTimer = setTimeout(() => { tableTimer = null; flushTable(); }, 40); return; }
    if (status && status.ct) {
      // CT: zwei Ansichten – von oben wird der Ansatz bewegt (hoch = Ansatz nach kranial → Spitze nach kaudal),
      // von der Seite nur vorgeschoben
      if (ctView === 'top') { ctAcc.phi += dy * 0.07; ctAcc.psi += -dx * 0.07; } else { acc.mm += -dx * mmPerPt(); feelAdvance(dx * mmPerPt()); }
    }
    else if (status && status.us) { acc.mm += -dx * mmPerPt(); latAcc += -dy * 0.01; feelAdvance(dx * mmPerPt()); }
    else {
      const ax = AX.get(e.pointerId) || { x: 0, y: 0, lock: 'both', held: { mm: 0, rad: 0 } };
      const mm = -dx * mmPerPt(), rad = -dy * degPerPt() * Math.PI / 180;
      if (!ax.lock) {
        ax.x += Math.abs(dx); ax.y += Math.abs(dy); ax.held.mm += mm; ax.held.rad += rad;
        if (ax.x + ax.y > 9) {
          ax.lock = ax.x > 1.7 * ax.y ? 'push' : (ax.y > 1.7 * ax.x ? 'torque' : 'both');
          if (ax.lock !== 'torque') { acc.mm += ax.held.mm; feelAdvance(-ax.held.mm); }
          if (ax.lock !== 'push') acc.rad += ax.held.rad;
        }
        AX.set(e.pointerId, ax);
      } else {
        if (ax.lock !== 'torque') { acc.mm += mm; feelAdvance(dx * mmPerPt()); }
        if (ax.lock !== 'push') acc.rad += rad;
      }
    }
    if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 40);
  });
  // Handy-Spiegel der Station: wo der Finger im Wischfeld liegt (nur wenn die Station ihn zeigt)
  let mirT = 0;
  function mirrorTouch(e, d, now) { if (!status || !status.mirror || !e.isPrimary) return; const t = performance.now(); if (!now && t - mirT < 70) return; mirT = t; const r = stage.getBoundingClientRect(); send({ t: 'tp', x: +((e.clientX - r.left) / r.width).toFixed(3), y: +((e.clientY - r.top) / r.height).toFixed(3), d }); }
  const endDrag = (e) => { mirrorTouch(e, 0, true); if (swipeMM > 1 && cfg.haptic && cfg.hapPush && !canVibrate) buzz(4); swipeMM = 0; const ax = AX.get(e.pointerId); if (ax && !ax.lock) { acc.mm += ax.held.mm; acc.rad += ax.held.rad; } AX.delete(e.pointerId); pointers.delete(e.pointerId); probeSide.delete(e.pointerId); if (!pointers.size) { last = null; flush(); flushTable(); } };
  stage.addEventListener('pointerup', endDrag); stage.addEventListener('pointercancel', endDrag);

  // Stent-Applikator: Zeigefinger hält, Daumen zieht nach rechts
  $('hold').addEventListener('pointerdown', (e) => { holding = true; $('hold').className = 'on'; lbl('hold', 'gehalten'); e.preventDefault(); });
  const unhold = () => { holding = false; $('hold').className = ''; lbl('hold', 'Stent halten'); };
  $('hold').addEventListener('pointerup', unhold); $('hold').addEventListener('pointercancel', unhold);
  let lastSheath = null;
  $('sheathBar').addEventListener('pointerdown', (e) => { lastSheath = e.clientX; $('sheathBar').setPointerCapture(e.pointerId); });
  $('sheathBar').addEventListener('pointermove', (e) => { if (lastSheath === null) return; const dx = e.clientX - lastSheath; lastSheath = e.clientX;
    if (!holding) { $('sheathText').textContent = 'erst den Stent halten'; return; }
    if (dx > 0 && status) send({ t: 'sheath', i: status.active, mm: +(dx * mmPerPt()).toFixed(2) }); });
  $('sheathBar').addEventListener('pointerup', () => { lastSheath = null; }); $('sheathBar').addEventListener('pointercancel', () => { lastSheath = null; });

  // ---------- Gesten über die Frontkamera ----------
  // Das Handy liegt vor einem; die Hand führt den Draht in der Luft. Daumen und Zeigefinger
  // zusammen = greifen. Nur solange gegriffen ist, bewegt die Hand das Instrument:
  // zur Bildschirmseite links = vor (wie beim Wischen), Handgelenk drehen = torquen.
  // Loslassen, Hand zurücksetzen, neu greifen – wie Hand über Hand am Tisch.
  const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  // Zwei Hände: die patientennahe (links im Bild) hält das äußere Instrument – Mikrokatheter oder
  // Applikator –, die hintere das aktive. So wird freigesetzt wie am Tisch: hinten halten, vorn zurückziehen.
  const newHand = () => ({ pts: null, pinch: 1, grip: false, last: null, roll: null, sm: null, sMM: 0, sRad: 0, v: 0, w: 0, t: 0, lost: 99 });
  var gest = { on: false, toStage: null, msg: '', n: 0, H: { inner: newHand(), outer: newHand() }, stream: null, lm: null, raf: 0, lastT: -1 };
  const gMsg = (t) => { if (gest.msg === t) return; gest.msg = t; if (!tableMode) $('hint').textContent = t; };
  async function loadLandmarker() {
    if (gest.lm) return gest.lm;
    const vision = await import(MP + '/vision_bundle.mjs');
    const files = await vision.FilesetResolver.forVisionTasks(MP + '/wasm');
    const make = (delegate) => vision.HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
    try { gest.lm = await make('GPU'); } catch (e) { gest.lm = await make('CPU'); }
    return gest.lm;
  }
  async function startGestures() {
    if (gest.on) return;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { gMsg('Kamera nur über https'); return; }
    gest.on = true; gMsg('Handerkennung lädt …');
    try {
      gest.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      const v = $('gcam'); v.setAttribute('playsinline', ''); v.muted = true; v.srcObject = gest.stream; await v.play();
      await loadLandmarker();
    } catch (e) { console.warn('Gesten', e); gMsg(e && e.name === 'NotAllowedError' ? 'Kamerazugriff abgelehnt' : 'Handerkennung nicht verfügbar'); stopGestures(true); return; }
    if (!gest.on) return;
    gMsg('Hand zeigen, Daumen und Zeigefinger zusammen = greifen');
    const loop = () => { if (!gest.on) return; gest.raf = requestAnimationFrame(loop); detect(); draw(); };
    loop();
  }
  function stopGestures(keepMsg) {
    gest.on = false; cancelAnimationFrame(gest.raf); releaseGrip(gest.H.inner); releaseGrip(gest.H.outer);
    if (gest.stream) { gest.stream.getTracks().forEach(t => t.stop()); gest.stream = null; }
    const v = $('gcam'); if (v) v.srcObject = null;
    gest.H.inner.pts = gest.H.outer.pts = null; gest.n = 0; if (!keepMsg) { gest.msg = ''; render(); } draw();
  }
  function releaseGrip(st) { if (st.grip) { st.grip = false; flush(); buzz(6); } st.last = null; st.roll = null; st.v = 0; st.w = 0; }
  function detect() {
    const v = $('gcam'); if (!gest.lm || v.readyState < 2 || v.currentTime === gest.lastT) return;
    gest.lastT = v.currentTime;
    let res; try { res = gest.lm.detectForVideo(v, performance.now()); } catch (e) { return; }
    onHands((res && res.landmarks) || []);
  }
  // Das äußere Instrument zum aktiven: das nächst äußere eingeführte, kein Draht.
  function outerIndex() {
    if (!status) return -1; const a = status.devices[status.active]; if (!a) return -1; let best = -1;
    status.devices.forEach((d, i) => { if (i !== status.active && d.inserted && !d.wire && d.rank < a.rank && (best < 0 || d.rank > status.devices[best].rank)) best = i; });
    return best;
  }
  const isCarotidStent = (a) => a && a.inserted && a.kind === 'stent' && a.od >= 1 && a.implant > 0 && a.deployed < 0.999;
  // Zwei Hände nur, wo es am Tisch zwei Hände braucht: Karotisstent-Applikator zurückziehen, oder ein
  // Retriever/Flow-Diverter/Stent liegt an der Mikrokatheterspitze und wird durch Rückzug freigesetzt.
  function twoHand() {
    if (!status) return null; const a = status.devices[status.active];
    if (isCarotidStent(a)) return { kind: 'sheath', outer: status.active };
    if (!a || !a.inserted || a.deployed >= 0.999 || !(a.kind === 'stentRetriever' || a.kind === 'flowDiverter' || (a.kind === 'stent' && a.od < 1))) return null;
    const oi = outerIndex(), o = status.devices[oi]; if (!o) return null;
    return a.ins >= o.ins - 20 || a.deployed > 0.01 ? { kind: 'unsheath', outer: oi } : null;
  }
  // Landmarken: 0 Handgelenk, 4 Daumenspitze, 8 Zeigefingerspitze, 5/17 Grundgelenke Zeige-/Kleinfinger, 9 Mittelfinger.
  // Das Bild ist gespiegelt; x wird deshalb gespiegelt gelesen.
  function onHand(h) { onHands(h ? [h] : []); }
  // Leistenpunktion: die Hand links im Bild hält den Schallkopf – ihre Lage über das Bild ist die Höhe am
  // Bein (links = kranial), die Neigung der Handfläche kippt den Kopf, Greifen komprimiert. Die rechte
  // Hand führt die Nadel: greifen, nach links schieben = vor, Handgelenk drehen = steiler/flacher.
  let usProbeT = 0, usProbeLast = '';
  function onHandsUS(hands) {
    const roles = hands.length >= 2 ? { probe: hands[0], needle: hands[1] } : { needle: hands[0] || null, probe: null };
    const m = track(gest.H.inner, roles.needle); track(gest.H.outer, roles.probe);
    gest.n = hands.length; gest.two = null;
    const P = gest.H.outer, N = gest.H.inner;
    meter(N.pts ? N.pinch : null);
    if (P.pts && P.sm) {
      const z = (P.sm[0] - 0.5) * 7 + 1.5;
      let roll = Math.atan2(P.pts[17][1] - P.pts[5][1], P.pts[17][0] - P.pts[5][0]) * 180 / Math.PI; if (roll > 90) roll -= 180; if (roll < -90) roll += 180;
      const tilt = Math.max(-30, Math.min(30, Math.abs(roll) < 6 ? 0 : roll * 0.8));
      const now = performance.now(), key = `${z.toFixed(1)}|${tilt.toFixed(0)}|${P.grip ? 1 : 0}`;
      if (now - usProbeT > 90 && key !== usProbeLast) { usProbeT = now; usProbeLast = key; send({ t: 'act', a: 'usProbe', z: +z.toFixed(2), tilt: +tilt.toFixed(1), press: !!P.grip }); }
    }
    if (!N.pts && !P.pts) gMsg('keine Hand im Bild');
    else if (hands.length < 2) gMsg('Zwei Hände: links der Schallkopf, rechts die Nadel (greifen = führen)');
    else gMsg(N.grip ? 'Nadel gegriffen – nach links schieben, Handgelenk drehen = Winkel' + (P.grip ? ' · Schallkopf drückt' : '') : 'links: Hand bewegen = Schallkopf fahren, neigen = kippen, greifen = drücken · rechts: Nadel greifen');
    if (m.mm || m.rad) { acc.mm += m.mm; acc.rad += m.rad; feelAdvance(m.mm); }
    if (!flushTimer && (acc.mm || acc.rad)) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 40);
  }
  function onHands(list) {
    let hands = list.map(h => h.map(q => [1 - q.x, q.y])).sort((p, q) => ((p[4][0] + p[8][0]) - (q[4][0] + q[8][0])));
    if (status && status.us) { onHandsUS(hands); return; }
    if (status && status.ct) { const m = track(gest.H.inner, hands[hands.length - 1] || null); gest.n = hands.length; meter(gest.H.inner.pts ? gest.H.inner.pinch : null); gMsg(gest.H.inner.grip ? 'Nadel gegriffen – nach links schieben = vor' : 'greifen = Nadel führen'); if (m.mm) { acc.mm += m.mm; feelAdvance(m.mm); } if (!flushTimer && acc.mm) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 40); return; }
    const two = twoHand();
    // Sonst zählt nur eine Hand: die, die schon geführt hat (nächste zum letzten Griffpunkt), sonst die rechte.
    if (!two && hands.length > 1) {
      const ref = gest.H.inner.sm; const mid = (h) => [(h[4][0] + h[8][0]) / 2, (h[4][1] + h[8][1]) / 2];
      hands = [ref ? hands.slice().sort((p, q) => Math.hypot(mid(p)[0] - ref[0], mid(p)[1] - ref[1]) - Math.hypot(mid(q)[0] - ref[0], mid(q)[1] - ref[1]))[0] : hands[hands.length - 1]];
    }
    gest.n = hands.length; gest.two = two;
    const roles = hands.length >= 2 ? { outer: hands[0], inner: hands[1] } : { inner: hands[0] || null, outer: null };
    const m = { inner: track(gest.H.inner, roles.inner), outer: track(gest.H.outer, roles.outer) };
    meter(gest.H.inner.pts ? gest.H.inner.pinch : null);
    const a = status && status.devices[status.active], In = gest.H.inner, Out = gest.H.outer;
    if (!In.pts && !Out.pts) { gMsg('keine Hand im Bild'); }
    else if (two && two.kind === 'sheath') gMsg(gest.n < 2 ? 'Zwei Hände: rechts Stent halten, links Applikator zurückziehen' : In.grip ? (Out.grip ? 'Stent gehalten – links den Applikator zurückziehen' : 'Stent gehalten – links den Applikator greifen') : 'rechts den Stent halten (greifen)');
    else if (two) { const o = status.devices[two.outer]; gMsg(gest.n < 2 ? `Zwei Hände: rechts ${a.name} halten, links ${o.name} zurückziehen` : In.grip ? (Out.grip ? `${a.name} gehalten – ${o.name} zurückziehen` : `${a.name} gehalten – links ${o.name} greifen`) : `rechts ${a.name} halten (greifen)`); }
    else gMsg(In.grip ? 'greift – links/rechts schieben, Handgelenk drehen = torquen' : 'offen – Daumen und Zeigefinger zusammen = greifen');
    if (m.inner.mm || m.inner.rad) { acc.mm += m.inner.mm; acc.rad += m.inner.rad; feelAdvance(m.inner.mm); }
    if (m.outer.mm || m.outer.rad) {
      if (isCarotidStent(a)) { if (In.grip && m.outer.mm < 0) send({ t: 'sheath', i: status.active, mm: +(-m.outer.mm).toFixed(2) }); feelAdvance(m.outer.mm); }
      else if (two) { accO.i = two.outer; accO.mm += m.outer.mm; accO.rad += m.outer.rad; feelAdvance(m.outer.mm); }
    }
    if (!flushTimer && (acc.mm || acc.rad || accO.mm || accO.rad)) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 40);
  }
  function track(st, h) {
    const none = { mm: 0, rad: 0 };
    if (!h) { if (++st.lost > 6) { releaseGrip(st); st.pts = null; st.sm = null; } return none; }
    const fresh = st.lost > 6; st.lost = 0;
    const palm = Math.hypot(h[0][0] - h[9][0], h[0][1] - h[9][1]) || 0.1;
    const pinch = Math.hypot(h[4][0] - h[8][0], h[4][1] - h[8][1]) / palm;
    const g = [(h[4][0] + h[8][0]) / 2, (h[4][1] + h[8][1]) / 2];
    // Springt die Rolle auf die andere Hand (eine Hand verschwindet), nicht als Bewegung werten
    const jump = !st.sm || fresh || Math.hypot(g[0] - st.sm[0], g[1] - st.sm[1]) > 0.12;
    const k = cfg.gSmooth; st.sm = jump ? g : [st.sm[0] * k + g[0] * (1 - k), st.sm[1] * k + g[1] * (1 - k)];
    const roll = Math.atan2(h[17][1] - h[5][1], h[17][0] - h[5][0]);
    st.pts = h; st.pinch = pinch;
    if (jump && st.grip) { st.last = st.sm.slice(); st.roll = roll; }
    const want = st.grip ? pinch < cfg.grip * 1.5 : pinch < cfg.grip;   // Hysterese
    if (want && !st.grip) { st.grip = true; st.last = st.sm.slice(); st.roll = roll; st.sMM = 0; st.sRad = 0; st.v = 0; st.w = 0; st.t = performance.now(); buzz(10); }
    else if (!want && st.grip) releaseGrip(st);
    if (!st.grip) return none;
    const dx = st.sm[0] - st.last[0]; st.last = st.sm.slice();
    let dr = roll - st.roll; if (dr > Math.PI) dr -= 2 * Math.PI; if (dr < -Math.PI) dr += 2 * Math.PI; st.roll = roll;
    // Bildbreite ≈ 40 cm Handweg: grob 1 : 0,6, fein 1 : 0,15; Drehung 1 : 1,5
    const mm = Math.abs(dx) > 0.0015 ? -dx * (fine ? 60 : 240) * cfg.gPush * (cfg.gInv ? -1 : 1) : 0;
    const rad = Math.abs(dr) > 0.012 ? dr * 1.5 * cfg.gTwist : 0;
    const now = performance.now(), dt = Math.max(0.016, (now - (st.t || now)) / 1000); st.t = now;
    st.v = st.v * 0.8 + (mm / dt) * 0.2; st.w = st.w * 0.8 + (rad / dt) * 0.2;
    st.sMM += mm; st.sRad += rad;
    return { mm, rad };
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden && gest.on) stopGestures(); else if (!document.hidden && link && cfg.mode === 'gest' && !gest.on) startGestures(); });

  // ---------- Menü ----------
  const SL = { sSwipe: ['swipe', v => '×' + v.toFixed(2)], sHapStr: ['hapStr', v => '×' + v.toFixed(1)], sGrip: ['grip', v => v.toFixed(2)],
    sGPush: ['gPush', v => '×' + v.toFixed(2)], sGTwist: ['gTwist', v => '×' + v.toFixed(2)], sGSmooth: ['gSmooth', v => Math.round(v * 100) + ' %'] };
  const SW = { sSound: 'sound', sHap: 'haptic', sHapPush: 'hapPush', sGInv: 'gInv', sGPrev: 'gPrev', sGuide: 'guide' };
  function meter(p) {
    if (!$('menu').classList.contains('on')) return;
    const full = 0.8;   // Balken: 0 = Finger zusammen … 0,8 Handflächen = weit offen
    $('mPinch').style.width = p == null ? '0' : Math.min(100, p / full * 100) + '%'; $('mPinch').className = gest.H.inner.grip ? 'grip' : '';
    $('vPinch').textContent = p == null ? (gest.on ? 'keine Hand' : 'aus') : p.toFixed(2);
  }
  function syncMenu() {
    for (const [id, [k, fmt]] of Object.entries(SL)) { $(id).value = cfg[k]; $('v' + id.slice(1)).textContent = fmt(+cfg[k]); }
    for (const [id, k] of Object.entries(SW)) $(id).checked = !!cfg[k];
    for (const b of $('mMode').querySelectorAll('button')) b.className = b.dataset.mode === cfg.mode ? 'on' : '';
    $('mThr').style.left = Math.min(100, cfg.grip / 0.8 * 100) + '%';
    $('hapNote').textContent = canVibrate ? '' : 'iPhone: vibriert beim Antippen der Knöpfe; beim Wischen und im Gestenmodus ersetzt der Bass-Ton die Vibration.';
    const b = window.CATHSIM_BUILD; $('mBuild').textContent = b ? `Build ${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)} ${b.slice(8, 10)}:${b.slice(10, 12)}` : 'Build lokal';
    meter(null);
  }
  for (const id of Object.keys(SL)) $(id).addEventListener('input', () => { cfg[SL[id][0]] = +$(id).value; saveCfg(); syncMenu(); });
  for (const id of Object.keys(SW)) $(id).addEventListener('change', () => { cfg[SW[id]] = $(id).checked; saveCfg(); unlockAudio(); syncMenu(); });
  $('menu').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (e.target === $('menu') || (b && b.id === 'mDone')) { $('menu').classList.remove('on'); return; }
    if (!b) return;
    if (b.dataset.mode) { cfg.mode = b.dataset.mode; saveCfg(); if (cfg.mode === 'gest') startGestures(); else stopGestures(); syncMenu(); }
    else if (b.id === 'mReset') { const mode = cfg.mode; cfg = Object.assign({}, DEF, { mode }); saveCfg(); syncMenu(); }
  });
  $('bMenu').addEventListener('click', () => { syncMenu(); $('menu').classList.add('on'); });
  window.CathSimGest = { onHand, onHands, gest, deck: () => deckGeom };
  // iPhone: Safari vibriert nur, wenn der Finger selbst einen echten Schalter trifft. Unter jeden
  // Knopf kommt deshalb ein unsichtbarer Schalter; der Tipp schaltet ihn (Impuls) und geht als
  // Klick weiter an den Knopf.
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function underlaySwitch(el) { if (!isIOS || el.querySelector('.hx')) return; const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); i.className = 'hx'; i.tabIndex = -1; i.setAttribute('aria-hidden', 'true'); el.appendChild(i); }
  function underlayAll() { if (cfg.haptic) document.querySelectorAll('#app .tiles button, #app .stepper button, #app #hold').forEach(underlaySwitch); }
  underlayAll();

  // Kleber: gedrückt halten, er fließt langsam und kontinuierlich (0,1 ml/s)
  // ---------- Griff des Tigertrievers ----------
  // Ein Schieber im Griff öffnet das Netz in Rastungen: nach vorn (links, zur Spitze) weiter, zurück enger.
  // Jede Rastung klickt hörbar und fühlbar; wie weit das Netz offen ist, zeigt das Durchleuchtungsbild.
  const TT = { dev: null, clicks: 0, n: 10, drag: null, sentAt: 0 };
  const tthCanvas = $('tthCanvas');
  function tthUpdate(a) {
    TT.dev = a; $('tth').classList.toggle('on', !!a); if (!a) { TT.drag = null; return; }
    TT.n = a.expN || 10;
    if (!TT.drag && performance.now() - TT.sentAt > 700) TT.clicks = a.exp || 0;
    $('tthName').textContent = a.name; $('tthInfo').textContent = TT.clicks ? `Rastung ${TT.clicks} von ${TT.n}` : 'geschlossen';
    tthDraw();
  }
  function tthGeom() { const W = tthCanvas.clientWidth, H = tthCanvas.clientHeight; return { W, H, x0: W * 0.2, x1: W * 0.86, cy: H / 2 + 4 }; }
  const tthX = (g, k) => g.x1 - (g.x1 - g.x0) * k / TT.n;
  function tthDraw() {
    if (!TT.dev) return; const dpr = devicePixelRatio || 1, g = tthGeom();
    if (tthCanvas.width !== Math.round(g.W * dpr)) { tthCanvas.width = Math.round(g.W * dpr); tthCanvas.height = Math.round(g.H * dpr); }
    const ctx = tthCanvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, g.W, g.H);
    // Schubdraht nach links zum Mikrokatheter, Konus, Griffkörper
    ctx.fillStyle = 'rgba(235,235,245,.45)'; ctx.fillRect(2, g.cy - 1, g.x0 - 30, 2);
    ctx.fillStyle = '#48484a'; ctx.beginPath(); ctx.moveTo(g.x0 - 30, g.cy - 3); ctx.lineTo(g.x0 - 8, g.cy - 15); ctx.lineTo(g.x0 - 8, g.cy + 15); ctx.lineTo(g.x0 - 30, g.cy + 3); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#3a3a3c'; ctx.beginPath(); ctx.roundRect(g.x0 - 10, g.cy - 17, g.x1 - g.x0 + 36, 34, 15); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.beginPath(); ctx.roundRect(g.x0 - 6, g.cy - 15, g.x1 - g.x0 + 28, 8, 6); ctx.fill();
    // Führungsschlitz mit Rastungen
    ctx.fillStyle = '#1c1c1e'; ctx.beginPath(); ctx.roundRect(g.x0 - 4, g.cy - 4, g.x1 - g.x0 + 8, 8, 4); ctx.fill();
    for (let k = 0; k <= TT.n; k++) { const x = tthX(g, k); ctx.fillStyle = k <= TT.clicks && k > 0 ? '#0a84ff' : 'rgba(235,235,245,.35)'; ctx.fillRect(x - 0.75, g.cy - 22, 1.5, k % 5 === 0 ? 6 : 4); }
    ctx.fillStyle = 'rgba(235,235,245,.55)'; ctx.font = '9px -apple-system, "SF Pro Text", sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('offen', tthX(g, TT.n), g.cy + 28); ctx.fillText('zu', tthX(g, 0), g.cy + 28);
    // Schieber
    const x = tthX(g, TT.clicks);
    ctx.fillStyle = TT.drag ? '#0a84ff' : '#f2f2f7'; ctx.beginPath(); ctx.roundRect(x - 11, g.cy - 12, 22, 24, 7); ctx.fill();
    ctx.strokeStyle = TT.drag ? 'rgba(255,255,255,.6)' : 'rgba(0,0,0,.25)'; ctx.lineWidth = 1;
    for (const dx of [-4, 0, 4]) { ctx.beginPath(); ctx.moveTo(x + dx, g.cy - 6); ctx.lineTo(x + dx, g.cy + 6); ctx.stroke(); }
  }
  function tthTo(k) {
    k = clamp(k, 0, TT.n); if (!TT.dev) return;
    while (TT.clicks !== k) {
      const d = k > TT.clicks ? 1 : -1; TT.clicks += d; TT.sentAt = performance.now();
      send({ t: 'expand', d, i: status.active }); buzz(d > 0 ? 9 : 6);
    }
    $('tthInfo').textContent = TT.clicks ? `Rastung ${TT.clicks} von ${TT.n}` : 'geschlossen'; tthDraw();
  }
  tthCanvas.addEventListener('pointerdown', (e) => { if (!TT.dev) return; TT.drag = true; tthCanvas.setPointerCapture(e.pointerId); unlockAudio(); tthDraw(); });
  tthCanvas.addEventListener('pointermove', (e) => {
    if (!TT.drag) return; const g = tthGeom(), r = tthCanvas.getBoundingClientRect();
    tthTo(Math.round((g.x1 - (e.clientX - r.left)) / (g.x1 - g.x0) * TT.n));
  });
  const tthUp = () => { if (!TT.drag) return; TT.drag = null; tthDraw(); };
  tthCanvas.addEventListener('pointerup', tthUp); tthCanvas.addEventListener('pointercancel', tthUp);

  // ---------- Spritze ----------
  // Der Daumen schiebt den Kolben; das Embolisat fließt aber nur so schnell, wie es der Mikrokatheter
  // zulässt. Wer weiter drückt, als es fließt, sieht die blaue Druckmarke vor dem Kolben – und
  // injiziert schneller, bis zur Höchstrate. Kleber: 1-ml-Spritze, TACE-Gemisch: 3-ml-Spritze.
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const SY = { kind: '', cap: 1, used: 0, target: 0, drag: null, n: 1, lastBuzz: 0, info: null, timer: null };
  const syrCanvas = $('syrCanvas');
  function syrSpec() { return SY.kind === 'chemo' ? { cap: 3, rate: 0.6, tick: 0.25, label: '3-ml-Spritze' } : { cap: 1, rate: 0.15, tick: 0.1, label: '1-ml-Spritze' }; }
  function syrUpdate(info) {
    SY.info = info; $('syr').classList.toggle('on', !!info); if (!info) { SY.drag = null; return; }
    const kind = info.chemo ? 'chemo' : 'glue';
    if (kind !== SY.kind) { SY.kind = kind; SY.used = 0; SY.target = 0; SY.n = 1; }
    $('syrName').textContent = info.name; $('syrInfo').textContent = info.info;
    $('syr').classList.toggle('warn', !!info.warn);
    const sp = syrSpec(), empty = SY.used >= sp.cap - 1e-6;
    $('syrHint').textContent = info.stuck ? 'Der Mikrokatheter klebt fest – keine weitere Injektion' : empty ? 'Spritze leer – antippen für eine neue' : `${sp.label}${SY.n > 1 ? ' · Nr. ' + SY.n : ''} · Kolben mit dem Daumen nach links schieben`;
    syrDraw();
  }
  function syrGeom() { const W = syrCanvas.clientWidth, H = syrCanvas.clientHeight; return { W, H, x0: W * 0.1, x1: W * 0.58, rod: W * 0.36, cy: H / 2 - 4 }; }
  function syrDraw() {
    if (!SY.info) return; const dpr = devicePixelRatio || 1, g = syrGeom(), sp = syrSpec();
    if (syrCanvas.width !== Math.round(g.W * dpr)) { syrCanvas.width = Math.round(g.W * dpr); syrCanvas.height = Math.round(g.H * dpr); }
    const ctx = syrCanvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, g.W, g.H);
    const len = g.x1 - g.x0, bh = 30, top = g.cy - bh / 2;
    const head = g.x0 + len * (1 - SY.used / sp.cap), ghost = g.x0 + len * (1 - Math.min(SY.target, sp.cap) / sp.cap);
    // Konus und Luer-Anschluss zum Mikrokatheter
    ctx.fillStyle = 'rgba(235,235,245,.35)'; ctx.beginPath(); ctx.moveTo(g.x0, top + 6); ctx.lineTo(g.x0 - 14, g.cy - 3); ctx.lineTo(g.x0 - 14, g.cy + 3); ctx.lineTo(g.x0, top + bh - 6); ctx.closePath(); ctx.fill();
    ctx.fillRect(4, g.cy - 2, g.x0 - 18, 4);
    // Inhalt
    ctx.fillStyle = SY.kind === 'chemo' ? 'rgba(255,159,10,.55)' : 'rgba(255,214,10,.45)';
    if (head > g.x0 + 1) { ctx.beginPath(); ctx.roundRect(g.x0 + 1, top + 2, head - g.x0 - 2, bh - 4, 3); ctx.fill(); }
    // Zylinder mit Skala
    ctx.strokeStyle = 'rgba(235,235,245,.6)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect(g.x0, top, len, bh, 5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(g.x1 + 6, top - 6); ctx.lineTo(g.x1 + 6, top + bh + 6); ctx.lineWidth = 3; ctx.stroke();   // Fingerflansch
    ctx.lineWidth = 1; ctx.fillStyle = 'rgba(235,235,245,.55)'; ctx.font = '9px -apple-system, "SF Pro Text", sans-serif'; ctx.textAlign = 'center';
    const nt = Math.round(sp.cap / sp.tick);
    for (let k = 0; k <= nt; k++) {
      const v = k * sp.tick, x = g.x0 + len * (v / sp.cap), major = k % (sp.cap <= 1 ? 5 : 2) === 0;
      ctx.strokeStyle = 'rgba(235,235,245,.5)'; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + (major ? 9 : 5)); ctx.stroke();
      if (major && k > 0) ctx.fillText(v.toFixed(1).replace('.', ','), x, top + bh + 12);
    }
    // Druckmarke: wohin der Daumen den Kolben haben will
    if (SY.drag && ghost < head - 1) { ctx.strokeStyle = '#0a84ff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(ghost, top - 3); ctx.lineTo(ghost, top + bh + 3); ctx.stroke(); }
    // Kolben: Stopfen, Stange, Daumenplatte
    ctx.fillStyle = '#3a3a3c'; ctx.fillRect(head, top + 2, 7, bh - 4);
    ctx.fillStyle = 'rgba(235,235,245,.75)'; ctx.fillRect(head + 7, g.cy - 3, g.rod - 7, 6);
    const pad = head + g.rod; ctx.fillStyle = SY.drag ? '#0a84ff' : 'rgba(235,235,245,.9)'; ctx.beginPath(); ctx.roundRect(pad, g.cy - 20, 9, 40, 3); ctx.fill();
  }
  syrCanvas.addEventListener('pointerdown', (e) => {
    if (!SY.info || SY.info.stuck) return; const sp = syrSpec();
    if (SY.used >= sp.cap - 1e-6) { SY.used = 0; SY.target = 0; SY.lastBuzz = 0; SY.n++; buzz([8, 40, 8]); syrUpdate(SY.info); return; }
    SY.drag = { x: e.clientX }; syrCanvas.setPointerCapture(e.pointerId); unlockAudio(); buzz(5);
    if (!SY.timer) SY.timer = setInterval(syrTick, 50); syrDraw();
  });
  syrCanvas.addEventListener('pointermove', (e) => {
    if (!SY.drag) return; const g = syrGeom(), sp = syrSpec(), dx = e.clientX - SY.drag.x; SY.drag.x = e.clientX;
    // nach links schiebt, nach rechts nimmt den Druck weg (zurückziehen saugt nicht an)
    SY.target = clamp(SY.target - dx / (g.x1 - g.x0) * sp.cap, SY.used, sp.cap); syrDraw();
  });
  const syrUp = () => { if (!SY.drag) return; SY.drag = null; SY.target = SY.used; syrDraw(); };
  syrCanvas.addEventListener('pointerup', syrUp); syrCanvas.addEventListener('pointercancel', syrUp);
  function syrTick() {
    const sp = syrSpec(), lead = SY.target - SY.used;
    if (!SY.drag && lead <= 1e-6) { clearInterval(SY.timer); SY.timer = null; return; }
    if (lead <= 1e-6 || !status) return;
    // Je weiter der Daumen vorausdrückt, desto schneller – nie über die Höchstrate.
    const ml = Math.min(lead, Math.min(sp.rate, lead / 0.35) * 0.05);
    if (ml < 0.0004) return;
    SY.used += ml; send({ t: 'glue', ml: +ml.toFixed(4) });
    if (Math.floor(SY.used / sp.tick + 1e-6) > SY.lastBuzz) { SY.lastBuzz = Math.floor(SY.used / sp.tick + 1e-6); buzz(6); }
    if (SY.used >= sp.cap - 1e-6) { SY.used = sp.cap; SY.target = sp.cap; SY.lastBuzz = 0; buzz([10, 50, 10]); }
    syrUpdate(SY.info);
  }
  let glueTimer = null;
  const glueStop = () => { clearInterval(glueTimer); glueTimer = null; $('bGlue').classList.remove('lit'); };
  // Das TACE-Gemisch fließt schneller (0,4 ml/s), pulsweise bis zur Stase.
  const glueML = () => { const a = status && status.devices[status.active]; return a && a.kind === 'chemoEmbolic' ? 0.04 : 0.01; };
  $('bGlue').addEventListener('pointerdown', () => { if (glueTimer || !status) return; $('bGlue').classList.add('lit'); send({ t: 'glue', ml: glueML() }); glueTimer = setInterval(() => { send({ t: 'glue', ml: glueML() }); }, 100); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => $('bGlue').addEventListener(ev, glueStop));

  // Serie und 3D laufen, solange der Knopf gedrückt bleibt; losgelassen wird mehrfach gemeldet, falls eine Nachricht verloren geht
  for (const [id, a] of [['bDSA', 'dsa'], ['bRot', 'rot']]) { const b = $(id); let on = false;
    const end = () => { if (!on) return; on = false; b.classList.remove('lit'); send({ t: 'act', a, hold: 0 }); setTimeout(() => send({ t: 'act', a, hold: 0 }), 250); };
    b.addEventListener('pointerdown', (e) => { if (!status || on) return; on = true; b.classList.add('lit'); try { b.setPointerCapture(e.pointerId); } catch (_) {} send({ t: 'act', a, hold: 1 }); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => b.addEventListener(ev, end)); b.addEventListener('contextmenu', (e) => e.preventDefault()); }
  // Langes Tippen auf ein formbares Instrument öffnet die Spitzenformen.
  var shapeFor = null; let lpTimer = 0, lpAt = null, lpDone = 0;
  { const ch = $('chips'); const stop = () => { clearTimeout(lpTimer); lpTimer = 0; };
    ch.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-dev]'); stop(); if (!b || !status) return; const i = +b.dataset.dev; lpAt = [e.clientX, e.clientY];
      lpTimer = setTimeout(() => { lpTimer = 0; const dv = status && status.devices[i]; if (!dv || !dv.shapeable) return; shapeFor = i; lpDone = performance.now(); buzz(12); render(); }, 480); });
    ch.addEventListener('pointermove', (e) => { if (lpTimer && lpAt && Math.abs(e.clientX - lpAt[0]) + Math.abs(e.clientY - lpAt[1]) > 12) stop(); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) ch.addEventListener(ev, stop); ch.addEventListener('contextmenu', (e) => e.preventDefault()); }
  document.addEventListener('click', (e) => {
    if (performance.now() - lpDone < 600) { e.preventDefault(); return; }
    if (shapeFor != null && !e.target.closest('#shapes')) { shapeFor = null; render(); }
    const b = e.target.closest('button'); if (!b || !status) return; const d = b.dataset;
    if (status.mirror && b.id && /^b[A-Z]/.test(b.id) && b.id !== 'bDSA' && b.id !== 'bRot') send({ t: 'tap', b: b.id });
    if (d.usdev) { send({ t: 'sel', dev: d.usdev }); if (status) status.dev = d.usdev; render(); return; }
    if (d.dev !== undefined) { const i = +d.dev; if (coupling && i !== status.active && status.devices[i].inserted) { partner = i; coupling = false; } else { if (partner === i) partner = null; coupling = false; flush(); send({ t: 'sel', i }); if (i !== status.active) { status.active = i; pendingSel = { i, t: performance.now() }; MOT = {}; } } render(); return; }
    if (d.shape !== undefined) { send({ t: 'shape', i: shapeFor != null ? shapeFor : status.active, deg: +d.shape }); shapeFor = null; render(); return; }
    if (d.lao || d.cra || d.fov) { const c = status.carm || { lao: 0, cranial: 0, fov: 220 }; send({ t: 'carm', lao: c.lao + (+(d.lao || 0)), cra: c.cranial + (+(d.cra || 0)), fov: c.fov + (+(d.fov || 0)) }); return; }
    switch (b.id) {
      case 'bCouple': if (partner !== null || coupling) { partner = null; coupling = false; } else coupling = true; render(); break;
      case 'bWithdraw': send({ t: 'wd', i: status.active }); break;
      case 'bFine': fine = !fine; lbl('bFine', fine ? 'fein' : 'grob'); b.className = 'tile ' + (fine ? 'lit' : ''); break;
      case 'bTable': tableMode = !tableMode; b.className = 'tile ' + (tableMode ? 'lit' : ''); stage.className = tableMode ? 'table' : ''; $('hint').textContent = tableMode ? 'Tisch fahren: Wischen verschiebt den Patienten' : 'nach links = vor · senkrecht torquen · zwei Finger = Tisch'; break;
      case 'bFluoro': send({ t: 'act', a: 'fluoro' }); break;
      case 'bKM': send({ t: 'act', a: 'km' }); break;
      case 'bRoad': send({ t: 'act', a: 'road' }); break;
      case 'bInflate': send({ t: 'act', a: 'inflate' }); break;
      case 'bDeflate': send({ t: 'act', a: 'deflate' }); break;
      case 'bAsp': send({ t: 'act', a: 'asp' }); break;
      case 'bDetach': send({ t: 'act', a: 'detach' }); break;
      case 'bCenter': send({ t: 'act', a: 'center' }); break;
      case 'bUsUp': send({ t: 'act', a: 'usUp' }); break;
      case 'bUsDown': send({ t: 'act', a: 'usDown' }); break;
      case 'bUsFlat': send({ t: 'act', a: 'usFlat' }); break;
      case 'bUsSteep': send({ t: 'act', a: 'usSteep' }); break;
      case 'bUsOut': send({ t: 'act', a: 'usOut' }); buzz(10); break;
      case 'bUsWire': send({ t: 'act', a: 'usWire' }); break;
      case 'bUsSheath': send({ t: 'act', a: 'usSheath' }); break;
      case 'bCtStick': send({ t: 'act', a: 'ctStick' }); buzz(12); break;
      case 'bCtShot': send({ t: 'act', a: 'ctShot' }); break;
      case 'bCtBiopsy': send({ t: 'act', a: 'ctBiopsy' }); break;
      case 'bCtUp': send({ t: 'act', a: 'ctUp' }); break;
      case 'bCtDown': send({ t: 'act', a: 'ctDown' }); break;
      case 'bCtBack': send({ t: 'act', a: 'ctBack' }); break;
    }
    buzz(8);
  });
})();
