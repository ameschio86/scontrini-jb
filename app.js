'use strict';

/* =========================================================
   COSTANTI E UTILITY DATA
   ========================================================= */

const DB_NAME = 'ScontriniDB';
const DB_VERSION = 4;
const STORE_RICEVUTE = 'ricevute';
const STORE_STATO_MESI = 'statoMesi';
const STORE_SPESE = 'spese';
const STORE_STATO_MESI_RIMBORSO = 'statoMesiRimborso';
const STORE_FIRME = 'firme';
const STORE_ANAGRAFICA_ATTIVITA = 'anagraficaAttivita';
const STORE_ATTIVITA_GIORNI = 'attivitaGiorni';
const STORE_STATO_MESI_ATTIVITA = 'statoMesiAttivita';
const CLIENTE_PERMESSO = '__PERMESSO__';
const MAX_LATO_LUNGO = 2200;
const JPEG_QUALITY = 0.85;
// Copia più leggera mandata SOLO al Worker per la lettura AI (la foto
// salvata/allegata resta alla risoluzione piena sopra): dai log di
// Cloudflare, le chiamate con l'immagine a piena risoluzione (~700+ KB di
// corpo JSON) tornavano 502 dal binding Workers AI in ~176ms — troppo
// veloce per un vero tentativo di lettura, sembra un rifiuto per dimensione.
const MAX_LATO_LUNGO_AI = 1400;
const JPEG_QUALITY_AI = 0.7;

// Elenco clienti/cantieri unico per tutti i dipendenti (commesse attive,
// fornito dal titolare) — non più modificabile dal singolo dipendente
// nell'anagrafica: per aggiungerne uno nuovo si aggiorna questa lista e si
// pusha. "L&B Sede" non ha un codice commessa (non è una commessa vera).
const CANTIERI_ATTIVI = [
  { codice: 'P192', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1022_RSA MESTRE' },
  { codice: 'P210', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1154_PORTO MARGHERA' },
  { codice: 'P217', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1220_DESIUM' },
  { codice: 'P220', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1236_BACINO LUSORE' },
  { codice: 'P225', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1277_GEMMO_MARGHERA' },
  { codice: 'P239', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1282_AIPO MANTOVA' },
  { codice: 'P233', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1301_TRIESTE' },
  { codice: 'P240', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1308_3^CORSIA A4' },
  { codice: 'P242', cliente: 'BRUSSI COSTRUZIONI', cantiere: '1351_ANGUILLARA' },
  { codice: '1230', cliente: 'BRUSSI COSTRUZIONI', cantiere: 'TERRAGLIO EST' },
  { codice: '1394', cliente: 'BRUSSI COSTRUZIONI', cantiere: 'A4 SVINCOLO SAN STINO' },
  { codice: 'P234', cliente: 'COMUNE S. MICHELE AL TAGL.', cantiere: 'LIDO DEI PINI' },
  { codice: 'P235', cliente: 'COMUNE S. MICHELE AL TAGL.', cantiere: 'PISTA CICLABILE VIA BASELEGHE - BIBIONE' },
  { codice: 'P229', cliente: 'GHIAIE PONTE ROSSO', cantiere: 'TRILIVE' },
  { codice: 'P236', cliente: 'GHIAIE PONTE ROSSO', cantiere: 'PERTEGADA' },
  { codice: 'P241', cliente: 'AVIANESE ASFALTI', cantiere: 'SVINCOLO A4 - REDIPUGLIA' },
  { codice: 'P243', cliente: 'CARLET COSTRUZIONI', cantiere: 'DEPURATORE FERRARA' },
  { codice: 'P244', cliente: 'BRENELLI COSTRUZIONI', cantiere: 'PIAZZA DEL POPOLO PN' },
  // Anese e Padana Escavazioni Inerti restano intatti su richiesta esplicita.
  { codice: '238', cliente: 'ANESE SRL', cantiere: 'SAN GIULIANO - VENEZIA' },
  { codice: '227', cliente: 'ANESE SRL', cantiere: 'PORTO VIRO' },
  { codice: '226', cliente: 'ANESE SRL', cantiere: 'MONSELICE' },
  { codice: '223', cliente: 'PADANA ESCAVAZIONI INERTI', cantiere: 'BONDENO' },
  { codice: '223', cliente: 'PADANA ESCAVAZIONI INERTI', cantiere: 'CASAGLIA' },
  { codice: '223', cliente: 'PADANA ESCAVAZIONI INERTI', cantiere: 'MIGLIARINO' },
  { codice: '223', cliente: 'PADANA ESCAVAZIONI INERTI', cantiere: 'UFFICI PEI' },
  { codice: '', cliente: 'L&B Sede', cantiere: 'L&B Sede' }
];

// Clienti il cui nome e' stato esteso: le giornate gia' salvate (anche quelle
// scaricate dal server) contengono ancora il nome vecchio. Si traduce solo in
// lettura, in memoria: i dati su disco non vengono mai riscritti. Cosi' un
// giorno vecchio riaperto in modifica ritrova il cliente nell'elenco e il PDF
// riporta il nome completo.
const CLIENTI_RINOMINATI = {
  'BRUSSI': 'BRUSSI COSTRUZIONI',
  'CARLET': 'CARLET COSTRUZIONI',
  'BRENELLI': 'BRENELLI COSTRUZIONI'
};

function aggiornaNomiClientiGiorno(giorno) {
  for (const r of (giorno.righe || [])) {
    if (r.cliente && CLIENTI_RINOMINATI[r.cliente]) r.cliente = CLIENTI_RINOMINATI[r.cliente];
  }
  return giorno;
}

// Trasforma l'elenco piatto sopra nella stessa forma {nome, sottoclienti:
// [{codice, cantieri}]} già usata da tutto il resto del codice, cosi' non
// serve toccare il resto della logica (popolaSelectClienti/Cantieri, AI,
// ecc.) — un blocco per riga: ogni commessa ha il suo codice dedicato.
function costruisciClientiCondivisi() {
  const clienti = [];
  for (const r of CANTIERI_ATTIVI) {
    let cliente = clienti.find(c => c.nome === r.cliente);
    if (!cliente) {
      cliente = { nome: r.cliente, sottoclienti: [] };
      clienti.push(cliente);
    }
    cliente.sottoclienti.push({ codice: r.codice, cantieri: [r.cantiere] });
  }
  return clienti;
}

const MESI_IT = [
  'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
  'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'
];

function meseAnnoCorrente() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function scomponiMeseAnno(meseAnno) {
  const [anno, mese] = meseAnno.split('-').map(Number);
  return { anno, mese };
}

function aggiungiMesi(meseAnno, delta) {
  const { anno, mese } = scomponiMeseAnno(meseAnno);
  const totale = (anno * 12 + (mese - 1)) + delta;
  const nuovoAnno = Math.floor(totale / 12);
  const nuovoMese = (totale % 12) + 1;
  return `${nuovoAnno}-${String(nuovoMese).padStart(2, '0')}`;
}

function etichettaMese(meseAnno) {
  const { anno, mese } = scomponiMeseAnno(meseAnno);
  return `${MESI_IT[mese - 1]} ${anno}`;
}

function dataISOCorrente() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dataOdiernaCompatta() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function invertiNomeCognome(nomeCognome) {
  const parti = nomeCognome.trim().split(/\s+/);
  if (parti.length < 2) return nomeCognome;
  const cognome = parti[parti.length - 1];
  const nome = parti.slice(0, -1).join(' ');
  return `${cognome} ${nome}`;
}

function nomeFileExport(categoria, meseAnno) {
  const { mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1];
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : 'Dipendente non impostato';
  const tipo = categoria === 'gasolio' ? 'Rimborso gasolio' : categoria === 'personale' ? 'Rimborso personale' : 'Rimborso scontrini';
  return `${dataOdiernaCompatta()} - ${tipo} ${nomeMese} - ${cognomeNome}.pdf`;
}

function parseDataISO(str) {
  const [anno, mese, giorno] = str.split('-').map(Number);
  return new Date(anno, mese - 1, giorno);
}

function etichettaDataScontrino(str) {
  return parseDataISO(str).toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
}

function chiaveOrdinamento(ricevuta) {
  return ricevuta.dataScontrino || ricevuta.timestamp.slice(0, 10);
}

/* =========================================================
   LAYER INDEXEDDB
   ========================================================= */

let dbPromise = null;

function apriDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RICEVUTE)) {
        const store = db.createObjectStore(STORE_RICEVUTE, { keyPath: 'id', autoIncrement: true });
        store.createIndex('meseAnno', 'meseAnno', { unique: false });
        store.createIndex('categoria', 'categoria', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_STATO_MESI)) {
        db.createObjectStore(STORE_STATO_MESI, { keyPath: 'meseAnno' });
      }
      if (!db.objectStoreNames.contains(STORE_SPESE)) {
        const storeSpese = db.createObjectStore(STORE_SPESE, { keyPath: 'id', autoIncrement: true });
        storeSpese.createIndex('meseAnno', 'meseAnno', { unique: false });
        storeSpese.createIndex('esercente', 'esercente', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_STATO_MESI_RIMBORSO)) {
        db.createObjectStore(STORE_STATO_MESI_RIMBORSO, { keyPath: 'meseAnno' });
      }
      if (!db.objectStoreNames.contains(STORE_FIRME)) {
        db.createObjectStore(STORE_FIRME, { keyPath: 'dipendente' });
      }
      if (!db.objectStoreNames.contains(STORE_ANAGRAFICA_ATTIVITA)) {
        db.createObjectStore(STORE_ANAGRAFICA_ATTIVITA, { keyPath: 'dipendente' });
      }
      if (!db.objectStoreNames.contains(STORE_ATTIVITA_GIORNI)) {
        const storeGiorni = db.createObjectStore(STORE_ATTIVITA_GIORNI, { keyPath: 'id', autoIncrement: true });
        storeGiorni.createIndex('meseAnno', 'meseAnno', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_STATO_MESI_ATTIVITA)) {
        db.createObjectStore(STORE_STATO_MESI_ATTIVITA, { keyPath: 'meseAnno' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function txStore(storeName, mode) {
  const db = await apriDB();
  const tx = db.transaction(storeName, mode);
  return { tx, store: tx.objectStore(storeName) };
}

function reqAsPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function salvaRicevuta(ricevuta) {
  const { store } = await txStore(STORE_RICEVUTE, 'readwrite');
  return reqAsPromise(store.add(ricevuta));
}

async function eliminaRicevuta(id) {
  const { store } = await txStore(STORE_RICEVUTE, 'readwrite');
  return reqAsPromise(store.delete(id));
}

async function aggiornaRicevuta(ricevuta) {
  const { store } = await txStore(STORE_RICEVUTE, 'readwrite');
  return reqAsPromise(store.put(ricevuta));
}

async function getRicevuteDelMese(meseAnno) {
  const { store } = await txStore(STORE_RICEVUTE, 'readonly');
  const idx = store.index('meseAnno');
  const result = await reqAsPromise(idx.getAll(meseAnno));
  return result.sort((a, b) => chiaveOrdinamento(a).localeCompare(chiaveOrdinamento(b)) || a.timestamp.localeCompare(b.timestamp));
}

async function getRicevuteDelMesePerCategoria(meseAnno, categoria) {
  const tutte = await getRicevuteDelMese(meseAnno);
  return tutte.filter(r => r.categoria === categoria);
}

async function salvaSpesa(spesa) {
  const { store } = await txStore(STORE_SPESE, 'readwrite');
  return reqAsPromise(store.add(spesa));
}

async function eliminaSpesa(id) {
  const { store } = await txStore(STORE_SPESE, 'readwrite');
  return reqAsPromise(store.delete(id));
}

async function aggiornaSpesa(spesa) {
  const { store } = await txStore(STORE_SPESE, 'readwrite');
  return reqAsPromise(store.put(spesa));
}

async function getSpeseDelMese(meseAnno) {
  const { store } = await txStore(STORE_SPESE, 'readonly');
  const idx = store.index('meseAnno');
  const result = await reqAsPromise(idx.getAll(meseAnno));
  return result.sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id);
}

async function getTutteLeSpese() {
  const { store } = await txStore(STORE_SPESE, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getUltimaSpesaPerEsercente(esercente) {
  const { store } = await txStore(STORE_SPESE, 'readonly');
  const idx = store.index('esercente');
  const result = await reqAsPromise(idx.getAll(esercente));
  if (result.length === 0) return null;
  return result.sort((a, b) => b.id - a.id)[0];
}

async function getStatoMese(meseAnno) {
  const { store } = await txStore(STORE_STATO_MESI, 'readonly');
  const result = await reqAsPromise(store.get(meseAnno));
  return result || { meseAnno, chiuso: false, dataChiusura: null };
}

async function setStatoMese(meseAnno, chiuso) {
  const { store } = await txStore(STORE_STATO_MESI, 'readwrite');
  const record = { meseAnno, chiuso, dataChiusura: chiuso ? new Date().toISOString() : null };
  return reqAsPromise(store.put(record));
}

async function getStatoMeseRimborso(meseAnno) {
  const { store } = await txStore(STORE_STATO_MESI_RIMBORSO, 'readonly');
  const result = await reqAsPromise(store.get(meseAnno));
  return result || { meseAnno, chiuso: false, dataChiusura: null };
}

async function setStatoMeseRimborso(meseAnno, chiuso) {
  const { store } = await txStore(STORE_STATO_MESI_RIMBORSO, 'readwrite');
  const record = { meseAnno, chiuso, dataChiusura: chiuso ? new Date().toISOString() : null };
  return reqAsPromise(store.put(record));
}

async function determinaMeseAttivoRimborsoIniziale() {
  const correnteMese = meseAnnoCorrente();
  const [tutteSpese, statiDb] = await Promise.all([
    getTutteLeSpese(),
    (async () => {
      const { store } = await txStore(STORE_STATO_MESI_RIMBORSO, 'readonly');
      return reqAsPromise(store.getAll());
    })()
  ]);

  const conteggi = new Map();
  for (const s of tutteSpese) conteggi.set(s.meseAnno, (conteggi.get(s.meseAnno) || 0) + 1);
  const statiMap = new Map(statiDb.map(s => [s.meseAnno, s]));

  const precedentiAperti = [...conteggi.keys()]
    .filter(m => m < correnteMese && !statiMap.get(m)?.chiuso && conteggi.get(m) > 0)
    .sort();

  return precedentiAperti.length > 0 ? precedentiAperti[0] : correnteMese;
}

/* =========================================================
   ATTIVITÀ — anagrafica clienti/cantieri e giorni
   ========================================================= */

function suggerisciSiglaTC(nomeCognome) {
  if (!nomeCognome) return '';
  const invertito = invertiNomeCognome(nomeCognome);
  const parti = invertito.split(/\s+/).filter(Boolean);
  const iniziali = parti.map(p => p[0]).join('');
  return iniziali.slice(0, 2).toUpperCase();
}

async function getAnagraficaAttivita(dipendente) {
  if (!dipendente) return null;
  const { store } = await txStore(STORE_ANAGRAFICA_ATTIVITA, 'readonly');
  const result = await reqAsPromise(store.get(dipendente));
  const anagrafica = result || { dipendente, tc: suggerisciSiglaTC(dipendente), orarioInizio: '08:00', orarioFine: '17:00', clienti: [] };
  // L'elenco clienti/cantieri e' condiviso e gestito centralmente (vedi
  // CANTIERI_ATTIVI): qui sovrascriviamo sempre il campo "clienti" letto dal
  // dipendente con quello condiviso, cosi' ogni punto del codice che legge
  // stato.anagraficaCorrente.clienti vede automaticamente la lista corretta
  // senza doverla toccare in ogni punto di chiamata. Il valore salvato in
  // precedenza per ciascun dipendente resta intatto nel database (non lo
  // sovrascriviamo mai su disco), solo non viene piu' usato.
  anagrafica.clienti = costruisciClientiCondivisi();
  if (!anagrafica.modalitaPercentuale) anagrafica.modalitaPercentuale = 'cliente';
  return anagrafica;
}

async function getAnagraficaGrezza(dipendente) {
  const { store } = await txStore(STORE_ANAGRAFICA_ATTIVITA, 'readonly');
  return reqAsPromise(store.get(dipendente));
}

async function salvaAnagraficaAttivita(record) {
  const { store } = await txStore(STORE_ANAGRAFICA_ATTIVITA, 'readwrite');
  return reqAsPromise(store.put(record));
}

async function salvaGiornoAttivita(record) {
  const { store } = await txStore(STORE_ATTIVITA_GIORNI, 'readwrite');
  return reqAsPromise(store.put(record));
}

async function eliminaGiornoAttivita(id) {
  const { store } = await txStore(STORE_ATTIVITA_GIORNI, 'readwrite');
  return reqAsPromise(store.delete(id));
}

async function getGiorniAttivitaDelMese(meseAnno, dipendente) {
  const { store } = await txStore(STORE_ATTIVITA_GIORNI, 'readonly');
  const idx = store.index('meseAnno');
  const result = await reqAsPromise(idx.getAll(meseAnno));
  return result
    .filter(g => g.dipendente === dipendente)
    .map(aggiornaNomiClientiGiorno)
    .sort((a, b) => a.data.localeCompare(b.data) || a.id - b.id);
}

async function getTuttiIGiorniAttivita(dipendente) {
  const { store } = await txStore(STORE_ATTIVITA_GIORNI, 'readonly');
  const result = await reqAsPromise(store.getAll());
  return result.filter(g => g.dipendente === dipendente).map(aggiornaNomiClientiGiorno);
}

async function getStatoMeseAttivita(meseAnno) {
  const { store } = await txStore(STORE_STATO_MESI_ATTIVITA, 'readonly');
  const result = await reqAsPromise(store.get(meseAnno));
  return result || { meseAnno, chiuso: false, dataChiusura: null };
}

async function setStatoMeseAttivita(meseAnno, chiuso) {
  const { store } = await txStore(STORE_STATO_MESI_ATTIVITA, 'readwrite');
  const record = { meseAnno, chiuso, dataChiusura: chiuso ? new Date().toISOString() : null };
  return reqAsPromise(store.put(record));
}

async function determinaMeseAttivoAttivitaIniziale(dipendente) {
  const correnteMese = meseAnnoCorrente();
  const [tuttiGiorni, statiDb] = await Promise.all([
    getTuttiIGiorniAttivita(dipendente),
    (async () => {
      const { store } = await txStore(STORE_STATO_MESI_ATTIVITA, 'readonly');
      return reqAsPromise(store.getAll());
    })()
  ]);

  const conteggi = new Map();
  for (const g of tuttiGiorni) conteggi.set(g.meseAnno, (conteggi.get(g.meseAnno) || 0) + 1);
  const statiMap = new Map(statiDb.map(s => [s.meseAnno, s]));

  const precedentiAperti = [...conteggi.keys()]
    .filter(m => m < correnteMese && !statiMap.get(m)?.chiuso && conteggi.get(m) > 0)
    .sort();

  return precedentiAperti.length > 0 ? precedentiAperti[0] : correnteMese;
}

async function getFirma(dipendente) {
  if (!dipendente) return null;
  const { store } = await txStore(STORE_FIRME, 'readonly');
  const result = await reqAsPromise(store.get(dipendente));
  return result ? result.immagine : null;
}

async function salvaFirma(dipendente, blob) {
  const { store } = await txStore(STORE_FIRME, 'readwrite');
  return reqAsPromise(store.put({ dipendente, immagine: blob }));
}

async function eliminaFirma(dipendente) {
  const { store } = await txStore(STORE_FIRME, 'readwrite');
  return reqAsPromise(store.delete(dipendente));
}

function pulisciFirma(sourceCanvas) {
  const { width, height } = sourceCanvas;
  const ctx = sourceCanvas.getContext('2d');
  const dati = ctx.getImageData(0, 0, width, height);
  const px = dati.data;

  const SOGLIA_SCURA = 90;
  const SOGLIA_CHIARA = 110;
  const [inkR, inkG, inkB] = [20, 20, 90];

  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const luminosita = 0.299 * r + 0.587 * g + 0.114 * b;

    let alpha;
    if (luminosita <= SOGLIA_SCURA) alpha = 255;
    else if (luminosita >= SOGLIA_CHIARA) alpha = 0;
    else alpha = Math.round(255 * (SOGLIA_CHIARA - luminosita) / (SOGLIA_CHIARA - SOGLIA_SCURA));

    px[i] = inkR;
    px[i + 1] = inkG;
    px[i + 2] = inkB;
    px[i + 3] = alpha;
  }

  ctx.putImageData(dati, 0, 0);
  return new Promise((resolve) => sourceCanvas.toBlob(resolve, 'image/png'));
}

async function gestisciCaricamentoFirma(file) {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    alert('Seleziona prima un dipendente nell\'hub.');
    return;
  }

  const img = new Image();
  const url = URL.createObjectURL(file);
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });
  URL.revokeObjectURL(url);

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);

  const blobPulito = await pulisciFirma(canvas);
  await salvaFirma(dipendente, blobPulito);
  await aggiornaStatoFirma();
  sincronizzaFirma(dipendente, blobPulito);
  alert(`Firma salvata per ${dipendente}.`);
}

async function aggiornaStatoFirma() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    el.statoFirma.textContent = 'Seleziona un dipendente nell\'hub per gestire la firma.';
    el.btnEliminaFirma.classList.add('hidden');
    return;
  }
  const firma = await getFirma(dipendente);
  el.statoFirma.textContent = firma
    ? `Firma salvata per ${dipendente}.`
    : `Nessuna firma salvata per ${dipendente} (il PDF verrà esportato senza firma).`;
  el.btnEliminaFirma.classList.toggle('hidden', !firma);
}

/* =========================================================
   STATO APPLICAZIONE
   ========================================================= */

const stato = {
  meseAttivo: meseAnnoCorrente(),
  cameraCategoria: null,
  cameraStream: null,
  cameraContesto: 'scontrino',
  overlayRicevutaId: null,
  dataScontrino: dataISOCorrente(),
  fotoGrezza: null,
  angoli: null,
  angoloTrascinato: null,
  meseAttivoRimborso: meseAnnoCorrente(),
  meseAttivoAttivita: meseAnnoCorrente(),
  anagraficaCorrente: null,
  tappeCounter: 0,
  giornoInModifica: null,
  formSpesaOrigine: 'rimborso',
  spesaInModifica: null,
  fotoSpesaCorrente: null,
  esercentiConosciuti: [],
  pinSaltatoQuestaSessione: new Set()
};

/* =========================================================
   RIFERIMENTI DOM
   ========================================================= */

const el = {
  splashScreen: document.getElementById('splash-screen'),
  viewHub: document.getElementById('view-hub'),
  selectDipendente: document.getElementById('select-dipendente'),
  cardRimborso: document.getElementById('card-rimborso'),
  cardAttivita: document.getElementById('card-attivita'),

  viewAttivita: document.getElementById('view-attivita'),
  btnTornaHubAttivita: document.getElementById('btn-torna-hub-attivita'),
  btnPrevMonthAttivita: document.getElementById('btn-prev-month-attivita'),
  btnNextMonthAttivita: document.getElementById('btn-next-month-attivita'),
  monthLabelAttivita: document.getElementById('month-label-attivita'),
  monthClosedBadgeAttivita: document.getElementById('month-closed-badge-attivita'),
  btnReopenMonthAttivita: document.getElementById('btn-reopen-month-attivita'),
  btnAddGiorno: document.getElementById('btn-add-giorno'),
  listaGiorniAttivita: document.getElementById('lista-giorni-attivita'),
  listaGiorniAttivitaEmpty: document.getElementById('lista-giorni-attivita-empty'),
  btnExportAttivita: document.getElementById('btn-export-attivita'),
  btnCloseMonthAttivita: document.getElementById('btn-close-month-attivita'),
  btnApriAnagrafica: document.getElementById('btn-apri-anagrafica'),

  viewAnagrafica: document.getElementById('view-attivita-anagrafica'),
  btnAnagraficaAnnulla: document.getElementById('btn-anagrafica-annulla'),
  inputTC: document.getElementById('input-tc'),
  inputOrarioInizio: document.getElementById('input-orario-inizio'),
  inputOrarioFine: document.getElementById('input-orario-fine'),
  btnSalvaAnagrafica: document.getElementById('btn-salva-anagrafica'),

  viewGiornoForm: document.getElementById('view-giorno-form'),
  btnGiornoFormAnnulla: document.getElementById('btn-giorno-form-annulla'),
  formGiorno: document.getElementById('form-giorno'),
  inputGiornoData: document.getElementById('input-giorno-data'),
  bloccoFerie: document.getElementById('blocco-ferie'),
  inputFerieLuogo: document.getElementById('input-ferie-luogo'),
  bloccoMalattia: document.getElementById('blocco-malattia'),
  inputMalattiaNote: document.getElementById('input-malattia-note'),
  bloccoInfortunio: document.getElementById('blocco-infortunio'),
  inputInfortunioNote: document.getElementById('input-infortunio-note'),
  bloccoL104: document.getElementById('blocco-l104'),
  inputL104Note: document.getElementById('input-l104-note'),
  bloccoCorso: document.getElementById('blocco-corso'),
  inputCorsoNote: document.getElementById('input-corso-note'),
  bloccoPermessoUniversita: document.getElementById('blocco-permesso-universita'),
  inputPermessoUniversitaNote: document.getElementById('input-permesso-universita-note'),
  bloccoAspettativa: document.getElementById('blocco-aspettativa'),
  inputAspettativaNote: document.getElementById('input-aspettativa-note'),
  bloccoSmart: document.getElementById('blocco-smart'),
  selectSmartCliente: document.getElementById('select-smart-cliente'),
  inputSmartNote: document.getElementById('input-smart-note'),
  btnMicSmartNote: document.getElementById('btn-mic-smart-note'),
  bloccoNormale: document.getElementById('blocco-normale'),
  listaTappe: document.getElementById('lista-tappe'),
  btnAggiungiTappa: document.getElementById('btn-aggiungi-tappa'),
  avvisoMultiCliente: document.getElementById('avviso-multi-cliente'),
  titoloGiornoForm: document.getElementById('titolo-giorno-form'),
  btnSalvaGiorno: document.getElementById('btn-salva-giorno'),
  btnMicGiornata: document.getElementById('btn-mic-giornata'),
  statoDettaturaGiornata: document.getElementById('stato-dettatura-giornata'),

  btnEsportaBackup: document.getElementById('btn-esporta-backup'),
  btnImportaBackup: document.getElementById('btn-importa-backup'),
  inputImportaBackup: document.getElementById('input-importa-backup'),
  btnDatiFatturazione: document.getElementById('btn-dati-fatturazione'),
  btnSyncIn: document.getElementById('btn-sync-in'),
  btnSyncOut: document.getElementById('btn-sync-out'),
  viewFatturazione: document.getElementById('view-fatturazione'),
  btnTornaHubFatturazione: document.getElementById('btn-torna-hub-fatturazione'),
  imgQrFatturazione: document.getElementById('img-qr-fatturazione'),

  viewRimborso: document.getElementById('view-rimborso'),
  btnTornaHubRimborso: document.getElementById('btn-torna-hub-rimborso'),
  btnPrevMonthRimborso: document.getElementById('btn-prev-month-rimborso'),
  btnNextMonthRimborso: document.getElementById('btn-next-month-rimborso'),
  monthLabelRimborso: document.getElementById('month-label-rimborso'),
  monthClosedBadgeRimborso: document.getElementById('month-closed-badge-rimborso'),
  btnReopenMonthRimborso: document.getElementById('btn-reopen-month-rimborso'),
  btnCloseMonthRimborso: document.getElementById('btn-close-month-rimborso'),
  btnExportRimborso: document.getElementById('btn-export-rimborso'),
  statoFirma: document.getElementById('stato-firma'),
  btnCaricaFirma: document.getElementById('btn-carica-firma'),
  btnEliminaFirma: document.getElementById('btn-elimina-firma'),
  inputFirmaUpload: document.getElementById('input-firma-upload'),
  btnAddSpesa: document.getElementById('btn-add-spesa'),
  listaSpese: document.getElementById('lista-spese'),
  listaSpeseEmpty: document.getElementById('lista-spese-empty'),
  totaleCarta: document.getElementById('totale-carta'),
  totaleDipendente: document.getElementById('totale-dipendente'),
  totaleConvenzione: document.getElementById('totale-convenzione'),
  rigaTotaleConvenzione: document.getElementById('riga-totale-convenzione'),
  btnExportScontriniGenerico: document.getElementById('btn-export-scontrini-generico'),
  btnExportScontriniGasolio: document.getElementById('btn-export-scontrini-gasolio'),
  btnExportScontriniPersonale: document.getElementById('btn-export-scontrini-personale'),
  opzioneCategoriaPersonale: document.getElementById('opzione-categoria-personale'),

  viewSpesaForm: document.getElementById('view-spesa-form'),
  formSpesa: document.getElementById('form-spesa'),
  titoloSpesaForm: document.getElementById('titolo-spesa-form'),
  btnSalvaSpesa: document.getElementById('btn-salva-spesa'),
  btnSpesaFormAnnulla: document.getElementById('btn-spesa-form-annulla'),
  btnScattaRimborso: document.getElementById('btn-scatta-rimborso'),
  statoScattaRimborso: document.getElementById('stato-scatta-rimborso'),
  anteprimaFotoSpesa: document.getElementById('anteprima-foto-spesa'),
  inputSpesaData: document.getElementById('input-spesa-data'),
  inputSpesaEsercente: document.getElementById('input-spesa-esercente'),
  listaEsercenti: document.getElementById('lista-esercenti'),
  inputSpesaLuogo: document.getElementById('input-spesa-luogo'),
  inputSpesaDescrizione: document.getElementById('input-spesa-descrizione'),
  inputSpesaImporto: document.getElementById('input-spesa-importo'),
  inputSpesaNote: document.getElementById('input-spesa-note'),

  viewCamera: document.getElementById('view-camera'),

  cameraVideo: document.getElementById('camera-video'),
  cameraCanvas: document.getElementById('camera-canvas'),
  cameraFlash: document.getElementById('camera-flash'),
  cameraCategoryLabel: document.getElementById('camera-category-label'),
  btnCameraShutter: document.getElementById('btn-camera-shutter'),
  btnCameraCancel: document.getElementById('btn-camera-cancel'),

  viewRifinisci: document.getElementById('view-rifinisci'),
  rifinisciStage: document.getElementById('rifinisci-stage'),
  rifinisciImg: document.getElementById('rifinisci-img'),
  rifinisciPoly: document.getElementById('rifinisci-poly'),
  rifinisciHandles: [
    document.getElementById('handle-0'),
    document.getElementById('handle-1'),
    document.getElementById('handle-2'),
    document.getElementById('handle-3')
  ],
  rifinisciFlash: document.getElementById('rifinisci-flash'),
  inputDataRifinisci: document.getElementById('input-data-rifinisci'),
  btnRifinisciAnnulla: document.getElementById('btn-rifinisci-annulla'),
  btnRifinisciConferma: document.getElementById('btn-rifinisci-conferma'),
  rifinisciLoading: document.getElementById('rifinisci-loading'),

  confirmDialog: document.getElementById('confirm-dialog'),
  confirmMessage: document.getElementById('confirm-message'),
  confirmCancel: document.getElementById('confirm-cancel'),
  confirmOk: document.getElementById('confirm-ok'),

  pinDialog: document.getElementById('pin-dialog'),
  pinMessaggio: document.getElementById('pin-messaggio'),
  inputPin: document.getElementById('input-pin'),
  pinErrore: document.getElementById('pin-errore'),
  pinSalta: document.getElementById('pin-salta'),
  pinConferma: document.getElementById('pin-conferma')
};

/* =========================================================
   DIALOGO DI CONFERMA GENERICO
   ========================================================= */

function chiediConferma(messaggio) {
  return new Promise((resolve) => {
    el.confirmMessage.textContent = messaggio;
    el.confirmDialog.classList.remove('hidden');

    const onOk = () => { pulisci(); resolve(true); };
    const onCancel = () => { pulisci(); resolve(false); };
    function pulisci() {
      el.confirmDialog.classList.add('hidden');
      el.confirmOk.removeEventListener('click', onOk);
      el.confirmCancel.removeEventListener('click', onCancel);
    }
    el.confirmOk.addEventListener('click', onOk);
    el.confirmCancel.addEventListener('click', onCancel);
  });
}

// Un pulsante di export/PDF collegato direttamente a una funzione async, se questa
// lancia un errore, fallisce in silenzio: l'utente clicca e non vede succedere
// nulla, senza nessun indizio del perché. Ogni bottone che avvia un'azione async
// va sempre collegato tramite questo, non con una arrow function diretta.
function eseguiConGestioneErrori(azioneAsync, descrizioneAzione) {
  return async (...args) => {
    try {
      await azioneAsync(...args);
    } catch (err) {
      console.error(`Errore durante "${descrizioneAzione}":`, err);
      alert(`⚠ Si è verificato un problema durante "${descrizioneAzione}" (${err.message || err}). Riprova; se il problema persiste, segnala questo messaggio.`);
    }
  };
}

/* =========================================================
   FOTOCAMERA
   ========================================================= */

async function apriFotocameraSpesaAI() {
  stato.cameraContesto = 'spesa-ai';
  el.cameraCategoryLabel.textContent = '📷 Scontrino';
  el.viewCamera.classList.remove('hidden');

  try {
    stato.cameraStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 2560 },
        height: { ideal: 1440 }
      },
      audio: false
    });
    el.cameraVideo.srcObject = stato.cameraStream;
  } catch (err) {
    alert('Impossibile accedere alla fotocamera: ' + err.message);
    chiudiFotocamera();
  }
}

