/**
 * Planeraren: ett råämne med en eller flera delar (nästning, src/job/nastning.ts) → en stegplan i maskinens
 * termer (axelmål + Weinmanns M-funktioner). Planen ersätter det WuPWorks + NC-makrona t5* gör för ett
 * Rohteil: mätning en gång, sedan delarna efter varandra utan ny inmatning (t5Ls_3 per del), resten sist:
 *
 *   IN             t5Ef_3 N0033–N0054         balk begärs, 618 matar in, listerna, hållcylindern
 *   MATFARD1       t5Ef_3 N0055–N0066 +       mätfärd med B523 mot −SWE (läge 1), sedan "Suchfahrt_zurueck"
 *                  t5Rt_3 N0058–N0110         (läge 3, B523 inverterad) och grepp med X1
 *   MATFARD2       t5Rt_3 N0135–N0168,        mätfärd med B526 mot +SWE (läge 2), kontroll av B526,
 *                  N0340–N0398, N0433–N0456   rålängd = P7[10] − P8[1] + P7[13] (01 §9.3 punkt 9)
 *   SPANN          t5Rt_3 N0399–N0408         "Spannen 1": M293 M295 M292 M469 M286
 *   BEARBETNING_X1 t5Sg_3 / t5Bo / t5FrTa / t5Mpl_3 (förenklade, se respektive byggare)
 *   OVERLAMNING    t5Uebergeben_3 N0107–N0181 X1 helt fram, X2 griper, X1 och 210 släpper
 *   BEARBETNING_X2 samma byggare med X2 som hållare
 *   UMKANTEN       t5Uk_3 N0305–N0375, N0434–N0600: balken läggs framför maskinen, operatören vänder den vid
 *                  618 (M472, TXT32271, M277, M474) och den mäts in igen
 *   UTMATNING      t5Ls_3 → t5Bauteil_Abtransport_3 N0040–N0217 (version 2, positionsgenaues Ablegen), eller
 *                  N0219 ff. när delen ligger i maskinen ("Teil liegt in der Maschine", P7[26] = 1)
 *   REST           t5Abtr_3 → t5Abtransport_Rest_3 N0104–N0191, SCHLUSS (t5Abtr_3 N0010–N0016)
 * BEARBETNING_X1 … UTMATNING upprepas för varje del i råämnet. Omgrepp (t5Nachgreifen_3: X1 när balken är
 * längre än X1:s väg, X2_Umspannen när X2 inte räcker) ligger som steg i bearbetningsfaserna.
 * Det avskiljande slutkapet (KP[90] = 11) är det raka vid delens ände. Efter det håller X2 delen och X1 drar undan
 * resten (t5Sg_3 N2020–N2027, P7[54]); sneda ändsnitt (KP[90] = 12) och bakändens ändbearbetning (t5FrTa KP97 = 1,
 * spri 6) görs sedan med X2 (efterBana).
 *
 * Koordinatkedjan (04 §13.2 väg B, t5Rt_3 N0350/N0402, t5Uebergeben_3 N0179):
 *   u   = hur långt råämnets framkant står förbi B526 [mm]
 *   X1  = P8[1] + u          medan X1 håller (P8[1] = X1 när framkanten nådde B526, mätfärd 2)
 *   X2  = X2_0 + u           medan X2 håller (X2_0 = X2 − u när X2 spände, + korrektion 1 mm vid överlämning)
 *   u   = D(verktyg) + xr    för att få råämnets punkt xr vid verktygslinjen, D = GEO_NP_X − verktygets OffsetX
 *   xr  = ANSKARNING + x     x = BTL P01-ram (balkens x från balkstart)
 * Y1 och Z räknas ur balkens ram via del.ts (y' från framsidan, z' från undersidan) och GEO_*-parametrarna.
 *
 * Planen är ren data (inga funktioner) så att den kan visas, testas och sparas. Mål som beror på
 * mätningen uttrycks som { typ: 'u' }, { typ: 'matt' } eller { typ: 'var' } och räknas ut av sekvensen.
 */

import type { AxelNamn } from '../core/axel.ts';
import { definieraParameter, param } from '../model/parametrar.ts';
import { mfunktioner } from '../model/maskin.ts';
import { arSlutsnitt, kedja, kedjaUtanEfterSlutkap, valideraDel, vandningFor, type Kedjeresultat, type Vandning } from './validera.ts';
import { btlSidaFor, type Bearbetning, type Del, type Vek3 } from './del.ts';
import { I, abs, fmt, r1, uMal } from './instr.ts';
import type { Bana } from './cam/banor.ts';
import { bansegment } from './cam/svep.ts';
import { forvantatP8_1, geoD, greppMatt, swe, verktyg, x1Gnd } from './maskindata.ts';
import { arKilparSnitt } from './kilpar.ts';

// ── Datatyper ──────────────────────────────────────────────────────────────

export type Mal =
  | { typ: 'abs'; v: number }
  /** X1/X2: framkanten u mm förbi B526 (X1 = P8_1 + u, X2 = X2_0 + u). */
  | { typ: 'u'; u: number }
  /** Uppmätt läge (MATTPOS) sparat av en mätfärd. */
  | { typ: 'matt'; namn: string; plus?: number }
  /** Körvariabel (P8_1, P8_6, X2_0 …). */
  | { typ: 'var'; namn: string; plus?: number }
  /** Axelns ärläge + plus (G91). */
  | { typ: 'ist'; axel: AxelNamn; plus?: number }
  | { typ: 'max'; a: Mal; b: Mal }
  | { typ: 'min'; a: Mal; b: Mal };

export interface AxelMal {
  axel: AxelNamn;
  mal: Mal;
}

export type Villkor =
  | { typ: 'matt'; namn: string }
  | { typ: 'signal'; signal: string; varde: boolean }
  | { typ: 'jamfor'; a: Mal; op: '<' | '>'; b: Mal }
  | { typ: 'och'; v: Villkor[] };

interface Bas {
  /** Makro och N-rad (eller rapport + avsnitt). */
  kalla: string;
  text: string;
  /**
   * NC-kanalen (BE1–BE4) som kör makrot (04 §3.1-tabellen "Följd per balk", 02 §1.1): t5Ef_3/t5Rt_3 och
   * t5Mpl_3 kanal 1, t5Sg_3 och t5SgVEKTOR_3 kanal 2, t5FrTa/t5Bo och .wzw/.wz12t85/.spdl_check kanal 3,
   * t5Ls_3/t5Abtr_3 kanal 4. Axlarna i blocket hämtas till kanalen (#CALL AX, upg\.strdef) och stoppas av
   * kanalens feedhold.
   */
  kanal?: number;
}

/** Sätt kanalen på instruktioner som saknar den (även i om-grenarna). */
export function iKanal(kanal: number, lista: Instruktion[]): Instruktion[] {
  for (const s of lista) {
    if (s.kanal === undefined) s.kanal = kanal;
    if (s.typ === 'om') {
      iKanal(kanal, s.da);
      iKanal(kanal, s.annars);
    }
  }
  return lista;
}

/** Kanal per verktygslinje (04 §3.1: såg och underflur kanal 2 (.strdef:226), frässpindel kanal 3, markering kanal 1). */
export function kanalFor(linje: 'sag' | 'spindel' | 'markare' | 'underflur'): number {
  return linje === 'sag' || linje === 'underflur' ? 2 : linje === 'spindel' ? 3 : 1;
}

export type Instruktion = Bas &
  (
    | { typ: 'M'; m: number[] }
    /** G00 (f utelämnat) eller G01 med banhastighet f m/min; m = M-funktioner i samma block (Syn MVS_SNS). */
    | { typ: 'rorelse'; axlar: AxelMal[]; f?: number; m?: number[] }
    /** G100-mätfärd; MATTPOS sparas som `spara`. krav = avbryt om sonden inte slår till. */
    | { typ: 'matfard'; axel: 'X1'; mal: Mal; f: number; spara: string; krav: boolean; larm: string }
    | { typ: 'vanta'; ms: number }
    | { typ: 'satt'; namn: string; varde: Mal }
    | { typ: 'om'; villkor: Villkor; da: Instruktion[]; annars: Instruktion[] }
    /** Rålängd ur P8_1, jämförelse mot nyttolängden och omplanering av resten av delen. */
    | { typ: 'ralangd' }
    /** X2 har spänt: X2_0 = IST(X2) − (IST(X1) − P8_1) + korr. */
    | { typ: 'kopplaX2'; korr: number }
    /** Vem håller balken från och med nu (för reducerad hastighet, länkning och status). */
    | { typ: 'hallare'; x1: boolean; x2: boolean }
    /** Huvudspindeln S3: varv > 0 = M3 + varvtal, 0 = M5. */
    | { typ: 'spindel'; varv: number }
    /** Verktygsbyte i huvudspindeln (.wz12t85 WMODE 3) – expanderas av sekvensen om verktyget skiljer. */
    | { typ: 'verktyg'; nr: number }
    /**
     * Underflurenheten 122 (BE2_2, NC-spindel 2): verktyg 62/65/66 (växlare 13), varv > 0 = motorn svängs upp
     * (motor 2) / väljs (motor 1) och startar via S2-orden i c.delat (s122_underflur.ts), 0 = stopp och grundläge.
     */
    | { typ: 'underflur'; verktyg: number; varv: number }
    /** Sågens vektoraggregat till A (t5SgVEKTOR_3) – expanderas av sekvensen om A skiljer. */
    | { typ: 'vektor'; a: number }
    | { typ: 'delat'; nyckel: string; varde: unknown }
    | { typ: 'fel'; larm: string }
    /**
     * Meddelande till operatören som HMI visar tills nästa 'operator' (null = inget). Följs av M277, som väntar
     * på Zyklus Start (t5Uk_3 N0368 #MSG TXT32271 "Bitte den Balken um … Grad umkanten", N0370 M277).
     * `larm` = visas bara medan stationens larm/meddelande är aktivt (618/16 "Abräumen": då väntar 618 på Zyklus Start).
     */
    | { typ: 'operator'; meddelande: string | null; vinkel?: number; larm?: string }
    /**
     * Omgrepp (t5Nachgreifen_3): 'slapp' sparar hållarens ärläge när balken står still i 210, 'grip' flyttar
     * koordinatkedjan med hållarens väg (X1: P8_1 += IST − sparat; X2: X2_0 += IST − sparat). `ande` = mätvärdet
     * för balkänden vid X1-omgreppet: hittades den är rålängden känd (P8[6], SPS_86 = 0, N0353–N0371).
     */
    | { typ: 'omgrepp'; hallare: 'X1' | 'X2'; fas: 'slapp' | 'grip'; ande?: string }
    /** Delen är avlämnad (t5Ls_3 N0015 V.E.SPS_60w = lfd): räknas som klar i jobbet. */
    | { typ: 'delKlar'; delId: string }
    /** Vänta tills c.delat[nyckel] (eller ingången `signal`) === varde – en stations återmelding; larm efter ms. */
    | { typ: 'vantaPa'; nyckel?: string; signal?: string; varde: unknown; ms: number; larm: string }
  );

export type FasNamn = 'IN' | 'MATFARD1' | 'MATFARD2' | 'SPANN' | 'BEARBETNING_X1' | 'OVERLAMNING' | 'BEARBETNING_X2' | 'UMKANTEN' | 'UTMATNING' | 'REST';

/** Faserna som kan följa en fas (sekvensens övergångar). */
export const FASFOLJD: Record<FasNamn, (FasNamn | 'SLUT')[]> = {
  IN: ['MATFARD1'],
  MATFARD1: ['MATFARD2'],
  MATFARD2: ['SPANN'],
  SPANN: ['BEARBETNING_X1'],
  BEARBETNING_X1: ['OVERLAMNING', 'UMKANTEN', 'UTMATNING'],
  OVERLAMNING: ['BEARBETNING_X2'],
  BEARBETNING_X2: ['UTMATNING'],
  UMKANTEN: ['BEARBETNING_X1'],
  UTMATNING: ['BEARBETNING_X1', 'REST'],
  REST: ['SLUT'],
};

export interface Fas {
  namn: FasNamn;
  makro: string;
  text: string;
  steg: Instruktion[];
  /** Delen fasen hör till (bearbetning, vändning, utmatning). */
  del?: string;
}

/** En del i råämnet med var den ligger (src/job/nastning.ts). */
export interface PlanDel {
  del: Del;
  /** Råämneskoordinat för delens x = 0 (första delen ANSKARNING; 07 §3.8 "x = 5 och 310.4 (kerf 5.4)"). */
  offset: number;
}

/** Hur en del i råämnet planerats. */
export interface Delplan {
  delId: string;
  namn: string;
  langd: number;
  offset: number;
  /** 'a' = X1 håller resten vid slutkapet, 'b' = X2 ensam efter överlämning. */
  fall: 'a' | 'b';
  /** t5Sg_3 V.S.GREIFERART vid slutkapet: 1 = X1 ensam, 2 = X1 + X2 (mitspann), 3 = X2 ensam. */
  greiferart: 1 | 2 | 3;
  /** Delen ligger i maskinen efter slutkapet och skjuts ut med spånskjutaren (P7[26] = 1). */
  iMaskinen: boolean;
  overlamning?: { uH: number; x2H: number; x2_0: number; forsta: string };
  mitspann?: { x2: number; x2_0: number; vid: string };
  vand?: { vinkel: number; orientering: number; efter: string[] };
  /** Antal omgrepp med X1 (t5Nachgreifen_3) och X2 (X2_Umspannen). */
  omgreppX1: number;
  omgreppX2: number;
}

export interface PlaneradBearbetning {
  id: string;
  nyckel: string;
  typ: string;
  /** Råämneskoordinat (minsta/största) och u-intervall för banan. */
  xrMin: number;
  xrMax: number;
  uMin: number;
  uMax: number;
  hallare: 'X1' | 'X2' | 'X1+X2';
  verktyg: number;
  verktygsnummer?: number[];
  text: string;
  /** Endast för förhandsvisningen, linjesegment i delens BTL-ram. */
  spor?: number[];
}

export interface Stegplan {
  /** Första delen i råämnet (fälten delId … orientering). */
  delId: string;
  namn: string;
  langd: number;
  bredd: number;
  hojd: number;
  orientering: number;
  /** KP[19] nyttolängd = ANSKARNING + längd + kerf. */
  nyttolangd: number;
  /** Rålängden planen gäller för (planerad eller uppmätt). */
  ralangd: number;
  ralangdUppmatt: boolean;
  /** P7[13] för balken. */
  grepp: number;
  /** Förväntat P8[1] för rålängden (t5Rt_3 N0165). */
  p8_1: number;
  /** u när X1 står helt fram (P8[4] = +SWE − P8[1] − 3, t5Rt_3 N0341). */
  uMaxX1: number;
  bearbetningar: PlaneradBearbetning[];
  /** Sista delens överlämning, mitspann och fall (= enda delens när råämnet har en del). */
  overlamning?: { uH: number; x2H: number; x2_0: number; forsta: string };
  mitspann?: { x2: number; x2_0: number; vid: string };
  /** 'a' = X1 håller resten vid slutkapet, 'b' = X2 ensam efter överlämning. */
  fall: 'a' | 'b';
  /** Delarna i råämnet i körordning. */
  delar: Delplan[];
  /** Balken är längre än X1:s väg (V.E.SPS_86 = 1): X1 griper om under bearbetningen (t5Nachgreifen_3). */
  nachgreifen: boolean;
  faser: Fas[];
  fel: string[];
  varningar: string[];
  /** M-funktioner som planen begär direkt. */
  mfunktioner: number[];
  /** M-funktioner som expansionerna (verktygsbyte, vektoraggregat, spindel) kan begära. */
  mExpansion: number[];
}

export interface PlanOptioner {
  /** Rålängd (uppmätt eller angiven). Saknas den antas nyttolängd + MIN_REST_SAGNING. */
  ralangd?: number;
  ralangdUppmatt?: boolean;
  visaBanor?: boolean;
  /**
   * Balkänden hittades inte (V.E.SPS_86 = 1, t5Rt_3 N0111–N0122): X1 griper där sökningen slutade och P8_1 är
   * det uppmätta läget, inte det som följer av rålängden. Planen griper om med X1 när bearbetningen kräver det.
   */
  nachgreifen?: { p8_1: number };
}

// ── Konstanter ur makrona ────────────────────────────────────────────────────

/** Signalnamn (03-io-lista.csv). */
export const SIGNAL = {
  B523: 'IX_24V_Z2_610_B523',
  B526: 'IX_24V_G2_210_B526',
} as const;

/** M-funktioner som expansionerna kan använda (för ägarkontrollen). */
export const M_VERKTYGSBYTE = [181, 182, 185, 219, 359, 35, 36, 360, 361];
export const M_VEKTOR = [266, 267, 268, 274, 275, 350, 351];
export const M_SPINDEL = [3, 5];
/** Underflurenheten 122 (t5FrTau_3 N0154/N0162 M400/M401 "Achsverriegelungen aus/ein", ägs av 470). */
export const M_UNDERFLUR = [400, 401];

