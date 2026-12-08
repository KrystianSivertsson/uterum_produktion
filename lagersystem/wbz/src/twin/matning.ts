/**
 * Matningen till utgångarna, gruppvis efter signalnamnet (05 §6.4):
 *  QX_24V_…  före nödstopp – alltid matad;
 *  QX_24N_…  efter nödstopp – matas när nödstoppskretsen är sluten (säkerhetskretsens 24N) och nodens
 *            säkring är hel (busfunktionsklämman KL104/KL110/KL101 på noden);
 *  QX_24O_…  efter nödstopp fördröjt – matas av drivfrigivningens fördröjda kontakter (24O) och KL108.
 *
 * Tvillingen läser varje ventil-/kontaktorutgång genom `ut(io, namn)`: en spole utan matning gör
 * ingenting, oavsett vad styrningen skriver. Matningsövervakningens ingångar (…_KL104_0 = "matning
 * finns", …_KL104_1 = "säkring defekt") skrivs här.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import type { Sakerhetskrets } from './sakerhet.ts';

/** Nodbokstav i signalnamnet → modulens matningsplint och felinjektion. */
const NODER: Record<string, { fel: string; kl0: string; kl1: string; text: string }> = {
  Q2: { fel: 'matning.618', kl0: 'IX_EKN_Q2_618_KL104_0', kl1: 'IX_EKN_Q2_618_KL104_1', text: '618-BC10' },
  Z2: { fel: 'matning.610', kl0: 'IX_EKN_Z2_610_KL104_0', kl1: 'IX_EKN_Z2_610_KL104_1', text: '610-BC10' },
  G2: { fel: 'matning.210', kl0: 'IX_EKN_G2_210_KL104_0', kl1: 'IX_EKN_G2_210_KL104_1', text: '210-BC10 (=001+S11)' },
  Y2: { fel: 'matning.710', kl0: 'IX_EKN_Y2_710_KL110_0', kl1: 'IX_EKN_Y2_710_KL110_1', text: '710-BC10' },
  S2: { fel: 'matning.131', kl0: 'IX_EKN_S2_131_KL104_0', kl1: 'IX_EKN_S2_131_KL104_1', text: '131-BC10 (såg, märkning)' },
  A4: { fel: 'matning.001', kl0: 'IX_EKN_A2_001_KL104_0', kl1: 'IX_EKN_A2_001_KL104_1', text: 'skåpet BC20' },
  F2: { fel: 'matning.111', kl0: 'IX_EKN_F2_111_KL101_0', kl1: 'IX_EKN_F2_111_KL101_1', text: 'spindel 111' },
};
/** Noder utan egen matningsplint i I/O-listan räknas till skåpet [T]. */
const NOD_ALIAS: Record<string, string> = { A2: 'A4', W2: 'A4' };

const KL108_0 = 'IX_EKO_A2_131_KL108_0';
const KL108_1 = 'IX_EKO_A2_131_KL108_1';

export class Matning implements Anlaggningsdel {
  readonly namn = 'matning';
  private readonly sak: Sakerhetskrets;
  private readonly varld: Varld;
  private readonly cache = new Map<string, { grupp: string; nod: string }>();

  constructor(sak: Sakerhetskrets, varld: Varld) {
    this.sak = sak;
    this.varld = varld;
  }

  private tolka(namn: string): { grupp: string; nod: string } {
    let t = this.cache.get(namn);
    if (!t) {
      const m = /^QX_(24V|24N|24O)_([A-Z0-9]+)_/.exec(namn);
      const nod = m ? (NOD_ALIAS[m[2]] ?? m[2]) : '';
      t = { grupp: m ? m[1] : '24V', nod };
      this.cache.set(namn, t);
    }
    return t;
  }

  /** Nodens 24N-matning finns (nödstoppskretsen sluten och säkringen hel). */
  nod24N(nod: string): boolean {
    const n = NODER[NOD_ALIAS[nod] ?? nod];
    return this.sak.matning24N && !(n && this.varld.fel.has(n.fel));
  }

  get matning24O(): boolean {
    return this.sak.matning24O && !this.varld.fel.has('matning.24O');
  }

  /** Utgången är matad (spolen kan verka). */
  matad(namn: string): boolean {
    const t = this.tolka(namn);
    if (t.grupp === '24N') return this.nod24N(t.nod);
    if (t.grupp === '24O') return this.matning24O;
    return true;
  }

  /** Utgångens verkan i anläggningen: styrningens värde och matning. */
  ut(io: IoImage, namn: string): boolean {
    return io.x(namn) && this.matad(namn);
  }

  steg(_dtMs: number, _nu: number, io: IoImage, varld: Varld): void {
    for (const n of Object.values(NODER)) {
      const trasig = varld.fel.has(n.fel);
      io.skriv(n.kl0, this.sak.matning24N && !trasig);
      io.skriv(n.kl1, trasig);
    }
    io.skriv(KL108_0, this.matning24O);
    io.skriv(KL108_1, varld.fel.has('matning.24O'));
  }

  felTyper(): { id: string; text: string }[] {
    return [
      ...Object.values(NODER).map((n) => ({ id: n.fel, text: `Matningsbortfall 24N på ${n.text} (säkring, KL-plinten visar fel)` })),
      { id: 'matning.24O', text: 'Matningsbortfall 24O (fördröjd matning efter nödstopp, KL108)' },
    ];
  }
}
