/**
 * Validering av delar mot maskinens gränser och mot vad planeraren kan köra.
 *
 * Gränser (parametrar, src/model/parametrar.ts och maskindata.ts):
 *  - MIN_BALKBREDD_JOBB / MIN_BALKHOJD_JOBB / MAX_BALKBREDD / MAX_BALKHOJD / MAX_BALKLANGD
 *    (00-maskinen §6, 06 §13.2 punkt 2, 07 §7.1 punkt 9). Bredd = maskinens Y (by = BTL HEIGHT),
 *    höjd = maskinens Z (hz = BTL WIDTH) enligt 07 §3.4, i den orientering delen läggs.
 *  - Korta delar avvisas inte: Weinmann kapar dem med X1 ensam (t5Sg_3 GREIFERART 1) och låter dem ligga
 *    i maskinen ("Teil liegt in der Maschine", t5Bauteil_Abtransport_3 N0219 ff.) – planeraren (plan.ts).
 *
 * Kedjan (fas 2): Bearbetning → processgeometri() (src/job/processer/) → komponenter → camKomponent()
 * (src/job/cam/) → banor. Ger kedjan fel faller vi tillbaka på fas 1-byggarna (cam/banor.ts banaFor) när fas 1
 * kan köra bearbetningen: kap 1/2-010 med C/A, borrning 040 ovanifrån, urtag 030/034 som förenklad
 * fickfräsning ovanifrån, märkning 060 ovanifrån. Orsaken när ingen av dem kan kommer från kedjan.
 *
 * Orientering och vändning (WuPWorks.ini [WBZ] MaxAnzahlUmkanten=1, BewertungOhneUmkantenBevorzugen=1,
 * 06 §3.5): orienteringen före inmatningen och högst en vändning mitt i delen (Umkanten, t5Uk_3) väljs så att
 * flest bearbetningar kan köras; vid lika vinner färre vändningar och lägre kvartsvarv.
 *
 * Kilpar (kilpar.ts, KILPAR = 1): en ren kil som ryms två gånger i ämnet får kil B:s snitt innan delen byggs, så att
 * ämnet ger två kilar.
 */

import { allaParametrar, definieraParameter, param, type Parameter } from '../model/parametrar.ts';
import type { BtlDel, BtlFil } from './btl.ts';
import { byggDel, maskinmatt, type Bearbetning, type Del, type Orientering } from './del.ts';
import { arKilparSnitt, harKilpar, medKilpar } from './kilpar.ts';
import { borrFor, frasFor } from './maskindata.ts';
import { processgeometri, xUtstrackning } from './processer/index.ts';
import { konvexVolym, neg } from './processer/vektor.ts';
import { camKomponent } from './cam/index.ts';
import { banaFor, type Bana } from './cam/banor.ts';

definieraParameter({
  namn: 'PLAN_KEDJA',
  varde: 1,
  enhet: '0/1',
  kalla: 'Eget beslut [T]: reserv om kedjan (processgeometri → CAM) ger fel bana',
  text: '1 = bearbetningarna planeras med kedjan (processgeometri → CAM) och fas 1-byggarna som reserv; 0 = bara fas 1-byggarna',
});
definieraParameter({
  namn: 'VINKELAGGREGAT_106_MIN_DELLANGD',
  varde: 450,
  enhet: 'mm',
  kalla: '09 §7 (korpus 704 MPR): ingen 106 på någon del < 450 mm; t5FrTah: 210 stängd, X2 spänner inte med',
  text: 'Vinkelaggregatet 106 används inte på delar kortare än så',
});
definieraParameter({
  namn: 'UNDERFLUR_MIN_DELLANGD',
  varde: 744,
  enhet: 'mm',
  kalla: '09 §8 (korpus): underflur aldrig på delar < 744 mm (65) eller < 772 mm (62); bara med X1 och X2 på 430',
  text: 'Underfluren (62/65/66) används inte på delar kortare än så',
});
definieraParameter({
  namn: 'MAX_VANDNINGAR',
  varde: 1,
  enhet: 'st',
  kalla: 'WuPWorks.ini [WBZ] MaxAnzahlUmkanten=1 / MaxAnzahlUmkantenRohteil=1 (06 §3.5) [T]',
  text: 'Högst så många vändningar (Umkanten, t5Uk_3) mitt i en del och i ett råämne (0 = aldrig)',
});

