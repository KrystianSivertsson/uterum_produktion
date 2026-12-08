/**
 * MPR (WBZ-programmet som WuPWorks eller vår skrivare franplan.ts gör, kartlaggning/11-mpr-format.md) → BtlFil med färdig
 * processgeometri, så att WBZ 2.0 kan simulera en MPR som en BTL eller WUP (wup-las.ts gör samma sak för WUP).
 *
 * RAM: MPR:ens programram (11 §5.1): X längs råämnet, Y från baksidan (0) mot framsidan (by), Z från bädden. Delen läggs
 * med orientering 0 (som programmet: by längs Y, hz längs Z) och en punkt blir i delens BTL-ram
 *   (x, y, z) = (X − delens början, by − Y, hz − Z)
 * (kinematik.ts delTillProgram med orientering 0; riktningar (nx, −ny, −nz)). Delens början i råämnet = startkapets X
 * (trenn 1/2), annars föregående dels slut + kerfen, annars nyttolängden (t5Rt_3 KP[19]) minus delarna och kerfarna.
 *
 *   t5Sg_3     sågsnitt P1–P4 (11 §5.2). trenn 1/2 → startkap, 11/12 → slutkap (allt på spillsidan bort); övriga →
 *              kerfen på spillsidan (ia), begränsad av snittytans kanter (överskär = klingans räckvidd förbi ändarna,
 *              som WUP:s PSG). Snitt ovanifrån längs samma linje slås ihop; grundare bitar blir hållbryggor
 *              (franplan.ts bryggSnitt baklänges).
 *   t5_Sg_pp   längdsnitt med klinga 21 (§5.7), lodrätt; index KP[72]/[73] ger kerfens sida och över-/underskär.
 *   t5FrTa     rektangelficka (KP[33] 121/221) eller borrhål/cirkel (211 eller negativt djup) i en sida (§5.3);
 *              efter t5Rbe2 i dess ram (franplan.ts rbeTillProgram, §5.6).
 *   t5Mpl_3    märklinje.
 *   övrigt     varning: t5FrPP, t5Sg_RBE, t5_TaZ_32, Macro CAM, ändytor (spri 5/6) och allt efter en vändning (t5Uk_3).
 *
 * Simuleringen följer geometrin, inte WuPWorks verktygsval: vår CAM väljer verktyg och banor själv.
 */

import type { BtlDel, BtlFil, BtlProcess } from './btl.ts';
import { avkodaBtl } from './btl.ts';
import { kapGenom, sidaTillEbene, type Vek3 } from './del.ts';
import type { Brygga, Komponent, Konvex, Plan, Processgeometri } from './komponent.ts';
import { add, cross, dot, halvrum, konvexHorn, mul, neg, rad, sub, unit } from './processer/vektor.ts';
import { rundadPolygon } from './processer/gemensam.ts';
import { SNITTBREDD } from './processer/kap.ts';
import { verktyg } from './maskindata.ts';
import { param } from '../model/parametrar.ts';
import { kpVarde, lasMpr, type MprAnrop, type MprDel, type MprRamne } from './mpr/las.ts';
import { sgFard } from './cam/sagriktning.ts';
import { rbeTillProgram, type Rbe2Ram } from './mpr/franplan.ts';
import { borr, ficka, fotavtryck, inuti, moturs, pkt, rorDelen, tillKant, type Bygge, type Matt, type P2, type Ram } from './wup-las.ts';

/** Spindelriktning → BTL-sida i orientering 0: ovanifrån RS2, underifrån RS4, framifrån RS1, bakifrån RS3. */
const SPRI_SIDA: Record<number, number> = { 1: 2, 3: 4, 4: 1, 2: 3 };
const SPRI_TEXT: Record<number, string> = { 1: 'ovanifrån', 2: 'bakifrån', 3: 'underifrån', 4: 'framifrån', 5: 'i början', 6: 'i slutet' };
/** Spindelriktningen ut ur materialet mot verktyget i programramen (franplan.ts spriFor). */
const SPRI_UT: Record<number, Vek3> = { 1: [0, 0, 1], 2: [0, -1, 0], 3: [0, 0, -1], 4: [0, 1, 0], 5: [-1, 0, 0], 6: [1, 0, 0] };
/** Ytans ram (u, v, n = u × v) per spindelriktning i programramen: u längs X (Z i ändarna). */
const SPRI_YTA: Record<number, { u: Vek3; v: Vek3 }> = {
  1: { u: [1, 0, 0], v: [0, 1, 0] },
  3: { u: [1, 0, 0], v: [0, -1, 0] },
  4: { u: [1, 0, 0], v: [0, 0, -1] },
  2: { u: [1, 0, 0], v: [0, 0, 1] },
  5: { u: [0, 0, 1], v: [0, 1, 0] },
  6: { u: [0, 0, -1], v: [0, 1, 0] },
};

const MASKINMAKRON = new Set(['t5Sg_3', 't5_Sg_pp', 't5FrTa', 't5Mpl_3', 't5Rbe2']);
/** Makron som inte bearbetar delen (råämne, avlämning, positionering). */
const TYSTA = new Set(['t5Ef_3', 't5Rt_3', 't5Ls_3', '.32drive_savepos', 'Einst5_3', 'abtr5_3']);

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Delens läge i programramen. */
interface Lage {
  ox: number;
  by: number;
  hz: number;
  m: Matt;
  /** Balken vänd 180° kring X (t5Uk_3 KP[79] = 180): programmets Y och Z räknas på den vända balken. */
  vand?: boolean;
}

/** Programram (absolut X) → delens BTL-ram. */
const tillDel = (l: Lage, q: Vek3): Vek3 => (l.vand ? [q[0] - l.ox, q[1], q[2]] : [q[0] - l.ox, l.by - q[1], l.hz - q[2]]);
const riktTillDel = (l: Lage, v: Vek3): Vek3 => (l.vand ? [v[0], v[1], v[2]] : [v[0], -v[1], -v[2]]);
const planTillDel = (l: Lage, p: Plan): Plan => ({ R: tillDel(l, p.R), N: riktTillDel(l, p.N) });
const konvexTillDel = (l: Lage, k: Konvex): Konvex => ({ plan: k.plan.map((p) => planTillDel(l, p)) });
const ramTillDel = (l: Lage, r: Ram): Ram => ({ O: tillDel(l, r.O), ex: riktTillDel(l, r.ex), ey: riktTillDel(l, r.ey), ez: riktTillDel(l, r.ez) });

