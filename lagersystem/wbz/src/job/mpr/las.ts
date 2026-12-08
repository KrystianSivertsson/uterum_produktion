/**
 * MPR-läsare: woodWOP 4.0-text (det WuPWorks → WuPMPRConv skriver till D:\control\M1-C1\Data\cnc\mp4) → typad
 * struktur. Formatet beskrivs i kartlaggning/11-mpr-format.md; paragrafnumren nedan pekar dit.
 *
 * Två lager:
 *   1. syntax (lasMprText): sektioner "[H", "[001", komponentblock "<NNN", konturer "]n"/"$En", nyckel="värde"-rader,
 *      lokal NC-kod STARTLOCAL … ENDLOCAL och slutraden "!" (§1–§3). Varje rad behåller sitt radnummer.
 *   2. betydelse (tolkaMpr): makroanropen i ordning med V.E.KP[n] och källrad (§4), grupperade i råämnen
 *      (t5Ef_3/t5Rt_3) och delar (avslutas med .32drive_savepos + t5Ls_3) (§5).
 *
 * Läsaren kraschar aldrig på en fil: allt som inte hör till den delmängd WuPWorks skriver för WBZ (ProgTyp 5)
 * hamnar i `okanda` med radnummer och orsak.
 */

import { avkodaCp1252, delaRader, type Radslut } from './kodning.ts';

// ── Syntax ───────────────────────────────────────────────────────────────────

export interface MprFalt {
  nyckel: string;
  /** Värdet utan citattecken. */
  varde: string;
  /** Värdet stod inom "…" (WuPWorks citerar alla värden; woodWOP-panelprogram har ociterade). */
  citerad: boolean;
  rad: number;
}

export interface MprRad {
  rad: number;
  text: string;
}

export interface MprBlock {
  /** 'H', '001', '100', '116', ']1', '$E3' … */
  typ: string;
  /** Hela huvudraden, t.ex. "[H \converted\" eller "<116". */
  huvud: string;
  rad: number;
  falt: MprFalt[];
  /** Rader i blocket som inte är nyckel=värde (tomrader ingår inte). */
  ovrigt: MprRad[];
  /** STARTLOCAL … ENDLOCAL (Macro CAM i <153, §4.6), utan de två markörraderna. */
  lokal?: MprRad[];
}

export interface MprSyntax {
  block: MprBlock[];
  radslut: Radslut;
  /** Filen slutar med raden "!" (§1). */
  slut: boolean;
  /** Antal rader. */
  rader: number;
  /** Rader efter "!" eller före första blocket som inte är tomma. */
  losa: MprRad[];
}

const BLOCKHUVUD = /^(\[|<)([0-9A-Za-z_]+)(.*)$/;
const NYCKEL_VARDE = /^([^\s="][^="]*?)=(.*)$/;

/** Text → block. Kastar aldrig. */
export function lasMprSyntax(text: string): MprSyntax {
  const { rader, radslut } = delaRader(text);
  const block: MprBlock[] = [];
  const losa: MprRad[] = [];
  let cur: MprBlock | null = null;
  let iLokal = false;
  let slut = false;
  for (let i = 0; i < rader.length; i++) {
    const nr = i + 1;
    const t = rader[i];
    if (slut) {
      if (t.trim() !== '') losa.push({ rad: nr, text: t });
      continue;
    }
    if (iLokal && cur) {
      if (t.trim() === 'ENDLOCAL') iLokal = false;
      else cur.lokal!.push({ rad: nr, text: t });
      continue;
    }
    if (t === '!') {
      slut = true;
      continue;
    }
    const h = BLOCKHUVUD.exec(t);
    if (h) {
      cur = { typ: h[2], huvud: t, rad: nr, falt: [], ovrigt: [] };
      block.push(cur);
      continue;
    }
    // woodWOP-kontur: "]1" startar en kontur, "$E0" ett element (§3.3).
    const k = /^(\]\d+|\$E\d+)\s*$/.exec(t);
    if (k) {
      cur = { typ: k[1], huvud: t, rad: nr, falt: [], ovrigt: [] };
      block.push(cur);
      continue;
    }
    if (t.trim() === '') continue;
    if (!cur) {
      losa.push({ rad: nr, text: t });
      continue;
    }
    if (t.trim() === 'STARTLOCAL') {
      iLokal = true;
      cur.lokal = cur.lokal ?? [];
      continue;
    }
    const kv = NYCKEL_VARDE.exec(t);
    if (kv) {
      const v = kv[2];
      const citerad = v.length >= 2 && v.startsWith('"') && v.endsWith('"');
      cur.falt.push({ nyckel: kv[1], varde: citerad ? v.slice(1, -1) : v, citerad, rad: nr });
    } else cur.ovrigt.push({ rad: nr, text: t });
  }
  return { block, radslut, slut, rader: rader.length, losa };
}

