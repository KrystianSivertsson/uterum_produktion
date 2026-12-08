/**
 * Spindlarna: frässpindeln S3 (axelkontraktet SP.S3.* + drivets ZSW1 i telegram 116) och sågens och
 * underflurens KEB-omriktare via deras process-PDO i I/O-listan (modul 131 och 122).
 *
 * S3 (02 §5.1, §15.2): ramp upp 61 200 °/s² = 10 200 1/min/s (0 → 24 000 på ≈ 2,35 s), ned
 * p1121 = 1 s för 24 000 1/min. UPPNATT: |IST − BORVARV| ≤ 20 och |IST| ≥ 80 1/min (samma fönster
 * som PLC:ns "Drehzahl erreicht", 02 §5.2). STILLA: |n| < 5 1/min (r2199.0, 02 §5.3) = ingång A595.
 * REDO kräver drivfrigivningen (STO via TM54F/CU2, 02 §5.1). ZSW1 (IW_FBD_AX_472_N127_ZSW1):
 * STO → bit 6 "Einschaltsperre" (tillstånd 0); annars bit 0 tillslagsberedd (1), och när spindeln är
 * kommenderad eller roterar även bit 1–2 drift (7) – se axlar.ts zsw1().
 *
 * PDO:erna är 8 byte (UNS64) men I/O-avbilden har en signal per riktning. Fälten packas förlustfritt
 * i ett tal (< 2^53) enligt kontraktet i src/control/stationer/s131_sag.ts och s122_underflur.ts:
 *
 * Sågen KEB A101 (CANopen nod 50; fälten verifierade i PIQ_131_5002_00 107635–107667):
 *   ut  bit 0–15 op.10 börfrekvens (INT16, 1/40 Hz, Linkslauf +), bit 16 Rechtslauf, bit 17 Linkslauf,
 *       bit 18–33 op.30 Verzögerungszeit, bit 34–49 op.28 Beschleunigungszeit (0,01 s).
 *   in  bit 0–15 ru.03 ärfrekvens (KEB:s tecken = PLC:ns negerat), bit 16 Fist=Fsoll, bit 17 RUN
 *       ("F > 0 Hz"), bit 18 Ready, bit 19–34 ru.00 omriktarstatus, bit 35–50 ru.13 belastning %.
 *   Ramp: tid per 100 Hz [T, KEB F5: op.28/op.30 avser 0 → 100 Hz]; 0 i PDO → fixdata × 200 × 0,01 s
 *   (GED_131_Beschleunigungszeit/Verzoegerungszeit = 10 → 20 s, 02 §8.1). Kör bara med
 *   reglerfrigivningen QX_24O_A4_131_RFG (24O) och Ready. Klingvarv = f · 60 · 0,873 [V 02 §8.1].
 *   S496 varvvakt = klingan ≥ 1500 1/min [T]. Belastning [T]: tomgång 8 % (> 2 %, underlastgränsen),
 *   sågning 60 %, felinjektion överlast 160 %. Status 66 vid konstant varv [V PIQ-simuleringen].
 *
 * Underfluren KEB N1501 (PROFINET) via FB_00_KebF5FC – biblioteket syns inte, layouten är kontraktet [T]:
 *   ut  bit 0–15 börfrekvens Hz (INT16), bit 16 Rechtslauf, bit 17 Linkslauf, bit 18 Enable (RFG),
 *       bit 19 Reset, bit 20 Quickstop, bit 21–23 parametersats (0 = motor 1, 1 = snabbstopp, 2 = motor 2).
 *   in  bit 0–15 ärfrekvens Hz (INT16), bit 16 OUTX_FrequencyGreaterZero (beter sig som STILLESTÅND,
 *       PLC:n inverterar, plc:107450), bit 17 Ready (BTR), bit 18 Fist=Fsoll, bit 19–34 status,
 *       bit 35–50 belastning %.
 *   Kör bara när exakt en kontaktor K1511 (motor 1) eller K1521 (motor 2) är till (24O) [V 02 §9].
 *   Ramper [V f1-122-N1501.fix]: sats 0 (M1) 5 s upp / 10 s ned per 100 Hz, sats 1 snabbstopp 2 s,
 *   sats 2 (M2) 1 s / 1 s per 300 Hz.
 */