/** BTL-sidan (1–4) som spindelriktningen bearbetar (sidram: RS1 −y, RS2 −z, RS3 +y, RS4 +z), null i ändarna. */
function sidaAv(l: Lage, spri: number): number | null {
  const u = SPRI_UT[spri];
  if (!u || spri >= 5) return null;
  const n = riktTillDel(l, u);
  return n[1] < -0.5 ? 1 : n[2] < -0.5 ? 2 : n[1] > 0.5 ? 3 : 4;
}

/** Klingans räckvidd vid ytan förbi en ände på djupet d (överskär, WUP:s PSG). */
function rackvidd(wz: number, d: number): number {
  const R = verktyg(wz).diameter / 2;
  return d < R ? Math.sqrt(R * R - (R - d) * (R - d)) : R;
}

/** Ligger punkten (programram) på delens yta med index f (0/1 x, 2/3 y, 4/5 z), eller utanför den? */
function paYta(l: Lage, q: Vek3, f: number): boolean {
  const lo = [l.ox, 0, 0];
  const hi = [l.ox + l.m.langd, l.by, l.hz];
  const a = f >> 1;
  return f & 1 ? q[a] >= hi[a] - 0.05 : q[a] <= lo[a] + 0.05;
}
const sammaYta = (l: Lage, a: Vek3, b: Vek3): boolean => [0, 1, 2, 3, 4, 5].some((f) => paYta(l, a, f) && paYta(l, b, f));

// ── Sågsnitt ─────────────────────────────────────────────────────────────────

interface Sagyta {
  /** Hörnen i programramen: P1 fram/uppe, P2 fram/nere, P3 bak/nere, P4 bak/uppe (11 §5.2). */
  P: [Vek3, Vek3, Vek3, Vek3];
  /** Hundratalet i styrkoden: 1 kerfen vänster om P1 → P4 sett ovanifrån, 2 höger, 3 mitt på linjen. */
  sida: number;
  /** Överskär i början (P1-änden) och slutet (P4-änden). */
  over: [boolean, boolean];
  spri: number;
  wz: number;
}

/**
 * Snittytan → kerfens volym (programram) och spillriktningen w. Kanterna: den som ligger mot spindeln är ingången (inget
 * plan), den motsatta är botten (plan om den inte ligger i en av delens ytor), de två andra är ändarna, med överskär
 * flyttade klingans räckvidd utåt [T: förenklat till fulla djupet hela vägen dit, som WUP:s PSG].
 */
function kerfvolym(s: Sagyta, l: Lage, anm: string[], kalla: string): { vol: Konvex; w: Vek3; R: Vek3; kanter: Plan[] } | null {
  const [P1, P2, , P4] = s.P;
  const d = sub(P4, P1);
  const g = sub(P2, P1);
  const nP0 = cross(d, g);
  if (Math.hypot(...nP0) < 1e-9) {
    anm.push(`${kalla}: snittytan är ingen yta (P1–P4 på en linje) – hoppas över`);
    return null;
  }
  const nP = unit(nP0);
  // Spillsidan (franplan.ts sagsnitt ia): 2xx ⇔ linjen ovanifrån × w pekar nedåt. Linjen ovanifrån går från P1 till
  // hörnet bredvid på samma höjd: P4 ovanifrån och från sidan (11 §5.2), P2 från änden (spri 5: P1 och P2 på ovansidan,
  // MAnus_ahlstrand.MPR rad 304 – kärven i fågelmunnen med rad 506). Utan sådant hörn: sett från spindeln.
  const lika = (q: Vek3): boolean => Math.abs(q[2] - P1[2]) < 0.05 && Math.hypot(q[0] - P1[0], q[1] - P1[1]) > 0.05;
  const dOvan = lika(P4) ? d : lika(P2) ? g : d;
  let k = cross(dOvan, nP)[2];
  if (Math.abs(k) < 1e-6 * Math.hypot(...dOvan)) k = dot(cross(d, nP), SPRI_UT[s.spri] ?? [0, 0, 1]);
  if (Math.abs(k) < 1e-9) {
    anm.push(`${kalla}: kerfens sida går inte att avgöra – hoppas över`);
    return null;
  }
  const w = s.sida === 1 ? (k > 0 ? nP : neg(nP)) : k < 0 ? nP : neg(nP);
  const kerf = SNITTBREDD;
  const plan: Plan[] =
    s.sida === 3
      ? [{ R: sub(P1, mul(w, kerf / 2)), N: neg(w) }, { R: add(P1, mul(w, kerf / 2)), N: w }]
      : [{ R: P1, N: neg(w) }, { R: add(P1, mul(w, kerf)), N: w }];
  // Kanterna i ordningen P1P2, P2P3, P3P4, P4P1; ingången = mest mot spindeln.
  const kanter: [Vek3, Vek3][] = [[s.P[0], s.P[1]], [s.P[1], s.P[2]], [s.P[2], s.P[3]], [s.P[3], s.P[0]]];
  const ut = SPRI_UT[s.spri] ?? [0, 0, 1];
  const mitt = mul(add(add(s.P[0], s.P[1]), add(s.P[2], s.P[3])), 0.25);
  let ingang = 0;
  for (let i = 1; i < 4; i++) if (dot(add(kanter[i][0], kanter[i][1]), ut) > dot(add(kanter[ingang][0], kanter[ingang][1]), ut)) ingang = i;
  const botten = (ingang + 2) % 4;
  const djup = Math.abs(dot(sub(mul(add(kanter[botten][0], kanter[botten][1]), 0.5), mul(add(kanter[ingang][0], kanter[ingang][1]), 0.5)), unit(cross(nP, sub(kanter[ingang][1], kanter[ingang][0])))));
  // Snittytans rektangel (utan överskär): för att se om två snitt möts (kärv).
  const rekt: Plan[] = [];
  for (let i = 0; i < 4; i++) {
    const [A, B] = kanter[i];
    const e = sub(B, A);
    if (Math.hypot(...e) < 1e-6) continue;
    let o = unit(cross(nP, e));
    if (dot(o, sub(A, mitt)) < 0) o = neg(o);
    rekt.push({ R: A, N: o });
  }
  for (let i = 0; i < 4; i++) {
    if (i === ingang) continue;
    const [A, B] = kanter[i];
    const e = sub(B, A);
    if (Math.hypot(...e) < 1e-6) continue;
    let o = unit(cross(nP, e));
    if (dot(o, sub(A, mitt)) < 0) o = neg(o);
    if (i === botten) {
      if (!sammaYta(l, A, B)) plan.push({ R: A, N: o });
      continue;
    }
    // Ände: P1-änden är kanten som innehåller P1 (utom ingången).
    const forsta = A === s.P[0] || B === s.P[0];
    const over = s.over[forsta ? 0 : 1];
    plan.push({ R: add(A, mul(o, over ? rackvidd(s.wz, djup) : 0)), N: o });
  }
  return { vol: { plan }, w, R: P1, kanter: rekt };
}

