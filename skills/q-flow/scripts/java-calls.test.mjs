import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { jeepay, repoRoot } from '../../../tests/jeepay.mjs';
import { createSourceSnapshot } from './source-snapshot.mjs';
import { parseJava } from './java-calls.mjs';
import { verifyCalls } from './verify-calls.mjs';

const input = [{ file: 'a/同名.java', text: 'class A {}' }, { file: 'b/同名.java', text: 'class B {}' }];
const header = { v: 1, kind: 'start', javaVersion: 17 };
const end = id => ({ v: 1, kind: 'end', id, count: 0 });
const output = (...rows) => ({ status: 0, stdout: rows.map(row => JSON.stringify(row) + '\n').join('') });

test('one isolated process receives only numbered snapshot text, even for duplicate basenames', () => {
  let count = 0, cwd;
  function spawn(command, args, options) {
    count++;
    cwd = options.cwd;
    assert.equal(command, 'java');
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 20000);
    assert.equal(options.maxBuffer, 4 * 1024 * 1024);
    assert.deepEqual(fs.readdirSync(cwd), []);
    assert.ok(path.isAbsolute(args.at(-1)));
    assert.equal(args.at(-1), path.join(import.meta.dirname, 'CallProbe.java'));
    assert.equal(args[args.indexOf('--class-path') + 1], cwd);
    assert.equal(args[args.indexOf('--source') + 1], '17');
    for (const name of ['CLASSPATH', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS']) {
      assert.equal(options.env[name], undefined);
    }
    assert.equal(options.input, input.map(({ text }, i) => i + '\t' + Buffer.from(text).toString('base64') + '\n').join(''));
    return output(header, end(0), end(1));
  }
  assert.equal(parseJava([], { spawn }).files.size, 0);
  assert.equal(count, 0);
  const result = parseJava(input, { spawn });
  assert.equal(count, 1);
  assert.equal(fs.existsSync(cwd), false);
  assert.equal(result.javaVersion, 17);
  assert.deepEqual([...result.files.keys()], input.map(item => item.file));
});

test('probe availability, timeout and limits preserve reasons without accepting partial batches', () => {
  for (const [failure, code] of [
    [{ error: { code: 'ENOENT' } }, 'JDK_UNAVAILABLE'],
    [{ status: 1, stderr: 'error: source-file mode is not supported by this runtime' }, 'JDK_UNAVAILABLE'],
    [{ status: 1, stderr: 'java.lang.NoClassDefFoundError: com/sun/source/util/TreePathScanner' }, 'JDK_UNAVAILABLE'],
    [{ status: 1, stderr: 'Unrecognized option: --source' }, 'JDK_UNAVAILABLE'],
    [{ status: 1, stderr: 'Unrecognized option: --class-path' }, 'JDK_UNAVAILABLE'],
    [{ error: { code: 'ETIMEDOUT' } }, 'PROBE_TIMEOUT'],
    [{ error: { code: 'ENOBUFS' } }, 'PROBE_LIMIT'],
    [{ status: 1, stderr: 'other error' }, 'PROBE_FAILED']
  ]) {
    const result = parseJava(input, { spawn: () => ({ ...output(header, end(0), end(1)), ...failure }) });
    for (const file of result.files.values()) assert.equal(file.error, code);
  }
  const spawn = () => assert.fail('should not start java');
  for (const limit of [{ maxFiles: 1 }, { maxFileBytes: 2 }, { maxBatchBytes: 12 }]) {
    for (const file of parseJava(input, { spawn, ...limit }).files.values()) assert.equal(file.error, 'PROBE_LIMIT');
  }
  const result = parseJava([{ file: 'big.java', text: '汉'.repeat(5) }, input[1]], {
    maxFileBytes: 11, spawn: () => output(header, end(0))
  });
  assert.equal(result.files.get('big.java').error, 'PROBE_LIMIT');
  assert.equal(result.files.get(input[1].file).error, undefined);
  assert.throws(() => parseJava(input, { spawn: () => { throw Error('bug'); } }), /bug/);
});