export interface Delvalidering {
  delId: string;
  namn: string;
  ok: boolean;
  fel: string[];
  varningar: string[];
  /** Bearbetningar som planeras (id). */
  stodda: string[];
  /** Bearbetningar som hoppas över (id → orsak). */
  ejStodda: Record<string, string>;
}

export interface Jobbvalidering {
  ok: boolean;
  delar: Delvalidering[];
  /** Meddelanden från BTL-läsningen. */
  fil: string[];
}

const fmt = (v: number): string => (Math.round(v * 10) / 10).toString().replace('.', ',');

/** Ryms tvärsnittet i orienteringen? null = ja, annars felet i klartext. */
export function tvarsnittsfel(bredd: number, hojd: number): string | null {
  const minB = param('MIN_BALKBREDD_JOBB');
  const minH = param('MIN_BALKHOJD_JOBB');
  const maxB = param('MAX_BALKBREDD');
  const maxH = param('MAX_BALKHOJD');
  const f: string[] = [];
  if (!(bredd >= minB)) f.push(`bredden ${fmt(bredd)} mm är under minsta ${fmt(minB)} mm (MIN_BALKBREDD_JOBB)`);
  if (!(bredd <= maxB)) f.push(`bredden ${fmt(bredd)} mm är över största ${fmt(maxB)} mm (MAX_BALKBREDD)`);
  if (!(hojd >= minH)) f.push(`höjden ${fmt(hojd)} mm är under minsta ${fmt(minH)} mm (MIN_BALKHOJD_JOBB)`);
  if (!(hojd <= maxH)) f.push(`höjden ${fmt(hojd)} mm är över största ${fmt(maxH)} mm (MAX_BALKHOJD)`);
  return f.length ? f.join(', ') : null;
}

/** Banorna för en bearbetning ur kedjan eller fas 1-byggarna, eller orsaken till att ingen kan köra den. */
export type Kedjeresultat =
  | {
      ok: true;
      banor: Bana[];
      kalla: 'kedja' | 'fas1';
      anm: string[];
      /** Avverkningens utsträckning längs delen (processer/index.ts xUtstrackning), när kedjan gav banorna. */
      x?: { xMin: number; xMax: number };
      /**
       * CAM:s flaggor för en ofullständig bearbetning (Bana.ofullstandig: kapat djup eller överhoppad bana – som
       * WuPWorks, 09 §1.2), som text. Visas som varning, inte fel. Överhoppade banor (inga instruktioner) är redan bortplockade.
       */
      ofullstandig: string[];
      /**
       * Bearbetningen skär igenom hela delen tvärs (ett snitt utan `inom` i processgeometrin, t.ex. ett urtag i
       * delens ände): den skiljer delen från råämnet och görs som ett kap (WuPWorks KP[90] trenn 1/2/11).
       */
      avskiljande?: boolean;
    }
  | { ok: false; orsak: string };

/** CAM:s flagga på en bana (cam/banor.ts Ofullstandig) som text för varningen. */
function ofullstandigText(b: Bana): string | null {
  const f = b.ofullstandig;
  if (!f) return null;
  return f.typ === 'kapat' ? `djupet kapat från ${fmt(f.fran)} till ${fmt(f.till)} mm: ${f.text}` : f.typ === 'delvis' ? `delvis: ${f.text}` : `överhoppad: ${f.text}`;
}

/**
 * WuPWorks strategiregler som gäller banorna oavsett CAM (09 §7–§8): ingen 106 på delar < 450 mm, ingen underflur
 * på delar < 744 mm. null = banorna får användas.
 */
