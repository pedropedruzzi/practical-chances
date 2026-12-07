import { fenAfterMoves, fenKey } from '../src/chess.ts';
import type {
  HumanModel,
  HumanModelRequest,
  HumanPrediction,
  SearchEngine,
  SearchLine,
  SearchRequest,
  SearchResult,
  Wdl,
} from '../src/types.ts';

/** WDL from an expected score, all decisive (draw = 0) so E maps exactly. */
export function wdlFor(score: number): Wdl {
  const win = Math.round(score * 1000);
  return { win, draw: 0, loss: 1000 - win };
}

/** Default simulated cost of a search to `depth`: 10 ms at depth 10, doubling per ply. */
export const defaultDepthCost = (depth: number) => 10 * 2 ** (depth - 10);

/**
 * A simulated Stockfish: for each position (by FEN key) a table of move →
 * expected score for the side to move. Searches return the moves sorted by
 * score, limited by MultiPV and searchmoves. A virtual clock advances by the
 * requested movetime, or by `depthCost(depth)` for depth-limited searches.
 * `deepTable` overrides `table` for searches at or beyond `deepFrom` plies.
 */
export class FakeEngine implements SearchEngine {
  readonly id = 'fake-sf';
  readonly requests: SearchRequest[] = [];
  constructor(
    private table: Record<string, Record<string, number>>,
    private clock?: { t: number },
    private depthCost: (depth: number) => number = defaultDepthCost,
    private deep?: { from: number; table: Record<string, Record<string, number>> },
  ) {}

  async search(request: SearchRequest, options?: { signal?: AbortSignal }): Promise<SearchResult> {
    this.requests.push(request);
    if (options?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const fen = fenAfterMoves(request.fen, request.moves ?? []);
    const reqDepth = request.limit.depth ?? 20;
    const table = this.deep && reqDepth >= this.deep.from ? { ...this.table, ...this.deep.table } : this.table;
    const moves = table[fenKey(fen)];
    if (!moves) throw new Error(`no fake data for ${fen}`);
    let entries = Object.entries(moves);
    if (request.searchmoves) entries = entries.filter(([m]) => request.searchmoves!.includes(m));
    entries.sort((a, b) => b[1] - a[1]);
    const lines: SearchLine[] = entries.slice(0, request.multipv).map(([move, score], i) => ({
      multipv: i + 1,
      pv: [move],
      depth: reqDepth,
      wdl: wdlFor(score),
      cp: Math.round((score - 0.5) * 400),
    }));
    const timeMs = request.limit.movetimeMs ?? this.depthCost(reqDepth);
    if (this.clock) this.clock.t += timeMs;
    return { lines, depth: reqDepth, nodes: 1000, nps: 1_000_000, timeMs };
  }
}

/** A simulated Maia: for each position, a table of move → probability. */
export class FakeHuman implements HumanModel {
  readonly id = 'fake-maia';
  readonly requests: HumanModelRequest[][] = [];
  constructor(private table: Record<string, Record<string, number>>) {}

  async predict(requests: HumanModelRequest[]): Promise<HumanPrediction[]> {
    this.requests.push(requests);
    return requests.map((r) => {
      const moves = this.table[fenKey(r.fen)];
      if (!moves) throw new Error(`no fake policy for ${r.fen}`);
      return {
        moves: Object.entries(moves)
          .map(([move, p]) => ({ move, p }))
          .sort((a, b) => b.p - a.p),
      };
    });
  }
}
