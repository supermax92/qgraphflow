import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collection } from '../../../tests/jeepay.mjs';
import { diagramSvgFiles } from '../assets/viewer/src/export-svg.js';
import { setup, file, read, proposal, request, cli } from './task-test-fixture.mjs';
import { prepareTask, grantTask, reviewTask } from './task-review.mjs';
import { previewTask } from './task-preview.mjs';

async function proposalFor(fx, edit=proposal) {
  await prepareTask(fx.prepare);
  fx.answer(1,request);
  await reviewTask(fx.review);
  await grantTask(fx.grant);
  fx.answer(2,edit);
  return { ...fx.review, preview:path.join(fx.task,'review/preview') };
}

test('a verified rename produces a separate candidate with exactly one changed SVG', async t => {
  const fx = await setup(t);
  const opts = await proposalFor(fx);
  const {preview} = opts;
  const before = fs.readFileSync(fx.graph);
  // This dirty working copy must not supply input to a fixed-commit preview.
  fs.writeFileSync(fx.src,'// unrelated working copy');
  const result = cli('review','--task',opts.task,'--head',opts.head,'--response',opts.response,'--preview',preview);
  if (process.env.QGF_TEST_REQUIRE_JDK !== '1' && result.status===1 && /JDK_UNAVAILABLE/.test(result.stderr)) {
    assert.ok(!fs.existsSync(preview));
    return t.skip('Java rename preview requires a JDK');
  }
  assert.equal(result.status,0,result.stderr);
  const receipt = read(path.join(preview,'receipt.json'));
  assert.equal(receipt.status,'awaiting-review');
  assert.equal(receipt.businessTests,'not-run');
  assert.deepEqual(receipt.compare,{added:0,changed:1,removed:0});
  assert.equal(receipt.before.checked,136);
  assert.equal(receipt.after.checked,136);
  assert.deepEqual(receipt.changedSvg,['diagram-2-flowchart.svg']);
  assert.deepEqual(receipt.rename.lines,[173,174,188,193,205]);
  assert.equal(receipt.anchors.filter(a=>a.disposition==='retained').length,5);
  assert.equal(receipt.anchors.filter(a=>a.disposition==='updated').length,1);
  assert.deepEqual(receipt.ops,proposal.ops);
  assert.deepEqual(receipt.changes.map(c=>c.oldPath),[file]);
  assert.equal(receipt.changes[0].hunks.length,4);
  const graph = read(path.join(preview,'graph.json'));
  assert.equal(graph.diagrams[1].nodes.find(n=>n.id==='pay').label,proposal.ops[0].after);
  assert.ok(graph.diagrams.every(view=>view.meta.sourceCommit===fx.review.head));
  assert.equal(receipt.machine.fingerprints.length,9);
  for (const record of diagramSvgFiles(graph)) assert.equal(fs.readFileSync(path.join(preview,record.name),'utf8'),record.svg);
  assert.ok(!JSON.stringify(graph).includes('taskDigest'));
  assert.deepEqual(fs.readFileSync(fx.graph),before);
  assert.equal(fs.readFileSync(fx.src,'utf8'),'// unrelated working copy');
  await assert.rejects(previewTask(opts), /OUTPUT_EXISTS/);
});

test('unresolved unrelated changes in the same file and prior alarms block output', async t => {
  const fx = await setup(t);
  fs.appendFileSync(fx.src,'\n// one more change\n');
  fx.review.head = fx.grant.head = fx.commit();
  const opts = await proposalFor(fx);
  await assert.rejects(previewTask(opts), /UNRESOLVED_CHANGE/);
  assert.ok(!fs.existsSync(opts.preview));
  const input = structuredClone(collection);
  input.diagrams[0].meta.sourceDrift=[{ file, line:100, change:'inspect old change', elements:['unified'] }];
  const pending = await proposalFor(await setup(t,{input}));
  await assert.rejects(previewTask(pending),/PENDING_DRIFT/);
  assert.ok(!fs.existsSync(pending.preview));
});

test('a failed layout or stale binding leaves no candidate directory and preserves G', async t => {
  const input = {diagrams:collection.diagrams.slice(1,3)};
  const fx = await setup(t,{input,edit: lines=>lines.unshift('')});
  const opts = await proposalFor(fx);
  const before = fs.readFileSync(fx.graph);
  await assert.rejects(previewTask(opts,{generate() { throw new Error('layout failed'); }}),/layout failed/);
  assert.ok(!fs.existsSync(opts.preview));
  assert.deepEqual(fs.readFileSync(fx.graph),before);
  await assert.rejects(previewTask(opts,{beforePublish() {
    fs.appendFileSync(fx.review.response,'\n');
  }}), /STALE/);
  assert.ok(!fs.existsSync(opts.preview));
  assert.deepEqual(fs.readFileSync(fx.graph),before);
});

test('plain label reviews relocate unchanged anchors without requiring Java', async t => {
  const input = {diagrams:collection.diagrams.slice(1,3)};
  const fx = await setup(t,{input,edit: lines=>lines.unshift('')});
  const opts = await proposalFor(fx,{...proposal,ops:[{...proposal.ops[0],after:'支付调用'}]});
  const result = await previewTask(opts);
  assert.ok(result.anchors.length>0 && result.anchors.every(a=>a.disposition==='moved'));
  const written = read(path.join(opts.preview,'graph.json'));
  const node = written.diagrams[0].nodes.find(n=>n.id==='pay');
  assert.equal(node.label,'支付调用');
  assert.equal(node.source.lineStart,206);
  assert.deepEqual(read(fx.graph),input);
});

test('an old fingerprint on an unselected source cannot be silently refreshed', async t => {
  const input = structuredClone(collection);
  const other = input.diagrams[3];
  other.meta.sourceFiles = {[other.nodes[0].source.file]:'0'.repeat(40)};
  const fx = await setup(t,{input});
  const opts = await proposalFor(fx);
  await assert.rejects(previewTask(opts), /STALE_SOURCE|UNVERIFIED_BASELINE/);
  assert.ok(!fs.existsSync(opts.preview));
});
