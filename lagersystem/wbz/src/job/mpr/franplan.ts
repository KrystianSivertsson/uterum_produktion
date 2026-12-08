/**
 * Vår plan → MPR-anrop (kartlaggning/11-mpr-format.md §7). Råämnen med delar (nastning.ts) planeras med plan.ts
 * (ordningen, vändningen, vilka bearbetningar som görs); varje bearbetning delas i komponenter (processer/) och CAM
 * (cam/) väljer verktyg per komponent. Här blir varje komponent ett anrop av samma makro som WuPWorks använder för
 * motsvarande bearbetning, med V.E.KP[n] enligt ML4-komponenterna (MK\control\M1-C1\Data\cnc\ml4\*.mpr, §5):
 *
 *   snitt (såg 20, lodrätt plan)            → t5Sg_3   (sg5_3.mpr: px1…pz4, alp, gam, ia, spri, trenn, quad_l …)
 *   ficka (axelparallell rektangel)          → t5FrTa   (fr_ta5_3.mpr: xm, ym, Z1, t, i, r, l, b, alp, tfschn …)
 *   borr (110–113 ovanifrån, 202 från sidan,
 *         cirkelfräsning med 104/105/106/65)  → t5FrTa   (som WuPWorks: KP[32] negativt djup, i = 211, l = b = 2r)
 *   markering (31/32/34)                     → t5Mpl_3  (mpl5_3.mpr: xa…ze, i = 1122, spri)
 *   vändning                                 → t5Uk_3   (UK5_3.mpr: UK_W, ANSCHN)
 *   råämne / del                             → t5Ef_3, t5Rt_3, .32drive_savepos + t5Ls_3, Einst5_3/abtr5_3
 *   ficka med lodrätt golv vridet kring Z,
 *     genom hela höjden, slutna väggar       → t5Rbe2 + t5FrTa/21 (rbe2_5_3.mpr + sågfickan i rummet, §5.6)
 *   längdsnitt med klinga 21, lodrätt och
 *     genom hela höjden                      → t5_Sg_pp (sg_pp5_3.mpr, §5.7)
 *
 * Allt annat ger ett fel med orsak (lutande sågsnitt, fickor som inte är rektanglar i en av balkens sidor, övriga
 * RBE-mönster, flänslös klinga, laxstjärt 107/206/108, KN-text …): skrivaren gissar aldrig. Fälten WuPWorks räknar
 * ur sin egen strategi och som vår plan inte har (nästa råämne KP[84], spännkvadern KP[65] för grupper) skrivs med
 * de värden WuPWorks själv använder när funktionen inte används (§7.3); jämförelsen (scripts/mpr-jamfor.ts) visar dem.
 */

import { param } from '../../model/parametrar.ts';
import type { Del, Vek3 } from '../del.ts';
import type { Brygga, Komponent, Konvex } from '../komponent.ts';
import { verktyg } from '../maskindata.ts';
import { planeraRamne, type PlanDel, type Stegplan } from '../plan.ts';
import { processgeometri } from '../processer/index.ts';
import { camKomponent } from '../cam/index.ts';
import type { Bana } from '../cam/banor.ts';
import { delTillProgram, riktningDelTillProgram } from '../cam/kinematik.ts';
import { klippAlla, konvexHalvplan, ladaHalvplan, planbas, till3, type P2 } from '../cam/plangeometri.ts';
import { vandningFor } from '../validera.ts';
import { tal2, type MprUtAnrop, type MprUtKp, type MprUtProgram } from './skriv.ts';

/** UPG-versionerna som WuPWorks 4.10 skriver i Einst5_3 sedan 2024 [V: alla MPR efter 2026-06]. */
export const UPG_VERSION_WBX = 20240201;
export const UPG_VERSION_WBZ150 = 20220929;
/** Materialindex i (KP[33] för t5Ef_3/t5Rt_3/t5Ls_3/t5Uk_3): WuPWorks nummer per tvärsnitt; 0 = inget (§7.3). */
export const MATERIAL_INDEX = 0;

type MakroAnrop = Extract<MprUtAnrop, { typ: 'makro' }>;

export interface MprAnropInfo {
  /** Delen anropet hör till (undefined för råämnets och programmets anrop). */
  delId?: string;
  /** BTL-bearbetningens nyckel (t.ex. "3-030-2") eller "auto" för start-/slutkap. */
  nyckel?: string;
  text: string;
}

export interface MprPost {
  anrop?: MakroAnrop;
  /** Varför bearbetningen/komponenten inte kan uttryckas (då saknas anrop). */
  fel?: string;
  info: MprAnropInfo;
}

export interface MprDelResultat {
  delId: string;
  namn: string;
  langd: number;
  /** Råämneskoordinat för delens x = 0. */
  offset: number;
  poster: (MprPost & { roll?: { ande: 'start' | 'slut' | null } })[];
}

export interface MprRamneResultat {
  plan: Stegplan;
  ef: MakroAnrop;
  rt: MakroAnrop;
  delar: MprDelResultat[];
}

export interface MprFranPlan {
  /** Programmet, eller null om någon bearbetning inte kan uttryckas (se fel). */
  program: MprUtProgram | null;
  ramnen: MprRamneResultat[];
  fel: string[];
  varningar: string[];
}

// ── Hjälp ────────────────────────────────────────────────────────────────────

const EPS = 1e-6;
const rnd = (v: number): number => Math.round(v * 1e6) / 1e6;
const kp = (n: number, v: number, heltal?: boolean): MprUtKp => (heltal ? { n, v: rnd(v), heltal } : { n, v: rnd(v) });
const grad = (r: number): number => (r * 180) / Math.PI;
const unit = (v: Vek3): Vek3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * S_ och F_ i <153: varvtal 100 % och matningen ur verktygsdatabasen (tools.xml MaxFeed, maskindata.ts) [V: alla MPR
 * sedan 2026-05 har F_ = MaxFeed, t.ex. 104 och 106 "2.00", 102 "8.00", 20 "30.00"; äldre filer har äldre värden].
 */
function matning(wz: number): { s: string; f: string } {
  return { s: '100', f: tal2(verktyg(wz).maxMatning, `matning för verktyg ${wz}`) };
}

class InteUttryckbar extends Error {}
function nej(orsak: string): never {
  throw new InteUttryckbar(orsak);
}

/** Delen i programramen: lådan [ANSKARNING, ANSKARNING + längd] × [0, bredd] × [0, höjd] (kinematik.ts). */
function lada(del: Del): { min: Vek3; max: Vek3 } {
  const a = param('ANSKARNING');
  return { min: [a, 0, 0], max: [a + del.langd, del.bredd, del.hojd] };
}

/**
 * Spindelriktning (KP[28]) för en riktning UT ur materialet mot verktyget i programramen [V t5FrTah N0016–N0103,
 * kinematik.ts]: +z 1 ovanifrån, +y 4 framifrån (y = by är framsidan), −z 3 underifrån, −y 2 bakifrån, −x 5 delens
 * början ("Stirn vorne"), +x 6 bakänden ("Heckseite").
 */
function spriFor(n: Vek3): number | null {
  const ax = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
  const i = ax.indexOf(Math.max(...ax));
  if (ax[i] < 1 - 1e-6) return null;
  if (i === 2) return n[2] > 0 ? 1 : 3;
  if (i === 1) return n[1] > 0 ? 4 : 2;
  return n[0] < 0 ? 5 : 6;
}

/** Banornas verktyg för komponenten; alla banor måste ha samma verktyg. */
function verktygFor(banor: Bana[], text: string): Bana {
  const v = new Set(banor.map((b) => b.verktyg.nr));
  if (v.size !== 1) nej(`${text}: CAM delade komponenten på flera verktyg (${[...v].join(', ')}); WuPWorks gör ett anrop per verktyg och den uppdelningen finns inte här`);
  return banor[0];
}

// ── Sågsnitt → t5Sg_3 ────────────────────────────────────────────────────────

export interface Sagsnitt {
  /** P1 … P4 i råämnets programram (px1…pz4, KP[5–10], [21–26]). */
  p1: Vek3;
  p2: Vek3;
  p3: Vek3;
  p4: Vek3;
  alp: number;
  gam: number;
  ia: number;
  /** KP[28]: 1 ovanifrån, 4 framifrån, 2 bakifrån. */
  spri: number;
  /** Snittets utsträckning längs X i delen (för quad_l). */
  xMin: number;
  xMax: number;
  genom: boolean;
}