// ── Betydelse ────────────────────────────────────────────────────────────────

export interface MprKp {
  n: number;
  /** Värdet som det står i filen (t.ex. "5000.00", "90", "-29.05"). */
  text: string;
  /** Talvärdet, eller null om texten inte är ett tal. */
  varde: number | null;
  rad: number;
}

/**
 * Ett makroanrop (§4):
 *   'upg'       <116 med UPG="1": fri NC-kod med KP + anrop av NM (t5Ef_3, t5Rt_3, t5Uk_3, t5Ls_3, t5Rbe2 …)
 *   'verktyg'   <116 med UPG="0" (KP-block, NM="sg_1") + <153 Werkzeugaufruf: NM = makrot, WZ = verktyget
 *   'lokal'     <153 med LOCAL="1" (Macro CAM): färdig NC-kod mellan STARTLOCAL och ENDLOCAL, inga KP
 *   'komponent' <139: komponentmakro ur ML4 (Einst5_3.mpr, abtr5_3.mpr) med VA-rader
 */
export interface MprAnrop {
  typ: 'upg' | 'verktyg' | 'lokal' | 'komponent';
  makro: string;
  /** Raden för blocket som namnger makrot (<116 för 'upg', <153 för 'verktyg'/'lokal', <139). */
  rad: number;
  /** Raden för <116-blocket med KP ('upg' = rad). */
  kpRad?: number;
  kp: MprKp[];
  /** Övriga PA-rader i KP-blocket i ordning (kommentaren "(***** Freier NC-Code *****)", "(*Weinmann*)" …). */
  pa: string[];
  /** NM i KP-blocket när det följs av <153 (alltid "sg_1" i WuPWorks filer). */
  kpNamn?: string;
  /** Verktyget (WZ i <153). */
  wz?: number;
  /** S_ och F_ i <153 ("100", "30.00", "STANDARD"). */
  s?: string;
  f?: string;
  /** SP i KP-blocket ("0", "1", "4"; §4.2). */
  sp?: string;
  /** KM-raderna i <101 som följer anropet (t.ex. ["Sägen"]). */
  kommentar?: string[];
  /** KM-raderna i <101 före KP-blocket (t5_Sg_pp: ["Saegen", "Mit Z-Mass"], §4.5). */
  foreKommentar?: string[];
  /** VA-rader (<139 och Macro CAM). */
  va?: string[];
  /** <139: XA-värdet ("0.0"). */
  xa?: string;
  /** Macro CAM: NC-koden. */
  lokal?: string[];
  /** Macro CAM: alla fält i <153 i ordning (för återskrivning). */
  falt153?: [string, string][];
}

/** Variabel i [001 (§2.2): namn="värde" följt av KM="kommentar". */
export interface MprVariabel {
  namn: string;
  varde: string;
  kommentar?: string;
  rad: number;
}

export interface MprDel {
  /** 0, 1, … inom råämnet. */
  index: number;
  /** KP[2] i delens anrop = delens längd (mm). */
  langd: number | null;
  anrop: MprAnrop[];
  /** t5Ls_3-anropet som lämnar av delen (saknas för en del som aldrig avslutas). */
  ls?: MprAnrop;
}

