const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const pdfParse = require('pdf-parse/lib/pdf-parse.js'); // PDF → text (Schüco-ordrar)

const app = express();
app.set('trust proxy', 1);
// WBZ-simuleringen (Träfräs) före express.json och HTTPS-redirecten: proxyn skickar kroppen orörd vidare.
// Funktionen står under "WBZ-SIMULERINGEN" längre ner. /UterumLager/wbz = samma sak lokalt utan nginx.
app.use(['/wbz', '/UterumLager/wbz'], (req, res, next) => wbzMellanled(req, res, next));
// 200mb: base64-kodade PDF-dokument från ASE60, samt batch-beredningen som
// skickar upp flera färdiga kunddokument (~4mb styck med inbäddade CAD-bilder)
// i ETT anrop till /api/beredning/zip.
app.use(express.json({ limit: '200mb' }));

// Intern endpoint BEFORE redirect middleware — anropas av ASE60 server-till-server via localhost
// Placeras här så att HTTP-anrop från localhost inte omdirigeras till HTTPS
const _ECW_DIR_EARLY = path.join(__dirname, 'data', 'ecw');
const _ECW_INDEX_EARLY = path.join(__dirname, 'data', 'ecw.json');
const _readJSONEarly = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const _writeJSONEarly = (f, d) => fs.writeFileSync(f, JSON.stringify(d, null, 2));
/**
 * Halller fil-registren rena. Varje export sparade en NY post for samma filnamn,
 * sa en enda kund kunde samla hundratals kopior (Ferdi Kilic: 240 poster av
 * fyra filnamn). Nar det globala taket pa 500 slog i foll ANDRA kunders
 * aktuella maskinfiler ut — Ahlstrands korningar listade fyra filer var men
 * bara en fanns kvar pa kortet.
 *
 * Nu behalls BARA den senaste versionen per projekt OCH filnamn. Aldre kopior
 * tas bort fran disken, och det globala taket ar en nodutgang i stallet for
 * vardagsmat. En exporterad fil ar alltid ateskapbar — det ar den aktuella som
 * ska ligga pa kundkortet, inte en hog gamla revisioner.
 */
const BEHALL_PER_FIL = 1;   // bara senaste versionen av varje fil

/**
 * Filnamn → identitet. Konfiguratorns dokument bar en tidsstampel i namnet
 * ("trakonstruktion-2026-08-20T11-59-28.html"), sa varje export blev ett NYTT
 * filnamn och regeln "behall senaste per filnamn" bet aldrig — 237 PDF-poster
 * dar de flesta ar samma tre dokument om och om igen. Stampeln raknas darfor
 * inte som en del av namnet.
 */
function filnamnsNyckel(filename) {
  return String(filename || '')
    .replace(/[-_]\d{4}-\d{2}-\d{2}T[\d-]{6,}(?=\.[A-Za-z0-9]+$|$)/, '')
    .toLowerCase();
}
function beskarRegister(index, projectId, filename) {
  const sammaFil = index
    .map((rad, i) => ({ rad, i }))
    .filter(({ rad }) => rad.projectId === projectId && filnamnsNyckel(rad.filename) === filnamnsNyckel(filename))
    .sort((a, b) => String(b.rad.skapad).localeCompare(String(a.rad.skapad)));
  const attSlanga = new Set(sammaFil.slice(BEHALL_PER_FIL).map(({ i }) => i));
  for (const i of attSlanga) {
    try { if (index[i].filePath && fs.existsSync(index[i].filePath)) fs.rmSync(index[i].filePath, { force: true }); } catch {}
  }
  for (let i = index.length - 1; i >= 0; i--) if (attSlanga.has(i)) index.splice(i, 1);
  if (index.length > 3000) index.splice(0, index.length - 3000);
  return index;
}

/**
 * Engangsstadning vid start: registren har redan vuxit sig fulla (453 av 500
 * ECW-poster, varav 240 pa EN kund) och det ar darfor andra kunders filer
 * saknas. Trimma till samma regel som ovan. Filerna pa disken lamnas kvar —
 * bara registerraderna tas bort, sa inget gar forlorat om regeln behover andras.
 */
function stadaRegisterVidStart() {
  const register = [
    ['ECW', _ECW_INDEX_EARLY],
    ['PDF', _PDF_INDEX_EARLY],
    ['BTL', _BTL_INDEX_EARLY],
    ['STEP', _STEP_INDEX_EARLY],
  ];
  for (const [namn, fil] of register) {
    try {
      if (!fs.existsSync(fil)) continue;
      const index = _readJSONEarly(fil, []);
      const behall = new Map();
      for (const rad of index) {
        const nyckel = `${rad.projectId}|${filnamnsNyckel(rad.filename)}`;
        const lista = behall.get(nyckel) || [];
        lista.push(rad);
        behall.set(nyckel, lista);
      }
      const kvar = [];
      const bort = [];
      for (const lista of behall.values()) {
        lista.sort((a, b) => String(b.skapad).localeCompare(String(a.skapad)));
        kvar.push(...lista.slice(0, BEHALL_PER_FIL));
        bort.push(...lista.slice(BEHALL_PER_FIL));
      }
      kvar.sort((a, b) => String(a.skapad).localeCompare(String(b.skapad)));
      if (kvar.length !== index.length) {
        _writeJSONEarly(fil, kvar);
        // Registerraden ar borta, sa filen gar anda inte att na langre.
        let frigjort = 0;
        for (const rad of bort) {
          try {
            if (rad.filePath && fs.existsSync(rad.filePath)) {
              frigjort += fs.statSync(rad.filePath).size;
              fs.rmSync(rad.filePath, { force: true });
            }
          } catch { /* filen kan redan vara borta */ }
        }
        console.log(`${namn}-registret stadat: ${index.length} → ${kvar.length} poster`
          + `, ${bort.length} gamla filer borttagna (${(frigjort / 1048576).toFixed(1)} MB)`);
      }
    } catch (e) {
      console.warn(`Kunde inte stada ${namn}-registret:`, e.message);
    }
  }
}
app.post('/api/ecw-filer/intern', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, projectName, filename, ecwBase64 } = req.body;
  if (!projectId || !ecwBase64) return res.status(400).json({ error: 'Saknar data' });
  if (!fs.existsSync(_ECW_DIR_EARLY)) fs.mkdirSync(_ECW_DIR_EARLY, { recursive: true });
  const safeId = String(projectId).replace(/[^a-z0-9_-]/gi, '_');
  const projDir = path.join(_ECW_DIR_EARLY, safeId);
  if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
  const ts = Date.now();
  const safeFilename = String(filename || 'CNCDATA.ECW').replace(/[^a-z0-9._-]/gi, '_');
  const filePath = path.join(projDir, `${ts}_${safeFilename}`);
  fs.writeFileSync(filePath, Buffer.from(ecwBase64, 'base64'));
  if (!fs.existsSync(_ECW_INDEX_EARLY)) _writeJSONEarly(_ECW_INDEX_EARLY, []);
  const index = _readJSONEarly(_ECW_INDEX_EARLY, []);
  index.push({ id: ts.toString(), projectId, projectName: projectName || projectId, filename: safeFilename, filePath, skapad: new Date().toISOString() });

  beskarRegister(index, projectId, safeFilename);
  _writeJSONEarly(_ECW_INDEX_EARLY, index);
  res.json({ ok: true });
});
// ASE60-generatorn stryker en INAKTUELL fil fran kundkortet: den nastade
// ytterkarmen (487850A_..._NEST_*.ECW) nar en ny export inte gav nagon NEST-fil
// (varning/utan sagkap) — annars ligger den gamla NEST-filen med gamla matt
// kvar bredvid den nya vanliga filen, och U-synken speglar den.
// Även AWS 70.HI-filerna (glaskilar/fasta partier, *_AWS70HI_*.ECW): sedan
// 2026-10-22 en fil per profil döpt som skjutpartiernas, och den gamla
// gemensamma 358170A_AWS70HI_GLASKIL.ECW ska bort när de nya kommer.
const ECW_STRYKBAR = /_NEST(?:[_.]|$)|_AWS70HI_/i;
app.post('/api/ecw-filer/intern/ta-bort', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, filenames } = req.body || {};
  // Bara NEST- och AWS 70.HI-filer kan strykas den här vägen — inget annat på kundkortet.
  const nest = Array.isArray(filenames) ? filenames.map(String).filter((f) => ECW_STRYKBAR.test(f)) : [];
  if (!projectId || nest.length === 0) return res.status(400).json({ error: 'Saknar data' });
  const nycklar = new Set(nest.map((f) => filnamnsNyckel(f.replace(/[^a-z0-9._-]/gi, '_'))));
  const index = _readJSONEarly(_ECW_INDEX_EARLY, []);
  const kvar = [];
  let borttagna = 0;
  for (const rad of index) {
    if (rad.projectId === projectId && ECW_STRYKBAR.test(rad.filename || '') && nycklar.has(filnamnsNyckel(rad.filename))) {
      try { if (rad.filePath && fs.existsSync(rad.filePath)) fs.rmSync(rad.filePath, { force: true }); } catch {}
      borttagna++;
    } else {
      kvar.push(rad);
    }
  }
  if (borttagna > 0) _writeJSONEarly(_ECW_INDEX_EARLY, kvar);
  res.json({ ok: true, borttagna });
});

// PDF-dokument (ritningar/beredning från ASE60 och Uterum-Konfiguratorn) per
// kund/projekt. Två format tas emot:
//   htmlBase64 → sparas som .html (öppnas i flik, skrivs ut till PDF där)
//   pdfBase64  → sparas som .pdf  (riktig vektor-PDF, t.ex. uterummets 2D-vyer)
// /visa sätter Content-Type efter filändelsen.
const _PDF_DIR_EARLY = path.join(__dirname, 'data', 'pdf');
const _PDF_INDEX_EARLY = path.join(__dirname, 'data', 'pdf.json');
app.post('/api/pdf-filer/intern', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, projectName, filename, htmlBase64, pdfBase64 } = req.body;
  if (!projectId || (!htmlBase64 && !pdfBase64)) return res.status(400).json({ error: 'Saknar data' });
  const safeId = String(projectId).replace(/[^a-z0-9_-]/gi, '_');
  const projDir = path.join(_PDF_DIR_EARLY, safeId);
  if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
  const ts = Date.now();
  const ext = pdfBase64 ? '.pdf' : '.html';
  const safeFilename = String(filename || (pdfBase64 ? 'ritning.pdf' : 'ritning.html'))
    .replace(/[^a-z0-9._åäöÅÄÖ -]/gi, '_')
    .replace(/\.(pdf|html)$/i, '');
  const filePath = path.join(projDir, `${ts}_${safeFilename}${ext}`);
  fs.writeFileSync(filePath, Buffer.from(pdfBase64 || htmlBase64, 'base64'));
  if (!fs.existsSync(_PDF_INDEX_EARLY)) _writeJSONEarly(_PDF_INDEX_EARLY, []);
  const index = _readJSONEarly(_PDF_INDEX_EARLY, []);
  index.push({ id: ts.toString(), projectId, projectName: projectName || projectId, filename: safeFilename + ext, filePath, skapad: new Date().toISOString() });
  beskarRegister(index, projectId, safeFilename + ext);
  _writeJSONEarly(_PDF_INDEX_EARLY, index);
  res.json({ ok: true });
});

// ASE60-generatorn stryker en INAKTUELL AWS 70.HI-beredning från kundkortet
// (2026-10-22): gamla "<kund>_GLASKIL" och den egna "<kund>_AWS70HI" när
// beredningen i stället ligger i projektets FLIP_SAW-pdf. Bara de namnen.
const PDF_STRYKBAR = /_(GLASKIL|AWS70HI)$/i;
app.post('/api/pdf-filer/intern/ta-bort', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, filenames } = req.body || {};
  const bas = (f) => String(f || '').replace(/\.(pdf|html)$/i, '').replace(/[^a-z0-9._åäöÅÄÖ -]/gi, '_');
  const namn = Array.isArray(filenames) ? filenames.map(bas).filter((f) => PDF_STRYKBAR.test(f)) : [];
  if (!projectId || namn.length === 0) return res.status(400).json({ error: 'Saknar data' });
  const nycklar = new Set(namn.map((f) => f.toLowerCase()));
  const index = _readJSONEarly(_PDF_INDEX_EARLY, []);
  const kvar = [];
  let borttagna = 0;
  for (const rad of index) {
    const b = bas(rad.filename);
    if (rad.projectId === projectId && PDF_STRYKBAR.test(b) && nycklar.has(b.toLowerCase())) {
      try { if (rad.filePath && fs.existsSync(rad.filePath)) fs.rmSync(rad.filePath, { force: true }); } catch {}
      borttagna++;
    } else {
      kvar.push(rad);
    }
  }
  if (borttagna > 0) _writeJSONEarly(_PDF_INDEX_EARLY, kvar);
  res.json({ ok: true, borttagna });
});

// BTL-filer (takstolar/bärlina m.m.) från Uterum-Konfiguratorn, samma mönster
// som ECW/PDF ovan — server-till-server via localhost, x-intern-secret.
const _BTL_DIR_EARLY = path.join(__dirname, 'data', 'btl');
const _BTL_INDEX_EARLY = path.join(__dirname, 'data', 'btl.json');
app.post('/api/btl-filer/intern', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, projectName, filename, btlBase64 } = req.body;
  if (!projectId || !btlBase64) return res.status(400).json({ error: 'Saknar data' });
  if (!fs.existsSync(_BTL_DIR_EARLY)) fs.mkdirSync(_BTL_DIR_EARLY, { recursive: true });
  const safeId = String(projectId).replace(/[^a-z0-9_-]/gi, '_');
  const projDir = path.join(_BTL_DIR_EARLY, safeId);
  if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
  const ts = Date.now();
  const safeFilename = String(filename || 'takstolar.btl').replace(/[^a-z0-9._-]/gi, '_');
  const filePath = path.join(projDir, `${ts}_${safeFilename}`);
  fs.writeFileSync(filePath, Buffer.from(btlBase64, 'base64'));
  if (!fs.existsSync(_BTL_INDEX_EARLY)) _writeJSONEarly(_BTL_INDEX_EARLY, []);
  const index = _readJSONEarly(_BTL_INDEX_EARLY, []);
  index.push({ id: ts.toString(), projectId, projectName: projectName || projectId, filename: safeFilename, filePath, skapad: new Date().toISOString() });
  beskarRegister(index, projectId, safeFilename);
  _writeJSONEarly(_BTL_INDEX_EARLY, index);
  res.json({ ok: true });
});

// STEP-filer (hela CAD-monteringen: takstolar+bärlinor+stolpar+glas som
// solids, zip med assembly + platta delar) från Uterum-Konfiguratorns
// "Exportera STEP"-knapp — samma mönster som BTL ovan.
const _STEP_DIR_EARLY = path.join(__dirname, 'data', 'step');
const _STEP_INDEX_EARLY = path.join(__dirname, 'data', 'step.json');

