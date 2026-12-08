/**
 * Balkarna i tvillingen: skapande, grepp (vem håller balken och med vilken förskjutning),
 * rörelse när griparna rör sig, kontroll att en balk inte slits isär, delning vid kapning
 * och platsen som funktion av geometrin.
 *
 * Grepp: varje hållare har en referens i u (X1: X1-läget, X2: x2RefU(X2), fasta hållare: 0).
 * Vid greppet sparas förskjutningen  balk.u − referens. När en gripare rör sig följer balken med.
 *  - Starka hållare: X1, X2 (rörliga) och 210 (horisontalspännaren ligger an och rullbromsen är till).
 *  - Svaga hållare: hall610 (hållcylindern) och broms710 (rullbromsen 710). De håller balken still
 *    men en spänd gripare som rör sig drar balken med sig (balken slirar, loggas).
 * Om starka hållare vill flytta balken olika mycket (> SLITS_TOLERANS) slits balken isär:
 * de rörliga axlarna får FEL och griparen som rörde sig slirar (förskjutningen sätts om).
 *
 * Bitens geometri (Bit, ramarna i svep.ts): varje balk är en bit av ett råämne. Biten vet var den ligger i
 * råämnets ram (x0, tvärsnittet yz), hur många kvartsvarv råämnet vänts, sina sågade ändplan och längdsnitt och
 * svepen som berör den. Vid delning (delaPlan) får varje bit bara de ingrepp och svep som berör den: en post i
 * utfort med läge (registreraPost) följer biten den ligger i, en post utan läge (vänd, utskjuten …) följer båda.
 * utfort[].u räknas som förut från framänden på balken som bearbetades när posten skrevs.
 */

import type { Balk, Varld } from '../core/delar.ts';
import type { Vek3 } from '../job/del.ts';
import type { Plan } from '../job/komponent.ts';
import type { Logg } from './komponenter.ts';
import { U_210_START, U_210_SLUT, U_710_START, U_B526, V_RULLBANA, x1KloU, x2KloU, U_HALLCYLINDER, U_BROMS710, KORT_BIT_FALLER } from './geometri.ts';
import { avbildaSvep, dot, maskinTillKropp, kroppTillMaskin, riktningTillKropp, riktningTillMaskin, type Svep } from './svep.ts';

export type Agare = Balk['hallsAv'][number];

/** Ett snitt vars normal är så nära vinkelrät mot balken räknas som längdsnitt [T]. */
export const LANGDSNITT_NX = 0.05;
/**
 * En insågning vars normal har en mindre x-andel än så går längs balken (kilens snitt, 2-010-2 med P07 3–9°): när ett
 * senare snitt skiljer den löper båda bitarna längs hela delen och hålls båda av griparna (backarna spänner över hela
 * bredden), så båda blir kvar som egna balkar i stället för att den mindre faller bort [T: samma gräns som CAM:s
 * snittlinje längs balken, sag.ts LANGS_X].
 */
export const LANGS_INSAGNING_NX = 0.3;
/**
 * Den mindre bitens utsträckning längs balken (andel av bitens längd) från vilken den också räknas som en bit längs
 * balken, oavsett snittets vinkel: kilar med brant takvinkel (testkrystian261204 KIL-1 20,62°, |N·x| = 0,35) löper lika
 * långt som spillet bredvid och hålls av samma backar. Utan detta föll kilen bort och spillet blev kvar (facit 0 %,
 * 2026-12-04) [T: samma resonemang som LANGS_INSAGNING_NX].
 */
export const LANGS_BIT_SPANN = 0.8;
/** Den mindre bitens andel av provpunkterna (minst) för att den ska bli en egen balk [T]. */
export const EGEN_BIT_ANDEL = 0.05;
/** Marginal (mm) när svep och poster fördelas på bitarna vid delning [T]. */
export const DELNING_MARGINAL = 1;

type Post = Balk['utfort'][number];

/** Bitens geometri i råämnets ram (svep.ts). */
export interface Bit {
  /** Råämnets id. */
  rot: string;
  /** Bitens framände i råämnets x (mm). */
  x0: number;
  /** Bitens tvärsnitt i råämnets ram vid kvartsvarv 0: y ∈ [y0, y1], z ∈ [z0, z1]. */
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  /** Kvartsvarv (0–3) sedan råämnet lades in (svep.ts kroppTillMaskin). */
  kvartsvarv: number;
  /** Sågade ändplan i råämnets ram, N ut ur biten. Saknas = rak ände. */
  fram?: Plan;
  bak?: Plan;
  /** Längdsnitt och övriga sågade plan (ersatta ändplan, lossnade insågningar) i råämnets ram, N ut ur biten. */
  sidor: Plan[];
  /** Svepen som berör biten (råämnets ram). */
  svep: Svep[];
  /** Sågsnitt som gått klart utan att dela biten (väntar på att andra snitt skär loss materialet bakom dem). */
  insagningar?: Insagning[];
}

/**
 * En insågning: klingans mittplan (R, N) och snittbredden, med tvärsnittets provpunkter som klingan inte passerade
 * (platt x, y, z), allt i råämnets ram. När ett senare snitt tar bort de sista punkterna ur biten (till exempel
 * slutkapet bakom den andra ytan i ett dubbelkap 011) skiljer insågningen materialet på sin mindre sida från biten
 * (balkar.ts losgor) [T: biten behåller sin låda och längd, bara planet läggs till].
 */
export interface Insagning {
  R: Vek3;
  N: Vek3;
  snittbredd: number;
  kvar: number[];
}

