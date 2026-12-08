/**
 * Sågen 20/21 (BE2, Y1/Z1/C1/A1 via vektoraggregatet): snitt i godtyckligt plan, begränsade snitt (`inom`) och fickor
 * med sågklingan i lager (t5frRaum: fickor med lutande golv som ingen fräs når vinkelrätt).
 *
 * Strategi (förenklad t5Sg_3/t5SgFahrpunkte_*):
 *  - Klingans mittplan = snittplanet förskjutet halva kerfen mot spillet (snittytan blir kvar, t5SG_Vektorwerte_3 G41/G42).
 *    Normalen n = ±N med n_z ≥ 0 ger α och γ = A (kinematik.ts sagAxlar).
 *  - En "U"-rörelse: klingan ned bredvid delen, längs snittlinjen genom delen, upp (t5Sg_3 N0542–N0547 "Erst in X/Y
 *    anfahren, vor dem absenken in Z"). Klingcentrum går på en linje parallell med "djuplinjen": för genomgående snitt
 *    delens djupaste kant + överskär (t5SgFahrpunkte_1234 N0035–N0082: 5 mm, 0 när snittet är djupare än 195 mm),
 *    för begränsade snitt en av `inom`-volymens kanter i planet (klingan tangerar kanten, t.ex. innerkanten där två
 *    fogytor möts eller djupet i en kärv). Stående klinga i smal del (≤ SAG_BARA_NEDAT_BREDD) sågar bara nedåt
 *    (dyksnitt, t5Parameter_3 N0026 V.E.P7[16]).
 *  - Varje läge längs banan prövas (2 mm steg): sågdjupet mot ytan där klingan går in enligt WuPWorks sågdjupstabell
 *    (sagdjup.ts, 10 §5.4–§5.6: 201 mm ovanifrån med stående klinga, 161 mm från sidan; från delens ände navet, radie
 *    Ø555/2 − skärdjupet 201), klingan får inte ta material utanför `inom`, sågaggregatets C-axel (vridpunkten Q och pelaren ovanför)
 *    får inte gå in i delen, axelgränser och kollisionsboxar. Klingans svep måste täcka hela snittytan.
 */

import type { Del, Vek3 } from '../del.ts';
import type { Brygga, CamResultat, Komponent, Konvex } from '../komponent.ts';
import { add, dot, mul, sub, unit } from '../processer/vektor.ts';
import { param } from '../../model/parametrar.ts';
import { fmt } from '../instr.ts';
import { verktyg, type Verktyg } from '../maskindata.ts';
import { SAGDJUP_R, maxSagdjup, type Sagdjupsval } from './sagdjup.ts';
import { delTillProgram, programTillDel, riktningDelTillProgram, sagAxlar, type Axelvarden } from './kinematik.ts';
import { Banbyggare, kontrolleraLage } from './bygg.ts';
import { fardFor } from './sagriktning.ts';
import {
  area,
  avstandLada,
  avstandPolygon,
  cylinderILada,
  d2,
  klippAlla,
  konvexHalvplan,
  ladaSnitt,
  maxSkivaPolygon,
  planbas,
  segmentILada,
  till2,
  till3,
  utstrackning,
  type Halvplan,
  type Lada,
  type P2,
  type Planbas,
} from './plangeometri.ts';
import type { Bana } from './banor.ts';

/** Snitt i programramen: planet (R, N mot spillet) och valfri begränsning. */
export interface Snittmal {
  R: Vek3;
  N: Vek3;
  inom?: Konvex;
  kalla: string;
  text: string;
  /** Hållbryggor i snittets botten (kilpar.ts, medBryggor). */
  bryggor?: Brygga[];
  /**
   * Färdriktningen längs snittlinjen i programramen när den är given (MPR:ens t5Sg_3, mpr-las.ts). Annars räknas den
   * som maskinens t5Sg_3 skulle köra snittet (sagriktning.ts fardFor).
   */
  fard?: Vek3;
  /** Delens avskiljande slutkap (t5Sg_3 KP[90] trenn 11), som påverkar färdriktningen (N1326). */
  slutkap?: boolean;
}

/** En planerad sågrörelse i programramen: klingcentrum i ordning, med normalen. */
interface Sagpass {
  v: Verktyg;
  n: Vek3;
  /** Liggande klinga: randriktningen (α obestämd annars). */
  ned: Vek3;
  /** Klingcentrum: anfart (klar av delen), in, genom, ut, (klar). */
  punkter: Vek3[];
  /** Dyksnitt: stående klinga bara nedåt (t5Parameter_3 N0026 P7[16]). */
  nedat: boolean;
  text: string;
  /** Varning till banans text (ett avskiljande snitt med motorn mot delen). */
  varning?: string;
  /** Text per punkt (tom = standardtexten); sätts av hållbryggorna. */
  etiketter?: string[];
  bryggor?: Brygga[];
  /**
   * Fläns, motor eller C-axel går in i råämnets rest bakom delens bakände längs passet: passet går bara efter slutkapet,
   * när X1 har dragit undan resten (Bana.efterSlutkap, sagbanaAv).
   */
  iRest?: boolean;
}

/**
 * |N·x| under detta = längdsnitt parallellt med balken, med verktyg 21 (t5_Sg_pp, Puggiolixkorrigeradxfram.MPR rad 974:
 * y = 105 från x 8 till 258). Ett snett längsgående snitt görs som vanligt sågsnitt t5Sg_3 med verktyg 20 [V: kilens
 * snitt 7,26° mot balken (|N·x| = 0,126) är WZ 20 i Laghemxkilarxpar010bxtes.MPR rad 385 och 013-paret i
 * Laghemxkilarxtest.MPR rad 258/359]. Gränsen 0,01 (≈ 0,6°) är [T]; 20 och 21 är samma klinga (kinematik.ts).
 */
const LANGDSNITT_NX = 0.01;
const KLAR = 20; // klingans avstånd till delen före/efter snittet (mm) [T]
const HUS_MARGINAL = 40; // sågaggregatets C-axelpelare: minsta avstånd till delen [T: aggregatets mått saknas]
const HUS_HOJD = 400; // pelarens höjd över vridpunkten Q som prövas [T]
const PROVSTEG = 2; // mm mellan prövade lägen
const LANGS_X = 0.2; // snittlinjens x-andel över detta: banan stannar inom delens ändar [T]
const AXELSTEG = 10; // axelgränser och kollisionsboxar prövas var 10:e läge (20 mm) och i banans hörn

/**
 * Råämnets rest bakom delens bakände (programramen xr > ANSKARNING + längd) fram till slutkapet: MIN_REST_SAGNING lång
 * [T: resten är minst så lång, 06 §3.5]. Klingan och skivfräsen får skära i den (spill), men inte motor, fläns och hus.
 */
export function restBakom(l: Lada): Lada {
  return { min: [l.max[0], l.min[1], l.min[2]], max: [l.max[0] + param('MIN_REST_SAGNING'), l.max[1], l.max[2]] };
}

/** Delens låda med råämnets rest bakom bakänden (restBakom). */
export function ladaMedRest(l: Lada): Lada {
  return { min: l.min, max: restBakom(l).max };
}

