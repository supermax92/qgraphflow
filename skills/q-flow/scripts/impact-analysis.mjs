import { createHash } from 'node:crypto';
import { collectComparison } from './revision-diff.mjs';
import { enrichJava } from './java-impact.mjs';

// Graph reachability is a review hint, never a runtime assertion or another direct hit.
export function flowCandidates(direct, viewFor, {
  maxDepth = 3, perEnd = 2, perView = 32, maxExpansions = 512
} = {}) {
  const candidates = [], gaps = [], seen = new Set(), counts = new Map(), ends = new Map();
  const outgoing = new Map();
  let expanded = 0;
  for (const hit of direct) {
    const view = viewFor(hit);
    if (view?.meta.diagramType !== 'flowchart' || hit.role === 'badge') continue;
    if (!outgoing.has(view)) {
      const links = new Map();
      for (const edge of view.edges ?? []) {
        if (!links.has(edge.source)) links.set(edge.source, []);
        links.get(edge.source).push(edge);
      }
      outgoing.set(view,links);
    }
    const {side,graphPath,viewId,evidenceId} = hit;
    const start = hit.kind === 'node' ? hit.id : view.edges.find(e=>e.id===hit.id)?.target;
    if (!start) continue;
    const ref = {side,graphPath,viewId,evidenceId};
    const viewKey = JSON.stringify([side,graphPath,viewId]);
    const token = JSON.stringify([viewKey,start,evidenceId]);
    if (seen.has(token)) continue;
    seen.add(token);
    const queue = [{nodeIds:[start],edgeIds:[],steps:[]}];
    for (let i=0; i<queue.length; i++) {
      const route = queue[i], node = route.nodeIds.at(-1);
      const next = outgoing.get(view).get(node) ?? [];
      if (!next.length) continue;
      const limit = kind => gaps.push({...ref,code:'PATH_LIMIT',limit:kind,at:node,remaining:queue.length-i});
      if (route.edgeIds.length >= maxDepth) { limit('depth'); continue; }
      for (const edge of next) {
        if (expanded >= maxExpansions) { limit('expansions'); return {candidates,gaps}; }
        expanded++;
        if (route.nodeIds.includes(edge.target)) {
          gaps.push({...ref,code:'FLOW_CYCLE',edgeId:edge.id});
          continue;
        }
        const endKey = JSON.stringify([viewKey,edge.target]);
        if ((counts.get(viewKey) ?? 0) >= perView) { limit('view'); break; }
        if ((ends.get(endKey) ?? 0) >= perEnd) { limit('endpoint'); continue; }
        const path = {
          nodeIds:[...route.nodeIds,edge.target], edgeIds:[...route.edgeIds,edge.id],
          steps:[...route.steps,{id:edge.id,kind:edge.kind,label:edge.label}]
        };
        candidates.push({...ref,...path});
        counts.set(viewKey, (counts.get(viewKey) ?? 0)+1);
        ends.set(endKey, (ends.get(endKey) ?? 0)+1);
        queue.push(path);
      }
    }
  }
  return {candidates,gaps};
}

export function analyzeImpact(options) {
  const context = collectComparison(options);
  const {facts,viewFor} = context;
  const paths = flowCandidates(facts.direct,viewFor,options.limits);
  const report = {schemaVersion:1,rulesVersion:1,...facts,candidates:paths.candidates,gate:{status:'report',reasons:[]}};
  report.gaps.push(...paths.gaps);
  if (options.java) {
    const extra = enrichJava(context,{files:options.javaFiles});
    report.java = extra.java;
    report.evidence.push(...extra.evidence);
    report.gaps.push(...extra.gaps);
    if (extra.java.status !== 'complete') report.coverage.status = 'partial';
  }
  if (report.gaps.length) report.coverage.status = 'partial';
  report.runId = createHash('sha256').update(JSON.stringify(report)).digest('hex');
  return report;
}

// Reviews can cite this run's evidence. No advice field participates in the factual digest or gate.
export function reviewNotes(report, notes) {
  const reject = code => ({status:'rejected',code,items:[]});
  const shape = (obj,keys) => obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).length===keys.length && keys.every(key=>Object.hasOwn(obj,key));
  if (!shape(notes,['runId','items']) || !Array.isArray(notes.items) || !notes.items.length || notes.items.length>32) {
    return reject('BAD_REVIEW');
  }
  if (notes.runId!==report.runId) return reject('STALE_REVIEW');
  const ids = new Set(report.evidence.map(e=>e.id));
  for (const item of notes.items) {
    if (!shape(item,['kind','text','refs']) ||
        !['hypothesis','counterexample','question','test-suggestion'].includes(item.kind) ||
        typeof item.text!=='string' || !item.text.trim() || item.text.length>1000 ||
        /[\x00-\x1f\x7f<>]/.test(item.text)) return reject('BAD_REVIEW');
    if (!Array.isArray(item.refs) || !item.refs.length || item.refs.length>16 ||
        new Set(item.refs).size!==item.refs.length || item.refs.some(id=>!ids.has(id))) return reject('BAD_REFERENCE');
  }
  return {status:'referenced',items:notes.items};
}

