/**
 * Driftlägena – Weinmanns modul 001 (Grundmaschine) och panelen 017 i den egna styrningen.
 *
 * `skapaLagen()` körs FÖRST i varje scan. Den läser panelens knappar (IO-Link-panelen
 * 017-A3, samma ingångar som i maskinen), säkerhetskretsens återkopplingar A315/A341/A351
 * (bara läsning – styrningen kan aldrig sätta dem) och räknar fram `c.lage` och de
 * 001-signaler som stationerna behöver (`Lage001`, i `c.delat` under nyckeln '001').
 *
 * Körordning i en scan (motsvarar PLC_T01, 03 §1.3):
 *   1. lagen (CMU_001: Alles_OK, Betriebsarten, Feedhold, M_Funktionen, Meldeleuchten)
 *   2. s012_tillslag (CMU_012: begäran K318/K348/K358, larm 012)
 *   3. materialflödet (skapaMaterialflode: 001-ersättningar, 210, 261, 331, 332, 610, 618, 710)
 *   4. sekvensen (ersätter NC-makrona)
 *   5. MBuss.scan() (kvittenser)
 *
 * FEEDHOLD – exakt semantik (01 §14.1, 03 §5.3):
 *   - Under scan N lägger stationerna orsaker i `c.lage.feedhold.orsak` (se laggFeedhold).
 *   - I början av scan N+1 läser lagen listan (stationernas orsaker från scan N), tömmer den
 *     och lägger in sina egna orsaker (Zyklus Stopp, NOT Alles_OK … med och utan
 *     självhållning) för scan N+1.
 *   - `c.lage.feedhold.aktiv` (scan N+1) = egen feedhold (scan N+1) ELLER minst en
 *     stationsorsak i scan N. En stationsorsak verkar alltså en scan senare, som
 *     FB_10_SetFeedholdChannel i Weinmanns PLC (kvittenser och feedhold når NC en cykel sent).
 *   - Orsakssträngar har formen "<mål>: <text>", där mål är 'ALLA', en NC-kanal ('BE2',
 *     'BE2+BE3') eller en axel ('X2'). `aktiv` blir sann för alla orsaker (försiktigt: sekvensen
 *     håller allt). `feedholdFor(c, mal)` ger finare upplösning per kanal/axel.
 *
 * Källor: 03 §2.1, §2.3, §2.4, §5.1–5.4; PLC F_001_Betriebsarten (60701–61164),
 * F_001_Feedhold (61210–61635), F_001_M_Funktionen (65075–65185), F_001_Meldeleuchten
 * (65186–65555), F_001_Allgemein (60218–60409), PIQ_017_2289_00 (105982–106120),
 * PIQ_017_5008_00 (106121–106345), F_012_Einschaltung_* (67621–68163).
 */

import type { Styrkontext, Styrningsdel } from '../core/delar.ts';
import { TON, TOF, TP, R_TRIG, F_TRIG } from '../core/iec.ts';
import { fixdata } from '../model/maskin.ts';
import { definieraParameter, param } from '../model/parametrar.ts';

// ── Signalnamn (03-io-lista.csv) ────────────────────────────────────────────

/** IO-Link-panelen =001+E01-A3 (PIQ_017_2289_00, 106065–106076). */
export const PANEL = {
  /** bit 0 "Maschine Aus / Steuerspannung aus". */
  MASCHINE_AUS: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.0',
  /** bit 1 "Steuerspannung Ein". */
  STEUERSPANNUNG_EIN: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.1',
  /** bit 2 ECO-knapp. */
  ECO: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.2',
  /** bit 3 Reset = Störung quittieren. */
  RESET: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.3',
  /** bit 4 "Vorschub Aus (Zyklus Stop)": TRUE = intryckt. PLC: GX_017_Taster_Zyklus_Stop := NOT bit4 (106071). */
  ZYKLUS_STOP: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.4',
  /** bit 5 "Vorschub Ein" = Zyklus Start. */
  ZYKLUS_START: 'LFB_IOLinkMultiController.OUTB_ButtonsPressed.5',
  /** Nyckelbrytaren: positiv flank växlar Hand/Automatik (PIQ_017_5008_00). */
  NYCKEL: 'LFB_IOLinkMultiController.OUTX_KeySwitch',
  /** Nödstopp intryckt – bara status (MU017 event 4); själva kretsen är hårdkopplad. */
  NODSTOPP_STATUS: 'LFB_IOLinkMultiController.OUTX_EmergencyStop',
  /** Override-ratt 0..100 %. */
  POTI: 'LFB_IOLinkMultiController.OUTD_ActualPoti',
} as const;

/** Panelens lampor INB_ButtonBackLight.0–7 (PIQ_017_2289_00, 106079–106090). */
export const LAMPA = {
  DISPLAY: 'LFB_IOLinkMultiController.INB_ButtonBackLight.0',
  VORSCHUB_LAEUFT: 'LFB_IOLinkMultiController.INB_ButtonBackLight.2',
  ABLAUF_STOPP: 'LFB_IOLinkMultiController.INB_ButtonBackLight.3',
  CNC_FEHLER: 'LFB_IOLinkMultiController.INB_ButtonBackLight.4',
  ECO: 'LFB_IOLinkMultiController.INB_ButtonBackLight.5',
  STEUERSPANNUNG: 'LFB_IOLinkMultiController.INB_ButtonBackLight.6',
  MASCHINE_AUS: 'LFB_IOLinkMultiController.INB_ButtonBackLight.7',
} as const;

