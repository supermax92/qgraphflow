import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectionPath, paymentCalls, repoRoot, root, source } from '../../../tests/jeepay.mjs';
import { analyzeEvidence, stampSourceFiles } from './validate-graph.mjs';

const noJava = { PATH: '' };
const check = ['--verify-calls', '--repo-root', repoRoot];
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function setup(t, graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-calls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'graph.json'), out = path.join(dir, 'out');
  fs.writeFileSync(file, JSON.stringify(graph));
  return { dir, file, out };
}

function run(args, env = {}, status = 0) {
  const result = spawnSync(process.execPath, [path.join(root, 'bin/qgraphflow.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 8 << 20
  });
  assert.equal(result.status, status, result.error?.message ?? result.stderr);
  if (status) assert.equal(result.stdout, '');
  else if (!args.includes('--help')) {
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
    result.json = JSON.parse(result.stdout);
  }
  return result;
}

test('both entry points advertise the option, keep old receipts and warn once on unchecked claims', t => {
  const { graph } = paymentCalls(), { file, out } = setup(t, graph);
  for (const command of ['validate', 'generate']) {
    assert.match(run([command, '--help']).stdout, /--verify-calls/);
    const result = run([command, file, command === 'validate' ? '--input-only' : out, '--repo-root', repoRoot], noJava);
    assert.ok(!Object.hasOwn(result.json, 'claimVerification'));
    assert.equal(result.stderr.match(/--verify-calls/g)?.length, 1);
  }
  const legacy = run(['validate', collectionPath, '--input-only', '--repo-root', repoRoot], noJava);
  assert.doesNotMatch(legacy.stderr, /--verify-calls/);
  const { claimVerification, ...same } = run(['validate', collectionPath, '--input-only', ...check], noJava).json;
  assert.deepEqual(same, legacy.json);
  assert.deepEqual(claimVerification.items, []);
  assert.equal(claimVerification.counts.eligible, 14);
  assert.equal(claimVerification.counts.undeclared, 14);
});

test('single views ignore forged receipts and keep existing structural and source failures', t => {
  const { a, r7 } = paymentCalls();
  a.claimVerification = { counts: { matched: 100 } };
  const { file, out } = setup(t, a);
  const args = ['validate', file, '--input-only'];
  const missing = run([...args, '--verify-calls']).json;
  assert.equal(missing.claimVerification.items[0].code, 'REPO_ROOT_MISSING');
  assert.equal(missing.claimVerification.counts.matched, 0);
  assert.equal(missing.geometry.status, 'not-checked');
  const result = run([...args, ...check], noJava).json;
  assert.equal(result.valid, true);
  assert.equal(result.sourceEvidence.status, 'passed');
  assert.deepEqual(result.claimVerification.items, [
    { viewId: 'jeepay-relations', edgeId: 'r7', status: 'skipped', code: 'JDK_UNAVAILABLE' }
  ]);
  r7.claim.status = 'matched';
  fs.writeFileSync(file, JSON.stringify(a));
  assert.match(run(args, {}, 1).stderr, /claim/);
  delete r7.claim.status;
  r7.site.symbol = 'absentMethod';
  fs.writeFileSync(file, JSON.stringify(a));
  assert.match(run([...args, ...check], {}, 1).stderr, /Invalid source evidence/);
  assert.match(run(['generate', file, out, ...check], {}, 1).stderr, /Invalid source evidence/);
  assert.ok(!fs.existsSync(out));
});

test('two views share a site, but their targets, results and pending drift are independent', t => {
  const { graph, a, r7 } = paymentCalls(), { file, out, dir } = setup(t, graph);
  const validate = ['validate', file, '--input-only', ...check];
  const good = run(validate).json.claimVerification;
  if (process.env.QGF_TEST_REQUIRE_JDK !== '1' && good.items.every(item => item.code === 'JDK_UNAVAILABLE')) {
    return t.skip('Requires a full JDK 17+ on PATH');
  }
  assert.deepEqual(good.items.map(i => i.code), ['DECLARATION_MATCH', 'DECLARATION_MATCH']);
  r7.target = 'orders';
  fs.writeFileSync(file, JSON.stringify(graph));
  const validated = run([...validate, '--verbose']).json;
  assert.equal(validated.valid, true);
  assert.equal(validated.sourceEvidence.status, 'passed');
  const report = validated.claimVerification;
  assert.deepEqual(report.gate, { status: 'report', reasons: [] });
  assert.deepEqual(report.counts, { eligible: 14, declared: 2, undeclared: 12, assessed: 2,
    matched: 1, conflict: 1, unresolved: 0, stale: 0, skipped: 0 });
  assert.deepEqual(report.items.map(i => [i.edgeId, i.status, i.code]), [
    ['r7', 'conflict', 'RECEIVER_MISMATCH'], ['m4', 'matched', 'DECLARATION_MATCH']
  ]);
  assert.ok(!JSON.stringify(report).includes(repoRoot));
  const match = report.items[1];
  assert.deepEqual([match.receiver.lineStart, match.call.lineStart, match.method.lineStart], [173, 205, 46]);
  assert.ok(match.files.length === 2 && match.files.every(f => /^[a-f0-9]{64}$/.test(f.sha256)));
  const generated = run(['generate', file, out, ...check, '--verbose']).json;
  assert.equal(generated.generated, true);
  assert.deepEqual(generated.claimVerification, report);
  assert.deepEqual(read(file), graph);
  assert.deepEqual(fs.readdirSync(out).sort(), ['diagram-1-architecture.svg', 'diagram-2-sequence.svg', 'graph.json', 'index.html']);
  const written = read(path.join(out, 'graph.json')).diagrams[0].edges.find(edge => edge.id === 'r7');
  assert.deepEqual(written.claim, r7.claim);
  assert.equal(written.target, 'orders');
  for (const name of fs.readdirSync(out)) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, name), 'utf8'), /claimVerification|RECEIVER_MISMATCH/);
  }
  a.meta.sourceDrift = [{ file: r7.site.file, line: 205, change: 'review this call', elements: ['r7'] }];
  fs.writeFileSync(file, JSON.stringify(graph));
  assert.match(run(validate, {}, 1).stderr, /Unresolved source drift/);
  const pending = run(['generate', file, path.join(dir, 'pending'), ...check]).json;
  assert.equal(pending.sourceDrift, 1);
  assert.deepEqual(pending.claimVerification.items.map(i => i.code), ['PENDING_DRIFT', 'DECLARATION_MATCH']);
});

