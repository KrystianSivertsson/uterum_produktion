/**
 * Svepet: kör en banas instruktioner som en enkel NC (varje rörelse linjärt från förra läget till målet, alla axlar
 * samtidigt) och ger verktygets läge i programramen. Underlag för CAM:s tester och täckningskontroller; tvillingens
 * facit (src/twin/) kan använda samma funktioner.
 *
 *  - X-målen kommer från bygg(xMal) med xMal = (xr) → u = linjeS(verktyg) + xr (samma som planerarens geoD()).
 *  - 'vektor' sätter A1 (C1 ställs om av nästa rörelse). M301/M300 = markeraren ned/upp.
 *  - täcker(): finns ett läge längs en rörelse där punkten ligger i verktygets skärande del (cylinder: fräs/borr,
 *    skiva: sågklinga) – exakt för rörelser med konstant verktygsriktning.
 */

import type { Del, Vek3 } from '../del.ts';
import type { AxelMal, Instruktion } from '../plan.ts';
import { param } from '../../model/parametrar.ts';
import type { Verktyg } from '../maskindata.ts';
import { linjeS, maskinTillProgram, programTillDel, skiva, vandX, verktygslage, type Axelnamn, type Klinga, type Verktygslage } from './kinematik.ts';
import type { Bana } from './banor.ts';

export interface Tillstand {
  /** Balkens framkant förbi B526 (plan.ts u). */
  u: number;
  ax: Record<Axelnamn, number>;
  /** Markeraren nere (M301 … M300). */
  nere: boolean;
}

export interface Rorelse {
  fran: Tillstand;
  till: Tillstand;
  g01: boolean;
  text: string;
}

export function grundlage(): Tillstand {
  return {
    u: Number.NaN,
    ax: { Y1: 300, Z1: param('GEO_SAKER_Z1'), C1: param('GEO_C1_GND'), A1: 90, Z2: param('GEO_SAKER_Z2'), C2: param('GEO_C2_GND'), Y3: param('GEO_Y3_GND'), Z3: param('GEO_Z3_GND') },
    nere: false,
  };
}

/** Banans instruktioner med X-målet som u (X1 håller). */
export function instruktioner(bana: Bana): Instruktion[] {
  const D = linjeS(bana.verktyg);
  return bana.bygg((xr): AxelMal[] => [{ axel: 'X1', mal: { typ: 'u', u: D + xr } }]);
}

/** Kör instruktionerna; rörelser före första X-målet får u från det första X-målet. */
export function korBana(bana: Bana, start: Tillstand = grundlage()): Rorelse[] {
  const ins = instruktioner(bana);
  const forstaU = ins.flatMap((i) => (i.typ === 'rorelse' ? i.axlar : [])).find((a) => a.mal.typ === 'u');
  let nu: Tillstand = { ...start, ax: { ...start.ax }, u: Number.isNaN(start.u) && forstaU?.mal.typ === 'u' ? forstaU.mal.u : start.u };
  const ut: Rorelse[] = [];
  for (const i of ins) {
    if (i.typ === 'rorelse') {
      const till: Tillstand = { ...nu, ax: { ...nu.ax } };
      for (const a of i.axlar) {
        if (a.axel === 'X1' || a.axel === 'X2') {
          if (a.mal.typ === 'u') till.u = a.mal.u;
        } else if (a.mal.typ === 'abs') till.ax[a.axel as Axelnamn] = a.mal.v;
      }
      ut.push({ fran: nu, till, g01: i.f !== undefined, text: i.text });
      if (i.m?.includes(301)) till.nere = true;
      if (i.m?.includes(300)) till.nere = false;
      nu = till;
    } else if (i.typ === 'vektor') {
      nu = { ...nu, ax: { ...nu.ax, A1: i.a } };
    } else if (i.typ === 'M') {
      if (i.m.includes(301)) nu = { ...nu, nere: true };
      if (i.m.includes(300)) nu = { ...nu, nere: false };
    }
  }
  return ut;
}

/** Interpolerat tillstånd (andel 0…1 av rörelsen). */
export function mellan(r: Rorelse, t: number): Tillstand {
  const ax = { ...r.fran.ax };
  for (const a of Object.keys(ax) as Axelnamn[]) ax[a] = r.fran.ax[a] + (r.till.ax[a] - r.fran.ax[a]) * t;
  return { u: r.fran.u + (r.till.u - r.fran.u) * t, ax, nere: r.fran.nere };
}

/** Verktygets läge i programramen. */
export function lageIProgram(v: Verktyg, t: Tillstand): Verktygslage {
  const l = verktygslage(v, t.ax);
  const p = (q: Vek3): Vek3 => maskinTillProgram(q, t.u);
  const klinga: Klinga | undefined = l.klinga ? { ...l.klinga, centrum: p(l.klinga.centrum), normal: vandX(l.klinga.normal), ned: vandX(l.klinga.ned) } : undefined;
  return { verktyg: v, ref: p(l.ref), spets: p(l.spets), axel: vandX(l.axel), klinga };
}

/** Den skärande delen som en cylinder: axeln a, från bas längs a mellan lo och hi, radien r. */
export interface Skardel {
  bas: Vek3;
  a: Vek3;
  lo: number;
  hi: number;
  r: number;
  /** Laxstjärt: radien minskar med (h − lo)·tan(vinkel) uppåt från spetsen. */
  vinkel?: number;
}

