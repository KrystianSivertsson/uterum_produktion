/**
 * Modul 012 – tillslag (PLC-delen av säkerhetstekniken), 03 §2.3, §4, §5.1, §7 punkt 12.
 *
 * GRUNDREGEL: säkerhetskretsen (nödstopp PNOZ X10.11P, skyddsdörr PNOZ X3P/SLK, STO/TM54F)
 * ligger på certifierad hårdvara. Den här delen skickar BARA begäran K318/K348/K358 och
 * läser återkopplingarna A315/A341/A351 – precis som Weinmanns PLC. Den kan aldrig sätta
 * en återkoppling, och ingen logik här kan förbigå kretsen: drivningen är till först när
 * hårdvaran svarar A351, och allt nedströms (Alles_OK, Automatik, Hand) kräver återkopplingarna.
 *
 * Körs direkt efter lagen (CMU_012 efter CMU_001, 03 §1.3).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import { TON } from '../../core/iec.ts';
import { sp } from '../../core/axel.ts';
import { param } from '../../model/parametrar.ts';
import { Meldung, SAKERHET, l001, parameterFix, sattX } from '../lagen.ts';

parameterFix({ namn: 'S012_ANTRIEB_EINSCHALTEN_VERZ_MS', standard: 500, enhet: 'ms', kalla: 'F_012_Einschaltung_Antrieb TON_Antrieb_einschalten T#500ms (03 §2.3)', text: 'GX_001_Antrieb_einschalten_verzoegert efter K358' });
parameterFix({ namn: 'S012_AUTO_STANDBY_MS', standard: 100 * 60 * 1000, enhet: 'ms', kalla: 'F_012_Einschaltung_Antrieb TON_Auto_power_off T#100m (03 §2.3)', text: 'Drivningen släpps efter så lång tid utan program' });
parameterFix({ namn: 'S012_MELDUNG_1_MS', standard: 3000, enhet: 'ms', kalla: 'F_012_Fehler_Meldungen TON_Meldung_1 T#3s (68164 ff.)', text: 'Fel 012/1 "Rückmeldung Antrieb Ein" efter …' });

export function skapa012Tillslag(): Styrningsdel {
  const tonEinschalten = new TON(500);
  const tonAutoPowerOff = new TON(100 * 60 * 1000);
  let antriebAusschalten = false;
  const m1 = new Meldung('012/1', 'ton', 3000);
  const m2 = new Meldung('012/2', 'niva');
  const m3 = new Meldung('012/3', 'niva');
  const m6 = new Meldung('012/6', 'niva');
  let m6q = false;

  return {
    namn: '012',
    scan(c: Styrkontext): void {
      const { io, nu } = c;
      const g = l001(c);
      // Återkopplingar (PIQ_012_5000_00 105915–105917) – bara läsning.
      const a315 = io.x(SAKERHET.A315_STEUERUNG_IST_EIN);
      const a341 = io.x(SAKERHET.A341_SCHUTZTUER_GESCHLOSSEN);
      const a351 = io.x(SAKERHET.A351_RUECKMELDUNG_ANTRIEB_EIN);
      const extern = g.GX_001_Sicherheit_extern_ok;

      // K318 Steuerung ein (F_012_Einschaltung_Steuerung 68095 ff.): puls medan knappen trycks
      // och kretsen är från, och drivningen inte redan är till.
      const k318 = g.GX_001_Taste_Steuerung_ein && !a315 && !g.GX_001_Antrieb_ist_ein_verzoegert;

      // K358 Antrieb ein (F_012_Einschaltung_Antrieb 67621 ff.): dörr stängd, säkerhet OK,
      // styrspänning (A315), inget sågfel (GX_131_Meldung_2), ingen auto-standby, inte frånslagen.
      // Auto-standby och frånslaget används med förra cykelns värden (de räknas efter K358 i PLC:n).
      const sagfel = c.larm.ar('131/2');
      const k358 = a341 && extern && a315 && !sagfel && !tonAutoPowerOff.q && !antriebAusschalten;
      g.GX_012_OUT_Antrieb_ein = k358;
      g.GX_001_Antrieb_einschalten_verzoegert = tonEinschalten.kor(k358, nu, param('S012_ANTRIEB_EINSCHALTEN_VERZ_MS'));

      // Auto-standby: 100 min utan program medan allt är OK (självhållning på Q)
      const prog = g.GVX_250_CNCPRGRunning;
      tonAutoPowerOff.kor(((!prog && k358) || tonAutoPowerOff.q) && !g.GX_001_Taste_Steuerung_ein && a315 && a341 && extern, nu, param('S012_AUTO_STANDBY_MS'));
      // Frånslag med knappen "Maschine aus" eller ECO, bara utan program (självhållning)
      antriebAusschalten =
        (g.GX_017_Taster_Steuerung_Aus || g.GX_017_Eco_Betrieb || antriebAusschalten) && !g.GX_001_CNC_PRG_laeuft && !g.GX_001_Taste_Steuerung_ein;

      // K348 Schutztür ein (F_012_Einschaltung_Schutztuer 67942 ff.): stilleståndsbesked när
      // 12 kW-spindeln inte går och står still (spindelns STILLA-status, SP.S3).
      const k348 = io.x(sp('S3', 'STILLA')) && !io.x(sp('S3', 'START'));

      io.skriv(SAKERHET.K318_STEUERUNG_EIN, k318);
      io.skriv(SAKERHET.K348_SCHUTZTUER_EIN, k348);
      io.skriv(SAKERHET.K358_ANTRIEB_EIN, k358);

      // Larm (F_012_Fehler_Meldungen 68164 ff.)
      const f1 = m1.kor(c, !a351 && k358, param('S012_MELDUNG_1_MS'));
      const f2 = m2.kor(c, !g.GX_001_Steuerung_ist_ein);
      const f3 = m3.kor(c, !a341 && g.GX_001_Steuerung_ist_ein);
      // 012/6: NOT extern OR (M6 AND NOT Quittieren AND NOT Taste_Steuerung_ein)
      m6q = !extern || (m6q && !g.GX_001_Taste_Stoerung_Quittieren && !g.GX_001_Taste_Steuerung_ein);
      const f6 = m6.kor(c, m6q);
      sattX(c, 'GX_012_Fehler', f1 || f2 || f3 || f6);
      sattX(c, 'X_012_IN_Rueckmeldung_Antrieb_ein', a351);
    },
  };
}
