import { useEffect, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { Loader2, RotateCcw, Send, Sparkles, Square } from 'lucide-react';
import { Button } from '@/components/ui/button.tsx';
import { useAnalysis } from '@/state/analysis.ts';
import { threadKey, useCoach, type CoachActivity, type CoachExchange } from '@/state/coach.ts';
import { useT, type Messages } from '@/i18n/index.ts';

/** AI coach (local proof of concept): asks `claude -p` with the chess MCP about the current position. */
export function CoachPanel() {
  const t = useT();
  const key = useAnalysis((s) => threadKey(s.root.fen, s.path));
  const thread = useCoach((s) => s.threads[key]);
  const { ask, stop, reset } = useCoach.getState();
  const [question, setQuestion] = useState('');
  const pending = thread?.exchanges.some((e) => e.status === 'pending') ?? false;

  const submit = () => {
    if (!question.trim() || pending) return;
    ask(question);
    setQuestion('');
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {pending ? (
          <Button size="sm" variant="outline" onClick={stop}>
            <Square className="size-2.5 fill-current" /> {t.coach.stop}
          </Button>
        ) : (
          <Button size="sm" onClick={() => ask()}>
            <Sparkles /> {t.coach.analyze}
          </Button>
        )}
        {thread && (
          <Button size="sm" variant="ghost" onClick={reset} disabled={pending} title={t.coach.resetTitle}>
            <RotateCcw /> {t.coach.reset}
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {thread?.sessionId ? t.coach.followUp : t.coach.newSession}
          {thread?.carried ? ` · ${t.coach.carried(thread.carried)}` : ''}
        </span>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          placeholder={t.coach.placeholder}
          className="min-h-9 flex-1 resize-y rounded-md border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button type="submit" size="icon" variant="outline" disabled={pending || !question.trim()} title={t.coach.send}>
          <Send />
        </Button>
      </form>
      {thread && (
        <div className="space-y-3">
          {[...thread.exchanges].reverse().map((e) => (
            <Exchange key={e.id} e={e} />
          ))}
        </div>
      )}
    </div>
  );
}

function Exchange({ e }: { e: CoachExchange }) {
  const t = useT();
  return (
    <div className="rounded-md border bg-card">
      <div className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{e.question ?? t.coach.defaultQuestion}</div>
      <div className="px-3 py-2">
        {e.status === 'pending' && (
          <>
            {e.draft && <Markdown components={MD}>{e.draft}</Markdown>}
            <Pending e={e} />
          </>
        )}
        {e.status === 'error' && <div className="text-error">{t.coach.failed(e.error ?? '')}</div>}
        {e.status === 'stopped' && <div className="text-muted-foreground">{t.coach.stopped}</div>}
        {e.status === 'done' && (
          <>
            <Markdown components={MD}>{e.answer}</Markdown>
            <div className="mt-2 text-xs text-muted-foreground tabular-nums">
              {e.durationMs !== undefined && `${Math.round(e.durationMs / 1000)} s`}
              {e.costUsd !== undefined && ` · US$ ${e.costUsd.toFixed(2)}`}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Pending({ e }: { e: CoachExchange }) {
  const t = useT();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const parts = [activityLabel(t, e.activity), e.tools ? t.coach.toolCount(e.tools) : '', `${Math.max(0, Math.round((now - e.startedAt) / 1000))} s`];
  return (
    <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <Loader2 className="size-3.5 animate-spin" /> {parts.filter(Boolean).join(' · ')}
    </div>
  );
}

function activityLabel(t: Messages, a: CoachActivity | undefined): string {
  if (!a) return t.coach.starting;
  if (a.kind === 'thinking') return t.coach.activityThinking;
  if (a.kind === 'writing') return t.coach.activityWriting;
  const tools = t.coach.tools as Record<string, string>;
  return tools[a.name] ?? t.coach.toolOther(a.name);
}

const MD: Components = {
  p: ({ node: _, ...p }) => <p className="my-1.5 leading-relaxed" {...p} />,
  ul: ({ node: _, ...p }) => <ul className="my-1.5 list-disc space-y-1 pl-5" {...p} />,
  ol: ({ node: _, ...p }) => <ol className="my-1.5 list-decimal space-y-1 pl-5" {...p} />,
  h1: ({ node: _, ...p }) => <h3 className="mt-3 mb-1 font-semibold" {...p} />,
  h2: ({ node: _, ...p }) => <h3 className="mt-3 mb-1 font-semibold" {...p} />,
  h3: ({ node: _, ...p }) => <h3 className="mt-3 mb-1 font-semibold" {...p} />,
  strong: ({ node: _, ...p }) => <strong className="font-semibold text-foreground" {...p} />,
  code: ({ node: _, ...p }) => <code className="rounded bg-muted px-1 text-xs" {...p} />,
  pre: ({ node: _, ...p }) => <pre className="my-2 overflow-x-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap" {...p} />,
};
