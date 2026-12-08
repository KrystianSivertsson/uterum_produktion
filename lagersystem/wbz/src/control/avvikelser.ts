/**
 * Kända fel i Weinmanns program inom materialflödet och driftlägena (01 §12, 00 §5).
 *
 * ARKITEKTUR grundregel 4: Weinmanns beteende är facit, inte lag. Varje avvikelse har en
 * parameter RATTA_<id> med standard 0 = härma Weinmann exakt, 1 = rättat beteende. Båda
 * varianterna är implementerade i respektive station och har regressionstest
 * (tests/control-mf-avvikelser.test.ts). Krystian beslutar senare vilka som slås på.
 */

import { definieraParameter, param } from '../model/parametrar.ts';

export interface Avvikelse {
  id: string;
  modul: string;
  beskrivning: string;
  /** Rapport + avsnitt och PLC-rad. */
  kalla: string;
  /** Vad Weinmann gör (RATTA = 0). */
  weinmann: string;
  /** Vad den rättade varianten gör (RATTA = 1). */
  rattat: string;
}

export const AVVIKELSER: Avvikelse[] = [
  {
    id: 'M372_AND_M372',
    modul: '710',
    beskrivning: 'Spannfolge-villkoret jämför M372 med sig själv',
    kalla: '01 §6.4.1, §12; PLC F_710_Spannen_horizontal 104039–104045',
    weinmann: '`IF GAX_M[372] AND GAX_M[372]` → horisontell X2-spänning fördröjs ALLTID 1 s (GET_710_Spannfolge) efter M372',
    rattat: 'Fördröjningen gäller bara när M372 och M375 ligger samtidigt ("vertikal vor horizontal")',
  },
  {
    id: 'MELDUNG_210_13',
    modul: '210',
    beskrivning: 'Meddelande 13 "Kollisionsgefahr X Achse mit Vertikalspanner" läser horisontalens flagga',
    kalla: '01 §5.5, §12; PLC F_210_Fehler_Meldungen 83347–83361 (GX_210_Kollision_Vertikal_spannen 84943)',
    weinmann: '210/13 löser ut av GX_210_Kollision_Horizontal_spannen (samtidigt med 210/12)',
    rattat: '210/13 löser ut av GX_210_Kollision_Vertikal_spannen',
  },
  {
    id: 'MELDUNG_610_253',
    modul: '610',
    beskrivning: 'Operatorprioritet i 610-meddelande 253',
    kalla: '01 §4.5, §12; PLC F_610_Anschlagleiste 96463–96501',
    weinmann: '`(Taste AND Hand) OR M458 OR (Merker_spannen AND NOT Merker_loesen) AND NOT S514` – M458 eller handknappen ensamma räcker',
    rattat: '`((Taste AND Hand) OR M458 OR (Merker_spannen AND NOT Merker_loesen)) AND NOT S514` – bara när huvudlisten inte är nere',
  },
  {
    id: 'X2_FEEDHOLD_AUSSCHIEBER',
    modul: '470/710',
    beskrivning: 'X2-feedholden "Ausschieber unterwegs" skrivs över och verkar aldrig',
    kalla: '01 §6.7.3, §12; 00 §5; PLC F_470 95405–95423',
    weinmann: 'LX_Kollision_Ausschieber_X2 skrivs över av X_711_Feedhold_fuer_X2-grenen → alltid FALSE; skyddet vilar på frigivningen X2 < 450 mm',
    rattat: 'Feedhold X2 när (X2 > Xa − 2 mm ELLER mål > Xa − 1 mm) OCH utskjutaren är ute (K106 eller B107 ej hemma)',
  },
  {
    id: 'QM470_BEHALLER',
    modul: '618',
    beskrivning: 'QM470 skrivs bara när kedjan står i S000 (eller efter S250) och behåller annars sitt värde',
    kalla: '01 §3.3.1, §12; PLC F_618_Schrittkette 99933–99937',
    weinmann: 'En gammal QM470 = TRUE ligger kvar medan kedjan går → en ny M470 kvitteras utan att skenorna kontrolleras',
    rattat: 'QM470 = M470 AND Schwinge_alle_unten AND (kedja = S000 OR LX_Vereinzeln_Ueberspringen), annars FALSE',
  },
  {
    id: 'BANDKNAPPAR_UTAN_HAND',
    modul: '618',
    beskrivning: 'Manuella bandknappar kräver inte GX_001_Hand',
    kalla: '01 §3.4.2, §14.5 punkt 8; PLC F_618_Band 99101–99149',
    weinmann: 'Band vor/zurück för hand bara med kedjan i S000 – även i Automatik',
    rattat: 'Dessutom krävs GX_001_Hand',
  },
  {
    id: 'QM466_UTAN_RORELSE',
    modul: '610',
    beskrivning: 'QM466 kvitteras alltid direkt när 618 finns, även om listen inte går upp',
    kalla: '01 §4.4.2, §12; PLC F_610_Anschlagleiste 96570–96573',
    weinmann: 'QM466 = M466 AND (oben OR X_618_Zufuhr_Automatisch [=TRUE] OR Rollgang_belegt) → alltid direkt',
    rattat: 'QM466 = M466 AND (oben OR Rollgang_belegt): utan balk på rullbanan väntar NC tills listen är uppe',
  },
  {
    id: 'LISTER_BADA_SPOLAR',
    modul: '610',
    beskrivning: 'Anslagslisternas upp- och nedspole kan vara strömsatta samtidigt',
    kalla: '01 §4.4, §12; PLC 96562/96592, 96815/96839',
    weinmann: 'Y513/Y514 (Y515/Y516) = respektive Merker – båda kan vara TRUE',
    rattat: 'Ömsesidigt uteslutande som i 618: upp = Merker_auf AND NOT Merker_ab, ned = Merker_ab AND NOT Merker_auf',
  },
  {
    id: 'QM450_PA_MERKER',
    modul: '610',
    beskrivning: 'QM450 (rulle fram) bygger på Merker + 500 ms, inte på ventilen',
    kalla: '01 §4.4.5, §12; PLC F_610_Rolle_Horizontal 97896, 97929',
    weinmann: 'QM450 kommer 500 ms efter Merker_vor även när ventilen hålls av spärren (listerna inte nere)',
    rattat: 'QM450 = M450 AND TON(Y561, 500 ms): ventilen måste ha legat ute i 500 ms',
  },
  {
    id: 'M475_GESPANNT_GLAPP',
    modul: '610',
    beskrivning: '"Greifer entlasten" (M475) bryter X1:s spänd-TON en cykel och kvitteras därför efter ≈ 400 ms i stället för ≈ 1,2 s',
    kalla: '01 §4.4.1 (rapporten anger 1,2 s); PLC F_610_Spannen_horizontal 98209 (TON läser Y512) före 98259 (Y512 skrivs), 98295–98328',
    weinmann: 'När entlasten_ein faller ser TON:en förra cykelns Y512 = TRUE → IN FALSE en cykel → gespannt FALSE → QM475 (NOT gespannt) efter ≈ 400 ms, och spänntiden 3,7 s börjar om. (V.E.207 = 0: NC använder inte M475 på maskinen.)',
    rattat: 'TON:en använder denna cykels Y512 → gespannt hålls, QM475 efter 400 + 800 ms',
  },
  {
    id: 'QM293_SISTA_SKRIVAREN',
    modul: '210',
    beskrivning: 'GAX_QM[293] skrivs i tre POU:er och den sista (Nullkante) vinner',
    kalla: '01 §5.3.4, §12; PLC 84604, 85000, 82731',
    weinmann: 'QM293 = M293 AND Y532 (bara Nullkantens ventil)',
    rattat: 'QM293 = M293 AND Y512 AND Y514 AND Y532 (alla tre "voreilend"-ventiler på)',
  },
  {
    id: 'BREDDKLASSER_LUCKOR',
    modul: '610/710',
    beskrivning: 'Breddklasserna för griparnas spänntid har luckor vid 251/301/351/401 mm',
    kalla: '01 §4.4.1, §6.4.1, §12; PLC 98158–98183, 104067–104093',
    weinmann: 'Bredderna 251, 301, 351, 401 mm faller i ELSE (2000 ms); verkar bara vid GED_001_Reduzierte_Balkendimension = 3',
    rattat: 'Sammanhängande klasser (>250 … 300 osv.)',
  },
];

