/**
 * Bridges the UI state and the engine workers: asset download and consent,
 * engine start-up, and per-position jobs (live analysis, Maia, traps), all
 * cancelled as soon as the user navigates elsewhere.
 */
import { fenKey, isGameOver, trapCacheKey, type HumanPrediction, type SearchLine, type TrapAnalysis } from '@practical-chances/core';
import {
  cachedBytes,
  cachedIds,
  canAutoDownload,
  deleteAllAssets,
  deleteOrphans,
  downloadAssets,
  EngineHost,
  entry,
  isAbortError,
  db,
  loadManifest,
  recordEvent,
  requestPersistence,
  type AssetId,
  type AssetsManifest,
  type DownloadFileMetric,
  type TrapsEvent,
} from '@practical-chances/engines-web';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { historyFens, type TreeNode } from '@/lib/tree.ts';
import { bytes } from '@/lib/format.ts';

/** How long "Go deeper" searches. */
const DEEPER_MS = 30_000;

export interface MaiaPrecisionResult {
  n: number;
  backend: 'webgpu' | 'wasm';
  model: AssetId;
  /** Mean total variation distance between the two policies. */
  meanTv: number;
  maxTv: number;
  /** Largest absolute difference of a single move probability. */
  maxAbsDiff: number;
  /** Fraction of positions where both models agree on the most likely move. */
  top1Agreement: number;
  oursMs: number;
  refMs: number;
}

const REQUIRED: AssetId[] = ['sf-js', 'sf-wasm', 'sf-nnue', 'ort-wasm', 'maia-fp16'];
const PERSIST_KEY = 'practical-chances:persist-requested';

function threadsFor(sfThreads: number | null): number {
  return sfThreads ?? Math.max(1, (navigator.hardwareConcurrency || 2) - 1);
}

class EngineController {
  private host?: EngineHost;
  private manifest?: AssetsManifest;
  private positionJob?: AbortController;
  private maiaJob?: AbortController;
  private lastPositionKey = '';
  private lastMaiaKey = '';
  private pendingDownload?: { ids: AssetId[]; then: () => Promise<void> };
  private booted = false;
  private ids?: { sf: string; maia: string };
  private marksKey = '';

  /** Checks the assets and starts the engines, asking for consent when a download is needed. */
  async boot(): Promise<void> {
    if (this.booted) return;
    this.booted = true;
    const set = useEngine.setState;
    try {
      this.manifest = await loadManifest();
    } catch (err) {
      set({ assets: { state: 'unavailable', error: String((err as Error).message) } });
      return;
    }
    await this.ensureAssets(REQUIRED, 'initial', () => this.startEngines('maia-fp16'));
  }

  private async ensureAssets(ids: AssetId[], reason: 'initial' | 'fp32-fallback', then: () => Promise<void>): Promise<void> {
    const manifest = this.manifest!;
    const have = await cachedIds(manifest, ids);
    const missing = ids.filter((id) => !have.has(id));
    void recordEvent('download', { kind: 'startup-check', cacheHits: [...have], missing });
    if (missing.length === 0) {
      useEngine.setState({ assets: { state: 'ready' } });
      return then();
    }
    this.pendingDownload = { ids: missing, then };
    if (canAutoDownload()) return this.acceptDownload();
    const bytes = missing.reduce((a, id) => a + entry(manifest, id).bytes, 0);
    useEngine.setState({ assets: { state: 'prompt', ids: missing, bytes, reason } });
  }

  /** The user accepted the download prompt (or the connection allows auto-download). */
  async acceptDownload(): Promise<void> {
    const pending = this.pendingDownload;
    if (!pending || !this.manifest) return;
    const set = useEngine.setState;
    set({ assets: { state: 'downloading', progress: { received: 0, total: 1 } } });
    const started = performance.now();
    try {
      const metrics = await downloadAssets(this.manifest, pending.ids, {
        onProgress: (progress) => set({ assets: { state: 'downloading', progress } }),
      });
      void recordEvent('download', { kind: 'download', files: metrics, totalMs: performance.now() - started });
      if (!localStorage.getItem(PERSIST_KEY)) {
        localStorage.setItem(PERSIST_KEY, '1');
        const persisted = await requestPersistence();
        void recordEvent('download', { kind: 'persist', persisted });
      }
      const removed = await deleteOrphans(this.manifest);
      if (removed) void recordEvent('download', { kind: 'orphans-removed', removed });
      this.pendingDownload = undefined;
      set({ assets: { state: 'ready' } });
      await pending.then();
    } catch (err) {
      const files = (err as { metrics?: DownloadFileMetric[] }).metrics;
      void recordEvent('download', { kind: 'failure', error: String(err), files });
      set({ assets: { state: 'error', error: String((err as Error).message ?? err) } });
    }
  }

