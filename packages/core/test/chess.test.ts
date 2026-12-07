import { describe, expect, it } from 'vitest';
import { INITIAL_FEN, fenAfterMoves, fenKey, legalUcis, lineToSan, uciToSan } from '../src/chess.ts';
import { expectedScore, flipWdl, resultBand } from '../src/evaluation.ts';
import { DEFAULT_PARAMS, hashParams, withDefaults } from '../src/params.ts';
import { trapCacheKey } from '../src/cache.ts';

describe('chess helpers', () => {
  it('lists the 20 opening moves', () => {
    expect(legalUcis(INITIAL_FEN)).toHaveLength(20);
  });

  it('uses standard castling notation and accepts both forms', () => {
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    const moves = legalUcis(fen);
    expect(moves).toContain('e1g1');
    expect(moves).toContain('e1c1');
    expect(moves).not.toContain('e1h1');
    expect(fenAfterMoves(fen, ['e1g1'])).toBe(fenAfterMoves(fen, ['e1h1']));
    expect(uciToSan(fen, 'e1g1')).toBe('O-O');
  });

  it('lists all four promotions', () => {
    const moves = legalUcis('8/P7/8/8/8/8/8/k6K w - - 0 1');
    expect(moves.filter((m) => m.startsWith('a7a8'))).toEqual(['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n']);
  });

  it('converts lines to SAN', () => {
    expect(lineToSan(INITIAL_FEN, ['e2e4', 'e7e5', 'g1f3', 'zzzz'])).toEqual(['e4', 'e5', 'Nf3']);
  });

  it('keys positions without move counters', () => {
    expect(fenKey(INITIAL_FEN)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -');
  });
});

describe('evaluation', () => {
  it('computes the expected score from WDL', () => {
    expect(expectedScore({ win: 300, draw: 500, loss: 200 })).toBeCloseTo(0.55);
    expect(expectedScore(flipWdl({ win: 300, draw: 500, loss: 200 }))).toBeCloseTo(0.45);
  });

  it('classifies result bands', () => {
    expect(resultBand(0.2, DEFAULT_PARAMS)).toBe('losing');
    expect(resultBand(0.25, DEFAULT_PARAMS)).toBe('balanced');
    expect(resultBand(0.75, DEFAULT_PARAMS)).toBe('balanced');
    expect(resultBand(0.8, DEFAULT_PARAMS)).toBe('winning');
  });
});

describe('params', () => {
  it('hashes stably and changes with any parameter', () => {
    expect(hashParams(withDefaults())).toBe(hashParams({ ...DEFAULT_PARAMS }));
    expect(hashParams(withDefaults({ elo_human: 1900 }))).not.toBe(hashParams(withDefaults()));
    expect(hashParams(withDefaults({ engine_elo: 2400 }))).not.toBe(hashParams(withDefaults()));
  });

  it('builds cache keys from FEN, params and engine versions', () => {
    const k1 = trapCacheKey(INITIAL_FEN, withDefaults(), 'sf', 'maia');
    expect(k1).toBe(trapCacheKey(INITIAL_FEN.replace(' 0 1', ' 5 9'), withDefaults(), 'sf', 'maia'));
    expect(k1).not.toBe(trapCacheKey(INITIAL_FEN, withDefaults(), 'sf2', 'maia'));
  });
});
