import { graphsOf, viewIdOf } from './view-identity.js';

/** @typedef {{ viewId: string, kind: 'node'|'edge', id: string }} ElementRef */
/** @typedef {ElementRef & { role: 'source'|'site'|'badge', badgeIndex?: number,
 *   source: {file: string, lineStart: number, lineEnd?: number, symbol?: string},
 *   graphIndex: number, label: string, element: string }} Anchor */

/**
 * Walk the authored graph, retaining source objects as keys for drift realignment.
 * Keep the original badge / node / edge order and diagnostic names within each view.
 * @returns {Anchor[]}
 */
export function enumerateAnchors(input) {
  const anchors = [];
  graphsOf(input).forEach((graph, graphIndex) => {
    const viewId = viewIdOf(graph);
    const view = graph.meta?.viewId ?? graph.meta?.diagramType ?? `view ${graphIndex + 1}`;
    const prefix = `diagrams[${graphIndex}]`;
    graph.nodes.forEach(({ id, badges }, n) => {
      (badges ?? []).forEach(({ source }, badgeIndex) => {
        if (source) anchors.push({ viewId, kind: 'node', id, role: 'badge', badgeIndex, source, graphIndex,
          label: `${prefix}.nodes[${n}].badges[${badgeIndex}].source`, element: `${view} ${id} badge` });
      });
    });
    graph.nodes.forEach(({ id, source }, n) => {
      if (source) anchors.push({ viewId, kind: 'node', id, role: 'source', source, graphIndex,
        label: `${prefix}.nodes[${n}].source`, element: `${view} ${id}` });
    });
    (graph.edges ?? []).forEach(({ id, site }, n) => {
      if (site) anchors.push({ viewId, kind: 'edge', id, role: 'site', source: site, graphIndex,
        label: `${prefix}.edges[${n}].site`, element: `${view} ${id}` });
    });
  });
  return anchors;
}

/** @param {ElementRef} ref */
const keyOf = ({ viewId, kind, id }) => JSON.stringify([viewId, kind, id]);

/**
 * Index original nodes and edges, including folded edges and elements without anchors.
 * Rebuild after editing or realigning the input. File names are exact graph-relative paths.
 * @returns {{find: (ref: ElementRef) => object | undefined, anchorsOf: (ref: ElementRef) => Anchor[],
 *   at: (file: string, start: number, count: number) => Anchor[]}}
 */
export function indexGraph(input) {
  const views = new Set(), elements = new Map(), files = new Map();
  for (const graph of graphsOf(input)) {
    const viewId = viewIdOf(graph);
    if (views.has(viewId)) throw new Error(`Duplicate view id "${viewId}"`);
    views.add(viewId);
    for (const [kind, items] of [['node', graph.nodes], ['edge', graph.edges ?? []]]) {
      for (const item of items) {
        const key = keyOf({ viewId, kind, id: item.id });
        if (elements.has(key)) throw new Error(`Duplicate ${kind} id "${item.id}" in view "${viewId}"`);
        elements.set(key, { item, anchors: [] });
      }
    }
  }
  for (const anchor of enumerateAnchors(input)) {
    elements.get(keyOf(anchor)).anchors.push(anchor);
    const { file } = anchor.source;
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(anchor);
  }
  return {
    find: ref => elements.get(keyOf(ref))?.item,
    anchorsOf: ref => elements.get(keyOf(ref))?.anchors.slice() ?? [],
    // A zero-line change has no overlap, even inside a multi-line source span.
    at(file, start, count) {
      if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(count) || count < 0) {
        throw new RangeError('Expected a positive start line and a non-negative line count, both safe integers');
      }
      if (!count) return [];
      const end = start + (count - 1);
      if (!Number.isSafeInteger(end)) throw new RangeError('Last line exceeds the safe integer range');
      return (files.get(file) ?? []).filter(({ source }) =>
        source.lineStart <= end && (source.lineEnd ?? source.lineStart) >= start);
    }
  };
}
