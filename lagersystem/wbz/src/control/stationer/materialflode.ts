/**
 * Fabriken för materialflödets styrningsdelar i Weinmanns körordning (01 §14.1, 03 §1.3):
 *
 *   lagen (skapaLagen, CMU_001)          ← körs FÖRST, utanför denna lista
 *   012   (skapa012Tillslag, CMU_012)    ← direkt efter lagen, utanför denna lista
 *   ── skapaMaterialflode(m) ──
 *   001-ersättningar (M277, M284, M296, M369, M392, M455 – F_001_M_Funktionen/Baugruppenersatz)
 *   210 → 261 → 331 → 332 → 610 → 618 → 710
 *   ── därefter bearbetningen (470 …) och sekvensen, sist MBuss.scan() ──
 *
 * Rekommenderad montering i styrningen:
 *   [skapaLagen(), skapa012Tillslag(), ...skapaMaterialflode(m), ...bearbetning, sekvens]
 * (Weinmann kör 470-axelmodulerna mellan 332 och 610; de påverkar inte materialflödets
 * logik här, så bearbetningen kan ligga efter.)
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { MBuss } from '../mbuss.ts';
import { l001, lasTal } from '../lagen.ts';
import { skapa210 } from './s210.ts';
import { skapa261 } from './s261.ts';
import { skapa331, skapa332 } from './s331_332.ts';
import { skapa610 } from './s610.ts';
import { skapa618 } from './s618.ts';
import { skapa710 } from './s710.ts';

export { skapaLagen } from '../lagen.ts';
export { skapa012Tillslag } from './s012_tillslag.ts';

/**
 * M-funktioner som modul 001 kvitterar i materialflödet (01 §10.1):
 *  - M277 programmerat stopp: stigande flank av Zyklus Start (F_001_M_Funktionen 65168–65178)
 *  - M284 Bauteilmasse quittieren: direkt, eller med Zyklus Start när en manuell
 *    Y/Z-korrektur finns (F_001 63120–63130)
 *  - M296, M369, M392, M455: direkt, eftersom optionerna saknas (F_001_Baugruppenersatz)
 */
export function skapa001Ersatz(m: MBuss): Styrningsdel {
  const qm = new Map<number, boolean>();
  const reg = (nr: number, text: string) => m.registrera(nr, { station: '001', text, kvittens: () => qm.get(nr) === true });
  reg(277, 'NC-Satz quittieren (programmerat stopp): stigande flank Zyklus Start – 65170');
  reg(284, 'Bauteilmasse quittieren: direkt, eller Zyklus Start om manuell korrektur ≠ 0 – 63123–63130');
  reg(296, 'Messung Nullpunktverschiebung: direkt (option saknas) – 60635–60637');
  reg(369, 'Abfrage Klappe Überlänge: direkt (option saknas) – 60690–60692');
  reg(392, 'Abstapelung start: direkt (option saknas) – 60659');
  reg(455, 'Umkanten (vändstation): direkt (option saknas) – 60629–60631');
  return {
    namn: '001',
    scan(c: Styrkontext): void {
      const g = l001(c);
      qm.clear();
      qm.set(277, c.m.aktiv(277) && g.GX_001_Zyklus_start_VK);
      const korrektur =
        lasTal(c, 'GR_001_Vis_manuelle_Balkenkorrektur_Y') !== 0 ||
        lasTal(c, 'GR_001_Vis_manuelle_Balkenkorrektur_Z') !== 0 ||
        lasTal(c, 'GD_001_Softkey_Korrektur_Breite') !== 0 ||
        lasTal(c, 'GD_001_Softkey_Korrektur_Hoehe') !== 0;
      qm.set(284, c.m.aktiv(284) && (!korrektur || g.GX_001_Zyklus_start_VK));
      for (const nr of [296, 369, 392, 455]) qm.set(nr, c.m.aktiv(nr));
    },
  };
}

/** Materialflödets delar i körordning (01 §14.1: 210 → 261 → 331 → 332 → 610 → 618 → 710). */
export function skapaMaterialflode(m: MBuss): Styrningsdel[] {
  return [skapa001Ersatz(m), skapa210(m), skapa261(), skapa331(), skapa332(), skapa610(m), skapa618(m), skapa710(m)];
}