/**
 * Säkerhetskretsens tre par begäran/återkoppling (03 §4, ARKITEKTUR grundregel 1).
 * Återkopplingarna är ingångar som bara LÄSES. Begäran skrivs bara av s012_tillslag.
 */
export const SAKERHET = {
  A315_STEUERUNG_IST_EIN: 'IX_24V_A4_012_A315',
  A341_SCHUTZTUER_GESCHLOSSEN: 'IX_24V_A4_012_A341',
  A351_RUECKMELDUNG_ANTRIEB_EIN: 'IX_24V_A4_012_A351',
  K318_STEUERUNG_EIN: 'QX_24V_A4_012_K318',
  K348_SCHUTZTUER_EIN: 'QX_24V_A4_012_K348',
  K358_ANTRIEB_EIN: 'QX_24V_A4_012_K358',
} as const;

/**
 * Nycklar i `c.delat` som andra delar skriver (Weinmanns namn i GTYP_001_A.Typ_R / GVX_).
 * Sekvensen sätter programläget, gränssnittet sätter visu-knapparna.
 */
export const DELAT = {
  /** NC-program kör (GVX_250_CNCPRGRunning / GX_250_PRGGlobal_Running) – sätts av sekvensen. */
  PROGRAM_KOR: 'GVX_250_CNCPRGRunning',
  /** Uppröjningsprogrammet .start0 kör (GX_250_Start0Running). */
  START0_KOR: 'GX_250_Start0Running',
  /** Sågmotorn 131 går vänster/höger (GX_131_Ausgang_Spindel_*) – sätts av bearbetningen. */
  SAGA_VANSTER: 'GX_131_Ausgang_Spindel_Linkslauf',
  SAGA_HOGER: 'GX_131_Ausgang_Spindel_Rechtslauf',
  /** Jobbets börmått { langd, bredd, hojd } (V.E.KP[2..4] → P7[21]/[22]) – sätts av sekvensen. */
  BORMATT: 'bormatt',
  /** Delens data vid M389 (V.E.SPS_57 = längd …) – sätts av sekvensen före M389. */
  VE57_LANGD: 'V.E.SPS_57',
  /** Begärd reducerad hastighet per axel (FC_10_SetReducedSpeedAxe) – läses av sekvensen. */
  REDUCERAD: 'reduceradHastighet',
} as const;

// ── 001-signalerna som stationerna läser ─────────────────────────────────────

export interface Lage001 {
  // Knappar och väljare (PIQ_017_5008_00)
  GX_001_Taste_Steuerung_ein: boolean;
  GX_017_Taster_Steuerung_Aus: boolean;
  GX_017_Eco_Betrieb: boolean;
  GX_001_Taste_Zyklus_start: boolean;
  /** TRUE = Zyklus Stopp INTE intryckt (aktiv-låg). */
  GX_001_Taste_Zyklus_stop: boolean;
  GX_001_Taste_Stoerung_Quittieren: boolean;
  GX_001_Taste_Grundstellung_anfahren: boolean;
  /** TRUE = Automatik vald. */
  GX_001_Wahlschalter_Hand_Automatik: boolean;
  X_OperateEmergStop: boolean;
  X_017_Wert_Override_Poti: number;
  // Säkerhetskretsens återkopplingar (råa ingångar, 012)
  X_012_IN_Steuerung_ist_ein: boolean;
  X_012_IN_Schutztuer_ist_ein: boolean;
  X_012_IN_Rueckmeldung_Antrieb_ein: boolean;
  GX_001_Sicherheit_extern_ok: boolean;
  // Påslag
  GX_001_Steuerung_ist_ein: boolean;
  GX_001_Einschaltimpuls: boolean;
  GX_001_Antrieb_ist_ein_verzoegert: boolean;
  GX_001_Flanke_Antrieb_ein: boolean;
  /** Skrivs av s012_tillslag (TON 500 ms på K358). */
  GX_001_Antrieb_einschalten_verzoegert: boolean;
  /** Skrivs av s012_tillslag (K358). */
  GX_012_OUT_Antrieb_ein: boolean;
  // Driftlägen
  GX_001_Alles_OK: boolean;
  GX_001_Hand: boolean;
  GX_001_Hand_Flanke: boolean;
  GX_001_Automatik: boolean;
  GX_001_Zyklus_start: boolean;
  GX_001_Zyklus_start_VK: boolean;
  GX_001_Zyklus_stop: boolean;
  GX_001_Zyklus_angehalten: boolean;
  GX_001_Programmabbruch: boolean;
  GX_001_PRGAbort: boolean;
  GX_001_Stoerung_Hand_ist_angewaehlt: boolean;
  GX_001_Stoerung_Automatik_ist_angewaehlt: boolean;
  // NC-gränssnittet (250)
  GVX_250_CNCPRGRunning: boolean;
  GX_250_Start0Running: boolean;
  GX_001_CNC_PRG_laeuft: boolean;
  GX_250_AllAxisHomed: boolean;
  GX_001_M277_steht_an: boolean;
  GX_001_M277_steht_nicht_an_verzoegert: boolean;
  GX_001_Grundstellungsfahrt_laeuft: boolean;
  // Feedhold
  GX_001_Feedhold_mit_Selbsthaltung: boolean;
  GX_001_Feedhold_ohne_Selbsthaltung: boolean;
  GX_001_Feedhold_aktiv: boolean;
  // Allmänt
  GX_001_Blinker_1Hz: boolean;
  GX_001_Blinker_2Hz: boolean;
  GX_001_Lampentest: boolean;
  /** HOMAG:s simuleringsläge – alltid FALSE här (tvillingen ersätter PIQ-simuleringen). */
  GX_001_Simulation: boolean;
}

