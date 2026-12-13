import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSourceSnapshot, sourceEntry } from './source-snapshot.mjs';
import { verifySourceEvidence } from './validate-graph.mjs';

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-sources-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const graphOf = files => ({ nodes: files.map((file, i) => ({ id: String(i), source: { file, lineStart: 1 } })) });

test('evidence keeps the old file count, line boundaries and aggregated diagnostics', t => {
  const dir = directory(t);
  fs.writeFileSync(path.join(dir, 'A.java'), '\uFEFFfirst\r\nsecond\rthird\n');
  fs.writeFileSync(path.join(dir, 'empty'), '');
  const graph = graphOf(['A.java', './A.java']);
  graph.nodes[1].source = { file: './A.java', lineStart: 3, symbol: 'third' };
  assert.deepEqual(verifySourceEvidence(graph, dir), {
    scope: 'working-tree', references: 2, checked: 2, files: 1, symbols: 1, status: 'passed',
    relations: { sited: 0, eligible: 0 }
  });
  const invalid = graphOf(['A.java', 'empty', 'missing', '../outside']);
  invalid.nodes[0].source.lineEnd = 4;
  assert.throws(() => verifySourceEvidence(invalid, dir), { message: [
    'Invalid source evidence:',
    '- diagrams[0].nodes[0].source (A.java): line 4 exceeds file length (3 lines)',
    '- diagrams[0].nodes[1].source (empty): line 1 exceeds file length (0 lines)',
    '- diagrams[0].nodes[2].source (missing): file does not exist',
    '- diagrams[0].nodes[3].source (../outside): path must be repository-relative without parent traversal'
  ].join('\n') });
});

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('source entries own immutable bytes and preserve the separate Git identity', () => {
  const bytes = Buffer.from('\uFEFFa\rb\r\nc\n'), digest = sha256(bytes);
  const item = sourceEntry('file', '100644', bytes, 'a'.repeat(40));
  bytes.fill(0);
  item.bytes.fill(0);
  assert.deepEqual(item.lines, ['a', 'b', 'c']);
  assert.equal(item.sha256, digest);
  assert.equal(sha256(item.bytes), digest);
  assert.equal(item.blob, 'a'.repeat(40));
  assert.equal(item.size, bytes.length);
  assert.throws(() => sourceEntry('bin', '100644', Buffer.from([0])), { code: 'BINARY' });
  assert.throws(() => sourceEntry('bad', '100644', Buffer.from([255])), { code: 'INVALID_UTF8' });
});

test('snapshot preserves raw bytes, BOM-aware text and immutable lines with a sorted, source-free manifest', t => {
  const dir = directory(t);
  const bytes = Buffer.from('\uFEFF一\r\ntwo\rthree\n\n');
  fs.writeFileSync(path.join(dir, 'B.java'), bytes);
  fs.writeFileSync(path.join(dir, 'A.java'), '');
  const snapshot = createSourceSnapshot(dir);
  const item = snapshot.read('B.java');
  assert.equal(item.text, '一\r\ntwo\rthree\n\n');
  assert.deepEqual(item.lines, ['一', 'two', 'three', '']);
  assert.throws(() => item.lines.pop(), TypeError);
  const copy = item.bytes;
  copy[0] = 0;
  assert.deepEqual(snapshot.read('./B.java').bytes, bytes);
  const { readLines } = snapshot;
  assert.deepEqual(readLines('A.java'), []);
  assert.deepEqual(snapshot.manifest(), [
    { file: 'A.java', mode: '100644', sha256: sha256('') },
    { file: 'B.java', mode: '100644', sha256: sha256(bytes) }
  ]);
});

test('only successful repository-relative UTF-8 reads enter the manifest', t => {
  const dir = directory(t), outside = directory(t);
  fs.writeFileSync(path.join(dir, 'nul'), Buffer.from([97, 0, 98]));
  fs.writeFileSync(path.join(dir, 'bad'), Buffer.from([255]));
  fs.writeFileSync(path.join(outside, 'other'), 'private');
  assert.throws(() => createSourceSnapshot(' '), /directory/);
  assert.throws(() => createSourceSnapshot(path.join(dir, 'bad')), /directory/);
  const snapshot = createSourceSnapshot(dir);
  for (const name of ['../x', dir, 'C:/escape', 'a\\b', 's\0t']) {
    assert.throws(() => snapshot.read(name), /repository-relative/);
  }
  assert.throws(() => snapshot.read('.'), /regular file/);
  assert.throws(() => snapshot.read('nul'), /UTF-8/);
  assert.throws(() => snapshot.read('bad'), /utf-8/i);
  assert.throws(() => snapshot.read('missing'), e => e.code === 'ENOENT' && !e.message.includes(dir));
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(outside, 'other'), path.join(dir, 'escape'));
    fs.symlinkSync('absent', path.join(dir, 'broken'));
    assert.throws(() => snapshot.read('escape'), /outside --repo-root/);
    assert.throws(() => snapshot.read('broken'), { code: 'ENOENT' });
  }
  assert.deepEqual(snapshot.manifest(), []);
});