/**
 * Lodrätt sågplan → P1…P4 (§5.2 [V sg5_3.mpr och korpusen]): P1 = startpunkten på ovansidan, P2 = samma punkt på
 * snittets djup, P3 = slutpunkten på djupet, P4 = slutpunkten på ovansidan. Start = änden närmast framsidan (störst y,
 * vid lika störst x): startkapet 8/120/45 → 8/120/0 → 8/0/0 → 8/0/45 (uterumxtakstolarx2026x10.MPR rad 157).
 * alp = snittlinjens vinkel P3 → P1 mot +X (90 = tvärsnitt), gam = 90 (stående klinga).
 * ia = 211/111 (07 §3.7: 200 = radiekorrigering höger, 100 vänster, 10 överskär, 1 standardklinga): 2xx när materialet
 * som blir kvar ligger till höger om färdriktningen P1 → P3 [V: startkap 211, slutkap 111, test.ORG NV-kommentarerna].
 */
export function sagsnitt(planR: Vek3, planN: Vek3, inom: Konvex | undefined, del: Del, xOff: number, ovanifran = false): Sagsnitt {
  const n = unit(planN);
  const lodratt = Math.abs(n[2]) <= 1e-6;
  const langsY = Math.abs(n[1]) <= 1e-6;
  if (!lodratt && !langsY)
    nej(
      `snett sågplan (normal ${n.map((v) => v.toFixed(3)).join('/')}): t5Sg_3 tar bara plan som är lodräta eller innehåller Y-riktningen; WuPWorks använder då t5Sg_RBE, vars punkter 1–5 (KP[8/9], [21/22], [24/25], [75–78]) är koordinater i snittets eget plan – det planets läge och hörnordning är inte kartlagda mot någon BTL (inga parade facit, §5.8) – inte uttryckt (§7.4)`,
    );
  const b = planbas(planR, n, lodratt ? [0, 0, 1] : [0, 1, 0]);
  // Stor kvadrat i planet, klippt mot delens låda och den begränsande volymen.
  const S = 1e5;
  let poly: P2[] = [[-S, -S], [S, -S], [S, S], [-S, S]];
  const lh = ladaHalvplan(lada(del), b);
  if (!lh) nej('sågplanet ligger utanför delen');
  poly = klippAlla(poly, lh!);
  if (inom) {
    const ih = konvexHalvplan(inom, b);
    if (!ih) nej('sågsnittets begränsning ligger utanför planet');
    poly = klippAlla(poly, ih!);
  }
  if (poly.length < 3) nej('sågplanet skär inte delen');
  const pts = poly.map((q) => till3(q, b));
  const lx = lada(del);
  const ytter = (ps: Vek3[]): [Vek3, Vek3] => {
    let bast: [Vek3, Vek3] = [ps[0], ps[0]];
    let d = -1;
    for (const a of ps) for (const c of ps) {
      const l = Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
      if (l > d) {
        d = l;
        bast = [a, c];
      }
    }
    return bast;
  };
  const x = (p: Vek3): Vek3 => [rnd(p[0] + xOff), rnd(p[1]), rnd(p[2])];
  /**
   * Hörnen (§5.2 [V]): P1 = fram/uppe, P2 = fram/nere, P3 = bak/nere, P4 = bak/uppe, där "fram" är änden mot större y
   * och "uppe" mot större z. ia: 2xx när materialet som blir kvar ligger till höger om P1 → P4 sett ovanifrån
   * (X10 rad 157/452, LaghemxframbarlinaxBx034.MPR lfd 110/111, bakrestolpe_1.MPR rad 266).
   */
  const ia = (p1: Vek3, p4: Vek3): number => {
    const d = [p4[0] - p1[0], p4[1] - p1[1]];
    const kryss = d[0] * -n[1] - d[1] * -n[0];
    return (kryss > 0 ? 200 : 100) + 11;
  };
  if (lodratt) {
    const zMax = Math.max(...pts.map((p) => p[2]));
    const zMin = Math.min(...pts.map((p) => p[2]));
    if (zMax < del.hojd - 0.01) nej(`sågsnittet når inte ovansidan (överkant ${zMax.toFixed(2)} < ${del.hojd}): ett snitt underifrån eller inne i delen skrivs inte (§7.4)`);
    // Ytan måste vara en rektangel i planet: överkanten och underkanten lika långa (lodräta ändar).
    const [ta, tb] = ytter(pts.filter((p) => Math.abs(p[2] - zMax) < 0.01));
    const [ba, bb] = ytter(pts.filter((p) => Math.abs(p[2] - zMin) < 0.01));
    const lt = Math.hypot(ta[0] - tb[0], ta[1] - tb[1]);
    const lb = Math.hypot(ba[0] - bb[0], ba[1] - bb[1]);
    if (Math.abs(lt - lb) > 0.05 || lt < 0.01) nej('sågsnittets yta är ingen rektangel (sned botten eller lutande ände): t5Sg_3 har bara ett djup per snitt');
    const [A, B] = ta[1] > tb[1] + 1e-6 || (Math.abs(ta[1] - tb[1]) <= 1e-6 && ta[0] >= tb[0]) ? [ta, tb] : [tb, ta];
    // Varifrån sågen går in (KP[28]) [V LaghemxframbarlinaxBx034.MPR rad 157–2300]: når överkanten delens kant i båda
    // ändar (sidorna y = 0/by eller ändarna) sågas ovanifrån, spri 1, djupet längs Z; går snittet genom hela höjden men
    // bara en bit in från fram- eller baksidan sågas det från den sidan, spri 4 (y = by) resp. 2 (y = 0), djupet längs Y.
    const paKant = (p: Vek3): boolean =>
      Math.abs(p[1]) < 0.01 || Math.abs(p[1] - del.bredd) < 0.01 || Math.abs(p[0] - lx.min[0]) < 0.01 || Math.abs(p[0] - lx.max[0]) < 0.01;
    let spri: number;
    // ovanifran: ett delsnitt mellan hållbryggor (bryggSnitt) slutar inne i delen men sågas ändå ovanifrån.
    if (ovanifran || (paKant(A) && paKant(B))) spri = 1;
    else if (zMin < 0.01 && Math.abs(A[1] - del.bredd) < 0.01) spri = 4;
    else if (zMin < 0.01 && Math.abs(B[1]) < 0.01) spri = 2;
    else nej('sågsnittet slutar inne i delen både i djup och bredd (hörnurtag): WuPWorks sågar sådana med flänslös klinga eller ficka – inte uttryckt (§7.4)');
    const djup = spri! === 1 ? zMax - zMin : spri! === 4 ? del.bredd - Math.min(A[1], B[1]) : Math.max(A[1], B[1]);
    if (djup > verktyg(20).skarlangd + 1e-6) nej(`sågdjup ${djup.toFixed(1)} mm över klingans ${verktyg(20).skarlangd} mm: WuPWorks delar då snittet (strategi 7, två snitt med motsatt spindelriktning) – inte uttryckt (§7.4)`);
    // alp = linjens vinkel P4 → P1 ovanifrån mot +X (90 = tvärsnitt).
    const alp = grad(Math.atan2(A[1] - B[1], A[0] - B[0]));
    const p1: Vek3 = [A[0], A[1], zMax];
    const p4: Vek3 = [B[0], B[1], zMax];
    return {
      p1: x(p1),
      p2: x([A[0], A[1], zMin]),
      p3: x([B[0], B[1], zMin]),
      p4: x(p4),
      alp: rnd(alp <= 0 ? alp + 180 : alp),
      gam: 90,
      ia: ia(p1, p4),
      spri: spri!,
      xMin: Math.min(A[0], B[0]) - param('ANSKARNING'),
      xMax: Math.max(A[0], B[0]) - param('ANSKARNING'),
      genom: zMin < 0.01,
    };
  }
  // Planet innehåller Y-riktningen (fasning i XZ): sågas framifrån, spri 4, och alp är linjens vinkel på framsidan sett
  // framifrån (höger = −X): bakrestolpe_1.MPR rad 266, 1-010-2 P06 97,26 → alp 82,74, P1 8/140/83,99, P2 18,7/140/0,
  // P3 18,7/0/0, P4 8/0/83,99 [V, ett exempel].
  const yMax = Math.max(...pts.map((p) => p[1]));
  const yMin = Math.min(...pts.map((p) => p[1]));
  if (yMax < del.bredd - 0.01) nej('fasande sågsnitt som inte når framsidan: från baksidan (spri 2) är vinkeln inte kartlagd – inte uttryckt (§7.4)');
  const [fa, fb] = ytter(pts.filter((p) => Math.abs(p[1] - yMax) < 0.01));
  const [ka, kb] = ytter(pts.filter((p) => Math.abs(p[1] - yMin) < 0.01));
  const lf = Math.hypot(fa[0] - fb[0], fa[2] - fb[2]);
  const lk = Math.hypot(ka[0] - kb[0], ka[2] - kb[2]);
  if (Math.abs(lf - lk) > 0.05 || lf < 0.01) nej('det fasande sågsnittets yta är ingen rektangel – inte uttryckt (§7.4)');
  const [U, L] = fa[2] >= fb[2] ? [fa, fb] : [fb, fa];
  const djup = yMax - yMin;
  if (djup > verktyg(20).skarlangd + 1e-6) nej(`sågdjup ${djup.toFixed(1)} mm över klingans ${verktyg(20).skarlangd} mm från sidan – inte uttryckt (§7.4)`);
  const alp = grad(Math.atan2(U[2] - L[2], -(U[0] - L[0])));
  const p1: Vek3 = U;
  const p4: Vek3 = [U[0], yMin, U[2]];
  return {
    p1: x(p1),
    p2: x(L),
    p3: x([L[0], yMin, L[2]]),
    p4: x(p4),
    alp: rnd(alp <= 0 ? alp + 180 : alp),
    gam: 90,
    ia: ia(p1, p4),
    spri: 4,
    xMin: Math.min(U[0], L[0]) - param('ANSKARNING'),
    xMax: Math.max(U[0], L[0]) - param('ANSKARNING'),
    genom: true,
  };
}

