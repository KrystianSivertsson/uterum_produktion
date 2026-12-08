/**
 * Modul 051 Werkzeugwechsler: 12-platsers tellerväxlare (Malteserkors) för frässpindeln BE3,
 * cylindern vor/zurück och M-funktionerna/CTM-gränssnittet. Själva växlingssekvensen ligger i
 * NC (.wzw → .wz12t85) – i den egna styrningen i sekvensen; PLC:n positionerar telleren, kör
 * cylindern och kvitterar.
 *
 * Weinmanns POU:er (CMU_051_5002_00 plc:56842, ordning 56915-56931): F_051_Automatik (71582),
 * F_051_Fehler_Meldungen (71854), F_051_Teller (72252), F_051_Teller_Vor_Zurueck (72573),
 * F_051_ToolChanger (72995, IL), PIQ_051 (106346); FB_032_Richtung_0001_00 (32_Weinmann_0002.lib,
 * arbete/02-bearbetning/hjalpfiler/fb032.txt). Rapporter: 02 §6, §12 (MU 05X), §15.4; anteckningar_A.
 *
 * CTM-gränssnittet (FC_10_GetDataCTM(7)) ersätts av c.delat 'CTM7' = { D_Mode: 1 (Einwechseln) |
 * 2 (Auswechseln), D_PositionNr, TNr? } som sekvensen sätter före M181/M182, och växelmoden
 * V.E kanal 3 'WMODE' av c.delat 'VE.K3.WMODE' (1 Ablegen, 2 Beschicken, 3 Wechseln, 4 eingewechselt).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { F_TRIG, R_TRIG, TOF, TON } from '../../core/iec.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import type { MBuss } from '../mbuss.ts';
import { SPINDEL_START } from '../../job/verktygstabell.ts';
import { l001 } from '../lagen.ts';
import {
  Meldung,
  SIG_A341_SCHUTZTUER_GESCHLOSSEN,
  SIG_A351_RUECKMELDUNG_ANTRIEB_EIN,
  cncPrgLaeuft,
  delatN,
  delatX,
  ist01,
  meddelande,
  prgAbort,
  prgGlobalRunning,
  quittieren,
  rattad,
  registreraOmFri,
  soll01,
} from './s470_axlar.ts';

export const SIG_051 = {
  S12: 'IX_24V_W2_051_S12', // %IX232.2 Magazin drehen links (Taster)
  S13: 'IX_24V_W2_051_S13', // %IX232.3 Magazin drehen rechts (Taster)
  S5: 'IX_24V_W2_051_S5', // %IX232.4 Zählimpuls (Takt)
  S20: 'IX_24V_W2_051_S20', // %IX232.5 D0
  S21: 'IX_24V_W2_051_S21', // %IX232.6 D1
  S22: 'IX_24V_W2_051_S22', // %IX232.7 D2
  S23: 'IX_24V_W2_051_S23', // %IX232.8 D3
  S6: 'IX_24V_W2_051_S6', // %IX232.9 Bremse aktiv
  F54: 'IX_24V_A4_051_F54', // %IX251.5 Versorgung Werkzeugwechsler
  S601: 'IX_24V_G2_051_S601', // %IX271.8 ist vorne
  S602: 'IX_24V_G2_051_S602', // %IX271.9 ist hinten
  K1: 'QX_24N_W2_051_K1', // %QX131.0 Magazin drehen links
  K11: 'QX_24N_W2_051_K11', // %QX131.1 Magazin drehen rechts
  K2: 'QX_24N_W2_051_K2', // %QX131.2 Magazin Position (nicht) erreicht
  Y601: 'QX_24N_G2_051_Y601', // %QX166.9 vor
  Y602: 'QX_24N_G2_051_Y602', // %QX167.0 zurück
} as const;

definieraParameter({
  namn: 'WZW_FREIGABE_Y',
  varde: 490,
  enhet: 'mm',
  kalla: 'fixdata GED_051_Freigabe_Werkzeugwechsel_vor_zurueck (f2_x:141)',
  fixdata: 'GED_051_Freigabe_Werkzeugwechsel_vor_zurueck',
  text: 'Cylindern vor/zurück startar bara om Y1 > värdet (eller redan i ändläge)',
});
definieraParameter({
  namn: 'WZW_FUELLZYKLEN',
  varde: 12,
  enhet: 'st',
  kalla: 'GD_051_Fuellzyklen_maximal = 12 (plc:46429)',
  text: 'Fyllsekvensens antal pendlingar',
});
definieraParameter({
  namn: 'WZW_FUELLZEIT_RATTAD_MS',
  varde: 500,
  enhet: 'ms',
  kalla: 'Antagande [T] – GT_051_Fuellzeit tvingas till 0 ms hos Weinmann (plc:72922-72924, 02 §6.4)',
  text: 'Fyllpulsens längd när avvikelsen 051_FUELLZEIT är rättad',
});

// ── FB_032_Richtung_0001_00 (fb032.txt rad 26-256) ────────────────────────────

export class TellerRichtung {
  ll = false;
  rl = false;
  vorPos = false;
  posErreicht = false;
  fehlernummer = 0;
  istBerechnet = false;
  private zaehler = 0;
  private zaehlerPlus = 0;
  private zaehlerMinus = 0;
  private zaehler2 = 0;
  private forstaCykel = true;
  private drehrichtungFalsch = false;
  private readonly ftBrems = new F_TRIG(); // LT_Brems_HK (räknar på fallande S6)
  private readonly rtBrems = new R_TRIG(); // LT_Bremsung_Start_VK
  private readonly tTaktEin = new TON(300);
  private readonly tTaktAus = new TON(1200);
  private readonly tBremsEin = new TON(400);
  private readonly tBremsAus = new TON(1200);

  kor(p: { ist: number; soll: number; start: number; takt: boolean; bremsung: boolean; reset: boolean; rechts: boolean; links: boolean }, nu: number): void {
    const max = 12;
    // Kortaste vägen (rad 47-64). Rechtslauf = ökande platsnummer.
    const rl = (p.soll <= p.start + 6 && p.soll > p.start) || (p.soll + 12 <= p.start + 6 && p.soll + 12 > p.start);
    this.rl = rl;
    this.ll = !rl;
    if (p.soll === p.start) this.rl = this.ll = false;
    const zw = Math.abs(p.soll - p.start);
    const taktzahl = zw <= 6 ? zw : 12 - zw;
    if (this.ftBrems.kor(p.bremsung)) this.zaehler++;
    this.vorPos = this.zaehler >= taktzahl;
    if (p.reset) this.zaehler = 0;
    // Övervakning (rad 107-234)
    this.fehlernummer = 0;
    if (this.rtBrems.kor(p.bremsung)) {
      this.zaehlerPlus++;
      this.zaehlerMinus--;
      if (this.zaehlerPlus > max) this.zaehlerPlus = 1;
      if (this.zaehlerPlus < 1) this.zaehlerPlus = 12;
      if (this.zaehlerMinus > max) this.zaehlerMinus = 1;
      if (this.zaehlerMinus < 1) this.zaehlerMinus = 12;
      if (this.zaehlerMinus > 0 && this.zaehlerPlus !== p.ist && this.zaehlerMinus !== p.ist) this.fehlernummer |= 1;
      this.zaehlerPlus = p.ist;
      this.zaehlerMinus = p.ist;
    }
    const motor = (p.links || p.rechts) && !this.vorPos && !this.posErreicht;
    if (this.tTaktEin.kor(motor && p.takt, nu) || this.tTaktAus.kor(motor && !p.takt, nu)) this.fehlernummer |= 2;
    if (this.tBremsEin.kor(motor && p.bremsung, nu) || this.tBremsAus.kor(motor && !p.bremsung, nu)) this.fehlernummer |= 4;
    if (p.takt && !this.forstaCykel && p.ist > 0 && this.zaehler2 !== p.ist) this.drehrichtungFalsch = true;
    if (!p.links && !p.rechts) this.drehrichtungFalsch = false;
    if (p.takt && p.ist > 0) this.zaehler2 = p.ist;
    const vk = this.rtBremsZwei.kor(p.bremsung);
    if (p.rechts && vk && !p.links) this.zaehler2++;
    if (p.links && vk && !p.rechts) this.zaehler2--;
    if (this.zaehler2 > max) this.zaehler2 = 1;
    if (this.zaehler2 < 1) this.zaehler2 = 12;
    if (this.drehrichtungFalsch && !this.vorPos && !this.posErreicht) {
      this.fehlernummer |= 8;
      this.drehrichtungFalsch = false;
    }
    this.posErreicht = p.soll === p.ist && this.vorPos && p.takt && !p.reset && this.fehlernummer === 0;
    this.istBerechnet = !p.reset;
    this.forstaCykel = false;
  }

  /** LT_Bremsung_Start_VK.Q används två gånger i samma anrop; andra läsningen ser samma flank. */
  private readonly rtBremsZwei = new R_TRIG();
}

