/**
 * WUP → delar för planeraren och simuleringen (WBZ 2.0). Läser en WUP-fil (WuPEditor, WuPWorks, hsbCAD eller
 * jobbförberedelsens skrivWup) och gör om den till samma BtlFil som lasBtl ger, så att valideringen, orienteringen,
 * nästningen, planeraren och tvillingen används oförändrade.
 *
 * Formatet: kartlaggning/07-wup-format-btl.md §3 (fält för fält, plan-ramarna i §3.4, avvikelserna i §3.9).
 *
 * Översättningen:
 *   LS lx, by, hz          → en del: LENGTH = lx, HEIGHT = by, WIDTH = hz (07 §3.4: LS by = BTL HEIGHT, hz = BTL WIDTH).
 *                            WUP:s bauteilram (X, Y, Z) är delens BTL-ram (x, y, z) i del.ts.
 *   SG genom hela delen    → BTL 1/2-010 (kap010): x = P01, α = P06, γ = P07, i = 1 → grupp 1, i = 2 → grupp 2
 *                            (07 §4.4, samma koppling som skrivWup i wup.ts, baklänges).
 *   allt annat             → färdig processgeometri (komponent.ts) i delens ram, en bearbetning per UNIT (eller per
 *                            fristående element): PSG = sågsnitt längs polygonens sträckor, PAF/TA = fickor, MP = borrhål,
 *                            PZF = tapp (fickan runt tappen), SG med begränsat djup = kerv, MPL/KN = märkning.
 *                            RBE2 ger en egen ram (origo i planets ram, vridningarna α, γ, δ).
 * Det som inte tolkas (QS, BT4/BT6, plattor, PSF, SZ, öppna fräskonturer …) blir en varning och hoppas över.
 */

import type { BtlDel, BtlFil, BtlProcess } from './btl.ts';
import { avkodaBtl } from './btl.ts';
import { kapplan, sidram, type Vek3 } from './del.ts';
import type { Avverkning, Komponent, Konvex, Plan, Processgeometri } from './komponent.ts';
import { add, cross, dot, ladplan, mul, neg, rad, snittpolygon, sub, unit, konvexHorn } from './processer/vektor.ts';
import { area2, prismaLutande, rundadPolygon, runtPrisma, utgang } from './processer/gemensam.ts';
import { SNITTBREDD } from './processer/kap.ts';
import { verktyg } from './maskindata.ts';

// ── Läsning ───────────────────────────────────────────────────────────────────

export type P2 = [number, number];

interface Rbe {
  e: number;
  x: number;
  y: number;
  z: number;
  a: number;
  g: number;
  d: number;
}

/** Punkt i en polygon (PP, KB) eller hel cirkel (MP). */
export type Punkt =
  | { typ: 'PP'; x: number; y: number; t: number; i: number; a: number }
  | { typ: 'KB'; x: number; y: number; r: number; rikt: string; t: number; i: number; a: number }
  | { typ: 'MP'; x: number; y: number; r: number; t: number; i: number };

type Element =
  | { typ: 'SG'; rad: number; x: number; y: number; z: number; a: number; g: number; h: number; e: number; i: number }
  | { typ: 'POLY'; nyckel: string; rad: number; e: number; i: number; T: number; punkter: Punkt[]; rbe?: Rbe }
  | { typ: 'TA'; rad: number; e: number; lx: number; by: number; xm: number; ym: number; z: number; t: number; r: number; a: number; d: number; i: number; rbe?: Rbe }
  | { typ: 'MPL'; rad: number; xa: number; ya: number; xe: number; ye: number; i: number; e: number }
  | { typ: 'KN'; rad: number; x: number; e: number; text: string; y: number };

interface Enhet {
  namn: string;
  rad: number;
  ident?: number;
  element: Element[];
}

interface WupDel {
  rad: number;
  lx: number;
  by: number;
  hz: number;
  namn: string;
  nr?: number;
  antal: number;
  designation: string;
  grupp: string;
  paket: string;
  material: string;
  enheter: Enhet[];
}

export interface WupLasning {
  version: string;
  namn: string;
  delar: WupDel[];
  /** RT-längder (råämnen i en WuPWorks-sparfil). */
  ramnen: number[];
  varningar: string[];
}

const tal = (s: string | undefined, std = 0): number => {
  if (s === undefined) return std;
  const v = Number(s.trim());
  return Number.isFinite(v) ? v : std;
};

const POLYGONER = new Set(['PAF', 'PSG', 'PZF', 'PML', 'PSF']);
const DELTYPER_EJ = new Set(['QS', 'BT4', 'BT6', 'BTN', 'EBT', 'MODUL']);
const IGNORERA = new Set(['VERSION', 'ANR', 'ELB', 'ELN', 'ZNR', 'REIHE', 'ELA', 'ELM', 'WNP', 'CAD', 'CADRELEASE', 'TXT', 'ENDMODUL']);

