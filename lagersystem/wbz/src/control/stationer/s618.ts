/**
 * Modul 618 – automatisk tvärtransport (Vereinzelung): band, stoppbultar, svängspännare,
 * stöd och lyftskenor. Källa: 01 §3 (m618.md), PLC F_618_* (98509–101339), PIQ_618_*
 * (109725–109916).
 *
 * Tre stegkedjor som deklarativa tillståndsmaskiner med Weinmanns stegnummer:
 *   huvudkedjan (S000–S300), Balken umkanten (S000–S100) och Balken ausfördern (S000–S300).
 * Kedjorna sätter bara steget; aktuator-POU:erna läser steget (01 §3.3), precis som här.
 * Ordningen inom scanen följer CMU_618_5000_00 (59541–59551) + CMU_618_5012_01:
 *   Balken_umkanten, Band (läser förra scanens huvudsteg), Fehler_Meldungen, Schrittkette,
 *   Balken_ausfoerdern, Schwenkspanner, Schwinge, Stopper, Unterstuetzung, PIQ, Fehler_5012_01.
 * Lägesflaggorna (alle_oben/unten …) är TON på förra scanens ventilutgång (01 §3.4.1).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, TOF } from '../../core/iec.ts';
import { Tillstandsmaskin, type TillstandDef } from '../../core/tillstand.ts';
import type { MBuss } from '../mbuss.ts';
import { param } from '../../model/parametrar.ts';
import { Meldung, MerkerPar, l001, lasTal, lasX, parameterFix, sattX, vinter } from '../lagen.ts';
import { tillatet } from '../forreglingar.ts';
import { rattad } from '../avvikelser.ts';

export const S618 = {
  Q101_MOTORSCHUTZ_BAND: 'IX_24V_Q2_618_Q101',
  Q65_MOTORSCHUTZ_ZUFUHR: 'IX_24V_A4_618_Q65',
  KL104_0: 'IX_EKN_Q2_618_KL104_0',
  B511_LUECKE: 'IX_24V_Q2_618_B511',
  B512_STOPPER_BELEGT: 'IX_24V_Q2_618_B512',
  B513_ROLLGANG_BELEGT: 'IX_24V_Q2_618_B513',
  /** Lyftskenornas nedre givare 1–11 (S522–S526, S541–S546). */
  SCHWINGE_UNTEN: [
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
  ],
  K105_BAND_VOR: 'QX_24N_Q2_618_K105',
  K106_BAND_ZURUECK: 'QX_24N_Q2_618_K106',
  Y514_STOPPER_AUF: 'QX_24N_Q2_618_Y514',
  Y515_STOPPER_AB: 'QX_24N_Q2_618_Y515',
  Y521_SCHWINGE_AUF: 'QX_24N_Q2_618_Y521',
  Y522_SCHWINGE_AB: 'QX_24N_Q2_618_Y522',
  Y531_SCHWENK_AUF: 'QX_24N_Q2_618_Y531',
  Y532_SCHWENK_AB: 'QX_24N_Q2_618_Y532',
  Y533_DREHEN_VOR: 'QX_24N_Q2_618_Y533',
  Y534_DREHEN_ZURUECK: 'QX_24N_Q2_618_Y534',
  Y535_UNTERST_AUF: 'QX_24N_Q2_618_Y535',
  Y537_UNTERST_AB: 'QX_24N_Q2_618_Y537',
} as const;

/** Larmnycklar för lyftskenegivarna 1–11 (01 §3.5: 5–9, 10, 11, 19, 20, 54, 55). */
const SCHWINGE_LARM = ['618/5', '618/6', '618/7', '618/8', '618/9', '618/10', '618/11', '618/19', '618/20', '618/54', '618/55'];