// Treat labels, paths and identifiers as untrusted text, including embedded newlines and Markdown.
const safe = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g,' ')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\\`*_{}[\]()#+!|~]/g,'\\$&');

export function renderImpact(report) {
  const {revisions:r,coverage:{status,files,hunks}} = report;
  const lines = [
    '# Pull request impact', '',
    'Coverage **'+status+'** · '+files.analyzed+'/'+files.total+' file pairs analyzed · '+
      hunks.direct+'/'+hunks.total+' code hunks overlap diagram anchors.',
    'Report only. Business tests were not run. Graph paths describe possible branches.', '',
    'Comparison '+safe(r.comparison)+' · requested base '+safe(r.base)+' · left '+safe(r.left)+' → head '+safe(r.head),
    '', '## Direct evidence', ''
  ];
  if (!report.direct.length) lines.push('No matching diagram elements in the checked scope. See coverage gaps below.');
  const byId = new Map(report.evidence.map(e=>[e.id,e]));
  const grouped = new Map();
  for (const hit of report.direct) {
    if (!grouped.has(hit.evidenceId)) grouped.set(hit.evidenceId,[]);
    grouped.get(hit.evidenceId).push(hit);
  }
  for (const [id,hits] of grouped) {
    const e = byId.get(id);
    lines.push('- '+id+' · '+e.side+' · '+safe(e.path)+' L'+e.start+'–'+e.end);
    for (const hit of hits) lines.push('  - '+[hit.graphPath,hit.viewId,hit.kind,hit.id,hit.role,
      hit.badgeIndex].filter(v=>v!==undefined).map(safe).join(' / '));
  }
  lines.push('', '## Candidate flowchart paths', '');
  if (!report.candidates.length) lines.push('No candidate paths in scope.');
  for (const c of report.candidates) {
    lines.push('- '+c.evidenceId+' · '+safe(c.viewId)+' · '+c.nodeIds.map(safe).join(' → ')+
      ' ('+c.steps.map(s=>safe(s.id)+' '+safe(s.kind)).join(' → ')+')');
  }
  if (report.java) {
    const java = report.java;
    lines.push('', '## Java syntax evidence', '', safe(java.status)+' · '+java.files.length+'/'+java.requested+
      ' selected head files parsed. Candidate callers and similar guards require review.', '');
    for (const guard of java.guards) {
      lines.push('- '+guard.evidenceId+' · '+safe(guard.path)+' L'+guard.line+'–'+guard.endLine+
        ' · '+safe(guard.method)+' throws '+safe(guard.exception)+' at L'+guard.throwLine+' if the guard holds.');
      for (const step of guard.downstream) lines.push('  - '+step.evidenceId+' · possible later call '+
        safe(step.method)+' L'+step.line+' · '+step.graphReferences+' graph references');
      for (const h of guard.handlers) lines.push('  - '+h.evidenceId+' · catch L'+h.line+(h.returnLine?' · return L'+h.returnLine:''));
    }
    for (const c of java.entries) lines.push('- '+c.evidenceId+' · possible caller of '+c.guardEvidenceId+
      ' · '+safe(c.path)+' L'+c.line+' · '+safe(c.caller));
    for (const c of java.counterexamples) lines.push('- '+c.evidenceId+' · same condition as '+c.guardEvidenceId+
      ' · '+safe(c.path)+' L'+c.line+(c.unchangedFile?' (unchanged file)':''));
    if (java.guards.length) lines.push('', 'Suggested regression check: exercise both branches through each entry and compare persisted state, downstream calls and the returned result.');
  }
  if (report.review) {
    lines.push('', '## Submitted notes (references checked, claims unverified)', '');
    if (report.review.code) lines.push('Rejected · '+report.review.code);
    for (const item of report.review.items) lines.push('- '+item.kind+' · '+item.refs.join(', ')+' · '+safe(item.text));
  }
  lines.push('', '## File pairs', '');
  for (const c of report.changes) lines.push('- '+c.fileId+' · '+safe(c.status)+' · '+
    [...new Set([c.oldPath,c.newPath].filter(Boolean))].map(safe).join(' → ')+' · '+safe(c.classification));
  lines.push('', '## Coverage gaps', '');
  if (!report.gaps.length) lines.push('No gaps detected within the declared scope.');
  for (const g of report.gaps) lines.push('- '+[g.code,g.side,g.graphPath,g.viewId,g.id,g.path,g.fileId,
    g.hunkId,g.limit,g.at].filter(Boolean).map(safe).join(' · '));
  return lines.join('\n')+'\n';
}
