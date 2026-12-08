/** 3/4-040 Drilling och 3/4-060 Marking. */

import type { Vek3 } from '../del.ts';
import type { Cylinder, Komponent, Processgeometri } from '../komponent.ts';
import { add, mul, neg, rad, unit, sub } from './vektor.ts';
import { bit, fel, iSidan, ingenAvverkning, inom, sp, utanfor, utgang, type Ctx } from './gemensam.ts';

/**
 * 3/4-040 Drilling (BTLSPEC s. 66–67). P03 = 0: hål i referenssidan vid (P01, P02), lutat P07 mot sidan i riktningen
 * P06 (grupp 4 från +x, grupp 3 från −x [T]). P03 ≠ 0: hål i ändytan – grupp 4 vid balkstart (x = 0), grupp 3 vid
 * x = P01, mitt i (P02 från referenskanten, P03 från referenssidan) [jamfor-btl-step.mjs rad 181–189; konfiguratorns
 * fothål, hsbBtlExporter.js rad 98–116]. P11 = DJUP vinkelrätt mot sidan/ändytan, P12 = DIAMETER (07 §6.2).
 * Lutande hål: cylindern börjar så långt utanför ytan att hela ingången ryms.
 */
export function borr040(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 0, 360);
  const p07 = inom(c, 'P07', 1, 179);
  const djupO = inom(c, 'P11', 0, 50000);
  const d = inom(c, 'P12', 0, 1000);
  if (!(d > 0)) fel('P12 (diameter) = 0');
  if (!(djupO > 0)) fel('P11 (djup) = 0');
  const p03 = c.p('P03');
  const s7 = Math.sin(rad(p07));
  const c7 = Math.cos(rad(p07));
  let RP: Vek3;
  let axel: Vek3;
  if (Math.abs(p03) > 0.01) {
    const x0 = c.op.grupp === 4 ? 0 : c.p('P01');
    const mitt = sp(c.r, x0, c.p('P02'), p03);
    RP = [x0, mitt[1], mitt[2]];
    const inat = c.op.grupp === 4 ? c.r.ex : neg(c.r.ex);
    const h = add(mul(c.r.ey, Math.cos(rad(p06))), mul(c.r.ez, -Math.sin(rad(p06))));
    axel = unit(add(mul(inat, s7), mul(h, c7)));
    if (Math.abs(p07 - 90) > 0.01) c.anm.push(`lutande hål i ändytan: P06 mäts från referenskanten i ändytan [T]`);
  } else {
    RP = sp(c.r, c.p('P01'), c.p('P02'));
    const h = c.op.grupp === 4 ? iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06))) : iSidan(c.r, -Math.cos(rad(p06)), Math.sin(rad(p06)));
    axel = unit(add(mul(c.r.ez, -s7), mul(h, c7)));
    if (Math.abs(p07 - 90) > 0.01) c.anm.push(`lutande hål: lutar mot P06-riktningen (grupp 4 från +x, grupp 3 från −x) [T]`);
  }
  const axialt = djupO / s7;
  const ut = Math.abs(c7) > 1e-9 ? (d / 2) * Math.abs(c7 / s7) : 0;
  const cyl: Cylinder = { start: sub(RP, mul(axel, ut)), axel, djup: axialt + ut, diameter: d };
  const genom = utgang(RP, axel, c.del) <= axialt + 1e-6;
  if (!Number.isFinite(utgang(RP, axel, c.del)) || utgang(RP, axel, c.del) <= 0) utanfor('borrhålet ligger utanför delen');
  return { komponenter: [{ typ: 'borr', cyl, genom, kalla: c.kalla }], avverkning: { volymer: [], cylindrar: [cyl] }, anm: c.anm };
}

/**
 * 3/4-060 Marking / Labeling (BTLSPEC s. 84–86). Linje 1 går från referenspunkten (P01, P02) med vinkeln P06 mot
 * referenskanten: grupp 4 mäter från −x, grupp 3 från +x (figurerna s. 84; P06 = 180 ⇒ vågrät linje P12 lång).
 * P12 = höjden (0 ⇒ till motsatta kanten). P11 = 0 ⇒ en linje; P07 = 0 ⇒ två linjer P11 isär längs x; annars en
 * fyrhörning med innervinkeln P07 och bredden P11 längs x (grupp 4 mot +x, grupp 3 mot −x).
 * P04 bit 0 = ingen märkning (bara text); text P15 med höjden P13 (0 = maskinen väljer) placerad enligt P04
 * (bit 1–3 tvärs, 4–6 längs, 8–10 vridning, 12–14 kring referenspunkten) [T: ankarpunktens exakta läge].
 */
