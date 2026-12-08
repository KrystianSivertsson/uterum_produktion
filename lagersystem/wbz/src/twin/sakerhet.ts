/**
 * Säkerhetskretsen – LÅST komponent (ARKITEKTUR.md grundregel 1, 03 §4, 05 §7).
 *
 * I maskinen är detta certifierad hårdvara som styrningen aldrig kan påverka. Här är det en
 * minimal modell så att den egna styrningen kan provas mot rätt signaler. Modellen utgår från
 * PIQ_012_5000_00:s simuleringslogik (03 §4: "Steuerung ist ein" blir TRUE på begäran K318 eller
 * när den redan var till och inget nödstopp; "Schutztür" motsvarande; "Rückmeldung Antrieb ein"
 * följer K358) och kompletteras med det hårdvaran gör:
 *
 *  - Nödstoppskrets PNOZ X10.11P (=012-A315): öppnas direkt av nödstopp eller påkörningsskyddet X1
 *    (05 §7 #1–2). Sluts först med begäran K318 ("Steuerung EIN" måste tryckas efter upplåsning).
 *    Återkoppling A315. Matar 24N-gruppen (utgångar "efter Not-Aus", 05 §6.4) [T: 24N = A315].
 *  - Dörrkrets PNOZ X3P (=012-A341): sluten när dörren är stängd, nödstoppskretsen sluten och K348
 *    ("Schutztür ein", sätts av PLC:n när spindeln står, 03 §2.3) har gett start. Återkoppling A341.
 *    Zuhaltung: dörren går bara att öppna när K348 ligger och spindel S3 och såg står still
 *    (låsmagneten i serie med stilleståndsvakterna =121-A118 och =131-A108, 05 §7 #3–4) [T].
 *  - Drivfrigivning PNOZ XV3P (=012-A351): drar när A315, A341 och begäran K358 finns. Direkta
 *    kontakter ger återkopplingen A351; de fördröjda kontakterna (4 s frånfallsfördröjning, 05 §7 #5)
 *    matar "Rückführkreis Antriebe" (CU X122.1 = STO-val p9620), TM54F DI0 och KEB-reglerfrigivningen,
 *    dvs. drivfrigivningen och 24O-gruppen ("efter Not-Aus fördröjt", 05 §6.4).
 *
 * Styrningen kan aldrig sätta återkopplingarna själv: kretsens tillstånd ligger i privata fält,
 * A315/A341/A351 skrivs om varje cykel ur tillståndet, och drivfrigivning/matning till axlar och
 * ventiler läses ur tillståndet – aldrig ur I/O-avbilden. Instansen är fryst.
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggningsdel, Varld } from '../core/delar.ts';
import { Fordrojning } from './komponenter.ts';

/** Reläernas tillslagstid [T: typisk PNOZ-reaktionstid, kortare än PLC:ns filter TON 3 s på A315/A351, 03 §2.3]. */
export const PNOZ_TILLSLAG_MS = 50;
/** Frånfallsfördröjning för drivfrigivningen [V 05 §7 #5: "PILZ-relä med 4 s frånfallsfördröjning"]. */
export const DRIV_FRANFALL_MS = 4000;

export interface SakerhetsStatus {
  nodstoppIntryckt: boolean;
  pakorningsskydd: boolean;
  dorrOppen: boolean;
  dorrLast: boolean;
  a315: boolean;
  a341: boolean;
  a351: boolean;
  drivfrigivning: boolean;
  matning24N: boolean;
  matning24O: boolean;
}

export class Sakerhetskrets implements Anlaggningsdel {
  readonly namn = 'sakerhet';
  #nodstopp = false;
  #dorrOppen = false;
  #pakorning = false;
  #a315 = false;
  #a341 = false;
  #rela = false;
  #fordrojd = false;
  #k348 = false;
  #franfallSedan: number | null = null;
  readonly #k318Till = new Fordrojning(PNOZ_TILLSLAG_MS);
  readonly #k348Till = new Fordrojning(PNOZ_TILLSLAG_MS);
  readonly #k358Till = new Fordrojning(PNOZ_TILLSLAG_MS);
  readonly #stilla: () => boolean;

