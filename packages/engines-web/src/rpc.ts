/**
 * Minimal RPC over postMessage with streaming events and cancellation.
 */

interface Endpoint {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

type Inbound =
  | { kind: 'call'; id: number; method: string; params: unknown }
  | { kind: 'cancel'; id: number };

type Outbound =
  | { kind: 'event'; id: number; data: unknown }
  | { kind: 'result'; id: number; result: unknown }
  | { kind: 'error'; id: number; message: string; aborted: boolean };

export interface HandlerContext {
  signal: AbortSignal;
  emit(data: unknown): void;
}

export type Handler = (params: never, ctx: HandlerContext) => Promise<unknown>;

export function isAbortError(err: unknown): boolean {
  return (err as { name?: string })?.name === 'AbortError';
}

export function serveRpc(endpoint: Endpoint, handlers: Record<string, Handler>): void {
  const running = new Map<number, AbortController>();
  endpoint.addEventListener('message', (e: MessageEvent<Inbound>) => {
    const msg = e.data;
    if (msg?.kind === 'cancel') {
      running.get(msg.id)?.abort();
      return;
    }
    if (msg?.kind !== 'call') return;
    const handler = handlers[msg.method];
    const post = (m: Outbound) => endpoint.postMessage(m);
    if (!handler) {
      post({ kind: 'error', id: msg.id, message: `unknown method ${msg.method}`, aborted: false });
      return;
    }
    const controller = new AbortController();
    running.set(msg.id, controller);
    handler(msg.params as never, { signal: controller.signal, emit: (data) => post({ kind: 'event', id: msg.id, data }) })
      .then((result) => post({ kind: 'result', id: msg.id, result }))
      .catch((err) =>
        post({
          kind: 'error',
          id: msg.id,
          message: String((err as Error)?.message ?? err),
          aborted: controller.signal.aborted || isAbortError(err),
        }),
      )
      .finally(() => running.delete(msg.id));
  });
}

export class RpcClient {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; onEvent?: (d: unknown) => void }>();

  constructor(private endpoint: Endpoint) {
    endpoint.addEventListener('message', (e: MessageEvent<Outbound>) => {
      const msg = e.data;
      const p = msg && this.pending.get(msg.id);
      if (!p) return;
      if (msg.kind === 'event') p.onEvent?.(msg.data);
      else if (msg.kind === 'result') {
        this.pending.delete(msg.id);
        p.resolve(msg.result);
      } else if (msg.kind === 'error') {
        this.pending.delete(msg.id);
        p.reject(msg.aborted ? new DOMException(msg.message, 'AbortError') : new Error(msg.message));
      }
    });
  }

  call<T>(method: string, params: unknown, options: { signal?: AbortSignal; onEvent?: (data: never) => void } = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onEvent: options.onEvent as (d: unknown) => void });
      options.signal?.addEventListener('abort', () => this.endpoint.postMessage({ kind: 'cancel', id }), { once: true });
      this.endpoint.postMessage({ kind: 'call', id, method, params });
    });
  }
}
