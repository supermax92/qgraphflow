import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sourceEntry } from './source-snapshot.mjs';

const oid = value => typeof value === 'string' && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(value);
const fail = (code, message) => { throw Object.assign(new Error(code + ': ' + message), { code }); };
const malformed = () => fail('GIT_ERROR', 'Invalid or incomplete Git response');

export function isRepoPath(file) {
  return typeof file === 'string' && !/^[a-z]:|[\\\0]/i.test(file) &&
    file.split('/').every(part => part && part !== '.' && part !== '..');
}

// Never consult the caller's index, replacement refs, worktree redirection or a remote.
function git(repoRoot, args, { input, maxBuffer = 32 << 20, optional = false } = {}) {
  if (typeof repoRoot !== 'string' || !repoRoot.trim()) fail('INVALID_ROOT', 'Expected a repository root');
  let cwd;
  try { cwd = fs.realpathSync(repoRoot); }
  catch { fail('INVALID_ROOT', 'Repository root unavailable'); }
  const result = spawnSync('git', ['--no-pager', '--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd, shell: false, timeout: 20_000, killSignal: 'SIGKILL', maxBuffer, input,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_CEILING_DIRECTORIES: path.dirname(cwd) }
  });
  if (['ETIMEDOUT','ENOBUFS'].includes(result.error?.code)) fail('GIT_LIMIT', 'Git time or output limit reached');
  if (optional && !result.error && result.status === 1) return null;
  if (result.error || result.status !== 0) fail('GIT_ERROR', 'Cannot read requested Git objects or history');
  return result.stdout;
}

export function resolveCommit(repoRoot, ref) {
  if (typeof ref !== 'string' || !ref || /^-|[\0\r\n:]/.test(ref)) fail('INVALID_REVISION', 'Expected a commit ref');
  const result = git(repoRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'], { optional: true });
  const value = result?.toString().trim();
  if (!oid(value)) fail('REVISION_MISSING', 'Commit unavailable, check the revision and local history');
  return value;
}

export function resolveComparison(repoRoot, requestedBase, requestedHead, comparison = 'merge-base') {
  if (!['merge-base', 'direct'].includes(comparison)) fail('INVALID_COMPARISON', 'Expected merge-base or direct');
  const base = resolveCommit(repoRoot, requestedBase), head = resolveCommit(repoRoot, requestedHead);
  let left = base;
  if (comparison === 'merge-base') {
    if (git(repoRoot, ['rev-parse', '--is-shallow-repository']).toString().trim() === 'true') {
      fail('SHALLOW_HISTORY', 'Fetch full history or explicitly select direct comparison');
    }
    const result = git(repoRoot, ['merge-base', '--all', base, head], { optional: true });
    if (!result) fail('NO_MERGE_BASE', 'The commits have no common ancestor');
    const bases = result.toString().trim().split('\n');
    if (!bases.every(oid)) malformed();
    if (bases.length !== 1) fail('AMBIGUOUS_MERGE_BASE', 'Multiple best common ancestors');
    left = bases[0];
  }
  return { requestedBase, requestedHead, base, head, left, comparison };
}

function decodePath(pair, key, bytes) {
  // A leading UTF-8 BOM belongs to the filename. Keep undecodable bytes lossless.
  try { pair[key] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch {
    pair[key + 'Base64'] = bytes.toString('base64');
    pair.pathError = 'INVALID_UTF8';
  }
}

export function listChanges(repoRoot, left, head) {
  if (!oid(left) || !oid(head)) fail('INVALID_REVISION', 'Expected two resolved commits');
  const data = git(repoRoot, ['diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--no-textconv',
    '--no-color', '--ignore-submodules=none', '-M50%', left, head, '--']);
  let offset = 0;
  const field = () => {
    const end = data.indexOf(0, offset);
    if (end <= offset) malformed();
    const value = data.subarray(offset, end);
    offset = end + 1;
    return value;
  };
  const changes = [];
  while (offset < data.length) {
    const meta = /^:([0-7]{6}) ([0-7]{6}) ([\da-f]+) ([\da-f]+) ([ADMRT])\d*$/.exec(field().toString());
    if (!meta || !oid(meta[3]) || !oid(meta[4])) malformed();
    const [, oldMode, newMode, oldBlob, newBlob, status] = meta;
    const pair = { status, oldPath: null, newPath: null, oldMode: status === 'A' ? null : oldMode,
      newMode: status === 'D' ? null : newMode, oldBlob: status === 'A' ? null : oldBlob, newBlob: status === 'D' ? null : newBlob };
    const first = field();
    if (status !== 'A') decodePath(pair, 'oldPath', first);
    if (status !== 'D') decodePath(pair, 'newPath', status === 'R' ? field() : first);
    changes.push(pair);
  }
  return changes;
}

export function createGitSnapshot(repoRoot, commit, { maxFileBytes = 2 << 20, maxReads = 4096, maxTotalBytes = 64 << 20 } = {}) {
  if (!oid(commit)) fail('INVALID_REVISION', 'Expected a resolved commit');
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 0) fail('FILE_LIMIT', 'Invalid file size limit');
  const entries = new Map();
  let reads = 0, total = 0;
  function read(file) {
    if (!isRepoPath(file)) fail('INVALID_PATH', 'Expected a repository-relative file');
    if (entries.has(file)) return entries.get(file);
    if (++reads > maxReads) fail('GIT_LIMIT', 'Too many source lookups in one snapshot');
    const data = git(repoRoot, ['ls-tree', '-zl', '--full-tree', commit, '--', file]);
    if (!data.length) fail('ENOENT', 'File missing in this revision');
    const tab = data.indexOf(9);
    if (tab < 0 || data.at(-1) !== 0 || !data.subarray(tab + 1, -1).equals(Buffer.from(file))) malformed();
    const [mode, type, blob, size] = data.subarray(0, tab).toString().split(/\s+/);
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) fail('UNSUPPORTED_MODE', 'Expected a regular file blob');
    if (!oid(blob) || !/^\d+$/.test(size)) malformed();
    if (+size > maxFileBytes) fail('FILE_LIMIT', 'File exceeds the configured size limit');
    if ((total += Number(size)) > maxTotalBytes) fail('GIT_LIMIT', 'Snapshot byte budget exhausted');
    const bytes = git(repoRoot, ['cat-file', '--batch'], { input: blob + '\n', maxBuffer: +size + 256 });
    const header = Buffer.from(blob + ' blob ' + size + '\n');
    if (!bytes.subarray(0, header.length).equals(header) || bytes.length !== header.length + +size + 1 || bytes.at(-1) !== 10) malformed();
    const entry = sourceEntry(file, mode, bytes.subarray(header.length, -1), blob);
    entries.set(file, entry);
    return entry;
  }
  return { commit, read, readLines: file => read(file).lines };
}