/**
 * Sågsnitt med hållbryggor (kilpar.ts, Komponent.bryggor) → flera t5Sg_3 längs samma linje: fullt djup fram till varje
 * brygga, över bryggan ett grundare snitt som lämnar bryggans höjd i botten, sedan fullt djup igen – som t5_Sg_pp:s
 * "Stege" (N0204–N0251). Ändarna mot bryggan har överskär (ia x11), så klingan når ner till bryggans hörn och äter
 * in i den högre upp; bryggans längd i botten blir därför längden i full höjd + 2·(hc(höjd) − hc(0)), samma som CAM:s
 * lyft (sag.ts medBryggor) [T: att makrot sågar ett snitt som slutar inne i delen så är inte maskinprovat].
 */
function bryggSnitt(R: Vek3, N: Vek3, inom: Konvex | undefined, bryggor: Brygga[], del: Del, xOff: number): Sagsnitt[] {
  if (Math.abs(N[2]) > 1e-6) nej('hållbryggor bara i lodräta sågsnitt');
  const d0: Vek3 = unit([-N[1], N[0], 0]);
  const d: Vek3 = d0[0] < 0 ? [-d0[0], -d0[1], 0] : d0;
  if (d[0] < 0.05) nej('hållbryggor bara i snitt längs delen');
  const Q = (X: number): Vek3 => {
    const s = (X - R[0]) / d[0];
    return [R[0] + d[0] * s, R[1] + d[1] * s, R[2]];
  };
  const Rk = param('GEO_SAG_RADIE');
  const over = 5 + Math.max(0, Rk - verktyg(20).langd);
  const hc = (h: number): number => Math.sqrt(Math.max(0, Rk * Rk - (Rk - over - h) ** 2));
  const spann = bryggor
    .map((b) => {
      const X = delTillProgram([b.x, 0, 0], del)[0];
      const halv = (b.langd / 2 + hc(b.hojd) - hc(0)) * d[0];
      return { a: X - halv, e: X + halv, hojd: b.hojd };
    })
    .sort((p, q) => p.a - q.a);
  const bas = inom?.plan ?? [];
  const med = (extra: Konvex['plan']): Konvex => ({ plan: [...bas, ...extra] });
  const fore = (X: number): Konvex['plan'][number] => ({ R: Q(X), N: [-d[0], -d[1], 0] });
  const efter = (X: number): Konvex['plan'][number] => ({ R: Q(X), N: d });
  const ut: Sagsnitt[] = [];
  let fran: number | null = null;
  for (const sp of spann) {
    ut.push(sagsnitt(R, N, med([...(fran === null ? [] : [fore(fran)]), efter(sp.a)]), del, xOff, true));
    ut.push(sagsnitt(R, N, med([fore(sp.a), efter(sp.e), { R: [0, 0, sp.hojd], N: [0, 0, -1] }]), del, xOff, true));
    fran = sp.e;
  }
  ut.push(sagsnitt(R, N, med(fran === null ? [] : [fore(fran)]), del, xOff, true));
  return ut;
}

/** KP-listan för t5Sg_3 (sg5_3.mpr). lfd, trenn, quad_l och nästa-sågning fylls i efteråt (andra passet). */
function sgAnrop(s: Sagsnitt, del: Del): MakroAnrop {
  return {
    typ: 'makro',
    makro: 't5Sg_3',
    wz: 20,
    ...matning(20),
    kp: [
      kp(1, 0),
      kp(2, del.langd),
      kp(3, del.bredd),
      kp(4, del.hojd),
      kp(5, s.p1[0]), kp(6, s.p1[1]), kp(7, s.p1[2]),
      kp(8, s.p2[0]), kp(9, s.p2[1]), kp(10, s.p2[2]),
      kp(13, s.alp),
      kp(14, s.gam),
      kp(21, s.p3[0]), kp(22, s.p3[1]), kp(23, s.p3[2]),
      kp(24, s.p4[0]), kp(25, s.p4[1]), kp(26, s.p4[2]),
      kp(27, s.ia),
      kp(28, s.spri),
      kp(90, 0),
      kp(65, 0),
      kp(84, 0, true),
      kp(85, 1),
      kp(86, 90, true),
      kp(87, 90, true),
      kp(88, 0),
      kp(80, 0),
    ],
  };
}

// ── Längdsnitt med klinga 21 → t5_Sg_pp ──────────────────────────────────────

export interface Langdsnitt {
  /** KP[5–7] / KP[21–23]: start- och slutpunkt på ovansidan (programramen, X i råämnet). */
  p1: Vek3;
  p2: Vek3;
  /** KP[72]/[73]: index i början och slutet. */
  i1: number;
  i2: number;
}

/**
 * Lodrätt längdsnitt genom hela höjden med klinga 21 → t5_Sg_pp (ML4\sg_pp5_3.mpr, UPG\t5_Sg_pp):
 *  - alltid ovanifrån, KP[28] = 1, KP[51] = 1 (polygonzugets slut), KP[13] = 0 (lodrät klinga) [V korpus: alla 590
 *    anrop spri 1; 446 lodräta genom hela höjden med KP[7] = KP[23] = höjden och KP[32] = −höjden];
 *  - P1 är änden med minst X [V 587 av 590];
 *  - index KP[72]/[73] per ände (UPG\t5_Sg_pp N0010–N0032, N0136–N0175, kommentaren rad 1841–1865): hundratal =
 *    radiekorrigeringens sida som t5Sg_3:s ia (2 när materialet som blir kvar ligger till höger om P1 → P2, §5.2),
 *    tiotal 1 = överskärande (änden ligger på delens kant) / 2 = underskärande (änden inne i delen), ental 1 =
 *    standardklinga [V uterumxtakstolarx2026x07.MPR rad 968 (129/119) och 1425 (119/129): falsen bakom en ände; ental
 *    9 där = flänslös klinga, som vår CAM inte planerar – vi skriver 1 [T: sag.ts räknar med standardklingan]].
 */
