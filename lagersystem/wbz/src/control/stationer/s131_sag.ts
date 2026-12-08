/**
 * Modul 131 Sägeeinheit (BE2): sågmotorn på KEB F5C-omriktaren A101 (CANopen nod 50),
 * varvtal, last- och varvtalsövervakning, vektoraggregat version 2 och C-axelns pneumatik.
 *
 * Weinmanns POU:er (CMU_131_5001_01 plc:57406, X_131_Saegeinheit_5001_00):
 *   F_131_C_Achse_Pneumatik_Version_2 (79312), F_131_Drehzahl (79436), F_131_Drehzahlueberwachung
 *   (79578), F_131_Fehler_Meldungen (79745), F_131_Saege_KEB (80187), F_131_Vektoraggregat_Version_2
 *   (81106), PIQ_131_5001_01 (107483), PIQ_131_5002_00 (107591, KEB-PDO).
 * Rapporter: 02 §8, §12 (MU 131), §15.3–15.4; anteckningar_C §3, §5.
 *
 * Sågen kör fast fixdatavarvtal (GED_131_Werkzeugdrehzahl) – NC:ns S-värde används inte (02 §3.2).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { IoImage } from '../../core/io.ts';
import type { Tillstandsmaskin } from '../../core/tillstand.ts';
import { R_TRIG, TOF, TON } from '../../core/iec.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
// GEO_SAG_C_NOLL (C_Versatz, V.E 91) definieras med verktygsgeometrin i maskindata.ts.
import '../../job/maskindata.ts';
import type { MBuss } from '../mbuss.ts';
import { DELAT, l001 } from '../lagen.ts';
import { div10 } from '../kollision.ts';
import {
  AllesVerzoegertAus,

  Overrideovervakning,
  SIG_A315_STEUERUNG_IST_EIN,
  SIG_A341_SCHUTZTUER_GESCHLOSSEN,
  SIG_A351_RUECKMELDUNG_ANTRIEB_EIN,
  begarProgramavbrott,
  cncPrgLaeuft,
  delatN,
  delatX,
  feedholdAlla,
  iPosition,
  ist01,
  kanalFeedhold,
  meddelande,
  overridePoti,
  prgGlobalRunning,
  programabbruch1,
  registreraOmFri,
  soll01,
  zyklusStopOk,
  zyklusStart,
  zyklusAngehalten,
  quittieren,
  prgAbort,
} from './s470_axlar.ts';

// ── I/O (I/O-listan modul 131, anteckningar_C §8) ─────────────────────────────
export const SIG_131 = {
  KEB_IN: 'IV_FBD_SK_131_A101', // %ID118 TxPDO (UNS64)
  KEB_UT: 'QV_FBD_SK_131_A101', // %QD68 RxPDO (UNS64)
  RFG: 'QX_24O_A4_131_RFG', // %QX145.14
  RESET: 'QX_24O_A4_131_RESET', // %QX145.15
  S496: 'IX_24V_A4_131_S496', // %IX251.7 Drehzahlüberwachung
  Q101: 'IX_24V_A4_131_Q101', // %IX251.8 Motorschutz Säge
  S511: 'IX_24V_S2_131_S511', // %IX266.0 Bolzen Grundstellung
  S512: 'IX_24V_S2_131_S512', // %IX266.1 Bolzen aktiv
  KL104_0: 'IX_EKN_S2_131_KL104_0', // %IX267.8 N-matning finns
  Y512: 'QX_24V_S2_131_Y512', // %QX156.0 Verriegelung Bolzen
  Y513: 'QX_24V_S2_131_Y513', // %QX156.1 Bremse auf (Y12)
  Y514: 'QX_24N_S2_131_Y514', // %QX156.8 Zahnstange reinigen
  Y515: 'QX_24N_S2_131_Y515', // %QX156.9 Abblasen Z-Achse
} as const;

// ── KEB-PDO (PIQ_131_5002_00 plc:107631-107670) ───────────────────────────────
//
// PDO:erna är 8 byte (UNS64 i I/O-listan) men data/signaler.json har en signal per riktning.
// En JS-siffra rymmer 53 bitar, så fälten packas förlustfritt så här (kontrakt mot tvillingen):
//   TxPDO (in):  bit 0–15  ru.03 Istfrekvens som KEB skickar (INT16, 1/40 Hz; PLC:n negerar)
//                bit 16    O1 Fist=Fsoll   bit 17 O2 RUN ("F > 0 Hz")   bit 18 R1 Ready
//                bit 19–34 ru.00 Umrichterstatus (16 bit)
//                bit 35–50 ru.13 Geräteauslastung % (16 bit)
//   RxPDO (ut):  bit 0–15  op.10 Sollfrekvens (INT16, 1/40 Hz)
//                bit 16    Rechtslauf   bit 17 Linkslauf
//                bit 18–33 op.30 Verzögerungszeit   bit 34–49 op.28 Beschleunigungszeit

export interface KebSagTx {
  /** Istfrekvens som PLC:n ser den (GD_131_Eingang_KEB_Istfrequenz, 1/40 Hz). */
  istfrekvens: number;
  fistFsoll: boolean;
  fGroesser0: boolean;
  ready: boolean;
  umrichterstatus: number;
  auslastung: number;
}

export interface KebSagRx {
  sollfrekvens: number;
  rechtslauf: boolean;
  linkslauf: boolean;
  verzoegerungszeit: number;
  beschleunigungszeit: number;
}

const P16 = 2 ** 16;
const int16 = (v: number): number => {
  const u = ((Math.trunc(v) % P16) + P16) % P16;
  return u >= 0x8000 ? u - P16 : u;
};
const uint16 = (v: number): number => ((Math.trunc(v) % P16) + P16) % P16;