test('view selection, preserve and comparison never alter which current claims are reported', t => {
  const { graph, r7 } = paymentCalls(), { file, out, dir } = setup(t, graph);
  const earlier = path.join(dir, 'earlier.json');
  fs.copyFileSync(file, earlier);
  delete r7.claim;
  fs.writeFileSync(file, JSON.stringify(graph));
  const first = run(['generate', file, out, ...check], noJava).json;
  const saved = path.join(out, 'graph.json');
  const full = run(['validate', saved, ...check], noJava).json;
  assert.deepEqual(first.claimVerification, full.claimVerification);
  assert.equal(full.geometry.status, 'passed');
  assert.deepEqual(full.claimVerification.items.map(i => i.edgeId), ['m4']);
  for (const [flag, value] of [['--view', 'jeepay-relations'], ['--layout', 'preserve']]) {
    const made = run(['generate', saved, path.join(dir, value), flag, value, '--compare', earlier, ...check], noJava).json;
    assert.equal(made.compare.changed, 1);
    assert.deepEqual(made.claimVerification, full.claimVerification);
  }
});

function copySources(dir) {
  for (const file of Object.keys(source.files)) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, file), target);
  }
}

test('analysis aligns a copy, detects intervening edits and rejects live drift before generation', t => {
  const { a, r7 } = paymentCalls(), { dir, file, out } = setup(t, a);
  copySources(dir);
  const git = (...args) => {
    const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
  stampSourceFiles(a, dir);
  fs.writeFileSync(file, JSON.stringify(a));
  const java = path.join(dir, r7.site.file), before = fs.readFileSync(java, 'utf8');
  fs.writeFileSync(java, '// shift\n' + before);
  const analysis = analyzeEvidence(a, dir, { report: true, verbose: true, parseJava(files) {
    assert.equal(files.length, 2);
    fs.writeFileSync(java, before.replace('.pay(', '.other('));
    return { files: new Map(files.map(f => [f.file, { error: 'PROBE_FAILED' }])) };
  } });
  assert.equal(analysis.claimVerification.items[0].site.lineStart, 206);
  assert.equal(r7.site.lineStart, 205);
  assert.throws(analysis.assertUnchanged, /SOURCE_CHANGED/);
  const error = run(['generate', file, out, '--repo-root', dir, '--verify-calls'], {}, 1);
  assert.match(error.stderr, /Source drift:/);
  assert.ok(!fs.existsSync(out));
});

test('a source edit during the probe blocks success and even --force leaves outputs untouched',
  { skip: process.platform === 'win32' }, t => {
    const { a, r7 } = paymentCalls(), { file, dir, out } = setup(t, a);
    copySources(dir);
    const java = path.join(dir, r7.site.file);
    // The launcher changes the copied source deterministically, after it was read.
    const quoted = "'" + java.replaceAll("'", "'\\''") + "'";
    fs.writeFileSync(path.join(dir, 'java'), '#!/bin/sh\necho "// changed" >> ' + quoted + '\nexit 1\n', { mode: 0o755 });
    const flags = ['--repo-root', dir, '--verify-calls'];
    const fail = args => assert.match(run([...args, ...flags], { PATH: dir }, 1).stderr, /SOURCE_CHANGED/);
    fail(['validate', file, '--input-only']);
    fail(['generate', file, out, '--force']);
    assert.ok(!fs.existsSync(out));
    fs.mkdirSync(out);
    const names = ['diagram.svg', 'graph.json', 'index.html'];
    for (const name of names) fs.writeFileSync(path.join(out, name), 'old ' + name);
    fail(['generate', file, out, '--force']);
    assert.deepEqual(fs.readdirSync(out).sort(), names);
    for (const name of names) assert.equal(fs.readFileSync(path.join(out, name), 'utf8'), 'old ' + name);
  });