/** Döda grenar och oanvända delar – inget beteende att välja, bara dokumentation (01 §12). */
export const DODA_GRENAR: { id: string; modul: string; beskrivning: string; kalla: string }[] = [
  { id: '618_EINFOERDERN_SJALVHALLNING', modul: '618', beskrivning: 'Självhållningen i LX_Balken_einfoerdern kräver kedja = S000 och verkar aldrig; S050 → S100 nås inte', kalla: '01 §3.3.1, PLC 100000–100021' },
  { id: '618_S060', modul: '618', beskrivning: 'Umkanten-steget S060 nås aldrig (ingen övergång dit)', kalla: '01 §3.3.4, PLC 98648 ff.' },
  { id: '618_MELDUNG_3_17_18_56', modul: '618', beskrivning: 'Meddelande 3, 17, 18, 56 och 57 tilldelas aldrig', kalla: '01 §3.5' },
  { id: '618_LX_BAND_LEEREN', modul: '618', beskrivning: 'LX_Band_leeren sätts aldrig (bortkommenterad)', kalla: '01 §3.3.4, PLC 98768' },
  { id: '610_MELDUNG_7_8', modul: '610', beskrivning: 'Meddelande 7 "Ablageplatz" och 8 "Greiferüberwachung" döda (ingången skrivs aldrig)', kalla: '01 §4.5, PLC 97461, 97551' },
  { id: '610_TON_DUBBELANROP', modul: '610', beskrivning: 'TON-instansen för "vorn oben" anropas två gånger; det andra anropet gäller (utan beteendeskillnad)', kalla: '01 §4.4.3, PLC 96744/96818' },
  { id: '210_MELDUNG_2', modul: '210', beskrivning: 'Meddelande 2 kan i praktiken inte lösa ut (ist_offen är en 80 ms-tid på Y513)', kalla: '01 §5.5, PLC 83260–83271' },
  { id: '210_MELDUNG_6_8', modul: '210', beskrivning: 'Meddelande 6 och 8 ej implementerade', kalla: '01 §5.5' },
  { id: '210_OANVANDA_PARAMETRAR', modul: '210', beskrivning: 'GED_210_*_bei_Simulation, Wert_ab_dem_offen_gilt, GTW_210_Beweglicher_Anschlag_vorn, GET_210_Horizontal_geloest används inte', kalla: '01 §5.6' },
  { id: '710_MELDUNG_5_9', modul: '710', beskrivning: 'Meddelande 5 "Zwischenauflage ab" och 9 "Kollision Klappe" sätts aldrig', kalla: '01 §6.5' },
  { id: '710_SOLLUEBERWACHUNG', modul: '710', beskrivning: 'LX_Sollueberwachung_aus (M400/M401) används inte vidare', kalla: '01 §6.3, PLC 103526–103532' },
  { id: '331_332_THERMO', modul: '331/332', beskrivning: '"Thermokontakt" = FALSE AND …; 331-meddelande 4–6 döda', kalla: '01 §7, PLC 93260, 93590' },
];

