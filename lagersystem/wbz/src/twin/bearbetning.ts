/**
 * Bearbetningen i tvillingen: sågen med vektoraggregatet, frässpindelns verktyg (vertikala, vinkelaggregaten
 * 102/202, 106/206 och Flex5 108), underfluren 122 och markerarna 31/32/34 mot balkarna i linjen.
 *
 * Verktygens läge och form kommer ur kinematik.ts (samma formler som CAM) och den gemensamma verktygstabellen
 * VERKTYG (src/job/maskindata.ts = tools.xml). Varje cykel:
 *  1. Verktygen (skärande kropp + hållare) räknas i linjens ram. En balk berörs bara om lådorna möts.
 *  2. Kontakt = någon provpunkt på verktyget (svep.ts provpunkter) ligger i biten (lådan och de sågade planen,
 *     KONTAKT_INNE mm innanför randen). Tidigare bortskuret material räknas inte [T: ett verktyg som står
 *     stilla i sitt eget hål räknas som i trä].
 *  3. Ett ingrepp (balk + verktyg) spelas in som svep i råämnets ram (svep.ts, balkar.ts Bit): en pose per cykel
 *     när verktyget rört sig, men raka sträckor slås ihop till två poser (vändpunkter och hörn blir kvar). Svepet
 *     följer biten vid delning.
 *     När verktyget lämnar träet skrivs en post i balkens utfort: 'borrning' (spindel/underflur utan rörelse i
 *     x/y), 'frasning', 'insagning' (sågsnitt som inte delade balken, med djup) eller 'markering'.
 *  4. Sågen: klingans mittplan i balkens ram följs. Tvärsnittet (planet ∩ biten) provas med punkter; de punkter
 *     som klingan (radie 277,5) passerat med varv stryks. När inga är kvar delas balken längs planet
 *     (balkar.ts delaPlan) och bitarna får ändplanen. Byter klingan plan mitt i (C1/A1 eller rörelse längs
 *     normalen > 0,3 mm) börjar ett nytt snitt.
 *  5. Kollisioner (balkens utfort 'kollision', loggen och listan `kollisioner`):
 *     - skärande verktyg i trä utan rätt varv (såg ≥ 50 % av GED_131_Werkzeugdrehzahl, S3 UPPNATT-fönstret,
 *       underfluren: rätt motor (1 = 62, 2 = 65/66) och ärfrekvens = börfrekvens ≥ 10 Hz [T]);
 *     - hållare, skaft, aggregathus, sågens fläns och motor eller pennhus i trä (kinematik.ts);
 *     - verktyg eller hållare mot X1/X2-klorna och 210:s spännare och nollkant (lådor ur geometri.ts).
 *  utfort[].u är avståndet från balkens framände (mm) till verktygets referenspunkt när ingreppet började.
 */

import type { IoImage } from '../core/io.ts';
import type { AxelNamn } from '../core/axel.ts';
import type { Anlaggningsdel, Balk, Varld } from '../core/delar.ts';
import type { Vek3 } from '../job/del.ts';
import type { Plan } from '../job/komponent.ts';
import type { Verktyg } from '../job/maskindata.ts';
import type { Balkregister } from './balkar.ts';
import type { Axelpark } from './axlar.ts';
import type { Spindlar } from './spindlar.ts';
import type { Spindelverktyg } from './verktyg.ts';
import type { Logg } from './komponenter.ts';
import type { Station210 } from './station210.ts';
import type { Kringutrustning } from './kringutrustning.ts';
import { fixEller } from '../model/maskin.ts';
import {
  KLO_HOJD,
  KLO_TJOCKLEK,
  NULLKANT_SLAG,
  SAG_SNITTBREDD,
  U_210_SLUT,
  U_210_START,
  W210_OPPEN,
  X1_KLO_OPPEN,
  X2_KLO_OPPEN,
  X2_SAG_XE,
  x1KloU,
  x2KloU,
  x2BackarFram,
} from './geometri.ts';
import { SYSKON, verktygsdata, verktygslage, type Verktygslage } from './kinematik.ts';
import { bas, dot, kroppMotLada, lada, ladorMots, laggTillPose, provpunkter, sub, svepTacker, tataPunkter, tvarsnittLada, type Enhet, type Kropp, type Svep } from './svep.ts';

