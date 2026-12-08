/**
 * Kollisionsskyddet i modul 470: Weinmanns boxmodell med de 23 kollisionsboxarna.
 *
 * Källor:
 *  - Boxalgoritmen FB_032_Verriegelungen_Achsen_0001_00 (bibliotek 32_Weinmann_0002.lib,
 *    arbete/08-homag-programvara/txt/LIBs/32_Weinmann_0002.lib.txt rad 1500-1570), 02 §4.1.
 *  - Boxarna och deras villkor: F_470_Achsen_Verriegelung_1_5000_00 (plc:94100-95104), 02 §4.2.
 *  - Boxmåtten: fixdata GED_470_* (f2_x.fix rad 207-491) via data/fixdata.json.
 *  - Verktygsväxlarens Y/Z-skydd: F_470_Achsen_Verriegelung_0_5000_00 (plc:94009-94093), 02 §4.4.
 *  - Kollisionsavståndet till NC: F_470_Kollisionsabstand_5000_00 (plc:96215-96237), 02 §2.5.
 *
 * Enheter som i PLC:n (02 §0): positioner i 0,1 mm (0,1°) = GAD_470_Istpos/Sollpos,
 * boxgränser i mm som FB:n multiplicerar med 10. Pseudoaxlar för pneumatiska lägen är
 * flagga × 10 (0 eller 10) mot en box 1…1 (= 10…10).
 *
 * Semantik (FB_032, ordagrant):
 *  - X/Y: Ist ∈ [a·10, e·10] (slutet) ELLER Soll ∈ (a·10, e·10) (öppet) om sollvärdesövervakningen är på.
 *  - Z:   Ist ∈ [a·10, e·10] ELLER Soll ∈ [a·10, e·10] (slutet) om övervakningen är på.
 *  - Freifahren: ligger Z-Ist i boxen men Z-Soll utanför blir OK = TRUE (även när
 *    övervakningen är av – villkoret är bortkommenterat i FB:n).
 */

import { TOF } from '../core/iec.ts';
import { fix, fixdata } from '../model/maskin.ts';

// ── Axelindex (02 §2.1, PLC-index i GAD_470_Istpos) ───────────────────────────

export const AXELINDEX = { X1: 1, Y1: 2, Z1: 3, C1: 4, A1: 5, Z2: 7, C2: 8, X2: 9, Y3: 11, Z3: 12 } as const;
export type Boxaxel = keyof typeof AXELINDEX;
export const BOXAXLAR = Object.keys(AXELINDEX) as Boxaxel[];

/** mm → 0,1 mm som PLC:n: NC-värdet (0,1 µm) / 1000 med heltalsdivision (trunkering), 02 §0. */
export function tiondelar(mm: number): number {
  return Math.trunc(mm * 10 + (mm >= 0 ? 1e-9 : -1e-9));
}

/** DINT-division /10 med trunkering mot noll (CoDeSys). */
export function div10(v: number): number {
  return Math.trunc(v / 10);
}

// ── FB_032_Verriegelungen_Achsen_0001_00 ─────────────────────────────────────

export interface Fb032In {
  sollueberwachungAus: boolean;
  istX: number;
  sollX: number;
  istY: number;
  sollY: number;
  istZ: number;
  sollZ: number;
  xa: number;
  xe: number;
  ya: number;
  ye: number;
  za: number;
  ze: number;
}

export interface Fb032Ut {
  ok: boolean;
  kollision: boolean;
  /** OUTX_IST_in_Kollision: alla tre ärvärden i boxen (tillägg 2020, används inte här). */
  istIKollision: boolean;
}

/** Boxalgoritmen exakt som i biblioteket (lib.txt rad 1529-1568). IN_EN är alltid TRUE i 470. */
export function fb032(p: Fb032In): Fb032Ut {
  const pa = !p.sollueberwachungAus;
  const istXin = p.istX >= p.xa * 10 && p.istX <= p.xe * 10;
  const istYin = p.istY >= p.ya * 10 && p.istY <= p.ye * 10;
  const istZin = p.istZ >= p.za * 10 && p.istZ <= p.ze * 10;
  const sollZinSlutet = p.sollZ >= p.za * 10 && p.sollZ <= p.ze * 10;
  let kollision = false;
  if (istXin || (p.sollX > p.xa * 10 && p.sollX < p.xe * 10 && pa)) {
    if (istYin || (p.sollY > p.ya * 10 && p.sollY < p.ye * 10 && pa)) {
      if (istZin || (sollZinSlutet && pa)) {
        kollision = true;
        // "Z-Achse freifahren erlauben, wenn Sollwert wieder groesser ist" (lib rad 1541-1546)
        if (istZin && !sollZinSlutet) kollision = false;
      }
    }
  }
  return { ok: !kollision, kollision, istIKollision: istXin && istYin && istZin };
}

// ── Indata till boxarna ─────────────────────────────────────────────────────