/** Biten i en given orientering: svep och plan i maskinens ram med råämnets x (facit.ts). */
export interface Bitram {
  id: string;
  /** Bitens framände och längd i råämnets x. */
  x0: number;
  langd: number;
  /** Bitens bredd/höjd i maskinen i orienteringen. */
  bredd: number;
  hojd: number;
  kvartsvarv: number;
  fram?: Plan;
  bak?: Plan;
  sidor: Plan[];
  svep: Svep[];
}

/** Största skillnad (mm) mellan två starka hållare innan balken anses slitas isär [T]. */
export const SLITS_TOLERANS = 5;

export interface Slitning {
  balk: string;
  axlar: ('X1' | 'X2')[];
  text: string;
}

export class Balkregister {
  readonly varld: Varld;
  readonly logg: Logg;
  private nasta = 1;
  /** balk-id → hållare → förskjutning (balk.u − referens). */
  private readonly grepp = new Map<string, Map<Agare, number>>();
  /** Slirningar som redan loggats (balk + hållare). */
  private readonly slirLoggad = new Set<string>();
  /** Griparnas referenser förra cykeln (för att se vilken som rörde sig). */
  private forraX1: number | null = null;
  private forraX2: number | null = null;
  /** balk-id → bitens geometri (skapas när den behövs). */
  private readonly bitar = new Map<string, Bit>();
  /** Poster i utfort med läge: posten → [xa, xb] i råämnets x. */
  private readonly postlage = new WeakMap<Post, [number, number]>();

  constructor(varld: Varld, logg: Logg) {
    this.varld = varld;
    this.logg = logg;
  }

  // ── Bitens geometri ──────────────────────────────────────────────────────────

  /** Bitens geometri; en balk utan historia är ett eget råämne. */
  bit(b: Balk): Bit {
    let g = this.bitar.get(b.id);
    if (!g) {
      g = { rot: b.id, x0: 0, y0: 0, y1: b.bredd, z0: 0, z1: b.hojd, kvartsvarv: 0, sidor: [], svep: [] };
      if (b.vand) [g.y1, g.z1] = [b.hojd, b.bredd]; // vänd av gamla 'balkVand' innan geometrin fanns
      if (b.vand) g.kvartsvarv = 1;
      this.bitar.set(b.id, g);
    }
    return g;
  }

  /** Punkt i balkens ram (x från bitens framände) → råämnets ram. */
  tillRot(b: Balk, p: Vek3): Vek3 {
    const g = this.bit(b);
    const [y, z] = maskinTillKropp(p[1], p[2], g.kvartsvarv, g.y1 - g.y0, g.z1 - g.z0);
    return [g.x0 + p[0], g.y0 + y, g.z0 + z];
  }

  /** Riktning i balkens ram → råämnets ram. */
  riktningTillRot(b: Balk, d: Vek3): Vek3 {
    const [y, z] = riktningTillKropp(d[1], d[2], this.bit(b).kvartsvarv);
    return [d[0], y, z];
  }

  /** Punkt i råämnets ram → balkens ram i kvartsvarvet k (standard: bitens nuvarande). */
  franRot(b: Balk, p: Vek3, k = this.bit(b).kvartsvarv): Vek3 {
    const g = this.bit(b);
    const [y, z] = kroppTillMaskin(p[1] - g.y0, p[2] - g.z0, k, g.y1 - g.y0, g.z1 - g.z0);
    return [p[0] - g.x0, y, z];
  }

  riktningFranRot(b: Balk, d: Vek3, k = this.bit(b).kvartsvarv): Vek3 {
    const [y, z] = riktningTillMaskin(d[1], d[2], k);
    return [d[0], y, z];
  }

  /** Bitens sågade ändplan och längdsnitt i balkens ram (N ut ur biten). */
  plan(b: Balk): Plan[] {
    const g = this.bit(b);
    const ut: Plan[] = [];
    for (const p of [g.fram, g.bak, ...g.sidor]) if (p) ut.push({ R: this.franRot(b, p.R), N: this.riktningFranRot(b, p.N) });
    return ut;
  }

  /**
   * Biten i kvartsvarvet k (standard: nuvarande) som facit.ts vill ha den: svep och plan i maskinens ram med
   * råämnets x (x från råämnets framände, y från nollkanten, z från bädden).
   */
  bitram(b: Balk, k = this.bit(b).kvartsvarv): Bitram {
    const g = this.bit(b);
    const B = g.y1 - g.y0;
    const H = g.z1 - g.z0;
    const p = (q: Vek3): Vek3 => {
      const [y, z] = kroppTillMaskin(q[1] - g.y0, q[2] - g.z0, k, B, H);
      return [q[0], y, z];
    };
    const r = (d: Vek3): Vek3 => {
      const [y, z] = riktningTillMaskin(d[1], d[2], k);
      return [d[0], y, z];
    };
    const pl = (q: Plan | undefined): Plan | undefined => (q ? { R: p(q.R), N: r(q.N) } : undefined);
    const matt = (k - g.kvartsvarv) % 2 === 0 ? { bredd: b.bredd, hojd: b.hojd } : { bredd: b.hojd, hojd: b.bredd };
    return {
      id: b.id,
      x0: g.x0,
      langd: b.langd,
      ...matt,
      kvartsvarv: k,
      fram: pl(g.fram),
      bak: pl(g.bak),
      sidor: g.sidor.map((s) => pl(s)!),
      svep: g.svep.map((s) => avbildaSvep(s, p, r)),
    };
  }