function strategifel(banor: Bana[], del: Del): string | null {
  if (del.langd < param('VINKELAGGREGAT_106_MIN_DELLANGD') && banor.some((b) => b.verktyg.nr === 106)) {
    return `vinkelaggregatet 106 används inte på delar kortare än ${fmt(param('VINKELAGGREGAT_106_MIN_DELLANGD'))} mm (09 §7, WuPWorks korpus)`;
  }
  if (del.langd < param('UNDERFLUR_MIN_DELLANGD') && banor.some((b) => b.linje === 'underflur')) {
    return `underfluren används inte på delar kortare än ${fmt(param('UNDERFLUR_MIN_DELLANGD'))} mm (09 §8, WuPWorks korpus)`;
  }
  return null;
}

/**
 * Bearbetning → banor: processgeometri() (agent A) → komponenter → camKomponent() (agent B). Ger kedjan fel
 * används fas 1-byggaren (banaFor) om stodIFas1 godtar bearbetningen. Orsaken kommer från kedjan, med fas 1:s
 * orsak i parentes.
 */
export function kedja(b: Bearbetning, del: Del): Kedjeresultat {
  // Kedjan körs för samma bearbetning många gånger (orienteringsval, vändning, validering, plan, omplanering):
  // resultatet sparas per bearbetning och del så länge parametrarna som styr den är oförändrade.
  const nyckel = `${param('PLAN_KEDJA')}|${param('VINKELAGGREGAT_106_MIN_DELLANGD')}|${param('UNDERFLUR_MIN_DELLANGD')}|${efterSlutkapParameter()?.varde ?? '-'}`;
  const sparat = KEDJA_SPARAD.get(b);
  if (sparat && sparat.del === del && sparat.nyckel === nyckel) return sparat.r;
  const r = kedjaBerakna(b, del);
  KEDJA_SPARAD.set(b, { del, nyckel, r });
  return r;
}

const KEDJA_SPARAD = new WeakMap<Bearbetning, { del: Del; nyckel: string; r: Kedjeresultat }>();

/** CAM:s parameter SKIVA_BAKANDE_EFTER_SLUTKAP (cam/skiva.ts), om den finns (registrets objekt, hämtat en gång). */
let efterSlutkapParam: Parameter | undefined;
function efterSlutkapParameter(): Parameter | undefined {
  efterSlutkapParam ??= allaParametrar().find((p) => p.namn === 'SKIVA_BAKANDE_EFTER_SLUTKAP');
  return efterSlutkapParam;
}

/**
 * Kedjan utan CAM:s strategi "efter slutkapet" (SKIVA_BAKANDE_EFTER_SLUTKAP = 0): planerarens reserv när X2 inte når
 * delens bakände efter slutkapet (kort del, plan.ts). null = parametern är redan av (eller saknas) – samma som kedja().
 * Resultatet sparas inte (parametern ändras bara under anropet).
 */
export function kedjaUtanEfterSlutkap(b: Bearbetning, del: Del): Kedjeresultat | null {
  const p = efterSlutkapParameter();
  if (!p || p.varde < 1) return null;
  const varde = p.varde;
  p.varde = 0;
  try {
    return kedjaBerakna(b, del);
  } finally {
    p.varde = varde;
  }
}

