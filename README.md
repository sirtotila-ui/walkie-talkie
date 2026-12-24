# Walkie Talkie

La stanza sempre accesa con i tuoi amici, dal telefono.

- **Stanza**: crei una stanza con un nome (Frequenza, Il Covo, Banda…), mandi il link agli amici ed entrate.
- **Walkie acceso / spento**: da acceso parli e ti sentono tutti (si apre da solo quando parli, quindi puoi lasciarlo aperto); da spento resti nella stanza ma non parli.
- **Radar**: attivi il radar e vedi chi è nella stanza, in che direzione e a che distanza. Con la **modalità fantasma** vedi gli altri ma nessuno vede te.
- **Profilo bloccato**: la prima volta ognuno sceglie nome (2–20 caratteri) e avatar (12 forme × 8 colori). Il server li firma e da quel momento non si possono più cambiare: nome e avatar che gli altri vedono sono quelli firmati, non quelli scritti dall'app. Il profilo sta sul telefono (nessuna email, nessuna password).
- Stanze fino a 12 persone. Niente database: le stanze esistono solo finché c'è qualcuno dentro. Voce e posizione non vengono salvate.

## Provarlo sul computer

```bash
npm install
npm start          # http://localhost:3000
```

Apri due finestre del browser, crea una stanza nella prima, apri il link d'invito nella seconda.
Per provare la voce con due schede sullo stesso computer usa le cuffie, altrimenti fa eco.

## Provarlo con gli amici (telefono)

Il microfono e il GPS del telefono funzionano **solo su https**. Due strade:

**1. Tunnel temporaneo (cinque minuti, gratis)**

```bash
npm start
# in un altro terminale:
cloudflared tunnel --url http://localhost:3000
```

Ti dà un indirizzo `https://….trycloudflare.com`: mandalo agli amici.

**2. Metterlo online per davvero** (Render, Railway, Fly.io o qualunque server con Node 18+)

- Il comando di avvio è `npm start`, la porta arriva dalla variabile `PORT`.
- Su Render: **New + → Blueprint**, scegli il repository. Il file `render.yaml` crea il servizio in Europa (Frankfurt). Se invece usi "New Web Service" il file viene ignorato e la regione di default è Oregon (USA): la voce arriva con più ritardo. La regione non si può cambiare dopo, bisogna ricreare il servizio.
- Il piano gratuito di Render si addormenta dopo 15 minuti senza traffico e riparte in circa un minuto. Per tenerlo sveglio basta un controllo gratuito (cron-job.org o UptimeRobot) che apre `https://IL-TUO-LINK/health` ogni 10 minuti; con un solo servizio le 750 ore gratuite al mese bastano. Con un piano a pagamento non si addormenta mai.
- Serve un servizio che supporti i WebSocket (tutti quelli sopra lo fanno).
- **`PROFILE_SECRET`**: chiave con cui il server firma i profili. Su Render la crea `render.yaml` da sola. Se non c'è, il server ne usa una casuale e a ogni riavvio tutti i profili diventano non validi (le persone ne creano uno nuovo). Non cambiarla e non pubblicarla.

Su iPhone: apri il link in Safari, Condividi → "Aggiungi alla schermata Home". Su Android: Chrome → "Installa app".

## Cosa NON fa ancora (e cosa serve)

- **Widget vero sulla schermata Home**: una web app non può avere un widget. Serve un'app nativa (iOS WidgetKit / Android Glance).
- **Audio con lo schermo spento o l'app in background**: i browser sospendono il microfono. Per l'"sempre attivo" vero serve un'app nativa (su iPhone il framework *PushToTalk*, su Android un servizio in primo piano).
- **Radar sempre aggiornato in background**: stesso limite, serve l'app nativa.
- **Audio di qualità e stanze grandi**: qui la voce passa dal server (PCM 16 kHz, circa 256 kbit/s per chi parla). Va benissimo per 12 amici; per molti utenti conviene passare a un servizio audio dedicato (es. LiveKit) con codec Opus.
- **Sicurezza**: le stanze si proteggono solo con il codice nel nome (`il-covo-4821`). Chi ha il link entra. Nessuna moderazione.
- **Account veri**: il profilo vive sul telefono. Se qualcuno cancella i dati del browser, cambia telefono o elimina il profilo, ne crea uno nuovo e può scegliere un altro nome. Il nome è unico solo dentro una stanza (se due hanno lo stesso nome, il secondo compare come «Nome #2»). Per nomi unici in assoluto, accesso con email e recupero del profilo serve un database.

## Struttura

```
server.js            server HTTP + WebSocket (stanze, voce, posizione)
public/              web app (index.html, app.js, style.css, PWA)
test/e2e.js          test del server (protocollo, privacy della posizione, limiti)
test/browser.js      test in Chrome con due utenti, microfono e GPS finti
```

```bash
npm test                 # test del server
node test/browser.js     # test completo in Chrome (serve Chrome installato; CHROME=/percorso/chrome)
```

## App su un altro sito (Vercel) e server su Render
Il server della voce deve stare su un host con WebSocket (Render). L’app invece può stare su qualsiasi sito statico: basta copiare `public/` e scrivere l’indirizzo del server in `public/config.js`:

```js
window.WALKIE_SERVER = 'https://il-tuo-servizio.onrender.com';
```

Con `config.js` vuoto l’app parla con il sito che la serve. Prova completa con app e server separati: `CROSS=1 node test/browser.js`.
