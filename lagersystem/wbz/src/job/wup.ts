/**
 * WUP 3.4-skrivare enligt 07-wup-format-btl.md §7.1 (skrivregler), så att samma jobb också kan köras i
 * dagens WuPWorks 4.10. Formatet: SPEC34 (maskinens gränssnittsbeskrivning 8482472051, 07 §3).
 *
 * Reglerna (07 §7.1, numreringen nedan följer den):
 *  1. ASCII, CR LF, högst 250 tecken per rad, punkt som decimaltecken, högst 3 decimaler, ingen
 *     exponentform, varje rad slutar med ';' (§3.1).
 *  2. Huvudet VERSION 3.4 / TXT / ANR / ELB / ELN / ZNR / REIHE / ELA / ELM / WNP (§3.3).
 *  3. En LS per BTL-[PART]: LS LENGTH, HEIGHT, WIDTH, 0, y, 0, "<nr> <DESIGNATION>", 0 (by = HEIGHT,
 *     hz = WIDTH) med PROPERTY-rader. Flera delar staplas i y med by + 30 (TESTVERBINDUNG l.4/57).
 *     Inget RT/ENDRT – nästning, anskärning och kapsnitt gör WuPWorks själv (§3.8).
 *  4. Sida s → ebene {1:3, 2:4, 3:1, 4:2}; grupp 2-ände → e5, grupp 1-ände → e6 (§3.4).
 *  5. Operationer: 1/2-010 → SG; 3/4-030/034 → UNIT + PAF e + sluten rektangel med 5 PP (index 121,
 *     40 mm större på öppna sidor som hsbCAD, NO002 l.29-34); 3/4-040 → PAF e; MP; 3/4-060 → MPL (+ KN).
 *  6. UNIT-namn = BTL-nyckeln + beskrivning, aldrig '@'.
 *  7. Djup negativt i planramar (PP, MP), positivt i RBE2/TA.
 * Raka kap i delens ändar (P06 = P07 = 90 vid x = 0 resp. x = LENGTH) skrivs inte – WuPWorks lägger själv
 * till start- och slutkap (§7.1 punkt 5, tabellen; §3.6 SG).
 */

import type { BtlDel, BtlFil } from './btl.ts';
import { sidaTillEbene, sidram } from './del.ts';

export interface WupOptioner {
  generator?: string;
  version?: string;
  order?: string;
  projekt?: string;
  /** Lucka mellan delar i y (TESTVERBINDUNG: 30). */
  lucka?: number;
}

export interface WupResultat {
  text: string;
  rader: string[];
  /** Bearbetningar som inte kunde skrivas (nyckel → orsak). */
  ejSkrivna: { del: number; nyckel: string; orsak: string }[];
}

/** Tal: högst 3 decimaler, ingen exponentform, punkt (§3.1). */
export function wupTal(v: number): string {
  if (!Number.isFinite(v)) throw new Error(`WUP-tal är inte ändligt: ${v}`);
  let s = (Math.round(v * 1000) / 1000).toFixed(3);
  s = s.replace(/\.?0+$/, '');
  if (s === '-0' || s === '') s = '0';
  return s;
}

