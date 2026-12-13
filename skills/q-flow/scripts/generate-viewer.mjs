#!/usr/bin/env node

import { viewIdOf } from '../assets/viewer/src/view-identity.js';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { analyzeEvidence, diagramTypeOf, graphsOf, printCompositionReview, printViewReview, readAndValidateGraph, stampSourceFiles, layoutComposition } from './validate-graph.mjs';
import { compileGraphLayout } from './compile-layout.mjs';
import { requireDiagramQuality } from '../assets/viewer/src/layout-quality.js';
import { pageWithComparison, pageWithGraph } from '../assets/viewer/src/session-graph.js';
import { compareGraphs } from '../assets/viewer/src/graph-diff.js';
import { SVG_FILE, diagramSvgFiles } from '../assets/viewer/src/export-svg.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const shellPath = path.resolve(scriptDir, '../assets/viewer-dist/index.html');
const PAGE_OUTPUTS = ['index.html', 'graph.json'];

// Every output is staged first; the old ones and the stale ones (removed by this run) move into the staging backup,
// and any failure puts all of them back.
export function writeOutputs(outputDir, contents, stale = []) {
  const names = Object.keys(contents);
  fs.mkdirSync(outputDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(outputDir, '.qgraphflow-')), backedUp = [], installed = [];
  let keepBackup = false;
  try {
    for (const name of names) fs.writeFileSync(path.join(staging, name), contents[name]);
    for (const name of [...names, ...stale]) if (fs.existsSync(path.join(outputDir, name))) {
      fs.renameSync(path.join(outputDir, name), path.join(staging, `${name}.backup`)); backedUp.push(name);
    }
    for (const name of names) { fs.renameSync(path.join(staging, name), path.join(outputDir, name)); installed.push(name); }
  } catch (error) {
    const rollbackErrors = [];
    for (const name of installed) try { fs.unlinkSync(path.join(outputDir, name)); } catch (failure) { rollbackErrors.push(failure); }
    for (const name of backedUp) try { fs.renameSync(path.join(staging, `${name}.backup`), path.join(outputDir, name)); } catch (failure) { rollbackErrors.push(failure); }
    if (rollbackErrors.length) { keepBackup = true; throw new AggregateError([error, ...rollbackErrors], `Output rollback failed; original backups retained in ${staging}`); }
    throw error;
  } finally { if (!keepBackup) fs.rmSync(staging, { recursive: true, force: true }); }
}

// Every view is compiled before anything is judged, so one run names every failing view instead of the first one only.
// A single failure is rethrown untouched; several are combined, their diagnostics concatenated and candidates and routing reports keyed by view identity.
export async function compileViews(graphs, compile) {
  const compiled = [], failures = [];
  for (const graph of graphs) {
    try { compiled.push(await compile(graph)); } catch (error) { failures.push({ graph, error }); }
  }
  if (failures.length === 1) throw failures[0].error;
  if (failures.length) {
    const phase = failures.some(({ error }) => error.phases?.semantic?.status === 'failed') ? 'semantic' : 'geometry';
    throw Object.assign(new Error(failures.map(({ error }) => error.message).join('\n\n')), {
      phases: { semantic: { status: phase === 'semantic' ? 'failed' : 'passed' }, geometry: { status: phase === 'semantic' ? 'not-checked' : 'failed' }, rendering: { status: 'not-checked' } },
      diagnostics: failures.flatMap(({ error }) => error.diagnostics ?? []),
      candidates: Object.fromEntries(failures.filter(({ error }) => error.candidates).map(({ graph, error }) => [viewIdOf(graph), error.candidates])),
      failedViews: failures.map(({ graph }) => viewIdOf(graph)),
      routingReports: Object.fromEntries(failures.filter(({ error }) => error.routingReport).map(({ graph, error }) => [viewIdOf(graph), error.routingReport]))
    });
  }
  return compiled;
}

// The earlier version for --compare: a file, or the input graph as stored at a git revision of its repository. A graph
// with no such version (not committed yet, or outside git) is generated without a comparison.
function earlierGraph(value, inputPath) {
  if (fs.existsSync(value) && fs.statSync(value).isFile()) return JSON.parse(fs.readFileSync(value, 'utf8'));
  const file = fs.realpathSync(inputPath), dir = path.dirname(file);
  const top = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) { console.warn(`--compare ${value}: not a file, and ${inputPath} is not in a git repository; generating without a comparison`); return null; }
  const shown = spawnSync('git', ['-C', dir, 'show', `${value}:${path.relative(top.stdout.trim(), file).split(path.sep).join('/')}`], { encoding: 'utf8', maxBuffer: 256 << 20 });
  if (shown.status !== 0) { console.warn(`--compare ${value}: ${inputPath} has no version at that revision; generating without a comparison`); return null; }
  return JSON.parse(shown.stdout);
}