/** Pneumatiska lägen och statusflaggor som boxarna läser (Weinmanns variabelnamn i kommentaren). */
export interface Kollisionsflaggor {
  /** GTYP_001_A.Typ_R.X_151_Einheit_ist_nicht_oben (= NOT S511, 151) */
  einheit151NichtOben: boolean;
  /** GTYP_001_A.Typ_R.X_151_IN_Markierer_Zusatzhub_oben (S521, 151) */
  zusatzhub151Oben: boolean;
  /** GX_210_Spannung_vertikal_ist_offen */
  vertikalspannungOffen: boolean;
  /** GX_210_Merker_Spannung_vertikal_spannen */
  vertikalspannungSpannen: boolean;
  /** GX_210_Spannung_Horizontal_ist_offen */
  horizontalspannungOffen: boolean;
  /** GX_210_OUT_Spanner_1_horizontal_zu */
  horizontalspannerZu: boolean;
  /** GX_210_Beweglicher_Anschlag_ist_hinten */
  anschlagHinten: boolean;
  /** GX_210_OUT_beweglicher_Anschlag_schliessen */
  anschlagSchliessen: boolean;
  /** GTYP_001_A.Typ_R.X_618_Schwinge_alle_unten */
  schwingeAlleUnten: boolean;
  /** GTYP_001_A.Typ_R.X_618_OUT_Schwinge_auf (615 Einschieber finns inte) */
  schwingeAuf: boolean;
  /** GX_710_Merker_Ausschieber_vor */
  ausschieberVorMerker: boolean;
  /** GTYP_001_A.Typ_R.X_710_IN_Ausschieber_eingefahren */
  ausschieberEingefahren: boolean;
  /** GX_710_IN_Klappen_oben */
  klappenOben: boolean;
  /** GX_710_Merker_Klappen_auf */
  klappenAufMerker: boolean;
  /** GTYP_001_A.Typ_R.X_710_IN_Kipptisch_unten */
  kipptischUnten: boolean;
  /** GTYP_001_A.Typ_R.X_710_IN_Auflagetisch_Grundstellung */
  auflagetischGrundstellung: boolean;
  /** GTYP_001_A.Typ_R.X_710_Merker_Auflagetisch_vor */
  auflagetischVorMerker: boolean;
  /** GTYP_001_A.Typ_R.X_710_Merker_Klemmung_schliessen */
  klemmungSchliessenMerker: boolean;
  /** GX_210_IN_Spaeneschieber_hinten */
  spaeneschieberHinten: boolean;
  /** GX_210_IN_Spaeneschieber_vorne */
  spaeneschieberVorne: boolean;
  /** GTYP_001_A.Typ_R.X_122_Fraeser_Feedhold_Z_Achsen (maskerar #18–#20) */
  fraeserFeedholdZ: boolean;
  /** GTYP_001_A.Typ_R.X_122_Fraeser_Grundstellung – skrivs aldrig hos Weinmann (02 §4.2) */
  fraeserGrundstellung: boolean;
  /** GTYP_001_A.Typ_R.X_122_OUT_Fraeser_Bereitstellung – skrivs aldrig hos Weinmann (02 §4.2) */
  fraeserBereitstellungOut: boolean;
}

/** Grundläge: alla pneumatiska enheter i säkert läge (används av kollisionsfri()). */
export const GRUNDLAGE_FLAGGOR: Kollisionsflaggor = {
  einheit151NichtOben: false,
  zusatzhub151Oben: true,
  vertikalspannungOffen: true,
  vertikalspannungSpannen: false,
  horizontalspannungOffen: true,
  horizontalspannerZu: false,
  anschlagHinten: true,
  anschlagSchliessen: false,
  schwingeAlleUnten: true,
  schwingeAuf: false,
  ausschieberVorMerker: false,
  ausschieberEingefahren: true,
  klappenOben: false,
  klappenAufMerker: false,
  kipptischUnten: false,
  auflagetischGrundstellung: true,
  auflagetischVorMerker: false,
  klemmungSchliessenMerker: false,
  spaeneschieberHinten: true,
  spaeneschieberVorne: false,
  fraeserFeedholdZ: false,
  fraeserGrundstellung: false,
  fraeserBereitstellungOut: false,
};

/** Typ_I-optioner på maskinen (02 §1.3, anteckningar_C 0). */
export interface Kollisionsoptioner {
  /** X_151_Opt_Markieren_3_Seiten_Kuli_5001_00 = TRUE */
  markierer3SeitenKuli: boolean;
  /** X_151_Opt_Markieren_Rea_Jet_5002_00 / _Bluhm_5005_00 = FALSE */
  signiererReaJetBluhm: boolean;
  /** X_710_Opt_Abfuhr_ohne_Ausschieber_5000_00 = FALSE (maskinen har utskjutare K106/K107) */
  abfuhrOhneAusschieber: boolean;
  /** X_122_Unterflur_Spindel_6kW_5002_00 = TRUE */
  unterflur: boolean;
}

export const MASKINENS_OPTIONER: Kollisionsoptioner = {
  markierer3SeitenKuli: true,
  signiererReaJetBluhm: false,
  abfuhrOhneAusschieber: false,
  unterflur: true,
};

export interface Kollisionsingang {
  /** Ärpositioner, 0,1 mm (GAD_470_Istpos). Saknad axel = boxen utvärderas inte (bara i kollisionsfri). */
  ist: Partial<Record<Boxaxel, number>>;
  /** Börpositioner, 0,1 mm (GAD_470_Sollpos = NC:ns slutposition). */
  soll: Partial<Record<Boxaxel, number>>;
  /** LX_Sollueberwachung_aus (M400/M401, plc:94409-94421) */
  sollueberwachungAus: boolean;
  /** LX_Kollbereich_umschalten := V.E 95 ≠ 0 (plc:94510) */
  kollbereichUmschalten: boolean;
  /** GD_470_X_Achse_Wert_Softwareendschalter_Plus i mm (V.E 99, annars 200000; plc:94399-94403) */
  swPlusMm: number;
  flaggor: Kollisionsflaggor;
  /** Avvikelse 470_BOX16 rättad (bearbetning.ts): box #16 läser "spånskjutare inte bak". */
  rattaSpaeneschieber?: boolean;
}

// ── Boxarna ─────────────────────────────────────────────────────────────────

/** En axels insignal till FB:n: en riktig axel, en konstant eller en pseudoaxel (flagga×10). */
type Insignal =
  | {
      axel: Boxaxel;
      /** Förskjutning i 0,1 mm som läggs på både Ist och Soll. */
      zKorr?: (l: Kollisionsingang) => number;
      /** Soll-ingången tar axelns ÄRvärde (box #8 när Zusatzhub är uppe). */
      sollFranIst?: (l: Kollisionsingang) => boolean;
      /** Ist-ingången tar axelns BÖRvärde (box #16). */
      istFranSoll?: boolean;
    }
  | { konst: number }
  | { pseudo: (l: Kollisionsingang) => { ist: number; soll: number } };

