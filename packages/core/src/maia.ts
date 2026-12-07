/**
 * Maia-3 input encoding and output decoding, runtime-agnostic.
 *
 * Port of maia3-js (MIT), which mirrors CSSLab's Python reference, onto
 * chessops so that the same code serves onnxruntime-web and onnxruntime-node.
 *
 * Inputs : tokens [B, 64, 96] float32, self_elo [B] int64, oppo_elo [B] int64
 * Outputs: logits_move [B, 4352] float32, logits_value [B, 3] float32 ([loss, draw, win])
 */
import type { Chess } from 'chessops/chess';
import type { Role } from 'chessops/types';
import { legalUcis, positionFromFen } from './chess.ts';
import type { HumanModelRequest, HumanPrediction } from './types.ts';

export const MAIA_HISTORY = 8;
export const MAIA_PIECE_DIMS = 12;
export const MAIA_FEATURE_DIM = MAIA_HISTORY * MAIA_PIECE_DIMS; // 96
export const MAIA_TOKENS_PER_POSITION = 64 * MAIA_FEATURE_DIM; // 6144
export const MAIA_NUM_MOVES = 4352;

const ROLE_CHANNEL: Record<Role, number> = { pawn: 0, knight: 1, bishop: 2, rook: 3, queen: 4, king: 5 };
const FILES = 'abcdefgh';
const PROMOTIONS = ['q', 'r', 'b', 'n'];

/**
 * One board as a (64, 12) one-hot matrix, square-major (a1 = 0 … h8 = 63).
 * When Black is to move, the board is mirrored (ranks flipped, colours swapped)
 * so the model always sees White to move.
 */
export function tokenizeBoard(pos: Chess): Float32Array {
  const mirror = pos.turn === 'black';
  const out = new Float32Array(64 * MAIA_PIECE_DIMS);
  for (const square of pos.board.occupied) {
    const piece = pos.board.get(square)!;
    const sq = mirror ? square ^ 56 : square;
    const white = mirror ? piece.color === 'black' : piece.color === 'white';
    out[sq * MAIA_PIECE_DIMS + ROLE_CHANNEL[piece.role] + (white ? 0 : 6)] = 1;
  }
  return out;
}

/**
 * The (64, 96) tensor for up to 8 boards, oldest first with the current one
 * last; fewer than 8 are left-padded with the earliest board.
 */
export function buildHistoryTokens(boards: Chess[]): Float32Array {
  if (boards.length === 0) throw new Error('at least one board is required');
  const recent = boards.slice(-MAIA_HISTORY);
  const perBoard = recent.map(tokenizeBoard);
  const slots = [...Array(MAIA_HISTORY - perBoard.length).fill(perBoard[0]), ...perBoard] as Float32Array[];
  const out = new Float32Array(MAIA_TOKENS_PER_POSITION);
  for (let square = 0; square < 64; square++) {
    for (let slot = 0; slot < MAIA_HISTORY; slot++) {
      const src = slots[slot];
      const s = square * MAIA_PIECE_DIMS;
      const d = square * MAIA_FEATURE_DIM + slot * MAIA_PIECE_DIMS;
      for (let c = 0; c < MAIA_PIECE_DIMS; c++) out[d + c] = src[s + c];
    }
  }
  return out;
}

function squareIndex(name: string): number {
  return (Number(name[1]) - 1) * 8 + FILES.indexOf(name[0]);
}

function mirrorUci(uci: string): string {
  const flip = (sq: string) => sq[0] + String(9 - Number(sq[1]));
  return flip(uci.slice(0, 2)) + flip(uci.slice(2, 4)) + uci.slice(4);
}

/** Index of a white-to-move UCI move in the model's 4352-move vocabulary. */
export function maiaMoveIndex(uci: string): number {
  if (uci.length === 5) {
    const fromFile = FILES.indexOf(uci[0]);
    const toFile = FILES.indexOf(uci[2]);
    return 4096 + 32 * fromFile + 4 * toFile + PROMOTIONS.indexOf(uci[4]);
  }
  return squareIndex(uci.slice(0, 2)) * 64 + squareIndex(uci.slice(2, 4));
}