function chiudiFotocamera() {
  if (stato.cameraStream) {
    stato.cameraStream.getTracks().forEach(t => t.stop());
    stato.cameraStream = null;
  }
  el.viewCamera.classList.add('hidden');
}

function comprimiImmagineACanvas(sourceCanvas, maxLato = MAX_LATO_LUNGO) {
  const { width, height } = sourceCanvas;
  const latoLungo = Math.max(width, height);
  const scala = latoLungo > maxLato ? maxLato / latoLungo : 1;
  const targetW = Math.round(width * scala);
  const targetH = Math.round(height * scala);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetW;
  outCanvas.height = targetH;
  const ctx = outCanvas.getContext('2d');
  ctx.filter = 'contrast(1.15) saturate(1.05)';
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);
  return outCanvas;
}

function canvasABlob(canvas, qualita = JPEG_QUALITY) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', qualita));
}

function comprimiImmagine(sourceCanvas) {
  return canvasABlob(comprimiImmagineACanvas(sourceCanvas));
}

function ritagliaCanvas(sorgente, riquadro) {
  const margineX = sorgente.width * 0.03;
  const margineY = sorgente.height * 0.03;

  const x0 = Math.max(0, Math.floor(riquadro.x0 - margineX));
  const y0 = Math.max(0, Math.floor(riquadro.y0 - margineY));
  const x1 = Math.min(sorgente.width, Math.ceil(riquadro.x1 + margineX));
  const y1 = Math.min(sorgente.height, Math.ceil(riquadro.y1 + margineY));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(sorgente, x0, y0, w, h, 0, 0, w, h);
  return out;
}

function scattaFoto() {
  const video = el.cameraVideo;
  const canvas = el.cameraCanvas;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  if (navigator.vibrate) navigator.vibrate(60);

  const grezza = document.createElement('canvas');
  grezza.width = canvas.width;
  grezza.height = canvas.height;
  grezza.getContext('2d').drawImage(canvas, 0, 0);

  // Il ritaglio sfondo/scontrino per il rimborso lo tenta in automatico l'IA
  // (dai blocchi di testo individuati dall'OCR): niente trascina-angoli manuale,
  // a meno che l'IA non riesca a isolare un riquadro affidabile (vedi elaboraScontrinoAI).
  chiudiFotocamera();
  elaboraScontrinoAI(grezza);
}

function mostraFlash(elemento) {
  return new Promise((resolve) => {
    elemento.classList.remove('hidden');
    void elemento.offsetWidth;
    elemento.classList.remove('hidden');
    setTimeout(() => {
      elemento.classList.add('hidden');
      resolve();
    }, 350);
  });
}

/* =========================================================
   RIFINITURA: SELEZIONE ANGOLI + CORREZIONE PROSPETTICA
   ========================================================= */

function apriRifinisci() {
  const url = URL.createObjectURL(dataURLtoBlobSync(stato.fotoGrezza));
  el.rifinisciImg.onload = () => {
    URL.revokeObjectURL(url);
    inizializzaAngoliDefault();
    renderPoligono();
  };
  el.rifinisciImg.src = url;

  el.inputDataRifinisci.value = stato.dataScontrino;
  el.viewRifinisci.classList.remove('hidden');
}

function dataURLtoBlobSync(canvas) {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  const [meta, base64] = dataUrl.split(',');
  const mime = meta.match(/:(.*?);/)[1];
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function inizializzaAngoliDefault() {
  const rect = el.rifinisciImg.getBoundingClientRect();
  const stageRect = el.rifinisciStage.getBoundingClientRect();
  const left = rect.left - stageRect.left;
  const top = rect.top - stageRect.top;
  const margineX = rect.width * 0.1;
  const margineY = rect.height * 0.1;

  stato.angoli = [
    { x: left + margineX, y: top + margineY },
    { x: left + rect.width - margineX, y: top + margineY },
    { x: left + rect.width - margineX, y: top + rect.height - margineY },
    { x: left + margineX, y: top + rect.height - margineY }
  ];
}

function renderPoligono() {
  const punti = stato.angoli.map(p => `${p.x},${p.y}`).join(' ');
  el.rifinisciPoly.setAttribute('points', punti);
  stato.angoli.forEach((p, i) => {
    el.rifinisciHandles[i].style.left = `${p.x}px`;
    el.rifinisciHandles[i].style.top = `${p.y}px`;
  });
}

function limitaAlloStage(x, y) {
  const stageRect = el.rifinisciStage.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(stageRect.width, x)),
    y: Math.max(0, Math.min(stageRect.height, y))
  };
}

function onHandlePointerDown(e) {
  const idx = Number(e.currentTarget.dataset.idx);
  stato.angoloTrascinato = idx;
  e.currentTarget.setPointerCapture(e.pointerId);
  e.preventDefault();
}

function onStagePointerMove(e) {
  if (stato.angoloTrascinato === null) return;
  const stageRect = el.rifinisciStage.getBoundingClientRect();
  const punto = limitaAlloStage(e.clientX - stageRect.left, e.clientY - stageRect.top);
  stato.angoli[stato.angoloTrascinato] = punto;
  renderPoligono();
  e.preventDefault();
}

function onStagePointerUp() {
  stato.angoloTrascinato = null;
}

function chiudiRifinisci() {
  el.viewRifinisci.classList.add('hidden');
  stato.fotoGrezza = null;
  stato.angoli = null;
  stato.angoloTrascinato = null;
}

function annullaRifinisci() {
  chiudiRifinisci();
}

function mappaAngoliSuSorgente() {
  const imgRect = el.rifinisciImg.getBoundingClientRect();
  const stageRect = el.rifinisciStage.getBoundingClientRect();
  const natW = el.rifinisciImg.naturalWidth;
  const natH = el.rifinisciImg.naturalHeight;
  const scala = Math.min(imgRect.width / natW, imgRect.height / natH);

  const imgLeft = imgRect.left - stageRect.left;
  const imgTop = imgRect.top - stageRect.top;

  return stato.angoli.map(p => ({
    x: (p.x - imgLeft) / scala,
    y: (p.y - imgTop) / scala
  }));
}

function invertiMat3(m) {
  const a = m[0], b = m[1], c = m[2];
  const d = m[3], e = m[4], f = m[5];
  const g = m[6], h = m[7], i = m[8];

  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const Dd = c * h - b * i;
  const E = a * i - c * g;
  const F = b * g - a * h;
  const G = b * f - c * e;
  const H = c * d - a * f;
  const I = a * e - b * d;

  const det = a * A + b * B + c * C;
  const invDet = 1 / det;

  return [
    A * invDet, Dd * invDet, G * invDet,
    B * invDet, E * invDet, H * invDet,
    C * invDet, F * invDet, I * invDet
  ];
}

function moltiplicaMat3(A, B) {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += A[i * 3 + k] * B[k * 3 + j];
      r[i * 3 + j] = s;
    }
  }
  return r;
}

function affineDaTriangoli(src, dst) {
  const P = [src[0].x, src[1].x, src[2].x, src[0].y, src[1].y, src[2].y, 1, 1, 1];
  const Q = [dst[0].x, dst[1].x, dst[2].x, dst[0].y, dst[1].y, dst[2].y, 1, 1, 1];
  const M = moltiplicaMat3(Q, invertiMat3(P));
  return { a: M[0], c: M[1], e: M[2], b: M[3], d: M[4], f: M[5] };
}

function disegnaTriangoloWarp(ctx, sorgente, src3, dst3) {
  const minX = Math.max(0, Math.floor(Math.min(src3[0].x, src3[1].x, src3[2].x)) - 1);
  const minY = Math.max(0, Math.floor(Math.min(src3[0].y, src3[1].y, src3[2].y)) - 1);
  const maxX = Math.min(sorgente.width, Math.ceil(Math.max(src3[0].x, src3[1].x, src3[2].x)) + 1);
  const maxY = Math.min(sorgente.height, Math.ceil(Math.max(src3[0].y, src3[1].y, src3[2].y)) + 1);
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);

  const srcRel = src3.map(p => ({ x: p.x - minX, y: p.y - minY }));
  const { a, b, c, d, e, f } = affineDaTriangoli(srcRel, dst3);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(dst3[0].x, dst3[0].y);
  ctx.lineTo(dst3[1].x, dst3[1].y);
  ctx.lineTo(dst3[2].x, dst3[2].y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(sorgente, minX, minY, w, h, 0, 0, w, h);
  ctx.restore();
}

function correggiProspettiva(sorgente, angoliSorgente, largOutput, altOutput) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = largOutput;
  outCanvas.height = altOutput;
  const ctx = outCanvas.getContext('2d');
  // Sfondo bianco: dove i triangoli non coprono (giunture, angoli fuori foto) il
  // JPEG non esce piu' nero.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, largOutput, altOutput);

  const COLONNE = 18, RIGHE = 24;
  const [tl, tr, br, bl] = angoliSorgente;

  function puntoSorgente(u, v) {
    const top = { x: tl.x + (tr.x - tl.x) * u, y: tl.y + (tr.y - tl.y) * u };
    const bottom = { x: bl.x + (br.x - bl.x) * u, y: bl.y + (br.y - bl.y) * u };
    return { x: top.x + (bottom.x - top.x) * v, y: top.y + (bottom.y - top.y) * v };
  }

  for (let riga = 0; riga < RIGHE; riga++) {
    for (let col = 0; col < COLONNE; col++) {
      const u0 = col / COLONNE, u1 = (col + 1) / COLONNE;
      const v0 = riga / RIGHE, v1 = (riga + 1) / RIGHE;

      const sTL = puntoSorgente(u0, v0);
      const sTR = puntoSorgente(u1, v0);
      const sBR = puntoSorgente(u1, v1);
      const sBL = puntoSorgente(u0, v1);

      const dTL = { x: u0 * largOutput, y: v0 * altOutput };
      const dTR = { x: u1 * largOutput, y: v0 * altOutput };
      const dBR = { x: u1 * largOutput, y: v1 * altOutput };
      const dBL = { x: u0 * largOutput, y: v1 * altOutput };

      disegnaTriangoloWarp(ctx, sorgente, [sTL, sTR, sBR], [dTL, dTR, dBR]);
      disegnaTriangoloWarp(ctx, sorgente, [sTL, sBR, sBL], [dTL, dBR, dBL]);
    }
  }

  return outCanvas;
}

