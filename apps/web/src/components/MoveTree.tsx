import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fenKey, uciToSan } from '@practical-chances/core';
import { useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { PREVIEW_ATTR, usePreview } from '@/state/preview.ts';
import { moveNumber, pathEquals, type Path, type TreeNode } from '@/lib/tree.ts';
import { cn } from '@/lib/utils.ts';
import { useT } from '@/i18n/index.ts';

interface Menu {
  x: number;
  y: number;
  path: Path;
}

/** Move list with variations, rendered inline like Lichess' analysis board. */
export function MoveTree() {
  const root = useAnalysis((s) => s.root);
  const current = useAnalysis((s) => s.path);
  useAnalysis((s) => s.version);
  const goto = useAnalysis((s) => s.goto);
  const promote = useAnalysis((s) => s.promote);
  const deleteAt = useAnalysis((s) => s.deleteAt);
  const trapMarks = useEngine((s) => s.trapMarks);
  const [menu, setMenu] = useState<Menu | null>(null);
  const t = useT();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Scrolls only the move list (scrollIntoView would also scroll the page).
    const b = box.current;
    const el = b?.querySelector<HTMLElement>('[data-active="true"]');
    if (!b || !el) return;
    if (el.offsetTop < b.scrollTop) b.scrollTop = el.offsetTop - 8;
    else if (el.offsetTop + el.offsetHeight > b.scrollTop + b.clientHeight) b.scrollTop = el.offsetTop + el.offsetHeight - b.clientHeight + 8;
  }, [current]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);

  const moveEl = (node: TreeNode, parent: TreeNode, path: Path, forceNumber: boolean, variation: boolean) => {
    const active = pathEquals(path, current);
    const num = moveNumber(node, forceNumber);
    // A trap was found in the position after this move.
    const trap = trapMarks[fenKey(node.fen)];
    return (
      <button
        key={`m-${path.join(' ')}`}
        data-active={active}
        onClick={() => {
          usePreview.getState().clearNow();
          goto(path);
        }}
        {...PREVIEW_ATTR}
        onMouseEnter={() => usePreview.getState().show({ fen: parent.fen, uci: node.uci! })}
        onMouseLeave={() => usePreview.getState().clear()}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, path });
        }}
        title={trap ? t.moves.trapHere(uciToSan(node.fen, trap)) : undefined}
        className={cn(
          'mr-0.5 rounded px-1 py-0.5 hover:bg-accent',
          variation ? 'text-muted-foreground' : 'font-medium',
          trap && 'text-trap',
          active && 'bg-primary/80 text-primary-foreground hover:bg-primary',
          active && trap && 'ring-2 ring-trap ring-inset',
        )}
      >
        {num && <span className={cn('mr-0.5', active ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{num}</span>}
        {node.san}
        {node.glyph}
      </button>
    );
  };

  /** Renders the continuation of `parent`, with its variations in parentheses. */
  const renderFrom = (parent: TreeNode, parentPath: Path, variation: boolean, forceNumber: boolean, out: ReactNode[]) => {
    let node = parent;
    let path = parentPath;
    let force = forceNumber;
    while (node.children.length > 0) {
      const main = node.children[0];
      const mainPath = [...path, main.uci!];
      out.push(moveEl(main, node, mainPath, force, variation));
      force = false;
      const variations = node.children.slice(1);
      if (variations.length) {
        for (const v of variations) {
          const vPath = [...path, v.uci!];
          const inner: ReactNode[] = [moveEl(v, node, vPath, true, true)];
          renderFrom(v, vPath, true, false, inner);
          out.push(
            <div key={`v-${vPath.join(' ')}`} className="my-0.5 ml-3 border-l border-border pl-2 text-[13px]">
              <span className="text-muted-foreground">(</span>
              {inner}
              <span className="text-muted-foreground">)</span>
            </div>,
          );
        }
        force = true;
      }
      node = main;
      path = mainPath;
    }
  };

  const items: ReactNode[] = [];
  renderFrom(root, [], false, true, items);

  return (
    <div ref={box} className="relative h-full overflow-y-auto p-2 text-sm leading-7">
      {items.length === 0 ? <div className="text-muted-foreground">{t.moves.empty}</div> : items}
      {menu && (
        <div
          className="fixed z-50 min-w-44 rounded-md border bg-popover p-1 text-sm shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {[
            [t.moves.promoteVariation, () => promote(menu.path, false)],
            [t.moves.makeMainLine, () => promote(menu.path, true)],
            [t.moves.deleteFromHere, () => deleteAt(menu.path)],
          ].map(([label, action]) => (
            <button
              key={label as string}
              className="block w-full rounded px-2 py-1 text-left hover:bg-accent"
              onClick={() => {
                (action as () => void)();
                setMenu(null);
              }}
            >
              {label as string}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
