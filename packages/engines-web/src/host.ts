/**
 * Main-thread entry point: starts the Stockfish, Maia and orchestrator
 * workers and wires them together. Nothing heavy runs on the main thread.
 */
import { entry, type AssetId, type AssetsManifest } from './assets.ts';
import { RpcClient } from './rpc.ts';
import type { HumanModelRequest, HumanPrediction } from '@practical-chances/core';

export interface MaiaComparison {
  ours: HumanPrediction[];
  ref: HumanPrediction[];
  oursMs: number;
  refMs: number;
  backend: 'webgpu' | 'wasm';
}

export interface StockfishReadyInfo {
  loadMs: number;
  nnue?: string;
  readyMs: number;
  engineName: string;
  id: string;
}

export interface MaiaReadyInfo {
  backend: 'webgpu' | 'wasm';
  model: AssetId;
  threads: number;
  readMs: number;
  compileMs: number;
  loadMs: number;
  readyMs: number;
  fallbackErrors: string[];
  id: string;
}

function waitFor<T>(worker: Worker, type: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === type) {
        worker.removeEventListener('message', onMessage);
        resolve(e.data.info as T);
      } else if (e.data?.type === 'error' && e.data.fatal) {
        worker.removeEventListener('message', onMessage);
        reject(Object.assign(new Error(e.data.message), { code: e.data.code }));
      }
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', (e) => reject(new Error(e.message || 'worker failed to start')), { once: true });
  });
}

export class EngineHost {
  readonly rpc: RpcClient;
  private orchestrator: Worker;
  private stockfish: Worker;
  private maia: Worker;

  constructor() {
    this.orchestrator = new Worker(new URL('./orchestrator.worker.ts', import.meta.url), { type: 'module', name: 'orchestrator' });
    this.stockfish = new Worker(new URL('./stockfish.worker.ts', import.meta.url), { type: 'module', name: 'stockfish' });
    this.maia = new Worker(new URL('./maia.worker.ts', import.meta.url), { type: 'module', name: 'maia' });
    this.rpc = new RpcClient(this.orchestrator);
    this.stockfish.addEventListener('message', (e) => {
      if (e.data?.type === 'error' && !e.data.fatal) console.warn('[stockfish]', e.data.message);
    });
  }

  async startStockfish(manifest: AssetsManifest): Promise<Omit<StockfishReadyInfo, 'engineName'>> {
    const t0 = performance.now();
    const ready = waitFor<{ loadMs: number; nnue?: string }>(this.stockfish, 'ready');
    this.stockfish.postMessage({ type: 'init', manifest });
    const info = await ready;
    const id = `sf_dev@${entry(manifest, 'sf-js').version}+${entry(manifest, 'sf-nnue').version}`;
    return { ...info, readyMs: performance.now() - t0, id };
  }

  async startMaia(manifest: AssetsManifest, model: AssetId): Promise<MaiaReadyInfo> {
    const t0 = performance.now();
    const ready = waitFor<Omit<MaiaReadyInfo, 'readyMs' | 'id'>>(this.maia, 'ready');
    this.maia.postMessage({ type: 'init', manifest, model });
    const info = await ready;
    // The backend is part of the id: results (and cached trap analyses) depend on it.
    return { ...info, readyMs: performance.now() - t0, id: `${entry(manifest, model).version}/${info.backend}` };
  }

  /** Connects the orchestrator to both engines. */
  async connect(sfId: string, maiaId: string): Promise<{ engineName: string }> {
    const sf = new MessageChannel();
    const maia = new MessageChannel();
    this.stockfish.postMessage({ type: 'port', port: sf.port1 }, [sf.port1]);
    this.maia.postMessage({ type: 'port', port: maia.port1 }, [maia.port1]);
    this.orchestrator.postMessage(
      { kind: 'call', id: 0, method: 'connect', params: { sfPort: sf.port2, maiaPort: maia.port2, sfId, maiaId } },
      [sf.port2, maia.port2],
    );
    return new Promise((resolve, reject) => {
      const onMessage = (e: MessageEvent) => {
        if (e.data?.id !== 0) return;
        this.orchestrator.removeEventListener('message', onMessage);
        if (e.data.kind === 'result') resolve(e.data.result);
        else reject(new Error(e.data.message));
      };
      this.orchestrator.addEventListener('message', onMessage);
    });
  }

  /**
   * Runs the same requests on the active Maia session and on a WASM fp32
   * reference session (the fp32 model must be cached).
   */
  compareMaia(manifest: AssetsManifest, requests: HumanModelRequest[]): Promise<MaiaComparison> {
    const id = `cmp-${Date.now()}`;
    return new Promise((resolve, reject) => {
      const onMessage = (e: MessageEvent) => {
        if (e.data?.id !== id) return;
        this.maia.removeEventListener('message', onMessage);
        if (e.data.type === 'result') resolve(e.data.predictions);
        else reject(new Error(e.data.message));
      };
      this.maia.addEventListener('message', onMessage);
      this.maia.postMessage({ type: 'compare', id, manifest, requests });
    });
  }

  terminate(): void {
    this.orchestrator.terminate();
    this.stockfish.terminate();
    this.maia.terminate();
  }
}