definieraParameter({
  namn: 'X2_GUTTEIL_SPANESKJUTARE',
  varde: 150,
  enhet: 'mm',
  kalla: 'fixdata GED_001_Gutteile_mit_Spaeneschieber_abtransportieren (V.E.P7[4]); t5Sg_3 N0926/N1008',
  fixdata: 'GED_001_Gutteile_mit_Spaeneschieber_abtransportieren',
  text: 'Delar som X1 kapar ensam och som är högst så långa skjuts ut med spånskjutaren (ligger i maskinen); längre spänns av X2 i grundläget',
});
definieraParameter({
  namn: 'X2_MIN_VIRKE_KORT_DEL',
  varde: 30,
  enhet: 'mm',
  kalla: 'Eget beslut [T]: ersätter Auflagetisch-klämman M378 (t5Sg_3 N0121–N0168) som 710/tvillingen inte har',
  text: 'En kort del (> P7[4]) hålls av X2 i grundläget under slutkapet om den når minst så långt in i X2:s back',
});
definieraParameter({
  namn: 'UMKANT_ABLAGE',
  varde: 1050,
  enhet: 'mm',
  kalla: 't5Uk_3 N0119–N0157: P1348 = P7[35] − WZ_AKT.V[0] − 1000 (NP_AKT.W[0] ≥ 550) − 50 (Volz 390794660) [T: tolkat som avstånd före B526]',
  text: 'Vid vändning läggs balkens kapade framkant så långt före B526 (framför maskinen)',
});
definieraParameter({
  namn: 'UMKANT_ABLAGE_KORR',
  varde: 0,
  enhet: 'mm',
  kalla: 'fixdata GED_001_Korrektur_X_Ablage_bei_Umkanten (V.E.P7[48]); t5Uk_3 N0222–N0223',
  fixdata: 'GED_001_Korrektur_X_Ablage_bei_Umkanten',
  text: 'Korrektion av avläggningsläget vid vändning (positivt = längre ut)',
});
definieraParameter({
  namn: 'VAND_FORE_INMATNING',
  varde: 1,
  enhet: '0/1',
  kalla: 'Eget beslut [T]: Weinmann visar orienteringen i WuPWorks jobblista (t5Ef_3 har inget meddelande); här ber sekvensen operatören med M277',
  text: 'Be operatören lägga balken vriden och vänta på Zyklus Start när delen ska läggas i annan orientering än 0',
});
definieraParameter({
  namn: 'X2_UMSPANN_GRANS',
  varde: 465,
  enhet: 'mm',
  kalla: 't5Nachgreifen_3 N0021 "$IF V.S.NEUE_POS_X2 − 465 > P1299" (X2_Umspannen, X2 spannt näher hin)',
  text: 'X2 griper om närmare spindeln när bearbetningens början skulle ligga mer än så långt bortom X2_GND',
});
definieraParameter({
  namn: 'SPANNING_210_LANGD',
  varde: 300,
  enhet: 'mm',
  kalla: 't5Rt_3 N0405–N0406 (in i spännaren +150, "Spannen 1" vid +300); tvillingens U_210_SLUT = U_B526 + 300',
  text: 'Huvudspänningen 210 räknat från B526 i matningsriktningen',
});
definieraParameter({
  namn: 'MIN_RALANGD',
  varde: 1200,
  enhet: 'mm',
  kalla:
    'Korpus 704 MPR (09): kortaste råämne KP[2] i t5Rt_3 = 1200 mm av 1973 [V]; t5Rt_3 N0066–N0069 drar X1 till X1_GND − 1200 före sökningen bakåt (N0090), ett kortare råämne kan ligga framför X1 och hittas inte [T]',
  text: 'Kortaste råämne som planeraren antar: kortare råämnen hittas inte av sökningen bakåt i t5Rt_3 (X1 spänner i luften, 610/2)',
});
definieraParameter({
  namn: 'REST_UNDAN_MED_X2',
  varde: 370,
  enhet: 'mm',
  kalla: 't5Sg_3 N2020–N2027 (WBZ, GREIFERART 2, trennend): V.E.P7[54] = 370 + [P1349 − P1348] + P1301, "WBZ wegen Stirnbearbeitung immer weg stellen", G00 X = MENT.X − P7[54]',
  text: 'Så långt drar X1 resten bakåt efter ett avskiljande slutkap med X1 + X2 innan bearbetning med X2 (plus snittets längd)',
});
definieraParameter({
  namn: 'REST_UNDAN_X1',
  varde: 300,
  enhet: 'mm',
  kalla: 't5Sg_3 N1976–N1984 (GREIFERART 1, KP[90] = 11): V.E.P7[54] = 300 + [P1349 − P1348] + P1301',
  text: 'Så långt drar X1 resten bakåt efter ett avskiljande slutkap med X1 ensam innan bearbetning med X2 (plus snittets längd)',
});
definieraParameter({
  namn: 'REST_UNDAN_RACKVIDD',
  varde: 250,
  enhet: 'mm',
  kalla:
    'Eget [T]: aggregatets räckvidd uppströms om verktygslinjen vid ändbearbetning i bakänden – 202 på 102-aggregatet hVersats 70 + längd 150 (maskindata/tools.xml), sågens vridpunkt 107,55 + fläns Ø148/2, plus 30 marginal; t5FrRaum_Sp124 N0063–N0068 drar resten längre när KP[65] > P7[54]',
  text: 'Resten dras så långt bakåt att aggregatet får så här mycket plats uppströms om verktygslinjen när delens bakände bearbetas efter slutkapet',
});
definieraParameter({
  namn: 'REST_UNDAN_MARGINAL',
  varde: 30,
  enhet: 'mm',
  kalla: 'Eget [T]: marginal utöver CAM:s Bana.efterSlutkapFri (hur långt aggregatet når bortom delens bakände, cam/fras.ts)',
  text: 'Resten dras så långt bakåt att det finns så här mycket luft utöver aggregatets räckvidd bortom delens bakände',
});
definieraParameter({
  namn: 'X2_UMSPANN_I_210',
  varde: 100,
  enhet: 'mm',
  kalla: 'Eget beslut [T]: t5Nachgreifen_3 X2_Umspannen N0078 håller balken i 210 medan X2 flyttar',
  text: 'Vid omgrepp med X2 måste minst så mycket av balken ligga kvar i 210',
});

/** Weinmanns synktyp (cnc\m1, 04 §9). MOS = NC väntar inte på kvittens. */
export function synTyp(m: number): string {
  return mfunktioner.find((f) => f.m === m)?.syn ?? 'MVS_SNS';
}

// ── IN, MATFARD1, MATFARD2, SPANN ───────────────────────────────────────────

/** Operatören lägger råämnet vriden före inmatningen (eget beslut [T], VAND_FORE_INMATNING) och kvitterar med Zyklus Start (M277). */
function vandFore(del: Del): Instruktion[] {
  if (del.orientering === 0 || param('VAND_FORE_INMATNING') !== 1) return [];
  const sida = btlSidaFor('upp', del.orientering);
  return [
    {
      typ: 'operator',
      meddelande: `Lägg råämnet vriden ${del.orientering * 90}° (BTL-sida ${sida} uppåt, ${fmt(del.bredd)} bred × ${fmt(del.hojd)} hög) och tryck Zyklus Start`,
      vinkel: del.orientering * 90,
      kalla: 'Eget beslut [T] (VAND_FORE_INMATNING)',
      text: 'Operatören lägger balken vid 618',
    },
    I.M([277], 'cnc\\m1 M277 "NC-Satz quittieren" (QM277 = M277 AND Zyklus Start, PLC 65170)', 'Väntar på Zyklus Start'),
    { typ: 'operator', meddelande: null, kalla: 'Eget beslut [T]', text: 'Meddelandet tas bort' },
  ];
}

function fasIn(del: Del): Fas {
  const gnd = x1Gnd();
  return {
    namn: 'IN',
    makro: 't5Ef_3',
    text: 'Balk begärs och matas in',
    steg: [
      ...vandFore(del),
      // Enheterna i grundläge innan balken kommer (t5Ef_3 N0023–N0025 "PUT_AX_Z1, CALL_AXF_Z1, L .park_spindle_Weinmann",
      // grundlägena ur t5Parameter_3 N0164–N0170). Varje enhet i sin kanal (04 §5.2): underfluren Z3/Y3
      // kanal 2 (först, Z före Y – box #23 Unterflur_und_Abdeckblech), sågens Z1 kanal 1 (CALL_AXF_Z1), spindelns Z2 kanal 3.
      { ...I.rorelse([{ axel: 'Z3', mal: abs(param('GEO_Z3_GND')) }], 't5Parameter_3 N0170 V.S.Z3_GND', 'Underfluren upp till V.S.Z3_GND'), kanal: 2 },
      { ...I.rorelse([{ axel: 'Y3', mal: abs(param('GEO_Y3_GND')) }], 't5Parameter_3 N0169', 'Underflur till V.S.Y3_GND'), kanal: 2 },
      { ...I.rorelse([{ axel: 'Z1', mal: abs(param('GEO_SAKER_Z1')) }], 't5Ef_3 N0023–N0025 CALL_AXF_Z1, L .park_spindle_Weinmann', 'Sågen upp till V.S.Z1_GND'), kanal: 1 },
      { ...I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], 't5Parameter_3 N0165 V.S.Z2_GND', 'Spindeln upp till V.S.Z2_GND'), kanal: 3 },
      I.rorelse([{ axel: 'X1', mal: abs(gnd) }], 't5Ef_3 N0033', 'X1 till grundläget V.S.X1_GND = +SWE − 450'),
      I.M([429, 285, 287, 294, 297, 299, 377, 459, 462, 465, 471], 't5Ef_3 N0035', 'Balk begärs, 210 öppnas, X1 öppnas, mätläge 1, B523 fri, lyftskenor ned'),
      I.M([466, 468, 290], 't5Ef_3 N0039', 'Anslagslisterna upp, spånskjutaren startar'),
      I.M([278], 't5Ef_3 N0041', 'Balken inlagd kvitteras (618 har matat in)'),
      I.M([457], 't5Ef_3 N0049', 'Hållcylindern upp'),
      I.M([467], 't5Ef_3 N0051', 'Huvudlisten ned'),
      I.M([456], 't5Ef_3 N0052', 'Hållcylindern ned'),
      I.M([312], 't5Ef_3 N0053', 'Signierer grundläge (valfri, ingen skrivare)'),
      I.rorelse([{ axel: 'X1', mal: abs(gnd) }], 't5Ef_3 N0054', 'X1 till grundläget'),
    ],
  };
}

function fasMatfard1(grepp: number): Fas {
  const gnd = x1Gnd();
  const s = swe('X1');
  const matt = (namn: string, plus = 0): Mal => ({ typ: 'matt', namn, plus });
  return {
    namn: 'MATFARD1',
    makro: 't5Ef_3 / t5Rt_3 Suchfahrt_zurueck',
    text: 'Mätfärd 1: balkänden med B523 på X1, grepp',
    steg: [
      {
        typ: 'matfard',
        axel: 'X1',
        mal: abs(s.minus + 5),
        f: 100,
        spara: 'B523_FRAM',
        krav: true,
        larm: 'WBZ/940',
        kalla: 't5Ef_3 N0056',
        text: 'G100 F100 X=−SWE+5: X1 söker balken med B523 (läge 1, rak)',
      },
      I.M([464], 't5Ef_3 N0058', 'Mätläge 3 (B523 inverterad, "suche Balkenende rückwärts")'),
      I.rorelse([{ axel: 'X1', mal: matt('B523_FRAM') }], 't5Rt_3 N0065', 'G00 X=V.A.MENT.X: X1 till mätpunkten'),
      {
        typ: 'om',
        villkor: { typ: 'jamfor', a: { typ: 'ist', axel: 'X1' }, op: '>', b: abs(gnd - 1200) },
        da: [
          I.rorelse([{ axel: 'X1', mal: abs(gnd - 1100) }], 't5Rt_3 N0067', 'G01 F100 X=X1_GND−1100 M290 M467 M464', { f: 100, m: [290, 467, 464] }),
          I.rorelse([{ axel: 'X1', mal: abs(gnd - 1200) }], 't5Rt_3 N0069', 'G01 F100 X=X1_GND−1200 M457 (hållcylindern upp)', { f: 100, m: [457] }),
        ],
        annars: [I.M([457], 't5Rt_3 N0071', 'Hållcylindern upp')],
        kalla: 't5Rt_3 N0066',
        text: 'Står X1 nära grundläget?',
      },
      I.M([471], 't5Rt_3 N0074', 'Lyftskenorna ned (säkerhet)'),
      {
        typ: 'om',
        villkor: {
          typ: 'och',
          v: [
            { typ: 'jamfor', a: { typ: 'ist', axel: 'X1' }, op: '<', b: abs(s.plus - 2000) },
            { typ: 'signal', signal: SIGNAL.B523, varde: false },
          ],
        },
        da: [I.rorelse([{ axel: 'X1', mal: matt('B523_FRAM', 1000) }], 't5Rt_3 N0078', 'G00 X=V.A.MENT.X+1000 (B523 ser inte balken)')],
        annars: [],
        kalla: 't5Rt_3 N0077',
        text: 'B523 fri långt från +SWE?',
      },
      {
        typ: 'matfard',
        axel: 'X1',
        mal: abs(s.minus + Math.abs(grepp) + 5),
        f: 150,
        spara: 'B523_ANDE',
        krav: false,
        larm: 'WBZ/940',
        kalla: 't5Rt_3 N0090',
        text: 'G100 F150 X=−SWE+|P7[13]|+5: X1 söker balkänden bakåt (läge 3)',
      },
      {
        typ: 'om',
        villkor: { typ: 'matt', namn: 'B523_ANDE' },
        da: [
          I.rorelse([{ axel: 'X1', mal: { typ: 'max', a: matt('B523_ANDE', grepp), b: abs(s.minus + 1) } }], 't5Rt_3 N0093–N0096', `G00 X=V.A.MESS.X+P7[13] (${fmt(grepp)} mm, greppläget)`),
          I.M([467, 468], 't5Rt_3 N0098', 'Huvudlisten ned, främre listen upp'),
          I.M([458, 463, 456], 't5Rt_3 N0108', 'X1 spänner, mätläge 2 (B526), hållcylindern ned'),
          { typ: 'hallare', x1: true, x2: false, kalla: 't5Rt_3 N0109', text: 'V.E.SPS_51 = 1 (X1 har balken)' },
          { typ: 'satt', namn: 'SPS_86', varde: abs(0), kalla: 't5Rt_3 N0110', text: 'V.E.SPS_86 = 0 (balkänden hittad)' },
        ],
        annars: [
          // Balken är längre än X1:s väg: X1 griper där sökningen slutade, omgrepp under bearbetningen (t5Nachgreifen_3).
          I.M([467], 't5Rt_3 N0113', 'Huvudlisten ned'),
          I.M([458, 463, 456], 't5Rt_3 N0118', 'X1 spänner där sökningen slutade, mätläge 2, hållcylindern ned'),
          { typ: 'hallare', x1: true, x2: false, kalla: 't5Rt_3 N0120', text: 'V.E.SPS_51 = 1' },
          { typ: 'satt', namn: 'SPS_86', varde: abs(1), kalla: 't5Rt_3 N0121', text: 'V.E.SPS_86 = 1 (Nachgreifen: balken längre än X1:s väg)' },
        ],
        kalla: 't5Rt_3 N0092',
        text: 'Hittades balkänden?',
      },
    ],
  };
}

/** Mätfärd 2-stegen. Efter en vändning (t5Uk_3 N0074–N0095) är framkanten redan kapad vid `xrFram`: P8[1] = MESS.X − KP[80]. */
function matfard2Steg(del: Del, xrFram = 0): Instruktion[] {
  const s = swe('X1');
  const kontroll = param('KONTROLLMAT_BALKBORJAN') === 1;
  const uk = xrFram > 0;
  return [
      I.M([294, 297, 299, 287, 285], 't5Rt_3 N0145', '210 helt öppen, Nullkante tillbaka, B526 kontrolleras'),
      {
        typ: 'matfard',
        axel: 'X1',
        mal: abs(s.plus),
        f: del.bredd < 300 ? 100 : 60,
        spara: 'B526',
        krav: true,
        larm: 'WBZ/942',
        kalla: del.bredd < 300 ? 't5Rt_3 N0151' : 't5Rt_3 N0153',
        text: `G100 F${del.bredd < 300 ? 100 : 60} X=+SWE: X1 drar balken tills B526 slår om (läge 2)`,
      },
      uk
        ? { typ: 'satt', namn: 'P8_1', varde: { typ: 'matt', namn: 'B526', plus: -r1(xrFram) }, kalla: 't5Uk_3 N0082', text: `V.E.P8[1] = V.A.MESS.X − KP[80] (framkanten kapad vid ${fmt(xrFram)} mm)` }
        : { typ: 'satt', namn: 'P8_1', varde: { typ: 'matt', namn: 'B526' }, kalla: 't5Rt_3 N0156', text: 'V.E.P8[1] = V.A.MESS.X' },
      ...(kontroll
        ? [
            I.rorelse([{ axel: 'X1', mal: uMal(xrFram + 5) }], uk ? 't5Uk_3 N0535' : 't5Rt_3 N0359', 'G00 X=0−[W−V]+5: framkanten 5 mm förbi B526'),
            I.vanta(100, 't5Rt_3 N0360', 'G04 0.1'),
            {
              typ: 'om',
              villkor: { typ: 'signal', signal: SIGNAL.B526, varde: false },
              da: [
                {
                  typ: 'fel',
                  larm: 'WBZ/943',
                  kalla: 't5Rt_3 N0369–N0396',
                  text: 'B526 fri efter mätfärden (V.E.SPS_59 = 1): felmätning – ommätningsslingan stöds inte i fas 1',
                } as Instruktion,
              ],
              annars: [],
              kalla: 't5Rt_3 N0369',
              text: 'Är B526 belagd?',
            } as Instruktion,
          ]
        : []),
      ...(uk ? [] : [{ typ: 'ralangd', kalla: 't5Rt_3 N0433, N0456', text: 'Rålängd V.E.P8[6] = P7[10] − P8[1] + P7[13]; kontroll mot nyttolängden KP[19]' } as Instruktion]),
  ];
}