interface Gransar {
  xa: number;
  xe: number;
  ya: number;
  ye: number;
  za: number;
  ze: number;
}

export interface Boxdef {
  nr: number;
  /** FB-instansens namn i F_470_Achsen_Verriegelung_1 (för spårbarhet och larmtext). */
  instans: string;
  /** Global utgång hos Weinmann. */
  utgang: string;
  /** plc-rad för anropet (02 §4.2). */
  rad: number;
  /** Utvärderas boxen? (villkoret runt FB-anropet) */
  villkor: (l: Kollisionsingang, o: Kollisionsoptioner) => boolean;
  x: Insignal;
  y: Insignal;
  z: Insignal;
  /** Boxgränser i mm (fixdata), eventuellt beräknade (SW+ − Laenge, Ze + Hub). */
  granser: (l: Kollisionsingang) => Gransar;
}

/** Hämtar sex GED_470_<namn>_{Xa..Ze} ur fixdata. Saknas Xa/Xe (X1-boxarna) ersätts de av beräkningen. */
function ged(namn: string, ersatt: Partial<Gransar> = {}): Gransar {
  // Fixdata ändras inte under körning: namnen byggs och slås upp en gång per box (granser() körs varje scan).
  let f = gedCache.get(namn);
  if (!f) {
    const las = (s: string): number | undefined => (fixdata[`GED_470_${namn}_${s}`] !== undefined ? fix(`GED_470_${namn}_${s}`) : undefined);
    f = { xa: las('Xa'), xe: las('Xe'), ya: las('Ya'), ye: las('Ye'), za: las('Za'), ze: las('Ze') };
    gedCache.set(namn, f);
  }
  const h = (nyckel: keyof Gransar, s: string): number => {
    const v = ersatt[nyckel] ?? f[nyckel];
    if (v === undefined) throw new Error(`Okänd fixdataparameter: GED_470_${namn}_${s}`);
    return v;
  };
  return { xa: h('xa', 'Xa'), xe: h('xe', 'Xe'), ya: h('ya', 'Ya'), ye: h('ye', 'Ye'), za: h('za', 'Za'), ze: h('ze', 'Ze') };
}
const gedCache = new Map<string, Partial<Gransar>>();

const ALLTID = (): boolean => true;
const flagga = (b: boolean): number => (b ? 1 : 0) * 10;

/** Hubb för markeraren 151 (plc:94464-94480): 0 / 350 / 650 / 1000 mm. */
export function hubMarkierenAb(f: Kollisionsflaggor): number {
  const LD_Hub_Markieren_Signieren_ab = 650; // plc VAR-init
  const LD_Zusatzhub_Markieren_ab = 350; // plc VAR-init
  if (!f.einheit151NichtOben) return f.zusatzhub151Oben ? 0 : LD_Zusatzhub_Markieren_ab;
  return f.zusatzhub151Oben ? LD_Hub_Markieren_Signieren_ab : LD_Hub_Markieren_Signieren_ab + LD_Zusatzhub_Markieren_ab;
}

/** Hubb för Fräsaggregatet mot Abdeckblech (plc:95030-95036). */
export function hubUnterflurFraeser(f: Kollisionsflaggor): number {
  return f.fraeserGrundstellung && !f.fraeserBereitstellungOut ? 0 : 10;
}