export function langdsnitt(planR: Vek3, planN: Vek3, inom: Konvex | undefined, del: Del, xOff: number): Langdsnitt {
  const n = unit(planN);
  if (Math.abs(n[2]) > 1e-6)
    nej(
      `längdsnitt med lutande klinga (normal ${n.map((v) => v.toFixed(3)).join('/')}): t5_Sg_pp med KP[13] ≠ 0 finns i korpusen, men vinkelns tecken och djupets referens ("Mit Z-Mass") är inte kartlagda mot någon BTL – inte uttryckt (§7.4)`,
    );
  const b = planbas(planR, n, [0, 0, 1]);
  const S = 1e5;
  let poly: P2[] = [[-S, -S], [S, -S], [S, S], [-S, S]];
  const lh = ladaHalvplan(lada(del), b);
  if (!lh) nej('sågplanet ligger utanför delen');
  poly = klippAlla(poly, lh!);
  if (inom) {
    const ih = konvexHalvplan(inom, b);
    if (!ih) nej('sågsnittets begränsning ligger utanför planet');
    poly = klippAlla(poly, ih!);
  }
  if (poly.length < 3) nej('sågplanet skär inte delen');
  const pts = poly.map((q) => till3(q, b));
  const zMax = Math.max(...pts.map((p) => p[2]));
  const zMin = Math.min(...pts.map((p) => p[2]));
  if (zMax < del.hojd - 0.01 || zMin > 0.01) nej('längdsnitt som inte går genom hela höjden: t5_Sg_pp skrivs bara genomgående (KP[32] = −höjden, 446 av korpusens 590 anrop) – inte uttryckt (§7.4)');
  const ovre = pts.filter((p) => Math.abs(p[2] - zMax) < 0.01);
  const undre = pts.filter((p) => Math.abs(p[2] - zMin) < 0.01);
  const ytterX = (ps: Vek3[]): [Vek3, Vek3] => {
    const s = [...ps].sort((a, c) => a[0] - c[0] || a[1] - c[1]);
    return [s[0], s[s.length - 1]];
  };
  const [a, e] = ytterX(ovre);
  const [ua, ue] = ytterX(undre);
  if (Math.hypot(a[0] - ua[0], a[1] - ua[1]) > 0.05 || Math.hypot(e[0] - ue[0], e[1] - ue[1]) > 0.05)
    nej('längdsnittets ändar är inte lodräta (ytan är ingen rektangel): t5_Sg_pp har bara en start- och en slutpunkt – inte uttryckt (§7.4)');
  if (e[0] - a[0] < 1) nej('snittet med klinga 21 går inte längs balken – inte uttryckt (§7.4)');
  const lx = lada(del);
  const paKant = (p: Vek3): boolean =>
    Math.abs(p[0] - lx.min[0]) < 0.01 || Math.abs(p[0] - lx.max[0]) < 0.01 || Math.abs(p[1]) < 0.01 || Math.abs(p[1] - del.bredd) < 0.01;
  const d = [e[0] - a[0], e[1] - a[1]];
  const kryss = d[0] * -n[1] - d[1] * -n[0];
  const hundra = kryss > 0 ? 200 : 100;
  const x = (p: Vek3): Vek3 => [rnd(p[0] + xOff), rnd(p[1]), rnd(del.hojd)];
  return { p1: x(a), p2: x(e), i1: hundra + (paKant(a) ? 10 : 20) + 1, i2: hundra + (paKant(e) ? 10 : 20) + 1 };
}

/** KP-listan för t5_Sg_pp (sg_pp5_3.mpr); KP[85–87] = 99/90/90 i alla 590 anrop [V korpus]. */
function sgPpAnrop(s: Langdsnitt, del: Del): MakroAnrop {
  return {
    typ: 'makro',
    makro: 't5_Sg_pp',
    wz: 21,
    ...matning(21),
    kp: [
      kp(2, del.langd),
      kp(3, del.bredd),
      kp(4, del.hojd),
      kp(5, s.p1[0]), kp(6, s.p1[1]), kp(7, s.p1[2]),
      kp(21, s.p2[0]), kp(22, s.p2[1]), kp(23, s.p2[2]),
      kp(32, -del.hojd),
      kp(1, 0),
      kp(51, 1),
      kp(28, 1),
      kp(13, 0),
      kp(72, s.i1),
      kp(73, s.i2),
      kp(85, 99),
      kp(86, 90),
      kp(87, 90),
    ],
  };
}

// ── Ficka och borrning → t5FrTa ──────────────────────────────────────────────

/** Ytans ram för en spindelriktning: u längs X, v tvärs (y eller z) och ytans läge. */
function ytram(spri: number, del: Del): { v: (p: Vek3) => number; yta: (p: Vek3) => number; tvars: number } {
  switch (spri) {
    case 1:
    case 3:
      return { v: (p) => p[1], yta: (p) => p[2], tvars: del.bredd };
    case 2:
    case 4:
      return { v: (p) => p[2], yta: (p) => p[1], tvars: del.hojd };
    default:
      return { v: (p) => p[1], yta: (p) => p[0], tvars: del.bredd };
  }
}

/** KP[5]/[6]/[7] = mitten av öppningen på balkens yta (fr_ta5_3.mpr xm/ym/Z1) [V korpus §5.3]. */
function ytpunkt(spri: number, del: Del, xm: number, vm: number): Vek3 {
  const a = param('ANSKARNING');
  switch (spri) {
    case 1:
      return [xm, vm, del.hojd];
    case 3:
      return [xm, vm, 0];
    case 4:
      return [xm, del.bredd, vm];
    case 2:
      return [xm, 0, vm];
    case 5:
      return [a, vm, 0];
    default:
      return [a + del.langd, vm, 0];
  }
}

/** Nollor som WuPWorks skriver med decimaler i t5FrTa KP[69] (§4.4: 106 från sidan och sågfickan 21) [V korpus]. */
function kp69Noll(wz: number, spri: number): boolean {
  return wz === 21 || (wz === 106 && spri === 4);
}

function frTaAnrop(o: {
  del: Del;
  xOff: number;
  wz: number;
  spri: number;
  p: Vek3;
  djup: number;
  i: number;
  r: number;
  l: number;
  b: number;
  alp: number;
  quad: number;
  tfschn: number;
  /** KP[5–7] i t5Rbe2:s lokala ram (ingen förskjutning till råämnet). */
  lokal?: boolean;
}): MakroAnrop {
  const v = verktyg(o.wz);
  // KP[64] WZLaenge: för sågklingan 21 skriver WuPWorks klingans tjocklek (= kerfen), inte längden 275
  // [V MAnus_ahlstrand.MPR rad 642 och ahlstrand_p11_d130.MPR: "5.40"; §5.3].
  const wzLangd = o.wz === 21 ? param('SAG_KERF') : v.langd;
  return {
    typ: 'makro',
    makro: 't5FrTa',
    wz: o.wz,
    ...matning(o.wz),
    kp: [
      kp(1, 0),
      kp(2, o.del.langd),
      kp(3, o.del.bredd),
      kp(4, o.del.hojd),
      kp(5, o.p[0] + (o.lokal ? 0 : o.xOff)),
      kp(6, o.p[1]),
      kp(7, o.p[2]),
      kp(11, 0),
      kp(12, 0),
      kp(28, o.spri),
      kp(32, o.djup),
      kp(33, o.i),
      kp(49, o.r),
      kp(52, 1),
      kp(53, o.l),
      kp(54, o.b),
      kp(55, 0),
      kp(64, wzLangd),
      kp(65, o.quad),
      o.alp === 0 && !kp69Noll(o.wz, o.spri) ? kp(69, 0, true) : kp(69, o.alp),
      kp(74, 100),
      kp(81, 0, true),
      kp(97, o.tfschn),
      kp(58, 0),
    ],
  };
}

/** Verktyg WuPWorks använder i t5FrTa [V korpus §5.3]. */
const FRTA_VERKTYG = new Set([102, 62, 104, 105, 106, 65, 110, 111, 112, 113, 202]);
/** ErsatzEckradius för rektangelfickor (KP[49] = 15 i 3 400 av 3 500 rektangelfickor) [V korpus]. */
const HORNRADIE_TA = 15;

/**
 * Rektangulär ficka i en av balkens sidor → t5FrTa (fr_ta5_3.mpr). Skivfräsarna 102/62 (typ 215) skrivs som WuPWorks:
 * l = tvärsmåttet, b = längs X, alp (KP[69]) = 90; övriga verktyg l = längs X, b = tvärs, alp = 0 [V korpus §5.3].
 * Djupet är positivt (TA-konvention); kapat djup (Bana.ofullstandig) skrivs kapat som WuPWorks (09 §1.2).
 */