/**
 * M-funktioner som aldrig kvitteras på denna maskin (01 §10.1). De registreras INTE i MBuss:
 * begär sekvensen dem hamnar de i MBuss.utanAgare (larm WBZ/901) i stället för att NC hänger.
 */
export const OKVITTERADE_M: { m: number; text: string; kalla: string }[] = [
  { m: 452, text: 'Wendestation ab – vändstationen finns inte', kalla: '01 §10.1; ingen GAX_QM-tilldelning' },
  { m: 453, text: 'Wendestation auf – vändstationen finns inte', kalla: '01 §10.1' },
  { m: 460, text: 'Zufuhr Greifer vertikal spannen – finns inte', kalla: '01 §10.1' },
  { m: 461, text: 'Zufuhr Greifer vertikal öffnen – finns inte', kalla: '01 §10.1' },
  { m: 473, text: 'Band x ms zurück – kvitteras bara om 618 saknas', kalla: '01 §3.7.1, F_001_Baugruppenersatz 60607–60614' },
  { m: 486, text: 'Rest geht auf die Abfuhr – kvitteras bara om 618 saknas', kalla: 'F_001_Baugruppenersatz 60618–60625' },
  { m: 487, text: 'Rest geht auf die Zufuhr – kvitteras bara om 618 saknas', kalla: 'F_001_Baugruppenersatz 60618–60625' },
];

for (const a of AVVIKELSER) {
  definieraParameter({
    namn: `RATTA_${a.id}`,
    varde: 0,
    enhet: '0=Weinmann 1=rättat',
    kalla: a.kalla,
    text: `${a.modul}: ${a.beskrivning}`,
  });
}

/** Är avvikelsen rättad (parametern RATTA_<id> = 1)? */
export function rattad(id: string): boolean {
  return param(`RATTA_${id}`) === 1;
}
