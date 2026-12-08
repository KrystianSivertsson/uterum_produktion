/**
 * Modul 210 – Spannsystem (huvudspänning, mätstation, spånskjutare). Källa: 01 §5 (m210.md),
 * PLC F_210_* (82678–85060), PIQ_210_* (107920–108245).
 *
 * Ordning inom scanen som CMU_210_5000_01 → 5001 → 5002 → Spaeneschieber (57760–57953):
 *   Fehler_Meldungen, Lichtschranke_pruefen (M285), Spannung_horizontal, Rollenbremse,
 *   Spannung_vertikal, Beweglicher_Anschlag (Nullkante), Check_Balkenbreite/-hoehe,
 *   Spaeneschieber (+ meddelanden 3–5).
 * Lägen utan givare räknas med tid, som hos Weinmann (horisontal spänd 2000 ms, vertikal
 * spänd 1000 ms, vertikal öppen 80 ms, Nullkante 500 ms, broms 100 ms).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, R_TRIG } from '../../core/iec.ts';
import { Tillstandsmaskin } from '../../core/tillstand.ts';
import { sp } from '../../core/axel.ts';
import type { MBuss } from '../mbuss.ts';
import { param } from '../../model/parametrar.ts';
import { Meldung, l001, lasTal, lasX, laggFeedhold, parameterFix, sattX } from '../lagen.ts';
import { bormatt, tillatet } from '../forreglingar.ts';
import { rattad } from '../avvikelser.ts';

export const S210 = {
  S511_H_OFFEN: 'IX_24V_G2_210_S511',
  B526_BALKENANFANG: 'IX_24V_G2_210_B526',
  S531_NK_HINTEN: 'IX_24V_G2_210_S531',
  S571_ZUFUHRSEITE: 'IX_24V_G2_210_S571',
  S572_ABFUHRSEITE: 'IX_24V_G2_210_S572',
  A541_HOEHE: 'IW_24V_GA_210_A541',
  A546_BREITE: 'IW_24V_GA_210_A546',
  KL104_0: 'IX_EKN_G2_210_KL104_0',
  Y511_H_AUF: 'QX_24N_G2_210_Y511',
  Y512_H_ZU: 'QX_24N_G2_210_Y512',
  Y513_V_AUF: 'QX_24N_G2_210_Y513',
  Y514_V_ZU: 'QX_24N_G2_210_Y514',
  Y515_BREMSE: 'QX_24N_G2_210_Y515',
  Y531_NK_ZURUECK: 'QX_24N_G2_210_Y531',
  Y532_NK_VOR: 'QX_24N_G2_210_Y532',
  Y571_ZUFUHRSEITE: 'QX_24N_G2_210_Y571',
  Y572_ABFUHRSEITE: 'QX_24N_G2_210_Y572',
} as const;

// Parametrar (01 §5.6; fixdata f2_s/f2_x)
parameterFix({ namn: 'S210_HORIZONTAL_GESPANNT_1_MS', fix: 'GET_210_Horizontal_gespannt_1', standard: 2000, enhet: 'ms', kalla: '01 §5.3.1, PLC 84565', text: '210 horisontal "spänd" efter (normal dimension)' });
parameterFix({ namn: 'S210_HORIZONTAL_GESPANNT_2_MS', fix: 'GET_210_Horizontal_gespannt_2', standard: 500, enhet: 'ms', kalla: '01 §5.3.1, PLC 84567', text: '210 horisontal "spänd" efter (reducerad dimension)' });
parameterFix({ namn: 'S210_VERTIKAL_GESPANNT_1_MS', fix: 'GET_210_Vertikal_gespannt_1', standard: 1000, enhet: 'ms', kalla: '01 §5.3.2, PLC 84966', text: '210 vertikal "spänd" efter' });
parameterFix({ namn: 'S210_VERTIKAL_GESPANNT_2_MS', fix: 'GET_210_Vertikal_gespannt_2', standard: 1000, enhet: 'ms', kalla: '01 §5.3.2, PLC 84968', text: '210 vertikal "spänd" efter (reducerad dimension)' });
parameterFix({ namn: 'S210_VERTIKAL_GELOEST_MS', fix: 'GET_210_Vertikal_geloest', standard: 80, enhet: 'ms', kalla: '01 §5.3.2, PLC 85051', text: '210 vertikal "öppen" efter (bara tid)' });
parameterFix({ namn: 'S210_VERTIKAL_ENTLASTEN', fix: 'GED_210_Vertikal_entlasten', standard: 2, enhet: '0/1/2', kalla: '01 §5.3.2, PLC 84891–84939', text: 'Avlastningsläge vertikal (2 = länger öffnen)' });
parameterFix({ namn: 'S210_ENTLASTEN_AUS_0_MS', fix: 'GET_210_Entlasten_aus_bei_Vertikal_entlasten_0', standard: 300, enhet: 'ms', kalla: '01 §5.3.2', text: 'Avlastningstid läge 0' });
parameterFix({ namn: 'S210_ENTLASTEN_AUS_1_MS', fix: 'GET_210_Entlasten_aus_bei_Vertikal_entlasten_1', standard: 500, enhet: 'ms', kalla: '01 §5.3.2', text: 'Avlastningstid läge 1' });
parameterFix({ namn: 'S210_ENTLASTEN_AUS_2_MS', fix: 'GET_210_Entlasten_aus_bei_Vertikal_entlasten_2', standard: 1000, enhet: 'ms', kalla: '01 §5.3.2', text: 'Avlastningstid läge 2' });
parameterFix({ namn: 'S210_BREMSE_MS', standard: 100, enhet: 'ms', kalla: 'F_210_Spannung_Rollenbremse 84692–84713 (hårdkodat)', text: 'Rullbromsen till/från efter' });
parameterFix({ namn: 'S210_NULLKANTE_VORN_MS', standard: 500, enhet: 'ms', kalla: 'F_210_Beweglicher_Anschlag 82720–82724 (hårdkodat)', text: 'Nullkanten "framme" efter' });
parameterFix({ namn: 'S210_MESSUNG_VERZ_MS', standard: 500, enhet: 'ms', kalla: 'F_210_Check_Balkenbreite/-hoehe TON_Spannung_gespannt_verz T#500ms', text: 'Måttkontrollen görs så länge efter "spänd"' });
parameterFix({ namn: 'S210_GETRIEBEFAKTOR_BREITE', fix: 'GER_210_Getriebefaktor_Balkenbreite', standard: 655, enhet: '1/10 steg/mm', kalla: '01 §5.4, PLC 82853', text: 'Analog bredd: råvärde / (värde/10)' });
parameterFix({ namn: 'S210_OFFSET_BREITE', fix: 'GED_210_Balkenbreite_Offset', standard: 30, enhet: 'mm', kalla: '01 §5.4, PLC 82855', text: 'Analog bredd: offset' });
parameterFix({ namn: 'S210_GETRIEBEFAKTOR_HOEHE', fix: 'GER_210_Getriebefaktor_Balkenhoehe', standard: 655, enhet: '1/10 steg/mm', kalla: '01 §5.4, PLC 83054', text: 'Analog höjd: råvärde / (värde/10)' });
parameterFix({ namn: 'S210_OFFSET_HOEHE', fix: 'GED_210_Balkenhoehe_Offset', standard: -85, enhet: 'mm', kalla: '01 §5.4, PLC 83056', text: 'Analog höjd: offset' });
parameterFix({ namn: 'S210_FENSTER_HOEHE', fix: 'GED_210_Balkenhoehe_Fenster_fuer_Fehlermeldung', standard: 10, enhet: 'mm', kalla: '01 §5.4, PLC 83081', text: 'Tolerans höjd (fönster > 20 ger fel 210/25)' });
parameterFix({ namn: 'S210_M285_WARTEN_MS', standard: 1000, enhet: 'ms', kalla: 'F_210_Lichtschranke_pruefen TON_Warten T#1s (83827)', text: 'Väntan efter pumpning innan B526 kontrolleras' });
parameterFix({ namn: 'S210_M285_MAX', standard: 3, enhet: 'st', kalla: 'F_210_Lichtschranke_pruefen LW_max := 3', text: 'Antal pumpningar innan fel 210/9' });
parameterFix({ namn: 'S210_SCHIEBER_UEBERWACHUNG_MS', standard: 5500, enhet: 'ms', kalla: 'F_210_Spaeneschieber t#5500ms (84150–84151)', text: 'Spånskjutaren: omtag efter' });
parameterFix({ namn: 'S210_SCHIEBER_MELDUNG_MS', standard: 10000, enhet: 'ms', kalla: 'F_210_Fehler_Meldungen_5004 T#10s (83670–83695)', text: 'Spånskjutaren: fel 210/3–4 efter' });
parameterFix({ namn: 'S210_SCHIEBERINTERVALL_WALZE', fix: 'GED_210_Schieberintervall_Walzenfraeser', standard: 30, enhet: 'pulser à ≈2 s', kalla: '01 §5.3.6, PLC 84040', text: 'Extra skjutning under fräsning med valsfräs (verktyg 215)' });
parameterFix({ namn: 'S210_SCHIEBERINTERVALL_REST', fix: 'GED_210_Schieberintervall_rest_Werkezeuge', standard: 60, enhet: 'pulser à ≈2 s', kalla: '01 §5.3.6, PLC 84042', text: 'Extra skjutning under fräsning, övriga verktyg' });
parameterFix({ namn: 'S210_REST_AUFSAEGEN_EIN', fix: 'GED_131_Rest_aufsaegen_ein', standard: 1, enhet: '-', kalla: 'PIQ_210_5004_00 108169–108186', text: '< 3: vorne = S571 (Zufuhrseite); ≥ 3: omvänt' });
parameterFix({ namn: 'REDUZIERTE_BALKENDIMENSION', fix: 'GED_001_Reduzierte_Balkendimension', standard: 1, enhet: '1/2/3', kalla: '01 §5.3, §4.4.1, §6.4.1', text: 'Tidsuppsättning för spännarna (1 normal, 2 reducerad, 3 breddtabell)' });

export function skapa210(m: MBuss): Styrningsdel {
  // Horisontal
  let mHSpannen = false;
  let mHLoesen = false;
  const tonHGespannt = new TON(2000);
  let hIstGespannt = false;
  // Vertikal
  let mVSpannen = false;
  let mVLoesen = false;
  let entlastenEin = false;
  let entlastenAus = false;
  let vEntlastet = false;
  const tonEntlastenEin = new TON(1000);
  const tonEntlastenAus = new TON(1000);
  const tonVGespannt = new TON(1000);
  const tonVOffen = new TON(80);
  let ltVertikalGespannt = 1000;
  let vIstGespannt = false;
  let vIstOffen = false;
  // Broms
  let bremse = false;
  const tonBremseZu = new TON(100);
  const tonBremseOffen = new TON(100);
  // Nullkante
  let mNkVor = false;
  let mNkZurueck = false;
  let nkInZu = false; // GX_210_IN_Beweglicher_Anschlag_zu = eko av Y532 (PIQ_210_5001 107996)
  const tonNkVorn = new TON(500);
  let nkIstVorn = false;
  // M285-kedjan
  let zaehler = 0;
  const rZaehlen = new R_TRIG();
  const tonWarten = new TON(1000);
  let lichtschrankenfehler = false;
  // Mätning
  const tonHMess = new TON(500);
  const tonVMess = new TON(500);
  let unterdruecken = false;
  const rY512 = new R_TRIG();
  const rY511 = new R_TRIG();
  // Spånskjutare
  let mSchVor = false;
  let mSchZurueck = false;
  const tonSchVor = new TON(5500);
  const tonSchZurueck = new TON(5500);
  let fehlerVor = false;
  let fehlerZurueck = false;
  let lxM290 = false;
  let lxM291 = false;
  let m290SchieberVorne = false;
  let m288Aktiv = false;
  let m289Aktiv = false;
  let m290Aktiv = false;
  let m291Aktiv = false;
  let schReset = false;
  const ton1s = new TON(1000);
  const ton2s = new TON(1000);
  let ctuCv = 0;
  let ctuCuForra = false;
  let extraSchieben = false;
  const rFraes = new R_TRIG();
  let rFraesQ = false;
  // Kvittenser (beräknas i scanen, läses av MBuss.scan efter stationerna)
  const qm = new Map<number, boolean>();
  // Meddelanden
  const M = {
    m1: new Meldung('210/1', 'tonMedHall', 4000),
    m2: new Meldung('210/2', 'tonMedHall', 4000),
    m3: new Meldung('210/3', 'niva'),
    m4: new Meldung('210/4', 'niva'),
    m5: new Meldung('210/5', 'niva'),
    m7: new Meldung('210/7', 'tonMedHall', 4000),
    m9: new Meldung('210/9', 'niva'),
    m10: new Meldung('210/10', 'hall'),
    m11: new Meldung('210/11', 'hall'),
    m12: new Meldung('210/12', 'hall'),
    m13: new Meldung('210/13', 'hall'),
    m14: new Meldung('210/14', 'tonSedanHall', 3000),
    m15: new Meldung('210/15', 'hall'),
    m16: new Meldung('210/16', 'hall'),
    m17: new Meldung('210/17', 'hall'),
    m24: new Meldung('210/24', 'hall'),
    m25: new Meldung('210/25', 'hall'),
  };
  const ton3 = new TON(10000);
  const ton4 = new TON(10000);
  const ton5 = new TON(100);
  let m3q = false;
  let m4q = false;
  let m5q = false;
  let kollisionH = false;
  let kollisionV = false;
  let kollisionNk = false;
  let kollisionSch = false;
  let toleranzH = false;
  let toleranzV = false;
  let breite = 0;
  let hoehe = 0;

  // ── M285 "Lichtschranke prüfen" (lokal heltalskedja 0/1/2/3/8/10, 83798–83877) ──
  const k285 = new Tillstandsmaskin<Styrkontext>({
    namn: '210 M285 Lichtschranke prüfen',
    start: 'S0',
    tillstand: [
      { id: 'S0', steg: '0', text: 'av', overgangar: [{ till: 'S1', text: 'M285 och B526 belagd', nar: (c) => c.m.aktiv(285) && c.io.x(S210.B526_BALKENANFANG) }] },
      { id: 'S1', steg: '1', text: 'vertikal spänn (pumpa)', overgangar: [{ till: 'S2', text: 'vertikal spänd (1000 ms)', nar: () => vIstGespannt }] },
      { id: 'S2', steg: '2', text: 'vertikal lös', overgangar: [{ till: 'S3', text: 'vertikal öppen (80 ms)', nar: () => vIstOffen }] },
      {
        id: 'S3',
        steg: '3',
        text: 'vänta 1 s, kontrollera B526',
        overgangar: [
          { till: 'S1', text: 'B526 belagd, försök < 3', nar: (c) => tonWarten.q && c.io.x(S210.B526_BALKENANFANG) && zaehler < param('S210_M285_MAX') },
          { till: 'S8', text: 'B526 belagd, 3 försök', nar: (c) => tonWarten.q && c.io.x(S210.B526_BALKENANFANG) },
          { till: 'S10', text: 'B526 fri', nar: () => tonWarten.q },
        ],
      },
      { id: 'S8', steg: '8', text: 'fel: Lichtschranke Balkenanfang reinigen (210/9)', utgangar: () => (lichtschrankenfehler = true), overgangar: [{ till: 'S10', text: 'B526 fri', nar: (c) => !c.io.x(S210.B526_BALKENANFANG) }] },
      { id: 'S10', steg: '10', text: 'OK, M285 kvitteras', overgangar: [{ till: 'S0', text: 'M285 borta', nar: (c) => !c.m.aktiv(285) }] },
    ],
  });

  // ── Spånskjutaren (GTYP_F_210_Automatic_0001_00, 84246–84328) ──
  const vorne = (c: Styrkontext) =>
    param('S210_REST_AUFSAEGEN_EIN') >= 3 ? c.io.x(S210.S572_ABFUHRSEITE) : c.io.x(S210.S571_ZUFUHRSEITE);
  const hinten = (c: Styrkontext) =>
    param('S210_REST_AUFSAEGEN_EIN') >= 3 ? c.io.x(S210.S571_ZUFUHRSEITE) : c.io.x(S210.S572_ABFUHRSEITE);
  const kSch = new Tillstandsmaskin<Styrkontext>({
    namn: '210 Späneschieber',
    start: 'S000',
    tillstand: [
      {
        id: 'S000',
        steg: 'S000',
        text: 'Schrittkette Schieber aus',
        // Två separata IF i PLC:n – den andra (S030) vinner om båda är sanna.
        overgangar: [
          { till: 'S030', text: 'M289 / M291', nar: (c) => !schReset && ((c.m.aktiv(289) && m289Aktiv) || (lxM291 && m291Aktiv)) },
          { till: 'S010', text: 'M288 / M290', nar: (c) => !schReset && ((c.m.aktiv(288) && m288Aktiv) || (lxM290 && m290Aktiv)) },
        ],
      },
      {
        id: 'S010',
        steg: 'S010',
        text: 'Schieber vor (zur Zufuhrseite)',
        overgangar: [
          { till: 'S015', text: '5,5 s utan vorne (första gången)', nar: () => tonSchVor.q && !fehlerVor },
          { till: 'S020', text: '5,5 s utan vorne (andra gången)', nar: () => tonSchVor.q },
          {
            till: 'S030',
            text: 'vorne, M290-uppdrag',
            nar: (c) => vorne(c) && (!c.m.aktiv(288) || !m288Aktiv) && (!c.m.aktiv(290) || !m290Aktiv) && lxM290 && m290Aktiv,
          },
          { till: 'S050', text: 'vorne', nar: (c) => vorne(c) && (!c.m.aktiv(288) || !m288Aktiv) && (!c.m.aktiv(290) || !m290Aktiv) },
        ],
      },
      { id: 'S015', steg: 'S015', text: 'Schieber zurück (Fehler vor)', overgangar: [{ till: 'S010', text: 'hinten → nytt försök', nar: (c) => hinten(c), vid: () => (fehlerVor = true) }] },
      { id: 'S020', steg: 'S020', text: 'Schieber vor Fehler (väntar kvittering)', overgangar: [{ till: 'S010', text: 'Störung quittieren', nar: (c) => l001(c).GX_001_Taste_Stoerung_Quittieren }] },
      {
        id: 'S030',
        steg: 'S030',
        text: 'Schieber zurück (zur Abfuhrseite)',
        overgangar: [
          { till: 'S035', text: '5,5 s utan hinten (första gången)', nar: () => tonSchZurueck.q && !fehlerZurueck },
          { till: 'S040', text: '5,5 s utan hinten (andra gången)', nar: () => tonSchZurueck.q },
          { till: 'S050', text: 'hinten', nar: (c) => hinten(c) && (!c.m.aktiv(289) || !m289Aktiv) && (!c.m.aktiv(291) || !m291Aktiv) },
        ],
      },
      { id: 'S035', steg: 'S035', text: 'Schieber vor (Fehler zurück)', overgangar: [{ till: 'S030', text: 'vorne → nytt försök', nar: (c) => vorne(c), vid: () => (fehlerZurueck = true) }] },
      { id: 'S040', steg: 'S040', text: 'Schieber zurück Fehler (väntar kvittering)', overgangar: [{ till: 'S030', text: 'Störung quittieren', nar: (c) => l001(c).GX_001_Taste_Stoerung_Quittieren }] },
      { id: 'S050', steg: 'S050', text: 'Schieber Ende', overgangar: [{ till: 'S000', text: 'direkt', nar: () => true }] },
    ],
  });

  // ── M-funktioner (01 §5.7, §10.1) ──
  const reg = (nr: number, text: string) => m.registrera(nr, { station: '210', text, kvittens: () => qm.get(nr) === true });
  reg(283, 'Breddkontroll av (direkt, Syn 1) – 82894–82896');
  reg(285, 'Lichtschranke Balkenanfang prüfen: B526 fri och kedja 0/10 – 83798');
  reg(286, 'Nullkante vor: framme 500 ms eller X1 i spärrzon – 82730');
  reg(287, 'Nullkante zurück: S531 – 82761');
  reg(288, 'Späneschieber zur Zufuhrseite: vorne – 84334');
  reg(289, 'Späneschieber zur Abfuhrseite: hinten – 84337');
  reg(290, 'Späneschieber vor+zurück: kedjan startad – 84340');
  reg(291, 'Späneschieber zur Abfuhrseite utan väntan: kedjan startad – 84343');
  reg(292, 'Horisontal spänn: 2000 ms + vertikal avlastning klar – 84601');
  reg(293, 'Spannen voreilend: Y532 (sista skrivaren) – 82731');
  reg(294, 'Horisontal lös: S511 – 84646');
  reg(295, 'Vertikal spänn: 1000 ms eller X1 i spärrzon – 84996');
  reg(297, 'Vertikal lös: 80 ms – 85060');
  reg(298, 'Rullbroms till: 100 ms – 84699');
  reg(299, 'Rullbroms från: 100 ms – 84717');

  return {
    namn: '210',
    maskiner: () => [k285, kSch],
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const hand = g.GX_001_Hand;
      const quitt = g.GX_001_Taste_Stoerung_Quittieren;
      const driftPa = g.X_012_IN_Rueckmeldung_Antrieb_ein;
      const s511 = io.x(S210.S511_H_OFFEN);
      const s531 = io.x(S210.S531_NK_HINTEN);
      const b526 = io.x(S210.B526_BALKENANFANG);
      const y511f = io.x(S210.Y511_H_AUF);
      const y512f = io.x(S210.Y512_H_ZU);
      const y513f = io.x(S210.Y513_V_AUF);
      const y514f = io.x(S210.Y514_V_ZU);
      const y531f = io.x(S210.Y531_NK_ZURUECK);
      const y532f = io.x(S210.Y532_NK_VOR);
      const dim = param('REDUZIERTE_BALKENDIMENSION');
      qm.clear();

      // ── Fehler_Meldungen_5000_01 (83240 ff.) – med förra scanens utgångar ──
      M.m1.kor(c, (y511f && !s511) || (y512f && s511));
      M.m2.kor(c, (y513f && !vIstOffen) || (y514f && vIstOffen));
      M.m9.kor(c, lichtschrankenfehler);
      M.m10.kor(c, kollisionSch);
      M.m11.kor(c, kollisionNk);
      M.m12.kor(c, kollisionH);
      // 13: Weinmann läser horisontalens kollisionsflagga (avvikelse MELDUNG_210_13)
      M.m13.kor(c, rattad('MELDUNG_210_13') ? kollisionV : kollisionH);
      M.m14.kor(c, !io.x(S210.KL104_0) && g.GX_001_Antrieb_einschalten_verzoegert);
      M.m15.kor(c, hIstGespannt && breite < param('MIN_BALKBREDD_MATT') && g.GX_001_Automatik);
      M.m16.kor(c, toleranzH && g.GX_001_Automatik);
      M.m17.kor(c, toleranzV && g.GX_001_Automatik);
      const qm278 = c.m.kvitterad(278);
      M.m24.kor(c, qm278 && param('MATTTOLERANS') > 20 && g.GX_001_Automatik);
      M.m25.kor(c, qm278 && param('S210_FENSTER_HOEHE') > 20 && g.GX_001_Automatik);

      // ── Lichtschranke prüfen (M285) ──
      qm.set(285, c.m.aktiv(285) && !b526 && k285.ar('S0', 'S10'));
      if (quitt) lichtschrankenfehler = false;
      if (k285.ar('S0')) zaehler = 0;
      if (rZaehlen.kor(k285.ar('S1'))) zaehler++;
      const handH =
        lasX(c, 'GVX_210_Taste_Spannung_Horizontal_spannen') || lasX(c, 'GD_001_Softkey_horizontal_Spannen') ||
        lasX(c, 'GVX_210_Taste_Spannung_Horizontal_oeffnen') || lasX(c, 'GD_001_Softkey_horizontal_Loesen');
      if (handH) k285.aterstall(nu, 'horisontal handknapp');
      tonWarten.kor(k285.ar('S3'), nu, param('S210_M285_WARTEN_MS'));
      k285.scan(c, nu);
      const vSpannenPruefen = k285.ar('S1');
      const vLoesenPruefen = k285.ar('S2');

      // ── Spannung horizontal (84418–84646) ──
      const freigabeH = tillatet(c, 'HORIZONTAL_210_X1');
      const tasteHSp = lasX(c, 'GVX_210_Taste_Spannung_Horizontal_spannen') || lasX(c, 'GD_001_Softkey_horizontal_Spannen');
      const tasteHLo = lasX(c, 'GVX_210_Taste_Spannung_Horizontal_oeffnen') || lasX(c, 'GD_001_Softkey_horizontal_Loesen');
      mHSpannen = (c.m.aktiv(292) || c.m.aktiv(293) || (tasteHSp && hand) || (mHSpannen && !mHLoesen)) && freigabeH;
      kollisionH = tasteHSp && driftPa && !freigabeH;
      // Y512 kräver Nullkanten framme 500 ms (förra scanens värde – 5001 körs efter 5000)
      const y512 = mHSpannen && freigabeH && nkIstVorn;
      const tH = dim === 2 ? param('S210_HORIZONTAL_GESPANNT_2_MS') : param('S210_HORIZONTAL_GESPANNT_1_MS');
      tonHGespannt.kor(y512 && !y511f && !s511, nu, tH);
      // "spänd" kräver avslutad vertikalavlastning om vertikalen spänns (vertikalens värden från förra scanen)
      hIstGespannt = tonHGespannt.q && (vEntlastet || !mVSpannen);
      qm.set(292, c.m.aktiv(292) && hIstGespannt);
      const oeffnenFehlspannung = c.larm.ar('001/22') && quitt;
      mHLoesen = (tasteHLo && hand) || c.m.aktiv(294) || oeffnenFehlspannung || ((mHLoesen || s511) && !mHSpannen);
      const y511 = mHLoesen;
      qm.set(294, c.m.aktiv(294) && s511);

      // ── Rollenbremse (84683–84717): SET av M298, RESET av M299 (reset vinner) ──
      if ((lasX(c, 'GVX_210_Taste_Spannung_Rollenbremse_ein') && hand) || c.m.aktiv(298)) bremse = true;
      const bremseZu = tonBremseZu.kor(bremse, nu, param('S210_BREMSE_MS'));
      qm.set(298, c.m.aktiv(298) && bremseZu);
      if ((lasX(c, 'GVX_210_Taste_Spannung_Rollenbremse_aus') && hand) || c.m.aktiv(299)) bremse = false;
      const bremseOffen = tonBremseOffen.kor(!bremse, nu, param('S210_BREMSE_MS'));
      qm.set(299, c.m.aktiv(299) && bremseOffen);

      // ── Spannung vertikal (84862–85060) ──
      const freigabeV = tillatet(c, 'VERTIKAL_210_X1');
      const tasteVSp = lasX(c, 'GVX_210_Taste_Spannung_Vertikal_spannen') || lasX(c, 'GD_001_Softkey_vertikal_Spannen');
      const tasteVLo = lasX(c, 'GVX_210_Taste_Spannung_vertikal_oeffnen') || lasX(c, 'GD_001_Softkey_vertikal_Loesen');
      mVSpannen = ((tasteVSp && hand) || c.m.aktiv(295) || c.m.aktiv(293) || vSpannenPruefen || (mVSpannen && !mVLoesen)) && freigabeV;
      const lage = param('S210_VERTIKAL_ENTLASTEN');
      const ltEin = lage === 1 ? ltVertikalGespannt / 2 : ltVertikalGespannt;
      const ltAus = lage === 1 ? param('S210_ENTLASTEN_AUS_1_MS') : lage === 2 ? param('S210_ENTLASTEN_AUS_2_MS') : param('S210_ENTLASTEN_AUS_0_MS');
      tonEntlastenEin.kor(mVSpannen && y512, nu, ltEin);
      entlastenEin = (tonEntlastenEin.q || entlastenEin) && !entlastenAus && !vEntlastet && mVSpannen;
      tonEntlastenAus.kor(entlastenEin && (y513f || lage === 1), nu, ltAus);
      entlastenAus = (tonEntlastenAus.q || entlastenAus) && !vEntlastet && mVSpannen;
      vEntlastet = (entlastenAus || vEntlastet) && mVSpannen && y512;
      kollisionV = tasteVSp && driftPa && !freigabeV;
      const y514 = mVSpannen && !entlastenEin && freigabeV;
      ltVertikalGespannt = dim === 2 ? param('S210_VERTIKAL_GESPANNT_2_MS') : param('S210_VERTIKAL_GESPANNT_1_MS');
      vIstGespannt = tonVGespannt.kor((y514 || entlastenEin) && !y513f, nu, ltVertikalGespannt);
      qm.set(295, c.m.aktiv(295) && (vIstGespannt || !freigabeV));
      mVLoesen = (tasteVLo && hand) || c.m.aktiv(297) || vLoesenPruefen || oeffnenFehlspannung || (mVLoesen && !mVSpannen);
      const y513 = mVLoesen || (entlastenEin && lage !== 1);
      vIstOffen = tonVOffen.kor(y513, nu, param('S210_VERTIKAL_GELOEST_MS'));
      qm.set(297, c.m.aktiv(297) && vIstOffen);

      // ── Beweglicher Anschlag / Nullkante (82678–82761) ──
      const freigabeNk = tillatet(c, 'NULLKANTE_FRAM_X1');
      const tasteNkVor = lasX(c, 'GVX_210_Taste_Beweglicher_Anschlag_vor');
      mNkVor = ((tasteNkVor && hand) || ((c.m.aktiv(286) || c.m.aktiv(293) || mHSpannen) && freigabeNk) || (mNkVor && !mNkZurueck)) && freigabeNk;
      kollisionNk = tasteNkVor && driftPa && !freigabeNk;
      const y532 = mNkVor && freigabeNk;
      const nkTon = tonNkVorn.kor(y532 && nkInZu, nu, param('S210_NULLKANTE_VORN_MS'));
      nkIstVorn = nkInZu && nkTon;
      qm.set(286, c.m.aktiv(286) && (nkIstVorn || !freigabeNk));
      // QM293: Weinmann – sista skrivaren (Nullkante) vinner; rättat – alla tre ventiler
      const qm293 = rattad('QM293_SISTA_SKRIVAREN') ? y512 && y514 && y532 : y532;
      qm.set(293, c.m.aktiv(293) && qm293);
      mNkZurueck = (lasX(c, 'GVX_210_Taste_Beweglicher_Anschlag_zurueck') && hand) || c.m.aktiv(287) || ((mNkZurueck || s531) && !mNkVor);
      const y531 = mNkZurueck && !y512; // förregling NULLKANTE_TILLBAKA med denna scans Y512
      qm.set(287, c.m.aktiv(287) && s531);
      M.m7.kor(c, (y531f && !s531) || (y532f && s531));

      // ── Mätning bredd/höjd (82848–82921, 83049–83112) ──
      const rawB = io.n(S210.A546_BREITE) & 0xffff;
      const rawH = io.n(S210.A541_HOEHE) & 0xffff;
      breite = Math.round(rawB / (param('S210_GETRIEBEFAKTOR_BREITE') / 10)) + param('S210_OFFSET_BREITE');
      hoehe = Math.round(rawH / (param('S210_GETRIEBEFAKTOR_HOEHE') / 10)) + param('S210_OFFSET_HOEHE');
      c.delat.set('GAD_210_Balkenbreite', breite);
      c.delat.set('GAD_210_Balkenhoehe', hoehe);
      c.delat.set('V.E.SPS_62', hoehe);
      const bor = bormatt(c);
      if (tonHMess.kor(hIstGespannt, nu, param('S210_MESSUNG_VERZ_MS')) && g.GX_001_Automatik) {
        toleranzH = !tillatet(c, 'MATT_BREDD');
      } else toleranzH = false;
      if (c.m.aktiv(283)) {
        unterdruecken = true;
        qm.set(283, true);
      }
      if (rY512.kor(y512) || rY511.kor(y511)) unterdruecken = false;
      if (unterdruecken) toleranzH = false;
      if (tonVMess.kor(vIstGespannt, nu, param('S210_MESSUNG_VERZ_MS')) && g.GX_001_Automatik && !g.GX_001_Simulation) {
        toleranzV = Math.abs(hoehe - bor.hojd) > param('S210_FENSTER_HOEHE');
      } else toleranzV = false;
      if (toleranzH) laggFeedhold(c, 'BE2+BE3', `210 Toleranzfehler Breite: ${breite} mm mot ${bor.bredd} mm (82910–82921)`);
      if (toleranzV) laggFeedhold(c, 'BE2+BE3', `210 Toleranzfehler Höhe: ${hoehe} mm mot ${bor.hojd} mm (83101–83112)`);

      // ── Spånskjutaren (84029–84345) ──
      // Oscillator (1 s / 1 s) och räknare för extra skjutning under fräsning
      ton1s.kor(ton2s.q, nu);
      ton2s.kor(!ton1s.q, nu);
      const verktyg = lasTal(c, 'SpindleToolData_1_1_D_ToolIdentifier');
      const pv = verktyg === 215 ? param('S210_SCHIEBERINTERVALL_WALZE') : param('S210_SCHIEBERINTERVALL_REST');
      const spindelLaeuft = !io.x(sp('S3', 'STILLA')) && io.x(sp('S3', 'START'));
      const cu = ton1s.q && g.X_017_Wert_Override_Poti > 100 && spindelLaeuft && !g.GX_001_Zyklus_angehalten;
      if (ctuCv >= pv || rFraesQ) ctuCv = 0;
      else if (cu && !ctuCuForra) ctuCv++;
      ctuCuForra = cu;
      extraSchieben = ctuCv >= pv || (extraSchieben && !vorne(c));
      rFraesQ = rFraes.kor(spindelLaeuft);
      const freigabeSchVor = tillatet(c, 'SPANSKJUTARE_FRAM');
      const freigabeSchZur = tillatet(c, 'SPANSKJUTARE_TILLBAKA');
      const rest3 = param('S210_REST_AUFSAEGEN_EIN') >= 3;
      const skVor = lasX(c, 'GX_001_Softkey_Spaeneentsorgung_vor');
      const skZur = lasX(c, 'GX_001_Softkey_Spaeneentsorgung_zurueck');
      const handVor = lasX(c, 'GVX_210_Taste_Spaeneschieber_vor') || (skZur && !rest3) || (skVor && rest3);
      const handZur = lasX(c, 'GVX_210_Taste_Spaeneschieber_zurueck') || (skVor && !rest3) || (skZur && rest3);
      kollisionSch = handVor && driftPa && !freigabeSchVor;
      mSchVor = (kSch.ar('S010', 'S035', 'S040') || (handVor && hand) || (mSchVor && !mSchZurueck)) && freigabeSchVor;
      const schVor = mSchVor && !mSchZurueck;
      mSchZurueck =
        (kSch.ar('S030', 'S015', 'S020') || (handZur && hand) || (rFraesQ && !extraSchieben) || ((mSchZurueck || hinten(c)) && !mSchVor)) &&
        freigabeSchZur;
      const schZurueck = mSchZurueck && !schVor;
      tonSchVor.kor(schVor && !vorne(c), nu, param('S210_SCHIEBER_UEBERWACHUNG_MS'));
      tonSchZurueck.kor(schZurueck && !hinten(c), nu, param('S210_SCHIEBER_UEBERWACHUNG_MS'));
      if (kSch.ar('S000')) {
        fehlerVor = false;
        fehlerZurueck = false;
      }
      if (!g.GX_001_Zyklus_stop) {
        kSch.aterstall(nu, 'Zyklus Stopp');
        schReset = true;
      } else schReset = false;
      if (c.m.aktiv(290) || extraSchieben) lxM290 = true;
      if (c.m.aktiv(291)) lxM291 = true;
      else if (hinten(c)) lxM291 = false;
      if (vorne(c)) m290SchieberVorne = true;
      if (c.m.aktiv(290)) m290SchieberVorne = false;
      if (m290SchieberVorne && hinten(c)) {
        m290SchieberVorne = false;
        lxM290 = false;
      }
      if (kSch.ar('S000')) {
        if (c.m.aktiv(288)) [m288Aktiv, m289Aktiv, m290Aktiv, m291Aktiv] = [true, false, false, false];
        else if (c.m.aktiv(289)) [m288Aktiv, m289Aktiv, m290Aktiv, m291Aktiv] = [false, true, false, false];
        else if (lxM290) [m288Aktiv, m289Aktiv, m290Aktiv, m291Aktiv] = [false, false, true, false];
        else if (lxM291) [m288Aktiv, m289Aktiv, m290Aktiv, m291Aktiv] = [false, false, false, true];
        else [m288Aktiv, m289Aktiv, m290Aktiv, m291Aktiv] = [false, false, false, false];
      }
      kSch.scan(c, nu);
      qm.set(288, c.m.aktiv(288) && m288Aktiv && vorne(c));
      qm.set(289, c.m.aktiv(289) && m289Aktiv && hinten(c));
      qm.set(290, c.m.aktiv(290) && !kSch.ar('S000'));
      qm.set(291, c.m.aktiv(291) && !kSch.ar('S000'));
      // Meddelanden 3–5 (Fehler_Meldungen_5004, 83668–83722)
      m3q = ton3.kor(((schVor && !vorne(c)) || m3q) && !quitt, nu, param('S210_SCHIEBER_MELDUNG_MS')) || (kSch.ar('S020') && hinten(c));
      m4q = ton4.kor(((schZurueck && !hinten(c)) || m4q) && !quitt, nu, param('S210_SCHIEBER_MELDUNG_MS')) || (kSch.ar('S040') && vorne(c));
      m5q = ton5.kor(((vorne(c) && hinten(c)) || m5q) && !quitt, nu);
      M.m3.kor(c, m3q);
      M.m4.kor(c, m4q);
      M.m5.kor(c, m5q);
      const y571 = rest3 ? schZurueck : schVor;
      const y572 = rest3 ? schVor : schZurueck;

      // ── Utgångar (PIQ_210_*) ──
      io.skriv(S210.Y511_H_AUF, y511);
      io.skriv(S210.Y512_H_ZU, y512);
      io.skriv(S210.Y513_V_AUF, y513);
      io.skriv(S210.Y514_V_ZU, y514);
      io.skriv(S210.Y515_BREMSE, bremse);
      io.skriv(S210.Y531_NK_ZURUECK, y531);
      io.skriv(S210.Y532_NK_VOR, y532);
      io.skriv(S210.Y571_ZUFUHRSEITE, y571);
      io.skriv(S210.Y572_ABFUHRSEITE, y572);
      nkInZu = y532;

      // ── Gränssnitt (Typ_R) ──
      const fel = Object.values(M).some((x) => x.q);
      sattX(c, 'GX_210_Fehler', fel);
      sattX(c, 'GX_210_Beweglicher_Anschlag_ist_vorn', nkIstVorn);
      sattX(c, 'GX_210_Spannung_Horizontal_ist_gespannt', hIstGespannt);
      sattX(c, 'GX_210_Spannung_vertikal_ist_gespannt', vIstGespannt);
      sattX(c, 'GX_210_Spannung_Horizontal_Toleranzfehler', toleranzH);
      sattX(c, 'GX_210_Spannung_Vertikal_Toleranzfehler', toleranzV);
      sattX(c, 'X_210_IN_Spaeneschieber_Grundstellung', hinten(c));
      // Till 470:s kollisionsboxar (94650–94709, 94859–94860)
      sattX(c, 'GX_210_Merker_Spannung_vertikal_spannen', mVSpannen);
      sattX(c, 'GX_210_Spannung_vertikal_ist_offen', vIstOffen);
      sattX(c, 'GX_210_Spannung_Horizontal_ist_offen', s511);
      sattX(c, 'GX_210_OUT_Spanner_1_horizontal_zu', y512);
      sattX(c, 'GX_210_Beweglicher_Anschlag_ist_hinten', s531);
      sattX(c, 'GX_210_OUT_beweglicher_Anschlag_schliessen', y532);
      sattX(c, 'GX_210_IN_Spaeneschieber_vorne', vorne(c));
      sattX(c, 'GX_210_IN_Spaeneschieber_hinten', hinten(c));
      sattX(c, 'GX_001_Spaeneschieber_Zufuhrseite', y571);
      c.delat.set('V.E.SPS_59', b526 ? 0 : 1);
    },
  };
}