export interface MprRamne {
  index: number;
  /** t5Ef_3 KP[2]/[3]/[4]: råämnets längd, bredd (Y), höjd (Z). */
  lx: number | null;
  by: number | null;
  hz: number | null;
  /** t5Ef_3 KP[33]: WuPWorks materialnummer (0, 10000, 10100 …; 09 §1.3). */
  material: number | null;
  /** t5Rt_3 KP[19]: nyttolängd (anskärning + delarnas längder + snitt). */
  nyttolangd: number | null;
  ef?: MprAnrop;
  rt?: MprAnrop;
  delar: MprDel[];
}

export interface MprOkand {
  rad: number;
  text: string;
  orsak: string;
}

export interface MprProgram {
  syntax: MprSyntax;
  /** Första raden är "[H \converted\" (WuPMPRConv har bearbetat filen, §2.1). */
  konverterad: boolean;
  version: string | null;
  huvud: MprFalt[];
  variabler: MprVariabel[];
  /** ProgTyp ur [001 (5 = WBZ). */
  progTyp: number | null;
  /** <100 Werkstück: LA/BR/DI … */
  arbetsstycke: MprFalt[];
  anrop: MprAnrop[];
  ramnen: MprRamne[];
  okanda: MprOkand[];
}

/** Fälten WuPWorks skriver i [H för WBZ, i ordning (§2.1). */
export const HUVUD_FALT = ['VERSION', ...Array.from({ length: 28 }, (_, i) => `R${String(i).padStart(2, '0')}`), 'OP', 'O2', 'O3', 'O4', 'FM', 'ML', 'GP', 'GY', 'GXY', 'NP', 'NE', 'NA', 'CB', 'UP', 'DW', 'INCH', 'VIEW'];
/** <100 (§2.3). */
export const ARBETSSTYCKE_FALT = ['LA', 'BR', 'DI', 'RNX', 'RNY', 'RNZ', 'FNX', 'FNY', 'AX', 'AY'];
/** <116 efter PA-raderna (§4.2). */
export const FALT_116 = ['UPG', 'NM', 'TA', 'PR', 'XA', 'YA', 'ZA', 'HP', 'SP', 'YVE', 'ASG', 'KAT', 'MNM', 'ORI', 'KO'];
/** <153 Werkzeugaufruf (§4.3). */
export const FALT_153 = ['PA', 'NM', 'LOCAL', 'SM', 'PR', 'BBA', 'KRI', 'WWP', 'XA', 'YA', 'ZA', 'WI', 'WZ', 'S_', 'F_', 'P1', 'P2', 'P3', 'P4', 'PX1', 'PY1', 'PX2', 'PY2', '3A', '4A', '5T', '5D', 'BL', 'HP', 'SP', 'YVE', 'WW', 'ASG', 'KAT', 'MNM', 'ORI', 'MX', 'MY', 'MZ', 'MXF', 'MYF', 'MZF', 'SYA', 'SYV', 'KO'];
/** <153 Macro CAM (LOCAL="1", §4.6). */
export const FALT_153_LOKAL = ['PA', 'MN', 'LOCAL', 'SM', 'PR', 'BBA', 'KRI', 'WWP', 'XA', 'YA', 'ZA', 'WI', 'WZ', 'S_', 'F_', 'P1', 'P2', 'P3', 'P4', 'PX1', 'PY1', 'PX2', 'PY2', '3A', '4A', '5T', '5D', 'ASG', 'WW', 'KAT', 'MNM', 'VA'];
/** <101 Kommentar. */
export const FALT_101 = ['KM', 'KAT', 'MNM', 'ORI'];
/** <139 Komponente. */
export const FALT_139 = ['IN', 'XA', 'YA', 'ZA', 'EM', 'VA'];

/** Blocktyper WuPWorks skriver i ett WBZ-program. Övriga är woodWOP-bearbetningar för andra maskiner (§3.3). */
const WBZ_BLOCK = new Set(['H', '001', '100', '101', '116', '139', '153']);

