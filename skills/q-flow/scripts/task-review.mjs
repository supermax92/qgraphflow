import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createSelection, stableJson } from '../assets/viewer/src/task-context.js';
import { indexGraph } from '../assets/viewer/src/graph-evidence.js';
import { validateGraphInput } from '../assets/viewer/src/graph-validation.js';
import { graphsOf, viewIdOf } from '../assets/viewer/src/view-identity.js';
import { createGitSnapshot, isRepoPath, listChanges, resolveCommit } from './git-snapshot.mjs';
import { anchorIssue } from './anchor-check.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const digest = data => sha(stableJson(data));
const maxMessage = 64 << 10;
const maxGraph = 16 << 20;
const serialize = value => JSON.stringify(value, null, 2) + '\n';
const text = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
function requireThat(ok, code = 'BAD_RESPONSE', details = {}) {
  if (!ok) throw Object.assign(new Error(code), {code,...details});
}

function shape(value, keys, code) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), code);
}

// JSON.parse checks grammar. Scan valid string tokens as well, because a reviver cannot see
// duplicate properties, including keys spelled with different Unicode escapes.
function parse(bytes, code, depth) {
  let json, value;
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(json, (_, item) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error();
      return item;
    });
  } catch { requireThat(false, code); }
  const frames = [];
  for (const [token] of json.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[[\]{}]/gu)) {
    if (token === '{' || token === '[') {
      requireThat(frames.length < depth, 'LIMIT_EXCEEDED');
      frames.push(new Set());
    } else if (token === '}' || token === ']') frames.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1)), keys = frames.at(-1);
      requireThat(!keys.has(key), code);
      keys.add(key);
    }
  }
  return value;
}

function read(file, limit = maxMessage) {
  const stat = fs.lstatSync(file);
  requireThat(stat.isFile(), 'INVALID_PATH');
  requireThat(stat.size <= limit, 'LIMIT_EXCEEDED');
  const bytes = fs.readFileSync(file);
  requireThat(bytes.length <= limit, 'LIMIT_EXCEEDED');
  return bytes;
}

function save(file, data) {
  fs.writeFileSync(file, data, {flag:'wx', mode:0o600});
}

function unchanged(file, expected, limit) {
  let actual;
  try { actual = sha(read(file, limit)); } catch { /* includes missing and replaced files */ }
  requireThat(actual === expected, 'STALE_REVIEW');
}

function taskRoot(task) {
  const root = fs.realpathSync(task);
  for (const name of ['private','exchange','review']) {
    requireThat(fs.lstatSync(path.join(root,name)).isDirectory(), 'INVALID_PATH');
  }
  return root;
}

function readPolicy(bytes, graphPath) {
  const policy = parse(bytes, 'BAD_POLICY', 12);
  shape(policy, ['schema','codePaths'], 'SCOPE_UNRESOLVED');
  requireThat(policy.schema === 'qgf.policy/1' && Array.isArray(policy.codePaths), 'BAD_POLICY');
  requireThat(policy.codePaths.every(name => typeof name === 'string' && isRepoPath(name) &&
    !/[*?[\]]/.test(name) && name !== graphPath) && new Set(policy.codePaths).size === policy.codePaths.length, 'BAD_POLICY');
  return policy;
}

function graphAt(root, file) {
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute).split(path.sep).join('/');
  requireThat(isRepoPath(relative) && fs.realpathSync(absolute) === absolute, 'INVALID_PATH');
  return relative;
}

function question(record, grant) {
  const {taskId, base, graphDigest, policyDigest, selection, evidence} = record;
  const value = {
    ...selection, schema:'qgf.task/1', taskId, version:grant ? 2 : 1, base, graphDigest, policyDigest, evidence,
    codePaths: grant ? [] : record.codePaths, fields: grant ? [grant.field] : [],
    ...(grant && {frozenHead:grant.head, previous:grant.taskDigest, requestDigest:grant.responseDigest})
  };
  return {...value,taskDigest:digest(value)};
}

