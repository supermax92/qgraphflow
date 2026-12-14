import assert from 'node:assert/strict';
import test from 'node:test';
import { collection, jeepay } from '../../../tests/jeepay.mjs';
import { supportsJavaCall, validateGraphInput } from '../assets/viewer/src/graph-validation.js';

const claim = { kind: 'java.call', caller: 'unifiedOrder', callerArity: 3, method: 'pay', arity: 3 };
const validate = graph => validateGraphInput(graph, { inputOnly: true });

test('Java call eligibility is independent of claims, anchors and layout', () => {
  assert.deepEqual(validate(collection), []);
  const eligible = collection.diagrams.flatMap(graph => graph.edges.filter(edge => supportsJavaCall(graph, edge)));
  assert.equal(eligible.length, 14);
  for (const [view, id] of [['relations', 'r7'], ['sequence', 'm4']]) {
    const graph = jeepay(view), edge = graph.edges.find(item => item.id === id);
    if (view === 'relations') delete graph.meta.diagramType;
    delete edge.site;
    delete graph.nodes.find(node => node.id === edge.target).source;
    edge.claim = { ...claim, caller: '$创建2', method: '_支付', callerArity: 0, arity: Number.MAX_SAFE_INTEGER };
    for (const evidence of ['source', 'code', 'test']) {
      edge.evidence = evidence;
      assert.equal(supportsJavaCall(graph, edge), true);
      assert.deepEqual(validate(graph), []);
    }
    edge.site = { file: 'Bad.java', lineStart: 0 };
    assert.match(validate(graph).join('\n'), /site\.lineStart/);
  }
});

test('claims require an architecture call or sequence sync backed by source, code or test', () => {
  for (const [view, id, evidence] of [
    ['flowchart', 'f9'], ['sequence', 'm5'], ['sequence', 'm8'], ['relations', 'r6'],
    ['relations', 'r7', 'config'], ['sequence', 'm4', 'schema'], ['relations', 'r7', 'inference']
  ]) {
    const graph = jeepay(view), index = graph.edges.findIndex(edge => edge.id === id), edge = graph.edges[index];
    if (evidence) edge.evidence = evidence;
    assert.equal(supportsJavaCall(graph, edge), false);
    edge.claim = claim;
    assert.ok(validate(graph).some(message => message.startsWith(`edges[${index}].claim`)), id);
  }
});

test('invalid claims identify the view, edge and offending field', () => {
  const input = { diagrams: [jeepay('sequence'), jeepay('relations')] };
  const edges = input.diagrams[1].edges, index = edges.findIndex(edge => edge.id === 'r7');
  const rejects = (value, field = '') => {
    edges[index].claim = value;
    const path = `diagrams[1].edges[${index}].claim${field && '.' + field}`;
    assert.ok(validate(input).some(message => message.startsWith(path + ' ')), path);
  };
  for (const value of [null, undefined, [], 'java.call', Object.create(claim)]) rejects(value);
  for (const field of Object.keys(claim)) {
    const missing = { ...claim };
    delete missing[field];
    rejects(missing, field);
  }
  for (const field of ['status', 'targetType', 'target', 'extra']) rejects({ ...claim, [field]: 'matched' }, field);
  rejects({ ...claim, kind: 'java.invoke' }, 'kind');
  for (const field of ['callerArity', 'arity']) {
    for (const value of [-1, 1.5, 2 ** 53, '3', null]) rejects({ ...claim, [field]: value }, field);
  }
  for (const field of ['caller', 'method']) {
    for (const value of [null, 5, '', ' pay', 'pay ', 'pay()', 'a.pay', '1pay', '_', 'int', 'const', 'true', 'false', 'null']) {
      rejects({ ...claim, [field]: value }, field);
    }
  }
});
