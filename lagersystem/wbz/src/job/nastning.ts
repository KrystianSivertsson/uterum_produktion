/**
 * Nästning: delar + tillgängliga råämneslängder → råämnen med delarna i körordning, och vad som blir över.
 * Ersätter WuPWorks nästning i Rohteil (07 §3.5 RT … ENDRT, §3.8; 06 §3.5):
 *
 *   - Första delen börjar vid anskärningen, nästa en kerf efter föregående del (07 §3.8: "två delar à 300 i
 *     RT 1440 med x = 5 och 310.4 (kerf 5.4)"; WuPWorks.ini [WBZ] RohteilAnschnitt=5).
 *   - Delarna tas ur samma råämne efter varandra utan ny inmatning; X1 håller resten. Varje del utom den sista
 *     måste därför ha så mycket rest bakom sig att X1 får hålla genom hela delen (MinRestlaengeNachSaegen=700
 *     bakom slutkapet, MinRestlaengeNachBearbeitung=1400 bakom övriga bearbetningar) – samma regel som
 *     planeraren (plan.ts x1Klarar). Den sista delen får lämnas över till X2.
 *   - Ett råämne har ett tvärsnitt och en orientering. En del som vänds mitt i jobbet läggs sist
 *     (MaxAnzahlUmkantenRohteil=1).
 *   - Lagret (RohteilLager.csv, 06 §3.5: 13490, 12570, 5153, 4561, 3970) har längderna i obegränsat antal [T].
 *     Råämnet fylls med störst del först (first fit decreasing) i längsta längden, och den kortaste
 *     lagerlängd som rymmer samma delar väljs sedan [T: WuPWorks VerschachtelungsModus=6 är inte kartlagt].
 *   - Utan lagerlängder får varje styck ett eget råämne med den kortaste längd planeraren godtar (som fas 1).
 */

import { definieraParameter, param } from '../model/parametrar.ts';
import type { Del } from './del.ts';
import type { PlanDel } from './plan.ts';
import { vandningFor } from './validera.ts';
import { amnenFor, arKilparSnitt } from './kilpar.ts';

definieraParameter({
  namn: 'KORT_DEL_SIST',
  varde: 700,
  enhet: 'mm',
  kalla: '09 §8 (korpus 4490 delar): en del < ~700 mm ligger sist i råämnet bara med rest ≥ MinRestlaengeNachSaegen (700)',
  text: 'En kortare del läggs aldrig sist i ett råämne utan sin rest bakom sig',
});
definieraParameter({
  namn: 'MAX_RAMNESLANGD',
  varde: 14800,
  enhet: 'mm',
  kalla: 'WuPWorks.ini [WBZ] MaxRohteillaenge=14800 (06 §3.5)',
  text: 'Längsta råämne',
});

export interface Ramne {
  nr: number;
  /** Råämnets längd: vald lagerlängd, eller undefined = planeraren antar kortaste möjliga. */
  langd?: number;
  /** BTL HEIGHT × WIDTH och orientering (samma för alla delar i råämnet). */
  btlHojd: number;
  btlBredd: number;
  orientering: number;
  /** Delarna i körordning med var de ligger (offset = råämneskoordinat för delens x = 0). */
  delar: (PlanDel & { styck: number })[];
  /** Förbrukad längd KP[19] (t5Rt_3 lx_n) = sista delens offset + längd + kerf. */
  forbrukad: number;
  /** Rest efter sista delen (råämnets längd − förbrukad), undefined utan lagerlängd. */
  rest?: number;
}

export interface Nastning {
  ramnen: Ramne[];
  /** Styck som inte ryms i något råämne. */
  ejPlacerade: { del: Del; styck: number; orsak: string }[];
}

/**
 * Minsta rest bakom delen (efter dess slutkap och kerf) för att X1 ska få hålla balken genom hela delen
 * (06 §3.5; plan.ts x1Klarar): bakom kap MIN_REST_SAGNING, bakom övriga bearbetningar MIN_REST_BEARBETNING,
 * räknat från bearbetningens bakre ände (xMax).
 */
export function restBehov(del: Del): number {
  const kerf = param('SAG_KERF');
  const L = del.langd;
  let behov = param('MIN_REST_SAGNING');
  for (const b of del.bearbetningar) {
    if (!b.utfor) continue;
    const bakom = L - Math.min(L, b.xMax);
    if (b.typ === 'kap' || arKilparSnitt(b)) {
      if (b.grupp === 1 || arKilparSnitt(b)) behov = Math.max(behov, param('MIN_REST_SAGNING') - bakom);
    } else behov = Math.max(behov, param('MIN_REST_BEARBETNING') - kerf - bakom);
  }
  return behov;
}

interface Styck {
  del: Del;
  styck: number;
  behov: number;
  sist: boolean;
}