/** Läs WUP-texten (07 §3.1–3.9). Tål ENDUNIT/ENDRT utan semikolon, fyra decimaler och VERSION som saknas. */
export function lasWup(text: string): WupLasning {
  const ut: WupLasning = { version: '', namn: '', delar: [], ramnen: [], varningar: [] };
  let del: WupDel | null = null;
  let enhet: Enhet | null = null;
  let poly: Extract<Element, { typ: 'POLY' }> | null = null;
  let rbe: Rbe | undefined;
  let ejDel = '';
  const ejStodda = new Map<string, number[]>();
  const ejStodd = (nyckel: string, rad: number): void => {
    const l = ejStodda.get(nyckel) ?? [];
    l.push(rad);
    ejStodda.set(nyckel, l);
  };
  const lagg = (el: Element, nyckel: string): void => {
    if (!del) {
      if (!ejDel) ut.varningar.push(`Rad ${el.rad}: ${nyckel} utan föregående LS – hoppas över.`);
      return;
    }
    if (enhet) enhet.element.push(el);
    else del.enheter.push({ namn: `${nyckel} (rad ${el.rad})`, rad: el.rad, element: [el] });
  };

  const rader = text.replace(/^﻿/, '').split(/\r?\n/);
  for (let n = 0; n < rader.length; n++) {
    const rad = n + 1;
    let s = rader[n].trim();
    if (!s) continue;
    const m = /^([A-Za-z][A-Za-z0-9]*)\s*(.*)$/.exec(s);
    if (!m) continue;
    const nyckel = m[1].toUpperCase();
    if (nyckel === 'TXT') continue;
    // Allt efter ';' är kommentar (07 §3.1). UNIT-namn med ',' behålls hela.
    s = m[2];
    const semi = s.indexOf(';');
    const rest = (semi >= 0 ? s.slice(0, semi) : s).trim();
    const v = rest.split(',').map((x) => x.trim());
    const f = (i: number, std = 0): number => tal(v[i], std);

    if (nyckel === 'VERSION') {
      ut.version = rest;
      continue;
    }
    if (nyckel === 'ELN') {
      ut.namn = rest;
      continue;
    }
    if (IGNORERA.has(nyckel)) continue;
    if (nyckel === 'RT') {
      if (f(0) > 0) ut.ramnen.push(f(0));
      continue;
    }
    if (nyckel === 'ENDRT') continue;
    if (nyckel === 'LS' || nyckel === 'OG' || nyckel === 'UG') {
      // LS lx, by, hz, x, y, i, name, z (07 §3.5).
      del = { rad, lx: f(0), by: f(1), hz: f(2), namn: v[6] ?? '', antal: 1, designation: '', grupp: '', paket: '', material: '', enheter: [] };
      ut.delar.push(del);
      enhet = null;
      poly = null;
      rbe = undefined;
      ejDel = '';
      continue;
    }
    if (DELTYPER_EJ.has(nyckel) || /^PL[IA]\d+$/.test(nyckel) || nyckel === 'SLI' || nyckel === 'SLA') {
      ut.varningar.push(`Rad ${rad}: ${nyckel} är ingen balk (LS) – delen och dess bearbetningar hoppas över.`);
      del = null;
      enhet = null;
      poly = null;
      ejDel = nyckel;
      continue;
    }
    if (nyckel === 'PROPERTY') {
      const k = (v[0] ?? '').toLowerCase();
      const varde = v.slice(1).join(',').trim().replace(/^"|"$/g, '');
      if (enhet && k === 'processident') {
        const id = Number(varde);
        if (Number.isFinite(id)) enhet.ident = id;
      }
      else if (del && !enhet) {
        if (k === 'count') del.antal = Math.max(1, Math.round(tal(varde, 1)));
        else if (k === 'singlemembernumber') del.nr = Math.round(tal(varde, 0));
        else if (k === 'designation') del.designation = varde;
        else if (k === 'group') del.grupp = varde;
        else if (k === 'package') del.paket = varde;
        else if (k === 'material') del.material = varde;
      }
      continue;
    }
    if (nyckel === 'UNIT') {
      if (!del) continue;
      enhet = { namn: rest, rad, element: [] };
      del.enheter.push(enhet);
      poly = null;
      continue;
    }
    if (nyckel === 'ENDUNIT') {
      enhet = null;
      poly = null;
      rbe = undefined;
      continue;
    }
    if (nyckel === 'RBE2') {
      rbe = { e: f(0), x: f(1), y: f(2), z: f(3), a: f(4), g: f(5), d: f(6) };
      poly = null;
      continue;
    }
    if (nyckel === 'ENDRBE2') {
      rbe = undefined;
      poly = null;
      continue;
    }
    if (nyckel === 'SG') {
      lagg({ typ: 'SG', rad, x: f(0), y: f(1), z: f(2), a: f(3, 90), g: f(4, 90), h: f(5), e: f(6, 2), i: f(7, 3) }, nyckel);
      poly = null;
      continue;
    }
    if (POLYGONER.has(nyckel)) {
      const el: Extract<Element, { typ: 'POLY' }> = { typ: 'POLY', nyckel, rad, e: f(0, 2), i: f(1, 0), T: f(2, 0), punkter: [], rbe };
      lagg(el, nyckel);
      poly = el;
      continue;
    }
    if (nyckel === 'PP' || nyckel === 'KB' || nyckel === 'MP') {
      if (!poly) {
        if (del) ut.varningar.push(`Rad ${rad}: ${nyckel} utan PAF/PSG/PZF – hoppas över.`);
        continue;
      }
      if (nyckel === 'PP') poly.punkter.push({ typ: 'PP', x: f(0), y: f(1), t: f(2), i: f(3), a: f(4) });
      else if (nyckel === 'KB') poly.punkter.push({ typ: 'KB', x: f(0), y: f(1), r: f(2), rikt: v[3] ?? 'Acc', t: f(4), i: f(5), a: f(6) });
      else poly.punkter.push({ typ: 'MP', x: f(0), y: f(1), r: f(2), t: f(3), i: f(4) });
      continue;
    }
    if (nyckel === 'TA') {
      // I filerna står planet först (11 värden), i specen inte (10 värden) – då gäller PAF:ens plan (07 §3.9 punkt 1).
      const o = v.length >= 11 ? 1 : 0;
      const e = o ? f(0, 2) : (poly?.e ?? rbe?.e ?? 2);
      lagg({ typ: 'TA', rad, e, lx: f(o), by: f(o + 1), xm: f(o + 2), ym: f(o + 3), z: f(o + 4), t: f(o + 5), r: f(o + 6), a: f(o + 7), d: f(o + 8), i: f(o + 9), rbe }, nyckel);
      continue;
    }
    if (nyckel === 'MPL') {
      lagg({ typ: 'MPL', rad, xa: f(0), ya: f(1), xe: f(2), ye: f(3), i: f(4), e: f(5, 2) }, nyckel);
      poly = null;
      continue;
    }
    if (nyckel === 'KN') {
      lagg({ typ: 'KN', rad, x: f(0), e: f(1, 2), text: v[2] ?? '', y: f(3) }, nyckel);
      poly = null;
      continue;
    }
    if (del) ejStodd(nyckel, rad);
  }
  for (const [k, r] of ejStodda) ut.varningar.push(`${k} stöds inte i simuleringen än (rad ${r.slice(0, 5).join(', ')}${r.length > 5 ? ' …' : ''}) – hoppas över.`);
  return ut;
}

