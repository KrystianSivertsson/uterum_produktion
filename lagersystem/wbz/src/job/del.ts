/**
 * Delmodellen: en BTL-[PART] som mått, antal och bearbetningar i BALKENS koordinater.
 *
 * Balkens ram (BTLSPEC s. 13, Krystians kalibrering i btl-kontroll/jamfor-btl-step.mjs rad 9–11, 52–59):
 *   X = längd (0 = balkstart = änden som går först in i maskinen), Y ∈ [0, HEIGHT], Z ∈ [0, WIDTH].
 *   RS1 = Y=0 (RE1 vid Z=0, ey = +Z)      RS2 = Z=0 (RE2 vid Y=H, ey = −Y)
 *   RS3 = Y=H (RE3 vid Z=W, ey = −Z)      RS4 = Z=W (RE4 vid Y=0, ey = +Y)
 *   Sidans lokala z pekar UT ur delen (ex × ey = ez).
 *
 * Sidmappning till WUP (07 §3.4, verifierad på fyra sätt): RS1→e3, RS2→e4, RS3→e1, RS4→e2, grupp 2-ände→e5,
 * grupp 1-ände→e6. WUP by = BTL HEIGHT, hz = BTL WIDTH. Maskinen (07 §5.4): WuPWorks lägger e2 (RS4) mot
 * bordet och e4 (RS2) uppåt; spindelriktning spri 1 = ovanifrån, 2 = bakifrån, 3 = underifrån (Unterflur),
 * 4 = framifrån, 5/6 = ändarna (04 §3.2, 07 §3.4-tabellen).
 *
 * Orientering = antal kvartsvarv om X. Orientering 0 = WuPWorks normalläge (upp = RS2, fram = RS1,
 * bak = RS3, under = RS4, maskinbredd = HEIGHT, maskinhöjd = WIDTH). Varje kvartsvarv flyttar sidorna ett
 * steg i ordningen fram → upp → bak → under [T: vilken vridning WuPWorks väljer är inte kartlagt].
 */

import type { BtlDel, BtlFil, BtlProcess } from './btl.ts';
import { processgeometri, xUtstrackning } from './processer/index.ts';
import type { Processgeometri } from './komponent.ts';

export type Vek3 = [number, number, number];
export type Maskinsida = 'fram' | 'upp' | 'bak' | 'under' | 'start' | 'slut' | 'hela';
export type Orientering = 0 | 1 | 2 | 3;

export type Bearbetningstyp =
  | 'kap' // 1/2-010 Cut
  | 'langdsnitt' // 0/3/4-010 Longitudinal Cut
  | 'dubbelkap' // 1/2-011 Double Cut (Hexenschnitt)
  | 'nockskarning' // 0-012 Ridge or Valley Cut (Grat-/Kehlschnitt)
  | 'sagsnitt' // 0/3/4-013 Saw Cut
  | 'slits' // 3/4-016 Slot
  | 'andslits' // 3/4-017 Front Slot
  | 'karv' // 3/4-020 Birds Mouth (Kerve)
  | 'nockblad' // 1/2-030 Ridge Lap ("Blatt trennend")
  | 'urtag' // 3/4-030 Lap Joint
  | 'fals' // 3/4-032 Notch/Rabbet
  | 'diagonalurtag' // 3/4-033
  | 'sateurtag' // 3/4-034 Seathing Cut
  | 'knuturtag' // 4-037 Block House Half Lap
  | 'knutande' // 3/4-038 Block House Front (Schloss)
  | 'borrning' // 3/4-040 Drilling
  | 'tapp' // 1/2-050 Tenon (Zapfen, Bugzapfen)
  | 'tapphal' // 3/4-050 Mortise (Zapfenloch)
  | 'ansats' // 3/4-052 House (Umfälzung)
  | 'ansatshal' // 3/4-053 House Mortise (Umfälzungsloch)
  | 'laxtapp' // 1/2-055 Dovetail Tenon (SW-Zapfen)
  | 'laxtapphal' // 3/4-055 Dovetail Mortise (SW-Zapfenloch)
  | 'markning' // 3/4-060 Marking
  | 'ovrig';

