/**
 * Maskindata för jobbförberedelsen och sekvensen: gränser, spännstrategi, geometri och verktyg.
 * Allt är namngivna parametrar (ARKITEKTUR.md grundregel 5) med källa. Värden ur Weinmanns fixdata tas
 * via `fixdata:` så att de följer data/fixdata.json; NC-värden ur makrona i maskinkopian
 * `control\M1-C1\Data\cnc\upg\` anges som "makro Nnnnn".
 *
 * [T] = tolkat, inte provat på maskinen. Geometrin (GEO_*) är den egna styrningens modell av var verktygen
 * sitter relativt B526 och anslaget; den måste stämmas av mot tvillingens src/twin/geometri.ts.
 */

import { definieraParameter, param } from '../model/parametrar.ts';
import { axeldata } from '../model/maskin.ts';
import { SPINDEL_START, ursprungsplats } from './verktygstabell.ts';

// ── Gränser för jobbet (WuPWorks 4.10, WuPWorks.ini [WBZ], 06 §3.5; 07 §7.1 punkt 9) ──────────────────────

definieraParameter({
  namn: 'ANSKARNING',
  varde: 5,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] RohteilAnschnitt=5 (06 §3.5, 07 §3.8)',
  text: 'Anskärning av råämnets början (startkap)',
});
definieraParameter({
  namn: 'MIN_REST_SAGNING',
  varde: 700,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] MinRestlaengeNachSaegen=700 (06 §3.5) [T]',
  text: 'Minsta rest bakom ett sågsnitt för att X1 ska få hålla balken',
});
definieraParameter({
  namn: 'MIN_REST_BEARBETNING',
  varde: 1400,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] MinRestlaengeNachBearbeitung=1400 / BearbeitungGrenzeX1=1400 (06 §3.5) [T]',
  text: 'Minsta rest bakom en fräs-/borr-/märkbearbetning för att X1 ska få hålla balken',
});
definieraParameter({
  namn: 'SAG_KERF',
  varde: 5.4,
  enhet: 'mm',
  kalla: 'tools.xml verktyg 20 Radius=5.4 (arbete/nc-styrning/verktyg_tools_xml.csv); 07 §3.8 "kerf 5.4"',
  text: 'Sågklingans snittbredd',
});
definieraParameter({
  namn: 'X2_MIN_VIRKE',
  varde: 80,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0029 V.E.P7[19]=80 (01 §11.2)',
  text: 'Minsta virke i X2-griparen för att spänna',
});
definieraParameter({
  namn: 'X2_SPINDEL_AVSTAND',
  varde: 315,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0046 V.E.P7[34]=315 (Differenz Spindelmitte zum X2 Greifer, wenn dieser auf P7[49] steht)',
  text: 'Avstånd spindelmitt → X2-griparen när X2 står på X2_GND',
});
definieraParameter({
  namn: 'X2_GND',
  varde: 430,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0062 V.E.P7[49]=430 (min. Abstand X2-Spanner beim Bearbeiten GND Stellung X2)',
  text: 'X2:s grundläge och minsta läge under bearbetning',
});
definieraParameter({
  namn: 'X2_BACKLANGD',
  varde: 320,
  enhet: 'mm',
  kalla: 't5Bauteil_Abtransport_3 N0012 V.L.X2_LAENGE_SPANNBACKE=320',
  text: 'Längd på X2:s horisontella spännback',
});
definieraParameter({
  namn: 'SAG_BARA_NEDAT_BREDD',
  varde: 210,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0026 V.E.P7[16]=210 (max. Holzbreite um nur nach unten zu Saegen)',
  text: 'Över denna bredd sågas bara nedåt (dyksnitt) [T: tolkning av P7[16]]',
});
definieraParameter({
  namn: 'SAG_KEILE_ZERKLEINERN',
  varde: 400,
  enhet: 'mm',
  kalla: 'GED_131_Keil_aufsaegen = 400 → V.E.P7[86] (04 §8); t5Sg_3 N1333 "$IF V.E.P7[86]>100 (Keile zerkleinern"',
  text: 'Över 100: t5Sg_3 sågar ett snitt ovanifrån vars P1 ligger mer än 300 mm längre i +X än P4 i ordningen 4321 (cam/sagriktning.ts)',
});
definieraParameter({
  namn: 'REST_TILL_UTMATNING',
  varde: 15000,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0061 V.E.P7[99]=15000; t5Abtransport_Rest_3 N0155',
  text: 'Rest kortare än detta tas ut på utmatningssidan',
});
definieraParameter({
  namn: 'X1_SPARRZON_SPANNING',
  varde: 458,
  enhet: 'mm',
  kalla: '01 §10.2 V.E.53 = SPS_53 = 448 + 10 (GED_470_X_Achse_*_Laenge_Sperrbereich_X + 10)',
  text: 'X-väg framför spänningen (X1 stannar så här långt före +SWE vid överlämning)',
});
definieraParameter({
  namn: 'X1_GND_FRAN_SWE',
  varde: 450,
  enhet: 'mm',
  kalla: '.set_variablen_achsen N0017 V.S.X1_GND = V.A.+SWE.X − 450 (01 §4.1)',
  text: 'X1:s grundläge räknat bakåt från +SWE',
});
definieraParameter({
  namn: 'X1_LICHTTASTER_AVSTAND',
  varde: 14966,
  enhet: 'mm',
  kalla: 'fixdata GED_001_Distanz_X_Null_zum_Lichttaster_vorn (V.E.P7[10])',
  fixdata: 'GED_001_Distanz_X_Null_zum_Lichttaster_vorn',
  text: 'Avstånd X1-nolla → främre mätljustastern B526 (rålängdsformeln)',
});
definieraParameter({
  namn: 'X1_GREPP_PA_TRAET',
  varde: -550,
  enhet: 'mm',
  kalla: 'fixdata GED_001_Greiferposition_auf_dem_Holz (V.E.P7[13])',
  fixdata: 'GED_001_Greiferposition_auf_dem_Holz',
  text: 'Mått som X1 griper på balken (räknat från balkänden)',
});
definieraParameter({
  namn: 'X1_GREPP_TUNG_BALK',
  varde: -10,
  enhet: 'mm',
  kalla: 't5Rt_3 N0225/N0233 V.E.P7[13]=−10 (Ganzer Zufuhrgreifer aufs Holz)',
  text: 'Greppmått för tunna (h < 20) och tunga (b·h > 40 000) balkar',
});
definieraParameter({
  namn: 'X1_OVERLAMNING_KORR',
  varde: 1.0,
  enhet: 'mm',
  kalla: 'fixdata GED_001_Bescheisserle_beim_Uebergeben_10tel_mm = 10 (1/10 mm) → V.E.P7[7]/10 (t5Uebergeben_3 N0179)',
  text: 'Korrektion av X-läget vid överlämning X1 → X2',
});
definieraParameter({
  namn: 'KONTROLLMAT_BALKBORJAN',
  varde: 1,
  enhet: '0/1',
  kalla: 'fixdata GED_001_Balkenanfang_nochmal_messen (V.E.P7[12]); t5Rt_3 N0358–N0398',
  fixdata: 'GED_001_Balkenanfang_nochmal_messen',
  text: 'Kontrollera B526 efter mätfärden (fel mätning)',
});
definieraParameter({
  namn: 'TVARSNITT_REDUCERAD_HAST',
  varde: 26000,
  enhet: 'mm²',
  kalla: 'fixdata GED_001_Querschnitt_reduzierte_Geschwindigkeit (01 §9.4, §11.1)',
  fixdata: 'GED_001_Querschnitt_reduzierte_Geschwindigkeit',
  text: 'Över detta tvärsnitt (bredd·höjd) kör X1/X2 med reducerad hastighet',
});
definieraParameter({
  namn: 'X2_ABLAGGNINGSLAGE',
  varde: 500,
  enhet: 'mm',
  kalla: 'fixdata GED_710_Ablegeposition (V.E.P7[43]); t5Bauteil_Abtransport_3 N0017–N0028',
  fixdata: 'GED_710_Ablegeposition',
  text: 'Avläggningsläge för X2 (version 2, positionsgenaues Ablegen)',
});
definieraParameter({
  namn: 'X2_REST_UTSTICK',
  varde: 245,
  enhet: 'mm',
  kalla: 't5Abtransport_Rest_3 N0109 V.L.X2_REST=245',
  text: 'Typiskt utstick ur X2 vid bortforsling av rest',
});
definieraParameter({
  namn: 'X2_BROMS_MIN_LANGD',
  varde: 1600,
  enhet: 'mm',
  kalla: 't5Bauteil_Abtransport_3 N0113–N0116 (Bremse bara för delar ≥ 1600 mm)',
  text: 'Delar från denna längd läggs av med bromsen (M391)',
});
definieraParameter({
  namn: 'X2_VERRIEGELUNG_ABFUHR',
  varde: 449,
  enhet: 'mm',
  kalla: '01 §10.2 V.E.231 = P7[30] = 449 (Verriegelungsposition X2 mit Abfuhr)',
  text: 'Gräns för M386 i t5Uebergeben_3 N0159 och t5Abtransport_Rest_3 N0167',
});

