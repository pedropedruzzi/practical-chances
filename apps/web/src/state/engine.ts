import { create } from 'zustand';
import { DEFAULT_PARAMS, PARAMS_VERSION, type HumanPrediction, type SearchLine, type TrapAnalysis, type TrapParams } from '@practical-chances/core';
import type { AssetId, DownloadProgress, MaiaReadyInfo, StockfishReadyInfo, TrapsEvent } from '@practical-chances/engines-web';

export type AssetsStatus =
  | { state: 'checking' }
  | { state: 'unavailable'; error: string }
  | { state: 'prompt'; ids: AssetId[]; bytes: number; reason: 'initial' | 'fp32-fallback' }
  | { state: 'declined'; ids: AssetId[]; bytes: number }
  | { state: 'downloading'; progress: DownloadProgress }
  | { state: 'ready' }
  | { state: 'error'; error: string };

export type EngineStatus = { state: 'off' } | { state: 'loading' } | { state: 'ready' } | { state: 'error'; error: string };

export interface LiveLines {
  fen: string;
  lines: SearchLine[];
  depth: number;
  /** Where the lines come from: the live search or a trap search's root search. */
  source: 'live' | 'traps';
  /** True while Stockfish is still searching this position. */
  running: boolean;
}

export type TrapState =
  | { state: 'idle' }
  /** `partial`: the deepest completed level while a deeper one runs. */
  | { state: 'running'; fen: string; progress?: TrapsEvent; partial?: TrapAnalysis }
  | { state: 'done'; fen: string; analysis: TrapAnalysis & { cacheHit: boolean } }
  | { state: 'error'; fen: string; error: string };

export interface Settings {
  params: TrapParams;
  multipv: number;
  trapMode: 'auto' | 'manual';
  showBestArrow: boolean;
  showMaiaArrows: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  params: { ...DEFAULT_PARAMS },
  multipv: 3,
  trapMode: 'auto',
  showBestArrow: true,
  showMaiaArrows: true,
};

const SETTINGS_KEY = 'practical-chances:settings:v1';

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings> & { paramsVersion?: number };
    // Parameters saved under another PARAMS_VERSION go back to the defaults.
    const params = parsed.paramsVersion === PARAMS_VERSION ? { ...DEFAULT_PARAMS, ...parsed.params } : { ...DEFAULT_PARAMS };
    for (const k of Object.keys(params)) if (!(k in DEFAULT_PARAMS)) delete (params as Record<string, unknown>)[k];
    return { ...DEFAULT_SETTINGS, ...parsed, params };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export interface EngineState {
  isolated: boolean;
  assets: AssetsStatus;
  stockfish: EngineStatus & { info?: StockfishReadyInfo };
  maia: EngineStatus & { info?: MaiaReadyInfo };
  connected: boolean;
  live?: LiveLines;
  maiaPrediction?: { key: string; fen: string; prediction: HumanPrediction };
  traps: TrapState;
  /**
   * Known trap results for the current parameters, by FEN key: the trap move
   * (UCI) when one was found, null when the analysis found none.
   */
  trapMarks: Record<string, string | null>;
  settings: Settings;
  updateSettings(patch: Partial<Settings>): void;
  updateParams(patch: Partial<TrapParams>): void;
}

export const useEngine = create<EngineState>((set, get) => ({
  isolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
  assets: { state: 'checking' },
  stockfish: { state: 'off' },
  maia: { state: 'off' },
  connected: false,
  traps: { state: 'idle' },
  trapMarks: {},
  settings: loadSettings(),
  updateSettings(patch) {
    const settings = { ...get().settings, ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, paramsVersion: PARAMS_VERSION }));
    set({ settings });
  },
  updateParams(patch) {
    get().updateSettings({ params: { ...get().settings.params, ...patch } });
  },
}));
