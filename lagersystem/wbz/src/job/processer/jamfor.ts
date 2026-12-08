/**
 * Referens: Krystians formler ur btl-kontroll/jamfor-btl-step.mjs (byggDel, rad 108–189), överförda rad för rad
 * som punkttester – lådor i ortonormala ramar och en cylinder i stället för OCC-solider. Kalibrerade mot hsbCAD:s
 * STEP för 1/2-010 Cut, 3/4-030 Lap Joint (P07, P08, P04 bit 1/2), 3/4-033 variant 4, 3/4-034 och 3/4-040 i ändytan.
 * Används av tests/job-processer-jamfor.test.ts och scripts/processer-korpus.ts --jamfor för att visa att
 * processgeometrin ger exakt samma volymer. Ändra inte formlerna här – de ska vara jamfor-filens.
 */

import { sidram, type Bearbetning, type Del, type Vek3 } from '../del.ts';

const add = (a: Vek3, b: Vek3): Vek3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vek3, b: Vek3): Vek3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vek3, s: number): Vek3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vek3, b: Vek3): Vek3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vek3): Vek3 => mul(a, 1 / Math.hypot(...a));
const rad = (g: number): number => (g * Math.PI) / 180;
const BIG = 20000;

export type Inuti = (p: Vek3) => boolean;

/** lada(origo, a, b, [a0,a1], [b0,b1], [c0,c1], d3) (jamfor rad 77–83) som punkttest. */
function lada(o: Vek3, a: Vek3, b: Vek3, ia: [number, number], ib: [number, number], ic: [number, number], d3?: Vek3): Inuti {
  const c = cross(a, b);
  let [c0, c1] = ic;
  if (d3 && dot(c, d3) < 0) [c0, c1] = [-c1, -c0];
  return (p) => {
    const d = sub(p, o);
    const u = dot(d, a);
    const v = dot(d, b);
    const w = dot(d, c);
    return u >= ia[0] && u <= ia[1] && v >= ib[0] && v <= ib[1] && w >= c0 && w <= c1;
  };
}

/** Verktygen för en bearbetning enligt jamfor byggDel (rad 115–189), null om den inte tolkas där. */
export function jamforVerktyg(op: Bearbetning, del: Del): Inuti[] | null {
  const P = (k: string): number | undefined => (typeof op.p[k] === 'number' ? (op.p[k] as number) : undefined);
  const L = del.langd;
  const r = sidram(op.sida, del.btlHojd, del.btlBredd);
  const typ = op.process;
  const g = op.grupp;
  if (typ === 10 && (g === 1 || g === 2)) {
    const R = add(add(r.O, mul(r.ex, P('P01') ?? 0)), sub(mul(r.ey, P('P02') ?? 0), mul(r.ez, P('P03') ?? 0)));
    const c6 = Math.cos(rad(P('P06') ?? 90));
    const s6 = Math.sin(rad(P('P06') ?? 90));
    const s7 = Math.sin(rad(P('P07') ?? 90));
    const c7 = Math.cos(rad(P('P07') ?? 90));
    const ne = g === 2 ? sub(mul(r.ex, s6), mul(r.ey, c6)) : sub(mul(r.ex, -s6), mul(r.ey, c6));
    const N = unit(mul(add(mul(ne, s7), mul(r.ez, c7)), -1));
    const a = unit(cross(N, Math.abs(N[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [lada(R, a, cross(N, a), [-BIG, BIG], [-BIG, BIG], [0, BIG], N)];
  }
  if (typ === 30 && (g === 3 || g === 4)) {
    const R = add(add(r.O, mul(r.ex, P('P01') ?? 0)), sub(mul(r.ey, P('P02') ?? 0), mul(r.ez, P('P03') ?? 0)));
    const d = g === 4 ? r.ex : mul(r.ex, -1);
    const c7 = Math.cos(rad(P('P07') ?? 90));
    const s7 = Math.sin(rad(P('P07') ?? 90));
    const w = unit(sub(mul(d, -c7), mul(r.ez, s7)));
    const C = add(R, mul(w, (P('P11') ?? r.HRS / 2) / s7));
    const u = unit(sub(d, mul(w, dot(d, w))));
    let n = mul(w, -1);
    const p04 = Math.round(P('P04') ?? 0);
    const oppenMinusX = (p04 & 1) !== 0;
    const oppenPlusX = (p04 & 2) !== 0;
    const uAtMinusX = dot(u, r.ex) < 0;
    let u0 = 0;
    let u1 = P('P12') ?? 100;
    if (uAtMinusX ? oppenPlusX : oppenMinusX) u0 = -BIG;
    if (uAtMinusX ? oppenMinusX : oppenPlusX) u1 = BIG;
    if (Math.abs(P('P08') ?? 0) > 0.01) {
      const phi = rad(P('P08')!) * (g === 4 ? -1 : 1);
      n = add(mul(n, Math.cos(phi)), mul(cross(u, n), Math.sin(phi)));
    }
    return [lada(C, u, n, [u0, u1], [0, BIG], [-BIG, BIG])];
  }
  if (typ === 33 && (g === 3 || g === 4)) {
    const R = add(r.O, mul(r.ex, P('P01') ?? 0));
    const c6 = Math.cos(rad(P('P06') ?? 90));
    const s6 = Math.sin(rad(P('P06') ?? 90));
    const e = add(mul(r.ex, c6), mul(r.ey, s6)); // variant 4: (v & 1) = 0
    let m = unit(cross(r.ez, e));
    if (dot(m, r.ex) < 0) m = mul(m, -1);
    const bredd = P('P13') ?? r.WRS;
    const band: [number, number] = [-bredd / 2, bredd / 2]; // variant 4: (v & 4)
    const v: Inuti[] = [];
    if ((P('P11') ?? 0) > 0.01) v.push(lada(R, e, m, [-BIG, BIG], band, [-P('P11')!, BIG], r.ez));
    if ((P('P12') ?? 0) > 0.01) v.push(lada(R, e, m, [-BIG, BIG], band, [-BIG, -(r.HRS - P('P12')!)], r.ez));
    return v;
  }
  if (typ === 34 && (g === 3 || g === 4)) {
    const a = g === 4 ? (P('P01') ?? 0) : (P('P01') ?? 0) - (P('P12') ?? 0);
    const R = add(r.O, mul(r.ex, a));
    return [lada(add(R, mul(r.ez, -(P('P11') ?? 0))), r.ex, r.ey, [0, P('P12') ?? 0], [-BIG, BIG], [0, BIG], r.ez)];
  }
  if (typ === 40 && Math.abs(P('P03') ?? 0) > 0.01) {
    const diam = P('P12')!;
    const djup = P('P11')!;
    const mitt = add(add(r.O, mul(r.ey, P('P02') ?? 0)), mul(r.ez, -(P('P03') ?? 0)));
    const x0 = g === 4 ? 0 : (P('P01') ?? L);
    const zA: Vek3 = g === 4 ? [1, 0, 0] : [-1, 0, 0];
    const o: Vek3 = [x0, mitt[1], mitt[2]];
    return [
      (p) => {
        const d = sub(p, o);
        const t = dot(d, zA);
        if (t < 0 || t > djup) return false;
        const q = sub(d, mul(zA, t));
        return dot(q, q) <= (diam / 2) ** 2;
      },
    ];
  }
  return null;
}

