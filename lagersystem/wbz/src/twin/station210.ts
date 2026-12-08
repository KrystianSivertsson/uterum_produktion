/**
 * 210 – huvudspänningen med mätstation och spånskjutare (01 §5). B526 och K523 finns i matsond.ts.
 *
 * Fysisk modell:
 *  - Horisontalspännaren (Y511 auf / Y512 zu) trycker balken mot rörliga anslaget (Nullkante).
 *    Läget w (mm från Nullkanten) stannar mot balkens bredd när balken ligger i spännområdet
 *    (u 14 966 … 15 366) med minst 20 mm [T], annars går den till helt stängd (≈ 10 mm → bredd < 45,
 *    fel 210/15). Står Nullkanten bak blir w = bredd + 20 mm [T]. Öppen: w = 460 (≥ 440, givare S511).
 *    Gångtid stäng 400 mm/s (≈ 1 s) / PLC 2000 ms; öppna 800 mm/s / PLC väntar på S511.
 *  - Vertikalspännaren (Y513 auf / Y514 zu): höjd h stannar mot balkens höjd; öppen h = 250 (≥ 190).
 *    Stäng 400 mm/s / PLC 1000 ms; öppna 1000 mm/s (balken fri direkt) / PLC 80 ms.
 *  - Analogvärden (KL3062, 0–32767): A546 = (w − 30) · 65,5, A541 = (h + 85) · 65,5
 *    [V GER_210_Getriebefaktor_* = 655, GED_210_*_Offset = 30 / −85, 01 §5.4].
 *  - Nullkante (Y532 vor / Y531 zurück, givare S531 bak): 300 / PLC 500 ms.
 *  - Rullbromsen Y515 (en spole): till efter 50 / PLC 100 ms. Horisontalspännaren an + broms till
 *    → balken står still (stark hållare '210'). Utan broms rullar balken genom spännarna.
 *  - Spånskjutaren (Y571 vor = mot tillförselsidan, Y572 zurück = mot utmatningssidan), givare
 *    S571 vorne / S572 hinten (GED_131_Rest_aufsaegen_ein = 1 < 3, 01 §5.2): 2000 / PLC 5,5 s.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Balkregister } from './balkar.ts';
import type { Matning } from './matning.ts';
import type { Logg } from './komponenter.ts';
import { Cylinder, Klo } from './komponenter.ts';
import {
  GETRIEBE_BREDD,
  GETRIEBE_HOJD,
  H210_OPPEN,
  H210_STANGD,
  NULLKANT_SLAG,
  OFFSET_BREDD,
  OFFSET_HOJD,
  U_210_SLUT,
  U_210_START,
  W210_OPPEN,
  W210_STANGD,
} from './geometri.ts';

/** Minsta överlapp balk–spännare för att spännaren ska ligga an [T]. */
export const MIN_TRA_I_SPANNARE = 20;
/** Mätfel som felinjektionen "fel bredd" lägger på [V scenariot "bredd 15 mm fel", 01 §14.6]. */
export const BREDDFEL_MM = 15;

export function analogBredd(w: number): number {
  return Math.max(0, Math.min(32767, Math.round((w - OFFSET_BREDD) * GETRIEBE_BREDD)));
}
export function analogHojd(h: number): number {
  return Math.max(0, Math.min(32767, Math.round((h - OFFSET_HOJD) * GETRIEBE_HOJD)));
}