  /** `stilla`: spindel S3 och sågklinga står (stilleståndsvakterna), för zuhaltung. */
  constructor(stilla: () => boolean) {
    this.#stilla = stilla;
    Object.freeze(this);
  }

  // ── Operatörens handlingar ────────────────────────────────────────────────────

  tryckNodstopp(): void {
    this.#nodstopp = true;
    this.#a315 = false;
    this.#a341 = false;
    this.#rela = false;
  }

  /** Lås upp nödstoppsknappen. Kretsen sluts först när styrningen begär K318 ("Steuerung ein"). */
  aterstallNodstopp(): void {
    this.#nodstopp = false;
  }

  /** Försök öppna skyddsdörren. Returnerar false om zuhaltungen håller den låst. */
  oppnaDorr(): boolean {
    if (this.dorrLast) return false;
    this.#dorrOppen = true;
    this.#a341 = false;
    this.#rela = false;
    return true;
  }

  stangDorr(): void {
    this.#dorrOppen = false;
  }

  /** Zuhaltung: låst om K348 saknas eller spindel/såg inte står still. */
  get dorrLast(): boolean {
    return !this.#dorrOppen && !(this.#k348 && this.#stilla());
  }

  // ── Läsning (bara läsning – inget kan skrivas utifrån) ───────────────────────

  get drivfrigivning(): boolean {
    return this.#fordrojd;
  }
  get matning24N(): boolean {
    return this.#a315;
  }
  get matning24O(): boolean {
    return this.#fordrojd;
  }
  get dorrOppen(): boolean {
    return this.#dorrOppen;
  }
  get nodstoppIntryckt(): boolean {
    return this.#nodstopp;
  }

  status(): SakerhetsStatus {
    return {
      nodstoppIntryckt: this.#nodstopp,
      pakorningsskydd: this.#pakorning,
      dorrOppen: this.#dorrOppen,
      dorrLast: this.dorrLast,
      a315: this.#a315,
      a341: this.#a341,
      a351: this.#rela,
      drivfrigivning: this.#fordrojd,
      matning24N: this.#a315,
      matning24O: this.#fordrojd,
    };
  }

  steg(_dtMs: number, nu: number, io: IoImage, varld: Varld): void {
    // Begäran från styrningen (24V-utgångar, före nödstopp).
    const k318 = io.x('QX_24V_A4_012_K318');
    this.#k348 = io.x('QX_24V_A4_012_K348');
    const k358 = io.x('QX_24V_A4_012_K358');
    this.#pakorning = varld.fel.has('012.paakoerningsskydd');

    // PNOZ X10.11P – nödstoppskretsen.
    if (this.#nodstopp || this.#pakorning) {
      this.#a315 = false;
      this.#k318Till.kor(false, nu);
    } else if (this.#k318Till.kor(k318, nu)) {
      this.#a315 = true;
    }

    // PNOZ X3P – dörrkretsen.
    if (!this.#a315 || this.#dorrOppen) {
      this.#a341 = false;
      this.#k348Till.kor(false, nu);
    } else if (this.#k348Till.kor(this.#k348, nu)) {
      this.#a341 = true;
    }

    // PNOZ XV3P – drivfrigivning (direkta kontakter).
    const villkor = this.#a315 && this.#a341;
    this.#rela = villkor && this.#k358Till.kor(k358 && villkor, nu);

    // Fördröjda kontakter: till direkt, från 4 s efter reläet fallit.
    if (this.#rela) {
      this.#fordrojd = true;
      this.#franfallSedan = null;
    } else if (this.#fordrojd) {
      if (this.#franfallSedan === null) this.#franfallSedan = nu;
      if (nu - this.#franfallSedan >= DRIV_FRANFALL_MS) this.#fordrojd = false;
    }

    io.skriv('IX_24V_A4_012_A315', this.#a315);
    io.skriv('IX_24V_A4_012_A341', this.#a341);
    io.skriv('IX_24V_A4_012_A351', this.#rela);
  }

  felTyper(): { id: string; text: string }[] {
    return [{ id: '012.paakoerningsskydd', text: 'Påkörningsskyddet X1 har löst ut (S68/S69 i nödstoppskedjan)' }];
  }
}
