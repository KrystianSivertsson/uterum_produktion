/**
 * Urtag och fickor: 3/4-016 Slot, 3/4-017 Front Slot, 3/4-020 Birds Mouth, 1/2-030 Ridge Lap, 3/4-030 Lap Joint,
 * 3/4-032 Notch/Rabbet, 3/4-033, 3/4-034 Seathing Cut, 4-037 Block House Half Lap, 3/4-038 Block House Front.
 */

import { kapplan, type Vek3 } from '../del.ts';
import type { Komponent, Konvex, Plan, Processgeometri } from '../komponent.ts';
import { add, cross, dot, halvrum, mul, neg, rad, sub, unit, vrid } from './vektor.ts';
import { bit, fel, ficka, fmt, iSidan, inom, kantriktning, rorDelen, snitt, sp, utanfor, type Ctx } from './gemensam.ts';

const plan = (R: Vek3, N: Vek3): Plan => ({ R, N: unit(N) });
const fickor = (...k: (Komponent | null)[]): Komponent[] => k.filter((x): x is Komponent => x !== null);

/** Golvet = planet vars normal pekar ut ur volymen nedåt (in i materialet); resten är väggar. */
function golvOchVaggar(vol: Konvex, golvIdx: number): { golv: Plan; vaggar: Plan[] } {
  return { golv: vol.plan[golvIdx], vaggar: vol.plan.filter((_, i) => i !== golvIdx) };
}

// ── 3/4-030 Lap Joint ────────────────────────────────────────────────────────

/**
 * 3/4-030 Lap Joint (BTLSPEC s. 45–48; jamfor-btl-step.mjs rad 132–158, kalibrerat mot hsbCAD).
 * V1 = (P01, P02) på referenssidan, sänkt P03. Väggen genom V1 har kanten P06 mot referenskanten och lutar P07 mot
 * sidan; golvets hörn ligger P11 ortogonalt under V1, golvet är vinkelrätt mot väggen och P12 långt (grupp 4 mot +x,
 * grupp 3 mot −x). P08 vrider golvet tvärs kring golvlinjen vid referenskanten (φ = +P08 i grupp 3, −P08 i grupp 4,
 * jamfor rad 149–155). P04: bit 1/2 = väggen mot −x/+x öppen, bit 3/4 = sidan vid referenskanten/motsatt öppen,
 * bit 5 = golvet öppet, bit 6 = toppen öppen (s. 47–48). Begränsade sidor ligger vid P02 och P02 + P14 parallellt
 * med sidoytorna (P09 = P10 = 0, s. 45).
 * P06 ≠ 90: kanten mäts från −x i grupp 4 och från +x i grupp 3 som i figurerna s. 45–46 [T].
 */
