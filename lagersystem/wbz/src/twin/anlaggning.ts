/**
 * Den digitala tvillingen: alla anläggningsdelar som delar en Varld (balkarna och aktiva fel).
 *
 * Ordningen i en cykel (fast, deterministisk):
 *   1. sakerhet     – K318/K348/K358 → A315/A341/A351, drivfrigivning, 24N/24O (låst komponent)
 *   2. matning      – KL104/KL110/KL101/KL108 ur säkerhetskretsen och säkringsfel
 *   3. panel        – 017-panelens ingångar (knapptryck, nyckelbrytare, nödstoppsstatus, override)
 *   4. matsond      – reläerna K522/K523 ställer om
 *   5. axlar        – axlarna rör sig (X1:s mätsond ser balkarna som de låg i cykelns början)
 *   6. balkar       – balkar som X1/X2 håller följer med; slitningar ger FEL på axlarna
 *   7. 618, 610, 210, 710 – cylindrar, grepp, transport på tvärbordet, utskjutning, stationernas givare
 *   8. spindlar     – S3, sågens och underflurens KEB-omriktare
 *   9. bearbetning  – kapning och borrning/fräsning (kan dela balkar)
 *  10. kringutrustning – 331/332/261/001/101/105/111/051/151/131/122/470/471/472
 *  11. givare       – B523, B526 och axlarnas status ur slutlägena
 * Styrningen ser alltså cykelns slutläge, precis som PLC:ns PIQ-kopiering (01 §14.1).
 */

import type { IoImage } from '../core/io.ts';
import type { Anlaggning } from '../core/korning.ts';
import type { Anlaggningsdel, Balk, Varld } from '../core/delar.ts';
import type { Knapp, Operatorshandling } from '../server/protokoll.ts';
import { Logg } from './komponenter.ts';
import type { Handelse } from './komponenter.ts';
import { Balkregister } from './balkar.ts';
import type { Bitram } from './balkar.ts';
import type { Svep } from './svep.ts';
import { Sakerhetskrets } from './sakerhet.ts';
import type { SakerhetsStatus } from './sakerhet.ts';
import { Matning } from './matning.ts';
import { Panel } from './panel.ts';
import { Matsond } from './matsond.ts';
import { Axelpark } from './axlar.ts';
import { Station618 } from './station618.ts';
import { Station610 } from './station610.ts';
import { Station210 } from './station210.ts';
import { Station710 } from './station710.ts';
import { Spindlar, EXTRA_SIGNALER } from './spindlar.ts';
import { Bearbetning } from './bearbetning.ts';
import { Kringutrustning } from './kringutrustning.ts';
import { Spindelverktyg } from './verktyg.ts';
import { geometriRitning, x2RefU } from './geometri.ts';

export { EXTRA_SIGNALER } from './spindlar.ts';

export interface Tvilling {
  anlaggning: Anlaggning;
  varld: Varld;
  laggBalk(langd: number, bredd: number, hojd: number, framande?: number): Balk;
  /**
   * Operatörens handling. `kvartsvarv` gäller 'balkVand' (standard 1 = 90°, +1 = översidan blir framsida); protokollets
   * 'operator' skickar ingen vinkel, kommandot vandBalk(id, kvartsvarv) gör det.
   */
  operator(h: Operatorshandling, kvartsvarv?: number): void;
  knapp(k: Knapp): void;
  felTyper(): { id: string; text: string; del: string }[];
  sattFel(id: string, aktiv: boolean): void;
  geometri: Record<string, unknown>;
  // ── Utöver kontraktet ──
  /** Anläggningsdelarna i körordning (för gränssnittet). */
  delar: Anlaggningsdel[];
  /** Tvillingens händelselogg (operatörshandlingar, grepp, kapningar, kollisioner). */
  handelser: Handelse[];
  /** Säkerhetskretsens tillstånd (bara läsning). */
  sakerhet(): SakerhetsStatus;
  /** Ta bort en bestämd balk ur linjen. */
  taBortBalk(id: string): boolean;
  /** Lägg ett verktyg (tools.xml-nummer) i spindeln, eller töm den (null). */
  sattVerktyg(nr: number | null): void;
  /**
   * Operatören vänder balken `kvartsvarv` kvartsvarv kring längdaxeln (+1 = översidan blir framsida, del.ts
   * orientering +1). Går inte när en gripare eller spännare håller den. Bredd och höjd (210:s givare) och
   * svepens ram följer. Returnerar false om balken inte finns eller hålls.
   */
  vandBalk(id: string, kvartsvarv: number): boolean;
  /** Svepen på balkbiten i balkens egen ram (x från bitens framände, y från nollkanten, z från bädden). */
  svep(id: string): Svep[];
  /** Biten för facit (src/twin/facit.ts): svep och ändplan med råämnets x i kvartsvarvet k (standard: nuvarande). */
  bitram(id: string, kvartsvarv?: number): Bitram | undefined;
  /** Extra virtuella signaler (KEB-PDO ord [1]); definieras i IoImage vid första cykeln. */
  extraSignaler: typeof EXTRA_SIGNALER;
  /** Delarna, för tester och gränssnitt. */
  komponenter: {
    sakerhet: Sakerhetskrets;
    matning: Matning;
    panel: Panel;
    matsond: Matsond;
    axlar: Axelpark;
    s618: Station618;
    s610: Station610;
    s210: Station210;
    s710: Station710;
    spindlar: Spindlar;
    verktyg: Spindelverktyg;
    bearbetning: Bearbetning;
    kring: Kringutrustning;
    balkar: Balkregister;
  };
}

