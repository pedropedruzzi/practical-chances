import { INITIAL_FEN, makeStandardUci } from '@practical-chances/core';
import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { ChildNode, defaultHeaders, makePgn, Node, parsePgn, startingPosition, type PgnNodeData } from 'chessops/pgn';
import { parseSan } from 'chessops/san';
import { addMove, newTree, type TreeNode } from './tree.ts';
import { t } from '@/i18n/index.ts';

export interface ImportResult {
  root: TreeNode;
  headers: Map<string, string>;
}

/** Imports the first game of a PGN, with its variations. Comments are dropped. */
export function importPgn(text: string): ImportResult {
  const games = parsePgn(text);
  if (games.length === 0) throw new Error(t().pgn.noGame);
  const game = games[0];
  const start = startingPosition(game.headers);
  if (start.isErr) throw new Error(t().pgn.invalidStart(start.error.message));
  if (!(start.value instanceof Chess)) throw new Error(t().pgn.onlyStandard);
  const root = newTree(makeFen(start.value.toSetup()));

  const walk = (pgnNode: Node<PgnNodeData>, path: string[], pos: Chess) => {
    for (const child of pgnNode.children) {
      const move = parseSan(pos, child.data.san);
      if (!move) throw new Error(t().pgn.illegalMove(child.data.san));
      const uci = makeStandardUci(pos, move);
      const next = pos.clone();
      next.play(move);
      const childPath = addMove(root, path, uci)!;
      walk(child, childPath, next);
    }
  };
  walk(game.moves, [], start.value);
  if (root.children.length === 0 && game.headers.size === 0) throw new Error(t().pgn.noMoves);
  return { root, headers: game.headers };
}

/** Exports the tree as PGN with all variations. */
export function exportPgn(root: TreeNode, headers: Map<string, string> = defaultHeaders()): string {
  const h = new Map(headers);
  if (root.fen !== INITIAL_FEN) {
    h.set('SetUp', '1');
    h.set('FEN', root.fen);
  }
  const build = (node: TreeNode, into: Node<PgnNodeData>) => {
    for (const child of node.children) {
      const c = new ChildNode<PgnNodeData>({ san: child.san! });
      into.children.push(c);
      build(child, c);
    }
  };
  const moves = new Node<PgnNodeData>();
  build(root, moves);
  return makePgn({ headers: h, moves });
}

/** Validates a FEN for standard chess; returns the normalized FEN or an error message. */
export function validateFen(fen: string): { fen: string } | { error: string } {
  const setup = parseFen(fen.trim());
  if (setup.isErr) return { error: t().pgn.invalidFen(setup.error.message) };
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return { error: t().pgn.illegalPosition(pos.error.message) };
  return { fen: makeFen(pos.value.toSetup()) };
}
