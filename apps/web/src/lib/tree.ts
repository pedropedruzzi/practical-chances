/**
 * Game tree with variations. A node's children are ordered: the first child
 * is the main continuation, the others are variations. A path is the list
 * of UCI moves from the root (moves are unique among siblings).
 */
import { fenAfterMoves, INITIAL_FEN, positionFromFen, parseLegalUci, makeStandardUci } from '@practical-chances/core';
import { makeFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';

export interface TreeNode {
  ply: number;
  fen: string;
  /** Move that led here (standard UCI); undefined at the root. */
  uci?: string;
  san?: string;
  children: TreeNode[];
  /** Marks set by tools (e.g. bot trap-setting moves later). */
  glyph?: string;
}

export type Path = string[];

export function newTree(fen: string = INITIAL_FEN): TreeNode {
  const ply = plyFromFen(fen);
  return { ply, fen, children: [] };
}

function plyFromFen(fen: string): number {
  const parts = fen.split(' ');
  const fullmove = Number(parts[5] ?? 1) || 1;
  return (fullmove - 1) * 2 + (parts[1] === 'b' ? 1 : 0);
}

/** Nodes from the root to the end of the path (inclusive). Stops at the first missing step. */
export function nodeList(root: TreeNode, path: Path): TreeNode[] {
  const out = [root];
  let node = root;
  for (const uci of path) {
    const next = node.children.find((c) => c.uci === uci);
    if (!next) break;
    out.push(next);
    node = next;
  }
  return out;
}

export function nodeAt(root: TreeNode, path: Path): TreeNode {
  const list = nodeList(root, path);
  return list[list.length - 1];
}

export function pathEquals(a: Path, b: Path): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export function isPrefix(prefix: Path, path: Path): boolean {
  return prefix.length <= path.length && prefix.every((x, i) => x === path[i]);
}

/** Creates the child for a move, or reuses it if it exists. Returns its path, or undefined if illegal. */
export function addMove(root: TreeNode, path: Path, uciIn: string): Path | undefined {
  const parent = nodeAt(root, path);
  const pos = positionFromFen(parent.fen);
  const move = parseLegalUci(pos, uciIn);
  if (!move) return undefined;
  const uci = makeStandardUci(pos, move);
  const existing = parent.children.find((c) => c.uci === uci);
  if (!existing) {
    const san = makeSan(pos, move);
    pos.play(move);
    parent.children.push({ ply: parent.ply + 1, fen: makeFen(pos.toSetup()), uci, san, children: [] });
  }
  return [...path, uci];
}

/** Adds a sequence of moves from a path; returns the path of the last legal one. */
export function addLine(root: TreeNode, path: Path, ucis: string[]): Path {
  let p = path;
  for (const uci of ucis) {
    const next = addMove(root, p, uci);
    if (!next) break;
    p = next;
  }
  return p;
}

/** Path following the main continuation from `path` to the end. */
export function lineEnd(root: TreeNode, path: Path): Path {
  const out = [...path];
  let node = nodeAt(root, path);
  while (node.children.length > 0) {
    node = node.children[0];
    out.push(node.uci!);
  }
  return out;
}

export function mainlinePath(root: TreeNode): Path {
  return lineEnd(root, []);
}

/** Removes the node at `path` and its subtree. */
export function deleteAt(root: TreeNode, path: Path): void {
  if (path.length === 0) return;
  const parent = nodeAt(root, path.slice(0, -1));
  parent.children = parent.children.filter((c) => c.uci !== path[path.length - 1]);
}

/**
 * Promotes the variation containing `path`: the deepest node on the path that
 * is not its parent's main child becomes the main child. With `toMainline`,
 * repeats until the whole path is the main line.
 */
export function promote(root: TreeNode, path: Path, toMainline: boolean): void {
  const nodes = nodeList(root, path);
  for (let i = nodes.length - 1; i >= 1; i--) {
    const parent = nodes[i - 1];
    const idx = parent.children.indexOf(nodes[i]);
    if (idx > 0) {
      parent.children.splice(idx, 1);
      parent.children.unshift(nodes[i]);
      if (!toMainline) return;
    }
  }
}

/** Whether every step of the path follows the main child. */
export function isMainline(root: TreeNode, path: Path): boolean {
  const nodes = nodeList(root, path);
  return nodes.every((n, i) => i === 0 || nodes[i - 1].children[0] === n);
}

/** FENs of the positions before the node at `path`, oldest first (for Maia's history). */
export function historyFens(root: TreeNode, path: Path, max = 7): string[] {
  const list = nodeList(root, path);
  return list.slice(Math.max(0, list.length - 1 - max), list.length - 1).map((n) => n.fen);
}

/** Recomputes a FEN after moves from the root, for validation in tests. */
export function fenAt(root: TreeNode, path: Path): string {
  return fenAfterMoves(root.fen, path);
}

/** Move number label for a node: "12." for White, "12..." for Black. */
export function moveNumber(node: TreeNode, forceBlack = false): string {
  const n = Math.floor((node.ply + 1) / 2);
  const white = node.ply % 2 === 1;
  if (white) return `${n}.`;
  return forceBlack ? `${n}...` : '';
}
