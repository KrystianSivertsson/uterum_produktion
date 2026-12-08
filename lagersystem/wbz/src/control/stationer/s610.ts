/**
 * Modul 610 – Zufuhr: X1-griparen, inmatningsrullbanans anslagslister, hållcylindern,
 * avtryckarrullen och mätfärdernas signalväg (K522/K523). Källa: 01 §4 (m610.md),
 * PLC F_610_* (96346–98502), PIQ_610_* (109609–109718).
 *
 * Inga stegkedjor hos Weinmann – bara Merker-par med självhållning (01 §4.3). Ordningen inom
 * scanen följer CMU_610_5000_01 (59378–59386) + CMU_610_Rolle_Horizontal (59460–59462):
 *   Anschlagleiste, Anschlagleiste_vorn, Balken_eingelegt (M278), Fehler_Meldungen,
 *   Lichtschranke_pruefen (M465), Spannen_horizontal, Zufuhr_Messfahrt, Bremszylinder,
 *   Fehler_Meldung_5003 (25), Rolle_Horizontal.
 * Värden som en POU läser innan de räknats i samma scan är förra scanens, som i PLC:n.
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, TOF, F_TRIG } from '../../core/iec.ts';
import type { MBuss } from '../mbuss.ts';
import { param } from '../../model/parametrar.ts';
import { DELAT, Meldung, l001, lasX, parameterFix, sattX, vinter } from '../lagen.ts';
import { bormatt, schwingeXe, sweX1, tillatet, x1 } from '../forreglingar.ts';
import { rattad } from '../avvikelser.ts';

export const S610 = {
  S511_GESPANNT: 'IX_24V_Z2_610_S511',
  S512_GELOEST: 'IX_24V_Z2_610_S512',
  S514_LIST_UNTEN: 'IX_24V_Z2_610_S514',
  S516_LIST_VORN_UNTEN: 'IX_24V_Z2_610_S516',
  S518_BREMSZYL_UNTEN: 'IX_24V_Z2_610_S518',
  B523_BALKENENDE: 'IX_24V_Z2_610_B523',
  S561_ROLLE_GND: 'IX_24V_Z2_610_S561',
  KL104_0: 'IX_EKN_Z2_610_KL104_0',
  Y511_SPANNEN: 'QX_24N_Z2_610_Y511',
  Y512_LOESEN: 'QX_24N_Z2_610_Y512',
  Y513_LIST_AUF: 'QX_24N_Z2_610_Y513',
  Y514_LIST_AB: 'QX_24N_Z2_610_Y514',
  Y515_VORN_AUF: 'QX_24N_Z2_610_Y515',
  Y516_VORN_AB: 'QX_24N_Z2_610_Y516',
  Y518_BREMSZYL_AUF: 'QX_24V_Z2_610_Y518',
  K522_INVERTIEREN: 'QX_24V_Z2_610_K522',
  Y561_ROLLE_VOR: 'QX_24N_Z2_610_Y561',
  /** Sitter på 210-noden men styrs av 610 (98470 → PIQ_210 107936). */
  K523_UMSCHALTEN: 'QX_24V_G2_210_K523',
} as const;

const BREDDKLASSER = ['50mm_bis_100mm', '101mm_bis_150mm', '151mm_bis_200mm', '201mm_bis_250mm', '251mm_bis_300mm', '301mm_bis_350mm', '351mm_bis_400mm', '401mm_bis_450mm'];