export interface S051Status {
  istpos: number;
  sollpos: number;
  platz: number;
  vorne: boolean;
  hinten: boolean;
  links: boolean;
  rechts: boolean;
  clampRelease: boolean;
  spindelplatz: number;
}

export class S051Werkzeugwechsler implements Styrningsdel {
  readonly namn = '051';
  readonly automatik: Tillstandsmaskin<Styrkontext>;
  private readonly fb = new TellerRichtung();
  // Teller
  private sollpos = 0; // GD_051_Magazin_Sollpos
  private platz = 0; // GD_051_Magazin_Werkzeugplatznummer
  private istpos = 0;
  private istposZwischen = 0;
  private startPositionieren = false; // GX_051_Magazin_Start_Positionieren
  private referenzAnfahren = false;
  private readonly tofReferenz = new TOF(50); // TOF_Magazin_Referenzfahrt T#50ms
  private manuellLinks = false;
  private manuellRechts = false;
  private keineBremsung = false;
  private outLinks = false;
  private outRechts = false;
  private readonly tofUmschalt = new TOF(1000); // TOF_Umschaltverzoegerung T#1s
  private readonly rtBrems = new R_TRIG();
  private readonly ftBrems = new F_TRIG();
  private readonly tofTaster = new TOF(2000); // GX_051_WZW_Freigabe: TOF 2 s efter S12/S13 (plc:106447-106454)
  private readonly ftHomed = new F_TRIG();
  private readonly tonSchritt30 = new TON(15_000); // T#15000ms (plc:71771)
  // Vor/Zurück
  private merkerVor = false;
  private merkerZurueck = false;
  private outVor = false;
  private outZurueck = false;
  private solltVorneSein = false; // LX_WZW_sollte_vorne_sein
  private readonly tonVorne = new TON(100); // TON_Vorne T#100ms
  private tellerVorne = false;
  private fuellenLaeuft = false;
  private fuellzyklen = 0;
  private readonly tonAusgaengeAus = new TON(1000);
  private readonly tonFuellImpuls = new TON(0);
  private readonly rtFuellTaster = new R_TRIG();
  // ToolChanger
  private readonly rtM181 = new R_TRIG();
  private readonly rtM182 = new R_TRIG();
  private readonly rtM35 = new R_TRIG();
  private readonly ftM36 = new F_TRIG();
  private readonly rtM65 = new R_TRIG();
  private lxClamp = false;
  private clampRelease = false;
  /**
   * GBATYP_001_SpindleToolData[1,1].D_PositionNr – ursprungsplatsen för verktyget i spindeln, som M182 kör
   * telleren till (plc:73392–73396). Sätts vid M35 + ToolIN ur CTM-datan (plc:73529–73551). Startvärdet är
   * spindelverktygets ursprungsplats ur src/job/verktygstabell.ts (104 → plats 6, Tools.tdx.bak 2026-05-21),
   * samma tabell som tvillingen: med 0 skulle M182 aldrig kvitteras (S000 kräver Platznummer ≠ 0, plc:71697).
   */
  private spindelplatz: number = SPINDEL_START.plats;
  private qm: Record<number, boolean> = {};
  // Fehler
  private readonly m40 = new Meldung();
  private readonly ton40 = new TON(3000);
  private readonly m41 = new Meldung();
  private readonly m43 = new Meldung();
  private readonly m44 = new Meldung();
  private readonly ton45 = new TON(5000);
  private readonly ton46 = new TON(5000);
  private readonly m47 = new Meldung();
  private readonly m48 = new Meldung();
  private readonly m50 = new Meldung();
  private readonly rtD = [new R_TRIG(), new R_TRIG(), new R_TRIG(), new R_TRIG()];

