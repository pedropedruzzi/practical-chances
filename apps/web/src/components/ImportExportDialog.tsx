import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Button } from '@/components/ui/button.tsx';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { exportPgn, importPgn, validateFen } from '@/lib/pgn.ts';
import { newTree } from '@/lib/tree.ts';
import { useT } from '@/i18n/index.ts';

export function ImportExportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const state = useAnalysis();
  const t = useT();
  const fen = currentNode(state).fen;
  const [fenText, setFenText] = useState('');
  const [pgnText, setPgnText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const pgn = open ? exportPgn(state.root, state.headers) : '';

  const loadFen = () => {
    const r = validateFen(fenText);
    if ('error' in r) return setError(r.error);
    state.load(newTree(r.fen));
    setError(null);
    onOpenChange(false);
  };
  const loadPgn = () => {
    try {
      const { root, headers } = importPgn(pgnText);
      state.load(root, headers);
      setError(null);
      onOpenChange(false);
    } catch (e) {
      setError(String((e as Error).message));
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'analysis.pgn';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t.importExport.title}</DialogTitle>
          <DialogDescription>{t.importExport.description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <section className="space-y-1">
            <div className="font-medium">{t.importExport.currentFen}</div>
            <input readOnly value={fen} onFocus={(e) => e.target.select()} className="h-8 w-full rounded-md border bg-background px-2 font-mono text-xs" />
          </section>
          <section className="space-y-1">
            <div className="font-medium">{t.importExport.loadFen}</div>
            <div className="flex gap-2">
              <input
                value={fenText}
                onChange={(e) => setFenText(e.target.value)}
                placeholder="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                className="h-8 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
              />
              <Button size="sm" onClick={loadFen} disabled={!fenText.trim()}>
                {t.importExport.load}
              </Button>
            </div>
          </section>
          <section className="space-y-1">
            <div className="font-medium">{t.importExport.loadPgn}</div>
            <textarea
              value={pgnText}
              onChange={(e) => setPgnText(e.target.value)}
              rows={5}
              placeholder="1. e4 e5 2. Nf3 (2. f4 exf4) 2... Nc6 *"
              className="w-full rounded-md border bg-background p-2 font-mono text-xs"
            />
            <Button size="sm" onClick={loadPgn} disabled={!pgnText.trim()}>
              {t.importExport.loadPgn}
            </Button>
          </section>
          {error && <div className="text-error">{error}</div>}
          <section className="space-y-1">
            <div className="font-medium">{t.importExport.exportPgn}</div>
            <textarea readOnly value={pgn} rows={4} className="w-full rounded-md border bg-background p-2 font-mono text-xs" />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(pgn)}>
                {t.importExport.copy}
              </Button>
              <Button size="sm" variant="outline" onClick={download}>
                {t.importExport.download}
              </Button>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
