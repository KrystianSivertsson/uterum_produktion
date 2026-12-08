/**
 * Arbetstråd för POST /api/mpr: BTL → MPR (src/job/mpr/jobb.ts). Planeringen av ett helt jobb tar sekunder och
 * får inte stoppa simuleringstakten i huvudtråden, så den körs här, som STEP-förhandsgranskningen (step-arbetare.ts).
 * Parametrarna kopieras från huvudtråden, eftersom arbetstråden har egna modulinstanser. Filen skrivs aldrig till
 * maskinen härifrån; svaret går bara tillbaka till webbläsaren.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { mprForBtl, type MprJobb } from '../job/mpr/jobb.ts';
import { allaParametrar, sattParameter } from '../model/parametrar.ts';

const { btl, namn, ramnen, parametrar } = workerData as {
  btl: string;
  namn: string;
  ramnen: number[];
  parametrar: { namn: string; varde: number }[];
};

let svar: MprJobb;
try {
  const kanda = new Set(allaParametrar().map((p) => p.namn));
  for (const p of parametrar) if (kanda.has(p.namn)) sattParameter(p.namn, p.varde, 'MPR-skrivning');
  svar = mprForBtl(btl, namn, ramnen);
} catch (e) {
  svar = { ok: false, fel: [`MPR-skrivningen avbröts: ${e instanceof Error ? e.message : String(e)}`] };
}
if (svar.ok) parentPort!.postMessage(svar, [svar.data.buffer as ArrayBuffer]);
else parentPort!.postMessage(svar);
