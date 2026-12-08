/**
 * 618 – automatisk tvärtransport / avskiljning (01 §3).
 *
 * Fysisk modell [T där inget annat anges]:
 *  - Bandet (K105 fram, K106 back, reverserbar motor) flyttar balkarna på bordet i v med V_BAND.
 *    Balkar packas mot varandra; stopparna (uppe) stoppar den främsta vid v = 0.
 *  - Svängspännaren (lyft Y531/Y532, vridning Y533/Y534) håller balken vid stoppet när den är vriden
 *    fram och nere. Stödet (Y535/Y537) uppe håller också balken vid stoppet (lyfter den från bandet).
 *  - Passage över stopplinjen kräver stoppare nere OCH lyftskenor uppe ("bro" till rullbanan).
 *    När balkens bakkant passerat v = 0 ligger den på rullbanan 610 (B513).
 *    Bakåt (Umkanten, Ausfördern): en balk på rullbanan som ingen håller går tillbaka upp på bordet
 *    med skenor uppe, stoppare nere och band back.
 *  - Lyftskenorna (Y521 upp, Y522 ned, 11 st med givare "unten" S522–S526, S541–S546) är var för sig
 *    cylindrar så att en kan hänga kvar uppe (felinjektion).
 *  - Lyftskenor uppe medan X1 står i spärrzonen X1 < Xe = SWE+ − 900 → kollision, X1 får FEL.
 *
 * Gångtider (tvilling / PLC:ns antagande, 01 §3.4 och §14.3; Winterbetrieb = 2):
 *   stoppare upp 900 / 1200 ms, ned 1600 / 2200 ms; svängspännare upp 1800 / 2400, ned 2200 / 3000;
 *   vridning 600 / 800 ms; stöd 600 / 800 ms; lyftskenor upp 300 / 400 ms, ned 500 ms (givare, larm efter 5 s).
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Balk, Varld } from '../core/delar.ts';
import type { Balkregister } from './balkar.ts';
import type { Matning } from './matning.ts';
import type { Axelpark } from './axlar.ts';
import type { Logg } from './komponenter.ts';
import { Cylinder } from './komponenter.ts';
import {
  LUCKA_MIN,
  U_GIVARE_618,
  U_LAGG_FRAMANDE,
  V_B512,
  V_BAND,
  V_BORD_DJUP,
  V_LAGG,
  X1_XE_SCHWINGE,
  U_618_START,
} from './geometri.ts';

const SCHWINGE_GIVARE = [
  'IX_24V_Q2_618_S522',
  'IX_24V_Q2_618_S523',
  'IX_24V_Q2_618_S524',
  'IX_24V_Q2_618_S525',
  'IX_24V_Q2_618_S526',
  'IX_24V_Q2_618_S541',
  'IX_24V_Q2_618_S542',
  'IX_24V_Q2_618_S543',
  'IX_24V_Q2_618_S544',
  'IX_24V_Q2_618_S545',
  'IX_24V_Q2_618_S546',
];
/** Lyftskenor som kan hänga kvar (felinjektion): 1 → meddelande 5, 6 → 10, 11 → 55 (01 §3.5). */
export const HANGANDE_SKENOR = [1, 6, 11];

export class Station618 implements Anlaggningsdel {
  readonly namn = '618';
  readonly stopper = new Cylinder({ namn: 'Stopper', tidFram: 900, tidBak: 1600 }, 1);
  readonly schwenkHub = new Cylinder({ namn: 'Schwenkspanner auf/ab', tidFram: 1800, tidBak: 2200 }, 1);
  readonly schwenkDreh = new Cylinder({ namn: 'Schwenkspanner drehen', tidFram: 600, tidBak: 600 }, 0);
  readonly stod = new Cylinder({ namn: 'Werkstückunterstützung', tidFram: 600, tidBak: 600 }, 0);
  readonly schwingor: Cylinder[] = Array.from({ length: 11 }, (_, i) => new Cylinder({ namn: `Anhebeschiene ${i + 1}`, tidFram: 300, tidBak: 500 }, 0));
  /** Bandets rörelse: −1 fram (mot stoppet), +1 back, 0 står. */
  band = 0;
  private kollisionLoggad = false;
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

