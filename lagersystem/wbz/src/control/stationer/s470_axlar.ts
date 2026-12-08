/**
 * Modul 470 Achsen (och axeldelen av 250 CNC-gränssnittet): axelfrigivning, axelstatus,
 * sollvärdesövervakning, kollisionsboxar, axelspecifika feedholds och kollisionslarm.
 *
 * Weinmanns POU:er (CMU_470_5000_00 plc:58383, ordning plc:58455-58467):
 *   F_470_Achsen_Lastfrei → _Status → _Verriegelung_0 → _Verriegelung_1 →
 *   _Achsspezifischer_Feedhold → _Fehler_Meldungen → _Kollisionsabstand
 * samt drivfrigivningen i F_250_Enable_0002_05 (plc:85938-86703) och den förenklade
 * avstängningen i F_250_MachinePowerOff (plc:88796).
 *
 * Säkerheten styrs ALDRIG härifrån: styrningen läser återkopplingen A351 (Rückmeldung
 * Antrieb ein, säkerhetskretsen) och drivens ZSW1 och ger regulatorfrigivning bara när
 * båda finns (ARKITEKTUR.md grundregel 1, 03 §4).
 *
 * Filen innehåller också de gemensamma hjälpfunktioner som bearbetningsstationerna delar
 * (läsning av c.delat, IST/SOLL i PLC-enhet, Weinmanns meddelandelås, feedhold-orsaker).
 */

import type { Styrkontext, Styrningsdel } from '../../core/delar.ts';
import type { IoImage } from '../../core/io.ts';
import { Tillstandsmaskin, type Overgang as Overgang0 } from '../../core/tillstand.ts';
import { AXLAR, ax } from '../../core/axel.ts';
import { F_TRIG, R_TRIG, TOF, TON, TP } from '../../core/iec.ts';
import { definieraParameter, param } from '../../model/parametrar.ts';
import type { MAgare, MBuss } from '../mbuss.ts';
import type { LarmDef } from '../../core/larm.ts';
import {
  AXELINDEX,
  BOXAXLAR,
  GRUNDLAGE_FLAGGOR,
  KOLLISIONSMEDDELANDEN,
  Kollisionsmodell,
  X1_SW_PLUS_STANDARD,
  div10,
  kollisionsabstand,
  kollisionsgefahrYSpindelWzw,
  tiondelar,
  wzwDarfVorfahrenOderDrehen,
  type Boxresultat,
  type Kollisionsflaggor,
  type Kollisionsingang,
} from '../kollision.ts';
import { fix } from '../../model/maskin.ts';
import { l001, laggFeedhold } from '../lagen.ts';

// ═══════════════════════════════════════════════════════════════════════════
// Gemensamma hjälpfunktioner för bearbetningsstationerna
// ═══════════════════════════════════════════════════════════════════════════

type Overgang = Overgang0<Styrkontext>;

/** Säkerhetskretsens återkopplingar (03 §4) – läses, skrivs aldrig. */
export const SIG_A315_STEUERUNG_IST_EIN = 'IX_24V_A4_012_A315';
export const SIG_A341_SCHUTZTUER_GESCHLOSSEN = 'IX_24V_A4_012_A341';
export const SIG_A351_RUECKMELDUNG_ANTRIEB_EIN = 'IX_24V_A4_012_A351';
/** Begäran "Antrieb ein" (skrivs av lagen.ts, läses här för GX_002_ControlVoltageOn). */
export const SIG_K358_ANTRIEB_EIN = 'QX_24V_A4_012_K358';

/**
 * Läs en BOOL ur c.delat. Nycklarna är Weinmanns globala variabelnamn (t.ex.
 * 'GX_001_CNC_PRG_laeuft', 'GX_210_Spannung_vertikal_ist_offen'). Saknas nyckeln används
 * `standard` (värde eller funktion som räknar fram det ur I/O).
 */
export function delatX(c: Styrkontext, nyckel: string, standard: boolean | (() => boolean)): boolean {
  const v = c.delat.get(nyckel);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  return typeof standard === 'function' ? standard() : standard;
}

/** Läs ett tal ur c.delat ('VE.95', 'X_017_Wert_Override_Poti' …). */
export function delatN(c: Styrkontext, nyckel: string, standard: number): number {
  const v = c.delat.get(nyckel);
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return standard;
}

/** GAD_470_Istpos[n] i 0,1 mm (NC 0,1 µm / 1000, trunkerat; 02 §0, plc:93871-93875). */
export function ist01(io: IoImage, axel: string): number {
  return tiondelar(io.n(ax(axel, 'IST')));
}

/**
 * GAD_470_Sollpos[n] i 0,1 mm = NC:ns slutposition för pågående rörelse (FC_10_GetEndPositionAxe).
 * I den egna styrningen: målet AX.MAL medan axeln rör sig eller START ligger på, annars ärläget
 * (en stillastående NC-axel har slutposition = läge) [T, 02 §4.1].
 */
export function soll01(io: IoImage, axel: string): number {
  const aktiv = io.x(ax(axel, 'RORELSE')) || io.x(ax(axel, 'START'));
  return tiondelar(io.n(ax(axel, aktiv ? 'MAL' : 'IST')));
}

/** GAX_470_Achse_in_Position[n] (FC_10_GetPositionAxe): axeln står still [T]. */
export function iPosition(io: IoImage, axel: string): boolean {
  return !io.x(ax(axel, 'RORELSE'));
}

/**
 * Är avvikelsen `id` rättad (parameter RATTA_<id> = 1)? Parametrarna definieras i
 * bearbetning.ts; finns de inte (station provad fristående) gäller Weinmanns beteende.
 */
export function rattad(id: string): boolean {
  try {
    return param(`RATTA_${id}`) === 1;
  } catch {
    return false;
  }
}

/**
 * Weinmanns meddelandelås: `GX_<mu>_Meldung_n := villkor OR (Meldung_n AND NOT
 * GX_001_Taste_Stoerung_Quittieren)` (t.ex. plc:95700-95706). Larmhanteraren får
 * meddelandet som nivå (katalogens självhållning är FALSE = INTYP_Method 1).
 */
export class Meldung {
  q = false;
  kor(villkor: boolean, kvittera: boolean): boolean {
    this.q = villkor || (this.q && !kvittera);
    return this.q;
  }
}

/** Larm som nivå (FB_00_DiagInput med INTYP_Method 1). */
export function meddelande(c: Styrkontext, nyckel: string, aktiv: boolean, info?: string): void {
  c.larm.villkor(nyckel, aktiv, c.nu, info);
}

