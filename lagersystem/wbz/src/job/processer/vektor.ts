/**
 * Vektor- och planfunktioner för processgeometrin (komponent.ts): punkt i konvex volym, i cylinder och i
 * avverkning, plus byggstenar för konvexa volymer (halvrum, lådor, prismor). Används av processerna (A),
 * CAM:s tester (B) och tvillingens facit (D).
 *
 * Konventionen (komponent.ts): en Konvex är alla p med N·(p − R) ≤ 0 för varje plan, N pekar UT ur volymen.
 * Volymerna snittas implicit med delens låda [0, L] × [0, H] × [0, W] – `iDelen` / `inutiAvverkning(p, a, del)`.
 */

import type { Vek3 } from '../del.ts';
import type { Avverkning, Cylinder, Konvex, Plan } from '../komponent.ts';

// ── Vektorer ─────────────────────────────────────────────────────────────────

export const add = (a: Vek3, b: Vek3): Vek3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vek3, b: Vek3): Vek3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vek3, s: number): Vek3 => [a[0] * s, a[1] * s, a[2] * s];
export const neg = (a: Vek3): Vek3 => [-a[0], -a[1], -a[2]];
export const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vek3, b: Vek3): Vek3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const langd = (a: Vek3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vek3): Vek3 => mul(a, 1 / langd(a));
/** Linjärkombination Σ sᵢ·vᵢ. */
export const komb = (...t: [number, Vek3][]): Vek3 => t.reduce<Vek3>((s, [k, v]) => add(s, mul(v, k)), [0, 0, 0]);
export const rad = (g: number): number => (g * Math.PI) / 180;
export const grad = (r: number): number => (r * 180) / Math.PI;
/** Vrid v kring enhetsaxeln a med vinkeln φ (radianer, högerhandsregeln). */
export function vrid(v: Vek3, a: Vek3, phi: number): Vek3 {
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return komb([c, v], [s, cross(a, v)], [dot(a, v) * (1 - c), a]);
}
/** Lika inom tol (per komponent). */
export const likaVek = (a: Vek3, b: Vek3, tol = 1e-9): boolean => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

// ── Plan och konvexa volymer ─────────────────────────────────────────────────

/** Plan genom R med normalen N (normeras). */
export function plan(R: Vek3, N: Vek3): Plan {
  return { R, N: unit(N) };
}

/** Plan med motsatt normal (samma yta, andra sidan). */
export function vand(p: Plan): Plan {
  return { R: p.R, N: neg(p.N) };
}

/** Förskjut planet d mm längs sin normal. */
export function flytta(p: Plan, d: number): Plan {
  return { R: add(p.R, mul(p.N, d)), N: p.N };
}

/** Signerat avstånd från planet (> 0 på normalens sida). */
export function avstand(p: Vek3, pl: Plan): number {
  return dot(pl.N, sub(p, pl.R));
}

/** Punkten p inuti (eller på randen av) den konvexa volymen, med toleransen tol mm. */
export function inuti(p: Vek3, k: Konvex, tol = 1e-6): boolean {
  for (const pl of k.plan) if (avstand(p, pl) > tol) return false;
  return true;
}

/** Punkten p inuti borrcylindern (från start längs axeln djup mm, radie diameter/2). */
export function inutiCylinder(p: Vek3, c: Cylinder, tol = 1e-6): boolean {
  const d = sub(p, c.start);
  const t = dot(d, c.axel);
  if (t < -tol || t > c.djup + tol) return false;
  const r2 = dot(d, d) - t * t;
  const r = c.diameter / 2 + tol;
  return r2 <= r * r;
}

/** Punkten p i delens låda [0, L] × [0, H] × [0, W]. */
export function iDelen(p: Vek3, del: { langd: number; btlHojd: number; btlBredd: number }, tol = 1e-6): boolean {
  return p[0] >= -tol && p[0] <= del.langd + tol && p[1] >= -tol && p[1] <= del.btlHojd + tol && p[2] >= -tol && p[2] <= del.btlBredd + tol;
}