  constructor(m: MBuss) {
    const k = (nr: number) => () => this.qm[nr] === true;
    m.registrera(360, { station: '051', text: 'Werkzeugwechsler vor (kvitto på ändläge S601 + 100 ms)', kvittens: k(360) });
    m.registrera(361, { station: '051', text: 'Werkzeugwechsler zurück (kvitto på ändläge S602)', kvittens: k(361) });
    m.registrera(181, { station: '051', text: 'Teller zur CTM-Platz (Werkzeug holen)', kvittens: k(181) });
    m.registrera(182, { station: '051', text: 'Teller zum Ursprungsplatz des Spindelwerkzeugs (ablegen)', kvittens: k(182) });
    m.registrera(35, { station: '051', text: 'Werkzeugspanner öffnen (kvitto när entspannt)', kvittens: k(35) });
    m.registrera(36, { station: '051', text: 'Werkzeugspanner schliessen (kvitto efter WMODE)', kvittens: k(36) });
    m.registrera(65, { station: '051', text: 'Magazin referenzieren (kvitteras direkt, absolutkodad)', kvittens: k(65) });
    registreraOmFri(m, 255, { station: '051', text: 'Werkzeug aufräumen', kvittens: () => true });
    // M363 Abdeckung schliessen: dummykvitto i F_001_Baugruppenersatz (ingen FLEX5+, plc:60559)
    registreraOmFri(m, 363, { station: '051', text: 'WZW Abdeckung schliessen – dummykvitto', kvittens: () => true });
    // M06 fasta verktyg (BE1/BE2/BE2_2): ren bokföring, kvitto vid M06 (F_001_feste_Werkzeuge plc:62099-62198)
    registreraOmFri(m, 6, { station: '051', text: 'Werkzeugwechsel feste Werkzeuge (Buchführung)', kvittens: () => true });

    // GTYP_051_Automatik (F_051_Automatik plc:71697-71760)
    this.automatik = new Tillstandsmaskin<Styrkontext>({
      namn: '051 Werkzeugwechsler Teller',
      start: 'S000',
      tillstand: [
        {
          id: 'S000',
          steg: 'S000',
          text: 'Schrittkette aus',
          overgangar: [
            {
              till: 'S010',
              text: 'Sollpos ≠ 0, Platznummer ≠ 0, ingen Programmabbruch, start (M181/M182/knapp) och Alles_OK',
              nar: (c) => this.sollpos !== 0 && this.platz !== 0 && !prgAbort(c) && this.schrittketteStart(c),
            },
          ],
        },
        {
          id: 'S010',
          steg: 'S010',
          text: 'Weg berechnen',
          overgangar: [
            { till: 'S020', text: 'berechnet, inte på plats', nar: () => this.fb.istBerechnet && !this.fb.posErreicht },
            { till: 'S040', text: 'berechnet, redan på plats', nar: () => this.fb.istBerechnet && this.fb.posErreicht },
          ],
        },
        { id: 'S020', steg: 'S020', text: 'drehen', overgangar: [{ till: 'S030', text: 'VorPos erreicht och S6', nar: (c) => this.fb.vorPos && c.io.x(SIG_051.S6) }] },
        { id: 'S030', steg: 'S030', text: 'bremsen (15 s → 051/41)', overgangar: [{ till: 'S040', text: 'Pos_erreicht', nar: () => this.fb.posErreicht }] },
        {
          id: 'S040',
          steg: 'S040',
          text: 'Position erreicht',
          overgangar: [
            {
              till: 'S300',
              text: 'begäran släppt',
              nar: (c) => !c.m.aktiv(181) && !c.m.aktiv(182) && !delatX(c, 'GVX_051_Taster_Magazin_Positionieren', false) && !this.startPositionieren,
            },
          ],
        },
        {
          id: 'S300',
          steg: 'S300',
          text: 'Schrittkettenende',
          overgangar: [
            {
              till: 'S000',
              text: 'ingen start',
              nar: (c) => !this.schrittketteStart(c),
              vid: () => {
                this.sollpos = 0;
                this.platz = 0;
              },
            },
          ],
        },
      ],
    });
  }

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [this.automatik];
  }

  get tillstand(): S051Status {
    return {
      istpos: this.istpos,
      sollpos: this.sollpos,
      platz: this.platz,
      vorne: this.tellerVorne,
      hinten: this.hinten,
      links: this.outLinks,
      rechts: this.outRechts,
      clampRelease: this.clampRelease,
      spindelplatz: this.spindelplatz,
    };
  }

  private hinten = false;

  /** LX_Schrittkette_Start (plc:71678-71692). */
  private schrittketteStart(c: Styrkontext): boolean {
    const allesOk = l001(c).GX_001_Alles_OK || c.lage.allesOk;
    return (
      (c.m.aktiv(181) ||
        c.m.aktiv(182) ||
        delatX(c, 'GVX_051_Taster_Magazin_Positionieren', false) ||
        delatX(c, 'GVX_051_Beschickerplatz_Starten', false) ||
        this.startPositionieren ||
        this.referenzAnfahren) &&
      allesOk &&
      !this.tasterLinks(c) &&
      !this.tasterRechts(c)
    );
  }

  private tasterLinks(c: Styrkontext): boolean {
    return c.io.x(SIG_051.S12) || delatX(c, 'GVX_051_Taster_Magazin_Drehen_links', false); // PIQ_051 plc:106461
  }
  private tasterRechts(c: Styrkontext): boolean {
    return c.io.x(SIG_051.S13) || delatX(c, 'GVX_051_Taster_Magazin_Drehen_rechts', false);
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const g = l001(c);
    const kvitt = quittieren(c);
    const M = (n: number): boolean => c.m.aktiv(n);
    const allesOk = g.GX_001_Alles_OK || c.lage.allesOk;
    const prg = cncPrgLaeuft(c);
    const abort = prgAbort(c);
    const takt = io.x(SIG_051.S5);
    const brems = io.x(SIG_051.S6);
    const f54 = io.x(SIG_051.F54);
    const freigabe = allesOk || (this.tofTaster.kor(io.x(SIG_051.S12) || io.x(SIG_051.S13), c.nu) && !io.x(SIG_A341_SCHUTZTUER_GESCHLOSSEN)); // GX_051_WZW_Freigabe

    // ── F_051_Automatik (plc:71664-71796)
    if (this.ftHomed.kor(g.GX_250_AllAxisHomed) && this.startPositionieren) this.startPositionieren = false;
    this.automatik.scan(c, c.nu);
    const s30Klebt = this.tonSchritt30.kor(this.automatik.ar('S030'), c.nu);
    const sollZuGross = this.m43.q;
    const sollZuKlein = this.m44.q;
    if (sollZuGross || sollZuKlein || (!allesOk && !prg) || abort) this.automatik.aterstall(c.nu, 'Schrittkette Reset (plc:71780-71786)');
    const merker = !this.automatik.ar('S000'); // GX_051_Schrittkettenmerker
    const schritt1 = this.automatik.ar('S010');
    const schritt2 = this.automatik.ar('S020');

    // ── F_051_Fehler_Meldungen (plc:71950-72171) – räknas före Teller som i CMU_051
    const motorPa = this.outLinks || this.outRechts;
    const d = [SIG_051.S20, SIG_051.S21, SIG_051.S22, SIG_051.S23].map((s) => io.x(s));
    const dFlank = d.map((v, i) => this.rtD[i]!.kor(v)).some((x) => x);
    const t40 = this.ton40.kor(motorPa && !dFlank, c.nu);
    const sim = g.GX_001_Simulation;
    const fbFel = this.fb.fehlernummer;
    meddelande(c, '051/40', this.m40.kor((t40 || (fbFel & 1) !== 0) && f54 && !sim, kvitt));
    meddelande(c, '051/41', this.m41.kor(((fbFel & 2) !== 0 || s30Klebt) && f54 && !sim, kvitt));
    meddelande(c, '051/42', !f54);
    meddelande(c, '051/43', this.m43.kor(schritt1 && this.sollpos > 12, kvitt));
    meddelande(c, '051/44', this.m44.kor(schritt1 && this.sollpos < 1, kvitt));
    meddelande(c, '051/45', this.ton45.kor(this.outVor && !this.tellerVorne && c.lage.drivTill, c.nu));
    meddelande(c, '051/46', this.ton46.kor(this.outZurueck && !this.hinten && c.lage.drivTill, c.nu));
    meddelande(c, '051/47', this.m47.kor(this.tellerVorne && this.hinten, kvitt));
    meddelande(c, '051/48', this.m48.kor((fbFel & 4) !== 0 && f54 && !sim, kvitt));
    meddelande(c, '051/50', this.m50.kor((fbFel & 8) !== 0, kvitt));
    meddelande(c, '051/51', this.fuellenLaeuft);

    // ── F_051_Teller (plc:72340-72560)
    const rtBrems = this.rtBrems.kor(brems);
    const hand1 = this.tasterLinks(c) && !this.tasterRechts(c);
    const hand2 = !rtBrems || this.keineBremsung;
    this.manuellLinks = (hand1 || this.manuellLinks) && hand2 && freigabe && !merker;
    const hand3 = this.tasterRechts(c) && !this.tasterLinks(c);
    this.manuellRechts = (hand3 || this.manuellRechts) && hand2 && freigabe && !merker;
    this.referenzAnfahren = this.tofReferenz.kor(delatX(c, 'GVX_051_Taster_Magazin_Referenzfahren', false) || M(65), c.nu) && freigabe;
    if (this.referenzAnfahren) this.sollpos = 1;
    this.istpos = (d[0] ? 1 : 0) + (d[1] ? 2 : 0) + (d[2] ? 4 : 0) + (d[3] ? 8 : 0);
    if (schritt1) this.istposZwischen = this.istpos;
    if (this.startPositionieren || delatX(c, 'GVX_051_Taster_Magazin_Positionieren', false)) this.sollpos = this.platz;
    this.fb.kor({ ist: this.istpos, soll: this.sollpos, start: this.istposZwischen, takt, bremsung: brems, reset: !merker, rechts: this.outRechts, links: this.outLinks }, c.nu);
    const wzwDarf = delatX(c, 'GX_470_WZW_darf_vorfahren_oder_drehen', false);
    const hintenIn = io.x(SIG_051.S602);
    const tofUm = this.tofUmschalt.q;
    const merkerLinks = (schritt2 && this.fb.ll) || this.manuellLinks;
    const nyLinks = merkerLinks && (wzwDarf || hintenIn) && !this.outRechts && (this.outLinks || !tofUm) && freigabe;
    this.outLinks = nyLinks;
    const merkerRechts = (schritt2 && this.fb.rl) || this.manuellRechts;
    this.outRechts = merkerRechts && (wzwDarf || hintenIn) && !this.outLinks && (this.outRechts || !tofUm) && freigabe;
    this.tofUmschalt.kor(this.outLinks || this.outRechts, c.nu);
    if ((this.tasterLinks(c) || this.tasterRechts(c)) && (this.outLinks || this.outRechts) && brems) this.keineBremsung = true;
    if ((this.ftBrems.kor(brems) && !this.tasterLinks(c) && !this.tasterRechts(c)) || merker) this.keineBremsung = false;
    const k2 = (merker && !this.fb.vorPos) || (!merker && this.keineBremsung); // GX_051_OUT_Magazin_Position_nicht_erreicht

    // ── F_051_Teller_Vor_Zurueck (plc:72686-72947)
    this.vorZurueck(c, prg);

    // ── F_051_ToolChanger (plc:73195-73616, IL)
    this.toolChanger(c, M);

    // ── PIQ_051
    io.skriv(SIG_051.K1, this.outLinks);
    io.skriv(SIG_051.K11, this.outRechts);
    io.skriv(SIG_051.K2, k2);
    io.skriv(SIG_051.Y601, this.outVor);
    io.skriv(SIG_051.Y602, this.outZurueck);
    c.delat.set('X_051_IN_Werkzeugwechsler_ist_vorne', io.x(SIG_051.S601));
    c.delat.set('X_051_IN_Werkzeugwechsler_ist_hinten', hintenIn);
    c.delat.set('GD_051_Magazin_Istpos', this.istpos);
  }

  private vorZurueck(c: Styrkontext, prg: boolean): void {
    const io = c.io;
    const vorneIn = io.x(SIG_051.S601);
    const hintenIn = io.x(SIG_051.S602);
    const feedholdAktiv = l001(c).GX_001_Feedhold_aktiv;
    const freigabeY = ist01(io, 'Y1') > param('WZW_FREIGABE_Y') * 10;
    const freigabeVor = !feedholdAktiv && (freigabeY || this.tellerVorne);
    const spindelLaeuft = delatX(c, 'X_111_IN_Spindel_laeuft', false);
    const automatik = c.lage.automatik;
    this.merkerVor =
      ((delatX(c, 'GVX_051_Taster_Werkzeugwechsler_vor', false) && !automatik) || c.m.aktiv(360) || (this.merkerVor && prgGlobalRunning(c) && !this.merkerZurueck)) &&
      !spindelLaeuft;
    this.tellerVorne = this.tonVorne.kor(this.outVor && !this.outZurueck && vorneIn, c.nu);
    const wzwDarf = delatX(c, 'GX_470_WZW_darf_vorfahren_oder_drehen', false);
    const fuellVor = this.fuellenLaeuft && this.fuellzyklen % 2 === 1;
    const fuellZurueck = this.fuellenLaeuft && this.fuellzyklen % 2 === 0;
    this.outVor =
      ((this.merkerVor || vorneIn || this.solltVorneSein) &&
        wzwDarf &&
        !this.merkerZurueck &&
        !this.outZurueck &&
        (freigabeVor || this.solltVorneSein) &&
        !this.fuellenLaeuft) ||
      (fuellVor && freigabeVor);
    if (this.outVor && vorneIn) this.solltVorneSein = true;
    if (this.outZurueck || hintenIn) this.solltVorneSein = false;
    this.qm[360] = c.m.aktiv(360) && this.tellerVorne;
    // zurück
    this.hinten = hintenIn;
    const freigabeZurueck = !feedholdAktiv && (freigabeY || this.hinten);
    this.merkerZurueck = (delatX(c, 'GVX_051_Taster_Werkzeugwechsler_zurueck', false) && !automatik) || c.m.aktiv(361) || (this.merkerZurueck && !this.merkerVor && prg);
    this.outZurueck =
      ((this.merkerZurueck || hintenIn) && !this.merkerVor && !this.outVor && freigabeZurueck && !this.fuellenLaeuft) || (fuellZurueck && freigabeZurueck);
    this.qm[361] = c.m.aktiv(361) && this.hinten; // sedan 2015 på ändlägesgivaren
    // GX_051_Feedhold_vom_WZW (plc:72857-72867): skrivs aldrig till Typ_R → död hos Weinmann (avvikelse 051_FEEDHOLD)
    const feedholdVomWzw = this.merkerZurueck && !this.hinten && soll01(io, 'Y1') + 50 <= ist01(io, 'Y1');
    if (rattad('051_FEEDHOLD') && feedholdVomWzw) c.lage.feedhold.orsak.push('ALLA: 051 Feedhold vom WZW (Werkzeugwechsler fährt zurück)');
    // V.E 56 (plc:72872-72877)
    c.delat.set('VE.56', this.hinten ? 1 : 0);
    // Zylinder mit Druckluft füllen (plc:72885-72947)
    const ein11 = this.tonAusgaengeAus.q && (this.outZurueck || this.outVor);
    const ein12 = this.rtFuellTaster.kor(delatX(c, 'GVX_051_Taster_Teller_Zylinder_Fuellen', false));
    if ((ein11 || ein12) && !hintenIn && !vorneIn && !this.solltVorneSein && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN)) {
      this.fuellenLaeuft = true;
      this.fuellzyklen = 0;
    }
    this.tonAusgaengeAus.kor(!this.outZurueck && !this.outVor && !this.fuellenLaeuft, c.nu);
    // GT_051_Fuellzeit tvingas till 0 ms (avvikelse 051_FUELLZEIT)
    const fuellzeit = rattad('051_FUELLZEIT') ? param('WZW_FUELLZEIT_RATTAD_MS') : 0;
    const impuls = this.tonFuellImpuls.kor(this.fuellenLaeuft && !this.tonFuellImpuls.q, c.nu, fuellzeit);
    if (this.fuellenLaeuft) {
      if (impuls) this.fuellzyklen++;
      if (this.fuellzyklen >= param('WZW_FUELLZYKLEN')) this.fuellenLaeuft = false;
    }
  }

  private toolChanger(c: Styrkontext, M: (n: number) => boolean): void {
    const ctm = c.delat.get('CTM7') as { D_Mode?: number; D_PositionNr?: number } | undefined;
    const ctmData = ctm !== undefined && !M(36) ? ctm : undefined; // CTMData AND NOT M36 (plc:73252-73322)
    const toolIn = (ctmData?.D_Mode === 1 || M(255)) && ctmData !== undefined;
    const toolOut = ctmData?.D_Mode === 2;
    const io = c.io;
    const steuerspannung = io.x('QX_24V_A4_012_K358') && io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN); // GX_002_ControlVoltageOn
    // M65 (plc:73200-73221): Referenziert = TRUE → kvitteras direkt
    this.rtM65.kor(M(65));
    this.qm[65] = M(65);
    // M181 (plc:73330-73364)
    if (this.rtM181.kor(M(181) && toolIn) && steuerspannung) {
      this.startPositionieren = true;
      this.platz = ctm?.D_PositionNr ?? 0;
    }
    this.qm[181] = this.fb.posErreicht && M(181) && toolIn;
    if (this.qm[181]) this.startPositionieren = false;
    // M182 (plc:73368-73414)
    if (this.rtM182.kor((toolOut || toolIn) && M(182)) && steuerspannung) {
      this.startPositionieren = true;
      this.platz = this.spindelplatz;
    }
    this.qm[182] = (toolOut || toolIn) && this.fb.posErreicht && M(182);
    if (this.qm[182]) this.startPositionieren = false;
    // M35 / ClampRelease (plc:73440-73469)
    const manuellLoesen = delatX(c, 'GX_051_Werkzeug_manuell_loesen', false);
    if ((toolIn || toolOut) && M(35)) this.lxClamp = true;
    if (M(36) || manuellLoesen) this.lxClamp = false;
    this.clampRelease = (this.lxClamp || manuellLoesen) && steuerspannung;
    c.delat.set('GBAX_001_ClampRelease', this.clampRelease);
    const clampOpen = delatX(c, 'GBAX_001_ClampOpen', false);
    const clampClose = delatX(c, 'GBAX_001_ClampClose', false);
    const clampCloseTool = delatX(c, 'GBAX_001_ClampCloseTool', false);
    this.qm[35] = (toolIn || toolOut) && M(35) && clampOpen;
    // Spindelns verktygsdata (plc:73531-73603)
    if (this.rtM35.kor(M(35)) && toolIn) this.spindelplatz = ctm?.D_PositionNr ?? 0;
    // M36 (plc:73494-73525) – växelmoden från NC (V.E kanal 3 WMODE)
    const wmode = delatN(c, 'VE.K3.WMODE', 0);
    const ctm36 = ctm !== undefined; // under M36 läses CTM-data som innan
    const in36 = (ctm36 && ctm?.D_Mode === 1) || (ctm36 && ctm?.D_Mode === 2);
    const g = l001(c);
    const villkor36 =
      (wmode === 1 && clampClose) ||
      ((wmode === 2 || wmode === 3) && clampCloseTool) ||
      ((wmode === 2 || wmode === 3) && clampClose && g.GX_250_Start0Running) ||
      (wmode === 4 && clampCloseTool) ||
      delatX(c, 'GX_001_RPFRunning', false);
    this.qm[36] = in36 && M(36) && villkor36;
    if (this.ftM36.kor(M(36)) && ctm?.D_Mode === 2) this.spindelplatz = 0; // nollas vid fallande M36 AND ToolOUT
    if (M(255) && M(35)) this.spindelplatz = 0;
  }
}
