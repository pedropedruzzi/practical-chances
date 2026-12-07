import { describe, expect, it } from 'vitest';
import { INITIAL_FEN, fenAfterMoves, fenKey } from '../src/chess.ts';
import { withDefaults } from '../src/params.ts';
import { candidateMetrics, findTraps, selectReplies } from '../src/traps.ts';
import { FakeEngine, FakeHuman } from './fakes.ts';

const after = (...moves: string[]) => fenKey(fenAfterMoves(INITIAL_FEN, moves));

/**
 * Scenario (engine = White at the start position):
 *  - e4 is best (E_obj .55) and every likely reply holds.
 *  - d4 costs .02, but Black's natural-looking e5 (p .2) loses .27: a trap.
 *  - Nf3 costs .03 and induces no errors.
 *  - c4 costs .05, above max_cost.
 * Reply tables are from Black's perspective (the side to move after White's move).
 */
function scenario(overrides: { e4Replies?: Record<string, number>; e4Policy?: Record<string, number> } = {}) {
  const engineTable: Record<string, Record<string, number>> = {
    [fenKey(INITIAL_FEN)]: { e2e4: 0.55, d2d4: 0.53, g1f3: 0.52, c2c4: 0.5 },
    [after('e2e4')]: overrides.e4Replies ?? { e7e5: 0.45, c7c5: 0.45, e7e6: 0.45 },
    [after('d2d4')]: { d7d5: 0.47, g8f6: 0.47, e7e5: 0.2 },
    [after('g1f3')]: { d7d5: 0.48, g8f6: 0.48 },
  };
  const humanTable: Record<string, Record<string, number>> = {
    [after('e2e4')]: overrides.e4Policy ?? { e7e5: 0.5, c7c5: 0.3, e7e6: 0.2 },
    [after('d2d4')]: { d7d5: 0.5, g8f6: 0.3, e7e5: 0.2 },
    [after('g1f3')]: { d7d5: 0.6, g8f6: 0.4 },
  };
  return { engineTable, humanTable };
}

function run(
  params = withDefaults(),
  s = scenario(),
  opts: {
    signal?: AbortSignal;
    depthCost?: (depth: number) => number;
    deep?: { from: number; table: Record<string, Record<string, number>> };
  } = {},
) {
  const clock = { t: 0 };
  const engine = new FakeEngine(s.engineTable, clock, opts.depthCost, opts.deep);
  const human = new FakeHuman(s.humanTable);
  const levels: number[] = [];
  const promise = findTraps(INITIAL_FEN, params, engine, human, {
    now: () => clock.t,
    signal: opts.signal,
    history: ['prior-fen'],
    onProgress: (p) => {
      if (p.stage === 'level') levels.push(p.level);
    },
  });
  return { promise, engine, human, levels };
}

describe('candidateMetrics', () => {
  it('weights covered replies by p and gives the uncovered mass E_obj, without renormalizing', () => {
    const m = candidateMetrics(0.5, [
      { p: 0.5, score: 0.5 },
      { p: 0.3, score: 0.9 }, // loss .4: error
    ], 0.15);
    expect(m.coveredMass).toBeCloseTo(0.8);
    expect(m.humanScore).toBeCloseTo(0.5 * 0.5 + 0.3 * 0.9 + 0.2 * 0.5);
    expect(m.fallProbability).toBeCloseTo(0.3);
    expect(m.severity).toBeCloseTo(0.4);
  });

  it('severity is the p-weighted mean loss among error replies only', () => {
    const m = candidateMetrics(0.5, [
      { p: 0.2, score: 0.7 }, // loss .2
      { p: 0.6, score: 0.6 }, // loss .1: not an error
      { p: 0.2, score: 1.0 }, // loss .5
    ], 0.15);
    expect(m.fallProbability).toBeCloseTo(0.4);
    expect(m.severity).toBeCloseTo((0.2 * 0.2 + 0.2 * 0.5) / 0.4);
  });

  it('a reply exactly at error_threshold is an error reply', () => {
    expect(candidateMetrics(0.5, [{ p: 1, score: 0.65 }], 0.15).fallProbability).toBeCloseTo(1);
  });
});

describe('selectReplies', () => {
  const prediction = { moves: [0.4, 0.3, 0.2, 0.05, 0.05].map((p, i) => ({ move: `m${i}`, p })) };
  it('takes replies in order of p until coverage_mass', () => {
    expect(selectReplies(prediction, { coverage_mass: 0.9, max_replies: 8 }).map((r) => r.move)).toEqual(['m0', 'm1', 'm2']);
  });
  it('stops at max_replies', () => {
    expect(selectReplies(prediction, { coverage_mass: 0.99, max_replies: 2 })).toHaveLength(2);
  });
});

