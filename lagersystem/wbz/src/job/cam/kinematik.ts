/**
 * Gemensam kinematik för CAM (src/job/cam/) och tvillingen (src/twin/): var verktyget står för givna axelvärden
 * (framåt) och vilka axelvärden som ställer verktyget på en given punkt (bakåt). Samma formler på båda sidor, så
 * att det CAM planerar och det tvillingen skär är samma sak.
 *
 * ── RAMAR ────────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Maskinram (fast i maskinen), Vek3 [s, y, z], mm:
 *   s  linjeläge förbi mätljustastern B526, positivt i flödesriktningen (mot 710). Samma nolla som plan.ts u: står
 *      balkens framkant u mm förbi B526 ligger råämnespunkten xr på s = u − xr. Tvillingens linjekoordinat
 *      (src/twin/geometri.ts) = U_B526 + s.
 *   y  från nollkanten (anslaget, balkens baksida) mot framsidan. Balken upptar y ∈ [0, bredd]; y = bredd − y′ där
 *      y′ är del.ts tillMaskin-värdet (från framsidan). Större Y1 = längre fram (box #2 "Maschinenbett vorne" vid
 *      Y1 ≥ 1180, 02 §4.2).
 *   z  över bädden. Balken upptar z ∈ [0, hojd] (z = del.ts z′).
 *
 * Programram (NC:ns ram, MPR/KP-värdena, 07 §5.4), Vek3 [xr, y, z]: xr = råämnets X = ANSKARNING + BTL-x (ökar bakåt i
 * balken, mot X1), y och z som maskinramen. Punkt: s = u − xr. Riktning: (dx, dy, dz)prog = (−ds, dy, dz)maskin.
 * NC:ns vinklar (C, α) är definierade i programramen: verktygsriktningen vid C = 0 är +y, vid C = −90 +xr, vid C = 90
 * −xr och vid C = 180 −y, alltså (−sin C, cos C) i (xr, y) och (sin C, cos C) i (s, y) [V t5FrTah N0016–N0103:
 * spri 2 "von hinten" P44 = 0 med verktyget på y < 0, spri 4 "von vorne" P44 = 180 på y > by, spri 5 "Stirn vorne"
 * P44 = −90 på xr < KP5, spri 6 "Heckseite" P44 = 90 på xr > KP5].
 *
 * ── AXLAR OCH VERKTYGSOFFSET ────────────────────────────────────────────────────────────────────────────────
 *
 * Grundsambandet (ISG, nollpunkt W ur cnc\table.ini anslag 1: X 589,4 / Y 886,5 / Z 0, verktygsoffset V = tools.xml
 * OffsetX/Y/Z/C):   axel = program + W − Offset  (+ verktygslängden L längs NC:ns Z för längdkompenserade verktyg)
 *   X:  verktygets referenslinje ligger på s = W[0] − OffsetX = geoD() (maskindata.ts; t5Rt_3 N0359/N0402) [T: tecknet].
 *   Y:  y(ref) = Y1 − W[1] + OffsetY. Tecknet är tvingat: med +OffsetY når sågen (570,85) inte förbi balkens framsida
 *       inom Y1 −195…1545 [T: härlett ur räckvidden, samma som y1For() i banor.ts och tvillingens SAG_OFFSET_Y].
 *   Z:  z(ref) = Z − W[2] + OffsetZ [V t5FrTah N0497–N0498 MIN/MAX_PUNKT_Z = W[2] ± SWE.Z + V[2]; N0032 "Z = KP7 − WZL"
 *       ger vinkelaggregatets verktygsaxel 189,966 under Z2]. Markerarna stöder tecknet: OffsetZ + L = 582 + 65 = 647 mm
 *       ≈ hubben 650 mm som box #3 lägger till när enheten är nere (02 §4.2) – utan OffsetZ skulle Z1 hamna under
 *       −SWE (166,9) för varje balk lägre än 105 mm.
 *   C:  Cprog = Caxel + OffsetC [V t5SgVEKTOR_3 N0112 "P1200 = V.A.ABS.C + V.G.WZ_AKT.V.C (aktueller Winkel +
 *       Werkzeugversatz)"; T: att V.C = tools.xml OffsetC]. Sågen: tvärsnitt (α = 90) ger C1 = 270,019 ≡ 90 (mod 180),
 *       vilket stämmer med PLC:ns C/A-regel "C1M ∈ 90°/270°/… ±2°" för X2-zonen och kollisionsavståndet 105 mm vid
 *       C1M = 90 (02 §2.5, §4.3).
 *
 * ── ENHETERNA ────────────────────────────────────────────────────────────────────────────────────────────────
 *
 * Såg 20/21 (Y1/Z1/C1/A1), t5SG_Vektorwerte_3 N0059–N0070 (spri 1):
 *   Q = vridpunkten (sågens C-axel) = [s(Q), Y1 − W1 + OffsetY, Z1 − W2 + OffsetZ]  (Q är det NC:n positionerar).
 *   α = C1 + OffsetC (programram), γ = A1 (0 = liggande klinga, 90 = stående; t5SgVEKTOR_3 A = KP[29]).
 *   d = (sin α, cos α, 0) i maskinram = (−sin α, cos α) i programram (snittlinjens normal i planet, N0068–N0069).
 *   n = sin γ·d + cos γ·ẑ  klingans normal (n_z ≥ 0);  e = cos γ·d − sin γ·ẑ  klingans "ned" i dess plan.
 *   Klingans mittplan: centrum M = Q − H·n (H = hVersats 107,55, N0065 HORI_VERS = WZ_INFO[17] + WZ_INFO[53]/2 [T: WZ_INFO[53] = 0]).
 *   NC:ns programmerade randpunkt P = Q + L·e − H·n (L = 275, N0066–N0070: korrektionen + längdkompenseringen i Z).
 *   Klingan Ø555 (radie 277,5 = GEO_SAG_RADIE) når alltså 2,5 mm förbi P [T: L 275 mot radien 277,5]. Tjocklek = kerf 5,4.
 *   Verktyg 21 (längdsnitt) är samma klinga; den fysiska geometrin räknas alltid med verktyg 20:s OffsetC [T].
 *
 * Spindeln BE3 (Y1/Z2/C2):
 *   Vertikala verktyg (104/105/107/110–113, axel 'ned'): spetsen = [s, Y1 − W1 + OffsetY, Z2 − W2 + OffsetZ − L], axel −ẑ.
 *   Vinkelaggregat (102/202 plats 2, 106/206 plats 5, Flex5 108): C-axelpunkten på verktygsaxelns höjd
 *   R = [s, Y1 − W1 + OffsetY, Z2 − W2 + OffsetZ], riktningen t = (sin Cp, cos Cp, 0) med Cp = C2 + OffsetC och spetsen
 *   R + (hVersats + L)·t [V t5FrTah N0025/N0048/N0078/N0103: anfart "0 − WERKZEUGLAENGE − WZ_INFO[17] − DIST_XY"].
 *   102/202 och 106/206 är samma aggregat (samma OffsetZ, OffsetC skiljer 180°): vid samma C2 pekar de åt motsatt håll.
 *   Flex5 108: A-axeln (via C2 och bult) är inte modellerad; behandlas som vågrät [T].
 *
 * Underfluren 122 (Y3/Z3), kanal 2: arbetar i ramen vriden 180° kring X [V t5FrPP N0023–N0026 "Beim Unterfluraggregat
 * die Y-Werte negieren"; t5FrvPP N0111/N0184 "Z = 0 + DIST_Z/2" = 7,5 mm UNDER balken, P71 = 0]:
 *   65/66 (axel 'upp'): spetsen = [s, W1 − OffsetY − Y3, W2 − Z3 − OffsetZ + L], axel +ẑ. För 65: y = 437,5 − Y3,
 *   z = 141,5 − Z3. Det ger parkeringen Z3 = 157 → spetsen 15,5 mm under balken och Z3 = 5 → 136,5 mm upp, och
 *   box #23 (Abdeckblech, Y3 1000…1760 och Z3 < 100) = enheten uppe bakom balken [T: tecken och nollpunkter].
 *   62 (skiva Ø300 × 50): spetsen = skivans överkant (NC:ns verktygspunkt, längdkompenserad som 65)
 *   = [s, W1 − OffsetY − Y3, W2 − Z3 − OffsetZ + L] = z 64 − Z3, axel +ẑ; skivans centrum 150 under spetsen och
 *   rotationsaxeln längs X (skiva()). Det ger parkeringen Z3 = 157 → överkanten 93 mm under balken och största
 *   djupet 59 mm vid Z3 = 5 (≈ EffectiveRadius 55) [T: tecken; axeln längs X härledd ur att WuPWorks kör 62 bara
 *   med l = by, 36 av 36 anrop (09 §6), dvs. skivan går tvärs balken].
 *
 * Markerarna 151 (Y1/Z1, enheten nere med M301): spetsen = [s, Y1 − W1 + OffsetY, Z1 − W2 + OffsetZ − L],
 *   pennans riktning ur tools.xml Extras01: 31 (0°) −ẑ ovanifrån, 32 (270°) −y mot framsidan, 34 (90°) +y mot baksidan,
 *   33 (180°, inte i bruk) +ẑ. Kontroll: Y1 < 470 för "ab" (02 §10) räcker för 31 till y < 582, 32 till y < 519 och
 *   34 når baksidan y = 0 vid Y1 = −173,5 (> −SWE −195,1).
 */