function fickAnrop(k: Extract<Komponent, { typ: 'ficka' }>, bana: Bana, del: Del, xOff: number): { anrop: MakroAnrop[]; varning?: string } {
  const wz = bana.verktyg.nr;
  const n = unit(riktningDelTillProgram(k.golv.N, del));
  const spri = spriFor(n);
  // Golv som inte är parallellt med någon sida: WuPWorks vrider koordinatsystemet med t5Rbe2 (§5.6). Bara mönstret
  // som är kartlagt skrivs; övriga ger fel med orsak (rbeSagficka).
  if (spri === null) {
    const anrop = rbeSagficka(k, del, xOff);
    return {
      anrop,
      varning:
        wz === 21 ? undefined : `${k.kalla}: MPR:en sågar fickan med klinga 21 i t5Rbe2:s ram som WuPWorks (MAnus_ahlstrand.MPR rad 561); vår plan och tvillingen gör den med verktyg ${wz}`,
    };
  }
  if (!FRTA_VERKTYG.has(wz)) nej(`ficka med verktyg ${wz}: WuPWorks gör den inte med t5FrTa (laxstjärt 107/206 = t5FrPP, Flex5 108, sågficka 21 = t5frRaum i RBE2) – inte uttryckt (§7.4)`);
  if (k.oar?.length) nej('ficka med ö (tapp) – inte uttryckt');
  if ((k.vaggVinkel ?? 0) !== 0) nej('ficka med lutande väggar – inte uttryckt');
  const kontur = k.kontur.map((p) => delTillProgram(p, del));
  const ram = ytram(spri!, del);
  const lx = lada(del);
  const us = kontur.map((p) => (spri! >= 5 ? p[2] : p[0]));
  const vs = kontur.map(ram.v);
  const u0 = Math.min(...us);
  const u1 = Math.max(...us);
  const v0 = Math.min(...vs);
  const v1 = Math.max(...vs);
  // Axelparallell rektangel: varje hörn ligger på en av de fyra kanterna.
  if (kontur.length !== 4 || !kontur.every((p, i) => {
    const u = spri! >= 5 ? p[2] : p[0];
    const v = vs[i];
    return (Math.abs(u - u0) < 0.01 || Math.abs(u - u1) < 0.01) && (Math.abs(v - v0) < 0.01 || Math.abs(v - v1) < 0.01);
  })) nej('fickans kontur är ingen axelparallell rektangel (vriden ficka = KP[55]/[69] eller polygon = t5FrPP) – inte uttryckt (§7.4)');
  if (spri! >= 5) nej('ficka i delens ände (spri 5/6) – inte uttryckt');
  // Klipp mot balkens yta (öppna kanter går ut över kanten).
  const uMin = Math.max(u0, lx.min[0]);
  const uMax = Math.min(u1, lx.max[0]);
  const vMin = Math.max(v0, 0);
  const vMax = Math.min(v1, ram.tvars);
  let djup = k.djup;
  if (bana.ofullstandig?.typ === 'kapat') djup = bana.ofullstandig.till;
  const skiva = wz === 102 || wz === 62;
  let lu = uMax - uMin;
  const lv = vMax - vMin;
  const del0 = lx.min[0];
  const del1 = lx.max[0];
  // KP[97] tfschn (skivfräsen får friskära i delens ände): 2 = mot början, 1 = mot slutet [V Variablenbelegung N0097].
  const tfschn = skiva ? (uMin <= del0 + 0.01 ? 2 : uMax >= del1 - 0.01 ? 1 : 0) : 0;
  // Skivan är 50 mm bred: en kortare ficka mot delens ände skrivs skivbred, utdragen över änden, med den slutna väggen
  // kvar [V uterumxtakstolarx2026x10.MPR rad 258: 27 mm-urtaget i början som KP[5] 10, KP[54] 50 (x −23 … 27); rad 711
  // samma i slutet med KP[97] 1].
  let uc = (uMin + uMax) / 2;
  const skivbredd = verktyg(wz).skarlangd;
  if (skiva && lu < skivbredd - 1e-6) {
    if (tfschn === 2) uc = uMax - skivbredd / 2;
    else if (tfschn === 1) uc = uMin + skivbredd / 2;
    else nej(`fickan är ${lu.toFixed(1)} mm längs X, smalare än skivfräsens ${skivbredd} mm, och inte öppen mot någon ände`);
    lu = skivbredd;
  }
  return {
    anrop: [
      frTaAnrop({
        del,
        xOff,
        wz,
        spri: spri!,
        p: ytpunkt(spri!, del, uc, (vMin + vMax) / 2),
        djup,
        i: 121,
        r: HORNRADIE_TA,
        l: skiva ? lv : lu,
        b: skiva ? lu : lv,
        alp: skiva ? 90 : 0,
        quad: lu,
        tfschn,
      }),
    ],
  };
}

// ── Rumskoordinater t5Rbe2 + sågficka 21 ─────────────────────────────────────

export interface Rbe2Ram {
  /** KP[5–7]: origo i programramen. */
  o: Vek3;
  /** KP[13] alfa, KP[14] gamma, KP[70] delta (grader). */
  alfa: number;
  gamma: number;
  delta: number;
}

const rad = (g: number): number => (g * Math.PI) / 180;
/** Spindelriktningens grundvridning P1310 i t5Koordinaten_drehen_ZXZ (N0062–N0112, P1318 = 2) [V]. */
const GRUNDVRIDNING: Record<number, number> = { 1: 0, 2: -90, 3: 180, 4: 90 };

/**
 * En punkt i t5Rbe2:s lokala ram (t5FrTa:s KP[5] ± KP[53]/2, KP[6] ± KP[54]/2, KP[7] och KP[7] − KP[32]) → programramen,
 * exakt som NC:n räknar tillbaka hörnen: UPG\t5Koordinaten_drehen_ZXZ "rückwärts" (P1318 = 2, N0159–N0250): vinklarna
 * negeras, vrid kring Z med delta, kring X med gamma, kring Z med alfa, kring X med spindelriktningens grundvridning
 * (spri 1: 0°, 2: −90°, 3: 180°, 4: 90°) och lägg till origo [V; anropas med hörnen i t5FrTavRbe2 N0182–N0247].
 */
export function rbeTillProgram(p: Vek3, r: Rbe2Ram, spri: number): Vek3 {
  const e = GRUNDVRIDNING[spri];
  if (e === undefined) throw new Error(`t5Rbe2: spindelriktning ${spri} är inte kartlagd`);
  const d = rad(-r.delta);
  const g = rad(-r.gamma);
  const a = rad(-r.alfa);
  const E = rad(e);
  const x1 = p[0] * Math.cos(d) + p[1] * Math.sin(d);
  const y1 = -p[0] * Math.sin(d) + p[1] * Math.cos(d);
  const z1 = p[2];
  const y2 = y1 * Math.cos(g) + z1 * Math.sin(g);
  const z2 = -y1 * Math.sin(g) + z1 * Math.cos(g);
  const x3 = x1 * Math.cos(a) + y2 * Math.sin(a);
  const y3 = -x1 * Math.sin(a) + y2 * Math.cos(a);
  const y4 = y3 * Math.cos(E) + z2 * Math.sin(E);
  const z4 = -y3 * Math.sin(E) + z2 * Math.cos(E);
  return [x3 + r.o[0], y4 + r.o[1], z4 + r.o[2]];
}

/**
 * Alfa och gamma för t5Rbe2 ur fickans golvnormal n (ut ur materialet, programramen) och spindelriktningen: den lokala
 * Z-axeln ska bli n. Med rbeTillProgram blir lokal z = (sin γ sin α, −sin γ cos α, cos γ) före grundvridningen, alltså
 * γ = acos(z′), α = atan2(x′, −y′) med γ ∈ [0°, 180°) och α ∈ [0°, 360°) [V: ger WuPWorks vinklar i
 * MAnus_ahlstrand.MPR rad 561/840 (90/22,71), uterumxtakstolarx2026x11.MPR rad 355 (180/29,74),
 * fronstolpe_test2xxxCopy.MPR rad 355 (0/60,95) och Puggiolixkorrigeradxfram.MPR rad 789 (270/6,63)].
 */
export function rbeVinklar(n: Vek3, spri: number): { alfa: number; gamma: number } {
  const E = rad(GRUNDVRIDNING[spri]);
  // Grundvridningen tillbaka: (x, y, z)prog = (x′, y′ cos E + z′ sin E, −y′ sin E + z′ cos E).
  const xp = n[0];
  const yp = n[1] * Math.cos(E) - n[2] * Math.sin(E);
  const zp = n[1] * Math.sin(E) + n[2] * Math.cos(E);
  const gamma = grad(Math.acos(Math.max(-1, Math.min(1, zp))));
  let alfa = Math.abs(Math.sin(rad(gamma))) < 1e-9 ? 0 : grad(Math.atan2(xp, -yp));
  if (alfa < 0) alfa += 360;
  if (alfa >= 360 - 1e-9) alfa -= 360;
  return { alfa: rnd(alfa), gamma: rnd(gamma) };
}

/** Djupaste sågfickan i t5Rbe2:s ram från sidan som WuPWorks har skrivit: 173,91 mm [V MAnus_ahlstrand.MPR rad 642]. */
const RBE_SAGFICKA_MAX_DJUP = 173.91;

