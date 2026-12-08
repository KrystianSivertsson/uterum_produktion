/**
 * Teckenkodning och radslut för MPR (kartlaggning/11-mpr-format.md §1).
 *
 * Alla 1 476 MPR i de två maskinkopiorna är cp1252 utan BOM med CR LF och slutar med raden "!" [V]. Det enda tecken
 * utanför ASCII i WuPWorks egna filer är ä i kommentaren "Sägen" (0xE4) [V]. Läsaren tar emot bytes och avkodar
 * cp1252; skrivaren kodar tillbaka och vägrar tecken som cp1252 saknar (gissar aldrig en ersättning).
 */

/** cp1252-tecken 0x80–0x9F (resten av 0x00–0xFF sammanfaller med latin-1). 0x81/0x8D/0x8F/0x90/0x9D är odefinierade. */
const CP1252_80_9F = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

const TILL_CP1252 = new Map<number, number>(CP1252_80_9F.map((u, i) => [u, 0x80 + i]));

export function avkodaCp1252(b: Uint8Array): string {
  let s = '';
  for (const c of b) s += String.fromCharCode(c >= 0x80 && c <= 0x9f ? CP1252_80_9F[c - 0x80] : c);
  return s;
}

/** Text → cp1252-bytes. Kastar för tecken som inte finns i cp1252. */
export function kodaCp1252(t: string): Uint8Array {
  const ut = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) {
    const u = t.charCodeAt(i);
    let b: number | undefined;
    if (u < 0x80 || (u >= 0xa0 && u <= 0xff)) b = u;
    else b = TILL_CP1252.get(u);
    if (b === undefined) throw new Error(`MPR: tecknet "${t[i]}" (U+${u.toString(16).toUpperCase().padStart(4, '0')}) finns inte i cp1252`);
    ut[i] = b;
  }
  return ut;
}

export type Radslut = 'crlf' | 'lf' | 'blandat';

/** Delar texten i rader och talar om vilket radslut filen har. */
export function delaRader(t: string): { rader: string[]; radslut: Radslut } {
  const crlf = (t.match(/\r\n/g) ?? []).length;
  const lf = (t.match(/\n/g) ?? []).length;
  const radslut: Radslut = lf === 0 || crlf === lf ? 'crlf' : crlf === 0 ? 'lf' : 'blandat';
  const rader = t.split(/\r?\n/);
  // Sista tomma elementet efter avslutande radslut är ingen rad.
  if (rader.length > 0 && rader[rader.length - 1] === '') rader.pop();
  return { rader, radslut };
}