/** Så långt innanför bitens rand en provpunkt ska ligga för att räknas som kontakt (mm) [T]. */
export const KONTAKT_INNE = 0.05;
/** En punkt av en hållare räknas som i bortskuret material om den ligger högst så här långt utanför ett svep [T]. */
export const BORTSKURET_TOL = 0.3;
/** Minsta förflyttning mellan två poser i ett svep (mm); raka sträckor slås ihop (svep.ts laggTillPose). */
export const SVEP_STEG = 0.01;
/** Klingan anses ha bytt plan om normalen vridits mer än så (°) eller centrum flyttats längs normalen (mm). */
export const SNITT_VINKEL_TOL = 0.3;
export const SNITT_PLAN_TOL = 0.3;
/** Provpunkternas antal i ett sågsnitts tvärsnitt (ungefär) [T]. */
export const SNITT_PUNKTER = 1500;
/** Underflurens motor och ärfrekvens för "rätt varv" [T]. */
export const UNDERFLUR_MIN_HZ = 10;

interface Ingrepp {
  balk: Balk;
  enhet: Enhet;
  nr: number;
  svep: Svep;
  startX: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  djup: number;
  utanVarv: boolean;
  sett: boolean;
}

interface Snitt {
  R: Vek3;
  N: Vek3;
  /** Otäckta provpunkter i tvärsnittet (balkens ram), platt x, y, z. */
  kvar: number[];
  /** Antal provpunkter när snittet började (färre kvar = klingan har skurit). */
  forsta: number;
  /** Planet skär inte biten (klingan nuddar bara med sin tjocklek): delar aldrig. */
  tomt: boolean;
  utanVarv: boolean;
  sett: boolean;
}

interface Kloldada {
  namn: string;
  lo: Vek3;
  hi: Vek3;
}

export interface Kollision {
  tid: number;
  balk: string | null;
  text: string;
}

interface Varv {
  ok: boolean;
  riktning: number;
  /** Text till kollisionsloggen (räknas bara när den behövs). */
  text: () => string;
}

/** Kroppen i linjens ram → balkens ram (x = b.u − u). */
function tillBalk(b: Balk, k: Kropp): Kropp {
  return { form: k.form, p: [b.u - k.p[0], k.p[1], k.p[2]], a: [-k.a[0], k.a[1], k.a[2]] };
}

/** Minsta värde av d·hörn över lådan [0, L] × [0, B] × [0, H]. */
function minHorn(d: Vek3, L: number, B: number, H: number): number {
  return Math.min(0, d[0] * L) + Math.min(0, d[1] * B) + Math.min(0, d[2] * H);
}

export class Bearbetning implements Anlaggningsdel {
  readonly namn = 'bearbetning';
  /** Verktyget på underflurens motor 2 (65 = fräs Ø16, 66 = laxstjärt; 66 är inaktivt i tools.xml) [T]. */
  underflurVerktyg2 = 65;
  /** Kollisioner som upptäckts (senaste 200). */
  readonly kollisioner: Kollision[] = [];
  private readonly balkar: Balkregister;
  private readonly axlar: Axelpark;
  private readonly spindlar: Spindlar;
  private readonly verktyg: Spindelverktyg;
  private readonly logg: Logg;
  private s210: Station210 | null = null;
  private kring: Kringutrustning | null = null;
  private readonly ingrepp = new Map<string, Ingrepp>();
  private readonly snitt = new Map<string, Snitt>();
  /** Pågående kollisioner (nyckel → sedd denna cykel), så att varje händelse loggas en gång. */
  private readonly pagaende = new Map<string, boolean>();
  private readonly sag: Verktyg;
  private readonly markerare: Verktyg[];
  /** Verktygslägena och deras lådor räknas bara om när en axel eller ett verktygsval ändrats. */
  private cache: { nyckel: number[]; lagen: Verktygslage[]; lador: [Vek3, Vek3][]; hallarLador: [Vek3, Vek3][][] } | null = null;

  constructor(balkar: Balkregister, axlar: Axelpark, spindlar: Spindlar, verktyg: Spindelverktyg, logg: Logg) {
    this.balkar = balkar;
    this.axlar = axlar;
    this.spindlar = spindlar;
    this.verktyg = verktyg;
    this.logg = logg;
    this.sag = verktygsdata(20)!;
    this.markerare = [31, 32, 34].map((nr) => verktygsdata(nr)!);
  }