// ── Ramar ─────────────────────────────────────────────────────────────────────

/** Ram med origo och axlar; ez = utåtnormalen (07 §3.4: zE = xE × yE). */
export interface Ram {
  O: Vek3;
  ex: Vek3;
  ey: Vek3;
  ez: Vek3;
}

/** WUP-ebene → BTL-referenssida (07 §3.4: RS1 = e3, RS2 = e4, RS3 = e1, RS4 = e2). */
export const EBENE_SIDA: Record<number, number> = { 1: 3, 2: 4, 3: 1, 4: 2 };

export interface Matt {
  langd: number;
  btlHojd: number;
  btlBredd: number;
}

/** Planets ram (07 §3.4-tabellen): e1–e4 = sidramarna för RS3, RS4, RS1, RS2; e5/e6 ändytorna [T: origo]. */
function planram(e: number, m: Matt): Ram | null {
  const sida = EBENE_SIDA[e];
  if (sida) {
    const r = sidram(sida, m.btlHojd, m.btlBredd);
    return { O: r.O, ex: r.ex, ey: r.ey, ez: r.ez };
  }
  if (e === 5) return { O: [0, 0, 0], ex: [0, 0, 1], ey: [0, 1, 0], ez: [-1, 0, 0] };
  if (e === 6) return { O: [m.langd, 0, m.btlBredd], ex: [0, 0, -1], ey: [0, 1, 0], ez: [1, 0, 0] };
  return null;
}

/** RBE2: origo (x, y, z) i planets ram, vridning α om Z, γ om nya X′, δ om Z″ (07 §3.6). */
function rbeRam(bas: Ram, r: Rbe): Ram {
  const O = add(bas.O, add(mul(bas.ex, r.x), add(mul(bas.ey, r.y), mul(bas.ez, r.z))));
  const ca = Math.cos(rad(r.a));
  const sa = Math.sin(rad(r.a));
  const ex1 = add(mul(bas.ex, ca), mul(bas.ey, sa));
  const ey1 = add(mul(bas.ex, -sa), mul(bas.ey, ca));
  const cg = Math.cos(rad(r.g));
  const sg = Math.sin(rad(r.g));
  const ey2 = add(mul(ey1, cg), mul(bas.ez, sg));
  const ez2 = add(mul(ey1, -sg), mul(bas.ez, cg));
  const cd = Math.cos(rad(r.d));
  const sd = Math.sin(rad(r.d));
  return { O, ex: unit(add(mul(ex1, cd), mul(ey2, sd))), ey: unit(add(mul(ex1, -sd), mul(ey2, cd))), ez: unit(ez2) };
}

export const pkt = (r: Ram, x: number, y: number, z = 0): Vek3 => add(r.O, add(mul(r.ex, x), add(mul(r.ey, y), mul(r.ez, z))));

// ── Polygoner ─────────────────────────────────────────────────────────────────

/** PP/KB-följden som punkter i planet (bågarna som korda med högst 0,05 mm pilhöjd). */
function polygon2d(pp: Punkt[]): { pts: P2[]; sluten: boolean; minRadie?: number } {
  const pts: P2[] = [];
  let minRadie: number | undefined;
  for (const p of pp) {
    if (p.typ === 'MP') continue;
    if (!pts.length || p.typ === 'PP') {
      pts.push([p.x, p.y]);
      continue;
    }
    // KB: båge från föregående punkt till (x, y). Acc/ACC moturs, Acw/ACW medurs; versaler = mer än 180° (07 §3.6).
    const a = pts[pts.length - 1];
    const b: P2 = [p.x, p.y];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const c = Math.hypot(dx, dy);
    if (c < 1e-9) continue;
    const r = Math.max(Math.abs(p.r), c / 2);
    minRadie = minRadie === undefined ? r : Math.min(minRadie, r);
    const moturs = p.rikt.toLowerCase() === 'acc';
    const stor = p.rikt === 'ACC' || p.rikt === 'ACW';
    const h = Math.sqrt(Math.max(0, r * r - (c / 2) * (c / 2)));
    // Moturs ≤ 180°: centrum till vänster om kordan; medurs: till höger; > 180°: tvärtom.
    const vanster = moturs !== stor;
    const nx = (vanster ? -dy : dy) / c;
    const ny = (vanster ? dx : -dx) / c;
    const cx = (a[0] + b[0]) / 2 + nx * h;
    const cy = (a[1] + b[1]) / 2 + ny * h;
    const v0 = Math.atan2(a[1] - cy, a[0] - cx);
    let v1 = Math.atan2(b[1] - cy, b[0] - cx);
    if (moturs) while (v1 <= v0) v1 += 2 * Math.PI;
    else while (v1 >= v0) v1 -= 2 * Math.PI;
    const svep = v1 - v0;
    const steg = Math.max(2, Math.ceil(Math.abs(svep) / (2 * Math.acos(Math.max(-1, 1 - 0.05 / r)))));
    for (let k = 1; k <= steg; k++) {
      const w = v0 + (svep * k) / steg;
      pts.push(k === steg ? b : [cx + r * Math.cos(w), cy + r * Math.sin(w)]);
    }
  }
  const rena: P2[] = [];
  for (const q of pts) if (!rena.length || Math.hypot(rena[rena.length - 1][0] - q[0], rena[rena.length - 1][1] - q[1]) > 1e-6) rena.push(q);
  const sluten = rena.length > 2 && Math.hypot(rena[0][0] - rena[rena.length - 1][0], rena[0][1] - rena[rena.length - 1][1]) < 0.01;
  if (sluten) rena.pop();
  return { pts: rena, sluten, minRadie };
}

export const moturs = (pts: P2[]): P2[] => (area2(pts) < 0 ? [...pts].reverse() : pts);