function fasMatfard2(del: Del): Fas {
  return { namn: 'MATFARD2', makro: 't5Rt_3 Suchfahrt_Balkenanfang', text: 'Mätfärd 2: balkbörjan med B526 i 210, rålängd', steg: matfard2Steg(del) };
}

/** In i huvudspänningen. Efter en vändning räknas från den kapade framkanten (t5Uk_3 N0575–N0581 "+KP[80]+150"). */
function spannSteg(del: Del, xrFram = 0): Instruktion[] {
  const uk = xrFram > 0;
  return [
    { typ: 'delat', nyckel: 'bormatt', varde: { langd: del.langd, bredd: del.bredd, hojd: del.hojd }, kalla: uk ? 't5Uk_3 N0443–N0444' : 't5Rt_3 N0399–N0400', text: 'V.E.P7[21]/[22] = KP[3]/KP[4] (börbredd/börhöjd till 210)' },
    I.rorelse([{ axel: 'X1', mal: uMal(xrFram + 150) }], uk ? 't5Uk_3 N0575' : 't5Rt_3 N0405', 'G00 X=0−[W−V]+150: in i spännaren'),
    I.rorelse([{ axel: 'X1', mal: uMal(xrFram + 300) }], uk ? 't5Uk_3 N0581' : 't5Rt_3 N0406', 'G00 X=0−[W−V]+300 M293 M295 M292 M469 M286 ("Spannen 1")', { m: [293, 295, 292, 469, 286] }),
  ];
}

function fasSpann(del: Del): Fas {
  return { namn: 'SPANN', makro: 't5Rt_3', text: 'In i huvudspänningen 210 ("Spannen 1")', steg: spannSteg(del) };
}


/** Automatiskt rakt kap (WuPWorks lägger själv till start- och slutkap, 07 §3.6 SG / §3.8). */
function autoKap(del: Del, slut: boolean): Bearbetning {
  const H = del.btlHojd;
  const W = del.btlBredd;
  const x = slut ? del.langd : 0;
  const N: Vek3 = slut ? [1, 0, 0] : [-1, 0, 0];
  return {
    id: `${del.id}:${slut ? 'slutkap' : 'startkap'}`,
    nyckel: slut ? '1-010-auto' : '2-010-auto',
    grupp: slut ? 1 : 2,
    process: 10,
    sida: 1,
    typ: 'kap',
    namn: slut ? 'Slutkap (automatiskt)' : 'Startkap/anskärning (automatiskt)',
    p: { P01: x, P02: 0, P03: 0, P06: 90, P07: 90 },
    prioritet: 0,
    utfor: true,
    ebene: 2,
    maskinsida: 'upp',
    spri: 1,
    xMin: x,
    xMax: x,
    kap: { R: [x, H / 2, W / 2], N, xMin: x, xMax: x },
    anm: [],
  };
}

// ── Överlämning, utmatning, rest ─────────────────────────────────────────────

function fasOverlamning(x2H: number, uH: number, x2HogtLage: boolean): Fas {
  const s = swe('X1');
  const korr = param('X1_OVERLAMNING_KORR');
  return {
    namn: 'OVERLAMNING',
    makro: 't5Uebergeben_3',
    text: 'Överlämning X1 → X2',
    steg: [
      I.M([299], 't5Uebergeben_3 N0107', 'Bromsen i 210 lossas'),
      ...(x2HogtLage
        ? [I.rorelse([{ axel: 'X2', mal: abs(param('X2_GND')) }], 't5Uebergeben_3 N0147', 'X2 till grundläget'), I.M([386], 't5Uebergeben_3 N0148', 'Är utmatningen i grundläge?')]
        : []),
      I.rorelse([{ axel: 'X2', mal: abs(x2H) }], 't5Uebergeben_3 N0153', `X2 till överlämningsläget P1298 = ${fmt(x2H)}`),
      I.M([294, 297, 299], 't5Uebergeben_3 N0155', '210 öppnas (Nullkante står kvar)'),
      {
        typ: 'om',
        villkor: { typ: 'jamfor', a: { typ: 'ist', axel: 'X1' }, op: '<', b: abs(s.plus - (550 + param('X2_VERRIEGELUNG_ABFUHR'))) },
        da: [I.M([386], 't5Uebergeben_3 N0160', 'Är utmatningen i grundläge?')],
        annars: [],
        kalla: 't5Uebergeben_3 N0159',
        text: '[+SWE − X1] > 550 + P7[30]?',
      },
      I.rorelse([{ axel: 'X1', mal: uMal(uH - param('X1_SPARRZON_SPANNING')) }, { axel: 'X2', mal: abs(x2H) }], 't5Uebergeben_3 N0169', 'X1 fram till före spännarna (P8[4] − SPS_53) M464', { m: [464] }),
      I.M([287], 't5Uebergeben_3 N0170', 'Nullkante tillbaka'),
      I.rorelse([{ axel: 'X1', mal: uMal(uH) }, { axel: 'X2', mal: abs(x2H) }], 't5Uebergeben_3 N0171', 'X1 helt fram (P8[4])', { m: [464] }),
      I.M([372, 375], 't5Spannen_X2 N0015–N0054', 'X2 spänner horisontellt och vertikalt'),
      { typ: 'kopplaX2', korr, kalla: 't5Uebergeben_3 N0179', text: `V.E.P8[2] = ABS.X2 − P8[4] + P7[7]/10 (${fmt(korr)} mm)` },
      I.M([459, 299, 294, 297], 't5Uebergeben_3 N0173', 'X1 och 210 släpper'),
      { typ: 'hallare', x1: false, x2: true, kalla: 't5Uebergeben_3 N0175–N0176', text: 'V.E.SPS_52 = 1, V.E.SPS_51 = 0' },
      // X1 lämnar spännzonen innan 210 spänner (PLC:n spärrar spännarna med X1 i zonen, 01 §9.4; X1_GND = +SWE − 450).
      I.rorelse([{ axel: 'X1', mal: abs(x1Gnd()) }], 't5Uebergeben_3 (X1 fri) [T]', 'X1 (öppen) till grundläget, ut ur spännzonen'),
      I.M([293, 295, 292], 'Eget beslut [T]: fixdata GEX_001_WK*_und_offener_Hauptspannung = FALSE (04 §13.2)', '210 spänner igen före bearbetning med X2'),
    ],
  };
}

function fasUtmatning(del: Del, x2VidKap: number, sagLinje: number): Fas {
  const s2 = swe('X2');
  let ablagg = param('X2_ABLAGGNINGSLAGE');
  if (del.langd < 600 && ablagg > 300) ablagg = 300; // t5Bauteil_Abtransport_3 N0024–N0026
  // P7[57]: avståndet från X2:s spännback till slutkapet [T] (spindelmitt → X2 = P7[34] vid P7[49]).
  const p7_57 = param('GEO_NP_X') + param('X2_SPINDEL_AVSTAND') + (x2VidKap - param('X2_GND')) - sagLinje;
  const diff = ablagg - p7_57; // t5Bauteil_Abtransport_3 N0051
  const steg: Instruktion[] = [
    I.M([386], 't5Bauteil_Abtransport_3 N0049', 'Är utmatningen fri?'),
  ];
  if (diff >= 0) {
    steg.push(I.rorelse([{ axel: 'X2', mal: abs(s2.plus - diff) }], 't5Bauteil_Abtransport_3 N0083', `G00 X2=+SWE.X2−Ablegedifferenz (${fmt(diff)}) M373 M372`, { m: [373, 372] }));
  } else {
    // Version 2 med omspänning (N0153–N0167).
    steg.push(
      I.rorelse([{ axel: 'X2', mal: abs(s2.plus) }], 't5Bauteil_Abtransport_3 N0090', 'G00 X2=+SWE.X2 M373 M372', { m: [373, 372] }),
      I.M([391, 370, 373], 't5Bauteil_Abtransport_3 N0158', 'Bromsen upp, X2 släpper'),
      I.rorelse([{ axel: 'X2', mal: abs(Math.max(s2.plus - Math.abs(diff), s2.minus + 1)) }], 't5Bauteil_Abtransport_3 N0160', 'X2 till omspänningsläget'),
      I.M([372, 390], 't5Bauteil_Abtransport_3 N0164', 'X2 spänner, bromsen ned'),
      I.vanta(500, 't5Bauteil_Abtransport_3 N0165', 'G04 0.5'),
      I.rorelse([{ axel: 'X2', mal: abs(s2.plus) }], 't5Bauteil_Abtransport_3 N0166', 'X2 till avläggningsläget'),
    );
  }
  steg.push(
    { typ: 'delat', nyckel: 'V.E.SPS_57', varde: del.langd, kalla: 't5Bauteil_Abtransport_3 N0095', text: 'V.E.SPS_57w = KP[2] (delens längd till 710)' },
    { typ: 'delat', nyckel: 'abfuhrdata', varde: { langd: del.langd, bredd: del.bredd, hojd: del.hojd, antal: 1, id: del.id }, kalla: 't5Bauteil_Abtransport_3 N0095–N0112', text: 'Delens data (SPS_57/58/93/94/75/84) till 710' },
    I.M(del.langd < param('X2_BROMS_MIN_LANGD') ? [370, 373] : [370, 373, 391], del.langd < param('X2_BROMS_MIN_LANGD') ? 't5Bauteil_Abtransport_3 N0114' : 't5Bauteil_Abtransport_3 N0116', 'X2 släpper delen'),
    I.M([392], 't5Bauteil_Abtransport_3 N0184', 'Abstapelung start (valfri)'),
    { typ: 'hallare', x1: false, x2: false, kalla: 't5Bauteil_Abtransport_3 N0185', text: 'V.E.SPS_52 = 0' },
    I.rorelse([{ axel: 'X2', mal: abs(param('X2_GND') + 50) }], 't5Bauteil_Abtransport_3 N0214', 'X2 till grundläget + 50'),
    I.rorelse([{ axel: 'X2', mal: abs(param('X2_GND')) }], 't5Bauteil_Abtransport_3 N0215', 'X2 till grundläget M388 M389 M390', { m: [388, 389, 390] }),
  );
  return { namn: 'UTMATNING', makro: 't5Ls_3 → t5Bauteil_Abtransport_3', text: 'Delen läggs av på utmatningen', steg };
}

function fasRest(x1HallerRest: boolean): Fas {
  const s1 = swe('X1');
  const s2 = swe('X2');
  const gnd1 = x1Gnd();
  const steg: Instruktion[] = [
    { ...I.rorelse([{ axel: 'Z1', mal: abs(param('GEO_SAKER_Z1')) }], 't5Abtr_3 N0023 L .park_spindle_Weinmann', 'Sågen parkeras'), kanal: 2 },
    { ...I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], 't5Abtr_3 N0023 L .park_spindle_Weinmann', 'Spindeln parkeras'), kanal: 3 },
    { typ: 'spindel', varv: 0, kalla: 't5Abtr_3 N0023 (park_spindle)', text: 'Spindeln stannar (M5)' },
  ];
  if (x1HallerRest) {
    const ablagg = param('X2_ABLAGGNINGSLAGE');
    steg.push(
      I.M([370, 373], 't5Abtransport_Rest_3 N0159', 'X2 öppnas'),
      I.rorelse([{ axel: 'X2', mal: abs(s2.minus) }], 't5Abtransport_Rest_3 N0161', 'X2 mot X1 (−SWE.X2) M294 M297 M287 M299 M291', { m: [294, 297, 287, 299, 291] }),
      {
        typ: 'om',
        villkor: { typ: 'jamfor', a: { typ: 'ist', axel: 'X1' }, op: '<', b: abs(s1.plus - (550 + param('X2_VERRIEGELUNG_ABFUHR'))) },
        da: [I.M([386], 't5Abtransport_Rest_3 N0168', 'Är utmatningen i grundläge?')],
        annars: [],
        kalla: 't5Abtransport_Rest_3 N0167',
        text: 'Resten för lång mot utskjutaren?',
      },
      I.rorelse([{ axel: 'X1', mal: abs(s1.plus - 3) }], 't5Abtransport_Rest_3 N0170', 'X1 helt fram'),
      I.M([372], 't5Abtransport_Rest_3 N0171', 'X2 spänner resten'),
      I.M([459, 466, 468], 't5Abtransport_Rest_3 N0172', 'X1 släpper, listerna upp'),
      I.vanta(500, 't5Abtransport_Rest_3 N0172+', 'G04 0.5'),
      { typ: 'hallare', x1: false, x2: true, kalla: 't5Abtransport_Rest_3 N0173–N0174', text: 'V.E.SPS_52 = 1, V.E.SPS_51 = 0' },
      I.M([294, 297, 287], 't5Abtransport_Rest_3 N0010', 'Quertransport: 210 helt öppen'),
      I.rorelse([{ axel: 'X2', mal: abs(param('X2_GND')) }], 't5Abtransport_Rest_3 N0011', 'X2 till grundläget M386', { m: [386] }),
      I.rorelse([{ axel: 'X2', mal: abs(s2.plus - (ablagg - param('X2_REST_UTSTICK'))) }], 't5Abtransport_Rest_3 N0016', 'X2 till bakkanten på utmatningen'),
      { typ: 'delat', nyckel: 'V.E.SPS_57', varde: { typ: 'rest' }, kalla: 't5Abtransport_Rest_3 N0042', text: 'V.E.SPS_57w = P8[6] − P7[38] (restens längd)' },
      I.M([370, 373, 391, 392], 't5Abtransport_Rest_3 N0055', 'X2 släpper resten, bromsen in'),
      { typ: 'hallare', x1: false, x2: false, kalla: 't5Abtransport_Rest_3 N0056', text: 'V.E.SPS_52 = 0' },
      I.rorelse(
        [
          { axel: 'X1', mal: abs(gnd1) },
          { axel: 'X2', mal: abs(param('X2_GND')) },
        ],
        't5Abtransport_Rest_3 N0057',
        'X1 och X2 till grundläget',
      ),
      I.M([390], 't5Abtransport_Rest_3 N0058', 'Bromsen grundläge'),
      I.vanta(500, 't5Abtransport_Rest_3 N0059', 'G04 0.5'),
      I.M([388, 389], 't5Abtransport_Rest_3 N0060', 'Utmatningens tvärtransport startar, data sparas'),
      I.M([390], 't5Abtransport_Rest_3 N0061', 'Bromsen grundläge'),
    );
  } else {
    steg.push({
      typ: 'om',
      villkor: { typ: 'signal', signal: SIGNAL.B523, varde: true },
      da: [
        I.M([458], 't5Abtransport_Rest_3 N0183', 'X1 griper resten'),
        I.rorelse([{ axel: 'X1', mal: { typ: 'max', a: { typ: 'ist', axel: 'X1', plus: -800 }, b: abs(s1.minus) } }], 't5Abtransport_Rest_3 N0184–N0188', 'X1 drar resten 800 mm bakåt'),
        I.M([459, 466, 468], 't5Abtransport_Rest_3 N0189', 'X1 släpper, listerna upp'),
      ],
      annars: [],
      kalla: 't5Abtransport_Rest_3 N0182',
      text: 'Ser B523 en rest?',
    });
  }
  steg.push(I.rorelse(
    [
      { axel: 'X1', mal: abs(gnd1) },
      { axel: 'X2', mal: abs(param('X2_GND')) },
    ],
    't5Abtr_3 N0012 SCHLUSS',
    'G00 X=X1_GND X2=X2_GND M290 M466 M468',
    { m: [290, 466, 468] },
  ));
  return { namn: 'REST', makro: 't5Abtr_3 → t5Abtransport_Rest_3', text: x1HallerRest ? 'Resten tas ut på utmatningssidan' : 'Resten ligger kvar (X1 håller den inte)', steg };
}

/** Delen ligger i maskinen (P7[26] = 1): ingen X2-rörelse, bara delens data till 710 (t5Bauteil_Abtransport_3 N0219–N0255). */
function fasUtmatningIMaskinen(del: Del): Fas {
  return {
    namn: 'UTMATNING',
    makro: 't5Ls_3 → t5Bauteil_Abtransport_3 N0219 ff.',
    text: 'Delen ligger i maskinen och skjuts ut med spånskjutaren ("Teil liegt in der Maschine")',
    steg: [
      { typ: 'delat', nyckel: 'V.E.SPS_57', varde: del.langd, kalla: 't5Bauteil_Abtransport_3 N0220', text: 'V.E.SPS_57w = KP[2] (delens längd)' },
      { typ: 'delat', nyckel: 'abfuhrdata', varde: { langd: del.langd, bredd: del.bredd, hojd: del.hojd, antal: 1, id: del.id, iMaskinen: true }, kalla: 't5Bauteil_Abtransport_3 N0220–N0230', text: 'Delens data (SPS_57/58/93/94/75/83) till 710' },
      { typ: 'delat', nyckel: 'V.E.SPS_84', varde: 9999, kalla: 't5Bauteil_Abtransport_3 N0231', text: 'V.E.SPS_84w = 9999 ("Bauteil kann in der Maschine liegen deshalb Platz 1")' },
      I.vanta(800, 't5Bauteil_Abtransport_3 N0233', 'G04 0.8'),
      I.M([389], 't5Bauteil_Abtransport_3 N0234', 'Teile in der SPS speichern'),
      I.vanta(100, 't5Bauteil_Abtransport_3 N0235', 'G04 0.1'),
      I.M([393], 't5Bauteil_Abtransport_3 N0236', 'Teile in der SPS wieder löschen ("Teile sind unten raus gekommen")'),
      { typ: 'hallare', x1: false, x2: false, kalla: 't5Bauteil_Abtransport_3 N0247–N0255', text: 'V.E.SPS_52 = 0, V.E.P7[26] = 0' },
    ],
  };
}

