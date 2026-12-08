/**
 * Axelkommandon via `AX.<axel>.*` (src/core/axel.ts) – den del av NC:ns rörelsestyrning som sekvensen behöver:
 *  - positionering G00 (HAST = 0 → axelns vmax) och G01 med banhastighet (F i m/min som i WBZ-MPR, 04 §3.1),
 *    där flera axlar i samma block får hastigheter i proportion till sträckan (linjär interpolation
 *    approximerad med punkt-till-punkt-rörelser, ARKITEKTUR.md "Axlarna utan NC");
 *  - mätfärd G100 (MATNING = TRUE, axeln stannar på mätsondens flank, MATT/MATTPOS);
 *  - feedhold per kanal och axel som hos Weinmann (FB_10_SetFeedholdChannel / FC_10_SetFeedHoldAxe, 02 §3.3):
 *    en kanalfeedhold stoppar axlarna som kanalen har hämtat (KANAL_START + #CALL AX per block), en
 *    axelfeedhold den axeln, 'ALLA' (och sekvensens paus) alla axlar;
 *  - reducerad hastighet för X1/X2 när tvärsnittet > GED_001_Querschnitt_reduzierte_Geschwindigkeit
 *    (26 000 mm², 01 §9.4 / §10.3, PLC 98235/104141) – eller det 610/710 begär i c.delat 'reduceradHastighet';
 *  - avbrott (AVBRYT-flank) vid programavbrott och fel.
 *
 * START ges som flank: målet skrivs med START = FALSE, START = TRUE nästa scan och hålls tills rörelsen är klar
 * (så att två rörelser i följd alltid ger en ny stigande flank). FRIGIV skrivs av 470 (s470_axlar), inte här.
 */

import type { Styrkontext } from '../../core/delar.ts';
import { AXLAR, ax, type AxelNamn } from '../../core/axel.ts';
import { axeldata } from '../../model/maskin.ts';
import { param } from '../../model/parametrar.ts';
import '../../job/maskindata.ts';

/** c.delat-nyckeln som 610/710 skriver begärd reducerad hastighet i (src/control/lagen.ts DELAT.REDUCERAD). */
export const DELAT_REDUCERAD = 'reduceradHastighet';

export interface Axelkommando {
  axel: AxelNamn;
  mal: number;
  /** mm/s (grader/s), 0 = vmax. */
  hast: number;
  matning?: boolean;
}

interface Pagaende {
  k: Axelkommando;
  fas: 'forbered' | 'mal_skrivet' | 'start_skrivet';
}

/** vmax mm/s ur NC f1 (data/axlar.json). */
export function vmax(axel: AxelNamn): number {
  try {
    return axeldata(axel).vmaxMmS || 1000;
  } catch {
    return 1000;
  }
}

/**
 * Hastigheter för ett block: G00 (f undefined) → 0 = vmax per axel; G01 → banhastighet f (m/min) fördelad
 * efter sträckan så att alla axlar kommer fram samtidigt. Länkade axlar (X1 + X2 med samma sträcka,
 * #SET AX LINK [1,X2=X], t5Sg_3 N0583) får alltid samma hastighet.
 */
export function blockhastigheter(mal: { axel: AxelNamn; fran: number; till: number }[], f?: number): Axelkommando[] {
  const lankade = (() => {
    const x1 = mal.find((m) => m.axel === 'X1');
    const x2 = mal.find((m) => m.axel === 'X2');
    return !!x1 && !!x2 && Math.abs(x1.till - x1.fran - (x2.till - x2.fran)) < 0.5 && Math.abs(x1.till - x1.fran) > 0.01;
  })();
  if (f === undefined) {
    const v = lankade ? Math.min(vmax('X1'), vmax('X2')) : 0;
    return mal.map((m) => ({ axel: m.axel, mal: m.till, hast: lankade && (m.axel === 'X1' || m.axel === 'X2') ? v : 0 }));
  }
  const bana = (f * 1000) / 60;
  const langd = Math.hypot(...mal.map((m) => m.till - m.fran));
  if (langd < 1e-9) return mal.map((m) => ({ axel: m.axel, mal: m.till, hast: bana }));
  const tid = langd / bana;
  let skala = 1;
  for (const m of mal) {
    const v = Math.abs(m.till - m.fran) / tid;
    if (v > vmax(m.axel)) skala = Math.min(skala, vmax(m.axel) / v);
  }
  return mal.map((m) => ({ axel: m.axel, mal: m.till, hast: Math.max(0.1, (Math.abs(m.till - m.fran) / tid) * skala) }));
}

