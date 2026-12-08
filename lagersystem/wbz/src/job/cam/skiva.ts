/**
 * Skivfräsen: 102 (Ø300 × 50 på vinkelaggregatet, plats 2) ovanifrån och från sidorna, 62 (underflurens skiva) underifrån.
 * WuPWorks förstaval för fickor (WupworksWZ.ini [PAF] WK215 = 1, 09 §6): rektangulär, plan ficka som går genom hela
 * tvärmåttet i skivans plan (102 spri 1 l = by i 1238 av 1247 anrop, spri 4 l = hz i 552 av 574, 62 spri 3 i 36 av 36).
 *
 * Strategi (t5FrTa → t5FrRaum_Sp124 / t5FrRaum_Sp3, förenklad):
 *  - skivans axel t vågrät och vinkelrät mot golvets normal och mot fickans genomgående riktning u (102: via C2,
 *    vanligen t längs balken, KP69 = 90; 62 har ingen C-axel: t längs balken [T]);
 *  - drag längs u genom hela delen, skivan in och ut utanför delen (navet följer i det skivan redan tagit, ingen dykning),
 *    sicksack med steg ≤ 45 mm längs t; skivans sidor ger väggarna (skarpa hörn mot golvet), periferin golvet;
 *  - djup ≤ maxDjup (102: 91 = EffectiveRadius, t5FrTa N0321–N0325), 62 ≤ 54 (NO002.MPR: 95 kapat till 54);
 *    102 djupare (≤ 240) bara när fickan är öppen mot delens ände (KP97 "Freischneiden", t5FrRaum_Sp124 N0229–N0246):
 *    dragen börjar vid den öppna änden och aggregatet står på den sidan.
 */

import type { Del, Vek3 } from '../del.ts';
import type { CamResultat } from '../komponent.ts';
import { add, dot, mul } from '../processer/vektor.ts';
import { param } from '../../model/parametrar.ts';
import { fmt } from '../instr.ts';
import { verktyg, type Verktyg } from '../maskindata.ts';
import { spindelAxlar, underflurAxlar, type Axelmal } from './kinematik.ts';
import { Banbyggare, kontrolleraLage } from './bygg.ts';
import { ladaFor } from './sag.ts';
import { efterSlutkapEllerFel, husKrock, markeraEfterSlutkap, moturs, riktningFor, type Fickmal } from './fras.ts';
import { iPolygon, ladaUtstrackning, till3, type P2 } from './plangeometri.ts';
import type { Bana, Ofullstandig } from './banor.ts';

// SKIVA_BAKANDE_EFTER_SLUTKAP definieras i fras.ts (gäller alla aggregat, inte bara skivan).

/** 62 underifrån: största djup i korpusen (NO002.MPR rad 258/355/452, 09 §5). */
export const SKIVA_62_DJUP = 54;
/** 102 med Freischneiden mot en ände: största observerade djup (09 §6). */
export const SKIVA_FRISKAR_DJUP = 240;
const STEG = 45; // sidosteg längs t (skivbredd 50) [T]
const FRI = 5; // skivan fri från delen längs u före/efter draget

/** Skivfräsens djupgräns för fickan (utan Freischneiden). */
export function skivgrans(v: Verktyg): number {
  return v.nr === 62 ? SKIVA_62_DJUP : (v.maxDjup ?? v.skarlangd);
}

/**
 * Ficka med skivfräsen. null = fickan har inte skivans form (då gäller fräsarna). `kap` = kapa djupet till gränsen
 * och flagga (09 §1.2) i stället för att avvisa.
 */
