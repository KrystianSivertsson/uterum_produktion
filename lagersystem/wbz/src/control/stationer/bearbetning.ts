/**
 * Bearbetningsenheterna och axelförreglingarna – fabrik och avvikelselista.
 *
 * `skapaBearbetning(m)` skapar stationerna i samma ordning som Weinmanns PLC_T01 anropar
 * motsvarande CMU-POU:er (plc:110465-110518, 03 §1.3):
 *
 *   1. 105 Zentralschmierung        (CMU_105_5000_00)
 *   2. 122 Unterflur                (CMU_122_5002_00)  – publicerar Fraeser_Feedhold_X2/Z för 470
 *   3. 051 Werkzeugwechsler         (CMU_051_5002_00)  – ClampRelease till 111
 *   4. 101 Spindelkühlung           (CMU_101_5001_00)
 *   5. 111 Spindel 12 kW + FLEX5    (CMU_111_5005_00, CMU_111_5003_00) – spänntillstånd till 051/470
 *   6. 131 Säge/Vektoraggregat      (CMU_131_5001_01)
 *   7. 151 Markieren                (CMU_151_5003/5000/5001)
 *   8. 470 Achsen + F_250_Enable    (CMU_470_5000_00; 250 ligger före 470 i PLC:n)
 *
 * Bearbetningen ska köras efter lagen/s012 och materialflödet (210/610/618/710 publicerar sina
 * Merker som 470:s kollisionsboxar läser) och före sekvensen. Värden som en station publicerar i
 * c.delat och en tidigare station läser syns en scan senare – som i PLC:n.
 *
 * Avvikelserna (ARKITEKTUR grundregel 4): standard RATTA_<id> = 0 härmar Weinmann, 1 = rättat.
 * Båda varianterna är implementerade i respektive station och provade i tests/control-bearb*.
 */

import type { Styrningsdel } from '../../core/delar.ts';
import { definieraParameter } from '../../model/parametrar.ts';
import type { MBuss } from '../mbuss.ts';
import { S051Werkzeugwechsler } from './s051_vaxlare.ts';
import { S101Spindelkuehlung, S105Schmierung, S111Spindel } from './s111_spindel.ts';
import { S122Unterflur } from './s122_underflur.ts';
import { S131Saege } from './s131_sag.ts';
import { S151Markieren } from './s151_markering.ts';
import { S470Axlar } from './s470_axlar.ts';

export interface Bearbetningsavvikelse {
  id: string;
  modul: string;
  beskrivning: string;
  /** Rapport + avsnitt och PLC-rad. */
  kalla: string;
  /** Parameternamnet (RATTA_<id>). */
  parameter: string;
  /** Vad Weinmann gör (RATTA = 0). */
  weinmann: string;
  /** Vad den rättade varianten gör (RATTA = 1). */
  rattat: string;
}

const lista: Omit<Bearbetningsavvikelse, 'parameter'>[] = [
  {
    id: '111_LAST',
    modul: '111',
    beskrivning: 'Spindelns överlastövervakning läser lastvärdet på ett index som aldrig skrivs (maskinskydd)',
    kalla: '02 §5.3, §14.2, 00 §5; plc:76724-76756 (läser GBAW_001_SpindleLoadPercent[3]), plc:109275 (skriver bara [2])',
    weinmann: 'Lasten är alltid 0 → 150 %/120 %-övervakningen (blockiert/kanal-3-feedhold) löser aldrig ut',
    rattat: 'Lasten = SP.S3.LAST (drivens AIST_GLATT, begränsad 0…200 %) → överlast 150 %/500 ms och 120 %/500 ms verkar',
  },
  {
    id: '111_M4_LAEUFT',
    modul: '111',
    beskrivning: '"Spindel läuft" vid M4 är alltid uppfylld eftersom ärvarvet räknas ur ett DWORD',
    kalla: 'anteckningar_B §2 [T]; plc:74892 (GD_111_Istdrehzahl ur DWORD), 76472',
    weinmann: 'X_111_IN_Spindel_laeuft vid M4: varvtalsvillkoret alltid sant (500 ms efter M4)',
    rattat: 'Varvtalsvillkoret |Ist| + 100 > Soll gäller även vid M4',
  },
  {
    id: '122_OVERRIDEFLAGGA',
    modul: '122',
    beskrivning: '122:s override-/zyklusstopp-kedja läser 131:s på/av-flagga',
    kalla: '02 §9, §15.6; anteckningar_C §2c; plc:79083 (LX_Overrideueberwachung_ein := GEX_131_…)',
    weinmann: 'Kedjan styrs av GEX_131_Overrideueberwachung_ein (GEX_122_… ignoreras)',
    rattat: 'Kedjan styrs av GEX_122_Overrideueberwachung_ein',
  },
  {
    id: '470_MELDTEXT_35_36',
    modul: '470',
    beskrivning: 'Meddelande 35/36 visar fel text (spindel mot maskinbädd) för box #5/#6',
    kalla: '02 §4.2, §4.7, §12; plc:95917-95945 (kommentarerna "Zeile 35/36")',
    weinmann: 'woodScout-texterna "Kollisionsgefahr Spindel mit Maschinenbett hinten/vorne"',
    rattat: 'Texterna "Kollisionsgefahr X2 Achse mit Säge / mit Z-Achse (Kollisionsbereich umgeschaltet)"',
  },
  {
    id: '470_BOX16',
    modul: '470',
    beskrivning: 'Box #16 Z-axel/spånskjutare är i praktiken död: pseudoflaggan kräver båda ändlägesgivarna samtidigt',
    kalla: '02 §4.2, §4.7; plc:94860-94861',
    weinmann: 'Flagga = NOT (NOT bak OR NOT fram) = bak AND fram → aldrig 1 → boxen slår aldrig till',
    rattat: 'Flagga = spånskjutaren inte bak (som variabelnamnet LD_Spaeneschieber_nicht_hinten avser) [T]',
  },
  {
    id: '470_BOX23',
    modul: '470/122',
    beskrivning: 'Box #23 underflur/Abdeckblech räknar med att fräsen aldrig är i grundläge',
    kalla: '02 §4.2; plc:95030-95036 (X_122_Fraeser_Grundstellung och X_122_OUT_Fraeser_Bereitstellung skrivs aldrig)',
    weinmann: 'Hub_Fräser är alltid 10 → bara Y3/Z3-villkoret verkar',
    rattat: 'Hub_Fräser = 0 när motor 2 är i grundläge (S522) och Y521 (Bereitstellung) inte är utstyrd',
  },
  {
    id: 'X2_FEEDHOLD_AUSSCHIEBER',
    modul: '470/710',
    beskrivning: 'X2-feedholden "Ausschieber unterwegs" räknas men skrivs över av X_711-grenen (samma id som i avvikelser.ts)',
    kalla: '02 §4.3, 00 §5; plc:95273-95294',
    weinmann: 'LX_Kollision_Ausschieber_X2 = X_711_Feedhold_fuer_X2 (alltid FALSE här)',
    rattat: 'Feedhold X2 när X2 > Xa − 2 mm eller målet > Xa − 1 mm och utskjutaren är ute (K106 eller B107 ej inne)',
  },
  {
    id: '051_FEEDHOLD',
    modul: '051',
    beskrivning: 'GX_051_Feedhold_vom_WZW räknas men den Typ_R-flagga som F_001_Feedhold läser skrivs aldrig',
    kalla: '02 §4.7, anteckningar_A §3; plc:72857-72867, 61408',
    weinmann: 'Ingen feedhold när växlaren kör tillbaka och Y vill minska',
    rattat: 'Feedhold (alla kanaler) när växlaren ska tillbaka, inte är bak och Y-målet + 5 mm ≤ Y-ärläget',
  },
  {
    id: '051_FUELLZEIT',
    modul: '051',
    beskrivning: '"Zylinder mit Druckluft füllen": GT_051_Fuellzeit tvingas till 0 ms',
    kalla: '02 §6.4, anteckningar_A §3; plc:72922-72924',
    weinmann: 'Fyllpulserna blir 1–2 PLC-cykler långa',
    rattat: 'Fyllpulsen är WZW_FUELLZEIT_RATTAD_MS lång (antagande 500 ms) [T]',
  },
];