  declineDownload(): void {
    const s = useEngine.getState().assets;
    if (s.state === 'prompt') useEngine.setState({ assets: { state: 'declined', ids: s.ids, bytes: s.bytes } });
  }

  /** Shows the prompt again (asked every time a download is needed; no choice is remembered). */
  askAgain(): void {
    const s = useEngine.getState().assets;
    if (s.state === 'declined' || s.state === 'error') {
      const pending = this.pendingDownload;
      if (!pending || !this.manifest) return;
      const bytes = pending.ids.reduce((a, id) => a + entry(this.manifest!, id).bytes, 0);
      useEngine.setState({ assets: { state: 'prompt', ids: pending.ids, bytes, reason: 'initial' } });
    }
  }

  private async startEngines(maiaModel: AssetId): Promise<void> {
    const manifest = this.manifest!;
    const set = useEngine.setState;
    this.host ??= new EngineHost();
    const host = this.host;
    const sfStarted = useEngine.getState().stockfish.state === 'ready';
    if (!sfStarted) set({ stockfish: { state: 'loading' } });
    set({ maia: { state: 'loading' } });

    const sf = sfStarted
      ? Promise.resolve(useEngine.getState().stockfish.info!)
      : host.startStockfish(manifest).then(
          (info) => ({ ...info, engineName: '' }),
          (err) => {
            set({ stockfish: { state: 'error', error: String(err.message ?? err) } });
            throw err;
          },
        );
    const maia = host.startMaia(manifest, maiaModel).catch(async (err) => {
      if (err.code === 'no_backend' && maiaModel === 'maia-fp16') {
        // fp16 does not run on this client: fall back to fp32 (needs its own download).
        void recordEvent('init', { kind: 'maia-fp16-unsupported', error: String(err.message) });
        set({ maia: { state: 'off' } });
        await sf.catch(() => undefined);
        await this.ensureAssets(['maia-fp32'], 'fp32-fallback', () => this.startEngines('maia-fp32'));
        return undefined;
      }
      set({ maia: { state: 'error', error: String(err.message ?? err) } });
      throw err;
    });

    try {
      const [sfInfo, maiaInfo] = await Promise.all([sf, maia]);
      if (!maiaInfo) return;
      const { engineName } = await host.connect(sfInfo.id, maiaInfo.id);
      this.ids = { sf: sfInfo.id, maia: maiaInfo.id };
      const stockfishInfo = { ...sfInfo, engineName };
      set({ stockfish: { state: 'ready', info: stockfishInfo }, maia: { state: 'ready', info: maiaInfo }, connected: true });
      void recordEvent('init', { kind: 'ready', stockfish: stockfishInfo, maia: maiaInfo });
      void this.recordEnvironment();
      this.lastPositionKey = '';
      this.onPositionChange();
    } catch (err) {
      console.error(err);
    }
  }