export const kebSag = {
  kodaTx(t: KebSagTx): number {
    // KEB skickar ru.03 med motsatt tecken; PLC:n negerar och teckenförlänger (plc:107639-107642)
    const raw = uint16(-t.istfrekvens);
    return raw + (t.fistFsoll ? 2 ** 16 : 0) + (t.fGroesser0 ? 2 ** 17 : 0) + (t.ready ? 2 ** 18 : 0) + uint16(t.umrichterstatus) * 2 ** 19 + uint16(t.auslastung) * 2 ** 35;
  },
  avkodaTx(v: number): KebSagTx {
    const raw = v % P16;
    const bit = (n: number): boolean => Math.floor(v / 2 ** n) % 2 === 1;
    return {
      istfrekvens: int16(-int16(raw)),
      fistFsoll: bit(16),
      fGroesser0: bit(17),
      ready: bit(18),
      umrichterstatus: Math.floor(v / 2 ** 19) % P16,
      auslastung: int16(Math.floor(v / 2 ** 35) % P16), // DWORD_TO_INT(SHR([1],16))
    };
  },
  kodaRx(r: KebSagRx): number {
    return uint16(r.sollfrekvens) + (r.rechtslauf ? 2 ** 16 : 0) + (r.linkslauf ? 2 ** 17 : 0) + uint16(r.verzoegerungszeit) * 2 ** 18 + uint16(r.beschleunigungszeit) * 2 ** 34;
  },
  avkodaRx(v: number): KebSagRx {
    const bit = (n: number): boolean => Math.floor(v / 2 ** n) % 2 === 1;
    return {
      sollfrekvens: int16(v % P16),
      rechtslauf: bit(16),
      linkslauf: bit(17),
      verzoegerungszeit: Math.floor(v / 2 ** 18) % P16,
      beschleunigungszeit: Math.floor(v / 2 ** 34) % P16,
    };
  },
};

// ── Parametrar (fixdata, 02 §13) ──────────────────────────────────────────────
const p = (namn: string, varde: number, enhet: string, fixdata: string, text: string): void => {
  definieraParameter({ namn, varde, enhet, kalla: `fixdata ${fixdata}`, fixdata, text });
};
p('SAG_VARVTAL', 3280, '1/min', 'GED_131_Werkzeugdrehzahl', 'Sågklingans varvtal (f2_k:31)');
p('SAG_VARVTAL_REDUCERAT', 2000, '1/min', 'GED_131_reduzierte_Werkzeugdrehzahl', 'Reducerat varvtal M350 (f2_x:173)');
p('SAG_GETRIEBEFAKTOR', 873, '1/1000', 'GER_131_Getriebefaktor_Motor_bis_Saegeblatt', 'Utväxling motor→klinga ×1000 (f2_x:171)');
p('SAG_BESCHLEUNIGUNG', 10, 's', 'GED_131_Beschleunigungszeit', 'KEB op.28 = värde × 200 (f2_x:175)');
p('SAG_VERZOEGERUNG', 10, 's', 'GED_131_Verzoegerungszeit', 'KEB op.30 = värde × 200 (f2_x:177)');
p('SAG_VERZOEGERUNG_2', 30, 's', 'GED_131_Verzoegerungszeit_2', 'KEB op.30 vid reducerat varv (f2_x:179)');
p('SAG_MIN_BELASTUNG', 2, '%', 'GED_131_min_Belastung', 'Underlast under drift → stopp + 131/11 (f2_x:161)');
p('SAG_MAX_BELASTUNG_BLOCKIERT', 150, '%', 'GED_131_Max_Belastung_blockiert', 'Överlast (latch) → 131/11 + programavbrott (f2_x:163); klampas till 180');
p('SAG_MAX_BELASTUNG_BLOCKIERT_MS', 500, 'ms', 'GET_131_Max_Belastung_blockiert', 'Fördröjning överlast (f2_x:165)');
p('SAG_MAX_BELASTUNG_FEEDHOLD', 120, '%', 'GED_131_Max_Belastung_Feedhold', 'Last för axelfeedhold (f2_x:167); klampas till 180');
p('SAG_MAX_BELASTUNG_FEEDHOLD_MS', 50, 'ms', 'GET_131_Max_Belastung_Feedhold', 'Fördröjning lastfeedhold (f2_x:169)');
p('SAG_GETRIEBEFAKTOR_E1', -6, '', 'GED_131_Getriebefaktor_Flex25_E1', 'Vektoraggregat C→A E1 (f2_x:181)');
p('SAG_OVERRIDE_EIN', 1, '0/1', 'GEX_131_Overrideueberwachung_ein', 'Override-/Zyklusstopp-övervakning (f2_s:88)');
p('SAG_OVERRIDE_GRANS', 3, '%', 'GEW_131_Overrideueberwachung_Untergrenze', 'Undre gräns override (f2_s:90)');
p('SAG_OVERRIDE_ZEIT_1', 60000, 'ms', 'GET_131_Overrideueberwachung_Zeit_1', 'Väntetid till axelfeedhold (f2_s:92)');
p('SAG_OVERRIDE_ZEIT_2', 60000, 'ms', 'GET_131_Overrideueberwachung_Zeit_2', 'Väntetid till sågstopp (f2_s:94)');
p('SAG_ZYKLUS_ANGEHALTEN', 60000, 'ms', 'GET_131_Zyklus_angehalten', 'Zyklus angehalten → sågstopp (f2_s:96)');

export interface S131Status {
  linkslauf: boolean;
  rechtslauf: boolean;
  spindelEin: boolean;
  laeuft: boolean;
  steht: boolean;
  reduziert: boolean;
  originalDrehzahl: boolean;
  ueberlast: boolean;
  unterlast: boolean;
  achsenfeedhold: boolean;
  drehzahlFeedhold: boolean;
  sollfrekvens: number;
  vektorwinkel: number;
  keb: KebSagTx;
}

