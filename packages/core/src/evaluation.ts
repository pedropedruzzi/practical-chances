import type { Wdl } from './types.ts';

/** Expected score E = (W + D/2) / 1000 for the side whose perspective the WDL is in. */
export function expectedScore(wdl: Wdl): number {
  return (wdl.win + wdl.draw / 2) / 1000;
}

/** The same WDL seen from the other side. */
export function flipWdl(wdl: Wdl): Wdl {
  return { win: wdl.loss, draw: wdl.draw, loss: wdl.win };
}

export type ResultBand = 'losing' | 'balanced' | 'winning';

export function resultBand(score: number, thresholds: { losing_threshold: number; winning_threshold: number }): ResultBand {
  if (score < thresholds.losing_threshold) return 'losing';
  if (score > thresholds.winning_threshold) return 'winning';
  return 'balanced';
}

/** Formats a centipawn or mate score for display (perspective is the caller's). */
export function formatScore(score: { cp?: number; mate?: number }): string {
  if (score.mate !== undefined) return `${score.mate > 0 ? '' : '-'}M${Math.abs(score.mate)}`;
  if (score.cp === undefined) return '?';
  const pawns = score.cp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

/** Converts a side-to-move score to White's perspective. */
export function whitePov<T extends { cp?: number; mate?: number; wdl: Wdl }>(line: T, turn: 'white' | 'black'): T {
  if (turn === 'white') return line;
  return {
    ...line,
    cp: line.cp === undefined ? undefined : -line.cp,
    mate: line.mate === undefined ? undefined : -line.mate,
    wdl: flipWdl(line.wdl),
  };
}
