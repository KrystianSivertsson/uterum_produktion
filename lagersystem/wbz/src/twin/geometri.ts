/**
 * Linjens geometri för tvillingen.
 *
 * KOORDINATER
 *  u  linjekoordinat längs maskinen (mm), positiv i balkens flödesriktning (från 618 mot 710).
 *     Nollpunkten väljs så att X1-ljustastern B523 ligger på u = X1:s ärvärde (definition).
 *     Då blir HOMAG:s längdformel exakt: rålängd = P7[10] − MESS_B526 + P7[13]
 *     = 14 966 − mätvärde − 550 (t5Rt_3 N0433, 01 §9.3 p. 9) om B526 ligger på u = 14 966.
 *  v  tvärläge på 618-bordet (mm). v = 0 är stopparnas linje, v > 0 bortåt från rullbanan.
 *     En balk på bordet upptar [v, v + bredd]. På 710 betyder v = 0 "i linjen", v = 1 "utskjuten".
 *  z  höjd över maskinbädden (mm). Balken ligger på z ∈ [0, höjd].
 *
 * Märkning: [V] = verifierat i källan (rapport + avsnitt / fixdata / NC-rad), [T] = valt värde
 * eller tolkning som inte går att härleda ur maskinkopian. Varje [T] är ett antagande som ska
 * kontrolleras på maskinen (01 §13 p. 3).
 */

import { axeldata, fixEller } from '../model/maskin.ts';

// ── Axelgränser (data/axlar.json = NC f1, 04 §5.1) ─────────────────────────────

/** X1 positiv mjukvarugräns +SWE.X [V axlar.json, f1 "13.5m Zufuhr"]. */
export const X1_SWE_PLUS = axeldata('X1').gransPlusMm ?? 14570.1;
/** X1 negativ mjukvarugräns −SWE.X [V axlar.json]. */
export const X1_SWE_MINUS = axeldata('X1').gransMinusMm ?? -195.1;
/** X2 mjukvarugränser [V axlar.json]. */
export const X2_SWE_PLUS = axeldata('X2').gransPlusMm ?? 2720.1;
export const X2_SWE_MINUS = axeldata('X2').gransMinusMm ?? -195.1;

// ── NC-konstanter (t5Parameter_3, 04 §4.3, 01 §10.2) ───────────────────────────

/** V.E.P7[34] "Differenz Spindelmitte zum X2 Greifer, wenn dieser auf V.E.P7[49] steht" = 315 [V t5Parameter_3 N0046]. */
export const P7_34_SPINDEL_TILL_X2 = 315;
/** V.E.P7[49] "min. Abstand X2-Spanner beim Bearbeiten GND Stellung X2" = 430 = V.S.X2_GND [V t5Parameter_3 N0062/N0162]. */
export const P7_49_X2_GND = 430;
/** V.E.P7[58] "Abstand Vorderkante Abfuhrtisch zur Spindelmitte" = 315 [V t5Parameter_3 N0072]. */
export const P7_58_TABELL710_TILL_SPINDEL = 315;
/** V.E.P7[19] minsta trä i X2-griparen = 80 mm [V t5Parameter_3 N0029] (NC-regel, inte fysik). */
export const P7_19_MIN_TRA_X2 = 80;

// ── Mätljustastrar och X1 ───────────────────────────────────────────────────────

/** B523 sitter på X1-släden: u(B523) = X1 + 0 (definition av u, se ovan). */
export const B523_OFFSET_X1 = 0;
/**
 * B526 "Balkenanfang erkannt" i 210 på u = GED_001_Distanz_X_Null_zum_Lichttaster_vorn = 14 966
 * [V fixdata f2_s "Abstand der Mess-Lichttaster X", → V.E.P7[10], t5Rt_3 N0433].
 */
