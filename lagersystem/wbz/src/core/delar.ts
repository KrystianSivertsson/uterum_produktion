/**
 * Kontrakten som gör att tvillingen och styrningen kan byggas i delar.
 *
 * Tvillingen (src/twin/) är en samling Anlaggningsdel som delar en Varld (balkarna).
 * Styrningen (src/control/) är en samling Styrningsdel som delar en Styrkontext.
 * Ordningen inom en scan är fast och dokumenterad i src/control/styrning.ts och
 * src/twin/anlaggning.ts.
 */

import type { IoImage } from './io.ts';
import type { Larmhanterare } from './larm.ts';
import type { Tillstandsmaskin } from './tillstand.ts';
import type { MBuss } from '../control/mbuss.ts';

// ── Tvillingen ──────────────────────────────────────────────────────────────

/**
 * En balk i tvillingen. Koordinaterna definieras i src/twin/geometri.ts
 * (linjekoordinat u längs maskinen, v tvärs). Måtten är de VERKLIGA – jobbets
 * börmått kan avvika för att prova måttkontrollen (±10 mm).
 */
export interface Balk {
  id: string;
  langd: number;
  bredd: number;
  hojd: number;
  /** Var balken finns. */
  plats: 'bord618' | 'rullbana610' | 'linje' | 'bord710' | 'uttagen';
  /** Balkens början (änden som går först in i maskinen) i linjekoordinat, mm. */
  u: number;
  /** Tvärläge på 618-bordet (0 = mot stoppet), mm. */
  v: number;
  /** Vem som håller balken just nu (påverkar hur den rör sig). */
  hallsAv: ('X1' | 'X2' | '210' | 'hall610' | 'broms710')[];
  /** Balken har vänts (umkantet) av operatören. */
  vand: boolean;
  /** Bearbetningar som utförts på balken (för gränssnittet och tester). */
  utfort: { tid: number; typ: string; u: number; detalj: string }[];
}

export interface Varld {
  balkar: Balk[];
  /** Felinjektion: namngivna fel som tvillingens delar läser (t.ex. "610.gripare_fastnar"). */
  fel: Set<string>;
  nu: number;
}

export interface Anlaggningsdel {
  namn: string;
  /** Läs styrningens utgångar ur io, räkna dt ms, skriv ingångar till io. */
  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void;
  /** Felinjektioner som delen förstår, för gränssnittet. */
  felTyper?(): { id: string; text: string }[];
}

// ── Styrningen ──────────────────────────────────────────────────────────────

export interface Driftlage {
  /** Styrspänning till (GX_001_Steuerung_ist_ein). */
  styrspanning: boolean;
  /** Drivenheter till och fördröjning klar (GX_001_Antrieb_ist_ein_verzoegert). */
  drivTill: boolean;
  hand: boolean;
  automatik: boolean;
  /** GX_001_Alles_OK: inga fel-larm, drivning till. */
  allesOk: boolean;
  /** Feedhold per NC-kanal (BE1–BE4) och orsak. */
  feedhold: { aktiv: boolean; orsak: string[] };
  /** Zyklus Start-flank denna scan. */
  zyklusStart: boolean;
  /** Programavbrott denna scan (nollställer kedjor). */
  programavbrott: boolean;
  /** Störung quittieren denna scan. */
  kvittera: boolean;
}

export interface Styrkontext {
  io: IoImage;
  nu: number;
  larm: Larmhanterare;
  m: MBuss;
  lage: Driftlage;
  /** Delad information mellan stationer (t.ex. jobbets börmått till 210). */
  delat: Map<string, unknown>;
}

export interface Styrningsdel {
  namn: string;
  scan(c: Styrkontext): void;
  /** Tillståndsmaskiner att visa i gränssnittet. */
  maskiner?(): Tillstandsmaskin<Styrkontext>[];
}