export class S131Saege implements Styrningsdel {
  readonly namn = '131';

  // F_131_Saege_KEB
  private lxSpindelLinkslauf = false;
  private lxSpindelRechtslauf = false;
  private gxAusgangLinkslauf = false;
  private gxAusgangRechtslauf = false;
  private gxSpindelEin = false;
  private lx131SpindelLaeuft = false;
  private lxSaegenWurdeAngehalten = false;
  private lxErstesEinschalten = true; // LX_erstes_Einschalten_der_Saege := TRUE (VAR-init)
  private gxSpindelUeberlast = false;
  private gxSpindelUnterlast = false;
  private gxFehlerSpindelSollDrehen = false;
  private lxAchsenfeedholdBisSpindelDreht = false;
  private lxFehlerSpindelSollDrehen = false;
  private lxFehlerKebReady = false;
  private gxSpindelSteht = true;
  private gxSpindelStop = false;
  private readonly tonM355 = new TON(50); // TON_M355_verzoegert T#50ms (plc:80293)
  private readonly tonKeinProgramm = new TON(4 * 60_000); // T#4m (plc:80262)
  private readonly tonUeberlast = new TON(500);
  private readonly tonUeberlastFeedhold = new TON(50);
  private readonly tofAchsenfeedhold = new TOF(500); // TOF_Verzoegert_ein T#500ms (plc:80551)
  private readonly tonSollDrehen = new TON(1000); // T#1s (plc:80566)
  private readonly tonReady = new TON(1000); // T#1s (plc:80579)
  private readonly tofSteht = new TOF(20_000); // TOF_Verzoegert_Spindel_steht T#20s
  private readonly tonSteht = new TON(2000); // TON_Verzoegert_Spindel_steht_1 T#2s
  private readonly override: Overrideovervakning;
  // kvittenser räknade i scan (som GAX_QM i PLC:n)
  private qm: Record<number, boolean> = {};
  // F_131_Drehzahl
  private gxReduziert = false;
  private gxOriginaleDrehzahl = false;
  private sollfrekvens = 0;
  private motorfrekvens = 0;
  private motorfrekvensOriginal = 0;
  // F_131_Drehzahlueberwachung
  private readonly tonFreigabeUeberwachung = new TON(1500); // T#1s500ms (plc:79615)
  private readonly tofDrehzahl = new TOF(10); // T#10ms (plc:79651)
  private readonly tonAngelaufen = new TON(1500); // T#1500ms (plc:79663)
  private lxM352Merken = false;
  private gxDrehzahlFeedhold = false;
  private readonly tonMeldung8 = new TON(40_000); // T#40s (plc:80012)
  // Vektoraggregat V2
  private m268 = false;
  private m274 = false;
  private m269 = false;
  private m275 = false;
  private m266 = false;
  private m267 = false;
  private readonly tonM269 = new TON(500); // T#500ms (plc:81364)
  private readonly tonM275 = new TON(100); // T#100ms (plc:81370)
  private readonly tonBolzenAktiv = new TON(3000); // T#3s (plc:81379)
  private readonly tonBolzenGrund = new TON(3000); // T#3s (plc:81388)
  private stoerungBolzenAktiv = false;
  private stoerungBolzenGrund = false;
  private stoerungAAchse = false;
  private vektorwinkel = 0; // GD_131_Vektorwinkel 1/10°
  private zaehlerAVerstellungen = 0;
  private readonly rtQm274 = new R_TRIG();
  private readonly tonBolzenGrundIn = new TON(200); // PIQ_131_5001 TON_Verzoegert_1 T#200ms
  private readonly tonBolzenAktivIn = new TON(200); // TON_Verzoegert_2 T#200ms
  private inBolzenGrund = false;
  private inBolzenAktiv = false;
  // Pneumatik V2
  private y514 = false;
  private y515 = false;
  // Fehler (GX_131_Meldung_n)
  private gxMeldung2 = false;
  private gxMeldung3 = false;
  private gxMeldung6 = false;
  private gxMeldung11 = false;
  private gxMeldung13 = false;
  private readonly tonMeldung6 = new TON(100); // T#100ms (plc:79990)
  private readonly lt13 = new TON(3000); // T#3s (plc:80059)

  private readonly allesVerz = new AllesVerzoegertAus();
  private keb: KebSagTx = kebSag.avkodaTx(0);

