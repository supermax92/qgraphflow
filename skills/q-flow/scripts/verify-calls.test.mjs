import assert from 'node:assert/strict';
import test from 'node:test';
import { collection, paymentCalls as example, repoRoot, source } from '../../../tests/jeepay.mjs';
import { createSourceSnapshot } from './source-snapshot.mjs';
import { verifySourceEvidence } from './validate-graph.mjs';
import { verifyCalls } from './verify-calls.mjs';

const claim = { kind: 'java.call', caller: 'unifiedOrder', callerArity: 3, method: 'pay', arity: 3 };
const byId = (list, id) => list.find(item => item.id === id);

function evidence(graph) {
  const snapshot = createSourceSnapshot(repoRoot), trace = new Map();
  verifySourceEvidence(graph, repoRoot, { pendingDrift: 'show', snapshot, trace });
  return { snapshot, trace };
}

test('the unmodified nine views have 14 eligible edges, zero claims and no probe', () => {
  const graph = structuredClone(collection);
  graph.claimVerification = { counts: { matched: 14 } };
  const report = verifyCalls(graph, { ...evidence(graph), parseJava: assert.fail });
  assert.deepEqual(report, {
    schemaVersion: 1, gate: { status: 'report', reasons: [] },
    counts: { eligible: 14, declared: 0, undeclared: 14, assessed: 0, matched: 0, conflict: 0,
      unresolved: 0, stale: 0, skipped: 0 },
    items: []
  });
});

const owner = 'com.jeequan.jeepay.pay.ctrl.payorder.AbstractPayOrderController';
const target = 'com.jeequan.jeepay.pay.channel.IPaymentService';
const orders = 'com.jeequan.jeepay.service.impl.PayOrderService';
const repoFile = type => Object.keys(source.files).find(file => file.endsWith(type.replaceAll('.', '/') + '.java'));
const controller = repoFile(owner), api = repoFile(target), service = repoFile(orders);

// Supply the probe's facts, keeping the real graph, repository reads and trace.
function facts(records) {
  const method = { owner, method: 'unifiedOrder', arity: 3, varargs: false, line: 80, endLine: 231 };
  const call = { owner, caller: method.method, callerArity: 3, callerLine: 80, method: 'pay', arity: 3,
    receiver: 'paymentService', receiverType: target, declarationLine: 173, line: 205, endLine: 205 };
  const files = new Map([
    [controller, { types: [{ type: owner, line: 64, endLine: 405 }], gaps: [],
      methods: [{ ...method, arity: 2, line: 75, endLine: 77 }, method],
      calls: [{ ...call, method: 'save', arity: 1, receiver: 'payOrderService',
        receiverType: null, declarationLine: null, line: 201, endLine: 201 }, call] }],
    [api, { types: [{ type: target, line: 30, endLine: 48 }], gaps: [], calls: [],
      methods: [{ owner: target, method: 'pay', arity: 3, varargs: false, line: 46, endLine: 46 }] }],
    [service, { types: [{ type: orders, line: 49, endLine: 454 }], gaps: [], calls: [], methods: [] }]
  ]);
  return { javaVersion: 17, files: new Map(records.map(({ file }) => [file, files.get(file)])) };
}

test('shared Jeepay site is parsed once and adjudicated independently per view, in stable order', () => {
  for (const wrong of [false, true]) {
    const { graph, r7 } = example();
    if (wrong) r7.target = 'orders';
    graph.diagrams.reverse();
    const before = structuredClone(graph);
    const { snapshot, trace } = evidence(graph);
    let batches = 0;
    const report = verifyCalls(graph, { snapshot, trace, parseJava(records) {
      batches++;
      assert.deepEqual(records.map(r => r.file), (wrong ? [controller, api, service] : [controller, api]).sort());
      for (const record of records) assert.equal(record, snapshot.read(record.file));
      return facts(records);
    } });
    assert.equal(batches, 1);
    assert.deepEqual(report.items, [
      { viewId: 'jeepay-relations', edgeId: 'r7', status: wrong ? 'conflict' : 'matched',
        code: wrong ? 'RECEIVER_MISMATCH' : 'DECLARATION_MATCH' },
      { viewId: 'jeepay-sequence', edgeId: 'm4', status: 'matched', code: 'DECLARATION_MATCH' }
    ]);
    assert.deepEqual(report.counts, { eligible: 14, declared: 2, undeclared: 12, assessed: 2,
      matched: wrong ? 1 : 2, conflict: wrong ? 1 : 0, unresolved: 0, stale: 0, skipped: 0 });
    assert.deepEqual(graph, before);
  }
});