import type { Del, Vek3 } from '../del.ts';
import { btlSidaFor, sidram } from '../del.ts';
import { param } from '../../model/parametrar.ts';
import { swe, verktyg, type Verktyg } from '../maskindata.ts';

export type Axelnamn = 'Y1' | 'Z1' | 'C1' | 'A1' | 'Z2' | 'C2' | 'Y3' | 'Z3';
/** Axelvärden (mm/°) som enheterna använder. X saknas: den flyttar balken, inte verktyget. */
export type Axelvarden = Partial<Record<Axelnamn, number>>;

const rad = (g: number): number => (g * Math.PI) / 180;
const grad = (r: number): number => (r * 180) / Math.PI;
const add = (a: Vek3, b: Vek3): Vek3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vek3, k: number): Vek3 => [a[0] * k, a[1] * k, a[2] * k];

function krav(ax: Axelvarden, a: Axelnamn): number {
  const v = ax[a];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`kinematik: axeln ${a} saknas`);
  return v;
}

// ── Ramar ────────────────────────────────────────────────────────────────────────────────────────────────

/** Programram → maskinram för en punkt, när balkens framkant står u mm förbi B526. */
export function programTillMaskin(p: Vek3, u: number): Vek3 {
  return [u - p[0], p[1], p[2]];
}