  /** Koppla 210 (spännarnas lägen) och kringutrustningen (märkenhet, underflurens svängning). */
  koppla(d: { s210?: Station210; kring?: Kringutrustning }): void {
    if (d.s210) this.s210 = d.s210;
    if (d.kring) this.kring = d.kring;
  }

  /** Verktygen som finns i maskinen just nu, i linjens ram. */
  verktygslagen(): Verktygslage[] {
    const ax = (a: AxelNamn): number => this.axlar.pos(a);
    const ut: Verktygslage[] = [verktygslage(this.sag, ax)];
    const nr = this.verktyg.iSpindeln;
    const v = nr === null ? undefined : verktygsdata(nr);
    if (v && v.enhet === 'spindel') {
      ut.push(verktygslage(v, ax));
      const syskon = SYSKON[v.nr] === undefined ? undefined : verktygsdata(SYSKON[v.nr]);
      if (syskon) ut.push(verktygslage(syskon, ax));
    }
    // Underfluren: motor 2:s verktyg är i arbetsläge när motorn är svängd till Bereitstellung (S521), annars
    // skivfräsen 62 på motor 1 [T, s122_underflur.ts motorverwaltung; med CAM:s kinematik når 62:s topp 22,5 mm
    // högre än 65:s spets, så båda kan inte vara uppe samtidigt].
    const v2 = this.kring?.underflurSvang.vid1 ? verktygsdata(this.underflurVerktyg2) : undefined;
    ut.push(verktygslage(v2 ?? verktygsdata(62)!, ax));
    // Markerarna när märkenheten 151 är nere (M301): Zusatzhub uppe (650 mm, box #3) = 31 ovanifrån, Zusatzhub nere
    // = sidopennorna 32 och 34 [T: vilken penna Zusatzhub väljer är inte belagt; med CAM:s kinematik står alla
    // pennspetsar på samma höjd, så sidopennorna skulle annars sitta i balken när 31 märker ovansidan].
    const k = this.kring;
    if (k && k.markenhet.lage <= 0.01) for (const m of this.markerare) if ((m.nr === 31) === k.zusatzhub.lage >= 0.99) ut.push(verktygslage(m, ax));
    return ut;
  }

  private varv(l: Verktygslage): Varv {
    switch (l.enhet) {
      case 'sag': {
        const sag = this.spindlar.sag;
        return { ok: sag.bladvarv >= 0.5 * fixEller('GED_131_Werkzeugdrehzahl', 3280), riktning: Math.sign(sag.f), text: () => `${sag.bladvarv.toFixed(0)} 1/min` };
      }
      case 'spindel': {
        const s3 = this.spindlar.s3;
        const ok = s3.borvarv > 0 && Math.abs(Math.abs(s3.n) - s3.borvarv) <= 20 && Math.abs(s3.n) >= 80;
        return { ok, riktning: Math.sign(s3.n), text: () => `${s3.n.toFixed(0)} 1/min` };
      }
      case 'underflur': {
        const uf = this.spindlar.underflur;
        const motor = l.nr === 62 ? 1 : 2;
        const ok = uf.motor === motor && Math.abs(uf.f) >= UNDERFLUR_MIN_HZ && Math.abs(uf.f - uf.fSoll) <= 1;
        return { ok, riktning: Math.sign(uf.f), text: () => `motor ${uf.motor}, ${uf.f.toFixed(0)} Hz (verktyget sitter på motor ${motor})` };
      }
      case 'markare':
        return { ok: true, riktning: 0, text: () => '' };
    }
  }

  /** verktygslagen() med lådor, från förra cykeln om inget som påverkar dem ändrats. */
  private lagenNu(): { lagen: Verktygslage[]; lador: [Vek3, Vek3][]; hallarLador: [Vek3, Vek3][][] } {
    const a = this.axlar;
    const k = this.kring;
    const nyckel = [
      a.pos('Y1'), a.pos('Z1'), a.pos('C1'), a.pos('A1'), a.pos('Z2'), a.pos('C2'), a.pos('Y3'), a.pos('Z3'),
      this.verktyg.iSpindeln ?? -1, this.underflurVerktyg2, k?.underflurSvang.lage ?? 0, k?.markenhet.lage ?? 1, k?.zusatzhub.lage ?? 1,
    ];
    const c = this.cache;
    if (c && c.nyckel.every((v, i) => v === nyckel[i])) return c;
    const lagen = this.verktygslagen();
    this.cache = { nyckel, lagen, lador: lagen.map((l) => lada(l.kropp)), hallarLador: lagen.map((l) => l.hallare.map((h) => lada(h.kropp))) };
    return this.cache;
  }