  private async recordEnvironment(): Promise<void> {
    const s = useEngine.getState();
    const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { platform?: string } };
    void recordEvent('environment', {
      userAgent: navigator.userAgent,
      platform: nav.userAgentData?.platform ?? navigator.platform,
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemoryGb: nav.deviceMemory,
      crossOriginIsolated: self.crossOriginIsolated,
      maiaBackend: s.maia.info?.backend,
      maiaModel: s.maia.info?.model,
      maiaThreads: s.maia.info?.threads,
      sfThreads: threadsFor(s.settings.params.sf_threads),
      sfHashMb: s.settings.params.sf_hash_mb,
      assets: this.manifest?.files.map((f) => ({ id: f.id, version: f.version })),
      manifestVersion: this.manifest?.version,
    });
  }

  get ready(): boolean {
    return useEngine.getState().connected;
  }

  /** Called whenever the position or the relevant settings change. */
  onPositionChange(): void {
    if (!this.ready || !this.host) return;
    const a = useAnalysis.getState();
    const { settings } = useEngine.getState();
    const node = currentNode(a);
    const history = historyFens(a.root, a.path);
    const key = [fenKey(node.fen), history.join('|'), JSON.stringify(settings.params), settings.multipv, settings.trapMode].join('#');
    this.requestMaia(node.fen, history);
    if (key === this.lastPositionKey) return;
    this.lastPositionKey = key;
    this.positionJob?.abort();
    const job = new AbortController();
    this.positionJob = job;
    const set = useEngine.setState;
    const current = useEngine.getState();
    // Keep a finished trap result for this exact position; clear anything else.
    if (!(current.traps.state === 'done' && current.traps.fen === node.fen)) set({ traps: { state: 'idle' } });
    set({ live: { fen: node.fen, lines: [], depth: 0, source: 'live', running: true } });
    if (isGameOver(node.fen)) return;
    // Stockfish stops when the initial analysis ends: the trap search in auto
    // mode, otherwise a live search of time_budget. "Go deeper" searches more.
    void (async () => {
      if (settings.trapMode === 'auto') await this.trapsJob(node.fen, history, job.signal, false);
      else await this.liveJob(node.fen, job.signal, settings.params.time_budget);
    })();
  }

  /**
   * Loads, from the trap cache, the results already known for every position
   * of the move tree under the current parameters (for marks in the move list).
   */
  async refreshTrapMarks(): Promise<void> {
    if (!this.ids) return;
    const { params } = useEngine.getState().settings;
    const fens: string[] = [];
    const walk = (n: TreeNode) => {
      fens.push(n.fen);
      for (const c of n.children) walk(c);
    };
    walk(useAnalysis.getState().root);
    const key = JSON.stringify(params) + '#' + fens.length + '#' + useAnalysis.getState().version;
    if (key === this.marksKey) return;
    this.marksKey = key;
    const keys = fens.map((f) => trapCacheKey(f, params, this.ids!.sf, this.ids!.maia));
    const rows = await db.trapCache.bulkGet(keys);
    const marks: Record<string, string | null> = {};
    rows.forEach((row, i) => {
      if (row) marks[fenKey(fens[i])] = row.analysis.trap?.move ?? null;
    });
    // Drop the read if the parameters changed meanwhile; results that arrived meanwhile win.
    if (useEngine.getState().settings.params !== params) return;
    useEngine.setState({ trapMarks: { ...marks, ...useEngine.getState().trapMarks } });
  }

  /** Runs the trap search on the current position (manual mode, or to recompute). */
  runTrapsNow(fresh = false): void {
    if (!this.ready) return;
    const a = useAnalysis.getState();
    const node = currentNode(a);
    if (isGameOver(node.fen)) return;
    const history = historyFens(a.root, a.path);
    this.positionJob?.abort();
    const job = new AbortController();
    this.positionJob = job;
    void this.trapsJob(node.fen, history, job.signal, fresh);
  }

  /** Searches the current position for `DEEPER_MS` more (Stockfish's hash keeps earlier work). */
  goDeeper(): void {
    if (!this.ready) return;
    const node = currentNode(useAnalysis.getState());
    if (isGameOver(node.fen)) return;
    this.positionJob?.abort();
    const job = new AbortController();
    this.positionJob = job;
    void this.liveJob(node.fen, job.signal, DEEPER_MS);
  }

  /** Stops whatever Stockfish is doing on the current position. */
  stopSearch(): void {
    this.positionJob?.abort();
    const { live, traps } = useEngine.getState();
    if (live) useEngine.setState({ live: { ...live, running: false } });
    if (traps.state === 'running') useEngine.setState({ traps: { state: 'idle' } });
  }

  private async trapsJob(fen: string, history: string[], signal: AbortSignal, fresh: boolean): Promise<void> {
    const set = useEngine.setState;
    const { settings } = useEngine.getState();
    set({ traps: { state: 'running', fen } });
    try {
      const analysis = await this.host!.rpc.call<TrapAnalysis & { cacheHit: boolean }>(
        'traps',
        { fen, history, params: settings.params, fresh },
        {
          signal,
          onEvent: (e: TrapsEvent) => {
            if (signal.aborted) return;
            if (e.stage === 'root') set({ live: { fen, lines: e.lines, depth: e.depth, source: 'traps', running: true } });
            const prev = useEngine.getState().traps;
            const partial = e.stage === 'level' ? e.analysis : prev.state === 'running' && prev.fen === fen ? prev.partial : undefined;
            set({ traps: { state: 'running', fen, progress: e, partial } });
          },
        },
      );
      if (signal.aborted) return;
      set({ traps: { state: 'done', fen, analysis } });
      set({ trapMarks: { ...useEngine.getState().trapMarks, [fenKey(fen)]: analysis.trap?.move ?? null } });
      const prev = useEngine.getState().live;
      if (prev?.fen === fen) set({ live: { ...prev, running: false } });
      const root = analysis.candidates.map((c) => ({
        multipv: c.rootRank,
        pv: c.rootLine.pv,
        depth: c.rootLine.depth,
        wdl: c.rootLine.wdl,
        cp: c.rootLine.cp,
        mate: c.rootLine.mate,
      }));
      if (root.length) set({ live: { fen, lines: root, depth: root[0].depth, source: 'traps', running: false } });
    } catch (err) {
      if (!signal.aborted && !isAbortError(err)) set({ traps: { state: 'error', fen, error: String((err as Error).message ?? err) } });
    }
  }

  private async liveJob(fen: string, signal: AbortSignal, movetimeMs: number): Promise<void> {
    const set = useEngine.setState;
    const { settings } = useEngine.getState();
    const prev0 = useEngine.getState().live;
    if (prev0?.fen === fen) set({ live: { ...prev0, running: true } });
    try {
      await this.host!.rpc.call(
        'analyze',
        { fen, multipv: settings.multipv, threads: threadsFor(settings.params.sf_threads), hashMb: settings.params.sf_hash_mb, movetimeMs },
        {
          signal,
          onEvent: (ev: { lines: SearchLine[]; depth: number }) => {
            if (signal.aborted) return;
            const prev = useEngine.getState().live;
            // Keep the (deeper) earlier lines until this search catches up.
            if (prev?.fen === fen && prev.lines.length >= settings.multipv && prev.depth > ev.depth) return;
            set({ live: { fen, lines: ev.lines, depth: ev.depth, source: 'live', running: true } });
          },
        },
      );
    } catch (err) {
      if (!isAbortError(err)) console.warn('live analysis failed', err);
    } finally {
      const prev = useEngine.getState().live;
      if (!signal.aborted && prev?.fen === fen) set({ live: { ...prev, running: false } });
    }
  }

  private requestMaia(fen: string, history: string[]): void {
    const { params } = useEngine.getState().settings;
    const key = [fenKey(fen), history.join('|'), params.elo_human, params.engine_elo].join('#');
    if (key === this.lastMaiaKey) return;
    this.lastMaiaKey = key;
    this.maiaJob?.abort();
    if (isGameOver(fen)) {
      useEngine.setState({ maiaPrediction: undefined });
      return;
    }
    const job = new AbortController();
    this.maiaJob = job;
    this.host!.rpc.call<HumanPrediction[]>(
      'maia',
      { requests: [{ fen, history, selfElo: params.elo_human, oppoElo: params.engine_elo }] },
      { signal: job.signal },
    )
      .then(([prediction]) => {
        if (!job.signal.aborted) useEngine.setState({ maiaPrediction: { key, fen, prediction } });
      })
      .catch((err) => {
        if (!isAbortError(err)) console.warn('maia failed', err);
      });
  }

  /** Raw RPC access for the developer panel (noise, Elo sensitivity). */
  call<T>(method: string, params: unknown, options?: { signal?: AbortSignal; onEvent?: (e: never) => void }): Promise<T> {
    if (!this.host) return Promise.reject(new Error('engines are not running'));
    return this.host.rpc.call<T>(method, params, options);
  }

  /** Size of the fp32 Maia model, and whether it is already cached. */
  async fp32Status(): Promise<{ bytes: number; cached: boolean } | undefined> {
    if (!this.manifest) return undefined;
    const cached = await cachedIds(this.manifest, ['maia-fp32']);
    return { bytes: entry(this.manifest, 'maia-fp32').bytes, cached: cached.has('maia-fp32') };
  }

  /**
   * Compares the active Maia (fp16 on its backend) with fp32 on WASM over a
   * sample of positions. Downloads the fp32 model if needed (the caller asks first).
   */
  async compareMaiaPrecision(
    positions: Array<{ fen: string; history: string[] }>,
    onProgress?: (text: string) => void,
  ): Promise<MaiaPrecisionResult> {
    if (!this.host || !this.manifest) throw new Error('engines are not running');
    const status = await this.fp32Status();
    if (!status?.cached) {
      const metrics = await downloadAssets(this.manifest, ['maia-fp32'], {
        onProgress: (p) => onProgress?.(`downloading fp32 model ${bytes(p.received)} / ${bytes(p.total)}`),
      });
      void recordEvent('download', { kind: 'download', files: metrics });
    }
    onProgress?.('running both models…');
    const { params } = useEngine.getState().settings;
    const requests = positions.map((p) => ({ ...p, selfElo: params.elo_human, oppoElo: params.engine_elo }));
    const r = await this.host.compareMaia(this.manifest, requests);
    const per = r.ours.map((a, i) => {
      const ref = new Map(r.ref[i].moves.map((m) => [m.move, m.p]));
      let tv = 0;
      let maxAbs = 0;
      for (const m of a.moves) {
        const d = Math.abs(m.p - (ref.get(m.move) ?? 0));
        tv += d / 2;
        maxAbs = Math.max(maxAbs, d);
      }
      return { tv, maxAbs, sameTop: a.moves[0]?.move === r.ref[i].moves[0]?.move };
    });
    const n = per.length;
    const result: MaiaPrecisionResult = {
      n,
      backend: r.backend,
      model: useEngine.getState().maia.info?.model ?? 'maia-fp16',
      meanTv: per.reduce((s, x) => s + x.tv, 0) / Math.max(1, n),
      maxTv: Math.max(0, ...per.map((x) => x.tv)),
      maxAbsDiff: Math.max(0, ...per.map((x) => x.maxAbs)),
      top1Agreement: per.filter((x) => x.sameTop).length / Math.max(1, n),
      oursMs: r.oursMs,
      refMs: r.refMs,
    };
    void recordEvent('maia-precision', result);
    return result;
  }

  /** Stops the live search (e.g. while a long developer job runs). */
  pausePosition(): void {
    this.positionJob?.abort();
    this.lastPositionKey = '';
  }

  async storage(): Promise<{ assetsBytes: number; usage?: number; quota?: number; persisted?: boolean }> {
    const estimate = await navigator.storage?.estimate?.();
    return {
      assetsBytes: await cachedBytes(),
      usage: estimate?.usage,
      quota: estimate?.quota,
      persisted: await navigator.storage?.persisted?.(),
    };
  }

  /** Deletes the downloaded resources and stops the engines. */
  async deleteAssets(): Promise<void> {
    this.positionJob?.abort();
    this.maiaJob?.abort();
    this.host?.terminate();
    this.host = undefined;
    await deleteAllAssets();
    this.lastPositionKey = '';
    this.lastMaiaKey = '';
    useEngine.setState({
      stockfish: { state: 'off' },
      maia: { state: 'off' },
      connected: false,
      live: undefined,
      maiaPrediction: undefined,
      traps: { state: 'idle' },
    });
    this.booted = false;
    await this.boot();
  }
}

export const controller = new EngineController();

// React to position and settings changes.
useAnalysis.subscribe((s, prev) => {
  if (s.path !== prev.path || s.version !== prev.version) controller.onPositionChange();
});
useEngine.subscribe((s, prev) => {
  if (s.settings !== prev.settings) controller.onPositionChange();
  if (s.settings.params !== prev.settings.params) useEngine.setState({ trapMarks: {} });
  if (s.settings.params !== prev.settings.params || (s.connected && !prev.connected)) void controller.refreshTrapMarks();
});
useAnalysis.subscribe((s, prev) => {
  if (s.root !== prev.root || s.version !== prev.version) void controller.refreshTrapMarks();
});