/**
 * Punkten p ska bort enligt avverkningen (unionen av volymerna och cylindrarna). Med `del` krävs också att p
 * ligger i delens låda (volymerna snittas implicit med lådan).
 */
export function inutiAvverkning(p: Vek3, a: Avverkning, del?: { langd: number; btlHojd: number; btlBredd: number }, tol = 1e-6): boolean {
  if (del && !iDelen(p, del, tol)) return false;
  for (const k of a.volymer) if (inuti(p, k, tol)) return true;
  for (const c of a.cylindrar) if (inutiCylinder(p, c, tol)) return true;
  return false;
}

/** Halvrummet på normalens sida av planet (det som ska bort vid ett kap: N pekar mot spillet). */
export function halvrum(R: Vek3, N: Vek3): Konvex {
  return { plan: [plan(R, neg(N))] };
}

/**
 * Låda i ramen (a, b, c) från origo med intervallen per axel (±Infinity = obegränsat åt det hållet).
 * Axlarna behöver inte vara ortogonala men ska vara enhetsvektorer: planen är {p : a·(p − o) ∈ [a0, a1]} osv.
 * För sneda ramar blir det en parallellepiped (det är så BTL-figurerna mäter: längs kanterna).
 */
export function lada(o: Vek3, axlar: [Vek3, Vek3, Vek3], intervall: [[number, number], [number, number], [number, number]]): Konvex {
  const pl: Plan[] = [];
  axlar.forEach((a0, i) => {
    const a = unit(a0);
    const [lo, hi] = intervall[i];
    if (Number.isFinite(hi)) pl.push({ R: add(o, mul(a, hi)), N: a });
    if (Number.isFinite(lo)) pl.push({ R: add(o, mul(a, lo)), N: neg(a) });
  });
  return { plan: pl };
}

/** Konvex volym ur plan vars normaler pekar UT ur volymen. */
export function konvex(...plan: Plan[]): Konvex {
  return { plan: plan.map((p) => ({ R: p.R, N: unit(p.N) })) };
}

/** Snittet av två konvexa volymer. */
export function snittKonvex(a: Konvex, b: Konvex): Konvex {
  return { plan: [...a.plan, ...b.plan] };
}

/**
 * Prisma: polygonen `bas` (i ett plan med enhetsnormalen n, hörnen i ordning, konvex) svept från bas längs n
 * mellan h0 och h1. Sidoplanens normaler pekar ut ur polygonen oavsett omloppsriktning.
 */
export function prisma(bas: Vek3[], n: Vek3, h0: number, h1: number): Konvex {
  const nn = unit(n);
  const pl: Plan[] = [];
  const tp = bas.reduce<Vek3>((s, q) => add(s, mul(q, 1 / bas.length)), [0, 0, 0]);
  for (let i = 0; i < bas.length; i++) {
    const a = bas[i];
    const b = bas[(i + 1) % bas.length];
    let N = unit(cross(sub(b, a), nn));
    if (dot(N, sub(tp, a)) > 0) N = neg(N);
    pl.push({ R: a, N });
  }
  if (Number.isFinite(h1)) pl.push({ R: add(bas[0], mul(nn, h1)), N: nn });
  if (Number.isFinite(h0)) pl.push({ R: add(bas[0], mul(nn, h0)), N: neg(nn) });
  return { plan: pl };
}

/** En vektor vinkelrät mot n (enhet). */
export function vinkelrat(n: Vek3): Vek3 {
  return unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
}

// ── Volym (provtagning) ──────────────────────────────────────────────────────

/**
 * Volymen av avverkningen inom delens låda, uppskattad med ett regelbundet punktgitter (cellmitter, steg mm).
 * Till tester och korpuskontroller: felet är av storleksordningen ytan × steg/2 i värsta fall men tar ut sig
 * för plana ytor som inte är parallella med gittret.
 */
export function provVolym(
  a: Avverkning,
  del: { langd: number; btlHojd: number; btlBredd: number },
  steg = 2,
  omrade?: { x0: number; x1: number },
): number {
  const x0 = omrade?.x0 ?? 0;
  const x1 = omrade?.x1 ?? del.langd;
  let n = 0;
  for (let x = x0 + steg / 2; x < x1; x += steg)
    for (let y = steg / 2; y < del.btlHojd; y += steg)
      for (let z = steg / 2; z < del.btlBredd; z += steg) if (inutiAvverkning([x, y, z], a)) n++;
  return n * steg ** 3;
}

