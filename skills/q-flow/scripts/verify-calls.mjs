import path from 'node:path';
import { indexGraph } from '../assets/viewer/src/graph-evidence.js';
import { supportsJavaCall } from '../assets/viewer/src/graph-validation.js';
import { graphsOf, viewIdOf } from '../assets/viewer/src/view-identity.js';

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const byFile = (a, b) => compare(a.file, b.file);
const unique = list => list.length === 1 ? list[0] : undefined;
const unresolved = code => ({ status: 'unresolved', code });
const conflict = code => ({ status: 'conflict', code });
const skipped = code => ({ status: 'skipped', code });
const stale = { status: 'stale', code: 'PENDING_DRIFT' };
const position = (file, { line, endLine }) => ({ file, lineStart: line, lineEnd: endLine });
const methodAt = (file, method) => ({ ...position(file, method), type: method.owner,
  method: method.method, arity: method.arity });

// Named drift belongs to the view's elements. Only an unnamed alarm covers the file as a whole.
function pendingIn(graph) {
  const elements = new Set(), files = new Set();
  const pending = graph.meta?.sourceDrift;
  for (const alarm of Array.isArray(pending) ? pending : []) {
    if (Array.isArray(alarm?.elements) && alarm.elements.length) {
      for (const id of alarm.elements) elements.add(id);
    } else if (typeof alarm?.file === 'string') files.add(path.posix.normalize(alarm.file));
  }
  return { elements, files };
}

function prepare(pending, edge, anchors, snapshot, trace) {
  if ([edge.id, edge.source, edge.target].some(id => pending.elements.has(id)) ||
      anchors.some(a => a && pending.files.has(path.posix.normalize(a.file)))) return stale;
  if (!snapshot) return skipped('REPO_ROOT_MISSING');
  if (anchors.some(a => !a)) return unresolved('MISSING_INPUT');
  if (anchors.some(a => !a.file.endsWith('.java'))) return unresolved('ENDPOINT_UNBOUND');
  if (anchors.some(a => trace?.get(a) !== 'checked')) return unresolved('EVIDENCE_UNCHECKED');
  const records = anchors.map(a => snapshot.read(a.file));
  if (records.some(r => pending.files.has(r.file))) return stale;
  if (records.some(r => !r.file.endsWith('.java'))) return unresolved('ENDPOINT_UNBOUND');
  return { records };
}

function typeAt(anchor, facts, duplicates) {
  const end = anchor.lineEnd ?? anchor.lineStart;
  // A skipped declaration (e.g. a record beside an interface) could own this same anchor.
  if (facts.gaps.some(g => g.line <= end && g.endLine >= anchor.lineStart)) return;
  const type = unique(facts.types.filter(t => t.line >= anchor.lineStart && t.line <= end));
  if (type && !duplicates.has(type.type)) return type;
}

// A competing varargs overload can accept this many arguments too.
function methodOf(facts, type, name, arity) {
  const match = unique(facts.methods.filter(m => m.owner === type && m.method === name &&
    (m.varargs ? arity >= m.arity - 1 : m.arity === arity)));
  if (match && !match.varargs) return match;
}

