/**
 * Svep: det ett verktyg skär bort under ett ingrepp, inspelat som en följd av verktygslägen (poser) i
 * balkens ram. Här finns verktygsformerna, punkt-i-kropp, omslutande lådor, provpunkter för kontakt och
 * ramarna (råämnets ram ↔ maskinens ram efter kvartsvarv).
 *
 * RAMAR (alla i mm)
 *  linjens ram   (u, y, z): u = linjekoordinaten (geometri.ts), y från nollkanten (= programmets Y, Y1 − NP_Y),
 *                z över bädden. Verktygens lägen räknas här (kinematik.ts).
 *  balkens ram   (x, y, z): x = b.u − u från balkbitens framände, y och z som ovan. Riktningar: dx = −du.
 *  råämnets ram  (x, y, z): balkens ram för RÅÄMNET (roten) när det lades in (kvartsvarv 0): x från råämnets
 *                framände, y från nollkanten, z från bädden med råämnets mått B0 × H0. Svepen sparas här så att
 *                de följer materialet när balken delas eller vänds. En bit har x0 = sin framände i råämnets x.
 *
 * Kvartsvarv (vändning vid 618, del.ts orientering): +1 vrider balken så att översidan blir framsida
 * (z → y), framsidan underkant, undersidan baksida (mot nollkanten) och baksidan översida – samma ordning
 * som del.ts (fram → upp → bak → under). Efter vridningen ligger balken åter mot bädden och nollkanten:
 * (y, z) → (z, B − y) där B är bredden före vridningen.
 *
 * Form och kropp (verktygets lokala geometri, a = enhetsaxel):
 *  cylinder  spetsen p, axeln a från spetsen mot spindeln, s ∈ [0, längd], radie r (fräs, borr, hållare).
 *  laxstjart som cylinder men radien r(s) = r − s·tan(vinkel): störst vid spetsen (107, 206, 66).
 *  skiva     centrum p, normalen a, |s| ≤ tjocklek/2, radiellt ≤ r (sågklinga, skivfräs 102/62, Flex5 108).
 *  penna     markerarens spets p (ingen volym; ritar där spetsen trycks mot ytan).
 */

import type { Vek3 } from '../job/del.ts';

// ── Vektorer (lokala, så att tvillingen inte beror på processernas byggstenar) ───────────────────────────

export const add = (a: Vek3, b: Vek3): Vek3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vek3, b: Vek3): Vek3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vek3, s: number): Vek3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vek3, b: Vek3): Vek3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vek3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vek3): Vek3 => mul(a, 1 / norm(a));
export const rad = (g: number): number => (g * Math.PI) / 180;

/** Två enhetsvektorer vinkelräta mot a och mot varandra. */
export function bas(a: Vek3): [Vek3, Vek3] {
  const e1 = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [e1, cross(a, e1)];
}

// ── Former och kroppar ──────────────────────────────────────────────────────────────────────────────────

export type Form =
  | { typ: 'cylinder'; radie: number; langd: number }
  | { typ: 'laxstjart'; radie: number; langd: number; vinkel: number }
  | { typ: 'skiva'; radie: number; tjocklek: number }
  | { typ: 'penna'; langd: number };

export interface Kropp {
  form: Form;
  /** Spetsen (cylinder, laxstjärt, penna) eller centrum (skiva). */
  p: Vek3;
  /** Enhetsaxel: från spetsen mot spindeln, för skivan normalen. */
  a: Vek3;
}

function radieVid(f: Form, s: number): number {
  if (f.typ === 'laxstjart') return f.radie - s * Math.tan(rad(f.vinkel));
  return f.typ === 'cylinder' || f.typ === 'skiva' ? f.radie : 0;
}

/** Punkten q i kroppen (tol > 0 = kroppen förstorad, tol < 0 = krympt). Pennan har ingen volym. */
export function iKropp(q: Vek3, k: Kropp, tol = 0): boolean {
  const d = sub(q, k.p);
  const s = dot(d, k.a);
  const f = k.form;
  let r: number;
  if (f.typ === 'skiva') {
    if (Math.abs(s) > f.tjocklek / 2 + tol) return false;
    r = f.radie + tol;
  } else if (f.typ === 'cylinder' || f.typ === 'laxstjart') {
    if (s < -tol || s > f.langd + tol) return false;
    r = radieVid(f, Math.min(Math.max(s, 0), f.langd)) + tol;
  } else {
    return false;
  }
  if (r <= 0) return false;
  return dot(d, d) - s * s <= r * r;
}

