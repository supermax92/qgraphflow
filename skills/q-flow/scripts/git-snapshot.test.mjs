import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGitSnapshot, isRepoPath, listChanges, resolveCommit, resolveComparison } from './git-snapshot.mjs';

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow 固定版本 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull }, stdio: 'pipe' }).trimEnd();
  const write = (name, content) => fs.writeFileSync(path.join(dir, name), content);
  git('init', '-q', '--template=', '--initial-branch=main');
  write('first', 'base\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { dir, git, write, base: git('rev-parse', 'HEAD') };
}

test('Git snapshots ignore the index, checkout, replace refs and inherited Git redirection', t => {
  const { dir, base, git, write } = repository(t);
  write('first', 'committed\n'); git('commit', '-qam', 'head');
  const head = git('rev-parse','HEAD');
  git('replace', base, head);
  write('first', 'staged\n'); git('add','first');
  write('first', 'dirty\n');
  const saved = process.env;
  t.after(() => { process.env = saved; });
  process.env = { ...saved, GIT_DIR: 'nowhere', GIT_WORK_TREE: 'nowhere', GIT_INDEX_FILE: 'nowhere' };
  assert.equal(resolveCommit(dir, 'HEAD'), head);
  assert.equal(resolveComparison(dir, base, head).left, base);
  const old = createGitSnapshot(dir, base), current = createGitSnapshot(dir, head);
  assert.deepEqual(old.read('first').lines, ['base']);
  assert.equal(current.read('first').text, 'committed\n');
  assert.equal(old.read('first'), old.read('first'));
  assert.equal(old.read('first').blob, git('--no-replace-objects', 'rev-parse', base + ':first'));
  assert.equal(git('show', ':first'), 'staged');
  assert.equal(fs.readFileSync(path.join(dir, 'first'), 'utf8'), 'dirty\n');
});

test('a merge base is unambiguous, explicit direct comparison needs no common history', t => {
  const { dir, base, git } = repository(t), tree = git('rev-parse', 'HEAD^{tree}');
  const commit = (name, ...parents) => git('commit-tree', tree, ...parents.flatMap(p => ['-p',p]), '-m', name);
  const a = commit('A', base), b = commit('B', base);
  assert.equal(resolveComparison(dir,a,b).left, base);
  assert.equal(resolveComparison(dir,a,b,'direct').left, a);
  const unrelated = commit('other');
  assert.throws(() => resolveComparison(dir,base,unrelated), {code:'NO_MERGE_BASE'});
  assert.throws(() => resolveComparison(dir,commit('AB',a,b),commit('BA',b,a)), {code:'AMBIGUOUS_MERGE_BASE'});
  assert.throws(() => resolveComparison(dir,a,b,'invalid'), {code:'INVALID_COMPARISON'});
  for (const bad of ['--help', '', 'missing', '0'.repeat(40)]) assert.throws(() => resolveCommit(dir,bad));
  fs.writeFileSync(path.join(dir,'.git','shallow'), base + '\n');
  assert.throws(() => resolveComparison(dir,a,b), {code:'SHALLOW_HISTORY'});
  assert.equal(resolveComparison(dir,a,b,'direct').left, a);
});

