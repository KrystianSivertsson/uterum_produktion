/**
 * Provbänk: tvillingen utan styrning. Tester (och den som vill prova tvillingen för hand) skriver
 * utgångarna direkt i IoImage och kör tiden framåt. Används av tests/twin*.test.ts.
 */

import type { IoImage, Signalvarde } from '../core/io.ts';
import { skapaIo } from '../model/maskin.ts';
import { ax } from '../core/axel.ts';
import { skapaTvilling, EXTRA_SIGNALER } from './anlaggning.ts';
import type { Tvilling } from './anlaggning.ts';

export class Provbank {
  readonly io: IoImage;
  readonly tv: Tvilling;
  readonly dtMs: number;
  nu = 0;

  constructor(dtMs = 4) {
    this.io = skapaIo(EXTRA_SIGNALER);
    this.tv = skapaTvilling();
    this.dtMs = dtMs;
  }

  steg(): void {
    this.nu += this.dtMs;
    this.tv.anlaggning.steg(this.dtMs, this.nu, this.io);
  }

  kor(ms: number): void {
    const slut = this.nu + ms;
    while (this.nu < slut) this.steg();
  }

  /** Kör tills villkoret är sant; returnerar tiden det tog (ms). Kastar efter maxMs. */
  korTills(villkor: () => boolean, maxMs: number, text = 'villkoret'): number {
    const start = this.nu;
    while (!villkor()) {
      if (this.nu - start > maxMs) throw new Error(`Tidsgräns ${maxMs} ms: ${text} (t = ${this.nu} ms)`);
      this.steg();
    }
    return this.nu - start;
  }

  satt(namn: string, v: Signalvarde): void {
    this.io.skriv(namn, v);
  }

  x(namn: string): boolean {
    return this.io.x(namn);
  }

  n(namn: string): number {
    return this.io.n(namn);
  }

  /** Styrspänning och drivning till, som styrningen gör det: K318 tills A315, K348, K358 (03 §5.1). */
  slaTill(): void {
    this.satt('QX_24V_A4_012_K318', true);
    this.korTills(() => this.x('IX_24V_A4_012_A315'), 1000, 'A315');
    this.satt('QX_24V_A4_012_K318', false);
    this.satt('QX_24V_A4_012_K348', true);
    this.korTills(() => this.x('IX_24V_A4_012_A341'), 1000, 'A341');
    this.satt('QX_24V_A4_012_K358', true);
    this.korTills(() => this.tv.sakerhet().drivfrigivning, 1000, 'drivfrigivning');
  }

  /** Frige axlar och vänta på REDO. */
  frige(...axlar: string[]): void {
    for (const a of axlar) this.satt(ax(a, 'FRIGIV'), true);
    this.korTills(() => axlar.every((a) => this.x(ax(a, 'REDO'))), 2000, `REDO ${axlar.join(',')}`);
  }

  /** Positionera en axel och vänta på KLAR (START-flank). */
  kora(axel: string, mal: number, opt: { hast?: number; matning?: boolean; maxMs?: number } = {}): number {
    this.satt(ax(axel, 'MAL'), mal);
    this.satt(ax(axel, 'HAST'), opt.hast ?? 0);
    this.satt(ax(axel, 'MATNING'), opt.matning ?? false);
    this.satt(ax(axel, 'START'), true);
    this.steg();
    this.satt(ax(axel, 'START'), false);
    const t = this.korTills(
      () => !this.x(ax(axel, 'RORELSE')) && (this.x(ax(axel, 'KLAR')) || this.x(ax(axel, 'MATT')) || this.x(ax(axel, 'FEL'))),
      opt.maxMs ?? 60000,
      `${axel} → ${mal}`,
    );
    return t + this.dtMs;
  }
}
