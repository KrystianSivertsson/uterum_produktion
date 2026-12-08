/**
 * Fräsning och borrning med spindeln BE3 och underfluren 122:
 *   ovanifrån   vertikala fräsar 104/105, laxstjärt 107, borrar 110–113 (t5FrTav/_V2, t5Bo/_V2)
 *   från sidorna och ändarna  vinkelaggregaten 106 (fräs) / 206 (laxstjärt) / 202 (borr Ø8), vridna med C2 åt valfritt
 *               vågrätt håll (t5FrTah/_V2, t5FrTahRbe2, t5_TaZ_32)
 *   underifrån  underfluren 65 (t5FrTau_3, t5FrPP med verktyg 65); 66 är inte aktivt (tools.xml ToolActive=false)
 *
 * Fickstrategi (förenklad t5FrTa): giltiga verktygscentrum i golvplanet = konturen med de stängda kanterna förskjutna
 * radien inåt och de öppna radien + 2 mm utåt, minus öarna förstorade med radien. Rader längs fickans längsta kant med
 * sidosteg FRAS_STEGOVER·D, djupsteg FRAS_DJUPSTEG, sedan ett konturvarv längs väggarna och runt öarna på varje djup.
 * Mellan rader går verktyget kvar på djupet om förbindelsen är giltig, annars upp till säkerhetsavståndet.
 * Laxstjärt (vaggVinkel 15°): bara från en öppen sida, rader vinkelrätt mot den och tillbaka samma väg (underskäret
 * gör att verktyget inte kan lyftas i fickan).
 */

import type { Del, Vek3 } from '../del.ts';
import type { Avverkning, CamResultat } from '../komponent.ts';
import { add, dot, inuti, inutiCylinder, mul, sub, unit } from '../processer/vektor.ts';
import { processgeometri } from '../processer/index.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import { fmt } from '../instr.ts';
import { borrFor, verktyg, type Verktyg } from '../maskindata.ts';
import { programTillDel, spindelAxlar, underflurAxlar, type Axelvarden, type Axelmal } from './kinematik.ts';
import { Banbyggare, kontrolleraLage, overhoppad } from './bygg.ts';
import { ladaFor, restBakom } from './sag.ts';
import {
  area,
  avstandLada,
  avstandPolygon,
  cylinderILada,
  d2,
  iKonvex,
  klipp,
  segmentILada,
  till3,
  type Halvplan,
  type Lada,
  type P2,
  type Planbas,
} from './plangeometri.ts';
import type { Bana } from './banor.ts';

definieraParameter({
  namn: 'SKIVA_BAKANDE_EFTER_SLUTKAP',
  // 1 sedan 2026-11-30 (C2): planeraren kör efterSlutkap-banor efter slutkapet med X2 och resten undandragen (plan.ts
  // efterBana, t5Sg_3 N2020–N2027) – B4:s förslag när planeraren klarar det.
  varde: 1,
  enhet: '0/1',
  kalla:
    '09 §6 och uterumxtakstolarx2026x10.MPR rad 711 → 812 [V]: WuPWorks gör 102 med Freischneiden mot delens bakände (KP97 = 1) efter slutkapet (KP90 = 11); 09 §7 t5FrTah N0093–N0099 [V]: spri 6 (bakändens ändyta) bara med X2, dvs. efter slutkapet',
  text: '1 = planeraren kör banor med flaggan efterSlutkap efter slutkapet; 0 = inget aggregat (102/202, 106/206, hållare) får stå i råämnet bakom delens bakände (då görs bearbetningen på annat sätt eller hoppas över)',
});

/** En ficka i programramen: golvets bas (o på golvet, n = golv.N mot verktyget) och konturen i (e1, e2). */
export interface Fickmal {
  bas: Planbas;
  kontur: P2[];
  oppen: boolean[];
  oar: P2[][];
  djup: number;
  vaggVinkel: number;
  hornradie: number;
  text: string;
}

export type Riktning = 'ovan' | 'under' | 'sida' | 'snett';

/** Största hörnradie som alltid godtas (Avverkning.hornTolerans 13 mm = Ø25/2 + 0,5, komponent.ts). */
const HORN_TOLERANS = 12.5;
const VINKEL_TOL = Math.sin((0.1 * Math.PI) / 180);
/** Vinkelaggregatets hus: lodrät cylinder kring C-axeln från verktygsaxeln − 30 mm upp till spindelnosen (tvillingens kropp, src/twin/kinematik.ts) [T: husets mått saknas]. */
export const HUS_UNDER_AXEL = 30;

/**
 * Husets radie: hVersats − 2 som tvillingen, men högst 57 för 102/202-aggregatet [T: WuPWorks kör 102 från sidan till
 * 91,38 mm (takstol_andbit_56x225.MPR rad 258, 09 §7), då står C-axeln 150 − 91,38 = 58,6 mm från ytan].
 */
export function husRadie(v: Verktyg): number {
  const r = Math.max(1, (v.hVersats ?? 0) - 2);
  return v.nr === 102 || v.nr === 202 ? Math.min(r, 57) : r;
}
/** Aggregaten med två utgångar: samma C-axel och OffsetZ, OffsetC 180° isär (maskindata.ts, wz_db86 MainTool). */
export const AGGREGAT_SYSKON: Readonly<Record<number, number>> = { 102: 202, 202: 102, 106: 206, 206: 106 };
/** Aggregatets arm från C-axeln ut till verktygets bas (hVersats lång, längs verktygsriktningen) [T]. */
export const AGGREGATARM_RADIE = 30;
/** Steg (mm) när aggregatets och hållarens lägen prövas längs en rörelse mellan två banpunkter. */
const SVEPSTEG = 5;

/**
 * Var aggregatet (vinkelaggregatets C-axelpunkt `ref`, verktygsriktningen `t` från C-axeln mot spetsen, vågrät) eller
 * ett vertikalt verktygs hållare (`ref` = spetsen) står. Samma kroppar som tvillingen (src/twin/kinematik.ts).
 */
export interface Aggregatlage {
  v: Verktyg;
  ref: Vek3;
  t: Vek3;
}

/** Största x för cylindern från p0 längs enhetsriktningen a (längd L, radie r). */
function xMaxCylinder(p0: Vek3, a: Vek3, r: number, L: number): number {
  return Math.max(p0[0], p0[0] + a[0] * L) + r * Math.sqrt(Math.max(0, 1 - a[0] * a[0]));
}

/** Kropparna utom den skärande delen: [namn, bas, riktning, radie, längd] (huset lodrätt uppåt från axeln − 30). */
function aggregatKroppar(l: Aggregatlage): [string, Vek3, Vek3, number, number][] {
  const v = l.v;
  if (v.axel === 'ned') return [[`hållaren till verktyg ${v.nr}`, add(l.ref, [0, 0, v.skarlangd]), [0, 0, 1], v.kollRadie, Math.max(0, v.kollLangd - v.skarlangd)]];
  const h = v.hVersats ?? 0;
  const ut: [string, Vek3, Vek3, number, number][] = [
    [`aggregathuset till verktyg ${v.nr}`, add(l.ref, [0, 0, -HUS_UNDER_AXEL]), [0, 0, 1], husRadie(v), -v.offsetZ + HUS_UNDER_AXEL],
    [`aggregatets arm till verktyg ${v.nr}`, l.ref, l.t, AGGREGATARM_RADIE, Math.max(1, h)],
  ];
  // Verktygets egen icke skärande del: skivans nav (radien − EffectiveRadius 91) eller fräsens/borrens skaft.
  // Flex5 108 är en laxstjärtsfräs (tvillingen: kroppen bakom skärlängden, radien vid skärlängdens slut).
  if (v.nr === 108) ut.push([`kroppen till verktyg ${v.nr}`, add(l.ref, mul(l.t, h)), l.t, v.diameter / 2 - v.skarlangd * Math.tan((15 * Math.PI) / 180), Math.max(1, v.langd - v.skarlangd)]);
  else if (v.axel === 'skiva') ut.push([`navet till verktyg ${v.nr}`, add(l.ref, mul(l.t, h)), l.t, Math.max(1, v.diameter / 2 - (v.maxDjup ?? v.skarlangd)), v.langd]);
  else if (v.langd > v.skarlangd) ut.push([`skaftet till verktyg ${v.nr}`, add(l.ref, mul(l.t, h)), l.t, v.diameter / 2, v.langd - v.skarlangd]);
  const nr = AGGREGAT_SYSKON[v.nr];
  if (nr !== undefined) {
    // Syskonutgången pekar åt motsatt håll och roterar med (tvillingen: SYSKON): arm, skaft och verktyg (för skivan 102 hela skivan).
    const s = verktyg(nr);
    const ts = mul(l.t, -1);
    const hs = s.hVersats ?? 0;
    ut.push([`aggregatets arm till verktyg ${s.nr}`, l.ref, ts, AGGREGATARM_RADIE, Math.max(1, hs)]);
    ut.push([`verktyg ${s.nr} (aggregatets andra utgång)`, add(l.ref, mul(ts, hs)), ts, s.diameter / 2, s.langd]);
  }
  return ut;
}

