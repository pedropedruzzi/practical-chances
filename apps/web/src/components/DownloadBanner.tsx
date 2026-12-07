import { Button } from '@/components/ui/button.tsx';
import { Progress } from '@/components/ui/progress.tsx';
import { controller } from '@/engine/controller.ts';
import { useEngine } from '@/state/engine.ts';
import { bytes } from '@/lib/format.ts';
import { useT } from '@/i18n/index.ts';

/** Consent prompt, single combined progress bar and engine start-up status. */
export function DownloadBanner() {
  const assets = useEngine((s) => s.assets);
  const isolated = useEngine((s) => s.isolated);
  const sf = useEngine((s) => s.stockfish);
  const maia = useEngine((s) => s.maia);
  const t = useT();

  return (
    <>
      {!isolated && (
        <Banner tone="error">
          {t.download.notIsolated(
            <code>crossOriginIsolated</code>,
            <code>Cross-Origin-Opener-Policy: same-origin</code>,
            <code>Cross-Origin-Embedder-Policy: require-corp</code>,
          )}
        </Banner>
      )}
      {assets.state === 'unavailable' && <Banner tone="error">{assets.error}</Banner>}
      {assets.state === 'prompt' && (
        <Banner tone="info">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              {assets.reason === 'fp32-fallback'
                ? t.download.fp32Fallback
                : t.download.prompt}
              <b>{bytes(assets.bytes)}</b>
              {t.download.cachedAfter}
            </span>
            <div className="ml-auto flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => controller.declineDownload()}>
                {t.download.notNow}
              </Button>
              <Button size="sm" onClick={() => controller.acceptDownload()}>
                {t.download.download(bytes(assets.bytes))}
              </Button>
            </div>
          </div>
        </Banner>
      )}
      {assets.state === 'declined' && (
        <Banner tone="muted">
          <div className="flex items-center gap-3">
            <span>{t.download.declined}</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => controller.askAgain()}>
              {t.download.downloadEngines(bytes(assets.bytes))}
            </Button>
          </div>
        </Banner>
      )}
      {assets.state === 'downloading' && (
        <Banner tone="info">
          <div className="flex items-center gap-3">
            <span className="shrink-0">{t.download.downloading}</span>
            <Progress value={(assets.progress.received / Math.max(1, assets.progress.total)) * 100} className="flex-1" />
            <span className="shrink-0 tabular-nums text-xs">
              {bytes(assets.progress.received)} / {bytes(assets.progress.total)}
            </span>
          </div>
        </Banner>
      )}
      {assets.state === 'error' && (
        <Banner tone="error">
          <div className="flex items-center gap-3">
            <span>{t.download.failed(assets.error)}</span>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => controller.askAgain()}>
              {t.download.retry}
            </Button>
          </div>
        </Banner>
      )}
      {assets.state === 'ready' && (sf.state === 'loading' || maia.state === 'loading') && (
        <Banner tone="muted">
          {t.download.starting} Stockfish {sf.state === 'ready' ? '✓' : '…'} · Maia {maia.state === 'ready' ? '✓' : '…'}
        </Banner>
      )}
      {(sf.state === 'error' || maia.state === 'error') && (
        <Banner tone="error">
          {sf.state === 'error' && <div>{t.download.sfFailed(sf.error)}</div>}
          {maia.state === 'error' && <div>{t.download.maiaFailed(maia.error)}</div>}
        </Banner>
      )}
    </>
  );
}

function Banner({ tone, children }: { tone: 'info' | 'error' | 'muted'; children: React.ReactNode }) {
  const cls =
    tone === 'error' ? 'border-error/50 bg-error/10 text-error'
    : tone === 'info' ? 'border-primary/40 bg-primary/10'
    : 'border-border bg-muted text-muted-foreground';
  return <div className={`rounded-md border px-3 py-2 text-sm ${cls}`}>{children}</div>;
}