  steg(_dtMs: number, nu: number, _io: IoImage, _varld: Varld): void {
    const { lagen, lador, hallarLador } = this.lagenNu();
    const varv = lagen.map((l) => this.varv(l));
    for (const i of this.ingrepp.values()) i.sett = false;
    for (const s of this.snitt.values()) s.sett = false;
    for (const k of this.pagaende.keys()) this.pagaende.set(k, false);
    let sagITra = false;
    let spindelITra = false;

    for (const b of [...this.balkar.iLinjen()]) {
      let plan: Plan[] | null = null;
      const lo: Vek3 = [b.u - b.langd, 0, 0];
      const hi: Vek3 = [b.u, b.bredd, b.hojd];
      for (let i = 0; i < lagen.length; i++) {
        const l = lagen[i];
        if (!ladorMots(lador[i][0], lador[i][1], lo, hi)) continue;
        plan ??= this.balkar.plan(b);
        const k = tillBalk(b, l.kropp);
        if (!this.iTra(b, k, plan)) continue;
        if (l.enhet === 'sag') sagITra ||= varv[i].ok;
        if (l.enhet === 'spindel') spindelITra ||= varv[i].ok;
        this.iIngrepp(b, l, k, varv[i], nu);
        if (l.enhet === 'sag' && this.sagSnitt(b, k, plan, varv[i].ok, nu)) break; // balken delades
      }
      if (!this.balkar.hamta(b.id)) continue;
      // Hållare, aggregathus, fläns och motor i trä.
      for (let i = 0; i < lagen.length; i++) {
        const l = lagen[i];
        l.hallare.forEach((h, j) => {
          if (!ladorMots(hallarLador[i][j][0], hallarLador[i][j][1], lo, hi)) return;
          plan ??= this.balkar.plan(b);
          const k = tillBalk(b, h.kropp);
          if (!this.hallareITra(b, k, plan)) return;
          this.kollision(`${b.id}|${l.nr}|${h.namn}`, b, k.p[0], `${h.namn} i trä (balk ${b.id})`, nu);
        });
      }
    }

    // Ingrepp och snitt som inte berördes denna cykel är slut.
    for (const [nyckel, i] of this.ingrepp) if (!i.sett) this.avsluta(nyckel, i, nu);
    for (const [id, s] of this.snitt) if (!s.sett) this.avslutaSnitt(id, s);
    this.klor(lagen, nu);
    for (const [k, sedd] of this.pagaende) if (!sedd) this.pagaende.delete(k);
    this.spindlar.sag.bearbetar = sagITra;
    this.spindlar.s3.bearbetar = spindelITra;
  }

  /** Kroppen (balkens ram) skär biten minst KONTAKT_INNE mm in (exakt i tvärsnitt, svep.ts kroppMotLada). */
  private iTra(b: Balk, k: Kropp, plan: Plan[]): boolean {
    return kroppMotLada(k, [0, 0, 0], [b.langd, b.bredd, b.hojd], plan, KONTAKT_INNE);
  }

  /**
   * En hållare, ett skaft, ett aggregathus, sågens fläns/motor eller ett pennhus är i trä: kroppen skär biten och
   * någon av dess täta provpunkter ligger i biten utan att bitens egna svep (med varv) redan skurit bort materialet
   * där. Ett skaft i en ficka som redan är fräst räknas alltså inte, men en hållare som är större än fräsen gör det.
   */
  private hallareITra(b: Balk, k: Kropp, plan: Plan[]): boolean {
    if (!this.iTra(b, k, plan)) return false;
    const svep = this.balkar.bit(b).svep.filter((s) => s.varvOk && s.form.typ !== 'penna');
    for (const q of tataPunkter(k)) {
      if (!this.balkar.iBiten(b, q, plan, KONTAKT_INNE)) continue;
      const r = this.balkar.tillRot(b, q);
      if (!svep.some((s) => svepTacker(s, r, BORTSKURET_TOL))) return true;
    }
    return false;
  }

