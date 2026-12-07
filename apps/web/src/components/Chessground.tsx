import { useEffect, useRef } from 'react';
import { Chessground as createChessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';

/**
 * Thin React wrapper around Chessground: the board is created once and
 * reconfigured with `api.set` whenever the config changes. It redraws when
 * its size changes, since Chessground caches the board's bounds.
 */
export function Chessground({ config, onApi }: { config: Config; onApi?: (api: Api | undefined) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const api = useRef<Api | undefined>(undefined);

  useEffect(() => {
    if (!el.current) return;
    api.current = createChessground(el.current, config);
    onApi?.(api.current);
    const ro = new ResizeObserver(() => api.current?.redrawAll());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      api.current?.destroy();
      api.current = undefined;
      onApi?.(undefined);
    };
    // Created once; later changes go through api.set below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    api.current?.set(config);
  }, [config]);

  return <div ref={el} className="h-full w-full" />;
}