export function ladaFor(del: Del): Lada {
  const a = param('ANSKARNING');
  return { min: [a, 0, 0], max: [a + del.langd, del.bredd, del.hojd] };
}

function cNara(): number {
  return param('GEO_C1_GND');
}

/** Sågens axelvärden för klingcentrum c (programram). */
function sagLage(v: Verktyg, c: Vek3, n: Vek3, ned: Vek3): ReturnType<typeof sagAxlar> {
  return sagAxlar(v, { centrum: c, normal: n, ned, cNara: cNara() });
}

/** Försök med en djuplinje: klingan tangerar linjen w·p = djup (2D i planet) från den tillåtna sidan. */
interface Forsok {
  w: P2;
  djup: number;
  /** Får banan börja/sluta med att klingan är helt utanför delen längs snittlinjen ("U"), eller dyka. */
  dyk: boolean;
}

/**
 * Planera ett snitt. Returnerar sågpass eller den mest upplysande orsaken till att det inte går.
 *
 * Ett begränsat snitt (`inom`: fickans lager, kärvar, säten) vars fläns, motor eller C-axel bara stoppas av råämnets
 * rest bakom delens bakände planeras om utan resten och flaggas (Sagpass.iRest): det görs efter slutkapet med X2,
 * när X1 har dragit undan resten (plan.ts efterBana), som WuPWorks gör bakändens bearbetning efter det avskiljande
 * snittet (KP90 = 11 → KP97 = 1, uterumxtakstolarx2026x10.MPR rad 711 → 812 [V]; 09 §6). Kräver att planeraren kan
 * köra sådana banor (SKIVA_BAKANDE_EFTER_SLUTKAP = 1, fras.ts). Ett genomgående snitt (utan `inom`) flaggas aldrig:
 * det skiljer delen och hör till slutkapen.
 */
export function planeraSnitt(s: Snittmal, del: Del): { ok: true; pass: Sagpass[] } | { ok: false; orsak: string } {
  const r = planeraSnittInre(s, del, false, 0);
  if (r.ok) return r;
  if (r.restFel && s.inom && param('SKIVA_BAKANDE_EFTER_SLUTKAP') >= 1) {
    const r2 = planeraSnittInre(s, del, true, 0);
    if (r2.ok) {
      const lada = ladaFor(del);
      for (const p of r2.pass) if (passIRest(p, lada)) p.iRest = true;
      return r2;
    }
  }
  // Reserven (pass 1): det genomgående snittet när gränserna bara verkar i resten bakom delen – bara för snitt längs
  // balken (|N·x| < RESERV_LANGS_NX), som delar resten på längden men inte skiljer delen från den. Ett snitt tvärs
  // balken (Hexenschnitt vid bakänden) skulle skilja delen och får hellre en annan orientering [V: WBS #7 1-011-3: utan
  // reserven väljer valideringen en orientering med dyksnitt längs spetslinjen; Abnahme WBX Swiss #5 0-012-3 behöver den].
  if (Math.abs(unit(s.N)[0]) >= RESERV_LANGS_NX) return r;
  const r3 = planeraSnittInre(s, del, false, 1);
  return r3.ok ? r3 : r;
}

/** |N·x| under detta: snittplanet går längs balken (inom 30°) och reserven i planeraSnitt får användas [T]. */
const RESERV_LANGS_NX = 0.5;

/** Prövar klingcentrum längs passets punkter (PROVSTEG) mot råämnets rest: fläns/motor eller C-axeln i resten. */
function passIRest(p: Sagpass, lada: Lada): boolean {
  for (let i = 1; i < p.punkter.length; i++) {
    const a = p.punkter[i - 1];
    const b = p.punkter[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / PROVSTEG));
    for (let k = 0; k <= n; k++) if (restFel(add(a, mul(sub(b, a), k / n)), p.n, p.v, lada)) return true;
  }
  return false;
}

/**
 * Fläns/motor (cylinder kring normalen, radien rNav) eller sågaggregatets C-axel (vridpunkten Q och pelaren ovanför) i
 * råämnets rest bakom delen (restBakom) för klingcentrum c (klingans mittplan). Orsaken eller null.
 */
function restFel(c: Vek3, n: Vek3, v: Verktyg, lada: Lada, text = ''): string | null {
  const rest = restBakom(lada);
  const rNav = v.langd - v.skarlangd;
  if (cylinderILada(add(c, mul(n, param('SAG_KERF') / 2)), n, rNav, v.kollLangd, rest)) {
    return `${text}: sågens fläns/motor (Ø${fmt(2 * rNav)}) skulle gå in i råämnets rest bakom delen (slutkapet görs sist)`;
  }
  const H = v.hVersats ?? 0;
  const q = add(c, mul(n, H));
  if (avstandLada(q, rest) < HUS_MARGINAL || segmentILada(q, add(q, [0, 0, HUS_HOJD]), rest, HUS_MARGINAL)) {
    return `${text}: sågaggregatets C-axel skulle gå in i råämnets rest bakom delen (vridpunkten ${fmt(H)} mm från klingan)`;
  }
  return null;
}

/**
 * Hur långt längs balken (+x) klingan, flänsen/motorn och C-axeln (HUS_MARGINAL) når bortom vridpunkten Q för normalen
 * n. Sågen står still i maskinens X och resten också efter slutkapet; bara delen flyttas (X2). Avståndet till resten
 * beror därför bara på detta mått, inte på var på delen passet ligger.
 */
function rackviddBortomQ(n: Vek3, v: Verktyg): number {
  const R = param('GEO_SAG_RADIE');
  const H = v.hVersats ?? 0;
  const tvars = Math.sqrt(Math.max(0, 1 - n[0] * n[0]));
  const klinga = -H * n[0] + R * tvars;
  const m0 = (param('SAG_KERF') / 2 - H) * n[0];
  const motor = Math.max(m0, m0 + n[0] * v.kollLangd) + (v.langd - v.skarlangd) * tvars;
  return Math.max(klinga, motor, HUS_MARGINAL);
}