/** Så långt innanför lådans rand en kropp ska nå för att räknas som i den (tvillingen: KONTAKT_INNE 0,05 mm). */
const AGGREGAT_INNE = 0.1;

/** Lodrät cylinder (bas p0, höjd L uppåt, radie r) i lådan, exakt (platta ändar som tvillingens kropp). */
function lodratILada(p0: Vek3, L: number, r: number, l: Lada): boolean {
  if (p0[2] >= l.max[2] || p0[2] + L <= l.min[2]) return false;
  const dx = Math.max(l.min[0] - p0[0], 0, p0[0] - l.max[0]);
  const dy = Math.max(l.min[1] - p0[1], 0, p0[1] - l.max[1]);
  return Math.hypot(dx, dy) < r;
}

/**
 * Aggregatets kroppar (huset, armen, syskonutgången; vertikala verktyg: hållaren ovanför skärlängden) i lådan `l`:
 * namnet på den första kroppen som når in (mer än AGGREGAT_INNE), annars null. Snabbt nej när lådan ligger utom räckhåll.
 */
export function aggregatILada(a: Aggregatlage, l: Lada): string | null {
  const kroppar = aggregatKroppar(a);
  const rackvidd = Math.max(...kroppar.map(([, p0, , r, L]) => Math.hypot(p0[0] - a.ref[0], p0[1] - a.ref[1], p0[2] - a.ref[2]) + L + r));
  if (avstandLada(a.ref, l) > rackvidd) return null;
  const k = AGGREGAT_INNE;
  const inre: Lada = { min: [l.min[0] + k, l.min[1] + k, l.min[2] + k], max: [l.max[0] - k, l.max[1] - k, l.max[2] - k] };
  for (const [namn, p0, d, r, L] of kroppar) {
    const lodrat = Math.abs(d[0]) < 1e-9 && Math.abs(d[1]) < 1e-9 && d[2] > 0;
    if (lodrat ? lodratILada(p0, L, r, inre) : cylinderILada(p0, d, r, L, inre, 2)) return namn;
  }
  return null;
}

/** Hur långt (x) aggregatets kroppar och verktyget når, för att planeraren ska kunna dra undan råämnets rest. */
export function aggregatXMax(a: Aggregatlage): number {
  let x = Math.max(...aggregatKroppar(a).map(([, p0, d, r, L]) => xMaxCylinder(p0, d, r, L)));
  const v = a.v;
  if (v.axel === 'ned') return Math.max(x, a.ref[0] + v.diameter / 2);
  const h = v.hVersats ?? 0;
  x = Math.max(x, xMaxCylinder(add(a.ref, mul(a.t, h)), a.t, v.diameter / 2, v.langd));
  return x;
}

/**
 * Råämnets rest bakom delens bakände (restBakom: sitter kvar tills slutkapet) längs banans rörelser: prövar varje
 * aggregatläge och lägen var SVEPSTEG mm mellan två på varandra följande. null = fritt; annars kroppen som når in och
 * hur långt bortom delens bakände aggregatet når (för planeraren, Bana.efterSlutkapFri).
 */
export function aggregatIRestenLangs(lagen: Aggregatlage[], del: Del): { namn: string; fri: number } | null {
  const lada = ladaFor(del);
  const rest = restBakom(lada);
  let namn: string | null = null;
  let xMax = Number.NEGATIVE_INFINITY;
  const prova = (a: Aggregatlage): void => {
    const n = aggregatILada(a, rest);
    if (n) {
      namn ??= n;
      xMax = Math.max(xMax, aggregatXMax(a));
    }
  };
  for (let i = 0; i < lagen.length; i++) {
    const a = lagen[i];
    prova(a);
    const b = lagen[i + 1];
    if (!b) continue;
    const L = Math.hypot(b.ref[0] - a.ref[0], b.ref[1] - a.ref[1], b.ref[2] - a.ref[2]);
    const n = Math.ceil(L / SVEPSTEG);
    for (let k = 1; k < n; k++) prova({ v: a.v, t: a.t, ref: add(a.ref, mul(sub(b.ref, a.ref), k / n)) });
  }
  if (!namn) return null;
  // Alla lägen som når bortom bakänden räknas för avståndet (även de som inte når in i resten).
  for (const a of lagen) xMax = Math.max(xMax, aggregatXMax(a));
  return { namn, fri: Math.max(0, xMax - lada.max[0]) };
}

/**
 * Resultatet av restprövningen för en bana: fritt, banan körs efter slutkapet (flaggan Bana.efterSlutkap) eller felet.
 * `avvisa` = banan har en reserv i CAM (skivfräsen 102: fräsarna 106/104): utan SKIVA_BAKANDE_EFTER_SLUTKAP avvisas den
 * då, så att reserven tar över. Fräsar och borrar (106/206/202, vertikala hållare) flaggas alltid: ändbearbetning i
 * bakänden (spri 6) går bara efter slutkapet (t5FrTah N0093–N0099 [V]), och ett avvisat fräsförsök skulle ge kedjan
 * fel så att validera.ts föll tillbaka på fas 1:s förenklade urtag (KLYKA-TEST-2 #0, 4-030-2 från änden: 104 ovanifrån
 * på fel höjd, 63 700 mm³ överskär). Planeraren som inte känner flaggan kör banan före slutkapet som förut.
 */
export function efterSlutkapEllerFel(lagen: Aggregatlage[], del: Del, text: string, avvisa = true): { efter: false } | { efter: true; fri: number } | { fel: string } {
  const r = aggregatIRestenLangs(lagen, del);
  if (!r) return { efter: false };
  if (!avvisa || param('SKIVA_BAKANDE_EFTER_SLUTKAP') >= 1) return { efter: true, fri: r.fri };
  return {
    fel: `${text}: ${r.namn} skulle gå in i råämnets rest bakom delens bakände – går bara efter slutkapet (WuPWorks: Freischneiden KP97 = 1 och spri 6 med X2), vilket planeraren inte gör (SKIVA_BAKANDE_EFTER_SLUTKAP = 0)`,
  };
}
const UNDERFLUR_SVANG_Y3 = 1200; // motor 2 svängs bara i Y3 ∈ (800, 1600) (02 §9, GED_122_Schwenkbereich) [T: läget]
const UNDERFLUR_FRI = 7.5; // t5FrvPP N0111 "Z = 0 + DIST_Z/2" under balken
/** WuPWorks.ini:35 ZapfenlochTiefeOffset = 2: laxstjärtsdelen fräses 2 mm djupare än P11 (09 §4). */
export const LAX_EXTRA = 2;
/** Minsta hål som cirkelfräses med 106 från sidan eller änden: korpusen har bara Ø30–Ø44 (09 §3). */
export const CIRKEL_106_MIN = 30;

/** Varifrån verktyget kommer för en yta med utåtnormalen n (programram). */
export function riktningFor(n: Vek3): Riktning {
  if (n[2] > 1 - VINKEL_TOL * VINKEL_TOL) return 'ovan';
  if (n[2] < -1 + VINKEL_TOL * VINKEL_TOL) return 'under';
  if (Math.abs(n[2]) < VINKEL_TOL) return 'sida';
  return 'snett';
}

/** Verktygskandidater för en ficka, största först. */
export function fickverktyg(r: Riktning, vaggVinkel: number): Verktyg[] | string {
  const lax = Math.abs(vaggVinkel - 15) < 0.5;
  if (!lax && Math.abs(vaggVinkel) > 0.5) return `väggvinkeln ${fmt(vaggVinkel)}° finns inte bland fräsarna (0° eller laxstjärt 15°)`;
  switch (r) {
    case 'ovan':
      return lax ? [verktyg(107)] : [verktyg(104), verktyg(105)];
    case 'sida':
      return lax ? [verktyg(206)] : [verktyg(106)];
    case 'under':
      return lax ? [verktyg(66)] : [verktyg(65)];
    default:
      return 'golvet lutar – ingen fräs når det vinkelrätt';
  }
}

