/**
 * Frässpindelns verktygssida i tvillingen: verktygen, 12-platsers tellermagasinet (Malteserkors) och
 * växlarcylindern (051), verktygsspänningen med kolvstång B587 och analog spänngivare B588 (111),
 * verktygsbytet mellan spindel och magasin samt spindelns serienummer-ROM (B585/B586).
 *
 * Verktygen ur den gemensamma tabellen VERKTYG i src/job/maskindata.ts (hela tools.xml): växlare 1 med längd
 * (mätlinje → spets) och radie. Geometrin för bearbetningen (axel, offset, kollisionsmått) läser
 * bearbetning.ts/kinematik.ts direkt ur samma tabell.
 * Platserna och startläget (104 i spindeln, ursprungsplats 6; 102/202 och 106/206 är samma aggregat) kommer
 * ur den gemensamma tabellen src/job/verktygstabell.ts (tools.xml 2026-06-03 + Tools.tdx.bak 2026-05-21),
 * samma som 051 och sekvensen använder.
 *
 * Magasinet (02 §6.3, FB_032_Richtung): telleren vrids av motorn K11 (Rechtslauf = ökande platsnummer)
 * eller K1 (Linkslauf), 24N. Malteserkorset ger en plats per 500 ms [T, samma modell som
 * tests/control-bearb-vaxlare.test.ts]. Givare [T, ur FB:ns övervakningstider 300/1200 ms för S5 och
 * 400/1200 ms för S6, 02 §15.4]: Takt S5 inom ±0,1 plats, Bremsung S6 och platskoden D0–D3 (binärt 1–12)
 * inom ±0,2 plats, annars 0. Stannar motorn inom ±0,2 plats låser korset på platsen.
 *
 * Verktygsbyte [T]: växlarens gripare står vid den plats som är vid växelläget. När spindeln står i
 * växelläget (Y1 = 203,4, Z2 = 637,5 ± 1 mm, ES 7, 02 §6.2) med växlaren fram (S601) och magasinet
 * låst: lossad spännare och verktyg i spindeln → verktyget lämnas i magasinets tomma plats; spänd
 * spännare och tom spindel → spindeln tar platsens verktyg.
 *
 * Spänngivaren (02 §5.6, teach-fönster f2-111-A10.fix): lossad = 30 000 ("entspannt" 28 435…32 440,
 * B587 falsk), spänd med verktyg = 7 600 (4 069…11 182, B587 sann), spänd utan verktyg = 1 500
 * (328…3 537, B587 sann). Lossning Y598 500 ms [T, PLC lossar inom 4 s].
 *
 * Serienummer-ROM (02 §5.5, F_111_SerialNumberCheck): PLC:n klockar B585 var 100 ms och läser B586 på
 * fallande flank, 48 bitar, byte 5 först, MSB först. ROM:et lägger ut nästa bit på stigande flank och
 * börjar om när klockan stått still i 300 ms [T]. Innehåll: B5 B4 = serienumret 43 524
 * (GED_111_SerialNumberSpindle, spindelbytet 2024), B2 B1 = enhets-id 10 101 (GED_111_DeviceIDSpindle),
 * B3 = version 1 [T], B0 = B1 ⊕ B2 ⊕ B3 ⊕ B4 ⊕ B5.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import { fixEller } from '../model/maskin.ts';
import type { Matning } from './matning.ts';
import type { Axelpark } from './axlar.ts';
import type { Logg } from './komponenter.ts';
import { Cylinder } from './komponenter.ts';
import { SPINDEL_START, magasinStart, ursprungsplats } from '../job/verktygstabell.ts';
import { VERKTYG as TOOLS_XML } from '../job/maskindata.ts';

export interface Verktyg {
  nr: number;
  text: string;
  /** Längd från spindelns mätlinje till spetsen (mm). */
  langd: number;
  radie: number;
  /** Plats i magasinet (1–12), −1 = i spindeln, 0 = inte laddat. */
  plats: number;
}

/** Startplats ur src/job/verktygstabell.ts: −1 för spindelverktyget, annars ursprungsplatsen. */
const startplats = (nr: number): number => (nr === SPINDEL_START.verktyg ? -1 : ursprungsplats(nr));

/** tools.xml växlare 1 ur den gemensamma tabellen (src/job/maskindata.ts VERKTYG); platserna ur src/job/verktygstabell.ts. */
export const VERKTYG: Verktyg[] = TOOLS_XML.filter((v) => v.vaxlare === 1).map((v) => ({ nr: v.nr, text: v.text, langd: v.langd, radie: v.diameter / 2, plats: startplats(v.nr) }));

