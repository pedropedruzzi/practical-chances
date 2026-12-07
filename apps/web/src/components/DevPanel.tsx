import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { clearMetrics, db, exportMetrics, recordEvent, type AnalysisRow, type EventRow } from '@practical-chances/engines-web';
import { isGameOver, uciToSan, type TrapAnalysis } from '@practical-chances/core';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import { Button } from '@/components/ui/button.tsx';
import { controller } from '@/engine/controller.ts';
import { currentNode, useAnalysis } from '@/state/analysis.ts';
import { useEngine } from '@/state/engine.ts';
import { aggregate, histogram, type Summary } from '@/lib/metrics.ts';
import { bytes, ms, pct, score3 } from '@/lib/format.ts';
import { historyFens } from '@/lib/tree.ts';
import { samplePositions, treePositions } from '@/lib/samples.ts';
import type { MaiaPrecisionResult } from '@/engine/controller.ts';

/** Developer panel (toggle with the ` key): local metrics, noise and Elo sensitivity tools. */
export function DevPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [rows, setRows] = useState<AnalysisRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const traps = useEngine((s) => s.traps);

  const refresh = useCallback(async () => {
    setRows(await db.analyses.orderBy('createdAt').toArray());
    setEvents(await db.events.orderBy('createdAt').toArray());
  }, []);
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh, traps]);

  const download = async () => {
    const data = await exportMetrics();
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `practical-chances-metrics-${new Date().toISOString().slice(0, 19)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Developer metrics</DialogTitle>
          <DialogDescription>
            Stored locally in IndexedDB, never sent anywhere. {rows.length} analyses, {events.length} events.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            Refresh
          </Button>
          <Button size="sm" variant="outline" onClick={() => void download()}>
            Export JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await clearMetrics();
              await refresh();
            }}
          >
            Clear metrics
          </Button>
        </div>
        <Tabs defaultValue="last">
          <TabsList>
            <TabsTrigger value="last">Last analysis</TabsTrigger>
            <TabsTrigger value="aggregates">Aggregates</TabsTrigger>
            <TabsTrigger value="environment">Environment</TabsTrigger>
            <TabsTrigger value="noise">Noise</TabsTrigger>
            <TabsTrigger value="elo">Elo sensitivity</TabsTrigger>
            <TabsTrigger value="precision">Maia precision</TabsTrigger>
          </TabsList>
          <TabsContent value="last">
            <LastAnalysis analysis={traps.state === 'done' ? traps.analysis : undefined} row={rows[rows.length - 1]} />
          </TabsContent>
          <TabsContent value="aggregates">
            <Aggregates rows={rows} />
          </TabsContent>
          <TabsContent value="environment">
            <Environment events={events} />
          </TabsContent>
          <TabsContent value="noise">
            <NoiseTool events={events.filter((e) => e.kind === 'noise')} onDone={refresh} />
          </TabsContent>
          <TabsContent value="elo">
            <EloTool events={events.filter((e) => e.kind === 'elo-sensitivity')} onDone={refresh} />
          </TabsContent>
          <TabsContent value="precision">
            <PrecisionTool events={events.filter((e) => e.kind === 'maia-precision')} onDone={refresh} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function Kv({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 text-xs">
      {items.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function LastAnalysis({ analysis, row }: { analysis?: TrapAnalysis & { cacheHit: boolean }; row?: AnalysisRow }) {
  if (!analysis) return <p className="text-sm text-muted-foreground">No trap analysis on the current position yet.{row && ' (The latest stored run is in Aggregates.)'}</p>;
  const m = analysis.metrics;
  const total = Math.max(1, ...m.stages.map((s) => s.startMs + s.durationMs));
  const colors: Record<string, string> = { root: 'bg-sky-500', maia: 'bg-purple-500', replies: 'bg-amber-500', aggregate: 'bg-emerald-500' };
  return (
    <div className="space-y-3 text-sm">
      <Kv
        items={[
          ['verdict', analysis.verdict + (analysis.notFoundReason ? ` (${analysis.notFoundReason})` : '')],
          ['cache hit', analysis.cacheHit ? 'yes (timings are from the original run)' : 'no'],
          ['total', ms(m.totalMs)],
          ['params hash', <code key="h">{analysis.paramsHash}</code>],
          ['engine / model', `${analysis.engineId} · ${analysis.humanModelId}`],
          ['candidates', `${m.candidatesGenerated} generated, ${m.candidatesDiscarded.cost} discarded by cost, ${m.candidatesDiscarded.band} by band, ${m.candidatesEvaluated} evaluated`],
          [
            'levels',
            (m.levels ?? [])
              .map((l) => `d${l.depth} ${ms(l.timeMs)} ${l.completed ? `${l.verdict}${l.trap ? ` ${uciToSan(analysis.fen, l.trap)}` : ''}` : 'interrupted'}`)
              .join(' → ') || '–',
          ],
          ['stopped by', m.stopReason === 'max_depth' ? 'max_depth' : m.stopReason === 'estimate' ? 'next level would not fit the budget' : m.stopReason === 'budget' ? 'budget ran out mid-level (dropped)' : '–'],
          ['root coverage open', m.rootCoverageOpen ? 'yes: the last root line was within max_cost' : 'no'],
        ]}
      />
      <div>
        <div className="mb-1 text-xs text-muted-foreground">Timeline of the result's level (depth {m.depth ?? '–'})</div>
        <div className="relative h-6 w-full overflow-hidden rounded bg-muted">
          {m.stages.map((s) => (
            <div
              key={s.stage}
              className={`absolute inset-y-0 ${colors[s.stage]} opacity-80`}
              style={{ left: `${(s.startMs / total) * 100}%`, width: `${Math.max(0.5, (s.durationMs / total) * 100)}%` }}
              title={`${s.stage}: ${ms(s.durationMs)}`}
            />
          ))}
        </div>
        <div className="mt-1 flex gap-3 text-xs">
          {m.stages.map((s) => (
            <span key={s.stage}>
              <span className={`mr-1 inline-block size-2 rounded-full ${colors[s.stage]}`} />
              {s.stage} {ms(s.durationMs)}
            </span>
          ))}
        </div>
      </div>
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-right">
            <th className="text-left font-normal">search</th>
            <th className="font-normal">level</th>
            <th className="font-normal">time</th>
            <th className="font-normal">depth</th>
            <th className="font-normal">nodes</th>
            <th className="font-normal">nps</th>
          </tr>
        </thead>
        <tbody>
          {m.searches.map((s, i) => (
            <tr key={i} className="border-t text-right tabular-nums">
              <td className="text-left">{s.kind === 'root' ? 'root' : `replies to ${uciToSan(analysis.fen, s.move!)}`}</td>
              <td>{s.level ?? '–'}</td>
              <td>{ms(s.timeMs)}</td>
              <td>{s.depth}</td>
              <td>{s.nodes.toLocaleString()}</td>
              <td>{(s.nps / 1e6).toFixed(2)} M</td>
            </tr>
          ))}
          {m.maiaBatches.map((b, i) => (
            <tr key={`m${i}`} className="border-t text-right tabular-nums">
              <td className="text-left">Maia batch ({b.size} positions)</td>
              <td />
              <td>{ms(b.latencyMs)}</td>
              <td colSpan={3} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SummaryRow({ label, s, fmt = ms }: { label: string; s: Summary; fmt?: (x: number | undefined) => string }) {
  return (
    <tr className="border-t text-right tabular-nums">
      <td className="text-left">{label}</td>
      <td>{s.n}</td>
      <td>{fmt(s.median)}</td>
      <td>{fmt(s.p90)}</td>
      <td>{fmt(s.mean)}</td>
    </tr>
  );
}

function Histogram({ label, values, min, max }: { label: string; values: number[]; min: number; max: number }) {
  const bins = histogram(values, min, max, 10);
  const top = Math.max(1, ...bins);
  return (
    <div>
      <div className="text-xs text-muted-foreground">
        {label} (n={values.length}, {min}–{max})
      </div>
      <div className="flex h-12 items-end gap-0.5">
        {bins.map((b, i) => (
          <div key={i} className="flex-1 rounded-t bg-trap/70" style={{ height: `${(b / top) * 100}%` }} title={String(b)} />
        ))}
      </div>
    </div>
  );
}

function Aggregates({ rows }: { rows: AnalysisRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No analyses recorded yet.</p>;
  const a = aggregate(rows);
  const n = (x: number | undefined) => (x === undefined ? '–' : x.toFixed(1));
  return (
    <div className="space-y-4 text-sm">
      <Kv
        items={[
          ['runs', `${a.runs} (${a.computed} computed, cache hit rate ${pct(a.cacheHitRate)})`],
          ['verdicts', `found ${pct(a.verdicts.found)} · not found ${pct(a.verdicts.not_found)}`],
          ['natural trap rate', pct(a.naturalTrapRate)],
          ['stopped by time budget', `${pct(a.stoppedByBudgetRate)} (level dropped mid-way: ${pct(a.levelDroppedRate)})`],
          ['root coverage open rate', pct(a.rootCoverageOpenRate)],
        ]}
      />
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-right">
            <th className="text-left font-normal">computed runs</th>
            <th className="font-normal">n</th>
            <th className="font-normal">median</th>
            <th className="font-normal">p90</th>
            <th className="font-normal">mean</th>
          </tr>
        </thead>
        <tbody>
          <SummaryRow label="total time" s={a.stages.total} />
          <SummaryRow label="root search" s={a.stages.root} />
          <SummaryRow label="Maia" s={a.stages.maia} />
          <SummaryRow label="reply searches" s={a.stages.replies} />
          <SummaryRow label="aggregation" s={a.stages.aggregate} />
          <SummaryRow label="Maia batch latency" s={a.maiaLatency} />
          <SummaryRow label="depth reached" s={a.rootDepth} fmt={n} />
          <SummaryRow label="root nps (M)" s={{ ...a.rootNps, median: a.rootNps.median && a.rootNps.median / 1e6, p90: a.rootNps.p90 && a.rootNps.p90 / 1e6, mean: a.rootNps.mean && a.rootNps.mean / 1e6 }} fmt={(x) => (x === undefined ? '–' : x.toFixed(2))} />
          <SummaryRow label="covered mass" s={a.coveredMass} fmt={(x) => pct(x, 1)} />
          <SummaryRow label="candidates generated" s={a.candidates.generated} fmt={n} />
          <SummaryRow label="discarded (cost)" s={a.candidates.discardedCost} fmt={n} />
          <SummaryRow label="discarded (band)" s={a.candidates.discardedBand} fmt={n} />
          <SummaryRow label="evaluated" s={a.candidates.evaluated} fmt={n} />
        </tbody>
      </table>
      <div>
        <div className="mb-1 text-xs font-medium">Quality of chosen traps</div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Histogram label="cost" values={a.quality.cost} min={0} max={0.05} />
          <Histogram label="gain" values={a.quality.gain} min={0} max={0.1} />
          <Histogram label="fall probability" values={a.quality.fallProbability} min={0} max={1} />
          <Histogram label="severity" values={a.quality.severity} min={0} max={1} />
        </div>
      </div>
    </div>
  );
}

function Environment({ events }: { events: EventRow[] }) {
  const env = [...events].reverse().find((e) => e.kind === 'environment')?.data as Record<string, unknown> | undefined;
  const init = [...events].reverse().find((e) => e.kind === 'init' && (e.data as { kind: string }).kind === 'ready')?.data as
    | { stockfish: Record<string, number | string>; maia: Record<string, unknown> }
    | undefined;
  const downloads = events.filter((e) => e.kind === 'download');
  return (
    <div className="space-y-4 text-sm">
      {env ? (
        <Kv
          items={[
            ['browser', String(env.userAgent)],
            ['platform', String(env.platform)],
            ['hardwareConcurrency', String(env.hardwareConcurrency)],
            ['device memory', env.deviceMemoryGb ? `${env.deviceMemoryGb} GB (approx.)` : 'n/a'],
            ['crossOriginIsolated', String(env.crossOriginIsolated)],
            ['Maia backend', `${env.maiaBackend} · ${env.maiaModel} · ${env.maiaThreads} WASM threads`],
            ['Stockfish', `${env.sfThreads} threads · ${env.sfHashMb} MB hash`],
            ['assets', (env.assets as Array<{ id: string; version: string }>)?.map((a) => `${a.id}=${a.version}`).join(', ')],
          ]}
        />
      ) : (
        <p className="text-muted-foreground">No environment recorded yet (recorded when the engines start).</p>
      )}
      {init && (
        <Kv
          items={[
            ['Stockfish ready', `${ms(Number(init.stockfish.readyMs))} (load ${ms(Number(init.stockfish.loadMs))}) — ${init.stockfish.engineName}`],
            ['Maia ready', `${ms(Number(init.maia.readyMs))} (read ${ms(Number(init.maia.readMs))}, compile ${ms(Number(init.maia.compileMs))})`],
            ['Maia fallbacks', (init.maia.fallbackErrors as string[])?.join('; ') || 'none'],
          ]}
        />
      )}
      <div>
        <div className="mb-1 text-xs font-medium">Download log</div>
        <table className="w-full text-xs">
          <tbody>
            {downloads.slice(-20).map((e) => {
              const d = e.data as { kind: string; files?: Array<{ id: string; bytes: number; durationMs: number; throughput: number; attempts: number; ok: boolean }>; cacheHits?: string[]; missing?: string[] };
              return (
                <tr key={e.id} className="border-t align-top">
                  <td className="pr-3 text-muted-foreground">{new Date(e.createdAt).toLocaleString()}</td>
                  <td className="pr-3">{d.kind}</td>
                  <td>
                    {d.kind === 'startup-check' && `cache hits: ${d.cacheHits?.join(', ') || 'none'}; missing: ${d.missing?.join(', ') || 'none'}`}
                    {d.files?.map((f) => (
                      <div key={f.id}>
                        {f.id}: {bytes(f.bytes)} in {ms(f.durationMs)} ({bytes(f.throughput)}/s), {f.attempts} attempt(s){f.ok ? '' : ' — failed'}
                      </div>
                    ))}
                    {!['startup-check'].includes(d.kind) && !d.files && JSON.stringify(d)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface NoiseResult {
  fen: string;
  runs: number;
  objective: Array<{ move: string; n: number; mean: number; sd: number }>;
  maxObjectiveSd: number;
  maxReplySd: number;
  verdictStability: number;
  trapStability: number;
  verdicts: string[];
  traps: Array<string | null>;
}

function NoiseTool({ events, onDone }: { events: EventRow[]; onDone: () => void }) {
  const [runs, setRuns] = useState(5);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<NoiseResult | null>(null);
  const run = async () => {
    const a = useAnalysis.getState();
    const node = currentNode(a);
    if (isGameOver(node.fen)) return;
    controller.pausePosition();
    setProgress(`0/${runs}`);
    try {
      const r = await controller.call<NoiseResult>(
        'noise',
        { fen: node.fen, history: historyFens(a.root, a.path), params: useEngine.getState().settings.params, runs },
        { onEvent: (e: { done: number; total: number }) => setProgress(`${e.done}/${e.total}`) },
      );
      setResult(r);
      await recordEvent('noise', r);
      onDone();
    } finally {
      setProgress(null);
      controller.onPositionChange();
    }
  };
  const last = result ?? ([...events].reverse()[0]?.data as NoiseResult | undefined);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        Repeats the full trap search N times on the current position, without cache, to measure the variation of E_obj and E(m, r) caused by
        multithreaded Stockfish. max_cost and error_threshold need to sit above this noise.
      </p>
      <div className="flex items-center gap-2">
        <label className="text-xs">
          N{' '}
          <input type="number" min={2} max={50} value={runs} onChange={(e) => setRuns(Number(e.target.value))} className="h-7 w-16 rounded border bg-background px-2" />
        </label>
        <Button size="sm" disabled={!!progress} onClick={() => void run()}>
          {progress ? `Running ${progress}…` : 'Repeat on current position'}
        </Button>
      </div>
      {last && (
        <div className="space-y-2">
          <Kv
            items={[
              ['position', <code key="f" className="text-[11px]">{last.fen}</code>],
              ['runs', last.runs],
              ['max sd of E_obj', score3(last.maxObjectiveSd)],
              ['max sd of E(m, r)', score3(last.maxReplySd)],
              ['verdict stability', `${pct(last.verdictStability)} (${last.verdicts.join(', ')})`],
              ['chosen trap stability', `${pct(last.trapStability)} (${last.traps.map((t) => (t ? uciToSan(last.fen, t) : '–')).join(', ')})`],
            ]}
          />
          <table className="text-xs">
            <thead className="text-muted-foreground">
              <tr className="text-right">
                <th className="pr-4 text-left font-normal">move</th>
                <th className="pr-4 font-normal">n</th>
                <th className="pr-4 font-normal">mean E_obj</th>
                <th className="font-normal">sd</th>
              </tr>
            </thead>
            <tbody>
              {last.objective.map((o) => (
                <tr key={o.move} className="text-right tabular-nums">
                  <td className="pr-4 text-left">{uciToSan(last.fen, o.move)}</td>
                  <td className="pr-4">{o.n}</td>
                  <td className="pr-4">{score3(o.mean)}</td>
                  <td>{score3(o.sd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface EloResult {
  n: number;
  engineEloA: number;
  engineEloB: number;
  eloHuman: number;
  meanTv: number;
  maxTv: number;
  meanKl: number;
  topMoveChangeRate: number;
}

function EloTool({ events, onDone }: { events: EventRow[]; onDone: () => void }) {
  const [a, setA] = useState(2000);
  const [b, setB] = useState(2500);
  const [busy, setBusy] = useState(false);
  const root = useAnalysis((s) => s.root);
  useAnalysis((s) => s.version);
  const positions = treePositions(root);
  const run = async () => {
    setBusy(true);
    try {
      const r = await controller.call<EloResult>('eloSensitivity', {
        positions: positions.slice(0, 300),
        eloHuman: useEngine.getState().settings.params.elo_human,
        engineEloA: a,
        engineEloB: b,
      });
      await recordEvent('elo-sensitivity', r);
      onDone();
    } finally {
      setBusy(false);
    }
  };
  const history = [...events].reverse().map((e) => e.data as EloResult);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        How much Maia&apos;s prediction for the human changes with the engine&apos;s Elo (oppo_elo), over every position in the current move tree
        ({positions.length}). Used to decide whether 2500 stays as engine_elo.
      </p>
      <div className="flex items-center gap-2 text-xs">
        engine_elo A <input type="number" value={a} onChange={(e) => setA(Number(e.target.value))} className="h-7 w-20 rounded border bg-background px-2" />
        B <input type="number" value={b} onChange={(e) => setB(Number(e.target.value))} className="h-7 w-20 rounded border bg-background px-2" />
        <Button size="sm" disabled={busy || positions.length === 0} onClick={() => void run()}>
          {busy ? 'Running…' : 'Compare'}
        </Button>
      </div>
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-right">
            <th className="text-left font-normal">A vs B (elo_human)</th>
            <th className="font-normal">positions</th>
            <th className="font-normal">mean TV distance</th>
            <th className="font-normal">max TV</th>
            <th className="font-normal">mean KL</th>
            <th className="font-normal">top move changes</th>
          </tr>
        </thead>
        <tbody>
          {history.map((r, i) => (
            <tr key={i} className="border-t text-right tabular-nums">
              <td className="text-left">
                {r.engineEloA} vs {r.engineEloB} ({r.eloHuman})
              </td>
              <td>{r.n}</td>
              <td>{score3(r.meanTv)}</td>
              <td>{score3(r.maxTv)}</td>
              <td>{r.meanKl.toFixed(4)}</td>
              <td>{pct(r.topMoveChangeRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PrecisionTool({ events, onDone }: { events: EventRow[]; onDone: () => void }) {
  const [fp32, setFp32] = useState<{ bytes: number; cached: boolean } | undefined>();
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const root = useAnalysis((s) => s.root);
  useEffect(() => {
    void controller.fp32Status().then(setFp32);
  }, [progress]);
  const positions = [...samplePositions(), ...treePositions(root)];
  const run = async () => {
    setError(null);
    setProgress('starting…');
    try {
      await controller.compareMaiaPrecision(positions, setProgress);
      onDone();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setProgress(null);
    }
  };
  const history = [...events].reverse().map((e) => e.data as MaiaPrecisionResult);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        Compares the Maia model in use (on its backend) with the fp32 model on WASM, over {positions.length} positions (a fixed
        sample of three games plus the current move tree), at elo_human vs engine_elo.
      </p>
      <Button size="sm" disabled={!!progress || !fp32} onClick={() => void run()}>
        {progress ?? (fp32 && !fp32.cached ? `Download fp32 model (${bytes(fp32.bytes)}) and compare` : 'Compare')}
      </Button>
      {error && <div className="text-xs text-error">{error}</div>}
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-right">
            <th className="text-left font-normal">model · backend</th>
            <th className="font-normal">positions</th>
            <th className="font-normal">mean TV</th>
            <th className="font-normal">max TV</th>
            <th className="font-normal">max |Δp|</th>
            <th className="font-normal">top-1 agreement</th>
            <th className="font-normal">time (ours / fp32)</th>
          </tr>
        </thead>
        <tbody>
          {history.map((r, i) => (
            <tr key={i} className="border-t text-right tabular-nums">
              <td className="text-left">
                {r.model} · {r.backend}
              </td>
              <td>{r.n}</td>
              <td>{r.meanTv.toFixed(4)}</td>
              <td>{r.maxTv.toFixed(4)}</td>
              <td>{r.maxAbsDiff.toFixed(4)}</td>
              <td>{pct(r.top1Agreement, 1)}</td>
              <td>
                {ms(r.oursMs)} / {ms(r.refMs)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
