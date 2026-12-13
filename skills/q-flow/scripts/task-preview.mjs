import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { enumerateAnchors, indexGraph } from '../assets/viewer/src/graph-evidence.js';
import { graphsOf, viewIdOf } from '../assets/viewer/src/view-identity.js';
import { graphDigest } from '../assets/viewer/src/task-context.js';
import { readAndValidateGraph, verifySourceEvidence } from './validate-graph.mjs';
import { collectComparison } from './revision-diff.mjs';
import { resolveCommit, listChanges } from './git-snapshot.mjs';
import { mapSpan } from './diff-hunks.mjs';
import { parseJava } from './java-calls.mjs';
import { reviewTask } from './task-review.mjs';
import { writeOutputs } from './write-outputs.mjs';

const requireThat = (ok,code='UNRESOLVED_CHANGE') => {
  if (!ok) throw Object.assign(new Error(code),{code});
};
const sha = value => createHash('sha256').update(value).digest('hex');
const encode = value => JSON.stringify(value,null,2)+'\n';
const refOf = ({viewId,kind,id,role,badgeIndex}) => ({viewId,kind,id,role,...(badgeIndex===undefined?{}:{badgeIndex})});
const sameRef = (a,b) => a.viewId===b.viewId && a.kind===b.kind && a.id===b.id;

// Git commits have already been selected. Verify every location and symbol without asking
// working-tree drift detection to read unrelated, possibly dirty files.
function verify(graph, root, snapshot) {
  requireThat(graphsOf(graph).every(v => v.meta.sourceDrift===undefined ||
    (Array.isArray(v.meta.sourceDrift) && !v.meta.sourceDrift.length)),'PENDING_DRIFT');
  const trace = new Map();
  const summary = verifySourceEvidence(graph,root,{pendingDrift:'allow',openSnapshot:()=>snapshot,trace});
  requireThat(summary.references && enumerateAnchors(graph).every(a=>trace.get(a.source)==='checked'),'UNCHECKED_SOURCE');
  return {...summary,scope:'commit',commit:snapshot.commit};
}

function checkOrigin(graph,record,left) {
  const {base,graphBytes,graphPath,repoRoot} = record;
  let committed = false;
  try { committed = left.read(graphPath).sha256===graphBytes; }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  for (const view of graphsOf(graph)) {
    const {sourceFiles,sourceCommit} = view.meta;
    if (sourceCommit !== undefined && sourceCommit !== base) {
      requireThat(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sourceCommit),'UNVERIFIED_BASELINE');
      // A stamp created just before committing the graph can differ by the graph itself.
      requireThat(listChanges(repoRoot,sourceCommit,base).every(c=>
        !c.pathError && [c.oldPath,c.newPath].every(p=>p===null || p===graphPath)),'UNVERIFIED_BASELINE');
    }
    const files = new Set(enumerateAnchors(view).map(a=>a.source.file));
    if (sourceFiles!==undefined) {
      requireThat(sourceFiles && typeof sourceFiles==='object' && !Array.isArray(sourceFiles) &&
        Object.keys(sourceFiles).every(name=>files.has(name)), 'UNVERIFIED_BASELINE');
    }
    for (const file of files) {
      const stamp = sourceFiles?.[file];
      if (stamp!==undefined) requireThat(stamp===left.read(file).blob,'STALE_SOURCE');
      else requireThat(committed && sourceFiles===undefined,'UNVERIFIED_BASELINE');
    }
  }
}

