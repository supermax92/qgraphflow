import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collection } from '../../../tests/jeepay.mjs';
import { grantTask, prepareTask, reviewTask } from './task-review.mjs';
import { setup, m4, pay, op, file, read, write, cli, proposal, request } from './task-test-fixture.mjs';

test('fixed commits, a separate grant, a single label change and a final binding check', async t => {
  const fx = await setup(t);
  await prepareTask(fx.prepare);
  const first = fx.question(1);
  assert.deepEqual(first.codePaths,[file]);
  assert.deepEqual(first.fields,[]);
  assert.ok(!JSON.stringify(first).includes(fx.repo));
  assert.ok(!JSON.stringify(first).includes('private '));
  assert.equal(first.context.related.length,5);
  const old = fx.answer(1,request);
  const { report, candidate } = await reviewTask(fx.review);
  assert.equal(report.status,'pending');
  assert.equal(report.changes.length,1);
  assert.equal(report.changes[0].oldPath,file);
  assert.equal(candidate,undefined);
  await assert.rejects(grantTask({...fx.grant,id:'passage'}), /GRANT_MISMATCH/);
  await grantTask(fx.grant);
  const second = fx.question(2);
  assert.deepEqual(second.codePaths,[]);
  assert.equal(second.frozenHead,fx.review.head);
  assert.deepEqual(second.fields,[{...pay,before:op.before}]);
  assert.notEqual(first.taskDigest,second.taskDigest);
  assert.equal(old.taskDigest,first.taskDigest);
  await assert.rejects(reviewTask(fx.review), /STALE/);
  fx.answer(2,proposal);
  const ok = await reviewTask(fx.review);
  assert.equal(ok.report.status,'proposed');
  const expected = structuredClone(collection);
  expected.diagrams.find(d=>d.meta.viewId===pay.viewId).nodes.find(n=>n.id===pay.id).label=op.after;
  assert.deepEqual(ok.candidate,expected);
  assert.deepEqual(read(fx.graph),collection);
  await ok.assertCurrent();
  fs.appendFileSync(fx.review.response,'\n');
  await assert.rejects(ok.assertCurrent(), /STALE/);
  await assert.rejects(reviewTask({...fx.review,head:fx.prepare.base}), /STALE/);
  fx.answer(2,proposal);
  fs.appendFileSync(fx.graph,'\n');
  await assert.rejects(reviewTask(fx.review), /STALE/);
});

test('an independent exchange cannot expand paths or supply its own trusted task digest', async t => {
  const fx = await setup(t);
  await prepareTask({...fx.prepare,graph:fx.graph});
  const first = fx.question(1);
  fx.answer(1);
  write(path.join(fx.task,'exchange/task-1.json'),{...first,codePaths:['other']});
  await assert.rejects(reviewTask(fx.review), /STALE/);
});

test('rename, file type and permission changes cannot bypass file review', async t => {
  const fx = await setup(t);
  await prepareTask(fx.prepare);
  fx.answer(1);
  fs.renameSync(fx.src,path.join(fx.repo,'other.java'));
  await assert.rejects(reviewTask({...fx.review,head:fx.commit()}), /SCOPE_DENIED/);
  fs.renameSync(path.join(fx.repo,'other.java'),fx.src);
  fs.chmodSync(fx.src,0o755);
  await assert.rejects(reviewTask({...fx.review,head:fx.commit()}), /SCOPE_DENIED/);
  fs.unlinkSync(fx.src);
  fs.symlinkSync('absent',fx.src);
  await assert.rejects(reviewTask({...fx.review,head:fx.commit()}), /SCOPE_DENIED/);
});

test('strict response shape rejects grant forgery, mixed requests, stale replies and hidden edits', async t => {
  const fx = await setup(t);
  await prepareTask(fx.prepare);
  for (const patch of [proposal, {approved:true}, {decision:'requestScope',requests:[pay],ops:[op]},
    {decision:'noChange',ops:[op]}, {decision:'propose'}, {evidence:['unknown']}, {decision:'merge'}]) {
    fx.answer(1,patch);
    await assert.rejects(reviewTask(fx.review), /BAD_RESPONSE|DENIED/);
  }
  fx.answer(1);
  const valid = fs.readFileSync(fx.review.response,'utf8');
  for (const data of [valid.replace('{','{"rea\\u0073on":"duplicate",'), valid + ' '.repeat(65536), Buffer.from([255]), '['.repeat(24)+'0'+']'.repeat(24)]) {
    fs.writeFileSync(fx.review.response,data);
    await assert.rejects(reviewTask(fx.review), /BAD_RESPONSE|LIMIT_EXCEEDED/);
  }
  fx.answer(1,request);
  await reviewTask(fx.review);
  fs.appendFileSync(fx.review.response,'\n');
  await assert.rejects(grantTask(fx.grant), /STALE/);
  fx.answer(1,request);
  await grantTask(fx.grant);
  for (const edit of [{...m4},{site:{}},{after:op.before},{before:'other'},{op:'replace'},{after:'x\n'},{target:'pay'}]) {
    fx.answer(2,{...proposal,ops:[{...op,...edit}]});
    await assert.rejects(reviewTask(fx.review), /BAD_RESPONSE|DENIED/);
  }
  assert.deepEqual(read(fx.graph),collection);
});

test('reject a stale graph, unsupported scope, changed policy and an out-of-scope path', async t => {
  const fx = await setup(t);
  const original = read(fx.selection);
  write(fx.selection,{...original,graphDigest:'0'.repeat(64)});
  await assert.rejects(prepareTask(fx.prepare),/STALE/);
  write(fx.selection,original);
  const policy = read(fx.policy);
  write(fx.policy,{...policy,method:'pay'});
  await assert.rejects(prepareTask(fx.prepare),/SCOPE_UNRESOLVED/);
  write(fx.policy,policy);
  await prepareTask(fx.prepare);
  fx.answer(1);
  const first = await reviewTask(fx.review);
  assert.equal(first.report.status,'noChange');
  assert.equal(first.report.businessTests,'not-run');
  fs.writeFileSync(path.join(fx.repo,'other.txt'),'unreviewed');
  const extra = fx.commit();
  await assert.rejects(reviewTask({...fx.review,head:extra}), e=>e.code==='SCOPE_DENIED' && e.changes.length===2);
  fs.appendFileSync(fx.policy,'\n');
  await assert.rejects(reviewTask(fx.review), /STALE/);
});

test('command exit codes distinguish missing options, human review and a stale grant', async t => {
  const {task,answer,prepare:p,review} = await setup(t);
  assert.equal(cli('review').status,2);
  const prepared = cli('prepare','--repo-root',p.repoRoot,'--base',p.base,'--graph',p.graph,'--selection',p.selection,'--policy',p.policy,'--out',p.out);
  assert.equal(prepared.status,0,prepared.stderr);
  answer(1,{decision:'requestContext',requests:[m4]});
  const args = ['review','--task',task,'--head',review.head,'--response',review.response];
  const pending = cli(...args);
  assert.equal(pending.status,3,pending.stderr);
  assert.equal(JSON.parse(pending.stdout).status,'pending');
  answer(1,request);
  assert.equal(cli(...args).status,3);
  const grant = cli('grant','--task',task,'--head',review.head,'--request','1','--view',pay.viewId,'--kind','node','--id','pay','--field','label','--freeze-code');
  assert.equal(grant.status,0,grant.stderr);
  assert.equal(cli(...args).status,4);
});