// Paths and snippets in the draft are untrusted. Recompute the visible set from the accepted graph.
// The source positions below identify the starting commit only. Revalidate at the reviewed head.
export async function prepareTask({repoRoot, base, graph: file, policy, selection, out}) {
  const root = fs.realpathSync(repoRoot);
  const relative = path.isAbsolute(file) ? path.relative(path.resolve(repoRoot),file) : file;
  requireThat(isRepoPath(relative.split(path.sep).join('/')),'INVALID_PATH');
  const graphPath = graphAt(root,relative);
  const bytes = read(path.join(root,graphPath),maxGraph);
  const graph = parse(bytes,'INVALID_GRAPH',128);
  requireThat(!validateGraphInput(graph,{inputOnly:true}).length,'INVALID_GRAPH');
  const draft = parse(read(selection),'BAD_SELECTION',32);
  const rebuilt = await createSelection(graph, draft);
  requireThat(rebuilt.graphDigest === draft.graphDigest, 'STALE_SELECTION');
  requireThat(stableJson(rebuilt) === stableJson(draft), 'BAD_SELECTION');
  requireThat(fs.lstatSync(policy).isFile(),'INVALID_PATH');
  const policyPath = fs.realpathSync(policy);
  const policyBytes = read(policyPath);
  const { codePaths } = readPolicy(policyBytes,graphPath);
  const start = resolveCommit(root,base);
  const snapshot = createGitSnapshot(root,start);
  const views = new Map(graphsOf(graph).map(view=>[viewIdOf(view),view]));
  const index = indexGraph(graph);
  const evidence = [], seen = new Set();
  for (const ref of [...rebuilt.context.elements,...rebuilt.context.related]) {
    for (const {source} of index.anchorsOf(ref)) {
      const {file,lineStart,lineEnd=lineStart} = source;
      const key = JSON.stringify([file,lineStart,lineEnd]);
      const entry = snapshot.read(file);
      const view = views.get(ref.viewId);
      const expected = view.meta.sourceFiles?.[file];
      if (expected !== undefined) requireThat(entry.blob === expected,'STALE_SOURCE');
      // Equal ranges may carry different symbols or pending drift across views.
      const issue = anchorIssue(view,ref,source,entry);
      requireThat(!issue,issue);
      if (seen.has(key)) continue;
      evidence.push({id:'E'+(evidence.length+1),file,lineStart,lineEnd,blob:entry.blob});
      seen.add(key);
    }
  }
  const record = {
    schema:'qgf.record/1',taskId:randomUUID(),repoRoot:root,base:start,
    graphPath,graphDigest:rebuilt.graphDigest,graphBytes:sha(bytes),policyPath,
    policyDigest:sha(policyBytes),codePaths,selection:rebuilt,evidence
  };
  const body = question(record);
  requireThat(Buffer.byteLength(serialize(body)) <= maxMessage, 'LIMIT_EXCEEDED');
  // A fresh task owns its directories. A failure never rolls back someone else's directory.
  fs.mkdirSync(out,{mode:0o700});
  try {
    for (const part of ['private','exchange','review']) fs.mkdirSync(path.join(out,part),{mode:0o700});
    save(path.join(out,'private/before.graph.json'),bytes);
    save(path.join(out,'private/record.json'),serialize(record));
    save(path.join(out,'exchange/task-1.json'),serialize(body));
  } catch (error) {
    fs.rmSync(out,{recursive:true,force:true});
    throw error;
  }
  return {status:'prepared',version:1,taskDigest:body.taskDigest,base:start,codePaths,seeds:rebuilt.seeds,evidence:evidence.length};
}

function checkRef(value, fields, index) {
  shape(value,['viewId','kind','id', ...fields]);
  requireThat(text(value.viewId) && ['node','edge'].includes(value.kind) && text(value.id));
  const item = index.find(value);
  requireThat(item);
  return item;
}