// Only prove a syntactic rename when *all* edits in the file are explained by one local
// declaration and its explicit receiver calls. Never infer general refactoring safety.
function verifyRename(before,after,anchor,op) {
  const {file,lineStart,lineEnd=lineStart} = anchor.source;
  requireThat(file.endsWith('.java') && lineStart===lineEnd && anchor.role!=='badge');
  const inputs = [before,after].map((entry,i)=>({file:i+'/'+file,text:entry.text,lines:entry.lines}));
  const parsed = parseJava(inputs);
  const facts = inputs.map(({file})=>parsed.files.get(file));
  const [oldCall,newCall] = facts.map((unit,i)=>{
    requireThat(unit && !unit.error,unit?.error ?? 'PROBE_FAILED');
    const label = i ? op.after : op.before;
    const matches = unit.calls.filter(c=>c.line===lineStart && c.endLine===lineEnd &&
      c.receiverType && c.declarationLine && label===c.receiver+'.'+c.method);
    requireThat(matches.length===1,'CALL_LABEL_MISMATCH');
    return matches[0];
  });
  const {receiver:from,receiverType,callerLine,declarationLine,method,caller,owner,callerArity} = oldCall;
  const to = newCall.receiver;
  requireThat(from!==to && ['receiverType','callerLine','declarationLine','method','caller','owner','callerArity','arity']
    .every(key=>oldCall[key]===newCall[key]));
  const receiverLines = facts.map((unit,i)=>{
    const declarations = unit.methods.filter(m=>m.owner===owner && m.method===caller && m.arity===callerArity);
    requireThat(declarations.length===1 && declarations[0].line===callerLine && !declarations[0].varargs);
    const calls = unit.calls.filter(c=>c.owner===owner && c.callerLine===callerLine &&
      c.receiver===(i ? to : from) && c.declarationLine===declarationLine && c.receiverType===receiverType);
    return [declarationLine,...calls.map(c=>c.line)];
  });
  const lines = receiverLines[0];
  requireThat(isDeepStrictEqual(lines,receiverLines[1]) && new Set(lines).size===lines.length);
  requireThat(before.lines.length===after.lines.length);
  const changed = new Set(lines);
  before.lines.forEach((line,i)=>{
    if (!changed.has(i+1)) return requireThat(line===after.lines[i]);
    const parts = line.split(from);
    requireThat(parts.length===2 && parts.join(to)===after.lines[i]);
  });
  return {file,from,to,owner,caller,callerArity,receiverType,declarationLine,line:lineStart,method,arity:oldCall.arity,lines};
}

function accountForChanges(graph,op,facts,snapshots) {
  const anchors = [], index = indexGraph(graph);
  let rename;
  for (const change of facts.changes) {
    const {oldPath:file,newPath,classification,status,hunks} = change;
    requireThat(status==='M' && file===newPath && classification==='analyzed');
    const before = snapshots.left.read(file), after = snapshots.head.read(file);
    const affected = enumerateAnchors(graph).filter(a=>a.source.file===file);
    requireThat(affected.length);
    const blank = (lines,start,count) => !count || lines.slice(start-1,start-1+count).every(s=>s==='');
    const shiftOnly = hunks.every(h=>blank(before.lines,h.oldStart,h.oldCount) && blank(after.lines,h.newStart,h.newCount));
    if (!shiftOnly) {
      const targets = index.anchorsOf(op).filter(a=>a.source.file===file && a.role!=='badge');
      requireThat(!rename && targets.length===1 && hunks.every(h=>h.oldCount===h.newCount));
      rename = verifyRename(before,after,targets[0],op);
      // A second stale occurrence of the old label requires its own reviewed operation.
      for (const view of graphsOf(graph)) for (const element of [...view.nodes,...(view.edges??[])]) {
        if (element.label?.includes(op.before)) requireThat(element===index.find(op));
      }
    }
    for (const hunk of hunks) hunk.disposition = shiftOnly ? 'blank-lines' : 'receiver-rename';
    for (const a of affected) {
      const {lineStart,lineEnd=lineStart} = a.source;
      const mapped = mapSpan(hunks,lineStart,lineEnd);
      const ref = {...refOf(a),file,lineStart,lineEnd};
      if (mapped) {
        if (mapped.lineStart!==lineStart) anchors.push({...ref,disposition:'moved',mapped});
        continue;
      }
      requireThat(!shiftOnly && lineStart===lineEnd && rename.lines.includes(lineStart));
      anchors.push({...ref,disposition:sameRef(a,op) ? 'updated' : 'retained'});
    }
  }
  return {anchors,rename};
}

function updateDerivedFields(candidate,anchors,head) {
  const fingerprints = [];
  for (const view of graphsOf(candidate)) {
    const files = new Set();
    for (const a of enumerateAnchors(view)) {
      const move = anchors.find(row=>row.disposition==='moved' && sameRef(row,a) &&
        row.role===a.role && row.badgeIndex===a.badgeIndex);
      if (move) {
        a.source.lineStart=move.mapped.lineStart;
        if (a.source.lineEnd!==undefined) a.source.lineEnd=move.mapped.lineEnd;
      }
      files.add(a.source.file);
    }
    if (!files.size) continue;
    const previous = view.meta.sourceFiles, previousCommit = view.meta.sourceCommit;
    view.meta.sourceFiles = Object.fromEntries([...files].sort().map(file=>[file,head.read(file).blob]));
    view.meta.sourceCommit = head.commit;
    fingerprints.push({viewId:viewIdOf(view),before:previous??null,after:view.meta.sourceFiles,
      sourceCommit:{before:previousCommit??null,after:head.commit}});
  }
  return fingerprints;
}

