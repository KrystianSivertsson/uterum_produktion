/**
 * Plangeometri för banbyggarna: baser i ett plan, planets snitt med balkens låda (konvex polygon), konvexa volymer
 * som halvplan i planet, och avstånd/extremvärden för skivor och polygoner. Allt i programramen (kinematik.ts).
 */

import type { Vek3 } from '../del.ts';
import type { Konvex } from '../komponent.ts';
import { add, cross, dot, langd, mul, sub, unit } from '../processer/vektor.ts';

export type P2 = [number, number];
/** Halvplan g·p ≤ h i planets 2D-koordinater. */
export interface Halvplan {
  g: P2;
  h: number;
}
/** Axelparallell låda (balken i programramen). */
export interface Lada {
  min: Vek3;
  max: Vek3;
}
/** Ortonormal bas i ett plan: punkt = o + a·e1 + b·e2, normalen n = e1 × e2. */
export interface Planbas {
  o: Vek3;
  e1: Vek3;
  e2: Vek3;
  n: Vek3;
}

export const d2 = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
export const s2 = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
export const l2 = (a: P2): number => Math.hypot(a[0], a[1]);

/** Bas i planet med normalen n; e1 = projektionen av `foredragen` (eller en godtycklig vinkelrät riktning). */
export function planbas(o: Vek3, n0: Vek3, foredragen?: Vek3): Planbas {
  const n = unit(n0);
  let e1: Vek3 | undefined;
  if (foredragen) {
    const p = sub(foredragen, mul(n, dot(foredragen, n)));
    if (langd(p) > 1e-9) e1 = unit(p);
  }
  if (!e1) e1 = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return { o, e1, e2: cross(n, e1), n };
}

export function till2(p: Vek3, b: Planbas): P2 {
  const d = sub(p, b.o);
  return [dot(d, b.e1), dot(d, b.e2)];
}

export function till3(q: P2, b: Planbas): Vek3 {
  return add(b.o, add(mul(b.e1, q[0]), mul(b.e2, q[1])));
}

/** Klipp en konvex polygon mot halvplanet g·p ≤ h (Sutherland–Hodgman). */
export function klipp(poly: P2[], hp: Halvplan): P2[] {
  const ut: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = d2(hp.g, a) - hp.h;
    const fb = d2(hp.g, b) - hp.h;
    if (fa <= 0) ut.push(a);
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      const t = fa / (fa - fb);
      ut.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return ut;
}

/** Lådans sex sidor som halvplan i planet (tomma lista = planet parallellt med en sida och utanför). */
export function ladaHalvplan(l: Lada, b: Planbas): Halvplan[] | null {
  const hp: Halvplan[] = [];
  for (let i = 0; i < 3; i++) {
    const g: P2 = [b.e1[i], b.e2[i]];
    if (Math.hypot(g[0], g[1]) < 1e-12) {
      if (b.o[i] < l.min[i] - 1e-9 || b.o[i] > l.max[i] + 1e-9) return null;
      continue;
    }
    hp.push({ g, h: l.max[i] - b.o[i] });
    hp.push({ g: [-g[0], -g[1]], h: b.o[i] - l.min[i] });
  }
  return hp;
}

/** Planets snitt med lådan som konvex polygon (moturs i (e1, e2)); tom om planet missar lådan. */
export function ladaSnitt(l: Lada, b: Planbas): P2[] {
  const hp = ladaHalvplan(l, b);
  if (!hp) return [];
  const S = 1e6;
  let poly: P2[] = [
    [-S, -S],
    [S, -S],
    [S, S],
    [-S, S],
  ];
  for (const h of hp) poly = klipp(poly, h);
  return poly;
}

/** En konvex volym (N·(p − R) ≤ 0) som halvplan i planet. null = volymen missar planet helt. */
export function konvexHalvplan(k: Konvex, b: Planbas): Halvplan[] | null {
  const hp: Halvplan[] = [];
  for (const pl of k.plan) {
    const g: P2 = [dot(pl.N, b.e1), dot(pl.N, b.e2)];
    const h = dot(pl.N, sub(pl.R, b.o));
    if (Math.hypot(g[0], g[1]) < 1e-9) {
      if (h < -1e-6) return null;
      continue;
    }
    hp.push({ g, h });
  }
  return hp;
}

export function klippAlla(poly: P2[], hp: Halvplan[]): P2[] {
  let p = poly;
  for (const h of hp) {
    if (p.length === 0) break;
    p = klipp(p, h);
  }
  return p;
}

export function area(poly: P2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Punkten i polygonen (godtycklig enkel polygon, jämn–udda-regeln). */
export function iPolygon(p: P2, poly: P2[]): boolean {
  let inne = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a[1] > p[1] !== c[1] > p[1] && p[0] < ((c[0] - a[0]) * (p[1] - a[1])) / (c[1] - a[1]) + a[0]) inne = !inne;
  }
  return inne;
}

