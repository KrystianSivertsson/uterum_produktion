/**
 * IEC 61131-3-standardblock med CoDeSys 2.3-semantik, så att tider och flanker
 * beter sig som i Weinmanns PLC. Tiden kommer från körmiljöns klocka (ms), inte
 * från väggklockan – därför är allt deterministiskt.
 */

/** Tillslagsfördröjning: Q blir TRUE när IN varit TRUE i PT ms; faller direkt med IN. */
export class TON {
  q = false;
  et = 0;
  private start: number | null = null;
  pt: number;
  constructor(pt: number) {
    this.pt = pt;
  }

  kor(inn: boolean, nu: number, pt = this.pt): boolean {
    this.pt = pt;
    if (!inn) {
      this.start = null;
      this.q = false;
      this.et = 0;
      return false;
    }
    if (this.start === null) this.start = nu;
    this.et = Math.min(nu - this.start, this.pt);
    this.q = nu - this.start >= this.pt;
    return this.q;
  }
}

/** Frånslagsfördröjning: Q följer IN upp direkt och faller PT ms efter att IN fallit. */
export class TOF {
  q = false;
  et = 0;
  private fall: number | null = null;
  pt: number;
  constructor(pt: number) {
    this.pt = pt;
  }

  kor(inn: boolean, nu: number, pt = this.pt): boolean {
    this.pt = pt;
    if (inn) {
      this.fall = null;
      this.q = true;
      this.et = 0;
      return true;
    }
    if (!this.q) return false;
    if (this.fall === null) this.fall = nu;
    this.et = Math.min(nu - this.fall, this.pt);
    if (nu - this.fall >= this.pt) this.q = false;
    return this.q;
  }
}

/** Puls: på stigande flank ger Q TRUE i PT ms, oberoende av IN. */
export class TP {
  q = false;
  private start: number | null = null;
  private forra = false;
  pt: number;
  constructor(pt: number) {
    this.pt = pt;
  }

  kor(inn: boolean, nu: number): boolean {
    if (inn && !this.forra && this.start === null) this.start = nu;
    this.forra = inn;
    if (this.start !== null) {
      if (nu - this.start >= this.pt) {
        this.q = false;
        if (!inn) this.start = null;
      } else {
        this.q = true;
      }
    }
    return this.q;
  }
}

export class R_TRIG {
  q = false;
  private m = false;
  kor(clk: boolean): boolean {
    this.q = clk && !this.m;
    this.m = clk;
    return this.q;
  }
}

export class F_TRIG {
  q = false;
  private m = false;
  kor(clk: boolean): boolean {
    this.q = !clk && this.m;
    this.m = clk;
    return this.q;
  }
}

/** Återställningsdominant minne (CoDeSys RS). */
export class RS {
  q = false;
  kor(set: boolean, reset: boolean): boolean {
    this.q = !reset && (set || this.q);
    return this.q;
  }
}

/** Sättdominant minne (CoDeSys SR). */
export class SR {
  q = false;
  kor(set: boolean, reset: boolean): boolean {
    this.q = set || (!reset && this.q);
    return this.q;
  }
}