export function standardLage001(): Lage001 {
  return {
    GX_001_Taste_Steuerung_ein: false,
    GX_017_Taster_Steuerung_Aus: false,
    GX_017_Eco_Betrieb: false,
    GX_001_Taste_Zyklus_start: false,
    GX_001_Taste_Zyklus_stop: true,
    GX_001_Taste_Stoerung_Quittieren: false,
    GX_001_Taste_Grundstellung_anfahren: false,
    GX_001_Wahlschalter_Hand_Automatik: false,
    X_OperateEmergStop: false,
    X_017_Wert_Override_Poti: 1000,
    X_012_IN_Steuerung_ist_ein: false,
    X_012_IN_Schutztuer_ist_ein: false,
    X_012_IN_Rueckmeldung_Antrieb_ein: false,
    GX_001_Sicherheit_extern_ok: true,
    GX_001_Steuerung_ist_ein: false,
    GX_001_Einschaltimpuls: false,
    GX_001_Antrieb_ist_ein_verzoegert: false,
    GX_001_Flanke_Antrieb_ein: false,
    GX_001_Antrieb_einschalten_verzoegert: false,
    GX_012_OUT_Antrieb_ein: false,
    GX_001_Alles_OK: false,
    GX_001_Hand: false,
    GX_001_Hand_Flanke: false,
    GX_001_Automatik: false,
    GX_001_Zyklus_start: false,
    GX_001_Zyklus_start_VK: false,
    GX_001_Zyklus_stop: true,
    GX_001_Zyklus_angehalten: false,
    GX_001_Programmabbruch: false,
    GX_001_PRGAbort: false,
    GX_001_Stoerung_Hand_ist_angewaehlt: false,
    GX_001_Stoerung_Automatik_ist_angewaehlt: false,
    GVX_250_CNCPRGRunning: false,
    GX_250_Start0Running: false,
    GX_001_CNC_PRG_laeuft: false,
    GX_250_AllAxisHomed: true,
    GX_001_M277_steht_an: false,
    GX_001_M277_steht_nicht_an_verzoegert: false,
    GX_001_Grundstellungsfahrt_laeuft: false,
    GX_001_Feedhold_mit_Selbsthaltung: false,
    GX_001_Feedhold_ohne_Selbsthaltung: false,
    GX_001_Feedhold_aktiv: false,
    GX_001_Blinker_1Hz: false,
    GX_001_Blinker_2Hz: false,
    GX_001_Lampentest: false,
    GX_001_Simulation: false,
  };
}

const NYCKEL_001 = '001';

/** 001-signalerna för denna scan. Finns inget (lagen har inte körts) skapas standardvärden. */
export function l001(c: Styrkontext): Lage001 {
  let g = c.delat.get(NYCKEL_001) as Lage001 | undefined;
  if (!g) {
    g = standardLage001();
    c.delat.set(NYCKEL_001, g);
  }
  return g;
}

// ── Typ_R-gränssnittet mellan moduler (c.delat, Weinmanns namn) ─────────────

export function lasX(c: Styrkontext, namn: string): boolean {
  return c.delat.get(namn) === true;
}

export function lasTal(c: Styrkontext, namn: string, standard = 0): number {
  const v = c.delat.get(namn);
  return typeof v === 'number' && Number.isFinite(v) ? v : standard;
}

export function sattX(c: Styrkontext, namn: string, v: boolean): void {
  c.delat.set(namn, v);
}

// ── Feedhold ────────────────────────────────────────────────────────────────

/** Lägg en feedhold-orsak för denna scan. `mal` = 'ALLA', 'BE2+BE3', 'X2' … */
export function laggFeedhold(c: Styrkontext, mal: string, text: string): void {
  c.lage.feedhold.orsak.push(`${mal}: ${text}`);
}

/** Gäller någon orsak i listan målet (kanal 'BE2', axel 'X2'), eller alla kanaler? */
export function feedholdFor(c: Styrkontext, mal: string): boolean {
  return c.lage.feedhold.orsak.some((o) => {
    const m = o.split(':')[0] ?? '';
    return m === 'ALLA' || m.split('+').includes(mal);
  });
}

// ── Låsta meddelanden (FB_00_DiagInput + Weinmanns självhållning i koden) ────

/**
 * Hur Weinmann håller ett meddelande (01 §2.6, alla anrop har INTYP_Method := 1 och
 * låsningen görs i PLC-koden):
 *  - 'niva':         M := villkor
 *  - 'ton':          M := TON(villkor, T)
 *  - 'hall':         M := villkor OR (M AND NOT Quittieren)
 *  - 'tonMedHall':   M := TON(villkor OR (M AND NOT Quittieren), T)      (t.ex. 618/5, 610/1)
 *  - 'tonSedanHall': M := (TON(villkor, T) OR M) AND NOT Quittieren      (t.ex. 618/14, 610/5)
 */