function lunghezza(p1, p2) {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

/* =========================================================
   RITAGLIO AUTOMATICO SUL TELEFONO (10/12/2026)
   Trova lo scontrino (carta chiara) sullo sfondo e ne restituisce i 4 angoli
   [alto-sx, alto-dx, basso-dx, basso-sx] nelle coordinate della foto, oppure
   null se non e' sicuro. Lavora su una copia piccola: veloce e senza rete,
   quindi funziona anche se l'IA non risponde.
   ========================================================= */

function trovaScontrinoNellaFoto(sorgente) {
  try {
    const LATO = 360;
    const scala = Math.min(1, LATO / Math.max(sorgente.width, sorgente.height));
    const w = Math.max(1, Math.round(sorgente.width * scala));
    const h = Math.max(1, Math.round(sorgente.height * scala));
    const piccola = document.createElement('canvas');
    piccola.width = w;
    piccola.height = h;
    const ctx = piccola.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'blur(1.5px)';
    ctx.drawImage(sorgente, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    piccola.width = piccola.height = 0; // libera subito la memoria (iPhone)

    // Punteggio "carta": chiaro e poco colorato.
    const n = w * h;
    const punteggio = new Uint8ClampedArray(n);
    const istogramma = new Array(256).fill(0);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const r = px[j], g = px[j + 1], bl = px[j + 2];
      const max = Math.max(r, g, bl), min = Math.min(r, g, bl);
      const v = Math.max(0, Math.min(255, Math.round((r + g + bl) / 3 - 0.6 * (max - min))));
      punteggio[i] = v;
      istogramma[v]++;
    }

    // Soglia di Otsu: separa carta e sfondo.
    let somma = 0;
    for (let t = 0; t < 256; t++) somma += t * istogramma[t];
    let sommaB = 0, pesoB = 0, migliore = 0, soglia = 128;
    for (let t = 0; t < 256; t++) {
      pesoB += istogramma[t];
      if (!pesoB) continue;
      const pesoF = n - pesoB;
      if (!pesoF) break;
      sommaB += t * istogramma[t];
      const mB = sommaB / pesoB, mF = (somma - sommaB) / pesoF;
      const varianza = pesoB * pesoF * (mB - mF) * (mB - mF);
      if (varianza > migliore) { migliore = varianza; soglia = t; }
    }

    // Parte chiara piu' grande (pezzi collegati).
    const etichetta = new Int32Array(n);
    const pila = new Int32Array(n);
    let migliorEt = 0, migliorArea = 0, et = 0;
    for (let i = 0; i < n; i++) {
      if (etichetta[i] || punteggio[i] <= soglia) continue;
      et++;
      let cima = 0, area = 0;
      pila[cima++] = i;
      etichetta[i] = et;
      while (cima) {
        const p = pila[--cima];
        area++;
        const x = p % w, y = (p - x) / w;
        const vicini = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
        for (const q of vicini) {
          if (q >= 0 && !etichetta[q] && punteggio[q] > soglia) {
            etichetta[q] = et;
            pila[cima++] = q;
          }
        }
      }
      if (area > migliorArea) { migliorArea = area; migliorEt = et; }
    }
    const frazione = migliorArea / n;
    if (!migliorEt || frazione < 0.04 || frazione > 0.92) return null;

    // Angoli: i punti estremi della parte trovata.
    let tl = null, tr = null, br = null, bl = null;
    let minS = Infinity, maxS = -Infinity, minD = Infinity, maxD = -Infinity;
    for (let p = 0; p < n; p++) {
      if (etichetta[p] !== migliorEt) continue;
      const x = p % w, y = (p - x) / w;
      const s = x + y, d = x - y;
      if (s < minS) { minS = s; tl = { x, y }; }
      if (s > maxS) { maxS = s; br = { x, y }; }
      if (d > maxD) { maxD = d; tr = { x, y }; }
      if (d < minD) { minD = d; bl = { x, y }; }
    }
    const angoli = [tl, tr, br, bl];

    // Controlli: lati non troppo corti e quadrilatero "pieno" di carta.
    const areaQuad = Math.abs(
      (tl.x * tr.y - tr.x * tl.y) + (tr.x * br.y - br.x * tr.y) +
      (br.x * bl.y - bl.x * br.y) + (bl.x * tl.y - tl.x * bl.y)
    ) / 2;
    if (areaQuad < 1) return null;
    const riempimento = migliorArea / areaQuad;
    if (riempimento < 0.8 || riempimento > 1.25) return null;
    const lati = [lunghezza(tl, tr), lunghezza(tr, br), lunghezza(br, bl), lunghezza(bl, tl)];
    if (Math.min(...lati) < Math.max(w, h) * 0.08) return null;

    // Riporta sulla foto vera, con un filo di margine verso l'esterno.
    const cx = (tl.x + tr.x + br.x + bl.x) / 4, cy = (tl.y + tr.y + br.y + bl.y) / 4;
    return angoli.map(p => ({
      x: Math.max(0, Math.min(sorgente.width, (cx + (p.x - cx) * 1.02) / scala)),
      y: Math.max(0, Math.min(sorgente.height, (cy + (p.y - cy) * 1.02) / scala))
    }));
  } catch (e) {
    console.warn('Ritaglio automatico non riuscito', e);
    return null;
  }
}

function ritagliaScontrinoAutomatico(sorgente) {
  const angoli = trovaScontrinoNellaFoto(sorgente);
  if (!angoli) return null;
  const [tl, tr, br, bl] = angoli;
  let largh = (lunghezza(tl, tr) + lunghezza(bl, br)) / 2;
  let alt = (lunghezza(tl, bl) + lunghezza(tr, br)) / 2;
  const riduci = Math.min(1, MAX_LATO_LUNGO / Math.max(largh, alt));
  largh = Math.max(200, Math.round(largh * riduci));
  alt = Math.max(200, Math.round(alt * riduci));
  return correggiProspettiva(sorgente, angoli, largh, alt);
}

async function confermaRifinisci() {
  el.rifinisciLoading.classList.remove('hidden');

  await new Promise((resolve) => setTimeout(resolve, 20));

  try {
    const angoliSorgente = mappaAngoliSuSorgente();
    const [tl, tr, br, bl] = angoliSorgente;

    const largOutput = Math.round((lunghezza(tl, tr) + lunghezza(bl, br)) / 2);
    const altOutput = Math.round((lunghezza(tl, bl) + lunghezza(tr, br)) / 2);

    const warpCanvas = correggiProspettiva(
      stato.fotoGrezza,
      angoliSorgente,
      Math.max(200, largOutput),
      Math.max(200, altOutput)
    );

    // A questo punto i dati sono già stati letti dall'IA (siamo qui solo perché
    // non era riuscita a isolare da sola un riquadro affidabile): il ritaglio
    // manuale serve solo per la foto, non va rifatta la lettura.
    const blobRitagliato = await comprimiImmagine(warpCanvas);
    impostaFotoSpesa(blobRitagliato);
    await mostraFlash(el.rifinisciFlash);
    chiudiRifinisci();
    el.statoScattaRimborso.classList.remove('hidden');
    el.statoScattaRimborso.textContent = '✅ Foto ritagliata. Controlla i dati prima di salvare.';
    setTimeout(() => el.statoScattaRimborso.classList.add('hidden'), 5000);
  } finally {
    el.rifinisciLoading.classList.add('hidden');
  }
}

/* =========================================================
   EXPORT PDF
   ========================================================= */

function blobADataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function caricaImmagine(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

async function esportaFotoBooklet(immagini, nomeFile, messaggioVuoto) {
  if (immagini.length === 0) {
    alert(messaggioVuoto);
    return;
  }

  // Una singola foto non leggibile (es. un dato corrotto rimasto da un vecchio
  // bug di backup/ripristino) non deve bloccare l'esportazione delle altre: le
  // proviamo a caricare tutte prima, saltando solo quelle che falliscono.
  const paginePronte = [];
  let scartate = 0;
  for (const immagine of immagini) {
    try {
      const dataUrl = await blobADataUrl(immagine);
      const img = await caricaImmagine(dataUrl);
      paginePronte.push({ dataUrl, img });
    } catch (err) {
      console.error('Foto non leggibile, saltata nell\'export:', immagine, err);
      scartate++;
    }
  }

  if (paginePronte.length === 0) {
    alert(`Nessuna foto leggibile da esportare (${scartate} scartate perché corrotte).`);
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margine = 10;

  paginePronte.forEach(({ dataUrl, img }, i) => {
    if (i > 0) doc.addPage();

    const maxW = pageW - margine * 2;
    const maxH = pageH - margine * 2;
    const scala = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * scala;
    const h = img.height * scala;
    const x = (pageW - w) / 2;
    const y = (pageH - h) / 2;

    doc.addImage(dataUrl, 'JPEG', x, y, w, h);
  });

  doc.save(nomeFile);
  if (scartate > 0) {
    alert(`Esportate ${paginePronte.length} foto. ${scartate} scontrini avevano una foto non leggibile (corrotta) e sono stati saltati: controllali nell'elenco spese.`);
  }
}

async function getSpeseConFotoDelMese(meseAnno, categoria = null) {
  const spese = await getSpeseDelMese(meseAnno);
  return spese.filter(s => s.immagine && (categoria === null || s.categoria === categoria));
}

async function esportaScontriniDaSpese(categoria, meseAnno) {
  // "generico" include anche i gasolio: un gasolio e' comunque un rimborso.
  const spese = await getSpeseConFotoDelMese(meseAnno, categoria === 'generico' ? null : categoria);

  await esportaFotoBooklet(
    spese.map(s => s.immagine),
    nomeFileExport(categoria, meseAnno),
    `Nessuno scontrino ${categoria === 'gasolio' ? 'gasolio' : categoria === 'personale' ? 'personale' : ''} da esportare per ${etichettaMese(meseAnno)}.`
  );
}

/* =========================================================
   EVENT LISTENER
   ========================================================= */

el.btnCameraShutter.addEventListener('click', scattaFoto);
el.btnCameraCancel.addEventListener('click', chiudiFotocamera);

el.rifinisciHandles.forEach(handle => handle.addEventListener('pointerdown', onHandlePointerDown));
el.rifinisciStage.addEventListener('pointermove', onStagePointerMove);
el.rifinisciStage.addEventListener('pointerup', onStagePointerUp);
el.rifinisciStage.addEventListener('pointercancel', onStagePointerUp);
el.btnRifinisciAnnulla.addEventListener('click', annullaRifinisci);
el.btnRifinisciConferma.addEventListener('click', confermaRifinisci);

/* =========================================================
   HUB / DIPENDENTE ATTIVO
   ========================================================= */

function inizializzaDipendente() {
  const salvato = localStorage.getItem('dipendenteAttivo');
  if (salvato) el.selectDipendente.value = salvato;
  aggiornaVisibilitaSpesePersonali();
}

// Le spese "Personale" sono visibili solo a chi le usa davvero (su richiesta
// esplicita): per tutti gli altri dipendenti il controllo resta nascosto,
// esattamente come prima di questa funzione.
const DIPENDENTI_SPESE_PERSONALI = ['Sebastiano Lovison', 'Paolo Benà', 'Alessandro Meschiari'];

function puoUsareSpesePersonali(dipendente) {
  return DIPENDENTI_SPESE_PERSONALI.includes(dipendente);
}

function aggiornaVisibilitaSpesePersonali() {
  const abilitato = puoUsareSpesePersonali(localStorage.getItem('dipendenteAttivo'));
  el.opzioneCategoriaPersonale.classList.toggle('hidden', !abilitato);
  el.btnExportScontriniPersonale.classList.toggle('hidden', !abilitato);
}

function apriFatturazione() {
  el.viewHub.classList.add('hidden');
  el.viewFatturazione.classList.remove('hidden');
}

function tornaAllHubDaFatturazione() {
  el.viewFatturazione.classList.add('hidden');
  el.viewHub.classList.remove('hidden');
}

function verificaQrFatturazione() {
  if (el.imgQrFatturazione.complete && el.imgQrFatturazione.naturalWidth === 0) {
    el.imgQrFatturazione.closest('.fatturazione-qr').classList.add('hidden');
  }
}
el.imgQrFatturazione.addEventListener('error', verificaQrFatturazione);
verificaQrFatturazione();

/* =========================================================
   ATTIVITÀ — navigazione e rendering
   ========================================================= */

async function apriAttivita() {
  el.viewHub.classList.add('hidden');
  el.viewAttivita.classList.remove('hidden');
  await aggiornaAttivita();
}

function tornaAllHubDaAttivita() {
  el.viewAttivita.classList.add('hidden');
  el.viewHub.classList.remove('hidden');
}

async function cambiaMeseAttivita(delta) {
  stato.meseAttivoAttivita = aggiungiMesi(stato.meseAttivoAttivita, delta);
  await aggiornaAttivita();
}

async function aggiornaAttivita() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  el.monthLabelAttivita.textContent = etichettaMese(stato.meseAttivoAttivita);

  const [statoMese, giorni] = await Promise.all([
    getStatoMeseAttivita(stato.meseAttivoAttivita),
    getGiorniAttivitaDelMese(stato.meseAttivoAttivita, dipendente)
  ]);

  const chiuso = statoMese.chiuso;
  el.monthClosedBadgeAttivita.classList.toggle('hidden', !chiuso);
  el.btnAddGiorno.disabled = chiuso;
  el.btnReopenMonthAttivita.classList.toggle('hidden', !chiuso);

  renderListaGiorniAttivita(giorni, chiuso);
  scaricaRisorsaDalServer(RISORSA_ATTIVITA_GIORNI, stato.meseAttivoAttivita);
  scaricaStatoMeseSeDiverso('attivita', stato.meseAttivoAttivita, chiuso, setStatoMeseAttivita, aggiornaAttivita);
}

function renderListaGiorniAttivita(giorni, meseChiuso) {
  el.listaGiorniAttivita.innerHTML = '';
  el.listaGiorniAttivitaEmpty.classList.toggle('hidden', giorni.length > 0);

  // In elenco la piu' recente prima (piu' probabile da dover aggiornare):
  // solo per la visualizzazione, l'ordine cronologico "vero" (usato da
  // export ed elaborazioni) resta quello di getGiorniAttivitaDelMese.
  const giorniOrdinati = [...giorni].reverse();

  for (const g of giorniOrdinati) {
    const item = document.createElement('div');
    item.className = 'giorno-item';

    const header = document.createElement('div');
    header.className = 'giorno-item-header';

    const info = document.createElement('div');
    info.className = 'spesa-item-info';

    const dataFormattata = parseDataISO(g.data).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const etichettaTipo = g.tipoGiorno === 'ferie' ? 'Ferie'
      : g.tipoGiorno === 'malattia' ? 'Malattia'
      : g.tipoGiorno === 'infortunio' ? 'Infortunio'
      : g.tipoGiorno === 'l104' ? 'L.104'
      : g.tipoGiorno === 'corso' ? 'Corso'
      : g.tipoGiorno === 'permesso_universita' ? 'Permesso Università'
      : g.tipoGiorno === 'aspettativa' ? 'Aspettativa non retribuita'
      : g.tipoGiorno === 'smart' ? 'Smart working'
      : `${g.righe.length} ${g.righe.length === 1 ? 'tappa' : 'tappe'}`;

    const titolo = document.createElement('span');
    titolo.className = 'spesa-item-titolo';
    titolo.textContent = `${dataFormattata} · ${etichettaTipo}`;
    info.appendChild(titolo);

    const dettaglio = document.createElement('span');
    dettaglio.className = 'spesa-item-dettaglio';
    const clientiElencati = [...new Set(g.righe.map(r => r.cliente).filter(Boolean))].join(', ');
    dettaglio.textContent = clientiElencati || (g.righe[0] ? g.righe[0].note : '');
    info.appendChild(dettaglio);

    header.appendChild(info);

    if (g.multiClienteNonRisolto) {
      const avviso = document.createElement('span');
      avviso.className = 'spesa-item-importo';
      avviso.style.color = 'var(--danger)';
      avviso.textContent = '⚠ % da fare';
      header.appendChild(avviso);
    }

    item.appendChild(header);

    const dettaglioEspanso = document.createElement('div');
    dettaglioEspanso.className = 'giorno-item-dettaglio-espanso hidden';

    for (const r of g.righe) {
      const riga = document.createElement('p');
      riga.className = 'giorno-riga-dettaglio';
      const parti = [];
      const ePermesso = r.cliente === CLIENTE_PERMESSO;
      if (ePermesso) {
        if (r.orarioInizioPermesso) parti.push(`dalle ${r.orarioInizioPermesso}`);
        if (r.orarioFinePermesso) parti.push(`alle ${r.orarioFinePermesso}`);
        parti.push('<strong>Permesso</strong>');
      } else {
        if (r.orarioSwitch) parti.push(`dalle ${r.orarioSwitch}`);
        if (r.cliente) parti.push(`<strong>${r.cliente}${r.codice ? ' ' + r.codice : ''}</strong>`);
        if (r.cantiere) parti.push(r.cantiere);
      }
      if (r.percentuale !== null && r.percentuale !== undefined) parti.push(`${r.percentuale}%`);
      if (r.note) parti.push(r.note);
      riga.innerHTML = parti.join(' · ');
      dettaglioEspanso.appendChild(riga);
    }

    const rigaAzioni = document.createElement('div');
    rigaAzioni.className = 'giorno-azioni-espanse';

    const btnModifica = document.createElement('button');
    btnModifica.type = 'button';
    btnModifica.className = 'btn-secondary';
    btnModifica.textContent = '✏️ Modifica';
    btnModifica.disabled = meseChiuso;
    btnModifica.addEventListener('click', (e) => {
      e.stopPropagation();
      apriGiornoForm(g);
    });
    rigaAzioni.appendChild(btnModifica);

    const btnElimina = document.createElement('button');
    btnElimina.type = 'button';
    btnElimina.className = 'btn-elimina-giorno';
    btnElimina.textContent = '🗑 Elimina giornata';
    btnElimina.addEventListener('click', (e) => {
      e.stopPropagation();
      eliminaGiornoAttivitaConferma(g);
    });
    rigaAzioni.appendChild(btnElimina);

    dettaglioEspanso.appendChild(rigaAzioni);

    item.appendChild(dettaglioEspanso);

    header.addEventListener('click', () => {
      dettaglioEspanso.classList.toggle('hidden');
    });

    el.listaGiorniAttivita.appendChild(item);
  }
}

async function eliminaGiornoAttivitaConferma(giorno) {
  const dataEtichetta = parseDataISO(giorno.data).toLocaleDateString('it-IT');
  const conferma = await chiediConferma(`Eliminare la giornata del ${dataEtichetta}?`);
  if (!conferma) return;
  const syncId = giorno.syncId;
  if (syncId) aggiungiEliminazionePendente(syncId, 'attivita-giorni');
  await eliminaGiornoAttivita(giorno.id);
  await aggiornaAttivita();
  eliminaRecordSulServer(RISORSA_ATTIVITA_GIORNI, syncId);
}

async function chiudiMeseAttivita() {
  const conferma = await chiediConferma(
    `Chiudere ${etichettaMese(stato.meseAttivoAttivita)}? Potrai comunque riaprirlo in seguito.`
  );
  if (!conferma) return;
  await setStatoMeseAttivita(stato.meseAttivoAttivita, true);
  await aggiornaAttivita();
  sincronizzaStatoMese('attivita', stato.meseAttivoAttivita, true);
}

async function riapriMeseAttivita() {
  const conferma = await chiediConferma(`Riaprire ${etichettaMese(stato.meseAttivoAttivita)} per modificarlo?`);
  if (!conferma) return;
  await setStatoMeseAttivita(stato.meseAttivoAttivita, false);
  await aggiornaAttivita();
  sincronizzaStatoMese('attivita', stato.meseAttivoAttivita, false);
}

/* =========================================================
   ATTIVITÀ — anagrafica clienti/cantieri
   ========================================================= */

async function apriAnagrafica() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    alert('Seleziona prima un dipendente nell\'hub.');
    return;
  }
  const anagrafica = await getAnagraficaAttivita(dipendente);
  el.inputTC.value = anagrafica.tc || suggerisciSiglaTC(dipendente);
  el.inputOrarioInizio.value = anagrafica.orarioInizio || '08:00';
  el.inputOrarioFine.value = anagrafica.orarioFine || '17:00';
  const radioModalita = document.querySelector(`input[name="modalita-percentuale"][value="${anagrafica.modalitaPercentuale}"]`);
  if (radioModalita) radioModalita.checked = true;
  scaricaAnagraficaSeMancante(dipendente); // in background: se manca in locale, la prossima apertura la troverà

  el.viewAttivita.classList.add('hidden');
  el.viewAnagrafica.classList.remove('hidden');
}

function chiudiAnagrafica() {
  el.viewAnagrafica.classList.add('hidden');
  el.viewAttivita.classList.remove('hidden');
}

async function salvaAnagraficaDaForm() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) return;

  const radioModalita = document.querySelector('input[name="modalita-percentuale"]:checked');
  // L'elenco clienti/cantieri non si tocca mai da qui (e' condiviso, vedi
  // CANTIERI_ATTIVI): leggiamo il record grezzo, non quello di
  // getAnagraficaAttivita che lo sovrascrive sempre in lettura, cosi' il
  // valore salvato in precedenza per questo dipendente resta intatto.
  const precedente = await getAnagraficaGrezza(dipendente);

  const record = {
    dipendente,
    tc: (el.inputTC.value || '').trim().toUpperCase(),
    orarioInizio: el.inputOrarioInizio.value || '08:00',
    orarioFine: el.inputOrarioFine.value || '17:00',
    modalitaPercentuale: radioModalita ? radioModalita.value : 'cliente',
    clienti: (precedente && precedente.clienti) || []
  };
  await salvaAnagraficaAttivita(record);
  sincronizzaAnagraficaAttivita(record);

  chiudiAnagrafica();
}

/* =========================================================
   ATTIVITÀ — dettatura vocale note
   ========================================================= */

function correggiTestoDettato(testo) {
  let t = testo.trim().replace(/\s+/g, ' ');
  if (!t) return t;

  const sostituzioni = [
    [/\bpunto e virgola\b/gi, ';'],
    [/\bpunto interrogativo\b/gi, '?'],
    [/\bpunto esclamativo\b/gi, '!'],
    [/\bdue punti\b/gi, ':'],
    [/\bvirgola\b/gi, ','],
    [/\bpunto\b/gi, '.']
  ];
  for (const [regex, sostituto] of sostituzioni) t = t.replace(regex, sostituto);

  t = t.replace(/\s+([,.;:!?])/g, '$1');
  t = t.charAt(0).toUpperCase() + t.slice(1);
  t = t.replace(/([.!?]\s+)([a-zàèéìòù])/g, (m, sep, lettera) => sep + lettera.toUpperCase());
  if (!/[.!?]$/.test(t)) t += '.';
  return t;
}

function abilitaDettatura(input, btnMic) {
  const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognitionCtor) {
    btnMic.classList.add('hidden');
    return;
  }

  let riconoscimento = null;

  btnMic.addEventListener('click', () => {
    if (riconoscimento) return;
    riconoscimento = new SpeechRecognitionCtor();
    riconoscimento.lang = 'it-IT';
    riconoscimento.interimResults = false;
    riconoscimento.maxAlternatives = 1;

    btnMic.classList.add('mic-attivo');

    riconoscimento.addEventListener('result', (e) => {
      const testoGrezzo = e.results[0][0].transcript;
      input.value = correggiTestoDettato(testoGrezzo);
      input.dispatchEvent(new Event('input'));
    });
    riconoscimento.addEventListener('end', () => {
      btnMic.classList.remove('mic-attivo');
      riconoscimento = null;
    });
    riconoscimento.addEventListener('error', () => {
      btnMic.classList.remove('mic-attivo');
      riconoscimento = null;
    });

    riconoscimento.start();
  });
}

/* =========================================================
   ATTIVITÀ — dettatura vocale intera giornata (AI)
   ========================================================= */

// Note delle tappe: oltre questa lunghezza il PDF Attivita' non riesce piu' a stamparle (4 righe a 4,2 pt).
const LUNGHEZZA_MAX_NOTE_TAPPA = 260;
const AI_WORKER_URL = 'https://lb-gestionale-ai.arianuova.workers.dev';

function formGiornoHaContenuto() {
  const tappaConDati = [...el.listaTappe.children].some(div => div.querySelector('.tappa-cliente').value);
  return Boolean(
    tappaConDati ||
    el.inputFerieLuogo.value ||
    el.inputMalattiaNote.value ||
    el.inputInfortunioNote.value ||
    el.inputSmartNote.value ||
    el.selectSmartCliente.value
  );
}

function applicaTappaAI(div, tappa) {
  const ePermesso = tappa.cliente === 'PERMESSO';
  const selectCliente = div.querySelector('.tappa-cliente');
  selectCliente.value = ePermesso ? CLIENTE_PERMESSO : (tappa.cliente || '');
  selectCliente.dispatchEvent(new Event('change'));
  if (ePermesso) {
    div.querySelector('.tappa-permesso-inizio').value = tappa.orario || '';
    div.querySelector('.tappa-permesso-fine').value = tappa.orarioFinePermesso || '';
  } else {
    const selectCantiere = div.querySelector('.tappa-cantiere');
    selectCantiere.value = tappa.cantiere || '';
    selectCantiere.dispatchEvent(new Event('change'));
    div.querySelector('.tappa-orario-switch').value = tappa.orario || '';
  }
  div.querySelector('.tappa-note').value = tappa.note || '';
}

function applicaRisultatoAI(risultato) {
  const tipiValidi = ['normale', 'ferie', 'malattia', 'infortunio', 'l104', 'permesso_universita', 'aspettativa'];
  if (!tipiValidi.includes(risultato.tipoGiorno)) return false;

  const radio = document.querySelector(`input[name="tipo-giorno"][value="${risultato.tipoGiorno}"]`);
  radio.checked = true;
  radio.dispatchEvent(new Event('change'));

  if (risultato.tipoGiorno === 'ferie') {
    el.inputFerieLuogo.value = risultato.note || '';
  } else if (risultato.tipoGiorno === 'malattia') {
    el.inputMalattiaNote.value = risultato.note || '';
  } else if (risultato.tipoGiorno === 'infortunio') {
    el.inputInfortunioNote.value = risultato.note || '';
  } else if (risultato.tipoGiorno === 'l104') {
    el.inputL104Note.value = risultato.note || '';
  } else if (risultato.tipoGiorno === 'permesso_universita') {
    el.inputPermessoUniversitaNote.value = risultato.note || '';
  } else if (risultato.tipoGiorno === 'aspettativa') {
    el.inputAspettativaNote.value = risultato.note || '';
  } else {
    el.listaTappe.innerHTML = '';
    stato.tappeCounter = 0;
    for (const tappa of (risultato.tappe || [])) {
      aggiungiTappaVuota();
      applicaTappaAI(el.listaTappe.lastElementChild, tappa);
    }
    if (el.listaTappe.children.length === 0) aggiungiTappaVuota();
    aggiornaAvvisoMultiCliente();
    aggiornaOrariTappe();
  }
  return true;
}

function costruisciClientiPerAI() {
  return stato.anagraficaCorrente.clienti.map(c => ({
    nome: c.nome,
    cantieri: [...new Set(c.sottoclienti.flatMap(sc => sc.cantieri))]
  }));
}

async function elaboraRaccontoGiornata(testo) {
  el.statoDettaturaGiornata.classList.remove('hidden');
  el.statoDettaturaGiornata.textContent = 'Sto elaborando quello che hai detto...';

  try {
    const risposta = await fetch(AI_WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testo, clienti: costruisciClientiPerAI(), modalita: 'giornata', noteLunghe: true })
    });
    if (!risposta.ok) throw new Error('il servizio non ha risposto correttamente');
    const risultato = await risposta.json();
    if (risultato.errore) throw new Error(risultato.errore);

    if (formGiornoHaContenuto()) {
      const procedi = await chiediConferma('Questo sostituirà i dati già inseriti nel modulo. Continuare?');
      if (!procedi) {
        el.statoDettaturaGiornata.classList.add('hidden');
        return;
      }
    }

    const applicato = applicaRisultatoAI(risultato);
    if (!applicato) throw new Error('risposta non riconosciuta');

    el.statoDettaturaGiornata.textContent = '✅ Fatto! Controlla i dati prima di salvare.';
    setTimeout(() => el.statoDettaturaGiornata.classList.add('hidden'), 5000);
  } catch (err) {
    el.statoDettaturaGiornata.textContent = `⚠ Non sono riuscito a elaborare il racconto (${err.message}). Riprova o compila a mano.`;
  }
}

async function elaboraRaccontoTappa(testo, div, statoTesto) {
  statoTesto.classList.remove('hidden');
  statoTesto.textContent = 'Sto elaborando quello che hai detto...';

  try {
    const risposta = await fetch(AI_WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testo, clienti: costruisciClientiPerAI(), modalita: 'tappa', noteLunghe: true })
    });
    if (!risposta.ok) throw new Error('il servizio non ha risposto correttamente');
    const risultato = await risposta.json();
    if (risultato.errore) throw new Error(risultato.errore);
    const tappa = (risultato.tappe || [])[0];
    if (!tappa) throw new Error('nessuna tappa riconosciuta');

    applicaTappaAI(div, tappa);
    aggiornaAvvisoMultiCliente();
    aggiornaOrariTappe();

    statoTesto.textContent = '✅ Fatto! Controlla i dati.';
    setTimeout(() => statoTesto.classList.add('hidden'), 4000);
  } catch (err) {
    statoTesto.textContent = `⚠ Non sono riuscito a elaborare (${err.message}). Riprova o compila a mano.`;
  }
}

function avviaCatturaVocaleContinua(btnMic, statoTesto, onTrascrizioneCompleta) {
  const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognitionCtor) {
    btnMic.classList.add('hidden');
    return;
  }

  const testoBase = btnMic.textContent;
  let riconoscimentoAttivo = null;
  let inAscolto = false;
  let trascrizioneAccumulata = '';
  let erroreBloccante = false;

  // La modalità "continua" nativa di alcuni telefoni Android è inaffidabile:
  // può ripetere all'infinito le stesse parole. Invece la gestiamo noi:
  // tanti segmenti brevi (una frase alla volta), riavviati in automatico
  // uno dopo l'altro finché l'utente non tocca "Ferma registrazione".
  function avviaSegmento() {
    const r = new SpeechRecognitionCtor();
    r.lang = 'it-IT';
    r.continuous = false;
    r.interimResults = true;
    r.maxAlternatives = 1;

    r.addEventListener('result', (e) => {
      let finale = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) {
          finale += e.results[i][0].transcript + ' ';
        } else {
          interim += e.results[i][0].transcript;
        }
      }
      if (finale) trascrizioneAccumulata += finale;
      statoTesto.textContent = (trascrizioneAccumulata + interim).trim() || 'In ascolto...';
    });

    r.addEventListener('error', (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        erroreBloccante = true;
      }
    });

    r.addEventListener('end', () => {
      if (inAscolto && !erroreBloccante) {
        avviaSegmento();
      } else {
        terminaAscolto();
      }
    });

    riconoscimentoAttivo = r;
    r.start();
  }

  async function terminaAscolto() {
    inAscolto = false;
    btnMic.classList.remove('mic-attivo');
    btnMic.textContent = testoBase;
    riconoscimentoAttivo = null;

    const testo = trascrizioneAccumulata.trim();
    if (!testo) {
      statoTesto.classList.add('hidden');
      return;
    }
    await onTrascrizioneCompleta(testo);
  }

  btnMic.addEventListener('click', () => {
    if (inAscolto) {
      inAscolto = false;
      if (riconoscimentoAttivo) {
        try { riconoscimentoAttivo.stop(); } catch (err) { /* ignora */ }
      }
      return;
    }

    inAscolto = true;
    erroreBloccante = false;
    trascrizioneAccumulata = '';
    btnMic.classList.add('mic-attivo');
    btnMic.textContent = '⏹ Ferma registrazione';
    statoTesto.classList.remove('hidden');
    statoTesto.textContent = 'In ascolto... poi tocca "Ferma registrazione".';

    avviaSegmento();
  });
}

function abilitaDettaturaGiornata(btnMic, statoTesto) {
  avviaCatturaVocaleContinua(btnMic, statoTesto, (testo) => elaboraRaccontoGiornata(testo));
}

function abilitaDettaturaTappa(btnMic, statoTesto, div) {
  avviaCatturaVocaleContinua(btnMic, statoTesto, (testo) => elaboraRaccontoTappa(testo, div, statoTesto));
}

/* =========================================================
   RIMBORSO — lettura scontrino con AI (foto → dati)
   ========================================================= */

async function richiediLetturaScontrino(blob) {
  const dataUrl = await blobToBase64(blob);
  const immagineBase64 = dataUrl.split(',')[1];

  const risposta = await fetch(AI_WORKER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modalita: 'scontrino', immagine: immagineBase64 })
  });
  if (!risposta.ok) {
    // Include codice HTTP e corpo della risposta (se presente) nell'errore
    // mostrato: prima si vedeva solo un messaggio fisso uguale per qualsiasi
    // causa (rete, limite del servizio AI, errore del Worker...), impossibile
    // da distinguere senza guardare i log del Worker su Cloudflare.
    const corpo = await risposta.text().catch(() => '');
    let dettaglio = '';
    try {
      const json = JSON.parse(corpo);
      dettaglio = json.errore || json.message || corpo;
    } catch {
      dettaglio = corpo;
    }
    const suffisso = dettaglio ? `: ${dettaglio.slice(0, 200)}` : '';
    throw new Error(`HTTP ${risposta.status}${suffisso}`);
  }
  const risultato = await risposta.json();
  if (risultato.errore) throw new Error(risultato.errore);
  return risultato;
}

