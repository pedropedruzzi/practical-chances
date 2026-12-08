/**
 * Opening names for the coach prompt, from Lichess's chess-openings dataset
 * (openings/*.tsv, CC0). A line is named by the deepest named position it
 * reaches, matched by position (board, side to move, castling), so
 * transpositions get the right name. See openings/README.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';

export interface Opening {
  eco: string;
  name: string;
  /** The moves that define it, from the starting position, in PGN. */
  pgn: string;
}

let index: Map<string, Opening> | undefined;

/** Position key: board, side to move and castling (no en passant or move counters). */
function key(pos: Chess): string {
  return makeFen(pos.toSetup()).split(' ').slice(0, 3).join(' ');
}

function load(dir: string): Map<string, Opening> {
  const map = new Map<string, Opening>();
  for (const file of ['a', 'b', 'c', 'd', 'e']) {
    const rows = fs.readFileSync(path.join(dir, `${file}.tsv`), 'utf8').split('\n').slice(1);
    for (const row of rows) {
      const [eco, name, pgn] = row.split('\t');
      if (!pgn) continue;
      const pos = Chess.default();
      const ok = sanMoves(pgn).every((san) => {
        const move = parseSan(pos, san);
        if (move) pos.play(move);
        return Boolean(move);
      });
      // The first name for a position wins, as in the dataset's order.
      if (ok && !map.has(key(pos))) map.set(key(pos), { eco, name, pgn: pgn.trim() });
    }
  }
  return map;
}

/** SAN moves of "1. e4 e5 2. Nf3" or "3...Nd4 4. Nxd4". */
export function sanMoves(line: string): string[] {
  return line
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, ''))
    .filter((t) => t && t !== '*');
}

/** The deepest named position along the line, or undefined (unknown base, or no named position). */
export function findOpening(dir: string, baseFen: string, line: string): Opening | undefined {
  index ??= load(dir);
  const setup = parseFen(baseFen);
  if (setup.isErr) return undefined;
  const start = Chess.fromSetup(setup.value);
  if (start.isErr) return undefined;
  const pos = start.value;
  let found = index.get(key(pos));
  for (const san of sanMoves(line)) {
    const move = parseSan(pos, san);
    if (!move) break;
    pos.play(move);
    found = index.get(key(pos)) ?? found;
  }
  return found;
}