interface Sg {
  a: MprAnrop;
  P: [Vek3, Vek3, Vek3, Vek3];
  alp: number;
  gam: number;
  ia: number;
  spri: number;
  trenn: number;
}

function lasSg(a: MprAnrop): Sg | null {
  const v = (n: number): number | null => kpVarde(a, n);
  const P = [[5, 6, 7], [8, 9, 10], [21, 22, 23], [24, 25, 26]].map((t) => t.map(v));
  if (P.some((p) => p.some((x) => x === null))) return null;
  return {
    a,
    P: P as [Vek3, Vek3, Vek3, Vek3],
    alp: v(13) ?? 90,
    gam: v(14) ?? 90,
    ia: v(27) ?? 211,
    spri: v(28) ?? 1,
    trenn: v(90) ?? 0,
  };
}

const nara = (a: Vek3, b: Vek3, tol = 0.05): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;

/**
 * Färdriktningen som maskinens t5Sg_3 sågar anropet i (cam/sagriktning.ts: makrots punktordning ur P1–P4, trenn, alp
 * och gam), i delens ram. Ihopslagna bryggsnitt: det längsta anropets riktning.
 */
function fardAv(g: Sg[], l: Lage): { fard?: Vek3 } {
  const x = g.reduce((a, b) => (Math.hypot(b.P[3][0] - b.P[0][0], b.P[3][1] - b.P[0][1]) > Math.hypot(a.P[3][0] - a.P[0][0], a.P[3][1] - a.P[0][1]) ? b : a));
  const f = sgFard(x.spri, x.P, x.trenn, x.alp, x.gam);
  return f ? { fard: riktTillDel(l, f) } : {};
}

/** Följer snittet b direkt på a längs samma linje ovanifrån (bryggsnitt, franplan.ts bryggSnitt)? */
function fortsatter(a: Sg, b: Sg): boolean {
  return (
    a.trenn === 0 &&
    b.trenn === 0 &&
    a.spri === 1 &&
    b.spri === 1 &&
    a.ia === b.ia &&
    Math.abs(a.alp - b.alp) < 0.01 &&
    Math.abs(a.gam - b.gam) < 0.01 &&
    nara(a.P[3], b.P[0]) &&
    Math.abs(a.P[0][2] - b.P[0][2]) < 0.05
  );
}

// ── Del ──────────────────────────────────────────────────────────────────────

function nyProcess(o: {
  rad: number;
  namn: string;
  grupp: number;
  process: number;
  spri: number;
  l: Lage;
  geometri: Processgeometri;
  ident: number;
}): BtlProcess {
  const sida = sidaAv(o.l, o.spri) ?? 2;
  const ebene = o.spri === 5 ? 5 : o.spri === 6 ? 6 : sidaTillEbene(sida);
  return {
    nyckel: `MPR-r${o.rad}`,
    grupp: o.grupp,
    process: o.process,
    sida,
    namn: o.namn,
    p: {},
    ident: o.ident,
    prioritet: 0,
    utfor: true,
    falt: {},
    rad: o.rad,
    geometri: o.geometri,
    ebene,
  };
}

function tomtBygge(l: Lage, kalla: string, fickor: Bygge['fickor']): Bygge {
  return { m: l.m, kalla, komponenter: [], avverkning: { volymer: [], cylindrar: [] }, anm: [], fickor };
}

/** Bygget (redan i delens ram) → process; anteckningarna blir varningar. */
function fran(b: Bygge, o: { rad: number; namn: string; grupp: number; process: number; spri: number; l: Lage; ident: number }, varningar: string[], nr: number): BtlProcess | null {
  for (const a of b.anm) varningar.push(`Del ${nr} ${b.kalla}: ${a.startsWith(b.kalla) ? a.slice(b.kalla.length + 2) : a}.`);
  if (!b.komponenter.length) return null;
  return nyProcess({ ...o, geometri: { komponenter: b.komponenter, avverkning: b.avverkning, anm: [] } });
}

interface Snittpost {
  f: Sg;
  rad: number;
  kalla: string;
  text: string;
  kv: NonNullable<ReturnType<typeof kerfvolym>>;
  kap: boolean;
  sida: number;
  bryggor?: Brygga[];
  process?: BtlProcess;
  /** Maskinens färdriktning i delens ram (fardAv). */
  fard?: Vek3;
}

/**
 * Kärv: två begränsade snitt (inte parallella, kerfen på en sida) vars spillsidor möts inne i delen. Kilen mellan dem
 * (delen ∩ båda spillsidorna) faller ur när det andra snittet är klart, som WUP:s SG-par och BTL 3/4-020; tvillingen
 * släpper den lösa biten och facit räknar den som bortskuren (facit.ts). Kilen räknas som en kärv om dess sidor i
 * respektive snittplan ligger inom snittets rektangel (1 mm).
 */