export function urtag030(c: Ctx): Processgeometri {
  const g4 = c.op.grupp === 4;
  const p06 = inom(c, 'P06', 1, 179);
  const p07 = inom(c, 'P07', 1, 179);
  const p08 = inom(c, 'P08', -89, 89);
  const p04 = inom(c, 'P04', 0, 63);
  const p13 = c.p('P13');
  if (p13 > 0.01) fel(`P13 = ${fmt(p13)} (fasvinkel) stöds inte`);
  const p02 = c.p('P02');
  const p03 = c.p('P03');
  const p11 = c.p('P11');
  const p12 = inom(c, 'P12', 1, 99999);
  const p14 = inom(c, 'P14', 0, 50000) || c.r.WRS - p02;
  const R = sp(c.r, c.p('P01'), p02, p03);
  const d = g4 ? c.r.ex : neg(c.r.ex);
  const e = g4 ? iSidan(c.r, -Math.cos(rad(p06)), Math.sin(rad(p06))) : iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06)));
  const dv = unit(sub(d, mul(e, dot(d, e)))); // mot urtaget, vinkelrätt mot väggkanten
  const s7 = Math.sin(rad(p07));
  const c7 = Math.cos(rad(p07));
  const w = unit(sub(mul(dv, -c7), mul(c.r.ez, s7))); // väggen, in i delen
  const C = add(R, mul(w, p11 / s7));
  const u = unit(sub(dv, mul(w, dot(dv, w)))); // golvet, in i urtaget
  let n = neg(w); // från golvet ut mot sidan
  if (Math.abs(p08) > 0.01) n = vrid(n, u, rad(p08) * (g4 ? -1 : 1)); // n cosφ + (u × n) sinφ
  const uMotMinusX = dot(u, c.r.ex) < 0;
  const oppenV1 = uMotMinusX ? bit(p04, 2) : bit(p04, 1);
  const oppenV2 = uMotMinusX ? bit(p04, 1) : bit(p04, 2);
  const pl: Plan[] = [];
  const golvIdx = bit(p04, 5) ? -1 : 0;
  if (golvIdx === 0) pl.push(plan(C, neg(n)));
  if (!oppenV1) pl.push(plan(C, neg(u)));
  if (!oppenV2) pl.push(plan(add(C, mul(u, p12)), u));
  const sidor: Plan[] = [];
  if (!bit(p04, 3)) sidor.push(plan(sp(c.r, 0, p02), neg(c.r.ey)));
  if (!bit(p04, 4)) sidor.push(plan(sp(c.r, 0, p02 + p14), c.r.ey));
  if (sidor.length) {
    const p09 = c.p('P09');
    const p10 = c.p('P10');
    const parallell = (p09 === 0 && p10 === 0) || (Math.abs(p09 - 90) < 0.01 && Math.abs(p10 - (90 - Math.abs(p08))) < 0.01);
    const inne = (p02 > 0.01 && !bit(p04, 3)) || (p02 + p14 < c.r.WRS - 0.01 && !bit(p04, 4));
    if (!parallell && inne) fel(`P09 = ${fmt(p09)}, P10 = ${fmt(p10)} (sneda sidoytor) stöds inte`);
  }
  pl.push(...sidor);
  const toppSluten = !bit(p04, 6) && p03 > 0.01;
  if (toppSluten) pl.push(plan(sp(c.r, 0, 0, p03), c.r.ez));
  const vol: Konvex = { plan: pl };
  if (!rorDelen(vol, c.del)) utanfor('urtaget ligger helt utanför delen');
  let komp: Komponent | null;
  if (toppSluten) {
    // Slutet urtag under ytan (Lignocams "klyka", KLYKA-TEST-2.BTL): fräses från den öppna änden mot väggen V1.
    if (oppenV1) fel('slutet urtag (P03 > 0, bit 6 = 0) utan vägg vid V1 stöds inte');
    const v1 = pl.findIndex((q) => dot(q.N, u) < -0.99);
    komp = ficka(c, pl[v1], pl.filter((_, i) => i !== v1 && dot(pl[i].N, u) < 0.99), { kalla: `${c.kalla} (från änden)` });
    c.anm.push('toppen är sluten (P03 > 0, P04 bit 6 = 0): urtaget fräses från den öppna sidan, inte ovanifrån [T]');
  } else if (golvIdx === 0) {
    const { golv, vaggar } = golvOchVaggar(vol, 0);
    komp = ficka(c, golv, vaggar);
  } else {
    komp = null;
    c.anm.push('golvet är öppet (P04 bit 5): genomgående urtag');
  }
  const komponenter = komp ? [komp] : [snitt(c, C, u, vol)];
  return { komponenter, avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

/**
 * 1/2-030 Ridge Lap, "Blatt trennend" (BTLSPEC s. 42–44): kap vid P01 (kanten P06 mot referenskanten genom
 * referenskanten, P02 = 1: genom motsatta kanten) plus ett halvblad P11 djupt och P12 brett innanför kapet.
 * P12 mäts vinkelrätt mot kapytan [T].
 */
export function nockblad030(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 1, 179);
  const p02 = inom(c, 'P02', 0, 1);
  const p11 = inom(c, 'P11', 1, 50000);
  const p12 = inom(c, 'P12', 1, 50000);
  if (c.p('P13') > 0.01) fel(`P13 = ${fmt(c.p('P13'))} (borrhål i bladet) stöds inte`);
  const k = kapplan(c.op.grupp, { P01: c.p('P01'), P02: Math.round(p02) === 1 ? c.r.WRS : 0, P03: 0, P06: p06, P07: 90 }, c.r, c.H, c.W);
  const blad: Konvex = { plan: [plan(k.R, k.N), plan(sub(k.R, mul(k.N, p12)), neg(k.N)), plan(sp(c.r, 0, 0, p11), neg(c.r.ez))] };
  const g = ficka(c, blad.plan[2], blad.plan.slice(0, 2));
  return {
    komponenter: fickor(snitt(c, k.R, k.N, undefined, `${c.kalla} (kap)`), g),
    avverkning: { volymer: [halvrum(k.R, k.N), blad], cylindrar: [] },
    anm: c.anm,
  };
}