test('bad protocol invalidates the whole batch including previously completed records', () => {
  const gap = { v: 1, kind: 'gap', id: 1, line: 1, endLine: 1, column: 1, endColumn: 2 };
  for (const malformed of [
    { status: 0, stdout: 'bad JSON\n' }, output(header, end(0)), output(header, end(0), end(2)),
    output(header, end(0), end(1), end(1)), output(header, end(0), { ...end(1), count: 2 }),
    output({ ...header, v: 2 }, end(0), end(1)), output(header, end(0), { ...end(1), v: 2 }),
    ...[{ extra: 'unexpected' }, { kind: 'unknown' }, { line: 0 }, { endLine: 2 }, { endColumn: 999 },
      { column: 3 }, { id: 0 }].map(wrong => output(header, end(0), { ...gap, ...wrong }, { ...end(1), count: 1 }))
  ]) {
    for (const result of parseJava(input, { spawn: () => malformed }).files.values()) {
      assert.equal(result.error, 'PROBE_FAILED');
      assert.deepEqual(result.gaps, []);
    }
  }
});

function available(t, result) {
  if (process.env.QGF_TEST_REQUIRE_JDK !== '1' && [...result.files.values()].every(f => f.error === 'JDK_UNAVAILABLE')) {
    t.skip('Requires a full JDK 17+ on PATH');
    return false;
  }
  assert.ok(result.javaVersion >= 17, [...result.files.values()].map(f => f.error).join());
  return true;
}

test('Jeepay captures the three-parameter caller, local declaration, call and direct interface method', t => {
  if (!fs.existsSync(repoRoot) && process.env.QGF_TEST_REQUIRE_JDK !== '1') return t.skip('Requires Jeepay sources');
  const snapshot = createSourceSnapshot(repoRoot);
  const graph = jeepay('relations');
  const records = ['abstract', 'channel'].map(id => snapshot.read(graph.nodes.find(node => node.id === id).source.file));
  const result = parseJava(records);
  if (!available(t, result)) return;
  const [source, target] = records.map(record => result.files.get(record.file));
  assert.equal(source.types[0].line, 64);
  assert.equal(target.types[0].line, 30);
  const call = source.calls.find(call => call.line === 205);
  assert.deepEqual([call.caller, call.callerArity, call.callerLine, call.method, call.arity, call.endLine],
    ['unifiedOrder', 3, 80, 'pay', 3, 205]);
  assert.deepEqual([call.receiver, call.declarationLine, call.receiverType],
    ['paymentService', 173, target.types[0].type]);
  assert.ok(source.types[0].imports.includes(call.receiverType));
  assert.equal(target.methods.find(m => m.method === 'pay' && m.arity === 3 && !m.varargs).line, 46);
});