function karv(a: Snittpost, b: Snittpost, l: Lage): Konvex | null {
  if (a.sida === 3 || b.sida === 3 || Math.abs(dot(a.kv.w, b.kv.w)) > 0.999) return null;
  const v: Konvex = { plan: [{ R: a.kv.R, N: neg(a.kv.w) }, { R: b.kv.R, N: neg(b.kv.w) }] };
  const vd = konvexTillDel(l, v);
  const horn = konvexHorn(vd, l.m).map((q) => [q[0] + l.ox, l.vand ? q[1] : l.by - q[1], l.vand ? q[2] : l.hz - q[2]] as Vek3);
  if (horn.length < 4) return null;
  for (const p of [a, b]) {
    const pa = horn.filter((q) => Math.abs(dot(sub(q, p.kv.R), p.kv.w)) < 0.05);
    if (pa.length < 2) return null;
    if (!pa.every((q) => p.kv.kanter.every((k) => dot(sub(q, k.R), k.N) <= 1))) return null;
  }
  return vd;
}

/** Sågsnitten i en del: kap, kerfar, kärvar och ihopslagna bryggsnitt. */
function sagsnitt(sgs: Sg[], l: Lage, nr: number, ny: () => number, varningar: string[]): BtlProcess[] {
  const poster: Snittpost[] = [];
  const grupper: Sg[][] = [];
  for (const s of sgs) {
    const g = grupper[grupper.length - 1];
    if (g && fortsatter(g[g.length - 1], s)) g.push(s);
    else grupper.push([s]);
  }
  for (const g of grupper) {
    const f = g[0];
    const s = g[g.length - 1];
    const kalla = g.length > 1 ? `t5Sg_3 rad ${f.a.rad}–${s.a.rad}` : `t5Sg_3 rad ${f.a.rad}`;
    const anm: string[] = [];
    const hundra = Math.floor((Math.abs(f.ia) % 1000) / 100) || 2;
    const tio = Math.floor((Math.abs(f.ia) % 100) / 10);
    // Ihopslagna: djupaste botten genom hela linjen; grundare bitar = hållbryggor (höjden kvar i botten).
    const botten = Math.min(...g.map((x) => Math.min(x.P[1][2], x.P[2][2])));
    const P: [Vek3, Vek3, Vek3, Vek3] = g.length > 1 ? [f.P[0], [f.P[0][0], f.P[0][1], botten], [s.P[3][0], s.P[3][1], botten], s.P[3]] : f.P;
    const yta: Sagyta = { P, sida: hundra, over: [tio !== 2, tio !== 2], spri: f.spri, wz: f.a.wz ?? 20 };
    let bryggor: Brygga[] | undefined;
    if (g.length > 1) {
      if (botten > 0.05) {
        anm.push(`${kalla}: snitten längs linjen går inte genom delen – bara det djupaste simuleras`);
      } else {
        // franplan.ts bryggSnitt: bryggans t5Sg_3 är längden i full höjd + 2·(hc(höjd) − hc(0)) längs linjen.
        const Rk = param('GEO_SAG_RADIE');
        const over = 5 + Math.max(0, Rk - verktyg(20).langd);
        const hc = (h: number): number => Math.sqrt(Math.max(0, Rk * Rk - (Rk - over - h) ** 2));
        bryggor = g
          .filter((x) => Math.min(x.P[1][2], x.P[2][2]) > botten + 0.05)
          .map((x) => {
            const hojd = r2(Math.min(x.P[1][2], x.P[2][2]) - botten);
            const seg = Math.hypot(x.P[3][0] - x.P[0][0], x.P[3][1] - x.P[0][1]);
            const langd = seg - 2 * (hc(hojd) - hc(0));
            return { x: r2((x.P[0][0] + x.P[3][0]) / 2 - l.ox), langd: r2(langd > 1 ? langd : seg), hojd };
          });
        if (!bryggor.length) bryggor = undefined;
      }
    }
    const trenn = f.trenn;
    const kap = trenn === 1 || trenn === 11 || ((trenn === 2 || trenn === 12) && sammaYta(l, P[1], P[2]) && sammaYta(l, P[0], P[1]) && sammaYta(l, P[2], P[3]));
    const kv = kerfvolym(yta, l, anm, kalla);
    for (const a of anm) varningar.push(`Del ${nr} ${a}.`);
    if (!kv) continue;
    poster.push({ f, rad: f.a.rad, kalla, text: `${kalla} ${SPRI_TEXT[f.spri] ?? ''}`.trim(), kv, kap, sida: hundra, bryggor, ...fardAv(g, l) });
  }
  // Kärvar bland de begränsade snitten utan bryggor; varje snitt i högst en.
  const fria = poster.filter((p) => !p.kap && !p.bryggor);
  const par = new Map<Snittpost, { med: Snittpost; v: Konvex }>();
  for (let i = 0; i < fria.length; i++)
    for (let j = i + 1; j < fria.length; j++) {
      const a = fria[i];
      const b = fria[j];
      if (par.has(a) || par.has(b)) continue;
      const v = karv(a, b, l);
      if (!v) continue;
      par.set(a, { med: b, v });
      par.set(b, { med: a, v });
    }
  const ut: BtlProcess[] = [];
  const klara = new Set<Snittpost>();
  for (const post of poster) {
    if (klara.has(post)) continue;
    const { f, kalla, kv, kap, bryggor, text, fard } = post;
    const medFard = fard ? { fard } : {};
    const trenn = f.trenn;
    const pa = par.get(post);
    if (pa) {
      klara.add(pa.med);
      const komp = [post, pa.med].map((x): Komponent => ({ typ: 'snitt', plan: { R: tillDel(l, x.kv.R), N: riktTillDel(l, x.kv.w) }, inom: pa.v, kalla: x.kalla, ...(x.fard ? { fard: x.fard } : {}) }));
      const geometri: Processgeometri = { komponenter: komp, avverkning: { volymer: [pa.v], cylindrar: [] }, anm: [`kärv: kilen mellan ${post.kalla} och ${pa.med.kalla} faller ur`] };
      ut.push(nyProcess({ rad: post.rad, namn: `Kärv (${post.kalla} + rad ${pa.med.rad})`, grupp: 3, process: 20, spri: f.spri, l, geometri, ident: ny() }));
      continue;
    }
    let geometri: Processgeometri;
    let grupp = 0;
    let process = 13;
    if (kap) {
      // Kap: allt på spillsidan bort (som 1/2-010, processer/kap.ts kap010).
      let R = tillDel(l, kv.R);
      const N = riktTillDel(l, kv.w);
      // WuPWorks avrundar till 0,01 mm: ett kap som hamnar strax utanför delens ände (delstart ur startkapets min X)
      // dras in till änden, annars skär planet inte delen alls.
      if (Math.abs(N[0]) > 1e-6) {
        const kg = kapGenom(R, N, l.m.btlHojd, l.m.btlBredd);
        const fel = N[0] > 0 ? kg.xMax - l.m.langd : kg.xMin;
        if (Math.abs(fel) > 1e-9 && Math.abs(fel) <= 0.5) R = [R[0] - fel, R[1], R[2]];
      }
      geometri = { komponenter: [{ typ: 'snitt', plan: { R, N }, kalla, ...medFard }], avverkning: { volymer: [halvrum(R, N)], cylindrar: [] }, anm: [] };
      // Start- eller slutkap efter spillsidan: KP[90] 1/11 säger inte vilken ände (kil_2st: KP[90] 1 både på startkapet
      // och på kapet i nästa dels ände, rad 203 och 628).
      grupp = Math.abs(N[0]) > 1e-6 ? (N[0] < 0 ? 2 : 1) : trenn === 1 || trenn === 2 ? 2 : 1;
      process = 10;
    } else {
      const vol = konvexTillDel(l, kv.vol);
      if (!rorDelen(vol, l.m)) {
        varningar.push(`Del ${nr} ${kalla}: snittet ligger utanför delen – hoppas över.`);
        continue;
      }
      const komp: Komponent = { typ: 'snitt', plan: { R: tillDel(l, kv.R), N: riktTillDel(l, kv.w) }, inom: vol, kalla, ...(bryggor ? { bryggor } : {}), ...medFard };
      const anmG: string[] = [];
      if (bryggor) anmG.push(`hållbryggor ${bryggor.map((b) => `${b.hojd} mm vid x ${b.x}`).join(', ')} (grundare t5Sg_3 längs samma linje)`);
      geometri = { komponenter: [komp], avverkning: { volymer: [vol], cylindrar: [] }, anm: anmG };
    }
    const namn = kap ? `${grupp === 2 ? 'Startkap' : 'Slutkap'} (${text})` : `Sågsnitt${bryggor ? ` med ${bryggor.length} hållbryggor` : ''} (${text})`;
    ut.push(nyProcess({ rad: f.a.rad, namn, grupp, process, spri: f.spri, l, geometri, ident: ny() }));
  }
  return ut;
}