// Kors forst nar ALLA fyra registervagar ar deklarerade (const = TDZ ovanfor).
stadaRegisterVidStart();
app.post('/api/step-filer/intern', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, projectName, filename, stepBase64 } = req.body;
  if (!projectId || !stepBase64) return res.status(400).json({ error: 'Saknar data' });
  if (!fs.existsSync(_STEP_DIR_EARLY)) fs.mkdirSync(_STEP_DIR_EARLY, { recursive: true });
  const safeId = String(projectId).replace(/[^a-z0-9_-]/gi, '_');
  const projDir = path.join(_STEP_DIR_EARLY, safeId);
  if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
  const ts = Date.now();
  const safeFilename = String(filename || 'uterum.zip').replace(/[^a-z0-9._-]/gi, '_');
  const filePath = path.join(projDir, `${ts}_${safeFilename}`);
  fs.writeFileSync(filePath, Buffer.from(stepBase64, 'base64'));
  if (!fs.existsSync(_STEP_INDEX_EARLY)) _writeJSONEarly(_STEP_INDEX_EARLY, []);
  const index = _readJSONEarly(_STEP_INDEX_EARLY, []);
  index.push({ id: ts.toString(), projectId, projectName: projectName || projectId, filename: safeFilename, filePath, skapad: new Date().toISOString() });
  beskarRegister(index, projectId, safeFilename);
  _writeJSONEarly(_STEP_INDEX_EARLY, index);
  res.json({ ok: true });
});

// Kundkort-synk (INTE en ECW-körning) — anropas av Uterum-Konfiguratorn vid
// VARJE projektsparning, oavsett om projektet innehåller ASE60-dörrar eller
// ej. Beslut: kunden ska synas i uterum-lager direkt när den sparas i
// uterum2, inte bara när/om den senare skickas till ase60-generator (som
// annars är enda vägen ett kundkort skapas på, se POST /api/ecw-runs nedan
// — den kräver riktiga dörrpartier och loggar en "ECW-körning", vilket är
// fel semantik för en ren spar-händelse).
const _KUNDER_FILE_EARLY = path.join(__dirname, 'data', 'kunder.json');
app.post('/api/kund-sync/intern', (req, res) => {
  if (req.headers['x-intern-secret'] !== 'ase60-intern') return res.status(403).end();
  const { projectId, projectName, farg, kalla, paket, glas } = req.body || {};
  if (!projectId || !projectName?.trim()) return res.status(400).json({ error: 'projectId och projectName krävs' });
  // Glasrader ur konfiguratorns glasberedning (takglas + ASE60 + ASS32 +
  // fasta partier, Krystian 2026-09-09 "excel på alla glasmått") — hela
  // listan byts vid varje AKTIVERA; utelämnad = befintliga rader rörs inte.
  const glasRader = Array.isArray(glas) ? glas.slice(0, 1000).map(g => ({
    typ: String(g?.typ || '').slice(0, 80),
    ref: String(g?.ref || '').slice(0, 400),
    detalj: String(g?.detalj || '').slice(0, 200),        // "2 bågar" / "3 dörrar" / "70HI, 2 fält …"
    bredd: Number(g?.bredd),
    hojd: Number(g?.hojd),
    antal: Math.max(1, Math.round(Number(g?.antal) || 1)),
    tjocklek: (g?.tjocklek == null || !Number.isFinite(Number(g.tjocklek))) ? null : Number(g.tjocklek),
  })).filter(g => g.bredd > 0 && g.hojd > 0) : null;
  const kunder = _readJSONEarly(_KUNDER_FILE_EARLY, []);
  let idx = kunder.findIndex(k => k.ase60ProjectId === projectId);
  if (idx === -1) idx = kunder.findIndex(k => (k.namn || '').toLowerCase() === projectName.trim().toLowerCase());
  if (idx === -1) {
    kunder.push({
      id: Date.now().toString(),
      namn: projectName.trim(),
      skapad: new Date().toISOString(),
      skapadAv: kalla || 'uterum-konfigurator',
      farg: farg || '',
      ase60ProjectId: projectId,
      matt: [],
      paket: paket || null,
      glas: glasRader || [],
      glasUppdaterad: glasRader ? new Date().toISOString() : null,
    });
  } else {
    kunder[idx].namn = projectName.trim();
    if (farg) kunder[idx].farg = farg;
    kunder[idx].ase60ProjectId = projectId;
    if (paket) kunder[idx].paket = paket;
    if (glasRader) { kunder[idx].glas = glasRader; kunder[idx].glasUppdaterad = new Date().toISOString(); }
  }
  _writeJSONEarly(_KUNDER_FILE_EARLY, kunder);
  res.json({ ok: true });
});

// Redirect HTTP → HTTPS (only when HTTPS server is running).
// Maskinanrop med x-api-key (t.ex. ase60-generatorns ECW-notiser) hoppar
// över redirecten — Node-fetch klarar inte självsignerade cert och en
// 301 på POST görs dessutom om till GET.
app.use((req, res, next) => {
  if (req.protocol === 'http' && req.headers.host && !req.headers['x-api-key']) {
    const httpsPort = process.env.HTTPS_PORT || 3443;
    const host = req.headers.host.split(':')[0];
    return res.redirect(301, `https://${host}:${httpsPort}${req.url}`);
  }
  next();
});

// Lokalt (utan nginx): strippa /UterumLager-prefixet för API-anrop
app.use((req, res, next) => {
  if (req.url.startsWith('/UterumLager/api/')) req.url = req.url.slice('/UterumLager'.length);
  next();
});

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const TOKENS_FILE = path.join(DATA_DIR, 'tokens.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');
const PUSH_SUBS_FILE = path.join(DATA_DIR, 'push_subs.json');
const CHANGES_FILE = path.join(DATA_DIR, 'changes.json');
const KUNDER_FILE = path.join(DATA_DIR, 'kunder.json');
const ECW_RUNS_FILE = path.join(DATA_DIR, 'ecw_runs.json');
const STAMPLING_FILE = path.join(DATA_DIR, 'stampling.json');

// Maskinnyckel för integrationen från ase60-generatorn (ECW-exporter).
// Kan bytas via miljövariabeln ECW_API_KEY — måste då matcha ase60-servern.
const ECW_API_KEY = process.env.ECW_API_KEY || 'ase60-lager-2026';

// VAPID keys — generate once, reuse
let vapidKeys;
if (fs.existsSync(VAPID_FILE)) {
  vapidKeys = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
} else {
  vapidKeys = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_FILE, JSON.stringify(vapidKeys));
}
webpush.setVapidDetails('mailto:admin@nordiskauterum.se', vapidKeys.publicKey, vapidKeys.privateKey);
const { convertStepTextToBtl } = require('./step2btlIntegration');

const readJSON = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
};
const writeJSON = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));

const hash = (pw) => crypto.createHash('sha256').update(pw).digest('hex');

// Init default admin user
if (!fs.existsSync(USERS_FILE)) {
  writeJSON(USERS_FILE, [
    { id: '1', username: 'admin', password: hash('admin123'), role: 'admin', namn: 'Administratör' }
  ]);
}
if (!fs.existsSync(MESSAGES_FILE)) writeJSON(MESSAGES_FILE, []);
if (!fs.existsSync(TOKENS_FILE)) writeJSON(TOKENS_FILE, {});
if (!fs.existsSync(CHANGES_FILE)) writeJSON(CHANGES_FILE, []);
if (!fs.existsSync(KUNDER_FILE)) writeJSON(KUNDER_FILE, []);
if (!fs.existsSync(ECW_RUNS_FILE)) writeJSON(ECW_RUNS_FILE, []);
if (!fs.existsSync(STAMPLING_FILE)) writeJSON(STAMPLING_FILE, []);

// Auth middleware — accepts header OR query param (for iframe/PDF)
const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '') || req.query.token;
  const tokens = readJSON(TOKENS_FILE, {});
  if (!token || !tokens[token]) return res.status(401).json({ error: 'Ej inloggad' });
  req.user = tokens[token];
  next();
};

// --- AUTH ---
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.username === username && u.password === hash(password));
  if (!user) return res.status(401).json({ error: 'Fel användarnamn eller lösenord' });
  const token = crypto.randomBytes(32).toString('hex');
  const tokens = readJSON(TOKENS_FILE, {});
  tokens[token] = { id: user.id, username: user.username, roll: user.role, namn: user.namn, avatar: user.avatar || null };
  writeJSON(TOKENS_FILE, tokens);
  res.json({ token, user: { id: user.id, username: user.username, roll: user.role, namn: user.namn, avatar: user.avatar || null } });
});

// --- EDITORN (3d-simulatorn på egen adress) ---
// Kundkortets "Öppna i editor" hämtar editorns adress och ett intyg här. Intyget
// loggar in användaren i editorn utan att lagrets token lämnar lagret: det gäller
// en gång i en minut och är underskrivet med en nyckel som bara lagret och
// editorn har (3d-simulator/server/auth.js). Kopplingen läses ur miljön
// (EDITOR_URL, EDITOR_INTYG_SECRET) eller ur data/editor-koppling.json
// ({ "url": "...", "secret": "..." }), som inte ligger i git.
function editorKoppling() {
  let url = process.env.EDITOR_URL || '';
  let secret = process.env.EDITOR_INTYG_SECRET || '';
  if (!url || !secret) {
    const fil = readJSON(path.join(DATA_DIR, 'editor-koppling.json'), null);
    if (fil) { url = url || fil.url || ''; secret = secret || fil.secret || ''; }
  }
  return url && secret.length >= 32 ? { url, secret } : null;
}

app.get('/api/editor-intyg', authMiddleware, (req, res) => {
  const k = editorKoppling();
  if (!k) return res.status(501).json({ error: 'Editorn är inte kopplad på den här servern' });
  const body = Buffer.from(JSON.stringify({
    aud: 'elu',
    sub: req.user.username,
    admin: req.user.roll === 'admin',
    exp: Math.floor(Date.now() / 1000) + 60,
    jti: crypto.randomBytes(16).toString('hex'),
  })).toString('base64url');
  const mac = crypto.createHmac('sha256', k.secret).update(body).digest('base64url');
  res.json({ editorUrl: k.url, intyg: `${body}.${mac}` });
});

app.post('/api/logout', authMiddleware, (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  const tokens = readJSON(TOKENS_FILE, {});
  delete tokens[token];
  writeJSON(TOKENS_FILE, tokens);
  res.json({ ok: true });
});

app.get('/api/me', authMiddleware, (req, res) => res.json(req.user));

// --- USERS (admin only) ---
app.get('/api/users', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const users = readJSON(USERS_FILE, []);
  res.json(users.map(u => ({ id: u.id, username: u.username, roll: u.role, namn: u.namn, harPin: !!u.pinHash,
    doljIStampling: !!u.doljIStampling })));
});

app.post('/api/users', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { username, password, roll, namn, id } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Användarnamn och lösenord krävs' });
  const users = readJSON(USERS_FILE, []);
  if (users.find(u => u.username === username)) return res.status(400).json({ error: 'Användarnamn finns redan' });
  // Återställ en borttagen användare med SAMMA id (Krystian 2026-10-09,
  // Marcin): stämplingarna pekar på userId, ett nytt id tappar kopplingen.
  if (id != null && (!/^\d+$/.test(String(id)) || users.some(u => u.id === String(id)))) {
    return res.status(400).json({ error: 'Ogiltigt eller upptaget id' });
  }
  const newUser = { id: id != null ? String(id) : Date.now().toString(), username, password: hash(password), role: roll || 'user', namn: namn || username };
  users.push(newUser);
  writeJSON(USERS_FILE, users);
  res.json({ id: newUser.id, username: newUser.username, roll: newUser.role, namn: newUser.namn });
});

// Raderingskod (Krystian 2026-10-09 "för att radera någon behövs lösen 1170
// och det ska vara satt"): att ta bort en användare kräver koden. Den ligger
// hashad i data/installningar.json (inte i koden); utan satt kod går det
// inte att radera alls. Sätts/byts med PUT /api/installningar/raderakod.
const INSTALLNINGAR_FILE = path.join(DATA_DIR, 'installningar.json');
const raderaKodOk = (kod) => {
  const inst = readJSON(INSTALLNINGAR_FILE, {});
  return !!inst.raderaKodHash && kod != null && hash(String(kod)) === inst.raderaKodHash;
};
app.put('/api/installningar/raderakod', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { kod, nuvarandeKod } = req.body || {};
  if (!String(kod || '').trim()) return res.status(400).json({ error: 'Ange en kod' });
  const inst = readJSON(INSTALLNINGAR_FILE, {});
  if (inst.raderaKodHash && !raderaKodOk(nuvarandeKod)) return res.status(401).json({ error: 'Fel nuvarande kod' });
  inst.raderaKodHash = hash(String(kod).trim());
  writeJSON(INSTALLNINGAR_FILE, inst);
  res.json({ ok: true });
});

app.delete('/api/users/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  if (!readJSON(INSTALLNINGAR_FILE, {}).raderaKodHash) return res.status(403).json({ error: 'Ingen raderingskod satt — radering är spärrad' });
  if (!raderaKodOk(req.body?.kod)) return res.status(401).json({ error: 'Fel raderingskod' });
  const users = readJSON(USERS_FILE, []);
  const kvar = users.filter(u => u.id !== req.params.id);
  if (kvar.length === users.length) return res.status(404).json({ error: 'Hittades ej' });
  writeJSON(USERS_FILE, kvar);
  res.json({ ok: true });
});