// ── Feedhold (lagen.ts: orsaker "<mål>: <text>", mål = ALLA / BE2 / BE2+BE3 / X2 …) ──
// lagen läser listan i början av nästa scan och sätter c.lage.feedhold.aktiv; stationerna
// sätter aldrig `aktiv` själva. Rörelsedelen kan fråga per axel med feedholdFor(c, 'X2').

/** Axelspecifik feedhold (FC_10_SetFeedHoldAxe / FB_10_SetFeedholdAxe). */
export function axelFeedhold(c: Styrkontext, axel: string, orsak: string): void {
  laggFeedhold(c, axel, orsak);
}

/** Kanalfeedhold (FB_10_SetFeedholdChannel, kanal 1–4 = BE1–BE4, 02 §1.1). */
export function kanalFeedhold(c: Styrkontext, kanal: number, orsak: string): void {
  laggFeedhold(c, `BE${kanal}`, orsak);
}

/** Feedhold på alla kanaler utan självhållning (GX_001_Feedhold_ohne_Selbsthaltung-källor, plc:61398-61410). */
export function feedholdAlla(c: Styrkontext, orsak: string): void {
  laggFeedhold(c, 'ALLA', orsak);
}

/** Registrera bara om M-funktionen saknar ägare (dummykvittenser som även F_001 har). */
export function registreraOmFri(m: MBuss, nr: number, a: MAgare): void {
  if (!m.harAgare(nr)) m.registrera(nr, a);
}

/** GTYP_001_A.Typ_R.X_017_Wert_Override_Poti, 0…1000 (03 §2.4, lagen.ts). */
export function overridePoti(c: Styrkontext): number {
  return l001(c).X_017_Wert_Override_Poti;
}

/** GX_001_CNC_PRG_laeuft (TOF 2 s på program kör, 03 §5.2; lagen.ts läser sekvensens 'GVX_250_CNCPRGRunning'). */
export function cncPrgLaeuft(c: Styrkontext): boolean {
  return l001(c).GX_001_CNC_PRG_laeuft;
}

/** GX_250_PRGGlobal_Running / GVX_250_CNCPRGRunning (F_250_Enable plc:86045-86058). */
export function prgGlobalRunning(c: Styrkontext): boolean {
  return l001(c).GVX_250_CNCPRGRunning || delatX(c, 'GX_250_PRGGlobal_Running', false);
}

/** GX_001_Zyklus_angehalten (stopp medan program går, självhållande till start; 03 §5.2). */
export function zyklusAngehalten(c: Styrkontext): boolean {
  return l001(c).GX_001_Zyklus_angehalten;
}

/** GX_001_Zyklus_stop: TRUE = INGEN stopp (03 §5.2). */
export function zyklusStopOk(c: Styrkontext): boolean {
  return l001(c).GX_001_Zyklus_stop;
}

/** GX_001_Zyklus_start (TOF 1 s efter knappen, 03 §5.2) eller Zyklus Start-flanken. */
export function zyklusStart(c: Styrkontext): boolean {
  return l001(c).GX_001_Zyklus_start || c.lage.zyklusStart;
}

/** GX_001_Taste_Zyklus_start (själva knappen) eller Zyklus Start-flanken. */
export function tasteZyklusStart(c: Styrkontext): boolean {
  return l001(c).GX_001_Taste_Zyklus_start || c.lage.zyklusStart;
}

/** GX_001_Taste_Stoerung_Quittieren (nivå som i PLC:n) eller kvitteringsflanken. */
export function quittieren(c: Styrkontext): boolean {
  return l001(c).GX_001_Taste_Stoerung_Quittieren || c.lage.kvittera;
}

/** GX_001_PRGAbort (programavbrott denna scan). */
export function prgAbort(c: Styrkontext): boolean {
  return l001(c).GX_001_PRGAbort || c.lage.programavbrott;
}

/** GT_001_Programmabbruch_1.Q: Zyklus Stopp hållen ≥ 2 s (03 §5.2). Publiceras inte av lagen ännu. */
export function programabbruch1(c: Styrkontext): boolean {
  return delatX(c, 'GT_001_Programmabbruch_1', false);
}

/** GX_001_Feedhold_ohne_Selbsthaltung (F_001_Feedhold plc:61398-61410). */
export function feedholdOhneSelbsthaltung(c: Styrkontext): boolean {
  return l001(c).GX_001_Feedhold_ohne_Selbsthaltung;
}

/**
 * Programavbrott som en station begär (GX_001_PRGAbort-källor i F_001_Programm_Abbruch
 * plc:65605-65616: 131 över-/underlast, 111 meddelande 3). Publiceras i c.delat
 * 'programavbrott_begard' = { nu, kallor[] } för lagen/sekvensen.
 */
export function begarProgramavbrott(c: Styrkontext, kalla: string): void {
  let l = c.delat.get('programavbrott_begard') as { nu: number; kallor: string[] } | undefined;
  if (!l || l.nu !== c.nu) {
    l = { nu: c.nu, kallor: [] };
    c.delat.set('programavbrott_begard', l);
  }
  l.kallor.push(kalla);
}

// ── Override- och Zyklus-angehalten-kedjorna (111, 122, 131; tillagda 2019) ──────

export type Overridevariant = '111' | '122' | '131';

export interface Overridekalla {
  /** Spindeln går (LX_Spindel_laeuft / GX_122_Spindel_laeuft / LX_131_Spindel_laeuft). */
  laeuft: () => boolean;
  /** LX_Saegen_Freigabe (bara 131, steg 4). */
  freigabe?: () => boolean;
  /** GEW_<mu>_Overrideueberwachung_Untergrenze (%). */
  gransProcent: () => number;
  t1: () => number;
  t2: () => number;
  tZyklus: () => number;
}

/**
 * Schrittkette "…stopp_bei_Override_kleiner_x" (steg 0–5) och "…stopp_bei_Zyklus_angehalten"
 * (steg 0–4) som deklarativa tillståndsmaskiner. Källor: 111 plc:76815-76957, 122 plc:79083-79250,
 * 131 plc:80792-80970. Varianternas skillnader är markerade. Tiderna räknas från stegets början
 * (Weinmanns TON startar en cykel senare, skillnad ≤ 1 scan).
 */
export class Overrideovervakning {
  readonly o: Tillstandsmaskin<Styrkontext>;
  readonly z: Tillstandsmaskin<Styrkontext>;
  private readonly mu: Overridevariant;
  private readonly k: Overridekalla;
  private ein = true;