// ── Fickans giltiga område ──────────────────────────────────────────────────────────────────────────────

interface Omrade {
  V: P2[];
  oar: P2[][];
  r: number;
  giltig: (c: P2) => boolean;
}

/** Utåtnormal för kanten a → b i en moturs polygon. */
export function utat(a: P2, b: P2): P2 {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[1] - a[1]) / L, -(b[0] - a[0]) / L];
}

export function moturs(p: P2[], o?: boolean[]): { p: P2[]; o: boolean[] } {
  if (area(p) >= 0) return { p, o: o ?? p.map(() => false) };
  const q = [...p].reverse();
  // Kant i (i → i+1) blir kant (n−2−i) efter vändning.
  const n = p.length;
  const oo = o ? q.map((_, j) => o[(n - 2 - j + n) % n]) : q.map(() => false);
  return { p: q, o: oo };
}

function arKonvex(p: P2[]): boolean {
  let tecken = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    const c = p[(i + 2) % p.length];
    const k = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(k) < 1e-9) continue;
    if (tecken === 0) tecken = Math.sign(k);
    else if (Math.sign(k) !== tecken) return false;
  }
  return true;
}

function omrade(f: Fickmal, r: number): Omrade | string {
  const { p: K, o: oppen } = moturs(f.kontur, f.oppen);
  if (!arKonvex(K)) return 'konturen är inte konvex – stöds inte';
  const S = 1e6;
  let V: P2[] = [
    [-S, -S],
    [S, -S],
    [S, S],
    [-S, S],
  ];
  for (let i = 0; i < K.length; i++) {
    const a = K[i];
    const b = K[(i + 1) % K.length];
    const m = utat(a, b);
    const hp: Halvplan = { g: m, h: d2(m, a) + (oppen[i] ? r + 2 : -(r - 0.01)) };
    V = klipp(V, hp);
  }
  if (V.length < 3) return `fickan är smalare än verktyget Ø${fmt(2 * r)}`;
  const oar: P2[][] = [];
  for (const o of f.oar) {
    const oo = moturs(o).p;
    if (!arKonvex(oo)) return 'ön är inte konvex – stöds inte';
    oar.push(oo);
  }
  const giltig = (c: P2): boolean => iKonvex(c, V, 1e-7) && oar.every((o) => avstandPolygon(c, o) >= r - 0.02);
  return { V, oar, r, giltig };
}

// ── Banor i golvplanet ──────────────────────────────────────────────────────────────────────────────────

type Polylinje = P2[];

/** Rader parallella med fickans längsta kant, delade runt öarna. */
function rader(om: Omrade, f: Fickmal, D: number): Polylinje[] {
  const { p: K } = moturs(f.kontur, f.oppen);
  let langst = 0;
  let u: P2 = [1, 0];
  for (let i = 0; i < K.length; i++) {
    const a = K[i];
    const b = K[(i + 1) % K.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L > langst) {
      langst = L;
      u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    }
  }
  const w: P2 = [-u[1], u[0]];
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const p of om.V) {
    lo = Math.min(lo, d2(w, p));
    hi = Math.max(hi, d2(w, p));
  }
  const n = Math.max(1, Math.ceil((hi - lo) / (param('FRAS_STEGOVER') * D)));
  const ut: Polylinje[] = [];
  for (let i = 0; i <= n; i++) {
    const v = n === 0 ? lo : lo + ((hi - lo) * i) / n;
    const vv = Math.min(hi - 1e-6, Math.max(lo + 1e-6, v));
    // Linjen p = vv·w + s·u snittad med V.
    let sLo = Number.NEGATIVE_INFINITY;
    let sHi = Number.POSITIVE_INFINITY;
    for (let k = 0; k < om.V.length; k++) {
      const a = om.V[k];
      const b = om.V[(k + 1) % om.V.length];
      const m = utat(a, b);
      // m·(vv w + s u) ≤ m·a
      const mu = d2(m, u);
      const rest = d2(m, a) - vv * d2(m, w);
      if (Math.abs(mu) < 1e-12) {
        if (rest < -1e-9) sHi = sLo - 1;
        continue;
      }
      if (mu > 0) sHi = Math.min(sHi, rest / mu);
      else sLo = Math.max(sLo, rest / mu);
    }
    if (!(sHi > sLo)) continue;
    let delar: [number, number][] = [[sLo, sHi]];
    for (const o of om.oar) delar = delar.flatMap(([a, b]) => uteslut(a, b, (s) => avstandPolygon(add2(mul2(w, vv), mul2(u, s)), o) - om.r));
    const pts = delar.filter(([a, b]) => b - a > 1e-6).map(([a, b]): Polylinje => [add2(mul2(w, vv), mul2(u, a)), add2(mul2(w, vv), mul2(u, b))]);
    if (i % 2 === 1) pts.reverse().forEach((p) => p.reverse());
    ut.push(...pts);
  }
  return ut;
}

const add2 = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul2 = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];

/** Dela [a, b] där den konvexa funktionen f(s) < 0 (avståndet till en ö minus radien). */
function uteslut(a: number, b: number, f: (s: number) => number): [number, number][] {
  // Minimum med gyllene snittet.
  let lo = a;
  let hi = b;
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 80; i++) {
    const m1 = hi - g * (hi - lo);
    const m2 = lo + g * (hi - lo);
    if (f(m1) < f(m2)) hi = m2;
    else lo = m1;
  }
  const sMin = (lo + hi) / 2;
  if (f(sMin) >= 0) return [[a, b]];
  const rot = (x0: number, x1: number): number => {
    // f(x0) ≥ 0 > f(x1) eller tvärtom
    let p = x0;
    let q = x1;
    for (let i = 0; i < 60; i++) {
      const m = (p + q) / 2;
      if (f(m) >= 0 === f(p) >= 0) p = m;
      else q = m;
    }
    return f(p) >= 0 ? p : q;
  };
  const ut: [number, number][] = [];
  if (f(a) >= 0) ut.push([a, rot(a, sMin)]);
  if (f(b) >= 0) ut.push([rot(b, sMin), b]);
  return ut;
}

/** Konturvarv: V:s rand (väggarna) och varven runt öarna (omskrivna bågar, 10° steg). */
function konturvarv(om: Omrade): Polylinje[] {
  const ut: Polylinje[] = [[...om.V, om.V[0]]];
  for (const o of om.oar) {
    const varv: P2[] = [];
    const steg = (10 * Math.PI) / 180;
    const rr = om.r / Math.cos(steg / 2);
    for (let i = 0; i < o.length; i++) {
      const prev = o[(i - 1 + o.length) % o.length];
      const p = o[i];
      const next = o[(i + 1) % o.length];
      const m1 = utat(prev, p);
      const m2 = utat(p, next);
      const a1 = Math.atan2(m1[1], m1[0]);
      let a2 = Math.atan2(m2[1], m2[0]);
      while (a2 < a1) a2 += 2 * Math.PI;
      varv.push(add2(p, mul2(m1, om.r)));
      const n = Math.ceil((a2 - a1) / steg);
      for (let k = 1; k < n; k++) {
        const a = a1 + ((a2 - a1) * k) / n;
        varv.push(add2(p, [Math.cos(a) * rr, Math.sin(a) * rr]));
      }
      varv.push(add2(p, mul2(m2, om.r)));
    }
    varv.push(varv[0]);
    // Bara de delar som ligger i V (ön kan ligga nära en vägg).
    let bit: P2[] = [];
    for (const p of varv) {
      if (om.giltig(p)) bit.push(p);
      else {
        if (bit.length > 1) ut.push(bit);
        bit = [];
      }
    }
    if (bit.length > 1) ut.push(bit);
  }
  return ut;
}

/** Den raka förbindelsen a → b är giltig hela vägen. */
function giltigSegment(om: Omrade, a: P2, b: P2): boolean {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(L));
  for (let i = 0; i <= n; i++) if (!om.giltig([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])) return false;
  return true;
}

// ── Ficka → bana ────────────────────────────────────────────────────────────────────────────────────────

interface Verktygsplats {
  v: Verktyg;
  riktning: Riktning;
}

/** Axelvärden för spetsen p (programram) med verktyget riktat mot −n. */
function axelmal(vp: Verktygsplats, p: Vek3, n: Vek3): Axelmal {
  if (vp.riktning === 'under') return underflurAxlar(vp.v, { spets: p });
  if (vp.riktning === 'sida') return spindelAxlar(vp.v, { spets: p, riktning: mul(n, -1), cNara: param('GEO_C2_GND') });
  return spindelAxlar(vp.v, { spets: p });
}