const USAGE = `Usage: node generate-viewer.mjs <graph.json> <output-directory> [options]
  --repo-root <dir>     verify every node source (file, line range, symbol) against this working tree
  --verify-calls        report declared Java calls (with --repo-root and JDK 17+); conflicts are informational
  --layout auto|preserve  auto (default) computes positions; preserve keeps authored geometry under the same gate
  --view <view-id>      auto-layout only this view; repeat for several; all other views must pass preserve
  --force               replace existing index.html / graph.json / diagram*.svg in the output directory (needs approval)
  --compare <file|rev>  mark what changed against an earlier version: a graph.json file, or a git revision of the input
                        (HEAD = as last committed); the page colors added and changed elements and lists removed ones
  --verbose             print the full receipt (layout candidates, folds, diagnostics) instead of one summary line
  -h, --help            this text
Writes index.html, graph.json and one SVG per view (diagram.svg, or diagram-<n>-<type>.svg for a collection).
Success prints one JSON line; failure prints the failing elements with rule, measurement and remediation.`;

async function main() {
  const { positionals: positional, values } = parseArgs({ allowPositionals: true, options: {
    force: { type: 'boolean' }, 'repo-root': { type: 'string' }, 'verify-calls': { type: 'boolean' },
    layout: { type: 'string', default: 'auto' }, view: { type: 'string', multiple: true }, compare: { type: 'string' },
    verbose: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false }
  } });
  const force = values.force;
  if (values.help) { console.log(USAGE); process.exit(0); }
  if (positional.length !== 2) {
    console.error(USAGE);
    process.exit(2);
  }

  const [inputPath, outputArg] = positional;
  const outputDir = path.resolve(outputArg);
  if (outputDir === path.parse(outputDir).root || outputDir === os.homedir()) throw new Error('Refusing broad output directory');
  const original = readAndValidateGraph(inputPath, { inputOnly: true });
  const earlier = values.compare === undefined ? null : earlierGraph(values.compare, inputPath);
  const selected = new Set(values.view ?? []), available = graphsOf(original).map(viewIdOf);
  if (selected.size && values.layout !== 'auto') throw new Error('--view requires --layout auto');
  const unknown = [...selected].filter(id => !available.includes(id));
  if (unknown.length) throw new Error(`Unknown view: ${unknown.join(', ')}; available views: ${available.join(', ')}`);
  const { graph: input, sourceEvidence, claimVerification, assertUnchanged } = analyzeEvidence(original, values['repo-root'], {
    pendingDrift: 'show', report: values['verify-calls'], verbose: values.verbose
  });
  const views = graphsOf(input);
  const pendingDrift = views.reduce((sum, graph) => sum + (Array.isArray(graph.meta?.sourceDrift) ? graph.meta.sourceDrift.length : 0), 0);
  if (pendingDrift) console.warn(`${pendingDrift} source change${pendingDrift === 1 ? '' : 's'} listed in meta.sourceDrift: the Viewer marks the named elements; validation fails until each item is resolved and deleted.`);
  const warnings = printCompositionReview(input, { print: false }); // already printed by the input validation step
  if (!fs.existsSync(shellPath)) throw new Error(`Viewer shell missing: ${shellPath}`);

  const inputAbsolute = path.resolve(inputPath);
  // Every SVG named by this tool is either rewritten or, when this run no longer produces it, removed: both need --force.
  const svgs = fs.existsSync(outputDir) ? fs.readdirSync(outputDir).filter(name => SVG_FILE.test(name)).sort() : [];
  const existing = [...PAGE_OUTPUTS.filter(name => {
    const outputPath = path.join(outputDir, name);
    return fs.existsSync(outputPath) && path.resolve(outputPath) !== inputAbsolute;
  }), ...svgs];
  if (existing.length && !force) throw new Error(`Refusing to overwrite: ${existing.join(', ')}; rerun with --force after approval`);
  const shell = fs.readFileSync(shellPath, 'utf8');
  if (!shell.includes('__CODEGRAPH_FLOW_DATA__')) throw new Error('Viewer shell data marker is missing');
  const compiled = await compileViews(views, item => compileGraphLayout(item, { layout: selected.size && !selected.has(viewIdOf(item)) ? 'preserve' : values.layout }));
  for (let i = 0; i < views.length; i++) if (selected.size && !selected.has(viewIdOf(views[i])) && !isDeepStrictEqual(compiled[i].graph, views[i])) throw new Error(`Unselected view ${viewIdOf(views[i])} requires migration; update it explicitly before changing this collection`);
  const quality = compiled.map(item => requireDiagramQuality(item.graph));
  const graph = Array.isArray(input.diagrams) ? { ...input, diagrams: compiled.map(item => item.graph) } : compiled[0].graph;
  // Record what the anchors point at now, so validate can later tell moved lines from changed code.
  if (values['repo-root'] !== undefined) stampSourceFiles(graph, values['repo-root']);
  const oversized = printViewReview(graph, { print: true }); // geometry exists only now; the input review could not see it
  const comparison = earlier && compareGraphs(earlier, graph);
  const contents = { 'index.html': comparison ? pageWithComparison(pageWithGraph(shell, graph), comparison) : pageWithGraph(shell, graph), 'graph.json': `${JSON.stringify(graph, null, 2)}\n` };
  for (const { name, svg } of diagramSvgFiles(graph)) contents[name] = svg;
  assertUnchanged();
  writeOutputs(outputDir, contents, svgs.filter(name => !Object.hasOwn(contents, name)));
  const files = Object.keys(contents);
  const graphs = graphsOf(graph);
  // One line on success: what was made and whether each gate passed. Candidates, folds and diagnostics stay out of the
  // model's context unless asked for with --verbose; failures still print their diagnostics through the catch below.
  const status = key => quality.every(item => item[key]?.status === 'passed') ? 'passed' : quality.some(item => item[key]?.status === 'failed') ? 'failed' : quality[0]?.[key]?.status ?? 'not-checked';
  const summary = {
    ...(claimVerification && { claimVerification }),
    nodes: graphs.reduce((sum, item) => sum + item.nodes.length, 0),
    edges: graphs.reduce((sum, item) => sum + item.edges.length, 0),
    groups: graphs.reduce((sum, item) => sum + (item.groups?.length ?? 0), 0),
    semantic: { status: status('semantic') }, geometry: { status: status('geometry') }, rendering: { status: status('rendering') },
    ...(warnings.length + oversized.length ? { warnings: warnings.length + oversized.length } : {})
  };
  // Preserve repairs are reported so the author can see which routes or rows changed without rendering the page.
  const repaired = compiled.flatMap((item, i) => item.report?.repair ? [{ view: viewIdOf(views[i]) ?? i, ...(item.report.repair.rows ? { rows: true } : { rerouted: item.report.repair.rerouted, moved: item.report.repair.movedNodeIds }) }] : []);
  if (repaired.length) summary.repaired = repaired;
  if (pendingDrift) summary.sourceDrift = pendingDrift;
  if (comparison) {
    const diffs = Object.values(comparison.views), total = key => diffs.reduce((sum, diff) => sum + diff[key].length, 0);
    summary.compare = { added: total('added'), changed: total('changed'), removed: total('removed'), ...(comparison.removedViews ? { removedViews: comparison.removedViews.length } : {}) };
  }
  const detail = values.verbose ? { layoutComposition: graphs.map(layoutComposition), layout: compiled.map(item => item.report), quality } : {};
  console.log(JSON.stringify(graphs.length === 1 && !Object.hasOwn(graph, 'diagrams')
    ? { generated: true, diagramType: diagramTypeOf(graphs[0]), outputDir, files, ...summary, ...detail, sourceEvidence }
    : { generated: true, diagramTypes: graphs.map(diagramTypeOf), diagrams: graphs.length, outputDir, files, ...summary, ...detail, sourceEvidence }));
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) try {
  await main();
} catch (error) {
  console.error(error.message);
  if (error.phases || error.candidates) console.error(JSON.stringify({ ...error.phases, ...(error.failedViews ? { failedViews: error.failedViews } : {}), diagnostics: error.diagnostics, candidates: error.candidates, ...(error.routingReport ? { routingReport: error.routingReport } : {}), ...(error.routingReports ? { routingReports: error.routingReports } : {}) }));
  process.exit(1);
}
