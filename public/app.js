'use strict';
/* Walkie Talkie - web app
 * Voce: microfono -> PCM16 16 kHz -> WebSocket -> altri della stanza -> WebAudio.
 * Il walkie "acceso" invia solo quando senti parlare (rilevatore di voce), quindi puoi lasciarlo aperto.
 * Radar: geolocalizzazione del browser, condivisa solo se il radar è attivo e la modalità fantasma è spenta.
 * Stanze: aperte, con password o su richiesta. L'elenco mostra a tutti le stanze attive e chi c'è dentro.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const SUGGESTIONS = ['Frequenza', 'Il Covo', 'Banda', 'Canale Zero', 'Base'];

  // ---------- AVATAR STILE MII ----------
  // 10 parti, ognuna è un numero: 0 forma del viso, 1 pelle, 2 capelli, 3 colore capelli, 4 occhi,
  // 5 sopracciglia, 6 bocca, 7 accessorio, 8 barba, 9 sfondo. Il server controlla solo che i numeri siano nei limiti.
  const AV_MAX = [4, 8, 8, 8, 6, 4, 6, 6, 4, 8];
  const SKIN = ['#FDE3CF', '#F8CFAA', '#EDB88B', '#D69A6B', '#B97C4E', '#8F5B37', '#6A4126', '#472A1A'];
  const HAIR = ['#16121F', '#4B2E1E', '#8A5A32', '#B5482A', '#E6C06A', '#C9CCD6', '#7C4DFF', '#F472B6'];
  const BG = ['#A78BFA', '#C4B5FD', '#E9D5FF', '#F0ABFC', '#93C5FD', '#86EFAC', '#FDE68A', '#FDA4AF'];
  const SHIRT = ['#5B35D5', '#7C4DFF', '#4B5563', '#9D4EDD', '#2563EB', '#059669', '#B45309', '#BE123C'];
  const FACE = [
    'M50 26C65 26 74 38 74 52C74 67 64 78 50 78C36 78 26 67 26 52C26 38 35 26 50 26Z',
    'M50 24C63 24 71 36 71 52C71 68 63 80 50 80C37 80 29 68 29 52C29 36 37 24 50 24Z',
    'M33 27H67Q75 27 75 36V60Q75 78 58 78H42Q25 78 25 60V36Q25 27 33 27Z',
    'M50 26C66 26 75 36 75 48C75 62 62 72 50 80C38 72 25 62 25 48C25 36 34 26 50 26Z',
  ];
  const EAR_X = [26, 29, 25, 25];
  const HB = [ // capelli dietro la testa
    '', '', '', '',
    '<path d="M24 52C22 26 36 17 50 17C64 17 78 26 76 52L80 94H20Z"/>',
    '<path d="M24 52C22 26 36 17 50 17C64 17 78 26 76 52C77 62 76 70 71 72H29C24 70 23 62 24 52Z"/>',
    '<circle cx="32" cy="38" r="13"/><circle cx="42" cy="27" r="14"/><circle cx="58" cy="27" r="14"/><circle cx="68" cy="38" r="13"/><circle cx="26" cy="52" r="10"/><circle cx="74" cy="52" r="10"/><circle cx="50" cy="24" r="14"/>',
    '',
  ];
  const HF = [ // capelli davanti (frangia)
    '',
    '<path d="M27 46C25 28 37 21 50 21C63 21 75 28 73 46C70 38 63 35 50 35C37 35 30 38 27 46Z"/>',
    '<path d="M26 50C23 26 40 16 55 19C69 22 77 32 74 50C71 41 63 33 50 33C42 33 36 37 31 45C29 47 27 49 26 50Z"/>',
    '<path d="M27 46L25 30L34 36L35 19L44 31L50 15L56 31L65 19L66 36L75 30L73 46C70 38 62 34 50 34C38 34 30 38 27 46Z"/>',
    '<path d="M27 50C24 30 36 22 50 22C64 22 76 30 73 50C70 40 62 32 52 31C44 36 34 42 27 50Z"/>',
    '<path d="M26 46C25 27 37 20 50 20C63 20 75 27 74 46C74 40 72 37 69 36C58 40 42 40 31 36C28 37 26 40 26 46Z"/>',
    '<circle cx="36" cy="33" r="7"/><circle cx="46" cy="29" r="7"/><circle cx="56" cy="29" r="7"/><circle cx="65" cy="33" r="7"/>',
    '<circle cx="50" cy="14" r="10"/><path d="M27 46C25 28 37 21 50 21C63 21 75 28 73 46C70 38 63 35 50 35C37 35 30 38 27 46Z"/>',
  ];
  const BROWS = [
    '',
    '<path d="M33 43H45M55 43H67"/>',
    '<path d="M33 44Q39 40 45 43M55 43Q61 40 67 44"/>',
    '<path d="M33 41L45 44M67 41L55 44" stroke-width="3"/>',
  ];
  const EYES = [
    '<circle cx="40" cy="50" r="2.8"/><circle cx="60" cy="50" r="2.8"/>',
    '<ellipse cx="40" cy="50" rx="2.5" ry="3.8"/><ellipse cx="60" cy="50" rx="2.5" ry="3.8"/>',
    '<path d="M35 52Q40 46 45 52M55 52Q60 46 65 52" fill="none" stroke="#1B1424" stroke-width="2.4" stroke-linecap="round"/>',
    '<circle cx="40" cy="50" r="5" fill="#fff"/><circle cx="60" cy="50" r="5" fill="#fff"/><circle cx="41" cy="50.5" r="2.7"/><circle cx="61" cy="50.5" r="2.7"/><circle cx="42" cy="49" r="0.9" fill="#fff"/><circle cx="62" cy="49" r="0.9" fill="#fff"/>',
    '<path d="M35 50H45M55 50H65" fill="none" stroke="#1B1424" stroke-width="2.6" stroke-linecap="round"/>',
    '<circle cx="40" cy="50" r="2.8"/><path d="M55 51Q60 46 65 51" fill="none" stroke="#1B1424" stroke-width="2.4" stroke-linecap="round"/>',
  ];
  const MOUTH = [
    '<path d="M42 64Q50 72 58 64" fill="none" stroke="#3B1D2A" stroke-width="2.4" stroke-linecap="round"/>',
    '<path d="M40 63Q50 78 60 63Z" fill="#3B1D2A"/><ellipse cx="50" cy="68" rx="4.5" ry="2" fill="#F472B6"/>',
    '<path d="M44 66H56" fill="none" stroke="#3B1D2A" stroke-width="2.4" stroke-linecap="round"/>',
    '<ellipse cx="50" cy="67" rx="3.2" ry="4" fill="#3B1D2A"/>',
    '<path d="M43 67Q50 69 58 62" fill="none" stroke="#3B1D2A" stroke-width="2.4" stroke-linecap="round"/>',
    '<path d="M42 64Q50 72 58 64" fill="none" stroke="#3B1D2A" stroke-width="2.4" stroke-linecap="round"/><path d="M47 68.2H53V71.5Q50 74 47 71.5Z" fill="#F472B6"/>',
  ];
  const BEARD = [
    '',
    '<path d="M24 56Q50 60 76 56V90H24Z" opacity=".3"/>',
    '<path d="M38 61Q44 57.5 50 60Q56 57.5 62 61Q56 63.5 50 62.2Q44 63.5 38 61Z"/>',
    '<path d="M24 50Q28 62 37 62Q50 57 63 62Q72 62 76 50V92H24Z"/>',
  ];
  const GLASSES = [
    '',
    '<g fill="#fff" fill-opacity=".14" stroke="#1B1424" stroke-width="2"><circle cx="40" cy="50" r="7.5"/><circle cx="60" cy="50" r="7.5"/></g><path d="M47.5 50H52.5M32.5 50L28 48M67.5 50L72 48" fill="none" stroke="#1B1424" stroke-width="2"/>',
    '<g fill="#fff" fill-opacity=".14" stroke="#1B1424" stroke-width="2"><rect x="31" y="44" width="17" height="13" rx="3"/><rect x="52" y="44" width="17" height="13" rx="3"/></g><path d="M48 49H52M31 48L27 46.5M69 48L73 46.5" fill="none" stroke="#1B1424" stroke-width="2"/>',
    '<path d="M30 45H49V53Q49 58 43 58H36Q30 58 30 53ZM51 45H70V53Q70 58 64 58H57Q51 58 51 53Z" fill="#16121F"/><path d="M49 47H51" stroke="#16121F" stroke-width="2"/><path d="M34 48H38M55 48H59" stroke="#fff" stroke-opacity=".35" stroke-width="1.6" stroke-linecap="round"/>',
  ];
  const HAT = '<path d="M26 41C26 18 40 9 50 9C60 9 74 18 74 41Z" fill="#7C4DFF"/><rect x="24" y="32" width="52" height="9" rx="4.5" fill="#5B35D5"/><circle cx="50" cy="8" r="5" fill="#E9D5FF"/>';
  const PHONES = '<path d="M26 52C26 22 74 22 74 52" fill="none" stroke="#16121F" stroke-width="4.5" stroke-linecap="round"/><rect x="20" y="44" width="11" height="19" rx="5.5" fill="#7C4DFF" stroke="#16121F" stroke-width="2"/><rect x="69" y="44" width="11" height="19" rx="5.5" fill="#7C4DFF" stroke="#16121F" stroke-width="2"/>';
  function validAv(a) {
    return Array.isArray(a) && a.length === AV_MAX.length && a.every((v, i) => Number.isInteger(v) && v >= 0 && v < AV_MAX[i]);
  }
  function randomAv() { return AV_MAX.map((n) => Math.floor(Math.random() * n)); }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
  }
  let miiSeq = 0;
  function miiSvg(a, vb) {
    const [face, sk, hs, hc, ey, br, mo, ac, bd, bg] = a;
    const skin = SKIN[sk], hair = HAIR[hc], id = 'mc' + (++miiSeq), ex = EAR_X[face];
    let s = '<svg viewBox="' + (vb || '0 0 100 100') + '" aria-hidden="true"><defs><clipPath id="' + id + '"><path d="' + FACE[face] + '"/></clipPath></defs>';
    s += '<g fill="' + hair + '">' + HB[hs] + '</g>';
    s += '<path d="M8 100C10 87 28 83 50 83C72 83 90 87 92 100Z" fill="' + SHIRT[bg] + '"/>';
    s += '<rect x="43" y="68" width="14" height="19" rx="5" fill="' + skin + '"/>';
    s += '<circle cx="' + ex + '" cy="54" r="4.6" fill="' + skin + '"/><circle cx="' + (100 - ex) + '" cy="54" r="4.6" fill="' + skin + '"/>';
    s += '<path d="' + FACE[face] + '" fill="' + skin + '"/>';
    s += '<circle cx="35" cy="59" r="4.5" fill="#F472B6" opacity=".22"/><circle cx="65" cy="59" r="4.5" fill="#F472B6" opacity=".22"/>';
    s += '<path d="M48.5 55.5Q50 58.5 51.5 55.5" fill="none" stroke="' + shade(skin, 0.78) + '" stroke-width="1.5" stroke-linecap="round"/>';
    if (bd === 1 || bd === 3) s += '<g clip-path="url(#' + id + ')" fill="' + hair + '">' + BEARD[bd] + '</g>';
    else if (bd === 2) s += '<g fill="' + hair + '">' + BEARD[2] + '</g>';
    if (bd === 3) s += '<ellipse cx="50" cy="67" rx="10" ry="5.5" fill="' + skin + '"/>';
    s += '<g fill="none" stroke="' + shade(hair, 0.6) + '" stroke-width="2.4" stroke-linecap="round">' + BROWS[br] + '</g>';
    s += '<g fill="#1B1424">' + EYES[ey] + '</g>';
    s += MOUTH[mo];
    if (ac >= 1 && ac <= 3) s += GLASSES[ac];
    if (ac !== 4) s += '<g fill="' + hair + '">' + HF[hs] + '</g>';
    if (ac === 4) s += HAT; else if (ac === 5) s += PHONES;
    return s + '</svg>';
  }

  const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,19}$/u;
  const MODES = ['open', 'password', 'request'];
  const MODE_NAME = { open: 'Aperta', password: 'Password', request: 'Su richiesta' };
  const MODE_HINT = {
    open: 'Entra chiunque: la vede nell’elenco o ha il codice.',
    password: 'Entra solo chi conosce la password.',
    request: 'Chi vuole entrare chiede, e chi gestisce la stanza accetta o rifiuta.',
  };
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
    mode: () => roomMode, host: () => hostId, waiting: () => waiting,
    knocks: () => [...knocks.values()], lobby: () => lobbyRooms,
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

  // ---------- stato ----------
  // il profilo (nome + avatar) lo crea e lo firma il server una volta sola; qui si conserva e si presenta a ogni ingresso
  let legacyName = ''; // profilo del vecchio formato (avatar a simboli): se ne ripropone il nome
  function loadProfile() {
    try {
      const p = JSON.parse(store('wt_profile') || 'null');
      if (!p || typeof p.token !== 'string') return null;
      // nome e avatar si leggono dal token firmato, non dai campi salvati: modificarli a mano non cambia niente
      const b = p.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      const t = JSON.parse(decodeURIComponent(escape(atob(b + '==='.slice((b.length + 3) % 4)))));
      if (t && typeof t.n === 'string' && validAv(t.a)) return { token: p.token, name: t.n, a: t.a.slice() };
      if (t && typeof t.n === 'string') legacyName = t.n;
    } catch (e) { /* profilo rovinato: se ne crea uno nuovo */ }
    return null;
  }
  let profile = loadProfile();
  // avatar: un cerchio con lo sfondo scelto e il personaggio disegnato dentro. vb = zoom su una parte (solo per le anteprime)
  function avatarEl(a, cls, vb) {
    const ok = validAv(a) ? a : AV_MAX.map(() => 0);
    const el = document.createElement('div');
    el.className = 'av' + (cls ? ' ' + cls : '');
    el.style.setProperty('--c', BG[ok[9]]);
    el.innerHTML = miiSvg(ok, vb);
    return el;
  }
  let roomId = '';
  let ws = null, connected = false, leaving = false, backoff = 1000, myId = 0, inRoom = false;
  let rtt = 0, downSince = 0; // ping (ms) e da quando non siamo collegati
  const members = new Map();
  let micOn = false, radarOn = false, ghost = false, myLoc = null;
  let lastSentLoc = 0, geoWatch = null, wake = null;
  // accesso alla stanza
  let joinOpts = { mode: 'open', pw: '' }; // cosa mandare a ogni ingresso, anche dopo un calo di rete
  let roomMode = 'open', hostId = 0, waiting = false;
  const knocks = new Map(); // richieste di ingresso: le vede chi gestisce la stanza
  // elenco delle stanze
  let lobbyWs = null, lobbyTimer = 0, lobbyBackoff = 1500, lobbyOn = false, lobbyRooms = [], inviteMode = false;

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
  $('name').value = store('wt_name') || ''; // vecchio nome libero: solo come suggerimento per il profilo
  if (legacyName) {
    // profilo creato con gli avatar a simboli: non vale più, si rifà con il nuovo avatar tenendo lo stesso nome
    store('wt_profile', '');
    $('name').value = legacyName;
    toast('Gli avatar sono cambiati: ricrea il tuo profilo, ci metti un minuto.');
  }

  // ---------- ACCESSO ALLA STANZA ----------
  function lockSvg(closed) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="' +
      (closed ? 'M8 11V8a4 4 0 0 1 8 0v3' : 'M8 11V8a4 4 0 0 1 7.6-1.7') + '"/></svg>';
  }
  function pwOk(pw) { return typeof pw === 'string' && pw.length >= 4 && pw.length <= 32; }
  // selettore dell'accesso (aperta / password / su richiesta): serve alla creazione e al cambio da parte di chi gestisce
  function buildModePicker(root, label) {
    root.className = 'access';
    const t = document.createElement('span'); t.className = 'label'; t.textContent = 'Accesso';
    const seg = document.createElement('div'); seg.className = 'seg';
    seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', label);
    const hint = document.createElement('small'); hint.className = 'muted';
    const pwBox = document.createElement('label'); pwBox.className = 'field'; pwBox.hidden = true;
    const pwLab = document.createElement('span'); pwLab.className = 'label'; pwLab.textContent = 'Password della stanza';
    const pwIn = document.createElement('input');
    pwIn.type = 'password'; pwIn.maxLength = 32; pwIn.placeholder = 'Da 4 a 32 caratteri'; pwIn.autocomplete = 'off';
    pwBox.append(pwLab, pwIn);
    const btns = MODES.map((k) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.mode = k; b.textContent = MODE_NAME[k];
      b.addEventListener('click', () => api.set(k));
      seg.appendChild(b);
      return b;
    });
    root.append(t, seg, hint, pwBox);
    const api = {
      mode: 'open',
      set(k) {
        api.mode = k;
        btns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === k)));
        hint.textContent = MODE_HINT[k];
        pwBox.hidden = k !== 'password';
        if (k !== 'password') pwIn.value = '';
      },
      pw: () => pwIn.value,
    };
    api.set('open');
    return api;
  }
  const modeCreate = buildModePicker($('mode-create'), 'Accesso alla nuova stanza');
  const modeEdit = buildModePicker($('mode-edit'), 'Accesso alla stanza');

  // ---------- PROFILO ----------
  const AV_TABS = ['Viso', 'Capelli', 'Occhi', 'Bocca', 'Extra', 'Sfondo'];
  const ZOOM_HAIR = '10 4 80 80', ZOOM_EYES = '25 22 50 50', ZOOM_MOUTH = '25 41 50 50', ZOOM_BEARD = '18 36 64 64';
  const AV_PARTS = [
    { i: 0, tab: 0, label: 'Forma' },
    { i: 1, tab: 0, label: 'Pelle', colors: SKIN },
    { i: 2, tab: 1, label: 'Stile', view: ZOOM_HAIR },
    { i: 3, tab: 1, label: 'Colore', colors: HAIR },
    { i: 4, tab: 2, label: 'Occhi', view: ZOOM_EYES },
    { i: 5, tab: 2, label: 'Sopracciglia', view: ZOOM_EYES },
    { i: 6, tab: 3, label: 'Bocca', view: ZOOM_MOUTH },
    { i: 8, tab: 3, label: 'Barba', view: ZOOM_BEARD },
    { i: 7, tab: 4, label: 'Accessorio' },
    { i: 9, tab: 5, label: 'Sfondo', colors: BG },
  ];
  const pick = { a: randomAv(), tab: 0 };
  function renderPick() {
    $('av-preview').replaceWith(Object.assign(avatarEl(pick.a, 'xl'), { id: 'av-preview' }));
    $('av-tabs').querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-selected', String(i === pick.tab)));
    const box = $('av-opts');
    box.textContent = '';
    AV_PARTS.filter((p) => p.tab === pick.tab).forEach((p) => {
      const row = document.createElement('div');
      row.className = 'av-row';
      const lab = document.createElement('span');
      lab.className = 'label'; lab.textContent = p.label;
      const grid = document.createElement('div');
      grid.className = 'av-grid' + (p.colors ? ' colors' : '');
      grid.setAttribute('role', 'radiogroup'); grid.setAttribute('aria-label', p.label);
      for (let k = 0; k < AV_MAX[p.i]; k++) {
        const b = document.createElement('button');
        b.type = 'button'; b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(pick.a[p.i] === k));
        b.setAttribute('aria-label', p.label + ' ' + (k + 1));
        b.dataset.part = String(p.i); b.dataset.k = String(k);
        if (p.colors) b.style.setProperty('--c', p.colors[k]);
        else {
          const t = pick.a.slice(); t[p.i] = k;
          if ((p.i === 2 || p.i === 3) && t[7] === 4) t[7] = 0; // il berretto copre i capelli: nelle miniature dei capelli si toglie
          b.appendChild(avatarEl(t, null, p.view));
        }
        b.addEventListener('click', () => { pick.a[p.i] = k; renderPick(); });
        grid.appendChild(b);
      }
      row.append(lab, grid);
      box.appendChild(row);
    });
  }
  AV_TABS.forEach((name, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'tab'); b.textContent = name;
    b.addEventListener('click', () => { pick.tab = i; renderPick(); });
    $('av-tabs').appendChild(b);
  });
  $('av-rand').addEventListener('click', () => { pick.a = randomAv(); renderPick(); });
  renderPick();

  function renderProfile() {
    const has = !!profile;
    $('profile-new').hidden = has;
    $('form-home').hidden = !has;
    $('profile-card').hidden = !has;
    $('profile-del').hidden = !has;
    if (has) {
      $('profile-av').replaceWith(Object.assign(avatarEl(profile.a), { id: 'profile-av' }));
      $('profile-name').textContent = profile.name;
    }
    syncLobby();
  }

  // il profilo lo firma il server: si apre un collegamento al volo, si chiede, si chiude
  function registerProfile(n, a) {
    return new Promise((resolve, reject) => {
      let done = false, sock = null, tm = 0;
      const fin = (err, val) => {
        if (done) return; done = true; clearTimeout(tm);
        try { if (sock) sock.close(); } catch (e) { /* ignore */ }
        if (err) reject(err); else resolve(val);
      };
      tm = setTimeout(() => fin(new Error('timeout')), 75000); // il server gratuito può metterci un minuto a svegliarsi
      try { sock = new WebSocket(wsUrl()); } catch (e) { return fin(e); }
      sock.onopen = () => sock.send(JSON.stringify({ t: 'register', name: n, a }));
      sock.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === 'profile') fin(null, m); else if (m.t === 'error') fin(new Error(m.code));
      };
      sock.onclose = () => fin(new Error('closed'));
    });
  }
  let creating = false;
  async function createProfile() {
    if (creating) return;
    const n = $('name').value.replace(/\s+/g, ' ').trim();
    if (!NAME_RE.test(n)) { $('name').focus(); return toast('Il nome deve avere da 2 a 20 caratteri: lettere, numeri, spazio . _ -'); }
    creating = true;
    const btn = $('btn-profile');
    btn.disabled = true; btn.textContent = 'Creo il profilo…';
    const slow = setTimeout(() => toast('Il server si sta svegliando: attendi qualche secondo.'), 4000);
    try {
      const r = await registerProfile(n, pick.a);
      if (typeof r.token !== 'string') throw new Error('closed');
      profile = { token: r.token, name: String(r.name), a: r.a };
      store('wt_profile', JSON.stringify(profile));
      const saved = loadProfile();
      if (!saved) { profile = null; return toast('Il browser non riesce a salvare il profilo: esci dalla navigazione privata e riprova.'); }
      profile = saved;
      renderProfile();
      toast('Profilo creato: sei «' + profile.name + '».');
    } catch (e) {
      const code = e && e.message;
      toast(code === 'bad_name' ? 'Nome non valido: da 2 a 20 caratteri, lettere e numeri.'
        : code === 'busy' ? 'Troppi profili creati da qui: riprova tra un po’.'
          : 'Non riesco a collegarmi al server: riprova tra qualche secondo.');
    } finally {
      clearTimeout(slow); creating = false; btn.disabled = false; btn.textContent = 'Crea il profilo';
    }
  }
  $('btn-profile').addEventListener('click', createProfile);
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); createProfile(); } });

  // ---------- ELENCO DELLE STANZE ----------
  // Chi ha un profilo vede le stanze attive e chi c'è dentro (nome e avatar), anche quelle con lucchetto. Mai voce o posizione.
  function lobbyWanted() { return !!profile && !inRoom && !document.hidden && !inviteMode; }
  function syncLobby() { if (lobbyWanted()) { if (!lobbyWs) startLobby(); } else stopLobby(); }
  function stopLobby() {
    lobbyOn = false;
    clearTimeout(lobbyTimer);
    const s = lobbyWs;
    lobbyWs = null;
    if (s) { try { s.close(); } catch (e) { /* ignore */ } }
  }
  function startLobby() {
    stopLobby();
    if (!lobbyWanted()) return;
    lobbyOn = true;
    let sock;
    try { sock = new WebSocket(wsUrl()); } catch (e) { return; }
    lobbyWs = sock;
    if (!lobbyRooms.length) $('lobby-status').textContent = 'Mi collego…';
    sock.onopen = () => { lobbyBackoff = 1500; sock.send(JSON.stringify({ t: 'lobby', token: profile && profile.token })); };
    sock.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || lobbyWs !== sock) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'rooms' && Array.isArray(m.rooms)) renderLobby(m.rooms);
      else if (m.t === 'error' && (m.code === 'bad_profile' || m.code === 'need_profile')) {
        stopLobby(); profile = null; store('wt_profile', ''); renderProfile();
        toast('Il tuo profilo non è più valido: creane uno nuovo.');
      }
    };
    sock.onclose = () => {
      if (lobbyWs !== sock) return;
      lobbyWs = null;
      if (!lobbyOn) return;
      $('lobby-status').textContent = 'Elenco non raggiungibile: riprovo…';
      lobbyTimer = setTimeout(startLobby, lobbyBackoff);
      lobbyBackoff = Math.min(lobbyBackoff * 2, 10000);
    };
    sock.onerror = () => {};
  }
  function renderLobby(list) {
    lobbyRooms = list.filter((r) => r && validRoom(String(r.id)) && MODES.includes(r.mode) && Array.isArray(r.members));
    const ul = $('lobby-list');
    ul.textContent = '';
    $('lobby-empty').hidden = lobbyRooms.length > 0;
    $('lobby-status').textContent = lobbyRooms.length ? lobbyRooms.length + (lobbyRooms.length === 1 ? ' stanza' : ' stanze') : '';
    lobbyRooms.forEach((r) => {
      const li = document.createElement('li');
      li.className = 'room'; li.dataset.room = r.id;
      const top = document.createElement('div');
      top.className = 'room-top';
      const t = document.createElement('div');
      t.className = 'room-t';
      const h = document.createElement('strong'); h.textContent = roomTitle(r.id);
      const code = document.createElement('small'); code.textContent = r.id;
      t.append(h, code);
      const lock = document.createElement('span');
      lock.className = 'lockb ' + r.mode;
      lock.innerHTML = lockSvg(r.mode !== 'open');
      lock.appendChild(document.createTextNode(MODE_NAME[r.mode]));
      top.append(t, lock);
      const people = document.createElement('div');
      people.className = 'room-people';
      const stack = document.createElement('div');
      stack.className = 'av-stack';
      r.members.slice(0, 5).forEach((m) => stack.appendChild(avatarEl(m.a, 'sm')));
      const names = document.createElement('span');
      names.className = 'room-names';
      const extra = (Number(r.count) || r.members.length) - r.members.length;
      names.textContent = r.members.map((m) => String(m.name)).join(', ') + (extra > 0 ? ' +' + extra : '');
      people.append(stack, names);
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn ghost room-btn';
      const full = (Number(r.count) || 0) >= 12;
      btn.textContent = full ? 'Piena' : r.mode === 'password' ? 'Entra con la password' : r.mode === 'request' ? 'Chiedi di entrare' : 'Entra';
      btn.disabled = full;
      btn.addEventListener('click', () => {
        if (r.mode === 'password') askPassword(r.id, false);
        else start(r.id, { mode: r.mode });
      });
      li.append(top, people, btn);
      ul.appendChild(li);
    });
  }

  // ---------- PASSWORD DI UNA STANZA ----------
  let pwTarget = '';
  function askPassword(id, wrong) {
    pwTarget = id;
    $('pw-sub').textContent = '«' + roomTitle(id) + '»' + (wrong ? ': password sbagliata, riprova.' : ' è protetta: scrivi la password.');
    $('pwIn').value = '';
    $('pw-sheet').hidden = false;
    $('pwIn').focus();
  }
  function submitPassword() {
    const pw = $('pwIn').value;
    if (!pw) return $('pwIn').focus();
    $('pw-sheet').hidden = true;
    $('pwIn').value = '';
    start(pwTarget, { mode: 'password', pw });
  }
  $('pw-go').addEventListener('click', submitPassword);
  $('pwIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitPassword(); } });
  $('pw-cancel').addEventListener('click', () => { $('pw-sheet').hidden = true; $('pwIn').value = ''; });

  const hashInvite = /[#?&]r=/i.test(location.hash) ? parseInvite(location.hash) : '';
  if (hashInvite) {
    inviteMode = true;
    $('invite-box').hidden = false;
    $('lobby-box').hidden = true;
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
  lastBtn.addEventListener('click', () => start(lastRoom, { mode: 'open' }));
  if (!hashInvite) showLast(store('wt_last'));
  renderProfile();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    let action = (e.submitter && e.submitter.dataset.action) || 'create';
    // invio da tastiera: il pulsante "predefinito" del modulo è quello dell'invito, anche se nascosto
    if (action === 'invite' && !hashInvite) action = document.activeElement === $('joinCode') ? 'join' : 'create';
    if (action === 'invite') return start(hashInvite);
    if (action === 'join') {
      const id = parseInvite($('joinCode').value);
      if (!id) return toast('Scrivi il codice della stanza, ad esempio frequenza-4821.');
      return start(id);
    }
    const s = slug($('roomName').value);
    if (s.length < 2) return toast('Dai un nome alla stanza (almeno 2 lettere).');
    const mode = modeCreate.mode, pw = modeCreate.pw();
    if (mode === 'password' && !pwOk(pw)) return toast('La password deve avere da 4 a 32 caratteri.');
    start(s + '-' + code4(), { mode, pw: mode === 'password' ? pw : '' });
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
    let sum = 0;
    for (let i = 0; i < n; i++) { const v = dv.getInt16(2 + i * 2, true) / 32768; f[i] = v; sum += v * v; }
    const quiet = Math.sqrt(sum / n) < 0.012;
    const now = ctx.currentTime;
    let t = playhead.get(id) || 0;
    if (t < now + 0.02) t = now + 0.12; // sotto-riempimento: riparte con 120 ms di margine
    const ahead = t - now;
    // se la rete manda i pacchetti a raffica il ritardo si accumula. Lo recupero saltando le pause tra le parole,
    // mai accelerando l'audio: accelerare alza il tono e la voce diventa quella di un cartone animato
    if (ahead > 0.25 && quiet) return;
    if (ahead > 0.6) return; // ritardo troppo grande: riallineo scartando il pacchetto
    const ab = ctx.createBuffer(1, n, OUT_RATE);
    ab.copyToChannel(f, 0);
    const s = ctx.createBufferSource();
    s.buffer = ab;
    s.connect(master);
    s.start(t);
    playhead.set(id, t + ab.duration);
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

  function connect() {
    const sock = new WebSocket(wsUrl());
    sock.binaryType = 'arraybuffer';
    ws = sock;
    sock.onopen = () => {
      backoff = 1000;
      sock.send(JSON.stringify({ t: 'join', room: roomId, token: profile && profile.token, mode: joinOpts.mode, pw: joinOpts.pw || undefined }));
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
      roomMode = joinOpts.mode = MODES.includes(m.mode) ? m.mode : 'open';
      hostId = m.host || 0;
      knocks.clear();
      (Array.isArray(m.knocks) ? m.knocks : []).forEach((k) => knocks.set(k.kid, k));
      setWaiting(false);
      renderKnocks();
      sendJson({ t: 'ping', ts: Date.now() });
      setMembers(m.members);
      sendState();
      if (radarOn && !ghost && myLoc) pushLoc(true);
    } else if (m.t === 'waiting') {
      setWaiting(true);
    } else if (m.t === 'members') {
      hostId = m.host || 0;
      if (MODES.includes(m.mode)) roomMode = joinOpts.mode = m.mode;
      setMembers(m.members);
    } else if (m.t === 'knock') {
      knocks.set(m.kid, { kid: m.kid, name: String(m.name), a: m.a });
      renderKnocks();
      toast(String(m.name) + ' chiede di entrare.');
    } else if (m.t === 'knock_gone') {
      knocks.delete(m.kid); renderKnocks();
    } else if (m.t === 'knocks') {
      knocks.clear();
      (Array.isArray(m.list) ? m.list : []).forEach((k) => knocks.set(k.kid, k));
      renderKnocks();
    } else if (m.t === 'pong') {
      if (typeof m.ts === 'number') {
        const d = Math.max(0, Date.now() - m.ts);
        rtt = rtt ? Math.round(rtt * 0.6 + d * 0.4) : d;
        updateSub();
      }
    } else if (m.t === 'error') {
      if (m.code === 'bad_pw_new' && connected) return toast('La password deve avere da 4 a 32 caratteri.');
      const msg = {
        full: 'La stanza è piena (massimo 12 persone).', bad_room: 'Codice stanza non valido.', busy: 'Il servizio è pieno, riprova tra poco.',
        bad_profile: 'Il tuo profilo non è più valido: creane uno nuovo.', need_profile: 'Crea prima il tuo profilo.',
        denied: 'Chi gestisce la stanza ha rifiutato la richiesta.', timeout: 'Nessuna risposta alla richiesta: riprova più tardi.',
        too_many: 'Troppi tentativi sbagliati: riprova tra qualche minuto.', closed: 'La stanza si è chiusa.',
        bad_pw_new: 'La password deve avere da 4 a 32 caratteri.',
      }[m.code] || 'Errore di connessione.';
      const id = roomId;
      leaveRoom();
      if (m.code === 'need_password' || m.code === 'bad_password') return askPassword(id, m.code === 'bad_password');
      toast(msg);
      if (m.code === 'bad_profile' || m.code === 'need_profile') { profile = null; store('wt_profile', ''); renderProfile(); }
    }
  }

  setInterval(() => { if (inRoom) sendJson({ t: 'ping', ts: Date.now() }); }, 5000);
  setInterval(() => { if (inRoom && !connected) updateSub(); }, 1000);
  // se sei fermo il GPS non manda aggiornamenti: rimandiamo noi la posizione ogni tanto, così il radar non si "spegne"
  setInterval(() => { if (inRoom && radarOn && !ghost && myLoc) pushLoc(true); }, 5000);

  // ---------- STANZA ----------
  async function start(id, opts) {
    if (!profile) return toast('Crea prima il tuo profilo.');
    if (!validRoom(id)) return toast('Codice stanza non valido.');
    store('wt_last', id);
    stopLobby();
    joinOpts = { mode: 'open', pw: '' };
    if (opts && MODES.includes(opts.mode)) joinOpts = { mode: opts.mode, pw: opts.mode === 'password' && typeof opts.pw === 'string' ? opts.pw : '' };
    roomMode = joinOpts.mode; hostId = 0; waiting = false; knocks.clear();
    roomId = id; leaving = false; inRoom = true; members.clear(); myId = 0; connected = false; rtt = 0; downSince = Date.now();
    ensureCtx(); // va creato dentro il tocco dell'utente, altrimenti l'audio resta bloccato
    $('view-home').hidden = true;
    $('view-room').hidden = false;
    $('roomTitle').textContent = roomTitle(roomId);
    setTab('talk');
    setWaiting(false); renderKnocks(); updateAccessUI();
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
    waiting = false; knocks.clear(); hostId = 0; roomMode = 'open'; joinOpts = { mode: 'open', pw: '' };
    $('acc-sheet').hidden = true;
    unlockScreen();
    $('view-room').hidden = true;
    $('view-home').hidden = false;
    inviteMode = false;
    $('invite-box').hidden = true; $('lobby-box').hidden = false; $('create-box').hidden = false; $('join-box').hidden = false;
    showLast(roomId);
    syncLobby();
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
    syncLobby();
  });

  $('btn-share').addEventListener('click', async () => {
    const url = location.origin + location.pathname + '#r=' + roomId;
    const text = 'Entra nella mia stanza «' + roomTitle(roomId) + '» su Walkie Talkie' +
      (roomMode === 'password' ? ' (serve la password: te la do io)' : roomMode === 'request' ? ' (chiedi di entrare e ti accetto)' : '');
    try {
      if (navigator.share) { await navigator.share({ title: 'Walkie Talkie', text, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); toast('Link d’invito copiato.'); }
    catch (e) { toast('Codice stanza: ' + roomId); }
  });

  function updateSub() {
    if (waiting) { $('roomSub').textContent = 'In attesa di risposta…'; return; }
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
    renderMembers(); updateSub(); renderRadarList(); drawRadar(); updateRadarUI(); updateAccessUI();
  }

  // ---------- ACCESSO, RICHIESTE E ATTESA ----------
  function setWaiting(v) {
    waiting = v;
    $('room-main').hidden = v;
    $('wait').hidden = !v;
    $('wait-title').textContent = '«' + roomTitle(roomId) + '»';
    updateSub();
  }
  $('wait-cancel').addEventListener('click', leaveRoom);

  function updateAccessUI() {
    const b = $('btn-access');
    const amHost = !!myId && hostId === myId;
    b.hidden = !(amHost || roomMode !== 'open');
    b.classList.toggle('locked', roomMode !== 'open');
    b.innerHTML = lockSvg(roomMode !== 'open');
    b.setAttribute('aria-label', 'Accesso alla stanza: ' + MODE_NAME[roomMode].toLowerCase());
  }
  $('btn-access').addEventListener('click', () => {
    if (hostId && hostId === myId) { modeEdit.set(roomMode); $('acc-sheet').hidden = false; }
    else toast('Accesso: ' + MODE_NAME[roomMode].toLowerCase() + '. Lo cambia solo chi gestisce la stanza (la stella accanto al nome).');
  });
  $('acc-cancel').addEventListener('click', () => { $('acc-sheet').hidden = true; });
  $('acc-save').addEventListener('click', () => {
    const mode = modeEdit.mode, pw = modeEdit.pw();
    if (mode === 'password' && !pwOk(pw)) return toast('La password deve avere da 4 a 32 caratteri.');
    $('acc-sheet').hidden = true;
    if (mode === roomMode && mode !== 'password') return;
    sendJson({ t: 'setmode', mode, pw: mode === 'password' ? pw : undefined });
    joinOpts = { mode, pw: mode === 'password' ? pw : '' };
    toast('Accesso aggiornato: ' + MODE_NAME[mode].toLowerCase() + '.');
  });

  function renderKnocks() {
    const ul = $('knocks');
    ul.textContent = '';
    ul.hidden = knocks.size === 0;
    for (const [kid, k] of knocks) {
      const li = document.createElement('li');
      li.dataset.kid = String(kid);
      const t = document.createElement('span');
      t.className = 'kt';
      t.textContent = String(k.name) + ' chiede di entrare';
      const no = document.createElement('button');
      no.type = 'button'; no.className = 'no'; no.textContent = 'Rifiuta';
      const yes = document.createElement('button');
      yes.type = 'button'; yes.className = 'yes'; yes.textContent = 'Accetta';
      const answer = (ok) => { sendJson({ t: 'answer', kid, ok }); knocks.delete(kid); renderKnocks(); };
      no.addEventListener('click', () => answer(false));
      yes.addEventListener('click', () => answer(true));
      li.append(avatarEl(k.a, 'sm'), t, no, yes);
      ul.appendChild(li);
    }
  }

  function renderMembers() {
    const ul = $('members');
    ul.textContent = '';
    for (const m of members.values()) {
      const li = document.createElement('li');
      li.className = 'member' + (m.id === myId ? ' me' : '') + (m.mic ? '' : ' muted-mic') + (m.id === hostId ? ' host' : '');
      li.dataset.id = m.id;
      const av = avatarEl(m.a);
      const nm = document.createElement('span');
      nm.className = 'mname';
      nm.textContent = m.id === myId ? 'Tu' : m.name;
      li.title = m.name + (m.mic ? ' · walkie acceso' : ' · in ascolto') + (m.id === hostId ? ' · gestisce la stanza' : '');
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
      const nm = document.createElement('span');
      nm.textContent = m.name;
      who.append(avatarEl(m.a, 'sm'), nm);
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
      g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fillStyle = BG[(m.a && m.a[9]) || 0]; g.fill();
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
  $('profile-del').addEventListener('click', () => {
    if (!window.confirm('Eliminare il profilo da questo telefono? Per rientrare dovrai crearne uno nuovo.')) return;
    if (inRoom) leaveRoom();
    profile = null; store('wt_profile', ''); store('wt_name', '');
    closeSheet(); renderProfile(); $('name').value = ''; $('name').focus();
  });
  $('sheet-open').addEventListener('click', openSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden && store('wt_ok') === '1') closeSheet(); });
  if (store('wt_ok') !== '1' || /#privacy/i.test(location.hash)) openSheet();

  // ---------- PWA ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  updateTalkUI(); updateRadarUI();
})();
