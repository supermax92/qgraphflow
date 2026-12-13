import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collection, repoRoot, source } from './jeepay.mjs';
import { enumerateAnchors } from '../skills/q-flow/assets/viewer/src/graph-evidence.js';

export const graphPath = 'docs/支付 graph.json';
export const controller = Object.keys(source.files).find(name => name.endsWith('/AbstractPayOrderController.java'));

// Real content, synthetic commits. No dependency on the state, branch or index of the checkout.
export function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qgf-impact-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + os.devNull, ...args],
  { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  git('init', '-q', '--template=', '--initial-branch=main');
  const put = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'fixture', '--allow-empty');
    return git('rev-parse', 'HEAD');
  };
  const stamp = graph => {
    const anchors = enumerateAnchors(graph);
    const files = [...new Set(anchors.map(a => a.source.file))];
    const blobs = files.length ? git('hash-object', '--', ...files).split('\n') : [];
    const views = graph.diagrams ?? [graph];
    views.forEach((view, i) => {
      view.meta.sourceFiles = Object.fromEntries(anchors.filter(a => a.graphIndex === i)
        .map(a => [a.source.file, blobs[files.indexOf(a.source.file)]]));
    });
    put(graphPath, JSON.stringify(graph));
  };
  return { dir, git, put, commit, stamp };
}

export function historical(t) {
  const { dir, put, stamp, commit } = repository(t);
  const bytes = fs.readFileSync(path.join(repoRoot, controller));
  const lines = bytes.toString().split('\n');
  lines.splice(136, 4);
  for (const name of Object.keys(source.files)) put(name, fs.readFileSync(path.join(repoRoot, name)));
  put(controller, lines.join('\n'));
  const base = commit();
  put(controller, bytes);
  stamp(structuredClone(collection));
  return { repoRoot: dir, base, head: commit(), graphs: [graphPath] };
}