// ── Polygoner i ett plan ─────────────────────────────────────────────────────

/** Ortonormal bas (u, v) i planet med normalen n, så att u × v = n. */
export function planbas(n: Vek3): { u: Vek3; v: Vek3 } {
  const u = unit(cross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n));
  return { u, v: cross(n, u) };
}

/**
 * Snitta planet (R, n) med halvrummen N·(p − R) ≤ 0: konvex polygon i planet (moturs sett från +n) och för varje
 * kant index på planet som gav den. Tom lista om snittet är tomt.
 */
export function snittpolygon(pl: Plan, halvrum: Plan[], storlek = 1e5): { hörn: Vek3[]; kalla: number[] } {
  const { u, v } = planbas(pl.N);
  let poly: { a: number; b: number; k: { kalla: number } }[] = [
    { a: -storlek, b: -storlek, k: { kalla: -1 } },
    { a: storlek, b: -storlek, k: { kalla: -1 } },
    { a: storlek, b: storlek, k: { kalla: -1 } },
    { a: -storlek, b: storlek, k: { kalla: -1 } },
  ];
  halvrum.forEach((h, idx) => {
    // h i planets koordinater: c0 + a·ca + b·cb ≤ 0
    const c0 = dot(h.N, sub(pl.R, h.R));
    const ca = dot(h.N, u);
    const cb = dot(h.N, v);
    const f = (q: { a: number; b: number }): number => c0 + q.a * ca + q.b * cb;
    if (Math.abs(ca) < 1e-12 && Math.abs(cb) < 1e-12) {
      if (c0 > 1e-9) poly = [];
      return;
    }
    const ut: typeof poly = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const fp = f(p);
      const fq = f(q);
      if (fp <= 1e-9) ut.push(p);
      if ((fp < -1e-9 && fq > 1e-9) || (fp > 1e-9 && fq < -1e-9)) {
        const t = fp / (fp - fq);
        // Den nya punkten startar kanten längs h om vi går ut ur halvrummet, annars fortsätter p:s kant.
        ut.push({ a: p.a + t * (q.a - p.a), b: p.b + t * (q.b - p.b), k: fp <= 0 ? { kalla: idx } : p.k });
      }
    }
    // Kanten från en punkt som ligger på randen och vars nästa punkt också gör det kommer från h.
    for (let i = 0; i < ut.length; i++) {
      const p = ut[i];
      const q = ut[(i + 1) % ut.length];
      if (Math.abs(f(p)) < 1e-7 && Math.abs(f(q)) < 1e-7) ut[i] = { ...p, k: { kalla: idx } };
    }
    poly = ut;
  });
  // Ta bort dubbletter
  const rena: typeof poly = [];
  for (const p of poly) {
    const s = rena[rena.length - 1];
    if (!s || Math.hypot(s.a - p.a, s.b - p.b) > 1e-7) rena.push(p);
  }
  while (rena.length > 1 && Math.hypot(rena[0].a - rena[rena.length - 1].a, rena[0].b - rena[rena.length - 1].b) < 1e-7) rena.pop();
  if (rena.length < 3) return { hörn: [], kalla: [] };
  return {
    hörn: rena.map((q) => add(pl.R, add(mul(u, q.a), mul(v, q.b)))),
    kalla: rena.map((q) => q.k.kalla),
  };
}

// ── Delens låda och hörn ─────────────────────────────────────────────────────

type Lada = { langd: number; btlHojd: number; btlBredd: number };

/** Delens sex sidoplan (normalerna utåt). */
export function ladplan(del: Lada): Plan[] {
  return [
    { R: [0, 0, 0], N: [-1, 0, 0] },
    { R: [del.langd, 0, 0], N: [1, 0, 0] },
    { R: [0, 0, 0], N: [0, -1, 0] },
    { R: [0, del.btlHojd, 0], N: [0, 1, 0] },
    { R: [0, 0, 0], N: [0, 0, -1] },
    { R: [0, 0, del.btlBredd], N: [0, 0, 1] },
  ];
}

