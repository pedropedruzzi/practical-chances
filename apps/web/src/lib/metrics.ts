import type { AnalysisRow } from '@practical-chances/engines-web';

export function quantile(values: number[], q: number): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export interface Summary {
  n: number;
  median?: number;
  p90?: number;
  mean?: number;
}

export function summarize(values: number[]): Summary {
  return {
    n: values.length,
    median: quantile(values, 0.5),
    p90: quantile(values, 0.9),
    mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined,
  };
}

/** Counts per bin over [min, max) with `bins` equal bins (values outside are clamped). */
export function histogram(values: number[], min: number, max: number, bins: number): number[] {
  const out = new Array(bins).fill(0);
  for (const v of values) {
    const i = Math.min(bins - 1, Math.max(0, Math.floor(((v - min) / (max - min)) * bins)));
    out[i]++;
  }
  return out;
}

export function aggregate(rows: AnalysisRow[]) {
  const computed = rows.filter((r) => !r.cacheHit);
  const stage = (name: string) =>
    summarize(computed.flatMap((r) => r.metrics.stages.filter((s) => s.stage === name).map((s) => s.durationMs)));
  const traps = rows.filter((r) => r.trap).map((r) => r.trap!);
  const rate = (xs: AnalysisRow[], pred: (r: AnalysisRow) => boolean) => (xs.length ? xs.filter(pred).length / xs.length : undefined);
  return {
    runs: rows.length,
    computed: computed.length,
    cacheHitRate: rate(rows, (r) => r.cacheHit),
    stages: {
      total: summarize(computed.map((r) => r.metrics.totalMs)),
      root: stage('root'),
      maia: stage('maia'),
      replies: stage('replies'),
      aggregate: stage('aggregate'),
    },
    rootDepth: summarize(computed.map((r) => r.rootDepth)),
    rootNps: summarize(computed.flatMap((r) => r.metrics.searches.filter((s) => s.kind === 'root').map((s) => s.nps))),
    coveredMass: summarize(computed.flatMap((r) => r.coveredMass ?? [])),
    maiaLatency: summarize(computed.flatMap((r) => r.metrics.maiaBatches.map((b) => b.latencyMs))),
    // Analyses recorded before depth levels have no stopReason.
    stoppedByBudgetRate: rate(computed, (r) => r.metrics.stopReason === 'estimate' || r.metrics.stopReason === 'budget'),
    levelDroppedRate: rate(computed, (r) => r.metrics.stopReason === 'budget'),
    rootCoverageOpenRate: rate(computed, (r) => r.metrics.rootCoverageOpen),
    verdicts: {
      found: rate(rows, (r) => r.verdict === 'found'),
      not_found: rate(rows, (r) => r.verdict === 'not_found'),
    },
    naturalTrapRate: rate(rows, (r) => r.naturalTrap),
    candidates: {
      generated: summarize(computed.map((r) => r.metrics.candidatesGenerated)),
      discardedCost: summarize(computed.map((r) => r.metrics.candidatesDiscarded.cost)),
      discardedBand: summarize(computed.map((r) => r.metrics.candidatesDiscarded.band)),
      evaluated: summarize(computed.map((r) => r.metrics.candidatesEvaluated)),
    },
    quality: {
      cost: traps.map((t) => t.cost),
      gain: traps.map((t) => t.gain),
      fallProbability: traps.map((t) => t.fallProbability),
      severity: traps.map((t) => t.severity),
    },
  };
}
