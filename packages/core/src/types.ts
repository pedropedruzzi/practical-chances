/**
 * Engine-agnostic interfaces. The browser adapters live in
 * `@practical-chances/engines-web`; native adapters (Stockfish binary +
 * onnxruntime-node) can implement the same contracts later.
 */

/** Win/draw/loss in per mille (sums to 1000), from the side to move's perspective. */
export interface Wdl {
  win: number;
  draw: number;
  loss: number;
}

export interface SearchLimit {
  movetimeMs?: number;
  nodes?: number;
  depth?: number;
}

export interface SearchRequest {
  /** Root position. */
  fen: string;
  /** UCI moves played from `fen` before searching (standard castling notation, e.g. e1g1). */
  moves?: string[];
  multipv: number;
  /** Restrict the root to these moves (UCI `go searchmoves`). */
  searchmoves?: string[];
  limit: SearchLimit;
}

export interface SearchLine {
  /** 1-based MultiPV index. */
  multipv: number;
  /** Principal variation in UCI, starting with the root move of this line. */
  pv: string[];
  depth: number;
  seldepth?: number;
  /** WDL from the perspective of the side to move in the searched position. */
  wdl: Wdl;
  /** Centipawns from the side to move's perspective (display only). */
  cp?: number;
  /** Mate in N from the side to move's perspective (negative: getting mated). */
  mate?: number;
  nodes?: number;
}

export interface SearchResult {
  lines: SearchLine[];
  depth: number;
  nodes: number;
  nps: number;
  timeMs: number;
}

export interface SearchOptions {
  signal?: AbortSignal;
  /** Called with the current best set of lines while the search runs. */
  onUpdate?: (lines: SearchLine[], depth: number) => void;
}

export interface SearchEngine {
  /** Identifies the engine build and its network(s), used in cache keys. */
  readonly id: string;
  search(request: SearchRequest, options?: SearchOptions): Promise<SearchResult>;
}

export interface HumanModelRequest {
  fen: string;
  /** Prior positions as FENs, oldest first, excluding `fen`. Up to 8 are used. */
  history?: string[];
  /** Elo of the player to move. */
  selfElo: number;
  /** Elo of the opponent. */
  oppoElo: number;
}

export interface HumanMoveProbability {
  /** UCI, standard castling notation. */
  move: string;
  p: number;
}

export interface HumanPrediction {
  /** Legal moves with probabilities (masked to legal moves and renormalized), sorted by p descending. */
  moves: HumanMoveProbability[];
  /** Value head of the model, side to move's perspective, per mille. */
  wdl?: Wdl;
}

export interface HumanModel {
  /** Identifies the model and its precision, used in cache keys. */
  readonly id: string;
  predict(requests: HumanModelRequest[], options?: { signal?: AbortSignal }): Promise<HumanPrediction[]>;
}