// ── 3/4-032 Notch/Rabbet ─────────────────────────────────────────────────────

/** 3/4-032 Notch/Rabbet (BTLSPEC s. 49–50): rätvinklig ficka P12 × P13 × P11 med P04 som i 030. */
export function fals032(c: Ctx): Processgeometri {
  const p04 = inom(c, 'P04', 0, 63);
  const p11 = inom(c, 'P11', 0, 50000);
  const p12 = inom(c, 'P12', 0, 99999);
  const p13 = inom(c, 'P13', 1, 50000);
  const x0 = c.op.grupp === 4 ? c.p('P01') : c.p('P01') - p12;
  const y0 = c.p('P02');
  const pl: Plan[] = [];
  if (!bit(p04, 5)) pl.push(plan(sp(c.r, 0, 0, p11), neg(c.r.ez)));
  if (!bit(p04, 1)) pl.push(plan(sp(c.r, x0, 0), neg(c.r.ex)));
  if (!bit(p04, 2)) pl.push(plan(sp(c.r, x0 + p12, 0), c.r.ex));
  if (!bit(p04, 3)) pl.push(plan(sp(c.r, 0, y0), neg(c.r.ey)));
  if (!bit(p04, 4)) pl.push(plan(sp(c.r, 0, y0 + p13), c.r.ey));
  const vol: Konvex = { plan: pl };
  if (!rorDelen(vol, c.del)) utanfor('falsen ligger helt utanför delen');
  const k = bit(p04, 5) ? null : ficka(c, pl[0], pl.slice(1));
  return { komponenter: k ? [k] : [snitt(c, sp(c.r, x0, y0), c.r.ex, vol)], avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

// ── 3/4-033 ──────────────────────────────────────────────────────────────────

/**
 * 3/4-033 Block House Half Lap / Stair Riser Dado, hsbCAD "(Open)DiagonalSeatCut" (BTLSPEC s. 51–52;
 * jamfor-btl-step.mjs rad 159–175, variant 4 kalibrerad mot hsbCAD Laghem sidobarlina ↔ sideBeam_11/12.step):
 * punkten mitt i spåret på referenskanten, kanten i riktning cos(P06)·ex + sin(P06)·ey, bredd P13 vinkelrätt mot
 * kanten; djup P11 från referenssidan och P12 från motsatta sidan.
 */
export function diagonalurtag033(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 1, 179);
  const b = inom(c, 'P13', 1, 50000);
  const R = sp(c.r, c.p('P01'), 0);
  const e = iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06)));
  let m = unit(cross(c.r.ez, e));
  if (dot(m, c.r.ex) < 0) m = neg(m);
  const band: Plan[] = [plan(add(R, mul(m, b / 2)), m), plan(sub(R, mul(m, b / 2)), neg(m))];
  const volymer: Konvex[] = [];
  const komponenter: Komponent[] = [];
  const p11 = c.p('P11');
  const p12 = c.p('P12');
  if (p11 > 0.01) {
    const golv = plan(sp(c.r, 0, 0, p11), neg(c.r.ez));
    volymer.push({ plan: [golv, ...band] });
    komponenter.push(...fickor(ficka(c, golv, band, { kalla: `${c.kalla} (P11 från referenssidan)` })));
  }
  if (p12 > 0.01) {
    const golv = plan(sp(c.r, 0, 0, c.r.HRS - p12), c.r.ez);
    volymer.push({ plan: [golv, ...band] });
    komponenter.push(...fickor(ficka(c, golv, band, { kalla: `${c.kalla} (P12 från motsatta sidan)` })));
  }
  if (!volymer.length) fel('P11 = P12 = 0 – inget djup');
  return { komponenter, avverkning: { volymer, cylindrar: [] }, anm: c.anm };
}

