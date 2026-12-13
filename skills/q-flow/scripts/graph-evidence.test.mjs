import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { collection, jeepay } from '../../../tests/jeepay.mjs';
import { enumerateAnchors, indexGraph } from '../assets/viewer/src/graph-evidence.js';
import { foldedEdges } from '../assets/viewer/src/presentation-graph.js';
import { sourceAnchors } from './validate-graph.mjs';

test('sourceAnchors preserves the Jeepay projection, order and original source objects used by drift', () => {
  const anchors = sourceAnchors(collection);
  assert.equal(anchors.length, 136);
  assert.equal(anchors[0].label, 'diagrams[0].nodes[0].source');
  assert.equal(anchors.at(-1).label, 'diagrams[8].edges[7].site');
  // Captured before extracting the index. Review changes to this digest alongside corpus edits.
  assert.equal(createHash('sha256').update(JSON.stringify(anchors)).digest('hex'),
    'e0ba8ac01101fd2fa8df0d03bd4f4ab96bb7f6a3bcd055eb8f118908f66a0a13');
  for (const { graphIndex, id, label, source } of anchors) {
    const graph = collection.diagrams[graphIndex];
    const original = label.endsWith('.site')
      ? graph.edges.find(edge => edge.id === id).site
      : graph.nodes.find(node => node.id === id).source;
    assert.equal(source, original);
  }
});

test('untyped views retain legacy names and count badges before node sources and sites', () => {
  const graph = jeepay('relations');
  delete graph.meta.viewId;
  delete graph.meta.diagramType;
  const node = graph.nodes.find(n => n.id === 'channel');
  const source = { ...node.source };
  node.badges = [{ label: 'plain' }, { label: 'API', source }];
  const anchors = sourceAnchors(graph);
  assert.deepEqual(anchors[0], { source, label: `diagrams[0].nodes[${graph.nodes.indexOf(node)}].badges[1].source`,
    graphIndex: 0, id: 'channel', element: 'view 1 channel badge' });
  assert.equal(anchors[0].source, source);
  assert.equal(anchors[1].source, graph.nodes[0].source);
  const [badge] = enumerateAnchors(graph);
  assert.deepEqual(badge, { ...anchors[0], viewId: 'architecture', kind: 'node', role: 'badge', badgeIndex: 1 });
  assert.equal(badge.source, source);
});

test('enumeration identifies the owner kind and role across the collection', () => {
  const all = enumerateAnchors(collection);
  assert.equal(all.length, 136);
  assert.equal(all.filter(a => a.kind === 'node' && a.role === 'source').length, 65);
  assert.equal(all.filter(a => a.kind === 'edge' && a.role === 'site').length, 71);
  const sequence = jeepay('sequence');
  delete sequence.meta.viewId;
  assert.equal(enumerateAnchors(sequence)[0].viewId, 'sequence');
});

test('a sequence site finds all six references to the payment call in authored order', () => {
  const before = structuredClone(collection);
  const index = indexGraph(collection);
  const ref = { viewId: 'jeepay-sequence', kind: 'edge', id: 'm4' };
  const message = collection.diagrams.find(d => d.meta.viewId === ref.viewId).edges.find(e => e.id === ref.id);
  assert.equal(index.find(ref), message);
  assert.equal(index.anchorsOf(ref)[0].source, message.site);
  const hits = index.at(message.site.file, 205, 1);
  assert.deepEqual(hits.map(a => a.id), ['r7', 'pay', 'f9', 'm4', 'cl6', 'df4']);
  assert.deepEqual(hits.map(a => a.kind), ['edge', 'node', 'edge', 'edge', 'edge', 'edge']);
  const calls = hits.filter(a => a.kind === 'edge' && ['call', 'sync'].includes(index.find(a).kind));
  assert.deepEqual(calls.map(a => a.id), ['r7', 'm4']);
  assert.deepEqual(collection, before);
});

test('file queries intersect one-based closed ranges and reject unsafe or invalid requests', () => {
  const file = 'one/A.java';
  const index = indexGraph({ nodes: [
    { id: 'span', source: { file, lineStart: 10, lineEnd: 12 } },
    { id: 'point', source: { file, lineStart: 12 } },
    { id: 'other', source: { file: 'two/A.java', lineStart: 12 } }
  ] });
  const ids = (start, count) => index.at(file, start, count).map(a => a.id);
  assert.deepEqual(ids(9, 2), ['span']);
  assert.deepEqual(ids(12, 1), ['span', 'point']);
  assert.deepEqual(ids(13, 1), []);
  assert.deepEqual(ids(11, 0), []);
  assert.deepEqual(index.at('A.java', 1, 20), []);
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(ids(max, 1), []);
  for (const [start, count] of [[0, 1], [-1, 1], [1, -1], [1.5, 1], [1, 1.5], [max + 1, 0], [max, 2], [1, max + 1]]) {
    assert.throws(() => ids(start, count), RangeError);
  }
});

test('ambiguous view and element ids fail indexing without tightening legacy enumeration', () => {
  const view = { meta: { viewId: 'orders' }, nodes: [{ id: 'a' }] };
  assert.throws(() => indexGraph({ diagrams: [view, view] }), /duplicate.*view.*orders/i);
  for (const [kind, field] of [['node', 'nodes'], ['edge', 'edges']]) {
    const graph = { ...view, [field]: [{ id: 'x' }, { id: 'x' }] };
    assert.deepEqual(sourceAnchors(graph), []);
    assert.throws(() => indexGraph(graph), new RegExp(`duplicate.*${kind}.*x.*orders`, 'i'));
  }
});

test('a folded edge and its target can share an id without mixing badge, source and site', () => {
  const graph = jeepay('relations');
  graph.layout.sharedDependencies = ['channel'];
  const [edge] = foldedEdges(graph);
  assert.equal(edge.id, 'r7');
  const node = graph.nodes.find(n => n.id === 'channel');
  edge.id = node.id;
  node.badges = [{ label: 'API', source: { ...node.source } }];
  const ref = { viewId: graph.meta.viewId, kind: 'node', id: node.id };
  const other = { ...ref, kind: 'edge' };
  const index = indexGraph(graph);
  assert.equal(index.find(ref), node);
  assert.equal(index.find(other), edge);
  assert.equal(index.anchorsOf(other)[0].source, edge.site);
  const anchors = index.anchorsOf(ref);
  assert.deepEqual(anchors.map(a => a.role), ['badge', 'source']);
  assert.equal(anchors[0].source, node.badges[0].source);
  anchors.pop();
  assert.equal(index.anchorsOf(ref).length, 2);
});

test('unanchored elements use the whole identity even with repeated ids and separators', () => {
  const first = { meta: { viewId: 'x' }, nodes: [{ id: 'a:node:b' }, { id: 'b' }] };
  const second = { meta: { viewId: 'x:node:a' }, nodes: [{ id: 'b' }] };
  const index = indexGraph({ diagrams: [first, second] });
  for (const graph of [first, second]) for (const node of graph.nodes) {
    const ref = { viewId: graph.meta.viewId, kind: 'node', id: node.id };
    assert.equal(index.find(ref), node);
    assert.deepEqual(index.anchorsOf(ref), []);
  }
  const missing = { viewId: 'x', kind: 'edge', id: 'b' };
  assert.equal(index.find(missing), undefined);
  assert.deepEqual(index.anchorsOf(missing), []);
});
