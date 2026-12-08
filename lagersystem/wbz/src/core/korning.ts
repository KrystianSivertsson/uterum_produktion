/**
 * Körmiljön: en deterministisk cykel som först låter anläggningen (tvillingen eller
 * en riktig I/O-adapter) räkna och skriva ingångar, sedan låter styrningen läsa
 * ingångarna och skriva utgångar. Ingen väggklocka – servern bestämmer takten.
 */

import type { IoImage } from './io.ts';

export interface Anlaggning {
  /** Läs utgångar, räkna fysiken dt ms framåt, skriv ingångar. */
  steg(dtMs: number, nu: number, io: IoImage): void;
}

export interface Styrning {
  /** Läs ingångar, kör logiken, skriv utgångar. */
  scan(io: IoImage, nu: number): void;
}

export class Korning {
  nu = 0;
  cykler = 0;

  readonly io: IoImage;
  readonly anlaggning: Anlaggning;
  readonly styrning: Styrning;
  readonly dtMs: number;

  constructor(io: IoImage, anlaggning: Anlaggning, styrning: Styrning, dtMs = 4) {
    this.io = io;
    this.anlaggning = anlaggning;
    this.styrning = styrning;
    this.dtMs = dtMs;
  }

  steg(): void {
    this.nu += this.dtMs;
    this.cykler++;
    this.anlaggning.steg(this.dtMs, this.nu, this.io);
    this.styrning.scan(this.io, this.nu);
  }

  korMs(ms: number): void {
    const slut = this.nu + ms;
    while (this.nu < slut) this.steg();
  }

  /** Kör tills villkoret är sant. Returnerar tiden det tog, eller kastar efter maxMs. */
  korTills(villkor: () => boolean, maxMs: number, beskrivning = 'villkoret'): number {
    const start = this.nu;
    while (!villkor()) {
      if (this.nu - start > maxMs) throw new Error(`Tidsgräns ${maxMs} ms: ${beskrivning} uppfylldes inte (t=${this.nu} ms)`);
      this.steg();
    }
    return this.nu - start;
  }
}