/**
 * Vändning mitt i delen (t5Uk_3, gren "Keine Wendestation vorhanden" N0305 ff. med X1 som håller balken):
 * balken läggs ned framför maskinen och skjuts från listerna, 618 för tillbaka den till bordet (M472),
 * operatören vänder den (TXT32271 + M277), 618 matar in den igen (M474) och den mäts in på nytt
 * (N0434–N0600, som t5Ef_3/t5Rt_3) med P8[1] = MESS.X − KP[80] så att råämneskoordinaterna gäller som förut.
 */
function fasUmkanten(delEfter: Del, vinkel: number, xrFram: number, delId: string): Fas {
  const gnd = x1Gnd();
  const s = swe('X1');
  const sida = btlSidaFor('upp', delEfter.orientering);
  const ablagg = param('UMKANT_ABLAGE') + param('UMKANT_ABLAGE_KORR');
  const grepp = greppMatt(delEfter.bredd, delEfter.hojd);
  const steg: Instruktion[] = [
    { ...I.rorelse([{ axel: 'Z1', mal: abs(param('GEO_SAKER_Z1')) }], 't5Uk_3 N0104 L .park_spindle_Weinmann', 'Sågen parkeras'), kanal: 2 },
    { ...I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], 't5Uk_3 N0104 L .park_spindle_Weinmann', 'Spindeln parkeras'), kanal: 3 },
    { typ: 'spindel', varv: 0, kalla: 't5Uk_3 N0104 (park_spindle)', text: 'Spindeln stannar (M5)', kanal: 3 },
    I.M([294, 297, 299], 't5Uk_3 N0226–N0227', '210 öppnas'),
    I.M([370, 373, 377], 't5Uk_3 N0312', 'X2 och bordet öppnas'),
    I.rorelse([{ axel: 'X1', mal: uMal(xrFram - ablagg) }, { axel: 'X2', mal: abs(param('X2_GND')) }], 't5Uk_3 N0321', `G00 X=P1348−NP X2=X2_GND: framkanten ${fmt(ablagg)} mm före B526 ("Vorderkante vor die Maschine legen")`),
    I.vanta(1000, 't5Uk_3 N0322', 'G04 1'),
    I.M([459, 457], 't5Uk_3 N0329', 'X1 öppnar, hållcylindern upp'),
    I.vanta(500, 't5Uk_3 N0330', 'G04 0.5'),
    { typ: 'hallare', x1: false, x2: false, kalla: 't5Uk_3 N0360', text: 'V.E.SPS_51 = 0' },
    {
      typ: 'om',
      villkor: { typ: 'jamfor', a: { typ: 'ist', axel: 'X1', plus: 1200 }, op: '<', b: abs(gnd) },
      da: [I.rorelse([{ axel: 'X1', mal: { typ: 'ist', axel: 'X1', plus: 1200 } }], 't5Uk_3 N0336', 'X1 1200 mm fram över balken')],
      annars: [],
      kalla: 't5Uk_3 N0332',
      text: 'ABS.X + 1200 < X1_GND?',
    },
    I.M([450], 't5Uk_3 N0341', 'Avtryckarrullen fram (över träet)'),
    I.rorelse([{ axel: 'X1', mal: abs(gnd) }], 't5Uk_3 N0347–N0352', 'G00 X=X1_GND M450: balken skjuts från listerna', { m: [450] }),
    I.M([451, 466, 468], 't5Uk_3 N0353–N0356', 'Rullen tillbaka, listerna upp'),
    {
      typ: 'operator',
      meddelande: 'Tryck Zyklus Start: 618 för tillbaka balken till bordet för vändning (618 meddelande 16 "Abräumen")',
      larm: '618/16',
      kalla: 'F_618_Balken_umkanten S015 (PLC 99378 Meldung 16)',
      text: 'Operatören kvitterar "Abräumen"',
    },
    I.M([472], 't5Uk_3 N0358', '618 Umkanten: bandet för tillbaka balken till bordet (S015 "Abräumen" kvitteras med Zyklus Start)'),
    {
      typ: 'operator',
      meddelande: `Vänd balken ${vinkel}° om längdaxeln (BTL-sida ${sida} uppåt) och tryck Zyklus Start`,
      vinkel,
      kalla: 't5Uk_3 N0368 #MSG TXT32271 KP[79]',
      text: `"Bitte den Balken um ${vinkel} Grad umkanten"`,
    },
    I.M([277, 456, 451], 't5Uk_3 N0370', 'NC-Satz quittieren (väntar på Zyklus Start), hållcylindern ned'),
    { typ: 'operator', meddelande: null, kalla: 't5Uk_3 N0370', text: 'Meddelandet tas bort' },
    I.M([466, 468], 't5Uk_3 N0371', 'Listerna upp'),
    I.M([474], 't5Uk_3 N0372', 'Väntar tills balken matats in igen (618 S040 → S050)'),
    // Ommätningen (N0434–N0600), som t5Uk_3 gör den: balken är redan inmatad (M474) och ligger under X1, så mätläge 3
    // (M464) och ingen ny balkbegäran (M429 i N0469 utelämnad [T]). X1 backar delens längd + 500 (N0481–N0490) och söker
    // balkänden bakåt om B523 ser trä (Suchfahrt_zurueck N0038–N0073), annars framåt (Suchfahrt_vor N0016–N0037).
    { typ: 'delat', nyckel: 'bormatt', varde: { langd: delEfter.langd, bredd: delEfter.bredd, hojd: delEfter.hojd }, kalla: 't5Uk_3 N0443–N0444', text: 'V.E.P7[21]/[22] = KP[3]/KP[4] efter vändningen' },
    I.M([285, 287, 294, 297, 299, 377, 459, 464, 465, 471], 't5Uk_3 N0469', '210 öppen, X1 öppen, mätläge 3, B523 fri (inverterad), lyftskenor ned'),
    I.M([466, 468], 't5Uk_3 N0473', 'Listerna upp'),
    I.M([278], 't5Uk_3 N0474', 'Balken inlagd kvitteras'),
    I.M([457], 't5Uk_3 N0475', 'Hållcylindern upp'),
    I.rorelse(
      [{ axel: 'X1', mal: { typ: 'max', a: { typ: 'ist', axel: 'X1', plus: -(delEfter.langd + 500) }, b: abs(s.minus + 1) } }],
      't5Uk_3 N0481–N0490',
      'X1 backar KP[2] + 500 mm M467',
      { m: [467] },
    ),
    {
      typ: 'om',
      villkor: { typ: 'signal', signal: SIGNAL.B523, varde: false },
      da: [
        I.M([459, 462], 't5Uk_3 N0017', 'Mätläge 1 (B523 rak)'),
        { typ: 'matfard', axel: 'X1', mal: abs(s.plus), f: 50, spara: 'UK_ANDE', krav: true, larm: 'WBZ/940', kalla: 't5Uk_3 N0018', text: 'G100 F50 X=+SWE: X1 söker balkänden framåt (Suchfahrt_vor)' },
      ],
      annars: [
        I.M([464], 't5Uk_3 N0040', 'Mätläge 3 (B523 inverterad)'),
        { typ: 'matfard', axel: 'X1', mal: abs(s.minus + Math.abs(grepp) + 5), f: 150, spara: 'UK_ANDE', krav: true, larm: 'WBZ/940', kalla: 't5Uk_3 N0047', text: 'G100 F150 X=−SWE+|P7[13]|+5: X1 söker balkänden bakåt (Suchfahrt_zurueck)' },
      ],
      kalla: 't5Uk_3 N0491',
      text: 'Ser B523 trä (V.E.SPS_61r)?',
    },
    I.rorelse([{ axel: 'X1', mal: { typ: 'max', a: { typ: 'matt', namn: 'UK_ANDE', plus: grepp }, b: abs(s.minus + 1) } }], 't5Uk_3 N0030/N0062', `G00 X=V.A.MESS.X+P7[13] (${fmt(grepp)} mm, greppläget)`),
    I.M([467, 468], 't5Uk_3 N0064', 'Huvudlisten ned, främre listen upp'),
    I.M([458, 463, 456], 't5Uk_3 N0068', 'X1 spänner, mätläge 2 (B526), hållcylindern ned'),
    { typ: 'hallare', x1: true, x2: false, kalla: 't5Uk_3 N0069', text: 'V.E.SPS_51 = 1' },
    ...matfard2Steg(delEfter, xrFram),
    ...spannSteg(delEfter, xrFram),
  ];
  return { namn: 'UMKANTEN', makro: 't5Uk_3', text: `Vändning ${vinkel}° (operatören vid 618) och ommätning`, steg, del: delId };
}

/**
 * Omgrepp med X1 när balken är längre än X1:s väg (V.E.SPS_86 = 1): t5Nachgreifen_3 N0899–N0912 med
 * Suchfahrt_zurueck N0328–N0448. 210 håller balken medan X1 söker balkänden bakåt; hittas den griper X1 vid
 * MESS.X + P7[13] och rålängden blir känd, annars där sökningen slutade.
 */
function nachgreifenSteg(nr: number, grepp: number): Instruktion[] {
  const s = swe('X1');
  const ande = `NG_ANDE_${nr}`;
  return [
    I.M([386], 't5Nachgreifen_3 N0900', 'Är utmatningen fri?'),
    I.M([370, 373, 299], 't5Nachgreifen_3 N0901', 'X2 lös, bromsen i 210 av'),
    I.rorelse([{ axel: 'X1', mal: abs(s.plus - param('X1_SPARRZON_SPANNING') - 1) }], 't5Nachgreifen_3 N0903–N0905', 'G00 X=+SWE−SPS_53−1: X1 för balken fram till före spänningen'),
    I.M([292, 295, 298, 286], 't5Nachgreifen_3 N0906', 'Spannen 1 und Bremse rein'),
    { typ: 'omgrepp', hallare: 'X1', fas: 'slapp', kalla: 't5Nachgreifen_3 N0907–N0908', text: 'G92 X=0, P1395 = ABS.X (X1:s läge sparas)' },
    I.M([459], 't5Nachgreifen_3 N0909', 'X1 öppnar'),
    { typ: 'hallare', x1: false, x2: false, kalla: 't5Nachgreifen_3 N0909', text: '210 håller balken' },
    I.M([464, 471], 't5Nachgreifen_3 N0338', 'Mätläge 3 (balkänden bakåt), lyftskenorna ned'),
    I.vanta(1000, 't5Nachgreifen_3 N0348', 'G04 1'),
    {
      typ: 'matfard',
      axel: 'X1',
      mal: abs(s.minus + Math.abs(grepp) + 800),
      f: 100,
      spara: ande,
      krav: false,
      larm: 'WBZ/941',
      kalla: 't5Nachgreifen_3 N0351',
      text: 'G100 F100 X=−SWE+|P7[13]|+800: X1 söker balkänden bakåt',
    },
    {
      typ: 'om',
      villkor: { typ: 'matt', namn: ande },
      da: [I.rorelse([{ axel: 'X1', mal: { typ: 'max', a: { typ: 'matt', namn: ande, plus: grepp }, b: abs(s.minus + 1) } }], 't5Nachgreifen_3 N0353–N0360', `G00 X=MESS.X+P7[13] (${fmt(grepp)} mm, greppläget)`)],
      annars: [],
      kalla: 't5Nachgreifen_3 N0352',
      text: 'Hittades balkänden?',
    },
    I.M([458], 't5Nachgreifen_3 N0361/N0373', 'X1 spänner'),
    { typ: 'hallare', x1: true, x2: false, kalla: 't5Nachgreifen_3 N0362', text: 'V.E.SPS_51 = 1' },
    { typ: 'omgrepp', hallare: 'X1', fas: 'grip', ande, kalla: 't5Nachgreifen_3 N0371/N0385/N0392', text: 'P8[1] += X1:s väg; balkänden hittad → P8[6] och SPS_86 = 0' },
    I.M([299], 't5Nachgreifen_3 N0912', 'Bremse raus'),
  ];
}

/**
 * Omgrepp med X2 närmare spindeln (t5Nachgreifen_3 X2_Umspannen N0012–N0147, "X2 spannt näher hin"): X2 för
 * balken så att bearbetningens början står vid verktyget, 210 spänner och bromsar, X2 släpper, går till
 * grundläget och spänner igen. X2_0 räknas om med X2:s väg (N0088).
 */
function umspannX2Steg(uPut: number): Instruktion[] {
  return [
    I.rorelse([{ axel: 'X2', mal: uMal(uPut) }], 't5Nachgreifen_3 N0070', 'X2 för balken till omspänningsläget'),
    I.M([292, 298, 286, 295], 't5Nachgreifen_3 N0078', '210 spänner och bromsar'),
    I.M([370, 373], 't5Nachgreifen_3 N0080', 'X2 släpper'),
    I.vanta(500, 't5Nachgreifen_3 N0081', 'G04 0.5'),
    { typ: 'hallare', x1: false, x2: false, kalla: 't5Nachgreifen_3 N0080', text: '210 håller balken' },
    { typ: 'omgrepp', hallare: 'X2', fas: 'slapp', kalla: 't5Nachgreifen_3 N0082', text: 'X2:s läge sparas' },
    I.rorelse([{ axel: 'X2', mal: abs(param('X2_GND')) }], 't5Nachgreifen_3 N0082', 'X2 till grundläget (närmare spindeln)'),
    I.M([372, 375], 't5Nachgreifen_3 N0083–N0084 L t5Spannen_X2, M375', 'X2 spänner'),
    { typ: 'omgrepp', hallare: 'X2', fas: 'grip', kalla: 't5Nachgreifen_3 N0088', text: 'V.E.P8[2] räknas om (X2_0 += X2:s väg)' },
    { typ: 'hallare', x1: false, x2: true, kalla: 't5Nachgreifen_3 N0083', text: 'V.E.SPS_52 = 1' },
    I.M([294, 297, 299], 't5Nachgreifen_3 N0085', '210 öppnas'),
    I.M([293, 295, 292], 'Eget beslut [T] (som efter överlämningen)', '210 spänner igen före bearbetning med X2'),
  ];
}

// ── Planeraren ──────────────────────────────────────────────────────────────

interface Opstatus {
  op: Bearbetning;
  /** Bearbetningens utsträckning på delen (kedjan: xUtstrackning, annars Bearbetning.xMin/xMax) – för resten bakom. */
  xMin: number;
  xMax: number;
  banor: Bana[];
  /** Nästningens förskjutning: banornas xr (ANSKARNING + x) + delta = råämneskoordinaten. */
  delta: number;
  xrMin: number;
  xrMax: number;
  uMin: number;
  uMax: number;
  slutkap: boolean;
  startkap: boolean;
  /** Görs efter vändningen (Umkanten). */
  efterVand: boolean;
  /**
   * Görs efter det avskiljande slutkapet medan X2 håller delen och X1 har dragit undan resten (efterBana): ändbearbetning
   * i bakänden (t5FrTa/102 KP97 = 1 efter KP90 = 11 i uterumxtakstolarx2026x10.MPR rad 711 → 812 [V]).
   */
  efterSlutkap: boolean;
}

/** Verktygslinjens D (maskindata.ts geoD) för en bana. */
const banaD = (b: Bana): number => geoD(b.linje, b.verktyg);

/**
 * Får X1 köra in i spännzonen (de sista SPS_53 mm före +SWE) för bearbetningen? t5Nachgreifen_3 N0597–N0652
 * V.L.POS_VOR_SPANNER: sågen (WK142) och markeraren (WK300) får det (210 öppnas helt, N1144 M287 M294 M297);
 * spindeln och underfluren stannar före spänningen – annars grips om eller X2 tar över (09 §7 regel 2).
 */
const iZonTillaten = (s: Opstatus): boolean => s.banor.every((b) => b.linje === 'sag' || b.linje === 'markare');

/**
 * Banan kan bara köras när delen är avskild bakom (efter det avskiljande slutkapet, X2 håller delen och X1 har dragit
 * undan resten):
 *  - CAM:s flagga Bana.efterSlutkap (102 med Freischneiden mot bakänden, KP97 = 1; cam/skiva.ts SKIVA_BAKANDE_EFTER_SLUTKAP);
 *  - en bana med vågrätt verktyg (106/206/202 …) vars aggregatreferens står helt bakom delens bakände (ändbearbetning,
 *    spri 6): aggregatet står då i delens höjd, i råämnets rest (tvillingen: "aggregathuset till verktyg 106 i trä
 *    (balk B1R)", korpus 2026-11-30-17-08-02: 23 delar). t5FrTah N0093–N0099 hoppar över spri 6 utan X2 [V], och
 *    korpusen (704 MPR) har efter KP[90] = 11 949 t5FrPP/108 spri 6 och 206 t5FrTa/102 med KP97 = 1 [V].
 *    Skivfräsarna (102/108) avgör CAM själv med husets läge (cam/skiva.ts husIRestenBakom): ett grunt säte ovanifrån
 *    har C-axeln bortom bakänden men huset över resten (KORTLING-3 279,5 × 45 × 45, 4-030-2 djup 35: ingen krock).
 */
export function efterBana(b: Bana, del: Del): boolean {
  if (b.efterSlutkap) return true;
  return b.linje === 'spindel' && b.verktyg.axel === 'horisontell' && b.xrMin > param('ANSKARNING') + del.langd + 0.5;
}

/** Samma bearbetning med en delmängd av banorna (u- och xr-intervall räknas om). */
function medBanor(s: Opstatus, banor: Bana[], slutkap: boolean): Opstatus {
  return {
    ...s,
    banor,
    slutkap,
    uMin: Math.min(...banor.map((b) => banaD(b) + b.xrMin + s.delta)),
    uMax: Math.max(...banor.map((b) => banaD(b) + b.xrMax + s.delta)),
    xrMin: Math.min(...banor.map((b) => b.xrMin)) + s.delta,
    xrMax: Math.max(...banor.map((b) => b.xrMax)) + s.delta,
  };
}

