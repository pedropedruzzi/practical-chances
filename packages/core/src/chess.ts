import { Chess, castlingSide, normalizeMove } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { makeSquare, parseUci } from 'chessops/util';
import type { Move, NormalMove } from 'chessops/types';

export const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function positionFromFen(fen: string): Chess {
  return Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
}

/** Parses a UCI move in either castling notation (e1g1 or e1h1) and checks legality. */
export function parseLegalUci(pos: Chess, uci: string): Move | undefined {
  const move = parseUci(uci);
  if (!move) return undefined;
  const normalized = normalizeMove(pos, move);
  return pos.isLegal(normalized) ? normalized : undefined;
}

/** UCI in standard notation: castling as king two squares (e1g1), as UCI engines and Maia expect. */
export function makeStandardUci(pos: Chess, move: Move): string {
  if (!('from' in move)) throw new Error('drops are not supported');
  const side = castlingSide(pos, move);
  let to = move.to;
  if (side) {
    const rank = move.from >> 3;
    to = rank * 8 + (side === 'a' ? 2 : 6);
  }
  return makeSquare(move.from) + makeSquare(to) + (move.promotion ? promotionChar(move.promotion) : '');
}

function promotionChar(role: NonNullable<NormalMove['promotion']>): string {
  return { queen: 'q', rook: 'r', bishop: 'b', knight: 'n', king: 'k', pawn: 'p' }[role];
}

/** Applies UCI moves to a FEN and returns the resulting FEN. Throws on an illegal move. */
export function fenAfterMoves(fen: string, moves: string[]): string {
  const pos = positionFromFen(fen);
  for (const uci of moves) {
    const move = parseLegalUci(pos, uci);
    if (!move) throw new Error(`illegal move ${uci} in ${makeFen(pos.toSetup())}`);
    pos.play(move);
  }
  return makeFen(pos.toSetup());
}

/** All legal moves in standard UCI. */
export function legalUcis(fen: string): string[] {
  const pos = positionFromFen(fen);
  const out: string[] = [];
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const piece = pos.board.get(from);
      const promotes = piece?.role === 'pawn' && (to >> 3 === 7 || to >> 3 === 0);
      if (promotes) {
        for (const promotion of ['queen', 'rook', 'bishop', 'knight'] as const) {
          out.push(makeStandardUci(pos, { from, to, promotion }));
        }
      } else {
        const uci = makeStandardUci(pos, { from, to });
        // allDests lists castling as king→rook; skip the king's two-square duplicate if any.
        if (!out.includes(uci)) out.push(uci);
      }
    }
  }
  return out;
}

/** SAN of a UCI move in a position, or the UCI itself if it is illegal. */
export function uciToSan(fen: string, uci: string): string {
  const pos = positionFromFen(fen);
  const move = parseLegalUci(pos, uci);
  return move ? makeSan(pos, move) : uci;
}

/** SAN for a whole line of UCI moves, stopping at the first illegal move. */
export function lineToSan(fen: string, moves: string[]): string[] {
  const pos = positionFromFen(fen);
  const out: string[] = [];
  for (const uci of moves) {
    const move = parseLegalUci(pos, uci);
    if (!move) break;
    out.push(makeSan(pos, move));
    pos.play(move);
  }
  return out;
}

export function sideToMove(fen: string): 'white' | 'black' {
  return fen.split(' ')[1] === 'b' ? 'black' : 'white';
}

/** FEN without the halfmove clock and fullmove number: the cache key of a position. */
export function fenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

export function isGameOver(fen: string): boolean {
  return positionFromFen(fen).isEnd();
}