export class Station210 implements Anlaggningsdel {
  readonly namn = '210';
  readonly horisontal = new Klo({ namn: 'Spanner 1 horizontal', oppen: W210_OPPEN, stangd: W210_STANGD, hastStang: 400, hastOppna: 800 });
  readonly vertikal = new Klo({ namn: 'Spanner 1 vertikal', oppen: H210_OPPEN, stangd: H210_STANGD, hastStang: 400, hastOppna: 1000 });
  readonly nullkant = new Cylinder({ namn: 'beweglicher Anschlag', tidFram: 300, tidBak: 300 }, 0);
  readonly broms = new Cylinder({ namn: 'Spanner 1 Bremse', tidFram: 50, tidBak: 50, fjader: 0 }, 0);
  /** 1 = mot tillförselsidan (vorne), 0 = mot utmatningssidan (hinten, grundläge). */
  readonly spanskjutare = new Cylinder({ namn: 'Späneschieber', tidFram: 2000, tidBak: 2000 }, 0);
  private readonly balkar: Balkregister;
  private readonly matning: Matning;
  private readonly logg: Logg;
  luft: () => boolean = () => true;

  constructor(balkar: Balkregister, matning: Matning, logg: Logg) {
    this.balkar = balkar;
    this.matning = matning;
    this.logg = logg;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    this.spanskjutare.fastnar = varld.fel.has('210.spaeneschieber_fastnar');

    const iSpannare = this.balkar.iLinjen().filter((b) => this.balkar.overlapp(b, U_210_START, U_210_SLUT) >= MIN_TRA_I_SPANNARE);
    this.nullkant.steg(dtMs, m.ut(io, 'QX_24N_G2_210_Y532'), m.ut(io, 'QX_24N_G2_210_Y531'), luft);
    const nullkantFram = this.nullkant.lage >= 0.99;
    const luftSpann = varld.fel.has('210.spanner_i_luften');
    const kontaktW = luftSpann || iSpannare.length === 0 ? null : Math.max(...iSpannare.map((b) => b.bredd)) + (nullkantFram ? 0 : NULLKANT_SLAG);
    const kontaktH = iSpannare.length === 0 ? null : Math.max(...iSpannare.map((b) => b.hojd));
    this.horisontal.steg(dtMs, m.ut(io, 'QX_24N_G2_210_Y512'), m.ut(io, 'QX_24N_G2_210_Y511'), luft, kontaktW);
    this.vertikal.steg(dtMs, m.ut(io, 'QX_24N_G2_210_Y514'), m.ut(io, 'QX_24N_G2_210_Y513'), luft, kontaktH);
    this.broms.steg(dtMs, m.ut(io, 'QX_24N_G2_210_Y515'), false, luft);
    this.spanskjutare.steg(dtMs, m.ut(io, 'QX_24N_G2_210_Y571'), m.ut(io, 'QX_24N_G2_210_Y572'), luft);

    // Spänd och bromsad → balken står still.
    const haller = new Set<string>();
    if (this.horisontal.anligger && this.broms.lage >= 0.99) {
      for (const b of iSpannare) {
        if (!this.balkar.hallsAv(b, '210')) this.logg.skriv(nu, '210', `Balk ${b.id} spänd och bromsad i 210`);
        this.balkar.greppa(b, '210', 0);
        haller.add(b.id);
      }
    }
    this.balkar.slappAllaUtom('210', haller);

    // Givare
    const bredd = this.horisontal.pos + (varld.fel.has('210.fel_bredd') ? BREDDFEL_MM : 0);
    io.skriv('IX_24V_G2_210_S511', this.horisontal.helOppen);
    io.skriv('IX_24V_G2_210_S531', this.nullkant.vid0);
    io.skriv('IX_24V_G2_210_S571', this.spanskjutare.vid1);
    io.skriv('IX_24V_G2_210_S572', this.spanskjutare.vid0);
    io.skriv('IW_24V_GA_210_A546', analogBredd(bredd));
    io.skriv('IW_24V_GA_210_A541', analogHojd(this.vertikal.pos));
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '210.fel_bredd', text: 'Breddmätningen visar 15 mm för mycket (feedhold + fel 210/16)' },
      { id: '210.spanner_i_luften', text: 'Horisontalspännaren stänger i luften (bredd < 45 → fel 210/15)' },
      { id: '210.spaeneschieber_fastnar', text: 'Spånskjutaren fastnar (fel 210/3, 210/4)' },
    ];
  }
}
