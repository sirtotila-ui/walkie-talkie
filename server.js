'use strict';
/**
 * Walkie Talkie - server
 * - serve i file statici della web app (cartella public/)
 * - WebSocket su /ws: stanze, presenza, posizione (radar) e inoltro dell'audio
 * Tutto resta in memoria: niente database, niente registrazioni.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_ROOM_SIZE = 12;
const MAX_ROOMS = 2000;
const MAX_AUDIO_CHUNK = 16 * 1024; // byte per pacchetto audio
const MAX_AUDIO_RATE = 96 * 1024; // byte al secondo per utente
const MAX_BUFFERED = 512 * 1024; // oltre questo si scartano pacchetti audio per client lenti
// Avatar "stile Mii": 10 parti, ognuna è un numero. L'app le disegna; il server controlla solo che i numeri siano validi.
// ordine: viso, pelle, stile capelli, colore capelli, occhi, sopracciglia, bocca, accessorio, barba, sfondo
const AV_MAX = [4, 8, 8, 8, 6, 4, 6, 6, 4, 8];
const MAX_SIGNUPS_PER_IP = Number(process.env.MAX_SIGNUPS_PER_IP) || 20; // profili creati da uno stesso indirizzo in un'ora
const MAX_NEW_ROOMS_PER_IP = Number(process.env.MAX_NEW_ROOMS_PER_IP) || 30; // stanze nuove da uno stesso indirizzo in 10 minuti
const KNOCK_MS = Number(process.env.KNOCK_TIMEOUT_MS) || 90000; // quanto aspetta chi chiede di entrare
const MAX_KNOCKS = 8; // richieste in attesa per stanza
const MODES = ['open', 'password', 'request'];

// Il profilo (nome + avatar) lo crea il server e lo firma: l'app lo conserva sul telefono e lo presenta a ogni ingresso.
// Chi manomette l'app non può cambiare nome o avatar, perché la firma non tornerebbe. Il server non salva nulla.
let SECRET = process.env.PROFILE_SECRET || '';
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('PROFILE_SECRET non impostata: uso una chiave casuale, i profili si invalidano a ogni riavvio.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Non trovato');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'microphone=(self), geolocation=(self)',
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_AUDIO_CHUNK * 2 });
/**
 * Stanza: { id, members: Map<id, client>, mode, pw, host, pending: Map<kid, {c, prof, timer}>, knockSeq, allowed: Set<pid> }
 * - mode: 'open' (entra chiunque) | 'password' | 'request' (l'host accetta o rifiuta)
 * - host: chi ha creato la stanza; se esce passa al più anziano. Solo l'host accetta richieste e cambia l'accesso.
 * - allowed: chi è già entrato finché la stanza esiste può rientrare (es. dopo un calo di rete) senza richiedere di nuovo.
 */
const rooms = new Map();
const lobbySubs = new Set();
let counter = 0;

const err = (code) => JSON.stringify({ t: 'error', code });

function newId() {
  for (let i = 0; i < 65535; i++) {
    counter = (counter % 65535) + 1;
    let used = false;
    for (const room of rooms.values()) if (room.members.has(counter)) { used = true; break; }
    if (!used) return counter;
  }
  return 0;
}

function send(c, data, opts) {
  if (c.ws.readyState === 1) c.ws.send(data, opts);
}

function publicMember(c, name) {
  return {
    id: c.id,
    name: name || c.name,
    a: c.a,
    mic: c.mic,
    // la modalità fantasma non si deve vedere: per gli altri è uguale a "radar spento"
    radar: c.radar && !c.ghost,
    loc: c.radar && !c.ghost && c.loc ? c.loc : null,
  };
}

// due persone con lo stesso nome nella stessa stanza: chi è arrivato dopo vede "Nome #2", così nessuno si confonde
function membersOf(room) {
  const seen = new Map();
  return [...room.members.values()].map((c) => {
    const k = normName(c.name);
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    return publicMember(c, n > 1 ? c.name + ' #' + n : c.name);
  });
}

function broadcastMembers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const msg = JSON.stringify({ t: 'members', members: membersOf(room), host: room.host, mode: room.mode });
  for (const c of room.members.values()) send(c, msg);
}

// ---- elenco delle stanze (lobby): tutti vedono quali stanze ci sono e chi c'è dentro, mai la posizione ----
let lobbyTimer = null;
let lastLobby = '';
function lobbyPayload() {
  const list = [];
  for (const room of rooms.values()) {
    const ms = membersOf(room);
    list.push({ id: room.id, mode: room.mode, count: ms.length, members: ms.slice(0, 6).map((m) => ({ name: m.name, a: m.a })) });
  }
  list.sort((x, y) => y.count - x.count || (x.id < y.id ? -1 : 1));
  return JSON.stringify({ t: 'rooms', rooms: list.slice(0, 100) });
}
function lobbyChanged() {
  if (lobbyTimer || !lobbySubs.size) return;
  lobbyTimer = setTimeout(() => {
    lobbyTimer = null;
    const p = lobbyPayload();
    if (p === lastLobby) return;
    lastLobby = p;
    for (const c of lobbySubs) send(c, p);
  }, 250);
}