  /** Verktygets djup i balken: längs verktyget (fräs/borr/penna) eller radiellt in i biten (skiva). */
  private djup(b: Balk, k: Kropp): number {
    const L = b.langd;
    const B = b.bredd;
    const H = b.hojd;
    if (k.form.typ === 'skiva') {
      // Riktningen i klingans plan från centrum mot balkens mitt.
      const m: Vek3 = [L / 2 - k.p[0], B / 2 - k.p[1], H / 2 - k.p[2]];
      const s = dot(m, k.a);
      const e0: Vek3 = [m[0] - s * k.a[0], m[1] - s * k.a[1], m[2] - s * k.a[2]];
      const l = Math.hypot(e0[0], e0[1], e0[2]);
      const e: Vek3 = l > 1e-9 ? [e0[0] / l, e0[1] / l, e0[2] / l] : bas(k.a)[0];
      const q: Vek3 = [k.p[0] + e[0] * k.form.radie, k.p[1] + e[1] * k.form.radie, k.p[2] + e[2] * k.form.radie];
      const utstr = Math.abs(e[0]) * L + Math.abs(e[1]) * B + Math.abs(e[2]) * H;
      return Math.max(0, Math.min(utstr, dot(e, q) - minHorn(e, L, B, H)));
    }
    const d: Vek3 = [-k.a[0], -k.a[1], -k.a[2]];
    const utstr = Math.abs(d[0]) * L + Math.abs(d[1]) * B + Math.abs(d[2]) * H;
    return Math.max(0, Math.min(utstr, dot(d, k.p) - minHorn(d, L, B, H)));
  }

  private iIngrepp(b: Balk, l: Verktygslage, k: Kropp, v: Varv, nu: number): void {
    const nyckel = `${b.id}|${l.nr}`;
    let ing = this.ingrepp.get(nyckel);
    const x = k.p[0];
    const y = k.p[1];
    if (!ing) {
      const svep: Svep = { enhet: l.enhet, verktyg: l.nr, form: k.form, poser: [], varvOk: v.ok, riktning: v.riktning, t0: nu, t1: nu, lo: [0, 0, 0], hi: [0, 0, 0] };
      this.balkar.bit(b).svep.push(svep);
      ing = { balk: b, enhet: l.enhet, nr: l.nr, svep, startX: x, minX: x, maxX: x, minY: y, maxY: y, djup: 0, utanVarv: false, sett: true };
      this.ingrepp.set(nyckel, ing);
    }
    ing.sett = true;
    laggTillPose(ing.svep, { form: k.form, p: this.balkar.tillRot(b, k.p), a: this.balkar.riktningTillRot(b, k.a) }, SVEP_STEG);
    ing.svep.t1 = nu;
    ing.minX = Math.min(ing.minX, x);
    ing.maxX = Math.max(ing.maxX, x);
    ing.minY = Math.min(ing.minY, y);
    ing.maxY = Math.max(ing.maxY, y);
    ing.djup = Math.max(ing.djup, this.djup(b, k));
    if (!v.ok) {
      ing.svep.varvOk = false;
      if (!ing.utanVarv) {
        ing.utanVarv = true;
        const vad = l.enhet === 'sag' ? 'sågklingan' : l.enhet === 'underflur' ? `underflurverktyget ${l.nr}` : `verktyget ${l.nr}`;
        this.kollision(`${nyckel}|varv`, b, x, `${vad} i trä utan varvtal (${v.text()}), balk ${b.id}`, nu);
      }
    }
  }

  private avsluta(nyckel: string, ing: Ingrepp, nu: number, delad = false): void {
    this.ingrepp.delete(nyckel);
    if (ing.utanVarv || delad) return;
    const b = ing.balk;
    if (!this.balkar.hamta(b.id)) return;
    const f = ing.svep.form;
    const r = f.typ === 'skiva' || f.typ === 'cylinder' || f.typ === 'laxstjart' ? f.radie : 0;
    const rorelse = ing.maxX - ing.minX >= 1 || ing.maxY - ing.minY >= 1;
    let typ: string;
    let detalj: string;
    if (ing.enhet === 'sag') {
      typ = 'insagning';
      detalj = `djup ${ing.djup.toFixed(1)} mm, C1=${this.axlar.pos('C1').toFixed(1)}° A1=${this.axlar.pos('A1').toFixed(1)}°`;
    } else if (ing.enhet === 'markare') {
      typ = 'markering';
      detalj = `markerare ${ing.nr}, x=${ing.minX.toFixed(1)}…${ing.maxX.toFixed(1)}, y=${ing.minY.toFixed(1)}…${ing.maxY.toFixed(1)}, tryck ${ing.djup.toFixed(1)} mm`;
    } else {
      typ = rorelse ? 'frasning' : 'borrning';
      const varv = ing.enhet === 'spindel' ? `S3 ${this.spindlar.s3.borvarv.toFixed(0)} 1/min` : `underflur motor ${this.spindlar.underflur.motor}`;
      detalj = `y=${ing.minY.toFixed(1)}${rorelse ? `…${ing.maxY.toFixed(1)}` : ''}, x=${ing.minX.toFixed(1)}${rorelse ? `…${ing.maxX.toFixed(1)}` : ''}, djup ${ing.djup.toFixed(1)} mm, verktyg ${ing.nr}, ${varv}`;
    }
    this.balkar.registreraPost(b, { tid: nu, typ, u: ing.startX, detalj }, ing.minX - r, ing.maxX + r);
    const text = typ === 'borrning' ? 'Borrning' : typ === 'frasning' ? 'Fräsning' : typ === 'insagning' ? 'Insågning' : 'Markering';
    this.logg.skriv(nu, 'bearbetning', `${text} i balk ${b.id}: ${detalj}`);
  }

