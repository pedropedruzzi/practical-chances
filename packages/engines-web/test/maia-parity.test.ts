/**
 * Parity of our chessops-based Maia-3 encoding with maia3-js (which is
 * validated against CSSLab's PyTorch reference), using the 5M model bundled
 * with maia3-js and onnxruntime-node.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as ort from 'onnxruntime-node';
import { Chess as ChessJs } from 'chess.js';
import { buildHistoryTokens as refTokens, Maia3 } from 'maia3-js';
import { buildHistoryTokens, fenAfterMoves, INITIAL_FEN, positionFromFen, runMaiaBatch } from '@practical-chances/core';

const maiaDir = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('maia3-js'))));
const modelPath = path.join(maiaDir, 'models', 'maia3_5m.onnx');

const LINE = ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6', 'c1e3', 'e7e5'];
const fens: string[] = [INITIAL_FEN];
for (let i = 1; i <= LINE.length; i++) fens.push(fenAfterMoves(INITIAL_FEN, LINE.slice(0, i)));
const EXTRA = [
  'r3k2r/pppq1ppp/2n2n2/3pp3/3PP3/2N2N2/PPPQ1PPP/R3K2R b KQkq - 4 8',
  '8/1P6/8/8/8/8/5k2/K7 w - - 0 1',
  '8/8/8/8/8/k7/6p1/K7 b - - 0 1',
];

describe('Maia-3 encoding parity with maia3-js', () => {
  it('tokens match bit for bit, with and without history', () => {
    for (let i = 0; i < fens.length; i++) {
      const history = fens.slice(Math.max(0, i - 7), i + 1);
      const ours = buildHistoryTokens(history.map(positionFromFen));
      const theirs = refTokens(history.map((f) => new ChessJs(f)));
      expect(Array.from(ours)).toEqual(Array.from(theirs));
    }
    for (const fen of EXTRA) {
      expect(Array.from(buildHistoryTokens([positionFromFen(fen)]))).toEqual(Array.from(refTokens([new ChessJs(fen)])));
    }
  });

  it('policies match maia3-js on the same model', async () => {
    const session = await ort.InferenceSession.create(modelPath);
    const reference = new Maia3({ modelPath, variant: '5m' });
    await reference.load();
    const cases = [
      ...fens.map((fen, i) => ({ fen, history: fens.slice(Math.max(0, i - 7), i) })),
      ...EXTRA.map((fen) => ({ fen, history: [] as string[] })),
    ];
    const ours = await runMaiaBatch(
      ort as never,
      session as never,
      cases.map((c) => ({ ...c, selfElo: 1800, oppoElo: 2300 })),
    );
    for (let i = 0; i < cases.length; i++) {
      const ref = await reference.predict({
        fen: cases[i].fen,
        priorFens: cases[i].history.length ? cases[i].history : undefined,
        selfElo: 1800,
        oppoElo: 2300,
        topK: 0,
      });
      expect(ours[i].moves.length).toBe(ref.moves.size);
      for (const { move, p } of ours[i].moves) {
        expect(ref.moves.get(move)).toBeDefined();
        expect(p).toBeCloseTo(ref.moves.get(move)!, 4);
      }
      expect(ours[i].wdl!.win / 1000).toBeCloseTo(ref.wdl.win, 4);
    }
    await reference.close();
  }, 60_000);
});
