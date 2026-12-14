import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const probe = fileURLToPath(new URL('./CallProbe.java', import.meta.url));
const MiB = 1024 * 1024;
const empty = impact => ({ types: [], methods: [], calls: [], gaps: [], ...(impact && { guards: [] }) });
const natural = n => Number.isSafeInteger(n) && n >= 0;
// Syntax facts also cover unrelated declarations outside the narrower claim vocabulary.
const name = value => typeof value === 'string' && /^[\p{ID_Start}\p{Sc}\p{Pc}][\p{ID_Continue}\p{Sc}\p{Cf}]*$/u.test(value);
const qualified = value => typeof value === 'string' && value.split('.').every(name);
const span = ['line', 'column', 'endLine', 'endColumn'];
const fields = {
  gap: span,
  type: [...span, 'type', 'imports'],
  method: [...span, 'owner', 'method', 'arity', 'varargs'],
  call: [...span, 'owner', 'caller', 'callerArity', 'callerLine', 'method', 'arity',
    'receiver', 'receiverType', 'declarationLine'],
  error: ['line', 'code'],
  end: ['count']
};

const impactFields = {
  ...fields, type: [...fields.type, 'parent'], method: [...fields.method, 'signature'], call: [...fields.call, 'implicit'],
  guard: [...span, 'owner', 'method', 'arity', 'callerLine', 'scope', 'throwLine', 'exception',
    'conditionHash', 'blockEndLine', 'blockEndColumn', 'handlers']
};
const digest = value => typeof value === 'string' && /^[\da-f]{64}$/.test(value);

function valid(kind, fact, lines, impact) {
  const keys = (impact ? impactFields : fields)[kind];
  if (!Array.isArray(keys) || Object.keys(fact).length !== keys.length ||
      !keys.every(key => Object.hasOwn(fact, key))) return false;
  if (kind === 'end') return natural(fact.count);
  const { line, column, endLine, endColumn } = fact;
  if (kind === 'error') return natural(line) && line <= lines.length + 1 &&
    typeof fact.code === 'string' && /^compiler\.err\.[\w.-]+$/.test(fact.code);
  const within = (l, c) => natural(l) && l > 0 && l <= lines.length && natural(c) && c > 0 && c <= lines[l - 1].length;
  if (!within(line, column) || !within(endLine, endColumn) ||
      endLine < line || (line === endLine && endColumn < column)) return false;
  if (kind === 'gap') return true;
  if (kind === 'type') return qualified(fact.type) && Array.isArray(fact.imports) && fact.imports.every(qualified) &&
    (!impact || fact.parent === null || qualified(fact.parent));
  if (!qualified(fact.owner) || !name(fact.method) || !natural(fact.arity)) return false;
  if (kind === 'method') return typeof fact.varargs === 'boolean' && (!impact || digest(fact.signature));
  const { caller, callerLine, callerArity, receiver, receiverType, declarationLine } = fact;
  if (!natural(callerLine) || callerLine < 1 || callerLine > line) return false;
  if (kind === 'guard') {
    const { blockEndLine, blockEndColumn, handlers, throwLine, scope, exception } = fact;
    return ['method','try'].includes(scope) && (exception === null || name(exception)) && digest(fact.conditionHash) &&
      natural(throwLine) && throwLine >= line && throwLine <= endLine &&
      within(blockEndLine,blockEndColumn) && (blockEndLine > endLine || (blockEndLine === endLine && blockEndColumn > endColumn)) &&
      Array.isArray(handlers) && handlers.every(row => Array.isArray(row) && row.length === 3 && row.every(natural) &&
        row[0] >= blockEndLine && row[0] <= row[1] && row[1] <= lines.length &&
        (row[2] === 0 || (row[2] >= row[0] && row[2] <= row[1])));
  }
  return name(caller) && natural(callerArity) && (!impact || typeof fact.implicit === 'boolean') &&
    (receiver === null || name(receiver)) && (receiverType === null || qualified(receiverType)) &&
    (declarationLine === null ? receiverType === null
      : receiver !== null && natural(declarationLine) && declarationLine >= callerLine && declarationLine <= line);
}

