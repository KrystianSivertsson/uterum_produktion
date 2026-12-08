/**
 * Förreglingarna i materialflödet som namngivna, testade regler (01 §14.5 punkt 1–8).
 *
 * En regel säger om en handling är TILLÅTEN just nu. Stationerna anropar reglerna i stället
 * för att skriva villkoren själva, så att samma regel syns i gränssnittet och provas i test.
 * Reglerna läser bara ingångar, axelpositioner (AX.<axel>.IST/.MAL) och det som stationerna
 * publicerat i Typ_R-gränssnittet (c.delat, Weinmanns namn).
 *
 * Inga av reglerna är säkerhetsfunktioner (personskydd ligger i modul 012 på certifierad
 * hårdvara). De är maskinskydd i PLC, som hos Weinmann.
 */

import type { Styrkontext } from '../core/delar.ts';
import { ax } from '../core/axel.ts';
import { axeldata } from '../model/maskin.ts';
import { param } from '../model/parametrar.ts';
import { DELAT, l001, lasTal, lasX, parameterFix } from './lagen.ts';
import { rattad } from './avvikelser.ts';

export interface Forregling {
  id: string;
  text: string;
  /** Rapport + avsnitt och PLC-rad. */
  kalla: string;
  tillatet: (c: Styrkontext) => boolean;
}

// ── Parametrar (zoner och gränser) ──────────────────────────────────────────

parameterFix({
  namn: 'X1_SWE_PLUS_MM',
  standard: axeldata('X1').gransPlusMm ?? 14570.1,
  enhet: 'mm',
  kalla: 'NC f1 +SWE.X → V.E.SPS_99 → GD_470_X_Achse_Wert_Softwareendschalter_Plus (01 §2.3, PLC 94399–94403)',
  text: 'X1:s positiva mjukvarugräns (SWE+) som zonerna räknas från',
});
parameterFix({ namn: 'X1_SPERRZON_HORIZONTALSPANNER_MM', fix: 'GED_470_X_Achse_Horizontalspanner_Laenge_Sperrbereich_X', standard: 448, enhet: 'mm', kalla: '01 §5.3.1, PLC 94684', text: 'Spärrzon före SWE+ där 210 horisontal inte får stänga' });
parameterFix({ namn: 'X1_SPERRZON_VERTIKALSPANNER_MM', fix: 'GED_470_X_Achse_Vertikalspanner_Laenge_Sperrbereich_X', standard: 448, enhet: 'mm', kalla: '01 §5.3.2, PLC 94656', text: 'Spärrzon före SWE+ där 210 vertikal inte får stänga' });
parameterFix({ namn: 'X1_SPERRZON_NULLKANTE_MM', fix: 'GED_470_X_Achse_Beweglicher_Anschlag_Laenge_Sperrbereich_X', standard: 448, enhet: 'mm', kalla: '01 §5.3.4, PLC 94712', text: 'Spärrzon före SWE+ där Nullkanten inte får gå fram' });
parameterFix({ namn: 'X1_SPERRZON_SCHWINGE_MM', fix: 'GED_470_X_Achse_Schwinge_auto_Zufuhr_Laenge_Sperrbereich_X', standard: 900, enhet: 'mm', kalla: '01 §3.3.1, PLC 94745', text: 'Lyftskenornas spärrzon: Xe = SWE+ − värdet' });
parameterFix({ namn: 'X1_SCHWINGE_XA_MM', fix: 'GED_470_X_Achse_Schwinge_auto_Zufuhr_Xa', standard: -9999, enhet: 'mm', kalla: '01 §3.4.5, PLC 100969', text: 'Lyftskenornas spärrzon, början' });
parameterFix({ namn: 'X1_FREIGABE_EINFOERDERN_TILLAGG_MM', standard: 350, enhet: 'mm', kalla: 'F_618_Schrittkette 99962 (Xe + 350, hårdkodat)', text: 'X1 måste stå bortom Xe + värdet innan 618 matar in' });
parameterFix({ namn: 'X1_HUVUDLIST_ZON_MM', standard: 1300, enhet: 'mm', kalla: 'F_610_Spannen_horizontal 98131 (SWE+ − 1300, hårdkodat)', text: 'X1 får spänna med huvudlisten uppe bortom SWE+ − värdet' });
parameterFix({ namn: 'X1_FRAMRE_LIST_ZON_MM', standard: 1050, enhet: 'mm', kalla: 'F_610_Spannen_horizontal 98132 (SWE+ − 1050, hårdkodat)', text: 'Främre listen spärrar spänning först bortom SWE+ − värdet' });
parameterFix({ namn: 'X2_VERTIKAL_XE_MM', fix: 'GED_470_Saege_X2_Spanner_Xe', standard: 428, enhet: 'mm', kalla: '01 §6.4.2, PLC 104332', text: 'X2 vertikalspänning bara bortom värdet (kollision med sågen)' });
parameterFix({ namn: 'X2_ABFUHR_XA_MM', fix: 'GED_470_X2_Achse_und_auto_Abfuhr_Xa', standard: 450, enhet: 'mm', kalla: '01 §6.4.6, PLC 102228', text: 'Utskjutaren får gå fram bara med X2 under värdet' });
parameterFix({ namn: 'X2_KLAPPEN_XA_MM', fix: 'GED_470_X2_Achse_und_Klappen_Abfuhr_Xa', standard: 450, enhet: 'mm', kalla: '01 §6.4.5, PLC 103166', text: 'Klaffarna får gå upp bara med X2 under värdet' });
parameterFix({ namn: 'X2_BROMS_SOLL_MAX_MM', standard: 830, enhet: 'mm', kalla: 'F_710_Bremszylinder 102476 (hårdkodat)', text: 'Bromsen får gå upp med spänd X2 bara om X2:s mål är under värdet' });
parameterFix({ namn: 'X2_GND_MM', standard: 430, enhet: 'mm', kalla: 'NC V.E.P7[49] (t5Parameter_3 N0062), 01 §6.4.3', text: 'X2:s grundläge; bromsen sänks automatiskt under GND + 100' });
parameterFix({ namn: 'Z_SPANESKJUTARE_ZE_MM', fix: 'GED_470_Z_Achse_und_Spaeneschieber_Ze', standard: 245, enhet: 'mm', kalla: '01 §5.3.6, PLC 84068–84082', text: 'Spånskjutaren får röra sig bara med Z1 (är och mål) över värdet' });
parameterFix({ namn: 'TVARSNITT_REDUCERAD_MM2', fix: 'GED_001_Querschnitt_reduzierte_Geschwindigkeit', standard: 26000, enhet: 'mm²', kalla: '01 §4.4.1, §6.4.1, PLC 98235, 104141', text: 'Reducerad X1/X2-hastighet över detta tvärsnitt' });

