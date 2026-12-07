import { fenKey } from './chess.ts';
import type { TrapParams } from './params.ts';
import { hashParams } from './params.ts';

/**
 * Cache key of a trap analysis: FEN without move counters + hash of the
 * parameters (which include elo_human and engine_elo) + engine and model versions.
 */
export function trapCacheKey(fen: string, params: TrapParams, engineId: string, humanModelId: string): string {
  return [fenKey(fen), hashParams(params), engineId, humanModelId].join('|');
}