/**
 * Vilken NC-kanal som har axeln innan någon kanal hämtat den (04 §5.2, kanaltabellen ur cnc\upg\.strdef och
 * .call_ax): kanal 1 CALL_AXF_X12 (X1, X2), kanal 2 CALL_AXF_SAEGE_Y + CALL_AX_SAEGE (Y1, Z1, C1, A1) och
 * Unterflur CALL_AX_SPINDEL_Y_U (Y3, Z3), kanal 3 CALL_AXF_SPINDEL (Z2, C2). [T: NC:ns startfördelning skapas
 * av pc85li_init och sparas inte som text, 04 §12 punkt 1.]
 */
export const KANAL_START: Record<AxelNamn, number> = { X1: 1, X2: 1, Y1: 2, Z1: 2, C1: 2, A1: 2, Z2: 3, C2: 3, Y3: 2, Z3: 2 };

/**
 * Feedhold-målen ur orsakerna "<mål>: <text>" (src/control/lagen.ts laggFeedhold): 'ALLA', kanal 'BE1'…'BE4'
 * (även 'BE2+BE3') eller en axel ('X2', 'Y3' …). En orsak med okänt mål stoppar allt (försiktigt).
 */
export function feedholdMal(orsaker: string[]): { alla: boolean; kanaler: Set<number>; axlar: Set<string> } {
  const ut = { alla: false, kanaler: new Set<number>(), axlar: new Set<string>() };
  for (const o of orsaker) {
    const i = o.indexOf(':');
    const mal = i >= 0 ? o.slice(0, i).trim() : '';
    let kand = false;
    for (const del of mal.split('+')) {
      const k = /^BE([1-4])$/.exec(del);
      if (del === 'ALLA') ut.alla = true;
      else if (k) ut.kanaler.add(Number(k[1]));
      else if ((AXLAR as readonly string[]).includes(del)) ut.axlar.add(del);
      else continue;
      kand = true;
    }
    if (!kand) ut.alla = true;
  }
  return ut;
}

export class Axelstyrning {
  private pagaende = new Map<AxelNamn, Pagaende>();
  /** Kanalen som senast hämtade axeln (#CALL AX; axeln stannar i kanalen tills någon annan hämtar den). */
  private readonly agare = new Map<AxelNamn, number>(Object.entries(KANAL_START) as [AxelNamn, number][]);
  private avbrytPuls = false;
  /** Tvärsnitt bredd·höjd för aktuell del (0 = ingen del). */
  tvarsnitt = 0;
  /** X2 håller balken (information; REDUCERAD gäller X1 och X2 lika, PLC 98237/104143). */
  x2Haller = false;

  /** Starta ett block (alla axlar på en gång) i NC-kanalen . Pågående kommandon för samma axlar ersätts. */
  starta(k: Axelkommando[], kanal = 1): void {
    for (const a of k) {
      this.pagaende.set(a.axel, { k: a, fas: 'forbered' });
      this.agare.set(a.axel, kanal);
    }
  }

  /** Kanalen som har axeln just nu. */
  kanal(axel: AxelNamn): number {
    return this.agare.get(axel) ?? KANAL_START[axel];
  }

  /** Avbryt allt (AVBRYT-flank nästa skrivning, START och MATNING av). */
  avbryt(): void {
    this.pagaende.clear();
    this.avbrytPuls = true;
  }

