import { kpVarde, lasMpr, type MprAnrop } from './las.ts';

export type Punkt = [x: number, y: number, z: number];

export interface TorrprovBana {
  punkter: Punkt[];
  /** Segment som går upp till eller ned från en hållbrygga. */
  bryggsegment: number[];
  bryggcentrum: number[];
  kontur?: Punkt[];
  /** Riktning vinkelrät mot klingans plan. */
  klingaxel: Punkt;
}

export interface Bryggregler {
  avstand: number;
  minLangd: number;
  hojd: number;
  vinkel: number;
}

export const BRYGGREGLER: Readonly<Bryggregler> = { avstand: 200, minLangd: 100, hojd: 24, vinkel: 10 };

export interface NcMatt {
  langd: number;
  djup: number;
  originaldjup: number;
}

export interface Sagprofil {
  start: Punkt;
  slut: Punkt;
  lutning: number;
  nc: NcMatt;
  bryggregel: boolean;
}

export interface TorrprovMoment {
  del: number;
  rad: number;
  namn: string;
  verktyg?: number;
  sagprofil?: Sagprofil;
  bana?: TorrprovBana;
  anm?: string;
}

export interface TorrprovRamne {
  index: number;
  matt: Punkt;
  moment: TorrprovMoment[];
}

export function bryggorFor(nc: NcMatt, regler: Readonly<Bryggregler> = BRYGGREGLER) {
  const { avstand, minLangd, hojd, vinkel } = regler;
  const L = nc.langd;
  const skillnad = Math.abs(nc.djup - nc.originaldjup);
  const langd = skillnad > hojd ? 2 * skillnad / Math.tan(vinkel * Math.PI / 180) : minLangd;
  let centrum: number[] = [];
  if (langd / 2 >= avstand) {
    if (L > 1500) centrum = [L / 2];
  } else if (L >= 2 * avstand + 2 * langd) {
    const antal = Math.max(3, Math.trunc(L / 1000 - 0.0001) + 2);
    centrum = Array.from({ length: antal }, (_, i) => avstand + i * (L - 2 * avstand) / (antal - 1));
  } else if (L >= 2 * avstand + langd) {
    centrum = [avstand, L - avstand];
  } else if (L >= 2 * avstand) {
    centrum = [L / 2];
  }
  return { centrum, langd };
}

export function byggSagprofil(profil: Sagprofil, nc: NcMatt, regler: Readonly<Bryggregler> = BRYGGREGLER): TorrprovBana {
  const { start, slut, lutning } = profil;
  const dx = slut[0] - start[0];
  const dy = slut[1] - start[1];
  const dz = slut[2] - start[2];
  const xy = Math.hypot(dx, dy);
  const [nx, ny] = [-dy / xy, dx / xy];
  const a = lutning * Math.PI / 180;
  const ned: Punkt = [nx * Math.sin(a), ny * Math.sin(a), -Math.cos(a)];
  const vid = (s: number, djup: number): Punkt => [
    start[0] + dx * s / nc.langd + ned[0] * djup,
    start[1] + dy * s / nc.langd + ned[1] * djup,
    start[2] + dz * s / nc.langd + ned[2] * djup,
  ];
  const { centrum, langd } = profil.bryggregel ? bryggorFor(nc, regler) : { centrum: [], langd: 0 };
  const punkter = [vid(0, nc.djup)];
  const bryggsegment: number[] = [];
  for (const x of centrum) {
    bryggsegment.push(punkter.length + 1, punkter.length + 2);
    punkter.push(vid(x - langd / 2, nc.djup), vid(x, nc.originaldjup - regler.hojd), vid(x + langd / 2, nc.djup));
  }
  punkter.push(vid(nc.langd, nc.djup));
  return { punkter, bryggsegment, bryggcentrum: centrum, klingaxel: [nx * Math.cos(a), ny * Math.cos(a), Math.sin(a)] };
}

function punkt(a: MprAnrop, forstaKp: number): Punkt | undefined {
  const x = kpVarde(a, forstaKp);
  const y = kpVarde(a, forstaKp + 1);
  const z = kpVarde(a, forstaKp + 2);
  if (x === null || y === null || z === null) return;
  return [x, y, z];
}