function normalizzaEsercente(nome) {
  return (nome || '')
    .toUpperCase()
    .normalize('NFD').replace(/\p{Mn}/gu, '')
    .replace(/\b(SRL|SRLS|SPA|SNC|SAS|S\.R\.L\.?|S\.P\.A\.?|S\.N\.C\.?|S\.A\.S\.?|DI|&|C\.?)\b/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Gli scontrini dello stesso esercente arrivano scritti in mille modi diversi
// (maiuscole/minuscole, ragione sociale completa, sigle societarie...): prima di
// accettare il nome letto dall'IA, cerca tra gli esercenti già usati da questo
// dipendente uno che corrisponda (per non riempire l'elenco di varianti dello
// stesso posto) e, se lo trova, riusa quello già registrato.
function trovaEsercenteEsistente(nomeGrezzo, esercentiEsistenti) {
  const normalizzato = normalizzaEsercente(nomeGrezzo);
  if (normalizzato.length < 3) return null;

  let migliore = null;
  let migliorLunghezza = Infinity;
  for (const esistente of esercentiEsistenti) {
    const normEsistente = normalizzaEsercente(esistente);
    if (normEsistente.length < 3) continue;
    if (normEsistente === normalizzato) return esistente;

    const corto = normEsistente.length <= normalizzato.length ? normEsistente : normalizzato;
    const lungo = normEsistente.length > normalizzato.length ? normEsistente : normalizzato;
    if (corto.length >= 4 && lungo.includes(corto) && normEsistente.length < migliorLunghezza) {
      migliore = esistente;
      migliorLunghezza = normEsistente.length;
    }
  }
  return migliore;
}

function applicaDatiScontrinoAlForm(risultato) {
  if (risultato.data) el.inputSpesaData.value = risultato.data;
  if (risultato.esercente) {
    const esistente = trovaEsercenteEsistente(risultato.esercente, stato.esercentiConosciuti || []);
    el.inputSpesaEsercente.value = esistente || risultato.esercente;
  }
  if (risultato.luogo) el.inputSpesaLuogo.value = risultato.luogo;
  if (risultato.descrizione) el.inputSpesaDescrizione.value = risultato.descrizione;
  if (risultato.importo) el.inputSpesaImporto.value = risultato.importo;
  // Il giustificativo si autocompila SOLO se l'IA lo riconosce chiaramente dal
  // documento (es. scritto "FATTURA" con tanto di dati del cliente, oppure il
  // classico scontrino fiscale da cassa): in caso di dubbio resta da scegliere a
  // mano, perché fotografare uno scontrino non esclude che poi arrivi una fattura.
  if (risultato.giustificativo === 'fattura' || risultato.giustificativo === 'scontrino') {
    const radio = document.querySelector(`input[name="giustificativo"][value="${risultato.giustificativo}"]`);
    if (radio) radio.checked = true;
  }

  const dettagliGasolio = [];
  if (risultato.targa) dettagliGasolio.push(`Targa ${risultato.targa}`);
  if (risultato.chilometri) dettagliGasolio.push(`${risultato.chilometri} km`);
  if (dettagliGasolio.length > 0) el.inputSpesaNote.value = dettagliGasolio.join(' · ');
}

function impostaCategoriaSpesa(categoria) {
  const valore = categoria === 'gasolio' ? 'gasolio' : categoria === 'personale' ? 'personale' : 'generico';
  const radio = document.querySelector(`input[name="categoria-spesa"][value="${valore}"]`);
  if (radio) radio.checked = true;
}

function aggiornaAnteprimaFotoSpesa() {
  if (stato.fotoSpesaCorrente) {
    el.anteprimaFotoSpesa.src = URL.createObjectURL(stato.fotoSpesaCorrente);
    el.anteprimaFotoSpesa.classList.remove('hidden');
  } else {
    el.anteprimaFotoSpesa.classList.add('hidden');
  }
}

function impostaFotoSpesa(blob) {
  stato.fotoSpesaCorrente = blob;
  aggiornaAnteprimaFotoSpesa();
}

async function elaboraScontrinoAI(canvas) {
  el.statoScattaRimborso.classList.remove('hidden');
  el.statoScattaRimborso.textContent = 'Sto leggendo lo scontrino...';

  // Foto pronta PRIMA di chiamare l'IA (operazioni locali, nessuna rete):
  // cosi' la foto scattata resta comunque disponibile anche se la lettura
  // IA fallisce. Dal 10/12/2026 il ritaglio lo fa il telefono: trova lo
  // scontrino sullo sfondo e lo raddrizza; all'IA va gia' ritagliato.
  const canvasCompresso = comprimiImmagineACanvas(canvas);
  const canvasRitagliato = ritagliaScontrinoAutomatico(canvasCompresso);
  const canvasFoto = canvasRitagliato || canvasCompresso;
  const blob = await canvasABlob(canvasFoto);

  // Primo tentativo a piena qualita'; se fallisce si riprova UNA volta con una
  // copia piu' leggera (vedi MAX_LATO_LUNGO_AI). Il riquadro eventualmente
  // restituito (solo dalla riserva OCR) e' nelle coordinate della copia usata.
  let risultato;
  let canvasUsatoPerLettura = canvasFoto;
  try {
    risultato = await richiediLetturaScontrino(blob);
  } catch (primoErrore) {
    try {
      canvasUsatoPerLettura = comprimiImmagineACanvas(canvasFoto, MAX_LATO_LUNGO_AI);
      const blobPerAI = await canvasABlob(canvasUsatoPerLettura, JPEG_QUALITY_AI);
      risultato = await richiediLetturaScontrino(blobPerAI);
    } catch (secondoErrore) {
      impostaFotoSpesa(blob);
      if (canvasRitagliato) {
        el.statoScattaRimborso.textContent = `⚠ Ho ritagliato lo scontrino ma non sono riuscito a leggerlo (${secondoErrore.message}). Completa i dati a mano prima di salvare.`;
      } else {
        // Ne' ritaglio ne' lettura: foto intera e ritaglio a mano come prima.
        stato.fotoGrezza = canvas;
        el.statoScattaRimborso.textContent = `⚠ Non sono riuscito a leggere lo scontrino (${secondoErrore.message}). Ho comunque salvato la foto: ritagliala e completa i dati a mano prima di salvare.`;
        apriRifinisci();
      }
      return;
    }
  }

  applicaDatiScontrinoAlForm(risultato);
  impostaCategoriaSpesa(risultato.categoria);

  if (canvasRitagliato) {
    impostaFotoSpesa(blob);
    el.statoScattaRimborso.textContent = '✅ Fatto! Ho ritagliato lo scontrino e compilato i dati. Controllali (puoi modificarli tutti), poi scegli fattura/scontrino e la modalità di pagamento e salva.';
    setTimeout(() => el.statoScattaRimborso.classList.add('hidden'), 7000);
  } else if (risultato.riquadro) {
    // Riserva: riquadro dai blocchi di testo dell'OCR.
    const scalaX = canvasCompresso.width / canvasUsatoPerLettura.width;
    const scalaY = canvasCompresso.height / canvasUsatoPerLettura.height;
    const riquadroScalato = {
      x0: risultato.riquadro.x0 * scalaX,
      y0: risultato.riquadro.y0 * scalaY,
      x1: risultato.riquadro.x1 * scalaX,
      y1: risultato.riquadro.y1 * scalaY
    };
    const canvasDaRiquadro = ritagliaCanvas(canvasCompresso, riquadroScalato);
    impostaFotoSpesa(await canvasABlob(canvasDaRiquadro));
    el.statoScattaRimborso.textContent = '✅ Fatto! Ho anche isolato lo scontrino dallo sfondo. Controlla i dati e la categoria, poi scegli fattura/scontrino e la modalità di pagamento prima di salvare.';
    setTimeout(() => el.statoScattaRimborso.classList.add('hidden'), 7000);
  } else {
    // Dati letti, ma lo scontrino non si distingue dallo sfondo (es. carta
    // bianca su tavolo bianco): ritaglio a mano come rete di sicurezza.
    impostaFotoSpesa(blob);
    stato.fotoGrezza = canvas;
    el.statoScattaRimborso.textContent = '⚠ Ho letto i dati, ma non sono riuscito a isolare lo scontrino dallo sfondo: ritaglialo tu prima di salvare.';
    apriRifinisci();
  }
}


/* =========================================================
   ATTIVITÀ — form nuova giornata
   ========================================================= */

function popolaSelectClienti(selectEl, includiPermesso = false) {
  selectEl.innerHTML = '<option value="" disabled selected>— Seleziona —</option>';
  for (const cliente of stato.anagraficaCorrente.clienti) {
    const opt = document.createElement('option');
    opt.value = cliente.nome;
    opt.textContent = cliente.nome;
    selectEl.appendChild(opt);
  }
  if (includiPermesso) {
    const optPermesso = document.createElement('option');
    optPermesso.value = CLIENTE_PERMESSO;
    optPermesso.textContent = '🕐 Permesso';
    selectEl.appendChild(optPermesso);
  }
}

function estraiNoteSemplice(nota, prefisso) {
  if (!nota) return '';
  const conTrattino = `${prefisso} - `;
  return nota.startsWith(conTrattino) ? nota.slice(conTrattino.length) : '';
}

async function apriGiornoForm(giornoEsistente = null) {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    alert('Seleziona prima un dipendente nell\'hub.');
    return;
  }

  stato.giornoInModifica = giornoEsistente;
  el.titoloGiornoForm.textContent = giornoEsistente ? 'Modifica giornata' : 'Nuova giornata';
  el.btnSalvaGiorno.textContent = giornoEsistente ? 'Salva modifiche' : 'Salva giornata';

  el.formGiorno.reset();
  el.inputGiornoData.value = giornoEsistente ? giornoEsistente.data : dataISOCorrente();
  el.bloccoFerie.classList.add('hidden');
  el.bloccoMalattia.classList.add('hidden');
  el.bloccoInfortunio.classList.add('hidden');
  el.bloccoL104.classList.add('hidden');
  el.bloccoCorso.classList.add('hidden');
  el.bloccoPermessoUniversita.classList.add('hidden');
  el.bloccoAspettativa.classList.add('hidden');
  el.bloccoSmart.classList.add('hidden');
  el.bloccoNormale.classList.remove('hidden');
  el.avvisoMultiCliente.classList.add('hidden');
  el.listaTappe.innerHTML = '';

  stato.anagraficaCorrente = await getAnagraficaAttivita(dipendente);

  popolaSelectClienti(el.selectSmartCliente);
  stato.tappeCounter = 0;

  if (!giornoEsistente) {
    aggiungiTappaVuota();
  } else {
    const radio = document.querySelector(`input[name="tipo-giorno"][value="${giornoEsistente.tipoGiorno}"]`);
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));

    const primaRiga = giornoEsistente.righe[0];
    if (giornoEsistente.tipoGiorno === 'ferie') {
      el.inputFerieLuogo.value = estraiNoteSemplice(primaRiga.note, 'FERIE');
    } else if (giornoEsistente.tipoGiorno === 'malattia') {
      el.inputMalattiaNote.value = estraiNoteSemplice(primaRiga.note, 'MALATTIA');
    } else if (giornoEsistente.tipoGiorno === 'infortunio') {
      el.inputInfortunioNote.value = estraiNoteSemplice(primaRiga.note, 'INFORTUNIO');
    } else if (giornoEsistente.tipoGiorno === 'l104') {
      el.inputL104Note.value = estraiNoteSemplice(primaRiga.note, 'L104');
    } else if (giornoEsistente.tipoGiorno === 'corso') {
      el.inputCorsoNote.value = estraiNoteSemplice(primaRiga.note, 'CORSO');
    } else if (giornoEsistente.tipoGiorno === 'permesso_universita') {
      el.inputPermessoUniversitaNote.value = estraiNoteSemplice(primaRiga.note, 'PERMESSO_UNIVERSITA');
    } else if (giornoEsistente.tipoGiorno === 'aspettativa') {
      el.inputAspettativaNote.value = estraiNoteSemplice(primaRiga.note, 'ASPETTATIVA');
    } else if (giornoEsistente.tipoGiorno === 'smart') {
      el.selectSmartCliente.value = primaRiga.cliente;
      el.inputSmartNote.value = primaRiga.note || '';
    } else {
      for (const riga of giornoEsistente.righe) {
        aggiungiTappaVuota();
        popolaTappaDaRiga(el.listaTappe.lastElementChild, riga);
      }
      aggiornaAvvisoMultiCliente();
      aggiornaOrariTappe();
    }
  }

  el.viewAttivita.classList.add('hidden');
  el.viewGiornoForm.classList.remove('hidden');
}

function chiudiGiornoForm() {
  stato.giornoInModifica = null;
  el.viewGiornoForm.classList.add('hidden');
  el.viewAttivita.classList.remove('hidden');
}

function rinumeraTappe() {
  [...el.listaTappe.children].forEach((div, i) => {
    div.querySelector('.tappa-titolo-riga span').textContent = `Tappa ${i + 1}`;
  });
}

function aggiornaAvvisoMultiCliente() {
  const clientiScelti = new Set(
    [...el.listaTappe.querySelectorAll('.tappa-cliente')]
      .map(s => s.value)
      .filter(Boolean)
  );
  el.avvisoMultiCliente.classList.toggle('hidden', clientiScelti.size <= 1);
}

function aggiornaOrariTappe() {
  const modalita = (stato.anagraficaCorrente && stato.anagraficaCorrente.modalitaPercentuale) || 'cliente';
  const divs = [...el.listaTappe.children];
  divs.forEach((div, i) => {
    const selectCliente = div.querySelector('.tappa-cliente');
    const clienteAttuale = selectCliente.value;
    const cantiereAttuale = div.querySelector('.tappa-cantiere').value;
    const ePermesso = clienteAttuale === CLIENTE_PERMESSO;
    const divPrecedente = i > 0 ? divs[i - 1] : null;
    const clientePrecedente = divPrecedente ? divPrecedente.querySelector('.tappa-cliente').value : null;
    const cantierePrecedente = divPrecedente ? divPrecedente.querySelector('.tappa-cantiere').value : null;
    const precedenteEPermesso = clientePrecedente === CLIENTE_PERMESSO;

    const labelCodice = div.querySelector('.tappa-codice-label');
    const labelCantiere = div.querySelector('.tappa-cantiere-label');
    labelCodice.classList.toggle('hidden', ePermesso);
    labelCantiere.classList.toggle('hidden', ePermesso);
    if (ePermesso) {
      div.querySelector('.tappa-codice').value = '';
      div.querySelector('.tappa-cantiere').value = '';
    }

    const labelOrario = div.querySelector('.tappa-orario-label');
    const inputOrario = div.querySelector('.tappa-orario-switch');
    const bloccoPermessoOrari = div.querySelector('.tappa-permesso-orari');
    const labelPermessoInizio = div.querySelector('.tappa-permesso-inizio-label');
    const inputPermessoInizio = div.querySelector('.tappa-permesso-inizio');
    const labelPermessoFine = div.querySelector('.tappa-permesso-fine-label');
    const inputPermessoFine = div.querySelector('.tappa-permesso-fine');

    if (ePermesso) {
      bloccoPermessoOrari.classList.remove('hidden');
      labelOrario.classList.add('hidden');
      inputOrario.value = '';
      labelPermessoInizio.classList.remove('hidden');
      labelPermessoFine.classList.remove('hidden');
    } else {
      bloccoPermessoOrari.classList.add('hidden');
      inputPermessoInizio.value = '';
      inputPermessoFine.value = '';

      // Il campo orario resta SEMPRE visibile dalla seconda tappa in poi
      // (prima appariva/spariva a seconda di cliente e cantiere e a volte non
      // compariva): cambia solo se e' obbligatorio o facoltativo. La prima
      // tappa e quella dopo un permesso non lo mostrano perche' il loro
      // inizio e' gia' determinato (orario standard / fine permesso).
      const mostraOrario = i > 0 && !precedenteEPermesso;
      labelOrario.classList.toggle('hidden', !mostraOrario);
      if (!mostraOrario) {
        inputOrario.value = '';
        inputOrario.classList.remove('campo-errore');
      } else {
        const chiaveAttuale = chiaveBlocco({ cliente: clienteAttuale, cantiere: cantiereAttuale }, modalita);
        const chiavePrecedente = chiaveBlocco({ cliente: clientePrecedente, cantiere: cantierePrecedente }, modalita);
        const obbligatorio = !!(clienteAttuale && clientePrecedente && chiaveAttuale !== chiavePrecedente);
        const motivo = modalita === 'cantiere' ? 'cambia cliente o cantiere' : 'cambia cliente';
        labelOrario.querySelector('.tappa-orario-testo').textContent = obbligatorio
          ? `Orario di inizio tappa (obbligatorio: ${motivo})`
          : 'Orario di inizio tappa (facoltativo)';
        labelOrario.dataset.obbligatorio = obbligatorio ? '1' : '';
        if (!obbligatorio) inputOrario.classList.remove('campo-errore');
      }
    }
  });
}

function popolaSelectCantieri(nomeCliente, selectCantiere) {
  selectCantiere.innerHTML = '<option value="" disabled selected>— Seleziona —</option>';
  const cliente = stato.anagraficaCorrente.clienti.find(c => c.nome === nomeCliente);
  if (!cliente) return;
  for (const sc of cliente.sottoclienti) {
    for (const cantiere of sc.cantieri) {
      const opt = document.createElement('option');
      opt.value = cantiere;
      opt.textContent = cantiere;
      opt.dataset.codice = sc.codice;
      selectCantiere.appendChild(opt);
    }
  }
}

function aggiungiTappaVuota() {
  const index = stato.tappeCounter++;
  const div = document.createElement('div');
  div.className = 'tappa-blocco';
  div.dataset.tappaIndex = index;

  const titolo = document.createElement('div');
  titolo.className = 'tappa-titolo-riga';
  const spanTitolo = document.createElement('span');
  spanTitolo.textContent = `Tappa ${el.listaTappe.children.length + 1}`;
  titolo.appendChild(spanTitolo);

  const btnRimuovi = document.createElement('button');
  btnRimuovi.type = 'button';
  btnRimuovi.className = 'btn-rimuovi-mini';
  btnRimuovi.textContent = '✕ Rimuovi';
  btnRimuovi.addEventListener('click', () => {
    div.remove();
    rinumeraTappe();
    aggiornaAvvisoMultiCliente();
    aggiornaOrariTappe();
  });
  titolo.appendChild(btnRimuovi);
  div.appendChild(titolo);

  const btnMicTappa = document.createElement('button');
  btnMicTappa.type = 'button';
  btnMicTappa.className = 'btn-dettatura-giornata btn-dettatura-tappa';
  btnMicTappa.textContent = '🎤 Racconta questa tappa a voce';
  div.appendChild(btnMicTappa);
  const statoDettaturaTappa = document.createElement('p');
  statoDettaturaTappa.className = 'stato-dettatura hidden';
  div.appendChild(statoDettaturaTappa);
  abilitaDettaturaTappa(btnMicTappa, statoDettaturaTappa, div);

  const labelCliente = document.createElement('label');
  labelCliente.className = 'campo-label';
  labelCliente.append('Cliente');
  const selectCliente = document.createElement('select');
  selectCliente.className = 'tappa-cliente';
  labelCliente.appendChild(selectCliente);
  div.appendChild(labelCliente);

  const labelOrarioSwitch = document.createElement('label');
  labelOrarioSwitch.className = 'campo-label tappa-orario-label hidden';
  const testoOrarioSwitch = document.createElement('span');
  testoOrarioSwitch.className = 'tappa-orario-testo';
  testoOrarioSwitch.textContent = 'Orario di inizio tappa (facoltativo)';
  labelOrarioSwitch.appendChild(testoOrarioSwitch);
  const inputOrarioSwitch = document.createElement('input');
  inputOrarioSwitch.type = 'time';
  inputOrarioSwitch.className = 'tappa-orario-switch';
  inputOrarioSwitch.addEventListener('input', () => inputOrarioSwitch.classList.remove('campo-errore'));
  labelOrarioSwitch.appendChild(inputOrarioSwitch);
  // Il riquadro viene aggiunto piu' sotto, dopo cantiere e codice: l'obbligo
  // dipende anche dal cantiere scelto, quindi va compilato per ultimo.

  const bloccoPermessoOrari = document.createElement('div');
  bloccoPermessoOrari.className = 'campo-riga-doppia tappa-permesso-orari hidden';
  const labelPermessoInizio = document.createElement('label');
  labelPermessoInizio.className = 'campo-label tappa-permesso-inizio-label';
  labelPermessoInizio.append('Orario inizio permesso');
  const inputPermessoInizio = document.createElement('input');
  inputPermessoInizio.type = 'time';
  inputPermessoInizio.step = '3600';
  inputPermessoInizio.className = 'tappa-permesso-inizio';
  labelPermessoInizio.appendChild(inputPermessoInizio);
  const labelPermessoFine = document.createElement('label');
  labelPermessoFine.className = 'campo-label tappa-permesso-fine-label';
  labelPermessoFine.append('Orario fine permesso');
  const inputPermessoFine = document.createElement('input');
  inputPermessoFine.type = 'time';
  inputPermessoFine.step = '3600';
  inputPermessoFine.className = 'tappa-permesso-fine';
  labelPermessoFine.appendChild(inputPermessoFine);
  bloccoPermessoOrari.appendChild(labelPermessoInizio);
  bloccoPermessoOrari.appendChild(labelPermessoFine);
  div.appendChild(bloccoPermessoOrari);
  abilitaArrotondamentoOraIntera(inputPermessoInizio);
  abilitaArrotondamentoOraIntera(inputPermessoFine);

  const labelCantiere = document.createElement('label');
  labelCantiere.className = 'campo-label tappa-cantiere-label';
  labelCantiere.append('Cantiere');
  const selectCantiere = document.createElement('select');
  selectCantiere.className = 'tappa-cantiere';
  labelCantiere.appendChild(selectCantiere);
  div.appendChild(labelCantiere);

  const labelCodice = document.createElement('label');
  labelCodice.className = 'campo-label tappa-codice-label';
  labelCodice.append('Codice');
  const inputCodice = document.createElement('input');
  inputCodice.type = 'text';
  inputCodice.className = 'tappa-codice';
  inputCodice.readOnly = true;
  labelCodice.appendChild(inputCodice);
  div.appendChild(labelCodice);

  div.appendChild(labelOrarioSwitch);

  const labelNote = document.createElement('label');
  labelNote.className = 'campo-label';
  labelNote.append('Note');
  const wrapperNote = document.createElement('div');
  wrapperNote.className = 'campo-con-microfono';
  const inputNote = document.createElement('textarea');
  inputNote.rows = 3;
  inputNote.maxLength = LUNGHEZZA_MAX_NOTE_TAPPA;
  inputNote.className = 'tappa-note';
  const btnMicNote = document.createElement('button');
  btnMicNote.type = 'button';
  btnMicNote.className = 'btn-microfono';
  btnMicNote.setAttribute('aria-label', 'Detta nota');
  btnMicNote.textContent = '🎤';
  wrapperNote.appendChild(inputNote);
  wrapperNote.appendChild(btnMicNote);
  labelNote.appendChild(wrapperNote);
  div.appendChild(labelNote);
  abilitaDettatura(inputNote, btnMicNote);

  popolaSelectClienti(selectCliente, true);

  selectCliente.addEventListener('change', () => {
    inputCodice.value = '';
    if (selectCliente.value !== CLIENTE_PERMESSO) {
      popolaSelectCantieri(selectCliente.value, selectCantiere);
      // Se il cliente ha un solo cantiere/codice possibile, lo si sceglie da
      // solo: non ha senso far scegliere all'utente un'opzione obbligata.
      const opzioniReali = [...selectCantiere.options].filter(o => o.value);
      if (opzioniReali.length === 1) {
        selectCantiere.value = opzioniReali[0].value;
        inputCodice.value = opzioniReali[0].dataset.codice || '';
      }
    } else {
      selectCantiere.innerHTML = '';
    }
    aggiornaAvvisoMultiCliente();
    aggiornaOrariTappe();
  });
  selectCantiere.addEventListener('change', () => {
    const opt = selectCantiere.selectedOptions[0];
    inputCodice.value = opt ? (opt.dataset.codice || '') : '';
    // Il cambio cantiere puo' rendere obbligatorio l'orario di inizio: va
    // rivalutato qui, non solo al cambio cliente.
    aggiornaOrariTappe();
  });

  el.listaTappe.appendChild(div);
}

function popolaTappaDaRiga(div, riga) {
  const selectCliente = div.querySelector('.tappa-cliente');
  const selectCantiere = div.querySelector('.tappa-cantiere');
  const inputCodice = div.querySelector('.tappa-codice');
  const inputNote = div.querySelector('.tappa-note');
  const inputOrarioSwitch = div.querySelector('.tappa-orario-switch');
  const inputPermessoInizio = div.querySelector('.tappa-permesso-inizio');
  const inputPermessoFine = div.querySelector('.tappa-permesso-fine');

  selectCliente.value = riga.cliente;
  if (riga.cliente !== CLIENTE_PERMESSO) {
    popolaSelectCantieri(riga.cliente, selectCantiere);
    if (riga.cantiere && ![...selectCantiere.options].some(o => o.value === riga.cantiere)) {
      const opt = document.createElement('option');
      opt.value = riga.cantiere;
      opt.textContent = `${riga.cantiere} (non più in anagrafica)`;
      opt.dataset.codice = riga.codice || '';
      selectCantiere.appendChild(opt);
    }
    selectCantiere.value = riga.cantiere || '';
    inputCodice.value = riga.codice || '';
  }
  inputNote.value = riga.note || '';
  inputOrarioSwitch.value = riga.orarioSwitch || '';
  inputPermessoInizio.value = riga.orarioInizioPermesso || '';
  inputPermessoFine.value = riga.orarioFinePermesso || '';
}

// Chiave di raggruppamento delle tappe in blocchi per il calcolo delle
// percentuali: un permesso e' sempre un blocco a se'; per il resto, in
// modalita "cliente" (default, comportamento di sempre) si raggruppa solo
// per cliente, in modalita "cantiere" anche per cantiere — cosi' chi lavora
// piu' cantieri dello stesso cliente nella stessa giornata ottiene una
// percentuale per ciascun cantiere invece che una sola per il cliente.
function chiaveBlocco(riga, modalitaPercentuale) {
  if (riga.cliente === CLIENTE_PERMESSO) return CLIENTE_PERMESSO;
  return modalitaPercentuale === 'cantiere' ? `${riga.cliente}|||${riga.cantiere}` : riga.cliente;
}

function raggruppaInBlocchi(righe, modalitaPercentuale) {
  const blocchi = [];
  for (const r of righe) {
    const chiave = chiaveBlocco(r, modalitaPercentuale);
    const ultimo = blocchi[blocchi.length - 1];
    if (ultimo && ultimo.chiave === chiave) {
      ultimo.righe.push(r);
    } else {
      blocchi.push({ cliente: r.cliente, chiave, righe: [r] });
    }
  }
  return blocchi;
}

