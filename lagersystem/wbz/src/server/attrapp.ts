/**
 * ATTRAPP av System – fejkade men rimliga ögonblick så att gränssnittet kan byggas
 * och provas innan tvillingen och styrningen finns (src/system.ts).
 *
 * En balk hämtas från 618-bordet, X1 griper den, mätfärd mot B526, 210 spänner och
 * mäter, spindeln borrar, sågen kapar, X2 drar ut delen till 710-bordet. Tillstånds-
 * maskinerna byter tillstånd, M-funktioner begärs och kvitteras, larm kommer och går
 * (618/2 när bordet är tomt, varvtalsvarning vid sågning, nödstopp, dörr, felinjektion).
 * Allt är deterministiskt (4 ms cykel, ingen slump, ingen väggklocka).
 *
 * Detta är INTE styrningen – bara en kuliss för gränssnittet.
 */

import { skapaIo, larmkatalog, axeldata, mfunktioner } from '../model/maskin.ts';
import { allaParametrar, sattParameter, param } from '../model/parametrar.ts';
import { Larmhanterare, type LarmDef } from '../core/larm.ts';
import { AXLAR, ax, sp } from '../core/axel.ts';
import type { IoImage } from '../core/io.ts';
import type { Balk, Driftlage } from '../core/delar.ts';
import type { Tidsgrans } from '../core/tillstand.ts';
import type { MStatus } from '../control/mbuss.ts';
import type { JobbStatus, Kommando, MaskinBeskrivning, Ogonblick, Struktur, System } from './protokoll.ts';
import { STANDARDGEOMETRI, linjeTillAxel, axelTillLinje } from './geometri.ts';

type Vanta = () => boolean;
type Skript = Generator<Vanta, void, void>;

interface AxelT {
  namn: string;
  ist: number;
  mal: number;
  min: number;
  max: number;
  vmax: number;
  rorelse: boolean;
  klar: boolean;
  fel: boolean;
}

const G = STANDARDGEOMETRI;
const DT = 4;
const U_SAG = 16040;
const U_SPINDEL = 16840;
const U_B526 = 15200;
const U_B523 = 14400;
const U_UT = 17350; // delen är ute ur maskinen när dess slut passerat hit
const KERF = 5;
const PARK: Record<string, number> = { X1: 14400, X2: 0, Y1: 1500, Z1: 870, C1: 0, A1: 0, Z2: 753, C2: 0, Y3: 1700, Z3: 5 };

// ── Tillståndsmaskinerna som attrappen visar ────────────────────────────────
function tg(ms: number, larm?: string): Tidsgrans {
  return { ms, larm };
}

const MASKINER: MaskinBeskrivning[] = [
  {
    namn: 'Sekvens',
    station: 'sekvens',
    start: 'VILA',
    tillstand: [
      { id: 'VILA', text: 'Väntar på jobb', overgangar: [{ till: 'IN', text: 'jobb i kö, cykelstart' }] },
      { id: 'IN', text: 'Balk in: 618 → 610', overgangar: [{ till: 'MAT', text: 'X1 har spänt balken' }] },
      { id: 'MAT', text: 'Mätfärd och spänning i 210', overgangar: [{ till: 'BEARB', text: 'bredd och höjd mätta' }] },
      { id: 'BEARB', text: 'Bearbetning: borra och kapa', overgangar: [{ till: 'UT', text: 'delen kapad' }] },
      {
        id: 'UT',
        text: 'Del ut: X2 → 710',
        overgangar: [
          { till: 'BEARB', text: 'fler delar ur råämnet' },
          { till: 'REST', text: 'råämnet räcker inte' },
          { till: 'VILA', text: 'jobbet klart' },
        ],
      },
      { id: 'REST', text: 'Restbit ut', overgangar: [{ till: 'IN', text: 'fler delar' }, { till: 'VILA', text: 'jobbet klart' }] },
      { id: 'TOM', text: 'Avbrutet: töm linjen', overgangar: [{ till: 'VILA', text: 'ingen balk i linjen' }] },
    ],
  },
  {
    namn: '618 Tvärtransport',
    station: '618',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Grundläge', overgangar: [{ till: 'S100', text: 'M470 balk einfördern' }] },
      { id: 'S100', steg: 'S100', text: 'Väntar på balk på bordet', tidsgrans: tg(10000, '618/2'), overgangar: [{ till: 'S110', text: 'balk på tvärtransporten' }] },
      { id: 'S110', steg: 'S110', text: 'Lyftskenor upp, band framåt', tidsgrans: tg(15000, '618/12'), overgangar: [{ till: 'S120', text: 'B512 plats vid stopp belagd' }] },
      { id: 'S120', steg: 'S120', text: 'Lyftskenor ner, balk på rullbanan', overgangar: [{ till: 'S130', text: 'S522…S546 lyftskenor nere' }] },
      { id: 'S130', steg: 'S130', text: 'Överlämnad till 610', overgangar: [{ till: 'S000', text: 'QM470 kvitterad' }] },
    ],
  },
  {
    namn: '610 Inmatning X1',
    station: '610',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Grundläge, gripare öppen', overgangar: [{ till: 'S100', text: 'balk på rullbanan' }] },
      { id: 'S100', steg: 'S100', text: 'X1 kör till balkens slut', overgangar: [{ till: 'S110', text: 'X1 i läge' }] },
      { id: 'S110', steg: 'S110', text: 'Spänn gripare horisontellt (M458)', tidsgrans: tg(3000, '610/2'), overgangar: [{ till: 'S120', text: 'S511 spänd' }] },
      { id: 'S120', steg: 'S120', text: 'Mätfärd mot B526 (G100)', overgangar: [{ till: 'S130', text: 'B526 balkbörjan' }] },
      { id: 'S130', steg: 'S130', text: 'Matar balken', overgangar: [{ till: 'S140', text: 'råämnet förbrukat' }] },
      { id: 'S140', steg: 'S140', text: 'Lossa (M475), X1 åter', overgangar: [{ till: 'S000', text: 'S512 lossad, X1 i parkering' }] },
    ],
  },
  {
    namn: '210 Huvudspänning',
    station: '210',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Öppen', overgangar: [{ till: 'S110', text: 'M292 spänn horisontellt' }] },
      { id: 'S110', steg: 'S110', text: 'Spänn horisontellt (M292)', tidsgrans: tg(2500, '210/15'), overgangar: [{ till: 'S120', text: 'spänntid 600 ms' }] },
      { id: 'S120', steg: 'S120', text: 'Spänn vertikalt (M295)', tidsgrans: tg(2500, '210/2'), overgangar: [{ till: 'S130', text: 'spänntid 500 ms' }] },
      { id: 'S130', steg: 'S130', text: 'Rullbroms till (M298)', overgangar: [{ till: 'S140', text: '200 ms' }] },
      { id: 'S140', steg: 'S140', text: 'Spänd: bredd och höjd mätta', overgangar: [{ till: 'S200', text: 'lossa begärt' }] },
      { id: 'S200', steg: 'S200', text: 'Öppnar', overgangar: [{ till: 'S000', text: 'S511 öppen' }] },
    ],
  },
  {
    namn: '131 Såg',
    station: '131',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Parkerad, klinga stilla', overgangar: [{ till: 'S100', text: 'kap begärt' }] },
      { id: 'S100', steg: 'S100', text: 'Klinga i varv, positionera Y1/Z1', overgangar: [{ till: 'S110', text: 'i läge' }] },
      { id: 'S110', steg: 'S110', text: 'Sågar', tidsgrans: tg(8000, '131/11'), overgangar: [{ till: 'S120', text: 'snittet klart' }] },
      { id: 'S120', steg: 'S120', text: 'Z1 upp', overgangar: [{ till: 'S000', text: 'Z1 uppe' }] },
    ],
  },
  {
    namn: '111 Frässpindel',
    station: '111',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Stilla', overgangar: [{ till: 'S100', text: 'M3 spindel medurs' }] },
      { id: 'S100', steg: 'S100', text: 'Varvar upp S3', tidsgrans: tg(5000, '111/8'), overgangar: [{ till: 'S110', text: 'varvtal uppnått' }] },
      { id: 'S110', steg: 'S110', text: 'Positionera Y1/Z2', overgangar: [{ till: 'S120', text: 'i läge' }] },
      { id: 'S120', steg: 'S120', text: 'Borrar', overgangar: [{ till: 'S130', text: 'djup nått' }] },
      { id: 'S130', steg: 'S130', text: 'Retur Z2', overgangar: [{ till: 'S110', text: 'fler hål' }, { till: 'S140', text: 'alla hål klara' }] },
      { id: 'S140', steg: 'S140', text: 'Spindel stopp (M5)', overgangar: [{ till: 'S000', text: 'S3 stilla' }] },
    ],
  },
  {
    namn: '710 Utmatning X2',
    station: '710',
    start: 'S000',
    tillstand: [
      { id: 'S000', steg: 'S000', text: 'Grundläge', overgangar: [{ till: 'S100', text: 'del vid sågen' }] },
      { id: 'S100', steg: 'S100', text: 'X2 kör till delen', overgangar: [{ till: 'S110', text: 'X2 i läge' }] },
      { id: 'S110', steg: 'S110', text: 'Spänn X2 (M372, M375)', tidsgrans: tg(3000, '710/3'), overgangar: [{ till: 'S115', text: 'S513/S515 spänd' }] },
      { id: 'S115', steg: 'S115', text: 'Spänd, väntar på kapet', overgangar: [{ till: 'S120', text: 'delen kapad' }] },
      { id: 'S120', steg: 'S120', text: 'Drar ut delen', overgangar: [{ till: 'S125', text: 'X2 i slutläge, delen inte ute' }, { till: 'S130', text: 'delen ute ur maskinen' }] },
      { id: 'S125', steg: 'S125', text: 'Efterfattning: lossa, åter, spänn', overgangar: [{ till: 'S120', text: 'spänd igen' }] },
      { id: 'S130', steg: 'S130', text: 'Avlägg på bordet (utskjutare)', overgangar: [{ till: 'S140', text: 'B107 utskjutare indragen' }] },
      { id: 'S140', steg: 'S140', text: 'X2 åter', overgangar: [{ till: 'S000', text: 'X2 i grundläge' }] },
    ],
  },
];

