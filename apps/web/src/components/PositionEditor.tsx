import { useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '@lichess-org/chessground/api';
import type { Config } from '@lichess-org/chessground/config';
import type { Key, Role } from '@lichess-org/chessground/types';
import { INITIAL_FEN } from '@practical-chances/core';
import { Chessground } from './Chessground.tsx';
import { PieceIcon } from './PieceIcon.tsx';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Button } from '@/components/ui/button.tsx';
import { validateFen } from '@/lib/pgn.ts';
import { newTree } from '@/lib/tree.ts';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { cn } from '@/lib/utils.ts';
import { useLocale, useT } from '@/i18n/index.ts';

const ROLES: Role[] = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
type Brush = { kind: 'move' } | { kind: 'trash' } | { kind: 'piece'; role: Role; color: 'white' | 'black' };

/** Simple position editor: drag pieces, place them from the palette, set side to move and castling. */
export function PositionEditor({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const startFen = useAnalysis((s) => currentNode(s).fen);
  const load = useAnalysis((s) => s.load);
  const orientation = useAnalysis((s) => s.orientation);
  const t = useT();
  useLocale((s) => s.locale); // the FEN validation message follows the language
  const api = useRef<Api | undefined>(undefined);
  const [board, setBoard] = useState(startFen.split(' ')[0]);
  const [turn, setTurn] = useState<'w' | 'b'>(startFen.split(' ')[1] === 'b' ? 'b' : 'w');
  const [castling, setCastling] = useState(startFen.split(' ')[2] ?? '-');
  const [brush, setBrush] = useState<Brush>({ kind: 'move' });
  const brushRef = useRef(brush);
  brushRef.current = brush;

  // Start from the current analysis position each time the editor opens.
  useEffect(() => {
    if (!open) return;
    const [b, t, c] = startFen.split(' ');
    setBoard(b);
    setTurn(t === 'b' ? 'b' : 'w');
    setCastling(c ?? '-');
    setBrush({ kind: 'move' });
  }, [open, startFen]);

  const fen = `${board} ${turn} ${castling || '-'} - 0 1`;
  const validation = validateFen(fen);

  const config = useMemo<Config>(
    () => ({
      fen: startFen.split(' ')[0],
      orientation,
      coordinates: true,
      movable: { free: true, color: 'both' },
      draggable: { deleteOnDropOff: true },
      premovable: { enabled: false },
      animation: { enabled: false },
      highlight: { lastMove: false },
      events: {
        change: () => api.current && setBoard(api.current.getFen()),
        select: (key: Key) => {
          const b = brushRef.current;
          const a = api.current;
          if (!a || b.kind === 'move') return;
          a.setPieces(new Map([[key, b.kind === 'trash' ? undefined : { role: b.role, color: b.color }]]));
          a.selectSquare(null);
          setBoard(a.getFen());
        },
      },
    }),
    // The board is configured once per opening; later changes come from chessground itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, startFen],
  );

  const setPosition = (f: string) => {
    const [b, t, c] = f.split(' ');
    setBoard(b);
    setTurn(t === 'b' ? 'b' : 'w');
    setCastling(c);
    api.current?.set({ fen: b });
  };

  const toggleCastle = (flag: string) => {
    const set = new Set(castling.replace('-', '').split(''));
    if (set.has(flag)) set.delete(flag);
    else set.add(flag);
    setCastling(['K', 'Q', 'k', 'q'].filter((f) => set.has(f)).join('') || '-');
  };

  const palette = (color: 'white' | 'black') => (
    <div className="flex gap-1">
      {ROLES.map((role) => {
        const active = brush.kind === 'piece' && brush.role === role && brush.color === color;
        return (
          <button
            key={role}
            onClick={() => setBrush(active ? { kind: 'move' } : { kind: 'piece', role, color })}
            className={cn('rounded-md p-0.5 hover:bg-accent', active && 'bg-primary/40')}
            title={t.editor.place(color, role)}
          >
            <PieceIcon role={role} color={color} className="size-11" />
          </button>
        );
      })}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The open animation scales the dialog: Chessground measures the board while it is scaled, so redraw once it ends. */}
      <DialogContent className="max-h-[96vh] max-w-4xl overflow-y-auto sm:max-w-4xl" onAnimationEnd={() => api.current?.redrawAll()}>
        <DialogHeader>
          <DialogTitle>{t.editor.title}</DialogTitle>
          <DialogDescription>{t.editor.description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="w-full shrink-0 space-y-2 sm:w-[min(560px,calc(100vh-17rem))]">
            {palette(orientation === 'white' ? 'black' : 'white')}
            <div className="aspect-square w-full">{open && <Chessground config={config} onApi={(a) => (api.current = a)} />}</div>
            {palette(orientation)}
          </div>
          <div className="flex flex-1 flex-col gap-3 text-sm">
            <div className="flex gap-2">
              <Button size="sm" variant={brush.kind === 'move' ? 'default' : 'outline'} onClick={() => setBrush({ kind: 'move' })}>
                {t.editor.move}
              </Button>
              <Button size="sm" variant={brush.kind === 'trash' ? 'default' : 'outline'} onClick={() => setBrush({ kind: 'trash' })}>
                {t.editor.remove}
              </Button>
            </div>
            <div className="space-y-1">
              <div className="font-medium">{t.editor.sideToMove}</div>
              <div className="flex gap-2">
                {(['w', 'b'] as const).map((side) => (
                  <Button key={side} size="sm" variant={turn === side ? 'default' : 'outline'} onClick={() => setTurn(side)}>
                    {side === 'w' ? t.editor.white : t.editor.black}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <div className="font-medium">{t.editor.castling}</div>
              <div className="grid grid-cols-2 gap-1">
                {(['K', 'Q', 'k', 'q'] as const).map((flag) => (

                  <label key={flag} className="flex items-center gap-2">
                    <input type="checkbox" checked={castling.includes(flag)} onChange={() => toggleCastle(flag)} />
                    {t.editor.castle[flag]}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setPosition(INITIAL_FEN)}>
                {t.editor.startingPosition}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setPosition('8/8/8/8/8/8/8/8 w - - 0 1')}>
                {t.editor.clearBoard}
              </Button>
            </div>
            <input readOnly value={fen} className="h-8 rounded-md border bg-background px-2 font-mono text-xs" />
            {'error' in validation && <div className="text-xs text-error">{validation.error}</div>}
            <Button
              className="mt-auto"
              disabled={'error' in validation}
              onClick={() => {
                if ('fen' in validation) {
                  load(newTree(validation.fen));
                  onOpenChange(false);
                }
              }}
            >
              {t.editor.analyze}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
