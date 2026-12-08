/**
 * Ett helt BTL-jobb → MPR-fil (för nedladdning via servern, POST /api/mpr). Samma kedja som jobben i styrningen:
 * BTL → validering och orientering → nästning i råämnen → plan → MPR (franplan.ts, skriv.ts). Filnamnet följer
 * WuPWorks regel (kartlaggning/11-mpr-format.md §1.1). Filen skrivs aldrig till maskinen härifrån.
 */

import { lasBtl } from '../btl.ts';
import { nasta } from '../nastning.ts';
import { valideraFil } from '../validera.ts';
import { mprFranRamnen } from './franplan.ts';
import { skrivMpr } from './skriv.ts';

/** Jobbnamn → MPR-filnamn: tecken utanför [A-Za-z0-9_] blir "x", högst 24 tecken (WuPWorks, §1.1) [V]. */
export function mprFilnamn(jobb: string): string {
  const bas = jobb.replace(/\.[^.]*$/, '').replace(/\.ANSI$/i, '');
  const namn = bas.replace(/[^A-Za-z0-9_]/g, 'x').slice(0, 24);
  return `${namn || 'jobb'}.MPR`;
}

export type MprJobb = { ok: true; filnamn: string; data: Uint8Array; varningar: string[] } | { ok: false; fel: string[] };

/** BTL-text → MPR. `lager` = råämneslängder för nästningen (tom = ett råämne per styck, nastning.ts). */
export function mprForBtl(btl: string | Uint8Array, jobbnamn: string, lager: number[] = []): MprJobb {
  const { delar, validering } = valideraFil(lasBtl(btl));
  if (!delar.length) return { ok: false, fel: validering.fil.length ? validering.fil : ['BTL-filen har inga delar'] };
  const n = nasta(delar, lager);
  const fel = n.ejPlacerade.map((e) => `Del ${e.del.id} styck ${e.styck}: ${e.orsak}`);
  const r = mprFranRamnen(n.ramnen.map((x) => x.delar));
  fel.push(...r.fel);
  if (!r.program || fel.length) return { ok: false, fel };
  return { ok: true, filnamn: mprFilnamn(jobbnamn), data: skrivMpr(r.program), varningar: r.varningar };
}
