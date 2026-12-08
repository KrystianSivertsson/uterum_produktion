/**
 * Facit för bearbetningen: det som en del SKULLE få bort (Avverkning, src/job/komponent.ts, i delens BTL-ram)
 * jämfört med det tvillingens verktyg FAKTISKT skar (svepen på balkbiten, balkar.ts Bitram).
 *
 * Indata:
 *  - delen (src/job/del.ts) med sin orientering och sina mått;
 *  - avverkningarna per bearbetning (processgeometrin, src/job/processer/);
 *  - biten ur tvillingen (Tvilling.bitram(id, k)): svep och ändplan i maskinens ram med råämnets x, i det
 *    kvartsvarv k som delens orientering gäller för;
 *  - placeringen: var delens x = 0 ligger i råämnets x (ANSKARNING, vid nästning + delens offset).
 *
 * Ramarna: BTL-punkten p → maskinen x = x0 + p.x, y = bredd − y′(p), z = z′(p) där (y′, z′) = tillMaskin(p, o)
 * (del.ts: y′ från framsidan, z′ från undersidan) och y räknas från nollkanten som i tvillingen. Svepen förs
 * över till BTL-ramen med samma (stela) avbildning.
 *
 * Utdata per bearbetning (punktsampling i ett rutnät över avverkningens låda + marginal, inom delens låda):
 *  - skaBort / bortskuret / andel: volymen i avverkningen och den del av den som svepen skurit bort eller som ligger
 *    utanför biten (bortom bitens sågade ändar och längdsnitt: det materialet följde med avskäret);
 *  - underskar: kvarvarande material i avverkningen (mer än `tolerans` innanför randen), utom inre hörn som
 *    ligger närmare två icke parallella materialväggar än hornTolerans (en roterande fräs når inte dit);
 *  - overskar: bortskuret material i delen utanför ALLA avverkningar plus `tolerans`.
 *  Material i avverkningen som svepen skurit loss från delen (en kil mellan två sågsnitt i en kärv eller ett
 *  dubbelkap, som faller ur i maskinen) räknas som bortskuret: rutnätets punkter som inte hänger ihop med materialet
 *  som ska stå kvar (6-grannskap genom oskuret material) är lösa.
 *  Dessutom delens längd och ändplan längs tvärsnittets mittlinje: BTL:ens ändsnitt (1/2-010, 1/2-011; utan flagga
 *  enstaka halvrum som skär en ände) mot bitens alla sågade plan (eller lådans ändar).
 * Svep utan rätt varv skär inte (de är kollisioner) om inte `utanVarvSkar` sätts.
 *
 * Flera bitar (delensBitar): en del vars BTL-bearbetningar själva delar den (0/3/4-013 Saw Cut genom hela delen –
 * "båda sidor blir kvar", BTLSPEC s. 27; konfiguratorns KIL-PAR och PÅBYGGNAD) kommer ut i flera bitar som TILLSAMMANS
 * är delen. Facit bedömer då unionen av bitarna mot delens kvarvarande volym, men bara om varje snittyta mellan bitarna
 * går genom BTL:ens egna avverkningar (kerfen). En delning någon annanstans (fel snitt genom delen) ger en enda bit som
 * förut, och felet syns som överskär och längdfel.
 */

import type { Del, Vek3 } from '../job/del.ts';
import { tillMaskin } from '../job/del.ts';
import type { Avverkning, Konvex, Plan } from '../job/komponent.ts';
import { inuti, inutiCylinder, planbas, snittpolygon } from '../job/processer/vektor.ts';
import { processgeometri } from '../job/processer/index.ts';
import type { Bitram } from './balkar.ts';
import { add, antalPoser, avbildaSvep, dot, iSegment, lada, minstaMatt, mul, norm, pose, sub, unit, type Kropp, type Svep } from './svep.ts';

export { iSegment } from './svep.ts';

export interface FacitBearbetning {
  id: string;
  namn?: string;
  avverkning: Avverkning;
  /**
   * Bearbetningen är ett ändsnitt (1/2-010, 1/2-011, tapparna 1/2-050 och 1/2-055): avverkningen bestämmer delens fram-
   * (grupp 2) eller bakände (grupp 1). Utan flaggan gäller enstaka halvrum som skär en ände (äldre anrop).
   */
  ande?: 'fram' | 'bak';
}

export interface FacitOptioner {
  /** Tolerans för över- och underskär (mm). Standard 0,5. */
  tolerans?: number;
  /** Högst så många provpunkter per bearbetning (styr steget). Standard 60 000. */
  maxPunkter?: number;
  /** Fast provsteg (mm) i stället för maxPunkter. */
  steg?: number;
  /** Området runt avverkningen där överskär letas (mm). Standard 5. */
  marginal?: number;
  /** Räkna svep utan rätt varv som skärande. Standard false. */
  utanVarvSkar?: boolean;
  /**
   * Bearbetningar (id) som kedjan inte gjorde (överhoppade, som WuPWorks utelämnar dem, 09 §1.2). Ett sådant ändsnitt
   * (1/2-010, 1/2-011) bestämmer inte delens förväntade ände och längd: änden blir den som de gjorda snitten (eller lådan)
   * ger. Utan det räknades t.ex. ett överhoppat Hexenschnitt 1-011-3 som längdfel bara för att andra bearbetningar råkat
   * ta en del av dess volym (andel ≥ 5 %) [V: 2010_04_19_Abnahme_WBZ #0, längden 29,7 mm].
   */
  ejGjorda?: ReadonlySet<string>;
}

export interface Lada {
  lo: Vek3;
  hi: Vek3;
}

export interface Bearbetningsfacit {
  id: string;
  namn?: string;
  /** Provsteg (mm) och antal provpunkter. */
  steg: number;
  punkter: number;
  /** Volymer (mm³). */
  skaBort: number;
  bortskuret: number;
  /** bortskuret / skaBort (1 när inget ska bort). */
  andel: number;
  underskar: number;
  /** Kvar i inre hörn (räknas inte som fel). */
  underskarHorn: number;
  /** Material i avverkningen som svepen skurit loss (föll ur, räknas som bortskuret). */
  lossnat: number;
  overskar: number;
  /** Där under- och överskäret ligger (BTL-ramen), om det finns. */
  underskarLada?: Lada;
  overskarLada?: Lada;
  ok: boolean;
}