  /** Svepen i balkens egen ram (x från bitens framände, y från nollkanten, z från bädden, nuvarande orientering). */
  svepIBalkensRam(b: Balk): Svep[] {
    return this.bit(b).svep.map((s) =>
      avbildaSvep(
        s,
        (q) => this.franRot(b, q),
        (d) => this.riktningFranRot(b, d),
      ),
    );
  }

  /**
   * Punkten q (balkens ram) ligger i biten: i lådan [0, langd] × [0, bredd] × [0, höjd] och innanför de
   * sågade planen, minst `inne` mm från randen. `plan` = plan(b) (räknas en gång per cykel av anroparen).
   */
  iBiten(b: Balk, q: Vek3, plan: Plan[], inne = 0): boolean {
    if (q[0] < inne || q[0] > b.langd - inne || q[1] < inne || q[1] > b.bredd - inne || q[2] < inne || q[2] > b.hojd - inne) return false;
    for (const p of plan) if (dot(p.N, [q[0] - p.R[0], q[1] - p.R[1], q[2] - p.R[2]]) > -inne) return false;
    return true;
  }

  /** Lägg posten i balkens utfort med läget [xa, xb] i balkens x (posten följer sedan biten den ligger i). */
  registreraPost(b: Balk, post: Post, xa?: number, xb?: number): void {
    b.utfort.push(post);
    if (xa !== undefined) {
      const x0 = this.bit(b).x0;
      this.postlage.set(post, [x0 + Math.min(xa, xb ?? xa), x0 + Math.max(xa, xb ?? xa)]);
    }
  }

  /**
   * Vänd balken `kvartsvarv` kvartsvarv kring längdaxeln (operatören, 618 eller "Umkanten"): +1 = översidan blir
   * framsida (del.ts orientering +1). Bredd och höjd byter plats vid udda antal. Går inte när en gripare eller
   * spännare håller balken. Svepen och ändplanen följer materialet (råämnets ram).
   */
  vand(b: Balk, kvartsvarv: number, nu: number): boolean {
    const k = ((Math.trunc(kvartsvarv) % 4) + 4) % 4;
    if ((this.grepp.get(b.id)?.size ?? 0) > 0 || b.plats === 'uttagen') return false;
    const g = this.bit(b);
    g.kvartsvarv = (g.kvartsvarv + k) % 4;
    if (k % 2 === 1) [b.bredd, b.hojd] = [b.hojd, b.bredd];
    b.vand = g.kvartsvarv !== 0;
    this.registreraPost(b, { tid: nu, typ: 'vand', u: 0, detalj: `vänd ${k * 90}° (${k} kvartsvarv) av operatören, nu ${b.bredd} × ${b.hojd}` });
    return true;
  }

  ny(langd: number, bredd: number, hojd: number, u: number, v: number, plats: Balk['plats']): Balk {
    if (!(langd > 0 && bredd > 0 && hojd > 0)) throw new Error(`Ogiltiga balkmått ${langd} × ${bredd} × ${hojd}`);
    const b: Balk = { id: `B${this.nasta++}`, langd, bredd, hojd, plats, u, v, hallsAv: [], vand: false, utfort: [] };
    this.varld.balkar.push(b);
    return b;
  }

  hamta(id: string): Balk | undefined {
    return this.varld.balkar.find((b) => b.id === id);
  }

  /** Balkar som ligger i linjen (rullbana 610, maskinen eller i linjen på 710-bordet). */
  iLinjen(): Balk[] {
    return this.varld.balkar.filter((b) => b.plats === 'rullbana610' || b.plats === 'linje' || (b.plats === 'bord710' && b.v === 0));
  }

  bak(b: Balk): number {
    return b.u - b.langd;
  }

  /** Överlapp (mm) mellan balken och intervallet [a, b] i u. */
  overlapp(b: Balk, a: number, c: number): number {
    return Math.max(0, Math.min(b.u, c) - Math.max(this.bak(b), a));
  }

  tacker(b: Balk, u: number): boolean {
    return this.bak(b) <= u && u <= b.u;
  }

  // ── Grepp ────────────────────────────────────────────────────────────────────

  hallare(b: Balk): ReadonlyMap<Agare, number> {
    return this.grepp.get(b.id) ?? new Map();
  }

  hallsAv(b: Balk, a: Agare): boolean {
    return this.grepp.get(b.id)?.has(a) ?? false;
  }

  greppa(b: Balk, a: Agare, ref: number): void {
    let g = this.grepp.get(b.id);
    if (!g) {
      g = new Map();
      this.grepp.set(b.id, g);
    }
    if (!g.has(a)) {
      g.set(a, b.u - ref);
      this.slirLoggad.delete(`${b.id}/${a}`);
      this.synka(b);
    }
  }

  slapp(b: Balk, a: Agare): void {
    const g = this.grepp.get(b.id);
    if (g?.delete(a)) this.synka(b);
  }

  /** Släpp hållaren på alla balkar utom de i `behall`. */
  slappAllaUtom(a: Agare, behall: Set<string>): void {
    for (const b of this.varld.balkar) if (!behall.has(b.id)) this.slapp(b, a);
  }

  private synka(b: Balk): void {
    b.hallsAv = [...(this.grepp.get(b.id)?.keys() ?? [])];
  }

