/** STEP-solider → BTL → samma CAM och sekvens som för ett vanligt jobb. */
import { writeBtl } from '../../bvx-generator/server/btl/writer.ts';
import { isRef, parseStep } from '../../bvx-generator/server/step/parser.ts';
import { stepToParts } from '../../bvx-generator/server/step/solidToTimber.ts';
import type { StepFacit } from '../server/step-facit.ts';
import { lasBtl } from './btl.ts';
import type { Bearbetning, Del, Vek3 } from './del.ts';
import { verktyg } from './maskindata.ts';
import { planera } from './plan.ts';
import { processgeometri } from './processer/index.ts';
import { add, ladplan, mul, snittpolygon } from './processer/vektor.ts';
import { valideraFil } from './validera.ts';

export interface StepMoment {
  nyckel: string;
  typ: string;
  verktyg: number | null;
  verktygsnummer?: number[];
  hallare: string;
  text: string;
  spor?: number[];
  kontur: number[];
}

export interface StepDel {
  id: string;
  namn: string;
  langd: number;
  bredd: number;
  hojd: number;
  btlHojd: number;
  btlBredd: number;
  ralangd: number;
  orientering: number;
  moment: StepMoment[];
  fel: string[];
  varningar: string[];
  ofullstandig: boolean;
  facit?: string;
  facitAvvikelse?: string;
}

export type StepSvar =
  | { ok: true; namn: string; btl: string; delar: StepDel[]; varningar: string[]; ofullstandig: boolean;
      referens?: { namn: string; antal: number } }
  | { ok: false; fel: string };

