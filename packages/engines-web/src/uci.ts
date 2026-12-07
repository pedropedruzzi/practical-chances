import type { SearchLine, SearchRequest } from '@practical-chances/core';

export interface UciInfo {
  depth?: number;
  seldepth?: number;
  multipv?: number;
  cp?: number;
  mate?: number;
  /** Score is only a bound (lowerbound/upperbound): not a final value for this depth. */
  bound?: boolean;
  wdl?: { win: number; draw: number; loss: number };
  nodes?: number;
  nps?: number;
  time?: number;
  pv?: string[];
}

/** Parses a UCI `info` line. Returns undefined for other lines and for `info string`. */
export function parseInfo(line: string): UciInfo | undefined {
  if (!line.startsWith('info ') || line.startsWith('info string')) return undefined;
  const t = line.split(/\s+/);
  const info: UciInfo = {};
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth':
        info.depth = Number(t[++i]);
        break;
      case 'seldepth':
        info.seldepth = Number(t[++i]);
        break;
      case 'multipv':
        info.multipv = Number(t[++i]);
        break;
      case 'score':
        if (t[i + 1] === 'cp') info.cp = Number(t[i + 2]);
        else if (t[i + 1] === 'mate') info.mate = Number(t[i + 2]);
        i += 2;
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') {
          info.bound = true;
          i++;
        }
        break;
      case 'wdl':
        info.wdl = { win: Number(t[i + 1]), draw: Number(t[i + 2]), loss: Number(t[i + 3]) };
        i += 3;
        break;
      case 'nodes':
        info.nodes = Number(t[++i]);
        break;
      case 'nps':
        info.nps = Number(t[++i]);
        break;
      case 'time':
        info.time = Number(t[++i]);
        break;
      case 'pv':
        info.pv = t.slice(i + 1);
        i = t.length;
        break;
      default:
        break;
    }
  }
  return info;
}

/** Converts a complete info line into a SearchLine, if it carries a score, WDL and PV. */
export function infoToLine(info: UciInfo): SearchLine | undefined {
  if (!info.pv?.length || !info.wdl || info.depth === undefined || info.bound) return undefined;
  return {
    multipv: info.multipv ?? 1,
    pv: info.pv,
    depth: info.depth,
    seldepth: info.seldepth,
    wdl: info.wdl,
    cp: info.cp,
    mate: info.mate,
    nodes: info.nodes,
  };
}

/** UCI commands for a search request (after options are set). */
export function searchCommands(request: SearchRequest): string[] {
  const position = `position fen ${request.fen}${request.moves?.length ? ` moves ${request.moves.join(' ')}` : ''}`;
  const { movetimeMs, nodes, depth } = request.limit;
  let go = 'go';
  if (movetimeMs !== undefined) go += ` movetime ${Math.max(1, Math.round(movetimeMs))}`;
  if (nodes !== undefined) go += ` nodes ${nodes}`;
  if (depth !== undefined) go += ` depth ${depth}`;
  if (movetimeMs === undefined && nodes === undefined && depth === undefined) go += ' infinite';
  if (request.searchmoves?.length) go += ` searchmoves ${request.searchmoves.join(' ')}`;
  return [`setoption name MultiPV value ${request.multipv}`, position, go];
}
