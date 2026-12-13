import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));

// Exercise local plugin discovery and the shared file protocol, without a desktop client or model.
test('installed clients exchange one selection and independently verify a committed change', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-handoff-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // A caller may run tests from a Git hook. Never inherit that checkout's index or object paths.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const run = (cmd, args, cwd = tmp) => execFileSync(cmd, args, {
    cwd, encoding: 'utf8', timeout: 60000, stdio: 'pipe',
    env: { ...env, npm_config_cache: path.join(tmp, 'npm-cache'), npm_config_offline: 'true',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' }
  }).trim();
  const archives = process.env.QGF_TEST_PACKAGES ? path.resolve(process.env.QGF_TEST_PACKAGES) : tmp;
  if (!process.env.QGF_TEST_PACKAGES) run(process.execPath, ['scripts/package.mjs', archives], root);
  const { name, version } = read(path.join(root, 'package.json'));
  const archive = path.join(archives, name + '-' + version);
  const repo = path.join(tmp, '订单 repo'), file = 'Order.java', graph = 'graph.json';
  fs.mkdirSync(repo);
  const git = (...args) => run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], repo);
  git('init', '--template=', '-q');
  const commit = message => {
    git('add', '--', file, graph);
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const source = count => fs.writeFileSync(path.join(repo, file),
    'class Order {\n  void run(Pay p) { p.pay(' + count + '); }\n}\ninterface Pay { void pay(int count); }\n');
  source(1);
  const diagram = {
    meta: { title: 'Payments', viewId: 'order', sourceRef: 'fixture', sourceFiles: { [file]: git('hash-object', '--', file) } },
    nodes: ['Order', 'Pay'].map((id, i) => ({
      id, label: id, kind: 'component', source: { file, lineStart: i ? 4 : 1, kind: 'source' }
    })),
    edges: [{ id: 'payment', kind: 'call', source: 'Order', target: 'Pay', label: 'pay', evidence: 'source', site: { file, lineStart: 2 } }]
  };
  write(path.join(repo, graph), diagram);
  const base = commit('Record diagram and original call');
  source(2);
  const head = commit('Change just the argument');
  const policy = path.join(tmp, 'policy.json'), selection = path.join(tmp, 'selection.json');
  write(policy, { schema: 'qgf.policy/1', codePaths: [file] });
  const seeds = [{ viewId: 'order', kind: 'edge', id: 'payment' }];
  const results = [];
  for (const [client, format] of [['codex', 'tgz'], ['claude', 'zip']]) {
    await t.test(client + ' manifest and ' + format + ' distribution', async () => {
      const installed = path.join(tmp, '安装目录 ' + client);
      fs.mkdirSync(installed);
      if (format === 'tgz') run('tar', ['-xzf', archive + '.tgz', '-C', installed]);
      else run('unzip', ['-q', archive + '.zip', '-d', installed]);
      const plugin = format === 'tgz' ? path.join(installed, 'package') : installed;
      const manifest = read(path.join(plugin, '.' + client + '-plugin/plugin.json'));
      assert.equal(manifest.name, name);
      assert.equal(manifest.version, version);
      const skill = path.resolve(plugin, client === 'codex' ? manifest.skills : 'skills', 'q-flow');
      assert.equal(skill, path.join(plugin, 'skills/q-flow'));
      assert.match(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), /^name: q-flow$/m);
      const { createSelection } = await import(pathToFileURL(path.join(skill, 'assets/viewer/src/task-context.js')).href);
      const draft = await createSelection(diagram, { seeds, intent: 'Review the payment call' });
      if (client === 'codex') write(selection, draft);
      assert.deepEqual(read(selection), draft);

      const cli = path.join(plugin, read(path.join(plugin, 'package.json')).bin.qgraphflow);
      const invoke = (...args) => JSON.parse(run(process.execPath, [cli, ...args]));
      const task = path.join(tmp, client + ' task'), output = path.join(tmp, client + ' impact');
      const prepared = invoke('task', 'prepare', '--repo-root', repo, '--base', base, '--graph', graph,
        '--selection', selection, '--policy', policy, '--out', task);
      assert.equal(prepared.status, 'prepared');
      const question = read(path.join(task, 'exchange/task-1.json'));
      assert.equal(question.taskDigest, prepared.taskDigest);
      assert.equal(question.graphDigest, draft.graphDigest);
      assert.deepEqual(question.seeds, seeds);
      assert.deepEqual(question.fields, []);
      assert.ok(!JSON.stringify(question).includes(repo));
      const response = path.join(task, 'exchange/response.json');
      const call = question.evidence.find(e => e.file === file && e.lineStart === 2);
      write(response, { schema: 'qgf.response/1', taskDigest: question.taskDigest, decision: 'noChange',
        reason: 'The call remains present', evidence: [call.id], requests: [], ops: [] });
      const review = invoke('task', 'review', '--task', task, '--head', head, '--response', response);
      assert.equal(review.status, 'noChange');
      assert.equal(review.binding.head, head);
      assert.equal(review.binding.taskDigest, question.taskDigest);
      assert.deepEqual(review.changes.map(c => c.newPath), [file]);
      assert.equal(review.businessTests, 'not-run');
      invoke('impact', '--repo-root', repo, '--base', base, '--head', head, '--graph', graph, '--output', output);
      const report = read(path.join(output, 'impact.json'));
      assert.equal(report.coverage.hunks.direct, 1);
      assert.deepEqual(report.direct.map(hit => [hit.side, hit.viewId, hit.kind, hit.id, hit.binding]),
        [['left', 'order', 'edge', 'payment', 'exact']]);
      assert.ok(fs.statSync(path.join(output, 'impact.md')).size > 0);
      assert.equal(git('status', '--porcelain'), '');
      assert.deepEqual(read(path.join(repo, graph)), diagram);
      results.push({ task: question.taskDigest, direct: report.direct });
    });
  }
  assert.equal(results.length, 2);
  assert.notEqual(results[0].task, results[1].task);
  assert.deepEqual(results[0].direct, results[1].direct);
});