  /** Lägg en balk på bordet (operatören), bakom de som redan ligger där. */
  laggBalk(langd: number, bredd: number, hojd: number, framande: number = U_LAGG_FRAMANDE): Balk {
    const pa = this.pabordet();
    const v = Math.max(V_LAGG, ...pa.map((b) => b.v + b.bredd + 50));
    if (v + bredd > V_BORD_DJUP) throw new Error(`618-bordet är fullt (v = ${v.toFixed(0)} mm)`);
    if (framande - langd < U_618_START - 2000) throw new Error(`Balken (${langd} mm) är för lång för 618-bordet`);
    return this.balkar.ny(langd, bredd, hojd, framande, v, 'bord618');
  }

  pabordet(): Balk[] {
    return this.balkar.varld.balkar.filter((b) => b.plats === 'bord618').sort((a, b) => a.v - b.v);
  }

  /** Balken vid stoppet (B512:s läge). */
  vidStopp(): Balk | undefined {
    return this.pabordet().find((b) => b.v <= V_B512 && V_B512 < b.v + b.bredd);
  }

  private hallenVidStopp(b: Balk): boolean {
    if (!(b.v <= V_B512)) return false;
    const spanner = this.schwenkDreh.vid1 && this.schwenkHub.vid0;
    const stodUppe = this.stod.vid1;
    return spanner || stodUppe;
  }

  private get skenorUppe(): boolean {
    return this.schwingor.every((s) => s.lage >= 0.9);
  }
  private get passageMojlig(): boolean {
    return this.stopper.lage <= 0.1 && this.skenorUppe;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    // Felinjektion
    this.stopper.fastnar = varld.fel.has('618.stopper_fastnar');
    this.schwenkHub.fastnar = varld.fel.has('618.schwenkspanner_fastnar');
    for (const k of HANGANDE_SKENOR) this.schwingor[k - 1].sparrBak = varld.fel.has(`618.schwinge_${k}_haengt`);

    // Ventiler (24N på 618-BC10)
    this.stopper.steg(dtMs, m.ut(io, 'QX_24N_Q2_618_Y514'), m.ut(io, 'QX_24N_Q2_618_Y515'), luft);
    this.schwenkHub.steg(dtMs, m.ut(io, 'QX_24N_Q2_618_Y531'), m.ut(io, 'QX_24N_Q2_618_Y532'), luft);
    this.schwenkDreh.steg(dtMs, m.ut(io, 'QX_24N_Q2_618_Y533'), m.ut(io, 'QX_24N_Q2_618_Y534'), luft);
    this.stod.steg(dtMs, m.ut(io, 'QX_24N_Q2_618_Y535'), m.ut(io, 'QX_24N_Q2_618_Y537'), luft);
    const upp = m.ut(io, 'QX_24N_Q2_618_Y521');
    const ned = m.ut(io, 'QX_24N_Q2_618_Y522');
    for (const s of this.schwingor) s.steg(dtMs, upp, ned, luft);

    // Bandmotor (kontaktorer K105/K106, motorskydd Q101)
    const motorOk = !varld.fel.has('618.band_motorschutz') && !varld.fel.has('618.motorschutz_zufuhr');
    const fram = m.ut(io, 'QX_24N_Q2_618_K105');
    const back = m.ut(io, 'QX_24N_Q2_618_K106');
    this.band = !motorOk || fram === back ? 0 : fram ? -1 : 1;

    this.transportera(dtMs / 1000, nu, varld);

    // Kollision lyftskena ↔ X1 (01 §3.4.5, 470-meddelande 30)
    const skenaUppe = this.schwingor.some((s) => s.lage > 0.05);
    if (skenaUppe && this.axlar.pos('X1') < X1_XE_SCHWINGE) {
      if (!this.kollisionLoggad) {
        this.kollisionLoggad = true;
        this.axlar.sattFel('X1', 'kollision med lyftskena 618 (X1 i spärrzonen med skenor uppe)', nu);
      }
    } else this.kollisionLoggad = false;

    this.givare(io, varld);
  }

