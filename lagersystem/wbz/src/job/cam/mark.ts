/**
 * Markeringsenheten 151 (BE1, Y1/Z1): den 3-sidiga kulspetsmarkeraren med pennorna 31 ovanifrån, 32 framifrån och
 * 34 bakifrån (33 underifrån finns inte, tools.xml PlaceNumber −1). t5Mpl_3 → t5Mpl_case_0/90/270_3.
 *
 *  - Ovanifrån (t5Mpl_case_0_3): G00 X Y Z = yta + DIST_Z med M301 (enheten ned), M302 (Unterstützung), G01 Z till
 *    ytan − 3 mm (N0036 "KP[4] − 3"), G01 längs linjen, M300 (enheten upp).
 *  - Framifrån/bakifrån (t5Mpl_case_270_3/90_3): sågens vektoraggregat till A = 0 (t5Mpl_case_270_V2_3 N0062–N0063,
 *    kanal 2), G00 X Y = sidan ± 10 Z M301, M302, M309 (Zusatzhub), G00 Y till sidan, G01 längs linjen, G00 Y bort, M300.
 *  - Weinmann ritar sneda linjer bara när markeraren har C-sväng (V.DB.TOOL[35] ≠ 0, t5Mpl_3 N0106–N0132), vilket
 *    31–34 inte har; kulspetsen är riktningsoberoende och här ritas alla raka linjer [T: avsteg från Weinmann].
 *  - Texten (KN) går till skrivaren, som inte finns (02 §10): den skrivs inte.
 */

import type { Del, Vek3 } from '../del.ts';
import { maskinsida } from '../del.ts';
import type { CamResultat, Komponent } from '../komponent.ts';
import { add, mul } from '../processer/vektor.ts';
import { param } from '../../model/parametrar.ts';
import { fmt } from '../instr.ts';
import { verktyg } from '../maskindata.ts';
import { delTillProgram, markareAxlar, pennriktning } from './kinematik.ts';
import { Banbyggare, kontrolleraLage } from './bygg.ts';
import type { Bana } from './banor.ts';

const SIDA_FRI = 10; // t5Mpl_case_270_3 N0059/N0061 "Y = P1381 ± 10"
const TRYCK_OVAN = 3; // t5Mpl_case_0_3 N0036 "KP[4] − 3"

export function markera(k: Extract<Komponent, { typ: 'markering' }>, del: Del, text: string): CamResultat<Bana> {
  const ms = maskinsida(k.sida, del.orientering);
  const nr = ms === 'upp' ? 31 : ms === 'fram' ? 32 : ms === 'bak' ? 34 : 33;
  const v = verktyg(nr);
  if (!v.aktiv || v.plats < 0) return { ok: false, orsak: `${text}: sidan ${k.sida} ligger ${ms === 'under' ? 'under' : ms} – markeraren ${nr} (${v.text}) finns inte (tools.xml PlaceNumber −1)` };
  if (k.linjer.length === 0) return { ok: false, orsak: `${text}: inga märklinjer` };
  const axel = pennriktning(v);
  const ovan = nr === 31;
  const tryck = ovan ? TRYCK_OVAN : 0;
  const fri = ovan ? param('ANFAHR_Z') : SIDA_FRI;
  const f = Math.min(v.maxMatning, 20);
  const nere = { X_151_Einheit_ist_nicht_oben: 1, X_151_IN_Markierer_Zusatzhub_oben: ovan ? 1 : 0 };
  const b = new Banbyggare();
  if (!ovan) b.ins({ typ: 'vektor', a: 0, kanal: 2, kalla: 't5Mpl_case_270_V2_3 N0062–N0063 → t5SgVEKTOR_3', text: 'Sågklingan liggande (A = 0) så att sidomarkeraren går fri' });
  for (const l of k.linjer) {
    const a = add(delTillProgram(l.a, del), mul(axel, tryck));
    const e = add(delTillProgram(l.e, del), mul(axel, tryck));
    const aFri: Vek3 = add(a, mul(axel, -(fri + tryck)));
    const eFri: Vek3 = add(e, mul(axel, -(fri + tryck)));
    const m = [aFri, a, e, eFri].map((p) => markareAxlar(v, { spets: p }));
    for (const x of m) {
      const fel = kontrolleraLage(x.ax, nere);
      if (fel) return { ok: false, orsak: `${text}: markerare ${nr}, ${fel}` };
    }
    if (ovan) {
      b.g0({ Y1: m[0].ax.Y1, Z1: m[0].ax.Z1 }, m[0].xrRef, 't5Mpl_case_0_3 N0107–N0109', 'G00 X Y Z=yta+V.P.DIST_Z M301 (markeraren ned)', [301]);
      b.ins({ typ: 'M', m: [302], kalla: 't5Mpl_case_0_3 N0117', text: 'Unterstützung ein' });
      b.g1({ Z1: m[1].ax.Z1 }, undefined, f, 't5Mpl_case_0_3 N0124', 'G01 Z till ytan − 3 mm');
      b.g1({ Y1: m[2].ax.Y1, Z1: m[2].ax.Z1 }, m[2].xrRef, f, 't5Mpl_case_0_3 N0125 / _V2_3 N0085', 'G01 längs märklinjen');
      b.g0({ Z1: m[3].ax.Z1 }, undefined, 't5Mpl_case_0_V2_3 N0086', 'G00 Z till överfartshöjden');
    } else {
      b.g0({ Y1: m[0].ax.Y1, Z1: m[0].ax.Z1 }, m[0].xrRef, 't5Mpl_case_270_3 N0047/N0059', `G00 X Y=sidan ${nr === 32 ? '+' : '−'} 10 Z M301 (markeraren ned)`, [301]);
      b.ins({ typ: 'M', m: [302], kalla: 't5Mpl_case_0_3 N0117', text: 'Unterstützung ein' });
      b.ins({ typ: 'M', m: [309], kalla: 't5Mpl_case_270_3 N0057', text: 'Markierer Zusatzhub ein (3-sidig kulspets)' });
      b.g1({ Y1: m[1].ax.Y1 }, undefined, f, 't5Mpl_case_270_3 N0056', 'G01 Y till sidan');
      b.g1({ Y1: m[2].ax.Y1, Z1: m[2].ax.Z1 }, m[2].xrRef, f, 't5Mpl_case_270_V2_3 N0076', 'G01 X Z längs märklinjen');
      b.g0({ Y1: m[3].ax.Y1 }, undefined, 't5Mpl_case_270_V2_3 N0077', 'G00 Y bort från sidan');
    }
    b.ins({ typ: 'M', m: [300], kalla: 't5Mpl_3 / 02 §10', text: 'Markeraren upp (M300 Grundstellung, även Zusatzhub)' });
  }
  b.g0({ Z1: param('GEO_SAKER_Z1') }, undefined, 't5Parameter_3 N0164', 'Z1 upp');
  const txt = k.text ? `; texten "${k.text.innehall}" skrivs inte (ingen skrivare, 02 §10)` : '';
  return { ok: true, banor: [b.bana(v, 'markare', `${text}: ${k.linjer.length} linje(r), markerare ${nr} (${ms})${txt} – längd ${fmt(k.linjer.reduce((s, l) => s + Math.hypot(l.e[0] - l.a[0], l.e[1] - l.a[1], l.e[2] - l.a[2]), 0))} mm`)] };
}
