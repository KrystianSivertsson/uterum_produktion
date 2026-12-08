/**
 * Deklarativa tillståndsmaskiner – ersätter Weinmanns stegkedjor (CASE-satser med
 * stegnummer S000…S300). En maskin är data: tillstånd med utgångar, villkorade
 * övergångar och tidsgräns med larm. Samma definition körs i styrningen, ritas i
 * gränssnittet och kan senare översättas till IEC 61131-3 ST.
 *
 * Semantik per scan (som en Moore-maskin):
 *  1. Är maskinen återställd (aterstall) går den till starttillståndet.
 *  2. Övergångarna i aktivt tillstånd prövas i ordning; första sanna vinner.
 *     Högst EN övergång per scan – som en stegkedja i PLC:n.
 *  3. Tidsgränsen prövas om ingen övergång tog: larm + ev. feltillstånd.
 *  4. Aktivt tillstånds `utgangar` körs varje scan (även direkt efter övergång).
 */

export interface Overgang<C> {
  till: string;
  /** Kort text till diagrammet, t.ex. "B512 balk vid stopp". */
  text: string;
  nar: (c: C) => boolean;
  /** Körs en gång när övergången tas. */
  vid?: (c: C) => void;
}

export interface Tidsgrans {
  ms: number;
  /** Larmnyckel "MU/nr", t.ex. "618/2". */
  larm?: string;
  /** Tillstånd att gå till när tiden gått ut (annars blir maskinen kvar). */
  till?: string;
}

export interface TillstandDef<C> {
  id: string;
  /** Weinmanns stegnummer om det finns (S110 …) – för spårbarhet mot kartläggningen. */
  steg?: string;
  text: string;
  utgangar?: (c: C) => void;
  /** Körs en gång när tillståndet aktiveras. */
  vidIntrade?: (c: C) => void;
  tidsgrans?: Tidsgrans;
  overgangar: Overgang<C>[];
}

export interface TillstandsmaskinDef<C> {
  namn: string;
  start: string;
  tillstand: TillstandDef<C>[];
}

export interface Bytesrad {
  tid: number;
  fran: string;
  till: string;
  orsak: string;
}

export type LarmSkickare = (nyckel: string, info?: string) => void;

export class Tillstandsmaskin<C> {
  readonly def: TillstandsmaskinDef<C>;
  aktivt: string;
  sedan = 0;
  readonly historik: Bytesrad[] = [];
  private readonly karta = new Map<string, TillstandDef<C>>();
  private tidsgransUtlost = false;
  private forstaScan = true;

  private readonly larm: LarmSkickare;

  constructor(def: TillstandsmaskinDef<C>, larm: LarmSkickare = () => {}) {
    this.def = def;
    this.larm = larm;
    for (const t of def.tillstand) {
      if (this.karta.has(t.id)) throw new Error(`${def.namn}: dubbelt tillstånd ${t.id}`);
      this.karta.set(t.id, t);
    }
    for (const t of def.tillstand) {
      for (const o of t.overgangar) {
        if (!this.karta.has(o.till)) throw new Error(`${def.namn}: ${t.id} → okänt tillstånd ${o.till}`);
      }
      if (t.tidsgrans?.till && !this.karta.has(t.tidsgrans.till)) {
        throw new Error(`${def.namn}: ${t.id} tidsgräns → okänt tillstånd ${t.tidsgrans.till}`);
      }
    }
    if (!this.karta.has(def.start)) throw new Error(`${def.namn}: okänt starttillstånd ${def.start}`);
    this.aktivt = def.start;
  }

  get tillstand(): TillstandDef<C> {
    return this.karta.get(this.aktivt)!;
  }

  tidI(nu: number): number {
    return nu - this.sedan;
  }

  ar(...id: string[]): boolean {
    return id.includes(this.aktivt);
  }

  aterstall(nu: number, orsak = 'återställd'): void {
    if (this.aktivt !== this.def.start) this.byt(this.def.start, nu, orsak, undefined);
  }

  scan(c: C, nu: number): void {
    if (this.forstaScan) {
      this.forstaScan = false;
      this.sedan = nu;
      this.tillstand.vidIntrade?.(c);
    }
    const t = this.tillstand;
    let tog = false;
    for (const o of t.overgangar) {
      if (o.nar(c)) {
        o.vid?.(c);
        this.byt(o.till, nu, o.text, c);
        tog = true;
        break;
      }
    }
    if (!tog && t.tidsgrans && !this.tidsgransUtlost && nu - this.sedan >= t.tidsgrans.ms) {
      this.tidsgransUtlost = true;
      if (t.tidsgrans.larm) this.larm(t.tidsgrans.larm, `${this.def.namn} ${t.steg ?? t.id}: tidsgräns ${t.tidsgrans.ms} ms`);
      if (t.tidsgrans.till) this.byt(t.tidsgrans.till, nu, `tidsgräns ${t.tidsgrans.ms} ms`, c);
    }
    this.tillstand.utgangar?.(c);
  }

  private byt(till: string, nu: number, orsak: string, c: C | undefined): void {
    this.historik.push({ tid: nu, fran: this.aktivt, till, orsak });
    if (this.historik.length > 200) this.historik.shift();
    this.aktivt = till;
    this.sedan = nu;
    this.tidsgransUtlost = false;
    if (c !== undefined) this.tillstand.vidIntrade?.(c);
  }

  /** Beskrivning för gränssnittets diagram (inga funktioner). */
  beskriv(): {
    namn: string;
    start: string;
    tillstand: { id: string; steg?: string; text: string; tidsgrans?: Tidsgrans; overgangar: { till: string; text: string }[] }[];
  } {
    return {
      namn: this.def.namn,
      start: this.def.start,
      tillstand: this.def.tillstand.map((t) => ({
        id: t.id,
        steg: t.steg,
        text: t.text,
        tidsgrans: t.tidsgrans,
        overgangar: t.overgangar.map((o) => ({ till: o.till, text: o.text })),
      })),
    };
  }
}