  /**
   * Läser ingångarna: är blocket klart? En axel bedöms först när START = TRUE har skrivits i en tidigare
   * scan – anläggningen har då sett flanken (Korning: anläggningen räknar före styrningen).
   * Klar = ingen rörelse och (KLAR inom 1 mm från målet, eller MATT vid mätfärd).
   */
  utvardera(c: Styrkontext): { klar: boolean; fel?: string } {
    const io = c.io;
    let klar = true;
    let fel: string | undefined;
    for (const [axel, p] of this.pagaende) {
      if (p.fas !== 'start_skrivet') {
        klar = false;
        continue;
      }
      if (io.x(ax(axel, 'FEL'))) fel = `axelfel ${axel}`;
      const ror = io.x(ax(axel, 'RORELSE'));
      const framme = io.x(ax(axel, 'KLAR')) && Math.abs(io.n(ax(axel, 'IST')) - p.k.mal) <= 1;
      const matt = p.k.matning === true && io.x(ax(axel, 'MATT'));
      if (ror || !(framme || matt)) klar = false;
    }
    return { klar, fel };
  }

  /**
   * Skriver utgångarna: MAL/HAST/MATNING/START, STOPP (feedhold per axel: stopp(axel, kanalen som har den)),
   * AVBRYT och REDUCERAD.
   */
  skriv(c: Styrkontext, stopp: boolean | ((axel: AxelNamn, kanal: number) => boolean)): void {
    const io = c.io;
    const begard = c.delat.get(DELAT_REDUCERAD) as Record<string, boolean> | undefined;
    const egen = this.tvarsnitt > param('TVARSNITT_REDUCERAD_HAST');
    for (const a of AXLAR) {
      io.skriv(ax(a, 'STOPP'), typeof stopp === 'boolean' ? stopp : stopp(a, this.kanal(a)));
      io.skriv(ax(a, 'AVBRYT'), this.avbrytPuls);
      if (a === 'X1' || a === 'X2') io.skriv(ax(a, 'REDUCERAD'), begard?.[a] ?? egen);
      if (this.avbrytPuls) {
        io.skriv(ax(a, 'START'), false);
        io.skriv(ax(a, 'MATNING'), false);
      }
    }
    this.avbrytPuls = false;
    for (const [axel, p] of this.pagaende) {
      if (p.fas === 'forbered') {
        io.skriv(ax(axel, 'MAL'), p.k.mal);
        io.skriv(ax(axel, 'HAST'), p.k.hast);
        io.skriv(ax(axel, 'MATNING'), p.k.matning === true);
        io.skriv(ax(axel, 'START'), false);
        p.fas = 'mal_skrivet';
      } else {
        io.skriv(ax(axel, 'START'), true);
        p.fas = 'start_skrivet';
      }
    }
  }

  /** Avsluta blocket: START och MATNING av, glöm målen. */
  slapp(c: Styrkontext): void {
    for (const axel of this.pagaende.keys()) {
      c.io.skriv(ax(axel, 'START'), false);
      c.io.skriv(ax(axel, 'MATNING'), false);
    }
    this.pagaende.clear();
  }

  /** Axlarna i det pågående blocket. */
  axlar(): AxelNamn[] {
    return [...this.pagaende.keys()];
  }
}

/** Ärläget för en axel. */
export function ist(c: Styrkontext, axel: AxelNamn): number {
  return c.io.n(ax(axel, 'IST'));
}

/** Mätresultatet efter en mätfärd. */
export function mattResultat(c: Styrkontext, axel: AxelNamn): { matt: boolean; pos: number } {
  return { matt: c.io.x(ax(axel, 'MATT')), pos: c.io.n(ax(axel, 'MATTPOS')) };
}

/** Alla axlars ärlägen (för kollisionsprövning). */
export function allaIst(c: Styrkontext): Record<string, number> {
  const ut: Record<string, number> = {};
  for (const a of AXLAR) ut[a] = c.io.n(ax(a, 'IST'));
  return ut;
}
