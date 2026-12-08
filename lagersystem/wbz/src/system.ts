/**
 * Det riktiga systemet för servern och integrationstesterna: tvillingen + den egna
 * styrningen i en deterministisk körning (src/core/korning.ts). Ersätter attrappen.
 *
 * Bearbetningen (src/control/stationer/bearbetning.ts) och sekvensen
 * (src/control/sekvens/sekvens.ts) kopplas in om de finns.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Korning } from './core/korning.ts';
import type { Styrningsdel } from './core/delar.ts';
import type { Tillstandsmaskin } from './core/tillstand.ts';
import { AXLAR, SPINDLAR, ax, sp } from './core/axel.ts';
import { axeldata, skapaIo } from './model/maskin.ts';
import { allaParametrar, sattParameter } from './model/parametrar.ts';
import { skapaTvilling, type Tvilling } from './twin/anlaggning.ts';
import { skapaStyrning, type Styrningssystem } from './control/styrning.ts';
import type { MBuss } from './control/mbuss.ts';
import type { AutoStatus, JobbStatus, Kommando, Knapp, Ogonblick, PlanVy, Struktur, System } from './server/protokoll.ts';
import type { Instruktion, Mal, Stegplan } from './job/plan.ts';
import type { Balk } from './core/delar.ts';
import { materialNat } from './twin/materialnat.ts';

interface Sekvensdel extends Styrningsdel {
  laddaJobb(namn: string, btlText: string, alt?: { ramnen?: number[] }): JobbStatus;
  nastaRamne?(): Ogonblick['nastaRamne'];
  jobb(): JobbStatus[];
  status(): Ogonblick['sekvens'];
  plan?(): Stegplan | undefined;
  planNr?(): number;
  nastaRalangd?(): number | null;
  ramnenStatus?(): { klara: number; totalt: number } | null;
}

/** WBZ 2.0:s automatiska körning (operatörens handgrepp): tillståndet mellan kvanta. */
interface Auto {
  pa: boolean;
  fil: string;
  text: string;
  utfall?: 'klar' | 'fel';
  start: number;
  lagda: number;
  senastLagd: number;
  vantaTill: number;
  kvitteringar: number;
  op: string | null;
  opFas: number;
  verktyg: number | null;
  kollisioner: number;
  larm: Set<string>;
  nastaLarmkoll: number;
  handelser: AutoStatus['handelser'];
}

const finns = (rel: string) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));

export interface Helsystem extends System {
  tvilling: Tvilling;
  styrning: Styrningssystem;
  korning: Korning;
  sekvens: Sekvensdel | null;
}

export async function skapaSystem(): Promise<Helsystem> {
  type Fabrik = (m: MBuss) => Styrningsdel[];
  let bearbetning: Fabrik | null = null;
  let sekvensFabrik: ((m: MBuss) => Sekvensdel) | null = null;
  if (finns('./control/stationer/bearbetning.ts')) {
    const mod = (await import('./control/stationer/bearbetning.ts')) as { skapaBearbetning?: Fabrik };
    bearbetning = mod.skapaBearbetning ?? null;
  }
  if (finns('./control/sekvens/sekvens.ts')) {
    const mod = (await import('./control/sekvens/sekvens.ts')) as { skapaSekvens?: (m: MBuss) => Sekvensdel };
    sekvensFabrik = mod.skapaSekvens ?? null;
  }
  return byggSystem(bearbetning, sekvensFabrik);
}

/** NC-liknande text för en planrad (programlistan i WBZ 2.0). */
function malText(m: Mal): string {
  const t = (x: number) => (Math.round(x * 10) / 10).toString();
  const plus = (x?: number) => (x ? (x > 0 ? `+${t(x)}` : `${t(x)}`) : '');
  switch (m.typ) {
    case 'abs':
      return t(m.v);
    case 'u':
      return `u${plus(m.u) || '+0'}`;
    case 'matt':
    case 'var':
      return `${m.namn}${plus(m.plus)}`;
    case 'ist':
      return `IC(${plus(m.plus) || '0'})`;
    case 'max':
      return `MAX(${malText(m.a)},${malText(m.b)})`;
    case 'min':
      return `MIN(${malText(m.a)},${malText(m.b)})`;
  }
}

