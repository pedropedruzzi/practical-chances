/// <reference lib="webworker" />
/**
 * Orchestrator worker: runs the core (trap search) and talks to the
 * Stockfish and Maia workers through MessagePorts. The UI only sends
 * requests and receives results and progress.
 */
import {
  findTraps,
  trapCacheKey,
  type HumanModelRequest,
  type HumanPrediction,
  type SearchLine,
  type TrapAnalysis,
  type TrapParams,
  type TrapProgress,
} from '@practical-chances/core';
import { db, type AnalysisRow } from './db.ts';
import { MaiaClient } from './maia-client.ts';
import { serveRpc, type HandlerContext } from './rpc.ts';
import { StockfishEngine } from './stockfish-engine.ts';

let engine: StockfishEngine | undefined;
let maia: MaiaClient | undefined;
let engineConfig = { threads: 0, hashMb: 0 };

function requireEngine(): StockfishEngine {
  if (!engine) throw new Error('Stockfish is not connected');
  return engine;
}
function requireMaia(): MaiaClient {
  if (!maia) throw new Error('Maia is not connected');
  return maia;
}

async function configureEngine(threads: number, hashMb: number): Promise<void> {
  const e = requireEngine();
  if (threads !== engineConfig.threads) await e.setOption('Threads', threads);
  if (hashMb !== engineConfig.hashMb) await e.setOption('Hash', hashMb);
  engineConfig = { threads, hashMb };
}

function resolveThreads(params: TrapParams): number {
  return params.sf_threads ?? Math.max(1, (navigator.hardwareConcurrency || 2) - 1);
}

export interface TrapsRequest {
  fen: string;
  history: string[];
  params: TrapParams;
  /** Skip the cache lookup (the result is still stored). */
  fresh?: boolean;
  /** Do not record the run in the metrics (noise runs). */
  silent?: boolean;
}

export type TrapsEvent = TrapProgress | { stage: 'cache' };

async function runTraps(req: TrapsRequest, ctx: HandlerContext): Promise<TrapAnalysis & { cacheHit: boolean }> {
  const e = requireEngine();
  const m = requireMaia();
  const key = trapCacheKey(req.fen, req.params, e.id, m.id);
  if (!req.fresh) {
    const cached = await db.trapCache.get(key);
    if (cached) {
      ctx.emit({ stage: 'cache' } satisfies TrapsEvent);
      if (!req.silent) await recordAnalysis(cached.analysis, true);
      return { ...cached.analysis, cacheHit: true };
    }
  }
  await configureEngine(resolveThreads(req.params), req.params.sf_hash_mb);
  const analysis = await findTraps(req.fen, req.params, e, m, {
    history: req.history,
    signal: ctx.signal,
    onProgress: (p) => ctx.emit(p satisfies TrapsEvent),
  });
  await db.trapCache.put({ key, analysis, createdAt: Date.now() });
  if (!req.silent) await recordAnalysis(analysis, false);
  return { ...analysis, cacheHit: false };
}

async function recordAnalysis(a: TrapAnalysis, cacheHit: boolean): Promise<void> {
  const row: AnalysisRow = {
    createdAt: Date.now(),
    fen: a.fen,
    paramsHash: a.paramsHash,
    cacheHit,
    verdict: a.verdict,
    notFoundReason: a.notFoundReason,
    naturalTrap: a.naturalTrap,
    metrics: a.metrics,
    rootDepth: a.metrics.depth ?? a.metrics.searches.find((s) => s.kind === 'root')?.depth ?? 0,
    coveredMass: a.candidates.filter((c) => c.status === 'evaluated' && c.coveredMass !== undefined).map((c) => c.coveredMass!),
    trap: a.trap && {
      move: a.trap.move,
      cost: a.trap.cost,
      gain: a.trap.gain ?? 0,
      fallProbability: a.trap.fallProbability ?? 0,
      severity: a.trap.severity ?? 0,
    },
  };
  await db.analyses.add(row);
}

function stats(values: number[]): { n: number; mean: number; sd: number; min: number; max: number } {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  return { n, mean, sd, min: Math.min(...values), max: Math.max(...values) };
}

