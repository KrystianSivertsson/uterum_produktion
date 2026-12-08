/**
 * Sågens färdriktning längs snittlinjen, som maskinens t5Sg_3 kör den [V UPG\t5Sg_3 N1322–N1394 och
 * t5SgFahrpunkte_1234/_4321/_1432/_4123/_2341/_3214, maskinkopian 2026-11-30]: makrot väljer i vilken ordning
 * KP-punkterna P1–P4 (11 §5.2: P1 = fram/uppe, P2 = fram/nere, P3 = bak/nere, P4 = bak/uppe) blir 1.–4. punkten.
 * 1. → 2. är insågningen (ned till djupet), 2. → 3. sågningen längs linjen på fullt djup och 3. → 4. utfarten
 * (Saegen von oben N0705–N0717, von hinten N0535–N0597, von vorn N0601–N0663).
 *
 * Ovanifrån (spri 1), N1323–N1353:
 *   P1x > P4x:  trenn 11 (bakre avskiljande snitt): gam 90 → 4321, annars 1234;
 *               annars, Keile zerkleinern (GED_131_Keil_aufsaegen P7[86] = 400 > 100 på WBZ:n, 04 §8): P1x − P4x > 300 → 4321,
 *               annars 1234 (utan Keile: trenn 2 och P1x − P4x > 300 → 4321);
 *   P1x ≤ P4x:  alp 90 och 0 < gam < 10 (flacka kärvar) → 4321, annars 1234.
 * Bakifrån (spri 2): alp 90 och P1x − 1500 > P2x → 3214, annars 4123. Framifrån (spri 4): samma villkor → 2341, annars 1432.
 * Ändarna (spri 5/6): 1234.
 */

import type { Vek3 } from '../del.ts';
import { param } from '../../model/parametrar.ts';
import '../maskindata.ts'; // definierar SAG_KEILE_ZERKLEINERN

export type Punktordning = readonly [number, number, number, number];

/** Makrots punktordning (index 1–4 i P1–P4), eller null för en spindelriktning makrot inte sågar (3 underifrån). */
export function sgPunktordning(spri: number, P: readonly [Vek3, Vek3, Vek3, Vek3], trenn: number, alp: number, gam: number): Punktordning | null {
  const [p1, p2, , p4] = P;
  const alp90 = alp + 0.1 > 90 && alp - 0.1 < 90;
  switch (spri) {
    case 1:
      if (p1[0] > p4[0]) {
        if (trenn === 11) return gam === 90 ? [4, 3, 2, 1] : [1, 2, 3, 4];
        if (param('SAG_KEILE_ZERKLEINERN') > 100) return p1[0] - p4[0] > 300 ? [4, 3, 2, 1] : [1, 2, 3, 4];
        return p1[0] - p4[0] > 300 && trenn === 2 ? [4, 3, 2, 1] : [1, 2, 3, 4];
      }
      return alp === 90 && gam > 0 && gam < 10 ? [4, 3, 2, 1] : [1, 2, 3, 4];
    case 2:
      return alp90 && p1[0] - 1500 > p2[0] ? [3, 2, 1, 4] : [4, 1, 2, 3];
    case 4:
      return alp90 && p1[0] - 1500 > p2[0] ? [2, 3, 4, 1] : [1, 4, 3, 2];
    case 5:
    case 6:
      return [1, 2, 3, 4];
    default:
      return null;
  }
}

/** Färdriktningen på fullt djup (2. → 3. punkten), normerad; null om makrot inte sågar snittet eller den saknar längd. */
export function sgFard(spri: number, P: readonly [Vek3, Vek3, Vek3, Vek3], trenn: number, alp: number, gam: number): Vek3 | null {
  const o = sgPunktordning(spri, P, trenn, alp, gam);
  if (!o) return null;
  const a = P[o[1] - 1];
  const b = P[o[2] - 1];
  const d: Vek3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  return l < 1e-6 ? null : [d[0] / l, d[1] / l, d[2] / l];
}

/**
 * Färdriktningen för ett snitt som vår CAM planerar (programramen): P1–P4 som MPR-skrivaren skulle skriva dem
 * (mpr/franplan.ts sagsnitt: fram = änden mot större Y, vid lika större X; uppe = mot större Z) ur snittlinjens två
 * ändar på ytan (`ytaA`, `ytaB`) och på djupet (`djupA`, `djupB`), sedan makrots regel. `in` = riktningen klingan går
 * in i materialet (−Z ovanifrån, −Y framifrån, +Y bakifrån). n = sågplanets normal (gam ur dess lutning).
 */
export function fardFor(inR: Vek3, n: Vek3, ytaA: Vek3, ytaB: Vek3, djupA: Vek3, djupB: Vek3, slutkap: boolean): Vek3 | null {
  const gam = Math.round((Math.acos(Math.min(1, Math.abs(n[2]))) * 180) / Math.PI * 100) / 100;
  if (inR[2] < -0.5) {
    // Ovanifrån: P1 = ytans ände mot större Y (vid lika större X), P2 under den, P3 under P4.
    const forstA = ytaA[1] > ytaB[1] + 0.005 || (Math.abs(ytaA[1] - ytaB[1]) <= 0.005 && ytaA[0] >= ytaB[0]);
    const [p1, p4, p2, p3] = forstA ? [ytaA, ytaB, djupA, djupB] : [ytaB, ytaA, djupB, djupA];
    const dx = p1[0] - p4[0];
    const alpRad = Math.atan2(p1[1] - p4[1], dx);
    let alp = Math.round(((alpRad * 180) / Math.PI) * 100) / 100;
    if (alp <= 0) alp += 180;
    if (Math.abs(dx) < 0.005) alp = 90;
    return sgFard(1, [p1, p2, p3, p4], slutkap ? 11 : 0, alp, gam);
  }
  if (Math.abs(inR[1]) > 0.5) {
    // Från sidan: djupet längs Y. Framifrån (in −Y) ligger P1/P2 på framsidan, bakifrån på djupet; uppe = större Z.
    const fram = inR[1] < 0;
    const [ya, yb, da, db] = ytaA[2] >= ytaB[2] ? [ytaA, ytaB, djupA, djupB] : [ytaB, ytaA, djupB, djupA];
    if (Math.abs(ya[2] - yb[2]) < 0.005) return null; // vågrät linje på sidan: makrots ordning beror på WuPWorks punktsortering [T]
    const P: [Vek3, Vek3, Vek3, Vek3] = fram ? [ya, yb, db, da] : [da, db, yb, ya];
    const alp = Math.abs(ya[0] - yb[0]) < 0.005 ? 90 : 0;
    return sgFard(fram ? 4 : 2, P, 0, alp, gam);
  }
  return null;
}
