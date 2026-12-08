/**
 * Tappar och hål: 1/2-050 Tenon, 3/4-050 Mortise, 3/4-052 House, 3/4-053 House Mortise, 1/2-055 Dovetail Tenon,
 * 3/4-055 Dovetail Mortise.
 *
 * Tappens ram (BTLSPEC s. 68–69, BTLx s. 49–50): ansatsytan är en kapyta vid P01 (P06/P07 som i 1/2-010, grupp 1 och 3
 * vid balkslut, 2 och 4 vid balkstart). Referenspunkten ligger P02 längs kapkanten från referenskanten [T: figuren
 * ritar P02 längs kanten; samma som vinkelrätt när P06 = 90]. Tappens axel ligger i ansatsytan med vinkeln P08 mot
 * referenssidan, räknat från kapkanten in i delen [T]. Tappen sträcker sig P11 ut från ansatsen, är P12 bred och går
 * från P14 under referenssidan till P15 före motsatta sidan längs axeln.
 * [V WuPWorks ReichertBalkon_2018-10-04_AutoSave.WUP: 1-050 P02 = 70, P11 = 60, P12 = 40, P14 = P15 = 20, P04 = 2 →
 * PZF i e6 med bredden −20…20 och 20…120 längs axeln, rundade ändar; TESTVERBINDUNG_200X_100_UMFAELSUNG_BTL1.WUP:
 * 4-052 → PZF 10…90 × 0…180 r 15, 2-055 → PZF med laxstjärtsprofilen nedan.]
 */

import { kapplan, type Vek3 } from '../del.ts';
import type { Komponent, Konvex, Plan, Processgeometri } from '../komponent.ts';
import { add, cross, dot, halvrum, mul, neg, rad, unit } from './vektor.ts';
import { fel, ficka, fmt, iSidan, inom, kantriktning, prismaLutande, rorDelen, rundadPolygon, runtPrisma, snitt, sp, tillRum, utgang, utanfor, type Ctx } from './gemensam.ts';

/**
 * Laxstjärtens flankvinkel: tappen blir bredare utåt och hålet bredare mot botten [T: WuPEditor.INI [BTLIMPORT]
 * Zapfenwinkel = 15, WuPWorks.ini [BTL-10] ZapfenlochWinkel = 15; WuPEditor skrev hålet med 16 (TESTVERBINDUNG PP α = −16)].
 */
export const LAXSTJART_VINKEL = 15;

/** Hörnradie för P04 = 3 "rounded" (verktygets radie) [T: WuPWorks.ini ErsatzEckradius = 15]. */
export const RUNDAT_HORN = 15;

/** P04 (0 automatic, 1 square, 2 round, 3 rounded, 4 radius P10 – BTLx TenonShapeType) → hörnradie. */
function hornradie(c: Ctx, bredd: number): number {
  const p04 = Math.round(inom(c, 'P04', 0, 4));
  switch (p04) {
    case 1:
      return 0;
    case 3:
      return Math.min(RUNDAT_HORN, bredd / 2);
    case 4:
      return Math.min(inom(c, 'P10', 0, 500), bredd / 2);
    case 0:
      c.anm.push('P04 = 0 (automatic): runda ändar som WuPWorks PZF [T]');
      return bredd / 2;
    default:
      return bredd / 2;
  }
}

interface Ram2 {
  /** Origo (referenspunkten) och axlarna u (tvärs) och v (längs axeln) i ytan; N = ytans normal ut ur delen. */
  O: Vek3;
  u: Vek3;
  v: Vek3;
  N: Vek3;
  /** Axelns längd från referenspunkten till delens yta. */
  Lt: number;
}

/** Ansatsytans ram för tapp (050/055) och ansats (052). */
function ansatsram(c: Ctx, start: boolean, medP08: boolean): Ram2 {
  const p06 = inom(c, 'P06', 1, 179);
  const p07 = inom(c, 'P07', 1, 179);
  const p08 = medP08 ? inom(c, 'P08', 1, 179) : 90;
  const k = kapplan(start ? 2 : 1, { P01: c.p('P01'), P02: 0, P03: 0, P06: p06, P07: p07 }, c.r, c.H, c.W);
  const e = kantriktning(c.r, start, p06);
  let f = unit(cross(k.N, e));
  if (dot(f, c.r.ez) > 0) f = neg(f);
  const O = add(k.R, mul(e, c.p('P02')));
  const v = unit(add(mul(e, Math.cos(rad(p08))), mul(f, Math.sin(rad(p08)))));
  const u = unit(cross(k.N, v));
  const Lt = utgang(O, v, c.del);
  if (!Number.isFinite(Lt)) fel('tappens axel lämnar aldrig delen');
  return { O, u, v, N: k.N, Lt };
}