export type Meldningstyp = 'niva' | 'ton' | 'hall' | 'tonMedHall' | 'tonSedanHall';

export class Meldung {
  q = false;
  nyckel: string;
  typ: Meldningstyp;
  private readonly ton: TON;

  constructor(nyckel: string, typ: Meldningstyp, ms = 0) {
    this.nyckel = nyckel;
    this.typ = typ;
    this.ton = new TON(ms);
  }

  /** Räkna meddelandet och för det till larmhanteraren (nivåbaserat). */
  kor(c: Styrkontext, villkor: boolean, ms?: number): boolean {
    const quitt = l001(c).GX_001_Taste_Stoerung_Quittieren;
    const nu = c.nu;
    switch (this.typ) {
      case 'niva':
        this.q = villkor;
        break;
      case 'ton':
        this.q = this.ton.kor(villkor, nu, ms);
        break;
      case 'hall':
        this.q = villkor || (this.q && !quitt);
        break;
      case 'tonMedHall':
        this.q = this.ton.kor(villkor || (this.q && !quitt), nu, ms);
        break;
      case 'tonSedanHall':
        this.q = (this.ton.kor(villkor, nu, ms) || this.q) && !quitt;
        break;
    }
    c.larm.villkor(this.nyckel, this.q, nu);
    return this.q;
  }
}

/**
 * Merker-par med självhållning, exakt som Weinmanns ventil-POU:er (01 §3.4.1, t.ex.
 * Stopper 101180–101213): A beräknas först med B:s gamla värde, sedan B.
 *   A := begA OR (A AND NOT B);  B := begB OR (B AND NOT A)
 *   utA := A AND NOT B;  utB := B AND NOT A
 * Omkastning A→B ger en cykel med båda utgångarna FALSE.
 */
export class MerkerPar {
  a = false;
  b = false;
  kor(begA: boolean, begB: boolean): void {
    this.a = begA || (this.a && !this.b);
    this.b = begB || (this.b && !this.a);
  }
  get utA(): boolean {
    return this.a && !this.b;
  }
  get utB(): boolean {
    return this.b && !this.a;
  }
}

// ── Parametrar ur fixdata (tider som "t#2000ms", flaggor som "TRUE") ─────────

/** Fixdatavärdet som tal: "t#2000ms" → 2000, "TRUE" → 1, 450 → 450. */
export function fixVarde(fixnamn: string, standard: number): number {
  const p = fixdata[fixnamn];
  if (!p) return standard;
  const v = p.varde;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  const tid = /^t#(\d+(?:\.\d+)?)(ms|s|m)$/i.exec(s);
  if (tid) {
    const t = Number(tid[1]);
    const enhet = tid[2]!.toLowerCase();
    return enhet === 'ms' ? t : enhet === 's' ? t * 1000 : t * 60000;
  }
  if (/^true$/i.test(s)) return 1;
  if (/^false$/i.test(s)) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : standard;
}

/** Definiera en parameter vars värde kommer ur fixdata (om den finns), annars standardvärdet. */
export function parameterFix(p: { namn: string; fix?: string; standard: number; enhet: string; kalla: string; text: string }): void {
  const finns = p.fix !== undefined && fixdata[p.fix] !== undefined;
  const varde = p.fix !== undefined ? fixVarde(p.fix, p.standard) : p.standard;
  const kalla = finns ? `fixdata ${p.fix} (${fixdata[p.fix!]!.fil}); ${p.kalla}` : p.kalla;
  definieraParameter({ namn: p.namn, varde, enhet: p.enhet, kalla, text: p.text });
}

/** Vinterläget aktivt (GED_001_Winterbetrieb = 2, f2_s.fix). */
export function vinter(): boolean {
  return param('WINTERBETRIEB') === 2;
}

// ── Lagens egna parametrar ──────────────────────────────────────────────────