// ── Hastigheter (F i m/min som i WBZ-MPR: F_="30.00" = 30 m/min, 04 §3.1) ──────────────────────────────

/** F (m/min) → mm/s. */
export function fTillMmS(f: number): number {
  return (f * 1000) / 60;
}

definieraParameter({
  namn: 'SAG_MATNING',
  varde: 30,
  enhet: 'm/min',
  kalla: 'MPR <153 NM="t5Sg_3" WZ="20" F_="30.00" (04 §3.1, takstol_andbit_56x225.MPR)',
  text: 'Sågens matning genom balken',
});
definieraParameter({
  namn: 'FRAS_DJUPSTEG',
  varde: 18,
  enhet: 'mm',
  kalla: '07 §5.3 (t5FrPP: djupet delas i steg, 18 mm i 4135.MPR) [T för t5FrTa]',
  text: 'Största djup per fräspass',
});
definieraParameter({
  namn: 'FRAS_STEGOVER',
  varde: 0.8,
  enhet: 'andel av diametern',
  kalla: 'Eget val (fas 1, förenklad fickfräsning – t5FrTa:s strategi är inte återskapad)',
  text: 'Sidosteg vid fickfräsning',
});
definieraParameter({
  namn: 'ANFAHR_Z',
  varde: 15,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0206 V.P.DIST_Z=15 (Anfahrdistanz beim Taschenfraesen)',
  text: 'Säkerhetsavstånd ovanför ytan före matning i Z',
});

