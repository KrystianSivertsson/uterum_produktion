/**
 * Modul 122 Unterflur-Fräseinheit (BE2_2): KEB F5C-omriktaren N1501 (PROFINET) som via
 * kontaktorerna K1511/K1521 driver motor 1 (valsfräs, 100 Hz) eller motor 2 (underifrånfräs,
 * 300 Hz, pneumatiskt svängbar), Y3-zonerna, feedhold på X2/Z1/Z2, Abfallschieber (simulerad)
 * och override-/zyklusstopp-kedjorna.
 *
 * Weinmanns POU:er (CMU_122_5002_00 plc:57307, X_122_Unterflur_Spindel_6kW_5002_00):
 *   F_122_allgemein_Spindel (77691), F_122_Fehler_Meldungen (77843), F_122_Motorverwaltung (78167),
 *   F_122_S_Funktionen (78404), F_122_Schieber (78539), F_122_Spindel_Unterflur (78738), PIQ_122 (107254).
 * Rapporter: 02 §9, §12 (MU 122), §15.4; anteckningar_C §2, §5, §7.
 *
 * S-processen: underflur har NC-spindel 2 (axel 19) i kanal 2. M3/M4/M5 i MBuss ägs av 111 (S3),
 * så sekvensen ger underflurens S-ord i c.delat: 'S2.MoveCmd' (3/4/5) och 'S2.Sollvarv' (1/min,
 * tecken = riktning). Verktyget i BE2_2 anges med 'S2.Werkzeugkennung' (D_ToolIdentifier, 215/1/2)
 * och 'S2.Werkzeugwechsler' (D_ToolChangerNr, 13 = Unterflur).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { IoImage } from '../../core/io.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { TON } from '../../core/iec.ts';
import { fix } from '../../model/maskin.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import type { MBuss } from '../mbuss.ts';
import { l001 } from '../lagen.ts';
import { div10 } from '../kollision.ts';
import {
  AllesVerzoegertAus,
  Overrideovervakning,
  SIG_A315_STEUERUNG_IST_EIN,
  SIG_A341_SCHUTZTUER_GESCHLOSSEN,
  SIG_A351_RUECKMELDUNG_ANTRIEB_EIN,
  axelFeedhold,
  cncPrgLaeuft,
  delatN,
  delatX,
  iPosition,
  ist01,
  kanalFeedhold,
  meddelande,
  prgAbort,
  programabbruch1,
  quittieren,
  rattad,
  registreraOmFri,
  soll01,
  zyklusStart,
  zyklusStopOk,
} from './s470_axlar.ts';

// ── I/O (anteckningar_C §8) ──────────────────────────────────────────────────
export const SIG_122 = {
  KEB_IN: 'IV_FBD_A_122_N1501', // %ID150 (UNS64, 4×16 bit)
  KEB_UT: 'QV_FBD_A_122_N1501', // %QD94 (UNS64, 4×16 bit)
  Q1501: 'IX_24V_A4_122_Q1501', // %IX251.9 Motorschutz Spindel
  K1511_IN: 'IX_24V_A4_122_K1511', // %IX251.10 Motor 1 aktiv (återmatning)
  K1521_IN: 'IX_24V_A4_122_K1521', // %IX251.11 Motor 2 aktiv
  S521: 'IX_24V_G2_122_S521', // %IX272.8 Motor in Bereitstellung
  S522: 'IX_24V_G2_122_S522', // %IX272.9 Motor in Grundstellung
  K1511: 'QX_24O_A4_122_K1511', // %QX145.12 Motor 1
  K1521: 'QX_24O_A4_122_K1521', // %QX145.13 Motor 2
  Y521: 'QX_24N_G2_122_Y521', // %QX167.1 Motor in Bereitstellung
  Y522: 'QX_24N_G2_122_Y522', // %QX167.8 Motor in Grundstellung
  Y523: 'QX_24N_G2_122_Y523', // %QX167.9 Schieber Grundstellung (alltid FALSE)
  Y524: 'QX_24N_G2_122_Y524', // %QX168.0 Schieber vor (alltid FALSE)
} as const;

// ── KEB-PDO N1501 (FB_00_KebF5FC i PIQ_122_5002 plc:107415-107450) ────────────
//
// FB:n är ett bibliotek och dess PDO-layout syns inte; signalen är UNS64 men en enda signal i
// data/signaler.json. Kontrakt mot tvillingen (förlustfri packning i en JS-siffra):
//   In:  bit 0–15 Istfrekvens Hz (INT16, OUTD_ActualValue)   bit 16 "OUTX_FrequencyGreaterZero"
//        (beter sig hos Weinmann som STILLESTÅND – PLC:n inverterar, plc:107450 [T])
//        bit 17 Ready (BTR)   bit 18 Fist=Fsoll   bit 19–34 Umrichterstatus   bit 35–50 Auslastung %
//   Ut:  bit 0–15 Sollfrekvens Hz (INT16)   bit 16 Rechtslauf   bit 17 Linkslauf   bit 18 Enable (RFG)
//        bit 19 Reset   bit 20 AxisStop (Quickstop)   bit 21–23 parametersats (0 = M1, 2 = M2)

export interface KebUfTx {
  istfrekvens: number;
  /** OUTX_FrequencyGreaterZero = i praktiken stillestånd. */
  stillstand: boolean;
  ready: boolean;
  fistFsoll: boolean;
  umrichterstatus: number;
  auslastung: number;
}
export interface KebUfRx {
  sollfrekvens: number;
  rechtslauf: boolean;
  linkslauf: boolean;
  enable: boolean;
  reset: boolean;
  quickstop: boolean;
  satz: number;
}

