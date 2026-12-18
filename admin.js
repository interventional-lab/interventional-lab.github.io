// Verwaltung: Konten, Übungen, Benutzergruppen, Evaluation, Live-Übersicht. Eingebunden von der
// Station (als Fenster über dem Fallmenü) und von admin.html (eigene Seite, als App installierbar).
// Die Seite, die einbindet, reicht Anmeldung und Abmeldung herein (mount); alles andere steckt hier.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  // Modulkennung: der Teil vor dem „·“ – so passen Gruppen auch nach einer Umbenennung des Modultitels.
  const modKey = (m) => String(m || '').split('·')[0].trim().toLowerCase();
  // Diese Version des Workers braucht die Seite.
  const SERVER_V = 12;
  const MARKUP = `<div id="admin">
  <div class="card glass" id="adminCard">
    <div class="mhead"><svg class="ic"><use href="#ic-users"/></svg><b>Verwaltung</b><span style="flex:1;color:var(--dim);font-size:11px" id="adminWho"></span><button id="adminToStation">Zur Station</button><button id="adminLogout" title="Abmelden"><svg class="ic"><use href="#ic-logout"/></svg></button></div>
    <div id="adminNote" class="gatenote" style="display:none;position:static;margin:10px 20px 0"></div>
    <div class="atabs"><button class="on" data-atab="accounts">Konten</button><button data-atab="done">Übungen</button><button data-atab="logins">Anmeldungen</button><button data-atab="activity">Aktivität</button><button data-atab="comments">Kommentare</button><button data-atab="codes">Module und Benutzergruppen</button><button data-atab="survey">Evaluation</button><button data-atab="live">Live</button></div>
    <div class="mbody">
      <div class="apane on" data-apane="accounts">
        <div id="adminPending" class="acc"></div>
        <div class="acctools"><input id="accSearch" type="text" placeholder="Suchen: Name, E-Mail, Organisation" autocomplete="off" spellcheck="false"><span id="accCount"></span></div>
        <div id="accChips" class="accchips"></div>
        <div id="accGroupInfo" class="accinfo"></div>
        <div id="adminApproved" class="acc"></div>
        <div style="margin-top:20px;display:flex;gap:8px;align-items:center"><button id="adminClear" class="no">Alle Konten löschen</button><span style="font-size:11px;color:var(--dim)">entfernt alle Konten und Übungen; Gruppen und Codes bleiben</span><span id="adminClearState" style="font-size:11px;color:var(--ok)"></span></div>
      </div>
      <div class="apane" data-apane="done">
        <div class="s" style="color:var(--dim);margin-bottom:8px">Welche Übungen wer absolviert hat – je Person aufklappbar, mit Datum, Dauer, Durchleuchtung, Kontrastmittel und Komplikationen.</div>
        <div id="adminDone" class="acc"></div>
      </div>
      <div class="apane" data-apane="codes">
        <div class="s" style="color:var(--dim);margin-bottom:8px">Jede Benutzergruppe hat Zugang zu genau den Modulen, die bei ihr angehakt sind – alle anderen Module bleiben für ihre Mitglieder gesperrt. Jede Gruppe hat einen Zugangscode: Bei der Registrierung wählt man die Gruppe und gibt den Code ein; nachträglich geht es in den Einstellungen oder im Fallmenü. Der Zugang kann befristet und die Zahl der Konten begrenzt sein. In jeder Gruppe stehen ihre Mitglieder; von dort lassen sie sich aus der Gruppe nehmen.</div>
        <h4>NEUE BENUTZERGRUPPE</h4>
        <div class="codeform" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px">
          <input id="codeLabel" type="text" placeholder="Name der Benutzergruppe, z. B. Neuro-Kurs WS 26/27" style="flex:2;min-width:200px">
          <input id="codeCode" type="text" placeholder="Code (leer = zufällig)" style="flex:1;min-width:140px">
          <label style="display:flex;flex-direction:column;font-size:10px;color:var(--dim)">Höchstzahl Konten<input id="codeMax" type="number" min="0" placeholder="0 = unbegrenzt" style="width:150px"></label>
          <label style="display:flex;flex-direction:column;font-size:10px;color:var(--dim)">Zugang gültig bis<input id="codeExp" type="date" style="width:150px" disabled></label>
          <label class="ck" style="font-size:12px;align-self:flex-end;padding-bottom:6px"><input id="codeUnlimited" type="checkbox" checked> unbefristet</label>
          <label class="ck" style="font-size:12px;align-self:flex-end;padding-bottom:6px"><input id="codeSurvey" type="checkbox"> Evaluation nach erfolgreichem Fall</label>
        </div>
        <div id="codeModules" class="acc" style="margin-bottom:8px"></div>
        <div style="display:flex;gap:8px;align-items:center"><button class="primary" id="codeAdd">Gruppe mit Code anlegen</button><span id="codeState" style="font-size:11px;color:var(--dim)"></span></div>
        <h4 style="margin-top:16px">BENUTZERGRUPPEN UND CODES</h4>
        <div id="codeList" class="acc"></div>
        <div style="margin-top:12px"><button id="codeClear" class="no">Alle Benutzergruppen löschen</button></div>
      </div>
      <div class="apane" data-apane="access">
        <div class="s" style="color:var(--dim);margin-bottom:8px">Welche Fälle eine Organisation sieht. Ohne Auswahl sind alle Fälle frei; mit Auswahl nur die angehakten. Personen ohne Organisation (alte Namensliste) sehen alles.</div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px"><select id="accessOrg"></select><button id="accessAll">alle</button><button id="accessNone">keine</button><span id="accessState" style="font-size:11px;color:var(--dim)"></span></div>
        <div id="accessList" class="acc"></div>
      </div>
      <div class="apane" data-apane="survey">
        <div class="s" style="color:var(--dim);margin-bottom:8px">Nach jedem erfolgreich abgeschlossenen Fall fragt das Handy (oder die Bilanz an der Station) kurz nach einer Bewertung von 1 bis 5 – aber nur bei Mitgliedern einer Benutzergruppe, bei der die Evaluation eingeschaltet ist (unter „Module und Benutzergruppen“).</div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap"><select id="svGroup"><option value="">alle Gruppen</option></select><select id="svCase"><option value="">alle Fälle</option></select><button id="svCsv">Als CSV laden</button><button id="svClear" class="no">Alle Antworten löschen</button><span id="svState" style="font-size:11px;color:var(--dim)"></span></div>
        <div id="svSummary" class="svsum"></div>
        <h4 style="margin-top:16px">EINZELNE ANTWORTEN</h4>
        <div id="svList" class="acc"></div>
      </div>
      <div class="apane" data-apane="live">
        <div class="s" style="color:var(--dim);margin-bottom:8px">Wer gerade an einer Station angemeldet ist, welchen Fall er bearbeitet und welche Handys verbunden sind. Die Stationen melden sich bei jedem Wechsel und sonst alle paar Minuten; wer zehn Minuten nichts meldet, fällt heraus.</div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px"><button id="liveRefresh">Aktualisieren</button><span id="liveState" style="font-size:11px;color:var(--dim)"></span></div>
        <div id="liveList" class="acc"></div>
      </div>
      <div class="apane" data-apane="logins"><div id="adminLogins" class="logins"></div></div>
      <div class="apane" data-apane="activity"><div id="adminActivity" class="logins"></div></div>
      <div class="apane" data-apane="comments"><div id="adminComments" class="comments"></div></div>
      <div class="apane" data-apane="legacy">
        <div class="mside" style="flex:1">
          <h4>NAMEN OHNE REGISTRIERUNG</h4>
          <div class="s" style="color:var(--dim);margin-bottom:6px">Ein Name je Zeile. Diese Personen melden sich mit dem Namen und dem gemeinsamen Passwort an, ohne Registrierung.</div>
          <textarea id="adminUsers" spellcheck="false"></textarea>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px"><button class="primary" id="adminSave">Speichern</button><span id="adminSaved" style="font-size:11px;color:var(--ok)"></span></div>
        </div>
        <div class="mside" style="flex:1">
          <h4>ORGANISATIONEN</h4>
          <div class="s" style="color:var(--dim);margin-bottom:6px">Eine je Zeile. Stehen bei der Registrierung zur Auswahl; neu eingetragene kommen von selbst dazu.</div>
          <textarea id="adminOrgs" spellcheck="false"></textarea>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px"><button class="primary" id="adminOrgsSave">Speichern</button><span id="adminOrgsSaved" style="font-size:11px;color:var(--ok)"></span></div>
        </div>
      </div>
    </div>
  </div>
</div>
`;
  const api = { ADM: { accounts: [], done: {}, codes: [], modules: [] }, modKey, SERVER_V };
  let D = null;
  const EP = () => D.EP(), token = () => D.token(), userName = () => D.userName(), logout = () => D.logout();
  async function checkServerNote() {
    const el = $('adminNote'); if (!el || !EP()) return;
    let v = null; try { const r = await fetch(EP() + '/version?x=' + Date.now(), { cache: 'no-store' }); v = r.ok ? ((await r.json()).v || 0) : 0; } catch (e) {}
    const note = v !== null && v < SERVER_V ? `Anmeldeserver veraltet (Version ${v}, die Seite braucht ${SERVER_V}) – die aktuelle Datei worker/worker.js aus dem Repo mit „wrangler deploy“ hochladen` : '';
    el.textContent = note; el.style.display = note ? '' : 'none';
  }
  // deps: { EP, token, userName, logout, toStation, toStationLabel?, loadCatalog?, postCatalog? }
  api.mount = function (deps) {
    D = deps;
    if (!$('admin')) document.body.insertAdjacentHTML('beforeend', MARKUP);
    if (deps.toStationLabel) $('adminToStation').textContent = deps.toStationLabel;
      async function adminGet(path) { const r = await fetch(EP() + path + '?x=' + Date.now(), { headers: { 'x-token': token() }, cache: 'no-store' }); if (!r.ok) { const e = new Error((await r.json().catch(() => ({}))).error || 'Fehler'); e.status = r.status; throw e; } return r.json(); }
      const fmtT = (t) => { const d = new Date(t); return `${d.getDate()}.${d.getMonth() + 1}. ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
      // Kommentare: offene oben, erledigte darunter abgeblendet; je Kommentar „erledigt“ und „löschen“.
      // Kommentare: offen → annehmen oder ablehnen; angenommene lassen sich als Prompt kopieren (einzeln oder alle)
      // und nach der Umsetzung als erledigt markieren.
      let COMMENTS = [];
      const cstate = (c) => c.state || (c.done ? 'done' : 'open');
      const fmtDay = (t) => { const d = new Date(t); return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`; };
      function promptFor(list) {
        const lines = list.map((c, i) => `${i + 1}. ${c.caseTitle ? `Fall „${c.caseTitle}“${c.caseId ? ` (${c.caseId})` : ''}` : 'Allgemein'} · von ${c.name} am ${fmtDay(c.t)}:\n   „${c.text.trim().replace(/\n/g, '\n   ')}“`);
        return `Feedback aus Interventional Lab, vom Admin angenommen – bitte umsetzen:\n\n${lines.join('\n\n')}\n\nBitte jeden Punkt im Code umsetzen, im Browser am genannten Fall prüfen und veröffentlichen; danach kurz berichten, was sich geändert hat.`;
      }
      async function copyText(t, btn) {
        try { await navigator.clipboard.writeText(t); if (btn) { const o = btn.textContent; btn.textContent = 'kopiert'; setTimeout(() => { btn.textContent = o; }, 1500); } }
        catch (e) { window.prompt('Zum Kopieren markieren:', t); }
      }
      function renderComments(cs) {
        COMMENTS = cs;
        const key = (c) => `${c.t}|${c.name}`;
        const by = (st) => cs.filter(c => cstate(c) === st).slice().reverse();
        const open = by('open'), acc = by('accepted'), dec = by('declined'), done = by('done');
        const stLabel = { accepted: 'angenommen', declined: 'abgelehnt', done: 'erledigt' };
        const item = (c) => { const st = cstate(c); const k = esc(key(c));
          const acts = st === 'open' ? `<button class="ok" data-cst="${k}" data-v="accepted">annehmen</button><button class="no" data-cst="${k}" data-v="declined">ablehnen</button>`
            : st === 'accepted' ? `<button class="ok" data-cprompt="${k}">Prompt kopieren</button><button data-cst="${k}" data-v="done">erledigt</button><button data-cst="${k}" data-v="open">wieder öffnen</button>`
            : `<button data-cst="${k}" data-v="open">wieder öffnen</button>`;
          return `<div class="c${st === 'open' ? '' : ' done'}"><div class="m"><b style="color:var(--fg)">${esc(c.name)}</b> · ${esc(c.caseTitle || 'Allgemein')}${c.caseId ? ` <span style="opacity:.6">${esc(c.caseId)}</span>` : ''} · ${fmtT(c.t)}${st !== 'open' && c.stateAt ? ` · ${stLabel[st]} ${fmtT(c.stateAt)}` : ''}</div><div class="tx">${esc(c.text).replace(/\n/g, '<br>')}</div>
          <div class="ca">${acts}<button class="no" data-cdel="${k}">löschen</button></div></div>`; };
        const sect = (title, list) => list.length ? `<div class="chead" style="margin-top:12px">${title} · ${list.length}</div>` + list.map(item).join('') : '';
        $('adminComments').innerHTML = cs.length
          ? `<div class="chead">${open.length} offen · ${acc.length} angenommen · ${dec.length} abgelehnt · ${done.length} erledigt${acc.length ? ` <button id="adminPromptAll" class="ok" style="margin-left:10px">Alle angenommenen als Prompt kopieren</button>` : ''}</div>` + open.map(item).join('') + sect('ANGENOMMEN', acc) + sect('ABGELEHNT', dec) + sect('ERLEDIGT', done)
          : '<span style="color:var(--dim)">noch keine Kommentare</span>';
      }
      $('adminComments').addEventListener('click', async (e) => {
        const pa = e.target.closest('#adminPromptAll'); if (pa) { copyText(promptFor(COMMENTS.filter(c => cstate(c) === 'accepted').slice().reverse()), pa); return; }
        const pb = e.target.closest('button[data-cprompt]'); if (pb) { const c = COMMENTS.find(c => `${c.t}|${c.name}` === pb.dataset.cprompt); if (c) copyText(promptFor([c]), pb); return; }
        const b = e.target.closest('button[data-cst], button[data-cdel]'); if (!b) return;
        if (b.dataset.cdel && !confirm('Kommentar endgültig löschen?')) return;
        b.disabled = true;
        try { renderComments(await adminPut('/admin/comments', b.dataset.cdel ? { key: b.dataset.cdel, remove: true } : { key: b.dataset.cst, state: b.dataset.v })); }
        catch (err) { b.disabled = false; alert(err.message); }
      });
      const adminPut = async (path, body) => { const r = await fetch(EP() + path, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Fehler'); return j; };
      document.querySelectorAll('#adminCard .atabs button').forEach(b => b.addEventListener('click', () => { document.querySelectorAll('#adminCard .atabs button').forEach(x => x.classList.toggle('on', x === b)); document.querySelectorAll('#adminCard .apane').forEach(p => p.classList.toggle('on', p.dataset.apane === b.dataset.atab)); }));
      const fmtD = (t) => { const d = new Date(t); return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`; };
      const ADM = api.ADM;
      // Ein Konto aus einer Benutzergruppe nehmen (Konto bleibt, verliert nur die Module der Gruppe)
      async function kickMember(b) {
        if (!confirm(`${b.dataset.name} aus der Gruppe „${b.dataset.grp}“ entfernen? Das Konto bleibt bestehen.`)) return;
        try { const j = await adminPut('/admin/accounts', { email: b.dataset.kick, leaveGroup: b.dataset.grp }); ADM.accounts = j.accounts || ADM.accounts;
          for (const c of ADM.codes || []) c.uses = ADM.accounts.filter(a => (a.groups || []).some(g => g.toLowerCase() === c.label.toLowerCase())).length;
          renderCodes(); renderAccounts(); } catch (err) { alert(err.message); }
      }
      // ---------- Konten: eine durchsuchbare Liste, nach Benutzergruppe filterbar, mit Nutzung je Person ----------
      const AV = { q: '', g: '*', sort: 'last', dir: -1, open: '' };
      const sameG = (x, y) => String(x).toLowerCase() === String(y).toLowerCase();
      const fullOf = (a) => `${a.first} ${a.last}`.trim();
      // Nutzung aus Übungen, Anmeldungen und Aktivität (die beiden Listen kennen nur den Namen)
      function usageMap() {
        const byName = {};
        const touch = (name, t, login) => { const k = String(name || '').toLowerCase(); if (!k) return; const u = byName[k] || (byName[k] = { last: 0, logins: 0 }); if (t > u.last) u.last = t; if (login) u.logins++; };
        for (const r of ADM.logins || []) touch(r.name, r.t, r.role !== 'controller');
        for (const r of ADM.activity || []) touch(r.name, r.t, false);
        const out = {};
        for (const a of ADM.accounts) { const d = ADM.done[a.email.toLowerCase()] || [], n = byName[fullOf(a).toLowerCase()] || { last: 0, logins: 0 };
          out[a.email] = { done: d.length, time: d.reduce((x, r) => x + (+r.caseTime || 0), 0), logins: n.logins, last: Math.max(n.last, ...d.map(r => r.t || 0), 0) }; }
        return out;
      }
      const ago = (t) => { if (!t) return 'noch nie'; const d = Math.floor((Date.now() - t) / 864e5); return d < 1 ? 'heute' : d < 2 ? 'gestern' : d < 31 ? `vor ${d} Tagen` : fmtD(t); };
      const hrs = (s) => s < 60 ? '–' : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1).replace('.', ',')} h`;
      function renderAccounts() {
        const U = usageMap(), by = (st) => ADM.accounts.filter(a => a.status === st);
        const pend = by('pending'), ok = by('approved'), decl = by('declined');
        $('adminPending').innerHTML = pend.length ? `<h4>ANFRAGEN · ${pend.length}</h4>` + pend.map(a => `<div class="row2"><div class="who"><b>${esc(fullOf(a))}</b><span>${esc(a.email)}${(a.groups || []).length ? ' · ' + esc(a.groups.join(', ')) : ''} · ${fmtT(a.t)}</span></div><button class="ok" data-acc="${esc(a.email)}" data-st="approved">Freischalten</button><button class="no" data-acc="${esc(a.email)}" data-st="declined">Ablehnen</button></div>`).join('') : '';
        const labels = (ADM.codes || []).map(c => c.label);
        for (const a of ok) for (const g of a.groups || []) if (!labels.some(l => sameG(l, g))) labels.push(g);
        const member = (a, g) => (a.groups || []).some(x => sameG(x, g));
        const none = ok.filter(a => !(a.groups || []).length);
        if (AV.g !== '*' && AV.g !== '-' && AV.g !== '!' && !labels.some(l => sameG(l, AV.g))) AV.g = '*';
        const chip = (id, label, n) => `<button class="${AV.g === id ? 'on' : ''}" data-g="${esc(id)}">${esc(label)} <i>${n}</i></button>`;
        $('accChips').innerHTML = chip('*', 'Alle', ok.length) + labels.map(g => chip(g, g, ok.filter(a => member(a, g)).length)).join('') + (none.length ? chip('-', 'Ohne Gruppe', none.length) : '') + (decl.length ? chip('!', 'Abgelehnt', decl.length) : '');
        const week = ok.filter(a => Date.now() - U[a.email].last < 7 * 864e5).length;
        // Kopf zur gewählten Gruppe: ihre Module gelten für alle Mitglieder von selbst
        const code = (ADM.codes || []).find(c => sameG(c.label, AV.g));
        $('accGroupInfo').innerHTML = AV.g === '*' || AV.g === '!' ? '' : AV.g === '-' ? 'Konten ohne Benutzergruppe sehen nur Module, die ihnen einzeln freigegeben sind.'
          : code ? `<b>${esc(code.label)}</b> · Code ${esc(code.code || '')} · Module der Gruppe (gelten für alle Mitglieder automatisch): ${(code.modules || []).map(m => `<span class="mtag">${esc(m)}</span>`).join('') || 'keine'}` : `<b>${esc(AV.g)}</b> · diese Gruppe gibt es nicht mehr – ihre Mitglieder sehen darüber keine Module.`;
        const q = AV.q.trim().toLowerCase();
        let list = AV.g === '!' ? decl : AV.g === '-' ? none : AV.g === '*' ? ok : ok.filter(a => member(a, AV.g));
        if (q) list = list.filter(a => `${fullOf(a)} ${a.email} ${a.org || ''} ${(a.groups || []).join(' ')}`.toLowerCase().includes(q));
        const val = { name: a => `${a.last} ${a.first}`.toLowerCase(), groups: a => (a.groups || []).join(',').toLowerCase(), done: a => U[a.email].done, time: a => U[a.email].time, last: a => U[a.email].last };
        const v = val[AV.sort] || val.last;
        list = list.slice().sort((x, y) => { const p = v(x), r = v(y); return (p < r ? -1 : p > r ? 1 : 0) * AV.dir || fullOf(x).localeCompare(fullOf(y)); });
        $('accCount').textContent = `${list.length} von ${ok.length} Konten · ${week} in den letzten 7 Tagen aktiv`;
        const th = (k, label, cls = '') => `<button class="th ${cls}${AV.sort === k ? ' on' : ''}" data-sort="${k}">${label}${AV.sort === k ? (AV.dir > 0 ? ' ↑' : ' ↓') : ''}</button>`;
        // Freigaben: Module der Gruppen sind fest angehakt, eigene Haken geben zusätzliche Module nur für diese Person frei
        const detail = (a) => { const u = U[a.email];
          const mods = (ADM.modules || []).map(m => { const via = (a.groups || []).filter(g => { const c = (ADM.codes || []).find(x => sameG(x.label, g)); return c && (c.modules || []).some(x => modKey(x) === modKey(m)); });
            const own = (a.modules || []).some(x => modKey(x) === modKey(m));
            return `<label class="ck${via.length ? ' via' : ''}"><input type="checkbox" data-grant="${esc(m)}" ${via.length || own ? 'checked' : ''} ${via.length ? 'disabled' : ''}> ${esc(m)}${via.length ? ` <span class="cnt">· über ${esc(via.join(', '))}</span>` : own ? ' <span class="cnt">· einzeln freigegeben</span>' : ''}</label>`; }).join('') || '<div class="empty">Die Fallliste fehlt noch – einmal die Station starten.</div>';
          return `<div class="accdet" data-for="${esc(a.email)}"><div class="meta">${a.org ? esc(a.org) + ' · ' : ''}registriert ${fmtD(a.t)} · ${u.logins} ${u.logins === 1 ? 'Anmeldung' : 'Anmeldungen'} · ${u.done} ${u.done === 1 ? 'Übung' : 'Übungen'} · Übungszeit ${hrs(u.time)}</div>`
            + (a.status === 'declined' ? `<div class="btns"><button class="ok" data-acc="${esc(a.email)}" data-st="approved">Doch freischalten</button><button data-acc="${esc(a.email)}" data-st="removed">Löschen</button></div>`
              : `<div class="mod2">MODULE</div><div class="hint">Angehakt und grau: kommt über die Benutzergruppe. Ein eigener Haken gibt ein weiteres Modul nur für diese Person frei.</div><div class="accmods" data-for="${esc(a.email)}">${mods}</div>
                 <div class="btns">${(a.groups || []).map(g => `<button data-kick="${esc(a.email)}" data-grp="${esc(g)}" data-name="${esc(fullOf(a))}">Aus „${esc(g)}“ entfernen</button>`).join('')}<button class="no" data-acc="${esc(a.email)}" data-st="removed">Konto entfernen</button></div>`) + '</div>'; };
        const row = (a) => { const u = U[a.email], open = AV.open === a.email, extra = (a.modules || []).length;
          return `<div class="accrow${open ? ' open' : ''}" data-row="${esc(a.email)}"><div class="who"><b>${esc(fullOf(a))}</b><span>${esc(a.email)}</span></div><div class="gs">${(a.groups || []).map(g => `<span class="mtag">${esc(g)}</span>`).join('') || '<span class="cnt">–</span>'}${extra ? `<span class="mtag plus">+${extra}</span>` : ''}</div><div class="num">${u.done || '–'}</div><div class="num">${hrs(u.time)}</div><div class="num${Date.now() - u.last < 7 * 864e5 ? ' act' : ''}">${ago(u.last)}</div></div>` + (open ? detail(a) : ''); };
        $('adminApproved').innerHTML = `<div class="acchead">${th('name', 'Name')}${th('groups', 'Gruppen')}${th('done', 'Übungen', 'num')}${th('time', 'Übungszeit', 'num')}${th('last', 'Zuletzt aktiv', 'num')}</div>` + (list.map(row).join('') || `<div class="empty">${q ? 'kein Treffer' : 'noch niemand freigeschaltet'}</div>`);
      }
      function wireAccounts() {
        $('accSearch').addEventListener('input', () => { AV.q = $('accSearch').value; renderAccounts(); });
        $('accChips').addEventListener('click', (e) => { const b = e.target.closest('button[data-g]'); if (!b) return; AV.g = b.dataset.g; AV.open = ''; renderAccounts(); });
        $('adminApproved').addEventListener('click', (e) => {
          const s = e.target.closest('button[data-sort]'); if (s) { if (AV.sort === s.dataset.sort) AV.dir = -AV.dir; else { AV.sort = s.dataset.sort; AV.dir = s.dataset.sort === 'name' || s.dataset.sort === 'groups' ? 1 : -1; } renderAccounts(); return; }
          const k = e.target.closest('button[data-kick]'); if (k) { kickMember(k); return; }
          const r = e.target.closest('.accrow'); if (r) { AV.open = AV.open === r.dataset.row ? '' : r.dataset.row; renderAccounts(); } });
        $('adminApproved').addEventListener('change', async (e) => { const d = e.target.closest('.accmods'); if (!d) return;
          const modules = [...d.querySelectorAll('input[data-grant]:checked:not(:disabled)')].map(x => x.dataset.grant);
          try { const j = await adminPut('/admin/accounts', { email: d.dataset.for, modules }); ADM.accounts = j.accounts || ADM.accounts; renderAccounts(); } catch (err) { alert(err.message); } });
      }
      function renderCodes() {
        // Jedes Modul der aktuellen Fallliste genau einmal; Haken = die Gruppe hat Zugang.
        const mods = [...new Set(ADM.modules || [])];
        const keepChecked = new Set([...document.querySelectorAll('#codeModules input[data-cmod]:checked')].map(x => x.dataset.cmod));
        $('codeModules').innerHTML = mods.length ? mods.map(m => `<label class="ck"><input type="checkbox" data-cmod="${esc(m)}" ${keepChecked.has(m) ? 'checked' : ''}> ${esc(m)}</label>`).join('') : '<div class="empty">Die Fallliste fehlt noch – einmal die Station starten, dann meldet sie die Module.</div>';
        const list = ADM.codes || [];
        const dateVal = (t) => t ? new Date(t).toISOString().slice(0, 10) : '';
        // Mitglieder einer Gruppe: Name, E-Mail, Übungen – und ein Knopf, um sie aus der Gruppe zu nehmen.
        const membersOf = (c) => { const list = (ADM.accounts || []).filter(a => (a.groups || []).some(g => g.toLowerCase() === (c.label || '').toLowerCase()));
          return `<div class="members"><h5>MITGLIEDER · ${list.length}</h5>` + (list.length ? list.map(a => { const n = (ADM.done[a.email.toLowerCase()] || []).length; return `<div class="row2"><div class="who"><b>${esc(a.first)} ${esc(a.last)}</b><span>${esc(a.email)} · ${a.status === 'approved' ? n + ' Übung' + (n === 1 ? '' : 'en') : (a.status === 'pending' ? 'wartet auf Freischaltung' : 'abgelehnt')}</span></div><button data-kick="${esc(a.email)}" data-grp="${esc(c.label)}" data-name="${esc(a.first + ' ' + a.last)}">Aus der Gruppe entfernen</button></div>`; }).join('') : '<div class="empty">noch keine Mitglieder</div>') + '</div>'; };
        $('codeList').innerHTML = list.length ? list.slice().reverse().map(c => `<details class="grp"><summary><div class="who"><b>${esc(c.label || '')} <code>${esc(c.code)}</code></b><span>${esc((c.modules || []).join(', ') || 'kein Modul')} · ${c.uses || 0}${c.max ? ' von ' + c.max : ''} Konten ${c.survey ? "· Evaluation an " : ""}· Zugang ${c.expires ? 'bis ' + fmtD(c.expires) : 'unbefristet'}</span></div></summary>
          <form class="grpform" data-grp="${esc(c.code)}">
            <label>Name der Benutzergruppe<input name="label" type="text" value="${esc(c.label || '')}"></label>
            <label>Zugangscode<input name="code" type="text" value="${esc(c.code)}"></label>
            <label>Zugang gültig bis<input name="expires" type="date" value="${dateVal(c.expires)}" ${c.expires ? '' : 'disabled'}></label>
            <label class="ck"><input type="checkbox" name="unlimited" ${c.expires ? '' : 'checked'}> unbefristet</label>
            <label>Höchstzahl Konten (0 = unbegrenzt)<input name="max" type="number" min="0" value="${c.max || 0}"></label>
            <label class="ck"><input type="checkbox" name="survey" ${c.survey ? 'checked' : ''}> Evaluation nach erfolgreichem Fall</label>
            <div class="mods">${mods.map(m => `<label class="ck"><input type="checkbox" name="mod" value="${esc(m)}" ${(c.modules || []).some(x => modKey(x) === modKey(m)) ? 'checked' : ''}> ${esc(m)}</label>`).join('')}</div>
            <div class="row" style="gap:8px"><button class="primary" type="submit">Speichern</button><button type="button" data-delcode="${esc(c.code)}">Gruppe löschen</button><span class="state" style="font-size:11px;color:var(--dim)"></span></div>
          </form>${membersOf(c)}</details>`).join('') : '<div class="empty">noch keine Benutzergruppen</div>';
        document.querySelectorAll('#codeList button[data-kick]').forEach(b => b.addEventListener('click', () => kickMember(b)));
        document.querySelectorAll('#codeList form.grpform').forEach(f => { f.elements.unlimited.addEventListener('change', () => { f.elements.expires.disabled = f.elements.unlimited.checked; if (f.elements.unlimited.checked) f.elements.expires.value = ''; });
          f.addEventListener('submit', async (ev) => { ev.preventDefault(); const st = f.querySelector('.state'); st.textContent = '…';
          const unlimited = f.elements.unlimited.checked || !f.elements.expires.value;
          const upd = { code: f.dataset.grp, newCode: f.elements.code.value.trim(), label: f.elements.label.value.trim(), modules: [...f.querySelectorAll('input[name=mod]:checked')].map(x => x.value), expires: unlimited ? 0 : new Date(f.elements.expires.value + 'T23:59:59').getTime(), max: +f.elements.max.value || 0, survey: f.elements.survey.checked };
          try { const j = await adminPut('/admin/codes', { update: upd }); ADM.codes = j.codes || []; renderCodes(); $('codeState').textContent = 'Gruppe gespeichert.'; } catch (err) { st.textContent = err.message; } }); });
      }
      $('adminClear').addEventListener('click', async () => { if (!confirm('Wirklich alle Konten und Übungen löschen?')) return; if (prompt('Zur Sicherheit LÖSCHEN eintippen:') !== 'LÖSCHEN') return; try { const j = await adminPut('/admin/accounts', { clear: true }); ADM.accounts = j.accounts || []; ADM.done = {}; renderAccounts(); renderDone(); $('adminClearState').textContent = 'Alle Konten gelöscht.'; } catch (err) { $('adminClearState').textContent = 'Fehler: ' + err.message + ' – Worker auf dem neuesten Stand?'; } });
      $('codeClear').addEventListener('click', async () => { if (!confirm('Wirklich alle Benutzergruppen löschen? Die Mitglieder verlieren die Module dieser Gruppen.')) return; try { const j = await adminPut('/admin/codes', { clearAll: true }); ADM.codes = j.codes || []; renderCodes(); $('codeState').textContent = 'Alle Benutzergruppen gelöscht.'; } catch (err) { $('codeState').textContent = err.message; } });
      $('codeUnlimited').addEventListener('change', () => { $('codeExp').disabled = $('codeUnlimited').checked; if ($('codeUnlimited').checked) $('codeExp').value = ''; });
      $('codeAdd').addEventListener('click', async () => {
        const modules = [...document.querySelectorAll('#codeModules input[data-cmod]:checked')].map(x => x.dataset.cmod);
        if (!$('codeLabel').value.trim()) { $('codeState').textContent = 'Der Gruppe einen Namen geben'; return; }
        const exp = (!$('codeUnlimited').checked && $('codeExp').value) ? new Date($('codeExp').value + 'T23:59:59').getTime() : 0;
        try { const j = await adminPut('/admin/codes', { add: { code: $('codeCode').value.trim(), label: $('codeLabel').value.trim(), modules, max: +$('codeMax').value || 0, expires: exp, survey: $('codeSurvey').checked } }); ADM.codes = j.codes || []; $('codeCode').value = ''; $('codeState').textContent = 'Code angelegt: ' + (ADM.codes.at(-1) || {}).code; renderCodes(); }
        catch (err) { $('codeState').textContent = err.message; }
      });
      $('codeList').addEventListener('click', async (e) => { const b = e.target.closest('button[data-delcode]'); if (!b) return; if (!confirm(`Benutzergruppe ${b.dataset.delcode} löschen? Die Mitglieder verlieren die Module dieser Gruppe.`)) return; try { const j = await adminPut('/admin/codes', { remove: b.dataset.delcode }); ADM.codes = j.codes || []; renderCodes(); } catch (err) { $('codeState').textContent = err.message; } });
      function renderDone() {
        const who = (key) => { const a = ADM.accounts.find(x => x.email.toLowerCase() === key); return a ? { name: `${a.first} ${a.last}`, org: a.org || '' } : { name: key.replace(/^name:/, ''), org: '' }; };
        const keys = Object.keys(ADM.done).sort((p, q) => (ADM.done[q].at(-1) || {}).t - (ADM.done[p].at(-1) || {}).t);
        const catMods = [...new Set((ADM.catalog || []).map(c => c.module || c.domain))];
        $('adminDone').innerHTML = keys.map(k => { const rows = ADM.done[k], w = who(k); const cases = new Set(rows.map(r => r.caseId)).size; const did = new Set(rows.map(r => r.caseId));
          const bars = catMods.map(m => { const inMod = (ADM.catalog || []).filter(c => (c.module || c.domain) === m), nm = inMod.filter(c => did.has(c.id)).length; return `<div class="pmod"><span>${esc(m.replace(/^DeGIR(\/DGNR)? /, ''))}</span><span class="mbar big"><i style="width:${inMod.length ? nm / inMod.length * 100 : 0}%"></i></span><span class="cnt">${nm} / ${inMod.length}</span></div>`; }).join('');
          return `<details><summary><div class="n"><b>${esc(w.name)}</b> <span class="cnt">${esc(w.org)}</span></div><span class="cnt">${cases} Fälle · ${rows.length} Durchgänge · zuletzt ${fmtD(rows.at(-1).t)}</span></summary><div class="pmods">${bars}</div><div class="ex"><span class="hd">FALL</span><span class="hd">DATUM</span><span class="hd">DAUER</span><span class="hd">DL</span><span class="hd">KM</span><span class="hd">KOMPL.</span>${rows.slice().reverse().map(r => `<b>${esc(r.caseTitle || r.caseId)}</b><span>${fmtT(r.t)}</span><span>${fmt(r.caseTime)}</span><span>${fmt(r.fluoro)}</span><span>${Math.round(r.km)} ml</span><span class="${r.dangers ? 'bad' : ''}">${r.dangers}</span>`).join('')}</div></details>`; }).join('') || '<div class="empty">noch keine absolvierten Übungen</div>';
      }
      function renderAccess() {
        const orgsAll = [...new Set((ADM.orgs || []).concat(ADM.accounts.map(a => a.org)).filter(Boolean))];
        const sel = $('accessOrg'); const cur = sel.value; sel.innerHTML = orgsAll.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join(''); if (cur) sel.value = cur;
        const org = sel.value; const list = org ? ADM.access[org.toLowerCase()] : undefined;
        if (!ADM.catalog.length) { $('accessList').innerHTML = '<div class="empty">Die Fallliste fehlt noch – einmal die Station starten, dann meldet sie die Fälle.</div>'; return; }
        $('accessState').textContent = !org ? '' : (Array.isArray(list) ? `${list.length} von ${ADM.catalog.length} Fällen frei` : 'alle Fälle frei (keine Einschränkung)');
        const mods = [...new Set(ADM.catalog.map(c => c.module || c.domain))];
        $('accessList').innerHTML = mods.map(m => `<div class="mod2">${esc(m)}</div>` + ADM.catalog.filter(c => (c.module || c.domain) === m).map(c => `<label class="ck"><input type="checkbox" data-case="${esc(c.id)}" ${!Array.isArray(list) || list.includes(c.id) ? 'checked' : ''}> ${esc(c.title)}</label>`).join('')).join('');
      }
      async function saveAccess(cases) {
        const org = $('accessOrg').value; if (!org) return;
        try { const j = await adminPut('/admin/access', { org, cases }); ADM.access = j.access; renderAccess(); } catch (e) { $('accessState').textContent = e.message; }
      }
      $('accessOrg').addEventListener('change', renderAccess);
      $('accessAll').onclick = () => saveAccess(null);
      $('accessNone').onclick = () => saveAccess([]);
      $('accessList').addEventListener('change', () => { const all = [...document.querySelectorAll('#accessList input[data-case]')]; const on = all.filter(i => i.checked).map(i => i.dataset.case); saveAccess(on.length === all.length ? null : on); });
      wireAccounts();
      document.getElementById('admin').addEventListener('click', async (e) => {
        const b = e.target.closest('button[data-acc]'); if (!b) return;
        if (b.dataset.st === 'removed' && !confirm('Konto wirklich entfernen?')) return;
        try { const j = await adminPut('/admin/accounts', { email: b.dataset.acc, status: b.dataset.st }); ADM.accounts = j.accounts; renderAccounts(); } catch (err) { alert(err.message); }
      });
      $('adminOrgsSave').onclick = async () => {
        try { const j = await adminPut('/admin/orgs', { orgs: $('adminOrgs').value.split('\n').map(s => s.trim()).filter(Boolean) }); $('adminOrgs').value = j.orgs.join('\n'); $('adminOrgsSaved').textContent = 'gespeichert'; setTimeout(() => { $('adminOrgsSaved').textContent = ''; }, 3000); }
        catch (e) { $('adminOrgsSaved').textContent = e.message; }
      };
      async function openAdmin() {
        $('admin').classList.add('on'); $('adminWho').textContent = userName(); checkServerNote();
        try { const a = await adminGet('/admin/accounts'); ADM.accounts = a.accounts || []; $('adminOrgs').value = (a.orgs || []).join('\n'); $('adminUsers').value = (a.users || []).join('\n'); }
        catch (e) {
          // Die Sitzung gilt beim Worker nicht mehr als Admin (etwa nach einem Worker-Wechsel): neu anmelden.
          if (e.status === 401 || e.status === 403) { alert('Die Anmeldung ist nicht mehr gültig – bitte als Admin neu anmelden.'); logout(); return; }
          ADM.accounts = []; $('adminPending').innerHTML = `<div class="empty">${esc(e.message)} – Worker aktualisieren?</div>`;
        }
        try { ADM.done = await adminGet('/admin/done'); } catch (e) { ADM.done = {}; }
        try { const a = await adminGet('/admin/access'); ADM.access = a.access || {}; ADM.catalog = a.catalog || []; ADM.orgs = a.orgs || []; } catch (e) { ADM.access = {}; ADM.catalog = []; ADM.orgs = []; }
        try { const c = await adminGet('/admin/codes'); ADM.codes = c.codes || []; ADM.modules = c.modules || []; } catch (e) { ADM.codes = []; ADM.modules = []; }
        renderAccounts(); renderDone(); renderAccess(); renderCodes();
        // Fehlt die Modulliste (Worker kennt die Fallliste noch nicht), lädt die Verwaltung die Engine
        // selbst, meldet die Fälle und holt die Liste erneut.
        if (!ADM.modules.length || !ADM.catalog.length) {
          $('codeModules').innerHTML = '<div class="empty">Fallliste wird geladen …</div>';
          try { if (!D.loadCatalog) throw new Error('einmal eine Station öffnen – sie meldet dann die Fallliste'); await D.loadCatalog(); await D.postCatalog(true); const c = await adminGet('/admin/codes'); ADM.codes = c.codes || []; ADM.modules = c.modules || []; const a = await adminGet('/admin/access'); ADM.catalog = a.catalog || []; renderCodes(); renderAccess(); renderDone(); }
          catch (e) { $('codeModules').innerHTML = `<div class="empty">Fallliste konnte nicht geladen werden: ${esc(e.message)}</div>`; }
        }
        try {
          const rows = await adminGet('/admin/logins'); ADM.logins = rows; renderAccounts();
          $('adminLogins').innerHTML = rows.length ? `<div class="chead">${rows.length} Anmeldungen gespeichert · die letzten 500</div>` + rows.slice(-500).reverse().map(r => `<div><b>${esc(r.name)}</b> <span class="r">${r.role === 'controller' ? 'Handy' : (r.role === 'admin' ? 'Admin' : 'Station')} · ${fmtT(r.t)}</span></div>`).join('') : '<span style="color:var(--dim)">noch keine Anmeldungen</span>';
        } catch (e) { $('adminLogins').innerHTML = `<span style="color:var(--dim)">${esc(e.message)}</span>`; }
        try {
          const act = await adminGet('/admin/activity'); ADM.activity = act; renderAccounts();
          const evName = (r) => r.ev === 'start' ? 'Fall gestartet' : r.ev === 'end' ? `Fall beendet${r.result ? ' – ' + esc(r.result) : ''}${r.dur ? ' · ' + Math.round(r.dur / 60) + ' min' : ''}` : r.ev === '3d' ? '3D-Rotation' : esc(r.ev);
          $('adminActivity').innerHTML = act.length ? `<div class="chead">${act.length} Ereignisse gespeichert · die letzten 500</div>` + act.slice(-500).reverse().map(r => `<div><b>${esc(r.name)}</b> <span class="r">${evName(r)} · ${esc(r.caseTitle || r.caseId || '')}${r.difficulty ? ' · ' + esc(r.difficulty) : ''} · ${fmtT(r.t)}</span></div>`).join('') : '<span style="color:var(--dim)">noch keine Aktivität</span>';
        } catch (e) { $('adminActivity').innerHTML = `<span style="color:var(--dim)">${esc(e.message)} – Worker aktualisieren?</span>`; }
        try {
          renderComments(await adminGet('/admin/comments'));
        } catch (e) { $('adminComments').innerHTML = `<span style="color:var(--dim)">${esc(e.message)}</span>`; }
        try { const j = await adminGet('/admin/surveys'); ADM.surveys = j.rows || []; ADM.surveyQ = j.questions || []; ADM.kursQ = j.kurs || []; } catch (e) { ADM.surveys = []; ADM.surveyQ = []; $('svState').textContent = e.message + ' – Worker aktualisieren?'; }
        renderSurveys(); loadPresence();
      }
      // ---------- Live: wer ist gerade angemeldet und an welchem Fall ----------
      async function loadPresence() {
        try { const rows = await adminGet('/admin/presence'); ADM.presence = Array.isArray(rows) ? rows : []; $('liveState').textContent = 'Stand ' + fmtT(Date.now()); }
        catch (e) { ADM.presence = []; $('liveState').textContent = e.message + ' – Worker aktualisieren?'; }
        const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'gerade eben' : 'vor ' + m + ' min'; };
        const dur = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
        const rows = ADM.presence;
        $('liveList').innerHTML = rows.length ? rows.map(r => `<div class="row2"><div class="who"><b>${esc(r.name)}</b><span>${esc(r.email || '')}</span></div>
          <div class="who" style="flex:2"><b>${r.state === 'case' ? esc(r.caseTitle || r.caseId) : '<span style="color:var(--dim)">im Fallmenü</span>'}</b><span>${r.state === 'case' ? esc(r.module || '') + ' · seit ' + dur(r.since) : ''}</span></div>
          <div class="who"><b>${(r.phones || []).length ? (r.phones || []).length + ' Handy' + ((r.phones || []).length === 1 ? '' : 's') : '–'}</b><span>${esc((r.phones || []).join(', '))}</span></div>
          <span class="cnt">${ago(r.t)}</span></div>`).join('') : '<div class="empty">gerade niemand angemeldet</div>';
      }
      $('liveRefresh').addEventListener('click', loadPresence);
      document.querySelector('#adminCard .atabs button[data-atab="live"]').addEventListener('click', loadPresence);
      setInterval(() => { const pane = document.querySelector('#adminCard .apane[data-apane="live"]'); if ($('admin').classList.contains('on') && pane && pane.classList.contains('on')) loadPresence(); }, 30000);
      // ---------- Evaluation: Mittelwerte je Frage, je Fall und die einzelnen Antworten ----------
      function svRows() { const g = $('svGroup').value, c = $('svCase').value; return (ADM.surveys || []).filter(r => (!g || (r.groups || []).includes(g)) && (!c || r.caseId === c)); }
      function renderSurveys() {
        const all = ADM.surveys || []; let Q = ADM.surveyQ || [];
        const fill = (sel, opts, first) => { const cur = sel.value; sel.innerHTML = `<option value="">${first}</option>` + opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join(''); if (opts.some(o => o[0] === cur)) sel.value = cur; };
        fill($('svGroup'), [...new Set(all.flatMap(r => r.groups || []))].sort().map(g => [g, g]), 'alle Gruppen');
        const cases = new Map(); all.forEach(r => cases.set(r.caseId, r.caseTitle || r.caseId)); fill($('svCase'), [...cases].sort((a, b) => a[1].localeCompare(b[1])), 'alle Fälle');
        const rows = svRows();
        const mean = (rs, k) => { const v = rs.map(r => (r.answers || {})[k]).filter(x => x >= 1); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
        const bar = (m) => m == null ? '<span class="cnt">–</span>' : `<span class="mbar big"><i style="width:${(m - 1) / 4 * 100}%"></i></span><b>${m.toFixed(1).replace('.', ',')}</b>`;
        $('svState').textContent = all.length ? `${rows.length} von ${all.length} Antworten` : '';
        if (!rows.length) { $('svSummary').innerHTML = '<div class="empty">noch keine Antworten</div>'; $('svList').innerHTML = ''; return; }
        // Kursbewertung (Lehre): eigene Fragen, ausgewertet je Referentin/Referent (= Konto der Station) und je Termin
        const KQ = ADM.kursQ || [], kr = rows.filter(r => r.kind === 'kurs'); let kursHtml = '';
        if (kr.length && KQ.length) { const day = (t) => new Date(t).toLocaleDateString('de-DE'), tot = (rs) => { const v = KQ.map(q => mean(rs, q.key)).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }, f1 = (m) => m == null ? '–' : m.toFixed(1).replace('.', ',');
          const by = new Map(); kr.forEach(r => { const k = (r.station || r.name || '?'); if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
          const line = (label, rs, sub) => `<div${sub ? ' style="color:var(--dim);padding-left:14px"' : ''}>${esc(label)}</div><div>${rs.length}</div>${KQ.map(q => `<div>${f1(mean(rs, q.key))}</div>`).join('')}<div><b>${f1(tot(rs))}</b></div>`;
          kursHtml = `<h4>KURSBEWERTUNG · JE REFERENT/IN</h4><div class="svgrid">${KQ.map(q => `<div class="svline"><span>${esc(q.text)}</span>${bar(mean(kr, q.key))}</div>`).join('')}</div>
            <div class="svtab kurs" style="margin-top:10px"><div class="hd">REFERENT/IN · TERMIN</div><div class="hd">N</div>${KQ.map(q => `<div class="hd" title="${esc(q.text)}">${esc(q.key.replace('k_', '').toUpperCase())}</div>`).join('')}<div class="hd">GESAMT</div>` +
            [...by].sort((a, b) => b[1].length - a[1].length).map(([ref, rs]) => { const days = new Map(); rs.forEach(r => { const d = day(r.t); if (!days.has(d)) days.set(d, []); days.get(d).push(r); }); return line(ref, rs) + (days.size > 1 ? [...days].map(([d, x]) => line(d, x, true)).join('') : [...days].map(([d]) => '').join('')); }).join('') + '</div>' +
            (kr.some(r => r.comment) ? `<div class="s" style="margin-top:8px;color:var(--dim)">${kr.filter(r => r.comment).slice(-12).reverse().map(r => `„${esc(r.comment)}“ <span class="cnt">(${esc(r.station || '')}, ${day(r.t)})</span>`).join('<br>')}</div>` : '') + '<h4 style="margin-top:18px">FALL-EVALUATION</h4>'; }
        const caseRows = rows.filter(r => r.kind !== 'kurs');
        const byCase = new Map(); caseRows.forEach(r => { if (!byCase.has(r.caseId)) byCase.set(r.caseId, []); byCase.get(r.caseId).push(r); });
        $('svSummary').innerHTML = kursHtml + (!caseRows.length ? '' : `<div class="svgrid">${Q.map(q => `<div class="svline"><span>${esc(q.text)}</span>${bar(mean(caseRows, q.key))}</div>`).join('')}</div>` +
          `<h4 style="margin-top:16px">JE FALL</h4><div class="svtab"><div class="hd">FALL</div><div class="hd">N</div>${Q.map(q => `<div class="hd" title="${esc(q.text)}">${esc(q.key.toUpperCase())}</div>`).join('')}` +
          [...byCase].map(([id, rs]) => `<div>${esc(rs[0].caseTitle || id)}</div><div>${rs.length}</div>${Q.map(q => { const m = mean(rs, q.key); return `<div>${m == null ? '–' : m.toFixed(1).replace('.', ',')}</div>`; }).join('')}`).join('') + '</div>');
        document.querySelectorAll('#svSummary .svtab').forEach(t => t.style.gridTemplateColumns = t.classList.contains('kurs') ? `minmax(160px,2fr) 40px repeat(${KQ.length + 1}, minmax(60px,1fr))` : `minmax(160px,2fr) 40px repeat(${Q.length}, minmax(60px,1fr))`);
        $('svList').innerHTML = rows.slice().reverse().slice(0, 300).map(r => `<div class="row2"><div class="who"><b>${esc(r.name || '')}</b><span>${esc(r.caseTitle || r.caseId)} · ${esc(r.difficulty || '')} · ${fmtT(r.t)} · ${r.via === 'station' ? 'Station' : 'Handy'}${r.station && r.station !== r.name ? ' an der Station von ' + esc(r.station) : ''}${r.manual ? ' · von Hand gestartet' : ''}${(r.groups || []).length ? ' · ' + esc(r.groups.join(', ')) : ''}</span><span>${Q.map(q => `${esc(q.key)} ${(r.answers || {})[q.key] || '–'}`).join(' · ')}</span>${r.comment ? `<span class="svcm">„${esc(r.comment)}“</span>` : ''}</div><button data-svdel="${esc(r.t + '|' + r.name)}">Löschen</button></div>`).join('');
      }
      $('svGroup').addEventListener('change', renderSurveys); $('svCase').addEventListener('change', renderSurveys);
      $('svList').addEventListener('click', async (e) => { const b = e.target.closest('button[data-svdel]'); if (!b || !confirm('Diese Antwort löschen?')) return; try { const j = await adminPut('/admin/surveys', { remove: b.dataset.svdel }); ADM.surveys = j.rows || []; renderSurveys(); } catch (err) { $('svState').textContent = err.message; } });
      $('svClear').addEventListener('click', async () => { if (!confirm('Wirklich alle Antworten der Evaluation löschen?')) return; try { const j = await adminPut('/admin/surveys', { clear: true }); ADM.surveys = j.rows || []; renderSurveys(); } catch (err) { $('svState').textContent = err.message; } });
      $('svCsv').addEventListener('click', () => {
        const Q = ADM.surveyQ || [], q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
        const lines = [['Zeit', 'Name', 'E-Mail', 'Station', 'Gruppen', 'Fall', 'Modul', 'Schwierigkeit', 'Über', 'Von Hand', ...Q.map(x => x.text), 'Anmerkung'].map(q).join(';')]
          .concat(svRows().map(r => [new Date(r.t).toISOString(), r.name, r.email, r.station || '', (r.groups || []).join(', '), r.caseTitle, r.module, r.difficulty, r.via, r.manual ? 'ja' : '', ...Q.map(x => (r.answers || {})[x.key] || ''), r.comment].map(q).join(';')));
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' })); a.download = 'evaluation.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      });
      $('adminSave').onclick = async () => {
        const users = $('adminUsers').value.split('\n').map(s => s.trim()).filter(Boolean);
        try { const r = await fetch(EP() + '/admin/users', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-token': token() }, body: JSON.stringify({ users }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Fehler'); $('adminUsers').value = j.users.join('\n'); $('adminSaved').textContent = `gespeichert – ${j.users.length} Namen`; setTimeout(() => { $('adminSaved').textContent = ''; }, 3000); }
        catch (e) { $('adminSaved').textContent = e.message; }
      };
      $('adminToStation').onclick = () => D.toStation();
      $('adminLogout').onclick = () => logout();
      Object.assign(api, { open: openAdmin, get: adminGet, put: adminPut });
  };
  window.CathSimAdmin = api;
})();