  /**
   * Sågsnittet: stryk tvärsnittets provpunkter som klingan passerat; när inga är kvar delas balken längs
   * klingans mittplan. Returnerar sant om balken delades.
   */
  private sagSnitt(b: Balk, k: Kropp, plan: Plan[], varvOk: boolean, nu: number): boolean {
    const n = k.a;
    const c = k.p;
    let s = this.snitt.get(b.id);
    if (s && (Math.abs(dot(n, s.N)) < Math.cos((SNITT_VINKEL_TOL * Math.PI) / 180) || Math.abs(dot(s.N, sub(c, s.R))) > SNITT_PLAN_TOL)) {
      this.avslutaSnitt(b.id, s);
      s = undefined;
    }
    if (!s) {
      // Ett tidigare pass i samma plan fortsätter där det slutade (balkar.ts taInsagning).
      const kvar = this.balkar.taInsagning(b, c, n, SNITT_VINKEL_TOL, SNITT_PLAN_TOL) ?? this.snittpunkter(b, c, n, plan);
      s = { R: c, N: n, kvar: kvar ?? [], forsta: kvar?.length ?? 0, tomt: kvar === null, utanVarv: false, sett: true };
      this.snitt.set(b.id, s);
    }
    s.sett = true;
    if (!varvOk) s.utanVarv = true;
    if (s.utanVarv || s.tomt) return false;
    if (k.form.typ !== 'skiva') return false;
    const r2 = k.form.radie * k.form.radie;
    const kvar: number[] = [];
    for (let i = 0; i < s.kvar.length; i += 3) {
      const dx = s.kvar[i] - c[0];
      const dy = s.kvar[i + 1] - c[1];
      const dz = s.kvar[i + 2] - c[2];
      if (dx * dx + dy * dy + dz * dz > r2) kvar.push(s.kvar[i], s.kvar[i + 1], s.kvar[i + 2]);
    }
    s.kvar = kvar;
    if (kvar.length > 0) return false;
    // Genomsågat: avsluta balkens övriga ingrepp (posterna hamnar på rätt bit), dela.
    for (const [nyckel, ing] of [...this.ingrepp]) if (ing.balk === b) this.avsluta(nyckel, ing, nu, ing.enhet === 'sag');
    this.snitt.delete(b.id);
    const detalj = `genomsågning, C1=${this.axlar.pos('C1').toFixed(1)}° A1=${this.axlar.pos('A1').toFixed(1)}°`;
    this.balkar.delaPlan(b, s.R, s.N, SAG_SNITTBREDD, nu, detalj, this.axlar.pos('X1'), this.axlar.pos('X2'));
    this.balkar.uppdateraPlatser();
    return true;
  }

  /**
   * Snittet är slut utan att balken delades (klingan lämnade balken eller bytte plan): har klingan skurit något sparas
   * det som insågning med de oskurna punkterna (balkar.ts registreraInsagning), så att ett senare snitt kan skilja
   * materialet bakom det.
   */
  private avslutaSnitt(id: string, s: Snitt): void {
    this.snitt.delete(id);
    const b = this.balkar.hamta(id);
    if (!b || s.tomt || s.utanVarv || s.kvar.length === 0 || s.kvar.length >= s.forsta) return;
    this.balkar.registreraInsagning(b, s.R, s.N, SAG_SNITTBREDD, s.kvar);
  }