test('parse only, preserving exact spans, skipped subtrees, overloads and syntax errors per file', t => {
  const files = {
    'a/Same.java': [
      'package app; import pay.Service;',
      '@Deprecated',
      'public class /* Same */',
      'Same {',
      '  void make() {',
      '    Service p = null;',
      '\tp.pay(',
      '      build()',
      '    ); // p.other();',
      '    p.pay(1); p.pay(2);',
      '    run(() -> p.pay(0));',
      '    new Object() { void f() { p.pay(1); } };',
      '    class Local { void g() { p.pay(1); } }',
      '  }',
      '}'
    ].join('\r\n'),
    'b/Same.java': 'package pay; interface Service { void pay(int i); void pay(String s); void pay(int... args); }',
    'c/Same.java': 'package pay; interface Child extends Service {}',
    'd/Same.java': 'package pay; interface Child extends Service {}',
    'bad/Same.java': 'package pay; class Bad { void b() { foo(); boom( } }',
    'main.java': 'class Main { static { System.exit(1); } public static void main(String[] args){ System.exit(2); } void ￥() {} }',
    'e/Same.java': 'package pay; interface Service { void pay(int i); }',
    'f/Same.java': 'package pay; record Other() {} interface Service { void pay(int i); }'
  };
  const result = parseJava(Object.entries(files).map(([file, text]) => ({ file, text })));
  if (!available(t, result)) return;
  const [a, b, c, d, bad, main] = result.files.values();
  assert.equal(a.types[0].line, 4);
  assert.deepEqual(a.calls.map(call => [call.method, call.line, call.endLine]),
    [['pay', 7, 9], ['build', 8, 8], ['pay', 10, 10], ['pay', 10, 10], ['run', 11, 11]]);
  assert.deepEqual([a.calls[0].column, a.calls[0].endColumn, a.calls[0].receiverType], [2, 5, 'pay.Service']);
  assert.deepEqual(a.gaps.map(gap => gap.line), [11, 12, 13]);
  assert.deepEqual(b.methods.map(m => [m.arity, m.varargs]), [[1, false], [1, false], [1, true]]);
  assert.equal(c.methods.length, 0);
  assert.deepEqual(c, d);
  assert.notEqual(c, d);
  assert.equal(bad.error, 'PARSE_ERROR');
  assert.deepEqual(bad.calls, []);
  assert.deepEqual(bad.types, []);
  assert.equal(main.calls[0].method, 'exit');
  assert.equal(main.methods.at(-1).method, '￥');

  // Feed real syntax facts into per-edge adjudication without launching a second JVM.
  const decision = (lineStart, lineEnd = lineStart, target = 'e/Same.java', typeLine = 4) => {
    const source = { file: 'a/Same.java', lineStart: typeLine };
    const destination = { file: target, lineStart: 1 };
    const site = { file: source.file, lineStart, lineEnd };
    const claim = { kind: 'java.call', caller: 'make', callerArity: 0, method: 'pay', arity: 1 };
    const graph = {
      nodes: [{ id: 'a', source }, { id: 'b', source: destination }],
      edges: [{ id: 'ab', source: 'a', target: 'b', evidence: 'code', kind: 'call', site, claim }]
    };
    return verifyCalls(graph, {
      snapshot: { read: file => ({ file }) }, trace: new Map([source, site, destination].map(a => [a, 'checked'])),
      parseJava: records => ({ files: new Map(records.map(r => [r.file, result.files.get(r.file)])) })
    }).items[0].code;
  };
  assert.equal(decision(7, 9), 'DECLARATION_MATCH');
  assert.equal(decision(7, 9, 'b/Same.java'), 'METHOD_UNBOUND');
  assert.equal(decision(7, 9, 'bad/Same.java'), 'PARSE_ERROR');
  assert.equal(decision(7, 9, 'e/Same.java', 2), 'ENDPOINT_UNBOUND');
  assert.equal(decision(7, 9, 'f/Same.java'), 'ENDPOINT_UNBOUND');
  assert.equal(decision(10), 'AMBIGUOUS_CALL');
  for (const line of [7, 8, 9, 11, 12, 13]) assert.equal(decision(line), 'INCOMPLETE_SITE');
});

test('only same-block locals with unambiguous written types can bind the receiver', t => {
  const cases = {
    explicit: 'class A { void m(){ Service p = null; p.pay(); } }',
    qualified: 'class A { void m(){ pay.Service p = null; p.pay(); } }',
    chain: 'class A { void m(){ get().pay(); } }',
    field: 'class A { Service p; void m(){ p.pay(); } }',
    parameter: 'class A { void m(Service p){ p.pay(); } }',
    inferred: 'class A { void m(){ var p = get(); p.pay(); } }',
    outer: 'class A { void m(){ Service p = null; { p.pay(); } } }',
    later: 'class A { void m(){ p.pay(); Service p = null; } }',
    star: 'import pay.*; class A { void m(){ Service p = null; p.pay(); } }',
    qualifiedStar: 'import other.*; class A { void m(){ pay.Service p = null; p.pay(); } }',
    ambiguous: 'import alt.Service; class A { void m(){ Service p = null; p.pay(); } }',
    staticImport: 'import static alt.Outer.Service; class A { void m(){ Service p = null; p.pay(); } }',
    generic: 'class A<Service> { void m(){ Service p = null; p.pay(); } }',
    methodType: 'class A { <Service> void m(){ Service p = null; p.pay(); } }',
    nestedType: 'class A { void m(){ Outer<T>.Service p = null; p.pay(); } }',
    inner: 'class A { void m(){ Service p = null; p.pay(); } class Service {} }',
    inherited: 'class A extends Base { void m(){ Service p = null; p.pay(); } } class Base { class Service {} }',
    inheritedPrefix: 'class A implements Face { void m(){ pay.Service p = null; p.pay(); } } interface Face { class pay {} }',
    local: 'class A { void m(){ class Service {} Service p = null; p.pay(); } }',
    hiddenPackage: 'class A<pay> { void m(){ pay.Service p = null; p.pay(); } }'
  };
  const result = parseJava(Object.entries(cases).map(([name, body]) => ({
    file: name + '.java', text: (name === 'star' ? '' : 'import pay.Service; ') + body
  })));
  if (!available(t, result)) return;
  for (const [name, file] of result.files) {
    assert.equal(file.error, undefined, name);
    const call = file.calls.find(c => c.method === 'pay');
    const expected = ['explicit.java', 'qualified.java'].includes(name) ? 'pay.Service' : null;
    assert.equal(call.receiverType, expected, name);
  }
});