export const BOXAR: Boxdef[] = [
  {
    nr: 1,
    instans: 'Maschinenbett_hinten_und_Saege',
    utgang: 'GX_470_Kollisionsgefahr_Saege_und_Maschinenbett_hinten',
    rad: 94425,
    villkor: ALLTID,
    x: { konst: 0 },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: () => ged('Maschinenbett_hinten_Saege'),
  },
  {
    nr: 2,
    instans: 'Maschinenbett_vorne_und_Saege',
    utgang: 'GX_470_Kollisionsgefahr_Saege_und_Maschinenbett_vorne',
    rad: 94445,
    villkor: ALLTID,
    x: { konst: 0 },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: () => ged('Maschinenbett_vorne_Saege'),
  },
  {
    nr: 3,
    instans: 'Markierer_und_Maschinenbett_vorne',
    utgang: 'GX_470_Kollisionsgefahr_Markierer_und_Maschinenbett_vorne',
    rad: 94488,
    // plc:94484-94487: 3-Seiten-Kuli OR Rea-Jet OR Bluhm
    villkor: (_l, o) => o.markierer3SeitenKuli || o.signiererReaJetBluhm,
    x: { konst: 0 },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: (l) => {
      const g = ged('Maschinenbett_vorne_Markierer');
      return { ...g, ze: g.ze + hubMarkierenAb(l.flaggor) };
    },
  },
  {
    nr: 4,
    instans: 'Signierer_und_Maschinenbett_vorne',
    utgang: 'GX_470_Kollisionsgefahr_Signierer_und_Maschinenbett_vorne',
    rad: 94519,
    // plc:94515-94518: bara Rea-Jet/Bluhm (inaktivt på maskinen)
    villkor: (_l, o) => o.signiererReaJetBluhm,
    x: { konst: 0 },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: (l) => {
      const g = ged('Maschinenbett_vorne_Drucker');
      // plc:94508-94513: LD_Hub_Signieren_ab = 0 om enheten uppe, annars 650
      return { ...g, ze: g.ze + (l.flaggor.einheit151NichtOben ? 650 : 0) };
    },
  },
  {
    nr: 5,
    instans: 'Saege_und_X2_Spanner_im_Kollisionsbereich',
    utgang: 'GX_470_Kollisionsgefahr_Saege_und_X2_Spanner_im_Kollisionsbereich',
    rad: 94543,
    villkor: (l) => l.kollbereichUmschalten,
    x: { axel: 'X2' },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: () => ged('Saege_X2_Spanner_im_Kollisionsbereich'),
  },
  {
    nr: 6,
    instans: 'Z_Achse_und_X2_Spanner_im_Kollisionsbereich',
    utgang: 'GX_470_Kollisionsgefahr_Z_Achse_und_X2_Spanner_im_Kollisionsbereich',
    rad: 94564,
    villkor: (l) => l.kollbereichUmschalten,
    x: { axel: 'X2' },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: () => ged('Z_Achse_im_Kollisionsbereich'),
  },
  {
    nr: 7,
    instans: 'Saege_und_X2_Spanner',
    utgang: 'GX_470_Kollisionsgefahr_Saege_und_X2_Spanner',
    rad: 94585,
    villkor: (l) => !l.kollbereichUmschalten,
    x: { axel: 'X2' },
    y: { axel: 'Y1' },
    z: { axel: 'Z1' },
    granser: () => ged('Saege_X2_Spanner'),
  },
  {
    nr: 8,
    // Samma FB-instans som #7 anropas igen med markerarens Z (plc:94630); FB:n är tillståndslös.
    instans: 'Saege_und_X2_Spanner (Markierer_und_X2_Spanner)',
    utgang: 'GX_470_Kollisionsgefahr_Markierer_und_X2_Spanner',
    rad: 94630,
    // plc:94626-94629: Rea-Jet OR 3-Seiten-Kuli
    villkor: (_l, o) => o.markierer3SeitenKuli || o.signiererReaJetBluhm,
    x: { axel: 'X2' },
    y: { axel: 'Y1' },
    // plc:94602-94624: Ist = Z1-Ist, Soll = Z1-IST (!) när Zusatzhub uppe; annars Ist−5000 / Soll−5000.
    z: {
      axel: 'Z1',
      zKorr: (l) => (l.flaggor.zusatzhub151Oben ? 0 : -5000),
      sollFranIst: (l) => l.flaggor.zusatzhub151Oben,
    },
    granser: () => ged('Markierer_X2_Spanner'),
  },
  {
    nr: 9,
    instans: 'X_Achse_und_Vertikalspanner',
    utgang: 'GX_470_Kollisionsgefahr_X_Achse_und_Vertikalspanner',
    rad: 94659,
    villkor: ALLTID,
    x: { axel: 'X1' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(!l.flaggor.vertikalspannungOffen), soll: flagga(l.flaggor.vertikalspannungSpannen) }) },
    granser: (l) => ged('X_Achse_Vertikalspanner', { xa: l.swPlusMm - fix('GED_470_X_Achse_Vertikalspanner_Laenge_Sperrbereich_X') }),
  },
  {
    nr: 10,
    instans: 'X_Achse_und_Horizontalspanner',
    utgang: 'GX_470_Kollisionsgefahr_X_Achse_und_Horizontalspanner',
    rad: 94687,
    villkor: ALLTID,
    x: { axel: 'X1' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(!l.flaggor.horizontalspannungOffen), soll: flagga(l.flaggor.horizontalspannerZu) }) },
    granser: (l) => ged('X_Achse_Horizontalspanner', { xa: l.swPlusMm - fix('GED_470_X_Achse_Horizontalspanner_Laenge_Sperrbereich_X') }),
  },
  {
    nr: 11,
    instans: 'X_Achse_und_BeweglicherAnschlag',
    utgang: 'GX_470_Kollisionsgefahr_X_Achse_und_beweglicher_Anschlag',
    rad: 94715,
    villkor: ALLTID,
    x: { axel: 'X1' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(!l.flaggor.anschlagHinten), soll: flagga(l.flaggor.anschlagSchliessen) }) },
    granser: (l) => ged('X_Achse_Beweglicher_Anschlag', { xa: l.swPlusMm - fix('GED_470_X_Achse_Beweglicher_Anschlag_Laenge_Sperrbereich_X') }),
  },
  {
    nr: 12,
    instans: 'X_Achse_und_Schwinge_auto_Zufuhr',
    utgang: 'GX_470_Kollisionsgefahr_X_Achse_und_Schwinge_auto_Zufuhr',
    rad: 94748,
    villkor: ALLTID,
    x: { axel: 'X1' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(!l.flaggor.schwingeAlleUnten), soll: flagga(l.flaggor.schwingeAuf) }) },
    granser: (l) => ged('X_Achse_Schwinge_auto_Zufuhr', { xe: l.swPlusMm - fix('GED_470_X_Achse_Schwinge_auto_Zufuhr_Laenge_Sperrbereich_X') }),
  },
  {
    nr: 13,
    instans: 'X2_Achse_und_Abfuhr_Schieber_auto_Abfuhr',
    utgang: 'GX_470_Kollisionsgefahr_X2_Achse_und_auto_Abfuhr',
    rad: 94777,
    villkor: (_l, o) => !o.abfuhrOhneAusschieber,
    x: { axel: 'X2' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(l.flaggor.ausschieberVorMerker), soll: flagga(!l.flaggor.ausschieberEingefahren) }) },
    granser: () => ged('X2_Achse_und_auto_Abfuhr'),
  },
  {
    nr: 14,
    instans: 'X2_Achse_Klappen_Abfuhr',
    utgang: 'GX_470_Kollisionsgefahr_X2_Achse_und_Klappen',
    rad: 94804,
    villkor: ALLTID,
    x: { axel: 'X2' },
    y: { konst: 0 },
    z: { pseudo: (l) => ({ ist: flagga(l.flaggor.klappenOben), soll: flagga(l.flaggor.klappenAufMerker) }) },
    granser: () => ged('X2_Achse_und_Klappen_Abfuhr'),
  },
  {
    nr: 15,
    instans: 'Z_Achse_und_Kipptisch',
    utgang: 'GX_470_Kollisionsgefahr_Z_Achse_und_Kipptisch',
    rad: 94841,
    villkor: ALLTID,
    // plc:94822-94839: Ist = bord inte i grundläge, Soll = Arbeitsstellung_1 OR (Klemmung AND X2-Soll < X2-Ist − 20)
    x: {
      pseudo: (l) => {
        const f = l.flaggor;
        const iGrund = f.kipptischUnten || f.auflagetischGrundstellung;
        const x2s = l.soll.X2 ?? 0;
        const x2i = l.ist.X2 ?? 0;
        const arbete = f.auflagetischVorMerker || (f.klemmungSchliessenMerker && x2s < x2i - 20);
        return { ist: flagga(!iGrund), soll: flagga(arbete) };
      },
    },
    y: { konst: 0 },
    z: { axel: 'Z1' },
    granser: () => ged('Z_Achse_und_Kipptisch'),
  },
  {
    nr: 16,
    instans: 'Z_Achse_und_Spaeneschieber',
    utgang: 'GX_470_Kollisionsgefahr_Z_Achse_und_Spaeneschieber',
    rad: 94865,
    villkor: ALLTID,
    // plc:94860-94861: LD_..._nicht_hinten := NOT (NOT hinten OR NOT vorne) – i praktiken alltid 0 (02 §4.2).
    // Rättad variant (avvikelse 470_BOX16): flaggan = spånskjutaren INTE bak, som variabelnamnet avser [T].
    x: {
      pseudo: (l) => {
        if (l.rattaSpaeneschieber) {
          const v = flagga(!l.flaggor.spaeneschieberHinten);
          return { ist: v, soll: v };
        }
        const nichtInEndstellung = !l.flaggor.spaeneschieberHinten || !l.flaggor.spaeneschieberVorne;
        const v = flagga(!nichtInEndstellung);
        return { ist: v, soll: v };
      },
    },
    y: { konst: 0 },
    // plc:94873-94874: både Ist_Z och Soll_Z = GAD_470_Sollpos[3]
    z: { axel: 'Z1', istFranSoll: true },
    granser: () => ged('Z_Achse_und_Spaeneschieber'),
  },
  {
    nr: 17,
    instans: 'Spindel_und_X2_Spanner_im_Kollisionsbereich',
    utgang: 'GX_470_Kollisionsgefahr_Spindel_und_X2_Spanner',
    rad: 94888,
    // plc:94886: bara om Z2-Soll < GED_470_X2_Spindel_Ze·10 − 1200 ("die 1200 sind wegen dem Werkzeugwechsel")
    villkor: (l) => (l.soll.Z2 ?? 0) < fix('GED_470_X2_Spindel_Ze') * 10 - 1200,
    x: { axel: 'X2' },
    y: { axel: 'Y1' },
    z: { axel: 'Z2' },
    granser: () => ged('X2_Spindel'),
  },
  {
    nr: 18,
    instans: 'Unterflur_und_Spindel',
    utgang: 'LX_Kollisionsgefahr_Unterflur_und_Spindel',
    rad: 94924,
    villkor: (_l, o) => o.unterflur,
    x: { konst: 0 },
    y: { axel: 'Y1' },
    z: { axel: 'Z2' },
    granser: () => ged('Unterflur_Spindel'),
  },
  {
    nr: 19,
    instans: 'Spindel_und_Unterflur',
    utgang: 'LX_Kollisionsgefahr_Spindel_und_Unterflur',
    rad: 94943,
    villkor: (_l, o) => o.unterflur,
    x: { konst: 0 },
    y: { axel: 'Y3' },
    z: { axel: 'Z2' },
    granser: () => ged('Spindel_Unterflur'),
  },
  {
    nr: 20,
    instans: 'Saege_und_Unterflur',
    utgang: 'LX_Kollisionsgefahr_Saege_und_Unterflur',
    rad: 94966,
    villkor: (_l, o) => o.unterflur,
    x: { konst: 0 },
    y: { axel: 'Y3' },
    z: { axel: 'Z1' },
    granser: () => ged('Saege_Unterflur'),
  },
  {
    nr: 21,
    instans: 'X2_Achse_und_Unterflur',
    utgang: 'GX_470_Kollisionsgefahr_X2_Achse_und_Unterflur',
    rad: 94985,
    villkor: (_l, o) => o.unterflur,
    x: { axel: 'X2' },
    y: { axel: 'Y3' },
    z: { axel: 'Z3' },
    granser: () => ged('X2_Achse_Unterflur'),
  },
  {
    nr: 22,
    instans: 'Tisch_und_Unterflur',
    utgang: 'GX_470_Kollisionsgefahr_Tisch_und_Unterflur',
    rad: 95010,
    villkor: (_l, o) => o.unterflur,
    // plc:95002-95008: LD_Hub_Tisch = 0 om bord i grundläge ELLER klämning inte begärd, annars 10; ×10 mot 5…15
    x: {
      pseudo: (l) => {
        const hub = l.flaggor.auflagetischGrundstellung || !l.flaggor.klemmungSchliessenMerker ? 0 : 10;
        return { ist: hub * 10, soll: hub * 10 };
      },
    },
    y: { axel: 'Y3' },
    z: { axel: 'Z3' },
    granser: () => ged('Tisch_Unterflur'),
  },
  {
    nr: 23,
    instans: 'Unterflur_und_Abdeckbleck',
    utgang: 'GX_470_Kollisionsgefahr_Unterflur_und_Abdeckblech',
    rad: 95037,
    villkor: (_l, o) => o.unterflur,
    x: {
      pseudo: (l) => {
        const hub = hubUnterflurFraeser(l.flaggor);
        return { ist: hub * 10, soll: hub * 10 };
      },
    },
    y: { axel: 'Y3' },
    z: { axel: 'Z3' },
    granser: () => ged('Unterflur_Abdeckblech'),
  },
];

