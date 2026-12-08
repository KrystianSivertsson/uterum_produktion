/**
 * Kontraktet för fas 2 mellan tre lager:
 *
 *   src/job/processer/  BTL-bearbetning → Processgeometri (vad som ska bort + hur det tillverkas, i delens ram)
 *   src/job/cam/        Komponent → Bana (verktyg, enhet, axelmål och M-funktioner)
 *   src/twin/facit.ts   Avverkning ↔ det tvillingens verktyg faktiskt skar bort
 *
 * RAM: delens BTL-ram (del.ts): x ∈ [0, LENGTH] längs balken (0 = balkstart = änden som går först in i
 * maskinen), y ∈ [0, HEIGHT], z ∈ [0, WIDTH], mm. Sidorna RS1–RS4 och sidramarna som i del.ts (sidram).
 * Allt här är oberoende av orienteringen; maskinens ram fås med tillMaskin/riktningTillMaskin (del.ts).
 *
 * Komponenterna motsvarar WuPWorks komponenter (07 §5): snitt = SG/Sg_RBE/Sg_pp, ficka = PAF/TA/PZF
 * (horisontell ficka runt en tapp = ficka med ö), borr = BO, markering = MPL/KN.
 */

import type { Vek3 } from './del.ts';

/** Plan genom R med enhetsnormalen N. */
export interface Plan {
  R: Vek3;
  N: Vek3;
}

/**
 * Hållbrygga i ett genomgående sågsnitt (kilpar.ts): klingan lyfts så att `hojd` mm material blir kvar i snittets
 * botten (där klingan går ut) över `langd` mm längs snittlinjen, centrerat på delens x = `x`. Bitarna på var sin sida
 * hänger då ihop tills operatören bryter isär dem (HOMAG:s "Stege", t5_Sg_pp N0204–N0251).
 */
export interface Brygga {
  x: number;
  langd: number;
  hojd: number;
}

/** Konvex volym: alla p med N·(p − R) ≤ 0 för varje plan (N pekar UT ur volymen). Snittas implicit med delens låda. */
export interface Konvex {
  plan: Plan[];
}

/** Borrcylinder: från `start` (på ytan eller utanför) längs `axel` (enhet, in i materialet) `djup` mm. */
export interface Cylinder {
  start: Vek3;
  axel: Vek3;
  djup: number;
  diameter: number;
}

/**
 * Facit: det som ska bort ur delen för en bearbetning = unionen av volymerna och cylindrarna.
 * Materialet utanför unionen ska vara kvar. Inre hörn som ett roterande verktyg inte når (hörnradie)
 * räknas inte som fel om de ligger närmare en konkav kant än `hornTolerans` mm (standard 13 mm, halva
 * största fräsen 106/104 Ø25 + 0,5).
 */
export interface Avverkning {
  volymer: Konvex[];
  cylindrar: Cylinder[];
  hornTolerans?: number;
}

export type Komponent =
  /**
   * SG: sågsnitt i planet `plan`. `plan.N` pekar mot materialet som ska BORT (från ytan som blir kvar).
   * `inom` = snittet får bara ta bort material inom den konvexa volymen (kärvar, sågsnitt med begränsat
   * djup, fogytor som möts i en innerkant); utan `inom` går snittet genom hela delen (kap, längdsnitt).
   */
  /**
   * `fard` = färdriktningen längs snittlinjen i delens ram när källan anger den (MPR:ens t5Sg_3-punkter och makrots
   * ordning, mpr-las.ts); annars väljer CAM den som maskinens t5Sg_3 (cam/sagriktning.ts).
   */
  | { typ: 'snitt'; plan: Plan; inom?: Konvex; kalla: string; bryggor?: Brygga[]; fard?: Vek3 }
  /**
   * PAF/TA/PZF: ficka. `golv.N` pekar UT ur materialet, mot verktyget (verktygsaxeln från spetsen mot
   * spindeln = +golv.N). `kontur` = ytterkonturen i golvplanet (moturs sett från +N), `oppen[i]` = kanten
   * kontur[i] → kontur[i+1] är öppen (verktyget får gå ut över den). `oar` = konturer som ska stå kvar
   * (tappen i en horisontell ficka runt en tapp). `djup` = största avstånd längs +N från golvet till ytan.
   * `vaggVinkel` = väggarnas lutning mot golvets normal i grader (0 = raka väggar, 15 = laxstjärt).
   * `hornradie` = största tillåtna inre hörnradie (BTL-processens radie, 0 = skarpt hörn begärt).
   */
  | {
      typ: 'ficka';
      golv: Plan;
      kontur: Vek3[];
      oppen: boolean[];
      oar?: Vek3[][];
      djup: number;
      vaggVinkel?: number;
      hornradie?: number;
      /**
       * Väggarnas verkliga plan per konturkant (samma index som kontur/oppen; null = öppen kant), N ut ur volymen som
       * ska bort. Konturen säger bara var väggen möter golvet; står väggen inte vinkelrätt mot golvet (lutande golv mot
       * lodräta väggar, t.ex. 038 Schloss) begränsar CAM:s sågficka varje lager med det här planet i stället för ett
       * plan vinkelrätt mot golvet (som annars sågade förbi väggen ≈ kerf·tan(vinkeln) per lager).
       */
      vaggplan?: (Plan | null)[];
      kalla: string;
    }
  /** BO: borrning. `genom` = hålet går igenom (borret ska gå 2 mm förbi utgången). */
  | { typ: 'borr'; cyl: Cylinder; genom: boolean; kalla: string }
  /** MPL/KN: märklinjer på sidan `sida` (1–4) och valfri text. Punkterna ligger på sidans yta. */
  | {
      typ: 'markering';
      sida: number;
      linjer: { a: Vek3; e: Vek3 }[];
      text?: { pos: Vek3; hojd: number; vinkel: number; innehall: string };
      kalla: string;
    };

/** En BTL-bearbetning tolkad: hur den tillverkas och vad som ska bort. */
export interface Processgeometri {
  komponenter: Komponent[];
  avverkning: Avverkning;
  /** Tolkningsanteckningar (val där specen inte räcker, med källa). */
  anm: string[];
}

/** Resultatet när CAM försöker tillverka en komponent. */
export type CamResultat<B> = { ok: true; banor: B[] } | { ok: false; orsak: string };