/** Bara ASCII i text (§7.1 punkt 1; filnamn med å/ä/ö har gått sönder, 07 §2). */
export function wupText(t: string, kn = false): string {
  const ers: Record<string, string> = { å: 'a', ä: 'a', ö: 'o', Å: 'A', Ä: 'A', Ö: 'O', é: 'e', è: 'e', ü: 'u', Ü: 'U', ß: 'ss', æ: 'ae', ø: 'o', Æ: 'AE', Ø: 'O' };
  let s = [...t].map((c) => ers[c] ?? c).join('');
  s = s.replace(/[^\x20-\x7e]/g, '_');
  s = s.replace(/;/g, ','); // ';' inleder kommentar (§3.1)
  if (kn) s = s.replace(/[,<>:#$%=;!\\|]/g, ' ').slice(0, 40); // KN: max 40 tecken, förbjudna tecken (§3.6)
  return s.trim();
}

const rad = (...delar: string[]): string => `${delar.join(' ')};`;
const lista = (v: (number | string)[]): string => v.map((x) => (typeof x === 'number' ? wupTal(x) : x)).join(', ');

function num(p: Record<string, number | string>, k: string, standard: number): number {
  const v = p[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : standard;
}

/** SG-referenspunkt (y, z) och tvärmått h för ebene e (07 §3.4, kontrollerat i filer). */
function sgReferens(e: number, by: number, hz: number): { y: number; z: number; h: number } {
  switch (e) {
    case 1:
      return { y: by, z: hz, h: by };
    case 2:
      return { y: 0, z: hz, h: hz };
    case 3:
      return { y: 0, z: 0, h: by };
    case 4:
      return { y: by, z: 0, h: hz };
    default:
      return { y: 0, z: 0, h: hz };
  }
}

/** Skriv en BTL-fil som WUP 3.4. */
export function skrivWup(fil: BtlFil, opt: WupOptioner = {}): WupResultat {
  const lucka = opt.lucka ?? 30;
  const ejSkrivna: WupResultat['ejSkrivna'] = [];
  const kropp: string[] = [];
  let y = 0;
  let maxL = 0;
  let maxHz = 0;
  for (const d of fil.delar) {
    const L = d.langd;
    const by = d.hojd; // §3.4: LS by = BTL HEIGHT
    const hz = d.bredd; //        LS hz = BTL WIDTH
    maxL = Math.max(maxL, L);
    maxHz = Math.max(maxHz, hz);
    const namn = wupText(`${d.nr} ${d.designation}`.trim()) || String(d.nr);
    kropp.push(rad('LS', lista([L, by, hz, 0, y, 0, namn, 0])));
    kropp.push(rad('PROPERTY', `Count, ${d.antal}`));
    kropp.push(rad('PROPERTY', `SingleMemberNumber, ${d.nr}`));
    if (d.designation) kropp.push(rad('PROPERTY', `Designation, "${wupText(d.designation)}"`));
    if (d.grupp) kropp.push(rad('PROPERTY', `Group, "${wupText(d.grupp)}"`));
    if (d.paket) kropp.push(rad('PROPERTY', `Package, "${wupText(d.paket)}"`));
    if (d.uid.length) kropp.push(rad('PROPERTY', `UID, ${d.uid[0]}`));
    for (const p of d.processer) {
      const r = skrivProcess(d, p, by, hz);
      if (typeof r === 'string') ejSkrivna.push({ del: d.nr, nyckel: p.nyckel, orsak: r });
      else kropp.push(...r);
    }
    y += by + lucka;
  }
  const huvud = [
    rad('VERSION', '3.4'),
    rad('TXT', wupText(`Skapad av ${opt.generator ?? 'homag-styrning jobbforberedelse'} ${opt.version ?? '0.1'}`)),
    rad('ANR', wupText(opt.order ?? '0')),
    rad('ELB', 'INNENWAND'),
    rad('ELN', wupText(opt.projekt ?? (fil.general.PROJECTNAME || 'jobb')) || 'jobb'),
    rad('ZNR', '0'),
    rad('REIHE', '1'),
    rad('ELA', 'INNEN'),
    rad('ELM', lista([maxL, Math.max(0, y - lucka), maxHz, 1])),
    rad('WNP', 'LINKS_UNTEN'),
  ];
  const rader = [...huvud, ...kropp];
  for (const r of rader) if (r.length > 250) throw new Error(`WUP-rad längre än 250 tecken: ${r.slice(0, 60)}…`);
  return { text: rader.join('\r\n') + '\r\n', rader, ejSkrivna };
}

function skrivProcess(d: BtlDel, p: BtlDel['processer'][number], by: number, hz: number): string[] | string {
  if (!p.utfor) return 'PROCESS: NO';
  const unitNamn = wupText(`${p.nyckel}${p.namn ? ' ' + p.namn : ''}`).replace(/@/g, '');
  const unit = (inne: string[]): string[] => [rad('UNIT', unitNamn), ...inne, rad('ENDUNIT', unitNamn)];
  const r = sidram(p.sida, by, hz);
  const e = sidaTillEbene(p.sida);
  const pp = p.p;
  if (p.process === 10 && (p.grupp === 1 || p.grupp === 2)) {
    // §7.1: SG P01, yRE, zRE, P06, P07, h, e, i, 0, 1 (i = 2 vid start, 1 vid slut)
    const p01 = num(pp, 'P01', 0);
    const p02 = num(pp, 'P02', 0);
    const p06 = num(pp, 'P06', 90);
    const p07 = num(pp, 'P07', 90);
    const rakt = Math.abs(p06 - 90) < 1e-6 && Math.abs(p07 - 90) < 1e-6;
    if (rakt && ((p.grupp === 2 && Math.abs(p01) < 1e-6) || (p.grupp === 1 && Math.abs(p01 - d.langd) < 1e-6))) {
      return 'rakt ändkap – WuPWorks lägger själv till start-/slutkap (07 §7.1)';
    }
    // Referenspunkten flyttas längs kapkanten till referenskanten: x_RE = P01 − P02·cot(P06).
    const s6 = Math.sin((p06 * Math.PI) / 180);
    const xRe = p01 - (Math.abs(s6) > 1e-9 ? (p02 * Math.cos((p06 * Math.PI) / 180)) / s6 : 0);
    const ref = sgReferens(e, by, hz);
    const ut = [rad('SG', lista([xRe, ref.y, ref.z, p06, p07, ref.h, e, p.grupp === 2 ? 2 : 1, 0, 1]))];
    if (Math.abs(num(pp, 'P03', 0)) > 1e-6) ut.unshift(rad('TXT', `${p.nyckel} P03 = ${wupTal(num(pp, 'P03', 0))} skrivs inte (forskjutning fran sidan)`));
    return unit(ut);
  }
  if ((p.process === 30 || p.process === 34) && (p.grupp === 3 || p.grupp === 4)) {
    // Rektangel i planets ram (§3.4: BTL-parametrar i referenssidans ram gäller som (xE, yE)).
    const x = num(pp, 'P01', 0);
    let x0: number;
    let x1: number;
    let y0: number;
    let y1: number;
    let djup: number;
    if (p.process === 30) {
      if (Math.abs(num(pp, 'P06', 90) - 90) > 0.01 || Math.abs(num(pp, 'P07', 90) - 90) > 0.01 || Math.abs(num(pp, 'P08', 0)) > 0.01) {
        return 'snett urtag (P06/P07/P08) – RBE2 skrivs inte än';
      }
      const l = num(pp, 'P12', 100);
      x0 = p.grupp === 4 ? x : x - l;
      x1 = x0 + l;
      y0 = num(pp, 'P02', 0);
      y1 = y0 + (num(pp, 'P14', 0) || r.WRS - y0);
      djup = num(pp, 'P11', r.HRS / 2);
      const p04 = Math.round(num(pp, 'P04', 0));
      if (p04 & 1) x0 -= 40;
      if (p04 & 2) x1 += 40;
    } else {
      const l = num(pp, 'P12', d.langd);
      x0 = p.grupp === 4 ? x : x - l;
      x1 = x0 + l;
      y0 = 0;
      y1 = r.WRS;
      djup = num(pp, 'P11', 1);
    }
    // Öppna sidor 40 mm utanför delen (hsbCAD NO002 l.29-34).
    if (y0 <= 1e-6) y0 = -40;
    if (y1 >= r.WRS - 1e-6) y1 = r.WRS + 40;
    const t = -Math.abs(djup);
    const pts: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ];
    return unit([rad('PAF', String(e)), ...pts.map(([px, py]) => rad('PP', lista([px, py, t, 121, 0, 0])))]);
  }
  if (p.process === 40) {
    // §7.1: PAF e; MP P01, P02, P12/2, −P11, 211, 0. I ändytan: e = 5 (start) / 6 (slut).
    const p03 = num(pp, 'P03', 0);
    const diam = num(pp, 'P12', 20);
    const djup = num(pp, 'P11', r.HRS);
    if (Math.abs(num(pp, 'P07', 45) - 90) > 0.01) return `sned borrning (P07 = ${wupTal(num(pp, 'P07', 45))}) skrivs inte`;
    if (Math.abs(p03) > 1e-6) {
      const ee = p.grupp === 4 ? 5 : 6;
      // Hålets mitt i delens ram: P02 längs sidans ey från RE, P03 in från sidan.
      const Y = r.O[1] + r.ey[1] * num(pp, 'P02', 0) - r.ez[1] * p03;
      const Z = r.O[2] + r.ey[2] * num(pp, 'P02', 0) - r.ez[2] * p03;
      // e5: xE = +Z, yE = +Y; e6: xE = −Z (origo vid Z = hz) [T: 07 §3.4-tabellen, §8 punkt 2].
      const xE = ee === 5 ? Z : hz - Z;
      return unit([rad('PAF', String(ee)), rad('MP', lista([xE, Y, diam / 2, -Math.abs(djup), 211, 0]))]);
    }
    return unit([rad('PAF', String(e)), rad('MP', lista([num(pp, 'P01', 0), num(pp, 'P02', 0), diam / 2, -Math.abs(djup), 211, 0]))]);
  }
  if (p.process === 60 && (p.grupp === 3 || p.grupp === 4)) {
    // §7.1: MPL xa, ya, xe, ye, 1122, e (+ KN om text).
    const x = num(pp, 'P01', 0);
    const y0 = num(pp, 'P02', 0);
    const a6 = (num(pp, 'P06', 90) * Math.PI) / 180;
    const hojd = num(pp, 'P12', 0) || r.WRS - y0;
    const dx = Math.abs(Math.sin(a6)) > 1e-9 ? (hojd * Math.cos(a6)) / Math.sin(a6) : 0;
    const ut = [rad('MPL', lista([x, y0, x + dx, y0 + hojd, 1122, e]))];
    const p11 = num(pp, 'P11', 100);
    if (p11 > 0.01) ut.push(rad('MPL', lista([x + p11, y0, x + p11 + dx, y0 + hojd, 1122, e])));
    const txt = typeof pp.P15 === 'string' ? wupText(pp.P15, true) : '';
    if (txt) ut.push(rad('KN', lista([x, e, txt, y0, 0, 0])));
    return unit(ut);
  }
  return `${p.nyckel} ${p.namn || ''} har ingen WUP-form i fas 1`.trim();
}