function sagmoment(a: MprAnrop, del: number, lokalRam: boolean): TorrprovMoment {
  const moment: TorrprovMoment = { del, rad: a.rad, namn: a.makro, verktyg: a.wz };
  const makro = a.makro.toLowerCase();
  if (lokalRam) return { ...moment, anm: 'Bearbetningen använder en lokal RBE2-ram.' };
  if (makro === 't5sg_3') {
    const [p1, p2, p3, p4] = [5, 8, 21, 24].map((n) => punkt(a, n));
    if (!p1 || !p2 || !p3 || !p4) return { ...moment, anm: 'Sågsnittets hörn saknas.' };
    const [ux, uy, uz] = p2.map((v, i) => v - p1[i]);
    const [vx, vy, vz] = p4.map((v, i) => v - p1[i]);
    const klingaxel: Punkt = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    return { ...moment, bana: { punkter: [p2, p3], kontur: [p1, p2, p3, p4, p1], klingaxel, bryggsegment: [], bryggcentrum: [] } };
  }
  if (makro !== 't5_sg_pp' && makro !== 't5_sg_pp_flanschlos') {
    return { ...moment, anm: 'Makrot visas i listan. 3D-bana saknas för det.' };
  }
  if (kpVarde(a, 28) !== 1) return { ...moment, anm: 'Polygonsågning från sidan saknar 3D-bana.' };
  const start = punkt(a, 5);
  const slut = punkt(a, 21);
  const d = kpVarde(a, 32);
  const lutning = kpVarde(a, 13) ?? 0;
  if (!start || !slut || d === null || d === 0 || Math.abs(lutning) >= 89.9) {
    return { ...moment, anm: 'Sågens start, slut, djup eller lutning saknas eller kan inte visas.' };
  }
  const langd = Math.hypot(slut[0] - start[0], slut[1] - start[1]);
  if (!(langd > 0) || langd > 100_000) return { ...moment, anm: 'Sågbanans längd kan inte visas.' };
  const flanslos = makro.endsWith('_flanschlos') || [72, 73].some((n) => Math.abs(kpVarde(a, n) ?? 0) % 10 === 9);
  const grundsnett = lutning === 0 && Math.abs(d) < 20;
  const bryggregel = !flanslos && a.wz === 21 && !grundsnett;
  const originaldjup = Math.abs(d) / Math.cos(lutning * Math.PI / 180);
  const nc = { langd, djup: originaldjup, originaldjup };
  const sagprofil = { start, slut, lutning, nc, bryggregel };
  return {
    ...moment, sagprofil,
    anm: flanslos ? 'Flänslös sågvariant. Vyn visar nominell sågbana utan bryggberäkning för det makrot.'
      : grundsnett && a.wz === 21 ? 'Bryggläget är av för olutade snitt grundare än 20 mm.'
      : !bryggregel ? 'Verktygets väg till t5_Psg är inte kartlagd. Vyn visar nominell sågbana.'
      : undefined,
  };
}

export function lasTorrprov(data: Uint8Array | string): { ramnen: TorrprovRamne[]; notiser: string[] } {
  const program = lasMpr(data);
  if (program.syntax.block[0]?.typ !== 'H') throw new Error('Filen saknar MPR-huvud.');
  const ramnen = program.ramnen.flatMap((r): TorrprovRamne[] => {
    if (r.lx === null || r.by === null || r.hz === null || [r.lx, r.by, r.hz].some((n) => n <= 0 || n > 100_000)) return [];
    const moment = r.delar.flatMap((d) => {
      let rbe2 = false;
      const lista: TorrprovMoment[] = [];
      for (const a of d.anrop) {
        if (a.makro.toLowerCase() === 't5rbe2') rbe2 = true;
        if (a.typ !== 'verktyg' && a.typ !== 'lokal') continue;
        lista.push(sagmoment(a, d.index + 1, rbe2));
        rbe2 = false;
      }
      return lista;
    });
    return [{ index: r.index, matt: [r.lx, r.by, r.hz], moment }];
  });
  if (!ramnen.length) throw new Error('Inga råämnen med giltiga mått hittades. Öppna den konverterade WBZ-filen från WuPWorks.');
  const notiser = program.okanda.map((o) => 'Rad ' + o.rad + ' · ' + o.orsak);
  if (ramnen.length < program.ramnen.length) notiser.unshift('Ett eller flera råämnen har ogiltiga mått.');
  return { ramnen, notiser };
}

export const SAGEXEMPEL: TorrprovRamne = {
  index: 0, matt: [1120, 225, 140],
  moment: [{
    del: 1, rad: 0, namn: 't5_Sg_pp', verktyg: 21,
    sagprofil: {
      start: [60, 55, 140], slut: [1054.522, 159.528, 140], lutning: 0,
      nc: { langd: 1000, djup: 140, originaldjup: 140 }, bryggregel: true,
    },
  }],
};