/** KAT i woodWOP-blocken i maskinkopiornas panelprogram (§3.3) [V]. */
const WOODWOP_NAMN: Record<string, string> = {
  '102': 'Bohren vertikal',
  '103': 'Horizontalbohren',
  '105': 'Fräsen',
  '106': 'Leimen',
  '107': 'Bündigfräsen',
  '108': 'Kappen',
  '109': 'Nuten',
  '112': 'Tasche',
  '114': 'Sauger',
  '115': 'Konsole',
  '117': 'NC-Stop',
  '121': 'BlockMakro',
  '127': 'Ausklinken',
  '180': 'Technologiemakro',
};

const KP_RAD = /^V\.E\.KP\[(\d+)\]\s*=\s*(.*)$/;

function tal(t: string): number | null {
  const s = t.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
}

function falt(b: MprBlock, nyckel: string): string | undefined {
  return b.falt.find((f) => f.nyckel === nyckel)?.varde;
}

function kpAv(b: MprBlock): { kp: MprKp[]; pa: string[] } {
  const kp: MprKp[] = [];
  const pa: string[] = [];
  for (const f of b.falt) {
    if (f.nyckel !== 'PA') continue;
    const m = KP_RAD.exec(f.varde);
    if (m) kp.push({ n: Number(m[1]), text: m[2], varde: tal(m[2]), rad: f.rad });
    else pa.push(f.varde);
  }
  return { kp, pa };
}

export function kpVarde(a: MprAnrop, n: number): number | null {
  const k = a.kp.find((x) => x.n === n);
  return k ? k.varde : null;
}

/** Kontroll mot den kända fältordningen; avvikelser blir okända konstruktioner. */
function kontrolleraFalt(b: MprBlock, ordning: string[], okanda: MprOkand[], namn: string): void {
  const tillatna = new Set(ordning);
  for (const f of b.falt) {
    if (!tillatna.has(f.nyckel)) okanda.push({ rad: f.rad, text: `${f.nyckel}=${f.varde}`, orsak: `${namn}: okänt fält ${f.nyckel}` });
  }
}

/** Text eller bytes (cp1252) → program. Kastar aldrig. */
export function lasMpr(data: string | Uint8Array): MprProgram {
  const text = typeof data === 'string' ? data : avkodaCp1252(data);
  return tolkaMpr(lasMprSyntax(text));
}

