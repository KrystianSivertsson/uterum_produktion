/**
 * CAM: en Komponent (src/job/komponent.ts) → banor för maskinens enheter (såg, spindel med vinkelaggregat,
 * underflur, markerare). Ingången som planeraren (plan.ts) använder.
 *
 * Komponenten ligger i delens BTL-ram; banbyggarna arbetar i NC:ns programram (kinematik.ts), där balken är lådan
 * [ANSKARNING, ANSKARNING + längd] × [0, bredd] × [0, höjd] och axelvärdena räknas med kinematikens formler.
 *
 *   snitt      → sågen 20/21 (sag.ts)
 *   ficka      → golvet uppåt: spindeln 104/105/107; vågrätt (sidor och ändar, valfri riktning): vinkelaggregaten
 *                106/206; nedåt: underfluren 65; lutande golv: sågklingan i lager (sag.ts sagaFicka, t5frRaum)
 *   borr       → borrarna 110–113 ovanifrån, 202 från sidan, annars cirkelfräsning (fras.ts)
 *   markering  → markerarna 31/32/34 (mark.ts)
 */

import type { Del, Vek3 } from '../del.ts';
import { sidram } from '../del.ts';
import { verktyg } from '../maskindata.ts';
import type { CamResultat, Komponent, Konvex } from '../komponent.ts';
import { add, dot, mul, sub, unit } from '../processer/vektor.ts';
import type { Bana } from './banor.ts';
import { delTillProgram, riktningDelTillProgram } from './kinematik.ts';
import { sagaFicka, sagaSnitt } from './sag.ts';
import { borra, fickverktyg, flex5Tapp, frasaFicka, planeraFicka, riktningFor, type Fickmal } from './fras.ts';
import { skivficka } from './skiva.ts';
import { fmt } from '../instr.ts';
import { markera } from './mark.ts';
import { maxSagdjup } from './sagdjup.ts';
import { overhoppad } from './bygg.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import type { P2 } from './plangeometri.ts';

// Samma parameter som validera.ts (den som definieras först gäller; definitionen är identisk).
definieraParameter({
  namn: 'UNDERFLUR_MIN_DELLANGD',
  varde: 744,
  enhet: 'mm',
  kalla: '09 §8 (korpus): underflur aldrig på delar < 744 mm (65) eller < 772 mm (62); bara med X1 och X2 på 430',
  text: 'Underfluren (62/65/66) används inte på delar kortare än så',
});

export function camKomponent(k: Komponent, del: Del, val: { tvasidigFrasning?: boolean; slutkap?: boolean } = {}): CamResultat<Bana> {
  const r = camKomponentInre(k, del, val.tvasidigFrasning !== false, val.slutkap === true);
  // Underfluren används inte på korta delar (09 §8). En komponent som bara underfluren når hoppas över med flagga i
  // stället för att hela bearbetningen avvisas: övriga komponenter görs (Funktion_X_037_X_120_60, 400 mm: blad 1–3
  // med skivfräsen 102 ovanifrån och från sidorna, blad 4 nedåt överhoppat – som WuPWorks utelämnar, 09 §1.2).
  if (r.ok && del.langd < param('UNDERFLUR_MIN_DELLANGD') && r.banor.some((b) => b.linje === 'underflur')) {
    return {
      ok: true,
      banor: r.banor.map((b) =>
        b.linje === 'underflur' ? overhoppad(b.verktyg, b.linje, (b.xrMin + b.xrMax) / 2, `${b.text}: underfluren används inte på delar kortare än ${fmt(param('UNDERFLUR_MIN_DELLANGD'))} mm (09 §8)`) : b,
      ),
    };
  }
  return r;
}

function camKomponentInre(k: Komponent, del: Del, tvasidigFrasning: boolean, slutkap: boolean): CamResultat<Bana> {
  try {
    switch (k.typ) {
      case 'snitt':
        return sagaSnitt(
          {
            R: delTillProgram(k.plan.R, del),
            N: unit(riktningDelTillProgram(k.plan.N, del)),
            inom: k.inom ? konvexTillProgram(k.inom, del) : undefined,
            kalla: k.kalla,
            text: `${k.kalla} snitt`,
            ...(k.bryggor?.length ? { bryggor: k.bryggor } : {}),
            ...(k.fard ? { fard: unit(riktningDelTillProgram(k.fard, del)) } : {}),
            ...(slutkap ? { slutkap } : {}),
          },
          del,
        );
      case 'ficka':
        return ficka(k, del, tvasidigFrasning);
      case 'borr':
        return borra(
          {
            start: delTillProgram(k.cyl.start, del),
            axel: unit(riktningDelTillProgram(k.cyl.axel, del)),
            djup: k.cyl.djup,
            diameter: k.cyl.diameter,
            genom: k.genom,
            text: `${k.kalla} borrning Ø${k.cyl.diameter}`,
          },
          del,
        );
      case 'markering':
        return markera(k, del, `${k.kalla} märkning`);
    }
  } catch (e) {
    return { ok: false, orsak: `${k.kalla}: ${(e as Error).message}` };
  }
}