// Admin byter en användares visningsnamn (Krystian 2026-09-29: "Emil L ska
// heta Emil Lundstedt"). Följer med i inloggade sessioner och i användarens
// stämplingar — de sparar namnet vid stämplingen, och listor/Excel visar det.
app.patch('/api/users/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const namn = String(req.body?.namn || '').trim();
  if (!namn) return res.status(400).json({ error: 'Visningsnamn saknas' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Hittades ej' });
  users[idx].namn = namn;
  writeJSON(USERS_FILE, users);
  const tokens = readJSON(TOKENS_FILE, {});
  let tokAndrad = false;
  Object.keys(tokens).forEach(t => { if (tokens[t].id === req.params.id) { tokens[t].namn = namn; tokAndrad = true; } });
  if (tokAndrad) writeJSON(TOKENS_FILE, tokens);
  const stamplingar = readJSON(STAMPLING_FILE, []);
  let antal = 0;
  for (const s of stamplingar) if (s.userId === req.params.id && s.namn !== namn) { s.namn = namn; antal++; }
  if (antal) writeJSON(STAMPLING_FILE, stamplingar);
  res.json({ ok: true, namn, stamplingar: antal });
});

// Admin sätter en användares inloggningslösenord (Krystian 2026-10-09 "byt
// det lösen på krystian") — /api/me/password kräver det gamla lösenordet.
app.patch('/api/users/:id/losen', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const losen = String(req.body?.losen || '');
  if (!losen) return res.status(400).json({ error: 'Lösenord saknas' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Hittades ej' });
  users[idx].password = hash(losen);
  writeJSON(USERS_FILE, users);
  res.json({ ok: true });
});

// Dölj/visa en användare i stämplingen (Krystian 2026-10-09 "visa inte honom
// i stämpling") — kontot finns kvar, men syns inte i stämplingens listor.
app.patch('/api/users/:id/stampling', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Hittades ej' });
  users[idx].doljIStampling = req.body?.dold === true;
  writeJSON(USERS_FILE, users);
  res.json({ ok: true, doljIStampling: users[idx].doljIStampling });
});

// Admin sätter/återställer en användares 4-siffriga stämplings-PIN.
app.patch('/api/users/:id/pin', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { pin } = req.body;
  if (!/^\d{4}$/.test(String(pin || ''))) return res.status(400).json({ error: 'PIN måste vara 4 siffror' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Hittades ej' });
  users[idx].pinHash = hash(pin);
  writeJSON(USERS_FILE, users);
  res.json({ ok: true });
});

// --- PROFIL ---
app.patch('/api/me/password', authMiddleware, (req, res) => {
  const { nyttLosen, gammaltLosen } = req.body;
  if (!nyttLosen || !gammaltLosen) return res.status(400).json({ error: 'Fyll i båda fälten' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.user.id);
  if (idx === -1) return res.status(404).json({ error: 'Användare ej hittad' });
  if (users[idx].password !== hash(gammaltLosen)) return res.status(401).json({ error: 'Fel nuvarande lösenord' });
  users[idx].password = hash(nyttLosen);
  writeJSON(USERS_FILE, users);
  res.json({ ok: true });
});

app.patch('/api/me/avatar', authMiddleware, (req, res) => {
  const { avatar } = req.body;
  if (!avatar) return res.status(400).json({ error: 'Avatar saknas' });
  const users = readJSON(USERS_FILE, []);
  const idx = users.findIndex(u => u.id === req.user.id);
  if (idx === -1) return res.status(404).json({ error: 'Användare ej hittad' });
  users[idx].avatar = avatar;
  writeJSON(USERS_FILE, users);
  const tokens = readJSON(TOKENS_FILE, {});
  Object.keys(tokens).forEach(t => { if (tokens[t].id === req.user.id) tokens[t].avatar = avatar; });
  writeJSON(TOKENS_FILE, tokens);
  res.json({ ok: true, avatar });
});

// --- STÄMPLING (kiosk-läge: en delad inloggning, alla användare syns och
// stämplar in/ut med egen PIN) ---
const STAMPLING_OMRADEN = ['Träfräs', 'Alufräs', 'Beslag'];
// Sjukdag = automatiskt pass 07:00–16:00 märkt "Sjukdag" (Krystian 2026-09-21).
const STAMPLING_SJUKDAG = 'Sjukdag';
// Frånvarotyper (Krystian 2026-09-23: "måste kunna lägga till vab och semester"):
// alla läggs in som 07–16-pass märkta med typen, precis som sjukdagar.
const STAMPLING_FRANVARO = ['Sjukdag', 'VAB', 'Semester'];
const { arHelg, dagarMellan } = require('./helgdagar');

// Klockslag i Europe/Stockholm → ISO, oberoende av serverns egen tidszon.
function stockholmTillIso(datum, timme) {
  const gissning = new Date(`${datum}T${String(timme).padStart(2, '0')}:00:00Z`);
  const somUtc = new Date(gissning.toLocaleString('en-US', { timeZone: 'UTC' }));
  const somSthlm = new Date(gissning.toLocaleString('en-US', { timeZone: 'Europe/Stockholm' }));
  return new Date(gissning.getTime() - (somSthlm - somUtc)).toISOString();
}

app.get('/api/stampling/anvandare', authMiddleware, (req, res) => {
  const users = readJSON(USERS_FILE, []);
  const stampling = readJSON(STAMPLING_FILE, []);
  const senaste = new Map();
  for (const e of stampling) {
    const prev = senaste.get(e.userId);
    if (!prev || e.tid > prev.tid) senaste.set(e.userId, e);
  }
  res.json(users.filter(u => u.username !== 'admin' && !u.doljIStampling).map(u => {
    const sisteEvent = senaste.get(u.id) || null;
    const arInne = sisteEvent && sisteEvent.typ === 'in';
    return {
      id: u.id,
      username: u.username,
      namn: u.namn,
      avatar: u.avatar || null,
      harPin: !!u.pinHash,
      status: sisteEvent ? sisteEvent.typ : 'ut',
      omrade: arInne ? (sisteEvent.omrade || null) : null,
      kundId: arInne ? (sisteEvent.kundId || null) : null,
      kundNamn: arInne ? (sisteEvent.kundNamn || null) : null,
      senastAndrad: sisteEvent ? sisteEvent.tid : null,
    };
  }));
});

// Stämpling BARA på företagets nätverk (Krystian 2026-10-23 "gör så man bara kan
// stämpla med wifi igång eller företagets internet"). Servern ser klientens
// publika IPv4 (nginx → trust proxy; three.nordiska.io har ingen IPv6): en
// telefon på företagets wifi kommer ut med kontorets adress, på mobildata med
// operatörens. Admin lägger till/tar bort nätverk i Stämpling → 🌐 Nätverk
// (står man på nätverket läggs dess adress till). Tom lista = spärren av.
// Gäller in/ut-stämplingen — inte admins manuella logg/frånvaro.
const STAMPLING_NATVERK_FILE = path.join(DATA_DIR, 'stampling-natverk.json');
if (!fs.existsSync(STAMPLING_NATVERK_FILE)) {
  // Kontorets adress 2026-10-23 (KRYSTIAN-datorn, samma router som wifi:t).
  writeJSON(STAMPLING_NATVERK_FILE, { tillatna: [{ ip: '83.145.53.74', namn: 'Kontoret', tillagd: '2026-10-23' }] });
}
const klientIp = (req) => String(req.ip || '').replace(/^::ffff:/, '');
const stamplingNatverk = () => readJSON(STAMPLING_NATVERK_FILE, { tillatna: [] }).tillatna || [];
// En regel är en exakt IPv4 ("83.145.53.74") eller ett intervall ("83.145.53.0/24").
const ipTal = (ip) => ip.split('.').reduce((a, b) => a * 256 + (Number(b) & 255), 0);
function ipMatchar(ip, regel) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return false;
  const [bas, bitar] = String(regel).split('/');
  if (bitar === undefined) return bas === ip;
  const n = Math.max(0, Math.min(32, Number(bitar)));
  if (n === 0) return true;
  return (ipTal(ip) >>> (32 - n)) === (ipTal(bas) >>> (32 - n));
}
function paForetagetsNatverk(req) {
  const tillatna = stamplingNatverk();
  return !tillatna.length || tillatna.some(n => ipMatchar(klientIp(req), n.ip));
}
// Nekade försök (Krystian 2026-10-23: "fungerar inte att stämpla med wifi Nordiska
// Office, Penthouse, Penthouse LTO, Public") — adressen loggas så admin kan
// godkänna nätet med ett tryck i 🌐 Nätverk. Ett inlägg per adress, senaste 30.
function loggaNekad(req, vem) {
  const ip = klientIp(req);
  if (!ip) return;
  const data = readJSON(STAMPLING_NATVERK_FILE, { tillatna: [] });
  const nekade = (data.nekade || []).filter(n => n.ip !== ip);
  const forra = (data.nekade || []).find(n => n.ip === ip);
  // Sidan frågar varje minut — logga om högst var 10:e minut per adress.
  if (forra && Date.now() - Date.parse(forra.tid) < 10 * 60 * 1000 && forra.vem === vem) return;
  nekade.unshift({ ip, tid: new Date().toISOString(), vem, antal: (forra?.antal || 0) + 1,
    webblasare: String(req.headers['user-agent'] || '').slice(0, 140) });
  data.nekade = nekade.slice(0, 30);
  writeJSON(STAMPLING_NATVERK_FILE, data);
}

app.get('/api/stampling/natverk', authMiddleware, (req, res) => {
  const data = readJSON(STAMPLING_NATVERK_FILE, { tillatna: [] });
  const tillaten = paForetagetsNatverk(req);
  if (!tillaten) loggaNekad(req, req.user.namn || req.user.username || '?');
  res.json({ ip: klientIp(req), tillaten, ...(req.user.roll === 'admin' ? { tillatna: data.tillatna || [], nekade: (data.nekade || []).filter(n => !(data.tillatna || []).some(t => ipMatchar(n.ip, t.ip))) } : {}) });
});

app.post('/api/stampling/natverk', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const ip = String(req.body?.ip || klientIp(req)).trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}(\/([0-9]|[12][0-9]|3[0-2]))?$/.test(ip)) return res.status(400).json({ error: `Ogiltig adress: ${ip} (t.ex. 83.145.53.74 eller 83.145.53.0/24)` });
  const data = readJSON(STAMPLING_NATVERK_FILE, { tillatna: [] });
  data.tillatna = (data.tillatna || []).filter(n => n.ip !== ip);
  data.tillatna.push({ ip, namn: String(req.body?.namn || '').trim().slice(0, 60) || ip, tillagd: new Date().toISOString().slice(0, 10), av: req.user.username });
  writeJSON(STAMPLING_NATVERK_FILE, data);
  res.json({ ok: true, tillatna: data.tillatna });
});

app.delete('/api/stampling/natverk/:ip', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const data = readJSON(STAMPLING_NATVERK_FILE, { tillatna: [] });
  const ip = decodeURIComponent(req.params.ip);
  data.tillatna = (data.tillatna || []).filter(n => n.ip !== ip);
  writeJSON(STAMPLING_NATVERK_FILE, data);
  res.json({ ok: true, tillatna: data.tillatna });
});

// byt: true = den som är INNE byter kund och/eller moment utan att stämpla ut
// (Krystian 2026-12-11). Skrivs som UT på det gamla + IN på det nya i samma
// ögonblick — IN 1 ms efter UT så att sorteringen aldrig kan vända på dem.
// Timräkningen (in/ut-par per dag, 1 h lunch per DAG), Excel och loggen
// fungerar då utan specialfall; båda raderna märks byte: true.
app.post('/api/stampling/stampla', authMiddleware, (req, res) => {
  const { userId, pin, omrade, kundId, kundNamn } = req.body;
  const byt = req.body?.byt === true;
  if (!paForetagetsNatverk(req)) {
    const u = readJSON(USERS_FILE, []).find(x => x.id === userId);
    loggaNekad(req, `${u?.namn || '?'} (stämpla)`);
    return res.status(403).json({ error: `Stämpling går bara på företagets wifi/internet — anslut till wifi:t och försök igen (du är på ${klientIp(req) || 'okänt nät'}).`, natverk: false });
  }
  if (!userId || !pin) return res.status(400).json({ error: 'userId och pin krävs' });
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.id === userId);
  if (!user) return res.status(404).json({ error: 'Användare hittades ej' });
  if (!user.pinHash) return res.status(400).json({ error: 'Ingen PIN satt för denna användare — be admin sätta en' });
  if (user.pinHash !== hash(String(pin))) return res.status(401).json({ error: 'Fel PIN' });

  const stampling = readJSON(STAMPLING_FILE, []);
  const forra = stampling.filter(e => e.userId === userId).sort((a, b) => a.tid < b.tid ? 1 : -1)[0];
  const arInne = !!forra && forra.typ === 'in';
  if (byt && !arInne) return res.status(400).json({ error: `${user.namn} är inte instämplad — stämpla IN i stället` });
  const nyTyp = byt ? 'in' : (arInne ? 'ut' : 'in');
  if (nyTyp === 'in' && !STAMPLING_OMRADEN.includes(omrade)) {
    return res.status(400).json({ error: 'Välj vad du kör: Träfräs, Alufräs eller Beslag' });
  }
  if (nyTyp === 'in' && !kundNamn) {
    return res.status(400).json({ error: 'Välj kund, eller Internt / övrigt' });
  }
  if (byt) {
    if (forra.omrade === omrade && (forra.kundId || null) === (kundId || null) && forra.kundNamn === kundNamn) {
      return res.status(400).json({ error: `Du är redan inne på ${omrade} · ${kundNamn} — välj en annan kund eller ett annat moment` });
    }
    const nu = Date.now();
    const nyttId = () => Date.now().toString() + Math.random().toString(36).slice(2, 6);
    const ut = { id: nyttId(), userId, namn: user.namn, typ: 'ut', omrade: null, kundId: null, kundNamn: null, tid: new Date(nu).toISOString(), byte: true };
    const inn = { id: nyttId(), userId, namn: user.namn, typ: 'in', omrade, kundId: kundId || null, kundNamn, tid: new Date(nu + 1).toISOString(), byte: true };
    stampling.push(ut, inn);
    writeJSON(STAMPLING_FILE, stampling);
    return res.json({ ok: true, byte: true, event: inn, fran: { omrade: forra.omrade || null, kundNamn: forra.kundNamn || null } });
  }
  const event = {
    id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
    userId, namn: user.namn, typ: nyTyp,
    omrade: nyTyp === 'in' ? omrade : null,
    kundId: nyTyp === 'in' ? (kundId || null) : null,
    kundNamn: nyTyp === 'in' ? kundNamn : null,
    tid: new Date().toISOString(),
  };
  stampling.push(event);
  writeJSON(STAMPLING_FILE, stampling);
  res.json({ ok: true, event });
});

// Stämplingar för en specifik kund (visas direkt i kundkortet) — alla
// inloggade får se detta, till skillnad från den fulla admin-loggen.
app.get('/api/stampling/kund/:kundId', authMiddleware, (req, res) => {
  const { omrade } = req.query;
  let events = readJSON(STAMPLING_FILE, []).filter(e => e.kundId === req.params.kundId);
  if (omrade) events = events.filter(e => e.omrade === omrade);
  res.json(events.sort((a, b) => a.tid < b.tid ? 1 : -1).slice(0, 200));
});

// Admin-logg — filtrerbar på användare/datumintervall (YYYY-MM-DD).
app.get('/api/stampling/logg', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { userId, fran, till } = req.query;
  let events = readJSON(STAMPLING_FILE, []);
  if (userId) events = events.filter(e => e.userId === userId);
  if (fran) events = events.filter(e => e.tid >= fran);
  if (till) events = events.filter(e => e.tid <= till + 'T23:59:59.999Z');
  res.json(events.sort((a, b) => a.tid < b.tid ? 1 : -1).slice(0, 2000));
});

// Admin: lägg till en stämpling manuellt (retroaktivt) eller redigera/ta bort en befintlig.
function validateStamplingFalt(body, user) {
  const { typ, omrade, tid } = body;
  if (typ !== 'in' && typ !== 'ut') return 'typ måste vara "in" eller "ut"';
  if (typ === 'in' && !STAMPLING_OMRADEN.includes(omrade) && !STAMPLING_FRANVARO.includes(omrade)) return 'Välj vad som kördes: Träfräs, Alufräs eller Beslag';
  if (!tid || isNaN(new Date(tid).getTime())) return 'Ogiltig tid';
  if (!user) return 'Användare hittades ej';
  return null;
}

app.post('/api/stampling/logg', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { userId, typ, omrade, kundId, kundNamn, tid } = req.body;
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.id === userId);
  const felmeddelande = validateStamplingFalt(req.body, user);
  if (felmeddelande) return res.status(400).json({ error: felmeddelande });

  const stampling = readJSON(STAMPLING_FILE, []);
  const event = {
    id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
    userId, namn: user.namn, typ,
    omrade: typ === 'in' ? omrade : null,
    kundId: typ === 'in' ? (kundId || null) : null,
    kundNamn: typ === 'in' ? (kundNamn || null) : null,
    tid: new Date(tid).toISOString(),
    manuell: true, andradAv: req.user.namn || req.user.username,
  };
  stampling.push(event);
  writeJSON(STAMPLING_FILE, stampling);
  res.json({ ok: true, event });
});