/** Standardnamn per bearbetningsnummer (BTLSPEC rad 834–882). */
export const PROCESSNAMN: Record<number, string> = {
  10: 'Cut / Longitudinal Cut',
  11: 'Double Cut',
  12: 'Ridge or Valley Cut',
  13: 'Saw Cut',
  16: 'Slot',
  17: 'Front Slot',
  20: 'Birds Mouth',
  30: 'Lap Joint',
  32: 'Notch',
  33: 'Diagonal Seat Cut (hsbCAD)',
  34: 'Seathing Cut',
  35: 'French Ridge Lap',
  37: 'Chamfer',
  38: 'Log House Joint',
  40: 'Drilling',
  50: 'Tenon / Mortise',
  52: 'House',
  53: 'House Mortise',
  55: 'Dovetail Tenon / Mortise',
  60: 'Marking / Labeling',
  80: 'Step Joint',
};

/** Referenssidans ram i balkens koordinater (jamfor-btl-step.mjs rad 52–59). */
export interface Sidram {
  O: Vek3;
  ex: Vek3;
  ey: Vek3;
  /** Utåtnormal. */
  ez: Vek3;
  /** Bredd/höjd för referenssidan (BTLSPEC rad 720 ff.: WRS, HRS). */
  WRS: number;
  HRS: number;
}

export function sidram(sida: number, H: number, W: number): Sidram {
  switch (sida) {
    case 1:
      return { O: [0, 0, 0], ex: [1, 0, 0], ey: [0, 0, 1], ez: [0, -1, 0], WRS: W, HRS: H };
    case 2:
      return { O: [0, H, 0], ex: [1, 0, 0], ey: [0, -1, 0], ez: [0, 0, -1], WRS: H, HRS: W };
    case 3:
      return { O: [0, H, W], ex: [1, 0, 0], ey: [0, 0, -1], ez: [0, 1, 0], WRS: W, HRS: H };
    case 4:
      return { O: [0, 0, W], ex: [1, 0, 0], ey: [0, 1, 0], ez: [0, 0, 1], WRS: H, HRS: W };
    default:
      // Sida 0 = delens koordinatsystem (BTLSPEC rad 692): behandlas som RS1.
      return { O: [0, 0, 0], ex: [1, 0, 0], ey: [0, 0, 1], ez: [0, -1, 0], WRS: W, HRS: H };
  }
}

/** BTL-sida → WUP-ebene (07 §3.4, §7.1 punkt 4). Grupp 2-ände → e5, grupp 1-ände → e6. */
export function sidaTillEbene(sida: number): number {
  return ({ 1: 3, 2: 4, 3: 1, 4: 2 } as Record<number, number>)[sida] ?? 3;
}

const SIDORDNING: Maskinsida[] = ['fram', 'upp', 'bak', 'under'];

/** Vilken BTL-sida ligger mot maskinsidan `ms` i orienteringen `o`. */
export function btlSidaFor(ms: 'fram' | 'upp' | 'bak' | 'under', o: Orientering): number {
  return ((SIDORDNING.indexOf(ms) + o) % 4) + 1;
}

/** BTL-sida (1–4) → maskinsida i orienteringen `o`. */
export function maskinsida(sida: number, o: Orientering): Maskinsida {
  if (sida < 1 || sida > 4) return 'hela';
  return SIDORDNING[(sida - 1 - o + 8) % 4];
}

/** Spindelriktning (KP[28] spri, 04 §3.2; 07 §3.4). */
export function spriFor(ms: Maskinsida): number {
  return ({ upp: 1, bak: 2, under: 3, fram: 4, start: 5, slut: 6, hela: 1 } as Record<Maskinsida, number>)[ms];
}

/** Maskinens bredd (Y, by, KP[3]) och höjd (Z, hz, KP[4]) i orienteringen (07 §3.4: by = HEIGHT, hz = WIDTH). */
export function maskinmatt(btlHojd: number, btlBredd: number, o: Orientering): { bredd: number; hojd: number } {
  return o % 2 === 0 ? { bredd: btlHojd, hojd: btlBredd } : { bredd: btlBredd, hojd: btlHojd };
}

// ── Geometri ─────────────────────────────────────────────────────────────────

const add = (a: Vek3, b: Vek3): Vek3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vek3, b: Vek3): Vek3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vek3, s: number): Vek3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vek3): Vek3 => mul(a, 1 / Math.hypot(a[0], a[1], a[2]));
const rad = (g: number): number => (g * Math.PI) / 180;

