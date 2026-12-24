'use strict';
// Test del server: avvia il server su una porta libera e prova il protocollo con client WebSocket veri.
const { spawn } = require('child_process');
const WebSocket = require('ws');
const assert = require('assert');
const path = require('path');

const PORT = 3100 + Math.floor(Math.random() * 500);
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
let failed = 0;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const c = { json: [], bin: [], ws: new WebSocket(URL) };
  c.ws.on('message', (d, isBinary) => (isBinary ? c.bin.push(Buffer.from(d)) : c.json.push(JSON.parse(d.toString()))));
  c.open = new Promise((res, rej) => { c.ws.on('open', res); c.ws.on('error', rej); });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  c.last = (t) => [...c.json].reverse().find((m) => m.t === t);
  c.waitFor = async (t, pred = () => true, ms = 2000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = [...c.json].reverse().find((x) => x.t === t && pred(x));
      if (m) return m;
      await wait(20);
    }
    throw new Error('timeout in attesa di ' + t);
  };
  return c;
}

// il profilo lo crea il server (register): serve a entrare nelle stanze
async function reg(c, name, g = 0, col = 0) {
  c.send({ t: 'register', name, g, c: col });
  const p = await c.waitFor('profile', (x) => x.name === name);
  c.token = p.token;
  return p;
}
const join = (c, room) => c.send({ t: 'join', room, token: c.token });

async function test(name, fn) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}