function kedjaBerakna(b: Bearbetning, del: Del): Kedjeresultat {
  if (!b.utfor) return { ok: false, orsak: 'PROCESS: NO i BTL-filen – ska inte tillverkas' };
  let orsak = 'kedjan är avstängd (PLAN_KEDJA = 0)';
  /** Processgeometrin tolkade bearbetningen (CAM kan ändå ha avvisat den). */
  let tolkad = false;
  if (param('PLAN_KEDJA') === 1) {
    try {
      const pg = processgeometri(b, del);
      if ('fel' in pg) orsak = pg.fel;
      else {
        tolkad = true;
        const banor: Bana[] = [];
        const ofullstandig: string[] = [];
        let fel: string | null = null;
        for (const k of pg.komponenter) {
          const r = camKomponent(k, del, { slutkap: b.typ === 'kap' && b.grupp === 1 });
          if (!r.ok) {
            fel = r.orsak;
            break;
          }
          for (const bana of r.banor) {
            const t = ofullstandigText(bana);
            if (t) ofullstandig.push(t);
            // En överhoppad bana har inga instruktioner (cam/bygg.ts): den planeras inte, flaggan blir varning.
            if (bana.ofullstandig?.typ !== 'overhoppad') banor.push(bana);
          }
        }
        if (fel === null && banor.length) fel = strategifel(banor, del);
        const avskiljande = pg.komponenter.some((k) => k.typ === 'snitt' && !k.inom && Math.abs(k.plan.N[0]) >= 0.1);
        if (fel === null && banor.length) return { ok: true, banor, kalla: 'kedja', anm: pg.anm, x: xUtstrackning(pg, del) ?? undefined, ofullstandig, avskiljande };
        // Allt överhoppat: bearbetningen görs inte (varning i valideringen, som WuPWorks utelämnar den, 09 §1.2).
        if (fel === null && ofullstandig.length) fel = `${b.nyckel}: ${ofullstandig.join('; ')}`;
        orsak = fel ?? `${b.nyckel}: processgeometrin gav inga komponenter`;
      }
    } catch (e) {
      orsak = `${b.nyckel}: ${(e as Error).message}`;
    }
  }
  // Ett urtag som processgeometrin tolkade men CAM avvisade (nåbarhet, aggregat i resten …) görs inte med fas 1:s
  // förenklade raka ficka ovanifrån: den bortser från orsaken och från geometrin (KLYKA-TEST-2 #0 4-030-2 från änden:
  // 104 ovanifrån på fel höjd, 63 700 mm³ överskär, korpus 2026-11-30) [B4:s förslag].
  if (b.geometri) return { ok: false, orsak: `${orsak} (WUP-geometri: ingen förenklad reserv)` };
  if (tolkad && (b.typ === 'urtag' || b.typ === 'sateurtag')) return { ok: false, orsak: `${orsak} (fas 1 används inte: processgeometrin tolkade urtaget)` };
  const fas1 = stodIFas1(b, del);
  if (fas1 !== null) return { ok: false, orsak: `${orsak} (fas 1: ${fas1})` };
  try {
    return { ok: true, banor: [banaFor(b, del)], kalla: 'fas1', anm: [], ofullstandig: [], avskiljande: b.typ === 'kap' };
  } catch (e) {
    return { ok: false, orsak: `${orsak} (fas 1: ${(e as Error).message})` };
  }
}

/** Kan planeraren köra bearbetningen (kedjan eller fas 1)? null = ja, annars orsaken. */
export function kanKoras(b: Bearbetning, del: Del): string | null {
  const r = kedja(b, del);
  return r.ok ? null : r.orsak;
}

function kilparFel(b: Bearbetning, del: Del): string | null {
  const r = kedja(b, del);
  if (!r.ok) return r.orsak;
  if (r.banor.some((bana) => bana.efterSlutkap)) return 'snittet måste göras före slutkapet medan kilen sitter fast';
  return r.ofullstandig.length ? r.ofullstandig.join(', ') : null;
}

/** Poäng för orienteringsvalet: 2 för en fullständig bearbetning, 1 för en ofullständig (kapat djup), 0 annars. */
function poangFor(b: Bearbetning, del: Del): number {
  const r = kedja(b, del);
  return r.ok ? (r.ofullstandig.length ? 1 : 2) : 0;
}

/**
 * Kan fas 1 köra bearbetningen? null = ja, annars orsaken.
 * Regel per typ med källa i kommentaren.
 */
