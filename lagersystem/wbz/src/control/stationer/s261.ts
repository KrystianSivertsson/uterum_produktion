/**
 * Modul 261 – extern utsugning (Absaugung extern). Källa: 01 §8 (m331_332_261.md),
 * PLC F_261_Absaugung_extern_5000_00 (92863–93007), F_261_Fehler_Meldungen (93086–93122).
 * Ingen säkerhetsfunktion. M7/M8/M9 kvitteras blint i F_001_M_Funktionen och påverkar
 * inte 261 (registreras inte här).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, TOF, R_TRIG } from '../../core/iec.ts';
import { param } from '../../model/parametrar.ts';
import { DELAT, Meldung, l001, lasTal, lasX, parameterFix } from '../lagen.ts';

export const S261 = {
  K21_ABSAUGUNG_LAEUFT: 'IX_24V_A4_261_K21',
  K28_ABSAUGUNG_EIN: 'QX_24V_A4_261_K28',
} as const;

parameterFix({ namn: 'S261_BETRIEBSART', fix: 'GED_261_Betriebsart_Absaugung', standard: 1, enhet: '0/1/2', kalla: '01 §8.2, PLC 92990–93002', text: '0 = av, 1 = med sågmotorn, 2 = med CNC-programmet' });
parameterFix({ namn: 'S261_RUECKMELDUNG', fix: 'GED_261_Rueckmeldung_Absaugung_angeschlosssen', standard: 0, enhet: '0/1', kalla: '01 §8.3, PLC 93099', text: 'Återkopplingen K21 ansluten (larm 261/5)' });
parameterFix({ namn: 'S261_NACHLAUF_MS', standard: 30000, enhet: 'ms', kalla: 'F_261_Absaugung_extern t#30s (93006–93007)', text: 'Utsugningens efterlöp' });
parameterFix({ namn: 'S261_SOFTKEY_STANDARD', standard: 2, enhet: '0/1/2', kalla: 'Antagande: softkeyn GD_001_Softkey_Betriebsart_Absaugung sätts av HMI; utan HMI-värde gäller 2 (som utan powerControl_V2, 92957–92959)', text: 'Softkeyns läge när gränssnittet inte satt det' });

export function skapa261(): Styrningsdel {
  const rAus = new R_TRIG();
  const rEin = new R_TRIG();
  const rAuto = new R_TRIG();
  let visuEin = false;
  const tofNachlauf = new TOF(30000);
  const ton5 = new TON(30000);
  const m5 = new Meldung('261/5', 'niva');

  return {
    namn: '261',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const softkey = c.delat.has('GD_001_Softkey_Betriebsart_Absaugung') ? lasTal(c, 'GD_001_Softkey_Betriebsart_Absaugung') : param('S261_SOFTKEY_STANDARD');
      const fAus = rAus.kor(softkey === 0);
      const fEin = rEin.kor(softkey === 1);
      const fAuto = rAuto.kor(softkey === 2);
      const vanster = lasX(c, DELAT.SAGA_VANSTER);
      const hoger = lasX(c, DELAT.SAGA_HOGER);
      // Manuellt till (självhållning), inte när sågen går vänster
      visuEin = (lasX(c, 'GVX_261_Taster_Absaugung_ein') || fEin || visuEin) && !vanster && !lasX(c, 'GVX_261_Taster_Absaugung_aus') && !fAus && !fAuto;
      const ba = param('S261_BETRIEBSART');
      const ein = (visuEin || ((vanster || hoger) && ba === 1) || (g.GX_001_CNC_PRG_laeuft && ba === 2)) && softkey !== 0;
      const k28 = ein || tofNachlauf.kor(ein, nu, param('S261_NACHLAUF_MS'));
      io.skriv(S261.K28_ABSAUGUNG_EIN, k28);
      // 261/5 (Warnung, ej i GX_261_Fehler): återkoppling saknas 30 s – avstängd med fixdata 0
      m5.kor(c, ton5.kor(k28 && !io.x(S261.K21_ABSAUGUNG_LAEUFT) && param('S261_RUECKMELDUNG') === 1, nu));
    },
  };
}