/** Planera en del ur ett eget råämne (offset ANSKARNING). Fel i planen gör att sekvensen vägrar köra delen. */
export function planera(del: Del, opt: PlanOptioner = {}): Stegplan {
  return planeraRamne([{ del, offset: param('ANSKARNING') }], opt);
}

/**
 * Planera ett råämne med delarna i den ordning de ligger (src/job/nastning.ts). Alla delar utom den sista
 * måste kunna kapas medan X1 håller resten (fall a); den sista får lämnas över till X2 (fall b).
 */
export function planeraRamne(delar: PlanDel[], opt: PlanOptioner = {}): Stegplan {
  if (!delar.length) throw new Error('Råämnet har inga delar');
  const fel: string[] = [];
  const varningar: string[] = [];
  const ansk = param('ANSKARNING');
  const kerf = param('SAG_KERF');
  const forsta = delar[0].del;
  const grepp = greppMatt(forsta.bredd, forsta.hojd);
  const s1 = swe('X1');
  const s2 = swe('X2');
  const x2Gnd = param('X2_GND');
  const flera = delar.length > 1;

  // ── Banor per del (kedjan med fas 1 som reserv, validera.ts kedja) ──
  const underlag = delar.map((pd, k) => {
    const { del, offset } = pd;
    const val = valideraDel(del);
    fel.push(...val.fel);
    varningar.push(...val.varningar);
    const vand = vandningFor(del);
    const efter = new Set(vand?.efter ?? []);
    const delta = offset - ansk;
    const status = (op: Bearbetning, d: Del, start: boolean, slut: boolean, efterVand: boolean, r: Kedjeresultat = kedja(op, d)): Opstatus | null => {
      if (!r.ok) {
        // Bearbetningar ur BTL-filen som inte kan köras hoppas över (valideraDel varnar); automatiska kap måste gå.
        if (op.nyckel.endsWith('-auto')) fel.push(`${op.nyckel}: ${r.orsak}`);
        return null;
      }
      for (const a of r.anm) varningar.push(`Del ${del.id} ${op.nyckel}: ${a}`);
      // Ofullständig bearbetning (kapat djup, överhoppad del) görs ändå, som WuPWorks (09 §1.2) – varning, inte fel.
      for (const a of r.ofullstandig) varningar.push(`Del ${del.id} ${op.nyckel}: OFULLSTÄNDIG – ${a}`);
      const uMin = Math.min(...r.banor.map((b) => banaD(b) + b.xrMin + delta));
      const uMax = Math.max(...r.banor.map((b) => banaD(b) + b.xrMax + delta));
      const xrMin = Math.min(...r.banor.map((b) => b.xrMin)) + delta;
      const xrMax = Math.max(...r.banor.map((b) => b.xrMax)) + delta;
      // Banans xr räknar med anfarten (sågens U-bana R + 20 mm utanför delen); resten bakom räknas på delen.
      const x = r.x ?? { xMin: op.xMin, xMax: op.xMax };
      return { op, xMin: x.xMin, xMax: x.xMax, banor: r.banor, delta, xrMin, xrMax, uMin, uMax, startkap: start, slutkap: slut, efterVand, efterSlutkap: false };
    };
    // Varje bearbetning i den orientering den görs: efter vändningen (och alla slutkap när delen vänds) i den nya.
    const iOrientering = del.bearbetningar.map((b) => {
      const sen = vand !== undefined && (efter.has(b.id) || arSlutsnitt(b, del));
      return { op: sen ? (vand.del.bearbetningar.find((x) => x.id === b.id) ?? b) : b, d: sen ? vand.del : del, sen };
    });
    // Kap: 1/2-010 och bearbetningar i delens ände som skär igenom hela delen (kedjans `avskiljande`, t.ex. ett urtag
    // 1-030 vars banor kapar änden): de skiljer delen från råämnet och görs som start- respektive slutkap.
    // Dubbelkapet 1/2-011 i en ände räknas också som kap: delen blir fri först efter båda snitten (09, 07 §3.6).
    const arKap = (x: { op: Bearbetning; d: Del }): boolean => {
      if (x.op.typ === 'kap') return true;
      if (x.op.grupp !== 1 && x.op.grupp !== 2) return false;
      if (x.op.typ === 'dubbelkap') return true;
      const r = kedja(x.op, x.d);
      return r.ok && r.avskiljande === true;
    };
    const kap = iOrientering.filter(arKap);
    const startkap = kap.filter((x) => x.op.grupp === 2).sort((a, b) => a.op.xMin - b.op.xMin);
    const slutkap = kap.filter((x) => x.op.grupp === 1).sort((a, b) => a.op.xMin - b.op.xMin);
    const mellan = iOrientering
      .filter((x) => !kap.includes(x))
      .sort((a, b) => Number(a.sen) - Number(b.sen) || a.op.xMin - b.op.xMin || b.op.prioritet - a.op.prioritet);
    // En laxstjärt (055) görs efter fickan den sitter i (053/052/030/034 som överlappar längs balken): halsen ska gå
    // fritt i redan bortfräst material (09 §4, WUP Testverbindung: TA 4 före PAF 4).
    for (let i = 0; i < mellan.length; i++) {
      if (mellan[i].op.process !== 55) continue;
      const j = mellan.findIndex(
        (x, k) => k > i && x.sen === mellan[i].sen && [30, 34, 52, 53].includes(x.op.process) && x.op.xMin < mellan[i].op.xMax && x.op.xMax > mellan[i].op.xMin,
      );
      if (j > i) mellan.splice(i, 0, ...mellan.splice(j, 1));
    }
    const startOps = startkap.map((x) => status(x.op, x.d, true, false, false)).filter((x): x is Opstatus => x !== null);
    const mellanOps = mellan.map((x) => status(x.op, x.d, false, false, x.sen)).filter((x): x is Opstatus => x !== null);
    const slutOps = slutkap.map((x) => status(x.op, x.d, false, true, x.sen)).filter((x): x is Opstatus => x !== null);
    // WuPWorks lägger alltid till raka start- och slutkap på varje del (07 §3.6: SG 0 … i=2 och SG lx … i=1). De
    // utelämnas bara när ett kap redan skär rakt vid x = 0 resp. x = längd. En senare dels startkap är samma snitt som
    // föregående dels slutkap (07 §3.8: delarna ligger en kerf isär) och görs inte igen ("Luftschnitt").
    if (k === 0 && !startOps.some((x) => x.op.typ === 'kap' && x.xMax <= 0.5)) {
      const x = status(autoKap(del, false), del, true, false, false);
      if (x) startOps.unshift(x);
    }
    const dSlut = vand ? vand.del : del;
    if (!slutOps.some((x) => x.op.typ === 'kap' && x.xMin >= dSlut.langd - 0.5)) {
      const x = status(autoKap(dSlut, true), dSlut, false, true, vand !== undefined);
      if (x) slutOps.push(x);
    }
    slutOps.sort((a, b) => a.xMin - b.xMin);
    // En ändbearbetning med flera banor (urtag/tapp i änden: snitt + ficka, dubbelkap: två snitt) görs före det
    // avskiljande snittet medan X1 håller råämnet (09 §8, t5Sg_3 KP[90] = 11 sist): övriga banor först, sågsnittet sist.
    // Ett dubbelkap (1-011, två begränsade snitt) skiljer inte delen säkert: båda snitten görs före det raka slutkapet,
    // som skiljer delen och där X2 spänner med (delen är fri först efter båda snitten).
    const forarbete: Opstatus[] = [];
    const separerande: Opstatus[] = [];
    for (const x of slutOps) {
      if (x.op.typ === 'dubbelkap' && !(kedja(x.op, x.efterVand && vand ? vand.del : del) as { avskiljande?: boolean }).avskiljande) {
        forarbete.push(medBanor(x, x.banor, false));
        continue;
      }
      if (x.banor.length < 2) {
        separerande.push(x);
        continue;
      }
      const ordnade = [...x.banor.filter((b) => b.linje !== 'sag'), ...x.banor.filter((b) => b.linje === 'sag')];
      forarbete.push(medBanor(x, ordnade.slice(0, -1), false));
      separerande.push(medBanor(x, [ordnade[ordnade.length - 1]], true));
    }
    // Det avskiljande snittet (KP[90] = 11) är det raka vid delens ände; sneda ändsnitt vars kapplan går ut bakom delen
    // (kap.xMax > längd: snittet fortsätter in i resten) görs efter det med X2 (KP[90] = 12) [V: AKN__8000_8000__p1.mpr
    // rad 982 → 1083/1184, 2738 → 2839/2940; Amorbach__14000_8000__p2.MPR rad 1232 → 1333: alla fyra punkterna för
    // KP[90] = 11 på x = delens längd]. Ett sådant snitt skiljer inte delen inom dess egen längd och kan lämna balken hel
    // (tvillingen: "Insågning", t5Sg_3 N0582 X2 sliter isär balken). En kort del som X2 aldrig tar (≤ P7[4]) behåller
    // ordningen: där hoppas snitten efter det avskiljande över ("Teil liegt in der Maschine").
    const gar = (x: Opstatus): boolean => x.op.typ === 'kap' && x.op.kap !== undefined && x.op.kap.xMax > dSlut.langd + 0.5;
    if (dSlut.langd > param('X2_GUTTEIL_SPANESKJUTARE') && separerande.length > 1 && gar(separerande[0])) {
      const j = separerande.findIndex((x) => x.op.typ === 'kap' && x.op.kap !== undefined && !gar(x));
      if (j > 0) separerande.unshift(...separerande.splice(j, 1));
    }
    // Banor som kräver att delen redan är avskild (efterBana) flyttas efter slutkapen: X2 håller delen och X1 drar undan
    // resten först (t5Sg_3 N2020–N2027, t5FrRaum_Sp124 N0041–N0068 "mit X2 bearbeiten").
    // X2 når bara ställen minst P7[34] + P7[19] från delens framkant med X2 i grundläget (t5Uebergeben_3 N0119–N0133,
    // P1299 = P7[49]); på en kortare del når X2 inte ett aggregat vid bakänden efter slutkapet. Då används CAM:s
    // strategi utan "efter slutkapet" (t.ex. 104 ovanifrån) före slutkapet om den finns – WuPWorks vänder en sådan del
    // ände mot ände (09 §7), vilket planeraren inte gör.
    const startXMax = Math.max(0, ...startOps.map((x) => x.xMax));
    const x2Nar = (b: Bana): boolean => b.linje === 'sag' || b.xrMin - ansk - startXMax + (banaD(b) - geoD('spindel')) >= param('X2_SPINDEL_AVSTAND') + param('X2_MIN_VIRKE') - 1e-6;
    const fore: Opstatus[] = [];
    const efterOps: Opstatus[] = [];
    for (const x of [...mellanOps, ...forarbete]) {
      const d = x.efterVand && vand ? vand.del : del;
      const e = x.banor.filter((b) => efterBana(b, d));
      if (!e.length) {
        fore.push(x);
        continue;
      }
      if (!e.every(x2Nar) && e.length === x.banor.length && !x.slutkap) {
        const alt = kedjaUtanEfterSlutkap(x.op, d);
        if (alt?.ok && !alt.banor.some((b) => efterBana(b, d))) {
          const y = status(x.op, d, false, false, x.efterVand, alt);
          if (y) {
            varningar.push(`Del ${del.id} ${x.op.nyckel}: X2 når inte delens bakände efter slutkapet – görs i stället före slutkapet (${alt.banor.map((b) => b.verktyg.nr).join(', ')}).`);
            fore.push(y);
            continue;
          }
        }
      }
      if (e.length < x.banor.length) fore.push(medBanor(x, x.banor.filter((b) => !efterBana(b, d)), false));
      efterOps.push({ ...medBanor(x, e, false), efterSlutkap: true });
    }
    const ordning: Opstatus[] = [...startOps, ...fore, ...separerande, ...efterOps];
    return { pd, vand, ordning };
  });

  // ── Rålängd och koordinater ──
  const sistaPd = delar[delar.length - 1];
  // KP[19] nyttolängd (förbrukad längd, t5Rt_3 N0452–N0456): sista delens offset + längd + kerf.
  const nyttolangd = sistaPd.offset + sistaPd.del.langd + kerf;
  const x1Max = s1.plus - 3; // t5Rt_3 N0341: P8[4] = +SWE − P8[1] − 3
  // uMaxX1 = x1Max − P8[1] = rålängd + (x1Max − P7[10] − P7[13]) (t5Rt_3 N0165/N0341).
  const uReserv = x1Max - param('X1_LICHTTASTER_AVSTAND') - grepp;
  // Antagen rålängd när ingen är angiven: kortaste råämne där X1 håller resten genom hela råämnet
  // (MinRestlaengeNachSaegen bakom slutkapen, MinRestlaengeNachBearbeitung bakom övriga, 06 §3.5)
  // och där X1 når varje bana (u ≤ uMaxX1). Banorna efter slutkapet görs med X2 och kräver inget av X1. Aldrig kortare än
  // MIN_RALANGD: t5Rt_3 hittar inte änden på ett kortare råämne (X1 spänner i luften, 610/2).
  const minstaRa = Math.max(
    param('MIN_RALANGD'),
    nyttolangd + param('MIN_REST_SAGNING'),
    ...underlag.flatMap((u) => [
      ...u.ordning.filter((s) => s.slutkap || arKilparSnitt(s.op)).map((s) => u.pd.offset + s.xMax + kerf + param('MIN_REST_SAGNING')),
      // Kil B:s snitt (kilpar.ts) är ett sågsnitt genom hela delen: MinRestlaengeNachSaegen, som slutkapet.
      ...u.ordning.filter((s) => !s.slutkap && !s.startkap && !s.efterSlutkap && !arKilparSnitt(s.op)).map((s) => u.pd.offset + s.xMax + param('MIN_REST_BEARBETNING')),
      ...u.ordning.filter((s) => !s.efterSlutkap).map((s) => s.uMax - uReserv + (iZonTillaten(s) ? 0 : param('X1_SPARRZON_SPANNING') - 3)),
    ]),
  );
  const ralangd = opt.ralangd ?? Math.ceil(minstaRa);
  if (opt.ralangd === undefined) varningar.push(`Planerad med antagen rålängd ${fmt(ralangd)} mm; planeras om efter mätningen.`);
  else if (!opt.ralangdUppmatt && !opt.nachgreifen && opt.ralangd < param('MIN_RALANGD')) {
    varningar.push(`Råämnet ${fmt(opt.ralangd)} mm är kortare än MIN_RALANGD ${fmt(param('MIN_RALANGD'))} mm: t5Rt_3 N0066–N0069 drar X1 till X1_GND − 1200 före sökningen bakåt och kan missa änden (610/2).`);
  }
  if (ralangd + 2 < nyttolangd) fel.push(`Råämnet ${fmt(ralangd)} mm är kortare än nyttolängden ${fmt(nyttolangd)} mm (t5Rt_3 N0456 → Balken_raus, TXT32273 "Soll/Ist").`);
  const rest = ralangd - nyttolangd;
  if (rest > 0 && rest < param('MIN_REST_SAGNING')) varningar.push(`Resten blir ${fmt(rest)} mm (< MIN_REST_SAGNING ${fmt(param('MIN_REST_SAGNING'))} mm): X1 kan inte hålla resten vid slutkapet – resten blir liggande.`);

  // P8[1] när balkänden är hittad; med Nachgreifen (SPS_86 = 1) är det uppmätta P8[1] ett annat tills X1 gripit om.
  const p8_1Ande = forvantatP8_1(ralangd, grepp);
  const p8_1 = opt.nachgreifen?.p8_1 ?? p8_1Ande;
  const uMaxX1 = x1Max - p8_1Ande;
  const ng = { aktiv: opt.nachgreifen !== undefined, p8_1, nr: 0 };
  if (ng.aktiv) varningar.push('Balken är längre än X1:s väg (V.E.SPS_86 = 1): X1 griper om under bearbetningen (t5Nachgreifen_3).');
  /** Hur långt X1 når: helt fram när balkänden är hittad, annars före spänningen (t5Rt_3 N0340–N0348). */
  const x1Rackvidd = (): number => x1Max - (ng.aktiv ? param('X1_SPARRZON_SPANNING') : 0) - ng.p8_1;
  /** Ett omgrepp med X1: var X1 griper och om balkänden hittas (t5Nachgreifen_3 N0903, Suchfahrt_zurueck N0351–N0385). */
  const nachgreif = (kanal: number): Instruktion[] => {
    const a = s1.plus - param('X1_SPARRZON_SPANNING') - 1;
    const slut = s1.minus + Math.abs(grepp) + 800;
    // B523 passerar balkänden när X1 står där: framkanten ligger P7[10] − P8[1] före klon, änden rålängden bakom.
    const ande = a + param('X1_LICHTTASTER_AVSTAND') - ng.p8_1 - ralangd;
    const hittad = ande >= slut;
    const klo = hittad ? Math.max(ande + grepp, s1.minus + 1) : slut;
    ng.p8_1 += klo - a;
    ng.aktiv = !hittad;
    ng.nr++;
    return iKanal(kanal, nachgreifenSteg(ng.nr, grepp));
  };
  /** Omgrepp med X1 tills X1 når uMax (eller balkänden är hittad). */
  const x1Nar = (uMax: number, kanal: number, nyckel: string): Instruktion[] => {
    const ut: Instruktion[] = [];
    let varv = 0;
    while (ng.aktiv && uMax > x1Rackvidd() + 1e-6 && varv++ < 6) ut.push(...nachgreif(kanal));
    if (uMax > x1Rackvidd() + 1e-6) fel.push(`${nyckel}: X1 når inte bearbetningen (u ${fmt(uMax)} > ${fmt(x1Rackvidd())}) efter ${ng.nr} omgrepp.`);
    return ut;
  };

  const dSp = geoD('spindel');
  const planerade: PlaneradBearbetning[] = [];
  const faser: Fas[] = [fasIn(forsta), fasMatfard1(grepp), fasMatfard2(forsta), fasSpann(forsta)];
  for (const f of faser) iKanal(1, f.steg);
  const delplaner: Delplan[] = [];

  /** Bearbetningens instruktioner med hållarens X-mål (u = D + xr + delta), varje bana i sin kanal. */
  const bygg = (s: Opstatus, hallare: 'X1' | 'X2' | 'X1+X2'): Instruktion[] =>
    s.banor.flatMap((b) => {
      const D = banaD(b) + s.delta;
      const xMal = (xr: number): AxelMal[] =>
        hallare === 'X1+X2'
          ? [
              { axel: 'X1', mal: uMal(D + xr) },
              { axel: 'X2', mal: uMal(D + xr) },
            ]
          : [{ axel: hallare, mal: uMal(D + xr) }];
      const ut = iKanal(kanalFor(b.linje), b.bygg(xMal));
      // Underflurens verktyg väljs först, innan banan flyttar Y3 in i svängzonen (underflurVerktygsval).
      const start = ut.find((x) => x.typ === 'underflur' && x.varv > 0);
      return start && start.typ === 'underflur' ? [...underflurVerktygsval(start.verktyg), ...ut] : ut;
    });
  const kanalAv = (s: Opstatus): number => kanalFor(s.banor[0].linje);
  /**
   * Fräsning och underflur med X1: X2 parkerad på P7[49] utan medspänning och 210 stängd med nollkanten framme
   * (t5FrTah N0162/N0173/N0179, t5FrRaum_Sp3 N0022; 09 §7–§8). 210 är spänd sedan SPANN och öppnas inte för fräsning.
   */
  const x2Parkerad = (s: Opstatus): Instruktion[] =>
    s.banor.some((b) => b.linje === 'spindel' || b.linje === 'underflur')
      ? [{ ...I.rorelse([{ axel: 'X2', mal: abs(x2Gnd) }], 't5FrTah N0173 / t5FrRaum_Sp3 N0022', 'X2 till P7[49] (spänner inte med vid fräsning)'), kanal: kanalAv(s) }]
      : [];

  /** 210 helt öppen för att X1 ska in i spännzonen (gäller över delarna i råämnet, spanningFor). */
  let oppen210 = false;
  let sistaFall: 'a' | 'b' = 'a';
  let sistaOverlamning: Stegplan['overlamning'];
  let sistaMitspann: Stegplan['mitspann'];

  underlag.forEach(({ pd, vand, ordning }, k) => {
    const { del, offset } = pd;
    const sistaDel = k === underlag.length - 1;
    const namn = flera ? `Del ${del.id}: ` : '';
    const startPlanerade = planerade.length;
    const dp: Delplan = { delId: del.id, namn: del.namn, langd: del.langd, offset: r1(offset), fall: 'a', greiferart: 2, iMaskinen: false, omgreppX1: 0, omgreppX2: 0 };
    if (vand) dp.vand = { vinkel: vand.vinkel, orientering: vand.orientering, efter: vand.efter };
    const ngFore = ng.nr;
    const planerad = (s: Opstatus, hallare: PlaneradBearbetning['hallare']): PlaneradBearbetning => {
      const verktygsnummer = [...new Set(s.banor.map((b) => b.verktyg.nr))];
      return {
        id: s.op.id,
        nyckel: s.op.nyckel,
        typ: s.op.typ,
        xrMin: r1(s.xrMin),
        xrMax: r1(s.xrMax),
        uMin: r1(s.uMin),
        uMax: r1(s.uMax),
        hallare,
        verktyg: verktygsnummer[0],
        ...(verktygsnummer.length > 1 ? { verktygsnummer } : {}),
        text: s.banor.map((b) => b.text).join('; '),
        ...(opt.visaBanor ? { spor: s.banor.flatMap((b) => bansegment(b, s.efterVand && vand ? vand.del : del)) } : {}),
      };
    };

    // X1 klarar bearbetningen om X1-målet ryms (≤ +SWE − 3) och resten bakom den räcker
    // (MinRestlaengeNachSaegen / -Bearbeitung, 06 §3.5).
    const x1Klarar = (s: Opstatus): boolean => {
      // Resten bakom räknas på bearbetningens utsträckning på balken (inte bladets frigång utanför balken).
      // Ett slutkap (även sågsnittet som skiljer ett urtag/en tapp i änden) är ett sågsnitt: MinRestlaengeNachSaegen, som
      // minstaRa. Ändens övriga banor görs då med X2 efter slutkapet (efterBana) eller före det med sin egen rest.
      const saga = s.op.typ === 'kap' || s.slutkap || arKilparSnitt(s.op);
      const restBakom = ralangd - (offset + s.xMax) - (saga ? kerf : 0);
      const minRest = saga ? param('MIN_REST_SAGNING') : param('MIN_REST_BEARBETNING');
      const rackvidd = iZonTillaten(s) ? uMaxX1 : uMaxX1 - (param('X1_SPARRZON_SPANNING') - 3);
      return s.uMax <= rackvidd + 1e-6 && (s.startkap || restBakom >= minRest - 1e-6);
    };
    /**
     * 210 och X1:s spännzon (t5Nachgreifen_3 N1128–N1165): ska X1 in i zonen (X1 > +SWE − SPS_53) öppnas 210 helt och
     * nollkanten går tillbaka (N1144 M287 M294 M297, boxarna #9–#11 i 470); nästa bearbetning utanför zonen spänner
     * 210 igen (M293 M295 M292 M286).
     */
    const spanningFor = (s: Opstatus): Instruktion[] => {
      const iZon = ng.p8_1 + s.uMax > s1.plus - param('X1_SPARRZON_SPANNING');
      if (iZon && !oppen210) {
        oppen210 = true;
        return [I.M([287, 294, 297], 't5Nachgreifen_3 N1144', 'Nollkanten tillbaka och 210 helt öppen: X1 kör in i spänningen')];
      }
      if (!iZon && oppen210) {
        oppen210 = false;
        // Balken först till bearbetningens läge, så att virke ligger i 210 när den spänner (210/16–17 kontrolleras vid
        // varje spänning, plc:82880–82921).
        return [
          I.rorelse([{ axel: 'X1', mal: uMal(s.uMin) }], 't5Nachgreifen_3 N1160', 'X1 till bearbetningens läge'),
          I.M([293, 295, 292, 286], 't5Nachgreifen_3 N1160–N1165', '210 spänner igen (Spannen 1)'),
        ];
      }
      return [];
    };
    // Banorna efter slutkapet görs alltid med X2 och avgör inte överlämningen.
    let kX2 = ordning.findIndex((s) => !s.startkap && !s.efterSlutkap && !x1Klarar(s));
    const forstaSlut = ordning.findIndex((s) => s.slutkap);
    if (kX2 === -1) kX2 = ordning.length;
    const fall: 'a' | 'b' = kX2 > forstaSlut ? 'a' : 'b';
    dp.fall = fall;
    if (fall === 'b') dp.greiferart = 3;
    if (!sistaDel && fall === 'b') {
      fel.push(`${namn}X1 kan inte hålla resten genom hela delen (överlämning till X2) – fler delar kan inte tas ur samma råämne efter den (t5Uebergeben_3: X1 släpper balken).`);
    }
    const vandIdx = vand ? ordning.findIndex((s) => s.efterVand) : -1;
    if (vand && !sistaDel) fel.push(`${namn}delen vänds och måste vara sist i råämnet (MaxAnzahlUmkantenRohteil = 1, 06 §3.5).`);
    if (vandIdx >= 0 && kX2 < vandIdx) {
      fel.push(`${namn}vändningen (t5Uk_3) kräver att X1 håller balken, men ${ordning[kX2].op.nyckel} görs med X2 före vändningen.`);
    }

    // Virkets framkant efter startkapen (råämneskoordinat) – X2:s grepp räknas från den.
    const xrFram = offset + Math.max(0, ...ordning.filter((s) => s.startkap).map((s) => s.xMax));
    // Delens främsta punkt efter startkapen (ett snett startkap lämnar trä fram till xMin).
    const xrFramSpets = offset + Math.max(0, ...ordning.filter((s) => s.startkap).map((s) => s.xMin));
    // X2:s spännback när X2 = X2_GND ligger D_sp + P7[34] förbi B526; virke förbi den = (u − xrFram) − (D_sp + P7[34]).
    const virkeForbiBack = (u: number, x2: number): number => u - xrFram - (dSp + param('X2_SPINDEL_AVSTAND') + (x2 - x2Gnd));

    let x1Steg: Instruktion[] = [];
    const x2Steg: Instruktion[] = [];
    const delFaser: Fas[] = [];
    let overlamning: Delplan['overlamning'];
    let overlamningKanal = 2;
    let x2_0 = 0;
    let x2VidSlutkap = x2Gnd;
    let separerat = false;
    if (k > 0) x1Steg.push({ typ: 'hallare', x1: true, x2: false, kalla: 't5Ls_3 → nästa del ur samma Rohteil (KP[84] nextRoh)', text: `X1 håller resten: del ${del.id} ur samma råämne` });

    for (let i = 0; i < ordning.length; i++) {
      const s = ordning[i];
      if (i === vandIdx && vand) {
        delFaser.push({ namn: 'BEARBETNING_X1', makro: 't5Sg_3 / t5Bo / t5FrTa / t5Mpl_3', text: `Bearbetning med X1 före vändningen${flera ? ` (del ${del.id})` : ''}`, steg: x1Steg, del: del.id });
        // Balkens främsta punkt efter startkapet (P7[35] "kleinstes Sägemaß vorn", KP[80]): den läggs framför maskinen
        // och den ser B526 vid ommätningen. Vid ett snett startkap ligger den före xrFram.
        const xrFramMin = offset + Math.max(0, ...ordning.filter((o) => o.startkap).map((o) => o.xMin));
        delFaser.push(fasUmkanten(vand.del, vand.vinkel, xrFramMin, del.id));
        x1Steg = [];
        oppen210 = false; // ommätningen spänner 210 igen (t5Uk_3 N0575–N0581)
      }
      if (s.slutkap && fall === 'a') {
        x1Steg.push(...x1Nar(s.uMax, kanalAv(s), s.op.nyckel), ...spanningFor(s));
        // t5Sg_3 N1666–N1682: X2 spänner med (P7[42] = 1) bara om X2 får minst P7[19] virke vid slutkapet.
        const uStart = s.uMin;
        const tillgangligt = virkeForbiBack(uStart, x2Gnd);
        // Efter det avskiljande snittet, med X2: övriga slutkap (KP[90] = 12) och banorna som kräver en avskild del
        // (efterBana, t5FrTa KP97 = 1 / spri 6).
        const ovrigaKap = ordning.slice(i + 1).filter((o) => o.slutkap);
        let efterOps = ordning.slice(i + 1).filter((o) => o.efterSlutkap);
        const hoppaEfter = (orsak: string): void => {
          for (const o of efterOps) varningar.push(`${namn}${o.op.nyckel} hoppas över: ${orsak}`);
          efterOps = [];
        };
        /** Spindel- eller underflurbanor efter slutkapet: aggregatet står bakom delen när delen backas till verktyget. */
        const aggregat = (ops: Opstatus[]): Opstatus[] => ops.filter((o) => o.banor.some((b) => b.linje !== 'sag'));
        // Kort del (> P7[4]) med lite virke i X2:s back: Weinmann håller den under snittet med Auflagetisch på X2
        // (M378, t5Sg_3 N0121–N0168) och spänner den sedan med X2 i grundläget (N0926). Tvillingen och 710 har inte
        // bordsklämman, så X2 spänner med i grundläget redan före snittet [T] – annars faller delen.
        // Ett snett snitt där X rör sig under sågningen: den lösa delen följer inte med X1 – X2 spänner med (GREIFERART 2).
        const xVag = s.uMax - s.uMin > 1;
        // Weinmann räknar virket från det största främre kapmåttet (P7[52]); utan Auflagetisch räcker det här att delens
        // främsta punkt når X2:s back [T].
        const tillgangligtSpets = tillgangligt + (xrFram - xrFramSpets);
        const kortMedX2 = (del.langd > param('X2_GUTTEIL_SPANESKJUTARE') || xVag) && tillgangligtSpets >= param('X2_MIN_VIRKE_KORT_DEL');
        if (tillgangligt >= param('X2_MIN_VIRKE') || kortMedX2) {
          if (tillgangligt < param('X2_MIN_VIRKE')) {
            varningar.push(
              `${namn}kort del: X2 spänner med i grundläget med ${fmt(tillgangligtSpets)} mm virke (< P7[19] ${fmt(param('X2_MIN_VIRKE'))} mm) och håller delen under slutkapet – i stället för Auflagetisch M378 (t5Sg_3 N0121–N0168) [T].`,
            );
          }
          // GREIFERART 2: X2 spänner med före det första slutkapet (t5Sg_3 N0415–N0421 "mit X1 Sägen und X2 spannt mit"),
          // X1 håller resten. Det första slutkapet separerar delen.
          // X2 så långt ut att hela backen greppar, men så att X2 räcker för alla återstående slutkap och banorna efter
          // slutkapet. Ett aggregat vid delens bakände får inte ha X2 närmare spindeln än i grundläget: maskinpunkten ska
          // ligga minst P7[34] + P7[19] från delens framkant med X2 på P7[49] (t5Uebergeben_3 N0119–N0133) [T: samma
          // gräns när X2 redan håller delen]. Räcker det inte flyttas X2 längre ut, med minst P7[19] virke kvar i backen.
          const x2Bas = Math.max(x2Gnd + tillgangligt - param('X2_BACKLANGD'), x2Gnd);
          const x2Lage = (eo: Opstatus[]): { x2m: number; uMaxSlut: number; ok: boolean } => {
            const uMaxSlut = Math.max(s.uMax, ...ovrigaKap.map((o) => o.uMax), ...eo.map((o) => o.uMax));
            const tak = s2.plus - 5 - (uMaxSlut - uStart);
            const ag = aggregat(eo);
            const behov = ag.length ? x2Gnd + uStart - Math.min(...ag.map((o) => o.uMin)) : Number.NEGATIVE_INFINITY;
            const x2m = Math.max(Math.min(x2Bas, tak), Math.min(behov, tak, x2Gnd + tillgangligt - param('X2_MIN_VIRKE')));
            return { x2m, uMaxSlut, ok: x2m >= x2Gnd - 1e-6 && x2m >= behov - 1e-6 };
          };
          let lage = x2Lage(efterOps);
          if (efterOps.length && !lage.ok) {
            hoppaEfter(
              `X2 når inte delens bakände efter slutkapet (X2 skulle stå närmare spindeln än grundläget P7[49] eller bortom +SWE.X2, t5Uebergeben_3 N0132) – WuPWorks vänder en så kort del ände mot ände (09 §7), vilket planeraren inte gör.`,
            );
            lage = x2Lage([]);
          }
          const { x2m, uMaxSlut } = lage;
          if (x2m < x2Gnd) fel.push(`${s.op.nyckel}: slutkapens bana (${fmt(uMaxSlut - uStart)} mm i X) ryms inte i X2:s väg (TXT32006, t5Sg_3 N1811).`);
          x2_0 = x2m - uStart;
          x2VidSlutkap = x2m;
          dp.mitspann = { x2: r1(x2m), x2_0: r1(x2_0), vid: s.op.nyckel };
          // t5Sg_3 N0112–N0114: ska X2 bortom kollisionsområdet med utmatningens skjutare (P7[30]) väntar X2 i grundläget
          // tills utmatningen är i grundläge (M386) – föregående del ur råämnet kan fortfarande skjutas ut.
          if (x2m > param('X2_VERRIEGELUNG_ABFUHR')) {
            x1Steg.push(I.rorelse([{ axel: 'X2', mal: abs(x2Gnd) }], 't5Sg_3 N0113', 'X2 till grundläget'), I.M([386], 't5Sg_3 N0114', 'Är utmatningen i grundläge?'));
          }
          x1Steg.push(
            I.M([370, 373], 't5Sg_3 N0209', 'X2 öppen'),
            I.rorelse([{ axel: 'X1', mal: uMal(uStart) }, { axel: 'X2', mal: abs(x2m) }], 't5Sg_3 N0172/N0209', `X1 till kapläget, X2 till ${fmt(x2m)} (spänner med)`),
            I.M([372, 375], 't5Sg_3 N0417', 'X2 spänner med (M372 M375)'),
            { typ: 'kopplaX2', korr: 0, kalla: 't5Sg_3 N0583 #SET AX LINK [1,X2=X]', text: 'X2 följer X1' },
            { typ: 'hallare', x1: true, x2: true, kalla: 't5Sg_3 V.S.GREIFERART 2', text: 'Bearbetning med X1 + X2' },
            ...bygg(s, 'X1+X2'),
            // t5Sg_3 N0581–N0584: isär 3 mm efter trennschnitt (GREIFERART 2).
            I.rorelse(
              [
                { axel: 'X1', mal: { typ: 'ist', axel: 'X1', plus: -3 } },
                { axel: 'X2', mal: { typ: 'ist', axel: 'X2', plus: 3 } },
              ],
              't5Sg_3 N0582',
              'G01 G91 X=−3 X2=3 (isär)',
              { f: param('SAG_MATNING') },
            ),
            { typ: 'hallare', x1: false, x2: true, kalla: 't5Sg_3 N0582', text: 'X2 håller delen (X1 håller resten för sig)' },
          );
          planerade.push(planerad(s, 'X1+X2'));
        } else {
          // GREIFERART 1 (t5Sg_3 N1936–N1974, P7[42] = 0): X1 kapar ensam, X2 står i grundläget. Delen spänns sedan
          // av X2 där om den är längre än P7[4] (N1008–N1016), annars ligger den i maskinen och spånskjutaren tar
          // ut den (N1017–N1044, P7[26] = 1 → t5Bauteil_Abtransport_3 N0219 ff.).
          dp.greiferart = 1;
          dp.iMaskinen = del.langd <= param('X2_GUTTEIL_SPANESKJUTARE');
          x2_0 = x2Gnd - uStart;
          x2VidSlutkap = x2Gnd;
          x1Steg.push(
            I.M([370, 373], 't5Sg_3 N1936 (GREIFERART 1)', `X2 öppen – spänner inte med: bara ${fmt(tillgangligt)} mm virke förbi spännbacken (< P7[19] ${fmt(param('X2_MIN_VIRKE'))} mm, t5Sg_3 N1666)`),
            I.rorelse([{ axel: 'X2', mal: abs(x2Gnd) }], 't5Sg_3 N0063–N0064', 'X2 i grundläget V.S.X2_GND'),
            { typ: 'hallare', x1: true, x2: false, kalla: 't5Sg_3 V.S.GREIFERART 1', text: 'X1 kapar ensam' },
            ...bygg(s, 'X1'),
          );
          if (!dp.iMaskinen) x1Steg.push({ typ: 'kopplaX2', korr: 0, kalla: 't5Sg_3 N1008 (X2 i grundläget)', text: 'X2_0 för delen (X2 står på X2_GND vid snittet)' });
          x1Steg.push(I.rorelse([{ axel: 'X1', mal: { typ: 'ist', axel: 'X1', plus: -3 } }], 't5Sg_3 N0581', 'G01 G91 X=−3 (isär, GREIFERART 1)', { f: param('SAG_MATNING') }));
          if (dp.iMaskinen) {
            x1Steg.push(
              { typ: 'hallare', x1: false, x2: false, kalla: 't5Sg_3 N1017', text: 'V.E.P7[26] = 1 (Teil liegt in der Maschine)' },
              I.M([291], 't5Sg_3 N1040', 'Spånskjutaren till utmatningssidan (M291)'),
              I.vanta(4000, 't5Sg_3 N1043', 'G04 4: tills delen har runnit ut'),
            );
            varningar.push(`${namn}${fmt(del.langd)} mm ≤ P7[4] ${fmt(param('X2_GUTTEIL_SPANESKJUTARE'))} mm: X1 kapar ensam och delen skjuts ut med spånskjutaren ("Teil liegt in der Maschine", t5Sg_3 N1017–N1044).`);
          } else {
            // Snett snitt (kil): restens spets kan ligga under X2:s back – X1 drar resten undan innan X2 spänner
            // (t5Sg_3 N0913–N0922 "|KP5 − KP24| > P7[34]"), med 210 öppen (N1980).
            if (s.xMax - s.xMin > 1) {
              if (!oppen210) x1Steg.push(I.M([294, 297], 't5Sg_3 N1980', '210 öppnas (resten dras undan)'));
              oppen210 = true;
              x1Steg.push(I.rorelse([{ axel: 'X1', mal: { typ: 'ist', axel: 'X1', plus: -(s.xMax - s.xMin + 50) } }], 't5Sg_3 N0913–N0922', `X1 drar resten ${fmt(s.xMax - s.xMin + 50)} mm undan (kilsnitt)`));
            }
            x1Steg.push(I.M([372], 't5Sg_3 N1012', 'X2 spänner delen horisontellt i grundläget (M372)'), { typ: 'hallare', x1: false, x2: true, kalla: 't5Sg_3 N1013', text: 'V.E.SPS_52 = 1' });
            // X2 står i grundläget: ett aggregat vid bakänden får inte dra X2 närmare spindeln (t5Uebergeben_3 N0132 [T]).
            if (efterOps.some((o) => x2_0 + o.uMax > s2.plus) || aggregat(efterOps).some((o) => x2_0 + o.uMin < x2Gnd - 1e-6)) {
              hoppaEfter(`X2 spänner delen i grundläget (GREIFERART 1) och når inte delens bakände efter slutkapet (t5Uebergeben_3 N0132) – WuPWorks vänder en så kort del ände mot ände (09 §7).`);
            }
            if (tillgangligt < param('X2_MIN_VIRKE')) {
              varningar.push(
                `${namn}X2 får bara ${fmt(tillgangligt)} mm virke vid grundläget (< P7[19] ${fmt(param('X2_MIN_VIRKE'))} mm): X1 kapar ensam och X2 spänner ändå (t5Sg_3 N1008, Weinmanns regel KP[2] > P7[4]) – en del som inte når spännbacken blir liggande och skjuts ut med spånskjutaren.`,
              );
            }
          }
          planerade.push(planerad(s, 'X1'));
        }
        const ovriga = [...ovrigaKap, ...efterOps];
        if (ovriga.length) {
          if (dp.iMaskinen) {
            for (const o of ovriga) varningar.push(`${namn}${o.op.nyckel} hoppas över: delen ligger lös i maskinen (t5Sg_3 N1167 P7[26] ≥ 1 → M17).`);
          } else {
            // Efter det avskiljande snittet (t5Sg_3 N1976–N1984 GREIFERART 1, N2020–N2027 GREIFERART 2 "WBZ wegen
            // Stirnbearbeitung immer weg stellen"): 210 öppnas helt (M294 M297) och X1 drar resten undan
            // P7[54] = 300/370 + snittets längd (P1349 − P1348) – annars spänner 210 på luft och ger 210/16–17 (plc:82880–82921).
            // Delen backas med X2 till verktyget (u ned till ovrigas uMin): resten ska vara undan även då.
            // Ett aggregat vid delens bakände (efterBana) står på verktygslinjen D med REST_UNDAN_RACKVIDD uppströms; delens
            // bakände stod på u − (offset + längd) vid snittet och resten kerf + 3 (isär) bakom den – resten dras så långt
            // att aggregatet går fritt oberoende av var på delen banan ligger (t5FrRaum_Sp124 N0063–N0068: drar längre när
            // KP[65] > P7[54]).
            const bas = (dp.greiferart === 2 ? param('REST_UNDAN_MED_X2') : param('REST_UNDAN_X1')) + (s.xMax - s.xMin);
            // CAM anger hur långt aggregatet når bortom bakänden (Bana.efterSlutkapFri); när delen backas till banans
            // läge (u ned till uMin) ligger resten kerf + 3 + back − (s.uMax − uMin) bakom bakänden. Utan uppgiften:
            // REST_UNDAN_RACKVIDD uppströms om verktygslinjen.
            const mSlut = s.uMax - (offset + del.langd);
            const aggBehov = efterOps.flatMap((o) =>
              o.banor.map((b) =>
                b.efterSlutkapFri !== undefined
                  ? b.efterSlutkapFri + param('REST_UNDAN_MARGINAL') - kerf - 3 + (s.uMax - (banaD(b) + b.xrMin + o.delta))
                  : mSlut - kerf - 3 - banaD(b) + param('REST_UNDAN_RACKVIDD'),
              ),
            );
            const back = Math.max(bas, s.uMax - Math.min(...ovriga.map((o) => o.uMin)) + 50, ...aggBehov);
            if (!oppen210) x1Steg.push(I.M([294, 297], dp.greiferart === 2 ? 't5Sg_3 N2024–N2025' : 't5Sg_3 N1980', '210 öppnas (resten dras ut ur spännaren)'));
            oppen210 = true;
            if (ng.p8_1 + s.uMax - 3 - back < s1.minus + 1) fel.push(`${namn}X1 kan inte dra resten ${fmt(back)} mm bakåt efter slutkapet (−SWE.X1).`);
            x1Steg.push(
              I.rorelse(
                [{ axel: 'X1', mal: { typ: 'ist', axel: 'X1', plus: -back } }],
                dp.greiferart === 2 ? 't5Sg_3 N2021–N2027 P7[54]' : 't5Sg_3 N1978–N1984 P7[54]',
                `X1 drar resten ${fmt(back)} mm bakåt (Freifahren)`,
              ),
            );
            for (const o of ovriga) {
              if (x2_0 + o.uMax > s2.plus) fel.push(`${o.op.nyckel}: X2 skulle behöva ${fmt(x2_0 + o.uMax)} > +SWE.X2 ${fmt(s2.plus)} – delen är redan avskild och kan inte gripas om i 210 (TXT32006).`);
              if (o.efterSlutkap) {
                varningar.push(`${namn}${o.op.nyckel} görs efter slutkapet med X2 (ändbearbetning i bakänden, t5FrTa KP97 = 1 / spri 6), resten dragen ${fmt(back)} mm bakåt.`);
              }
              x1Steg.push(...bygg(o, 'X2'));
              planerade.push(planerad(o, 'X2'));
            }
          }
        }
        break;
      }
      if (i < kX2) {
        x1Steg.push(...x1Nar(s.uMax, kanalAv(s), s.op.nyckel), ...spanningFor(s), ...x2Parkerad(s), ...bygg(s, 'X1'));
        planerade.push(planerad(s, 'X1'));
        continue;
      }
      // X2-delen (fall b). Underfluren körs bara medan X1 håller och X2 står på 430 (09 §8, t5FrRaum_Sp3 N0022).
      if (s.banor.some((b) => b.linje === 'underflur')) {
        varningar.push(`${namn}${s.op.nyckel} hoppas över: underfluren körs bara medan X1 håller balken (09 §8) – längre råämne behövs.`);
        continue;
      }
      // Efter en överlämning håller X1 inte resten och kan inte dra undan den efter slutkapet (t5Sg_3 N2020–N2027):
      // aggregatet vid bakänden skulle stå i resten.
      if (s.efterSlutkap) {
        varningar.push(`${namn}${s.op.nyckel} hoppas över: bakänden bearbetas efter slutkapet när X1 drar undan resten, men delen har lämnats över till X2 (resten hålls inte av X1) – längre råämne behövs.`);
        continue;
      }
      if (!overlamning) {
        // Överlämning före första X2-bearbetningen (t5Uebergeben_3): X2 på X2_GND vid bearbetningen (P1299 = P7[49]).
        // Med Nachgreifen griper X1 först om tills balkänden är hittad (t5Uebergeben_3 N0093 $WHILE SPS_86 == 1).
        let varv = 0;
        while (ng.aktiv && varv++ < 6) x1Steg.push(...nachgreif(kanalAv(s)));
        const uForsta = s.uMin;
        x2_0 = x2Gnd - uForsta;
        let x2H = x2_0 + uMaxX1 - param('X1_OVERLAMNING_KORR');
        if (x2H < s2.minus + 1) {
          x2H = s2.minus + 1; // t5Uebergeben_3 N0143–N0144
          x2_0 = x2H - uMaxX1 + param('X1_OVERLAMNING_KORR');
        }
        if (x2H > s2.plus) fel.push(`Överlämningen kräver X2 = ${fmt(x2H)} > +SWE.X2 ${fmt(s2.plus)}.`);
        const virke = virkeForbiBack(uForsta, x2_0 + uForsta);
        if (virke < param('X2_MIN_VIRKE')) {
          fel.push(
            `${s.op.nyckel}: X1 når inte bearbetningen (resten bakom < ${fmt(s.op.typ === 'kap' ? param('MIN_REST_SAGNING') : param('MIN_REST_BEARBETNING'))} mm eller X1 > +SWE) ` +
              `och X2 får bara ${fmt(virke)} mm virke (< ${fmt(param('X2_MIN_VIRKE'))}) – "Es fehlen" (t5Uebergeben_3 N0132 → Balken_raus). Längre råämne behövs.`,
          );
        }
        overlamning = { uH: r1(uMaxX1), x2H: r1(x2H), x2_0: r1(x2_0), forsta: s.op.nyckel };
        overlamningKanal = kanalAv(s);
      } else if (!separerat && (x2_0 + s.uMax > s2.plus - 5 || x2_0 + s.uMin > x2Gnd + param('X2_UMSPANN_GRANS'))) {
        // X2 griper om närmare spindeln (t5Nachgreifen_3 N0021 "NEUE_POS_X2 − 465 > P1299", X2_Umspannen) –
        // eller måste, när X2 inte räcker till bearbetningen.
        if (s.uMax - s.uMin > s2.plus - x2Gnd) fel.push(`${s.op.nyckel}: banan (${fmt(s.uMax - s.uMin)} mm i X) är längre än X2:s väg (TXT32006, t5Sg_3 N1811).`);
        else if (s.uMin - ralangd > param('SPANNING_210_LANGD') - param('X2_UMSPANN_I_210')) {
          if (x2_0 + s.uMax > s2.plus) fel.push(`${s.op.nyckel}: X2 skulle behöva ${fmt(x2_0 + s.uMax)} > +SWE.X2 ${fmt(s2.plus)} och kan inte gripa om – balkens bakände har lämnat 210.`);
        } else {
          x2Steg.push(...iKanal(kanalAv(s), umspannX2Steg(s.uMin)));
          x2_0 = x2Gnd - s.uMin;
          dp.omgreppX2++;
        }
      } else if (x2_0 + s.uMax > s2.plus) {
        fel.push(`${s.op.nyckel}: X2 skulle behöva ${fmt(x2_0 + s.uMax)} > +SWE.X2 ${fmt(s2.plus)} – delen är redan avskild och kan inte gripas om (TXT32006).`);
      }
      x2Steg.push(...bygg(s, 'X2'));
      planerade.push(planerad(s, 'X2'));
      if (s.slutkap && !separerat) {
        separerat = true;
        x2VidSlutkap = x2_0 + s.uMin;
        x2Steg.push(I.rorelse([{ axel: 'X2', mal: { typ: 'ist', axel: 'X2', plus: 3 } }], 't5Sg_3 N0590', 'G01 G91 X=3 (isär, GREIFERART 3)', { f: param('SAG_MATNING') }));
      }
    }

    const kilB = del.bearbetningar.find(arKilparSnitt);
    if (kilB && !planerade.slice(startPlanerade).some((b) => b.id === kilB.id) &&
      !fel.some((f) => f.startsWith(`Del ${del.id}: kil B kan inte sågas.`))) {
      fel.push(`Del ${del.id}: kil B kan inte sågas i det här råämnet. Välj ett råämne där båda kilarna kan sågas.`);
    }

    // Sågmotorn och spindeln av när delen är klar sker i REST (park_spindle); vektorn står kvar.
    delFaser.push({ namn: 'BEARBETNING_X1', makro: 't5Sg_3 / t5Bo / t5FrTa / t5Mpl_3', text: `Bearbetning med X1 (huvudspänningen spänd)${flera ? ` – del ${del.id}` : ''}`, steg: x1Steg, del: del.id });
    if (overlamning) delFaser.push({ ...fasOverlamning(overlamning.x2H, overlamning.uH, overlamning.x2H > x2Gnd + 15), del: del.id });
    if (x2Steg.length) delFaser.push({ namn: 'BEARBETNING_X2', makro: 't5Sg_3 / t5Bo / t5FrTa / t5Mpl_3', text: `Bearbetning med X2${flera ? ` – del ${del.id}` : ''}`, steg: x2Steg, del: del.id });
    const ut = dp.iMaskinen ? fasUtmatningIMaskinen(del) : fasUtmatning(del, x2VidSlutkap, geoD('sag'));
    ut.steg.push({ typ: 'delKlar', delId: del.id, kalla: 't5Ls_3 N0015 V.E.SPS_60w = KP[1]', text: `Del ${del.id} klar` });
    delFaser.push({ ...ut, del: del.id });
    // Kanaler (04 §3.1 "Följd per balk"): bearbetningarna har sin egen (såg 2, spindel 3, markering 1) – resten av
    // bearbetningsfasen (mitspannen, isärkörning) är t5Sg_3 = 2; t5Uebergeben_3 anropas av makrot som behöver X2
    // (dess kanal); t5Uk_3 kanal 2; t5Ls_3/t5Abtr_3 kanal 4.
    for (const f of delFaser) iKanal(f.namn === 'OVERLAMNING' ? overlamningKanal : f.namn === 'UTMATNING' ? 4 : 2, f.steg);
    faser.push(...delFaser);
    if (fall === 'b') varningar.push(`${namn}Slutkapet görs med X2 ensam efter överlämningen – resten hålls inte av X1 och blir liggande i inmatningen (t5Abtransport_Rest_3 N0176 ff.).`);
    if (overlamning) dp.overlamning = overlamning;
    dp.omgreppX1 = ng.nr - ngFore;
    delplaner.push(dp);
    sistaFall = fall;
    sistaOverlamning = overlamning;
    sistaMitspann = dp.mitspann;
  });

  faser.push(fasRest(sistaFall === 'a'));
  iKanal(4, faser[faser.length - 1].steg);

  // M-funktioner i planen. Expansionernas (verktygsbyte, vektoraggregat, spindel, underflur) räknas för sig:
  // de begärs bara om verktyget/vinkeln faktiskt måste ändras vid körning.
  const mset = new Set<number>();
  const mexp = new Set<number>();
  const samla = (lista: Instruktion[]): void => {
    for (const s of lista) {
      if (s.typ === 'M') s.m.forEach((m) => mset.add(m));
      else if (s.typ === 'rorelse') s.m?.forEach((m) => mset.add(m));
      else if (s.typ === 'spindel') M_SPINDEL.forEach((m) => mexp.add(m));
      else if (s.typ === 'verktyg') [...M_VERKTYGSBYTE, ...M_SPINDEL].forEach((m) => mexp.add(m));
      else if (s.typ === 'vektor' && Math.abs(s.a - 90) > 0.15) M_VEKTOR.forEach((m) => mexp.add(m));
      else if (s.typ === 'underflur') M_UNDERFLUR.forEach((m) => mexp.add(m));
      else if (s.typ === 'om') {
        samla(s.da);
        samla(s.annars);
      }
    }
  };
  faser.forEach((f) => samla(f.steg));

  return {
    delId: forsta.id,
    namn: forsta.namn,
    langd: forsta.langd,
    bredd: forsta.bredd,
    hojd: forsta.hojd,
    orientering: forsta.orientering,
    nyttolangd: r1(nyttolangd),
    ralangd: r1(ralangd),
    ralangdUppmatt: opt.ralangdUppmatt ?? false,
    grepp,
    p8_1: r1(p8_1),
    uMaxX1: r1(uMaxX1),
    bearbetningar: planerade,
    overlamning: sistaOverlamning,
    mitspann: sistaMitspann,
    fall: sistaFall,
    delar: delplaner,
    nachgreifen: opt.nachgreifen !== undefined,
    faser,
    fel,
    varningar,
    mfunktioner: [...mset].sort((a, b) => a - b),
    mExpansion: [...mexp].filter((m) => !mset.has(m)).sort((a, b) => a - b),
  };
}