// ── Geometri: verktygslinjer i X relativt B526, anslag i Y, bord i Z ──────────────────────────────────

definieraParameter({
  namn: 'GEO_NP_X',
  varde: 589.4,
  enhet: 'mm',
  kalla: 'cnc\\table.ini anslag 1 XPOS=589.4 = P41 (04 §5.2); t5Rt_3 N0401 "V.G.NP_AKT.W[0]<550 alte Lichtschrankenposition" [T]',
  text: 'Nollpunktsförskjutning W i X: B526 ligger så här långt före maskinens X-nolla',
});
definieraParameter({
  namn: 'GEO_NP_Y',
  varde: 886.5,
  enhet: 'mm',
  kalla: 'cnc\\table.ini anslag 1 YPOS=886.5 = P42 (04 §2.3, §5.2) [T: riktning]',
  text: 'Y-läget för balkens referenskant (anslaget/Nullkante) i Y1',
});
definieraParameter({
  namn: 'GEO_BORD_Z',
  varde: 0,
  enhet: 'mm',
  kalla: 'Eget antagande [T]: Z-axlarnas nolla i bordets/balkens underkant',
  text: 'Z-läge för balkens undersida i Z1/Z2-koordinater (verktygsspets)',
});
definieraParameter({
  namn: 'GEO_SAG_RADIE',
  varde: 277.5,
  enhet: 'mm',
  kalla: 'tools.xml verktyg 20 "automatisch schwenkbare Saege d=555"',
  text: 'Sågklingans radie',
});
definieraParameter({
  namn: 'GEO_SAG_C_NOLL',
  varde: -180.019,
  enhet: '°',
  kalla: 'tools.xml verktyg 20 OffsetC=−180.019; t5SgVEKTOR_3 N0014 V.E.SPS_91 = WZ_INFO[5]·10 [T]',
  text: 'C1-värde när sågbladet står vinkelrätt mot X (α = 90)',
});
definieraParameter({
  namn: 'GEO_SAG_A_GETRIEBE',
  varde: -6,
  enhet: '',
  kalla: 'fixdata GED_131_Getriebefaktor_Flex25_E1 (E1 = −6); t5SgVEKTOR_3 N0016/N0093 V.E.P7[77]',
  fixdata: 'GED_131_Getriebefaktor_Flex25_E1',
  text: 'Utväxling C → A när vektoraggregatets bult är inkopplad',
});
definieraParameter({
  namn: 'GEO_SAKER_Z1',
  varde: 870,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0164 V.S.Z1_GND=870',
  text: 'Sågens grundläge/säkra höjd Z1',
});
definieraParameter({
  namn: 'GEO_SAKER_Z2',
  varde: 752,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0165 V.S.Z2_GND=752',
  text: 'Spindelns grundläge/säkra höjd Z2',
});
definieraParameter({
  namn: 'GEO_Y3_GND',
  varde: 1770,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0169 V.S.Y3_GND=1770',
  text: 'Underflurenhetens grundläge Y3',
});
definieraParameter({
  namn: 'GEO_Z3_GND',
  varde: 157,
  enhet: 'mm',
  kalla: 't5Parameter_3 N0170 V.S.Z3_GND=157',
  text: 'Underflurenhetens grundläge Z3',
});
definieraParameter({
  namn: 'GEO_C1_GND',
  varde: -110,
  enhet: '°',
  kalla: 't5Parameter_3 N0166 V.S.C1_GND=−110',
  text: 'Sågens C-grundläge',
});
definieraParameter({
  namn: 'GEO_C2_GND',
  varde: 180,
  enhet: '°',
  kalla: 't5Parameter_3 N0167 V.S.C2_GND=180',
  text: 'Spindelns C-grundläge',
});
definieraParameter({
  namn: 'GEO_MARK_Z_OVAN',
  varde: 30,
  enhet: 'mm',
  kalla: 'Eget antagande [T]: markeraren (151) sänks med pneumatik M301; Z1 ställs så här högt över ytan',
  text: 'Z1-avstånd över ytan när markeraren sänks',
});
definieraParameter({
  namn: 'SPINDEL_VERKTYG_START',
  varde: SPINDEL_START.verktyg,
  enhet: 'verktyg',
  kalla: 'src/job/verktygstabell.ts: tools.xml 104 PlaceNumber −1 = i spindeln (2026-06-03)',
  text: 'Verktyget som antas sitta i spindeln när styrningen startar',
});