export function stodIFas1(b: Bearbetning, del: Del): string | null {
  if (!b.utfor) return 'PROCESS: NO i BTL-filen – ska inte tillverkas';
  switch (b.typ) {
    case 'kap': {
      // Sågen med vektoraggregat: A 0…90° (02 §8.4, fel 7 utanför −1…92°), C ±815° (04 §5.1).
      if (!b.kap) return 'kapet kunde inte tolkas';
      if (Math.abs(b.kap.N[0]) < 1e-6) return 'kapplanet är parallellt med balken (längdsnitt) – inget kap';
      return null;
    }
    case 'borrning': {
      const h = b.borr;
      if (!h) return 'borrningen kunde inte tolkas';
      if (h.iAndyta) return 'borrning i ändytan (spri 5/6, PAF 5/6) stöds inte i fas 1';
      if (b.maskinsida !== 'upp') return `borrning från ${b.maskinsida}sidan (spri ${b.spri}) stöds inte i fas 1 – bara ovanifrån`;
      if (!h.vinkelratt) return `sned borrning (P07 = ${fmt(Number(b.p.P07))}°) stöds inte i fas 1 – bara vinkelrätt (P07 = 90)`;
      const v = borrFor(h.diameter);
      if (!v) return `inget borr Ø${fmt(h.diameter)} i verktygslistan (tools.xml: Ø8, Ø12, Ø16, Ø20)`;
      const djup = Math.min(h.djup, del.hojd);
      if (djup > v.skarlangd) return `djupet ${fmt(djup)} mm är större än borrets skärlängd ${v.skarlangd} mm (verktyg ${v.nr})`;
      return null;
    }
    case 'urtag':
    case 'sateurtag': {
      const f = b.ficka;
      if (!f) return 'urtaget kunde inte tolkas';
      if (b.anm.length) return b.anm.join('; ');
      if (b.maskinsida !== 'upp') return `urtag från ${b.maskinsida}sidan (spri ${b.spri}) stöds inte i fas 1 – bara ovanifrån`;
      // P03 = förskjutning från referenssidan (BTLSPEC "Displacement to the reference side"): fickan börjar P03 mm under
      // ytan. Fas 1-fickan fräser från ytan och skulle ta bort virket ovanför (KLYKA-TEST-2 4-030-2 P03 41: överskär) [V].
      if (Math.abs(Number(b.p.P03 ?? 0)) > 0.01) return `urtag med förskjutning P03 = ${fmt(Number(b.p.P03))} mm från ytan stöds inte i fas 1 – fas 1 fräser från ytan`;
      const minsta = Math.min(f.x1 - f.x0, f.oppenY0 && f.oppenY1 ? Number.POSITIVE_INFINITY : f.y1 - f.y0);
      const v = frasFor(minsta);
      if (!v) return `urtaget (${fmt(minsta)} mm) är smalare än minsta fräs i verktygslistan`;
      if (f.djup >= del.hojd) return `djupet ${fmt(f.djup)} mm går genom hela höjden ${fmt(del.hojd)} mm`;
      if (f.djup > v.skarlangd) return `djupet ${fmt(f.djup)} mm är större än fräsens skärlängd ${v.skarlangd} mm`;
      return null;
    }
    case 'markning':
      if (b.maskinsida !== 'upp') return `märkning från ${b.maskinsida}sidan stöds inte i fas 1 – bara ovanifrån (markerare 31)`;
      if (b.anm.some((a) => a.includes('P06 = 180'))) return 'horisontell märklinje (P06 = 180) stöds inte i fas 1';
      return null;
    default:
      return `${b.nyckel} ${b.namn} stöds inte i fas 1`;
  }
}

// ── Orientering och vändning ──────────────────────────────────────────────────

/**
 * Vändning mitt i delen (Umkanten, t5Uk_3 "Keine Wendestation vorhanden" N0305 ff.): balken läggs ned framför
 * maskinen, operatören vänder den vid 618 och den mäts in igen. Bearbetningarna i `efter` görs i
 * orienteringen efter vändningen (med `del`, byggd i den orienteringen), resten före.
 */
export interface Vandning {
  /** Orienteringen efter vändningen. */
  orientering: Orientering;
  /** Vändningen i grader om längdaxeln (KP[79] UK_W, TXT32271 "Bitte den Balken um … Grad umkanten"). */
  vinkel: number;
  /** Delen byggd i orienteringen efter vändningen (samma id och bearbetnings-id). */
  del: Del;
  /** Bearbetningar (id) som görs efter vändningen. Slutkapen görs alltid efter. */
  efter: string[];
}

const VANDNINGAR = new WeakMap<Del, Vandning>();

/** Vändningen som valts för delen (valideraFil/valjOrienteringOchVandning), om någon. */
export function vandningFor(del: Del): Vandning | undefined {
  return VANDNINGAR.get(del);
}

/** Ange vändning för en del (tester, jobb som anger den). */
export function sattVandning(del: Del, v: Vandning | undefined): void {
  if (v) VANDNINGAR.set(del, v);
  else VANDNINGAR.delete(del);
}