export interface Andfacit {
  ande: 'fram' | 'bak';
  /** Ändens x vid tvärsnittets mitt (BTL-ramen): förväntat och faktiskt. */
  btlX: number;
  faktiskX: number;
  avvikelse: number;
  /** Vinkeln mellan förväntad och faktisk normal (°). */
  vinkel: number;
}

export interface FacitRapport {
  delId: string;
  /** Bitarna som bedömdes (id); fler än en när delen enligt BTL består av flera bitar (delensBitar). */
  bitar?: string[];
  /** Delens längd vid tvärsnittets mitt: BTL och faktisk (mm). */
  langd: { btl: number; faktisk: number; avvikelse: number };
  andar: Andfacit[];
  bearbetningar: Bearbetningsfacit[];
  overskarTotalt: number;
  underskarTotalt: number;
  ok: boolean;
  anm: string[];
}

// ── Ramar ───────────────────────────────────────────────────────────────────────────────────────────────

/** Delens BTL-ram → maskinens ram (råämnets x) som affin avbildning T(p) = t0 + M·p (M ortonormal). */
export function delTillMaskin(del: Del, x0: number): { till: (p: Vek3) => Vek3; fran: (q: Vek3) => Vek3; riktningTill: (d: Vek3) => Vek3; riktningFran: (d: Vek3) => Vek3 } {
  const T = (p: Vek3): Vek3 => {
    const m = tillMaskin(p, del.orientering, del.btlHojd, del.btlBredd);
    return [x0 + p[0], del.bredd - m.y, m.z];
  };
  const t0 = T([0, 0, 0]);
  const kol = [sub(T([1, 0, 0]), t0), sub(T([0, 1, 0]), t0), sub(T([0, 0, 1]), t0)];
  const M = (d: Vek3): Vek3 => add(add(mul(kol[0], d[0]), mul(kol[1], d[1])), mul(kol[2], d[2]));
  const Mt = (d: Vek3): Vek3 => [dot(kol[0], d), dot(kol[1], d), dot(kol[2], d)];
  return { till: (p) => add(t0, M(p)), fran: (q) => Mt(sub(q, t0)), riktningTill: M, riktningFran: Mt };
}

// ── Svep mot punkter ────────────────────────────────────────────────────────────────────────────────────

/** Ett rutnät av provpunkter (cellmitter) över lådan. */
interface Rutnat {
  lo: Vek3;
  h: number;
  n: [number, number, number];
}

function punkt(g: Rutnat, i: number, j: number, k: number): Vek3 {
  return [g.lo[0] + (i + 0.5) * g.h, g.lo[1] + (j + 0.5) * g.h, g.lo[2] + (k + 0.5) * g.h];
}

/** Markera rutnätets punkter som svepet skär (borta[index] = 1). */
export function markeraSvep(s: Svep, g: Rutnat, borta: Uint8Array): void {
  const n = antalPoser(s);
  if (n === 0 || s.form.typ === 'penna') return;
  const idx = (lo: Vek3, hi: Vek3): [number, number][] =>
    [0, 1, 2].map((d) => [Math.max(0, Math.floor((lo[d] - g.lo[d]) / g.h - 0.5)), Math.min(g.n[d] - 1, Math.ceil((hi[d] - g.lo[d]) / g.h - 0.5))] as [number, number]);
  const segment = (k: Kropp, p1: Vek3): void => {
    const [l0, h0] = lada(k);
    const [l1, h1] = lada({ ...k, p: p1 });
    const lo: Vek3 = [Math.min(l0[0], l1[0]), Math.min(l0[1], l1[1]), Math.min(l0[2], l1[2])];
    const hi: Vek3 = [Math.max(h0[0], h1[0]), Math.max(h0[1], h1[1]), Math.max(h0[2], h1[2])];
    const [[i0, i1], [j0, j1], [k0, k1]] = idx(lo, hi);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (let kk = k0; kk <= k1; kk++) {
          const ix = (i * g.n[1] + j) * g.n[2] + kk;
          if (borta[ix]) continue;
          if (iSegment(punkt(g, i, j, kk), k, p1)) borta[ix] = 1;
        }
  };
  if (n === 1) {
    const k = pose(s, 0);
    segment(k, k.p);
    return;
  }
  const ytter = s.form.typ === 'skiva' ? s.form.radie : s.form.langd;
  const steg = Math.max(0.05, Math.min(g.h, minstaMatt(s.form)) / 2);
  for (let i = 0; i + 1 < n; i++) {
    const a = pose(s, i);
    const b = pose(s, i + 1);
    const vrid = norm(sub(b.a, a.a)) * ytter;
    if (vrid < steg) {
      segment(a, b.p);
      continue;
    }
    // Axeln vrids: dela i delsegment med nästan fast axel.
    const m = Math.ceil(vrid / steg);
    for (let j = 0; j < m; j++) {
      const t0 = j / m;
      const t1 = (j + 1) / m;
      const ax = unit(add(mul(a.a, 1 - (t0 + t1) / 2), mul(b.a, (t0 + t1) / 2)));
      segment({ form: s.form, p: add(mul(a.p, 1 - t0), mul(b.p, t0)), a: ax }, add(mul(a.p, 1 - t1), mul(b.p, t1)));
    }
  }
}

// ── Avverkningens låda ──────────────────────────────────────────────────────────────────────────────────

function losa3(a: Plan, b: Plan, c: Plan): Vek3 | null {
  const n1 = a.N;
  const n2 = b.N;
  const n3 = c.N;
  const det = dot(n1, [n2[1] * n3[2] - n2[2] * n3[1], n2[2] * n3[0] - n2[0] * n3[2], n2[0] * n3[1] - n2[1] * n3[0]]);
  if (Math.abs(det) < 1e-9) return null;
  const d1 = dot(n1, a.R);
  const d2 = dot(n2, b.R);
  const d3 = dot(n3, c.R);
  const k23: Vek3 = [n2[1] * n3[2] - n2[2] * n3[1], n2[2] * n3[0] - n2[0] * n3[2], n2[0] * n3[1] - n2[1] * n3[0]];
  const k31: Vek3 = [n3[1] * n1[2] - n3[2] * n1[1], n3[2] * n1[0] - n3[0] * n1[2], n3[0] * n1[1] - n3[1] * n1[0]];
  const k12: Vek3 = [n1[1] * n2[2] - n1[2] * n2[1], n1[2] * n2[0] - n1[0] * n2[2], n1[0] * n2[1] - n1[1] * n2[0]];
  return mul(add(add(mul(k23, d1), mul(k31, d2)), mul(k12, d3)), 1 / det);
}