function planeraSnittInre(s: Snittmal, del: Del, utanRest: boolean, pass: 0 | 1): { ok: true; pass: Sagpass[] } | { ok: false; orsak: string; restFel: boolean } {
  const R = param('GEO_SAG_RADIE');
  const kerf = param('SAG_KERF');
  const lada = ladaFor(del);
  const N = unit(s.N);
  const v = verktyg(Math.abs(N[0]) < LANGDSNITT_NX ? 21 : 20);
  // Flänsens/motorns radie kring klingans centrum: verktygslängden (WuPWorks radie 275) minus skärdjupet 201 = 74 =
  // sågdjupstabellens A(90°), som redan har 2 mm marginal (10 §5.4) – inte den fysiska radien 277,5 − 201 = 76,5, med
  // vilken en 200 mm hög del inte gick att kapa ovanifrån [V: Funktion_X_038_X #0, 201 − 200 = 1 mm marginal].
  const rNav = v.langd - v.skarlangd;
  const H = v.hVersats ?? 0;
  // 2D-analysen görs i snittytans plan (R); klingans mittplan ligger kerf/2 mot spillet och bortre ytan kerf.
  const orsaker: string[] = [];
  /** Stoppades något läge av råämnets rest (provaLage)? Då prövar planeraSnitt utan resten (efter slutkapet). */
  const restTraff = { v: false };
  // N = normalen mot spillet: n = N lägger motorn (vridpunkten, Q = centrum + H·n) på spillets sida. För stående klinga
  // prövas n = −N (motorn mot delen) bara som reserv; vid ett genomgående snitt flaggas den (banans text).
  const normaler: Vek3[] = Math.abs(N[2]) < 1e-6 ? [[N[0], N[1], 0], [-N[0], -N[1], 0]] : [N[2] > 0 ? N : mul(N, -1)];
  // Pass 0: gränserna som verkar i delen eller i råämnets rest bakom den (genomgående snitt bara när ingen gräns verkar
  // någonstans). Pass 1 (planeraSnitt, sist): reserven, det genomgående snittet när gränserna bara verkar i resten.
  for (const [ni, n] of normaler.entries()) {
    // e1 vågrätt i planet om möjligt (snittlinjen för stående klinga), e2 = n × e1.
    const bas = planbas(s.R, n, Math.abs(n[2]) > 1 - 1e-9 ? [1, 0, 0] : [-n[1], n[0], 0]);
    const basF: Planbas = { ...bas, o: add(s.R, mul(N, kerf)) };
    const B2 = ladaSnitt(lada, bas);
    const B2F = ladaSnitt(lada, basF);
    if (B2.length < 3 || Math.abs(area(B2)) < 1) return { ok: false, orsak: `${s.text}: snittplanet skär inte delen`, restFel: false };
    const I2: Halvplan[] = [];
    const I2F: Halvplan[] = [];
    if (s.inom) {
      const hp = konvexHalvplan(s.inom, bas);
      if (!hp) return { ok: false, orsak: `${s.text}: inom-volymen missar snittplanet`, restFel: false };
      I2.push(...hp);
      I2F.push(...(konvexHalvplan(s.inom, basF) ?? []));
    }
    // Ytan som klingan ska täcka: snittytan inom gränserna – också kerfens bortre ytas gränser (samma 2D-koordinater):
    // en gräns som inte står vinkelrätt mot snittet lämnar en kil ≤ kerf·tan(vinkeln) som klingan inte når utan att den
    // bortre ytan går förbi gränsen (en sågtand längs väggen, inom facits tolerans och hörntolerans).
    const K = klippAlla(B2, [...I2, ...I2F]);
    if (K.length < 3 || Math.abs(area(K)) < 1) return { ok: false, orsak: `${s.text}: inget att såga (snittytan ligger utanför delen eller inom-volymen)`, restFel: false };
    // Aktiva gränser prövas också mot råämnets tvärsnitt bakom delens bakände (restBakom): en gräns som bara begränsar
    // snittet där (t.ex. spetslinjen för ett Hexenschnitts yta vid bakänden) gjorde annars snittet genomgående, och
    // klingan skilde delen från resten mitt i bearbetningen [V: 2009_06_03_Abnahme_WBS #7, 1-011-3 yta 1: biten lossnade
    // utan gripare, X1 flyttade bara resten – överskär 158 760 mm³, längd −23,5; A2:s spår arbete/a2-diag/spar-x1.ts].
    // De gränserna prövas först (pass 0, även utan resten); det genomgående snittet (gränser bara i delens låda) är
    // reserv (pass 1) för snitt längs balken som inte går med djuplinjen [V: Abnahme WBX Swiss #5, 0-012-3 yta 1 med en
    // 1 930 mm lång snittyta: "klingan når inte hela" utan reserven].
    const aktivaDel = I2.filter((hp) => B2.some((p) => d2(hp.g, p) > hp.h + 0.01));
    const B2R = s.inom ? ladaSnitt(ladaMedRest(lada), bas) : B2;
    const aktiva = I2.filter((hp) => B2R.some((p) => d2(hp.g, p) > hp.h + 0.01));
    if (pass === 1 && !(aktivaDel.length === 0 && aktiva.length > 0)) continue;
    const forsok: Forsok[] = [];
    for (const hp of pass === 0 ? aktiva : []) {
      const gl = Math.hypot(hp.g[0], hp.g[1]);
      // Kerfens bortre yta (I2F: samma plan, samma ordning, samma g) får inte heller gå förbi gränsen. Står gränsplanet
      // inte vinkelrätt mot snittet ligger den bortre ytans gräns kerf·(N_gräns·N) närmare: tangera den strängaste
      // [V: Funktion_X_038_X 4-038-2 med lodräta väggar mot ett golv som lutar 7°: annars "utanför (inom)" i varje lager].
      const hF = I2F[I2.indexOf(hp)]?.h ?? hp.h;
      forsok.push({ w: [hp.g[0] / gl, hp.g[1] / gl], djup: Math.min(hp.h, hF) / gl - 0.05, dyk: true });
    }
    if (pass === 0 ? aktiva.length === 0 : aktivaDel.length === 0) {
      // Genomgående: djupriktningen = nedåt i planet (stående/lutande klinga), annars de fyra vågräta.
      const ned3 = sub([0, 0, -1], mul(n, -n[2]));
      const kand: Vek3[] = Math.hypot(ned3[0], ned3[1], ned3[2]) > 1e-6 ? [unit(ned3)] : [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
      for (const k3 of kand) {
        const w2 = unit2([dot(k3, bas.e1), dot(k3, bas.e2)]);
        const [lo, hi] = utstrackning(B2, w2);
        const over = Math.max(0, Math.min(5, v.skarlangd - (hi - lo) - 1));
        // Överskäret gäller NC:ns randpunkt P (verktygslängden L = 275 från klingans centrum, kinematik.ts); den fysiska
        // klingan (radie 277,5) når R − L = 2,5 mm längre. Utan det tangerade klingan undersidan exakt när överskäret
        // är 0 (delar högre än 195 mm) och tvillingen delade aldrig biten [V: Funktion_X_038_X #0, 1000 × 100 × 200:
        // start- och slutkap blev insågningar, X2 fick axelfel i t5Sg_3 N0582].
        forsok.push({ w: w2, djup: hi + over + Math.max(0, R - v.langd), dyk: false });
      }
    }
    for (const f of forsok) {
      const data: Passdata = { v, n, bas, mitt: mul(N, kerf / 2), B2, I2, B2F, I2F, K, R, rNav, H, lada, del, text: s.text, utanRest, restTraff, bryggor: s.bryggor, fard: s.fard, slutkap: s.slutkap };
      // Som maskinens t5Sg_3 (sagriktning.ts); går det inte åt det hållet i vår modell prövas det andra, med varning.
      const rikt = maskinensRiktning(f, data);
      let r = provaPass(f, data, rikt === -1 ? -1 : 1);
      let omvand = false;
      if (!r.ok && rikt !== 0) {
        const o = provaPass(f, data, rikt === -1 ? 1 : -1);
        if (o.ok) {
          r = o;
          omvand = true;
        }
      }
      if (r.ok) {
        const varn: string[] = [];
        if (ni === 1 && !s.inom && orsaker.length) varn.push(`motorn mot delen (n = −N) eftersom ${orsaker[0].replace(`${s.text}: `, '')}`);
        if (omvand) varn.push('sågar åt motsatt håll mot maskinens t5Sg_3 (åt maskinens håll gick det inte i simuleringen)');
        if (varn.length) r.pass.varning = varn.join('; ');
        return { ok: true, pass: [r.pass] };
      }
      orsaker.push(r.orsak);
    }
  }
  return { ok: false, orsak: orsaker.sort((a, b) => prioritet(b) - prioritet(a))[0] ?? `${s.text}: kan inte sågas`, restFel: restTraff.v };
}

/** Täcknings- och räckviddsfel är mest upplysande för operatören. */
function prioritet(o: string): number {
  return o.includes('når inte') ? 3 : o.includes('utanför') ? 2 : o.includes('axelgräns') || o.includes('kollisionsbox') ? 1 : 0;
}

const unit2 = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]);
  return [a[0] / l, a[1] / l];
};

