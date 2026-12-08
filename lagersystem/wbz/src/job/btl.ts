/**
 * Läsare för BTL V10 i textform (design2machine BTL V10.0–V10.6).
 *
 * Källor:
 *  - BTLSPEC = K:\Claude Projekt-Krystian Sivertsson\btl-kontroll\spec\btl_v106.txt
 *    (rad 240–330 [GENERAL]/[RAWPART], 540–600 PROCESSKEY/PROCESSPARAMETERS, 735–763 SCALEUNIT/RANGE).
 *  - 07-wup-format-btl.md §4.1 (83 BTL-filer i maskinkopian: V10.0–V10.6, SCALEUNIT 1 och 2, ANSI/UTF-8/UTF-16).
 *  - Krystians generator uterum-konfigurator/src/uterum2/exporters/hsbBtlExporter.js (UTF-8 med BOM, CRLF,
 *    "KEY: value", SCALEUNIT 2, PROCESSKEY "g-ppp-s<15 tecken>beskrivning") och hsbCAD-facit Homag\Drawing3.btl.
 *
 * Toleransen (allt detta förekommer i riktiga filer):
 *  - kodning: UTF-8 med/utan BOM, UTF-16 LE/BE med BOM (Test_Unicode*.btl), annars cp1252 (SEMA, Pryda, hsbCAD .ANSI.BTL);
 *  - kolumnjusterade nycklar ("PROCESSKEY:  4-030-4        Blatt") och olika antal mellanslag;
 *  - PROCESSKEY med eller utan beskrivning (Mesterpanel 2360.btl saknar den);
 *  - PROCESSPARAMETERS med text ("P15:\"Rafter left\"", BTLSPEC rad 2716 ff.);
 *  - extra nycklar (COLOUR, PLANINGLENGTH, STARTOFFSET, USERATTRIBUTE …) sparas men tolkas inte;
 *  - flera COMMENT-rader;
 *  - [RAWPART] och REFERENCEPLANE läses men ger varning (stöds inte i fas 1).
 */

export type Kodning = 'utf-8' | 'utf-16le' | 'utf-16be' | 'cp1252';

export interface BtlProcess {
  /** "2-010-1". */
  nyckel: string;
  /** Grupp: 1/2 = separerande (1 = vid balkslut, 2 = vid balkstart), 3/4 = mellanliggande, 0 = hela delen (BTLSPEC 545–549, 07 §4.1). */
  grupp: number;
  /** Bearbetningsnummer ("ppp"), t.ex. 10 = Cut, 40 = Drilling. */
  process: number;
  /** Referenssida 1–4 (0 = delens koordinatsystem). */
  sida: number;
  /** Beskrivningen efter nyckeln (kan vara tom). */
  namn: string;
  /** Parametrar i mm/grader (heltalsvärdet / 10^SCALEUNIT), text för strängparametrar (P15). */
  p: Record<string, number | string>;
  ident?: number;
  prioritet: number;
  /** PROCESS: NO ⇒ ska inte tillverkas (BTLSPEC rad 590 ff.). */
  utfor: boolean;
  /** Råa extra fält (REFERENCEPLANE, PROCESSINGQUALITY, RECESS …). */
  falt: Record<string, string>;
  /** Radnummer i filen (1-baserat) – för felmeddelanden. */
  rad: number;
  /**
   * Färdig processgeometri i delens ram (WUP-läsaren, wup-las.ts): bearbetningen tolkas inte ur P-parametrarna
   * utan används som den är. Saknas för vanliga BTL-processer.
   */
  geometri?: import('./komponent.ts').Processgeometri;
  /** WUP-planet för en bearbetning med färdig geometri (5/6 = ändytorna). */
  ebene?: number;
}

export interface BtlDel {
  /** SINGLEMEMBERNUMBER. */
  nr: number;
  designation: string;
  annotation: string;
  grupp: string;
  paket: string;
  material: string;
  timbergrade: string;
  antal: number;
  /** LENGTH/HEIGHT/WIDTH i mm (07 §3.4: WUP by = HEIGHT, hz = WIDTH). */
  langd: number;
  hojd: number;
  bredd: number;
  uid: number[];
  /** Alla nyckel/värde-par i [PART] (sista värdet vinner, citattecken borttagna). */
  falt: Record<string, string>;
  processer: BtlProcess[];
  /** Var delen kommer ifrån: [PART] eller [RAWPART]. */
  typ: 'part' | 'rawpart';
  rad: number;
}

