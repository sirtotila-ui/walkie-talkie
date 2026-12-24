'use strict';
// Test completo nel browser: due persone (due contesti Chrome) con microfono finto e GPS finto.
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PORT = 3700 + Math.floor(Math.random() * 200);
// CROSS=1: l'app sta su un altro indirizzo (come su Vercel, senza barra finale) e parla con il server su PORT.
const CROSS = process.env.CROSS === '1';
const SITE_PORT = PORT + 300;
const APP_PATH = '/bright/walkie-talkie/app';
const BASE = CROSS ? 'http://localhost:' + SITE_PORT + APP_PATH : 'http://localhost:' + PORT + '/';
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function test(name, fn) {
  try { await fn(); console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}
async function until(fn, ms = 6000, what = 'condizione') {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { /* riprova */ } await wait(100); }
  throw new Error('timeout: ' + what);
}

// avatar di prova: 10 numeri (viso, pelle, capelli, colore capelli, occhi, sopracciglia, bocca, accessorio, barba, sfondo)
const AV_ANNA = [2, 3, 6, 5, 3, 2, 1, 4, 2, 3];
const AV_BRUNO = [1, 5, 3, 2, 4, 1, 5, 2, 1, 5];
const AV_CARLA = [3, 1, 5, 4, 2, 3, 0, 1, 0, 1];
const AV_DARIO = [0, 6, 1, 0, 0, 0, 2, 5, 3, 4];
const PART_TAB = { 0: 0, 1: 0, 2: 1, 3: 1, 4: 2, 5: 2, 6: 3, 8: 3, 7: 4, 9: 5 }; // in quale sezione dell'editor sta ogni parte
// crea il profilo dalla home: nome e avatar scelto parte per parte nell'editor
async function makeProfile(P, name, a = AV_BRUNO) {
  await P.fill('#name', name);
  for (let tab = 0; tab < 6; tab++) {
    await P.click('#av-tabs button:nth-child(' + (tab + 1) + ')');
    for (const part of Object.keys(PART_TAB).filter((k) => PART_TAB[k] === tab)) {
      await P.click('#av-opts button[data-part="' + part + '"][data-k="' + a[part] + '"]');
    }
  }
  await P.click('#btn-profile');
  await until(async () => !(await P.isHidden('#profile-card')), 6000, 'profilo creato');
}