/**
 * Slutkap: separerar delen och kan därför inte göras före en vändning (t5Uk_3 före trennschnitt). 1-010/1-011, och
 * med `del` även andra bearbetningar i delens ände som kedjan säger skär igenom hela delen (urtag 1-030 m.fl.).
 */
export function arSlutsnitt(b: Bearbetning, del?: Del): boolean {
  if (b.grupp !== 1) return false;
  if (b.process === 10 || b.process === 11) return true;
  if (!del) return false;
  const r = kedja(b, del);
  return r.ok && r.avskiljande === true;
}

/** Orienteringar där tvärsnittet ryms. */
function orienteringarSomRyms(b: BtlDel): Orientering[] {
  return ([0, 1, 2, 3] as Orientering[]).filter((o) => {
    const { bredd, hojd } = maskinmatt(b.hojd, b.bredd, o);
    return tvarsnittsfel(bredd, hojd) === null;
  });
}

/**
 * Välj orientering före inmatningen och högst MAX_VANDNINGAR (här 1) vändning mitt i delen. Tvärsnittet ska rymmas
 * i varje orientering som används; poängen är antalet bearbetningar som kan köras (kedjan eller fas 1). En
 * vändning väljs bara om den ger fler bearbetningar än bästa orientering utan vändning
 * (BewertungOhneUmkantenBevorzugen=1); vid lika vinner lägst kvartsvarv (0 = WuPWorks normalläge, 07 §5.4).
 * t5Uk_3 N0230–N0237 kräver bredd och höjd ≥ 50 mm bara för den automatiska vändstationen (P7[11] = 1), som
 * maskinen saknar; operatörens vändning vid 618 har ingen sådan gräns.
 */
export function valjOrienteringOchVandning(b: BtlDel, id: string, tvingad?: Orientering): { del: Del; vand?: Vandning } {
  const ryms = orienteringarSomRyms(b);
  const kandidater = tvingad === undefined ? ryms : [tvingad];
  if (!kandidater.length) return { del: byggDel(b, 0, id) };
  const delar = new Map<Orientering, Del>();
  /** Poäng per bearbetning och orientering (2 fullständig, 1 ofullständig, poangFor). */
  const poangAv = new Map<Orientering, Map<string, number>>();
  const stodda = new Map<Orientering, Set<string>>();
  for (const o of new Set([...kandidater, ...ryms])) {
    const d = byggDel(b, o, id);
    delar.set(o, d);
    const p = new Map(d.bearbetningar.map((x) => [x.id, poangFor(x, d)] as [string, number]));
    poangAv.set(o, p);
    stodda.set(o, new Set([...p].filter(([, v]) => v > 0).map(([k]) => k)));
  }
  const summa = (o: Orientering, ids: Iterable<string>): number => [...ids].reduce((s, x) => s + (poangAv.get(o)!.get(x) ?? 0), 0);
  let bast = kandidater[0];
  for (const o of kandidater) if (summa(o, stodda.get(o)!) > summa(bast, stodda.get(bast)!)) bast = o;
  const ut: { del: Del; vand?: Vandning } = { del: delar.get(bast)! };
  if (param('MAX_VANDNINGAR') < 1) return ut;
  // En vändning: o1 före (allt som går utom slutkapen), o2 efter (det o1 inte gör, plus slutkapen).
  let poang = summa(bast, stodda.get(bast)!);
  for (const o1 of kandidater) {
    for (const o2 of ryms) {
      if (o1 === o2) continue;
      const d1 = delar.get(o1)!;
      // Före vändningen det o1 gör minst lika bra som o2 (utom slutkapen); resten efter.
      const fore = new Set(
        d1.bearbetningar
          .filter((x) => stodda.get(o1)!.has(x.id) && !arSlutsnitt(x, d1) && (poangAv.get(o1)!.get(x.id) ?? 0) >= (poangAv.get(o2)!.get(x.id) ?? 0))
          .map((x) => x.id),
      );
      const startsnitt = (x: Bearbetning): boolean => x.grupp === 2 && (x.process === 10 || x.process === 11);
      for (const x of d1.bearbetningar) if (startsnitt(x) && stodda.get(o1)!.has(x.id)) fore.add(x.id);
      // Startkapen görs före vändningen (ommätningen efter den mäter mot den kapade framkanten, t5Uk_3 N0082).
      const efter = delar
        .get(o2)!
        .bearbetningar.filter((x) => stodda.get(o2)!.has(x.id) && !fore.has(x.id) && !(x.grupp === 2 && (x.process === 10 || x.process === 11)))
        .map((x) => x.id);
      // Vändningen måste ge något som o1 inte kan, eller göra fullständigt det o1 bara gör ofullständigt.
      if (!efter.some((x) => (poangAv.get(o2)!.get(x) ?? 0) > (poangAv.get(o1)!.get(x) ?? 0))) continue;
      const totalt = summa(o1, fore) + summa(o2, efter);
      if (totalt > poang) {
        poang = totalt;
        ut.del = d1;
        ut.vand = { orientering: o2, vinkel: ((o2 - o1 + 4) % 4) * 90, del: delar.get(o2)!, efter };
      }
    }
  }
  return ut;
}

