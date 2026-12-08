/**
 * Protokollet mellan servern och gränssnittet (WebSocket, JSON).
 *
 *  server → klient:  { typ: 'struktur', data: Struktur }   (en gång vid anslutning)
 *                    { typ: 'ogonblick', data: Ogonblick } (20 Hz)
 *                    { typ: 'svar', id, ok, fel? }          (svar på kommando)
 *  klient → server:  { typ: 'kommando', id, kommando: Kommando }
 *                    { typ: 'prenumerera', io: boolean }   (I/O-värden med i ögonblicken)
 *
 * Operatörshandlingar som i verkligheten är fysiska (nödstopp, skyddsdörr,
 * lägga balk på bordet, vända balken) går till TVILLINGEN, aldrig till styrningen.
 */

import type { SignalDef, Signalvarde } from '../core/io.ts';
import type { Balk, Driftlage } from '../core/delar.ts';
import type { Larmkategori } from '../core/larm.ts';
import type { Parameter } from '../model/parametrar.ts';
import type { MStatus } from '../control/mbuss.ts';
import type { Tidsgrans } from '../core/tillstand.ts';

export interface MaskinBeskrivning {
  namn: string;
  station: string;
  start: string;
  tillstand: { id: string; steg?: string; text: string; tidsgrans?: Tidsgrans; overgangar: { till: string; text: string }[] }[];
}

export interface Struktur {
  maskin: { namn: string; nummer: string };
  signaler: SignalDef[];
  maskiner: MaskinBeskrivning[];
  parametrar: Parameter[];
  mAgare: { m: number; station: string; text: string; weinmann: string }[];
  felTyper: { id: string; text: string; del: string }[];
  axlar: { namn: string; min: number; max: number; vmax: number }[];
  /** Linjens geometri för ritning (src/twin/geometri.ts). */
  geometri: Record<string, unknown>;
}

export interface Ogonblick {
  tid: number;
  cykler: number;
  /** Simulerad tid / väggtid. */
  hastighet: number;
  kor: boolean;
  lage: Driftlage;
  axlar: { namn: string; ist: number; mal: number; rorelse: boolean; klar: boolean; redo: boolean; fel: boolean }[];
  spindlar: { namn: string; ist: number; borvarv: number; uppnatt: boolean }[];
  /** material = bitens materialnyckel (ändras när svep eller sågade plan tillkommer; GET /api/material?balk=). */
  balkar: (Balk & { material?: string })[];
  maskiner: { namn: string; aktivt: string; steg?: string; sedan: number }[];
  larm: {
    nyckel: string;
    textSv: string;
    textDe: string;
    orsak?: string;
    atgard?: string;
    kategori: Larmkategori;
    kom: number;
    aktiv: boolean;
    info?: string;
  }[];
  larmhistorik: { tid: number; nyckel: string; typ: string; text: string; info?: string }[];
  m: MStatus[];
  jobb: JobbStatus[];
  sekvens: {
    aktiv: boolean;
    steg: string;
    text: string;
    jobb?: string;
    del?: string;
    procent: number;
    /** Operatörens uppgift när sekvensen väntar på honom (vända balken, t5Uk_3); kvitteras med Zyklus Start. */
    operator?: { text: string; vinkel?: number };
    /** Råämnet som körs: nummer i jobbet, längd (undefined = antagen) och delarna i ordning. */
    ramne?: { nr: number; langd?: number; delar: string[] };
    /** Var i planen sekvensen står: planens nummer (GET /api/plan), fasens index och radens index i fasen. */
    plats?: { plan: number; fas: number; rad: number };
  };
  /** WBZ 2.0:s körning (POST /api/simulera): startar maskinen, lägger råämnena och svarar operatörens frågor. */
  auto?: AutoStatus;
  /** Råämnet operatören ska lägga på 618 härnäst (nästning), eller null. */
  nastaRamne?: { jobb: string; nr: number; langd?: number; bredd: number; hojd: number; orientering: number; delar: { id: string; offset: number }[] } | null;
  io?: Record<string, Signalvarde>;
  tvingade: Record<string, Signalvarde>;
  aktivaFel: string[];
  /** Frässpindelns verktyg och 12-platsersmagasinet i tvillingen (för 3D-vyn). */
  verktyg?: { iSpindeln: number | null; platser: (number | null)[]; magasinPos: number; vaxlareFram: number; lossad: boolean };
  /** Tvillingens senaste kollisioner (verktyg, hållare, aggregat mot trä, klor och spännare). */
  kollisioner?: { tid: number; balk: string | null; text: string }[];
  /** Säkerhetskretsens läge i tvillingen (bara läsning – styrningen påverkar den aldrig). */
  sakerhet?: {
    nodstoppIntryckt: boolean;
    pakorningsskydd: boolean;
    dorrOppen: boolean;
    dorrLast: boolean;
    a315: boolean;
    a341: boolean;
    a351: boolean;
    drivfrigivning: boolean;
    matning24N: boolean;
    matning24O: boolean;
  };
}

