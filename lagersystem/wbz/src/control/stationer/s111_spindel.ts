/**
 * Modul 111 Spindel 12 kW (BE3, frässpindel S3) med verktygsspänning, serienummerkontroll,
 * C-axelns pneumatik, FLEX5-kopplingen och övervakningarna – samt spindelkylningen 101 och
 * centralsmörjningen 105 (egna Styrningsdel i samma fil).
 *
 * Weinmanns POU:er (CMU_111_5005_00 plc:57199, ordning 57264-57279): F_111_allgemein_Spindel (74745),
 * F_111_C_Achse_Pneumatik (74933), F_111_Fehler_Meldungen (75038), F_111_S_Funktionen (75941),
 * F_111_Spindel_12KW (76305), F_111_Ueberwachungen (76514), F_111_Vektoraggregat (77241),
 * F_111_Werkzeugspannung (77403), F_111_SerialNumberCheck (76132), PIQ_111_5005_00 (106819);
 * FLEX5: CMU_111_5003_00 / F_111_FLEX5_Unit (75448); spindelns S-process och kvittens i
 * F_250_Enable (86470-86640); spindelfeedhold i F_001_Feedhold (61536-61612).
 * Rapporter: 02 §5, §6.6, §11, §12 (MU 111/101/105), §15.4; anteckningar_A §6, anteckningar_B.
 *
 * I dag styr NC:n S3 direkt (telegram 116). I den egna styrningen styr 111 spindeln via
 * SP.S3.* (core/axel.ts): START, RIKTNING_VANSTER, BORVARV. Börvarvet läses ur c.delat
 * 'S3.Sollvarv' (1/min, sätts av sekvensen före M3/M4; skrivs då till BORVARV) eller, om den
 * saknas, ur SP.S3.BORVARV som sekvensen skrivit.
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { IoImage } from '../../core/io.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { sp } from '../../core/axel.ts';
import { F_TRIG, R_TRIG, TOF, TON, TP } from '../../core/iec.ts';
import { fix } from '../../model/maskin.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import type { MBuss } from '../mbuss.ts';
import { l001 } from '../lagen.ts';
import { ES7 } from '../kollision.ts';
import {
  AllesVerzoegertAus,
  Meldung,
  Overrideovervakning,
  axelFeedhold,
  SIG_A315_STEUERUNG_IST_EIN,
  SIG_A341_SCHUTZTUER_GESCHLOSSEN,
  SIG_A351_RUECKMELDUNG_ANTRIEB_EIN,
  begarProgramavbrott,
  cncPrgLaeuft,
  delatN,
  delatX,
  iPosition,
  ist01,
  kanalFeedhold,
  meddelande,
  overridePoti,
  prgAbort,
  prgGlobalRunning,
  programabbruch1,
  quittieren,
  rattad,
  registreraOmFri,
  tasteZyklusStart,
  zyklusStart,
  zyklusStopOk,
} from './s470_axlar.ts';

// ── I/O (I/O-listan modul 111/101/105, anteckningar_B §8) ─────────────────────
export const SIG_111 = {
  B551: 'IX_24V_F2_111_B551', // %IX256.0 WZW Fehler oben
  B552: 'IX_24V_F2_111_B552', // %IX256.1 WZW Fehler unten
  B586: 'IX_24V_F2_111_B586', // %IX256.8 Seriennummer Daten
  B587: 'IX_24V_F2_111_B587', // %IX256.9 Kolbenstange Grundstellung
  A595: 'IX_24V_F2_111_A595', // %IX257.0 Spindel steht (Drehzahlüberwachung)
  S598: 'IX_24V_F2_111_S598', // %IX257.1 Werkzeug freigeben (Taster)
  S561: 'IX_24V_F2_111_S561', // %IX257.8 FLEX5 Verriegelungsbolzen Grundstellung
  S562: 'IX_24V_F2_111_S562', // %IX257.9 FLEX5 Verriegelungsbolzen aktiv
  B588: 'IW_24V_FA_111_B588', // %IW260 Spannsatz analog 0..32767
  KL101_0: 'IX_EKN_F2_111_KL101_0', // %IX263.0
  Y514: 'QX_24V_F2_111_Y514', // %QX148.0 C-Achse Y10
  Y515: 'QX_24V_F2_111_Y515', // %QX148.1 C-Achse Y11
  Y516: 'QX_24V_F2_111_Y516', // %QX148.8 C-Achse Y12
  Y517: 'QX_24V_F2_111_Y517', // %QX148.9 Späne abblasen
  B585: 'QX_24V_F2_111_B585', // %QX149.0 Seriennummer Takt
  Y591: 'QX_24V_F2_111_Y591', // %QX149.1 Konus abblasen
  Y598: 'QX_24V_F2_111_Y598', // %QX149.8 Werkzeugspanner lösen
  Y562: 'QX_24V_F2_111_Y562', // %QX149.9 FLEX5 Verriegelung Bolzen
  ZSW1_S3: 'IW_FBD_AX_472_N127_ZSW1', // telegram 116 S3
  // 101
  Q61_101: 'IX_24V_A4_101_Q61', // %IX251.6 Motorschutz Spindelkühlung
  B65: 'IX_24V_F2_101_B65', // %IX258.0 Durchfluss ok
  K63: 'QX_24N_A4_101_K63', // %QX145.8 Spindelkühlung ein
  // 105
  A74FS: 'IX_24V_G2_105_A74FS', // %IX272.0 Füllstand
  A75DR: 'IX_24V_G2_105_A75DR', // %IX272.1 Druck erreicht
  K78: 'QX_24V_A4_105_K78', // %QX145.3 Schmierung ein
} as const;

// ── Parametrar ────────────────────────────────────────────────────────────────
const pf = (namn: string, varde: number, enhet: string, fixdata: string, text: string): void => {
  definieraParameter({ namn, varde, enhet, kalla: `fixdata ${fixdata}`, fixdata, text });
};
pf('SP_S2_MIN', 29416, 'ink', 'GEW_111_S2MinVal', 'B588 teach "entspannt" (f2-111-A10:8)');
pf('SP_S3_MAX', 1902, 'ink', 'GEW_111_S3MaxVal', 'B588 teach "gespannt ohne WZ" (f2-111-A10:10)');
pf('SP_S4_MIN', 5050, 'ink', 'GEW_111_S4MinVal', 'B588 teach "gespannt mit WZ" min (f2-111-A10:12)');
pf('SP_S4_MAX', 10201, 'ink', 'GEW_111_S4MaxVal', 'B588 teach "gespannt mit WZ" max (f2-111-A10:14)');
pf('SP_SERIENUMMER', 43524, '', 'GED_111_SerialNumberSpindle', 'Spindelns serienummer (f2-111-A10:16)');
pf('SP_MAX_BELASTUNG_BLOCKIERT', 150, '%', 'GEW_111_Max_Belastung_blockiert', 'Överlast → GX_111_SpindelBlockiert (f2_x:144)');
pf('SP_VERZ_BLOCKIERT', 500, 'ms', 'GED_111_Verzoegerung_Blockiert', 'Fördröjning överlast (f2_x:146)');
pf('SP_MAX_BELASTUNG_FEEDHOLD', 120, '%', 'GEW_111_Max_Belastung_Feedhold', 'Last för kanal-3-feedhold (f2_x:148)');
pf('SP_VERZ_FEEDHOLD', 500, 'ms', 'GED_111_Verzoegerung_Feedhold', 'Fördröjning lastfeedhold (f2_x:150)');
pf('SP_OVERRIDE_EIN', 1, '0/1', 'GEX_111_Overrideueberwachung_ein', 'Override-/Zyklusstopp-övervakning (f2_s:77)');
pf('SP_OVERRIDE_GRANS', 3, '%', 'GEW_111_Overrideueberwachung_Untergrenze', 'Undre gräns override (f2_s:79)');
pf('SP_OVERRIDE_ZEIT_1', 60000, 'ms', 'GET_111_Overrideueberwachung_Zeit_1', 'Väntetid till axelfeedhold (f2_s:81)');
pf('SP_OVERRIDE_ZEIT_2', 60000, 'ms', 'GET_111_Overrideueberwachung_Zeit_2', 'Väntetid till spindelstopp (f2_s:83)');
pf('SP_ZYKLUS_ANGEHALTEN', 60000, 'ms', 'GET_111_Zyklus_angehalten', 'Zyklus angehalten → spindelstopp (f2_s:85)');
definieraParameter({
  namn: 'SP_SERIENUMMER_KONTROLL',
  varde: 1,
  enhet: '0/1',
  kalla: 'F_111_SerialNumberCheck plc:76132-76297 (anropas inte i HOMAG:s simulering, plc:57275)',
  text: '1 = serienumret läses via B585/B586 och jämförs (Weinmann). 0 = kontrollen hoppas över (tvilling utan ROM)',
});
pf('SMOR_PAUS', 3, 'min', 'GED_105_Schmierung_pause', 'Smörjpaus (f2_s:55)');
pf('SMOR_MAX_PUMPTID', 20000, 'ms', 'GED_105_Schmierung_max_Pumpenzeit_V1', 'Tryck inom (f2_s:57)');

/** Toleranser för spänngivaren (PIQ_111_5005 plc:106948-106956). */
export const LCW = { Tol0_3: 981, Tol0_5: 1635, MinMaxLimit: 327, ADMaxVal: 32767 } as const;