/** Maskinram → programram för en punkt. */
export function maskinTillProgram(p: Vek3, u: number): Vek3 {
  return [u - p[0], p[1], p[2]];
}

/** Riktning programram ↔ maskinram (samma operation åt båda hållen: X-komponenten byter tecken). */
export function vandX(v: Vek3): Vek3 {
  return [-v[0], v[1], v[2]];
}

/** Punkt i delens BTL-ram → programram (xr, y från nollkanten, z över bädden) i delens orientering. */
export function delTillProgram(p: Vek3, del: Del): Vek3 {
  const { a, b, ya, zb } = tvarbas(del);
  return [param('ANSKARNING') + p[0], del.bredd - (a[1] * p[1] + a[2] * p[2] - ya), b[1] * p[1] + b[2] * p[2] - zb];
}

/** Riktning i delens BTL-ram → programram. */
export function riktningDelTillProgram(v: Vek3, del: Del): Vek3 {
  const { a, b } = tvarbas(del);
  return [v[0], -(a[1] * v[1] + a[2] * v[2]), b[1] * v[1] + b[2] * v[2]];
}

/** Programram → delens BTL-ram (inversen av delTillProgram). */
export function programTillDel(q: Vek3, del: Del): Vek3 {
  const { a, b, ya, zb } = tvarbas(del);
  const ap = del.bredd - q[1] + ya; // a·p
  const bp = q[2] + zb; // b·p
  return [q[0] - param('ANSKARNING'), ap * a[1] + bp * b[1], ap * a[2] + bp * b[2]];
}

/** Riktning programram → delens BTL-ram. */
export function riktningProgramTillDel(w: Vek3, del: Del): Vek3 {
  const { a, b } = tvarbas(del);
  const ap = -w[1];
  const bp = w[2];
  return [w[0], ap * a[1] + bp * b[1], ap * a[2] + bp * b[2]];
}