/**
 * Ficka med lodrätt golv som är vridet kring Z (fågelmunnen i en takstol, 4-030-2 ClosedBirdsmouth), genom hela höjden
 * och med slutna väggar i båda ändar → t5Rbe2 + t5FrTa med sågklingan 21, som WuPWorks gör för samma geometri
 * [V MAnus_ahlstrand.MPR rad 561/642, takstolen 225 × 56 med 4-030-2 P07 112,71, P12 140; samma mönster i alla 40
 * t5Rbe2/21-anrop i korpusen: KP[11] = 10, t5FrTa KP[5–7] = 0]:
 *
 *   t5Rbe2  KP[5–7]  origo = mitten av fickans öppning = golvets mitt + djupet längs n [V MAnus rad 561: 4409,98/252,02/28]
 *           KP[11]   10 "Saegen Tasche in X-Richtung" (UPG\t5Rbe2 N0018) [V alla 40]
 *           KP[13]/[14] alfa/gamma ur n (rbeVinklar) [V]
 *           KP[70]   delta 180: lokal X längs Z (sågningsriktningen genom höjden). t5SgTaRbe2 N0078–N0080 sätter själv
 *                    delta 180 när delta är 0 och KP[11] = 10 [V MAnus rad 561 och UPG]
 *           WZ 21, S_ 0, F_ 1 (§4.3)
 *   t5FrTa  KP[5–7]  0 (fickan centrerad i origo) [V alla 40]
 *           KP[28]   4 när n pekar framåt (y > 0), 2 bakåt [V MAnus rad 642 spri 4, LebenshilfePfosten.MPR rad 1287 spri 2]
 *           KP[32]   djupet; KP[53] = höjden (genom), KP[54] = golvets längd [V MAnus: 173,91/56/140]
 *           KP[64]   klingans tjocklek; KP[65] fickans utsträckning längs X (alla åtta hörn) [V MAnus 196,29,
 *                    ahlstrand_p11_d130.MPR rad 1034/763: 60/123,54]; KP[97] 2 [V 38 av 40]; KP[33] 121; KP[49] 15
 *
 * Skrivaren kontrollerar sig själv: fickans åtta hörn räknas tillbaka med NC:ns formel (rbeTillProgram) och ska vara
 * vår ficka inom 0,05 mm, annars skrivs inget. Allt som inte är exakt detta mönster ger fel med orsak.
 */
export function rbeSagficka(k: Extract<Komponent, { typ: 'ficka' }>, del: Del, xOff: number): MakroAnrop[] {
  if (k.oar?.length) nej('ficka med ö (tapp) – inte uttryckt');
  if ((k.vaggVinkel ?? 0) !== 0) nej('ficka med lutande väggar – inte uttryckt');
  const n = unit(riktningDelTillProgram(k.golv.N, del));
  if (Math.abs(n[2]) > 1e-6)
    nej(
      'fickans golv lutar mot Z: WuPWorks gör sådana med t5Rbe2 + t5FrTa/102 (uterumxtakstolarx2026x11.MPR rad 355, fronstolpe_test2xxxCopy.MPR rad 355), där origo och KP[7] (−11,41 / 0 / 113,04) följer WuPWorks egen BTL-tolkning och inte går att härleda ur geometrin – inte uttryckt (§7.4)',
    );
  if (k.vaggplan) nej('fickans väggar står inte vinkelrätt mot golvet – inte uttryckt (§7.4)');
  const kontur = k.kontur.map((p) => delTillProgram(p, del));
  const h = del.hojd;
  const uppe = (p: Vek3): boolean => Math.abs(p[2] - h) < 0.01;
  const nere = (p: Vek3): boolean => Math.abs(p[2]) < 0.01;
  if (kontur.length !== 4 || !kontur.every((p) => uppe(p) || nere(p)))
    nej('fickan med vridet golv går inte genom hela höjden: bara fågelmunnen genom hela höjden (MAnus_ahlstrand.MPR rad 561) är kartlagd för t5Rbe2 – inte uttryckt (§7.4)');
  // Kanterna: två lodräta (väggarna vid golvets ändar) och två vågräta (över- och undersidan).
  let vaggarSlutna = true;
  let ytorOppna = true;
  let langd = 0;
  for (let i = 0; i < 4; i++) {
    const a = kontur[i];
    const b = kontur[(i + 1) % 4];
    if (uppe(a) === uppe(b)) {
      ytorOppna &&= k.oppen[i];
      langd = Math.hypot(b[0] - a[0], b[1] - a[1]);
    } else {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.01) nej('fickans väggar är inte lodräta – inte uttryckt (§7.4)');
      vaggarSlutna &&= !k.oppen[i];
    }
  }
  if (!ytorOppna) nej('fickan med vridet golv är sluten upptill eller nedtill – inte uttryckt (§7.4)');
  if (!vaggarSlutna)
    nej(
      'fickan med vridet golv är öppen mot en ände: WuPWorks gör den med t5Rbe2 + t5FrTa/102 (MAnus_ahlstrand.MPR rad 840), där origo och KP[7] = 113,04 följer WuPWorks BTL-tolkning (P11/sin P07) och inte går att härleda ur geometrin – inte uttryckt (§7.4)',
    );
  if (Math.round(k.djup * 100) / 100 > RBE_SAGFICKA_MAX_DJUP)
    nej(`sågfickan i t5Rbe2:s ram är ${k.djup.toFixed(2)} mm djup, djupare än WuPWorks största ${RBE_SAGFICKA_MAX_DJUP} mm (MAnus_ahlstrand.MPR rad 642) – inte uttryckt (§7.4)`);
  const spri = n[1] > 0 ? 4 : 2;
  const { alfa, gamma } = rbeVinklar(n, spri);
  const mitt: Vek3 = [kontur.reduce((s, p) => s + p[0], 0) / 4, kontur.reduce((s, p) => s + p[1], 0) / 4, h / 2];
  const ram: Rbe2Ram = { o: [mitt[0] + n[0] * k.djup, mitt[1] + n[1] * k.djup, mitt[2]], alfa, gamma, delta: 180 };
  // Självkontroll: NC:ns hörn (KP[5–7] = 0, ±KP[53]/2, ±KP[54]/2, z = 0 och −KP[32]) ska vara fickans hörn.
  const lokala: Vek3[] = [];
  for (const z of [0, -k.djup]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) lokala.push([(sx * h) / 2, (sy * langd) / 2, z]);
  const nc = lokala.map((p) => rbeTillProgram(p, ram, spri));
  const vara = [...kontur, ...kontur.map((p): Vek3 => [p[0] + n[0] * k.djup, p[1] + n[1] * k.djup, p[2]])];
  for (const p of vara)
    if (!nc.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.05))
      nej(`självkontroll: t5Rbe2-ramen (alfa ${alfa}, gamma ${gamma}) ger inte fickans hörn ${p.map((v) => v.toFixed(2)).join('/')} – inte uttryckt`);
  const xs = nc.map((q) => q[0]);
  const rbe: MakroAnrop = {
    typ: 'makro',
    makro: 't5Rbe2',
    wz: 21,
    s: '0',
    f: '1',
    kp: [kp(1, 0), kp(5, ram.o[0] + xOff), kp(6, ram.o[1]), kp(7, ram.o[2]), kp(11, 10), kp(13, alfa), kp(14, gamma), kp(70, ram.delta)],
  };
  const fr = frTaAnrop({
    del,
    xOff,
    wz: 21,
    spri,
    p: [0, 0, 0],
    djup: k.djup,
    i: 121,
    r: HORNRADIE_TA,
    l: h,
    b: langd,
    alp: 0,
    quad: Math.max(...xs) - Math.min(...xs),
    tfschn: 2,
    lokal: true,
  });
  return [rbe, fr];
}

/** Borrning (eller cirkelfräsning) → t5FrTa: djupet negativt, i = 211, r = Ø/2, l = b = Ø [V korpus §5.3]. */
function borrAnrop(k: Extract<Komponent, { typ: 'borr' }>, bana: Bana, del: Del, xOff: number): MakroAnrop {
  const wz = bana.verktyg.nr;
  if (!FRTA_VERKTYG.has(wz)) nej(`borrning med verktyg ${wz} – WuPWorks använder inte t5FrTa med det verktyget`);
  const axel = unit(riktningDelTillProgram(k.cyl.axel, del));
  const spri = spriFor([-axel[0], -axel[1], -axel[2]]);
  if (spri === null) nej('sned borrning (WuPWorks: t5Rbe2 + borr) – inte uttryckt (§7.4)');
  if (spri! >= 5) nej('borrning i delens ände (spri 5/6) – inte uttryckt');
  const start = delTillProgram(k.cyl.start, del);
  const ram = ytram(spri!, del);
  const p = ytpunkt(spri!, del, start[0], ram.v(start));
  let djup = k.cyl.djup;
  if (bana.ofullstandig?.typ === 'kapat') djup = bana.ofullstandig.till;
  const d = k.cyl.diameter;
  return frTaAnrop({ del, xOff, wz, spri: spri!, p, djup: -djup, i: 211, r: d / 2, l: d, b: d, alp: 0, quad: d, tfschn: 0 });
}

// ── Märkning → t5Mpl_3 ───────────────────────────────────────────────────────

const MARKARE_SPRI: Record<number, number> = { 31: 1, 32: 4, 34: 2 };