serveRpc(self as unknown as DedicatedWorkerGlobalScope, {
  async connect(params: { sfPort: MessagePort; maiaPort: MessagePort; sfId: string; maiaId: string }) {
    const sfPort = params.sfPort;
    const listeners: Array<(line: string) => void> = [];
    sfPort.onmessage = (e) => {
      if (e.data?.type === 'line') for (const l of listeners) l(e.data.line);
    };
    engine = new StockfishEngine({ send: (command) => sfPort.postMessage({ type: 'uci', command }), onLine: (l) => listeners.push(l) }, params.sfId);
    params.maiaPort.start();
    maia = new MaiaClient(params.maiaPort, params.maiaId);
    const name = await engine.init({ UCI_ShowWDL: true });
    return { engineName: name };
  },

  /** Live analysis: streams lines until `movetimeMs` runs out or it is cancelled. */
  async analyze(params: { fen: string; multipv: number; threads: number; hashMb: number; movetimeMs?: number }, ctx) {
    await configureEngine(params.threads, params.hashMb);
    try {
      await requireEngine().search(
        { fen: params.fen, multipv: params.multipv, limit: params.movetimeMs ? { movetimeMs: params.movetimeMs } : {} },
        { signal: ctx.signal, onUpdate: (lines: SearchLine[], depth: number) => ctx.emit({ lines, depth }) },
      );
    } catch (err) {
      if (!ctx.signal.aborted) throw err;
    }
    return null;
  },

  traps: (params: TrapsRequest, ctx) => runTraps(params, ctx),

  async maia(params: { requests: HumanModelRequest[] }, ctx): Promise<HumanPrediction[]> {
    return requireMaia().predict(params.requests, { signal: ctx.signal });
  },

  /** Repeats the trap search N times on one position to measure Stockfish noise. */
  async noise(params: { fen: string; history: string[]; params: TrapParams; runs: number }, ctx) {
    const runs: TrapAnalysis[] = [];
    for (let i = 0; i < params.runs; i++) {
      const a = await runTraps({ fen: params.fen, history: params.history, params: params.params, fresh: true, silent: true }, ctx);
      runs.push(a);
      ctx.emit({ done: i + 1, total: params.runs });
    }
    const objective = new Map<string, number[]>();
    const replies = new Map<string, number[]>();
    for (const a of runs) {
      for (const c of a.candidates) {
        objective.set(c.move, [...(objective.get(c.move) ?? []), c.objectiveScore]);
        for (const r of c.replies ?? []) {
          const k = `${c.move} ${r.move}`;
          replies.set(k, [...(replies.get(k) ?? []), r.score]);
        }
      }
    }
    const mode = <T,>(xs: T[]) => {
      const counts = new Map<T, number>();
      for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
      return Math.max(...counts.values()) / xs.length;
    };
    const objStats = [...objective].map(([move, v]) => ({ move, ...stats(v) }));
    const replyStats = [...replies].map(([key, v]) => ({ key, ...stats(v) }));
    return {
      fen: params.fen,
      runs: params.runs,
      objective: objStats,
      replies: replyStats,
      maxObjectiveSd: Math.max(0, ...objStats.filter((s) => s.n > 1).map((s) => s.sd)),
      maxReplySd: Math.max(0, ...replyStats.filter((s) => s.n > 1).map((s) => s.sd)),
      verdictStability: mode(runs.map((r) => r.verdict)),
      trapStability: mode(runs.map((r) => r.trap?.move ?? '-')),
      verdicts: runs.map((r) => r.verdict),
      traps: runs.map((r) => r.trap?.move ?? null),
    };
  },

  /** How much Maia's policy for the human changes with the engine's Elo. */
  async eloSensitivity(
    params: { positions: Array<{ fen: string; history: string[] }>; eloHuman: number; engineEloA: number; engineEloB: number },
    ctx,
  ) {
    const m = requireMaia();
    const mk = (oppoElo: number) => params.positions.map((p) => ({ ...p, selfElo: params.eloHuman, oppoElo }));
    const a = await m.predict(mk(params.engineEloA), { signal: ctx.signal });
    const b = await m.predict(mk(params.engineEloB), { signal: ctx.signal });
    const per = a.map((pa, i) => {
      const qb = new Map(b[i].moves.map((x) => [x.move, x.p]));
      let tv = 0;
      let kl = 0;
      for (const { move, p } of pa.moves) {
        const q = qb.get(move) ?? 0;
        tv += Math.abs(p - q) / 2;
        if (p > 0) kl += p * Math.log(p / Math.max(q, 1e-12));
      }
      return { fen: params.positions[i].fen, tv, kl, topA: pa.moves[0]?.move, topB: b[i].moves[0]?.move };
    });
    const tvs = per.map((x) => x.tv);
    return {
      n: per.length,
      engineEloA: params.engineEloA,
      engineEloB: params.engineEloB,
      eloHuman: params.eloHuman,
      meanTv: tvs.reduce((s, x) => s + x, 0) / Math.max(1, per.length),
      maxTv: Math.max(0, ...tvs),
      meanKl: per.reduce((s, x) => s + x.kl, 0) / Math.max(1, per.length),
      topMoveChangeRate: per.filter((x) => x.topA !== x.topB).length / Math.max(1, per.length),
      positions: per,
    };
  },
});
