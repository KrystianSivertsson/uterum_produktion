/**
 * Modul 710 – Abfuhr: X2-griparen (horisontal/vertikal), rullbromsen, avläggningsbordet med
 * klämma, klaffarna, utskjutaren och tvärtransportens stegkedja. Källa: 01 §6 (m710.md),
 * PLC F_710_* (101530–104442), PIQ_710_* (109998–110374).
 *
 * Ordning som CMU_710_5001_00 → 5002_00 → 5004_02 (59721–59892):
 *   Fehler_Meldungen, Spannen_horizontal, Spannen_vertikal, Auflagetisch,
 *   Abfuhr_Daten, Ausschieber_vor_zurueck, Klappen_auf_ab, Bremszylinder, Schrittkette.
 * Aktuatorerna läser kedjans steg från förra scanen (kedjan körs sist), som i PLC:n.
 * X2:s position läses från AX.X2.IST / AX.X2.MAL (mm); styrningen kommenderar inte X2 men
 * lägger X2-feedhold (01 §6.4.3, PLC F_470 95426–95445).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, TOF, R_TRIG } from '../../core/iec.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { ax } from '../../core/axel.ts';
import type { MBuss } from '../mbuss.ts';
import { param } from '../../model/parametrar.ts';
import { DELAT, Meldung, l001, lasTal, lasX, laggFeedhold, parameterFix, sattX, vinter } from '../lagen.ts';
import { bormatt, tillatet, x2, x2Mal } from '../forreglingar.ts';
import { rattad } from '../avvikelser.ts';
import { breddklass, sattReducerad } from './s610.ts';

export const S710 = {
  Q65_MOTORSCHUTZ_ABFUHR: 'IX_24V_A4_710_Q65',
  S511_TISCH_GND: 'IX_24V_Y2_710_S511',
  S513_H_GELOEST: 'IX_24V_Y2_710_S513',
  S515_V_GELOEST: 'IX_24V_Y2_710_S515',
  Q101_MOTORSCHUTZ_AUSSCHIEBER: 'IX_24V_Y2_710_Q101',
  B107_AUSSCHIEBER_EINGEFAHREN: 'IX_24V_Y2_710_B107',
  S541_KLAPPEN_UNTEN: 'IX_24V_Y2_710_S541',
  S542_KLAPPEN_OBEN: 'IX_24V_Y2_710_S542',
  S544_ROLLENBREMSE_AUS: 'IX_24V_Y2_710_S544',
  B553_LICHTGITTER: 'IX_24V_Y2_710_B553',
  KL110_0: 'IX_EKN_Y2_710_KL110_0',
  Y511_TISCH_GND: 'QX_24N_Y2_710_Y511',
  Y512_TISCH_ARBEIT: 'QX_24N_Y2_710_Y512',
  Y513_H_LOESEN: 'QX_24N_Y2_710_Y513',
  Y514_H_SPANNEN: 'QX_24N_Y2_710_Y514',
  Y515_V_LOESEN: 'QX_24N_Y2_710_Y515',
  Y516_V_SPANNEN: 'QX_24N_Y2_710_Y516',
  Y517_KLEMM_SCHLIESSEN: 'QX_24N_Y2_710_Y517',
  Y518_KLEMM_OEFFNEN: 'QX_24N_Y2_710_Y518',
  K106_AUSSCHIEBER_VOR: 'QX_24N_Y2_710_K106',
  K107_AUSSCHIEBER_ZURUECK: 'QX_24N_Y2_710_K107',
  K108_AUSSCHIEBER_BREMSE: 'QX_24N_Y2_710_K108',
  Y541_KLAPPEN_AB: 'QX_24N_Y2_710_Y541',
  Y542_KLAPPEN_AUF: 'QX_24N_Y2_710_Y542',
  Y543_ROLLENBREMSE_EIN: 'QX_24N_Y2_710_Y543',
} as const;

const BREDDKLASSER = ['50mm_bis_100mm', '101mm_bis_150mm', '151mm_bis_200mm', '201mm_bis_250mm', '251mm_bis_300mm', '301mm_bis_350mm', '351mm_bis_400mm', '401mm_bis_450mm'];

parameterFix({ namn: 'S710_H_GESPANNT_1_MS', fix: 'GET_710_Spanner_horizontal_gespannt_1', standard: 2000, enhet: 'ms', kalla: '01 §6.4.1, PLC 104099', text: 'X2 horisontal "spänd" efter (utan vinterläge)' });
parameterFix({ namn: 'S710_H_GESPANNT_2_MS', fix: 'GET_710_Spanner_horizontal_gespannt_2', standard: 1000, enhet: 'ms', kalla: '01 §6.4.1, PLC 104101', text: 'X2 horisontal "spänd" efter (reducerad dimension)' });
parameterFix({ namn: 'S710_H_GESPANNT_WINTER_MS', fix: 'GET_710_Spanner_horizontal_gespannt_Winterb', standard: 700, enhet: 'ms', kalla: '01 §6.4.1, PLC 104111', text: 'Tillägg i vinterläge (ger 2700 ms)' });
parameterFix({ namn: 'S710_H_GELOEST_MS', fix: 'GET_710_Spanner_horizontal_geloest', standard: 600, enhet: 'ms', kalla: '01 §6.4.1, PLC 104167', text: 'X2 horisontal "lös" efter (eller S513)' });
parameterFix({ namn: 'S710_SPANNFOLGE_MS', fix: 'GET_710_Spannfolge', standard: 1000, enhet: 'ms', kalla: '01 §6.4.1, PLC 104045', text: 'Fördröjning av horisontal X2-spänning (vertikal före horisontal)' });
BREDDKLASSER.forEach((k, i) =>
  parameterFix({ namn: `S710_X2_BREITE_${i + 1}_MS`, fix: `GET_710_X2_Greifer_horizontal_gespannt_${k}`, standard: 2000, enhet: 'ms', kalla: '01 §6.4.1, PLC 104067–104093', text: `X2 spänntid breddklass ${k} (bara Reduzierte_Balkendimension = 3)` }),
);
parameterFix({ namn: 'S710_V_GESPANNT_1_MS', fix: 'GET_710_Spanner_vertikal_gespannt_1', standard: 800, enhet: 'ms', kalla: '01 §6.4.2, PLC 104352', text: 'X2 vertikal "spänd" efter (utan vinterläge)' });
parameterFix({ namn: 'S710_V_GESPANNT_2_MS', fix: 'GET_710_Spanner_vertikal_gespannt_2', standard: 800, enhet: 'ms', kalla: '01 §6.4.2, PLC 104354', text: 'X2 vertikal "spänd" efter (reducerad dimension)' });
parameterFix({ namn: 'S710_V_GESPANNT_WINTER_MS', fix: 'GET_710_Spanner_vertikal_gespannt_Winterb', standard: 700, enhet: 'ms', kalla: '01 §6.4.2, PLC 104362', text: 'Tillägg i vinterläge (ger 1500 ms)' });
parameterFix({ namn: 'S710_V_GELOEST_MS', fix: 'GET_710_Spanner_vertikal_geloest', standard: 300, enhet: 'ms', kalla: '01 §6.4.2, PLC 104416', text: 'X2 vertikal "lös" efter (och S515)' });
parameterFix({ namn: 'S710_KLEMMUNG_GESCHLOSSEN_MS', fix: 'GET_710_Klemmung_geschlossen', standard: 200, enhet: 'ms', kalla: '01 §6.4.4, PLC 101917', text: 'Klämman stängd efter' });
parameterFix({ namn: 'S710_BREMSE_VORHANDEN', fix: 'GEX_710_Bremse_vorhanden', standard: 1, enhet: '0/1', kalla: '01 §6.6, f2_x.fix', text: 'Rullbroms finns' });
parameterFix({ namn: 'S710_FUSSTASTER_AKTIV_MM', fix: 'GED_710_Fusstaster_aktiv', standard: 20000, enhet: 'mm', kalla: '01 §6.4.9, PLC 103668', text: 'Delar längre än så tas ut för hand (S025/S026)' });
parameterFix({ namn: 'S710_FUSSTASTER_BETRIEBSART', fix: 'GED_710_Fusstaster_Betriebsart', standard: 0, enhet: '0/1', kalla: '01 §6.4.9, PLC 103761', text: '0 = ingen utskjutning efter handuttag, 1 = skjut' });
parameterFix({ namn: 'S710_LICHTGITTERMODUS', fix: 'GED_710_Lichtgittermodus', standard: 1, enhet: '0/1', kalla: '01 §6.2, PLC 110358', text: '1 = Hellschaltend MLG (B553 TRUE = fritt)' });
parameterFix({ namn: 'S710_ROLLENBREMSE_FILTER_MS', standard: 700, enhet: 'ms', kalla: 'PIQ_710_5002_00 110212–110213 (hårdkodat)', text: 'S544 "broms nere" filtreras' });
parameterFix({ namn: 'S710_LICHTGITTER_TOF_MS', standard: 500, enhet: 'ms', kalla: 'PIQ_710_5004_02 110358–110365 (hårdkodat)', text: 'Utskjutarspärren ligger kvar efter fritt ljusgaller' });
parameterFix({ namn: 'S710_KLAPPEN_AB_B107_MS', standard: 1000, enhet: 'ms', kalla: 'F_710_Klappen_auf_ab 103175–103183 (hårdkodat, krasch 2020)', text: 'Klaffarna ned först så länge efter B107' });
parameterFix({ namn: 'S710_UMSCHALT_MS', standard: 1000, enhet: 'ms', kalla: 'F_710_Ausschieber TOF_Umschaltverzoegerung T#1s (102373–102376)', text: 'Utskjutarmotorns omkopplingspaus' });

export function skapa710(m: MBuss): Styrningsdel {
  // Horisontal
  let mHSp = false;
  let mHLo = false;
  const tonSpannfolge = new TON(1000);
  const tonHGespannt = new TON(2700);
  const tonHGeloest = new TON(600);
  let hGespannt = false;
  // Vertikal
  let mVSp = false;
  let mVLo = false;
  const tonVGespannt = new TON(1500);
  const tonVGeloest = new TON(300);
  // Bord och klämma
  const tonTischVorne = new TON(2000);
  const tonKlemmGeschlossen = new TON(200);
  const tonKlemmOffen = new TON(100);
  const tonX2InPos50 = new TON(50);
  const rKlemm = new R_TRIG();
  let mKlemmSchl = false;
  let mKlemmOff = false;
  let klemmMax = 0;
  let sollteHinten = false;
  let klemmOffen = false;
  // Data
  const platz1 = [0, 0, 0, 0, 0, 0, 0];
  const platz2 = [0, 0, 0, 0, 0, 0, 0];
  let bauteillaenge = 0;
  const r389 = new R_TRIG();
  const r1till2 = new R_TRIG();
  // Utskjutare
  const rS020 = new R_TRIG();
  let einmal = false;
  let nichtMehrHinten = false;
  let zyklusEnde = false;
  let mAusVor = false;
  let mAusZur = false;
  let gesperrt = false; // GX_710_Ausschieber_gesperrt (låst)
  const tofUmschalt = new TOF(1000);
  const tonX2InPos = new TON(200);
  // Klaffar
  let mKlAuf = false;
  let mKlAb = false;
  const tonB107 = new TON(1000);
  // Broms
  let mBrAuf = false;
  let mBrAb = false;
  const rX2Unter = new R_TRIG();
  // Filter (PIQ)
  const tonS544 = new TON(700);
  const tofLichtgitter = new TOF(500);
  // Kedja
  let lxReset = false;
  let ausfoerdern = false;
  let ausfoerdernLaeuft = false;
  let grundFahren = false;
  let grundstellung = false;
  const rTasteAusf = new R_TRIG();
  const tonFusstaster = new TON(200);
  const tonM278 = new TON(3000);
  const rZyklusStart = new R_TRIG();
  let rZyklusStartQ = false;
  const qm = new Map<number, boolean>();
  // Meddelanden
  const M = {
    m1: new Meldung('710/1', 'niva'),
    m2: new Meldung('710/2', 'niva'),
    m3: new Meldung('710/3', 'tonMedHall', 5000),
    m4: new Meldung('710/4', 'tonMedHall', 5000),
    m6: new Meldung('710/6', 'tonMedHall', 4000),
    m7: new Meldung('710/7', 'tonMedHall', 4000),
    m8: new Meldung('710/8', 'hall'),
    m10: new Meldung('710/10', 'niva'),
    m11: new Meldung('710/11', 'niva'),
    m12: new Meldung('710/12', 'tonSedanHall', 3000),
    m13: new Meldung('710/13', 'niva'),
    m14: new Meldung('710/14', 'niva'),
    m32: new Meldung('710/32', 'ton', 3000),
  };
  const m33 = new Meldung('710/33', 'niva');
  const ton10 = new TON(5000);
  let m10q = false;
  const ton13 = new TON(5000);
  const ton13_1 = new TON(1000);
  let m13q = false;
  let m13_1q = false;
  const ton14 = new TON(5000);
  let m14q = false;
  let kollisionAusschieber = false;
  let forstaScan = true;

  // ── Stegkedjan (F_710_Schrittkette_5000_00, 103653–103828) ──
  const k = new Tillstandsmaskin<Styrkontext>({
    namn: '710 Balkenabfuhr',
    start: 'S000',
    tillstand: [
      {
        id: 'S000',
        steg: 'S000',
        text: 'Schrittkette aus',
        overgangar: [
          { till: 'S010', text: 'M388 / Grundstellung fahren', nar: () => !lxReset && (ausfoerdern || (grundFahren && !grundstellung)), vid: () => (ausfoerdernLaeuft = true) },
        ],
      },
      {
        id: 'S010',
        steg: 'S010',
        text: 'Klappen auf (bultarna ned)',
        overgangar: [
          { till: 'S025', text: 'klaffar uppe, del > 20 000 mm i Automatik', nar: (c) => c.io.x(S710.S542_KLAPPEN_OBEN) && param('S710_FUSSTASTER_AKTIV_MM') < bauteillaenge && l001(c).GX_001_Automatik },
          { till: 'S020', text: 'klaffar uppe (S542)', nar: (c) => c.io.x(S710.S542_KLAPPEN_OBEN) },
        ],
      },
      {
        id: 'S020',
        steg: 'S020',
        text: 'Ausschieber ausfördern (ett slag)',
        overgangar: [{ till: 'S030', text: 'slaget klart (B107 lämnad och åter)', nar: (c) => zyklusEnde && (l001(c).GX_001_Automatik || l001(c).GX_001_Hand) }],
      },
      {
        id: 'S025',
        steg: 'S025',
        text: 'warten auf Fusstaste frei',
        overgangar: [{ till: 'S026', text: 'fotpedal och start släppta', nar: (c) => !tonFusstaster.q && !l001(c).GX_001_Taste_Zyklus_start }],
      },
      {
        id: 'S026',
        steg: 'S026',
        text: 'warten auf Fusstaste – 710/33 "Werkstück von Hand entnehmen"',
        overgangar: [
          { till: 'S020', text: 'fotpedal/start, Betriebsart 1 (skjut)', nar: () => (tonFusstaster.q || rZyklusStartQ) && param('S710_FUSSTASTER_BETRIEBSART') === 1 },
          { till: 'S030', text: 'fotpedal/start, Betriebsart 0 (ingen skjutning)', nar: () => tonFusstaster.q || rZyklusStartQ },
        ],
      },
      { id: 'S030', steg: 'S030', text: 'Klappen ab (efter B107 1 s); broms spärrad', overgangar: [{ till: 'S300', text: 'klaffar nere (S541)', nar: (c) => c.io.x(S710.S541_KLAPPEN_UNTEN) }] },
      {
        id: 'S300',
        steg: 'S300',
        text: 'Schrittkettenende (Platz 2 nollas)',
        overgangar: [
          {
            till: 'S000',
            text: 'Platz 2 tom, inget ausfördern/grundläge',
            nar: () => platz2.slice(1, 6).every((v) => v === 0) && !ausfoerdern && !grundFahren,
            vid: () => (ausfoerdernLaeuft = false),
          },
        ],
      },
    ],
  });

  const reg = (nr: number, text: string) => m.registrera(nr, { station: '710', text, kvittens: () => qm.get(nr) === true });
  reg(370, 'X2 horizontal lösen: S513 eller 600 ms + broms nere – 104174');
  reg(372, 'X2 horizontal spannen: 1 s Spannfolge + 2700 ms – 104137');
  reg(373, 'X2 vertikal lösen: 300 ms AND S515 – 104420');
  reg(375, 'X2 vertikal spannen: 1500 ms (direkt om X2 ≤ 428 mm) – 104391');
  reg(376, 'Auflagetisch Arbeitsstellung: 2 s efter ventil – 101805');
  reg(377, 'Auflagetisch Grundstellung: S511 – 101841');
  reg(378, 'Klemmung schliessen: 200 ms AND bordsventiler av – 101921');
  reg(379, 'Klemmung öffnen: 100 ms – 101962');
  reg(386, 'Ist Abfuhr in Grundstellung? grundläge AND kedja 0 AND register tomma – 103534');
  reg(387, 'Abfuhr Grundstellung fahren: direkt – 103540');
  reg(388, 'Balken ausfördern: Automatik – kedjan aktiv; Hand – slaget klart – 102366');
  reg(389, 'Teile in der SPS speichern: direkt – 101640');
  reg(390, 'Bremse Grundstellung: Y543 av AND S544 (700 ms) – 102512');
  reg(391, 'Bremse ein: Y543 på AND S544 borta – 102514');
  reg(393, 'Teile löschen: direkt – 101681');

  return {
    namn: '710',
    maskiner: () => [k],
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const hand = g.GX_001_Hand;
      const quitt = g.GX_001_Taste_Stoerung_Quittieren;
      const s511 = io.x(S710.S511_TISCH_GND);
      const s513 = io.x(S710.S513_H_GELOEST);
      const s515 = io.x(S710.S515_V_GELOEST);
      const q101 = io.x(S710.Q101_MOTORSCHUTZ_AUSSCHIEBER);
      const b107 = io.x(S710.B107_AUSSCHIEBER_EINGEFAHREN);
      const s541 = io.x(S710.S541_KLAPPEN_UNTEN);
      const s542 = io.x(S710.S542_KLAPPEN_OBEN);
      const bremseVorhanden = param('S710_BREMSE_VORHANDEN') === 1;
      const y511f = io.x(S710.Y511_TISCH_GND);
      const y512f = io.x(S710.Y512_TISCH_ARBEIT);
      const y513f = io.x(S710.Y513_H_LOESEN);
      const y514f = io.x(S710.Y514_H_SPANNEN);
      const y515f = io.x(S710.Y515_V_LOESEN);
      const y516f = io.x(S710.Y516_V_SPANNEN);
      const y517f = io.x(S710.Y517_KLEMM_SCHLIESSEN);
      const k106f = io.x(S710.K106_AUSSCHIEBER_VOR);
      const k107f = io.x(S710.K107_AUSSCHIEBER_ZURUECK);
      const y541f = io.x(S710.Y541_KLAPPEN_AB);
      const y542f = io.x(S710.Y542_KLAPPEN_AUF);
      const y543f = io.x(S710.Y543_ROLLENBREMSE_EIN);
      const pos = x2(c);
      const mal = x2Mal(c);
      const inPos = io.x(ax('X2', 'KLAR')) && !io.x(ax('X2', 'RORELSE'));
      const fel012 = lasX(c, 'GX_012_Fehler');
      qm.clear();
      if (forstaScan) {
        // 710/33 är Warnung (kategori 4, powerControl_V2) och ingår inte i GX_710_Fehler (102972–102989)
        c.larm.definiera({ ...c.larm.definition('710/33'), kategori: 'varning' });
        forstaScan = false;
      }

      // ── Ingångsfilter (PIQ_710_5002_00, PIQ_710_5004_02) ──
      const s544 = io.x(S710.S544_ROLLENBREMSE_AUS);
      const tS544 = tonS544.kor(s544, nu, param('S710_ROLLENBREMSE_FILTER_MS'));
      const rollenbremseAus = s544 && tS544;
      const b553 = io.x(S710.B553_LICHTGITTER);
      const ljusgallerSparr = tofLichtgitter.kor(param('S710_LICHTGITTERMODUS') === 0 ? b553 : !b553, nu, param('S710_LICHTGITTER_TOF_MS'));
      sattX(c, 'X_710_Ausschieber_gesperrt', ljusgallerSparr);
      sattX(c, 'GX_710_IN_Rollenbremse_aus', rollenbremseAus);

      // ── Fehler_Meldungen_5001_00 (102726–103021), förra scanens utgångar ──
      M.m1.kor(c, !io.x(S710.Q65_MOTORSCHUTZ_ABFUHR) && g.GX_001_Steuerung_ist_ein);
      M.m2.kor(c, g.GX_001_Steuerung_ist_ein && !q101);
      M.m3.kor(c, (y513f && !s513) || (y514f && s513));
      M.m4.kor(c, (y515f && !s515) || (y516f && s515));
      M.m6.kor(c, y541f && !s541 && !fel012);
      M.m7.kor(c, y542f && !s542 && !fel012);
      M.m8.kor(c, kollisionAusschieber);
      m10q = ton10.kor(((k106f || k107f) && !k.ar('S000') && !fel012), nu) || (m10q && (!b107 || !quitt));
      M.m10.kor(c, m10q);
      M.m11.kor(c, s542 && s541);
      M.m12.kor(c, !io.x(S710.KL110_0) && g.GX_001_Antrieb_einschalten_verzoegert);
      m13q = ton13.kor((y511f && !s511 && !fel012) || (y512f && s511 && !fel012) || (m13q && !quitt), nu);
      m13_1q = ton13_1.kor((sollteHinten && !s511) || (m13_1q && !quitt), nu);
      M.m13.kor(c, m13q || m13_1q);
      m14q = ton14.kor(
        (((!y543f && !rollenbremseAus && bremseVorhanden) || (y543f && rollenbremseAus && bremseVorhanden) || (m14q && !quitt)) && g.GX_001_Antrieb_einschalten_verzoegert),
        nu,
      );
      M.m14.kor(c, m14q);
      M.m32.kor(c, gesperrt && g.GX_001_Antrieb_einschalten_verzoegert);
      m33.kor(c, k.ar('S026'));

      // ── Spannen horizontal (103884–104210) ──
      const bor = bormatt(c);
      const dim = param('REDUZIERTE_BALKENDIMENSION');
      // Spannfolge: Weinmann `IF GAX_M[372] AND GAX_M[372]` (avvikelse M372_AND_M372)
      const gleichzeitig = rattad('M372_AND_M372') ? c.m.aktiv(372) && c.m.aktiv(375) : c.m.aktiv(372) && c.m.aktiv(372);
      const tSpannfolge = tonSpannfolge.kor(gleichzeitig, nu, param('S710_SPANNFOLGE_MS'));
      mHSp = (lasX(c, 'GVX_710_Taste_Spanner_horizontal_spannen') && hand) || (c.m.aktiv(372) && (!gleichzeitig || tSpannfolge)) || (mHSp && !mHLo);
      const y514 = mHSp;
      let tH: number;
      if (dim === 2) tH = param('S710_H_GESPANNT_2_MS');
      else if (dim === 3) {
        const kl = breddklass(bor.bredd, rattad('BREDDKLASSER_LUCKOR'));
        tH = kl < 0 ? 2000 : param(`S710_X2_BREITE_${kl + 1}_MS`);
      } else tH = param('S710_H_GESPANNT_1_MS');
      if (vinter()) tH += param('S710_H_GESPANNT_WINTER_MS');
      hGespannt = tonHGespannt.kor(y514 && !y513f, nu, tH);
      qm.set(372, c.m.aktiv(372) && hGespannt);
      sattReducerad(c, 'X2', hGespannt && !tillatet(c, 'FULL_HASTIGHET'));
      mHLo = (lasX(c, 'GVX_710_Taste_Spanner_horizontal_loesen') && hand) || c.m.aktiv(370) || ((mHLo || s513) && !mHSp);
      const y513 = mHLo;
      const tHLo = tonHGeloest.kor(y513, nu, param('S710_H_GELOEST_MS'));
      const hGeloest = (tHLo && (rollenbremseAus || !bremseVorhanden)) || s513;
      qm.set(370, c.m.aktiv(370) && hGeloest);
      if (!g.GX_001_CNC_PRG_laeuft) c.delat.set('V.E.SPS_52', hGespannt ? 1 : 0);
      sattX(c, 'GX_710_Spanner_horizontal_gespannt', hGespannt);

      // ── Spannen vertikal (104217–104442) ──
      const freigabeV = tillatet(c, 'X2_VERTIKAL_SPANNA');
      mVSp = (lasX(c, 'GVX_710_Taste_Spanner_vertikal_spannen') && freigabeV && hand) || c.m.aktiv(375) || (mVSp && !mVLo);
      const y516 = mVSp && !y515f && freigabeV;
      let tV = dim === 2 ? param('S710_V_GESPANNT_2_MS') : param('S710_V_GESPANNT_1_MS');
      if (vinter()) tV += param('S710_V_GESPANNT_WINTER_MS');
      const vGespannt = tonVGespannt.kor(y516 && !y515f, nu, tV) || (mVSp && !freigabeV);
      qm.set(375, c.m.aktiv(375) && vGespannt);
      mVLo = (lasX(c, 'GVX_710_Taste_Spanner_vertikal_loesen') && hand) || c.m.aktiv(373) || ((mVLo || s515) && !mVSp);
      const y515 = (mVLo || (mVSp && !freigabeV)) && !y516;
      const vGeloest = tonVGeloest.kor(y515, nu, param('S710_V_GELOEST_MS')) && s515;
      qm.set(373, c.m.aktiv(373) && vGeloest);

      // ── Auflagetisch + Klemmung (101688–101993) – M376–M379 används inte av NC-programmen (01 §6.4.4) ──
      const mTischVor = (lasX(c, 'GVX_710_Taste_Auflagetisch_Arbeitsstellung') && hand) || c.m.aktiv(376);
      const mTischZur = (lasX(c, 'GVX_710_Taste_Auflagetisch_Grundstellung') && hand) || c.m.aktiv(377);
      const y512 = klemmOffen && mTischVor && !mTischZur;
      const tischVorne = tonTischVorne.kor(y512 && !y511f, nu);
      qm.set(376, c.m.aktiv(376) && tischVorne);
      const y511 = (klemmOffen && mTischZur) || (s511 && !mTischVor && !y517f) || (g.GX_001_CNC_PRG_laeuft && !y517f);
      qm.set(377, c.m.aktiv(377) && s511);
      if (s511) sollteHinten = true;
      const freigabeKlemm = pos <= 858.0;
      mKlemmSchl = (freigabeKlemm && lasX(c, 'GVX_710_Taste_Klemmungen_schliessen') && hand) || c.m.aktiv(378) || (mKlemmSchl && !mKlemmOff);
      if (rKlemm.kor(mKlemmSchl && tonX2InPos50.kor(inPos, nu))) klemmMax = pos;
      const klemmMin = klemmMax - 460;
      const klemmOk = mal >= klemmMin - 4 && mal <= klemmMax + 4 && pos >= klemmMin - 4 && pos <= klemmMax + 4;
      const y517 = freigabeKlemm && klemmOk && mKlemmSchl;
      const klemmGeschlossen = tonKlemmGeschlossen.kor(y517, nu, param('S710_KLEMMUNG_GESCHLOSSEN_MS'));
      if (klemmGeschlossen && pos > mal) sollteHinten = false;
      qm.set(378, c.m.aktiv(378) && klemmGeschlossen && !y511 && !y512);
      mKlemmOff = (lasX(c, 'GVX_710_Taste_Klemmungen_oeffnen') && hand) || c.m.aktiv(379) || (mKlemmOff && !mKlemmSchl) || mTischVor || mTischZur;
      const y518 = mKlemmOff || (!klemmOk && g.GX_001_CNC_PRG_laeuft);
      klemmOffen = tonKlemmOffen.kor(y518, nu);
      qm.set(379, c.m.aktiv(379) && klemmOffen);

      // ── Abfuhr Daten (101530–101681) – delregister Platz 1/2 ──
      if (r389.kor(c.m.aktiv(389))) {
        platz1[1] = lasTal(c, DELAT.VE57_LANGD);
        platz1[2] = lasTal(c, 'V.E.SPS_58');
        platz1[3] = lasTal(c, 'V.E.SPS_93');
        platz1[4] = lasTal(c, 'V.E.SPS_94');
        platz1[5] = lasTal(c, 'V.E.SPS_98');
        platz1[6] = lasTal(c, 'V.E.SPS_75');
        bauteillaenge = platz1[1]!;
        for (const v of ['V.E.SPS_57', 'V.E.SPS_58', 'V.E.SPS_93', 'V.E.SPS_94', 'V.E.SPS_98', 'V.E.SPS_75']) c.delat.set(v, 0);
      }
      qm.set(389, c.m.aktiv(389));
      if (r1till2.kor(platz1[1] !== 0 && !k.ar('S000'))) {
        for (let i = 1; i <= 6; i++) {
          platz2[i] = platz1[i]!;
          platz1[i] = 0;
        }
      }
      if (platz2[1] !== 0 && k.ar('S300')) for (let i = 1; i <= 6; i++) platz2[i] = 0;
      if (c.m.aktiv(393)) for (let i = 0; i <= 6; i++) platz1[i] = platz2[i] = 0;
      qm.set(393, c.m.aktiv(393));

      // ── Ausschieber vor/zurück (101999–102391) ──
      const freigabeAusVor = tillatet(c, 'X2_UTSKJUTARE_FRAM');
      kollisionAusschieber = !freigabeAusVor && lasX(c, 'GVX_710_Taste_Ausschieber_vor') && g.X_012_IN_Rueckmeldung_Antrieb_ein;
      const sakerhetsabfrage = pos < param('X2_ABFUHR_XA_MM') - 1;
      const ausGesperrt = ljusgallerSparr || gesperrt || (s541 && !k.ar('S020') && hand);
      const tX2InPos = tonX2InPos.kor(inPos, nu);
      gesperrt =
        ((ljusgallerSparr || lasX(c, 'X_012_IN_Lichtschranke_Abfuhr')) && sakerhetsabfrage && inPos && tX2InPos && (rollenbremseAus || !bremseVorhanden) && mAusVor) ||
        (gesperrt && !quitt);
      if (rS020.kor(k.ar('S020'))) einmal = true;
      if (einmal && !b107) nichtMehrHinten = true;
      if (nichtMehrHinten && b107) zyklusEnde = true;
      if ((b107 && nichtMehrHinten) || k.ar('S000')) {
        zyklusEnde = true;
        einmal = false;
        nichtMehrHinten = false;
      }
      if (k.ar('S000')) zyklusEnde = false;
      mAusVor = ((lasX(c, 'GVX_710_Taste_Ausschieber_vor') && hand) || (k.ar('S020') && einmal)) && q101 && !mAusZur;
      const k106 =
        mAusVor && s542 && freigabeAusVor && !ausGesperrt && g.GX_001_Antrieb_ist_ein_verzoegert && (k106f || !tofUmschalt.q);
      mAusZur = lasX(c, 'GVX_710_Taste_Ausschieber_zurueck') && hand && q101 && !mAusVor;
      const k107 = mAusZur && !ausGesperrt && g.GX_001_Antrieb_ist_ein_verzoegert && (k107f || !tofUmschalt.q);
      const bremseLoesen = lasX(c, 'GVX_710_Bremse_loesen') && hand && !g.GX_001_Automatik;
      const k108 = mAusVor || mAusZur || bremseLoesen;
      // QM388: AND binder före OR → i Automatik direkt när kedjan lämnat S000
      qm.set(388, c.m.aktiv(388) && (zyklusEnde || (!k.ar('S000') && g.GX_001_Automatik)));
      tofUmschalt.kor(k106 || k107, nu, param('S710_UMSCHALT_MS'));

      // ── Klappen auf/ab (103072–103241) ──
      const freigabeKlAuf = tillatet(c, 'X2_KLAFFAR_UPP');
      const freigabeKlAb = tonB107.kor(b107, nu, param('S710_KLAPPEN_AB_B107_MS'));
      sattX(c, 'LX_710_Freigabe_Klappen_ab', freigabeKlAb);
      mKlAuf =
        ((lasX(c, 'GVX_710_Taste_Klappen_auf') && hand) ||
          ((lasX(c, 'GVX_710_Taste_Ausschieber_vor') || lasX(c, 'GVX_710_Taste_Ausschieber_zurueck')) && hand) ||
          k.ar('S010') ||
          ((mKlAuf || s542) && !mKlAb)) &&
        freigabeKlAuf;
      mKlAb = ((lasX(c, 'GVX_710_Taste_Klappen_ab') && hand) || k.ar('S030') || ((mKlAb || s541) && !mKlAuf)) && tillatet(c, 'KLAFFAR_NED');
      const y542 = mKlAuf && !mKlAb;
      const y541 = mKlAb && !mKlAuf;

      // ── Bremszylinder / Rollenbremse (102399–102514) ──
      const autoNed = rX2Unter.kor(pos < param('X2_GND_MM') + 100) && !inPos;
      mBrAuf =
        ((lasX(c, 'GVX_710_Balken_Bremse_auf') && hand) || c.m.aktiv(391) || (mBrAuf && !mBrAb)) &&
        !c.m.aktiv(387) &&
        !c.m.aktiv(390) &&
        !k.ar('S030') &&
        tillatet(c, 'X2_BROMS_UPP') &&
        !autoNed;
      mBrAb = (lasX(c, 'GVX_710_Balken_Bremse_ab') && hand) || (mBrAb && !mBrAuf);
      const y543 = mBrAuf && !mBrAb;
      qm.set(390, c.m.aktiv(390) && !y543 && (rollenbremseAus || !bremseVorhanden));
      qm.set(391, c.m.aktiv(391) && y543 && !rollenbremseAus);

      // ── X2-feedhold (F_470 95405–95445) ──
      // Ägare är 470 (s470_axlar.ts), som hos Weinmann. 710 lägger den bara när 470 inte är
      // inkopplad (materialflödets fristående tester); 470 sätter flaggan varje scan.
      const agare470 = c.delat.get('X2_FEEDHOLD_AGARE') === '470';
      if (!agare470 && !tillatet(c, 'X2_KORA') && bremseVorhanden) laggFeedhold(c, 'X2', '710 X2-griparen stängd och rullbromsen uppe (F_470 95426–95445)');
      if (!agare470 && rattad('X2_FEEDHOLD_AUSSCHIEBER')) {
        const xa = param('X2_ABFUHR_XA_MM');
        if ((pos > xa - 2 || mal > xa - 1) && (k106f || !b107)) laggFeedhold(c, 'X2', '710 utskjutaren är ute och X2 vill in i kollisionsområdet (rättad 95405–95416)');
      }

      // ── Schrittkette (103495–103853) ──
      grundstellung = b107 && s541 && !k106 && !k107 && (rollenbremseAus || !bremseVorhanden) && platz2[1] === 0;
      const grundNachStoerung = g.GX_001_Zyklus_start && !grundstellung && g.GX_001_CNC_PRG_laeuft;
      grundFahren =
        (c.m.aktiv(387) && platz2[1]! > 0) || (c.m.aktiv(387) && !grundstellung) || (grundNachStoerung && g.GX_001_Alles_OK && !grundstellung);
      qm.set(386, c.m.aktiv(386) && grundstellung && k.ar('S000') && platz1[1] === 0 && platz2[1] === 0);
      qm.set(387, c.m.aktiv(387));
      const tasteAusf = rTasteAusf.kor(lasX(c, 'GVX_710_Taste_Balken_ausfoerdern') || lasX(c, 'GVX_710_Abstaplung_start') || lasTal(c, 'GD_001_Softkey_Bauteil_abschieben') !== 0);
      ausfoerdern =
        c.m.aktiv(388) ||
        (tasteAusf && hand) ||
        (c.m.aktiv(256) && platz2[1]! > 0 && hand) ||
        (ausfoerdernLaeuft && quitt && platz2[1]! > 0) ||
        (ausfoerdern && !k.ar('S000') && !k.ar('S300') && !lxReset);
      tonFusstaster.kor(lasX(c, 'X_710_IN_Fusstaster_betaetigt'), nu);
      const tM278 = tonM278.kor(!c.m.aktiv(278), nu);
      rZyklusStartQ = rZyklusStart.kor(g.GX_001_Taste_Zyklus_start && tM278);
      if (g.GX_001_Programmabbruch || !q101 || (!g.GX_001_CNC_PRG_laeuft && !g.GX_001_Zyklus_stop)) {
        k.aterstall(nu, 'reset (avbrott/motorskydd/stopp)');
        lxReset = true;
      } else lxReset = false;
      k.scan(c, nu);

      // ── Utgångar (PIQ_710_5001_00, PIQ_710_5002_00) ──
      io.skriv(S710.Y511_TISCH_GND, y511);
      io.skriv(S710.Y512_TISCH_ARBEIT, y512);
      io.skriv(S710.Y513_H_LOESEN, y513);
      io.skriv(S710.Y514_H_SPANNEN, y514);
      io.skriv(S710.Y515_V_LOESEN, y515);
      io.skriv(S710.Y516_V_SPANNEN, y516);
      io.skriv(S710.Y517_KLEMM_SCHLIESSEN, y517);
      io.skriv(S710.Y518_KLEMM_OEFFNEN, y518);
      io.skriv(S710.K106_AUSSCHIEBER_VOR, k106);
      io.skriv(S710.K107_AUSSCHIEBER_ZURUECK, k107);
      io.skriv(S710.K108_AUSSCHIEBER_BREMSE, k108);
      io.skriv(S710.Y541_KLAPPEN_AB, y541);
      io.skriv(S710.Y542_KLAPPEN_AUF, y542);
      io.skriv(S710.Y543_ROLLENBREMSE_EIN, y543);

      // ── Gränssnitt (Typ_R) ──
      sattX(c, 'GX_710_Fehler', Object.values(M).some((x) => x.q));
      sattX(c, 'X_710_Schrittkette_aktiv', !k.ar('S000'));
      sattX(c, 'X_710_Schritt_Klappen_auf', k.ar('S010'));
      sattX(c, 'X_710_Schritt_Ausschieber_ausfoerdern', k.ar('S020'));
      sattX(c, 'X_710_Schritt_Warten_auf_Fusstaste', k.ar('S026'));
      sattX(c, 'X_710_Schritt_Klappen_ab', k.ar('S030'));
      sattX(c, 'GX_710_Abfuhr_Grundstellung', grundstellung);
      // Till 470:s kollisionsboxar och X2-feedhold (94766–94848, 95426–95431)
      sattX(c, 'GX_710_IN_Spanner_horizontal_geloest', s513);
      sattX(c, 'X_710_IN_Ausschieber_eingefahren', b107);
      sattX(c, 'GX_710_Merker_Ausschieber_vor', mAusVor);
      sattX(c, 'GX_710_IN_Klappen_oben', s542);
      sattX(c, 'GX_710_Merker_Klappen_auf', mKlAuf);
      sattX(c, 'X_710_IN_Auflagetisch_Grundstellung', s511);
      sattX(c, 'X_710_Merker_Auflagetisch_vor', mTischVor);
      sattX(c, 'X_710_Merker_Klemmung_schliessen', mKlemmSchl);
      c.delat.set('GD_710_Platz_Register', { platz1: [...platz1], platz2: [...platz2] });
    },
  };
}