function orarioAMinuti(hhmm) {
  if (!hhmm) return null;
  const parti = hhmm.split(':');
  if (parti.length !== 2) return null;
  const h = Number(parti[0]);
  const m = Number(parti[1]);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function orarioPermessoAMinuti(hhmm) {
  const minuti = orarioAMinuti(hhmm);
  if (minuti === null) return null;
  return Math.round(minuti / 60) * 60;
}

function abilitaArrotondamentoOraIntera(input) {
  input.addEventListener('change', () => {
    const minuti = orarioPermessoAMinuti(input.value);
    if (minuti === null) return;
    const ore = String(Math.floor(minuti / 60)).padStart(2, '0');
    input.value = `${ore}:00`;
  });
}

function calcolaPercentualiBlocchi(blocchi, orarioInizio, orarioFine) {
  const inizioGiorno = orarioAMinuti(orarioInizio);
  const fineGiorno = orarioAMinuti(orarioFine);
  if (inizioGiorno === null || fineGiorno === null || fineGiorno <= inizioGiorno) return false;

  const inizi = [];
  const fini = [];

  for (let i = 0; i < blocchi.length; i++) {
    const blocco = blocchi[i];
    if (blocco.cliente === CLIENTE_PERMESSO) {
      const inizio = orarioPermessoAMinuti(blocco.righe[0].orarioInizioPermesso);
      const fine = orarioPermessoAMinuti(blocco.righe[blocco.righe.length - 1].orarioFinePermesso);
      inizi.push(inizio);
      fini.push(fine);
    } else {
      let inizio;
      if (i === 0) {
        inizio = inizioGiorno;
      } else if (blocchi[i - 1].cliente === CLIENTE_PERMESSO) {
        inizio = fini[i - 1];
      } else {
        inizio = orarioAMinuti(blocco.righe[0].orarioSwitch);
      }
      inizi.push(inizio);
      fini.push(null);
    }
  }

  for (let i = 0; i < blocchi.length; i++) {
    if (fini[i] === null) {
      fini[i] = (i === blocchi.length - 1) ? fineGiorno : inizi[i + 1];
    }
  }

  let cursore = inizioGiorno;
  for (let i = 0; i < blocchi.length; i++) {
    if (inizi[i] === null || fini[i] === null) return false;
    if (inizi[i] !== cursore) return false;
    if (fini[i] <= inizi[i]) return false;
    cursore = fini[i];
  }
  if (cursore !== fineGiorno) return false;

  const totale = fineGiorno - inizioGiorno;
  const percentuali = blocchi.map((_, i) => Math.round((fini[i] - inizi[i]) / totale * 100));
  const somma = percentuali.reduce((a, b) => a + b, 0);
  percentuali[percentuali.length - 1] += 100 - somma;

  blocchi.forEach((blocco, i) => {
    blocco.righe[blocco.righe.length - 1].percentuale = percentuali[i];
  });
  return true;
}

function unisciPercentualiRipetuti(blocchi) {
  const primaRigaPerChiave = new Map();
  for (const blocco of blocchi) {
    const rigaConPercentuale = blocco.righe[blocco.righe.length - 1];
    if (rigaConPercentuale.percentuale === null) continue;
    const ancora = primaRigaPerChiave.get(blocco.chiave);
    if (ancora) {
      ancora.percentuale += rigaConPercentuale.percentuale;
      rigaConPercentuale.percentuale = null;
    } else {
      primaRigaPerChiave.set(blocco.chiave, rigaConPercentuale);
    }
  }
}

async function salvaFormGiorno(e) {
  e.preventDefault();
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const tipoGiorno = document.querySelector('input[name="tipo-giorno"]:checked').value;
  const data = el.inputGiornoData.value;
  const meseAnno = data.slice(0, 7);

  let righe = [];
  let percentualiRisolte = true;

  if (tipoGiorno === 'ferie') {
    const luogo = el.inputFerieLuogo.value.trim();
    righe = [{ cliente: '', codice: '', cantiere: '', note: luogo ? `FERIE - ${luogo}` : 'FERIE', percentuale: null }];
  } else if (tipoGiorno === 'malattia') {
    const nota = el.inputMalattiaNote.value.trim();
    if (!nota) {
      alert('Inserisci il codice certificato: è obbligatorio per la Malattia.');
      return;
    }
    righe = [{ cliente: '', codice: '', cantiere: '', note: `MALATTIA - ${nota}`, percentuale: null }];
  } else if (tipoGiorno === 'infortunio') {
    const nota = el.inputInfortunioNote.value.trim();
    if (!nota) {
      alert('Inserisci il codice certificato: è obbligatorio per l\'Infortunio.');
      return;
    }
    righe = [{ cliente: '', codice: '', cantiere: '', note: `INFORTUNIO - ${nota}`, percentuale: null }];
  } else if (tipoGiorno === 'l104') {
    const nota = el.inputL104Note.value.trim();
    righe = [{ cliente: '', codice: '', cantiere: '', note: nota ? `L104 - ${nota}` : 'L104', percentuale: null }];
  } else if (tipoGiorno === 'permesso_universita') {
    const nota = el.inputPermessoUniversitaNote.value.trim();
    righe = [{ cliente: '', codice: '', cantiere: '', note: nota ? `PERMESSO_UNIVERSITA - ${nota}` : 'PERMESSO_UNIVERSITA', percentuale: null }];
  } else if (tipoGiorno === 'aspettativa') {
    const nota = el.inputAspettativaNote.value.trim();
    righe = [{ cliente: '', codice: '', cantiere: '', note: nota ? `ASPETTATIVA - ${nota}` : 'ASPETTATIVA', percentuale: null }];
  } else {
    const blocchi = [...el.listaTappe.children];
    if (blocchi.length === 0) {
      alert('Aggiungi almeno una tappa.');
      return;
    }
    righe = blocchi.map(div => ({
      cliente: div.querySelector('.tappa-cliente').value,
      codice: div.querySelector('.tappa-codice').value,
      cantiere: div.querySelector('.tappa-cantiere').value.trim(),
      note: div.querySelector('.tappa-note').value.trim(),
      orarioSwitch: div.querySelector('.tappa-orario-switch').value || '',
      orarioInizioPermesso: div.querySelector('.tappa-permesso-inizio').value || '',
      orarioFinePermesso: div.querySelector('.tappa-permesso-fine').value || '',
      percentuale: null
    }));

    if (righe.some(r => !r.cliente || (r.cliente !== CLIENTE_PERMESSO && !r.cantiere))) {
      alert('Ogni tappa deve avere almeno cliente e cantiere (o essere un permesso).');
      return;
    }

    const modalitaPercentuale = stato.anagraficaCorrente.modalitaPercentuale || 'cliente';

    // Se una tappa cambia cliente/cantiere rispetto alla precedente (secondo
    // la stessa chiave usata per le percentuali) l'orario di inizio e'
    // obbligatorio; se resta lo stesso e' facoltativo.
    pulisciEvidenziazioneForm(el.formGiorno);
    const tappeSenzaOrario = [];
    righe.forEach((r, i) => {
      if (i === 0 || r.cliente === CLIENTE_PERMESSO || righe[i - 1].cliente === CLIENTE_PERMESSO) return;
      const cambia = chiaveBlocco(r, modalitaPercentuale) !== chiaveBlocco(righe[i - 1], modalitaPercentuale);
      if (cambia && !r.orarioSwitch) tappeSenzaOrario.push(i);
    });
    if (tappeSenzaOrario.length > 0) {
      const campi = tappeSenzaOrario.map(i => blocchi[i].querySelector('.tappa-orario-switch'));
      campi.forEach(c => c.classList.add('campo-errore'));
      campi[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
      const numeri = tappeSenzaOrario.map(i => i + 1).join(', ');
      alert(`Indica l'orario di inizio della tappa ${numeri}: è obbligatorio quando cambia ${modalitaPercentuale === 'cantiere' ? 'cliente o cantiere' : 'cliente'}.`);
      return;
    }
    const blocchiCliente = raggruppaInBlocchi(righe, modalitaPercentuale);
    if (blocchiCliente.length === 1) {
      righe[righe.length - 1].percentuale = 100;
      percentualiRisolte = true;
    } else {
      percentualiRisolte = calcolaPercentualiBlocchi(blocchiCliente, stato.anagraficaCorrente.orarioInizio, stato.anagraficaCorrente.orarioFine);
      if (percentualiRisolte) {
        unisciPercentualiRipetuti(blocchiCliente);
      } else {
        alert('Non riesco a calcolare le percentuali: controlla gli orari di inizio tappa: devono essere in ordine crescente e compresi nell\'orario di lavoro standard. Salvo comunque la giornata, ma dovrai completare le percentuali in seguito.');
      }
    }
  }

  const multiClienteNonRisolto = tipoGiorno === 'normale' && !percentualiRisolte;

  const record = {
    dipendente,
    meseAnno,
    data,
    tipoGiorno,
    righe,
    multiClienteNonRisolto
  };
  if (stato.giornoInModifica) {
    record.id = stato.giornoInModifica.id;
    record.syncId = stato.giornoInModifica.syncId || crypto.randomUUID();
  } else {
    record.syncId = crypto.randomUUID();
  }
  record.syncStato = 'in_attesa';

  record.id = await salvaGiornoAttivita(record);

  chiudiGiornoForm();
  await aggiornaAttivita();
  sincronizzaRecord(RISORSA_ATTIVITA_GIORNI, record);
}

document.querySelectorAll('input[name="tipo-giorno"]').forEach(radio => {
  radio.addEventListener('change', () => {
    const tipo = document.querySelector('input[name="tipo-giorno"]:checked').value;
    el.bloccoFerie.classList.toggle('hidden', tipo !== 'ferie');
    el.bloccoMalattia.classList.toggle('hidden', tipo !== 'malattia');
    el.bloccoInfortunio.classList.toggle('hidden', tipo !== 'infortunio');
    el.bloccoL104.classList.toggle('hidden', tipo !== 'l104');
    el.bloccoCorso.classList.toggle('hidden', tipo !== 'corso');
    el.bloccoPermessoUniversita.classList.toggle('hidden', tipo !== 'permesso_universita');
    el.bloccoAspettativa.classList.toggle('hidden', tipo !== 'aspettativa');
    el.bloccoSmart.classList.toggle('hidden', tipo !== 'smart');
    el.bloccoNormale.classList.toggle('hidden', tipo !== 'normale');
  });
});

el.selectDipendente.addEventListener('change', async () => {
  localStorage.setItem('dipendenteAttivo', el.selectDipendente.value);
  stato.meseAttivoAttivita = await determinaMeseAttivoAttivitaIniziale(el.selectDipendente.value);
  aggiornaVisibilitaSpesePersonali();
});

el.cardRimborso.addEventListener('click', apriRimborso);
el.cardAttivita.addEventListener('click', apriAttivita);
el.btnDatiFatturazione.addEventListener('click', apriFatturazione);
el.btnTornaHubFatturazione.addEventListener('click', tornaAllHubDaFatturazione);

el.btnTornaHubAttivita.addEventListener('click', tornaAllHubDaAttivita);
el.btnPrevMonthAttivita.addEventListener('click', () => cambiaMeseAttivita(-1));
el.btnNextMonthAttivita.addEventListener('click', () => cambiaMeseAttivita(1));
el.btnReopenMonthAttivita.addEventListener('click', riapriMeseAttivita);
el.btnCloseMonthAttivita.addEventListener('click', chiudiMeseAttivita);
el.btnAddGiorno.addEventListener('click', () => apriGiornoForm());
el.btnApriAnagrafica.addEventListener('click', apriAnagrafica);
el.btnExportAttivita.addEventListener('click', eseguiConGestioneErrori(async () => {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const giorni = await getGiorniAttivitaDelMese(stato.meseAttivoAttivita, dipendente);
  const mancanti = trovaGiorniLavorativiMancanti(stato.meseAttivoAttivita, giorni);
  if (mancanti.length > 0) {
    const elenco = mancanti.map(d => parseDataISO(d).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })).join(', ');
    const procedi = await chiediConferma(`Mancano dati per questi giorni lavorativi: ${elenco}. Esportare comunque?`);
    if (!procedi) return;
  }
  await generaPdfAttivita(stato.meseAttivoAttivita);
  await generaPdfPresenze(stato.meseAttivoAttivita);
}, 'Esporta PDF Attività'));

el.btnAnagraficaAnnulla.addEventListener('click', chiudiAnagrafica);
el.btnSalvaAnagrafica.addEventListener('click', salvaAnagraficaDaForm);

el.btnGiornoFormAnnulla.addEventListener('click', chiudiGiornoForm);
el.btnAggiungiTappa.addEventListener('click', () => {
  aggiungiTappaVuota();
  aggiornaOrariTappe();
});
el.formGiorno.addEventListener('submit', salvaFormGiorno);
abilitaDettatura(el.inputSmartNote, el.btnMicSmartNote);
abilitaDettaturaGiornata(el.btnMicGiornata, el.statoDettaturaGiornata);

/* =========================================================
   SINCRONIZZAZIONE COL BACKEND CONDIVISO (Fase 2 — silenziosa)

   IndexedDB resta la fonte di verità locale, invariata: l'app scrive lì per
   prima e funziona identica anche offline. In background, ogni spesa viene
   spinta al backend (stesso Worker Cloudflare già usato per l'IA) quando c'è
   rete; se manca la rete o qualcosa fallisce, non succede NULLA di visibile
   per chi usa l'app — resta "in_attesa" e riparte da sola al prossimo giro.

   Fase 4: il PIN si chiede solo nel momento in cui serve davvero un token per
   parlare col database (mai per aprire o usare l'app in locale) — vedi
   `ottieniTokenSync`/`chiediPinEAccedi` più sotto. Se la persona salta la
   richiesta, l'app continua identica: i dati restano "in_attesa" in locale.

   Tutte le operazioni di sync passano da un'unica coda (accodaSync): mai più
   di una alla volta. Senza questo, un pull e un'eliminazione partiti quasi
   nello stesso momento potevano intrecciarsi in ordini imprevedibili e far
   "resuscitare" in locale una spesa appena eliminata — bug reale, trovato
   testando a fondo prima del push, non solo teorico. La stessa coda fa anche
   sì che, se serve chiedere il PIN, compaia una sola richiesta alla volta:
   tutte le altre operazioni in coda aspettano semplicemente il loro turno.
   ========================================================= */

let codaSync = Promise.resolve();
function accodaSync(azione) {
  const prossima = codaSync.then(azione, azione);
  codaSync = prossima.catch(() => {}); // un fallimento non deve bloccare la coda per sempre
  return prossima;
}

// Wrapper sottile su fetch per tutte le chiamate autenticate: se il server
// risponde 401 il token in cache non è più valido (PIN resettato
// dall'amministratore, o versione del token cambiata) — lo elimina subito,
// così il prossimo tentativo di sync richiama ottieniTokenSync(), non trova
// nulla in cache e richiede di nuovo il PIN invece di fallire in silenzio
// per sempre con lo stesso token ormai morto.
async function fetchProtetto(url, opzioni) {
  const risposta = await fetch(url, opzioni);
  if (risposta.status === 401) {
    const dipendente = localStorage.getItem('dipendenteAttivo');
    if (dipendente) localStorage.removeItem(`sync_token__${dipendente}`);
  }
  return risposta;
}

// `interattivo`: solo le push che partono DIRETTAMENTE da un'azione della
// persona (salva/elimina/chiudi mese) possono mostrare la richiesta di PIN.
// Tutto il resto — avvio app, riconnessione, cambio scheda, apertura di una
// schermata (pull), sweep periodici — passa `false` e resta silenzioso come
// sempre: altrimenti il PIN comparirebbe anche solo aprendo l'app, che è
// esattamente quello che l'utente ha chiesto di evitare.
async function ottieniTokenSync(interattivo = true) {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) return null;

  const chiaveToken = `sync_token__${dipendente}`;
  const tokenEsistente = localStorage.getItem(chiaveToken);
  if (tokenEsistente) return tokenEsistente;

  if (!interattivo) return null;

  // Se la persona ha già scelto "Salta" in questa sessione per questo
  // dipendente, non richiedere di nuovo il PIN a ogni singolo salvataggio:
  // si ripresenta alla prossima apertura dell'app, non ogni due minuti.
  if (stato.pinSaltatoQuestaSessione.has(dipendente)) return null;

  const token = await chiediPinEAccedi(dipendente);
  if (!token) {
    stato.pinSaltatoQuestaSessione.add(dipendente);
    return null;
  }

  localStorage.setItem(chiaveToken, token);
  return token;
}

// Mostra la richiesta di PIN (non un login a pagina intera: solo un overlay
// come chiediConferma) e tenta l'accesso finché non riesce o la persona
// sceglie di saltare. Ritorna il token valido, oppure null se saltato.
function chiediPinEAccedi(dipendente) {
  return new Promise((resolve) => {
    el.pinMessaggio.textContent =
      `Per salvare al sicuro sul database condiviso i dati di ${dipendente}, inserisci il PIN che ti è stato consegnato. ` +
      `Puoi continuare a usare l'app anche senza: i tuoi dati restano comunque salvati su questo telefono.`;
    el.inputPin.value = '';
    el.pinErrore.classList.add('hidden');
    el.pinConferma.disabled = false;
    el.pinConferma.textContent = 'Conferma';
    el.pinDialog.classList.remove('hidden');
    el.inputPin.focus();

    async function onConferma() {
      const pin = el.inputPin.value.trim();
      if (!/^\d{4,6}$/.test(pin)) {
        el.pinErrore.textContent = 'Inserisci un PIN di 4-6 cifre.';
        el.pinErrore.classList.remove('hidden');
        return;
      }
      el.pinConferma.disabled = true;
      el.pinConferma.textContent = 'Verifica…';
      el.pinErrore.classList.add('hidden');
      try {
        const risposta = await fetch(`${AI_WORKER_URL}/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nome: dipendente, pin })
        });
        const corpo = await risposta.json().catch(() => ({}));
        if (risposta.ok && corpo.token) {
          pulisci();
          resolve(corpo.token);
          return;
        }
        el.pinErrore.textContent = corpo.errore || 'PIN non corretto.';
        el.pinErrore.classList.remove('hidden');
      } catch (e) {
        el.pinErrore.textContent = 'Connessione assente: riprova più tardi.';
        el.pinErrore.classList.remove('hidden');
      }
      el.pinConferma.disabled = false;
      el.pinConferma.textContent = 'Conferma';
    }
    function onSalta() { pulisci(); resolve(null); }
    function pulisci() {
      el.pinDialog.classList.add('hidden');
      el.pinConferma.removeEventListener('click', onConferma);
      el.pinSalta.removeEventListener('click', onSalta);
    }
    el.pinConferma.addEventListener('click', onConferma);
    el.pinSalta.addEventListener('click', onSalta);
  });
}

async function segnalaErroreSync(tabella, recordId, errore) {
  try {
    const token = await ottieniTokenSync(false); // solo un log interno, mai interattivo
    if (!token) return;
    await fetchProtetto(`${AI_WORKER_URL}/sync-errore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ tabella, recordId, errore: String(errore).slice(0, 500) })
    });
  } catch (e) {
    // Anche questo deve fallire in silenzio: è solo un log per controllo mio.
  }
}

function sincronizzaSpesa(spesa, interattivo = true) {
  return accodaSync(() => sincronizzaSpesaInterno(spesa, interattivo));
}

async function sincronizzaSpesaInterno(spesa, interattivo = true) {
  if (!spesa.syncId) return;
  // Se questa spesa è stata eliminata mentre la sua sincronizzazione era ancora
  // in coda (es. dietro un pull lento), non va rimandata in vita: bug reale,
  // trovato testando — una push "vecchia" può altrimenti far ricomparire sul
  // server (e quindi in locale) una spesa che l'utente ha già cancellato.
  if (elencoEliminazioniPendenti().includes(spesa.syncId)) return;
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return;

    const immagineBase64 = spesa.immagine ? (await blobToBase64(spesa.immagine)).split(',')[1] : null;

    const risposta = await fetchProtetto(`${AI_WORKER_URL}/spese`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        id: spesa.syncId,
        meseAnno: spesa.meseAnno,
        data: spesa.data,
        esercente: spesa.esercente,
        luogo: spesa.luogo,
        descrizione: spesa.descrizione,
        giustificativo: spesa.giustificativo,
        pagamento: spesa.pagamento,
        importo: spesa.importo,
        note: spesa.note,
        categoria: spesa.categoria,
        immagineBase64,
        provenienza: spesa.provenienza,
        creatoIl: spesa.creatoIl
      })
    });

    // L'eliminazione può essere arrivata PROPRIO mentre questa richiesta era in
    // volo (non è bloccata dalla coda, è un'azione istantanea dell'utente): se è
    // successo, il salvataggio appena fatto va disfatto subito, non solo ignorato,
    // altrimenti la spesa resta comunque risuscitata sul server.
    if (elencoEliminazioniPendenti().includes(spesa.syncId)) {
      if (risposta.ok) eliminaSpesaSulServerInterno(spesa.syncId);
      return;
    }

    if (risposta.ok) {
      await aggiornaSpesa({ ...spesa, syncStato: 'sincronizzata' });
    } else {
      const corpo = await risposta.json().catch(() => ({}));
      await aggiornaSpesa({ ...spesa, syncStato: 'errore' });
      await segnalaErroreSync('spese', spesa.syncId, corpo.errore || `HTTP ${risposta.status}`);
    }
  } catch (e) {
    // Offline o rete instabile: resta "in_attesa", ritenterà al prossimo giro.
  }
}

// Elenco locale delle spese eliminate qui ma non ancora confermate cancellate
// sul server: senza questo, un pull che arriva prima che la cancellazione
// remota sia completata rimetterebbe in vita la spesa appena eliminata (bug
// reale, trovato testando: eliminare e scaricare quasi nello stesso momento
// la resuscitava). Il pull controlla sempre questo elenco prima di reinserire
// qualcosa, quindi l'ordine con cui le due operazioni finiscono non conta più.
function elencoEliminazioniPendenti() {
  try {
    return JSON.parse(localStorage.getItem('sync_eliminazioni_pendenti') || '[]');
  } catch (e) {
    return [];
  }
}

// Quale endpoint usare per ciascun syncId in coda di eliminazione: senza questa
// mappa, un tombstone di una ricevuta/giornata verrebbe ritentato sull'endpoint
// delle spese, riceverebbe un 404 (record inesistente lì), e il tombstone
// verrebbe rimosso come se l'eliminazione fosse riuscita — lasciando la riga
// vera orfana sul server, mai più ritentata.
function mappaPercorsiEliminazioniPendenti() {
  try {
    return JSON.parse(localStorage.getItem('sync_eliminazioni_percorso') || '{}');
  } catch (e) {
    return {};
  }
}

function aggiungiEliminazionePendente(syncId, percorso = 'spese') {
  if (!syncId) return;
  const elenco = elencoEliminazioniPendenti();
  if (!elenco.includes(syncId)) {
    elenco.push(syncId);
    localStorage.setItem('sync_eliminazioni_pendenti', JSON.stringify(elenco));
  }
  const mappa = mappaPercorsiEliminazioniPendenti();
  if (mappa[syncId] !== percorso) {
    mappa[syncId] = percorso;
    localStorage.setItem('sync_eliminazioni_percorso', JSON.stringify(mappa));
  }
}

function rimuoviEliminazionePendente(syncId) {
  const elenco = elencoEliminazioniPendenti().filter(id => id !== syncId);
  localStorage.setItem('sync_eliminazioni_pendenti', JSON.stringify(elenco));
  const mappa = mappaPercorsiEliminazioniPendenti();
  if (syncId in mappa) {
    delete mappa[syncId];
    localStorage.setItem('sync_eliminazioni_percorso', JSON.stringify(mappa));
  }
}

function eliminaSpesaSulServer(syncId, interattivo = true) {
  if (!syncId) return;
  aggiungiEliminazionePendente(syncId); // subito e sincrono, prima di accodare
  return accodaSync(() => eliminaSpesaSulServerInterno(syncId, interattivo));
}

async function eliminaSpesaSulServerInterno(syncId, interattivo = true) {
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return; // resta in sospeso: ritenterà al prossimo giro online
    const risposta = await fetchProtetto(`${AI_WORKER_URL}/spese/${syncId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (risposta.ok || risposta.status === 404) {
      rimuoviEliminazionePendente(syncId);
    }
  } catch (e) {
    // Offline: resta in sospeso, ritenterà al prossimo giro online.
  }
}

// `interattivo`: false quando chiamato dagli sweep automatici (avvio/online/
// visibilitychange, mai il PIN), true quando chiamato dal pulsante manuale
// "Sincronizza in uscita" (lì il PIN va bene, è un'azione esplicita).
async function sincronizzaEliminazioniPendenti(interattivo = false) {
  const mappa = mappaPercorsiEliminazioniPendenti();
  for (const syncId of elencoEliminazioniPendenti()) {
    const percorso = mappa[syncId] || 'spese';
    if (percorso === 'spese') {
      await eliminaSpesaSulServer(syncId, interattivo);
    } else {
      const config = RISORSE_MOTORE_A.find(c => c.percorso === percorso);
      if (config) await eliminaRecordSulServer(config, syncId, interattivo);
    }
  }
}

async function sincronizzaSpesePendenti(interattivo = false) {
  let tutte;
  try {
    tutte = await getTutteLeSpese();
  } catch (e) {
    return;
  }
  for (const spesa of tutte) {
    if (spesa.syncStato === 'sincronizzata') continue;
    if (!spesa.syncId) {
      spesa.syncId = crypto.randomUUID();
      await aggiornaSpesa(spesa);
    }
    await sincronizzaSpesa(spesa, interattivo);
  }
}

// `interattivo`: false per il pull automatico all'apertura di una schermata
// (mai il PIN), true per il pulsante manuale "Sincronizza in entrata".
function scaricaSpeseDalServer(meseAnno, interattivo = false) {
  return accodaSync(() => scaricaSpeseDalServerInterno(meseAnno, interattivo));
}

async function scaricaSpeseDalServerInterno(meseAnno, interattivo = false) {
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return;

    const risposta = await fetchProtetto(`${AI_WORKER_URL}/spese?meseAnno=${encodeURIComponent(meseAnno)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!risposta.ok) return;

    const { spese: speseServer } = await risposta.json();
    const speseLocali = await getSpeseDelMese(meseAnno);
    const syncIdGiaPresenti = new Set(speseLocali.map(s => s.syncId).filter(Boolean));
    const syncIdInEliminazione = new Set(elencoEliminazioniPendenti());

    let mancavaQualcosa = false;
    for (const s of speseServer) {
      if (syncIdGiaPresenti.has(s.id)) continue;
      if (syncIdInEliminazione.has(s.id)) continue;
      mancavaQualcosa = true;
      await salvaSpesa({
        meseAnno: s.meseAnno,
        data: s.data,
        esercente: s.esercente,
        luogo: s.luogo,
        descrizione: s.descrizione,
        giustificativo: s.giustificativo,
        pagamento: s.pagamento,
        importo: s.importo,
        note: s.note,
        categoria: s.categoria,
        immagine: s.immagine ? base64ToBlob(`data:image/jpeg;base64,${s.immagine}`) : null,
        provenienza: s.provenienza,
        creatoIl: s.creatoIl,
        syncId: s.id,
        syncStato: 'sincronizzata'
      });
    }
    if (mancavaQualcosa) await aggiornaRimborso();
  } catch (e) {
    // Silenzioso: senza rete semplicemente non si scarica nulla di nuovo ora.
  }
}