const P16 = 2 ** 16;
const int16 = (v: number): number => {
  const u = ((Math.trunc(v) % P16) + P16) % P16;
  return u >= 0x8000 ? u - P16 : u;
};
const uint16 = (v: number): number => ((Math.trunc(v) % P16) + P16) % P16;
const bit = (v: number, n: number): boolean => Math.floor(v / 2 ** n) % 2 === 1;

export const kebUf = {
  kodaTx(t: KebUfTx): number {
    return (
      uint16(t.istfrekvens) +
      (t.stillstand ? 2 ** 16 : 0) +
      (t.ready ? 2 ** 17 : 0) +
      (t.fistFsoll ? 2 ** 18 : 0) +
      uint16(t.umrichterstatus) * 2 ** 19 +
      uint16(t.auslastung) * 2 ** 35
    );
  },
  avkodaTx(v: number): KebUfTx {
    return {
      istfrekvens: int16(v % P16),
      stillstand: bit(v, 16),
      ready: bit(v, 17),
      fistFsoll: bit(v, 18),
      umrichterstatus: Math.floor(v / 2 ** 19) % P16,
      auslastung: int16(Math.floor(v / 2 ** 35) % P16),
    };
  },
  kodaRx(r: KebUfRx): number {
    return (
      uint16(r.sollfrekvens) +
      (r.rechtslauf ? 2 ** 16 : 0) +
      (r.linkslauf ? 2 ** 17 : 0) +
      (r.enable ? 2 ** 18 : 0) +
      (r.reset ? 2 ** 19 : 0) +
      (r.quickstop ? 2 ** 20 : 0) +
      (r.satz & 7) * 2 ** 21
    );
  },
  avkodaRx(v: number): KebUfRx {
    return {
      sollfrekvens: int16(v % P16),
      rechtslauf: bit(v, 16),
      linkslauf: bit(v, 17),
      enable: bit(v, 18),
      reset: bit(v, 19),
      quickstop: bit(v, 20),
      satz: Math.floor(v / 2 ** 21) % 8,
    };
  },
};

