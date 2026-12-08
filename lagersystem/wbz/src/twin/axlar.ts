/**
 * Axlarna som positionerande drivdon enligt axelkontraktet (src/core/axel.ts), med data ur
 * NC:ns f1 (data/axlar.json via axeldata(), 02 §2.1, 04 §5.1).
 *
 * Profil: trapets med accelerationsgräns och hastighetstak (NC:ns sinusprofil förenklas, 02 §15.2).
 *  - HAST = 0 → snabbgång (G00): vmax och acc G00. HAST > 0 → matning (G01): min(HAST, vmax), acc G01.
 *  - REDUCERAD → vmax = reducerad vmax (M40/M41, 02 §2.1) och accelerationen i samma proportion [T].
 *  - STOPP = kontrollerad stopp (feedhold) med feedhold-acc (X1 6000 mm/s², annars rörelsens acc);
 *    rörelsen återupptas när STOPP faller.
 *  - AVBRYT (stigande flank) bromsar med feedhold-acc och glömmer målet (KLAR blir inte sann).
 *  - MATNING (G100): axeln kör mot MAL och stannar på mätsondens stigande flank: MATT + MATTPOS
 *    (exakt läge genom bisektion inom cykeln, som NC:ns hårdvarulatch). Utan flank: KLAR, MATT falsk.
 *  - KLAR: målet nått inom positionsfönstret (0,1 mm). KLAR och MATT faller vid START.
 *  - Mål utanför mjukvarugränserna → FEL (ingen rörelse).
 *  - REDO = FRIGIV ∧ drivfrigivning från säkerhetskretsen ∧ felfri, efter 100 ms [T, drivets tillslag].
 *    Faller drivfrigivningen eller FRIGIV under rörelse bromsar axeln (SS1, stopp inom 0,5 s, 02 §2.1).
 *  - FEL kvitteras med stigande flank på QX_24V_A4_470_A61 "Fehler im Regler quittieren" eller fallande
 *    FRIGIV, om orsaken är borta.
 *  - START som kommer innan axeln är REDO väntar så länge START ligger kvar.
 *  - Linjär interpolation (G01 med flera axlar): axlar som får START-flank i samma cykel med HAST > 0 (och inte
 *    MATNING) bildar ett block. Styrningen ger dem hastigheter i proportion till sträckan (src/control/sekvens/
 *    rorelse.ts blockhastigheter); här får varje axel accelerationen v·min(a/v) över blocket, så att alla rampar
 *    på samma tid och banan blir rak som i NC:n. Med egen acceleration per axel bågnade banan (en klinga i ett
 *    snett längdsnitt drev 2 mm ur sitt plan, Laghem 013).
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import { AXLAR, ax } from '../core/axel.ts';
import type { AxelNamn } from '../core/axel.ts';
import { axeldata } from '../model/maskin.ts';
import type { Logg } from './komponenter.ts';
import { Fordrojning } from './komponenter.ts';

/** Drivets tillslag efter frigivning [T]. */
export const REDO_FORDROJNING_MS = 100;
/** SS1: stopp inom 0,5 s när STO väljs [V 02 §2.1 "STO + SS1 (0,5 s)"]. */
export const SS1_MS = 500;

export interface Axelkommandon {
  frigiv: boolean;
  mal: number;
  hast: number;
  start: boolean;
  stopp: boolean;
  avbryt: boolean;
  matning: boolean;
  reducerad: boolean;
}

export interface AxelKontext {
  drivfrigivning: boolean;
  kvittera: boolean;
  drivfel: boolean;
  blockerad: boolean;
  /** Mätsondens signal som funktion av axelns (hypotetiska) läge; bara X1 har mätsond. */
  sond?: (x: number) => boolean;
  /** G01-block: normerad acceleration (1/s²) – axelns acceleration blir högst denna × dess hastighet. */
  blockAcc?: number;
}

type Broms = '' | 'avbryt' | 'matt' | 'ss1';

export class AxelModell {
  readonly namn: AxelNamn;
  readonly vmax: number;
  readonly vmaxRed: number;
  readonly accG00: number;
  readonly accG01: number;
  readonly accBroms: number;
  readonly min: number;
  readonly max: number;
  readonly fonster: number;
  readonly slapfelMax: number;