function assess({ edge, anchors, records, item }, files, duplicates, verbose) {
  const { site, claim } = edge;
  const [source, , target] = anchors;
  const [sourceFile, siteFile, targetFile] = records.map(r => r.file);
  const facts = records.map(r => files.get(r.file));
  if (facts.some(f => !f)) return skipped('PROBE_FAILED');
  const error = facts.find(f => f.error)?.error;
  if (error) return error === 'PARSE_ERROR' ? unresolved(error) : skipped(error);
  const [from, at, to] = facts;
  const sourceType = typeAt(source, from, duplicates), targetType = typeAt(target, to, duplicates);
  if (!sourceType || !targetType) return unresolved('ENDPOINT_UNBOUND');
  if (verbose) {
    item.source = { ...position(sourceFile, sourceType), type: sourceType.type };
    item.target = { ...position(targetFile, targetType), type: targetType.type };
  }

  // Inspect the whole site before filtering. A nested call in a partial outer expression
  // cannot prove that the claimed call was absent, even if its own range is complete.
  const start = site.lineStart, end = site.lineEnd ?? start;
  const unlocated = r => !r.line || !r.endLine;
  const overlaps = r => r.line <= end && r.endLine >= start;
  if (at.gaps.some(r => unlocated(r) || overlaps(r)) || at.calls.some(unlocated)) return unresolved('INCOMPLETE_SITE');
  const calls = at.calls.filter(overlaps);
  if (calls.some(c => c.line < start || c.endLine > end)) return unresolved('INCOMPLETE_SITE');
  if (!calls.length) return unresolved('NO_CALL_IN_PROBE');
  const matching = calls.filter(c => c.method === claim.method && c.arity === claim.arity);
  const call = unique(matching.length ? matching : calls);
  if (!call) return unresolved('AMBIGUOUS_CALL');
  if (verbose) item.call = { ...position(siteFile, call), method: call.method, arity: call.arity };
  if (!matching.length) return conflict('CALL_MISMATCH');

  const caller = methodOf(at, call.owner, call.caller, call.callerArity);
  if (!caller || caller.line !== call.callerLine) return unresolved('CALLER_UNBOUND');
  if (verbose) item.caller = methodAt(siteFile, caller);
  if (sourceFile !== siteFile || call.owner !== sourceType.type || call.caller !== claim.caller ||
      call.callerArity !== claim.callerArity) return conflict('CALLER_MISMATCH');
  if (!call.receiver || !call.declarationLine) return unresolved('RECEIVER_UNBOUND');
  if (verbose) item.receiver = { file: siteFile, lineStart: call.declarationLine, type: call.receiverType, name: call.receiver };
  if (!call.receiverType) return unresolved('RECEIVER_UNBOUND');
  if (call.receiverType !== targetType.type) return conflict('RECEIVER_MISMATCH');
  if (site.symbol) {
    const parts = site.symbol.split('.');
    if (!parts.every(p => /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(p))) return unresolved('SYMBOL_UNBOUND');
    const short = call.receiverType.split('.').at(-1);
    if (![call.method, short + '.' + call.method, call.receiverType + '.' + call.method].includes(site.symbol)) {
      return conflict('SYMBOL_MISMATCH');
    }
  }
  const method = methodOf(to, targetType.type, call.method, call.arity);
  if (!method) return unresolved('METHOD_UNBOUND');
  if (verbose) item.method = methodAt(targetFile, method);
  return { status: 'matched', code: 'DECLARATION_MATCH' };
}

// The whole batch shares syntax facts. An FQN found in more than one declaration
// cannot be bound to a particular module with syntax alone.
function duplicateTypes(files) {
  const names = new Set(), duplicates = new Set();
  for (const file of files.values()) for (const { type } of file.types ?? []) {
    if (names.has(type)) duplicates.add(type);
    names.add(type);
  }
  return duplicates;
}

// Called after structural and source validation, on the very graph whose
// (possibly realigned) anchor objects are the keys in trace.
export function verifyCalls(input, { snapshot, trace, parseJava, verbose } = {}) {
  const items = [], ready = [], batch = new Map(), index = indexGraph(input);
  let eligible = 0;
  for (const graph of graphsOf(input)) {
    const viewId = viewIdOf(graph), pending = pendingIn(graph);
    const sourceOf = id => index.find({ viewId, kind: 'node', id })?.source;
    for (const edge of graph.edges ?? []) {
      if (!supportsJavaCall(graph, edge)) continue;
      eligible++;
      if (edge.claim === undefined) continue;
      const item = { viewId, edgeId: edge.id };
      items.push(item);
      if (verbose) {
        Object.assign(item, { sourceId: edge.source, targetId: edge.target, evidence: edge.evidence, claim: { ...edge.claim } });
        const site = edge.site;
        if (site && !path.win32.isAbsolute(site.file)) {
          item.site = { file: site.file, lineStart: site.lineStart, lineEnd: site.lineEnd ?? site.lineStart };
        }
      }
      const anchors = [sourceOf(edge.source), edge.site, sourceOf(edge.target)];
      const outcome = prepare(pending, edge, anchors, snapshot, trace);
      if (outcome.status) {
        Object.assign(item, outcome);
        continue;
      }
      const { records } = outcome;
      for (const record of records) batch.set(record.file, record);
      if (verbose) item.files = [...new Set(records)].sort(byFile).map(({ file, sha256, mode }) => ({ file, sha256, mode }));
      ready.push({ edge, anchors, records, item });
    }
  }
  const probe = batch.size ? parseJava([...batch.values()].sort(byFile)) : undefined;
  if (ready.length) {
    const files = probe?.files ?? new Map(), duplicates = duplicateTypes(files);
    for (const row of ready) Object.assign(row.item, assess(row, files, duplicates, verbose));
  }
  items.sort((a, b) => compare(a.viewId, b.viewId) || compare(a.edgeId, b.edgeId));
  const counts = { eligible, declared: items.length, undeclared: eligible - items.length, assessed: 0,
    matched: 0, conflict: 0, unresolved: 0, stale: 0, skipped: 0 };
  for (const item of items) counts[item.status]++;
  counts.assessed = counts.matched + counts.conflict;
  return { schemaVersion: 1, gate: { status: 'report', reasons: [] }, counts, items,
    ...(verbose ? { rulesVersion: 1, release: 17, javaVersion: probe?.javaVersion ?? null } : {}) };
}