interface Passdata {
  v: Verktyg;
  n: Vek3;
  bas: Planbas;
  /** Snittytans plan (2D-analysen) och förskjutningen till klingans mittplan. */
  mitt: Vek3;
  B2: P2[];
  I2: Halvplan[];
  /** Kerfens bortre yta: delens snitt och inom-kanterna där. */
  B2F: P2[];
  I2F: Halvplan[];
  K: P2[];
  R: number;
  rNav: number;
  H: number;
  lada: Lada;
  del: Del;
  text: string;
  /** Råämnets rest bakom delen räknas inte som hinder (passet görs efter slutkapet, planeraSnitt). */
  utanRest: boolean;
  /** Sätts när ett läge stoppas av resten. */
  restTraff: { v: boolean };
  bryggor?: Brygga[];
  fard?: Vek3;
  slutkap?: boolean;
}

function provaBana(punkter: P2[], fel: (p: P2, axlar: boolean) => string | null): string {
  for (let i = 1; i < punkter.length; i++) {
    const a = punkter[i - 1];
    const b = punkter[i];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nSteg = Math.max(1, Math.ceil(L / PROVSTEG));
    for (let k = 0; k <= nSteg; k++) {
      const e = fel([a[0] + ((b[0] - a[0]) * k) / nSteg, a[1] + ((b[1] - a[1]) * k) / nSteg], k === 0 || k === nSteg || k % AXELSTEG === 0);
      if (e) return e;
    }
  }
  return '';
}

/**
 * Maskinens färdriktning längs snittlinjen (sagriktning.ts) i snittets 2D-ram: +1 när den går mot +t = (−w₁, w₀),
 * −1 mot −t, 0 när den inte är känd (då går banan mot +t som förut).
 */
function maskinensRiktning(f: Forsok, d: Passdata): 1 | -1 | 0 {
  const w = f.w;
  const t: P2 = [-w[1], w[0]];
  let fard = d.fard;
  if (!fard) {
    const [kwLo, kwHi] = utstrackning(d.K, w);
    const [ktLo, ktHi] = utstrackning(d.K, t);
    const p = (ww: number, tau: number): Vek3 => till3([w[0] * ww + t[0] * tau, w[1] * ww + t[1] * tau], d.bas);
    fard = fardFor(till3W(w, d.bas), d.n, p(kwLo, ktLo), p(kwLo, ktHi), p(kwHi, ktLo), p(kwHi, ktHi), d.slutkap === true) ?? undefined;
  }
  if (!fard) return 0;
  const s = dot(till3W(t, d.bas), fard);
  return Math.abs(s) < 1e-6 ? 0 : s > 0 ? 1 : -1;
}