export interface PreparedMaiaInput {
  tokens: Float32Array;
  selfElo: number;
  oppoElo: number;
  /** Legal moves (caller frame, standard UCI) and their index in the vocabulary. */
  legal: Array<{ move: string; index: number }>;
}

export function prepareMaiaInput(request: HumanModelRequest): PreparedMaiaInput {
  const current = positionFromFen(request.fen);
  const history = (request.history ?? []).slice(-(MAIA_HISTORY - 1)).map(positionFromFen);
  const tokens = buildHistoryTokens([...history, current]);
  const mirror = current.turn === 'black';
  const legal = legalUcis(request.fen).map((move) => ({ move, index: maiaMoveIndex(mirror ? mirrorUci(move) : move) }));
  return { tokens, selfElo: Math.round(request.selfElo), oppoElo: Math.round(request.oppoElo), legal };
}

/** Masked softmax over the legal moves, sorted by probability, plus the value head as WDL. */
export function decodeMaiaOutput(
  prepared: PreparedMaiaInput,
  logitsMove: ArrayLike<number>,
  logitsValue: ArrayLike<number>,
): HumanPrediction {
  let max = -Infinity;
  for (const l of prepared.legal) max = Math.max(max, logitsMove[l.index]);
  const exps = prepared.legal.map((l) => Math.exp(logitsMove[l.index] - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  const moves = prepared.legal.map((l, i) => ({ move: l.move, p: exps[i] / sum })).sort((a, b) => b.p - a.p);
  const vmax = Math.max(logitsValue[0], logitsValue[1], logitsValue[2]);
  const [loss, draw, win] = [0, 1, 2].map((i) => Math.exp(logitsValue[i] - vmax));
  const total = loss + draw + win;
  return { moves, wdl: { win: (1000 * win) / total, draw: (1000 * draw) / total, loss: (1000 * loss) / total } };
}

/** The subset of the onnxruntime API (web or node) that the Maia runner needs. */
export interface OrtLike {
  Tensor: new (type: 'float32' | 'int64', data: Float32Array | BigInt64Array, dims: number[]) => unknown;
}
export interface OrtSessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown }>>;
}

/** Runs a batch of requests through a Maia-3 session in chunks of `maxBatch`. */
export async function runMaiaBatch(
  ort: OrtLike,
  session: OrtSessionLike,
  requests: HumanModelRequest[],
  maxBatch = 64,
): Promise<HumanPrediction[]> {
  const out: HumanPrediction[] = [];
  for (let start = 0; start < requests.length; start += maxBatch) {
    const chunk = requests.slice(start, start + maxBatch).map(prepareMaiaInput);
    const b = chunk.length;
    const tokens = new Float32Array(b * MAIA_TOKENS_PER_POSITION);
    const self = new BigInt64Array(b);
    const oppo = new BigInt64Array(b);
    chunk.forEach((p, i) => {
      tokens.set(p.tokens, i * MAIA_TOKENS_PER_POSITION);
      self[i] = BigInt(p.selfElo);
      oppo[i] = BigInt(p.oppoElo);
    });
    const result = await session.run({
      tokens: new ort.Tensor('float32', tokens, [b, 64, MAIA_FEATURE_DIM]),
      self_elo: new ort.Tensor('int64', self, [b]),
      oppo_elo: new ort.Tensor('int64', oppo, [b]),
    });
    const move = result.logits_move.data as Float32Array;
    const value = result.logits_value.data as Float32Array;
    chunk.forEach((p, i) => {
      out.push(
        decodeMaiaOutput(
          p,
          move.subarray(i * MAIA_NUM_MOVES, (i + 1) * MAIA_NUM_MOVES),
          value.subarray(i * 3, i * 3 + 3),
        ),
      );
    });
  }
  return out;
}