/** Rektangel med hörnradie i ramen: u ∈ ±b/2, v ∈ [v0, v1]. */
function rektangel(ram: Ram2, b: number, v0: number, v1: number, r: number): Vek3[] {
  if (!(v1 > v0 + 1e-6) || !(b > 0)) fel(`tomt tvärsnitt (bredd ${fmt(b)}, ${fmt(v0)}…${fmt(v1)} längs axeln)`);
  const poly = rundadPolygon(
    [
      [-b / 2, v0],
      [b / 2, v0],
      [b / 2, v1],
      [-b / 2, v1],
    ],
    [r, r, r, r],
  );
  return poly.map((q) => tillRum(ram.O, ram.u, ram.v, q));
}

/**
 * Laxstjärtsprofilen (BTLSPEC s. 78 och 80): toppen vid v0, botten vid v1 med plattningen P09 och två bågar med
 * diametern P12, flankerna lutar P10 mot axeln och smalnar mot botten. P12 = 0: skarpa hörn.
 * [V TESTVERBINDUNG 2-055 P09 = 20, P10 = 2,5, P12 = 25, P15 = 58,1 → PP ±28,15/0, ±22,5/129,4, bågar r 12,5 till ±10/141,9.]
 */
function laxprofil(ram: Ram2, v0: number, v1: number, p09: number, p12: number, p10: number, obegransad: boolean): Vek3[] {
  const r = p12 / 2;
  const t = Math.tan(rad(p10));
  const pts: [number, number][] = [];
  if (obegransad) {
    // P04 = 1: utan rundning, obegränsad nedåt – flankerna fortsätter genom delen.
    const vb = ram.Lt + 1000;
    const half = (v: number): number => p09 / 2 + r + (vb - v) * t;
    pts.push([-half(v0), v0], [-half(vb), vb], [half(vb), vb], [half(v0), v0]);
  } else {
    if (!(v1 > v0 + r)) fel(`laxstjärten får inte plats: ${fmt(v0)}…${fmt(v1)} längs axeln med radien ${fmt(r)}`);
    const cy = v1 - r;
    // Tangentpunkten på högra bågen (normalen (cos a, sin a) med a = P10, v nedåt).
    const ca = Math.cos(rad(p10));
    const sa = Math.sin(rad(p10));
    const T: [number, number] = [p09 / 2 + r * ca, cy + r * sa];
    const halfTop = T[0] + (T[1] - v0) * t;
    pts.push([-halfTop, v0]);
    // Vänster flank ned till tangentpunkten, båge, plattning, båge, höger flank upp.
    const bage = (cx: number, fran: number, till: number): void => {
      if (r <= 1e-9) {
        pts.push([cx, v1]);
        return;
      }
      const steg = Math.max(2, Math.ceil(Math.abs(till - fran) / (2 * Math.acos(1 - 0.05 / r))));
      for (let k = 0; k <= steg; k++) {
        const w = fran + ((till - fran) * k) / steg;
        pts.push([cx + r * Math.cos(w), cy + r * Math.sin(w)]);
      }
    };
    // Vänstra bågen: från vinkeln π − a (flankens tangentpunkt) till π/2 (botten).
    bage(-p09 / 2, Math.PI - rad(p10), Math.PI / 2);
    bage(p09 / 2, Math.PI / 2, rad(p10));
    pts.push([halfTop, v0]);
  }
  // Rensa dubbletter
  const rena: [number, number][] = [];
  for (const q of pts) if (!rena.length || Math.hypot(rena[rena.length - 1][0] - q[0], rena[rena.length - 1][1] - q[1]) > 1e-6) rena.push(q);
  return rena.map((q) => tillRum(ram.O, ram.u, ram.v, q));
}

