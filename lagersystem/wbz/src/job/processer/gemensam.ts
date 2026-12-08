/**
 * Gemensamt för processerna: parameterläsning med tydliga fel, sidramen, komponentbyggare och
 * polygonhjälp (fickkonturer i ett plan, rundade hörn, komplementet till en tapp).
 */

import { forinstallning, sidram, type Bearbetning, type Del, type Sidram, type Vek3 } from '../del.ts';
import type { Avverkning, Komponent, Konvex, Plan } from '../komponent.ts';
import { add, cross, dot, konvexHorn, ladplan, mul, neg, plan, rad, snittpolygon, sub, unit } from './vektor.ts';

export { konvexHorn, ladplan, snittpolygon };

/** Ett tolkningsfel: processgeometri() fångar det och svarar { fel }. */
export class ProcessFel extends Error {}

export function fel(text: string): never {
  throw new ProcessFel(text);
}

/** Bearbetningen ligger helt utanför delen: giltig BTL men inget att tillverka (processgeometri ger tom geometri). */
export class Utanfor extends ProcessFel {}

export function utanfor(text: string): never {
  throw new Utanfor(text);
}

/** Allt en process behöver: bearbetningen, delen, sidramen och parameterläsning. */
export interface Ctx {
  op: Bearbetning;
  del: Del;
  r: Sidram;
  L: number;
  H: number;
  W: number;
  /** Tolkningsanteckningar (läggs i Processgeometri.anm). */
  anm: string[];
  /** P-parameter som tal (förinställningen är redan ifylld av del.ts); fel om den saknas eller inte är ett tal. */
  p: (k: string) => number;
  /** P-parameter som text (P15 i 060). */
  text: (k: string) => string;
  /** Kalla för komponenterna: nyckel + namn. */
  kalla: string;
  /** Parametrar som återställts till förinställningen (inom()). */
  over: Record<string, number>;
}

export function ctxFor(op: Bearbetning, del: Del): Ctx {
  const H = del.btlHojd;
  const W = del.btlBredd;
  const anm: string[] = [];
  return {
    op,
    del,
    r: sidram(op.sida, H, W),
    L: del.langd,
    H,
    W,
    anm,
    kalla: `${op.nyckel} ${op.namn}`.trim(),
    over: {},
    p(k) {
      if (this.over[k] !== undefined) return this.over[k];
      const v = op.p[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (v === undefined) fel(`${k} saknas och har ingen förinställning i BTL-specen`);
      fel(`${k} = "${v}" är inget tal${/^0*-\d+$/.test(String(v)) ? ' (negativt värde med inledande nollor – btl.ts tolkar det inte än)' : ''}`);
    },
    text: (k) => {
      const v = op.p[k];
      return v === undefined ? '' : String(v);
    },
  };
}

/**
 * Parametern inom specens Min/Max-kolumn. Utanför gränsen återställs den till förinställningen, som WuPWorks gör
 * ("KF: 4-030-3 Parameter: 12 - wurde von 0 nach 100 zurückgesetzt", importloggarna i 2011_03_21_BVX_example).
 * Utan förinställning: fel.
 */
export function inom(c: Ctx, k: string, min: number, max: number): number {
  const v = c.p(k);
  if (v >= min - 1e-9 && v <= max + 1e-9) return v;
  const f = forinstallning(c.op.process, c.op.grupp)[k];
  const std = typeof f === 'function' ? f(c.r, c.L) : f;
  if (typeof std !== 'number') fel(`${k} = ${fmt(v)} ligger utanför specens gräns ${fmt(min)}/${fmt(max)}`);
  c.over[k] = std;
  c.anm.push(`${k} = ${fmt(v)} ligger utanför specens gräns ${fmt(min)}/${fmt(max)} – återställd till förinställningen ${fmt(std)} som WuPWorks`);
  return std;
}

export function fmt(v: number): string {
  return String(Math.round(v * 100) / 100).replace('.', ',');
}

/** Bit n (1-baserad som i specen: bit 1 = värde 1) i P04-koden. */
export function bit(kod: number, n: number): boolean {
  return (Math.round(kod) & (1 << (n - 1))) !== 0;
}

// ── Punkter och riktningar i referenssidans ram ───────────────────────────────

/** Punkt (x längs balken, y från referenskanten, djup in i delen) → delens ram. */
export function sp(r: Sidram, x: number, y: number, djup = 0): Vek3 {
  return add(add(r.O, mul(r.ex, x)), sub(mul(r.ey, y), mul(r.ez, djup)));
}

/** In i delen från referenssidan. */
export const inat = (r: Sidram): Vek3 => neg(r.ez);

/** Riktning i referenssidans plan: a längs ex och b längs ey. */
export function iSidan(r: Sidram, a: number, b: number): Vek3 {
  return add(mul(r.ex, a), mul(r.ey, b));
}

/**
 * Kanten i referenssidan med vinkeln P06 mot referenskanten, som i kapen (jamfor-btl-step.mjs rad 124):
 * grupp 2 (balkstart, delen ligger mot +x) mäter från +x, grupp 1 (balkslut) från −x. Pekar alltid mot +ey.
 */
export function kantriktning(r: Sidram, startsida: boolean, p06: number): Vek3 {
  const c = Math.cos(rad(p06));
  const s = Math.sin(rad(p06));
  return startsida ? iSidan(r, c, s) : iSidan(r, -c, s);
}

/** Avståndet längs riktningen d från p till delens låda (utgången), eller Infinity. */
export function utgang(p: Vek3, d: Vek3, del: { langd: number; btlHojd: number; btlBredd: number }): number {
  const max = [del.langd, del.btlHojd, del.btlBredd];
  let t = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    if (d[i] > 1e-12) t = Math.min(t, (max[i] - p[i]) / d[i]);
    else if (d[i] < -1e-12) t = Math.min(t, -p[i] / d[i]);
  }
  return t;
}