/** a = inåtnormalen för framsidan (y′ = a·(p − O_fram)), b = inåtnormalen för undersidan (z′ = b·(p − O_under)). */
function tvarbas(del: Del): { a: Vek3; b: Vek3; ya: number; zb: number } {
  const fram = sidram(btlSidaFor('fram', del.orientering), del.btlHojd, del.btlBredd);
  const under = sidram(btlSidaFor('under', del.orientering), del.btlHojd, del.btlBredd);
  const a = mul(fram.ez, -1);
  const b = mul(under.ez, -1);
  return { a, b, ya: a[1] * fram.O[1] + a[2] * fram.O[2], zb: b[1] * under.O[1] + b[2] * under.O[2] };
}

// ── Verktygets referenslinje och vinklar ─────────────────────────────────────────────────────────────────

/** s för verktygets referenslinje (sågens C-axel, spindelns centrum, pennan, underflurens spindel) = W[0] − OffsetX. */
export function linjeS(v: Verktyg): number {
  return param('GEO_NP_X') - v.offsetX;
}

/** Verktyget vars OffsetC ger klingans fysiska läge (samma klinga för 20 och 21) [T]. */
function cOffset(v: Verktyg): number {
  return v.enhet === 'sag' ? verktyg(20).offsetC : v.offsetC;
}

/** NC:ns programvinkel (C i programramen, α för sågen) ur axelvärdet: Cprog = Caxel + OffsetC. */
export function programVinkel(v: Verktyg, cAxel: number): number {
  return cAxel + cOffset(v);
}

/** Axelvärdet för programvinkeln, flyttat med hela varv så nära `nara` som möjligt inom ±SWE. */
export function axelVinkel(v: Verktyg, cProg: number, nara = 0): number {
  const axel = v.enhet === 'sag' ? 'C1' : 'C2';
  const g = swe(axel);
  let c = cProg - cOffset(v);
  c += 360 * Math.round((nara - c) / 360);
  while (c > g.plus) c -= 360;
  while (c < g.minus) c += 360;
  return c;
}

/** Riktningen (sin C, cos C, 0) i maskinram för programvinkeln C. */
export function riktningC(cProg: number): Vek3 {
  return [Math.sin(rad(cProg)), Math.cos(rad(cProg)), 0];
}

/** Programvinkeln C för en vågrät riktning i maskinram (inversen av riktningC). */
export function vinkelFor(rMaskin: Vek3): number {
  return grad(Math.atan2(rMaskin[0], rMaskin[1]));
}

// ── Framåt: axelvärden → verktygets läge (maskinram) ─────────────────────────────────────────────────────

export interface Klinga {
  /** Mittplanets centrum. */
  centrum: Vek3;
  /** Normal n (n_z ≥ 0), pekar från vridpunkten Q:s motsatta sida mot Q (Q = centrum + H·n). */
  normal: Vek3;
  /** Klingans "ned" e i dess plan (mot NC:ns randpunkt P). */
  ned: Vek3;
  radie: number;
  tjocklek: number;
  /** α (programramen) och γ = A1 i grader. */
  alfa: number;
  gamma: number;
}

export interface Verktygslage {
  verktyg: Verktyg;
  /** Referenspunkten: sågens vridpunkt Q, vinkelaggregatets C-axel på verktygsaxelns höjd, annars spindelnosen/hållaren (spetsen − L·axel). */
  ref: Vek3;
  /** NC:ns verktygspunkt: spetsen (borr, fräs, penna, vinkelaggregat), för sågen randpunkten P. */
  spets: Vek3;
  /** Verktygsaxelns riktning från hållaren mot spetsen (enhetsvektor); för sågen klingans normal n. */
  axel: Vek3;
  klinga?: Klinga;
}