/** t5_Sg_pp: lodrätt längdsnitt med klinga 21 (11 §5.7). */
function sgPp(a: MprAnrop, l: Lage, nr: number, ny: () => number, varningar: string[]): BtlProcess | null {
  const v = (n: number, std = 0): number => kpVarde(a, n) ?? std;
  const kalla = `t5_Sg_pp rad ${a.rad}`;
  const alfa = v(13);
  if (Math.abs(alfa) > 0.01) {
    varningar.push(`Del ${nr} ${kalla}: lutande längdsnitt (KP[13] ${alfa}°) – lutningens tecken och djupets referens är inte kartlagda (11 §5.7), hoppas över.`);
    return null;
  }
  const A: Vek3 = [v(5), v(6), v(7, l.hz)];
  const B: Vek3 = [v(21), v(22), v(23, l.hz)];
  const t = Math.abs(v(32, -l.hz));
  const i1 = v(72, 211);
  const i2 = v(73, 211);
  const yta: Sagyta = {
    P: [A, [A[0], A[1], A[2] - t], [B[0], B[1], B[2] - t], B],
    sida: Math.floor((Math.abs(i1) % 1000) / 100) || 2,
    over: [Math.floor((Math.abs(i1) % 100) / 10) !== 2, Math.floor((Math.abs(i2) % 100) / 10) !== 2],
    spri: 1,
    wz: 21,
  };
  const anm: string[] = [];
  const kv = kerfvolym(yta, l, anm, kalla);
  for (const x of anm) varningar.push(`Del ${nr} ${x}.`);
  if (!kv) return null;
  const vol = konvexTillDel(l, kv.vol);
  if (!rorDelen(vol, l.m)) {
    varningar.push(`Del ${nr} ${kalla}: snittet ligger utanför delen – hoppas över.`);
    return null;
  }
  const komp: Komponent = { typ: 'snitt', plan: { R: tillDel(l, kv.R), N: riktTillDel(l, kv.w) }, inom: vol, kalla };
  return nyProcess({
    rad: a.rad,
    namn: `Längdsnitt (${kalla})`,
    grupp: 0,
    process: 13,
    spri: 1,
    l,
    geometri: { komponenter: [komp], avverkning: { volymer: [vol], cylindrar: [] }, anm: [] },
    ident: ny(),
  });
}