  pos: number;
  v = 0;
  mal: number;
  aktiv = false;
  broms: Broms = '';
  klar = false;
  matt = false;
  mattpos = 0;
  matning = false;
  fel = false;
  felOrsak = '';
  redo = false;
  private vmaxAkt = 0;
  private accAkt = 1;
  private startVantar = false;
  private forraStart = false;
  private forraAvbryt = false;
  private forraFrigiv = false;
  private forraKvitt = false;
  private sondForra = false;
  private blockeradPlan = 0;
  private readonly redoTill = new Fordrojning(REDO_FORDROJNING_MS);

  constructor(namn: AxelNamn, start?: number) {
    const d = axeldata(namn);
    this.namn = namn;
    this.vmax = d.vmaxMmS;
    this.vmaxRed = d.vmaxReduceradMmS ?? d.vmaxMmS;
    this.accG00 = d.accG00MmS2 ?? d.accG01MmS2 ?? 1000;
    this.accG01 = d.accG01MmS2 ?? d.accG00MmS2 ?? 1000;
    this.accBroms = Math.max(d.feedholdAccMmS2 ?? 0, this.accG00, this.accG01);
    this.min = d.gransMinusMm ?? -Infinity;
    this.max = d.gransPlusMm ?? Infinity;
    this.fonster = d.positionsfonsterMm ?? 0.1;
    this.slapfelMax = d.slapfelMaxMm ?? 20;
    const s = start ?? Math.min(Math.max(0, this.min), this.max);
    this.pos = s;
    this.mal = s;
  }

  /** accG01 / hastighet för ett G01-mål (det axeln behöver för att rampa till hastigheten på 1 s), för blocket. */
  normAcc(k: Axelkommandon): number {
    const vm = k.reducerad ? this.vmaxRed : this.vmax;
    const v = Math.min(k.hast, vm);
    const a = k.reducerad ? (this.accG01 * this.vmaxRed) / this.vmax : this.accG01;
    return v > 0 ? a / v : Infinity;
  }

  sattFel(orsak: string): void {
    if (!this.fel) {
      this.fel = true;
      this.felOrsak = orsak;
    }
  }

  steg(dtMs: number, nu: number, k: Axelkommandon, ctx: AxelKontext): void {
    const dt = dtMs / 1000;

    // Kvittering av fel (orsaken måste vara borta).
    const kvittFlank = ctx.kvittera && !this.forraKvitt;
    const frigivFall = this.forraFrigiv && !k.frigiv;
    if ((kvittFlank || frigivFall) && this.fel && !ctx.drivfel && !ctx.blockerad) {
      this.fel = false;
      this.felOrsak = '';
    }
    if (ctx.drivfel) this.sattFel('drivfel (felinjektion)');

    const tillat = k.frigiv && ctx.drivfrigivning && !this.fel;
    this.redo = this.redoTill.kor(tillat, nu);

    // START-flank (väntar tills REDO om START ligger kvar).
    if (k.start && !this.forraStart) this.startVantar = true;
    if (!k.start) this.startVantar = false;
    if (this.startVantar && this.redo) {
      this.startVantar = false;
      this.starta(k, ctx);
    }
    if (k.avbryt && !this.forraAvbryt && (this.aktiv || this.v !== 0)) this.broms = 'avbryt';
    if (!tillat && (this.aktiv || this.v !== 0)) this.broms = 'ss1';

    this.rorelse(dt, k, ctx);
    if (this.fel) this.redo = false;

    this.forraStart = k.start;
    this.forraAvbryt = k.avbryt;
    this.forraFrigiv = k.frigiv;
    this.forraKvitt = ctx.kvittera;
  }