/** Omslutande låda [lo, hi] i kroppens ram. */
export function lada(k: Kropp): [Vek3, Vek3] {
  const f = k.form;
  const lo: Vek3 = [0, 0, 0];
  const hi: Vek3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const ai = k.a[i];
    const tvars = Math.sqrt(Math.max(0, 1 - ai * ai));
    let a: number;
    let b: number;
    if (f.typ === 'skiva') {
      const e = f.radie * tvars + (f.tjocklek / 2) * Math.abs(ai);
      a = k.p[i] - e;
      b = k.p[i] + e;
    } else if (f.typ === 'penna') {
      a = b = k.p[i];
    } else {
      const r = f.radie;
      const q = k.p[i] + ai * f.langd;
      a = Math.min(k.p[i], q) - r * tvars;
      b = Math.max(k.p[i], q) + r * tvars;
    }
    lo[i] = a;
    hi[i] = b;
  }
  return [lo, hi];
}

/** Lådorna överlappar (med marginalen m). */
export function ladorMots(alo: Vek3, ahi: Vek3, blo: Vek3, bhi: Vek3, m = 0): boolean {
  return alo[0] <= bhi[0] + m && blo[0] <= ahi[0] + m && alo[1] <= bhi[1] + m && blo[1] <= ahi[1] + m && alo[2] <= bhi[2] + m && blo[2] <= ahi[2] + m;
}

/**
 * Provpunkter på och i kroppen för kontakttest mot en balk (punktsampling): axeln/centrum, randen och en inre
 * ring per station. Tätheten följer kroppens storlek (högst ≈ 150 punkter).
 */
export function provpunkter(k: Kropp): Vek3[] {
  const f = k.form;
  const ut: Vek3[] = [];
  if (f.typ === 'penna') return [k.p];
  const [e1, e2] = bas(k.a);
  const ring = (c: Vek3, r: number, n: number): void => {
    for (let i = 0; i < n; i++) {
      const v = (2 * Math.PI * i) / n;
      ut.push(add(c, add(mul(e1, r * Math.cos(v)), mul(e2, r * Math.sin(v)))));
    }
  };
  if (f.typ === 'skiva') {
    const nRand = Math.min(64, Math.max(12, Math.ceil((2 * Math.PI * f.radie) / 20)));
    for (const s of f.tjocklek > 2 ? [-f.tjocklek / 2, 0, f.tjocklek / 2] : [0]) {
      const c = add(k.p, mul(k.a, s));
      ut.push(c);
      ring(c, f.radie, nRand);
      ring(c, f.radie * 0.75, Math.ceil(nRand * 0.75));
      ring(c, f.radie * 0.45, Math.ceil(nRand * 0.45));
    }
    return ut;
  }
  const stationer = Math.min(12, Math.max(2, Math.ceil(f.langd / Math.max(2, f.radie)) + 1));
  const nRand = Math.min(16, Math.max(6, Math.ceil((2 * Math.PI * f.radie) / 10)));
  for (let i = 0; i < stationer; i++) {
    const s = (f.langd * i) / (stationer - 1);
    const c = add(k.p, mul(k.a, s));
    ut.push(c);
    const r = radieVid(f, s);
    if (r > 0) {
      ring(c, r, nRand);
      if (r > 6) ring(c, r / 2, Math.ceil(nRand / 2));
    }
  }
  return ut;
}

// ── Svep ────────────────────────────────────────────────────────────────────────────────────────────────

export type Enhet = 'sag' | 'spindel' | 'underflur' | 'markare';

export interface Svep {
  enhet: Enhet;
  /** tools.xml-nummer. */
  verktyg: number;
  form: Form;
  /** Poserna i råämnets ram, platt: [px, py, pz, ax, ay, az] per pose. */
  poser: number[];
  /** Verktyget gick med rätt varv under hela ingreppet (pennan: alltid sant). */
  varvOk: boolean;
  /** Rotationsriktning (+1 / −1, 0 = stilla) när ingreppet började. */
  riktning: number;
  t0: number;
  t1: number;
  /** Omslutande låda för hela svepet (råämnets ram). */
  lo: Vek3;
  hi: Vek3;
}

export function antalPoser(s: Svep): number {
  return s.poser.length / 6;
}

