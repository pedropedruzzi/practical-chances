/// <reference lib="webworker" />
/**
 * Maia-3 worker: onnxruntime-web on WASM by default.
 *
 * WebGPU is opt-in (backend: 'auto' tries it first): with onnxruntime-web
 * 1.31.1 it returned clearly wrong policies for Maia-3 23M with fp32 compute
 * (mean total variation 0.52 against WASM fp32) and drifted with fp16 compute
 * (0.04), while WASM matches the reference and takes about 20 ms per position.
 *
 * Messages in : { type: 'init', manifest, model: 'maia-fp16' | 'maia-fp32', backend?: 'auto' | 'wasm' }
 *               { type: 'predict', id, requests }
 *               { type: 'port', port }  (extra client, e.g. the orchestrator)
 * Messages out: { type: 'ready', info } | { type: 'result', id, predictions, latencyMs }
 *               { type: 'error', id?, message, code? }
 */
import * as ort from 'onnxruntime-web';
import { INITIAL_FEN, runMaiaBatch, type HumanModelRequest } from '@practical-chances/core';
import { readAsset, type AssetId, type AssetsManifest } from './assets.ts';

type Backend = 'webgpu' | 'wasm';
let session: ort.InferenceSession | undefined;
let backend: Backend | undefined;
let reference: ort.InferenceSession | undefined;
// Requests are processed one batch at a time.
let queue: Promise<unknown> = Promise.resolve();

async function createSession(model: ArrayBuffer, preferred: 'auto' | 'wasm'): Promise<{ session: ort.InferenceSession; backend: Backend; errors: string[] }> {
  const errors: string[] = [];
  const tryBackends: Backend[] = preferred === 'wasm' || !('gpu' in navigator) ? ['wasm'] : ['webgpu', 'wasm'];
  for (const b of tryBackends) {
    try {
      const s = await ort.InferenceSession.create(new Uint8Array(model), {
        executionProviders: [b],
        graphOptimizationLevel: 'all',
      });
      // Smoke test: some failures (e.g. unsupported fp16 kernels) only show at run time.
      await runMaiaBatch(ort as never, s as never, [{ fen: INITIAL_FEN, selfElo: 1500, oppoElo: 1500 }]);
      return { session: s, backend: b, errors };
    } catch (err) {
      errors.push(`${b}: ${String((err as Error)?.message ?? err)}`);
    }
  }
  throw Object.assign(new Error(errors.join('; ')), { code: 'no_backend' });
}

async function init(manifest: AssetsManifest, modelId: AssetId, preferred: 'auto' | 'wasm') {
  const t0 = performance.now();
  const [wasm, model] = await Promise.all([readAsset(manifest, 'ort-wasm'), readAsset(manifest, modelId)]);
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2))) : 1;
  const tRead = performance.now();
  const created = await createSession(model, preferred);
  session = created.session;
  backend = created.backend;
  return {
    backend,
    model: modelId,
    threads: ort.env.wasm.numThreads,
    readMs: tRead - t0,
    compileMs: performance.now() - tRead,
    loadMs: performance.now() - t0,
    fallbackErrors: created.errors,
  };
}

function handle(data: { type: string; [k: string]: unknown }, reply: (msg: unknown) => void): void {
  switch (data.type) {
    case 'init':
      init(data.manifest as AssetsManifest, (data.model as AssetId) ?? 'maia-fp16', (data.backend as 'auto' | 'wasm') ?? 'wasm')
        .then((info) => reply({ type: 'ready', info }))
        .catch((err) => reply({ type: 'error', message: String(err?.message ?? err), code: err?.code, fatal: true }));
      break;
    case 'predict': {
      const id = data.id;
      const requests = data.requests as HumanModelRequest[];
      queue = queue.then(async () => {
        if (!session) {
          reply({ type: 'error', id, message: 'Maia is not ready' });
          return;
        }
        try {
          const t0 = performance.now();
          const predictions = await runMaiaBatch(ort as never, session as never, requests);
          reply({ type: 'result', id, predictions, latencyMs: performance.now() - t0, backend });
        } catch (err) {
          reply({ type: 'error', id, message: String((err as Error)?.message ?? err) });
        }
      });
      break;
    }
    case 'compare': {
      // Precision check: the active session against a WASM fp32 reference session.
      const id = data.id;
      const requests = data.requests as HumanModelRequest[];
      queue = queue.then(async () => {
        try {
          if (!session) throw new Error('Maia is not ready');
          if (!reference) {
            const fp32 = await readAsset(data.manifest as AssetsManifest, 'maia-fp32');
            reference = await ort.InferenceSession.create(new Uint8Array(fp32), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
          }
          const t0 = performance.now();
          const ours = await runMaiaBatch(ort as never, session as never, requests);
          const t1 = performance.now();
          const ref = await runMaiaBatch(ort as never, reference as never, requests);
          const t2 = performance.now();
          reply({ type: 'result', id, predictions: { ours, ref, oursMs: t1 - t0, refMs: t2 - t1, backend } });
        } catch (err) {
          reply({ type: 'error', id, message: String((err as Error)?.message ?? err) });
        }
      });
      break;
    }
    case 'port': {
      const port = data.port as MessagePort;
      port.onmessage = (e) => handle(e.data, (msg) => port.postMessage(msg));
      break;
    }
  }
}

self.onmessage = (e: MessageEvent) => handle(e.data, (msg) => self.postMessage(msg));