parameterFix({ namn: 'L001_STEUERUNG_IST_EIN_MS', standard: 3000, enhet: 'ms', kalla: 'F_012_Einschaltung_Steuerung (TON_Steuerung_ist_ein T#3s, 68095 ff.), 03 §5.1', text: 'Filter A315 → GX_001_Steuerung_ist_ein' });
parameterFix({ namn: 'L001_EINSCHALTIMPULS_MS', standard: 80, enhet: 'ms', kalla: 'GT_001_Einschaltimpuls_Wert = 80 ms (03 §2.3)', text: 'Einschaltimpuls efter A315' });
parameterFix({ namn: 'L001_ANTRIEB_IST_EIN_MS', standard: 3000, enhet: 'ms', kalla: 'F_012_Einschaltung_Antrieb (TON_Antrieb_ist_ein_verzoegert T#3s), 03 §2.3', text: 'Filter A351 → GX_001_Antrieb_ist_ein_verzoegert' });
parameterFix({ namn: 'L001_ZYKLUS_START_TOF_MS', standard: 1000, enhet: 'ms', kalla: 'F_001_Betriebsarten TOF_Zyklus_Start T#1s (60940 ff.)', text: 'Zyklus Start hålls 1 s efter knappen' });
parameterFix({ namn: 'L001_PROGRAMMABBRUCH_MS', standard: 2000, enhet: 'ms', kalla: 'GT_001_Programmabbruch_Wert = 2 s (03 §5.2, 61010–61041)', text: 'Zyklus Stopp i stoppat läge så länge innan nästa stopp ger programavbrott' });
parameterFix({ namn: 'L001_CNC_PRG_LAEUFT_TOF_MS', standard: 2000, enhet: 'ms', kalla: 'F_001_Betriebsarten TOF_CNC_Verzoegert_aus T#2s (61085–61091)', text: 'GX_001_CNC_PRG_laeuft efterlöp' });
parameterFix({ namn: 'L001_M277_NICHT_AN_MS', standard: 2000, enhet: 'ms', kalla: 'F_001_M_Funktionen TON_M277_steht_nicht_an T#2s (65172–65176)', text: 'M277 har inte stått an i …' });
parameterFix({ namn: 'L001_STOERUNG_WAHL_MS', standard: 2000, enhet: 'ms', kalla: 'F_001_Betriebsarten TON_Stoerung_Automatik/Hand T#2s', text: 'Fel väljarläge (MU017 1/2) efter …' });
parameterFix({ namn: 'L001_LAMPENTEST_MS', standard: 3000, enhet: 'ms', kalla: 'F_001_Allgemein LT_TOF_Lampentest T#3s (60218 ff.)', text: 'Lamptest efter start' });
parameterFix({ namn: 'L001_MELDER_STOERUNG_MS', standard: 5000, enhet: 'ms', kalla: 'F_001_Meldeleuchten TON_Melder_Stoerung T#5s', text: 'Störningslampan tänds efter …' });

// ── Lagen ───────────────────────────────────────────────────────────────────