// Admin: frånvaro (Sjukdag/VAB/Semester) för en person, en dag eller en period.
// Skrivs som vanliga in/ut-par 07:00–16:00 (Stockholm-tid) med område/kund =
// typen, så att timräkning, lunchavdrag (1 h) och Excel fungerar utan
// specialfall → 8 h per dag. Med tillDatum hoppas helger och röda dagar över
// (en enstaka dag läggs in även om den är helg). Dagar som redan har
// stämplingar stoppar hela begäran, inget skrivs då.
function laggTillFranvaro(req, res, typ) {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const { userId, datum, tillDatum } = req.body;
  if (!STAMPLING_FRANVARO.includes(typ)) return res.status(400).json({ error: 'Typ måste vara Sjukdag, VAB eller Semester' });
  const okDatum = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(new Date(d).getTime());
  if (!okDatum(datum)) return res.status(400).json({ error: 'Datum måste vara ÅÅÅÅ-MM-DD' });
  if (tillDatum && !okDatum(tillDatum)) return res.status(400).json({ error: 'Till-datum måste vara ÅÅÅÅ-MM-DD' });
  if (tillDatum && tillDatum < datum) return res.status(400).json({ error: 'Till-datum ligger före datum' });
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.id === userId);
  if (!user) return res.status(404).json({ error: 'Användare hittades ej' });
  const alla = dagarMellan(datum, tillDatum || datum);
  if (alla.length > 92) return res.status(400).json({ error: 'Max 92 dagar åt gången' });
  const dagar = tillDatum ? alla.filter(d => !arHelg(d)) : alla;
  if (dagar.length === 0) return res.status(400).json({ error: 'Perioden innehåller bara helger och röda dagar' });
  const stampling = readJSON(STAMPLING_FILE, []);
  const upptagna = dagar.filter(d => {
    const dagStart = stockholmTillIso(d, 0);
    const dagSlut = new Date(new Date(dagStart).getTime() + 24 * 3600000).toISOString();
    return stampling.some(e => e.userId === userId && e.tid >= dagStart && e.tid < dagSlut);
  });
  if (upptagna.length) return res.status(400).json({ error: `${user.namn} har redan stämplingar ${upptagna.join(', ')} — ta bort dem först` });
  const bas = { userId, namn: user.namn, manuell: true, franvaro: typ, sjukdag: typ === STAMPLING_SJUKDAG, andradAv: req.user.namn || req.user.username };
  const nyttId = () => Date.now().toString() + Math.random().toString(36).slice(2, 6);
  const nya = [];
  for (const d of dagar) {
    nya.push({ ...bas, id: nyttId(), typ: 'in', omrade: typ, kundId: null, kundNamn: typ, tid: stockholmTillIso(d, 7) });
    nya.push({ ...bas, id: nyttId(), typ: 'ut', omrade: null, kundId: null, kundNamn: null, tid: stockholmTillIso(d, 16) });
  }
  stampling.push(...nya);
  writeJSON(STAMPLING_FILE, stampling);
  res.json({ ok: true, typ, dagar, events: nya });
}
app.post('/api/stampling/franvaro', authMiddleware, (req, res) => laggTillFranvaro(req, res, req.body.typ));
// Bakåtkompatibel väg för sjukdag (äldre klienter).
app.post('/api/stampling/sjukdag', authMiddleware, (req, res) => laggTillFranvaro(req, res, STAMPLING_SJUKDAG));

app.patch('/api/stampling/logg/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const stampling = readJSON(STAMPLING_FILE, []);
  const idx = stampling.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Stämpling hittades ej' });

  const befintlig = stampling[idx];
  const userId = req.body.userId || befintlig.userId;
  const users = readJSON(USERS_FILE, []);
  const user = users.find(u => u.id === userId);
  const faltAttValidera = { typ: req.body.typ ?? befintlig.typ, omrade: req.body.omrade ?? befintlig.omrade, tid: req.body.tid ?? befintlig.tid };
  const felmeddelande = validateStamplingFalt(faltAttValidera, user);
  if (felmeddelande) return res.status(400).json({ error: felmeddelande });

  const uppdaterad = {
    ...befintlig,
    userId, namn: user.namn,
    typ: faltAttValidera.typ,
    omrade: faltAttValidera.typ === 'in' ? faltAttValidera.omrade : null,
    kundId: faltAttValidera.typ === 'in' ? (req.body.kundId ?? befintlig.kundId ?? null) : null,
    kundNamn: faltAttValidera.typ === 'in' ? (req.body.kundNamn ?? befintlig.kundNamn ?? null) : null,
    tid: new Date(faltAttValidera.tid).toISOString(),
    manuell: true, andradAv: req.user.namn || req.user.username,
  };
  stampling[idx] = uppdaterad;
  writeJSON(STAMPLING_FILE, stampling);
  res.json({ ok: true, event: uppdaterad });
});

app.delete('/api/stampling/logg/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const stampling = readJSON(STAMPLING_FILE, []);
  const kvar = stampling.filter(e => e.id !== req.params.id);
  if (kvar.length === stampling.length) return res.status(404).json({ error: 'Stämpling hittades ej' });
  writeJSON(STAMPLING_FILE, kvar);
  res.json({ ok: true });
});

// --- PUSH NOTIFICATIONS ---
app.get('/api/push/vapidkey', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/api/push/subscribe', authMiddleware, (req, res) => {
  const sub = req.body;
  if (!sub || !sub.endpoint) return res.status(400).json({ error: 'Ogiltig prenumeration' });
  const subs = readJSON(PUSH_SUBS_FILE, {});
  subs[req.user.username] = sub;
  writeJSON(PUSH_SUBS_FILE, subs);
  res.json({ ok: true });
});

app.delete('/api/push/subscribe', authMiddleware, (req, res) => {
  const subs = readJSON(PUSH_SUBS_FILE, {});
  delete subs[req.user.username];
  writeJSON(PUSH_SUBS_FILE, subs);
  res.json({ ok: true });
});

// --- GEMENSAMT LAGER (Krystian 2026-10-23 "något stämmer ju inte") ---
// Produkter och ordrar låg bara i varje webbläsares AsyncStorage: Administratörs
// 129 påfyllningar 21/10 syntes inte hos Krystian och tvärtom, medan den
// gemensamma ändringsloggen visade allt. Nu: ETT lager på servern.
//   1. Innan det är initierat skickar varje webbläsare en kopia (snapshot) av
//      sitt lokala lager — inget går förlorat, och kopiorna slås ihop till
//      startläget (POST /api/lager/initiera, admin).
//   2. När det är initierat läser alla därifrån och skickar bara de produkter/
//      ordrar som ändrats (per id — två personer på olika produkter krockar inte).
const LAGER_FILE = path.join(DATA_DIR, 'lager-gemensamt.json');
const LAGER_SNAP_DIR = path.join(DATA_DIR, 'lager-snapshots');
const lasLager = () => readJSON(LAGER_FILE, { initierad: false, version: 0, produkter: [], ordrar: [] });

app.get('/api/lager', authMiddleware, (req, res) => {
  const l = lasLager();
  if (l.initierad && req.query.version && Number(req.query.version) === l.version) return res.json({ initierad: true, version: l.version, oforandrad: true });
  res.json({ initierad: !!l.initierad, version: l.version || 0, produkter: l.initierad ? l.produkter : [], ordrar: l.initierad ? l.ordrar : [] });
});

app.post('/api/lager/andringar', authMiddleware, (req, res) => {
  const l = lasLager();
  if (!l.initierad) return res.status(409).json({ error: 'Gemensamt lager ej initierat' });
  const { produkter = [], borttagna = [], ordrar = [], ordrarBorttagna = [] } = req.body || {};
  const upsert = (lista, nya) => {
    const idx = new Map(lista.map((x, i) => [String(x.id), i]));
    for (const n of nya) {
      if (!n || n.id == null) continue;
      const i = idx.get(String(n.id));
      if (i === undefined) { idx.set(String(n.id), lista.length); lista.push(n); } else lista[i] = n;
    }
    return lista;
  };
  l.produkter = upsert(l.produkter || [], Array.isArray(produkter) ? produkter : []);
  l.ordrar = upsert(l.ordrar || [], Array.isArray(ordrar) ? ordrar : []);
  const bortP = new Set((borttagna || []).map(String)), bortO = new Set((ordrarBorttagna || []).map(String));
  if (bortP.size) l.produkter = l.produkter.filter(p => !bortP.has(String(p.id)));
  if (bortO.size) l.ordrar = l.ordrar.filter(o => !bortO.has(String(o.id)));
  l.version = (l.version || 0) + 1;
  l.uppdaterad = new Date().toISOString();
  l.senastAv = req.user.username;
  writeJSON(LAGER_FILE, l);
  res.json({ ok: true, version: l.version });
});

app.post('/api/lager/snapshot', authMiddleware, (req, res) => {
  const { enhet, produkter, ordrar } = req.body || {};
  if (!enhet || !Array.isArray(produkter)) return res.status(400).json({ error: 'Saknar data' });
  if (!fs.existsSync(LAGER_SNAP_DIR)) fs.mkdirSync(LAGER_SNAP_DIR, { recursive: true });
  const fil = path.join(LAGER_SNAP_DIR, `${String(enhet).replace(/[^a-z0-9_-]/gi, '_').slice(0, 60)}.json`);
  writeJSON(fil, { enhet: String(enhet), user: req.user.username, namn: req.user.namn, tid: new Date().toISOString(),
    webblasare: String(req.headers['user-agent'] || '').slice(0, 140), produkter, ordrar: Array.isArray(ordrar) ? ordrar : [] });
  res.json({ ok: true });
});

app.get('/api/lager/snapshots', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  if (!fs.existsSync(LAGER_SNAP_DIR)) return res.json([]);
  const full = req.query.full === '1';
  res.json(fs.readdirSync(LAGER_SNAP_DIR).filter(f => f.endsWith('.json')).map(f => {
    const s = readJSON(path.join(LAGER_SNAP_DIR, f), {});
    const summa = (s.produkter || []).reduce((a, p) => a + (Number(p.antal) || 0), 0);
    return full ? s : { enhet: s.enhet, user: s.user, namn: s.namn, tid: s.tid, webblasare: s.webblasare, produkter: (s.produkter || []).length, ordrar: (s.ordrar || []).length, saldoSumma: summa };
  }));
});

app.post('/api/lager/initiera', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const { produkter, ordrar } = req.body || {};
  if (!Array.isArray(produkter) || !produkter.length) return res.status(400).json({ error: 'Saknar produkter' });
  const forra = lasLager();
  if (forra.initierad && fs.existsSync(LAGER_FILE)) fs.copyFileSync(LAGER_FILE, `${LAGER_FILE}.bak-${Date.now()}`);
  writeJSON(LAGER_FILE, { initierad: true, version: (forra.version || 0) + 1, produkter, ordrar: Array.isArray(ordrar) ? ordrar : [],
    initierad_tid: new Date().toISOString(), initierad_av: req.user.username, uppdaterad: new Date().toISOString() });
  res.json({ ok: true });
});

// --- ÄNDRINGSLOGG ---
app.get('/api/changes', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Ej behörighet' });
  const changes = readJSON(CHANGES_FILE, []);
  const { produktId } = req.query;
  const result = produktId ? changes.filter(c => c.produktId === produktId) : changes;
  res.json(result.slice(-200).reverse());
});

app.post('/api/changes', authMiddleware, (req, res) => {
  const { produktId, produktNamn, andringar } = req.body;
  if (!produktId || !andringar) return res.status(400).json({ error: 'Saknar data' });
  const changes = readJSON(CHANGES_FILE, []);
  changes.push({
    id: Date.now().toString(),
    tid: new Date().toISOString(),
    user: req.user.namn,
    username: req.user.username,
    produktId,
    produktNamn,
    andringar,
  });
  if (changes.length > 1000) changes.splice(0, changes.length - 1000);
  writeJSON(CHANGES_FILE, changes);
  res.json({ ok: true });
});

// --- KUNDER ---
// AKTIVERAD = kunden har minst en fil på kortet (ECW, BTL, STEP eller PDF).
// Konfiguratorn sparar ett kundkort vid VARJE sparning, så utan den gränsen
// fylls lagret av utkast och revisioner som aldrig gått till produktion.
// Filerna indexeras per projectId (konfiguratorns projekt-id) i fyra index.
function aktivaProjektIds() {
  const ids = new Set();
  for (const fil of [ECW_INDEX_FILE, BTL_INDEX_FILE, STEP_INDEX_FILE, PDF_INDEX_FILE]) {
    for (const rad of readJSON(fil, [])) {
      if (rad && rad.projectId) ids.add(String(rad.projectId));
    }
  }
  return ids;
}

// Klienten filtrerar kund- och projektlistorna mot den här mängden.
app.get('/api/aktiva-projekt', authMiddleware, (req, res) => {
  res.json({ aktiva: [...aktivaProjektIds()] });
});

/**
 * Aktiverad: uttrycklig flagga om någon satt den, annars "har filer".
 * Filregeln ensam räcker inte — testprojekt har också filer (11 av 41 var
 * test när flaggan infördes). Fallbacken gör att inget forsvinner vid
 * infarandet: allt som var aktivt förblir aktivt tills någon bockar ur det.
 */
function arAktiverad(k, aktiva) {
  if (typeof k.aktiveradManuell === 'boolean') return k.aktiveradManuell;
  return aktiva.has(String(k.ase60ProjectId || '')) || aktiva.has(String(k.id || ''));
}

app.get('/api/kunder', authMiddleware, (req, res) => {
  const aktiva = aktivaProjektIds();
  const kunder = readJSON(KUNDER_FILE, []);
  // aktiverad följer med per kund så klienten slipper korsa listorna själv.
  res.json(kunder.map(k => ({ ...k, aktiverad: arAktiverad(k, aktiva) })));
});

// Slå av/på en kund för hand. Av = den försvinner ur lagrets vyer och ur
// U:-synken, men raderas inte — på igen tar tillbaka den.
app.put('/api/kunder/:id/aktiverad', authMiddleware, (req, res) => {
  const kunder = readJSON(KUNDER_FILE, []);
  const idx = kundIndexUpsert(kunder, req.params.id, req.body, req.user);
  kunder[idx].aktiveradManuell = !!req.body?.aktiverad;
  writeJSON(KUNDER_FILE, kunder);
  res.json({ ...kunder[idx], aktiverad: kunder[idx].aktiveradManuell });
});

app.post('/api/kunder', authMiddleware, (req, res) => {
  const { namn, farg, ase60ProjectId, matt, paket } = req.body;
  if (!namn?.trim()) return res.status(400).json({ error: 'Namn krävs' });
  const kunder = readJSON(KUNDER_FILE, []);
  const ny = {
    id: Date.now().toString(),
    namn: namn.trim(),
    skapad: new Date().toISOString(),
    skapadAv: req.user.namn,
    farg: farg || '',
    ase60ProjectId: ase60ProjectId || null,
    matt: Array.isArray(matt) ? matt : [],
    paket: paket || null,
  };
  kunder.push(ny);
  writeJSON(KUNDER_FILE, kunder);
  res.json(ny);
});