function provaPass(f: Forsok, d: Passdata, riktning: 1 | -1 = 1): { ok: true; pass: Sagpass } | { ok: false; orsak: string } {
  const { R, B2, K, bas, n, v } = d;
  const w = f.w;
  // Banan går mot +t (tauS → tauE): t vänds så att den går som maskinens t5Sg_3 (maskinensRiktning).
  const t: P2 = [-w[1] * riktning, w[0] * riktning];
  const cw = f.djup - R;
  const [kwLo] = utstrackning(K, w);
  if (kwLo < cw - R + 0.3) return { ok: false, orsak: `${d.text}: snittytan är ${fmt(f.djup - kwLo)} mm djup, klingan Ø${fmt(2 * R)} når inte hela` };
  const c = (tau: number, ww = cw): P2 => [w[0] * ww + t[0] * tau, w[1] * ww + t[1] * tau];
  const ned = till3W(w, bas);
  const [btLo, btHi] = utstrackning(B2, t);
  const [ktLo, ktHi] = utstrackning(K, t);
  // Sammanhängande tillåtet τ-intervall runt snittytans mitt.
  const fel = (p: P2, axlar = true): string | null => provaLage(p, d, ned, axlar);
  const mitt = (ktLo + ktHi) / 2;
  const felMitt = fel(c(mitt));
  if (felMitt) return { ok: false, orsak: felMitt };
  // Axelgränser och kollisionsboxar prövas bara var AXELSTEG:e läge (de är dyra). Där sökningen stannar backas den
  // därför tillbaka med full kontroll till det senaste läge som klarar även axlarna – annars kan gränsen hamna upp
  // till 20 mm bortom t.ex. Z1:s mjukvarugräns och hela banan underkännas i slutkontrollen (4-020-3 i en liggande
  // sparre 198×48: klingan ska ned till Z1 166,9 men sökningen stannade först vid Z1 156,1).
  const grans = (rikt: 1 | -1, langst: number): number => {
    let tau = mitt;
    let provadAxlar = mitt;
    let k = 0;
    while (Math.abs(tau - mitt) < langst) {
      const nasta = tau + rikt * PROVSTEG;
      const axlar = ++k % AXELSTEG === 0;
      if (fel(c(nasta), axlar)) break;
      if (axlar) provadAxlar = nasta;
      tau = nasta;
    }
    while (rikt * (tau - provadAxlar) > 1e-9 && fel(c(tau), true)) tau -= rikt * PROVSTEG;
    return tau;
  };
  const tauA = grans(-1, mitt - (btLo - R - KLAR));
  const tauB = grans(1, btHi + R + KLAR - mitt);
  // Täckning: varje punkt i K måste ligga inom R från något centrum c(τ), τ ∈ [tauA, tauB].
  const otackt = tackning(K, w, t, cw, tauA, tauB, R);
  if (otackt) {
    const p3 = programTillDel(till3(otackt, bas), d.del);
    return { ok: false, orsak: `${d.text}: klingan Ø${fmt(2 * R)} når inte (${fmt(p3[0])}, ${fmt(p3[1])}, ${fmt(p3[2])}) – blint hörn eller för djupt` };
  }
  const varianter: P2[][] = [];
  let dyk: P2[] | null = null;
  // Ett genomgående snitt skiljer biten först när hela råämnets tvärsnitt i planet är sågat: bakom delens bakände sitter
  // resten kvar (restBakom), så snittytan där räknas med när dyksnittet prövas [V: Abnahme_WBS #0, 1-010-1 snett mot
  // balken (26°) sågades bara nedåt över delens 85 mm av snittet, resten (råämnet till x + 243) blev kvar och X2 fick
  // axelfel när delen inte var fri]. Klingan får såga i resten (spill).
  // Ett begränsat snitt (inom, även när volymen täcker hela snittytan i delens låda) ska inte gå vidare in i resten: det
  // skiljer inte delen, slutkapet gör det (Abnahmemodel #13: Hexenschnittets yta 2 delade annars hela råämnet).
  const R2 = d.I2.length ? [] : ladaSnitt(ladaMedRest(d.lada), bas);
  const [rtLo, rtHi] = R2.length >= 3 ? utstrackning(R2, t) : [btLo, btHi];
  if (!d.bryggor?.length && !f.dyk && Math.abs(n[2]) < 1e-6 && rtHi - rtLo <= param('SAG_BARA_NEDAT_BREDD')) {
    // Dyksnitt: det grundaste läget där skivan (R − 0,3) når alla hörn i snittytan, 10 mm förlängda längs
    // snittlinjen (fas 1: zc = √(R² − (b/2 + 10)²)). Centrum ww i djupled måste ligga inom w_p ± s_p för varje hörn.
    const tau = (rtLo + rtHi) / 2;
    let lo = Number.NEGATIVE_INFINITY;
    let hi = Number.POSITIVE_INFINITY;
    for (const p of R2.length >= 3 ? R2 : B2) {
      const dt = Math.abs(d2(t, p) - tau) + 10;
      const s2v = (R - 0.3) ** 2 - dt * dt;
      if (s2v < 0) {
        lo = Number.POSITIVE_INFINITY;
        break;
      }
      lo = Math.max(lo, d2(w, p) - Math.sqrt(s2v));
      hi = Math.min(hi, d2(w, p) + Math.sqrt(s2v));
    }
    if (lo <= hi) {
      dyk = [c(tau, lo - klarW(c(tau, lo), w, d)), c(tau, lo)];
      varianter.push(dyk);
    }
  }
  // Snittlinje längs eller snett mot balken genom båda ändarna (t.ex. 013 genom hela delen): råämnet fortsätter förbi
  // delens ändar, så klingan går inte förbi dem
  // utan dyker vid ena änden och lämnar vid den andra, som t5Sg_3 (KP-punkterna från delens ände till dess början,
  // Laghemxkilarxtest.MPR rad 258/359). Över- och undersidan av klingan når förbi ändarna bara med kordan.
  const t3 = till3W(t, bas);
  const bx = B2.map((p) => till3(p, bas)[0]);
  const genomBadaAndar = Math.min(...bx) <= d.lada.min[0] + 0.5 && Math.max(...bx) >= d.lada.max[0] - 0.5;
  if (Math.abs(t3[0]) > LANGS_X && genomBadaAndar) {
    const a = Math.max(tauA, btLo);
    const e = Math.min(tauB, btHi);
    if (e > a) varianter.push([c(a, cw - klarW(c(a), w, d)), c(a), c(e), c(e, cw - klarW(c(e), w, d))]);
  }
  const tauS = Math.max(tauA, btLo - R - KLAR);
  const tauE = Math.min(tauB, btHi + R + KLAR);
  // Ett genomgående snitt vars linje har en X-andel skiljer biten först när klingan passerat hela snittytan. Det som
  // återstår av "U":et därefter flyttar bara det X1 håller – en lös del (slutkap med X1 ensam) står still medan
  // klingan går vidare i Y, och sågar i den (Leistungstest_C 5100 #10: 1-010-4 med 732 mm X-väg, överskär 154 cm³).
  // Banan slutar därför där klingans mittplan genom råämnet är täckt (+ 0,5 mm) och klingan lämnar snittet i sitt eget
  // plan (−w) [T: en kvarvarande X-rörelse på 0,5 mm skaver ≈ 0,2 mm; planen bör låta X2 spänna med, se rapporten].
  if (!f.dyk && Math.abs(t3[0]) > 0.05) {
    // Klingans mittplan genom råämnet (lådan förlängd längs balken): där delar tvillingen biten, även bortom delens ände.
    const ladaX: Lada = { min: [d.lada.min[0] - 2000, d.lada.min[1], d.lada.min[2]], max: [d.lada.max[0] + 2000, d.lada.max[1], d.lada.max[2]] };
    const mittyta = ladaSnitt(ladaX, { ...bas, o: add(bas.o, d.mitt) });
    const kort = mittyta.length >= 3 ? Math.min(tauE, tackningSlut(mittyta, w, t, cw, R) + 0.5) : tauE;
    if (kort > tauS + 1 && kort < tauE - 1) {
      // Ut ur snittet i klingans plan utan X-rörelse (v = n × x̂, uppåt): en lös del följer inte X, så en utfart med
      // X-andel (−w för lutande klinga) skulle gå ut ur planet och såga i den (2010_04_19 #8, 1-010-2 med A 45°).
      let v: Vek3 = [0, n[2], -n[1]];
      const lv = Math.hypot(v[1], v[2]);
      if (lv > 1e-6) {
        v = mul(v, (v[2] < 0 ? -1 : 1) / lv);
        const v2: P2 = [dot(v, bas.e1), dot(v, bas.e2)];
        const ut = c(kort);
        let lam = 0;
        while (lam < 3000 && !skivaKlar(add(till3([ut[0] + v2[0] * lam, ut[1] + v2[1] * lam], bas), d.mitt), d.n, d.R, d.lada)) lam += 5;
        varianter.push([c(tauS, cw - klarW(c(tauS), w, d)), c(tauS), ut, [ut[0] + v2[0] * lam, ut[1] + v2[1] * lam]]);
      }
    }
  }
  varianter.push([c(tauS, cw - klarW(c(tauS), w, d)), c(tauS), c(tauE), c(tauE, cw - klarW(c(tauE), w, d))]);
  // Pröva hela banan, även anfart och utfart.
  let punkter: P2[] | null = null;
  let etiketter: string[] | undefined;
  let bryggor: Brygga[] | undefined;
  let felBana = '';
  for (const variant of varianter) {
    const mb = d.bryggor?.length ? medBryggor(variant, d.bryggor, f, d) : undefined;
    if (typeof mb === 'string') {
      felBana = `${d.text}: ${mb}`;
      continue;
    }
    const prov = mb?.punkter ?? variant;
    felBana = provaBana(prov, fel);
    if (felBana) continue;
    punkter = prov;
    etiketter = mb?.etiketter;
    bryggor = mb?.bryggor;
    break;
  }
  if (!punkter) return { ok: false, orsak: felBana };
  return {
    ok: true,
    pass: { v, n, ned, punkter: punkter.map((p) => add(till3(p, bas), d.mitt)), nedat: punkter === dyk, text: d.text, etiketter, bryggor },
  };
}

/**
 * Hållbryggor (Snittmal.bryggor, kilpar.ts): klingan lyfts lodrätt i sitt plan så att bryggans höjd blir kvar i snittets
 * botten och sänks igen efter bryggan, som t5_Sg_pp:s "Stege". På fullt djup når klingan ±hc runt centrum i bryggans
 * höjd (halva kordan där, längre än i botten eftersom klingan är rund), så centrum står lyft från bryggans början − hc
 * till dess slut + hc: bryggan får full höjd över sin längd och blir längre i botten. Lyftet = överskäret + höjden.
 * Bryggorna läggs i passets längsta sträcka på fullt djup; delens x längs den räknas om till τ (linjärt).
 */