export function avstandSegment(p: P2, a: P2, b: P2): number {
  const ab = s2(b, a);
  const L2 = d2(ab, ab);
  const t = L2 > 0 ? Math.max(0, Math.min(1, d2(s2(p, a), ab) / L2)) : 0;
  return Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t);
}

/** Avståndet från p till polygonens rand (0 om p ligger i polygonen när `fylld`). */
export function avstandPolygon(p: P2, poly: P2[], fylld = true): number {
  if (fylld && iPolygon(p, poly)) return 0;
  let m = Number.POSITIVE_INFINITY;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, avstandSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return m;
}

/**
 * Största värdet av g·p över skivan (centrum c, radie r) snittad med den konvexa polygonen. −∞ om snittet är tomt.
 * Kandidater: skivans extrempunkt i g-riktningen, polygonens hörn i skivan och cirkelns skärningar med kanterna.
 */
export function maxSkivaPolygon(c: P2, r: number, poly: P2[], g: P2): number {
  let m = Number.NEGATIVE_INFINITY;
  const gl = l2(g);
  if (gl < 1e-12) return m;
  const ext: P2 = [c[0] + (g[0] / gl) * r, c[1] + (g[1] / gl) * r];
  if (iKonvex(ext, poly)) m = d2(g, ext);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (Math.hypot(a[0] - c[0], a[1] - c[1]) <= r) m = Math.max(m, d2(g, a));
    // Cirkeln ∩ kanten a + t(b − a)
    const ab = s2(b, a);
    const ac = s2(a, c);
    const A = d2(ab, ab);
    const B = 2 * d2(ab, ac);
    const C = d2(ac, ac) - r * r;
    const D = B * B - 4 * A * C;
    if (A < 1e-12 || D < 0) continue;
    for (const t of [(-B - Math.sqrt(D)) / (2 * A), (-B + Math.sqrt(D)) / (2 * A)]) {
      if (t >= 0 && t <= 1) m = Math.max(m, d2(g, [a[0] + ab[0] * t, a[1] + ab[1] * t]));
    }
  }
  return m;
}

/** Punkten i den konvexa polygonen (oberoende av omloppsriktning). */
export function iKonvex(p: P2, poly: P2[], tol = 1e-9): boolean {
  let tecken = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const k = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(k) <= tol * Math.max(1, l2(s2(b, a)))) continue;
    const s = Math.sign(k);
    if (tecken === 0) tecken = s;
    else if (s !== tecken) return false;
  }
  return true;
}

/** Utsträckningen av polygonens projektion på riktningen g. */
export function utstrackning(poly: P2[], g: P2): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const p of poly) {
    const v = d2(g, p);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return [lo, hi];
}

/** Lådans utsträckning (min/max) längs en 3D-riktning. */
export function ladaUtstrackning(l: Lada, r: Vek3): [number, number] {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < 3; i++) {
    const a = l.min[i] * r[i];
    const b = l.max[i] * r[i];
    lo += Math.min(a, b);
    hi += Math.max(a, b);
  }
  return [lo, hi];
}

/** Avståndet från en punkt till lådan (0 inuti). */
export function avstandLada(p: Vek3, l: Lada): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const d = Math.max(l.min[i] - p[i], 0, p[i] - l.max[i]);
    s += d * d;
  }
  return Math.sqrt(s);
}

/** Segmentet a → b går in i lådan utvidgad med `marg` (provtaget var 2 mm). */
export function segmentILada(a: Vek3, b: Vek3, l: Lada, marg: number): boolean {
  const n = Math.max(1, Math.ceil(langd(sub(b, a)) / 2));
  for (let i = 0; i <= n; i++) if (avstandLada(add(a, mul(sub(b, a), i / n)), l) < marg) return true;
  return false;
}

/** Cylindern (bas p0, axel a, radie r, längd L) går in i lådan: provtagna ringar (r, r/2, axeln) var `steg` mm. */
export function cylinderILada(p0: Vek3, a0: Vek3, r: number, L: number, l: Lada, steg = 4): boolean {
  const a = unit(a0);
  const e1 = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const e2 = cross(a, e1);
  const n = Math.max(1, Math.ceil(L / steg));
  for (let i = 0; i <= n; i++) {
    const c = add(p0, mul(a, (L * i) / n));
    if (avstandLada(c, l) <= 0) return true;
    for (const rr of [r / 2, r])
      for (let k = 0; k < 24; k++) {
        const f = (2 * Math.PI * k) / 24;
        if (avstandLada(add(c, add(mul(e1, Math.cos(f) * rr), mul(e2, Math.sin(f) * rr))), l) <= 0) return true;
      }
  }
  return false;
}
