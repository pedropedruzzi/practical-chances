import { useEffect, useState } from 'react';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, FlipVertical2, PencilRuler, Settings, Activity, FileInput, Menu } from 'lucide-react';
import { AnalysisBoard } from '@/components/AnalysisBoard.tsx';
import { EngineLines, EvalBar } from '@/components/EngineLines.tsx';
import { MoveTree } from '@/components/MoveTree.tsx';
import { MaiaPanel } from '@/components/MaiaPanel.tsx';
import { TrapPanel } from '@/components/TrapPanel.tsx';
import { CoachPanel } from '@/components/CoachPanel.tsx';
import { DownloadBanner } from '@/components/DownloadBanner.tsx';
import { ImportExportDialog } from '@/components/ImportExportDialog.tsx';
import { PositionEditor } from '@/components/PositionEditor.tsx';
import { SettingsDialog } from '@/components/SettingsDialog.tsx';
import { DevPanel } from '@/components/DevPanel.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { controller } from '@/engine/controller.ts';
import { useAnalysis } from '@/state/analysis.ts';
import { useUi } from '@/state/ui.ts';
import { useT } from '@/i18n/index.ts';
import { LanguageSelect } from '@/components/LanguageSelect.tsx';

type DialogName = 'import' | 'editor' | 'settings' | 'dev' | null;

export function App() {
  const [dialog, setDialog] = useState<DialogName>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const nav = useAnalysis();
  const ui = useUi();
  const t = useT();

  useEffect(() => {
    void controller.boot();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      // By physical key: on layouts where ` is a dead key (US International, Portuguese) e.key is 'Dead'.
      if (e.code === 'Backquote' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setDialog((d) => (d === 'dev' ? null : 'dev'));
        return;
      }
      if (dialog || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useAnalysis.getState();
      const actions: Record<string, () => void> = {
        ArrowLeft: s.prev,
        ArrowRight: s.next,
        ArrowUp: s.first,
        Home: s.first,
        ArrowDown: s.last,
        End: s.last,
        f: s.flip,
      };
      const action = actions[e.key];
      if (action) {
        e.preventDefault();
        action();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog]);

  return (
    <div className="mx-auto flex min-h-full max-w-[1400px] flex-col gap-3 p-3">
      <header className="flex items-center gap-2">
        <h1 className="truncate text-lg font-semibold tracking-tight">
          Practical Chances <span className="text-muted-foreground">Lab</span>
        </h1>
        {/* Wide screens: the actions in the header. Narrow screens: behind a menu button. */}
        <div className="ml-auto hidden items-center gap-1 md:flex">
          <LanguageSelect />
          <HeaderActions open={setDialog} />
        </div>
        <div className="relative ml-auto md:hidden">
          <Button size="icon" variant="ghost" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} title={t.app.menu}>
            <Menu />
          </Button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 z-50 mt-1 flex w-56 flex-col gap-1 rounded-md border bg-popover p-1 shadow-lg [&>button]:justify-start">
                <LanguageSelect />
                <HeaderActions
                  open={(d) => {
                    setMenuOpen(false);
                    setDialog(d);
                  }}
                  labels
                />
              </div>
            </>
          )}
        </div>
      </header>
      <DownloadBanner />
      <main className="grid flex-1 gap-4 lg:grid-cols-[minmax(320px,640px)_minmax(360px,1fr)]">
        <section className="flex flex-col gap-2">
          <div className="flex gap-1.5">
            <EvalBar />
            <AnalysisBoard />
          </div>
          <div className="flex items-center justify-center gap-1">
            <Button size="icon" variant="ghost" onClick={nav.first} title={t.app.firstMove}>
              <ChevronFirst />
            </Button>
            <Button size="icon" variant="ghost" onClick={nav.prev} title={t.app.previousMove}>
              <ChevronLeft />
            </Button>
            <Button size="icon" variant="ghost" onClick={nav.next} title={t.app.nextMove}>
              <ChevronRight />
            </Button>
            <Button size="icon" variant="ghost" onClick={nav.last} title={t.app.lastMove}>
              <ChevronLast />
            </Button>
            <Button size="icon" variant="ghost" onClick={nav.flip} title={t.app.flipBoard}>
              <FlipVertical2 />
            </Button>
          </div>
        </section>
        <section className="flex min-w-0 flex-col gap-3">
          <EngineLines />
          {/* Moves and Maia share a fixed-height box; traps and the AI coach share the tabs below. */}
          <Tabs value={ui.sideTab} onValueChange={ui.setSideTab} className="gap-0 overflow-hidden rounded-md border bg-card">
            <TabsList className="m-1">
              <TabsTrigger value="moves">{t.app.movesTab}</TabsTrigger>
              <TabsTrigger value="maia">{t.app.maiaTab}</TabsTrigger>
            </TabsList>
            <TabsContent value="moves" className="h-44 overflow-hidden border-t">
              <MoveTree />
            </TabsContent>
            <TabsContent value="maia" className="h-44 overflow-y-auto border-t">
              <MaiaPanel />
            </TabsContent>
          </Tabs>
          <Tabs value={ui.bottomTab} onValueChange={ui.setBottomTab} className="gap-2">
            <TabsList>
              <TabsTrigger value="traps">{t.app.trapsTab}</TabsTrigger>
              <TabsTrigger value="coach">{t.app.coachTab}</TabsTrigger>
            </TabsList>
            <TabsContent value="traps">
              <TrapPanel />
            </TabsContent>
            <TabsContent value="coach">
              <CoachPanel />
            </TabsContent>
          </Tabs>
        </section>
      </main>
      <footer className="text-center text-xs text-muted-foreground">
        Stockfish (GPL-3.0) · {t.app.footerCredits} · Chessground (GPL-3.0) · {t.app.footerDev}
      </footer>
      <ImportExportDialog open={dialog === 'import'} onOpenChange={(v) => setDialog(v ? 'import' : null)} />
      <PositionEditor open={dialog === 'editor'} onOpenChange={(v) => setDialog(v ? 'editor' : null)} />
      <SettingsDialog open={dialog === 'settings'} onOpenChange={(v) => setDialog(v ? 'settings' : null)} />
      <DevPanel open={dialog === 'dev'} onOpenChange={(v) => setDialog(v ? 'dev' : null)} />
    </div>
  );
}

/** The header's dialog buttons; `labels` also names the settings button (in the narrow-screen menu). */
function HeaderActions({ open, labels = false }: { open: (d: Exclude<DialogName, null>) => void; labels?: boolean }) {
  const t = useT();
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => open('import')} title={t.app.importExportTitle}>
        <FileInput /> FEN / PGN
      </Button>
      <Button size="sm" variant="ghost" onClick={() => open('editor')} title={t.app.editorTitle}>
        <PencilRuler /> {t.app.editor}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => open('dev')} title={t.app.metricsTitle}>
        <Activity /> {t.app.metrics}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => open('settings')} title={t.app.settings}>
        <Settings /> {labels && t.app.settings}
      </Button>
    </>
  );
}
