import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function invalid() {
  throw Object.assign(new Error('Invalid or incomplete zero-context diff'), { code: 'INVALID_DIFF' });
}

// The cursor before a nonempty range is one line before its first line.
// For an insertion or deletion, Git writes the cursor itself on the empty side.
function cursor(start, count) {
  const before = start - (count ? 1 : 0);
  if (before < 0 || !Number.isSafeInteger(before + count)) invalid();
  return before;
}

// One zero-context patch per invocation. Treat file headers as metadata only before the first hunk.
export function parseHunks(text) {
  if (text === '') return [];
  const lines = text.split('\n'), hunks = [];
  if (lines.at(-1) === '') lines.pop();
  let i = 0, oldEnd = 0, newEnd = 0;
  if (lines[i]?.startsWith('diff --git ')) {
    i++;
    if (/^(?:new file|deleted file) mode [0-7]+$/.test(lines[i])) i++;
    if (/^index [\da-f]+\.\.[\da-f]+(?: [0-7]+)?$/.test(lines[i])) i++;
  }
  if (lines[i]?.startsWith('--- ')) {
    if (!lines[++i]?.startsWith('+++ ')) invalid();
    i++;
  }
  while (i < lines.length) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]);
    if (!header) invalid();
    const oldStart = +header[1], oldCount = +(header[2] ?? 1);
    const newStart = +header[3], newCount = +(header[4] ?? 1);
    const a = cursor(oldStart, oldCount), b = cursor(newStart, newCount);
    if ((!oldCount && !newCount) || a < oldEnd || a - oldEnd !== b - newEnd) invalid();
    const removed = [], added = [];
    while (removed.length < oldCount || added.length < newCount) {
      const line = lines[i++];
      if (line?.startsWith('-') && removed.length < oldCount) removed.push(line.slice(1));
      else if (line?.startsWith('+') && added.length < newCount) added.push(line.slice(1));
      else invalid();
      if (lines[i] === '\\ No newline at end of file') i++;
    }
    oldEnd = a + oldCount;
    newEnd = b + newCount;
    hunks.push({ oldStart, oldCount, newStart, newCount, removed, added });
  }
  if (!hunks.length) invalid();
  return hunks;
}

// Keep the original single-line API for drift diagnostics.
export function mapLine(hunks, line) {
  let delta = 0;
  for (const hunk of hunks) {
    if (hunk.oldCount === 0) { if (hunk.oldStart < line) delta += hunk.newCount; continue; }
    if (line < hunk.oldStart) break;
    if (line < hunk.oldStart + hunk.oldCount) return { hunk };
    delta += hunk.newCount - hunk.oldCount;
  }
  return { line: line + delta };
}

// The entire span must belong to one unchanged interval, even if both endpoints moved equally.
export function mapSpan(hunks, start, end = start) {
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(end) || end < start) return null;
  let delta = 0;
  for (const { oldStart, oldCount, newCount } of hunks) {
    const before = cursor(oldStart, oldCount);
    if (before >= end) break;
    if (before + oldCount >= start) return null;
    delta += newCount - oldCount;
  }
  if (start + delta < 1 || !Number.isSafeInteger(end + delta)) return null;
  return { lineStart: start + delta, lineEnd: end + delta };
}

// Diff the logical lines used by the anchor index. Blob identity always uses the original bytes.
const normalized = entry => entry?.lines.length ? entry.lines.join('\n') + '\n' : '';

export function diffEntries(oldEntry, newEntry) {
  const before = normalized(oldEntry), after = normalized(newEntry);
  if (before === after) return [];
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-diff-'));
  try {
    fs.writeFileSync(path.join(cwd, 'before'), before);
    fs.writeFileSync(path.join(cwd, 'after'), after);
    const result = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv',
      '--text', '-U0', '--inter-hunk-context=0', '--', 'before', 'after'], {
      cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 << 20,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C',
        GIT_CEILING_DIRECTORIES: path.dirname(cwd), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull }
    });
    if (result.error || result.status !== 1 || !result.stdout) invalid();
    return parseHunks(result.stdout);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