function inspectResponse(bytes, task, graph) {
  const reply = parse(bytes,'BAD_RESPONSE',12);
  shape(reply,['schema','taskDigest','decision','reason','evidence','requests','ops']);
  const {schema,taskDigest,decision,reason,evidence,requests,ops} = reply;
  requireThat(schema === 'qgf.response/1' && text(reason) && reason.length <= 2000);
  requireThat(taskDigest === task.taskDigest,'STALE_RESPONSE');
  requireThat(Array.isArray(evidence) && new Set(evidence).size === evidence.length &&
    evidence.every(id=>task.evidence.some(entry=>entry.id===id)));
  requireThat(Array.isArray(requests) && Array.isArray(ops));
  requireThat(['requestScope','requestContext','noChange','propose'].includes(decision));
  const requesting = decision === 'requestScope' || decision === 'requestContext';
  requireThat(requesting ? requests.length > 0 && requests.length <= 8 : requests.length === 0);
  requireThat(ops.length === (decision === 'propose' ? 1 : 0));
  const index = indexGraph(graph);
  for (const request of requests) {
    const scope = decision === 'requestScope';
    const item = checkRef(request,scope ? ['field'] : [],index);
    if (scope) requireThat(request.field === 'label' && text(item.label) && task.version === 1, 'SCOPE_DENIED');
  }
  if (!ops.length) return {reply,status: requesting ? 'pending' : 'noChange'};
  const [operation] = ops;
  const item = checkRef(operation,['op','before','after'],index);
  const {op,viewId,kind,id,before,after} = operation;
  requireThat(op === 'setLabel' && text(before) && text(after) && before !== after && after.length <= 256);
  requireThat(before === item.label &&
    isDeepStrictEqual(task.fields,[{viewId,kind,id,field:'label',before}]), 'FIELD_DENIED');
  const candidate = structuredClone(graph);
  const edited = indexGraph(candidate).find(operation);
  edited.label = after;
  requireThat(!validateGraphInput(candidate,{inputOnly:true}).length,'INVALID_CANDIDATE');
  edited.label = before;
  requireThat(isDeepStrictEqual(candidate,graph),'FIELD_DENIED');
  edited.label = after;
  return {reply,status:'proposed',candidate};
}

// Every path of every file pair is considered, including both sides of a rename. There is
// no method-level promise here. Reject type, mode and unsupported content changes explicitly.
function observedChanges(record,head) {
  const {repoRoot,base,codePaths} = record;
  const changes = listChanges(repoRoot,base,head);
  const left = createGitSnapshot(repoRoot,base), right = createGitSnapshot(repoRoot,head);
  const allowed = new Set(codePaths);
  for (const change of changes) {
    const {oldPath,newPath,oldMode,newMode,status,pathError} = change;
    const paths = [oldPath,newPath].filter(Boolean);
    const permitted = !pathError && ['M','A','D','R'].includes(status) && paths.length &&
      paths.every(file => allowed.has(file) && file !== record.graphPath) &&
      (!oldMode || !newMode || oldMode === newMode) && !(status === 'A' && newMode !== '100644');
    requireThat(permitted,'SCOPE_DENIED',{changes});
    try {
      if (oldPath) left.read(oldPath);
      if (newPath) right.read(newPath);
    } catch { requireThat(false,'SCOPE_UNRESOLVED',{changes}); }
  }
  return changes;
}

function saveReceipt(file, value) {
  const data = serialize(value);
  if (fs.existsSync(file)) unchanged(file,sha(data),maxGraph);
  else save(file,data);
}

async function inspectTask({task,head,response}) {
  const root = taskRoot(task);
  const recordFile = path.join(root,'private/record.json'), grantFile = path.join(root,'private/grant.json');
  const original = path.join(root,'private/before.graph.json');
  const recordBytes = read(recordFile,maxGraph), record = parse(recordBytes,'BAD_RECORD',64);
  const {repoRoot,base,graphPath,graphDigest,policyPath,policyDigest} = record;
  const before = read(original,maxGraph);
  requireThat(sha(before)===record.graphBytes,'STALE_GRAPH');
  const graph = parse(before,'BAD_RECORD',128);
  const locked = fs.existsSync(grantFile) ? read(grantFile) : null;
  const grant = locked && parse(locked,'BAD_RECORD',12);
  const questionBody = question(record,grant);
  const {taskDigest,version} = questionBody;
  const current = path.join(root,'exchange','task-'+version+'.json');
  const resolved = resolveCommit(repoRoot,head);
  if (grant) requireThat(resolved === grant.head,'STALE_HEAD');
  const responsePath = path.resolve(response);
  const bytes = read(responsePath), responseDigest = sha(bytes);
  async function assertCurrent() {
    requireThat(taskRoot(task) === root, 'STALE_REVIEW');
    unchanged(recordFile,sha(recordBytes),maxGraph);
    unchanged(original,record.graphBytes,maxGraph);
    unchanged(policyPath,policyDigest);
    unchanged(current,sha(serialize(questionBody)));
    unchanged(responsePath,responseDigest);
    if (locked) unchanged(grantFile,sha(locked));
    else requireThat(!fs.existsSync(grantFile),'STALE_REVIEW');
    unchanged(path.join(repoRoot,graphPath),record.graphBytes,maxGraph);
    requireThat(graphAt(repoRoot,graphPath)===graphPath,'STALE_GRAPH');
    requireThat(resolveCommit(repoRoot,head) === resolved,'STALE_HEAD');
  }
  await assertCurrent();
  requireThat(isDeepStrictEqual(readPolicy(read(policyPath),graphPath).codePaths,record.codePaths),'STALE_POLICY');
  const changes = observedChanges(record,resolved);
  const {reply,candidate,status} = inspectResponse(bytes,questionBody,graph);
  const binding = {taskDigest,responseDigest,version,base,head:resolved,graphDigest,policyDigest,
    ...(candidate && {candidateDigest:digest(candidate)})};
  const report = {status, binding, changes, coverage:'committed-files-only', businessTests:'not-run',
    decision:reply.decision, reason:reply.reason, evidence:reply.evidence, requests:reply.requests, ops:reply.ops};
  await assertCurrent();
  return {record,report,graph,candidate,assertCurrent};
}