parameterFix({ namn: 'S610_GESPANNT_1_MS', fix: 'GET_610_Vorschub_horizontal_gespannt_1', standard: 2000, enhet: 'ms', kalla: '01 §4.4.1, PLC 98190', text: 'X1 "spänd" efter (normal dimension, utan vinterläge)' });
parameterFix({ namn: 'S610_GESPANNT_2_MS', fix: 'GET_610_Vorschub_horizontal_gespannt_2', standard: 600, enhet: 'ms', kalla: '01 §4.4.1, PLC 98192', text: 'X1 "spänd" efter (reducerad dimension)' });
parameterFix({ namn: 'S610_GESPANNT_WINTER_MS', fix: 'GET_610_Vorschub_horizontal_gespannt_Winterb', standard: 1700, enhet: 'ms', kalla: '01 §4.4.1, PLC 98202', text: 'Tillägg till X1-spänntiden i vinterläge (ger 3700 ms)' });
parameterFix({ namn: 'S610_GELOEST_MS', fix: 'GET_610_Vorschub_horizontal_geloest', standard: 6000, enhet: 'ms', kalla: '01 §4.4.1, PLC 98264', text: 'X1 "öppen" (frigivning för anslagslisterna) efter' });
BREDDKLASSER.forEach((k, i) =>
  parameterFix({ namn: `S610_X1_BREITE_${i + 1}_MS`, fix: `GET_610_X1_Greifer_horizontal_gespannt_${k}`, standard: 2000, enhet: 'ms', kalla: '01 §4.4.1, PLC 98158–98183', text: `X1 spänntid breddklass ${k} (bara Reduzierte_Balkendimension = 3)` }),
);
parameterFix({ namn: 'S610_ANSCHLAGLEISTE_OBEN_MS', fix: 'GET_610_Anschlagleiste_oben', standard: 2000, enhet: 'ms', kalla: '01 §4.4.2, PLC 96566', text: 'Huvudlisten "uppe" efter (ingen övre givare)' });
parameterFix({ namn: 'S610_ANSCHLAGLEISTE_VORN_OBEN_MS', standard: 1000, enhet: 'ms', kalla: 'GTW_610_Anschlagleiste_vorn_oben – saknas i fixdata, standard 1 s (48582)', text: 'Främre listen "uppe" efter' });
parameterFix({ namn: 'S610_QM467_VERZ_MS', standard: 3500, enhet: 'ms', kalla: 'F_610_Anschlagleiste TON_Anschlag_unten_verzoegert t#3500ms (96595–96601)', text: 'M467 kvitteras så länge efter S514' });
parameterFix({ namn: 'S610_BREMSZYL_OBEN_MS', fix: 'GET_610_Bremszylinder_oben', standard: 500, enhet: 'ms', kalla: '01 §4.4.4, PLC 97218', text: 'Hållcylindern "uppe" efter' });
parameterFix({ namn: 'S610_ROLLE_VORNE_MS', standard: 500, enhet: 'ms', kalla: 'F_610_Rolle_Horizontal 97896 (hårdkodat)', text: 'Avtryckarrullen "framme" efter' });
parameterFix({ namn: 'S610_MESSFAHRT_UMSCHALTZEIT_MS', fix: 'GET_610_Zufuhr_Messfahrt_Umschaltzeit', standard: 1100, enhet: 'ms', kalla: '01 §4.4.6, PLC 98459', text: 'Kvittensfördröjning efter byte av mätläge (K522/K523)' });
parameterFix({ namn: 'S610_DIAGNOSE_LOESEN_MS', fix: 'GET_610_Diagnose_horizontal_loesen', standard: 5000, enhet: 'ms', kalla: '01 §4.5, PLC 97495', text: 'Fel 610/1 efter' });
parameterFix({ namn: 'S610_DIAGNOSE_ANSCHLAG_MS', fix: 'GET_610_Diagnose_Anschlagleiste_ab', standard: 6000, enhet: 'ms', kalla: '01 §4.5, PLC 97516', text: 'Fel 610/4 efter' });
parameterFix({ namn: 'S610_ENTLASTEN_EIN_MS', standard: 400, enhet: 'ms', kalla: 'F_610_Spannen_horizontal TON_Entlasten_ein t#400ms', text: 'M475: griparen lös så länge' });
parameterFix({ namn: 'S610_ENTLASTEN_AUS_MS', standard: 800, enhet: 'ms', kalla: 'F_610_Spannen_horizontal TON_Entlasten_aus t#800ms', text: 'M475: griparen spänd igen så länge innan kvittens' });
parameterFix({ namn: 'BETRIEBSART_ANSCHLAGLEISTEN', fix: 'GED_001_Betriebsart_Anschlagleisten', standard: 1, enhet: '0/1', kalla: '01 §3.6, §4.6', text: '1 = anslagslisterna upp vid grundläge/vändning' });
parameterFix({ namn: 'S610_GRUNDSTELLUNG_GREIFER_MM', standard: 0, enhet: 'mm', kalla: 'GD_610_Zufuhr_Grundstellung_Greifer = 0 (43697, skrivs aldrig)', text: 'Huvudlisten sänks automatiskt när X1 < värdet − 600' });