function medBryggor(punkter: P2[], bryggor: Brygga[], f: Forsok, d: Passdata): { punkter: P2[]; etiketter: string[]; bryggor: Brygga[] } | string {
  const { R, bas } = d;
  const w = f.w;
  const t: P2 = [-w[1], w[0]];
  const cw = f.djup - R;
  const c = (tau: number, ww = cw): P2 => [w[0] * ww + t[0] * tau, w[1] * ww + t[1] * tau];
  const [, botten] = utstrackning(d.B2, w);
  const over = f.djup - botten;
  if (over <= 0) return 'hållbryggor kräver ett genomgående snitt';
  const hc = (hojd: number): number => Math.sqrt(Math.max(0, R * R - (R - over - hojd) ** 2));
  let bast = -1;
  let langst = 0;
  for (let i = 0; i + 1 < punkter.length; i++) {
    const a = punkter[i];
    const b = punkter[i + 1];
    if (Math.abs(d2(w, a) - cw) > 0.01 || Math.abs(d2(w, b) - cw) > 0.01) continue;
    const l = Math.abs(d2(t, b) - d2(t, a));
    if (l > langst) {
      langst = l;
      bast = i;
    }
  }
  if (bast < 0) return 'inget klingpass på fullt djup att lägga hållbryggorna i';
  const ta = d2(t, punkter[bast]);
  const tb = d2(t, punkter[bast + 1]);
  const xAv = (tau: number): number => programTillDel(add(till3(c(tau), bas), d.mitt), d.del)[0];
  const x0 = xAv(0);
  const k = xAv(1) - x0;
  if (Math.abs(k) < 1e-6) return 'snittlinjen går inte längs delen';
  const rikt = tb > ta ? 1 : -1;
  // Varje brygga behöver sitt lyfta spann (bryggans längd + kordan på var sida). En brygga som inte ryms i passet eller
  // går in i en annans spann hoppas över, från delens början räknat; minst en måste bli kvar.
  const lo = Math.min(ta, tb);
  const hi = Math.max(ta, tb);
  const valda: { b: Brygga; a: number; e: number }[] = [];
  for (const b of [...bryggor].sort((p, q) => p.x - q.x)) {
    const tc = (b.x - x0) / k;
    const halv = b.langd / 2 + hc(b.hojd);
    const a = tc - halv;
    const e = tc + halv;
    if (a < lo + 1 || e > hi - 1 || valda.some((v) => a < v.e + 1 && e > v.a - 1)) continue;
    valda.push({ b, a, e });
  }
  if (!valda.length) return `ingen hållbrygga ryms i klingpasset (${fmt(hi - lo)} mm; varje brygga behöver ${fmt(bryggor[0].langd + 2 * hc(bryggor[0].hojd))} mm)`;
  const spann = valda.map((v) => ({ b: v.b, fore: rikt > 0 ? v.a : v.e, efter: rikt > 0 ? v.e : v.a })).sort((p, q) => rikt * (p.fore - q.fore));
  const nya: P2[] = punkter.slice(0, bast + 1);
  const etiketter: string[] = nya.map(() => '');
  for (const s of spann) {
    const lyft = over + s.b.hojd;
    nya.push(c(s.fore), c(s.fore, cw - lyft), c(s.efter, cw - lyft), c(s.efter));
    etiketter.push(
      'G01 sågning fram till hållbryggan',
      `G01 lyft ${fmt(lyft)} mm: hållbrygga ${fmt(s.b.hojd)} mm hög, ${fmt(s.b.langd)} mm överst och ${fmt(s.b.langd + 2 * (hc(s.b.hojd) - hc(0)))} mm i botten, vid x = ${fmt(s.b.x)}`,
      'G01 lyft över bryggan',
      'G01 ned efter bryggan',
    );
  }
  nya.push(...punkter.slice(bast + 1));
  etiketter.push(...punkter.slice(bast + 1).map(() => ''));
  return { punkter: nya, etiketter, bryggor: spann.map((s) => s.b) };
}

/** Djupriktningen w (2D) som 3D-riktning i planet. */
function till3W(w: P2, bas: Planbas): Vek3 {
  return add(mul(bas.e1, w[0]), mul(bas.e2, w[1]));
}

/** Hur långt mot −w klingan ska dras för att vara fri från delen (ovanför eller vid sidan om). */
function klarW(p: P2, w: P2, d: Passdata): number {
  for (let lam = 0; lam < 3000; lam += 5) {
    const c3 = add(till3([p[0] - w[0] * lam, p[1] - w[1] * lam], d.bas), d.mitt);
    if (skivaKlar(c3, d.n, d.R, d.lada)) return lam;
  }
  return 3000;
}

/** Skivan ligger helt över delen (+ KLAR) eller helt vid sidan om dess fotavtryck. */
function skivaKlar(c: Vek3, n: Vek3, R: number, l: Lada): boolean {
  const sinG = Math.sqrt(Math.max(0, 1 - n[2] * n[2]));
  if (c[2] - R * sinG >= l.max[2] + KLAR) return true;
  const dx = Math.max(l.min[0] - c[0], 0, c[0] - l.max[0]);
  const dy = Math.max(l.min[1] - c[1], 0, c[1] - l.max[1]);
  return Math.hypot(dx, dy) >= R + KLAR;
}

/**
 * Sågdjupet enligt WuPWorks tabell (sagdjup.ts maxSagdjup, kartlaggning/10 §5.4–§5.6) i stället för navradien: klingan
 * får gå in genom en av lådans långa ytor (ovan/under: A-raden, θ = vinkeln mellan klingan och ytan; sidorna: C-raden,
 * θ = klingans C-vridning mot ytan, G_C när lutningen är sned och växellådan – på normalens sida, Q = centrum + H·n –
 * vetter mot virket) om klingans djup vinkelrätt mot ytan, R·sin θ_geo − h, inte överstiger maxdjupet. h = centrums
 * avstånd utanför ytan, R = 275 (WuPWorks radie). Ligger centrum utanför ingen yta med tillräckligt avstånd går
 * snittet inte: växellådan/locket skulle gå in i delen. null = ok.
 */
function sagdjupFel(c: Vek3, n: Vek3, l: Lada): string | null {
  const nh = Math.hypot(n[0], n[1]);
  const gamma = (Math.acos(Math.min(1, Math.abs(n[2]))) * 180) / Math.PI;
  const sned = gamma > 0.1 && gamma < 89.9;
  let basta = Number.NEGATIVE_INFINITY;
  let bastaText = '';
  for (let ax = 1; ax < 3; ax++)
    for (const s of [-1, 1]) {
      const m: Vek3 = [0, 0, 0];
      m[ax] = s;
      const h = s > 0 ? c[ax] - l.max[ax] : l.min[ax] - c[ax];
      if (h <= 0) continue;
      const thetaGeo = (Math.acos(Math.min(1, Math.abs(dot(n, m)))) * 180) / Math.PI;
      let theta = thetaGeo;
      let val: Sagdjupsval = 2;
      if (ax !== 2) {
        theta = nh < 1e-9 ? 90 : (Math.acos(Math.min(1, Math.abs((n[0] * m[0] + n[1] * m[1]) / nh))) * 180) / Math.PI;
        val = sned && dot(n, m) < 0 ? 1 : 0;
      }
      const max = maxSagdjup(val, theta);
      if (max <= 0) continue;
      const djup = SAGDJUP_R * Math.sin((thetaGeo * Math.PI) / 180) - h;
      if (djup <= max + 0.01) return null;
      if (max - djup > basta) {
        basta = max - djup;
        bastaText = `${fmt(djup)} mm djupt från ${ax === 1 ? 'sidan' : s > 0 ? 'ovansidan' : 'undersidan'} men sågdjupstabellen tillåter ${fmt(max)} mm (θ ${fmt(theta)}°, ${['C', 'G_C', 'A'][val]})`;
      }
    }
  return `klingans växellåda/lock skulle gå in i delen – snittet är ${bastaText || 'inte nåbart från någon yta'}`;
}