window.addEventListener('online', () => { sincronizzaSpesePendenti(); sincronizzaEliminazioniPendenti(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { sincronizzaSpesePendenti(); sincronizzaEliminazioniPendenti(); }
});

/* =========================================================
   SINCRONIZZAZIONE GENERICA (Fase 2b) — stessa logica di `spese`
   (coda seriale, tombstone, id catturato dopo il salvataggio), ma
   parametrizzata per non ripetere 7 volte le stesse tre correzioni.
   `spese` resta com'è sopra, già collaudata: non la tocco.
   ========================================================= */

const RISORSA_ATTIVITA_GIORNI = {
  percorso: 'attivita-giorni',
  campoImmagine: null,
  campiTesto: ['meseAnno', 'data', 'tipoGiorno', 'righe', 'multiClienteNonRisolto'],
  getDelMese: (mese) => getGiorniAttivitaDelMese(mese, localStorage.getItem('dipendenteAttivo')),
  getTutti: () => getTuttiIGiorniAttivita(localStorage.getItem('dipendenteAttivo')),
  aggiornaLocale: salvaGiornoAttivita, // store.put: fa già da upsert, non serve una funzione a parte
  salvaLocale: salvaGiornoAttivita,
  chiaveRisposta: 'giorni',
  dipendenteLocale: true,
  onNuoviDati: aggiornaAttivita,
  serializzaExtra: (r) => ({ righe: JSON.stringify(r.righe || []), multiClienteNonRisolto: !!r.multiClienteNonRisolto }),
  deserializzaExtra: (s) => ({ righe: JSON.parse(s.righe || '[]'), multiClienteNonRisolto: !!s.multiClienteNonRisolto })
};

const RISORSE_MOTORE_A = [RISORSA_ATTIVITA_GIORNI];

async function sincronizzaRecordInterno(config, record, interattivo = true) {
  if (!record.syncId) return;
  if (elencoEliminazioniPendenti().includes(record.syncId)) return;
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return;

    const corpo = { id: record.syncId };
    for (const campo of config.campiTesto) corpo[campo] = record[campo];
    if (config.serializzaExtra) Object.assign(corpo, config.serializzaExtra(record));
    if (config.campoImmagine) {
      const blob = record[config.campoImmagine];
      corpo[`${config.campoImmagine}Base64`] = blob ? (await blobToBase64(blob)).split(',')[1] : null;
    }

    const risposta = await fetchProtetto(`${AI_WORKER_URL}/${config.percorso}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify(corpo)
    });

    // Eliminata proprio mentre questa richiesta era in volo (vedi nota su `spese`).
    if (elencoEliminazioniPendenti().includes(record.syncId)) {
      if (risposta.ok) eliminaRecordSulServerInterno(config, record.syncId);
      return;
    }

    if (risposta.ok) {
      await config.aggiornaLocale({ ...record, syncStato: 'sincronizzata' });
    } else {
      const corpoErrore = await risposta.json().catch(() => ({}));
      await config.aggiornaLocale({ ...record, syncStato: 'errore' });
      await segnalaErroreSync(config.percorso, record.syncId, corpoErrore.errore || `HTTP ${risposta.status}`);
    }
  } catch (e) {
    // Offline: resta "in_attesa", ritenterà al prossimo giro.
  }
}

function sincronizzaRecord(config, record, interattivo = true) {
  return accodaSync(() => sincronizzaRecordInterno(config, record, interattivo));
}

async function eliminaRecordSulServerInterno(config, syncId, interattivo = true) {
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return;
    const risposta = await fetchProtetto(`${AI_WORKER_URL}/${config.percorso}/${syncId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (risposta.ok || risposta.status === 404) rimuoviEliminazionePendente(syncId);
  } catch (e) {
    // Offline: resta in sospeso, ritenterà al prossimo giro online.
  }
}

function eliminaRecordSulServer(config, syncId, interattivo = true) {
  if (!syncId) return;
  aggiungiEliminazionePendente(syncId, config.percorso);
  return accodaSync(() => eliminaRecordSulServerInterno(config, syncId, interattivo));
}

async function scaricaRisorsaDalServerInterno(config, meseAnno, interattivo = false) {
  try {
    const token = await ottieniTokenSync(interattivo);
    if (!token) return;
    const risposta = await fetchProtetto(`${AI_WORKER_URL}/${config.percorso}?meseAnno=${encodeURIComponent(meseAnno)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!risposta.ok) return;
    const dati = await risposta.json();
    const righeServer = dati[config.chiaveRisposta] || [];

    const localiAttuali = await config.getDelMese(meseAnno);
    const syncIdGiaPresenti = new Set(localiAttuali.map(r => r.syncId).filter(Boolean));
    const syncIdInEliminazione = new Set(elencoEliminazioniPendenti());

    let mancavaQualcosa = false;
    for (const s of righeServer) {
      if (syncIdGiaPresenti.has(s.id)) continue;
      if (syncIdInEliminazione.has(s.id)) continue;

      const record = {};
      for (const campo of config.campiTesto) record[campo] = s[campo];
      if (config.deserializzaExtra) Object.assign(record, config.deserializzaExtra(s));
      if (config.campoImmagine) {
        record[config.campoImmagine] = s[config.campoImmagine] ? base64ToBlob(`data:image/jpeg;base64,${s[config.campoImmagine]}`) : null;
      }
      if (config.dipendenteLocale) record.dipendente = localStorage.getItem('dipendenteAttivo');
      record.syncId = s.id;
      record.syncStato = 'sincronizzata';

      await config.salvaLocale(record);
      mancavaQualcosa = true;
    }
    if (mancavaQualcosa && config.onNuoviDati) await config.onNuoviDati();
  } catch (e) {
    // Offline: semplicemente non si scarica nulla di nuovo ora.
  }
}

function scaricaRisorsaDalServer(config, meseAnno, interattivo = false) {
  return accodaSync(() => scaricaRisorsaDalServerInterno(config, meseAnno, interattivo));
}

async function sincronizzaRisorsaPendenti(config, interattivo = false) {
  let tutte;
  try {
    tutte = await config.getTutti();
  } catch (e) {
    return;
  }
  for (const record of tutte) {
    if (record.syncStato === 'sincronizzata') continue;
    if (!record.syncId) {
      record.syncId = crypto.randomUUID();
      await config.aggiornaLocale(record);
    }
    await sincronizzaRecord(config, record, interattivo);
  }
}

function sincronizzaTuttePendenti(interattivo = false) {
  return sincronizzaRisorsaPendenti(RISORSA_ATTIVITA_GIORNI, interattivo);
}

window.addEventListener('online', sincronizzaTuttePendenti);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') sincronizzaTuttePendenti();
});

/* =========================================================
   SINCRONIZZAZIONE — MOTORE B (Fase 2b): un profilo solo per
   dipendente (firme, anagrafica attività). Niente coda/tombstone
   qui: la chiave è già `dipendente_id`, basta un GET e un PUT.
   Il pull non sovrascrive mai un dato locale già presente — con un
   solo profilo per dipendente non c'è modo di sapere quale dei due
   sia il più recente, quindi si scarica solo per "colmare" un
   dispositivo nuovo, mai per sovrascrivere quello che c'è già.
   ========================================================= */

function sincronizzaFirma(dipendente, blob) {
  return accodaSync(async () => {
    try {
      const token = await ottieniTokenSync();
      if (!token) return;
      const immagineBase64 = (await blobToBase64(blob)).split(',')[1];
      await fetchProtetto(`${AI_WORKER_URL}/firme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ immagineBase64 })
      });
    } catch (e) {
      // Offline: resta solo in locale, ritenterà al prossimo salvataggio.
    }
  });
}

function scaricaFirmaSeMancante(dipendente, interattivo = false) {
  return accodaSync(async () => {
    try {
      const locale = await getFirma(dipendente);
      if (locale) return;
      const token = await ottieniTokenSync(interattivo);
      if (!token) return;
      const risposta = await fetchProtetto(`${AI_WORKER_URL}/firme`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!risposta.ok) return;
      const { profilo } = await risposta.json();
      if (!profilo || !profilo.immagine) return;
      await salvaFirma(dipendente, base64ToBlob(`data:image/png;base64,${profilo.immagine}`));
    } catch (e) {
      // Offline: niente pull per ora.
    }
  });
}

function sincronizzaAnagraficaAttivita(record) {
  return accodaSync(async () => {
    try {
      const token = await ottieniTokenSync();
      if (!token) return;
      await fetchProtetto(`${AI_WORKER_URL}/anagrafica-attivita`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          tc: record.tc,
          orarioInizio: record.orarioInizio,
          orarioFine: record.orarioFine,
          clienti: JSON.stringify(record.clienti || [])
        })
      });
    } catch (e) {
      // Offline: resta solo in locale, ritenterà al prossimo salvataggio.
    }
  });
}

function scaricaAnagraficaSeMancante(dipendente, interattivo = false) {
  return accodaSync(async () => {
    try {
      const { store } = await txStore(STORE_ANAGRAFICA_ATTIVITA, 'readonly');
      const locale = await reqAsPromise(store.get(dipendente));
      if (locale) return;
      const token = await ottieniTokenSync(interattivo);
      if (!token) return;
      const risposta = await fetchProtetto(`${AI_WORKER_URL}/anagrafica-attivita`, { headers: { 'Authorization': `Bearer ${token}` } });
      if (!risposta.ok) return;
      const { profilo } = await risposta.json();
      if (!profilo) return;
      await salvaAnagraficaAttivita({
        dipendente,
        tc: profilo.tc,
        orarioInizio: profilo.orarioInizio,
        orarioFine: profilo.orarioFine,
        clienti: JSON.parse(profilo.clienti || '[]')
      });
    } catch (e) {
      // Offline: niente pull per ora.
    }
  });
}

/* =========================================================
   SINCRONIZZAZIONE — MOTORE C (Fase 2b): stato aperto/chiuso di
   un mese per dipendente, un booleano solo, niente coda/tombstone.
   Qui, a differenza del Motore B, il server FA da riferimento: se
   discorda dal locale (es. un mese riaperto da un altro
   dispositivo) il locale viene aggiornato di conseguenza.
   ========================================================= */

function sincronizzaStatoMese(modulo, meseAnno, chiuso) {
  return accodaSync(async () => {
    try {
      const token = await ottieniTokenSync();
      if (!token) return;
      await fetchProtetto(`${AI_WORKER_URL}/stato-mese/${modulo}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ meseAnno, chiuso })
      });
    } catch (e) {
      // Offline: resta solo in locale, ritenterà al prossimo salvataggio.
    }
  });
}

function scaricaStatoMeseSeDiverso(modulo, meseAnno, chiusoLocale, setLocale, onCambiato, interattivo = false) {
  return accodaSync(async () => {
    try {
      const token = await ottieniTokenSync(interattivo);
      if (!token) return;
      const risposta = await fetchProtetto(`${AI_WORKER_URL}/stato-mese/${modulo}?meseAnno=${encodeURIComponent(meseAnno)}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!risposta.ok) return;
      const { chiuso } = await risposta.json();
      if (chiuso === chiusoLocale) return;
      await setLocale(meseAnno, chiuso);
      if (onCambiato) await onCambiato();
    } catch (e) {
      // Offline: niente pull per ora.
    }
  });
}

/* =========================================================
   PULSANTI MANUALI "SINCRONIZZA IN ENTRATA/USCITA" (hub)
   Le uniche due azioni, oltre a salvare/eliminare qualcosa, che possono far
   comparire la richiesta del PIN: qui la persona sta esplicitamente
   chiedendo di parlare col database, non solo aprendo o usando l'app.
   ========================================================= */

async function sincronizzaInUscita() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    alert('Seleziona prima un dipendente nell\'hub.');
    return;
  }
  await sincronizzaSpesePendenti(true);
  await sincronizzaEliminazioniPendenti(true);
  await sincronizzaTuttePendenti(true);
  alert('Sincronizzazione in uscita completata: i dati non ancora inviati sono stati spinti al database condiviso.');
}

async function sincronizzaInEntrata() {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) {
    alert('Seleziona prima un dipendente nell\'hub.');
    return;
  }
  await scaricaSpeseDalServer(stato.meseAttivoRimborso, true);
  await scaricaRisorsaDalServer(RISORSA_ATTIVITA_GIORNI, stato.meseAttivoAttivita, true);
  await scaricaFirmaSeMancante(dipendente, true);
  await scaricaAnagraficaSeMancante(dipendente, true);
  const statoRimborso = await getStatoMeseRimborso(stato.meseAttivoRimborso);
  await scaricaStatoMeseSeDiverso('rimborso', stato.meseAttivoRimborso, statoRimborso.chiuso, setStatoMeseRimborso, aggiornaRimborso, true);
  const statoAttivita = await getStatoMeseAttivita(stato.meseAttivoAttivita);
  await scaricaStatoMeseSeDiverso('attivita', stato.meseAttivoAttivita, statoAttivita.chiuso, setStatoMeseAttivita, aggiornaAttivita, true);
  alert('Sincronizzazione in entrata completata: scaricati eventuali dati nuovi dal database condiviso.');
}

/* =========================================================
   RIMBORSO
   ========================================================= */

function formatoImporto(numero) {
  return `${(numero || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

// Totali del rimborso, uguali per schermata e PDF: la convenzione la paga
// l'azienda direttamente, quindi NON e' mai una cifra da rimborsare al
// dipendente (va solo in un totale a parte); in "oggetto di rimborso" entra
// solo cio' che il dipendente ha pagato di tasca propria.
function calcolaTotaliRimborso(spese) {
  const totali = { carta: 0, dipendente: 0, convenzione: 0 };
  for (const s of spese) {
    if (s.pagamento === 'carta_aziendale') totali.carta += s.importo;
    else if (s.pagamento === 'convenzione') totali.convenzione += s.importo;
    else totali.dipendente += s.importo;
  }
  return totali;
}

function etichettaPagamento(pagamento) {
  if (pagamento === 'carta_aziendale') return 'Carta aziendale';
  if (pagamento === 'pagato_dipendente') return 'Pagato dal dipendente';
  return 'Convenzione';
}

async function apriRimborso() {
  el.viewHub.classList.add('hidden');
  el.viewRimborso.classList.remove('hidden');
  aggiornaVisibilitaSpesePersonali();
  await aggiornaRimborso();
}

function tornaAllHubDaRimborso() {
  el.viewRimborso.classList.add('hidden');
  el.viewHub.classList.remove('hidden');
}

async function cambiaMeseRimborso(delta) {
  stato.meseAttivoRimborso = aggiungiMesi(stato.meseAttivoRimborso, delta);
  await aggiornaRimborso();
}

async function aggiornaRimborso() {
  el.monthLabelRimborso.textContent = etichettaMese(stato.meseAttivoRimborso);

  const [statoMese, spese] = await Promise.all([
    getStatoMeseRimborso(stato.meseAttivoRimborso),
    getSpeseDelMese(stato.meseAttivoRimborso)
  ]);

  const chiuso = statoMese.chiuso;
  el.monthClosedBadgeRimborso.classList.toggle('hidden', !chiuso);
  el.btnAddSpesa.disabled = chiuso;
  el.btnReopenMonthRimborso.classList.toggle('hidden', !chiuso);

  const totali = calcolaTotaliRimborso(spese);
  el.totaleCarta.textContent = formatoImporto(totali.carta);
  el.totaleDipendente.textContent = formatoImporto(totali.dipendente);
  el.totaleConvenzione.textContent = formatoImporto(totali.convenzione);
  // La riga compare solo se ci sono spese in convenzione: senza, il
  // riepilogo resta identico a prima.
  el.rigaTotaleConvenzione.classList.toggle('hidden', totali.convenzione === 0);

  renderListaSpese(spese, chiuso);
  await aggiornaStatoFirma();

  scaricaSpeseDalServer(stato.meseAttivoRimborso); // in background, non blocca il render
  const dipendenteAttivo = localStorage.getItem('dipendenteAttivo');
  if (dipendenteAttivo) scaricaFirmaSeMancante(dipendenteAttivo);
  scaricaStatoMeseSeDiverso('rimborso', stato.meseAttivoRimborso, chiuso, setStatoMeseRimborso, aggiornaRimborso);
}

function formattaDataSicura(data) {
  try {
    const formattata = parseDataISO(data).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
    if (formattata === 'Invalid Date') throw new Error('data non valida');
    return formattata;
  } catch (e) {
    return data || '(data mancante)';
  }
}

function renderListaSpese(spese, meseChiuso) {
  el.listaSpese.innerHTML = '';
  el.listaSpeseEmpty.classList.toggle('hidden', spese.length > 0);

  // Ogni voce si renderizza isolata dalle altre: se una singola spesa ha un dato
  // inatteso (es. una foto non valida) non deve far sparire dalla lista tutte
  // quelle successive — mostra comunque una riga minima invece di saltarla.
  for (const s of spese) {
    try {
      el.listaSpese.appendChild(costruisciItemSpesa(s, meseChiuso));
    } catch (err) {
      console.error('Errore nel rendering di una spesa:', s, err);
      el.listaSpese.appendChild(costruisciItemSpesaFallback(s));
    }
  }
}

function costruisciItemSpesaFallback(s) {
  const item = document.createElement('div');
  item.className = 'giorno-item';
  const header = document.createElement('div');
  header.className = 'giorno-item-header';
  const info = document.createElement('div');
  info.className = 'spesa-item-info';
  const titolo = document.createElement('span');
  titolo.className = 'spesa-item-titolo';
  titolo.textContent = `⚠ ${formattaDataSicura(s.data)} · ${s.esercente || '(dati incompleti)'}`;
  info.appendChild(titolo);
  const dettaglio = document.createElement('span');
  dettaglio.className = 'spesa-item-dettaglio';
  dettaglio.textContent = 'Voce salvata ma non visualizzabile correttamente — contatta l\'assistenza, i dati NON sono persi.';
  info.appendChild(dettaglio);
  header.appendChild(info);
  const importo = document.createElement('span');
  importo.className = 'spesa-item-importo';
  importo.textContent = formatoImporto(s.importo);
  header.appendChild(importo);
  item.appendChild(header);
  return item;
}

function costruisciItemSpesa(s, meseChiuso) {
    const item = document.createElement('div');
    item.className = 'giorno-item';

    const header = document.createElement('div');
    header.className = 'giorno-item-header';

    const info = document.createElement('div');
    info.className = 'spesa-item-info';

    const titolo = document.createElement('span');
    titolo.className = 'spesa-item-titolo';
    titolo.textContent = `${formattaDataSicura(s.data)} · ${s.esercente || '(da completare)'}`;
    info.appendChild(titolo);

    const dettaglioParti = [s.luogo, s.descrizione, etichettaPagamento(s.pagamento)].filter(Boolean);
    const dettaglio = document.createElement('span');
    dettaglio.className = 'spesa-item-dettaglio';
    dettaglio.textContent = dettaglioParti.join(' · ');
    info.appendChild(dettaglio);

    header.appendChild(info);

    const importo = document.createElement('span');
    importo.className = 'spesa-item-importo';
    importo.textContent = formatoImporto(s.importo);
    header.appendChild(importo);

    item.appendChild(header);

    const dettaglioEspanso = document.createElement('div');
    dettaglioEspanso.className = 'giorno-item-dettaglio-espanso hidden';

    if (s.immagine) {
      try {
        const img = document.createElement('img');
        img.className = 'spesa-foto-anteprima';
        img.src = URL.createObjectURL(s.immagine);
        img.loading = 'lazy';
        dettaglioEspanso.appendChild(img);
      } catch (err) {
        // La foto non è leggibile (dato inatteso), ma il resto della spesa
        // (data, importo, dettagli) resta comunque visibile e modificabile.
        console.error('Foto non leggibile per la spesa:', s, err);
      }
    }

    const campiTesto = [
      s.categoria === 'gasolio' ? '⛽ Gasolio' : s.categoria === 'generico' ? '📷 Generico' : null,
      s.giustificativo === 'scontrino' ? 'Scontrino' : 'Fattura',
      etichettaPagamento(s.pagamento),
      s.note
    ].filter(Boolean);
    const riga = document.createElement('p');
    riga.className = 'giorno-riga-dettaglio';
    riga.textContent = campiTesto.join(' · ');
    dettaglioEspanso.appendChild(riga);

    const rigaAzioni = document.createElement('div');
    rigaAzioni.className = 'giorno-azioni-espanse';

    const btnModifica = document.createElement('button');
    btnModifica.type = 'button';
    btnModifica.className = 'btn-secondary';
    btnModifica.textContent = '✏️ Modifica';
    btnModifica.disabled = meseChiuso;
    btnModifica.addEventListener('click', (e) => {
      e.stopPropagation();
      apriFormSpesa('rimborso', s);
    });
    rigaAzioni.appendChild(btnModifica);

    const btnElimina = document.createElement('button');
    btnElimina.type = 'button';
    btnElimina.className = 'btn-elimina-giorno';
    btnElimina.textContent = '🗑 Elimina';
    btnElimina.addEventListener('click', (e) => {
      e.stopPropagation();
      eliminaSpesaConferma(s);
    });
    rigaAzioni.appendChild(btnElimina);

    dettaglioEspanso.appendChild(rigaAzioni);
    item.appendChild(dettaglioEspanso);

    header.addEventListener('click', () => {
      dettaglioEspanso.classList.toggle('hidden');
    });

    return item;
}

async function eliminaSpesaConferma(spesa) {
  const dataEtichetta = formattaDataSicura(spesa.data);
  const conferma = await chiediConferma(`Eliminare la spesa "${spesa.esercente}" del ${dataEtichetta}?`);
  if (!conferma) return;
  await eliminaSpesa(spesa.id);
  aggiungiEliminazionePendente(spesa.syncId); // subito, prima del pull che segue in aggiornaRimborso
  await aggiornaRimborso();
  eliminaSpesaSulServer(spesa.syncId); // in background
}

async function chiudiMeseRimborso() {
  const conferma = await chiediConferma(
    `Hai già esportato il PDF di ${etichettaMese(stato.meseAttivoRimborso)}? Chiudendo il mese, l'inserimento spese verrà disattivato (potrai comunque riaprirlo in seguito).`
  );
  if (!conferma) return;
  await setStatoMeseRimborso(stato.meseAttivoRimborso, true);
  await aggiornaRimborso();
  sincronizzaStatoMese('rimborso', stato.meseAttivoRimborso, true);
}

async function riapriMeseRimborso() {
  const conferma = await chiediConferma(`Riaprire ${etichettaMese(stato.meseAttivoRimborso)} per modificarlo?`);
  if (!conferma) return;
  await setStatoMeseRimborso(stato.meseAttivoRimborso, false);
  await aggiornaRimborso();
  sincronizzaStatoMese('rimborso', stato.meseAttivoRimborso, false);
}

/* =========================================================
   EXPORT PDF RIMBORSO (overlay sul modulo aziendale originale)
   ========================================================= */

const RIMBORSO_TEMPLATE = {
  basePdfPath: 'templates/rimborso_spese_base.pdf',
  pageHeight: 595.2,
  colonne: {
    DATA: [23.7, 83.9],
    ESERCENTE: [83.9, 203.2],
    LUOGO: [203.2, 316.8],
    DESCRIZIONE: [316.8, 385.7],
    FATTURA: [385.7, 407.9],
    SCONTRINO: [407.9, 430.1],
    CONVENZIONE: [430.1, 453.7],
    CARTA_AZIENDALE: [453.7, 481.4],
    PAGATO_DIPENDENTE: [481.4, 509.2],
    IMPORTO_CARTA: [509.2, 571.3],
    IMPORTO_DIPENDENTE: [571.3, 633.5],
    IMPORTO_CONVENZIONE: [633.5, 707.1],
    NOTE: [707.1, 817.5]
  },
  righePagina1: [231.6, 251.9, 272.6, 293.2, 313.9, 334.5, 355.2, 375.8, 396.5, 417.1, 437.8, 458.4, 479.0, 499.7, 520.4],
  righePagina2: [161.3, 181.97, 202.63, 223.3, 243.97, 264.63, 285.3, 305.97, 326.63, 347.3, 367.97, 388.63],
  campiFissi: {
    mese: { x: 495.5, top: 119.0 },
    anno: { x: 660.3, top: 119.0 },
    nomeIncarico: { x: 136.6, top: 138.9 },
    paginaNum: { x: 763.1, top: 120.7 },
    paginaTot: { x: 798.1, top: 120.7 }
  },
  totali: {
    totCarta: { top: 409.2 },
    totOggettoRimborso: { top: 430.0 }
  },
  attestazione: {
    nome: { x: 118.0, top: 466.4 },
    firma: { x: 546.2, top: 454.56, width: 72.8, height: 62.0 }
  }
};

function pdfLibY(top, altezzaTesto = 8) {
  return RIMBORSO_TEMPLATE.pageHeight - top - altezzaTesto;
}

async function caricaBytes(percorso) {
  const risposta = await fetch(percorso);
  return risposta.arrayBuffer();
}

function centraTestoInColonna(font, testo, dimensione, colonna) {
  const larghezza = font.widthOfTextAtSize(testo, dimensione);
  const centro = (colonna[0] + colonna[1]) / 2;
  return centro - larghezza / 2;
}

function allineaADestraInColonna(font, testo, dimensione, colonna, margineDestro = 4) {
  const larghezza = font.widthOfTextAtSize(testo, dimensione);
  return colonna[1] - margineDestro - larghezza;
}

function spezzaParolaLunga(font, parola, dimensione, larghezzaMax) {
  // Una singola parola piu' larga della colonna (es. i nomi con underscore
  // al posto degli spazi tipo "BRUSSI_ADRIASTRADE_ECOVIE") non si può andare
  // a capo tra parole: va spezzata carattere per carattere, altrimenti
  // sforerebbe sempre la colonna qualunque sia la larghezza disponibile.
  const pezzi = [];
  let pezzo = '';
  for (const ch of parola) {
    const prova = pezzo + ch;
    if (font.widthOfTextAtSize(prova, dimensione) <= larghezzaMax || !pezzo) {
      pezzo = prova;
    } else {
      pezzi.push(pezzo);
      pezzo = ch;
    }
  }
  if (pezzo) pezzi.push(pezzo);
  return pezzi;
}

function suddividiTestoInRighe(font, testo, dimensione, larghezzaMax) {
  const parole = testo.split(/\s+/).filter(Boolean);
  const righe = [];
  let rigaCorrente = '';

  for (const parola of parole) {
    const prova = rigaCorrente ? `${rigaCorrente} ${parola}` : parola;
    if (font.widthOfTextAtSize(prova, dimensione) <= larghezzaMax) {
      rigaCorrente = prova;
      continue;
    }
    if (rigaCorrente) righe.push(rigaCorrente);
    if (font.widthOfTextAtSize(parola, dimensione) <= larghezzaMax) {
      rigaCorrente = parola;
    } else {
      const pezzi = spezzaParolaLunga(font, parola, dimensione, larghezzaMax);
      righe.push(...pezzi.slice(0, -1));
      rigaCorrente = pezzi[pezzi.length - 1] || '';
    }
  }
  if (rigaCorrente) righe.push(rigaCorrente);
  return righe;
}

function nomeFileExportRimborso(meseAnno) {
  const { mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1];
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : 'Dipendente non impostato';
  return `${dataOdiernaCompatta()} - Rimborso spese ${nomeMese} - ${cognomeNome}.pdf`;
}

function nomeFileExportRimborsoPersonale(meseAnno) {
  const { mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1];
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : 'Dipendente non impostato';
  return `${dataOdiernaCompatta()} - Rimborso personale ${nomeMese} - ${cognomeNome}.pdf`;
}

function scaricaPdf(pdfBytes, nomeFile) {
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nomeFile;
  a.click();
  URL.revokeObjectURL(url);
}

