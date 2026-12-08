/**
 * Styrningen sammansatt. Körordning per scan (fast, dokumenterad):
 *
 *   1. lagen            driftlägen, påslag, Alles_OK, feedhold, kvittering   (src/control/lagen.ts)
 *   2. 012-tillslag     bara BEGÄRAN mot säkerhetskretsen                     (stationer/s012_tillslag.ts)
 *   3. materialflödet   001-ersättning, 210 → 261 → 331 → 332 → 610 → 618 → 710 (01 §14.1)
 *   4. bearbetningen    470 axlar/kollision, såg, underflur, spindel, växlare, märkning
 *   5. sekvensen        jobbplanen (ersätter NC-makrona t5*)
 *   6. handkörning      axlar i Hand när sekvensen inte äger dem
 *   7. M-bussen         kvittenserna räknas fram efter stationerna
 *
 * Stationernas feedhold-orsaker under scan N gäller från scan N+1 (lagen.ts).
 */

import type { Driftlage, Styrkontext, Styrningsdel } from '../core/delar.ts';
import type { IoImage } from '../core/io.ts';
import type { Styrning } from '../core/korning.ts';
import { Larmhanterare } from '../core/larm.ts';
import { ax } from '../core/axel.ts';
import { larmkatalog } from '../model/maskin.ts';
import { MBuss } from './mbuss.ts';
import { skapaLagen } from './lagen.ts';
import { skapa012Tillslag } from './stationer/s012_tillslag.ts';
import { skapaMaterialflode } from './stationer/materialflode.ts';

export function nyttDriftlage(): Driftlage {
  return {
    styrspanning: false,
    drivTill: false,
    hand: false,
    automatik: false,
    allesOk: false,
    feedhold: { aktiv: false, orsak: [] },
    zyklusStart: false,
    programavbrott: false,
    kvittera: false,
  };
}

/** Handkörning av en axel i Hand (gränssnittets "handkor"). Skriver bara när en begäran finns. */
export class Handkorning implements Styrningsdel {
  namn = 'handkorning';
  private begaran: { axel: string; mal: number } | null = null;
  private startPuls: string | null = null;
  /** Sant när sekvensen äger axlarna (då ignoreras handkörning). */
  sekvensAktiv: () => boolean = () => false;

  begar(axel: string, mal: number): string | null {
    this.begaran = { axel, mal };
    return null;
  }

  scan(c: Styrkontext): void {
    if (this.startPuls) {
      c.io.skriv(ax(this.startPuls, 'START'), false);
      this.startPuls = null;
    }
    if (!this.begaran) return;
    const { axel, mal } = this.begaran;
    this.begaran = null;
    if (!c.lage.hand || this.sekvensAktiv()) return;
    c.io.skriv(ax(axel, 'MAL'), mal);
    c.io.skriv(ax(axel, 'HAST'), 0);
    c.io.skriv(ax(axel, 'START'), true);
    this.startPuls = axel;
  }
}

export interface Styrningssystem extends Styrning {
  ctx: Styrkontext;
  delar: Styrningsdel[];
  m: MBuss;
  larm: Larmhanterare;
  handkorning: Handkorning;
}

/**
 * @param extra fabrik för bearbetning och sekvens (läggs efter materialflödet i given ordning)
 */
export function skapaStyrning(io: IoImage, extra: (m: MBuss) => Styrningsdel[] = () => []): Styrningssystem {
  const m = new MBuss();
  const larm = new Larmhanterare(larmkatalog());
  const ctx: Styrkontext = { io, nu: 0, larm, m, lage: nyttDriftlage(), delat: new Map() };
  const handkorning = new Handkorning();
  const delar: Styrningsdel[] = [skapaLagen(), skapa012Tillslag(), ...skapaMaterialflode(m), ...extra(m), handkorning];
  return {
    ctx,
    delar,
    m,
    larm,
    handkorning,
    scan(ioNu: IoImage, nu: number): void {
      ctx.io = ioNu;
      ctx.nu = nu;
      for (const d of delar) d.scan(ctx);
      m.scan();
    },
  };
}