  /**
   * Flytta balkarna efter griparnas nya lägen. Returnerar slitningar (balk hålls av starka
   * hållare som vill olika). `refX1` = X1-läget, `refX2` = x2RefU(X2).
   */
  folj(refX1: number, refX2: number, nu: number): Slitning[] {
    const slitningar: Slitning[] = [];
    const dX1 = this.forraX1 === null ? 0 : refX1 - this.forraX1;
    const dX2 = this.forraX2 === null ? 0 : refX2 - this.forraX2;
    this.forraX1 = refX1;
    this.forraX2 = refX2;
    for (const b of this.varld.balkar) {
      const g = this.grepp.get(b.id);
      if (!g || g.size === 0) continue;
      const forslag: { a: Agare; u: number; rorde: boolean }[] = [];
      // Ordning: fast hållare (bromsad 210), sedan gripare som stod still, sist gripare som rörde sig.
      if (g.has('210')) forslag.push({ a: '210', u: g.get('210')!, rorde: false });
      if (g.has('X1')) forslag.push({ a: 'X1', u: refX1 + g.get('X1')!, rorde: dX1 !== 0 });
      if (g.has('X2')) forslag.push({ a: 'X2', u: refX2 + g.get('X2')!, rorde: dX2 !== 0 });
      if (forslag.length === 0) continue;
      forslag.sort((p, q) => (p.a === '210' ? -1 : q.a === '210' ? 1 : Number(p.rorde) - Number(q.rorde)));
      const lagst = Math.min(...forslag.map((f) => f.u));
      const hogst = Math.max(...forslag.map((f) => f.u));
      const uNy = forslag[0].u;
      if (hogst - lagst > SLITS_TOLERANS) {
        const rorliga = forslag.filter((f) => (f.a === 'X1' || f.a === 'X2') && f.rorde);
        const axlar = (rorliga.length > 0 ? rorliga : forslag.filter((f) => f.a === 'X1' || f.a === 'X2')).map((f) => f.a as 'X1' | 'X2');
        const text = `Balk ${b.id} slits isär: ${forslag.map((f) => `${f.a} vill u=${f.u.toFixed(1)}`).join(', ')}`;
        slitningar.push({ balk: b.id, axlar, text });
        // Griparna som inte vann slirar på balken: sätt om deras förskjutning.
        for (const f of forslag.slice(1)) {
          const ref = f.a === 'X1' ? refX1 : f.a === 'X2' ? refX2 : 0;
          g.set(f.a, uNy - ref);
        }
      }
      if (Math.abs(uNy - b.u) > 1e-9) {
        // Svaga hållare slirar.
        for (const svag of ['hall610', 'broms710'] as const) {
          if (g.has(svag)) {
            g.set(svag, uNy);
            const nyckel = `${b.id}/${svag}`;
            if (!this.slirLoggad.has(nyckel)) {
              this.slirLoggad.add(nyckel);
              this.logg.skriv(nu, 'balkar', `Balk ${b.id} dras förbi ${svag === 'hall610' ? 'hållcylindern 610' : 'rullbromsen 710'} (slirar)`);
            }
          }
        }
        b.u = uNy;
      }
    }
    return slitningar;
  }

  /** Platsen ur geometrin (utom bord618 och uttagen, som sätts av sina stationer). */
  uppdateraPlats(b: Balk): void {
    if (b.plats === 'bord618' || b.plats === 'uttagen') return;
    if (b.plats === 'bord710' && b.v > 0) return;
    if (this.bak(b) >= U_710_START - 1) {
      b.plats = 'bord710';
      b.v = 0;
    } else if (b.u > U_B526) {
      b.plats = 'linje';
      b.v = 0;
    } else {
      b.plats = 'rullbana610';
      b.v = V_RULLBANA;
    }
  }

  uppdateraPlatser(): void {
    for (const b of this.varld.balkar) this.uppdateraPlats(b);
  }

  /** Ta ut balken ur linjen (operatören eller spånbandet). */
  taUt(b: Balk, nu: number, orsak: string): void {
    this.grepp.delete(b.id);
    b.hallsAv = [];
    b.plats = 'uttagen';
    b.utfort.push({ tid: nu, typ: 'uttagen', u: 0, detalj: orsak });
  }

