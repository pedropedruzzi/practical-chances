import { fenAfterMoves, isGameOver } from './chess.ts';
import { expectedScore, flipWdl, resultBand } from './evaluation.ts';
import { hashParams, type TrapParams } from './params.ts';
import type { HumanModel, HumanPrediction, SearchEngine, SearchLine, SearchResult, Wdl } from './types.ts';

/**
 * Trap search (see the spec, "Trap algorithm").
 *
 * Notation: the engine is the side to move at the root; m is an engine move,
 * r a human reply. Every score here is an expected score in [0, 1] from the
 * engine's perspective.
 */

/**
 * The search deepens level by level (min_depth, min_depth + 2, …), so there is
 * always a complete result: 'inconclusive' no longer exists.
 */
export type TrapSearchResult = 'found' | 'not_found';

export type NotFoundReason =
  /** The position is already decided (mate, stalemate, insufficient material). */
  | 'game_over'
  /** No candidate other than the best move passed the risk filter. */
  | 'no_candidate_within_risk'
  /** Candidates passed the risk filter, but none had enough gain and fall probability. */
  | 'insufficient_gain';

export type DiscardReason = 'cost' | 'band';

export interface ReplyEvaluation {
  /** The human's reply, UCI. */
  move: string;
  /** Maia probability p(r). */
  p: number;
  /** E(m, r): engine's expected score after m and r. */
  score: number;
  /** E(m, r) − E_obj(m): what the reply gives away. */
  loss: number;
  errorReply: boolean;
  /** Stockfish line from the position after m, starting with r. */
  pv: string[];
  /** WDL from the engine's perspective. */
  wdl: Wdl;
  /** Centipawns from the engine's perspective (display only). */
  cp?: number;
  mate?: number;
  depth: number;
}

export type CandidateStatus =
  /** Dropped by the risk filter. */
  | 'discarded'
  /** Fully evaluated against the human model. */
  | 'evaluated';

export interface CandidateEvaluation {
  move: string;
  /** 1-based rank in the root MultiPV. */
  rootRank: number;
  /** E_obj(m). */
  objectiveScore: number;
  /** E_obj(best) − E_obj(m). */
  cost: number;
  rootLine: { pv: string[]; wdl: Wdl; cp?: number; mate?: number; depth: number };
  status: CandidateStatus;
  discardReason?: DiscardReason;
  /** E_hum(m). */
  humanScore?: number;
  /** E_hum(m) − E_hum(best). */
  gain?: number;
  fallProbability?: number;
  /** Probability-weighted mean loss among error replies (0 when there are none). */
  severity?: number;
  /** Maia probability mass covered by the evaluated replies. */
  coveredMass?: number;
  replies?: ReplyEvaluation[];
  /** Whether this candidate meets every trap criterion. Never true for the best move. */
  isTrap: boolean;
  /** For evaluated non-best candidates that are not traps: which thresholds they missed. */
  missed?: Array<'gain' | 'fall_probability'>;
}

export interface StageTiming {
  stage: 'root' | 'maia' | 'replies' | 'aggregate';
  startMs: number;
  durationMs: number;
}

export interface SearchMetrics {
  kind: 'root' | 'replies';
  /** Depth level (root depth) of the analysis this search belongs to. */
  level: number;
  /** For reply searches: the candidate move. */
  move?: string;
  depth: number;
  nodes: number;
  nps: number;
  timeMs: number;
}

export interface LevelMetrics {
  /** Root depth; reply searches use depth − 1. */
  depth: number;
  timeMs: number;
  /** False when the time budget stopped the level before it finished. */
  completed: boolean;
  verdict?: TrapSearchResult;
  trap?: string;
}

/** Why the search did not go deeper. */
export type StopReason =
  /** Reached max_depth. */
  | 'max_depth'
  /** The next level was not expected to finish within time_budget. */
  | 'estimate'
  /** The budget ran out in the middle of a level; its partial work was dropped. */
  | 'budget';

