/**
 * Verktygens kinematik i tvillingen: CAM:s gemensamma kinematik (src/job/cam/kinematik.ts verktygslage, samma
 * formler som banorna planeras med) omsatt till tvillingens kroppar i linjens ram (u, y, z) (svep.ts):
 * den skärande kroppen och delarna som inte får vara i trä. Verktygsdata ur VERKTYG (src/job/maskindata.ts = tools.xml).
 *
 * CAM ger i maskinramen [s, y, z] (s = u − U_B526): referenspunkten, NC:ns verktygspunkt (spetsen, för sågen
 * randpunkten), verktygsaxeln (från hållaren mot spetsen) och för sågen klingan (centrum, normal, radie, tjocklek).
 * Formlerna står i src/job/cam/kinematik.ts; i korthet (W = table.ini 589,4 / 886,5 / GEO_BORD_Z):
 *  Såg       vridpunkten Q = [W0 − OffsetX, Y1 − W1 + OffsetY, Z1 − W2 + OffsetZ]; α = C1 + OffsetC(20), γ = A1;
 *            d = (sin α, cos α, 0), normalen n = sin γ·d + cos γ·ẑ; klingans centrum = Q − hVersats·n.
 *  Spindel   vertikalt: spetsen = [s, Y1 − W1, Z2 − W2 + OffsetZ − L], axel −ẑ. Vinkelaggregat: C-axelpunkten
 *            R = [s, Y1 − W1 + OffsetY, Z2 − W2 + OffsetZ], t = (sin Cp, cos Cp, 0), Cp = C2 + OffsetC,
 *            spetsen = R + (hVersats + L)·t.
 *  Underflur y = W1 − OffsetY − Y3, z = W2 − Z3 − OffsetZ (+ L för spetsen på 65/66, axel +ẑ); 62 centrum där, axel ±y.
 *  Markerare spetsen = [s, Y1 − W1 + OffsetY, Z1 − W2 + OffsetZ − L], pennans riktning ur Extras01.
 *
 * Tvillingens tillägg [T] (kropparna CAM inte behöver):
 *  - skärande kropp: cylinder/laxstjärt (Ø, EffectiveLength) från spetsen; skivorna 102/108 och 62 ur CAM:s skiva()
 *    (102/108: centrum R + (hVersats + L/2)·t, normal t; 62: centrum 150 under spetsen, normal längs X; tjocklek L).
 *  - hållare: vertikala verktyg cylinder CollisionRadius från EffectiveLength till CollisionLength; vinkelaggregatens
 *    skaft (Ø från EffectiveLength till L) och aggregathus (lodrät cylinder kring C-axeln, radie CAM:s husRadie() = hVersats − 2, högst 57 för 102/202, från
 *    verktygsaxeln − HUS_UNDER_AXEL (30) upp till spindelnosen) och arm (cylinder radie 30 från C-axeln längs verktygsriktningen ut till verktygets bas); sågens fläns och motor: cylinder kring normalen,
 *    radie L − EffectiveRadius (275 − 201 = 74, sågdjupstabellens A(90°)), CollisionLength lång på vridpunktens sida (+n); pennhuset: smal
 *    cylinder (radie 2) från PENNA_FJADER bakom spetsen, dvs. en penna som trycks in mer än fjädervägen.
 *  - Aggregaten 102/202 och 106/206 har två utgångar (SYSKON): båda roterar.
 */

import type { AxelNamn } from '../core/axel.ts';
import type { Vek3 } from '../job/del.ts';
import { VERKTYG, type Verktyg } from '../job/maskindata.ts';
import { skiva as camSkiva, verktygslage as camVerktygslage } from '../job/cam/kinematik.ts';
import { AGGREGAT_SYSKON, AGGREGATARM_RADIE as ARM, HUS_UNDER_AXEL, husRadie } from '../job/cam/fras.ts';
import { U_B526 } from './geometri.ts';
import { add, mul, type Enhet, type Kropp } from './svep.ts';