/** Kontroll av ett klingläge (2D-centrum i planet). Svensk orsak eller null. */
function provaLage(p: P2, d: Passdata, ned: Vek3, axlar = true): string | null {
  const c3 = add(till3(p, d.bas), d.mitt);
  const djup = sagdjupFel(c3, d.n, d.lada);
  if (djup) {
    // Från delens ände (där råämnet i regel fortsätter) gäller navradien som förut [T: tabellens spri 5/6 är inte
    // prövad mot våra ändsnitt; liggande säten vid änden når annars inte ansatsen].
    const vidAnden = c3[0] < d.lada.min[0] || c3[0] > d.lada.max[0];
    const navAvstand = Math.min(avstandPolygon(p, d.B2), d.B2F.length >= 3 ? avstandPolygon(p, d.B2F) : Number.POSITIVE_INFINITY);
    if (!vidAnden || navAvstand < d.rNav - 0.01) return `${d.text}: ${djup}`;
  }
  for (const [B, I] of [[d.B2, d.I2], [d.B2F, d.I2F]] as [P2[], Halvplan[]][]) {
    if (B.length < 3) continue;
    for (const hp of I) if (maxSkivaPolygon(p, d.R, B, hp.g) > hp.h + 0.1) return `${d.text}: klingan skulle såga utanför den tillåtna volymen (inom)`;
  }
  // Fläns och motor: cylinder kring normalen på vridpunktens sida, radien = navets (tvillingens kropp, src/twin/kinematik.ts).
  // Fläns, motor och C-axel får inte heller gå in i råämnets rest bakom delens bakände: den sitter kvar tills slutkapet
  // (planeraren gör slutkapet sist). Klingan själv får såga i resten (spill) [V: test80/testtest2027 STOLPE-FRAM-2 #15,
  // 4-030-4 i bakänden sågad i skikt med klingans centrum bortom änden – tvillingen: "sågens fläns och motor i trä"].
  // Utan resten (d.utanRest) prövas bara delen: passet görs efter slutkapet (planeraSnitt, Sagpass.iRest).
  const motor0 = add(c3, mul(d.n, param('SAG_KERF') / 2));
  if (cylinderILada(motor0, d.n, d.rNav, d.v.kollLangd, d.lada)) return `${d.text}: sågens fläns/motor (Ø${fmt(2 * d.rNav)}) skulle gå in i delen`;
  const q = add(c3, mul(d.n, d.H));
  if (avstandLada(q, d.lada) < HUS_MARGINAL || segmentILada(q, add(q, [0, 0, HUS_HOJD]), d.lada, HUS_MARGINAL)) {
    return `${d.text}: sågaggregatets C-axel skulle gå in i delen (vridpunkten ${fmt(d.H)} mm från klingan)`;
  }
  if (!d.utanRest) {
    const r = restFel(c3, d.n, d.v, d.lada, d.text);
    if (r) {
      d.restTraff.v = true;
      return r;
    }
  }
  if (!axlar) return null;
  const lage = sagLage(d.v, c3, d.n, ned);
  const k = kontrolleraLage(lage.ax);
  return k ? `${d.text}: ${k}` : null;
}

/** Första punkt i K som inte täcks av skivorna c(τ), τ ∈ [tauA, tauB]; null om allt täcks. */
function tackning(K: P2[], w: P2, t: P2, cw: number, tauA: number, tauB: number, R: number): P2 | null {
  const [ulo, uhi] = utstrackning(K, t);
  const [vlo, vhi] = utstrackning(K, w);
  const prov: P2[] = [...K];
  const steg = 2;
  const su = Math.max(steg, (uhi - ulo) / 150);
  const sv = Math.max(steg, (vhi - vlo) / 150);
  for (let a = ulo; a <= uhi + 1e-9; a += su)
    for (let b = vlo; b <= vhi + 1e-9; b += sv) prov.push([t[0] * a + w[0] * b, t[1] * a + w[1] * b]);
  for (let i = 0; i < K.length; i++) {
    const a = K[i];
    const b = K[(i + 1) % K.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let s = 0; s <= L; s += steg) prov.push([a[0] + ((b[0] - a[0]) * s) / L, a[1] + ((b[1] - a[1]) * s) / L]);
  }
  for (const p of prov) {
    if (!iK(p, K)) continue;
    const dw = d2(w, p) - cw;
    if (Math.abs(dw) > R + 0.3) return p;
    const delta = Math.sqrt(Math.max(0, (R + 0.3) ** 2 - dw * dw));
    const pt = d2(t, p);
    if (pt + delta < tauA || pt - delta > tauB) return p;
  }
  return null;
}

/** Minsta τ där skivorna c(τ′), τ′ ≤ τ, har nått varje punkt i K (snittytans sista punkt längs banan). */
function tackningSlut(K: P2[], w: P2, t: P2, cw: number, R: number): number {
  const [ulo, uhi] = utstrackning(K, t);
  const [vlo, vhi] = utstrackning(K, w);
  const prov: P2[] = [...K];
  const su = Math.max(2, (uhi - ulo) / 150);
  const sv = Math.max(2, (vhi - vlo) / 150);
  for (let a = ulo; a <= uhi + 1e-9; a += su) for (let b = vlo; b <= vhi + 1e-9; b += sv) prov.push([t[0] * a + w[0] * b, t[1] * a + w[1] * b]);
  let slut = Number.NEGATIVE_INFINITY;
  for (const p of prov) {
    if (!iK(p, K)) continue;
    const dw = d2(w, p) - cw;
    const delta = Math.sqrt(Math.max(0, R * R - dw * dw));
    slut = Math.max(slut, d2(t, p) - delta);
  }
  return slut;
}

function iK(p: P2, K: P2[]): boolean {
  return avstandPolygon(p, K) === 0 || avstandPolygon(p, K, false) < 1e-6;
}

/**
 * Sågpass → instruktioner (t5Sg_3 / t5SgVEKTOR_3). Alla pass i samma bana, vektoraggregatet ställs vid behov.
 * Går något pass in i råämnets rest (Sagpass.iRest) flaggas hela banan efterSlutkap (planeraren kör den efter
 * slutkapet med X2, plan.ts efterBana). efterSlutkapFri räknas så att planerarens krav på undandragen rest blir exakt:
 * sågen och resten står still i X, så klingan, flänsen/motorn och C-axeln når rackviddBortomQ bortom vridpunkten var
 * delen än står; planeraren räknar med delen i banans läge xrMin (plan.ts aggBehov), alltså
 * efterSlutkapFri = max räckvidd + xrMin − bakänden.
 */