// ---- richieste di ingresso ----
function knockList(room) {
  return [...room.pending.entries()].map(([kid, k]) => ({ kid, name: k.prof.name, a: k.prof.a }));
}
function sendHost(room, obj) {
  const h = room.members.get(room.host);
  if (h) send(h, JSON.stringify(obj));
}
function cancelKnock(c) {
  if (!c.knock) return;
  const { room: rid, kid } = c.knock;
  c.knock = null;
  const room = rooms.get(rid);
  const k = room && room.pending.get(kid);
  if (!k) return;
  clearTimeout(k.timer);
  room.pending.delete(kid);
  sendHost(room, { t: 'knock_gone', kid });
}

function admit(c, room, prof) {
  lobbySubs.delete(c);
  c.id = newId();
  c.pid = prof.pid; c.name = prof.name; c.a = prof.a;
  c.mic = false; c.radar = false; c.ghost = false; c.loc = null; c.knock = null;
  c.room = room.id;
  room.members.set(c.id, c);
  if (!room.members.has(room.host)) room.host = c.id;
  room.allowed.add(prof.pid);
  send(c, JSON.stringify({
    t: 'welcome', id: c.id, room: room.id, mode: room.mode, host: room.host, members: membersOf(room),
    knocks: room.host === c.id ? knockList(room) : [],
  }));
  broadcastMembers(room.id);
  lobbyChanged();
}

function closeRoom(room) {
  for (const k of room.pending.values()) { clearTimeout(k.timer); k.c.knock = null; send(k.c, err('closed')); }
  room.pending.clear();
  rooms.delete(room.id);
}

function leave(c) {
  if (c.locTimer) { clearTimeout(c.locTimer); c.locTimer = null; }
  cancelKnock(c);
  if (!c.room) return;
  const room = rooms.get(c.room);
  const rid = c.room;
  c.room = null;
  if (!room) return;
  room.members.delete(c.id);
  if (room.members.size === 0) closeRoom(room);
  else {
    if (room.host === c.id) {
      room.host = room.members.keys().next().value; // il più anziano diventa host
      sendHost(room, { t: 'knocks', list: knockList(room) });
    }
    broadcastMembers(rid);
  }
  lobbyChanged();
}

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,19}$/u;
const RESERVED = new Set(['tu', 'ospite', 'admin', 'walkie', 'walkie talkie', 'bright creations', 'server']);

function normName(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// nome valido: 2-20 caratteri tra lettere, numeri, spazio . _ -
function validName(v) {
  const n = String(v || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!NAME_RE.test(n) || RESERVED.has(normName(n))) return '';
  return n;
}

// avatar valido: 10 numeri interi, ognuno dentro il suo limite
function validAvatar(a) {
  if (!Array.isArray(a) || a.length !== AV_MAX.length) return null;
  for (let i = 0; i < a.length; i++) if (!Number.isInteger(a[i]) || a[i] < 0 || a[i] >= AV_MAX[i]) return null;
  return a.slice();
}

function b64(buf) { return Buffer.from(buf).toString('base64url'); }
function sign(body) { return crypto.createHmac('sha256', SECRET).update(body).digest('base64url'); }

function makeToken(name, a) {
  const body = b64(JSON.stringify({ i: crypto.randomBytes(8).toString('hex'), n: name, a }));
  return body + '.' + sign(body);
}

function readToken(tok) {
  if (typeof tok !== 'string' || tok.length > 500) return null;
  const [body, sig, extra] = tok.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const name = validName(p.n);
    const a = validAvatar(p.a);
    if (!name || !a || typeof p.i !== 'string') return null;
    return { pid: p.i, name, a };
  } catch (e) { return null; }
}

// contatori a finestra, per limitare profili creati, stanze create e password sbagliate
function makeLimiter(max, ms) {
  const m = new Map();
  const get = (k) => {
    const now = Date.now();
    let r = m.get(k);
    if (!r || now - r.s > ms) { r = { s: now, n: 0 }; m.set(k, r); }
    return r;
  };
  setInterval(() => { const t = Date.now(); for (const [k, v] of m) if (t - v.s > ms) m.delete(k); }, Math.max(ms, 60000)).unref();
  return { hit: (k) => ++get(k).n <= max, over: (k) => get(k).n >= max, add: (k) => { get(k).n++; } };
}
const signupLimit = makeLimiter(MAX_SIGNUPS_PER_IP, 3600000);
const newRoomLimit = makeLimiter(MAX_NEW_ROOMS_PER_IP, 600000);
const pwFailIp = makeLimiter(15, 600000);
const pwFailRoom = makeLimiter(6, 300000);

