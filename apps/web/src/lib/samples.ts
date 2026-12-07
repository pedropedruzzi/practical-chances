import { importPgn } from './pgn.ts';
import { historyFens, type Path, type TreeNode } from './tree.ts';
import { isGameOver } from '@practical-chances/core';

/** A few well-known games used as a fixed sample of positions for model checks. */
const SAMPLE_GAMES = [
  // Morphy vs. Duke Karl / Count Isouard, Paris 1858
  '1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8#',
  // A Najdorf English Attack
  '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7 11. g4 b5 12. g5 b4 13. Ne2 Ne8 14. f4 a5 15. f5 a4 16. Nbd4 exd4 17. Nxd4 b3 18. Kb1 bxc2+ 19. Nxc2 Bb3 20. axb3 axb3',
  // A Queen's Gambit Declined
  '1. d4 Nf6 2. c4 e6 3. Nf3 d5 4. Nc3 Be7 5. Bf4 O-O 6. e3 c5 7. dxc5 Bxc5 8. Qc2 Nc6 9. a3 Qa5 10. Rd1 Re8 11. Nd2 e5 12. Bg5 Nd4 13. Qb1 Bf5 14. Bd3 Bxd3 15. Qxd3 dxc4 16. Nxc4 Qb6 17. Bxf6 gxf6 18. O-O Rad8',
];

export type SamplePosition = { fen: string; history: string[] };

export function treePositions(root: TreeNode): SamplePosition[] {
  const out: SamplePosition[] = [];
  const walk = (node: TreeNode, path: Path) => {
    if (!isGameOver(node.fen)) out.push({ fen: node.fen, history: historyFens(root, path) });
    for (const c of node.children) walk(c, [...path, c.uci!]);
  };
  walk(root, []);
  return out;
}

export function samplePositions(): SamplePosition[] {
  return SAMPLE_GAMES.flatMap((pgn) => treePositions(importPgn(pgn).root));
}
