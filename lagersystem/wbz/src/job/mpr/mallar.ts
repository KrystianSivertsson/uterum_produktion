/**
 * Blockmallar för de makron WuPWorks (via WuPMPRConv) skriver i ett WBZ-program, härledda ur alla 1 344 konverterade
 * MPR i de två maskinkopiorna (kartlaggning/11-mpr-format.md §2–§4). Varje makro har exakt en KP-ordning och en
 * fältmall [V: skrivaren återskapar alla 1 344 filer byte för byte, tests/mpr-skriv.test.ts].
 *
 * Talformat per KP: 'int' (heltal) eller 'dec2' (två decimaler). Några dec2-fält skrivs som heltal när WuPWorks
 * sätter ett standardvärde i stället för ett beräknat (t.ex. KP[86] = "90" när ingen nästa sågning finns, §4.4);
 * det uttrycks med MprUtKp.heltal.
 */

export type Talformat = 'int' | 'dec2';

/** Hur <116-blockets fält efter PA-raderna ser ut (§4.2). */
export type Svans116 = 'full' | 'kort' | 'kat';
/** Hur <153-blocket ser ut (§4.3). */
export type Mall153 = 'full' | 'fullMacro' | 'kort' | 'kortKat';
/** Kommentarblocket <101 efter anropet (§4.5). */
export type Mall101 = 'full' | 'kort';

export interface Makromall {
  /** 'upg' = <116 UPG="1" som anropar makrot; 'verktyg' = <116 UPG="0" + <153. */
  typ: 'upg' | 'verktyg';
  /** KP-ordningen i <116 (alla anrop av makrot i korpusen har exakt denna). */
  kp: number[];
  /** Talformat per KP (saknas = 'dec2'). */
  heltal: number[];
  /** NM i <116 (UPG="0": "sg_1", "" eller "SG_PP_1"; UPG="1": makrot självt). */
  nm116: string;
  /** PA-rader före KP-raderna. */
  pa: string[];
  sp: string;
  svans116: Svans116;
  mall153?: Mall153;
  /** Kommentaren efter anropet; null = ingen. */
  kommentar: { km: string[]; mall: Mall101 } | null;
  /** Kommentar före KP-blocket (t5_Sg_pp: "Saegen" / "Mit Z-Mass"). */
  fore?: { km: string[]; mall: Mall101 };
}

const FRI = '(***** Freier NC-Code *****)';
const SAGEN = 'Sägen';

