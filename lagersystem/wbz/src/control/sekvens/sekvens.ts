/**
 * Sekvensen – ersätter NC-makrona t5* (04 §3.1–3.2, 01 §9): kör en jobbplan genom att kommendera axlar
 * (AX.<axel>.*, rorelse.ts) och begära M-funktioner av stationerna över MBuss (GAX_M/GAX_QM-protokollet,
 * 01 §2.4/§10.1). Stationerna äger M-funktionerna; sekvensen använder bara Weinmanns nummer.
 *
 * Tillståndsmaskinen (deklarativ, core/tillstand.ts) har ett tillstånd per makrofas och kör ett råämne
 * (src/job/nastning.ts) i taget, med dess delar efter varandra utan ny inmatning:
 *   VILA → DEL_START → UPPVARMNING → IN (t5Ef_3) → MATFARD1 (t5Ef_3/t5Rt_3) → MATFARD2 (t5Rt_3) → SPANN (t5Rt_3)
 *        → per del: BEARBETNING_X1 (t5Sg_3/t5Bo/t5FrTa/t5Mpl_3) [→ UMKANTEN (t5Uk_3) → BEARBETNING_X1]
 *          [→ OVERLAMNING (t5Uebergeben_3) → BEARBETNING_X2] → UTMATNING (t5Ls_3/t5Bauteil_Abtransport_3)
 *        → REST (t5Abtr_3/t5Abtransport_Rest_3) → DEL_KLAR (råämnet klart)
 *   FEL (eget fel, "PRG_ABORT") → VILA efter kvittering.
 * Faserna körs i planens ordning (plan.faser, övergångarna ur FASFOLJD i plan.ts). Inom varje fas körs
 * instruktionerna i ordning; varje instruktion bär makro + N-rad (src/job/plan.ts) och syns i status().steg.
 * Operatörens uppgifter (vända balken före inmatningen eller mitt i delen, t5Uk_3 TXT32271 + M277) visas i
 * status().operator tills M277 är kvitterad med Zyklus Start.
 *
 * Regler:
 *  - Start i Automatik med Zyklus Start (01 §2.5), därefter delarna i följd som ett NC-program.
 *  - Feedhold: AX.*.STOPP = c.lage.feedhold.aktiv (axel.ts).
 *  - Larm av kategori fel (c.lage.allesOk falskt) eller Automatik av: paus (STOPP på alla axlar, M ligger
 *    kvar som hos NC); fortsätter efter Zyklus Start när allt är OK igen.
 *  - Programavbrott: AVBRYT på axlarna, spindeln av, alla M släpps (MBuss.rensa), sekvensen till VILA.
 *  - Eget fel (mätfärd misslyckas, rålängd för kort, axelfel, kollisionsrisk, M utan ägare): larm WBZ/94x,
 *    säkert läge som vid programavbrott, tillståndet FEL tills kvittering.
 *  - Synktyp ur cnc\m1 (04 §9): MOS-funktioner (M268, M219 …) begärs en scan utan att vänta på kvittens.
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { LarmDef } from '../../core/larm.ts';
import { Tillstandsmaskin, type TillstandDef } from '../../core/tillstand.ts';
import { sp, type AxelNamn } from '../../core/axel.ts';
import type { MBuss } from '../mbuss.ts';
import type { JobbStatus } from '../../server/protokoll.ts';
import { kollisionsfri } from '../kollision.ts';
import { lasBtl } from '../../job/btl.ts';
import { arWup, wupTillBtl } from '../../job/wup-las.ts';
import { arMpr, mprTillBtl } from '../../job/mpr-las.ts';
import type { Del } from '../../job/del.ts';
import { valideraFil } from '../../job/validera.ts';
import { aterstaende, nasta as nastaRamnen, type Ramne } from '../../job/nastning.ts';
import { amnenFor, kilarPerAmne } from '../../job/kilpar.ts';
import {
  FASFOLJD,
  M_UNDERFLUR,
  M_VEKTOR,
  M_VERKTYGSBYTE,
  planera,
  planeraRamne,
  synTyp,
  underflurInstruktioner,
  uppvarmningInstruktioner,
  vektorInstruktioner,
  verktygsbyteInstruktioner,
  type FasNamn,
  type Instruktion,
  type Mal,
  type PlanOptioner,
  type Stegplan,
  type Villkor,
} from '../../job/plan.ts';
import { ralangdUrMatning } from '../../job/maskindata.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import { Axelstyrning, allaIst, blockhastigheter, feedholdMal, ist, mattResultat } from './rorelse.ts';

// ── Konstanter ──────────────────────────────────────────────────────────────

definieraParameter({
  namn: 'SEKVENS_START_UNDER_PAUS_MS',
  varde: 1000,
  enhet: 'ms',
  kalla: 'F_001_Betriebsarten TOF_Zyklus_Start T#1s (60940 ff.) – samma som L001_ZYKLUS_START_TOF_MS i lagen.ts',
  text: 'En Zyklus Start under sekvensens paus gäller så länge: blir allt OK inom tiden fortsätter sekvensen',
});

const FASER: FasNamn[] = ['IN', 'MATFARD1', 'MATFARD2', 'SPANN', 'BEARBETNING_X1', 'OVERLAMNING', 'BEARBETNING_X2', 'UMKANTEN', 'UTMATNING', 'REST'];

const FASMAKRO: Record<FasNamn, string> = {
  IN: 't5Ef_3 N0033–N0054',
  MATFARD1: 't5Ef_3 N0055 / t5Rt_3 Suchfahrt_zurueck',
  MATFARD2: 't5Rt_3 Suchfahrt_Balkenanfang N0135, N0340–N0456',
  SPANN: 't5Rt_3 N0399–N0408',
  BEARBETNING_X1: 't5Sg_3 / t5Bo / t5FrTa / t5Mpl_3',
  OVERLAMNING: 't5Uebergeben_3',
  BEARBETNING_X2: 't5Sg_3 / t5Bo / t5FrTa / t5Mpl_3 (X2)',
  UMKANTEN: 't5Uk_3 (Keine Wendestation vorhanden, N0305 ff.)',
  UTMATNING: 't5Ls_3 → t5Bauteil_Abtransport_3',
  REST: 't5Abtr_3 → t5Abtransport_Rest_3',
};

/** c.delat-nycklar som andra delar läser (src/control/lagen.ts DELAT). */
export const DELAT_SEKVENS = {
  PROGRAM_KOR: 'GVX_250_CNCPRGRunning',
  BORMATT: 'bormatt',
} as const;

/**
 * M-funktioner som hoppas över (med meddelande) om ingen station äger dem: utrustning som saknas på
 * maskinen eller dummykvittenser i F_001 (01 §2.4, 02 §3.1, §10): M312 Signierer (ingen skrivare),
 * M392 "frei", M185 Haube (dummy), M219 Konus abblasen (MOS), M3/M5 (spindeln styrs med SP.S3-signalerna).
 */
export const VALFRIA_M = new Set([312, 392, 185, 219, 3, 5]);

