/**
 * Banor för bearbetningarna: en Bearbetning → verktyg, verktygslinje och instruktioner med hållarens X-mål.
 * Fas 1-byggarna (reserv när kedjan processgeometri → camKomponent ger fel, validera.ts kedja): sågsnitt, borrning,
 * ficka och märkning ovanifrån. Sågen och markeraren räknar axelvärdena med den gemensamma kinematiken
 * (kinematik.ts, samma som tvillingen); borrningen och fickan använder vertikala verktyg där y1For/Z2 = z + L
 * redan är kinematikens formler.
 */

import type { AxelMal, Instruktion } from '../plan.ts';
import { I, abs, fmt, r1 } from '../instr.ts';
import { param } from '../../model/parametrar.ts';
import { sidpunkt, sidram, tillMaskin, type Bearbetning, type Del } from '../del.ts';
import type { Brygga } from '../komponent.ts';
import { borrFor, frasFor, verktyg, type Verktyg } from '../maskindata.ts';
import { delTillProgram, markareAxlar, riktningDelTillProgram } from './kinematik.ts';
import { planeraSnitt, sagbanaAv, sagtext } from './sag.ts';

export interface Banpunkt {
  /** Råämneskoordinat vid verktygslinjen. */
  xr: number;
  /** Maskinens Y-värde för verktyget (Y1). */
  y: number;
  /** Maskinens Z-axelvärde (Z1 eller Z2). */
  z: number;
}

export interface Bana {
  verktyg: Verktyg;
  linje: 'sag' | 'spindel' | 'markare' | 'underflur';
  /** Instruktionsbyggare som tar hållarens X-mål. */
  bygg: (xMal: (xr: number) => AxelMal[]) => Instruktion[];
  xrMin: number;
  xrMax: number;
  text: string;
  /** Hållbryggor som fick plats i det valda sågpasset. */
  bryggor?: Brygga[];
  /**
   * Som WuPWorks (09 §1.2): djupet kapat till verktygets gräns eller operationen överhoppad. Banan körs (kapat) eller
   * har inga instruktioner (överhoppad); planeraren och operatören ska se flaggan och facit räkna bort det som fattas.
   */
  ofullstandig?: Ofullstandig;
  /**
   * Banan kräver att delen redan är avskild bakom (slutkapet gjort): aggregatet står bortom delens bakände, där
   * råämnet annars sitter kvar. WuPWorks gör Freischneiden mot bakänden (t5FrTa/102 KP97 = 1) efter slutkapet
   * (uterumxtakstolarx2026x10.MPR rad 711 → 812, 1067 → 1168, 1423 → 1524, 1779 → 1880) och spri 6 (bakändens
   * ändyta, 106/206/202) bara med X2 (t5FrTah N0093–N0099, 09 §7) [V]. Gäller skivfräsen 102, vinkelaggregaten
   * 106/206/202 (huset, armen och den andra utgången) och vertikala verktygs hållare (fras.ts aggregatIRestenLangs).
   * Sätts bara när planeraren kan köra sådana banor (parametern SKIVA_BAKANDE_EFTER_SLUTKAP, fras.ts); annars avvisar
   * CAM banan och reservlistan tar nästa sätt.
   */
  efterSlutkap?: boolean;
  /**
   * Med efterSlutkap: hur långt (mm, längs balken) aggregatet och verktyget når bortom delens bakände. Råämnets rest
   * (X1) ska vara undandragen minst så långt (plus marginal) innan banan körs [T: WuPWorks avstånd är inte avläst].
   */
  efterSlutkapFri?: number;
}

export type Ofullstandig =
  | { typ: 'kapat'; fran: number; till: number; text: string }
  | { typ: 'overhoppad'; text: string }
  /** Banan körs men når inte hela bearbetningen (t.ex. laxstjärtshål smalare än fräsen, fras.ts laxDelvis). */
  | { typ: 'delvis'; text: string };

/** y' (från framsidan) → MPR Y′ = by − Y (07 §5.4) → Y1 = GEO_NP_Y + Y′ − verktygets OffsetY [T]. */
export function y1For(del: Del, yFram: number, v: Verktyg): number {
  return param('GEO_NP_Y') + (del.bredd - yFram) - v.offsetY;
}

