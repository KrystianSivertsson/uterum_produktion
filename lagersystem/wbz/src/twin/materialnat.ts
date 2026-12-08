/**
 * Materialet som finns kvar i en balkbit, som triangelnät för 3D-vyn (WBZ 2.0, src/hmi/v2/).
 *
 * Biten är lådan [0, L] × [0, B] × [0, H] i balkens ram (x från bitens framände, y från nollkanten, z från bädden,
 * svep.ts) skuren av bitens sågade plan (Balkregister.plan) och av verktygens svep (Balkregister.svepIBalkensRam).
 *
 *  - Ett rutnät (cellmitter) markeras: utanför planen = borta, inne i ett svep (iSegment, exakt per segment) = borta.
 *  - Skivor i x där svepen tagit material ("aktiva", vidgade två celler) nätas med naiva "surface nets" (en hörnpunkt
 *    per dualkub, inga T-korsningar). Hörn nära ett plan (bitens sågade plan och lådans sidor) dras ut på planet, så
 *    att sågsnitt och ytor blir plana i stället för trappor.
 *  - Övriga skivor i x är konvexa kroppar (lådan ∩ planen) och ritas exakt med få trianglar. Fogen mellan en exakt
 *    skiva och en nätad ligger på en cellgräns, där nätets hörn hamnar exakt (mittpunkten mellan två cellmitter).
 *
 * Normalerna pekar ut ur materialet (moturs sett utifrån, högerhänt ram). Vyn ritar platt skuggning.
 */

import type { Vek3 } from '../job/del.ts';
import type { Plan } from '../job/komponent.ts';
import { add, antalPoser, iSegment, lada, minstaMatt, mul, norm, pose, sub, unit, type Kropp, type Svep } from './svep.ts';

export interface MaterialNat {
  /** Hörn (x, y, z) i balkens ram, mm. */
  pos: Float32Array;
  /** Trianglar (index i pos / 3). */
  idx: Uint32Array;
  /** Cellstorleken (mm) i x, y, z. */
  h: [number, number, number];
  /** Celler som svepen tog bort (inom planen). */
  borta: number;
  ms: number;
}

