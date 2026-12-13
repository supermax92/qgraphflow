import { enumerateAnchors } from '../assets/viewer/src/graph-evidence.js';
import { anchorIssue } from './anchor-check.mjs';
import { isRepoPath } from './git-snapshot.mjs';
import { parseJava as probe } from './java-calls.mjs';

const javaFile = file => isRepoPath(file) && file.endsWith('.java');
const key = (side, path) => side + '/' + path;
const nameOrder = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const overlaps = (start,end,line,last) => start <= last && end >= line;
const sameMethod = (a,b) => a.owner === b.owner && a.method === b.method && a.arity === b.arity;
const accepts = (m,g) => m.method === g.method && (m.varargs ? g.arity >= m.arity - 1 : g.arity === m.arity);

function uniqueMethod(unit, guard) {
  const matches = unit.methods.filter(m => m.owner === guard.owner && accepts(m,guard));
  if (matches.length === 1 && !matches[0].varargs) return matches[0];
}

// A same-line reference is a navigation hint only. Never count it as another direct change.
function graphReferences(views, head) {
  const anchors = new Map();
  for (const [identity,view] of views) {
    const [side] = JSON.parse(identity);
    if (side !== 'head') continue;
    for (const ref of enumerateAnchors(view)) {
      const {file,lineStart,lineEnd = lineStart} = ref.source;
      const record = head.get(file)?.entry;
      if (!record || view.meta.sourceFiles?.[file] !== record.blob || anchorIssue(view,ref,ref.source,record)) continue;
      if (!anchors.has(file)) anchors.set(file, []);
      anchors.get(file).push([lineStart,lineEnd]);
    }
  }
  return (file,call) => (anchors.get(file) ?? []).filter(([start,end])=>overlaps(start,end,call.line,call.endLine)).length;
}

function follows(call, guard) {
  return call.owner === guard.owner && call.caller === guard.method && call.callerLine === guard.callerLine &&
    call.callerArity === guard.arity &&
    (call.line > guard.endLine || (call.line === guard.endLine && call.column > guard.endColumn)) &&
    (call.endLine < guard.blockEndLine || (call.endLine === guard.blockEndLine && call.endColumn < guard.blockEndColumn));
}

// Bound local type or direct superclass only. A same-named method on another class is insufficient.
function possibleCaller(unit, call, guard) {
  if (call.method !== guard.method || call.arity !== guard.arity) return false;
  if (call.receiverType === guard.owner) return true;
  if (!call.implicit && !['this','super'].includes(call.receiver)) return false;
  const classes = unit.types.filter(t => t.type === call.owner);
  return classes.length === 1 && classes[0].parent === guard.owner && (call.receiver === 'super' ||
    !unit.methods.some(m => m.owner === call.owner && accepts(m,guard)));
}