/** t5FrTa: ficka eller borrhål/cirkel (11 §5.3); rbe = föregående t5Rbe2. */
function frTa(a: MprAnrop, rbe: Rbe2Ram | null, l: Lage, nr: number, ny: () => number, varningar: string[], fickor: Bygge['fickor']): BtlProcess | null {
  const v = (n: number, std = 0): number => kpVarde(a, n) ?? std;
  const spri = v(28, 1);
  const wz = a.wz ?? 0;
  const kalla = `t5FrTa/${wz} rad ${a.rad}`;
  const t = v(32);
  const i = Math.round(v(33, 121));
  const r = v(49, 15);
  const lu = v(53);
  const bv = v(54);
  const alp = v(69);
  const borrning = i === 211 || t < 0;
  const b = tomtBygge(l, kalla, fickor);
  // Ytans ram i programramen: origo i öppningens mitt, ex/ey i ytan (vridna alp), ez ut ur materialet.
  let ram: Ram;
  if (rbe) {
    // t5Rbe2 (§5.6): KP[5–7] i den lokala ramen, lokal z = golvets normal ut ur materialet.
    if (!SPRI_SIDA[spri]) {
      varningar.push(`Del ${nr} ${kalla}: t5Rbe2 med spindelriktning ${spri} är inte kartlagd – hoppas över.`);
      return null;
    }
    const o = rbeTillProgram([v(5), v(6), v(7)], rbe, spri);
    const rikt = (q: Vek3): Vek3 => sub(rbeTillProgram(add([v(5), v(6), v(7)], q), rbe, spri), o);
    ram = { O: o, ex: unit(rikt([1, 0, 0])), ey: unit(rikt([0, 1, 0])), ez: unit(rikt([0, 0, 1])) };
  } else {
    const yta = SPRI_YTA[spri];
    if (!yta || spri >= 5) {
      varningar.push(`Del ${nr} ${kalla}: ficka/borrning i delens ände (spri ${spri}) är inte kartlagd – hoppas över.`);
      return null;
    }
    ram = { O: [v(5), v(6), v(7)], ex: yta.u, ey: yta.v, ez: cross(yta.u, yta.v) };
  }
  // KP[69] vrider rektangeln i ytan (skivfräsen: l tvärs, b längs X, §5.3). I t5Rbe2:s ram räknar NC:n hörnen som
  // KP[5] ± KP[53]/2, KP[6] ± KP[54]/2 utan vridning (t5FrTavRbe2 N0182–N0247, §5.6; MAnus_ahlstrand.MPR rad 963:
  // KP[5] = l/2, KP[6] = b/2, hörnet i origo).
  if (!rbe && Math.abs(alp) > 0.01) {
    const ca = Math.cos(rad(alp));
    const sa = Math.sin(rad(alp));
    ram = { ...ram, ex: add(mul(ram.ex, ca), mul(ram.ey, sa)), ey: add(mul(ram.ex, -sa), mul(ram.ey, ca)) };
    if (Math.abs(Math.abs(alp) - 90) > 0.01 && Math.abs(Math.abs(alp) - 180) > 0.01) b.anm.push(`${kalla}: vridningen KP[69] ${alp}° – vridningens tecken är inte kartlagt [T]`);
  }
  const rd = ramTillDel(l, ram);
  const process = borrning ? 40 : 30;
  if (borrning) {
    const diameter = lu > 0 ? lu : 2 * r;
    b.slag = 'borr';
    borr(b, rd, { typ: 'MP', x: 0, y: 0, r: diameter / 2, t: Math.abs(t), i }, 0, `${kalla} Ø${r2(diameter)}`);
  } else {
    if (!(lu > 0 && bv > 0 && t > 0)) {
      varningar.push(`Del ${nr} ${kalla}: fickan saknar mått (l ${lu}, b ${bv}, djup ${t}) – hoppas över.`);
      return null;
    }
    b.slag = 'ficka';
    const horn: P2[] = moturs([
      [-lu / 2, -bv / 2],
      [lu / 2, -bv / 2],
      [lu / 2, bv / 2],
      [-lu / 2, bv / 2],
    ]);
    // Bara hörn inne i ytan rundas (ErsatzEckradius KP[49]); hörn på eller utanför kanten är öppna (som WUP:s TA).
    const hr = r > 0 ? r : 15;
    const fot = fotavtryck({ ...rd, O: pkt(rd, 0, 0, -t) }, l.m);
    const radier = horn.map((q) => (fot.length && inuti(q, fot) && tillKant(q, fot) > 0.01 ? hr : 0));
    ficka(b, rd, rundadPolygon(horn, radier), -t, { hornradie: hr, kalla, ebene: rbe ? undefined : 100 + (sidaAv(l, spri) ?? 0) });
  }
  const text = rbe ? 'i t5Rbe2:s ram' : (SPRI_TEXT[spri] ?? '');
  return fran(
    b,
    { rad: a.rad, namn: `${borrning ? `Borrning Ø${r2(lu > 0 ? lu : 2 * r)}` : `Ficka ${r2(lu)} × ${r2(bv)} djup ${r2(t)}`} ${text} (t5FrTa/${wz} rad ${a.rad})`, grupp: 3, process, spri: rbe ? (SPRI_SIDA[spri] ? spri : 1) : spri, l, ident: ny() },
    varningar,
    nr,
  );
}

/** t5Mpl_3: märklinje från KP[5–7] till KP[21–23] på sidan KP[28]. */
function mpl(a: MprAnrop, l: Lage, nr: number, ny: () => number, varningar: string[]): BtlProcess | null {
  const v = (n: number): number => kpVarde(a, n) ?? 0;
  const spri = v(28) || 1;
  const sida = sidaAv(l, spri);
  const kalla = `t5Mpl_3 rad ${a.rad}`;
  if (!sida) {
    varningar.push(`Del ${nr} ${kalla}: märkning i änden (spri ${spri}) – hoppas över.`);
    return null;
  }
  const komp: Komponent = { typ: 'markering', sida, linjer: [{ a: tillDel(l, [v(5), v(6), v(7)]), e: tillDel(l, [v(21), v(22), v(23)]) }], kalla };
  return nyProcess({
    rad: a.rad,
    namn: `Märkning ${SPRI_TEXT[spri]} (${kalla})`,
    grupp: 3,
    process: 60,
    spri,
    l,
    geometri: { komponenter: [komp], avverkning: { volymer: [], cylindrar: [] }, anm: [] },
    ident: ny(),
  });
}

/** Delens mått: KP[2]–[4] i delens anrop, annars råämnets tvärsnitt. */
function delMatt(d: MprDel, r: MprRamne): { langd: number; by: number; hz: number } | null {
  const forsta = d.anrop.find((a) => kpVarde(a, 2) !== null && kpVarde(a, 3) !== null && kpVarde(a, 4) !== null);
  const langd = d.langd ?? (forsta ? kpVarde(forsta, 2) : null);
  const by = (forsta ? kpVarde(forsta, 3) : null) ?? r.by;
  const hz = (forsta ? kpVarde(forsta, 4) : null) ?? r.hz;
  if (!(langd && langd > 0 && by && by > 0 && hz && hz > 0)) return null;
  return { langd, by, hz };
}

/**
 * Delens utsträckning i råämnet ur dess egna kap (KP[90] 1/2 = startkap, 11/12 = slutkap, KP[2] = delens längd): det
 * första startkapet och de som överlappar det i X (spetsar av två snitt, NutzBestellung) ger början (minsta X), det
 * första slutkapet och de som överlappar det ger slutet (största X). null = inget sådant kap i blocket.
 */