/** tools.xml EffectiveRadius för skivorna = största radiella skärdjup [V tools.xml; 108 saknar värdet → EffectiveLength 40 T]. */
export const SKIVDJUP: Readonly<Record<number, number>> = { 20: 201, 21: 201, 62: 55, 102: 91, 108: 40 };
/** Aggregat med två utgångar (wz_db86 MainTool, src/job/verktygstabell.ts); samma tabell som CAM (fras.ts). */
export const SYSKON: Readonly<Record<number, number>> = AGGREGAT_SYSKON;
/** Flex5-aggregatets laxstjärtsfräs (tools.xml 108) och dess flankvinkel [V MPR KP13 = 15, 8_28.MPR rad 339]. */
export const FLEX5 = 108;
export const FLEX5_VINKEL = 15;
/** Markerarens fjäderväg: så djupt får pennan tryckas in innan huset tar i [T]. */
export const PENNA_FJADER = 5;
/** Aggregatets arm från C-axeln ut till verktygets bas (hVersats lång, längs verktygsriktningen) [T]; samma som CAM (fras.ts). */
export const AGGREGATARM_RADIE = ARM;

export interface Verktygslage {
  enhet: Enhet;
  nr: number;
  /** Den skärande kroppen (pennans spets för markerarna) i linjens ram; axeln från spetsen mot spindeln. */
  kropp: Kropp;
  /** Delar som inte får vara i trä: hållare, skaft, aggregathus, fläns och sågmotor, pennhus. */
  hallare: { namn: string; kropp: Kropp }[];
}

const verktygsindex = new Map<number, Verktyg>(VERKTYG.map((v) => [v.nr, v]));
export function verktygsdata(nr: number): Verktyg | undefined {
  return verktygsindex.get(nr);
}

/** Maskinramens punkt [s, y, z] → linjens ram. */
const linje = (p: Vek3): Vek3 => [U_B526 + p[0], p[1], p[2]];
const neg = (a: Vek3): Vek3 => [-a[0], -a[1], -a[2]];

function cylinder(p: Vek3, a: Vek3, radie: number, langd: number): Kropp {
  return { form: { typ: 'cylinder', radie, langd }, p, a };
}

function skarandeKropp(v: Verktyg, spets: Vek3, a: Vek3): Kropp {
  const r = v.diameter / 2;
  if (v.vinkel !== undefined) return { form: { typ: 'laxstjart', radie: r, langd: v.skarlangd, vinkel: v.vinkel }, p: spets, a };
  return cylinder(spets, a, r, v.skarlangd);
}

/**
 * Verktygets läge i linjens ram för axelvärdena `ax` (CAM:s kinematik). Enheten följer verktyget (VERKTYG.enhet):
 * såg (Y1, Z1, C1, A1), spindel (Y1, Z2, C2), underflur (Y3, Z3), markerare (Y1, Z1).
 */