export function konvexTillProgram(k: Konvex, del: Del): Konvex {
  return { plan: k.plan.map((p) => ({ R: delTillProgram(p.R, del), N: unit(riktningDelTillProgram(p.N, del)) })) };
}

function ficka(k: Extract<Komponent, { typ: 'ficka' }>, del: Del, tvasidigFrasning: boolean): CamResultat<Bana> {
  const text = `${k.kalla} ficka`;
  if (k.kontur.length < 3) return { ok: false, orsak: `${text}: konturen har färre än tre hörn` };
  const R = delTillProgram(k.golv.R, del);
  const n = unit(riktningDelTillProgram(k.golv.N, del));
  const kontur = k.kontur.map((p) => delTillProgram(p, del));
  if (riktningFor(n) === 'snett') return sagaFicka(k, { golvR: R, golvN: n, kontur }, del, text);
  // Golvplanets bas: e1 längs balken när det går (fickans rader blir då längs eller tvärs balken).
  const ref: Vek3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const e1 = unit(sub(ref, mul(n, dot(ref, n))));
  const e2: Vek3 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
  const bas = { o: R, e1, e2, n };
  const till2 = (p: Vek3): P2 => [dot(sub(p, R), e1), dot(sub(p, R), e2)];
  const f: Fickmal = {
    bas,
    kontur: kontur.map(till2),
    oppen: k.oppen,
    oar: (k.oar ?? []).map((o) => o.map((p) => till2(delTillProgram(p, del)))),
    djup: k.djup,
    vaggVinkel: k.vaggVinkel ?? 0,
    hornradie: k.hornradie ?? 0,
    text,
  };
  const rikt = riktningFor(n);
  // En bana som kräver att delen redan är avskild bakom (Bana.efterSlutkap: aggregatet i råämnets rest bakom bakänden,
  // fras.ts) tas direkt bara när planeraren kan köra den efter slutkapet (SKIVA_BAKANDE_EFTER_SLUTKAP = 1). Annars
  // prövas resten av listan först (genomgående ovanifrån, kapat djup …), och den flaggade banan blir reserv i stället för
  // ett fel – ett fel här lät validera.ts falla tillbaka på fas 1:s förenklade urtag [V: KLYKA-TEST-2 #0, 4-030-2 från
  // bakänden: 104 ovanifrån på fel höjd, 63 700 mm³ överskär].
  let reserv: CamResultat<Bana> | null = null;
  const tag = (x: CamResultat<Bana> | null | undefined): CamResultat<Bana> | null => {
    if (!x?.ok) return null;
    if (param('SKIVA_BAKANDE_EFTER_SLUTKAP') >= 1 || !x.banor.some((b) => b.efterSlutkap)) return x;
    reserv ??= x;
    return null;
  };
  // 0. Laxstjärtstapp i delens ände: Flex5 108 runt tappen från änden, som WuPWorks (fras.ts flex5Tapp). Går den
  //    inte tar kedjan nedan över (206).
  const fx = tag(flex5Tapp(f, del));
  if (fx) return fx;
  // 1. Skivfräsen 102/62 för genomgående rektangelfickor (09 §6).
  const s = skivficka(f, del);
  const s1 = tag(s);
  if (s1) return s1;
  // 2. Fräsarna: 104/105/107 ovanifrån, 106/206 från sidan, 65 underifrån.
  const r = frasaFicka(f, del);
  const r1 = tag(r);
  if (r1) return r1;
  const rOrsak = r.ok ? '' : r.orsak;
  // 3. Genom hela höjden från sidan: genomgående ficka från den vinkelräta sidan (ovanifrån), som WuPWorks "TA 1" (09 §2.5).
  const g = rikt === 'sida' && !f.oar.length && Math.abs(f.vaggVinkel) < 0.5 ? genomgaende(kontur, k.oppen, n, k.djup, f.hornradie, del, text) : null;
  if (g) {
    const sg = tag(skivficka(g, del));
    if (sg) return sg;
    const rg = tag(frasaFicka(g, del));
    if (rg) return rg;
    const franTva = tvasidigFrasning && tag(genomgaendeFranTvaSidor(g, del, text));
    if (franTva) return franTva;
  }
  // 4. Inget verktyg når hela djupet: WuPWorks reservlista för fallet (WuPWorks.ini [ProcessingStrategies], profilen
  //    Default Stapel, 10 §3) i tur och ordning, första som lyckas vinner, 0/1 stoppar. Strategin står i flaggan.
  const villkor = taVillkor(f);
  for (const id of TA_LISTOR[villkor]) {
    if (id === 0 || id === 1) break;
    const namn = `WuPWorks TA.${villkor} → ${id} ${TA_NAMN[id] ?? ''}`.trim();
    if (id === 5 || id === 15 || id === 21) {
      // Sågklingan i lager (t5frRaum): bara från sidan och inom sågdjupstabellens 161 mm (09 §2.3, 10 §5.4).
      if (rikt !== 'sida' || k.djup > sagfickaSida() + 1e-6) continue;
      const sf = sagaFicka(k, { golvR: R, golvN: n, kontur }, del, text);
      if (sf.ok) {
        for (const b of sf.banor) b.text += ` (${namn})`;
        return sf;
      }
    } else if (id === 13) {
      const kapat = tag(kapaFicka(g ?? f, del, namn));
      if (kapat) return kapat;
    } else if (id === 4) {
      // WuPWorks 4.10.0.51, 0x00dffc90: den invändiga regeln prövar 6, 13 och 15.
      // ID 4 hoppas över även om profilen listar det före stoppet.
      if (villkor === 'InboardPocketToolNotAvailable') continue;
      // Bara när det är djupet som inget verktyg når ("Kein Werkzeug vorhanden"); kan vår CAM inte forma fickan alls
      // (konturen, väggvinkeln) ska orsaken synas i stället för att fickan döljs bakom en märkning [T].
      if (!/djup/.test(rOrsak)) continue;
      const m = markeraFicka(k, del, text, namn);
      if (m?.ok) return m;
    }
    // Övriga (6 dela fickan, 29 …) är inte gjorda här: nästa i listan.
  }
  if (reserv) return reserv;
  return s && !s.ok ? { ok: false, orsak: `${rOrsak}; ${s.orsak}` } : r;
}

