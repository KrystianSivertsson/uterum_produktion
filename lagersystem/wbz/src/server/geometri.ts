/**
 * Linjens geometri för gränssnittets linjevy – formen på `Struktur.geometri`.
 *
 * Tvillingen (src/twin/geometri.ts) fyller `Struktur.geometri` med ett objekt av
 * den här formen. Gränssnittet tål att fält saknas: allt som inte anges tas ur
 * STANDARDGEOMETRI nedan (rimliga mått för WBZ160/13, ca 30,6 m linje), och
 * attrappen använder STANDARDGEOMETRI rakt av.
 *
 * Koordinater i mm:
 *   u – längs linjen i flödesriktningen (0 = början av 618/610, ökar mot 710)
 *   v – tvärs linjen (0 = anslaget/linjens mitt, positivt mot 618-/710-bordens bortre kant)
 *   w – höjd över golvet
 *
 * Balk (src/core/delar.ts): `u` är balkens början, änden som går först in i maskinen.
 * Med `balkUtstrackning: 'bakat'` (standard) upptar balken [u − langd, u].
 */

export type StationTyp =
  | 'bord'
  | 'rullbana'
  | 'spanning'
  | 'sag'
  | 'spindel'
  | 'underflur'
  | 'vaxlare'
  | 'markning'
  | 'band'
  | 'ovrigt';

export interface StationGeo {
  /** Weinmanns modul ('618', '610', '210', '131', '111', '122', '710' …). Flera poster får ha samma id. */
  id: string;
  namn?: string;
  typ?: StationTyp;
  u0: number;
  u1: number;
  v0?: number;
  v1?: number;
  w0?: number;
  w1?: number;
  /** Axlar som hör till stationen (visas i stationspanelen). */
  axlar?: string[];
  /** Extra I/O-moduler / larm-MU som hör till stationen utöver id. */
  moduler?: string[];
  /** Verktygets läge längs linjen (sågklingans plan, spindelns axel); annars stationens mitt. */
  verktygU?: number;
}

/** Hur Balk.v ritas för en plats: v_ritad = noll + skala · v. Med `flagga` tolkas 0 < v ≤ 1 som "utskjuten" → flagga mm. */
export interface BalkTvar {
  noll: number;
  skala: number;
  flagga?: number;
}

export interface AxelGeo {
  /** Vilken koordinat axeln flyttar: u, v, w – eller rot (grader). */
  led: 'u' | 'v' | 'w' | 'rot';
  /** Linjekoordinat (mm) där axeln står när ärvärdet är 0. */
  noll: number;
  /** +1 om axelns plusriktning är koordinatens plusriktning, annars −1. */
  tecken: number;
}

export interface GivareGeo {
  /** Signalnamn ur I/O-listan; lyser i vyn när signalen är sann (kräver I/O-prenumeration). */
  signal: string;
  u: number;
  v: number;
  w: number;
  text?: string;
}

export interface LinjeGeometri {
  langd: number;
  /** Rullbanans överkant = balkens underkant på linjen (w, mm). */
  arbetshojd: number;
  /** Var balken ligger i förhållande till Balk.u. */
  balkUtstrackning: 'bakat' | 'framat';
  stationer: StationGeo[];
  axlar: Record<string, AxelGeo>;
  givare: GivareGeo[];
  /** Sågklingans diameter (mm). */
  klinga?: number;
  /** Tvärläge (v) för balkar på 618-bordet när v saknas, och bordets riktning. */
  bord618?: { vRiktning: number };
  bord710?: { vRiktning: number };
  /** Omräkning av Balk.v per plats om tvillingen använder olika nollor (standard: v ritas som det är). */
  balkTvar?: Partial<Record<'bord618' | 'rullbana610' | 'linje' | 'bord710' | 'uttagen', BalkTvar>>;
  /**
   * VALFRITT: linjeläget (u, mm) för mätljustastern B526 = nollan för s i den gemensamma kinematiken
   * (src/job/cam/kinematik.ts: u = uB526 + s). Saknas det räknar 3D-vyn det ur spindelns verktygU − GEO_NP_X.
   */
  uB526?: number;
  /** Varifrån geometrin kom: 'struktur', 'tvilling (omräknad)' eller 'standard'. */
  kalla?: string;
}