function arKonvex(pts: P2[]): boolean {
  let tecken = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const c = pts[(i + 2) % pts.length];
    const k = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(k) < 1e-9) continue;
    const t = Math.sign(k);
    if (tecken && t !== tecken) return false;
    tecken = t;
  }
  return true;
}

/** Öronklippning av en enkel moturs polygon → trianglar. */
function trianglar(pts: P2[]): P2[][] {
  const idx = pts.map((_, i) => i);
  const ut: P2[][] = [];
  const kors = (o: P2, a: P2, b: P2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  let skydd = 0;
  while (idx.length > 3 && skydd++ < 10_000) {
    let klippt = false;
    for (let k = 0; k < idx.length; k++) {
      const a = pts[idx[(k + idx.length - 1) % idx.length]];
      const b = pts[idx[k]];
      const c = pts[idx[(k + 1) % idx.length]];
      if (kors(a, b, c) <= 1e-12) continue;
      let inne = false;
      for (const j of idx) {
        const q = pts[j];
        if (q === a || q === b || q === c) continue;
        if (kors(a, b, q) >= 0 && kors(b, c, q) >= 0 && kors(c, a, q) >= 0) {
          inne = true;
          break;
        }
      }
      if (inne) continue;
      ut.push([a, b, c]);
      idx.splice(k, 1);
      klippt = true;
      break;
    }
    if (!klippt) break;
  }
  if (idx.length === 3) ut.push(idx.map((i) => pts[i]));
  return ut;
}

/** Sutherland–Hodgman: polygonen (moturs) klippt med den konvexa klipp-polygonen (moturs). */
function klipp(poly: P2[], klipp: P2[]): P2[] {
  let ut = poly;
  for (let i = 0; i < klipp.length && ut.length; i++) {
    const a = klipp[i];
    const b = klipp[(i + 1) % klipp.length];
    const sida = (p: P2): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const inn = ut;
    ut = [];
    for (let k = 0; k < inn.length; k++) {
      const p = inn[k];
      const q = inn[(k + 1) % inn.length];
      const sp = sida(p);
      const sq = sida(q);
      if (sp >= -1e-9) ut.push(p);
      if ((sp > 1e-9 && sq < -1e-9) || (sp < -1e-9 && sq > 1e-9)) {
        const t = sp / (sp - sq);
        ut.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
  }
  const rena: P2[] = [];
  for (const q of ut) if (!rena.length || Math.hypot(rena[rena.length - 1][0] - q[0], rena[rena.length - 1][1] - q[1]) > 1e-6) rena.push(q);
  if (rena.length > 1 && Math.hypot(rena[0][0] - rena[rena.length - 1][0], rena[0][1] - rena[rena.length - 1][1]) < 1e-6) rena.pop();
  return rena;
}

const iRam = (r: Ram, q: Vek3): P2 => [dot(sub(q, r.O), r.ex), dot(sub(q, r.O), r.ey)];

/** Delens tvärsnitt i planet z = 0 i ramen (konvex, moturs i ramens xy) – tomt om planet missar delen. */
export function fotavtryck(r: Ram, m: Matt): P2[] {
  const { hörn } = snittpolygon({ R: r.O, N: r.ez }, ladplan(m));
  return hörn.length >= 3 ? moturs(hörn.map((q) => iRam(r, q))) : [];
}

/** Ligger q i polygonen (eller inom 0,05 mm från kanten)? */
export function inuti(q: P2, poly: P2[]): boolean {
  if (tillKant(q, poly) < 0.05) return true;
  let inne = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a[1] > q[1] !== c[1] > q[1] && q[0] < ((c[0] - a[0]) * (q[1] - a[1])) / (c[1] - a[1]) + a[0]) inne = !inne;
  }
  return inne;
}

/** Avstånd från punkten q till närmaste kant av den konvexa polygonen. */
export function tillKant(q: P2, poly: P2[]): number {
  let d = Number.POSITIVE_INFINITY;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ab: P2 = [b[0] - a[0], b[1] - a[1]];
    const l2 = ab[0] * ab[0] + ab[1] * ab[1];
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1]) / l2)) : 0;
    d = Math.min(d, Math.hypot(q[0] - a[0] - t * ab[0], q[1] - a[1] - t * ab[1]));
  }
  return d;
}

// ── Element → komponenter ────────────────────────────────────────────────────

export interface Bygge {
  m: Matt;
  kalla: string;
  komponenter: Komponent[];
  avverkning: Avverkning;
  anm: string[];
  /** Planet för maskinsidan (första elementets). */
  ebene?: number;
  /** Vad bearbetningen är (för planerarens sortering). */
  slag?: 'tapp' | 'ficka' | 'lax' | 'borr' | 'sag' | 'kerv' | 'mark';
  /** Fickor tidigare i delen (plan, golvdjup, polygon i planets ram) – för djupet under en ficka ovanför. */
  fickor: { ebene: number; djup: number; poly: P2[] }[];
}

export const rorDelen = (k: Konvex, m: Matt): boolean => konvexHorn(k, m).length > 0;

/**
 * Ficka: golvet i ramens plan z = zGolv, polygonen (moturs i ramen) prismat utåt (+ez) genom delen.
 * Väggarnas lutning (PP α) vidgar (+) eller smalnar (−) fickan utåt (laxstjärt = −16, 07 §4.4).
 */
