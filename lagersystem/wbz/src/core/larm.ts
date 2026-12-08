/**
 * Larmhanterare. Nycklar är "MU/nr" med Weinmanns modul och meddelandenummer
 * (t.ex. "618/2" = Quertransport leer, "210/15" = Spanner horizontal schließen),
 * så att texterna ur woodScout (svenska + orsak/åtgärd) och larmhistoriken går att
 * använda direkt. Egna larm som inte finns hos Weinmann får MU "WBZ".
 *
 * Två sätt att lösa ut, som LFB_DiagInput i Weinmanns PLC:
 *  - `villkor(nyckel, aktivt, nu)` – nivåbaserat; försvinner när villkoret faller
 *    om larmet inte är självhållande.
 *  - `utlos(nyckel, nu)` – händelse; ligger kvar tills kvittering om självhållande,
 *    annars som "kommit och gått".
 * Larm av kategorin 'fel' gör `allesOk` falskt (GX_001_Alles_OK), vilket fäller Automatik.
 */

export type Larmkategori = 'fel' | 'varning' | 'hinweis';

export interface LarmDef {
  nyckel: string;
  mu: string;
  nr: number;
  kategori: Larmkategori;
  /** Ligger kvar tills "Störung quittieren" även när orsaken försvunnit. */
  sjalvhallande: boolean;
  textSv: string;
  textDe: string;
  orsak?: string;
  atgard?: string;
  /** Reaktion i Weinmanns PLC (FeedOff, InfeedLock …) – information till gränssnittet. */
  reaktion?: string;
}

export interface AktivtLarm {
  def: LarmDef;
  kom: number;
  info?: string;
  /** Orsaken finns kvar (villkor sant). */
  aktiv: boolean;
}

export interface Larmhandelse {
  tid: number;
  nyckel: string;
  typ: 'kom' | 'gick' | 'kvitterad';
  text: string;
  info?: string;
}

export class Larmhanterare {
  private readonly aktivaLarm = new Map<string, AktivtLarm>();
  readonly historik: Larmhandelse[] = [];

  private readonly katalog: Map<string, LarmDef>;

  constructor(katalog: Map<string, LarmDef> = new Map()) {
    this.katalog = katalog;
  }

  definition(nyckel: string): LarmDef {
    let d = this.katalog.get(nyckel);
    if (!d) {
      const [mu, nr] = nyckel.split('/');
      d = {
        nyckel,
        mu: mu ?? 'WBZ',
        nr: Number(nr ?? 0),
        kategori: 'fel',
        sjalvhallande: true,
        textSv: `Larm ${nyckel}`,
        textDe: `Meldung ${nyckel}`,
      };
      this.katalog.set(nyckel, d);
    }
    return d;
  }

  /** Lägg till eller ersätt en definition (egna larm). */
  definiera(d: LarmDef): void {
    this.katalog.set(d.nyckel, d);
  }

  villkor(nyckel: string, aktivt: boolean, nu: number, info?: string): void {
    const finns = this.aktivaLarm.get(nyckel);
    if (aktivt) {
      if (!finns) this.kom(nyckel, nu, info);
      else finns.aktiv = true;
    } else if (finns && finns.aktiv) {
      finns.aktiv = false;
      if (!finns.def.sjalvhallande) this.gick(nyckel, nu);
    }
  }

  utlos(nyckel: string, nu: number, info?: string): void {
    const finns = this.aktivaLarm.get(nyckel);
    if (finns) return;
    this.kom(nyckel, nu, info);
    const l = this.aktivaLarm.get(nyckel)!;
    l.aktiv = false;
    if (!l.def.sjalvhallande) {
      // Puls utan självhållning: syns i historiken men ligger inte kvar.
      this.gick(nyckel, nu);
    }
  }

  /** "Störung quittieren": tar bort självhållande larm vars orsak är borta. */
  kvittera(nu: number): void {
    for (const [k, l] of this.aktivaLarm) {
      if (!l.aktiv) {
        this.aktivaLarm.delete(k);
        this.historik.push({ tid: nu, nyckel: k, typ: 'kvitterad', text: l.def.textSv });
      }
    }
  }

  ar(nyckel: string): boolean {
    return this.aktivaLarm.has(nyckel);
  }

  aktiva(): AktivtLarm[] {
    return [...this.aktivaLarm.values()].sort((a, b) => a.kom - b.kom);
  }

  /** Inget fel-larm ligger (per modul om `mu` anges). */
  allesOk(mu?: string): boolean {
    for (const l of this.aktivaLarm.values()) {
      if (l.def.kategori === 'fel' && (mu === undefined || l.def.mu === mu)) return false;
    }
    return true;
  }

  private kom(nyckel: string, nu: number, info?: string): void {
    const def = this.definition(nyckel);
    this.aktivaLarm.set(nyckel, { def, kom: nu, info, aktiv: true });
    this.historik.push({ tid: nu, nyckel, typ: 'kom', text: def.textSv, info });
    if (this.historik.length > 2000) this.historik.shift();
  }

  private gick(nyckel: string, nu: number): void {
    const l = this.aktivaLarm.get(nyckel);
    if (!l) return;
    this.aktivaLarm.delete(nyckel);
    this.historik.push({ tid: nu, nyckel, typ: 'gick', text: l.def.textSv });
  }
}