export const STANDARDGEOMETRI: LinjeGeometri = {
  langd: 30600,
  arbetshojd: 900,
  balkUtstrackning: 'bakat',
  klinga: 555,
  bord618: { vRiktning: 1 },
  bord710: { vRiktning: 1 },
  stationer: [
    { id: '618', namn: '618 Tvärtransport', typ: 'bord', u0: 200, u1: 13800, v0: 350, v1: 3400, w0: 0, w1: 900 },
    { id: '610', namn: '610 Inmatning X1', typ: 'rullbana', u0: 0, u1: 15000, v0: -200, v1: 200, w0: 0, w1: 900, axlar: ['X1'] },
    { id: '210', namn: '210 Huvudspänning', typ: 'spanning', u0: 15000, u1: 15600, v0: -450, v1: 650, w0: 0, w1: 1500 },
    { id: '151', namn: '151 Märkning', typ: 'markning', u0: 15620, u1: 15760, v0: 700, v1: 900, w0: 1000, w1: 1700 },
    { id: '131', namn: '131 Såg', typ: 'sag', u0: 15780, u1: 16300, v0: -400, v1: 1600, w0: 0, w1: 2400, axlar: ['Y1', 'Z1', 'C1', 'A1'] },
    { id: '122', namn: '122 Underflur', typ: 'underflur', u0: 16320, u1: 16560, v0: -300, v1: 1500, w0: 0, w1: 850, axlar: ['Y3', 'Z3'] },
    { id: '111', namn: '111 Frässpindel', typ: 'spindel', u0: 16580, u1: 17100, v0: -400, v1: 1600, w0: 0, w1: 2400, axlar: ['Y1', 'Z2', 'C2'] },
    { id: '051', namn: '051 Verktygsväxlare', typ: 'vaxlare', u0: 16600, u1: 17080, v0: 1700, v1: 2200, w0: 900, w1: 1900 },
    { id: '710', namn: '710 Utmatning X2', typ: 'rullbana', u0: 17150, u1: 30600, v0: -200, v1: 200, w0: 0, w1: 900, axlar: ['X2'] },
    { id: '710', namn: '710 Avläggningsbord', typ: 'bord', u0: 18000, u1: 30400, v0: 350, v1: 2600, w0: 0, w1: 860 },
    { id: '331', namn: '331 Spånband', typ: 'band', u0: 14800, u1: 17600, v0: -900, v1: -550, w0: 0, w1: 350 },
  ],
  axlar: {
    X1: { led: 'u', noll: 15000, tecken: -1 },
    X2: { led: 'u', noll: 17300, tecken: 1 },
    Y1: { led: 'v', noll: -300, tecken: 1 },
    Z1: { led: 'w', noll: 600, tecken: 1 },
    C1: { led: 'rot', noll: 0, tecken: 1 },
    A1: { led: 'rot', noll: 0, tecken: 1 },
    Z2: { led: 'w', noll: 830, tecken: 1 },
    C2: { led: 'rot', noll: 0, tecken: 1 },
    Y3: { led: 'v', noll: -300, tecken: 1 },
    Z3: { led: 'w', noll: 700, tecken: 1 },
  },
  givare: [
    { signal: 'IX_24V_Z2_610_B523', u: 14400, v: -250, w: 1000, text: 'B523 balkslut' },
    { signal: 'IX_24V_G2_210_B526', u: 15200, v: -250, w: 1000, text: 'B526 balkbörjan' },
    { signal: 'IX_24V_Q2_618_B512', u: 7000, v: 300, w: 950, text: 'B512 plats vid stopp' },
    { signal: 'IX_24V_Y2_710_B553', u: 19000, v: -250, w: 1000, text: 'B553 inget material' },
  ],
};