export function ficka(b: Bygge, r: Ram, pts: P2[], zGolv: number, ext: { lutning?: number; hornradie?: number; kalla: string; ebene?: number }): void {
  if (pts.length < 3) {
    b.anm.push(`${ext.kalla}: polygonen har färre än tre hörn – hoppas över`);
    return;
  }
  const golvRam: Ram = { ...r, O: pkt(r, 0, 0, zGolv) };
  const n = r.ez;
  let fot = fotavtryck(golvRam, b.m);
  let golv = golvRam;
  if (!fot.length) {
    // Genomgående: golvet ligger under delen – lägg det strax ovanför motsatta sidan.
    let tjock = 0;
    for (const x of [0, b.m.langd]) for (const y of [0, b.m.btlHojd]) for (const z of [0, b.m.btlBredd]) tjock = Math.max(tjock, -dot(sub([x, y, z], r.O), n));
    golv = { ...r, O: pkt(r, 0, 0, -tjock + 0.01) };
    fot = fotavtryck(golv, b.m);
    if (!fot.length) {
      b.anm.push(`${ext.kalla}: fickan ligger utanför delen`);
      return;
    }
  }
  const lokal = pts.map((q) => iRam(golv, pkt(golvRam, q[0], q[1])));
  const kontur2 = klipp(lokal, fot);
  if (kontur2.length < 3) {
    b.anm.push(`${ext.kalla}: fickan ligger utanför delen`);
    return;
  }
  const oppen = kontur2.map((q, i) => {
    const s = kontur2[(i + 1) % kontur2.length];
    return tillKant([(q[0] + s[0]) / 2, (q[1] + s[1]) / 2], fot) < 0.02;
  });
  const kontur = kontur2.map((q) => pkt(golv, q[0], q[1]));
  let djup = 0;
  for (const q of kontur) djup = Math.max(djup, utgang(q, n, b.m));
  const poly3 = pts.map((q) => pkt(golvRam, q[0], q[1]));
  let lutning = ext.lutning ?? 0;
  // Fräsarna: raka (0°) och laxstjärt 15° (cam/fras.ts). WuPEditor skriver hålet med 16° (07 §4.4, TESTVERBINDUNG).
  if (lutning && Math.abs(Math.abs(lutning) - 15) <= 1.5 && Math.abs(lutning) !== 15) {
    b.anm.push(`${ext.kalla}: väggvinkeln ${Math.abs(lutning)}° görs med laxstjärtsfräsen 15°`);
    lutning = Math.sign(lutning) * 15;
  }
  if (arKonvex(pts)) b.avverkning.volymer.push(prismaLutande(poly3, n, 0, Number.POSITIVE_INFINITY, lutning));
  else {
    for (const t of trianglar(pts)) b.avverkning.volymer.push(prismaLutande(t.map((q) => pkt(golvRam, q[0], q[1])), n, 0, Number.POSITIVE_INFINITY, 0));
    if (lutning) b.anm.push(`${ext.kalla}: icke-konvex kontur – väggarnas lutning ${lutning}° ingår inte i avverkningen`);
  }
  // Ligger fickan helt inom en grundare ficka tidigare i samma plan, är materialet ovanför redan borta: djupet räknas från
  // den fickans golv (som BTL-tolkningen av 055 under 053, tapp.ts halvolym; WuPWorks TA 4 −20 före PAF 4 −47, 09 §4).
  if (ext.ebene !== undefined) {
    const t = -zGolv;
    let ovan = 0;
    for (const f of b.fickor) {
      if (f.ebene !== ext.ebene || f.djup >= t - 0.01 || f.djup <= ovan) continue;
      if (kontur2.every((q) => inuti(q, f.poly))) ovan = f.djup;
    }
    if (ovan > 0) {
      djup = Math.min(djup, t - ovan);
      b.anm.push(`${ext.kalla}: fickan ligger under en ficka ${ovan} mm djup – komponentens djup ${Math.round((t - ovan) * 100) / 100} mm`);
    }
    b.fickor.push({ ebene: ext.ebene, djup: t, poly: pts });
  }
  const k: Extract<Komponent, { typ: 'ficka' }> = { typ: 'ficka', golv: { R: golv.O, N: n }, kontur, oppen, djup, kalla: ext.kalla };
  if (lutning) k.vaggVinkel = Math.abs(lutning);
  if (ext.hornradie !== undefined) k.hornradie = ext.hornradie;
  b.komponenter.push(k);
}

/** Tapp (PZF): tappens tvärsnitt står kvar, skivan runt den från ansatsen (z = zBas) h mm utåt tas bort. */
function tapp(b: Bygge, r: Ram, pts: P2[], zBas: number, h: number, lutning: number, kalla: string): void {
  const bas: Ram = { ...r, O: pkt(r, 0, 0, zBas) };
  const fot = fotavtryck(bas, b.m);
  if (!fot.length || pts.length < 3 || !(h > 0)) {
    b.anm.push(`${kalla}: tappen ligger utanför delen eller saknar höjd`);
    return;
  }
  const poly3 = pts.map((q) => pkt(bas, q[0], q[1]));
  b.avverkning.volymer.push(...runtPrisma(poly3, r.ez, 0, h, lutning).filter((v) => rorDelen(v, b.m)));
  const k: Extract<Komponent, { typ: 'ficka' }> = {
    typ: 'ficka',
    golv: { R: bas.O, N: r.ez },
    kontur: fot.map((q) => pkt(bas, q[0], q[1])),
    oppen: fot.map(() => true),
    oar: [poly3],
    djup: h,
    kalla: `${kalla} (runt tappen)`,
  };
  if (lutning) k.vaggVinkel = Math.abs(lutning);
  b.komponenter.push(k);
}

/** Borrhål (MP i PAF): cirkeln i ramens plan, axeln in i delen (−ez), djupet |t|. */
export function borr(b: Bygge, r: Ram, p: Extract<Punkt, { typ: 'MP' }>, z0: number, kalla: string): void {
  const start = pkt(r, p.x, p.y, z0);
  const axel = neg(r.ez);
  const djup = Math.abs(p.t);
  const diameter = 2 * Math.abs(p.r);
  if (!(djup > 0 && diameter > 0)) {
    b.anm.push(`${kalla}: MP utan djup eller radie – hoppas över`);
    return;
  }
  const genomDjup = utgang(start, axel, b.m);
  const cyl = { start, axel, djup: Math.min(djup, Number.isFinite(genomDjup) ? genomDjup + 2 : djup), diameter };
  b.avverkning.cylindrar.push({ ...cyl, djup });
  b.komponenter.push({ typ: 'borr', cyl, genom: Number.isFinite(genomDjup) && djup >= genomDjup - 0.01, kalla });
}

