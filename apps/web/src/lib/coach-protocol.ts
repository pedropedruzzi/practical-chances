/**
 * Contract between the coach panel and the dev-server endpoint POST /api/coach
 * (apps/web/coach/plugin.ts). Types only, shared by both sides.
 */

/** A question and answer from an earlier position on the same line, carried into a new session. */
export interface CoachCarryItem {
  /** Last move of that position, numbered ("12...Nxe4"); empty at the base position. */
  after: string;
  /** The user's question, or undefined for the default request. */
  question?: string;
  answer: string;
}

export interface CoachRequest {
  /** FEN the line starts from (the start position or one set in the editor). */
  baseFen: string;
  /** Numbered SAN from the base to the current position ("1. e4 e5 2. Nf3"); empty at the base. */
  line: string;
  /** Undefined at the base position. */
  lastMove?: { label: string; san: string; uci: string; fenBefore: string };
  fen: string;
  /** Undefined asks the default question: the last move and the ideas for the side to move. */
  question?: string;
  /** Language of the answer, e.g. "Brazilian Portuguese". */
  language: string;
  /** Resumes this position's session; undefined starts a new one. */
  sessionId?: string;
  /** Only for a new session: earlier exchanges on this line, oldest first. */
  history?: CoachCarryItem[];
}

/**
 * The endpoint answers with NDJSON: one event per line while the model works,
 * ending with `done` or `error`.
 */
export type CoachEvent =
  /** The model started thinking. */
  | { type: 'thinking' }
  /** The model called a tool (name without the `mcp__chess__` prefix). */
  | { type: 'tool'; name: string }
  /** Text as it is written. Text written before a tool call is not part of the answer. */
  | { type: 'text'; delta: string }
  | { type: 'done'; answer: string; sessionId: string; costUsd?: number; durationMs?: number; turns?: number }
  | { type: 'error'; error: string; sessionId?: string };