export const U_B526 = fixEller('GED_001_Distanz_X_Null_zum_Lichttaster_vorn', 14966);
/**
 * Grepp på balken: X1 kör till MESS + P7[13] efter sökfärden mot balkänden
 * (t5Rt_3 N0049/N0096). P7[13] = GED_001_Greiferposition_auf_dem_Holz = −550 [V fixdata f2_s].
 * Med u(B523) = X1 ligger balkens bakände då på u = X1 + 550.
 */
export const P7_13_GREPP = fixEller('GED_001_Greiferposition_auf_dem_Holz', -550);
/**
 * X1-klons utsträckning relativt X1 (mm). [T] Härlett ur två villkor:
 *  - t5Rt_3 N0225/N0233: med P7[13] = −10 hamnar "ganzer Zufuhrgreifer aufs Holz" → klon börjar strax
 *    framför B523 (bakkant ≥ +10 mm);
 *  - X1 får inte gå in i 210:s spärrzon (SWE+ − 448, 01 §5.8) → klons framkant ska ligga bakom B526
 *    när X1 = SWE+ − 448: 14 122 + 820 = 14 942 < 14 966.
 * Med standardgreppet (−550) ligger 820 − 550 = 270 mm trä i klon.
 */
export const X1_KLO_BAK = 20;
export const X1_KLO_FRAM = 820;
/** X1:s grundläge V.S.X1_GND = V.A.+SWE.X − 450 [V upg\.set_variablen_achsen N0017, 01 §4.1]. */
export const X1_GND = X1_SWE_PLUS - 450;
/** Spärrzon X1 ↔ 210-spännare/Nullkante: de sista 448 mm före SWE+ [V GED_470_X_Achse_*_Laenge_Sperrbereich_X, 01 §5.3.1]. */
export const X1_SPARR_210 = fixEller('GED_470_X_Achse_Horizontalspanner_Laenge_Sperrbereich_X', 448);
/** V.E.53 = 448 + 10: NC:s "gueltiger maximaler Fahrweg X vor der Spannung" [V 01 §5.2]. */
export const VE53_MAX_FAHRWEG = X1_SPARR_210 + 10;
/** Lyftskenornas spärrzon Xe = SWE+ − 900 [V GED_470_X_Achse_Schwinge_auto_Zufuhr_Laenge_Sperrbereich_X, 01 §3.3.1]. */
export const X1_XE_SCHWINGE = X1_SWE_PLUS - fixEller('GED_470_X_Achse_Schwinge_auto_Zufuhr_Laenge_Sperrbereich_X', 900);
/** 618 får mata in när X1 > Xe + 350 = SWE+ − 550 [V 01 §3.3.1 LX_Freigabe_einfoerdern, rad 99962]. */
export const X1_FRIGIV_INMATNING = X1_XE_SCHWINGE + 350;

// ── 210 huvudspänning ──────────────────────────────────────────────────────────

/**
 * Spännarnas och nollkantens område i u: från B526 och 300 mm framåt [T: t5Rt_3 N0405–N0406 kör in balken 150 och
 * sedan 300 mm förbi B526 och spänner först där ("Spannen 1"), så backarna ligger inom B526 … B526 + 300; 09 §7:
 * t5FrTah fräser med 106/102 i spindelns X-läge (B526 + 589,4) med 210 stängd och nollkanten framme, utan krock].
 * Tidigare 400 [T] gav krockar med snedställd 102 (C2 ≠ 0/90) och 106 mot ändytan (spetsen på B526 + 394,5).
 */