/** Tapp eller ansats: avverkningen runt tvärsnittet i skivan [0, P11] ut från ansatsen (+ allt bortom om kap). */
function runtTapp(c: Ctx, ram: Ram2, poly: Vek3[], djup: number, kapaBortom: boolean, lutning: number): Processgeometri {
  if (!(djup > 0)) fel('P11 (tapplängd) måste vara > 0');
  const volymer: Konvex[] = runtPrisma(poly, ram.N, 0, djup, lutning).filter((v) => rorDelen(v, c.del));
  const slut = add(ram.O, mul(ram.N, djup));
  if (kapaBortom) volymer.push(halvrum(slut, ram.N));
  const golvIVolymen: Plan = { R: ram.O, N: neg(ram.N) };
  const f = ficka(c, golvIVolymen, [], { oar: [poly], vaggVinkel: lutning || undefined, kalla: `${c.kalla} (runt tappen)` });
  const komponenter: Komponent[] = [];
  if (kapaBortom) komponenter.push(snitt(c, slut, ram.N, undefined, `${c.kalla} (kap vid tappens ände)`));
  if (f) {
    f.djup = djup;
    komponenter.push(f);
  }
  return { komponenter, avverkning: { volymer, cylindrar: [] }, anm: c.anm };
}

/** 1/2-050 Tenon (BTLSPEC s. 68–69): allt bortom ansatsen utom tappen. */
export function tapp050(c: Ctx): Processgeometri {
  if (Math.round(c.p('P05')) !== 0) c.anm.push('P05 = 1 (fasad tapp) – fasen ingår inte i avverkningen [T]');
  const ram = ansatsram(c, c.op.grupp === 2, true);
  const b = inom(c, 'P12', 1, 1000);
  const poly = rektangel(ram, b, c.p('P14'), ram.Lt - c.p('P15'), hornradie(c, b));
  return runtTapp(c, ram, poly, inom(c, 'P11', 1, 1000), true, 0);
}

/** 3/4-052 House (BTLSPEC s. 74–75): som tappen men bara skivan runt ansatsen; resten tar tappen (P09) hand om. */
export function ansats052(c: Ctx): Processgeometri {
  const ram = ansatsram(c, c.op.grupp === 4, true);
  const b = inom(c, 'P12', 1, 1000);
  const poly = rektangel(ram, b, c.p('P14'), ram.Lt - c.p('P15'), hornradie(c, b));
  return runtTapp(c, ram, poly, inom(c, 'P11', 1, 1000), false, 0);
}

/** 1/2-055 Dovetail Tenon (BTLSPEC s. 78–79): laxstjärtsprofilen vid ansatsen, flankerna vidgas utåt. */
export function laxtapp055(c: Ctx): Processgeometri {
  const p12 = inom(c, 'P12', -1000, 1000);
  if (p12 < 0) fel('P12 < 0 (radien bestäms av maskinen) stöds inte');
  const ram = ansatsram(c, c.op.grupp === 2, true);
  const poly = laxprofil(ram, c.p('P14'), ram.Lt - c.p('P15'), inom(c, 'P09', 0, 1000), p12, inom(c, 'P10', 0, 30), Math.round(inom(c, 'P04', 0, 1)) === 1);
  c.anm.push(`laxstjärtens flankvinkel ${LAXSTJART_VINKEL}° (WuPEditor Zapfenwinkel) – tappen vidgas från ansatsen utåt [T]`);
  return runtTapp(c, ram, poly, inom(c, 'P11', 1, 1000), true, LAXSTJART_VINKEL);
}

// ── Hål ──────────────────────────────────────────────────────────────────────

/** Hålets ram i referenssidan: axeln a med P06 mot referenskanten (grupp 4 från +x, grupp 3 från −x) [T]. */
function halram(c: Ctx): Ram2 & { golvDjup: number } {
  const p06 = inom(c, 'P06', -180, 180);
  const p07 = inom(c, 'P07', 1, 179);
  const a = c.op.grupp === 4 ? iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06))) : iSidan(c.r, -Math.cos(rad(p06)), Math.sin(rad(p06)));
  const u = unit(cross(c.r.ez, a));
  const p03 = inom(c, 'P03', 0, 50000);
  const O = sp(c.r, c.p('P01'), c.p('P02'), p03);
  if (Math.abs(p07 - 90) > 0.01) c.anm.push(`P07 = ${fmt(p07)}: strävans fotavtryck P13/sin(P07), väggarna lodräta [T]`);
  return { O, u, v: unit(a), N: c.r.ez, Lt: c.p('P13') / Math.sin(rad(p07)), golvDjup: p03 };
}

