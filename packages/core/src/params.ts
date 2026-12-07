/**
 * Every tunable of the v1 lives in this one versioned object. Its hash goes
 * into cache keys and into every metric and benchmark record. The defaults
 * are starting points for calibration, not requirements.
 */
export const PARAMS_VERSION = 2;

export interface TrapParams {
  /** Elo of the modelled human. */
  elo_human: number;
  /** Elo of the engine side given to Maia (as the opponent's Elo) when predicting the human. */
  engine_elo: number;
  /** MultiPV of the root search. */
  root_multipv: number;
  /** Maximum objective cost, in expected score. */
  max_cost: number;
  /** Minimum gain over the best move against the human. */
  min_gain: number;
  /** Minimum fall probability. */
  min_fall_probability: number;
  /** Loss (for the human) that makes a reply an error reply. */
  error_threshold: number;
  /** Maia probability mass covered per candidate. */
  coverage_mass: number;
  /** Maximum replies per candidate. */
  max_replies: number;
  /** Below this expected score the engine is losing. */
  losing_threshold: number;
  /** Above this expected score the engine is winning. */
  winning_threshold: number;
  /** Maximum accumulated cost per game in bot mode. */
  game_cost_budget: number;
  /**
   * Time budget per position, in milliseconds. The analysis at min_depth always
   * completes; deeper levels run only while they fit in the budget.
   */
  time_budget: number;
  /** Root depth of the first level (reply searches use one ply less). */
  min_depth: number;
  /** Deepest root depth the analysis may reach. */
  max_depth: number;
  /** Below this, a cost counts as zero (benchmark). */
  cost_noise_floor: number;
  /** Stockfish threads; null means hardwareConcurrency − 1. */
  sf_threads: number | null;
  /** Stockfish hash in MB. */
  sf_hash_mb: number;
}

export const DEFAULT_PARAMS: Readonly<TrapParams> = Object.freeze({
  elo_human: 2000,
  engine_elo: 2500,
  root_multipv: 5,
  max_cost: 0.04,
  min_gain: 0.01,
  min_fall_probability: 0.15,
  error_threshold: 0.15,
  coverage_mass: 0.9,
  max_replies: 8,
  losing_threshold: 0.25,
  winning_threshold: 0.75,
  game_cost_budget: 0.15,
  time_budget: 10000,
  min_depth: 16,
  max_depth: 24,
  cost_noise_floor: 0.01,
  sf_threads: null,
  sf_hash_mb: 256,
});

/** Maia-3 was trained on this Elo range. */
export const MAIA_ELO_RANGE = { min: 600, max: 2600 } as const;

export function withDefaults(partial: Partial<TrapParams> = {}): TrapParams {
  return { ...DEFAULT_PARAMS, ...partial };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** cyrb53: a small, fast, non-cryptographic 53-bit string hash. */
export function hashString(input: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** Stable hash of the full configuration, including its version. */
export function hashParams(params: TrapParams): string {
  return hashString(stableStringify({ version: PARAMS_VERSION, ...params }));
}
