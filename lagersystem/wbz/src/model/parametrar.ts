/**
 * Styrningens egna parametrar (grundregel 5 i ARKITEKTUR.md): varje gräns och tid
 * som logiken använder är en namngiven parameter med källa. Standardvärdet tas ur
 * Weinmanns fixdata när det finns där, annars ur kartläggningen. Värden kan ändras
 * vid körning (gränssnittet visar alla), men källan och originalvärdet finns kvar.
 */

import { fixEller } from './maskin.ts';

export interface Parameter {
  namn: string;
  varde: number;
  original: number;
  enhet: string;
  /** Var värdet kommer ifrån: fixdataparameter eller rapport + avsnitt. */
  kalla: string;
  text: string;
  /** Satt av en medveten avvikelse från Weinmann (beslut). */
  andradAv?: string;
}

const register = new Map<string, Parameter>();

export function definieraParameter(p: Omit<Parameter, 'original'> & { fixdata?: string }): Parameter {
  const varde = p.fixdata ? fixEller(p.fixdata, p.varde) : p.varde;
  const kalla = p.fixdata ? `fixdata ${p.fixdata}` : p.kalla;
  const finns = register.get(p.namn);
  if (finns) return finns;
  const ny: Parameter = { namn: p.namn, varde, original: varde, enhet: p.enhet, kalla, text: p.text };
  register.set(p.namn, ny);
  return ny;
}

export function param(namn: string): number {
  const p = register.get(namn);
  if (!p) throw new Error(`Okänd parameter: ${namn} (definiera den med definieraParameter)`);
  return p.varde;
}

export function sattParameter(namn: string, varde: number, andradAv: string): void {
  const p = register.get(namn);
  if (!p) throw new Error(`Okänd parameter: ${namn}`);
  p.varde = varde;
  p.andradAv = andradAv;
}

export function aterstallParametrar(): void {
  for (const p of register.values()) {
    p.varde = p.original;
    delete p.andradAv;
  }
}

export function allaParametrar(): Parameter[] {
  return [...register.values()].sort((a, b) => a.namn.localeCompare(b.namn));
}

// ── Gemensamma parametrar ───────────────────────────────────────────────────
// Stationsspecifika parametrar definieras i respektive stationsfil.

definieraParameter({
  namn: 'CYKELTID_MS',
  varde: 4,
  enhet: 'ms',
  kalla: 'ARKITEKTUR.md (Weinmanns T01-tid okänd, 03 §6 fråga 1)',
  text: 'Styrningens scan-cykel i simulerad tid',
});
definieraParameter({
  namn: 'MIN_BALKBREDD_MATT',
  varde: 45,
  enhet: 'mm',
  kalla: 'PLC F_210_Fehler_Meldungen, rad 15 (hårdkodat < 45 → fel 210/15)',
  text: 'Minsta uppmätta bredd i huvudspänningen innan fel 210/15',
});
definieraParameter({
  namn: 'MIN_BALKBREDD_JOBB',
  varde: 45,
  enhet: 'mm',
  kalla: 'Krystians beslut 2026-11-30 (45 i stället för WuPWorks-standarden 50, datablad 20 × 50); samma som mätgränsen MIN_BALKBREDD_MATT',
  text: 'Minsta bredd som jobbförberedelsen tar emot',
});
definieraParameter({
  namn: 'MIN_BALKHOJD_JOBB',
  varde: 20,
  enhet: 'mm',
  kalla: 'Datablad 8482613140: min 20 × 50',
  text: 'Minsta höjd som jobbförberedelsen tar emot',
});
definieraParameter({
  namn: 'MAX_BALKBREDD',
  varde: 455,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] MaxBalkenbreite',
  text: 'Största bredd',
});
definieraParameter({
  namn: 'MAX_BALKHOJD',
  varde: 200,
  enhet: 'mm',
  kalla: 'Datablad: max 200 × 455; WuPWorks 3 MAX_HOEHE=200',
  text: 'Största höjd',
});
definieraParameter({
  namn: 'MAX_BALKLANGD',
  varde: 14800,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] MaxBalkenlaenge (06 §4)',
  text: 'Största längd',
});
definieraParameter({
  namn: 'MATTTOLERANS',
  varde: 10,
  enhet: 'mm',
  kalla: 'fixdata GED_210_Balkenbreite_Fenster_fuer_Fehlermeldung',
  fixdata: 'GED_210_Balkenbreite_Fenster_fuer_Fehlermeldung',
  text: 'Tillåten avvikelse uppmätt bredd/höjd mot jobbets mått (fel 210/16, 210/17)',
});
definieraParameter({
  namn: 'WINTERBETRIEB',
  varde: 2,
  enhet: '1=av 2=på',
  kalla: 'fixdata GED_001_Winterbetrieb',
  fixdata: 'GED_001_Winterbetrieb',
  text: 'Vinterläge: längre tider i avskiljningen',
});