// Costruisce il PDF Rimborso (stesso modulo aziendale) per un elenco di
// spese qualsiasi — usato sia per il foglio generale sia, quando ci sono
// spese Personale, per il foglio separato che le riporta da sole. Oltre le
// 27 righe (15 pagina 1 + 12 pagina 2) aggiunge automaticamente altre
// pagine "in stile pagina 2" duplicando quella del modulo: i totali e la
// firma restano sempre e solo sull'ultima pagina, le pagine intermedie
// hanno quella zona coperta (altrimenti mostrerebbero un totale/firma non
// veri, essendo una copia grafica della pagina finale del modulo).
async function costruisciPdfRimborso(spese, meseAnno, dipendenteAttivo) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;

  const baseBytes = await caricaBytes(RIMBORSO_TEMPLATE.basePdfPath);
  const doc = await PDFDocument.load(baseBytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const nero = rgb(0, 0, 0);
  const bianco = rgb(1, 1, 1);
  const DIM = 8;

  const capienzaP1 = RIMBORSO_TEMPLATE.righePagina1.length;
  const capienzaP2 = RIMBORSO_TEMPLATE.righePagina2.length;

  const righeOltrePagina1 = Math.max(0, spese.length - capienzaP1);
  const paginheContinuazioneTotali = Math.max(1, Math.ceil(righeOltrePagina1 / capienzaP2));
  const paginheExtraDaCreare = paginheContinuazioneTotali - 1;

  // L'indice della pagina "finale" del modulo (quella con totali/firma) si
  // sposta di uno ad ogni inserimento, perché ogni nuova pagina va infilata
  // subito prima di essa.
  let indiceFinaleTemplate = 1;
  for (let i = 0; i < paginheExtraDaCreare; i++) {
    const [copia] = await doc.copyPages(doc, [indiceFinaleTemplate]);
    doc.insertPage(1 + i, copia);
    indiceFinaleTemplate++;
  }

  const pagine = doc.getPages();
  const pagina1 = pagine[0];
  const pagineContinuazione = pagine.slice(1); // l'ultima e' sempre quella con totali/firma
  const paginaFinale = pagineContinuazione[pagineContinuazione.length - 1];
  const totalePagine = 1 + paginheContinuazioneTotali;

  // Le pagine di continuazione intermedie (non l'ultima) sono copie grafiche
  // della pagina finale: coprono la zona totali/attestazione/firma con un
  // rettangolo bianco, perche' su quella pagina la lista continua ancora.
  pagineContinuazione.slice(0, -1).forEach(pagina => {
    pagina.drawRectangle({ x: 21, y: RIMBORSO_TEMPLATE.pageHeight - 520, width: 800, height: 121, color: bianco });
  });

  const { anno, mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1].toUpperCase();
  const cognomeNome = dipendenteAttivo ? invertiNomeCognome(dipendenteAttivo).toUpperCase() : '';

  function scriviCampiFissi(page, numeroPagina) {
    const cf = RIMBORSO_TEMPLATE.campiFissi;
    page.drawText(nomeMese, { x: cf.mese.x, y: pdfLibY(cf.mese.top), size: DIM, font, color: nero });
    page.drawText(String(anno), { x: cf.anno.x, y: pdfLibY(cf.anno.top), size: DIM, font, color: nero });
    page.drawText(String(numeroPagina), { x: cf.paginaNum.x, y: pdfLibY(cf.paginaNum.top), size: DIM, font, color: nero });
    page.drawText(String(totalePagine), { x: cf.paginaTot.x, y: pdfLibY(cf.paginaTot.top), size: DIM, font, color: nero });
    if (cognomeNome) {
      page.drawText(cognomeNome, { x: cf.nomeIncarico.x, y: pdfLibY(cf.nomeIncarico.top), size: DIM, font: fontBold, color: nero });
    }
  }

  function scriviRiga(page, rigaTop, spesa) {
    const c = RIMBORSO_TEMPLATE.colonne;
    const y = pdfLibY(rigaTop);

    const dataFormattata = parseDataISO(spesa.data).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
    page.drawText(dataFormattata, { x: centraTestoInColonna(font, dataFormattata, DIM, c.DATA), y, size: DIM, font, color: nero });
    page.drawText((spesa.esercente || '').toUpperCase(), { x: c.ESERCENTE[0] + 3, y, size: DIM, font, color: nero });
    page.drawText((spesa.luogo || '').toUpperCase(), { x: c.LUOGO[0] + 3, y, size: DIM, font, color: nero });
    page.drawText((spesa.descrizione || '').toUpperCase(), { x: c.DESCRIZIONE[0] + 3, y, size: DIM, font, color: nero });

    const colonnaGiustificativo = spesa.giustificativo === 'scontrino' ? c.SCONTRINO : c.FATTURA;
    page.drawText('X', { x: centraTestoInColonna(fontBold, 'X', DIM, colonnaGiustificativo), y, size: DIM, font: fontBold, color: nero });

    const colonnaPagamento = spesa.pagamento === 'pagato_dipendente' ? c.PAGATO_DIPENDENTE
      : spesa.pagamento === 'convenzione' ? c.CONVENZIONE
      : c.CARTA_AZIENDALE;
    page.drawText('X', { x: centraTestoInColonna(fontBold, 'X', DIM, colonnaPagamento), y, size: DIM, font: fontBold, color: nero });

    const colonnaImporto = spesa.pagamento === 'pagato_dipendente' ? c.IMPORTO_DIPENDENTE
      : spesa.pagamento === 'convenzione' ? c.IMPORTO_CONVENZIONE
      : c.IMPORTO_CARTA;
    const importoFormattato = formatoImporto(spesa.importo);
    page.drawText(importoFormattato, { x: allineaADestraInColonna(font, importoFormattato, DIM, colonnaImporto), y, size: DIM, font, color: nero });

    if (spesa.note) {
      const DIM_NOTE = 6;
      const larghezzaNote = c.NOTE[1] - c.NOTE[0] - 6;
      const righeNote = suddividiTestoInRighe(font, spesa.note.toUpperCase(), DIM_NOTE, larghezzaNote).slice(0, 2);
      righeNote.forEach((riga, i) => {
        page.drawText(riga, { x: c.NOTE[0] + 3, y: y - i * (DIM_NOTE + 1), size: DIM_NOTE, font, color: nero });
      });
    }
  }

  scriviCampiFissi(pagina1, 1);
  pagineContinuazione.forEach((pagina, i) => scriviCampiFissi(pagina, i + 2));

  const spesePagina1 = spese.slice(0, capienzaP1);
  spesePagina1.forEach((s, i) => scriviRiga(pagina1, RIMBORSO_TEMPLATE.righePagina1[i], s));

  let cursore = capienzaP1;
  pagineContinuazione.forEach(pagina => {
    const fetta = spese.slice(cursore, cursore + capienzaP2);
    fetta.forEach((s, i) => scriviRiga(pagina, RIMBORSO_TEMPLATE.righePagina2[i], s));
    cursore += capienzaP2;
  });

  const totali = calcolaTotaliRimborso(spese);
  const totaleCarta = totali.carta;
  const totaleOggettoRimborso = totali.dipendente;

  const testoTotCarta = formatoImporto(totaleCarta);
  paginaFinale.drawText(testoTotCarta, {
    x: allineaADestraInColonna(font, testoTotCarta, DIM, RIMBORSO_TEMPLATE.colonne.IMPORTO_CARTA),
    y: pdfLibY(RIMBORSO_TEMPLATE.totali.totCarta.top), size: DIM, font, color: nero
  });

  const testoTotOggetto = formatoImporto(totaleOggettoRimborso);
  paginaFinale.drawText(testoTotOggetto, {
    x: allineaADestraInColonna(font, testoTotOggetto, DIM, RIMBORSO_TEMPLATE.colonne.IMPORTO_DIPENDENTE),
    y: pdfLibY(RIMBORSO_TEMPLATE.totali.totOggettoRimborso.top), size: DIM, font, color: nero
  });

  // Il modulo non ha una casella per la convenzione: solo se ce ne sono, la si
  // riporta come scritta semplice nello spazio libero a destra dei totali
  // (casella scura finisce a x=634,7), chiarendo che non e' da rimborsare.
  if (totali.convenzione > 0) {
    const xConv = 650;
    paginaFinale.drawText(`TOT CONVENZIONE: ${formatoImporto(totali.convenzione)}`, {
      x: xConv, y: pdfLibY(RIMBORSO_TEMPLATE.totali.totCarta.top), size: DIM, font: fontBold, color: nero
    });
    paginaFinale.drawText("(pagata dall'azienda, non rimborsata)", {
      x: xConv, y: pdfLibY(RIMBORSO_TEMPLATE.totali.totOggettoRimborso.top) + 1, size: 6, font, color: nero
    });
  }

  if (cognomeNome) {
    paginaFinale.drawText(cognomeNome, {
      x: RIMBORSO_TEMPLATE.attestazione.nome.x, y: pdfLibY(RIMBORSO_TEMPLATE.attestazione.nome.top), size: DIM, font: fontBold, color: nero
    });
  }

  const firmaBlob = await getFirma(dipendenteAttivo);
  if (firmaBlob) {
    const firmaBytes = await firmaBlob.arrayBuffer();
    const firmaImg = await doc.embedPng(firmaBytes);
    const f = RIMBORSO_TEMPLATE.attestazione.firma;
    paginaFinale.drawImage(firmaImg, {
      x: f.x,
      y: RIMBORSO_TEMPLATE.pageHeight - f.top - f.height,
      width: f.width,
      height: f.height
    });
  }

  return doc.save();
}

async function generaPdfRimborso(meseAnno) {
  const spese = await getSpeseDelMese(meseAnno);
  if (spese.length === 0) {
    alert(`Nessuna spesa da esportare per ${etichettaMese(meseAnno)}.`);
    return;
  }

  const dipendenteAttivo = localStorage.getItem('dipendenteAttivo');

  const pdfGenerale = await costruisciPdfRimborso(spese, meseAnno, dipendenteAttivo);
  scaricaPdf(pdfGenerale, nomeFileExportRimborso(meseAnno));

  // Le spese Personale restano anche nel foglio generale sopra (nessun
  // filtro): in piu', se ce ne sono, generano un secondo file a parte con
  // solo quelle, stesso modulo, per poterle distinguere facilmente.
  const spesePersonali = spese.filter(s => s.categoria === 'personale');
  if (spesePersonali.length > 0) {
    const pdfPersonale = await costruisciPdfRimborso(spesePersonali, meseAnno, dipendenteAttivo);
    scaricaPdf(pdfPersonale, nomeFileExportRimborsoPersonale(meseAnno));
  }
}

/* =========================================================
   EXPORT PDF ATTIVITÀ (overlay sul modulo aziendale originale)
   ========================================================= */

const ATTIVITA_TEMPLATE = {
  basePdfPath: 'templates/report_attivita_base.pdf',
  pageHeight: 595.2,
  righePerPagina: 18,
  numPagine: 3,
  colonne: {
    TC: [21.5, 108.8],
    DATA: [108.8, 242.0],
    CLIENTE: [242.0, 350.75],
    CANTIERE: [350.75, 474.1],
    PERCENTUALE: [474.1, 571.5],
    NOTE: [571.5, 817.0]
  },
  righeTop: [173.3, 192.6, 213.5, 234.4, 255.3, 276.2, 297.1, 318.0, 338.8, 359.7, 380.6, 401.5, 422.4, 443.3, 464.1, 485.0, 505.9, 526.8],
  campoPagina: { numX: 752, totX: 782, top: 125.2 }
};

function nomeFileExportAttivita(meseAnno) {
  const { mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1];
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : 'Dipendente non impostato';
  return `${dataOdiernaCompatta()} - Report attivita ${nomeMese} - ${cognomeNome}.pdf`;
}