/** Kända fel i Weinmanns program i bearbetningen och axelförreglingarna. */
export const bearbetningsavvikelser: Bearbetningsavvikelse[] = lista.map((a) => ({ ...a, parameter: `RATTA_${a.id}` }));

for (const a of bearbetningsavvikelser) {
  definieraParameter({
    namn: a.parameter,
    varde: 0,
    enhet: '0/1',
    kalla: a.kalla,
    text: `Avvikelse ${a.modul}: ${a.beskrivning} (0 = Weinmann, 1 = rättat)`,
  });
}

/**
 * Döda grenar och meddelanden som inte kan rättas utan ett beslut om vad de ska göra
 * (ingen RATTA-parameter, bara dokumentation).
 */
export const bearbetningDodaGrenar: { id: string; modul: string; beskrivning: string; kalla: string }[] = [
  { id: '470_MELDUNG_38_40', modul: '470', beskrivning: 'Meddelande 38–40 anropas men flaggan tilldelas aldrig', kalla: '02 §4.2, §12' },
  { id: '470_MELDUNG_14', modul: '470', beskrivning: 'Motorschutz Achsantriebe: ingången tvingas TRUE med powerControl V2', kalla: '02 §2.5; plc:108481-108486' },
  { id: '470_MELDUNG_110', modul: '470', beskrivning: 'Portalmeddelandet 110 är bortkommenterat; portalzonen ligger utanför rörelseområdet', kalla: '02 §4.2; plc:96074-96087' },
  { id: '111_MELDUNG_128', modul: '111', beskrivning: '128 kräver B587 och "entspannt" (som kräver NOT B587) samtidigt', kalla: 'plc:107044-107049' },
  { id: '111_MELDUNG_2_4_7_12_14_17_18', modul: '111', beskrivning: 'Meddelandena tilldelas FALSE eller aldrig', kalla: '02 §12, anteckningar_B §5' },
  { id: '122_MELDUNG_4_5_15_16', modul: '122', beskrivning: 'Flaggorna sätts aldrig', kalla: '02 §12' },
  { id: '131_MELDUNG_1_9_10_12_96', modul: '131', beskrivning: 'Test-/optionsmeddelanden som inte anropas på maskinen', kalla: '02 §12' },
  { id: '051_TOOLCHANGER_1_7', modul: '051', beskrivning: 'ToolChanger-fel 1–7 och programspärrarna är bundna till flaggor som aldrig skrivs', kalla: 'anteckningar_A §4' },
  { id: '122_SCHIEBER', modul: '122', beskrivning: 'Abfallschiebern är permanent simulerad (LX_Simulation_Schieber := TRUE), Y523/Y524 alltid FALSE', kalla: '02 §9; plc:107346' },
];

/** Skapa bearbetningsstationerna i Weinmanns körordning (se filhuvudet). */
export function skapaBearbetning(m: MBuss): Styrningsdel[] {
  return [
    new S105Schmierung(),
    new S122Unterflur(m),
    new S051Werkzeugwechsler(m),
    new S101Spindelkuehlung(m),
    new S111Spindel(m),
    new S131Saege(m),
    new S151Markieren(m),
    new S470Axlar(m),
  ];
}