/** WuPWorks villkor för en ficka som inget verktyg når hela djupet (10 §3; namnen ur WuPWorks.ini). */
type TaVillkor = 'PocketToolNotAvailable' | 'InboardPocketToolNotAvailable' | 'RotationAnglePocketToolNotAvailable' | 'ShearAnglePocketToolNotAvailable';

/** Aktiva listor i WuPWorks.ini [ProcessingStrategies] = profilen Default Stapel (10 §3) [V]. */
export const TA_LISTOR: Record<TaVillkor, number[]> = {
  PocketToolNotAvailable: [13, 4, 1, 21, 6],
  InboardPocketToolNotAvailable: [6, 13, 4, 1, 21],
  RotationAnglePocketToolNotAvailable: [15, 5, 13, 4, 1, 21, 29],
  ShearAnglePocketToolNotAvailable: [5, 13, 4, 1, 21, 15],
};

/** TA-strategiernas namn i WuPWorks GUI (10 §1). */
const TA_NAMN: Record<number, string> = {
  4: 'Markieren',
  5: 'Bearbeitung mit Sägeblatt zerspanen',
  6: 'Taschen aufspalten',
  13: 'Verfügbare Fräser Nutzlänge verwenden',
  15: 'Mit flanschlosem Sägeblatt produzieren',
  21: 'Bearbeitung mit Sägeblatt zerspanen (Verfügbaren Sägeblattradius nutzen)',
};

/**
 * Fickans villkor ur konturen i golvplanet (e1 längs balken): gescherte (parallellogram, grannkanter inte vinkelräta),
 * gedrehte (kanterna vridna mot balken), innenliegende (ingen öppen kant), annars vanlig [T: WuPWorks egen
 * klassning är inte avläst; kanterna < 5 mm (hörnbågar) räknas inte].
 */