  /**
   * Provpunkter i tvärsnittet planet (genom c, normal n) ∩ biten, i balkens ram: ett rutnät med ungefär
   * SNITT_PUNKTER punkter i polygonen, hörnen och tätare punkter längs kanterna (≤ 2 mm). null = planet skär
   * inte biten.
   */
  private snittpunkter(b: Balk, c: Vek3, n: Vek3, plan: Plan[]): number[] | null {
    const L = b.langd;
    const B = b.bredd;
    const H = b.hojd;
    let poly: Vek3[] = [];
    for (const forsk of [0, SAG_SNITTBREDD * 0.49, -SAG_SNITTBREDD * 0.49]) {
      const o: Vek3 = [c[0] + n[0] * forsk, c[1] + n[1] * forsk, c[2] + n[2] * forsk];
      poly = tvarsnitt(o, n, L, B, H);
      if (poly.length >= 3) break;
    }
    if (poly.length < 3) return null;
    const [e1, e2] = bas(n);
    const o = poly[0];
    const p2 = poly.map((p) => [dot(sub(p, o), e1), dot(sub(p, o), e2)] as [number, number]);
    let area = 0;
    for (let i = 0; i < p2.length; i++) {
      const [ax, ay] = p2[i];
      const [bx, by] = p2[(i + 1) % p2.length];
      area += ax * by - bx * ay;
    }
    const tecken = Math.sign(area) || 1;
    area = Math.abs(area) / 2;
    const h = Math.max(2, Math.sqrt(area / SNITT_PUNKTER));
    const inne = (u: number, v: number): boolean => {
      for (let i = 0; i < p2.length; i++) {
        const [ax, ay] = p2[i];
        const [bx, by] = p2[(i + 1) % p2.length];
        if (tecken * ((bx - ax) * (v - ay) - (by - ay) * (u - ax)) < -1e-9) return false;
      }
      return true;
    };
    const ut: number[] = [];
    const lagg = (u: number, v: number): void => {
      const q: Vek3 = [o[0] + e1[0] * u + e2[0] * v, o[1] + e1[1] * u + e2[1] * v, o[2] + e1[2] * u + e2[2] * v];
      // Bara punkter som ligger i biten (sågade ändar och längdsnitt).
      for (const p of plan) if (dot(p.N, sub(q, p.R)) > 0.01) return;
      ut.push(q[0], q[1], q[2]);
    };
    const us = p2.map((p) => p[0]);
    const vs = p2.map((p) => p[1]);
    for (let u = Math.min(...us) + h / 2; u < Math.max(...us); u += h) for (let v = Math.min(...vs) + h / 2; v < Math.max(...vs); v += h) if (inne(u, v)) lagg(u, v);
    for (let i = 0; i < p2.length; i++) {
      const [ax, ay] = p2[i];
      const [bx, by] = p2[(i + 1) % p2.length];
      const l = Math.hypot(bx - ax, by - ay);
      const m = Math.min(400, Math.max(1, Math.ceil(l / 2)));
      for (let j = 0; j < m; j++) lagg(ax + ((bx - ax) * j) / m, ay + ((by - ay) * j) / m);
    }
    return ut.length > 0 ? ut : null;
  }

  // ── Klorna ─────────────────────────────────────────────────────────────────────