export function skapaLagen(): Styrningsdel {
  const g = standardLage001();
  // Väljaren (PIQ_017_5008_00): första cykeln alltid Hand.
  let tasterAutomatik = false;
  let tasterHand = true;
  let forsta = true;
  let forstaNu = 0;
  const rNyckel = new R_TRIG();
  const rEco = new R_TRIG();
  // Påslag (F_012_Einschaltung_Steuerung/Antrieb)
  const tonSteuerung = new TON(3000);
  const tpEinschaltimpuls = new TP(80);
  const tonAntriebIstEin = new TON(3000);
  const rAntriebEin = new R_TRIG();
  // Betriebsarten
  let handFlankenmerker = false;
  const tofZyklusStart = new TOF(1000);
  const rZyklusStart = new R_TRIG();
  const tofCnc = new TOF(2000);
  const tonProgrammabbruch = new TON(2000);
  const tonProgrammabbruch1 = new TON(2000);
  const fWahl = new F_TRIG();
  const rWahl = new R_TRIG();
  const tonStoerAuto = new TON(2000);
  const tonStoerHand = new TON(2000);
  const rAbort = new R_TRIG();
  const fSteuerung = new F_TRIG();
  // M277 (F_001_M_Funktionen)
  const tonM277NichtAn = new TON(2000);
  // Lampor
  const tonMelderStoerung = new TON(5000);
  // Larm 017
  const m017_1 = new Meldung('017/1', 'niva');
  const m017_2 = new Meldung('017/2', 'niva');
  const m017_4 = new Meldung('017/4', 'niva');

  return {
    namn: 'lagen',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      c.delat.set(NYCKEL_001, g);
      if (forsta) forstaNu = nu;

      // ── Panelen (PIQ_017_2289_00 + PIQ_017_5008_00) ──
      const bitAus = io.x(PANEL.MASCHINE_AUS);
      const bitStEin = io.x(PANEL.STEUERSPANNUNG_EIN);
      const bitEco = io.x(PANEL.ECO);
      const bitReset = io.x(PANEL.RESET);
      const bitStop = io.x(PANEL.ZYKLUS_STOP);
      const bitStart = io.x(PANEL.ZYKLUS_START);
      g.X_OperateEmergStop = io.x(PANEL.NODSTOPP_STATUS);
      // Visu-knappar från gränssnittet (GVX_001_*) – samma OR som i PIQ_017_5008_00 (106196 ff.)
      g.GX_001_Taste_Steuerung_ein = bitStEin || lasX(c, 'GVX_001_Steuerung_einschalten');
      g.GX_017_Taster_Steuerung_Aus = bitAus;
      g.GX_001_Taste_Zyklus_start = bitStart || lasX(c, 'GVX_001_Zyklus_Start');
      g.GX_001_Taste_Zyklus_stop = !bitStop && !lasX(c, 'GVX_001_Zyklus_stoppen');
      g.GX_001_Taste_Grundstellung_anfahren = lasX(c, 'GVX_001_Taster_Grundstellung_fahren');
      g.GX_001_Taste_Stoerung_Quittieren = bitReset || lasX(c, 'GVX_001_Stoerung_quittieren');
      // Väljaren beräknas före flankhanteringen (värdet från förra cykeln), 106199
      g.GX_001_Wahlschalter_Hand_Automatik = tasterAutomatik && !tasterHand;
      // ECO (106222–106231): flank växlar, "Steuerspannung ein" nollställer
      const ecoFlank = rEco.kor(bitEco);
      if (ecoFlank && !g.GX_017_Eco_Betrieb) g.GX_017_Eco_Betrieb = true;
      else if ((ecoFlank && g.GX_017_Eco_Betrieb) || bitStEin) g.GX_017_Eco_Betrieb = false;
      // Hand/Automatik: nyckelbrytarens positiva flank växlar (106245–106262)
      const nyckelFlank = rNyckel.kor(io.x(PANEL.NYCKEL));
      if (nyckelFlank && !g.GX_001_Wahlschalter_Hand_Automatik) {
        tasterAutomatik = true;
        tasterHand = false;
      } else if (nyckelFlank && g.GX_001_Wahlschalter_Hand_Automatik) {
        tasterAutomatik = false;
        tasterHand = true;
      }
      if (forsta) {
        tasterAutomatik = false;
        tasterHand = true;
      }
      // Override (106266–106280): ×10, < 30 → 0, > 970 → 1000
      let poti = io.n(PANEL.POTI) * 10;
      if (poti < 30) poti = 0;
      else if (poti > 970) poti = 1000;
      g.X_017_Wert_Override_Poti = poti;

      // ── Allmänt (F_001_Allgemein): lamptest 3 s efter start, blinkers 4/2/1 Hz ──
      g.GX_001_Lampentest = nu - forstaNu < param('L001_LAMPENTEST_MS');
      const blink = Math.floor(nu / 250); // BLINK 125/125 ms → CTU räknar stigande flanker
      g.GX_001_Blinker_2Hz = (blink & 1) === 1;
      g.GX_001_Blinker_1Hz = (blink & 2) === 2;

      // ── Säkerhetskretsens återkopplingar (PIQ_012_5000_00, bara läsning) ──
      g.X_012_IN_Steuerung_ist_ein = io.x(SAKERHET.A315_STEUERUNG_IST_EIN);
      g.X_012_IN_Schutztuer_ist_ein = io.x(SAKERHET.A341_SCHUTZTUER_GESCHLOSSEN);
      g.X_012_IN_Rueckmeldung_Antrieb_ein = io.x(SAKERHET.A351_RUECKMELDUNG_ANTRIEB_EIN);
      // GX_001_Sicherheit_extern_ok := TRUE utan Verkettung/WHP (105712–105717)
      g.GX_001_Sicherheit_extern_ok = true;
      // F_012_Einschaltung_Steuerung: Steuerung_ist_ein = TON(A315, 3 s); Einschaltimpuls TP 80 ms
      g.GX_001_Steuerung_ist_ein = tonSteuerung.kor(g.X_012_IN_Steuerung_ist_ein, nu, param('L001_STEUERUNG_IST_EIN_MS'));
      tpEinschaltimpuls.pt = param('L001_EINSCHALTIMPULS_MS');
      g.GX_001_Einschaltimpuls = tpEinschaltimpuls.kor(g.X_012_IN_Steuerung_ist_ein, nu);
      // F_012_Einschaltung_Antrieb: Antrieb_ist_ein_verzoegert = TON(A351, 3 s)
      g.GX_001_Antrieb_ist_ein_verzoegert = tonAntriebIstEin.kor(g.X_012_IN_Rueckmeldung_Antrieb_ein, nu, param('L001_ANTRIEB_IST_EIN_MS'));
      g.GX_001_Flanke_Antrieb_ein = rAntriebEin.kor(g.GX_001_Antrieb_ist_ein_verzoegert);

      // ── Alles OK (F_001_Alles_OK 60156–60165): inga fel-larm (förra scanen) AND drivning till ──
      g.GX_001_Alles_OK = c.larm.allesOk() && g.GX_001_Antrieb_ist_ein_verzoegert;

      // ── NC-program (från sekvensen) ──
      g.GVX_250_CNCPRGRunning = lasX(c, DELAT.PROGRAM_KOR);
      g.GX_250_Start0Running = lasX(c, DELAT.START0_KOR);
      // Absolutgivare → ingen referenskörning (00 §3); GX_250_AllAxisHomed antas sann.
      g.GX_250_AllAxisHomed = true;
      g.GX_001_Grundstellungsfahrt_laeuft = false;

      // ── Betriebsarten (F_001_Betriebsarten) ──
      // GX_001_Hand (ELSE-grenen, X_012_Sicherheitstechnik_5001_00 = FALSE): 60838–60889
      g.GX_001_Hand =
        !g.GX_001_Wahlschalter_Hand_Automatik && g.GX_001_Steuerung_ist_ein && g.X_012_IN_Schutztuer_ist_ein && g.GX_001_Sicherheit_extern_ok;
      // Hand-flank (60900 ff.)
      g.GX_001_Hand_Flanke = !g.GX_001_Wahlschalter_Hand_Automatik && !handFlankenmerker;
      if (g.GX_001_Hand_Flanke) handFlankenmerker = true;
      if (g.GX_001_Wahlschalter_Hand_Automatik) handFlankenmerker = false;
      // GX_001_Automatik = Wahlschalter AND Alles_OK (60918–60924)
      g.GX_001_Automatik = g.GX_001_Wahlschalter_Hand_Automatik && g.GX_001_Alles_OK;
      // Zyklus Start: TOF 1 s + flank (VK)
      g.GX_001_Zyklus_start = tofZyklusStart.kor(g.GX_001_Taste_Zyklus_start, nu, param('L001_ZYKLUS_START_TOF_MS'));
      g.GX_001_Zyklus_start_VK = rZyklusStart.kor(g.GX_001_Zyklus_start);
      g.GX_001_Zyklus_stop = g.GX_001_Taste_Zyklus_stop;
      // Zyklus angehalten (självhållning tills start, bara medan program kör)
      g.GX_001_Zyklus_angehalten =
        (!g.GX_001_Zyklus_stop || g.GX_001_Zyklus_angehalten) && !g.GX_001_Zyklus_start && g.GVX_250_CNCPRGRunning;
      // Programavbrott (61010–61041): stopp → släpp → efter 2 s ger nästa stopp avbrott;
      // eller byte Hand/Automatik. Spärras medan sågen går.
      const sagaGar = lasX(c, DELAT.SAGA_VANSTER) || lasX(c, DELAT.SAGA_HOGER);
      tonProgrammabbruch.kor(
        (g.GX_001_Zyklus_stop || (tonProgrammabbruch.q && g.GVX_250_CNCPRGRunning)) && g.GX_001_Zyklus_angehalten && !sagaGar,
        nu,
        param('L001_PROGRAMMABBRUCH_MS'),
      );
      // GT_001_Programmabbruch_1 ("Merker Säge ausschalten", 61000 ff.) – läses av 470/131
      tonProgrammabbruch1.kor(
        (g.GX_001_Zyklus_stop || (tonProgrammabbruch1.q && g.GX_001_CNC_PRG_laeuft)) && g.GX_001_Zyklus_angehalten,
        nu,
        param('L001_PROGRAMMABBRUCH_MS'),
      );
      sattX(c, 'GT_001_Programmabbruch_1', tonProgrammabbruch1.q);
      const wahlNeg = fWahl.kor(g.GX_001_Wahlschalter_Hand_Automatik);
      const wahlPos = rWahl.kor(g.GX_001_Wahlschalter_Hand_Automatik);
      g.GX_001_Programmabbruch = (tonProgrammabbruch.q && !g.GX_001_Zyklus_stop) || wahlNeg || wahlPos;
      // Störung väljare (MU017 1/2)
      tonStoerAuto.kor(
        (g.GX_001_Wahlschalter_Hand_Automatik && g.GX_001_Taste_Grundstellung_anfahren && !g.GVX_250_CNCPRGRunning) ||
          (g.GX_001_Stoerung_Automatik_ist_angewaehlt && !g.GX_001_Taste_Stoerung_Quittieren),
        nu,
        param('L001_STOERUNG_WAHL_MS'),
      );
      g.GX_001_Stoerung_Automatik_ist_angewaehlt = tonStoerAuto.q;
      tonStoerHand.kor(
        (!g.GX_001_Wahlschalter_Hand_Automatik && g.GX_001_Zyklus_start && !g.GVX_250_CNCPRGRunning) ||
          (g.GX_001_Stoerung_Hand_ist_angewaehlt && !g.GX_001_Taste_Stoerung_Quittieren),
        nu,
        param('L001_STOERUNG_WAHL_MS'),
      );
      g.GX_001_Stoerung_Hand_ist_angewaehlt = tonStoerHand.q;
      // CNC program kör: TOF 2 s (61085–61091)
      g.GX_001_CNC_PRG_laeuft = tofCnc.kor(g.GVX_250_CNCPRGRunning && !g.GX_250_Start0Running, nu, param('L001_CNC_PRG_LAEUFT_TOF_MS'));
      // NC-avbrott (F_001_Programm_Abbruch 65556 ff.; F_250_ClearUpProgram: nyckelbrytare eller styrspänning från)
      g.GX_001_PRGAbort = g.GX_001_Programmabbruch && !g.GX_001_Zyklus_stop && g.GVX_250_CNCPRGRunning;
      const steuerungFiel = fSteuerung.kor(g.GX_001_Steuerung_ist_ein);
      const ncAvbrott =
        rAbort.kor(g.GX_001_PRGAbort) || ((wahlNeg || wahlPos || steuerungFiel) && g.GVX_250_CNCPRGRunning);
      if (ncAvbrott) c.m.rensa();

      // ── M277 (F_001_M_Funktionen 65168–65178) ──
      g.GX_001_M277_steht_an = c.m.aktiv(277);
      g.GX_001_M277_steht_nicht_an_verzoegert = tonM277NichtAn.kor(!g.GX_001_M277_steht_an, nu, param('L001_M277_NICHT_AN_MS'));

      // ── Feedhold (F_001_Feedhold 61210–61635) ──
      const stationsorsaker = c.lage.feedhold.orsak.filter((o) => !o.startsWith('ALLA: 001 '));
      c.lage.feedhold.orsak.length = 0;
      g.GX_001_Feedhold_mit_Selbsthaltung =
        !g.GX_001_Zyklus_stop ||
        !g.GX_001_Alles_OK ||
        g.GX_001_Hand_Flanke ||
        (g.GX_001_Feedhold_mit_Selbsthaltung &&
          !g.GX_001_Zyklus_start &&
          g.GX_001_CNC_PRG_laeuft &&
          (!g.GX_001_Hand || !g.GX_001_Taste_Grundstellung_anfahren) &&
          !g.GX_250_Start0Running);
      g.GX_001_Feedhold_ohne_Selbsthaltung = g.GX_001_M277_steht_an;
      if (g.GX_001_Feedhold_mit_Selbsthaltung) {
        const varfor = !g.GX_001_Zyklus_stop
          ? 'Zyklus Stopp'
          : !g.GX_001_Alles_OK
            ? 'NOT Alles_OK'
            : g.GX_001_Hand_Flanke
              ? 'Hand-flank'
              : 'självhållning tills Zyklus Start';
        laggFeedhold(c, 'ALLA', `001 Feedhold med självhållning: ${varfor} (F_001_Feedhold)`);
      }
      if (g.GX_001_Feedhold_ohne_Selbsthaltung) laggFeedhold(c, 'ALLA', '001 M277 står an (F_001_Feedhold)');
      g.GX_001_Feedhold_aktiv = g.GX_001_Feedhold_mit_Selbsthaltung || g.GX_001_Feedhold_ohne_Selbsthaltung;

      // ── Kvittering (GX_001_Taste_Stoerung_Quittieren → GBX_001_ErrorQuit) ──
      if (g.GX_001_Taste_Stoerung_Quittieren) c.larm.kvittera(nu);

      // ── Larm 017 (F_017_Fehler_Meldungen_5005_00, F_017_OperatingElements 69178) ──
      m017_1.kor(c, g.GX_001_Stoerung_Hand_ist_angewaehlt && g.GX_001_Steuerung_ist_ein);
      m017_2.kor(c, g.GX_001_Stoerung_Automatik_ist_angewaehlt && g.GX_001_Steuerung_ist_ein);
      m017_4.kor(c, g.X_OperateEmergStop);

      // ── Lampor (F_001_Meldeleuchten + PIQ_017_2289_00) ──
      const lt = g.GX_001_Lampentest;
      const melderSicherheit = !g.X_012_IN_Steuerung_ist_ein || !g.X_012_IN_Schutztuer_ist_ein || !g.GX_001_Sicherheit_extern_ok || lt;
      const melderSteuerung =
        ((g.X_012_IN_Rueckmeldung_Antrieb_ein || g.GX_001_Blinker_1Hz || !g.X_012_IN_Schutztuer_ist_ein || !g.GX_001_Sicherheit_extern_ok) &&
          g.X_012_IN_Steuerung_ist_ein) ||
        lt;
      const ml1 = g.GX_001_Antrieb_ist_ein_verzoegert || c.larm.ar('131/2');
      const melderStoerung = tonMelderStoerung.kor(!g.GX_001_Alles_OK && ml1, nu, param('L001_MELDER_STOERUNG_MS')) || lt;
      const quer = c.delat.get('EX_618_Automatischer_Quertransport_ein');
      const querEin = quer === undefined ? true : quer === true;
      const start1 = g.GVX_250_CNCPRGRunning && g.GX_001_Alles_OK && (g.GX_001_Blinker_1Hz || g.GX_001_Automatik);
      const start3 =
        (!g.GX_001_Feedhold_aktiv &&
          !c.m.aktiv(277) &&
          !c.m.aktiv(279) &&
          !c.m.aktiv(284) &&
          g.GX_001_Alles_OK &&
          (querEin || !c.m.aktiv(278))) ||
        g.GX_001_Blinker_1Hz;
      const melderZyklus = (start1 && start3) || lt;
      const ecoLampa = g.GX_017_Eco_Betrieb && ((g.GX_001_Antrieb_ist_ein_verzoegert && g.GX_001_Blinker_1Hz) || !g.GX_001_Antrieb_ist_ein_verzoegert);
      io.skriv(LAMPA.MASCHINE_AUS, melderSicherheit || lt);
      io.skriv(LAMPA.STEUERSPANNUNG, melderSteuerung || lt);
      io.skriv(LAMPA.ECO, ecoLampa || lt);
      io.skriv(LAMPA.CNC_FEHLER, melderStoerung || melderSicherheit || lt);
      io.skriv(LAMPA.ABLAUF_STOPP, bitStop || lt);
      io.skriv(LAMPA.VORSCHUB_LAEUFT, melderZyklus || lt);
      io.skriv(LAMPA.DISPLAY, g.GX_001_Antrieb_ist_ein_verzoegert || lt);

      // ── Driftläget till kontraktet ──
      c.lage.styrspanning = g.GX_001_Steuerung_ist_ein;
      c.lage.drivTill = g.GX_001_Antrieb_ist_ein_verzoegert;
      c.lage.hand = g.GX_001_Hand;
      c.lage.automatik = g.GX_001_Automatik;
      c.lage.allesOk = g.GX_001_Alles_OK;
      c.lage.zyklusStart = g.GX_001_Zyklus_start_VK;
      c.lage.programavbrott = g.GX_001_Programmabbruch || ncAvbrott;
      c.lage.kvittera = g.GX_001_Taste_Stoerung_Quittieren;
      c.lage.feedhold.aktiv = g.GX_001_Feedhold_aktiv || stationsorsaker.length > 0;

      forsta = false;
    },
  };
}