definieraParameter({
  namn: 'SPINDEL_WARMLAUF',
  varde: 1,
  enhet: '0/1',
  kalla:
    '.start1_k3 N0435–N0437 "Warmlaufen der Spindel" → L .SPDL_CHECK (2023-02-22). Hos Weinmann villkorat av V.E.CLEAN_CYC > 0, som PLC:n aldrig skriver (vevar1 rad 124, plc:47708) [T: när uppvärmningen ska köras]',
  text: 'Kör spindelns uppvärmning (.SPDL_CHECK) före delen när spindeln inte gått på länge',
});
definieraParameter({
  namn: 'SPINDEL_WARMLAUF_EFTER_H',
  varde: 8,
  enhet: 'h',
  kalla: 'plc:47784 GCW_250_VE_WARMUPCHECK "Warmlauf Spindel anfordern nach 8h"; spindelns bruksanvisning 9082516200 (02 §5.1: efter > 4 h stopp)',
  text: 'Uppvärmning krävs om spindeln inte varit uppe i varv på så här lång tid (och efter påslag)',
});

// Verktygsväxlarens lägen (02 §6.2, exchangepositions.xml ES 7) och .wz12t85-sekvensens hastigheter.
definieraParameter({ namn: 'WZW_FORVAXEL_Y', varde: 560, enhet: 'mm', kalla: '02 §6.2 PreChangePosition Y=560,0 (exchangepositions.xml ES 7)', text: 'Förväxelläge Y' });
definieraParameter({ namn: 'WZW_FORVAXEL_Z', varde: 730, enhet: 'mm', kalla: '02 §6.2 PreChangePosition Z=730,0 (= P904 i .wz12t85)', text: 'Förväxelläge Z' });
definieraParameter({ namn: 'WZW_VAXEL_Y', varde: 203.4, enhet: 'mm', kalla: '02 §6.2 ChangePosition Y=203,4', text: 'Växelläge Y' });
definieraParameter({ namn: 'WZW_VAXEL_Z', varde: 637.5, enhet: 'mm', kalla: '02 §6.2 ChangePosition Z=637,5 (= P905 i .wz12t85)', text: 'Växelläge Z' });
definieraParameter({ namn: 'WZW_C', varde: 180, enhet: '°', kalla: '02 §6.2 C=180 (Orientation 180 = "Y vorne", .wz12t85 N0132–N0136)', text: 'Spindelns C vid växling' });