import type { IoImage, SignalDef } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import { sp } from '../core/axel.ts';
import { fixEller } from '../model/maskin.ts';
import type { Matning } from './matning.ts';
import type { Sakerhetskrets } from './sakerhet.ts';
import { zsw1 } from './axlar.ts';

// ── PDO-packning (aritmetik, inte bitoperatorer: talen är upp till 51 bitar) ─────

const P16 = 2 ** 16;
export function int16(v: number): number {
  const u = ((Math.trunc(v) % P16) + P16) % P16;
  return u >= 0x8000 ? u - P16 : u;
}
export function uint16(v: number): number {
  return ((Math.trunc(v) % P16) + P16) % P16;
}
export function bit(v: number, n: number): boolean {
  return Math.floor(v / 2 ** n) % 2 === 1;
}
export function falt16(v: number, fran: number): number {
  return Math.floor(v / 2 ** fran) % P16;
}

/** Sågens RxPDO som styrningen skriver (hjälp för tester). */
export function kebSagUt(sollfrekvens40: number, rechts: boolean, links: boolean, verz = 0, beschl = 0): number {
  return uint16(sollfrekvens40) + (rechts ? 2 ** 16 : 0) + (links ? 2 ** 17 : 0) + uint16(verz) * 2 ** 18 + uint16(beschl) * 2 ** 34;
}
/** Underflurens RxPDO (hjälp för tester). */
export function kebUfUt(sollHz: number, rechts: boolean, links: boolean, enable: boolean, satz = 0, reset = false, quickstop = false): number {
  return uint16(sollHz) + (rechts ? 2 ** 16 : 0) + (links ? 2 ** 17 : 0) + (enable ? 2 ** 18 : 0) + (reset ? 2 ** 19 : 0) + (quickstop ? 2 ** 20 : 0) + (satz & 7) * 2 ** 21;
}

/** Inga extra virtuella signaler behövs längre (PDO:erna packas i en signal, se ovan). */
export const EXTRA_SIGNALER: SignalDef[] = [];

// ── S3 ─────────────────────────────────────────────────────────────────────────

/** 61 200 °/s² = 170 varv/s² = 10 200 1/min/s [V axlar.json S3 accG01, 02 §2.1]. */
export const S3_RAMP_UPP = 61200 / 6;
/** p1121 = 1 s för 24 000 1/min [V 02 §5.1]. */
export const S3_RAMP_NED = 24000;
export const S3_MAX = 24000;

export class SpindelS3 {
  n = 0;
  last = 0;
  bearbetar = false;
  redo = false;
  borvarv = 0;
  start = false;

  steg(dtMs: number, io: IoImage, frigiven: boolean, drivfel: boolean): void {
    const dt = dtMs / 1000;
    this.redo = frigiven && !drivfel;
    this.start = io.x(sp('S3', 'START'));
    const vanster = io.x(sp('S3', 'RIKTNING_VANSTER'));
    this.borvarv = Math.min(S3_MAX, Math.abs(io.n(sp('S3', 'BORVARV'))));
    // Utan frigivning (STO) bromsar spindeln med nedrampen [T: drivets DC-broms 30 A/0,3 s, 02 §5.1].
    const mal = this.redo && this.start ? (vanster ? -this.borvarv : this.borvarv) : 0;
    const okar = Math.abs(mal) > Math.abs(this.n) && Math.sign(mal) !== -Math.sign(this.n);
    const ramp = (okar ? S3_RAMP_UPP : S3_RAMP_NED) * dt;
    this.n += Math.max(-ramp, Math.min(ramp, mal - this.n));
    this.last = Math.abs(this.n) < 5 ? 0 : this.bearbetar ? 35 : 3;
    const uppnatt = this.start && this.redo && Math.abs(Math.abs(this.n) - this.borvarv) <= 20 && Math.abs(this.n) >= 80;
    io.skriv(sp('S3', 'REDO'), this.redo);
    io.skriv(sp('S3', 'IST'), this.n);
    io.skriv(sp('S3', 'UPPNATT'), uppnatt);
    io.skriv(sp('S3', 'STILLA'), this.stilla);
    io.skriv(sp('S3', 'LAST'), this.last);
    io.skriv('IX_24V_F2_111_A595', this.stilla);
    io.skriv('IW_FBD_AX_472_N127_ZSW1', zsw1({ sto: !frigiven, fel: drivfel, drift: this.redo && (this.start || !this.stilla) }));
    io.skriv('ID_FBD_AX_472_N127_NISTB', Math.round(this.n));
  }