/** Spänngivarens tillstånd (S2/S3/S4-emuleringen i PIQ_111_5005, plc:106966-106976). */
export function spannzustand(b588: number, b587: boolean): { entspannt: boolean; ohneWz: boolean; mitWz: boolean } {
  return {
    entspannt: b588 >= param('SP_S2_MIN') - LCW.Tol0_3 && b588 < LCW.ADMaxVal - LCW.MinMaxLimit && !b587,
    ohneWz: b588 > LCW.MinMaxLimit && b588 <= param('SP_S3_MAX') + LCW.Tol0_5 && b587,
    mitWz: b588 >= param('SP_S4_MIN') - LCW.Tol0_3 && b588 <= param('SP_S4_MAX') + LCW.Tol0_3 && b587,
  };
}

/**
 * Serienummer-ROM:ets 48 bitar (MSB först, byte 5 först) för tvillingen och testerna
 * (F_111_SerialNumberCheck plc:76236-76262): B5 B4 = serienummer, B2 B1 = spindel-id,
 * B3 = version, B0 = B1 ^ B2 ^ B3 ^ B4 ^ B5. B1 måste vara ≠ 0.
 */
export function serienummerBitar(serie: number, spindelId = 0x2775, version = 1): boolean[] {
  const b = [0, spindelId & 0xff, (spindelId >> 8) & 0xff, version & 0xff, serie & 0xff, (serie >> 8) & 0xff];
  b[0] = b[1]! ^ b[2]! ^ b[3]! ^ b[4]! ^ b[5]!;
  const bitar: boolean[] = [];
  for (let byte = 5; byte >= 0; byte--) for (let i = 7; i >= 0; i--) bitar.push(((b[byte]! >> i) & 1) === 1);
  return bitar;
}

// ── Serienummerkontrollen (F_111_SerialNumberCheck plc:76132-76297) ───────────

export class Serienummerkontroll {
  private klocka = false;
  private readonly klockTimer = new TON(100); // LT_ClockToggleInterval 100 ms (02 §5.5)
  private readonly ftKlocka = new F_TRIG();
  private readonly retry = new TON(10_000); // LT_RetryInterval t#10s
  private data = [0, 0, 0, 0, 0, 0];
  private bitraknare = 0;
  private allaData = false;
  private hittad = false;
  private startaLasning = true; // LX_SerialROMStartRead := TRUE
  ok = false; // LX_SerialROMDataOk
  serienummer = 0;
  forsok = 0;

  scan(io: IoImage, nu: number): void {
    const dataIn = io.x(SIG_111.B586);
    if (this.startaLasning) {
      this.data = [0, 0, 0, 0, 0, 0];
      this.bitraknare = 0;
      this.allaData = false;
      this.hittad = false;
      this.startaLasning = false;
    }
    if (!this.allaData) {
      if (this.klockTimer.kor(true, nu)) {
        this.klocka = !this.klocka;
        this.klockTimer.kor(false, nu);
        this.klockTimer.kor(true, nu);
      }
      if (this.ftKlocka.kor(this.klocka)) {
        const byte = 5 - Math.trunc(this.bitraknare / 8);
        this.data[byte] = ((this.data[byte]! << 1) | (dataIn ? 1 : 0)) & 0xff;
        this.bitraknare++;
        if (this.bitraknare >= 48) {
          this.allaData = true;
          let ck = this.data[1]!;
          for (let i = 2; i <= 5; i++) ck ^= this.data[i]!;
          if (ck === this.data[0] && this.data[1] !== 0) {
            this.serienummer = (this.data[5]! << 8) | this.data[4]!;
            this.hittad = true;
          }
        }
      }
    } else if (!this.hittad) {
      if (this.retry.kor(true, nu)) {
        this.startaLasning = true;
        this.forsok++;
        this.retry.kor(false, nu);
      }
    } else {
      this.ok = this.serienummer === (param('SP_SERIENUMMER') & 0xffff);
    }
    io.skriv(SIG_111.B585, this.klocka);
  }
}