// No checkout reads. File IDs distinguish the two versions of a single path within one JVM.
export function enrichJava({facts,snapshots,views = new Map()}, {
  files = [], maxFiles = 64, maxBytes = 8 << 20, maxGuards = 32, maxEvidence = 1024, parseJava = probe
} = {}) {
  if (!Array.isArray(files) || !files.every(javaFile)) throw new Error('Expected repository-relative .java paths');
  if (![maxFiles,maxBytes,maxGuards,maxEvidence].every(x=>Number.isSafeInteger(x) && x >= 0)) throw new Error('Invalid Java scan limits');
  const changes = new Map(facts.changes.filter(c => javaFile(c.newPath) && c.hunks.length).map(c=>[c.newPath,c]));
  const wanted = [...new Set([...changes.keys()].sort().concat([...files].sort()))];
  const java = {status:'skipped', release:17, javaVersion:null, files:[], requested:wanted.length,
    guards:[], entries:[], counterexamples:[]};
  const gaps = [], evidence = [], result = {java,evidence,gaps};
  const gap = (code,path,side='head') => gaps.push({code,side,path});
  const full = (path, needed = 1) => {
    if (evidence.length + needed <= maxEvidence) return false;
    if (!gaps.some(g=>g.code==='JAVA_EVIDENCE_LIMIT')) gap('JAVA_EVIDENCE_LIMIT',path);
    return true;
  };
  const records = [], batch = [];
  let total = 0;
  const include = (side,path) => {
    let entry;
    try { entry = snapshots[side].read(path); }
    catch (error) {
      if (!error.code) throw error;
      gap(error.code,path,side);
      return;
    }
    if (total + entry.size > maxBytes) return gap('JAVA_BYTE_LIMIT',path,side);
    total += entry.size;
    records.push({side,path,entry});
    batch.push({file:key(side,path), text:entry.text, lines:entry.lines});
  };
  if (wanted.length > maxFiles) gaps.push({code:'JAVA_FILE_LIMIT',omitted:wanted.length - maxFiles});
  for (const path of wanted.slice(0,maxFiles)) {
    include('head',path);
    const old = changes.get(path)?.oldPath;
    if (javaFile(old)) include('left',old);
  }
  if (!wanted.length) gaps.push({code:'JAVA_NO_FILES'});
  if (!batch.length) return result;
  const parsed = parseJava(batch,{impact:true});
  java.javaVersion = parsed.javaVersion;
  const head = new Map(), left = new Map();
  for (const {side,path,entry} of records) {
    const unit = parsed.files.get(key(side,path));
    if (!unit || unit.error) gap(unit?.error ?? 'PROBE_FAILED',path,side);
    else (side === 'head' ? head : left).set(path,{unit,entry});
  }
  java.files = [...head.keys()].sort();
  const references = graphReferences(views,head);
  const attest = (kind,path,start,end,hunkId) => {
    const id = 'J' + (evidence.length + 1);
    evidence.push({id,kind,side:'head',commit:facts.revisions.head,path,blob:head.get(path).entry.blob,start,end,hunkId});
    return id;
  };
  const prior = new Map();
  const unchanged = path => {
    if (!prior.has(path)) {
      try { prior.set(path,snapshots.left.read(path).blob === head.get(path).entry.blob); }
      catch (error) {
        if (!error.code) throw error;
        if (error.code !== 'ENOENT') gap(error.code,path,'left');
        prior.set(path,error.code === 'ENOENT' ? false : null);
      }
    }
    return prior.get(path);
  };

  scan: for (const [path,change] of changes) {
    const unit = head.get(path)?.unit, old = left.get(change.oldPath)?.unit;
    if (!unit) continue;
    for (const guard of unit.guards) {
      if (guard.scope !== 'try') continue;
      const trigger = facts.evidence.find(e=>e.side==='head' && e.path===path && overlaps(e.start,e.end,guard.line,guard.endLine));
      if (!trigger) continue;
      const before = old && uniqueMethod(old,guard), after = uniqueMethod(unit,guard);
      if (!before || !after || before.signature !== after.signature) {
        gap('JAVA_METHOD_UNBOUND',path);
        continue;
      }
      if (old.guards.some(g=>sameMethod(g,guard) && g.conditionHash === guard.conditionHash)) continue;
      if (trigger.start > guard.line || trigger.end < guard.endLine) {
        gap('JAVA_PARTIAL_GUARD',path);
        continue;
      }
      if (java.guards.length >= maxGuards) {
        gap('JAVA_GUARD_LIMIT',path);
        break scan;
      }
      if (full(path,1 + guard.handlers.length)) break scan;
      const { owner,method,arity,line,endLine,throwLine,exception } = guard;
      const record = (kind,file,item) => attest(kind,file,item.line,item.endLine,trigger.hunkId);
      const evidenceId = record('guard',path,guard);
      const calls = unit.calls.filter(c=>follows(c,guard));
      const downstream = [];
      for (const call of calls) {
        const graphReferences = references(path,call);
        if (!graphReferences && !/^(?:save|pay|send|insert|delete|write|publish|update)$/.test(call.method)) continue;
        if (graphReferences && /^(?:get|is)[A-Z]/.test(call.method)) continue;
        if (full(path,1 + guard.handlers.length)) break;
        downstream.push({method:call.method,receiver:call.receiver,line:call.line,graphReferences,
          evidenceId:record('possible-effect',path,call)});
      }
      const handlers = guard.handlers.map(([line,end,returned])=>({
        line,returnLine:returned || null,evidenceId:attest('catch',path,line,end,trigger.hunkId)
      }));
      java.guards.push({evidenceId,changeEvidenceId:trigger.id,path,line,endLine,throwLine,exception,
        owner,method,arity,downstreamCount:calls.length,downstream,handlers});
      for (const [file,{unit:other}] of head) {
        if (file === path) continue;
        for (const call of other.calls) {
          if (!possibleCaller(other,call,guard) || references(file,call)) continue;
          if (full(file)) break scan;
          java.entries.push({kind:'possible-caller',path:file,line:call.line,owner:call.owner,caller:call.caller,
            method,arity,receiver:call.receiver,guardEvidenceId:evidenceId,evidenceId:record('possible-caller',file,call)});
        }
        for (const check of other.guards) if (check.conditionHash === guard.conditionHash) {
          if (full(file)) break scan;
          java.counterexamples.push({kind:'same-condition',path:file,line:check.line,owner:check.owner,
            method:check.method,unchangedFile:unchanged(file),guardEvidenceId:evidenceId,
            evidenceId:record('same-condition',file,check)});
        }
      }
    }
  }
  java.entries.sort((a,b)=>nameOrder(a.path,b.path) || a.line-b.line);
  if (java.files.length) java.status = gaps.length ? 'partial' : 'complete';
  return result;
}