/** PSG: en sågsträcka per PP-par; djup |t|, klingans lutning α, kerfens sida ur hundratalet i styrkoden (07 §3.7). */
function sagpolygon(b: Bygge, r: Ram, pp: Punkt[], kalla: string): void {
  const p = pp.filter((x): x is Extract<Punkt, { typ: 'PP' }> => x.typ === 'PP');
  if (pp.some((x) => x.typ !== 'PP')) b.anm.push(`${kalla}: PSG tillåter bara PP – KB/MP hoppas över`);
  for (let k = 1; k < p.length; k++) {
    const A = pkt(r, p[k - 1].x, p[k - 1].y);
    const B = pkt(r, p[k].x, p[k].y);
    const l = sub(B, A);
    if (Math.hypot(...l) < 1e-6) continue;
    const linje = unit(l);
    const d = Math.abs(p[k].t);
    if (!(d > 0)) continue;
    const a = p[k].a;
    const m = unit(cross(r.ez, linje)); // vänster om linjen sett utifrån
    const g = unit(add(mul(neg(r.ez), Math.cos(rad(a))), mul(m, Math.sin(rad(a))))); // nedåt i snittytan [T: α > 0 lutar åt vänster]
    let nf = unit(cross(g, linje));
    if (dot(nf, m) < 0) nf = neg(nf);
    const hundra = Math.floor((Math.abs(p[k].i) % 1000) / 100);
    const tio = Math.floor((Math.abs(p[k].i) % 100) / 10);
    const w = SNITTBREDD;
    // Tiotalet: 1 = överskär (klingan når ändpunkterna på fulla djupet och skär förbi dem vid ytan), 2 = underskär
    // (snittet stannar inom ändpunkterna) – 07 §3.7. Överskäret = så långt klingans båge når vid ytan,
    // √(R² − (R − djup)²) förbi varje ändpunkt; förenklat till fulla djupet hela vägen dit [T].
    const Rk = verktyg(20).diameter / 2;
    const over = tio === 2 ? 0 : d < Rk ? Math.sqrt(Rk * Rk - (Rk - d) * (Rk - d)) : Rk;
    const rand: Plan[] = [
      { R: sub(A, mul(linje, over)), N: neg(linje) },
      { R: add(B, mul(linje, over)), N: linje },
      { R: pkt(r, 0, 0, -d), N: neg(r.ez) },
    ];
    if (over > 0 && k === 1) b.anm.push(`${kalla}: överskär – klingan (Ø${2 * Rk}) skär ${Math.round(over)} mm förbi ändpunkterna vid ytan, djupet ${d} mm`);
    let vol: Konvex;
    let N: Vek3;
    if (hundra === 1) {
      // 100: radiekorrigering vänster om färdriktningen.
      vol = { plan: [...rand, { R: add(A, mul(nf, w)), N: nf }, { R: A, N: neg(nf) }] };
      N = nf;
    } else if (hundra === 2) {
      vol = { plan: [...rand, { R: A, N: nf }, { R: sub(A, mul(nf, w)), N: neg(nf) }] };
      N = neg(nf);
    } else {
      vol = { plan: [...rand, { R: add(A, mul(nf, w / 2)), N: nf }, { R: sub(A, mul(nf, w / 2)), N: neg(nf) }] };
      N = nf;
    }
    if (!rorDelen(vol, b.m)) {
      b.anm.push(`${kalla}: sträcka ${k} ligger utanför delen`);
      continue;
    }
    b.komponenter.push({ typ: 'snitt', plan: { R: A, N }, inom: vol, kalla: `${kalla} sträcka ${k}` });
    b.avverkning.volymer.push(vol);
  }
}

/** SG med begränsat djup (h < tvärmåttet): två eller fler i samma UNIT med motsatta kerfsidor bildar en kil (kerv). */
function sgDelvis(b: Bygge, sgs: Extract<Element, { typ: 'SG' }>[], kalla: string): void {
  const snitt = sgs.flatMap((s) => {
    const sida = EBENE_SIDA[s.e];
    const r = planram(s.e, b.m);
    if (!sida || !r) {
      b.anm.push(`${kalla}: SG i e${s.e} stöds inte (bara e1–e4)`);
      return [];
    }
    const sr = sidram(sida, b.m.btlHojd, b.m.btlBredd);
    const P: Vek3 = [s.x, s.y, s.z];
    const grupp = s.i === 2 ? 2 : s.i === 1 ? 1 : s.x < b.m.langd / 2 ? 2 : 1;
    const k = kapplan(grupp, { P01: dot(sub(P, sr.O), sr.ex), P02: dot(sub(P, sr.O), sr.ey), P03: 0, P06: s.a, P07: s.g }, sr, b.m.btlHojd, b.m.btlBredd);
    const skiva: Plan = { R: pkt(r, 0, 0, -s.h), N: neg(r.ez) };
    return [{ s, R: k.R, N: k.N, skiva }];
  });
  if (!snitt.length) return;
  const harPlus = snitt.some((x) => x.N[0] > 1e-6);
  const harMinus = snitt.some((x) => x.N[0] < -1e-6);
  if (snitt.length >= 2 && harPlus && harMinus) {
    const v: Konvex = { plan: [...snitt.map((x) => ({ R: x.R, N: neg(x.N) })), ...snitt.map((x) => x.skiva)] };
    for (const x of snitt) b.komponenter.push({ typ: 'snitt', plan: { R: x.R, N: x.N }, inom: v, kalla: `${kalla} (SG rad ${x.s.rad})` });
    b.avverkning.volymer.push(v);
    return;
  }
  for (const x of snitt) {
    const v: Konvex = { plan: [{ R: x.R, N: neg(x.N) }, { R: add(x.R, mul(x.N, SNITTBREDD)), N: x.N }, x.skiva] };
    b.komponenter.push({ typ: 'snitt', plan: { R: x.R, N: x.N }, inom: v, kalla: `${kalla} (SG rad ${x.s.rad})` });
    b.avverkning.volymer.push(v);
    b.anm.push(`${kalla}: ensamt SG med djupet ${x.s.h} mm – bara klingans snitt tas bort [T]`);
  }
}