function changed(snapshot, name) {
  assert.throws(() => snapshot.assertUnchanged(), e =>
    e.code === 'SOURCE_CHANGED' && e.message === `SOURCE_CHANGED: ${name}`);
}

test('cached bytes survive an equal-length change with restored mtime, but independent rechecks detect it', t => {
  const dir = directory(t), file = path.join(dir, 'A.java');
  fs.writeFileSync(file, 'old');
  fs.utimesSync(file, 123456, 123456);
  const snapshot = createSourceSnapshot(dir);
  assert.equal(snapshot.read('A.java').text, 'old');
  snapshot.assertUnchanged();
  fs.writeFileSync(file, 'new');
  fs.utimesSync(file, 123456, 123456);
  assert.deepEqual(snapshot.readLines('A.java'), ['old']);
  changed(snapshot, 'A.java');
  const latest = createSourceSnapshot(dir);
  assert.equal(latest.read('A.java').text, 'new');
  fs.unlinkSync(file);
  changed(latest, 'A.java');
  fs.mkdirSync(file);
  changed(latest, 'A.java');
});

test('rechecks notice executable-bit changes, alias retargeting and root redirection even with identical bytes',
  { skip: process.platform === 'win32' }, t => {
    const dir = directory(t), other = directory(t), root = path.join(directory(t), 'repo');
    const file = path.join(dir, 'A'), alias = path.join(dir, 'link');
    fs.symlinkSync(dir, root);
    for (const target of [file, path.join(dir, 'B'), path.join(other, 'A')]) fs.writeFileSync(target, 'same');
    fs.symlinkSync('A', alias);
    const snapshot = createSourceSnapshot(root);
    assert.equal(snapshot.read('link').file, 'A');
    snapshot.read('A');
    assert.equal(snapshot.manifest().length, 1);
    snapshot.assertUnchanged();
    fs.unlinkSync(alias);
    fs.symlinkSync('B', alias);
    changed(snapshot, 'link');
    fs.unlinkSync(alias);
    fs.symlinkSync(path.join(other, 'A'), alias);
    changed(snapshot, 'link');
    const mode = createSourceSnapshot(root);
    mode.read('A');
    fs.chmodSync(file, 0o755);
    changed(mode, 'A');
    const redirected = createSourceSnapshot(root);
    assert.equal(redirected.read('A').mode, '100755');
    fs.unlinkSync(root);
    fs.symlinkSync(other, root);
    changed(redirected, '--repo-root');
  });

test('verification shares a snapshot only within its own root and counts files touched by this call', t => {
  const dir = directory(t), other = directory(t);
  const graph = graphOf(['A.java', './A.java']);
  graph.nodes[0].source.symbol = 'before';
  fs.writeFileSync(path.join(dir, 'A.java'), 'before');
  fs.writeFileSync(path.join(dir, 'unused'), 'ignored');
  fs.writeFileSync(path.join(other, 'A.java'), 'before');
  const expected = verifySourceEvidence(graph, dir);
  assert.deepEqual(verifySourceEvidence(graph, dir, {}), expected);
  const snapshot = createSourceSnapshot(dir);
  snapshot.read('unused');
  snapshot.read('A.java');
  assert.throws(() => verifySourceEvidence(graph, other, { snapshot }), /snapshot.*repo-root/i);
  fs.writeFileSync(path.join(dir, 'A.java'), 'after');
  assert.deepEqual(verifySourceEvidence(graph, dir, { snapshot }), expected);
  assert.equal(snapshot.manifest().length, 2);
  changed(snapshot, 'A.java');
  assert.throws(() => verifySourceEvidence(graph, dir), /symbol "before"/);
  assert.equal(verifySourceEvidence(graph, other).files, 1);
});

test('working-tree reads leave differing HEAD and index versions untouched', t => {
  const dir = directory(t), file = path.join(dir, 'src', 'A.java');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, 'A');
  git('add', 'src/A.java');
  git('-c', 'user.name=snapshot', '-c', 'user.email=snapshot@example.invalid', 'commit', '-qm', 'base');
  fs.writeFileSync(file, 'B');
  git('add', 'src/A.java');
  fs.writeFileSync(file, 'C');
  const snapshot = createSourceSnapshot(dir);
  const entry = snapshot.read('src/A.java');
  assert.equal(entry.text, 'C');
  assert.equal(entry.sha256, sha256('C'));
  assert.equal(verifySourceEvidence(graphOf(['src/A.java']), dir, { snapshot }).files, 1);
  snapshot.assertUnchanged();
  assert.equal(git('show', 'HEAD:src/A.java'), 'A');
  assert.equal(git('show', ':src/A.java'), 'B');
  assert.equal(fs.readFileSync(file, 'utf8'), 'C');
});

test('injected snapshots still require a non-empty string for the repository root', t => {
  const dir = directory(t), graph = graphOf([]);
  assert.throws(() => verifySourceEvidence(graph, Buffer.from(dir), { snapshot: createSourceSnapshot(dir) }), /must name a directory/);
  assert.throws(() => verifySourceEvidence(graph, '', { snapshot: createSourceSnapshot('.') }), /must name a directory/);
});