export interface JobbStatus {
  id: string;
  namn: string;
  status: 'kö' | 'pågår' | 'klar' | 'fel' | 'avvisad';
  delar: { id: string; namn: string; langd: number; bredd: number; hojd: number; antal: number; klara: number; varningar: string[] }[];
  meddelanden: string[];
}

export type Knapp =
  | 'styrspanningTill'
  | 'drivTill'
  | 'hand'
  | 'automatik'
  | 'zyklusStart'
  | 'zyklusStopp'
  | 'programavbrott'
  | 'kvittera';

export type Operatorshandling =
  | 'nodstopp'
  | 'nodstoppAterstall'
  | 'dorrOppna'
  | 'dorrStang'
  | 'balkVand'
  | 'balkTaBort';

export type Kommando =
  /** Knappar på manöverpanelen → styrningens ingångar via tvillingen (som riktiga knappar). */
  | { typ: 'knapp'; knapp: Knapp }
  /** Fysiska handlingar → tvillingen. */
  | { typ: 'operator'; handling: Operatorshandling }
  | { typ: 'laggBalk'; langd: number; bredd: number; hojd: number }
  /** ramnen = tillgängliga råämneslängder (mm) för nästningen; utan dem får varje styck ett eget råämne. */
  | { typ: 'jobb'; namn: string; btl: string; ramnen?: number[] }
  | { typ: 'tvinga'; signal: string; varde?: Signalvarde }
  | { typ: 'fel'; id: string; aktiv: boolean }
  | { typ: 'hastighet'; faktor: number }
  | { typ: 'paus'; paus: boolean }
  | { typ: 'parameter'; namn: string; varde: number }
  | { typ: 'handkor'; axel: string; mal: number }
  /** Operatören vänder en balk kvartsvarv runt längdaxeln (+1 = översidan blir framsida). */
  | { typ: 'vandBalk'; balk: string; kvartsvarv: number }
  /** WBZ 2.0:s körning av/på (operatörens handgrepp görs av simuleringen). */
  | { typ: 'auto'; pa: boolean };

/** WBZ 2.0:s automatiska körning av ett jobb. */
export interface AutoStatus {
  pa: boolean;
  /** Jobbets filnamn. */
  fil?: string;
  /** Vad körningen gör just nu. */
  text: string;
  /** 'klar' = alla delar klara, 'fel' = sekvensen stannade på ett fel. */
  utfall?: 'klar' | 'fel';
  /** Simulerad tid när jobbet laddades (ms). */
  start?: number;
  /** Råämnen lagda på 618, klara och totalt i jobbet. */
  ramnen?: { lagda: number; klara: number; totalt: number };
  /** Händelser för tidslinjen (simulerad tid, ms). */
  handelser: { tid: number; typ: 'start' | 'ramne' | 'vand' | 'verktyg' | 'kollision' | 'larm' | 'klar' | 'fel'; text: string }[];
}

/** Planen för programlistan (GET /api/plan): faserna och deras rader. */
export interface PlanVy {
  nr: number;
  del: string;
  namn: string;
  ralangd: number;
  langd: number;
  bredd: number;
  hojd: number;
  faser: { namn: string; makro: string; text: string; del?: string; rader: { kalla: string; text: string; typ: string; kanal?: number; nc?: string }[] }[];
  fel: string[];
}

export interface System {
  struktur(): Struktur;
  ogonblick(medIo: boolean): Ogonblick;
  kommando(k: Kommando): { ok: boolean; fel?: string };
  /** WBZ 2.0: ladda jobbet och kör det automatiskt (uppstart, råämnen, operatörens frågor). */
  autostart?(namn: string, btl: string, ramnen?: number[]): { ok: boolean; fel?: string };
  /** WBZ 2.0: aktuell plan för programlistan. */
  planVy?(): PlanVy | null;
  /** WBZ 2.0: kvarvarande material i en balkbit som triangelnät (balkens ram, mm). */
  material?(balk: string): { nyckel: string; pos: Float32Array; idx: Uint32Array; h: number[]; ms: number } | null;
  /** Kör simulerad tid framåt. */
  korMs(ms: number): void;
  readonly nu: number;
}