function halvolym(c: Ctx, ram: Ram2 & { golvDjup: number }, poly: Vek3[], djup: number, lutning: number, hr: number): Processgeometri {
  if (!(djup > 0)) fel('P11 (håldjup) måste vara > 0');
  // Polygonen ligger på djupet P03; flytta den till golvet P03 + P11 och lägg prismat uppåt.
  const golvPoly = poly.map((q) => add(q, mul(ram.N, -djup)));
  const vol = prismaLutande(golvPoly, ram.N, 0, djup, -lutning);
  if (!rorDelen(vol, c.del)) utanfor('hålet ligger helt utanför delen');
  const golvIdx = vol.plan.findIndex((q) => dot(q.N, ram.N) < -0.999);
  const vaggar = vol.plan.filter((q, i) => i !== golvIdx && dot(q.N, ram.N) < 0.999);
  const f = ficka(c, vol.plan[golvIdx], vaggar, { vaggVinkel: lutning || undefined, hornradie: hr });
  if (f && ram.golvDjup > 0.01) {
    // Hålet börjar P03 under sidan: volymen ovanför tas av en tidigare ficka (053/030), så verktyget skär bara
    // P11 [V TESTVERBINDUNG: TA 4 … −20 (4-053) före PAF 4 … −47 = P03 + P11 (4-055); 09-wupworks-strategier §4].
    f.djup = djup;
    c.anm.push(`P03 = ${fmt(ram.golvDjup)}: hålet går från ${fmt(ram.golvDjup)} till ${fmt(ram.golvDjup + djup)} under sidan – komponentens djup = P11 = ${fmt(djup)}; P03-volymen ovanför ska redan vara borta (053/030)`);
  }
  return { komponenter: f ? [f] : [], avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

/** 3/4-050 Mortise och 3/4-053 House Mortise (BTLSPEC s. 70–71, 76–77). */
export function tapphal050(c: Ctx): Processgeometri {
  for (const k of ['P08', 'P16']) if (Math.abs(inom(c, k, 1, 179) - 90) > 0.01) fel(`${k} = ${fmt(c.p(k))} (sneda hålväggar) stöds inte – bara 90`);
  const ram = halram(c);
  const b = inom(c, 'P12', 0, 1000);
  const hr = hornradie(c, b);
  const poly = rektangel(ram, b, c.p('P14'), ram.Lt - c.p('P15'), hr);
  if (c.op.process === 50) c.anm.push('WuPWorks förstorar tapphålet (050_Zapfenlochvergroesserung = 2, ZapfenlochTiefeOffset = 2) – inte med i avverkningen');
  return halvolym(c, ram, poly, inom(c, 'P11', 0, 1000), 0, hr);
}

/**
 * 3/4-055 Dovetail Mortise (BTLSPEC s. 80–81): laxstjärtsprofilen gäller vid botten (P03 + P11) och smalnar uppåt
 * med flankvinkeln. P05 = 0: förlängd bakåt förbi referenspunkten (flankerna fortsätter ut ur delen).
 * [V TESTVERBINDUNG 4-055 → PAF 4, PP 71,754/0 … 122,5/131,6, KB r 12,5, djup −47 = P03 + P11.]
 */
export function laxtapphal055(c: Ctx): Processgeometri {
  const p12 = inom(c, 'P12', -1000, 1000);
  if (p12 < 0) fel('P12 < 0 (radien bestäms av maskinen) stöds inte');
  if (Math.round(inom(c, 'P05', 0, 1)) === 1) fel('P05 = 1 (ficka i stället för förlängning) stöds inte');
  const ram = halram(c);
  const top = -1000; // förlängningen (P05 = 0) går ut ur delen
  const poly = laxprofil(ram, top, ram.Lt - c.p('P15'), inom(c, 'P09', 0, 1000), p12, inom(c, 'P10', 0, 30), Math.round(inom(c, 'P04', 0, 1)) === 1);
  c.anm.push(`laxstjärtens flankvinkel ${LAXSTJART_VINKEL}° (WuPWorks ZapfenlochWinkel) – hålet vidgas mot botten [T]`);
  if (c.p('P14') > 0.01) c.anm.push('P14 > 0 med förlängning (P05 = 0): förlängningen går ändå ut genom kanten [T]');
  return halvolym(c, ram, poly, inom(c, 'P11', 1, 1000), LAXSTJART_VINKEL, p12 / 2);
}