// ── Parametrar ───────────────────────────────────────────────────────────────
const pf = (namn: string, varde: number, enhet: string, fixdata: string, text: string): void => {
  definieraParameter({ namn, varde, enhet, kalla: `fixdata ${fixdata}`, fixdata, text });
};
pf('UF_SCHWENK_YA', 800, 'mm', 'GED_122_Schwenkbereich_Motor_2_Unterflur_Ya', 'Motor 2 svängzon Y3 från (f2_x:134)');
pf('UF_SCHWENK_YE', 1600, 'mm', 'GED_122_Schwenkbereich_Motor_2_Unterflur_Ye', 'Motor 2 svängzon Y3 till (f2_x:136)');
pf('UF_MAX_BELASTUNG_BLOCKIERT', 150, '%', 'GEB_122_Max_Belastung_blockiert', 'Överlast (latch) → stopp + 122/2 (f2_x:138)');
pf('UF_OVERRIDE_EIN', 1, '0/1', 'GEX_122_Overrideueberwachung_ein', '122:s egen flagga (läses bara i rättad variant, f2_s:58)');
pf('UF_OVERRIDE_EIN_131', 1, '0/1', 'GEX_131_Overrideueberwachung_ein', '131:s flagga som Weinmanns 122 läser (plc:79083)');
pf('UF_OVERRIDE_GRANS', 3, '%', 'GEW_122_Overrideueberwachung_Untergrenze', 'Undre gräns override (f2_s:60)');
pf('UF_OVERRIDE_ZEIT_1', 60000, 'ms', 'GET_122_Overrideueberwachung_Zeit_1', 'Väntetid till axelfeedhold (f2_s:62)');
pf('UF_OVERRIDE_ZEIT_2', 60000, 'ms', 'GET_122_Overrideueberwachung_Zeit_2', 'Väntetid till spindelstopp (f2_s:64)');
pf('UF_ZYKLUS_ANGEHALTEN', 60000, 'ms', 'GET_122_Zyklus_angehalten', 'Zyklus angehalten → spindelstopp (f2_s:66)');
pf('UF_SPAENESCHIEBER_MS', 60000, 'ms', 'GET_122_Spaeneschieberintervall', 'Abfallschieber cykeltimer (f2_s:70)');
definieraParameter({ namn: 'UF_ZONSTOPP', varde: 50, enhet: 'mm', kalla: 'F_122_Motorverwaltung LD_Schwenkzone_Stop := 50 (plc:78181)', text: 'Y3 feedhold så långt före svängzonens kant' });

/** Motordata (f1-122-N1501.fix rad 25-27, GD_122_Bezugs*, anteckningar_C §2a). */
export const MOTOR_122 = {
  1: { bezugsfrekvens: 100, bezugsdrehzahl: 6000, satz: 0 },
  2: { bezugsfrekvens: 300, bezugsdrehzahl: 18000, satz: 2 },
} as const;

export interface S122Status {
  motor1: boolean;
  motor2: boolean;
  rechtslauf: boolean;
  linkslauf: boolean;
  laeuft: boolean;
  ueberlast: boolean;
  feedholdY3: boolean;
  feedholdX2: boolean;
  feedholdZ: boolean;
  sollfrekvens: number;
}

export class S122Unterflur implements Styrningsdel {
  readonly namn = '122';
  // allgemein / S-Funktionen
  private wzMotor1 = false;
  private wzMotor2 = false;
  private motorumschaltung = false;
  private lxM3 = false;
  private lxM4 = false;
  private lxM5 = true;
  private gxM3 = false;
  private gxM4 = false;
  private gxM5 = true;
  private sollM1 = 0;
  private sollM2 = 0;
  private stoerungDrehzahl0 = false;
  // Motorverwaltung
  private merkerGS = false;
  private merkerBS = false;
  private outGS = false;
  private outBS = false;
  private outMotor1 = false;
  private outMotor2 = false;
  private feedholdY3 = false;
  private feedholdX2 = false;
  private feedholdZ = false;
  // Spindel_Unterflur
  private lxRechts = false;
  private lxLinks = false;
  private ausgRechts = false;
  private ausgLinks = false;
  private spindelEin = false;
  private laeuft = false;
  private spindelStop = false;
  private fraeserAngehalten = false;
  private achsenfeedholdBisDreht = false;
  private ueberlast = false;
  private readonly tonUeberlast = new TON(100); // Zeit_Spindel_Ueberlast t#100ms
  private readonly tonUeberlastFh = new TON(50); // Zeit_Spindel_Ueberlast_Feedhold t#50ms
  private readonly tonVerzEin = new TON(10_000); // LT_TON_Verzoegert_ein T#10s
  private readonly override: Overrideovervakning;
  // Schieber (permanent simulerad, PIQ_122 plc:107346)
  readonly schieber: Tillstandsmaskin<Styrkontext>;
  private schieberOutGS = false;
  private schieberOutVor = false;
  private merkerSchieberGS = false;
  private merkerSchieberVor = false;
  private inSchieberGS = false;
  private inSchieberVorne = false;
  private readonly tonSchieberIntervall = new TON(60_000);
  // Fehler
  private gx3 = false;
  private readonly ton3 = new TON(300);
  private gx10 = false;
  private readonly ton13 = new TON(5000);
  private readonly ton14 = new TON(5000);
  private gx13 = false;
  private gx14 = false;
  private readonly allesVerz = new AllesVerzoegertAus();
  private qm: Record<number, boolean> = {};
  private keb: KebUfTx = kebUf.avkodaTx(0);