export const U_210_START = U_B526;
export const U_210_SLUT = U_B526 + 300;
/** Horisontalspännarens öppna läge (mm från Nullkanten) [T: ≥ GED_210_Balkenbreite_Wert_ab_dem_offen_gilt = 440, 01 §5.4]. */
export const W210_OPPEN = 460;
/** Horisontalspännarens helt stängda läge utan balk [T: < 45 mm ger fel 210/15]. */
export const W210_STANGD = 10;
/** Vertikalspännarens öppna höjd [T: > GED_210_Balkenhoehe_Wert_ab_dem_vertikal_als_offen_gilt = 190 och > max höjd 200]. */
export const H210_OPPEN = 250;
/** Vertikalspännarens lägsta läge utan balk [T]. */
export const H210_STANGD = 10;
/** Rörliga anslagets (Nullkante) slag: står den bak mäts bredden så mycket för stort [T]. */
export const NULLKANT_SLAG = 20;
/** Analogvärdets skalning: råvärde = (mått − offset) × Getriebefaktor/10 [V 01 §5.4, F_210_Check_Balkenbreite 82849–82855]. */
export const GETRIEBE_BREDD = fixEller('GER_210_Getriebefaktor_Balkenbreite', 655) / 10;
export const OFFSET_BREDD = fixEller('GED_210_Balkenbreite_Offset', 30);
export const GETRIEBE_HOJD = fixEller('GER_210_Getriebefaktor_Balkenhoehe', 655) / 10;
export const OFFSET_HOJD = fixEller('GED_210_Balkenhoehe_Offset', -85);

// ── Bearbetningsplatsen ────────────────────────────────────────────────────────

/**
 * Nollpunktsförskjutningen W i X: verktygens X-referens (spindelcentrum, OffsetX = 0) ligger 589,4 mm
 * förbi B526 [V cnc\table.ini anslag 1 XPOS = 589,4 = P41 (04 §5.2); t5Rt_3 N0359/N0402
 * "G00 X=0−[V.G.NP_AKT.W[0]−V.G.WZ_AKT.V[0]]+5" = framkanten 5 mm förbi B526. Samma modell som
 * sekvensens geoD() i src/job/maskindata.ts; T: tecknet på verktygets offset].
 */
export const NP_X = 589.4;
/** Nollkanten (anslaget) i Y: balken ligger på verktygs-Y [886,5 … 886,5 + bredd] [V table.ini YPOS = 886,5 = P42; T riktning]. */
export const NP_Y = 886.5;
/** Spindelcentrum (BE3) i u = B526 + W [V table.ini, se NP_X]. */
export const U_SPINDEL = U_B526 + NP_X;
/** Sågens verktygsoffset X/Y/Z [V tools.xml verktyg 20/21 OffsetX = −53, OffsetY = 570,85, OffsetZ = −210,06]. */
export const SAG_OFFSET_X = -53;
export const SAG_OFFSET_Y = 570.85;
export const SAG_OFFSET_Z = -210.06;
/** Klingans mittplan ligger hVersats från vridpunkten längs normalen [T: tools.xml MaxHorizontalOffset = WZ_INFO[17], src/job/cam/kinematik.ts]. */
export const SAG_HVERSATS = 107.55;
/**
 * Sågens vridpunkt (C-axeln) i u = B526 + W − OffsetX [T: tecknet som i sekvensens geoD(), src/job/maskindata.ts].
 * Klingans mittplan ligger SAG_HVERSATS från vridpunkten längs klingans normal (CAM:s kinematik, src/job/cam/kinematik.ts):
 * vid rakt kap med α = −90 (C1 = 90,019) på u = U_SAG + 107,55, med α = 90 (C1 = 270,019) på U_SAG − 107,55.
 */
export const U_SAG = U_B526 + NP_X - SAG_OFFSET_X;
/** Klingans diameter 555 mm [V tools.xml verktyg 20 "automatisch schwenkbare Saege d=555", 02 §8.1]. */
export const SAG_DIAMETER = 555;
export const SAG_RADIE = SAG_DIAMETER / 2;
/** Snittbredd [T: tools.xml verktyg 20 Radius 5,4 tolkat som klingans tjocklek; sekvensens SAG_KERF]. */
export const SAG_SNITTBREDD = 5.4;
/**
 * Z1 = vridpunktens höjd − OffsetZ: klingans centrum ligger på z = Z1 + OffsetZ (−210,06) över bädden och stående
 * klingas underkant på z = Z1 − 210,06 − 277,5 (CAM:s kinematik, src/job/cam/kinematik.ts). Z1 166,9 … 870,1
 * [V axlar.json] → underkant −320,7 … +382,5.
 */