export function skivficka(f: Fickmal, del: Del, kap = false): CamResultat<Bana> | null {
  const rikt = riktningFor(f.bas.n);
  if (rikt === 'snett' || f.oar.length || Math.abs(f.vaggVinkel) > 0.5) return null;
  const v = verktyg(rikt === 'under' ? 62 : 102);
  const { p: K, o: oppen } = moturs(f.kontur, f.oppen);
  if (K.length !== 4) return null;
  for (let i = 0; i < 4; i++) {
    const a = sub2(K[(i + 1) % 4], K[i]);
    const b = sub2(K[(i + 2) % 4], K[(i + 1) % 4]);
    if (Math.abs(a[0] * b[0] + a[1] * b[1]) > 1e-3 * Math.hypot(...a) * Math.hypot(...b)) return null;
  }
  const lada = ladaFor(del);
  let sist: string | null = null;
  // u längs kant 0 eller kant 1; kanterna vinkelräta mot u (dragens ändar) ska vara öppna och utanför delen.
  for (const k0 of [0, 1]) {
    const L0 = Math.hypot(...sub2(K[k0 + 1], K[k0]));
    const u2: P2 = [(K[k0 + 1][0] - K[k0][0]) / L0, (K[k0 + 1][1] - K[k0][1]) / L0];
    const t2: P2 = [-u2[1], u2[0]];
    const u3 = till3d(u2, f);
    const t3 = till3d(t2, f);
    if (Math.abs(t3[2]) > 1e-3) continue; // skivans axel måste vara vågrät (C2)
    if (v.nr === 62 && Math.abs(t3[0]) < 1 - 1e-6) continue; // underfluren har ingen C-axel
    const andar = [(k0 + 1) % 4, (k0 + 3) % 4];
    if (!andar.every((i) => oppen[i])) continue;
    const [kuLo, kuHi] = omfang(K, u2);
    const o = dot(f.bas.o, u3);
    const [luLo, luHi] = ladaUtstrackning(lada, u3).map((x) => x - o);
    if (kuLo > luLo + 0.5 || kuHi < luHi - 0.5) continue; // går inte genom hela tvärmåttet
    const [ta, tb] = omfang(K, t2);
    // Väggarna (kanterna längs u) och vilken av dem som är öppen mot delens ände (Freischneiden).
    const vaggLo = K.findIndex((_, i) => Math.abs(dotp(t2, K[i]) - ta) < 1e-6 && Math.abs(dotp(t2, K[(i + 1) % 4]) - ta) < 1e-6);
    const vaggHi = K.findIndex((_, i) => Math.abs(dotp(t2, K[i]) - tb) < 1e-6 && Math.abs(dotp(t2, K[(i + 1) % 4]) - tb) < 1e-6);
    const oppLo = vaggLo >= 0 && oppen[vaggLo];
    const oppHi = vaggHi >= 0 && oppen[vaggHi];
    const [ltLo, ltHi] = ladaUtstrackning(lada, t3).map((x) => x - dot(f.bas.o, t3));
    const andeLo = oppLo && ta <= ltLo + 0.5;
    const andeHi = oppHi && tb >= ltHi - 0.5;
    const bredd = v.langd;
    if (tb - ta < bredd - 1e-6 && !oppLo && !oppHi) {
      sist = `${f.text}: fickan (${fmt(tb - ta)} mm) är smalare än skivfräsen ${v.nr} (${fmt(bredd)} mm)`;
      continue;
    }
    // Djupet.
    const grans = skivgrans(v);
    const friskar = v.nr === 102 && (andeLo || andeHi);
    let djup = f.djup;
    let ofull: Ofullstandig | undefined;
    const maxD = friskar ? SKIVA_FRISKAR_DJUP : grans;
    if (djup > maxD + 1e-6) {
      if (!kap) {
        sist = `${f.text}: djupet ${fmt(djup)} mm är större än skivfräsen ${v.nr} når (${fmt(maxD)} mm${friskar ? ', Freischneiden mot änden' : ''})`;
        continue;
      }
      ofull = { typ: 'kapat', fran: djup, till: maxD, text: `djupet kapat från ${fmt(djup)} till ${fmt(maxD)} mm (skivfräsen ${v.nr}, som WuPWorks)` };
      djup = maxD;
    }
    // Dragens lägen längs t: skivan [c − 25, c + 25] inom [ta, tb] (öppna väggar får gå utanför).
    let c0 = ta + bredd / 2;
    let c1 = tb - bredd / 2;
    if (c1 < c0) [c0, c1] = oppLo ? [c1, c1] : [c0, c0];
    const n = Math.max(1, Math.ceil((c1 - c0) / STEG));
    let lagen = Array.from({ length: n + 1 }, (_, i) => c0 + ((c1 - c0) * i) / n);
    if (n === 0 || c1 === c0) lagen = [c0];
    // Freischneiden: börja vid den öppna änden; aggregatet (C-axeln) på den sidan.
    const fran = friskar && andeHi && !andeLo ? -1 : 1;
    if (fran < 0) lagen.reverse();
    // Aggregatet (C-axeln) uppströms och skivan nedströms (programmets −xr = maskinens +s), bort från 210:s spännare
    // (09 §7: 210 är alltid stängd vid fräsning); Freischneiden bestämmer sidan själv.
    const ned: Vek3 = t3[0] <= 0 ? t3 : mul(t3, -1);
    const riktningar: Vek3[] = friskar ? [mul(t3, fran)] : [ned, mul(ned, -1)];
    const R = v.diameter / 2;
    const golv = (h: number): number => f.djup - djup + h; // höjd över det ursprungliga golvet
    const uS = luLo - R - FRI;
    const uE = luHi + R + FRI;
    const bort = (p: Vek3): boolean => {
      const q: Vek3 = [p[0] - f.bas.o[0], p[1] - f.bas.o[1], p[2] - f.bas.o[2]];
      if (dot(q, f.bas.n) < golv(0) - 0.1) return false;
      const q2: P2 = [dot(q, f.bas.e1), dot(q, f.bas.e2)];
      return iPolygon(q2, utvidgad(K, oppen, 400));
    };
    for (const tdir of riktningar) {
      const centrum = (tt: number, uu: number, h: number): Vek3 => add(till3(add2(mul2(t2, tt), mul2(u2, uu)), f.bas), mul(f.bas.n, golv(0) + R + h));
      // 62: spetsen = skivans överkant (en radie från centrum mot golvet); 102: skivans bortre sida längs t.
      const mal = (c: Vek3): Axelmal => (v.nr === 62 ? underflurAxlar(v, { spets: add(c, mul(f.bas.n, -R)) }) : spindelAxlar(v, { spets: add(c, mul(tdir, v.langd / 2)), riktning: tdir, cNara: param('GEO_C2_GND') }));
      const hFri = djup + (rikt === 'under' ? 7.5 : param('ANFAHR_Z'));
      // Underfluren: skivan når inte under balken i grundläget (Z3 ≤ 158) – den kommer in och går ut på baksidan
      // (Y3:s grundläge ligger bakom balken), alltså ett jämnt antal drag med start där y är minst.
      let [uA, uB] = [uS, uE];
      if (v.nr === 62) {
        if (u3[1] > 0 === false) [uA, uB] = [uE, uS];
        if (lagen.length % 2 === 1) lagen = [...lagen, lagen[lagen.length - 1]];
      }
      const drag: { g01: boolean; c: Vek3 }[] = [];
      lagen.forEach((tt, i) => {
        const [a, b] = i % 2 === 0 ? [uA, uB] : [uB, uA];
        if (i === 0) {
          if (v.nr !== 62) drag.push({ g01: false, c: centrum(tt, a, hFri) });
          drag.push({ g01: false, c: centrum(tt, a, 0) });
        } else drag.push({ g01: true, c: centrum(tt, a, 0) });
        drag.push({ g01: true, c: centrum(tt, b, 0) });
      });
      if (v.nr !== 62) drag.push({ g01: false, c: add(drag[drag.length - 1].c, mul(f.bas.n, hFri)) });
      let fel: string | null = null;
      const refFor = (c: Vek3): Vek3 => add(c, mul(tdir, -((v.hVersats ?? 0) + v.langd / 2)));
      for (const d of drag) {
        const m = mal(d.c);
        fel = kontrolleraLage(m.ax);
        if (fel) {
          fel = `${f.text}: skivfräsen ${v.nr}, ${fel}`;
          break;
        }
        if (v.nr === 102) {
          fel = husKrock(v, refFor(d.c), lada, f.text, bort);
          if (fel) break;
        }
      }
      // Råämnets rest bakom bakänden längs HELA dragen (huset, armen och 202-utgången), inte bara i dragens ändar: dragen
      // börjar och slutar vid sidan av balken, så huset passerade resten mitt i draget utan att det märktes
      // [V: KLYKA-TEST-10 #0, 4-032-1 Freischneiden mot bakänden – tvillingen: "aggregathuset till verktyg 102 i trä"].
      const rest = fel || v.nr !== 102 ? { efter: false as const } : efterSlutkapEllerFel(drag.map((d) => ({ v, ref: refFor(d.c), t: tdir })), del, `${f.text}: skivfräsen ${v.nr}`);
      if (fel || 'fel' in rest) {
        sist = fel ?? ('fel' in rest ? rest.fel : '');
        continue;
      }
      const text = `${f.text}: skivfräs ${v.nr} (Ø${fmt(v.diameter)} × ${fmt(bredd)}), ${lagen.length} drag, djup ${fmt(djup)}${friskar && djup > grans ? ', Freischneiden mot änden' : ''}${rest.efter ? ' (KP97 = 1)' : ''}${ofull ? ` – OFULLSTÄNDIG: ${ofull.text}` : ''}`;
      const bana = skivbana(v, drag.map((d) => ({ g01: d.g01, m: mal(d.c) })), text, ofull);
      return { ok: true, banor: [markeraEfterSlutkap(bana, rest)] };
    }
  }
  return sist === null ? null : { ok: false, orsak: sist };
}