// ── Härledda värden ─────────────────────────────────────────────────────────────────────────────────

/** Axelns mjukvarugränser (data/axlar.json ur NC f1, 04 §5.1). */
export function swe(axel: 'X1' | 'X2' | 'Y1' | 'Z1' | 'Z2' | 'C1' | 'C2' | 'A1' | 'Y3' | 'Z3'): { plus: number; minus: number } {
  const a = axeldata(axel);
  return { plus: a.gransPlusMm ?? Number.POSITIVE_INFINITY, minus: a.gransMinusMm ?? Number.NEGATIVE_INFINITY };
}

/** V.S.X1_GND = +SWE.X − 450 (.set_variablen_achsen N0017). */
export function x1Gnd(): number {
  return swe('X1').plus - param('X1_GND_FRAN_SWE');
}

/** Greppmått P7[13] för en balk (t5Rt_3 N0224–N0234). bredd/hojd = maskinens KP[3]/KP[4]. */
export function greppMatt(bredd: number, hojd: number): number {
  if (hojd < 20 || bredd * hojd > 40000) return param('X1_GREPP_TUNG_BALK');
  return param('X1_GREPP_PA_TRAET');
}

/**
 * Förväntat X1-läge när balkens framkant står vid B526: V.E.P8[1] = V.E.P7[10] − KP[2] + V.E.P7[13]
 * (t5Rt_3 N0165, simuleringsgrenen; samma samband som rålängdsformeln N0433).
 */
export function forvantatP8_1(ralangd: number, grepp: number): number {
  return param('X1_LICHTTASTER_AVSTAND') - ralangd + grepp;
}

/** Rålängd ur mätvärdet: V.E.P8[6] = V.E.P7[10] − V.E.P8[1] + V.E.P7[13] (t5Rt_3 N0433). */
export function ralangdUrMatning(p8_1: number, grepp: number): number {
  return param('X1_LICHTTASTER_AVSTAND') - p8_1 + grepp;
}

// ── Verktyg (tools.xml i maskinkopian, arbete/nc-styrning/verktyg_tools_xml.csv) ───────────────────────

export type Verktygslinje = 'sag' | 'spindel' | 'markare' | 'underflur';

export interface Verktyg {
  nr: number;
  text: string;
  /** 'sag' = BE2 såg (Y1/Z1/C1/A1), 'spindel' = BE3 (Y1/Z2/C2/S3), 'markare' = BE1/151 (Y1/Z1), 'underflur' = BE2_2/122 (Y3/Z3). */
  enhet: Verktygslinje;
  /**
   * Verktygsaxelns riktning i normalläget: 'ned' = vertikalt verktyg ovanifrån, 'horisontell' = vinkelaggregat
   * (axeln vågrät, riktningen ges av C2 + offsetC), 'upp' = underifrån (122), 'skiva' = sågklinga/skivfräs,
   * 'penna' = markerare (riktningen i markerarVinkel).
   */
  axel: 'ned' | 'horisontell' | 'upp' | 'skiva' | 'penna';
  /** Verktygstyp (WZ_INFO[6], tools.xml ToolTypeId): 142/135 såg, 1 schaftfräs, 2 laxstjärt, 4 horisontell fräs, 17 horisontell laxstjärt, 56 horisontell borr, 62 vertikal borr, 139 Flex5, 215 skivfräs, 300 märkare (04 §3.2). */
  typ: number;
  diameter: number;
  /** Skärande längd (EffectiveLength) – största djup. */
  skarlangd: number;
  /** Totallängd (Length) – för Z-kompensering. */
  langd: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** OffsetC (°): aggregatets vridning mot C-axelns nolla (tools.xml). */
  offsetC: number;
  /** Kollisionsradie/-längd för aggregatet/hållaren (tools.xml CollisionRadius/CollisionLength). */
  kollRadie: number;
  kollLangd: number;
  /** Växlare (tools.xml ChangerNumber): 1 = 12-platsers BE3, 11 = markerare, 12 = såg, 13 = underflur. */
  vaxlare: number;
  /** Ursprungsplats i 12-platsersväxlaren (src/job/verktygstabell.ts), 0 = fast verktyg, −1 = inte i magasinet. */
  plats: number;
  /** MaxFeed m/min. */
  maxMatning: number;
  varv: number;
  /** Flankvinkel (°) för laxstjärtsfräsar. */
  vinkel?: number;
  /**
   * tools.xml MaxHorizontalOffset = WZ_INFO[17] "Horizontales Versatzmass" (t5FrTah N0025/N0048, N0059): vinkelaggregatets
   * avstånd från C-axeln till verktygets bas (spetsen ligger hVersats + langd från C-axeln); sågen: vridpunktens avstånd
   * till klingans mittplan (t5SG_Vektorwerte_3 N0065 HORI_VERS). Saknas = 0.
   */
  hVersats?: number;
  /**
   * Största djup för skivfräsarna = tools.xml EffectiveRadius (102: 91, 62: 55): radien minus navet. `skarlangd` är
   * för dem skivans bredd (Width/EffectiveLength 50). WuPWorks kapar djupet här (t5FrTa N0321–N0325, t5FrRaum_Sp124
   * N0137–N0139; 09 §1.1, §6).
   */
  maxDjup?: number;
  /** Markerarens riktning (tools.xml Extras01): 0 = ovanifrån, 270 = framifrån, 180 = underifrån, 90 = bakifrån. */
  markerarVinkel?: number;
  /** tools.xml: false = finns i tabellen men används inte (66 ToolActive false, 33 PlaceNumber −1). */
  aktiv: boolean;
}

