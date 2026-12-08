import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { avkodaBtl, lasBtl } from '../job/btl.ts';
import type { Vek3 } from '../job/del.ts';

const register = new URL('../../data/step-btl-facit.json', import.meta.url);
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

interface Koppling {
  step: string;
  btlIndex: number;
  /** Signerade STEP-axlar, numrerade från 1, för [BTL X, BTL Y, BTL Z]. */
  axlar: Vek3;
  varning?: string;
}

interface Filkoppling {
  btl: string;
  btlSha256: string;
  delar: Koppling[];
}

export interface StepFacit {
  namn: string;
  huvud: string;
  delar: Map<string, {
    block: string;
    namn: string;
    axlar: Vek3;
    matt: Vek3;
    varning?: string;
  }>;
}

export function lasStepFacit(fil: string): StepFacit | undefined {
  // Konfiguratorn kan exportera samma modell med ny tidstämpel i HEADER.
  const data = /^DATA;[ \t]*\r?$/m.exec(fil);
  if (!data) return undefined;
  const modell = fil.slice(data.index).replaceAll('\r\n', '\n').trimEnd();
  const katalog: Record<string, Filkoppling> = JSON.parse(readFileSync(register, 'utf8'));
  const koppling = katalog[sha256(modell)];
  if (!koppling) return undefined;
  const bytes = readFileSync(new URL(koppling.btl, register));
  if (sha256(bytes) !== koppling.btlSha256) {
    throw new Error('Konfiguratorns BTL har ändrats sedan den verifierades mot denna STEP-fil.');
  }
  const { text } = avkodaBtl(bytes);
  const [huvud, ...block] = text.split(/(?=^\[PART\]\r?$)/m);
  const btl = lasBtl(text);
  if (btl.skala !== 2 || block.length !== btl.delar.length || block.length !== koppling.delar.length) {
    throw new Error('Konfiguratorns BTL har en annan struktur än den verifierade exporten.');
  }
  const index = new Set<number>();
  const delar: StepFacit['delar'] = new Map();
  for (const { step, btlIndex, axlar, varning } of koppling.delar) {
    const del = btl.delar[btlIndex];
    if (!del || index.has(btlIndex) || delar.has(step) || axlar.map(Math.abs).sort().join() !== '1,2,3') {
      throw new Error(`Ogiltig STEP–BTL-koppling för ${step}.`);
    }
    index.add(btlIndex);
    delar.set(step, { block: block[btlIndex], namn: del.designation, axlar,
      matt: [del.langd, del.hojd, del.bredd], varning });
  }
  return { namn: koppling.btl.split('/').at(-1)!, huvud, delar };
}