test('NUL-delimited changes preserve both paths, special characters, mode-only edits and missing sides', t => {
  const {dir, git, write} = repository(t);
  const name = '汉 字\tsecond\nline';
  for (const file of [name,'removed','exec','[star]*','\uFEFFfirst']) write(file, file + '\n');
  git('add','-A');
  git('commit','-qm','before');
  const left = git('rev-parse','HEAD');
  git('mv','--',name,'moved');
  git('rm','-q','--','removed');
  write('empty','');
  git('add','empty');
  git('update-index','--chmod=+x','exec');
  git('commit','-qm','after');
  const head = git('rev-parse','HEAD');
  const pairs = listChanges(dir,left,head);
  assert.equal(pairs.length,4);
  const changed = file => pairs.find(p => p.newPath === file);
  assert.equal(changed('moved').status,'R');
  assert.equal(changed('moved').oldPath,name);
  assert.equal(changed('moved').oldBlob,changed('moved').newBlob);
  const gone = pairs.find(p=>p.status === 'D');
  assert.deepEqual([gone.oldPath,gone.newPath,gone.newMode,gone.newBlob],['removed',null,null,null]);
  const created = changed('empty');
  assert.deepEqual([created.status,created.oldPath,created.oldMode,created.oldBlob],['A',null,null,null]);
  assert.equal(changed('exec').oldBlob,changed('exec').newBlob);
  assert.deepEqual([changed('exec').oldMode,changed('exec').newMode],['100644','100755']);
  const old = createGitSnapshot(dir,left), next = createGitSnapshot(dir,head);
  for (const file of [name,'[star]*','\uFEFFfirst']) assert.equal(old.read(file).bytes.toString(),file + '\n');
  assert.equal(next.read('exec').mode,'100755');
  assert.equal(next.read('moved').blob,old.read(name).blob);
  assert.deepEqual(next.read('empty').lines,[]);
  assert.throws(() => next.read('removed'), { code:'ENOENT' });
  assert.throws(() => createGitSnapshot(dir,left,{maxFileBytes:2}).read(name), {code:'FILE_LIMIT'});
});

test('invalid paths, links and submodules cannot become readable text', t => {
  const {dir, git, write, base} = repository(t);
  write('binary',Buffer.from([65,0]));
  write('bad',Buffer.from([255]));
  git('add','binary','bad');
  const blob = git('rev-parse',base+':first');
  git('update-index','--add','--cacheinfo','120000',blob,'link');
  git('update-index','--add','--cacheinfo','160000',base,'module');
  git('commit','-qm','non-files');
  const head = git('rev-parse','HEAD');
  const snapshot = createGitSnapshot(dir,head);
  for (const file of ['', '.', '..', '/etc', '../up', 'a/../up', 'a//b','a/./b','a/', 'a\0b','C:\\up','C:/up',null]) {
    assert.equal(isRepoPath(file),false);
    assert.throws(() => snapshot.read(file), {code:'INVALID_PATH'});
  }
  assert.throws(() => snapshot.read('binary'), {code:'BINARY'});
  assert.throws(() => snapshot.read('bad'), {code:'INVALID_UTF8'});
  for (const file of ['link','module']) assert.throws(() => snapshot.read(file), {code:'UNSUPPORTED_MODE'});
  assert.equal(listChanges(dir,base,head).length,4);
});

test('raw paths are losslessly represented even when a name is not UTF-8', t => {
  const {dir,git,base} = repository(t);
  const blob = git('rev-parse',base+':first'), name = Buffer.from([65,255,66]);
  execFileSync('git',['-C',dir,'update-index','-z','--index-info'],{
    input:Buffer.concat([Buffer.from('100644 ' + blob + '\t'),name,Buffer.from([0])])
  });
  const next = git('commit-tree',git('write-tree'),'-p',base,'-m','bad path');
  const [change] = listChanges(dir,base,next);
  assert.deepEqual([change.status,change.newPath,change.pathError,change.newPathBase64],['A',null,'INVALID_UTF8',name.toString('base64')]);
});

test('missing blob is never replaced with a file from the checkout', t => {
  const {dir,git,base} = repository(t);
  const blob = git('rev-parse',base+':first');
  const file = path.join(dir,'.git','objects',blob.slice(0,2),blob.slice(2));
  fs.renameSync(file, file + '.absent');
  try { assert.throws(() => createGitSnapshot(dir,base).read('first'), {code:'GIT_ERROR'}); }
  finally { fs.renameSync(file + '.absent',file); }
});

test('the snapshot budget also covers unchanged graph dependencies and unsuccessful lookups', t => {
  const {dir,base} = repository(t);
  const snapshot = createGitSnapshot(dir,base,{maxReads:1});
  assert.throws(()=>snapshot.read('not-present'),{code:'ENOENT'});
  assert.throws(()=>snapshot.read('first'),{code:'GIT_LIMIT'});
  assert.throws(()=>createGitSnapshot(dir,base,{maxTotalBytes:1}).read('first'),{code:'GIT_LIMIT'});
});
