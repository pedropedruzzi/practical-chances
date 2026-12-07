/**
 * AI coach conversations, one per position (base FEN + path). The first question
 * in a position starts a new claude session that carries the questions and answers
 * of the earlier positions on the same line (never the tool calls); follow-ups in
 * the same position resume that session. Answers stream in as they are written,
 * and the conversations are saved with the rest of the UI state. See docs/coach.md.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import * as tree from '@/lib/tree.ts';
import type { Path, TreeNode } from '@/lib/tree.ts';
import type { CoachCarryItem, CoachEvent, CoachRequest } from '@/lib/coach-protocol.ts';
import { useAnalysis } from '@/state/analysis.ts';
import { persistOptions } from '@/state/persist.ts';
import { useLocale } from '@/i18n/index.ts';

/** What the model is doing while it answers. */
export type CoachActivity = { kind: 'thinking' } | { kind: 'tool'; name: string } | { kind: 'writing' };

export interface CoachExchange {
  id: string;
  /** Undefined for the default request. */
  question?: string;
  /** `stopped`: by the user, or by a reload while answering. */
  status: 'pending' | 'done' | 'error' | 'stopped';
  startedAt: number;
  /** While pending: the text being written since the last tool call. */
  draft?: string;
  activity?: CoachActivity;
  /** Tool calls so far. */
  tools?: number;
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
  /** Stops the answer being written in the current position. */
  stop(): void;
  /** Forgets the conversation of the current position. */
  reset(): void;
}

/** Budget for the carried history, in characters (oldest exchanges are dropped first). */
const HISTORY_CHARS = 24_000;

const LANGUAGE = { en: 'English', 'pt-BR': 'Brazilian Portuguese' } as const;

/** Requests in flight, by exchange id (not state: they cannot be saved). */
const inFlight = new Map<string, AbortController>();

/**
 * Set when the page starts unloading: the browser then aborts the requests in
 * flight, and those failures must not be saved as errors (the exchange stays
 * pending and is restored as stopped).
 */
let unloading = false;
addEventListener('beforeunload', () => (unloading = true));

export function threadKey(baseFen: string, path: Path): string {
  return `${baseFen}|${path.join(' ')}`;
}

export function currentThreadKey(): string {
  const { root, path } = useAnalysis.getState();
  return threadKey(root.fen, path);
}

type Saved = Pick<CoachState, 'threads'>;

export const useCoach = create<CoachState>()(
  persist(
    (set, get) => {
      /** Updates one exchange (and optionally its thread); a no-op if the thread was reset meanwhile. */
      const patch = (key: string, id: string, f: (e: CoachExchange) => CoachExchange, thread?: Partial<CoachThread>) => {
        const t = get().threads[key];
        if (!t) return;
        set({ threads: { ...get().threads, [key]: { ...t, ...thread, exchanges: t.exchanges.map((e) => (e.id === id ? f(e) : e)) } } });
      };

      return {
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

          const id = crypto.randomUUID();
          const exchange: CoachExchange = { id, question: request.question, status: 'pending', startedAt: Date.now() };
          const thread: CoachThread = existing ?? { baseFen: root.fen, path: [...path], carried: history?.length, exchanges: [] };
          set({ threads: { ...get().threads, [key]: { ...thread, exchanges: [...thread.exchanges, exchange] } } });

          const controller = new AbortController();
          inFlight.set(id, controller);
          let finished = false;
          const onEvent = (ev: CoachEvent) => {
            switch (ev.type) {
              case 'thinking':
                return patch(key, id, (e) => ({ ...e, activity: { kind: 'thinking' } }));
              case 'tool':
                // Text written before a tool call is a preamble, not the answer.
                return patch(key, id, (e) => ({ ...e, draft: undefined, activity: { kind: 'tool', name: ev.name }, tools: (e.tools ?? 0) + 1 }));
              case 'text':
                return patch(key, id, (e) => ({ ...e, draft: (e.draft ?? '') + ev.delta, activity: { kind: 'writing' } }));
              case 'done':
                finished = true;
                return patch(
                  key,
                  id,
                  (e) => ({ ...e, status: 'done', answer: ev.answer, draft: undefined, activity: undefined, costUsd: ev.costUsd, durationMs: ev.durationMs }),
                  { sessionId: ev.sessionId },
                );
              case 'error':
                // A failed first call leaves no usable session: the next question starts a new one.
                finished = true;
                return patch(key, id, (e) => ({ ...e, status: 'error', error: ev.error, draft: undefined, activity: undefined }));
            }
          };
          void stream(request, controller.signal, onEvent)
            .catch((err: Error) => {
              if (!controller.signal.aborted && !unloading) onEvent({ type: 'error', error: err.message });
            })
            .finally(() => {
              inFlight.delete(id);
              if (unloading) return;
              if (controller.signal.aborted) patch(key, id, (e) => ({ ...e, status: 'stopped', draft: undefined, activity: undefined }));
              else if (!finished) onEvent({ type: 'error', error: 'The connection closed before the answer.' });
            });
        },
        stop() {
          const t = get().threads[currentThreadKey()];
          for (const e of t?.exchanges ?? []) if (e.status === 'pending') inFlight.get(e.id)?.abort();
        },
        reset() {
          get().stop();
          const { [currentThreadKey()]: _, ...rest } = get().threads;
          set({ threads: rest });
        },
      };
    },
    persistOptions<CoachState, Saved>('coach', {
      partialize: ({ threads }) => ({ threads }),
      // An answer in progress at reload is lost (the server stops when the page goes away).
      merge: (saved, current) => {
        const threads = (saved as Saved | undefined)?.threads ?? {};
        for (const t of Object.values(threads)) {
          t.exchanges = t.exchanges.map((e) => (e.status === 'pending' ? { ...e, status: 'stopped', draft: undefined, activity: undefined } : e));
        }
        return { ...current, threads };
      },
    }),
  ),
);

/** POSTs the request and calls `onEvent` for each NDJSON line of the answer. */
async function stream(request: CoachRequest, signal: AbortSignal, onEvent: (ev: CoachEvent) => void): Promise<void> {
  const r = await fetch('/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!r.body || !r.headers.get('Content-Type')?.includes('ndjson')) {
    const text = await r.text();
    throw new Error(`HTTP ${r.status}: ${text.slice(0, 300)}`);
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const emit = (line: string) => {
    if (line.trim()) onEvent(JSON.parse(line) as CoachEvent);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      emit(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
  }
  emit(buffer);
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