export function sagbanaAv(pass: Sagpass[], text: string, del?: Del): Bana {
  const b = new Banbyggare();
  const zSaker = param('GEO_SAKER_Z1');
  let aNu: number | null = null;
  const v = pass[0].v;
  for (const p of pass) {
    const lagen = p.punkter.map((c) => sagLage(p.v, c, p.n, p.ned));
    const a = lagen[0].ax.A1!;
    b.g0({ Z1: zSaker }, undefined, 't5Sg_3 N1991 / t5Parameter_3 N0164', 'Z1 upp till V.S.Z1_GND');
    if (aNu === null || Math.abs(aNu - a) > 1e-6) {
      b.ins({ typ: 'vektor', a: Math.round(a * 1000) / 1000, kalla: 't5Sg_3 N0398–N0410 → t5SgVEKTOR_3', text: `Vektoraggregatet till A = ${fmt(a)}°` });
      aNu = a;
    }
    const f = p.v.maxMatning;
    const forsta = lagen[0];
    b.g0({ Y1: forsta.ax.Y1, C1: forsta.ax.C1 }, forsta.xrRef, 't5Sg_3 N0209', `G00 X Y C=V.P.ALPHA M353: anfart (${p.text}, α ${fmt(forsta.alfa)}°, γ ${fmt(forsta.gamma)}°)`, [353]);
    b.g0({ Z1: forsta.ax.Z1 } as Axelvarden, undefined, 't5Sg_3 N0542–N0543', 'Z1 ned till anfartshöjden (klingan fri från delen)');
    for (let i = 1; i < lagen.length; i++) {
      const l = lagen[i];
      const text = p.etiketter?.[i] || (i === 1 ? 'G01 in till snittet' : i === lagen.length - 1 ? 'G01 ut ur delen (Abfahrpunkt)' : 'G01 sågning');
      b.g1({ Y1: l.ax.Y1, Z1: l.ax.Z1 }, l.xrRef, f, i === lagen.length - 1 ? 't5Sg_3 N0598' : 't5Sg_3 N0547/N0597', text);
    }
    b.g0({ Z1: zSaker }, undefined, 't5Sg_3 N1991 / t5Parameter_3 N0164', 'Z1 upp till V.S.Z1_GND');
  }
  const bana = b.bana(v, 'sag', text);
  const bryggor = pass.flatMap((p) => p.bryggor ?? []);
  if (bryggor.length) {
    bana.bryggor = bryggor;
    bana.text += ` · ${bryggor.length} hållbryggor`;
  }
  if (del && pass.some((p) => p.iRest)) {
    const rackvidd = Math.max(...pass.map((p) => rackviddBortomQ(p.n, p.v)));
    const fri = Math.max(0, rackvidd + bana.xrMin - ladaFor(del).max[0]);
    bana.efterSlutkap = true;
    bana.efterSlutkapFri = Math.round(fri * 10) / 10;
    bana.text += ` (efter slutkapet: sågens fläns/motor eller C-axel skulle annars gå in i råämnets rest; klingan når ${fmt(rackvidd)} mm bortom vridpunkten)`;
  }
  return bana;
}

/** Banans text: verktyg, C1 och A1 som axelvärden, dyksnitt. */
export function sagtext(p: Sagpass, prefix: string, begransat = false): { text: string; c: number; a: number } {
  const l = sagLage(p.v, p.punkter[0], p.n, p.ned);
  const c = l.ax.C1!;
  const a = l.ax.A1!;
  return { text: `${prefix}: såg ${p.v.nr}, C ${fmt(c)}°, A ${fmt(a)}°${p.nedat ? ', bara nedåt' : ''}${begransat ? ', begränsat (inom)' : ''}${p.varning ? ` – VARNING: ${p.varning}` : ''}`, c, a };
}

/** Snittkomponenten (redan i programramen). */
export function sagaSnitt(s: Snittmal, del: Del): CamResultat<Bana> {
  const r = planeraSnitt(s, del);
  if (!r.ok) return r;
  return { ok: true, banor: [sagbanaAv(r.pass, sagtext(r.pass[0], s.text, s.inom !== undefined).text, del)] };
}

/**
 * Ficka med sågklingan (t5frRaum): lager parallella med golvet, kerfen tjocka, från golvet upp till ytan. Varje lager
 * är ett snitt begränsat av fickans väggar (de stängda kanterna). Öar stöds inte.
 */
export function sagaFicka(k: Extract<Komponent, { typ: 'ficka' }>, prog: { golvR: Vek3; golvN: Vek3; kontur: Vek3[] }, del: Del, text: string): CamResultat<Bana> {
  if (k.oar && k.oar.length) return { ok: false, orsak: `${text}: ficka med ö och lutande golv – sågklingan kan inte lämna ön` };
  const kerf = param('SAG_KERF');
  const N = unit(prog.golvN);
  const tanV = Math.tan(((k.vaggVinkel ?? 0) * Math.PI) / 180);
  const n = prog.kontur.length;
  // Medurs/moturs: väggarnas utåtnormal i golvplanet.
  const tp = prog.kontur.reduce<Vek3>((s, p) => add(s, mul(p, 1 / n)), [0, 0, 0]);
  const vaggar: Konvex = { plan: [] };
  for (let i = 0; i < n; i++) {
    if (k.oppen[i]) continue;
    // Väggens verkliga plan när det finns (komponent.ts vaggplan): lodräta väggar mot ett lutande golv. Annars ett plan
    // vinkelrätt mot golvet genom kanten, som sågade förbi väggen kerf·tan(vinkeln) mer för varje lager [V: Funktion_X_038_X
    // 4-038-2, golvet 7° mot väggen x = 100: lager 12 nådde x = 102,4, tvillingen 24 060 mm³ överskär].
    const exakt = k.vaggplan?.[i];
    if (exakt) {
      vaggar.plan.push({ R: delTillProgram(exakt.R, del), N: unit(riktningDelTillProgram(exakt.N, del)) });
      continue;
    }
    const a = prog.kontur[i];
    const b = prog.kontur[(i + 1) % n];
    const kant = unit(sub(b, a));
    let m = unit([kant[1] * N[2] - kant[2] * N[1], kant[2] * N[0] - kant[0] * N[2], kant[0] * N[1] - kant[1] * N[0]]);
    if (dot(m, sub(tp, a)) > 0) m = mul(m, -1);
    vaggar.plan.push({ R: a, N: unit(add(m, mul(N, tanV))) });
  }
  const lager = Math.max(1, Math.ceil(k.djup / kerf));
  const pass: Sagpass[] = [];
  for (let i = 0; i < lager; i++) {
    const R = add(prog.golvR, mul(N, i * kerf));
    const r = planeraSnitt({ R, N, inom: vaggar.plan.length ? vaggar : undefined, kalla: k.kalla, text: `${text} lager ${i + 1}/${lager}` }, del);
    if (!r.ok) return r;
    pass.push(...r.pass);
  }
  return { ok: true, banor: [sagbanaAv(pass, `${text}: ficka med sågklingan, ${lager} lager à ${fmt(kerf)} mm (t5frRaum)`, del)] };
}