  constructor(m: MBuss) {
    const k = (nr: number) => () => this.qm[nr] === true;
    m.registrera(440, { station: '122', text: 'Unterflur Abfallschieber vor (simulerad)', kvittens: k(440) });
    m.registrera(441, { station: '122', text: 'Unterflur Abfallschieber Grundstellung (simulerad)', kvittens: k(441) });
    m.registrera(442, { station: '122', text: 'Unterflur Abfallschieber Zyklus vor-zurück', kvittens: k(442) });
    // M303/M304 Unterflur-Markierer finns inte: dummykvitto i F_001_Baugruppenersatz (plc:60683-60687)
    registreraOmFri(m, 303, { station: '122', text: 'Markierer Unterflur Grundstellung – dummykvitto (option saknas)', kvittens: () => true });
    registreraOmFri(m, 304, { station: '122', text: 'Markierer Unterflur Arbeitsstellung – dummykvitto (option saknas)', kvittens: () => true });
    const ein = (): boolean => (rattad('122_OVERRIDEFLAGGA') ? param('UF_OVERRIDE_EIN') : param('UF_OVERRIDE_EIN_131')) === 1;
    this.overrideEin = ein;
    this.override = new Overrideovervakning('122', {
      laeuft: () => this.laeuft,
      gransProcent: () => param('UF_OVERRIDE_GRANS'),
      t1: () => param('UF_OVERRIDE_ZEIT_1'),
      t2: () => param('UF_OVERRIDE_ZEIT_2'),
      tZyklus: () => param('UF_ZYKLUS_ANGEHALTEN'),
    });
    // F_122_Schieber stegkedja (plc:78640-78700, anteckningar_C §2e)
    const gs210 = (c: Styrkontext): boolean => delatX(c, 'X_210_IN_Spaeneschieber_Grundstellung', () => c.io.x('IX_24V_G2_210_S572'));
    this.schieber = new Tillstandsmaskin<Styrkontext>({
      namn: '122 Abfallschieber',
      start: 'S0',
      tillstand: [
        {
          id: 'S0',
          steg: '0',
          text: 'Grundstellung',
          overgangar: [{ till: 'S1', text: 'M442 eller cykeltimer (program i Automatik)', nar: (c) => c.m.aktiv(442) || this.tonSchieberIntervall.q }],
        },
        { id: 'S1', steg: '1', text: 'Warten Späneschieber 210 Grundstellung', overgangar: [{ till: 'S2', text: '210-skjutaren i grundläge', nar: gs210 }] },
        { id: 'S2', steg: '2', text: 'Schieber vor', overgangar: [{ till: 'S3', text: 'IN_vorne', nar: () => this.inSchieberVorne }] },
        { id: 'S3', steg: '3', text: 'Warten 500 ms', overgangar: [{ till: 'S4', text: '500 ms', nar: (c) => this.schieber.tidI(c.nu) >= 500 }] },
        { id: 'S4', steg: '4', text: 'Schieber zurück', overgangar: [{ till: 'S5', text: 'IN_Grundstellung', nar: () => this.inSchieberGS }] },
        { id: 'S5', steg: '5', text: 'Warten NOT M442', overgangar: [{ till: 'S0', text: 'M442 släppt', nar: (c) => !c.m.aktiv(442) }] },
      ],
    });
  }

