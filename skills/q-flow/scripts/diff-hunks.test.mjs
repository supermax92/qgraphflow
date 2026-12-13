import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHunks, mapLine } from './source-drift.mjs';

test('body lines begin with one operation, even when they resemble file headers', () => {
  const patch = 'diff --git a/old b/new\nindex 0123456..fedcba9 100644\n--- a/old\n+++ b/new\n' +
    '@@ -1 +1 @@ first\n---i;\n\\ No newline at end of file\n+++i;\n\\ No newline at end of file\n';
  assert.deepEqual(parseHunks(patch), [
    { oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, removed: ['--i;'], added: ['++i;'] }
  ]);
  assert.deepEqual(parseHunks(''), []);
  assert.deepEqual(parseHunks('@@ -0,0 +1,2 @@\n+\n+second')[0].added, ['', 'second']);
});

test('strict parsing never accepts a truncated, overlapping, context or multi-file patch', () => {
  for (const patch of [
    '@@ -1 +1 @@\n-x\n', '@@ -1 +1 @@\n-x\n+y\n+z\n',
    '@@ -1 +1 @@\n x\n', '@@ -1 +1 @@\n\\ No newline at end of file\n-a\n+b\n',
    '@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-a\n+b\n',
    '@@ -1 +1 @@\n-a\n+b\n--- c\n+++ d\n@@ -2 +2 @@\n-c\n+d\n',
    '@@ -1 +1 @@\n-a\n+b\n@@ -2,0 +4 @@\n+x\n',
    '@@ -1,0 +1,0 @@\n', '@@ -0 +1 @@\n-a\n+b\n',
    '@@ -1 +2 @@\n-a\n+b\n', '@@ -1 ++2 @@\n-a\n+b\n',
    '@@ -9007199254740991,2 +9007199254740991 @@\n-a\n-b\n+c\n',
    'Binary files a and b differ\n', '--- a\n+++ b\n', 'not a patch'
  ]) assert.throws(() => parseHunks(patch), { code: 'INVALID_DIFF' }, patch);
});

test('span mapping rejects interior edits and accepts adjacent shifts, including zero cursors', async () => {
  const { mapSpan } = await import('./diff-hunks.mjs');
  const hunks = parseHunks('@@ -0,0 +1 @@\n+first\n@@ -2,0 +4 @@\n+inserted\n@@ -6 +7,0 @@\n-gone\n');
  assert.deepEqual(mapLine(hunks, 1), { line: 2 });
  assert.deepEqual(mapSpan(hunks, 1, 2), { lineStart: 2, lineEnd: 3 });
  assert.deepEqual(mapSpan(hunks, 3, 5), { lineStart: 5, lineEnd: 7 });
  assert.deepEqual(mapSpan(hunks, 7), { lineStart: 8, lineEnd: 8 });
  for (const [first,last] of [[1,3],[3,6],[6,6],[2,7]]) assert.equal(mapSpan(hunks, first, last), null);
  assert.equal(mapSpan(parseHunks('@@ -2 +2 @@\n-was\n+now\n'), 1, 3), null);
});

test('compare logical lines, unaffected by CR, BOM, final LF or inherited Git settings', async t => {
  const { diffEntries } = await import('./diff-hunks.mjs');
  const { sourceEntry } = await import('./source-snapshot.mjs');
  const entry = text => sourceEntry('example', '100644', Buffer.from(text));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.interHunkContext', GIT_CONFIG_VALUE_0: '3' });
  assert.deepEqual(diffEntries(entry('\uFEFFA\rB\rC\r'), entry('A\nB\nC')), []);
  assert.deepEqual(diffEntries(entry('A\rB\rC\rD\rE'), entry('A\rX\rC\rY\rE')).map(h => h.oldStart), [2, 4]);
  assert.equal(diffEntries(null, entry('\n'))[0].oldStart, 0);
  assert.equal(diffEntries(entry('\n'), null)[0].newStart, 0);
  assert.deepEqual(diffEntries(entry(''), null), []);
  const lines = Array.from({ length: 40 }, (_, i) => String(i + 1)), next = [...lines];
  next.splice(29, 2); next.splice(19, 1, 'y'); next.splice(10, 0, 'a', 'b', 'c');
  const actual = diffEntries(entry(lines.join('\n')), entry(next.join('\n')));
  assert.deepEqual(actual.map(h => [h.oldStart,h.oldCount,h.newStart,h.newCount]),
    [[10,0,11,3], [20,1,23,1], [30,2,32,0]]);
});
