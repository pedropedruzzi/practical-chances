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
    // Chessground also caches where the board is, and only forgets it on scroll and window
    // resize. A banner appearing above the board moves it without either, and clicks land on
    // the wrong squares; so measure again at every press, before Chessground handles it.
    const target = el.current;
    const remeasure = () => api.current?.state.dom.bounds.clear();
    target.addEventListener('mousedown', remeasure, { capture: true });
    target.addEventListener('touchstart', remeasure, { capture: true, passive: true });
    return () => {
      target.removeEventListener('mousedown', remeasure, { capture: true });
      target.removeEventListener('touchstart', remeasure, { capture: true });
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