export interface BtlFil {
  version: string;
  build: string;
  /** SCALEUNIT (antal decimaler i "Parameter type", BTLSPEC rad 735). */
  skala: number;
  kodning: Kodning;
  general: Record<string, string>;
  kommentarer: string[];
  delar: BtlDel[];
  varningar: string[];
}

// ── Kodning ──────────────────────────────────────────────────────────────────

/** cp1252-tecken 0x80–0x9F (resten av området sammanfaller med latin-1). */
const CP1252_80_9F = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

function avkodaCp1252(b: Uint8Array): string {
  let s = '';
  for (const c of b) s += String.fromCharCode(c >= 0x80 && c <= 0x9f ? CP1252_80_9F[c - 0x80] : c);
  return s;
}

/**
 * Bytes → text. BOM avgör; utan BOM prövas UTF-16 (nollbytes på varannan plats), sedan strikt UTF-8,
 * sist cp1252 (07 §2: "Teckenkodning: UTF-16 LE med BOM, ASCII och cp1252. WuPWorks läser alla tre").
 */
export function avkodaBtl(data: string | Uint8Array): { text: string; kodning: Kodning } {
  if (typeof data === 'string') return { text: data.replace(/^\uFEFF/, ''), kodning: 'utf-8' };
  const b = data;
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), kodning: 'utf-16le' };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), kodning: 'utf-16be' };
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(b.subarray(3)), kodning: 'utf-8' };
  // UTF-16 utan BOM: många nollbytes på udda (LE) eller jämna (BE) positioner.
  if (b.length >= 4) {
    let nollUdda = 0;
    let nollJamna = 0;
    const n = Math.min(b.length, 400);
    for (let i = 0; i < n; i++) if (b[i] === 0) (i % 2 ? nollUdda++ : nollJamna++);
    if (nollUdda > n / 4) return { text: new TextDecoder('utf-16le').decode(b), kodning: 'utf-16le' };
    if (nollJamna > n / 4) return { text: new TextDecoder('utf-16be').decode(b), kodning: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), kodning: 'utf-8' };
  } catch {
    return { text: avkodaCp1252(b), kodning: 'cp1252' };
  }
}

/** WuPWorks läser BTL med UTF-16 LE och BOM (kartlaggning/07 §2). */
export function kodaBtlForWupWorks(text: string): Uint8Array<ArrayBuffer> {
  const normaliserad = '\uFEFF' + text.replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n').trimEnd() + '\r\n';
  const data = new ArrayBuffer(normaliserad.length * 2);
  const skrivare = new DataView(data);
  for (let i = 0; i < normaliserad.length; i++) skrivare.setUint16(i * 2, normaliserad.charCodeAt(i), true);
  return new Uint8Array(data);
}

// ── Tolkning ─────────────────────────────────────────────────────────────────

function utanCitat(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1);
  return t;
}

/** "Parameter type" → mm/grader (BTLSPEC 735–744: värdet är multiplicerat med 10^SCALEUNIT). */
export function btlTal(v: string, skala: number): number {
  const t = v.trim().replace(/^\+/, '');
  // Negativt tal med inledande nollor före minustecknet ("000-1470", "00000-77"): förekommer i Weinmanns
  // testfiler och läses av WuPWorks utan varning.
  const neg = /^0*-(\d+)$/.exec(t);
  if (neg) return -Number(neg[1]) / 10 ** skala;
  if (!/^-?\d+([.,]\d+)?$/.test(t)) return Number.NaN;
  // Decimaltecken förekommer inte enligt specen; tolereras ändå (värdet antas då redan vara i mm).
  if (/[.,]/.test(t)) return Number(t.replace(',', '.'));
  return Number(t) / 10 ** skala;
}

/** PROCESSPARAMETERS: "P01:00000979   P02:…   P15:\"text med mellanslag\"" (BTLSPEC 564). */
export function lasParametrar(rad: string, skala: number): { p: Record<string, number | string>; ovrigt: Record<string, string> } {
  const p: Record<string, number | string> = {};
  const ovrigt: Record<string, string> = {};
  const re = /([A-Za-z]+\d*)\s*:\s*("([^"]*)"|[^\s]+)/g;
  for (const m of rad.matchAll(re)) {
    const nyckel = m[1].toUpperCase();
    const textvarde = m[3];
    if (/^P\d{2}$/.test(nyckel)) {
      if (textvarde !== undefined) p[nyckel] = textvarde;
      else {
        const v = btlTal(m[2], skala);
        p[nyckel] = Number.isFinite(v) ? v : m[2];
      }
    } else {
      ovrigt[nyckel] = textvarde ?? m[2];
    }
  }
  return { p, ovrigt };
}