function ladaPlan(L: number, H: number, W: number): Plan[] {
  return [
    { R: [0, 0, 0], N: [-1, 0, 0] },
    { R: [L, 0, 0], N: [1, 0, 0] },
    { R: [0, 0, 0], N: [0, -1, 0] },
    { R: [0, H, 0], N: [0, 1, 0] },
    { R: [0, 0, 0], N: [0, 0, -1] },
    { R: [0, 0, W], N: [0, 0, 1] },
  ];
}

/** Lådan kring (konvex ∩ delens låda) ur hörnen (tre plan i taget). null = tom. */
function konvexLada(k: Konvex, L: number, H: number, W: number): Lada | null {
  const plan = [...k.plan, ...ladaPlan(L, H, W)];
  const lo: Vek3 = [Infinity, Infinity, Infinity];
  const hi: Vek3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < plan.length; i++)
    for (let j = i + 1; j < plan.length; j++)
      for (let m = j + 1; m < plan.length; m++) {
        const p = losa3(plan[i], plan[j], plan[m]);
        if (!p) continue;
        if (plan.some((pl) => dot(pl.N, sub(p, pl.R)) > 1e-6)) continue;
        for (let d = 0; d < 3; d++) {
          lo[d] = Math.min(lo[d], p[d]);
          hi[d] = Math.max(hi[d], p[d]);
        }
      }
  return lo[0] <= hi[0] ? { lo, hi } : null;
}

function avverkningsLada(a: Avverkning, L: number, H: number, W: number): Lada | null {
  let ut: Lada | null = null;
  const lagg = (l: Lada): void => {
    if (!ut) ut = { lo: [...l.lo], hi: [...l.hi] };
    else
      for (let d = 0; d < 3; d++) {
        ut.lo[d] = Math.min(ut.lo[d], l.lo[d]);
        ut.hi[d] = Math.max(ut.hi[d], l.hi[d]);
      }
  };
  for (const k of a.volymer) {
    const l = konvexLada(k, L, H, W);
    if (l) lagg(l);
  }
  for (const c of a.cylindrar) {
    const [lo, hi] = lada({ form: { typ: 'cylinder', radie: c.diameter / 2, langd: c.djup }, p: c.start, a: c.axel });
    lagg({ lo, hi });
  }
  return ut;
}

// ── Inre hörn ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Punkten q (i volymen k, kvar efter bearbetningen) ligger i ett inre hörn som en roterande fräs med radien r
 * inte når: två icke parallella plan i k med material på andra sidan ligger inom r, och q ligger utanför
 * hörnradiens cirkel (approximation: väggarna behandlas som vinkelräta) [T].
 */
function iHorn(q: Vek3, k: Konvex, r: number, iMaterial: (p: Vek3) => boolean): boolean {
  const nara: { N: Vek3; d: number }[] = [];
  for (const pl of k.plan) {
    const d = -dot(pl.N, sub(q, pl.R));
    if (d < 0 || d >= r) continue;
    if (!iMaterial(add(q, mul(pl.N, d + 0.5)))) continue;
    nara.push({ N: pl.N, d });
  }
  for (let i = 0; i < nara.length; i++)
    for (let j = i + 1; j < nara.length; j++) {
      if (Math.abs(dot(nara[i].N, nara[j].N)) > 0.99) continue;
      if ((r - nara[i].d) ** 2 + (r - nara[j].d) ** 2 > r * r) return true;
    }
  return false;
}

// ── Lossnat material ────────────────────────────────────────────────────────────────────────────────────

const BORT = 0;
const KVAR_A = 1;
const KVAR_ANNAN = 2;
const KVAR = 3;
/** Största provsteg (mm) där lossnat material letas: sågens snittbredd 5,4 / √3, så att inget 6-grannskap smiter igenom. */
const LOSS_MAX_STEG = 3;

/** Punkterna (tillstånd ≠ BORT) som hänger ihop med någon KVAR-punkt genom 6-grannskap; 1 = förbunden. */
function sammanhangande(tillstand: Uint8Array, n: [number, number, number]): Uint8Array {
  const [nx, ny, nz] = n;
  const sett = new Uint8Array(tillstand.length);
  const ko = new Int32Array(tillstand.length);
  let inn = 0;
  let ut = 0;
  for (let ix = 0; ix < tillstand.length; ix++)
    if (tillstand[ix] === KVAR) {
      sett[ix] = 1;
      ko[inn++] = ix;
    }
  const sy = nz;
  const sx = ny * nz;
  while (ut < inn) {
    const ix = ko[ut++];
    const i = Math.floor(ix / sx);
    const j = Math.floor((ix - i * sx) / sy);
    const k = ix - i * sx - j * sy;
    const prova = (m: number): void => {
      if (!sett[m] && tillstand[m] !== BORT) {
        sett[m] = 1;
        ko[inn++] = m;
      }
    };
    if (i > 0) prova(ix - sx);
    if (i < nx - 1) prova(ix + sx);
    if (j > 0) prova(ix - sy);
    if (j < ny - 1) prova(ix + sy);
    if (k > 0) prova(ix - 1);
    if (k < nz - 1) prova(ix + 1);
  }
  return sett;
}

// ── Facit ───────────────────────────────────────────────────────────────────────────────────────────────

/** Bitens material i delens BTL-ram: lådan [x0, x0 + längd] (raka ändar) och alla sågade plan (N ut ur biten). */
function bitensPlanIBtl(bit: Bitram, ram: ReturnType<typeof delTillMaskin>): Plan[] {
  const iBtl = (p: Plan): Plan => ({ R: ram.fran(p.R), N: unit(ram.riktningFran(p.N)) });
  return [
    iBtl({ R: [bit.x0, 0, 0], N: [-1, 0, 0] }),
    iBtl({ R: [bit.x0 + bit.langd, 0, 0], N: [1, 0, 0] }),
    ...[bit.fram, bit.bak, ...bit.sidor].filter((p): p is Plan => p !== undefined).map(iBtl),
  ];
}