/** Ett element (utom hela SG) → komponenter i bygget. */
function element(b: Bygge, el: Element, kalla: string): void {
  if (el.typ === 'SG') return;
  if (el.typ === 'MPL' || el.typ === 'KN') {
    const sida = EBENE_SIDA[el.e];
    const r = planram(el.e, b.m);
    if (!sida || !r) {
      b.anm.push(`${kalla}: märkning i e${el.e} stöds inte`);
      return;
    }
    b.ebene ??= el.e;
    b.slag ??= 'mark';
    if (el.typ === 'MPL') b.komponenter.push({ typ: 'markering', sida, linjer: [{ a: pkt(r, el.xa, el.ya), e: pkt(r, el.xe, el.ye) }], kalla });
    else if (el.text) b.komponenter.push({ typ: 'markering', sida, linjer: [], text: { pos: pkt(r, el.x, el.y), hojd: 20, vinkel: 0, innehall: el.text }, kalla });
    return;
  }
  const bas = planram(el.rbe?.e ?? el.e, b.m);
  if (!bas) {
    b.anm.push(`${kalla}: plan ${el.rbe?.e ?? el.e} finns inte för en balk`);
    return;
  }
  b.ebene ??= el.rbe?.e ?? el.e;
  const r = el.rbe ? rbeRam(bas, el.rbe) : bas;
  if (el.typ === 'TA') {
    // TA e, lx, by, xm, ym, z, t, r, α, δ, i: rektangeln lx × by kring (xm, ym), vriden α, djupet |t| (07 §3.6).
    const hr = el.r > 0 ? el.r : 15; // WuPWorks ErsatzEckradius = 15 (WuPWorks.ini:3-5)
    const ca = Math.cos(rad(el.a));
    const sa = Math.sin(rad(el.a));
    const horn: P2[] = [
      [-el.lx / 2, -el.by / 2],
      [el.lx / 2, -el.by / 2],
      [el.lx / 2, el.by / 2],
      [-el.lx / 2, el.by / 2],
    ].map(([x, y]) => [el.xm + x * ca - y * sa, el.ym + x * sa + y * ca]);
    if (Math.abs(el.d) > 0.01) b.anm.push(`${kalla}: TA skjuvvinkel δ = ${el.d}° ingår inte [T]`);
    if (Math.abs(el.z) > 0.01) b.anm.push(`${kalla}: TA z = ${el.z} läses inte [T]`);
    b.slag ??= 'ficka';
    // Bara hörn inne i delen rundas; ett hörn på eller utanför delens kant är öppet (verktyget går ut över kanten).
    const fot = fotavtryck({ ...r, O: pkt(r, 0, 0, -Math.abs(el.t)) }, b.m);
    const hornM = moturs(horn);
    const radier = hornM.map((q) => (fot.length && inuti(q, fot) && tillKant(q, fot) > 0.01 ? hr : 0));
    ficka(b, r, rundadPolygon(hornM, radier), -Math.abs(el.t), { hornradie: hr, kalla, ebene: el.rbe ? undefined : el.e });
    return;
  }
  // Polygon.
  const mp = el.punkter.filter((p): p is Extract<Punkt, { typ: 'MP' }> => p.typ === 'MP');
  for (const p of mp) {
    b.slag ??= 'borr';
    borr(b, r, p, 0, `${kalla} Ø${Math.round(2 * Math.abs(p.r) * 10) / 10}`);
  }
  const ta = el.punkter.length - mp.length;
  if (!ta) return;
  if (el.nyckel === 'PSG') {
    b.slag ??= 'sag';
    sagpolygon(b, r, el.punkter, kalla);
    return;
  }
  if (el.nyckel === 'PSF') {
    b.anm.push(`${kalla}: spärryta (PSF) påverkar inte simuleringen`);
    return;
  }
  const { pts, sluten, minRadie } = polygon2d(el.punkter);
  const forsta = el.punkter.find((p) => p.typ !== 'MP') as Extract<Punkt, { typ: 'PP' | 'KB' }>;
  const t = Math.abs(forsta.t);
  const alfa = forsta.a;
  if (el.nyckel === 'PML') {
    const sida = EBENE_SIDA[el.e];
    if (!sida || el.rbe) return;
    b.slag ??= 'mark';
    const linjer = pts.slice(1).map((q, i) => ({ a: pkt(r, pts[i][0], pts[i][1]), e: pkt(r, q[0], q[1]) }));
    b.komponenter.push({ typ: 'markering', sida, linjer, kalla });
    return;
  }
  if (!sluten) {
    b.anm.push(`${kalla}: öppen ${el.nyckel}-kontur (fräsbana utan sluten yta) stöds inte i simuleringen än – hoppas över`);
    return;
  }
  const poly = moturs(pts);
  if (el.nyckel === 'PZF') {
    // Tapp: i RBE2 står ansatsen i RBE2-planet och höjden t utåt; i ett plan ligger ansatsen |t| under ytan.
    b.slag = 'tapp';
    tapp(b, r, poly, el.rbe ? 0 : -t, t, -alfa, kalla);
    return;
  }
  // PAF: fickans golv |t| under ytan (i RBE2 under RBE2-planet, djupet positivt, 07 §3.7).
  // Laxstjärtsfickan (lutande väggar) heter 055 så att planeraren gör den efter fickan den sitter i (plan.ts).
  b.slag ??= Math.abs(alfa) > 0.01 ? 'lax' : 'ficka';
  if (!el.rbe && Math.round(el.i) === 0) b.anm.push(`${kalla}: PAF utan zerspanen (i = 0) simuleras som ficka [T]`);
  ficka(b, r, poly, -t, { lutning: alfa, hornradie: minRadie, kalla, ebene: el.rbe ? undefined : el.e });
}

// ── Del → BtlDel ──────────────────────────────────────────────────────────────

export const SLAG_PROCESS: Record<NonNullable<Bygge['slag']>, number> = { tapp: 50, ficka: 30, lax: 55, borr: 40, sag: 13, kerv: 20, mark: 60 };