function skivbana(v: Verktyg, drag: { g01: boolean; m: Axelmal }[], text: string, ofull?: Ofullstandig): Bana {
  const b = new Banbyggare();
  const f = v.maxMatning;
  if (v.enhet === 'underflur') {
    const z3Gnd = param('GEO_Z3_GND');
    b.g0({ Z3: z3Gnd }, undefined, 't5Parameter_3 N0170 V.S.Z3_GND', 'Underfluren ned till grundläget');
    b.ins({ typ: 'underflur', verktyg: v.nr, varv: v.varv, kalla: 't5FrTa N0738–N0740 → t5FrRaum_Sp3', text: `Underfluren: skivan ${v.nr} (motor 1), ${v.varv} 1/min` });
    b.g0({ Y3: drag[0].m.ax.Y3 }, drag[0].m.xrRef, 't5FrRaum_Sp3', 'G00 X Y3 till första draget (skivan bakom delen)');
    b.g0({ Z3: drag[0].m.ax.Z3 }, undefined, 't5FrRaum_Sp3', 'G00 Z3 upp till djupet (skivan bakom delen)');
    for (let i = 1; i < drag.length; i++) {
      const m = drag[i].m;
      if (drag[i].g01) b.g1({ Y3: m.ax.Y3, Z3: m.ax.Z3 }, m.xrRef, f, 't5FrRaum_Sp3 (förenklad)', 'G01 drag tvärs balken');
      else b.g0({ Y3: m.ax.Y3, Z3: m.ax.Z3 }, m.xrRef, 't5FrRaum_Sp3 (förenklad)', 'G00');
    }
    b.g0({ Z3: z3Gnd }, undefined, 't5Parameter_3 N0170', 'Underfluren ned till grundläget');
    b.g0({ Y3: param('GEO_Y3_GND') }, undefined, 't5FrvPP N0616 "G00 Y=V.S.Y3_GND"', 'Y3 till grundläget');
    b.ins({ typ: 'underflur', verktyg: v.nr, varv: 0, kalla: 's122_underflur.ts', text: 'Underfluren stopp och grundläge' });
    return b.bana(v, 'underflur', text, ofull);
  }
  b.ins({ typ: 'verktyg', nr: v.nr, kalla: '.wzw → .wz12t85', text: `Verktyg ${v.nr} ${v.text}` });
  b.ins({ typ: 'spindel', varv: v.varv, kalla: 't5FrTa (S-funktion, M3)', text: `Spindeln ${v.varv} 1/min` });
  b.g0({ Z2: param('GEO_SAKER_Z2') }, undefined, 't5FrTah N0011–N0012 (Überfahrhöhe)', 'Z2 upp innan C och Y ställs');
  b.g0({ Y1: drag[0].m.ax.Y1, C2: drag[0].m.ax.C2 }, drag[0].m.xrRef, 't5FrRaum_Sp124 (förenklad)', 'G00 X Y C till första draget');
  for (let i = 1; i < drag.length; i++) {
    const m = drag[i].m;
    if (drag[i].g01) b.g1({ Y1: m.ax.Y1, Z2: m.ax.Z2 }, m.xrRef, f, 't5FrRaum_Sp124 (förenklad)', 'G01 drag genom delen');
    else b.g0({ Y1: m.ax.Y1, Z2: m.ax.Z2 }, m.xrRef, 't5FrRaum_Sp124 (förenklad)', 'G00');
  }
  b.g0({ Z2: param('GEO_SAKER_Z2') }, undefined, 't5Spindel_auf_3 / t5Parameter_3 N0165', 'Spindeln upp till V.S.Z2_GND');
  return b.bana(v, 'spindel', text, ofull);
}

const sub2 = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul2 = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dotp = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
const till3d = (q: P2, f: Fickmal): Vek3 => add(mul(f.bas.e1, q[0]), mul(f.bas.e2, q[1]));

function omfang(K: P2[], r: P2): [number, number] {
  const v = K.map((p) => dotp(r, p));
  return [Math.min(...v), Math.max(...v)];
}

/** Konturen med de öppna kanterna förskjutna `d` mm utåt (för "redan bortfräst"-provet). */
function utvidgad(K: P2[], oppen: boolean[], d: number): P2[] {
  const ut = K.map((p) => [p[0], p[1]] as P2);
  K.forEach((_, i) => {
    if (!oppen[i]) return;
    const a = K[i];
    const b = K[(i + 1) % K.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const m: P2 = [((b[1] - a[1]) / L) * d, (-(b[0] - a[0]) / L) * d];
    ut[i] = add2(ut[i], m);
    ut[(i + 1) % K.length] = add2(ut[(i + 1) % K.length], m);
  });
  return ut;
}
