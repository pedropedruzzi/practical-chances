import { create } from 'zustand';

/** Hovering a move (move list, engine line, trap tables) previews the position before it, with the move as an arrow. */
export interface Preview {
  /** Position before the move. */
  fen: string;
  /** The move, UCI. */
  uci: string;
}

/** Delay before leaving the preview, so moving from one move to the next does not flash the current position. */
const CLEAR_DELAY_MS = 150;
let pending: ReturnType<typeof setTimeout> | undefined;

function cancel() {
  if (pending !== undefined) clearTimeout(pending);
  pending = undefined;
}

export const usePreview = create<{ preview?: Preview; show(p: Preview): void; clear(): void; clearNow(): void }>((set) => ({
  preview: undefined,
  show: (preview) => {
    cancel();
    set({ preview });
  },
  clear: () => {
    if (pending !== undefined) return;
    pending = setTimeout(() => {
      pending = undefined;
      set({ preview: undefined });
    }, CLEAR_DELAY_MS);
  },
  clearNow: () => {
    cancel();
    set({ preview: undefined });
  },
}));

/** Elements that show a preview on hover carry this attribute. */
export const PREVIEW_ATTR = { 'data-move-preview': '' } as const;

// Safety net: a missed mouseleave (e.g. the page scrolled under the pointer)
// must not leave the board stuck on a preview.
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!usePreview.getState().preview) return;
      if (!(e.target instanceof Element) || !e.target.closest('[data-move-preview]')) usePreview.getState().clear();
    },
    { passive: true },
  );
}
