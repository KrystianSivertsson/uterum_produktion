/**
 * 710 – X2-griparen och utmatningen (01 §6): horisontell och vertikal spännare, rullbroms,
 * klaffar, utskjutare (motor + broms + hemgivare B107), avlastningsbord, klämning och ljusgaller B553.
 *
 * Fysisk modell:
 *  - X2 horisontell (Y514 spannen / Y513 lösen), givare S513 offen: stäng 400 mm/s (≈ 1,2 s) /
 *    PLC 1000 + 2700 ms; öppna 800 mm/s / PLC 600 ms eller S513. Greppar balken (stark hållare X2)
 *    när backarna ligger an och klon (x2RefU(X2) … +250) har minst 30 mm trä [T].
 *  - X2 vertikal (Y516 spannen / Y515 lösen), givare S515 offen: stäng 400 mm/s / PLC 1500 ms,
 *    öppna 1000 mm/s / PLC 300 ms + S515.
 *  - Rullbromsen Y543 (en spole) upp = håller balken (svag hållare vid u = U_710_START + 150 [T]),
 *    givare S544 "Rollenbremse aus" = nere: 300 / PLC filter 700 ms.
 *  - Klaffar Y542 auf / Y541 ab, givare S542 oben / S541 unten: 1000 ms / PLC larm 4 s.
 *  - Utskjutaren: vevmekanism, ett varv på 2,0 s [T] (PLC larm 5 s). Kontaktorer K106 vor / K107
 *    zurück, motorbromsen K108 måste vara lossad. B107 = hemma (vinkel inom ±4 % av varvet) [T].
 *    Vid halvt varv skjuts balkarna som ligger i linjen på 710-bordet ut (v = 1) om klaffarna är
 *    uppe (bultarna nere, 01 §6.1); annars stoppar bultarna balken.
 *  - Avlastningsbordet Y511 Grundstellung / Y512 Arbeitsstellung, givare S511: 1000 / PLC 2000 ms.
 *  - Ljusgaller B553 vid rullbaneövergången: GED_710_Lichtgittermodus = 1 "hellschaltend" → TRUE = fritt
 *    [V 01 §6.2]. Bryts bara genom felinjektion [T].
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Balkregister } from './balkar.ts';
import type { Matning } from './matning.ts';
import type { Axelpark } from './axlar.ts';
import type { Logg } from './komponenter.ts';
import { Cylinder, Klo } from './komponenter.ts';
import { fixEller } from '../model/maskin.ts';
import { U_BROMS710, U_710_START, X2_KLO_OPPEN, X2_VERT_OPPEN, x2KloU, x2RefU } from './geometri.ts';

export const UTSKJUTARE_VARV_MS = 2000;
export const MIN_TRA_I_X2 = 30;

export class Station710 implements Anlaggningsdel {
  readonly namn = '710';
  readonly horisontal = new Klo({ namn: 'X2 horizontal', oppen: X2_KLO_OPPEN, stangd: 0, hastStang: 400, hastOppna: 800 });
  readonly vertikal = new Klo({ namn: 'X2 vertikal', oppen: X2_VERT_OPPEN, stangd: 0, hastStang: 400, hastOppna: 1000 });
  readonly broms = new Cylinder({ namn: 'Rollenbremse', tidFram: 300, tidBak: 300, fjader: 0 }, 0);
  /** 1 = uppe (bultarna nere), 0 = nere (grundläge). */
  readonly klaffar = new Cylinder({ namn: 'Klappen', tidFram: 1000, tidBak: 1000 }, 0);
  /** 1 = arbetsläge, 0 = grundläge. */
  readonly bord = new Cylinder({ namn: 'Auflagetisch', tidFram: 1000, tidBak: 1000 }, 0);
  klamning = false;
  /** Utskjutarens vinkel i varv 0 … 1 (0 = hemma). */
  vinkel = 0;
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

  get hemma(): boolean {
    return this.vinkel < 0.04 || this.vinkel > 0.96;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    const x2 = this.axlar.pos('X2');
    this.klaffar.fastnar = varld.fel.has('710.klaff_fastnar');

    // X2-griparen
    const [ka, kb] = x2KloU(x2);
    const iKlon = this.balkar.iLinjen().filter((b) => this.balkar.overlapp(b, ka, kb) >= MIN_TRA_I_X2);
    const kontaktB = iKlon.length === 0 ? null : Math.max(...iKlon.map((b) => b.bredd));
    const kontaktH = iKlon.length === 0 ? null : Math.max(...iKlon.map((b) => b.hojd));
    this.horisontal.steg(dtMs, m.ut(io, 'QX_24N_Y2_710_Y514'), m.ut(io, 'QX_24N_Y2_710_Y513'), luft, kontaktB);
    this.vertikal.steg(dtMs, m.ut(io, 'QX_24N_Y2_710_Y516'), m.ut(io, 'QX_24N_Y2_710_Y515'), luft, kontaktH);
    const haller = new Set<string>();
    if (this.horisontal.anligger) {
      for (const b of iKlon) {
        if (!this.balkar.hallsAv(b, 'X2')) this.logg.skriv(nu, '710', `X2 griper balk ${b.id} vid X2 = ${x2.toFixed(1)}`);
        this.balkar.greppa(b, 'X2', x2RefU(x2));
        haller.add(b.id);
      }
    }
    this.balkar.slappAllaUtom('X2', haller);

    // Rullbroms
    this.broms.steg(dtMs, m.ut(io, 'QX_24N_Y2_710_Y543'), false, luft);
    const bromsade = new Set<string>();
    if (this.broms.lage >= 0.9) {
      for (const b of this.balkar.iLinjen()) {
        if (this.balkar.tacker(b, U_BROMS710)) {
          this.balkar.greppa(b, 'broms710', 0);
          bromsade.add(b.id);
        }
      }
    }
    this.balkar.slappAllaUtom('broms710', bromsade);

    // Klaffar, bord, klämning
    this.klaffar.steg(dtMs, m.ut(io, 'QX_24N_Y2_710_Y542'), m.ut(io, 'QX_24N_Y2_710_Y541'), luft);
    this.bord.steg(dtMs, m.ut(io, 'QX_24N_Y2_710_Y512'), m.ut(io, 'QX_24N_Y2_710_Y511'), luft);
    const stang = m.ut(io, 'QX_24N_Y2_710_Y517');
    const losa = m.ut(io, 'QX_24N_Y2_710_Y518');
    if (stang && !losa && luft) this.klamning = true;
    else if (losa && !stang && luft) this.klamning = false;

    // Utskjutaren
    const q101 = !varld.fel.has('710.motorschutz_utskjutare');
    const bromsLoss = m.ut(io, 'QX_24N_Y2_710_K108');
    const vor = m.ut(io, 'QX_24N_Y2_710_K106') && bromsLoss && q101;
    const zurueck = m.ut(io, 'QX_24N_Y2_710_K107') && bromsLoss && q101;
    const steg = dtMs / UTSKJUTARE_VARV_MS;
    const fore = this.vinkel;
    if (vor && !zurueck) {
      let ny = this.vinkel + steg;
      // Felinjektion: mekanismen kärvar efter utskjutningen och når aldrig hemgivaren.
      if (varld.fel.has('710.utskjutare_kommer_inte_hem') && ny > 0.6) ny = Math.max(fore, 0.6);
      if (fore < 0.5 && ny >= 0.5) this.skjutUt(nu);
      this.vinkel = ny >= 1 ? ny - 1 : ny;
    } else if (zurueck && !vor) {
      const ny = this.vinkel - steg;
      this.vinkel = ny < 0 ? ny + 1 : ny;
    }

    // Givare
    const lichtgitterFri = !varld.fel.has('710.ljusgaller_bryts');
    const hellschaltend = fixEller('GED_710_Lichtgittermodus', 1) === 1;
    io.skriv('IX_24V_A4_710_Q65', !varld.fel.has('710.motorschutz_abfuhr'));
    io.skriv('IX_24V_Y2_710_S511', this.bord.vid0);
    io.skriv('IX_24V_Y2_710_S513', this.horisontal.helOppen);
    io.skriv('IX_24V_Y2_710_S515', this.vertikal.helOppen);
    io.skriv('IX_24V_Y2_710_Q101', q101);
    io.skriv('IX_24V_Y2_710_B107', this.hemma);
    io.skriv('IX_24V_Y2_710_S541', this.klaffar.vid0);
    io.skriv('IX_24V_Y2_710_S542', this.klaffar.vid1);
    io.skriv('IX_24V_Y2_710_S544', this.broms.vid0);
    io.skriv('IX_24V_Y2_710_B553', hellschaltend ? lichtgitterFri : !lichtgitterFri);
  }

  private skjutUt(nu: number): void {
    for (const b of this.balkar.varld.balkar) {
      if (!(b.plats === 'bord710' && b.v === 0)) continue;
      if (b.u - b.langd < U_710_START - 1) continue;
      if (this.balkar.hallsAv(b, 'X2')) {
        this.logg.skriv(nu, '710', `Utskjutaren slår i balk ${b.id} som X2 håller`);
        continue;
      }
      if (this.klaffar.lage < 0.9) {
        this.logg.skriv(nu, '710', `Utskjutaren skjuter balk ${b.id} mot bultarna (klaffarna nere)`);
        continue;
      }
      this.balkar.slapp(b, 'broms710');
      b.v = 1;
      b.utfort.push({ tid: nu, typ: 'utskjuten', u: 0, detalj: 'utskjuten till avlastningen' });
      this.logg.skriv(nu, '710', `Balk ${b.id} utskjuten`);
    }
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '710.utskjutare_kommer_inte_hem', text: 'Utskjutaren kommer inte hem (B107 → fel 710/10 efter 5 s)' },
      { id: '710.ljusgaller_bryts', text: 'Ljusgallret B553 bryts (utskjutaren spärras, fel 710/32 efter 3 s)' },
      { id: '710.klaff_fastnar', text: 'Klaffarna fastnar (fel 710/6 eller 710/7 efter 4 s)' },
      { id: '710.motorschutz_utskjutare', text: 'Motorskydd utskjutare Q101 (fel 710/2, kedjereset)' },
      { id: '710.motorschutz_abfuhr', text: 'Motorskydd utmatning Q65 (fel 710/1)' },
    ];
  }
}