/** Kapets plan: punkt R och normal N som pekar mot den bortkapade sidan. */
export interface Kapplan {
  R: Vek3;
  N: Vek3;
  /** Var planet skär balkens kanter längs X (min/max över de fyra längskanterna). */
  xMin: number;
  xMax: number;
}

/** Rektangulärt urtag sett från referenssidan (fas 1: P06 = P07 = 90, P08 = 0). */
export interface Ficka {
  /** Längs balken. */
  x0: number;
  x1: number;
  /** Tvärs referenssidan, mätt från referenskanten (0 … WRS). */
  y0: number;
  y1: number;
  /** Djup från referenssidan. */
  djup: number;
  /** Öppen mot referenssidans kanter (fickan går ut över kanten y = 0 resp. y = WRS). */
  oppenY0: boolean;
  oppenY1: boolean;
}

export interface Borrhal {
  x: number;
  /** Från referenskanten. */
  y: number;
  djup: number;
  diameter: number;
  /** Vinkelrätt mot sidan (P07 = 90). */
  vinkelratt: boolean;
  /** I ändytan (P03 ≠ 0). */
  iAndyta: boolean;
}

export interface Markeringslinje {
  /** Start och slut i referenssidans ram (x längs balken, y från referenskanten). */
  xa: number;
  ya: number;
  xe: number;
  ye: number;
}

export interface Bearbetning {
  id: string;
  nyckel: string;
  grupp: number;
  process: number;
  sida: number;
  typ: Bearbetningstyp;
  namn: string;
  /** P-parametrar med BTL-specens förinställningar ifyllda (mm/grader, text för P15). */
  p: Record<string, number | string>;
  ident?: number;
  prioritet: number;
  utfor: boolean;
  /** WUP-ebene (07 §3.4). */
  ebene: number;
  /** Maskinsida och spindelriktning i delens orientering. */
  maskinsida: Maskinsida;
  spri: number;
  /** Utsträckning längs balken (för sortering och spännstrategi). */
  xMin: number;
  xMax: number;
  kap?: Kapplan;
  ficka?: Ficka;
  borr?: Borrhal;
  linjer?: Markeringslinje[];
  /** Tolkningsvarningar för just denna bearbetning. */
  anm: string[];
  /** Färdig processgeometri (WUP, wup-las.ts) – processgeometri() returnerar den i stället för att tolka P-parametrarna. */
  geometri?: Processgeometri;
}

export interface Del {
  /** "<SINGLEMEMBERNUMBER>" eller "<nr>.<ordningsnummer>" om numret upprepas. */
  id: string;
  nr: number;
  namn: string;
  langd: number;
  /** BTL HEIGHT/WIDTH. */
  btlHojd: number;
  btlBredd: number;
  orientering: Orientering;
  /** I maskinen (KP[3]/KP[4], 210:s måttkontroll): bredd = Y, höjd = Z. */
  bredd: number;
  hojd: number;
  antal: number;
  uid: number[];
  grupp: string;
  paket: string;
  material: string;
  annotation: string;
  bearbetningar: Bearbetning[];
  varningar: string[];
}

