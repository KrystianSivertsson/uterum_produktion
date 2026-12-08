/**
 * WuPWorks sågdjupstabeller (kopior i data/wupworks/, original i Maskin-PC 2026-11-30\Program Files\Homag Group\
 * WuPWorks_4\; WuPWorks.ini i maskinkopian machine1\data\wupWorks_4: FilenameSaegetiefe=./2026681010-20.csv,
 * FilenameKombiSaegetiefe=./2026680950-20.csv). Bara läsning.
 *
 *   2026681010-20.csv  rad 4 "Saegeblatt 550mm, flanschlos, Flex25 Aggregat Fa. Benz, mit Sicherheitsabstand", rad 3 Flansch 0
 *   2026680950-20.csv  rad 4 "Saegeblatt 550 mm + kl. Saegeblattspannflansch … Flex25 mit Fraeser D=35, 88mm Stammscheibe",
 *                      rad 3 Flansch 1
 * Båda: rad 1 AlgorithmusVersion 2, rad 4 "Sicherheit, ortogonaler Abstand zu Werkstueck 2 mm".
 *
 * Uppställning (samma i båda filerna, kolumnerna hör ihop positionsvis, tom cell = inget värde):
 *   rad 7   "Winkel invers (Rotationsachse Saegeblatt zu Y-Achse)": vinkeln mellan klingans rotationsaxel och Y
 *   rad 8   "Winkeleinstellung in Grad" C->Achse = 90 − rad 7
 *   rad 9   C+   "STV, Vorderseite, schmaler Deckel, Getriebe gegenueber Holz"
 *   rad 10  C−   "STV, Vorderseite, breiter Deckel, Getriebe gegenueber Holz"
 *   rad 15  G_C+ "… schmaler Deckel, Getriebe auf Holzseite"   rad 16  G_C− "… breiter Deckel, Getriebe auf Holzseite"
 *   rad 20  "Winkel invers (Rotationsachse Saegeblatt zu Z-Achse)", rad 21 A->Achse = 90 − rad 20
 *   rad 22  A    "STV, Vorderseite, A-Achse"
 * Talen är INTE djup utan T i WuPWorks formel (kartlaggning/10 §5.3–§5.6, ur WuPWorks.exe 4.10 FUN_02243990 och
 * FUN_0221dd40) [V]: maxdjup = sin θ · (R − T), R = 275 (tools.xml 20/21), 0 om |T| ≤ 0,1 eller T ≥ R. Djupet räknas
 * vinkelrätt mot ytan där klingan går in; θ = vinkeln mellan klingans plan och ytan = 90 − värdet i raden
 * "Winkeleinstellung" (C- resp. A-inställningen). T = max(C+, C−) (val 0), max(G_C+, G_C−) (val 1, växellådan mot
 * virket vid sned lutning) eller A (val 2, ovanifrån/underifrån). Raderna läses bakifrån (θ = 90 mot mindre θ) och
 * stannar vid första tomma cell; T(θ) är en naturlig kubisk spline i indexrum, utanför raden → djup 0. Säkerhets-
 * avståndet 2 mm finns redan i talen. I drift används bara den flänslösa tabellen 2026681010-20.csv (§5.1).
 * `sagdjup` nedan är den råa tabelläsningen (linjär, rad 7-vinklar); `maxSagdjup` är WuPWorks uträkning.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Sagdjupsrad = 'C+' | 'C-' | 'G_C+' | 'G_C-' | 'A';

export interface Sagdjupstabell {
  fil: string;
  /** Rad 3: 0 = flänslös klinga, 1 = med spännfläns (Kombi). */
  flansch: number;
  /** Rad 4: säkerhetsavstånd vinkelrätt mot arbetsstycket (mm). */
  sakerhet: number;
  /** Rad 7 (C-raderna) och rad 20 (A-raden): "Winkel invers" i grader. */
  inversC: number[];
  inversA: number[];
  /** Vinkelraderna kolumn för kolumn (null = tom cell), parallella med raderna. */
  inversCkol: (number | null)[];
  inversAkol: (number | null)[];
  rader: Record<Sagdjupsrad, (number | null)[]>;
}

