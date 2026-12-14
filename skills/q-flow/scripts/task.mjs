#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { grantTask, prepareTask, reviewTask } from './task-review.mjs';

const usage = `Usage: qgraphflow task <command> [options]
  prepare --repo-root <dir> --base <commit> --graph <repo-path> --selection <file> --policy <file> --out <new-dir>
  review  --task <dir> --head <commit> --response <file> [--preview <new-dir>]
  grant   --task <dir> --head <commit> --request <number> --view <view-id> --kind node|edge --id <id> --field label --freeze-code

Prepare a private local record and a shareable task. Review committed changes only.
Grant one requested label after human review. Never edits a working tree graph.
Exit codes: 0 reviewed, 1 rejected, 2 usage or execution error, 3 needs review, 4 stale.`;

const required = {
  prepare:['repo-root','base','graph','selection','policy','out'],
  review:['task','head','response'],
  grant:['task','head','request','view','kind','id','field','freeze-code']
};

async function main([command,...args]) {
  if (!command || ['-h','--help'].includes(command) || args.includes('--help') || args.includes('-h')) {
    console.log(usage);
    return;
  }
  if (!Object.hasOwn(required,command)) throw new Error(usage);
  const keys = required[command];
  const options = Object.fromEntries(keys.map(key=>[key,{type:key==='freeze-code' ? 'boolean' : 'string'}]));
  if (command==='review') options.preview = {type:'string'};
  const {values} = parseArgs({args,options});
  if (keys.some(key=>!values[key])) throw new Error(usage);
  let result;
  if (command==='prepare') result = await prepareTask({...values,repoRoot:values['repo-root']});
  if (command==='grant') result = await grantTask({...values,viewId:values.view,request:Number(values.request),freezeCode:values['freeze-code']});
  if (command==='review') {
    if (values.preview!==undefined) {
      if (!values.preview) throw new Error(usage);
      const {previewTask} = await import('./task-preview.mjs');
      result = await previewTask(values);
    } else result = (await reviewTask(values)).report;
  }
  console.log(JSON.stringify(result));
  if (result.status==='pending') process.exitCode = 3;
}

try { await main(process.argv.slice(2)); }
catch (error) {
  const code = error.code ?? 'USAGE';
  console.error(JSON.stringify({code,message:error.message,...(error.changes && {changes:error.changes})}));
  process.exitCode = code.startsWith('STALE') ? 4 : code==='USAGE' || code.startsWith('ERR_PARSE_ARGS') || error.syscall ? 2 : 1;
}