export function verktygslage(v: Verktyg, ax: (a: AxelNamn) => number): Verktygslage {
  const l = camVerktygslage(v, { Y1: ax('Y1'), Z1: ax('Z1'), C1: ax('C1'), A1: ax('A1'), Z2: ax('Z2'), C2: ax('C2'), Y3: ax('Y3'), Z3: ax('Z3') });
  const spets = linje(l.spets);
  const a = neg(l.axel); // spets → spindel
  switch (v.enhet) {
    case 'sag': {
      const k = l.klinga!;
      const c = linje(k.centrum);
      const r = k.radie;
      const kropp: Kropp = { form: { typ: 'skiva', radie: r, tjocklek: k.tjocklek }, p: c, a: k.normal };
      // Radien = verktygslängden 275 (WuPWorks radie) − EffectiveRadius 201 = 74 = sågdjupstabellens A(90°) med 2 mm
      // marginal (kartlaggning/10 §5.4), samma som CAM:s rNav (src/job/cam/sag.ts).
      const motor = cylinder(add(c, mul(k.normal, k.tjocklek / 2)), k.normal, v.langd - (SKIVDJUP[v.nr] ?? v.skarlangd), v.kollLangd);
      return { enhet: 'sag', nr: v.nr, kropp, hallare: [{ namn: 'sågens fläns och motor', kropp: motor }] };
    }
    case 'spindel': {
      if (v.axel === 'ned') {
        const hallare = cylinder(add(spets, mul(a, v.skarlangd)), a, v.kollRadie, Math.max(0, v.kollLangd - v.skarlangd));
        return { enhet: 'spindel', nr: v.nr, kropp: skarandeKropp(v, spets, a), hallare: [{ namn: `hållaren till verktyg ${v.nr}`, kropp: hallare }] };
      }
      const t = l.axel;
      const ref = linje(l.ref);
      const h = v.hVersats ?? 0;
      const hus = cylinder([ref[0], ref[1], ref[2] - HUS_UNDER_AXEL], [0, 0, 1], husRadie(v), -v.offsetZ + HUS_UNDER_AXEL);
      const hallare = [
        { namn: `aggregathuset till verktyg ${v.nr}`, kropp: hus },
        { namn: `aggregatets arm till verktyg ${v.nr}`, kropp: cylinder(ref, t, AGGREGATARM_RADIE, Math.max(1, h)) },
      ];
      if (v.nr === FLEX5) {
        // Flex5 108: laxstjärtsfräs Ø130/15° med spetsen störst (som 107/206), skärlängd EffectiveLength 40; kroppen
        // bakom skärlängden (till L = 45,2) skär inte. CAM:s laxstjärtstapp (cam/fras.ts flex5Tapp) [T: fräsens form
        // ur tools.xml-texten och MPR KP13 = 15 (8_28.MPR rad 339); EffectiveRadius saknas].
        const kropp: Kropp = { form: { typ: 'laxstjart', radie: v.diameter / 2, langd: v.skarlangd, vinkel: FLEX5_VINKEL }, p: spets, a };
        const rBak = v.diameter / 2 - v.skarlangd * Math.tan((FLEX5_VINKEL * Math.PI) / 180);
        hallare.push({ namn: `kroppen till verktyg ${v.nr}`, kropp: cylinder(add(spets, mul(a, v.skarlangd)), a, rBak, Math.max(1, v.langd - v.skarlangd)) });
        return { enhet: 'spindel', nr: v.nr, kropp, hallare };
      }
      if (v.axel === 'skiva') {
        const sk = camSkiva(l);
        const c = linje(sk.centrum);
        const kropp: Kropp = { form: { typ: 'skiva', radie: sk.radie, tjocklek: sk.tjocklek }, p: c, a: sk.normal };
        hallare.push({ namn: `navet till verktyg ${v.nr}`, kropp: cylinder(add(c, mul(sk.normal, -sk.tjocklek / 2)), sk.normal, Math.max(1, sk.radie - (SKIVDJUP[v.nr] ?? v.skarlangd)), sk.tjocklek) });
        return { enhet: 'spindel', nr: v.nr, kropp, hallare };
      }
      hallare.push({ namn: `skaftet till verktyg ${v.nr}`, kropp: cylinder(add(spets, mul(a, v.skarlangd)), a, v.diameter / 2, Math.max(0, v.langd - v.skarlangd)) });
      return { enhet: 'spindel', nr: v.nr, kropp: skarandeKropp(v, spets, a), hallare };
    }
    case 'underflur': {
      if (v.axel === 'skiva') {
        const sk = camSkiva(l);
        const c = linje(sk.centrum);
        const kropp: Kropp = { form: { typ: 'skiva', radie: sk.radie, tjocklek: sk.tjocklek }, p: c, a: sk.normal };
        const nav = cylinder(add(c, mul(sk.normal, -sk.tjocklek / 2 - 20)), sk.normal, sk.radie - (SKIVDJUP[v.nr] ?? v.skarlangd), sk.tjocklek + 40);
        return { enhet: 'underflur', nr: v.nr, kropp, hallare: [{ namn: `navet till underflurverktyg ${v.nr}`, kropp: nav }] };
      }
      const hallare = cylinder(add(spets, mul(a, v.skarlangd)), a, v.kollRadie, Math.max(0, v.langd - v.skarlangd));
      return { enhet: 'underflur', nr: v.nr, kropp: skarandeKropp(v, spets, a), hallare: [{ namn: `hållaren till underflurverktyg ${v.nr}`, kropp: hallare }] };
    }
    case 'markare': {
      // Pennhuset som en smal kropp bakom fjädervägen: en penna som trycks djupare än PENNA_FJADER tar i [T].
      const hus = cylinder(add(spets, mul(a, PENNA_FJADER)), a, 2, Math.max(0, v.langd - PENNA_FJADER));
      return { enhet: 'markare', nr: v.nr, kropp: { form: { typ: 'penna', langd: v.langd }, p: spets, a }, hallare: [{ namn: `pennhuset till markerare ${v.nr}`, kropp: hus }] };
    }
  }
}
