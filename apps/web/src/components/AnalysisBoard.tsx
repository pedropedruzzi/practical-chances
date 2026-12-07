import { useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { chessgroundDests } from 'chessops/compat';
import { positionFromFen, sideToMove } from '@practical-chances/core';
import { Chessground } from './Chessground.tsx';
import { PieceIcon } from './PieceIcon.tsx';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { useT } from '@/i18n/index.ts';
import { usePreview } from '@/state/preview.ts';

const PROMOTION_ROLES = [
  ['q', 'queen'],
  ['r', 'rook'],
  ['b', 'bishop'],
  ['n', 'knight'],
] as const;

export function AnalysisBoard() {
  const root = useAnalysis((s) => s.root);
  const t = useT();
  const path = useAnalysis((s) => s.path);
  const version = useAnalysis((s) => s.version);
  const orientation = useAnalysis((s) => s.orientation);
  const play = useAnalysis((s) => s.play);
  const live = useEngine((s) => s.live);
  const maia = useEngine((s) => s.maiaPrediction);
  const traps = useEngine((s) => s.traps);
  const settings = useEngine((s) => s.settings);
  const preview = usePreview((s) => s.preview);
  // No animation into or out of a hover preview.
  const wasPreview = useRef(false);
  const [promotion, setPromotion] = useState<{ orig: string; dest: string; color: 'white' | 'black' } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const api = useRef<Api | undefined>(undefined);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const node = useMemo(() => currentNode({ root, path }), [root, path, version]);

  const shapes = useMemo(() => {
    const out: DrawShape[] = [];
    if (settings.showMaiaArrows && maia?.fen === node.fen) {
      for (const m of maia.prediction.moves.slice(0, 5)) {
        if (m.p < 0.05) break;
        out.push({
          orig: m.move.slice(0, 2) as Key,
          dest: m.move.slice(2, 4) as Key,
          brush: 'purple',
          modifiers: { lineWidth: Math.max(2, Math.round(2 + 16 * m.p)) },
        });
      }
    }
    if (settings.showBestArrow && live?.fen === node.fen && live.lines[0]) {
      const best = live.lines[0].pv[0];
      out.push({ orig: best.slice(0, 2) as Key, dest: best.slice(2, 4) as Key, brush: 'paleBlue' });
    }
    if (traps.state === 'done' && traps.fen === node.fen && traps.analysis.trap) {
      const m = traps.analysis.trap.move;
      out.push({ orig: m.slice(0, 2) as Key, dest: m.slice(2, 4) as Key, brush: 'yellow' });
    }
    return out;
  }, [settings.showMaiaArrows, settings.showBestArrow, maia, live, traps, node.fen]);

  const config = useMemo<Config>(() => {
    if (preview) {
      const pos = positionFromFen(preview.fen);
      const turn = sideToMove(preview.fen);
      return {
        fen: preview.fen,
        orientation,
        turnColor: turn,
        check: pos.isCheck() ? turn : false,
        lastMove: undefined,
        coordinates: true,
        movable: { free: false, color: undefined, dests: new Map() },
        premovable: { enabled: false },
        drawable: {
          enabled: true,
          autoShapes: [{ orig: preview.uci.slice(0, 2) as Key, dest: preview.uci.slice(2, 4) as Key, brush: 'green' }],
        },
        animation: { enabled: false },
        highlight: { lastMove: false, check: true },
      };
    }
    const pos = positionFromFen(node.fen);
    const turn = sideToMove(node.fen);
    const last = node.uci;
    return {
      fen: node.fen,
      orientation,
      turnColor: turn,
      check: pos.isCheck() ? turn : false,
      lastMove: last ? ([last.slice(0, 2), last.slice(2, 4)] as Key[]) : undefined,
      coordinates: true,
      movable: {
        free: false,
        color: turn,
        dests: chessgroundDests(pos) as Map<Key, Key[]>,
        showDests: true,
        events: {
          after: (orig: Key, dest: Key) => {
            const piece = pos.board.get(squareIndex(orig));
            const rank = dest[1];
            if (piece?.role === 'pawn' && (rank === '8' || rank === '1')) setPromotion({ orig, dest, color: turn });
            else play(orig + dest);
          },
        },
      },
      premovable: { enabled: false },
      drawable: { enabled: true, autoShapes: shapes },
      animation: { enabled: !wasPreview.current, duration: 150 },
      highlight: { lastMove: true, check: true },
    };
  }, [node, orientation, shapes, play, preview]);

  useEffect(() => {
    wasPreview.current = !!preview;
  }, [preview]);

  return (
    <div ref={container} className="relative aspect-square w-full">
      <Chessground config={config} onApi={(a) => (api.current = a)} />
      {promotion && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/50" onClick={() => setPromotion(null)}>
          <div className="flex gap-2 rounded-lg bg-card p-3 shadow-xl" onClick={(e) => e.stopPropagation()}>
            {PROMOTION_ROLES.map(([ch, role]) => (
              <button
                key={ch}
                className="size-16 rounded-md bg-muted hover:bg-accent"
                onClick={() => {
                  play(promotion.orig + promotion.dest + ch);
                  setPromotion(null);
                }}
                title={t.board.role[role]}
              >
                <PieceIcon role={role} color={promotion.color} className="size-16" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function squareIndex(key: string): number {
  return (Number(key[1]) - 1) * 8 + (key.charCodeAt(0) - 97);
}