export interface S111Status {
  m3: boolean;
  m4: boolean;
  m5: boolean;
  start: boolean;
  spindelFeedhold: boolean;
  drehzahlErreicht: boolean;
  laeuft: boolean;
  laeuftUeberwachung: boolean;
  blockiert: boolean;
  last: number;
  entspannt: boolean;
  gespanntOhne: boolean;
  gespanntMit: boolean;
  loesen: boolean;
  ve49: number;
  serieOk: boolean;
  sollvarv: number;
}

export class S111Spindel implements Styrningsdel {
  readonly namn = '111';

  // F_111_S_Funktionen
  private lxM3 = false;
  private lxM4 = false;
  private lxM5 = true;
  private readonly ftPrg = new F_TRIG();
  private gxM3 = false;
  private gxM4 = false;
  private gxM5 = true;
  private sollvarv = 0; // GD_111_Umdrehungen_min (|NC-börvarv|)
  // F_250_Enable: LA_FeedholdActive för spindeln (plc:86473-86600)
  private laFeedholdActive = true;
  private readonly rtCv = new R_TRIG();
  // F_001_Feedhold: spindelfeedhold (plc:61536-61612)
  private spindelfeedholdSH = false;
  private readonly tonMaxSpindelfeedhold = new TON(500); // LT_max_Zeit_bis_Spindelfeedhold (02 §3.3)
  private x111SpindelStopp = false;
  // F_111_Spindel_12KW
  private mussHochgefahren = false;
  private kannHochgefahren = false;
  private readonly tonLaeuft12kw = new TON(500);
  private readonly tonHochgefahren = new TON(1000);
  private xLaeuft = false; // Typ_R.X_111_IN_Spindel_laeuft
  // F_111_Ueberwachungen
  private sollGespeichert = 0;
  private readonly tonSpindelLaeuft = new TON(500); // TON_Spindel_laeuft t#500ms ("Drehzahl erreicht")
  private lxSpindelLaeuft = false;
  private gxSpindelBlockiert = false;
  private readonly tonUeberlast = new TON(500);
  private readonly tonUeberlastFeedhold = new TON(500);
  private readonly tofVerzoegertEin = new TOF(500);
  private readonly tonReadyForSwitchedOn = new TON(4000);
  private last = 0;
  private readonly override: Overrideovervakning;
  readonly sakerhetsstart: Tillstandsmaskin<Styrkontext>; // LW_Spindel_Starten
  // Werkzeugspannung
  private entspannt = false;
  private gespanntOhne = false;
  private gespanntMit = false;
  private loesen = false;
  private readonly tonTestLoesen = new TON(3000); // T#3S
  private readonly tpImpulsLoesen = new TP(500); // T#500ms
  private ve49 = 99;
  // Startspärrar PIQ_111_5005
  private feedholdKanalSensor = false;
  private readonly tonSensorOk = new TON(1000); // LFB_TON01 T#1s
  private readonly ton104 = new TON(1000); // LFB_TON02 T#1s
  // Fehler
  private readonly tofMeldung3 = new TOF(100); // TOF_Meldung_3 t#100ms
  private readonly meld3 = new Meldung();
  private readonly ton9 = new TON(4000);
  private gx9 = false;
  private readonly ton10a = new TON(20_000); // TON_10 t#20s
  private readonly ton10b = new TON(4000); // TON_Meldung_10 t#4s
  private gx10 = false;
  private readonly ton15 = new TON(3000);
  private gx15 = false;
  private readonly meld16 = new Meldung();
  // C-Achse Pneumatik / M219 / M359 / Vektoraggregat 111
  private readonly tonM359 = new TON(500); // LT_Kanaele_freiblasen T#500ms
  private m219Sh = false;
  private m270 = false;
  private m271 = false;
  private readonly tonM271 = new TON(500);
  private readonly tonBolzen111Aktiv = new TON(3000);
  private stoerungBolzen111 = false;
  // FLEX5
  private asncDown = false;
  private asncUp = false;
  private bolt3On = false;
  private readonly tonM411 = new TON(3000);
  private readonly tonM412 = new TON(3000);
  private readonly tonS562 = new TON(500);
  private readonly tonBremse = new TON(250);
  private readonly serie = new Serienummerkontroll();
  private readonly allesVerz = new AllesVerzoegertAus();
  private qm: Record<number, boolean> = {};
  private start = false;
  private spindelFeedhold = true;

