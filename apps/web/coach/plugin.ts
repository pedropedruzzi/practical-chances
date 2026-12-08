/**
 * AI coach endpoint for the dev server: POST /api/coach runs `claude -p` with the
 * chess analysis MCP and streams its progress (tool names, text as it is written)
 * and final answer as NDJSON, never the tool calls' contents.
 * Local proof of concept: it exists only under `vite dev`. See docs/coach.md.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import type { CoachEvent, CoachRequest } from '../src/lib/coach-protocol.ts';

interface Options {
  /** Repository root: `.coach/` is created there. */
  repoRoot: string;
}

const env = process.env;
const CLAUDE_BIN = env.COACH_CLAUDE_BIN || 'claude';
/** Same as the `claude-pessoal` shell alias (an alias, so it cannot be spawned): the personal account's install. */
const CLAUDE_CONFIG_DIR = env.COACH_CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude-pessoal');
const MODEL = env.COACH_MODEL;
const MAX_BUDGET_USD = env.COACH_MAX_BUDGET_USD || '2';
const TIMEOUT_MS = Number(env.COACH_TIMEOUT_S || 300) * 1000;
const MOCK = env.COACH_MOCK === '1';

const DEFAULT_QUESTION =
  'Judge the last move played, above all for what it does to the plans and the structure (if it was a tactical mistake, say so briefly), and explain the plans of both sides from here.';
const DEFAULT_QUESTION_AT_BASE = 'Explain the plans of both sides in this position: structure, key squares, pawn breaks and piece placement.';

