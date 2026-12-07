# Practical Chances

A novel chess engine that pairs Stockfish's objective evaluation with Maia-3's model of human play to explore practical chances: objectively sound lines that are hard for humans to navigate. Analyze positions through a human lens, find low-risk traps, play a bot that sets them, and benchmark it all. Runs fully in the browser.

This repository holds **Practical Chances Lab**, the v1 sandbox: a static, 100% client-side web app.

## Status

| Milestone | State |
| --- | --- |
| 1. Analysis board without engines (Chessground + chessops, variation tree, FEN/PGN import/export, position editor) | done (dev server only, no deploy) |
| 2. Assets and Stockfish (manifest, consent prompt, verified cache, sf_dev in a worker, eval bar, lines with WDL) | done |
| 3. Maia (onnxruntime-web worker, probability panel by Elo, fp16 vs fp32 check) | done (WASM only, see below) |
| 4. Trap engine (core with unit tests, trap panel with verdict, metrics panel) | done |
| 5. Bot mode | not started |
| 6. Benchmark with Lichess puzzles | not started |

## Getting started

Requirements: Node 22+, pnpm 11, and [uv](https://docs.astral.sh/uv/) (used once to store Maia's weights in fp16).

```sh
pnpm install
pnpm assets   # downloads and prepares the engine assets (~230 MB into .cache/, copied to apps/web/public/assets/)
pnpm dev      # http://localhost:5173
```

`pnpm assets` downloads the pinned Stockfish NNUE network and the Maia-3 23M ONNX export, converts Maia to fp16, copies the Stockfish and onnxruntime WASM builds from `node_modules`, and writes `apps/web/public/assets/assets-manifest.json` (URL, size, SHA-256 and version of every file). The browser then downloads these files from the dev server after asking for consent, verifies their SHA-256 and keeps them in Cache Storage.

Other commands:

```sh
pnpm test        # unit tests (core) + Maia parity and Stockfish integration tests (engines-web, Node)
pnpm typecheck
```

The Stockfish integration test runs the real `sf_dev` WASM build in Node and is skipped until `pnpm assets` has cached the NNUE file.

## Using the Lab

- **Board**: drag or click-click to move, right-click to draw arrows and circles, `f` flips the board. Pieces are Lichess's Staunty set.
- **Layout**: engine lines on top, then a small box with the **Moves** and **Maia** tabs, and the trap panel always visible below.
- **Moves**: variations are created by playing moves; right-click a move to promote it, make it the main line or delete from there. A move in orange leads to a position where a trap was found (with the current parameters). `←` `→` move, `↑`/`Home` and `↓`/`End` go to the start and end.
- **Hover preview**: hovering a move in the move list, an engine line or the trap tables (candidates and human replies) shows the position before it, with the move as a green arrow.
- **Language**: English and Brazilian Portuguese. The first visit follows the browser language (English otherwise); the picker in the header and in Settings saves the choice.
- **Saved state**: the move tree with its variations, the current position, the board orientation, the open tabs and the coach conversations are saved in the browser and restored on reload (as were the language and the settings).
- **FEN / PGN** imports a position or a game with variations and exports the analysis as PGN. **Editor** sets up a position.
- **Stockfish lines** show the score (White's perspective), win/draw/loss and the line; click a move in a line to play it. The blue arrow is the best move. Stockfish stops when the initial analysis of a position ends (the trap search, or a search of `time_budget` when the trap search is manual); **Go deeper** searches 30 s more and **Stop** ends it.
- **Maia** shows the probability of the legal moves (those under 1% on demand) for a human rated `elo_human` playing against `engine_elo`; purple arrows are sized by probability.
- **Traps** gives the verdict (trap found, or no trap with the reason) and the depth it was reached at, the chosen trap with its cost, gain, fall probability, severity and the human replies, and the table of every candidate (including those discarded and why). Click a reply to load Stockfish's line as a variation. The search runs automatically on each position or on demand, shows each depth level as soon as it completes while the next one runs, and its main parameters are editable.
- **AI coach** (proof of concept, `pnpm dev` only): asks Claude, with the chess-analysis MCP, about the last move and the position, or answers your question. See [docs/coach.md](docs/coach.md).
- **Metrics** (or the `` ` `` key): last analysis timeline, aggregates (median and p90 per stage, coverage, budget, verdict rates, quality distributions), environment and download log, the noise tool (repeat the search N times on a position), Elo sensitivity of Maia's policy and the Maia fp16 vs fp32 check. Everything is stored in IndexedDB and can be exported as JSON.

## Architecture

```
packages/core          Pure TypeScript (runs in Node and browsers): trap algorithm, evaluation conversions,
                       parameters, SearchEngine / HumanModel interfaces, Maia-3 encoding.
packages/engines-web   Browser adapters: Stockfish worker, Maia worker (onnxruntime-web), orchestrator worker
                       running the core, asset manifest/cache, IndexedDB (Dexie).
apps/web               React + Vite + Tailwind + shadcn/ui + Zustand UI.
tools/assets           Asset preparation script (download, verify, fp16 conversion, manifest).
```

Three workers: Stockfish, Maia, and an orchestrator that runs `findTraps` and talks to the other two through `MessagePort`s. The UI only sends requests and receives progress and results; every analysis is cancellable and is cancelled as soon as you move to another position. Trap analyses are cached in IndexedDB by FEN (without move counters), parameters hash and engine/model versions.

The dev server sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which multithreaded Stockfish needs; the app checks `crossOriginIsolated` at start-up and explains the problem if it is false.

## Translations

Message catalogs live in `apps/web/src/i18n/`: `en.ts` is the source of truth, and every other locale is typed as `Messages`, so a missing or extra key fails the typecheck. Keys are grouped by where the text appears, so a word with two meanings gets two keys (the editor's "Move" button is *Mover*, the table header is *Lance*). Messages with numbers or inserted markup are functions, which also handles agreement (*dama branca*, *cavalo branco*). SAN moves, parameter identifiers and technical terms (E_hum, E_obj, MultiPV…) are not translated; numbers keep the dot as decimal separator. The developer metrics panel stays in English. To add a language, write a catalog and list it in `LOCALES` in `i18n/index.ts`.

## Decisions and deviations from the spec

- **Maia encoding is ported to chessops in `core`** (`packages/core/src/maia.ts`) instead of using maia3-js at run time, which depends on chess.js and loads weights from Hugging Face. A test checks bit-exact tokens and matching policies against maia3-js on the same model.
- **Maia runs on WASM, not WebGPU, and "fp16" means fp16 weights with fp32 compute.** Measured with the Maia precision tab (112 positions, against fp32 on WASM): a full fp16 model on WebGPU drifted (mean total variation 0.04, top move differs in 6% of positions), and the fp16-weights model on WebGPU was plainly wrong (mean TV 0.52, top move differs in 60%), so WebGPU in onnxruntime-web 1.31.1 is not trustworthy for this model. On WASM the fp16-weights model matches fp32 (mean TV 0.0001 on CPU) and takes about 20 ms per position, which is fast enough. The download is still half of fp32 (47 MB). WebGPU stays available in the worker as an opt-in for future versions.
- **Download size is about 216 MB, not ~140 MB**: the sf_dev NNUE alone is 138 MB, and the onnxruntime WASM runtime (30 MB) is in the manifest too so that it is also cached and covered by the consent prompt.
- **Cache key per file is URL + SHA-256** (rather than URL + manifest version), so a new manifest re-downloads only the files that changed, as the spec asks.
- **Depth levels instead of a time split, and no `inconclusive`.** The trap search is an iterative deepening of the whole analysis: a complete analysis with the root at `min_depth` (16) and the replies one ply less, which always finishes, then again 2 plies deeper while the next level is expected to fit in `time_budget` (10 s; the estimate uses the growth between the last two levels), up to `max_depth` (24). A level the budget interrupts is dropped and the previous one stands, so every result is complete and says its depth. Stockfish keeps its hash between levels. `root_multipv` is 5 and `root_time_share` is gone (`PARAMS_VERSION` 2).
- **Interrupted MultiPV iterations** are merged with the previous complete iteration, so a candidate never disappears or appears twice when a search stops mid-depth.

## License

GPL-3.0-or-later (see [LICENSE](LICENSE)), because Chessground and Stockfish are GPL and are shipped to the browser. Note that the `@lichess-org/stockfish-web` build is AGPL-3.0-or-later. The Staunty piece set is by sadsnake1, CC BY-NC-SA 4.0, as distributed by Lichess.

## References

### Algorithm foundations

- **Expectimax / expectiminimax**: tree search with chance nodes, which here are the human's replies. Textbook reference: Russell & Norvig, *Artificial Intelligence: A Modern Approach*.
- **Peter Jansen (1992), *Using Knowledge about the Opponent in Game-Tree Search***, PhD thesis, Carnegie Mellon University: the origin of speculative play, which this project's trap criterion follows.
- **Ganzfried & Sandholm, *Safe Opponent Exploitation*** (EC 2012; journal version in ACM TEAC, 2015): exploiting an opponent with bounded worst-case loss, the idea behind `max_cost`.

### Models of human play

- **McIlroy-Young, Sen, Kleinberg & Anderson (2020), *Aligning Superhuman AI with Human Behavior: Chess as a Model System*** (KDD 2020): the original Maia.
- **Tang et al. (2024), *Maia-2: A Unified Model for Human-AI Alignment in Chess*** (NeurIPS 2024): skill-aware human move prediction, the predecessor of the model used here.
- **Monroe, Eilender, Chalmers, Tang & Anderson (2026), *Chessformer: A Unified Architecture for Chess Modeling*** (ICLR 2026, [arXiv:2605.19091](https://arxiv.org/abs/2605.19091)): the Maia-3 models used as the human model ([CSSLab/maia3](https://github.com/CSSLab/maia3)).

### Difficulty and complexity for humans

- **Guid & Bratko (2013), *Search-Based Estimation of Problem Difficulty for Humans*** (AIED 2013): how hard a position is for people, related to the fall probability.
- **Biswas & Regan (2015)**: quantifying depth, difficulty and complexity in chess, related to measuring which positions humans get wrong.

### Traps and engines in the community

- **jk_182, *Finding Traps with Stockfish*** (Lichess blog): an engine-only approach to the same question.
- **jk_182, *Evaluating Sharpness using LC0's WDL*** (Lichess blog): WDL-based sharpness, close to this project's use of expected score.
- **HollowLeaf, *In Search of Brilliancies in Chess*** (Lichess blog): combines Stockfish and Maia, as this project does.
- **chess-trap-scorer**: scores opening traps as probability × power, an analogue of fall probability × severity.

### Data

- **Lichess puzzle database**: source of the benchmark (milestone 6).
- **IEEE BigData Cup 2024 puzzle difficulty prediction results**: prior work on predicting how hard puzzles are for humans.
