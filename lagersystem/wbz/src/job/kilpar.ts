/**
 * Två kilar ur ett ämne (kilpar). Konfiguratorns kil-BTL har EN kil per [PART]: 2-010-2 SimpleAngled från delens
 * start (P01 0, P06 90, P07 = takvinkeln) och 1-010-1 vid längden, på ett 140 × 140-ämne. Allt ovanför snedsnittet är
 * spill enligt BTL:en, och WuPWorks styckar det (SG-PSG 16 "Hilfs-Sägeschnitte einfügen (Abfallzerkleinerung)",
 * kartlaggning/10) innan snedsnittet – den andra kilen som ryms i spillet förstörs [V: konfiguratorns
 * hsbBtlExporter.js computeKilParBtlOpDefs, provat 2026-09-02/03: "Weinmann-posten kapar upp allt annat som spill
 * innan klyvningen – kil B förstördes"; Krystian 2026-12-01: "kapar upp hela sidan i småbitar innan snedkapet. vi
 * behöver få ut 2 st kilar"].
 *
 * Här får en ren kil som ryms två gånger ett andra snitt parallellt med snedsnittet: kil B, samma kil vriden 180°
 * ("2 kilar på 1 ämne där du vänder andra kilen för att minska spill", Krystian 2026-09-02), ligger mot ämnets
 * motsatta sida och spillet blir en remsa mellan snitten. Snittet är konfiguratorns KIL-PAR-snitt för kil B
 * (4-013-1 Saw Cut genom hela ämnet, P01 0, P02 = spill, P06 = takvinkeln, P07 90): klingan går till höger om linjen
 * (processer/kap.ts sagsnitt013), alltså i remsan, och kil B:s yta blir linjen. Kil A:s snitt (2-010-2) har klingan
 * på spillsidan, också i remsan.
 *
 * Delens koordinater (del.ts sidram): kilens höjd går längs z (BTL WIDTH) från sida 2 (z = 0), linjerna ligger i
 * sida 1:s plan (ey = +z) och snitten går genom hela y (BTL HEIGHT).
 *   kil A: 0 ≤ z ≤ x·tan v          (BTL-delen)
 *   kil B: z ≥ spill + x·tan v      (spill = W − L·tan v; B = A vriden 180° kring delens mittaxel i y)
 * Kilar med plan topp (4-030-4, staplade lager) och kilar högre än ämnet paras inte: där överlappar B delen.
 */

import { definieraParameter, param } from '../model/parametrar.ts';
import type { BtlDel, BtlProcess } from './btl.ts';
import { lasBtl } from './btl.ts';
import type { Del } from './del.ts';
import type { Brygga } from './komponent.ts';
import { byggDel } from './del.ts';
import { fmt } from './instr.ts';

definieraParameter({
  namn: 'KILPAR',
  varde: 1,
  enhet: '0/1',
  kalla: 'Krystian 2026-12-01 ("vi behöver få ut 2 st kilar"); konfiguratorns KIL-PAR 2026-09-02/03',
  text: 'Två kilar ur ett ämne: en ren kil som ryms två gånger får ett andra snitt (kil B vänd mot motsatta sidan)',
});
definieraParameter({
  namn: 'KILPAR_MIN_REMSA',
  varde: 10,
  enhet: 'mm',
  kalla: '[T] remsan mellan snitten ska inte bli en flisa som spricker under sågningen; inte provat på maskinen',
  text: 'Minsta remsa (vinkelrätt mot snitten) mellan kil A:s och kil B:s snitt',
});

definieraParameter({
  namn: 'KILPAR_BRYGGOR',
  varde: 2,
  enhet: 'st',
  kalla:
    'Krystian 2026-12-01: "den kan lämna som små fickor som håller kvar materialet, såg klingan går upp lite och sen ned så den inte kapar igenom allt, så knäcker man av det sen" [T: antal]',
  text: 'Hållbryggor i kil B:s snitt: utan dem ligger kil B lös och ändsnittet sågar i den när balken flyttas',
});
definieraParameter({
  namn: 'KILPAR_BRYGGOR_A',
  varde: 1,
  enhet: '0/1',
  kalla: 'Krystian 2026-12-07: "båda måste ha piggarna" (efter maskinprovet med WuPWorks, där diagonalerna inte gick ut i ändarna)',
  text: 'Hållbryggor även i kil A:s snitt: hela ämnet (kil A + remsa + kil B) kommer ut i en bit och bryts isär för hand',
});
definieraParameter({
  namn: 'KILPAR_BRYGGA_LANGD',
  varde: 10,
  enhet: 'mm',
  kalla: '[T] så att bryggan bryts för hand; WuPWorks/t5_Sg_pp:s mått på Stege är inte avlästa',
  text: 'Hållbryggans längd i full höjd längs snittlinjen (i botten blir den längre: klingan är rund, ca 65 mm vid 8 mm höjd)',
});
definieraParameter({
  namn: 'KILPAR_BRYGGA_HOJD',
  varde: 8,
  enhet: 'mm',
  kalla: '[T] så att bryggan bryts för hand',
  text: 'Hållbryggans höjd från snittets botten (klingan lyfts så mycket mer än sitt överskär)',
});

