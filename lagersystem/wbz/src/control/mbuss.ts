/**
 * M-funktionsbussen: protokollet mellan sekvensen (som ersätter NC-makrona t5*)
 * och stationerna (som ersätter PLC-modulerna). Det är samma protokoll som
 * GAX_M/GAX_QM i Weinmanns PLC (01 §10.1, 03 §2), nivåbaserat:
 *
 *   sekvens: begar(M)      → M ligger på
 *   station: kvittens = sant när villkoret i 01 §10.1 är uppfyllt → QM sätts
 *   sekvens: ser QM, släpper M (slapp)
 *   buss:    QM faller när M är släppt
 *
 * Varje M-funktion har exakt EN ägare (station) som registrerar en kvittensfunktion.
 * Att använda Weinmanns M-nummer (m1-tabellen, data/mfunktioner.json) gör allt
 * spårbart mot kartläggningen, och gör att HOMAG:s NC-program senare kan köras mot
 * samma stationer via en ISG-tolk (fas 3).
 *
 * Stationerna läser `aktiv(m)` för att veta att M ligger på (t.ex. M292 = spänn 210)
 * och utför handlingen; kvittensfunktionen säger när den är klar.
 */

import { mfunktioner } from '../model/maskin.ts';

export interface MAgare {
  /** Stationens namn, t.ex. "210". */
  station: string;
  /** Sant när M-funktionen är utförd (kvittensvillkoret). Anropas varje scan medan M ligger på. */
  kvittens: () => boolean;
  /** Kort beskrivning av vad M gör i den egna styrningen. */
  text: string;
}

export interface MStatus {
  m: number;
  station: string;
  text: string;
  kom: number;
  kvitterad: boolean;
}

export class MBuss {
  private readonly agare = new Map<number, MAgare>();
  private readonly begarda = new Map<number, number>(); // m → tid
  private readonly kvitterade = new Set<number>();
  /** M-funktioner som begärts utan ägare – syns som larm WBZ/901. */
  readonly utanAgare = new Set<number>();

  registrera(m: number, a: MAgare): void {
    const finns = this.agare.get(m);
    if (finns) throw new Error(`M${m} har redan ägare ${finns.station} (försök: ${a.station})`);
    this.agare.set(m, a);
  }

  harAgare(m: number): boolean {
    return this.agare.has(m);
  }

  /** Sekvensen begär M (nivå). Upprepade anrop är ofarliga. */
  begar(m: number, nu: number): void {
    if (!this.begarda.has(m)) this.begarda.set(m, nu);
    if (!this.agare.has(m)) this.utanAgare.add(m);
  }

  /** Sekvensen släpper M efter att ha sett kvittensen. */
  slapp(m: number): void {
    this.begarda.delete(m);
  }

  /** Stationens fråga: ligger M på just nu? */
  aktiv(m: number): boolean {
    return this.begarda.has(m);
  }

  /** Sekvensens fråga: är M kvitterad? */
  kvitterad(m: number): boolean {
    return this.kvitterade.has(m);
  }

  /** Körs en gång per scan EFTER stationerna: räknar fram kvittenserna. */
  scan(): void {
    for (const m of [...this.kvitterade]) if (!this.begarda.has(m)) this.kvitterade.delete(m);
    for (const m of this.begarda.keys()) {
      const a = this.agare.get(m);
      if (a && !this.kvitterade.has(m) && a.kvittens()) this.kvitterade.add(m);
    }
  }

  /** Programavbrott: släpp allt. */
  rensa(): void {
    this.begarda.clear();
    this.kvitterade.clear();
  }

  status(): MStatus[] {
    return [...this.begarda.entries()].map(([m, kom]) => ({
      m,
      station: this.agare.get(m)?.station ?? '–',
      text: this.agare.get(m)?.text ?? weinmannText(m),
      kom,
      kvitterad: this.kvitterade.has(m),
    }));
  }

  agarlista(): { m: number; station: string; text: string; weinmann: string }[] {
    return [...this.agare.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([m, a]) => ({ m, station: a.station, text: a.text, weinmann: weinmannText(m) }));
  }
}

export function weinmannText(m: number): string {
  return mfunktioner.find((f) => f.m === m)?.text ?? `M${m}`;
}