  /**
   * Dela balken med ett sågsnitt i planet genom R med normalen N (balkens ram, N åt valfritt håll) och
   * snittbredden `snittbredd` (lika mycket på var sida om planet). Returnerar [avskär (biten med framänden),
   * rest (biten med bakänden)]; en bit kortare än 1 mm försvinner (null). Ett längdsnitt (|N.x| < LANGDSNITT_NX)
   * som skiljer en remsa från balken behåller balken (med längdsnittet i geometrin) och tar ut remsan.
   * Biten bakom snittet får snittet som framplan; ett tidigare framplan som fortfarande skär in i biten (två snitt som
   * bildar en spets, dubbelkap 011, ett spetsigt start-/slutkap efter anskärningen) blir kvar bland bitens övriga plan
   * (`sidor`) i stället för att glömmas – annars räknas materialet framför det som delens (facit: underskär, längd).
   * Likadant för biten framför snittet och ett tidigare bakplan.
   */
  delaPlan(b: Balk, R: Vek3, N: Vek3, snittbredd: number, nu: number, detalj: string, refX1: number, x2: number): [Balk | null, Balk | null] {
    const l = Math.hypot(N[0], N[1], N[2]);
    let n: Vek3 = [N[0] / l, N[1] / l, N[2] / l];
    if (Math.abs(n[0]) < LANGDSNITT_NX) {
      this.langdsnitt(b, R, n, snittbredd, nu, detalj);
      return [b, null];
    }
    if (n[0] > 0) n = [-n[0], -n[1], -n[2]]; // n pekar mot framänden (avskäret)
    const k = snittbredd / 2;
    // x där planet s = c skär (y, z): n·(p − R) = c.
    const xPa = (c: number, y: number, z: number): number => R[0] + (c - n[1] * (y - R[1]) - n[2] * (z - R[2])) / n[0];
    let xA = -Infinity;
    let xR = Infinity;
    for (const y of [0, b.bredd])
      for (const z of [0, b.hojd]) {
        xA = Math.max(xA, xPa(k, y, z));
        xR = Math.min(xR, xPa(-k, y, z));
      }
    const framLangd = Math.min(b.langd, xA);
    const x0Rest = Math.max(0, xR);
    const bakLangd = b.langd - x0Rest;
    const xMitt = xPa(0, b.bredd / 2, b.hojd / 2);
    const post: Post = { tid: nu, typ: 'kapning', u: xMitt, detalj };
    const g = this.grepp.get(b.id) ?? new Map<Agare, number>();
    const bit = this.bit(b);
    const idx = this.varld.balkar.indexOf(b);
    const planRot = (c: number, ut: Vek3): Plan => ({ R: this.tillRot(b, [R[0] + n[0] * c, R[1] + n[1] * c, R[2] + n[2] * c]), N: this.riktningTillRot(b, ut) });
    /** Ett ersatt ändplan (råämnets ram) som fortfarande skär in i biten [x0, x0 + langd] (balkens ram) behålls. */
    const kvarstar = (p: Plan | undefined, x0: number, langd: number): Plan[] => {
      if (!p) return [];
      for (const x of [x0, x0 + langd])
        for (const y of [0, b.bredd])
          for (const z of [0, b.hojd]) {
            const q = this.tillRot(b, [x, y, z]);
            if (dot(p.N, [q[0] - p.R[0], q[1] - p.R[1], q[2] - p.R[2]]) > 0.01) return [p];
          }
      return [];
    };
    const skapa = (suffix: string, langd: number, u: number, x0: number, fram: Plan | undefined, bak: Plan | undefined, ersatt?: Plan): Balk | null => {
      if (langd < 1) return null;
      const d: Balk = { id: `${b.id}${suffix}`, langd, bredd: b.bredd, hojd: b.hojd, plats: b.plats, u, v: b.v, hallsAv: [], vand: b.vand, utfort: [] };
      const x0Rot = bit.x0 + x0;
      const omr: [number, number] = [x0Rot - DELNING_MARGINAL, x0Rot + langd + DELNING_MARGINAL];
      for (const p of b.utfort) {
        const lage = this.postlage.get(p);
        if (!lage || (lage[1] >= omr[0] && lage[0] <= omr[1])) d.utfort.push(p);
      }
      this.bitar.set(d.id, {
        ...bit,
        x0: x0Rot,
        fram,
        bak,
        sidor: [...bit.sidor, ...kvarstar(ersatt, x0, langd)],
        svep: bit.svep.filter((s) => s.hi[0] >= omr[0] && s.lo[0] <= omr[1]),
        insagningar: (bit.insagningar ?? []).map((i) => ({ ...i })),
      });
      this.registreraPost(d, post, xMitt - x0 - k, xMitt - x0 + k);
      this.strama(d);
      return d;
    };
    const delar: (Balk | null)[] = [
      skapa('A', framLangd, b.u, 0, bit.fram, planRot(k, [-n[0], -n[1], -n[2]]), bit.bak),
      skapa('R', bakLangd, b.u - x0Rest, x0Rest, planRot(-k, n), bit.bak, bit.fram),
    ];
    this.varld.balkar.splice(idx, 1, ...delar.filter((d): d is Balk => d !== null));
    this.grepp.delete(b.id);
    this.bitar.delete(b.id);
    const syskon = new Map<Balk, Balk[]>();
    for (const d of delar) if (d) syskon.set(d, this.losgor(d, nu));
    // Fördela hållarna: varje hållare följer den del som ligger i dess område.
    const [x1a, x1b] = x1KloU(refX1);
    const [x2a, x2b] = x2KloU(x2);
    for (const [a] of g) {
      const omrade: [number, number] =
        a === 'X1' ? [x1a, x1b] : a === 'X2' ? [x2a, x2b] : a === '210' ? [U_210_START, U_210_SLUT] : a === 'hall610' ? [U_HALLCYLINDER, U_HALLCYLINDER] : [U_BROMS710, U_BROMS710];
      for (const d of delar) {
        if (!d) continue;
        if (this.overlapp(d, omrade[0], omrade[1]) > 0 || (omrade[0] === omrade[1] && this.tacker(d, omrade[0]))) {
          const ref = a === 'X1' ? refX1 : a === 'X2' ? x2KloU(x2)[0] : 0;
          const ng = new Map<Agare, number>(this.grepp.get(d.id) ?? []);
          ng.set(a, a === '210' || a === 'hall610' || a === 'broms710' ? d.u : d.u - ref);
          this.grepp.set(d.id, ng);
          d.hallsAv = [...ng.keys()];
          break;
        }
      }
    }
    for (const [d, s] of syskon) this.sammaHallare(d, s);
    // Korta bitar som ingen håller faller till spånbandet.
    for (const d of [...delar, ...[...syskon.values()].flat()]) {
      if (d && d.hallsAv.length === 0 && d.langd < KORT_BIT_FALLER && d.plats !== 'bord710') {
        this.taUt(d, nu, `kort bit (${d.langd.toFixed(0)} mm) föll till spånbandet`);
      }
    }
    this.logg.skriv(nu, 'bearbetning', `Balk ${b.id} kapad vid x=${xMitt.toFixed(1)}: ${delar.map((d) => (d ? `${d.id} ${d.langd.toFixed(1)} mm` : '–')).join(' / ')}`);
    return [delar[0], delar[1]];
  }

