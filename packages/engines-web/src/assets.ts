/**
 * Download and permanent cache of the heavy engine assets, driven by the
 * versioned assets manifest. Usable from the main thread and from workers.
 */

export type AssetId = 'sf-js' | 'sf-wasm' | 'sf-nnue' | 'ort-wasm' | 'maia-fp16' | 'maia-fp32';

export interface AssetEntry {
  id: AssetId;
  url: string;
  bytes: number;
  sha256: string;
  version: string;
  /** Only downloaded when needed (e.g. fp32 Maia when fp16 does not run). */
  optional?: boolean;
}

export interface AssetsManifest {
  version: string;
  generatedAt: string;
  files: AssetEntry[];
}

export interface DownloadFileMetric {
  id: AssetId;
  bytes: number;
  durationMs: number;
  /** Bytes per second. */
  throughput: number;
  attempts: number;
  ok: boolean;
  error?: string;
}

export interface DownloadProgress {
  received: number;
  total: number;
  currentId?: AssetId;
}

const CACHE_NAME = 'practical-chances-assets';
export const MANIFEST_URL = '/assets/assets-manifest.json';

/** Cache key: the file URL plus its content hash, so a changed file never matches an old entry. */
export function cacheKey(entry: AssetEntry): string {
  const url = new URL(entry.url, self.location.origin);
  url.searchParams.set('sha256', entry.sha256);
  return url.href;
}

export async function loadManifest(): Promise<AssetsManifest> {
  const res = await fetch(MANIFEST_URL, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(
      `Could not load ${MANIFEST_URL} (HTTP ${res.status}). Run \`pnpm assets\` to prepare the engine assets.`,
    );
  }
  return res.json();
}

export function entry(manifest: AssetsManifest, id: AssetId): AssetEntry {
  const e = manifest.files.find((f) => f.id === id);
  if (!e) throw new Error(`asset ${id} is not in the manifest`);
  return e;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Which of the given assets are already in the cache. */
export async function cachedIds(manifest: AssetsManifest, ids: AssetId[]): Promise<Set<AssetId>> {
  const cache = await caches.open(CACHE_NAME);
  const out = new Set<AssetId>();
  for (const id of ids) {
    if (await cache.match(cacheKey(entry(manifest, id)))) out.add(id);
  }
  return out;
}

/** Reads a cached asset. Throws if it is not cached. */
export async function readAsset(manifest: AssetsManifest, id: AssetId): Promise<ArrayBuffer> {
  const cache = await caches.open(CACHE_NAME);
  const res = await cache.match(cacheKey(entry(manifest, id)));
  if (!res) throw new Error(`asset ${id} is not downloaded`);
  return res.arrayBuffer();
}

/**
 * Download without asking only on Wi-Fi or Ethernet with data saver off.
 * In practice the Network Information API exposes `type` only on Chrome
 * for Android and ChromeOS; everywhere else the user is asked.
 */
export function canAutoDownload(): boolean {
  const connection = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } }).connection;
  if (!connection) return false;
  return (connection.type === 'wifi' || connection.type === 'ethernet') && connection.saveData !== true;
}

async function fetchWithProgress(url: string, onChunk: (bytes: number) => void, signal?: AbortSignal): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal, cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    onChunk(value.byteLength);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out.buffer;
}

/**
 * Downloads the missing assets one file at a time. Each file is verified
 * against its SHA-256 before it is cached, and a corrupt file is fetched
 * again. An interrupted download resumes per file: files already cached
 * are kept.
 */
export async function downloadAssets(
  manifest: AssetsManifest,
  ids: AssetId[],
  options: { onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal; maxAttempts?: number } = {},
): Promise<DownloadFileMetric[]> {
  const cache = await caches.open(CACHE_NAME);
  const have = await cachedIds(manifest, ids);
  const missing = ids.filter((id) => !have.has(id)).map((id) => entry(manifest, id));
  const total = missing.reduce((a, e) => a + e.bytes, 0);
  let received = 0;
  const metrics: DownloadFileMetric[] = [];
  const maxAttempts = options.maxAttempts ?? 3;
  options.onProgress?.({ received, total });

  for (const e of missing) {
    const start = performance.now();
    let attempts = 0;
    let lastError: unknown;
    let ok = false;
    while (attempts < maxAttempts && !ok) {
      attempts++;
      let fileReceived = 0;
      try {
        const data = await fetchWithProgress(
          e.url,
          (n) => {
            fileReceived += n;
            options.onProgress?.({ received: received + fileReceived, total, currentId: e.id });
          },
          options.signal,
        );
        const hash = await sha256Hex(data);
        if (hash !== e.sha256) throw new Error(`${e.id}: SHA-256 mismatch`);
        await cache.put(
          cacheKey(e),
          new Response(data, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(data.byteLength) } }),
        );
        received += e.bytes;
        ok = true;
      } catch (err) {
        lastError = err;
        options.onProgress?.({ received, total, currentId: e.id });
        if (options.signal?.aborted) break;
      }
    }
    const durationMs = performance.now() - start;
    metrics.push({
      id: e.id,
      bytes: e.bytes,
      durationMs,
      throughput: ok ? e.bytes / (durationMs / 1000) : 0,
      attempts,
      ok,
      error: ok ? undefined : String(lastError),
    });
    if (!ok) {
      const error = new Error(`Download of ${e.id} failed: ${String(lastError)}`);
      (error as Error & { metrics?: DownloadFileMetric[] }).metrics = metrics;
      throw error;
    }
  }
  return metrics;
}

/** Removes cached files that are not in the current manifest (older versions). */
export async function deleteOrphans(manifest: AssetsManifest): Promise<number> {
  const cache = await caches.open(CACHE_NAME);
  const valid = new Set(manifest.files.map(cacheKey));
  let removed = 0;
  for (const request of await cache.keys()) {
    if (!valid.has(request.url)) {
      await cache.delete(request);
      removed++;
    }
  }
  return removed;
}

export async function cachedBytes(): Promise<number> {
  const cache = await caches.open(CACHE_NAME);
  let total = 0;
  for (const request of await cache.keys()) {
    const res = await cache.match(request);
    total += Number(res?.headers.get('content-length') ?? 0);
  }
  return total;
}

export async function deleteAllAssets(): Promise<void> {
  await caches.delete(CACHE_NAME);
}

/** Asks the browser not to evict our storage. Called after the first completed download. */
export async function requestPersistence(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}
