// Fixed commits only. The working-tree drift/fix pipeline is deliberately outside this boundary.
import { enumerateAnchors, indexGraph } from '../assets/viewer/src/graph-evidence.js';
import { validateGraph } from '../assets/viewer/src/graph-validation.js';
import { viewIdOf } from '../assets/viewer/src/view-identity.js';
import { createGitSnapshot, isRepoPath, listChanges, resolveComparison } from './git-snapshot.mjs';
import { diffEntries, mapSpan } from './diff-hunks.mjs';

const MiB = 1024 * 1024;
const sides = ['left','head'];
const keyFor = (side, graphPath, viewId) => JSON.stringify([side, graphPath, viewId]);
const supported = mode => !mode || mode === '100644' || mode === '100755';
const skipFor = code => ['INVALID_UTF8','UNSUPPORTED_MODE','BINARY'].includes(code) ? 'unsupported'
  : code?.endsWith('_LIMIT') ? 'limited' : 'failed';
const reference = ({viewId, kind, id, role, badgeIndex}) =>
  ({viewId, kind, id, role, ...(badgeIndex === undefined ? {} : {badgeIndex})});

// Keep only safe integers and coordinates. A raw hunk may contain private source text.
function coordinates({oldStart,oldCount,newStart,newCount}) {
  return {oldStart,oldCount,newStart,newCount};
}

function fileChanges(pairs, snapshots, graphPaths, gaps, {maxFiles=2000, maxBytes=32*MiB, maxHunks=20000}) {
  let bytes = 0, blocks = 0;
  const cache = new Map();
  return pairs.map((pair, i) => {
    const fileId = 'F' + (i+1);
    const change = {fileId,...pair,classification:'analyzed',hunks:[]};
    const skip = code => {
      change.classification = skipFor(code);
      gaps.push({fileId,code});
      return change;
    };
    const {oldPath,newPath,oldMode,newMode,oldBlob,newBlob} = pair;
    if (pair.pathError) return skip(pair.pathError);
    if (graphPaths.has(oldPath) || graphPaths.has(newPath)) {
      change.classification = 'excluded';
      change.reason = 'GRAPH_FILE';
      return change;
    }
    if (!supported(oldMode) || !supported(newMode)) return skip('UNSUPPORTED_MODE');
    if (i >= maxFiles) return skip('FILE_COUNT_LIMIT');
    if (oldBlob === newBlob) return change;
    try {
      const key = oldBlob + '/' + newBlob;
      if (!cache.has(key)) {
        if (bytes >= maxBytes) return skip('BYTE_LIMIT');
        const before = oldPath ? snapshots.left.read(oldPath) : null;
        const after = newPath ? snapshots.head.read(newPath) : null;
        bytes += (before?.size ?? 0) + (after?.size ?? 0);
        if (bytes > maxBytes) return skip('BYTE_LIMIT');
        cache.set(key,diffEntries(before,after).map(coordinates));
      }
      const hunks = cache.get(key);
      blocks += hunks.length;
      if (blocks > maxHunks) return skip('HUNK_LIMIT');
      change.hunks = hunks.map((h,n) => ({hunkId:fileId+'.'+(n+1),...h}));
    } catch (error) {
      if (!error.code) throw error;
      return skip(error.code);
    }
    return change;
  });
}

function readViews(snapshot, side, graphPath, facts) {
  const ref = {side,graphPath};
  const missing = code => { facts.gaps.push({...ref,code}); return []; };
  let entry;
  try { entry = snapshot.read(graphPath); }
  catch (error) { return missing(error.code === 'ENOENT' ? 'GRAPH_MISSING' : 'GRAPH_UNREADABLE'); }
  facts.graphs.push({...ref,blob:entry.blob,sha256:entry.sha256});
  let data;
  try { data = JSON.parse(entry.text); }
  catch { return missing('GRAPH_INVALID'); }
  const views = data && Object.hasOwn(data,'diagrams') ? data.diagrams : [data];
  if (!Array.isArray(views) || !views.length || views.length>32) return missing('GRAPH_INVALID');
  const type = v => v?.meta?.diagramType ?? 'architecture';
  const usable = [];
  for (const view of views) {
    const viewId = viewIdOf(view);
    const duplicate = views.filter(v=>viewIdOf(v)===viewId).length>1 ||
      (!view?.meta?.viewId && views.filter(v=>type(v)===type(view)).length>1);
    let valid = false;
    try { valid = !validateGraph(view,{inputOnly:true,audit:false}).length; }
    catch { /* Malformed nested entries invalidate only this view. */ }
    if (duplicate || !valid) {
      facts.gaps.push({...ref,viewId:typeof viewId==='string'?viewId:null,code:duplicate?'AMBIGUOUS_VIEW':'INVALID_VIEW'});
    } else usable.push(view);
  }
  return usable;
}

function stale(view, anchor) {
  const alarms = view.meta.sourceDrift;
  if (alarms === undefined) return false;
  if (!Array.isArray(alarms)) return true;
  const edge = anchor.kind==='edge' && view.edges.find(e=>e.id===anchor.id);
  return alarms.some(alarm => Array.isArray(alarm?.elements) && alarm.elements.length
    ? [anchor.id,edge?.source,edge?.target].some(id=>alarm.elements.includes(id))
    : !alarm?.file || alarm.file===anchor.source.file);
}

