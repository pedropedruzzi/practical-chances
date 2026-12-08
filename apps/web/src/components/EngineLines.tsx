import { useMemo } from 'react';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { useT } from '@/i18n/index.ts';
import { barScore, sanLine, whiteExpected, whiteScore, whiteWdl } from '@/lib/format.ts';
import { controller } from '@/engine/controller.ts';
import { PREVIEW_ATTR, usePreview } from '@/state/preview.ts';
import { cn } from '@/lib/utils.ts';
import { fenAfterMoves, isGameOver } from '@practical-chances/core';

export function EvalBar() {
  const live = useEngine((s) => s.live);
  const root = useAnalysis((s) => s.root);
  const path = useAnalysis((s) => s.path);
  const orientation = useAnalysis((s) => s.orientation);
  const t = useT();
  const fen = currentNode({ root, path }).fen;
  const best = live?.fen === fen ? live.lines[0] : undefined;
  const white = best ? whiteExpected(best.wdl, fen) : 0.5;
  const label = best ? barScore(best, fen) : '';
  return (
    <div
      className={cn('relative w-5 shrink-0 overflow-hidden rounded-sm bg-neutral-700', orientation === 'black' && 'rotate-180')}
      title={best ? t.evalBar.title(white.toFixed(3)) : t.evalBar.none}
    >
      <div className="absolute bottom-0 w-full bg-neutral-100 transition-[height] duration-500" style={{ height: `${white * 100}%` }} />
      <div className="absolute top-1/2 h-px w-full bg-red-500/60" />
      {label && (
        <span
          className={cn(
            'absolute left-0 w-full text-center text-[9px] leading-none font-semibold tracking-tighter',
            orientation === 'black' && 'rotate-180',
            white >= 0.5 ? 'bottom-0.5 text-neutral-800' : 'top-0.5 text-neutral-200',
          )}
        >
          {label}
        </span>
      )}
    </div>
  );
}

const MAX_LINES = 5;

export function EngineLines() {
  const live = useEngine((s) => s.live);
  const sf = useEngine((s) => s.stockfish);
  const multipv = useEngine((s) => s.settings.multipv);
  const update = useEngine((s) => s.updateSettings);
  const root = useAnalysis((s) => s.root);
  const path = useAnalysis((s) => s.path);
  const version = useAnalysis((s) => s.version);
  const addLine = useAnalysis((s) => s.addLine);
  const t = useT();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const node = useMemo(() => currentNode({ root, path }), [root, path, version]);
  const lines = live?.fen === node.fen ? live.lines.slice(0, multipv) : [];
  const over = isGameOver(node.fen);

  return (
    <div className="rounded-md border bg-card text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Stockfish</span>
        {sf.state === 'ready' && live?.fen === node.fen && <span>{t.engine.depth(live.depth || '…')}</span>}
        {live?.source === 'traps' && live.fen === node.fen && <span className="text-trap">{t.engine.trapSearch}</span>}
        {sf.state === 'loading' && <span>{t.engine.loading}</span>}
        {sf.state === 'off' && <span>{t.engine.notLoaded}</span>}
        {sf.state === 'error' && <span className="text-error">{t.engine.error(sf.error)}</span>}
        <div className="ml-auto flex items-center gap-1">
          {sf.state === 'ready' && !over && live?.fen === node.fen && (
            <button
              onClick={() => (live.running ? controller.stopSearch() : controller.goDeeper())}
              className="rounded border px-1.5 text-foreground hover:bg-accent"
              title={live.running ? t.engine.stopTitle : t.engine.goDeeperTitle}
            >
              {live.running ? t.engine.stop : t.engine.goDeeper}
            </button>
          )}
          <span className="mx-1 h-3 border-l" />
          <span>{t.engine.lines}</span>
          <button
            onClick={() => update({ multipv: multipv - 1 })}
            disabled={multipv <= 1}
            className="rounded px-1.5 hover:bg-accent disabled:opacity-40"
            title={t.engine.fewerLines}
          >
            −
          </button>
          <span className="w-3 text-center text-foreground tabular-nums">{multipv}</span>
          <button
            onClick={() => update({ multipv: multipv + 1 })}
            disabled={multipv >= MAX_LINES}
            className="rounded px-1.5 hover:bg-accent disabled:opacity-40"
            title={t.engine.moreLines}
          >
            +
          </button>
        </div>
      </div>
      <div className="min-h-[4.5rem] divide-y">
        {over && <div className="px-3 py-2 text-muted-foreground">{t.engine.gameOver}</div>}
        {!over && lines.length === 0 && sf.state === 'ready' && <div className="px-3 py-2 text-muted-foreground">{t.engine.thinking}</div>}
        {lines.map((line) => {
          const wdl = whiteWdl(line.wdl, node.fen);
          return (
            <div key={line.multipv} className="flex items-start gap-2 px-3 py-1">
              <span className="w-12 shrink-0 font-semibold tabular-nums">{whiteScore(line, node.fen)}</span>
              <span className="w-24 shrink-0 text-[11px] text-muted-foreground tabular-nums" title={t.engine.wdlTitle}>
                {Math.round(wdl.win / 10)}/{Math.round(wdl.draw / 10)}/{Math.round(wdl.loss / 10)}
              </span>
              <span className="min-w-0 truncate">
                {sanLine(node.fen, line.pv, 14).map((m) => (
                  <button
                    key={m.index}
                    className="mr-1 rounded px-0.5 hover:bg-accent"
                    onClick={() => {
                      usePreview.getState().clearNow();
                      addLine(path, line.pv.slice(0, m.index + 1));
                    }}
                    {...PREVIEW_ATTR}
                    onMouseEnter={() => usePreview.getState().show({ fen: fenAfterMoves(node.fen, line.pv.slice(0, m.index)), uci: line.pv[m.index] })}
                    onMouseLeave={() => usePreview.getState().clear()}
                  >
                    {m.number && <span className="text-muted-foreground">{m.number}</span>}
                    {m.san}
                  </button>
                ))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
