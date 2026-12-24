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
const AVATAR_GLYPHS = 12; // forme dell'avatar (le disegna l'app)
const AVATAR_COLORS = 8; // colori dell'avatar (li disegna l'app)
const MAX_SIGNUPS_PER_IP = 20; // profili creati da uno stesso indirizzo in un'ora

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
/** @type {Map<string, Map<number, any>>} */
const rooms = new Map();
let counter = 0;

function newId() {
  for (let i = 0; i < 65535; i++) {
    counter = (counter % 65535) + 1;
    let used = false;
    for (const room of rooms.values()) if (room.has(counter)) { used = true; break; }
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
    g: c.g,
    c: c.c,
    mic: c.mic,
    // la modalità fantasma non si deve vedere: per gli altri è uguale a "radar spento"
    radar: c.radar && !c.ghost,
    loc: c.radar && !c.ghost && c.loc ? c.loc : null,
  };
}

// due persone con lo stesso nome nella stessa stanza: chi è arrivato dopo vede "Nome #2", così nessuno si confonde
function membersOf(room) {
  const seen = new Map();
  return [...room.values()].map((c) => {
    const k = normName(c.name);
    const n = (seen.get(k) || 0) + 1;
    seen.set(k, n);
    return publicMember(c, n > 1 ? c.name + ' #' + n : c.name);
  });
}

function broadcastMembers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const msg = JSON.stringify({ t: 'members', members: membersOf(room) });
  for (const c of room.values()) send(c, msg);
}

function leave(c) {
  if (c.locTimer) { clearTimeout(c.locTimer); c.locTimer = null; }
  if (!c.room) return;
  const roomId = c.room;
  const room = rooms.get(roomId);
  c.room = null;
  if (!room) return;
  room.delete(c.id);
  if (room.size === 0) rooms.delete(roomId);
  else broadcastMembers(roomId);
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

function b64(buf) { return Buffer.from(buf).toString('base64url'); }
function sign(body) { return crypto.createHmac('sha256', SECRET).update(body).digest('base64url'); }

function makeToken(name, g, c) {
  const body = b64(JSON.stringify({ i: crypto.randomBytes(8).toString('hex'), n: name, g, c }));
  return body + '.' + sign(body);
}

function readToken(tok) {
  if (typeof tok !== 'string' || tok.length > 400) return null;
  const [body, sig, extra] = tok.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const name = validName(p.n);
    if (!name || typeof p.i !== 'string' || !Number.isInteger(p.g) || !Number.isInteger(p.c)) return null;
    if (p.g < 0 || p.g >= AVATAR_GLYPHS || p.c < 0 || p.c >= AVATAR_COLORS) return null;
    return { pid: p.i, name, g: p.g, c: p.c };
  } catch (e) { return null; }
}

const signups = new Map(); // ip -> { start, n }
function signupAllowed(ip) {
  const now = Date.now();
  let r = signups.get(ip);
  if (!r || now - r.start > 3600000) { r = { start: now, n: 0 }; signups.set(ip, r); }
  r.n++;
  return r.n <= MAX_SIGNUPS_PER_IP;
}
setInterval(() => { const t = Date.now(); for (const [k, v] of signups) if (t - v.start > 3600000) signups.delete(k); }, 600000).unref();

function num(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

wss.on('connection', (ws, req) => {
  const fwd = String((req && req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  const ip = fwd || (req && req.socket && req.socket.remoteAddress) || '?';
  const c = {
    id: 0, ws, room: null, pid: '', name: 'Ospite', g: 0, c: 0,
    mic: false, radar: false, ghost: false, loc: null, signups: 0,
    lastLoc: 0, locTimer: null, winStart: Date.now(), winBytes: 0, alive: true,
  };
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
      for (const o of room.values()) {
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
      if (!name) return send(c, JSON.stringify({ t: 'error', code: 'bad_name' }));
      const g = Number.isInteger(m.g) && m.g >= 0 && m.g < AVATAR_GLYPHS ? m.g : -1;
      const col = Number.isInteger(m.c) && m.c >= 0 && m.c < AVATAR_COLORS ? m.c : -1;
      if (g < 0 || col < 0) return send(c, JSON.stringify({ t: 'error', code: 'bad_avatar' }));
      if (++c.signups > 3 || !signupAllowed(ip)) return send(c, JSON.stringify({ t: 'error', code: 'busy' }));
      return send(c, JSON.stringify({ t: 'profile', token: makeToken(name, g, col), name, g, c: col }));
    }

    if (m.t === 'join') {
      const roomId = String(m.room || '').toLowerCase();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(roomId) || roomId.length < 3 || roomId.length > 48) {
        return send(c, JSON.stringify({ t: 'error', code: 'bad_room' }));
      }
      const prof = readToken(m.token);
      if (!prof) return send(c, JSON.stringify({ t: 'error', code: m.token ? 'bad_profile' : 'need_profile' }));
      leave(c);
      let room = rooms.get(roomId);
      if (!room) {
        if (rooms.size >= MAX_ROOMS) return send(c, JSON.stringify({ t: 'error', code: 'busy' }));
        room = new Map();
      }
      if (room.size >= MAX_ROOM_SIZE) return send(c, JSON.stringify({ t: 'error', code: 'full' }));
      c.id = newId();
      c.pid = prof.pid; c.name = prof.name; c.g = prof.g; c.c = prof.c;
      c.mic = false; c.radar = false; c.ghost = false; c.loc = null;
      c.room = roomId;
      room.set(c.id, c);
      rooms.set(roomId, room);
      send(c, JSON.stringify({ t: 'welcome', id: c.id, room: roomId, members: membersOf(room) }));
      broadcastMembers(roomId);
      return;
    }

    if (!c.room) return;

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
    }
  });

  ws.on('close', () => leave(c));
  ws.on('error', () => { try { ws.terminate(); } catch (e) { /* ignore */ } });
});

// chiude le connessioni morte e tiene vivo il collegamento dietro ai proxy
const heartbeat = setInterval(() => {
  for (const room of rooms.values()) {
    for (const c of room.values()) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch (e) { /* ignore */ }
    }
  }
}, 25000);
heartbeat.unref();

server.listen(PORT, () => {
  console.log('Walkie Talkie in ascolto su http://localhost:' + PORT);
});

function shutdown() {
  clearInterval(heartbeat);
  for (const room of rooms.values()) for (const c of room.values()) c.ws.close(1001, 'server stop');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { server, wss, rooms };