/** Läs Struktur.geometri tåligt: allt som saknas eller är fel typ tas ur STANDARDGEOMETRI. */
export function lasGeometri(radata: Record<string, unknown> | undefined | null): LinjeGeometri {
  if (radata && !Array.isArray((radata as Partial<LinjeGeometri>).stationer) && ('station618' in radata || 'bearbetning' in radata || 'station710' in radata)) {
    return franTvillingen(radata);
  }
  const g = (radata ?? {}) as Partial<LinjeGeometri>;
  const tal = (x: unknown, std: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : std);
  const stationer = Array.isArray(g.stationer)
    ? g.stationer
        .filter((s): s is StationGeo => !!s && typeof s === 'object' && typeof (s as StationGeo).id === 'string')
        .map((s) => ({ ...s, u0: tal(s.u0, 0), u1: tal(s.u1, tal(s.u0, 0) + 500) }))
    : [];
  const axlar: Record<string, AxelGeo> = { ...STANDARDGEOMETRI.axlar };
  if (g.axlar && typeof g.axlar === 'object') {
    for (const [k, a] of Object.entries(g.axlar)) {
      if (a && typeof a === 'object' && ['u', 'v', 'w', 'rot'].includes((a as AxelGeo).led)) {
        axlar[k] = { led: (a as AxelGeo).led, noll: tal((a as AxelGeo).noll, 0), tecken: tal((a as AxelGeo).tecken, 1) >= 0 ? 1 : -1 };
      }
    }
  }
  return {
    langd: tal(g.langd, STANDARDGEOMETRI.langd),
    arbetshojd: tal(g.arbetshojd, STANDARDGEOMETRI.arbetshojd),
    balkUtstrackning: g.balkUtstrackning === 'framat' ? 'framat' : 'bakat',
    stationer: stationer.length ? stationer : STANDARDGEOMETRI.stationer,
    axlar,
    givare: Array.isArray(g.givare) ? g.givare.filter((x) => x && typeof x.signal === 'string') : STANDARDGEOMETRI.givare,
    klinga: tal(g.klinga, STANDARDGEOMETRI.klinga ?? 555),
    bord618: { vRiktning: tal(g.bord618?.vRiktning, 1) >= 0 ? 1 : -1 },
    bord710: { vRiktning: tal(g.bord710?.vRiktning, 1) >= 0 ? 1 : -1 },
    balkTvar: g.balkTvar && typeof g.balkTvar === 'object' ? g.balkTvar : undefined,
    uB526: typeof g.uB526 === 'number' && Number.isFinite(g.uB526) ? g.uB526 : undefined,
    kalla: radata && Object.keys(radata).length ? 'struktur' : 'standard',
  };
}

/** Balkens tvärläge för ritning (mm, 0 = anslaget/linjen) ur Balk.v och platsen. */
export function balkV(g: LinjeGeometri, plats: string, v: number): number {
  const t = g.balkTvar?.[plats as keyof NonNullable<LinjeGeometri['balkTvar']>];
  if (!t) return v;
  if (t.flagga !== undefined && v > 0 && v <= 1) return t.flagga;
  return t.noll + t.skala * v;
}

/** Talet efter minustecknet i tvillingens formeltext, t.ex. "Z1 − 330" → 330. */
function avdrag(formel: unknown, std: number): number {
  const m = String(formel ?? '').match(/[−-]\s*(\d+(?:[.,]\d+)?)/);
  return m ? Number(m[1].replace(',', '.')) : std;
}

/**
 * Tvillingens geometriRitning() (src/twin/geometri.ts) har en egen form: station618, station610,
 * station210, bearbetning, station710 … Den räknas här om till LinjeGeometri så att linjevyn blir
 * rätt direkt. Tvillingens koordinater: u(B523) = X1; v på 618 med 0 = stopparna och rullbanan på
 * v = −400; z = höjd över bädden (sågens underkant = Z1 − 330, spindelns nos = Z2 − 200).
 */