(async () => {
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => { srv.stdout.on('data', (d) => String(d).includes('ascolto') && res()); setTimeout(() => rej(new Error('server non partito')), 5000); });

  let site = null;
  if (CROSS) {
    const http = require('http'); const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-site-'));
    for (const f of fs.readdirSync(path.join(__dirname, '..', 'public'))) {
      const from = path.join(__dirname, '..', 'public', f);
      if (fs.statSync(from).isDirectory()) { fs.cpSync(from, path.join(dir, f), { recursive: true }); continue; }
      fs.copyFileSync(from, path.join(dir, f));
    }
    fs.writeFileSync(path.join(dir, 'config.js'), "window.WALKIE_SERVER = 'http://localhost:" + PORT + "';\n");
    const idx = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace('<head>', '<head>\n<base href="' + APP_PATH + '/">');
    fs.writeFileSync(path.join(dir, 'index.html'), idx);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    site = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === APP_PATH || p === APP_PATH + '/') p = APP_PATH + '/index.html';
      if (!p.startsWith(APP_PATH + '/')) { res.writeHead(404); return res.end('no'); }
      const file = path.join(dir, p.slice(APP_PATH.length + 1));
      if (!file.startsWith(dir) || !fs.existsSync(file)) { res.writeHead(404); return res.end('no'); }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    }).listen(SITE_PORT);
  }

  const exe = process.env.CHROME || '/usr/bin/google-chrome';
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  const mk = async (geo) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'it-IT',
      permissions: ['microphone', 'geolocation'], geolocation: geo,
    });
    await ctx.addInitScript(() => { try { localStorage.setItem('wt_ok', '1'); } catch (e) { /* ignora */ } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    return { ctx, page, errors };
  };
  const anna = await mk({ latitude: 44.4184, longitude: 12.2035, accuracy: 10 });
  const bruno = await mk({ latitude: 44.4274, longitude: 12.2135, accuracy: 10 }); // ~1,3 km

  const carla = await mk({ latitude: 44.42, longitude: 12.21, accuracy: 10 });
  const dario = await mk({ latitude: 44.43, longitude: 12.22, accuracy: 10 });
  const A = anna.page, B = bruno.page, C = carla.page, D = dario.page;
  let roomUrl;

  await test('la home chiede prima di creare il profilo', async () => {
    await A.goto(BASE);
    assert(!(await A.isHidden('#profile-new')), 'creazione profilo nascosta');
    assert(await A.isHidden('#form-home'), 'si può creare una stanza senza profilo');
    await A.fill('#name', 'Anna');
    await A.screenshot({ path: path.join(SHOTS, '00-profilo.png') });
  });

  await test('editor avatar: sei sezioni, anteprima, scelta e "Casuale"', async () => {
    assert.equal(await A.locator('#av-tabs button').count(), 6);
    assert.equal(await A.locator('#av-preview svg').count(), 1, 'manca l’anteprima');
    const rows = [2, 2, 2, 2, 1, 1];
    for (let t = 0; t < 6; t++) {
      await A.click('#av-tabs button:nth-child(' + (t + 1) + ')');
      assert.equal(await A.locator('#av-opts .av-row').count(), rows[t], 'righe nella sezione ' + t);
      assert.equal(await A.getAttribute('#av-tabs button:nth-child(' + (t + 1) + ')', 'aria-selected'), 'true');
      await A.screenshot({ path: path.join(SHOTS, 'editor-' + t + '.png') });
    }
    await A.click('#av-tabs button:nth-child(1)');
    await A.click('#av-opts button[data-part="0"][data-k="2"]');
    assert.equal(await A.getAttribute('#av-opts button[data-part="0"][data-k="2"]', 'aria-checked'), 'true');
    assert.equal(await A.locator('#av-opts button[data-part="0"][aria-checked=true]').count(), 1);
    const snap = async () => A.evaluate(() => [...document.querySelectorAll('#av-opts button[aria-checked=true]')].map((b) => b.dataset.part + ':' + b.dataset.k).join(','));
    const first = await snap();
    let changed = false;
    for (let i = 0; i < 8 && !changed; i++) { await A.click('#av-rand'); changed = (await snap()) !== first; }
    assert(changed, '"Casuale" non cambia niente');
    // nessuna sezione esce dallo schermo
    assert(await A.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'scroll orizzontale nell’editor');
  });

  await test('nomi non validi vengono rifiutati', async () => {
    await A.fill('#name', 'x');
    await A.click('#btn-profile');
    await wait(300);
    assert(!(await A.isHidden('#profile-new')), 'ha accettato un nome di una lettera');
    assert(/da 2 a 20/.test(await A.textContent('#toast')));
  });

  await test('Anna crea il profilo: poi nome e avatar sono bloccati', async () => {
    await makeProfile(A, 'Anna', AV_ANNA);
    assert.equal(await A.textContent('#profile-name'), 'Anna');
    assert(await A.isHidden('#profile-new'), 'la creazione del profilo è ancora aperta');
    assert(await A.isHidden('#name'), 'il campo nome è ancora modificabile');
    assert.equal(await A.inputValue('#roomName'), 'Frequenza');
    await A.screenshot({ path: path.join(SHOTS, '01-home.png') });
  });

  await test('il profilo resta dopo il ricaricamento', async () => {
    await A.reload();
    await until(async () => !(await A.isHidden('#profile-card')), 4000, 'profilo dopo reload');
    assert.equal(await A.textContent('#profile-name'), 'Anna');
    assert(await A.isHidden('#name'));
  });

  await test('Anna crea la stanza ed entra', async () => {
    await A.click('#chips .chip:nth-child(2)'); // Il Covo
    await A.click('button[data-action=create]');
    await until(async () => !(await A.isHidden('#view-room')), 4000, 'vista stanza');
    roomUrl = A.url();
    assert(/#r=il-covo-\d{4}$/.test(roomUrl), roomUrl);
    assert.equal(await A.textContent('#roomTitle'), 'Il Covo');
    await until(async () => (await A.locator('#members .member').count()) === 1, 4000, 'un membro');
  });

  await test('Bruno entra dal link d’invito', async () => {
    await B.goto(roomUrl);
    assert(!(await B.isHidden('#profile-new')), 'senza profilo non si deve poter entrare');
    await makeProfile(B, 'Bruno', AV_BRUNO);
    assert(!(await B.isHidden('#invite-box')), 'box invito nascosto');
    await B.click('#btn-invite');
    await until(async () => (await B.locator('#members .member').count()) === 2, 4000, 'due membri su B');
    await until(async () => (await A.locator('#members .member').count()) === 2, 4000, 'due membri su A');
    await A.screenshot({ path: path.join(SHOTS, '02-stanza-spenta.png') });
  });

  await test('gli avatar scelti si vedono agli altri', async () => {
    const m = await B.evaluate(() => window.__wt.members().find((x) => x.name === 'Anna'));
    assert.deepEqual(m.a, AV_ANNA);
    const av = B.locator('#members .member:not(.me) .av');
    assert.equal(await av.locator('svg').count(), 1, 'manca il personaggio dell’avatar');
    assert.equal(await av.evaluate((e) => getComputedStyle(e).getPropertyValue('--c').trim()), '#F0ABFC');
    await B.screenshot({ path: path.join(SHOTS, '02b-avatar.png') });
  });

  await test('walkie spento: nessun audio parte', async () => {
    await wait(800);
    const tx = await A.evaluate(() => window.__wt.stats.tx);
    assert.equal(tx, 0);
  });

  await test('Anna accende il walkie: Bruno riceve audio e vede che parla', async () => {
    await A.click('#talk');
    await until(async () => (await A.getAttribute('#talk', 'aria-pressed')) === 'true', 4000, 'pulsante acceso');
    // il microfono finto di Chrome emette un "bip" ogni secondo
    await until(async () => (await A.evaluate(() => window.__wt.stats.tx)) > 10, 8000, 'pacchetti inviati da Anna');
    await until(async () => (await B.evaluate(() => window.__wt.stats.rx)) > 10, 8000, 'pacchetti ricevuti da Bruno');
    await until(async () => (await B.locator('#members .member.talking').count()) >= 1, 4000, 'anello "sta parlando"');
    await B.screenshot({ path: path.join(SHOTS, '03-bruno-ascolta.png') });
    await A.screenshot({ path: path.join(SHOTS, '03b-anna-acceso.png') });
  });

  await test('Anna non riceve il proprio audio', async () => {
    assert.equal(await A.evaluate(() => window.__wt.stats.rx), 0);
  });

  await test('Bruno vede Anna con il walkie acceso', async () => {
    const m = await B.evaluate(() => window.__wt.members().find((x) => x.name === 'Anna'));
    assert.equal(m.mic, true);
  });

  await test('spegnere il walkie ferma l’invio e rilascia il microfono', async () => {
    await A.click('#talk');
    await until(async () => (await A.getAttribute('#talk', 'aria-pressed')) === 'false', 4000);
    await wait(400);
    const t1 = await A.evaluate(() => window.__wt.stats.tx);
    await wait(1500);
    const t2 = await A.evaluate(() => window.__wt.stats.tx);
    assert.equal(t2, t1, 'invia ancora dopo lo spegnimento');
    const m = await B.evaluate(() => window.__wt.members().find((x) => x.name === 'Anna'));
    assert.equal(m.mic, false);
  });

  await test('il ping in ms compare nella stanza', async () => {
    await until(async () => / · \d+ ms/.test(await B.textContent('#roomSub')), 6000, 'ping visibile');
  });

  await test('buffer di ascolto: il ritardo rientra senza mai alzare il tono', async () => {
    const r = await B.evaluate(async () => {
      const rates = [];
      const orig = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) { rates.push(this.playbackRate.value); return orig.apply(this, a); };
      const mk = (amp) => {
        const b = new ArrayBuffer(2 + 640 * 2); const dv = new DataView(b); dv.setUint16(0, 999, true);
        for (let i = 0; i < 640; i++) dv.setInt16(2 + i * 2, Math.round(amp * Math.sin(i / 6) * 32767), true);
        return b;
      };
      // 1) raffica di pause: vengono saltate, il ritardo non si accumula
      for (let i = 0; i < 14; i++) window.__wt.playChunk(mk(0));
      const startQuiet = window.__wt.ahead(999);
      for (let i = 0; i < 100; i++) { await new Promise((res) => setTimeout(res, 40)); window.__wt.playChunk(mk(0)); }
      const endQuiet = window.__wt.ahead(999);
      // 2) raffica di voce: non si accelera, al massimo si riallinea
      for (let i = 0; i < 20; i++) window.__wt.playChunk(mk(0.3));
      const startVoice = window.__wt.ahead(999);
      AudioBufferSourceNode.prototype.start = orig;
      return { startQuiet, endQuiet, startVoice, rates, state: window.__wt.ctxState() };
    });
    assert.equal(r.state, 'running');
    assert(r.startQuiet <= 0.3, 'pause non saltate ' + r.startQuiet);
    assert(r.endQuiet < 0.3, 'ritardo finale ' + r.endQuiet);
    assert(r.startVoice > 0.4 && r.startVoice <= 0.65, 'dopo la raffica di voce ' + r.startVoice);
    assert(r.rates.length > 20 && r.rates.every((x) => x === 1), 'velocità di ascolto alterata: ' + [...new Set(r.rates)]);
  });

  await test('radar: i due si vedono con la distanza giusta (~1,3 km)', async () => {
    await A.click('#tab-radar');
    await B.click('#tab-radar');
    await A.click('#btn-radar');
    await B.click('#btn-radar');
    await until(async () => /km/.test(await A.textContent('#radar-list')), 8000, 'distanza su A');
    const t = await A.textContent('#radar-list');
    assert(/Bruno/.test(t), t);
    const km = parseFloat((t.match(/(\d+,\d+) km/) || [])[1].replace(',', '.'));
    assert(km > 1.1 && km < 1.5, 'distanza ' + km);
    assert(/1 amico visibile/.test(await A.textContent('#radar-status')), await A.textContent('#radar-status'));
    await A.screenshot({ path: path.join(SHOTS, '04-radar.png') });
    await B.screenshot({ path: path.join(SHOTS, '05-radar-bruno.png') });
  });

  await test('modalità fantasma: Bruno non vede più Anna ma Anna vede ancora Bruno', async () => {
    await A.click('#btn-ghost');
    assert.equal(await A.getAttribute('#btn-ghost', 'aria-checked'), 'true');
    await until(async () => /posizione non condivisa/.test(await B.textContent('#radar-list')), 5000, 'Bruno non vede Anna');
    assert(/km/.test(await A.textContent('#radar-list')), 'Anna ha perso Bruno');
    assert(/invisibile/.test(await A.textContent('#radar-status')));
    await A.screenshot({ path: path.join(SHOTS, '06-fantasma.png') });
    await A.click('#btn-ghost');
    await until(async () => /km/.test(await B.textContent('#radar-list')), 6000, 'Bruno rivede Anna');
  });

  await test('radar spento: la posizione sparisce per gli altri', async () => {
    await A.click('#btn-radar');
    await until(async () => !/km/.test(await B.textContent('#radar-list')), 5000, 'posizione rimossa');
  });

  await test('Anna esce: Bruno la vede sparire; poi può rientrare dall’ultimo accesso', async () => {
    await A.click('#btn-leave');
    await until(async () => (await B.locator('#members .member').count()) === 1, 4000, 'Bruno resta solo');
    assert.equal(await A.isHidden('#btn-last'), false);
    await A.click('#btn-last');
    await until(async () => (await B.locator('#members .member').count()) === 2, 4000, 'Anna rientra');
  });

  await test('riconnessione: se cade il collegamento Bruno rientra da solo nella stanza', async () => {
    const before = await B.evaluate(() => window.__wt.myId());
    await B.evaluate(() => window.__wt.dropSocket());
    await until(async () => (await A.locator('#members .member').count()) === 1, 4000, 'Anna vede Bruno uscire');
    await until(async () => (await A.locator('#members .member').count()) === 2, 8000, 'Bruno rientra');
    await until(async () => (await B.evaluate(() => window.__wt.myId())) !== before, 4000, 'nuovo id');
    await until(async () => (await B.locator('#members .member').count()) === 2, 4000, 'Bruno vede Anna');
  });

  await test('primo accesso: gli avvisi si aprono, "Ho capito" li chiude e non tornano', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'it-IT' });
    const P = await ctx.newPage();
    await P.goto(BASE);
    await until(async () => !(await P.isHidden('#sheet')), 3000, 'avvisi aperti');
    const txt = await P.textContent('#sheet');
    assert(/non viene registrata/.test(txt) && /112/.test(txt) && /maggiorenni/.test(txt), txt);
    await P.screenshot({ path: path.join(SHOTS, '09-avvisi.png') });
    await P.click('#sheet-ok');
    assert(await P.isHidden('#sheet'));
    await P.reload();
    await wait(300);
    assert(await P.isHidden('#sheet'), 'gli avvisi sono tornati');
    await P.click('#sheet-open');
    assert(!(await P.isHidden('#sheet')), 'Privacy e avvisi non apre');
    await P.click('#sheet-ok');
    await P.goto(BASE + (BASE.endsWith('/') ? '' : '') + '#privacy');
    await P.reload();
    await until(async () => !(await P.isHidden('#sheet')), 3000, '#privacy apre gli avvisi');
    await ctx.close();
  });

  await test('credito Bright Creations e Manuel Esposito nella home', async () => {
    await A.click('#btn-leave');
    await until(async () => !(await A.isHidden('#view-home')), 3000, 'home');
    const credit = await A.textContent('.credit');
    assert(/Bright Creations/.test(credit) && /Manuel Esposito/.test(credit), credit);
    const href = await A.getAttribute('.credit a', 'href');
    assert.equal(href, 'https://eight-system.vercel.app/bright');
    await A.screenshot({ path: path.join(SHOTS, '10-home-credito.png') });
  });

  if (CROSS) await test('server esterno: la pagina non cade sul proprio indirizzo ma su quello del server', async () => {
    const wsUrls = [];
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    await ctx.addInitScript(() => { try { localStorage.setItem('wt_ok', '1'); } catch (e) { /* ignora */ } });
    const P = await ctx.newPage();
    P.on('websocket', (w) => wsUrls.push(w.url()));
    await P.goto(roomUrl);
    await makeProfile(P, 'Carla', AV_CARLA);
    await P.click('#btn-invite');
    await until(async () => (await P.locator('#members .member').count()) >= 2, 5000, 'Carla entra');
    assert(wsUrls.some((u) => u === 'ws://localhost:' + PORT + '/ws'), wsUrls.join(','));
    assert(P.url().startsWith('http://localhost:' + SITE_PORT + APP_PATH), P.url());
    await ctx.close();
  });

  await test('profilo modificato a mano: il nome salvato non conta, conta quello firmato', async () => {
    const stored = JSON.parse(await A.evaluate(() => localStorage.getItem('wt_profile')));
    stored.name = 'Hacker'; stored.a = AV_BRUNO.map(() => 0);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((v) => { try { localStorage.setItem('wt_ok', '1'); localStorage.setItem('wt_profile', v); } catch (e) { /* ignora */ } }, JSON.stringify(stored));
    const P = await ctx.newPage();
    await P.goto(BASE);
    assert.equal(await P.textContent('#profile-name'), 'Anna', 'si vede il nome salvato a mano');
    await ctx.close();
  });

  await test('token manomesso: il server lo rifiuta subito e chiede di crearne uno nuovo', async () => {
    const stored = JSON.parse(await A.evaluate(() => localStorage.getItem('wt_profile')));
    const [body, sig] = stored.token.split('.');
    const t = JSON.parse(Buffer.from(body, 'base64url').toString()); t.n = 'Hacker';
    stored.token = Buffer.from(JSON.stringify(t)).toString('base64url') + '.' + sig;
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((v) => { try { localStorage.setItem('wt_ok', '1'); localStorage.setItem('wt_profile', v); } catch (e) { /* ignora */ } }, JSON.stringify(stored));
    const P = await ctx.newPage();
    await P.goto(BASE);
    await until(async () => !(await P.isHidden('#profile-new')), 6000, 'profilo rifiutato dal server');
    assert(/non è più valido/.test(await P.textContent('#toast')), await P.textContent('#toast'));
    assert.equal(await P.evaluate(() => localStorage.getItem('wt_profile')), '');
    await ctx.close();
  });

  await test('profilo del vecchio formato (avatar a simboli): si rifà tenendo lo stesso nome', async () => {
    const tok = Buffer.from(JSON.stringify({ i: 'abc', n: 'Vecchio', g: 3, c: 2 })).toString('base64url') + '.firma';
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx.addInitScript((v) => { try { localStorage.setItem('wt_ok', '1'); localStorage.setItem('wt_profile', v); } catch (e) { /* ignora */ } }, JSON.stringify({ token: tok, name: 'Vecchio', g: 3, c: 2 }));
    const P = await ctx.newPage();
    await P.goto(BASE);
    assert(!(await P.isHidden('#profile-new')), 'non chiede di ricreare il profilo');
    assert.equal(await P.inputValue('#name'), 'Vecchio');
    assert(/avatar sono cambiati/.test(await P.textContent('#toast')), await P.textContent('#toast'));
    await ctx.close();
  });

  // ---- elenco stanze e accessi (Carla, Dario, Anna e Bruno) ----
  await test('elenco stanze: Carla vede Il Covo con Bruno dentro e l’accesso aperto', async () => {
    await C.goto(BASE);
    await makeProfile(C, 'Carla', AV_CARLA);
    const card = C.locator('#lobby-list .room[data-room^="il-covo"]');
    await until(async () => (await card.count()) === 1, 6000, 'stanza nell’elenco');
    assert(/Aperta/.test(await card.textContent()));
    assert(/Bruno/.test(await card.locator('.room-names').textContent()));
    assert.equal(await card.locator('.av-stack .av').count(), 1);
    assert.equal((await card.locator('button').textContent()).trim(), 'Entra');
    await until(async () => /1 stanza/.test(await C.textContent('#lobby-status')), 3000, 'conteggio');
    assert(await C.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'scroll orizzontale nella home');
    await C.screenshot({ path: path.join(SHOTS, '11-elenco.png') });
  });

  await test('Carla crea una stanza con password: senza password non parte', async () => {
    await C.fill('#roomName', 'Cassaforte');
    await C.click('#mode-create .seg button[data-mode=password]');
    assert(await C.isVisible('#mode-create input[type=password]'), 'manca il campo password');
    await C.click('button[data-action=create]');
    assert(/da 4 a 32/.test(await C.textContent('#toast')), await C.textContent('#toast'));
    assert(await C.isHidden('#view-room'), 'è partita senza password');
    await C.screenshot({ path: path.join(SHOTS, '12-crea-password.png') });
    await C.fill('#mode-create input[type=password]', 'sesamo99');
    await C.click('button[data-action=create]');
    await until(async () => !(await C.isHidden('#view-room')), 4000, 'vista stanza');
    await until(async () => (await C.evaluate(() => window.__wt.mode())) === 'password' && (await C.evaluate(() => window.__wt.host())) === (await C.evaluate(() => window.__wt.myId())) && (await C.evaluate(() => window.__wt.myId())) > 0, 5000, 'Carla è host di una stanza con password');
    assert(!(await C.isHidden('#btn-access')));
    assert.equal(await C.locator('#btn-access.locked').count(), 1);
    assert.equal(await C.locator('#members .member.host').count(), 1);
    await C.screenshot({ path: path.join(SHOTS, '13-stanza-password.png') });
  });

  await test('Dario vede il lucchetto: password sbagliata no, giusta sì', async () => {
    await D.goto(BASE);
    await makeProfile(D, 'Dario', AV_DARIO);
    const card = D.locator('#lobby-list .room[data-room^="cassaforte"]');
    await until(async () => (await card.count()) === 1, 6000, 'Cassaforte nell’elenco');
    assert(/Password/.test(await card.textContent()));
    assert(/Carla/.test(await card.locator('.room-names').textContent()), 'chi c’è dentro non si vede');
    assert(/password/i.test(await card.locator('button').textContent()));
    await D.screenshot({ path: path.join(SHOTS, '14-elenco-lucchetto.png') });
    await card.locator('button').click();
    await until(async () => !(await D.isHidden('#pw-sheet')), 2000, 'richiesta password');
    await D.fill('#pwIn', 'sbagliata1');
    await D.click('#pw-go');
    await until(async () => !(await D.isHidden('#pw-sheet')) && /sbagliata/.test(await D.textContent('#pw-sub')) && (await D.isHidden('#view-room')), 6000, 'password sbagliata rifiutata');
    await D.screenshot({ path: path.join(SHOTS, '15-password-sbagliata.png') });
    await D.fill('#pwIn', 'sesamo99');
    await D.click('#pw-go');
    await until(async () => (await D.locator('#members .member').count()) === 2, 6000, 'Dario entra');
    assert(await D.isHidden('#pw-sheet'));
    assert.equal(await D.locator('#members .member.host').count(), 1);
    await until(async () => (await C.locator('#members .member').count()) === 2, 4000, 'Carla vede Dario');
  });

  await test('chi gestisce la stanza passa a "su richiesta"; Anna chiede di entrare e Carla accetta', async () => {
    await D.click('#btn-access');
    assert(await D.isHidden('#acc-sheet'), 'un non-host apre il cambio di accesso');
    await C.click('#btn-access');
    await until(async () => !(await C.isHidden('#acc-sheet')), 2000, 'scheda accesso');
    await C.click('#mode-edit .seg button[data-mode=request]');
    await C.screenshot({ path: path.join(SHOTS, '16-cambio-accesso.png') });
    await C.click('#acc-save');
    await until(async () => (await C.evaluate(() => window.__wt.mode())) === 'request', 4000, 'accesso su richiesta');
    await until(async () => (await D.evaluate(() => window.__wt.mode())) === 'request', 4000, 'Dario lo vede');
    const card = A.locator('#lobby-list .room[data-room^="cassaforte"]');
    await until(async () => (await card.count()) === 1 && /Su richiesta/.test(await card.textContent()), 6000, 'Anna vede la stanza su richiesta');
    assert(/Chiedi/.test(await card.locator('button').textContent()));
    await card.locator('button').click();
    await until(async () => !(await A.isHidden('#wait')), 4000, 'Anna in attesa');
    assert(await A.isHidden('#room-main'), 'Anna vede la stanza prima di essere accettata');
    await A.screenshot({ path: path.join(SHOTS, '17-attesa.png') });
    await until(async () => (await C.locator('#knocks li').count()) === 1, 4000, 'richiesta a Carla');
    assert(/Anna chiede di entrare/.test(await C.textContent('#knocks')));
    assert.equal(await D.locator('#knocks li').count(), 0, 'la richiesta è arrivata a un non-host');
    await C.screenshot({ path: path.join(SHOTS, '18-richiesta.png') });
    await C.click('#knocks .yes');
    await until(async () => (await A.locator('#members .member').count()) === 3, 5000, 'Anna entra');
    assert(await A.isHidden('#wait')); assert(!(await A.isHidden('#room-main')));
    assert.equal(await C.locator('#knocks li').count(), 0);
  });

  await test('Bruno chiede di entrare e Carla rifiuta: resta fuori e lo sa', async () => {
    await B.click('#btn-leave');
    const card = B.locator('#lobby-list .room[data-room^="cassaforte"]');
    await until(async () => (await card.count()) === 1, 6000, 'Cassaforte nell’elenco di Bruno');
    await card.locator('button').click();
    await until(async () => (await C.locator('#knocks li').count()) === 1, 4000, 'richiesta di Bruno');
    assert(/Bruno/.test(await C.textContent('#knocks')));
    await C.click('#knocks .no');
    await until(async () => !(await B.isHidden('#view-home')) && (await B.isHidden('#wait')), 5000, 'Bruno fuori');
    assert(/rifiutato/.test(await B.textContent('#toast')), await B.textContent('#toast'));
    assert.equal(await C.locator('#members .member').count(), 3);
  });

  await test('elenco dal vivo: quando tutti escono, la stanza sparisce dall’elenco', async () => {
    await A.click('#btn-leave'); await D.click('#btn-leave'); await C.click('#btn-leave');
    await until(async () => (await B.locator('#lobby-list .room').count()) === 0, 6000, 'elenco vuoto');
    assert(!(await B.isHidden('#lobby-empty')), 'manca il messaggio di elenco vuoto');
  });

  await test('si può eliminare il profilo da questo telefono (con conferma)', async () => {
    await A.click('#sheet-open');
    assert(!(await A.isHidden('#profile-del')));
    A.once('dialog', (d) => d.dismiss());
    await A.click('#profile-del');
    assert(!(await A.isHidden('#profile-card')), 'ha eliminato il profilo senza conferma');
    A.once('dialog', (d) => d.accept());
    await A.click('#profile-del');
    await until(async () => !(await A.isHidden('#profile-new')), 3000, 'creazione profilo di nuovo aperta');
    assert(await A.isHidden('#sheet'));
    assert.equal(await A.evaluate(() => localStorage.getItem('wt_profile')), '');
  });

  await test('nessun errore JavaScript nelle pagine', async () => {
    const all = [...anna.errors, ...bruno.errors, ...carla.errors, ...dario.errors].filter((e) => !/favicon|Failed to load resource.*404/i.test(e));
    assert.equal(all.length, 0, all.join('\n'));
  });

  await browser.close();
  srv.kill('SIGTERM');
  if (site) site.close();
  console.log(failed ? '\n' + failed + ' test falliti' : '\nTutti i test nel browser passano');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