function num(p: Record<string, number | string>, k: string, standard: number): number {
  const v = p[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : standard;
}

type Forinstallning = Record<string, number | string | ((r: Sidram, L: number) => number)>;

const HRS2 = (r: Sidram): number => r.HRS / 2;
const WRS2 = (r: Sidram): number => r.WRS / 2;
const TAPP: Forinstallning = { P01: 0, P02: WRS2, P04: 0, P05: 0, P06: 90, P07: 90, P08: 90, P10: 0, P11: 40, P12: 40, P14: 0, P15: 0 };
const TAPPHAL: Forinstallning = { P01: 0, P02: WRS2, P03: 0, P04: 0, P06: 0, P07: 90, P08: 90, P10: 0, P11: 40, P12: 40, P13: 200, P14: 0, P15: 0, P16: 90 };

/**
 * Förinställningar per process och grupp enligt BTLSPEC ("All parameters of the processings are optional, missing
 * parameters have the value defined under presettings", rad 580 ff.; tabellerna "Parameters …" i avsnitt 6).
 * Avvikelser: 050 P04 har "90" i specen (tryckfel) – 0 = automatic som i BTLx TenonShapeType; 060 P04 = 146 när
 * det finns text (specens "0 (no text) / 146 (with text)").
 */
export function forinstallning(process: number, grupp: number): Forinstallning {
  const separerande = grupp === 1 || grupp === 2;
  switch (process) {
    case 10: // Cut 1/2-010 (BTLSPEC rad 892–909), Longitudinal Cut 0/3/4-010 (rad 911–981)
      return separerande
        ? { P01: 0, P02: 0, P03: 0, P06: 90, P07: 90 }
        : { P01: 0, P02: 20, P04: 0, P07: 45, P11: 0, P12: 0, P13: 90, P14: 90 };
    case 11: // Double Cut (rad 983–1006)
      return { P01: 0, P02: 50, P06: 45, P07: 90, P08: 90, P09: 90 };
    case 12: // Ridge or Valley Cut (rad 1008–1073)
      return { P01: 0, P02: (r) => r.WRS / 2, P04: 0, P07: 45, P09: 45, P11: 0, P12: 0, P13: 90, P14: 90, P15: 90, P16: 90 };
    case 13: // Saw Cut (rad 1075–1102)
      return { P01: 0, P02: 0, P03: 0, P06: 90, P07: 90, P08: 0, P11: HRS2, P12: (r) => r.WRS };
    case 16: // Slot (rad 1276–1312)
      return { P01: 0, P02: 0, P03: 0, P04: 0, P06: 0, P07: 90, P08: 90, P09: 90, P10: 0, P11: 100, P12: 200, P13: 10, P14: 0, P15: 0 };
    case 17: // Front Slot (rad 1320–1366)
      return { P01: 0, P02: 0, P03: 0, P04: 0, P06: 90, P07: 90, P08: 90, P11: 20, P12: 40, P13: 40 };
    case 20: // Birds Mouth (rad 1506–1559)
      return { P01: 0, P02: 0, P04: 0, P05: 0, P06: 90, P07: 45, P08: 135, P09: 0, P10: 0, P11: 20, P12: 20, P13: 0, P14: 0, P15: 0 };
    case 30: // Ridge Lap 1/2-030 (rad 1773–1791), Lap Joint 3/4-030 (rad 1826–1870)
      return separerande
        ? { P01: 0, P02: 0, P06: 90, P11: HRS2, P12: 100, P13: 0 }
        : { P01: 0, P02: 0, P03: 0, P04: 0, P06: 90, P07: 90, P08: 0, P09: 0, P10: 0, P11: HRS2, P12: 100, P13: 0, P14: 0 };
    case 32: // Notch/Rabbet (rad 1918–1952)
      return { P01: 0, P02: 0, P04: 0, P11: 20, P12: 20, P13: 200 };
    case 33: // Block House Half Lap, Stair Riser Dado (rad 1960–1975)
      return { P01: 0, P06: 90, P11: 20, P12: 20, P13: (r) => r.WRS };
    case 34: // Seathing Cut (rad 1981–1992)
      return { P01: 0, P11: 1, P12: (_r, L) => L };
    case 36: // Chamfer (rad 2029–2048)
      return { P01: 0, P04: 1, P11: 1, P12: (_r, L) => L, P15: 0 };
    case 37: // Block House Half Lap 4-037 (rad 2110–2153)
      return { P01: 0, P03: 0, P04: 0, P05: 0, P08: 10, P09: 100, P10: 10, P11: 100, P12: 10, P13: 100, P14: 10, P15: 100, P16: HRS2, P17: (r) => r.HRS, P18: (r) => r.HRS, P19: 0 };
    case 38: // Block House Front (rad 2161–2181)
      return { P01: 0, P04: 0, P06: 90, P11: 15, P12: 10, P13: 25, P15: 100 };
    case 40: // Drilling (rad 2248–2275) – OBS P07-förinställning 45°
      return { P01: 0, P02: 0, P03: 0, P06: 90, P07: 45, P11: (r) => r.HRS, P12: 20 };
    case 50: // Tenon 1/2-050 (rad 2282–2311), Mortise 3/4-050 (rad 2384–2417)
      return separerande ? TAPP : TAPPHAL;
    case 52: // House (rad 2476–2487): som Tenon utom P05 (odefinierad) och P09 (PROCESSIDENT för tappen)
      return { ...TAPP, P05: 0, P09: 0 };
    case 53: // House Mortise (rad 2503–2512): som Mortise plus P09
      return { ...TAPPHAL, P09: 0 };
    case 55: // Dovetail Tenon 1/2-055 (rad 2520–2550), Dovetail Mortise 3/4-055 (rad 2558–2592)
      return separerande
        ? { P01: 0, P02: WRS2, P04: 0, P06: 90, P07: 90, P08: 90, P09: 0, P10: 0, P11: 28, P12: 45, P14: 0, P15: 0 }
        : { P01: 0, P02: WRS2, P03: 0, P04: 0, P05: 0, P06: 0, P07: 90, P09: 0, P10: 0, P11: 28, P12: 45, P13: 200, P14: 0, P15: 0 };
    case 60: // Marking (rad 2718–2745)
      return { P01: 0, P02: 0, P04: 0, P06: 90, P07: 90, P11: 100, P12: 0, P13: 200, P15: '' };
    default:
      return {};
  }
}

/** Parametrarna med BTL-specens förinställningar ifyllda där de saknas. */
export function medForinstallning(pr: Pick<BtlProcess, 'process' | 'grupp' | 'sida' | 'p'>, H: number, W: number, L: number): Record<string, number | string> {
  const r = sidram(pr.sida, H, W);
  const p = { ...pr.p };
  for (const [k, v] of Object.entries(forinstallning(pr.process, pr.grupp))) {
    if (p[k] === undefined) p[k] = typeof v === 'function' ? v(r, L) : v;
  }
  // 060 P04: "0 (no text) / 146 (with text)" (BTLSPEC rad 2722).
  if (pr.process === 60 && pr.p.P04 === undefined && typeof p.P15 === 'string' && p.P15.length) p.P04 = 146;
  return p;
}

function typFor(pr: BtlProcess): Bearbetningstyp {
  const g34 = pr.grupp === 3 || pr.grupp === 4;
  const g12 = pr.grupp === 1 || pr.grupp === 2;
  switch (pr.process) {
    case 10:
      return g12 ? 'kap' : 'langdsnitt';
    case 11:
      return 'dubbelkap';
    case 12:
      return 'nockskarning';
    case 13:
      return 'sagsnitt';
    case 16:
      return 'slits';
    case 17:
      return 'andslits';
    case 20:
      return 'karv';
    case 30:
      return g34 ? 'urtag' : g12 ? 'nockblad' : 'ovrig';
    case 32:
      return 'fals';
    case 33:
      return 'diagonalurtag';
    case 34:
      return 'sateurtag';
    case 37:
      return 'knuturtag';
    case 38:
      return 'knutande';
    case 40:
      return 'borrning';
    case 50:
      return g12 ? 'tapp' : 'tapphal';
    case 52:
      return 'ansats';
    case 53:
      return 'ansatshal';
    case 55:
      return g12 ? 'laxtapp' : 'laxtapphal';
    case 60:
      return 'markning';
    default:
      return 'ovrig';
  }
}

/**
 * Kapets plan (jamfor-btl-step.mjs rad 120–131, kalibrerat mot hsbCAD): kanten i sidans plan med P06 mot RE,
 * ytan lutar P07 mot sidan, båda mätta på den sida av snittet som BLIR KVAR (BTLSPEC s. 19).
 */
export function kapplan(grupp: number, p: Record<string, number | string>, r: Sidram, H: number, W: number): Kapplan {
  const R = add(add(r.O, mul(r.ex, num(p, 'P01', 0))), sub(mul(r.ey, num(p, 'P02', 0)), mul(r.ez, num(p, 'P03', 0))));
  const c6 = Math.cos(rad(num(p, 'P06', 90)));
  const s6 = Math.sin(rad(num(p, 'P06', 90)));
  const s7 = Math.sin(rad(num(p, 'P07', 90)));
  const c7 = Math.cos(rad(num(p, 'P07', 90)));
  const ne = grupp === 2 ? sub(mul(r.ex, s6), mul(r.ey, c6)) : sub(mul(r.ex, -s6), mul(r.ey, c6));
  const N = unit(mul(add(mul(ne, s7), mul(r.ez, c7)), -1));
  return kapGenom(R, N, H, W);
}

/** Kapplanet genom R med normalen N (mot spillet) och dess utsträckning längs balken. */
export function kapGenom(R: Vek3, N: Vek3, H: number, W: number): Kapplan {
  // Skärning med de fyra längskanterna (y,z) ∈ {0,H} × {0,W}: x = R.x − (N.y·(y−R.y) + N.z·(z−R.z)) / N.x
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  if (Math.abs(N[0]) > 1e-9) {
    for (const y of [0, H])
      for (const z of [0, W]) {
        const x = R[0] - (N[1] * (y - R[1]) + N[2] * (z - R[2])) / N[0];
        xMin = Math.min(xMin, x);
        xMax = Math.max(xMax, x);
      }
  } else {
    xMin = xMax = R[0];
  }
  return { R, N, xMin, xMax };
}

/**
 * Bearbetningar som WuPWorks gör från en ändyta (RBE2 i e5/e6: 1-050 → e6, 2-055 och 4-052 → e5, ReichertBalkon och
 * TESTVERBINDUNG-filerna): process:grupp → maskinsida. Grupp 1/3 = balkslut, 2/4 = balkstart.
 */
const ANDBEARBETNING: Record<string, Maskinsida> = {
  '17:3': 'slut',
  '17:4': 'start',
  '50:1': 'slut',
  '50:2': 'start',
  '52:3': 'slut',
  '52:4': 'start',
  '55:1': 'slut',
  '55:2': 'start',
};

/** Bygg delmodellen för en BTL-del i given orientering. */
export function byggDel(b: BtlDel, orientering: Orientering, id: string): Del {
  const H = b.hojd;
  const W = b.bredd;
  const L = b.langd;
  const { bredd, hojd } = maskinmatt(H, W, orientering);
  const del: Del = {
    id,
    nr: b.nr,
    namn: b.designation || `Del ${b.nr}`,
    langd: L,
    btlHojd: H,
    btlBredd: W,
    orientering,
    bredd,
    hojd,
    antal: b.antal,
    uid: b.uid,
    grupp: b.grupp,
    paket: b.paket,
    material: b.material,
    annotation: b.annotation,
    bearbetningar: [],
    varningar: [],
  };
  for (const pr of b.processer) {
    const p = medForinstallning(pr, H, W, L);
    const r = sidram(pr.sida, H, W);
    const typ = typFor(pr);
    let ebene = sidaTillEbene(pr.sida);
    let ms = maskinsida(pr.sida, orientering);
    // PROCESSIDENT är inte alltid unik i filen: id:t måste vara det, annars hittar vändningen (plan.ts, validera.ts
    // find(x.id === b.id)) fel bearbetning [V: SSW_1200_800_p3.btl #1, två 4-055-2 med PROCESSIDENT 6 – den andra
    // planerades på den förstas läge efter vändningen, andel 0 %].
    let bid = `${id}:${pr.ident ?? del.bearbetningar.length + 1}`;
    if (del.bearbetningar.some((x) => x.id === bid)) bid = `${bid}.${del.bearbetningar.length + 1}`;
    if (pr.geometri) {
      // WUP (wup-las.ts): geometrin är redan i delens ram; ändytorna (e5/e6) bearbetas från start/slut.
      const and = pr.ebene === 5 ? 'start' : pr.ebene === 6 ? 'slut' : undefined;
      const msG: Maskinsida = and ?? ms;
      const g: Bearbetning = {
        id: bid,
        nyckel: pr.nyckel,
        grupp: pr.grupp,
        process: pr.process,
        sida: pr.sida,
        typ,
        namn: pr.namn || `Process ${pr.process}`,
        p,
        ident: pr.ident,
        prioritet: pr.prioritet,
        utfor: pr.utfor,
        ebene: pr.ebene ?? ebene,
        maskinsida: msG,
        spri: spriFor(msG),
        xMin: 0,
        xMax: 0,
        anm: [],
        geometri: pr.geometri,
      };
      const x = xUtstrackning(pr.geometri, del);
      if (x) {
        g.xMin = x.xMin;
        g.xMax = x.xMax;
      }
      // Kap ur MPR (mpr-las.ts): ett snitt utan begränsning är kapplanet (N mot spillet, som kapplan).
      const k0 = pr.geometri.komponenter[0];
      if (typ === 'kap' && pr.geometri.komponenter.length === 1 && k0.typ === 'snitt' && !k0.inom) {
        const kp = kapGenom(k0.plan.R, k0.plan.N, H, W);
        g.kap = kp;
        g.xMin = kp.xMin;
        g.xMax = kp.xMax;
      }
      del.bearbetningar.push(g);
      continue;
    }
    const bearb: Bearbetning = {
      id: bid,
      nyckel: pr.nyckel,
      grupp: pr.grupp,
      process: pr.process,
      sida: pr.sida,
      typ,
      namn: pr.namn || PROCESSNAMN[pr.process] || `Process ${pr.process}`,
      p,
      ident: pr.ident,
      prioritet: pr.prioritet,
      utfor: pr.utfor,
      ebene,
      maskinsida: ms,
      spri: spriFor(ms),
      xMin: num(p, 'P01', 0),
      xMax: num(p, 'P01', 0),
      anm: [],
    };
    if (typ === 'kap') {
      bearb.kap = kapplan(pr.grupp, p, r, H, W);
      bearb.xMin = bearb.kap.xMin;
      bearb.xMax = bearb.kap.xMax;
    } else if (typ === 'urtag') {
      // Urtag (jamfor-btl-step.mjs rad 132–158): V1 vid P01, grupp 4 → mot +x, grupp 3 → mot −x, längd P12,
      // djup P11 från sidan, bredd P14 (0 ⇒ WRS − P02, 07 §4.3 "P14 = 0 blir hela sidans bredd").
      const x = num(p, 'P01', 0);
      const l = num(p, 'P12', 100);
      const x0 = pr.grupp === 4 ? x : x - l;
      const y0 = num(p, 'P02', 0);
      const p14 = num(p, 'P14', 0) || r.WRS - y0;
      bearb.ficka = { x0, x1: x0 + l, y0, y1: y0 + p14, djup: num(p, 'P11', r.HRS / 2), oppenY0: y0 <= 1e-6, oppenY1: y0 + p14 >= r.WRS - 1e-6 };
      if (Math.abs(num(p, 'P06', 90) - 90) > 0.01 || Math.abs(num(p, 'P07', 90) - 90) > 0.01 || Math.abs(num(p, 'P08', 0)) > 0.01 || num(p, 'P13', 0) > 0.01) {
        bearb.anm.push(`${pr.nyckel}: snett urtag (P06/P07/P08/P13 ≠ standard) – fas 1 fräser bara raka fickor`);
      }
      bearb.xMin = x0;
      bearb.xMax = x0 + l;
    } else if (typ === 'sateurtag') {
      // SeatCut (jamfor-btl-step.mjs rad 176–180): platt säte över hela bredden, djup P11, längd P12, grupp 3 slutar vid P01.
      const x = num(p, 'P01', 0);
      const l = num(p, 'P12', L);
      const x0 = pr.grupp === 4 ? x : x - l;
      bearb.ficka = { x0, x1: x0 + l, y0: 0, y1: r.WRS, djup: num(p, 'P11', 1), oppenY0: true, oppenY1: true };
      bearb.xMin = x0;
      bearb.xMax = x0 + l;
    } else if (typ === 'borrning') {
      // Drilling (BTLSPEC rad 2248–2275; jamfor-btl-step.mjs rad 181–189): P03 ≠ 0 ⇒ i ändytan
      // (grupp 4 vid x = 0, grupp 3 vid x = P01). P11 = DJUP, P12 = DIAMETER (07 §6.2).
      const iAndyta = Math.abs(num(p, 'P03', 0)) > 0.01;
      const x = iAndyta ? (pr.grupp === 4 ? 0 : num(p, 'P01', L)) : num(p, 'P01', 0);
      bearb.borr = { x, y: num(p, 'P02', 0), djup: num(p, 'P11', r.HRS), diameter: num(p, 'P12', 20), vinkelratt: Math.abs(num(p, 'P07', 45) - 90) < 0.01, iAndyta };
      if (iAndyta) {
        ms = pr.grupp === 4 ? 'start' : 'slut';
        ebene = pr.grupp === 4 ? 5 : 6;
        bearb.maskinsida = ms;
        bearb.spri = spriFor(ms);
        bearb.ebene = ebene;
      }
      const ut = iAndyta ? bearb.borr.djup : bearb.borr.diameter / 2;
      bearb.xMin = pr.grupp === 4 && iAndyta ? 0 : x - ut;
      bearb.xMax = pr.grupp === 3 && iAndyta ? x : x + ut;
    } else if (typ === 'markning') {
      // Marking (BTLSPEC rad 2716–2745): linje genom (P01, P02) med vinkeln P06 mot referenskanten.
      // Fas 1: P12 = 0 ⇒ till motstående kant; P11 > 0 ⇒ två parallella linjer (fyrhörning förenklad).
      const x = num(p, 'P01', 0);
      const y = num(p, 'P02', 0);
      const a6 = rad(num(p, 'P06', 90));
      const hojdLinje = num(p, 'P12', 0) || r.WRS - y;
      const linje = (x0: number): Markeringslinje => {
        const dx = Math.abs(Math.sin(a6)) > 1e-9 ? (hojdLinje * Math.cos(a6)) / Math.sin(a6) : 0;
        return { xa: x0, ya: y, xe: x0 + dx, ye: y + hojdLinje };
      };
      const linjer = [linje(x)];
      const p11 = num(p, 'P11', 100);
      if (p11 > 0.01) linjer.push(linje(x + p11));
      if (Math.abs(num(p, 'P06', 90) - 180) < 0.01) bearb.anm.push(`${pr.nyckel}: horisontell märklinje (P06 = 180) stöds inte i fas 1`);
      const txt = p.P15;
      if (typeof txt === 'string' && txt.length) bearb.anm.push(`${pr.nyckel}: texten "${txt}" skrivs inte i fas 1 (KN går till skrivaren, 07 §5.1)`);
      bearb.linjer = linjer;
      bearb.xMin = Math.min(...linjer.flatMap((l) => [l.xa, l.xe]));
      bearb.xMax = Math.max(...linjer.flatMap((l) => [l.xa, l.xe]));
    } else if (typ === 'diagonalurtag') {
      // OpenDiagonalSeatCut (jamfor-btl-step.mjs rad 159–175): punkten mitt i spåret på RE, bredd P13.
      const x = num(p, 'P01', 0);
      const b13 = num(p, 'P13', r.WRS);
      bearb.xMin = x - b13;
      bearb.xMax = x + b13;
    } else {
      // Fas 2-processerna: bearbetas från ändytan (tappar, ansats, ändspår – WuPWorks RBE2 i e5/e6), och
      // utsträckningen längs balken tas ur processgeometrins avverkning (src/job/processer/).
      const fran = ANDBEARBETNING[`${pr.process}:${pr.grupp}`];
      if (fran) {
        ms = fran;
        bearb.maskinsida = ms;
        bearb.spri = spriFor(ms);
        bearb.ebene = fran === 'start' ? 5 : 6;
      }
      del.bearbetningar.push(bearb);
      const pg = processgeometri(bearb, del);
      const x = 'fel' in pg ? null : xUtstrackning(pg, del);
      if (x) {
        bearb.xMin = x.xMin;
        bearb.xMax = x.xMax;
      }
      continue;
    }
    del.bearbetningar.push(bearb);
  }
  return del;
}

/** Punkt i balkens ram → maskinens tvärkoordinater (y' från framsidan, z' från undersidan). */
export function tillMaskin(p: Vek3, o: Orientering, H: number, W: number): { y: number; z: number } {
  const fram = sidram(btlSidaFor('fram', o), H, W);
  const under = sidram(btlSidaFor('under', o), H, W);
  return { y: dot(sub(p, fram.O), mul(fram.ez, -1)), z: dot(sub(p, under.O), mul(under.ez, -1)) };
}

/** Riktning i balkens ram → maskinens ram (x, y', z'). */
export function riktningTillMaskin(v: Vek3, o: Orientering, H: number, W: number): Vek3 {
  const fram = sidram(btlSidaFor('fram', o), H, W);
  const under = sidram(btlSidaFor('under', o), H, W);
  return [v[0], dot(v, mul(fram.ez, -1)), dot(v, mul(under.ez, -1))];
}

/** Punkt i referenssidans ram (x, y från RE, djup in i delen) → balkens ram. */
export function sidpunkt(r: Sidram, x: number, y: number, djup = 0): Vek3 {
  return add(add(r.O, mul(r.ex, x)), sub(mul(r.ey, y), mul(r.ez, djup)));
}

/** Alla delar i en BTL-fil. Orientering väljs av anroparen (validera.ts: valjOrientering). */
export function delarUrBtl(fil: BtlFil, orienteringFor: (b: BtlDel) => Orientering = () => 0): Del[] {
  const sedda = new Map<number, number>();
  return fil.delar.map((b) => {
    const n = (sedda.get(b.nr) ?? 0) + 1;
    sedda.set(b.nr, n);
    const id = n === 1 ? String(b.nr) : `${b.nr}.${n}`;
    return byggDel(b, orienteringFor(b), id);
  });
}
