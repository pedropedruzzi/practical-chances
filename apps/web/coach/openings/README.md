# Opening names

`a.tsv` … `e.tsv` come from [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (CC0-1.0), the names Lichess shows. Columns: ECO code, name, moves in PGN from the starting position.

`../openings.ts` replays each line to index its final position, and names a game's line by the deepest named position it reaches (so transpositions get the right name). To update, download the five files again from that repository.
