// Verbindung zwischen Handy und Station über öffentliche MQTT-Broker (WebSocket).
// Raumcode → drei Themen: ctrl (Handy → Station), status (Station → Handy), hello.
//
// Nicht jedes Netz lässt jeden Broker durch (Klinik-WLAN sperrt gern fremde Ports,
// Mobilfunk nicht). Darum hängt jede Seite an allen Brokern gleichzeitig, sendet
// über alle und nimmt jede Nachricht nur einmal an – so finden sich Handy und Station,
// sobald sie auch nur einen Broker gemeinsam erreichen.
(function () {
  const cfg = window.CATHSIM_CONFIG;
  function makeCode() { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 6; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
  // Mobil-Ansicht (mobil.html): Station und Bedienfeld liegen als Rahmen auf derselben Seite und sprechen
  // direkt miteinander – kein Broker, kein Netz, keine Verzögerung.
  const solo = new URLSearchParams(location.search).get('solo') || '';
  function connectLocal(code, role, onMessage, onState) {
    const ch = new BroadcastChannel('cathsim-solo-' + code); let open = true;
    const post = (kind, m) => { if (open) ch.postMessage({ kind, m }); };
    ch.onmessage = (e) => { const { kind, m } = e.data; if (kind === 'hello' || kind === (role === 'station' ? 'ctrl' : 'status')) { try { onMessage(kind, m); } catch (err) { console.error(err); } } };
    const greet = () => { onState('verbunden', 'lokal'); if (role === 'station') post('hello', { role, t: Date.now() }); };
    setTimeout(greet, 0);
    return { redial: greet, get lastIn() { return Date.now(); }, send(o, hello) { post(hello ? 'hello' : (role === 'station' ? 'status' : 'ctrl'), JSON.parse(JSON.stringify(o))); },
      close() { open = false; ch.close(); }, get connected() { return open; }, get brokers() { return ['lokal']; } };
  }
  function connect(code, role, onMessage, onState) {
    if (solo) return connectLocal(code, role, onMessage, onState);
    const topics = { ctrl: `${cfg.topicRoot}/${code}/ctrl`, status: `${cfg.topicRoot}/${code}/status`, hello: `${cfg.topicRoot}/${code}/hello` };
    const sub = role === 'station' ? [topics.ctrl, topics.hello] : [topics.status, topics.hello];
    const origin = Math.random().toString(36).slice(2, 8); let seq = 0, closed = false;
    const clients = []; const seen = new Map(); // Herkunft → letzte Laufnummer
    let lastIn = Date.now();
    function report() {
      const up = clients.filter(c => c.connected).length;
      onState(up ? 'verbunden' : (clients.some(c => c.trying) ? 'verbinde' : 'getrennt'), clients.filter(c => c.connected).map(c => c.url).join(' '));
    }
    function attach(url) {
      const c = { url, client: null, connected: false, trying: true, delay: 1500 };
      clients.push(c);
      function dial() {
        if (closed) return;
        c.trying = true; report();
        const cl = mqtt.connect(url, { clientId: `cs-${role}-${code}-${origin}-${Math.random().toString(36).slice(2, 6)}`, keepalive: 20, reconnectPeriod: 0, connectTimeout: 8000, clean: true });
        c.client = cl;
        cl.on('connect', () => { c.connected = true; c.trying = false; c.delay = 1500; cl.subscribe(sub, { qos: 0 }); report(); cl.publish(topics.hello, JSON.stringify({ role, t: Date.now(), _o: origin, _s: ++seq })); });
        cl.on('message', (topic, payload) => {
          lastIn = Date.now();
          try {
            const m = JSON.parse(payload.toString());
            // Dieselbe Nachricht kommt über jeden gemeinsamen Broker – nur die erste zählt.
            if (m._o) { const last = seen.get(m._o); if (last !== undefined && m._s <= last && last - m._s < 1e6) return; seen.set(m._o, m._s); }
            onMessage(topic.endsWith('/hello') ? 'hello' : (topic.endsWith('/ctrl') ? 'ctrl' : 'status'), m);
          } catch (e) {}
        });
        const down = () => { try { cl.end(true); } catch (e) {} if (c.client !== cl) return;   // ein abgelöster alter Client darf den neuen nicht abmelden
          c.connected = false; c.trying = false; c.client = null; report();
          if (!closed) { c.timer = setTimeout(dial, c.delay); c.delay = Math.min(c.delay * 1.6, 15000); } };
        cl.on('error', down); cl.on('close', down); cl.on('offline', down);
      }
      c.redial = dial;
      dial();
    }
    (cfg.brokers || []).forEach(attach);
    // Frisch verbinden: nach dem Sperrbildschirm hält iOS tote WebSockets oft noch für offen –
    // bis das Keepalive es merkt, vergeht fast eine Minute. Dann lieber sofort neu wählen.
    function redial() {
      if (closed) return;
      for (const c of clients) { clearTimeout(c.timer); const cl = c.client; c.client = null; c.connected = false; c.delay = 1500; if (cl) { try { cl.end(true); } catch (e) {} } }
      report();
      for (const c of clients) c.redial();
    }
    return {
      redial,
      get lastIn() { return lastIn; },
      send(obj, hello) {
        const topic = hello ? topics.hello : (role === 'station' ? topics.status : topics.ctrl);
        const s = JSON.stringify(Object.assign({}, obj, { _o: origin, _s: ++seq }));
        for (const c of clients) if (c.connected && c.client) { try { c.client.publish(topic, s, { qos: 0 }); } catch (e) {} }
      },
      close() { closed = true; for (const c of clients) { if (c.client) { try { c.client.end(true); } catch (e) {} } c.connected = false; } },
      get connected() { return clients.some(c => c.connected); },
      get brokers() { return clients.filter(c => c.connected).map(c => c.url); },
    };
  }
  window.CathSimLink = { makeCode, connect, solo };
})();