  constructor(m: MBuss) {
    const k = (nr: number) => () => this.qm[nr] === true;
    m.registrera(350, { station: '131', text: 'Säge reduzierte Drehzahl (kvitto när reducerat varv valts)', kvittens: k(350) });
    m.registrera(351, { station: '131', text: 'Säge originale Drehzahl', kvittens: k(351) });
    m.registrera(352, { station: '131', text: 'Säge Linkslauf vorab (Automatik; första gången efter uppstart vid fullt varv)', kvittens: k(352) });
    m.registrera(353, { station: '131', text: 'Säge Linkslauf (kvitto vid fullt originalvarv)', kvittens: k(353) });
    m.registrera(354, { station: '131', text: 'Säge Rechtslauf (kvitto vid fullt originalvarv)', kvittens: k(354) });
    m.registrera(355, { station: '131', text: 'Säge Halt (utgångar av, F = 0)', kvittens: k(355) });
    m.registrera(266, { station: '131', text: 'Vektoraggregat Bremse lösen', kvittens: k(266) });
    m.registrera(267, { station: '131', text: 'Vektoraggregat Bremse schliessen', kvittens: k(267) });
    m.registrera(268, { station: '131', text: 'Vektoraggregat Bolzen aktiv (ohne Quittierung des Sensors)', kvittens: k(268) });
    m.registrera(269, { station: '131', text: 'Vektoraggregat Bolzen Grundstellung (500 ms)', kvittens: k(269) });
    m.registrera(274, { station: '131', text: 'Vektoraggregat Bolzen aktiv und Klemmung lösen (S512)', kvittens: k(274) });
    m.registrera(275, { station: '131', text: 'Vektoraggregat Bolzen Grundstellung und Klemmung spannen (S511, 100 ms)', kvittens: k(275) });
    // M357 "Säge Motor Vorab ein Linkslauf": dummykvitto i F_001_Baugruppenersatz eftersom FLEX5+ saknas (plc:60555-60558)
    registreraOmFri(m, 357, { station: '131', text: 'Säge Vorab ein Linkslauf – dummykvitto (ingen FLEX5+)', kvittens: () => true });
    this.override = new Overrideovervakning('131', {
      laeuft: () => this.lx131SpindelLaeuft,
      freigabe: () => this.saegenFreigabeSenast,
      gransProcent: () => param('SAG_OVERRIDE_GRANS'),
      t1: () => param('SAG_OVERRIDE_ZEIT_1'),
      t2: () => param('SAG_OVERRIDE_ZEIT_2'),
      tZyklus: () => param('SAG_ZYKLUS_ANGEHALTEN'),
    });
  }

