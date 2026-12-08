/**
 * Kringutrustning: transportbanden 331/332, utsugningen 261, grundmaskinen 001 (tryckluft,
 * kylaggregat), spindelkylning 101, smörjning 105, FLEX5-kopplingens låsbult 111, märkenheten 151,
 * sågens låsbult 131, underflurens svängning och skjutspjäll 122 och drivgruppernas CU-ingångar
 * 471/472. Verktygsspänning, serienummer-ROM, magasin och växlarcylinder 051/111: verktyg.ts.
 *
 * Givarna följer PIQ-simuleringens formler i I/O-listan (kolumnen Simulering_i_PIQ) men med
 * gångtider, och motorskydd/överlast kan lösa ut genom felinjektion. Alla tider är [T] om inget annat
 * anges; PLC:ns övervakning anges i kommentaren.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Matning } from './matning.ts';
import type { Sakerhetskrets } from './sakerhet.ts';
import type { Matsond } from './matsond.ts';
import type { Axelpark } from './axlar.ts';
import { Cylinder, Fordrojning } from './komponenter.ts';

export class Kringutrustning implements Anlaggningsdel {
  readonly namn = 'kringutrustning';
  /** Märkenhet 151 (1 = uppe). PLC: 10 s ändlägesövervakning (02 §10). */
  readonly markenhet = new Cylinder({ namn: 'Einheit auf/ab', tidFram: 1500, tidBak: 1500 }, 1);
  readonly zusatzhub = new Cylinder({ namn: 'Zusatzhub', tidFram: 500, tidBak: 500 }, 1);
  /** Sågens låsbult 131 (1 = aktiv). PLC: 3 s övervakning, givarfilter 200 ms (02 §8.4). */
  readonly sagBult = new Cylinder({ namn: 'Verriegelungsbolzen Säge', tidFram: 300, tidBak: 300, fjader: 0 }, 0);
  /** Spindelns låsbult 111 (1 = aktiv). */
  readonly spindelBult = new Cylinder({ namn: 'Verriegelungsbolzen Spindel', tidFram: 300, tidBak: 300, fjader: 0 }, 0);
  /** Underflurmotor 2 svängning 122 (1 = Bereitstellung). PLC: 5 s (02 §9, fel 13/14). */
  readonly underflurSvang = new Cylinder({ namn: 'Unterflur Motor 2 schwenken', tidFram: 800, tidBak: 800 }, 0);
  readonly underflurSchieber = new Cylinder({ namn: 'Unterflur Schieber', tidFram: 800, tidBak: 800 }, 0);
  private readonly kylningFlode = new Fordrojning(1500);
  private readonly smorjTryck = new Fordrojning(5000);
  private readonly utsugGar = new Fordrojning(2000);
  band331 = false;
  band332 = false;
  private readonly matning: Matning;
  private readonly sak: Sakerhetskrets;
  private readonly sond: Matsond;
  private readonly axlar: Axelpark;
  luft: () => boolean = () => true;

  constructor(matning: Matning, sak: Sakerhetskrets, sond: Matsond, axlar: Axelpark) {
    this.matning = matning;
    this.sak = sak;
    this.sond = sond;
    this.axlar = axlar;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    const f = (id: string) => varld.fel.has(id);

    // 001 grundmaskin
    io.skriv('IX_24V_A4_001_Q2101', true);
    io.skriv('IX_24V_A4_001_A2101', true);
    io.skriv('IX_24V_G2_001_S3061', !f('001.druckluft_fehlt'));

    // 331 avfallsband (S61 överlast via TOF 500 ms i PLC), 332 godsband
    io.skriv('IX_24V_A4_331_S61', !f('331.ueberlast'));
    io.skriv('IX_24V_A4_331_Q61', !f('331.motorschutz'));
    io.skriv('IX_24V_A4_332_Q61', !f('332.motorschutz'));
    this.band331 = m.ut(io, 'QX_24N_A4_331_K65') && !f('331.motorschutz') && !f('331.ueberlast');
    this.band332 = m.ut(io, 'QX_24N_A4_332_K65') && !f('332.motorschutz');

    // 261 extern utsugning: återkoppling K21 2 s efter K28 [T]
    io.skriv('IX_24V_A4_261_K21', this.utsugGar.kor(m.ut(io, 'QX_24V_A4_261_K28') && !f('261.utsug_fel'), nu));

    // 101 spindelkylning: flöde B65 när pumpen K63 gått 1,5 s [T]
    io.skriv('IX_24V_A4_101_Q61', true);
    io.skriv('IX_24V_F2_101_B65', this.kylningFlode.kor(m.ut(io, 'QX_24N_A4_101_K63'), nu));

    // 105 centralsmörjning: tryck A75DR 5 s efter K78 [T], nivå A74FS
    io.skriv('IX_24V_G2_105_A74FS', true);
    io.skriv('IX_24V_G2_105_A75DR', this.smorjTryck.kor(m.ut(io, 'QX_24V_A4_105_K78'), nu));

    // 111 FLEX5-kopplingens låsbult (Y562), givare S561 grundläge (uppe) / S562 aktiv (02 §5.4).
    // Verktygsspänning, serienummer och magasin: verktyg.ts.
    this.spindelBult.steg(dtMs, m.ut(io, 'QX_24V_F2_111_Y562'), false, luft);
    io.skriv('IX_24V_F2_111_S561', this.spindelBult.vid0);
    io.skriv('IX_24V_F2_111_S562', this.spindelBult.vid1);

    // 151 märkenhet
    this.markenhet.steg(dtMs, m.ut(io, 'QX_24N_S2_151_Y511'), m.ut(io, 'QX_24N_S2_151_Y512'), luft);
    this.zusatzhub.steg(dtMs, m.ut(io, 'QX_24N_S2_151_Y521'), m.ut(io, 'QX_24N_S2_151_Y522'), luft);
    io.skriv('IX_24V_S2_151_S511', this.markenhet.vid1);
    io.skriv('IX_24V_S2_151_S512', this.markenhet.vid0);
    io.skriv('IX_24V_S2_151_S521', this.zusatzhub.vid1);
    io.skriv('IX_24V_S2_151_S522', this.zusatzhub.vid0);

    // 131 sågens låsbult (Y512, 24V), givare S511 grundläge / S512 aktiv
    this.sagBult.steg(dtMs, m.ut(io, 'QX_24V_S2_131_Y512'), false, luft);
    io.skriv('IX_24V_S2_131_S511', this.sagBult.vid0);
    io.skriv('IX_24V_S2_131_S512', this.sagBult.vid1);

    // 122 underflur: motor 2 svängning och skjutspjäll
    this.underflurSvang.steg(dtMs, m.ut(io, 'QX_24N_G2_122_Y521'), m.ut(io, 'QX_24N_G2_122_Y522'), luft);
    this.underflurSchieber.steg(dtMs, m.ut(io, 'QX_24N_G2_122_Y524'), m.ut(io, 'QX_24N_G2_122_Y523'), luft);
    io.skriv('IX_24V_G2_122_S521', this.underflurSvang.vid1);
    io.skriv('IX_24V_G2_122_S522', this.underflurSvang.vid0);
    io.skriv('IX_24V_G2_122_S523', this.underflurSchieber.vid0);
    io.skriv('IX_24V_G2_122_S524', this.underflurSchieber.vid1);

    // 470/471/472 drivgrupper: motorskydd, "Rückführkreis" = drivfrigivningens fördröjda kontakter
    // (CU X122.1 = STO-val, 03 §4), X1:s mätingång (CU1 "Messtaster", 05 §6.4) [T: statusord förenklade]
    io.skriv('IX_24V_A4_470_Q61', !f('470.motorschutz'));
    const fri = this.sak.drivfrigivning;
    io.skriv('IX_24V_CU_471_K3', fri);
    io.skriv('IX_24V_CU_472_K3', fri);
    io.skriv('IX_24V_CU_471_US', false);
    io.skriv('IX_24V_CU_472_US', false);
    const x1 = this.axlar.pos('X1');
    io.skriv('IX_24V_CU_471_U1', this.sond.signal(x1, x1));
    io.skriv('IW_FBD_CU_471_A1_0', 0);
    io.skriv('IW_FBD_CU_472_A1_0', 0);
    // N200 E_ZSW1: bit 0 tillslagsberedd, 1 driftberedd, 2 drift [V 03 §7 B.6; T att 24V räcker för bit 0]
    io.skriv('IW_FBD_SL_471_N200_0', fri ? 0x0007 : 0x0001);
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '001.druckluft_fehlt', text: 'Tryckluften borta (S3061) – cylindrarna rör sig inte' },
      { id: '331.ueberlast', text: 'Avfallsband 331 blockerat (överlast S61, fel 331/3)' },
      { id: '331.motorschutz', text: 'Motorskydd avfallsband 331 (fel 331/1)' },
      { id: '332.motorschutz', text: 'Motorskydd godsband 332 (fel 332/1)' },
      { id: '261.utsug_fel', text: 'Extern utsugning går inte (K21 saknas)' },
    ];
  }
}
