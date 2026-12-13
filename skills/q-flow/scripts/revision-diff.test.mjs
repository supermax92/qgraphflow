import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { compareSources } from './revision-diff.mjs';
import { controller, graphPath, historical, repository } from '../../../tests/impact-fixture.mjs';

const demo = () => ({
  meta: { title: 'A', sourceRef: 'test', viewId: 'a' },
  nodes: [{ id: 'n', kind: 'component', label: 'Name', source: { file: 'f', lineStart: 1, kind: 'source' } }],
  edges: []
});
test('one real insertion hits three new-side elements, without inferring an old diagram', t => {
  const opts = historical(t);
  const facts = compareSources(opts);
  assert.deepEqual(facts.direct.map(d => d.id).sort(), ['appok','f5','f7']);
  assert.ok(facts.direct.every(d => d.side === 'head' && d.binding === 'exact'));
  assert.equal(facts.coverage.hunks.direct, 1);
  assert.equal(facts.coverage.status, 'partial');
  assert.ok(facts.gaps.some(g => g.code === 'GRAPH_MISSING' && g.side === 'left'));
  assert.ok(!JSON.stringify(facts).includes('BizException'));
  fs.writeFileSync(path.join(opts.repoRoot, controller), 'dirty');
  fs.writeFileSync(path.join(opts.repoRoot, graphPath), '{}');
  assert.deepEqual(compareSources(opts), facts);
});

test('an unrefreshed graph cannot prove new content, untouched spans can move', t => {
  const { dir, put, stamp, commit } = repository(t);
  const graph = demo();
  graph.nodes.push({ id: 'other', label: 'Other', kind: 'component', source: { file: 'f', lineStart: 2, lineEnd: 3 } });
  put('f', 'a\nb\nc\nd\n');
  stamp(graph);
  const base = commit();
  put('f', 'before\na\nb\ninside\nc\nd\n');
  const opts = { repoRoot: dir, base, head: commit(), graphs: [graphPath] };
  const facts = compareSources(opts);
  assert.deepEqual(facts.direct, []);
  assert.deepEqual(facts.moved.map(d => [d.id,d.lineStart]), [['n',2]]);
  assert.equal(facts.coverage.hunks.unmapped, 2);
  assert.ok(facts.gaps.some(g => g.code === 'ANCHOR_UNVERIFIED'));
  put('f', 'changed\nb\nc\nelse\n');
  const mixed = compareSources({...opts, head: commit()});
  assert.deepEqual(mixed.direct.map(d => d.side), ['left']);
  assert.equal(mixed.coverage.hunks.unmapped, 1);
});

test('file-level and malformed input gaps do not hide deletion or turn it into a head hit', t => {
  const { dir, put, commit, stamp } = repository(t);
  put('f', 'a\n');
  stamp(demo());
  const base = commit();
  fs.unlinkSync(path.join(dir,'f'));
  put('data', Buffer.from([0,1,2]));
  put('big','x'.repeat(5000));
  put(graphPath, '{');
  const opts = { repoRoot:dir, base, head:commit(), graphs:[graphPath], maxFileBytes:2048 };
  const result = compareSources(opts);
  assert.deepEqual(result.direct.map(d => d.side), ['left']);
  assert.equal(result.coverage.files.unsupported, 1);
  assert.equal(result.coverage.files.limited, 1);
  assert.ok(result.gaps.some(g=>g.code==='GRAPH_INVALID'));
  assert.throws(()=>compareSources({...opts,graphs:['../escape']}));
  assert.equal(compareSources({...opts,graphs:[]}).coverage.status,'partial');
});

test('do not trust sourceRef, stale anchors or duplicate views, even on an exact line', t => {
  const { dir, put, commit, stamp } = repository(t);
  const base = commit();
  const graph = demo();
  put('f', 'new');
  stamp(graph);
  const run = g => {
    put(graphPath, JSON.stringify(g));
    return compareSources({ repoRoot:dir,base,head:commit(),graphs:[graphPath] });
  };
  assert.equal(run(graph).direct.length, 1);
  assert.equal(run({diagrams:[graph,graph]}).direct.length, 0);
  graph.meta.sourceDrift = [{file:'f',elements:['n']}];
  assert.equal(run(graph).direct.length, 0);
  delete graph.meta.sourceDrift;
  delete graph.meta.sourceFiles;
  assert.equal(run(graph).direct.length, 0);
});

test('refreshed fingerprints cannot validate a vanished symbol or a pending edge endpoint', t => {
  const {dir,put,stamp,commit} = repository(t);
  const graph = demo();
  graph.nodes.push({id:'m',label:'End',kind:'component'});
  graph.edges.push({id:'e',source:'n',target:'m',kind:'call',evidence:'source',label:'Pay',
    site:{file:'f',lineStart:2,symbol:'p.pay'}});
  put('f','class Order\np.pay();\n');
  stamp(graph);
  const base=commit();
  put('f','class Order\np.refund();\n');
  stamp(graph);
  const run = () => compareSources({repoRoot:dir,base,head:commit(),graphs:[graphPath]});
  const facts = run();
  assert.deepEqual(facts.direct.map(d=>[d.side,d.id]),[['left','e']]);
  assert.equal(facts.coverage.status,'partial');
  assert.ok(facts.gaps.some(g=>g.code==='ANCHOR_SYMBOL_MISMATCH' && g.side==='head'));
  graph.edges[0].site.symbol='p.refund';
  graph.meta.sourceDrift = [{file:'f',elements:['n']}];
  stamp(graph);
  assert.ok(run().gaps.some(g=>g.code==='PENDING_DRIFT' && g.id==='e'));
});