/** Processnyckeln för kil B:s snitt (konfiguratorns KIL-PAR, hsbBtlExporter.js computeKilParBtlOpDefs). */
export const KILPAR_NYCKEL = '4-013-1';
/** PROCESSIDENT för kil B:s snitt: utanför konfiguratorns 1–3, så bearbetningens id blir unikt. */
export const KILPAR_IDENT = 9001;

export interface Kilpar {
  /** Takvinkeln (P07 i 2-010-2), grader. */
  vinkel: number;
  /** Kilens höjd vid den tjocka änden, L·tan v (mm). */
  hojd: number;
  /** Ämnets mått i kilens höjdled (BTL WIDTH) (mm). */
  amne: number;
  /** Avståndet i z mellan kil A:s och kil B:s linjer vid x = 0, W − hojd (mm). */
  spill: number;
  /** Remsan mellan de två snitten vinkelrätt mot snitten, (spill · cos v) − 2 kerf (mm). */
  remsa: number;
}

const nara = (a: number, b: number, tol = 0.01): boolean => Math.abs(a - b) <= tol;
const tal = (p: BtlProcess, k: string, standard = 0): number => (typeof p.p[k] === 'number' ? (p.p[k] as number) : standard);

/**
 * Kilparet för en BTL-del, eller orsaken till att delen inte är en ren kil som ryms två gånger.
 * Ren kil: bara 2-010-2 (P01–P03 = 0, P06 90, P07 0,5–30°) och 1-010-1 vinkelrätt vid längden.
 */
export function kilparFor(b: BtlDel): { ok: true; kilpar: Kilpar } | { ok: false; orsak: string } {
  const ops = b.processer.filter((p) => p.utfor && !arKilparSnitt(p));
  const snett = ops.find((p) => p.nyckel === '2-010-2');
  const slut = ops.find((p) => p.nyckel === '1-010-1');
  if (!snett || !slut || ops.length !== 2) return { ok: false, orsak: 'inte en ren kil (2-010-2 + 1-010-1)' };
  const v = tal(snett, 'P07', 90);
  if (!['P01', 'P02', 'P03'].every((p) => nara(tal(snett, p), 0)) || !nara(tal(snett, 'P06', 90), 90) || !(v >= 0.5 && v <= 30))
    return { ok: false, orsak: '2-010-2 är inte ett snedsnitt från delens start (P01–P03 = 0, P06 90, P07 0,5–30°)' };
  if (!nara(tal(slut, 'P01'), b.langd, 0.05) || !nara(tal(slut, 'P06', 90), 90) || !nara(tal(slut, 'P07', 90), 90))
    return { ok: false, orsak: '1-010-1 är inte ett rakt ändsnitt vid längden' };
  const t = Math.tan((v * Math.PI) / 180);
  const hojd = b.langd * t;
  const amne = b.bredd;
  const spill = amne - hojd;
  const remsa = spill * Math.cos((v * Math.PI) / 180) - 2 * param('SAG_KERF');
  const kilpar: Kilpar = { vinkel: v, hojd, amne, spill, remsa };
  if (remsa < param('KILPAR_MIN_REMSA'))
    return { ok: false, orsak: `kilen (${fmt(hojd)} mm hög) ryms inte två gånger i ${fmt(amne)} mm: remsan blir ${fmt(remsa)} mm (< KILPAR_MIN_REMSA ${fmt(param('KILPAR_MIN_REMSA'))})` };
  return { ok: true, kilpar };
}

/** Kil B:s snitt som BTL-process (genom hela ämnet, konfiguratorns KIL-PAR). */
export function kilparProcess(b: BtlDel, k: Kilpar): BtlProcess {
  return {
    nyckel: KILPAR_NYCKEL,
    grupp: 4,
    process: 13,
    sida: 1,
    namn: 'Saw Cut – kil B (andra kilen ur ämnet, vänd)',
    p: { P01: 0, P02: k.spill, P06: k.vinkel, P07: 90, P11: b.hojd + 20, P12: b.langd + 200 },
    ident: KILPAR_IDENT,
    prioritet: 0,
    utfor: true,
    falt: {},
    rad: 0,
  };
}

/**
 * BTL-delen med kil B:s snitt när KILPAR = 1 och delen är en ren kil som ryms två gånger, annars delen som den är.
 * Snittet läggs mellan snedsnittet och ändsnittet (samma ordning som konfiguratorns KIL-PAR).
 */