/** Var verktyget `v` står för axelvärdena `ax` (maskinram). Kastar om en axel som behövs saknas. */
export function verktygslage(v: Verktyg, ax: Axelvarden): Verktygslage {
  const s = linjeS(v);
  const w1 = param('GEO_NP_Y');
  const w2 = param('GEO_BORD_Z');
  switch (v.enhet) {
    case 'sag': {
      const Q: Vek3 = [s, krav(ax, 'Y1') - w1 + v.offsetY, krav(ax, 'Z1') - w2 + v.offsetZ];
      const alfa = programVinkel(v, krav(ax, 'C1'));
      const gamma = krav(ax, 'A1');
      const d = riktningC(alfa);
      const sg = Math.sin(rad(gamma));
      const cg = Math.cos(rad(gamma));
      const n: Vek3 = [sg * d[0], sg * d[1], cg];
      const e: Vek3 = [cg * d[0], cg * d[1], -sg];
      const H = v.hVersats ?? 0;
      const centrum = add(Q, mul(n, -H));
      const P = add(centrum, mul(e, v.langd));
      return { verktyg: v, ref: Q, spets: P, axel: n, klinga: { centrum, normal: n, ned: e, radie: param('GEO_SAG_RADIE'), tjocklek: param('SAG_KERF'), alfa, gamma } };
    }
    case 'spindel': {
      const y = krav(ax, 'Y1') - w1 + v.offsetY;
      const zRef = krav(ax, 'Z2') - w2 + v.offsetZ;
      if (v.axel === 'ned') {
        const spets: Vek3 = [s, y, zRef - v.langd];
        return { verktyg: v, ref: [s, y, zRef], spets, axel: [0, 0, -1] };
      }
      const t = riktningC(programVinkel(v, krav(ax, 'C2')));
      const ref: Vek3 = [s, y, zRef];
      return { verktyg: v, ref, spets: add(ref, mul(t, (v.hVersats ?? 0) + v.langd)), axel: t };
    }
    case 'markare': {
      const spets: Vek3 = [s, krav(ax, 'Y1') - w1 + v.offsetY, krav(ax, 'Z1') - w2 + v.offsetZ - v.langd];
      const axel = pennriktning(v);
      return { verktyg: v, ref: add(spets, mul(axel, -v.langd)), spets, axel };
    }
    case 'underflur': {
      const y = w1 - v.offsetY - krav(ax, 'Y3');
      const zRef = w2 - krav(ax, 'Z3') - v.offsetZ;
      return { verktyg: v, ref: [s, y, zRef], spets: [s, y, zRef + v.langd], axel: [0, 0, 1] };
    }
  }
}

/** Markerarens pennriktning ur tools.xml Extras01 (0 = ovanifrån, 270 = framifrån, 90 = bakifrån, 180 = underifrån). */
export function pennriktning(v: Verktyg): Vek3 {
  switch (v.markerarVinkel) {
    case 270:
      return [0, -1, 0];
    case 90:
      return [0, 1, 0];
    case 180:
      return [0, 0, 1];
    default:
      return [0, 0, -1];
  }
}

// ── Bakåt: mål i programramen → axelvärden ───────────────────────────────────────────────────────────────

/** Axelvärden plus råämnets X som ska stå vid verktygets referenslinje (xMal(xrRef) i banbyggarna). */
export interface Axelmal {
  ax: Axelvarden;
  xrRef: number;
}

/**
 * Sågen: klingans mittplan med centrum `centrum` och normalen `normal` (programram). Normalen vänds så att n_z ≥ 0.
 * `ned` (programram) behövs bara för liggande klinga (γ = 0), där α annars är obestämd. `cNara` = önskat C1-läge.
 */
export function sagAxlar(v: Verktyg, mal: { centrum: Vek3; normal: Vek3; ned?: Vek3; cNara?: number }): Axelmal & { alfa: number; gamma: number } {
  let n = vandX(mal.normal);
  // Bara en verklig nedåtkomponent vänder normalen: ett avrundningsfel (−6e−17 i ett rakt kap) vände förut klingan så
  // att motorn hamnade på delens sida i stället för spillets (slutkapet i Testverbindung, X 215 mm fel).
  if (n[2] < -1e-9) n = mul(n, -1);
  const sg = Math.hypot(n[0], n[1]);
  const gamma = grad(Math.atan2(sg, n[2]));
  let alfa: number;
  if (sg > 1e-9) alfa = vinkelFor([n[0] / sg, n[1] / sg, 0]);
  else {
    const e = mal.ned ? vandX(mal.ned) : ([0, 1, 0] as Vek3);
    alfa = vinkelFor(e);
  }
  const H = v.hVersats ?? 0;
  const nProg = vandX(n);
  const Q = add(mal.centrum, mul(nProg, H));
  return {
    ax: { Y1: Q[1] + param('GEO_NP_Y') - v.offsetY, Z1: Q[2] + param('GEO_BORD_Z') - v.offsetZ, C1: axelVinkel(v, alfa, mal.cNara ?? 0), A1: gamma },
    xrRef: Q[0],
    alfa,
    gamma,
  };
}