/** Inträdet längs d (minsta t ≥ −∞ där p + t·d går in i lådan). */
export function intrade(p: Vek3, d: Vek3, del: { langd: number; btlHojd: number; btlBredd: number }): number {
  return -utgang(p, neg(d), del);
}

// ── Polygoner i ett plan ─────────────────────────────────────────────────────

/** 2D-punkt i (u, v) → 3D. */
export function tillRum(o: Vek3, u: Vek3, v: Vek3, q: [number, number]): Vek3 {
  return add(o, add(mul(u, q[0]), mul(v, q[1])));
}

/**
 * Konvex polygon med rundade hörn: hörnen (moturs) och radien per hörn (0 = skarpt). Bågarna ersätts av korda
 * med högst 0,05 mm pilhöjd. Radien begränsas så att avrundningen ryms på grannkanterna.
 */
export function rundadPolygon(horn: [number, number][], radier: number[], pil = 0.05): [number, number][] {
  const n = horn.length;
  const ut: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p = horn[i];
    const a = horn[(i + n - 1) % n];
    const b = horn[(i + 1) % n];
    const r0 = radier[i] ?? 0;
    const da: [number, number] = [a[0] - p[0], a[1] - p[1]];
    const db: [number, number] = [b[0] - p[0], b[1] - p[1]];
    const la = Math.hypot(...da);
    const lb = Math.hypot(...db);
    if (r0 <= 1e-9 || la < 1e-9 || lb < 1e-9) {
      ut.push(p);
      continue;
    }
    const ua: [number, number] = [da[0] / la, da[1] / la];
    const ub: [number, number] = [db[0] / lb, db[1] / lb];
    const theta = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1])));
    if (theta > Math.PI - 1e-9) {
      ut.push(p);
      continue;
    }
    const t0 = r0 / Math.tan(theta / 2);
    // Avrundningen får ta högst halva grannkanten om grannhörnet också rundas, annars hela.
    const maxA = radier[(i + n - 1) % n] > 0 ? la / 2 : la;
    const maxB = radier[(i + 1) % n] > 0 ? lb / 2 : lb;
    const t = Math.min(t0, maxA, maxB);
    const r = t * Math.tan(theta / 2);
    const s1: [number, number] = [p[0] + ua[0] * t, p[1] + ua[1] * t];
    const s2: [number, number] = [p[0] + ub[0] * t, p[1] + ub[1] * t];
    const bis: [number, number] = [ua[0] + ub[0], ua[1] + ub[1]];
    const lbis = Math.hypot(...bis);
    const dc = r / Math.sin(theta / 2);
    const c: [number, number] = [p[0] + (bis[0] / lbis) * dc, p[1] + (bis[1] / lbis) * dc];
    const v1 = Math.atan2(s1[1] - c[1], s1[0] - c[0]);
    let v2 = Math.atan2(s2[1] - c[1], s2[0] - c[0]);
    // Polygonen går moturs: bågen från s1 till s2 är också moturs.
    while (v2 < v1) v2 += 2 * Math.PI;
    while (v2 - v1 > 2 * Math.PI) v2 -= 2 * Math.PI;
    const svep = v2 - v1;
    const steg = Math.max(1, Math.ceil(svep / (2 * Math.acos(Math.max(-1, 1 - pil / Math.max(r, 1e-9))))));
    for (let k = 0; k <= steg; k++) {
      const v = v1 + (svep * k) / steg;
      ut.push([c[0] + r * Math.cos(v), c[1] + r * Math.sin(v)]);
    }
  }
  const rena: [number, number][] = [];
  for (const q of ut) {
    const s = rena[rena.length - 1];
    if (!s || Math.hypot(s[0] - q[0], s[1] - q[1]) > 1e-6) rena.push(q);
  }
  while (rena.length > 1 && Math.hypot(rena[0][0] - rena[rena.length - 1][0], rena[0][1] - rena[rena.length - 1][1]) < 1e-6) rena.pop();
  return rena;
}