export function medKilpar(b: BtlDel): { del: BtlDel; kilpar?: Kilpar } {
  if (param('KILPAR') < 1 || b.processer.some((p) => p.ident === KILPAR_IDENT)) return { del: b };
  const r = kilparFor(b);
  if (!r.ok) return { del: b };
  const i = b.processer.findIndex((p) => p.nyckel === '1-010-1');
  const processer = [...b.processer.slice(0, i), kilparProcess(b, r.kilpar), ...b.processer.slice(i)];
  return { del: { ...b, processer }, kilpar: r.kilpar };
}

/**
 * Hållbryggorna i kil B:s snitt för en kil med längden L: jämnt fördelade mellan 25 % och 65 % av längden från delens
 * början (B:s tjocka ände ligger vid x = 0, spetsen vid L, så B är minst 35 % av sin höjd vid den sista); en brygga
 * mitt på 40 %. Varje lyft behöver ungefär 190 mm av passet: CAM hoppar över bryggor som inte ryms (sag.ts medBryggor).
 */
export function kilparBryggor(L: number, kil: 'A' | 'B' = 'B'): Brygga[] {
  const n = Math.max(0, Math.round(param('KILPAR_BRYGGOR')));
  const langd = param('KILPAR_BRYGGA_LANGD');
  const hojd = param('KILPAR_BRYGGA_HOJD');
  const andel = (i: number): number => (n === 1 ? 0.4 : 0.25 + (0.4 * i) / (n - 1));
  // Kil A har tjocka änden vid x = L: samma andelar räknade från andra änden (35–75 % av längden).
  const x = (i: number): number => (kil === 'A' ? L * (1 - andel(i)) : L * andel(i));
  return Array.from({ length: n }, (_, i) => ({ x: Math.round(x(i) * 10) / 10, langd, hojd })).sort((a, b) => a.x - b.x);
}

/** Kil A:s snitt i en kilpar-del (2-010-2 snedsnittet) – får hållbryggor när KILPAR_BRYGGOR_A = 1. */
export function arKilASnitt(b: Pick<BtlProcess, 'nyckel' | 'utfor'>, del: Del): boolean {
  return param('KILPAR_BRYGGOR_A') >= 1 && b.utfor && b.nyckel === '2-010-2' && harKilpar(del);
}

/** Kil B:s snitt i en byggd del (bearbetningen med KILPAR_IDENT). */
export function arKilparSnitt(b: Pick<BtlProcess, 'ident' | 'nyckel' | 'utfor'>): boolean {
  return b.utfor && b.nyckel === KILPAR_NYCKEL && b.ident === KILPAR_IDENT;
}

/** Har delen kil B:s snitt (två kilar per ämne)? */
export function harKilpar(del: Del): boolean {
  return del.bearbetningar.some(arKilparSnitt);
}

/** Kilar per ämne för delen: 2 med kilpar, annars 1. */
export function kilarPerAmne(del: Del): number {
  return harKilpar(del) ? 2 : 1;
}

/** Ämnen för delens antal: ett per två kilar när delen har kilpar. */
export function amnenFor(del: Del): number {
  return Math.max(1, Math.ceil(Math.max(1, del.antal) / kilarPerAmne(del)));
}

/**
 * Kil B som en egen BTL-del i samma låda och ram som kil A (för facit i tvillingen): ämnet med ändsnittet 1-010-4 vid
 * längden, P07 = takvinkeln mot sida 4 (z = W). Det som blir kvar är z ≥ W − (L − x)·tan v = spill + x·tan v, alltså
 * exakt kil B. Ämnets start (anskärningen) är kil B:s tjocka ände.
 */
export function kilBDel(del: Del, k: Kilpar): Del {
  const f = (mm: number): string => String(Math.round(mm * 100)).padStart(8, '0');
  const btl =
    [
      'VERSION: "BTL V10.6"',
      '[GENERAL]',
      'SCALEUNIT: 2',
      '[PART]',
      `SINGLEMEMBERNUMBER: ${del.nr}`,
      `DESIGNATION: "${del.namn} kil B"`,
      'COUNT: 1',
      `LENGTH: ${f(del.langd)}`,
      `HEIGHT: ${f(del.btlHojd)}`,
      `WIDTH: ${f(del.btlBredd)}`,
      'PROCESSKEY: 1-010-4',
      `PROCESSPARAMETERS: P01:${f(del.langd)} P02:${f(0)} P03:${f(0)} P06:${f(90)} P07:${f(k.vinkel)}`,
      'PROCESSIDENT: 1',
    ].join('\r\n') + '\r\n';
  // Kil A:s orientering, utan eget orienteringsval (validera.ts): kil B ligger i samma ämne.
  const b = lasBtl(btl).delar[0];
  return { ...del, id: `${del.id}B`, namn: `${del.namn} kil B`, antal: 1, varningar: [], bearbetningar: byggDel(b, del.orientering, `${del.id}B`).bearbetningar };
}