export function tolkaMpr(syntax: MprSyntax): MprProgram {
  const okanda: MprOkand[] = [];
  const block = syntax.block;
  const forsta = block[0];
  const konverterad = !!forsta && forsta.typ === 'H' && forsta.huvud.trim() === '[H \\converted\\';
  if (!forsta || forsta.typ !== 'H') okanda.push({ rad: forsta?.rad ?? 1, text: forsta?.huvud ?? '', orsak: 'filen börjar inte med [H' });
  if (!syntax.slut) okanda.push({ rad: syntax.rader, text: '', orsak: 'slutraden "!" saknas' });
  if (syntax.radslut !== 'crlf') okanda.push({ rad: 1, text: syntax.radslut, orsak: `radslut ${syntax.radslut}, WuPWorks skriver CR LF` });
  for (const r of syntax.losa) okanda.push({ rad: r.rad, text: r.text, orsak: 'rad utanför block' });

  const huvud = forsta?.typ === 'H' ? forsta.falt : [];
  const version = huvud.find((f) => f.nyckel === 'VERSION')?.varde ?? null;

  const variabler: MprVariabel[] = [];
  const b001 = block.find((b) => b.typ === '001');
  if (b001) {
    for (const f of b001.falt) {
      if (f.nyckel === 'KM' && variabler.length && variabler[variabler.length - 1].kommentar === undefined) variabler[variabler.length - 1].kommentar = f.varde;
      else if (f.nyckel !== 'KM') variabler.push({ namn: f.nyckel, varde: f.varde, rad: f.rad });
    }
  }
  const pt = variabler.find((v) => v.namn === 'ProgTyp');
  const progTyp = pt ? tal(pt.varde) : null;
  const arbetsstycke = block.find((b) => b.typ === '100')?.falt ?? [];

  // Anropen.
  const anrop: MprAnrop[] = [];
  let kpBlock: MprBlock | null = null;
  /** <101 som hör till nästa anrop (före ett t5_Sg_pp-block, §4.5). */
  let foreKm: string[] | undefined;
  const sistaAnrop = (): MprAnrop | undefined => anrop[anrop.length - 1];
  const nytt = (a: MprAnrop): void => {
    if (foreKm) a.foreKommentar = foreKm;
    foreKm = undefined;
    anrop.push(a);
  };
  block.forEach((b, bi) => {
    // (en funktion per block i stället för for-loop: `return` motsvarar `continue`)
    if (!WBZ_BLOCK.has(b.typ)) {
      const n = b.typ.startsWith(']') || b.typ.startsWith('$E') ? 'woodWOP-kontur' : WOODWOP_NAMN[b.typ] ? `woodWOP <${b.typ} ${WOODWOP_NAMN[b.typ]}` : `blocktyp ${b.huvud}`;
      okanda.push({ rad: b.rad, text: b.huvud, orsak: `${n}: skrivs inte av WuPWorks för WBZ` });
      return;
    }
    for (const o of b.ovrigt) okanda.push({ rad: o.rad, text: o.text, orsak: `rad i ${b.huvud} som inte är nyckel=värde` });
    if (b.typ === '116') {
      if (kpBlock) okanda.push({ rad: kpBlock.rad, text: kpBlock.huvud, orsak: 'KP-block (<116 UPG="0") utan efterföljande <153' });
      kontrolleraFalt(b, ['PA', ...FALT_116, 'EN'], okanda, '<116');
      const upg = falt(b, 'UPG');
      if (upg === '1') {
        const { kp, pa } = kpAv(b);
        nytt({ typ: 'upg', makro: falt(b, 'NM') ?? '', rad: b.rad, kpRad: b.rad, kp, pa, sp: falt(b, 'SP') });
        kpBlock = null;
      } else if (upg === '0') kpBlock = b;
      else okanda.push({ rad: b.rad, text: `UPG=${upg}`, orsak: '<116 med okänt UPG' });
    } else if (b.typ === '153') {
      const lokal = falt(b, 'LOCAL') === '1';
      if (lokal) {
        kontrolleraFalt(b, [...FALT_153_LOKAL, ...FALT_153, 'EN'], okanda, '<153 Macro CAM');
        if (kpBlock) okanda.push({ rad: kpBlock.rad, text: kpBlock.huvud, orsak: 'KP-block före Macro CAM' });
        nytt({
          typ: 'lokal',
          makro: falt(b, 'MNM') ?? 'Macro CAM',
          rad: b.rad,
          kp: [],
          pa: b.falt.filter((f) => f.nyckel === 'PA').map((f) => f.varde),
          wz: tal(falt(b, 'WZ') ?? '') ?? undefined,
          s: falt(b, 'S_'),
          f: falt(b, 'F_'),
          va: b.falt.filter((f) => f.nyckel === 'VA').map((f) => f.varde),
          lokal: (b.lokal ?? []).map((r) => r.text),
          falt153: b.falt.map((f) => [f.nyckel, f.varde]),
        });
        kpBlock = null;
        return;
      }
      kontrolleraFalt(b, [...FALT_153, 'VA', 'MN', 'EN'], okanda, '<153');
      if (b.lokal) okanda.push({ rad: b.rad, text: b.huvud, orsak: 'STARTLOCAL i <153 utan LOCAL="1"' });
      const kp = kpBlock ? kpAv(kpBlock) : { kp: [], pa: [] };
      if (!kpBlock) okanda.push({ rad: b.rad, text: b.huvud, orsak: '<153 utan föregående KP-block' });
      nytt({
        typ: 'verktyg',
        makro: falt(b, 'NM') ?? '',
        rad: b.rad,
        kpRad: kpBlock?.rad,
        kp: kp.kp,
        pa: kp.pa,
        kpNamn: kpBlock ? falt(kpBlock, 'NM') : undefined,
        sp: kpBlock ? falt(kpBlock, 'SP') : undefined,
        wz: tal(falt(b, 'WZ') ?? '') ?? undefined,
        s: falt(b, 'S_'),
        f: falt(b, 'F_'),
      });
      kpBlock = null;
    } else if (b.typ === '139') {
      kontrolleraFalt(b, [...FALT_139, 'KAT', 'MNM', 'ORI', 'KO', 'EN'], okanda, '<139');
      nytt({ typ: 'komponent', makro: falt(b, 'IN') ?? '', rad: b.rad, kp: [], pa: [], va: b.falt.filter((f) => f.nyckel === 'VA').map((f) => f.varde), xa: falt(b, 'XA') });
    } else if (b.typ === '101') {
      kontrolleraFalt(b, [...FALT_101, 'KO', 'EN'], okanda, '<101');
      const km = b.falt.filter((f) => f.nyckel === 'KM').map((f) => f.varde);
      const nasta = block[bi + 1];
      // Kommentaren före ett t5_Sg_pp-anrop hör till det (WuPMPRConv skriver den först, §4.5); övriga till anropet före.
      if (nasta && nasta.typ === '116' && falt(nasta, 'NM') === 'SG_PP_1') {
        if (foreKm) okanda.push({ rad: b.rad, text: km.join(' / '), orsak: 'två kommentarer före samma anrop' });
        foreKm = km;
        return;
      }
      const a = sistaAnrop();
      if (a && a.kommentar === undefined) a.kommentar = km;
      else okanda.push({ rad: b.rad, text: km.join(' / '), orsak: a ? 'kommentar efter ett anrop som redan har kommentar' : 'kommentar före första anropet' });
    } else if (b.typ === '001') {
      // Variablerna läses ovan.
    } else if (b.typ === '100') {
      kontrolleraFalt(b, [...ARBETSSTYCKE_FALT, 'RL', 'RB'], okanda, '<100');
    } else if (b.typ === 'H') {
      if (b !== forsta) okanda.push({ rad: b.rad, text: b.huvud, orsak: 'fler än ett [H' });
    }
  });
  if (foreKm) okanda.push({ rad: syntax.rader, text: foreKm.join(' / '), orsak: 'kommentar utan efterföljande anrop' });
  // (TypeScript ser inte tilldelningen i forEach-funktionen.)
  const kvar = kpBlock as MprBlock | null;
  if (kvar) okanda.push({ rad: kvar.rad, text: kvar.huvud, orsak: 'KP-block (<116 UPG="0") utan efterföljande <153' });

  return { syntax, konverterad, version, huvud, variabler, progTyp, arbetsstycke, anrop, ramnen: gruppera(anrop), okanda };
}