function mplAnrop(k: Extract<Komponent, { typ: 'markering' }>, bana: Bana, del: Del, xOff: number): MakroAnrop[] {
  const wz = bana.verktyg.nr;
  const spri = MARKARE_SPRI[wz];
  if (spri === undefined) nej(`märkning med verktyg ${wz} – bara markerarna 31/32/34 finns i korpusen`);
  if (k.text) nej('märkning med text (KN-skrivaren, t5Kn_3) – inte uttryckt (§7.4)');
  return k.linjer.map((l) => {
    const a = delTillProgram(l.a, del);
    const e = delTillProgram(l.e, del);
    return {
      typ: 'makro',
      makro: 't5Mpl_3',
      wz,
      ...matning(wz),
      kp: [
        kp(2, del.langd), kp(3, del.bredd), kp(4, del.hojd),
        kp(5, a[0] + xOff), kp(6, a[1]), kp(7, a[2]),
        kp(21, e[0] + xOff), kp(22, e[1]), kp(23, e[2]),
        kp(33, 1122),
        kp(1, 0),
        kp(28, spri),
      ],
    };
  });
}

// ── Bearbetning → anrop ──────────────────────────────────────────────────────

interface Snittroll {
  /** 'start'/'slut' = delens kap (KP[90] 1/2 resp. 11/12), annars null. */
  ande: 'start' | 'slut' | null;
  sg?: Sagsnitt;
}

interface ByggPost extends MprPost {
  roll?: Snittroll;
}

/** Komponent + CAM:s banor → anrop. */
function komponentAnrop(k: Komponent, del: Del, xOff: number, grupp: number): { anrop: MakroAnrop[]; roll?: Snittroll; roller?: Snittroll[]; varning?: string } {
  // MPR-skrivaren har ännu inget anrop för färdigfräsning med 65 i den här strategin.
  const r = camKomponent(k, del, { tvasidigFrasning: false, slutkap: grupp === 1 });
  if (!r.ok) nej(`CAM: ${r.orsak}`);
  const banor = r.banor.filter((b) => b.ofullstandig?.typ !== 'overhoppad');
  if (!banor.length) return { anrop: [] }; // överhoppad som WuPWorks (09 §1.2): inget anrop
  const bana = verktygFor(banor, k.kalla);
  switch (k.typ) {
    case 'snitt': {
      const R = delTillProgram(k.plan.R, del);
      const N = unit(riktningDelTillProgram(k.plan.N, del));
      const inom = k.inom ? { plan: k.inom.plan.map((p) => ({ R: delTillProgram(p.R, del), N: unit(riktningDelTillProgram(p.N, del)) })) } : undefined;
      if (bana.bryggor?.length) {
        if (bana.verktyg.nr !== 20) nej(`hållbryggor med verktyg ${bana.verktyg.nr} saknar verifierat MPR-anrop (§7.4)`);
        const delsnitt = bryggSnitt(R, N, inom, bana.bryggor, del, xOff);
        return {
          anrop: delsnitt.map((x) => sgAnrop(x, del)),
          roller: delsnitt.map((x) => ({ ande: null, sg: x })),
          varning: `${k.kalla}: ${delsnitt.length} t5Sg_3 med ${bana.bryggor.length} hållbrygga/-or (kilpar) – delsnitt som slutar inne i delen är inte maskinprovade [T]`,
        };
      }
      if (bana.verktyg.nr === 21) return { anrop: [sgPpAnrop(langdsnitt(R, N, inom, del, xOff), del)] };
      if (bana.verktyg.nr !== 20) nej(`snitt med verktyg ${bana.verktyg.nr} – inte uttryckt (§7.4)`);
      const s = sagsnitt(R, N, inom, del, xOff);
      const avskiljande = !k.inom && Math.abs(N[0]) >= 0.1;
      const ande = avskiljande && grupp === 2 ? 'start' : avskiljande && grupp === 1 ? 'slut' : null;
      return { anrop: [sgAnrop(s, del)], roll: { ande, sg: s } };
    }
    case 'ficka':
      return fickAnrop(k, bana, del, xOff);
    case 'borr':
      return { anrop: [borrAnrop(k, bana, del, xOff)] };
    case 'markering':
      return { anrop: mplAnrop(k, bana, del, xOff) };
  }
}

/** Start-/slutkapet planeraren lägger till (plan.ts autoKap): rakt snitt vid x = 0 resp. x = längd. */
function autokapKomponent(del: Del, slut: boolean): Komponent {
  const x = slut ? del.langd : 0;
  return { typ: 'snitt', plan: { R: [x, del.btlHojd / 2, del.btlBredd / 2], N: slut ? [1, 0, 0] : [-1, 0, 0] }, kalla: slut ? '1-010-auto' : '2-010-auto' };
}

function satt(a: MakroAnrop, n: number, v: number, heltal?: boolean): void {
  const k = a.kp.find((x) => x.n === n);
  if (!k) throw new Error(`${a.makro} saknar KP[${n}]`);
  k.v = rnd(v);
  if (heltal) k.heltal = true;
  else delete k.heltal;
}
const varde = (a: MakroAnrop, n: number): number => a.kp.find((x) => x.n === n)!.v;

// ── Råämne ───────────────────────────────────────────────────────────────────

function byggRamne(delar: PlanDel[], fel: string[], varningar: string[]): MprRamneResultat {
  const plan = planeraRamne(delar);
  for (const f of plan.fel) fel.push(`plan: ${f}`);
  const ansk = param('ANSKARNING');
  const kerf = param('SAG_KERF');
  const resultat: MprDelResultat[] = [];
  for (const pd of delar) {
    const del = pd.del;
    const xOff = pd.offset - ansk;
    const vand = vandningFor(del);
    const efter = new Set(vand?.efter ?? []);
    const poster: ByggPost[] = [];
    const planerade = plan.bearbetningar.filter((b) => b.id.startsWith(`${del.id}:`));
    let vandInlagd = false;
    for (const pb of planerade) {
      const auto = pb.id === `${del.id}:startkap` || pb.id === `${del.id}:slutkap`;
      const op = auto ? undefined : del.bearbetningar.find((b) => b.id === pb.id);
      const sen = vand !== undefined && (efter.has(pb.id) || pb.id === `${del.id}:slutkap` || (op !== undefined && op.grupp === 1 && (op.process === 10 || op.process === 11)));
      if (sen && !vandInlagd && vand) {
        vandInlagd = true;
        // t5Uk_3 (UK5_3.mpr): KP[2] = råämnets längd, KP[80] ANSCHN = råämnets anskärning = första delens läge
        // [V 140x140kiltakstol.MPR, 16_16Binderpfetten.MPR, AKN__8000_8000__p1.mpr: KP[80] = första startkapets X].
        // t5Uk_3 N0082 mäter om balken med den (P8[1] = MESS.X − KP[80]).
        poster.push({
          anrop: {
            typ: 'makro',
            makro: 't5Uk_3',
            kp: [kp(1, 0), kp(2, plan.ralangd), kp(3, del.bredd), kp(4, del.hojd), kp(33, MATERIAL_INDEX), kp(79, vand.vinkel), kp(80, delar[0].offset)],
          },
          info: { delId: del.id, text: `vändning ${vand.vinkel}° (t5Uk_3)` },
        });
      }
      const d = sen && vand ? vand.del : del;
      const info: MprAnropInfo = { delId: del.id, nyckel: auto ? 'auto' : pb.nyckel, text: pb.text };
      try {
        let komponenter: Komponent[];
        let grupp: number;
        if (auto) {
          komponenter = [autokapKomponent(d, pb.id.endsWith('slutkap'))];
          grupp = pb.id.endsWith('slutkap') ? 1 : 2;
        } else {
          const o = sen && vand ? (vand.del.bearbetningar.find((b) => b.id === pb.id) ?? op) : op;
          if (!o) nej(`bearbetningen ${pb.id} finns inte i delen`);
          const pg = processgeometri(o!, d);
          if ('fel' in pg) nej(pg.fel);
          komponenter = (pg as { komponenter: Komponent[] }).komponenter;
          grupp = o!.grupp;
        }
        for (const k of komponenter) {
          try {
            const r = komponentAnrop(k, d, xOff, grupp);
            r.anrop.forEach((a, j) => poster.push({ anrop: a, info, roll: r.roller?.[j] ?? r.roll }));
            if (r.varning) varningar.push(`Del ${del.id} (${del.namn}): ${r.varning}`);
          } catch (e) {
            if (!(e instanceof InteUttryckbar)) throw e;
            poster.push({ fel: `${pb.nyckel} ${k.kalla}: ${e.message}`, info });
          }
        }
      } catch (e) {
        if (!(e instanceof InteUttryckbar)) throw e;
        poster.push({ fel: `${pb.nyckel}: ${e.message}`, info });
      }
    }
    // KP[90] trenn [V Variablenbelegung N0090]: första kapet i början 1, övriga i början 2, sista kapet i slutet 11,
    // övriga i slutet 12, resten 0.
    const start = poster.filter((p) => p.roll?.ande === 'start');
    const slut = poster.filter((p) => p.roll?.ande === 'slut');
    start.forEach((p, i) => satt(p.anrop!, 90, i === 0 ? 1 : 2));
    slut.forEach((p, i) => satt(p.anrop!, 90, i === slut.length - 1 ? 11 : 12));
    // KP[65] quad_l (sg5_3 "Quader"; t5Sg_3 N1441–N1632 spänner utanför den): kerf + snittets utsträckning för snitt i
    // delen; slutkapet: kerf + det som bearbetas efter det i delens ände [V uterumxtakstolarx2026x10.MPR rad 711:
    // 32,4 = 5,4 + 27]; startkapet: kerf [V samma fil rad 157] (§7.3).
    poster.forEach((p, i) => {
      if (!p.anrop || p.anrop.makro !== 't5Sg_3' || !p.roll?.sg) return;
      let q = kerf;
      if (p.roll.ande === 'slut' && varde(p.anrop, 90) === 11) {
        const slutX = pd.offset + del.langd;
        for (const e of poster.slice(i + 1)) {
          if (!e.anrop || e.anrop.makro !== 't5FrTa') continue;
          const xm = varde(e.anrop, 5);
          const ut = varde(e.anrop, 65) / 2;
          q = Math.max(q, kerf + slutX - (xm - ut));
        }
      } else if (p.roll.ande === null) q = kerf + (p.roll.sg.xMax - p.roll.sg.xMin);
      satt(p.anrop, 65, q);
    });
    resultat.push({ delId: del.id, namn: del.namn, langd: del.langd, offset: pd.offset, poster });
    for (const p of poster) if (p.fel) fel.push(`Del ${del.id} (${del.namn}): ${p.fel}`);
  }
  for (const v of plan.varningar) varningar.push(v);
  const forsta = delar[0].del;
  const sista = delar[delar.length - 1];
  const ef: MakroAnrop = { typ: 'makro', makro: 't5Ef_3', kp: [kp(1, 100), kp(2, plan.ralangd), kp(3, forsta.bredd), kp(4, forsta.hojd), kp(33, MATERIAL_INDEX)] };
  const rt: MakroAnrop = {
    typ: 'makro',
    makro: 't5Rt_3',
    // KP[19] lx_n = sista delens slut (utan efterföljande kerf) [V uterumxtakstolarx2026x10.MPR: 4834,70 = slutkapets X].
    kp: [kp(1, 101), kp(2, plan.ralangd), kp(3, forsta.bredd), kp(4, forsta.hojd), kp(33, MATERIAL_INDEX), kp(19, sista.offset + sista.del.langd)],
  };
  return { plan, ef, rt, delar: resultat };
}

