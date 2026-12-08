import { parentPort, workerData } from 'node:worker_threads';
import { planeraStep, type StepSvar } from '../job/step.ts';
import { allaParametrar, sattParameter } from '../model/parametrar.ts';
import { lasStepFacit } from './step-facit.ts';
import type { StepModellSvar } from './step-modell.ts';

const { fil, namn, parametrar, del } = workerData as {
  fil: string;
  namn: string;
  parametrar: { namn: string; varde: number }[];
  del?: number;
};

let svar: StepSvar | StepModellSvar;
try {
  const facit = lasStepFacit(fil);
  if (del !== undefined) {
    const { lasStepModell } = await import('./step-modell.ts');
    svar = await lasStepModell(fil, del, facit);
  } else {
    const kanda = new Set(allaParametrar().map((p) => p.namn));
    for (const p of parametrar) {
      if (kanda.has(p.namn)) sattParameter(p.namn, p.varde, 'STEP-förhandsgranskning');
    }
    svar = planeraStep(fil, namn, facit);
  }
} catch (e) {
  svar = { ok: false, fel: e instanceof Error ? e.message : 'CAD-kärnan kunde inte läsa modellen.' };
}
parentPort!.postMessage(svar);
