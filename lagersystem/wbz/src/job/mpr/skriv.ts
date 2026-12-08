/**
 * MPR-skrivare: en lista makroanrop → MPR-text som WuPMPRConv skriver den (kartlaggning/11-mpr-format.md §2–§6):
 * samma block och fältordning per makro (mallar.ts), KP-ordning, talformat ("5000.00", "211", standardvärden som
 * heltal), tomrader, CR LF, cp1252 och slutraden "!".
 *
 * Skrivaren gissar aldrig: ett okänt makro, en KP som makrot inte har, ett tal som inte är ändligt, ett heltalsfält
 * med decimaler, ett verktyg utan känd matning eller ett tecken utanför cp1252 ger ett fel med orsak.
 *
 * Två ingångar:
 *   skrivMprText(program)  – programmet som anrop (det mpr/franplan.ts bygger ur vår plan)
 *   franLast(program)      – ett läst program (las.ts) som skrivmodell; skrivMprText(franLast(lasMpr(fil))) ger
 *                            samma bytes som filen för alla 1 344 konverterade MPR i maskinkopiorna (§6)
 */

import { kodaCp1252 } from './kodning.ts';
import type { MprAnrop, MprProgram } from './las.ts';
import { ARBETSSTYCKE_RADER, ELEMENT_KOMMENTARER, HUVUD_RADER, MAKRON, block101, block153, sOchF, svans116, type Makromall } from './mallar.ts';

export interface MprUtKp {
  n: number;
  v: number;
  /**
   * Skriv som heltal fast KP:n annars har två decimaler: WuPWorks skriver standardvärden så (KP[86]/[87] = "90" när
   * ingen sågning följer, KP[84]/Ls KP[17] = "0", t5FrTa KP[69]/[81] = "0"; §4.4).
   */
  heltal?: boolean;
}

export type MprUtAnrop =
  | {
      typ: 'makro';
      makro: string;
      kp: MprUtKp[];
      /** Verktyget (makron med <153). */
      wz?: number;
      /** S_ och F_ i <153; utan dem gäller standardvärdet per makro och verktyg (mallar.ts S_F). */
      s?: string;
      f?: string;
    }
  /** <139 Einst5_3.mpr (§3.1). */
  | { typ: 'einst'; va: string[]; xa?: string }
  /** <139 abtr5_3.mpr (§3.6). */
  | { typ: 'abtr'; va: string[] }
  /** Macro CAM: färdig NC-kod (bara för återskrivning av lästa filer; vår kedja skriver aldrig sådan, §4.6). */
  | { typ: 'lokal'; falt: [string, string][]; kod: string[] };

export interface MprUtProgram {
  /** [001 ELMlx/ELMby/ELMhz (första råämnets mått, §2.2). */
  lx: number;
  by: number;
  hz: number;
  anrop: MprUtAnrop[];
}

// ── Tal ──────────────────────────────────────────────────────────────────────

/** Två decimaler (WuPWorks "%.2f"); "-0.00" skrivs "0.00" [T: förekommer aldrig i korpusen]. */
export function tal2(v: number, vad: string): string {
  if (!Number.isFinite(v)) throw new Error(`MPR: ${vad} är inte ett ändligt tal (${v})`);
  const s = v.toFixed(2);
  return s === '-0.00' ? '0.00' : s;
}

export function heltal(v: number, vad: string): string {
  if (!Number.isFinite(v)) throw new Error(`MPR: ${vad} är inte ett ändligt tal (${v})`);
  if (Math.abs(v - Math.round(v)) > 1e-9) throw new Error(`MPR: ${vad} ska vara ett heltal men är ${v}`);
  const r = Math.round(v);
  return String(r === 0 ? 0 : r);
}

export function formateraKp(makro: string, k: MprUtKp): string {
  const m = MAKRON[makro];
  if (!m) throw new Error(`MPR: okänt makro ${makro}`);
  const vad = `${makro} V.E.KP[${k.n}]`;
  return m.heltal.includes(k.n) || k.heltal ? heltal(k.v, vad) : tal2(k.v, vad);
}