  private starta(k: Axelkommandon, ctx: AxelKontext): void {
    this.klar = false;
    this.matt = false;
    if (!Number.isFinite(k.mal) || k.mal < this.min || k.mal > this.max) {
      this.sattFel(`mål ${k.mal} utanför mjukvarugränserna ${this.min} … ${this.max}`);
      this.aktiv = false;
      return;
    }
    this.mal = k.mal;
    this.aktiv = true;
    this.broms = '';
    this.matning = k.matning;
    const vm = k.reducerad ? this.vmaxRed : this.vmax;
    this.vmaxAkt = k.hast > 0 ? Math.min(k.hast, vm) : vm;
    const a = k.hast > 0 ? this.accG01 : this.accG00;
    this.accAkt = k.reducerad ? (a * this.vmaxRed) / this.vmax : a;
    if (k.hast > 0 && ctx.blockAcc !== undefined) this.accAkt = Math.min(this.accAkt, ctx.blockAcc * this.vmaxAkt);
    this.blockeradPlan = 0;
    if (this.matning && ctx.sond) this.sondForra = ctx.sond(this.pos);
  }

  private rorelse(dt: number, k: Axelkommandon, ctx: AxelKontext): void {
    if (!this.aktiv && this.v === 0) return;
    const holla = k.stopp && this.broms === '';
    let vMal: number;
    let a: number;
    if (this.broms !== '' || holla) {
      vMal = 0;
      a = this.broms === 'ss1' ? Math.max(this.accBroms, Math.abs(this.v) / (SS1_MS / 1000)) : this.accBroms;
    } else {
      // Största hastighet som fortfarande kan bromsas till målet i diskreta steg:
      // sträckan från v = n·a·dt till stillastående är a·dt²·n(n+1)/2.
      const rest = this.mal - this.pos;
      a = this.accAkt;
      const ad = a * dt;
      const n = (-1 + Math.sqrt(1 + (8 * Math.abs(rest)) / (ad * dt))) / 2;
      vMal = Math.sign(rest) * Math.min(this.vmaxAkt, ad * n);
    }
    const dv = Math.max(-a * dt, Math.min(a * dt, vMal - this.v));
    let vNy = this.v + dv;
    let posNy = this.pos + vNy * dt;

    if (ctx.blockerad) {
      // Axeln rör sig inte: släpfelet växer tills drivet larmar (släpfel 20 mm i rörelse, 02 §2.1).
      this.blockeradPlan += Math.abs(posNy - this.pos);
      posNy = this.pos;
      if (this.blockeradPlan > this.slapfelMax) {
        this.sattFel(`släpfel > ${this.slapfelMax} mm (axeln blockerad)`);
        vNy = 0;
        this.aktiv = false;
        this.broms = '';
      }
    }

    // Mätsond (G100): stigande flank under rörelsen.
    if (this.aktiv && this.matning && !this.matt && this.broms === '' && ctx.sond && posNy !== this.pos) {
      const s = ctx.sond(posNy);
      if (s && !this.sondForra) {
        let lo = this.pos;
        let hi = posNy;
        for (let i = 0; i < 40; i++) {
          const m = (lo + hi) / 2;
          if (ctx.sond(m)) hi = m;
          else lo = m;
        }
        this.mattpos = hi;
        this.matt = true;
        this.broms = 'matt';
      }
      this.sondForra = s;
    }

    // Målet nått.
    if (this.aktiv && this.broms === '' && !holla) {
      const fore = this.mal - this.pos;
      const efter = this.mal - posNy;
      if (fore === 0 || Math.sign(efter) !== Math.sign(fore) || Math.abs(efter) < 1e-6) {
        posNy = this.mal;
        vNy = 0;
        this.aktiv = false;
        this.klar = Math.abs(posNy - this.mal) <= this.fonster;
      }
    }

    // Inbromsning klar.
    if (this.broms !== '' && Math.abs(vNy) < 1e-9) {
      vNy = 0;
      this.aktiv = false;
      this.broms = '';
    }

    // Mjukvarugränser (kan bara nås genom inbromsning efter flank eller SS1).
    if (posNy > this.max || posNy < this.min) {
      posNy = Math.min(this.max, Math.max(this.min, posNy));
      vNy = 0;
      this.aktiv = false;
      this.broms = '';
      this.sattFel('mjukvarugräns nådd');
    }
    this.pos = posNy;
    this.v = vNy;
  }