/** Kontroll för ett verktygsläge: axelgränser, boxar och vinkelaggregatets hus utanför delen. */
function kontroll(vp: Verktygsplats, p: Vek3, n: Vek3, lada: Lada, text: string): string | null {
  const m = axelmal(vp, p, n);
  if (vp.riktning === 'sida') {
    const h = husKrock(vp.v, add(p, mul(n, (vp.v.hVersats ?? 0) + vp.v.langd)), lada, text);
    if (h) return h;
  }
  const k = kontrolleraLage(m.ax);
  return k ? `${text}: verktyg ${vp.v.nr}, ${k}` : null;
}

/** Vinkelaggregatets hus kring C-axelpunkten `ref` (programram) i delen; `bort` = punkter som redan är bortfrästa. */
export function husKrock(v: Verktyg, ref: Vek3, lada: Lada, text: string, bort?: (p: Vek3) => boolean): string | null {
  const husR = husRadie(v);
  const a = add(ref, [0, 0, -HUS_UNDER_AXEL]);
  const b = add(ref, [0, 0, -v.offsetZ]);
  if (!segmentILada(a, b, lada, husR)) return null;
  if (bort && !cylinderIKvar(a, b, husR, lada, bort)) return null;
  return `${text}: vinkelaggregatets hus (verktyg ${v.nr}, radie ${fmt(husR)} kring C-axeln) skulle gå in i delen`;
}

/** Den lodräta cylindern a → b (radie r) når material som finns kvar (i lådan och inte bortfräst). */
function cylinderIKvar(a: Vek3, b: Vek3, r: number, lada: Lada, bort: (p: Vek3) => boolean): boolean {
  const n = Math.max(1, Math.ceil(Math.abs(b[2] - a[2]) / 5));
  for (let i = 0; i <= n; i++) {
    const z = a[2] + ((b[2] - a[2]) * i) / n;
    for (const rr of [0, r / 2, r])
      for (let k = 0; k < (rr ? 24 : 1); k++) {
        const p: Vek3 = [a[0] + rr * Math.cos((k * Math.PI) / 12), a[1] + rr * Math.sin((k * Math.PI) / 12), z];
        if (p.every((x, j) => x >= lada.min[j] && x <= lada.max[j]) && !bort(p)) return true;
      }
  }
  return false;
}

/** Fickan med ett givet verktyg. */
export function planeraFicka(f: Fickmal, vp: Verktygsplats, del: Del): CamResultat<Bana> {
  const v = vp.v;
  const r = v.diameter / 2;
  const lax = Math.abs(f.vaggVinkel - 15) < 0.5;
  if (!v.aktiv) return { ok: false, orsak: `${f.text}: verktyg ${v.nr} (${v.text}) är inte aktivt i tools.xml (ToolActive=false)` };
  // Laxstjärt: fräsen går ZapfenlochTiefeOffset = 2 mm djupare (WuPWorks.ini:35); P11 + 2 ≤ 35 (09 §4).
  const extra = lax ? LAX_EXTRA : 0;
  if (f.djup + extra > v.skarlangd + 1e-6) return { ok: false, orsak: `${f.text}: djupet ${fmt(f.djup)}${extra ? ` + ${extra}` : ''} mm är större än skärlängden ${fmt(v.skarlangd)} mm för verktyg ${v.nr} – hållaren skulle gå in i delen` };
  if (r > Math.max(f.hornradie, HORN_TOLERANS) + 1e-6 && !lax) return { ok: false, orsak: `${f.text}: verktyg ${v.nr} (Ø${fmt(v.diameter)}) ger större hörnradie än tillåtet (${fmt(f.hornradie)} mm)` };
  const om = omrade(f, r);
  if (typeof om === 'string') return { ok: false, orsak: `${f.text}: ${om} (verktyg ${v.nr})` };
  const lada = ladaFor(del);
  const n = f.bas.n;
  const tip = (c: P2, h: number): Vek3 => add(till3(c, f.bas), mul(n, h));
  const fri = vp.riktning === 'under' ? UNDERFLUR_FRI : param('ANFAHR_Z');
  const hFri = f.djup + fri;
  // Djupnivåer (höjd över golvet).
  const nivaer: number[] = [];
  if (lax) nivaer.push(0);
  else {
    const nDjup = Math.max(1, Math.ceil(f.djup / param('FRAS_DJUPSTEG')));
    for (let k = 1; k <= nDjup; k++) nivaer.push(f.djup - (f.djup * k) / nDjup);
  }
  // Vägar i golvplanet per nivå.
  type Drag = { typ: 'g1' | 'g0'; c: P2; h: number };
  const drag: Drag[] = [];
  let nu: { c: P2; h: number } | null = null;
  const lyft = (): void => {
    if (nu && nu.h < hFri) drag.push({ typ: 'g0', c: nu.c, h: hFri });
    if (nu) nu = { c: nu.c, h: hFri };
  };
  const till = (c: P2, h: number, om2: Omrade): void => {
    if (nu && Math.abs(nu.h - h) < 1e-9 && nu.h < hFri && giltigSegment(om2, nu.c, c) && !lax) {
      drag.push({ typ: 'g1', c, h });
    } else {
      lyft();
      drag.push({ typ: 'g0', c, h: hFri });
      drag.push({ typ: 'g1', c, h });
    }
    nu = { c, h };
  };
  if (lax) {
    const lin = laxRader(om, f, v.diameter);
    if (typeof lin === 'string') return { ok: false, orsak: `${f.text}: ${lin}` };
    // Hållaren ovanför skärlängden når ned i delen (hålet börjar P03 under ytan, 09 §4): den får bara gå där en
    // tidigare ficka har tagit bort materialet. Rader och konturvarv där den skulle gå i trä görs inte (laxDelvis
    // flaggar det som inte nås).
    const hallare = hallareIKvar(vp, f, del, tip);
    if (hallare) {
      const rader = lin.rader.filter(([ute, inne]) => !hallare.iTra([ute, inne]));
      const varvOk = !hallare.iTra(lin.varv);
      if (!rader.length && !varvOk) return { ok: false, orsak: `${f.text}: ${hallare.namn} skulle gå i trä ovanför hålet (P03-volymen är inte bortfräst där)` };
      lin.rader = rader;
      if (!varvOk) lin.varv = [];
    }
    for (const [ute, inne] of lin.rader) {
      if (!nu) {
        drag.push({ typ: 'g0', c: ute, h: hFri });
        drag.push({ typ: 'g1', c: ute, h: 0 });
      } else drag.push({ typ: 'g1', c: ute, h: 0 });
      drag.push({ typ: 'g1', c: inne, h: 0 }, { typ: 'g1', c: ute, h: 0 });
      nu = { c: ute, h: 0 };
    }
    // Till konturvarvets starthörn (i luften utanför den öppna kanten), runt och tillbaka.
    for (const p of lin.varv) {
      if (!nu) drag.push({ typ: 'g0', c: p, h: hFri });
      drag.push({ typ: 'g1', c: p, h: 0 });
      nu = { c: p, h: 0 };
    }
    lyft();
  } else {
    const rad = rader(om, f, v.diameter);
    const varv = konturvarv(om);
    if (rad.length === 0 && varv.length === 0) return { ok: false, orsak: `${f.text}: ingen bana för verktyg ${v.nr}` };
    for (const h of nivaer) {
      for (const linje of [...rad, ...varv]) {
        till(linje[0], h, om);
        for (let i = 1; i < linje.length; i++) {
          drag.push({ typ: 'g1', c: linje[i], h });
          nu = { c: linje[i], h };
        }
      }
    }
    lyft();
  }
  // Kontrollera alla lägen.
  for (const d of drag) {
    const k = kontroll(vp, tip(d.c, d.h), n, lada, f.text);
    if (k) return { ok: false, orsak: k };
  }
  // Råämnets rest bakom delens bakände längs hela banan (aggregatet, syskonutgången, hållaren).
  const rest = efterSlutkapEllerFel(aggregatlagen(vp, drag.map((d) => tip(d.c, d.h)), n), del, `${f.text}: verktyg ${v.nr}`, false);
  if ('fel' in rest) return { ok: false, orsak: rest.fel };
  const bana = byggFickbana(vp, drag.map((d) => ({ g01: d.typ === 'g1', p: tip(d.c, d.h) })), n, `${f.text}: verktyg ${v.nr} (Ø${fmt(v.diameter)}), ${nivaer.length} djupsteg`);
  const delvis = lax ? laxDelvis(f, drag, r) : null;
  if (delvis) {
    bana.ofullstandig = { typ: 'delvis', text: delvis };
    bana.text += ` – OFULLSTÄNDIG: ${delvis}`;
  }
  return { ok: true, banor: [markeraEfterSlutkap(bana, rest)] };
}