/**
 * Välj orientering (utan vändning mitt i delen): tvärsnittet ska rymmas; bland dem som ryms vinner den med flest
 * bearbetningar som kan köras; vid lika vinner lägst kvartsvarv (0 = WuPWorks normalläge, 07 §5.4).
 * `tvingad` används när jobbet anger orienteringen.
 */
export function valjOrientering(b: BtlDel, tvingad?: Orientering): Orientering {
  if (tvingad !== undefined) return tvingad;
  let bast: Orientering = 0;
  let bastPoang = -1;
  for (const o of orienteringarSomRyms(b)) {
    const d = byggDel(b, o, 'prov');
    const poang = d.bearbetningar.reduce((sum, x) => sum + poangFor(x, d), 0);
    if (poang > bastPoang) {
      bast = o;
      bastPoang = poang;
    }
  }
  return bast;
}

/** Obundna plana kap lämnar ett konvext stycke. Kontrollera att deras kvarvarande sidor möts i ämnet. */
function motstridigaKap(del: Del): string[] {
  const kap = del.bearbetningar.flatMap((b) => {
    if (!b.utfor || b.process !== 10) return [];
    const r = processgeometri(b, del);
    if ('fel' in r || r.avverkning.cylindrar.length || r.avverkning.volymer.length !== 1) return [];
    const [volym] = r.avverkning.volymer;
    if (volym.plan.length !== 1) return [];
    const [{ R, N }] = volym.plan;
    return [{ nyckel: b.nyckel, plan: { R, N: neg(N) } }];
  });
  const tom = (snitt: typeof kap): boolean => konvexVolym({ plan: snitt.map((k) => k.plan) }, del) <= 1e-6;
  if (!kap.length || !tom(kap)) return [];
  for (const [i, k] of kap.entries()) {
    if (tom([k])) return [k.nyckel];
    for (const annat of kap.slice(i + 1)) {
      if (tom([k, annat])) return [k.nyckel, annat.nyckel];
    }
  }
  return kap.map((k) => k.nyckel);
}

