import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const modeOf = stat => stat.mode & 0o111 ? '100755' : '100644';
const metadata = ({ file, mode, sha256 }) => ({ file, mode, sha256 });

// Keep filesystem paths out of diagnostics. The caller supplies the graph-relative location.
function withoutPaths(operation) {
  try { return operation(); }
  catch (error) {
    if (!error.syscall) throw error;
    throw Object.assign(new Error(`Cannot read source (${error.code})`), { code: error.code });
  }
}

function resolveRoot(repoRoot) {
  if (typeof repoRoot !== 'string' || !repoRoot.trim()) throw new Error('--repo-root must name a directory');
  const rootPath = path.resolve(repoRoot);
  return withoutPaths(() => {
    const root = fs.realpathSync(rootPath);
    const stat = fs.statSync(root);
    if (!stat.isDirectory()) throw new Error('--repo-root must name a directory');
    return { rootPath, root, stat };
  });
}

function resolveFile(root, name) {
  if (typeof name !== 'string' || path.isAbsolute(name) || path.win32.isAbsolute(name) ||
      /[\\\0]/.test(name) || name.split('/').includes('..')) {
    throw new Error('path must be repository-relative without parent traversal');
  }
  const file = fs.realpathSync(path.resolve(root, name));
  const relative = path.relative(root, file);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('path resolves outside --repo-root');
  }
  return file;
}

function readFile(root, file) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error('path must name a regular file');
  return sourceEntry(path.relative(root, file).split(path.sep).join('/'), modeOf(stat), fs.readFileSync(file));
}

// Working files and fixed Git blobs use identical UTF-8 and line-number rules.
export function sourceEntry(file, mode, input, blob) {
  const bytes = Buffer.from(input);
  if (bytes.includes(0)) throw Object.assign(new Error('source must be a UTF-8 text file'), { code: 'BINARY' });
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Object.assign(new Error('source must be a UTF-8 text file'), { code: 'INVALID_UTF8' }); }
  const lines = text ? text.split(/\r\n|\n|\r/) : [];
  if (/[\r\n]$/.test(text)) lines.pop();
  return Object.freeze({
    file, mode, sha256: hash(bytes), ...(blob === undefined ? {} : { blob, size: bytes.length }),
    text, lines: Object.freeze(lines), get bytes() { return Buffer.from(bytes); }
  });
}

/**
 * Share the first successful read of each working-tree file within one analysis.
 * read() exposes frozen lines and copies bytes on demand. manifest() contains only
 * relative paths, modes and SHA-256 of the raw bytes, independent of Git blob IDs.
 * assertUnchanged() rechecks the observed files without locking the working tree.
 * @param {string} repoRoot
 */
export function createSourceSnapshot(repoRoot) {
  const { rootPath, root, stat: original } = resolveRoot(repoRoot);
  const files = new Map(), aliases = new Map();

  function read(name) {
    if (aliases.has(name)) return files.get(aliases.get(name));
    const file = withoutPaths(() => resolveFile(root, name));
    if (!files.has(file)) files.set(file, withoutPaths(() => readFile(root, file)));
    aliases.set(name, file);
    return files.get(file);
  }

  function assertRoot(candidate) {
    const { root: resolved, stat } = resolveRoot(candidate);
    if (resolved !== root || stat.dev !== original.dev || stat.ino !== original.ino) {
      throw new Error('Source snapshot does not belong to --repo-root');
    }
  }

  // Re-resolve every spelling, but rehash each file just once. Do not refresh the cache.
  function assertUnchanged() {
    const checked = new Set();
    let location = '--repo-root';
    try {
      assertRoot(rootPath);
      for (const [name, file] of aliases) {
        location = name;
        if (resolveFile(root, name) !== file) throw new Error('Source alias changed');
        if (checked.has(file)) continue;
        const stat = fs.statSync(file), saved = files.get(file);
        if (!stat.isFile() || modeOf(stat) !== saved.mode || hash(fs.readFileSync(file)) !== saved.sha256) {
          throw new Error('Source content or mode changed');
        }
        checked.add(file);
      }
    } catch {
      throw Object.assign(new Error(`SOURCE_CHANGED: ${location}`), { code: 'SOURCE_CHANGED' });
    }
  }

  return {
    read, readLines: name => read(name).lines, assertRoot, assertUnchanged,
    manifest: () => [...files.values()].map(metadata).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  };
}
