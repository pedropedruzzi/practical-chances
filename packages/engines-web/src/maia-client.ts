import type { HumanModel, HumanModelRequest, HumanPrediction } from '@practical-chances/core';

interface PortLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

/** HumanModel backed by the Maia worker (directly or through a MessagePort). */
export class MaiaClient implements HumanModel {
  private nextId = 1;
  private pending = new Map<number, { resolve: (p: HumanPrediction[]) => void; reject: (e: unknown) => void }>();
  /** Latency of each batch as reported by the worker. */
  onBatch?: (size: number, latencyMs: number) => void;

  constructor(
    private port: PortLike,
    readonly id: string,
  ) {
    port.addEventListener('message', (e: MessageEvent) => {
      const msg = e.data;
      const p = msg?.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.type === 'result') {
        this.onBatch?.((msg.predictions as unknown[]).length, msg.latencyMs);
        p.resolve(msg.predictions);
      } else p.reject(new Error(msg.message));
    });
  }

  predict(requests: HumanModelRequest[], options: { signal?: AbortSignal } = {}): Promise<HumanPrediction[]> {
    if (requests.length === 0) return Promise.resolve([]);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      // A running batch cannot be interrupted; the caller just stops waiting.
      options.signal?.addEventListener('abort', () => {
        if (this.pending.delete(id)) reject(new DOMException('Aborted', 'AbortError'));
      });
      this.pending.set(id, { resolve, reject });
      this.port.postMessage({ type: 'predict', id, requests });
    });
  }
}
