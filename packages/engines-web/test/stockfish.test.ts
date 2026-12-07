import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fenAfterMoves, INITIAL_FEN } from '@practical-chances/core';
import { infoToLine, parseInfo, searchCommands } from '../src/uci.ts';
import { MultiPvCollector, StockfishEngine } from '../src/stockfish-engine.ts';

describe('UCI parsing', () => {
  it('parses a MultiPV info line with WDL', () => {
    const info = parseInfo(
      'info depth 18 seldepth 25 multipv 2 score cp -31 wdl 12 870 118 nodes 1234567 nps 900000 hashfull 120 tbhits 0 time 1371 pv e7e5 g1f3 b8c6',
    )!;
    expect(info).toMatchObject({ depth: 18, seldepth: 25, multipv: 2, cp: -31, nodes: 1234567, nps: 900000, time: 1371 });
    expect(info.wdl).toEqual({ win: 12, draw: 870, loss: 118 });
    expect(infoToLine(info)?.pv).toEqual(['e7e5', 'g1f3', 'b8c6']);
  });

  it('parses mate scores and ignores bounds and info strings', () => {
    expect(parseInfo('info depth 5 score mate -3 wdl 0 0 1000 pv a1a2')?.mate).toBe(-3);
    expect(infoToLine(parseInfo('info depth 5 multipv 1 score cp 20 lowerbound wdl 1 2 997 pv a1a2')!)).toBeUndefined();
    expect(parseInfo('info string NNUE evaluation using nn.nnue')).toBeUndefined();
  });

  it('builds search commands with searchmoves', () => {
    expect(
      searchCommands({ fen: INITIAL_FEN, moves: ['e2e4'], multipv: 3, searchmoves: ['e7e5', 'c7c5'], limit: { movetimeMs: 500 } }),
    ).toEqual([
      'setoption name MultiPV value 3',
      `position fen ${INITIAL_FEN} moves e2e4`,
      'go movetime 500 searchmoves e7e5 c7c5',
    ]);
    expect(searchCommands({ fen: INITIAL_FEN, multipv: 1, limit: {} })[2]).toBe('go infinite');
  });
});

// Integration with the real sf_dev build in Node (needs `pnpm assets` to have cached the NNUE).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const nnue = path.join(root, '.cache/assets/nn-bddd9d57eb87.nnue');
const sfJs = path.join(root, 'packages/engines-web/node_modules/@lichess-org/stockfish-web/sf_dev.js');

describe.skipIf(!fs.existsSync(nnue))('StockfishEngine with sf_dev', () => {
  async function start() {
    const mod = await import(sfJs);
    const sf = await mod.default({});
    sf.setNnueBuffer(new Uint8Array(fs.readFileSync(nnue)), 0);
    const listeners: Array<(l: string) => void> = [];
    sf.listen = (l: string) => listeners.forEach((f) => f(l));
    const engine = new StockfishEngine({ send: (c) => sf.uci(c), onLine: (f) => listeners.push(f) }, 'sf_dev-test');
    await engine.init({ UCI_ShowWDL: true, Threads: 2, Hash: 32 });
    return engine;
  }

  it('returns MultiPV lines with WDL and honours searchmoves', async () => {
    const engine = await start();
    const root = await engine.search({ fen: INITIAL_FEN, multipv: 4, limit: { movetimeMs: 400 } });
    expect(root.lines).toHaveLength(4);
    for (const l of root.lines) expect(l.wdl.win + l.wdl.draw + l.wdl.loss).toBe(1000);

    const replies = await engine.search({
      fen: INITIAL_FEN,
      moves: ['e2e4'],
      multipv: 3,
      searchmoves: ['e7e5', 'c7c5', 'g7g5'],
      limit: { movetimeMs: 300 },
    });
    expect(replies.lines.map((l) => l.pv[0]).sort()).toEqual(['c7c5', 'e7e5', 'g7g5']);
    expect(replies.lines.map((l) => l.multipv)).toEqual([1, 2, 3]);
  }, 30_000);

  it('stops an infinite search when aborted and keeps working', async () => {
    const engine = await start();
    const controller = new AbortController();
    let updates = 0;
    const p = engine.search(
      { fen: fenAfterMoves(INITIAL_FEN, ['d2d4']), multipv: 1, limit: {} },
      { signal: controller.signal, onUpdate: () => updates++ },
    );
    setTimeout(() => controller.abort(), 300);
    await expect(p).rejects.toThrow(/abort/i);
    expect(updates).toBeGreaterThan(0);
    const next = await engine.search({ fen: INITIAL_FEN, multipv: 1, limit: { depth: 8 } });
    expect(next.lines[0].depth).toBeGreaterThanOrEqual(8);
  }, 30_000);
});

describe('MultiPvCollector', () => {
  const line = (multipv: number, depth: number, move: string) => ({
    multipv,
    depth,
    pv: [move],
    wdl: { win: 0, draw: 1000, loss: 0 },
  });
  it('fills an interrupted iteration with the previous complete one, without duplicates', () => {
    const c = new MultiPvCollector(3);
    c.add(line(1, 10, 'e7e5'));
    c.add(line(2, 10, 'c7c5'));
    c.add(line(3, 10, 'g7g5'));
    c.add(line(1, 11, 'c7c5'));
    expect(c.result().map((l) => [l.multipv, l.pv[0], l.depth])).toEqual([
      [1, 'c7c5', 11],
      [2, 'e7e5', 10],
      [3, 'g7g5', 10],
    ]);
  });
});
