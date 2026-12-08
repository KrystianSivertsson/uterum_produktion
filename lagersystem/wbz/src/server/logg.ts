/**
 * Händelselogg för servern: en JSON-rad per händelse i `logg/<datum>-server.jsonl`
 * i projektet (aldrig på C:). Varje rad har väggtid (ISO) och simulerad tid, så att
 * en körning kan spelas upp igen: kommandona i loggen + samma system = samma förlopp.
 */

import fs from 'node:fs';
import path from 'node:path';

export class Logg {
  readonly katalog: string | false;
  private strom: fs.WriteStream | null = null;
  private datum = '';

  constructor(katalog: string | false) {
    this.katalog = katalog;
    if (katalog) fs.mkdirSync(katalog, { recursive: true });
  }

  /** Aktuell loggfil (eller null om loggen är avstängd). */
  fil(): string | null {
    if (!this.katalog) return null;
    return path.join(this.katalog, `${dagensDatum()}-server.jsonl`);
  }

  skriv(typ: string, sim: number, data: Record<string, unknown> = {}): void {
    if (!this.katalog) return;
    const d = dagensDatum();
    if (!this.strom || d !== this.datum) {
      this.strom?.end();
      this.datum = d;
      this.strom = fs.createWriteStream(path.join(this.katalog, `${d}-server.jsonl`), { flags: 'a' });
      this.strom.on('error', (e) => console.error('[logg] kunde inte skriva:', e.message));
    }
    this.strom.write(JSON.stringify({ vagg: new Date().toISOString(), sim, typ, ...data }) + '\n');
  }

  stang(): Promise<void> {
    const s = this.strom;
    this.strom = null;
    if (!s) return Promise.resolve();
    return new Promise((klar) => s.end(() => klar()));
  }
}

function dagensDatum(): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}
