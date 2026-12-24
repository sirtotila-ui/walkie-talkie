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

  const A = anna.page, B = bruno.page;
  let roomUrl;

  await test('la home si apre e mostra nome stanza suggerito', async () => {
    await A.goto(BASE);
    assert.equal(await A.inputValue('#roomName'), 'Frequenza');
    await A.screenshot({ path: path.join(SHOTS, '01-home.png') });
  });

  await test('Anna crea la stanza ed entra', async () => {
    await A.fill('#name', 'Anna');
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
    assert(!(await B.isHidden('#invite-box')), 'box invito nascosto');
    await B.fill('#name', 'Bruno');
    await B.click('#btn-invite');
    await until(async () => (await B.locator('#members .member').count()) === 2, 4000, 'due membri su B');
    await until(async () => (await A.locator('#members .member').count()) === 2, 4000, 'due membri su A');
    await A.screenshot({ path: path.join(SHOTS, '02-stanza-spenta.png') });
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

  await test('buffer di ascolto: dopo una raffica di pacchetti il ritardo rientra', async () => {
    const r = await B.evaluate(async () => {
      const mk = () => { const b = new ArrayBuffer(2 + 640 * 2); new DataView(b).setUint16(0, 999, true); return b; };
      for (let i = 0; i < 14; i++) window.__wt.playChunk(mk()); // 560 ms di voce tutti insieme
      const start = window.__wt.ahead(999);
      for (let i = 0; i < 100; i++) { await new Promise((res) => setTimeout(res, 40)); window.__wt.playChunk(mk()); } // 4 s a ritmo normale
      return { start, end: window.__wt.ahead(999), state: window.__wt.ctxState() };
    });
    assert.equal(r.state, 'running');
    assert(r.start > 0.4 && r.start <= 0.9, 'dopo la raffica ' + r.start);
    assert(r.end < 0.3, 'ritardo finale ' + r.end);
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
    await P.fill('#name', 'Carla');
    await P.click('#btn-invite');
    await until(async () => (await P.locator('#members .member').count()) >= 2, 5000, 'Carla entra');
    assert(wsUrls.some((u) => u === 'ws://localhost:' + PORT + '/ws'), wsUrls.join(','));
    assert(P.url().startsWith('http://localhost:' + SITE_PORT + APP_PATH), P.url());
    await ctx.close();
  });

  await test('nessun errore JavaScript nelle pagine', async () => {
    const all = [...anna.errors, ...bruno.errors].filter((e) => !/favicon|Failed to load resource.*404/i.test(e));
    assert.equal(all.length, 0, all.join('\n'));
  });

  await browser.close();
  srv.kill('SIGTERM');
  if (site) site.close();
  console.log(failed ? '\n' + failed + ' test falliti' : '\nTutti i test nel browser passano');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