// ── Expansioner som sekvensen gör vid körning ───────────────────────────────

/** Varvtal och tid per steg i spindelns uppvärmning (cnc\upg\.spdl_check N0031–N0040). */
export const UPPVARMNING_STEG: { varv: number; ms: number; kalla: string }[] = [
  { varv: 2000, ms: 8000, kalla: '.spdl_check N0031–N0032 S2000 M3, G04 8' },
  { varv: 3000, ms: 8000, kalla: '.spdl_check N0033–N0034 S3000 M3, G04 8' },
  { varv: 4000, ms: 8000, kalla: '.spdl_check N0035–N0036 S4000 M3, G04 8' },
  { varv: 5000, ms: 8000, kalla: '.spdl_check N0037–N0038 S5000 M3, G04 8' },
  // N0040: "G04 30 (* Warmlaufzeit 40 sec *)" – programmet väntar 30 s, kommentaren säger 40.
  { varv: 6000, ms: 30000, kalla: '.spdl_check N0039–N0040 S6000 M3, G04 30' },
];

/**
 * Spindelns uppvärmning (Warmlauf / Lagerdiagnose) som NC-makrot `.SPDL_CHECK` (cnc\upg\.spdl_check, 2023-02-22),
 * anropat i kanal 3 av grundställningsprogrammet `.start1_k3` N0435–N0437 ("Warmlaufen der Spindel"):
 *   N0026 M05, N0028 G04 0.5, N0031–N0040 2000/3000/4000/5000 1/min i 8 s vardera och 6000 1/min i 30 s,
 *   N0041 M05, N0042/N0044 G04 0.5 + 0.5.
 * Bytet av drivets parametersats (#DRIVE WR SYN PARAM_SET=1/0, N0027/N0043) har ingen motsvarighet i
 * SP.S3-kontraktet och modelleras inte.
 */