/**
 * Vilken av bitarna som är delen när flera kommer ut (Tvilling.bitram i delens kvartsvarv): den som innehåller flest av
 * delens materialpunkter (ett rutnät 48 × 12 × 12 i BTL-lådan, utanför alla avverkningar), vid lika den vars längd
 * ligger närmast delens. Så väljer operatören på avläggningsbordet: kilen och spillet bredvid den har samma längd
 * (balkar.ts losgor), bara den ena är delen. undefined = inga bitar.
 */
export function delensBit(del: Del, bitar: Bitram[], placering: { x0: number }): Bitram | undefined {
  if (bitar.length <= 1) return bitar[0];
  return delensBitMedAndel(del, bitar, placering)?.bit;
}

/**
 * Som delensBit, med andelen av delens materialpunkter som ligger i den valda biten (1 = allt material finns där).
 * En låg andel betyder att delen inte finns bland bitarna (sågad i flera stycken eller borta).
 */
export function delensBitMedAndel(del: Del, bitar: Bitram[], placering: { x0: number }): { bit: Bitram; andel: number } | undefined {
  const { bearbetningar } = facitbearbetningar(del);
  const L = del.langd;
  const H = del.btlHojd;
  const W = del.btlBredd;
  const punkter: Vek3[] = [];
  const [nx, ny, nz] = [48, 12, 12];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++)
      for (let k = 0; k < nz; k++) {
        const q: Vek3 = [((i + 0.5) * L) / nx, ((j + 0.5) * H) / ny, ((k + 0.5) * W) / nz];
        if (!bearbetningar.some((b) => iAvverkning(q, b.avverkning, 1e-6))) punkter.push(q);
      }
  const ram = delTillMaskin(del, placering.x0);
  let bast: { bit: Bitram; antal: number } | undefined;
  for (const bit of bitar) {
    const plan = bitensPlanIBtl(bit, ram);
    const antal = punkter.filter((q) => plan.every((p) => dot(p.N, sub(q, p.R)) <= 1e-6)).length;
    if (!bast || antal > bast.antal || (antal === bast.antal && Math.abs(bit.langd - L) < Math.abs(bast.bit.langd - L))) bast = { bit, antal };
  }
  return bast ? { bit: bast.bit, andel: punkter.length ? bast.antal / punkter.length : 1 } : undefined;
}

function iAvverkning(q: Vek3, a: Avverkning, tol: number): boolean {
  for (const k of a.volymer) if (inuti(q, k, tol)) return true;
  for (const c of a.cylindrar) if (inutiCylinder(q, c, tol)) return true;
  return false;
}

/** Delens bitar (delensBitar): bitarna som bedöms och hur stor del av delens material de har. */
export interface Delbitar {
  /** Tom = ingen bit (då är också andel 0). En bit = som delensBit; flera = delen består av flera bitar enligt BTL. */
  bitar: Bitram[];
  /** Andelen av delens materialpunkter som ligger i bitarna (1 = allt material finns där). */
  andel: number;
  /**
   * BTL-delen har inget material kvar: bearbetningarnas avverkningar täcker hela lådan (t.ex. två separerande ändsnitt
   * vars kvarvarande sidor inte möts). Det är ett fel i BTL:en, inte i kedjan.
   */
  tom: boolean;
  anm: string[];
}

/** Minsta andel av en bits egen volym som ska vara delens material för att biten ska räknas till delen. */
const DELBIT_MIN_ANDEL = 0.5;
/** Avståndet (mm) utanför en bits snittyta där kerfen provas mot avverkningarna (sågens kerf 5,4 mm). */
const DELNING_PROV = 1;

/** Provpunkter på bitens yta i planet p (N ut ur biten) inom bitens övriga plan och delens låda, högst ~maxPunkter. */
function ytpunkter(p: Plan, ovriga: Plan[], L: number, H: number, W: number, maxPunkter = 3000): Vek3[] {
  const { hörn } = snittpolygon(p, [...ovriga, ...ladaPlan(L, H, W)]);
  if (hörn.length < 3) return [];
  const { u, v } = planbas(unit(p.N));
  const o = hörn[0];
  const ab = hörn.map((q) => [dot(sub(q, o), u), dot(sub(q, o), v)]);
  const a0 = Math.min(...ab.map((q) => q[0]));
  const a1 = Math.max(...ab.map((q) => q[0]));
  const b0 = Math.min(...ab.map((q) => q[1]));
  const b1 = Math.max(...ab.map((q) => q[1]));
  const h = Math.max(1, Math.sqrt(((a1 - a0) * (b1 - b0)) / maxPunkter));
  const ut: Vek3[] = [];
  const alla = [...ovriga, ...ladaPlan(L, H, W)];
  for (let a = a0 + h / 2; a < a1; a += h)
    for (let b = b0 + h / 2; b < b1; b += h) {
      const q = add(o, add(mul(u, a), mul(v, b)));
      if (alla.every((x) => dot(x.N, sub(q, x.R)) <= 1e-6)) ut.push(q);
    }
  return ut;
}

/**
 * Bitarna som tillsammans är delen. Delens materialpunkter (rutnätet 48 × 12 × 12 i BTL-lådan utanför alla avverkningar,
 * som delensBitMedAndel) avgör: en bit hör till delen när minst hälften av bitens egen volym är delens material
 * (spillet bredvid en kil, avskär och råämnets rest gör det inte). Är det flera sådana bitar prövas varje snittyta på
 * dem: punkten 1 mm utanför ytan måste ligga i en avverkning (kerfen i ett 013 genom hela delen), utanför delens låda
 * eller i en annan av bitarna. Annars har kedjan delat delen där BTL:en inte gör det, och den bästa enskilda biten
 * bedöms som förut (felet syns som överskär och längdfel) [V: Abnahme_WBS #7 Pfette, yta 2 sågad 43,5 mm fel delade
 * delen i 928,5 + 48,1 mm; KIL-PAR-1 i U:\Laghem\Laghem-kilar-test.btl ger tre bitar à 785 mm som är delen].
 */
