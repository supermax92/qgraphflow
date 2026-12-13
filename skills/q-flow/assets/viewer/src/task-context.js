import { indexGraph } from './graph-evidence.js';
import { graphsOf, viewIdOf } from './view-identity.js';

// The CLI and browser bind exactly the same JSON value, including geometry and authored ordering.
export const stableJson = data => JSON.stringify(data, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);

const bytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export async function graphDigest(graph) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableJson(graph)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

const keyOf = ({ viewId, kind, id }) => JSON.stringify([viewId, kind, id]);
const location = ({ role, badgeIndex, source }) => ({
  role, ...(badgeIndex === undefined ? {} : { badgeIndex }),
  file: source.file, lineStart: source.lineStart, lineEnd: source.lineEnd ?? source.lineStart
});
const failure = code => { throw Object.assign(new Error(code), { code }); };
const LIMIT = 16384;

function scopesFor(graph, edgeId) {
  const groups = graph.groups ?? [], scopes = [];
  let group = groups.find(g => g.operands?.some(op => op.edgeIds?.includes(edgeId)));
  let operand = group?.operands.find(op => op.edgeIds?.includes(edgeId));
  while (group && operand) {
    if (scopes.length >= groups.length) failure('INVALID_TASK_SCOPE');
    scopes.unshift({ id: group.id, kind: group.kind, operandId: operand.id ?? String(group.operands.indexOf(operand)), ...(operand.guard && { guard: operand.guard }) });
    const parent = groups.find(g => g.id === group.parentId);
    operand = parent?.operands?.find((op, i) => (op.id ?? String(i)) === group.parentOperandId);
    group = parent;
  }
  return scopes;
}

// Project only identifiers, labels, structural context and anchor locations. The graph itself, source
// excerpts, claims and possible permission fields never enter the exported context.
export function selectContext(input, seeds, { maxElements = 32, maxBytes = LIMIT } = {}) {
  if (!Array.isArray(seeds) || !seeds.length || seeds.length > 8) failure('INVALID_TASK_SELECTION');
  const index = indexGraph(input), views = new Map(graphsOf(input).map(view => [viewIdOf(view), view]));
  const elements = [], related = [], omitted = [], included = new Set();
  const add = (ref, reason, execution) => {
    const key = keyOf(ref);
    if (included.has(key)) {
      if (reason === 'seed') failure('DUPLICATE_TASK_SELECTION');
      return;
    }
    const item = execution ?? index.find(ref);
    if (!item) failure('UNKNOWN_TASK_ELEMENT');
    included.add(key);
    const row = { ...ref, reason, readOnly: true, anchors: index.anchorsOf(ref).map(location) };
    if (typeof item.label === 'string') row.label = item.label;
    if (item.kind) row.type = item.kind;
    if (ref.kind === 'edge') {
      Object.assign(row, { source: item.source, target: item.target });
      if (item.evidence) row.evidence = item.evidence;
      if (item.order != null) row.order = item.order;
      if (item.replyTo) row.replyTo = item.replyTo;
      const scopes = scopesFor(views.get(ref.viewId), item.id);
      if (scopes.length) row.scopes = scopes;
    }
    if (execution) Object.assign(row, { participantId: item.participantId, startId: item.start.edgeId, endId: item.end.edgeId });
    elements.push(row);
  };

  for (const seed of seeds) {
    if (!seed || !['node', 'edge'].includes(seed.kind) || typeof seed.id !== 'string' ||
        typeof seed.viewId !== 'string' || Object.keys(seed).sort().join(',') !== 'id,kind,viewId') failure('INVALID_TASK_SELECTION');
    add({ viewId: seed.viewId, kind: seed.kind, id: seed.id }, 'seed');
  }
  for (const seed of seeds) {
    const { viewId, kind } = seed, view = views.get(viewId), item = index.find(seed);
    const addEdge = (edge, reason) => {
      add({ viewId, kind: 'edge', id: edge.id }, reason);
      for (const id of [edge.source, edge.target]) add({ viewId, kind: 'node', id }, 'endpoint');
    };
    if (kind === 'edge') addEdge(item, 'endpoint');
    if (view.meta.diagramType === 'sequence' && kind === 'edge') {
      const callId = item.replyTo ?? item.id;
      const call = index.find({ viewId, kind, id: callId });
      if (!call) failure('UNKNOWN_TASK_ELEMENT');
      addEdge(call, 'call');
      for (const edge of view.edges) if (edge.replyTo === callId) addEdge(edge, 'reply');
      for (const execution of view.executions ?? []) if (execution.start.edgeId === callId) {
        add({ viewId, kind: 'execution', id: execution.id }, 'execution', execution);
      }
    }
    if (view.meta.diagramType === 'flowchart') {
      const source = kind === 'edge' ? item.source : item.id;
      if (index.find({ viewId, kind: 'node', id: source })?.kind === 'decision') {
        for (const edge of view.edges) if (edge.source === source) addEdge(edge, 'branch');
      }
    }
  }

  const context = { elements, related, omitted };
  const checkSize = () => elements.length + related.length <= maxElements && bytes(context) <= maxBytes;
  if (!checkSize()) failure('REQUIRED_CONTEXT_TOO_LARGE');
  // Identical line ranges are read-only pointers, never a claim about program behavior.
  const candidates = new Map();
  for (const seed of seeds) for (const a of index.anchorsOf(seed)) {
    const { file, lineStart, lineEnd = lineStart } = a.source;
    const fingerprint = viewId => views.get(viewId).meta.sourceFiles?.[file];
    for (const b of index.at(file, lineStart, lineEnd - lineStart + 1)) {
      if (included.has(keyOf(b)) || b.source.lineStart !== lineStart || (b.source.lineEnd ?? b.source.lineStart) !== lineEnd) continue;
      if (fingerprint(seed.viewId) && fingerprint(b.viewId) && fingerprint(seed.viewId) !== fingerprint(b.viewId)) continue;
      const { viewId, kind, id } = b;
      const key = JSON.stringify([viewId, kind, id, b.role, b.badgeIndex]);
      candidates.set(key, { viewId, kind, id, role: b.role, reason: 'same-location', readOnly: true, anchors: [location(b)] });
    }
  }
  const entries = [...candidates.values()];
  for (const candidate of entries) {
    related.push(candidate);
    if (!checkSize()) { related.pop(); break; }
  }
  if (related.length < entries.length) {
    omitted.push({ reason: 'budget', omittedCount: entries.length - related.length });
    while (!checkSize() && related.length) { related.pop(); omitted[0].omittedCount++; }
    if (!checkSize()) failure('REQUIRED_CONTEXT_TOO_LARGE');
  }
  return context;
}

// No physical graph path or authority is inferred from a Viewer draft.
export async function createSelection(graph, { seeds, intent }) {
  if (typeof intent !== 'string' || !intent.trim() || intent.length > 1000) failure('INVALID_TASK_INTENT');
  const draft = {
    schema: 'qgf.selection/1', mode: 'code-and-review', selectionKind: 'element', includeSource: false,
    seeds, intent: intent.trim(), graphDigest: '0'.repeat(64), context: null
  };
  draft.context = selectContext(graph, seeds, { maxBytes: LIMIT - bytes(draft) + bytes(null) });
  draft.seeds = seeds.map(({ viewId, kind, id }) => ({ viewId, kind, id }));
  draft.graphDigest = await graphDigest(graph);
  return draft;
}