  /**
   * Längdsnitt som skiljer en remsa från balken: den större delen av tvärsnittet blir kvar som balken (samma id,
   * längdsnittet sparas som sidoplan), remsan blir en egen balk som tas ut. Ett axelparallellt snitt som lämnar
   * kvar biten mot nollkanten eller bädden krymper balkens bredd eller höjd [T].
   */
  private langdsnitt(b: Balk, R: Vek3, n: Vek3, snittbredd: number, nu: number, detalj: string): void {
    const k = snittbredd / 2;
    // Tvärsnittets andel på var sida (provtagning i 40 × 40 punkter räcker för valet).
    let pa = 0;
    let pb = 0;
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 40; j++) {
        const y = ((i + 0.5) * b.bredd) / 40;
        const z = ((j + 0.5) * b.hojd) / 40;
        const s = n[1] * (y - R[1]) + n[2] * (z - R[2]);
        if (s >= k) pa++;
        else if (s <= -k) pb++;
      }
    const behallPlus = pa > pb; // biten på normalens sida blir kvar
    const ut: Vek3 = behallPlus ? [-n[0], -n[1], -n[2]] : n;
    const c = behallPlus ? k : -k;
    const yta: Plan = { R: this.tillRot(b, [R[0] + n[0] * c, R[1] + n[1] * c, R[2] + n[2] * c]), N: this.riktningTillRot(b, ut) };
    const g = this.bit(b);
    g.sidor.push(yta);
    const post: Post = { tid: nu, typ: 'langdsnitt', u: R[0], detalj };
    this.registreraPost(b, post, 0, b.langd);
    const remsa: Balk = { id: `${b.id}L`, langd: b.langd, bredd: b.bredd, hojd: b.hojd, plats: b.plats, u: b.u, v: b.v, hallsAv: [], vand: b.vand, utfort: [post] };
    this.bitar.set(remsa.id, { ...g, sidor: [...g.sidor.slice(0, -1), { R: yta.R, N: [-yta.N[0], -yta.N[1], -yta.N[2]] }], svep: [...g.svep], insagningar: [] });
    // Axelparallellt snitt med biten kvar mot nollkanten (y) eller bädden (z): måttet krymper, och bitens
    // tvärsnitt i råämnets ram räknas om ur maskinramens nya hörn.
    let bredd = b.bredd;
    let hojd = b.hojd;
    if (Math.abs(ut[1]) > 0.999 && ut[1] > 0) bredd = Math.max(1, R[1] + n[1] * c);
    if (Math.abs(ut[2]) > 0.999 && ut[2] > 0) hojd = Math.max(1, R[2] + n[2] * c);
    if (bredd !== b.bredd || hojd !== b.hojd) {
      const a = this.tillRot(b, [0, 0, 0]);
      const e = this.tillRot(b, [0, bredd, hojd]);
      [g.y0, g.y1, g.z0, g.z1] = [Math.min(a[1], e[1]), Math.max(a[1], e[1]), Math.min(a[2], e[2]), Math.max(a[2], e[2])];
      b.bredd = bredd;
      b.hojd = hojd;
    }
    this.varld.balkar.push(remsa);
    this.taUt(remsa, nu, 'remsa från längdsnitt föll av');
    this.sammaHallare(b, this.losgor(b, nu));
    this.logg.skriv(nu, 'bearbetning', `Längdsnitt i balk ${b.id}: remsan ${remsa.id} föll av, ${b.id} nu ${b.bredd.toFixed(1)} × ${b.hojd.toFixed(1)}`);
  }

  /**
   * Bitens låda krymps till materialets verkliga utsträckning längs balken (lådan snittad med de sågade planen, hörnen
   * av den konvexa kroppen). Efter två sneda startsnitt som bildar en spets ligger lådans framände annars kvar vid
   * råämnets ände, och B526 ser då balken där vid ommätningen efter en vändning (t5Uk_3) – 5 mm före spetsen i
   * Sperrer 27 grader #11, så att allt efter vändningen hamnade 5 mm fel. Anropas innan någon hållare fått grepp.
   */
  /** Hörnen till bitens material (lådan snittad med de sågade planen) i balkens ram. */
  private horn(b: Balk): Vek3[] {
    const plan: Plan[] = [
      { R: [0, 0, 0], N: [-1, 0, 0] },
      { R: [b.langd, 0, 0], N: [1, 0, 0] },
      { R: [0, 0, 0], N: [0, -1, 0] },
      { R: [0, b.bredd, 0], N: [0, 1, 0] },
      { R: [0, 0, 0], N: [0, 0, -1] },
      { R: [0, 0, b.hojd], N: [0, 0, 1] },
      ...this.plan(b),
    ];
    const ut: Vek3[] = [];
    for (let i = 0; i < plan.length; i++)
      for (let j = i + 1; j < plan.length; j++)
        for (let m = j + 1; m < plan.length; m++) {
          const p = skarning(plan[i], plan[j], plan[m]);
          if (!p) continue;
          if (plan.some((q) => dot(q.N, [p[0] - q.R[0], p[1] - q.R[1], p[2] - q.R[2]]) > 1e-6)) continue;
          ut.push(p);
        }
    return ut;
  }

  private strama(b: Balk): void {
    const g = this.bit(b);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of this.horn(b)) {
      lo = Math.min(lo, p[0]);
      hi = Math.max(hi, p[0]);
    }
    if (!(hi > lo)) return;
    const fram = Math.max(0, lo);
    const bak = Math.max(0, b.langd - hi);
    if ((fram < 0.01 && bak < 0.01) || b.langd - fram - bak < 1) return;
    g.x0 += fram;
    b.u -= fram;
    b.langd -= fram + bak;
  }

  /**
   * Ett sågsnitt i planet (R, N, balkens ram) gick klart utan att dela balken: spara det med de provpunkter klingan
   * inte passerade (balkens ram, platt), så att ett senare snitt som tar bort dem skiljer materialet bakom det.
   */
  registreraInsagning(b: Balk, R: Vek3, N: Vek3, snittbredd: number, kvar: number[]): void {
    if (!kvar.length) return;
    const g = this.bit(b);
    const rot: number[] = [];
    for (let i = 0; i < kvar.length; i += 3) rot.push(...this.tillRot(b, [kvar[i], kvar[i + 1], kvar[i + 2]]));
    (g.insagningar ??= []).push({ R: this.tillRot(b, R), N: this.riktningTillRot(b, N), snittbredd, kvar: rot });
  }

  /**
   * En tidigare insågning i samma plan (normalen inom `vinkelTol` °, planet inom `planTol` mm): tas bort ur biten och
   * dess oskurna provpunkter (balkens ram, platt) lämnas tillbaka, så att ett nytt pass i samma plan fortsätter där
   * det förra slutade. null = ingen.
   */
  taInsagning(b: Balk, R: Vek3, N: Vek3, vinkelTol: number, planTol: number): number[] | null {
    const g = this.bit(b);
    const lista = g.insagningar ?? [];
    for (let i = 0; i < lista.length; i++) {
      const s = lista[i];
      const n = this.riktningFranRot(b, s.N);
      const r = this.franRot(b, s.R);
      if (Math.abs(dot(n, N)) < Math.cos((vinkelTol * Math.PI) / 180) || Math.abs(dot(n, [R[0] - r[0], R[1] - r[1], R[2] - r[2]])) > planTol) continue;
      lista.splice(i, 1);
      const ut: number[] = [];
      for (let j = 0; j < s.kvar.length; j += 3) ut.push(...this.franRot(b, [s.kvar[j], s.kvar[j + 1], s.kvar[j + 2]]));
      return ut;
    }
    return null;
  }

  /**
   * Insågningar vars oskurna provpunkter inte längre ligger i biten (ett senare snitt tog bort dem) skiljer nu
   * materialet: biten behåller den större sidan (provtagning i 24 × 12 × 12 punkter) och får planet (snittbredden
   * mot den bortfallna sidan) bland sina övriga plan. En insågning som inte skär biten alls glöms.
   * En insågning längs balken (|N·x| < LANGS_INSAGNING_NX, kilens snitt; eller den mindre sidan löper minst
   * LANGS_BIT_SPANN av längden, brant kil) skiljer två bitar som båda löper längs delen
   * och hålls av samma gripare: den mindre blir då en egen balk (id + "S") med samma läge i stället för att falla bort
   * – det kan vara den som är delen (kilen är mindre än spillet bredvid den). Returnerar de nya balkarna; anroparen
   * ger dem samma hållare som `b`.
   */
  private losgor(b: Balk, nu: number): Balk[] {
    const g = this.bitar.get(b.id);
    if (!g?.insagningar?.length) return [];
    const kvarstaende: Insagning[] = [];
    const lista = g.insagningar;
    /** Nya bitar (den mindre sidan) som skapats här; de prövas efteråt mot de insågningar de ärvt. */
    const nya: Balk[] = [];
    for (let si = 0; si < lista.length; si++) {
      const s = lista[si];
      const plan = this.plan(b);
      const kvar: number[] = [];
      for (let j = 0; j < s.kvar.length; j += 3) {
        const q = this.franRot(b, [s.kvar[j], s.kvar[j + 1], s.kvar[j + 2]]);
        if (this.iBiten(b, q, plan, 0.01)) kvar.push(s.kvar[j], s.kvar[j + 1], s.kvar[j + 2]);
      }
      if (kvar.length) {
        kvarstaende.push({ ...s, kvar });
        continue;
      }
      const n = this.riktningFranRot(b, s.N);
      const R = this.franRot(b, s.R);
      const k = s.snittbredd / 2;
      let plus = 0;
      let minus = 0;
      // Första och sista x-skiktet (0–23) där varje sida har material: den mindre sidans utsträckning längs balken.
      const iPlus = [24, -1];
      const iMinus = [24, -1];
      for (let i = 0; i < 24; i++)
        for (let j = 0; j < 12; j++)
          for (let m = 0; m < 12; m++) {
            const q: Vek3 = [((i + 0.5) * b.langd) / 24, ((j + 0.5) * b.bredd) / 12, ((m + 0.5) * b.hojd) / 12];
            if (!this.iBiten(b, q, plan)) continue;
            const d = dot(n, [q[0] - R[0], q[1] - R[1], q[2] - R[2]]);
            if (d > k) {
              plus++;
              iPlus[0] = Math.min(iPlus[0], i);
              iPlus[1] = Math.max(iPlus[1], i);
            } else if (d < -k) {
              minus++;
              iMinus[0] = Math.min(iMinus[0], i);
              iMinus[1] = Math.max(iMinus[1], i);
            }
          }
      // Rutnätet (steg = längden / 24) missar en liten kil vid änden: material på en sida syns då bara i bitens hörn
      // [V: KLYKA-TEST-2 #2, spetsens andra snitt 1-010-1 vid bakänden glömdes – 767 mm³ underskär].
      if (plus === 0 || minus === 0) {
        const hd = this.horn(b).map((q) => dot(n, [q[0] - R[0], q[1] - R[1], q[2] - R[2]]));
        if (!hd.some((d) => d > k + 0.01) || !hd.some((d) => d < -k - 0.01)) continue;
      }
      const c = plus >= minus ? k : -k;
      const ut: Vek3 = plus >= minus ? [-n[0], -n[1], -n[2]] : n;
      const andel = Math.min(plus, minus) / (plus + minus);
      const mindre = plus >= minus ? iMinus : iPlus;
      const spann = mindre[1] >= mindre[0] ? (mindre[1] - mindre[0] + 1) / 24 : 0;
      if ((Math.abs(n[0]) < LANGS_INSAGNING_NX || spann >= LANGS_BIT_SPANN) && andel >= EGEN_BIT_ANDEL) {
        // Den mindre sidan blir en egen balk med bitens nuvarande plan och sitt eget (samma plan förskjutet åt andra
        // hållet, normalen ut ur den). Den ärver insågningarna som inte är avgjorda än: skiljer flera insågningar på
        // en gång (kilpar: snedsnittet och kil B:s snitt vid ändsnittet) får varje bit bara sina egna plan – annars
        // ärvde den först skilda biten nästa insågnings plan och kunde bli tom [V: arbete/kil, KIL-2 Hawsho 1321 mm,
        // remsan mindre än kil B: kil A försvann ur sin egen bit].
        const yta: Plan = { R: this.tillRot(b, [R[0] - n[0] * c, R[1] - n[1] * c, R[2] - n[2] * c]), N: this.riktningTillRot(b, [-ut[0], -ut[1], -ut[2]]) };
        let id = `${b.id}S`;
        for (let m = 2; this.hamta(id); m++) id = `${b.id}S${m}`;
        const d: Balk = { id, langd: b.langd, bredd: b.bredd, hojd: b.hojd, plats: b.plats, u: b.u, v: b.v, hallsAv: [], vand: b.vand, utfort: [...b.utfort] };
        const arv = [...kvarstaende, ...lista.slice(si + 1)].map((x) => ({ ...x }));
        this.bitar.set(id, { ...g, sidor: [...g.sidor, yta], svep: [...g.svep], insagningar: arv });
        this.varld.balkar.push(d);
        nya.push(d);
        this.logg.skriv(nu, 'bearbetning', `Insågningen längs balk ${b.id} skildes loss av ett senare snitt: två bitar, den mindre (${(andel * 100).toFixed(0)} %) blir en egen balk`);
      } else this.logg.skriv(nu, 'bearbetning', `Insågningen i balk ${b.id} skildes loss av ett senare snitt: materialet på dess mindre sida föll bort`);
      g.sidor.push({ R: this.tillRot(b, [R[0] + n[0] * c, R[1] + n[1] * c, R[2] + n[2] * c]), N: this.riktningTillRot(b, ut) });
    }
    g.insagningar = kvarstaende;
    const ut: Balk[] = [];
    for (const d of nya) {
      this.strama(d);
      ut.push(d, ...this.losgor(d, nu));
    }
    return ut;
  }

  /** Ge de skilda bitarna (losgor) samma hållare som biten de skildes från. */
  private sammaHallare(fran: Balk, till: Balk[]): void {
    const g = this.grepp.get(fran.id);
    for (const d of till) {
      if (!g?.size) continue;
      // Förskjutningen räknas om för bitens u (strama kan ha flyttat dess framände).
      const ng = new Map<Agare, number>();
      for (const [a, f] of g) ng.set(a, f + (d.u - fran.u));
      this.grepp.set(d.id, ng);
      d.hallsAv = [...ng.keys()];
    }
  }

  /**
   * Dela balken med ett rakt kap vid uSnitt (sågklingans plan vinkelrätt mot balken). Returnerar [avskär
   * (framdelen), rest (bakdelen)]; en del som blir kortare än 1 mm försvinner (null). Se delaPlan.
   */
  dela(b: Balk, uSnitt: number, snittbredd: number, nu: number, detalj: string, refX1: number, x2: number): [Balk | null, Balk | null] {
    return this.delaPlan(b, [b.u - uSnitt, b.bredd / 2, b.hojd / 2], [-1, 0, 0], snittbredd, nu, detalj, refX1, x2);
  }
}

/** Skärningspunkten mellan tre plan (null om de är parallella). */
function skarning(a: Plan, b: Plan, c: Plan): Vek3 | null {
  const kryss = (u: Vek3, v: Vek3): Vek3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const bc = kryss(b.N, c.N);
  const det = dot(a.N, bc);
  if (Math.abs(det) < 1e-9) return null;
  const da = dot(a.N, a.R);
  const db = dot(b.N, b.R);
  const dc = dot(c.N, c.R);
  const ca = kryss(c.N, a.N);
  const ab = kryss(a.N, b.N);
  return [(bc[0] * da + ca[0] * db + ab[0] * dc) / det, (bc[1] * da + ca[1] * db + ab[1] * dc) / det, (bc[2] * da + ca[2] * db + ab[2] * dc) / det];
}