// Serialize local decisions with grants. An append-only sequence makes superseded
// requests recognizable even if a previous response is submitted under a new name.
async function withDecisions(task, operation) {
  const root = taskRoot(task), dir = path.join(root,'private');
  const lock = path.join(dir,'decision.lock');
  fs.mkdirSync(lock,{mode:0o700});
  try {
    const entries = fs.readdirSync(dir).filter(name=>/^decision-\d+\.json$/.test(name)).sort();
    const decisions = entries.map(name=>parse(read(path.join(dir,name)),'BAD_RECORD',12));
    return await operation(root, decisions);
  } finally { fs.rmdirSync(lock); }
}

export async function reviewTask(options) {
  return withDecisions(options.task, async (root, decisions) => {
    const result = await inspectTask(options);
    const {report} = result, {binding,decision,reason,requests,evidence} = report;
    if (binding.version===1) {
      const id = digest({decision,reason,requests,evidence,taskDigest:binding.taskDigest});
      const latest = decisions.at(-1);
      if (decision==='requestScope' && latest?.id!==id) {
        requireThat(!decisions.some(entry=>entry.id===id),'STALE_RESPONSE');
      }
      if (latest?.responseDigest!==binding.responseDigest || latest.head!==binding.head) {
        const name = 'decision-'+String(decisions.length+1).padStart(8,'0')+'.json';
        save(path.join(root,'private',name),serialize({ ...binding,id,decision,response:path.resolve(options.response) }));
      }
    }
    saveReceipt(path.join(root,'review','review-'+digest(binding)+'.json'),report);
    return result;
  });
}

// Grant is a separate local action. Only a previously reviewed request may be selected.
// Granting a field freezes the reviewed commit. The original code diff remains auditable.
export async function grantTask(options) {
  return withDecisions(options.task,(root,decisions)=>grantCurrent(root,decisions.at(-1),options));
}

async function grantCurrent(root,ticket,{task,head,request,viewId,kind,id,field,freezeCode}) {
  const file = path.join(root,'private/grant.json');
  requireThat(!fs.existsSync(file),'STALE_GRANT');
  requireThat(freezeCode===true && Number.isSafeInteger(request) && request>=1, 'GRANT_MISMATCH');
  requireThat(ticket?.decision==='requestScope','STALE_GRANT');
  unchanged(ticket.response,ticket.responseDigest);
  // Recheck without recording a new decision. Grant must never reactivate an old request.
  const {record,report,graph,assertCurrent} = await inspectTask({task,head,response:ticket.response});
  requireThat(report.binding.head===ticket.head && report.binding.taskDigest===ticket.taskDigest &&
    report.binding.responseDigest===ticket.responseDigest,'STALE_REVIEW');
  const ref = {viewId,kind,id,field};
  requireThat(report.decision==='requestScope' && isDeepStrictEqual(report.requests[request-1],ref),'GRANT_MISMATCH');
  const target = indexGraph(graph).find(ref);
  const locked = {head:ticket.head,taskDigest:ticket.taskDigest,responseDigest:ticket.responseDigest,
    field:{...ref,before:target.label}};
  const body = question(record,locked);
  requireThat(Buffer.byteLength(serialize(body))<=maxMessage,'LIMIT_EXCEEDED');
  await assertCurrent();
  save(file,serialize(locked));
  try { save(path.join(root,'exchange/task-2.json'),serialize(body)); }
  catch (error) { fs.unlinkSync(file); throw error; }
  return {status:'granted',version:2,taskDigest:body.taskDigest,head:ticket.head,fields:body.fields,codePaths:[]};
}
