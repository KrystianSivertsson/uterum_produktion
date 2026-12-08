/**
 * Frässpindelns verktyg och 12-platsersmagasinet (växlare 1, BE3) – EN tabell som sekvensen
 * (src/job/plan.ts, maskindata.ts), 051 (src/control/stationer/s051_vaxlare.ts) och tvillingen
 * (src/twin/verktyg.ts) läser, så att startläget inte antas på tre ställen.
 *
 * Källor (maskinkopian `control\M1-C1\Data\cnc\db\`):
 *  - tools.xml och wz_db86.txt (2026-06-03): ChangerNumber/PlaceNumber per verktyg. Platserna 2, 3, 4, 5,
 *    8, 9, 10, 11, 12 är belagda; 202 och 206 delar plats med 102 och 106 (wz_db86 kolumn 7 = MainTool
 *    102 resp. 106: samma aggregat). Verktyg 104 har ChangerNumber 1, PlaceNumber −1, Status Ok (inte
 *    InChanger) = sitter i spindeln.
 *  - Tools.tdx.bak (ToolManager, 2026-05-21) rad 9934–10095: verktyg 104 ChangerNumber 1, PlaceNumber 6,
 *    Status InChanger. Mellan 21/5 och 3/6 hämtades alltså 104 från plats 6 → spindelverktygets
 *    ursprungsplats är 6. Platserna 1 och 7 är tomma.
 *  - PLC:n sparar platsen i GBATYP_001_SpindleToolData[1,1].D_PositionNr när verktyget spänns in
 *    (M35 + ToolIN, F_051_ToolChanger plc:73529–73551, ur CTM-datan) och använder den för M182
 *    "Teller zum Ursprungsplatz des Spindelwerkzeugs" (plc:73392–73396). Variabeln är en vanlig
 *    VAR_GLOBAL (plc:45027, inte RETAIN): hos Weinmann överlever den bara så länge PLC-programmet
 *    inte kallstartas [T: maskinen återställer den troligen via ToolManager/CTM – inte belagt].
 *    Den egna styrningen startar därför 051 med samma startvärde som tvillingen: SPINDEL_START.
 */

export interface Magasinverktyg {
  nr: number;
  /** Ursprungsplats i magasinet (1–12). */
  plats: number;
}

/** Magasinets innehåll vid start (tools.xml 2026-06-03) + spindelverktygets ursprungsplats (Tools.tdx.bak). */
export const MAGASIN_VERKTYG: Magasinverktyg[] = [
  { nr: 102, plats: 2 },
  { nr: 202, plats: 2 },
  { nr: 105, plats: 3 },
  { nr: 113, plats: 4 },
  { nr: 106, plats: 5 },
  { nr: 206, plats: 5 },
  { nr: 104, plats: 6 },
  { nr: 108, plats: 8 },
  { nr: 112, plats: 9 },
  { nr: 110, plats: 10 },
  { nr: 111, plats: 11 },
  { nr: 107, plats: 12 },
];

/** Verktyget i spindeln vid start och dess ursprungsplats (D_PositionNr). */
export const SPINDEL_START = { verktyg: 104, plats: 6 } as const;

/** Ursprungsplats (1–12) för ett verktyg, 0 = okänt/inget magasinverktyg. */
export function ursprungsplats(nr: number | null | undefined): number {
  if (nr === null || nr === undefined) return 0;
  return MAGASIN_VERKTYG.find((v) => v.nr === nr)?.plats ?? 0;
}

/** Magasinets 12 platser vid start: verktyget på platsen (första i tabellen), null = tom. */
export function magasinStart(): (number | null)[] {
  const p: (number | null)[] = Array.from({ length: 12 }, () => null);
  for (const v of MAGASIN_VERKTYG) {
    if (v.nr === SPINDEL_START.verktyg) continue; // sitter i spindeln
    if (p[v.plats - 1] === null) p[v.plats - 1] = v.nr;
  }
  return p;
}
