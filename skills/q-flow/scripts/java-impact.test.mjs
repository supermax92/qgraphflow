import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { historical, controller, repository } from '../../../tests/impact-fixture.mjs';
import { source } from '../../../tests/jeepay.mjs';
import { collectComparison } from './revision-diff.mjs';
import { enrichJava } from './java-impact.mjs';

const auth = Object.keys(source.files).find(p => p.endsWith('/ApiController.java'));
const available = (t, result) => {
  if (process.env.QGF_TEST_REQUIRE_JDK !== '1' && result.gaps.some(g=>g.code === 'JDK_UNAVAILABLE')) {
    t.skip('Requires a full JDK 17+ on PATH');
    return false;
  }
  assert.ok(result.java.javaVersion >= 17, JSON.stringify(result.gaps));
  return true;
};

test('a new try guard is separate from unchanged checks, handlers and the original direct hits', t => {
  const options = historical(t);
  const context = collectComparison(options), facts = structuredClone(context.facts);
  fs.writeFileSync(path.join(options.repoRoot,controller),'class Dirty {}');
  const result = enrichJava(context, {files:[auth,controller,auth]});
  if (!available(t,result)) return;
  const {java,evidence} = result;
  assert.deepEqual(context.facts,facts);
  assert.equal(java.status,'complete');
  assert.equal(java.files.length,2);
  assert.equal(java.guards.length,1);
  const [g] = java.guards;
  assert.deepEqual([g.line,g.endLine,g.throwLine,g.exception,g.method,g.arity],[137,139,138,'BizException','unifiedOrder',3]);
  assert.equal(g.downstreamCount,35);
  assert.deepEqual(g.downstream.filter(c=>['save','pay'].includes(c.method)).map(c=>c.line),[148,201,205]);
  assert.deepEqual(g.handlers.map(c=>[c.line,c.returnLine]),[[212,213],[215,224],[227,229]]);
  assert.ok(java.counterexamples.some(c=>c.path===auth && c.line===85 && c.unchangedFile));
  assert.ok(facts.evidence.some(e=>e.id===g.changeEvidenceId && e.start===137));
  const ids = new Set(evidence.map(e=>e.id));
  assert.equal(ids.size,evidence.length);
  for (const item of [g,...g.downstream,...g.handlers,...java.counterexamples]) assert.ok(ids.has(item.evidenceId));
  for (const item of evidence) {
    assert.equal(item.commit,facts.revisions.head);
    assert.equal(context.snapshots.head.read(item.path).blob,item.blob);
  }
  assert.doesNotMatch(JSON.stringify(result), /商户应用状态不可用|CS\.YES|conditionHash|\/Users\//);
});

function example(t) {
  const {dir,put,commit} = repository(t);
  const before = 'package api; public class Payment {\n  void run(int n) {\n    try {\n' +
    '      save();\n    } catch (Exception e) { fail(); }\n  }\n}\n';
  put('Payment.java',before);
  put('Entry.java',[
    'package other; import api.Payment;',
    'class Entry extends Payment { void start(){',
    '  this.run(1);',
    '  super.run(2);',
    '  run(1,2);',
    '  other().run(3);',
    '} }',
    'class Different { void start(){ this.run(1); } }',
    'class Override extends Payment { void run(int n){} void start(){ this.run(1); } }'
  ].join('\n'));
  const base = commit();
  put('Payment.java',before.replace('      save();','      if(n<0) throw new IllegalStateException();\n      save();'));
  return collectComparison({repoRoot:dir,base,head:commit()});
}

test('only compatible caller candidates from the selected head files are linked to the guard', t => {
  const context = example(t);
  const result = enrichJava(context, {files:['Entry.java']});
  if (!available(t,result)) return;
  const {java} = result;
  assert.equal(java.requested,2);
  assert.equal(java.guards.length,1);
  assert.deepEqual(java.entries.map(e=>[e.path,e.line,e.receiver]),[['Entry.java',3,'this'],['Entry.java',4,'super']]);
  assert.ok(java.entries.every(e=>e.kind==='possible-caller' && e.guardEvidenceId===java.guards[0].evidenceId));
  assert.deepEqual(java.guards[0].downstream.map(e=>e.method),['save']);
});

test('scope, parser failures and missing Java never promote a change or modify direct results', t => {
  const context = example(t);
  const facts = structuredClone(context.facts);
  const none = enrichJava(context,{files:['Entry.java'],maxFiles:0,parseJava:assert.fail});
  assert.equal(none.java.status,'skipped');
  assert.ok(none.gaps.some(g=>g.code==='JAVA_FILE_LIMIT'));
  const limited = enrichJava(context,{maxBytes:2,parseJava:assert.fail});
  assert.ok(limited.gaps.some(g=>g.code==='JAVA_BYTE_LIMIT'));
  const unavailable = enrichJava(context,{files:['missing.java','Entry.java'],parseJava(batch,options) {
    assert.equal(options.impact,true);
    assert.equal(batch.length,3);
    return {javaVersion:null,files:new Map(batch.map(r=>[r.file,{error:'JDK_UNAVAILABLE'}]))};
  }});
  assert.equal(unavailable.java.status,'skipped');
  assert.ok(unavailable.gaps.some(g=>g.code==='JDK_UNAVAILABLE'));
  assert.ok(unavailable.gaps.some(g=>g.path==='missing.java'));
  assert.deepEqual(unavailable.evidence,[]);
  assert.deepEqual(context.facts,facts);
  assert.throws(()=>enrichJava(context,{files:['../escape.java']}));
  assert.throws(()=>enrichJava(context,{files:['not.txt']}));
});

test('partial or ambiguous guards remain unknown, and limits report truncation', t => {
  const {dir,put,commit} = repository(t);
  const java = (param,guard) => [
    'class A {',
    ' void f(' + param + ') {',
    '  try {',...guard,'    save();','  } catch (Exception e) {}',' }','}'
  ].join('\n');
  const guard = ['   if (a < 0) {','     throw new Error();','   }'];
  put('existing.java',java('int a',guard));
  put('partial.java',java('int a',guard));
  put('signature.java',java('int a',[]));
  put('overload.java',java('int a',[]).replace('class A {','class A { void f(double b) {}'));
  const base = commit();
  put('existing.java',java('int a',guard.map(s=>s.replace('a < 0','a<0'))));
  put('partial.java',java('int a',guard.map(s=>s.replace('a < 0','a > 0'))));
  put('signature.java',java('long a',guard));
  put('overload.java',java('int a',guard).replace('class A {','class A { void f(double b) {}'));
  const context = collectComparison({repoRoot:dir,base,head:commit()});
  const result = enrichJava(context);
  if (!available(t,result)) return;
  assert.equal(result.java.status,'partial');
  assert.deepEqual(result.java.guards,[]);
  assert.deepEqual(result.gaps.map(g=>[g.path,g.code]),[
    ['overload.java','JAVA_METHOD_UNBOUND'],['partial.java','JAVA_PARTIAL_GUARD'],['signature.java','JAVA_METHOD_UNBOUND']
  ]);
  const limited = enrichJava(example(t),{maxEvidence:2});
  assert.equal(limited.evidence.length,2);
  assert.ok(limited.gaps.some(g=>g.code==='JAVA_EVIDENCE_LIMIT'));
});

test('matching Git blobs cannot promote stale anchors or hide an off-graph caller', t => {
  const context = example(t);
  const file = 'Payment.java', entry = 'Entry.java';
  const sourceFiles = Object.fromEntries([file,entry].map(name=>[name,context.snapshots.head.read(name).blob]));
  const save = {file,lineStart:5,symbol:'save'};
  context.views.set(JSON.stringify(['head','graph.json','test']), {
    meta:{viewId:'test',sourceFiles,sourceDrift:[{file,elements:['pending']}]},
    nodes:[
      {id:'valid',source:save},
      {id:'pending',source:save},
      {id:'unbound',source:{...save,symbol:'missing'}},
      {id:'outside',source:{...save,lineEnd:500}}
    ],
    edges:[]
  });
  context.views.set(JSON.stringify(['head','graph.json','callers']), {
    meta:{viewId:'callers',sourceFiles},
    nodes:[{id:'false-caller',source:{file:entry,lineStart:3,symbol:'missing'}}],
    edges:[]
  });
  const result = enrichJava(context,{files:[entry]});
  if (!available(t,result)) return;
  assert.equal(result.java.guards[0].downstream[0].graphReferences,1);
  assert.deepEqual(result.java.entries.map(e=>e.line),[3,4]);
});