// password della stanza: si conserva solo l'impronta (scrypt), mai il testo
function validPw(v) { return typeof v === 'string' && v.length >= 4 && v.length <= 32 ? v : ''; }
function hashPw(pw) { const salt = crypto.randomBytes(16); return { salt, hash: crypto.scryptSync(pw, salt, 32) }; }
function checkPw(room, pw) {
  if (!room.pw) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(pw, room.pw.salt, 32), room.pw.hash);
}

function num(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

wss.on('connection', (ws, req) => {
  const fwd = String((req && req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  const ip = fwd || (req && req.socket && req.socket.remoteAddress) || '?';
  const c = {
    id: 0, ws, room: null, pid: '', name: 'Ospite', a: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    mic: false, radar: false, ghost: false, loc: null, signups: 0, knock: null,
    lastLoc: 0, locTimer: null, winStart: Date.now(), winBytes: 0, alive: true, born: Date.now(),
  };
  ws._c = c;
  ws.on('pong', () => { c.alive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      // audio PCM16 mono 16 kHz: va inoltrato agli altri della stanza
      if (!c.room || !c.mic) return;
      const len = data.length;
      if (len < 2 || len > MAX_AUDIO_CHUNK || len % 2) return;
      const now = Date.now();
      if (now - c.winStart >= 1000) { c.winStart = now; c.winBytes = 0; }
      c.winBytes += len;
      if (c.winBytes > MAX_AUDIO_RATE) return;
      const room = rooms.get(c.room);
      if (!room) return;
      const out = Buffer.allocUnsafe(2 + len);
      out.writeUInt16LE(c.id, 0);
      data.copy(out, 2);
      for (const o of room.members.values()) {
        if (o === c || o.ws.readyState !== 1 || o.ws.bufferedAmount > MAX_BUFFERED) continue;
        o.ws.send(out, { binary: true });
      }
      return;
    }

    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;

    if (m.t === 'register') {
      // crea il profilo: nome e avatar si scelgono una volta sola, poi li firma il server
      const name = validName(m.name);
      if (!name) return send(c, err('bad_name'));
      const a = validAvatar(m.a);
      if (!a) return send(c, err('bad_avatar'));
      if (++c.signups > 3 || !signupLimit.hit(ip)) return send(c, err('busy'));
      return send(c, JSON.stringify({ t: 'profile', token: makeToken(name, a), name, a }));
    }

    if (m.t === 'lobby') {
      // elenco live delle stanze: serve un profilo valido
      const prof = readToken(m.token);
      if (!prof) return send(c, err(m.token ? 'bad_profile' : 'need_profile'));
      leave(c);
      lobbySubs.add(c);
      send(c, lobbyPayload());
      return;
    }

    if (m.t === 'join') {
      const roomId = String(m.room || '').toLowerCase();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(roomId) || roomId.length < 3 || roomId.length > 48) return send(c, err('bad_room'));
      const prof = readToken(m.token);
      if (!prof) return send(c, err(m.token ? 'bad_profile' : 'need_profile'));
      leave(c);
      lobbySubs.delete(c);
      let room = rooms.get(roomId);
      if (!room) {
        // stanza nuova: chi entra per primo la crea e ne sceglie l'accesso
        if (rooms.size >= MAX_ROOMS || !newRoomLimit.hit(ip)) return send(c, err('busy'));
        const mode = MODES.includes(m.mode) ? m.mode : 'open';
        let pw = null;
        if (mode === 'password') {
          const p = validPw(m.pw);
          if (!p) return send(c, err('bad_pw_new'));
          pw = hashPw(p);
        }
        room = { id: roomId, members: new Map(), mode, pw, host: 0, pending: new Map(), knockSeq: 0, allowed: new Set() };
        rooms.set(roomId, room);
        return admit(c, room, prof);
      }
      if (room.members.size >= MAX_ROOM_SIZE) return send(c, err('full'));
      if (room.mode === 'open' || room.allowed.has(prof.pid)) return admit(c, room, prof);
      if (room.mode === 'password') {
        if (typeof m.pw !== 'string' || m.pw === '') return send(c, err('need_password'));
        const key = ip + '|' + roomId;
        if (pwFailIp.over(ip) || pwFailRoom.over(key)) return send(c, err('too_many'));
        if (m.pw.length > 64 || !checkPw(room, m.pw)) {
          pwFailIp.add(ip); pwFailRoom.add(key);
          return send(c, err('bad_password'));
        }
        return admit(c, room, prof);
      }
      // su richiesta: l'host decide
      if (room.pending.size >= MAX_KNOCKS) return send(c, err('busy'));
      const kid = ++room.knockSeq;
      const timer = setTimeout(() => {
        if (!room.pending.delete(kid)) return;
        c.knock = null;
        send(c, err('timeout'));
        sendHost(room, { t: 'knock_gone', kid });
      }, KNOCK_MS);
      room.pending.set(kid, { c, prof, timer });
      c.knock = { room: roomId, kid };
      send(c, JSON.stringify({ t: 'waiting' }));
      sendHost(room, { t: 'knock', kid, name: prof.name, a: prof.a });
      return;
    }

    if (!c.room) return;
    const room = rooms.get(c.room);
    if (!room) return;

    if (m.t === 'state') {
      if (typeof m.mic === 'boolean') c.mic = m.mic;
      if (typeof m.radar === 'boolean') c.radar = m.radar;
      if (typeof m.ghost === 'boolean') c.ghost = m.ghost;
      if (!c.radar || c.ghost) c.loc = null;
      broadcastMembers(c.room);
    } else if (m.t === 'loc') {
      if (!c.radar || c.ghost) return;
      if (!num(m.lat, -90, 90) || !num(m.lon, -180, 180)) return;
      c.loc = { lat: m.lat, lon: m.lon, acc: num(m.acc, 0, 100000) ? Math.round(m.acc) : null };
      // al massimo un aggiornamento al secondo verso gli altri; l'ultimo valore arriva comunque, appena scade l'attesa
      const wait = 1000 - (Date.now() - c.lastLoc);
      if (wait <= 0) {
        c.lastLoc = Date.now();
        broadcastMembers(c.room);
      } else if (!c.locTimer) {
        c.locTimer = setTimeout(() => {
          c.locTimer = null;
          c.lastLoc = Date.now();
          if (c.room) broadcastMembers(c.room);
        }, wait);
      }
    } else if (m.t === 'ping') {
      send(c, JSON.stringify({ t: 'pong', ts: typeof m.ts === 'number' ? m.ts : undefined }));
    } else if (m.t === 'answer') {
      // l'host accetta o rifiuta chi ha chiesto di entrare
      if (room.host !== c.id) return;
      const k = room.pending.get(m.kid);
      if (!k) return;
      clearTimeout(k.timer);
      room.pending.delete(m.kid);
      k.c.knock = null;
      send(c, JSON.stringify({ t: 'knock_gone', kid: m.kid }));
      if (m.ok !== true) return send(k.c, err('denied'));
      if (room.members.size >= MAX_ROOM_SIZE) return send(k.c, err('full'));
      admit(k.c, room, k.prof);
    } else if (m.t === 'setmode') {
      // l'host cambia l'accesso: chi è dentro resta, chi era entrato prima ma ora è fuori deve ripassare dal nuovo controllo
      if (room.host !== c.id || !MODES.includes(m.mode)) return;
      let pw = null;
      if (m.mode === 'password') {
        const p = validPw(m.pw);
        if (!p) return send(c, err('bad_pw_new'));
        pw = hashPw(p);
      }
      room.mode = m.mode; room.pw = pw;
      room.allowed = new Set([...room.members.values()].map((x) => x.pid));
      // chi aspettava: se ora è aperta entra, se ora serve la password gli si chiede
      for (const [kid, k] of [...room.pending]) {
        if (room.mode === 'request') continue;
        clearTimeout(k.timer); room.pending.delete(kid); k.c.knock = null;
        if (room.mode === 'open' && room.members.size < MAX_ROOM_SIZE) admit(k.c, room, k.prof);
        else send(k.c, err(room.mode === 'open' ? 'full' : 'need_password'));
        send(c, JSON.stringify({ t: 'knock_gone', kid }));
      }
      broadcastMembers(room.id);
      lobbyChanged();
    }
  });

  ws.on('close', () => { lobbySubs.delete(c); leave(c); });
  ws.on('error', () => { try { ws.terminate(); } catch (e) { /* ignore */ } });
});

// chiude le connessioni morte e tiene vivo il collegamento dietro ai proxy
const heartbeat = setInterval(() => {
  const now = Date.now();
  wss.clients.forEach((ws) => {
    const c = ws._c;
    if (!c) return;
    // un collegamento che non entra né in una stanza né nell'elenco entro due minuti non serve a niente
    if (!c.alive || (!c.room && !c.knock && !lobbySubs.has(c) && now - c.born > 120000)) { ws.terminate(); return; }
    c.alive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
  });
}, 25000);
heartbeat.unref();

server.listen(PORT, () => {
  console.log('Walkie Talkie in ascolto su http://localhost:' + PORT);
});

function shutdown() {
  clearInterval(heartbeat);
  wss.clients.forEach((ws) => ws.close(1001, 'server stop'));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { server, wss, rooms };