/** Råämnen och delar (§5): t5Ef_3 öppnar ett råämne, t5Ls_3 stänger en del. */
function gruppera(anrop: MprAnrop[]): MprRamne[] {
  const ramnen: MprRamne[] = [];
  let r: MprRamne | null = null;
  let d: MprDel | null = null;
  const nyDel = (): MprDel => {
    const x: MprDel = { index: r!.delar.length, langd: null, anrop: [] };
    r!.delar.push(x);
    return x;
  };
  for (const a of anrop) {
    if (a.makro === 't5Ef_3') {
      r = { index: ramnen.length, lx: kpVarde(a, 2), by: kpVarde(a, 3), hz: kpVarde(a, 4), material: kpVarde(a, 33), nyttolangd: null, ef: a, delar: [] };
      ramnen.push(r);
      d = null;
      continue;
    }
    if (!r) continue; // Einst5_3 före första råämnet
    if (a.makro === 't5Rt_3' && !r.rt) {
      r.rt = a;
      r.nyttolangd = kpVarde(a, 19);
      continue;
    }
    if (a.typ === 'komponent') continue; // abtr5_3 sist
    if (!d) d = nyDel();
    d.anrop.push(a);
    if (d.langd === null) d.langd = kpVarde(a, 2);
    if (a.makro === 't5Ls_3') {
      d.ls = a;
      d = null;
    }
  }
  return ramnen;
}

/** Kort beskrivning av en avvikelse per orsak (för rapporter). */
export function sammanfattaOkanda(okanda: MprOkand[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const o of okanda) m.set(o.orsak, (m.get(o.orsak) ?? 0) + 1);
  return m;
}