export function delensBitar(del: Del, bitar: Bitram[], placering: { x0: number }): Delbitar {
  const anm: string[] = [];
  const { bearbetningar } = facitbearbetningar(del);
  const L = del.langd;
  const H = del.btlHojd;
  const W = del.btlBredd;
  const material = (q: Vek3): boolean =>
    q[0] >= 0 && q[0] <= L && q[1] >= 0 && q[1] <= H && q[2] >= 0 && q[2] <= W && !bearbetningar.some((b) => iAvverkning(q, b.avverkning, 1e-6));
  const punkter: Vek3[] = [];
  const [nx, ny, nz] = [48, 12, 12];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++)
      for (let k = 0; k < nz; k++) {
        const q: Vek3 = [((i + 0.5) * L) / nx, ((j + 0.5) * H) / ny, ((k + 0.5) * W) / nz];
        if (material(q)) punkter.push(q);
      }
  if (!punkter.length) {
    anm.push('Facitets rutnät hittar inget material kvar i BTL-delen.');
    return { bitar: [], andel: 0, tom: true, anm };
  }
  if (!bitar.length) return { bitar: [], andel: 0, tom: false, anm };
  const ram = delTillMaskin(del, placering.x0);
  const plan = bitar.map((b) => bitensPlanIBtl(b, ram));
  const iBit = (q: Vek3, i: number): boolean => plan[i].every((p) => dot(p.N, sub(q, p.R)) <= 1e-6);
  const antal = bitar.map((_, i) => punkter.filter((q) => iBit(q, i)).length);
  // Andelen av bitens egen volym (rutnät över bitens låda i BTL-ramen) som är delens material.
  const egen = bitar.map((b, i) => {
    let inne = 0;
    let mat = 0;
    const xa = b.x0 - placering.x0;
    for (let a = 0; a < nx; a++)
      for (let j = 0; j < ny; j++)
        for (let k = 0; k < nz; k++) {
          const q: Vek3 = [xa + ((a + 0.5) * b.langd) / nx, ((j + 0.5) * H) / ny, ((k + 0.5) * W) / nz];
          if (!iBit(q, i)) continue;
          inne++;
          if (material(q)) mat++;
        }
    return inne ? mat / inne : 0;
  });
  // Bästa enskilda biten (delensBitMedAndel): flest materialpunkter, vid lika längden närmast delens.
  let bast = 0;
  for (let i = 1; i < bitar.length; i++)
    if (antal[i] > antal[bast] || (antal[i] === antal[bast] && Math.abs(bitar[i].langd - L) < Math.abs(bitar[bast].langd - L))) bast = i;
  const enBit = (): Delbitar => ({ bitar: [bitar[bast]], andel: antal[bast] / punkter.length, tom: false, anm });
  const valda = bitar.map((_, i) => i).filter((i) => antal[i] > 0 && egen[i] >= DELBIT_MIN_ANDEL);
  if (valda.length < 2) return enBit();
  // Varje snittyta på de valda bitarna ska gå genom en avverkning (eller ut ur delen, eller mot en annan vald bit).
  for (const i of valda) {
    for (const p of plan[i]) {
      const n = unit(p.N);
      const prov = ytpunkter(p, plan[i].filter((x) => x !== p), L, H, W);
      let fel = 0;
      let forsta: Vek3 | null = null;
      for (const s of prov) {
        const q = add(s, mul(n, DELNING_PROV));
        if (q[0] < -1e-6 || q[0] > L + 1e-6 || q[1] < -1e-6 || q[1] > H + 1e-6 || q[2] < -1e-6 || q[2] > W + 1e-6) continue;
        if (bearbetningar.some((b) => iAvverkning(q, b.avverkning, 0.5))) continue;
        if (valda.some((j) => j !== i && iBit(q, j))) continue;
        fel++;
        forsta ??= s;
      }
      if (fel > Math.max(2, 0.01 * prov.length)) {
        const f = forsta!;
        anm.push(
          `delen kom ut i ${valda.length} bitar men bit ${bitar[i].id} har en snittyta genom delens material utanför alla bearbetningar (vid ${f.map((v) => v.toFixed(1)).join(', ')}) – bedömer bara bit ${bitar[bast].id}`,
        );
        return enBit();
      }
    }
  }
  const iNagon = punkter.filter((q) => valda.some((i) => iBit(q, i))).length;
  anm.push(`delen består enligt BTL av ${valda.length} bitar (${valda.map((i) => bitar[i].id).join(', ')}): unionen bedöms`);
  return { bitar: valda.map((i) => bitar[i]), andel: iNagon / punkter.length, tom: false, anm };
}

/** x där planet skär linjen (y, z) (BTL-ramen). */
function xPa(p: Plan, y: number, z: number): number {
  return p.R[0] - (p.N[1] * (y - p.R[1]) + p.N[2] * (z - p.R[2])) / p.N[0];
}

/** Plan vars normal är så nära vinkelrät mot balken räknas inte som ändplan (balkar.ts LANGDSNITT_NX). */
const ANDPLAN_NX = 0.05;

/**
 * Var en avverkning slutar längs mittlinjen (y, z): för framänden den största x som tas bort, för bakänden den
 * minsta, med planet (N ut ur delen) som sätter gränsen. null = avverkningen når inte mittlinjen.
 */
function andeLangsLinjen(a: Avverkning, ande: 'fram' | 'bak', y: number, z: number): { x: number; plan: Plan } | null {
  let bast: { x: number; plan: Plan } | null = null;
  for (const k of a.volymer) {
    let lo = -Infinity;
    let hi = Infinity;
    let loPlan: Plan | null = null;
    let hiPlan: Plan | null = null;
    let tom = false;
    for (const p of k.plan) {
      if (Math.abs(p.N[0]) < 1e-9) {
        if (p.N[1] * (y - p.R[1]) + p.N[2] * (z - p.R[2]) > 1e-9) tom = true;
        continue;
      }
      const x = xPa(p, y, z);
      if (p.N[0] > 0 && x < hi) [hi, hiPlan] = [x, p];
      if (p.N[0] < 0 && x > lo) [lo, loPlan] = [x, p];
    }
    if (tom || lo > hi) continue;
    // Framänden: volymen ska börja före delen (lo = −∞) och sluta i ett plan med N_x ≥ ANDPLAN_NX; bakänden tvärtom.
    const g = ande === 'fram' ? (lo === -Infinity ? hiPlan : null) : hi === Infinity ? loPlan : null;
    if (!g || Math.abs(g.N[0]) / Math.hypot(g.N[0], g.N[1], g.N[2]) < ANDPLAN_NX) continue;
    const x = ande === 'fram' ? hi : lo;
    const ut: Plan = { R: g.R, N: [-g.N[0], -g.N[1], -g.N[2]] };
    if (!bast || (ande === 'fram' ? x > bast.x : x < bast.x)) bast = { x, plan: ut };
  }
  return bast;
}

