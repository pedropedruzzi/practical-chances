/// <reference lib="webworker" />
/**
 * Stockfish worker: loads sf_dev (from the asset cache) and pipes UCI.
 *
 * Messages in : { type: 'init', manifest } | { type: 'uci', command }
 * Messages out: { type: 'ready', info } | { type: 'line', line } | { type: 'error', message }
 *
 * A MessagePort can be attached with { type: 'port', port } so that another
 * worker (the orchestrator) talks UCI directly.
 */
import { entry, readAsset, type AssetsManifest } from './assets.ts';

interface StockfishModule {
  uci(command: string): void;
  setNnueBuffer(data: Uint8Array, index?: number): void;
  getRecommendedNnue(index?: number): string | undefined;
  listen: (line: string) => void;
  onError: (message: string) => void;
}

type Factory = (options: Record<string, unknown>) => Promise<StockfishModule>;

let sf: StockfishModule | undefined;
const sinks: Array<(msg: unknown) => void> = [(msg) => self.postMessage(msg)];

function emit(msg: unknown): void {
  for (const s of sinks) s(msg);
}

async function init(manifest: AssetsManifest): Promise<void> {
  const t0 = performance.now();
  const [js, wasm, nnue] = await Promise.all([
    readAsset(manifest, 'sf-js'),
    readAsset(manifest, 'sf-wasm'),
    readAsset(manifest, 'sf-nnue'),
  ]);
  const jsBlob = new Blob([js], { type: 'text/javascript' });
  const jsUrl = URL.createObjectURL(jsBlob);
  const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
  const mod = (await import(/* @vite-ignore */ jsUrl)) as { default: Factory };
  const instance = await mod.default({
    // pthread workers are started from the same script.
    mainScriptUrlOrBlob: jsBlob,
    locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
  });
  const expected = entry(manifest, 'sf-nnue').url.split('/').pop();
  const recommended = instance.getRecommendedNnue(0);
  if (recommended && recommended !== expected) {
    throw new Error(`Stockfish expects ${recommended} but the manifest has ${expected}`);
  }
  instance.setNnueBuffer(new Uint8Array(nnue), 0);
  instance.listen = (line) => emit({ type: 'line', line });
  instance.onError = (message) => emit({ type: 'error', message });
  sf = instance;
  emit({ type: 'ready', info: { loadMs: performance.now() - t0, nnue: recommended } });
}

function handle(data: { type: string; [k: string]: unknown }): void {
  if (data.type === 'init') {
    init(data.manifest as AssetsManifest).catch((err) => emit({ type: 'error', message: String(err?.message ?? err), fatal: true }));
  } else if (data.type === 'uci') {
    if (!sf) emit({ type: 'error', message: 'Stockfish is not ready' });
    else sf.uci(data.command as string);
  } else if (data.type === 'port') {
    const port = data.port as MessagePort;
    port.onmessage = (e) => handle(e.data);
    sinks.push((msg) => port.postMessage(msg));
  }
}

self.onmessage = (e: MessageEvent) => handle(e.data);