export function coachPlugin({ repoRoot }: Options): Plugin {
  const workDir = path.join(repoRoot, '.coach');
  const logDir = path.join(workDir, 'logs');
  // Read on every call, so editing the prompt needs no server restart.
  const promptFile = path.join(import.meta.dirname, 'system-prompt.md');
  const busy = new Set<string>();
  let mcpConfig = '';

  return {
    name: 'practical-chances-coach',
    apply: 'serve',
    configureServer(server) {
      fs.mkdirSync(logDir, { recursive: true });
      mcpConfig = env.COACH_MCP_CONFIG || writeMcpConfig(workDir, repoRoot);
      server.middlewares.use('/api/coach', (req, res) => {
        if (req.method !== 'POST') return fail(res, 405, 'POST only');
        void handle(req, res);
      });
    },
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    let body: CoachRequest;
    try {
      body = JSON.parse(await readBody(req)) as CoachRequest;
      if (!body.fen || !body.baseFen || !body.language) throw new Error('fen, baseFen and language are required');
    } catch (e) {
      return fail(res, 400, `Bad request: ${(e as Error).message}`);
    }
    const resume = body.sessionId;
    const sessionId = resume ?? randomUUID();
    if (busy.has(sessionId)) return fail(res, 409, 'This conversation is still answering.', sessionId);
    busy.add(sessionId);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.on('error', (e) => serverLog(`${sessionId.slice(0, 8)} response: ${e.message}`));
    res.flushHeaders();
    serverLog(`${sessionId.slice(0, 8)} start (${resume ? 'resume' : 'new session'}${body.question ? ', question' : ''}) ${body.fen}`);
    const emit = (ev: CoachEvent) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + '\n');
    };
    try {
      const prompt = buildPrompt(body, !resume);
      await (MOCK ? mock(prompt, sessionId, emit, res) : runClaude(prompt, sessionId, Boolean(resume), emit, res));
    } catch (e) {
      emit({ type: 'error', error: (e as Error).message, sessionId });
    } finally {
      busy.delete(sessionId);
      res.end();
    }
  }

  function runClaude(prompt: string, sessionId: string, resume: boolean, emit: (ev: CoachEvent) => void, res: ServerResponse): Promise<void> {
    const systemPrompt = fs.readFileSync(promptFile, 'utf8');
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose', // required by stream-json with -p
      '--include-partial-messages', // text deltas as they are written
      '--system-prompt', systemPrompt,
      '--mcp-config', mcpConfig,
      '--strict-mcp-config',
      '--tools', '', // no built-in tools: only the chess MCP
      '--allowedTools', 'mcp__chess',
      '--permission-mode', 'dontAsk',
      '--disable-slash-commands',
      '--setting-sources', 'project',
      '--max-budget-usd', MAX_BUDGET_USD,
      ...(MODEL ? ['--model', MODEL] : []),
      ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
    ];
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(CLAUDE_BIN, args, {
        cwd: workDir,
        // Keep the coach's context to the system prompt: no CLAUDE.md files or auto-memory from this repo or ~.
        env: { ...process.env, CLAUDE_CONFIG_DIR, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const transcript: string[] = []; // every line but the partial-message deltas, for the log
      let stderr = '';
      let pending = '';
      let result: ClaudeResult | undefined;
      let stopped: 'timeout' | 'client' | undefined;
      const stop = (why: 'timeout' | 'client') => {
        if (child.exitCode !== null || stopped) return;
        stopped = why;
        child.kill('SIGTERM');
      };
      const timer = setTimeout(() => stop('timeout'), TIMEOUT_MS);
      // The client went away (Stop button, reload): nobody will read the answer.
      res.on('close', () => {
        if (!res.writableFinished) stop('client');
      });

      const onLine = (line: string) => {
        let m: StreamLine;
        try {
          m = JSON.parse(line) as StreamLine;
        } catch {
          return;
        }
        if (m.type !== 'stream_event') transcript.push(line);
        if (m.type === 'result') result = m as ClaudeResult;
        if (m.type !== 'stream_event' || !m.event) return;
        const e = m.event;
        if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
          emit({ type: 'tool', name: (e.content_block.name ?? '').replace(/^mcp__chess__/, '') });
        } else if (e.type === 'content_block_start' && e.content_block?.type === 'thinking') {
          emit({ type: 'thinking' });
        } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
          emit({ type: 'text', delta: e.delta.text });
        }
      };
      child.stdout.on('data', (d: Buffer) => {
        pending += d;
        let i;
        while ((i = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, i).trim();
          pending = pending.slice(i + 1);
          if (line) onLine(line);
        }
      });
      child.stderr.on('data', (d: Buffer) => (stderr += d));
      // If claude exits before reading the whole prompt, writing it fails with EPIPE.
      // Unhandled, that error event takes the whole dev server down; the exit code and
      // stderr already report what went wrong, in the close handler.
      child.stdin.on('error', (e) => serverLog(`${sessionId.slice(0, 8)} stdin: ${e.message}`));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`Could not start ${CLAUDE_BIN}: ${e.message}`));
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (pending.trim()) onLine(pending.trim());
        serverLog(`${sessionId.slice(0, 8)} end: code=${code} signal=${signal} stopped=${stopped ?? '-'} result=${result?.subtype ?? '-'} ${Date.now() - started} ms`);
        writeLog(sessionId, { resume, args: args.filter((a) => a !== systemPrompt), prompt, code, signal, stopped, ms: Date.now() - started, stderr, transcript });
        if (stopped === 'timeout') emit({ type: 'error', error: `Timed out after ${TIMEOUT_MS / 1000} s.`, sessionId });
        else if (stopped === 'client') {
          // Nobody is listening.
        } else if (!result) emit({ type: 'error', error: `claude exited with ${code}: ${tail(stderr || transcript.join('\n'))}`, sessionId });
        else if (result.is_error || result.subtype !== 'success') {
          emit({ type: 'error', error: result.result || result.subtype || `claude exited with ${code}`, sessionId: result.session_id ?? sessionId });
        } else {
          emit({
            type: 'done',
            answer: result.result ?? '',
            sessionId: result.session_id ?? sessionId,
            costUsd: result.total_cost_usd,
            durationMs: result.duration_ms,
            turns: result.num_turns,
          });
        }
        resolve();
      });
      child.stdin.end(prompt);
    });
  }

  /** One line per event in .coach/logs/server.log: a request that never ends still leaves a trace. */
  function serverLog(line: string) {
    fs.appendFile(path.join(logDir, 'server.log'), `${new Date().toISOString()} ${line}\n`, () => {});
  }

  function writeLog(sessionId: string, data: object) {
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${sessionId.slice(0, 8)}.json`;
    fs.writeFile(path.join(logDir, name), JSON.stringify(data, null, 2), () => {});
  }
}

/** The parts of a `claude -p --output-format stream-json` line that we read. */
interface StreamLine {
  type: string;
  event?: {
    type: string;
    content_block?: { type: string; name?: string };
    delta?: { type: string; text?: string };
  };
}

/** Fields of the final `result` line that we read. */
interface ClaudeResult {
  subtype?: string;
  is_error?: boolean;
  result?: string;
  session_id?: string;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
}

export function buildPrompt(req: CoachRequest, newSession: boolean): string {
  const parts: string[] = [];
  if (newSession) {
    if (req.history?.length) {
      parts.push('<earlier_conversation>');
      for (const h of req.history) {
        parts.push(
          `<exchange position="${h.after ? `after ${h.after}` : 'base position'}">`,
          `Question: ${h.question ?? '(default request)'}`,
          `Answer:\n${h.answer}`,
          '</exchange>',
        );
      }
      parts.push('</earlier_conversation>', '');
    }
    const side = req.fen.split(' ')[1] === 'b' ? 'Black' : 'White';
    parts.push('<position>', `Base FEN: ${req.baseFen}`, `Moves from the base: ${req.line || '(none)'}`);
    // The same moves as a list, ready for the tools' `moves` (fen = base FEN).
    if (req.line) parts.push(`Moves as a list: ${JSON.stringify(sanMoves(req.line))}`);
    if (req.lastMove) {
      parts.push(`Last move played: ${req.lastMove.label} (UCI ${req.lastMove.uci})`, `FEN before the last move: ${req.lastMove.fenBefore}`);
    }
    parts.push(`Current FEN (${side} to move): ${req.fen}`, '</position>', '');
  }
  const question = req.question?.trim() || (req.lastMove ? DEFAULT_QUESTION : DEFAULT_QUESTION_AT_BASE);
  parts.push(`Question: ${question}`, '', `Answer in ${req.language}.`);
  return parts.join('\n');
}

/** MCP config pointing at the sibling chess-analysis-mcp checkout (or CHESS_MCP_DIR). */
function writeMcpConfig(workDir: string, repoRoot: string): string {
  const dir = env.CHESS_MCP_DIR || path.resolve(repoRoot, '../chess-analysis-mcp');
  const file = path.join(workDir, 'mcp.json');
  const config = { mcpServers: { chess: { command: 'uv', args: ['run', '--directory', dir, 'chess-analysis-mcp'] } } };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  return file;
}

async function mock(prompt: string, sessionId: string, emit: (ev: CoachEvent) => void, res: ServerResponse): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const answer = `**Mock** (COACH_MOCK=1). Prompt sent:\n\n\`\`\`\n${prompt}\n\`\`\``;
  emit({ type: 'thinking' });
  await wait(600);
  emit({ type: 'tool', name: 'analyze' });
  await wait(800);
  emit({ type: 'tool', name: 'board' });
  await wait(600);
  for (let i = 0; i < answer.length && !res.destroyed; i += 40) {
    emit({ type: 'text', delta: answer.slice(i, i + 40) });
    await wait(30);
  }
  emit({ type: 'done', answer, sessionId, costUsd: 0, durationMs: 2500, turns: 1 });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c: Buffer) => (data += c));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/** An error before streaming starts: the status code and a single error event. */
function fail(res: ServerResponse, status: number, error: string, sessionId?: string) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.end(JSON.stringify({ type: 'error', error, sessionId } satisfies CoachEvent) + '\n');
}

function tail(s: string, n = 600): string {
  const t = s.trim();
  return t.length > n ? '…' + t.slice(-n) : t;
}

/** SAN moves of "1. e4 e5 2. Nf3" or "3...Nd4 4. Nxd4". */
function sanMoves(line: string): string[] {
  return line
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, ''))
    .filter(Boolean);
}