  get stilla(): boolean {
    return Math.abs(this.n) < 5;
  }
}

// ── Sågen (KEB A101) ───────────────────────────────────────────────────────────

const GETRIEBE_SAG = fixEller('GER_131_Getriebefaktor_Motor_bis_Saegeblatt', 873) / 1000;

export class KebSag {
  /** Motorfrekvens Hz i PLC:ns tecken (Linkslauf +). */
  f = 0;
  fSoll = 0;
  last = 0;
  fel = false;
  bearbetar = false;
  private forraReset = false;

  get bladvarv(): number {
    return Math.abs(this.f) * 60 * GETRIEBE_SAG;
  }
  get stilla(): boolean {
    return Math.abs(this.f) < 0.5;
  }

  steg(dtMs: number, io: IoImage, m: Matning, varld: Varld): void {
    const dt = dtMs / 1000;
    const ut = io.n('QV_FBD_SK_131_A101');
    const rfg = m.ut(io, 'QX_24O_A4_131_RFG');
    const reset = m.ut(io, 'QX_24O_A4_131_RESET');
    const motorskydd = !varld.fel.has('131.motorschutz');
    if (varld.fel.has('131.keb_fel')) this.fel = true;
    else if (reset && !this.forraReset) this.fel = false;
    this.forraReset = reset;
    const ready = !this.fel && motorskydd;

    const rechts = bit(ut, 16);
    const links = bit(ut, 17);
    const soll = Math.abs(int16(ut)) / 40;
    this.fSoll = rfg && ready && links !== rechts ? (links ? soll : -soll) : 0;
    const tUpp = (falt16(ut, 34) || fixEller('GED_131_Beschleunigungszeit', 10) * 200) * 0.01;
    const tNed = (falt16(ut, 18) || fixEller('GED_131_Verzoegerungszeit', 10) * 200) * 0.01;
    const okar = Math.abs(this.fSoll) > Math.abs(this.f) && Math.sign(this.fSoll) !== -Math.sign(this.f);
    const ramp = (100 / Math.max(0.01, okar ? tUpp : tNed)) * dt;
    this.f += Math.max(-ramp, Math.min(ramp, this.fSoll - this.f));
    if (Math.abs(this.f) < 1e-6) this.f = 0;

    this.last = this.stilla ? 0 : varld.fel.has('131.ueberlast') ? 160 : this.bearbetar ? 60 : 8;
    const fistFsoll = Math.abs(this.f - this.fSoll) < 0.25 && this.last < 150;
    const run = Math.abs(this.f) > 0.5;
    const status = run && fistFsoll ? 66 : 0;
    io.skriv(
      'IV_FBD_SK_131_A101',
      uint16(-Math.round(this.f * 40)) + (fistFsoll ? 2 ** 16 : 0) + (run ? 2 ** 17 : 0) + (ready ? 2 ** 18 : 0) + uint16(status) * 2 ** 19 + uint16(this.last) * 2 ** 35,
    );
    io.skriv('IX_24V_A4_131_S496', this.bladvarv >= 1500);
    io.skriv('IX_24V_A4_131_Q101', motorskydd);
  }
}

// ── Underfluren (KEB N1501) ────────────────────────────────────────────────────

export class KebUnderflur {
  f = 0;
  fSoll = 0;
  last = 0;
  fel = false;
  motor: 0 | 1 | 2 = 0;
  private forraReset = false;

