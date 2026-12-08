/**
 * Värden: kör systemet (tvilling + styrning, eller attrappen) i fast takt mot
 * väggklockan och delar ut tillståndet till gränssnittet.
 *
 *  - Simuleringen körs i lika stora kvanta (`kvantMs`, standard 20 ms simulerad tid)
 *    med `system.korMs(kvant)`. Hastighetsfaktorn bestämmer bara HUR MÅNGA kvanta som
 *    körs per väggtidsenhet, aldrig hur de körs – så förloppet är detsamma i 1×, 20×
 *    och max. Kommandon tillämpas alltid mellan två kvanta och loggas med simulerad
 *    tid, så att en körning kan spelas upp igen exakt.
 *  - WebSocket `/ws`: struktur vid anslutning, ögonblick 20 Hz (I/O bara till klienter
 *    som prenumererar), kommandon med svar.
 *  - REST: GET /api/ogonblick[?io=1], GET /api/struktur, GET /api/status,
 *    POST /api/kommando (JSON), POST /api/jobb (BTL-text, namn i ?namn= eller X-Filnamn),
 *    POST /api/step (STEP-fil, förhandsgranskar CAM-planen),
 *    POST /api/mpr (BTL-text → MPR för nedladdning, i en arbetstråd; mpr-arbetare.ts).
 *    WBZ 2.0 (src/hmi/v2/): POST /api/simulera (BTL-text: nytt system + automatisk körning), GET /api/plan,
 *    GET /api/material?balk= (kvarvarande material som triangelnät, binärt).
 *  - Statiska filer: det byggda gränssnittet i dist/ (vite build).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { WebSocketServer, WebSocket } from 'ws';
import type { StepSvar } from '../job/step.ts';
import { allaParametrar } from '../model/parametrar.ts';
import type { Kommando, Ogonblick, Struktur, System } from './protokoll.ts';
import { MAX_FAKTOR, STEP_MAX_BYTE, type KlientMeddelande, type ServerInfo, type Svar } from './typer.ts';
import { Logg } from './logg.ts';
import type { StepModellSvar } from './step-modell.ts';
import { avkodaBtl } from '../job/btl.ts';

export const PROJEKTROT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export interface ServerVal {
  /** Katalog med det byggda gränssnittet (standard: <projekt>/dist). */
  distKatalog?: string;
  /** Loggkatalog (standard: <projekt>/logg), false = ingen logg. */
  loggKatalog?: string | false;
  /** Väggtid mellan körningar av simuleringen (ms). */
  taktMs?: number;
  /** Simulerad tid per anrop till system.korMs (ms). */
  kvantMs?: number;
  /** Ögonblick per sekund till klienterna. */
  ogonblickHz?: number;
  /** Startfaktor (1 = realtid). */
  faktor?: number;
  paus?: boolean;
  /** 'attrapp' eller 'system' – visas i gränssnittet. */
  system?: string;
  systemText?: string;
  /** Lyssna bara på denna adress (standard alla). */
  vard?: string;
  /** Inga konsolutskrifter. */
  tyst?: boolean;
  /** Skapar ett nytt system (WBZ 2.0: varje simulering börjar från en ny maskin). */
  skapaSystem?: () => System | Promise<System>;
}

export interface Serverhandtag {
  port: number;
  url: string;
  status(): ServerInfo;
  /** Utför ett kommando som om det kom från en klient. */
  kommando(k: Kommando, kalla?: string): Svar;
  stang(): Promise<void>;
  readonly logg: Logg;
}

interface Klient {
  ws: WebSocket;
  io: boolean;
  adress: string;
}

const KNAPPAR = ['styrspanningTill', 'drivTill', 'hand', 'automatik', 'zyklusStart', 'zyklusStopp', 'programavbrott', 'kvittera'];
const HANDLINGAR = ['nodstopp', 'nodstoppAterstall', 'dorrOppna', 'dorrStang', 'balkVand', 'balkTaBort'];