export const SAG_UNDERKANT_OFFSET = SAG_RADIE - SAG_OFFSET_Z;
/**
 * Z2 = spindelnosens (verktygets mätlinje) höjd över bädden; verktygsspetsen = Z2 − verktygets längd
 * ur tools.xml (CAM:s kinematik: Z2 − GEO_BORD_Z + OffsetZ − L, OffsetZ = 0 för de vertikala verktygen).
 * Z2 84,9 … 753,1 [V axlar.json], "Spindel oben" 750 [V 02 §15.1].
 */
export const SPINDEL_NOS_OFFSET = 0;
export const VERKTYG_LANGD_STANDARD = 192;

// ── X2 och 710 ─────────────────────────────────────────────────────────────────

/**
 * X2-griparens referens (klons kant mot spindeln) i u:
 * u = U_SPINDEL + P7[34] + (X2 − P7[49]) [V formeln: avståndet spindelmitt–X2-gripare är 315 när X2 = 430; T: U_SPINDEL].
 */
export function x2RefU(x2: number): number {
  return U_SPINDEL + P7_34_SPINDEL_TILL_X2 + (x2 - P7_49_X2_GND);
}
/** X2-klons längd i u [T]. */
export const X2_KLO_LANGD = 250;
/** 710-bordets framkant = spindelmitt + P7[58] [V formel, T: U_SPINDEL]. Sammanfaller med X2-griparen i grundläge. */
export const U_710_START = U_SPINDEL + P7_58_TABELL710_TILL_SPINDEL;
/** 710-bordets slut [T: linjen är ca 30,6 m, 00 §1]. */
export const U_710_SLUT = 30000;
/** 710-rullbromsens läge i u [T]. */
export const U_BROMS710 = U_710_START + 150;
/** X2 vertikalspännare kolliderar med sågen vid X2 ≤ 428 [V GED_470_Saege_X2_Spanner_Xe, 01 §6.4.2]. */
export const X2_SAG_XE = fixEller('GED_470_Saege_X2_Spanner_Xe', 428);
/** Klaffar och utskjutare bara när X2 < 450 [V GED_470_X2_Achse_und_auto_Abfuhr_Xa, 01 §6.4.5–6]. */
export const X2_ABFUHR_XA = fixEller('GED_470_X2_Achse_und_auto_Abfuhr_Xa', 450);
/**
 * X2-klons backar som kollisionskroppar börjar så långt bortom griparens referens att sågen inte når dem när
 * X2 ≥ X2_SAG_XE: PLC-boxen #7 Saege_und_X2_Spanner gäller hela sågens område (Y1 −155…2000, Z1 0…866) men bara
 * X2 ≤ 428 [V 02 §4.2, GED_470_Saege_X2_Spanner_Xe], och F_470_Kollisionsabstand räknar sågens utbredning till
 * klingans radie och vridpunktens avstånd (√(105² + 275²) ≈ 294 + 100) [V 02 §2.5]. Med referensen U_SPINDEL + 315 och
 * sågen på U_SAG når klingan (stående, snett mot balken, centrum nere vid bädden) ≈ 40 mm in i klon vid X2 = 428 – backarnas läge och mått är [T], PLC:ns gräns
 * [V], så backarna flyttas så mycket (Abnahme_WBS #0: kärven 3-020-1 med stående klinga 26° mot balken och centrum
 * 42 mm under bädden snuddade den öppna backen med X2 på 430). Griparens område för greppet (x2KloU) är oförändrat.
 */
export function x2BackarFram(): number {
  // Klingans längsta räckvidd längs balken från vridpunkten: centrum hVersats längs normalen plus radien längs snittlinjen.
  return Math.max(0, U_SAG + Math.hypot(SAG_HVERSATS, SAG_RADIE) + SAG_SNITTBREDD / 2 - x2RefU(X2_SAG_XE));
}
/** X2-griparens öppna bredd och vertikala öppna höjd [T: > max bredd 455 / > max höjd 200]. */
export const X2_KLO_OPPEN = 480;
export const X2_VERT_OPPEN = 250;
/**
 * Klornas och spännarnas backar som kollisionskroppar för verktygen (bearbetning.ts kloldador) [T: måtten finns
 * inte i maskinkopian]: tjocklek tvärs balken och högsta höjd över bädden.
 */