export interface TrapAnalysisMetrics {
  totalMs: number;
  /** Depth of the result (the deepest completed level). */
  depth: number;
  levels: LevelMetrics[];
  stopReason: StopReason;
  /** Stage timings of the result's level. */
  stages: StageTiming[];
  /** Every search, all levels included. */
  searches: SearchMetrics[];
  maiaBatches: Array<{ size: number; latencyMs: number }>;
  candidatesGenerated: number;
  candidatesDiscarded: Record<DiscardReason, number>;
  candidatesEvaluated: number;
  /**
   * Root coverage signal: the last root MultiPV line still had cost ≤ max_cost,
   * so valid candidates may exist beyond the search.
   */
  rootCoverageOpen: boolean;
}

export interface TrapAnalysis {
  fen: string;
  paramsHash: string;
  engineId: string;
  humanModelId: string;
  verdict: TrapSearchResult;
  notFoundReason?: NotFoundReason;
  /** The best move (reference for the gain). Undefined only for game-over positions. */
  best?: CandidateEvaluation;
  /** The chosen trap-setting move: the trap with the highest gain. */
  trap?: CandidateEvaluation;
  /** The best move itself has fall probability ≥ min_fall_probability. */
  naturalTrap: boolean;
  /** Every root candidate, in root MultiPV order. */
  candidates: CandidateEvaluation[];
  metrics: TrapAnalysisMetrics;
  createdAt: number;
}

export type TrapProgress =
  | { stage: 'root'; level: number; lines: SearchLine[]; depth: number }
  | { stage: 'maia'; level: number }
  | { stage: 'replies'; level: number; done: number; total: number; move: string }
  /** A level finished: its complete result, shown while the next level runs. */
  | { stage: 'level'; level: number; analysis: TrapAnalysis };

export interface FindTrapsOptions {
  /** Prior positions as FENs, oldest first, excluding `fen` (Maia history). */
  history?: string[];
  signal?: AbortSignal;
  onProgress?: (progress: TrapProgress) => void;
  /** Clock, injectable for tests. */
  now?: () => number;
}

/** Plies added per level. */
export const DEPTH_STEP = 2;
/** Assumed cost ratio between consecutive levels until two levels have been timed. */
const DEFAULT_LEVEL_GROWTH = 3;