function franTvillingen(t: Record<string, unknown>): LinjeGeometri {
  const S = STANDARDGEOMETRI;
  const o = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});
  const n = (x: unknown, std: number) => (typeof x === 'number' && Number.isFinite(x) ? x : std);
  const par = (x: unknown, std: [number, number]): [number, number] => (Array.isArray(x) && x.length >= 2 ? [n(x[0], std[0]), n(x[1], std[1])] : std);
  const H = S.arbetshojd;
  const linje = o(t.linje);
  const s618 = o(t.station618);
  const s610 = o(t.station610);
  const s210 = o(t.station210);
  const be = o(t.bearbetning);
  const sag = o(be.sag);
  const spi = o(be.spindel);
  const s710 = o(t.station710);
  const x1 = o(s610.x1);
  const x2 = o(s710.x2);
  const start = n(linje.start, 0);
  const slut = n(linje.slut, S.langd);
  const [u618a, u618b] = par(s618.u, [0, 13750]);
  const djup = n(s618.djupV, 3000);
  const vRull = n(o(o(s618.givare).B513).v, -400);
  const [u210a, u210b] = par(s210.u, [14966, 15366]);
  const uSag = n(sag.u, 15697);
  const uSpi = n(spi.u, 15750);
  const [u710a, u710b] = par(s710.u, [16065, slut]);
  const diameter = n(sag.diameter, S.klinga ?? 555);
  const klo = par(x1.kloRelX1, [20, 820]);
  const underkant = avdrag(sag.underkantZ, 330);
  const nos = avdrag(spi.nosZ, 200);
  const b526 = n(s210.B526, u210a);
  const b512 = o(o(s618.givare).B512);
  const spindelSlut = Math.min(uSpi + 300, u710a - 10);
  return {
    langd: slut - start,
    arbetshojd: H,
    balkUtstrackning: 'bakat',
    klinga: diameter,
    bord618: { vRiktning: 1 },
    bord710: { vRiktning: 1 },
    stationer: [
      { id: '618', namn: '618 Tvärtransport', typ: 'bord', u0: u618a, u1: u618b, v0: -vRull, v1: -vRull + djup, w0: 0, w1: H },
      { id: '610', namn: '610 Inmatning X1', typ: 'rullbana', u0: start, u1: u210a, v0: -200, v1: 200, w0: 0, w1: H, axlar: ['X1'] },
      { id: '210', namn: '210 Huvudspänning', typ: 'spanning', u0: u210a, u1: u210b, v0: -450, v1: 650, w0: 0, w1: H + 600 },
      // Underflurenheten sitter under sågens område (BE2), [T] exakt läge okänt
      { id: '122', namn: '122 Underflur', typ: 'underflur', u0: uSag - 150, u1: uSag + 150, v0: -300, v1: 1500, w0: 0, w1: H - 60, axlar: ['Y3', 'Z3'] },
      { id: '131', namn: '131 Såg', typ: 'sag', u0: uSag - 320, u1: uSag + 20, v0: -400, v1: 1600, w0: 0, w1: H + 1500, axlar: ['Y1', 'Z1', 'C1', 'A1'], verktygU: uSag },
      { id: '111', namn: '111 Frässpindel', typ: 'spindel', u0: uSpi + 20, u1: spindelSlut, v0: -400, v1: 1600, w0: 0, w1: H + 1500, axlar: ['Y1', 'Z2', 'C2'], verktygU: uSpi },
      { id: '051', namn: '051 Verktygsväxlare', typ: 'vaxlare', u0: uSpi + 20, u1: spindelSlut, v0: 1700, v1: 2200, w0: H, w1: H + 1000 },
      { id: '710', namn: '710 Utmatning X2', typ: 'rullbana', u0: u710a, u1: u710b, v0: -200, v1: 200, w0: 0, w1: H, axlar: ['X2'] },
      { id: '710', namn: '710 Avläggningsbord', typ: 'bord', u0: u710a + 800, u1: u710b - 200, v0: 350, v1: 2600, w0: 0, w1: H - 40 },
      { id: '331', namn: '331 Spånband', typ: 'band', u0: u210a - 200, u1: u710a + 1200, v0: -900, v1: -550, w0: 0, w1: 350 },
    ],
    axlar: {
      ...S.axlar,
      // Ritningens X1-gripare = klons mitt (klon sitter X1 + 20 … X1 + 820)
      X1: { led: 'u', noll: (klo[0] + klo[1]) / 2, tecken: 1 },
      X2: { led: 'u', noll: n(x2.refUVidX2Noll, 15635), tecken: 1 },
      // Klingans centrum = underkant + radie, ovanpå bädden (w = H)
      Z1: { led: 'w', noll: H - underkant + diameter / 2, tecken: 1 },
      // Verktygets spets = spindelns nos
      Z2: { led: 'w', noll: H - nos, tecken: 1 },
    },
    givare: [
      { signal: 'IX_24V_G2_210_B526', u: b526, v: -250, w: H + 100, text: 'B526 balkbörjan' },
      { signal: 'IX_24V_Q2_618_B512', u: n(b512.u, 13200), v: n(b512.v, 20) - vRull, w: H + 50, text: 'B512 plats vid stopp' },
    ],
    balkTvar: {
      bord618: { noll: -vRull, skala: 1 },
      rullbana610: { noll: -vRull, skala: 1 },
      linje: { noll: 0, skala: 1 },
      bord710: { noll: 0, skala: 1, flagga: 700 },
    },
    uB526: b526,
    kalla: 'tvilling (omräknad)',
  };
}

/** Linjekoordinat för en axels ärvärde. */
export function axelTillLinje(g: LinjeGeometri, axel: string, ist: number): number {
  const a = g.axlar[axel];
  if (!a) return ist;
  return a.noll + a.tecken * ist;
}

/** Linjekoordinat → axelvärde (inversen av axelTillLinje). */
export function linjeTillAxel(g: LinjeGeometri, axel: string, koordinat: number): number {
  const a = g.axlar[axel];
  if (!a) return koordinat;
  return (koordinat - a.noll) * a.tecken;
}