/** Bitens ändar längs linjen (y, z) i BTL-ramen: lådans ändar och de sågade planen, längst in vinner (som förut). */
function bitensAndar(bitensPlan: Plan[], y: number, z: number): Record<'fram' | 'bak', { x: number; plan: Plan }> {
  const faktisk: Record<'fram' | 'bak', { x: number; plan: Plan }> = {
    fram: { x: xPa(bitensPlan[0], y, z), plan: bitensPlan[0] },
    bak: { x: xPa(bitensPlan[1], y, z), plan: bitensPlan[1] },
  };
  for (const p of bitensPlan) {
    if (Math.abs(p.N[0]) < ANDPLAN_NX) continue;
    const x = xPa(p, y, z);
    if (p.N[0] < 0 && (Math.abs(faktisk.fram.plan.N[0]) < ANDPLAN_NX || x > faktisk.fram.x)) faktisk.fram = { x, plan: p };
    if (p.N[0] > 0 && (Math.abs(faktisk.bak.plan.N[0]) < ANDPLAN_NX || x < faktisk.bak.x)) faktisk.bak = { x, plan: p };
  }
  return faktisk;
}

/**
 * Jämför delens avverkningar med tvillingens svep på biten. `placering.x0` = delens x = 0 i råämnets x
 * (ANSKARNING + nästningsoffset). Biten ska vara tagen i det kvartsvarv där delens orientering gäller.
 * Flera bitar (delensBitar, delen delas av sina egna bearbetningar): materialet bedöms mot unionen av bitarna och
 * ändarna längs linjen är den främsta respektive bakersta ände bland bitarna som linjen går genom.
 */