// ── Hjälp ───────────────────────────────────────────────────────────────────

export function sweX1(): number {
  return param('X1_SWE_PLUS_MM');
}
export function x1(c: Styrkontext): number {
  return c.io.n(ax('X1', 'IST'));
}
export function x2(c: Styrkontext): number {
  return c.io.n(ax('X2', 'IST'));
}
export function x2Mal(c: Styrkontext): number {
  return c.io.n(ax('X2', 'MAL'));
}
/** Lyftskenornas Xe = SWE+ − 900 (94745). */
export function schwingeXe(): number {
  return sweX1() - param('X1_SPERRZON_SCHWINGE_MM');
}
/** Börmått från sekvensen (V.E.P7[21]/[22]); 0 om inget jobb. */
export function bormatt(c: Styrkontext): { langd: number; bredd: number; hojd: number } {
  const b = c.delat.get(DELAT.BORMATT) as { langd?: number; bredd?: number; hojd?: number } | undefined;
  return { langd: b?.langd ?? 0, bredd: b?.bredd ?? 0, hojd: b?.hojd ?? 0 };
}

const S = {
  S514_LIST_UNTEN: 'IX_24V_Z2_610_S514',
  S516_LIST_VORN_UNTEN: 'IX_24V_Z2_610_S516',
  S512_X1_GELOEST: 'IX_24V_Z2_610_S512',
  S561_ROLLE_GND: 'IX_24V_Z2_610_S561',
  B523_BALKENENDE: 'IX_24V_Z2_610_B523',
  S511_210_OFFEN: 'IX_24V_G2_210_S511',
  Y512_210_ZU: 'QX_24N_G2_210_Y512',
  S513_X2_GELOEST: 'IX_24V_Y2_710_S513',
  S523_122_SCHIEBER_GND: 'IX_24V_G2_122_S523',
} as const;

// ── Reglerna ────────────────────────────────────────────────────────────────

