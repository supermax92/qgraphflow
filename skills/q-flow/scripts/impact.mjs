#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeImpact, renderImpact } from './impact-analysis.mjs';
import { writeOutputs } from './write-outputs.mjs';

const usage = `Usage: qgraphflow impact --repo-root <repository> --base <ref> --head <ref> --output <new-directory> [options]
  --graph <repo-path>              repeat for multiple committed diagrams, omit for a file-only report
  --comparison merge-base|direct   compare the common ancestor (default) or the requested base with head
  -h, --help                       this text
Writes impact.json and impact.md. A partial report exits 0. Usage and execution errors exit 2.`;

function main() {
  const {values} = parseArgs({options:{
    'repo-root':{type:'string'},base:{type:'string'},head:{type:'string'},output:{type:'string'},
    graph:{type:'string',multiple:true},comparison:{type:'string',default:'merge-base'},
    help:{type:'boolean',short:'h'}
  }});
  if (values.help) { console.log(usage); return; }
  if (['repo-root','base','head','output'].some(key=>!values[key]?.trim())) throw new Error(usage);
  const outputDir = path.resolve(values.output);
  if (fs.existsSync(outputDir)) throw new Error('Choose a new output directory. Existing files are never replaced.');
  const report = analyzeImpact({
    repoRoot:values['repo-root'],base:values.base,head:values.head,comparison:values.comparison,graphs:values.graph
  });
  const contents = {'impact.json':JSON.stringify(report,null,2)+'\n','impact.md':renderImpact(report)};
  fs.mkdirSync(path.dirname(outputDir),{recursive:true});
  fs.mkdirSync(outputDir); // Exclusive, even if another process won the race during analysis.
  try { writeOutputs(outputDir,contents); }
  catch (error) {
    try { fs.rmdirSync(outputDir); } catch { /* Keep any unexpected files. */ }
    throw error;
  }
  console.log(JSON.stringify({runId:report.runId,coverage:report.coverage,files:Object.keys(contents)}));
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode=2; }