(async () => {
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => {
    srv.stdout.on('data', (d) => String(d).includes('ascolto') && res());
    srv.on('exit', () => rej(new Error('il server si è fermato')));
    setTimeout(() => rej(new Error('server non partito')), 5000);
  });
  console.log('Server su porta ' + PORT);

  const http = await fetch('http://127.0.0.1:' + PORT + '/').then(async (r) => ({ s: r.status, t: await r.text(), h: r.headers }));
  await test('serve index.html con Permissions-Policy', () => {
    assert.equal(http.s, 200);
    assert(http.t.includes('Walkie Talkie'));
    assert(/microphone=\(self\)/.test(http.h.get('permissions-policy')));
  });
  await test('/health risponde ok', async () => {
    const r = await fetch('http://127.0.0.1:' + PORT + '/health');
    assert.equal(await r.text(), 'ok');
  });
  await test('blocca path traversal', async () => {
    const net = require('net');
    const out = await new Promise((res) => {
      const s = net.connect(PORT, '127.0.0.1', () => s.write('GET /../server.js HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
      let b = ''; s.on('data', (d) => (b += d)); s.on('close', () => res(b));
    });
    assert(!out.includes("require('ws')"), 'ha servito server.js');
    assert(/HTTP\/1\.1 (403|404)/.test(out), out.split('\r\n')[0]);
  });

  const A = client(), B = client(), C = client();
  await Promise.all([A.open, B.open, C.open]);

  await test('join: welcome + members', async () => {
    await reg(A, 'Anna', 4, 1);
    join(A, 'frequenza-1234');
    const w = await A.waitFor('welcome');
    assert(w.id > 0);
    assert.equal(w.members.length, 1);
    assert.equal(w.members[0].name, 'Anna');
    await reg(B, 'Bruno', 7, 4);
    join(B, 'frequenza-1234');
    const wb = await B.waitFor('welcome');
    assert.equal(wb.members.length, 2);
    const upd = await A.waitFor('members', (m) => m.members.length === 2);
    assert(upd.members.some((m) => m.name === 'Bruno'));
  });

  await test('room non valida => errore bad_room', async () => {
    await reg(C, 'Zed');
    join(C, '../x');
    const e = await C.waitFor('error');
    assert.equal(e.code, 'bad_room');
  });

  await test('audio inoltrato solo se il walkie è acceso, con id mittente', async () => {
    const idA = A.last('welcome').id;
    const pcm = Buffer.alloc(1280, 7);
    A.ws.send(pcm); // mic spento: scartato
    await wait(150);
    assert.equal(B.bin.length, 0, 'audio inoltrato a mic spento');
    A.send({ t: 'state', mic: true, radar: false, ghost: false });
    await B.waitFor('members', (m) => m.members.find((x) => x.name === 'Anna' && x.mic));
    A.ws.send(pcm);
    await wait(150);
    assert.equal(B.bin.length, 1);
    assert.equal(B.bin[0].length, 2 + 1280);
    assert.equal(B.bin[0].readUInt16LE(0), idA);
    assert.equal(A.bin.length, 0, 'il mittente non deve riceversi');
  });

  await test('pacchetti audio non validi vengono scartati', async () => {
    const before = B.bin.length;
    A.ws.send(Buffer.alloc(3));
    A.ws.send(Buffer.alloc(20000));
    await wait(150);
    assert.equal(B.bin.length, before);
  });

  await test('radar: posizione visibile solo con radar acceso e fantasma spento', async () => {
    A.send({ t: 'loc', lat: 44.4184, lon: 12.2035, acc: 12 });
    await wait(150);
    let a = B.last('members').members.find((m) => m.name === 'Anna');
    assert.equal(a.loc, null, 'posizione condivisa a radar spento');
    A.send({ t: 'state', mic: true, radar: true, ghost: false });
    await wait(60);
    B.json.length = 0;
    A.send({ t: 'loc', lat: 44.4184, lon: 12.2035, acc: 12.4 });
    const m = await B.waitFor('members', (x) => x.members.find((y) => y.name === 'Anna' && y.loc));
    a = m.members.find((y) => y.name === 'Anna');
    assert.equal(a.loc.lat, 44.4184);
    assert.equal(a.loc.acc, 12);
    assert.equal(a.radar, true);
  });

  await test('modalità fantasma: nessuna posizione e nessuna traccia che sia attiva', async () => {
    B.json.length = 0; // solo messaggi nuovi
    A.send({ t: 'state', mic: true, radar: true, ghost: true });
    const m = await B.waitFor('members', (x) => x.members.find((y) => y.name === 'Anna' && !y.loc));
    const a = m.members.find((y) => y.name === 'Anna');
    assert.equal(a.loc, null);
    assert.equal(a.radar, false);
    assert(!('ghost' in a), 'il flag ghost non deve essere esposto');
    await wait(1100);
    A.send({ t: 'loc', lat: 1, lon: 2, acc: 5 });
    await wait(150);
    assert.equal(B.last('members').members.find((y) => y.name === 'Anna').loc, null);
  });

  await test('coordinate non valide ignorate', async () => {
    A.send({ t: 'state', mic: true, radar: true, ghost: false });
    await wait(1100);
    A.send({ t: 'loc', lat: 999, lon: 2, acc: 5 });
    A.send({ t: 'loc', lat: 'x', lon: 2 });
    await wait(150);
    assert.equal(B.last('members').members.find((y) => y.name === 'Anna').loc, null);
  });

  await test('ping/pong', async () => {
    A.send({ t: 'ping', ts: 12345 });
    const p = await A.waitFor('pong');
    assert.equal(p.ts, 12345, 'il pong deve restituire il timestamp');
  });

  await test('stanze isolate: audio non passa tra stanze diverse', async () => {
    await reg(C, 'Carla');
    join(C, 'altra-9999');
    await C.waitFor('welcome');
    const before = C.bin.length;
    A.ws.send(Buffer.alloc(640));
    await wait(150);
    assert.equal(C.bin.length, before);
  });

  await test('uscita: gli altri vengono avvisati', async () => {
    B.ws.close();
    const m = await A.waitFor('members', (x) => x.members.length === 1);
    assert.equal(m.members[0].name, 'Anna');
  });

  await test('stanza piena a 12 persone', async () => {
    const crowd = [];
    const maker = client(); await maker.open;
    const tok = (await reg(maker, 'Folla')).token;
    for (let i = 0; i < 12; i++) {
      const c = client(); await c.open;
      c.token = tok;
      join(c, 'folla-0001');
      await c.waitFor('welcome');
      crowd.push(c);
    }
    const x = client(); await x.open;
    x.token = tok;
    join(x, 'folla-0001');
    const e = await x.waitFor('error');
    assert.equal(e.code, 'full');
    [x, maker, ...crowd].forEach((c) => c.ws.close());
  });

  await test('profilo: il server restituisce nome, avatar e un token firmato', async () => {
    const x = client(); await x.open;
    const p = await reg(x, 'Giulia', 3, 6);
    assert.equal(p.g, 3); assert.equal(p.c, 6);
    assert(/^[\w-]+\.[\w-]+$/.test(p.token), 'token strano');
    join(x, 'profili-0001');
    const w = await x.waitFor('welcome');
    assert.equal(w.members[0].name, 'Giulia');
    assert.equal(w.members[0].g, 3); assert.equal(w.members[0].c, 6);
    assert(!('color' in w.members[0]), 'il colore libero non esiste più');
    x.ws.close();
  });

  await test('senza profilo non si entra', async () => {
    const x = client(); await x.open;
    x.send({ t: 'join', room: 'profili-0002', name: 'Intruso' });
    assert.equal((await x.waitFor('error')).code, 'need_profile');
    x.ws.close();
  });

  await test('nome e avatar non si possono manomettere', async () => {
    const x = client(); await x.open;
    const { token } = await reg(x, 'Onesto', 1, 1);
    const [body, sig] = token.split('.');
    const fake = JSON.parse(Buffer.from(body, 'base64url').toString());
    const tries = [
      Buffer.from(JSON.stringify({ ...fake, n: 'Hacker' })).toString('base64url') + '.' + sig, // nome cambiato, firma vecchia
      Buffer.from(JSON.stringify({ ...fake, g: 5 })).toString('base64url') + '.' + sig, // avatar cambiato
      body + '.' + 'A'.repeat(sig.length), // firma inventata
      body, 'x.y.z', '', 12345,
    ];
    for (const t of tries) {
      const y = client(); await y.open;
      y.send({ t: 'join', room: 'profili-0003', token: t });
      const e = await y.waitFor('error');
      assert(['bad_profile', 'need_profile'].includes(e.code), 'accettato un profilo falso: ' + String(t).slice(0, 30));
      y.ws.close();
    }
    x.ws.close();
  });

  await test('il nome non cambia nemmeno con messaggi inventati', async () => {
    const x = client(); await x.open;
    await reg(x, 'Stabile', 2, 2);
    join(x, 'profili-0004');
    await x.waitFor('welcome');
    x.send({ t: 'state', mic: false, radar: false, ghost: false, name: 'Cambiato', g: 9, c: 7 });
    x.send({ t: 'rename', name: 'Cambiato' });
    await wait(200);
    const m = x.last('members') ? x.last('members').members : x.last('welcome').members;
    assert.equal(m[0].name, 'Stabile'); assert.equal(m[0].g, 2); assert.equal(m[0].c, 2);
    x.ws.close();
  });

  await test('nomi non validi rifiutati alla creazione del profilo', async () => {
    const x = client(); await x.open;
    const bad = [['<b>Ciao</b>', 0, 0, 'bad_name'], ['x', 0, 0, 'bad_name'], ['Tu', 0, 0, 'bad_name'], ['  ', 0, 0, 'bad_name'], ['A'.repeat(21), 0, 0, 'bad_name'], ['Bello', 12, 0, 'bad_avatar']];
    for (const [name, g, c, code] of bad.slice(0, 3)) {
      x.send({ t: 'register', name, g, c });
      assert.equal((await x.waitFor('error', (e) => e.code === code, 1500)).code, code, name);
      x.json.length = 0;
    }
    x.ws.close();
    const y = client(); await y.open;
    for (const [name, g, c, code] of bad.slice(3)) {
      y.send({ t: 'register', name, g, c });
      assert.equal((await y.waitFor('error', (e) => e.code === code, 1500)).code, code, name);
      y.json.length = 0;
    }
    y.ws.close();
  });

  await test('due persone con lo stesso nome nella stessa stanza si distinguono', async () => {
    const x = client(), y = client(); await Promise.all([x.open, y.open]);
    await reg(x, 'Luca', 0, 0); await reg(y, 'luca', 1, 1);
    join(x, 'doppi-0001'); await x.waitFor('welcome');
    join(y, 'doppi-0001'); await y.waitFor('welcome');
    const m = await x.waitFor('members', (q) => q.members.length === 2);
    assert.deepEqual(m.members.map((q) => q.name), ['Luca', 'luca #2']);
    x.ws.close(); y.ws.close();
  });

  await test('nome con accenti e spazi accettato', async () => {
    const x = client(); await x.open;
    const p = await reg(x, 'Niccolò Ré');
    assert.equal(p.name, 'Niccolò Ré');
    x.ws.close();
  });

  [A, B, C].forEach((c) => { try { c.ws.close(); } catch (e) { /* ignore */ } });
  srv.kill('SIGTERM');
  console.log(failed ? '\n' + failed + ' test falliti' : '\nTutti i test del server passano');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