/**
 * Hela tools.xml (arbete/nc-styrning/verktyg_tools_xml.csv, 2026-06-03; 62 CollisionRadius 250 ur Maskin-PC 2026-11-30/D/
 * control/M1-C1/Data/cnc/db/tools.xml, ändrad på maskinen 2026-11-12/26) – EN tabell för planeraren, banbyggarna
 * (src/job/cam/) och tvillingen (src/twin/). Diameter = 2 × Radius; sågarna har klingan Ø555 (21 = samma klinga
 * för längdsnitt, Radius/Length ombytta i tools.xml), skivfräsarna 62/102 Ø300 (Radius 150).
 */
export const VERKTYG: Verktyg[] = [
  { nr: 20, text: 'automatisch schwenkbare Saege d=555', enhet: 'sag', axel: 'skiva', typ: 142, diameter: 555, skarlangd: 201, langd: 275, offsetX: -53, offsetY: 570.85, offsetZ: -210.06, offsetC: -180.019, kollRadie: 300, kollLangd: 300, vaxlare: 12, plats: 0, maxMatning: 30, varv: 3000, hVersats: 107.55, aktiv: true },
  { nr: 21, text: 'automatisch schwenkbare Saege fuer Laengsschnitte', enhet: 'sag', axel: 'skiva', typ: 135, diameter: 555, skarlangd: 201, langd: 275, offsetX: -53, offsetY: 570.85, offsetZ: -210.06, offsetC: -0.019, kollRadie: 300, kollLangd: 300, vaxlare: 12, plats: 0, maxMatning: 20, varv: 3000, hVersats: 107.55, aktiv: true },
  { nr: 31, text: 'Markierer 0 Grad (oben)', enhet: 'markare', axel: 'penna', typ: 300, diameter: 0, skarlangd: 0, langd: 65, offsetX: 23, offsetY: 998.5, offsetZ: -582, offsetC: 0, kollRadie: 50, kollLangd: 65, vaxlare: 11, plats: 0, maxMatning: 40, varv: 0, markerarVinkel: 0, aktiv: true },
  { nr: 32, text: 'Markierer 270 Grad (vorn)', enhet: 'markare', axel: 'penna', typ: 300, diameter: 0, skarlangd: 0, langd: 65, offsetX: 54, offsetY: 935.5, offsetZ: -580, offsetC: 0, kollRadie: 50, kollLangd: 65, vaxlare: 11, plats: 0, maxMatning: 40, varv: 0, markerarVinkel: 270, aktiv: true },
  { nr: 33, text: 'Markierer 180 Grad (unten)', enhet: 'markare', axel: 'penna', typ: 300, diameter: 0, skarlangd: 0, langd: 65, offsetX: 23, offsetY: 998.5, offsetZ: -582, offsetC: 0, kollRadie: 50, kollLangd: 65, vaxlare: 11, plats: -1, maxMatning: 40, varv: 0, markerarVinkel: 180, aktiv: false },
  { nr: 34, text: 'Markierer 90 Grad (hinten)', enhet: 'markare', axel: 'penna', typ: 300, diameter: 0, skarlangd: 0, langd: 65, offsetX: 36.5, offsetY: 1060, offsetZ: -580, offsetC: 0, kollRadie: 50, kollLangd: 65, vaxlare: 11, plats: 0, maxMatning: 40, varv: 0, markerarVinkel: 90, aktiv: true },
  { nr: 62, text: 'Unterflur Scheibenfraeser K:215 R:150 L:50', enhet: 'underflur', axel: 'skiva', typ: 215, diameter: 300, skarlangd: 50, langd: 50, offsetX: -358.5, offsetY: 146.6, offsetZ: -14, offsetC: 0, kollRadie: 250, kollLangd: 150, vaxlare: 13, plats: 0, maxMatning: 8, varv: 4000, maxDjup: 55, aktiv: true },
  { nr: 65, text: 'vertikaler Fraeser von unten d=16', enhet: 'underflur', axel: 'upp', typ: 1, diameter: 15.2, skarlangd: 55, langd: 136, offsetX: -135.5, offsetY: 449, offsetZ: -5.5, offsetC: 0, kollRadie: 8, kollLangd: 136, vaxlare: 13, plats: 0, maxMatning: 10, varv: 18000, aktiv: true },
  { nr: 66, text: 'Schwalbenschwanzfraeser von unten d=40/15 Grad', enhet: 'underflur', axel: 'upp', typ: 2, diameter: 40, skarlangd: 35, langd: 136.5, offsetX: -138.5, offsetY: 447.6, offsetZ: -5.5, offsetC: 0, kollRadie: 20, kollLangd: 137, vaxlare: 13, plats: 0, maxMatning: 2, varv: 14000, vinkel: 15, aktiv: false },
  { nr: 102, text: 'Scheibenfraeser 50mm', enhet: 'spindel', axel: 'skiva', typ: 215, diameter: 300, skarlangd: 50, langd: 50, offsetX: 0, offsetY: -0.01, offsetZ: -247.51, offsetC: -180.004, kollRadie: 250, kollLangd: 160, vaxlare: 1, plats: ursprungsplats(102), maxMatning: 8, varv: 3400, hVersats: 90, maxDjup: 91, aktiv: true },
  { nr: 104, text: 'vertikaler Schaftfraeser d=25mm', enhet: 'spindel', axel: 'ned', typ: 1, diameter: 25, skarlangd: 120, langd: 192, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 15, kollLangd: 205, vaxlare: 1, plats: ursprungsplats(104), maxMatning: 2, varv: 18000, aktiv: true },
  { nr: 105, text: 'vertikaler Schaftfraeser d=16mm', enhet: 'spindel', axel: 'ned', typ: 1, diameter: 15, skarlangd: 50, langd: 121, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 10, kollLangd: 180, vaxlare: 1, plats: ursprungsplats(105), maxMatning: 6, varv: 18000, aktiv: true },
  { nr: 106, text: 'horizontaler Schaftfraeser d=25mm', enhet: 'spindel', axel: 'horisontell', typ: 4, diameter: 25, skarlangd: 110, langd: 140, offsetX: 0, offsetY: 0, offsetZ: -189.966, offsetC: -179.948, kollRadie: 240, kollLangd: 60, vaxlare: 1, plats: ursprungsplats(106), maxMatning: 2, varv: 14000, hVersats: 54.953, aktiv: true },
  { nr: 107, text: 'vertikaler Schwalbenschwanzfraeser d=40mm/15 Grad', enhet: 'spindel', axel: 'ned', typ: 2, diameter: 40, skarlangd: 35, langd: 140.5, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 20, kollLangd: 150, vaxlare: 1, plats: ursprungsplats(107), maxMatning: 4, varv: 14000, vinkel: 15, aktiv: true },
  { nr: 108, text: 'Schwalbenschwanzfraeser Flex5 d=130mm', enhet: 'spindel', axel: 'skiva', typ: 139, diameter: 130, skarlangd: 40, langd: 45.2, offsetX: 0, offsetY: 0, offsetZ: -164.987, offsetC: 0.021, kollRadie: 320, kollLangd: 300, vaxlare: 1, plats: ursprungsplats(108), maxMatning: 2, varv: 10000, hVersats: 75.3, aktiv: true },
  { nr: 110, text: 'vertikaler Bohrer d=8mm', enhet: 'spindel', axel: 'ned', typ: 62, diameter: 8, skarlangd: 105, langd: 165, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 6, kollLangd: 185, vaxlare: 1, plats: ursprungsplats(110), maxMatning: 3.5, varv: 4000, aktiv: true },
  { nr: 112, text: 'vertikaler Bohrer d=12mm', enhet: 'spindel', axel: 'ned', typ: 62, diameter: 12, skarlangd: 210, langd: 274, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 8, kollLangd: 285, vaxlare: 1, plats: ursprungsplats(112), maxMatning: 3.5, varv: 4000, aktiv: true },
  { nr: 111, text: 'vertikaler Bohrer d=16mm', enhet: 'spindel', axel: 'ned', typ: 62, diameter: 16, skarlangd: 215, langd: 274, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 10, kollLangd: 285, vaxlare: 1, plats: ursprungsplats(111), maxMatning: 2.5, varv: 4000, aktiv: true },
  { nr: 113, text: 'vertikaler Bohrer d=20mm', enhet: 'spindel', axel: 'ned', typ: 62, diameter: 20, skarlangd: 215, langd: 279, offsetX: 0, offsetY: 0, offsetZ: 0, offsetC: 0, kollRadie: 12, kollLangd: 292, vaxlare: 1, plats: ursprungsplats(113), maxMatning: 2, varv: 4000, aktiv: true },
  { nr: 202, text: 'horizontaler Bohrer d=8mm', enhet: 'spindel', axel: 'horisontell', typ: 56, diameter: 8, skarlangd: 101, langd: 150, offsetX: 0, offsetY: -0.01, offsetZ: -247.51, offsetC: -0.004, kollRadie: 250, kollLangd: 160, vaxlare: 1, plats: ursprungsplats(202), maxMatning: 3, varv: 3400, hVersats: 70, aktiv: true },
  { nr: 206, text: 'horizontaler Schwalbenschwanzfraeser d=40mm/15 Grad', enhet: 'spindel', axel: 'horisontell', typ: 17, diameter: 40, skarlangd: 35, langd: 90, offsetX: 0, offsetY: 0, offsetZ: -189.966, offsetC: 0.007, kollRadie: 230, kollLangd: 60, vaxlare: 1, plats: ursprungsplats(206), maxMatning: 3, varv: 14000, vinkel: 15, hVersats: 54.953, aktiv: true },
];