const dot = (a: Vek3, b: Vek3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function materialNat(L: number, B: number, H: number, svep: Svep[], plan: Plan[], maxCeller = 4_000_000): MaterialNat {
  const t0 = performance.now();
  const h0 = Math.min(12, Math.max(0.8, Math.cbrt((L * B * H) / maxCeller)));
  const nx = Math.max(1, Math.round(L / h0));
  const ny = Math.max(1, Math.round(B / h0));
  const nz = Math.max(1, Math.round(H / h0));
  const hx = L / nx;
  const hy = B / ny;
  const hz = H / nz;
  const nyz = ny * nz;
  const plan2 = plan.map((p) => ({ R: p.R, N: unit(p.N) }));

  // ── Rutnätet: 0 = borta (utanför planen), 1 = material, 2 = borttaget av ett svep ──
  const cell = new Uint8Array(nx * nyz);
  if (!plan2.length) cell.fill(1);
  else {
    const q: Vek3 = [0, 0, 0];
    for (let i = 0; i < nx; i++) {
      q[0] = (i + 0.5) * hx;
      for (let j = 0; j < ny; j++) {
        q[1] = (j + 0.5) * hy;
        for (let k = 0; k < nz; k++) {
          q[2] = (k + 0.5) * hz;
          let inne = 1;
          for (const p of plan2) {
            if (p.N[0] * (q[0] - p.R[0]) + p.N[1] * (q[1] - p.R[1]) + p.N[2] * (q[2] - p.R[2]) > 0) {
              inne = 0;
              break;
            }
          }
          cell[i * nyz + j * nz + k] = inne;
        }
      }
    }
  }

  let borta = 0;
  const segment = (k: Kropp, p1: Vek3): void => {
    const [l0, h0_] = lada(k);
    const [l1, h1] = lada({ ...k, p: p1 });
    const i0 = Math.max(0, Math.floor(Math.min(l0[0], l1[0]) / hx - 0.5));
    const i1 = Math.min(nx - 1, Math.ceil(Math.max(h0_[0], h1[0]) / hx - 0.5));
    const j0 = Math.max(0, Math.floor(Math.min(l0[1], l1[1]) / hy - 0.5));
    const j1 = Math.min(ny - 1, Math.ceil(Math.max(h0_[1], h1[1]) / hy - 0.5));
    const k0 = Math.max(0, Math.floor(Math.min(l0[2], l1[2]) / hz - 0.5));
    const k1 = Math.min(nz - 1, Math.ceil(Math.max(h0_[2], h1[2]) / hz - 0.5));
    if (i0 > i1 || j0 > j1 || k0 > k1) return;
    const q: Vek3 = [0, 0, 0];
    for (let i = i0; i <= i1; i++) {
      q[0] = (i + 0.5) * hx;
      for (let j = j0; j <= j1; j++) {
        q[1] = (j + 0.5) * hy;
        const bas = i * nyz + j * nz;
        for (let kk = k0; kk <= k1; kk++) {
          if (cell[bas + kk] !== 1) continue;
          q[2] = (kk + 0.5) * hz;
          if (iSegment(q, k, p1)) {
            cell[bas + kk] = 2;
            borta++;
          }
        }
      }
    }
  };
  const hMin = Math.min(hx, hy, hz);
  for (const s of svep) {
    const n = antalPoser(s);
    if (n === 0 || s.form.typ === 'penna') continue;
    if (s.hi[0] < 0 || s.lo[0] > L || s.hi[1] < 0 || s.lo[1] > B || s.hi[2] < 0 || s.lo[2] > H) continue;
    if (n === 1) {
      const k = pose(s, 0);
      segment(k, k.p);
      continue;
    }
    const ytter = s.form.typ === 'skiva' ? s.form.radie : s.form.langd;
    const steg = Math.max(0.05, Math.min(hMin, minstaMatt(s.form)) / 2);
    for (let i = 0; i + 1 < n; i++) {
      const a = pose(s, i);
      const b = pose(s, i + 1);
      const vrid = norm(sub(b.a, a.a)) * ytter;
      if (vrid < steg) {
        segment(a, b.p);
        continue;
      }
      const m = Math.min(400, Math.ceil(vrid / steg));
      for (let j = 0; j < m; j++) {
        const u0 = j / m;
        const u1 = (j + 1) / m;
        const ax = unit(add(mul(a.a, 1 - (u0 + u1) / 2), mul(b.a, (u0 + u1) / 2)));
        segment({ form: s.form, p: add(mul(a.p, 1 - u0), mul(b.p, u0)), a: ax }, add(mul(a.p, 1 - u1), mul(b.p, u1)));
      }
    }
  }

  // ── Aktiva skivor (svepen tog material) ──
  const aktiv = new Uint8Array(nx);
  if (borta > 0) {
    const rad = new Uint8Array(nx);
    for (let i = 0; i < nx; i++) {
      const bas = i * nyz;
      for (let c = 0; c < nyz; c++)
        if (cell[bas + c] === 2) {
          rad[i] = 1;
          break;
        }
    }
    for (let i = 0; i < nx; i++) if (rad[i]) for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < nx) aktiv[i + d] = 1;
  }

  const pos: number[] = [];
  const idx: number[] = [];

  // ── Exakta skivor: lådan [xa, xb] ∩ planen ──
  const kropp = (ia: number, ib: number): void => {
    const xa = ia * hx;
    const xb = ib * hx;
    const fogFore = ia > 0 && aktiv[ia - 1] === 1;
    const fogEfter = ib < nx && aktiv[ib] === 1;
    type Yta = { p: Vek3[]; fog: boolean };
    let ytor: Yta[] = [
      { p: [[xa, 0, 0], [xa, 0, H], [xa, B, H], [xa, B, 0]], fog: fogFore },
      { p: [[xb, 0, 0], [xb, B, 0], [xb, B, H], [xb, 0, H]], fog: fogEfter },
      { p: [[xa, 0, 0], [xb, 0, 0], [xb, 0, H], [xa, 0, H]], fog: false },
      { p: [[xa, B, 0], [xa, B, H], [xb, B, H], [xb, B, 0]], fog: false },
      { p: [[xa, 0, 0], [xa, B, 0], [xb, B, 0], [xb, 0, 0]], fog: false },
      { p: [[xa, 0, H], [xb, 0, H], [xb, B, H], [xa, B, H]], fog: false },
    ];
    for (const pl of plan2) {
      const ny_: Yta[] = [];
      const pa: Vek3[] = [];
      for (const y of ytor) {
        const ut: Vek3[] = [];
        const d = y.p.map((q) => dot(pl.N, sub(q, pl.R)));
        for (let i = 0; i < y.p.length; i++) {
          const j = (i + 1) % y.p.length;
          if (d[i] <= 1e-9) ut.push(y.p[i]);
          if (Math.abs(d[i]) <= 1e-9) pa.push(y.p[i]);
          if ((d[i] < -1e-9 && d[j] > 1e-9) || (d[i] > 1e-9 && d[j] < -1e-9)) {
            const t = d[i] / (d[i] - d[j]);
            const q = add(y.p[i], mul(sub(y.p[j], y.p[i]), t));
            ut.push(q);
            pa.push(q);
          }
        }
        if (ut.length >= 3) ny_.push({ p: ut, fog: y.fog });
      }
      // Locket i planet: punkterna i ordning moturs kring N.
      const unika: Vek3[] = [];
      for (const q of pa) if (!unika.some((r) => Math.abs(r[0] - q[0]) + Math.abs(r[1] - q[1]) + Math.abs(r[2] - q[2]) < 1e-6)) unika.push(q);
      if (unika.length >= 3) {
        const c: Vek3 = [0, 0, 0];
        for (const q of unika) for (let i = 0; i < 3; i++) c[i] += q[i] / unika.length;
        const e1 = unit(Math.abs(pl.N[0]) < 0.9 ? [0, -pl.N[2], pl.N[1]] : [-pl.N[1], pl.N[0], 0]);
        const e2: Vek3 = [pl.N[1] * e1[2] - pl.N[2] * e1[1], pl.N[2] * e1[0] - pl.N[0] * e1[2], pl.N[0] * e1[1] - pl.N[1] * e1[0]];
        unika.sort((a, b) => Math.atan2(dot(sub(a, c), e2), dot(sub(a, c), e1)) - Math.atan2(dot(sub(b, c), e2), dot(sub(b, c), e1)));
        ny_.push({ p: unika, fog: false });
      }
      ytor = ny_;
    }
    for (const y of ytor) {
      if (y.fog || y.p.length < 3) continue;
      const b0 = pos.length / 3;
      for (const q of y.p) pos.push(q[0], q[1], q[2]);
      for (let i = 1; i + 1 < y.p.length; i++) idx.push(b0, b0 + i, b0 + i + 1);
    }
  };

  // ── Nätade skivor: naiva surface nets över cellerna ia − 1 … ib (en kantcell åt var håll) ──
  const S = (i: number, j: number, k: number): number => (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz ? 0 : cell[i * nyz + j * nz + k] === 1 ? 1 : 0);
  const ladplan: Plan[] = [
    { R: [0, 0, 0], N: [-1, 0, 0] },
    { R: [L, 0, 0], N: [1, 0, 0] },
    { R: [0, 0, 0], N: [0, -1, 0] },
    { R: [0, B, 0], N: [0, 1, 0] },
    { R: [0, 0, 0], N: [0, 0, -1] },
    { R: [0, 0, H], N: [0, 0, 1] },
  ];
  const snapplan: { R: Vek3; N: Vek3; t: number }[] = [...ladplan, ...plan2].map((p) => ({ ...p, t: 0.55 * (Math.abs(p.N[0]) * hx + Math.abs(p.N[1]) * hy + Math.abs(p.N[2]) * hz) }));

  const nat = (ia: number, ib: number): void => {
    // Dualkuber ci ∈ [ia − 1, ib − 1], cj ∈ [−1, ny − 1], ck ∈ [−1, nz − 1].
    const nci = ib - ia + 1;
    const ncj = ny + 1;
    const nck = nz + 1;
    const hornId = new Int32Array(nci * ncj * nck).fill(-1);
    const cx = (i: number) => (i + 0.5) * hx;
    const cy = (j: number) => (j + 0.5) * hy;
    const cz = (k: number) => (k + 0.5) * hz;
    const horn = (ci: number, cj: number, ck: number): number => {
      const nyckel = ((ci - ia + 1) * ncj + (cj + 1)) * nck + (ck + 1);
      const v = hornId[nyckel];
      if (v >= 0) return v;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let n = 0;
      // x-kanter
      for (let a = 0; a < 2; a++)
        for (let b = 0; b < 2; b++) {
          if (S(ci, cj + a, ck + b) !== S(ci + 1, cj + a, ck + b)) {
            sx += (ci + 1) * hx;
            sy += cy(cj + a);
            sz += cz(ck + b);
            n++;
          }
          if (S(ci + a, cj, ck + b) !== S(ci + a, cj + 1, ck + b)) {
            sx += cx(ci + a);
            sy += (cj + 1) * hy;
            sz += cz(ck + b);
            n++;
          }
          if (S(ci + a, cj + b, ck) !== S(ci + a, cj + b, ck + 1)) {
            sx += cx(ci + a);
            sy += cy(cj + b);
            sz += (ck + 1) * hz;
            n++;
          }
        }
      const q: Vek3 = n ? [sx / n, sy / n, sz / n] : [(ci + 1) * hx, (cj + 1) * hy, (ck + 1) * hz];
      // Dra ut hörnet på närliggande plan (alternerande projektion konvergerar mot skärningen).
      for (let varv = 0; varv < 3; varv++) {
        let flyttad = false;
        for (const p of snapplan) {
          const d = p.N[0] * (q[0] - p.R[0]) + p.N[1] * (q[1] - p.R[1]) + p.N[2] * (q[2] - p.R[2]);
          if (Math.abs(d) < p.t && Math.abs(d) > 1e-7) {
            q[0] -= p.N[0] * d;
            q[1] -= p.N[1] * d;
            q[2] -= p.N[2] * d;
            flyttad = true;
          }
        }
        if (!flyttad) break;
      }
      const id = pos.length / 3;
      pos.push(q[0], q[1], q[2]);
      hornId[nyckel] = id;
      return id;
    };
    const quad = (a: number, b: number, c: number, d: number, vand: boolean): void => {
      if (vand) idx.push(a, d, c, a, c, b);
      else idx.push(a, b, c, a, c, d);
    };
    for (let i = ia - 1; i <= ib; i++)
      for (let j = -1; j <= ny; j++)
        for (let k = -1; k <= nz; k++) {
          const s0 = S(i, j, k);
          // x-kant (i,j,k)–(i+1,j,k): kuberna (i, j−1..j, k−1..k)
          if (i <= ib - 1 && j >= 0 && j < ny && k >= 0 && k < nz) {
            const s1 = S(i + 1, j, k);
            if (s0 !== s1) quad(horn(i, j - 1, k - 1), horn(i, j, k - 1), horn(i, j, k), horn(i, j - 1, k), s1 === 1);
          }
          if (i < ia || i > ib - 1) continue;
          // y-kant (i,j,k)–(i,j+1,k): kuberna (i−1..i, j, k−1..k)
          if (j <= ny - 1 && k >= 0 && k < nz) {
            const s1 = S(i, j + 1, k);
            if (s0 !== s1) quad(horn(i - 1, j, k - 1), horn(i - 1, j, k), horn(i, j, k), horn(i, j, k - 1), s1 === 1);
          }
          // z-kant (i,j,k)–(i,j,k+1): kuberna (i−1..i, j−1..j, k)
          if (k <= nz - 1 && j >= 0 && j < ny) {
            const s1 = S(i, j, k + 1);
            if (s0 !== s1) quad(horn(i - 1, j - 1, k), horn(i, j - 1, k), horn(i, j, k), horn(i - 1, j, k), s1 === 1);
          }
        }
  };

  // ── Skivorna i ordning ──
  let i = 0;
  while (i < nx) {
    const a = aktiv[i];
    let j = i;
    while (j < nx && aktiv[j] === a) j++;
    if (a) nat(i, j);
    else kropp(i, j);
    i = j;
  }

  return { pos: new Float32Array(pos), idx: new Uint32Array(idx), h: [hx, hy, hz], borta, ms: Math.round(performance.now() - t0) };
}