  private transportera(dt: number, nu: number, varld: Varld): void {
    const steg = V_BAND * dt;
    const blockerad = varld.fel.has('618.balk_naar_inte_rullbanan');
    const passage = this.passageMojlig && !blockerad;
    if (this.band < 0) {
      // Fram mot stoppet: främsta balken först.
      let hinder = -Infinity;
      for (const b of this.pabordet()) {
        let vNy = this.hallenVidStopp(b) ? b.v : b.v - steg;
        if (!passage) vNy = Math.max(vNy, Math.min(b.v, 0));
        vNy = Math.max(vNy, hinder);
        b.v = Math.min(b.v, vNy);
        hinder = b.v + b.bredd;
        if (b.v + b.bredd <= 0) {
          b.plats = 'rullbana610';
          this.balkar.uppdateraPlats(b);
          this.logg.skriv(nu, '618', `Balk ${b.id} lagd på rullbanan 610`);
        }
      }
    } else if (this.band > 0) {
      // Bakåt (Umkanten/Ausfördern): balk på rullbanan som ingen håller kommer tillbaka upp på bordet.
      if (this.passageMojlig) {
        for (const b of this.balkar.varld.balkar) {
          if (b.plats === 'rullbana610' && b.hallsAv.length === 0 && !this.pabordet().some((p) => p.v < 0)) {
            b.plats = 'bord618';
            b.v = -b.bredd;
            this.logg.skriv(nu, '618', `Balk ${b.id} tillbaka upp på 618-bordet`);
            break;
          }
        }
      }
      let hinder = V_BORD_DJUP;
      for (const b of [...this.pabordet()].reverse()) {
        let vNy = this.hallenVidStopp(b) && b.v >= 0 ? b.v : b.v + steg;
        vNy = Math.min(vNy, hinder - b.bredd);
        b.v = Math.max(b.v, vNy);
        hinder = b.v;
      }
    }
    // Balk som ligger över stopplinjen när skenorna går ned: mer än halva förbi → rullbanan, annars tillbaka.
    if (!this.skenorUppe) {
      for (const b of this.pabordet()) {
        if (b.v < 0) {
          if (b.v + b.bredd < b.bredd / 2) {
            b.plats = 'rullbana610';
            this.balkar.uppdateraPlats(b);
          } else b.v = 0;
        }
      }
    }
  }

  private givare(io: IoImage, varld: Varld): void {
    const pa = this.pabordet();
    const forst = this.vidStopp();
    // B512 "Platz an Stopper belegt"
    io.skriv('IX_24V_Q2_618_B512', !varld.fel.has('618.tomt_bord') && forst !== undefined);
    // B511 "Lücke vorhanden": TRUE = belagd (ingen lucka) – S160 väntar på FALSE (01 §3.3.1)
    let b511: boolean;
    if (forst) {
      const kant = forst.v + forst.bredd;
      b511 = pa.some((b) => b !== forst && b.v < kant + LUCKA_MIN && b.v + b.bredd > kant - 1);
    } else b511 = pa.some((b) => b.v < V_B512 + LUCKA_MIN);
    io.skriv('IX_24V_Q2_618_B511', varld.fel.has('618.ingen_lucka') || b511);
    // B513 "Rollenbahn belegt"
    const b513 = this.balkar.varld.balkar.some(
      (b) => (b.plats === 'rullbana610' || b.plats === 'linje') && this.balkar.tacker(b, U_GIVARE_618),
    );
    io.skriv('IX_24V_Q2_618_B513', b513);
    this.schwingor.forEach((s, i) => io.skriv(SCHWINGE_GIVARE[i], s.vid0));
    io.skriv('IX_24V_A4_618_Q65', !varld.fel.has('618.motorschutz_zufuhr'));
    io.skriv('IX_24V_Q2_618_Q101', !varld.fel.has('618.band_motorschutz'));
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '618.tomt_bord', text: 'Tomt 618-bord: stopptastern B512 ser ingen balk (S110 → fel 618/2 efter 10 s)' },
      { id: '618.ingen_lucka', text: 'Ingen lucka: B511 belagd hela tiden (S160 → fel 618/12 efter 3 s)' },
      { id: '618.balk_naar_inte_rullbanan', text: 'Balken når inte rullbanan (fastnar på skenorna, S230/S240 → fel 618/15)' },
      ...HANGANDE_SKENOR.map((k) => ({ id: `618.schwinge_${k}_haengt`, text: `Lyftskena ${k} hänger kvar uppe (fel efter 5 s)` })),
      { id: '618.stopper_fastnar', text: 'Stopparna fastnar' },
      { id: '618.schwenkspanner_fastnar', text: 'Svängspännarna fastnar (lyft)' },
      { id: '618.band_motorschutz', text: 'Motorskydd band Q101 (fel 618/1)' },
      { id: '618.motorschutz_zufuhr', text: 'Motorskydd tillförselsystem Q65 (fel 618/13)' },
    ];
  }
}
