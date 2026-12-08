/**
 * Modul 331 (avfallsband, inmatningssidan) och 332 (godsband, utmatningssidan).
 * Källa: 01 §7 (m331_332_261.md), PLC F_331_* (93231–93512), F_332_* (93572–93733),
 * PIQ_331/332 (108298–108428). Inga M-funktioner kvitteras här – banden startar på
 * spånskjutarens M288–M291 (som 210 äger) och går 10 s efter.
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON, TOF, R_TRIG } from '../../core/iec.ts';
import { param } from '../../model/parametrar.ts';
import { Meldung, l001, lasX, parameterFix, sattX } from '../lagen.ts';

export const S331 = {
  S61_UEBERLAST: 'IX_24V_A4_331_S61',
  Q61_MOTORSCHUTZ: 'IX_24V_A4_331_Q61',
  K65_BAND_EIN: 'QX_24N_A4_331_K65',
} as const;
export const S332 = {
  Q61_MOTORSCHUTZ: 'IX_24V_A4_332_Q61',
  K65_BAND_EIN: 'QX_24N_A4_332_K65',
} as const;

parameterFix({ namn: 'S331_NACHLAUF_MS', fix: 'GET_331_Nachlauf_Band', standard: 10000, enhet: 'ms', kalla: '01 §7.1, PLC 93489–93494', text: 'Avfallsbandets efterlöp' });
parameterFix({ namn: 'S332_NACHLAUF_MS', fix: 'GET_332_Nachlauf_Band', standard: 10000, enhet: 'ms', kalla: '01 §7.2, PLC 93717–93720', text: 'Godsbandets efterlöp' });
parameterFix({ namn: 'S331_UEBERLAST_TOF_MS', standard: 500, enhet: 'ms', kalla: 'PIQ_331 LFB_TOF_Entprellung T#500ms (108362) och 93470', text: 'Överlastvakten S61 avstudsas' });

export function skapa331(): Styrningsdel {
  const tofS61 = new TOF(500);
  const tofFreigabe = new TOF(500);
  const tofMotor = new TOF(10000);
  const rSchieber = new R_TRIG();
  let merkerEin = false;
  const m1 = new Meldung('331/1', 'niva');
  const m3 = new Meldung('331/3', 'niva');
  let m3q = false;
  const ton3 = new TON(500); // TON_Meldung_3 T#500ms (93273–93275)

  return {
    namn: '331',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      // PIQ_331: S61 via TOF 500 ms (blockering syns först när S61 varit borta 500 ms)
      const ueberlast = tofS61.kor(io.x(S331.S61_UEBERLAST), nu, param('S331_UEBERLAST_TOF_MS'));
      const q61 = io.x(S331.Q61_MOTORSCHUTZ);
      // Meddelanden (93242–93289) – förra scanens blockering är samma signal här
      const blockiert = !ueberlast;
      m1.kor(c, !q61 && g.GX_001_Steuerung_ist_ein);
      m3q = (ton3.kor(blockiert, nu) || (m3q && !g.GX_001_Taste_Stoerung_Quittieren)) && g.GX_001_Steuerung_ist_ein;
      m3.kor(c, m3q);
      // F_331_Transportband_Motor (93455–93512)
      const freigabe = q61 && tofFreigabe.kor(!blockiert, nu, param('S331_UEBERLAST_TOF_MS'));
      merkerEin = (lasX(c, 'GVX_331_Taster_Transportband_ein') || merkerEin) && freigabe && g.GX_001_Hand && !lasX(c, 'GVX_331_Taster_Transportband_aus');
      const schieberFlank = rSchieber.kor(lasX(c, 'GX_001_Spaeneschieber_Zufuhrseite'));
      const tof = tofMotor.kor(c.m.aktiv(288) || c.m.aktiv(290) || lasX(c, 'X_210_OUT_Band_zurueck') || schieberFlank, nu, param('S331_NACHLAUF_MS'));
      const k65 =
        (merkerEin || (lasX(c, 'GVX_331_Taster_Transportband_Tippbetrieb') && g.GX_001_Hand) || (tof && g.GX_001_Automatik) || (tof && g.GX_001_CNC_PRG_laeuft)) &&
        freigabe;
      io.skriv(S331.K65_BAND_EIN, k65);
      sattX(c, 'GX_331_Fehler', m1.q || m3.q);
    },
  };
}

export function skapa332(): Styrningsdel {
  const tofMotor = new TOF(10000);
  let merkerEin = false;
  const m1 = new Meldung('332/1', 'niva');

  return {
    namn: '332',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      const q61 = io.x(S332.Q61_MOTORSCHUTZ);
      m1.kor(c, !q61 && g.GX_001_Steuerung_ist_ein);
      // F_332_Transportband_Motor (93700–93733): bara Automatik (inte "CNC kör" som 331)
      merkerEin = (lasX(c, 'GVX_332_Taster_Transportband_ein') || merkerEin) && q61 && g.GX_001_Hand && !lasX(c, 'GVX_332_Taster_Transportband_aus');
      const tof = tofMotor.kor(c.m.aktiv(289) || c.m.aktiv(290) || c.m.aktiv(291) || lasX(c, 'X_210_OUT_Band_vor'), nu, param('S332_NACHLAUF_MS'));
      const k65 = (merkerEin || (lasX(c, 'GVX_332_Taster_Transportband_Tippbetrieb') && g.GX_001_Hand) || (tof && g.GX_001_Automatik)) && q61;
      io.skriv(S332.K65_BAND_EIN, k65);
      sattX(c, 'GX_332_Fehler', m1.q);
    },
  };
}