export function pose(s: Svep, i: number): Kropp {
  const o = i * 6;
  const q = s.poser;
  return { form: s.form, p: [q[o], q[o + 1], q[o + 2]], a: [q[o + 3], q[o + 4], q[o + 5]] };
}

/**
 * Lägen som redan slagits ihop i svepets sista segment (laggTillPose), glesade till högst MELLAN_MAX: varje nytt
 * läge får förlänga segmentet bara om ALLA dessa ligger inom linjeTol från den nya kordan.
 */
const mellanlagen = new WeakMap<Svep, Vek3[]>();
const MELLAN_MAX = 32;

/**
 * Lägg till en pose. Glest: en pose som ligger på förlängningen av linjen genom de två sista (inom linjeTol mm,
 * samma axel) ersätter den sista, så att en rak rörelse blir två poser oavsett längd; vändpunkter och hörn blir
 * kvar. En rörelse kortare än minSteg utan vridning hoppas över.
 * Kordan prövas mot alla lägen som redan slagits ihop i segmentet (mellanlagen), inte bara mot det sista: med
 * cykelns korta steg (0,13 mm vid 2 m/min) låg det sista läget alltid nära kordan, så en båge på upp till ~45° blev en
 * enda korda som skar ~2 mm in i en rundad tapp [V: 2010_04_19_Abnahme_WBZ #7, 2-050-2 med 106 runt tappen (P04 = 3,
 * hörnradie 15, banans båge r 27,5): överskär 4 704 mm³ i tappens hörn].
 */
export function laggTillPose(s: Svep, k: Kropp, minSteg = 0.01, linjeTol = 0.05): void {
  segmentLador.delete(s);
  const n = antalPoser(s);
  const [lo, hi] = lada(k);
  if (n === 0) {
    s.lo = lo;
    s.hi = hi;
  } else {
    for (let i = 0; i < 3; i++) {
      s.lo[i] = Math.min(s.lo[i], lo[i]);
      s.hi[i] = Math.max(s.hi[i], hi[i]);
    }
  }
  if (n >= 1) {
    const sista = pose(s, n - 1);
    const flytt = norm(sub(k.p, sista.p));
    const vridning = 1 - dot(k.a, sista.a);
    if (flytt < minSteg && vridning < 4e-5) return;
    if (n >= 2 && vridning < 1e-9) {
      const fore = pose(s, n - 2);
      if (1 - dot(fore.a, sista.a) < 1e-9) {
        // Ligger fore → sista → ny på en rät linje? Då förlängs segmentet i stället.
        const d1 = sub(sista.p, fore.p);
        const d2 = sub(k.p, fore.p);
        const l2 = norm(d2);
        if (l2 > 0 && dot(d1, d2) > 0) {
          const avvik = (q: Vek3): number => norm(cross(sub(q, fore.p), d2)) / l2;
          const mellan = mellanlagen.get(s) ?? [];
          if (avvik(sista.p) < linjeTol && norm(d1) <= l2 && mellan.every((q) => avvik(q) < linjeTol)) {
            mellan.push(sista.p);
            // Glesa ut (vartannat läge) men behåll spridningen längs segmentet: en båge avviker mjukt från kordan.
            mellanlagen.set(s, mellan.length > MELLAN_MAX ? mellan.filter((_, i) => i % 2 === 1 || i === mellan.length - 1) : mellan);
            s.poser.splice((n - 1) * 6, 6, k.p[0], k.p[1], k.p[2], k.a[0], k.a[1], k.a[2]);
            return;
          }
        }
      }
    }
  }
  mellanlagen.delete(s);
  s.poser.push(k.p[0], k.p[1], k.p[2], k.a[0], k.a[1], k.a[2]);
}

/** Avbilda svepets poser med en stel avbildning (punkter med f, riktningar med g). */
export function avbildaSvep(s: Svep, f: (p: Vek3) => Vek3, g: (a: Vek3) => Vek3): Svep {
  const ut: Svep = { ...s, poser: [], lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < antalPoser(s); i++) {
    const k = pose(s, i);
    const p = f(k.p);
    const a = g(k.a);
    ut.poser.push(p[0], p[1], p[2], a[0], a[1], a[2]);
    const [lo, hi] = lada({ form: s.form, p, a });
    for (let j = 0; j < 3; j++) {
      ut.lo[j] = Math.min(ut.lo[j], lo[j]);
      ut.hi[j] = Math.max(ut.hi[j], hi[j]);
    }
  }
  return ut;
}

