/**
 * BTL-bearbetning → Processgeometri (src/job/komponent.ts): vad som ska bort och hur det tillverkas, i delens ram.
 * Ingången som planeraren (plan.ts), CAM (src/job/cam/) och tvillingens facit (src/twin/facit.ts) använder.
 *
 * Källor i prioritetsordning: Krystians formler i btl-kontroll/jamfor-btl-step.mjs (010, 030, 033, 034, 040 i
 * ändytan, kalibrerade mot hsbCAD:s STEP), BTL-specen btl_v106 (BTLSPEC, sidnummer = PDF-sidan) och BTLx 1.0 för
 * figurerna, sist hur WuPWorks översatt samma filer (UNIT @BTL10-…@ i WUP-filerna i maskinkopian).
 * Varje tolkning som inte står i specen markeras [T] i anm och i kommentaren vid koden.
 */

import type { Bearbetning, Del } from '../del.ts';
import type { Processgeometri } from '../komponent.ts';
import { ProcessFel, Utanfor, ctxFor, fel, type Ctx } from './gemensam.ts';
import { dubbelkap011, kap010, langdsnitt010, nockskarning012, sagsnitt013 } from './kap.ts';
import { andslits017, diagonalurtag033, fals032, karv020, knutande038, knuturtag037, nockblad030, sateurtag034, slits016, urtag030 } from './urtag.ts';
import { ansats052, laxtapp055, laxtapphal055, tapp050, tapphal050 } from './tapp.ts';
import { borr040, markering060 } from './ovriga.ts';
import { utstrackning } from './vektor.ts';

type Tolk = (c: Ctx) => Processgeometri;

/** Processerna per nummer och tillåtna grupper (BTLSPEC rad 834–882). */
const PROCESSER: Record<number, { grupper: Record<number, Tolk>; namn: string }> = {
  10: { namn: 'Cut / Longitudinal Cut', grupper: { 1: kap010, 2: kap010, 0: langdsnitt010, 3: langdsnitt010, 4: langdsnitt010 } },
  11: { namn: 'Double Cut', grupper: { 1: dubbelkap011, 2: dubbelkap011 } },
  12: { namn: 'Ridge or Valley Cut', grupper: { 0: nockskarning012 } },
  13: { namn: 'Saw Cut', grupper: { 0: sagsnitt013, 3: sagsnitt013, 4: sagsnitt013 } },
  16: { namn: 'Slot', grupper: { 3: slits016, 4: slits016 } },
  17: { namn: 'Front Slot', grupper: { 3: andslits017, 4: andslits017 } },
  20: { namn: 'Birds Mouth', grupper: { 3: karv020, 4: karv020 } },
  30: { namn: 'Ridge Lap / Lap Joint', grupper: { 1: nockblad030, 2: nockblad030, 3: urtag030, 4: urtag030 } },
  32: { namn: 'Notch/Rabbet', grupper: { 3: fals032, 4: fals032 } },
  33: { namn: 'Block House Half Lap, Stair Riser Dado', grupper: { 3: diagonalurtag033, 4: diagonalurtag033 } },
  34: { namn: 'Seathing Cut', grupper: { 3: sateurtag034, 4: sateurtag034 } },
  37: { namn: 'Block House Half Lap', grupper: { 4: knuturtag037 } },
  38: { namn: 'Block House Front', grupper: { 3: knutande038, 4: knutande038 } },
  40: { namn: 'Drilling', grupper: { 3: borr040, 4: borr040 } },
  50: { namn: 'Tenon / Mortise', grupper: { 1: tapp050, 2: tapp050, 3: tapphal050, 4: tapphal050 } },
  52: { namn: 'House', grupper: { 3: ansats052, 4: ansats052 } },
  53: { namn: 'House Mortise', grupper: { 3: tapphal050, 4: tapphal050 } },
  55: { namn: 'Dovetail Tenon / Mortise', grupper: { 1: laxtapp055, 2: laxtapp055, 3: laxtapphal055, 4: laxtapphal055 } },
  60: { namn: 'Marking / Labeling', grupper: { 3: markering060, 4: markering060 } },
};

/** Processer i specen som inte förekommer i korpusen och därför inte är tolkade (BTLSPEC rad 834–882). */
const EJ_TOLKADE: Record<number, string> = {
  25: 'Hip or Valley Rafter Notch',
  35: 'French Ridge Lap',
  36: 'Chamfer',
  39: 'Pocket',
  51: 'Mortise Front',
  56: 'Dovetail Mortise Front',
  61: 'Text',
  70: 'Simple Scarf',
  71: 'Scarf Joint',
  80: 'Step Joint',
  90: 'Planing',
};

export function processgeometri(op: Bearbetning, del: Del): Processgeometri | { fel: string } {
  // WUP (wup-las.ts): geometrin är redan färdig i delens ram.
  if (op.geometri) return op.geometri;
  try {
    if (!(del.langd > 0 && del.btlHojd > 0 && del.btlBredd > 0)) fel('delens mått saknas');
    if (op.process === 300) fel('0-300 placerar en del i ett råämne ([RAWPART]) – ingen bearbetning, stöds inte');
    const def = PROCESSER[op.process];
    if (!def) {
      const namn = EJ_TOLKADE[op.process];
      fel(namn ? `${namn} (${String(op.process).padStart(3, '0')}) är inte tolkad – förekommer inte i korpusen` : `process ${String(op.process).padStart(3, '0')} finns inte i BTL-specen V10.6`);
    }
    const tolk = def.grupper[op.grupp];
    if (!tolk) fel(`grupp ${op.grupp} finns inte för ${def.namn} (${String(op.process).padStart(3, '0')}) i BTL-specen – tillåtna grupper ${Object.keys(def.grupper).join('/')}`);
    if (op.sida < 0 || op.sida > 4) fel(`referenssida ${op.sida} finns inte`);
    const c = ctxFor(op, del);
    if (!op.utfor) c.anm.push('PROCESS: NO – ska inte tillverkas');
    return tolk(c);
  } catch (e) {
    if (e instanceof Utanfor) return { komponenter: [], avverkning: { volymer: [], cylindrar: [] }, anm: [`${e.message} – inget att tillverka`] };
    if (e instanceof ProcessFel) return { fel: `${op.nyckel}: ${e.message}` };
    throw e;
  }
}

/** Avverkningens utsträckning längs balken inom delen (för sortering och spännstrategi), eller null. */
export function xUtstrackning(pg: Processgeometri, del: Del): { xMin: number; xMax: number } | null {
  const u = utstrackning(pg.avverkning, del);
  if (u) return { xMin: u.min[0], xMax: u.max[0] };
  // Märkning: linjernas och textens läge.
  const xs: number[] = [];
  for (const k of pg.komponenter) if (k.typ === 'markering') for (const l of k.linjer) xs.push(l.a[0], l.e[0]);
  for (const k of pg.komponenter) if (k.typ === 'markering' && k.text) xs.push(k.text.pos[0]);
  return xs.length ? { xMin: Math.min(...xs), xMax: Math.max(...xs) } : null;
}

export { SNITTBREDD } from './kap.ts';
export { KERVHAL_DIAMETER } from './urtag.ts';
export { LAXSTJART_VINKEL, RUNDAT_HORN } from './tapp.ts';
