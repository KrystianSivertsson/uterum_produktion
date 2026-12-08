/**
 * Snitt: 1/2-010 Cut, 0/3/4-010 Longitudinal Cut, 1/2-011 Double Cut, 0-012 Ridge or Valley Cut, 0/3/4-013 Saw Cut.
 */

import { kapplan, type Vek3 } from '../del.ts';
import type { Konvex, Plan, Processgeometri } from '../komponent.ts';
import { add, avstand, cross, dot, halvrum, mul, neg, plan, rad, sub, unit } from './vektor.ts';
import { fel, fmt, inom, iSidan, rorDelen, snitt, sp, utanfor, type Ctx } from './gemensam.ts';
import { arKilASnitt, arKilparSnitt, kilparBryggor } from '../kilpar.ts';

/**
 * Sågklingans snittbredd för de bearbetningar där BTL bara anger en snittyta och båda sidor blir kvar
 * (0/3/4-013 Saw Cut, 0-010) [T: tools.xml verktyg 20 Radius = 5,4, samma som SAG_KERF i maskindata.ts].
 */
export const SNITTBREDD = 5.4;

/** 1/2-010 Cut (BTLSPEC s. 19–20; jamfor-btl-step.mjs rad 120–131): allt på spillsidan av kapplanet. */
export function kap010(c: Ctx): Processgeometri {
  inom(c, 'P06', 0.1, 179.9);
  inom(c, 'P07', 0.1, 179.9);
  const k = kapplan(c.op.grupp, { P01: c.p('P01'), P02: c.p('P02'), P03: c.p('P03'), P06: c.p('P06'), P07: c.p('P07') }, c.r, c.H, c.W);
  const komp = snitt(c, k.R, k.N);
  // Kil A:s snedsnitt i ett kilpar (kilpar.ts KILPAR_BRYGGOR_A): hållbryggor som i kil B:s snitt.
  if (arKilASnitt(c.op, c.del)) {
    komp.bryggor = kilparBryggor(c.L, 'A');
    c.anm.push(`Begärda hållbryggor i kil A:s snitt: ${komp.bryggor.length} (${komp.bryggor.map((b) => fmt(b.x)).join(', ')} mm). Kil A bryts loss ur remsan efteråt.`);
  }
  return { komponenter: [komp], avverkning: { volymer: [halvrum(k.R, k.N)], cylindrar: [] }, anm: c.anm };
}

/** Längdgräns (P12 > 0 eller P04 ≠ 0) för längdsnitt och nock-/ränndalsskärning: bara raka ändar (P13–P16 = 90). */
function langdgrans(c: Ctx, vinklar: string[]): Plan[] {
  const p04 = c.p('P04');
  const p12 = c.p('P12');
  if (Math.round(p04) !== 0) fel(`P04 = ${fmt(p04)} (begränsade ändar) stöds inte – specens bitfigur är inte tolkad`);
  if (p12 <= 1e-9) return [];
  for (const k of vinklar) if (Math.abs(c.p(k) - 90) > 0.01) fel(`${k} = ${fmt(c.p(k))} (sned ände) stöds inte – bara 90`);
  const x0 = c.p('P01');
  return [
    { R: sp(c.r, x0, 0), N: neg(c.r.ex) },
    { R: sp(c.r, x0 + p12, 0), N: c.r.ex },
  ];
}

/**
 * 0/3/4-010 Longitudinal Cut (BTLSPEC s. 21–22; BTLx s. 11–12 LongitudinalCut).
 * Snittytan går genom linjen y = P02 på referenssidan och lutar P07 mot sidan (P07 > 0: mot referenskanten,
 * < 0: från den; 90 = vinkelrätt). P07 mäts från sidans plan [V hsbCAD "AnalysedCut - Hip" i DN\MAnus_ahlstrand:
 * P02 = WRS, P07 = 22,79, P11 = 44,9 = WRS·tan(P07)]. P11 > 0 begränsar djupet, 0 = genom.
 * Grupp 4: klingan mot referenskanten ⇒ spillet på referenskantens sida; grupp 3: på motsatta sidan
 * [T: "Saw guide towards/opposite the reference edge" läst som att klingan går i spillet]. Grupp 0: klingan i mitten,
 * båda delarna blir kvar ⇒ bara snittbredden tas bort.
 */