// Bind each anchor separately. Matching fingerprints on a different view do not authenticate this view.
function mapChanges(facts, snapshots, side, graphPath, views, viewMap, indexedChanges) {
  const graph = {diagrams:views}, index = indexGraph(graph);
  const trusted = new Set();
  for (const view of views) viewMap.set(keyFor(side,graphPath,viewIdOf(view)),view);
  const identity = a => JSON.stringify([a.viewId,a.kind,a.id,a.role,a.badgeIndex]);
  for (const anchor of enumerateAnchors(graph)) {
    const view = views[anchor.graphIndex], {file,lineStart,lineEnd=lineStart} = anchor.source;
    const ref = {side,graphPath,...reference(anchor)};
    const gap = code => facts.gaps.push({...ref,code,path:file});
    if (stale(view,anchor)) { gap('PENDING_DRIFT'); continue; }
    const pinned = view.meta.sourceFiles?.[file];
    if (!pinned || !isRepoPath(file)) { gap('ANCHOR_UNVERIFIED'); continue; }
    const change = indexedChanges.get(file);
    if (change && change.classification !== 'analyzed') continue;
    let entry;
    try { entry = snapshots[side].read(file); }
    catch { gap('SOURCE_UNAVAILABLE'); continue; }
    if (pinned === entry.blob) {
      if (lineEnd > entry.lines.length) gap('ANCHOR_OUT_OF_RANGE');
      else trusted.add(identity(anchor));
      continue;
    }
    // Stale coordinates may only explain a shift from the opposite blob, never a direct hit.
    if (change && change.oldPath === change.newPath && pinned === (side==='head'?change.oldBlob:change.newBlob)) {
      const other = snapshots[side==='head'?'left':'head'].read(file);
      const hunks = side==='head' ? change.hunks : change.hunks.map(h=>({
        oldStart:h.newStart,oldCount:h.newCount,newStart:h.oldStart,newCount:h.oldCount
      }));
      const moved = lineEnd<=other.lines.length && mapSpan(hunks,lineStart,lineEnd);
      if (moved && moved.lineEnd<=entry.lines.length) {
        facts.moved.push({...ref,path:file,binding:'mapped',original:{lineStart,lineEnd},...moved});
        continue;
      }
    }
    gap('ANCHOR_UNVERIFIED');
  }
  for (const proof of facts.evidence) {
    if (proof.side!==side) continue;
    for (const anchor of index.at(proof.path,proof.start,proof.end-proof.start+1)) {
      if (!trusted.has(identity(anchor))) continue;
      const {lineStart,lineEnd=lineStart} = anchor.source;
      facts.direct.push({side,graphPath,...reference(anchor),lineStart,lineEnd,binding:'exact',evidenceId:proof.id});
    }
  }
}

export function collectComparison({repoRoot,base,head,comparison='merge-base',graphs=[],maxFileBytes=2*MiB,...limits}) {
  if (!Array.isArray(graphs) || graphs.length > 32 || graphs.some(p=>!isRepoPath(p))) {
    throw new Error('Expected up to 32 repository-relative graph paths');
  }
  const graphPaths = new Set([...graphs].sort());
  const revisions = resolveComparison(repoRoot,base,head,comparison);
  const snapshots = Object.fromEntries(sides.map(side=>[side,createGitSnapshot(repoRoot,revisions[side],{maxFileBytes})]));
  const gaps = [], views = new Map();
  const changes = fileChanges(listChanges(repoRoot,revisions.left,revisions.head),snapshots,graphPaths,gaps,limits);
  const facts = {revisions,changes,graphs:[],evidence:[],direct:[],moved:[],gaps};
  if (!graphPaths.size) gaps.push({code:'GRAPH_NOT_SPECIFIED'});
  const files = {total:changes.length,analyzed:0,excluded:0,unsupported:0,limited:0,failed:0};
  const hunks = {total:0,direct:0,unmapped:0};
  const byPath = {left:new Map(),head:new Map()};
  for (const change of changes) {
    files[change.classification]++;
    hunks.total += change.hunks.length;
    for (const side of sides) {
      const prefix = side==='left'?'old':'new';
      const path = change[prefix+'Path'];
      if (!path) continue;
      byPath[side].set(path, change);
      for (const h of change.hunks) {
        const start = h[prefix+'Start'], count = h[prefix+'Count'];
        if (!count) continue; // Empty sides have cursors including 0, not source ranges.
        facts.evidence.push({id:'E'+(facts.evidence.length+1),side,commit:revisions[side],path,
          blob:change[prefix+'Blob'],start,end:start+count-1,hunkId:h.hunkId});
      }
    }
  }
  for (const graphPath of graphPaths) for (const side of sides) {
    const usable = readViews(snapshots[side],side,graphPath,facts);
    if (usable.length) mapChanges(facts,snapshots,side,graphPath,usable,views,byPath[side]);
  }
  const hits = new Set(facts.direct.map(d=>d.evidenceId));
  const covered = new Set(facts.evidence.filter(e=>hits.has(e.id)).map(e=>e.hunkId));
  for (const change of changes) for (const h of change.hunks) {
    if (covered.has(h.hunkId)) hunks.direct++;
    else { hunks.unmapped++; gaps.push({code:'UNMAPPED_HUNK',hunkId:h.hunkId}); }
  }
  facts.coverage = {status:gaps.length?'partial':'complete',files,hunks};
  return { facts, snapshots, views, viewFor: ref=>views.get(keyFor(ref.side,ref.graphPath,ref.viewId)) };
}

export function compareSources(options) { return collectComparison(options).facts; }