/**
 * Laxstjärtsficka som fräsen inte når hela: andelen av golvet (utanför öarna) som ligger längre än fräsens radie (vid
 * spetsen) från banans spår på golvet. Laxstjärtsfräsen kan inte lyftas i underskäret och går bara in från en öppen
 * sida, så ett hål som är smalare än fräsen (t.ex. P12 = 35 mot 107:ans Ø40) blir bara fräst där fräsen får plats.
 * Mer än 1 % ogjort ger flaggan (Bana.ofullstandig 'delvis'), som WuPWorks ofullständiga bearbetning (10 §4)
 * [V: Abnahmemodel #3 4-055-2 P12 35: andel 36,9 % utan flagga; T: WuPWorks egen hantering är inte avläst – i de 704
 * MPR har inget 107-hål en bågradie under 28,6 mm (anrop.jsonl KP49)]. null = hela golvet nås.
 */
function laxDelvis(f: Fickmal, drag: { typ: 'g1' | 'g0'; c: P2; h: number }[], r: number): string | null {
  const K = moturs(f.kontur).p;
  const seg: [P2, P2][] = [];
  for (let i = 1; i < drag.length; i++) if (drag[i].h < 1e-6 && drag[i - 1].h < 1e-6) seg.push([drag[i - 1].c, drag[i].c]);
  const nara = (q: P2): boolean =>
    seg.some(([a, b]) => {
      const ab: P2 = [b[0] - a[0], b[1] - a[1]];
      const L2 = ab[0] * ab[0] + ab[1] * ab[1];
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1]) / L2)) : 0;
      return Math.hypot(q[0] - a[0] - ab[0] * t, q[1] - a[1] - ab[1] * t) <= r + 0.5;
    });
  const [x0, x1] = [Math.min(...K.map((p) => p[0])), Math.max(...K.map((p) => p[0]))];
  const [y0, y1] = [Math.min(...K.map((p) => p[1])), Math.max(...K.map((p) => p[1]))];
  // Skarpa inre hörn (konturen vänder mer än 20°; en båges polygon vänder ≤ 10° per hörn): där blir det alltid kvar
  // material som facit räknar som hörn (Avverkning.hornTolerans), inte som ogjort [V: Abnahme WBX Swiss #5, 4-055 med
  // P12 = 0: 1,2 % kvar i hörnen, facit godkänt].
  const horn = K.filter((p, i) => {
    const a = K[(i - 1 + K.length) % K.length];
    const b = K[(i + 1) % K.length];
    const u = unit2([p[0] - a[0], p[1] - a[1]]);
    const w = unit2([b[0] - p[0], b[1] - p[1]]);
    return u[0] * w[0] + u[1] * w[1] < Math.cos((20 * Math.PI) / 180);
  });
  let alla = 0;
  let ogjorda = 0;
  for (let x = x0; x <= x1 + 1e-9; x += Math.max(0.5, (x1 - x0) / 60))
    for (let y = y0; y <= y1 + 1e-9; y += Math.max(0.5, (y1 - y0) / 60)) {
      const q: P2 = [x, y];
      if (!iKonvex(q, K, 1e-7) || f.oar.some((o) => avstandPolygon(q, moturs(o).p) === 0)) continue;
      alla++;
      if (!nara(q) && horn.every((h) => Math.hypot(q[0] - h[0], q[1] - h[1]) > 1.5 * r)) ogjorda++;
    }
  if (!alla || ogjorda / alla <= 0.01) return null;
  return `laxstjärtsfickan är smalare än fräsen Ø${fmt(2 * r)}: ${fmt((100 * ogjorda) / alla)} % av golvet nås inte – fräst bara där fräsen får plats (fräsen kan inte lyftas i underskäret)`;
}

/** Aggregatlägena (fras.ts Aggregatlage) för spetsarna `p` med verktyget riktat mot −n; underfluren har inget aggregat. */
function aggregatlagen(vp: Verktygsplats, p: Vek3[], n: Vek3): Aggregatlage[] {
  if (vp.riktning === 'under') return [];
  if (vp.riktning === 'sida') return p.map((q) => ({ v: vp.v, ref: add(q, mul(n, (vp.v.hVersats ?? 0) + vp.v.langd)), t: mul(n, -1) }));
  return p.map((q) => ({ v: vp.v, ref: q, t: [0, 0, -1] as Vek3 }));
}

/** Flagga banan efterSlutkap (Bana.efterSlutkap/efterSlutkapFri) när restprövningen kräver det. */
export function markeraEfterSlutkap(bana: Bana, rest: { efter: false } | { efter: true; fri: number }): Bana {
  if (!rest.efter) return bana;
  bana.efterSlutkap = true;
  bana.efterSlutkapFri = Math.round(rest.fri * 10) / 10;
  bana.text += ` (efter slutkapet: aggregatet når ${fmt(rest.fri)} mm bortom bakänden)`;
  return bana;
}

/**
 * Laxstjärtsfräs vars icke skärande del ovanför skärlängden hamnar i delen: hålet börjar P03 under ytan i en tidigare
 * ficka (053/052/030/034, 09 §4). Vertikal 107: hållaren (CollisionRadius kring axeln); vågrät 206: skaftet (fräsens
 * radie) – samma kroppar som tvillingen (src/twin/kinematik.ts). Ger en prövning för en polylinje av spetsens lägen på
 * golvet: true = kroppen går någonstans i trä som inte tas bort av de fickorna eller av hålet självt. null = den går
 * aldrig in i delen.
 * [V: Testverbindung_200x_100_Umfaelsung #1, 4-055-2 P03 20 under 4-053-2: tvillingen "hållaren till verktyg 107 i trä"
 * så länge 053:ans hörn inte var helt bortfrästa i svepet (svep.ts laggTillPose).]
 */
function hallareIKvar(vp: Verktygsplats, f: Fickmal, del: Del, tip: (c: P2, h: number) => Vek3): { namn: string; iTra: (linje: P2[]) => boolean } | null {
  const v = vp.v;
  if (vp.riktning !== 'ovan' && vp.riktning !== 'sida') return null;
  const lada = ladaFor(del);
  const n = f.bas.n;
  const inne = (q: Vek3): boolean => q[0] > lada.min[0] && q[0] < lada.max[0] && q[1] > lada.min[1] && q[1] < lada.max[1] && q[2] > lada.min[2] && q[2] < lada.max[2];
  // Hålls kroppen under delens yta (längs n)? Golvets origo kan ligga utanför delen (hålet går ut genom kanten).
  const bas0 = add(tip([0, 0], 0), mul(n, v.skarlangd));
  const ytan = Math.max(...[0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => dot([i ? lada.max[0] : lada.min[0], j ? lada.max[1] : lada.min[1], k ? lada.max[2] : lada.min[2]], n)))));
  if (dot(bas0, n) >= ytan - 0.1) return null;
  const r = vp.riktning === 'ovan' ? v.kollRadie : v.diameter / 2;
  const namn = vp.riktning === 'ovan' ? `hållaren till verktyg ${v.nr}` : `skaftet till verktyg ${v.nr}`;
  // Avverkningen i de fickor som planeraren lägger före laxstjärten (plan.ts: 030/034/052/053 som överlappar) – i delens BTL-ram.
  const bort: Avverkning[] = [];
  for (const b of del.bearbetningar) {
    if (![30, 34, 52, 53, 55].includes(b.process)) continue;
    const pg = processgeometri(b, del);
    if (!('fel' in pg)) bort.push(pg.avverkning);
  }
  const iBort = (q: Vek3): boolean => bort.some((a) => a.volymer.some((k) => inuti(q, k, 0.3)) || a.cylindrar.some((c) => inutiCylinder(q, c, 0.3)));
  // Två vinkelräta riktningar kring axeln n.
  const e1 = f.bas.e1;
  const e2 = f.bas.e2;
  const iTraVid = (c: P2): boolean => {
    const b0 = add(tip(c, 0), mul(n, v.skarlangd));
    for (let s = 0; s < 400; s += 2) {
      const mitt = add(b0, mul(n, s));
      let nagonInne = false;
      for (let k = 0; k < 24; k++) {
        const w = (k * Math.PI) / 12;
        const q = add(mitt, add(mul(e1, r * Math.cos(w)), mul(e2, r * Math.sin(w))));
        if (!inne(q)) continue;
        nagonInne = true;
        if (!iBort(programTillDel(q, del))) return true;
      }
      if (!nagonInne && !inne(mitt)) break;
    }
    return false;
  };
  return {
    namn,
    iTra: (linje) => {
      for (let i = 0; i < linje.length; i++) {
        const a = linje[i];
        const b = linje[Math.min(i + 1, linje.length - 1)];
        const m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
        for (let k = 0; k <= m; k++) if (iTraVid([a[0] + ((b[0] - a[0]) * k) / m, a[1] + ((b[1] - a[1]) * k) / m])) return true;
      }
      return false;
    },
  };
}

