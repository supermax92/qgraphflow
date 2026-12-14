// ponytail: a whole-word text match on the symbol's last segment, not a definition parser. A mention left inside the
// range (a comment, a call) still passes after the definition moved; add per-language definition rules if that bites.
export const symbolTerm = symbol => symbol.split(/[^\p{L}\p{N}_$]+/u).filter(Boolean).at(-1);
export const symbolLines = (lines, term) => {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${term.replaceAll('$', '\\$')}(?![\\p{L}\\p{N}_$])`, 'u');
  return lines.flatMap((line, index) => word.test(line) ? [index + 1] : []);
};

export function pendingAnchor(view, ref, source) {
  const alarms = view.meta.sourceDrift;
  if (alarms === undefined) return false;
  if (!Array.isArray(alarms)) return true;
  const edge = ref.kind === 'edge' && view.edges?.find(e => e.id === ref.id);
  return alarms.some(alarm => Array.isArray(alarm?.elements) && alarm.elements.length
    ? [ref.id,edge?.source,edge?.target].some(id => id && alarm.elements.includes(id))
    : !alarm?.file || alarm.file === source.file);
}

// A correct blob can still carry a stale graph symbol. Check against exactly the same decoded lines.
export function anchorIssue(view, ref, source, entry) {
  if (pendingAnchor(view,ref,source)) return 'PENDING_DRIFT';
  const { lineStart, lineEnd = lineStart, symbol } = source;
  if (!Number.isSafeInteger(lineStart) || !Number.isSafeInteger(lineEnd) ||
      lineStart < 1 || lineEnd < lineStart || lineEnd > entry.lines.length) return 'ANCHOR_OUT_OF_RANGE';
  if (symbol !== undefined) {
    const term = typeof symbol === 'string' && symbolTerm(symbol);
    if (!term || !symbolLines(entry.lines.slice(lineStart-1,lineEnd),term).length) return 'ANCHOR_SYMBOL_MISMATCH';
  }
  return null;
}