/** Lägg delarna i råämnen. `lager` = tillgängliga råämneslängder (mm); tomt/utelämnat = ett råämne per styck. */
export function nasta(delar: Del[], lager: number[] = []): Nastning {
  const ansk = param('ANSKARNING');
  const kerf = param('SAG_KERF');
  const langder = [...new Set(lager.filter((l) => l > 0 && l <= param('MAX_RAMNESLANGD')))].sort((a, b) => a - b);
  const ramnen: Ramne[] = [];
  const ejPlacerade: Nastning['ejPlacerade'] = [];

  // Grupper: samma tvärsnitt (BTL), orientering och material.
  const grupper = new Map<string, Styck[]>();
  for (const del of delar) {
    const nyckel = `${del.btlHojd}×${del.btlBredd}|${del.orientering}|${del.material}`;
    const g = grupper.get(nyckel) ?? [];
    // Kilpar (kilpar.ts): två kilar per ämne, alltså ett styck per två kilar.
    for (let i = 1; i <= amnenFor(del); i++) g.push({ del, styck: i, behov: restBehov(del), sist: vandningFor(del) !== undefined });
    grupper.set(nyckel, g);
  }

  const nytt = (forsta: Styck): Ramne => ({
    nr: ramnen.length + 1,
    btlHojd: forsta.del.btlHojd,
    btlBredd: forsta.del.btlBredd,
    orientering: forsta.del.orientering,
    delar: [],
    forbrukad: ansk,
  });
  const slut = (r: Ramne): number => {
    const s = r.delar[r.delar.length - 1];
    return s ? s.offset + s.del.langd + kerf : ansk;
  };

  for (const g of grupper.values()) {
    if (!langder.length) {
      // Ett råämne per styck, längden antas av planeraren (plan.ts minstaRa).
      for (const s of g) {
        const r = nytt(s);
        r.delar.push({ del: s.del, offset: ansk, styck: s.styck });
        r.forbrukad = slut(r);
        ramnen.push(r);
      }
      continue;
    }
    const langst = langder[langder.length - 1];
    const kvar = [...g].sort((a, b) => b.del.langd - a.del.langd || Number(a.sist) - Number(b.sist));
    while (kvar.length) {
      const r = nytt(kvar[0]);
      const behov: number[] = [];
      const lagda: Styck[] = [];
      // Fyll med största styck först. Ett styck som läggs efter ett annat gör det föregående till "inte sist":
      // det föregående måste då ha sin rest bakom sig i råämnet.
      for (let i = 0; i < kvar.length; ) {
        const s = kvar[i];
        const sistaNu = r.delar[r.delar.length - 1];
        const offset = slut(r);
        const ryms = offset + s.del.langd + kerf <= langst;
        const foregaendeOk = !sistaNu || (behov[behov.length - 1] !== undefined && langst - offset >= behov[behov.length - 1] && !vandningFor(sistaNu.del));
        if (ryms && foregaendeOk) {
          r.delar.push({ del: s.del, offset, styck: s.styck });
          behov.push(s.behov);
          lagda.push(s);
          kvar.splice(i, 1);
          if (s.sist) break;
        } else i++;
      }
      // En kort del läggs aldrig sist utan sin rest (09 §8): den tas ur råämnet och läggs i ett annat.
      while (r.delar.length > 1) {
        const n = r.delar.length - 1;
        const sista = r.delar[n];
        const rest = langst - (sista.offset + sista.del.langd + kerf);
        if (sista.del.langd >= param('KORT_DEL_SIST') || rest >= behov[n]) break;
        r.delar.pop();
        behov.pop();
        kvar.push(lagda.pop()!);
        kvar.sort((a, b) => b.del.langd - a.del.langd || Number(a.sist) - Number(b.sist));
      }
      if (!r.delar.length) {
        const s = kvar.shift()!;
        ejPlacerade.push({ del: s.del, styck: s.styck, orsak: `${s.del.langd} mm + anskärning och kerf ryms inte i längsta råämnet ${langst} mm` });
        continue;
      }
      r.forbrukad = slut(r);
      // Kortaste lagerlängd där varje del utom den sista har sin rest bakom sig, helst även den sista (X1 håller
      // då vid slutkapet); annars den kortaste som rymmer delarna med de andras rest.
      const krav = r.delar.map((d, i) => d.offset + d.del.langd + kerf + behov[i]);
      const maste = Math.max(r.forbrukad, ...krav.slice(0, -1));
      const onskat = Math.max(maste, krav[krav.length - 1]);
      r.langd = langder.find((l) => l >= onskat) ?? langder.find((l) => l >= maste) ?? langst;
      r.rest = r.langd - r.forbrukad;
      ramnen.push(r);
    }
  }
  ramnen.forEach((r, i) => (r.nr = i + 1));
  return { ramnen, ejPlacerade };
}

/** Råämnet utan de första `klara` delarna (efter fel: resten tas ur ett nytt råämne med samma längd). */
export function aterstaende(r: Ramne, klara: number): Ramne | null {
  const kvar = r.delar.slice(klara);
  if (!kvar.length) return null;
  const ansk = param('ANSKARNING');
  const forskjut = kvar[0].offset - ansk;
  const delar = kvar.map((d) => ({ ...d, offset: d.offset - forskjut }));
  return { ...r, delar, forbrukad: r.forbrukad - forskjut, rest: r.langd !== undefined ? r.langd - (r.forbrukad - forskjut) : undefined };
}