async function generaPdfAttivita(meseAnno) {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const giorni = await getGiorniAttivitaDelMese(meseAnno, dipendente);
  if (giorni.length === 0) {
    alert(`Nessuna giornata da esportare per ${etichettaMese(meseAnno)}.`);
    return;
  }
  if (giorni.some(g => g.multiClienteNonRisolto)) {
    alert('Ci sono giornate con più clienti e percentuale non ancora definita (⚠ % da fare). Sistemale prima di esportare.');
    return;
  }

  const righeFlat = [];
  for (const g of giorni) {
    for (const r of g.righe) righeFlat.push({ data: g.data, ...r });
  }

  const anagrafica = await getAnagraficaAttivita(dipendente);
  const tc = (anagrafica.tc || '').toUpperCase();

  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const baseBytes = await caricaBytes(ATTIVITA_TEMPLATE.basePdfPath);
  const doc = await PDFDocument.load(baseBytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const nero = rgb(0, 0, 0);
  const DIM = 8;

  // Cliente/cantiere (elenco condiviso, vedi CANTIERI_ATTIVI) hanno spesso
  // nomi troppo lunghi per stare su una riga sola nella colonna: quando non
  // ci stanno vanno a capo, centrate in verticale sulla riga della tabella.
  // Stesso carattere delle Note (DIM_CELLA) fino a 2 righe, con interlinea
  // comoda — nessun nome reale dell'elenco condiviso ne serve 3. La riga
  // della tabella e' alta ~20pt: misurato con le coordinate esatte del
  // modulo che a 6pt non c'e' fisicamente spazio per 3 righe con
  // un'interlinea leggibile, qualunque interlinea si scelga — solo nel raro
  // caso limite in cui servano davvero si riduce anche il carattere
  // (DIM_CELLA_RIDOTTA), cosi' restano comunque distanziate invece di
  // schiacciate.
  const DIM_CELLA = 6;
  const DIM_CELLA_RIDOTTA = 4;
  function disegnaTestoColonnaConWrap(page, testo, colonna, y, centrato) {
    const larghezzaColonna = colonna[1] - colonna[0] - 6;
    let dimensione = DIM_CELLA;
    let righe = font.widthOfTextAtSize(testo, dimensione) <= larghezzaColonna
      ? [testo]
      : suddividiTestoInRighe(font, testo, dimensione, larghezzaColonna);
    if (righe.length > 2) {
      dimensione = DIM_CELLA_RIDOTTA;
      righe = font.widthOfTextAtSize(testo, dimensione) <= larghezzaColonna
        ? [testo]
        : suddividiTestoInRighe(font, testo, dimensione, larghezzaColonna);
    }
    righe = righe.slice(0, 3);
    const passo = righe.length >= 3 ? dimensione : dimensione + 1;
    // "y" e' tarato per una riga sola (allineata a DATA/TC/PERCENTUALE): il
    // centro vero della cella sta piu' in alto. Misurato con le coordinate
    // esatte del modulo, separatamente per 2 e 3 righe (l'entita' dello
    // spostamento dipende dalla dimensione carattere/interlinea usata) —
    // applicato solo quando il blocco ha piu' di una riga, altrimenti il
    // caso a riga singola (identico da sempre) non si sposta.
    const correzioneCentro = righe.length === 3 ? 3.17 : righe.length === 2 ? 1.78 : 0;
    const offsetCentratura = (righe.length - 1) * passo / 2 + correzioneCentro;
    righe.forEach((riga, i) => {
      const yRiga = y + offsetCentratura - i * passo;
      const x = centrato ? centraTestoInColonna(font, riga, dimensione, colonna) : colonna[0] + 3;
      page.drawText(riga, { x, y: yRiga, size: dimensione, font, color: nero });
    });
  }

  function scriviRiga(page, top, riga) {
    const c = ATTIVITA_TEMPLATE.colonne;
    const y = pdfLibY(top, DIM);

    page.drawText(tc, { x: centraTestoInColonna(font, tc, DIM, c.TC), y, size: DIM, font, color: nero });

    const dataFormattata = parseDataISO(riga.data).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
    page.drawText(dataFormattata, { x: centraTestoInColonna(font, dataFormattata, DIM, c.DATA), y, size: DIM, font, color: nero });

    const testoCliente = riga.cliente === CLIENTE_PERMESSO ? 'PERMESSO' : riga.cliente;
    if (testoCliente) {
      disegnaTestoColonnaConWrap(page, testoCliente, c.CLIENTE, y, true);
    }

    const cantiereTesto = [riga.cantiere, riga.codice].filter(Boolean).join(' ');
    if (cantiereTesto) {
      disegnaTestoColonnaConWrap(page, cantiereTesto, c.CANTIERE, y, false);
    }

    if (riga.percentuale !== null && riga.percentuale !== undefined) {
      const testoPct = `${riga.percentuale}%`;
      page.drawText(testoPct, { x: centraTestoInColonna(font, testoPct, DIM, c.PERCENTUALE), y, size: DIM, font, color: nero });
    }

    if (riga.note) {
      const larghezzaNote = c.NOTE[1] - c.NOTE[0] - 6;
      const prove = [[6, 2, 7], [5, 3, 5.8], [4.2, 4, 4.8]];
      let dimNote = 6, maxRighe = 2, passo = 7, righeNote = [];
      for (const [d, m, p] of prove) {
        dimNote = d; maxRighe = m; passo = p;
        righeNote = suddividiTestoInRighe(font, riga.note, d, larghezzaNote);
        if (righeNote.length <= m) break;
      }
      if (righeNote.length > maxRighe) {
        righeNote = righeNote.slice(0, maxRighe);
        righeNote[maxRighe - 1] = righeNote[maxRighe - 1].replace(/\s*\S*$/, '') + '...';
      }
      // con 3 o 4 righe il blocco va alzato un poco: il centro vero della cella sta sopra a "y"
      const offsetCentratura = (righeNote.length - 1) * passo / 2 + (righeNote.length >= 3 ? 1.6 : 0);
      righeNote.forEach((rn, i) => {
        page.drawText(rn, { x: c.NOTE[0] + 3, y: y + offsetCentratura - i * passo, size: dimNote, font, color: nero });
      });
    }
  }

  const numPagineNecessarie = Math.max(1, Math.ceil(righeFlat.length / ATTIVITA_TEMPLATE.righePerPagina));

  // Il modulo base ha 3 pagine identiche: se le righe del mese ne richiedono
  // di piu', si aggiungono copie della prima (ancora vuota) fino a trascrivere
  // tutto. Le copie si fanno PRIMA di scrivere qualunque testo. Se ne basta
  // meno (anche una sola), quelle in piu' vengono tolte qui sotto.
  for (let p = ATTIVITA_TEMPLATE.numPagine; p < numPagineNecessarie; p++) {
    const [copia] = await doc.copyPages(doc, [0]);
    doc.addPage(copia);
  }

  for (let p = 0; p < numPagineNecessarie; p++) {
    const page = doc.getPage(p);
    const cp = ATTIVITA_TEMPLATE.campoPagina;
    page.drawText(String(p + 1), { x: cp.numX, y: pdfLibY(cp.top, DIM), size: DIM, font, color: nero });
    page.drawText(String(numPagineNecessarie), { x: cp.totX, y: pdfLibY(cp.top, DIM), size: DIM, font, color: nero });

    const righePagina = righeFlat.slice(p * ATTIVITA_TEMPLATE.righePerPagina, (p + 1) * ATTIVITA_TEMPLATE.righePerPagina);
    righePagina.forEach((riga, i) => scriviRiga(page, ATTIVITA_TEMPLATE.righeTop[i], riga));
  }

  for (let p = ATTIVITA_TEMPLATE.numPagine - 1; p >= numPagineNecessarie; p--) {
    doc.removePage(p);
  }

  const pdfBytes = await doc.save();
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nomeFileExportAttivita(meseAnno);
  a.click();
  URL.revokeObjectURL(url);
}

/* =========================================================
   EXPORT PDF PRESENZE (stesso modello, una riga per giornata)
   ========================================================= */

function trovaGiorniLavorativiMancanti(meseAnno, giorni) {
  const { anno, mese } = scomponiMeseAnno(meseAnno);
  const oggi = new Date();
  const eMeseCorrente = anno === oggi.getFullYear() && mese === (oggi.getMonth() + 1);
  const ultimoGiorno = eMeseCorrente ? oggi.getDate() : new Date(anno, mese, 0).getDate();

  const dateEsistenti = new Set(giorni.map(g => g.data));
  const mancanti = [];
  for (let giorno = 1; giorno <= ultimoGiorno; giorno++) {
    const dataISO = `${anno}-${String(mese).padStart(2, '0')}-${String(giorno).padStart(2, '0')}`;
    const giornoSettimana = parseDataISO(dataISO).getDay();
    if (giornoSettimana === 0 || giornoSettimana === 6) continue;
    if (!dateEsistenti.has(dataISO)) mancanti.push(dataISO);
  }
  return mancanti;
}

function nomeFileExportPresenze(meseAnno) {
  const { mese } = scomponiMeseAnno(meseAnno);
  const nomeMese = MESI_IT[mese - 1];
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : 'Dipendente non impostato';
  return `${dataOdiernaCompatta()} - Report presenze ${nomeMese} - ${cognomeNome}.pdf`;
}

function orePermessoGiorno(giorno) {
  return giorno.righe
    .filter(r => r.cliente === CLIENTE_PERMESSO)
    .reduce((tot, r) => {
      const ini = orarioPermessoAMinuti(r.orarioInizioPermesso);
      const fin = orarioPermessoAMinuti(r.orarioFinePermesso);
      return tot + (ini !== null && fin !== null && fin > ini ? (fin - ini) / 60 : 0);
    }, 0);
}

function haLavoratoIlGiorno(giorno) {
  if (giorno.tipoGiorno === 'smart') return true;
  if (giorno.tipoGiorno !== 'normale') return false;
  return giorno.righe.some(r => r.cliente && r.cliente !== CLIENTE_PERMESSO);
}

// Modulo PRESENZE a griglia (logo, MESE/ANNO, giorni 1-31 in colonna) — le
// coordinate dell'intestazione (fissa, dentro presenze_base.pdf) sono state
// misurate col rendering reale del modulo via pdfplumber, non a occhio.
const PRESENZE_TEMPLATE = {
  basePdfPath: 'templates/presenze_base.pdf',
  pageHeight: 595.303937007874,
  mese: { x: 220, top: 140.0 },
  anno: { x: 450, top: 140.0 },
  nomeDipendente: { x: 175, top: 162.5 },
  giorni: { primoCentroX: 103.35, passo: 23.435 },
  // La griglia dei giorni disegnata dall'app continua esattamente quella già
  // stampata nel modulo (stesso bordo sinistro/destro della riga DATA) — ogni
  // riga aggiunta ha tutte e 31 le caselle bordate, non solo i giorni con un
  // dato: l'utente ha chiesto esplicitamente di non "cancellare" le celle
  // vuote, solo di saltare le righe che non servono quel mese.
  bordoSinistro: 22.8,
  bordoDestro: 818.9,
  primaRigaBordoSuperiore: 218.1, // = bordo inferiore della riga DATA nel modulo
  altezzaRiga: 28,
  offsetTestoInRiga: 16, // dal bordo superiore della cella al "top" del testo (come DATA)
  margineSinistro: 26
};

// Ogni riga compare nel PDF SOLO se almeno un giorno del mese ha un valore
// (su richiesta esplicita: niente righe fisse stampate vuote). Le righe
// "checkbox" disegnano una casella ☐ su TUTTI i 31 giorni (spuntata solo dove
// vera), come nel modulo originale; le righe "numero" disegnano la cifra solo
// dove presente, senza casella. "CORSO" e "SMART" non sono piu' selezionabili
// per nuove giornate, ma restano qui per esportare correttamente eventuali
// giornate storiche gia' salvate con quei tipi. "Ore L.104" (permesso a ore,
// non giornata intera) non c'e' ancora: verra' aggiunta insieme al campo
// apposito a livello di tappa.
const RIGHE_PRESENZE_DEF = [
  { etichetta: 'PRESENTE', tipo: 'checkbox', valore: (g) => haLavoratoIlGiorno(g) },
  { etichetta: 'ORE PERMESSO', tipo: 'numero', valore: (g) => orePermessoGiorno(g) },
  { etichetta: 'FERIE', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'ferie' },
  { etichetta: 'MALATTIA', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'malattia' },
  { etichetta: 'INFORTUNIO', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'infortunio' },
  { etichetta: 'L.104', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'l104' },
  { etichetta: 'PERMESSO RETRIB. UNIVERSITÀ', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'permesso_universita' },
  { etichetta: 'ASPETTATIVA NON RETRIBUITA', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'aspettativa' },
  { etichetta: 'CORSO', tipo: 'checkbox', valore: (g) => g.tipoGiorno === 'corso' }
];

// Colore di sfondo della colonna etichette (grigio del modulo originale,
// misurato via pdfplumber sul PDF di esempio: rgb 0.686/0.671/0.671).
const GRIGIO_COLONNA_ETICHETTE = [0.6862745098, 0.6705882352, 0.6705882352];

// Divide un'etichetta su più righe in modo che ciascuna stia entro
// `larghezzaMax`, per non uscire dalla cella (a capo, non tagliata).
function suddividiTestoPerLarghezza(testo, font, dimensione, larghezzaMax) {
  const parole = testo.split(' ');
  const righe = [];
  let rigaCorrente = '';
  for (const parola of parole) {
    const prova = rigaCorrente ? rigaCorrente + ' ' + parola : parola;
    if (rigaCorrente && font.widthOfTextAtSize(prova, dimensione) > larghezzaMax) {
      righe.push(rigaCorrente);
      rigaCorrente = parola;
    } else {
      rigaCorrente = prova;
    }
  }
  if (rigaCorrente) righe.push(rigaCorrente);
  return righe;
}

function presenzePdfLibY(top, altezza) {
  return PRESENZE_TEMPLATE.pageHeight - top - altezza;
}

async function generaPdfPresenze(meseAnno) {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  const giorni = await getGiorniAttivitaDelMese(meseAnno, dipendente);
  if (giorni.length === 0) return;

  const giorniConNumero = giorni.map(g => ({ ...g, numeroGiorno: parseDataISO(g.data).getDate() }));

  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const baseBytes = await caricaBytes(PRESENZE_TEMPLATE.basePdfPath);
  const doc = await PDFDocument.load(baseBytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const nero = rgb(0, 0, 0);
  const page = doc.getPage(0);
  const DIM = 9;

  const { mese, anno } = scomponiMeseAnno(meseAnno);
  page.drawText(MESI_IT[mese - 1], { x: PRESENZE_TEMPLATE.mese.x, y: presenzePdfLibY(PRESENZE_TEMPLATE.mese.top, DIM), size: DIM, font, color: nero });
  page.drawText(String(anno), { x: PRESENZE_TEMPLATE.anno.x, y: presenzePdfLibY(PRESENZE_TEMPLATE.anno.top, DIM), size: DIM, font, color: nero });

  const cognomeNome = dipendente ? invertiNomeCognome(dipendente) : '';
  if (cognomeNome) {
    page.drawText(cognomeNome, { x: PRESENZE_TEMPLATE.nomeDipendente.x, y: presenzePdfLibY(PRESENZE_TEMPLATE.nomeDipendente.top, DIM), size: DIM, font: fontBold, color: nero });
  }

  function xGiorno(numeroGiorno) {
    return PRESENZE_TEMPLATE.giorni.primoCentroX + (numeroGiorno - 1) * PRESENZE_TEMPLATE.giorni.passo;
  }
  // Confini di colonna (32 linee per 31 celle): n=1 è il bordo sinistro del
  // giorno 1, n=32 il bordo destro del giorno 31 — stessa griglia già
  // stampata staticamente sotto la riga DATA nel modulo.
  function xBordoGiorno(n) {
    return PRESENZE_TEMPLATE.giorni.primoCentroX - PRESENZE_TEMPLATE.giorni.passo / 2 + (n - 1) * PRESENZE_TEMPLATE.giorni.passo;
  }

  const xInizioGiorni = xBordoGiorno(1); // confine tra colonna etichette e giorno 1
  const larghezzaColonnaEtichette = xInizioGiorni - PRESENZE_TEMPLATE.bordoSinistro;
  const dimEtichetta = 7;
  const interlineaEtichetta = dimEtichetta + 2;
  const paddingEtichetta = 3;

  let numRigheDisegnate = 0;
  for (const def of RIGHE_PRESENZE_DEF) {
    const valoriDelMese = giorniConNumero
      .map(g => ({ numeroGiorno: g.numeroGiorno, valore: def.valore(g) }))
      .filter(v => v.valore === true || (typeof v.valore === 'number' && v.valore > 0));
    if (valoriDelMese.length === 0) continue; // nessun giorno di questo tipo: riga saltata
    const mappaValori = new Map(valoriDelMese.map(v => [v.numeroGiorno, v.valore]));

    const cellaTop = PRESENZE_TEMPLATE.primaRigaBordoSuperiore + numRigheDisegnate * PRESENZE_TEMPLATE.altezzaRiga;
    const cellaBottom = cellaTop + PRESENZE_TEMPLATE.altezzaRiga;
    const yBordoSup = presenzePdfLibY(cellaTop, 0);
    const yBordoInf = presenzePdfLibY(cellaBottom, 0);
    const yCentroRiga = presenzePdfLibY(cellaTop + PRESENZE_TEMPLATE.altezzaRiga / 2, 0);
    const y = presenzePdfLibY(cellaTop + PRESENZE_TEMPLATE.offsetTestoInRiga, DIM);

    // Sfondo grigio della colonna etichette (come nel modulo originale),
    // disegnato PRIMA della griglia/testo così restano sopra.
    page.drawRectangle({
      x: PRESENZE_TEMPLATE.bordoSinistro, y: yBordoInf,
      width: larghezzaColonnaEtichette, height: PRESENZE_TEMPLATE.altezzaRiga,
      color: rgb(...GRIGIO_COLONNA_ETICHETTE)
    });

    // Riga intera con tutte le caselle bordate (come nel modulo), non solo i
    // giorni con un dato: bordo esterno + una linea verticale per ogni
    // confine di colonna, da 1 a 31.
    page.drawLine({ start: { x: PRESENZE_TEMPLATE.bordoSinistro, y: yBordoSup }, end: { x: PRESENZE_TEMPLATE.bordoDestro, y: yBordoSup }, thickness: 0.6, color: nero });
    page.drawLine({ start: { x: PRESENZE_TEMPLATE.bordoSinistro, y: yBordoInf }, end: { x: PRESENZE_TEMPLATE.bordoDestro, y: yBordoInf }, thickness: 0.6, color: nero });
    page.drawLine({ start: { x: PRESENZE_TEMPLATE.bordoSinistro, y: yBordoSup }, end: { x: PRESENZE_TEMPLATE.bordoSinistro, y: yBordoInf }, thickness: 0.6, color: nero });
    page.drawLine({ start: { x: PRESENZE_TEMPLATE.bordoDestro, y: yBordoSup }, end: { x: PRESENZE_TEMPLATE.bordoDestro, y: yBordoInf }, thickness: 0.6, color: nero });
    for (let n = 1; n <= 32; n++) {
      page.drawLine({ start: { x: xBordoGiorno(n), y: yBordoSup }, end: { x: xBordoGiorno(n), y: yBordoInf }, thickness: 0.4, color: nero });
    }

    // Etichetta: testo a capo (non esce mai dalla cella) e centrato in
    // verticale nella riga, non ancorato al bordo superiore.
    const righeEtichetta = suddividiTestoPerLarghezza(def.etichetta, fontBold, dimEtichetta, larghezzaColonnaEtichette - paddingEtichetta * 2);
    const altezzaBloccoEtichetta = righeEtichetta.length * interlineaEtichetta;
    const topBloccoEtichetta = cellaTop + (PRESENZE_TEMPLATE.altezzaRiga - altezzaBloccoEtichetta) / 2;
    righeEtichetta.forEach((riga, i) => {
      const larghezzaRiga = fontBold.widthOfTextAtSize(riga, dimEtichetta);
      const xRiga = PRESENZE_TEMPLATE.bordoSinistro + (larghezzaColonnaEtichette - larghezzaRiga) / 2;
      const topRiga = topBloccoEtichetta + i * interlineaEtichetta;
      page.drawText(riga, { x: xRiga, y: presenzePdfLibY(topRiga, dimEtichetta), size: dimEtichetta, font: fontBold, color: nero });
    });

    if (def.tipo === 'checkbox') {
      // Una casella ☐ su tutti i 31 giorni (spuntata solo dove vera), come
      // nel modulo originale — non solo sui giorni con un dato.
      const lato = 6.5, meta = lato / 2;
      for (let numeroGiorno = 1; numeroGiorno <= 31; numeroGiorno++) {
        const cx = xGiorno(numeroGiorno);
        page.drawRectangle({ x: cx - meta, y: yCentroRiga - meta, width: lato, height: lato, borderColor: nero, borderWidth: 0.6 });
        if (mappaValori.get(numeroGiorno) === true) {
          page.drawLine({ start: { x: cx - meta + 1.2, y: yCentroRiga + 0.3 }, end: { x: cx - 0.6, y: yCentroRiga - meta + 1.3 }, thickness: 1, color: nero });
          page.drawLine({ start: { x: cx - 0.6, y: yCentroRiga - meta + 1.3 }, end: { x: cx + meta - 1, y: yCentroRiga + meta - 1 }, thickness: 1, color: nero });
        }
      }
    } else {
      for (const [numeroGiorno, valore] of mappaValori) {
        const cx = xGiorno(numeroGiorno);
        const testo = String(valore);
        const larghezzaTesto = font.widthOfTextAtSize(testo, DIM - 1);
        page.drawText(testo, { x: cx - larghezzaTesto / 2, y, size: DIM - 1, font, color: nero });
      }
    }
    numRigheDisegnate++;
  }

  const topFirma = PRESENZE_TEMPLATE.primaRigaBordoSuperiore + numRigheDisegnate * PRESENZE_TEMPLATE.altezzaRiga + 20;
  const testoFirma = 'Firma ';
  page.drawText(testoFirma, { x: PRESENZE_TEMPLATE.margineSinistro, y: presenzePdfLibY(topFirma, DIM), size: DIM, font, color: nero });
  page.drawLine({
    start: { x: PRESENZE_TEMPLATE.margineSinistro + font.widthOfTextAtSize(testoFirma, DIM), y: presenzePdfLibY(topFirma, DIM) },
    end: { x: PRESENZE_TEMPLATE.margineSinistro + 260, y: presenzePdfLibY(topFirma, DIM) },
    thickness: 0.7, color: nero
  });

  const firmaBlob = await getFirma(dipendente);
  if (firmaBlob) {
    const firmaBytes = await firmaBlob.arrayBuffer();
    const firmaImg = await doc.embedPng(firmaBytes);
    const larghezzaFirma = 90, altezzaFirma = 34;
    page.drawImage(firmaImg, {
      x: PRESENZE_TEMPLATE.margineSinistro + font.widthOfTextAtSize(testoFirma, DIM) + 10,
      y: presenzePdfLibY(topFirma - 3, altezzaFirma),
      width: larghezzaFirma,
      height: altezzaFirma
    });
  }

  const pdfBytes = await doc.save();
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nomeFileExportPresenze(meseAnno);
  a.click();
  URL.revokeObjectURL(url);
}

/* =========================================================
   FORM NUOVA SPESA
   ========================================================= */

async function aggiornaListaEsercenti() {
  const tutte = await getTutteLeSpese();
  const nomi = [...new Set(tutte.map(s => s.esercente).filter(Boolean))].sort();
  stato.esercentiConosciuti = nomi;
  el.listaEsercenti.innerHTML = '';
  for (const nome of nomi) {
    const option = document.createElement('option');
    option.value = nome;
    el.listaEsercenti.appendChild(option);
  }
}

async function onEsercenteChange() {
  const nome = el.inputSpesaEsercente.value.trim();
  if (!nome) return;
  const ultima = await getUltimaSpesaPerEsercente(nome);
  if (ultima) {
    el.inputSpesaLuogo.value = ultima.luogo || '';
    el.inputSpesaDescrizione.value = ultima.descrizione || '';
  }
}

function contenitoreValidazione(campo) {
  return campo.closest('fieldset') || campo;
}

function evidenziaCampoNonValido(campo) {
  contenitoreValidazione(campo).classList.add('campo-errore');
}

function pulisciEvidenziazioneForm(form) {
  form.querySelectorAll('.campo-errore').forEach(c => c.classList.remove('campo-errore'));
}

async function apriFormSpesa(origine = 'rimborso', spesaEsistente = null) {
  stato.formSpesaOrigine = origine;
  stato.spesaInModifica = spesaEsistente;
  el.formSpesa.reset();
  pulisciEvidenziazioneForm(el.formSpesa);
  aggiornaVisibilitaSpesePersonali();

  el.titoloSpesaForm.textContent = spesaEsistente ? 'Modifica spesa' : 'Nuova spesa';
  el.btnSalvaSpesa.textContent = spesaEsistente ? 'Salva modifiche' : 'Salva spesa';

  if (spesaEsistente) {
    stato.fotoSpesaCorrente = spesaEsistente.immagine || null;
    el.inputSpesaData.value = spesaEsistente.data;
    el.inputSpesaEsercente.value = spesaEsistente.esercente || '';
    el.inputSpesaLuogo.value = spesaEsistente.luogo || '';
    el.inputSpesaDescrizione.value = spesaEsistente.descrizione || '';
    el.inputSpesaImporto.value = spesaEsistente.importo || '';
    el.inputSpesaNote.value = spesaEsistente.note || '';
    if (spesaEsistente.giustificativo) {
      const r = document.querySelector(`input[name="giustificativo"][value="${spesaEsistente.giustificativo}"]`);
      if (r) r.checked = true;
    }
    if (spesaEsistente.pagamento) {
      const r = document.querySelector(`input[name="pagamento"][value="${spesaEsistente.pagamento}"]`);
      if (r) r.checked = true;
    }
    impostaCategoriaSpesa(spesaEsistente.categoria);
  } else {
    stato.fotoSpesaCorrente = null;
    el.inputSpesaData.value = dataISOCorrente();
    impostaCategoriaSpesa('generico');
  }
  aggiornaAnteprimaFotoSpesa();

  await aggiornaListaEsercenti();
  el.viewRimborso.classList.add('hidden');
  el.viewSpesaForm.classList.remove('hidden');
}

function chiudiFormSpesa() {
  stato.spesaInModifica = null;
  stato.fotoSpesaCorrente = null;
  el.viewSpesaForm.classList.add('hidden');
  el.viewRimborso.classList.remove('hidden');
}

async function salvaFormSpesa(e) {
  e.preventDefault();

  pulisciEvidenziazioneForm(el.formSpesa);

  const giustificativoEl = el.formSpesa.querySelector('input[name="giustificativo"]:checked');
  const pagamentoEl = el.formSpesa.querySelector('input[name="pagamento"]:checked');
  const categoriaEl = el.formSpesa.querySelector('input[name="categoria-spesa"]:checked');

  const campiMancanti = [];
  if (!el.inputSpesaData.value) {
    evidenziaCampoNonValido(el.inputSpesaData);
    campiMancanti.push('Data');
  }
  if (!el.inputSpesaEsercente.value.trim()) {
    evidenziaCampoNonValido(el.inputSpesaEsercente);
    campiMancanti.push('Esercente');
  }
  if (!giustificativoEl) {
    evidenziaCampoNonValido(el.formSpesa.querySelector('input[name="giustificativo"]'));
    campiMancanti.push('Giustificativo (Fattura/Scontrino)');
  }
  if (!pagamentoEl) {
    evidenziaCampoNonValido(el.formSpesa.querySelector('input[name="pagamento"]'));
    campiMancanti.push('Modalità di pagamento');
  }
  if (!el.inputSpesaImporto.value || Number.isNaN(parseFloat(el.inputSpesaImporto.value))) {
    evidenziaCampoNonValido(el.inputSpesaImporto);
    campiMancanti.push('Importo');
  }

  if (campiMancanti.length > 0) {
    el.statoScattaRimborso.classList.remove('hidden');
    el.statoScattaRimborso.textContent = `⚠ Completa i campi evidenziati prima di salvare: ${campiMancanti.join(', ')}.`;
    el.formSpesa.querySelector('.campo-errore').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const spesa = {
    meseAnno: stato.spesaInModifica ? stato.spesaInModifica.meseAnno : stato.meseAttivoRimborso,
    data: el.inputSpesaData.value,
    esercente: el.inputSpesaEsercente.value.trim(),
    luogo: el.inputSpesaLuogo.value.trim(),
    descrizione: el.inputSpesaDescrizione.value.trim(),
    giustificativo: giustificativoEl.value,
    pagamento: pagamentoEl.value,
    importo: Math.round(parseFloat(el.inputSpesaImporto.value) * 100) / 100,
    note: el.inputSpesaNote.value.trim(),
    categoria: categoriaEl ? categoriaEl.value : null,
    immagine: stato.fotoSpesaCorrente || null,
    provenienza: stato.spesaInModifica ? (stato.spesaInModifica.provenienza || null) : null,
    creatoIl: stato.spesaInModifica ? stato.spesaInModifica.creatoIl : new Date().toISOString(),
    syncId: stato.spesaInModifica ? (stato.spesaInModifica.syncId || crypto.randomUUID()) : crypto.randomUUID(),
    syncStato: 'in_attesa'
  };

  if (stato.spesaInModifica) {
    spesa.id = stato.spesaInModifica.id;
    await aggiornaSpesa(spesa);
  } else {
    // salvaSpesa (store.add) genera l'id ma non lo scrive sull'oggetto in
    // memoria: senza recuperarlo qui, la sincronizzazione in background che
    // segue userebbe aggiornaSpesa (store.put) su un oggetto senza id, e
    // IndexedDB creerebbe una SECONDA riga invece di aggiornare la prima —
    // bug reale, trovato testando a fondo prima del push.
    spesa.id = await salvaSpesa(spesa);
  }
  chiudiFormSpesa();
  await aggiornaRimborso();
  sincronizzaSpesa(spesa); // in background, non blocca il salvataggio
}

el.btnTornaHubRimborso.addEventListener('click', tornaAllHubDaRimborso);
el.btnPrevMonthRimborso.addEventListener('click', () => cambiaMeseRimborso(-1));
el.btnNextMonthRimborso.addEventListener('click', () => cambiaMeseRimborso(1));
el.btnReopenMonthRimborso.addEventListener('click', riapriMeseRimborso);
el.btnCloseMonthRimborso.addEventListener('click', chiudiMeseRimborso);
el.btnExportRimborso.addEventListener('click', eseguiConGestioneErrori(() => generaPdfRimborso(stato.meseAttivoRimborso), 'Esporta PDF Rimborso'));
el.btnExportScontriniGenerico.addEventListener('click', eseguiConGestioneErrori(() => esportaScontriniDaSpese('generico', stato.meseAttivoRimborso), 'Esporta scontrini generico'));
el.btnExportScontriniGasolio.addEventListener('click', eseguiConGestioneErrori(() => esportaScontriniDaSpese('gasolio', stato.meseAttivoRimborso), 'Esporta scontrini gasolio'));
el.btnExportScontriniPersonale.addEventListener('click', eseguiConGestioneErrori(() => esportaScontriniDaSpese('personale', stato.meseAttivoRimborso), 'Esporta scontrini personali'));
el.btnCaricaFirma.addEventListener('click', () => el.inputFirmaUpload.click());
el.inputFirmaUpload.addEventListener('change', async () => {
  const file = el.inputFirmaUpload.files[0];
  if (file) await gestisciCaricamentoFirma(file);
  el.inputFirmaUpload.value = '';
});
el.btnEliminaFirma.addEventListener('click', async () => {
  const dipendente = localStorage.getItem('dipendenteAttivo');
  if (!dipendente) return;
  const conferma = await chiediConferma(`Eliminare la firma salvata per ${dipendente}?`);
  if (!conferma) return;
  await eliminaFirma(dipendente);
  await aggiornaStatoFirma();
});
el.btnAddSpesa.addEventListener('click', () => apriFormSpesa('rimborso'));
el.btnSpesaFormAnnulla.addEventListener('click', chiudiFormSpesa);
el.btnScattaRimborso.addEventListener('click', () => apriFotocameraSpesaAI());
el.inputSpesaEsercente.addEventListener('change', onEsercenteChange);
el.formSpesa.addEventListener('submit', salvaFormSpesa);
el.formSpesa.addEventListener('input', (e) => contenitoreValidazione(e.target).classList.remove('campo-errore'));
el.formSpesa.addEventListener('change', (e) => contenitoreValidazione(e.target).classList.remove('campo-errore'));

/* =========================================================
   BACKUP COMPLETO (esporta/ripristina tutti i dati)
   ========================================================= */

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(dataUrl) {
  const [meta, base64] = dataUrl.split(',');
  const mime = meta.match(/:(.*?);/)[1];
  const bin = atob(base64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

async function getTutteLeFirme() {
  const { store } = await txStore(STORE_FIRME, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTuttiGliStatiMesi() {
  const { store } = await txStore(STORE_STATO_MESI, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTuttiGliStatiMesiRimborso() {
  const { store } = await txStore(STORE_STATO_MESI_RIMBORSO, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTutteLeRicevute() {
  const { store } = await txStore(STORE_RICEVUTE, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTutteLeAnagraficheAttivita() {
  const { store } = await txStore(STORE_ANAGRAFICA_ATTIVITA, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTuttiIGiorniAttivitaCompleto() {
  const { store } = await txStore(STORE_ATTIVITA_GIORNI, 'readonly');
  return reqAsPromise(store.getAll());
}

async function getTuttiGliStatiMesiAttivita() {
  const { store } = await txStore(STORE_STATO_MESI_ATTIVITA, 'readonly');
  return reqAsPromise(store.getAll());
}

async function esportaBackupCompleto() {
  const [ricevute, statoMesi, spese, statoMesiRimborso, firme, anagraficheAttivita, giorniAttivita, statoMesiAttivita] = await Promise.all([
    getTutteLeRicevute(),
    getTuttiGliStatiMesi(),
    getTutteLeSpese(),
    getTuttiGliStatiMesiRimborso(),
    getTutteLeFirme(),
    getTutteLeAnagraficheAttivita(),
    getTuttiIGiorniAttivitaCompleto(),
    getTuttiGliStatiMesiAttivita()
  ]);

  const ricevuteSerializzate = await Promise.all(
    ricevute.map(async (r) => ({ ...r, immagine: await blobToBase64(r.immagine) }))
  );
  const firmeSerializzate = await Promise.all(
    firme.map(async (f) => ({ ...f, immagine: await blobToBase64(f.immagine) }))
  );
  // Un Blob non sopravvive a JSON.stringify (diventa "{}"): le spese con foto
  // allegata vanno convertite in base64 esattamente come ricevute e firme,
  // altrimenti la foto viene silenziosamente persa ad ogni backup/ripristino.
  const speseSerializzate = await Promise.all(
    spese.map(async (s) => ({ ...s, immagine: s.immagine ? await blobToBase64(s.immagine) : null }))
  );

  const backup = {
    versione: 1,
    esportatoIl: new Date().toISOString(),
    dipendenteAttivo: localStorage.getItem('dipendenteAttivo') || null,
    ricevute: ricevuteSerializzate,
    statoMesi,
    spese: speseSerializzate,
    statoMesiRimborso,
    firme: firmeSerializzate,
    anagraficheAttivita,
    giorniAttivita,
    statoMesiAttivita
  };

  const json = JSON.stringify(backup);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backup_gestionale_lb_${dataOdiernaCompatta()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function scriviRecordConId(storeName, record) {
  const { store } = await txStore(storeName, 'readwrite');
  return reqAsPromise(store.put(record));
}

async function importaBackupCompleto(file) {
  const testo = await file.text();
  await ripristinaDaTesto(testo);
}

async function ripristinaDaTesto(testo) {
  let backup;
  try {
    backup = JSON.parse(testo);
  } catch (err) {
    alert('File di backup non valido o corrotto.');
    return;
  }

  if (!backup || backup.versione !== 1) {
    alert('File di backup non riconosciuto.');
    return;
  }

  const nRicevute = backup.ricevute?.length || 0;
  const nSpese = backup.spese?.length || 0;
  const nFirme = backup.firme?.length || 0;
  const nGiorniAttivita = backup.giorniAttivita?.length || 0;
  const dataEsportazione = backup.esportatoIl
    ? new Date(backup.esportatoIl).toLocaleString('it-IT')
    : 'data sconosciuta';

  const conferma = await chiediConferma(
    `Ripristinare questo backup (esportato il ${dataEsportazione})? Contiene ${nRicevute} scontrini, ${nSpese} spese, ${nGiorniAttivita} giornate attività e ${nFirme} firme. I dati con lo stesso ID verranno sovrascritti, il resto resta invariato.`
  );
  if (!conferma) return;

  for (const r of backup.ricevute || []) {
    await scriviRecordConId(STORE_RICEVUTE, { ...r, immagine: base64ToBlob(r.immagine) });
  }
  for (const s of backup.statoMesi || []) {
    await scriviRecordConId(STORE_STATO_MESI, s);
  }
  for (const s of backup.spese || []) {
    await scriviRecordConId(STORE_SPESE, { ...s, immagine: s.immagine ? base64ToBlob(s.immagine) : null });
  }
  for (const s of backup.statoMesiRimborso || []) {
    await scriviRecordConId(STORE_STATO_MESI_RIMBORSO, s);
  }
  for (const f of backup.firme || []) {
    await scriviRecordConId(STORE_FIRME, { ...f, immagine: base64ToBlob(f.immagine) });
  }
  for (const a of backup.anagraficheAttivita || []) {
    await scriviRecordConId(STORE_ANAGRAFICA_ATTIVITA, a);
  }
  for (const g of backup.giorniAttivita || []) {
    await scriviRecordConId(STORE_ATTIVITA_GIORNI, g);
  }
  for (const s of backup.statoMesiAttivita || []) {
    await scriviRecordConId(STORE_STATO_MESI_ATTIVITA, s);
  }
  if (backup.dipendenteAttivo) {
    localStorage.setItem('dipendenteAttivo', backup.dipendenteAttivo);
    inizializzaDipendente();
  }

  alert('Ripristino completato.');
  stato.meseAttivoRimborso = await determinaMeseAttivoRimborsoIniziale();
  stato.meseAttivoAttivita = await determinaMeseAttivoAttivitaIniziale(localStorage.getItem('dipendenteAttivo'));
}

el.btnEsportaBackup.addEventListener('click', esportaBackupCompleto);
el.btnImportaBackup.addEventListener('click', () => el.inputImportaBackup.click());
el.inputImportaBackup.addEventListener('change', async () => {
  const file = el.inputImportaBackup.files[0];
  if (file) await importaBackupCompleto(file);
  el.inputImportaBackup.value = '';
});
el.btnSyncIn.addEventListener('click', eseguiConGestioneErrori(sincronizzaInEntrata, 'Sincronizza in entrata'));
el.btnSyncOut.addEventListener('click', eseguiConGestioneErrori(sincronizzaInUscita, 'Sincronizza in uscita'));

/* =========================================================
   AVVIO APP
   ========================================================= */

async function avvia() {
  inizializzaDipendente();
  stato.meseAttivoRimborso = await determinaMeseAttivoRimborsoIniziale();
  stato.meseAttivoAttivita = await determinaMeseAttivoAttivitaIniziale(localStorage.getItem('dipendenteAttivo'));

  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }

  sincronizzaSpesePendenti(); // in background, non ritarda l'avvio
  sincronizzaEliminazioniPendenti();
}

avvia();

setTimeout(() => {
  el.splashScreen.classList.add('splash-nascosto');
  setTimeout(() => el.splashScreen.classList.add('hidden'), 400);
}, 2500);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('service-worker.js', { updateViaCache: 'none' }).then((registrazione) => {
      // Su Android l'app spesso "riprende" dallo sfondo senza un vero reload, quindi
      // il browser non controlla mai da solo se c'è una versione più recente: lo
      // forziamo noi ogni volta che l'app si apre o torna in primo piano.
      registrazione.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          registrazione.update().catch(() => {});
        }
      });
    }).catch(err => {
      console.warn('Registrazione service worker fallita:', err);
    });

    // Appena una versione più recente prende il controllo della pagina, ricarica
    // in automatico: senza questo, la nuova versione resta scaricata e pronta ma
    // invisibile finché non si chiude e riapre l'app manualmente.
    let ricaricatoPerAggiornamento = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (ricaricatoPerAggiornamento) return;
      ricaricatoPerAggiornamento = true;
      window.location.reload();
    });
  });
}

// Scelta Backup / Ripristina (telefono o cloud) dalla schermata iniziale (v2.11.0).
(function () {
  const foglio = document.getElementById('scelta-backup');
  const titolo = document.getElementById('scelta-titolo');
  const testi = {
    backup: ['Backup', 'Sul telefono<small>Un file salvato nel telefono</small>', 'Nel cloud<small>Copia online, la ritrovi da ogni telefono</small>'],
    ripristina: ['Ripristina', 'Dal telefono<small>Scegli il file di backup</small>', 'Dal cloud<small>Riprende l\'ultima copia online</small>']
  };
  const tasti = {
    backup: { telefono: 'btn-esporta-backup', cloud: 'btn-sync-out' },
    ripristina: { telefono: 'btn-importa-backup', cloud: 'btn-sync-in' }
  };
  let modo = 'backup';
  function apri(m) {
    modo = m;
    titolo.textContent = testi[m][0];
    document.getElementById('scelta-telefono').innerHTML = testi[m][1];
    document.getElementById('scelta-cloud').innerHTML = testi[m][2];
    foglio.classList.remove('hidden');
  }
  function chiudi() { foglio.classList.add('hidden'); }
  document.getElementById('btn-backup-unico').addEventListener('click', () => apri('backup'));
  document.getElementById('btn-ripristina-unico').addEventListener('click', () => apri('ripristina'));
  document.getElementById('scelta-annulla').addEventListener('click', chiudi);
  foglio.addEventListener('click', (e) => { if (e.target === foglio) chiudi(); });
  foglio.querySelectorAll('[data-dove]').forEach((b) => b.addEventListener('click', () => {
    chiudi();
    document.getElementById(tasti[modo][b.dataset.dove]).click();
  }));
})();
