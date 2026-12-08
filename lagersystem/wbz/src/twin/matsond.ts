/**
 * Mätljustastrarna B523 (på X1) och B526 (i 210) och NC:ns mätingång för X1.
 *
 * Mätingången kopplas som i maskinen via reläerna (01 §4.4.6, §14.3):
 *   K523 "Messeinrichtung umschalten" (QX_24V_G2_210_K523): av = B523, till = B526.
 *   K522 "Messsignal invertieren"     (QX_24V_Z2_610_K522): till = signalen inverteras.
 *   M462 (läge 1): B523 rak  · M463 (läge 2): B526 · M464 (läge 3): B523 inverterad.
 * Båda reläerna till: B526 inverterad [T – PLC:n sätter aldrig båda]. Under omläggning är
 * mätingången öppen (falsk) [T]. Reläernas ställtid är 20 ms [T, PLC:n väntar 1,1 s:
 * GET_610_Zufuhr_Messfahrt_Umschaltzeit].
 *
 * Givarna (01 §14.3): B523 = trä under tastern på u = X1 (TRUE = ser trä, V.E.61 "1=sieht", 01 §9.3);
 * B526 = trä vid u = 14 966 (TRUE = belagd, 01 §5.2/§9.3 polariteter). Mätsignalen räknas för ett
 * hypotetiskt X1-läge så att flanken kan hittas exakt inom cykeln: balkar som X1 håller flyttas med.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Balkregister } from './balkar.ts';
import { Rela } from './komponenter.ts';
import { U_B526 } from './geometri.ts';

/** Reläernas ställtid [T]. */
export const MATRELA_MS = 20;

export class Matsond implements Anlaggningsdel {
  readonly namn = 'matsond';
  private readonly balkar: Balkregister;
  private readonly varld: Varld;
  readonly k522 = new Rela(MATRELA_MS);
  readonly k523 = new Rela(MATRELA_MS);
  /** X1-läget som balkarnas u motsvarar (sätts av anläggningen innan axlarna rör sig). */
  x1Ref = 0;

  constructor(balkar: Balkregister, varld: Varld) {
    this.balkar = balkar;
    this.varld = varld;
  }

  steg(_dtMs: number, nu: number, io: IoImage): void {
    // 24V-utgångar (före nödstopp), alltid matade (05 §6.4).
    this.k522.steg(io.x('QX_24V_Z2_610_K522'), nu);
    this.k523.steg(io.x('QX_24V_G2_210_K523'), nu);
  }

  /** B523 om X1 stod på x (balkar som X1 håller flyttas med x − x1Start). */
  b523(x: number, x1Start: number = x): boolean {
    if (this.varld.fel.has('610.b523_belagd')) return true;
    const skift = x - x1Start;
    for (const b of this.balkar.iLinjen()) {
      const s = this.balkar.hallsAv(b, 'X1') ? skift : 0;
      if (b.u - b.langd + s <= x && x <= b.u + s) return true;
    }
    return false;
  }

  /** B526 om X1 stod på x. */
  b526(x: number, x1Start: number = x): boolean {
    if (this.varld.fel.has('210.b526_belagd')) return true;
    const skift = x - x1Start;
    for (const b of this.balkar.iLinjen()) {
      const s = this.balkar.hallsAv(b, 'X1') ? skift : 0;
      if (b.u - b.langd + s <= U_B526 && U_B526 <= b.u + s) return true;
    }
    return false;
  }

  /** NC:ns mätingång för X1 (efter K522/K523). */
  signal(x: number, x1Start: number): boolean {
    if (this.k522.omlagger || this.k523.omlagger) return false;
    let s = this.k523.lage ? this.b526(x, x1Start) : this.b523(x, x1Start);
    if (this.k522.lage) s = !s;
    return s;
  }

  /** Läget som tolkning: 1 = B523 rak, 2 = B526, 3 = B523 inverterad, 0 = omläggning/okänt. */
  get lage(): number {
    if (this.k522.omlagger || this.k523.omlagger) return 0;
    if (this.k523.lage) return this.k522.lage ? 0 : 2;
    return this.k522.lage ? 3 : 1;
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '610.b523_belagd', text: 'B523 (balkände X1) belagd/smutsig – ser trä hela tiden' },
      { id: '210.b526_belagd', text: 'B526 (balkbörjan 210) belagd/smutsig – ser trä hela tiden' },
    ];
  }
}