// Do not expose partial results. Each file closes exactly once, with its fact count.
function decode(stdout, batch, impact) {
  if (!stdout.endsWith('\n')) return;
  const rows = stdout.slice(0, -1).split('\n');
  let header;
  try { header = JSON.parse(rows.shift()); }
  catch { return; }
  if (header?.kind !== 'start' || header.v !== 1 || Object.keys(header).length !== (impact ? 4 : 3) ||
      (impact && header.impact !== true) ||
      !natural(header.javaVersion) || header.javaVersion < 17) return;
  const entries = batch.map(({ text, lines }) => ({ lines: lines ?? text.split(/\r\n?|\n/), facts: empty(impact), count: 0 }));
  for (const row of rows) {
    let record;
    try { record = JSON.parse(row); }
    catch { return; }
    if (record?.v !== 1 || !natural(record.id) || record.id >= batch.length || typeof record.kind !== 'string') return;
    const { v, id, kind, ...fact } = record;
    const entry = entries[id];
    if (entry.done || !valid(kind, fact, entry.lines, impact)) return;
    if (kind === 'end') {
      if (fact.count !== entry.count) return;
      entry.done = true;
      continue;
    }
    if (entry.facts.error) return;
    if (kind === 'error') {
      if (entry.count) return;
      entry.facts.error = 'PARSE_ERROR';
    } else {
      entry.facts[kind + 's'].push(fact);
    }
    entry.count++;
  }
  if (entries.every(e => e.done)) return { javaVersion: header.javaVersion, results: entries.map(e => e.facts) };
}

function processError({ error, status, stderr = '' }) {
  if (error?.code === 'ENOENT') return 'JDK_UNAVAILABLE';
  if (error?.code === 'ETIMEDOUT') return 'PROBE_TIMEOUT';
  if (error?.code === 'ENOBUFS') return 'PROBE_LIMIT';
  if (!error && status === 0) return;
  const oldJava = /Unrecognized option: --(?:source|class-path)|invalid value for --source/i;
  const noCompiler = /source-file mode is not supported|Module jdk\.compiler not found|JDK_UNAVAILABLE|Unable to locate a Java Runtime/i;
  const noClasses = /(?:NoClassDefFoundError|ClassNotFoundException): (?:com[./]sun[./]source|javax[./]tools|com[./]sun[./]tools[./]javac)/;
  if (oldJava.test(stderr) || noCompiler.test(stderr) || noClasses.test(stderr)) return 'JDK_UNAVAILABLE';
  return 'PROBE_FAILED';
}

// The caller supplies unique snapshot records. Neither repo paths nor graph claims enter Java.
export function parseJava(records, {
  impact = false, spawn = spawnSync, timeoutMs = 20000, maxOutputBytes = 4 * MiB,
  maxFileBytes = MiB, maxBatchBytes = 8 * MiB, maxFiles = 128
} = {}) {
  const files = new Map();
  const batch = [];
  let total = 0;
  for (const record of records) {
    const bytes = Buffer.byteLength(record.text);
    if (bytes > maxFileBytes) files.set(record.file, { ...empty(impact), error: 'PROBE_LIMIT' });
    else {
      total += bytes;
      batch.push(record);
    }
  }
  function skipped(error) {
    for (const { file } of batch) files.set(file, { ...empty(impact), error });
    return { javaVersion: null, files };
  }
  if (!batch.length || total > maxBatchBytes || batch.length > maxFiles) return skipped('PROBE_LIMIT');
  const input = batch.map(({ text }, id) => id + '\t' + Buffer.from(text).toString('base64') + '\n').join('');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-probe-'));
  try {
    const args = ['-Dfile.encoding=UTF-8', '-Duser.language=en', '--class-path', cwd, '--source', '17', probe];
    if (impact) args.push('--impact');
    const child = spawn('java', args, {
      input, cwd, shell: false, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: maxOutputBytes,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        LANG: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
    });
    const error = processError(child);
    if (error) return skipped(error);
    const decoded = decode(child.stdout ?? '', batch, impact);
    if (!decoded) return skipped('PROBE_FAILED');
    batch.forEach(({ file }, id) => files.set(file, decoded.results[id]));
    return { javaVersion: decoded.javaVersion, files };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