/**
 * Mellanposer mellan pose i och i+1 med högst `steg` mm mellan sig (linjär interpolation av spets och axel).
 * Anropar f för varje mellanpose (inklusive ändarna).
 */
export function genomSegment(s: Svep, i: number, steg: number, f: (k: Kropp) => void): void {
  const a = pose(s, i);
  if (i + 1 >= antalPoser(s)) {
    f(a);
    return;
  }
  const b = pose(s, i + 1);
  // Vridningen räknas som rörelse av kroppens yttersta punkt.
  const ytter = s.form.typ === 'skiva' ? s.form.radie : s.form.typ === 'penna' ? s.form.langd : s.form.langd;
  const d = Math.max(norm(sub(b.p, a.p)), norm(sub(b.a, a.a)) * ytter);
  const n = Math.max(1, Math.ceil(d / Math.max(1e-3, steg)));
  for (let j = 0; j <= n; j++) {
    const t = j / n;
    const ax = add(mul(a.a, 1 - t), mul(b.a, t));
    f({ form: s.form, p: add(mul(a.p, 1 - t), mul(b.p, t)), a: norm(ax) > 1e-9 ? unit(ax) : a.a });
  }
}

/** Minsta mått på formen (styr hur tätt svepet provas). */
export function minstaMatt(f: Form): number {
  if (f.typ === 'skiva') return Math.min(f.tjocklek, f.radie);
  if (f.typ === 'penna') return 1;
  return Math.min(2 * f.radie, Math.max(f.langd, 1));
}

// ── Kvartsvarv ──────────────────────────────────────────────────────────────────────────────────────────

/** Bredd och höjd i maskinen efter k kvartsvarv för råämnesmåtten B0 × H0. */
export function mattEfter(k: number, B0: number, H0: number): { bredd: number; hojd: number } {
  return ((k % 4) + 4) % 2 === 0 ? { bredd: B0, hojd: H0 } : { bredd: H0, hojd: B0 };
}

/** Punkt (y, z) i råämnets ram → maskinens ram efter k kvartsvarv. */
export function kroppTillMaskin(y: number, z: number, k: number, B0: number, H0: number): [number, number] {
  let b = B0;
  let h = H0;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) {
    [y, z] = [z, b - y];
    [b, h] = [h, b];
  }
  return [y, z];
}

/** Punkt (y, z) i maskinens ram efter k kvartsvarv → råämnets ram. */
export function maskinTillKropp(y: number, z: number, k: number, B0: number, H0: number): [number, number] {
  const n = ((k % 4) + 4) % 4;
  // Bredden före varje vridning: B0, H0, B0, H0 …
  for (let i = n - 1; i >= 0; i--) {
    const bFore = i % 2 === 0 ? B0 : H0;
    [y, z] = [bFore - z, y];
  }
  return [y, z];
}

/** Riktning (dy, dz) i råämnets ram → maskinens ram efter k kvartsvarv. */
export function riktningTillMaskin(dy: number, dz: number, k: number): [number, number] {
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) [dy, dz] = [dz, -dy];
  return [dy, dz];
}

/** Riktning (dy, dz) i maskinens ram efter k kvartsvarv → råämnets ram. */
export function riktningTillKropp(dy: number, dz: number, k: number): [number, number] {
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) [dy, dz] = [-dz, dy];
  return [dy, dz];
}

// ── Svep mot punkter ────────────────────────────────────────────────────────────────────────────────────

/** Skärningen av [lo, hi] med lösningarna till A·t² + B·t + C ≤ 0. */
function kvadratIntervall(A: number, B: number, C: number, lo: number, hi: number): [number, number] | null {
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) < 1e-12) return C <= 0 ? [lo, hi] : null;
    const t = -C / B;
    return B > 0 ? (t >= lo ? [lo, Math.min(hi, t)] : null) : t <= hi ? [Math.max(lo, t), hi] : null;
  }
  const disk = B * B - 4 * A * C;
  if (A > 0) {
    if (disk < 0) return null;
    const r = Math.sqrt(disk);
    const a = (-B - r) / (2 * A);
    const b = (-B + r) / (2 * A);
    const l = Math.max(lo, a);
    const h = Math.min(hi, b);
    return l <= h ? [l, h] : null;
  }
  // A < 0 förekommer inte (|D|² ≥ (D·a)²); säkert svar: hela intervallet om C ≤ 0 i någon ände.
  return A * lo * lo + B * lo + C <= 0 || A * hi * hi + B * hi + C <= 0 ? [lo, hi] : null;
}