/** Laxstjärt: rader vinkelrätt mot den längsta öppna kanten, var och en in och ut samma väg. [ute, inne]-par. */
function laxRader(om: Omrade, f: Fickmal, D: number): { rader: [P2, P2][]; varv: P2[] } | string {
  const { p: K, o: oppen } = moturs(f.kontur, f.oppen);
  let bast = -1;
  let L = 0;
  for (let i = 0; i < K.length; i++) {
    if (!oppen[i]) continue;
    const l = Math.hypot(K[(i + 1) % K.length][0] - K[i][0], K[(i + 1) % K.length][1] - K[i][1]);
    if (l > L) {
      L = l;
      bast = i;
    }
  }
  if (bast < 0) return 'laxstjärtsficka utan öppen sida – verktyget kan inte dyka i underskäret';
  const a = K[bast];
  const b = K[(bast + 1) % K.length];
  const m = utat(a, b);
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  // Startnivån: utanför den öppna kanten, 1 mm innanför V:s rand (r + 2). V:s utsträckning längs u där.
  const mUte = d2(m, a) + om.r + 1;
  let sLo = Number.NEGATIVE_INFINITY;
  let sHi = Number.POSITIVE_INFINITY;
  for (let k = 0; k < om.V.length; k++) {
    const p = om.V[k];
    const q = om.V[(k + 1) % om.V.length];
    const mk = utat(p, q);
    const mu = d2(mk, u);
    const rest = d2(mk, p) - mUte * d2(mk, m);
    if (Math.abs(mu) < 1e-12) {
      if (rest < 0) sHi = sLo - 1;
      continue;
    }
    if (mu > 0) sHi = Math.min(sHi, rest / mu);
    else sLo = Math.max(sLo, rest / mu);
  }
  if (!(sHi > sLo)) return 'ingen giltig rad för laxstjärten (fickan är smalare än fräsen vid den öppna sidan)';
  const n = Math.max(1, Math.ceil((sHi - sLo) / (param('FRAS_STEGOVER') * D)));
  const rader: [P2, P2][] = [];
  // Raderna innanför V:s kanter (väggarna kan smalna av inåt); väggarna tas av konturvarvet.
  for (let i = 0; i <= n; i++) {
    const s = sLo + ((sHi - sLo) * (i + 0.5)) / (n + 1);
    const ute: P2 = add2(mul2(u, s), mul2(m, mUte));
    // Gå inåt (−m) så långt det är giltigt.
    let inne = ute;
    for (let d = 0; d < 5000; d += 0.5) {
      const q = add2(ute, mul2(m, -d));
      if (!om.giltig(q)) break;
      inne = q;
    }
    if (Math.hypot(inne[0] - ute[0], inne[1] - ute[1]) > 0.5) rader.push([ute, inne]);
  }
  if (!rader.length) return 'ingen giltig rad för laxstjärten';
  // Konturvarv längs V:s rand (väggarna på avstånd r), från och till hörnet längst ut (i luften).
  const ytterst = om.V.reduce((bi, p, i) => (d2(m, p) > d2(m, om.V[bi]) ? i : bi), 0);
  const varv = [...om.V.slice(ytterst), ...om.V.slice(0, ytterst), om.V[ytterst]].map((p) => add2(p, mul2(m, -1e-3)));
  return { rader, varv };
}

/** Spindel- eller underflurbana av drag (spetsens lägen i programramen). Första draget är G00 till säkerhetsavståndet. */
function byggFickbana(vp: Verktygsplats, drag: { g01: boolean; p: Vek3 }[], n: Vek3, text: string): Bana {
  const v = vp.v;
  const b = new Banbyggare();
  const f = v.maxMatning;
  const lagen = drag.map((d) => axelmal(vp, d.p, n));
  if (vp.riktning === 'under') {
    const z3Gnd = param('GEO_Z3_GND');
    b.g0({ Z3: z3Gnd }, undefined, 't5Parameter_3 N0170 V.S.Z3_GND', 'Underfluren ned till grundläget');
    b.g0({ Y3: UNDERFLUR_SVANG_Y3 }, undefined, '02 §9 GED_122_Schwenkbereich', 'Y3 till svängzonen (motor 2 svängs bara i Y3 800…1600)');
    b.ins({ typ: 'underflur', verktyg: v.nr, varv: v.varv, kalla: 't5FrTau_3 / t5FrPP (verktyg 65)', text: `Underfluren: verktyg ${v.nr} upp och ${v.varv} 1/min` });
    b.g0({ Y3: lagen[0].ax.Y3 }, lagen[0].xrRef, 't5FrvPP N0110–N0111', 'G00 X Y till första punkten');
    b.g0({ Z3: lagen[0].ax.Z3 }, undefined, 't5FrvPP N0111 "Z = 0 + DIST_Z/2"', 'Z3 upp till säkerhetsavståndet under balken');
    for (let i = 1; i < lagen.length; i++) {
      const l = lagen[i];
      if (drag[i].g01) b.g1({ Y3: l.ax.Y3, Z3: l.ax.Z3 }, l.xrRef, f, 'tufta40_32 (förenklad)', 'G01');
      else b.g0({ Y3: l.ax.Y3, Z3: l.ax.Z3 }, l.xrRef, 'tufta40_32 (förenklad)', 'G00');
    }
    b.g0({ Z3: z3Gnd }, undefined, 't5FrvPP N0184 / t5Parameter_3 N0170', 'Underfluren ned till grundläget');
    b.g0({ Y3: param('GEO_Y3_GND') }, undefined, 't5FrvPP N0616 "G00 Y=V.S.Y3_GND"', 'Y3 till grundläget');
    b.ins({ typ: 'underflur', verktyg: v.nr, varv: 0, kalla: 't5FrTau_3 / s122_underflur.ts', text: 'Underfluren stopp och grundläge' });
    return b.bana(v, 'underflur', text);
  }
  const zSaker = param('GEO_SAKER_Z2');
  b.ins({ typ: 'verktyg', nr: v.nr, kalla: '.wzw → .wz12t85', text: `Verktyg ${v.nr} ${v.text}` });
  b.ins({ typ: 'spindel', varv: v.varv, kalla: 't5FrTa (S-funktion, M3)', text: `Spindeln ${v.varv} 1/min` });
  b.g0({ Z2: zSaker }, undefined, 't5FrTah N0011–N0012 (Überfahrhöhe)', 'Z2 upp innan C och Y ställs');
  const forsta = lagen[0];
  const xy: Axelvarden = { Y1: forsta.ax.Y1 };
  if (forsta.ax.C2 !== undefined) xy.C2 = forsta.ax.C2;
  b.g0(xy, forsta.xrRef, vp.riktning === 'sida' ? 't5FrTah N0026 "G00 X Y C=P44"' : 't5FrTav (förenklad)', 'G00 X Y (C) till första punkten');
  b.g0({ Z2: forsta.ax.Z2 }, undefined, vp.riktning === 'sida' ? 't5FrTah N0032 "G00 Z=KP7 − WZL"' : 't5Parameter_3 N0206 V.P.DIST_Z', 'G00 Z2 till säkerhetsavståndet');
  // Vågrätt verktyg snett mot balken (axeln har både X- och Y-andel, t.ex. tappens ansats med P07 ≠ 90): lyft och
  // förflyttning mellan raderna är rörelser längs verktygsaxeln respektive i fickans plan, men kräver X och Y1
  // samtidigt. Sekvensens G00 kör varje axel med sin vmax (src/control/sekvens/rorelse.ts blockhastigheter), så banan
  // blir ett "hundben" som går in i tappen [V: Abnahme WBX Swiss #4, 1-050-1 P07 125,26: överskär 4 946 mm³ i tappen,
  // tvillingens svep krökt mellan raderna]. Där görs de som G01 (interpolerade) med verktygets matning [T: ISG:s G00
  // är troligen interpolerad, men det är inte avläst].
  const snett = vp.riktning === 'sida' && Math.abs(n[0]) > 1e-6 && Math.abs(n[1]) > 1e-6;
  for (let i = 1; i < lagen.length; i++) {
    const l = lagen[i];
    if (drag[i].g01) b.g1({ Y1: l.ax.Y1, Z2: l.ax.Z2 }, l.xrRef, f, 't5FrTa (förenklad)', 'G01');
    else if (snett) b.g1({ Y1: l.ax.Y1, Z2: l.ax.Z2 }, l.xrRef, f, 't5FrTa (förenklad)', 'G01 (förflyttning, interpolerad: verktyget snett mot balken)');
    else b.g0({ Y1: l.ax.Y1, Z2: l.ax.Z2 }, l.xrRef, 't5FrTa (förenklad)', 'G00');
  }
  b.g0({ Z2: zSaker }, undefined, 't5Spindel_auf_3 / t5Parameter_3 N0165', 'Spindeln upp till V.S.Z2_GND');
  return b.bana(v, 'spindel', text);
}