/** Hörnen till den konvexa volymen ∩ delens låda (uppräkning av plantripplar). Tom lista = volymen missar delen. */
export function konvexHorn(k: Konvex, del: Lada): Vek3[] {
  const pl = [...k.plan, ...ladplan(del)];
  const ut: Vek3[] = [];
  for (let i = 0; i < pl.length; i++)
    for (let j = i + 1; j < pl.length; j++)
      for (let m = j + 1; m < pl.length; m++) {
        const a = pl[i].N;
        const b = pl[j].N;
        const c = pl[m].N;
        const bc = cross(b, c);
        const det = dot(a, bc);
        if (Math.abs(det) < 1e-12) continue;
        const p = mul(komb([dot(a, pl[i].R), bc], [dot(b, pl[j].R), cross(c, a)], [dot(c, pl[m].R), cross(a, b)]), 1 / det);
        if (pl.every((q) => avstand(p, q) <= 1e-6 * Math.max(1, langd(p)))) ut.push(p);
      }
  return ut;
}

/**
 * Avverkningens utsträckning inom delens låda per axel (x, y, z), eller null om den inte rör delen.
 * Cylindrarna räknas med sina ändcirklars omskrivna lådor (något för stort för sneda hål).
 */
export function utstrackning(a: Avverkning, del: Lada): { min: Vek3; max: Vek3 } | null {
  const pts: Vek3[] = [];
  for (const k of a.volymer) pts.push(...konvexHorn(k, del));
  for (const c of a.cylindrar) {
    const r = c.diameter / 2;
    for (const t of [0, c.djup]) {
      const q = add(c.start, mul(c.axel, t));
      for (let i = 0; i < 3; i++) {
        const s = Math.sqrt(Math.max(0, 1 - c.axel[i] * c.axel[i])) * r;
        const lo: Vek3 = [...q];
        const hi: Vek3 = [...q];
        lo[i] -= s;
        hi[i] += s;
        pts.push(lo, hi);
      }
    }
  }
  const inne = pts.map((p): Vek3 => [Math.min(del.langd, Math.max(0, p[0])), Math.min(del.btlHojd, Math.max(0, p[1])), Math.min(del.btlBredd, Math.max(0, p[2]))]);
  if (!inne.length) return null;
  const min: Vek3 = [Infinity, Infinity, Infinity];
  const max: Vek3 = [-Infinity, -Infinity, -Infinity];
  for (const p of inne)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  return { min, max };
}

/**
 * Exakt volym av den konvexa volymen ∩ delens låda: summan över sidoytorna av area · avstånd till en inre punkt / 3.
 * (Unionen av flera överlappande volymer får man inte genom att summera – använd provVolym för den.)
 */
export function konvexVolym(k: Konvex, del: Lada): number {
  const horn = konvexHorn(k, del);
  if (horn.length < 4) return 0;
  const mitt = mul(horn.reduce<Vek3>((s, p) => add(s, p), [0, 0, 0]), 1 / horn.length);
  // Sammanfallande plan (en vägg i delens yta) får bara räknas en gång.
  const pl: Plan[] = [];
  for (const p of [...k.plan, ...ladplan(del)]) {
    const N = unit(p.N);
    if (!pl.some((q) => dot(q.N, N) > 1 - 1e-9 && Math.abs(dot(N, sub(p.R, q.R))) < 1e-7)) pl.push({ R: p.R, N });
  }
  let v = 0;
  pl.forEach((p, i) => {
    const h = avstand(mitt, p);
    if (h > -1e-9) return;
    const { hörn } = snittpolygon(p, pl.filter((_, j) => j !== i));
    if (hörn.length < 3) return;
    let a: Vek3 = [0, 0, 0];
    for (let j = 1; j + 1 < hörn.length; j++) a = add(a, cross(sub(hörn[j], hörn[0]), sub(hörn[j + 1], hörn[0])));
    v += (langd(a) / 2) * -h;
  });
  return v / 3;
}
