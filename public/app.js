'use strict';
/* Walkie Talkie - web app
 * Voce: microfono -> PCM16 16 kHz -> WebSocket -> altri della stanza -> WebAudio.
 * Il walkie "acceso" invia solo quando senti parlare (rilevatore di voce), quindi puoi lasciarlo aperto.
 * Radar: geolocalizzazione del browser, condivisa solo se il radar è attivo e la modalità fantasma è spenta.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const SUGGESTIONS = ['Frequenza', 'Il Covo', 'Banda', 'Canale Zero', 'Base'];
  const COLORS = ['#A78BFA', '#C4B5FD', '#E9D5FF', '#F0ABFC', '#93C5FD', '#86EFAC', '#FDE68A', '#FDA4AF'];
  // raggi del radar: divisi in tre danno anelli "tondi" (50 m, 100 m, 200 m, 500 m, 1 km, 2 km, 5 km...)
  const RANGES = [150, 300, 600, 1500, 3000, 6000, 15000, 30000, 60000, 150000, 300000, 600000, 1500000, 3000000, 6000000, 15000000, 30000000];
  const OUT_RATE = 16000;
  const CHUNK = 640; // 40 ms
  const stats = { tx: 0, rx: 0 };
  window.__wt = {
    stats, members: () => [...members.values()], myId: () => myId,
    dropSocket: () => { try { ws && ws.close(); } catch (e) { /* ignore */ } },
    playChunk: (b) => playChunk(b), ctxState: () => (ctx ? ctx.state : 'none'),
    ahead: (id) => (ctx ? (playhead.get(id) || 0) - ctx.currentTime : 0),
  };

  // ---------- utilità ----------
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; }
  function slug(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  }
  function code4() { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(1000 + (a[0] % 9000)); }
  function roomTitle(id) {
    return String(id).replace(/-\d{4}$/, '').split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || 'Stanza';
  }
  function validRoom(id) { return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) && id.length >= 3 && id.length <= 48; }
  function parseInvite(text) {
    let t = String(text || '').trim();
    const m = t.match(/[#?&]r=([a-z0-9-]+)/i);
    if (m) t = m[1];
    t = t.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    return validRoom(t) ? t : '';
  }
  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
  }
  function fmtDist(d) {
    if (d < 1000) return Math.max(10, Math.round(d / 10) * 10) + ' m';
    return (d / 1000).toFixed(d < 10000 ? 1 : 0).replace('.', ',') + ' km';
  }
  function haversine(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    const r = Math.PI / 180;
    const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
    const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
    return Math.atan2(y, x);
  }

  // ---------- stato ----------
  let name = store('wt_name') || '';
  let color = store('wt_color') || COLORS[Math.floor(Math.random() * COLORS.length)];
  store('wt_color', color);
  let roomId = '';
  let ws = null, connected = false, leaving = false, backoff = 1000, myId = 0, inRoom = false;
  let rtt = 0, downSince = 0; // ping (ms) e da quando non siamo collegati
  const members = new Map();
  let micOn = false, radarOn = false, ghost = false, myLoc = null;
  let lastSentLoc = 0, geoWatch = null, wake = null;

  // ---------- HOME ----------
  const form = $('form-home');
  form.noValidate = true;
  const chips = $('chips');
  SUGGESTIONS.forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = s;
    b.setAttribute('aria-pressed', s === 'Frequenza' ? 'true' : 'false');
    b.addEventListener('click', () => {
      $('roomName').value = s;
      chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    });
    chips.appendChild(b);
  });
  $('roomName').addEventListener('input', () => {
    const v = $('roomName').value.trim();
    chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c.textContent === v ? 'true' : 'false'));
  });
  $('name').value = name;

  const hashInvite = /[#?&]r=/i.test(location.hash) ? parseInvite(location.hash) : '';
  if (hashInvite) {
    $('invite-box').hidden = false;
    $('create-box').hidden = true;
    $('join-box').hidden = true;
    $('invite-title').textContent = '«' + roomTitle(hashInvite) + '»';
  }
  const lastBtn = $('btn-last');
  let lastRoom = '';
  function showLast(id) {
    lastRoom = id && validRoom(id) ? id : '';
    lastBtn.hidden = !lastRoom;
    if (lastRoom) lastBtn.textContent = 'Rientra in «' + roomTitle(lastRoom) + '»';
  }
  lastBtn.addEventListener('click', () => start(lastRoom));
  if (!hashInvite) showLast(store('wt_last'));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const action = (e.submitter && e.submitter.dataset.action) || 'create';
    if (action === 'invite') return start(hashInvite);
    if (action === 'join') {
      const id = parseInvite($('joinCode').value);
      if (!id) return toast('Scrivi il codice della stanza, ad esempio frequenza-4821.');
      return start(id);
    }
    const s = slug($('roomName').value);
    if (s.length < 2) return toast('Dai un nome alla stanza (almeno 2 lettere).');
    start(s + '-' + code4());
  });

  // ---------- AUDIO ----------
  let ctx = null, master = null, workletReady = null;
  let stream = null, srcNode = null, capNode = null, muteNode = null;
  const playhead = new Map(), talkStamp = new Map();
  let lastRemoteAudio = 0, gateUntil = 0, sending = false, selfTalking = false, level = 0;
  let preroll = [];

  const WORKLET_SRC = `
class PCMCapture extends AudioWorkletProcessor {
  constructor(o){ super(); const p=(o&&o.processorOptions)||{}; this.chunk=p.chunk||640; this.ratio=sampleRate/(p.outRate||16000);
    this.phase=0; this.acc=0; this.cnt=0; this.buf=new Float32Array(this.chunk); this.n=0; }
  process(inputs){
    const ch=inputs[0]&&inputs[0][0]; if(!ch) return true;
    for(let i=0;i<ch.length;i++){
      this.acc+=ch[i]; this.cnt++; this.phase+=1;
      if(this.phase>=this.ratio){
        this.phase-=this.ratio; this.buf[this.n++]=this.acc/this.cnt; this.acc=0; this.cnt=0;
        if(this.n===this.chunk){
          const pcm=new Int16Array(this.chunk); let sum=0;
          for(let k=0;k<this.chunk;k++){ const s=Math.max(-1,Math.min(1,this.buf[k])); pcm[k]=s<0?s*32768:s*32767; sum+=s*s; }
          this.port.postMessage({pcm:pcm.buffer,rms:Math.sqrt(sum/this.chunk)},[pcm.buffer]);
          this.n=0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture',PCMCapture);`;

  function ensureCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC({ latencyHint: 'interactive' });
      master = ctx.createGain();
      master.gain.value = 1;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function playChunk(buf) {
    if (!ctx || buf.byteLength < 6) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const dv = new DataView(buf);
    const id = dv.getUint16(0, true);
    const n = (buf.byteLength - 2) >> 1;
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = dv.getInt16(2 + i * 2, true) / 32768;
    const ab = ctx.createBuffer(1, n, OUT_RATE);
    ab.copyToChannel(f, 0);
    const s = ctx.createBufferSource();
    s.buffer = ab;
    s.connect(master);
    const now = ctx.currentTime;
    let t = playhead.get(id) || 0;
    if (t < now + 0.02) t = now + 0.12; // sotto-riempimento: riparte con 120 ms di margine
    const ahead = t - now;
    if (ahead > 0.9) return; // sicurezza: ritardo enorme, scarta il pacchetto
    // se la rete manda i pacchetti a raffica il ritardo si accumula: accelero un filo per riprenderlo, senza tagliare parole
    const rate = ahead > 0.22 ? 1.15 : 1;
    s.playbackRate.value = rate;
    s.start(t);
    playhead.set(id, t + ab.duration / rate);
    const ts = performance.now();
    talkStamp.set(id, ts);
    lastRemoteAudio = ts;
    stats.rx++;
  }

  async function startCapture() {
    const c = ensureCtx();
    if (!c) throw new Error('no-audio');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no-mic');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    if (!workletReady) {
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'text/javascript' }));
      workletReady = c.audioWorklet.addModule(url);
    }
    await workletReady;
    srcNode = c.createMediaStreamSource(stream);
    capNode = new AudioWorkletNode(c, 'pcm-capture', { processorOptions: { outRate: OUT_RATE, chunk: CHUNK } });
    capNode.port.onmessage = onChunk;
    muteNode = c.createGain();
    muteNode.gain.value = 0;
    srcNode.connect(capNode);
    capNode.connect(muteNode);
    muteNode.connect(c.destination);
    preroll = []; sending = false; gateUntil = 0;
  }

  function stopCapture() {
    try { if (capNode) { capNode.port.onmessage = null; capNode.disconnect(); } } catch (e) { /* ignore */ }
    try { if (srcNode) srcNode.disconnect(); } catch (e) { /* ignore */ }
    try { if (muteNode) muteNode.disconnect(); } catch (e) { /* ignore */ }
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = srcNode = capNode = muteNode = null;
    preroll = []; sending = false; selfTalking = false; level = 0;
  }

  // rilevatore di voce: apre quando sente parlare, tiene aperto 450 ms dopo; mezzo duplex per evitare il feedback
  function onChunk(ev) {
    const { pcm, rms } = ev.data;
    const now = performance.now();
    const remoteActive = now - lastRemoteAudio < 350;
    const thr = remoteActive ? 0.1 : 0.014;
    if (rms > thr) gateUntil = now + 450;
    level = level * 0.6 + rms * 0.4;
    const open = now < gateUntil;
    selfTalking = open;
    if (open) {
      if (!sending) {
        sending = true;
        for (const p of preroll) sendPcm(p);
        preroll = [];
      }
      sendPcm(pcm);
    } else {
      sending = false;
      preroll.push(pcm);
      if (preroll.length > 6) preroll.shift();
    }
  }

  function sendPcm(buf) {
    if (ws && ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) {
      ws.send(buf);
      stats.tx++;
    }
  }

  // ---------- RETE ----------
  function sendJson(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
  function sendState() { sendJson({ t: 'state', mic: micOn, radar: radarOn, ghost }); }

  // Server della voce: lo stesso sito, oppure l'indirizzo scritto in config.js (app su Vercel, server su Render).
  const SERVER = (() => {
    const v = String(window.WALKIE_SERVER || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[^\s/]+$/i.test(v) ? v : '';
  })();
  function wsUrl() {
    if (SERVER) return SERVER.replace(/^http/i, 'ws') + '/ws';
    return (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
  }
  // Sveglia il server appena si apre l'app: il piano gratuito di Render si addormenta senza traffico.
  if (SERVER) { try { fetch(SERVER + '/health', { mode: 'no-cors', cache: 'no-store' }).catch(() => {}); } catch (e) { /* ignora */ } }

  function connect() {
    const sock = new WebSocket(wsUrl());
    sock.binaryType = 'arraybuffer';
    ws = sock;
    sock.onopen = () => {
      backoff = 1000;
      sock.send(JSON.stringify({ t: 'join', room: roomId, name, color }));
    };
    sock.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        onJson(m);
      } else playChunk(ev.data);
    };
    sock.onclose = () => {
      if (ws !== sock || leaving) return;
      connected = false; rtt = 0;
      if (!downSince) downSince = Date.now();
      updateSub();
      setTimeout(() => { if (!leaving && inRoom) connect(); }, backoff);
      backoff = Math.min(backoff * 2, 8000);
    };
    sock.onerror = () => {};
  }

  function onJson(m) {
    if (m.t === 'welcome') {
      myId = m.id; connected = true; downSince = 0;
      sendJson({ t: 'ping', ts: Date.now() });
      setMembers(m.members);
      sendState();
      if (radarOn && !ghost && myLoc) pushLoc(true);
    } else if (m.t === 'members') {
      setMembers(m.members);
    } else if (m.t === 'pong') {
      if (typeof m.ts === 'number') {
        const d = Math.max(0, Date.now() - m.ts);
        rtt = rtt ? Math.round(rtt * 0.6 + d * 0.4) : d;
        updateSub();
      }
    } else if (m.t === 'error') {
      const msg = { full: 'La stanza è piena (massimo 12 persone).', bad_room: 'Codice stanza non valido.', busy: 'Il servizio è pieno, riprova tra poco.' }[m.code] || 'Errore di connessione.';
      toast(msg);
      leaveRoom();
    }
  }

  setInterval(() => { if (inRoom) sendJson({ t: 'ping', ts: Date.now() }); }, 5000);
  setInterval(() => { if (inRoom && !connected) updateSub(); }, 1000);
  // se sei fermo il GPS non manda aggiornamenti: rimandiamo noi la posizione ogni tanto, così il radar non si "spegne"
  setInterval(() => { if (inRoom && radarOn && !ghost && myLoc) pushLoc(true); }, 5000);

  // ---------- STANZA ----------
  async function start(id) {
    const n = $('name').value.trim();
    if (!n) { $('name').focus(); return toast('Scrivi il tuo nome per entrare.'); }
    if (!validRoom(id)) return toast('Codice stanza non valido.');
    name = n; store('wt_name', name); store('wt_last', id);
    roomId = id; leaving = false; inRoom = true; members.clear(); myId = 0; connected = false; rtt = 0; downSince = Date.now();
    ensureCtx(); // va creato dentro il tocco dell'utente, altrimenti l'audio resta bloccato
    $('view-home').hidden = true;
    $('view-room').hidden = false;
    $('roomTitle').textContent = roomTitle(roomId);
    setTab('talk');
    updateTalkUI(); updateRadarUI(); updateSub();
    history.replaceState(null, '', location.pathname + '#r=' + roomId);
    lockScreen();
    connect();
  }

  function leaveRoom() {
    leaving = true; inRoom = false;
    if (micOn) { micOn = false; stopCapture(); }
    stopGeo(); radarOn = false; myLoc = null;
    try { if (ws) ws.close(); } catch (e) { /* ignore */ }
    ws = null; connected = false; members.clear();
    unlockScreen();
    $('view-room').hidden = true;
    $('view-home').hidden = false;
    $('invite-box').hidden = true; $('create-box').hidden = false; $('join-box').hidden = false;
    showLast(roomId);
    history.replaceState(null, '', location.pathname);
    updateTalkUI(); updateRadarUI();
  }
  $('btn-leave').addEventListener('click', leaveRoom);

  async function lockScreen() {
    try {
      if ('wakeLock' in navigator && !wake) {
        wake = await navigator.wakeLock.request('screen');
        wake.addEventListener('release', () => { wake = null; });
      }
    } catch (e) { /* non supportato o negato */ }
  }
  function unlockScreen() { try { if (wake) wake.release(); } catch (e) { /* ignore */ } wake = null; }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && inRoom) { lockScreen(); if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); }
  });

  $('btn-share').addEventListener('click', async () => {
    const url = location.origin + location.pathname + '#r=' + roomId;
    const text = 'Entra nella mia stanza «' + roomTitle(roomId) + '» su Walkie Talkie';
    try {
      if (navigator.share) { await navigator.share({ title: 'Walkie Talkie', text, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); toast('Link d’invito copiato.'); }
    catch (e) { toast('Codice stanza: ' + roomId); }
  });

  function updateSub() {
    const n = members.size;
    $('roomSub').textContent = !connected
      ? (downSince && Date.now() - downSince > 5000 ? 'Il server si sta svegliando… può volerci un minuto'
        : (myId ? 'Riconnessione…' : 'Connessione…'))
      : (n <= 1 ? 'Sei solo: invita gli amici' : n + ' nella stanza') + (rtt ? ' · ' + rtt + ' ms' : '');
    $('room-code').textContent = 'Codice stanza: ' + roomId;
  }

  // ---------- TAB ----------
  function setTab(t) {
    $('pane-talk').hidden = t !== 'talk';
    $('pane-radar').hidden = t !== 'radar';
    $('tab-talk').setAttribute('aria-pressed', String(t === 'talk'));
    $('tab-radar').setAttribute('aria-pressed', String(t === 'radar'));
    if (t === 'radar') requestAnimationFrame(drawRadar);
  }
  $('tab-talk').addEventListener('click', () => setTab('talk'));
  $('tab-radar').addEventListener('click', () => setTab('radar'));

  // ---------- MEMBRI ----------
  function setMembers(list) {
    members.clear();
    list.forEach((m) => members.set(m.id, m));
    renderMembers(); updateSub(); renderRadarList(); drawRadar(); updateRadarUI();
  }

  function renderMembers() {
    const ul = $('members');
    ul.textContent = '';
    for (const m of members.values()) {
      const li = document.createElement('li');
      li.className = 'member' + (m.id === myId ? ' me' : '') + (m.mic ? '' : ' muted-mic');
      li.dataset.id = m.id;
      const av = document.createElement('div');
      av.className = 'av';
      av.style.setProperty('--c', m.color);
      av.textContent = (m.name || '?').trim().charAt(0).toUpperCase();
      const nm = document.createElement('span');
      nm.className = 'mname';
      nm.textContent = m.id === myId ? 'Tu' : m.name;
      li.title = m.name + (m.mic ? ' · walkie acceso' : ' · in ascolto');
      li.append(av, nm);
      ul.appendChild(li);
    }
  }

  // ---------- WALKIE ----------
  const talkBtn = $('talk');
  function updateTalkUI() {
    talkBtn.setAttribute('aria-pressed', String(micOn));
    $('talk-label').textContent = micOn ? 'Walkie acceso' : 'Walkie spento';
    $('talk-hint').textContent = micOn
      ? 'Parla pure: ti sentono tutti nella stanza. Tocca per spegnere.'
      : 'Sei nella stanza ma non parli. Tocca per accendere il walkie.';
  }
  talkBtn.addEventListener('click', async () => {
    ensureCtx();
    if (micOn) {
      micOn = false; stopCapture();
    } else {
      try {
        await startCapture();
        micOn = true;
      } catch (e) {
        stopCapture();
        const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
        toast(denied ? 'Microfono bloccato: consenti l’accesso dalle impostazioni del browser.'
          : (e && e.message === 'no-mic') ? 'Questo browser non permette il microfono (serve una pagina https).'
            : 'Non riesco ad aprire il microfono.');
        return;
      }
    }
    sendState(); updateTalkUI(); renderMembers();
  });

  // aggiorna chi sta parlando e il livello del pulsante
  setInterval(() => {
    const now = performance.now();
    document.querySelectorAll('#members .member').forEach((li) => {
      const id = Number(li.dataset.id);
      const talking = id === myId ? (micOn && selfTalking) : now - (talkStamp.get(id) || 0) < 450;
      li.classList.toggle('talking', talking);
    });
    talkBtn.style.setProperty('--lvl', micOn && selfTalking ? Math.min(1, level * 9).toFixed(2) : '0');
  }, 120);

  // ---------- RADAR ----------
  function setGhostUI() {
    $('btn-ghost').setAttribute('aria-checked', String(ghost));
    $('ghost-text').textContent = ghost ? 'Nessuno vede dove sei' : 'Gli amici ti vedono sul radar';
  }
  function updateRadarUI() {
    const b = $('btn-radar');
    b.setAttribute('aria-pressed', String(radarOn));
    b.textContent = radarOn ? 'Spegni il radar' : 'Attiva il radar';
    b.className = 'btn ' + (radarOn ? 'ghost' : 'primary');
    setGhostUI();
    let s;
    if (!radarOn) s = 'Il radar è spento. Attivalo per vedere dove sono gli amici.';
    else if (!myLoc) s = 'Cerco la tua posizione…';
    else {
      const seen = visibleOthers().length;
      s = (seen ? seen + (seen === 1 ? ' amico visibile' : ' amici visibili') : 'Nessun amico ha il radar acceso') +
        (ghost ? ' · tu sei invisibile' : '');
    }
    $('radar-status').textContent = s;
  }

  function visibleOthers() {
    return [...members.values()].filter((m) => m.id !== myId && m.loc);
  }

  function pushLoc(force) {
    if (!radarOn || ghost || !myLoc) return;
    const now = Date.now();
    if (!force && now - lastSentLoc < 3000) return;
    lastSentLoc = now;
    sendJson({ t: 'loc', lat: myLoc.lat, lon: myLoc.lon, acc: myLoc.acc });
  }

  function startGeo() {
    if (!('geolocation' in navigator)) { toast('Questo dispositivo non ha la geolocalizzazione.'); return false; }
    geoWatch = navigator.geolocation.watchPosition((p) => {
      myLoc = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy };
      pushLoc(false); renderRadarList(); drawRadar(); updateRadarUI();
    }, (err) => {
      toast(err && err.code === 1 ? 'Posizione bloccata: consenti l’accesso alla posizione per usare il radar.' : 'Non riesco a trovare la tua posizione.');
      radarOn = false; stopGeo(); sendState(); updateRadarUI(); drawRadar();
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 25000 });
    return true;
  }
  function stopGeo() {
    if (geoWatch !== null) { try { navigator.geolocation.clearWatch(geoWatch); } catch (e) { /* ignore */ } }
    geoWatch = null; myLoc = null;
  }

  $('btn-radar').addEventListener('click', () => {
    if (radarOn) {
      radarOn = false; stopGeo();
    } else {
      radarOn = true;
      if (!startGeo()) radarOn = false;
    }
    sendState(); renderRadarList(); drawRadar(); updateRadarUI();
  });
  $('btn-ghost').addEventListener('click', () => {
    ghost = !ghost;
    sendState();
    if (!ghost) pushLoc(true);
    updateRadarUI();
  });

  function renderRadarList() {
    const ul = $('radar-list');
    ul.textContent = '';
    const rows = [...members.values()].filter((m) => m.id !== myId).map((m) => ({
      m, d: myLoc && m.loc ? haversine(myLoc, m.loc) : null,
    })).sort((a, b) => (a.d === null) - (b.d === null) || (a.d || 0) - (b.d || 0));
    rows.forEach(({ m, d }) => {
      const li = document.createElement('li');
      const who = document.createElement('span');
      who.className = 'who';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.setProperty('--c', m.color);
      const nm = document.createElement('span');
      nm.textContent = m.name;
      who.append(dot, nm);
      const dd = document.createElement('span');
      dd.className = 'd';
      dd.textContent = d !== null ? fmtDist(d) : (radarOn ? 'posizione non condivisa' : '—');
      li.append(who, dd);
      ul.appendChild(li);
    });
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  function drawRadar() {
    const cv = $('radar');
    if (!cv || $('pane-radar').hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 12;
    const others = myLoc ? visibleOthers() : [];
    let maxD = 0;
    const pts = others.map((m) => { const d = haversine(myLoc, m.loc); maxD = Math.max(maxD, d); return { m, d, b: bearing(myLoc, m.loc) }; });
    const range = RANGES.find((r) => r >= maxD * 1.15) || RANGES[RANGES.length - 1];

    g.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      g.beginPath(); g.arc(cx, cy, R * i / 3, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(167,139,250,' + (0.22 + i * 0.1) + ')'; g.stroke();
    }
    g.strokeStyle = 'rgba(167,139,250,0.15)';
    g.beginPath(); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.stroke();
    g.font = '600 12px Inter, -apple-system, system-ui, sans-serif';
    g.fillStyle = '#A8A3C0'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', cx, cy - R - 0.5 > 8 ? cy - R + 8 : 8);
    if (radarOn && myLoc) {
      g.textAlign = 'left';
      for (let i = 1; i <= 3; i++) {
        const r = R * i / 3;
        g.fillText(fmtDist(range * i / 3), cx + 6, cy + r - 9); // lungo l'asse verso sud, lontano dagli amici
      }
    }
    // io
    g.beginPath(); g.arc(cx, cy, 11, 0, Math.PI * 2); g.fillStyle = 'rgba(124,77,255,0.35)'; g.fill();
    g.beginPath(); g.arc(cx, cy, 6, 0, Math.PI * 2); g.fillStyle = '#C4B5FD'; g.fill();
    // amici
    g.textAlign = 'left';
    pts.forEach(({ m, d, b }) => {
      const r = (d / range) * R;
      const x = cx + r * Math.sin(b), y = cy - r * Math.cos(b);
      g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fillStyle = m.color; g.fill();
      const label = m.name;
      const tw = g.measureText(label).width + 12;
      let lx = x + 11; if (lx + tw > w - 2) lx = x - 11 - tw;
      const ly = Math.min(Math.max(y - 10, 2), h - 22);
      roundRect(g, lx, ly, tw, 20, 10); g.fillStyle = 'rgba(10,9,18,0.88)'; g.fill();
      g.fillStyle = '#F4F2FB'; g.fillText(label, lx + 6, ly + 10.5);
    });
  }
  window.addEventListener('resize', drawRadar);

  // ---------- AVVISI E PRIVACY ----------
  const sheet = $('sheet');
  function openSheet() { sheet.hidden = false; $('sheet-ok').focus(); }
  function closeSheet() { sheet.hidden = true; store('wt_ok', '1'); if (/#privacy/i.test(location.hash)) history.replaceState(null, '', location.pathname + location.search); }
  $('sheet-ok').addEventListener('click', closeSheet);
  $('sheet-open').addEventListener('click', openSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden && store('wt_ok') === '1') closeSheet(); });
  if (store('wt_ok') !== '1' || /#privacy/i.test(location.hash)) openSheet();

  // ---------- PWA ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  updateTalkUI(); updateRadarUI();
})();