/**
 * Spindeln: spetsen på `spets` (programram). Vinkelaggregat kräver `riktning` (vågrät, programram, från hållaren mot
 * spetsen); vertikala verktyg ignorerar den. `cNara` = önskat C2-läge.
 */
export function spindelAxlar(v: Verktyg, mal: { spets: Vek3; riktning?: Vek3; cNara?: number }): Axelmal {
  const w1 = param('GEO_NP_Y');
  const w2 = param('GEO_BORD_Z');
  if (v.axel === 'ned') return { ax: { Y1: mal.spets[1] + w1 - v.offsetY, Z2: mal.spets[2] + v.langd + w2 - v.offsetZ }, xrRef: mal.spets[0] };
  if (!mal.riktning) throw new Error(`kinematik: verktyg ${v.nr} behöver en riktning`);
  const t = vandX(mal.riktning);
  const cp = vinkelFor(t);
  const ref = add(mal.spets, mul(mal.riktning, -((v.hVersats ?? 0) + v.langd)));
  return { ax: { Y1: ref[1] + w1 - v.offsetY, Z2: ref[2] + w2 - v.offsetZ, C2: axelVinkel(v, cp, mal.cNara ?? 0) }, xrRef: ref[0] };
}

/** Underfluren: spetsen på `spets` (programram); för 62 är spetsen skivans överkant. */
export function underflurAxlar(v: Verktyg, mal: { spets: Vek3 }): Axelmal {
  return { ax: { Y3: param('GEO_NP_Y') - v.offsetY - mal.spets[1], Z3: param('GEO_BORD_Z') - v.offsetZ + v.langd - mal.spets[2] }, xrRef: mal.spets[0] };
}

/**
 * Skivfräsens kropp (i samma ram som läget): 102 på vinkelaggregatet mellan R + hVersats·t och spetsen R + (hVersats + L)·t
 * (normal t); 62 med centrum en radie under spetsen och normalen längs X. Radie Ø/2, tjocklek L (Width 50).
 * Riktningen längs X är +s i maskinramen; i programramen (efter vandX) −xr – skivan är symmetrisk.
 */
export function skiva(l: Verktygslage): { centrum: Vek3; normal: Vek3; radie: number; tjocklek: number } {
  const v = l.verktyg;
  if (v.enhet === 'underflur') return { centrum: add(l.spets, mul(l.axel, -v.diameter / 2)), normal: [1, 0, 0], radie: v.diameter / 2, tjocklek: v.langd };
  return { centrum: add(l.spets, mul(l.axel, -v.langd / 2)), normal: l.axel, radie: v.diameter / 2, tjocklek: v.langd };
}

/** Markeraren: pennans spets på `spets` (programram). */
export function markareAxlar(v: Verktyg, mal: { spets: Vek3 }): Axelmal {
  return { ax: { Y1: mal.spets[1] + param('GEO_NP_Y') - v.offsetY, Z1: mal.spets[2] + v.langd + param('GEO_BORD_Z') - v.offsetZ }, xrRef: mal.spets[0] };
}

// ── Gränser ──────────────────────────────────────────────────────────────────────────────────────────────

/** Vektoraggregatets A-område (t5SgVEKTOR_3 N0021–N0028: KP[29] < −0,2 eller > 90,2 avbryter). */
export const A_GRANS = { minus: 0, plus: 90 };

/** Första axel utanför sina mjukvarugränser (data/axlar.json), som svensk text; null om allt är inom. */
export function utanforGrans(ax: Axelvarden, tol = 1e-6): string | null {
  for (const [a, v] of Object.entries(ax) as [Axelnamn, number | undefined][]) {
    if (typeof v !== 'number') continue;
    const g = a === 'A1' ? A_GRANS : swe(a);
    if (v < g.minus - tol) return `${a} = ${v.toFixed(1)} under gränsen ${g.minus}`;
    if (v > g.plus + tol) return `${a} = ${v.toFixed(1)} över gränsen ${g.plus}`;
  }
  return null;
}
