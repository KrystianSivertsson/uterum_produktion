/**
 * Banbyggaren: samlar banans steg som axelvärden (kinematik.ts) och råämnets X vid verktygets referenslinje, och gör
 * Bana av dem (banor.ts). X-målet sätts först när planeraren anropar bygg(xMal) (X1, X2 eller båda som hållare).
 * Här finns också kontrollerna som alla enheter delar: axelgränser och kollisionsboxarna (src/control/kollision.ts).
 */

import type { AxelMal, Instruktion } from '../plan.ts';
import type { Verktyg, Verktygslinje } from '../maskindata.ts';
import { I, abs } from '../instr.ts';
import { param } from '../../model/parametrar.ts';
import { kollisionsfri } from '../../control/kollision.ts';
import { utanforGrans, type Axelvarden } from './kinematik.ts';
import type { Bana, Ofullstandig } from './banor.ts';

interface Rorelsesteg {
  typ: 'rorelse';
  /** Råämnets X vid verktygets referenslinje; utelämnat = X står still. */
  xr?: number;
  ax: Axelvarden;
  /** Banhastighet m/min (G01); utelämnat = G00. */
  f?: number;
  m?: number[];
  kalla: string;
  text: string;
}

type Post = Rorelsesteg | { typ: 'ins'; ins: Instruktion };

const AXELORDNING: (keyof Axelvarden)[] = ['Y1', 'Y3', 'Z1', 'Z2', 'Z3', 'C1', 'C2', 'A1'];

export class Banbyggare {
  private readonly poster: Post[] = [];

  g0(ax: Axelvarden, xr: number | undefined, kalla: string, text: string, m?: number[]): this {
    this.poster.push({ typ: 'rorelse', ax, xr, kalla, text, m });
    return this;
  }

  g1(ax: Axelvarden, xr: number | undefined, f: number, kalla: string, text: string): this {
    this.poster.push({ typ: 'rorelse', ax, xr, f, kalla, text });
    return this;
  }

  ins(i: Instruktion): this {
    this.poster.push({ typ: 'ins', ins: i });
    return this;
  }

  get tom(): boolean {
    return !this.poster.some((p) => p.typ === 'rorelse');
  }

  /** Råämnets X-område som banan använder (för planerarens X1/X2-val). */
  xOmrade(): [number, number] {
    const xs = this.poster.flatMap((p) => (p.typ === 'rorelse' && p.xr !== undefined ? [p.xr] : []));
    return xs.length ? [Math.min(...xs), Math.max(...xs)] : [0, 0];
  }

  bana(verktyg: Verktyg, linje: Verktygslinje, text: string, ofullstandig?: Ofullstandig): Bana {
    const [xrMin, xrMax] = this.xOmrade();
    const poster = [...this.poster];
    return {
      verktyg,
      linje,
      xrMin,
      xrMax,
      text,
      ...(ofullstandig ? { ofullstandig } : {}),
      bygg: (xMal: (xr: number) => AxelMal[]) =>
        poster.map((p): Instruktion => {
          if (p.typ === 'ins') return { ...p.ins } as Instruktion;
          const axlar: AxelMal[] = [...(p.xr !== undefined ? xMal(p.xr) : [])];
          for (const a of AXELORDNING) {
            const v = p.ax[a];
            if (typeof v === 'number') axlar.push({ axel: a, mal: abs(v) });
          }
          const extra: { f?: number; m?: number[] } = {};
          if (p.f !== undefined) extra.f = p.f;
          if (p.m) extra.m = p.m;
          return I.rorelse(axlar, p.kalla, p.text, extra);
        }),
    };
  }
}

/** Övriga enheter i grundläge när en enhet arbetar (t5Parameter_3 N0164–N0170, V.E.P7[49] för X2). */
export function parkerat(): Required<Pick<Axelvarden, 'Z1' | 'Z2' | 'Y3' | 'Z3'>> & { X2: number } {
  return { Z1: param('GEO_SAKER_Z1'), Z2: param('GEO_SAKER_Z2'), Y3: param('GEO_Y3_GND'), Z3: param('GEO_Z3_GND'), X2: param('X2_GND') };
}

/**
 * Axelgränser och kollisionsboxar för ett läge. `ax` = enhetens axlar; övriga axlar står i grundläge.
 * `flaggor` = pneumatiska lägen med Weinmanns namn (t.ex. X_151_Einheit_ist_nicht_oben). Svensk orsak eller null.
 */
export function kontrolleraLage(ax: Axelvarden, flaggor: Record<string, number> = {}): string | null {
  const g = utanforGrans(ax);
  if (g) return `axelgräns: ${g}`;
  const lagen: Record<string, number> = { ...parkerat(), C1: param('GEO_C1_GND'), A1: 90, C2: param('GEO_C2_GND'), Y1: 300, ...flaggor };
  for (const [k, v] of Object.entries(ax)) if (typeof v === 'number') lagen[k] = v;
  const k = kollisionsfri(lagen);
  return k.ok ? null : `kollisionsbox ${k.box}`;
}

/** Överhoppad operation (09 §1.2): en bana utan instruktioner med flaggan, på komponentens X-läge. */
export function overhoppad(verktyg: Verktyg, linje: Verktygslinje, xr: number, text: string): Bana {
  return { verktyg, linje, xrMin: xr, xrMax: xr, text: `ÖVERHOPPAD: ${text}`, ofullstandig: { typ: 'overhoppad', text }, bygg: () => [] };
}
