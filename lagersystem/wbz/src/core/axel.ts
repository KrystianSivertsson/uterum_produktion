/**
 * Axelkontraktet. I dag interpolerar ISG-NC:n axlarna över PROFIdrive (telegram 116).
 * I den egna styrningen beskrivs varje axel som en positionerande drive (motsvarar
 * EPOS / telegram 111) med virtuella signaler i IoImage. Tvillingen implementerar
 * dem; mot riktig hårdvara blir de en drive-adapter.
 *
 * Kommandon (styrning → axel), signalnamn `AX.<axel>.<fält>`:
 *   FRIGIV   BOOL  regulatorfrigivning (kräver att säkerhetskretsen gett drivfrigivning)
 *   MAL      REAL  målposition mm (grader för C/A)
 *   HAST     REAL  hastighet mm/s (0 = axelns vmax)
 *   START    BOOL  stigande flank startar rörelse mot MAL
 *   STOPP    BOOL  kontrollerad stopp (feedhold) – rörelsen återupptas när STOPP faller
 *   AVBRYT   BOOL  stigande flank avbryter rörelsen (bromsar och glömmer målet)
 *   MATNING  BOOL  rörelsen är en mätfärd (G100): axeln stannar på mätsondens flank
 *   REDUCERAD BOOL reducerad hastighet/acceleration (stora tvärsnitt, M40/M41)
 * Status (axel → styrning):
 *   REDO     BOOL  frigiven och felfri
 *   IST      REAL  ärposition
 *   RORELSE  BOOL  axeln rör sig
 *   KLAR     BOOL  senaste rörelse nådde målet inom positionsfönstret (faller vid START)
 *   MATT     BOOL  mätsonden slog till under mätfärden (faller vid START)
 *   MATTPOS  REAL  ärposition vid mätsondens flank
 *   FEL      BOOL  släpfel, gräns eller drivfel
 *
 * Mätsonden kopplas i anläggningen, som i maskinen: reläerna K522/K523 väljer om
 * X1:s mätingång är B523 (rak eller inverterad) eller B526 (01 §14.3).
 */

import type { SignalDef } from './io.ts';

export const AXEL_KOMMANDON = ['FRIGIV', 'START', 'STOPP', 'AVBRYT', 'MATNING', 'REDUCERAD'] as const;
export const AXEL_KOMMANDOTAL = ['MAL', 'HAST'] as const;
export const AXEL_STATUS = ['REDO', 'RORELSE', 'KLAR', 'MATT', 'FEL'] as const;
export const AXEL_STATUSTAL = ['IST', 'MATTPOS'] as const;

/** Maskinens servoaxlar som styrningen kommenderar (rapport 02 §2, 04 §5). */
export const AXLAR = ['X1', 'X2', 'Y1', 'Z1', 'C1', 'A1', 'Z2', 'C2', 'Y3', 'Z3'] as const;
export type AxelNamn = (typeof AXLAR)[number];

/** Namnen byggs en gång och återanvänds: samma strängobjekt varje anrop, så IoImage-uppslaget slipper räkna om hashen. */
const axNamn = new Map<string, Map<string, string>>();
export function ax(axel: string, falt: string): string {
  let m = axNamn.get(axel);
  if (m === undefined) axNamn.set(axel, (m = new Map()));
  let n = m.get(falt);
  if (n === undefined) m.set(falt, (n = `AX.${axel}.${falt}`));
  return n;
}

export function axelSignaler(axel: string): SignalDef[] {
  const s: SignalDef[] = [];
  for (const f of AXEL_KOMMANDON) s.push({ namn: ax(axel, f), riktning: 'ut', typ: 'BOOL', modul: 'AX', textSv: `${axel} ${f}` });
  for (const f of AXEL_KOMMANDOTAL) s.push({ namn: ax(axel, f), riktning: 'ut', typ: 'REAL', modul: 'AX', textSv: `${axel} ${f}` });
  for (const f of AXEL_STATUS) s.push({ namn: ax(axel, f), riktning: 'in', typ: 'BOOL', modul: 'AX', textSv: `${axel} ${f}` });
  for (const f of AXEL_STATUSTAL) s.push({ namn: ax(axel, f), riktning: 'in', typ: 'REAL', modul: 'AX', textSv: `${axel} ${f}` });
  return s;
}

/**
 * Spindlar som styrs med varvtal (frässpindel S3 via NC i dag; sågen och
 * underflur via KEB-omriktare från PLC:n – deras PDO finns i I/O-listan).
 * Signaler `SP.<spindel>.<fält>`: START, RIKTNING_VANSTER, BORVARV (1/min) ut;
 * REDO, IST (1/min), UPPNATT (varvtal nått), STILLA, LAST (%) in.
 */
export const SPINDLAR = ['S3'] as const;

const spNamn = new Map<string, Map<string, string>>();
export function sp(spindel: string, falt: string): string {
  let m = spNamn.get(spindel);
  if (m === undefined) spNamn.set(spindel, (m = new Map()));
  let n = m.get(falt);
  if (n === undefined) m.set(falt, (n = `SP.${spindel}.${falt}`));
  return n;
}

export function spindelSignaler(spindel: string): SignalDef[] {
  return [
    { namn: sp(spindel, 'START'), riktning: 'ut', typ: 'BOOL', modul: 'SP' },
    { namn: sp(spindel, 'RIKTNING_VANSTER'), riktning: 'ut', typ: 'BOOL', modul: 'SP' },
    { namn: sp(spindel, 'BORVARV'), riktning: 'ut', typ: 'REAL', modul: 'SP' },
    { namn: sp(spindel, 'REDO'), riktning: 'in', typ: 'BOOL', modul: 'SP' },
    { namn: sp(spindel, 'IST'), riktning: 'in', typ: 'REAL', modul: 'SP' },
    { namn: sp(spindel, 'UPPNATT'), riktning: 'in', typ: 'BOOL', modul: 'SP' },
    { namn: sp(spindel, 'STILLA'), riktning: 'in', typ: 'BOOL', modul: 'SP' },
    { namn: sp(spindel, 'LAST'), riktning: 'in', typ: 'REAL', modul: 'SP' },
  ];
}