const PROCESSKEY_RE = /^(\d)-(\d{3})-(\d)\s*(.*)$/;

/**
 * Läs en BTL-fil. Kastar bara om indata inte alls ser ut som BTL (ingen [PART] och ingen VERSION);
 * allt annat blir varningar.
 */
export function lasBtl(data: string | Uint8Array): BtlFil {
  const { text, kodning } = avkodaBtl(data);
  const fil: BtlFil = { version: '', build: '', skala: Number.NaN, kodning, general: {}, kommentarer: [], delar: [], varningar: [] };
  let sektion: 'fore' | 'general' | 'part' | 'rawpart' | 'okand' = 'fore';
  let del: BtlDel | null = null;
  let proc: BtlProcess | null = null;
  const vantandeParametrar: { proc: BtlProcess; rad: string }[] = [];
  const rader = text.split(/\r\n|\n|\r/);

  const skala = (): number => (Number.isFinite(fil.skala) ? fil.skala : 1);

  for (let i = 0; i < rader.length; i++) {
    const radnr = i + 1;
    const r = rader[i].trim();
    if (!r) continue;
    const sek = /^\[([A-Z_]+)\]$/i.exec(r);
    if (sek) {
      const namn = sek[1].toUpperCase();
      proc = null;
      if (namn === 'GENERAL') sektion = 'general';
      else if (namn === 'PART' || namn === 'RAWPART') {
        sektion = namn === 'PART' ? 'part' : 'rawpart';
        del = {
          nr: 0,
          designation: '',
          annotation: '',
          grupp: '',
          paket: '',
          material: '',
          timbergrade: '',
          antal: 1,
          langd: Number.NaN,
          hojd: Number.NaN,
          bredd: Number.NaN,
          uid: [],
          falt: {},
          processer: [],
          typ: namn === 'PART' ? 'part' : 'rawpart',
          rad: radnr,
        };
        fil.delar.push(del);
        if (namn === 'RAWPART') fil.varningar.push(`Rad ${radnr}: [RAWPART] (råämne med inbäddade delar, 0-300-0) stöds inte i fas 1 – läses som en egen del.`);
      } else {
        sektion = 'okand';
        fil.varningar.push(`Rad ${radnr}: okänd sektion [${namn}] ignoreras.`);
      }
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(r);
    if (!kv) {
      fil.varningar.push(`Rad ${radnr}: kan inte tolkas: "${r.slice(0, 60)}"`);
      continue;
    }
    const nyckel = kv[1].toUpperCase();
    const varde = kv[2];

    if (sektion === 'fore' || sektion === 'general') {
      if (nyckel === 'VERSION') fil.version = utanCitat(varde);
      else if (nyckel === 'BUILD') fil.build = utanCitat(varde);
      else if (nyckel === 'SCALEUNIT') fil.skala = Number(utanCitat(varde));
      else if (nyckel === 'COMMENT') fil.kommentarer.push(utanCitat(varde));
      else fil.general[nyckel] = utanCitat(varde);
      continue;
    }
    if (!del) continue;

    if (nyckel === 'PROCESSKEY') {
      const m = PROCESSKEY_RE.exec(utanCitat(varde));
      if (!m) {
        fil.varningar.push(`Rad ${radnr}: felaktig PROCESSKEY "${varde.trim()}" (väntat g-ppp-s).`);
        proc = null;
        continue;
      }
      proc = {
        nyckel: `${m[1]}-${m[2]}-${m[3]}`,
        grupp: Number(m[1]),
        process: Number(m[2]),
        sida: Number(m[3]),
        namn: utanCitat(m[4] ?? ''),
        p: {},
        prioritet: 0,
        utfor: true,
        falt: {},
        rad: radnr,
      };
      del.processer.push(proc);
      continue;
    }
    if (nyckel === 'PROCESSPARAMETERS' || nyckel === 'PROCESSIDENT' || nyckel === 'PRIORITY' || nyckel === 'PROCESS' || nyckel === 'REFERENCEPLANE' || nyckel === 'RECESS' || nyckel === 'PROCESSINGQUALITY' || nyckel === 'USERATTRIBUTE' || (nyckel === 'COMMENT' && proc)) {
      if (!proc) {
        if (nyckel === 'PROCESSINGQUALITY' || nyckel === 'RECESS' || nyckel === 'USERATTRIBUTE' || nyckel === 'COMMENT') {
          del.falt[nyckel] = utanCitat(varde);
        } else {
          fil.varningar.push(`Rad ${radnr}: ${nyckel} utan föregående PROCESSKEY ignoreras.`);
        }
        continue;
      }
      if (nyckel === 'PROCESSPARAMETERS') vantandeParametrar.push({ proc, rad: varde });
      else if (nyckel === 'PROCESSIDENT') proc.ident = Number(utanCitat(varde));
      else if (nyckel === 'PRIORITY') proc.prioritet = Number(utanCitat(varde)) || 0;
      else if (nyckel === 'PROCESS') proc.utfor = utanCitat(varde).toUpperCase() !== 'NO';
      else {
        proc.falt[nyckel] = utanCitat(varde);
        if (nyckel === 'REFERENCEPLANE') fil.varningar.push(`Rad ${radnr}: REFERENCEPLANE på ${proc.nyckel} stöds inte i fas 1 (parametrarna tolkas i referenssidans standardram).`);
      }
      continue;
    }
    // Delens fält
    del.falt[nyckel] = utanCitat(varde);
    proc = null; // ett delfält efter processerna avslutar processen (förekommer inte i specen men tål det)
  }

  if (!Number.isFinite(fil.skala)) {
    fil.skala = 1;
    if (fil.delar.length) fil.varningar.push('SCALEUNIT saknas – antar 1 (1/10 mm).');
  }
  if (!fil.version && !fil.delar.length) throw new Error('Inte en BTL-fil: varken VERSION eller [PART] hittades.');
  if (fil.version && !/^BTL V10/i.test(fil.version)) fil.varningar.push(`Version "${fil.version}" – läsaren är skriven för BTL V10.x.`);

  // Andra passet: tal med rätt skala (SCALEUNIT kan i princip stå efter första [PART]).
  const s = skala();
  for (const { proc: pr, rad } of vantandeParametrar) {
    const { p, ovrigt } = lasParametrar(rad, s);
    Object.assign(pr.p, p);
    for (const [k, v] of Object.entries(ovrigt)) pr.falt[k] = v;
  }
  for (const d of fil.delar) {
    const f = d.falt;
    d.nr = Number(f.SINGLEMEMBERNUMBER ?? 0) || 0;
    d.designation = f.DESIGNATION ?? '';
    d.annotation = f.ANNOTATION ?? '';
    d.grupp = f.GROUP ?? '';
    d.paket = f.PACKAGE ?? '';
    d.material = f.MATERIAL ?? '';
    d.timbergrade = f.TIMBERGRADE ?? '';
    const antal = Number(f.COUNT ?? 1);
    // "Anzahl 0 wurde auf 1 zurück gesetzt" (07 §4.3, WuPWorks importlogg).
    d.antal = Number.isFinite(antal) && antal >= 1 ? Math.round(antal) : 1;
    if (!(antal >= 1)) fil.varningar.push(`Del ${d.nr}: COUNT ${f.COUNT ?? '(saknas)'} ersätts med 1 (som WuPWorks, 07 §4.3).`);
    d.langd = f.LENGTH !== undefined ? btlTal(f.LENGTH, s) : Number.NaN;
    d.hojd = f.HEIGHT !== undefined ? btlTal(f.HEIGHT, s) : Number.NaN;
    d.bredd = f.WIDTH !== undefined ? btlTal(f.WIDTH, s) : Number.NaN;
    d.uid = (f.UID ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (!Number.isFinite(d.langd)) fil.varningar.push(`Del ${d.nr} (rad ${d.rad}): LENGTH saknas eller är felaktig.`);
    if (!Number.isFinite(d.hojd)) fil.varningar.push(`Del ${d.nr} (rad ${d.rad}): HEIGHT saknas eller är felaktig.`);
    if (!Number.isFinite(d.bredd)) fil.varningar.push(`Del ${d.nr} (rad ${d.rad}): WIDTH saknas eller är felaktig.`);
  }
  return fil;
}