/** Signerad area (> 0 = moturs). */
export function area2(poly: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

/**
 * Prisma längs normalen n (enhet) över den konvexa polygonen (punkter i rummet, i ett plan ⟂ n), mellan h0 och h1
 * mätt från polygonens plan. `lutning` (grader) lutar sidoväggarna utåt med höjden: polygonen gäller vid h = 0 och
 * växer med h·tan(lutning) (laxstjärt). Negativ lutning krymper.
 */
export function prismaLutande(poly: Vek3[], n: Vek3, h0: number, h1: number, lutning = 0): Konvex {
  const nn = unit(n);
  const tp = poly.reduce<Vek3>((s, q) => add(s, mul(q, 1 / poly.length)), [0, 0, 0]);
  const t = Math.tan(rad(lutning));
  const pl: Plan[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    let m = unit(cross(sub(b, a), nn));
    if (dot(m, sub(tp, a)) > 0) m = neg(m);
    // Väggen genom kanten, lutad: normalen m − t·n (väggen går utåt med h).
    pl.push(plan(a, sub(m, mul(nn, t))));
  }
  if (Number.isFinite(h1)) pl.push({ R: add(poly[0], mul(nn, h1)), N: nn });
  if (Number.isFinite(h0)) pl.push({ R: add(poly[0], mul(nn, h0)), N: neg(nn) });
  return { plan: pl };
}

/**
 * Det som ligger UTANFÖR prismat men inom skivan h ∈ [h0, h1]: en konvex volym per kant (halvrummet utanför
 * kanten ∩ skivan). Unionen är skivan minus prismat – avverkningen runt en tapp.
 */
export function runtPrisma(poly: Vek3[], n: Vek3, h0: number, h1: number, lutning = 0): Konvex[] {
  const pr = prismaLutande(poly, n, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, lutning);
  const nn = unit(n);
  const skiva: Plan[] = [];
  if (Number.isFinite(h1)) skiva.push({ R: add(poly[0], mul(nn, h1)), N: nn });
  if (Number.isFinite(h0)) skiva.push({ R: add(poly[0], mul(nn, h0)), N: neg(nn) });
  return pr.plan.map((v) => ({ plan: [{ R: v.R, N: neg(v.N) }, ...skiva] }));
}

// ── Komponenter ──────────────────────────────────────────────────────────────

/**
 * Ficka ur en konvex volym: golvplanet (N ut ur volymen, alltså in i materialet) och väggarna. Konturen = golvet ∩
 * väggarna ∩ delens låda; kanter som kommer från lådan är öppna. Djupet = största avstånd längs golvets normal
 * (mot verktyget) från konturen till delens yta.
 */
export function ficka(
  c: Ctx,
  golvIVolymen: Plan,
  vaggar: Plan[],
  extra: { oar?: Vek3[][]; vaggVinkel?: number; hornradie?: number; kalla?: string } = {},
): Extract<Komponent, { typ: 'ficka' }> | null {
  const golv: Plan = { R: golvIVolymen.R, N: neg(golvIVolymen.N) };
  const lad = ladplan(c.del);
  const { hörn, kalla } = snittpolygon(golv, [...vaggar, ...lad]);
  if (hörn.length < 3) return null;
  const oppen = kalla.map((k) => k >= vaggar.length || k < 0);
  let djup = 0;
  for (const q of hörn) djup = Math.max(djup, utgang(q, golv.N, c.del));
  // Ett lutande golv (030 med P08 ≠ 0) lämnar material ovanför golvet som inte ligger rakt över golvpolygonen: det
  // som ska bort är en kil vars tjocka ände sticker ut förbi golvets öppna kant (sidan där golvet går ut genom en
  // sidoyta). Djupet = största avstånd från golvplanet till volymens hörn [V: test80 STOLPE-FRAM-2 #15, 4-030-4 P08
  // 29,74 P11 5 gav djupet ~10 och 2 sågskikt mot volymens 74 mm; WuPWorks KP32 75,21 i uterumxtakstolarx2026x11.MPR rad 436].
  for (const q of konvexHorn({ plan: [golvIVolymen, ...vaggar] }, c.del)) djup = Math.max(djup, dot(golv.N, sub(q, golv.R)));
  const k: Extract<Komponent, { typ: 'ficka' }> = { typ: 'ficka', golv, kontur: hörn, oppen, djup, kalla: extra.kalla ?? c.kalla };
  if (extra.oar?.length) k.oar = extra.oar;
  if (extra.vaggVinkel) k.vaggVinkel = extra.vaggVinkel;
  if (extra.hornradie !== undefined) k.hornradie = extra.hornradie;
  // Väggarnas verkliga plan (för sågfickan, komponent.ts vaggplan): bara när någon vägg inte står vinkelrätt mot golvet.
  const vaggplan = kalla.map((ki) => (ki >= 0 && ki < vaggar.length ? vaggar[ki] : null));
  if (!extra.vaggVinkel && vaggplan.some((v) => v !== null && Math.abs(dot(v.N, golv.N)) > 1e-6)) k.vaggplan = vaggplan;
  return k;
}

/** Sågsnitt: planet med N mot materialet som ska bort; `inom` begränsar. */
export function snitt(c: Ctx, R: Vek3, N: Vek3, inomVolym?: Konvex, kalla?: string): Extract<Komponent, { typ: 'snitt' }> {
  const k: Extract<Komponent, { typ: 'snitt' }> = { typ: 'snitt', plan: plan(R, N), kalla: kalla ?? c.kalla };
  if (inomVolym) k.inom = inomVolym;
  return k;
}

/** Avverkningen är tom (märkning). */
export const ingenAvverkning = (): Avverkning => ({ volymer: [], cylindrar: [] });

/** Ligger någon del av den konvexa volymen inom delens låda? (hörnuppräkning) */
export function rorDelen(k: Konvex, del: { langd: number; btlHojd: number; btlBredd: number }): boolean {
  return konvexHorn(k, del).length > 0;
}