export interface Boxresultat {
  nr: number;
  instans: string;
  utgang: string;
  /** Villkoret runt FB-anropet var sant och alla axlar fanns. */
  utvarderad: boolean;
  kollision: boolean;
}

function las(s: Insignal, l: Kollisionsingang): { ist: number; soll: number } | null {
  if ('konst' in s) return { ist: s.konst, soll: s.konst };
  if ('pseudo' in s) return s.pseudo(l);
  const ist = l.ist[s.axel];
  const soll = l.soll[s.axel];
  if (ist === undefined || soll === undefined) return null;
  const korr = s.zKorr ? s.zKorr(l) : 0;
  const istBas = s.istFranSoll ? soll : ist;
  const sollBas = s.sollFranIst && s.sollFranIst(l) ? ist : soll;
  return { ist: istBas + korr, soll: sollBas + korr };
}

/** Räknar alla 23 boxar (ren funktion). */
export function beraknaBoxar(l: Kollisionsingang, o: Kollisionsoptioner = MASKINENS_OPTIONER): Boxresultat[] {
  return BOXAR.map((b) => {
    const r: Boxresultat = { nr: b.nr, instans: b.instans, utgang: b.utgang, utvarderad: false, kollision: false };
    if (!b.villkor(l, o)) return r;
    const x = las(b.x, l);
    const y = las(b.y, l);
    const z = las(b.z, l);
    if (!x || !y || !z) return r;
    const g = b.granser(l);
    const ut = fb032({
      sollueberwachungAus: l.sollueberwachungAus,
      istX: x.ist,
      sollX: x.soll,
      istY: y.ist,
      sollY: y.soll,
      istZ: z.ist,
      sollZ: z.soll,
      ...g,
    });
    r.utvarderad = true;
    r.kollision = ut.kollision;
    return r;
  });
}