/** 3/4-034 Seathing Cut, hsbCAD "SeatCut" (BTLSPEC s. 53–54; jamfor rad 176–180): säte över hela bredden. */
export function sateurtag034(c: Ctx): Processgeometri {
  const p11 = c.p('P11'); // som jamfor: ingen återställning, P11 > HRS går genom delen
  const p12 = inom(c, 'P12', 1, 99999);
  const x0 = c.op.grupp === 4 ? c.p('P01') : c.p('P01') - p12;
  const golv = plan(sp(c.r, 0, 0, p11), neg(c.r.ez));
  const vaggar = [plan(sp(c.r, x0, 0), neg(c.r.ex)), plan(sp(c.r, x0 + p12, 0), c.r.ex)];
  const vol: Konvex = { plan: [golv, ...vaggar] };
  return { komponenter: fickor(ficka(c, golv, vaggar)), avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

// ── 3/4-020 Birds Mouth ──────────────────────────────────────────────────────

/** Kervborrhålets diameter (WuPEditor.INI [BTLIMPORT] Bohrdurchmesser=8, 07 §4.2). */
export const KERVHAL_DIAMETER = 8;

/**
 * 3/4-020 Birds Mouth / Kerve (BTLSPEC s. 35–39). Spetsen (botten av kerven) ligger P11 under (P01, P02) och P12
 * under motsatta änden av spåret, P13 tvärs (0 ⇒ WRS − P02). Yta 1 lutar P07 och yta 2 P08 mot referenssidan, mätta
 * från +x i grupp 4 och från −x i grupp 3 [V WuPWorks Mai__20000_8000__p5_2020-12-04_AutoSave.WUP: 4-020 P01 = 1004,07,
 * P07 = 35, P08 = 125, P11 = 30 → SG vid x = 1046,914 och 983,064]. Det som ligger mellan ytorna ovanför spetsen tas
 * bort. P14/P15 > 0 begränsar mot motstycket (parallellt med yta 1/2). P05 = 1: spikhål Ø8 genom delen från motsatta
 * sidan vid x = P01 ± 10 mitt i spåret [T: Mai-exemplet MP 1014,070, 40, 4, −200].
 * P06 ≠ 90: spetslinjen vrids i sidans plan (från −x i grupp 4, +x i grupp 3) och P07/P08 mäts vinkelrätt mot den [T].
 */
export function karv020(c: Ctx): Processgeometri {
  const g4 = c.op.grupp === 4;
  const s = g4 ? 1 : -1;
  const p06 = inom(c, 'P06', 1, 179);
  const p07 = inom(c, 'P07', 0, 180);
  const p08 = inom(c, 'P08', 0, 180);
  if (!(p08 > p07 && p08 - p07 < 180)) fel(`P07 = ${fmt(p07)} och P08 = ${fmt(p08)} bildar ingen kerv (kräver P07 < P08 < P07 + 180)`);
  const p02 = c.p('P02');
  const b = c.p('P13') || c.r.WRS - p02;
  const p11 = c.p('P11');
  const p12 = c.p('P12');
  const x0 = c.p('P01');
  const rr = g4 ? iSidan(c.r, -Math.cos(rad(p06)), Math.sin(rad(p06))) : iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06)));
  const A0 = sp(c.r, x0, p02, p11);
  const A1 = add(sub(add(A0, mul(rr, b / Math.sin(rad(p06)))), mul(c.r.ez, 0)), mul(neg(c.r.ez), p12 - p11));
  const Ldir = unit(sub(A1, A0));
  let q = unit(cross(rr, c.r.ez));
  if (dot(q, c.r.ex) * s < 0) q = neg(q);
  const f1 = add(mul(q, Math.cos(rad(p07))), mul(c.r.ez, Math.sin(rad(p07))));
  const f2 = add(mul(q, Math.cos(rad(p08))), mul(c.r.ez, Math.sin(rad(p08))));
  const bis = add(f1, f2);
  const ytplan = (f: Vek3): Plan => {
    let n = unit(cross(Ldir, f));
    if (dot(n, bis) > 0) n = neg(n);
    return { R: A0, N: n };
  };
  const y1 = ytplan(f1);
  const y2 = ytplan(f2);
  const pl: Plan[] = [y1, y2];
  // Sidorna: P09 = P10 = 0 ⇒ parallella med sidoytorna (s. 35). Annars motstyckets sida: spåret i sidans plan bildar
  // vinkeln P09 med spetslinjen och ytan lutar P10 mot sidan (P09 = P10 = 90 vid P06 = 90 ⇒ också parallell) – vid
  // referenskanten om P04 bit 3 = 0, vid motsatta sidan om bit 4 = 0, och bara där sidan ligger inne i delen
  // (figurerna s. 36) [T: riktningen på P09 – Herzkerve_100_200.btl].
  const p09 = inom(c, 'P09', 0, 179);
  const p10 = inom(c, 'P10', 0, 179);
  const p04 = inom(c, 'P04', 0, 12);
  const sidplan = (vidRE: boolean): Plan => {
    const y = vidRE ? p02 : p02 + b;
    const utat = vidRE ? neg(c.r.ey) : c.r.ey;
    const fri = vidRE ? bit(p04, 3) : bit(p04, 4);
    if ((p09 === 0 && p10 === 0) || fri) return plan(sp(c.r, 0, y), utat);
    const th = rad(p06 - p09);
    const spar = g4 ? iSidan(c.r, -Math.cos(th), Math.sin(th)) : iSidan(c.r, Math.cos(th), Math.sin(th));
    if (Math.abs(dot(spar, c.r.ey)) > 0.999) fel(`P09 = ${fmt(p09)}: motstyckets sida blir vinkelrät mot balken`);
    let n = unit(cross(spar, c.r.ez));
    if (dot(n, utat) < 0) n = neg(n);
    if (Math.abs(p10 - 90) > 0.01 && p10 > 0) n = vrid(n, unit(spar), rad(90 - p10));
    const punkt = vidRE ? A0 : A1;
    return { R: punkt, N: n };
  };
  pl.push(p02 > 0.01 ? sidplan(true) : plan(sp(c.r, 0, p02), neg(c.r.ey)));
  pl.push(p02 + b < c.r.WRS - 0.01 ? sidplan(false) : plan(sp(c.r, 0, p02 + b), c.r.ey));
  if (!(p09 === 0 && p10 === 0) && (p02 > 0.01 || p02 + b < c.r.WRS - 0.01)) c.anm.push(`P09 = ${fmt(p09)}, P10 = ${fmt(p10)}: sidan mot motstycket inne i delen [T]`);
  const p14 = c.p('P14');
  const p15 = c.p('P15');
  if (p14 > 0.01) pl.push({ R: sub(A0, mul(y1.N, p14)), N: neg(y1.N) });
  if (p15 > 0.01) pl.push({ R: sub(A0, mul(y2.N, p15)), N: neg(y2.N) });
  const vol: Konvex = { plan: pl };
  if (!rorDelen(vol, c.del)) utanfor('kerven ligger helt utanför delen');
  const komponenter: Komponent[] = [snitt(c, A0, neg(y1.N), vol, `${c.kalla} (yta 1, P07)`), snitt(c, A0, neg(y2.N), vol, `${c.kalla} (yta 2, P08)`)];
  const cylindrar = [];
  if (Math.round(c.p('P05')) === 1) {
    const start = sp(c.r, x0 + s * 10, p02 + b / 2, c.r.HRS);
    const cyl = { start, axel: c.r.ez, djup: c.r.HRS, diameter: KERVHAL_DIAMETER };
    cylindrar.push(cyl);
    komponenter.push({ typ: 'borr', cyl, genom: true, kalla: `${c.kalla} (spikhål P05)` });
    c.anm.push('P05 = 1: spikhål Ø8 genom delen från motsatta sidan, 10 mm från spetsen (WuPWorks Mai-exemplet) [T]');
  }
  if (Math.abs(p06 - 90) > 0.01) c.anm.push(`P06 = ${fmt(p06)}: spetslinjen vriden i sidans plan, P07/P08 vinkelrätt mot den [T]`);
  return { komponenter, avverkning: { volymer: [vol], cylindrar }, anm: c.anm };
}

