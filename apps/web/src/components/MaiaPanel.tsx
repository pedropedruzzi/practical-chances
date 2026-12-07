import { useMemo, useState } from 'react';
import { uciToSan } from '@practical-chances/core';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { pct } from '@/lib/format.ts';
import { useT } from '@/i18n/index.ts';

export function MaiaPanel() {
  const root = useAnalysis((s) => s.root);
  const path = useAnalysis((s) => s.path);
  const play = useAnalysis((s) => s.play);
  const maia = useEngine((s) => s.maia);
  const prediction = useEngine((s) => s.maiaPrediction);
  const params = useEngine((s) => s.settings.params);
  const [showAll, setShowAll] = useState(false);
  const t = useT();
  const fen = currentNode({ root, path }).fen;
  const moves = prediction?.fen === fen ? prediction.prediction.moves : undefined;
  const sans = useMemo(() => new Map(moves?.map((m) => [m.move, uciToSan(fen, m.move)])), [moves, fen]);
  // Moves under 1% are hidden unless asked for (the most likely move always shows).
  const visible = moves ? (showAll ? moves : moves.filter((m, i) => i === 0 || m.p >= 0.01)) : [];

  return (
    <div className="space-y-2 p-2 text-sm">
      <div className="text-xs text-muted-foreground">
        {t.maia.intro(<b className="text-foreground">{params.elo_human}</b>, <b className="text-foreground">{params.engine_elo}</b>)}
        {maia.state === 'ready' && maia.info && (
          <span>
            {' '}
            Maia-3 23M · {maia.info.model === 'maia-fp16' ? 'fp16' : 'fp32'} · {maia.info.backend.toUpperCase()}
          </span>
        )}
      </div>
      {maia.state !== 'ready' && <div className="text-muted-foreground">{maia.state === 'loading' ? t.maia.loading : maia.state === 'error' ? t.maia.unavailable(maia.error) : t.maia.notLoaded}</div>}
      {maia.state === 'ready' && !moves && <div className="text-muted-foreground">…</div>}
      <div className="space-y-0.5">
        {visible.map((m) => (
          <button key={m.move} onClick={() => play(m.move)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-accent">
            <span className="w-14 shrink-0 font-medium">{sans.get(m.move)}</span>
            <span className="relative h-3 flex-1 overflow-hidden rounded-sm bg-muted">
              <span className="absolute inset-y-0 left-0 bg-purple-400/80" style={{ width: `${m.p * 100}%` }} />
            </span>
            <span className="w-12 shrink-0 text-right tabular-nums text-muted-foreground">{pct(m.p, m.p < 0.1 ? 1 : 0)}</span>
          </button>
        ))}
      </div>
      {moves && moves.length > visible.length && (
        <button className="text-xs text-muted-foreground underline" onClick={() => setShowAll(true)}>
          {t.maia.showAll(moves.length)}
        </button>
      )}
      {moves && showAll && (
        <button className="text-xs text-muted-foreground underline" onClick={() => setShowAll(false)}>
          {t.maia.showFewer}
        </button>
      )}
    </div>
  );
}