parameterFix({ namn: 'S618_QUERTRANSPORT_EIN', fix: 'GEX_618_Automatischer_Quertransport_ein', standard: 1, enhet: '0/1', kalla: '01 §3.3.1, PLC 99890; softkey GD_001_Softkey_Betriebsart_Vereinzelung', text: 'Startvärde för softkeyn Vereinzelung (tvärtransport på)' });
parameterFix({ namn: 'S618_QUERTRANSPORT_SCHNELL', fix: 'GEX_618_Automatischer_Quertransport_schnell', standard: 0, enhet: '0/1', kalla: '01 §3.3.3, PLC 100419', text: 'S286 → S287 (snabb förberedelse) i stället för S300' });
parameterFix({ namn: 'S618_BAND_ZURUECK_LUECKE_MS', fix: 'GET_618_Band_zurueck_fuer_Balkenluecke', standard: 1500, enhet: 'ms', kalla: '01 §3.3.1, PLC 100066', text: 'Minsta backtid för lucka (max = +1500 ms)' });
parameterFix({ namn: 'S618_BANDVORLAUF_MAX_MS', fix: 'GET_618_Maximale_Bandvorlaufzeit_bis_zum_Stopper', standard: 10000, enhet: 'ms', kalla: '01 §3.3.1, PLC 100073', text: 'S110/S260: band fram max (tomt bord → 618/2)' });
parameterFix({ namn: 'S618_STOPPER_FREI_TOF_MS', fix: 'GET_618_Band_vor_bis_Stopper_frei_sind', standard: 200, enhet: 'ms', kalla: '01 §3.3.1, PLC 100081', text: 'S230: stopptastern fri så länge' });
parameterFix({ namn: 'S618_SCHWINGE_MAX_TRANSPORT_MS', fix: 'GET_618_Schwinge_maximale_Transportzeit', standard: 3000, enhet: 'ms', kalla: '01 §3.3.1, PLC 100070', text: 'S230/S240: band fram max till rullbanan' });
parameterFix({ namn: 'S618_LT_ANSCHLAG_MS', fix: 'GET_618_Lichttaster_am_Anschlag_verzoegert', standard: 300, enhet: 'ms', kalla: '01 §3.3.1, PLC 100076', text: 'Rullbanan belagd så länge (S240, BU S050)' });
parameterFix({ namn: 'S618_LT_STOPPER_MS', fix: 'GEX_618_Lichttaster_am_Stopper_verzoegert', standard: 2000, enhet: 'ms', kalla: '01 §3.3.1, PLC 100078', text: 'Stopptastern belagd så länge (S110/S260/S265)' });
parameterFix({ namn: 'S618_BESCHICKER_STOERUNG_MS', fix: 'GET_618_Beschicker_Stoerung', standard: 100000, enhet: 'ms', kalla: '01 §3.3.1, PLC 100064', text: 'S115-övervakning (option ej aktiv)' });
parameterFix({ namn: 'S618_STOPPER_UNTEN_1_MS', fix: 'GET_618_Stopper_unten_1', standard: 700, enhet: 'ms', kalla: '01 §3.4.3, PLC 101160', text: 'Stopp nere efter (normal)' });
parameterFix({ namn: 'S618_STOPPER_UNTEN_2_MS', fix: 'GET_618_Stopper_unten_2', standard: 2200, enhet: 'ms', kalla: '01 §3.4.3, PLC 101163', text: 'Stopp nere efter (vinterläge)' });
parameterFix({ namn: 'S618_STOPPER_OBEN_1_MS', fix: 'GET_618_Stopper_oben_1', standard: 700, enhet: 'ms', kalla: '01 §3.4.3, PLC 101161', text: 'Stopp uppe efter (normal)' });
parameterFix({ namn: 'S618_STOPPER_OBEN_2_MS', fix: 'GET_618_Stopper_oben_2', standard: 1200, enhet: 'ms', kalla: '01 §3.4.3, PLC 101164', text: 'Stopp uppe efter (vinterläge)' });
parameterFix({ namn: 'S618_UNTERST_OBEN_MS', fix: 'GET_618_Unterstuetzung_oben', standard: 800, enhet: 'ms', kalla: '01 §3.4.4, PLC 101296', text: 'Stödet uppe efter' });
parameterFix({ namn: 'S618_UNTERST_UNTEN_MS', fix: 'GET_618_Unterstuetzung_unten', standard: 800, enhet: 'ms', kalla: '01 §3.4.4, PLC 101300', text: 'Stödet nere efter' });
parameterFix({ namn: 'S618_SCHWENK_AUF_1_MS', fix: 'GET_618_Schwenkspanner_auf_1', standard: 1200, enhet: 'ms', kalla: '01 §3.4.6, PLC 100716', text: 'Svängspännare uppe efter (normal)' });
parameterFix({ namn: 'S618_SCHWENK_AUF_2_MS', fix: 'GET_618_Schwenkspanner_auf_2', standard: 2400, enhet: 'ms', kalla: '01 §3.4.6, PLC 100720', text: 'Svängspännare uppe efter (vinterläge)' });
parameterFix({ namn: 'S618_SCHWENK_AB_1_MS', fix: 'GET_618_Schwenkspanner_ab_1', standard: 2000, enhet: 'ms', kalla: '01 §3.4.6, PLC 100717', text: 'Svängspännare nere efter (normal)' });
parameterFix({ namn: 'S618_SCHWENK_AB_2_MS', fix: 'GET_618_Schwenkspanner_ab_2', standard: 3000, enhet: 'ms', kalla: '01 §3.4.6, PLC 100721', text: 'Svängspännare nere efter (vinterläge)' });
parameterFix({ namn: 'S618_SCHWENK_AUF_AKTIV_1_MS', standard: 200, enhet: 'ms', kalla: 'LET_618_Schwenkspanner_auf_aktiv (vinter = 1), 01 §3.4.6', text: 'Vridning tillbaka först så länge efter "upp" (normal)' });
parameterFix({ namn: 'S618_SCHWENK_AUF_AKTIV_2_MS', standard: 2300, enhet: 'ms', kalla: 'LET_618_Schwenkspanner_auf_aktiv (vinter = 2), 01 §3.4.6', text: 'Vridning tillbaka först så länge efter "upp" (vinterläge)' });
parameterFix({ namn: 'S618_DREHEN_VOR_MS', fix: 'GET_618_Schwenkspanner_drehen_vor', standard: 800, enhet: 'ms', kalla: '01 §3.4.6, PLC 100749', text: 'Vridning fram klar efter' });
parameterFix({ namn: 'S618_DREHEN_ZURUECK_MS', fix: 'GET_618_Schwenkspanner_drehen_zurueck', standard: 800, enhet: 'ms', kalla: '01 §3.4.6, PLC 100753', text: 'Vridning tillbaka klar efter' });
parameterFix({ namn: 'S618_SCHWINGE_OBEN_MS', standard: 400, enhet: 'ms', kalla: 'F_618_Schwinge 100965 (hårdkodat)', text: 'Lyftskenorna uppe efter (ingen givare)' });
parameterFix({ namn: 'S618_UMSCHALT_MS', standard: 1000, enhet: 'ms', kalla: 'F_618_Band TOF_Umschaltverzoegerung T#1s (99152–99155)', text: 'Bandets omkastningsspärr' });
parameterFix({ namn: 'S618_BAND_STEHT_MS', standard: 300, enhet: 'ms', kalla: 'F_618_Band GT_618_Zufuhrrollgang_Band_steht T#300ms (99038)', text: 'Bandet står efter' });
parameterFix({ namn: 'S618_RESET_FEHLER_MS', standard: 2000, enhet: 'ms', kalla: 'F_618_Schrittkette/Balken_umkanten LFB_TON_Reset t#2s (100025, 98723)', text: 'Kedjereset efter 610/618-fel' });
parameterFix({ namn: 'S618_BU_BAND_ZURUECK_MS', standard: 6000, enhet: 'ms', kalla: 'F_618_Balken_umkanten LFB_TON_Band_zurueck t#6s (98719)', text: 'Umkanten: bandet backar så länge' });
parameterFix({ namn: 'S618_AUSF_BAND_ZURUECK_MS', standard: 3000, enhet: 'ms', kalla: 'F_618_Balken_ausfoerdern t#3s (98582)', text: 'Ausfördern: bandet backar så länge' });
parameterFix({ namn: 'S618_ROLLGANG_ENTPRELL_MS', standard: 500, enhet: 'ms', kalla: 'PIQ_618_5000_00 109849–109850 ("entprellt 500ms")', text: 'Avstudsning av B513 till 610/NC' });
parameterFix({ namn: 'S618_RESERVE_BIT_10', fix: 'GEX_001_Reserve_Bit_10', standard: 0, enhet: '0/1', kalla: '01 §3.4.6, f2_x.fix', text: 'Entekra-variant utan stoppcylinder (av)' });
parameterFix({ namn: 'S618_BETRIEBSART_MESSE', fix: 'GED_001_Betriebsart_Messe', standard: 0, enhet: '0/1', kalla: '01 §3.6, f2_x.fix', text: 'Mässläge (Beschicker-störning undertrycks)' });