  private saegenFreigabeSenast = false;

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.override.o, this.override.z];
  }

  get tillstand(): S131Status {
    return {
      linkslauf: this.gxAusgangLinkslauf,
      rechtslauf: this.gxAusgangRechtslauf,
      spindelEin: this.gxSpindelEin,
      laeuft: this.lx131SpindelLaeuft,
      steht: this.gxSpindelSteht,
      reduziert: this.gxReduziert,
      originalDrehzahl: this.gxOriginaleDrehzahl,
      ueberlast: this.gxSpindelUeberlast,
      unterlast: this.gxSpindelUnterlast,
      achsenfeedhold: this.tofAchsenfeedhold.q,
      drehzahlFeedhold: this.gxDrehzahlFeedhold,
      sollfrekvens: this.sollfrekvens,
      vektorwinkel: this.vektorwinkel,
      keb: this.keb,
    };
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const kvitt = quittieren(c);
    const M = (n: number): boolean => c.m.aktiv(n);

    // ── PIQ_131_5001/5002: ingångar (plc:107524-107538, 107631-107645)
    this.keb = kebSag.avkodaTx(io.n(SIG_131.KEB_IN));
    const fistFsoll = this.keb.fistFsoll;
    const fGr0 = this.keb.fGroesser0;
    const kebReady = this.keb.ready;
    const auslastung = this.keb.auslastung;
    this.inBolzenGrund = this.tonBolzenGrundIn.kor(io.x(SIG_131.S511), c.nu);
    this.inBolzenAktiv = this.tonBolzenAktivIn.kor(io.x(SIG_131.S512), c.nu);
    c.delat.set('GX_131_IN_Verriegelungsbolzen_Aktiv', this.inBolzenAktiv);
    const allesVerz = this.allesVerz.kor(c);
    const antriebVerz = c.lage.drivTill; // GX_001_Antrieb_ist_ein_verzoegert
    const steuerungEin = c.lage.styrspanning; // GX_001_Steuerung_ist_ein
    const prgAbortJetzt = prgAbort(c); // GX_001_PRGAbort
    const zyklusStartJetzt = zyklusStart(c); // GX_001_Zyklus_start
    const automatik = c.lage.automatik;
    const prgLaeuft = cncPrgLaeuft(c);
    const tasterEin = delatX(c, 'GVX_Taster_Saege_ein', false);
    const tasterAus = delatX(c, 'GVX_Taster_Saege_aus', false);

    // ── F_131_C_Achse_Pneumatik_Version_2 (plc:79369-79428)
    this.pneumatik(c, antriebVerz);

    // ── F_131_Drehzahl (plc:79477-79571)
    this.drehzahl(c, M);

    // ── F_131_Drehzahlueberwachung (plc:79610-79673)
    const freigabeUeberwachung = this.tonFreigabeUeberwachung.kor(!M(351), c.nu);
    this.gxDrehzahlFeedhold = this.tofDrehzahl.kor(
      this.gxSpindelEin &&
        !this.gxReduziert &&
        freigabeUeberwachung &&
        !this.lxM352Merken &&
        !io.x(SIG_131.S496) &&
        !this.override.spindelFeedholdOverride &&
        !this.override.spindelFeedholdZyklus,
      c.nu,
    );
    const angelaufen = this.tonAngelaufen.kor(fistFsoll && fGr0, c.nu);
    this.lxM352Merken = (M(352) || this.lxM352Merken) && !angelaufen;
    if (this.gxDrehzahlFeedhold) feedholdAlla(c, '131: Drehzahlüberwachung S496 (X_131_Saegen_Drehzahlueberwachung_Feedhold)');

    // ── F_131_Fehler_Meldungen (plc:79894-80099)
    const q101 = io.x(SIG_131.Q101);
    // 2 Frequenzumrichter Säge: MSS ok AND Antrieb ein verz. AND NOT KEB Ready, latch (plc:79950-79958)
    this.gxMeldung2 = ((q101 && antriebVerz && !kebReady) || this.gxMeldung2) && !kvitt;
    // 3 Motorschutzschalter Säge: NOT Q101, latch, kräver Steuerung ein (plc:79960-79964)
    this.gxMeldung3 = (!q101 || this.gxMeldung3) && !kvitt && steuerungEin;
    // 6 Paarfehler: båda givarna 100 ms (plc:79985-79996)
    const t6 = this.tonMeldung6.kor(this.inBolzenGrund && this.inBolzenAktiv, c.nu);
    this.gxMeldung6 = (t6 || (this.gxMeldung6 && !kvitt)) && steuerungEin;
    // 11 Säge läuft nicht: Über-/Unterlast, latch (plc:80040-80047)
    this.gxMeldung11 = (this.gxSpindelUeberlast || this.gxSpindelUnterlast || this.gxMeldung11) && !kvitt;
    // 13 Spannungsversorgung DO-Klemmen: NOT KL104_0 AND Antrieb einschalten verz. i 3 s (plc:80055-80062)
    const antriebEinschaltenVerz = l001(c).GX_001_Antrieb_einschalten_verzoegert; // TON 500 ms på K358 (s012_tillslag)
    this.gxMeldung13 = (this.lt13.kor(!io.x(SIG_131.KL104_0) && antriebEinschaltenVerz, c.nu) || this.gxMeldung13) && !kvitt;
    // 8 Drehzahlüberwachung: feedhold och inte Zyklus angehalten i 40 s (plc:80008-80024)
    const m8 = this.tonMeldung8.kor(this.gxDrehzahlFeedhold && !zyklusAngehalten(c), c.nu);
    meddelande(c, '131/2', this.gxMeldung2);
    meddelande(c, '131/3', this.gxMeldung3);
    meddelande(c, '131/4', this.stoerungBolzenAktiv && steuerungEin); // plc:79966-79970
    meddelande(c, '131/5', this.stoerungBolzenGrund && steuerungEin); // plc:79972-79976
    meddelande(c, '131/6', this.gxMeldung6);
    meddelande(c, '131/7', this.stoerungAAchse); // plc:79998-80000
    // 131/8: DiagInput kat 5 men GX_131_Meldung_8 tilldelas aldrig → fäller inte Alles_OK (plc:80012-80024).
    // Katalogen har kategorin 'varning', vilket ger samma verkan på allesOk.
    meddelande(c, '131/8', m8);
    meddelande(c, '131/11', this.gxMeldung11);
    meddelande(c, '131/13', this.gxMeldung13);
    meddelande(c, '131/14', this.meldung14());

    // ── F_131_Saege_KEB (plc:80233-80700)
    const saegenFreigabe =
      io.x(SIG_A341_SCHUTZTUER_GESCHLOSSEN) && io.x(SIG_A315_STEUERUNG_IST_EIN) && antriebVerz && (!programabbruch1(c) || zyklusStopOk(c));
    this.saegenFreigabeSenast = saegenFreigabe;
    this.lxSaegenWurdeAngehalten = ((this.lxSaegenWurdeAngehalten && !zyklusStartJetzt) || !saegenFreigabe) && this.gxSpindelEin;
    const xycInPos = iPosition(io, 'X1') && iPosition(io, 'Y1') && iPosition(io, 'C1');
    const lxM355 = (M(355) || this.gxSpindelUeberlast || this.gxSpindelUnterlast) && !M(352) && !M(353) && !M(354);
    const tonKeinProgramm = this.tonKeinProgramm.kor(!prgLaeuft && this.gxSpindelEin, c.nu);
    const sageAusKeinProgramm =
      tonKeinProgramm || (!prgLaeuft && this.gxSpindelEin && !zyklusStopOk(c)) || (!prgLaeuft && this.gxSpindelEin && !saegenFreigabe) || (!prgLaeuft && automatik);
    const gxSaegeStop = false; // manuelle Ablage/615-optionerna finns inte (plc:80279-80290)
    const m355Verz = this.tonM355.kor(lxM355, c.nu);

    // Kvittenser med förra cykelns utgångar (de räknas före utgångarna i POU:n)
    this.qm[355] = M(355) && !this.gxAusgangLinkslauf && !this.gxAusgangRechtslauf && !fGr0 && fistFsoll;
    if (this.lxErstesEinschalten) {
      // Operatorprioritet: (M352 AND (...)) OR NOT Automatik (plc:80304-80312)
      this.qm[352] = (M(352) && this.gxAusgangLinkslauf && fGr0 && fistFsoll && !this.gxReduziert && this.gxOriginaleDrehzahl) || !automatik;
    } else {
      this.qm[352] = M(352) && ((this.gxAusgangLinkslauf && fGr0) || !automatik);
    }
    if (this.lxErstesEinschalten && this.gxAusgangLinkslauf && fGr0 && fistFsoll && !this.gxReduziert && this.gxOriginaleDrehzahl) {
      this.lxErstesEinschalten = false;
    }
    this.qm[353] = M(353) && this.gxAusgangLinkslauf && fGr0 && fistFsoll && !this.gxReduziert && this.gxOriginaleDrehzahl;
    this.qm[354] = M(354) && this.gxAusgangRechtslauf && fGr0 && fistFsoll && !this.gxReduziert && this.gxOriginaleDrehzahl;

    // Regulatorfrigivning KEB (plc:80353-80358)
    const rfg = allesVerz && !this.gxMeldung2 && !this.gxMeldung11;

    // Latchar Linkslauf/Rechtslauf (plc:80360-80412)
    const tor1 = !delatX(c, 'X_012_Schutztuer1_Feedhold', false);
    const tor2 = !delatX(c, 'X_012_Schutztuer2_Feedhold', false);
    const linksNy =
      (M(353) || (M(352) && automatik) || tasterEin || this.lxSpindelLinkslauf) &&
      !M(355) &&
      !M(354) &&
      !this.lxSpindelRechtslauf &&
      (!fGr0 || this.lxSpindelLinkslauf) &&
      !m355Verz &&
      !sageAusKeinProgramm &&
      !tasterAus &&
      !prgAbortJetzt &&
      tor1 &&
      tor2;
    this.lxSpindelLinkslauf = linksNy;
    this.lxSpindelRechtslauf =
      (M(354) || this.lxSpindelRechtslauf) &&
      !M(355) &&
      !M(352) &&
      !M(353) &&
      !this.lxSpindelLinkslauf &&
      (!fGr0 || this.lxSpindelRechtslauf) &&
      !m355Verz &&
      !sageAusKeinProgramm &&
      !tasterAus &&
      !prgAbortJetzt &&
      tor1 &&
      tor2;

    // Utgångarna (plc:80414-80432) läser GX_131_Spindel_stop från förra cykeln (den räknas längre ner)
    const sparr =
      !this.gxSpindelStop &&
      saegenFreigabe &&
      !this.lxSaegenWurdeAngehalten &&
      !gxSaegeStop &&
      !this.override.spindelFeedholdOverride &&
      !this.override.spindelFeedholdZyklus;
    this.gxAusgangLinkslauf = this.lxSpindelLinkslauf && sparr;
    this.gxAusgangRechtslauf = this.lxSpindelRechtslauf && sparr;
    this.gxSpindelEin = this.lxSpindelRechtslauf || this.lxSpindelLinkslauf;
    // GX_131_Spindel_stop (plc:80455-80462): stoppa först när X, Y och C står i position
    this.gxSpindelStop = (!saegenFreigabe || this.gxSpindelUeberlast || this.lxSaegenWurdeAngehalten) && xycInPos && this.gxSpindelEin;
    const spindelStop = this.gxSpindelStop;
    // Spindel läuft (latch på Fist=Fsoll, plc:80435-80440)
    this.lx131SpindelLaeuft = (fistFsoll || this.lx131SpindelLaeuft) && fGr0 && (this.gxAusgangLinkslauf || this.gxAusgangRechtslauf);
    c.delat.set('X_131_Spindel_laeuft', this.lx131SpindelLaeuft);
    // Spindel steht (plc:80441-80452)
    const tofSteht = this.tofSteht.kor(this.gxAusgangLinkslauf || this.gxAusgangRechtslauf, c.nu);
    this.gxSpindelSteht = this.tonSteht.kor(!fGr0 && (allesVerz || (!allesVerz && !tofSteht)), c.nu);
    // Feedhold vid återstart (plc:80464-80474)
    this.lxAchsenfeedholdBisSpindelDreht =
      (spindelStop || (this.lxAchsenfeedholdBisSpindelDreht && (!fistFsoll || !fGr0))) && this.gxSpindelEin && prgLaeuft;

    // Under-/överlast (plc:80476-80510)
    this.gxSpindelUnterlast = ((rfg && this.lx131SpindelLaeuft && auslastung < param('SAG_MIN_BELASTUNG')) || this.gxSpindelUnterlast) && !kvitt;
    const maxBlock = Math.min(param('SAG_MAX_BELASTUNG_BLOCKIERT'), 180); // plc:79519-79523
    const ueber = this.tonUeberlast.kor(rfg && this.lx131SpindelLaeuft && auslastung >= maxBlock, c.nu, param('SAG_MAX_BELASTUNG_BLOCKIERT_MS'));
    this.gxSpindelUeberlast = (ueber || this.gxSpindelUeberlast) && !kvitt;
    if (this.gxSpindelUeberlast || this.gxSpindelUnterlast) begarProgramavbrott(c, '131 Säge Über-/Unterlast'); // plc:65605-65616
    // Lastfeedhold (plc:80512-80553)
    const maxFh = Math.min(param('SAG_MAX_BELASTUNG_FEEDHOLD'), 180);
    const tonFh = this.tonUeberlastFeedhold.kor(rfg && auslastung >= maxFh, c.nu, param('SAG_MAX_BELASTUNG_FEEDHOLD_MS'));
    const achsenfeedhold = this.tofAchsenfeedhold.kor(
      this.lxAchsenfeedholdBisSpindelDreht || this.gxSpindelUeberlast || this.gxFehlerSpindelSollDrehen || tonFh,
      c.nu,
    );
    if (achsenfeedhold) feedholdAlla(c, '131: Achsenfeedhold von Säge (X_131_Achsenfeedhold_von_Saege)');
    // Fel "soll drehen" / "KEB Ready" (plc:80555-80600)
    this.lxFehlerSpindelSollDrehen = this.tonSollDrehen.kor(
      (((this.gxAusgangLinkslauf || this.gxAusgangRechtslauf) && !fGr0) || this.lxFehlerSpindelSollDrehen) && !kvitt && prgLaeuft,
      c.nu,
    );
    this.lxFehlerKebReady = this.tonReady.kor((((this.gxAusgangLinkslauf || this.gxAusgangRechtslauf) && !kebReady) || this.lxFehlerKebReady) && !kvitt, c.nu);
    this.gxFehlerSpindelSollDrehen = this.lxFehlerSpindelSollDrehen || this.lxFehlerKebReady;
    const reset = !kebReady && kvitt;

    // Override-/Zyklusstopp (plc:80792-81045)
    const nolla = M(355) || M(353) || M(352) || M(354) || !prgLaeuft || !prgGlobalRunning(c);
    this.override.scan(c, param('SAG_OVERRIDE_EIN') === 1, nolla || tonKeinProgramm, nolla);
    if (this.override.axelFeedholdOverride) kanalFeedhold(c, 2, '131: Feedhold wg. Override < Untergrenze');
    if (this.override.axelFeedholdZyklus) kanalFeedhold(c, 2, '131: Feedhold wg. Zyklus angehalten');
    meddelande(c, '131/93', this.override.axelFeedholdOverride);
    meddelande(c, '131/94', this.override.spindelFeedholdZyklus);
    meddelande(c, '131/95', param('SAG_OVERRIDE_EIN') !== 1 && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN));

    // ── F_131_Vektoraggregat_Version_2 (plc:81160-81461)
    this.vektoraggregat(c, M, kvitt);

    // ── PIQ_131_5002: utgångar (plc:107653-107669)
    const beschl = param('SAG_BESCHLEUNIGUNG') * 200;
    const verz = (this.gxReduziert ? param('SAG_VERZOEGERUNG_2') : param('SAG_VERZOEGERUNG')) * 200;
    io.skriv(
      SIG_131.KEB_UT,
      kebSag.kodaRx({ sollfrekvens: this.sollfrekvens, rechtslauf: this.gxAusgangRechtslauf, linkslauf: this.gxAusgangLinkslauf, verzoegerungszeit: verz, beschleunigungszeit: beschl }),
    );
    io.skriv(SIG_131.RFG, rfg);
    io.skriv(SIG_131.RESET, reset);
    io.skriv(SIG_131.Y512, this.utBolzen);
    io.skriv(SIG_131.Y513, this.utBremse);
    io.skriv(SIG_131.Y514, this.y514);
    io.skriv(SIG_131.Y515, this.y515);
    c.delat.set('GX_131_Spindel_steht', this.gxSpindelSteht);
    c.delat.set('GX_131_Spindel_ein', this.gxSpindelEin);
    c.delat.set(DELAT.SAGA_VANSTER, this.gxAusgangLinkslauf); // läses av lagen.ts
    c.delat.set(DELAT.SAGA_HOGER, this.gxAusgangRechtslauf);
    c.delat.set('GX_131_Meldung_2', this.gxMeldung2); // F_012_Einschaltung_Antrieb spärrar K358 (03 §2.3)
  }

  // ── F_131_Drehzahl ───────────────────────────────────────────────────────────
  private drehzahl(c: Styrkontext, M: (n: number) => boolean): void {
    const g = param('SAG_GETRIEBEFAKTOR') / 1000;
    // LD_131_Motorfrequenz / _original är VAR (behåller värdet när ingen riktning är utstyrd)
    let motorfrekvens = this.motorfrekvens;
    let original = this.motorfrekvensOriginal;
    if (this.gxReduziert) {
      const f = param('SAG_VARVTAL_REDUCERAT') / g / 60;
      if (this.gxAusgangLinkslauf) motorfrekvens = f;
      else if (this.gxAusgangRechtslauf) motorfrekvens = -f;
    } else {
      const f = param('SAG_VARVTAL') / g / 60;
      if (this.gxAusgangLinkslauf) {
        motorfrekvens = f;
        original = f * 40;
      } else if (this.gxAusgangRechtslauf) {
        motorfrekvens = f; // plc:79499: positivt även vid Rechtslauf (bara original negeras)
        original = -f * 40;
      }
    }
    this.motorfrekvens = motorfrekvens;
    this.motorfrekvensOriginal = original;
    this.sollfrekvens = Math.round(motorfrekvens * 40); // REAL_TO_INT (plc:79507)
    const istVarv = Math.round((this.keb.istfrekvens / 40) * 60 * g); // GD_131_IST_Werkzeugdrehzahl
    c.delat.set('GD_131_IST_Werkzeugdrehzahl', istVarv);
    // Reducerat varv (plc:79528-79546). X_473_A_Achse_Servo = FALSE.
    if (M(350) && !M(351) && !M(352) && !M(353) && !M(354)) this.gxReduziert = true;
    this.qm[350] = M(350) && this.gxReduziert;
    if ((M(351) || M(352) || M(353) || M(354) || delatX(c, 'GVX_Taster_Saege_ein', false) || (!this.gxAusgangLinkslauf && !this.gxAusgangRechtslauf)) && !M(350)) {
      this.gxReduziert = false;
    }
    this.qm[351] = M(351) && !this.gxReduziert;
    // Originalvarv nått (plc:79548-79556)
    this.gxOriginaleDrehzahl = !this.gxReduziert && this.keb.istfrekvens >= original - 5 && (this.gxAusgangLinkslauf || this.gxAusgangRechtslauf);
    // C-axeln med reducerad hastighet: klinga > 2020 1/min och A ≥ 50,0° (plc:79562-79571)
    const reduceraC = istVarv > param('SAG_VARVTAL_REDUCERAT') + 20 && !(ist01(c.io, 'A1') < 500);
    const r = (c.delat.get(DELAT.REDUCERAD) as Record<string, boolean> | undefined) ?? {};
    r.C1 = reduceraC; // FC_10_SetReducedSpeedAxe(…, 4) – sekvensen/rörelsedelen läser 'reduceradHastighet'
    c.delat.set(DELAT.REDUCERAD, r);
  }

  // ── F_131_C_Achse_Pneumatik_Version_2 ────────────────────────────────────────
  private utBremse = false;
  private utBolzen = false;
  private pneumatik(c: Styrkontext, antriebVerz: boolean): void {
    const io = c.io;
    const y1Soll = soll01(io, 'Y1');
    const y1Ist = ist01(io, 'Y1');
    const zahnstangeBlasen = y1Soll - 2 > y1Ist || y1Soll + 2 < y1Ist; // plc:79377-79384
    const overrideOk = overridePoti(c) > 500;
    // Pickup ES 4 finns inte: D_WPos2 = 0 (plc:79388)
    const pickupY = Math.trunc(delatN(c, 'ES4.D_WPos2', 0) / 10000);
    const iWechselbereich = div10(y1Ist) + 2 > pickupY && div10(y1Ist) - 2 < pickupY;
    this.y514 = zahnstangeBlasen && overrideOk && antriebVerz && !this.y515;
    this.y515 = !iPosition(io, 'Z1') && ist01(io, 'Z1') > 7000 && overrideOk && antriebVerz && !this.y514 && !iWechselbereich;
    // Y513 Bremse auf / Y512 Bolzen (plc:79417-79426) – med vektoraggregatets latchar från förra cykeln
    this.utBremse = (this.m274 && !this.m267) || this.m266;
    this.utBolzen = this.m274 || this.m268;
  }

  // ── F_131_Vektoraggregat_Version_2 ───────────────────────────────────────────
  private meldung14(): boolean {
    // plc:81185-81196: E1 = V.E 278 (0 → fixdata); fel om E1 = 0 eller V.E 278 ≠ fixdata. Styrningen
    // skriver själv V.E 278 = E1 (plc:81244-81253), så felet uppstår bara om fixdata är 0.
    return param('SAG_GETRIEBEFAKTOR_E1') === 0;
  }

  private vektoraggregat(c: Styrkontext, M: (n: number) => boolean, kvitt: boolean): void {
    const e1 = param('SAG_GETRIEBEFAKTOR_E1');
    // C_Versatz (C-läget vid A = 90°) kommer från NC via V.E 91 (plc:81198-81203). NC skriver den i början av
    // t5SgVEKTOR_3 (N0014 V.E.SPS_91 = WZ_INFO[5]·10), innan bulten går in; sekvensen bultar runt samma C-läge
    // (plan.ts vektorInstruktioner: C = GEO_SAG_C_NOLL − (90 − A)·E1). Saknas värdet i delat gäller samma
    // parameter, annars blir vinkeln 900 − C1·10/E1 och fel 131/7 kommer vid M274 [T: WZ_INFO[5] = OffsetC].
    const cVersatz = delatN(c, 'VE.91', Math.round(param('GEO_SAG_C_NOLL') * 10));
    if (kvitt && !this.inBolzenAktiv && this.stoerungAAchse) this.vektorwinkel = delatN(c, 'VE.90', this.vektorwinkel);
    if (this.m274 && this.inBolzenAktiv) {
      // plc:81208-81214 (DINT-division)
      this.vektorwinkel = 900 - Math.trunc((cVersatz - ist01(c.io, 'C1')) / e1);
    }
    const a1 = ist01(c.io, 'A1');
    const rad1 = this.m274 && this.inBolzenAktiv && (this.vektorwinkel > a1 + 150 || this.vektorwinkel < a1 - 150);
    this.stoerungAAchse = rad1 || this.vektorwinkel > 920 || this.vektorwinkel < -10 || (this.stoerungAAchse && !kvitt); // plc:81216-81237
    if (((this.m274 && this.inBolzenAktiv && !this.stoerungAAchse) && !prgGlobalRunning(c))) {
      c.delat.set('VE.90', this.vektorwinkel);
    }
    c.delat.set('VE.278', e1);

    const lxVektoraggregat =
      !M(269) && !M(275) && (prgGlobalRunning(c) || cncPrgLaeuft(c) || (!l001(c).GX_001_Wahlschalter_Hand_Automatik && !l001(c).GX_001_Taste_Grundstellung_anfahren));
    this.m268 = (M(268) || this.m268) && lxVektoraggregat;
    this.m274 = (M(274) || this.m274) && lxVektoraggregat;
    this.qm[268] = M(268) && this.m268 && this.utBolzen;
    this.qm[274] = M(274) && this.m274 && this.inBolzenAktiv;
    this.m269 = (M(269) || this.m269) && !M(268) && !M(275);
    this.m275 = (M(275) || this.m275) && !M(268) && !M(274);
    this.qm[269] = this.tonM269.kor(M(269) && this.m269 && !this.utBolzen, c.nu);
    this.qm[275] = this.tonM275.kor(M(275) && this.m275 && this.inBolzenGrund, c.nu);
    this.stoerungBolzenAktiv = this.tonBolzenAktiv.kor(((this.m274 && !this.inBolzenAktiv) || this.stoerungBolzenAktiv) && !kvitt, c.nu);
    this.stoerungBolzenGrund = this.tonBolzenGrund.kor(
      ((((!this.m274 || this.m275) && !this.m268 && !this.inBolzenGrund) || this.stoerungBolzenGrund) && !kvitt),
      c.nu,
    );
    this.m266 = (M(266) || this.m266) && !M(267) && !M(275);
    this.m267 = (M(267) || this.m267) && this.m274;
    this.qm[266] = M(266) && this.m266 && this.utBremse;
    this.qm[267] = M(267) && !this.m266 && !this.utBremse;
    if (this.rtQm274.kor(this.qm[274] === true)) this.zaehlerAVerstellungen++;
    c.delat.set('GD_131_Zaehler_A_Verstellungen', this.zaehlerAVerstellungen);
  }
}

/** Hjälp för tvillingen och testerna: KEB-status för given frekvens. */
export function kebSagStatus(istfrekvens: number, sollfrekvens: number, last = 0, ready = true): number {
  const fGr0 = Math.abs(istfrekvens) > 0;
  return kebSag.kodaTx({
    istfrekvens,
    fistFsoll: Math.abs(istfrekvens - sollfrekvens) <= 0 || (sollfrekvens === 0 && !fGr0),
    fGroesser0: fGr0,
    ready,
    umrichterstatus: 0,
    auslastung: last,
  });
}

/** Läs styrningens RxPDO (för tvillingen). */
export function lasKebSagRx(io: IoImage): KebSagRx {
  return kebSag.avkodaRx(io.n(SIG_131.KEB_UT));
}
