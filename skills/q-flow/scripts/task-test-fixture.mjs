import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collection, repoRoot, source } from '../../../tests/jeepay.mjs';
import { createSelection } from '../assets/viewer/src/task-context.js';

const m4 = { viewId: 'jeepay-sequence', kind: 'edge', id: 'm4' };
const pay = { viewId: 'jeepay-flowchart', kind: 'node', id: 'pay', field: 'label' };
const op = { op: 'setLabel', viewId: pay.viewId, kind: 'node', id: 'pay', before: 'paymentService.pay', after: 'channelPaymentService.pay' };
const file = Object.keys(source.files).find(name => name.endsWith('/AbstractPayOrderController.java'));
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const write = (name, value) => fs.writeFileSync(name, JSON.stringify(value));
const cli = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'task.mjs'), ...args], {encoding:'utf8'});

async function setup(t, {input = collection, edit} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qgf-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, '项目 repo'), task = path.join(dir, 'task');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe'
  }).trim();
  git('init', '--template=', '-q');
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'test');
    return git('rev-parse', 'HEAD');
  };
  for (const name of Object.keys(source.files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, name), path.join(repo, name));
  }
  const graph = path.join(repo, 'graph.json'), policy = path.join(dir, 'policy.json'), selection = path.join(dir, 'selection.json');
  write(graph, input);
  write(policy, { schema:'qgf.policy/1', codePaths:[file] });
  write(selection, await createSelection(input, { seeds: [m4], intent: 'Review the receiver rename' }));
  const base = commit();
  const src = path.join(repo, file);
  const code = fs.readFileSync(src, 'utf8').split('\n');
  if (edit) edit(code);
  else for (const i of [173,174,188,193,205]) {
    assert.match(code[i-1], /paymentService/);
    code[i-1] = code[i-1].replaceAll('paymentService','channelPaymentService');
  }
  fs.writeFileSync(src, code.join('\n'));
  const head = commit();
  const prepare = {repoRoot:repo, graph:'graph.json', policy, selection, out:task, base};
  const response = path.join(task, 'exchange', 'response.json');
  const question = version => read(path.join(task,'exchange','task-' + version + '.json'));
  const review = { task, head, response };
  const grant = { task, head, request:1, ...pay, freezeCode: true };
  function answer(version, patch={}) {
    const {taskDigest} = question(version);
    const value = { schema:'qgf.response/1', taskDigest, decision: 'noChange', reason:'Reviewed the six shared anchors',
      evidence:['E1'], requests:[], ops:[], ...patch };
    write(response,value);
    return value;
  }
  return {repo,graph,policy,selection,task,question,answer,prepare,review,grant,src,commit};
}

const request = { decision:'requestScope', requests:[pay] };
const proposal = { decision:'propose', ops:[op] };

export { setup, m4, pay, op, file, read, write, cli, proposal, request };