export function verktygData(nr: number | null): Verktyg | undefined {
  return nr === null ? undefined : VERKTYG.find((v) => v.nr === nr);
}

/** Växelläget ES 7 [V 02 §6.2, exchangepositions.xml]. */
export const VAXEL_Y = 203.4;
export const VAXEL_Z = 637.5;
export const VAXEL_TOLERANS = 1;
/** Malteserkorset: platser per ms [T]. */
export const MAGASIN_HAST = 1 / 500;

/** ROM-bitarna (48 st, byte 5 först, MSB först). */
export function romBitar(serie: number, enhet: number, version = 1): boolean[] {
  const b = [0, enhet & 0xff, (enhet >> 8) & 0xff, version & 0xff, serie & 0xff, (serie >> 8) & 0xff];
  b[0] = b[1] ^ b[2] ^ b[3] ^ b[4] ^ b[5];
  const bitar: boolean[] = [];
  for (let byte = 5; byte >= 0; byte--) for (let i = 7; i >= 0; i--) bitar.push(((b[byte] >> i) & 1) === 1);
  return bitar;
}

export class SerienummerRom {
  bitar: boolean[];
  private index = -1;
  private forraKlocka = false;
  private senastFlank = 0;
  data = false;

  constructor(serie: number, enhet: number) {
    this.bitar = romBitar(serie, enhet);
  }

  steg(klocka: boolean, nu: number): void {
    if (klocka !== this.forraKlocka) this.senastFlank = nu;
    else if (nu - this.senastFlank >= 300) this.index = -1;
    if (klocka && !this.forraKlocka) {
      this.index = Math.min(this.index + 1, this.bitar.length - 1);
      this.data = this.bitar[this.index];
    }
    if (this.index < 0) this.data = false;
    this.forraKlocka = klocka;
  }
}

export class Magasin {
  /** Kontinuerligt platsnummer (heltal = låst på platsen). */
  pos: number;
  fastnar = false;
  readonly platser: (number | null)[] = Array.from({ length: 12 }, () => null);

  constructor(start = 1) {
    this.pos = start;
    magasinStart().forEach((nr, i) => (this.platser[i] = nr));
  }

  steg(dtMs: number, rechts: boolean, links: boolean): void {
    const motor = rechts !== links;
    if (motor && !this.fastnar) this.pos += (rechts ? 1 : -1) * MAGASIN_HAST * dtMs;
    const n = Math.round(this.pos);
    if (!motor && Math.abs(this.pos - n) <= 0.2) this.pos = n;
  }

  private get avvikelse(): number {
    return Math.abs(this.pos - Math.round(this.pos));
  }
  get plats(): number {
    const n = Math.round(this.pos);
    return ((((n - 1) % 12) + 12) % 12) + 1;
  }
  get last(): boolean {
    return this.avvikelse < 1e-9;
  }
  get takt(): boolean {
    return this.avvikelse <= 0.1;
  }
  get bremsung(): boolean {
    return this.avvikelse <= 0.2;
  }
  get kod(): number {
    return this.bremsung ? this.plats : 0;
  }
}

export class Spindelverktyg implements Anlaggningsdel {
  readonly namn = 'verktyg';
  readonly magasin = new Magasin(1);
  /** Växlarcylindern 051 (1 = fram). PLC: 100 ms ändlägesfilter, 5 s övervakning (02 §15.4). */
  readonly vaxlare = new Cylinder({ namn: 'Werkzeugwechsler vor/zurück', tidFram: 1500, tidBak: 1500 }, 0);
  /** Verktygsspännaren 111 (1 = lossad). */
  readonly spannare = new Cylinder({ namn: 'Werkzeugspanner', tidFram: 500, tidBak: 500, fjader: 0 }, 0);
  readonly rom: SerienummerRom;
  /** Verktyget i spindeln (null = tom). */
  iSpindeln: number | null = SPINDEL_START.verktyg;
  private readonly matning: Matning;
  private readonly axlar: Axelpark;
  private readonly logg: Logg;
  luft: () => boolean = () => true;

  constructor(matning: Matning, axlar: Axelpark, logg: Logg) {
    this.matning = matning;
    this.axlar = axlar;
    this.logg = logg;
    const enhet = fixEller('GED_111_DeviceIDSpindle', 10101);
    this.rom = new SerienummerRom(fixEller('GED_111_SerialNumberSpindle', 43524), enhet);
    this.rattBitar = this.rom.bitar;
    this.felBitar = romBitar(513, enhet);
  }