export function uppvarmningInstruktioner(): Instruktion[] {
  const ut: Instruktion[] = [
    { typ: 'spindel', varv: 0, kalla: '.spdl_check N0026', text: 'M05' },
    I.vanta(500, '.spdl_check N0028', 'G04 0.5'),
  ];
  for (const s of UPPVARMNING_STEG) {
    ut.push({ typ: 'spindel', varv: s.varv, kalla: s.kalla, text: `Uppvärmning S${s.varv} M3` }, I.vanta(s.ms, s.kalla, `Uppvärmning ${s.varv} 1/min i ${s.ms / 1000} s`));
  }
  ut.push(
    { typ: 'spindel', varv: 0, kalla: '.spdl_check N0041', text: 'M05 – uppvärmningen klar' },
    I.vanta(500, '.spdl_check N0042', 'G04 0.5'),
    I.vanta(500, '.spdl_check N0044', 'G04 0.5'),
  );
  return iKanal(3, ut);
}

/**
 * Underflurenheten 122 (BE2_2, NC-spindel 2 i kanal 2). PLC:n (s122_underflur.ts) tar S-orden ur c.delat:
 * 'S2.Werkzeugwechsler' (13 = Unterflur), 'S2.Werkzeugkennung' (verktygstyp 215 = motor 1 valsfräs, 1/2 = motor 2
 * underifrån – F_122_allgemein_Spindel plc:77739 ff. väljer motor), 'S2.Sollvarv' och 'S2.MoveCmd' (3/4/5 som
 * M3/M4/M5, F_122_S_Funktionen plc:78457 ff.). Motor 2 svänger PLC:n själv till Bereitstellung när Y3 går in i
 * svängzonen (plc:78314–78390); banan (src/job/cam) flyttar Y3 dit före start och lämnar Y3/Z3 i grundläge före
 * stopp, så expansionen flyttar inga axlar.
 * Start: S-orden, M400 "Achsverriegelungen aus" (t5FrTau_3 N0154), vänta på S521 (motor 2 i Bereitstellung) och
 * tills spindeln går (X_122_IN_Spindel_laeuft; PLC:n håller kanal 2 med "Feedhold bis Spindel dreht").
 * Stopp: M5, vänta tills den står, M401 (t5FrTau_3 N0162, .put_ax N0067).
 */