/** KP som skrivs som heltal per makro (§4.4, tabellen "KP-format"). */
export const MAKRON: Record<string, Makromall> = {
  t5Ef_3: { typ: 'upg', kp: [1, 2, 3, 4, 33], heltal: [1, 33], nm116: 't5Ef_3', pa: [FRI], sp: '1', svans116: 'full', kommentar: { km: ['Rohteil'], mall: 'full' } },
  t5Rt_3: { typ: 'upg', kp: [1, 2, 3, 4, 33, 19], heltal: [1, 33], nm116: 't5Rt_3', pa: [FRI], sp: '1', svans116: 'full', kommentar: { km: ['Rohteil'], mall: 'full' } },
  t5Uk_3: { typ: 'upg', kp: [1, 2, 3, 4, 33, 79, 80], heltal: [1, 33], nm116: 't5Uk_3', pa: [FRI], sp: '0', svans116: 'kort', kommentar: { km: ['Umkanten'], mall: 'kort' } },
  '.32drive_savepos': { typ: 'upg', kp: [], heltal: [], nm116: '.32drive_savepos', pa: ['(*Weinmann*)', '(*Danach muss die Signalfreigabe kommen*)'], sp: '4', svans116: 'full', kommentar: null },
  t5Ls_3: {
    typ: 'upg',
    kp: [2, 3, 4, 33, 1, 68, 69, 82, 84, 88, 16, 17, 18, 98, 99, 100],
    heltal: [33, 1, 68, 69, 82, 84, 88, 16, 18, 98, 99, 100],
    nm116: 't5Ls_3',
    pa: [FRI],
    sp: '4',
    svans116: 'full',
    kommentar: { km: ['Laengsstiel'], mall: 'full' },
  },
  t5Sg_3: {
    typ: 'verktyg',
    kp: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 21, 22, 23, 24, 25, 26, 27, 28, 90, 65, 84, 85, 86, 87, 88, 80],
    heltal: [1, 27, 28, 90, 85, 88, 80],
    nm116: 'sg_1',
    pa: [FRI],
    sp: '0',
    svans116: 'full',
    mall153: 'full',
    kommentar: { km: [SAGEN], mall: 'full' },
  },
  t5FrTa: {
    typ: 'verktyg',
    kp: [1, 2, 3, 4, 5, 6, 7, 11, 12, 28, 32, 33, 49, 52, 53, 54, 55, 64, 65, 69, 74, 81, 97, 58],
    heltal: [1, 11, 12, 28, 33, 52, 55, 74, 97, 58],
    nm116: 'sg_1',
    pa: [FRI],
    sp: '0',
    svans116: 'full',
    mall153: 'full',
    kommentar: { km: ['Tasche fraesen'], mall: 'full' },
  },
  t5FrPP: {
    typ: 'verktyg',
    kp: [1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 21, 22, 23, 28, 32, 33, 49, 50, 51, 64, 72, 73, 65, 80, 66, 67],
    heltal: [1, 11, 12, 28, 33, 50, 51, 72, 73, 80],
    nm116: 'sg_1',
    pa: [FRI],
    sp: '0',
    svans116: 'full',
    mall153: 'full',
    kommentar: { km: ['Polygonzugfraesen'], mall: 'full' },
  },
  t5Mpl_3: {
    typ: 'verktyg',
    kp: [2, 3, 4, 5, 6, 7, 21, 22, 23, 33, 1, 28],
    heltal: [33, 1, 28],
    nm116: 'sg_1',
    pa: [FRI],
    sp: '0',
    svans116: 'kort',
    mall153: 'kort',
    kommentar: { km: ['Markieren'], mall: 'kort' },
  },
  t5Rbe2: { typ: 'verktyg', kp: [1, 5, 6, 7, 11, 13, 14, 70], heltal: [1, 11], nm116: '', pa: [FRI], sp: '0', svans116: 'full', mall153: 'full', kommentar: { km: ['Raumbearbeitungskoordinaten'], mall: 'full' } },
  t5_Sg_pp: {
    typ: 'verktyg',
    kp: [2, 3, 4, 5, 6, 7, 21, 22, 23, 32, 1, 51, 28, 13, 72, 73, 85, 86, 87],
    heltal: [1, 51, 28, 72, 73, 85, 86, 87],
    nm116: 'SG_PP_1',
    pa: [FRI],
    sp: '0',
    svans116: 'full',
    mall153: 'fullMacro',
    kommentar: null,
    fore: { km: ['Saegen', 'Mit Z-Mass'], mall: 'full' },
  },
  t5Sg_RBE: {
    typ: 'verktyg',
    kp: [1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 14, 15, 21, 22, 24, 25, 27, 28, 74, 75, 76, 77, 78, 65, 85, 86, 87, 90],
    heltal: [1, 27, 28, 74, 77, 78, 85, 90],
    nm116: 'sg_1',
    pa: [FRI],
    sp: '0',
    svans116: 'full',
    mall153: 'full',
    kommentar: { km: [`${SAGEN} im Raum`], mall: 'full' },
  },
  t5_TaZ_32: {
    typ: 'verktyg',
    kp: [2, 3, 4, 5, 6, 7, 53, 54, 32, 33, 11, 52, 1, 55, 28, 56, 74, 89, 49, 20],
    heltal: [33, 11, 52, 1, 55, 28, 56, 74, 89, 20],
    nm116: '',
    pa: [FRI],
    sp: '0',
    svans116: 'kat',
    mall153: 'kortKat',
    kommentar: { km: ['Komponente zur Fräsung einer horizontalen Tasche an der Aussenkontur'], mall: 'kort' },
  },
};

/**
 * S_ och F_ per makro och verktyg som de förekommer i korpusen (§4.3) [V]. F_ är verktygsdatabasens MaxFeed när
 * jobbet gjordes; franplan.ts skriver dagens värde ur maskindata.ts. Tabellen är reserv för skrivaren när F_ saknas.
 */
