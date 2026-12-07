/**
 * UI state persistence shared by the stores: each store opts in with
 * `persist(..., persistOptions(name, ...))` (zustand middleware) and is saved to
 * localStorage under `practical-chances:ui:<name>`.
 *
 * Writes are coalesced: a store that changes on every keypress (navigating the
 * move list) is serialized at most once per WRITE_DELAY_MS, and pending writes are
 * flushed when the page is hidden or closed. Reads are synchronous, so the stores
 * start with the saved state before the first render.
 *
 * Persisted elsewhere, with their own keys: the language (i18n/index.ts) and the
 * settings and trap parameters (state/engine.ts).
 */
import type { PersistOptions, PersistStorage, StorageValue } from 'zustand/middleware';

const PREFIX = 'practical-chances:ui:';
const WRITE_DELAY_MS = 400;

const pending = new Map<string, StorageValue<unknown>>();
let timer: ReturnType<typeof setTimeout> | undefined;

function flush() {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  for (const [name, value] of pending) {
    try {
      localStorage.setItem(name, JSON.stringify(value, replacer));
    } catch (e) {
      // Quota exceeded or storage disabled: the app keeps working, only this save is lost.
      console.warn(`[persist] could not save ${name}`, e);
    }
  }
  pending.clear();
}

addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});

/** Maps are not JSON: stored as { __map: entries }. */
function replacer(_key: string, value: unknown): unknown {
  return value instanceof Map ? { __map: [...value] } : value;
}

function reviver(_key: string, value: unknown): unknown {
  return value && typeof value === 'object' && '__map' in value ? new Map((value as { __map: [unknown, unknown][] }).__map) : value;
}

function storage<S>(): PersistStorage<S> {
  return {
    getItem(name) {
      if (pending.has(name)) return pending.get(name) as StorageValue<S>;
      try {
        const raw = localStorage.getItem(name);
        return raw ? (JSON.parse(raw, reviver) as StorageValue<S>) : null;
      } catch (e) {
        console.warn(`[persist] ignoring unreadable ${name}`, e);
        return null;
      }
    },
    setItem(name, value) {
      // Serialized at flush time: the latest value wins.
      pending.set(name, value);
      timer ??= setTimeout(flush, WRITE_DELAY_MS);
    },
    removeItem(name) {
      pending.delete(name);
      localStorage.removeItem(name);
    },
  };
}

/**
 * Options for zustand's `persist`. `partialize` picks what is saved (never the
 * actions); bump `version` when the saved shape changes incompatibly (the saved
 * state is then dropped unless `migrate` converts it).
 */
export function persistOptions<S, P>(
  name: string,
  options: Omit<PersistOptions<S, P>, 'name' | 'storage'> & { partialize: (state: S) => P },
): PersistOptions<S, P> {
  return { name: PREFIX + name, storage: storage<P>(), version: 1, ...options };
}

/** Forgets every persisted UI store (the language and the settings stay). */
export function clearPersistedUi(): void {
  pending.clear();
  for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
}