// Upsert: ASE60-projekt visas som kunder utan att finnas i kunder.json,
// så material/klart-status skapas vid första sparningen
app.put('/api/kunder/:id', authMiddleware, (req, res) => {
  const kunder = readJSON(KUNDER_FILE, []);
  let idx = kunder.findIndex(k => k.id === req.params.id);
  if (idx === -1) {
    const { namn, farg, ase60ProjectId, matt, paket } = req.body || {};
    kunder.push({
      id: req.params.id,
      namn: (namn || '').trim() || req.params.id,
      skapad: new Date().toISOString(),
      skapadAv: req.user.namn,
      farg: farg || '',
      ase60ProjectId: ase60ProjectId || null,
      matt: Array.isArray(matt) ? matt : [],
      paket: paket || null,
    });
    idx = kunder.length - 1;
  }
  const { material, klart, logg, paket } = req.body || {};
  if (material !== undefined) kunder[idx].material = material;
  if (klart !== undefined) kunder[idx].klart = klart;
  if (logg !== undefined) kunder[idx].logg = logg;
  if (paket !== undefined) kunder[idx].paket = paket;
  writeJSON(KUNDER_FILE, kunder);
  res.json(kunder[idx]);
});

// --- PLANERING ---
// Egna endpoints i stället för fler fält i PUT /api/kunder/:id: planeringen
// redigeras från planeringsvyn medan någon annan kan stå i kundkortet på samma
// kund. Här läses filen om och bara planeringsfältet skrivs, så
// material/klart/logg aldrig skrivs över av en gammal klientkopia.
const DATUM_FALT = ['leveransDatum', 'produktionStart', 'klartDatum'];
const arDatum = (v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v);

// ASE60-projekt visas som kunder utan att ligga i kunder.json — samma upsert som
// PUT ovan, annars går det inte att planera för dem förrän någon sparat material.
function kundIndexUpsert(kunder, id, body, user) {
  const idx = kunder.findIndex(k => k.id === id);
  if (idx !== -1) return idx;
  kunder.push({
    id,
    namn: (body?.namn || '').trim() || id,
    skapad: new Date().toISOString(),
    skapadAv: user?.namn || '',
    farg: body?.farg || '',
    ase60ProjectId: body?.ase60ProjectId || null,
    matt: Array.isArray(body?.matt) ? body.matt : [],
    paket: body?.paket || null,
  });
  return kunder.length - 1;
}

app.put('/api/kunder/:id/planering', authMiddleware, (req, res) => {
  const angivna = DATUM_FALT.filter(f => req.body?.[f] !== undefined);
  const ogiltigt = angivna.find(f => !arDatum(String(req.body[f] ?? '')));
  if (ogiltigt) return res.status(400).json({ error: `Ogiltigt datum för ${ogiltigt} (ÅÅÅÅ-MM-DD)` });
  const kunder = readJSON(KUNDER_FILE, []);
  const idx = kundIndexUpsert(kunder, req.params.id, req.body, req.user);
  const planering = { ...(kunder[idx].planering || {}) };
  // Tomt värde = datumet rensas, inte "sätt till tom sträng".
  for (const f of angivna) {
    const v = String(req.body[f] ?? '');
    if (v) planering[f] = v; else delete planering[f];
  }
  // Fritext-info per kund på tavlan ("väntar bygglov", "leverans f.m." osv).
  // Tomt = rensa. Kapas till 500 tecken så en klistrad roman inte sväller
  // kunder.json och spräcker radhöjden på tavlan.
  if (req.body?.info !== undefined) {
    const t = String(req.body.info ?? '').trim().slice(0, 500);
    if (t) planering.info = t; else delete planering.info;
  }
  kunder[idx].planering = planering;
  writeJSON(KUNDER_FILE, kunder);
  res.json(kunder[idx]);
});

app.post('/api/kunder/:id/planering/moment', authMiddleware, (req, res) => {
  const moment = String(req.body?.moment || '').trim().slice(0, 60);
  if (!moment) return res.status(400).json({ error: 'Moment krävs' });
  const kunder = readJSON(KUNDER_FILE, []);
  const idx = kundIndexUpsert(kunder, req.params.id, req.body, req.user);
  const planering = { ...(kunder[idx].planering || {}) };
  const alla = { ...(planering.moment || {}) };
  // Vem och när stämplas på servern — klienten ska inte kunna skriva någon
  // annans namn eller en påhittad tidpunkt i avrapporteringen.
  if (req.body?.klar === false) delete alla[moment];
  else alla[moment] = { klar: true, av: req.user.namn || req.user.username || '', tid: new Date().toISOString() };
  planering.moment = alla;
  kunder[idx].planering = planering;
  writeJSON(KUNDER_FILE, kunder);
  res.json(kunder[idx]);
});

// ASE60-generatorns API: 3017 på servern, 3000 lokalt (dev). Provar i ordning.
const ASE60_BASES = [process.env.ASE60_URL || 'http://localhost:3017', 'http://localhost:3000'];
async function ase60Fetch(apiPath, opts) {
  let senasteFel = new Error('ASE60 unreachable');
  for (const base of ASE60_BASES) {
    try {
      return await fetch(base + apiPath, opts);
    } catch (e) { senasteFel = e; }
  }
  throw senasteFel;
}

// Paket = produktsystem (ASE 60, ASS 32, AWS/ADS 70 HI, AOC 50, ...). ase60-generator
// äger listan (data/paket.json där); tidigare låg samma lista hårdkodad här som
// RITNINGAR i App.js. Ingen auth (var alltid publik som konstant tidigare) och en
// lokal fallback så sidopanelen inte går sönder om ase60-generator är nere.
const PAKET_FALLBACK = [
  { id: 'ase60', namn: 'ASE 60', status: 'aktiv' },
  { id: 'ass32', namn: 'ASS 32', status: 'under_utveckling' },
  { id: 'aws70hi', namn: 'AWS/ADS 70 HI', status: 'planerad' },
  { id: 'aoc50', namn: 'AOC 50', status: 'planerad' },
];
app.get('/api/paket', async (req, res) => {
  try {
    const r = await ase60Fetch('/api/paket');
    if (!r.ok) throw new Error(`ase60-generator ${r.status}`);
    const data = await r.json();
    res.json({ paket: data.paket || PAKET_FALLBACK });
  } catch {
    res.json({ paket: PAKET_FALLBACK });
  }
});

// Proxy ASE60 projects for linking to customers
app.get('/api/ase60-projekt', authMiddleware, async (req, res) => {
  try {
    const r = await ase60Fetch('/api/projects');
    const data = await r.json();
    res.json(data.projects || []);
  } catch {
    res.json([]);
  }
});

// Profiloptimering från ASE60 för ett projekt: antal stänger per profil och lagerlängd.
// Serien (82/92) är redan invald i profilerna som optimeringen använder.
app.get('/api/ase60-optimering/:projectId', authMiddleware, async (req, res) => {
  try {
    const pr = await ase60Fetch(`/api/projects/${encodeURIComponent(req.params.projectId)}`);
    if (!pr.ok) return res.status(404).json({ error: 'Projektet hittades inte i ASE60-generatorn' });
    const proj = await pr.json();
    // Inga skjutpartier betyder inte inget att dra: AWS 70.HI-partierna (fasta
    // partier/glaskilar) hämtas längre ner per projekt (2026-10-22).
    if (!Array.isArray(proj.units)) proj.units = [];
    // ASE60 och ASS32 har HELT olika materiallistor. Kors ASE60:s /api/bom pa
    // ASS32-partier svarar den anda — med ASE60-artiklar (487000, 504010 ...)
    // som inte ingar i jobbet. Varje system maste darfor fraga sin egen kalla.
    const ass32Units = proj.units.filter(u => u && u.system === 'ass32');
    const ase60Units = proj.units.filter(u => !u || u.system !== 'ass32');

    const profiler = [];
    let bomWarnings = [];
    if (ase60Units.length) {
      const bomR = await ase60Fetch('/api/bom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ units: ase60Units }),
      });
      if (!bomR.ok) return res.status(502).json({ error: 'Materiallistan misslyckades i ASE60-generatorn' });
      const bomResult = await bomR.json();
      bomWarnings = bomResult.warnings || [];
      profiler.push(...(bomResult.lines || []).map(l => ({
        artikel: l.art,
        beskrivning: l.desc,
        langdMm: l.lengthMm || null,
        antal: l.qty,
        // ASE60:s materiallista räknar styck (profilbitar och beslag) — med
        // enheten kan Klart vägra dra t.ex. 2 st mot en lagerpost i meter.
        enhet: 'st',
      })));
    }

    // Lager-atgang i STANGER per artikel. Materiallistan raknar bitar ("8 st a
    // 1154 mm") medan lagret har hela stanger — generatorn nastar darfor per
    // artikel och svarar med antal stanger + spillet per stang, samma
    // packning som ECW:n och PDF:ens optimeringssida.
    const stanger = [];
    for (const [vag, units] of [['/api/lager-atgang', ase60Units], ['/api/ass32/lager-atgang', ass32Units]]) {
      if (!units.length) continue;
      try {
        const r = await ase60Fetch(vag, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Kulören avgör ASS32:s vita/mörka täcklock, dränagekåpa och lås
          // (generatorns beredningAss32.ts, SchüCal 2026-09-11).
          body: JSON.stringify({ units, projectColor: proj.color }),
        });
        if (!r.ok) continue;
        const data = await r.json();
        if (Array.isArray(data.stanger)) stanger.push(...data.stanger);
        // ASS32:s beslag/tatningar/glas kommer med har — ASE60:s ligger redan
        // i profiler ovan via /api/bom.
        if (vag.includes('ass32') && Array.isArray(data.ovrigt)) {
          profiler.push(...data.ovrigt.map(o => ({
            artikel: o.artikel,
            beskrivning: o.benamning,
            langdMm: o.langdMm || null,
            antal: o.antal,
            enhet: o.enhet || 'st',
          })));
        }
      } catch { /* faller tillbaka pa bitlistan nedan */ }
    }

    // Glaskilar (Schüco AWS 70.HI, fasta trapetspartier i gavlarna) — följer
    // med ASE60 vid AKTIVERA och sparas per projekt i generatorn, så avdraget
    // räknar av dem från kunden direkt (Krystian 2026-10-13 "i alla system så
    // det räknas av från kunden direkt"): 358170-stänger + lister, tätningar,
    // tillbehör och glas (GLAS-raderna hamnar under Glas-fliken).
    try {
      const kr = await ase60Fetch(`/api/aws70kil/lager-atgang/${encodeURIComponent(req.params.projectId)}`);
      if (kr.ok) {
        const kd = await kr.json();
        if (Array.isArray(kd.stanger)) stanger.push(...kd.stanger.filter(s => s.antalStanger > 0));
        if (Array.isArray(kd.ovrigt)) {
          profiler.push(...kd.ovrigt.map(o => ({
            artikel: o.artikel,
            beskrivning: o.benamning,
            langdMm: o.langdMm || null,
            antal: o.antal,
            enhet: o.enhet || 'st',
          })));
        }
      }
    } catch { /* generatorn utan glaskil-stöd — inget att lägga till */ }

    const serier = [...new Set(proj.units.map(u => u && u.series).filter(Boolean))];
    res.json({ projekt: proj.name || '', serier, profiler, stanger, bomWarnings });
  } catch {
    res.status(502).json({ error: 'Kunde inte nå ASE60-generatorn' });
  }
});

// --- BEREDNING (flera kunder på en gång) ---
// Dokumenten ÄGS av ase60-generatorn (client/src/pdf-export.ts respektive
// /api/ass32/pdf). Vi bygger alltså inget innehåll här — vi hämtar det som
// servern redan kan producera via /api/projects/:id/beredning. Att gå
// server-till-server i stället för att låta webbläsaren anropa ase60 direkt
// slipper CORS och håller ase60-generatorn oexponerad utåt.

// Vilka av kundkortens ase60-projekt går faktiskt att bereda? Klienten gråar ut
// resten. Ett enda anrop för hela listan så kundvyn slipper N request.
app.get('/api/beredning/projekt', authMiddleware, async (req, res) => {
  try {
    const r = await ase60Fetch('/api/projects');
    if (!r.ok) throw new Error(`ase60-generator ${r.status}`);
    const data = await r.json();
    const projekt = {};
    for (const p of data.projects || []) {
      const units = Array.isArray(p.units) ? p.units : [];
      const ass32 = units.filter(u => u && u.system === 'ass32').length;
      const ase60 = units.filter(u => u && (u.system || 'ase60') === 'ase60').length;
      // Beredningen tar med BÅDA systemen, så antalet partier är summan.
      // Räknade vi bara majoritetssystemet såg ett rent ASS32-projekt ut att
      // sakna partier och kunden gråades ut i onödan.
      const system = ase60 && ass32 ? 'blandat' : (ass32 ? 'ass32' : 'ase60');
      projekt[p.id] = { namn: p.name || '', system, antalPartier: ase60 + ass32, ase60, ass32 };
    }
    res.json({ projekt });
  } catch {
    // Generatorn nere → tom lista. Klienten visar då alla kunder som gråade
    // med förklaring i stället för att krascha beredningsvyn.
    res.status(502).json({ error: 'Kunde inte nå ASE60-generatorn', projekt: {} });
  }
});

// Ett kunddokument. Klienten anropar en gång per vald kund så den kan visa
// löpande status och låta en enskild kund fallera utan att stoppa de andra.
app.post('/api/beredning/dokument', authMiddleware, async (req, res) => {
  const { projectId, sections } = req.body || {};
  if (!projectId) return res.status(400).json({ error: 'projectId krävs' });
  try {
    const r = await ase60Fetch(`/api/projects/${encodeURIComponent(projectId)}/beredning`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sections: sections || undefined }),
    });
    if (!r.ok) {
      let msg = `ASE60-generatorn svarade ${r.status}`;
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* icke-JSON-fel */ }
      return res.status(r.status === 404 || r.status === 422 ? r.status : 502).json({ error: msg });
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(await r.text());
  } catch {
    res.status(502).json({ error: 'Kunde inte nå ASE60-generatorn' });
  }
});

// Paketering: ase60-generatorn har archiver (/api/zip), lagersystemet har inget
// zip-bibliotek. Vi skickar de färdiga dokumenten dit och strömmar tillbaka
// arkivet — en mapp per kund enligt files[].path.
app.post('/api/beredning/zip', authMiddleware, async (req, res) => {
  const { name, files } = req.body || {};
  if (!Array.isArray(files) || files.length === 0) return res.status(400).json({ error: 'Inga filer att paketera' });
  try {
    const r = await ase60Fetch('/api/zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || 'beredning', files }),
    });
    if (!r.ok) return res.status(502).json({ error: `Zip misslyckades (${r.status})` });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', r.headers.get('content-disposition') || 'attachment; filename="beredning.zip"');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.status(502).json({ error: 'Kunde inte nå ASE60-generatorn' });
  }
});

