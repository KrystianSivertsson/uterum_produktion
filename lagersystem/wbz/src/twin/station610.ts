/**
 * 610 – tillförsel: X1-griparen (horisontell spännare), anslagslisterna, hållcylindern och den
 * horisontella rullen (01 §4). B523 och mätreläet K522 finns i matsond.ts.
 *
 * Fysisk modell:
 *  - X1-griparen: backar som stängs (Y511 "spannen") mot balkens bredd eller helt (S511 "helt
 *    stängd" = ingen balk, 01 §4.2) och öppnas (Y512 "lösen") till helt öppen (S512). Balken greppas
 *    när backarna ligger an och klon (X1 + 20 … X1 + 820, geometri.ts) har minst 30 mm trä [T].
 *    Gångtid stäng ≈ 1,2 s / PLC 3700 ms (2000 + 1700 Winterbetrieb); öppna ≈ 0,8 s / M459 väntar på S512.
 *  - Anslagslisten (huvud) Y513/Y514, givare S514 nere: upp 1200 / PLC 2000 ms, ned 800 ms (QM467 S514 + 3,5 s).
 *  - Anslagslisten fram Y515/Y516, givare S516 nere: upp 600 / PLC 1000 ms, ned 500 ms.
 *  - Hållcylindern Y518 (en spole, 24V, fjäder ned), givare S518 nere: upp 300 / PLC 500 ms.
 *    Uppe håller den balken på rullbanan vid u = 13 450 [T] (svag hållare).
 *  - Horisontella rullen Y561 (en spole, fjäder tillbaka), givare S561 grundläge: 300 / PLC 500 ms.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Balkregister } from './balkar.ts';
import type { Matning } from './matning.ts';
import type { Axelpark } from './axlar.ts';
import type { Logg } from './komponenter.ts';
import { Cylinder, Klo } from './komponenter.ts';
import { U_HALLCYLINDER, X1_KLO_OPPEN, x1KloU } from './geometri.ts';

/** Minsta trä i klon för att greppet ska hålla [T]. */
export const MIN_TRA_I_KLO = 30;

export class Station610 implements Anlaggningsdel {
  readonly namn = '610';
  readonly gripare = new Klo({ namn: 'X1-gripare', oppen: X1_KLO_OPPEN, stangd: 0, hastStang: 400, hastOppna: 600 });
  readonly list = new Cylinder({ namn: 'Anschlagleiste', tidFram: 1200, tidBak: 800 }, 0);
  readonly listFram = new Cylinder({ namn: 'Anschlagleiste vorn', tidFram: 600, tidBak: 500 }, 0);
  readonly hall = new Cylinder({ namn: 'Holz-Bremszylinder', tidFram: 300, tidBak: 300, fjader: 0 }, 0);
  readonly rulle = new Cylinder({ namn: 'Horizontale Rolle', tidFram: 300, tidBak: 300, fjader: 0 }, 0);
  private readonly balkar: Balkregister;
  private readonly matning: Matning;
  private readonly axlar: Axelpark;
  private readonly logg: Logg;
  luft: () => boolean = () => true;

  constructor(balkar: Balkregister, matning: Matning, axlar: Axelpark, logg: Logg) {
    this.balkar = balkar;
    this.matning = matning;
    this.axlar = axlar;
    this.logg = logg;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    const x1 = this.axlar.pos('X1');
    this.gripare.fastnar = varld.fel.has('610.greifer_fastnar');
    this.list.sparrBak = varld.fel.has('610.anschlagleiste_fastnar');

    // X1-griparen
    const [ka, kb] = x1KloU(x1);
    const iKlon = this.balkar.iLinjen().filter((b) => this.balkar.overlapp(b, ka, kb) >= MIN_TRA_I_KLO);
    const kontakt = varld.fel.has('610.greifer_ohne_balk') || iKlon.length === 0 ? null : Math.max(...iKlon.map((b) => b.bredd));
    const spann = m.ut(io, 'QX_24N_Z2_610_Y511');
    const loes = m.ut(io, 'QX_24N_Z2_610_Y512');
    this.gripare.steg(dtMs, spann, loes, luft, kontakt);
    const haller = new Set<string>();
    if (this.gripare.anligger) {
      for (const b of iKlon) {
        if (b.bredd >= this.gripare.pos - 0.5) {
          if (!this.balkar.hallsAv(b, 'X1')) this.logg.skriv(nu, '610', `X1 griper balk ${b.id} vid X1 = ${x1.toFixed(1)}`);
          this.balkar.greppa(b, 'X1', x1);
          haller.add(b.id);
        }
      }
    }
    this.balkar.slappAllaUtom('X1', haller);

    // Anslagslister, hållcylinder, rulle
    this.list.steg(dtMs, m.ut(io, 'QX_24N_Z2_610_Y513'), m.ut(io, 'QX_24N_Z2_610_Y514'), luft);
    this.listFram.steg(dtMs, m.ut(io, 'QX_24N_Z2_610_Y515'), m.ut(io, 'QX_24N_Z2_610_Y516'), luft);
    this.hall.steg(dtMs, m.ut(io, 'QX_24V_Z2_610_Y518'), false, luft);
    this.rulle.steg(dtMs, m.ut(io, 'QX_24N_Z2_610_Y561'), false, luft);

    const hallna = new Set<string>();
    if (this.hall.lage >= 0.9) {
      for (const b of this.balkar.iLinjen()) {
        if (b.plats === 'rullbana610' && this.balkar.tacker(b, U_HALLCYLINDER)) {
          this.balkar.greppa(b, 'hall610', 0);
          hallna.add(b.id);
        }
      }
    }
    this.balkar.slappAllaUtom('hall610', hallna);

    // Givare
    io.skriv('IX_24V_Z2_610_S511', this.gripare.helStangd);
    io.skriv('IX_24V_Z2_610_S512', this.gripare.helOppen);
    io.skriv('IX_24V_Z2_610_S514', this.list.vid0);
    io.skriv('IX_24V_Z2_610_S516', this.listFram.vid0);
    io.skriv('IX_24V_Z2_610_S518', this.hall.vid0);
    io.skriv('IX_24V_Z2_610_S561', this.rulle.vid0);
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '610.greifer_ohne_balk', text: 'X1-griparen greppar inte balken (stänger helt, S511 → fel 610/2 efter 5 s)' },
      { id: '610.greifer_fastnar', text: 'X1-griparen fastnar (öppnar/stänger inte, fel 610/1)' },
      { id: '610.anschlagleiste_fastnar', text: 'Anslagslisten hänger kvar uppe (fel 610/4 efter 6 s)' },
    ];
  }
}
