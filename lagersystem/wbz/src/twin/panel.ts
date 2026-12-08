/**
 * Manöverpanelen 017-A3 (IO-Link, FB_00_IOLinkMultiController, 03 §2.4). Gränssnittets knappar
 * trycks "som en människa": ingången ligger en stund och släpps sedan.
 *
 * Knappbitar (OUTB_ButtonsPressed.n) [V 03 §2.4]:
 *   0 Maschine aus · 1 Steuerspannung ein · 2 ECO · 3 Reset/Störung quittieren ·
 *   4 Vorschub aus = Zyklus Stop (PLC: GX_017_Taster_Zyklus_Stop := NOT bit4) · 5 Vorschub ein = Zyklus Start.
 * Nyckelbrytaren OUTX_KeySwitch: positiv flank växlar Hand/Automatik, första cykeln är Hand
 * [V 03 §2.4, PIQ_017_5008_00]. Tvillingen håller reda på läget och pulsar bara när det ska bytas.
 * OUTX_EmergencyStop = nödstoppsknappen intryckt (bara status, kretsen är hårdkopplad, 03 §4).
 * OUTD_ActualPoti = override-ratten 0…100 %.
 *
 * Knapp → ingång:
 *   styrspanningTill → bit 1;  drivTill → bit 1 [T: drivningen slås till automatiskt när
 *   styrspänningen är till (F_012_Einschaltung_Antrieb, 03 §2.3); "Steuerspannung ein" nollställer
 *   avstängningsminnet];  zyklusStart → bit 5;  zyklusStopp → bit 4;  kvittera → bit 3;
 *   programavbrott → bit 4 hålls 2,5 s, släpps 0,2 s och trycks igen 0,3 s [T: GT_001_Programmabbruch
 *   2 s, tolkningen i 03 §5.2 är osäker – sekvensen täcker båda tolkningarna];
 *   hand / automatik → nyckelbrytarpuls 0,2 s om läget ska bytas.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Knapp } from '../server/protokoll.ts';

/** Hur länge en knapp hålls [T]. */
export const KNAPP_MS = 300;
export const NYCKEL_MS = 200;
const BITAR = 6;

interface Tryck {
  bit: number;
  fran: number;
  till: number;
}

export class Panel implements Anlaggningsdel {
  readonly namn = 'panel';
  nyckelLage: 'hand' | 'automatik' = 'hand';
  override = 100;
  private readonly tryck: Tryck[] = [];
  private nyckel: { fran: number; till: number } | null = null;
  private readonly varld: Varld;
  private readonly nodstopp: () => boolean;

  constructor(varld: Varld, nodstopp: () => boolean) {
    this.varld = varld;
    this.nodstopp = nodstopp;
  }

  knapp(k: Knapp): void {
    const t = this.varld.nu;
    const tryck = (bit: number, fran: number, ms: number) => this.tryck.push({ bit, fran: t + fran, till: t + fran + ms });
    switch (k) {
      case 'styrspanningTill':
      case 'drivTill':
        tryck(1, 0, KNAPP_MS);
        break;
      case 'zyklusStart':
        tryck(5, 0, KNAPP_MS);
        break;
      case 'zyklusStopp':
        tryck(4, 0, KNAPP_MS);
        break;
      case 'kvittera':
        tryck(3, 0, KNAPP_MS);
        break;
      case 'programavbrott':
        tryck(4, 0, 2500);
        tryck(4, 2700, KNAPP_MS);
        break;
      case 'hand':
      case 'automatik':
        if (this.nyckelLage !== k) {
          this.nyckelLage = k;
          this.nyckel = { fran: t, till: t + NYCKEL_MS };
        }
        break;
    }
  }

  /** Ett nyckelvrid utan att tvillingen ändrar sitt läge (om styrningen och tvillingen kommit ur takt). */
  nyckelPuls(): void {
    this.nyckel = { fran: this.varld.nu, till: this.varld.nu + NYCKEL_MS };
  }

  steg(_dtMs: number, nu: number, io: IoImage): void {
    let mask = 0;
    for (let b = 0; b < BITAR; b++) {
      const intryckt = this.tryck.some((t) => t.bit === b && t.fran <= nu && nu < t.till);
      if (intryckt) mask |= 1 << b;
      io.skriv(`LFB_IOLinkMultiController.OUTB_ButtonsPressed.${b}`, intryckt);
    }
    for (let i = this.tryck.length - 1; i >= 0; i--) if (this.tryck[i].till <= nu) this.tryck.splice(i, 1);
    const nyckel = this.nyckel !== null && this.nyckel.fran <= nu && nu < this.nyckel.till;
    if (this.nyckel && this.nyckel.till <= nu) this.nyckel = null;
    io.skriv('IB_FBD_A_017_A3_1', mask);
    io.skriv('IB_FBD_A_017_A3_2', 0);
    io.skriv('IB_FBD_A_017_A3_3', this.override);
    io.skriv('IB_FBD_A_017_A3_4', 0);
    io.skriv('LFB_IOLinkMultiController.OUTD_ActualPoti', this.override);
    io.skriv('LFB_IOLinkMultiController.OUTX_KeySwitch', nyckel);
    io.skriv('LFB_IOLinkMultiController.OUTX_EmergencyStop', this.nodstopp());
  }
}
