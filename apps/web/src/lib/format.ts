import { expectedScore, formatScore, lineToSan, sideToMove, whitePov, type SearchLine, type Wdl } from '@practical-chances/core';

export function pct(x: number | undefined, digits = 0): string {
  return x === undefined ? '–' : `${(x * 100).toFixed(digits)}%`;
}

/** Expected score in [0, 1] shown as e.g. ".563". */
export function score3(x: number | undefined): string {
  if (x === undefined) return '–';
  return x.toFixed(3).replace(/^0/, '');
}

/** Signed delta in expected score, e.g. "+.021". */
export function delta3(x: number | undefined): string {
  if (x === undefined) return '–';
  const s = Math.abs(x).toFixed(3).replace(/^0/, '');
  return `${x < 0 ? '−' : '+'}${s}`;
}

export function bytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} kB`;
  return `${n} B`;
}

export function ms(x: number | undefined): string {
  if (x === undefined) return '–';
  return x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`;
}

/** Engine line score from White's perspective, e.g. "+0.35" or "#-3". */
export function whiteScore(line: Pick<SearchLine, 'cp' | 'mate' | 'wdl'>, fen: string): string {
  const w = whitePov(line, sideToMove(fen));
  if (w.mate !== undefined) return `#${w.mate}`;
  return formatScore(w);
}

/**
 * Short score for the eval bar, unsigned (the bar shows the side): one decimal
 * under 10 pawns (0.3, 2.4), whole pawns above (12), mates as M3.
 */
export function barScore(line: Pick<SearchLine, 'cp' | 'mate' | 'wdl'>, fen: string): string {
  const w = whitePov(line, sideToMove(fen));
  if (w.mate !== undefined) return `M${Math.abs(w.mate)}`;
  const pawns = Math.abs((w.cp ?? 0) / 100);
  return pawns < 9.95 ? pawns.toFixed(1) : String(Math.round(pawns));
}

export function whiteWdl(wdl: Wdl, fen: string): Wdl {
  return whitePov({ wdl }, sideToMove(fen)).wdl;
}

export function whiteExpected(wdl: Wdl, fen: string): number {
  return expectedScore(whiteWdl(wdl, fen));
}

export interface SanMove {
  san: string;
  /** Move number prefix to show before it ("12." or "12..."), or "". */
  number: string;
  /** Index in the PV (0 = first move). */
  index: number;
}

/** SAN of a PV with move numbers, starting at `fen`. */
export function sanLine(fen: string, pv: string[], max = 99): SanMove[] {
  const sans = lineToSan(fen, pv.slice(0, max));
  const parts = fen.split(' ');
  let fullmove = Number(parts[5] ?? 1) || 1;
  let white = parts[1] === 'w';
  return sans.map((san, index) => {
    const number = white ? `${fullmove}.` : index === 0 ? `${fullmove}...` : '';
    if (!white) fullmove++;
    white = !white;
    return { san, number, index };
  });
}
