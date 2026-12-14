import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { collection, jeepay } from '../../../tests/jeepay.mjs';
import { graphInputWithEdits } from '../assets/viewer/src/session-graph.js';
import { createSelection, selectContext, graphDigest, stableJson } from '../assets/viewer/src/task-context.js';

const primary = { viewId: 'jeepay-sequence', kind: 'edge', id: 'm4' };
const seeds = [primary], intent = 'Check the receiver';

test('the payment message includes both endpoints, response, execution and all five same-site references', async () => {
  const graph = structuredClone(collection);
  const call = graph.diagrams.find(g => g.meta.viewId === primary.viewId).edges.find(e => e.id === primary.id);
  call.facts = ['unrequested evidence text'];
  call.site.code = 'private excerpt';
  const before = structuredClone(graph);
  const draft = await createSelection(graph, { seeds, intent });
  assert.deepEqual(draft.seeds, seeds);
  assert.equal(draft.schema, 'qgf.selection/1');
  assert.equal(draft.includeSource, false);
  assert.equal(draft.intent, intent);
  assert.equal(draft.graphDigest, createHash('sha256').update(stableJson(graph)).digest('hex'));
  assert.deepEqual(draft.context.elements.map(e => e.id).sort(), ['abstract', 'channelapi', 'm4', 'm5', 'x3']);
  assert.deepEqual(draft.context.related.map(e => e.id).sort(), ['cl6', 'df4', 'f9', 'pay', 'r7']);
  assert.ok(draft.context.related.every(e => e.readOnly && e.anchors[0].lineStart === 205));
  assert.doesNotMatch(JSON.stringify(draft), /private excerpt|unrequested evidence text|permissions|allowedPaths/);
  assert.deepEqual(graph, before);
});

test('ordered seeds retain their identity across views, including a selected same-site reference', () => {
  const other = { viewId: 'jeepay-flowchart', kind: 'node', id: 'pay' };
  const result = selectContext(collection, [other, primary]);
  assert.deepEqual(result.elements.slice(0, 2).map(e => e.id), ['pay', 'm4']);
  assert.equal(result.related.length, 4);
  assert.ok(!result.related.some(e => e.id === other.id));
  assert.deepEqual(selectContext(collection, [{ ...primary, id: 'm5' }]).elements.map(e => e.id).sort(),
    ['abstract', 'channelapi', 'm4', 'm5', 'x3']);
  const { elements } = selectContext(collection, [{ ...primary, id: 'm10' }]);
  assert.equal(elements[0].scopes[0].guard, 'CONFIRM_SUCCESS');
  const decision = selectContext(collection, [{ ...other, kind: 'edge', id: 'f6' }]);
  assert.ok(decision.elements.some(e => e.id === 'f7'));
});

test('unknown, duplicate, oversized and write-bearing selections are rejected', async () => {
  for (const list of [[], [primary, primary], [{ ...primary, id: 'none' }], [{ ...primary, kind: 'node' }],
    [{ ...primary, grant: true }], Array(9).fill(primary)]) {
    assert.throws(() => selectContext(collection, list));
  }
  assert.throws(() => selectContext({ diagrams: [jeepay('sequence'), jeepay('sequence')] }, seeds));
  for (const text of ['', '   ', 'a'.repeat(1001)]) {
    await assert.rejects(createSelection(collection, { seeds, intent: text }));
  }
  const graph = jeepay('sequence');
  graph.edges.find(e => e.id === 'm4').label = 'x'.repeat(17000);
  await assert.rejects(createSelection(graph, { seeds, intent }), /REQUIRED_CONTEXT_TOO_LARGE/);
  const small = selectContext(collection, seeds, { maxElements: 6 });
  assert.equal(small.elements.length + small.related.length, 6);
  assert.equal(small.omitted[0].omittedCount, 4);
});

test('stable graph identity includes all accepted edits and array order but ignores object key order', async () => {
  const snapshot = await graphDigest(collection);
  const edited = jeepay('sequence');
  edited.edges.find(e => e.id === 'm4').label = 'Changed call';
  const saved = graphInputWithEdits(collection, new Map([[primary.viewId, edited]]), jeepay('flowchart'));
  const draft = await createSelection(saved, { seeds, intent });
  assert.equal(draft.context.elements[0].label, 'Changed call');
  assert.notEqual(draft.graphDigest, snapshot);
  assert.equal(await graphDigest({ b: { c: 1, a: 2 }, a: 1 }), await graphDigest({ a: 1, b: { a: 2, c: 1 } }));
  assert.notEqual(await graphDigest([1, 2]), await graphDigest([2, 1]));
  const changed = structuredClone(collection);
  changed.diagrams.reverse();
  assert.notEqual(await graphDigest(changed), snapshot);
});

test('all nine views can export read-only anchors, without mistaking different snapshots for the same location', async () => {
  for (const view of collection.diagrams) {
    const ref = { viewId: view.meta.viewId, kind: 'node', id: view.nodes[0].id };
    const draft = await createSelection(collection, { seeds: [ref], intent });
    assert.equal(draft.context.elements[0].id, ref.id);
    assert.ok(draft.context.elements.every(element => element.readOnly));
    assert.ok(Buffer.byteLength(JSON.stringify(draft)) <= 16384);
    assert.deepEqual(JSON.parse(JSON.stringify(draft)), draft);
  }
  const graph = structuredClone(collection);
  const sequence = graph.diagrams.find(v => v.meta.viewId === primary.viewId);
  const controller = sequence.edges.find(e => e.id === primary.id).site.file;
  sequence.meta.sourceFiles = { [controller]: 'a'.repeat(40) };
  graph.diagrams.find(v => v.meta.viewId === 'jeepay-flowchart').meta.sourceFiles = { [controller]: 'b'.repeat(40) };
  assert.deepEqual(selectContext(graph, seeds).related.map(e => e.id).sort(), ['cl6', 'df4', 'r7']);
});

test('user input and retained references cannot add authority to a pending export', async () => {
  const focus = { ...primary };
  const pending = createSelection(collection, { intent, seeds: [focus], includeSource: true, allowedPaths: ['*'] });
  focus.write = true;
  const draft = await pending;
  assert.deepEqual(draft.seeds, seeds);
  assert.equal(draft.includeSource, false);
  assert.ok(!Object.hasOwn(draft, 'allowedPaths'));
});