/** Vilken station sekvensen förväntar sig äger M (01 §10.1, 02 §3.1) – för felmeddelanden. */
export function forvantadAgare(m: number): string {
  if (m === 429 || (m >= 470 && m <= 474) || m === 428) return '618';
  if ((m >= 450 && m <= 469) || m === 475 || m === 278 || m === 454) return '610';
  if (m >= 283 && m <= 299 && m !== 284) return '210';
  if (m === 392 || m === 393) return '001'; // 01 §10.1: M392/M393 (m1: frei) kvitteras i 001/710
  if (m >= 369 && m <= 391) return '710';
  if ((m >= 350 && m <= 357) || (m >= 266 && m <= 275)) return '131';
  if (m === 3 || m === 4 || m === 5 || m === 219 || m === 359) return '111';
  if (m === 35 || m === 36 || m === 181 || m === 182 || m === 360 || m === 361) return '051';
  if (m >= 300 && m <= 319) return '151';
  if (m === 277 || m === 284 || m === 185) return '001';
  return '?';
}

const LARM: LarmDef[] = [
  { nyckel: 'WBZ/940', mu: 'WBZ', nr: 940, kategori: 'fel', sjalvhallande: true, textSv: 'Balken hittades inte vid mätfärden med B523', textDe: 'Balken nicht gefunden (#TXT32252)', orsak: 't5Ef_3 N0056: G100 mot −SWE utan att B523 slog till', atgard: 'Kontrollera att balken ligger på rullbanan och att B523 är ren; kvittera och starta om' },
  { nyckel: 'WBZ/941', mu: 'WBZ', nr: 941, kategori: 'fel', sjalvhallande: true, textSv: 'X1 når inte bearbetningen trots omgrepp', textDe: 'Nachgreifen nicht möglich', orsak: 't5Nachgreifen_3: balkänden hittades inte och X1:s väg räcker inte', atgard: 'Kontrollera råämnets längd och B523' },
  { nyckel: 'WBZ/942', mu: 'WBZ', nr: 942, kategori: 'fel', sjalvhallande: true, textSv: 'Balkbörjan hittades inte vid mätfärden med B526', textDe: 'Balkenanfang nicht gefunden (#TXT32252)', orsak: 't5Rt_3 N0155–N0162', atgard: 'Kontrollera B526 i 210 och att X1 har balken' },
  { nyckel: 'WBZ/943', mu: 'WBZ', nr: 943, kategori: 'fel', sjalvhallande: true, textSv: 'Felmätning: B526 fri efter mätfärden', textDe: 'Lichttaster Balkenanfang Fehlmessung', orsak: 't5Rt_3 N0369: V.E.SPS_59 = 1 vid kontrollmätningen', atgard: 'Rengör B526, kvittera och starta om' },
  { nyckel: 'WBZ/944', mu: 'WBZ', nr: 944, kategori: 'fel', sjalvhallande: true, textSv: 'Råämnet är för kort (Soll/Ist)', textDe: 'Rohteil zu kurz (#TXT32273 Soll/Ist)', orsak: 't5Rt_3 N0456: V.E.P8[6] + 2 < KP[19]', atgard: 'Lägg ett längre råämne' },
  { nyckel: 'WBZ/945', mu: 'WBZ', nr: 945, kategori: 'fel', sjalvhallande: true, textSv: 'Delen kan inte planeras med uppmätt rålängd', textDe: 'Teil mit gemessener Rohteillänge nicht planbar', orsak: 'planera() gav fel', atgard: 'Se jobbets meddelanden' },
  { nyckel: 'WBZ/946', mu: 'WBZ', nr: 946, kategori: 'fel', sjalvhallande: true, textSv: 'M-funktion saknar ägare (stationen finns inte i styrningen)', textDe: 'M-Funktion ohne Station', orsak: 'MBuss.harAgare = falskt', atgard: 'Koppla in stationen som äger M-funktionen' },
  { nyckel: 'WBZ/947', mu: 'WBZ', nr: 947, kategori: 'fel', sjalvhallande: true, textSv: 'Axelfel eller tidsgräns under rörelse', textDe: 'Achsfehler / Zeitüberschreitung', orsak: 'AX.<axel>.FEL eller rörelsen blev inte klar', atgard: 'Kontrollera axeln och kvittera' },
  { nyckel: 'WBZ/948', mu: 'WBZ', nr: 948, kategori: 'fel', sjalvhallande: true, textSv: 'Kollisionsrisk: målläget ligger i en kollisionsbox', textDe: 'Kollisionsgefahr (Box 470)', orsak: 'kollisionsfri() i src/control/kollision.ts', atgard: 'Kontrollera planen och maskingeometrin (GEO_*)' },
  { nyckel: 'WBZ/949', mu: 'WBZ', nr: 949, kategori: 'varning', sjalvhallande: false, textSv: 'Sekvensen väntar på kvittens av M-funktion', textDe: 'Warte auf M-Quittierung', orsak: 'Stationen har inte kvitterat inom tidsgränsen', atgard: 'Se stationens tillstånd' },
];

export interface SekvensAlternativ {
  /** Kollisionsprövning av målläget; null = av. Standard: kollisionsfri() ur src/control/kollision.ts. */
  kollision?: ((lagen: Record<string, number>) => { ok: boolean; box?: string }) | null;
  /** Varning WBZ/949 om en M-kvittens dröjer längre (ms). */
  mTidsgransMs?: number;
  /** Fel WBZ/947 om en rörelse inte blivit klar (ms). */
  rorelseTidsgransMs?: number;
  /** Spindelns uppvärmning (.SPDL_CHECK) före delen när den krävs; false = aldrig (testanläggningar). */
  uppvarmning?: boolean;
}

export interface Sekvensstatus {
  aktiv: boolean;
  steg: string;
  text: string;
  jobb?: string;
  del?: string;
  procent: number;
  /**
   * Operatörens uppgift när sekvensen väntar på honom (vända balken före inmatningen eller mitt i delen,
   * t5Uk_3 TXT32271): text och vinkel. Kvitteras med Zyklus Start (M277).
   */
  operator?: { text: string; vinkel?: number };
  /** Råämnet som körs: nummer i jobbet, längd (undefined = antagen), delarna i ordning. */
  ramne?: { nr: number; langd?: number; delar: string[] };
  /** Var i planen sekvensen står (programlistan i WBZ 2.0): planens nummer, fasens index, radens index i fasen. */
  plats?: { plan: number; fas: number; rad: number };
}

/** Jobbets råämnen (nästning): tillgängliga råämneslängder i mm. Utan längder får varje styck ett eget råämne. */
export interface JobbAlternativ {
  ramnen?: number[];
}

/** Råämnet operatören ska lägga på 618 härnäst. */
export interface RamneInfo {
  jobb: string;
  nr: number;
  /** Råämnets längd (undefined = kortaste som räcker, planeras om efter mätningen). */
  langd?: number;
  /** Maskinens bredd × höjd och orientering (kvartsvarv) för första delen. */
  bredd: number;
  hojd: number;
  orientering: number;
  delar: { id: string; offset: number }[];
}

export type Sekvens = Styrningsdel & {
  laddaJobb(namn: string, btlText: string | Uint8Array, alt?: JobbAlternativ): JobbStatus;
  /** Nästa råämne att lägga på 618 (för HMI), eller null. */
  nastaRamne(): RamneInfo | null;
  jobb(): JobbStatus[];
  status(): Sekvensstatus;
  /** Aktuell plan (för gränssnitt och tester). */
  plan(): Stegplan | undefined;
  /** Planens nummer (ökar när en ny plan läggs eller resten planeras om efter mätningen). */
  planNr(): number;
  /** Rålängden (mm) för nästa råämne som ska läggas på 618, eller null (WBZ 2.0:s körning lägger råämnet). */
  nastaRalangd(): number | null;
  /** Senaste jobbets råämnen: klara och totalt (WBZ 2.0:s förlopp). */
  ramnenStatus(): { klara: number; totalt: number } | null;
  /** Körvariabler (P8_1, P8_6, X2_0 …). */
  variabler(): Record<string, number>;
  /** Spår av utförda instruktioner (källa + text), senaste 2000. */
  spar(): { tid: number; kalla: string; text: string }[];
};

