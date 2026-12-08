/**
 * Modul 151 Markieren (BE1): hubstationen "Einheit auf/ab" med 3-sidig kulspetsmarkerare och
 * Zusatzhub, samt skrivargränssnittet (ingen skrivare finns – kvitteras direkt).
 *
 * Weinmanns POU:er: CMU_151_5000_01/5001_00/5003_00 (plc:57510-57680), F_151_Einheit_auf_ab (81820),
 * F_151_Markierer_Zusatzhub_auf_ab (82400), F_151_Drucken_Markieren_Interface (81720),
 * F_151_Fehler_Meldungen_5000/5001 (82098/82299), PIQ_151_5000/5001 (107712/107791);
 * M240 i F_001_Alles_OK (plc:60184-60197). Rapporter: 02 §10, §12 (MU 151); anteckningar_C §4.
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { TON } from '../../core/iec.ts';
import { fix } from '../../model/maskin.ts';
import type { MBuss } from '../mbuss.ts';
import { l001 } from '../lagen.ts';
import { SIG_A351_RUECKMELDUNG_ANTRIEB_EIN, delatX, ist01, meddelande, quittieren, registreraOmFri } from './s470_axlar.ts';

export const SIG_151 = {
  S511: 'IX_24V_S2_151_S511', // %IX266.8 Einheit oben
  S512: 'IX_24V_S2_151_S512', // %IX266.9 Einheit unten
  S521: 'IX_24V_S2_151_S521', // %IX267.0 Zusatzhub oben
  S522: 'IX_24V_S2_151_S522', // %IX267.1 Zusatzhub unten
  Y511: 'QX_24N_S2_151_Y511', // %QX157.0 Einheit auf
  Y512: 'QX_24N_S2_151_Y512', // %QX157.1 Einheit ab
  Y521: 'QX_24N_S2_151_Y521', // %QX157.8 Zusatzhub auf
  Y522: 'QX_24N_S2_151_Y522', // %QX157.9 Zusatzhub ab
} as const;

export interface S151Status {
  auf: boolean;
  ab: boolean;
  unterstuetzung: boolean;
  zusatzhubAuf: boolean;
  zusatzhubAb: boolean;
  zeitAufMs: number;
  zeitAbMs: number;
}

export class S151Markieren implements Styrningsdel {
  readonly namn = '151';
  readonly zusatzhub: Tillstandsmaskin<Styrkontext>;
  // Einheit auf/ab
  private merkerAuf = false;
  private merkerAb = false;
  private outAuf = false;
  private outAb = false;
  private einheitUnten = false; // LX_Einheit_ist_unten
  private unterstuetzung = false;
  // Zusatzhub
  private zhLaeuft = false;
  private zhFertig = false;
  private zhAuf = false;
  private zhAb = false;
  // Gångtidsmätning (GSTR_151_Zeitmessung_*): tid från ventil till ändläge
  private aufStart: number | null = null;
  private abStart: number | null = null;
  private zeitAufMs = 0;
  private zeitAbMs = 0;
  // Fehler (TON med självhållning, plc:82201-82255, 82343-82392)
  private readonly t1 = new TON(10_000);
  private readonly t2 = new TON(10_000);
  private readonly t3 = new TON(1000);
  private readonly t4 = new TON(10_000);
  private readonly t5 = new TON(10_000);
  private readonly t6 = new TON(1000);
  private q = [false, false, false, false, false, false, false];
  private qm: Record<number, boolean> = {};

  constructor(m: MBuss) {
    const k = (nr: number) => () => this.qm[nr] === true;
    m.registrera(300, { station: '151', text: 'Markierer Grundstellung (Einheit oben + Zusatzhub oben)', kvittens: k(300) });
    m.registrera(301, { station: '151', text: 'Markierer ab (S512)', kvittens: k(301) });
    m.registrera(302, { station: '151', text: 'Unterstützung ein (ab-ventilen släpps när enheten är nere)', kvittens: k(302) });
    m.registrera(308, { station: '151', text: 'Markierer Zusatzhub auf (S521)', kvittens: k(308) });
    m.registrera(309, { station: '151', text: 'Markierer Zusatzhub umschalten (auf/ab)', kvittens: k(309) });
    m.registrera(312, { station: '151', text: 'Signierer Grundstellung (= Einheit oben, ingen skrivare)', kvittens: k(312) });
    // Skrivargränssnittet utan skrivaroption kvitterar direkt (F_151_Drucken_Markieren_Interface plc:81779-81813)
    m.registrera(313, { station: '151', text: 'Signierer ab – kvitteras direkt (ingen skrivare)', kvittens: () => true });
    m.registrera(319, { station: '151', text: 'Signierer Text start – kvitteras direkt (ingen skrivare)', kvittens: () => true });
    registreraOmFri(m, 436, { station: '151', text: 'Japanischer Drucker zurück – dummykvitto (plc:60594)', kvittens: () => true });
    // M240 "alle Einheiten auf" kvitteras i F_001_Alles_OK när 151 är uppe (plc:60184-60197)
    registreraOmFri(m, 240, { station: '151', text: 'Alle Einheiten auf (kvitto när markeraren är uppe)', kvittens: k(240) });
    this.zusatzhub = new Tillstandsmaskin<Styrkontext>({
      namn: '151 Zusatzhub M309',
      start: 'AUS',
      tillstand: [
        { id: 'AUS', text: 'kein M309', overgangar: [{ till: 'LAEUFT', text: 'LX_Zusatzhub_Markierer_laeuft', nar: () => this.zhLaeuft }] },
        { id: 'LAEUFT', text: 'Zusatzhub läuft', overgangar: [{ till: 'FERTIG', text: 'LX_Zusatzhub_Markierer_fertig', nar: () => this.zhFertig }, { till: 'AUS', text: 'M309 släppt', nar: (c) => !c.m.aktiv(309) }] },
        { id: 'FERTIG', text: 'Zusatzhub fertig (QM309)', overgangar: [{ till: 'AUS', text: 'M309 släppt', nar: (c) => !c.m.aktiv(309) }] },
      ],
    });
  }

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.zusatzhub];
  }

  get tillstand(): S151Status {
    return {
      auf: this.outAuf,
      ab: this.outAb,
      unterstuetzung: this.unterstuetzung,
      zusatzhubAuf: this.zhAuf,
      zusatzhubAb: this.zhAb,
      zeitAufMs: this.zeitAufMs,
      zeitAbMs: this.zeitAbMs,
    };
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const M = (n: number): boolean => c.m.aktiv(n);
    const kvitt = quittieren(c);
    const hand = c.lage.hand;
    const oben = io.x(SIG_151.S511);
    const unten = io.x(SIG_151.S512);
    const zhOben = io.x(SIG_151.S521);
    const zhUnten = io.x(SIG_151.S522);

    // ── F_151_Einheit_auf_ab (plc:81929-82089)
    const feedholdAktiv = l001(c).GX_001_Feedhold_aktiv;
    // "Einheit ab" kräver Y1 < GED_470_Maschinenbett_vorne_Markierer_Ya (470 mm) och ingen feedhold (plc:81932)
    const freigabeAb = !feedholdAktiv && ist01(io, 'Y1') < fix('GED_470_Maschinenbett_vorne_Markierer_Ya') * 10;
    const tasteAuf = delatX(c, 'GVX_151_Taste_Einheit_auf', false) && hand;
    const tasteAb = delatX(c, 'GVX_151_Taste_Einheit_ab', false) && hand;
    const shAuf = (oben || this.merkerAuf) && !this.outAb;
    this.merkerAuf = (tasteAuf || M(300) || M(312) || M(240) || shAuf) && !M(301);
    const shAb = (this.merkerAb || unten) && !this.outAuf;
    this.merkerAb = (tasteAb || M(301) || shAb) && !M(300) && !M(312) && !M(240) && freigabeAb;
    this.einheitUnten = ((this.merkerAb && unten) || this.einheitUnten) && !this.merkerAuf;
    this.unterstuetzung = (M(302) || this.unterstuetzung) && !M(300) && !M(301) && !M(312) && !M(240) && this.einheitUnten;
    this.outAuf = this.merkerAuf;
    this.outAb = this.merkerAb && !this.unterstuetzung;
    // Kvittenser (plc:82036-82060): 3-Seiten-Kuli finns → M300 kräver även Zusatzhub oben
    this.qm[300] = M(300) && oben && zhOben;
    this.qm[312] = M(312) && oben;
    this.qm[301] = M(301) && unten;
    this.qm[302] = M(302) && this.unterstuetzung;
    // M240 (plc:60184-60197): GX_001_Alle_Einheiten_oben := NOT X_151_Einheit_ist_nicht_oben
    const nichtOben = !oben;
    this.qm[240] = M(240) && !nichtOben;
    c.delat.set('X_151_Einheit_ist_nicht_oben', nichtOben);
    c.delat.set('X_151_IN_Markierer_Zusatzhub_oben', zhOben);
    c.delat.set('GX_001_Alle_Einheiten_oben', !nichtOben);

    // ── F_151_Markierer_Zusatzhub_auf_ab (plc:82476-82560)
    const ein = M(309) && !this.zhLaeuft && !this.zhFertig;
    const merker1 = (this.zhAuf || this.zhAb) && !zhOben && !zhUnten;
    this.zhLaeuft = (merker1 || this.zhLaeuft) && M(309) && !this.zhFertig;
    const merker2 = ((this.zhAuf && zhOben) || (this.zhAb && zhUnten)) && this.zhLaeuft;
    this.zhFertig = (merker2 || this.zhFertig) && M(309);
    const tasteZhAuf = delatX(c, 'GVX_151_Taste_Markierer_Zusatzhub_auf', false) && hand;
    const tasteZhAb = delatX(c, 'GVX_151_Taste_Markierer_Zusatzhub_ab', false) && hand;
    const sh1 = (zhOben || this.zhAuf) && !this.zhAb;
    this.zhAuf = (ein && zhUnten) || M(300) || M(240) || M(308) || tasteZhAuf || sh1;
    const ein6 = (ein || tasteZhAb) && zhOben && !zhUnten;
    const sh6 = (this.zhAb || zhUnten) && !this.zhAuf;
    this.zhAb = (ein6 || sh6) && !M(300) && !M(240);
    this.qm[309] = M(309) && this.zhFertig;
    this.qm[308] = M(308) && zhOben;
    this.zusatzhub.scan(c, c.nu);

    // ── Gångtidsmätning (plc:82062-82085), kalibrering för tvillingen
    if (this.outAuf && !oben) this.aufStart ??= c.nu;
    else if (oben && this.aufStart !== null) {
      this.zeitAufMs = c.nu - this.aufStart;
      this.aufStart = null;
    } else if (!this.outAuf) this.aufStart = null;
    if (this.outAb && !unten) this.abStart ??= c.nu;
    else if (unten && this.abStart !== null) {
      this.zeitAbMs = c.nu - this.abStart;
      this.abStart = null;
    } else if (!this.outAb) this.abStart = null;

    // ── F_151_Fehler_Meldungen (10 s ändläge, 1 s paarfel)
    const a351 = io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN);
    const hall = (i: number, ton: TON, villkor: boolean): boolean => {
      this.q[i] = ton.kor((villkor || this.q[i]!) && !kvitt, c.nu);
      return this.q[i]!;
    };
    meddelande(c, '151/1', hall(1, this.t1, this.merkerAuf && !oben) && a351);
    meddelande(c, '151/2', hall(2, this.t2, this.merkerAb && !unten) && a351);
    meddelande(c, '151/3', hall(3, this.t3, oben && unten) && a351);
    meddelande(c, '151/4', hall(4, this.t4, this.zhAuf && !zhOben) && a351);
    meddelande(c, '151/5', hall(5, this.t5, this.zhAb && !zhUnten) && a351);
    meddelande(c, '151/6', hall(6, this.t6, zhOben && zhUnten) && a351);

    // ── PIQ_151_5000/5001
    io.skriv(SIG_151.Y511, this.outAuf);
    io.skriv(SIG_151.Y512, this.outAb);
    io.skriv(SIG_151.Y521, this.zhAuf);
    io.skriv(SIG_151.Y522, this.zhAb);
  }
}
