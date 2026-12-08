/**
 * Maskinmodellen: data/*.json, genererad ur kartläggningen med `npm run modell`.
 * Allt som styrning och tvilling behöver veta om maskinen hämtas härifrån eller
 * ur parametrar.ts – inga magiska tal i logiken.
 */

import signalData from '../../data/signaler.json' with { type: 'json' };
import fixData from '../../data/fixdata.json' with { type: 'json' };
import axelData from '../../data/axlar.json' with { type: 'json' };
import larmData from '../../data/larm.json' with { type: 'json' };
import mData from '../../data/mfunktioner.json' with { type: 'json' };
import { IoImage, type SignalDef } from '../core/io.ts';
import type { LarmDef } from '../core/larm.ts';
import { AXLAR, SPINDLAR, axelSignaler, spindelSignaler } from '../core/axel.ts';

export interface Fixparameter {
  varde: number | string;
  enhet?: string;
  modul: string;
  text?: string;
  fil: string;
}

export interface Axeldata {
  nr: number;
  vmaxMmS: number;
  vmaxReduceradMmS: number | null;
  accG01MmS2: number | null;
  accG00MmS2: number | null;
  feedholdAccMmS2: number | null;
  gransPlusMm: number | null;
  gransMinusMm: number | null;
  positionsfonsterMm: number | null;
  slapfelMaxMm: number | null;
  kv: number | null;
}

export const maskinsignaler = signalData as SignalDef[];
export const fixdata = fixData as Record<string, Fixparameter>;
export const ncAxlar = axelData as unknown as Record<string, Axeldata>;
export const mfunktioner = mData as { m: number; syn: string; axel?: string; text: string }[];

/** Aktuellt fixdatavärde (tal). Kastar om parametern saknas – stavfel ska synas i test. */
/** Tolkade fixdatavärden (fix() anropas i varje scan). */
const fixCache = new Map<string, number>();

export function fix(namn: string): number {
  const c = fixCache.get(namn);
  if (c !== undefined) return c;
  const p = fixdata[namn];
  if (!p) throw new Error(`Okänd fixdataparameter: ${namn}`);
  const v = typeof p.varde === 'number' ? p.varde : Number(p.varde);
  if (!Number.isFinite(v)) throw new Error(`Fixdataparametern ${namn} är inte ett tal: ${p.varde}`);
  fixCache.set(namn, v);
  return v;
}

/** Fixdatavärde om det finns, annars standardvärdet. */
export function fixEller(namn: string, standard: number): number {
  const p = fixdata[namn];
  if (!p) return standard;
  const v = typeof p.varde === 'number' ? p.varde : Number(p.varde);
  return Number.isFinite(v) ? v : standard;
}

/**
 * NC-axeldata per styrningens axelnamn. NC:n kallar sågens C-axel C1M; styrningen
 * använder C1 (A1 = vektoraggregatets vinkel, simulerad axel i NC).
 */
export function axeldata(axel: string): Axeldata {
  const nc = axel === 'C1' ? 'C1M' : axel;
  const a = ncAxlar[nc];
  if (!a) throw new Error(`Okänd axel: ${axel}`);
  return a;
}

export function larmkatalog(): Map<string, LarmDef> {
  const m = new Map<string, LarmDef>();
  for (const [k, v] of Object.entries(larmData as Record<string, LarmDef>)) m.set(k, v);
  return m;
}

/** Alla maskinens signaler + axel- och spindelsignaler + ev. extra virtuella signaler. */
export function skapaIo(extra: SignalDef[] = []): IoImage {
  const io = new IoImage(maskinsignaler);
  for (const a of AXLAR) for (const s of axelSignaler(a)) io.definiera(s);
  for (const s of SPINDLAR) for (const d of spindelSignaler(s)) io.definiera(d);
  for (const s of extra) io.definiera(s);
  return io;
}