const RADNR: Record<Sagdjupsrad, number> = { 'C+': 9, 'C-': 10, 'G_C+': 15, 'G_C-': 16, A: 22 };

function celler(rad: string): (number | null)[] {
  return rad
    .replace(/\r$/, '')
    .split(';')
    .slice(2)
    .map((c) => (c.trim() === '' ? null : Number(c.replace(',', '.'))));
}

/** Läs en tabell (semikolonseparerad, WuPWorks AlgorithmusVersion 2). */
export function lasSagdjup(fil: string): Sagdjupstabell {
  const rader = readFileSync(fil, 'latin1').split('\n');
  const version = Number(rader[0].split(';')[1]);
  if (version !== 2) throw new Error(`${fil}: AlgorithmusVersion ${version} (väntade 2)`);
  const r4 = rader[3].split(';');
  const sIdx = r4.findIndex((c) => c.startsWith('Sicherheit'));
  const sakerhet = sIdx >= 0 ? Number(r4.slice(sIdx + 1).find((c) => c.trim() !== '')) : 0;
  const tal = (nr: number): number[] => celler(rader[nr - 1]).filter((v): v is number => v !== null);
  const ut: Record<Sagdjupsrad, (number | null)[]> = { 'C+': [], 'C-': [], 'G_C+': [], 'G_C-': [], A: [] };
  for (const [k, nr] of Object.entries(RADNR) as [Sagdjupsrad, number][]) ut[k] = celler(rader[nr - 1]);
  return { fil, flansch: Number(rader[2].split(';')[1]), sakerhet, inversC: tal(7), inversA: tal(20), inversCkol: celler(rader[6]), inversAkol: celler(rader[19]), rader: ut };
}

/**
 * Största sågdjup för raden vid "Winkel invers" `vinkel` (°), linjärt mellan grannkolumnerna. null = utanför
 * tabellen, tom cell eller negativt värde (går inte).
 */
export function sagdjup(t: Sagdjupstabell, rad: Sagdjupsrad, vinkel: number): number | null {
  // Vinkel och värde hör ihop positionsvis (kolumn för kolumn); kolumner utan vinkel räknas inte.
  const xs = rad === 'A' ? t.inversAkol : t.inversCkol;
  const par = xs.map((x, i) => [x, t.rader[rad][i]] as const).filter((p): p is readonly [number, number | null] => p[0] !== null);
  if (!par.length || vinkel < par[0][0] - 1e-9 || vinkel > par[par.length - 1][0] + 1e-9) return null;
  const i = par.findIndex((p) => p[0] >= vinkel - 1e-9);
  if (Math.abs(par[i][0] - vinkel) < 1e-9) return giltig(par[i][1]);
  const a = giltig(par[i - 1][1]);
  const b = giltig(par[i][1]);
  if (a === null || b === null) return null;
  return a + ((b - a) * (vinkel - par[i - 1][0])) / (par[i][0] - par[i - 1][0]);
}

function giltig(v: number | null | undefined): number | null {
  return v === null || v === undefined || v < 0 ? null : v;
}

let cache: { flanslos: Sagdjupstabell; flans: Sagdjupstabell } | null = null;

/** De två tabellerna ur data/wupworks/ (FilenameSaegetiefe = flänslös, FilenameKombiSaegetiefe = med fläns). */
export function sagdjupstabeller(): { flanslos: Sagdjupstabell; flans: Sagdjupstabell } {
  if (!cache) {
    const dir = new URL('../../../data/wupworks/', import.meta.url);
    cache = { flanslos: lasSagdjup(fileURLToPath(new URL('2026681010-20.csv', dir))), flans: lasSagdjup(fileURLToPath(new URL('2026680950-20.csv', dir))) };
  }
  return cache;
}

// ── WuPWorks uträkning (kartlaggning/10 §5.3–§5.6) ───────────────────────────────────────────────────────────

/** Verktygsradien i WuPWorks djupformel (tools.xml 20 Length 275, 21 Radius 275; FUN_0221dcd0) [V]. */
export const SAGDJUP_R = 275;