  constructor(m: MBuss) {
    const k = (nr: number) => () => this.qm[nr] === true;
    // S-processen (F_250_Enable plc:86575-86600): M3/M4 kvitteras direkt, M5 när RevReached AND RevZero
    m.registrera(3, { station: '111', text: 'Spindel S3 Rechtslauf (kvitteras direkt; vänta på X_111_Drehzahl_erreicht)', kvittens: () => true });
    m.registrera(4, { station: '111', text: 'Spindel S3 Linkslauf (kvitteras direkt)', kvittens: () => true });
    m.registrera(5, { station: '111', text: 'Spindel S3 Halt (kvitto när spindeln står)', kvittens: k(5) });
    // M16 axel-M på Z[1] kvitteras direkt (F_111_S_Funktionen plc:76100-76104)
    registreraOmFri(m, 16, { station: '111', text: 'Alle Bohrer oben – kvitteras direkt', kvittens: () => true });
    // M417 Spindel verzögert aus (plc:76419-76424)
    m.registrera(417, { station: '111', text: 'Spindel verzögert aus – kvitteras direkt', kvittens: () => true });
    m.registrera(219, { station: '111', text: 'Spindelkonus abblasen (Y591 under lossning)', kvittens: k(219) });
    m.registrera(359, { station: '111', text: 'C-Achse Pneumatik alle Ventile (500 ms)', kvittens: k(359) });
    m.registrera(270, { station: '111', text: 'Spindel-Vektoraggregat Bolzen aktiv / Klemmung lösen', kvittens: k(270) });
    m.registrera(271, { station: '111', text: 'Spindel-Vektoraggregat Bolzen Grundstellung (500 ms)', kvittens: k(271) });
    m.registrera(411, { station: '111', text: 'FLEX5 Andockvorrichtung ab (S562)', kvittens: k(411) });
    m.registrera(412, { station: '111', text: 'FLEX5 Andockvorrichtung auf (S561)', kvittens: k(412) });
    m.registrera(382, { station: '111', text: 'FLEX5 Bolzen 3 ein', kvittens: k(382) });
    m.registrera(383, { station: '111', text: 'FLEX5 Bolzen 3 aus', kvittens: k(383) });
    this.override = new Overrideovervakning('111', {
      laeuft: () => this.lxSpindelLaeuft,
      gransProcent: () => param('SP_OVERRIDE_GRANS'),
      t1: () => param('SP_OVERRIDE_ZEIT_1'),
      t2: () => param('SP_OVERRIDE_ZEIT_2'),
      tZyklus: () => param('SP_ZYKLUS_ANGEHALTEN'),
    });
    // "Ablauf bei Sicherheit" LW_Spindel_Starten (F_111_Ueberwachungen plc:77102-77144)
    this.sakerhetsstart = new Tillstandsmaskin<Styrkontext>({
      namn: '111 Spindel Wiederanlauf (Sicherheit)',
      start: 'S0',
      tillstand: [
        {
          id: 'S0',
          steg: '0',
          text: 'Spindel ist aus',
          overgangar: [
            // Andra IF:en vinner om båda gäller (plc:77112-77118)
            { till: 'S20', text: 'M3/M4 med börvarv och drivning av', nar: () => (this.gxM3 || this.gxM4) && this.sollGespeichert !== 0 && !this.allesVerz.q },
            { till: 'S1', text: 'spindeln går', nar: () => this.lxSpindelLaeuft },
          ],
        },
        { id: 'S1', steg: '1', text: 'Spindel läuft', overgangar: [{ till: 'S2', text: 'drivningen föll (NOT Alles_verzoegert_aus)', nar: () => !this.allesVerz.q }] },
        { id: 'S2', steg: '2', text: 'Spindel wurde angehalten (Spindelfeedhold)', overgangar: [{ till: 'S3', text: 'Zyklus Start', nar: (c) => tasteZyklusStart(c) }] },
        {
          id: 'S3',
          steg: '3',
          text: 'Spindel wieder einschalten (Spindelfeedhold)',
          overgangar: [{ till: 'S4', text: 'Antrieb ein verz. och ready 4 s (SetEnableSpindle)', nar: (c) => c.lage.drivTill && this.tonReadyForSwitchedOn.q }],
        },
        { id: 'S4', steg: '4', text: 'Spindelfeedhold wegnehmen', overgangar: [{ till: 'S5', text: 'direkt', nar: () => true }] },
        { id: 'S5', steg: '5', text: 'Spindel läuft wieder', overgangar: [{ till: 'S1', text: 'varvtal nått eller drivning av', nar: (c) => this.tonSpindelLaeuft.q || !c.lage.drivTill }] },
        { id: 'S20', steg: '20', text: 'Spindel wurde beim Hochlauf angehalten', overgangar: [{ till: 'S2', text: 'Zyklus Start', nar: (c) => tasteZyklusStart(c) }] },
      ],
    });
  }

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.sakerhetsstart, this.override.o, this.override.z];
  }

  get tillstand(): S111Status {
    return {
      m3: this.gxM3,
      m4: this.gxM4,
      m5: this.gxM5,
      start: this.start,
      spindelFeedhold: this.spindelFeedhold,
      drehzahlErreicht: this.tonSpindelLaeuft.q,
      laeuft: this.xLaeuft,
      laeuftUeberwachung: this.lxSpindelLaeuft,
      blockiert: this.gxSpindelBlockiert,
      last: this.last,
      entspannt: this.entspannt,
      gespanntOhne: this.gespanntOhne,
      gespanntMit: this.gespanntMit,
      loesen: this.loesen,
      ve49: this.ve49,
      serieOk: this.serie.ok,
      sollvarv: this.sollvarv,
    };
  }

  /** Serienummerkontrollen (för test och gränssnitt). */
  get serienummer(): Serienummerkontroll {
    return this.serie;
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const g = l001(c);
    const kvitt = quittieren(c);
    const M = (n: number): boolean => c.m.aktiv(n);
    const allesVerz = this.allesVerz.kor(c);
    const steuerungEin = c.lage.styrspanning;
    const abort = prgAbort(c); // GX_250_ProgramAbortActiv
    const steht = io.x(SIG_111.A595); // GX_111_IN_Spindel_steht (plc:107099-107110)

    // ── F_111_S_Funktionen (plc:76020-76111)
    const delatSoll = c.delat.get('S3.Sollvarv');
    const sollRaw = typeof delatSoll === 'number' ? delatSoll : io.n(sp('S3', 'BORVARV'));
    this.sollvarv = Math.abs(sollRaw); // GD_111_Umdrehungen_min = |börvarv| (plc:74883)
    if (this.ftPrg.kor(cncPrgLaeuft(c))) {
      this.lxM3 = false;
      this.lxM4 = false;
      this.lxM5 = true;
    }
    if (M(3) || this.lxM3) [this.lxM3, this.lxM4, this.lxM5] = [true, false, false];
    if (M(4) || this.lxM4) [this.lxM3, this.lxM4, this.lxM5] = [false, true, false];
    if (M(5) || this.lxM5) [this.lxM3, this.lxM4, this.lxM5] = [false, false, true];
    this.gxM3 = this.lxM3 && this.sollvarv > 100;
    this.gxM4 = this.lxM4 && this.sollvarv > 100;
    this.gxM5 = this.lxM5;
    c.delat.set('X_111_Spindel_M3', this.lxM3);
    c.delat.set('X_111_Spindel_M4', this.lxM4);
    c.delat.set('X_111_Spindel_M5', this.lxM5);

    // ── Ärvarv med tecken (NC räknar med tecken, M4 negativt)
    const istAbs = Math.abs(io.n(sp('S3', 'IST')));
    const istSigned = this.lxM4 ? -istAbs : istAbs;
    const sollSigned = this.lxM4 ? -this.sollvarv : this.sollvarv;

    // ── PIQ_111_5005: spänngivaren och startspärrarna (plc:106966-107049)
    const b587 = io.x(SIG_111.B587);
    const z = spannzustand(io.n(SIG_111.B588), b587);
    const errValueCheck = !(
      param('SP_S3_MAX') + LCW.Tol0_5 < param('SP_S4_MIN') - LCW.Tol0_3 &&
      param('SP_S4_MIN') < param('SP_S4_MAX') &&
      param('SP_S4_MAX') + LCW.Tol0_3 < param('SP_S2_MIN') - LCW.Tol0_3
    );
    this.serie.scan(io, c.nu);
    const serieOk = this.serie.ok || param('SP_SERIENUMMER_KONTROLL') === 0;
    const revReached = this.tonSpindelLaeuft.q || io.x(sp('S3', 'UPPNATT'));
    if (errValueCheck || !serieOk) this.feedholdKanalSensor = true;
    if (this.tonSensorOk.kor(revReached && !errValueCheck && b587 && serieOk, c.nu)) this.feedholdKanalSensor = false;
    const sparrSpindel = errValueCheck || !b587 || !serieOk;
    if ((this.feedholdKanalSensor && !g.GX_001_Simulation) || errValueCheck) kanalFeedhold(c, 3, '111: Spindelsensorik/Seriennummer (PIQ_111_5005)');

    // ── F_111_Werkzeugspannung (plc:77482-77637)
    const wzncakt = delatN(c, 'VE.K3.WZNCAKT', M(35) || M(36) ? 1 : 0);
    const stepw = delatN(c, 'VE.K3.WZSTEPW', M(35) || M(36) ? 1 : 0);
    const freigabeLoesen = wzncakt > 0 && stepw > 0;
    const yChange = Math.trunc(Math.round(ES7.Y_ChangePos * 10000) / 1000);
    const y1 = ist01(io, 'Y1');
    const yInWechselpos = y1 - 50 < yChange && y1 + 50 > yChange;
    const manuellLoesen = !g.GX_001_Wahlschalter_Hand_Automatik && !prgGlobalRunning(c) && io.x(SIG_111.S598) && !io.x(SIG_A341_SCHUTZTUER_GESCHLOSSEN) && steht;
    c.delat.set('GX_051_Werkzeug_manuell_loesen', manuellLoesen);
    const clampRelease = delatX(c, 'GBAX_001_ClampRelease', false);
    const m36 = M(36); // GX_051_M36
    const loesen1 = clampRelease && freigabeLoesen && (prgGlobalRunning(c) || cncPrgLaeuft(c));
    const loesen3 = this.tpImpulsLoesen.q && m36;
    this.loesen = ((loesen1 && yInWechselpos) || manuellLoesen || (loesen3 && yInWechselpos)) && steht;
    const testIn = ((!this.loesen && !this.gespanntOhne && !this.gespanntMit) || this.tonTestLoesen.q) && steht && !this.gespanntMit && !this.gespanntOhne && m36;
    this.tonTestLoesen.kor(testIn, c.nu);
    this.tpImpulsLoesen.kor(this.tonTestLoesen.q && m36, c.nu);
    // Avkodning (W_IdentificationSpindle = 50, plc:77568-77606)
    this.entspannt = z.entspannt && !z.mitWz && !z.ohneWz;
    this.gespanntOhne = !z.mitWz && z.ohneWz && !z.entspannt;
    this.gespanntMit = z.mitWz && !z.ohneWz && !z.entspannt;
    c.delat.set('GBAX_001_ClampOpen', this.entspannt);
    c.delat.set('GBAX_001_ClampCloseTool', this.gespanntMit);
    c.delat.set('GBAX_001_ClampClose', this.gespanntOhne);
    c.delat.set('X_111_IN_Werkzeug_entspannt', this.entspannt);
    c.delat.set('X_111_IN_Gespannt_ohne_Werkzeug', this.gespanntOhne);
    c.delat.set('X_111_IN_Gespannt_mit_Werkzeug', this.gespanntMit);
    // V.E 49 SPINDE_MODE (plc:77617-77637)
    this.ve49 = this.gespanntMit ? 2 : this.gespanntOhne ? 1 : this.entspannt ? 0 : 99;
    c.delat.set('VE.49', this.ve49);

    // ── F_111_Ueberwachungen: varvtal, överlast, säkerhetsåterstart (plc:76704-77155)
    if (this.gxM3 || this.gxM4) this.sollGespeichert = sollSigned; // LX_Umspeichern
    if (this.gxM5 || abort) {
      this.sollGespeichert = 0;
      this.sakerhetsstart.aterstall(c.nu, 'M5/Programmabbruch');
    }
    const fenster = 20; // LW_Drehzahlfenster
    const minvarv = 80; // LW_MinimaleDrehzahl
    const m3Erreicht = this.gxM3 && istSigned > this.sollGespeichert - fenster && istSigned > minvarv;
    const m4Erreicht = this.gxM4 && istSigned < this.sollGespeichert + fenster && istSigned < -minvarv;
    this.tonSpindelLaeuft.kor(((this.gxM3 && m3Erreicht) || (this.gxM4 && m4Erreicht)) && Math.abs(istSigned) > minvarv, c.nu);
    this.lxSpindelLaeuft =
      (this.tonSpindelLaeuft.q || this.lxSpindelLaeuft) &&
      !this.gxM5 &&
      !abort &&
      sollSigned !== 0 &&
      !this.override.spindelFeedholdOverride &&
      !this.override.spindelFeedholdZyklus;
    c.delat.set('X_111_Drehzahl_erreicht', this.tonSpindelLaeuft.q);

    // Överlast (plc:76724-76756). Avvikelse 111_LAST: Weinmann läser GBAW_001_SpindleLoadPercent[3],
    // som aldrig skrivs (bara [2] från N127 AIST_GLATT, plc:109275) → lasten är alltid 0.
    this.last = rattad('111_LAST') ? Math.max(0, Math.min(200, io.n(sp('S3', 'LAST')))) : 0;
    const steg1 = this.sakerhetsstart.ar('S1');
    this.gxSpindelBlockiert =
      (this.tonUeberlast.kor(this.lxSpindelLaeuft && steg1 && this.last >= param('SP_MAX_BELASTUNG_BLOCKIERT'), c.nu, param('SP_VERZ_BLOCKIERT')) || this.gxSpindelBlockiert) && !kvitt;
    const fhLast = this.tonUeberlastFeedhold.kor(this.last >= param('SP_MAX_BELASTUNG_FEEDHOLD'), c.nu, param('SP_VERZ_FEEDHOLD'));
    const tofEin = this.tofVerzoegertEin.kor(this.lxSpindelLaeuft && steg1 && (this.gxSpindelBlockiert || fhLast), c.nu);

    // Override-/Zyklusstopp (plc:76815-76998)
    this.override.scan(c, param('SP_OVERRIDE_EIN') === 1, this.lxM5, this.lxM5);
    if (this.override.axelFeedholdOverride) kanalFeedhold(c, 3, '111: Feedhold wg. Override < Untergrenze');
    if (this.override.axelFeedholdZyklus) kanalFeedhold(c, 3, '111: Feedhold wg. Zyklus angehalten');
    meddelande(c, '111/551', this.override.axelFeedholdOverride);
    meddelande(c, '111/552', this.override.spindelFeedholdZyklus);
    meddelande(c, '111/553', param('SP_OVERRIDE_EIN') !== 1 && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN));

    // Drivberedskap (plc:77065-77080): ZSW1 AND 7 = ReadyForSwitchOn (1) / SwitchedOn (7)
    const tillstand = io.n(SIG_111.ZSW1_S3) & 7;
    const ready = param('AX_FRIGIV_KRAVER_ZSW1') === 1 ? tillstand === 1 || tillstand === 7 : io.x(sp('S3', 'REDO'));
    this.tonReadyForSwitchedOn.kor(ready && c.lage.drivTill, c.nu);
    this.sakerhetsstart.scan(c, c.nu);
    const sakerhetSteg23 = this.sakerhetsstart.ar('S2', 'S3');

    // Kanal-3-feedhold (plc:77040-77061): spindeln accelererar efter säkerhetsstopp, eller lastfeedhold
    const stegNr = Number(this.sakerhetsstart.tillstand.steg ?? 0);
    const feedholdAktivieren = this.lxSpindelLaeuft && ((!this.tonSpindelLaeuft.q && stegNr >= 2) || tofEin);
    if (feedholdAktivieren || (this.spindelFeedhold && this.lxSpindelLaeuft)) kanalFeedhold(c, 3, '111: Spindel (Last/Wiederanlauf)');

    // ── X_111_Spindel_Stopp (F_111_allgemein_Spindel plc:74917-74927) och spindelfeedholden i
    //    F_001_Feedhold (plc:61536-61612): när X/Y/Z står eller efter 500 ms, självhållande till Zyklus Start
    this.x111SpindelStopp =
      ((programabbruch1(c) && !zyklusStopOk(c)) || ((this.x111SpindelStopp || !allesVerz) && !zyklusStart(c))) && !this.gxM5;
    const sicherheitFehlt = !g.GX_001_Alles_OK || !steuerungEin || !io.x(SIG_A341_SCHUTZTUER_GESCHLOSSEN);
    const begar = sicherheitFehlt || this.x111SpindelStopp;
    const xyzStehen = ['X1', 'X2', 'Y1', 'Z1', 'Z2', 'Y3', 'Z3'].every((a) => iPosition(io, a));
    const maxTid = this.tonMaxSpindelfeedhold.kor(begar, c.nu);
    this.spindelfeedholdSH = (begar && (xyzStehen || maxTid)) || (this.spindelfeedholdSH && !zyklusStart(c));
    c.delat.set('GX_001_Spindelfeedhold_ein_Selbsthaltung', this.spindelfeedholdSH);
    c.delat.set('X_111_Spindel_Stopp', this.x111SpindelStopp);

    // ── F_250_Enable: spindelns regelfrigivning/feedhold via S-processen (plc:86473-86600)
    if (this.rtCv.kor(io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN))) this.laFeedholdActive = true; // ControlVoltageOnImp
    this.qm[5] = false;
    if (this.lxM5) {
      const revZero = io.x(sp('S3', 'STILLA')) || istAbs < 5; // RevReached AND RevZero (r2199.0 |n| < 5 1/min)
      if (revZero) {
        this.laFeedholdActive = true;
        this.qm[5] = M(5);
      }
    }
    if (this.lxM3 || this.lxM4) this.laFeedholdActive = false;

    // ── F_111_Spindel_12KW: "Spindel läuft" och återstart efter spindelfeedhold (plc:76430-76506)
    const sollDrehen = this.lxM3 || this.lxM4;
    if (this.spindelfeedholdSH) this.mussHochgefahren = true;
    if (this.mussHochgefahren && !this.spindelfeedholdSH) this.kannHochgefahren = true;
    // Avvikelse 111_M4_LAEUFT: GD_111_Istdrehzahl ur DWORD gör negativt varv (M4) stort positivt [T, anteckningar_B §2]
    const drehzahlIstErreicht = this.lxM4 && !rattad('111_M4_LAEUFT') ? true : istAbs + 100 > this.sollvarv;
    this.xLaeuft = this.tonLaeuft12kw.kor(sollDrehen && drehzahlIstErreicht, c.nu) && !this.lxM5 && !abort && !this.mussHochgefahren;
    if (this.tonHochgefahren.kor(this.kannHochgefahren && drehzahlIstErreicht, c.nu) || !sollDrehen) {
      this.mussHochgefahren = false;
      this.kannHochgefahren = false;
    }
    if (this.mussHochgefahren) kanalFeedhold(c, 3, '111: X_111_Spindel_12kW_Achsenfeedhold (Spindel muss hochgefahren werden)');
    c.delat.set('X_111_IN_Spindel_laeuft', this.xLaeuft);
    c.delat.set('X_111_Spindel_steht', steht);

    // ── Spindelns drivkommando (ersätter NC:ns S-process)
    this.spindelFeedhold =
      this.laFeedholdActive ||
      sparrSpindel ||
      sakerhetSteg23 ||
      this.override.spindelFeedholdOverride ||
      this.override.spindelFeedholdZyklus ||
      this.spindelfeedholdSH;
    this.start = (this.gxM3 || this.gxM4) && !this.spindelFeedhold && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN) && allesVerz;
    io.skriv(sp('S3', 'START'), this.start);
    io.skriv(sp('S3', 'RIKTNING_VANSTER'), this.lxM4);
    if (typeof delatSoll === 'number') io.skriv(sp('S3', 'BORVARV'), this.sollvarv);

    // ── F_111_allgemein_Spindel: M219 Konus abblasen (plc:74838-74861)
    const z2Raw = Math.round(io.n('AX.Z2.IST') * 10000); // rå NC-enhet 0,1 µm
    const endBlow = z2Raw < Math.round(ES7.Z_ChangePos * 10000) + 80000; // LCD_BlowClampPos 80000 = 8 mm
    this.m219Sh = (M(219) || this.m219Sh) && this.loesen && !endBlow;
    this.qm[219] = this.m219Sh;
    const y591 = this.m219Sh;

    // ── F_111_C_Achse_Pneumatik (plc:74990-75031)
    const verktyg = delatN(c, 'X_111_Werkzeugkennung', 0);
    const y514 = (verktyg === 43 && (this.gxM3 || this.gxM4) && !steht) || M(359);
    const y515 = this.m270 || M(359);
    const y516 = this.m270 || this.bolt3On || io.x(SIG_111.Y562) || M(359);
    this.qm[359] = this.tonM359.kor(M(359), c.nu);
    const y517 = !iPosition(io, 'Z2') && ist01(io, 'Z2') > 6000 && overridePoti(c) > 500 && c.lage.drivTill;

    // ── F_111_Vektoraggregat (plc:77340-77395)
    const bolzenAktiv131 = delatX(c, 'GX_131_IN_Verriegelungsbolzen_Aktiv', false);
    this.m270 = (M(270) || this.m270) && !M(271) && (prgGlobalRunning(c) || (!g.GX_001_Wahlschalter_Hand_Automatik && !g.GX_001_Taste_Grundstellung_anfahren));
    this.qm[270] = M(270) && this.m270 && y515 && y516 && (bolzenAktiv131 || g.GX_001_Taste_Steuerung_ein);
    this.m271 = (M(271) || this.m271) && !M(270);
    this.qm[271] = this.tonM271.kor(M(271) && this.m271 && !y515 && !y516 && !bolzenAktiv131, c.nu);
    this.stoerungBolzen111 = this.tonBolzen111Aktiv.kor(((this.m270 && !bolzenAktiv131) || this.stoerungBolzen111) && !kvitt, c.nu);

    // ── F_111_FLEX5_Unit (plc:75705-75878): M411/M412 axel-M på Z2, M382/M383
    const s561 = io.x(SIG_111.S561); // X_ASNCBasicPosition (PIQ_111_5003 plc:106771)
    const s562 = this.tonS562.kor(io.x(SIG_111.S562), c.nu); // X_ASNCInReadinessPosition: S562 AND TON 500 ms
    const asncAktiv = [138, 139, 146, 175].includes(verktyg); // LX_ASNC_Activ (plc:75696-75702)
    const controlVoltageOn = io.x('QX_24V_A4_012_K358') && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN);
    this.asncDown = M(411) && controlVoltageOn && asncAktiv; // plc:75711-75716
    this.asncUp = M(412);
    this.qm[411] = M(411) && s562 && !s561; // plc:75717-75720
    this.qm[412] = M(412) && s561 && !io.x(SIG_111.S562); // plc:75727-75730
    if (M(382)) this.bolt3On = true;
    if (M(383) || abort || !steuerungEin) this.bolt3On = false;
    this.qm[382] = M(382) && this.bolt3On && y516;
    this.qm[383] = M(383) && !this.bolt3On;
    const m411Fel = this.tonM411.kor(M(411) && !io.x(SIG_111.S562), c.nu); // LCT_M411Time 3 s
    const m412Fel = this.tonM412.kor(M(412) && !s561, c.nu);
    // C2-feedhold när kopplingen inte är uppe och FLEX5-bromsen inte lossad (plc:75843-75857)
    const clampReleaseAsnc = asncAktiv && y516;
    const feedholdC = !s561 && !clampReleaseAsnc && c.lage.drivTill;
    if (feedholdC) axelFeedhold(c, 'C2', '111: FLEX5 Andockvorrichtung nicht oben, Bremse nicht gelöst');
    const bremsFel = this.tonBremse.kor(asncAktiv && !y516 && !M(411) && !M(412) && !s561 && io.x('AX.C2.RORELSE'), c.nu); // LFB_TON03 t#250ms
    const nichtGrund = feedholdC && !M(411) && !M(412); // GCW_111_ErrASNCNotBasicPos = 6

    // ── F_111_Fehler_Meldungen (plc:75150-75290)
    const mit = this.tofMeldung3.kor(this.gespanntMit, c.nu);
    const m3 = this.meld3.kor((this.gxM3 || this.gxM4) && !mit && steuerungEin, kvitt);
    if (m3) begarProgramavbrott(c, '111/3 nicht gespannt mit Werkzeug bei drehender Spindel'); // plc:75439
    this.gx9 = this.ton9.kor(((this.loesen && !this.entspannt) || this.gx9) && !kvitt, c.nu);
    const t10a = this.ton10a.kor(
      ((!this.loesen && this.gespanntOhne && !this.gespanntMit && m36 && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN) && overridePoti(c) > 10) || this.gx10) && !kvitt,
      c.nu,
    );
    const t10b = this.ton10b.kor(((!this.loesen && !this.gespanntOhne && !this.gespanntMit) || this.gx10) && !kvitt, c.nu);
    this.gx10 = t10a || t10b;
    this.gx15 = (this.ton15.kor(!io.x(SIG_111.KL101_0) && g.GX_001_Antrieb_einschalten_verzoegert, c.nu) || this.gx15) && !kvitt; // plc:75274-75280
    const m16 = this.meld16.kor(io.x(SIG_111.B551) || io.x(SIG_111.B552), kvitt);
    meddelande(c, '111/3', m3);
    meddelande(c, '111/5', (this.stoerungBolzen111 && steuerungEin) || m411Fel);
    meddelande(c, '111/6', m412Fel || nichtGrund);
    meddelande(c, '111/9', this.gx9);
    meddelande(c, '111/10', this.gx10);
    meddelande(c, '111/15', this.gx15);
    meddelande(c, '111/16', m16);
    meddelande(c, '111/21', bremsFel);
    meddelande(c, '111/96', !serieOk && io.x('QX_24V_A4_012_K358') && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN));
    meddelande(c, '111/103', errValueCheck);
    meddelande(c, '111/104', this.ton104.kor(!b587 && !this.loesen && steuerungEin && !g.GX_001_Simulation, c.nu));
    meddelande(c, '111/128', this.loesen && b587 && z.entspannt);

    // ── Utgångar (PIQ_111_5005)
    io.skriv(SIG_111.Y598, this.loesen);
    io.skriv(SIG_111.Y591, y591);
    io.skriv(SIG_111.Y514, y514);
    io.skriv(SIG_111.Y515, y515);
    io.skriv(SIG_111.Y516, y516);
    io.skriv(SIG_111.Y517, y517);
    io.skriv(SIG_111.Y562, this.asncDown); // PIQ_111_5003 plc:106758 (Visu-knappen ej modellerad)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Modul 101 Spindelkühlung (F_101_Spindelkuehlung_Wasserbehaelter plc:74205-74303)