/**
 * Sågsnitt för 1/2-010 (förenklad t5Sg_3): kapplanet till sågens planerare (sag.ts planeraSnitt) – klingans mittplan
 * halva kerfen mot spillet, C ur snittlinjens riktning (t5Sg_3 N0182 "G00 C=V.P.ALPHA"), A ur lutningen
 * (90 = stående klinga), bara nedåt (dyksnitt) för smala delar (V.S.Kappen, t5Parameter_3 N0026), annars "U": ned
 * bredvid balken, tvärs, upp (t5Sg_3 N0542–N0547). Axelvärdena med kinematik.ts sagAxlar.
 */
export function sagbana(op: Bearbetning, del: Del): Bana & { c: number; a: number; nedat: boolean } {
  if (!op.kap) throw new Error(`${op.nyckel}: inget kapplan`);
  const N = riktningDelTillProgram(op.kap.N, del);
  const l = Math.hypot(N[0], N[1], N[2]);
  const r = planeraSnitt({ R: delTillProgram(op.kap.R, del), N: [N[0] / l, N[1] / l, N[2] / l], kalla: op.nyckel, text: `${op.nyckel} ${op.namn}`, slutkap: op.grupp === 1 }, del);
  if (!r.ok) throw new Error(r.orsak);
  const t = sagtext(r.pass[0], `${op.nyckel} ${op.namn}`);
  return { ...sagbanaAv(r.pass, t.text), c: t.c, a: t.a, nedat: r.pass[0].nedat };
}

/** Borrning 040 ovanifrån (förenklad t5FrTa → t5Bo): G00 över hålet, G01 till djupet, G00 upp. */
export function borrbana(op: Bearbetning, del: Del): Bana {
  const h = op.borr!;
  const v = borrFor(h.diameter)!;
  const r = sidram(op.sida, del.btlHojd, del.btlBredd);
  const p = tillMaskin(sidpunkt(r, h.x, h.y, 0), del.orientering, del.btlHojd, del.btlBredd);
  const xr = param('ANSKARNING') + h.x;
  const y = y1For(del, p.y, v);
  const zYta = p.z;
  const zBotten = h.djup >= del.hojd ? -2 : zYta - h.djup; // genomgående: 2 mm under [T]
  const zOver = param('GEO_BORD_Z') + zYta + param('ANFAHR_Z') + v.langd;
  const zDjup = param('GEO_BORD_Z') + zBotten + v.langd;
  return {
    verktyg: v,
    linje: 'spindel',
    xrMin: xr - v.diameter / 2,
    xrMax: xr + v.diameter / 2,
    text: `${op.nyckel} borrning Ø${fmt(h.diameter)} djup ${fmt(h.djup)} (verktyg ${v.nr})`,
    bygg: (xMal) => [
      { typ: 'verktyg', nr: v.nr, kalla: '.wzw → .wz12t85', text: `Verktyg ${v.nr} ${v.text}` },
      { typ: 'spindel', varv: v.varv, kalla: 't5FrTa (S-funktion, M3)', text: `Spindeln ${v.varv} 1/min` },
      I.rorelse([...xMal(xr), { axel: 'Y1', mal: abs(y) }], 't5Bo (förenklad)', 'G00 över hålet'),
      I.rorelse([{ axel: 'Z2', mal: abs(zOver) }], 't5Parameter_3 N0206 V.P.DIST_Z', 'G00 Z2 till säkerhetsavståndet över ytan'),
      I.rorelse([{ axel: 'Z2', mal: abs(zDjup) }], 't5Bo (förenklad)', 'G01 borrning till djupet', { f: v.maxMatning }),
      I.rorelse([{ axel: 'Z2', mal: abs(zOver) }], 't5Bo (förenklad)', 'G00 ur hålet'),
      I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], 't5Spindel_auf_3 / t5Parameter_3 N0165', 'Spindeln upp till V.S.Z2_GND'),
    ],
  };
}

