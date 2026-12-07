/**
 * AI coach endpoint for the dev server: POST /api/coach runs `claude -p` with the
 * chess analysis MCP and returns the model's final answer (never the tool calls).
 * Local proof of concept: it exists only under `vite dev`. See docs/coach.md.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import type { CoachRequest, CoachResponse } from '../src/lib/coach-protocol.ts';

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
  'Judge the last move played (was it good? if not, what was better and why?) and explain the position for the side to move now: the main ideas, plans and candidate moves.';
const DEFAULT_QUESTION_AT_BASE =
  'Explain this position for the side to move: the main ideas, plans and candidate moves.';

export function coachPlugin({ repoRoot }: Options): Plugin {
  const workDir = path.join(repoRoot, '.coach');
  const logDir = path.join(workDir, 'logs');
  const systemPrompt = fs.readFileSync(path.join(import.meta.dirname, 'system-prompt.md'), 'utf8');
  const busy = new Set<string>();
  let mcpConfig = '';

  return {
    name: 'practical-chances-coach',
    apply: 'serve',
    configureServer(server) {
      fs.mkdirSync(logDir, { recursive: true });
      mcpConfig = env.COACH_MCP_CONFIG || writeMcpConfig(workDir, repoRoot);
      server.middlewares.use('/api/coach', (req, res) => {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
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
      return send(res, 400, { ok: false, error: `Bad request: ${(e as Error).message}` });
    }
    const resume = body.sessionId;
    const sessionId = resume ?? randomUUID();
    if (busy.has(sessionId)) return send(res, 409, { ok: false, error: 'This conversation is still answering.', sessionId });
    busy.add(sessionId);
    try {
      const prompt = buildPrompt(body, !resume);
      const result = MOCK ? await mock(prompt, sessionId) : await runClaude(prompt, sessionId, Boolean(resume));
      send(res, 200, result);
    } catch (e) {
      send(res, 500, { ok: false, error: (e as Error).message, sessionId });
    } finally {
      busy.delete(sessionId);
    }
  }

  function runClaude(prompt: string, sessionId: string, resume: boolean): Promise<CoachResponse> {
    const args = [
      '-p',
      '--output-format', 'json',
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
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);
      child.stdout.on('data', (d: Buffer) => (stdout += d));
      child.stderr.on('data', (d: Buffer) => (stderr += d));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`Could not start ${CLAUDE_BIN}: ${e.message}`));
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        writeLog(sessionId, { resume, args: args.filter((a) => a !== systemPrompt), prompt, code, signal, ms: Date.now() - started, stdout, stderr });
        if (signal) return resolve({ ok: false, error: `Timed out after ${TIMEOUT_MS / 1000} s.`, sessionId });
        let out: ClaudeResult;
        try {
          out = JSON.parse(stdout) as ClaudeResult;
        } catch {
          return resolve({ ok: false, error: `claude exited with ${code}: ${tail(stderr || stdout)}`, sessionId });
        }
        if (out.is_error || out.subtype !== 'success') {
          return resolve({ ok: false, error: out.result || out.subtype || `claude exited with ${code}`, sessionId: out.session_id ?? sessionId });
        }
        resolve({ ok: true, answer: out.result ?? '', sessionId: out.session_id ?? sessionId, costUsd: out.total_cost_usd, durationMs: out.duration_ms, turns: out.num_turns });
      });
      child.stdin.end(prompt);
    });
  }

  function writeLog(sessionId: string, data: object) {
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${sessionId.slice(0, 8)}.json`;
    fs.writeFile(path.join(logDir, name), JSON.stringify(data, null, 2), () => {});
  }
}

/** Fields of `claude -p --output-format json` that we read. */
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

async function mock(prompt: string, sessionId: string): Promise<CoachResponse> {
  await new Promise((r) => setTimeout(r, 1500));
  return { ok: true, answer: `**Mock** (COACH_MOCK=1). Prompt sent:\n\n\`\`\`\n${prompt}\n\`\`\``, sessionId, costUsd: 0, durationMs: 1500, turns: 1 };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c: Buffer) => (data += c));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: CoachResponse) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function tail(s: string, n = 600): string {
  const t = s.trim();
  return t.length > n ? '…' + t.slice(-n) : t;
}