// --- ECW-FILER (läsa/ladda ner — autentiserade endpoints) ---
const ECW_DIR = path.join(DATA_DIR, 'ecw');
const ECW_INDEX_FILE = path.join(DATA_DIR, 'ecw.json');
if (!fs.existsSync(ECW_DIR)) fs.mkdirSync(ECW_DIR, { recursive: true });
if (!fs.existsSync(ECW_INDEX_FILE)) writeJSON(ECW_INDEX_FILE, []);

// Lista ECW-filer för ett projekt (autentiserat)
app.get('/api/ecw-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const index = readJSON(ECW_INDEX_FILE, []);
  const filer = index.filter(f => f.projectId === req.params.ase60ProjectId);
  res.json(filer.map(f => ({ id: f.id, filename: f.filename, skapad: f.skapad, projectName: f.projectName })));
});

// Ladda ner en ECW-fil
app.get('/api/ecw-filer/:ase60ProjectId/:id/ladda-ner', authMiddleware, (req, res) => {
  const index = readJSON(ECW_INDEX_FILE, []);
  const fil = index.find(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (!fil || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${fil.filename}"`);
  res.sendFile(path.resolve(fil.filePath));
});

// Ta bort en ECW-fil (admin only)
app.delete('/api/ecw-filer/:ase60ProjectId/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const index = readJSON(ECW_INDEX_FILE, []);
  const idx = index.findIndex(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fil hittades ej' });
  const fil = index[idx];
  try { if (fs.existsSync(fil.filePath)) fs.unlinkSync(fil.filePath); } catch {}
  index.splice(idx, 1);
  writeJSON(ECW_INDEX_FILE, index);
  res.json({ ok: true });
});

// --- BTL-FILER (läsa/ladda ner — autentiserade endpoints) ---
const BTL_DIR = path.join(DATA_DIR, 'btl');
const BTL_INDEX_FILE = path.join(DATA_DIR, 'btl.json');
if (!fs.existsSync(BTL_DIR)) fs.mkdirSync(BTL_DIR, { recursive: true });
if (!fs.existsSync(BTL_INDEX_FILE)) writeJSON(BTL_INDEX_FILE, []);

// Lista BTL-filer för ett projekt (autentiserat)
app.get('/api/btl-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const index = readJSON(BTL_INDEX_FILE, []);
  const filer = index.filter(f => f.projectId === req.params.ase60ProjectId);
  res.json(filer.map(f => ({ id: f.id, filename: f.filename, skapad: f.skapad, projectName: f.projectName })));
});

// Ladda ner en BTL-fil
app.get('/api/btl-filer/:ase60ProjectId/:id/ladda-ner', authMiddleware, (req, res) => {
  const index = readJSON(BTL_INDEX_FILE, []);
  const fil = index.find(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (!fil || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${fil.filename}"`);
  res.sendFile(path.resolve(fil.filePath));
});

// Ta bort en BTL-fil (admin only)
app.delete('/api/btl-filer/:ase60ProjectId/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const index = readJSON(BTL_INDEX_FILE, []);
  const idx = index.findIndex(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fil hittades ej' });
  const fil = index[idx];
  try { if (fs.existsSync(fil.filePath)) fs.unlinkSync(fil.filePath); } catch {}
  index.splice(idx, 1);
  writeJSON(BTL_INDEX_FILE, index);
  res.json({ ok: true });
});

// --- STEP-FILER (läsa/ladda ner — autentiserade endpoints) ---
const STEP_DIR = path.join(DATA_DIR, 'step');
const STEP_INDEX_FILE = path.join(DATA_DIR, 'step.json');
if (!fs.existsSync(STEP_DIR)) fs.mkdirSync(STEP_DIR, { recursive: true });
if (!fs.existsSync(STEP_INDEX_FILE)) writeJSON(STEP_INDEX_FILE, []);

// Lista STEP-filer för ett projekt (autentiserat)
app.get('/api/step-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const index = readJSON(STEP_INDEX_FILE, []);
  const filer = index.filter(f => f.projectId === req.params.ase60ProjectId);
  res.json(filer.map(f => ({ id: f.id, filename: f.filename, skapad: f.skapad, projectName: f.projectName })));
});

// Ladda ner en STEP-fil (zip: assembly + platta delar)
app.get('/api/step-filer/:ase60ProjectId/:id/ladda-ner', authMiddleware, (req, res) => {
  const index = readJSON(STEP_INDEX_FILE, []);
  const fil = index.find(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (!fil || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${fil.filename}"`);
  res.sendFile(path.resolve(fil.filePath));
});

// Ta bort en STEP-fil (admin only)
app.delete('/api/step-filer/:ase60ProjectId/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const index = readJSON(STEP_INDEX_FILE, []);
  const idx = index.findIndex(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fil hittades ej' });
  const fil = index[idx];
  try { if (fs.existsSync(fil.filePath)) fs.unlinkSync(fil.filePath); } catch {}
  index.splice(idx, 1);
  writeJSON(STEP_INDEX_FILE, index);
  res.json({ ok: true });
});

// --- AUF-FILER (SBZ151-maskinprogram) — Krystian 2026-10-23 "auf filer auto
// direkt till lagersystemet inte bara u". AUF:en görs med eluCads egen
// efterbehandlare (ncx) på kontorsdatorn, ur ECW:n som ligger i kundens
// U-mapp (även handredigerad), av U-synken (tools/auf-auto.mjs). Servern
// (Linux) kan inte köra ncx — synken laddar upp hit med sin inloggning.
// Bara senaste versionen per filnamn behålls (beskarRegister).
const AUF_DIR = path.join(DATA_DIR, 'auf');
const AUF_INDEX_FILE = path.join(DATA_DIR, 'auf.json');
if (!fs.existsSync(AUF_DIR)) fs.mkdirSync(AUF_DIR, { recursive: true });
if (!fs.existsSync(AUF_INDEX_FILE)) writeJSON(AUF_INDEX_FILE, []);

app.post('/api/auf-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const projectId = req.params.ase60ProjectId;
  const { projectName, filename, aufBase64, ecw, ecwSha256, info } = req.body || {};
  if (!aufBase64 || !/\.auf$/i.test(String(filename || ''))) return res.status(400).json({ error: 'Saknar AUF' });
  const projDir = path.join(AUF_DIR, String(projectId).replace(/[^a-z0-9_-]/gi, '_'));
  if (!fs.existsSync(projDir)) fs.mkdirSync(projDir, { recursive: true });
  const ts = Date.now();
  const safeFilename = String(filename).replace(/[^a-z0-9._-]/gi, '_');
  const filePath = path.join(projDir, `${ts}_${safeFilename}`);
  fs.writeFileSync(filePath, Buffer.from(aufBase64, 'base64'));
  const index = readJSON(AUF_INDEX_FILE, []);
  index.push({ id: ts.toString(), projectId, projectName: projectName || projectId, filename: safeFilename, filePath,
    skapad: new Date().toISOString(), ecw: ecw ? String(ecw) : null, ecwSha256: ecwSha256 ? String(ecwSha256) : null,
    info: info ? String(info).slice(0, 500) : null });
  beskarRegister(index, projectId, safeFilename);
  writeJSON(AUF_INDEX_FILE, index);
  res.json({ ok: true, id: ts.toString() });
});

app.get('/api/auf-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const index = readJSON(AUF_INDEX_FILE, []);
  res.json(index.filter(f => f.projectId === req.params.ase60ProjectId)
    .map(f => ({ id: f.id, filename: f.filename, skapad: f.skapad, projectName: f.projectName, ecw: f.ecw, info: f.info })));
});

app.get('/api/auf-filer/:ase60ProjectId/:id/ladda-ner', authMiddleware, (req, res) => {
  const index = readJSON(AUF_INDEX_FILE, []);
  const fil = index.find(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (!fil || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${fil.filename}"`);
  res.sendFile(path.resolve(fil.filePath));
});

app.delete('/api/auf-filer/:ase60ProjectId/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const index = readJSON(AUF_INDEX_FILE, []);
  const idx = index.findIndex(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fil hittades ej' });
  try { if (fs.existsSync(index[idx].filePath)) fs.unlinkSync(index[idx].filePath); } catch {}
  index.splice(idx, 1);
  writeJSON(AUF_INDEX_FILE, index);
  res.json({ ok: true });
});

// --- SIMULERINGENS KÄLLOR — Krystian 2026-12-10 "gör så man kan hämta kunder
// från inglasning, uterum och kk direkt i simuleringen". Fliken Simulering
// listar kunderna och lämnar filen till editorn i ramen (samma överlämning som
// "Öppna i editor": lagret hämtar bytes, editorn får bara innehållet).
//   Uterum:     lagrets egna ECW/AUF per kund (indexen ovan; nedladdningen via
//               /api/ecw-filer resp. /api/auf-filer).
//   Inglasning: CNC-exporterna som sparas på servern vid export
//               (balkongkonfigurator scripts/bridge/cncArkiv.ts).
//   KK:         orderns cnc-rader i KK, en .ecw per sida. Bara läsning.
// Inglasning och KK går genom lagerbryggan på samma server (127.0.0.1:8790),
// som kräver X-Lager-Key: INGLASNING_LAGER_URL/INGLASNING_LAGER_KEY i miljön
// eller data/inglasning-koppling.json { "url": "...", "key": "..." } (inte i git).
function inglasningKoppling() {
  let url = process.env.INGLASNING_LAGER_URL || '';
  let key = process.env.INGLASNING_LAGER_KEY || '';
  if (!url || !key) {
    const fil = readJSON(path.join(DATA_DIR, 'inglasning-koppling.json'), null);
    if (fil) { url = url || fil.url || ''; key = key || fil.key || ''; }
  }
  return key ? { url: (url || 'http://127.0.0.1:8790').replace(/\/+$/, ''), key } : null;
}

const SIM_GUID_RE = /^[0-9a-fA-F-]{8,64}$/;

// Hämta ur lagerbryggan och skicka svaret vidare (JSON eller bytes).
async function simBrygga(res, vag, somFil) {
  const k = inglasningKoppling();
  if (!k) return res.status(501).json({ error: 'Inglasningens lagerbrygga är inte kopplad på den här servern (INGLASNING_LAGER_KEY).' });
  try {
    const r = await fetch(`${k.url}${vag}`, { headers: { 'X-Lager-Key': k.key }, signal: AbortSignal.timeout(30000) });
    const buf = Buffer.from(await r.arrayBuffer());
    res.status(r.status);
    if (somFil && r.ok) {
      res.setHeader('Content-Type', 'application/octet-stream');
      return res.send(buf);
    }
    res.setHeader('Content-Type', r.headers.get('content-type') || 'application/json; charset=utf-8');
    return res.send(buf);
  } catch (e) {
    return res.status(502).json({ error: `Lagerbryggan svarar inte: ${e.message}` });
  }
}

app.get('/api/sim/uterum', authMiddleware, (req, res) => {
  const namnFor = new Map();
  for (const k of readJSON(KUNDER_FILE, [])) namnFor.set(k.ase60ProjectId || k.id, k.namn);
  const per = new Map();
  const lagg = (f, typ) => {
    const p = per.get(f.projectId) || { id: f.projectId, namn: namnFor.get(f.projectId) || f.projectName || f.projectId, ecw: 0, auf: 0, senast: '' };
    p[typ] += 1;
    if ((f.skapad || '') > p.senast) p.senast = f.skapad || '';
    per.set(f.projectId, p);
  };
  for (const f of readJSON(ECW_INDEX_FILE, [])) lagg(f, 'ecw');
  for (const f of readJSON(AUF_INDEX_FILE, [])) lagg(f, 'auf');
  res.json([...per.values()].sort((a, b) => b.senast.localeCompare(a.senast)));
});

app.get('/api/sim/inglasning', authMiddleware, (req, res) => simBrygga(res, '/api/cncarkiv/lista'));
app.get('/api/sim/inglasning/:guid', authMiddleware, (req, res) => {
  if (!SIM_GUID_RE.test(req.params.guid)) return res.status(400).json({ error: 'Ogiltig order' });
  return simBrygga(res, `/api/cncarkiv/filer?guid=${encodeURIComponent(req.params.guid)}`);
});
app.get('/api/sim/inglasning/:guid/fil', authMiddleware, (req, res) => {
  if (!SIM_GUID_RE.test(req.params.guid)) return res.status(400).json({ error: 'Ogiltig order' });
  const q = new URLSearchParams({ guid: req.params.guid, sort: String(req.query.sort || ''), namn: String(req.query.namn || '') });
  return simBrygga(res, `/api/cncarkiv/fil?${q.toString()}`, true);
});

app.get('/api/sim/kk', authMiddleware, (req, res) => simBrygga(res, '/api/crm/cnc/senaste'));
app.get('/api/sim/kk/sok', authMiddleware, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.status(400).json({ error: 'Skriv minst två tecken' });
  return simBrygga(res, `/api/crm/sok?q=${encodeURIComponent(q)}`);
});
app.get('/api/sim/kk/:guid', authMiddleware, (req, res) => {
  if (!SIM_GUID_RE.test(req.params.guid)) return res.status(400).json({ error: 'Ogiltig order' });
  return simBrygga(res, `/api/crm/cnc/rader?guid=${encodeURIComponent(req.params.guid)}`);
});
// .ecw är cp1252 (eluCad och editorn läser så); KK lämnar texten som Unicode.
const CP1252_HOGA = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92,
  0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a,
  0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
function tillCp1252(text) {
  const ut = Buffer.alloc(text.length);
  let n = 0;
  for (const tecken of text) {
    const k = tecken.codePointAt(0);
    ut[n++] = k < 0x80 || (k >= 0xa0 && k <= 0xff) ? k : (CP1252_HOGA[k] ?? 0x3f);
  }
  return ut.subarray(0, n);
}

// En sida ur KK som .ecw-bytes (kod-fältet, cp1252).
app.get('/api/sim/kk/:guid/:id', authMiddleware, async (req, res) => {
  if (!SIM_GUID_RE.test(req.params.guid) || !SIM_GUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Ogiltig rad' });
  const k = inglasningKoppling();
  if (!k) return res.status(501).json({ error: 'Inglasningens lagerbrygga är inte kopplad på den här servern (INGLASNING_LAGER_KEY).' });
  try {
    const r = await fetch(`${k.url}/api/crm/cnc/kod?id=${encodeURIComponent(req.params.id)}`, { headers: { 'X-Lager-Key': k.key }, signal: AbortSignal.timeout(30000) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || typeof d.kod !== 'string') return res.status(r.ok ? 502 : r.status).json({ error: (d && d.error) || `KK svarade ${r.status}` });
    if (String(d.order_guid || '').toLowerCase() !== req.params.guid.toLowerCase()) return res.status(404).json({ error: 'Raden hör inte till ordern' });
    res.setHeader('Content-Type', 'application/octet-stream');
    return res.send(tillCp1252(d.kod));
  } catch (e) {
    return res.status(502).json({ error: `Lagerbryggan svarar inte: ${e.message}` });
  }
});

app.delete('/api/kunder/:id', authMiddleware, (req, res) => {
  const kunder = readJSON(KUNDER_FILE, []);
  const kvar = kunder.filter(k => k.id !== req.params.id);
  if (kvar.length === kunder.length) return res.status(404).json({ error: 'Kund hittades ej' });
  writeJSON(KUNDER_FILE, kvar);
  res.json({ ok: true });
});

// --- PDF-DOKUMENT per kund/projekt (print-HTML från ASE60) ---
const PDF_INDEX_FILE = path.join(__dirname, 'data', 'pdf.json');

app.get('/api/pdf-filer/:ase60ProjectId', authMiddleware, (req, res) => {
  const index = readJSON(PDF_INDEX_FILE, []);
  const filer = index.filter(f => f.projectId === req.params.ase60ProjectId);
  res.json(filer.map(f => ({ id: f.id, filename: f.filename, skapad: f.skapad, projectName: f.projectName })));
});

// Visa dokumentet i webbläsaren. .pdf serveras som application/pdf (öppnas i
// PDF-läsaren), .html som HTML (öppnas i flik → skriv ut/spara som PDF där).
app.get('/api/pdf-filer/:ase60ProjectId/:id/visa', authMiddleware, (req, res) => {
  const index = readJSON(PDF_INDEX_FILE, []);
  const fil = index.find(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (!fil || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  const isPdf = /\.pdf$/i.test(fil.filePath);
  res.setHeader('Content-Type', isPdf ? 'application/pdf' : 'text/html; charset=utf-8');
  if (isPdf) res.setHeader('Content-Disposition', `inline; filename="${path.basename(fil.filePath)}"`);
  res.send(fs.readFileSync(fil.filePath));
});

app.delete('/api/pdf-filer/:ase60ProjectId/:id', authMiddleware, (req, res) => {
  if (req.user.roll !== 'admin') return res.status(403).json({ error: 'Kräver admin' });
  const index = readJSON(PDF_INDEX_FILE, []);
  const idx = index.findIndex(f => f.projectId === req.params.ase60ProjectId && f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fil hittades ej' });
  try { if (fs.existsSync(index[idx].filePath)) fs.unlinkSync(index[idx].filePath); } catch {}
  index.splice(idx, 1);
  writeJSON(PDF_INDEX_FILE, index);
  res.json({ ok: true });
});

// --- ECW-KÖRNINGAR (integration från ase60-generatorn) ---
// POST kräver antingen maskinnyckel (x-api-key) eller inloggad användare.
app.post('/api/ecw-runs', (req, res) => {
  const key = req.headers['x-api-key'];
  const token = req.headers.authorization?.replace('Bearer ', '');
  const tokens = readJSON(TOKENS_FILE, {});
  if (key !== ECW_API_KEY && !(token && tokens[token])) {
    return res.status(401).json({ error: 'Ej behörig' });
  }
  const { projekt, comNo, filnamn, partier, kalla } = req.body || {};
  if (!projekt?.trim()) return res.status(400).json({ error: 'projekt krävs' });
  const runs = readJSON(ECW_RUNS_FILE, []);
  const run = {
    id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
    tid: new Date().toISOString(),
    projekt: projekt.trim(),
    comNo: comNo || '',
    filnamn: filnamn || '',
    partier: Array.isArray(partier) ? partier : [],
    kalla: kalla || 'ase60-generator',
  };
  runs.push(run);
  if (runs.length > 500) runs.splice(0, runs.length - 500);
  writeJSON(ECW_RUNS_FILE, runs);
  broadcast({ type: 'ecw-run', run });

  // Auto-upsert kundkort från ASE60-exporten: kund med färg + projektkoppling
  // skapas/uppdateras direkt när ECW genereras. Alufräs-fliken räknar sedan
  // profilåtgång via ase60ProjectId och avdraget godkänns i Klart-rutan.
  const { projectId, farg, paket } = req.body || {};
  const kunder = readJSON(KUNDER_FILE, []);
  let idx = projectId ? kunder.findIndex(k => k.ase60ProjectId === projectId) : -1;
  if (idx === -1) idx = kunder.findIndex(k => (k.namn || '').toLowerCase() === projekt.trim().toLowerCase());
  const matt = (Array.isArray(partier) ? partier : [])
    // serie ("ASS32" för Vår & höst, sash-serien för ASE60) sparas med — utan
    // den kan sammanställningen inte se systemet på kunder som saknar paket.
    .map(p => ({ widthMm: p.breddMm, heightMm: p.hoejdMm, leaves: p.baagar, serie: p.serie || null }))
    .filter(m => m.widthMm && m.heightMm);
  if (idx === -1) {
    kunder.push({
      id: Date.now().toString(),
      namn: projekt.trim(),
      skapad: new Date().toISOString(),
      skapadAv: 'ase60-generator',
      farg: farg || '',
      ase60ProjectId: projectId || null,
      matt,
      paket: paket || null,
    });
  } else {
    if (farg) kunder[idx].farg = farg;
    if (projectId) kunder[idx].ase60ProjectId = projectId;
    if (matt.length) kunder[idx].matt = matt;
    if (paket) kunder[idx].paket = paket;
  }
  writeJSON(KUNDER_FILE, kunder);

  res.json(run);
});

app.get('/api/ecw-runs', authMiddleware, (req, res) => {
  res.json(readJSON(ECW_RUNS_FILE, []).slice(-200).reverse());
});

// --- CHAT ---
app.get('/api/messages', authMiddleware, (req, res) => {
  const messages = readJSON(MESSAGES_FILE, []);
  res.json(messages.slice(-100));
});

app.post('/api/convert-step', authMiddleware, (req, res) => {
  const { filename, content } = req.body || {};
  if (!content || typeof content !== 'string') {
    return res.status(400).json({ error: 'STEP content is required' });
  }
  try {
    const btl = convertStepTextToBtl(content, filename || 'model.step');
    res.json({ btl, filename: (filename || 'model.step').replace(/\.[^.]+$/, '.btl') });
  } catch (err) {
    console.error('STEP conversion error:', err);
    res.status(500).json({ error: 'Conversion failed', details: err.message });
  }
});

// PDF → text: klienten droppar en order-PDF (t.ex. Schüco-orderbekräftelse),
// servern extraherar texten så klienten kan köra parseOrderMail på den.
app.post('/api/pdf-text', authMiddleware, async (req, res) => {
  const { pdfBase64 } = req.body || {};
  if (!pdfBase64 || typeof pdfBase64 !== 'string') {
    return res.status(400).json({ error: 'pdfBase64 krävs' });
  }
  try {
    const buf = Buffer.from(pdfBase64.replace(/^data:[^,]*,/, ''), 'base64');
    const data = await pdfParse(buf);
    res.json({ text: data.text || '', pages: data.numpages || 0 });
  } catch (err) {
    console.error('pdf-text error:', err.message);
    res.status(500).json({ error: 'Kunde inte läsa PDF', details: err.message });
  }
});

// --- Artikel-bilder ---
app.use('/artikel-bilder', express.static(path.join(__dirname, 'artikel-bilder')));

// --- SBZ151 3D-simulator (Daniels simulator, hostad här under /simulator) ---
// Bäddas in i CNC-sidan (Uterum-konfiguratorn) via iframe. Bara läs-routes
// behövs för att visa/simulera: aktiva maskinfiler + datafiler. Klienten
// anropar /simulator/api/active-files och /simulator/data/<fil>.
const SIM_DIR = path.join(__dirname, 'simulator');
const SIM_FILES_DIR = path.join(SIM_DIR, 'data', 'files');
const SIM_MACHINES_FILE = path.join(SIM_DIR, 'data', 'machines.json');
function readSimMachines() {
  try {
    if (fs.existsSync(SIM_MACHINES_FILE)) return JSON.parse(fs.readFileSync(SIM_MACHINES_FILE, 'utf-8'));
  } catch (e) { /* faller igenom */ }
  return { active: null, machines: {} };
}
app.get('/simulator/api/active-files', (req, res) => {
  const config = readSimMachines();
  if (!config.active || !config.machines[config.active]) return res.json({ name: null, files: {} });
  res.json({ name: config.active, files: config.machines[config.active] });
});
app.get('/simulator/api/machines', (req, res) => res.json(readSimMachines()));
app.get('/simulator/data/:filename', (req, res) => {
  const filePath = path.join(SIM_FILES_DIR, path.basename(req.params.filename));
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.sendFile(filePath);
});
app.use('/simulator', express.static(path.join(SIM_DIR, 'public')));

// --- Hem-meny (portal mellan systemen på three.nordiska.io) ---
// nginx proxar /start hit; /partiberedning och /produktion är egna
// nginx-redirects (till /ase60/ resp. /UterumLager/) så länkarna funkar
// direkt utan att gå via denna server.
app.get('/start', (req, res) => {
  res.sendFile(path.join(__dirname, 'start.html'));
});

// --- Static web app ---
// Lokalt (utan nginx som strippar prefixet) serveras bygget även under /UterumLager
app.use('/UterumLager', express.static(path.join(__dirname, 'dist')));
app.use(express.static(path.join(__dirname, 'dist')));
app.get(/(.*)/, (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const indexPath = path.join(__dirname, 'dist', 'index.html');
  if (fs.existsSync(indexPath)) res.sendFile(indexPath);
  else res.status(404).send('Bygg appen först: npx expo export --platform web');
});

// --- PDF ---
app.get('/api/pdf/:fil', authMiddleware, (req, res) => {
  const fil = path.basename(req.params.fil);
  const filePath = path.join(DATA_DIR, fil);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Fil hittades ej' });
  res.setHeader('Content-Type', 'application/pdf');
  res.sendFile(filePath);
});

// --- WBZ-SIMULERINGEN (Träfräs bearbetning: Weinmann WBZ160/13) ---
// Tvillingen och den egna styrningen (källan är homag-styrning på Krystians dator, kopieras hit med
// homag-styrning/scripts/till-lagersystem.mjs) ligger i lagersystem/wbz och är en egen Node-server: TypeScript som
// Node kör direkt (type stripping; flaggan sätts på Node 22). Den startas först när någon öppnar /wbz, kör med låg
// prioritet (nice 10) och bara på 127.0.0.1, och står sedan kvar som på Krystians dator (samma maskin när vyn öppnas
// igen). WBZ_TOMGANG_MIN=<minuter> stänger den efter så lång tid utan anrop och utan öppen vy (110 MB i vila 2026-12-08).
// Lagret proxar /wbz/* dit, HTTP och WebSocket (/wbz/ws). Kraschar simuleringen påverkas inte lagret.
// Inloggning: lagrets token. Ramen öppnas med ?token= och får kakan lager_wbz, som följer med resten av anropen.
// /wbz/kundfil/btl|step/<projekt>/<id> lämnar kundkortets filer direkt till simuleringen (ingen uppladdning genom
// nginx, som nekar kroppar över 1 MB; simuleringens egna uppladdningar packas med gzip och går i bitar av samma skäl).
// 3D-modellerna (HOMAG:s delar ur maskinkopian, homag-styrning/dist/modeller) är inte med i git (repot är publikt).
// De laddas upp en gång med homag-styrning/scripts/modeller-till-lagret.mjs (PUT /wbz/modeller/<namn>) och sparas i
// data/wbz-modeller/<sha256>.<ändelse>. Lagret tar bara emot en fil vars storlek och sha256 stämmer med
// wbz/modeller.json (namn + summor, inga modeller), så ingen inloggning behövs för att ladda upp; att se dem kräver
// inloggning som resten av /wbz. Saknas en modell ritar 3D-vyn en låda i stället, som förut.
const { spawn } = require('child_process');
const WBZ_DIR = process.env.WBZ_DIR || path.join(__dirname, 'wbz');
const WBZ_MODELL_DIR = path.join(DATA_DIR, 'wbz-modeller');
const WBZ_PORT = Number(process.env.WBZ_PORT || 3029);
const WBZ_TOMGANG_MS = Number(process.env.WBZ_TOMGANG_MIN || 0) * 60 * 1000;
const WBZ_MINNE_MB = Number(process.env.WBZ_MINNE_MB || 1536);
const WBZ_KAKA = 'lager_wbz';
const wbz = { process: null, extern: false, start: null, senast: 0, oppnaWs: 0, logg: [] };

function wbzLoggRad(text) {
  for (const rad of String(text).split(/\r?\n/)) if (rad.trim()) wbz.logg.push(rad.slice(0, 400));
  if (wbz.logg.length > 80) wbz.logg.splice(0, wbz.logg.length - 80);
}

function wbzSvarar() {
  return new Promise((klar) => {
    const r = http.get({ host: '127.0.0.1', port: WBZ_PORT, path: '/api/status', timeout: 2000 }, (res) => {
      res.resume();
      klar(res.statusCode === 200);
    });
    r.on('error', () => klar(false));
    r.on('timeout', () => { r.destroy(); klar(false); });
  });
}

function wbzStarta() {
  if ((wbz.process || wbz.extern) && !wbz.start) return Promise.resolve();
  if (wbz.start) return wbz.start;
  wbz.start = (async () => {
    // Svarar redan något på porten (t.ex. en simulering som överlevde en omstart av lagret) används det.
    if (await wbzSvarar()) { wbz.extern = true; wbz.senast = Date.now(); return; }
    wbz.extern = false;
    const main = path.join(WBZ_DIR, 'src', 'server', 'main.ts');
    if (!fs.existsSync(main)) throw new Error(`WBZ-simuleringen finns inte på servern (${main}).`);
    const nodeArg = [];
    if (Number(process.versions.node.split('.')[0]) < 23) nodeArg.push('--experimental-strip-types');
    nodeArg.push('--disable-warning=ExperimentalWarning', `--max-old-space-size=${WBZ_MINNE_MB}`, main);
    const [kommando, argv] = process.platform === 'win32' ? [process.execPath, nodeArg] : ['nice', ['-n', '10', process.execPath, ...nodeArg]];
    wbz.logg = [];
    wbzLoggRad(`[lager] startar WBZ-simuleringen på 127.0.0.1:${WBZ_PORT} med node ${process.version}`);
    const p = spawn(kommando, argv, { cwd: WBZ_DIR, env: { ...process.env, PORT: String(WBZ_PORT), WBZ_VARD: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    wbz.process = p;
    let slut = null;
    p.stdout.on('data', (d) => wbzLoggRad(d));
    p.stderr.on('data', (d) => wbzLoggRad(d));
    p.on('error', (e) => { wbzLoggRad(`[lager] ${e.message}`); slut = slut || e; if (wbz.process === p) wbz.process = null; });
    p.on('exit', (kod, signal) => {
      wbzLoggRad(`[lager] WBZ-simuleringen avslutades (kod ${kod}, signal ${signal})`);
      slut = slut || new Error(`WBZ-simuleringen avslutades (kod ${kod}).`);
      if (wbz.process === p) wbz.process = null;
    });
    const t0 = Date.now();
    while (Date.now() - t0 < 90 * 1000) {
      if (slut) throw slut;
      if (await wbzSvarar()) { wbz.senast = Date.now(); return; }
      await new Promise((r) => setTimeout(r, 400));
    }
    p.kill();
    throw new Error('WBZ-simuleringen svarade inte inom 90 s.');
  })().finally(() => { wbz.start = null; });
  return wbz.start;
}

// Tomgång (bara med WBZ_TOMGANG_MIN): stäng simuleringen när ingen använt den så länge och ingen vy är öppen.
setInterval(() => {
  if (WBZ_TOMGANG_MS > 0 && wbz.process && !wbz.start && wbz.oppnaWs === 0 && Date.now() - wbz.senast > WBZ_TOMGANG_MS) {
    wbzLoggRad('[lager] stänger WBZ-simuleringen (tomgång)');
    wbz.process.kill();
  }
}, 60 * 1000).unref();
process.on('exit', () => { if (wbz.process) wbz.process.kill(); });

function wbzKakor(req) {
  const ut = {};
  for (const del of String(req.headers.cookie || '').split(';')) {
    const i = del.indexOf('=');
    if (i > 0) {
      try { ut[del.slice(0, i).trim()] = decodeURIComponent(del.slice(i + 1).trim()); } catch { /* trasig kaka */ }
    }
  }
  return ut;
}

function wbzInloggad(req, tokenIUrl) {
  const token = tokenIUrl || wbzKakor(req)[WBZ_KAKA];
  if (!token) return null;
  const user = readJSON(TOKENS_FILE, {})[token];
  return user ? { token, user } : null;
}

function wbzSida(titel, text, logg = []) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="sv"><meta charset="utf-8"><title>WBZ-simulering</title>` +
    `<body style="margin:0;background:#0c0d0f;color:#e7e9ec;font:14px/1.5 system-ui,sans-serif;padding:40px">` +
    `<h1 style="font-size:20px;font-weight:600;margin:0 0 8px">${esc(titel)}</h1><p style="color:#a6adb7;max-width:640px">${esc(text)}</p>` +
    (logg.length ? `<pre style="background:#141619;border:1px solid #31363d;border-radius:8px;padding:12px;white-space:pre-wrap;color:#a6adb7;font-size:12px">${esc(logg.join('\n'))}</pre>` : '') +
    `</body></html>`;
}

// 3D-modellerna (se överst i avsnittet): wbz/modeller.json säger vilka filer som hör till den här versionen.
function wbzModellPost(namn) {
  const lista = readJSON(path.join(WBZ_DIR, 'modeller.json'), {});
  const p = Object.prototype.hasOwnProperty.call(lista, namn) ? lista[namn] : null;
  if (!p || !/^[0-9a-f]{64}$/.test(String(p.sha256)) || !Number.isInteger(p.byte)) return null;
  return { ...p, fil: path.join(WBZ_MODELL_DIR, `${p.sha256}${path.extname(namn).toLowerCase()}`) };
}

function wbzTaEmotModell(req, res, namn) {
  const p = wbzModellPost(namn);
  if (!p) return res.status(404).json({ ok: false, fel: `${namn} hör inte till WBZ-simuleringens modeller (wbz/modeller.json)` });
  const delar = [];
  let n = 0;
  let for_stor = false;
  req.on('data', (d) => {
    n += d.length;
    if (n > p.byte) { for_stor = true; return; }
    delar.push(d);
  });
  req.on('end', () => {
    const kropp = Buffer.concat(delar);
    const summa = crypto.createHash('sha256').update(kropp).digest('hex');
    if (for_stor || kropp.length !== p.byte || summa !== p.sha256) {
      return res.status(422).json({ ok: false, fel: `${namn} stämmer inte med wbz/modeller.json (storlek eller sha256)` });
    }
    try {
      fs.mkdirSync(WBZ_MODELL_DIR, { recursive: true });
      const tmp = `${p.fil}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, kropp);
      fs.renameSync(tmp, p.fil);
    } catch (e) {
      return res.status(500).json({ ok: false, fel: e.message });
    }
    res.json({ ok: true, namn, byte: p.byte });
  });
  req.on('error', () => {});
}

async function wbzMellanled(req, res) {
  const url = new URL(req.url, 'http://lokal');
  // /wbz utan snedstreck: relativa adresser i gränssnittet kräver /wbz/.
  if (url.pathname === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(302, `wbz/${url.search}`);

  const modell = url.pathname.match(/^\/modeller\/([a-z0-9][a-z0-9.-]*\.(?:glb|json))$/);
  if (modell && req.method === 'PUT') return wbzTaEmotModell(req, res, modell[1]);

  const tokenIUrl = url.searchParams.get('token');
  const inloggad = wbzInloggad(req, tokenIUrl);
  if (!inloggad) {
    return res.status(401).type('html').send(wbzSida('Inte inloggad', 'Öppna WBZ-simuleringen från lagret (Träfräs bearbetning → WBZ-simulering), så loggas du in.'));
  }
  if (tokenIUrl) {
    const kaka = (p) => `${WBZ_KAKA}=${encodeURIComponent(inloggad.token)}; Path=${p}; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`;
    res.append('Set-Cookie', kaka('/UterumLager/wbz'));
    res.append('Set-Cookie', kaka('/wbz'));
  }

  const kundfil = url.pathname.match(/^\/kundfil\/(btl|step)\/([^/]+)\/([^/]+)$/);
  if (kundfil) {
    const index = readJSON(kundfil[1] === 'btl' ? BTL_INDEX_FILE : STEP_INDEX_FILE, []);
    const projekt = decodeURIComponent(kundfil[2]);
    const id = decodeURIComponent(kundfil[3]);
    const fil = index.find((f) => String(f.projectId) === projekt && String(f.id) === id);
    if (!fil || !fil.filePath || !fs.existsSync(fil.filePath)) return res.status(404).json({ error: 'Filen finns inte längre' });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(path.resolve(fil.filePath));
  }

  if (modell && (req.method === 'GET' || req.method === 'HEAD')) {
    const p = wbzModellPost(modell[1]);
    if (p && fs.existsSync(p.fil)) {
      res.setHeader('Content-Type', modell[1].endsWith('.json') ? 'application/json; charset=utf-8' : 'model/gltf-binary');
      res.setHeader('Cache-Control', 'no-cache');
      return res.sendFile(p.fil);
    }
    // inte uppladdad: simuleringen svarar 404 och 3D-vyn ritar en låda
  }

  try {
    await wbzStarta();
  } catch (e) {
    return res.status(503).type('html').send(wbzSida('WBZ-simuleringen startade inte', e.message, wbz.logg.slice(-30)));
  }
  wbz.senast = Date.now();
  url.searchParams.delete('token'); // lagrets token stannar i lagret
  const huvuden = { ...req.headers, host: `127.0.0.1:${WBZ_PORT}` };
  delete huvuden.cookie;
  delete huvuden.authorization;
  // Planeringen tar en dryg minut för ett helt uterum (takstolsfilen 88 kB: 62 s lokalt i /api/simulera, STEP 45 s),
  // och nginx ger upp efter 60 s tystnad (504, en HTML-sida som gränssnittet inte kan läsa). Alla POST /api/* svarar
  // med JSON som gränssnittet läser med .json() och prövar på .ok, så lagret skickar efter 20 s rubrikerna och sedan
  // ett blanksteg var 20:e s tills svaret kommer; blanksteg före JSON är tillåtet.
  const vantaJson = req.method === 'POST' && url.pathname.startsWith('/api/');
  let hallVid = null;
  let tick = null;
  const slutaHalla = () => { clearTimeout(hallVid); clearInterval(tick); };
  if (vantaJson) {
    hallVid = setTimeout(() => {
      if (res.headersSent) return;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write(' ');
      tick = setInterval(() => { res.write(' '); wbz.senast = Date.now(); }, 20 * 1000);
    }, 20 * 1000);
    res.on('close', slutaHalla);
  }
  const preq = http.request({ host: '127.0.0.1', port: WBZ_PORT, method: req.method, path: url.pathname + url.search, headers: huvuden }, (pres) => {
    slutaHalla();
    wbz.senast = Date.now();
    if (res.headersSent) { pres.pipe(res); return; } // rubrikerna redan skickade (se ovan): bara kroppen
    const ut = { ...pres.headers };
    delete ut.connection;
    res.writeHead(pres.statusCode || 502, ut);
    pres.pipe(res);
  });
  preq.on('error', (e) => {
    slutaHalla();
    if (!res.headersSent) res.status(502).type('html').send(wbzSida('WBZ-simuleringen svarar inte', e.message, wbz.logg.slice(-30)));
    else res.end(vantaJson ? JSON.stringify({ ok: false, fel: `WBZ-simuleringen svarade inte: ${e.message}` }) : undefined);
  });
  req.pipe(preq);
}

function wbzUppgradera(req, socket, head) {
  if (!wbzInloggad(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return;
  }
  const vag = String(req.url || '').replace(/^(\/UterumLager)?\/wbz/, '') || '/';
  socket.on('error', () => socket.destroy());
  wbzStarta().then(() => {
    const huvuden = { ...req.headers, host: `127.0.0.1:${WBZ_PORT}` };
    delete huvuden.cookie;
    const preq = http.request({ host: '127.0.0.1', port: WBZ_PORT, method: 'GET', path: vag, headers: huvuden });
    preq.on('upgrade', (pres, psocket, phead) => {
      let svar = 'HTTP/1.1 101 Switching Protocols\r\n';
      for (let i = 0; i < pres.rawHeaders.length; i += 2) svar += `${pres.rawHeaders[i]}: ${pres.rawHeaders[i + 1]}\r\n`;
      socket.write(svar + '\r\n');
      if (phead && phead.length) socket.write(phead);
      if (head && head.length) psocket.write(head);
      wbz.oppnaWs++;
      wbz.senast = Date.now();
      let stangd = false;
      const stang = () => {
        if (stangd) return;
        stangd = true;
        wbz.oppnaWs--;
        wbz.senast = Date.now();
        socket.destroy();
        psocket.destroy();
      };
      socket.on('close', stang);
      psocket.on('close', stang);
      psocket.on('error', stang);
      psocket.pipe(socket);
      socket.pipe(psocket);
    });
    preq.on('response', (pres) => {
      pres.resume();
      socket.end(`HTTP/1.1 ${pres.statusCode} ${pres.statusMessage}\r\nConnection: close\r\n\r\n`);
    });
    preq.on('error', () => socket.destroy());
    preq.end();
  }).catch(() => socket.destroy());
}

// --- WebSocket (chat) ---
// Uppgraderingar fördelas här: /ws = chatten (som förut), /wbz/… = WBZ-simuleringen; allt annat stängs.
// (Chattens server tar inte längre uppgraderingarna själv: med path-filter avvisar ws alla andra vägar med 400.)
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const clients = new Map();
function hanteraUppgradering(req, socket, head) {
  const vag = String(req.url || '').split('?')[0];
  if (vag === '/ws') return wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  if (/^(\/UterumLager)?\/wbz\//.test(vag)) return wbzUppgradera(req, socket, head);
  socket.destroy();
}
server.on('upgrade', hanteraUppgradering);

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token');
  const tokens = readJSON(TOKENS_FILE, {});
  const user = tokens[token];
  if (!user) { ws.close(4001, 'Ej autentiserad'); return; }

  clients.set(ws, user);
  broadcastOnline();

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.type === 'chat') {
        const message = {
          id: Date.now().toString(),
          user: user.namn,
          username: user.username,
          avatar: user.avatar || '😀',
          text: msg.text,
          tid: new Date().toISOString(),
        };
        const messages = readJSON(MESSAGES_FILE, []);
        messages.push(message);
        if (messages.length > 500) messages.splice(0, messages.length - 500);
        writeJSON(MESSAGES_FILE, messages);
        broadcast({ type: 'message', message });
        pushChatNotification(message, user.username);
      }
      if (SAMTAL_TYPER.includes(msg.type)) {
        relaySamtalsSignal(ws, user, msg);
      }
    } catch {}
  });

  ws.on('close', () => {
    clients.delete(ws);
    broadcastOnline();
  });
});

function broadcast(data) {
  const json = JSON.stringify(data);
  clients.forEach((_, ws) => { if (ws.readyState === 1) ws.send(json); });
}

// --- SAMTAL (WebRTC-signalering) ---
const SAMTAL_TYPER = ['call-offer', 'call-answer', 'call-ice', 'call-decline', 'call-end'];

function relaySamtalsSignal(avsandareWs, avsandare, msg) {
  const fran = { username: avsandare.username, namn: avsandare.namn, avatar: avsandare.avatar || '😀' };
  const json = JSON.stringify({ ...msg, from: fran });
  let levererat = false;
  clients.forEach((u, klientWs) => {
    if (u.username === msg.to && klientWs !== avsandareWs && klientWs.readyState === 1) {
      klientWs.send(json);
      levererat = true;
    }
  });
  // Om mottagaren svarar/avvisar i en flik: säg åt användarens övriga flikar att sluta ringa
  if (msg.type === 'call-answer' || msg.type === 'call-decline') {
    const taget = JSON.stringify({ type: 'call-taken' });
    clients.forEach((u, klientWs) => {
      if (u.username === avsandare.username && klientWs !== avsandareWs && klientWs.readyState === 1) {
        klientWs.send(taget);
      }
    });
  }
  if (!levererat && msg.type === 'call-offer') {
    if (avsandareWs.readyState === 1) {
      avsandareWs.send(JSON.stringify({ type: 'call-unavailable', to: msg.to }));
    }
    pushMissatSamtal(fran, msg.to);
  }
}

function pushMissatSamtal(fran, tillUsername) {
  const subs = readJSON(PUSH_SUBS_FILE, {});
  const sub = subs[tillUsername];
  if (!sub) return;
  const payload = JSON.stringify({
    title: '📞 Missat samtal',
    body: `${fran.namn} försökte ringa dig`,
    url: '/UterumLager/',
  });
  webpush.sendNotification(sub, payload).catch(() => {
    const subs2 = readJSON(PUSH_SUBS_FILE, {});
    delete subs2[tillUsername];
    writeJSON(PUSH_SUBS_FILE, subs2);
  });
}

function pushChatNotification(message, senderUsername) {
  const subs = readJSON(PUSH_SUBS_FILE, {});
  const onlineUsers = new Set([...clients.values()].map(u => u.username));
  Object.entries(subs).forEach(([username, sub]) => {
    if (username === senderUsername) return;
    if (onlineUsers.has(username)) return; // redan i chatten, behöver ingen push
    const payload = JSON.stringify({
      title: `💬 ${message.user}`,
      body: message.text,
      url: '/UterumLager/',
    });
    webpush.sendNotification(sub, payload).catch(() => {
      // Ta bort ogiltiga prenumerationer
      const subs2 = readJSON(PUSH_SUBS_FILE, {});
      delete subs2[username];
      writeJSON(PUSH_SUBS_FILE, subs2);
    });
  });
}

function broadcastOnline() {
  const setts = new Set();
  const online = [];
  clients.forEach(u => {
    if (setts.has(u.username)) return;
    setts.add(u.username);
    online.push({ namn: u.namn, username: u.username, avatar: u.avatar || '😀' });
  });
  broadcast({ type: 'online', users: online });
}

const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => console.log(`Server kör på http://localhost:${PORT}`));

const certPath = path.join(__dirname, 'certs', 'cert.pem');
const keyPath  = path.join(__dirname, 'certs', 'key.pem');
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  const HTTPS_PORT = process.env.HTTPS_PORT || 3443;
  const httpsServer = https.createServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, app);
  httpsServer.on('upgrade', hanteraUppgradering);
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => console.log(`HTTPS kör på https://localhost:${HTTPS_PORT}`));
}