test('verbose provenance contains only the files used by this edge and their verified positions', () => {
  const { graph, r7 } = example();
  r7.target = 'orders';
  const report = verifyCalls(graph, { ...evidence(graph), parseJava: facts, verbose: true });
  const [bad, good] = report.items;
  assert.equal(report.javaVersion, 17);
  assert.equal(report.release, 17);
  assert.equal(bad.target.type, orders);
  assert.equal(bad.receiver.type, target);
  assert.equal(good.evidence, 'source');
  assert.deepEqual([good.source.lineStart, good.target.lineStart], [64, 30]);
  assert.deepEqual([good.sourceId, good.targetId, good.claim], ['abstract', 'channelapi', claim]);
  assert.deepEqual([good.caller.lineStart, good.receiver.lineStart, good.site.lineStart,
    good.call.lineStart, good.method.lineStart], [80, 173, 205, 205, 46]);
  assert.deepEqual(good.files, [api, controller].sort().map(file => ({ file, sha256: source.files[file], mode: '100644' })));
  assert.doesNotMatch(JSON.stringify(report), /paymentService\.pay\(/);
  assert.ok(!JSON.stringify(report).includes(repoRoot));
});

test('pending work outranks a missing probe and stays local to the view and its dependencies', () => {
  for (const [file, elements] of [[api, ['r7']], [controller, ['channel']], [api, ['abstract']], [api, []], [controller]]) {
    const { graph, a } = example();
    a.meta.sourceDrift = [{ file, elements }];
    const result = verifyCalls(graph, { ...evidence(graph), parseJava(records) {
      return { files: new Map(records.map(r => [r.file, { error: 'JDK_UNAVAILABLE' }])) };
    } });
    assert.deepEqual(result.items.map(i => [i.status, i.code]),
      [['stale', 'PENDING_DRIFT'], ['skipped', 'JDK_UNAVAILABLE']]);
    assert.equal(result.counts.assessed, 0);
  }
  const { a } = example();
  a.meta.sourceDrift = [{ file: api, elements: ['orders'] }, { file: service }];
  assert.equal(verifyCalls(a, { ...evidence(a), parseJava: facts }).items[0].status, 'matched');
});

test('an unnamed alarm on the canonical file applies to a checked alias', () => {
  const { a, r7 } = example();
  const snapshot = createSourceSnapshot(repoRoot), trace = new Map();
  a.meta.sourceDrift = [{ file: api }];
  const endpoint = byId(a.nodes, r7.target);
  endpoint.source = { ...endpoint.source, file: 'Alias.java' };
  const aliasSnapshot = { ...snapshot, read: file => snapshot.read(file === 'Alias.java' ? api : file) };
  verifySourceEvidence(a, repoRoot, { pendingDrift: 'show', snapshot: aliasSnapshot, trace });
  const [row] = verifyCalls(a, { snapshot: aliasSnapshot, trace, parseJava: assert.fail }).items;
  assert.equal(row.code, 'PENDING_DRIFT');
});

test('missing, non-Java and unapproved inputs never reach the parser', () => {
  const { a } = example();
  assert.equal(verifyCalls(a, { parseJava: assert.fail }).items[0].code, 'REPO_ROOT_MISSING');
  for (const edit of [
    ({ r7 }) => { delete r7.site; },
    ({ a }) => { delete byId(a.nodes, 'channel').source; },
    ({ a }) => { delete byId(a.nodes, 'abstract').source; },
    ({ r7 }) => { r7.site = { file: 'docker-compose.yml', lineStart: 1 }; }
  ]) {
    const input = example();
    edit(input);
    const [item] = verifyCalls(input.a, { ...evidence(input.a), parseJava: assert.fail }).items;
    assert.equal(item.status, 'unresolved');
    assert.equal(item.code, input.r7.site?.file === 'docker-compose.yml' ? 'ENDPOINT_UNBOUND' : 'MISSING_INPUT');
  }
  const { trace } = evidence(a);
  const edge = byId(a.edges, 'r7');
  for (const state of ['exempt', 'listed', 'skipped', 'invalid', undefined]) {
    trace.set(edge.site, state);
    const [item] = verifyCalls(a, { snapshot: { read: assert.fail }, trace, parseJava: assert.fail }).items;
    assert.equal(item.code, 'EVIDENCE_UNCHECKED');
  }
});

test('wrong site, arity, symbol and caller give different conflicts, preserving old symbol failures', () => {
  for (const [change, code] of [
    [e => { e.site.lineStart = e.site.lineEnd = 201; }, 'CALL_MISMATCH'],
    [e => { e.claim.callerArity = 2; }, 'CALLER_MISMATCH'],
    [e => { e.source = 'orders'; }, 'CALLER_MISMATCH'],
    [e => { e.claim.arity = 2; }, 'CALL_MISMATCH'],
    [e => { e.site.symbol = 'PayOrderService.pay'; }, 'SYMBOL_MISMATCH'],
    [e => { e.target = 'orders'; e.site.symbol = 'PayOrderService.pay'; }, 'RECEIVER_MISMATCH']
  ]) {
    const { a, r7 } = example();
    change(r7);
    const [row] = verifyCalls(a, { ...evidence(a), parseJava: facts }).items;
    assert.deepEqual([row.status, row.code], ['conflict', code]);
  }
  for (const symbol of ['pay', 'IPaymentService.pay', target + '.pay', 'IPaymentService::pay']) {
    const { a, r7 } = example();
    r7.site.symbol = symbol;
    const [row] = verifyCalls(a, { ...evidence(a), parseJava: facts }).items;
    assert.equal(row.code, symbol.includes('::') ? 'SYMBOL_UNBOUND' : 'DECLARATION_MATCH');
  }
  const { a, r7 } = example();
  r7.site.symbol = 'IPaymentService.someMissingMethod';
  assert.throws(() => evidence(a), /Invalid source evidence/);
});

test('ambiguous or incomplete evidence cannot produce a match or a conflict', () => {
  const { a } = example();
  const checked = evidence(a);
  for (const [edit, code] of [
    [(c, t) => { t.types[0].line++; }, 'ENDPOINT_UNBOUND'],
    [(c, t) => c.types.push(t.types[0]), 'ENDPOINT_UNBOUND'],
    [c => c.types.push({ ...c.types[0], type: 'AnotherType' }), 'ENDPOINT_UNBOUND'],
    [c => c.gaps.push({ line: 204, endLine: 205 }), 'INCOMPLETE_SITE'],
    [c => c.calls.push({ line: 205, endLine: 206, method: 'outer' }), 'INCOMPLETE_SITE'],
    [c => { delete c.calls[1].endLine; }, 'INCOMPLETE_SITE'],
    [c => c.calls.pop(), 'NO_CALL_IN_PROBE'],
    [c => c.calls.push({ ...c.calls[1], receiverType: orders }), 'AMBIGUOUS_CALL'],
    [c => { c.calls[0].line = c.calls[0].endLine = 205; c.calls[1].arity = 2; }, 'AMBIGUOUS_CALL'],
    [c => c.methods.push({ ...c.methods[1], line: 280 }), 'CALLER_UNBOUND'],
    [c => { c.calls[1].receiverType = null; }, 'RECEIVER_UNBOUND'],
    [(c, t) => t.methods.pop(), 'METHOD_UNBOUND'],
    [(c, t) => t.methods.push({ ...t.methods[0], line: 49 }), 'METHOD_UNBOUND'],
    [(c, t) => { t.methods[0].varargs = true; }, 'METHOD_UNBOUND'],
    [(c, t) => t.methods.push({ ...t.methods[0], arity: 2, varargs: true }), 'METHOD_UNBOUND']
  ]) {
    const [row] = verifyCalls(a, { ...checked, parseJava(records) {
      const result = facts(records);
      edit(result.files.get(controller), result.files.get(api));
      return result;
    } }).items;
    assert.deepEqual([row.status, row.code], ['unresolved', code], String(edit));
  }
});

test('only a complete multiline call matches and aliases share one snapshot entry', () => {
  const { a, r7 } = example();
  r7.site.file = './' + controller;
  r7.site.lineEnd = 207;
  const row = () => verifyCalls(a, { ...evidence(a), parseJava(records) {
    assert.deepEqual(records.map(r => r.file), [api, controller].sort());
    const result = facts(records), calls = result.files.get(controller).calls;
    calls[1].endLine = 207;
    calls.push({ method: 'build', arity: 0, line: 206, endLine: 206 });
    return result;
  } }).items[0];
  assert.equal(row().code, 'DECLARATION_MATCH');
  r7.site.lineStart = r7.site.lineEnd = 206;
  assert.equal(row().code, 'INCOMPLETE_SITE');
});

test('file errors affect dependent claims only, preserving coverage and edge order', () => {
  const { a, r7 } = example();
  a.edges.push({ ...structuredClone(r7), id: 'a1', evidence: 'test' });
  r7.target = 'orders';
  const checked = evidence(a);
  for (const error of ['PARSE_ERROR', 'PROBE_TIMEOUT', 'PROBE_LIMIT', 'PROBE_FAILED']) {
    const result = verifyCalls(a, { ...checked, parseJava(records) {
      const probe = facts(records);
      probe.files.set(service, { error });
      return probe;
    } });
    assert.deepEqual(result.items.map(i => [i.edgeId, i.status, i.code]), [
      ['a1', 'matched', 'DECLARATION_MATCH'], ['r7', error === 'PARSE_ERROR' ? 'unresolved' : 'skipped', error]
    ]);
    assert.equal(result.counts.assessed, 1);
    assert.equal(result.counts.declared, 2);
    assert.equal(result.counts.unresolved + result.counts.skipped, 1);
  }
});