/**
 * Urtag 030/034 ovanifrån som förenklad fickfräsning: rader tvärs balken (Y1), steg längs balken (X),
 * djupsteg FRAS_DJUPSTEG. Öppna sidor fräses ut över kanten. t5FrTa:s egen strategi är inte återskapad.
 */
export function fickbana(op: Bearbetning, del: Del): Bana {
  const f = op.ficka!;
  const minsta = Math.min(f.x1 - f.x0, f.oppenY0 && f.oppenY1 ? Number.POSITIVE_INFINITY : f.y1 - f.y0);
  const v = frasFor(minsta)!;
  const r = sidram(op.sida, del.btlHojd, del.btlBredd);
  const rv = v.diameter / 2;
  const ansk = param('ANSKARNING');
  // Tvärs: sidans y → maskinens y' (för ovansidan är det en ren förskjutning/spegling).
  const yA = tillMaskin(sidpunkt(r, f.x0, f.oppenY0 ? f.y0 - rv - 2 : f.y0 + rv, 0), del.orientering, del.btlHojd, del.btlBredd).y;
  const yB = tillMaskin(sidpunkt(r, f.x0, f.oppenY1 ? f.y1 + rv + 2 : f.y1 - rv, 0), del.orientering, del.btlHojd, del.btlBredd).y;
  const zYta = tillMaskin(sidpunkt(r, f.x0, f.y0, 0), del.orientering, del.btlHojd, del.btlBredd).z;
  const p04 = Math.round(Number(op.p.P04 ?? 0));
  const oppenMinusX = op.typ === 'urtag' && (p04 & 1) !== 0;
  const oppenPlusX = op.typ === 'urtag' && (p04 & 2) !== 0;
  const xa = ansk + (oppenMinusX ? f.x0 - rv - 2 : f.x0 + rv);
  const xb = ansk + (oppenPlusX ? f.x1 + rv + 2 : f.x1 - rv);
  const steg = Math.max(1, Math.ceil((xb - xa) / (param('FRAS_STEGOVER') * v.diameter)));
  const xs = Array.from({ length: steg + 1 }, (_, i) => xa + ((xb - xa) * i) / steg);
  const nDjup = Math.max(1, Math.ceil(f.djup / param('FRAS_DJUPSTEG')));
  const zOver = param('GEO_BORD_Z') + zYta + param('ANFAHR_Z') + v.langd;
  const y1a = y1For(del, yA, v);
  const y1b = y1For(del, yB, v);
  return {
    verktyg: v,
    linje: 'spindel',
    xrMin: Math.min(xa, xb) - rv,
    xrMax: Math.max(xa, xb) + rv,
    text: `${op.nyckel} ${op.namn}: ficka ${fmt(f.x1 - f.x0)} × ${fmt(Math.abs(f.y1 - f.y0))} djup ${fmt(f.djup)} (verktyg ${v.nr}, ${nDjup} djupsteg, ${xs.length} rader)`,
    bygg: (xMal) => {
      const ut: Instruktion[] = [
        { typ: 'verktyg', nr: v.nr, kalla: '.wzw → .wz12t85', text: `Verktyg ${v.nr} ${v.text}` },
        { typ: 'spindel', varv: v.varv, kalla: 't5FrTa (S-funktion, M3)', text: `Spindeln ${v.varv} 1/min` },
        I.rorelse([...xMal(xs[0]), { axel: 'Y1', mal: abs(y1a) }], 't5FrTa (förenklad)', 'G00 till fickans första rad'),
        I.rorelse([{ axel: 'Z2', mal: abs(zOver) }], 't5Parameter_3 N0206 V.P.DIST_Z', 'G00 Z2 till säkerhetsavståndet'),
      ];
      let sida: 'a' | 'b' = 'a';
      for (let d = 1; d <= nDjup; d++) {
        const z = param('GEO_BORD_Z') + zYta - (f.djup * d) / nDjup + v.langd;
        const ordning = d % 2 === 1 ? xs : [...xs].reverse();
        ut.push(I.rorelse([{ axel: 'Z2', mal: abs(z) }], 't5FrTa (förenklad)', `G01 djupsteg ${d}/${nDjup}`, { f: v.maxMatning }));
        ordning.forEach((x, i) => {
          if (i > 0) ut.push(I.rorelse(xMal(x), 't5FrTa (förenklad)', 'G01 sidosteg längs balken', { f: v.maxMatning }));
          sida = sida === 'a' ? 'b' : 'a';
          ut.push(I.rorelse([{ axel: 'Y1', mal: abs(sida === 'a' ? y1a : y1b) }], 't5FrTa (förenklad)', 'G01 rad tvärs balken', { f: v.maxMatning }));
        });
      }
      ut.push(I.rorelse([{ axel: 'Z2', mal: abs(zOver) }], 't5FrTa (förenklad)', 'G00 upp ur fickan'));
      ut.push(I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], 't5Spindel_auf_3 / t5Parameter_3 N0165', 'Spindeln upp till V.S.Z2_GND'));
      return ut;
    },
  };
}