/**
 * Punkten q i kroppen som rör sig rakt från p0 till p1 med fast axel a (cylinder eller skiva, exakt):
 * finns t ∈ [0, 1] med q − (p0 + t·D) i kroppen?
 */
export function iSegment(q: Vek3, k: Kropp, p1: Vek3, tol = 0): boolean {
  const f = k.form;
  if (f.typ === 'penna') return false;
  const D = sub(p1, k.p);
  const w = sub(q, k.p);
  const s0 = dot(w, k.a);
  const sd = dot(D, k.a);
  // Axiellt villkor s(t) = s0 − t·sd ∈ [smin, smax].
  const [smin, smax] = f.typ === 'skiva' ? [-f.tjocklek / 2 - tol, f.tjocklek / 2 + tol] : [-tol, f.langd + tol];
  let lo = 0;
  let hi = 1;
  if (Math.abs(sd) < 1e-12) {
    if (s0 < smin || s0 > smax) return false;
  } else {
    const a = (s0 - smax) / sd;
    const b = (s0 - smin) / sd;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
    if (lo > hi) return false;
  }
  // Radiellt villkor |d(t)|² − s(t)² ≤ r².
  const r = f.radie + tol; // laxstjärten: största radien, provas nedan
  const A = dot(D, D) - sd * sd;
  const B = -2 * (dot(w, D) - s0 * sd);
  const C = dot(w, w) - s0 * s0 - r * r;
  const iv = kvadratIntervall(A, B, C, lo, hi);
  if (!iv) return false;
  if (f.typ !== 'laxstjart') return true;
  // Laxstjärten smalnar av mot skaftet: prova t i intervallet.
  const n = Math.max(2, Math.ceil(((iv[1] - iv[0]) * norm(D)) / 0.25));
  const tan = Math.tan((f.vinkel * Math.PI) / 180);
  for (let i = 0; i <= n; i++) {
    const t = iv[0] + ((iv[1] - iv[0]) * i) / n;
    const s = s0 - t * sd;
    const rr = f.radie - Math.max(0, s) * tan + tol;
    const d2 = dot(w, w) - 2 * t * dot(w, D) + t * t * dot(D, D) - s * s;
    if (rr > 0 && d2 <= rr * rr) return true;
  }
  return false;
}

/** Segmentens lådor per svep (räknas om när poserna ändrats; laggTillPose tömmer cachen). */
const segmentLador = new WeakMap<Svep, { n: number; lo: number[]; hi: number[] }>();

function ladorFor(s: Svep): { n: number; lo: number[]; hi: number[] } {
  const n = antalPoser(s);
  const c = segmentLador.get(s);
  if (c && c.n === n) return c;
  const lo: number[] = [];
  const hi: number[] = [];
  for (let i = 0; i < Math.max(1, n - 1); i++) {
    const a = pose(s, i);
    const b = pose(s, Math.min(i + 1, n - 1));
    const [l0, h0] = lada(a);
    const [l1, h1] = lada(b);
    for (let d = 0; d < 3; d++) {
      lo.push(Math.min(l0[d], l1[d]));
      hi.push(Math.max(h0[d], h1[d]));
    }
  }
  const ut = { n, lo, hi };
  segmentLador.set(s, ut);
  return ut;
}

/**
 * Punkten q (samma ram som svepet) ligger i volymen som svepet skurit bort, med toleransen tol (mm). Axeln antas
 * fast mellan två poser (vridna segment provas med medelaxeln) [T].
 */
