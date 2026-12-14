#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeImpact, renderImpact, reviewNotes } from './impact-analysis.mjs';
import { writeOutputs } from './write-outputs.mjs';

const usage = `Usage: qgraphflow impact --repo-root <repository> --base <ref> --head <ref> --output <new-directory> [options]
  --graph <repo-path>              repeat for multiple committed diagrams, omit for a file-only report
  --comparison merge-base|direct   compare the common ancestor (default) or the requested base with head
  --java                           inspect changed Java guards in the selected commits using a local JDK
  --java-file <repo-path>          also inspect this head file for possible callers (repeat with --java)
  --review <notes.json>            check advice against the run ID and evidence IDs, exit 1 if rejected
  -h, --help                       this text
Writes impact.json and impact.md. A partial report exits 0. Usage and execution errors exit 2.`;

function main() {
  const {values} = parseArgs({options:{
    'repo-root':{type:'string'},base:{type:'string'},head:{type:'string'},output:{type:'string'},
    graph:{type:'string',multiple:true},comparison:{type:'string',default:'merge-base'},
    java:{type:'boolean'},'java-file':{type:'string',multiple:true},review:{type:'string'},
    help:{type:'boolean',short:'h'}
  }});
  if (values.help) { console.log(usage); return; }
  if (['repo-root','base','head','output'].some(key=>!values[key]?.trim())) throw new Error(usage);
  const outputDir = path.resolve(values.output);
  if (fs.existsSync(outputDir)) throw new Error('Choose a new output directory. Existing files are never replaced.');
  if (values['java-file'] && !values.java) throw new Error('--java-file requires --java');
  const report = analyzeImpact({
    java:values.java,javaFiles:values['java-file'],
    repoRoot:values['repo-root'],base:values.base,head:values.head,comparison:values.comparison,graphs:values.graph
  });
  if (values.review !== undefined) {
    let notes;
    try {
      const stat = fs.lstatSync(values.review);
      if (stat.isFile() && stat.size <= 128*1024) {
        notes = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(values.review)));
      }
    } catch { /* Missing or malformed advice must not discard machine evidence. */ }
    report.review = reviewNotes(report,notes);
    if (report.review.status==='rejected') {
      console.error(report.review.code);
      process.exitCode=1;
    }
  }
  const contents = {'impact.json':JSON.stringify(report,null,2)+'\n','impact.md':renderImpact(report)};
  fs.mkdirSync(path.dirname(outputDir),{recursive:true});
  fs.mkdirSync(outputDir); // Exclusive, even if another process won the race during analysis.
  try { writeOutputs(outputDir,contents); }
  catch (error) {
    try { fs.rmdirSync(outputDir); } catch { /* Keep any unexpected files. */ }
    throw error;
  }
  console.log(JSON.stringify({runId:report.runId,coverage:report.coverage,review:report.review?.status,files:Object.keys(contents)}));
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode=2; }