// ── Laxstjärtstapp med Flex5 108 ────────────────────────────────────────────────────────────────────────

/** Varvens överlapp när fler än ett varv behövs runt tappen (andel av den minsta skärradien) [T]. */
const FLEX5_OVERLAPP = 0.9;

/**
 * Laxstjärtstapp (1/2-055, "runt tappen": laxstjärtsväggar kring en ö, alla yttre kanter öppna) med Flex5 108
 * (laxstjärtsfräs Ø130, 15°) från delens ände, som WuPWorks: t5Rbe2 i ansatsplanet och t5FrPP/108 spri 5 (framänden)
 * eller 6 (bakänden, efter slutkapet KP90 = 11) längs tappens kontur, djup = P11 [V: 8_28.MPR rad 258–680 och 836–1258,
 * KP13 = 15, KP32 = 28, KP64 = 45,2]. I MPR-korpusen görs ändarnas laxstjärt bara så (t5FrPP/108 spri 5/6: 1 882
 * anrop; 206 bara från sidorna, spri 2/4) [V: arbete/09-strategier/anrop.jsonl].
 *
 * Banan: spetsen i ansatsplanet (golvet), fräsens centrum på avståndet r = 65 från ön (konturen med bågar kring
 * hörnen), ett varv runt ön; konan (radien minskar 15° bakåt) ger tappens laxstjärtsflanker. Fler varv, längre ut, om
 * fräsen inte når hela ändytan. In- och utfart axiellt där fräsen står helt utanför delens tvärsnitt, annars radiellt
 * utifrån [T: WuPWorks anfart t5FrPP N… är inte avläst]. null = strategin gäller inte fickan.
 */
export function flex5Tapp(f: Fickmal, del: Del): CamResultat<Bana> | null {
  if (Math.abs(f.vaggVinkel - 15) > 0.5 || f.oar.length !== 1 || !f.oppen.every((o) => o) || riktningFor(f.bas.n) !== 'sida') return null;
  const v = verktyg(108);
  const text = `${f.text}: Flex5 108 (laxstjärtsfräs Ø${fmt(v.diameter)}, 15°)`;
  if (!v.aktiv) return null;
  if (f.djup > v.skarlangd + 1e-6) return { ok: false, orsak: `${text}: tapplängden ${fmt(f.djup)} mm är större än skärlängden ${fmt(v.skarlangd)} mm` };
  const r = v.diameter / 2;
  const rMin = r - f.djup * Math.tan((15 * Math.PI) / 180); // fräsens radie vid ändytan
  const { p: K } = moturs(f.kontur);
  const o = moturs(f.oar[0]).p;
  if (!arKonvex(o)) return { ok: false, orsak: `${text}: tappens kontur är inte konvex – stöds inte` };
  // Varv på avståndet a från ön: hörnen med omskrivna bågar (10° steg) som konturvarv.
  const varvPa = (a: number): P2[] => {
    const ut: P2[] = [];
    const steg = (10 * Math.PI) / 180;
    const rr = a / Math.cos(steg / 2);
    for (let i = 0; i < o.length; i++) {
      const p = o[i];
      const m1 = utat(o[(i - 1 + o.length) % o.length], p);
      const m2 = utat(p, o[(i + 1) % o.length]);
      const a1 = Math.atan2(m1[1], m1[0]);
      let a2 = Math.atan2(m2[1], m2[0]);
      while (a2 < a1) a2 += 2 * Math.PI;
      ut.push(add2(p, mul2(m1, a)));
      const n = Math.ceil((a2 - a1) / steg);
      for (let k = 1; k < n; k++) {
        const w = a1 + ((a2 - a1) * k) / n;
        ut.push(add2(p, [Math.cos(w) * rr, Math.sin(w) * rr]));
      }
      ut.push(add2(p, mul2(m2, a)));
    }
    return ut.filter((q, i) => i === 0 || Math.hypot(q[0] - ut[i - 1][0], q[1] - ut[i - 1][1]) > 1e-6);
  };
  // Ändytans punkter bortom det första varvet (avstånd ≥ r från ön) som ska nås: rutnät över konturen (= delens
  // tvärsnitt, alla kanter öppna). Närmare ön når det första varvet allt: konan lämnar exakt tappens överhäng.
  const [x0, x1] = [Math.min(...K.map((p) => p[0])), Math.max(...K.map((p) => p[0]))];
  const [y0, y1] = [Math.min(...K.map((p) => p[1])), Math.max(...K.map((p) => p[1]))];
  const prov: P2[] = [];
  for (let x = x0; x <= x1 + 1e-9; x += Math.max(1, (x1 - x0) / 60))
    for (let y = y0; y <= y1 + 1e-9; y += Math.max(1, (y1 - y0) / 60)) if (avstandPolygon([x, y], o) >= r) prov.push([x, y]);
  const avstandTillVarv = (q: P2, varv: P2[]): number => {
    let d = Number.POSITIVE_INFINITY;
    for (let i = 0; i < varv.length; i++) {
      const a = varv[i];
      const b = varv[(i + 1) % varv.length];
      const ab: P2 = [b[0] - a[0], b[1] - a[1]];
      const L2 = ab[0] * ab[0] + ab[1] * ab[1];
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1]) / L2)) : 0;
      d = Math.min(d, Math.hypot(q[0] - a[0] - ab[0] * t, q[1] - a[1] - ab[1] * t));
    }
    return d;
  };
  const varv: P2[][] = [];
  for (let a = r; varv.length < 6; a += 2 * rMin * FLEX5_OVERLAPP) {
    varv.push(varvPa(a));
    if (prov.every((q) => varv.some((w) => avstandTillVarv(q, w) <= rMin - 0.3))) break;
  }
  if (!prov.every((q) => varv.some((w) => avstandTillVarv(q, w) <= rMin - 0.3))) return { ok: false, orsak: `${text}: ${varv.length} varv räcker inte för ändytan` };
  // Avstånd från ett fräscentrum till delens tvärsnitt (0 inuti): fräsen står fritt när det är ≥ r.
  const utanfor = (q: P2): number => avstandPolygon(q, K);
  const tp: P2 = o.reduce<P2>((s, p) => [s[0] + p[0] / o.length, s[1] + p[1] / o.length], [0, 0]);
  const vp: Verktygsplats = { v, riktning: 'sida' };
  const n = f.bas.n;
  const lada = ladaFor(del);
  const hFri = f.djup + param('ANFAHR_Z');
  const tip = (c: P2, h: number): Vek3 => add(till3(c, f.bas), mul(n, h));
  const drag: { g01: boolean; p: Vek3 }[] = [];
  for (const w of varv) {
    // Startpunkten: där fräsen står längst ut; räcker det inte, radiellt ut från ön tills fräsen står fritt.
    const i0 = w.reduce((bi, q, i) => (utanfor(q) > utanfor(w[bi]) ? i : bi), 0);
    const start = w[i0];
    const ut = unit2([start[0] - tp[0], start[1] - tp[1]]);
    let instick = start;
    for (let s = 0; utanfor(instick) < r + 1 && s < 2000; s += 2) instick = add2(start, mul2(ut, s));
    const loop = [...w.slice(i0), ...w.slice(0, i0), start];
    drag.push({ g01: false, p: tip(instick, hFri) }, { g01: true, p: tip(instick, 0) });
    if (instick !== start) drag.push({ g01: true, p: tip(start, 0) });
    for (const q of loop.slice(1)) drag.push({ g01: true, p: tip(q, 0) });
    if (instick !== start) drag.push({ g01: true, p: tip(instick, 0) });
    drag.push({ g01: true, p: tip(instick, hFri) });
  }
  for (const d of drag) {
    const k = kontroll(vp, d.p, n, lada, text);
    if (k) return { ok: false, orsak: k };
  }
  const rest = efterSlutkapEllerFel(aggregatlagen(vp, drag.map((d) => d.p), n), del, text, false);
  if ('fel' in rest) return { ok: false, orsak: rest.fel };
  const bana = byggFickbana(vp, drag, n, `${text}, ${varv.length} varv runt tappen, djup ${fmt(f.djup)} (som WuPWorks t5FrPP/108 spri 5/6)`);
  // Bakändens tapp görs efter slutkapet med X2, men X2 når bara ställen minst P7[34] + P7[19] från delens framkant
  // (plan.ts x2Nar, t5Uebergeben_3 N0119–N0133). På en kortare del vänder WuPWorks delen ände mot ände (09 §7), vilket
  // planeraren inte gör: tappen hoppas över med flagga i stället för att planeraren tyst låter bli den
  // [V: Testverbindung_200x100_rechtwinklig #1, 1-055-3 i bakänden av en 200 mm-del: andel 0 % utan flagga].
  if (rest.efter && bana.xrMin - param('ANSKARNING') < param('X2_SPINDEL_AVSTAND') + param('X2_MIN_VIRKE') - 1e-6) {
    return {
      ok: true,
      banor: [
        overhoppad(
          v,
          'spindel',
          (bana.xrMin + bana.xrMax) / 2,
          `${text}: tappen i bakänden görs efter slutkapet med X2, som inte når den på en ${fmt(del.langd)} mm lång del (P7[34] + P7[19] = ${fmt(param('X2_SPINDEL_AVSTAND') + param('X2_MIN_VIRKE'))} mm från framkanten); WuPWorks vänder delen ände mot ände (09 §7), vilket planeraren inte gör`,
        ),
      ],
    };
  }
  return { ok: true, banor: [markeraEfterSlutkap(bana, rest)] };
}