export function svepTacker(s: Svep, q: Vek3, tol = 0): boolean {
  if (s.form.typ === 'penna' || antalPoser(s) === 0) return false;
  if (q[0] < s.lo[0] - tol || q[0] > s.hi[0] + tol || q[1] < s.lo[1] - tol || q[1] > s.hi[1] + tol || q[2] < s.lo[2] - tol || q[2] > s.hi[2] + tol) return false;
  const l = ladorFor(s);
  const n = antalPoser(s);
  for (let i = 0; i < Math.max(1, n - 1); i++) {
    const o = i * 3;
    if (q[0] < l.lo[o] - tol || q[0] > l.hi[o] + tol || q[1] < l.lo[o + 1] - tol || q[1] > l.hi[o + 1] + tol || q[2] < l.lo[o + 2] - tol || q[2] > l.hi[o + 2] + tol) continue;
    const a = pose(s, i);
    const b = pose(s, Math.min(i + 1, n - 1));
    const ax = add(a.a, b.a);
    const k: Kropp = { form: s.form, p: a.p, a: norm(ax) > 1e-9 ? unit(ax) : a.a };
    if (iSegment(q, k, b.p, tol)) return true;
  }
  return false;
}

// ── Kroppen mot en låda med sneda plan (exakt i tvärsnitt) ─────────────────────────────────────────────

/** Planet (genom o, normal n) ∩ lådan [lo, hi] som konvex polygon (hörnen i ordning runt n). */
export function tvarsnittLada(o: Vek3, n: Vek3, lo: Vek3, hi: Vek3): Vek3[] {
  const horn: Vek3[] = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) horn.push([x, y, z]);
  const kanter: [number, number][] = [
    [0, 1], [2, 3], [4, 5], [6, 7], // z
    [0, 2], [1, 3], [4, 6], [5, 7], // y
    [0, 4], [1, 5], [2, 6], [3, 7], // x
  ];
  const s = horn.map((h) => dot(n, sub(h, o)));
  const pts: Vek3[] = [];
  for (const [i, j] of kanter) {
    const a = s[i];
    const b = s[j];
    if ((a < 0 && b < 0) || (a > 0 && b > 0)) continue;
    if (a === b) {
      if (a === 0) pts.push(horn[i], horn[j]);
      continue;
    }
    const t = a / (a - b);
    pts.push([horn[i][0] + (horn[j][0] - horn[i][0]) * t, horn[i][1] + (horn[j][1] - horn[i][1]) * t, horn[i][2] + (horn[j][2] - horn[i][2]) * t]);
  }
  const unika: Vek3[] = [];
  for (const p of pts) if (!unika.some((q) => Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + Math.abs(q[2] - p[2]) < 1e-6)) unika.push(p);
  if (unika.length < 3) return [];
  const tp: Vek3 = [0, 1, 2].map((i) => unika.reduce((acc, p) => acc + p[i], 0) / unika.length) as Vek3;
  const [e1, e2] = bas(n);
  return unika.map((p) => ({ p, v: Math.atan2(dot(sub(p, tp), e2), dot(sub(p, tp), e1)) })).sort((a, b) => a.v - b.v).map((x) => x.p);
}

/** Klipp polygonen (i ett plan) med halvrummet N·(q − R) ≤ −inne (Sutherland–Hodgman). */
function klipp(poly: Vek3[], R: Vek3, N: Vek3, inne: number): Vek3[] {
  const ut: Vek3[] = [];
  const d = poly.map((q) => dot(N, sub(q, R)) + inne);
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    if (d[i] <= 0) ut.push(poly[i]);
    if ((d[i] < 0 && d[j] > 0) || (d[i] > 0 && d[j] < 0)) {
      const t = d[i] / (d[i] - d[j]);
      ut.push(add(poly[i], mul(sub(poly[j], poly[i]), t)));
    }
  }
  return ut;
}

/** Avståndet från c till den konvexa polygonen i planet med normalen n (0 om c ligger i den). */
function avstandPolygon(c: Vek3, poly: Vek3[], n: Vek3): number {
  if (poly.length === 0) return Infinity;
  let inne = true;
  let tecken = 0;
  let minst = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ab = sub(b, a);
    const k = dot(n, cross(ab, sub(c, a)));
    if (Math.abs(k) > 1e-9) {
      if (tecken === 0) tecken = Math.sign(k);
      else if (Math.sign(k) !== tecken) inne = false;
    }
    const l2 = dot(ab, ab);
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(c, a), ab) / l2)) : 0;
    minst = Math.min(minst, norm(sub(c, add(a, mul(ab, t)))));
  }
  return inne && poly.length >= 3 ? 0 : minst;
}

