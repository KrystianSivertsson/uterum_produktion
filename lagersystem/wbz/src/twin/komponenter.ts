/**
 * Byggstenar för tvillingens fysik: pneumatiska cylindrar med gångtid, spännbackar som stannar
 * mot balken, reläer med ställtid, fixdatatider och en händelselogg.
 *
 * Grundregel (01 §14.3): tvillingens gångtider ska vara KORTARE än PLC:ns tidsantaganden,
 * annars anser PLC:n läget klart innan det är fysiskt klart. Varje station anger både sin
 * gångtid och PLC:ns antagande i kommentaren.
 */

import { fixdata } from '../model/maskin.ts';

/** Fixdatatid i ms: tal, "t#2000ms", "T#1100ms", "t#3s", "T#100m". Standardvärdet används om parametern saknas. */
export function fixTidMs(namn: string, standard: number): number {
  const p = fixdata[namn];
  if (!p) return standard;
  if (typeof p.varde === 'number') return p.varde;
  const m = /^t#(\d+(?:\.\d+)?)(ms|s|m|h)$/i.exec(String(p.varde).trim());
  if (!m) {
    const n = Number(p.varde);
    return Number.isFinite(n) ? n : standard;
  }
  const v = Number(m[1]);
  const enhet = m[2].toLowerCase();
  return enhet === 'ms' ? v : enhet === 's' ? v * 1000 : enhet === 'm' ? v * 60000 : v * 3600000;
}

// ── Händelselogg ───────────────────────────────────────────────────────────────

export interface Handelse {
  tid: number;
  del: string;
  text: string;
}

export class Logg {
  readonly rader: Handelse[] = [];
  private readonly max: number;
  constructor(max = 1000) {
    this.max = max;
  }
  skriv(tid: number, del: string, text: string): void {
    this.rader.push({ tid, del, text });
    if (this.rader.length > this.max) this.rader.shift();
  }
}

// ── Pneumatisk cylinder ────────────────────────────────────────────────────────

export interface CylinderDef {
  namn: string;
  /** Gångtid 0 → 1 (ms). */
  tidFram: number;
  /** Gångtid 1 → 0 (ms). */
  tidBak: number;
  /**
   * Läge utan styrsignal: undefined = står kvar (dubbelverkande med 5/3 eller 5/2 med två spolar),
   * 0/1 = fjäderåtergång (enkelverkande, en spole). Fjädern verkar även utan tryckluft.
   */
  fjader?: 0 | 1;
}

/**
 * Cylinder med läge 0…1 och konstant gångtid. Båda spolarna samtidigt → står kvar [T, ventilen i
 * odefinierat läge, 01 §4.4]. Felinjektion: `sparrFram`/`sparrBak` = fastnar i den riktningen.
 */
export class Cylinder {
  readonly def: CylinderDef;
  lage: number;
  sparrFram = false;
  sparrBak = false;

  constructor(def: CylinderDef, start: number = 0) {
    this.def = def;
    this.lage = start;
  }

  set fastnar(v: boolean) {
    this.sparrFram = v;
    this.sparrBak = v;
  }

  steg(dtMs: number, fram: boolean, bak: boolean, luft: boolean): void {
    // Spole utan tryckluft ger ingen kraft; fjädern verkar alltid.
    const f = fram && luft;
    const b = bak && luft;
    let riktning = 0;
    if (f && !b) riktning = 1;
    else if (b && !f) riktning = -1;
    else if (!f && !b && this.def.fjader !== undefined) riktning = this.def.fjader === 1 ? 1 : -1;
    if (riktning > 0 && !this.sparrFram) this.lage = Math.min(1, this.lage + dtMs / this.def.tidFram);
    else if (riktning < 0 && !this.sparrBak) this.lage = Math.max(0, this.lage - dtMs / this.def.tidBak);
  }

  /** Ändläge 0 (indragen/nere/hemma). */
  get vid0(): boolean {
    return this.lage <= 1e-9;
  }
  /** Ändläge 1 (utskjuten/uppe/framme). */
  get vid1(): boolean {
    return this.lage >= 1 - 1e-9;
  }
}

// ── Spännback som stannar mot balken ───────────────────────────────────────────

export interface KloDef {
  namn: string;
  /** Läge helt öppen (mm). */
  oppen: number;
  /** Läge helt stängd utan balk (mm). */
  stangd: number;
  /** Hastighet vid stängning och öppning (mm/s). */
  hastStang: number;
  hastOppna: number;
}

/**
 * Spännback (gripare, spännare) med läge i mm som minskar vid stängning. Stängning stannar vid
 * `kontakt` (balkens mått) om en balk finns mellan backarna, annars vid `stangd`.
 */
export class Klo {
  readonly def: KloDef;
  pos: number;
  fastnar = false;
  /** Balkens mått när backarna ligger an, annars null. */
  kontakt: number | null = null;

  constructor(def: KloDef, start?: number) {
    this.def = def;
    this.pos = start ?? def.oppen;
  }

  steg(dtMs: number, stang: boolean, oppna: boolean, luft: boolean, kontakt: number | null): void {
    this.kontakt = kontakt;
    if (this.fastnar || !luft) return;
    const dt = dtMs / 1000;
    if (stang && !oppna) {
      const mal = kontakt !== null ? Math.max(kontakt, this.def.stangd) : this.def.stangd;
      if (this.pos > mal) this.pos = Math.max(mal, this.pos - this.def.hastStang * dt);
    } else if (oppna && !stang) {
      this.pos = Math.min(this.def.oppen, this.pos + this.def.hastOppna * dt);
    }
  }

  /** Backarna ligger an mot balken. */
  get anligger(): boolean {
    return this.kontakt !== null && this.pos <= this.kontakt + 0.5;
  }
  get helOppen(): boolean {
    return this.pos >= this.def.oppen - 2;
  }
  get helStangd(): boolean {
    return this.pos <= this.def.stangd + 2;
  }
}

// ── Relä med ställtid ──────────────────────────────────────────────────────────

/** Relä vars kontakt följer spolen efter `ms` (både till och från). Under omläggning: `omlagger`. */
export class Rela {
  lage = false;
  private sedan = 0;
  private bor = false;
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  steg(spole: boolean, nu: number): void {
    if (spole !== this.bor) {
      this.bor = spole;
      this.sedan = nu;
    }
    if (this.lage !== this.bor && nu - this.sedan >= this.ms) this.lage = this.bor;
  }
  get omlagger(): boolean {
    return this.lage !== this.bor;
  }
}

/** Fördröjning av ett villkor (TON utan IEC-klass, för tvillingens interna tider). */
export class Fordrojning {
  private sedan: number | null = null;
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  kor(inn: boolean, nu: number): boolean {
    if (!inn) {
      this.sedan = null;
      return false;
    }
    if (this.sedan === null) this.sedan = nu;
    return nu - this.sedan >= this.ms;
  }
}
