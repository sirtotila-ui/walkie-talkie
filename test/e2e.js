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
const AV_MAX = [4, 8, 8, 8, 6, 4, 6, 6, 4, 8];
const AV = (seed = 0) => AV_MAX.map((m, i) => (seed + i) % m);
async function reg(c, name, a = AV(0)) {
  c.send({ t: 'register', name, a });
  const p = await c.waitFor('profile', (x) => x.name === name);
  c.token = p.token;
  return p;
}
const join = (c, room, extra = {}) => c.send({ t: 'join', room, token: c.token, ...extra });

async function test(name, fn) {
  try { await fn(); console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}

(async () => {
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), KNOCK_TIMEOUT_MS: '1200', MAX_SIGNUPS_PER_IP: '500', MAX_NEW_ROOMS_PER_IP: '500' }, stdio: ['ignore', 'pipe', 'inherit'] });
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
    await reg(A, 'Anna', AV(1));
    join(A, 'frequenza-1234');
    const w = await A.waitFor('welcome');
    assert(w.id > 0);
    assert.equal(w.members.length, 1);
    assert.equal(w.members[0].name, 'Anna');
    await reg(B, 'Bruno', AV(2));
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
    const p = await reg(x, 'Giulia', AV(3));
    assert.deepEqual(p.a, AV(3));
    assert(/^[\w-]+\.[\w-]+$/.test(p.token), 'token strano');
    join(x, 'profili-0001');
    const w = await x.waitFor('welcome');
    assert.equal(w.members[0].name, 'Giulia');
    assert.deepEqual(w.members[0].a, AV(3));
    assert(!('g' in w.members[0]) && !('c' in w.members[0]) && !('color' in w.members[0]), 'i vecchi campi non esistono più');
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
    const { token } = await reg(x, 'Onesto', AV(4));
    const [body, sig] = token.split('.');
    const fake = JSON.parse(Buffer.from(body, 'base64url').toString());
    const tries = [
      Buffer.from(JSON.stringify({ ...fake, n: 'Hacker' })).toString('base64url') + '.' + sig, // nome cambiato, firma vecchia
      Buffer.from(JSON.stringify({ ...fake, a: AV(5) })).toString('base64url') + '.' + sig, // avatar cambiato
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
    await reg(x, 'Stabile', AV(6));
    join(x, 'profili-0004');
    await x.waitFor('welcome');
    x.send({ t: 'state', mic: false, radar: false, ghost: false, name: 'Cambiato', a: AV(7) });
    x.send({ t: 'rename', name: 'Cambiato' });
    await wait(200);
    const m = x.last('members') ? x.last('members').members : x.last('welcome').members;
    assert.equal(m[0].name, 'Stabile'); assert.deepEqual(m[0].a, AV(6));
    x.ws.close();
  });

  await test('nomi e avatar non validi rifiutati alla creazione del profilo', async () => {
    const x = client(); await x.open;
    const tooMany = AV(0).concat([0]), tooFew = AV(0).slice(0, 9), outOf = AV(0).map((v, i) => (i === 2 ? 8 : v)), neg = AV(0).map((v, i) => (i === 0 ? -1 : v)), frac = AV(0).map((v, i) => (i === 4 ? 1.5 : v)), str = AV(0).map((v, i) => (i === 9 ? '3' : v));
    const bad = [
      ['<b>Ciao</b>', AV(0), 'bad_name'], ['x', AV(0), 'bad_name'], ['Tu', AV(0), 'bad_name'], ['  ', AV(0), 'bad_name'], ['A'.repeat(21), AV(0), 'bad_name'],
      ['Bello', tooMany, 'bad_avatar'], ['Bello', tooFew, 'bad_avatar'], ['Bello', outOf, 'bad_avatar'], ['Bello', neg, 'bad_avatar'],
      ['Bello', frac, 'bad_avatar'], ['Bello', str, 'bad_avatar'], ['Bello', 'abc', 'bad_avatar'], ['Bello', null, 'bad_avatar'],
    ];
    for (const [name, a, code] of bad) {
      x.json.length = 0;
      x.send({ t: 'register', name, a });
      assert.equal((await x.waitFor('error', (e) => e.code === code, 1500)).code, code, name + ' ' + JSON.stringify(a));
    }
    x.ws.close();
  });

  await test('due persone con lo stesso nome nella stessa stanza si distinguono', async () => {
    const x = client(), y = client(); await Promise.all([x.open, y.open]);
    await reg(x, 'Luca', AV(0)); await reg(y, 'luca', AV(1));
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

  // ---- accesso alle stanze: password, richiesta, elenco ----
  const mk = async (name, seed = 0) => { const c = client(); await c.open; await reg(c, name, AV(seed)); return c; };
  const closeAll = (...cs) => cs.forEach((c) => { try { c.ws.close(); } catch (e) { /* ignore */ } });
  const fresh = (c) => { c.json.length = 0; };
  const reconnect = async (c) => { const n = client(); await n.open; n.token = c.token; return n; };

  await test('stanza aperta: chi entra per primo è l’host e la modalità si vede', async () => {
    const h = await mk('Capo', 1), v = await mk('Visitatore', 2);
    join(h, 'aperta-0001');
    const w = await h.waitFor('welcome');
    assert.equal(w.mode, 'open'); assert.equal(w.host, w.id);
    join(v, 'aperta-0001');
    const wv = await v.waitFor('welcome');
    assert.equal(wv.host, w.id); assert.equal(wv.mode, 'open');
    const m = await h.waitFor('members', (q) => q.members.length === 2);
    assert.equal(m.host, w.id);
    closeAll(h, v);
  });

  await test('stanza con password: serve quella giusta e non si vede mai', async () => {
    const h = await mk('Capo', 1), v = await mk('Visitatore', 2);
    join(h, 'segreta-0001', { mode: 'password', pw: 'sesamo' });
    const w = await h.waitFor('welcome');
    assert.equal(w.mode, 'password');
    join(v, 'segreta-0001');
    assert.equal((await v.waitFor('error')).code, 'need_password');
    fresh(v); join(v, 'segreta-0001', { pw: 'sbagliata' });
    assert.equal((await v.waitFor('error')).code, 'bad_password');
    assert(!v.last('welcome'));
    fresh(v); join(v, 'segreta-0001', { pw: 'sesamo' });
    const wv = await v.waitFor('welcome');
    assert.equal(wv.members.length, 2); assert.equal(wv.mode, 'password'); assert.equal(wv.host, w.id);
    assert(!JSON.stringify([...v.json, ...h.json]).includes('sesamo'), 'la password è uscita dal server');
    closeAll(h, v);
  });

  await test('password troppo corta alla creazione: la stanza non nasce', async () => {
    const h = await mk('Capo', 1);
    join(h, 'corta-0001', { mode: 'password', pw: 'ab' });
    assert.equal((await h.waitFor('error')).code, 'bad_pw_new');
    fresh(h); join(h, 'corta-0001', { mode: 'password' });
    assert.equal((await h.waitFor('error')).code, 'bad_pw_new');
    closeAll(h);
  });

  await test('troppi tentativi con la password sbagliata: si blocca anche quella giusta', async () => {
    const h = await mk('Capo', 1), v = await mk('Forzuto', 2);
    join(h, 'forziere-0001', { mode: 'password', pw: 'giusta1' });
    await h.waitFor('welcome');
    for (let i = 0; i < 6; i++) {
      fresh(v); join(v, 'forziere-0001', { pw: 'no' + i });
      assert.equal((await v.waitFor('error')).code, 'bad_password');
    }
    fresh(v); join(v, 'forziere-0001', { pw: 'giusta1' });
    assert.equal((await v.waitFor('error')).code, 'too_many');
    closeAll(h, v);
  });

  await test('su richiesta: l’host riceve la richiesta e accetta', async () => {
    const h = await mk('Host', 1), v = await mk('Bussa', 2);
    join(h, 'richiesta-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(v, 'richiesta-0001');
    await v.waitFor('waiting');
    const k = await h.waitFor('knock');
    assert.equal(k.name, 'Bussa'); assert.deepEqual(k.a, AV(2));
    await wait(150);
    assert(!v.last('welcome'), 'è entrato senza risposta');
    h.send({ t: 'answer', kid: k.kid, ok: true });
    const wv = await v.waitFor('welcome');
    assert.equal(wv.members.length, 2);
    await h.waitFor('knock_gone', (m) => m.kid === k.kid);
    closeAll(h, v);
  });

  await test('su richiesta: il rifiuto lascia fuori', async () => {
    const h = await mk('Host', 1), v = await mk('Bussa', 2);
    join(h, 'rifiuto-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(v, 'rifiuto-0001');
    const k = await h.waitFor('knock');
    h.send({ t: 'answer', kid: k.kid, ok: false });
    assert.equal((await v.waitFor('error')).code, 'denied');
    await wait(150);
    assert(!v.last('welcome'));
    assert.equal(h.last('members') ? h.last('members').members.length : 1, 1);
    closeAll(h, v);
  });

  await test('su richiesta: risponde solo l’host, la richiesta la vede solo lui', async () => {
    const h = await mk('Host', 1), m = await mk('Membro', 2), v = await mk('Bussa', 3);
    join(h, 'solohost-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(m, 'solohost-0001'); const km = await h.waitFor('knock');
    h.send({ t: 'answer', kid: km.kid, ok: true });
    await m.waitFor('welcome');
    join(v, 'solohost-0001');
    const k = await h.waitFor('knock', (q) => q.name === 'Bussa');
    await wait(150);
    assert(!m.last('knock'), 'la richiesta è arrivata a un non-host');
    m.send({ t: 'answer', kid: k.kid, ok: true }); // non è l'host: ignorato
    await wait(250);
    assert(!v.last('welcome'), 'un non-host ha fatto entrare qualcuno');
    h.send({ t: 'answer', kid: k.kid, ok: true });
    await v.waitFor('welcome');
    closeAll(h, m, v);
  });

  await test('su richiesta: senza risposta scade, e chi se ne va annulla la richiesta', async () => {
    const h = await mk('Host', 1), v = await mk('Lento', 2), w = await mk('Fugge', 3);
    join(h, 'scade-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(v, 'scade-0001');
    const k = await h.waitFor('knock', (q) => q.name === 'Lento');
    join(w, 'scade-0001');
    const k2 = await h.waitFor('knock', (q) => q.name === 'Fugge');
    w.ws.close();
    await h.waitFor('knock_gone', (q) => q.kid === k2.kid);
    assert.equal((await v.waitFor('error', () => true, 3000)).code, 'timeout');
    await h.waitFor('knock_gone', (q) => q.kid === k.kid);
    closeAll(h, v);
  });

  await test('chi è già stato accettato rientra senza bussare, anche dopo un calo di rete', async () => {
    const h = await mk('Host', 1), v = await mk('Fisso', 2);
    join(h, 'rientro-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(v, 'rientro-0001');
    const k = await h.waitFor('knock');
    h.send({ t: 'answer', kid: k.kid, ok: true });
    await v.waitFor('welcome');
    v.ws.close();
    await h.waitFor('members', (q) => q.members.length === 1);
    const v2 = await reconnect(v);
    join(v2, 'rientro-0001');
    const w = await v2.waitFor('welcome');
    assert.equal(w.members.length, 2);
    closeAll(h, v2);
  });

  await test('se l’host esce, il più anziano prende il suo posto e le richieste in attesa', async () => {
    const h = await mk('Host', 1), m = await mk('Erede', 2), v = await mk('Bussa', 3);
    join(h, 'eredita-0001', { mode: 'request' });
    const wh = await h.waitFor('welcome');
    join(m, 'eredita-0001'); const km = await h.waitFor('knock');
    h.send({ t: 'answer', kid: km.kid, ok: true });
    const wm = await m.waitFor('welcome');
    assert.equal(wm.host, wh.id);
    join(v, 'eredita-0001');
    await h.waitFor('knock', (q) => q.name === 'Bussa');
    h.ws.close();
    const upd = await m.waitFor('members', (q) => q.members.length === 1);
    assert.equal(upd.host, wm.id);
    const list = await m.waitFor('knocks');
    assert.equal(list.list.length, 1); assert.equal(list.list[0].name, 'Bussa');
    m.send({ t: 'answer', kid: list.list[0].kid, ok: true });
    await v.waitFor('welcome');
    closeAll(m, v);
  });

  await test('se la stanza si svuota, chi aspettava riceve “closed”', async () => {
    const h = await mk('Solo', 1), v = await mk('Bussa', 2);
    join(h, 'chiusa-0001', { mode: 'request' });
    await h.waitFor('welcome');
    join(v, 'chiusa-0001');
    await h.waitFor('knock');
    h.ws.close();
    assert.equal((await v.waitFor('error')).code, 'closed');
    closeAll(v);
  });

  await test('l’host cambia l’accesso: gli altri no; chi è dentro rientra liberamente', async () => {
    const h = await mk('Capo', 1), m = await mk('Dentro', 2), v = await mk('Fuori', 3);
    join(h, 'cambio-0001'); await h.waitFor('welcome');
    join(m, 'cambio-0001'); await m.waitFor('welcome');
    m.send({ t: 'setmode', mode: 'password', pw: 'nuova123' });
    await wait(200);
    join(v, 'cambio-0001');
    assert.equal((await v.waitFor('welcome')).mode, 'open', 'un non-host ha cambiato l’accesso');
    v.ws.close();
    fresh(h); h.send({ t: 'setmode', mode: 'password', pw: 'x' });
    assert.equal((await h.waitFor('error')).code, 'bad_pw_new');
    h.send({ t: 'setmode', mode: 'password', pw: 'nuova123' });
    await m.waitFor('members', (q) => q.mode === 'password');
    const f = await mk('Fuori2', 3);
    join(f, 'cambio-0001');
    assert.equal((await f.waitFor('error')).code, 'need_password');
    m.ws.close();
    const m2 = await reconnect(m);
    join(m2, 'cambio-0001');
    assert.equal((await m2.waitFor('welcome')).mode, 'password');
    closeAll(h, m2, f);
  });

  await test('cambio di accesso con richieste in attesa: aperta fa entrare, password richiede la password', async () => {
    const h = await mk('Capo', 1), a = await mk('Prima', 2), b = await mk('Seconda', 3);
    join(h, 'attesa-0001', { mode: 'request' }); await h.waitFor('welcome');
    join(a, 'attesa-0001'); join(b, 'attesa-0001');
    await h.waitFor('knock', (q) => q.name === 'Prima'); await h.waitFor('knock', (q) => q.name === 'Seconda');
    h.send({ t: 'setmode', mode: 'open' });
    await a.waitFor('welcome'); await b.waitFor('welcome');
    const c = await mk('Terza', 4), d = await mk('Quarta', 5);
    h.send({ t: 'setmode', mode: 'request' });
    await wait(150);
    join(c, 'attesa-0001'); await h.waitFor('knock', (q) => q.name === 'Terza');
    h.send({ t: 'setmode', mode: 'password', pw: 'chiave123' });
    assert.equal((await c.waitFor('error')).code, 'need_password');
    closeAll(h, a, b, c, d);
  });

  await test('elenco stanze: chi c’è dentro e come si entra, mai posizione né password', async () => {
    const h1 = await mk('Alfa', 1), m1 = await mk('Beta', 2), h2 = await mk('Gamma', 3), L = await mk('Spettatore', 5);
    join(h1, 'lista-0001'); await h1.waitFor('welcome');
    join(m1, 'lista-0001'); await m1.waitFor('welcome');
    join(h2, 'lista-0002', { mode: 'password', pw: 'chiusa-chiusa' }); await h2.waitFor('welcome');
    h1.send({ t: 'state', mic: false, radar: true, ghost: false });
    h1.send({ t: 'loc', lat: 44.41, lon: 12.2, acc: 5 });
    L.send({ t: 'lobby', token: L.token });
    const r = await L.waitFor('rooms', (q) => q.rooms.some((x) => x.id === 'lista-0002'));
    const r1 = r.rooms.find((x) => x.id === 'lista-0001'), r2 = r.rooms.find((x) => x.id === 'lista-0002');
    assert.equal(r1.mode, 'open'); assert.equal(r1.count, 2);
    assert.deepEqual(r1.members.map((x) => x.name).sort(), ['Alfa', 'Beta']);
    assert.deepEqual(r1.members.find((x) => x.name === 'Alfa').a, AV(1));
    assert.equal(r2.mode, 'password'); assert.equal(r2.count, 1);
    const raw = JSON.stringify(r);
    assert(!raw.includes('chiusa-chiusa') && !raw.includes('44.41') && !raw.includes('"loc"') && !raw.includes('"pw"'), 'dati riservati nell’elenco');
    // aggiornamenti dal vivo
    const x = await mk('Delta', 4);
    join(x, 'lista-0001');
    const r3 = await L.waitFor('rooms', (q) => (q.rooms.find((y) => y.id === 'lista-0001') || {}).count === 3);
    assert(r3.rooms.find((y) => y.id === 'lista-0001').members.some((y) => y.name === 'Delta'));
    h2.ws.close();
    const r4 = await L.waitFor('rooms', (q) => !q.rooms.some((y) => y.id === 'lista-0002'));
    assert(r4.rooms.some((y) => y.id === 'lista-0001'));
    closeAll(h1, m1, x, L);
  });

  await test('elenco stanze: serve un profilo valido', async () => {
    const x = client(); await x.open;
    x.send({ t: 'lobby' });
    assert.equal((await x.waitFor('error')).code, 'need_profile');
    fresh(x); x.send({ t: 'lobby', token: 'a.b' });
    assert.equal((await x.waitFor('error')).code, 'bad_profile');
    assert(!x.last('rooms'));
    closeAll(x);
  });


  [A, B, C].forEach((c) => { try { c.ws.close(); } catch (e) { /* ignore */ } });
  srv.kill('SIGTERM');
  console.log(failed ? '\n' + failed + ' test falliti' : '\nTutti i test del server passano');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