function taVillkor(f: Fickmal): TaVillkor {
  const m = f.kontur.length;
  const kanter: P2[] = [];
  for (let i = 0; i < m; i++) {
    const a = f.kontur[i];
    const b = f.kontur[(i + 1) % m];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l >= 5) kanter.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
  }
  for (let i = 0; i < kanter.length; i++) {
    const a = kanter[i];
    const b = kanter[(i + 1) % kanter.length];
    const c = Math.abs(a[0] * b[0] + a[1] * b[1]);
    if (c > 0.01 && c < 0.999) return 'ShearAnglePocketToolNotAvailable';
  }
  if (kanter.some((k) => Math.min(Math.abs(k[0]), Math.abs(k[1])) > 0.01)) return 'RotationAnglePocketToolNotAvailable';
  if (!f.oppen.some((o) => o)) return 'InboardPocketToolNotAvailable';
  return 'PocketToolNotAvailable';
}

/**
 * TA 4 "Markieren": fickan görs inte; konturen ritas med markeraren på ytan (31 ovanifrån, 32/34 från sidorna), som
 * WuPWorks när strategin står före stoppet (10 §4). Banan flaggas som ofullständig (djupet 0). null = ingen markerare
 * når ytan (underifrån, ändarna).
 */
function markeraFicka(k: Extract<Komponent, { typ: 'ficka' }>, del: Del, text: string, namn: string): CamResultat<Bana> | null {
  const N = k.golv.N;
  const sida = [1, 2, 3, 4].find((s) => dot(sidram(s, del.btlHojd, del.btlBredd).ez, N) > 0.99);
  if (!sida) return null;
  const yta = k.kontur.map((p) => add(p, mul(N, k.djup)));
  const linjer = yta.map((a, i) => ({ a, e: yta[(i + 1) % yta.length] })).filter((l) => Math.hypot(l.e[0] - l.a[0], l.e[1] - l.a[1], l.e[2] - l.a[2]) > 0.5);
  const r = markera({ typ: 'markering', sida, linjer, kalla: k.kalla }, del, `${text} (konturen märkt)`);
  if (!r.ok) return null;
  const t = `ersatt med märkning av konturen (${namn})`;
  for (const b of r.banor) {
    b.ofullstandig = { typ: 'kapat', fran: k.djup, till: 0, text: t };
    b.text += ` – OFULLSTÄNDIG: ${t}`;
  }
  return r;
}

/**
 * Sågfickans största djup från sidan: WuPWorks sågdjupstabell (sagdjup.ts) för stående klinga vinkelrätt mot sidan,
 * C-raden θ = 90: 275 − 114 = 161 mm (10 §5.4). Ahlstrand d165 gav KP32 160,8 och väggar till 161 (09 §2.3); de
 * 0,2 mm är inte förklarade [T]. Varje lager prövas dessutom mot tabellen i sag.ts.
 */
export const sagfickaSida = (): number => maxSagdjup(0, 90);

/**
 * Kapa fickans djup till det första verktygets gräns (skivfräsen 91/54, 104 → 119, 106 → 109, övriga skärlängden) och
 * höj golvet lika mycket. Banan får flaggan `ofullstandig: kapat` (09 §1.2: 106 → 109, 104 → 119, 62 → 54).
 */
function kapaFicka(f: Fickmal, del: Del, strategi = ''): CamResultat<Bana> | null {
  const s = skivficka(f, del, true);
  if (s?.ok) {
    if (strategi) for (const b of s.banor) b.text += ` (${strategi})`;
    return s;
  }
  const kand = fickverktyg(riktningFor(f.bas.n), f.vaggVinkel);
  if (typeof kand === 'string') return null;
  for (const v of kand) {
    const marginal = v.nr === 104 || v.nr === 106 ? 1 : Math.abs(f.vaggVinkel - 15) < 0.5 ? 2 : 0;
    const grans = v.skarlangd - marginal;
    if (f.djup <= grans) continue;
    const lyft = f.djup - grans;
    const fk: Fickmal = { ...f, bas: { ...f.bas, o: add(f.bas.o, mul(f.bas.n, lyft)) }, djup: grans };
    const r = planeraFicka(fk, { v, riktning: riktningFor(f.bas.n) }, del);
    if (!r.ok) continue;
    const text = `djupet kapat från ${fmt(f.djup)} till ${fmt(grans)} mm (verktyg ${v.nr}, ${strategi || 'som WuPWorks'})`;
    for (const b of r.banor) {
      b.ofullstandig = { typ: 'kapat', fran: f.djup, till: grans, text };
      b.text += ` – OFULLSTÄNDIG: ${text}`;
    }
    return r;
  }
  return null;
}