  constructor(mu: Overridevariant, k: Overridekalla, larm: (nyckel: string) => void = () => {}) {
    this.mu = mu;
    this.k = k;
    const grans = (): number => k.gransProcent() * 10; // LX_Overrideueberwachung_Untergrenze := GEW*10
    const under = (c: Styrkontext): boolean => overridePoti(c) < grans();
    const o = (): Tillstandsmaskin<Styrkontext> => this.o;
    const z = (): Tillstandsmaskin<Styrkontext> => this.z;
    const steg2: Overgang[] = [
      { till: 'S3', text: 'Zeit_2 och override < gräns', nar: (c) => o().tidI(c.nu) >= k.t2() && under(c) },
      { till: 'S4', text: 'Zeit_2 och override ≥ gräns', nar: (c) => o().tidI(c.nu) >= k.t2() && !under(c) },
    ];
    // 131: "IF poti >= Untergrenze THEN 4" direkt i steg 2 (plc:80878-80880)
    if (mu === '131') steg2.push({ till: 'S4', text: 'override ≥ gräns (131)', nar: (c) => !under(c) });
    const steg4: Overgang[] = [{ till: 'S5', text: 'spindeln går och override ≥ gräns', nar: (c) => k.laeuft() && !under(c) }];
    if (mu === '131') {
      // plc:80892-80897
      steg4.push({ till: 'S1', text: 'spindeln går och override < gräns (131)', nar: (c) => k.laeuft() && under(c) });
      steg4.push({ till: 'S0', text: 'ingen Saegen_Freigabe (131)', nar: () => !(k.freigabe?.() ?? true) });
    }
    this.o = new Tillstandsmaskin<Styrkontext>(
      {
        namn: `${mu} Override-övervakning`,
        start: 'S0',
        tillstand: [
          { id: 'S0', steg: '0', text: 'Spindel läuft', overgangar: [{ till: 'S1', text: 'spindeln går och override < gräns', nar: (c) => k.laeuft() && under(c) }] },
          {
            id: 'S1',
            steg: '1',
            text: 'Wartezeit Zeit_1 (Override < x %)',
            overgangar: [
              { till: 'S2', text: 'Zeit_1 och override < gräns', nar: (c) => o().tidI(c.nu) >= k.t1() && under(c) },
              { till: 'S0', text: 'Zeit_1 och override ≥ gräns', nar: (c) => o().tidI(c.nu) >= k.t1() && !under(c) },
            ],
          },
          { id: 'S2', steg: '2', text: 'Feedhold auf Achsen, Warnmeldung', overgangar: steg2 },
          { id: 'S3', steg: '3', text: 'Feedhold auf Spindel, warten', overgangar: [{ till: 'S4', text: 'spindeln står och override ≥ gräns', nar: (c) => !k.laeuft() && !under(c) }] },
          { id: 'S4', steg: '4', text: 'Feedhold auf Spindel reset', overgangar: steg4 },
          {
            id: 'S5',
            steg: '5',
            text: 'Feedhold auf Achsen reset',
            overgangar: [{ till: 'S0', text: 'ingen feedhold utan självhållning och override ≥ gräns', nar: (c) => !feedholdOhneSelbsthaltung(c) && !under(c) }],
          },
        ],
      },
      larm,
    );
    const zSteg1: Overgang[] = [
      { till: 'Z2', text: 'Zyklus_angehalten-tid och fortfarande angehalten', nar: (c) => z().tidI(c.nu) >= k.tZyklus() && zyklusAngehalten(c) },
      { till: 'Z0', text: 'Zyklus_angehalten-tid och inte längre angehalten', nar: (c) => z().tidI(c.nu) >= k.tZyklus() && !zyklusAngehalten(c) },
    ];
    // 131: Taste_Zyklus_start före tiden → 3 (plc:80941-80944); 111: GX_001_Zyklus_Start → 0 (plc:76923-76926)
    if (mu === '131') zSteg1.push({ till: 'Z3', text: 'Zyklus Start före tiden (131)', nar: (c) => tasteZyklusStart(c) });
    if (mu === '111') zSteg1.push({ till: 'Z0', text: 'Zyklus Start före tiden (111)', nar: (c) => zyklusStart(c) });
    this.z = new Tillstandsmaskin<Styrkontext>(
      {
        namn: `${mu} Zyklus angehalten`,
        start: 'Z0',
        tillstand: [
          { id: 'Z0', steg: '0', text: 'Spindel läuft', overgangar: [{ till: 'Z1', text: 'spindeln går och Zyklus angehalten', nar: (c) => k.laeuft() && zyklusAngehalten(c) }] },
          { id: 'Z1', steg: '1', text: 'Wartezeit bis Zyklus Stopp auf Spindel wirkt', overgangar: zSteg1 },
          { id: 'Z2', steg: '2', text: 'Feedhold auf Spindel und Achsen', overgangar: [{ till: 'Z3', text: 'spindeln står och inte angehalten', nar: (c) => !k.laeuft() && !zyklusAngehalten(c) }] },
          {
            id: 'Z3',
            steg: '3',
            text: 'Feedhold Spindel reset, warten bis Spindel läuft',
            overgangar: [
              {
                till: 'Z4',
                text: 'inte angehalten',
                // 111: dessutom NOT LX_Feedhold_auf_Spindel_geben_wg_Override (plc:76935)
                nar: (c) => !zyklusAngehalten(c) && (mu !== '111' || !this.spindelFeedholdOverride),
              },
            ],
          },
          { id: 'Z4', steg: '4', text: 'Feedhold Achse reset – Ende', overgangar: [{ till: 'Z0', text: 'spindeln går', nar: () => k.laeuft() }] },
        ],
      },
      larm,
    );
  }

  /** En scan. `nolla` = villkoren som nollar kedjorna före CASE (M5/M355 …, se respektive modul). */
  scan(c: Styrkontext, ein: boolean, nollaO: boolean, nollaZ: boolean): void {
    this.ein = ein;
    if (!ein) {
      // "Overrideueberwachung aus": båda kedjorna nollas (131/122) resp. utgångarna FALSE (111)
      this.o.aterstall(c.nu, 'Overrideüberwachung aus');
      this.z.aterstall(c.nu, 'Overrideüberwachung aus');
      return;
    }
    if (nollaO) this.o.aterstall(c.nu, 'nollställd (M-funktion/inget program)');
    // 122/131: "Zyklus-kedjan aktiv kastar ut Override-kedjan och tvärtom"
    if (this.mu !== '111' && !this.z.ar('Z0')) this.o.aterstall(c.nu, 'Zyklus-kedjan aktiv');
    this.o.scan(c, c.nu);
    if (nollaZ) this.z.aterstall(c.nu, 'nollställd (M-funktion/inget program)');
    if (this.mu !== '111' && !this.o.ar('S0')) this.z.aterstall(c.nu, 'Override-kedjan aktiv');
    this.z.scan(c, c.nu);
  }

