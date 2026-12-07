/**
 * Local persistence (IndexedDB via Dexie): trap analysis cache and local
 * metrics. Nothing is sent to any server.
 */
import Dexie, { type EntityTable } from 'dexie';
import type { TrapAnalysis } from '@practical-chances/core';

export interface TrapCacheRow {
  key: string;
  analysis: TrapAnalysis;
  createdAt: number;
}

/** One row per trap analysis run (cache hits included), for the metrics panel. */
export interface AnalysisRow {
  id?: number;
  createdAt: number;
  fen: string;
  paramsHash: string;
  cacheHit: boolean;
  verdict: TrapAnalysis['verdict'];
  notFoundReason?: TrapAnalysis['notFoundReason'];
  naturalTrap: boolean;
  metrics: TrapAnalysis['metrics'];
  /** Metrics of the chosen trap, if any. */
  trap?: { move: string; cost: number; gain: number; fallProbability: number; severity: number };
  /** Root depth reached. */
  rootDepth: number;
  /** Maia mass covered for each evaluated candidate. */
  coveredMass: number[];
}

export type EventKind = 'environment' | 'download' | 'init' | 'noise' | 'elo-sensitivity' | 'maia-precision';

export interface EventRow {
  id?: number;
  createdAt: number;
  kind: EventKind;
  data: unknown;
}

export const db = new Dexie('practical-chances') as Dexie & {
  trapCache: EntityTable<TrapCacheRow, 'key'>;
  analyses: EntityTable<AnalysisRow, 'id'>;
  events: EntityTable<EventRow, 'id'>;
};

db.version(1).stores({
  trapCache: 'key, createdAt',
  analyses: '++id, createdAt',
  events: '++id, kind, createdAt',
});

export function recordEvent(kind: EventKind, data: unknown): Promise<unknown> {
  return db.events.add({ kind, data, createdAt: Date.now() });
}

export async function exportMetrics(): Promise<unknown> {
  return {
    exportedAt: new Date().toISOString(),
    analyses: await db.analyses.toArray(),
    events: await db.events.toArray(),
  };
}

export async function clearMetrics(): Promise<void> {
  await Promise.all([db.analyses.clear(), db.events.clear()]);
}