/** Tabellval: 0 = C (max(C+, C−)), 1 = G_C (max(G_C+, G_C−)), 2 = A. */
export type Sagdjupsval = 0 | 1 | 2;

/** En rad som WuPWorks läser den: från θ = 90 bakåt till första tomma cell, i stigande θ. */
function radBakifran(t: Sagdjupstabell, rad: Sagdjupsrad): { x: number[]; y: number[] } {
  const xs = rad === 'A' ? t.inversAkol : t.inversCkol;
  const ys = t.rader[rad];
  const x: number[] = [];
  const y: number[] = [];
  for (let i = Math.min(xs.length, ys.length) - 1; i >= 0; i--) {
    const xi = xs[i];
    const yi = ys[i];
    if (xi === null || yi === null || !Number.isFinite(yi)) {
      if (x.length) break;
      continue;
    }
    x.unshift(xi);
    y.unshift(yi);
  }
  return { x, y };
}

/**
 * Naturlig kubisk spline i indexrum (FUN_019fa500/FUN_019fab50/FUN_019f9e80): knutarna på jämnt avstånd, bara den
 * lokala parametern u följer θ. NaN utanför [x0, xn].
 */
export function splineIndexrum(x: number[], y: number[], v: number): number {
  const n = y.length - 1;
  if (n < 0 || v < x[0] - 1e-9 || v > x[n] + 1e-9) return Number.NaN;
  if (n === 0) return y[0];
  const g: number[] = new Array(n + 1);
  const d: number[] = new Array(n + 1);
  g[0] = 0.5;
  d[0] = 3 * (y[1] - y[0]) * g[0];
  for (let i = 1; i < n; i++) {
    g[i] = 1 / (4 - g[i - 1]);
    d[i] = (3 * (y[i + 1] - y[i - 1]) - d[i - 1]) * g[i];
  }
  g[n] = 1 / (2 - g[n - 1]);
  d[n] = (3 * (y[n] - y[n - 1]) - d[n - 1]) * g[n];
  const D: number[] = new Array(n + 1);
  D[n] = d[n];
  for (let i = n - 1; i >= 0; i--) D[i] = d[i] - g[i] * D[i + 1];
  let k = 1;
  while (k < n && x[k] < v - 1e-12) k++;
  const i = k - 1;
  const u = (v - x[i]) / (x[k] - x[i]);
  const a = y[i];
  const b = D[i];
  const c = 3 * (y[k] - y[i]) - 2 * D[i] - D[k];
  const e = 2 * (y[i] - y[k]) + D[i] + D[k];
  return a + b * u + c * u * u + e * u * u * u;
}

/** T(val, θ) (§5.3): val 0 = max(C+, C−), 1 = max(G_C+, G_C−), 2 = A. NaN = utanför tabellen. */
export function tabellT(t: Sagdjupstabell, val: Sagdjupsval, theta: number): number {
  const rader: Sagdjupsrad[] = val === 0 ? ['C+', 'C-'] : val === 1 ? ['G_C+', 'G_C-'] : ['A'];
  let ut = Number.NaN;
  for (const r of rader) {
    const { x, y } = radBakifran(t, r);
    const v = splineIndexrum(x, y, theta);
    if (Number.isNaN(v)) continue;
    ut = Number.isNaN(ut) ? v : Math.max(ut, v);
  }
  return ut;
}

/**
 * Största sågdjup (mm, vinkelrätt mot ytan där klingan går in) för vinkeln θ (°) mellan klingans plan och ytan (§5.4):
 * sin θ · (R − T), 0 om T saknas, |T| ≤ 0,1 eller T ≥ R. Standard: den flänslösa tabellen som WuPWorks använder i drift.
 */
export function maxSagdjup(val: Sagdjupsval, theta: number, t: Sagdjupstabell = sagdjupstabeller().flanslos): number {
  const T = tabellT(t, val, theta);
  if (!Number.isFinite(T) || Math.abs(T) <= 0.1 || T >= SAGDJUP_R) return 0;
  return Math.sin((theta * Math.PI) / 180) * (SAGDJUP_R - T);
}