/** Breddklass 0..7 för spänntiden, −1 = ELSE (2000 ms). Weinmann har luckor vid 251/301/351/401 mm. */
export function breddklass(b: number, rattat: boolean): number {
  if (b >= 50 && b <= 100) return 0;
  const grans = rattat ? [100, 150, 200, 250, 300, 350, 400] : [100, 150, 200, 251, 301, 351, 401];
  // klass i+1: (grans[i], (i+3)·50]  → >100–150, >150–200, >200–250, >251–300 …
  for (let i = 0; i < 7; i++) if (b > grans[i]! && b <= (i + 3) * 50) return i + 1;
  return -1;
}

/** Sätt begärd reducerad hastighet för en axel (FC_10_SetReducedSpeedAxe) – sekvensen läser. */
export function sattReducerad(c: Styrkontext, axel: 'X1' | 'X2', v: boolean): void {
  const r = (c.delat.get(DELAT.REDUCERAD) as Record<string, boolean> | undefined) ?? {};
  r[axel] = v;
  c.delat.set(DELAT.REDUCERAD, r);
}

export function skapa610(m: MBuss): Styrningsdel {
  // Griparen
  let mSpannen = false;
  let mLoesen = false;
  let entlastenEin = false;
  let entlastenFertig = false;
  const tonGespannt = new TON(3700);
  const tonGeloest = new TON(6000);
  const tonEntlastenEin = new TON(400);
  const tonEntlastenAus = new TON(800);
  let gespannt = false; // GX_610_Vorschub_horizontal_gespannt
  let geloest = false; // GX_610_Vorschub_horizontal_geloest (6 s)
  // Huvudlisten
  let mListAuf = false;
  let mListAb = false;
  let freigabeAufForra = false;
  const tonListOben = new TON(2000);
  const tonListUnten = new TON(3500);
  const ton253 = new TON(5700);
  // Främre listen
  let mVornAuf = false;
  let mVornAb = false;
  const tonVornOben = new TON(1000);
  // Hållcylindern
  let mBzAuf = false;
  let mBzAb = false;
  const tonBzOben = new TON(500);
  // Rullen
  let mRolleVor = false;
  let mRolleGnd = false;
  const tonRolleVorne = new TON(500);
  const tonRolleY561 = new TON(500);
  // Mätfärd
  let suchfahrtArt = 0;
  let suchfahrtArtAlt = 0;
  const tofArtAenderung = new TOF(1100);
  // M278 / M465
  const fTaster = new F_TRIG();
  let lichtschrankenfehler = false;
  const qm = new Map<number, boolean>();
  // Meddelanden
  const M = {
    m1: new Meldung('610/1', 'tonMedHall', 5000),
    m2: new Meldung('610/2', 'tonMedHall', 5000),
    m3: new Meldung('610/3', 'niva'),
    m4: new Meldung('610/4', 'niva'),
    m5: new Meldung('610/5', 'tonSedanHall', 3000),
    m6: new Meldung('610/6', 'tonSedanHall', 5000),
    m25: new Meldung('610/25', 'tonMedHall', 5000),
    m253: new Meldung('610/253', 'niva'),
  };
  const ton4_1 = new TON(6000);
  const ton4_2 = new TON(6000);
  let m4_1 = false;
  let m4_2 = false;

  const reg = (nr: number, text: string) => m.registrera(nr, { station: '610', text, kvittens: () => qm.get(nr) === true });
  reg(278, 'Balken eingelegt: B513 (500 ms) AND skenor nere AND M277 ej (2 s) AND (Quertransport på OR Zyklus-Start) – 97029–97035');
  reg(450, 'Rolle vor: Merker + 500 ms – 97929');
  reg(451, 'Rolle Grundstellung: S561 – 97930');
  reg(454, 'X1 Spanner offen: S512 – 97267');
  reg(456, 'Holz-Haltezylinder ab: S518 – 97268');
  reg(457, 'Holz-Haltezylinder auf: NOT S518 (bara med öppen gripare) – 97269');
  reg(458, 'X1 spannen: 3700 ms AND NOT S511 (bara med lister nere) – 98230');
  reg(459, 'X1 öffnen: S512 eller (6 s + S518) – 98268');
  reg(462, 'Messfahrt 1 "suche Balkenende vorwärts": 1,1 s efter lägesbyte – 98481');
  reg(463, 'Messfahrt 2 "fahre zum Balkenanfang": 1,1 s efter lägesbyte – 98488');
  reg(464, 'Messfahrt 3 "suche Balkenende rückwärts": 1,1 s efter lägesbyte – 98495');
  reg(465, 'Lichtschranke Balkenende prüfen: B523 fri (annars fel 610/3) – 97772');
  reg(466, 'Anschlagleiste auf: direkt när 618 finns – 96570');
  reg(467, 'Anschlagleiste ab: S514 i 3,5 s – 96599');
  reg(468, 'Anschlagleiste vorn auf: 1 s eller auto-ned-villkor – 96823');
  reg(469, 'Anschlagleiste vorn ab: S516 – 96842');
  reg(475, 'Greifer entlasten: 400 ms lös + 800 ms spänd (direkt om ej spänd) – 98325');

  return {
    namn: '610',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const hand = g.GX_001_Hand;
      const quitt = g.GX_001_Taste_Stoerung_Quittieren;
      const s511 = io.x(S610.S511_GESPANNT);
      const s512 = io.x(S610.S512_GELOEST);
      const s514 = io.x(S610.S514_LIST_UNTEN);
      const s516 = io.x(S610.S516_LIST_VORN_UNTEN);
      const s518 = io.x(S610.S518_BREMSZYL_UNTEN);
      const b523 = io.x(S610.B523_BALKENENDE);
      const s561 = io.x(S610.S561_ROLLE_GND);
      const y511f = io.x(S610.Y511_SPANNEN);
      const y512f = io.x(S610.Y512_LOESEN);
      const y513f = io.x(S610.Y513_LIST_AUF);
      const y514f = io.x(S610.Y514_LIST_AB);
      const y515f = io.x(S610.Y515_VORN_AUF);
      const y516f = io.x(S610.Y516_VORN_AB);
      const y518f = io.x(S610.Y518_BREMSZYL_AUF);
      const y561f = io.x(S610.Y561_ROLLE_VOR);
      const pos = x1(c);
      const swe = sweX1();
      const bA = param('BETRIEBSART_ANSCHLAGLEISTEN') === 1;
      const rollgang = lasX(c, 'X_618_IN_Rollgang_belegt');
      qm.clear();

      // ── Anschlagleiste (96346–96629) ──
      // Meddelande 253 (förra scanens Merker och frigivning)
      const fel253 = rattad('MELDUNG_610_253')
        ? ((lasX(c, 'GVX_610_Taste_Vorschub_horizontal_spannen') && hand) || c.m.aktiv(458) || (mSpannen && !mLoesen)) && !s514
        : (lasX(c, 'GVX_610_Taste_Vorschub_horizontal_spannen') && hand) || c.m.aktiv(458) || (mSpannen && !mLoesen && !s514);
      const pt253 = vinter() ? 4000 + param('S610_GESPANNT_WINTER_MS') : 4000;
      const greiferOffen = geloest;
      M.m253.kor(c, ton253.kor((mListAuf && freigabeAufForra && !greiferOffen) || fel253, nu, pt253));
      const anschlagAb = (b523 || mSpannen) && pos < param('S610_GRUNDSTELLUNG_GREIFER_MM') - 600;
      const gndAuf = bA && lasX(c, 'X_618_Ist_in_GND_Fahrt');
      const ukAuf = bA && lasX(c, 'X_618_Ist_in_Umkant_Fahrt');
      mListAuf =
        ((lasX(c, 'GVX_610_Taste_Anschlagleiste_auf') && hand) ||
          (c.m.aktiv(466) && !rollgang) ||
          (lasX(c, 'X_618_BU_Balken_umkanten') && ukAuf) ||
          (lasX(c, 'X_618_Schritt_Stopper_auf') && gndAuf) ||
          lasX(c, 'X_618_Anschlagleisten_auf') ||
          lasX(c, 'X_618_BU_Schritt_Vereinzelung_GND') ||
          (mListAuf && !mListAb)) &&
        greiferOffen;
      // Y513 = Merker_auf AND Freigabe_auf (S561) AND Greifer_offen (6 s) – förregling LIST_UPP
      let y513 = mListAuf && tillatet(c, 'LIST_UPP');
      const listOben = tonListOben.kor(y513 && !y514f && !s514, nu, param('S610_ANSCHLAGLEISTE_OBEN_MS'));
      // QM466: Weinmann – "OR X_618_Zufuhr_Automatisch_5000_00" (= TRUE) gör kvittensen direkt
      qm.set(466, c.m.aktiv(466) && (listOben || !rattad('QM466_UTAN_RORELSE') || rollgang));
      mListAb =
        (lasX(c, 'GVX_610_Taste_Anschlagleiste_ab') && hand) || c.m.aktiv(467) || lasX(c, 'X_618_Anschlagleisten_ab') || anschlagAb || ((mListAb || s514) && !mListAuf);
      let y514 = mListAb;
      if (rattad('LISTER_BADA_SPOLAR')) {
        y513 = y513 && !mListAb;
        y514 = mListAb && !mListAuf;
      }
      const tUnten = tonListUnten.kor(s514, nu, param('S610_QM467_VERZ_MS'));
      qm.set(467, c.m.aktiv(467) && s514 && tUnten);
      freigabeAufForra = s561;

      // ── Anschlagleiste vorn (96636–96869) ──
      const vornAb = mSpannen && pos > swe - 4000 && !(pos > schwingeXe() + param('X1_FREIGABE_EINFOERDERN_TILLAGG_MM'));
      mVornAuf =
        (lasX(c, 'GVX_610_Taste_Anschlagleiste_vorn_auf') && hand) ||
        c.m.aktiv(468) ||
        (lasX(c, 'X_618_Schritt_Stopper_auf') && gndAuf) ||
        lasX(c, 'X_618_Anschlagleisten_auf') ||
        lasX(c, 'X_618_BU_Schritt_Vereinzelung_GND') ||
        (mVornAuf && !mVornAb);
      let y515 = mVornAuf && tillatet(c, 'LIST_VORN_UPP');
      // Samma TON-instans anropas två gånger (96744, 96818) – det andra anropet gäller.
      const vornOben = tonVornOben.kor(y515 && !y516f && !s516, nu, param('S610_ANSCHLAGLEISTE_VORN_OBEN_MS'));
      qm.set(468, c.m.aktiv(468) && (vornOben || vornAb));
      mVornAb = (lasX(c, 'GVX_610_Taste_Anschlagleiste_vorn_ab') && hand) || c.m.aktiv(469) || vornAb || ((mVornAb || s516) && !mVornAuf);
      let y516 = mVornAb;
      if (rattad('LISTER_BADA_SPOLAR')) {
        y515 = y515 && !mVornAb;
        y516 = mVornAb && !mVornAuf;
      }
      qm.set(469, c.m.aktiv(469) && s516);

      // ── Balken eingelegt, M278 (96877–97059, med 618) ──
      sattX(c, 'X_618_Merker_Zufuhr_Balken_einfoerdern', fTaster.kor(c.m.aktiv(278) && quitt));
      const quer = c.delat.get('EX_618_Automatischer_Quertransport_ein');
      qm.set(
        278,
        c.m.aktiv(278) &&
          rollgang &&
          lasX(c, 'X_618_Schwinge_alle_unten') &&
          !g.GX_001_M277_steht_an &&
          g.GX_001_M277_steht_nicht_an_verzoegert &&
          ((quer === undefined ? true : quer === true) || g.GX_001_Taste_Zyklus_start),
      );

      // ── Fehler_Meldungen_5000_01 (97490–97560) ──
      M.m1.kor(c, (y512f && !s512) || (y511f && s512), param('S610_DIAGNOSE_LOESEN_MS'));
      M.m2.kor(c, y511f && s511);
      M.m3.kor(c, lichtschrankenfehler);
      m4_1 = ton4_1.kor(((y514 && !s514) || (y513 && s514) || (m4_1 && !quitt)) && g.GX_001_Antrieb_ist_ein_verzoegert, nu, param('S610_DIAGNOSE_ANSCHLAG_MS'));
      m4_2 = ton4_2.kor(((y516 && !s516) || (y515 && s516) || (m4_2 && !quitt)) && g.GX_001_Antrieb_ist_ein_verzoegert, nu, param('S610_DIAGNOSE_ANSCHLAG_MS'));
      M.m4.kor(c, m4_1 || m4_2);
      M.m5.kor(c, !io.x(S610.KL104_0) && g.GX_001_Antrieb_einschalten_verzoegert);
      M.m6.kor(c, (!y518f && !s518) || (y518f && s518 && g.GX_001_Grundstellungsfahrt_laeuft));

      // ── Lichtschranke prüfen, M465 (97718–97786) ──
      qm.set(465, c.m.aktiv(465) && !b523);
      if (c.m.aktiv(465) && b523) lichtschrankenfehler = true;
      if (quitt) lichtschrankenfehler = false;

      // ── Spannen horizontal (97943–98368) ──
      const tasteSp = lasX(c, 'GVX_610_Taste_Vorschub_horizontal_spannen');
      mSpannen = ((tasteSp && hand) || c.m.aktiv(458) || (mSpannen && !mLoesen)) && tillatet(c, 'X1_SPANNA_LISTER');
      const y511 = mSpannen && !entlastenEin;
      const bor = bormatt(c);
      const dim = param('REDUZIERTE_BALKENDIMENSION');
      let tSp: number;
      if (dim === 2) tSp = param('S610_GESPANNT_2_MS');
      else if (dim === 3) {
        const k = breddklass(bor.bredd, rattad('BREDDKLASSER_LUCKOR'));
        tSp = k < 0 ? 2000 : param(`S610_X1_BREITE_${k + 1}_MS`);
      } else tSp = param('S610_GESPANNT_1_MS');
      if (vinter()) tSp += param('S610_GESPANNT_WINTER_MS');
      // Merker lösen och Y512 räknas efter TON:en i PLC:n (98249–98261); TON:en ser förra
      // scanens Y512 (98209). Rättad variant (M475_GESPANNT_GLAPP) använder denna scans Y512.
      const mLoesenNy = (lasX(c, 'GVX_610_Taste_Vorschub_horizontal_loesen') && hand) || c.m.aktiv(459) || ((mLoesen || s512) && !mSpannen);
      const y512 = mLoesenNy || entlastenEin;
      const y512ForTon = rattad('M475_GESPANNT_GLAPP') ? y512 : y512f;
      // TON: (Y511 AND NOT Y512) OR entlasten_ein
      gespannt = tonGespannt.kor((y511 && !y512ForTon) || entlastenEin, nu, tSp) && !s511;
      qm.set(458, c.m.aktiv(458) && gespannt);
      sattReducerad(c, 'X1', gespannt && !tillatet(c, 'FULL_HASTIGHET'));
      mLoesen = mLoesenNy;
      geloest = tonGeloest.kor(y512, nu, param('S610_GELOEST_MS'));
      qm.set(459, c.m.aktiv(459) && ((s518 && geloest) || s512));
      if (!g.GX_001_CNC_PRG_laeuft) c.delat.set('V.E.SPS_51', gespannt ? 1 : 0);
      // Greifer entlasten (M475)
      entlastenEin = gespannt && c.m.aktiv(475) && !entlastenFertig;
      const tEin = tonEntlastenEin.kor(y512 && entlastenEin, nu, param('S610_ENTLASTEN_EIN_MS'));
      entlastenFertig = tEin || (entlastenFertig && c.m.aktiv(475));
      const tAus = tonEntlastenAus.kor(y511 && entlastenFertig, nu, param('S610_ENTLASTEN_AUS_MS'));
      qm.set(475, c.m.aktiv(475) && (tAus || !gespannt));

      // ── Zufuhr Messfahrt (98376–98502) ──
      if (c.m.aktiv(462)) suchfahrtArt = 1;
      if (c.m.aktiv(463)) suchfahrtArt = 2;
      if (c.m.aktiv(464)) suchfahrtArt = 4;
      const aenderung = suchfahrtArt !== suchfahrtArtAlt;
      const tofQ = tofArtAenderung.kor(aenderung, nu, param('S610_MESSFAHRT_UMSCHALTZEIT_MS'));
      suchfahrtArtAlt = suchfahrtArt;
      const k523 = (suchfahrtArt & 2) !== 0 && (suchfahrtArt & 1) === 0 && (suchfahrtArt & 4) === 0;
      const k522 = (suchfahrtArt & 4) !== 0 && (suchfahrtArt & 2) === 0;
      qm.set(462, c.m.aktiv(462) && !tofQ);
      qm.set(463, c.m.aktiv(463) && !tofQ);
      qm.set(464, c.m.aktiv(464) && !tofQ);

      // ── Bremszylinder / Haltezylinder (97066–97275) ──
      const bzOben = tonBzOben.kor(mBzAuf, nu, param('S610_BREMSZYL_OBEN_MS'));
      mBzAuf =
        ((lasX(c, 'GVX_610_Taste_Holz_Bremszylinder_auf') && hand) ||
          c.m.aktiv(457) ||
          lasX(c, 'X_618_Anschlagleisten_ab') ||
          lasX(c, 'X_618_Schwingen_ab') ||
          (mBzAuf && !mBzAb)) &&
        tillatet(c, 'HALLCYLINDER_UPP');
      mBzAb =
        ((lasX(c, 'GVX_610_Taste_Holz_Bremszylinder_ab') && hand) ||
          lasX(c, 'X_618_Schritt_Stopper_auf') ||
          lasX(c, 'X_618_BU_Balken_umkanten') ||
          (mBzAb && !mBzAuf) ||
          (g.GX_001_CNC_PRG_laeuft && !hand && !rollgang) ||
          c.m.aktiv(456)) &&
        !c.m.aktiv(457);
      qm.set(454, c.m.aktiv(454) && s512);
      qm.set(456, c.m.aktiv(456) && s518);
      qm.set(457, c.m.aktiv(457) && !s518);
      const y518 = mBzAuf && !mBzAb;

      // ── Rolle horizontal: meddelande 25 (97321–97361) och logik (97793–97935) ──
      const freigabeFel = g.GX_001_Steuerung_ist_ein && g.X_012_IN_Rueckmeldung_Antrieb_ein;
      M.m25.kor(c, (!y561f && !s561 && freigabeFel) || (y561f && s561 && g.X_012_IN_Rueckmeldung_Antrieb_ein && freigabeFel));
      const rolleVorne = tonRolleVorne.kor(mRolleVor, nu, param('S610_ROLLE_VORNE_MS'));
      mRolleVor = (lasX(c, 'GVX_610_Taste_Rolle_vor') && hand) || c.m.aktiv(450) || (mRolleVor && !mRolleGnd);
      mRolleGnd = (lasX(c, 'GVX_610_Taste_Rolle_Grundstellung') && hand) || c.m.aktiv(451) || (mRolleGnd && !mRolleVor);
      // Frigivning: båda listerna nere (Typ_R.X_610_Anschlagleiste_unten/_vorn_unten = S514/S516)
      const y561 = mRolleVor && tillatet(c, 'RULLE_FRAM');
      const y561Ton = tonRolleY561.kor(y561, nu, param('S610_ROLLE_VORNE_MS'));
      qm.set(450, c.m.aktiv(450) && (rattad('QM450_PA_MERKER') ? y561Ton : rolleVorne));
      qm.set(451, c.m.aktiv(451) && s561);

      // ── Utgångar (PIQ_610_5000_01 109621–109629, PIQ_610_5003_00 109711) ──
      io.skriv(S610.Y511_SPANNEN, y511);
      io.skriv(S610.Y512_LOESEN, y512);
      io.skriv(S610.Y513_LIST_AUF, y513);
      io.skriv(S610.Y514_LIST_AB, y514);
      io.skriv(S610.Y515_VORN_AUF, y515);
      io.skriv(S610.Y516_VORN_AB, y516);
      io.skriv(S610.Y518_BREMSZYL_AUF, y518);
      io.skriv(S610.K522_INVERTIEREN, k522);
      io.skriv(S610.K523_UMSCHALTEN, k523);
      io.skriv(S610.Y561_ROLLE_VOR, y561);

      // ── Gränssnitt (Typ_R) ──
      sattX(c, 'GX_610_Fehler', Object.values(M).some((x) => x.q));
      sattX(c, 'GX_610_Vorschub_horizontal_geloest', geloest);
      sattX(c, 'GX_610_Vorschub_horizontal_gespannt', gespannt);
      sattX(c, 'X_610_Anschlagleiste_oben', listOben);
      sattX(c, 'X_610_Anschlagleiste_unten', s514);
      sattX(c, 'X_610_Anschlagleiste_vorn_oben', vornOben);
      sattX(c, 'X_610_Anschlagleiste_vorn_unten', s516);
      sattX(c, 'X_610_Rolle_Grundstellung', s561);
      sattX(c, 'X_610_Holz_Bremszylinder_oben', bzOben);
      sattX(c, 'X_610_Rolle_vorne', rolleVorne);
      c.delat.set('V.E.SPS_61', b523 ? 1 : 0);
      c.delat.set('LB_Suchfahrt_Art', suchfahrtArt);
    },
  };
}
