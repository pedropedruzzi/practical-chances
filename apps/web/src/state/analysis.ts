import { create } from 'zustand';
import * as tree from '@/lib/tree.ts';
import type { Path, TreeNode } from '@/lib/tree.ts';

export interface AnalysisState {
  root: TreeNode;
  path: Path;
  /** Bumped on every tree mutation (the tree is mutated in place). */
  version: number;
  orientation: 'white' | 'black';
  headers: Map<string, string>;
  play(uci: string): void;
  goto(path: Path): void;
  prev(): void;
  next(): void;
  first(): void;
  last(): void;
  addLine(from: Path, ucis: string[], select?: boolean): void;
  deleteAt(path: Path): void;
  promote(path: Path, toMainline: boolean): void;
  load(root: TreeNode, headers?: Map<string, string>): void;
  flip(): void;
}

export const useAnalysis = create<AnalysisState>((set, get) => ({
  root: tree.newTree(),
  path: [],
  version: 0,
  orientation: 'white',
  headers: new Map(),
  play(uci) {
    const { root, path, version } = get();
    const next = tree.addMove(root, path, uci);
    if (next) set({ path: next, version: version + 1 });
  },
  goto(path) {
    set({ path });
  },
  prev() {
    const { path } = get();
    if (path.length) set({ path: path.slice(0, -1) });
  },
  next() {
    const { root, path } = get();
    const node = tree.nodeAt(root, path);
    if (node.children[0]) set({ path: [...path, node.children[0].uci!] });
  },
  first() {
    set({ path: [] });
  },
  last() {
    const { root, path } = get();
    set({ path: tree.lineEnd(root, path) });
  },
  addLine(from, ucis, select = true) {
    const { root, version } = get();
    const end = tree.addLine(root, from, ucis);
    set({ version: version + 1, ...(select ? { path: end } : {}) });
  },
  deleteAt(path) {
    const { root, path: current, version } = get();
    tree.deleteAt(root, path);
    set({ version: version + 1, path: tree.isPrefix(path, current) ? path.slice(0, -1) : current });
  },
  promote(path, toMainline) {
    const { root, version } = get();
    tree.promote(root, path, toMainline);
    set({ version: version + 1 });
  },
  load(root, headers = new Map()) {
    set({ root, headers, path: [], version: get().version + 1 });
  },
  flip() {
    set({ orientation: get().orientation === 'white' ? 'black' : 'white' });
  },
}));

export function currentNode(s: Pick<AnalysisState, 'root' | 'path'>): TreeNode {
  return tree.nodeAt(s.root, s.path);
}