test('impact records are opt-in and scoped to direct throws, without source snippets or handler calls', t => {
  const input = [{file:'Test.java', text:[
    'import api.Base;',
    'class Test extends Base {',
    '  void run(int n) {',
    '    if (n < 0) throw new Error();',
    '    try {',
    '      if (n < 0) { throw new Error("private value"); }',
    '      if (n > 1) throw new Error(); else other();',
    '      if (n > 2) { log(); throw new Error(); }',
    '      this.normal();',
    '      Runnable r = () -> lambda();',
    '      class Local { void m() { nested(); } }',
    '    } catch (Error e) { report(); return; }',
    '      finally { cleanup(); }',
    '    tail();',
    '  }',
    '}'
  ].join('\n')}];
  const original = parseJava(input);
  if (!available(t,original)) return;
  const plain = original.files.get('Test.java');
  assert.ok(!Object.hasOwn(plain,'guards'));
  assert.ok(plain.calls.some(c => c.method === 'cleanup'));
  const enhanced = parseJava(input,{impact:true});
  const facts = enhanced.files.get('Test.java');
  assert.deepEqual(facts.guards.map(g=>[g.scope,g.line,g.throwLine]),[['method',4,4],['try',6,6]]);
  assert.equal(facts.guards[0].conditionHash,facts.guards[1].conditionHash);
  assert.equal(facts.guards[1].exception,'Error');
  assert.deepEqual(facts.guards[1].handlers,[[12,12,12]]);
  assert.equal(facts.types[0].parent,'api.Base');
  assert.match(facts.methods[0].signature,/^[a-f0-9]{64}$/);
  assert.deepEqual(facts.calls.map(c=>c.method),['other','log','normal','tail']);
  assert.equal(facts.calls[2].implicit,false);
  assert.equal(facts.calls[3].implicit,true);
  assert.doesNotMatch(JSON.stringify(facts),/private value|n < 0/);
});

test('impact mode requires its own protocol marker and validated guard ranges', () => {
  const marked = {...header, impact:true};
  const guard = {v:1,id:0,kind:'guard',line:1,column:1,endLine:1,endColumn:4,owner:'A',method:'f',
    arity:0,callerLine:1,scope:'try',throwLine:1,exception:null,conditionHash:'a'.repeat(64),
    blockEndLine:1,blockEndColumn:9,handlers:[]};
  for (const bad of [{throwLine:2},{conditionHash:'text'}, {scope:'else'}, {blockEndColumn:1},
      {handlers:[[0,0,0]]},{extra:'untrusted'}]) {
    const spawn = () => output(marked,{...guard,...bad},{...end(0),count:1});
    assert.equal(parseJava([input[0]],{spawn,impact:true}).files.get(input[0].file).error,'PROBE_FAILED');
  }
  assert.equal(parseJava([input[0]],{impact:true,spawn:()=>output(header,end(0))}).files.get(input[0].file).error,'PROBE_FAILED');
  assert.equal(parseJava([input[0]],{spawn:()=>output(marked,end(0))}).files.get(input[0].file).error,'PROBE_FAILED');
});