/** Grundkontroll av ett kommando från nätet. Returnerar felet, eller null om det ser rätt ut. */
export function kontrolleraKommando(k: unknown): string | null {
  if (!k || typeof k !== 'object') return 'kommandot saknas';
  const c = k as Record<string, unknown>;
  const tal = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  switch (c.typ) {
    case 'knapp':
      return KNAPPAR.includes(c.knapp as string) ? null : `okänd knapp: ${String(c.knapp)}`;
    case 'operator':
      return HANDLINGAR.includes(c.handling as string) ? null : `okänd operatörshandling: ${String(c.handling)}`;
    case 'laggBalk':
      return tal(c.langd) && tal(c.bredd) && tal(c.hojd) && (c.langd as number) > 0 && (c.bredd as number) > 0 && (c.hojd as number) > 0
        ? null
        : 'laggBalk kräver längd, bredd och höjd (mm, > 0)';
    case 'jobb':
      return typeof c.namn === 'string' && typeof c.btl === 'string' ? null : 'jobb kräver namn och btl (text)';
    case 'tvinga':
      if (typeof c.signal !== 'string') return 'tvinga kräver signal';
      return c.varde === undefined || c.varde === null || typeof c.varde === 'boolean' || tal(c.varde) ? null : 'tvinga: värdet måste vara bool eller tal';
    case 'fel':
      return typeof c.id === 'string' && typeof c.aktiv === 'boolean' ? null : 'fel kräver id och aktiv';
    case 'hastighet':
      return tal(c.faktor) && (c.faktor as number) > 0 ? null : 'hastighet kräver faktor > 0';
    case 'paus':
      return typeof c.paus === 'boolean' ? null : 'paus kräver paus: true/false';
    case 'parameter':
      return typeof c.namn === 'string' && tal(c.varde) ? null : 'parameter kräver namn och värde (tal)';
    case 'handkor':
      return typeof c.axel === 'string' && tal(c.mal) ? null : 'handkor kräver axel och mål (tal)';
    case 'vandBalk':
      return typeof c.balk === 'string' && tal(c.kvartsvarv) && Number.isInteger(c.kvartsvarv) ? null : 'vandBalk kräver balk och kvartsvarv (heltal)';
    case 'auto':
      return typeof c.pa === 'boolean' ? null : 'auto kräver pa: true/false';
    default:
      return `okänd kommandotyp: ${String(c.typ)}`;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

/** BTL-filer är ofta Windows-1252; ta UTF-8 om det går, annars 1252. */
export function avkodaText(b: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

function forhandsgranskaStep(fil: string, namn: string, del?: number): Promise<StepSvar | StepModellSvar> {
  const parametrar = allaParametrar().map(({ namn, varde }) => ({ namn, varde }));
  const arbetare = new Worker(new URL('./step-arbetare.ts', import.meta.url), { workerData: { fil, namn, parametrar, del } });
  return new Promise<StepSvar | StepModellSvar>((klar, fel) => {
    const timer = setTimeout(() => {
      void arbetare.terminate();
      fel(new Error('STEP-bearbetningen tog för lång tid. Prova att exportera färre balkar per fil.'));
    }, del === undefined ? 120_000 : 45_000);
    arbetare.once('message', (svar: StepSvar | StepModellSvar) => {
      clearTimeout(timer);
      klar(svar);
    });
    arbetare.once('error', (e) => {
      clearTimeout(timer);
      fel(e);
    });
    arbetare.once('exit', () => {
      clearTimeout(timer);
      fel(new Error('STEP-planeringen avslutades utan resultat.'));
    });
  });
}

/** Svaret från mpr-arbetare.ts (= MprJobb i src/job/mpr/jobb.ts). */
type MprSvar = { ok: true; filnamn: string; data: Uint8Array; varningar: string[] } | { ok: false; fel: string[] };

/** BTL → MPR i en arbetstråd (planeringen tar sekunder och får inte stoppa simuleringstakten). */
export function skrivMprIArbetare(btl: string, namn: string, ramnen: number[], tidsgransMs = 180_000): Promise<MprSvar> {
  const parametrar = allaParametrar().map(({ namn, varde }) => ({ namn, varde }));
  const arbetare = new Worker(new URL('./mpr-arbetare.ts', import.meta.url), { workerData: { btl, namn, ramnen, parametrar } });
  return new Promise<MprSvar>((klar, fel) => {
    const timer = setTimeout(() => {
      void arbetare.terminate();
      fel(new Error('MPR-skrivningen tog för lång tid. Prova med färre delar per fil.'));
    }, tidsgransMs);
    arbetare.once('message', (svar: MprSvar) => {
      clearTimeout(timer);
      klar(svar);
    });
    arbetare.once('error', (e) => {
      clearTimeout(timer);
      fel(e);
    });
    arbetare.once('exit', () => {
      clearTimeout(timer);
      fel(new Error('MPR-skrivningen avslutades utan resultat.'));
    });
  });
}

export async function startaServer(system: System, port = 5190, val: ServerVal = {}): Promise<Serverhandtag> {
  const distKatalog = val.distKatalog ?? path.join(PROJEKTROT, 'dist');
  const logg = new Logg(val.loggKatalog === undefined ? path.join(PROJEKTROT, 'logg') : val.loggKatalog);
  const taktMs = val.taktMs ?? 10;
  const kvantMs = val.kvantMs ?? 20;
  const ogonblickMs = 1000 / (val.ogonblickHz ?? 20);
  const tyst = val.tyst ?? false;
  const skriv = (...x: unknown[]) => {
    if (!tyst) console.log(...x);
  };

  let faktor = Math.min(Math.max(val.faktor ?? 1, 0.01), MAX_FAKTOR);
  let max = (val.faktor ?? 1) >= MAX_FAKTOR;
  let paus = val.paus ?? false;
  let simFel: string | undefined;
  let skuld = 0;
  let simTotal = 0;
  let uppmatt = 0;
  const startVagg = performance.now();
  let matStartVagg = startVagg;
  let matSim = 0;
  const klienter = new Set<Klient>();

  const status = (): ServerInfo => ({
    faktor,
    max,
    paus,
    uppmatt,
    klienter: klienter.size,
    system: val.system ?? 'system',
    systemText: val.systemText ?? '',
    fel: simFel,
    simMs: simTotal,
    upptid: performance.now() - startVagg,
  });

  // ── Simuleringen ────────────────────────────────────────────────────────
  const korKvant = (): boolean => {
    const fore = system.nu;
    try {
      system.korMs(kvantMs);
    } catch (e) {
      simFel = `Undantag i systemet vid t=${fore} ms: ${(e as Error)?.message ?? String(e)}`;
      paus = true;
      skuld = 0;
      logg.skriv('simfel', fore, { fel: simFel, stack: (e as Error)?.stack });
      console.error('[server] simuleringen stoppad:', simFel);
      return false;
    }
    const gick = system.nu - fore > 0 ? system.nu - fore : kvantMs;
    skuld -= gick;
    simTotal += gick;
    matSim += gick;
    return true;
  };

  let senastTakt = performance.now();
  const takt = () => {
    const nuV = performance.now();
    const dtV = Math.min(nuV - senastTakt, 250);
    senastTakt = nuV;
    if (!paus) {
      const budget = taktMs * 0.8;
      if (max) {
        while (performance.now() - nuV < budget) if (!korKvant()) break;
      } else {
        skuld = Math.min(skuld + dtV * faktor, Math.max(kvantMs * 4, faktor * 250));
        while (skuld >= kvantMs && performance.now() - nuV < budget) if (!korKvant()) break;
      }
    }
    const matTid = nuV - matStartVagg;
    if (matTid >= 500) {
      const ny = matSim / matTid;
      uppmatt = uppmatt === 0 ? ny : uppmatt * 0.5 + ny * 0.5;
      if (paus) uppmatt = 0;
      matSim = 0;
      matStartVagg = nuV;
    }
  };

  // ── Ögonblick och loggning av ändringar ────────────────────────────────
  let forraLarm = new Map<string, string>();
  const forraJobb = new Map<string, string>();
  let forraSteg = '';

  const ogonblick = (medIo: boolean): Ogonblick => {
    const o = system.ogonblick(medIo);
    o.hastighet = paus ? 0 : uppmatt;
    o.kor = !paus;
    return o;
  };

  const loggaAndringar = (o: Ogonblick) => {
    const nu = new Map<string, string>();
    for (const l of o.larm) {
      nu.set(l.nyckel, l.textSv);
      if (!forraLarm.has(l.nyckel)) logg.skriv('larm.kom', o.tid, { nyckel: l.nyckel, kategori: l.kategori, text: l.textSv, info: l.info });
    }
    for (const [k, text] of forraLarm) if (!nu.has(k)) logg.skriv('larm.gick', o.tid, { nyckel: k, text });
    forraLarm = nu;
    for (const j of o.jobb) {
      if (forraJobb.get(j.id) !== j.status) {
        logg.skriv('jobb.status', o.tid, { id: j.id, namn: j.namn, status: j.status });
        forraJobb.set(j.id, j.status);
      }
    }
    const steg = o.sekvens?.steg ?? '';
    if (steg !== forraSteg) {
      logg.skriv('sekvens', o.tid, { steg, text: o.sekvens?.text, jobb: o.sekvens?.jobb, del: o.sekvens?.del });
      forraSteg = steg;
    }
  };

  const skicka = (k: Klient, text: string) => {
    if (k.ws.readyState !== WebSocket.OPEN) return;
    if (k.ws.bufferedAmount > 2_000_000) return; // långsam klient: hoppa över bilden hellre än att köa
    k.ws.send(text);
  };

  const sandOgonblick = () => {
    let medIo = false;
    for (const k of klienter) if (k.io) medIo = true;
    let o: Ogonblick;
    try {
      o = ogonblick(medIo);
    } catch (e) {
      if (!simFel) {
        simFel = `Undantag i ogonblick(): ${(e as Error)?.message ?? String(e)}`;
        logg.skriv('simfel', system.nu, { fel: simFel });
        console.error('[server]', simFel);
      }
      return;
    }
    loggaAndringar(o);
    if (klienter.size === 0) return;
    const server = status();
    const textMed = JSON.stringify({ typ: 'ogonblick', data: o, server });
    const textUtan = medIo ? JSON.stringify({ typ: 'ogonblick', data: { ...o, io: undefined }, server }) : textMed;
    for (const k of klienter) skicka(k, k.io ? textMed : textUtan);
  };

  const sandStruktur = (k?: Klient) => {
    let s: Struktur;
    try {
      s = system.struktur();
    } catch (e) {
      console.error('[server] struktur() kastade:', e);
      return;
    }
    const text = JSON.stringify({ typ: 'struktur', data: s });
    if (k) skicka(k, text);
    else for (const x of klienter) skicka(x, text);
  };

  // ── Kommandon ──────────────────────────────────────────────────────────
  const utfor = (k: Kommando, kalla: string): Svar => {
    const fel = kontrolleraKommando(k);
    if (fel) {
      logg.skriv('kommando.avvisat', system.nu, { kalla, fel, kommando: k as unknown as Record<string, unknown> });
      return { ok: false, fel };
    }
    let svar: Svar;
    if (k.typ === 'hastighet') {
      max = k.faktor >= MAX_FAKTOR;
      faktor = Math.min(Math.max(k.faktor, 0.01), MAX_FAKTOR);
      skuld = 0;
      svar = { ok: true };
    } else if (k.typ === 'paus') {
      if (!k.paus && simFel) {
        // Återuppta efter ett undantag: försök igen, felet ligger kvar i loggen.
        simFel = undefined;
      }
      paus = k.paus;
      skuld = 0;
      svar = { ok: true };
    } else {
      try {
        const r = system.kommando(k);
        svar = r && typeof r.ok === 'boolean' ? { ok: r.ok, fel: r.fel } : { ok: false, fel: 'systemet gav inget svar' };
      } catch (e) {
        svar = { ok: false, fel: (e as Error)?.message ?? String(e) };
      }
    }
    const loggad: Record<string, unknown> =
      k.typ === 'jobb' ? { typ: 'jobb', namn: k.namn, tecken: k.btl.length, btl: k.btl.length <= 200_000 ? k.btl : undefined } : { ...k };
    logg.skriv('kommando', system.nu, { kalla, kommando: loggad, ok: svar.ok, fel: svar.fel });
    if (svar.ok && (k.typ === 'parameter' || k.typ === 'jobb' || k.typ === 'fel')) sandStruktur();
    return svar;
  };

  // ── HTTP ───────────────────────────────────────────────────────────────
  // En packad kropp (Content-Encoding: gzip, se src/hmi/packa.ts) packas upp här; maxByte gäller den uppackade.
  // Gränssnittet packar filerna eftersom nginx framför UterumLager (lagersystemet) nekar kroppar över 1 MB.
  // Större filer kommer i bitar till /api/del och anropet självt utan kropp med X-Delar: <id>:<antal>; bitarna
  // sparas här en stund (DEL_TID_MS) med ett tak i byte, och lasKropp sätter ihop dem.
  const DEL_TID_MS = 10 * 60 * 1000;
  const DEL_TAK_BYTE = 64 * 1024 * 1024;
  const DEL_MAX_PER_FIL = 21 * 1024 * 1024;
  const bitar = new Map<string, { delar: Buffer[]; byte: number; tid: number }>();
  const rensaBitar = () => {
    const nu = Date.now();
    for (const [id, b] of bitar) if (nu - b.tid > DEL_TID_MS) bitar.delete(id);
  };
  const lasKropp = (req: http.IncomingMessage, maxByte = 20 * 1024 * 1024): Promise<Buffer> =>
    new Promise((klar, fel) => {
      const delar: Buffer[] = [];
      let n = 0;
      req.on('data', (d: Buffer) => {
        n += d.length;
        if (n > maxByte) {
          fel(new Error('för stor kropp'));
          req.destroy();
          return;
        }
        delar.push(d);
      });
      req.on('end', () => {
        let kropp = Buffer.concat(delar);
        const delHuvud = req.headers['x-delar'];
        if (typeof delHuvud === 'string' && delHuvud) {
          const m = /^([A-Za-z0-9-]{8,64}):(\d{1,4})$/.exec(delHuvud);
          const b = m ? bitar.get(m[1]) : undefined;
          if (m) bitar.delete(m[1]);
          const antal = m ? Number(m[2]) : 0;
          let hel = !!b && antal > 0 && b.delar.length === antal;
          for (let i = 0; hel && i < antal; i++) if (!b!.delar[i]) hel = false;
          if (!hel) return fel(new Error('filen kom inte fram hel (bitar saknas): ladda upp den igen'));
          kropp = Buffer.concat(b!.delar);
        }
        if (String(req.headers['content-encoding'] ?? '').toLowerCase() !== 'gzip') {
          return kropp.length > maxByte ? fel(new Error('för stor kropp')) : klar(kropp);
        }
        zlib.gunzip(kropp, { maxOutputLength: maxByte }, (e, ut) => (e ? fel(new Error(`kunde inte packa upp filen: ${e.message}`)) : klar(ut)));
      });
      req.on('error', fel);
    });
  const taEmotBit = async (req: http.IncomingMessage, url: URL): Promise<{ kod: number; svar: { ok: boolean; fel?: string } }> => {
    const id = url.searchParams.get('id') ?? '';
    const n = Number(url.searchParams.get('n'));
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id) || !Number.isInteger(n) || n < 0 || n > 999) return { kod: 400, svar: { ok: false, fel: 'ogiltig bit' } };
    if (req.headers['content-encoding']) return { kod: 400, svar: { ok: false, fel: 'bitar skickas opackade' } };
    const bit = await lasKropp(req, 1024 * 1024);
    rensaBitar();
    let b = bitar.get(id);
    let totalt = 0;
    for (const x of bitar.values()) totalt += x.byte;
    const forut = b?.delar[n]?.length ?? 0;
    if (totalt - forut + bit.length > DEL_TAK_BYTE) return { kod: 503, svar: { ok: false, fel: 'servern tar emot för många filer just nu: försök igen om en stund' } };
    if ((b?.byte ?? 0) - forut + bit.length > DEL_MAX_PER_FIL) return { kod: 413, svar: { ok: false, fel: 'filen är för stor (högst 20 MB)' } };
    if (!b) {
      b = { delar: [], byte: 0, tid: Date.now() };
      bitar.set(id, b);
    }
    b.delar[n] = bit;
    b.byte += bit.length - forut;
    b.tid = Date.now();
    return { kod: 200, svar: { ok: true } };
  };

  const json = (res: http.ServerResponse, kod: number, data: unknown) => {
    const text = JSON.stringify(data);
    res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  };

  const statisk = (res: http.ServerResponse, url: URL) => {
    if (!fs.existsSync(path.join(distKatalog, 'index.html'))) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>WBZ-styrning</title><body style="font-family:system-ui;padding:2rem">' +
          '<h1>Gränssnittet är inte byggt</h1><p>Kör <code>npm run hmi:build</code> (eller <code>npm run hmi:dev</code> för utveckling på port 5173).</p>' +
          '<p>Servern och API:t går: <a href="/api/status">/api/status</a></p></body>',
      );
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const fil = path.resolve(distKatalog, '.' + rel);
    const inne = fil.startsWith(path.resolve(distKatalog) + path.sep);
    let mal = inne && fs.existsSync(fil) && fs.statSync(fil).isFile() ? fil : null;
    // WBZ 2.0 (wbz2.html) på /wbz2, övriga sidor utan filändelse = det klassiska gränssnittet (SPA).
    if (!mal && /^\/wbz2(\/|$)/.test(rel) && fs.existsSync(path.join(distKatalog, 'wbz2.html'))) mal = path.join(distKatalog, 'wbz2.html');
    if (!mal && !path.extname(rel)) mal = path.join(distKatalog, 'index.html'); // SPA
    if (!mal) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Finns inte');
      return;
    }
    const ext = path.extname(mal).toLowerCase();
    const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': cache });
    fs.createReadStream(mal).pipe(res);
  };

  let planerarStep = false;
  let skriverMpr = false;
  let byggerSystem = false;
  const hanteraHttp = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://lokal');
    const kalla = `http:${req.socket.remoteAddress ?? '?'}`;
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && url.pathname === '/api/ogonblick') {
          const medIo = url.searchParams.get('io') === '1' || url.searchParams.get('io') === 'true';
          return json(res, 200, ogonblick(medIo));
        }
        if (req.method === 'POST' && url.pathname === '/api/del') {
          const { kod, svar } = await taEmotBit(req, url);
          return json(res, kod, svar);
        }
        if (req.method === 'GET' && url.pathname === '/api/struktur') return json(res, 200, system.struktur());
        if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, status());
        if (req.method === 'POST' && (url.pathname === '/api/step' || url.pathname === '/api/step/3d')) {
          const namn = url.searchParams.get('namn') ?? 'modell.step';
          const delIndex = url.pathname === '/api/step/3d' ? url.searchParams.get('del') ?? '' : undefined;
          if (delIndex !== undefined && !/^\d{1,6}$/.test(delIndex)) return json(res, 400, { ok: false, fel: 'Välj en del i STEP-filen.' });
          if (!/\.st(?:ep|p)$/i.test(namn)) return json(res, 400, { ok: false, fel: 'Välj en .step- eller .stp-fil.' });
          if (Number(req.headers['content-length']) > STEP_MAX_BYTE) return json(res, 413, { ok: false, fel: 'STEP-filen får vara högst 20 MB.' });
          const fil = avkodaText(await lasKropp(req, STEP_MAX_BYTE));
          if (planerarStep) return json(res, 409, { ok: false, fel: 'En STEP-fil planeras redan. Försök igen när den är klar.' });
          planerarStep = true;
          try {
            const svar = await forhandsgranskaStep(fil, namn, delIndex === undefined ? undefined : Number(delIndex));
            return json(res, svar.ok ? 200 : 422, svar);
          } finally {
            planerarStep = false;
          }
        }
        if (req.method === 'POST' && url.pathname === '/api/kommando') {
          let k: Kommando;
          try {
            k = JSON.parse(avkodaText(await lasKropp(req, 1024 * 1024)));
          } catch {
            return json(res, 400, { ok: false, fel: 'kroppen är inte JSON' });
          }
          const svar = utfor(k, kalla);
          return json(res, svar.ok ? 200 : 422, svar);
        }
        if (req.method === 'POST' && url.pathname === '/api/jobb') {
          const kropp = await lasKropp(req);
          const btl = avkodaText(kropp);
          const namnHuvud = req.headers['x-filnamn'];
          const namn =
            url.searchParams.get('namn') ??
            (typeof namnHuvud === 'string' ? decodeURIComponent(namnHuvud) : undefined) ??
            `jobb-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.btl`;
          if (!btl.trim()) return json(res, 400, { ok: false, fel: 'tom BTL-fil' });
          // ?ramnen=13490,12570,… = råämneslängder för nästningen (mm).
          const ramnen = (url.searchParams.get('ramnen') ?? '')
            .split(/[,;\s]+/)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0);
          const svar = utfor({ typ: 'jobb', namn, btl, ramnen: ramnen.length ? ramnen : undefined }, kalla);
          return json(res, svar.ok ? 200 : 422, svar);
        }
        if (req.method === 'POST' && url.pathname === '/api/mpr') {
          // BTL → MPR för nedladdning (kartlaggning/11-mpr-format.md §12). Samma namn och ?ramnen= som /api/jobb.
          // Svar 200 { ok, filnamn, data (base64), varningar } eller 422 { ok: false, fel: [orsak per del och bearbetning] }.
          const btl = avkodaText(await lasKropp(req));
          const namnHuvud = req.headers['x-filnamn'];
          const namn = url.searchParams.get('namn') ?? (typeof namnHuvud === 'string' ? decodeURIComponent(namnHuvud) : undefined) ?? 'jobb.btl';
          if (!btl.trim()) return json(res, 400, { ok: false, fel: ['tom BTL-fil'] });
          const ramnen = (url.searchParams.get('ramnen') ?? '')
            .split(/[,;\s]+/)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0);
          if (skriverMpr) return json(res, 409, { ok: false, fel: ['En MPR skrivs redan. Försök igen när den är klar.'] });
          skriverMpr = true;
          try {
            const svar = await skrivMprIArbetare(btl, namn, ramnen);
            logg.skriv('mpr', system.nu, { kalla, namn, ok: svar.ok, filnamn: svar.ok ? svar.filnamn : undefined, fel: svar.ok ? undefined : svar.fel.length });
            if (!svar.ok) return json(res, 422, svar);
            return json(res, 200, { ok: true, filnamn: svar.filnamn, data: Buffer.from(svar.data).toString('base64'), varningar: svar.varningar });
          } finally {
            skriverMpr = false;
          }
        }
        if (req.method === 'POST' && url.pathname === '/api/simulera') {
          // WBZ 2.0: en ny maskin (om servern kan skapa en), jobbet laddas och körs automatiskt (system.autostart).
          // Simuleringen pausas; gränssnittet startar den med paus: false.
          // BTL/WUP kan vara UTF-16 med BOM (WuPEditor sparar alltid så, 07 §3.9 punkt 7): avkodaBtl känner igen det.
          const btl = avkodaBtl(new Uint8Array(await lasKropp(req))).text;
          const namnHuvud = req.headers['x-filnamn'];
          const namn = url.searchParams.get('namn') ?? (typeof namnHuvud === 'string' ? decodeURIComponent(namnHuvud) : undefined) ?? 'jobb.btl';
          if (!btl.trim()) return json(res, 400, { ok: false, fel: 'tom fil' });
          const ramnen = (url.searchParams.get('ramnen') ?? '')
            .split(/[,;\s]+/)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n > 0);
          if (byggerSystem) return json(res, 409, { ok: false, fel: 'En simulering startas redan.' });
          byggerSystem = true;
          try {
            if (val.skapaSystem) {
              system = await val.skapaSystem();
              skuld = 0;
              simFel = undefined;
              forraLarm = new Map();
              forraJobb.clear();
              forraSteg = '';
              sandStruktur();
            }
            paus = true;
            if (!system.autostart) return json(res, 501, { ok: false, fel: 'Systemet kan inte köra automatiskt (attrappen?)' });
            const svar = system.autostart(namn, btl, ramnen.length ? ramnen : undefined);
            logg.skriv('simulera', system.nu, { kalla, namn, tecken: btl.length, ok: svar.ok, fel: svar.fel });
            sandOgonblick();
            return json(res, svar.ok ? 200 : 422, svar);
          } finally {
            byggerSystem = false;
          }
        }
        if (req.method === 'GET' && url.pathname === '/api/plan') return json(res, 200, system.planVy?.() ?? null);
        if (req.method === 'GET' && url.pathname === '/api/material') {
          // Binärt: Uint32 antal hörn, Uint32 antal index, Float32 hörn (x, y, z i balkens ram), Uint32 index.
          const id = url.searchParams.get('balk') ?? '';
          const m = system.material?.(id);
          if (!m) return json(res, 404, { ok: false, fel: `ingen balk ${id}` });
          const huvud = new Uint32Array([m.pos.length / 3, m.idx.length]);
          const kropp = Buffer.concat([Buffer.from(huvud.buffer), Buffer.from(m.pos.buffer, m.pos.byteOffset, m.pos.byteLength), Buffer.from(m.idx.buffer, m.idx.byteOffset, m.idx.byteLength)]);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Material': encodeURIComponent(m.nyckel), 'X-Material-Ms': String(m.ms) });
          res.end(kropp);
          return;
        }
        return json(res, 404, { ok: false, fel: `okänt API: ${req.method} ${url.pathname}` });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end();
        return;
      }
      statisk(res, url);
    } catch (e) {
      if (!res.headersSent) json(res, 500, { ok: false, fel: (e as Error)?.message ?? String(e) });
      else res.end();
    }
  };

  const httpServer = http.createServer((req, res) => {
    void hanteraHttp(req, res);
  });

  // ── WebSocket ──────────────────────────────────────────────────────────
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 32 * 1024 * 1024 });
  wss.on('connection', (ws, req) => {
    const k: Klient = { ws, io: false, adress: req.socket.remoteAddress ?? '?' };
    klienter.add(k);
    logg.skriv('klient.ansluten', system.nu, { adress: k.adress, antal: klienter.size });
    sandStruktur(k);
    ws.on('message', (data) => {
      let m: KlientMeddelande;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (m.typ === 'kommando') {
        const svar = utfor(m.kommando, `ws:${k.adress}`);
        skicka(k, JSON.stringify({ typ: 'svar', id: m.id, ok: svar.ok, fel: svar.fel }));
        // Svara med ett färskt ögonblick direkt, så att gränssnittet inte väntar 50 ms.
        if (svar.ok) sandOgonblick();
      } else if (m.typ === 'prenumerera') {
        k.io = !!m.io;
      } else if (m.typ === 'struktur') {
        sandStruktur(k);
      } else if (m.typ === 'stega') {
        if (paus && typeof m.ms === 'number' && m.ms > 0) {
          const varv = Math.min(Math.ceil(m.ms / kvantMs), 3000);
          for (let i = 0; i < varv; i++) if (!korKvant()) break;
          logg.skriv('stega', system.nu, { ms: m.ms });
          sandOgonblick();
        }
      }
    });
    ws.on('close', () => {
      klienter.delete(k);
      logg.skriv('klient.frånkopplad', system.nu, { adress: k.adress, antal: klienter.size });
    });
    ws.on('error', () => klienter.delete(k));
  });
  wss.on('error', (e) => console.error('[server] ws:', e.message));

  await new Promise<void>((klar, fel) => {
    httpServer.once('error', fel);
    httpServer.listen(port, val.vard, () => {
      httpServer.off('error', fel);
      klar();
    });
  });
  const adr = httpServer.address();
  const faktiskPort = typeof adr === 'object' && adr ? adr.port : port;

  const taktTimer = setInterval(takt, taktMs);
  const ogonblickTimer = setInterval(sandOgonblick, ogonblickMs);

  logg.skriv('server.start', system.nu, { port: faktiskPort, system: val.system, systemText: val.systemText, kvantMs, taktMs });
  skriv(`[server] lyssnar på http://localhost:${faktiskPort}  (WebSocket /ws)`);
  if (logg.fil()) skriv(`[server] logg: ${logg.fil()}`);

  let stangd = false;
  return {
    port: faktiskPort,
    url: `http://localhost:${faktiskPort}`,
    logg,
    status,
    kommando: (k, kalla = 'intern') => utfor(k, kalla),
    stang: async () => {
      if (stangd) return;
      stangd = true;
      clearInterval(taktTimer);
      clearInterval(ogonblickTimer);
      for (const k of klienter) k.ws.terminate();
      klienter.clear();
      await new Promise<void>((klar) => wss.close(() => klar()));
      await new Promise<void>((klar) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => klar());
      });
      logg.skriv('server.stopp', system.nu, {});
      await logg.stang();
    },
  };
}