function ncText(s: Instruktion): string | undefined {
  switch (s.typ) {
    case 'rorelse':
      return [s.f === undefined ? 'G00' : 'G01', ...s.axlar.map((a) => `${a.axel}=${malText(a.mal)}`), s.f !== undefined ? `F${s.f}` : '', ...(s.m ?? []).map((m) => `M${m}`)].filter(Boolean).join(' ');
    case 'M':
      return s.m.map((m) => `M${m}`).join(' ');
    case 'matfard':
      return `G100 X1=${malText(s.mal)} F${s.f} → ${s.spara}`;
    case 'vanta':
      return `G4 F${(s.ms / 1000).toString()}`;
    case 'satt':
      return `${s.namn}=${malText(s.varde)}`;
    case 'spindel':
      return s.varv > 0 ? `S3=${s.varv} M3` : 'M5';
    case 'verktyg':
      return `T${s.nr} M6`;
    case 'underflur':
      return s.varv > 0 ? `T${s.verktyg} S2=${s.varv}` : `T${s.verktyg} stopp`;
    case 'vektor':
      return `A1=${s.a}`;
    case 'om':
      return 'IF …';
    default:
      return undefined;
  }
}

export function byggSystem(
  bearbetning: ((m: MBuss) => Styrningsdel[]) | null,
  sekvensFabrik: ((m: MBuss) => Sekvensdel) | null,
): Helsystem {
  const tvilling = skapaTvilling();
  const io = skapaIo(tvilling.extraSignaler);
  let sekvens: Sekvensdel | null = null;
  const styrning = skapaStyrning(io, (m) => {
    const delar: Styrningsdel[] = bearbetning ? bearbetning(m) : [];
    if (sekvensFabrik) {
      sekvens = sekvensFabrik(m);
      delar.push(sekvens);
    }
    return delar;
  });
  styrning.handkorning.sekvensAktiv = () => sekvens?.status().aktiv ?? false;
  const korning = new Korning(io, tvilling.anlaggning, styrning, 4);
  const register = tvilling.komponenter.balkar;

  // ── WBZ 2.0: materialet i balkarna och den automatiska körningen ──
  const materialNyckel = (b: Balk): string => {
    const g = register.bit(b);
    let n = 0;
    for (const s of g.svep) n += s.poser.length;
    return `${g.kvartsvarv}|${g.svep.length}|${n}|${g.sidor.length}|${g.fram ? 1 : 0}${g.bak ? 1 : 0}|${b.langd}|${b.bredd}|${b.hojd}`;
  };
  const materialCache = new Map<string, { nyckel: string; nat: ReturnType<typeof materialNat> }>();

  let auto: Auto | null = null;
  const handelse = (typ: AutoStatus['handelser'][number]['typ'], text: string): void => {
    if (!auto) return;
    auto.handelser.push({ tid: korning.nu, typ, text });
    if (auto.handelser.length > 3000) auto.handelser.splice(0, auto.handelser.length - 3000);
  };
  const autoSteg = (): void => {
    const a = auto;
    if (!a || !a.pa || !sekvens) return;
    const nu = korning.nu;
    // Händelser för tidslinjen
    const vt = tvilling.komponenter.verktyg.iSpindeln;
    if (vt !== a.verktyg) {
      if (vt !== null) handelse('verktyg', `Verktyg ${vt} i spindeln`);
      a.verktyg = vt;
    }
    const koll = tvilling.komponenter.bearbetning.kollisioner;
    if (koll.length !== a.kollisioner) {
      for (const k of koll.slice(Math.max(a.kollisioner, koll.length - 20))) handelse('kollision', k.text);
      a.kollisioner = koll.length;
    }
    if (nu >= a.nastaLarmkoll) {
      a.nastaLarmkoll = nu + 200;
      const aktiva = styrning.larm.aktiva();
      const nya = new Set<string>();
      for (const l of aktiva) {
        nya.add(l.def.nyckel);
        if (!a.larm.has(l.def.nyckel) && l.def.kategori !== 'hinweis') handelse('larm', `${l.def.nyckel} ${l.def.textSv}${l.info ? ` (${l.info})` : ''}`);
      }
      a.larm = nya;
    }
    const s = sekvens.status();
    const jobb = sekvens.jobb().at(-1);
    if (jobb?.status === 'klar' && !s.aktiv) {
      a.pa = false;
      a.utfall = 'klar';
      a.text = 'Klart – alla delar körda';
      handelse('klar', a.text);
      return;
    }
    if (jobb && (jobb.status === 'fel' || jobb.status === 'avvisad')) {
      a.pa = false;
      a.utfall = 'fel';
      a.text = `Stannade: ${jobb.meddelanden.at(-1) ?? 'fel i sekvensen'}`;
      handelse('fel', a.text);
      return;
    }
    if (nu < a.vantaTill) return;
    const lage = styrning.ctx.lage;
    const tryck = (k: Knapp, text: string, vanta: number): void => {
      tvilling.knapp(k);
      a.text = text;
      a.vantaTill = nu + vanta;
    };
    if (!lage.styrspanning) return tryck('styrspanningTill', 'Slår till styrspänningen', 3000);
    if (!lage.drivTill) return tryck('drivTill', 'Slår till drivsystemen', 5000);
    if (!lage.allesOk) {
      if (a.kvitteringar < 15) {
        a.kvitteringar++;
        return tryck('kvittera', 'Kvitterar larmen', 1000);
      }
      a.text = 'Väntar: ett larm går inte att kvittera';
      return;
    }
    if (!lage.automatik) return tryck('automatik', 'Väljer Automatik', 1000);
    // Operatörens frågor (vända balken, t5Uk_3; lägga råämnet vriden; 618/16 Abräumen): gör handgreppet, Zyklus Start.
    const op = s.operator;
    if (op) {
      const nyckel = `${op.text}|${s.steg}`;
      if (a.op !== nyckel) {
        a.op = nyckel;
        a.opFas = 0;
      }
      if (a.opFas === 0) {
        if (op.vinkel !== undefined && !/^Lägg råämnet/i.test(op.text)) {
          const b = tvilling.komponenter.s618.pabordet()[0];
          const ok = b ? tvilling.vandBalk(b.id, Math.round(op.vinkel / 90)) : false;
          handelse('vand', `Operatören vänder balken ${op.vinkel}°${ok ? '' : ' – gick inte'}`);
        }
        a.opFas = 1;
        a.text = `Operatören: ${op.text}`;
        a.vantaTill = nu + 600;
        return;
      }
      a.opFas = 2;
      return tryck('zyklusStart', `Operatören: ${op.text} – Zyklus Start`, 3000);
    }
    a.op = null;
    // Nästa råämne på 618
    const n = sekvens.nastaRamne?.() ?? null;
    const pa618 = tvilling.komponenter.s618.pabordet();
    if (n && n.nr > a.senastLagd && pa618.length === 0) {
      const ral = sekvens.nastaRalangd?.() ?? n.langd ?? null;
      if (ral !== null) {
        const langd = n.langd !== undefined ? n.langd : Math.ceil(ral) + 20;
        tvilling.laggBalk(langd, n.bredd, n.hojd);
        a.senastLagd = n.nr;
        a.lagda++;
        handelse('ramne', `Råämne ${n.nr} på 618: ${langd} × ${n.bredd} × ${n.hojd} mm (del ${n.delar.map((d) => d.id).join(', ')})`);
        a.text = `Lägger råämne ${n.nr} på 618`;
        a.vantaTill = nu + 800;
        return;
      }
    }
    if (!s.aktiv && n && pa618.length > 0) return tryck('zyklusStart', 'Startar cykeln (Zyklus Start)', 2500);
    a.text = s.aktiv ? s.text : 'Väntar';
  };

  const maskiner = (): { del: string; m: Tillstandsmaskin<unknown> }[] =>
    styrning.delar.flatMap((d) => (d.maskiner?.() ?? []).map((m) => ({ del: d.namn, m: m as Tillstandsmaskin<unknown> })));

  const system: Helsystem = {
    tvilling,
    styrning,
    korning,
    get sekvens() {
      return sekvens;
    },
    get nu() {
      return korning.nu;
    },

    struktur(): Struktur {
      return {
        maskin: { namn: 'Weinmann WBZ160/13 POWERSIX – egen styrning', nummer: '0390794660' },
        signaler: io.alla(),
        maskiner: maskiner().map(({ del, m }) => ({ ...m.beskriv(), station: stationAv(del, m.def.namn) })),
        parametrar: allaParametrar(),
        mAgare: styrning.m.agarlista(),
        felTyper: tvilling.felTyper(),
        axlar: AXLAR.map((a) => {
          const d = axeldata(a);
          return { namn: a, min: d.gransMinusMm ?? 0, max: d.gransPlusMm ?? 0, vmax: d.vmaxMmS };
        }),
        geometri: tvilling.geometri,
      };
    },

    ogonblick(medIo: boolean): Ogonblick {
      const lage = styrning.ctx.lage;
      const s = sekvens?.status() ?? { aktiv: false, steg: '–', text: 'Ingen sekvens inkopplad', procent: 0 };
      return {
        tid: korning.nu,
        cykler: korning.cykler,
        hastighet: 1,
        kor: true,
        lage: { ...lage, feedhold: { aktiv: lage.feedhold.aktiv, orsak: [...lage.feedhold.orsak] } },
        axlar: AXLAR.map((a) => ({
          namn: a,
          ist: io.n(ax(a, 'IST')),
          mal: io.n(ax(a, 'MAL')),
          rorelse: io.x(ax(a, 'RORELSE')),
          klar: io.x(ax(a, 'KLAR')),
          redo: io.x(ax(a, 'REDO')),
          fel: io.x(ax(a, 'FEL')),
        })),
        spindlar: SPINDLAR.map((n) => ({ namn: n, ist: io.n(sp(n, 'IST')), borvarv: io.n(sp(n, 'BORVARV')), uppnatt: io.x(sp(n, 'UPPNATT')) })),
        balkar: tvilling.varld.balkar.map((b) => ({ ...b, hallsAv: [...b.hallsAv], utfort: b.utfort.slice(-20), material: b.plats === 'uttagen' ? undefined : materialNyckel(b) })),
        maskiner: maskiner().map(({ m }) => ({ namn: m.def.namn, aktivt: m.aktivt, steg: m.tillstand.steg, sedan: m.sedan })),
        larm: styrning.larm.aktiva().map((l) => ({
          nyckel: l.def.nyckel,
          textSv: l.def.textSv,
          textDe: l.def.textDe,
          orsak: l.def.orsak,
          atgard: l.def.atgard,
          kategori: l.def.kategori,
          kom: l.kom,
          aktiv: l.aktiv,
          info: l.info,
        })),
        larmhistorik: styrning.larm.historik.slice(-100),
        m: styrning.m.status(),
        jobb: sekvens?.jobb() ?? [],
        sekvens: s,
        nastaRamne: sekvens?.nastaRamne?.() ?? null,
        io: medIo ? io.ogonblicksbild() : undefined,
        tvingade: io.tvingadeSignaler(),
        aktivaFel: [...tvilling.varld.fel],
        verktyg: {
          iSpindeln: tvilling.komponenter.verktyg.iSpindeln,
          platser: [...tvilling.komponenter.verktyg.magasin.platser],
          magasinPos: tvilling.komponenter.verktyg.magasin.pos,
          vaxlareFram: tvilling.komponenter.verktyg.vaxlare.lage,
          lossad: tvilling.komponenter.verktyg.lossad,
        },
        kollisioner: tvilling.komponenter.bearbetning.kollisioner.slice(-20),
        sakerhet: tvilling.sakerhet(),
        auto: auto
          ? {
              pa: auto.pa,
              fil: auto.fil,
              text: auto.text,
              utfall: auto.utfall,
              start: auto.start,
              ramnen: { lagda: auto.lagda, klara: sekvens?.ramnenStatus?.()?.klara ?? 0, totalt: sekvens?.ramnenStatus?.()?.totalt ?? 0 },
              handelser: auto.handelser.slice(-250),
            }
          : undefined,
      };
    },

    autostart(namn: string, btl: string, ramnen?: number[]): { ok: boolean; fel?: string } {
      if (!sekvens) return { ok: false, fel: 'Sekvensen (jobbkörning) är inte inkopplad' };
      const j = sekvens.laddaJobb(namn, btl, { ramnen });
      if (j.status === 'avvisad') return { ok: false, fel: j.meddelanden.join(' ') || 'Jobbet avvisades' };
      auto = {
        pa: true,
        fil: namn,
        text: 'Startar maskinen',
        start: korning.nu,
        lagda: 0,
        senastLagd: 0,
        vantaTill: 0,
        kvitteringar: 0,
        op: null,
        opFas: 0,
        verktyg: tvilling.komponenter.verktyg.iSpindeln,
        kollisioner: tvilling.komponenter.bearbetning.kollisioner.length,
        larm: new Set(),
        nastaLarmkoll: 0,
        handelser: [],
      };
      handelse('start', `Jobb ${namn}: ${j.delar.length} del(ar)`);
      return { ok: true };
    },

    planVy(): PlanVy | null {
      const p = sekvens?.plan?.();
      if (!p) return null;
      return {
        nr: sekvens?.planNr?.() ?? 0,
        del: p.delId,
        namn: p.namn,
        ralangd: p.ralangd,
        langd: p.langd,
        bredd: p.bredd,
        hojd: p.hojd,
        faser: p.faser.map((f) => ({ namn: f.namn, makro: f.makro, text: f.text, del: f.del, rader: f.steg.map((s) => ({ kalla: s.kalla, text: s.text, typ: s.typ, kanal: s.kanal, nc: ncText(s) })) })),
        fel: [...p.fel],
      };
    },

    material(id: string) {
      const b = tvilling.varld.balkar.find((x) => x.id === id);
      if (!b) return null;
      const nyckel = materialNyckel(b);
      let c = materialCache.get(id);
      if (!c || c.nyckel !== nyckel) {
        c = { nyckel, nat: materialNat(b.langd, b.bredd, b.hojd, register.svepIBalkensRam(b), register.plan(b)) };
        materialCache.set(id, c);
        if (materialCache.size > 40) materialCache.delete(materialCache.keys().next().value!);
      }
      return { nyckel, pos: c.nat.pos, idx: c.nat.idx, h: c.nat.h, ms: c.nat.ms };
    },

    kommando(k: Kommando): { ok: boolean; fel?: string } {
      try {
        switch (k.typ) {
          case 'knapp':
            tvilling.knapp(k.knapp);
            return { ok: true };
          case 'operator':
            tvilling.operator(k.handling);
            return { ok: true };
          case 'laggBalk':
            if (!(k.langd > 0 && k.bredd > 0 && k.hojd > 0)) return { ok: false, fel: 'Ange längd, bredd och höjd i mm' };
            tvilling.laggBalk(k.langd, k.bredd, k.hojd);
            return { ok: true };
          case 'jobb': {
            if (!sekvens) return { ok: false, fel: 'Sekvensen (jobbkörning) är inte inkopplad ännu' };
            const j = sekvens.laddaJobb(k.namn, k.btl, { ramnen: k.ramnen });
            return j.status === 'avvisad' ? { ok: false, fel: j.meddelanden.join('; ') || 'Jobbet avvisades' } : { ok: true };
          }
          case 'tvinga':
            io.tvinga(k.signal, k.varde);
            return { ok: true };
          case 'fel':
            tvilling.sattFel(k.id, k.aktiv);
            return { ok: true };
          case 'parameter':
            sattParameter(k.namn, k.varde, 'gränssnittet');
            return { ok: true };
          case 'handkor':
            if (!styrning.ctx.lage.hand) return { ok: false, fel: 'Handkörning kräver Hand' };
            if (!(AXLAR as readonly string[]).includes(k.axel)) return { ok: false, fel: `Okänd axel ${k.axel}` };
            styrning.handkorning.begar(k.axel, k.mal);
            return { ok: true };
          case 'vandBalk':
            return tvilling.vandBalk(k.balk, k.kvartsvarv) ? { ok: true } : { ok: false, fel: `Balk ${k.balk} kan inte vändas (hålls av en gripare eller spännare, eller finns inte)` };
          case 'auto':
            if (!auto) return { ok: false, fel: 'Ingen körning är laddad' };
            auto.pa = k.pa;
            if (k.pa) {
              auto.utfall = undefined;
              auto.kvitteringar = 0;
            }
            return { ok: true };
          case 'hastighet':
          case 'paus':
            return { ok: true }; // hanteras av servern
        }
      } catch (e) {
        return { ok: false, fel: e instanceof Error ? e.message : String(e) };
      }
    },

    korMs(ms: number): void {
      korning.korMs(ms);
      autoSteg();
    },
  };
  return system;
}

/** Stationens modulnummer för gränssnittet (kopplar diagram och larm till stationen). */
function stationAv(del: string, maskin: string): string {
  const m = `${del} ${maskin}`.match(/\b(0\d\d|1\d\d|2\d\d|3\d\d|4\d\d|6\d\d|7\d\d)\b/);
  return m ? m[1] : del;
}