  get axelFeedholdOverride(): boolean {
    return this.ein && this.o.ar('S2', 'S3', 'S4');
  }
  get spindelFeedholdOverride(): boolean {
    return this.ein && this.o.ar('S3');
  }
  get spindelFeedholdZyklus(): boolean {
    return this.ein && this.z.ar('Z2');
  }
  get axelFeedholdZyklus(): boolean {
    if (!this.ein) return false;
    if (this.mu === '131') return this.z.ar('Z1', 'Z2', 'Z3', 'Z4'); // plc:80962-80969
    if (this.mu === '122') return this.z.ar('Z1', 'Z2', 'Z3'); // plc:79222-79229
    return this.z.ar('Z2', 'Z3', 'Z4'); // 111 plc:76949-76956
  }
}

definieraParameter({
  namn: 'ALLES_VERZOEGERT_AUS_MS',
  varde: 3000,
  enhet: 'ms',
  kalla: 'fixdata GED_012_Alles_verzoegert_aus (f2_s.fix rad 52)',
  fixdata: 'GED_012_Alles_verzoegert_aus',
  text: 'GX_001_Alles_verzoegert_aus: frånslagsfördröjning efter "Antrieb ist ein verzögert" (RFG-efterlöp)',
});

/** GX_001_Alles_verzoegert_aus = TOF(GX_001_Antrieb_ist_ein_verzoegert, GED_012) (plc:67830-67834). */
export class AllesVerzoegertAus {
  private readonly tof = new TOF(3000);
  q = false;
  kor(c: Styrkontext): boolean {
    this.q = this.tof.kor(c.lage.drivTill, c.nu, param('ALLES_VERZOEGERT_AUS_MS'));
    return this.q;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Modul 470
// ═══════════════════════════════════════════════════════════════════════════

/** ZSW1 per axel (telegram 116, I/O-listan modul 471/472). A1 är simulerad i NC och saknar drive. */
export const ZSW1: Record<string, string | undefined> = {
  X1: 'IW_FBD_AX_471_M10_ZSW1',
  X2: 'IW_FBD_AX_471_M11_ZSW1',
  Y1: 'IW_FBD_AX_471_M20_ZSW1',
  Z1: 'IW_FBD_AX_471_M30_ZSW1',
  C1: 'IW_FBD_AX_471_M40_ZSW1',
  A1: undefined,
  Z2: 'IW_FBD_AX_472_M31_ZSW1',
  C2: 'IW_FBD_AX_472_M42_ZSW1',
  Y3: 'IW_FBD_AX_472_M22_ZSW1',
  Z3: 'IW_FBD_AX_472_M32_ZSW1',
};

/** N_10_ProfinetState_*: ZSW1 AND 7 (03 §7 B.6). */
export const PROFINET_NOT_READY = 0;
export const PROFINET_READY_FOR_SWITCH_ON = 1;
export const PROFINET_SWITCHED_ON = 7;

definieraParameter({
  namn: 'AX_FRIGIV_KRAVER_ZSW1',
  varde: 1,
  enhet: '0/1',
  kalla: 'F_250_Enable plc:86185-86241 (DriveOn när ZSW1 bit0); 03 §7 B.6',
  text: '1 = regulatorfrigivning kräver drivens ZSW1 bit0 (Weinmann). 0 = bara A351 (för tvilling utan ZSW1)',
});
definieraParameter({
  namn: 'KOLL_X1_SW_PLUS',
  varde: X1_SW_PLUS_STANDARD,
  enhet: 'mm',
  kalla: 'NC f1: X1 SW-gräns plus +14570,1 mm → V.E 99 (plc:94399-94403, 02 §4.2)',
  text: 'GD_470_X_Achse_Wert_Softwareendschalter_Plus om V.E 99 saknas i c.delat',
});

export interface S470Status {
  frigiv: Record<string, boolean>;
  boxar: Boxresultat[];
  gx: Record<string, boolean>;
  sollueberwachungAus: boolean;
  kollisionFeedhold: boolean;
  alleSpindelnOben: boolean;
  kollisionSpindelnX2: boolean;
  axelfeedhold: Record<string, string[]>;
  kollisionsabstand: number;
}

export class S470Axlar implements Styrningsdel {
  readonly namn = '470';

  // F_470_Achsen_Lastfrei
  private lastfrei = false;
  private readonly tofLastfrei = new TOF(10000); // TOF_Achsen_lastfrei_verz T#10s (plc:93786-93789)
  // Sollwertüberwachung (plc:94409-94421) och kopian i Achsspezifischer Feedhold (plc:95357-95363)
  private sollueberwachungAus = false;
  private sollueberwachungAusFh = false;
  // F_250_Enable
  private readonly axeSupplyOff: Record<string, boolean> = {};
  private powerOffBegard = false;
  private readonly ftAllesVerz = new F_TRIG();
  private readonly rtA351 = new R_TRIG();
  private readonly tonErrDriveOn = new TON(3000); // LFB_TON_DelayErrMsg t#3s (plc:86179)
  private readonly tonCvOn = new TON(4000); // LFB_Ton1 T#4s (plc:86178)
  private readonly allesVerz = new AllesVerzoegertAus();
  // Kollisioner
  private readonly modell = new Kollisionsmodell();
  private readonly meldungar = new Map<number, Meldung>();
  private kollisionFeedhold = false;
  private readonly tonX1Feedhold = new TON(10000); // TONInst_LX_Feedhold_X1 T#10s (plc:95488)
  private x1FeedholdAktiv = false;
  // F_001_Sercos_Reset_5000_00 (plc:66080-66139): TON_Not_Halt_OK T#500ms, TP_Reset T#1s
  private readonly tonNotHaltOk = new TON(500);
  private readonly tpSercosReset = new TP(1000);
  private status: S470Status = {
    frigiv: {},
    boxar: [],
    gx: {},
    sollueberwachungAus: false,
    kollisionFeedhold: false,
    alleSpindelnOben: true,
    kollisionSpindelnX2: false,
    axelfeedhold: {},
    kollisionsabstand: 0,
  };

  constructor(m: MBuss) {
    // M243/M244 Achsen lastfrei ein/aus (plc:93777-93801). Utan verkan på maskinen (02 §2.5).
    m.registrera(243, { station: '470', text: 'Achsen lastfrei ein (kvitto när tillståndet nåtts)', kvittens: () => this.lastfrei });
    m.registrera(244, { station: '470', text: 'Achsen lastfrei aus', kvittens: () => !this.lastfrei });
    // M400/M401 Sollwertüberwachung aus/ein (plc:94409-94421)
    m.registrera(400, { station: '470', text: 'Sollwertüberwachung aus (kollisionsboxar granskar bara ärvärden)', kvittens: () => this.sollueberwachungAus });
    m.registrera(401, { station: '470', text: 'Sollwertüberwachung ein', kvittens: () => !this.sollueberwachungAus });
    // M402/M403 spara X/Y/Z för Freifahren (plc:93884-93919), kvitteras direkt
    m.registrera(402, { station: '470', text: 'Achswerte (Spindel) für Freifahren speichern → V.E 64/65/66', kvittens: () => true });
    m.registrera(403, { station: '470', text: 'Achswerte (Säge) für Freifahren speichern → V.E 64/65/66', kvittens: () => true });
    for (const nr of KOLLISIONSMEDDELANDEN.map((k) => k.nr)) this.meldungar.set(nr, new Meldung());
  }

  /** Senaste scanens status (gränssnitt och tester). */
  get tillstand(): S470Status {
    return this.status;
  }

  maskiner(): Tillstandsmaskin<Styrkontext>[] {
    return [];
  }

  scan(c: Styrkontext): void {
    const io = c.io;
    const kvitt = quittieren(c);

    // Avvikelse 470_MELDTEXT_35_36: woodScout-texterna för 35/36 handlar om spindeln mot maskinbädden,
    // men koden använder dem för box #5/#6 (02 §4.2, §12). Rättad: texterna ur PLC-kommentarerna
    // "Zeile 35 Kollisionsgefahr X2 Achse mit Säge" / "Zeile 36 … mit Z-Achse" (plc:95917, 95932).
    this.meddelandetexter(c);

    // ── F_470_Achsen_Lastfrei (plc:93777-93801)
    if (c.m.aktiv(243)) this.lastfrei = true;
    else if (c.m.aktiv(244)) this.lastfrei = false;
    c.delat.set('GX_470_Achsen_lastfrei_verz', this.tofLastfrei.kor(this.lastfrei, c.nu));

    // ── F_250_Enable: drivfrigivning per axel (plc:86185-86241)
    this.frigivning(c);

    // ── Fel i regulatorerna kvitteras ("Sercos Reset"):
    //    F_001_Sercos_Reset_5000_00 (plc:66124-66139): TON_Not_Halt_OK(IN := NOT GX_001_Lampentest, PT := 500 ms),
    //      TP_Reset(IN := TON_Not_Halt_OK.Q, PT := 1 s), GX_001_Sercos_Reset := TP_Reset.Q;
    //    F_470_Sercos_Reset_5000_00 (plc:96276): GX_470_OUT_Fehler_im_Regler_quittieren := GX_001_Sercos_Reset;
    //    PIQ_470_5000_00 (plc:108490): QX_24V_A4_470_A61 := GX_470_OUT_Fehler_im_Regler_quittieren.
    //    Lamptestet är GX_001_Lampentest (3 s efter nät till, F_001_Allgemein plc:60372-60378) eller
    //    GVX_001_Lampentest_einschalten från visualiseringen – en puls på 1 s 500 ms efter lamptestet.
    const lampentest = l001(c).GX_001_Lampentest || delatX(c, 'GVX_001_Lampentest_einschalten', false);
    const sercosReset = this.tpSercosReset.kor(this.tonNotHaltOk.kor(!lampentest, c.nu), c.nu);
    c.delat.set('GX_001_Sercos_Reset', sercosReset);
    io.skriv('QX_24V_A4_470_A61', sercosReset);

    // ── F_470_Achsen_Status: Freifahren-värden (plc:93884-93919)
    this.freifahren(c);

    // ── Positioner (0,1 mm) för boxarna
    const ist: Partial<Record<(typeof BOXAXLAR)[number], number>> = {};
    const soll: Partial<Record<(typeof BOXAXLAR)[number], number>> = {};
    for (const a of BOXAXLAR) {
      ist[a] = ist01(io, a);
      soll[a] = soll01(io, a);
    }

    // ── "alle Spindeln oben" (plc:60199-60210, 107147-107150, 107576-107579)
    const spindelNichtOben = div10(ist.Z2!) < fix('GED_111_Spindel_oben') || div10(soll.Z2!) < fix('GED_111_Spindel_oben');
    const saegeNichtOben = ist.Z1! < fix('GED_131_Saege_oben') - 20 || soll.Z1! < fix('GED_131_Saege_oben') - 20;
    const alleSpindelnOben = !spindelNichtOben && !saegeNichtOben; // X_121 (6 kW) finns inte
    c.delat.set('GX_001_Alle_Spindeln_oben', alleSpindelnOben);
    c.delat.set('X_111_Spindel_12kW_ist_nicht_oben', spindelNichtOben);
    c.delat.set('X_131_Spindel_Saege_ist_nicht_oben', saegeNichtOben);

    // ── F_470_Achsen_Verriegelung_0: verktygsväxlaren (plc:94014-94065)
    const entspannt = delatX(c, 'X_111_IN_Werkzeug_entspannt', false);
    const ohneWz = delatX(c, 'X_111_IN_Gespannt_ohne_Werkzeug', false);
    const mitWz = delatX(c, 'X_111_IN_Gespannt_mit_Werkzeug', false);
    c.delat.set('GX_470_WZW_darf_vorfahren_oder_drehen', wzwDarfVorfahrenOderDrehen(ist.Y1!, ist.Z2!, entspannt, ohneWz, mitWz));
    const ysWzw = kollisionsgefahrYSpindelWzw(
      soll.Y1!,
      ist.Z2!,
      io.x('QX_24N_G2_051_Y601'),
      delatX(c, 'X_051_IN_Werkzeugwechsler_ist_vorne', () => io.x('IX_24V_G2_051_S601')),
      delatX(c, 'X_051_IN_Werkzeugwechsler_ist_hinten', () => io.x('IX_24V_G2_051_S602')),
    );
    c.delat.set('GX_470_Kollisionsgefahr_Y_Spindel_Werkzeugwechsler', ysWzw);
    // GX_470_X2_Bereich_Hinten_Kurzteile (plc:94086-94091) räknas men läses inte (02 §4.4)
    c.delat.set('GX_470_X2_Bereich_Hinten_Kurzteile', ist.X2! > 13250);

    // ── F_470_Achsen_Verriegelung_1: sollvärdesövervakning (plc:94409-94421) och boxarna
    this.sollueberwachungAus = ((c.m.aktiv(400) || this.sollueberwachungAus) && !c.m.aktiv(401)) || delatX(c, 'GX_001_Virtualisierung', false);
    const veNc95 = delatN(c, 'VE.95', 0) !== 0; // LX_Kollbereich_umschalten (plc:94510)
    const ve99 = delatN(c, 'VE.99', param('KOLL_X1_SW_PLUS'));
    const swPlus = ve99 > 0 ? Math.trunc(ve99) : 200000; // plc:94399-94403
    const flaggor = this.flaggor(c);
    const ingang: Kollisionsingang = {
      ist,
      soll,
      sollueberwachungAus: this.sollueberwachungAus,
      kollbereichUmschalten: veNc95,
      swPlusMm: swPlus,
      flaggor,
      rattaSpaeneschieber: rattad('470_BOX16'),
    };
    const ut = this.modell.scan(ingang, c.nu);
    c.delat.set('kollision.boxar', ut.boxar);

    // ── F_470_Achsspezifischer_Feedhold (plc:95111-95509)
    const fh = this.axelfeedholds(c, ist, soll, alleSpindelnOben, veNc95);

    // ── F_470_Fehler_Meldungen (plc:95516-96165): kräver Antrieb ein AND AllAxisHomed
    const antriebEin = io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN);
    const allAxisHomed = l001(c).GX_250_AllAxisHomed; // absolutgivare, ingen referenskörning (00 §3)
    const simulation = l001(c).GX_001_Simulation;
    let fehler470 = false;
    for (const k of KOLLISIONSMEDDELANDEN) {
      const v = k.villkor(ut.gx, { kollisionSpindelnX2: fh.kollisionSpindelnX2, x1FeedholdAktiv: this.x1FeedholdAktiv, ysWzw, simulation });
      const q = this.meldungar.get(k.nr)!.kor(antriebEin && allAxisHomed && v, kvitt);
      meddelande(c, `470/${k.nr}`, q, q ? k.kalla : undefined);
      fehler470 ||= q;
    }
    // GX_470_Fehler → GASTR_001_Fehler_MU → NOT Alles_OK → feedhold med självhållning
    // till Zyklus Start (F_001_Feedhold plc:61378-61502, 02 §3.3).
    this.kollisionFeedhold = fehler470 || (this.kollisionFeedhold && !zyklusStart(c));
    if (this.kollisionFeedhold) {
      feedholdAlla(c, '470: Kollisionsgefahr (Selbsthaltung bis Quittieren + Zyklus Start)');
    }
    c.delat.set('GX_470_Fehler', fehler470);

    // ── F_470_Kollisionsabstand → V.E 96 (plc:96215-96237)
    const avstand = kollisionsabstand(ist.C1!, ist.A1!);
    c.delat.set('VE.96', avstand);

    this.status = {
      ...this.status,
      boxar: ut.boxar,
      gx: ut.gx,
      sollueberwachungAus: this.sollueberwachungAus,
      kollisionFeedhold: this.kollisionFeedhold,
      alleSpindelnOben,
      kollisionSpindelnX2: fh.kollisionSpindelnX2,
      axelfeedhold: fh.poster,
      kollisionsabstand: avstand,
    };
  }

  private orginaltexter: Map<string, LarmDef> | undefined;
  private meddelandetexter(c: Styrkontext): void {
    if (!this.orginaltexter) {
      this.orginaltexter = new Map();
      for (const k of ['470/35', '470/36']) this.orginaltexter.set(k, { ...c.larm.definition(k) });
    }
    const ratta = rattad('470_MELDTEXT_35_36');
    const ny: Record<string, { textDe: string; textSv: string }> = {
      '470/35': { textDe: 'Kollisionsgefahr X2 Achse mit Säge (Kollisionsbereich umgeschaltet)', textSv: 'Kollisionsrisk X2-axel med såg (kollisionsområdet omkopplat, box #5)' },
      '470/36': { textDe: 'Kollisionsgefahr X2 Achse mit Z-Achse (Kollisionsbereich umgeschaltet)', textSv: 'Kollisionsrisk X2-axel med sågens Z-axel (kollisionsområdet omkopplat, box #6)' },
    };
    for (const [k, orig] of this.orginaltexter) {
      const onskad = ratta ? { ...orig, ...ny[k]! } : orig;
      if (c.larm.definition(k).textDe !== onskad.textDe) c.larm.definiera(onskad);
    }
  }

  // ── F_250_Enable + F_250_MachinePowerOff (förenklad) ───────────────────────
  private frigivning(c: Styrkontext): void {
    const io = c.io;
    const a351 = io.x(SIG_A351_RUECKMELDUNG_ANTRIEB_EIN);
    const allesVerz = this.allesVerz.kor(c);
    const kraverZsw1 = param('AX_FRIGIV_KRAVER_ZSW1') === 1;

    // Avstängning: "Alles verzögert aus" faller → GX_250_PowerOff (03 §5.1). Regelfrigivningen tas
    // bort när alla axlar står (plc:88796 ff. rad 189-208); återinkoppling på ControlVoltageOnImp.
    if (this.ftAllesVerz.kor(allesVerz)) this.powerOffBegard = true;
    const allaStar = AXLAR.every((a) => !io.x(ax(a, 'RORELSE')));
    if (this.powerOffBegard && allaStar) {
      for (const a of AXLAR) this.axeSupplyOff[a] = true;
      this.powerOffBegard = false;
    }
    if (this.rtA351.kor(a351)) {
      // GX_002_ControlVoltageOnImp (plc:88916-88921 rad 121)
      for (const a of AXLAR) this.axeSupplyOff[a] = false;
      this.powerOffBegard = false;
    }

    const frigiv: Record<string, boolean> = {};
    let allaSwitchedOn = true;
    for (const a of AXLAR) {
      const zsw = ZSW1[a];
      if (!zsw) continue;
      const tillstand = io.n(zsw) & 7; // FC_10_GetDriveBusState AND 16#7 (plc:86140)
      const bit0 = (tillstand & 1) === 1;
      if (tillstand !== PROFINET_SWITCHED_ON) allaSwitchedOn = false;
      // Feedhold på axlar i "Ready for Switch On" eller "Not Ready" (plc:86151-86166)
      if (kraverZsw1 && (tillstand === PROFINET_READY_FOR_SWITCH_ON || tillstand === PROFINET_NOT_READY)) {
        axelFeedhold(c, a, 'F_250_Enable: drive ej i drift (ProfinetState)');
      }
      // DriveOn + TorquePermission när bit0 AND NOT AxeSupplyOff (plc:86228-86240) – och bara med
      // säkerhetskretsens återkoppling A351 (läses, styrs aldrig; ARKITEKTUR.md grundregel 1).
      frigiv[a] = a351 && (bit0 || !kraverZsw1) && !this.axeSupplyOff[a];
    }
    // A1 är simulerad i NC (%M72=4) och följer C1 (A ställs genom C-vridning, 02 §1.2).
    frigiv.A1 = frigiv.C1 ?? false;
    for (const a of AXLAR) io.skriv(ax(a, 'FRIGIV'), frigiv[a] ?? false);
    this.status.frigiv = frigiv;

    // MU250 nr 1 "Antrieb Ein nicht gesetzt" (plc:86168-86178): NOT alla SwitchedOn AND
    // ControlVoltageOn i 3 s, och styrspänningen till i 4 s. QuitItself → nivå.
    const controlVoltageOn = io.x(SIG_K358_ANTRIEB_EIN) && a351;
    const errDriveOnIsOff = kraverZsw1 && !allaSwitchedOn && controlVoltageOn;
    const tFel = this.tonErrDriveOn.kor(errDriveOnIsOff, c.nu);
    const tCv = this.tonCvOn.kor(controlVoltageOn, c.nu);
    meddelande(c, '250/1', tFel && tCv);
    c.delat.set('GX_250_DriveState_SwitchedOn', allaSwitchedOn);
  }

  // ── Freifahren efter programavbrott: M402/M403 (plc:93884-93919) ───────────
  private freifahren(c: Styrkontext): void {
    const io = c.io;
    for (const [m, z] of [
      [402, 'Z2'],
      [403, 'Z1'],
    ] as const) {
      if (!c.m.aktiv(m)) continue;
      const medX2 = delatN(c, 'VE.67', 0) === 3; // "mit X2 bearbeiten"
      c.delat.set('VE.64', div10(ist01(io, medX2 ? 'X2' : 'X1')));
      c.delat.set('VE.65', div10(ist01(io, 'Y1')));
      c.delat.set('VE.66', div10(ist01(io, z)));
    }
  }

  // ── Insignalerna till pseudoaxlarna (variabler i andra moduler) ─────────────
  private flaggor(c: Styrkontext): Kollisionsflaggor {
    const io = c.io;
    const x = (n: string, f: boolean | (() => boolean)): boolean => delatX(c, n, f);
    const schwingorna = [
      'IX_24V_Q2_618_S522',
      'IX_24V_Q2_618_S523',
      'IX_24V_Q2_618_S524',
      'IX_24V_Q2_618_S525',
      'IX_24V_Q2_618_S526',
      'IX_24V_Q2_618_S541',
      'IX_24V_Q2_618_S542',
      'IX_24V_Q2_618_S543',
      'IX_24V_Q2_618_S544',
      'IX_24V_Q2_618_S545',
      'IX_24V_Q2_618_S546',
    ];
    const ratta23 = rattad('470_BOX23');
    return {
      ...GRUNDLAGE_FLAGGOR,
      // 151: S511 oben / S521 Zusatzhub oben (PIQ_151, 107758 ff.)
      einheit151NichtOben: x('X_151_Einheit_ist_nicht_oben', () => !io.x('IX_24V_S2_151_S511')),
      zusatzhub151Oben: x('X_151_IN_Markierer_Zusatzhub_oben', () => io.x('IX_24V_S2_151_S521')),
      // 210 (materialflödet): Merker publiceras av 210 i c.delat; annars närmevärden ur I/O [T]
      vertikalspannungOffen: x('GX_210_Spannung_vertikal_ist_offen', () => io.x('QX_24N_G2_210_Y513') && !io.x('QX_24N_G2_210_Y514')),
      vertikalspannungSpannen: x('GX_210_Merker_Spannung_vertikal_spannen', () => io.x('QX_24N_G2_210_Y514')),
      horizontalspannungOffen: x('GX_210_Spannung_Horizontal_ist_offen', () => io.x('IX_24V_G2_210_S511')), // plc:84642
      horizontalspannerZu: x('GX_210_OUT_Spanner_1_horizontal_zu', () => io.x('QX_24N_G2_210_Y512')),
      anschlagHinten: x('GX_210_Beweglicher_Anschlag_ist_hinten', () => io.x('IX_24V_G2_210_S531')), // plc:82758
      anschlagSchliessen: x('GX_210_OUT_beweglicher_Anschlag_schliessen', () => io.x('QX_24N_G2_210_Y532')),
      schwingeAlleUnten: x('X_618_Schwinge_alle_unten', () => schwingorna.every((s) => io.x(s))), // plc:100988
      schwingeAuf: x('X_618_OUT_Schwinge_auf', () => io.x('QX_24N_Q2_618_Y521')),
      ausschieberVorMerker: x('GX_710_Merker_Ausschieber_vor', () => io.x('QX_24N_Y2_710_K106')),
      ausschieberEingefahren: x('X_710_IN_Ausschieber_eingefahren', () => io.x('IX_24V_Y2_710_B107')), // plc:110208
      klappenOben: x('GX_710_IN_Klappen_oben', () => io.x('IX_24V_Y2_710_S542')), // plc:110210
      klappenAufMerker: x('GX_710_Merker_Klappen_auf', () => io.x('QX_24N_Y2_710_Y542')),
      kipptischUnten: x('X_710_IN_Kipptisch_unten', false),
      auflagetischGrundstellung: x('X_710_IN_Auflagetisch_Grundstellung', () => io.x('IX_24V_Y2_710_S511')), // plc:110002
      auflagetischVorMerker: x('X_710_Merker_Auflagetisch_vor', () => io.x('QX_24N_Y2_710_Y512')),
      klemmungSchliessenMerker: x('X_710_Merker_Klemmung_schliessen', () => io.x('QX_24N_Y2_710_Y517')),
      spaeneschieberHinten: x('GX_210_IN_Spaeneschieber_hinten', () => io.x('IX_24V_G2_210_S572')),
      spaeneschieberVorne: x('GX_210_IN_Spaeneschieber_vorne', () => io.x('IX_24V_G2_210_S571')),
      fraeserFeedholdZ: x('X_122_Fraeser_Feedhold_Z_Achsen', false),
      // Avvikelse 470_BOX23: Weinmann skriver aldrig dessa två (02 §4.2) → hub alltid 10.
      fraeserGrundstellung: ratta23 ? io.x('IX_24V_G2_122_S522') : false,
      fraeserBereitstellungOut: ratta23 ? io.x('QX_24N_G2_122_Y521') : false,
    };
  }

  // ── F_470_Achsspezifischer_Feedhold (plc:95111-95509) ──────────────────────
  private axelfeedholds(
    c: Styrkontext,
    ist: Partial<Record<string, number>>,
    soll: Partial<Record<string, number>>,
    alleSpindelnOben: boolean,
    kollbereichUmschalten: boolean,
  ): { kollisionSpindelnX2: boolean; poster: Record<string, string[]> } {
    const io = c.io;
    const simulation = l001(c).GX_001_Simulation;
    const poster: Record<string, string[]> = {};
    const fh = (axel: string, text: string): void => {
      (poster[axel] ??= []).push(text);
      axelFeedhold(c, axel, text);
    };
    const i = (a: string): number => ist[a] ?? 0;
    const s = (a: string): number => soll[a] ?? 0;

    // X2-Spanner im Kollisionsbereich (plc:95190-95197)
    const x2ImKollbereich = div10(i('X2')) < fix('GED_470_Saege_X2_Spanner_Xe') && div10(i('Y1')) > fix('GED_470_Saege_X2_Spanner_Ya');
    // C- och A-axel på 90° (plc:95199-95214)
    const a = div10(i('A1'));
    const cc = div10(i('C1'));
    const iFonster = (mitt: number): boolean => mitt - 2 < cc && cc < mitt + 2;
    const cUndA90 = 88 < a && a < 92 && [90, 270, 450, 630, 810, -90].some(iFonster);
    // Kollisionsbereich umgeschaltet, A eller C inte på 90° → feedhold Y1, Z1, X2 (plc:95216-95224)
    const yzX2 = kollbereichUmschalten && !cUndA90 && x2ImKollbereich;

    // Egen kopia av sollvärdesövervakningen (plc:95226-95233)
    this.sollueberwachungAusFh = c.m.aktiv(400) || (this.sollueberwachungAusFh && !c.m.aktiv(401));

    // GX_Kollision_Spindeln_X2 (plc:95236-95247): X2 < 428 mm bara när alla spindlar är uppe
    const x2Xe = fix('GED_470_X2_Spindel_Xe');
    const kollisionSpindelnX2 =
      !(alleSpindelnOben || kollbereichUmschalten) && (div10(i('X2')) < x2Xe || (div10(s('X2')) < x2Xe && !this.sollueberwachungAusFh));
    c.delat.set('GX_Kollision_Spindeln_X2', kollisionSpindelnX2);

    // Y1/Z1 (plc:95250-95262): option Nullpunktverschiebung (210) finns inte; inte under Grundstellungsfahrt
    if (yzX2 && !l001(c).GX_001_Grundstellungsfahrt_laeuft) {
      fh('Y1', '470: Säge im Kollisionsbereich X2, C/A nicht 90°');
      fh('Z1', '470: Säge im Kollisionsbereich X2, C/A nicht 90°');
    }

    // Ausschieber unterwegs (plc:95273-95286) – skrivs över av X_711 (plc:95288-95294), avvikelse X2_FEEDHOLD_AUSSCHIEBER (delad med avvikelser.ts)
    const ausschieberRaknad =
      (i('X2') > fix('GED_470_X2_Achse_und_auto_Abfuhr_Xa') * 10 - 20 || s('X2') > fix('GED_470_X2_Achse_und_auto_Abfuhr_Xa') * 10 - 10) &&
      (io.x('QX_24N_Y2_710_K106') || !delatX(c, 'X_710_IN_Ausschieber_eingefahren', () => io.x('IX_24V_Y2_710_B107')));
    const x711 = delatX(c, 'X_711_Feedhold_fuer_X2', false);
    const kollisionAusschieberX2 = rattad('X2_FEEDHOLD_AUSSCHIEBER') ? ausschieberRaknad || x711 : x711;

    // Balkenbremse (plc:95297-95304): GEX_710_Bremse_vorhanden = TRUE (plc:49551)
    const spannerHorGeloest = delatX(c, 'GX_710_IN_Spanner_horizontal_geloest', () => io.x('IX_24V_Y2_710_S513'));
    const rollenbremseAus = delatX(c, 'GX_710_IN_Rollenbremse_aus', () => io.x('IX_24V_Y2_710_S544'));
    const balkenbremse = !spannerHorGeloest && !rollenbremseAus;

    const fraeserX2 = delatX(c, 'X_122_Fraeser_Feedhold_X2', false);
    // X2-feedhold (plc:95306-95320). 470 äger den; s710.ts lägger den bara när 470 saknas.
    c.delat.set('X2_FEEDHOLD_AGARE', '470');
    if (kollisionSpindelnX2 && !simulation) fh('X2', '470: GX_Kollision_Spindeln_X2 (X2 < 428 mm, Spindeln nicht oben)');
    if (kollisionAusschieberX2) fh('X2', '470: Ausschieber unterwegs');
    if (yzX2) fh('X2', '470: Säge im Kollisionsbereich X2, C/A nicht 90°');
    if (balkenbremse) fh('X2', '470: Balkenbremse aktiv und X2 gespannt');
    if (fraeserX2) fh('X2', '122: Fraeser_Feedhold_X2');

    // X1: manuelle Ablage (plc:95322-95330) och portalen (plc:95332-95345, i praktiken inaktiv)
    const x1ManuelleAblage = delatX(c, 'X_610_X1_Stop_Manuelle_Ablage', false) && !c.lage.hand;
    const portalXa = fix('GED_470_X1_Greifer_und_Portal_Xa');
    const portalXe = fix('GED_470_X1_Greifer_und_Portal_Xe');
    const istImPortal = div10(i('X1')) > portalXa && div10(i('X1')) < portalXe; // plc:95064-95071
    const sollImPortal =
      (div10(s('X1')) > portalXa - 1000 && div10(s('X1')) < portalXe + 1000) ||
      (div10(i('X1')) <= portalXa - 1000 && div10(s('X1')) >= portalXe + 1000) ||
      (div10(i('X1')) >= portalXe + 1000 && div10(s('X1')) <= portalXa - 1000);
    const whpFreigabe = delatX(c, 'X_003_WHP_Freigabe_Quertransport', false);
    const whpSignal4 = delatX(c, 'X_003_IN_WHP_Signal_4', false);
    const x1Portal = (istImPortal && !whpFreigabe) || (!istImPortal && sollImPortal && whpSignal4);
    if (x1ManuelleAblage) fh('X1', '610: X1_Stop_Manuelle_Ablage');
    if (x1Portal) fh('X1', '470: X1-Greifer im Portalbereich');
    // X1 i feedhold med mer än 5,0 mm kvar i 10 s → meddelande 30 (plc:95486-95490)
    const x1Positionieren = Math.abs(i('X1') - s('X1')) > 50;
    this.x1FeedholdAktiv = this.tonX1Feedhold.kor(x1ManuelleAblage && x1Positionieren, c.nu);

    // Z1/Z2 från underflur (plc:95493-95509)
    if (delatX(c, 'X_122_Fraeser_Feedhold_Z_Achsen', false) && !simulation) {
      fh('Z1', '122: Fraeser_Feedhold_Z_Achsen');
      fh('Z2', '122: Fraeser_Feedhold_Z_Achsen');
    }
    return { kollisionSpindelnX2, poster };
  }
}

/** Axelindex enligt 02 §2.1 (för gränssnittet). */
export const AXELINDEX_470 = AXELINDEX;