export const FORREGLINGAR = {
  // 1. X1 får inte spänna när anslagslisterna är uppe (med zonundantag)
  X1_SPANNA_LISTER: {
    id: 'X1_SPANNA_LISTER',
    text: 'X1 får spänna bara med anslagslisterna nere (huvudlisten: eller X1 > SWE+ − 1300; främre: eller X1 < SWE+ − 1050 eller B523 fri)',
    kalla: '01 §14.5 p.1, §4.4.1; PLC F_610_Spannen_horizontal 98131–98147 ("sonst Crash", 2022)',
    tillatet: (c) => {
      const lUnten = c.io.x(S.S514_LIST_UNTEN) || x1(c) > sweX1() - param('X1_HUVUDLIST_ZON_MM');
      const lVornUnten = c.io.x(S.S516_LIST_VORN_UNTEN) || x1(c) < sweX1() - param('X1_FRAMRE_LIST_ZON_MM');
      return lUnten && (lVornUnten || !c.io.x(S.B523_BALKENENDE));
    },
  },
  // 2. Anslagslisterna upp bara med öppen gripare (6 s) och rullen i grundläge
  LIST_UPP: {
    id: 'LIST_UPP',
    text: 'Huvudlisten får gå upp bara när X1-griparen varit öppen i 6 s och avtryckarrullen står i grundläge (S561)',
    kalla: '01 §14.5 p.2, §4.4.2; PLC F_610_Anschlagleiste 96470–96562',
    tillatet: (c) => lasX(c, 'GX_610_Vorschub_horizontal_geloest') && c.io.x(S.S561_ROLLE_GND),
  },
  LIST_VORN_UPP: {
    id: 'LIST_VORN_UPP',
    text: 'Främre listen får gå upp bara med avtryckarrullen i grundläge (S561)',
    kalla: '01 §4.4.3; PLC F_610_Anschlagleiste_vorn 96763–96815',
    tillatet: (c) => c.io.x(S.S561_ROLLE_GND),
  },
  HALLCYLINDER_UPP: {
    id: 'HALLCYLINDER_UPP',
    text: 'Hållcylindern (Holz-Bremszylinder) får gå upp bara med öppen X1-gripare (S512)',
    kalla: '01 §14.5 p.2, §4.4.4; PLC F_610_Bremszylinder 97228–97241',
    tillatet: (c) => c.io.x(S.S512_X1_GELOEST),
  },
  RULLE_FRAM: {
    id: 'RULLE_FRAM',
    text: 'Avtryckarrullen får gå fram bara när båda listerna är nere (S514 och S516)',
    kalla: '01 §14.5 p.2, §4.4.5; PLC F_610_Rolle_Horizontal 97888–97893',
    tillatet: (c) => c.io.x(S.S514_LIST_UNTEN) && c.io.x(S.S516_LIST_VORN_UNTEN),
  },
  // 3. 618 matar in bara när X1 står bortom Xe + 350, griparen är öppen och 210 öppen
  MATA_IN_618: {
    id: 'MATA_IN_618',
    text: '618 får mata in först när X1 står bortom SWE+ − 550 (Xe + 350), X1-griparen är öppen (S512) och 210 horisontellt öppen (S511)',
    kalla: '01 §14.5 p.3, §3.3.1; PLC F_618_Schrittkette 99962–99967',
    tillatet: (c) =>
      x1(c) > schwingeXe() + param('X1_FREIGABE_EINFOERDERN_TILLAGG_MM') && c.io.x(S.S512_X1_GELOEST) && c.io.x(S.S511_210_OFFEN),
  },
  SCHWINGE_HAND_UPP: {
    id: 'SCHWINGE_HAND_UPP',
    text: 'Lyftskenorna får gå upp för hand bara när X1 är utanför spärrzonen (X1 < Xa eller X1 > Xe)',
    kalla: '01 §14.5 p.3, §3.4.5; PLC F_618_Schwinge 100969–100975',
    tillatet: (c) => x1(c) < param('X1_SCHWINGE_XA_MM') || x1(c) > schwingeXe(),
  },
  // 4. 210-spännare och Nullkante bara utanför X1:s spärrzon; horisontalen efter Nullkanten
  HORIZONTAL_210_X1: {
    id: 'HORIZONTAL_210_X1',
    text: '210 horisontal får stänga bara när X1 är utanför de sista 448 mm före SWE+',
    kalla: '01 §14.5 p.4, §5.3.1; PLC 84530, 94684',
    tillatet: (c) => x1(c) < sweX1() - param('X1_SPERRZON_HORIZONTALSPANNER_MM'),
  },
  VERTIKAL_210_X1: {
    id: 'VERTIKAL_210_X1',
    text: '210 vertikal får stänga bara när X1 är utanför de sista 448 mm före SWE+',
    kalla: '01 §14.5 p.4, §5.3.2; PLC 84866, 94656',
    tillatet: (c) => x1(c) < sweX1() - param('X1_SPERRZON_VERTIKALSPANNER_MM'),
  },
  NULLKANTE_FRAM_X1: {
    id: 'NULLKANTE_FRAM_X1',
    text: 'Nullkanten (rörlig anslagsback) får gå fram bara när X1 är utanför de sista 448 mm före SWE+',
    kalla: '01 §14.5 p.4, §5.3.4; PLC 82679, 94712',
    tillatet: (c) => x1(c) < sweX1() - param('X1_SPERRZON_NULLKANTE_MM'),
  },
  HORIZONTAL_210_NULLKANTE: {
    id: 'HORIZONTAL_210_NULLKANTE',
    text: '210 horisontal stänger först när Nullkanten varit framme 500 ms',
    kalla: '01 §14.5 p.4, §5.3.1; PLC 84557–84560, 82720–82724',
    tillatet: (c) => lasX(c, 'GX_210_Beweglicher_Anschlag_ist_vorn'),
  },
  NULLKANTE_TILLBAKA: {
    id: 'NULLKANTE_TILLBAKA',
    text: 'Nullkanten får inte gå tillbaka medan 210 horisontal spänner (Y512)',
    kalla: '01 §14.5 p.4, §5.3.4; PLC 82748–82755',
    tillatet: (c) => !c.io.x(S.Y512_210_ZU),
  },
  SPANSKJUTARE_FRAM: {
    id: 'SPANSKJUTARE_FRAM',
    text: 'Spånskjutaren får gå fram bara med Z1 (är och mål) över 245 mm och underflurens skjutare i grundläge',
    kalla: '01 §14.5 p.4, §5.3.6; PLC 84068–84082',
    tillatet: (c) =>
      c.io.n(ax('Z1', 'IST')) > param('Z_SPANESKJUTARE_ZE_MM') &&
      c.io.n(ax('Z1', 'MAL')) > param('Z_SPANESKJUTARE_ZE_MM') &&
      c.io.x(S.S523_122_SCHIEBER_GND),
  },
  SPANSKJUTARE_TILLBAKA: {
    id: 'SPANSKJUTARE_TILLBAKA',
    text: 'Spånskjutaren får gå tillbaka bara med Z1 (är och mål) över 245 mm',
    kalla: '01 §5.3.6; PLC 84122–84123',
    tillatet: (c) => c.io.n(ax('Z1', 'IST')) > param('Z_SPANESKJUTARE_ZE_MM') && c.io.n(ax('Z1', 'MAL')) > param('Z_SPANESKJUTARE_ZE_MM'),
  },
  // 5. X2
  X2_VERTIKAL_SPANNA: {
    id: 'X2_VERTIKAL_SPANNA',
    text: 'X2 vertikal får spänna bara när X2 > 428 mm (annars kvitteras M375 utan att spännaren stänger)',
    kalla: '01 §14.5 p.5, §6.4.2; PLC 104332',
    tillatet: (c) => x2(c) > param('X2_VERTIKAL_XE_MM'),
  },
  X2_KLAFFAR_UPP: {
    id: 'X2_KLAFFAR_UPP',
    text: 'Klaffarna får gå upp bara när X2 < 450 mm',
    kalla: '01 §14.5 p.5, §6.4.5; PLC 103166–103171',
    tillatet: (c) => x2(c) < param('X2_KLAPPEN_XA_MM'),
  },
  X2_UTSKJUTARE_FRAM: {
    id: 'X2_UTSKJUTARE_FRAM',
    text: 'Utskjutaren får gå fram bara när X2 < 450 mm',
    kalla: '01 §14.5 p.5, §6.4.6; PLC 102228–102233',
    tillatet: (c) => x2(c) < param('X2_ABFUHR_XA_MM'),
  },
  X2_BROMS_UPP: {
    id: 'X2_BROMS_UPP',
    text: 'Rullbromsen får gå upp bara när X2:s mål < 830 mm eller X2 inte är horisontellt spänd',
    kalla: '01 §14.5 p.5, §6.4.3; PLC 102476',
    tillatet: (c) => x2Mal(c) < param('X2_BROMS_SOLL_MAX_MM') || !lasX(c, 'GX_710_Spanner_horizontal_gespannt'),
  },
  X2_KORA: {
    id: 'X2_KORA',
    text: 'X2 får köra bara när griparen är öppen (S513) eller rullbromsen nere (S544, 700 ms) – annars feedhold X2',
    kalla: '01 §14.5 p.5, §6.4.3; PLC F_470 95426–95445',
    tillatet: (c) => c.io.x(S.S513_X2_GELOEST) || lasX(c, 'GX_710_IN_Rollenbremse_aus'),
  },
  KLAFFAR_NED: {
    id: 'KLAFFAR_NED',
    text: 'Klaffarna får gå ned först när utskjutaren varit hemma (B107) i 1 s',
    kalla: '01 §14.5 p.5, §6.4.5; PLC 103175–103183 (krasch 2020)',
    tillatet: (c) => lasX(c, 'LX_710_Freigabe_Klappen_ab'),
  },
  UTSKJUTARE_LJUSGALLER: {
    id: 'UTSKJUTARE_LJUSGALLER',
    text: 'Utskjutaren spärras direkt när ljusgallret B553 bryts (och 500 ms efter att det blivit fritt)',
    kalla: '01 §14.5 p.5, §6.2, §6.4.6; PLC PIQ_710_5004_02 110358–110365, 102255–102261',
    tillatet: (c) => !lasX(c, 'X_710_Ausschieber_gesperrt'),
  },
  // 6. Måttkontroll ±10 mm
  MATT_BREDD: {
    id: 'MATT_BREDD',
    text: 'Uppmätt bredd ska ligga inom börbredd ± 10 mm (annars feedhold BE2+BE3 och fel 210/16)',
    kalla: '01 §14.5 p.6, §5.4; PLC 82877–82889',
    tillatet: (c) => Math.abs(lasTal(c, 'GAD_210_Balkenbreite') - bormatt(c).bredd) <= param('MATTTOLERANS'),
  },
  MATT_HOJD: {
    id: 'MATT_HOJD',
    text: 'Uppmätt höjd ska ligga inom börhöjd ± 10 mm (annars feedhold BE2+BE3 och fel 210/17)',
    kalla: '01 §14.5 p.6, §5.4; PLC 83076–83090',
    tillatet: (c) => Math.abs(lasTal(c, 'GAD_210_Balkenhoehe') - bormatt(c).hojd) <= param('MATTTOLERANS'),
  },
  // 7. Reducerad hastighet
  FULL_HASTIGHET: {
    id: 'FULL_HASTIGHET',
    text: 'Full X1/X2-hastighet bara när börbredd · börhöjd ≤ 26 000 mm²',
    kalla: '01 §14.5 p.7; PLC 98234–98242, 104140–104148',
    tillatet: (c) => {
      const b = bormatt(c);
      return b.bredd * b.hojd <= param('TVARSNITT_REDUCERAD_MM2');
    },
  },
  // 8. Driftlägen
  HANDKNAPP: {
    id: 'HANDKNAPP',
    text: 'Handknappar kräver GX_001_Hand',
    kalla: '01 §14.5 p.8; 03 §5.2',
    tillatet: (c) => l001(c).GX_001_Hand,
  },
  BANDKNAPP_618: {
    id: 'BANDKNAPP_618',
    text: '618:s bandknappar kräver bara att kedjan står i S000 (Weinmann); rättat: dessutom Hand',
    kalla: '01 §14.5 p.8, §3.4.2; PLC F_618_Band 99101–99149',
    tillatet: (c) => !lasX(c, 'X_618_Schrittkette_aktiv') && (!rattad('BANDKNAPPAR_UTAN_HAND') || l001(c).GX_001_Hand),
  },
  AUTOMATIK: {
    id: 'AUTOMATIK',
    text: 'Automatik kräver Alles_OK (inga fel och drivning till)',
    kalla: '01 §14.5 p.8; PLC F_001_Betriebsarten 60918–60924',
    tillatet: (c) => l001(c).GX_001_Alles_OK,
  },
  AUTOMATISK_PROGRAMSTART: {
    id: 'AUTOMATISK_PROGRAMSTART',
    text: 'Automatisk programstart spärras medan 710-kedjan går',
    kalla: '01 §14.5 p.8; PLC F_001_Betriebsarten 60973–60984',
    tillatet: (c) => !lasX(c, 'X_710_Schrittkette_aktiv'),
  },
} satisfies Record<string, Forregling>;

export type ForreglingsId = keyof typeof FORREGLINGAR;

export function tillatet(c: Styrkontext, id: ForreglingsId): boolean {
  return FORREGLINGAR[id].tillatet(c);
}

/** Alla regler som lista (för gränssnittet). */
export function allaForreglingar(): Forregling[] {
  return Object.values(FORREGLINGAR);
}