export function facit(del: Del, bearbetningar: FacitBearbetning[], bit: Bitram | readonly Bitram[], placering: { x0: number }, opt: FacitOptioner = {}): FacitRapport {
  const tol = opt.tolerans ?? 0.5;
  const maxPunkter = opt.maxPunkter ?? 60000;
  const marginal = opt.marginal ?? 5;
  const L = del.langd;
  const H = del.btlHojd;
  const W = del.btlBredd;
  const anm: string[] = [];
  const ram = delTillMaskin(del, placering.x0);
  const bitlista: readonly Bitram[] = Array.isArray(bit) ? bit : [bit as Bitram];
  const forstaBit = bitlista[0];
  if (Math.abs(forstaBit.bredd - del.bredd) > 1 || Math.abs(forstaBit.hojd - del.hojd) > 1) {
    anm.push(`biten är ${forstaBit.bredd.toFixed(1)} × ${forstaBit.hojd.toFixed(1)} i maskinen men delen ${del.bredd} × ${del.hojd} i orientering ${del.orientering} – fel kvartsvarv?`);
  }
  // Bitar ur samma råämne har gemensam historia: samma svep finns i flera bitar (räknas en gång).
  const sedda = new Set<string>();
  const svep = bitlista
    .flatMap((b) => b.svep)
    .filter((s) => {
      const k = `${s.enhet}|${s.verktyg}|${s.t0}|${s.t1}|${s.poser.length}|${s.poser[0]}|${s.poser[1]}|${s.poser[2]}`;
      if (bitlista.length > 1 && sedda.has(k)) return false;
      sedda.add(k);
      return true;
    })
    .filter((s) => s.form.typ !== 'penna' && (opt.utanVarvSkar || s.varvOk))
    .map((s) => avbildaSvep(s, ram.fran, ram.riktningFran));

  const planlista = bitlista.map((b) => bitensPlanIBtl(b, ram));
  // Faktiska ändar längs linjen (y, z): en bit som förut; flera bitar = den främsta/bakersta änden bland bitarna som
  // linjen går genom (en 013-kerf mellan två bitar är ingen ände).
  const faktiskLangs = (y: number, z: number): Record<'fram' | 'bak', { x: number; plan: Plan }> => {
    const per = planlista.map((pl) => bitensAndar(pl, y, z));
    if (per.length === 1) return per[0];
    const genom = per.filter((e) => e.fram.x < e.bak.x);
    if (!genom.length) return per[0];
    const fram = genom.reduce((a, e) => (e.fram.x < a.fram.x ? e : a)).fram;
    const bak = genom.reduce((a, e) => (e.bak.x > a.bak.x ? e : a)).bak;
    return { fram, bak };
  };
  // Material utanför biten (bortom dess sågade ändar och längdsnitt) följde med avskäret: det räknas som bortskuret.
  // Flera bitar: utanför alla.
  const utanforBiten = (q: Vek3): boolean => planlista.every((pl) => pl.some((p) => dot(p.N, sub(q, p.R)) > 1e-6));

  // Materialet som ska stå kvar: i delens låda, innanför de faktiska ändarna och utanför alla avverkningar.
  const iMaterial = (p: Vek3): boolean =>
    p[0] >= 0 && p[0] <= L && p[1] >= 0 && p[1] <= H && p[2] >= 0 && p[2] <= W && !bearbetningar.some((b) => iAvverkning(p, b.avverkning, 1e-6));

  const resultat: Bearbetningsfacit[] = [];
  for (const b of bearbetningar) {
    const a = b.avverkning;
    const omr = avverkningsLada(a, L, H, W);
    if (!omr) {
      resultat.push({ id: b.id, namn: b.namn, steg: 0, punkter: 0, skaBort: 0, bortskuret: 0, andel: 1, underskar: 0, underskarHorn: 0, lossnat: 0, overskar: 0, ok: true });
      if (a.volymer.length + a.cylindrar.length === 0) anm.push(`${b.id}: ingen avverkning (markering?) – inte provad`);
      continue;
    }
    const lo: Vek3 = [Math.max(0, omr.lo[0] - marginal), Math.max(0, omr.lo[1] - marginal), Math.max(0, omr.lo[2] - marginal)];
    const hi: Vek3 = [Math.min(L, omr.hi[0] + marginal), Math.min(H, omr.hi[1] + marginal), Math.min(W, omr.hi[2] + marginal)];
    const vol = Math.max(1e-9, (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]));
    const h = opt.steg ?? Math.min(5, Math.max(0.5, Math.cbrt(vol / maxPunkter)));
    const g: Rutnat = { lo, h, n: [0, 1, 2].map((d) => Math.max(1, Math.round((hi[d] - lo[d]) / h))) as [number, number, number] };
    const antal = g.n[0] * g.n[1] * g.n[2];
    const borta = new Uint8Array(antal);
    for (const s of svep) if (s.hi[0] >= lo[0] && s.lo[0] <= hi[0] && s.hi[1] >= lo[1] && s.lo[1] <= hi[1] && s.hi[2] >= lo[2] && s.lo[2] <= hi[2]) markeraSvep(s, g, borta);
    const horn = a.hornTolerans ?? 13;
    let skaBort = 0;
    let bortskuret = 0;
    let under = 0;
    let underHorn = 0;
    let over = 0;
    let lossnat = 0;
    const uLada: Lada = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    const oLada: Lada = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    const vidga = (l: Lada, q: Vek3): void => {
      for (let d = 0; d < 3; d++) {
        l.lo[d] = Math.min(l.lo[d], q[d]);
        l.hi[d] = Math.max(l.hi[d], q[d]);
      }
    };
    // Tillstånd per punkt: BORT (svept eller utanför biten), KVAR_A (kvar i den här avverkningen), KVAR_ANNAN (kvar i
    // en annan bearbetnings avverkning), KVAR (material som ska stå kvar = fäste för sammanhängande material).
    const tillstand = new Uint8Array(antal);
    let fasten = 0;
    for (let i = 0; i < g.n[0]; i++)
      for (let j = 0; j < g.n[1]; j++)
        for (let k = 0; k < g.n[2]; k++) {
          const ix = (i * g.n[1] + j) * g.n[2] + k;
          const q = punkt(g, i, j, k);
          const bort = borta[ix] === 1 || utanforBiten(q);
          if (iAvverkning(q, a, 1e-9)) {
            skaBort++;
            if (bort) bortskuret++;
            tillstand[ix] = bort ? BORT : KVAR_A;
          } else if (bort) {
            tillstand[ix] = BORT;
            if (!bearbetningar.some((x) => iAvverkning(q, x.avverkning, tol))) {
              over++;
              vidga(oLada, q);
            }
          } else if (bearbetningar.some((x) => x !== b && iAvverkning(q, x.avverkning, 1e-9))) tillstand[ix] = KVAR_ANNAN;
          else {
            tillstand[ix] = KVAR;
            fasten++;
          }
        }
    // Lossnat material: oskuret i avverkningen men inte förbundet med det som ska stå kvar. Kräver ett rutnät som är
    // tätare än sågens snittbredd (annars kan en punktkedja smita genom snittet) och att något fäste finns i rutnätet.
    const fast = fasten > 0 && h <= LOSS_MAX_STEG ? sammanhangande(tillstand, g.n) : null;
    for (let i = 0; i < g.n[0]; i++)
      for (let j = 0; j < g.n[1]; j++)
        for (let k = 0; k < g.n[2]; k++) {
          const ix = (i * g.n[1] + j) * g.n[2] + k;
          if (tillstand[ix] !== KVAR_A) continue;
          if (fast && !fast[ix]) {
            lossnat++;
            bortskuret++;
            continue;
          }
          const q = punkt(g, i, j, k);
          if (!iAvverkning(q, a, -tol)) continue;
          const iK = a.volymer.find((kv) => inuti(q, kv, 1e-9));
          if (iK && iHorn(q, iK, horn, iMaterial)) underHorn++;
          else {
            under++;
            vidga(uLada, q);
          }
        }
    const v = h * h * h;
    const r: Bearbetningsfacit = {
      id: b.id,
      namn: b.namn,
      steg: h,
      punkter: antal,
      skaBort: skaBort * v,
      bortskuret: bortskuret * v,
      andel: skaBort > 0 ? bortskuret / skaBort : 1,
      underskar: under * v,
      underskarHorn: underHorn * v,
      lossnat: lossnat * v,
      overskar: over * v,
      ok: under <= Math.max(2, 0.01 * skaBort) && over <= 2,
    };
    if (under > 0) r.underskarLada = uLada;
    if (over > 0) r.overskarLada = oLada;
    resultat.push(r);
  }
  // Ändarna längs tvärsnittets mittlinje. Förväntat: BTL:ens ändsnitt (flaggan `ande`, annars enstaka halvrum som skär
  // en ände) – längst in i delen vinner (en spets av två snitt, dubbelkap) – eller lådans ände. Faktiskt: bitens låda och
  // alla dess sågade plan (fram, bak och de övriga; balkar.ts behåller ersatta ändplan och lossnade insågningar bland
  // `sidor`) med normalen mot respektive ände, längst in vinner.
  const harFlagga = bearbetningar.some((b) => b.ande !== undefined);
  const forvantadLangs = (y: number, z: number): Record<'fram' | 'bak', { x: number; plan: Plan }> => {
    const forvantad: Record<'fram' | 'bak', { x: number; plan: Plan }> = {
      fram: { x: 0, plan: { R: [0, y, z], N: [-1, 0, 0] } },
      bak: { x: L, plan: { R: [L, y, z], N: [1, 0, 0] } },
    };
    for (const ande of ['fram', 'bak'] as const) {
      let bast: { x: number; plan: Plan } | null = null;
      for (const b of bearbetningar) {
        const a = b.avverkning;
        // Ett ändsnitt som inte gjorts alls (kedjan hoppade över det) syns som underskär i sin bearbetning, inte som längdfel.
        if (b.ande !== undefined && (opt.ejGjorda?.has(b.id) || (resultat.find((r) => r.id === b.id)?.andel ?? 1) < 0.05)) continue;
        let e: { x: number; plan: Plan } | null = null;
        if (b.ande !== undefined) e = b.ande === ande ? andeLangsLinjen(a, ande, y, z) : null;
        else if (!harFlagga && a.cylindrar.length === 0 && a.volymer.length === 1 && a.volymer[0].plan.length === 1) {
          e = andeLangsLinjen(a, ande, y, z);
          if (e && (ande === 'fram' ? Math.abs(e.x) >= L / 2 : Math.abs(e.x - L) >= L / 2)) e = null;
        }
        if (e && (!bast || (ande === 'fram' ? e.x > bast.x : e.x < bast.x))) bast = e;
      }
      // BTL-delen är lådan [0, L] snittad med ändsnitten: ett snitt som korsar mittlinjen utanför lådan ändrar inget.
      if (bast && (ande === 'fram' ? bast.x > 0 : bast.x < L)) forvantad[ande] = bast;
    }
    return forvantad;
  };
  // Kilform: går tvärsnittets mittlinje utanför delen (ändsnitten möts före mitten, t.ex. en kil vars tjocka ände är
  // tunnare än halva ämnet) mäts ändarna längs den linje i ett 12 × 12-rutnät över tvärsnittet där delen är längst
  // enligt BTL – båda ändarna, förväntat och faktiskt, längs samma linje.
  const yc = H / 2;
  const zc = W / 2;
  let [ly, lz] = [yc, zc];
  let forvantad = forvantadLangs(yc, zc);
  if (forvantad.bak.x - forvantad.fram.x <= 1e-6) {
    let bastLinje: { y: number; z: number; l: number } | null = null;
    for (let j = 0; j < 12; j++)
      for (let k = 0; k < 12; k++) {
        const y = ((j + 0.5) * H) / 12;
        const z = ((k + 0.5) * W) / 12;
        const f = forvantadLangs(y, z);
        const l = f.bak.x - f.fram.x;
        if (l > 1e-6 && (!bastLinje || l > bastLinje.l)) bastLinje = { y, z, l };
      }
    if (bastLinje) {
      [ly, lz] = [bastLinje.y, bastLinje.z];
      forvantad = forvantadLangs(ly, lz);
      anm.push(`tvärsnittets mittlinje går utanför delen (kilform): ändarna mäts längs y = ${ly.toFixed(1)}, z = ${lz.toFixed(1)}`);
    }
  }
  const faktisk = faktiskLangs(ly, lz);
  const andar: Andfacit[] = (['fram', 'bak'] as const).map((ande) => {
    const btlX = forvantad[ande].x;
    const faktiskX = faktisk[ande].x;
    const c = Math.min(1, Math.abs(dot(unit(forvantad[ande].plan.N), unit(faktisk[ande].plan.N))));
    return { ande, btlX, faktiskX, avvikelse: faktiskX - btlX, vinkel: (Math.acos(c) * 180) / Math.PI };
  });
  const langd = { btl: andar[1].btlX - andar[0].btlX, faktisk: andar[1].faktiskX - andar[0].faktiskX, avvikelse: 0 };
  langd.avvikelse = langd.faktisk - langd.btl;
  const overskarTotalt = resultat.reduce((s, r) => s + r.overskar, 0);
  const underskarTotalt = resultat.reduce((s, r) => s + r.underskar, 0);
  const andarOk = andar.every((e) => Math.abs(e.avvikelse) <= Math.max(1, tol) && e.vinkel <= 0.5);
  return {
    delId: del.id,
    ...(bitlista.length > 1 ? { bitar: bitlista.map((b) => b.id) } : {}),
    langd,
    andar,
    bearbetningar: resultat,
    overskarTotalt,
    underskarTotalt,
    ok: andarOk && resultat.every((r) => r.ok),
    anm,
  };
}