describe('findTraps', () => {
  it('finds the trap with the expected metrics', async () => {
    const { promise } = run();
    const a = await promise;
    expect(a.verdict).toBe('found');
    expect(a.best?.move).toBe('e2e4');
    expect(a.trap?.move).toBe('d2d4');
    const d4 = a.trap!;
    expect(d4.cost).toBeCloseTo(0.02);
    expect(d4.humanScore).toBeCloseTo(0.5 * 0.53 + 0.3 * 0.53 + 0.2 * 0.8);
    expect(d4.gain).toBeCloseTo(0.584 - 0.55);
    expect(d4.fallProbability).toBeCloseTo(0.2);
    expect(d4.severity).toBeCloseTo(0.27);
    expect(a.naturalTrap).toBe(false);
  });

  it('converts reply evaluations from the human perspective to the engine perspective', async () => {
    const a = await run().promise;
    const e5 = a.trap!.replies!.find((r) => r.move === 'e7e5')!;
    expect(e5.score).toBeCloseTo(0.8);
    expect(e5.wdl.win).toBe(800);
    expect(e5.errorReply).toBe(true);
    const d5 = a.trap!.replies!.find((r) => r.move === 'd7d5')!;
    expect(d5.score).toBeCloseTo(0.53);
    expect(d5.errorReply).toBe(false);
  });

  it('discards candidates above max_cost and reports why non-traps failed', async () => {
    const a = await run().promise;
    const c4 = a.candidates.find((c) => c.move === 'c2c4')!;
    expect(c4.status).toBe('discarded');
    expect(c4.discardReason).toBe('cost');
    const nf3 = a.candidates.find((c) => c.move === 'g1f3')!;
    expect(nf3.isTrap).toBe(false);
    expect(nf3.missed).toEqual(['gain', 'fall_probability']);
    expect(a.metrics.candidatesDiscarded.cost).toBe(1);
    expect(a.metrics.candidatesEvaluated).toBe(3);
  });

  it('asks Maia once, in a batch, with elo_human for the human and engine_elo as the opponent', async () => {
    const { promise, human } = run(withDefaults({ elo_human: 1700, engine_elo: 2400 }));
    await promise;
    expect(human.requests).toHaveLength(1);
    expect(human.requests[0]).toHaveLength(3);
    for (const r of human.requests[0]) {
      expect(r.selfElo).toBe(1700);
      expect(r.oppoElo).toBe(2400);
      expect(r.history).toEqual(['prior-fen', INITIAL_FEN]);
    }
  });

  it('searches each candidate once with searchmoves and MultiPV k', async () => {
    const { promise, engine } = run();
    await promise;
    const d4 = engine.requests.find((r) => r.moves?.[0] === 'd2d4')!;
    expect(d4.searchmoves).toEqual(['d7d5', 'g8f6', 'e7e5']);
    expect(d4.multipv).toBe(3);
    expect(engine.requests[0].multipv).toBe(5);
    expect(engine.requests[0].limit).toEqual({ depth: 16 });
  });

  it('discards candidates that change the result band', async () => {
    const s = scenario();
    // Best is winning (.80); the alternative is balanced (.74) though within max_cost.
    s.engineTable[fenKey(INITIAL_FEN)] = { e2e4: 0.8, d2d4: 0.74 };
    s.engineTable[after('e2e4')] = { e7e5: 0.2, c7c5: 0.2, e7e6: 0.2 };
    const a = await run(withDefaults({ max_cost: 0.1 }), s).promise;
    expect(a.candidates[1].discardReason).toBe('band');
    expect(a.verdict).toBe('not_found');
    expect(a.notFoundReason).toBe('no_candidate_within_risk');
  });

  it('reports insufficient gain when candidates within risk induce too few errors', async () => {
    const a = await run(withDefaults({ min_fall_probability: 0.5 })).promise;
    expect(a.verdict).toBe('not_found');
    expect(a.notFoundReason).toBe('insufficient_gain');
  });

  it('measures the gain against E_hum(best) and flags a natural trap', async () => {
    // e4 itself induces a .30-loss error 25% of the time.
    const s = scenario({
      e4Replies: { e7e5: 0.45, c7c5: 0.45, f7f6: 0.15 },
      e4Policy: { e7e5: 0.45, c7c5: 0.3, f7f6: 0.25 },
    });
    const a = await run(withDefaults(), s).promise;
    expect(a.naturalTrap).toBe(true);
    expect(a.best!.humanScore).toBeCloseTo(0.75 * 0.55 + 0.25 * 0.85);
    // d4's E_hum (.584) no longer beats e4's (.625): no trap.
    expect(a.verdict).toBe('not_found');
    expect(a.candidates.find((c) => c.move === 'd2d4')!.gain).toBeLessThan(0);
  });

  it('searches the root to the level depth and the replies one ply less', async () => {
    const { promise, engine } = run(withDefaults({ min_depth: 12, max_depth: 12 }));
    await promise;
    expect(engine.requests[0].limit).toEqual({ depth: 12 });
    expect(engine.requests.slice(1).every((r) => r.limit.depth === 11)).toBe(true);
  });

  it('deepens level by level up to max_depth when the budget allows', async () => {
    const { promise, levels, human } = run(withDefaults({ min_depth: 10, max_depth: 16, time_budget: 1e9 }));
    const a = await promise;
    expect(levels).toEqual([10, 12, 14, 16]);
    expect(a.metrics.depth).toBe(16);
    expect(a.metrics.stopReason).toBe('max_depth');
    expect(a.metrics.levels.map((l) => l.completed)).toEqual([true, true, true, true]);
    // Maia runs once: the candidate positions do not change between levels.
    expect(human.requests).toHaveLength(1);
  });

  it('always completes the first level, even over budget', async () => {
    const a = await run(withDefaults({ min_depth: 16, max_depth: 24, time_budget: 1 })).promise;
    expect(a.metrics.levels).toHaveLength(1);
    expect(a.metrics.depth).toBe(16);
    expect(a.metrics.stopReason).toBe('estimate');
    expect(a.verdict).toBe('found');
  });

  it('does not start a level that is not expected to fit in the budget', async () => {
    // 4 searches per level (root + 3 candidates); depth cost doubles per ply.
    // Level 10 ≈ 10 + 3·5 = 25 ms; level 12 ≈ 100; level 14 ≈ 400 (cumulative 525).
    const a = await run(withDefaults({ min_depth: 10, max_depth: 20, time_budget: 300 })).promise;
    expect(a.metrics.levels.map((l) => l.depth)).toEqual([10, 12]);
    expect(a.metrics.stopReason).toBe('estimate');
    expect(a.metrics.depth).toBe(12);
  });

  it('drops a level the budget interrupts and keeps the previous one', async () => {
    // Depth 14 is unexpectedly expensive: the estimate lets it start, the budget stops it.
    const depthCost = (d: number) => (d >= 13 ? 10_000 : 10 * 2 ** (d - 10));
    const a = await run(withDefaults({ min_depth: 10, max_depth: 20, time_budget: 1000 }), scenario(), { depthCost }).promise;
    expect(a.metrics.levels.map((l) => [l.depth, l.completed])).toEqual([
      [10, true],
      [12, true],
      [14, false],
    ]);
    expect(a.metrics.stopReason).toBe('budget');
    expect(a.metrics.depth).toBe(12);
    expect(a.trap?.move).toBe('d2d4');
  });

  it('reports the deepest completed level when a deeper search changes the verdict', async () => {
    // From depth 11 on (reply searches of level 12), e5 after d4 is no longer an error.
    const deep = { from: 11, table: { [after('d2d4')]: { d7d5: 0.47, g8f6: 0.47, e7e5: 0.46 } } };
    const { promise, levels } = run(withDefaults({ min_depth: 10, max_depth: 14, time_budget: 1e9 }), scenario(), { deep });
    const a = await promise;
    expect(levels).toEqual([10, 12, 14]);
    expect(a.metrics.levels.map((l) => l.verdict)).toEqual(['found', 'not_found', 'not_found']);
    expect(a.verdict).toBe('not_found');
  });

  it('flags open root coverage when the last MultiPV line is still within max_cost', async () => {
    const a = await run(withDefaults({ root_multipv: 3 })).promise;
    expect(a.candidates).toHaveLength(3);
    expect(a.metrics.rootCoverageOpen).toBe(true);
    const b = await run(withDefaults({ root_multipv: 4 })).promise;
    expect(b.metrics.rootCoverageOpen).toBe(false);
  });

  it('returns game_over for mate positions without searching', async () => {
    const mated = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    const engine = new FakeEngine({});
    const a = await findTraps(mated, withDefaults(), engine, new FakeHuman({}));
    expect(a.verdict).toBe('not_found');
    expect(a.notFoundReason).toBe('game_over');
    expect(engine.requests).toHaveLength(0);
  });

  it('rejects when aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(run(withDefaults(), scenario(), { signal: controller.signal }).promise).rejects.toThrow();
  });
});