/** Märkning 060 ovanifrån (t5Mpl_3 → t5Mpl_case_0_3): G00 till start med M301, M302, G01 längs linjen, M300. */
export function markbana(op: Bearbetning, del: Del): Bana {
  const v = verktyg(31);
  const r = sidram(op.sida, del.btlHojd, del.btlBredd);
  const ansk = param('ANSKARNING');
  const linjer = (op.linjer ?? []).map((l) => {
    const a = tillMaskin(sidpunkt(r, l.xa, l.ya, 0), del.orientering, del.btlHojd, del.btlBredd);
    const e = tillMaskin(sidpunkt(r, l.xe, l.ye, 0), del.orientering, del.btlHojd, del.btlBredd);
    // Pennans spets 3 mm under ytan (t5Mpl_case_0_3 N0036 "KP[4] − 3"); Z1 = spetsen + L − OffsetZ (kinematik.ts).
    const zMark = markareAxlar(v, { spets: [0, 0, a.z - 3] }).ax.Z1!;
    return { xa: ansk + l.xa, ya: y1For(del, a.y, v), xe: ansk + l.xe, ye: y1For(del, e.y, v), zMark };
  });
  const xs = linjer.flatMap((l) => [l.xa, l.xe]);
  return {
    verktyg: v,
    linje: 'markare',
    xrMin: Math.min(...xs),
    xrMax: Math.max(...xs),
    text: `${op.nyckel} märkning, ${linjer.length} linje(r) (markerare 31)`,
    bygg: (xMal) => {
      const ut: Instruktion[] = [];
      for (const l of linjer) {
        const zMark = l.zMark;
        ut.push(
          I.rorelse([...xMal(l.xa), { axel: 'Y1', mal: abs(l.ya) }, { axel: 'Z1', mal: abs(zMark + param('ANFAHR_Z')) }], 't5Mpl_case_0_3 N0109', 'G00 X Y Z=P1382+V.P.DIST_Z M301 (markeraren ned)', { m: [301] }),
          I.M([302], 't5Mpl_case_0_3 N0117', 'Unterstützung ein'),
          I.rorelse([{ axel: 'Z1', mal: abs(zMark) }], 't5Mpl_case_0_3 N0153', 'G01 Z till ytan'),
          I.rorelse([...xMal(l.xe), { axel: 'Y1', mal: abs(l.ye) }], 't5Mpl_case_0_3 N0125', 'G01 längs märklinjen', { f: Math.min(v.maxMatning, 20) }),
          I.M([300], 't5Mpl_3 / 02 §10', 'Markeraren upp (M300 Grundstellung)'),
        );
      }
      ut.push(I.rorelse([{ axel: 'Z1', mal: abs(param('GEO_SAKER_Z1')) }], 't5Parameter_3 N0164', 'Z1 upp'));
      return ut;
    },
  };
}

export function banaFor(op: Bearbetning, del: Del): Bana {
  switch (op.typ) {
    case 'kap':
      return sagbana(op, del);
    case 'borrning':
      return borrbana(op, del);
    case 'urtag':
    case 'sateurtag':
      return fickbana(op, del);
    case 'markning':
      return markbana(op, del);
    default:
      throw new Error(`${op.nyckel}: ingen bana i fas 1`);
  }
}