/**
 * Kroppen skär lådan [lo, hi] ∩ {N·(q − R) ≤ −inne för planen} (minst `inne` mm in): kroppen skivas vinkelrätt mot
 * axeln (skivor ≤ 10 mm isär genom tjockleken, cylindrar ≤ 10 mm isär längs axeln) och varje skiva (cirkel) prövas
 * exakt mot tvärsnittet. Exakt för tjocklekar och längder upp till skivavståndet; ett material tunnare än 10 mm
 * längs axeln kan missas [T].
 */
export function kroppMotLada(k: Kropp, lo0: Vek3, hi0: Vek3, plan: { R: Vek3; N: Vek3 }[], inne = 0): boolean {
  const f = k.form;
  const lo: Vek3 = [lo0[0] + inne, lo0[1] + inne, lo0[2] + inne];
  const hi: Vek3 = [hi0[0] - inne, hi0[1] - inne, hi0[2] - inne];
  if (lo[0] > hi[0] || lo[1] > hi[1] || lo[2] > hi[2]) return false;
  const iRegion = (q: Vek3): boolean => {
    if (q[0] < lo[0] || q[0] > hi[0] || q[1] < lo[1] || q[1] > hi[1] || q[2] < lo[2] || q[2] > hi[2]) return false;
    for (const p of plan) if (dot(p.N, sub(q, p.R)) > -inne) return false;
    return true;
  };
  if (f.typ === 'penna') return iRegion(k.p);
  const skivor: [number, number][] = [];
  if (f.typ === 'skiva') {
    const m = Math.max(1, Math.ceil(f.tjocklek / 10));
    for (let i = 0; i <= m; i++) skivor.push([-f.tjocklek / 2 + (f.tjocklek * i) / m, f.radie]);
  } else {
    const m = Math.max(1, Math.ceil(f.langd / 10));
    const tan = f.typ === 'laxstjart' ? Math.tan(rad(f.vinkel)) : 0;
    for (let i = 0; i <= m; i++) {
      const s = (f.langd * i) / m;
      skivor.push([s, f.radie - s * tan]);
    }
  }
  for (const [s, r] of skivor) {
    if (r <= 0) continue;
    const c = add(k.p, mul(k.a, s));
    // Snabbt: avståndet från centrum till lådan är en undre gräns.
    let d2 = 0;
    for (let i = 0; i < 3; i++) {
      const v = c[i] < lo[i] ? lo[i] - c[i] : c[i] > hi[i] ? c[i] - hi[i] : 0;
      d2 += v * v;
    }
    if (d2 > r * r) continue;
    if (iRegion(c)) return true;
    let poly = tvarsnittLada(c, k.a, lo, hi);
    for (const p of plan) if (poly.length > 0) poly = klipp(poly, p.R, p.N, inne);
    if (avstandPolygon(c, poly, k.a) < r) return true;
  }
  return false;
}

/**
 * Täta provpunkter i kroppen (cylindrar: stationer ≤ 10 mm isär, ringar på r, 2r/3 och r/3 med ≤ 10 mm mellan
 * punkterna, centrum; skivor likadant i varje skiva). För kollisionsprov mot material som kan vara bortskuret.
 */
export function tataPunkter(k: Kropp): Vek3[] {
  const f = k.form;
  if (f.typ === 'penna') return [k.p];
  const [e1, e2] = bas(k.a);
  const ut: Vek3[] = [];
  const skiva = (c: Vek3, r: number): void => {
    ut.push(c);
    for (const rr of [r, (2 * r) / 3, r / 3]) {
      if (rr <= 0.5) continue;
      const n = Math.max(6, Math.ceil((2 * Math.PI * rr) / 10));
      for (let i = 0; i < n; i++) {
        const v = (2 * Math.PI * i) / n;
        ut.push(add(c, add(mul(e1, rr * Math.cos(v)), mul(e2, rr * Math.sin(v)))));
      }
    }
  };
  if (f.typ === 'skiva') {
    const m = Math.max(1, Math.ceil(f.tjocklek / 10));
    for (let i = 0; i <= m; i++) skiva(add(k.p, mul(k.a, -f.tjocklek / 2 + (f.tjocklek * i) / m)), f.radie);
    return ut;
  }
  const m = Math.max(1, Math.ceil(f.langd / 10));
  const tan = f.typ === 'laxstjart' ? Math.tan(rad(f.vinkel)) : 0;
  for (let i = 0; i <= m; i++) {
    const s = (f.langd * i) / m;
    skiva(add(k.p, mul(k.a, s)), f.radie - s * tan);
  }
  return ut;
}