const FELTYPER = [
  { id: '618.band_stannar', text: 'Tvärtransportens band stannar (balken når aldrig stoppet)', del: '618' },
  { id: '610.gripare_fastnar', text: 'X1-griparen spänner inte (S511 kommer aldrig)', del: '610' },
  { id: '210.matning_fel', text: 'Breddmätningen i 210 visar 15 mm för mycket', del: '210' },
  { id: '111.varvtal', text: 'Frässpindeln når inte varvtal', del: '111' },
  { id: 'X1.slapfel', text: 'Släpfel på X1 (axeln stannar med fel)', del: 'axlar' },
  { id: 'luft.tryckfall', text: 'Tryckluften faller (S3061)', del: '001' },
];

const M_AGARE: { m: number; station: string; text: string }[] = [
  { m: 3, station: '111', text: 'Spindel S3 medurs' },
  { m: 5, station: '111', text: 'Spindel S3 stopp' },
  { m: 285, station: '210', text: 'Kontrollera fotocell B526 (balkens framkant)' },
  { m: 292, station: '210', text: 'Spänn horisontellt' },
  { m: 295, station: '210', text: 'Spänn vertikalt' },
  { m: 298, station: '210', text: 'Rullbroms till' },
  { m: 370, station: '710', text: 'X2-gripare lossa horisontellt' },
  { m: 372, station: '710', text: 'X2-gripare spänn horisontellt' },
  { m: 373, station: '710', text: 'X2-gripare lossa vertikalt' },
  { m: 375, station: '710', text: 'X2-gripare spänn vertikalt' },
  { m: 458, station: '610', text: 'X1-gripare spänn horisontellt' },
  { m: 465, station: '610', text: 'Kontrollera fotocell B523' },
  { m: 470, station: '618', text: 'Mata in balk från tvärtransporten' },
  { m: 475, station: '610', text: 'Avlasta X1-griparen' },
];

interface Del {
  jobb: JobbStatus;
  del: JobbStatus['delar'][number];
}

export class Attrapp implements System {
  nu = 0;
  cykler = 0;
  readonly io: IoImage;
  readonly larm: Larmhanterare;
  readonly lage: Driftlage = {
    styrspanning: true,
    drivTill: true,
    hand: false,
    automatik: true,
    allesOk: true,
    feedhold: { aktiv: false, orsak: [] },
    zyklusStart: false,
    programavbrott: false,
    kvittera: false,
  };
  balkar: Balk[] = [];
  jobb: JobbStatus[] = [];
  readonly fel = new Set<string>();

  private readonly axlar = new Map<string, AxelT>();
  private readonly spindlar = new Map<string, { ist: number; borvarv: number; ramp: number }>();
  private readonly maskiner = new Map<string, { aktivt: string; sedan: number; sedanKor: number; utlost: boolean }>();
  private readonly beskrivning = new Map<string, MaskinBeskrivning>();
  private readonly m = new Map<number, { kom: number; kvitterad: boolean }>();
  private sekvens = { aktiv: false, steg: 'VILA', text: 'Väntar på jobb', jobb: undefined as string | undefined, del: undefined as string | undefined, procent: 0 };

  private skript: Skript;
  private vantar: Vanta | null = null;
  /** Körtid: går bara när sekvensen får köra (frusen vid feedhold). */
  private korTid = 0;
  private startad = true;
  private cykelStopp = false;
  private nodstopp = false;
  private dorrOppen = false;
  private drivVantar = 0;
  private ram: Balk | null = null;
  private framkapad = false;
  private koppling = new Map<string, { axel: 'X1' | 'X2'; offset: number }>();
  private flyttV: { balk: Balk; mal: number; hast: number; band: boolean } | null = null;
  private stangd210 = false;
  private vantarPaBalkSedan = -1;
  private balkNr = 0;
  private delNr = 0;
  private jobbNr = 1;
  private kapNr = 0;
  private varvtalsvarningTill = 0;
  private pulsTill = 0;
  private matt = { bredd: 0, hojd: 0 };

  constructor() {
    this.io = skapaIo();
    this.larm = new Larmhanterare(larmkatalog());
    this.anpassaLarm();
    for (const namn of AXLAR) {
      const d = axeldata(namn);
      this.axlar.set(namn, {
        namn,
        ist: PARK[namn] ?? 0,
        mal: PARK[namn] ?? 0,
        min: d.gransMinusMm ?? -1000,
        max: d.gransPlusMm ?? 1000,
        vmax: d.vmaxMmS,
        rorelse: false,
        klar: true,
        fel: false,
      });
    }
    this.spindlar.set('S3', { ist: 0, borvarv: 0, ramp: 10000 });
    this.spindlar.set('S1', { ist: 0, borvarv: 0, ramp: 4000 });
    for (const b of MASKINER) {
      this.beskrivning.set(b.namn, b);
      this.maskiner.set(b.namn, { aktivt: b.start, sedan: 0, sedanKor: 0, utlost: false });
    }
    this.jobb.push(this.demojobb());
    for (let i = 0; i < 3; i++) this.laggBalk(12000 + i * 400, 45, 170);
    this.larm.utlos('BMS_001/26', 0);
    this.larm.utlos('BMS_001/22', 0);
    this.skript = this.huvudskript();
  }

