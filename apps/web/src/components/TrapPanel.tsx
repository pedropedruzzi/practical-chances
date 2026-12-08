import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_PARAMS, fenAfterMoves, sideToMove, uciToSan, type CandidateEvaluation, type TrapAnalysis, type TrapParams } from '@practical-chances/core';
import { controller } from '@/engine/controller.ts';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { PREVIEW_ATTR, usePreview } from '@/state/preview.ts';
import { delta3, ms, pct, sanLine, score3 } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { Button } from '@/components/ui/button.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { Label } from '@/components/ui/label.tsx';
import { useT, type Messages } from '@/i18n/index.ts';

export function TrapPanel() {
  const root = useAnalysis((s) => s.root);
  const path = useAnalysis((s) => s.path);
  const version = useAnalysis((s) => s.version);
  const addLine = useAnalysis((s) => s.addLine);
  const traps = useEngine((s) => s.traps);
  const connected = useEngine((s) => s.connected);
  const settings = useEngine((s) => s.settings);
  const t = useT();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const node = useMemo(() => currentNode({ root, path }), [root, path, version]);
  const fen = node.fen;
  const here = traps.state !== 'idle' && traps.fen === fen;
  // While a deeper level runs, the previous level's complete result is shown.
  const analysis: TrapAnalysis | undefined =
    !here ? undefined : traps.state === 'done' ? traps.analysis : traps.state === 'running' ? traps.partial : undefined;
  const [selected, setSelected] = useState<string | undefined>();
  useEffect(() => setSelected(undefined), [fen]);

  const detail = analysis?.candidates.find((c) => c.move === selected) ?? analysis?.trap ?? analysis?.best;
  const engineSide = sideToMove(fen);

  const loadLine = (c: CandidateEvaluation, reply: { pv: string[] }) => {
    // Adds trap move + reply + Stockfish's line as a variation and goes to the position after the reply.
    addLine(path, [c.move, ...reply.pv], false);
    useAnalysis.getState().goto([...path, c.move, reply.pv[0]]);
  };

  return (
    <div className="space-y-3 text-sm">
      {!connected && <div className="text-muted-foreground">{t.traps.needsEngines}</div>}
      {connected && (
        <Verdict
          traps={here ? traps : { state: 'idle' }}
          manual={settings.trapMode === 'manual'}
          fen={fen}
        />
      )}

      {analysis && detail && detail.status === 'evaluated' && (
        <div className="rounded-md border bg-card">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b px-3 py-2">
            <span className="text-base font-semibold">
              {uciToSan(fen, detail.move)}
              {detail === analysis.best && <span className="ml-2 text-xs font-normal text-muted-foreground">{t.traps.bestMove}</span>}
              {detail.isTrap && <span className="ml-2 text-xs font-normal text-trap">{t.traps.trapMove}</span>}
            </span>
            <Metric label={t.traps.metric.cost} value={score3(detail.cost)} title={t.traps.metric.costTitle} />
            {detail !== analysis.best && <Metric label={t.traps.metric.gain} value={delta3(detail.gain)} title="E_hum(m) − E_hum(best)" />}
            <Metric label={t.traps.metric.fallProbability} value={pct(detail.fallProbability)} title={t.traps.metric.fallProbabilityTitle} />
            <Metric label={t.traps.metric.severity} value={score3(detail.severity)} title={t.traps.metric.severityTitle} />
            <Metric label="E_hum" value={score3(detail.humanScore)} title={t.traps.metric.humanScoreTitle} />
            <Metric label="E_obj" value={score3(detail.objectiveScore)} title={t.traps.metric.objectiveScoreTitle} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
            <thead className="text-muted-foreground">
              <tr className="text-left">
                <th className="px-3 py-1 font-normal">{t.traps.replies.humanReply}</th>
                <th className="px-2 py-1 text-right font-normal">p(r)</th>
                <th className="px-2 py-1 text-right font-normal" title={t.traps.replies.replyScoreTitle}>E(m, r)</th>
                <th className="px-2 py-1 text-right font-normal">{t.traps.replies.loss}</th>
                <th className="px-3 py-1 font-normal">{t.traps.replies.stockfishLine}</th>
              </tr>
            </thead>
            <tbody>
              {detail.replies!.map((r) => {
                const afterTrap = fenAfterMovesSafe(fen, detail.move);
                return (
                  <tr
                    key={r.move}
                    className={cn('cursor-pointer border-t hover:bg-accent', r.errorReply && 'text-error')}
                    onClick={() => {
                      usePreview.getState().clearNow();
                      loadLine(detail, r);
                    }}
                    {...PREVIEW_ATTR}
                    onMouseEnter={() => usePreview.getState().show({ fen: afterTrap, uci: r.move })}
                    onMouseLeave={() => usePreview.getState().clear()}
                    title={r.errorReply ? t.traps.replies.errorTitle : t.traps.replies.lineTitle}
                  >
                    <td className="px-3 py-1 font-medium">
                      {r.errorReply ? '✗ ' : '✓ '}
                      {uciToSan(afterTrap, r.move)}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{pct(r.p, 1)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{score3(r.score)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{r.loss > 0 ? delta3(r.loss) : '–'}</td>
                    <td className="max-w-0 truncate px-3 py-1 text-muted-foreground">
                      {sanLine(afterTrap, r.pv, 8)
                        .map((m) => `${m.number}${m.san}`)
                        .join(' ')}
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t text-muted-foreground">
                <td className="px-3 py-1" colSpan={5}>
                  {t.traps.replies.footer(pct(1 - (detail.coveredMass ?? 0), 1), engineSide)}
                </td>
              </tr>
            </tbody>
            </table>
          </div>
        </div>
      )}

      {analysis && analysis.candidates.length > 0 && (
        <div className="rounded-md border bg-card">
          <div className="border-b px-3 py-1.5 text-xs text-muted-foreground">
            {t.traps.candidates.title(settings.params.root_multipv)}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
            <thead className="text-muted-foreground">
              <tr className="text-right">
                <th className="px-3 py-1 text-left font-normal">{t.traps.candidates.move}</th>
                <th className="px-2 py-1 font-normal">E_obj</th>
                <th className="px-2 py-1 font-normal">{t.traps.metric.cost}</th>
                <th className="px-2 py-1 font-normal">E_hum</th>
                <th className="px-2 py-1 font-normal">{t.traps.metric.gain}</th>
                <th className="px-2 py-1 font-normal" title={t.traps.metric.fallProbabilityTitle}>{t.traps.metric.fallShort}</th>
                <th className="px-2 py-1 font-normal">{t.traps.metric.severity}</th>
                <th className="px-3 py-1 text-left font-normal">{t.traps.candidates.status}</th>
              </tr>
            </thead>
            <tbody>
              {analysis.candidates.map((c) => (
                <tr
                  key={c.move}
                  onClick={() => c.status === 'evaluated' && setSelected(c.move)}
                  {...PREVIEW_ATTR}
                  onMouseEnter={() => usePreview.getState().show({ fen, uci: c.move })}
                  onMouseLeave={() => usePreview.getState().clear()}
                  className={cn(
                    'border-t text-right tabular-nums',
                    c.status === 'evaluated' && 'cursor-pointer hover:bg-accent',
                    c.status !== 'evaluated' && 'text-muted-foreground',
                    detail?.move === c.move && 'bg-accent/60',
                  )}
                >
                  <td className={cn('px-3 py-1 text-left font-medium', c.isTrap && 'text-trap')}>{uciToSan(fen, c.move)}</td>
                  <td className="px-2 py-1">{score3(c.objectiveScore)}</td>
                  <td className="px-2 py-1">{c === analysis.best ? '–' : score3(c.cost)}</td>
                  <td className="px-2 py-1">{score3(c.humanScore)}</td>
                  <td className="px-2 py-1">{c === analysis.best ? '–' : delta3(c.gain)}</td>
                  <td className="px-2 py-1">{pct(c.fallProbability)}</td>
                  <td className="px-2 py-1">{c.fallProbability ? score3(c.severity) : '–'}</td>
                  <td className="px-3 py-1 text-left">{statusText(t, c, c === analysis.best, analysis.trap?.move)}</td>
                </tr>
              ))}
            </tbody>
            </table>
          </div>
        </div>
      )}

      <Controls />
    </div>
  );
}

function fenAfterMovesSafe(fen: string, move: string): string {
  try {
    return fenAfterMoves(fen, [move]);
  } catch {
    return fen;
  }
}

function statusText(t: Messages, c: CandidateEvaluation, isBest: boolean, chosen?: string): string {
  const m = t.traps.candidates;
  if (c.status === 'discarded') return m.discarded(c.discardReason === 'cost' ? m.discardCost : m.discardBand);
  if (isBest) return m.best;
  if (c.isTrap) return c.move === chosen ? m.trapChosen : m.trap;
  return m.noTrapLow((c.missed ?? []).map((x) => (x === 'gain' ? m.lowGain : m.lowFall)));
}

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="text-xs text-muted-foreground" title={title}>
      {label} <b className="text-sm font-semibold text-foreground tabular-nums">{value}</b>
    </span>
  );
}

function Verdict({ traps, manual, fen }: { traps: ReturnType<typeof useEngine.getState>['traps']; manual: boolean; fen: string }) {
  const t = useT();
  if (traps.state === 'idle') {
    return (
      <div className="flex items-center gap-3 rounded-md border bg-card px-4 py-3">
        <span className="text-muted-foreground">{manual ? t.traps.onDemand : t.traps.waiting}</span>
        <Button size="sm" className="ml-auto" onClick={() => controller.runTrapsNow()}>
          {t.traps.findTraps}
        </Button>
      </div>
    );
  }
  if (traps.state === 'error') {
    return <div className="rounded-md border border-error/50 bg-error/10 px-4 py-3 text-error">{t.traps.failed(traps.error)}</div>;
  }
  if (traps.state === 'running') {
    const p = traps.progress;
    const g = t.traps.progress;
    const text =
      !p ? g.starting
      : p.stage === 'cache' ? g.cache
      : p.stage === 'root' ? g.root(p.level, p.depth)
      : p.stage === 'maia' ? g.maia(p.level)
      : p.stage === 'replies' ? g.replies(p.level, p.done + 1, p.total)
      : g.deeper(p.level);
    if (traps.partial) {
      return (
        <Result
          a={traps.partial}
          fen={fen}
          status={
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 animate-pulse rounded-full bg-primary" /> {text}
            </span>
          }
        />
      );
    }
    return (
      <div className="rounded-md border border-dashed bg-card px-4 py-3">
        <div className="flex items-center gap-2 text-base font-semibold">
          <span className="size-2 animate-pulse rounded-full bg-primary" /> {t.traps.searching}
        </div>
        <div className="text-xs text-muted-foreground">{text}</div>
      </div>
    );
  }
  const a = traps.analysis;
  const stop = a.metrics.stopReason === 'max_depth' ? t.traps.stopMaxDepth : a.metrics.stopReason ? t.traps.stopBudget : undefined;
  return (
    <Result
      a={a}
      fen={fen}
      status={
        <>
          <span>{a.cacheHit ? t.traps.fromCache : ms(a.metrics.totalMs)}</span>
          {stop && <span title={t.traps.stoppedTitle}>{t.traps.stopped(stop)}</span>}
          <button className="ml-auto underline" onClick={() => controller.runTrapsNow(true)}>
            {t.traps.recompute}
          </button>
        </>
      }
    />
  );
}

function Result({ a, fen, status }: { a: TrapAnalysis; fen: string; status: React.ReactNode }) {
  const t = useT();
  const depth = a.metrics.depth ?? a.metrics.searches.find((s) => s.kind === 'root')?.depth;
  const footer = (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{t.traps.depth(depth ?? '–')}</span>
      {a.metrics.rootCoverageOpen && <span title={t.traps.rootCoverageOpenTitle}>{t.traps.rootCoverageOpen}</span>}
      {status}
    </div>
  );
  const natural = a.naturalTrap && a.best && (
    <div className="mt-2 rounded border border-trap/40 bg-trap/10 px-2 py-1 text-xs">
      {t.traps.naturalTrap(uciToSan(fen, a.best.move), pct(a.best.fallProbability))}
    </div>
  );
  if (a.verdict === 'found') {
    return (
      <div className="rounded-md border-2 border-trap bg-trap/15 px-4 py-3">
        <div className="text-lg font-bold text-trap">{t.traps.found(uciToSan(fen, a.trap!.move))}</div>
        <div className="text-xs">
          {t.traps.foundDetail(score3(a.trap!.cost), delta3(a.trap!.gain), useEngine.getState().settings.params.elo_human, pct(a.trap!.fallProbability))}
        </div>
        {natural}
        {footer}
      </div>
    );
  }
  return (
    <div className="rounded-md border-2 border-safe/60 bg-safe/10 px-4 py-3">
      <div className="text-lg font-bold text-safe">{t.traps.noTrap}</div>
      <div className="text-xs text-muted-foreground">{t.traps.notFound[a.notFoundReason!]}</div>
      {natural}
      {footer}
    </div>
  );
}

type NumericKey = 'elo_human' | 'max_cost' | 'min_gain' | 'min_fall_probability' | 'time_budget' | 'min_depth' | 'max_depth';
const CONTROLS: Array<{ key: NumericKey; label: string; step: number; min: number; max: number; scale?: number; unit?: string }> = [
  { key: 'elo_human', label: 'elo_human', step: 50, min: 600, max: 2600 },
  { key: 'max_cost', label: 'max_cost', step: 0.005, min: 0, max: 0.5 },
  { key: 'min_gain', label: 'min_gain', step: 0.005, min: 0, max: 0.5 },
  { key: 'min_fall_probability', label: 'min_fall_probability', step: 0.05, min: 0, max: 1 },
  { key: 'time_budget', label: 'time_budget', step: 0.5, min: 0.5, max: 120, scale: 1000, unit: 's' },
  { key: 'min_depth', label: 'min_depth', step: 1, min: 4, max: 40 },
  { key: 'max_depth', label: 'max_depth', step: 1, min: 4, max: 60 },
];

function Controls() {
  const settings = useEngine((s) => s.settings);
  const updateParams = useEngine((s) => s.updateParams);
  const updateSettings = useEngine((s) => s.updateSettings);
  const t = useT();
  const changed = CONTROLS.some((c) => settings.params[c.key] !== DEFAULT_PARAMS[c.key]);
  return (
    <div className="rounded-md border bg-card p-3">
      <div className="mb-2 flex items-center gap-3">
        <div className="flex items-center gap-2">
          <Switch
            id="auto-traps"
            checked={settings.trapMode === 'auto'}
            onCheckedChange={(v) => updateSettings({ trapMode: v ? 'auto' : 'manual' })}
          />
          <Label htmlFor="auto-traps">{t.traps.controls.auto}</Label>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          disabled={!changed}
          onClick={() => updateParams(Object.fromEntries(CONTROLS.map((c) => [c.key, DEFAULT_PARAMS[c.key]])) as Partial<TrapParams>)}
        >
          {t.traps.controls.restoreDefaults}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {CONTROLS.map((c) => (
          <ParamInput
            key={c.key}
            label={c.label}
            unit={c.unit}
            value={settings.params[c.key] / (c.scale ?? 1)}
            step={c.step}
            min={c.min}
            max={c.max}
            onCommit={(v) => updateParams({ [c.key]: Math.round(v * (c.scale ?? 1) * 1e6) / 1e6 } as Partial<TrapParams>)}
          />
        ))}
      </div>
    </div>
  );
}

function ParamInput(props: { label: string; value: number; step: number; min: number; max: number; unit?: string; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);
  const commit = () => {
    const v = Number(text);
    if (Number.isFinite(v) && v >= props.min && v <= props.max && v !== props.value) props.onCommit(v);
    else setText(String(props.value));
  };
  return (
    <label className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      <span className="font-mono">
        {props.label}
        {props.unit && ` (${props.unit})`}
      </span>
      <input
        type="number"
        className="h-8 rounded-md border bg-background px-2 text-sm text-foreground tabular-nums"
        value={text}
        step={props.step}
        min={props.min}
        max={props.max}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </label>
  );
}