// ── 3/4-016 Slot, 3/4-017 Front Slot ─────────────────────────────────────────

/**
 * 3/4-016 Slot (BTLSPEC s. 29–32), bara rektangulärt spår (P08 = P09 = 90, P10 = P14 = P15 = 0, P03 = 0): ett
 * P13 tjockt spår i ett plan genom kanten (P06 mot referenskanten) som lutar P07, P12 långt och P11 djupt
 * (vinkelrätt mot sidan). Tjockleken läggs på vänster sida om kanten sett från referenssidan [T].
 */
export function slits016(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', -90, 90);
  const p07 = inom(c, 'P07', 1, 179);
  inom(c, 'P08', 1, 179);
  const p09 = inom(c, 'P09', 1, 179);
  inom(c, 'P10', 1 - p09, 179 - p09);
  const p13 = inom(c, 'P13', 1, 50000);
  const p11 = inom(c, 'P11', 1, 50000);
  const p12 = inom(c, 'P12', 1, 99999);
  const p04 = inom(c, 'P04', 0, 63);
  if (c.p('P03') > 0.01) fel('P03 > 0 (spår i ändytan) stöds inte');
  for (const [k, v] of [['P08', 90], ['P09', 90], ['P10', 0], ['P14', 0], ['P15', 0]] as const)
    if (Math.abs(c.p(k) - v) > 0.01) fel(`${k} = ${fmt(c.p(k))} stöds inte – bara rektangulärt spår (${k} = ${v})`);
  const RP = sp(c.r, c.p('P01'), c.p('P02'));
  const e = c.op.grupp === 4 ? iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06))) : iSidan(c.r, -Math.cos(rad(p06)), Math.sin(rad(p06)));
  const m = unit(cross(c.r.ez, e));
  const gdir = unit(add(mul(c.r.ez, -Math.sin(rad(p07))), mul(m, Math.cos(rad(p07)))));
  let nf = unit(cross(gdir, e));
  if (dot(nf, m) < 0) nf = neg(nf);
  const pl: Plan[] = [];
  if (!bit(p04, 5)) pl.push({ R: add(RP, mul(gdir, p11 / Math.sin(rad(p07)))), N: gdir });
  if (!bit(p04, 1)) pl.push({ R: RP, N: neg(e) });
  if (!bit(p04, 2)) pl.push({ R: add(RP, mul(e, p12)), N: e });
  if (!bit(p04, 3)) pl.push({ R: RP, N: neg(nf) });
  if (!bit(p04, 4)) pl.push({ R: add(RP, mul(nf, p13)), N: nf });
  const vol: Konvex = { plan: pl };
  if (!rorDelen(vol, c.del)) utanfor('spåret ligger helt utanför delen');
  const k = bit(p04, 5) ? null : ficka(c, pl[0], pl.slice(1));
  c.anm.push('spårets tjocklek på vänster sida om kanten [T]');
  return { komponenter: k ? [k] : [snitt(c, RP, nf, vol)], avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

/**
 * 3/4-017 Front Slot (BTLSPEC s. 33–34): spår i en ändyta (kapyta vid P01 med P06/P07 som i 010; grupp 4 vid
 * balkstart, grupp 3 vid balkslut). Mitt i spåret = referenspunkten (P02 från referenskanten, P03 från sidan),
 * längden P12 längs spårets axel (P08 mot referenssidan i ändytan), bredden P13, djupet P11 in i delen.
 * P04 bit 1/2 = ändarna öppna, bit 3/4 = långsidorna öppna. Bit 5 (botten) tolkas inte: konfiguratorns maskinkörda
 * klyka har P04 = 50 och djupet P11 [T: hsbBtlExporter.js rad 68–89, Krystian 2026-08-26].
 */
export function andslits017(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 1, 179);
  const p07 = inom(c, 'P07', 1, 179);
  const p08 = inom(c, 'P08', 0, 360);
  const p04 = inom(c, 'P04', 0, 63);
  const p11 = c.p('P11');
  const p12 = c.p('P12');
  const p13 = c.p('P13');
  const start = c.op.grupp === 4;
  const k = kapplan(start ? 2 : 1, { P01: c.p('P01'), P02: c.p('P02'), P03: c.p('P03'), P06: p06, P07: p07 }, c.r, c.H, c.W);
  const RP = k.R;
  const N = k.N; // ut ur delen genom ändytan
  const e = kantriktning(c.r, start, p06);
  let f = unit(cross(N, e));
  if (dot(f, c.r.ez) > 0) f = neg(f);
  const a = add(mul(e, Math.cos(rad(p08))), mul(f, Math.sin(rad(p08))));
  const w = unit(cross(N, a));
  const golv: Plan = { R: sub(RP, mul(N, p11)), N: neg(N) };
  const vaggar: Plan[] = [];
  if (!bit(p04, 1)) vaggar.push({ R: sub(RP, mul(a, p12 / 2)), N: neg(a) });
  if (!bit(p04, 2)) vaggar.push({ R: add(RP, mul(a, p12 / 2)), N: a });
  if (!bit(p04, 3)) vaggar.push({ R: sub(RP, mul(w, p13 / 2)), N: neg(w) });
  if (!bit(p04, 4)) vaggar.push({ R: add(RP, mul(w, p13 / 2)), N: w });
  if (bit(p04, 5)) c.anm.push('P04 bit 5 (öppen botten) tolkas inte – djupet P11 gäller (konfiguratorns maskinkörda klyka) [T]');
  const vol: Konvex = { plan: [golv, ...vaggar] };
  if (!rorDelen(vol, c.del)) utanfor('spåret ligger helt utanför delen');
  return { komponenter: fickor(ficka(c, golv, vaggar)), avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

// ── 4-037 Block House Half Lap, 3/4-038 Block House Front ───────────────────

/**
 * 4-037 Block House Half Lap (BTLSPEC s. 59–61), symmetriskt (P04 = 0) utan bågar (P19 = 0): fyra urtag centrerade
 * kring P01 – blad 1 på referenssidan (djup P08, längd P09), blad 2 på motsatta sidan (P10, P11), blad 3 i sidoytan
 * vid referenskanten (djup P12 in från kanten, längd P13) och blad 4 i motsatta sidoytan (P14, P15). Blad 3 och 4
 * går från referenssidan ned till P03 (0 ⇒ HRS). Blad 1 och 2 går över hela bredden.
 */
export function knuturtag037(c: Ctx): Processgeometri {
  if (Math.round(c.p('P04')) !== 0) fel(`P04 = ${fmt(c.p('P04'))} (förskjutna blad) stöds inte – bara symmetriskt (0)`);
  if (Math.round(c.p('P05')) !== 0) fel('P05 = 1 (hål för droppstång, maskinens val) stöds inte');
  if (Math.round(c.p('P19')) !== 0) fel(`P19 = ${fmt(c.p('P19'))} (bågar) stöds inte`);
  const x = c.p('P01');
  const h3 = c.p('P03') || c.r.HRS;
  const W = c.r.WRS;
  const H = c.r.HRS;
  const langd = (l: number): Plan[] => [plan(sp(c.r, x - l / 2, 0), neg(c.r.ex)), plan(sp(c.r, x + l / 2, 0), c.r.ex)];
  const volymer: Konvex[] = [];
  const komponenter: Komponent[] = [];
  const blad = (namn: string, djup: number, l: number, golv: Plan, ovriga: Plan[]): void => {
    if (!(djup > 0.01 && l > 0.01)) return;
    const vaggar = [...langd(l), ...ovriga];
    volymer.push({ plan: [golv, ...vaggar] });
    komponenter.push(...fickor(ficka(c, golv, vaggar, { kalla: `${c.kalla} (${namn})` })));
  };
  blad('blad 1', c.p('P08'), c.p('P09'), plan(sp(c.r, 0, 0, c.p('P08')), neg(c.r.ez)), []);
  blad('blad 2', c.p('P10'), c.p('P11'), plan(sp(c.r, 0, 0, H - c.p('P10')), c.r.ez), []);
  const nedTill = h3 < H - 0.01 ? [plan(sp(c.r, 0, 0, h3), neg(c.r.ez))] : [];
  blad('blad 3', c.p('P12'), c.p('P13'), plan(sp(c.r, 0, c.p('P12')), c.r.ey), nedTill);
  blad('blad 4', c.p('P14'), c.p('P15'), plan(sp(c.r, 0, W - c.p('P14')), neg(c.r.ey)), nedTill);
  if (!volymer.length) fel('alla blad har djup eller längd 0');
  return { komponenter, avverkning: { volymer, cylindrar: [] }, anm: c.anm };
}

/**
 * 3/4-038 Block House Front, "Schloss" (BTLSPEC s. 62–63), P06 = 90: ett blad från ändytan vid P01 (grupp 4 mot +x,
 * grupp 3 mot −x) P15 långt. Golvet går genom djupen P11 (vid referenspunkten = ändytan ∩ referenskanten), P12
 * (ändytan vid motsatta kanten) och P13 (referenskanten vid väggen P15 in). P04 = 1: samma blad speglat från
 * motsatta sidan [T].
 */
export function knutande038(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 1, 179);
  if (Math.abs(p06 - 90) > 0.01) fel(`P06 = ${fmt(p06)} (sned ändyta) stöds inte – bara 90`);
  const p04 = inom(c, 'P04', 0, 1);
  const s = c.op.grupp === 4 ? 1 : -1;
  const x0 = c.p('P01');
  const l = c.p('P15');
  const W = c.r.WRS;
  const H = c.r.HRS;
  const volymer: Konvex[] = [];
  const komponenter: Komponent[] = [];
  const blad = (spegel: boolean): void => {
    const d = (dj: number): number => (spegel ? H - dj : dj);
    const A = sp(c.r, x0, 0, d(c.p('P11')));
    const B = sp(c.r, x0, W, d(c.p('P12')));
    const C = sp(c.r, x0 + s * l, 0, d(c.p('P13')));
    let n = unit(cross(sub(B, A), sub(C, A)));
    // Golvets normal ut ur volymen: bort från sidan som bladet tas från.
    const ut = spegel ? c.r.ez : neg(c.r.ez);
    if (dot(n, ut) < 0) n = neg(n);
    const golv: Plan = { R: A, N: n };
    const vaggar: Plan[] = [plan(sp(c.r, x0, 0), mul(c.r.ex, -s)), plan(sp(c.r, x0 + s * l, 0), mul(c.r.ex, s))];
    volymer.push({ plan: [golv, ...vaggar] });
    komponenter.push(...fickor(ficka(c, golv, vaggar, { kalla: `${c.kalla}${spegel ? ' (motsatta sidan)' : ''}` })));
  };
  blad(false);
  if (Math.round(p04) === 1) {
    blad(true);
    c.anm.push('P04 = 1: bladet speglat från motsatta sidan med samma djup [T]');
  }
  return { komponenter, avverkning: { volymer, cylindrar: [] }, anm: c.anm };
}
