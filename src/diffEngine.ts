import { structuredPatch, diffChars } from 'diff';
import { normalizeEOL } from './util/paths';

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  oldText: string;
  newText: string;
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function computeHunks(baseline: string, current: string): Hunk[] {
  const b = normalizeEOL(baseline);
  const c = normalizeEOL(current);
  if (b === c) return [];

  // Always feed normalized strings to structuredPatch. Mixed CRLF/LF is the #1 source of invisible hunks.
  const patch = structuredPatch('a', 'b', b, c, '', '', { context: 0 });

  const hunks: Hunk[] = [];
  for (const h of patch.hunks) {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (const line of h.lines) {
      if (line.startsWith('-')) oldLines.push(line.slice(1));
      else if (line.startsWith('+')) newLines.push(line.slice(1));
      else {
        oldLines.push(line.slice(1));
        newLines.push(line.slice(1));
      }
    }
    hunks.push({
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      oldText: oldLines.join('\n') + (oldLines.length ? '\n' : ''),
      newText: newLines.join('\n') + (newLines.length ? '\n' : '')
    });
  }
  return hunks;
}

export interface CharRange {
  start: number;
  end: number;
}

/** Returns character ranges within newLine that differ from oldLine. */
export function computeChangedRanges(oldLine: string, newLine: string): CharRange[] {
  const changes = diffChars(oldLine, newLine);
  const ranges: CharRange[] = [];
  let pos = 0;
  for (const part of changes) {
    const len = part.value.length;
    if (part.added) {
      ranges.push({ start: pos, end: pos + len });
      pos += len;
    } else if (part.removed) {
      // removed chars don't advance position in new line
    } else {
      pos += len;
    }
  }
  return ranges;
}

export function computeStats(hunks: Hunk[]): DiffStats {
  let added = 0, removed = 0;
  for (const h of hunks) {
    added += h.newLines;
    removed += h.oldLines;
  }
  return { added, removed };
}