// ── Kollisionsmodellen med tillstånd (maskning av #18–#20, plc:94910-94964) ─────

export interface Kollisionsutgangar {
  boxar: Boxresultat[];
  /** De globala GX_470_Kollisionsgefahr_* som meddelandena läser (efter maskning). */
  gx: Record<string, boolean>;
}

export class Kollisionsmodell {
  private readonly tofSpindelUnterflur = new TOF(200); // TOF_Spindel_und_Unterflur PT T#200ms (plc:94912)
  private lxUnterflurSpindel = false;
  private lxSpindelUnterflur = false;
  private lxSaegeUnterflur = false;
  /** Senaste utgång per Weinmann-variabel (ett IF som inte körs behåller förra värdet). */
  private readonly gx: Record<string, boolean> = {};

  scan(l: Kollisionsingang, nu: number, o: Kollisionsoptioner = MASKINENS_OPTIONER): Kollisionsutgangar {
    // Maskningen räknas FÖRE FB-anropen och använder därför förra cykelns LX (plc:94910-94921, 94959-94962).
    if (o.unterflur) {
      const tof = this.tofSpindelUnterflur.kor(l.flaggor.fraeserFeedholdZ, nu);
      const z = l.flaggor.fraeserFeedholdZ;
      this.gx.GX_470_Kollisionsgefahr_Spindel_und_Unterflur = this.lxSpindelUnterflur && !tof && !z;
      this.gx.GX_470_Kollisionsgefahr_Unterflur_und_Spindel = this.lxUnterflurSpindel && !tof && !z;
      this.gx.GX_470_Kollisionsgefahr_Saege_und_Unterflur = this.lxSaegeUnterflur && !z;
    } else {
      for (const k of [
        'GX_470_Kollisionsgefahr_Spindel_und_Unterflur',
        'GX_470_Kollisionsgefahr_Saege_und_Unterflur',
        'GX_470_Kollisionsgefahr_X2_Achse_und_Unterflur',
        'GX_470_Kollisionsgefahr_Tisch_und_Unterflur',
        'GX_470_Kollisionsgefahr_Unterflur_und_Abdeckblech',
      ])
        this.gx[k] = false;
    }
    const boxar = beraknaBoxar(l, o);
    for (const b of boxar) {
      if (b.nr === 18) {
        if (b.utvarderad) this.lxUnterflurSpindel = b.kollision;
        continue;
      }
      if (b.nr === 19) {
        if (b.utvarderad) this.lxSpindelUnterflur = b.kollision;
        continue;
      }
      if (b.nr === 20) {
        if (b.utvarderad) this.lxSaegeUnterflur = b.kollision;
        continue;
      }
      if (b.utvarderad) this.gx[b.utgang] = b.kollision;
      else if (b.nr === 17) this.gx[b.utgang] = false; // ELSE-gren plc:94907
      else if (b.nr === 13 && o.abfuhrOhneAusschieber) this.gx[b.utgang] = false; // plc:94771
      else if (this.gx[b.utgang] === undefined) this.gx[b.utgang] = false;
    }
    return { boxar, gx: { ...this.gx } };
  }
}

// ── Meddelandena i F_470_Fehler_Meldungen (plc:95700-96093) ──────────────────

export interface Kollisionsmeddelande {
  nr: number;
  /** Villkor ur GX-utgångarna (utan Antrieb ein/AllAxisHomed som läggs på i 470). */
  villkor: (gx: Record<string, boolean>, extra: { kollisionSpindelnX2: boolean; x1FeedholdAktiv: boolean; ysWzw: boolean; simulation: boolean }) => boolean;
  kalla: string;
}

const g = (gx: Record<string, boolean>, k: string): boolean => gx[k] === true;