// ── Anrop → block ────────────────────────────────────────────────────────────

/** Ett anrop som block (rader per block); blocken inom ett anrop skiljs av en tomrad. */
function anropBlock(a: MprUtAnrop): string[][] {
  if (a.typ === 'einst') return [['<139', 'IN="Einst5_3.mpr"', `XA="${a.xa ?? '0.0'}"`, `YA="${a.xa ?? '0.0'}"`, `ZA="${a.xa ?? '0.0'}"`, 'EM="0"', ...a.va.map((v) => `VA="${v}"`)]];
  if (a.typ === 'abtr') return [['<139', 'IN="abtr5_3.mpr"', ...a.va.map((v) => `VA="${v}"`)]];
  if (a.typ === 'lokal') return [['<153', ...a.falt.map(([k, v]) => `${k}="${v}"`), 'STARTLOCAL', ...a.kod, 'ENDLOCAL']];
  const m: Makromall | undefined = MAKRON[a.makro];
  if (!m) throw new Error(`MPR: makrot ${a.makro} finns inte bland de makron WuPWorks skriver (mallar.ts)`);
  const sett = new Set<number>();
  for (const k of a.kp) {
    if (!m.kp.includes(k.n)) throw new Error(`MPR: ${a.makro} har ingen V.E.KP[${k.n}] (WuPWorks skriver ${m.kp.join(', ')})`);
    if (sett.has(k.n)) throw new Error(`MPR: ${a.makro} V.E.KP[${k.n}] anges två gånger`);
    sett.add(k.n);
  }
  const saknas = m.kp.filter((n) => !sett.has(n));
  if (saknas.length) throw new Error(`MPR: ${a.makro} saknar V.E.KP[${saknas.join('], [')}] (WuPWorks skriver alltid alla ${m.kp.length})`);
  const kpRader = m.kp.map((n) => `PA="V.E.KP[${n}]=${formateraKp(a.makro, a.kp.find((k) => k.n === n)!)}"`);
  const b116 = ['<116', ...m.pa.map((p) => `PA="${p}"`), ...kpRader, ...svans116(m.nm116, m.sp, m.typ === 'upg', m.svans116)];
  const ut: string[][] = [];
  if (m.fore) ut.push(block101(m.fore.km, m.fore.mall));
  ut.push(b116);
  if (m.typ === 'verktyg') {
    if (a.wz === undefined) throw new Error(`MPR: ${a.makro} saknar verktyg (WZ)`);
    const std = sOchF(a.makro, a.wz);
    const s = a.s ?? std?.s;
    const f = a.f ?? std?.f;
    if (s === undefined || f === undefined) throw new Error(`MPR: okänd matning för ${a.makro} med verktyg ${a.wz} (S_/F_ finns inte i korpusen; ange dem uttryckligen)`);
    ut.push(block153(a.makro, a.wz, s, f, m.mall153!));
  } else if (a.wz !== undefined) throw new Error(`MPR: ${a.makro} anropas utan verktyg men WZ ${a.wz} är angivet`);
  if (m.kommentar) ut.push(block101(m.kommentar.km, m.kommentar.mall));
  return ut;
}

/** Tomrader efter anropet före nästa (§2.4): 3 efter en bearbetning, 1 efter Einst/Macro CAM/savepos; en färre före Macro CAM. */
function mellanrum(a: MprUtAnrop, nasta: MprUtAnrop | undefined): number {
  if (!nasta) return 0;
  let n: number;
  if (a.typ === 'einst' || a.typ === 'lokal') n = 1;
  else if (a.typ === 'abtr') throw new Error('MPR: abtr5_3.mpr måste vara sist');
  else if (a.makro === '.32drive_savepos') n = 1;
  else n = 3;
  if (nasta.typ === 'lokal') n -= 1;
  return n;
}