export function skapaTvilling(): Tvilling {
  const varld: Varld = { balkar: [], fel: new Set<string>(), nu: 0 };
  const logg = new Logg();
  const balkar = new Balkregister(varld, logg);
  // Säkerhetskretsens zuhaltung frågar stilleståndsvakterna (spindel och såg), som skapas efter den.
  let spindlarRef: Spindlar | null = null;
  const sakerhet = new Sakerhetskrets(() => spindlarRef?.stilla() ?? true);
  const matning = new Matning(sakerhet, varld);
  const spindlar = new Spindlar(matning);
  spindlar.kopplaSakerhet(sakerhet);
  spindlarRef = spindlar;

  const panel = new Panel(varld, () => sakerhet.nodstoppIntryckt);
  const matsond = new Matsond(balkar, varld);
  const axlar = new Axelpark(() => sakerhet.drivfrigivning, logg);
  axlar.sondX1 = (x, x1Start) => matsond.signal(x, x1Start);
  const s618 = new Station618(balkar, matning, axlar, logg);
  const s610 = new Station610(balkar, matning, axlar, logg);
  const s210 = new Station210(balkar, matning, logg);
  const s710 = new Station710(balkar, matning, axlar, logg);
  const verktyg = new Spindelverktyg(matning, axlar, logg);
  const bearbetning = new Bearbetning(balkar, axlar, spindlar, verktyg, logg);
  const kring = new Kringutrustning(matning, sakerhet, matsond, axlar);
  bearbetning.koppla({ s210, kring });
  const luft = () => !varld.fel.has('001.druckluft_fehlt');
  s618.luft = luft;
  s610.luft = luft;
  s210.luft = luft;
  s710.luft = luft;
  kring.luft = luft;
  verktyg.luft = luft;

  const delar: Anlaggningsdel[] = [sakerhet, matning, panel, matsond, axlar, s618, s610, s210, s710, spindlar, verktyg, bearbetning, kring];
  const felKatalog = new Map<string, { id: string; text: string; del: string }>();
  for (const d of delar) for (const f of d.felTyper?.() ?? []) felKatalog.set(f.id, { ...f, del: d.namn });

  let definierad = false;
  const anlaggning: Anlaggning = {
    steg(dtMs: number, nu: number, io: IoImage): void {
      if (!definierad) {
        for (const s of EXTRA_SIGNALER) io.definiera(s);
        definierad = true;
      }
      varld.nu = nu;
      sakerhet.steg(dtMs, nu, io, varld);
      matning.steg(dtMs, nu, io, varld);
      panel.steg(dtMs, nu, io);
      matsond.steg(dtMs, nu, io);
      axlar.steg(dtMs, nu, io, varld);
      const slitningar = balkar.folj(axlar.pos('X1'), x2RefU(axlar.pos('X2')), nu);
      for (const s of slitningar) {
        logg.skriv(nu, 'balkar', s.text);
        for (const a of s.axlar) axlar.sattFel(a, `balken ${s.balk} slits isär`, nu);
      }
      balkar.uppdateraPlatser();
      s618.steg(dtMs, nu, io, varld);
      s610.steg(dtMs, nu, io, varld);
      s210.steg(dtMs, nu, io, varld);
      s710.steg(dtMs, nu, io, varld);
      spindlar.steg(dtMs, nu, io, varld);
      verktyg.steg(dtMs, nu, io, varld);
      bearbetning.steg(dtMs, nu, io, varld);
      kring.steg(dtMs, nu, io, varld);
      balkar.uppdateraPlatser();
      // Givare som beror på slutlägena
      const x1 = axlar.pos('X1');
      io.skriv('IX_24V_Z2_610_B523', matsond.b523(x1));
      io.skriv('IX_24V_G2_210_B526', matsond.b526(x1));
      axlar.skrivStatus(io);
    },
  };

  const tvilling: Tvilling = {
    anlaggning,
    varld,
    laggBalk(langd, bredd, hojd, framande) {
      const b = s618.laggBalk(langd, bredd, hojd, framande);
      logg.skriv(varld.nu, 'operator', `Balk ${b.id} ${langd} × ${bredd} × ${hojd} lagd på 618-bordet`);
      return b;
    },
    operator(h, kvartsvarv = 1) {
      const t = varld.nu;
      switch (h) {
        case 'nodstopp':
          sakerhet.tryckNodstopp();
          logg.skriv(t, 'operator', 'Nödstopp intryckt');
          break;
        case 'nodstoppAterstall':
          sakerhet.aterstallNodstopp();
          logg.skriv(t, 'operator', 'Nödstoppet upplåst (Steuerung ein krävs)');
          break;
        case 'dorrOppna':
          logg.skriv(t, 'operator', sakerhet.oppnaDorr() ? 'Skyddsdörren öppnad' : 'Skyddsdörren är låst (zuhaltung) – öppnas inte');
          break;
        case 'dorrStang':
          sakerhet.stangDorr();
          logg.skriv(t, 'operator', 'Skyddsdörren stängd');
          break;
        case 'balkVand': {
          const b = s618.pabordet()[0];
          if (!b) {
            logg.skriv(t, 'operator', 'Ingen balk på 618-bordet att vända');
            break;
          }
          // Umkanten kvartsvarv · 90° kring längdaxeln: bredd och höjd byter plats vid udda antal (01 §9.8).
          if (balkar.vand(b, kvartsvarv, t)) logg.skriv(t, 'operator', `Balk ${b.id} vänd ${kvartsvarv * 90}° (nu ${b.bredd} × ${b.hojd})`);
          else logg.skriv(t, 'operator', `Balk ${b.id} hålls och kan inte vändas`);
          break;
        }
        case 'balkTaBort': {
          const kandidat =
            varld.balkar.find((b) => b.plats === 'bord710' && b.v > 0) ??
            varld.balkar.find((b) => b.plats === 'bord710' && b.hallsAv.length === 0) ??
            s618.pabordet()[0] ??
            varld.balkar.find((b) => b.plats !== 'uttagen' && b.hallsAv.length === 0);
          if (!kandidat) {
            logg.skriv(t, 'operator', 'Ingen balk att ta bort');
            break;
          }
          balkar.taUt(kandidat, t, 'borttagen av operatören');
          logg.skriv(t, 'operator', `Balk ${kandidat.id} borttagen`);
          break;
        }
      }
    },
    knapp(k) {
      panel.knapp(k);
      logg.skriv(varld.nu, 'operator', `Knapp ${k}`);
    },
    felTyper() {
      return [...felKatalog.values()];
    },
    sattFel(id, aktiv) {
      if (!felKatalog.has(id)) throw new Error(`Okänt fel: ${id}`);
      if (aktiv) varld.fel.add(id);
      else varld.fel.delete(id);
      logg.skriv(varld.nu, 'felinjektion', `${aktiv ? 'Aktiverat' : 'Avaktiverat'}: ${id}`);
    },
    geometri: geometriRitning(),
    delar,
    handelser: logg.rader,
    sakerhet: () => sakerhet.status(),
    taBortBalk(id) {
      const b = balkar.hamta(id);
      if (!b || b.plats === 'uttagen') return false;
      balkar.taUt(b, varld.nu, 'borttagen av operatören');
      return true;
    },
    sattVerktyg(nr) {
      verktyg.iSpindeln = nr;
    },
    vandBalk(id, kvartsvarv) {
      const b = balkar.hamta(id);
      if (!b || !balkar.vand(b, kvartsvarv, varld.nu)) {
        logg.skriv(varld.nu, 'operator', `Balk ${id} kan inte vändas (${b ? 'hålls av ' + b.hallsAv.join(', ') : 'finns inte'})`);
        return false;
      }
      logg.skriv(varld.nu, 'operator', `Balk ${id} vänd ${kvartsvarv} kvartsvarv (nu ${b.bredd} × ${b.hojd})`);
      return true;
    },
    svep(id) {
      const b = balkar.hamta(id);
      return b ? balkar.svepIBalkensRam(b) : [];
    },
    bitram(id, kvartsvarv) {
      const b = balkar.hamta(id);
      return b ? balkar.bitram(b, kvartsvarv) : undefined;
    },
    extraSignaler: EXTRA_SIGNALER,
    komponenter: { sakerhet, matning, panel, matsond, axlar, s618, s610, s210, s710, spindlar, verktyg, bearbetning, kring, balkar },
  };
  return tvilling;
}
