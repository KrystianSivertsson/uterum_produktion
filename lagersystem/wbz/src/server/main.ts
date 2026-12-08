/**
 * Startar servern: med det riktiga systemet (src/system.ts → skapaSystem) om filen
 * finns, annars med attrappen. `ATTRAPP=1` eller `--attrapp` tvingar attrappen.
 *
 *   node src/server/main.ts            (port 5190, eller PORT=…; WBZ_VARD=127.0.0.1 = bara lokalt)
 *   node src/server/main.ts --attrapp
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { System } from './protokoll.ts';
import { startaServer } from './server.ts';
import { skapaAttrapp } from './attrapp.ts';

const port = Number(process.env.PORT ?? 5190);
const tvingaAttrapp = process.env.ATTRAPP === '1' || process.argv.includes('--attrapp');
const systemUrl = new URL('../system.ts', import.meta.url);
const systemFil = fileURLToPath(systemUrl);

let system: System;
let typ: string;
let text: string;

if (!tvingaAttrapp && fs.existsSync(systemFil)) {
  try {
    const mod = (await import(systemUrl.href)) as { skapaSystem?: () => System | Promise<System> };
    if (typeof mod.skapaSystem !== 'function') throw new Error('src/system.ts exporterar ingen funktion skapaSystem()');
    system = await mod.skapaSystem();
    typ = 'system';
    text = 'Tvilling + egen styrning (src/system.ts)';
  } catch (e) {
    console.error('\n[main] Kunde inte starta src/system.ts:\n', e);
    console.error('\n[main] Starta attrappen i stället med:  ATTRAPP=1 node src/server/main.ts  (eller --attrapp)\n');
    process.exit(1);
  }
} else {
  system = skapaAttrapp();
  typ = 'attrapp';
  text = tvingaAttrapp ? 'ATTRAPP (tvingad med ATTRAPP=1/--attrapp)' : 'ATTRAPP (src/system.ts finns inte än)';
}

const rad = '═'.repeat(64);
console.log(`\n${rad}\n  WBZ160/13 styrning – SIMULERING\n  System: ${text}\n${rad}`);

// WBZ 2.0 (/wbz2): varje simulering börjar från en ny maskin.
const skapaNytt =
  typ === 'system'
    ? async (): Promise<System> => {
        const mod = (await import(systemUrl.href)) as { skapaSystem: () => System | Promise<System> };
        return mod.skapaSystem();
      }
    : undefined;
// WBZ_VARD=127.0.0.1: bara den egna datorn når servern (lagersystemet startar den så och proxar /wbz hit).
const server = await startaServer(system, port, { system: typ, systemText: text, skapaSystem: skapaNytt, vard: process.env.WBZ_VARD || undefined });
console.log(`  Öppna gränssnittet: ${server.url}\n`);

const stopp = async () => {
  console.log('\n[main] stänger …');
  await server.stang();
  process.exit(0);
};
process.on('SIGINT', stopp);
process.on('SIGTERM', stopp);