export const S_F: Record<string, { s: string; f: string }> = {
  't5Sg_3/20': { s: '100', f: '30.00' },
  't5FrPP/107': { s: '100', f: '4.00' },
  't5FrPP/108': { s: '100', f: '2.00' },
  't5FrPP/104': { s: '100', f: '4.00' },
  't5FrPP/206': { s: '100', f: '3.00' },
  't5FrPP/106': { s: '100', f: '2.00' },
  't5FrPP/65': { s: '100', f: '10.00' },
  't5FrPP/102': { s: '100', f: '8.00' },
  't5Mpl_3/31': { s: '100', f: '40.00' },
  't5Mpl_3/32': { s: '100', f: '40.00' },
  't5Mpl_3/34': { s: '100', f: '40.00' },
  't5FrTa/202': { s: '100', f: '3.00' },
  't5FrTa/102': { s: '100', f: '8.00' },
  't5FrTa/110': { s: '100', f: '3.50' },
  't5FrTa/112': { s: '100', f: '3.50' },
  't5FrTa/65': { s: '100', f: '10.00' },
  't5FrTa/105': { s: '100', f: '6.00' },
  't5FrTa/21': { s: '100', f: '20.00' },
  't5FrTa/62': { s: '100', f: '8.00' },
  't5_Sg_pp/21': { s: '100', f: '20.00' },
  't5Sg_RBE/21': { s: '100', f: '20.00' },
  't5_TaZ_32/102': { s: '100', f: '8.00' },
  't5_TaZ_32/108': { s: '100', f: '2.00' },
  // t5Rbe2 sätter bara koordinatsystemet: S_ 0, F_ 1 för alla verktyg (§4.3).
  't5Rbe2/*': { s: '0', f: '1' },
};

/**
 * Verktyg där korpusen har två F_-värden (t5FrTa/113 2.00 och 3.00, t5FrTa/106 3.00 och 2.00, t5FrTa/104 4.00 och
 * 2.00): MaxFeed har ändrats i verktygsdatabasen. De finns inte i tabellen, så F_ måste anges uttryckligen.
 */
export function sOchF(makro: string, wz: number): { s: string; f: string } | null {
  if (makro === 't5Rbe2') return S_F['t5Rbe2/*'];
  return S_F[`${makro}/${wz}`] ?? null;
}

export const HUVUD_RADER = [
  '[H \\converted\\',
  'VERSION="4.0 Alpha"',
  // R00–R27: förhandsbilden (28 rader hex, samma i alla 1 344 filer).
  'R00="' + 'F'.repeat(168) + '"',
  'R01="FFFFFF' + '0'.repeat(156) + 'FFFFFF"',
  ...[2, 3, 4, 5, 6, 7].map((i) => `R0${i}="FFFFFF000000${'C0'.repeat(72)}000000FFFFFF"`),
  'R08="FFFFFF000000C0C0C0C0C0C0C0C0C0000000000000000000000000000000C0C0C0000000C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"',
  'R09="FFFFFF000000C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0000000000000C0C0C0C0C0C0C0C0C0000000000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"',
  'R10="FFFFFF000000C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0000000000000C0C0C0C0C0C0C0C0C0000000000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"',
  'R11="FFFFFF000000C0C0C0C0C0C0C0C0C0000000000000000000000000000000C0C0C0000000C0C0C0C0C0C0C0C0C0000000C0C0C0000000C0C0C0000000C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"',
  ...[12, 13].map(
    (i) => `R${i}="FFFFFF000000C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0000000C0C0C0000000C0C0C0000000C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"`,
  ),
  'R14="FFFFFF000000C0C0C0C0C0C0C0C0C0000000000000000000000000000000C0C0C0000000000000000000000000000000C0C0C0C0C0C0000000C0C0C0C0C0C0000000C0C0C0C0C0C0C0C0C0C0C0C0000000FFFFFF"',
  ...Array.from({ length: 11 }, (_, k) => `R${15 + k}="FFFFFF000000${'C0'.repeat(72)}000000FFFFFF"`),
  'R26="FFFFFF' + '0'.repeat(156) + 'FFFFFF"',
  'R27="' + 'F'.repeat(168) + '"',
  'OP="0"',
  'O2="0"',
  'O3="0"',
  'O4="0"',
  'FM="0"',
  'ML="0"',
  'GP="0"',
  'GY="0"',
  'GXY="0"',
  'NP="1"',
  'NE="0"',
  'NA="0"',
  'CB="0"',
  'UP="0"',
  'DW="0"',
  'INCH="0"',
  'VIEW="NOMIRROR"',
];

