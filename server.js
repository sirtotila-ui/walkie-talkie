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
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_ROOM_SIZE = 12;
const MAX_ROOMS = 2000;
const MAX_AUDIO_CHUNK = 16 * 1024; // byte per pacchetto audio
const MAX_AUDIO_RATE = 96 * 1024; // byte al secondo per utente
const MAX_BUFFERED = 512 * 1024; // oltre questo si scartano pacchetti audio per client lenti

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

function publicMember(c) {
  return {
    id: c.id,
    name: c.name,
    color: c.color,
    mic: c.mic,
    // la modalità fantasma non si deve vedere: per gli altri è uguale a "radar spento"
    radar: c.radar && !c.ghost,
    loc: c.radar && !c.ghost && c.loc ? c.loc : null,
  };
}

function broadcastMembers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const msg = JSON.stringify({ t: 'members', members: [...room.values()].map(publicMember) });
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

function cleanName(v) {
  return String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || 'Ospite';
}

function num(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

wss.on('connection', (ws) => {
  const c = {
    id: 0, ws, room: null, name: 'Ospite', color: '#A78BFA',
    mic: false, radar: false, ghost: false, loc: null,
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

    if (m.t === 'join') {
      const roomId = String(m.room || '').toLowerCase();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(roomId) || roomId.length < 3 || roomId.length > 48) {
        return send(c, JSON.stringify({ t: 'error', code: 'bad_room' }));
      }
      leave(c);
      let room = rooms.get(roomId);
      if (!room) {
        if (rooms.size >= MAX_ROOMS) return send(c, JSON.stringify({ t: 'error', code: 'busy' }));
        room = new Map();
      }
      if (room.size >= MAX_ROOM_SIZE) return send(c, JSON.stringify({ t: 'error', code: 'full' }));
      c.id = newId();
      c.name = cleanName(m.name);
      c.color = /^#[0-9a-fA-F]{6}$/.test(m.color || '') ? m.color : '#A78BFA';
      c.mic = false; c.radar = false; c.ghost = false; c.loc = null;
      c.room = roomId;
      room.set(c.id, c);
      rooms.set(roomId, room);
      send(c, JSON.stringify({ t: 'welcome', id: c.id, room: roomId, members: [...room.values()].map(publicMember) }));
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