function generate(input,output,layout,compare) {
  const args = [path.join(import.meta.dirname,'generate-viewer.mjs'),input,output,'--layout',layout];
  if (compare) args.push('--compare',compare);
  const result = spawnSync(process.execPath,args,{encoding:'utf8',timeout:180000,maxBuffer:8<<20});
  if (result.error || result.status!==0) {
    throw Object.assign(new Error(result.stderr?.trim() || 'Candidate generation failed'),{code:'GENERATION_FAILED'});
  }
  return JSON.parse(result.stdout);
}

export async function previewTask(options, {generate: render=generate, beforePublish}={}) {
  const {record,report,graph,candidate,assertCurrent} = await reviewTask(options);
  if (!candidate) return report;
  const out = path.resolve(options.preview);
  requireThat(!fs.existsSync(out),'OUTPUT_EXISTS');
  const {repoRoot,base} = record, {head} = report.binding, [op] = report.ops;
  const checkout = resolveCommit(repoRoot,'HEAD');
  const {facts,snapshots} = collectComparison({repoRoot,base,head,comparison:'direct',graphs:[]});
  const before = verify(graph,repoRoot,snapshots.left);
  checkOrigin(graph,record,snapshots.left);
  let reviewed;
  try { reviewed = accountForChanges(graph,op,facts,snapshots); }
  catch (error) { error.changes = facts.changes; throw error; }
  const {anchors,rename} = reviewed;
  const fingerprints = updateDerivedFields(candidate,anchors,snapshots.head);
  verify(candidate,repoRoot,snapshots.head);

  const stage = fs.mkdtempSync(path.join(os.tmpdir(),'qgf-task-preview-'));
  try {
    const original = path.join(stage,'original.json'), earlier = path.join(stage,'baseline');
    const input = path.join(stage,'candidate.json'), output = path.join(stage,'preview');
    const baselineLayout = graphsOf(graph).some(v=>v.nodes.some(node=>node.position || node.size)) ? 'preserve' : 'auto';
    fs.writeFileSync(original,encode(graph));
    const first = render(original,earlier,baselineLayout);
    const baselineFile = path.join(earlier,'graph.json');
    const baseline = readAndValidateGraph(baselineFile);
    verify(baseline,repoRoot,snapshots.left);
    const planned = structuredClone(baseline);
    const target = indexGraph(planned).find(op);
    requireThat(target?.label===op.before,'STALE_GRAPH');
    target.label = op.after;
    updateDerivedFields(planned,anchors,snapshots.head);
    fs.writeFileSync(input,encode(planned));
    const rendered = render(input,output,'preserve',baselineFile);
    requireThat(rendered.generated && rendered.compare?.changed===1 &&
      !rendered.compare.added && !rendered.compare.removed,'COMPARISON_MISSING');
    const written = readAndValidateGraph(path.join(output,'graph.json'));
    requireThat(isDeepStrictEqual(planned,written),'UNEXPECTED_GENERATED_EDIT');
    const after = verify(written,repoRoot,snapshots.head);
    requireThat(isDeepStrictEqual(first.files,rendered.files),'OUTPUT_MISMATCH');
    const contents = Object.fromEntries(rendered.files.map(name=>[name,fs.readFileSync(path.join(output,name))]));
    const outputDigests = Object.fromEntries(rendered.files.map(name=>[name,sha(contents[name])]));
    const changedSvg = rendered.files.filter(name=>name.endsWith('.svg') &&
      !fs.readFileSync(path.join(earlier,name)).equals(contents[name]));
    const receipt = {
      ...report, status:'awaiting-review', changes:facts.changes, anchors, rename, before, after,
      compare:rendered.compare, changedSvg, machine:{baselineLayout,layout:'preserve',fingerprints},
      binding:{...report.binding,outputGraphDigest:await graphDigest(written),outputDigests}
    };
    contents['receipt.json'] = encode(receipt);
    await beforePublish?.();
    await assertCurrent();
    requireThat(resolveCommit(repoRoot,'HEAD')===checkout,'STALE_HEAD');
    fs.mkdirSync(out,{mode:0o700});
    try { writeOutputs(out,contents); }
    catch (error) { fs.rmdirSync(out); throw error; }
    return receipt;
  } finally { fs.rmSync(stage,{recursive:true,force:true}); }
}
