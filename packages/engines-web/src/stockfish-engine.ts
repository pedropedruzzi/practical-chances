import type { SearchEngine, SearchLine, SearchOptions, SearchRequest, SearchResult } from '@practical-chances/core';
import { infoToLine, parseInfo, searchCommands } from './uci.ts';

/** A UCI line pipe: commands in, output lines out. */
export interface UciTransport {
  send(command: string): void;
  onLine(listener: (line: string) => void): void;
}

function abortError(): DOMException {
  return new DOMException('Search aborted', 'AbortError');
}

/**
 * SearchEngine over a UCI transport. Searches are serialized: a new search
 * waits for the previous one to finish (or be aborted) and for `readyok`.
 */
export class StockfishEngine implements SearchEngine {
  private queue: Promise<unknown> = Promise.resolve();
  private listener: ((line: string) => void) | undefined;

  constructor(
    private transport: UciTransport,
    readonly id: string,
  ) {
    transport.onLine((line) => this.listener?.(line));
  }

  /** Sends `uci`, the options and waits for `readyok`. */
  async init(options: Record<string, string | number | boolean>): Promise<string> {
    let name = '';
    await this.exchange(['uci'], (line) => {
      if (line.startsWith('id name ')) name = line.slice(8);
      return line === 'uciok';
    });
    for (const [key, value] of Object.entries(options)) this.transport.send(`setoption name ${key} value ${value}`);
    await this.ready();
    return name;
  }

  setOption(name: string, value: string | number | boolean): Promise<void> {
    return this.enqueue(async () => {
      this.transport.send(`setoption name ${name} value ${value}`);
      await this.ready();
    });
  }

  search(request: SearchRequest, options: SearchOptions = {}): Promise<SearchResult> {
    return this.enqueue(() => this.run(request, options));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private ready(): Promise<void> {
    return this.exchange(['isready'], (line) => line === 'readyok');
  }

  private exchange(commands: string[], done: (line: string) => boolean): Promise<void> {
    return new Promise((resolve) => {
      this.listener = (line) => {
        if (done(line)) {
          this.listener = undefined;
          resolve();
        }
      };
      for (const c of commands) this.transport.send(c);
    });
  }

  private async run(request: SearchRequest, { signal, onUpdate }: SearchOptions): Promise<SearchResult> {
    if (signal?.aborted) throw abortError();
    await this.ready();
    if (signal?.aborted) throw abortError();
    const start = performance.now();
    const lines = new MultiPvCollector(request.multipv);
    let depth = 0;
    let nodes = 0;
    let nps = 0;
    let stopped = false;

    await new Promise<void>((resolve) => {
      const onAbort = () => {
        if (!stopped) {
          stopped = true;
          this.transport.send('stop');
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.listener = (raw) => {
        if (raw.startsWith('bestmove')) {
          signal?.removeEventListener('abort', onAbort);
          this.listener = undefined;
          resolve();
          return;
        }
        const info = parseInfo(raw);
        if (!info) return;
        if (info.nodes !== undefined) nodes = info.nodes;
        if (info.nps !== undefined) nps = info.nps;
        const line = infoToLine(info);
        if (!line) return;
        lines.add(line);
        if (line.multipv === 1) depth = Math.max(depth, line.depth);
        onUpdate?.(lines.result(), depth);
      };
      for (const c of searchCommands(request)) this.transport.send(c);
    });

    if (signal?.aborted) throw abortError();
    return { lines: lines.result(), depth, nodes, nps, timeMs: performance.now() - start };
  }
}

/**
 * Collects MultiPV lines across iterations. Stockfish reports the slots of
 * each depth one by one, so when an iteration is interrupted only its first
 * slots are new: the result is those, followed by the moves of the last
 * complete iteration that they did not cover, renumbered.
 */
export class MultiPvCollector {
  private previous: SearchLine[] = [];
  private current = new Map<number, SearchLine>();
  private currentDepth = 0;

  constructor(private multipv: number) {}

  add(line: SearchLine): void {
    if (line.multipv === 1 && this.current.size > 0 && line.depth > this.currentDepth) {
      this.previous = this.result();
      this.current = new Map();
    }
    if (line.multipv === 1) this.currentDepth = line.depth;
    this.current.set(line.multipv, line);
  }

  result(): SearchLine[] {
    const fresh = [...this.current.values()].sort((a, b) => a.multipv - b.multipv);
    const seen = new Set<string>();
    const out: SearchLine[] = [];
    for (const l of [...fresh, ...this.previous]) {
      if (seen.has(l.pv[0])) continue;
      seen.add(l.pv[0]);
      out.push({ ...l, multipv: out.length + 1 });
      if (out.length >= this.multipv) break;
    }
    return out;
  }
}
