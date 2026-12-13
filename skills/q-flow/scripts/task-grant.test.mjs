import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collection } from '../../../tests/jeepay.mjs';
import { setup, request, pay, file, write } from './task-test-fixture.mjs';
import { grantTask, prepareTask, reviewTask } from './task-review.mjs';

test('only the latest reviewed request can be granted, even if old response files remain', async t => {
  const fx = await setup(t);
  await prepareTask(fx.prepare);
  const original = fx.answer(1, request);
  const first = await reviewTask(fx.review);
  assert.equal(first.report.status, 'pending');
  assert.deepEqual((await reviewTask(fx.review)).report, first.report);
  const revised = { ...fx.review, response: path.join(fx.task, 'exchange', 'correction.json') };
  write(revised.response, { ...original, decision:'noChange', requests:[] });
  assert.equal((await reviewTask(revised)).report.status, 'noChange');
  await assert.rejects(grantTask(fx.grant), /STALE_GRANT/);
  assert.ok(!fs.existsSync(path.join(fx.task,'exchange/task-2.json')));
  await assert.rejects(reviewTask(fx.review), /STALE_RESPONSE/);
  // Reformatting a revoked request does not give it a new identity.
  fs.appendFileSync(fx.review.response, '\n');
  await assert.rejects(reviewTask(fx.review), /STALE_RESPONSE/);
  await assert.rejects(grantTask(fx.grant), /STALE_GRANT/);
  const replacement = { ...pay, id:'passage' };
  write(revised.response, { ...original, reason:'Review a different field', requests:[replacement] });
  await reviewTask(revised);
  await assert.rejects(grantTask(fx.grant), /GRANT_MISMATCH/);
  assert.equal((await grantTask({...fx.grant,...replacement})).status,'granted');
  assert.equal(fx.question(2).fields[0].id, 'passage');
});

test('prepare checks original symbols and pending drift on the focus and its read-only references', async t => {
  for (const name of ['m4','r7']) {
    for (const issue of ['symbol','drift']) {
      const input = structuredClone(collection);
      const view = input.diagrams.find(g=>g.edges.some(e=>e.id===name));
      const edge = view.edges.find(e=>e.id===name);
      if (issue==='symbol') edge.site.symbol='Missing.neverAtThisLocation';
      else view.meta.sourceDrift=[{file,line:205,elements:[name],change:'stale'}];
      const fx = await setup(t,{input});
      await assert.rejects(prepareTask(fx.prepare), issue==='symbol' ? /SYMBOL|ANCHOR/ : /DRIFT/);
      assert.ok(!fs.existsSync(fx.task));
    }
  }
});