/** Är SG:n ett snitt genom hela delen (h ≥ tvärmåttet vinkelrätt mot planet)? */
function helaSg(s: Extract<Element, { typ: 'SG' }>, m: Matt): boolean {
  const tvar = s.e === 1 || s.e === 3 ? m.btlHojd : s.e === 2 || s.e === 4 ? m.btlBredd : Number.POSITIVE_INFINITY;
  return s.h >= tvar - 0.5;
}

function tillBtlDel(w: WupDel, index: number, varningar: string[]): BtlDel {
  const m: Matt = { langd: w.lx, btlHojd: w.by, btlBredd: w.hz };
  const nr = w.nr ?? index + 1;
  const processer: BtlProcess[] = [];
  let ident = 0;
  const ny = (): number => ++ident;
  const fickor: Bygge['fickor'] = [];
  for (const e of w.enheter) {
    const btlNyckel = /^@BTL\d+-([^@]+)@/.exec(e.namn)?.[1];
    const kalla = btlNyckel ?? e.namn;
    // SG genom hela delen → BTL 1/2-010.
    const sgs = e.element.filter((x): x is Extract<Element, { typ: 'SG' }> => x.typ === 'SG');
    for (const s of sgs.filter((x) => helaSg(x, m))) {
      const sida = EBENE_SIDA[s.e];
      if (!sida) {
        varningar.push(`Del ${nr}: SG i e${s.e} (rad ${s.rad}) stöds inte – hoppas över.`);
        continue;
      }
      const sr = sidram(sida, w.by, w.hz);
      const P: Vek3 = [s.x, s.y, s.z];
      const grupp = s.i === 2 ? 2 : s.i === 1 ? 1 : s.x < w.lx / 2 ? 2 : 1;
      processer.push({
        nyckel: `${grupp}-010-${sida}`,
        grupp,
        process: 10,
        sida,
        namn: `SG rad ${s.rad}${e.element.length > 1 ? ` (${kalla})` : ''}`,
        p: { P01: s.x, P02: Math.round(dot(sub(P, sr.O), sr.ey) * 1000) / 1000, P06: s.a, P07: s.g },
        ident: ny(),
        prioritet: 0,
        utfor: true,
        falt: {},
        rad: s.rad,
      });
    }
    const b: Bygge = { m, kalla, komponenter: [], avverkning: { volymer: [], cylindrar: [] }, anm: [], fickor };
    const delvis = sgs.filter((x) => !helaSg(x, m));
    if (delvis.length) {
      b.ebene ??= delvis[0].e;
      b.slag ??= 'kerv';
      sgDelvis(b, delvis, kalla);
    }
    for (const el of e.element) element(b, el, kalla);
    for (const a of b.anm) varningar.push(`Del ${nr} ${kalla}: ${a.startsWith(kalla) ? a.slice(kalla.length + 2) : a}.`);
    if (!b.komponenter.length) continue;
    const ebene = b.ebene ?? 2;
    const sida = EBENE_SIDA[ebene] ?? 1;
    const slag = b.slag ?? 'ficka';
    const grupp = ebene === 5 ? 2 : ebene === 6 ? 1 : slag === 'sag' ? 0 : 3;
    const process = SLAG_PROCESS[slag];
    const geometri: Processgeometri = { komponenter: b.komponenter, avverkning: b.avverkning, anm: [] };
    // Nyckeln visas i varningar och programlistan: BTL-nyckeln ur WuPWorks UNIT-namn, annars WUP-raden.
    const slagen = [...new Set(e.element.filter((x) => x.typ !== 'SG' || !helaSg(x, m)).map((x) => (x.typ === 'POLY' ? x.nyckel : x.typ) + (('rbe' in x && x.rbe) ? ' i RBE2' : '')))];
    const plan = `e${ebene}`;
    processer.push({
      nyckel: btlNyckel ?? `WUP-r${e.rad}`,
      grupp,
      process,
      sida,
      namn: `${btlNyckel ? '' : e.namn.startsWith(slagen[0] ?? '§') ? '' : e.namn + ': '}${slagen.join(' + ')} ${plan}`.trim(),
      p: {},
      ident: e.ident !== undefined && Number.isFinite(e.ident) ? e.ident : ny(),
      prioritet: 0,
      utfor: true,
      falt: {},
      rad: e.rad,
      geometri,
      ebene,
    });
  }
  return {
    nr,
    designation: w.designation || w.namn,
    annotation: '',
    grupp: w.grupp,
    paket: w.paket,
    material: w.material,
    timbergrade: '',
    antal: w.antal,
    langd: w.lx,
    hojd: w.by,
    bredd: w.hz,
    uid: [],
    falt: {},
    processer,
    typ: 'part',
    rad: w.rad,
  };
}

/** Ser texten ut som WUP (VERSION/LS/ELM i början)? */
export function arWup(namn: string, text: string): boolean {
  if (/\.wup$/i.test(namn)) return true;
  if (/\.btl$/i.test(namn)) return false;
  return /^\s*(VERSION|ELM|ANR|LS)\s/m.test(text.slice(0, 2000)) && !/^\s*\[(GENERAL|PART)\]/m.test(text.slice(0, 4000));
}

/** WUP-fil (text eller bytes, UTF-16 med BOM som WuPEditor sparar) → BtlFil för valideraFil. */
export function wupTillBtl(data: string | Uint8Array): BtlFil & { ramnen: number[] } {
  const { text, kodning } = avkodaBtl(data);
  const l = lasWup(text);
  const varningar = [...l.varningar];
  const delar = l.delar.filter((d) => d.lx > 0 && d.by > 0 && d.hz > 0).map((d, i) => tillBtlDel(d, i, varningar));
  if (l.delar.length > delar.length) varningar.push(`${l.delar.length - delar.length} del(ar) utan mått hoppades över.`);
  return {
    version: `WUP ${l.version || '?'}`,
    build: '',
    skala: 3,
    kodning,
    general: { PROJECTNAME: l.namn },
    kommentarer: [],
    delar,
    varningar,
    ramnen: l.ramnen,
  };
}