function utstrackning(d: MprDel, langd: number): { start: number | null; slut: number | null } {
  const spann = (trenn: number[]): [number, number][] =>
    d.anrop.flatMap((a) => {
      if (a.makro !== 't5Sg_3' || !nara1(kpVarde(a, 2), langd)) return [];
      const s = lasSg(a);
      if (!s || !trenn.includes(s.trenn)) return [];
      const x = s.P.map((q) => q[0]);
      return [[Math.min(...x), Math.max(...x)] as [number, number]];
    });
  const forsta = (sp: [number, number][]): [number, number][] => (sp.length ? sp.filter((x) => x[1] >= sp[0][0] - 0.05 && x[0] <= sp[0][1] + 0.05) : []);
  const st = forsta(spann([1, 2]));
  const sl = forsta(spann([11, 12]));
  return { start: st.length ? Math.min(...st.map((x) => x[0])) : null, slut: sl.length ? Math.max(...sl.map((x) => x[1])) : null };
}

const nara1 = (v: number | null, l: number): boolean => v !== null && Math.abs(v - l) < 0.02;

/** Ett bearbetande anrop (t5Rbe2 hör till anropet efter), med blocket det stod i. */
interface Enhet {
  a: MprAnrop;
  rbe: Rbe2Ram | null;
  grupp: number;
  /** Efter en vändning 180° (t5Uk_3). */
  vand: boolean;
}

/** Anropets utsträckning i X (programramen) för att knyta det till en del. */
function xSpann(e: Enhet): [number, number] | null {
  const v = (n: number): number | null => kpVarde(e.a, n);
  if (e.a.makro === 't5FrTa') {
    // Fickans hörn (efter t5Rbe2 i dess ram, §5.6); utan ram: mitten ± största sidan.
    const l = v(53) ?? 0;
    const b = v(54) ?? 0;
    const t = Math.abs(v(32) ?? 0);
    const x0 = v(5) ?? 0;
    if (e.rbe) {
      const xs: number[] = [];
      try {
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const z of [v(7) ?? 0, (v(7) ?? 0) - t]) xs.push(rbeTillProgram([x0 + (sx * l) / 2, (v(6) ?? 0) + (sy * b) / 2, z], e.rbe, v(28) ?? 1)[0]);
      } catch {
        return [e.rbe.o[0], e.rbe.o[0]];
      }
      return [Math.min(...xs), Math.max(...xs)];
    }
    const h = Math.max(l, b) / 2;
    return [x0 - h, x0 + h];
  }
  if (e.rbe) return [e.rbe.o[0], e.rbe.o[0]];
  switch (e.a.makro) {
    case 't5Sg_3': {
      const s = lasSg(e.a);
      return s ? [Math.min(...s.P.map((p) => p[0])), Math.max(...s.P.map((p) => p[0]))] : null;
    }
    case 't5_Sg_pp':
    case 't5Mpl_3': {
      const a = v(5);
      const b = v(21);
      return a !== null && b !== null ? [Math.min(a, b), Math.max(a, b)] : null;
    }
    default: {
      const a = v(5);
      return a !== null ? [a, a] : null;
    }
  }
}

export interface MprSimulering extends BtlFil {
  /** Råämnenas längder (t5Ef_3 KP[2]) – nästningens lager. */
  ramnen: number[];
}