  steg(dtMs: number, io: IoImage, m: Matning, varld: Varld): void {
    const dt = dtMs / 1000;
    const k1 = m.ut(io, 'QX_24O_A4_122_K1511');
    const k2 = m.ut(io, 'QX_24O_A4_122_K1521');
    this.motor = k1 && !k2 ? 1 : k2 && !k1 ? 2 : 0;
    const motorskydd = !varld.fel.has('122.motorschutz');
    const ut = io.n('QV_FBD_A_122_N1501');
    const reset = bit(ut, 19);
    if (varld.fel.has('122.keb_fel')) this.fel = true;
    else if (reset && !this.forraReset) this.fel = false;
    this.forraReset = reset;
    const ready = !this.fel && motorskydd;
    const rechts = bit(ut, 16);
    const links = bit(ut, 17);
    const enable = bit(ut, 18);
    const quickstop = bit(ut, 20);
    const satz = Math.floor(ut / 2 ** 21) % 8;
    const soll = Math.abs(int16(ut));
    this.fSoll = ready && enable && !quickstop && this.motor !== 0 && rechts !== links ? (links ? soll : -soll) : 0;
    // Ramper per parametersats (f1-122-N1501.fix): 0 = M1, 1 = snabbstopp, 2 = M2.
    const [tUpp, tNed, ref] = quickstop || satz === 1 ? [2, 2, 100] : satz === 2 || this.motor === 2 ? [1, 1, 300] : [5, 10, 100];
    const okar = Math.abs(this.fSoll) > Math.abs(this.f) && Math.sign(this.fSoll) !== -Math.sign(this.f);
    const ramp = (ref / (okar ? tUpp : tNed)) * dt;
    this.f += Math.max(-ramp, Math.min(ramp, this.fSoll - this.f));
    if (Math.abs(this.f) < 1e-6) this.f = 0;
    this.last = this.stilla ? 0 : 10;
    const fFsoll = Math.abs(this.f - this.fSoll) < 0.5 && this.last < 150;
    io.skriv(
      'IV_FBD_A_122_N1501',
      uint16(Math.round(this.f)) + (this.stilla ? 2 ** 16 : 0) + (ready ? 2 ** 17 : 0) + (fFsoll ? 2 ** 18 : 0) + uint16(ready ? 1 : 0) * 2 ** 19 + uint16(this.last) * 2 ** 35,
    );
    // Kontaktorernas återmatning (24V-ingångar i skåpet)
    io.skriv('IX_24V_A4_122_K1511', k1);
    io.skriv('IX_24V_A4_122_K1521', k2);
    io.skriv('IX_24V_A4_122_Q1501', motorskydd);
  }

  get stilla(): boolean {
    return Math.abs(this.f) < 0.5;
  }
}

/** Alla spindlar som en anläggningsdel. */
export class Spindlar implements Anlaggningsdel {
  readonly namn = 'spindlar';
  readonly s3 = new SpindelS3();
  readonly sag = new KebSag();
  readonly underflur = new KebUnderflur();
  private readonly matning: Matning;
  private sak: Sakerhetskrets | null = null;

  constructor(matning: Matning) {
    this.matning = matning;
  }

  kopplaSakerhet(sak: Sakerhetskrets): void {
    this.sak = sak;
  }

  /** Spindel och sågklinga står (stilleståndsvakterna för zuhaltungen, 05 §7 #4). */
  stilla(): boolean {
    return this.s3.stilla && this.sag.stilla;
  }

  steg(dtMs: number, _nu: number, io: IoImage, varld: Varld): void {
    const frigiven = this.sak?.drivfrigivning ?? false;
    this.s3.steg(dtMs, io, frigiven, varld.fel.has('111.spindel_drivfel'));
    this.sag.steg(dtMs, io, this.matning, varld);
    this.underflur.steg(dtMs, io, this.matning, varld);
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '111.spindel_drivfel', text: 'Frässpindel S3: drivfel (REDO faller, ZSW1 störning)' },
      { id: '131.motorschutz', text: 'Motorskydd såg Q101 (fel 131/3)' },
      { id: '131.keb_fel', text: 'Sågens frekvensomriktare KEB i fel (Ready faller, fel 131/2)' },
      { id: '131.ueberlast', text: 'Sågen överlastad (belastning 160 %, fel 131/11)' },
      { id: '122.motorschutz', text: 'Motorskydd underflur Q1501 (fel 122/1)' },
      { id: '122.keb_fel', text: 'Underflurens KEB i fel (BTR faller, fel 122/10)' },
    ];
  }
}