const tal2Element = (v: number, vad: string): string => tal2(v, `[001 ${vad}`);

/** Programmet → MPR-text (CR LF, sista raden "!"). */
export function skrivMprText(p: MprUtProgram): string {
  if (!p.anrop.length || p.anrop[0].typ !== 'einst') throw new Error('MPR: första anropet ska vara Einst5_3.mpr (§3.1)');
  if (p.anrop[p.anrop.length - 1].typ !== 'abtr') throw new Error('MPR: sista anropet ska vara abtr5_3.mpr (§3.6)');
  const r: string[] = [...HUVUD_RADER, '[001'];
  const varden: Record<string, string> = {
    ProgTyp: '5',
    ELMlx: tal2Element(p.lx, 'ELMlx'),
    ELMby: tal2Element(p.by, 'ELMby'),
    ELMhz: tal2Element(p.hz, 'ELMhz'),
    Richtung: '0',
    akt_hz: tal2Element(p.hz, 'akt_hz'),
    hoehe_hz: tal2Element(p.hz, 'hoehe_hz'),
    Seite: '0',
    Lage: '0',
  };
  for (const [namn, km] of ELEMENT_KOMMENTARER) r.push(`${namn}="${varden[namn]}"`, `KM="${km}"`);
  r.push(...ARBETSSTYCKE_RADER, '');
  p.anrop.forEach((a, i) => {
    const block = anropBlock(a);
    block.forEach((b, j) => {
      r.push(...b);
      if (j < block.length - 1) r.push('');
    });
    for (let k = mellanrum(a, p.anrop[i + 1]); k > 0; k--) r.push('');
  });
  r.push('!');
  return r.join('\r\n') + '\r\n';
}

/** Programmet → bytes (cp1252). */
export function skrivMpr(p: MprUtProgram): Uint8Array {
  return kodaCp1252(skrivMprText(p));
}

// ── Läst program → skrivmodell ───────────────────────────────────────────────

function utAnrop(a: MprAnrop): MprUtAnrop {
  if (a.typ === 'komponent') {
    if (a.makro === 'Einst5_3.mpr') return { typ: 'einst', va: a.va ?? [], xa: a.xa };
    if (a.makro === 'abtr5_3.mpr') return { typ: 'abtr', va: a.va ?? [] };
    throw new Error(`MPR: komponentmakrot ${a.makro} skrivs inte (rad ${a.rad})`);
  }
  if (a.typ === 'lokal') return { typ: 'lokal', falt: a.falt153 ?? [], kod: a.lokal ?? [] };
  const m = MAKRON[a.makro];
  if (!m) throw new Error(`MPR: makrot ${a.makro} (rad ${a.rad}) finns inte i mallarna`);
  return {
    typ: 'makro',
    makro: a.makro,
    kp: a.kp.map((k) => {
      if (k.varde === null) throw new Error(`MPR: V.E.KP[${k.n}] = "${k.text}" (rad ${k.rad}) är inget tal`);
      return { n: k.n, v: k.varde, ...(!m.heltal.includes(k.n) && !k.text.includes('.') ? { heltal: true } : {}) };
    }),
    ...(a.wz !== undefined ? { wz: a.wz } : {}),
    ...(a.s !== undefined ? { s: a.s } : {}),
    ...(a.f !== undefined ? { f: a.f } : {}),
  };
}

/** Ett läst (konverterat) program som skrivmodell. Kastar om programmet innehåller något skrivaren inte har mall för. */
export function franLast(p: MprProgram): MprUtProgram {
  const v = (n: string): number => {
    const x = p.variabler.find((y) => y.namn === n);
    if (!x || !Number.isFinite(Number(x.varde))) throw new Error(`MPR: [001 ${n} saknas`);
    return Number(x.varde);
  };
  return { lx: v('ELMlx'), by: v('ELMby'), hz: v('ELMhz'), anrop: p.anrop.map(utAnrop) };
}