export const KOLLISIONSMEDDELANDEN: Kollisionsmeddelande[] = [
  { nr: 21, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Saege_und_Maschinenbett_hinten'), kalla: 'plc:95700 (box #1)' },
  { nr: 22, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Saege_und_Maschinenbett_vorne'), kalla: 'plc:95722 (box #2)' },
  { nr: 23, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Markierer_und_Maschinenbett_vorne'), kalla: 'plc:95737 (box #3)' },
  { nr: 24, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Signierer_und_Maschinenbett_vorne'), kalla: 'plc:95752 (box #4, död)' },
  {
    nr: 25,
    villkor: (x) =>
      g(x, 'GX_470_Kollisionsgefahr_Saege_und_X2_Spanner_im_Kollisionsbereich') ||
      g(x, 'GX_470_Kollisionsgefahr_Z_Achse_und_X2_Spanner_im_Kollisionsbereich') ||
      g(x, 'GX_470_Kollisionsgefahr_Saege_und_X2_Spanner'),
    kalla: 'plc:95767 (box #5 OR #6 OR #7)',
  },
  {
    nr: 26,
    villkor: (x, e) => g(x, 'GX_470_Kollisionsgefahr_Markierer_und_X2_Spanner') && !e.kollisionSpindelnX2,
    kalla: 'plc:95786 (box #8 AND NOT GX_Kollision_Spindeln_X2)',
  },
  { nr: 27, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_X_Achse_und_Vertikalspanner'), kalla: 'plc:95802 (box #9)' },
  { nr: 28, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_X_Achse_und_Horizontalspanner'), kalla: 'plc:95817 (box #10)' },
  { nr: 29, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_X_Achse_und_beweglicher_Anschlag'), kalla: 'plc:95832 (box #11)' },
  {
    nr: 30,
    villkor: (x, e) => g(x, 'GX_470_Kollisionsgefahr_X_Achse_und_Schwinge_auto_Zufuhr') || e.x1FeedholdAktiv,
    kalla: 'plc:95847 (box #12 OR GX_470_Achsen_Feedhold_X1_aktiv)',
  },
  { nr: 31, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_X2_Achse_und_auto_Abfuhr'), kalla: 'plc:95862 (box #13)' },
  { nr: 32, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_X2_Achse_und_Klappen'), kalla: 'plc:95877 (box #14)' },
  { nr: 33, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Z_Achse_und_Kipptisch'), kalla: 'plc:95892 (box #15)' },
  { nr: 34, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Z_Achse_und_Spaeneschieber'), kalla: 'plc:95907 (box #16)' },
  { nr: 35, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Saege_und_X2_Spanner_im_Kollisionsbereich'), kalla: 'plc:95922 (box #5; fel text i woodScout)' },
  { nr: 36, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Z_Achse_und_X2_Spanner_im_Kollisionsbereich'), kalla: 'plc:95937 (box #6; fel text i woodScout)' },
  { nr: 37, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Spindel_und_X2_Spanner'), kalla: 'plc:95952 (box #17)' },
  { nr: 56, villkor: (_x, e) => e.ysWzw, kalla: 'plc:95993 (Verriegelung_0, 02 §4.4)' },
  {
    nr: 62,
    villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Spindel_und_Unterflur') || g(x, 'GX_470_Kollisionsgefahr_Unterflur_und_Spindel'),
    kalla: 'plc:96008 (box #18 OR #19, maskerade)',
  },
  { nr: 63, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Saege_und_Unterflur'), kalla: 'plc:96023 (box #20, maskerad)' },
  { nr: 64, villkor: (x, e) => g(x, 'GX_470_Kollisionsgefahr_X2_Achse_und_Unterflur') && !e.simulation, kalla: 'plc:96038 (box #21, inte i simulering)' },
  { nr: 65, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Tisch_und_Unterflur'), kalla: 'plc:96054 (box #22)' },
  { nr: 106, villkor: (x) => g(x, 'GX_470_Kollisionsgefahr_Unterflur_und_Abdeckblech'), kalla: 'plc:96070 (box #23)' },
];

// ── Verktygsväxlaren mot spindel och Y/Z (F_470_Achsen_Verriegelung_0) ──────

/**
 * Växelpositioner ES 7 "Tellerwechsler BE3" (cnc/db/exchangepositions.xml, es_db86.txt rad 7; 02 §6.2), mm.
 * I maskinen kommer de från WZMAN via TDP-telegram (GATYP_001_ES_DATA[7,1]); här som konstanter.
 */
export const ES7 = {
  Y_PreChangePos: 560.0,
  Z_PreChangePos: 730.0,
  C_PreChangePos: 180,
  Y_ChangePos: 203.4,
  Z_ChangePos: 637.5,
  C_ChangePos: 180,
} as const;

/** Positionerna i NC-enhet 0,1 µm som PLC:n får dem (ES_DATA). */
export function es7NcEnhet(mm: number): number {
  return Math.round(mm * 10000);
}

/**
 * GX_470_WZW_darf_vorfahren_oder_drehen (plc:94014-94030).
 * y1Ist01/z2Ist01 i 0,1 mm. Spänntillstånd från 111.
 */
export function wzwDarfVorfahrenOderDrehen(y1Ist01: number, z2Ist01: number, entspannt: boolean, ohneWz: boolean, mitWz: boolean): boolean {
  if (y1Ist01 + 5 > Math.trunc(es7NcEnhet(ES7.Y_PreChangePos) / 1000)) return true;
  if (z2Ist01 + 5 > Math.trunc(es7NcEnhet(ES7.Z_PreChangePos) / 1000)) {
    return entspannt || (ohneWz && mitWz);
  }
  return false;
}

/**
 * GX_470_Kollisionsgefahr_Y_Spindel_Werkzeugwechsler (plc:94043-94065, tillagd 2017) → meddelande 56.
 * y1Soll01/z2Ist01 i 0,1 mm; WZW-läget ur 051.
 */
export function kollisionsgefahrYSpindelWzw(
  y1Soll01: number,
  z2Ist01: number,
  wzwVorOut: boolean,
  wzwVorne: boolean,
  wzwHinten: boolean,
  wzwVorhanden = true,
): boolean {
  const LD_Y_Sollpos = div10(y1Soll01);
  const LD_Z_Istpos = div10(z2Ist01);
  const LD_Z_Changepos = Math.trunc(es7NcEnhet(ES7.Z_ChangePos) / 10000);
  const LD_Z_PreChangepos = Math.trunc(es7NcEnhet(ES7.Z_PreChangePos) / 10000);
  if (LD_Y_Sollpos < fix('GED_470_Freigabe_Bereich_Y_Achse_und_Werkzeugwechsel') && wzwVorhanden) {
    if (wzwVorOut || wzwVorne || !wzwHinten) {
      return !(LD_Z_Istpos - 2 < LD_Z_PreChangepos && LD_Z_Istpos + 2 > LD_Z_Changepos);
    }
  }
  return false;
}

/** GD_470_Kollisionsabstand → V.E 96 (plc:96215-96237), c1/a1 i 0,1°. */
export function kollisionsabstand(c1Ist01: number, a1Ist01: number): number {
  const f = (v01: number): number => {
    const grad = (div10(v01) % 360) - 90; // DINT MOD (tecken som täljaren)
    const r = (grad * Math.PI) / 180;
    return Math.abs(Math.cos(r) * 105) + Math.abs(Math.sin(r) * 275);
  };
  const dC = f(c1Ist01);
  const dA = f(a1Ist01);
  // REAL_TO_DINT avrundar till närmaste heltal
  return dC < dA ? Math.round(dA) + 100 : Math.round(dC) + 100;
}

// ── Ren planeringsfunktion för sekvensen ────────────────────────────────────

const FLAGGNYCKLAR: Record<string, keyof Kollisionsflaggor> = {
  X_151_Einheit_ist_nicht_oben: 'einheit151NichtOben',
  X_151_IN_Markierer_Zusatzhub_oben: 'zusatzhub151Oben',
  GX_210_Spannung_vertikal_ist_offen: 'vertikalspannungOffen',
  GX_210_Merker_Spannung_vertikal_spannen: 'vertikalspannungSpannen',
  GX_210_Spannung_Horizontal_ist_offen: 'horizontalspannungOffen',
  GX_210_OUT_Spanner_1_horizontal_zu: 'horizontalspannerZu',
  GX_210_Beweglicher_Anschlag_ist_hinten: 'anschlagHinten',
  GX_210_OUT_beweglicher_Anschlag_schliessen: 'anschlagSchliessen',
  X_618_Schwinge_alle_unten: 'schwingeAlleUnten',
  X_618_OUT_Schwinge_auf: 'schwingeAuf',
  GX_710_Merker_Ausschieber_vor: 'ausschieberVorMerker',
  X_710_IN_Ausschieber_eingefahren: 'ausschieberEingefahren',
  GX_710_IN_Klappen_oben: 'klappenOben',
  GX_710_Merker_Klappen_auf: 'klappenAufMerker',
  X_710_IN_Kipptisch_unten: 'kipptischUnten',
  X_710_IN_Auflagetisch_Grundstellung: 'auflagetischGrundstellung',
  X_710_Merker_Auflagetisch_vor: 'auflagetischVorMerker',
  X_710_Merker_Klemmung_schliessen: 'klemmungSchliessenMerker',
  GX_210_IN_Spaeneschieber_hinten: 'spaeneschieberHinten',
  GX_210_IN_Spaeneschieber_vorne: 'spaeneschieberVorne',
  X_122_Fraeser_Grundstellung: 'fraeserGrundstellung',
  X_122_OUT_Fraeser_Bereitstellung: 'fraeserBereitstellungOut',
};

/** X1:s SW-gräns plus i mm som standard (NC f1: +14570,1 → V.E 99 = 14570). */
export const X1_SW_PLUS_STANDARD = 14570;

/**
 * Prövar ett tänkt läge mot de 23 boxarna. `lagen` innehåller axellägen i mm/grader
 * (nycklar X1, X2, Y1, Z1, C1, A1, Z2, C2, Y3, Z3) som både är- och börläge, och valfritt
 * pneumatiska flaggor med Weinmanns namn (0/1, t.ex. `X_151_Einheit_ist_nicht_oben: 1`),
 * `VE95` (kollisionsområde omkopplat) och `SW_PLUS_X1` (mm). Flaggor som inte anges får
 * grundläget (GRUNDLAGE_FLAGGOR). Boxar vars axlar saknas i `lagen` prövas inte.
 * Svaret anger första box som slår till, som "#nr instans".
 */
export function kollisionsfri(lagen: Record<string, number>): { ok: boolean; box?: string } {
  const ist: Partial<Record<Boxaxel, number>> = {};
  for (const a of BOXAXLAR) if (typeof lagen[a] === 'number') ist[a] = tiondelar(lagen[a]);
  const flaggor: Kollisionsflaggor = { ...GRUNDLAGE_FLAGGOR };
  for (const [k, f] of Object.entries(FLAGGNYCKLAR)) if (typeof lagen[k] === 'number') flaggor[f] = lagen[k] !== 0;
  const l: Kollisionsingang = {
    ist,
    soll: { ...ist },
    sollueberwachungAus: false,
    kollbereichUmschalten: (lagen.VE95 ?? 0) !== 0,
    swPlusMm: typeof lagen.SW_PLUS_X1 === 'number' ? Math.trunc(lagen.SW_PLUS_X1) : X1_SW_PLUS_STANDARD,
    flaggor,
  };
  const traff = beraknaBoxar(l).find((b) => b.utvarderad && b.kollision);
  return traff ? { ok: false, box: `#${traff.nr} ${traff.instans}` } : { ok: true };
}