export function verktyg(nr: number): Verktyg {
  const v = VERKTYG.find((t) => t.nr === nr);
  if (!v) throw new Error(`Okänt verktyg ${nr}`);
  return v;
}

/** Borr med exakt diameter (vertikala borrar i BE3, WZ_INFO[6] = 62). */
export function borrFor(diameter: number): Verktyg | undefined {
  return VERKTYG.find((t) => t.enhet === 'spindel' && t.typ === 62 && Math.abs(t.diameter - diameter) < 0.05);
}

/** Fräs för fickor: största vertikala schaftfräs som ryms (fas 1). */
export function frasFor(minstaMatt: number): Verktyg | undefined {
  return VERKTYG.filter((t) => t.enhet === 'spindel' && t.typ === 1 && t.diameter <= minstaMatt + 1e-9).sort((a, b) => b.diameter - a.diameter)[0];
}

/**
 * Verktygslinjens läge i X: balkens framkant står `geoD` mm förbi B526 när framkanten är vid verktyget.
 * Ur t5Rt_3 N0359/N0402: "G00 X=0−[V.G.NP_AKT.W[0]−V.G.WZ_AKT.V[0]]+5" = framkanten 5 mm förbi B526,
 * alltså ligger programmets X = 0 (verktyget) W − V förbi B526 [T: tecknet på verktygets V].
 */
export function geoD(linje: Verktygslinje, v?: Verktyg): number {
  const offset = v ? v.offsetX : linje === 'sag' ? verktyg(20).offsetX : linje === 'markare' ? verktyg(31).offsetX : 0;
  return param('GEO_NP_X') - offset;
}