/** Skärande del för ett verktygsläge (programram): fräs/borr från spetsen bakåt skärlängden, klingan som skiva. */
export function skardel(l: Verktygslage): Skardel {
  if (l.klinga) return { bas: l.klinga.centrum, a: l.klinga.normal, lo: -l.klinga.tjocklek / 2, hi: l.klinga.tjocklek / 2, r: l.klinga.radie };
  const v = l.verktyg;
  if (v.axel === 'skiva') {
    const s = skiva(l);
    return { bas: s.centrum, a: s.normal, lo: -s.tjocklek / 2, hi: s.tjocklek / 2, r: s.radie };
  }
  return { bas: l.spets, a: [-l.axel[0], -l.axel[1], -l.axel[2]], lo: 0, hi: v.skarlangd, r: v.diameter / 2, vinkel: v.vinkel };
}

/** Skärande rörelser för förhandsvisning, som linjesegment i delens BTL-ram. */
export function bansegment(bana: Bana, del: Del): number[] {
  const segment: number[] = [];
  const punkt = (t: Tillstand) => {
    const lage = lageIProgram(bana.verktyg, t);
    return programTillDel(bana.linje === 'markare' ? lage.spets : skardel(lage).bas, del);
  };
  for (const r of korBana(bana)) {
    if (!r.g01) continue;
    const a = punkt(r.fran);
    const b = punkt(r.till);
    if ([...a, ...b].every(Number.isFinite)) segment.push(...[...a, ...b].map((v) => Math.round(v * 100) / 100));
  }
  return segment;
}

const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vek3, b: Vek3): Vek3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * Täcker den skärande delen punkten p någon gång under rörelsen (konstant riktning: start och slut har samma axel)?
 * tol = extra radie/längd.
 */
export function tacker(v: Verktyg, r: Rorelse, p: Vek3, tol = 0.3): boolean {
  const s0 = skardel(lageIProgram(v, r.fran));
  const s1 = skardel(lageIProgram(v, r.till));
  const a = s0.a;
  const delta = sub(s1.bas, s0.bas);
  const q0 = sub(p, s0.bas);
  // Längs axeln: lo − tol ≤ a·q0 − t·a·Δ ≤ hi + tol
  let tLo = 0;
  let tHi = 1;
  const k = dot(a, delta);
  const b = dot(a, q0);
  if (Math.abs(k) < 1e-12) {
    if (b < s0.lo - tol || b > s0.hi + tol) return false;
  } else {
    const t1 = (b - (s0.hi + tol)) / k;
    const t2 = (b - (s0.lo - tol)) / k;
    tLo = Math.max(tLo, Math.min(t1, t2));
    tHi = Math.min(tHi, Math.max(t1, t2));
  }
  if (tLo > tHi) return false;
  // Radiellt: |q0⊥ − t·Δ⊥|² ≤ (r + tol)²
  const qp: Vek3 = sub(q0, [a[0] * b, a[1] * b, a[2] * b]);
  const dp: Vek3 = sub(delta, [a[0] * k, a[1] * k, a[2] * k]);
  const A = dot(dp, dp);
  const B = -2 * dot(qp, dp);
  const C = dot(qp, qp) - (s0.r + tol) ** 2;
  if (A < 1e-12) return C <= 0;
  const D = B * B - 4 * A * C;
  if (D < 0) return false;
  const r1 = (-B - Math.sqrt(D)) / (2 * A);
  const r2 = (-B + Math.sqrt(D)) / (2 * A);
  return Math.max(tLo, r1) <= Math.min(tHi, r2);
}

/**
 * Provpunkter i den skärande delen (ytan och axeln) för ett verktygsläge: ringar med högst `steg` mm mellan punkterna.
 */
export function provpunkter(l: Verktygslage, steg = 4): Vek3[] {
  const s = skardel(l);
  const a = s.a;
  const e1 = Math.abs(a[0]) < 0.9 ? kryss(a, [1, 0, 0]) : kryss(a, [0, 1, 0]);
  const e2 = kryss(a, e1);
  const ut: Vek3[] = [];
  const nh = Math.max(1, Math.ceil((s.hi - s.lo) / (l.verktyg.axel === 'skiva' && !l.klinga ? 5 * steg : steg)));
  // Klingan: tät rand (steg), glesare inre ringar (5·steg) – det är randen som kan gå för långt.
  const radier = l.klinga ? [...Array.from({ length: Math.ceil(s.r / (5 * steg)) }, (_, i) => i * 5 * steg), s.r] : [0, s.r / 2, s.r];
  for (let i = 0; i <= nh; i++) {
    const h = s.lo + ((s.hi - s.lo) * i) / nh;
    const kon = s.vinkel ? 1 - ((h - s.lo) * Math.tan((s.vinkel * Math.PI) / 180)) / s.r : 1;
    for (const r0 of radier) {
      const rr = r0 * kon;
      const st = l.klinga && rr < s.r ? 5 * steg : steg;
      const n = rr === 0 ? 1 : Math.max(8, Math.ceil((2 * Math.PI * rr) / st));
      for (let j = 0; j < n; j++) {
        const f = (2 * Math.PI * j) / n;
        ut.push([
          s.bas[0] + a[0] * h + (e1[0] * Math.cos(f) + e2[0] * Math.sin(f)) * rr,
          s.bas[1] + a[1] * h + (e1[1] * Math.cos(f) + e2[1] * Math.sin(f)) * rr,
          s.bas[2] + a[2] * h + (e1[2] * Math.cos(f) + e2[2] * Math.sin(f)) * rr,
        ]);
      }
    }
  }
  return ut;
}

function kryss(a: Vek3, b: Vek3): Vek3 {
  const c: Vek3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const l = Math.hypot(c[0], c[1], c[2]);
  return [c[0] / l, c[1] / l, c[2] / l];
}