interface Jobbpost {
  status: JobbStatus;
  delar: Del[];
  /** Råämnena i körordning; de första `klaraRamnen` är klara. */
  ramnen: Ramne[];
  klaraRamnen: number;
}

interface Ram {
  lista: Instruktion[];
  i: number;
}

type Fas = 'ny' | 'vantar_m' | 'slapper_m' | 'ror' | 'tid' | 'spindel' | 'vantar_pa';

// ── Sekvensen ───────────────────────────────────────────────────────────────

export function skapaSekvens(m: MBuss, alt: SekvensAlternativ = {}): Sekvens {
  const kollision = alt.kollision === undefined ? kollisionsfri : alt.kollision;
  const mTidsgrans = alt.mTidsgransMs ?? 60000;
  const rorTidsgrans = alt.rorelseTidsgransMs ?? 600000;
  const medUppvarmning = alt.uppvarmning ?? true;

  const jobblista: Jobbpost[] = [];
  let jobbNr = 0;
  const axlar = new Axelstyrning();

  // Aktuellt råämne
  let aktivJobb: Jobbpost | null = null;
  let aktivDel = -1;
  let aktivtRamne: Ramne | null = null;
  let klaraIRamne = 0;
  let fasIndex = -1;
  let operator: { text: string; vinkel?: number; larm?: string } | null = null;
  /** Operatörens uppgift visas (ett villkorat meddelande bara medan stationens larm är aktivt). */
  let operatorSynlig = false;
  const omgreppFore = new Map<AxelNamn, number>();
  let plan: Stegplan | undefined;
  let planNr = 0;
  const ralangdFor = new WeakMap<Ramne, number>();
  const vars = new Map<string, number>();
  const matt = new Map<string, { matt: boolean; pos: number }>();
  let hallare = { x1: false, x2: false };
  let aktivtVerktyg = param('SPINDEL_VERKTYG_START');
  let pausad = false;
  let startUnderPaus = Number.NEGATIVE_INFINITY;
  let felText: string | null = null;

  // Instruktionskörning
  let ramar: Ram[] = [];
  let aktuell: Instruktion | null = null;
  let fas: Fas = 'ny';
  let fasKlar = false;
  let fasFel: { larm: string; text: string } | null = null;
  let mBlock: number[] = [];
  let mVantaKvittens: number[] = [];
  let t0 = 0;
  let vantat = 0;
  let forraNu = 0;
  let varnatM = false;
  let utforda = 0;
  let totalt = 1;
  let senasteKalla = '';
  let senasteText = '';
  const sparlista: { tid: number; kalla: string; text: string }[] = [];
  const hoppadeM = new Set<number>();
  let larmDefinierade = false;

  // Feedhold per kanal och axel (02 §3.3): lagens egna orsaker ('ALLA: 001 …') gäller samma scan,
  // stationernas orsaker från scan N gäller i scan N+1 (FB_10_SetFeedholdChannel, src/control/lagen.ts).
  let forraStationsorsaker: string[] = [];
  const arLagensOrsak = (o: string): boolean => o.startsWith('ALLA: 001 ');
  const stopp = (c: Styrkontext): ((axel: AxelNamn, kanal: number) => boolean) => {
    const mal = feedholdMal([...c.lage.feedhold.orsak.filter(arLagensOrsak), ...forraStationsorsaker]);
    const alla = pausad || mal.alla || (c.lage.feedhold.aktiv && mal.kanaler.size === 0 && mal.axlar.size === 0);
    return (axel, kanal) => alla || mal.axlar.has(axel) || mal.kanaler.has(kanal);
  };
  // Uppvärmning: när spindeln senast var uppe i varv (null = inte sedan påslag/start).
  let senastIVarv: number | null = null;
  const uppvarmningKravs = (c: Styrkontext): boolean =>
    medUppvarmning && param('SPINDEL_WARMLAUF') === 1 && (senastIVarv === null || c.nu - senastIVarv > param('SPINDEL_WARMLAUF_EFTER_H') * 3600000);

  // ── Mål och villkor ──
  const v = (namn: string): number => {
    const x = vars.get(namn);
    if (x === undefined) throw new Error(`körvariabeln ${namn} saknas`);
    return x;
  };
  const los = (c: Styrkontext, mal: Mal, axel?: AxelNamn): number => {
    switch (mal.typ) {
      case 'abs':
        return mal.v;
      case 'u':
        // Koordinatkedjan (plan.ts): X1 = P8_1 + u, X2 = X2_0 + u.
        return (axel === 'X2' ? v('X2_0') : v('P8_1')) + mal.u;
      case 'matt': {
        const r = matt.get(mal.namn);
        if (!r) throw new Error(`mätvärdet ${mal.namn} saknas`);
        return r.pos + (mal.plus ?? 0);
      }
      case 'var':
        return v(mal.namn) + (mal.plus ?? 0);
      case 'ist':
        return ist(c, mal.axel) + (mal.plus ?? 0);
      case 'max':
        return Math.max(los(c, mal.a, axel), los(c, mal.b, axel));
      case 'min':
        return Math.min(los(c, mal.a, axel), los(c, mal.b, axel));
    }
  };
  const villkor = (c: Styrkontext, vk: Villkor): boolean => {
    switch (vk.typ) {
      case 'matt':
        return matt.get(vk.namn)?.matt === true;
      case 'signal':
        return c.io.x(vk.signal) === vk.varde;
      case 'jamfor': {
        const a = los(c, vk.a);
        const b = los(c, vk.b);
        return vk.op === '<' ? a < b : a > b;
      }
      case 'och':
        return vk.v.every((x) => villkor(c, x));
    }
  };

  const spara = (c: Styrkontext, kalla: string, text: string): void => {
    sparlista.push({ tid: c.nu, kalla, text });
    if (sparlista.length > 2000) sparlista.shift();
  };

  // ── M-funktioner ──
  /** Filtrera bort valfria M utan ägare (meddelas en gång per del). */
  const mMedAgare = (lista: number[]): number[] =>
    lista.filter((x) => {
      if (m.harAgare(x)) return true;
      if (VALFRIA_M.has(x)) {
        if (!hoppadeM.has(x)) {
          hoppadeM.add(x);
          aktivJobb?.status.meddelanden.push(`M${x} saknar ägare och hoppas över (valfri: ${forvantadAgare(x)}).`);
        }
        return false;
      }
      return true;
    });
  const saknadeAgare = (lista: number[]): number[] => lista.filter((x) => !m.harAgare(x) && !VALFRIA_M.has(x));
  const begarBlock = (c: Styrkontext, lista: number[]): void => {
    mBlock = mMedAgare(lista);
    mVantaKvittens = mBlock.filter((x) => synTyp(x) !== 'MOS');
    for (const x of mBlock) m.begar(x, c.nu);
    t0 = c.nu;
    varnatM = false;
  };
  const blockKvitterat = (c: Styrkontext): boolean => {
    const ok = mVantaKvittens.every((x) => m.kvitterad(x));
    if (!ok && !varnatM && c.nu - t0 > mTidsgrans) {
      varnatM = true;
      c.larm.utlos('WBZ/949', c.nu, `väntar på ${mVantaKvittens.filter((x) => !m.kvitterad(x)).map((x) => `M${x}`).join(' ')} (${senasteKalla})`);
    }
    return ok;
  };
  const slappBlock = (): void => {
    for (const x of mBlock) m.slapp(x);
  };
  const blockSlappt = (): boolean => mBlock.every((x) => !m.kvitterad(x));

  // ── Säkert läge ──
  const sakertLage = (c: Styrkontext): void => {
    axlar.avbryt();
    m.rensa();
    c.io.skriv(sp('S3', 'START'), false);
    c.io.skriv(sp('S3', 'BORVARV'), 0);
    c.delat.set('S2.MoveCmd', 5);
    c.delat.set('S2.Sollvarv', 0);
    operator = null;
    ramar = [];
    aktuell = null;
    fas = 'ny';
    mBlock = [];
    mVantaKvittens = [];
  };
  const fel = (larm: string, text: string): void => {
    fasFel = { larm, text };
  };

  // ── Råämnen och jobb ──
  const nastaRamnePost = (): { jobb: Jobbpost; ramne: Ramne } | null => {
    for (const j of jobblista) {
      if (!['kö', 'pågår', 'fel'].includes(j.status.status)) continue;
      if (j.klaraRamnen < j.ramnen.length) return { jobb: j, ramne: j.ramnen[j.klaraRamnen] };
    }
    return null;
  };
  const delIndex = (j: Jobbpost, id: string): number => j.status.delar.findIndex((d) => d.id === id);
  const ramnetsDelar = (r: Ramne): string[] => r.delar.map((d) => (amnenFor(d.del) > 1 ? `${d.del.id} (${d.styck}/${amnenFor(d.del)})` : d.del.id));
  const planOpt = (r: Ramne, extra: PlanOptioner = {}): PlanOptioner => (r.langd !== undefined && extra.ralangd === undefined ? { ralangd: r.langd, ...extra } : extra);

  const raknaInstruktioner = (p: Stegplan): number => p.faser.reduce((s, f) => s + f.steg.length, 0);

  const startaDel = (c: Styrkontext): void => {
    felText = null;
    const n = nastaRamnePost();
    if (!n) {
      felText = 'ingen del att köra';
      return;
    }
    aktivJobb = n.jobb;
    aktivtRamne = n.ramne;
    klaraIRamne = 0;
    const del = n.ramne.delar[0].del;
    aktivDel = delIndex(n.jobb, del.id);
    plan = planeraRamne(n.ramne.delar, planOpt(n.ramne));
    planNr++;
    vars.clear();
    matt.clear();
    hoppadeM.clear();
    omgreppFore.clear();
    operator = null;
    fasIndex = -1;
    hallare = { x1: false, x2: false };
    vars.set('P8_1', plan.p8_1);
    vars.set('X2_0', 0);
    vars.set('SPS_86', 0);
    utforda = 0;
    totalt = Math.max(1, raknaInstruktioner(plan));
    aktivJobb.status.status = 'pågår';
    if (plan.fel.length) {
      felText = `Råämne ${n.ramne.nr} (del ${ramnetsDelar(n.ramne).join(', ')}): ${plan.fel.join(' ')}`;
      c.larm.utlos('WBZ/945', c.nu, felText);
      return;
    }
    const saknas = saknadeAgare(plan.mfunktioner);
    if (saknas.length) {
      felText = `Del ${del.id}: M-funktioner utan ägare: ${saknas.map((x) => `M${x} (${forvantadAgare(x)})`).join(', ')}`;
      c.larm.utlos('WBZ/946', c.nu, felText);
      return;
    }
    // Jobbets börmått till 210:s måttkontroll (V.E.P7[21]/[22], t5Rt_3 N0399–N0400).
    c.delat.set(DELAT_SEKVENS.BORMATT, { langd: del.langd, bredd: del.bredd, hojd: del.hojd });
    axlar.tvarsnitt = del.bredd * del.hojd;
    spara(
      c,
      'DEL_START',
      `Råämne ${n.ramne.nr}${n.ramne.langd !== undefined ? ` ${n.ramne.langd} mm` : ''}: del ${ramnetsDelar(n.ramne).join(', ')} (${del.bredd} × ${del.hojd})`,
    );
  };

  /** Nästa fas i planen (eller 'SLUT'). */
  const nastaFasNamn = (): FasNamn | 'SLUT' => plan?.faser[fasIndex + 1]?.namn ?? 'SLUT';

  const laddaFas = (c: Styrkontext): void => {
    fasIndex++;
    const f = plan?.faser[fasIndex];
    ramar = [{ lista: f ? f.steg : [], i: 0 }];
    aktuell = null;
    fas = 'ny';
    fasKlar = false;
    fasFel = null;
    if (f) {
      if (f.del && aktivJobb) {
        const i = delIndex(aktivJobb, f.del);
        if (i >= 0) aktivDel = i;
      }
      spara(c, f.namn, `${f.makro}: ${f.text}`);
    }
  };

  /** En del är avlämnad (instruktionen delKlar i UTMATNING). */
  const delAvlamnad = (c: Styrkontext, id: string): void => {
    if (!aktivJobb) return;
    const i = delIndex(aktivJobb, id);
    if (i < 0) return;
    const d = aktivJobb.status.delar[i];
    // Kilpar (kilpar.ts): ämnet ger två kilar; ett udda antal ger en kil över i sista ämnet.
    const del = aktivJobb.delar.find((x) => x.id === id);
    const per = del ? kilarPerAmne(del) : 1;
    const over = d.klara + per - Math.max(1, d.antal);
    d.klara = Math.min(d.klara + per, Math.max(d.antal, d.klara + 1));
    klaraIRamne++;
    spara(c, 'DEL_KLAR', `Del ${d.id} klar (${d.klara}/${d.antal})${per > 1 ? ` – ${per} kilar ur ämnet${over > 0 ? `, ${over} över` : ''}` : ''}`);
  };

  /** Råämnet är klart (REST körd). */
  const ramneKlart = (c: Styrkontext): void => {
    if (!aktivJobb) return;
    aktivJobb.klaraRamnen++;
    spara(c, 'RAMNE_KLART', `Råämne ${aktivtRamne?.nr ?? '?'} klart`);
    aktivtRamne = null;
    if (aktivJobb.status.delar.every((x) => x.klara >= x.antal) || aktivJobb.klaraRamnen >= aktivJobb.ramnen.length) {
      aktivJobb.status.status = 'klar';
      aktivJobb.status.meddelanden.push('Alla delar klara.');
    }
    c.delat.set(DELAT_SEKVENS.PROGRAM_KOR, false);
  };

  /** Efter fel: delarna som redan lämnats av tas inte igen – resten av råämnet körs ur ett nytt råämne. */
  const ramneAvbrutet = (): void => {
    if (!aktivJobb || !aktivtRamne || klaraIRamne === 0) return;
    const i = aktivJobb.ramnen.indexOf(aktivtRamne);
    if (i < 0) return;
    const kvar = aterstaende(aktivtRamne, klaraIRamne);
    if (kvar) aktivJobb.ramnen[i] = kvar;
    else aktivJobb.klaraRamnen++;
    aktivJobb.status.meddelanden.push(
      kvar ? `Råämne ${aktivtRamne.nr}: ${klaraIRamne} del(ar) klara före felet; resten (${ramnetsDelar(kvar).join(', ')}) tas ur ett nytt råämne.` : `Råämne ${aktivtRamne.nr}: alla delar klara före felet.`,
    );
    klaraIRamne = 0;
  };

  // ── Instruktionerna ──
  const nasta = (): Instruktion | null => {
    while (ramar.length) {
      const r = ramar[ramar.length - 1];
      if (r.i < r.lista.length) return r.lista[r.i++];
      ramar.pop();
    }
    return null;
  };

  /** Utför (eller fortsätt) aktuell instruktion. 'klar' | 'vantar' | 'fel'. */
  const utfor = (c: Styrkontext, ins: Instruktion, axelres: { klar: boolean; fel?: string }): 'klar' | 'vantar' | 'fel' => {
    switch (ins.typ) {
      case 'M': {
        if (fas === 'ny') {
          begarBlock(c, ins.m);
          fas = 'vantar_m';
          return 'vantar';
        }
        if (fas === 'vantar_m') {
          if (!blockKvitterat(c)) return 'vantar';
          slappBlock();
          fas = 'slapper_m';
          return 'vantar';
        }
        return blockSlappt() ? 'klar' : 'vantar';
      }
      case 'rorelse':
      case 'matfard': {
        if (fas === 'ny') {
          const malLista = ins.typ === 'rorelse' ? ins.axlar.map((a) => ({ axel: a.axel, mal: los(c, a.mal, a.axel) })) : [{ axel: ins.axel as AxelNamn, mal: los(c, ins.mal, ins.axel) }];
          if (kollision) {
            const lagen = allaIst(c);
            for (const a of malLista) lagen[a.axel] = a.mal;
            const k = kollision(lagen);
            if (!k.ok) {
              fel('WBZ/948', `${ins.kalla}: målläget ${malLista.map((a) => `${a.axel}=${a.mal.toFixed(1)}`).join(' ')} ligger i kollisionsbox ${k.box ?? '?'}`);
              return 'fel';
            }
          }
          const kommandon = blockhastigheter(
            malLista.map((a) => ({ axel: a.axel, fran: ist(c, a.axel), till: a.mal })),
            ins.f,
          );
          if (ins.typ === 'matfard') kommandon[0].matning = true;
          axlar.starta(kommandon, ins.kanal ?? 1);
          begarBlock(c, ins.typ === 'rorelse' ? (ins.m ?? []) : []);
          fas = 'ror';
          return 'vantar';
        }
        if (fas === 'ror') {
          if (axelres.fel) {
            fel('WBZ/947', `${ins.kalla}: ${axelres.fel}`);
            return 'fel';
          }
          if (c.nu - t0 > rorTidsgrans) {
            fel('WBZ/947', `${ins.kalla}: rörelsen blev inte klar inom ${rorTidsgrans} ms`);
            return 'fel';
          }
          const mOk = blockKvitterat(c);
          if (!axelres.klar || !mOk) return 'vantar';
          if (ins.typ === 'matfard') {
            const r = mattResultat(c, ins.axel);
            matt.set(ins.spara, r);
            spara(c, ins.kalla, `${ins.spara}: ${r.matt ? `mätt vid ${r.pos.toFixed(1)}` : 'ingen träff'}`);
            if (ins.krav && !r.matt) {
              axlar.slapp(c);
              fel(ins.larm, `${ins.kalla}: ${ins.text} – mätsonden slog inte till`);
              return 'fel';
            }
          }
          axlar.slapp(c);
          slappBlock();
          fas = 'slapper_m';
          return 'vantar';
        }
        return blockSlappt() ? 'klar' : 'vantar';
      }
      case 'vanta': {
        if (fas === 'ny') {
          vantat = 0;
          fas = 'tid';
          return 'vantar';
        }
        vantat += c.nu - forraNu;
        return vantat >= ins.ms ? 'klar' : 'vantar';
      }
      case 'satt':
        vars.set(ins.namn, los(c, ins.varde));
        spara(c, ins.kalla, `${ins.namn} = ${vars.get(ins.namn)!.toFixed(2)}`);
        return 'klar';
      case 'om': {
        const ja = villkor(c, ins.villkor);
        ramar.push({ lista: ja ? ins.da : ins.annars, i: 0 });
        spara(c, ins.kalla, `${ins.text} → ${ja ? 'ja' : 'nej'}`);
        return 'klar';
      }
      case 'ralangd': {
        if (!plan || !aktivJobb || !aktivtRamne) return 'klar';
        let opt: PlanOptioner;
        if (vars.get('SPS_86') === 1) {
          // Balkänden hittades inte (t5Rt_3 N0435 P8[6] = 20000): planera med råämnets längd och uppmätt P8[1];
          // X1 griper om under bearbetningen (t5Nachgreifen_3). Längden kontrolleras när balkänden hittas.
          vars.set('P8_6', 20000);
          opt = { ralangd: plan.ralangd, nachgreifen: { p8_1: v('P8_1') } };
          spara(c, ins.kalla, `Balkänden hittades inte (SPS_86 = 1): P8[6] = 20000, planeras med ${plan.ralangd.toFixed(1)} mm och omgrepp`);
        } else {
          const p86 = ralangdUrMatning(v('P8_1'), plan.grepp);
          vars.set('P8_6', p86);
          spara(c, ins.kalla, `Rålängd P8[6] = ${p86.toFixed(1)} mm (nyttolängd ${plan.nyttolangd.toFixed(1)})`);
          if (p86 + 2 < plan.nyttolangd) {
            fel('WBZ/944', `Rålängd ${p86.toFixed(1)} mm < nyttolängd ${plan.nyttolangd.toFixed(1)} mm (t5Rt_3 N0456, TXT32273 Soll/Ist)`);
            return 'fel';
          }
          opt = { ralangd: p86, ralangdUppmatt: true };
        }
        const ny = planeraRamne(aktivtRamne.delar, opt);
        if (ny.fel.length) {
          fel('WBZ/945', `Med rålängd ${(opt.ralangd ?? 0).toFixed(1)} mm${opt.nachgreifen ? ' och omgrepp med X1' : ' (uppmätt)'}: ${ny.fel.join(' ')}`);
          return 'fel';
        }
        const saknas = saknadeAgare(ny.mfunktioner);
        if (saknas.length) {
          fel('WBZ/946', `M-funktioner utan ägare: ${saknas.map((x) => `M${x} (${forvantadAgare(x)})`).join(', ')}`);
          return 'fel';
        }
        // Behåll de faser som redan körts (t.o.m. MATFARD2), byt resten (SPANN och framåt).
        const spann = ny.faser.findIndex((f) => f.namn === 'SPANN');
        plan = { ...ny, faser: [...plan.faser.slice(0, fasIndex + 1), ...ny.faser.slice(spann)] };
        planNr++;
        totalt = Math.max(1, raknaInstruktioner(plan));
        return 'klar';
      }
      case 'kopplaX2': {
        const x2_0 = ist(c, 'X2') - (ist(c, 'X1') - v('P8_1')) + ins.korr;
        vars.set('X2_0', x2_0);
        spara(c, ins.kalla, `X2_0 = ${x2_0.toFixed(2)}`);
        return 'klar';
      }
      case 'hallare':
        hallare = { x1: ins.x1, x2: ins.x2 };
        return 'klar';
      case 'spindel': {
        if (fas === 'ny') {
          const igang = c.io.x(sp('S3', 'START'));
          if (ins.varv <= 0 && !igang) return 'klar';
          c.io.skriv(sp('S3', 'RIKTNING_VANSTER'), false);
          c.io.skriv(sp('S3', 'BORVARV'), ins.varv > 0 ? ins.varv : 0);
          c.io.skriv(sp('S3', 'START'), ins.varv > 0);
          begarBlock(c, [ins.varv > 0 ? 3 : 5]);
          fas = 'spindel';
          return 'vantar';
        }
        if (fas === 'spindel') {
          const signal = ins.varv > 0 ? c.io.x(sp('S3', 'UPPNATT')) : c.io.x(sp('S3', 'STILLA'));
          if (!signal || !blockKvitterat(c)) return 'vantar';
          slappBlock();
          fas = 'slapper_m';
          return 'vantar';
        }
        return blockSlappt() ? 'klar' : 'vantar';
      }
      case 'verktyg': {
        const akt = typeof c.delat.get('spindelverktyg') === 'number' ? (c.delat.get('spindelverktyg') as number) : aktivtVerktyg;
        if (akt === ins.nr) return 'klar';
        const saknas = saknadeAgare(M_VERKTYGSBYTE);
        if (saknas.length) {
          fel('WBZ/946', `Verktygsbyte ${akt} → ${ins.nr}: M-funktioner utan ägare: ${saknas.map((x) => `M${x} (${forvantadAgare(x)})`).join(', ')}`);
          return 'fel';
        }
        ramar.push({ lista: verktygsbyteInstruktioner(akt, ins.nr), i: 0 });
        aktivtVerktyg = ins.nr;
        spara(c, ins.kalla, `Verktygsbyte ${akt} → ${ins.nr}`);
        return 'klar';
      }
      case 'vektor': {
        const aNu = ist(c, 'A1');
        // t5SgVEKTOR_3 N0029–N0035: ställ bara om avvikelsen > 0,15°.
        if (Math.abs(ins.a - aNu) <= 0.15) return 'klar';
        const saknas = saknadeAgare(M_VEKTOR);
        if (saknas.length) {
          fel('WBZ/946', `Vektoraggregat A ${aNu.toFixed(1)} → ${ins.a.toFixed(1)}: M-funktioner utan ägare: ${saknas.map((x) => `M${x} (${forvantadAgare(x)})`).join(', ')}`);
          return 'fel';
        }
        ramar.push({ lista: vektorInstruktioner(aNu, ins.a), i: 0 });
        spara(c, ins.kalla, `Vektoraggregat A ${aNu.toFixed(1)} → ${ins.a.toFixed(1)}`);
        return 'klar';
      }
      case 'delat': {
        let varde = ins.varde;
        if (varde && typeof varde === 'object' && (varde as { typ?: string }).typ === 'rest') {
          varde = Math.max(0, (vars.get('P8_6') ?? 0) - (plan?.nyttolangd ?? 0));
        }
        c.delat.set(ins.nyckel, varde);
        return 'klar';
      }
      case 'fel':
        fel(ins.larm, `${ins.kalla}: ${ins.text}`);
        return 'fel';
      case 'underflur': {
        const saknas = saknadeAgare(M_UNDERFLUR);
        if (saknas.length) {
          fel('WBZ/946', `Underfluren: M-funktioner utan ägare: ${saknas.map((x) => `M${x} (${forvantadAgare(x)})`).join(', ')}`);
          return 'fel';
        }
        ramar.push({ lista: underflurInstruktioner(ins.verktyg, ins.varv), i: 0 });
        spara(c, ins.kalla, ins.varv > 0 ? `Underfluren verktyg ${ins.verktyg} ${ins.varv} 1/min` : 'Underfluren stannar och går till grundläget');
        return 'klar';
      }
      case 'vantaPa': {
        if (fas === 'ny') {
          t0 = c.nu;
          fas = 'vantar_pa';
        }
        if ((ins.signal !== undefined ? c.io.x(ins.signal) : c.delat.get(ins.nyckel ?? '')) === ins.varde) return 'klar';
        if (c.nu - t0 > ins.ms) {
          fel(ins.larm, `${ins.kalla}: ${ins.text} – inte inom ${ins.ms} ms`);
          return 'fel';
        }
        return 'vantar';
      }
      case 'operator':
        operator = ins.meddelande === null ? null : { text: ins.meddelande, vinkel: ins.vinkel, larm: ins.larm };
        if (ins.meddelande) aktivJobb?.status.meddelanden.push(`Operatören: ${ins.meddelande}.`);
        return 'klar';
      case 'omgrepp': {
        if (ins.fas === 'slapp') {
          omgreppFore.set(ins.hallare, ist(c, ins.hallare));
          return 'klar';
        }
        const fore = omgreppFore.get(ins.hallare);
        if (fore === undefined) throw new Error(`omgrepp med ${ins.hallare} utan sparat läge`);
        omgreppFore.delete(ins.hallare);
        const dx = ist(c, ins.hallare) - fore;
        // Balken står still i 210 medan hållaren flyttar: u är oförändrat, så kedjans nolla flyttar lika mycket.
        if (ins.hallare === 'X1') {
          vars.set('P8_1', v('P8_1') + dx);
          if (ins.ande && matt.get(ins.ande)?.matt) {
            vars.set('SPS_86', 0);
            if (plan) vars.set('P8_6', ralangdUrMatning(v('P8_1'), plan.grepp));
          }
          spara(c, ins.kalla, `P8_1 = ${v('P8_1').toFixed(2)} (X1 ${dx.toFixed(1)} mm)${vars.get('SPS_86') === 0 && ins.ande ? `, rålängd P8[6] = ${(vars.get('P8_6') ?? 0).toFixed(1)}` : ''}`);
        } else {
          vars.set('X2_0', v('X2_0') + dx);
          spara(c, ins.kalla, `X2_0 = ${v('X2_0').toFixed(2)} (X2 ${dx.toFixed(1)} mm)`);
        }
        return 'klar';
      }
      case 'delKlar':
        delAvlamnad(c, ins.delId);
        return 'klar';
    }
  };

  /** Kör instruktionerna en scan. Flera nollstegsinstruktioner får gå i samma scan. */
  const korFas = (c: Styrkontext, axelres: { klar: boolean; fel?: string }): void => {
    if (fasKlar || fasFel) return;
    for (let budget = 0; budget < 64; budget++) {
      if (!aktuell) {
        aktuell = nasta();
        fas = 'ny';
        if (!aktuell) {
          fasKlar = true;
          return;
        }
        senasteKalla = aktuell.kalla;
        senasteText = aktuell.text;
        if (aktuell.typ !== 'om') spara(c, aktuell.kalla, aktuell.text);
      }
      let r: 'klar' | 'vantar' | 'fel';
      try {
        r = utfor(c, aktuell, axelres);
      } catch (e) {
        fel('WBZ/945', `${aktuell.kalla}: ${(e as Error).message}`);
        r = 'fel';
      }
      if (r === 'vantar') return;
      if (r === 'fel') return;
      aktuell = null;
      utforda++;
      // En rörelse som just blivit klar ger plats för nästa först nästa scan (ny START-flank).
      if (axlar.axlar().length) return;
    }
  };

  // ── Tillståndsmaskinen ──
  const fasTillstand = (namn: FasNamn): TillstandDef<Styrkontext> => ({
    id: namn,
    steg: FASMAKRO[namn],
    text: namn === 'UMKANTEN' ? 'Fas UMKANTEN: operatören vänder balken vid 618' : `Fas ${namn}`,
    vidIntrade: (c) => laddaFas(c),
    overgangar: [
      { till: 'FEL', text: 'eget fel (PRG_ABORT)', nar: () => fasFel !== null },
      ...FASFOLJD[namn].map((f) => ({
        till: f === 'SLUT' ? 'DEL_KLAR' : f,
        text: f === 'SLUT' ? 'råämnet klart' : `nästa fas i planen: ${f}`,
        nar: () => fasKlar && nastaFasNamn() === f,
      })),
      {
        till: 'FEL',
        text: 'planens fasföljd stöds inte',
        nar: () => fasKlar && !FASFOLJD[namn].includes(nastaFasNamn()),
        vid: () => {
          fasFel = { larm: 'WBZ/945', text: `Planens fas ${nastaFasNamn()} kan inte följa ${namn}` };
        },
      },
    ],
  });
  const maskin = new Tillstandsmaskin<Styrkontext>(
    {
      namn: 'sekvens',
      start: 'VILA',
      tillstand: [
        {
          id: 'VILA',
          text: 'Väntar på jobb och Zyklus Start i Automatik',
          overgangar: [{ till: 'DEL_START', text: 'Automatik, allt OK, Zyklus Start, råämne finns', nar: (c) => c.lage.automatik && c.lage.allesOk && c.lage.zyklusStart && nastaRamnePost() !== null }],
        },
        {
          id: 'DEL_START',
          steg: 'MPR %.3 t5Ef_3 (KP[1]=100)',
          text: 'Nästa råämne: plan, ägare för M-funktioner, börmått',
          vidIntrade: (c) => {
            startaDel(c);
            c.delat.set(DELAT_SEKVENS.PROGRAM_KOR, felText === null);
          },
          overgangar: [
            { till: 'FEL', text: 'delen kan inte köras', nar: () => felText !== null },
            { till: 'UPPVARMNING', text: 'plan klar', nar: () => true },
          ],
        },
        {
          // .start1_k3 N0435–N0437 → .SPDL_CHECK i kanal 3 (src/job/plan.ts uppvarmningInstruktioner).
          id: 'UPPVARMNING',
          steg: '.start1_k3 N0435 L .SPDL_CHECK',
          text: 'Spindelns uppvärmning (Warmlauf) när den krävs',
          vidIntrade: (c) => {
            const kravs = uppvarmningKravs(c);
            ramar = [{ lista: kravs ? uppvarmningInstruktioner() : [], i: 0 }];
            aktuell = null;
            fas = 'ny';
            fasKlar = false;
            fasFel = null;
            if (kravs) spara(c, 'UPPVARMNING', '.SPDL_CHECK: spindeln har inte varit uppe i varv sedan påslag eller på SPINDEL_WARMLAUF_EFTER_H');
          },
          overgangar: [
            { till: 'FEL', text: 'eget fel (PRG_ABORT)', nar: () => fasFel !== null },
            { till: 'IN', text: 'uppvärmningen klar eller behövs inte', nar: () => fasKlar },
          ],
        },
        ...FASER.map((f) => fasTillstand(f)),
        {
          id: 'DEL_KLAR',
          steg: 't5Abtr_3 N0059 (M425 nästa fil)',
          text: 'Råämnet klart',
          vidIntrade: (c) => ramneKlart(c),
          overgangar: [
            { till: 'DEL_START', text: 'fler råämnen, Automatik', nar: (c) => c.lage.automatik && c.lage.allesOk && nastaRamnePost() !== null },
            { till: 'VILA', text: 'inga fler råämnen', nar: () => true },
          ],
        },
        {
          id: 'FEL',
          text: 'Fel – säkert läge, väntar på kvittering',
          vidIntrade: (c) => {
            const t = fasFel ?? (felText ? { larm: '', text: felText } : { larm: '', text: 'fel' });
            if (t.larm) c.larm.utlos(t.larm, c.nu, t.text);
            sakertLage(c);
            c.delat.set(DELAT_SEKVENS.PROGRAM_KOR, false);
            if (aktivJobb) {
              aktivJobb.status.status = 'fel';
              aktivJobb.status.meddelanden.push(t.text);
            }
            ramneAvbrutet();
            spara(c, 'FEL', t.text);
          },
          overgangar: [{ till: 'VILA', text: 'Störung quittieren', nar: (c) => c.lage.kvittera }],
        },
      ],
    },
    () => {},
  );

  const iFas = (): boolean => maskin.aktivt === 'UPPVARMNING' || (FASER as string[]).includes(maskin.aktivt);

  const sekvens: Sekvens = {
    namn: 'sekvens',

    scan(c: Styrkontext): void {
      if (!larmDefinierade) {
        for (const d of LARM) c.larm.definiera(d);
        larmDefinierade = true;
        forraNu = c.nu;
      }
      const aktiv = !maskin.ar('VILA', 'FEL');

      // Programavbrott (c.lage.programavbrott): säkert läge, rensa, tillbaka till VILA.
      if (c.lage.programavbrott && aktiv) {
        sakertLage(c);
        if (aktivJobb) aktivJobb.status.meddelanden.push(`Programavbrott under del ${aktivJobb.status.delar[aktivDel]?.id ?? '?'} (${senasteKalla}).`);
        ramneAvbrutet();
        spara(c, 'PROGRAMAVBROTT', senasteKalla);
        maskin.aterstall(c.nu, 'programavbrott');
        pausad = false;
        c.delat.set(DELAT_SEKVENS.PROGRAM_KOR, false);
      }

      // Paus vid larm eller när Automatik faller; fortsätt med Zyklus Start (01 §2.5). En Zyklus Start under pausen
      // gäller 1 s (GX_001_Zyklus_start är TOF 1 s, lagen.ts): samma tryck som kvitterar ett meddelande som släcker
      // sig självt (618/16 "Abräumen" vid vändningen) fortsätter också sekvensen när allt blivit OK.
      const korbar = c.lage.automatik && c.lage.allesOk;
      if (iFas() && !korbar) pausad = true;
      if (pausad && c.lage.zyklusStart) startUnderPaus = c.nu;
      if (pausad && korbar && c.nu - startUnderPaus <= param('SEKVENS_START_UNDER_PAUS_MS')) pausad = false;
      if (!iFas()) pausad = false;

      const axelres = axlar.utvardera(c);
      if (iFas() && !pausad) korFas(c, axelres);
      maskin.scan(c, c.nu);
      axlar.x2Haller = hallare.x2;
      axlar.skriv(c, stopp(c));
      forraStationsorsaker = c.lage.feedhold.orsak.filter((o) => !arLagensOrsak(o));
      if (c.io.x(sp('S3', 'UPPNATT')) && c.io.n(sp('S3', 'BORVARV')) > 0) senastIVarv = c.nu;
      if (iFas() || maskin.ar('DEL_START')) c.delat.set(DELAT_SEKVENS.PROGRAM_KOR, true);
      operatorSynlig = operator !== null && (operator.larm === undefined || c.larm.ar(operator.larm));
      forraNu = c.nu;
    },

    maskiner() {
      return [maskin];
    },

    laddaJobb(namn: string, btlText: string | Uint8Array, alt: JobbAlternativ = {}): JobbStatus {
      jobbNr++;
      const status: JobbStatus = { id: `J${jobbNr}`, namn, status: 'kö', delar: [], meddelanden: [] };
      let delar: Del[] = [];
      let ramnen: Ramne[] = [];
      try {
        // WBZ 2.0: WUP-filer läses till samma BtlFil (wup-las.ts); RT-längderna i en WuPWorks-sparfil blir råämnen.
        // MPR-filer (mpr-las.ts) likaså, med delarna som programmet lägger dem (orientering 0) och råämnena ur t5Ef_3.
        const text0 = typeof btlText === 'string' ? btlText : '';
        const mpr = arMpr(namn, text0);
        const wup = !mpr && (arWup(namn, text0) || (typeof btlText !== 'string' && /\.wup$/i.test(namn)));
        const fil = mpr ? mprTillBtl(btlText) : wup ? wupTillBtl(btlText) : lasBtl(btlText);
        const filRamnen = 'ramnen' in fil ? (fil as { ramnen: number[] }).ramnen : [];
        const mprLager = mpr && !alt.ramnen?.length && filRamnen.length > 0;
        if ((wup || mpr) && !alt.ramnen?.length && filRamnen.length) alt = { ...alt, ramnen: filRamnen };
        const r = valideraFil(fil, mpr ? 0 : undefined);
        delar = r.delar;
        status.meddelanden.push(...r.validering.fil);
        for (const d of delar) {
          const vd = r.validering.delar.find((x) => x.delId === d.id)!;
          const p = planera(d);
          const fel = [...new Set([...vd.fel, ...p.fel])];
          status.delar.push({
            id: d.id,
            namn: d.namn,
            langd: d.langd,
            bredd: d.bredd,
            hojd: d.hojd,
            antal: d.antal,
            klara: 0,
            varningar: [...fel.map((f) => `FEL: ${f}`), ...[...new Set([...vd.varningar, ...p.varningar])].filter((x) => !x.startsWith('Planerad med antagen'))],
          });
          if (fel.length) status.meddelanden.push(...fel);
        }
        if (!delar.length) status.meddelanden.push('Inga delar i filen.');
        // Nästning (src/job/nastning.ts): delarna i råämnen; med flera delar planeras varje råämne för sig.
        let n = nastaRamnen(delar, alt.ramnen ?? []);
        // MPR:ens råämnen (t5Ef_3) gäller om vår plan går ihop med dem; annars (t.ex. för lite virke bakom ett snitt
        // längs hela delen för X1, 06 §3.5) väljer nästningen själv, som för en BTL.
        if (mprLager) {
          const hinder = n.ejPlacerade.length
            ? [`del ${n.ejPlacerade[0].del.id}: ${n.ejPlacerade[0].orsak}`]
            : n.ramnen.flatMap((r) => planeraRamne(r.delar, planOpt(r)).fel.map((f) => `råämne ${r.nr}: ${f}`));
          if (hinder.length) {
            status.meddelanden.push(`MPR:ens råämnen (${alt.ramnen!.join(', ')} mm) räcker inte för vår plan – råämnena väljs automatiskt (${hinder[0]}).`);
            alt = { ...alt, ramnen: [] };
            n = nastaRamnen(delar, []);
          } else status.meddelanden.push(`Delarna nästas i MPR:ens råämnen (${alt.ramnen!.join(', ')} mm).`);
        }
        ramnen = n.ramnen;
        for (const e of n.ejPlacerade) status.meddelanden.push(`FEL: del ${e.del.id} styck ${e.styck}: ${e.orsak}.`);
        for (const r of ramnen) {
          if (alt.ramnen?.length || r.delar.length > 1) {
            status.meddelanden.push(`Råämne ${r.nr}: ${r.langd !== undefined ? `${r.langd} mm` : 'kortaste möjliga'}, del ${ramnetsDelar(r).join(', ')}${r.rest !== undefined ? `, rest ${Math.round(r.rest)} mm` : ''}.`);
          }
          if (r.delar.length > 1) {
            const p = planeraRamne(r.delar, planOpt(r));
            for (const f of p.fel) status.meddelanden.push(`FEL: råämne ${r.nr}: ${f}`);
          }
        }
        if (!delar.length || n.ejPlacerade.length || status.delar.some((d) => d.varningar.some((x) => x.startsWith('FEL:'))) || status.meddelanden.some((x) => x.startsWith('FEL: råämne'))) {
          status.status = 'avvisad';
          status.meddelanden.push('Jobbet avvisas: minst en del eller ett råämne har fel (se meddelandena).');
        }
      } catch (e) {
        status.status = 'avvisad';
        status.meddelanden.push(`${/\.wup$/i.test(namn) ? 'WUP' : /\.mpr$/i.test(namn) ? 'MPR' : 'BTL'}-filen kunde inte läsas: ${(e as Error).message}`);
      }
      jobblista.push({ status, delar, ramnen, klaraRamnen: 0 });
      return status;
    },

    nastaRamne(): RamneInfo | null {
      const n = aktivtRamne && aktivJobb ? { jobb: aktivJobb, ramne: aktivtRamne } : nastaRamnePost();
      if (!n) return null;
      const d = n.ramne.delar[0].del;
      return {
        jobb: n.jobb.status.namn,
        nr: n.ramne.nr,
        langd: n.ramne.langd,
        bredd: d.bredd,
        hojd: d.hojd,
        orientering: d.orientering,
        delar: n.ramne.delar.map((x) => ({ id: x.del.id, offset: x.offset })),
      };
    },

    jobb(): JobbStatus[] {
      return jobblista.map((j) => j.status);
    },

    status(): Sekvensstatus {
      const aktiv = !maskin.ar('VILA', 'FEL');
      const tillst = maskin.tillstand;
      return {
        aktiv,
        steg: iFas() && senasteKalla ? senasteKalla : (tillst.steg ?? tillst.id),
        text: (iFas() ? senasteText || tillst.text : tillst.text) + (pausad ? ' (pausad – Zyklus Start)' : ''),
        jobb: aktivJobb?.status.namn,
        del: aktivJobb && aktivDel >= 0 ? aktivJobb.status.delar[aktivDel]?.id : undefined,
        procent: aktiv ? Math.min(100, Math.round((utforda / totalt) * 100)) : maskin.ar('VILA') && aktivJobb?.status.status === 'klar' ? 100 : 0,
        ...(operator && operatorSynlig && aktiv ? { operator: { text: operator.text, ...(operator.vinkel !== undefined ? { vinkel: operator.vinkel } : {}) } } : {}),
        ...(aktiv && aktivtRamne ? { ramne: { nr: aktivtRamne.nr, langd: aktivtRamne.langd, delar: ramnetsDelar(aktivtRamne) } } : {}),
        ...(aktiv && plan && fasIndex >= 0 && iFas() && maskin.aktivt !== 'UPPVARMNING' ? { plats: { plan: planNr, fas: fasIndex, rad: (ramar[0]?.i ?? 0) - 1 } } : {}),
      };
    },

    plan: () => plan,
    planNr: () => planNr,
    ramnenStatus() {
      const j = [...jobblista].reverse().find((x) => x.status.status !== 'avvisad');
      return j ? { klara: j.klaraRamnen, totalt: j.ramnen.length } : null;
    },
    nastaRalangd(): number | null {
      const n = nastaRamnePost();
      if (!n) return null;
      if (n.ramne.langd !== undefined) return n.ramne.langd;
      let v = ralangdFor.get(n.ramne);
      if (v === undefined) {
        v = planeraRamne(n.ramne.delar, planOpt(n.ramne)).ralangd;
        ralangdFor.set(n.ramne, v);
      }
      return v;
    },
    variabler: () => Object.fromEntries(vars),
    spar: () => [...sparlista],
  };
  return sekvens;
}