/** Validera en del (i den orientering den byggts, med vändningen om den har en). */
export function valideraDel(del: Del): Delvalidering {
  const v: Delvalidering = { delId: del.id, namn: del.namn, ok: true, fel: [], varningar: [...del.varningar], stodda: [], ejStodda: {} };
  const L = del.langd;
  if (!(L > 0)) v.fel.push(`Del ${del.id} "${del.namn}": längden saknas eller är 0.`);
  else if (L > param('MAX_BALKLANGD')) v.fel.push(`Del ${del.id} "${del.namn}": längden ${fmt(L)} mm är över största ${fmt(param('MAX_BALKLANGD'))} mm (MAX_BALKLANGD).`);
  const tf = tvarsnittsfel(del.bredd, del.hojd);
  if (tf) v.fel.push(`Del ${del.id} "${del.namn}": ${tf} (bredd = BTL HEIGHT, höjd = BTL WIDTH i orientering ${del.orientering * 90}°).`);
  if (!v.fel.length) {
    const kap = motstridigaKap(del);
    if (kap.length) v.fel.push(`Del ${del.id} "${del.namn}": inget material blir kvar efter de plana snitten ${kap.join(', ')} enligt BTL.`);
  }
  if (del.orientering !== 0) v.varningar.push(`Del ${del.id}: läggs vriden ${del.orientering * 90}° om längdaxeln (upp = BTL-sida ${((1 + del.orientering) % 4) + 1}).`);
  if (harKilpar(del)) {
    const spill = Number(del.bearbetningar.find(arKilparSnitt)!.p.P02);
    v.varningar.push(
      `Del ${del.id}: två kilar ur ett ämne (KILPAR) – kil B vänd mot motsatta sidan, snittet 4-013-1 ${fmt(spill)} mm från kil A:s linje; ` +
        `${Math.ceil(Math.max(1, del.antal) / 2)} ämne(n) för ${Math.max(1, del.antal)} kil(ar).`,
    );
  }
  const vand = vandningFor(del);
  if (vand) {
    v.varningar.push(
      `Del ${del.id}: vänds ${vand.vinkel}° mitt i jobbet (Umkanten, t5Uk_3) – operatören vänder balken vid 618; ` +
        `${vand.efter.length} bearbetning(ar) görs efter vändningen (upp = BTL-sida ${((1 + vand.orientering) % 4) + 1}).`,
    );
  }
  const efter = new Set(vand?.efter ?? []);
  for (const b of del.bearbetningar) {
    if (!b.utfor) continue;
    const iVand = efter.has(b.id) || (vand && arSlutsnitt(b, del)) ? vand!.del.bearbetningar.find((x) => x.id === b.id) : undefined;
    const kontroll = arKilparSnitt(b) ? kilparFel : kanKoras;
    const orsak = iVand ? kontroll(iVand, vand!.del) : kontroll(b, del);
    if (orsak === null) {
      v.stodda.push(b.id);
      for (const a of b.anm) v.varningar.push(`Del ${del.id} ${b.nyckel}: ${a}.`);
    } else {
      v.ejStodda[b.id] = orsak;
      if (arKilparSnitt(b)) v.fel.push(`Del ${del.id}: kil B kan inte sågas. ${orsak}.`);
      else v.varningar.push(`Del ${del.id} ${b.nyckel} (${b.namn}): ${orsak} – hoppas över.`);
    }
  }
  v.ok = v.fel.length === 0;
  return v;
}

/** Bygg och validera alla delar i en BTL-fil (orientering och vändning väljs per del). */
export function valideraFil(fil: BtlFil, tvingad?: Orientering): { delar: Del[]; validering: Jobbvalidering } {
  const sedda = new Map<number, number>();
  const delar: Del[] = fil.delar.map((b0) => {
    const n = (sedda.get(b0.nr) ?? 0) + 1;
    sedda.set(b0.nr, n);
    const id = n === 1 ? String(b0.nr) : `${b0.nr}.${n}`;
    const par = medKilpar(b0);
    let val = valjOrienteringOchVandning(par.del, id, tvingad);
    if (par.kilpar) {
      const { del, vand } = val;
      const parDel = vand?.del.bearbetningar.some((b) => arKilparSnitt(b) && vand.efter.includes(b.id)) ? vand.del : del;
      const snitt = parDel.bearbetningar.find(arKilparSnitt)!;
      const orsak = kilparFel(snitt, parDel);
      if (orsak) {
        val = valjOrienteringOchVandning(b0, id, tvingad);
        val.del.varningar.push(`Del ${id}: en kil per ämne. Kil B kunde inte planeras: ${orsak}.`);
      }
    }
    sattVandning(val.del, val.vand);
    return val.del;
  });
  const vd = delar.map(valideraDel);
  if (!delar.length) return { delar, validering: { ok: false, delar: vd, fil: [...fil.varningar, 'Filen innehåller inga delar ([PART]).'] } };
  return { delar, validering: { ok: vd.every((d) => d.ok), delar: vd, fil: fil.varningar } };
}