  skrivStatus(io: IoImage): void {
    io.skriv(ax(this.namn, 'REDO'), this.redo);
    io.skriv(ax(this.namn, 'IST'), this.pos);
    io.skriv(ax(this.namn, 'RORELSE'), this.v !== 0);
    io.skriv(ax(this.namn, 'KLAR'), this.klar);
    io.skriv(ax(this.namn, 'MATT'), this.matt);
    io.skriv(ax(this.namn, 'MATTPOS'), this.mattpos);
    io.skriv(ax(this.namn, 'FEL'), this.fel);
  }
}

/**
 * PROFIdrive ZSW1 (telegram 116, r2089[0]): bit 0 tillslagsberedd, 1 driftberedd, 2 drift frigiven,
 * 3 störning, 4 ingen OFF2, 5 ingen OFF3, 6 tillslagsspärr, 9 styrning begärd [V PROFIdrive-profilen;
 * PLC:n läser ZSW1 AND 7 = ProfinetState: 0 Not ready, 1 Ready for switch on, 7 Operation, 03 §7 B.6].
 * STO (säkerhetskretsens drivfrigivning saknas) ger tillslagsspärr; störning ger bit 3.
 */
export function zsw1(t: { sto: boolean; fel: boolean; drift: boolean }): number {
  if (t.sto) return (1 << 6) | (1 << 9);
  if (t.fel) return (1 << 3) | (1 << 9);
  return (t.drift ? 0b111 : 0b001) | (1 << 4) | (1 << 5) | (1 << 9);
}

/** Axlarnas telegram 116 (I/O-listan modul 471/472). A1 är simulerad i NC och har inget drivdon. */
export const ZSW1_SIGNAL: Partial<Record<AxelNamn, string>> = {
  X1: 'IW_FBD_AX_471_M10_ZSW1',
  X2: 'IW_FBD_AX_471_M11_ZSW1',
  Y1: 'IW_FBD_AX_471_M20_ZSW1',
  Z1: 'IW_FBD_AX_471_M30_ZSW1',
  C1: 'IW_FBD_AX_471_M40_ZSW1',
  Z2: 'IW_FBD_AX_472_M31_ZSW1',
  C2: 'IW_FBD_AX_472_M42_ZSW1',
  Y3: 'IW_FBD_AX_472_M22_ZSW1',
  Z3: 'IW_FBD_AX_472_M32_ZSW1',
};

export function lasKommandon(io: IoImage, namn: string): Axelkommandon {
  return {
    frigiv: io.x(ax(namn, 'FRIGIV')),
    mal: io.n(ax(namn, 'MAL')),
    hast: io.n(ax(namn, 'HAST')),
    start: io.x(ax(namn, 'START')),
    stopp: io.x(ax(namn, 'STOPP')),
    avbryt: io.x(ax(namn, 'AVBRYT')),
    matning: io.x(ax(namn, 'MATNING')),
    reducerad: io.x(ax(namn, 'REDUCERAD')),
  };
}

/** Grundlägen vid start [V t5Parameter_3 N0162–N0195, .set_variablen_achsen; T för de axlar som saknar GND]. */
export const STARTLAGEN: Record<AxelNamn, number> = {
  X1: 14120.1, // V.S.X1_GND = +SWE.X − 450
  X2: 430, // V.S.X2_GND = V.E.P7[49]
  Y1: 650, // V.S.Y1_GND = 650 (WBZ)
  Z1: 870, // V.S.Z1_GND = 870
  C1: -110, // V.S.C1_GND = −110
  A1: 90, // [T] vektoraggregatet i 90° (V.E.P7[28] "auf 90 Grad stellen")
  Z2: 752, // V.S.Z2_GND = 752
  C2: 180, // V.S.C2_GND = 180
  Y3: 1770, // V.S.Y3_GND = 1770
  Z3: 157, // V.S.Z3_GND = 157
};