/** Ser filen ut som en MPR (ändelsen eller "[H" först)? */
export function arMpr(namn: string, text: string): boolean {
  if (/\.mpr$/i.test(namn)) return true;
  if (/\.(btl|wup)$/i.test(namn)) return false;
  return /^\s*\[H\b/.test(text.slice(0, 200));
}

/**
 * MPR-fil (text eller cp1252-bytes) → BtlFil med färdig geometri; delarna ska läggas med orientering 0.
 * WuPWorks blandar delarnas anrop: anrop för nästa del (KP[2] = den delens längd, X inne i den) kan stå i blocket före
 * föregående dels t5Ls_3 (Bestellung__14000_24000_.MPR, Riegel__14000_18000__p5.MPR). Varje anrop knyts därför till
 * delen med samma längd vars X-spann det ligger i, i första hand delen i samma block.
 */
export function mprTillBtl(data: string | Uint8Array): MprSimulering {
  const text = typeof data === 'string' ? data : avkodaBtl(data).text;
  const p = lasMpr(text);
  const varningar: string[] = [];
  if (p.okanda.length) varningar.push(`${p.okanda.length} okända konstruktioner i MPR:en (t.ex. rad ${p.okanda[0].rad}: ${p.okanda[0].orsak}).`);
  const kerf = param('SAG_KERF');
  const delar: BtlDel[] = [];
  const okandaMakron = new Map<string, number>();
  const rakna = (k: string): void => void okandaMakron.set(k, (okandaMakron.get(k) ?? 0) + 1);
  let nr = 0;
  for (const r of p.ramnen) {
    // Delarna: mått och läge. Anskärningen när första delen saknar kap: nyttolängden minus delarna och kerfarna.
    const langder = r.delar.map((d) => d.langd ?? 0);
    const summa = langder.reduce((s, x) => s + x, 0) + Math.max(0, r.delar.length - 1) * kerf;
    let foregaendeSlut: number | null = null;
    const lagda: { d: MprDel; nr: number; kp2: number; l: Lage; enheter: Enhet[] }[] = [];
    for (const d of r.delar) {
      nr++;
      const matt = delMatt(d, r);
      if (!matt) {
        varningar.push(`Råämne ${r.index + 1} del ${d.index + 1}: saknar mått – hoppas över.`);
        continue;
      }
      if (!d.ls) {
        varningar.push(`Råämne ${r.index + 1} del ${d.index + 1}: lämnas aldrig av i MPR:en (inget t5Ls_3) – hoppas över.`);
        continue;
      }
      // Med sneda kap kan delen vara längre mellan kapen än KP[2] (DxlgerSparren: 1340,54 mot 1284,5; KraftGauben: 60 mm
      // tjockt råämne, 52°-kap): delen simuleras då med längden mellan kapen, annars hamnar kapen utanför den.
      const ut = utstrackning(d, matt.langd);
      const langd = ut.start !== null && ut.slut !== null && ut.slut - ut.start > matt.langd + 0.05 ? r2(ut.slut - ut.start) : matt.langd;
      if (langd !== matt.langd) varningar.push(`Del ${nr}: ${langd} mm mellan start- och slutkapet men KP[2] ${matt.langd} mm – simuleras med längden mellan kapen.`);
      const ox: number =
        ut.start ?? (ut.slut !== null ? ut.slut - langd : foregaendeSlut !== null ? foregaendeSlut + kerf : r.nyttolangd !== null ? Math.max(0, r.nyttolangd - summa) : param('ANSKARNING'));
      foregaendeSlut = ox + langd;
      lagda.push({ d, nr, kp2: matt.langd, l: { ox, by: matt.by, hz: matt.hz, m: { langd, btlHojd: matt.by, btlBredd: matt.hz } }, enheter: [] });
    }
    // Anropen i filens ordning → delarna. Efter en vändning (t5Uk_3, KP[79] = vinkeln, 11 §5.4) är ramen vriden:
    // 180° kring X är entydig (Y → by − Y, Z → hz − Z) [T: att programmet räknar på den vända balken]; efter 90°/270°
    // (riktningen inte kartlagd) simuleras ingenting förrän balken är tillbaka på 0° eller 180°.
    let vinkel = 0;
    let rbe: Rbe2Ram | null = null;
    r.delar.forEach((d, grupp) => {
      for (const a of d.anrop) {
        if (TYSTA.has(a.makro) || a.typ === 'komponent') continue;
        if (a.makro === 't5Uk_3') {
          const v = kpVarde(a, 79) ?? 0;
          vinkel = (((vinkel + v) % 360) + 360) % 360;
          varningar.push(`t5Uk_3 rad ${a.rad}: balken vänds ${r2(v)}°${vinkel === 0 ? ' (tillbaka)' : vinkel === 180 ? ' – anropen efter räknas på den vända balken (180° kring X) [T]' : ' – anropen efter simuleras inte (90°/270°: vridningens riktning är inte kartlagd)'}.`);
          continue;
        }
        if (vinkel !== 0 && vinkel !== 180) {
          rakna(`${a.typ === 'lokal' ? 'Macro CAM' : a.makro} efter vändningen ${vinkel}° (t5Uk_3)`);
          continue;
        }
        if (a.typ === 'lokal') {
          rakna('Macro CAM (lokal NC-kod)');
          rbe = null;
          continue;
        }
        if (!MASKINMAKRON.has(a.makro)) {
          rakna(a.makro);
          rbe = null;
          continue;
        }
        if (a.makro === 't5Rbe2') {
          rbe = { o: [kpVarde(a, 5) ?? 0, kpVarde(a, 6) ?? 0, kpVarde(a, 7) ?? 0], alfa: kpVarde(a, 13) ?? 0, gamma: kpVarde(a, 14) ?? 0, delta: kpVarde(a, 70) ?? 0 };
          continue;
        }
        const e: Enhet = { a, rbe, grupp, vand: vinkel === 180 };
        rbe = null;
        const sp = xSpann(e);
        const l2 = kpVarde(a, 2);
        const i = (x: (typeof lagda)[number]): boolean => !!sp && sp[1] >= x.l.ox - 30 && sp[0] <= x.l.ox + x.l.m.langd + 30;
        const kand = lagda.filter((x) => (l2 === null || nara1(l2, x.kp2)) && i(x));
        const val = kand.find((x) => x.d === d) ?? kand[0] ?? lagda.find((x) => x.d === d && (l2 === null || nara1(l2, x.kp2)));
        if (val) val.enheter.push(e);
        else varningar.push(`${a.makro} rad ${a.rad}: kunde inte knytas till någon del (KP[2] ${l2 ?? '–'}, X ${sp ? sp.map(r2).join('–') : '–'}) – hoppas över.`);
      }
    });
    for (const { d, nr: dnr, l, enheter } of lagda) {
      let ident = 0;
      const ny = (): number => ++ident;
      const processer: BtlProcess[] = [];
      const fickor: Bygge['fickor'] = [];
      let sgs: Sg[] = [];
      let sgL = l;
      const tomSg = (): void => {
        if (sgs.length) processer.push(...sagsnitt(sgs, sgL, dnr, ny, varningar));
        sgs = [];
      };
      const lVand: Lage = { ...l, vand: true };
      for (const { a, rbe: eRbe, vand } of enheter) {
        const lE = vand ? lVand : l;
        if (a.makro !== 't5Sg_3' || lE !== sgL) tomSg();
        sgL = lE;
        switch (a.makro) {
          case 't5Sg_3': {
            const s = lasSg(a);
            if (s) sgs.push(s);
            else varningar.push(`Del ${dnr} t5Sg_3 rad ${a.rad}: hörnen saknas – hoppas över.`);
            break;
          }
          case 't5_Sg_pp': {
            const x = sgPp(a, lE, dnr, ny, varningar);
            if (x) processer.push(x);
            break;
          }
          case 't5FrTa': {
            const x = frTa(a, eRbe, lE, dnr, ny, varningar, fickor);
            if (x) processer.push(x);
            break;
          }
          case 't5Mpl_3': {
            const x = mpl(a, lE, dnr, ny, varningar);
            if (x) processer.push(x);
            break;
          }
        }
      }
      tomSg();
      delar.push({
        nr: dnr,
        designation: `Råämne ${r.index + 1} del ${d.index + 1}`,
        annotation: '',
        grupp: '',
        paket: '',
        material: r.material !== null ? String(r.material) : '',
        timbergrade: '',
        antal: 1,
        langd: l.m.langd,
        hojd: l.by,
        bredd: l.hz,
        uid: [],
        falt: {},
        processer,
        typ: 'part',
        rad: d.anrop[0]?.rad ?? 0,
      });
    }
  }
  for (const [m, n] of okandaMakron) varningar.push(`${m}: ${n} anrop simuleras inte (bara t5Sg_3, t5_Sg_pp, t5FrTa, t5Rbe2 och t5Mpl_3 läses).`);
  if (!p.ramnen.length) varningar.push('MPR:en har inga råämnen (t5Ef_3).');
  return {
    version: `MPR ${p.version ?? '?'}`,
    build: '',
    skala: 3,
    kodning: 'cp1252',
    general: { PROJECTNAME: '' },
    kommentarer: [],
    delar,
    varningar,
    ramnen: p.ramnen.map((r) => r.lx ?? 0).filter((x) => x > 0),
  };
}