  private readonly rattBitar: boolean[];
  /** Felinjektion: den gamla spindeln (serie 513, 2014, 02 §5.5). */
  private readonly felBitar: boolean[];

  get verktyg(): Verktyg | undefined {
    return verktygData(this.iSpindeln);
  }

  get lossad(): boolean {
    return this.spannare.lage > 0.5;
  }

  steg(dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    const m = this.matning;
    const luft = this.luft();
    this.magasin.fastnar = varld.fel.has('051.magasin_fastnar');
    this.rom.bitar = varld.fel.has('111.fel_spindel') ? this.felBitar : this.rattBitar;

    this.magasin.steg(dtMs, m.ut(io, 'QX_24N_W2_051_K11'), m.ut(io, 'QX_24N_W2_051_K1'));
    this.vaxlare.steg(dtMs, m.ut(io, 'QX_24N_G2_051_Y601'), m.ut(io, 'QX_24N_G2_051_Y602'), luft);
    this.spannare.steg(dtMs, m.ut(io, 'QX_24V_F2_111_Y598'), false, luft);
    this.rom.steg(io.x('QX_24V_F2_111_B585'), nu);

    // Verktygsbyte vid växelläget
    const y = this.axlar.pos('Y1');
    const z = this.axlar.pos('Z2');
    const vidVaxel = Math.abs(y - VAXEL_Y) <= VAXEL_TOLERANS && Math.abs(z - VAXEL_Z) <= VAXEL_TOLERANS && this.vaxlare.vid1 && this.magasin.last;
    if (vidVaxel) {
      const i = this.magasin.plats - 1;
      if (this.lossad && this.iSpindeln !== null && this.magasin.platser[i] === null) {
        this.magasin.platser[i] = this.iSpindeln;
        this.logg.skriv(nu, '051', `Verktyg ${this.iSpindeln} lämnat på magasinplats ${i + 1}`);
        this.iSpindeln = null;
      } else if (this.spannare.vid0 && this.iSpindeln === null && this.magasin.platser[i] !== null) {
        this.iSpindeln = this.magasin.platser[i];
        this.magasin.platser[i] = null;
        this.logg.skriv(nu, '051', `Verktyg ${this.iSpindeln} spänt från magasinplats ${i + 1}`);
      }
    }

    // 051 givare
    io.skriv('IX_24V_W2_051_S5', this.magasin.takt);
    io.skriv('IX_24V_W2_051_S6', this.magasin.bremsung);
    const kod = this.magasin.kod;
    io.skriv('IX_24V_W2_051_S20', (kod & 1) !== 0);
    io.skriv('IX_24V_W2_051_S21', (kod & 2) !== 0);
    io.skriv('IX_24V_W2_051_S22', (kod & 4) !== 0);
    io.skriv('IX_24V_W2_051_S23', (kod & 8) !== 0);
    for (const s of ['S10', 'S11', 'S12', 'S13']) io.skriv(`IX_24V_W2_051_${s}`, false);
    io.skriv('IX_24V_A4_051_F54', !varld.fel.has('051.matning'));
    io.skriv('IX_24V_G2_051_S601', this.vaxlare.vid1);
    io.skriv('IX_24V_G2_051_S602', this.vaxlare.vid0);

    // 111 spännare och serienummer
    const lossad = this.lossad;
    io.skriv('IX_24V_F2_111_B587', !lossad);
    io.skriv('IW_24V_FA_111_B588', lossad ? 30000 : this.iSpindeln !== null ? 7600 : 1500);
    io.skriv('IX_24V_F2_111_B586', this.rom.data);
    io.skriv('IX_24V_F2_111_S598', false);
    io.skriv('IX_24V_F2_111_B551', false);
    io.skriv('IX_24V_F2_111_B552', false);
  }

  felTyper(): { id: string; text: string }[] {
    return [
      { id: '051.magasin_fastnar', text: 'Verktygsmagasinet vrids inte (Takt/D0–D3 kommer inte, fel 051/40–41)' },
      { id: '051.matning', text: 'Matningen till verktygsväxlaren F54 borta (fel 051/42)' },
      { id: '111.fel_spindel', text: 'Fel spindel monterad: serienummer 513 i stället för 43 524 (fel 111/96)' },
    ];
  }
}