/**
 * Råämnen (varje med delarna i körordning, nastning.ts) → MPR-program. Programmet är null om någon komponent inte kan
 * uttryckas; `ramnen` innehåller ändå allt som kunde skrivas (för jämförelse), och `fel` varför resten inte kunde.
 */
export function mprFranRamnen(ramnen: PlanDel[][]): MprFranPlan {
  const fel: string[] = [];
  const varningar: string[] = [];
  const rr = ramnen.map((delar) => byggRamne(delar, fel, varningar));
  numrera(rr);
  const allaSg = rr.flatMap((r) => r.delar.flatMap((d) => d.poster.map((p) => p.anrop).filter((a): a is MakroAnrop => a?.makro === 't5Sg_3')));
  const forstaSg = allaSg[0];
  const einst: MprUtAnrop = {
    typ: 'einst',
    // n_sg_* = första sågningens spri/alfa/gamma [V 688 av 689 filer]; utan sågning skrivs de inte [V Dxlger49.MPR].
    va: [
      'Version 400',
      ...(forstaSg ? ['nextRoh 0', `n_sg_alp ${varde(forstaSg, 13).toFixed(2)}`, `n_sg_gam ${varde(forstaSg, 14).toFixed(2)}`, `n_sg_spr ${varde(forstaSg, 28)}`] : []),
      `UPGVersionWBx ${UPG_VERSION_WBX}`,
      `UPGVersionWBZ150 ${UPG_VERSION_WBZ150}`,
      'lfd 1',
    ],
  };
  const abtr: MprUtAnrop = { typ: 'abtr', va: ['XA 0.00', 'YA 0.00', 'ZY 0.00', 'EM 0', 'lfd 32767'] };
  const anrop: MprUtAnrop[] = [einst];
  for (const r of rr) {
    anrop.push(r.ef, r.rt);
    for (const d of r.delar) for (const p of d.poster) if (p.anrop) anrop.push(p.anrop);
  }
  anrop.push(abtr);
  const f = rr[0]?.plan;
  const program = fel.length || !f ? null : { lx: varde(rr[0].ef, 2), by: varde(rr[0].ef, 3), hz: varde(rr[0].ef, 4), anrop };
  return { program, ramnen: rr, fel, varningar };
}

/**
 * Andra passet: löpnummer, nästa sågning och avlämningen (§5.4–§5.6):
 *  - lfd (KP[1]) räknas från 102 i varje råämne efter t5Ef_3 = 100 och t5Rt_3 = 101; en senare dels startkap som
 *    planeraren slår ihop med föregående slutkap tar ändå ett nummer [V uterumxtakstolarx2026x10.MPR: 106 → 108].
 *  - t5Sg_3 KP[85–87] = nästa sågnings spri/alfa/gamma i råämnet; ingen nästa: 1, "90", "90" [V samma fil rad 1779].
 *  - Före varje del: .32drive_savepos + t5Ls_3 sist (ls5_3.mpr); KP[17]/[18] = nästa dels längd och snittart när nästa
 *    del börjar med en sågning, och då KP[88] = 1 på delens sista sågning [V korpus: 1 139 + 605 + 241 Ls].
 */
function numrera(rr: MprRamneResultat[]): void {
  // (posterna bär sin roll från byggRamne)
  for (const r of rr) {
    let lfd = 102;
    const sg: MakroAnrop[] = [];
    r.delar.forEach((d, di) => {
      // En senare dels startkap som WuPWorks slår ihop med föregående dels slutkap tar ändå ett nummer; gör vår plan
      // kapet (BTL:s eget 2-010) räknas det som vanligt.
      if (di > 0 && !d.poster.some((p) => p.roll?.ande === 'start')) lfd++;
      for (const p of d.poster) {
        if (!p.anrop) continue;
        satt(p.anrop, 1, lfd++);
        if (p.anrop.makro === 't5Sg_3') sg.push(p.anrop);
      }
      // Avlämningen.
      const nasta = r.delar[di + 1];
      const nastaForsta = nasta?.poster.find((p) => p.anrop)?.anrop;
      const sgLsSg = nastaForsta?.makro === 't5Sg_3';
      const del = d.poster.find((p) => p.anrop?.kp.some((x) => x.n === 3))?.anrop;
      const ls: MakroAnrop = {
        typ: 'makro',
        makro: 't5Ls_3',
        kp: [
          kp(2, d.langd),
          kp(3, del ? varde(del, 3) : r.ef.kp[2].v),
          kp(4, del ? varde(del, 4) : r.ef.kp[3].v),
          kp(33, MATERIAL_INDEX),
          kp(1, lfd++),
          kp(68, 0),
          kp(69, 0),
          kp(82, 4),
          kp(84, 0),
          kp(88, 0),
          kp(16, 1),
          sgLsSg ? kp(17, nasta!.langd) : kp(17, 0, true),
          kp(18, sgLsSg ? varde(nastaForsta!, 90) : 0),
          kp(98, 0),
          kp(99, 0),
          kp(100, 0),
        ],
      };
      if (sgLsSg) {
        const sistaSg = [...d.poster].reverse().find((p) => p.anrop?.makro === 't5Sg_3')?.anrop;
        if (sistaSg) satt(sistaSg, 88, 1);
      }
      d.poster.push({ anrop: { typ: 'makro', makro: '.32drive_savepos', kp: [] }, info: { delId: d.delId, text: 'savepos' } });
      d.poster.push({ anrop: ls, info: { delId: d.delId, text: 'avlämning (t5Ls_3)' } });
    });
    sg.forEach((a, i) => {
      const n = sg[i + 1];
      if (n) {
        satt(a, 85, varde(n, 28));
        satt(a, 86, varde(n, 13));
        satt(a, 87, varde(n, 14));
      }
    });
  }
}