const unit2 = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [1, 0];
};

/** Ficka: välj enhet och verktyg efter golvets riktning, största verktyget som klarar fickan. */
export function frasaFicka(f: Fickmal, del: Del): CamResultat<Bana> {
  const rikt = riktningFor(f.bas.n);
  const kand = fickverktyg(rikt, f.vaggVinkel);
  if (typeof kand === 'string') return { ok: false, orsak: `${f.text}: ${kand}` };
  let sist = '';
  for (const v of kand) {
    const r = planeraFicka(f, { v, riktning: rikt }, del);
    if (r.ok) return r;
    sist = r.orsak;
  }
  return { ok: false, orsak: sist };
}

// ── Borrning ────────────────────────────────────────────────────────────────────────────────────────────

/** Borrhål i programramen: start på ytan, axel in i materialet. */
export interface Borrmal {
  start: Vek3;
  axel: Vek3;
  djup: number;
  diameter: number;
  genom: boolean;
  text: string;
}

/** BO: exakt borr när den finns (110–113 ovanifrån, 202 Ø8 från sidorna), annars cirkulär ficka med fräs. */
export function borra(m: Borrmal, del: Del): CamResultat<Bana> {
  const a = unit(m.axel);
  const djup = m.djup + (m.genom ? 2 : 0);
  const n = mul(a, -1);
  const rikt = riktningFor(n);
  if (rikt === 'snett') return { ok: false, orsak: `${m.text}: snett borrhål – maskinen har ingen borr som kan luta (vektoraggregatets borrar 62/56 finns inte i tools.xml)` };
  const exakt = rikt === 'ovan' ? borrFor(m.diameter) : rikt === 'sida' && Math.abs(m.diameter - 8) < 0.05 ? verktyg(202) : undefined;
  if (exakt) {
    // För djupt: kapa till skärlängden (202: 100 som i korpusen) och flagga (09 §1.2).
    const grans = exakt.nr === 202 ? 100 : exakt.skarlangd;
    const kapad = djup > grans + 1e-6;
    const d = kapad ? grans : djup;
    const vp: Verktygsplats = { v: exakt, riktning: rikt };
    const lada = ladaFor(del);
    const fri = add(m.start, mul(a, -param('ANFAHR_Z')));
    const botten = add(m.start, mul(a, d));
    for (const p of [fri, botten]) {
      const k = kontroll(vp, p, n, lada, m.text);
      if (k) return { ok: false, orsak: k };
    }
    const rest = efterSlutkapEllerFel(aggregatlagen(vp, [fri, botten], n), del, `${m.text}: borr ${exakt.nr}`, false);
    if ('fel' in rest) return { ok: false, orsak: rest.fel };
    const ofull = kapad ? { typ: 'kapat' as const, fran: djup, till: d, text: `djupet kapat från ${fmt(djup)} till ${fmt(d)} mm (borr ${exakt.nr}, som WuPWorks)` } : undefined;
    const bana = byggFickbana(vp, [{ g01: false, p: fri }, { g01: true, p: botten }, { g01: false, p: fri }], n, `${m.text}: borr ${exakt.nr} Ø${fmt(exakt.diameter)} djup ${fmt(d)}${ofull ? ` – OFULLSTÄNDIG: ${ofull.text}` : ''}`);
    if (ofull) bana.ofullstandig = ofull;
    return { ok: true, banor: [markeraEfterSlutkap(bana, rest)] };
  }
  // Vågrätt hål som varken är Ø8 (202) eller ≥ Ø30 (106-cirkel): WuPWorks utelämnar det (09 §3). Överhoppat med flagga.
  if (rikt === 'sida' && m.diameter < CIRKEL_106_MIN - 1e-6) {
    const text = `${m.text}: vågrätt hål Ø${fmt(m.diameter)} görs inte – det finns bara 202 (Ø8) och 106-cirkel (Ø ≥ 30); WuPWorks hoppar också över det (MPR 2026-11-26). Konfiguratorn bör använda Ø8 ≤ 100 mm eller Ø ≥ 30 (≤ 110 mm), eller borra från sidan.`;
    return { ok: true, banor: [overhoppad(verktyg(202), 'spindel', m.start[0], text)] };
  }
  // Cirkulär ficka: golvet vid hålets botten, konturen en 64-hörning.
  const o = add(m.start, mul(a, djup));
  const ref: Vek3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const e1 = unit(sub(ref, mul(n, dot(ref, n))));
  const e2: Vek3 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
  const kontur: P2[] = Array.from({ length: 64 }, (_, i): P2 => [(m.diameter / 2) * Math.cos((2 * Math.PI * i) / 64), (m.diameter / 2) * Math.sin((2 * Math.PI * i) / 64)]);
  const f: Fickmal = { bas: { o, e1, e2, n }, kontur, oppen: kontur.map(() => false), oar: [], djup, vaggVinkel: 0, hornradie: m.diameter / 2, text: m.text };
  const kand = fickverktyg(rikt, 0);
  if (typeof kand === 'string') return { ok: false, orsak: `${m.text}: ${kand}` };
  let sist = `${m.text}: inget verktyg för hålet Ø${fmt(m.diameter)}`;
  for (const v of kand.filter((t) => t.diameter <= m.diameter + 1e-6)) {
    const r = planeraFicka(f, { v, riktning: rikt }, del);
    if (r.ok) {
      r.banor[0].text = `${m.text}: hål Ø${fmt(m.diameter)} cirkelfräst med verktyg ${v.nr} (Ø${fmt(v.diameter)})`;
      return r;
    }
    sist = r.orsak;
  }
  if (kand.every((t) => t.diameter > m.diameter + 1e-6)) return { ok: false, orsak: `${m.text}: hålet Ø${fmt(m.diameter)} är mindre än fräsen (Ø${fmt(Math.min(...kand.map((t) => t.diameter)))}) och ingen borr har den diametern${rikt === 'ovan' ? ' (110–113: Ø8/12/16/20)' : rikt === 'sida' ? ' (202: Ø8)' : ''}` };
  return { ok: false, orsak: sist };
}