/**
 * Delens bearbetningar som facit-indata ur processgeometrin (src/job/processer/). Bearbetningar som inte kan tolkas
 * kommer i `fel` (de provas inte).
 */
export function facitbearbetningar(del: Del): { bearbetningar: FacitBearbetning[]; fel: string[] } {
  const bearbetningar: FacitBearbetning[] = [];
  const fel: string[] = [];
  for (const op of del.bearbetningar) {
    if (!op.utfor) continue;
    const pg = processgeometri(op, del);
    if ('fel' in pg) fel.push(`${op.id}: ${pg.fel}`);
    else {
      // Ändsnitt: 1/2-010, 1/2-011 och tapparna 1/2-050, 1/2-055, vars avverkning har ett halvrum bortom tappens spets
      // (processer/tapp.ts runtTapp, "kap vid tappens ände"): spetsen är delens ände, inte lådans [V: SSW_1200_800_p3 #0
      // Zange 1-055-3 P01 1368 P11 28 → spetsen vid 1396 av LENGTH 1400; Abnahme WBX Swiss #4 1-050-1 P07 125,26 med
      // sned spets som korsar mittlinjen vid 541,3 av 555,87 – materialet var rätt (andel 100 %, inget över-/underskär)].
      const andsnitt = op.process === 10 || op.process === 11 || op.process === 50 || op.process === 55;
      const ande = andsnitt && (op.grupp === 1 || op.grupp === 2) ? (op.grupp === 2 ? 'fram' : 'bak') : undefined;
      bearbetningar.push({ id: op.id, namn: op.namn, avverkning: pg.avverkning, ...(ande ? { ande } : {}) });
    }
  }
  return { bearbetningar, fel };
}

/**
 * Facit för en hel del: processgeometrin för varje bearbetning (facitbearbetningar) mot tvillingens bit. Ingången för
 * ett korpusskript: kör jobbet i tvillingen, ta biten delen blev (Tvilling.bitram) och delens placering i råämnet
 * (x0 = ANSKARNING, vid nästning + delens offset). Tolkningsfel står i `anm`.
 */
export function facitDel(del: Del, bit: Bitram | readonly Bitram[], placering: { x0: number }, opt: FacitOptioner = {}): FacitRapport {
  const { bearbetningar, fel } = facitbearbetningar(del);
  const r = facit(del, bearbetningar, bit, placering, opt);
  r.anm.push(...fel);
  return r;
}
