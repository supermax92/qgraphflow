import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { historical, repository, graphPath } from '../../../tests/impact-fixture.mjs';
import { analyzeImpact, flowCandidates, renderImpact } from './impact-analysis.mjs';

test('direct graph hits and conditional flowchart paths are separate, and no scope is inferred on the missing side', t => {
  const opts = historical(t);
  const report = analyzeImpact(opts);
  assert.equal(report.coverage.status,'partial');
  assert.deepEqual(report.direct.map(h=>h.id).sort(),['appok','f5','f7']);
  assert.ok(report.candidates.every(p=>p.side==='head' && p.viewId==='jeepay-flowchart'));
  const pay = report.candidates.find(p=>p.edgeIds.join('/')==='f6/f8/f9');
  assert.deepEqual(pay.nodeIds,['appok','passage','save','pay']);
  assert.equal(pay.steps[0].kind,'yes');
  assert.ok(report.evidence.some(e=>e.id===pay.evidenceId));
  assert.ok(report.gaps.some(g=>g.code==='GRAPH_MISSING'));
  assert.equal(report.gate.status,'report');
  assert.doesNotMatch(renderImpact(report),/BizException|\/Users\/|safe to merge/i);
});

test('traversal is bounded, carries branches, and refuses cycles, badges and unrelated views', () => {
  const view = {meta:{diagramType:'flowchart'},nodes:['a','b','c','d'].map(id=>({id})),
    edges:[['a','b'],['b','a'],['b','c'],['a','d']].map(([source,target],i)=>({id:'e'+i,source,target,kind:'flow'}))};
  const seed = {id:'a',kind:'node',role:'source',viewId:'v',side:'head',graphPath,evidenceId:'E1'};
  const {candidates,gaps} = flowCandidates([seed],()=>view,{maxExpansions:2});
  assert.ok(gaps.some(g=>g.code==='PATH_LIMIT'));
  assert.ok(candidates.every(p=>new Set(p.nodeIds).size===p.nodeIds.length));
  assert.ok(flowCandidates([seed],()=>view).gaps.some(g=>g.code==='FLOW_CYCLE'));
  assert.equal(flowCandidates([{...seed,role:'badge'}],()=>view).candidates.length,0);
  view.meta.diagramType='sequence';
  assert.equal(flowCandidates([seed],()=>view).candidates.length,0);
});

test('read-only CLI produces deterministic reports outside the checkout and refuses collisions and invalid history', t => {
  const {dir,put,commit} = repository(t);
  const base = commit();
  put('hello\n<x>.txt','private source');
  const head = commit();
  const run = (out,...flags) => spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../../bin/qgraphflow.mjs'),
    'impact','--base',base,'--head',head,'--repo-root',dir,'--output',path.join(dir,out),...flags],
  {encoding:'utf8',cwd:dir});
  const ok = run('out');
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(JSON.parse(ok.stdout).coverage.status,'partial');
  const file = path.join(dir,'out','impact.md'), before=fs.readFileSync(file,'utf8');
  assert.doesNotMatch(before,/private source|<x>/);
  assert.equal(run('out').status,2);
  assert.equal(run('failed','--comparison','unknown').status,2);
  assert.ok(!fs.existsSync(path.join(dir,'failed')));
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal(run('second').status,0);
  assert.equal(fs.readFileSync(path.join(dir,'second/impact.md'),'utf8'),before);
  assert.deepEqual(fs.readdirSync(path.join(dir,'out')).sort(),['impact.json','impact.md']);
});
