/**
 * I/O-avbilden – kontraktet mellan styrningen och anläggningen (tvilling eller riktig I/O).
 *
 * Signalnamnen är Weinmanns variabelnamn ur kartlaggning/03-io-lista.csv
 * (t.ex. `IX_24V_GA_610_S511`, `QX_24N_GA_210_Y511`). Axlarna, som i dag styrs av
 * ISG-NC:n, har virtuella signaler `AX.<axel>.<fält>` (se rorelse-kontraktet i
 * src/core/axel.ts). Riktning ses från styrningen: 'in' skrivs av anläggningen,
 * 'ut' skrivs av styrningen.
 */

export type Signalvarde = boolean | number;
export type Riktning = 'in' | 'ut';
export type Datatyp = 'BOOL' | 'BYTE' | 'WORD' | 'INT' | 'DINT' | 'REAL';

export interface SignalDef {
  namn: string;
  riktning: Riktning;
  typ: Datatyp;
  modul: string;
  /** Adress i Weinmanns PLC (%IX1.0 …) – saknas för virtuella signaler. */
  adress?: string;
  textDe?: string;
  textSv?: string;
  /** Elschemats BMK, t.ex. "=210+V01-B526". */
  bmk?: string;
}

/** En signal: definition, värde och tvingat värde (servicefunktion, bara i tvillingen). Ett uppslag per läsning. */
interface Post {
  def: SignalDef;
  v: Signalvarde;
  tvingad: Signalvarde | undefined;
}

export class IoImage {
  private readonly poster = new Map<string, Post>();

  constructor(defs: Iterable<SignalDef> = []) {
    for (const d of defs) this.definiera(d);
  }

  definiera(d: SignalDef): void {
    if (this.poster.has(d.namn)) return;
    this.poster.set(d.namn, { def: d, v: d.typ === 'BOOL' ? false : 0, tvingad: undefined });
  }

  har(namn: string): boolean {
    return this.poster.has(namn);
  }

  def(namn: string): SignalDef {
    return this.post(namn).def;
  }

  alla(): SignalDef[] {
    return [...this.poster.values()].map((p) => p.def);
  }

  private post(namn: string): Post {
    const p = this.poster.get(namn);
    if (!p) throw new Error(`Okänd signal: ${namn}`);
    return p;
  }

  /** Läs BOOL. Kastar om signalen inte finns – stavfel ska upptäckas i test, inte i drift. */
  x(namn: string): boolean {
    const v = this.las(namn);
    return v === true || (typeof v === 'number' && v !== 0);
  }

  /** Läs tal. */
  n(namn: string): number {
    const v = this.las(namn);
    return typeof v === 'number' ? v : v ? 1 : 0;
  }

  las(namn: string): Signalvarde {
    const p = this.poster.get(namn);
    if (!p) throw new Error(`Okänd signal: ${namn}`);
    return p.tvingad !== undefined ? p.tvingad : p.v;
  }

  skriv(namn: string, v: Signalvarde): void {
    const p = this.poster.get(namn);
    if (!p) throw new Error(`Okänd signal: ${namn}`);
    p.v = v;
  }

  tvinga(namn: string, v: Signalvarde | undefined): void {
    this.post(namn).tvingad = v;
  }

  tvingadeSignaler(): Record<string, Signalvarde> {
    const ut: Record<string, Signalvarde> = {};
    for (const [k, p] of this.poster) if (p.tvingad !== undefined) ut[k] = p.tvingad;
    return ut;
  }

  ogonblicksbild(): Record<string, Signalvarde> {
    const ut: Record<string, Signalvarde> = {};
    for (const [k, p] of this.poster) ut[k] = p.tvingad !== undefined ? p.tvingad : p.v;
    return ut;
  }
}