/**
 * Underflurens verktygsval (S2-orden för växlare och verktygstyp). Väljs innan Y3 går in i svängzonen: PLC:n svänger
 * motor 2 till Bereitstellung bara när Y3 rör sig i zonen med motor 2 vald (F_122_Motorverwaltung plc:78314–78390).
 */
export function underflurVerktygsval(verktygNr: number): Instruktion[] {
  const v = verktyg(verktygNr);
  return iKanal(2, [
    { typ: 'delat', nyckel: 'S2.Werkzeugwechsler', varde: v.vaxlare, kalla: 'V.G.WZ_INFO[86] (tools.xml ChangerNumber 13 = Unterflur)', text: `Växlare ${v.vaxlare}` },
    { typ: 'delat', nyckel: 'S2.Werkzeugkennung', varde: v.typ, kalla: 'D_ToolIdentifier (s122_underflur.ts F_122_allgemein_Spindel)', text: `Verktyg ${verktygNr} (typ ${v.typ}) väljer motor ${v.typ !== 215 ? 2 : 1}` },
  ]);
}

export function underflurInstruktioner(verktygNr: number, varv: number): Instruktion[] {
  if (varv > 0) {
    const v = verktyg(verktygNr);
    const motor2 = v.typ !== 215;
    return iKanal(2, [
      ...underflurVerktygsval(verktygNr),
      ...(motor2
        ? ([
            // PLC:n svänger motor 2 bara medan Y3 rör sig i svängzonen (anfBS = plus && zon, plc:78314–78390). Står Y3
            // redan stilla där utan att motorn svängt, flyttas Y3 20 mm fram och tillbaka i zonen [T].
            {
              typ: 'om',
              villkor: { typ: 'signal', signal: 'IX_24V_G2_122_S521', varde: false },
              da: [
                I.rorelse([{ axel: 'Y3', mal: { typ: 'ist', axel: 'Y3', plus: 20 } }], 'F_122_Motorverwaltung plc:78380 (anfBS = plus AND zon) [T]', 'Y3 20 mm i svängzonen: motor 2 svängs till Bereitstellung'),
                I.rorelse([{ axel: 'Y3', mal: { typ: 'ist', axel: 'Y3', plus: -20 } }], 'F_122_Motorverwaltung [T]', 'Y3 tillbaka'),
              ],
              annars: [],
              kalla: 'F_122_Motorverwaltung (S521)',
              text: 'Står motor 2 i Bereitstellung?',
            },
            { typ: 'vantaPa', signal: 'IX_24V_G2_122_S521', varde: true, ms: 10000, larm: 'WBZ/947', kalla: 'F_122_Motorverwaltung plc:78314–78390 (S521)', text: 'Väntar tills motor 2 svängt till Bereitstellung' },
          ] as Instruktion[])
        : []),
      { typ: 'delat', nyckel: 'S2.Sollvarv', varde: varv, kalla: 'S-ord kanal 2 (BE2_2)', text: `Underfluren ${varv} 1/min` },
      { typ: 'delat', nyckel: 'S2.MoveCmd', varde: 3, kalla: 'M3 kanal 2 (F_122_S_Funktionen)', text: 'Underfluren startar (M3)' },
      I.M([400], 't5FrTau_3 N0154', 'Achsverriegelungen aus (Sollwertüberwachung)'),
      { typ: 'vantaPa', nyckel: 'X_122_IN_Spindel_laeuft', varde: true, ms: 20000, larm: 'WBZ/947', kalla: 'F_122_Spindel_Unterflur (Feedhold bis Spindel dreht)', text: 'Väntar tills underfluren går' },
    ]);
  }
  return iKanal(2, [
    { typ: 'delat', nyckel: 'S2.MoveCmd', varde: 5, kalla: '.put_ax N0067 M5', text: 'Underfluren stannar (M5)' },
    { typ: 'delat', nyckel: 'S2.Sollvarv', varde: 0, kalla: '.put_ax N0067', text: 'Varvtal 0' },
    { typ: 'vantaPa', nyckel: 'X_122_IN_Spindel_laeuft', varde: false, ms: 20000, larm: 'WBZ/947', kalla: 'F_122_Spindel_Unterflur', text: 'Väntar tills underfluren står' },
    I.M([401], 't5FrTau_3 N0162', 'Achsverriegelungen ein'),
  ]);
}

/**
 * Vektoraggregatet till ny A-vinkel med bulten (t5SgVEKTOR_3 N0074–N0104, P7[81] ≠ 3).
 * C vid bulten: C = SPS_91/10 − (P7[2] − A)·P7[77] = GEO_SAG_C_NOLL − (90 − A)·E1 (N0076/N0094).
 * Skakprovet N0087–N0091 är förenklat bort.
 */
export function vektorInstruktioner(aFran: number, aTill: number): Instruktion[] {
  const c0 = param('GEO_SAG_C_NOLL');
  const e1 = param('GEO_SAG_A_GETRIEBE');
  const cVid = (a: number): number => r1(c0 - (90 - a) * e1);
  return iKanal(2, [
    I.M([350], 't5SgVEKTOR_3 N0074', 'Sågen reducerat varv'),
    I.M([275], 't5SgVEKTOR_3 N0075', 'Bulten ur'),
    I.rorelse([{ axel: 'C1', mal: abs(cVid(aFran)) }], 't5SgVEKTOR_3 N0076', 'C till bultläget för nuvarande A'),
    I.M([268], 't5SgVEKTOR_3 N0087', 'Bulten in (MOS, utan kvittens)'),
    I.M([266], 't5SgVEKTOR_3 N0088', 'Bromsen lossas'),
    I.M([274, 266], 't5SgVEKTOR_3 N0092', 'Bulten i läge, bromsen lös'),
    I.rorelse([{ axel: 'C1', mal: abs(cVid(aTill)) }, { axel: 'A1', mal: abs(aTill) }], 't5SgVEKTOR_3 N0094', `G01 C A=${fmt(aTill)}: vinkeln ställs`, { f: 100 }),
    I.M([351], 't5SgVEKTOR_3 N0098', 'Sågen originalvarv'),
    I.M([267], 't5SgVEKTOR_3 N0100', 'Bromsen stängs'),
    I.vanta(500, 't5SgVEKTOR_3 N0101', 'G04 0.5'),
    I.rorelse([{ axel: 'C1', mal: { typ: 'ist', axel: 'C1', plus: 0.2 } }], 't5SgVEKTOR_3 N0102', 'G91 C=0.2 M275', { m: [275] }),
    I.M([275], 't5SgVEKTOR_3 N0104', 'Bulten ur'),
  ]);
}

/**
 * Verktygsbyte i huvudspindeln, WMODE 3 "wechseln" (.wz12t85 N0090–N0089/N0239 ff. + DRIVEIN N0010–N0019).
 * Växellägen 02 §6.2 (PreChange Y 560 Z 730, Change Y 203,4 Z 637,5, C 180).
 * CTM-gränssnittet (FC_10_GetDataCTM(7)) ersätts av c.delat 'CTM7' = { D_Mode, D_PositionNr, TNr } och
 * växelmoden av c.delat 'VE.K3.WMODE' – samma nycklar som s051_vaxlare.ts läser.
 */
export function verktygsbyteInstruktioner(gammalt: number, nytt: number): Instruktion[] {
  const vg = (() => {
    try {
      return verktyg(gammalt);
    } catch {
      return undefined;
    }
  })();
  const vn = verktyg(nytt);
  const yVwp = param('WZW_FORVAXEL_Y');
  const zVwp = param('WZW_FORVAXEL_Z');
  const yWp = param('WZW_VAXEL_Y');
  const zWp = param('WZW_VAXEL_Z');
  return iKanal(3, [
    { typ: 'delat', nyckel: 'VE.K3.WZNCAKT', varde: 1, kalla: '.wzw N0233 V.E.WZNCAKT=1', text: 'Växlingen aktiv (111 får lossa verktyget)' },
    { typ: 'delat', nyckel: 'VE.K3.WMODE', varde: 3, kalla: '.wzw N0059/N0085 V.P.WMODE=3, V.E.WMODE=V.P.WMODE', text: 'Växelmod 3 (wechseln) till 051' },
    { typ: 'delat', nyckel: 'CTM7', varde: { D_Mode: 1, D_PositionNr: vn.plats, TNr: nytt, gammalt, gammalPlats: vg?.plats ?? 0 }, kalla: 'FC_10_GetDataCTM(7) → c.delat CTM7 (s051_vaxlare.ts)', text: `CTM-data: verktyg ${nytt} på plats ${vn.plats}` },
    { typ: 'spindel', varv: 0, kalla: '.wz12t85 N0090', text: 'M05 spindeln stannar' },
    I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], '.wz12t85 N0013 (DRIVEIN)', 'G00 Z=V.S.Z_UBF'),
    I.rorelse([{ axel: 'Y1', mal: abs(yVwp) }, { axel: 'C2', mal: abs(param('WZW_C')) }], '.wz12t85 N0014 (DRIVEIN, P1202=182)', 'G00 till förväxelläget C180 M182 M185', { m: [182, 185] }),
    I.vanta(500, '.wz12t85 N0015', 'G04 0.5'),
    I.M([360], '.wz12t85 N0016', 'Växlaren fram'),
    I.rorelse([{ axel: 'Z2', mal: abs(zWp) }], '.wz12t85 N0017 (P1201=P905)', 'Z till växelhöjden'),
    I.rorelse([{ axel: 'Y1', mal: abs(yWp + 100) }], '.wz12t85 N0018 (STR_WPG01, P1200=100)', 'G01 F40 mot växelläget', { f: 40 }),
    I.rorelse([{ axel: 'Y1', mal: abs(yWp) }], '.wz12t85 N0019', 'G01 F20 till växelläget', { f: 20 }),
    { typ: 'delat', nyckel: 'VE.K3.WZSTEPW', varde: 431, kalla: '.wz12t85 N0243', text: 'Steg 431' },
    I.M([35], '.wz12t85 N0244', 'Verktyget lossas'),
    { typ: 'delat', nyckel: 'VE.K3.WZSTEPW', varde: 432, kalla: '.wz12t85 N0246', text: 'Steg 432' },
    I.rorelse([{ axel: 'Z2', mal: abs(zWp + 60) }], '.wz12t85 N0251', 'G01 F5 Z upp 60 mm', { f: 5 }),
    I.rorelse([{ axel: 'Z2', mal: abs(zVwp) }], '.wz12t85 N0255 (P904)', 'G00 Z till förväxelhöjden'),
    I.M([181], '.wz12t85 N0259', 'Tellern till nya verktyget'),
    I.rorelse([{ axel: 'Z2', mal: abs(zWp + 60) }], '.wz12t85 N0261', 'G00 Z ned till 60 mm över växelhöjden'),
    // N0271: PC86LI (CNC_VERSION_H1 = 9) – blåsning M219 och kanalrensning M359; V.S.ABFKT-mellanläget förenklat bort.
    I.rorelse([{ axel: 'Z2', mal: abs(zWp) }], '.wz12t85 N0271–N0272', 'G01 F3 Z ned med avblåsning M219 M359', { f: 3, m: [219, 359] }),
    { typ: 'delat', nyckel: 'VE.K3.WZSTEPW', varde: 433, kalla: '.wz12t85 N0281', text: 'Steg 433' },
    I.M([36], '.wz12t85 N0285', 'Verktyget spänns'),
    I.rorelse([{ axel: 'Y1', mal: abs(yVwp) }], '.wz12t85 N0290', 'G00 till förväxelläget'),
    I.rorelse([{ axel: 'Z2', mal: abs(param('GEO_SAKER_Z2')) }], '.wz12t85 N0291', 'G00 Z=V.S.Z_UBF'),
    { typ: 'delat', nyckel: 'VE.K3.WZSTEPW', varde: 0, kalla: '.wz12t85 N0292', text: 'Steg 000' },
    I.M([361], '.wz12t85 N0304', 'Växlaren tillbaka (WZW zurück)'),
    { typ: 'delat', nyckel: 'CTM7', varde: undefined, kalla: 'FC_10_QuitDataCTM(7) efter fallande M36 (02 §6.5)', text: 'CTM-data kvitterad' },
    { typ: 'delat', nyckel: 'VE.K3.WZNCAKT', varde: 0, kalla: '.wzw N0317 V.E.WZNCAKT=0', text: 'Växlingen klar' },
  ]);
}