// ═══════════════════════════════════════════════════════════════════════════

export class S101Spindelkuehlung implements Styrningsdel {
  readonly namn = '101';
  private m422 = false;
  private nachlauf = false;
  private readonly tonNachlauf = new TON(20 * 60_000); // TON_Spindelkuehlung_verz_aus T#20m
  private out = false;
  private stoerung = false;
  private readonly tonStoerung = new TON(5000); // T#5s
  private readonly meld4 = new Meldung();

  constructor(m: MBuss) {
    m.registrera(422, { station: '101', text: 'Spindelkühlung ein (pump K63)', kvittens: () => this.out });
    m.registrera(423, { station: '101', text: 'Spindelkühlung aus', kvittens: () => !this.out });
  }

  get pumpPa(): boolean {
    return this.out;
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const kvitt = quittieren(c);
    const visuEin = delatX(c, 'GVX_101_Spindelkuehlung_ein', false);
    const visuAus = delatX(c, 'GVX_101_Spindelkuehlung_aus', false);
    this.m422 = (c.m.aktiv(422) || visuEin || this.m422) && !c.m.aktiv(423) && !visuAus && io.x(SIG_A315_STEUERUNG_IST_EIN);
    const steht = io.x(SIG_111.A595);
    const m3 = delatX(c, 'X_111_Spindel_M3', false);
    const m4 = delatX(c, 'X_111_Spindel_M4', false);
    const ein = (m3 && !steht) || (m4 && !steht);
    // Eftergången räknas från spindelstart, inte från stopp (02 §11) – som i PLC:n
    this.nachlauf = ein || (this.nachlauf && !this.tonNachlauf.q);
    this.tonNachlauf.kor(this.nachlauf, c.nu);
    this.out = (this.m422 || this.nachlauf) && (!kvitt || !this.stoerung);
    this.stoerung = this.tonStoerung.kor(((this.out && !io.x(SIG_111.B65)) || this.stoerung) && !kvitt && c.lage.drivTill, c.nu);
    io.skriv(SIG_111.K63, this.out);
    meddelande(c, '101/2', this.stoerung && c.lage.drivTill); // plc:74129-74140
    meddelande(c, '101/4', this.meld4.kor(!io.x(SIG_111.Q61_101) && c.lage.drivTill, kvitt) && c.lage.drivTill); // plc:74160-74173
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Modul 105 Zentralschmierung (F_105_Schmierung_5000_00 plc:74442-74649, 02 §11)
// ═══════════════════════════════════════════════════════════════════════════

export class S105Schmierung implements Styrningsdel {
  readonly namn = '105';
  readonly kedja: Tillstandsmaskin<Styrkontext>;
  private pausMs = 0;
  private forraNu = 0;
  private readonly tonNiva = new TON(10_000); // TON_FuellstandZeit 10 s
  private dauerlauf = false;
  private readonly rtDauer = new R_TRIG();

  constructor() {
    const niva = (): boolean => this.tonNiva.q;
    const pausVillkor = (c: Styrkontext): boolean =>
      (c.lage.styrspanning && c.lage.automatik && c.lage.drivTill && cncPrgLaeuft(c)) || this.dauerlauf; // plc:74569-74574
    const pausPv = (): number => (this.dauerlauf ? 60_000 : param('SMOR_PAUS') * 60_000);
    this.kedja = new Tillstandsmaskin<Styrkontext>({
      namn: '105 Zentralschmierung',
      start: 'S00',
      tillstand: [
        { id: 'S00', steg: 'S00', text: 'Grundstellung', vidIntrade: () => (this.pausMs = 0), overgangar: [{ till: 'S10', text: 'kvitteringsknapp inte tryckt', nar: (c) => !quittieren(c) }] },
        {
          id: 'S10',
          steg: 'S10',
          text: 'Warten',
          overgangar: [
            { till: 'S110', text: 'nivåfel 10 s', nar: niva },
            { till: 'S11', text: 'Schmierpause aktivieren', nar: pausVillkor },
          ],
        },
        {
          id: 'S11',
          steg: 'S11',
          text: 'Schmierpause (räknare fryses när villkoret faller)',
          overgangar: [
            { till: 'S20', text: 'paustid nådd', nar: () => this.pausMs >= pausPv() },
            { till: 'S10', text: 'villkoret föll', nar: (c) => !pausVillkor(c) },
          ],
        },
        {
          id: 'S20',
          steg: 'S20',
          text: 'Pumpe ein',
          overgangar: [
            { till: 'S30', text: 'A75DR Druck erreicht', nar: (c) => c.io.x(SIG_111.A75DR) },
            { till: 'S100', text: 'pumptid ≥ max', nar: (c) => this.kedja.tidI(c.nu) >= param('SMOR_MAX_PUMPTID') },
            { till: 'S110', text: 'nivåfel', nar: niva },
          ],
        },
        { id: 'S30', steg: 'S30', text: 'Pumpennachlaufzeit 15 s', overgangar: [{ till: 'S00', text: '15 s', nar: (c) => this.kedja.tidI(c.nu) >= 15_000 }] },
        { id: 'S100', steg: 'S100', text: 'Fehler Schmierzeit (105/2)', overgangar: [{ till: 'S00', text: 'kvittering', nar: (c) => quittieren(c) }] },
        { id: 'S110', steg: 'S110', text: 'Fehler Füllstand (105/1)', overgangar: [{ till: 'S00', text: 'kvittering', nar: (c) => quittieren(c) && !niva() }] },
      ],
    });
  }

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.kedja];
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    if (this.rtDauer.kor(delatX(c, 'GVX_105_Taste_Zentralschmierung_ein', false))) this.dauerlauf = !this.dauerlauf; // plc:74515-74531
    this.tonNiva.kor(!io.x(SIG_111.A74FS), c.nu);
    const dt = this.forraNu ? c.nu - this.forraNu : 0;
    this.forraNu = c.nu;
    if (this.kedja.ar('S11')) this.pausMs += dt;
    this.kedja.scan(c, c.nu);
    io.skriv(SIG_111.K78, this.kedja.ar('S20', 'S30') && io.x(SIG_111.A74FS)); // plc:74643-74649
    // Meddelandena visas bara när inget CNC-program kör (plc:74382-74415)
    const visa = !cncPrgLaeuft(c);
    meddelande(c, '105/1', this.kedja.ar('S110') && visa);
    meddelande(c, '105/2', this.kedja.ar('S100') && visa);
  }
}

/** fix() re-exporterad för testerna (spindelns "oben"-gräns). */
export const SPINDEL_OBEN_MM = (): number => fix('GED_111_Spindel_oben');