export const KLO_TJOCKLEK = 40;
export const KLO_HOJD = 120;

// ── 618 tvärtransport och 610 rullbana ─────────────────────────────────────────

/** Tvärtransportens utsträckning i u [T: optionen "WBX Automatische Zufuhr: 13m", 01 §3.1]. */
export const U_618_START = 0;
export const U_618_SLUT = 13750;
/**
 * Lyftskenornas lägen i u, 11 st [T: jämnt fördelade; den sista inom X1:s spärrzon Xe = SWE+ − 900 = 13 670].
 * Givarna S522–S526 (1–5) och S541–S546 (6–11) [V 01 §3.2].
 */
export const U_SCHWINGOR: readonly number[] = Array.from({ length: 11 }, (_, i) => 700 + i * 1295);
/** Där operatören lägger balkens framände på 618-bordet [T: mellan sista lyftskenan och X1_GND så att M465/B523 är fri vid X1_GND]. */
export const U_LAGG_FRAMANDE = 13700;
/** u-läget för 618-givarna B511/B512 och rullbanegivaren B513 [T: balkar ≥ 500 mm syns]. */
export const U_GIVARE_618 = 13200;
/** Stopparnas linje och B512:s tvärläge [T]. */
export const V_STOPPER = 0;
export const V_B512 = 20;
/** B511 "Lücke vorhanden" = belagd när nästa balk ligger närmare än så bakom balken vid stoppet [T: abstrakt luckgivare]. */
export const LUCKA_MIN = 30;
/** Bordets djup (största v) [T]. */
export const V_BORD_DJUP = 3000;
/** Där operatören lägger en ny balk (minsta v) [T]. */
export const V_LAGG = 600;
/** Bandets hastighet [T: ska nå stoppet inom 10 s (GET_618_Maximale_Bandvorlaufzeit) och ge lucka på 1,5–3 s backning]. */
export const V_BAND = 250;
/** Balkens v-läge när den ligger på rullbanan 610 [T, bara för ritning]. */
export const V_RULLBANA = -400;

/** Hållcylinderns (Holz-Bremszylinder) läge i u [T]. */
export const U_HALLCYLINDER = 13450;
/** X1-griparens öppna bredd [T: > max bredd 455]. */
export const X1_KLO_OPPEN = 480;
/**
 * Anslagslisternas utsträckning (bara ritning) [T, ur zongränserna i 610: huvudlisten spärrar inte när
 * X1 > SWE+ − 1300, den främre bara när X1 ≥ SWE+ − 1050 (01 §4.4.1)].
 */
export const U_LIST_HUVUD: readonly [number, number] = [300, X1_SWE_PLUS - 1300 + X1_KLO_BAK];
export const U_LIST_FRAM: readonly [number, number] = [X1_SWE_PLUS - 1050 + X1_KLO_FRAM, U_B526 - 20];

/** Spånskjutarens område under bearbetningsplatsen [T]. */
export const U_SPANSKJUTARE: readonly [number, number] = [U_210_SLUT, U_710_START];
/** Bitar kortare än så som inte hålls faller till spånbandet [V GED_001_Anschnitte_mit_Spaeneschieber_abtransportieren = 500, 01 §5.6]. */
export const KORT_BIT_FALLER = fixEller('GED_001_Anschnitte_mit_Spaeneschieber_abtransportieren', 500);

// ── Hjälpfunktioner för sekvensen (samma formler som HOMAG:s makron) ────────────