  /**
   * X1/X2-klorna och 210 som lådor i linjens ram [T: backarnas tjocklek KLO_TJOCKLEK, höjd = den hållna balkens
   * höjd högst KLO_HOJD; den fasta backen mot nollkanten och den rörliga vid balkens bredd medan griparen håller en
   * balk; öppen gripare bara den rörliga backen i öppet läge. Skäl: WuPWorks kör underfluren 62 med X2 öppen på 430
   * (09 §8 regel 3) och PLC-box #21 tillåter underfluren vid X2 > 428 oavsett Y3/Z3, medan 62 (CAM: s = 947,9)
   * ligger inom X2-klons s 904,4 … 1154,4 – en fast back nere vid bädden skulle träffas av varje genomgående spår].
   */
  kloldador(): Kloldada[] {
    const ut: Kloldada[] = [];
    const t = KLO_TJOCKLEK;
    const gripare = (namn: 'X1' | 'X2', u: [number, number], oppen: number): void => {
      const b = this.balkar.varld.balkar.find((x) => x.hallsAv.includes(namn));
      const w = b ? b.bredd : oppen;
      const h = Math.min(b ? b.hojd : KLO_HOJD, KLO_HOJD);
      if (b) ut.push({ namn: `${namn}-klons fasta back`, lo: [u[0], -t, 0], hi: [u[1], 0, h] });
      ut.push({ namn: `${namn}-klons rörliga back`, lo: [u[0], w, 0], hi: [u[1], w + t, h] });
    };
    gripare('X1', x1KloU(this.axlar.pos('X1')), X1_KLO_OPPEN);
    const [x2a, x2b] = x2KloU(this.axlar.pos('X2'));
    gripare('X2', [x2a + x2BackarFram(), x2b], X2_KLO_OPPEN);
    if (this.s210) {
      const w = this.s210.horisontal.pos;
      const hv = this.s210.vertikal.pos;
      const nk = this.s210.nullkant.lage >= 0.99 ? 0 : -NULLKANT_SLAG;
      ut.push({ namn: '210 horisontalspännaren', lo: [U_210_START, w, 0], hi: [U_210_SLUT, w + t, KLO_HOJD] });
      ut.push({ namn: '210 nollkanten', lo: [U_210_START, nk - t, 0], hi: [U_210_SLUT, nk, KLO_HOJD] });
      ut.push({ namn: '210 vertikalspännaren', lo: [U_210_START, 0, hv], hi: [U_210_SLUT, Math.min(w, W210_OPPEN), hv + t] });
    }
    return ut;
  }

  private klor(lagen: Verktygslage[], nu: number): void {
    const lador = this.kloldador();
    // Underfluren når inte X2-klon när X2 står bortom X2_SAG_XE (428): PLC-box #21 tillåter underfluren där oavsett Y3/Z3
    // och larmar (64) bara vid X2 ≤ 428, och WuPWorks kör 62/65 med X2 öppen på 430 (09 §8 regel 3, t5FrRaum_Sp3 N0022)
    // [V]. Tvillingens klo-geometri (x2KloU: U_SPINDEL + 315, 250 mm lång) och underflurens läge längs balken är [T] och
    // överlappar där ≈ 28 mm, så skivan 62 "träffade" den öppna rörliga backen vid varje drag ut mot framsidan
    // [V: Appelkvist #19/#20, Hallén Brolin #27/#28, Rahawi #22/#23: "verktyg 62 mot X2-klons rörliga back" med X2 = 430].
    const x2Fri = this.axlar.pos('X2') > X2_SAG_XE;
    for (const l of lagen) {
      for (const [namn, k] of [[`verktyg ${l.nr}`, l.kropp] as const, ...l.hallare.map((h) => [h.namn, h.kropp] as const)]) {
        const [lo, hi] = lada(k);
        for (const kl of lador) {
          if (l.enhet === 'underflur' && x2Fri && kl.namn.startsWith('X2')) continue;
          if (!ladorMots(lo, hi, kl.lo, kl.hi)) continue;
          const traff = provpunkter(k).some((q) => q[0] > kl.lo[0] && q[0] < kl.hi[0] && q[1] > kl.lo[1] && q[1] < kl.hi[1] && q[2] > kl.lo[2] && q[2] < kl.hi[2]);
          if (!traff) continue;
          const b = this.balkar.iLinjen().find((x) => x.u - x.langd <= kl.hi[0] && x.u >= kl.lo[0]) ?? null;
          this.kollision(`klo|${namn}|${kl.namn}`, b, b ? b.u - k.p[0] : 0, `${namn} mot ${kl.namn}`, nu);
        }
      }
    }
  }

  private kollision(nyckel: string, b: Balk | null, x: number, text: string, nu: number): void {
    const fanns = this.pagaende.has(nyckel);
    this.pagaende.set(nyckel, true);
    if (fanns) return;
    this.kollisioner.push({ tid: nu, balk: b?.id ?? null, text });
    if (this.kollisioner.length > 200) this.kollisioner.shift();
    if (b) this.balkar.registreraPost(b, { tid: nu, typ: 'kollision', u: x, detalj: text }, x, x);
    this.logg.skriv(nu, 'bearbetning', `Kollision: ${text}`);
  }
}

/** Planet (genom o, normal n) ∩ lådan [0, L] × [0, B] × [0, H] som konvex polygon (hörnen i ordning). */
export function tvarsnitt(o: Vek3, n: Vek3, L: number, B: number, H: number): Vek3[] {
  return tvarsnittLada(o, n, [0, 0, 0], [L, B, H]);
}