function engineScore(wdl: Wdl): number {
  return expectedScore(wdl);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

/** Selects replies in order of p until the covered mass reaches coverage_mass, at most max_replies. */
export function selectReplies(
  prediction: HumanPrediction,
  params: Pick<TrapParams, 'coverage_mass' | 'max_replies'>,
): Array<{ move: string; p: number }> {
  const out: Array<{ move: string; p: number }> = [];
  let mass = 0;
  for (const m of prediction.moves) {
    if (out.length >= params.max_replies || mass >= params.coverage_mass - 1e-9) break;
    out.push(m);
    mass += m.p;
  }
  return out;
}

export interface CandidateMetrics {
  humanScore: number;
  fallProbability: number;
  severity: number;
  coveredMass: number;
}

/**
 * E_hum(m) = Σ_{r∈R(m)} p(r)·E(m,r) + q_rest(m)·E_obj(m); the uncovered mass is
 * not renormalized and gets the conservative E_obj(m).
 */
export function candidateMetrics(
  objectiveScore: number,
  replies: Array<{ p: number; score: number }>,
  errorThreshold: number,
): CandidateMetrics {
  let covered = 0;
  let weighted = 0;
  let fall = 0;
  let severityWeighted = 0;
  for (const r of replies) {
    covered += r.p;
    weighted += r.p * r.score;
    const loss = r.score - objectiveScore;
    if (loss >= errorThreshold) {
      fall += r.p;
      severityWeighted += r.p * loss;
    }
  }
  const rest = Math.max(0, 1 - covered);
  return {
    humanScore: weighted + rest * objectiveScore,
    fallProbability: fall,
    severity: fall > 0 ? severityWeighted / fall : 0,
    coveredMass: covered,
  };
}

function lineToCandidate(line: SearchLine, bestScore: number): CandidateEvaluation {
  const objectiveScore = engineScore(line.wdl);
  return {
    move: line.pv[0],
    rootRank: line.multipv,
    objectiveScore,
    cost: bestScore - objectiveScore,
    rootLine: { pv: line.pv, wdl: line.wdl, cp: line.cp, mate: line.mate, depth: line.depth },
    status: 'evaluated',
    isTrap: false,
  };
}

function emptyMetrics(): TrapAnalysisMetrics {
  return {
    totalMs: 0,
    depth: 0,
    levels: [],
    stopReason: 'max_depth',
    stages: [],
    searches: [],
    maiaBatches: [],
    candidatesGenerated: 0,
    candidatesDiscarded: { cost: 0, band: 0 },
    candidatesEvaluated: 0,
    rootCoverageOpen: false,
  };
}

function searchMetrics(kind: 'root' | 'replies', level: number, result: SearchResult, move?: string): SearchMetrics {
  return { kind, level, move, depth: result.depth, nodes: result.nodes, nps: result.nps, timeMs: result.timeMs };
}

class LevelTimeout extends Error {
  constructor() {
    super('level timed out');
  }
}

/**
 * Iterative deepening of the whole analysis: a complete analysis at min_depth
 * (never cut short), then again DEPTH_STEP plies deeper while the next level
 * is expected to fit in time_budget, up to max_depth. Stockfish keeps its hash
 * between levels, so each level reuses the previous one's work. The result is
 * the deepest completed level; a level the budget interrupts is dropped.
 */
export async function findTraps(
  fen: string,
  params: TrapParams,
  engine: SearchEngine,
  human: HumanModel,
  options: FindTrapsOptions = {},
): Promise<TrapAnalysis> {
  const now = options.now ?? (() => performance.now());
  const { signal } = options;
  const start = now();
  const deadline = start + params.time_budget;
  const base = {
    fen,
    paramsHash: hashParams(params),
    engineId: engine.id,
    humanModelId: human.id,
    createdAt: Date.now(),
  };

  if (isGameOver(fen)) {
    const metrics = emptyMetrics();
    metrics.totalMs = now() - start;
    return { ...base, verdict: 'not_found', notFoundReason: 'game_over', naturalTrap: false, candidates: [], metrics };
  }

  const levels: LevelMetrics[] = [];
  const searches: SearchMetrics[] = [];
  const maiaBatches: TrapAnalysisMetrics['maiaBatches'] = [];
  // Maia predictions do not depend on depth: one batch per new position.
  const predictions = new Map<string, HumanPrediction>();
  const minDepth = Math.max(1, params.min_depth);
  const maxDepth = Math.max(minDepth, params.max_depth);

  let result: TrapAnalysis | undefined;
  let stopReason: StopReason = 'max_depth';
  for (let depth = minDepth; depth <= maxDepth; depth += DEPTH_STEP) {
    throwIfAborted(signal);
    const first = result === undefined;
    if (!first) {
      const last = levels[levels.length - 1].timeMs;
      const prev = levels.length >= 2 ? levels[levels.length - 2].timeMs : 0;
      const growth = prev > 0 ? Math.min(6, Math.max(1.5, last / prev)) : DEFAULT_LEVEL_GROWTH;
      if (now() + last * growth > deadline) {
        stopReason = 'estimate';
        break;
      }
    }
    // Levels after the first stop when the budget runs out.
    const levelAbort = new AbortController();
    const onAbort = () => levelAbort.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = first ? undefined : setTimeout(() => levelAbort.abort(new LevelTimeout()), Math.max(0, deadline - now()));
    const t0 = now();
    try {
      const analysis = await analyzeLevel(depth, {
        fen,
        params,
        engine,
        human,
        history: options.history ?? [],
        signal: levelAbort.signal,
        onProgress: options.onProgress,
        now,
        predictions,
        searches,
        maiaBatches,
        checkDeadline: first ? undefined : () => now() > deadline,
        base,
      });
      levels.push({ depth, timeMs: now() - t0, completed: true, verdict: analysis.verdict, trap: analysis.trap?.move });
      result = analysis;
      options.onProgress?.({ stage: 'level', level: depth, analysis: finish(analysis) });
    } catch (err) {
      throwIfAborted(signal);
      if (!(err instanceof LevelTimeout) && !(levelAbort.signal.reason instanceof LevelTimeout)) throw err;
      levels.push({ depth, timeMs: now() - t0, completed: false });
      stopReason = 'budget';
      break;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return finish(result!);

  function finish(analysis: TrapAnalysis): TrapAnalysis {
    const metrics = {
      ...analysis.metrics,
      totalMs: now() - start,
      levels: [...levels],
      stopReason,
      searches: [...searches],
      maiaBatches: [...maiaBatches],
    };
    return { ...analysis, metrics };
  }
}

interface LevelContext {
  fen: string;
  params: TrapParams;
  engine: SearchEngine;
  human: HumanModel;
  history: string[];
  signal: AbortSignal;
  onProgress?: (progress: TrapProgress) => void;
  now: () => number;
  predictions: Map<string, HumanPrediction>;
  searches: SearchMetrics[];
  maiaBatches: TrapAnalysisMetrics['maiaBatches'];
  checkDeadline?: () => boolean;
  base: Pick<TrapAnalysis, 'fen' | 'paramsHash' | 'engineId' | 'humanModelId' | 'createdAt'>;
}

/** One complete analysis with the root searched to `depth` and the replies to depth − 1. */
async function analyzeLevel(depth: number, ctx: LevelContext): Promise<TrapAnalysis> {
  const { fen, params, engine, human, signal, now } = ctx;
  const start = now();
  const metrics = emptyMetrics();
  metrics.depth = depth;
  const checkpoint = () => {
    if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (ctx.checkDeadline?.()) throw new LevelTimeout();
  };
  const stage = async <T>(name: StageTiming['stage'], fn: () => Promise<T>): Promise<T> => {
    const t0 = now();
    try {
      return await fn();
    } finally {
      metrics.stages.push({ stage: name, startMs: t0 - start, durationMs: now() - t0 });
    }
  };

  // 1. Root search: candidates and E_obj of each; best is the first line.
  const root = await stage('root', () =>
    engine.search(
      { fen, multipv: params.root_multipv, limit: { depth } },
      { signal, onUpdate: (lines, d) => ctx.onProgress?.({ stage: 'root', level: depth, lines, depth: d }) },
    ),
  );
  checkpoint();
  ctx.searches.push(searchMetrics('root', depth, root));
  const lines = [...root.lines].sort((a, b) => a.multipv - b.multipv).filter((l) => l.pv.length > 0);
  if (lines.length === 0) throw new Error('root search returned no lines');

  const bestScore = engineScore(lines[0].wdl);
  const candidates = lines.map((l) => lineToCandidate(l, bestScore));
  const best = candidates[0];
  metrics.candidatesGenerated = candidates.length;

  // 2. Risk filter: criteria 1 (cost) and 2 (same result band). Best always goes on.
  const bestBand = resultBand(bestScore, params);
  for (const c of candidates.slice(1)) {
    if (c.cost > params.max_cost) {
      c.status = 'discarded';
      c.discardReason = 'cost';
    } else if (resultBand(c.objectiveScore, params) !== bestBand) {
      c.status = 'discarded';
      c.discardReason = 'band';
    }
    if (c.discardReason) metrics.candidatesDiscarded[c.discardReason]++;
  }
  const last = candidates[candidates.length - 1];
  metrics.rootCoverageOpen = candidates.length >= params.root_multipv && last.cost <= params.max_cost;

  // Best first (it is the reference), then the others in root order.
  const pending = candidates.filter((c) => c.status !== 'discarded');

  // 3. Maia, in one batch over the positions after each surviving candidate not predicted yet.
  const history = [...ctx.history, fen];
  const afterFens = pending.map((c) => fenAfterMoves(fen, [c.move]));
  const live = afterFens.map((f) => !isGameOver(f));
  const missing = [...new Set(afterFens.filter((f, i) => live[i] && !ctx.predictions.has(f)))];
  ctx.onProgress?.({ stage: 'maia', level: depth });
  await stage('maia', async () => {
    if (missing.length === 0) return;
    const t0 = now();
    const inputs = missing.map((f) => ({ fen: f, history, selfElo: params.elo_human, oppoElo: params.engine_elo }));
    const out = await human.predict(inputs, { signal });
    ctx.maiaBatches.push({ size: inputs.length, latencyMs: now() - t0 });
    metrics.maiaBatches.push({ size: inputs.length, latencyMs: now() - t0 });
    missing.forEach((f, i) => ctx.predictions.set(f, out[i]));
  });
  checkpoint();

  // 4. Reply searches: one `go searchmoves r1 … rk depth d−1` with MultiPV k per candidate.
  await stage('replies', async () => {
    for (let i = 0; i < pending.length; i++) {
      const c = pending[i];
      const prediction = live[i] ? ctx.predictions.get(afterFens[i]) : undefined;
      if (!prediction) {
        // The candidate ends the game: nothing for the human to get wrong.
        c.replies = [];
        Object.assign(c, candidateMetrics(c.objectiveScore, [], params.error_threshold));
        c.coveredMass = 1;
        c.status = 'evaluated';
        metrics.candidatesEvaluated++;
        continue;
      }
      const selected = selectReplies(prediction, params);
      ctx.onProgress?.({ stage: 'replies', level: depth, done: i, total: pending.length, move: c.move });
      const result = await engine.search(
        {
          fen,
          moves: [c.move],
          multipv: selected.length,
          searchmoves: selected.map((r) => r.move),
          limit: { depth: Math.max(1, depth - 1) },
        },
        { signal },
      );
      checkpoint();
      ctx.searches.push(searchMetrics('replies', depth, result, c.move));
      const byMove = new Map(result.lines.filter((l) => l.pv.length > 0).map((l) => [l.pv[0], l]));
      const replies: ReplyEvaluation[] = [];
      for (const r of selected) {
        const line = byMove.get(r.move);
        // A reply the search did not report stays in the uncovered mass.
        if (!line) continue;
        // The reply search is from the human's perspective: flip to the engine's.
        const wdl = flipWdl(line.wdl);
        const score = engineScore(wdl);
        const loss = score - c.objectiveScore;
        replies.push({
          move: r.move,
          p: r.p,
          score,
          loss,
          errorReply: loss >= params.error_threshold,
          pv: line.pv,
          wdl,
          cp: line.cp === undefined ? undefined : -line.cp,
          mate: line.mate === undefined ? undefined : -line.mate,
          depth: line.depth,
        });
      }
      Object.assign(c, candidateMetrics(c.objectiveScore, replies, params.error_threshold));
      c.replies = replies;
      c.status = 'evaluated';
      metrics.candidatesEvaluated++;
    }
  });

  // 5. Aggregation: gain against E_hum(best) and the trap criterion.
  const analysis = await stage('aggregate', async () => {
    let trap: CandidateEvaluation | undefined;
    let anyWithinRisk = false;
    for (const c of candidates.slice(1)) {
      if (c.status === 'discarded' || c.humanScore === undefined) continue;
      anyWithinRisk = true;
      c.gain = c.humanScore - best.humanScore!;
      const missed: Array<'gain' | 'fall_probability'> = [];
      if (c.gain < params.min_gain) missed.push('gain');
      if ((c.fallProbability ?? 0) < params.min_fall_probability) missed.push('fall_probability');
      c.isTrap = missed.length === 0;
      if (missed.length) c.missed = missed;
      if (c.isTrap && (!trap || c.gain > trap.gain!)) trap = c;
    }
    best.gain = 0;
    const naturalTrap = (best.fallProbability ?? 0) >= params.min_fall_probability;
    let verdict: TrapSearchResult = 'not_found';
    let notFoundReason: NotFoundReason | undefined;
    if (trap) verdict = 'found';
    else notFoundReason = anyWithinRisk ? 'insufficient_gain' : 'no_candidate_within_risk';
    return { verdict, notFoundReason, trap, naturalTrap };
  });

  metrics.totalMs = now() - start;
  return { ...ctx.base, ...analysis, best, candidates, metrics };
}