export const ELEMENT_KOMMENTARER: [string, string][] = [
  ['ProgTyp', '1=WBM, 2=WMS, 3=WHP, 4=BOF, 5=WBZ, 6=WX, 7=WTD, 8=WHPB, 9=EDT 10=WTX'],
  ['ELMlx', 'Laenge X'],
  ['ELMby', 'Breite Y'],
  ['ELMhz', 'Hoehe Z'],
  ['Richtung', 'Bearbeitungsrichtung 0=steigend / 1=fallend'],
  ['akt_hz', 'aktuelle Elementhoehe'],
  ['hoehe_hz', 'aktuelle Fertighoehe'],
  ['Seite', 'aktuelle Bearbeitungsseite 0=Innen / 1=Aussen '],
  ['Lage', 'aktuelle Bearbeitungslage'],
];

export const ARBETSSTYCKE_RADER = ['<100', 'LA="ELMlx"', 'BR="ELMby"', 'DI="ELMhz"', 'RNX="0"', 'RNY="0"', 'RNZ="0"', 'FNX="0"', 'FNY="0"', 'AX="0"', 'AY="0"'];

export function svans116(nm: string, sp: string, upg: boolean, svans: Svans116): string[] {
  const r = [`UPG="${upg ? 1 : 0}"`, `NM="${nm}"`, 'TA="0"', 'PR="1"', 'XA="0"', 'YA="0"', 'ZA="0"', 'HP="0"', `SP="${sp}"`, 'YVE="0"', 'ASG="2"'];
  if (svans === 'full') r.push('KAT="NC"', 'MNM="NC"', 'ORI=""', 'KO="00"');
  else if (svans === 'kat') r.push('KAT="NC"', 'MNM="NC"');
  return r;
}

export function block153(nm: string, wz: number, s: string, f: string, mall: Mall153): string[] {
  const huvud = ['<153', `PA="${FRI}"`, `NM="${nm}"`, 'LOCAL="0"', 'SM="0"', 'PR="1"'];
  const xyz = ['XA="0"', 'YA="0"', 'ZA="0"', 'WI="0"', `WZ="${wz}"`, `S_="${s}"`, `F_="${f}"`, 'P1="0"', 'P2="0"', 'P3="0"', 'P4="0"'];
  const m = ['MX="0"', 'MY="0"', 'MZ="0"', 'MXF="1"', 'MYF="1"', 'MZF="1"'];
  if (mall === 'kort') return [...huvud, ...xyz, 'HP="0"', 'SP="0"', 'YVE="0"', 'WW=""', 'ASG="2"', ...m];
  if (mall === 'kortKat') return [...huvud, ...xyz, 'HP="0"', 'SP="0"', 'YVE="0"', 'WW=""', 'ASG="2"', 'KAT="Universal Makro"', 'MNM="Universal Makro"', ...m];
  const kat = mall === 'fullMacro' ? 'Universal Macro' : 'Universal Makro';
  return [
    ...huvud.slice(0, 6),
    'BBA="0"',
    'KRI="0"',
    'WWP="0"',
    ...xyz,
    'PX1="0"',
    'PY1="0"',
    'PX2="0"',
    'PY2="0"',
    '3A="0"',
    '4A="0"',
    '5T="0"',
    '5D="0"',
    'BL="0"',
    'HP="0"',
    'SP="0"',
    'YVE="0"',
    'WW=""',
    'ASG="2"',
    `KAT="${kat}"`,
    'MNM="Universal Makro"',
    'ORI=""',
    ...m,
    'SYA="0"',
    'SYV="0"',
    'KO="00"',
  ];
}

export function block101(km: string[], mall: Mall101): string[] {
  const r = ['<101', ...km.map((k) => `KM="${k}"`)];
  if (mall === 'full') r.push('KAT="Kommentar"', 'MNM="Kommentar"', 'ORI=""');
  return r;
}