  // ── System ───────────────────────────────────────────────────────────────
  struktur(): Struktur {
    return {
      maskin: { namn: 'Weinmann WBZ160/13 – ATTRAPP', nummer: '0390794660' },
      signaler: this.io.alla(),
      maskiner: MASKINER,
      parametrar: allaParametrar().map((p) => ({ ...p })),
      mAgare: M_AGARE.map((a) => ({ ...a, weinmann: mfunktioner.find((f) => f.m === a.m)?.text ?? `M${a.m}` })),
      felTyper: FELTYPER,
      axlar: AXLAR.map((namn) => {
        const a = this.axlar.get(namn)!;
        return { namn, min: a.min, max: a.max, vmax: a.vmax };
      }),
      geometri: STANDARDGEOMETRI as unknown as Record<string, unknown>,
    };
  }

  ogonblick(medIo: boolean): Ogonblick {
    const r1 = (x: number) => Math.round(x * 10) / 10;
    return {
      tid: this.nu,
      cykler: this.cykler,
      hastighet: 1,
      kor: true,
      lage: { ...this.lage, feedhold: { aktiv: this.lage.feedhold.aktiv, orsak: [...this.lage.feedhold.orsak] } },
      axlar: [...this.axlar.values()].map((a) => ({
        namn: a.namn,
        ist: r1(a.ist),
        mal: r1(a.mal),
        rorelse: a.rorelse,
        klar: a.klar,
        redo: this.lage.drivTill && !a.fel,
        fel: a.fel,
      })),
      spindlar: [...this.spindlar.entries()].map(([namn, s]) => ({
        namn: namn === 'S1' ? 'S1 såg' : 'S3 fräs',
        ist: Math.round(s.ist),
        borvarv: s.borvarv,
        uppnatt: s.borvarv > 0 && Math.abs(s.ist - s.borvarv) < 50,
      })),
      balkar: this.balkar.map((b) => ({ ...b, hallsAv: [...b.hallsAv], utfort: b.utfort.slice(-40).map((x) => ({ ...x })) })),
      maskiner: [...this.maskiner.entries()].map(([namn, t]) => ({
        namn,
        aktivt: t.aktivt,
        steg: this.beskrivning.get(namn)?.tillstand.find((s) => s.id === t.aktivt)?.steg,
        sedan: t.sedan,
      })),
      larm: this.larm.aktiva().map((l) => ({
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
      larmhistorik: this.larm.historik.slice(-400).map((h) => ({ ...h })),
      m: [...this.m.entries()].map(
        ([m, x]): MStatus => ({ m, station: M_AGARE.find((a) => a.m === m)?.station ?? '–', text: M_AGARE.find((a) => a.m === m)?.text ?? `M${m}`, kom: x.kom, kvitterad: x.kvitterad }),
      ),
      jobb: this.jobb.map((j) => ({ ...j, delar: j.delar.map((d) => ({ ...d, varningar: [...d.varningar] })), meddelanden: [...j.meddelanden] })),
      sekvens: { ...this.sekvens },
      io: medIo ? this.io.ogonblicksbild() : undefined,
      tvingade: this.io.tvingadeSignaler(),
      aktivaFel: [...this.fel],
    };
  }

  korMs(ms: number): void {
    const slut = this.nu + ms;
    while (this.nu < slut) this.steg();
  }

  kommando(k: Kommando): { ok: boolean; fel?: string } {
    switch (k.typ) {
      case 'knapp':
        return this.knapp(k.knapp);
      case 'operator':
        return this.operator(k.handling);
      case 'laggBalk': {
        const fel = this.kontrolleraMatt(k.langd, k.bredd, k.hojd);
        if (fel) return { ok: false, fel };
        if (this.balkar.filter((b) => b.plats === 'bord618').length >= 6) return { ok: false, fel: '618-bordet är fullt (6 balkar)' };
        this.laggBalk(k.langd, k.bredd, k.hojd);
        return { ok: true };
      }
      case 'jobb': {
        const j = this.lasBtl(k.namn, k.btl);
        this.jobb.push(j);
        return j.status === 'avvisad' ? { ok: false, fel: j.meddelanden[0] ?? 'jobbet avvisades' } : { ok: true };
      }
      case 'tvinga':
        if (!this.io.har(k.signal)) return { ok: false, fel: `okänd signal: ${k.signal}` };
        this.io.tvinga(k.signal, k.varde ?? undefined);
        return { ok: true };
      case 'fel':
        if (!FELTYPER.some((f) => f.id === k.id)) return { ok: false, fel: `okänt fel: ${k.id}` };
        if (k.aktiv) this.fel.add(k.id);
        else this.fel.delete(k.id);
        return { ok: true };
      case 'parameter':
        try {
          sattParameter(k.namn, k.varde, 'gränssnittet (attrapp)');
          return { ok: true };
        } catch (e) {
          return { ok: false, fel: (e as Error).message };
        }
      case 'handkor': {
        const a = this.axlar.get(k.axel);
        if (!a) return { ok: false, fel: `okänd axel: ${k.axel}` };
        if (!this.lage.hand) return { ok: false, fel: 'Handkörning kräver driftläge Hand' };
        if (!this.lage.drivTill) return { ok: false, fel: 'Drivningen är inte till' };
        if (k.mal < a.min || k.mal > a.max) return { ok: false, fel: `${k.axel}: målet ${k.mal} ligger utanför ${a.min} … ${a.max}` };
        this.startaAxel(k.axel, k.mal);
        return { ok: true };
      }
      case 'hastighet':
      case 'paus':
        return { ok: true };
    }
    return { ok: false, fel: 'okänt kommando' };
  }

  // ── Panel och operatör ─────────────────────────────────────────────────
  private knapp(knapp: string): { ok: boolean; fel?: string } {
    const l = this.lage;
    switch (knapp) {
      case 'styrspanningTill':
        if (this.nodstopp) return { ok: false, fel: 'Nödstopp är intryckt – återställ nödstoppet först' };
        l.styrspanning = true;
        return { ok: true };
      case 'drivTill':
        if (!l.styrspanning) return { ok: false, fel: 'Styrspänningen är inte till' };
        if (this.dorrOppen) return { ok: false, fel: 'Skyddsdörren är öppen' };
        if (!l.drivTill && this.drivVantar === 0) this.drivVantar = this.nu + 4000;
        return { ok: true };
      case 'hand':
        l.hand = true;
        l.automatik = false;
        return { ok: true };
      case 'automatik':
        if (!l.styrspanning) return { ok: false, fel: 'Styrspänningen är inte till' };
        l.hand = false;
        l.automatik = true;
        for (const a of this.axlar.values()) if (a.rorelse) this.stoppaAxel(a);
        return { ok: true };
      case 'zyklusStart':
        if (!l.automatik) return { ok: false, fel: 'Välj driftläge Automatik först' };
        if (!l.drivTill) return { ok: false, fel: 'Drivningen är inte till' };
        if (!this.larm.allesOk()) return { ok: false, fel: 'Fel-larm ligger – åtgärda och kvittera först' };
        this.startad = true;
        this.cykelStopp = false;
        l.zyklusStart = true;
        this.pulsTill = this.nu + 100;
        return { ok: true };
      case 'zyklusStopp':
        this.cykelStopp = true;
        return { ok: true };
      case 'programavbrott':
        this.programavbrott();
        return { ok: true };
      case 'kvittera':
        this.larm.kvittera(this.nu);
        l.kvittera = true;
        this.pulsTill = this.nu + 100;
        for (const t of this.maskiner.values()) {
          t.utlost = false;
          t.sedanKor = this.korTid;
        }
        return { ok: true };
    }
    return { ok: false, fel: `okänd knapp ${knapp}` };
  }

  private operator(h: string): { ok: boolean; fel?: string } {
    switch (h) {
      case 'nodstopp':
        this.nodstopp = true;
        this.lage.styrspanning = false;
        this.lage.drivTill = false;
        this.drivVantar = 0;
        return { ok: true };
      case 'nodstoppAterstall':
        this.nodstopp = false;
        return { ok: true };
      case 'dorrOppna':
        this.dorrOppen = true;
        this.lage.drivTill = false;
        this.drivVantar = 0;
        return { ok: true };
      case 'dorrStang':
        this.dorrOppen = false;
        return { ok: true };
      case 'balkVand': {
        const b = this.balkar.find((x) => x.plats === 'bord618' || x.plats === 'rullbana610');
        if (!b) return { ok: false, fel: 'Ingen balk på 618-bordet eller rullbanan att vända' };
        b.vand = !b.vand;
        const [br, ho] = [b.bredd, b.hojd];
        b.bredd = ho;
        b.hojd = br;
        return { ok: true };
      }
      case 'balkTaBort': {
        const ordning: Balk['plats'][] = ['linje', 'rullbana610', 'bord710', 'bord618'];
        for (const plats of ordning) {
          const kandidater = this.balkar.filter((b) => b.plats === plats);
          const b = plats === 'bord618' ? kandidater[kandidater.length - 1] : kandidater[0];
          if (b) {
            this.taBort(b);
            return { ok: true };
          }
        }
        return { ok: false, fel: 'Ingen balk att ta bort' };
      }
    }
    return { ok: false, fel: `okänd handling ${h}` };
  }

  private taBort(b: Balk): void {
    this.balkar = this.balkar.filter((x) => x !== b);
    this.koppling.delete(b.id);
    if (this.ram === b) this.ram = null;
    if (this.flyttV?.balk === b) this.flyttV = null;
  }

  private programavbrott(): void {
    this.startad = false;
    this.cykelStopp = false;
    this.m.clear();
    this.koppling.clear();
    this.flyttV = null;
    this.ram = null;
    this.stangd210 = false;
    this.vantarPaBalkSedan = -1;
    for (const [namn, t] of this.maskiner) {
      t.aktivt = this.beskrivning.get(namn)!.start;
      t.sedan = this.nu;
      t.sedanKor = this.korTid;
      t.utlost = false;
    }
    for (const a of this.axlar.values()) this.stoppaAxel(a);
    for (const s of this.spindlar.values()) s.borvarv = 0;
    for (const b of this.balkar) b.hallsAv = [];
    for (const j of this.jobb) if (j.status === 'pågår') j.status = 'kö';
    this.skript = this.huvudskript();
    this.vantar = null;
    this.lage.programavbrott = true;
    this.pulsTill = this.nu + 100;
    this.sattSekvens('VILA', 'Programavbrott – tryck Zyklus Start', false);
  }

  // ── Cykeln ─────────────────────────────────────────────────────────────
  private steg(): void {
    this.nu += DT;
    this.cykler++;
    const l = this.lage;
    if (this.nu >= this.pulsTill) {
      l.zyklusStart = false;
      l.kvittera = false;
      l.programavbrott = false;
    }
    if (this.drivVantar && this.nu >= this.drivVantar) {
      this.drivVantar = 0;
      if (l.styrspanning && !this.dorrOppen && !this.nodstopp) l.drivTill = true;
    }
    this.overvaka();
    const orsak: string[] = [];
    if (this.nodstopp) orsak.push('Nödstopp');
    if (this.dorrOppen) orsak.push('Skyddsdörr öppen');
    if (!l.styrspanning) orsak.push('Styrspänning från');
    else if (!l.drivTill) orsak.push(this.drivVantar ? 'Drivning startar (4 s)' : 'Drivning från');
    if (!this.larm.allesOk()) orsak.push('Fel-larm ligger');
    if (this.cykelStopp) orsak.push('Cykelstopp');
    if (l.hand) orsak.push('Driftläge Hand');
    l.allesOk = this.larm.allesOk() && l.drivTill;
    l.feedhold.aktiv = orsak.length > 0;
    l.feedhold.orsak = orsak;

    const sekvensFar = this.startad && l.automatik && !l.feedhold.aktiv;
    const rorelseFar = l.drivTill && !this.nodstopp && !this.dorrOppen && (l.hand || sekvensFar);
    if (sekvensFar) this.korTid += DT;
    this.fysik(rorelseFar, sekvensFar);
    if (this.startad && l.automatik && !l.hand) this.korSkript();
    this.skrivIo();
  }

  private korSkript(): void {
    for (let i = 0; i < 16; i++) {
      if (this.vantar && !this.vantar()) return;
      const r = this.skript.next();
      if (r.done) {
        this.skript = this.huvudskript();
        this.vantar = null;
        return;
      }
      this.vantar = r.value;
    }
  }

  private overvaka(): void {
    const nu = this.nu;
    this.larm.villkor('017/4', this.nodstopp, nu);
    this.larm.villkor('012/25', this.dorrOppen, nu);
    this.larm.villkor('001/5', this.fel.has('luft.tryckfall'), nu, 'S3061 tryckvakt');
    const x1 = this.axlar.get('X1')!;
    x1.fel = this.fel.has('X1.slapfel');
    this.larm.villkor('470/15', x1.fel, nu, 'X1 släpfel > 20 mm');
    this.larm.villkor('131/8', nu < this.varvtalsvarningTill, nu, 'S1 under 95 % av börvarvtal');
    const iLinjen = this.balkar.some((b) => b.plats === 'linje' || b.plats === 'rullbana610') && !this.startad;
    this.larm.villkor('WBZ/10', iLinjen, nu);
    // 618/2: tvärtransporten tom när 618 väntar på balk
    const m618 = this.maskiner.get('618 Tvärtransport')!;
    this.larm.villkor('618/2', m618.aktivt === 'S100' && nu - m618.sedan > 10000, nu, '618 S100 väntar på balk > 10 s');
    // Tidsgränser i tillståndsmaskinerna: självhållande larm löses ut en gång per tillstånd.
    for (const [namn, t] of this.maskiner) {
      const def = this.beskrivning.get(namn)!.tillstand.find((s) => s.id === t.aktivt);
      const tgr = def?.tidsgrans;
      if (!tgr?.larm || tgr.larm === '618/2' || t.utlost) continue;
      if (this.korTidI(t) >= tgr.ms) {
        t.utlost = true;
        this.larm.utlos(tgr.larm, nu, `${namn} ${def?.steg ?? def?.id}: tidsgräns ${tgr.ms} ms`);
      }
    }
  }

  /** Tid i tillståndet räknat i körtid (står still vid feedhold), som en TON som bara går i drift. */
  private korTidI(t: { sedanKor: number }): number {
    return this.korTid - t.sedanKor;
  }

  private fysik(rorelseFar: boolean, sekvensFar: boolean): void {
    for (const a of this.axlar.values()) {
      if (!a.rorelse) continue;
      if (!rorelseFar || a.fel) continue;
      const v = Math.min(a.vmax, a.namn.startsWith('C') || a.namn.startsWith('A') ? 180 : a.vmax) * (a.namn === 'X1' || a.namn === 'X2' ? 0.9 : 0.6);
      const s = (v * DT) / 1000;
      const d = a.mal - a.ist;
      if (Math.abs(d) <= s) {
        a.ist = a.mal;
        a.rorelse = false;
        a.klar = true;
      } else a.ist += Math.sign(d) * s;
    }
    for (const s of this.spindlar.values()) {
      const mal = this.fel.has('111.varvtal') && s === this.spindlar.get('S3') ? Math.min(s.borvarv, 9000) : s.borvarv;
      const steg = (s.ramp * DT) / 1000;
      const d = mal - s.ist;
      s.ist = Math.abs(d) <= steg ? mal : s.ist + Math.sign(d) * steg;
    }
    // Balkar som hålls av X1/X2 följer griparen (bara när 210 är öppen).
    for (const b of this.balkar) {
      const k = this.koppling.get(b.id);
      if (!k) continue;
      if (this.stangd210 && b.hallsAv.includes('210')) continue;
      b.u = axelTillLinje(G, k.axel, this.axlar.get(k.axel)!.ist) + k.offset;
    }
    if (this.flyttV && sekvensFar && !(this.flyttV.band && this.fel.has('618.band_stannar'))) {
      const f = this.flyttV;
      const s = (f.hast * DT) / 1000;
      const d = f.mal - f.balk.v;
      if (Math.abs(d) <= s) {
        f.balk.v = f.mal;
        this.flyttV = null;
      } else f.balk.v += Math.sign(d) * s;
    }
  }

  private skrivIo(): void {
    const io = this.io;
    for (const a of this.axlar.values()) {
      io.skriv(ax(a.namn, 'IST'), Math.round(a.ist * 10) / 10);
      io.skriv(ax(a.namn, 'MAL'), a.mal);
      io.skriv(ax(a.namn, 'RORELSE'), a.rorelse);
      io.skriv(ax(a.namn, 'KLAR'), a.klar);
      io.skriv(ax(a.namn, 'REDO'), this.lage.drivTill && !a.fel);
      io.skriv(ax(a.namn, 'FEL'), a.fel);
      io.skriv(ax(a.namn, 'FRIGIV'), this.lage.drivTill);
    }
    const s3 = this.spindlar.get('S3')!;
    io.skriv(sp('S3', 'IST'), Math.round(s3.ist));
    io.skriv(sp('S3', 'BORVARV'), s3.borvarv);
    io.skriv(sp('S3', 'START'), s3.borvarv > 0);
    io.skriv(sp('S3', 'UPPNATT'), s3.borvarv > 0 && Math.abs(s3.ist - s3.borvarv) < 50);
    io.skriv(sp('S3', 'STILLA'), s3.ist < 1);
    io.skriv(sp('S3', 'REDO'), this.lage.drivTill);
    const tacker = (u: number) => this.balkar.some((b) => (b.plats === 'linje' || b.plats === 'rullbana610') && b.u >= u && b.u - b.langd <= u);
    io.skriv('IX_24V_G2_210_B526', tacker(U_B526));
    io.skriv('IX_24V_Z2_610_B523', tacker(U_B523));
    io.skriv('IX_24V_Q2_618_B512', this.balkar.some((b) => b.plats === 'bord618' && b.v < 450));
    io.skriv('IX_24V_Q2_618_B513', this.balkar.some((b) => b.plats === 'rullbana610'));
    io.skriv('IX_24V_Y2_710_B553', !this.balkar.some((b) => b.plats === 'linje' && b.u >= 19000 && b.u - b.langd <= 19000));
    const x1Spand = this.balkar.some((b) => this.koppling.get(b.id)?.axel === 'X1');
    io.skriv('IX_24V_Z2_610_S511', x1Spand);
    io.skriv('IX_24V_Z2_610_S512', !x1Spand);
    io.skriv('QX_24N_Z2_610_Y511', x1Spand);
    io.skriv('QX_24N_Z2_610_Y512', !x1Spand);
    io.skriv('IX_24V_G2_210_S511', !this.stangd210);
    io.skriv('QX_24N_G2_210_Y512', this.stangd210);
    io.skriv('QX_24N_G2_210_Y511', !this.stangd210);
    io.skriv('QX_24N_G2_210_Y514', this.stangd210);
    io.skriv('QX_24N_G2_210_Y515', this.stangd210);
    io.skriv('IW_24V_GA_210_A546', this.stangd210 ? Math.round((this.matt.bredd - 30) * 65.5) : 0);
    io.skriv('IW_24V_GA_210_A541', this.stangd210 ? Math.round((this.matt.hojd + 85) * 65.5) : 0);
    const x2Spand = this.balkar.some((b) => this.koppling.get(b.id)?.axel === 'X2');
    io.skriv('IX_24V_Y2_710_S513', !x2Spand);
    io.skriv('IX_24V_Y2_710_S515', !x2Spand);
    io.skriv('QX_24N_Y2_710_Y514', x2Spand);
    io.skriv('QX_24N_Y2_710_Y516', x2Spand);
    io.skriv('IX_24V_G2_001_S3061', !this.fel.has('luft.tryckfall'));
    const m618 = this.maskiner.get('618 Tvärtransport')!.aktivt;
    io.skriv('QX_24N_Q2_618_K105', m618 === 'S110');
    io.skriv('QX_24N_Q2_618_Y521', m618 === 'S110');
    io.skriv('QX_24N_Q2_618_Y522', m618 === 'S120');
    io.skriv('LFB_IOLinkMultiController.INB_ButtonBackLight.6', this.lage.styrspanning);
    io.skriv('LFB_IOLinkMultiController.INB_ButtonBackLight.0', this.lage.drivTill);
    io.skriv('LFB_IOLinkMultiController.INB_ButtonBackLight.2', this.startad && !this.lage.feedhold.aktiv);
    io.skriv('LFB_IOLinkMultiController.INB_ButtonBackLight.3', this.cykelStopp);
    io.skriv('LFB_IOLinkMultiController.INB_ButtonBackLight.4', !this.larm.allesOk());
    io.skriv('LFB_IOLinkMultiController.OUTX_EmergencyStop', this.nodstopp);
  }

  // ── Hjälp ──────────────────────────────────────────────────────────────
  private axel(n: string): AxelT {
    return this.axlar.get(n)!;
  }

  private startaAxel(n: string, mal: number): void {
    const a = this.axel(n);
    a.mal = Math.min(Math.max(mal, a.min), a.max);
    a.klar = Math.abs(a.mal - a.ist) < 0.05;
    a.rorelse = !a.klar;
  }

  private stoppaAxel(a: AxelT): void {
    a.mal = a.ist;
    a.rorelse = false;
    a.klar = true;
  }

  private satt(maskin: string, tillstand: string): void {
    const t = this.maskiner.get(maskin)!;
    if (t.aktivt === tillstand) return;
    t.aktivt = tillstand;
    t.sedan = this.nu;
    t.sedanKor = this.korTid;
    t.utlost = false;
  }

  private sattSekvens(steg: string, text: string, aktiv = true): void {
    this.sekvens.steg = steg;
    this.sekvens.text = text;
    this.sekvens.aktiv = aktiv;
    this.satt('Sekvens', steg);
  }

  private mBegar(m: number): void {
    if (!this.m.has(m)) this.m.set(m, { kom: this.nu, kvitterad: false });
  }

  private *vantaMs(ms: number): Skript {
    const t = this.korTid + ms;
    yield () => this.korTid >= t;
  }

  private *kor(axlar: Record<string, number>): Skript {
    for (const [a, v] of Object.entries(axlar)) this.startaAxel(a, v);
    yield () => Object.keys(axlar).every((a) => this.axel(a).klar);
  }

  /** M-funktion: begär, vänta på kvittensvillkoret, släpp. */
  private *mFunktion(m: number, ms: number, villkor: Vanta = () => true): Skript {
    this.mBegar(m);
    yield* this.vantaMs(ms);
    yield villkor;
    this.m.get(m)!.kvitterad = true;
    yield* this.vantaMs(40);
    this.m.delete(m);
  }

  private laggBalk(langd: number, bredd: number, hojd: number): void {
    const pa = this.balkar.filter((b) => b.plats === 'bord618');
    const v = 700 + pa.length * 450;
    this.balkar.push({
      id: `B${++this.balkNr}`,
      langd,
      bredd,
      hojd,
      plats: 'bord618',
      u: 13700,
      v,
      hallsAv: [],
      vand: false,
      utfort: [],
    });
  }

  private kontrolleraMatt(l: number, b: number, h: number): string | null {
    const p = (n: string, std: number) => {
      try {
        return param(n);
      } catch {
        return std;
      }
    };
    if (l > p('MAX_BALKLANGD', 14800)) return `Längden ${l} mm är över största längd ${p('MAX_BALKLANGD', 14800)} mm`;
    if (l < 500) return 'Längden måste vara minst 500 mm';
    if (b > p('MAX_BALKBREDD', 455)) return `Bredden ${b} mm är över största bredd ${p('MAX_BALKBREDD', 455)} mm`;
    if (h > p('MAX_BALKHOJD', 200)) return `Höjden ${h} mm är över största höjd ${p('MAX_BALKHOJD', 200)} mm`;
    if (b < 20 || h < 20) return 'Bredd och höjd måste vara minst 20 mm';
    return null;
  }

  private nastaDel(): Del | null {
    for (const j of this.jobb) {
      if (j.status !== 'kö' && j.status !== 'pågår') continue;
      const del = j.delar.find((d) => d.klara < d.antal);
      if (del) return { jobb: j, del };
      j.status = 'klar';
      j.meddelanden.push(`Klart vid ${tidText(this.nu)}`);
    }
    return null;
  }

  private demojobb(): JobbStatus {
    return {
      id: `J${this.jobbNr++}`,
      namn: 'Demo takstol (attrapp).btl',
      status: 'kö',
      delar: [
        { id: 'D1', namn: '1 Sparre', langd: 3200, bredd: 45, hojd: 170, antal: 4, klara: 0, varningar: [] },
        { id: 'D2', namn: '2 Hammarband', langd: 4800, bredd: 45, hojd: 170, antal: 2, klara: 0, varningar: [] },
        { id: 'D3', namn: '3 Kortling', langd: 1500, bredd: 45, hojd: 170, antal: 3, klara: 0, varningar: ['Kort del: X2 griper 250 mm från änden'] },
      ],
      meddelanden: ['Demojobb i attrappen – upprepas när det är klart'],
    };
  }

  private lasBtl(namn: string, text: string): JobbStatus {
    const delar: JobbStatus['delar'] = [];
    let cur: JobbStatus['delar'][number] | null = null;
    const varde = (rad: string) => rad.slice(rad.indexOf(':') + 1).trim().replace(/^"|"$/g, '');
    for (const rad of text.split(/\r?\n/)) {
      const t = rad.trim();
      if (/^\[PART\]/i.test(t)) {
        cur = { id: `D${delar.length + 1}`, namn: `Del ${delar.length + 1}`, langd: 0, bredd: 0, hojd: 0, antal: 1, klara: 0, varningar: [] };
        delar.push(cur);
        continue;
      }
      if (/^\[/.test(t) && !/^\[PROCESS/i.test(t)) cur = null;
      if (!cur) continue;
      const key = t.split(':')[0].trim().toUpperCase();
      const n = Number(varde(t).replace(',', '.'));
      if (key === 'LENGTH' && Number.isFinite(n)) cur.langd = n;
      else if (key === 'WIDTH' && Number.isFinite(n)) cur.bredd = n;
      else if (key === 'HEIGHT' && Number.isFinite(n)) cur.hojd = n;
      else if (key === 'COUNT' && Number.isFinite(n)) cur.antal = Math.max(1, Math.round(n));
      else if (key === 'DESIGNATION') cur.namn = `${cur.id.slice(1)} ${varde(t)}`;
      else if (key === 'SINGLEMEMBERNUMBER') cur.namn = `${varde(t)} ${cur.namn.replace(/^Del \d+$/, '')}`.trim();
    }
    const j: JobbStatus = { id: `J${this.jobbNr++}`, namn, status: 'kö', delar, meddelanden: [] };
    if (!delar.length) {
      j.status = 'avvisad';
      j.meddelanden.push('Inga [PART]-avsnitt hittades i filen (attrappens enkla BTL-läsare)');
      return j;
    }
    for (const d of delar) {
      const fel = this.kontrolleraMatt(d.langd, d.bredd, d.hojd);
      if (fel) d.varningar.push(fel);
      let minB = 50;
      try {
        minB = param('MIN_BALKBREDD_JOBB');
      } catch {
        /* standard */
      }
      if (d.bredd > 0 && d.bredd < minB) d.varningar.push(`Bredden ${d.bredd} mm är under minsta bredd ${minB} mm`);
    }
    j.meddelanden.push(`${delar.length} delar inlästa av attrappen (${text.length} tecken)`);
    return j;
  }

  private anpassaLarm(): void {
    const l = this.larm;
    const def = (k: string, andra: Partial<LarmDef>) => l.definiera({ ...l.definition(k), ...andra });
    def('618/12', { sjalvhallande: true, orsak: 'Balken nådde inte stoppet (B512) inom tidsgränsen', atgard: 'Kontrollera bandet och balken på 618, kvittera' });
    def('618/2', { orsak: 'Ingen balk på tvärtransporten när 610 begär en (M470) inom 10 s', atgard: 'Lägg en balk på 618-bordet' });
    def('017/4', { sjalvhallande: true });
    def('012/25', { orsak: 'Skyddsdörren är öppen – drivningen är spärrad av säkerhetskretsen', atgard: 'Stäng dörren, slå till drivningen och kvittera' });
    def('210/16', { sjalvhallande: true, orsak: 'Uppmätt bredd skiljer mer än toleransen från jobbets mått', atgard: 'Kontrollera balken och jobbet, kvittera' });
    def('610/2', { sjalvhallande: true, orsak: 'S511 "spänd" kom inte inom tidsgränsen', atgard: 'Kontrollera griparen och givaren S511, kvittera' });
    def('710/3', { sjalvhallande: true });
    def('111/8', { sjalvhallande: true, orsak: 'S3 nådde inte börvarvtalet inom tidsgränsen', atgard: 'Kontrollera spindeln och verktyget, kvittera' });
    def('131/8', { kategori: 'varning', orsak: 'Sågens varvtal sjönk under belastning', atgard: 'Ingen åtgärd om det går över; minska matningen om det upprepas' });
    def('470/15', { sjalvhallande: true, orsak: 'Släpfelet på X1 överskred gränsen', atgard: 'Kontrollera axeln (mekanik, last), kvittera' });
    l.definiera({
      nyckel: 'WBZ/10',
      mu: 'WBZ',
      nr: 10,
      kategori: 'varning',
      sjalvhallande: false,
      textSv: 'Balk kvar i linjen efter programavbrott',
      textDe: '(eget larm – finns inte hos Weinmann)',
      orsak: 'Sekvensen avbröts med balk i maskinen',
      atgard: 'Ta bort balken (operatörshandling) och tryck Zyklus Start',
    });
  }

  // ── Sekvensen (skript) ──────────────────────────────────────────────────
  private *huvudskript(): Skript {
    if (this.balkar.some((b) => b.plats === 'linje' || b.plats === 'rullbana610')) {
      this.sattSekvens('TOM', 'Ta bort balken som ligger kvar i linjen');
      yield () => !this.balkar.some((b) => b.plats === 'linje' || b.plats === 'rullbana610');
    }
    this.sattSekvens('VILA', 'Parkerar axlarna');
    yield* this.kor({ X1: PARK.X1, X2: PARK.X2, Y1: PARK.Y1, Z1: PARK.Z1, Z2: PARK.Z2 });
    for (;;) {
      this.sattSekvens('VILA', 'Väntar på jobb');
      this.sekvens.jobb = undefined;
      this.sekvens.del = undefined;
      yield () => this.nastaDel() !== null || this.jobb.every((j) => j.status !== 'kö' && j.status !== 'pågår');
      let nasta = this.nastaDel();
      if (!nasta) {
        // Attrappen upprepar demojobbet så att något alltid händer.
        yield* this.vantaMs(8000);
        if (!this.nastaDel()) this.jobb.push(this.demojobb());
        if (this.jobb.length > 12) this.jobb.splice(0, this.jobb.length - 12);
        continue;
      }
      while (nasta) {
        const { jobb, del } = nasta;
        jobb.status = 'pågår';
        this.sekvens.jobb = jobb.namn;
        this.sekvens.del = del.namn;
        if (this.ram && (this.ram.bredd !== del.bredd || this.ram.hojd !== del.hojd || this.ram.langd < del.langd + 805)) yield* this.restbitUt();
        if (!this.ram) yield* this.hamtaBalk(del);
        if (this.ram && this.ram.langd >= del.langd + 805) {
          yield* this.bearbetaDel(del);
          del.klara++;
        } else if (this.ram) {
          if (!this.framkapad) {
            del.varningar.push(`Råämnet ${this.ram.langd} mm räcker inte för delen (${del.langd} + 805 mm) – hoppas över`);
            del.klara = del.antal;
          } else jobb.meddelanden.push(`${del.namn}: resten ${Math.round(this.ram.langd)} mm räcker inte – restbit ut`);
          yield* this.restbitUt();
        }
        const tot = jobb.delar.reduce((s, d) => s + d.antal, 0);
        const klara = jobb.delar.reduce((s, d) => s + d.klara, 0);
        this.sekvens.procent = Math.round((100 * klara) / Math.max(tot, 1));
        nasta = this.nastaDel();
        if (!nasta || nasta.jobb !== jobb) {
          if (this.ram) yield* this.restbitUt();
          if ((jobb.status as JobbStatus['status']) !== 'klar') {
            jobb.status = 'klar';
            jobb.meddelanden.push(`Klart vid ${tidText(this.nu)}`);
          }
          nasta = this.nastaDel();
        }
      }
    }
  }

  private *hamtaBalk(del: JobbStatus['delar'][number]): Skript {
    this.sattSekvens('IN', 'Begär balk från 618 (M470)');
    this.satt('618 Tvärtransport', 'S100');
    this.mBegar(470);
    const harBalk = () => this.balkar.some((b) => b.plats === 'bord618');
    if (!harBalk()) {
      // Attrappen fyller på bordet efter 14 s (618/2 hinner komma efter 10 s och gå igen).
      const t = this.nu + 14000;
      yield () => {
        if (this.nu >= t && !harBalk()) this.laggBalk(12000, del.bredd || 45, del.hojd || 170);
        return harBalk();
      };
    }
    const b = this.balkar.filter((x) => x.plats === 'bord618').sort((x, y) => x.v - y.v)[0];
    this.satt('618 Tvärtransport', 'S110');
    this.flyttV = { balk: b, mal: 0, hast: 450, band: true };
    // Övriga balkar flyttar fram en plats.
    yield () => this.flyttV === null || b.v <= 0;
    this.satt('618 Tvärtransport', 'S120');
    yield* this.vantaMs(900);
    b.plats = 'rullbana610';
    for (const [i, x] of this.balkar.filter((y) => y.plats === 'bord618').sort((p, q) => p.v - q.v).entries()) x.v = 700 + i * 450;
    this.m.get(470)!.kvitterad = true;
    this.satt('618 Tvärtransport', 'S130');
    yield* this.vantaMs(200);
    this.m.delete(470);
    this.satt('618 Tvärtransport', 'S000');

    this.satt('610 Inmatning X1', 'S100');
    this.sattSekvens('IN', 'X1 kör till balkens slut');
    yield* this.kor({ X1: linjeTillAxel(G, 'X1', b.u - b.langd) });
    this.satt('610 Inmatning X1', 'S110');
    this.sattSekvens('IN', 'X1 spänner (M458)');
    yield* this.mFunktion(458, 600, () => !this.fel.has('610.gripare_fastnar'));
    this.koppling.set(b.id, { axel: 'X1', offset: b.u - axelTillLinje(G, 'X1', this.axel('X1').ist) });
    b.hallsAv = ['X1'];
    b.plats = 'linje';
    this.ram = b;
    this.framkapad = false;

    this.satt('610 Inmatning X1', 'S120');
    this.sattSekvens('MAT', 'Mätfärd mot B526 (G100)');
    yield* this.mFunktion(465, 100);
    yield* this.kor({ X1: linjeTillAxel(G, 'X1', U_B526 - b.langd) });
    yield* this.mFunktion(285, 150);
    this.satt('610 Inmatning X1', 'S130');
    yield* this.spann210();
    const tol = (() => {
      try {
        return param('MATTTOLERANS');
      } catch {
        return 10;
      }
    })();
    if (del.bredd && Math.abs(this.matt.bredd - del.bredd) > tol) {
      this.larm.utlos('210/16', this.nu, `uppmätt ${this.matt.bredd.toFixed(1)} mm, jobbet ${del.bredd} mm (±${tol})`);
    }
  }

  private *spann210(): Skript {
    const b = this.ram!;
    this.satt('210 Huvudspänning', 'S110');
    yield* this.mFunktion(292, 600);
    this.stangd210 = true;
    b.hallsAv = [...new Set([...b.hallsAv, '210' as const])];
    this.satt('210 Huvudspänning', 'S120');
    yield* this.mFunktion(295, 500);
    this.satt('210 Huvudspänning', 'S130');
    yield* this.mFunktion(298, 200);
    this.matt = { bredd: b.bredd + (this.fel.has('210.matning_fel') ? 15 : 0) + 0.3, hojd: b.hojd - 0.4 };
    this.satt('210 Huvudspänning', 'S140');
  }

  private *oppna210(): Skript {
    if (!this.stangd210) return;
    this.satt('210 Huvudspänning', 'S200');
    yield* this.vantaMs(350);
    this.stangd210 = false;
    if (this.ram) this.ram.hallsAv = this.ram.hallsAv.filter((h) => h !== '210');
    this.satt('210 Huvudspänning', 'S000');
  }

  /** Ändra balkens u utan att griparen flyttar (kap i framänden). */
  private flyttaU(b: Balk, d: number): void {
    b.u += d;
    const k = this.koppling.get(b.id);
    if (k) k.offset += d;
  }

  /** Flytta råämnet så att dess framkant hamnar på u = front. */
  private *positionera(front: number): Skript {
    const b = this.ram!;
    yield* this.oppna210();
    this.sattSekvens('BEARB', `Positionerar (framkant ${Math.round(front)} mm)`);
    const offset = this.koppling.get(b.id)?.offset ?? b.langd;
    yield* this.kor({ X1: linjeTillAxel(G, 'X1', front - offset) });
    yield* this.spann210();
  }

  private *borra(posFranFram: number[]): Skript {
    const b = this.ram!;
    const s3 = this.spindlar.get('S3')!;
    this.satt('111 Frässpindel', 'S100');
    this.mBegar(3);
    s3.borvarv = 18000;
    yield () => s3.ist >= 17950;
    this.m.get(3)!.kvitterad = true;
    yield* this.vantaMs(40);
    this.m.delete(3);
    for (const [i, p] of posFranFram.entries()) {
      if (i > 0 || Math.abs(b.u - p - U_SPINDEL) > 1) {
        this.satt('111 Frässpindel', 'S110');
        yield* this.kor({ Z2: 753 });
        yield* this.positionera(U_SPINDEL + p);
      }
      this.satt('111 Frässpindel', 'S110');
      this.sattSekvens('BEARB', `Borrar hål ${i + 1}/${posFranFram.length}`);
      yield* this.kor({ Y1: linjeTillAxel(G, 'Y1', b.bredd / 2), Z2: 300 });
      this.satt('111 Frässpindel', 'S120');
      yield* this.kor({ Z2: 90 });
      b.utfort.push({ tid: this.nu, typ: 'borrning', u: p, detalj: `Ø12 genom, ${p} mm från början` });
      this.satt('111 Frässpindel', 'S130');
      yield* this.kor({ Z2: 753 });
    }
    this.satt('111 Frässpindel', 'S140');
    this.mBegar(5);
    s3.borvarv = 0;
    yield* this.vantaMs(300);
    this.m.get(5)!.kvitterad = true;
    yield* this.vantaMs(40);
    this.m.delete(5);
    this.satt('111 Frässpindel', 'S000');
    yield* this.kor({ Y1: PARK.Y1 });
  }

  /** Kapa vid sågen. Framkanten ska stå på U_SAG + längd. Returnerar inget; delningen görs av anroparen. */
  private *saga(): Skript {
    const b = this.ram!;
    const s1 = this.spindlar.get('S1')!;
    this.satt('131 Såg', 'S100');
    s1.borvarv = 2800;
    yield* this.kor({ Y1: linjeTillAxel(G, 'Y1', b.bredd / 2), Z1: 870 });
    yield () => s1.ist >= 2790;
    this.satt('131 Såg', 'S110');
    this.sattSekvens('BEARB', 'Sågar');
    this.kapNr++;
    if (this.kapNr % 4 === 0) this.varvtalsvarningTill = this.nu + 2500;
    yield* this.kor({ Z1: 420 });
    this.satt('131 Såg', 'S120');
    yield* this.kor({ Z1: 870 });
    s1.borvarv = 0;
    this.satt('131 Såg', 'S000');
  }

  private *bearbetaDel(del: JobbStatus['delar'][number]): Skript {
    if (!this.framkapad) {
      yield* this.positionera(U_SAG + 20);
      yield* this.saga();
      this.ram!.langd -= 20 + KERF;
      this.flyttaU(this.ram!, -(20 + KERF));
      this.ram!.utfort.push({ tid: this.nu, typ: 'kap', u: 0, detalj: 'Framkap 20 mm' });
      this.framkapad = true;
    }
    const L = del.langd;
    const hal = L >= 1200 ? [300, L - 300] : [L / 2];
    yield* this.borra(hal);
    yield* this.positionera(U_SAG + L);
    // X2 griper delen innan snittet
    this.sattSekvens('UT', 'X2 kör till delen');
    const front = this.ram!.u;
    this.satt('710 Utmatning X2', 'S100');
    yield* this.kor({ X2: linjeTillAxel(G, 'X2', front - Math.min(250, L / 2)) });
    this.satt('710 Utmatning X2', 'S110');
    yield* this.mFunktion(372, 500);
    yield* this.mFunktion(375, 400);
    this.satt('710 Utmatning X2', 'S115');
    yield* this.saga();
    // Dela råämnet
    const r = this.ram!;
    const delBalk: Balk = {
      id: `${r.id}-${++this.delNr}`,
      langd: L,
      bredd: r.bredd,
      hojd: r.hojd,
      plats: 'linje',
      u: r.u,
      v: r.v,
      hallsAv: ['X2'],
      vand: r.vand,
      utfort: [...r.utfort.filter((x) => x.u <= L && x.typ !== 'kap'), { tid: this.nu, typ: 'kap', u: L, detalj: `Kap ${L} mm` }],
    };
    r.utfort = r.utfort.filter((x) => x.u > L).map((x) => ({ ...x, u: x.u - L - KERF }));
    r.langd -= L + KERF;
    this.flyttaU(r, -(L + KERF));
    this.balkar.push(delBalk);
    this.koppling.set(delBalk.id, { axel: 'X2', offset: delBalk.u - axelTillLinje(G, 'X2', this.axel('X2').ist) });
    yield* this.utDel(delBalk);
  }

  private *utDel(d: Balk): Skript {
    this.satt('710 Utmatning X2', 'S120');
    this.sattSekvens('UT', `Drar ut ${d.langd} mm`);
    const x2 = this.axel('X2');
    for (let varv = 0; varv < 10; varv++) {
      const behov = U_UT - (d.u - d.langd);
      if (behov <= 0) break;
      const mal = Math.min(x2.ist + behov + 50, x2.max);
      yield* this.kor({ X2: mal });
      if (U_UT - (d.u - d.langd) <= 0) break;
      // Efterfattning: lossa, åter, spänn
      this.satt('710 Utmatning X2', 'S125');
      yield* this.mFunktion(370, 300);
      this.koppling.delete(d.id);
      const tillbaka = Math.max(x2.min, linjeTillAxel(G, 'X2', Math.max(d.u - d.langd + 300, axelTillLinje(G, 'X2', x2.ist) - 2500)));
      yield* this.kor({ X2: tillbaka });
      yield* this.mFunktion(372, 400);
      this.koppling.set(d.id, { axel: 'X2', offset: d.u - axelTillLinje(G, 'X2', x2.ist) });
      this.satt('710 Utmatning X2', 'S120');
    }
    this.satt('710 Utmatning X2', 'S130');
    this.sattSekvens('UT', 'Avlägger på 710-bordet');
    yield* this.mFunktion(370, 250);
    yield* this.mFunktion(373, 200);
    this.koppling.delete(d.id);
    d.hallsAv = [];
    d.plats = 'bord710';
    const paBordet = this.balkar.filter((b) => b.plats === 'bord710' && b !== d);
    for (const b of paBordet) b.v += 380;
    this.flyttV = { balk: d, mal: 500, hast: 600, band: false };
    yield () => this.flyttV === null;
    // Bordet rymmer 5 – äldsta tas ut (operatören plockar).
    for (const b of this.balkar.filter((x) => x.plats === 'bord710' && x.v > 500 + 4 * 380)) this.taBort(b);
    this.satt('710 Utmatning X2', 'S140');
    yield* this.kor({ X2: PARK.X2 });
    this.satt('710 Utmatning X2', 'S000');
  }

  private *restbitUt(): Skript {
    const r = this.ram;
    if (!r) return;
    this.sattSekvens('REST', `Restbit ${Math.round(r.langd)} mm ut`);
    yield* this.oppna210();
    // X1 trycker fram så långt det går
    yield* this.kor({ X1: this.axel('X1').min + 5 });
    this.satt('710 Utmatning X2', 'S100');
    yield* this.kor({ X2: linjeTillAxel(G, 'X2', Math.max(r.u - 250, U_UT - 150)) });
    if (r.u - 250 < U_UT - 150) yield* this.kor({ X2: linjeTillAxel(G, 'X2', r.u - 100) });
    this.satt('710 Utmatning X2', 'S110');
    yield* this.mFunktion(372, 400);
    this.satt('610 Inmatning X1', 'S140');
    yield* this.mFunktion(475, 300);
    this.koppling.set(r.id, { axel: 'X2', offset: r.u - axelTillLinje(G, 'X2', this.axel('X2').ist) });
    r.hallsAv = ['X2'];
    this.ram = null;
    this.startaAxel('X1', PARK.X1);
    yield* this.utDel(r);
    yield* this.kor({ X1: PARK.X1 });
    this.satt('610 Inmatning X1', 'S000');
  }
}

function tidText(ms: number): string {
  const s = Math.floor(ms / 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

export function skapaAttrapp(): System {
  return new Attrapp();
}