export class Axelpark implements Anlaggningsdel {
  readonly namn = 'axlar';
  readonly axlar = new Map<AxelNamn, AxelModell>();
  private readonly drivfrigivning: () => boolean;
  private readonly logg: Logg;
  /** Mätsonden för X1: (hypotetiskt X1-läge, X1-läget i cykelns början) → signal. */
  sondX1: ((x: number, x1Start: number) => boolean) | null = null;
  /** X1-läget när cykeln började (balkarnas lägen motsvarar detta). */
  x1Start = 0;
  x2Start = 0;

  constructor(drivfrigivning: () => boolean, logg: Logg) {
    this.drivfrigivning = drivfrigivning;
    this.logg = logg;
    for (const a of AXLAR) this.axlar.set(a, new AxelModell(a, STARTLAGEN[a]));
  }

  axel(namn: AxelNamn): AxelModell {
    return this.axlar.get(namn)!;
  }

  pos(namn: AxelNamn): number {
    return this.axel(namn).pos;
  }

  /** Yttre fel (kollision, slitning) – axeln stannar och FEL sätts. */
  sattFel(namn: AxelNamn, orsak: string, nu: number): void {
    const a = this.axel(namn);
    if (!a.fel) this.logg.skriv(nu, 'axlar', `${namn}: ${orsak}`);
    a.sattFel(orsak);
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const kvittera = io.x('QX_24V_A4_470_A61');
    const motorskydd = !varld.fel.has('470.motorschutz');
    const fri = this.drivfrigivning() && motorskydd;
    this.senastFri = fri;
    this.x1Start = this.pos('X1');
    this.x2Start = this.pos('X2');
    // G01-block: axlar med START-flank i samma cykel, HAST > 0 och utan mätfärd.
    const kommandon = new Map<AxelNamn, Axelkommandon>();
    let blockAcc = Infinity;
    let iBlock = 0;
    for (const namn of this.axlar.keys()) {
      const k = lasKommandon(io, namn);
      kommandon.set(namn, k);
      if (k.start && !this.forraStart.get(namn) && k.hast > 0 && !k.matning) {
        blockAcc = Math.min(blockAcc, this.axel(namn).normAcc(k));
        iBlock++;
      }
    }
    for (const [namn, a] of this.axlar) {
      const fanns = a.fel;
      const sond = namn === 'X1' && this.sondX1 ? (x: number) => this.sondX1!(x, this.x1Start) : undefined;
      const k = kommandon.get(namn)!;
      const forst = k.start && !this.forraStart.get(namn);
      this.forraStart.set(namn, k.start);
      a.steg(dtMs, nu, k, {
        drivfrigivning: fri,
        kvittera,
        drivfel: varld.fel.has(`ax.${namn}.drivfel`),
        blockerad: varld.fel.has(`ax.${namn}.blockerad`),
        sond,
        blockAcc: forst && iBlock > 1 && k.hast > 0 && !k.matning && Number.isFinite(blockAcc) ? blockAcc : undefined,
      });
      if (a.fel && !fanns) this.logg.skriv(nu, 'axlar', `${namn}: FEL – ${a.felOrsak}`);
    }
  }

  skrivStatus(io: IoImage): void {
    const sto = !this.senastFri;
    for (const [namn, a] of this.axlar) {
      a.skrivStatus(io);
      const sig = ZSW1_SIGNAL[namn];
      if (sig) io.skriv(sig, zsw1({ sto, fel: a.fel, drift: a.redo }));
    }
  }

  /** Drivfrigivningen (säkerhetskretsen och motorskyddet) senaste cykeln. */
  private senastFri = false;
  /** START förra cykeln per axel (för G01-blocken). */
  private readonly forraStart = new Map<AxelNamn, boolean>();

  felTyper(): { id: string; text: string }[] {
    const t: { id: string; text: string }[] = [{ id: '470.motorschutz', text: 'Motorskydd axeldrivningar (Q61) har löst ut' }];
    for (const a of AXLAR) {
      t.push({ id: `ax.${a}.drivfel`, text: `${a}: drivfel (FEL, ingen frigivning)` });
      t.push({ id: `ax.${a}.blockerad`, text: `${a}: axeln blockerad mekaniskt (släpfel → FEL)` });
    }
    return t;
  }
}