export function langdsnitt010(c: Ctx): Processgeometri {
  const p07 = inom(c, 'P07', -90, 90);
  if (Math.abs(p07) < 0.01) fel('P07 = 0 – snittytan ligger i referenssidans plan');
  const y0 = c.p('P02');
  const R = sp(c.r, c.p('P01'), y0);
  const s7 = Math.sin(rad(Math.abs(p07)));
  const c7 = Math.cos(rad(p07));
  // Ytans riktning in i delen (vinkelrätt mot X).
  const d = add(mul(c.r.ez, -s7), mul(c.r.ey, p07 > 0 ? -c7 : c7));
  let n = unit(cross(c.r.ex, d));
  // n pekar mot referenskantens sida för grupp 4, mot motsatta sidan för grupp 3 (och 0).
  if (dot(n, c.r.ey) > 0 === (c.op.grupp === 4)) n = neg(n);
  const begr: Plan[] = [];
  const p11 = c.p('P11');
  if (p11 > 1e-9) begr.push({ R: sp(c.r, 0, 0, p11), N: neg(c.r.ez) });
  begr.push(...langdgrans(c, ['P13', 'P14']));
  let vol: Konvex;
  let snittN = n;
  if (c.op.grupp === 0) {
    vol = { plan: [{ R: add(R, mul(n, SNITTBREDD / 2)), N: n }, { R: sub(R, mul(n, SNITTBREDD / 2)), N: neg(n) }, ...begr] };
    c.anm.push(`grupp 0: klingan i mitten, båda delarna blir kvar – avverkningen är snittbredden ${fmt(SNITTBREDD)} mm [T]`);
    snittN = n;
  } else {
    vol = { plan: [{ R, N: neg(n) }, ...begr] };
  }
  if (!rorDelen(vol, c.del)) utanfor('snittet ligger helt utanför delen');
  return { komponenter: [snitt(c, R, snittN, begr.length || c.op.grupp === 0 ? vol : undefined)], avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}

/**
 * 1/2-011 Double Cut (BTLSPEC s. 23–24): två kapytor genom referenspunkten (P01, P02) med kanterna P06/P08 mot
 * referenskanten och lutningarna P07/P09, mätta som i 1/2-010. Yta 1 gäller från referenskanten till punkten,
 * yta 2 därifrån till motsatta kanten [V WuPWorks ReichertBalkon_2018-10-04_AutoSave.WUP: 2-011 P02 = 112,
 * P06 = 91,5, P08 = 46,5 → SG h = 112 respektive 140 − 112 = 28 vid x = 2,933 och 26,571].
 * Konvex spets (vanligt): avverkningen = unionen av ytornas spill. Konkav (V-skär): snittet av dem.
 */
export function dubbelkap011(c: Ctx): Processgeometri {
  inom(c, 'P06', 1, 179);
  inom(c, 'P07', 1, 179);
  inom(c, 'P08', 1, 179);
  inom(c, 'P09', 1, 179);
  const g = c.op.grupp;
  const bas = { P01: c.p('P01'), P02: c.p('P02'), P03: 0 };
  const k1 = kapplan(g, { ...bas, P06: c.p('P06'), P07: c.p('P07') }, c.r, c.H, c.W);
  const k2 = kapplan(g, { ...bas, P06: c.p('P08'), P07: c.p('P09') }, c.r, c.H, c.W);
  const RP = k1.R;
  const sida1: Plan = { R: RP, N: c.r.ey }; // y ≤ P02
  const sida2: Plan = { R: RP, N: neg(c.r.ey) }; // y ≥ P02
  const spill1 = halvrum(k1.R, k1.N);
  const spill2 = halvrum(k2.R, k2.N);
  // Konvex spets: en punkt på yta 1:s spår mot referenskanten ligger på yta 2:s kvarvarande sida.
  const e1 = unit(cross(k1.N, c.r.ez));
  const q = add(RP, mul(dot(e1, c.r.ey) > 0 ? neg(e1) : e1, 10));
  const konvexSpets = avstand(q, plan(k2.R, k2.N)) < 0;
  if (konvexSpets) {
    // Vid en konvex spets ligger varje ytas förlängning bortom spetsen i den andra ytans spill, och snittets kerf ligger
    // alltid på den egna spillsidan: ett genomgående snitt tar bara bort avverkning. I startänden (grupp 2) är snitten
    // därför obegränsade – det begränsade snittet kräver att klingans centrum står en radie under spetslinjen, vilket
    // med lutande klinga går under Z1:s gräns (Leistungstest_A_Schnitte 2-011-1 yta 2: Z1 105 < 166,9) [T: WuPWorks
    // SG med h = P02 är begränsat]. I slutänden (grupp 1) är de begränsade: ett genomgående snitt skulle skilja delen
    // från resten före slutkapet, innan X2 spänner med (plan.ts behandlar bara 1-010 som slutkap).
    const start = g === 2;
    return {
      komponenter: [
        snitt(c, k1.R, k1.N, start ? undefined : { plan: [...spill1.plan, sida1] }, `${c.kalla} (yta 1)`),
        snitt(c, k2.R, k2.N, start ? undefined : { plan: [...spill2.plan, sida2] }, `${c.kalla} (yta 2)`),
      ],
      avverkning: { volymer: [spill1, spill2], cylindrar: [] },
      anm: c.anm,
    };
  }
  const v: Konvex = { plan: [...spill1.plan, ...spill2.plan] };
  c.anm.push('ytorna bildar ett V-skär (konkavt): avverkningen är snittet av spillsidorna');
  return {
    komponenter: [snitt(c, k1.R, k1.N, v, `${c.kalla} (yta 1)`), snitt(c, k2.R, k2.N, v, `${c.kalla} (yta 2)`)],
    avverkning: { volymer: [v], cylindrar: [] },
    anm: c.anm,
  };
}

/**
 * 0-012 Ridge or Valley Cut (BTLSPEC s. 25–26): två ytor längs balken genom linjen y = P02 på djupet P11. Yta 1
 * (P07) mot referenskanten, yta 2 (P09) mot motsatta kanten; positiv vinkel = ytan sjunker utåt (grat, nock),
 * negativ = stiger (ränndal, V-spår). Det som ligger ovanför respektive yta på dess sida om linjen tas bort.
 *
 * Ränndal (P07 + P09 < 0, Kehlschnitt): ytorna bildar ett konkavt V. Spillet ovanför yta 1 på dess sida är då också
 * ovanför yta 2 förlängd (och tvärtom), så avverkningen är EN konvex volym, snittet av de två spillsidorna – samma
 * regel som V-skäret i 1/2-011 nedan. Den är också snittens tillåtna volym: klingan till yta 1 får gå förbi linjen in
 * i yta 2:s spill, annars stannar kerfens bortre yta vid mittplanet och lämnar en kil ≈ kerf·tan i spårets botten
 * [V geometri: specens figur s. 25 (P07(−)/P09(−) = V-spår); Abnahme_WBS/WBZ #1 och Abnahmemodel #0 Kehlsparren
 * 0-012-3 P07 = P09 = −23,9 / −17,4: underskäret 13 396 / 6 575 mm³ låg i y 108–111, z 28,5–31,5 = spårets botten].
 * [T: WuPWorks villkor SG-PSG.InboardValleyCut har kodstandarden 1,22,24 = ingen ersättning (10 §3); om villkoret
 * utlöses för ett så grunt V och om WuPWorks då lämnar en Unterschnitt i botten är inte avläst – inget MPR för delarna.]
 * Grat (P07 + P09 ≥ 0): varje yta begränsas till sin sida.
 */
export function nockskarning012(c: Ctx): Processgeometri {
  const p07 = inom(c, 'P07', -89, 89);
  const p09 = inom(c, 'P09', -89, 89);
  const y0 = c.p('P02');
  const L0 = sp(c.r, c.p('P01'), y0, c.p('P11'));
  const begr = langdgrans(c, ['P13', 'P14', 'P15', 'P16']);
  const yta = (vinkel: number, motRE: boolean): { n: Vek3; vol: Konvex } => {
    const d = add(mul(c.r.ey, (motRE ? -1 : 1) * Math.cos(rad(vinkel))), mul(c.r.ez, -Math.sin(rad(vinkel))));
    let n = unit(cross(c.r.ex, d));
    if (dot(n, c.r.ez) < 0) n = neg(n); // n uppåt (mot det som tas bort)
    const sida: Plan = { R: L0, N: motRE ? c.r.ey : neg(c.r.ey) };
    return { n, vol: { plan: [{ R: L0, N: neg(n) }, sida, ...begr] } };
  };
  const y1 = yta(p07, true);
  const y2 = yta(p09, false);
  if (p07 + p09 < 0) {
    const v: Konvex = { plan: [{ R: L0, N: neg(y1.n) }, { R: L0, N: neg(y2.n) }, ...begr] };
    if (!rorDelen(v, c.del)) utanfor('V-spåret ligger utanför delen');
    c.anm.push('ränndal (P07 + P09 < 0): ytorna bildar ett V-spår – avverkningen och snittens tillåtna volym är snittet av spillsidorna');
    return {
      komponenter: [snitt(c, L0, y1.n, v, `${c.kalla} (yta 1, P07)`), snitt(c, L0, y2.n, v, `${c.kalla} (yta 2, P09)`)],
      avverkning: { volymer: [v], cylindrar: [] },
      anm: c.anm,
    };
  }
  const volymer = [y1.vol, y2.vol].filter((v) => rorDelen(v, c.del));
  if (!volymer.length) utanfor('båda ytorna ligger utanför delen');
  return {
    komponenter: [snitt(c, L0, y1.n, y1.vol, `${c.kalla} (yta 1, P07)`), snitt(c, L0, y2.n, y2.vol, `${c.kalla} (yta 2, P09)`)],
    avverkning: { volymer, cylindrar: [] },
    anm: c.anm,
  };
}

/**
 * 0/3/4-013 Saw Cut (BTLSPEC s. 27–28): ett sågsnitt i en yta genom snittlinjen som lutar P07 mot referenssidan,
 * P11 djupt (vinkelrätt mot sidan) och P12 långt längs linjen från referenspunkten. Båda sidor blir kvar;
 * avverkningen är klingans bredd.
 * Linjen har vinkeln P06 från +x mot +y [V maskinkört: Laghemxkilarxtest.MPR rad 258/359 ur
 * U:\Laghem\Laghem-kilar-test.ANSI.BTL (3-013-1 P01 0, P02 0 och 4-013-1 P01 784,8, P02 140, P06 7,26) gav
 * linjerna y = x·tan 7,26° och y = 40 + x·tan 7,26° genom hela delen; 09-wupworks-strategier §9]. Specens figur
 * s. 27 ritar vinkeln från −x – maskinen följer inte den.
 * P12 ≥ delens längd: hela linjen, som WuPWorks. Annars en stråle från referenspunkten, mot +x i grupp 3 och 0
 * och mot −x i grupp 4 [T].
 * Klingans sida: grupp 3 och 4 gav samma absoluta sida i MPR:en (KP27 = 211 båda). Den läggs till höger om linjen
 * (cos P06, sin P06) sett från referenssidan [T: vilken sida är inte avläst – §9 "Prov som avgör klingans sida"].
 * Grupp 0: i mitten.
 */
export function sagsnitt013(c: Ctx): Processgeometri {
  const p06 = inom(c, 'P06', -180, 180);
  const p07 = inom(c, 'P07', 1, 179);
  const p08 = inom(c, 'P08', -89, 89);
  if (Math.abs(p08) > 0.01) fel(`P08 = ${fmt(p08)} (sned underkant i snittytan) stöds inte – bara 0`);
  const p11 = c.p('P11');
  const p12 = c.p('P12');
  if (!(p11 > 0) || !(p12 > 0)) fel('P11 och P12 måste vara > 0');
  const RP = sp(c.r, c.p('P01'), c.p('P02'), c.p('P03'));
  const linje = unit(iSidan(c.r, Math.cos(rad(p06)), Math.sin(rad(p06))));
  const d = c.op.grupp === 4 ? neg(linje) : linje; // strålens riktning från referenspunkten
  const m = unit(cross(c.r.ez, linje)); // vänster om linjen sett från utsidan
  const g = unit(add(mul(c.r.ez, -Math.sin(rad(p07))), mul(m, Math.cos(rad(p07))))); // nedåt i ytan
  let nf = unit(cross(g, linje));
  if (dot(nf, m) < 0) nf = neg(nf);
  const djupLangs = p11 / Math.sin(rad(p07));
  const helaLinjen = p12 >= c.L - 1e-6;
  const rand: Plan[] = [
    ...(helaLinjen ? [] : [{ R: RP, N: neg(d) }, { R: add(RP, mul(d, p12)), N: d }]),
    { R: RP, N: neg(g) },
    { R: add(RP, mul(g, djupLangs)), N: g },
  ];
  const mitten = c.op.grupp === 0;
  const ut = mitten ? nf : neg(nf); // grupp 3/4: höger om linjen
  const vol: Konvex = mitten
    ? { plan: [...rand, { R: add(RP, mul(nf, SNITTBREDD / 2)), N: nf }, { R: sub(RP, mul(nf, SNITTBREDD / 2)), N: neg(nf) }] }
    : { plan: [...rand, { R: add(RP, mul(ut, SNITTBREDD)), N: ut }, { R: RP, N: neg(ut) }] };
  if (!rorDelen(vol, c.del)) utanfor('sågsnittet ligger helt utanför delen');
  if (helaLinjen) c.anm.push('P12 ≥ delens längd: snittet går genom hela delen (WuPWorks, Laghemxkilarxtest.MPR)');
  c.anm.push(`snittbredd ${fmt(SNITTBREDD)} mm ${mitten ? 'mitt på linjen' : 'till höger om linjen'} – klingans sida är inte maskinprovad [T]`);
  const k = snitt(c, RP, ut, vol);
  // Kil B:s snitt (kilpar.ts): hållbryggor så att kil B sitter kvar i remsan tills den är ute på bordet.
  if (arKilparSnitt(c.op)) {
    k.bryggor = kilparBryggor(c.L);
    c.anm.push(`Begärda hållbryggor: ${k.bryggor.length} (${k.bryggor.map((b) => fmt(b.x)).join(', ')} mm). Kil B bryts loss ur remsan efteråt.`);
  }
  return { komponenter: [k], avverkning: { volymer: [vol], cylindrar: [] }, anm: c.anm };
}