export function skapa618(m: MBuss): Styrningsdel {
  // Merker-par (01 §3.4.1)
  const stopper = new MerkerPar(); // a = auf, b = ab
  const unterst = new MerkerPar();
  const schwenk = new MerkerPar();
  const dreh = new MerkerPar(); // a = vor, b = zurück
  let mSchwingeAuf = false;
  let mSchwingeAb = false;
  // Lägesflaggor (beräknas i aktuatordelen, används av kedjorna nästa scan)
  const f = {
    stopperOben: false,
    stopperUnten: false,
    unterstOben: false,
    unterstUnten: false,
    schwingeOben: false,
    schwingeUnten: false,
    schwenkOben: false,
    schwenkUnten: false,
    gedrehtVor: false,
    gedrehtZurueck: false,
    schwenkAufAktiv: false,
  };
  const tStopperOben = new TON(1200);
  const tStopperUnten = new TON(2200);
  const tUnterstOben = new TON(800);
  const tUnterstUnten = new TON(800);
  const tSchwingeOben = new TON(400);
  const tSchwenkOben = new TON(2400);
  const tSchwenkUnten = new TON(3000);
  const tGedrehtVor = new TON(800);
  const tGedrehtZurueck = new TON(800);
  const tSchwenkAufAktiv = new TON(2300);
  // Band
  const tofUmschalt = new TOF(1000);
  const tBandSteht = new TON(300);
  // Huvudkedjans timrar (100064–100084)
  const tBeschicker = new TON(100000);
  const tMinZurueck = new TON(1500);
  const tMaxZurueck = new TON(3000);
  const tMaxSchwinge = new TON(3000);
  const tMaxVorlauf = new TON(10000);
  const tLtAnschlag = new TON(300);
  const tLtStopper = new TON(2000);
  const tofStopperFrei = new TOF(200);
  const tofLuecke = new TOF(200);
  const tReset = new TON(2000);
  const tResetBu = new TON(2000);
  const tBuBandZurueck = new TON(6000);
  const tBuLtAnschlag = new TON(300);
  const tAusfBand = new TON(3000);
  const tRollgangEntprell = new TON(500);
  // Flaggor (01 §3.9)
  let lxReset = false;
  let lxResetBu = false;
  let lxM429Speichern = false;
  let einfNachGnd = false;
  let schonVereinzelt = false;
  let keinHolz = false;
  let ueberspringen = false;
  let lueckeAngefahren = false;
  let nachUmkanten = false;
  let grundFahren = false;
  let autoZufuhrAus = false;
  let einfoerdern = false;
  let freigabeEinf = false;
  let quertransportEin = true;
  let stoerungLeer = false;
  let stoerungKeineLuecke = false;
  let stoerungRollgang = false;
  let stoerungBeschicker = false;
  let qm470 = false;
  let fel618 = false;
  const qm = new Map<number, boolean>();
  // Meddelanden (F_618_Fehler_Meldungen_5000_00 / 5012_01)
  const m1 = new Meldung('618/1', 'niva');
  const m2 = new Meldung('618/2', 'niva');
  const m4 = new Meldung('618/4', 'niva');
  const mSchwinge = SCHWINGE_LARM.map((k) => new Meldung(k, 'tonMedHall', 5000));
  const m12 = new Meldung('618/12', 'niva');
  const m13 = new Meldung('618/13', 'niva');
  const m14 = new Meldung('618/14', 'tonSedanHall', 3000);
  const m15 = new Meldung('618/15', 'tonMedHall', 3000);
  const m16 = new Meldung('618/16', 'ton', 500);
  let forstaScan = true;

  const S = (id: string, text: string, overgangar: TillstandDef<Styrkontext>['overgangar']): TillstandDef<Styrkontext> => ({ id, steg: id, text, overgangar });
  const vidS000 = () => {
    nachUmkanten = false; // första IF:en i S000 nollar flaggan även när en senare gren skriver över steget
  };

  // ── Huvudkedjan (F_618_Schrittkette_5000_00, 100104–100476) ──
  const k = new Tillstandsmaskin<Styrkontext>({
    namn: '618 Balken einfördern',
    start: 'S000',
    tillstand: [
      S('S000', 'Schrittkette aus (manuella bandknappar tillåtna)', [
        { till: 'S010', text: 'Grundstellung fahren (M428 …)', nar: () => !lxReset && grundFahren, vid: () => { vidS000(); einfNachGnd = true; } },
        { till: 'S100', text: 'einfördern, efter grundläge', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf && einfNachGnd, vid: () => { vidS000(); schonVereinzelt = false; } },
        { till: 'S100', text: 'einfördern, B512 belagd, kein Holz', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf && c.io.x(S618.B512_STOPPER_BELEGT) && keinHolz, vid: () => { vidS000(); keinHolz = false; } },
        { till: 'S120', text: 'einfördern, B512, spännare vriden tillbaka', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf && c.io.x(S618.B512_STOPPER_BELEGT) && !lueckeAngefahren && dreh.b, vid: vidS000 },
        { till: 'S160', text: 'einfördern, B512, balk redan spänd', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf && c.io.x(S618.B512_STOPPER_BELEGT) && !lueckeAngefahren, vid: vidS000 },
        { till: 'S170', text: 'einfördern, B512, lucka redan körd', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf && c.io.x(S618.B512_STOPPER_BELEGT), vid: vidS000 },
        { till: 'S100', text: 'einfördern, stoppet tomt', nar: (c) => !lxReset && einfoerdern && !c.io.x(S618.B513_ROLLGANG_BELEGT) && freigabeEinf, vid: vidS000 },
        { till: 'S250', text: 'einfördern, rullbanan belagd', nar: () => !lxReset && einfoerdern, vid: vidS000 },
        { till: 'S299', text: 'automatisk tillförsel av', nar: () => !lxReset && autoZufuhrAus, vid: vidS000 },
        { till: 'S100', text: 'balk efter Umkanten', nar: () => !lxReset && nachUmkanten, vid: () => (nachUmkanten = false) },
      ]),
      S('S010', 'Stopper auf; Unterstützung ab; Schwinge ab; Schwenkspanner auf, drehen zurück', [
        { till: 'S020', text: 'stopp uppe, vriden tillbaka, stöd nere, skenor nere', nar: () => f.stopperOben && f.gedrehtZurueck && f.unterstUnten && f.schwingeUnten },
      ]),
      S('S020', 'Unterstützung ab; Schwenkspanner ab', [{ till: 'S030', text: 'stöd nere, spännare nere', nar: () => f.unterstUnten && f.schwenkUnten }]),
      S('S030', 'Schwenkspanner drehen zurück', [{ till: 'S040', text: 'vriden tillbaka', nar: () => f.gedrehtZurueck }]),
      S('S040', 'Schwenkspanner ab', [
        { till: 'S041', text: 'spännare nere, grundläge körs', nar: () => f.schwenkUnten && grundFahren },
        { till: 'S050', text: 'spännare nere', nar: () => f.schwenkUnten },
      ]),
      S('S041', 'Schwenkspanner auf; Stopper ab; Unterstützung auf', [{ till: 'S042', text: 'spännare uppe, stopp nere', nar: () => f.schwenkOben && f.stopperUnten }]),
      S('S042', 'Schwenkspanner drehen vor', [{ till: 'S043', text: 'vriden fram', nar: () => f.gedrehtVor }]),
      S('S043', 'Schwenkspanner drehen zurück (efter auf_aktiv)', [{ till: 'S044', text: 'vriden tillbaka', nar: () => f.gedrehtZurueck }]),
      S('S044', 'Stopper auf; Unterstützung ab; Schwenkspanner ab; Band zurück', [
        {
          till: 'S050',
          text: 'stopp uppe och spännare nere',
          nar: () => {
            const r10 = param('S618_RESERVE_BIT_10') === 1;
            return (f.schwenkOben && f.stopperOben && r10) || (f.schwenkUnten && f.stopperOben && !r10);
          },
        },
      ]),
      S('S050', 'Schwinge ab', [
        { till: 'S100', text: 'einfördern (nås aldrig, 01 §3.3.1)', nar: () => f.schwingeUnten && einfoerdern },
        { till: 'S300', text: 'skenor nere, tvärtransport på', nar: () => f.schwingeUnten && quertransportEin },
        { till: 'S299', text: 'skenor nere, tvärtransport av', nar: () => f.schwingeUnten },
      ]),
      S('S100', 'Schrittkette gestartet: Stopper auf; Unterstützung ab; Schwenkspanner auf', [
        { till: 'S110', text: 'stopp uppe', nar: () => f.stopperOben, vid: () => (einfNachGnd = false) },
      ]),
      S('S110', 'Band vor bis Stopper belegt (+ drehen vor om spännare uppe)', [
        { till: 'S120', text: 'B512 belagd 2 s', nar: () => tLtStopper.q },
        { till: 'S300', text: '10 s utan B512 → Quertransport leer (618/2)', nar: () => tMaxVorlauf.q, vid: () => (stoerungLeer = true) },
      ]),
      S('S115', 'warten bis Portal abgelegt hat (Beschicker, ej aktiv)', [
        { till: 'S100', text: 'Platz an Stopper och M278, eller Quittieren och M278', nar: (c) => (c.io.x(S618.B512_STOPPER_BELEGT) && c.m.aktiv(278)) || (l001(c).GX_001_Taste_Stoerung_Quittieren && c.m.aktiv(278)) },
        { till: 'S300', text: 'Beschicker 100 s i mässläge', nar: () => tBeschicker.q && param('S618_BETRIEBSART_MESSE') === 1 },
      ]),
      S('S120', 'Schwenkspanner auf', [{ till: 'S140', text: 'spännare uppe', nar: () => f.schwenkOben }]),
      S('S140', 'Schwenkspanner drehen vor', [{ till: 'S150', text: 'vriden fram', nar: () => f.gedrehtVor }]),
      S('S150', 'Schwenkspanner ab (spänna)', [{ till: 'S155', text: 'spännare nere', nar: () => f.schwenkUnten }]),
      S('S155', 'Unterstützung auf', [{ till: 'S160', text: 'stöd uppe', nar: () => f.unterstOben }]),
      S('S160', 'Band zurück bis Lücke vorhanden; Unterstützung auf', [
        { till: 'S165', text: 'min 1,5 s och luckan fri (TOF 200 ms)', nar: () => tMinZurueck.q && !tofLuecke.q },
        { till: 'S300', text: '3 s utan lucka → Lückenüberwachung (618/12)', nar: () => tMaxZurueck.q, vid: () => (stoerungKeineLuecke = true) },
      ]),
      S('S165', 'warte bis Band steht', [{ till: 'S170', text: 'bandet står 300 ms', nar: () => tBandSteht.q }]),
      S('S170', 'Schwinge auf; Unterstützung ab; Schwenkspanner auf/drehen zurück; Anschlagleisten 610 auf', [
        {
          till: 'S190',
          text: 'spännare uppe (eller lucka körd), skenor uppe, 610-listerna uppe',
          nar: (c) => (f.schwenkOben || lueckeAngefahren) && f.schwingeOben && lasX(c, 'X_610_Anschlagleiste_oben') && lasX(c, 'X_610_Anschlagleiste_vorn_oben'),
        },
      ]),
      S('S190', 'Schwenkspanner, Stopper, Unterstützung ab', [
        { till: 'S230', text: 'allt nere, vriden tillbaka', nar: () => f.schwenkUnten && f.unterstUnten && f.stopperUnten && f.gedrehtZurueck },
      ]),
      S('S230', 'Band vor bis Stopper frei sind', [
        { till: 'S240', text: 'stopptastern fri ≥ 200 ms', nar: () => !tofStopperFrei.q },
        { till: 'S300', text: '3 s → rullbanan beläggs inte (618/15)', nar: () => tMaxSchwinge.q, vid: () => (stoerungRollgang = true) },
      ]),
      S('S240', 'Band vor bis Balken auf Rollgang; Stopper auf; Schwenkspanner auf', [
        { till: 'S250', text: 'stopp uppe och B513 300 ms', nar: () => f.stopperOben && tLtAnschlag.q, vid: () => (schonVereinzelt = false) },
        { till: 'S300', text: 'stopp uppe och 3 s → rullbanan beläggs inte (618/15)', nar: () => f.stopperOben && tMaxSchwinge.q, vid: () => (stoerungRollgang = true) },
      ]),
      S('S250', 'Schwinge ab; Band vor; 610: Schwingen ab / Anschlagleisten ab', [
        { till: 'S300', text: 'balken var redan avskild', nar: () => schonVereinzelt },
        {
          till: 'S260',
          text: 'skenor nere och 610-listen nere',
          nar: (c) => f.schwingeUnten && lasX(c, 'X_610_Anschlagleiste_unten'),
          vid: () => {
            ueberspringen = true;
            einfNachGnd = false;
          },
        },
      ]),
      S('S260', 'Band vor (nästa balk till stoppet)', [{ till: 'S265', text: 'B512 2 s eller 10 s', nar: () => tLtStopper.q || tMaxVorlauf.q }]),
      S('S265', 'Bandbelegung prüfen', [
        { till: 'S270', text: 'B512 belagd 2 s', nar: () => tLtStopper.q },
        { till: 'S300', text: 'inget virke', nar: () => true, vid: () => (keinHolz = true) },
      ]),
      S('S270', 'Schwenkspanner auf', [{ till: 'S280', text: 'spännare uppe', nar: () => f.schwenkOben }]),
      S('S280', 'Schwenkspanner drehen vor', [{ till: 'S285', text: 'vriden fram', nar: () => f.gedrehtVor }]),
      S('S285', 'Schwenkspanner ab', [{ till: 'S286', text: 'spännare nere', nar: () => f.schwenkUnten }]),
      S('S286', 'Unterstützung auf', [
        { till: 'S287', text: 'stöd uppe, snabb tvärtransport', nar: () => f.unterstOben && param('S618_QUERTRANSPORT_SCHNELL') === 1 },
        { till: 'S300', text: 'stöd uppe', nar: () => f.unterstOben },
      ]),
      S('S287', 'Band zurück bis Lücke vorhanden (snabbläge)', [
        { till: 'S288', text: 'min 1,5 s och luckan fri', nar: (c) => (tMinZurueck.q && !tofLuecke.q) || l001(c).GX_001_Simulation },
        { till: 'S300', text: '3 s utan lucka (618/12)', nar: () => tMaxZurueck.q, vid: () => (stoerungKeineLuecke = true) },
      ]),
      S('S288', 'warte bis Band steht', [{ till: 'S289', text: 'bandet står 300 ms', nar: () => tBandSteht.q }]),
      S('S289', 'Schwenkspanner auf; Unterstützung ab', [{ till: 'S290', text: 'uppe, stöd nere, vriden tillbaka', nar: () => f.schwenkOben && f.unterstUnten && f.gedrehtZurueck }]),
      S('S290', 'Schwenkspanner ab', [
        {
          till: 'S300',
          text: 'spännare nere',
          nar: () => f.schwenkUnten,
          vid: () => {
            lueckeAngefahren = true;
            schonVereinzelt = true;
            keinHolz = false;
          },
        },
      ]),
      S('S299', 'Stopper ab (tvärtransport av)', [{ till: 'S300', text: 'stopp nere', nar: () => f.stopperUnten }]),
      S('S300', 'Schrittkettenende', [{ till: 'S000', text: 'inget einfördern/grundläge', nar: () => !einfoerdern && !grundFahren, vid: () => (ueberspringen = false) }]),
    ],
  });

  // ── Balken umkanten (F_618_Balken_umkanten_5000_00, 98752–98811) ──
  const bu = new Tillstandsmaskin<Styrkontext>({
    namn: '618 Balken umkanten',
    start: 'S000',
    tillstand: [
      S('S000', 'BU Schrittkette aus', [{ till: 'S010', text: 'M472 och tvärtransport på', nar: (c) => !lxResetBu && c.m.aktiv(472) && quertransportEin }]),
      S('S010', 'Anhebeschienen auf; Stopper ab; Schwenkspanner auf, drehen zurück; Unterstützung ab', [
        { till: 'S015', text: 'skenor uppe, stopp nere, spännare uppe och tillbaka, stöd nere', nar: () => f.schwingeOben && f.stopperUnten && f.schwenkOben && f.gedrehtZurueck && f.unterstUnten },
      ]),
      S('S015', 'Schwenkspanner ab; "Abräumen" (618/16) efter 500 ms', [{ till: 'S020', text: 'Zyklus Start (flank)', nar: (c) => l001(c).GX_001_Zyklus_start_VK }]),
      S('S020', 'Band zurück 6 s', [{ till: 'S030', text: '6 s', nar: () => tBuBandZurueck.q }]),
      S('S030', 'Vereinzelung GND: Stopper auf; 610-listerna upp; QM472', [
        { till: 'S040', text: 'stopp uppe och 610-listerna uppe', nar: (c) => f.stopperOben && lasX(c, 'X_610_Anschlagleiste_oben') && lasX(c, 'X_610_Anschlagleiste_vorn_oben') },
      ]),
      S('S040', 'Taste Zyklus Start warten', [
        {
          till: 'S050',
          text: 'QM277 eller Zyklus Start',
          nar: (c) => (c.m.aktiv(277) && l001(c).GX_001_Zyklus_start_VK) || c.m.kvitterad(277) || (l001(c).GX_001_Taste_Zyklus_start && !tBuBandZurueck.q),
          vid: () => (nachUmkanten = true),
        },
      ]),
      S('S050', 'Balken eingefördert', [{ till: 'S100', text: 'B513 300 ms', nar: (c) => c.io.x(S618.B513_ROLLGANG_BELEGT) && tBuLtAnschlag.q }]),
      S('S100', 'BU Schrittkettenende', [{ till: 'S000', text: 'direkt', nar: () => true }]),
      S('S060', 'Stopper auf, Schienen ab (nås aldrig)', []),
    ],
  });

  // ── Balken ausfördern (F_618_Balken_ausfoerdern_5000_00, 98585–98638) ──
  let ausfBegaran = false;
  const ausf = new Tillstandsmaskin<Styrkontext>({
    namn: '618 Balken ausfördern',
    start: 'S000',
    tillstand: [
      S('S000', 'aus', [{ till: 'S010', text: 'Taste Balken ausfördern (Hand)', nar: () => ausfBegaran }]),
      S('S010', 'Einheiten ab', [{ till: 'S020', text: 'skenor, stopp och stöd nere', nar: () => f.schwingeUnten && f.stopperUnten && f.unterstUnten }]),
      S('S020', 'Schwingen auf', [{ till: 'S030', text: 'skenor uppe', nar: () => f.schwingeOben }]),
      S('S030', 'Band zurück 3 s', [{ till: 'S040', text: '3 s', nar: () => tAusfBand.q }]),
      S('S040', 'Schwingen ab, Stopper auf', [{ till: 'S300', text: 'skenor nere och stopp uppe', nar: () => f.schwingeUnten && f.stopperOben }]),
      S('S300', 'Ende', [{ till: 'S000', text: 'knappen igen', nar: () => ausfBegaran }]),
    ],
  });

  const reg = (nr: number, text: string) => m.registrera(nr, { station: '618', text, kvittens: () => qm.get(nr) === true });
  reg(428, 'Grundstellung fahren: 618 i grundläge OR kedja = S300 – 99951');
  reg(429, 'Balken anfordern: direkt, utförs senare (LX_M429_Speichern) – 99959');
  reg(470, 'Freigabe Zufuhrgreifer: skenor nere; skrivs bara i S000/efter S250 – 99933–99937');
  reg(471, 'Anhebeschienen ab: alla skenor nere – 101013');
  reg(472, 'Umkanten starten: BU-kedjan i S030 (eller tvärtransport av) – 98815');
  reg(474, 'Warten bis Balken wieder eingefördert: B513 (rå) – 98821–98823');

  return {
    namn: '618',
    maskiner: () => [k, bu, ausf],
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const hand = g.GX_001_Hand;
      const quitt = g.GX_001_Taste_Stoerung_Quittieren;
      const b511 = io.x(S618.B511_LUECKE);
      const b512 = io.x(S618.B512_STOPPER_BELEGT);
      const b513 = io.x(S618.B513_ROLLGANG_BELEGT);
      const bandVorF = io.x(S618.K105_BAND_VOR);
      const bandZurF = io.x(S618.K106_BAND_ZURUECK);
      const schwingeAufF = io.x(S618.Y521_SCHWINGE_AUF);
      const schwingeAbF = io.x(S618.Y522_SCHWINGE_AB);
      const fel610 = lasX(c, 'GX_610_Fehler');
      qm.clear();
      if (forstaScan) {
        // 618/16 "Abräumen" är Warnung (kategori 4) med powerControl_V2 (99480–99488) men ingår i
        // GX_618_Fehler. 618/2 är Fehler men ingår INTE i GX_618_Fehler (99504) → fäller inte Automatik.
        c.larm.definiera({ ...c.larm.definition('618/2'), kategori: 'varning' });
        forstaScan = false;
      }

      // ── Balken umkanten ──
      tBuBandZurueck.kor(bu.ar('S020'), nu, param('S618_BU_BAND_ZURUECK_MS'));
      tResetBu.kor(fel610 || fel618, nu, param('S618_RESET_FEHLER_MS'));
      if ((tResetBu.q || (!g.GX_001_CNC_PRG_laeuft && !g.GX_001_Zyklus_stop && !fel618)) && !m16.q) {
        bu.aterstall(nu, 'reset (fel/stopp)');
        lxResetBu = true;
      } else lxResetBu = false;
      if (g.GX_001_Programmabbruch) bu.aterstall(nu, 'programavbrott');
      tBuLtAnschlag.kor(b513, nu, param('S618_LT_ANSCHLAG_MS'));
      bu.scan(c, nu);
      qm.set(472, c.m.aktiv(472) && (bu.ar('S030') || !quertransportEin));
      qm.set(474, c.m.aktiv(474) && b513);
      sattX(c, 'X_618_BU_Schritt_Vereinzelung_GND', bu.ar('S030'));
      sattX(c, 'X_618_BU_Balken_umkanten', bu.ar('S010'));
      sattX(c, 'X_618_Ist_in_Umkant_Fahrt', c.m.aktiv(472));

      // ── Band (99030–99160) – läser huvudkedjans steg från förra scanen ──
      tBandSteht.kor(!bandVorF && !bandZurF, nu, param('S618_BAND_STEHT_MS'));
      const stopRollgang = !f.schwingeUnten && b513;
      const handknapp = tillatet(c, 'BANDKNAPP_618');
      const handVor = (lasX(c, 'GVX_618_Taste_Band_vor') || lasTal(c, 'GD_001_Softkey_Band_vor') !== 0 || lasX(c, 'GVX_618_Fuss_Taste_Band_vor')) && !stopRollgang && handknapp;
      const bandVor =
        (handVor || (k.ar('S110') && !m2.q) || k.ar('S230', 'S240', 'S250', 'S260')) && !bandZurF && (bandVorF || !tofUmschalt.q);
      const handZur = (lasX(c, 'GVX_618_Taste_Band_zurueck') || lasX(c, 'GVX_618_Fuss_Taste_Band_zurueck') || lasTal(c, 'GD_001_Softkey_Band_zurueck') !== 0) && handknapp;
      const bandZur = (handZur || k.ar('S044', 'S160', 'S287') || bu.ar('S020') || ausf.ar('S030')) && !bandVor && (bandZurF || !tofUmschalt.q);
      tofUmschalt.kor(bandVor || bandZur, nu, param('S618_UMSCHALT_MS'));

      // ── Fehler_Meldungen_5000_00 (99300–99540) ──
      const f1 = m1.kor(c, !io.x(S618.Q101_MOTORSCHUTZ_BAND) && g.GX_001_Steuerung_ist_ein);
      m2.kor(c, stoerungLeer);
      const f4 = m4.kor(c, stoerungBeschicker);
      let fSchwinge = false;
      S618.SCHWINGE_UNTEN.forEach((sig, i) => {
        if (i >= 5) return; // 6–11 i Fehler_Meldungen_5012_01 nedan
        const s = io.x(sig);
        fSchwinge = mSchwinge[i]!.kor(c, (schwingeAbF && !s) || (schwingeAufF && s)) || fSchwinge;
      });
      const f12 = m12.kor(c, stoerungKeineLuecke);
      const f13 = m13.kor(c, !io.x(S618.Q65_MOTORSCHUTZ_ZUFUHR) && g.GX_001_Steuerung_ist_ein);
      const f14 = m14.kor(c, !io.x(S618.KL104_0) && g.GX_001_Antrieb_einschalten_verzoegert);
      const f15 = m15.kor(c, stoerungRollgang);
      const f16 = m16.kor(c, bu.ar('S015'));
      const fSchwinge6_11 = mSchwinge.slice(5).some((x) => x.q);
      fel618 = f1 || f4 || fSchwinge || fSchwinge6_11 || f12 || f13 || f14 || f15 || f16;

      // ── Schrittkette, förberäkningar (99887–100100) ──
      const softkey = c.delat.has('GD_001_Softkey_Betriebsart_Vereinzelung')
        ? lasTal(c, 'GD_001_Softkey_Betriebsart_Vereinzelung')
        : param('S618_QUERTRANSPORT_EIN');
      quertransportEin = softkey === 1;
      const grundstellung = f.stopperOben && f.schwingeUnten && f.schwenkUnten && f.gedrehtZurueck && f.unterstUnten;
      const grundstellungAus = f.stopperUnten && f.schwingeUnten && f.schwenkUnten && f.gedrehtZurueck && f.unterstUnten;
      // QM470 (99933–99937): Weinmann skriver bara i S000 eller med Vereinzeln_Ueberspringen
      if (k.ar('S000') || ueberspringen) qm470 = c.m.aktiv(470) && f.schwingeUnten;
      else if (rattad('QM470_BEHALLER')) qm470 = false;
      grundFahren =
        c.m.aktiv(428) || (!quertransportEin && !grundstellungAus && g.GX_250_AllAxisHomed) || (grundFahren && !k.ar('S000') && !k.ar('S300'));
      autoZufuhrAus = !quertransportEin && grundstellung && g.GX_250_AllAxisHomed;
      qm.set(428, c.m.aktiv(428) && (grundstellung || k.ar('S300')));
      qm.set(429, c.m.aktiv(429));
      freigabeEinf = tillatet(c, 'MATA_IN_618');
      if ((c.m.aktiv(429) && g.GX_001_Automatik) || (lasX(c, 'GX_618_IN_Taster_vereinzeln_Starten') && !g.GX_001_CNC_PRG_laeuft)) lxM429Speichern = true;
      if ((k.ar('S300') && b513) || !g.GX_001_CNC_PRG_laeuft) lxM429Speichern = false;
      einfoerdern =
        (c.m.aktiv(429) ||
          lxM429Speichern ||
          lasX(c, 'X_618_Merker_Zufuhr_Balken_einfoerdern') ||
          ((lasX(c, 'GVX_618_Taste_1x_Balken_einfoerdern') || lasTal(c, 'GD_001_Softkey_Bauteil_einfoerdern') !== 0) && hand) ||
          (einfoerdern && !k.ar('S000') && !k.ar('S300') && !lxReset)) &&
        quertransportEin &&
        freigabeEinf &&
        k.ar('S000');
      tReset.kor((fel610 || fel618) && !stoerungBeschicker, nu, param('S618_RESET_FEHLER_MS'));
      if (g.GX_001_Programmabbruch || tReset.q || (!g.GX_001_CNC_PRG_laeuft && !g.GX_001_Zyklus_stop)) {
        k.aterstall(nu, 'reset (avbrott/fel/stopp)');
        lxM429Speichern = false;
        lxReset = true;
        keinHolz = false;
      } else lxReset = false;
      if (quitt) {
        stoerungLeer = false;
        stoerungKeineLuecke = false;
        stoerungRollgang = false;
      }
      tBeschicker.kor(k.ar('S115') && !quitt, nu, param('S618_BESCHICKER_STOERUNG_MS'));
      tMinZurueck.kor(bandZur, nu, param('S618_BAND_ZURUECK_LUECKE_MS'));
      tMaxZurueck.kor(bandZur, nu, param('S618_BAND_ZURUECK_LUECKE_MS') + 1500);
      tMaxSchwinge.kor(bandVor, nu, param('S618_SCHWINGE_MAX_TRANSPORT_MS'));
      tMaxVorlauf.kor(bandVor, nu, param('S618_BANDVORLAUF_MAX_MS'));
      tLtAnschlag.kor(b513, nu, param('S618_LT_ANSCHLAG_MS'));
      tLtStopper.kor(b512, nu, param('S618_LT_STOPPER_MS'));
      tofStopperFrei.kor(b512, nu, param('S618_STOPPER_FREI_TOF_MS'));
      tofLuecke.kor(b511, nu);
      stoerungBeschicker = tBeschicker.q && param('S618_BETRIEBSART_MESSE') !== 1;
      if (b511 || bandVor || bandZur) lueckeAngefahren = false;
      k.scan(c, nu);
      sattX(c, 'X_618_Schritt_Stopper_auf', k.ar('S010', 'S170'));
      sattX(c, 'X_618_Anschlagleisten_auf', k.ar('S170'));
      sattX(c, 'X_618_Anschlagleisten_ab', k.ar('S250') && f.schwingeUnten);
      sattX(c, 'X_618_Schwingen_ab', k.ar('S250'));
      sattX(c, 'X_618_Ist_in_GND_Fahrt', grundFahren);
      sattX(c, 'X_618_Schrittkette_aktiv', !k.ar('S000'));
      qm.set(470, c.m.aktiv(470) && qm470);

      // ── Balken ausfördern (98585–98638) ──
      ausfBegaran = (lasX(c, 'GX_001_Dauertest_Balken_austransportieren') || lasX(c, 'GVX_618_Taste_Balken_ausfoerdern')) && hand;
      if (!g.GX_001_Taste_Zyklus_stop) ausf.aterstall(nu, 'Zyklus Stopp');
      tAusfBand.kor(ausf.ar('S030'), nu, param('S618_AUSF_BAND_ZURUECK_MS'));
      ausf.scan(c, nu);

      // ── Schwenkspanner (100617–100850) ──
      const vin = vinter();
      f.schwenkOben = tSchwenkOben.kor(schwenk.utA, nu, vin ? param('S618_SCHWENK_AUF_2_MS') : param('S618_SCHWENK_AUF_1_MS'));
      f.schwenkUnten = tSchwenkUnten.kor(schwenk.utB, nu, vin ? param('S618_SCHWENK_AB_2_MS') : param('S618_SCHWENK_AB_1_MS'));
      f.gedrehtVor = tGedrehtVor.kor(dreh.utA, nu, param('S618_DREHEN_VOR_MS'));
      f.gedrehtZurueck = tGedrehtZurueck.kor(dreh.utB, nu, param('S618_DREHEN_ZURUECK_MS'));
      f.schwenkAufAktiv = tSchwenkAufAktiv.kor(schwenk.utA, nu, vin ? param('S618_SCHWENK_AUF_AKTIV_2_MS') : param('S618_SCHWENK_AUF_AKTIV_1_MS'));
      const r10 = param('S618_RESERVE_BIT_10') === 1;
      const taste = (n: string) => lasX(c, `GVX_618_Taste_${n}`) && hand;
      schwenk.kor(
        taste('Schwenkspanner_auf') ||
          (bu.ar('S030', 'S060') && r10) ||
          k.ar('S010', 'S041', 'S100', 'S120', 'S240', 'S270') ||
          (k.ar('S170') && f.unterstUnten && !lueckeAngefahren) ||
          (k.ar('S289') && f.unterstUnten) ||
          bu.ar('S010'),
        taste('Schwenkspanner_ab') || k.ar('S020', 'S150', 'S190', 'S285', 'S290') || (k.ar('S044') && !r10) || bu.ar('S015') || ausf.ar('S010'),
      );
      dreh.kor(
        (taste('Schwenkspanner_drehen_vor') && !f.schwenkUnten) || k.ar('S042', 'S140', 'S280') || (k.ar('S110') && f.schwenkOben),
        taste('Schwenkspanner_drehen_zurueck') ||
          k.ar('S010') ||
          (k.ar('S043') && f.schwenkAufAktiv) ||
          (k.ar('S170') && f.unterstUnten && f.schwenkAufAktiv) ||
          (k.ar('S289') && f.unterstUnten && f.schwenkAufAktiv) ||
          bu.ar('S010'),
      );

      // ── Schwinge / Anhebeschienen (100858–101069) ──
      f.schwingeOben = tSchwingeOben.kor(schwingeAufF, nu, param('S618_SCHWINGE_OBEN_MS'));
      const freigabeSchwinge = tillatet(c, 'SCHWINGE_HAND_UPP');
      const kollisionSchwinge = !freigabeSchwinge && lasX(c, 'GVX_618_Taste_Schwinge_auf') && g.X_012_IN_Rueckmeldung_Antrieb_ein;
      // Givare 1–10 (13 m-optionen 5006_00); givare 11 ingår inte (5006_01 ej satt)
      f.schwingeUnten = S618.SCHWINGE_UNTEN.slice(0, 10).every((s) => io.x(s));
      qm.set(471, c.m.aktiv(471) && f.schwingeUnten);
      const freigabeTrotzUk = param('BETRIEBSART_ANSCHLAGLEISTEN') === 0 && c.m.aktiv(472);
      mSchwingeAuf =
        (lasX(c, 'GVX_618_Taste_Schwinge_auf') && hand && freigabeSchwinge) ||
        k.ar('S170') ||
        (bu.ar('S010') && lasX(c, 'X_610_Anschlagleiste_oben')) ||
        freigabeTrotzUk ||
        ausf.ar('S020') ||
        (mSchwingeAuf && !mSchwingeAb && freigabeSchwinge);
      mSchwingeAb =
        taste('Schwinge_ab') ||
        k.ar('S010', 'S050', 'S250') ||
        bu.ar('S060') ||
        (c.m.aktiv(471) && k.ar('S000')) ||
        ausf.ar('S010', 'S040') ||
        ((mSchwingeAb || f.schwingeUnten) && !mSchwingeAuf);
      const schwingeAuf = mSchwingeAuf && !mSchwingeAb;
      const schwingeAb = mSchwingeAb && !mSchwingeAuf;

      // ── Stopper (101077–101213) ──
      f.stopperOben = tStopperOben.kor(stopper.utA, nu, vin ? param('S618_STOPPER_OBEN_2_MS') : param('S618_STOPPER_OBEN_1_MS'));
      f.stopperUnten = tStopperUnten.kor(stopper.utB, nu, vin ? param('S618_STOPPER_UNTEN_2_MS') : param('S618_STOPPER_UNTEN_1_MS'));
      stopper.kor(
        taste('Stopper_auf') || k.ar('S010', 'S044', 'S100', 'S240') || ausf.ar('S040') || bu.ar('S030', 'S060'),
        taste('Stopper_ab') || k.ar('S041', 'S190', 'S299') || bu.ar('S010') || ausf.ar('S010'),
      );

      // ── Unterstützung (101220–101339) ──
      f.unterstOben = tUnterstOben.kor(unterst.utA, nu, param('S618_UNTERST_OBEN_MS'));
      f.unterstUnten = tUnterstUnten.kor(unterst.utB, nu, param('S618_UNTERST_UNTEN_MS'));
      unterst.kor(
        taste('Unterstuetzung_auf') || k.ar('S041', 'S155', 'S160', 'S286'),
        taste('Unterstuetzung_ab') || k.ar('S010', 'S020', 'S044', 'S100', 'S170', 'S190', 'S289') || bu.ar('S010') || ausf.ar('S010'),
      );

      // ── PIQ_618: utgångar och gränssnitt ──
      io.skriv(S618.K105_BAND_VOR, bandVor);
      io.skriv(S618.K106_BAND_ZURUECK, bandZur);
      io.skriv(S618.Y514_STOPPER_AUF, stopper.utA);
      io.skriv(S618.Y515_STOPPER_AB, stopper.utB);
      io.skriv(S618.Y521_SCHWINGE_AUF, schwingeAuf);
      io.skriv(S618.Y522_SCHWINGE_AB, schwingeAb);
      io.skriv(S618.Y531_SCHWENK_AUF, schwenk.utA);
      io.skriv(S618.Y532_SCHWENK_AB, schwenk.utB);
      io.skriv(S618.Y533_DREHEN_VOR, dreh.utA);
      io.skriv(S618.Y534_DREHEN_ZURUECK, dreh.utB);
      io.skriv(S618.Y535_UNTERST_AUF, unterst.utA);
      io.skriv(S618.Y537_UNTERST_AB, unterst.utB);
      const rollgangEntprellt = b513 && tRollgangEntprell.kor(b513, nu, param('S618_ROLLGANG_ENTPRELL_MS'));
      sattX(c, 'X_618_IN_Rollgang_belegt', rollgangEntprellt);
      c.delat.set('V.E.SPS_260', rollgangEntprellt ? 1 : 0);
      sattX(c, 'X_618_Schwinge_alle_unten', f.schwingeUnten);
      sattX(c, 'X_618_Schwinge_alle_oben', f.schwingeOben);
      sattX(c, 'X_618_OUT_Schwinge_auf', schwingeAuf);
      sattX(c, 'X_618_Kollision_Schwinge_auf', kollisionSchwinge);
      sattX(c, 'EX_618_Automatischer_Quertransport_ein', quertransportEin);
      sattX(c, 'X_618_Zufuhr_Automatik_ist_ein', !k.ar('S000'));
      sattX(c, 'GX_618_Merker_Schwenkspanner_drehen_zurueck', dreh.b);

      // ── Fehler_Meldungen_5012_01 (99600–99673): lyftskenegivare 6–11 ──
      S618.SCHWINGE_UNTEN.forEach((sig, i) => {
        if (i < 5) return;
        const s = io.x(sig);
        mSchwinge[i]!.kor(c, (schwingeAb && !s) || (schwingeAuf && s));
      });
      sattX(c, 'GX_618_Fehler', fel618);
    },
  };
}