const btlNamn = (text: string) => text.replace(/[\x00-\x1f\x7f"]/g, ' ').trim().slice(0, 120);

function momentKontur(op: Bearbetning | undefined, del: Del): number[] {
  if (!op) return [];
  const pg = processgeometri(op, del);
  if ('fel' in pg) return [];
  const sluten = (p: Vek3[]) => p.flatMap((a, i) => [...a, ...p[(i + 1) % p.length]]);
  return pg.komponenter.flatMap((k) => {
    switch (k.typ) {
      case 'snitt':
        return sluten(snittpolygon(k.plan, [...ladplan(del), ...(k.inom?.plan ?? [])]).hörn);
      case 'ficka':
        return sluten(k.kontur).concat((k.oar ?? []).flatMap(sluten));
      case 'borr':
        return [...k.cyl.start, ...add(k.cyl.start, mul(k.cyl.axel, k.cyl.djup))];
      case 'markering':
        return k.linjer.flatMap((l) => [...l.a, ...l.e]);
    }
  });
}

export function btlFranStep(fil: string, filnamn: string, facit?: StepFacit) {
  if (!/^\s*ISO-10303-21\s*;/i.test(fil) || !/END-ISO-10303-21\s*;\s*$/i.test(fil)) {
    throw new Error('Filen är inte en komplett STEP Part 21-fil.');
  }
  const projekt = btlNamn(filnamn.replace(/\.st(?:ep|p)$/i, '')) || 'STEP-jobb';
  const modell = parseStep(fil);
  const enheter = modell.byType('LENGTH_UNIT');
  const prefix = new Set([null, '.MILLI.', '.CENTI.', '.DECI.', '.KILO.']);
  const skalor = enheter.map((e) => e.records.find((r) => r.type === 'SI_UNIT')?.args);
  if (skalor.some((s) => s?.[1] !== '.METRE.' || !prefix.has(s[0] as string | null)) ||
      new Set(skalor.map((s) => s?.[0])).size > 1) {
    throw new Error('STEP-filen behöver en gemensam metrisk längdenhet. Exportera modellen i millimeter.');
  }
  const importerat = stepToParts(modell, { btl: true });
  const parts = importerat.parts.map((d, i) => ({
    ...d,
    name: btlNamn(d.name) || `Del ${i + 1}`,
  }));
  if (parts.some((d) => ![d.length, d.width, d.height].every((x) => Number.isFinite(x) && x > 0))) {
    throw new Error('Minst en solid saknar giltiga balkmått.');
  }
  const omvandlad = writeBtl({ operator: '', deliveryDate: '', parts }, { projectName: projekt, extraProcesses: importerat.extraProcesses });
  let btl = omvandlad.text;
  if (facit) {
    const konverterade = btl.split(/(?=^\[PART\]\r?$)/m).slice(1);
    const anvanda = new Set<string>();
    const block = importerat.parts.map((d, i) => {
      const referens = facit.delar.get(d.name);
      if (!referens) return konverterade[i];
      if (anvanda.has(d.name)) throw new Error(`Delen ${d.name} är tvetydig i STEP-filen.`);
      anvanda.add(d.name);
      return referens.block.replace(/^SINGLEMEMBERNUMBER:.*$/m, `SINGLEMEMBERNUMBER: ${i + 1}`);
    });
    if (anvanda.size !== facit.delar.size) throw new Error('Delarna i STEP-filen stämmer inte med den verifierade BTL-kopplingen.');
    btl = [facit.huvud, ...block].map((s) => s.trimEnd()).join('\r\n') + '\r\n';
  }
  const delVarningar = [...importerat.warnings, ...omvandlad.warnings];
  const stepNamn = importerat.parts.map((d) => d.name);
  const prefixPerDel = stepNamn.map((namn) => `${namn}: `);
  const varningar = delVarningar.filter((v) => !prefixPerDel.some((p) => v.startsWith(p)));
  if (!enheter.length) varningar.push('STEP-filen saknar längdenhet. Måtten tolkas som millimeter.');
  const forekomster = modell.byType('NEXT_ASSEMBLY_USAGE_OCCURRENCE').map((e) => e.args[4]).filter(isRef);
  if (new Set(forekomster.map((e) => e.ref)).size < forekomster.length) {
    varningar.push('Sammanställningen återanvänder komponenter. Kontrollera antalet delar mot CAD-modellen.');
  }
  const delar = parts.map((d, i) => ({
    namn: d.name,
    referens: facit?.delar.get(stepNamn[i]),
    varningar: delVarningar.filter((v) => v.startsWith(prefixPerDel[i])).map((v) => v.slice(prefixPerDel[i].length)),
  }));
  return { projekt, btl, delar, varningar };
}

export function planeraStep(fil: string, filnamn: string, facit?: StepFacit): Extract<StepSvar, { ok: true }> {
  const underlag = btlFranStep(fil, filnamn, facit);
  const jobb = valideraFil(lasBtl(underlag.btl));
  const varningar = [...jobb.validering.fil, ...underlag.varningar];
  let ofullstandig = varningar.length > 0;
  const delar = jobb.delar.map((del, i): StepDel => {
    const { namn, referens, varningar: stepVarningar } = underlag.delar[i];
    const plan = planera(del, { visaBanor: true });
    const kontroll = jobb.validering.delar[i];
    const fel = [...new Set([...kontroll.fel, ...plan.fel])];
    const notiser = [...new Set([...kontroll.varningar, ...plan.varningar])];
    const geometriVarningar = referens ? (referens.varning ? [referens.varning] : []) : stepVarningar;
    const ops = new Map(del.bearbetningar.filter((b) => b.utfor).map((b) => [b.id, b]));
    const moment = plan.bearbetningar.map((b): StepMoment => {
      const v = verktyg(b.verktyg);
      const typ = v.enhet === 'sag' ? 'Sågning'
        : v.enhet === 'markare' ? 'Märkning'
          : v.typ === 56 || v.typ === 62 ? 'Borrning' : 'Fräsning';
      const kontur = momentKontur(ops.get(b.id), del);
      ops.delete(b.id);
      return { nyckel: b.nyckel, typ, verktyg: b.verktyg, verktygsnummer: b.verktygsnummer, hallare: b.hallare, text: b.text, spor: b.spor, kontur };
    });
    for (const b of ops.values()) {
      moment.push({ nyckel: b.nyckel, typ: b.namn || 'Bearbetning', verktyg: null, hallare: '',
        text: kontroll.ejStodda[b.id] ?? 'Momentet saknas i den valda körplanen.', kontur: momentKontur(b, del) });
    }
    const delplan = ops.size > 0 || (!referens && geometriVarningar.length > 0) || Object.keys(kontroll.ejStodda).length > 0 ||
      notiser.some((v) => /OFULLSTÄNDIG|hoppas över/i.test(v));
    if (delplan || fel.length || referens?.varning) ofullstandig = true;
    return {
      id: del.id, namn, langd: del.langd, bredd: del.bredd, hojd: del.hojd,
      btlHojd: del.btlHojd, btlBredd: del.btlBredd,
      ralangd: plan.ralangd, orientering: plan.orientering, moment, fel,
      varningar: [...geometriVarningar, ...notiser], ofullstandig: delplan,
      facit: referens?.namn, facitAvvikelse: referens?.varning,
    };
  });
  return { ok: true, namn: `${underlag.projekt} (STEP).btl`, btl: underlag.btl, delar, varningar, ofullstandig,
    referens: facit && { namn: facit.namn, antal: facit.delar.size } };
}