/**
 * Ficka med lodrätt golv (vågrät normal n) som går genom hela höjden: konturens kanter i ovan- och undersidan är öppna
 * och väggarna lodräta. Som WuPWorks "TA 1" (09 §2.1, Laghem A030 §2.4): fotavtrycket i (x, y) = golvets överkant och
 * samma kant förskjuten djupet längs n, fräst ovanifrån med golvet på undersidan (z = 0, aldrig under delen).
 */
function genomgaende(kontur: Vek3[], oppen: boolean[], n: Vek3, djup: number, hornradie: number, del: Del, text: string): Fickmal | null {
  const h = del.hojd;
  const tol = 0.5;
  if (!kontur.every((p) => Math.abs(p[2]) < tol || Math.abs(p[2] - h) < tol)) return null;
  const m = kontur.length;
  const ovan: number[] = [];
  for (let i = 0; i < m; i++) {
    const a = kontur[i];
    const b = kontur[(i + 1) % m];
    const vagrat = Math.abs(a[2] - b[2]) < tol;
    if (vagrat && !oppen[i]) return null; // en stängd kant i ovan- eller undersidan: fickan går inte igenom
    if (Math.abs(a[2] - h) < tol) ovan.push(i);
  }
  if (ovan.length !== 2) return null;
  // Väggarna måste vara lodräta: varje övre hörn har en undre tvilling rakt under (annars når en lodrät fräs inte).
  for (let i = 0; i < m; i++) {
    const a = kontur[i];
    const b = kontur[(i + 1) % m];
    if (Math.abs(a[2] - b[2]) >= tol && Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.1) return null;
  }
  // Lodräta kanter: från varje övre hörn till dess undre tvilling.
  const lodratOppen = (i: number): boolean => {
    const fore = (i - 1 + m) % m;
    return Math.abs(kontur[fore][2] - h) >= tol ? oppen[fore] : oppen[i];
  };
  const [i0, i1] = ovan;
  const P = kontur[i0];
  const Q = kontur[i1];
  const nh = unit([n[0], n[1], 0]);
  const o: Vek3 = [P[0], P[1], 0];
  const två = (p: Vek3): P2 => [p[0] - o[0], p[1] - o[1]];
  const fot: P2[] = [två(P), två(Q), två(add(Q, mul(nh, djup))), två(add(P, mul(nh, djup)))];
  return {
    bas: { o, e1: [1, 0, 0], e2: [0, 1, 0], n: [0, 0, 1] },
    kontur: fot,
    oppen: [false, lodratOppen(i1), true, lodratOppen(i0)],
    oar: [],
    djup: h,
    vaggVinkel: 0,
    hornradie,
    text: `${text} (genomgående ovanifrån, som WuPWorks TA 1)`,
  };
}

/** Fräs en genomgående ficka i samma uppläggning när överfräsen inte når hela höjden. */
function genomgaendeFranTvaSidor(f: Fickmal, del: Del, text: string): CamResultat<Bana> | null {
  const over = verktyg(104);
  const under = verktyg(65);
  if (!over.aktiv || !under.aktiv || del.langd < param('UNDERFLUR_MIN_DELLANGD')) return null;
  const ovanDjup = over.skarlangd - 1;
  const kvar = f.djup - ovanDjup;
  // Passen överlappar så att inget skikt blir kvar där banorna möts.
  const underDjup = kvar + 0.5;
  if (kvar <= 0 || underDjup > under.skarlangd) return null;

  const ovan = planeraFicka({
    ...f, bas: { ...f.bas, o: add(f.bas.o, [0, 0, kvar]) }, djup: ovanDjup,
    text: `${text} (genomgående, första passet ovanifrån)`,
  }, { v: over, riktning: 'ovan' }, del);
  if (!ovan.ok) return null;
  const nedan = planeraFicka({
    ...f,
    bas: { ...f.bas, o: add(f.bas.o, [0, 0, underDjup]), e2: [0, -1, 0], n: [0, 0, -1] },
    kontur: f.kontur.map(([x, y]) => [x, -y]),
    djup: underDjup,
    text: `${text} (genomgående, färdigfräsning underifrån)`,
  }, { v: under, riktning: 'under' }, del);
  if (!nedan.ok) return null;
  const banor = [...ovan.banor, ...nedan.banor];
  return banor.some((b) => b.ofullstandig) ? null : { ok: true, banor };
}

