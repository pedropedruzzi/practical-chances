/**
 * AI coach conversations, one per position (base FEN + path). The first question
 * in a position starts a new claude session that carries the questions and answers
 * of the earlier positions on the same line (never the tool calls); follow-ups in
 * the same position resume that session. See docs/coach.md.
 */
import { create } from 'zustand';
import * as tree from '@/lib/tree.ts';
import type { Path, TreeNode } from '@/lib/tree.ts';
import type { CoachCarryItem, CoachRequest, CoachResponse } from '@/lib/coach-protocol.ts';
import { useAnalysis } from '@/state/analysis.ts';
import { useLocale } from '@/i18n/index.ts';

export interface CoachExchange {
  id: string;
  /** Undefined for the default request. */
  question?: string;
  status: 'pending' | 'done' | 'error';
  startedAt: number;
  answer?: string;
  error?: string;
  costUsd?: number;
  durationMs?: number;
}

export interface CoachThread {
  baseFen: string;
  path: Path;
  /** Set once the first answer arrives. */
  sessionId?: string;
  /** Exchanges from earlier positions sent when the session started. */
  carried?: number;
  exchanges: CoachExchange[];
}

interface CoachState {
  threads: Record<string, CoachThread>;
  ask(question?: string): void;
  /** Forgets the conversation of the current position. */
  reset(): void;
}

/** Budget for the carried history, in characters (oldest exchanges are dropped first). */
const HISTORY_CHARS = 24_000;

const LANGUAGE = { en: 'English', 'pt-BR': 'Brazilian Portuguese' } as const;

export function threadKey(baseFen: string, path: Path): string {
  return `${baseFen}|${path.join(' ')}`;
}

export function currentThreadKey(): string {
  const { root, path } = useAnalysis.getState();
  return threadKey(root.fen, path);
}

export const useCoach = create<CoachState>((set, get) => ({
  threads: {},
  ask(question) {
    const { root, path } = useAnalysis.getState();
    const key = threadKey(root.fen, path);
    const existing = get().threads[key];
    if (existing?.exchanges.some((e) => e.status === 'pending')) return;

    const nodes = tree.nodeList(root, path);
    const node = nodes[nodes.length - 1];
    const before = nodes[nodes.length - 2];
    const history = existing?.sessionId ? undefined : carryHistory(get().threads, root, path);
    const request: CoachRequest = {
      baseFen: root.fen,
      line: lineLabel(nodes),
      lastMove: before && { label: moveLabel(node), san: node.san!, uci: node.uci!, fenBefore: before.fen },
      fen: node.fen,
      question: question?.trim() || undefined,
      language: LANGUAGE[useLocale.getState().locale],
      sessionId: existing?.sessionId,
      history,
    };

    const exchange: CoachExchange = { id: crypto.randomUUID(), question: request.question, status: 'pending', startedAt: Date.now() };
    const thread: CoachThread = existing ?? { baseFen: root.fen, path: [...path], carried: history?.length, exchanges: [] };
    set({ threads: { ...get().threads, [key]: { ...thread, exchanges: [...thread.exchanges, exchange] } } });

    void post(request).then((res) => {
      const t = get().threads[key];
      if (!t) return; // reset while answering
      const done: CoachExchange = res.ok
        ? { ...exchange, status: 'done', answer: res.answer, costUsd: res.costUsd, durationMs: res.durationMs }
        : { ...exchange, status: 'error', error: res.error };
      // A failed first call leaves no usable session: the next question starts a new one.
      const sessionId = res.ok ? res.sessionId : t.sessionId;
      set({
        threads: {
          ...get().threads,
          [key]: { ...t, sessionId, exchanges: t.exchanges.map((e) => (e.id === exchange.id ? done : e)) },
        },
      });
    });
  },
  reset() {
    const { [currentThreadKey()]: _, ...rest } = get().threads;
    set({ threads: rest });
  },
}));

async function post(request: CoachRequest): Promise<CoachResponse> {
  try {
    const r = await fetch('/api/coach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
    const text = await r.text();
    try {
      return JSON.parse(text) as CoachResponse;
    } catch {
      return { ok: false, error: `HTTP ${r.status}: ${text.slice(0, 300)}` };
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Answered exchanges of the positions before this one on the same line (ancestors
 * only, not sibling variations), oldest first, trimmed to HISTORY_CHARS.
 */
function carryHistory(threads: Record<string, CoachThread>, root: TreeNode, path: Path): CoachCarryItem[] | undefined {
  const ancestors = Object.values(threads)
    .filter((t) => t.baseFen === root.fen && t.path.length < path.length && tree.isPrefix(t.path, path))
    .sort((a, b) => a.path.length - b.path.length);
  const items: CoachCarryItem[] = ancestors.flatMap((t) => {
    const node = tree.nodeAt(root, t.path);
    const after = t.path.length ? moveLabel(node) : '';
    return t.exchanges.filter((e) => e.status === 'done').map((e) => ({ after, question: e.question, answer: e.answer! }));
  });
  let total = 0;
  let start = items.length;
  while (start > 0 && total + items[start - 1].answer.length <= HISTORY_CHARS) total += items[--start].answer.length;
  const kept = items.slice(start);
  return kept.length ? kept : undefined;
}

/** "12. Nf3" or "12...Nxe4". */
function moveLabel(node: TreeNode): string {
  return `${tree.moveNumber(node, true)}${node.ply % 2 === 1 ? ' ' : ''}${node.san}`;
}

/** "1. e4 e5 2. Nf3" (or "3...Nc6 4. Bb5" from a base where Black moves). */
function lineLabel(nodes: TreeNode[]): string {
  return nodes
    .slice(1)
    .map((n, i) => {
      const white = n.ply % 2 === 1;
      if (white) return `${tree.moveNumber(n)} ${n.san}`;
      return i === 0 ? `${tree.moveNumber(n, true)}${n.san}` : n.san!;
    })
    .join(' ');
}