export function markering060(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', 1, 180);
  const p07 = inom(c, 'P07', 0, 179);
  const p04 = inom(c, 'P04', 0, 19521);
  const p11 = c.p('P11');
  const p12 = c.p('P12');
  const g4 = c.op.grupp === 4;
  const sx = g4 ? 1 : -1;
  const x0 = c.p('P01');
  const y0 = c.p('P02');
  const W = c.r.WRS;
  const pkt = (x: number, y: number): Vek3 => sp(c.r, x, y);
  const linjer: { a: Vek3; e: Vek3 }[] = [];
  const dx = g4 ? -Math.cos(rad(p06)) : Math.cos(rad(p06));
  const dy = Math.sin(rad(p06));
  // Linje 1 i sidans ram (x, y)
  let l1: [number, number];
  if (Math.abs(p06 - 180) < 0.01) {
    if (!(p12 > 0)) fel('P06 = 180 (vågrät linje) kräver P12 > 0');
    l1 = [dx * p12, 0];
  } else {
    const h = p12 > 0 ? p12 : W - y0;
    l1 = [(dx * h) / dy, h];
  }
  const marka = !bit(p04, 1); // bit 0 i specens numrering = värdet 1
  const xs: number[] = [x0, x0 + l1[0]];
  if (marka) {
    linjer.push({ a: pkt(x0, y0), e: pkt(x0 + l1[0], y0 + l1[1]) });
    if (p11 > 0.01) {
      if (p07 < 0.01) {
        const x1 = x0 + sx * p11;
        linjer.push({ a: pkt(x1, y0), e: pkt(x1 + l1[0], y0 + l1[1]) });
        xs.push(x1, x1 + l1[0]);
      } else {
        // Fyrhörning: underkanten från referenspunkten med innervinkeln P07 mot linje 1.
        const v1 = Math.atan2(l1[1], l1[0]);
        const vb = v1 - sx * rad(p07);
        const bx = Math.cos(vb);
        if (Math.abs(bx) < 1e-6) fel('fyrhörningens underkant är vinkelrät mot balken – P11 räcker inte');
        const lb = Math.abs(p11 / bx);
        const B: [number, number] = [x0 + Math.cos(vb) * lb, y0 + Math.sin(vb) * lb];
        const T1: [number, number] = [x0 + l1[0], y0 + l1[1]];
        const T2: [number, number] = [B[0] + l1[0], B[1] + l1[1]];
        linjer.push({ a: pkt(x0, y0), e: pkt(...B) }, { a: pkt(...B), e: pkt(...T2) }, { a: pkt(...T1), e: pkt(...T2) });
        xs.push(B[0], T2[0]);
      }
    }
  }
  const komp: Extract<Komponent, { typ: 'markering' }> = { typ: 'markering', sida: c.op.sida || 1, linjer, kalla: c.kalla };
  const txt = c.text('P15');
  if (txt.length) {
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const x = bit(p04, 5) ? xMin : bit(p04, 6) ? (xMin + xMax) / 2 : bit(p04, 7) ? xMax : x0;
    const y = bit(p04, 2) ? 0 : bit(p04, 3) ? W / 2 : bit(p04, 4) ? W : bit(p04, 13) ? y0 - c.p('P13') : bit(p04, 15) ? y0 + c.p('P13') : y0;
    const vinkel = bit(p04, 9) ? -90 : bit(p04, 10) ? 180 : bit(p04, 11) ? 90 : 0;
    komp.text = { pos: pkt(x, y), hojd: c.p('P13'), vinkel, innehall: txt };
    if (bit(p04, 12)) c.anm.push('P04 bit 11: bokstäverna lodrätt placerade – inte modellerat [T]');
  } else if (!marka) {
    fel('P04 bit 0 = ingen märkning och ingen text (P15)');
  }
  if (!marka) c.anm.push('P04 bit 0: ingen märklinje, bara text');
  return { komponenter: [komp], avverkning: ingenAvverkning(), anm: c.anm };
}