/** X1-klons område i u för ett X1-läge. */
export function x1KloU(x1: number): [number, number] {
  return [x1 + X1_KLO_BAK, x1 + X1_KLO_FRAM];
}
/** X2-klons område i u för ett X2-läge. */
export function x2KloU(x2: number): [number, number] {
  const r = x2RefU(x2);
  return [r, r + X2_KLO_LANGD];
}
/** Greppläge efter sökfärd mot balkänden: X1 = MESS + P7[13] [V t5Rt_3 N0049/N0096]. */
export function x1Grepplage(mattposBalkande: number): number {
  return mattposBalkande + P7_13_GREPP;
}
/** Rålängd ur mätningen mot B526: P8[6] = P7[10] − P8[1] + P7[13] [V t5Rt_3 N0433]. */
export function ralangd(mattposB526: number): number {
  return U_B526 - mattposB526 + P7_13_GREPP;
}
/** X1-läge som ställer balkens framände på u, för en balk som X1 greppat med standardgreppet. */
export function x1ForFramande(uFram: number, langd: number): number {
  return uFram - langd + P7_13_GREPP;
}

/** Linjens mått för gränssnittets ritning. */
export function geometriRitning(): Record<string, unknown> {
  return {
    enhet: 'mm',
    koordinater: {
      u: 'längs linjen, flödesriktning positiv; u(B523) = X1',
      v: '618-bordets tvärläge, 0 = stopparna',
      z: 'höjd över bädden',
    },
    linje: { start: U_618_START, slut: U_710_SLUT },
    station618: {
      u: [U_618_START, U_618_SLUT],
      djupV: V_BORD_DJUP,
      lyftskenor: U_SCHWINGOR,
      givare: { B511: { u: U_GIVARE_618, luckaMin: LUCKA_MIN }, B512: { u: U_GIVARE_618, v: V_B512 }, B513: { u: U_GIVARE_618, v: V_RULLBANA } },
      laggFramande: U_LAGG_FRAMANDE,
      bandHastighet: V_BAND,
    },
    station610: {
      listHuvud: U_LIST_HUVUD,
      listFram: U_LIST_FRAM,
      hallcylinder: U_HALLCYLINDER,
      x1: { min: X1_SWE_MINUS, max: X1_SWE_PLUS, gnd: X1_GND, kloRelX1: [X1_KLO_BAK, X1_KLO_FRAM], b523RelX1: B523_OFFSET_X1 },
      zoner: {
        schwingeXe: X1_XE_SCHWINGE,
        frigivInmatning: X1_FRIGIV_INMATNING,
        sparr210Fran: X1_SWE_PLUS - X1_SPARR_210,
        ve53: VE53_MAX_FAHRWEG,
      },
    },
    station210: { u: [U_210_START, U_210_SLUT], B526: U_B526, bredd: { oppen: W210_OPPEN }, hojd: { oppen: H210_OPPEN } },
    bearbetning: {
      sag: { u: U_SAG, diameter: SAG_DIAMETER, snittbredd: SAG_SNITTBREDD, underkantZ: `Z1 − ${SAG_UNDERKANT_OFFSET}` },
      spindel: { u: U_SPINDEL, nosZ: `Z2 − ${SPINDEL_NOS_OFFSET}` },
      spanskjutare: U_SPANSKJUTARE,
    },
    station710: {
      u: [U_710_START, U_710_SLUT],
      broms: U_BROMS710,
      x2: {
        min: X2_SWE_MINUS,
        max: X2_SWE_PLUS,
        gnd: P7_49_X2_GND,
        refU: `U_SPINDEL + ${P7_34_SPINDEL_TILL_X2} + (X2 − ${P7_49_X2_GND})`,
        refUVidX2Noll: x2RefU(0),
        kloLangd: X2_KLO_LANGD,
        sagXe: X2_SAG_XE,
        abfuhrXa: X2_ABFUHR_XA,
      },
    },
    formler: {
      ralangd: 'L = 14966 − MATTPOS(B526) + (−550)  (t5Rt_3 N0433)',
      grepp: 'X1 = MATTPOS(balkände) − 550  (t5Rt_3 N0096)',
    },
  };
}
