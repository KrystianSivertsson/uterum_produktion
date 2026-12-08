/**
 * Små byggare för stegplanens instruktioner (delas av planeraren och banbyggarna i src/job/cam/).
 */

import type { AxelMal, Instruktion, Mal } from './plan.ts';

export const r1 = (v: number): number => Math.round(v * 1000) / 1000;
export const fmt = (v: number): string => (Math.round(v * 10) / 10).toString().replace('.', ',');

export const I = {
  M: (m: number[], kalla: string, text: string): Instruktion => ({ typ: 'M', m, kalla, text }),
  rorelse: (axlar: AxelMal[], kalla: string, text: string, extra: { f?: number; m?: number[] } = {}): Instruktion => ({ typ: 'rorelse', axlar, ...extra, kalla, text }),
  vanta: (ms: number, kalla: string, text: string): Instruktion => ({ typ: 'vanta', ms, kalla, text }),
};

export const abs = (v: number): Mal => ({ typ: 'abs', v: r1(v) });
export const uMal = (u: number): Mal => ({ typ: 'u', u: r1(u) });