  private readonly overrideEin: () => boolean;

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.override.o, this.override.z, this.schieber];
  }

  get tillstand(): S122Status {
    return {
      motor1: this.outMotor1,
      motor2: this.outMotor2,
      rechtslauf: this.ausgRechts,
      linkslauf: this.ausgLinks,
      laeuft: this.laeuft,
      ueberlast: this.ueberlast,
      feedholdY3: this.feedholdY3,
      feedholdX2: this.feedholdX2,
      feedholdZ: this.feedholdZ,
      sollfrekvens: this.outSoll,
    };
  }

  private outSoll = 0;

  scan(c: Styrkontext): void {
    const io = c.io;
    const kvitt = quittieren(c);
    const g = l001(c);
    const M = (n: number): boolean => c.m.aktiv(n);
    const allesVerz = this.allesVerz.kor(c);
    const steuerungEin = c.lage.styrspanning;

    // ── PIQ_122: ingångar (plc:107300-107330, FB-utgångar 107415-107450)
    this.keb = kebUf.avkodaTx(io.n(SIG_122.KEB_IN));
    const fGr0 = !this.keb.stillstand; // GX_122_Merker_Spindel_FU_Fist_groesser_0_Hz := NOT OUTX_FrequencyGreaterZero
    const fistFsoll = this.keb.fistFsoll;
    const btr = this.keb.ready;
    const auslastung = this.keb.auslastung;
    const inMotor1 = io.x(SIG_122.K1511_IN);
    const inMotor2 = io.x(SIG_122.K1521_IN);
    const inMotorGS = io.x(SIG_122.S522);
    const inMotorBS = io.x(SIG_122.S521);

    // ── F_122_allgemein_Spindel (plc:77739-77835)
    const sollvarvSigned = delatN(c, 'S2.Sollvarv', 0);
    const umdrehungen = Math.abs(sollvarvSigned); // GD_122_Umdrehungen_min
    const changer = delatN(c, 'S2.Werkzeugwechsler', 13);
    const ident = delatN(c, 'S2.Werkzeugkennung', 0);
    if (changer === 13) {
      if ([1, 2, 300].includes(ident) && !fGr0) [this.wzMotor1, this.wzMotor2] = [false, true];
      else if (ident === 215 && !fGr0) [this.wzMotor1, this.wzMotor2] = [true, false];
      else if (!fGr0) [this.wzMotor1, this.wzMotor2] = [false, false];
    } else if (!fGr0) [this.wzMotor1, this.wzMotor2] = [false, false];
    this.motorumschaltung = changer === 13 && (([1, 2, 300].includes(ident) && !this.wzMotor2) || (ident === 215 && !this.wzMotor1));
    this.sollM1 = this.wzMotor1 && ident === 215 ? Math.trunc((MOTOR_122[1].bezugsfrekvens * umdrehungen) / MOTOR_122[1].bezugsdrehzahl) : 0;
    this.sollM2 = this.wzMotor2 && (ident === 1 || ident === 2) ? Math.trunc((MOTOR_122[2].bezugsfrekvens * umdrehungen) / MOTOR_122[2].bezugsdrehzahl) : 0;
    this.stoerungDrehzahl0 = (this.outRechtsKeb || this.outLinksKeb) && umdrehungen === 0 && !fGr0;

    // ── F_122_S_Funktionen (plc:78457-78531)
    const moveCmd = delatN(c, 'S2.MoveCmd', 0);
    const wzAktiv = changer === 13 && [1, 2, 215].includes(ident);
    if ((moveCmd === 3 || this.lxM3 || sollvarvSigned > 1000) && wzAktiv) [this.lxM3, this.lxM4, this.lxM5] = [true, false, false];
    if ((moveCmd === 4 || this.lxM4 || sollvarvSigned < -1000) && wzAktiv) [this.lxM3, this.lxM4, this.lxM5] = [false, true, false];
    if (moveCmd === 5 || this.lxM5 || sollvarvSigned === 0 || !wzAktiv) [this.lxM3, this.lxM4, this.lxM5] = [false, false, true];
    this.gxM3 = this.lxM3 && umdrehungen > 100;
    this.gxM4 = this.lxM4 && umdrehungen > 100;
    this.gxM5 = this.lxM5;

    // ── F_122_Motorverwaltung (plc:78190-78396)
    this.motorverwaltung(c);

    // ── F_122_Spindel_Unterflur (plc:78854-79082)
    const freigabe = io.x(SIG_A341_SCHUTZTUER_GESCHLOSSEN) && io.x(SIG_A315_STEUERUNG_IST_EIN) && c.lage.drivTill && (!programabbruch1(c) || zyklusStopOk(c));
    this.fraeserAngehalten = ((this.fraeserAngehalten && !zyklusStart(c)) || !freigabe) && this.spindelEin;
    const xy3z3InPos = iPosition(io, 'X1') && iPosition(io, 'Y3') && iPosition(io, 'Z3');
    const rfg = allesVerz; // GX_122_Ausgang_Reglerfreigabe_KEB
    const abort = prgAbort(c);
    const prg = cncPrgLaeuft(c);
    this.lxRechts = ((this.gxM3 && freigabe) || this.lxRechts) && !this.gxM4 && !this.gxM5 && !abort && prg;
    const gemeinsam =
      !g.GX_250_Start0Running &&
      !this.spindelStop &&
      !this.fraeserAngehalten &&
      !this.motorumschaltung &&
      !this.override.spindelFeedholdOverride &&
      !this.override.spindelFeedholdZyklus;
    this.ausgRechts = this.lxRechts && gemeinsam && !this.ausgLinks;
    this.lxLinks = ((this.gxM4 && freigabe) || this.lxLinks) && !this.gxM3 && !this.gxM5 && !abort && prg;
    this.ausgLinks = this.lxLinks && gemeinsam && !this.ausgRechts;
    this.spindelEin = this.lxRechts || this.lxLinks;
    // PIQ: setpoint och riktning bara när exakt en motor är både utstyrd och återmatad (plc:107387-107412)
    let satz = 0;
    if (this.outMotor1 && !this.outMotor2 && inMotor1 && !inMotor2) {
      this.outSoll = this.sollM1;
      this.outRechtsKeb = this.ausgRechts;
      this.outLinksKeb = this.ausgLinks;
      this.outRfg = rfg;
      satz = MOTOR_122[1].satz;
    } else if (!this.outMotor1 && this.outMotor2 && !inMotor1 && inMotor2) {
      this.outSoll = this.sollM2;
      this.outRechtsKeb = this.ausgRechts;
      this.outLinksKeb = this.ausgLinks;
      this.outRfg = rfg;
      satz = MOTOR_122[2].satz;
    } else {
      this.outSoll = 0;
      this.outRechtsKeb = false;
      this.outLinksKeb = false;
      this.outRfg = false;
    }
    this.laeuft = (this.outLinksKeb || this.outRechtsKeb || this.laeuft) && fistFsoll && fGr0;
    c.delat.set('X_122_IN_Spindel_laeuft', this.laeuft);
    this.spindelStop = this.ueberlast && xy3z3InPos && this.spindelEin;
    this.achsenfeedholdBisDreht =
      (this.spindelStop || (this.spindelEin && !this.laeuft) || (this.achsenfeedholdBisDreht && !fistFsoll)) && this.spindelEin && prg;
    if (this.achsenfeedholdBisDreht) kanalFeedhold(c, 2, '122: Feedhold bis Spindel dreht');
    this.ueberlast = (this.tonUeberlast.kor(rfg && this.laeuft && auslastung >= param('UF_MAX_BELASTUNG_BLOCKIERT'), c.nu) || this.ueberlast) && !kvitt;
    const ueberFh = this.tonUeberlastFh.kor(rfg && auslastung >= 120, c.nu); // LW_max_Belastung := 120
    const fraeseFeedhold = this.tonVerzEin.kor(this.achsenfeedholdBisDreht || this.ueberlast || ueberFh || g.GX_001_Taste_Steuerung_ein, c.nu);
    const reset = !btr && kvitt;

    // Override-/Zyklusstopp (plc:79083-79250). Avvikelse 122_OVERRIDEFLAGGA: Weinmann läser 131:s flagga.
    const nolla = this.gxM5 || (!this.lxRechts && !this.lxLinks);
    this.override.scan(c, this.overrideEin(), nolla, nolla);
    if (this.override.axelFeedholdOverride) kanalFeedhold(c, 2, '122: Feedhold wg. Override < Untergrenze');
    if (this.override.axelFeedholdZyklus) kanalFeedhold(c, 2, '122: Feedhold wg. Zyklus angehalten');
    meddelande(c, '122/17', this.override.axelFeedholdOverride);
    meddelande(c, '122/18', this.override.spindelFeedholdZyklus);
    meddelande(c, '122/19', !this.overrideEin() && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN));

    // ── F_122_Schieber (plc:78598-78700). LX_Simulation_Schieber := TRUE (PIQ_122 plc:107346): IN_* = förra
    //    cykelns OUT_* (PIQ körs efter POU:n), ventilerna Y523/Y524 är alltid FALSE.
    const inGS = this.schieberOutGS;
    const inVorne = this.schieberOutVor;
    const hand = c.lage.hand;
    this.tonSchieberIntervall.kor(prg && !this.merkerSchieberVor && c.lage.automatik, c.nu, param('UF_SPAENESCHIEBER_MS')); // TON_Schieber_Zyklus
    const gs210 = delatX(c, 'X_210_IN_Spaeneschieber_Grundstellung', () => io.x('IX_24V_G2_210_S572'));
    this.qm[442] = (M(442) && this.schieber.ar('S5')) || (M(442) && !gs210); // plc:78682
    this.inSchieberVorne = inVorne;
    this.inSchieberGS = inGS;
    this.schieber.scan(c, c.nu);
    this.merkerSchieberGS =
      ((delatX(c, 'GVX_122_Taste_Schieber_Grundstellung', false) || M(441)) && hand) ||
      M(240) ||
      M(441) ||
      this.schieber.ar('S4') ||
      ((this.merkerSchieberGS || inGS) && !this.merkerSchieberVor);
    this.qm[441] = M(441) && inGS;
    this.schieberOutGS = this.merkerSchieberGS && !this.schieberOutVor;
    this.merkerSchieberVor =
      ((delatX(c, 'GVX_122_Taste_Schieber_vor', false) || M(440)) && hand) ||
      this.schieber.ar('S2') ||
      M(440) ||
      ((this.merkerSchieberVor || inVorne) && !this.merkerSchieberGS);
    this.qm[440] = M(440) && inVorne;
    this.schieberOutVor = this.merkerSchieberVor && !this.schieberOutGS;
    c.delat.set('X_122_Schieber_Grundstellung', this.schieberOutGS);

    // ── F_122_Fehler_Meldungen (plc:77938-78120)
    const antriebVerz = c.lage.drivTill;
    this.gx3 = this.ton3.kor((this.stoerungDrehzahl0 || this.gx3) && !kvitt && steuerungEin, c.nu);
    this.gx10 = ((!btr && antriebVerz) || this.gx10) && !kvitt && steuerungEin;
    this.gx13 = this.ton13.kor(((this.outGS && !inMotorGS) || this.gx13) && !kvitt && antriebVerz, c.nu);
    this.gx14 = this.ton14.kor(((this.outBS && !inMotorBS) || this.gx14) && !kvitt && antriebVerz, c.nu);
    meddelande(c, '122/1', !io.x(SIG_122.Q1501) && steuerungEin);
    meddelande(c, '122/2', this.ueberlast);
    meddelande(c, '122/3', this.gx3);
    meddelande(c, '122/6', fraeseFeedhold && !this.override.axelFeedholdOverride && !this.override.axelFeedholdZyklus);
    meddelande(c, '122/10', this.gx10);
    meddelande(c, '122/13', this.gx13);
    meddelande(c, '122/14', this.gx14);

    // ── PIQ_122: utgångar
    io.skriv(SIG_122.KEB_UT, kebUf.kodaRx({ sollfrekvens: this.outSoll, rechtslauf: this.outRechtsKeb, linkslauf: this.outLinksKeb, enable: this.outRfg, reset, quickstop: false, satz }));
    io.skriv(SIG_122.Y521, this.outBS);
    io.skriv(SIG_122.Y522, this.outGS);
    io.skriv(SIG_122.Y523, false); // LX_Simulation_Schieber := TRUE (plc:107346)
    io.skriv(SIG_122.Y524, false);
    io.skriv(SIG_122.K1511, this.outMotor1);
    io.skriv(SIG_122.K1521, this.outMotor2);
  }

  private outRechtsKeb = false;
  private outLinksKeb = false;
  private outRfg = false;

  // ── F_122_Motorverwaltung (plc:78190-78396) ──────────────────────────────────
  private motorverwaltung(c: Styrkontext): void {
    const io = c.io;
    const y3 = ist01(io, 'Y3');
    const y3Soll = soll01(io, 'Y3');
    const ya = param('UF_SCHWENK_YA');
    const ye = param('UF_SCHWENK_YE');
    const zonstopp = param('UF_ZONSTOPP');
    const inGS = io.x(SIG_122.S522);
    const inBS = io.x(SIG_122.S521);
    const zon = div10(y3) > ya && div10(y3) < ye;
    const plus = y3Soll > y3 + 10;
    const minus = y3Soll < y3 - 10;
    const stoppMinus = div10(y3) < ya + zonstopp && !inGS && !this.wzMotor2 && !l001(c).GX_001_Grundstellungsfahrt_laeuft && minus;
    const stoppPlus = div10(y3) > ye - zonstopp && !inBS && plus;
    this.feedholdY3 = stoppMinus || stoppPlus || this.motorumschaltung;
    if (this.feedholdY3) axelFeedhold(c, 'Y3', '122: Motor 2 Schwenkzone / Motorumschaltung');
    // X2-feedhold när klämningen behövs (plc:78290-78299)
    const klemmung = delatX(c, 'GX_710_OUT_Klemmungen_schliessen', () => io.x('QX_24N_Y2_710_Y517'));
    this.feedholdX2 = div10(y3) < fix('GED_470_Tisch_Unterflur_Ya') && (klemmung || div10(soll01(io, 'X2')) < fix('GED_470_X2_Achse_Unterflur_Xe'));
    c.delat.set('X_122_Fraeser_Feedhold_X2', this.feedholdX2);
    // Z1/Z2-feedhold (plc:78301-78312)
    this.feedholdZ =
      div10(y3) < fix('GED_470_Saege_Unterflur_Ye') &&
      (div10(soll01(io, 'Z1')) < fix('GED_470_Saege_Unterflur_Ze') || div10(soll01(io, 'Z2')) < fix('GED_470_Spindel_Unterflur_Ze'));
    c.delat.set('X_122_Fraeser_Feedhold_Z_Achsen', this.feedholdZ);
    // Motor 2 svängning (plc:78314-78390). OUT_GS räknas med förra cykelns OUT_BS, som i PLC:n.
    const anfGS = minus && zon && !this.wzMotor2;
    const hand = c.lage.hand;
    this.merkerGS = (((hand && delatX(c, 'GVX_122_Taste_Motor_2_Grundstellung', false)) || anfGS) && zon) || ((this.merkerGS || inGS) && !this.merkerBS);
    this.outGS = this.merkerGS && !this.outBS;
    const anfBS = (plus && zon) || (minus && zon && this.wzMotor2);
    this.merkerBS = (((hand && delatX(c, 'GVX_122_Taste_Motor_2_Bereitstellung', false)) || anfBS) && zon) || ((this.merkerBS || inBS) && !this.merkerGS);
    this.outBS = this.merkerBS && !this.outGS;
    // Kontaktorerna (plc:78391-78396)
    this.outMotor1 = this.wzMotor1 && !this.wzMotor2 && !this.outMotor2;
    this.outMotor2 = this.wzMotor2 && !this.wzMotor1 && !this.outMotor1;
    c.delat.set('X_122_OUT_Fraeser_Bereitstellung_Ventil', this.outBS);
  }
}

/** Hjälp för tvillingen/testerna: läs styrningens PDO till N1501. */
export function lasKebUfRx(io: IoImage): KebUfRx {
  return kebUf.avkodaRx(io.n(SIG_122.KEB_UT));
}
