import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const manifests = ['.codex-plugin', '.claude-plugin', '.qoder-plugin', '.cursor-plugin'];
const guides = ['docs/clients.md', 'docs/clients.zh-CN.md'];

test('the distributed package declares and ships its license notices', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-license-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  assert.equal(readJson(path.join(root, 'package.json')).license, 'MIT');
  const result = spawnSync('npm', ['pack', '--ignore-scripts', '--dry-run', '--json'], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, npm_config_cache: path.join(temp, 'npm-cache'), npm_config_offline: 'true' }
  });
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
  const [packed] = JSON.parse(result.stdout);
  assert.ok(packed.files.some(file => file.path === 'LICENSE'), 'Missing packaged file: LICENSE');
  assert.ok(packed.files.some(file => file.path === 'THIRD_PARTY_NOTICES.md'), 'Missing packaged file: THIRD_PARTY_NOTICES.md');
  const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8').trim();
  assert.match(notices, /Copyright \(c\) 2013-present Cole Bemis/, 'Missing Lucide upstream Feather MIT notice');
  const standaloneViewer = fs.readFileSync(path.join(root, 'skills/q-flow/assets/viewer-dist/index.html'), 'utf8');
  assert.ok(standaloneViewer.includes(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').trim()), 'Standalone viewer must embed the project license');
  assert.ok(standaloneViewer.includes(notices), 'Standalone viewer must embed the complete third-party notices');
});

test('the qgraphflow command forwards to the skill scripts with identical output and exit codes', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-cli-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/qgraphflow.mjs'), ...args], { cwd: temp, encoding: 'utf8' });
  const direct = (script, ...args) => spawnSync(process.execPath, [path.join(root, 'skills/q-flow/scripts', script), ...args], { cwd: temp, encoding: 'utf8' });
  const pkg = readJson(path.join(root, 'package.json'));
  assert.deepEqual(pkg.bin, { qgraphflow: 'bin/qgraphflow.mjs' });
  assert.deepEqual(pkg.engines, { node: '>=22' });
  for (const args of [[], ['--help'], ['-h']]) {
    const help = cli(...args);
    assert.equal(help.status, 0); assert.match(help.stdout, /^Usage: qgraphflow <command>/); assert.match(help.stdout, /validate/); assert.match(help.stdout, /generate/);
  }
  const unknown = cli('draw');
  assert.equal(unknown.status, 2); assert.match(unknown.stderr, /^Usage: qgraphflow <command>/);
  const valid = path.join(root, 'examples/jeepay/flowchart.graph.json'), invalid = path.join(temp, 'invalid.json');
  fs.writeFileSync(invalid, JSON.stringify({ meta: { title: 'Broken', sourceRef: 'test' }, nodes: [{ id: 'a', label: 'A', kind: 'unknown' }], edges: [] }));
  for (const args of [[valid, '--input-only'], [valid], [invalid, '--input-only'], ['--help']]) {
    const forwarded = cli('validate', ...args), expected = direct('validate-graph.mjs', ...args);
    assert.deepEqual([forwarded.status, forwarded.stdout, forwarded.stderr], [expected.status, expected.stdout, expected.stderr], args.join(' '));
  }
  assert.equal(direct('validate-graph.mjs', invalid, '--input-only').status, 1);
  const generated = cli('generate', valid, path.join(temp, 'out'));
  assert.equal(generated.status, 0, generated.stderr);
  assert.deepEqual(fs.readdirSync(path.join(temp, 'out')).sort(), ['diagram.svg', 'graph.json', 'index.html']);
  assert.match(cli('generate', valid, path.join(temp, 'out')).stderr, /Refusing to overwrite/);
});

test('the npmjs job publishes the verified Release tarball through trusted publishing, never a stored token', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-github-npm.yml'), 'utf8');
  const job = workflow.split('\n  npmjs:\n')[1];
  assert.ok(job, 'The npm workflow has an npmjs job');
  for (const line of [
    'id-token: write', 'registry-url: https://registry.npmjs.org', '(cd release && sha256sum --check --strict SHA256SUMS)',
    'npm publish "./release/qgraphflow-$VERSION.tgz" --provenance --access public',
    'npm pack "qgraphflow@$VERSION"', 'cmp "release/qgraphflow-$VERSION.tgz" "downloaded/qgraphflow-$VERSION.tgz"',
    'npx -y "qgraphflow@$VERSION" validate examples/jeepay/flowchart.graph.json --input-only', 'npx -y "qgraphflow@$VERSION" generate examples/jeepay/flowchart.graph.json'
  ]) assert.ok(job.includes(line), line);
  const away = job.indexOf('cd "$RUNNER_TEMP/npx"'), npx = job.indexOf('npx -y "qgraphflow@$VERSION"');
  assert.ok(away > 0 && away < npx, 'npx runs outside the checkout, whose own package.json would shadow the registry package');
  assert.doesNotMatch(workflow, /NPM_TOKEN|secrets\./, 'No stored npm token');
  assert.doesNotMatch(workflow, /qgraphflow\/examples\//, 'Examples are not packaged; read them from the checkout');
  assert.doesNotMatch(job, /NODE_AUTH_TOKEN|packages: write/);
  assert.ok(fs.existsSync(path.join(root, 'examples/jeepay/flowchart.graph.json')));
});

test('the npm workflow verifies a version already on npmjs.com instead of publishing it again, and prefills no version', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-github-npm.yml'), 'utf8');
  const job = workflow.split('\n  npmjs:\n')[1];
  const check = job.indexOf('npm view "qgraphflow@$VERSION" version'), publish = job.indexOf('npm publish "./release/');
  assert.ok(check > 0 && check < publish, 'The npmjs job checks npmjs.com before publishing');
  assert.ok(job.indexOf('cmp "release/qgraphflow-$VERSION.tgz"') > publish, 'The download comparison still follows the publish step');
  assert.doesNotMatch(workflow.split('\njobs:\n')[0], /^\s+default:/m, 'An old prefilled version could be published by accident');
});

test('the distributed plugin runs independently from its installed location', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qgraphflow-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const run = (command, args, cwd = root) => {
    const result = spawnSync(command, args, {
      cwd, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, npm_config_cache: path.join(temp, 'npm-cache'), npm_config_offline: 'true' }
    });
    assert.equal(result.status, 0, `${command}: ${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
    return result.stdout;
  };
  const pkg = readJson(path.join(root, 'package.json'));
  const viewer = readJson(path.join(root, 'skills/q-flow/assets/viewer/package.json'));
  const viewerLock = readJson(path.join(root, 'skills/q-flow/assets/viewer/package-lock.json'));
  assert.equal(viewer.version, pkg.version);
  assert.equal(viewerLock.version, pkg.version);
  assert.equal(viewerLock.packages[''].version, pkg.version);
  for (const directory of manifests) {
    const manifest = readJson(path.join(root, directory, 'plugin.json'));
    assert.equal(manifest.name, pkg.name, directory);
    assert.equal(manifest.version, pkg.version, directory);
  }
  const claudeMarket = readJson(path.join(root, '.claude-plugin/marketplace.json'));
  assert.equal(claudeMarket.name, 'supermax92');
  assert.equal(claudeMarket.plugins.length, 1);
  assert.equal(claudeMarket.plugins[0].name, pkg.name);
  assert.equal(claudeMarket.plugins[0].version, pkg.version);
  assert.equal(claudeMarket.plugins[0].source, './');

  // A clean source checkout has no ignored local marketplace or installed dependencies.
  const source = path.join(temp, 'source');
  const [preview] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--dry-run', '--json']));
  for (const file of [...preview.files.map(file => file.path), 'scripts/package.mjs']) {
    if (file.startsWith('.agents/')) continue;
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(source, file));
  }
  assert.ok(!fs.existsSync(path.join(source, '.agents')));
  const packed = JSON.parse(run(process.execPath, ['scripts/package.mjs', temp], source));
  assert.ok(!fs.existsSync(path.join(source, '.agents')), 'Packaging must not create local configuration');
  const archiveBefore = fs.readFileSync(path.join(temp, packed.filename));
  const repack = spawnSync(process.execPath, ['scripts/package.mjs', temp], { cwd: source, encoding: 'utf8' });
  assert.notEqual(repack.status, 0);
  assert.match(repack.stderr, /Refusing to overwrite/);
  assert.deepEqual(fs.readFileSync(path.join(temp, packed.filename)), archiveBefore);
  const files = new Set(packed.files.map(file => file.path));
  for (const required of [
    ...manifests.map(directory => `${directory}/plugin.json`),
    '.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json',
    'skills/q-flow/SKILL.md', 'skills/q-flow/agents/openai.yaml',
    'skills/q-flow/references/graph-schema.md', 'skills/q-flow/references/guided-intake.md',
    'skills/q-flow/references/layout-routing.md', 'skills/q-flow/references/review-workflows.md',
    'skills/q-flow/assets/viewer-dist/index.html',
    'skills/q-flow/assets/layout-dist/worker.mjs', 'skills/q-flow/assets/layout-dist/ELK-LICENSE.md',
    'skills/q-flow/scripts/compile-layout.mjs', 'skills/q-flow/scripts/compile-sequence.mjs',
    'skills/q-flow/assets/viewer/src/graph-validation.js', 'skills/q-flow/assets/viewer/src/layout-quality.js',
    'skills/q-flow/assets/viewer/src/graph-evidence.js',
    'skills/q-flow/assets/viewer/src/task-context.js',
    'skills/q-flow/scripts/source-snapshot.mjs',
    'skills/q-flow/scripts/diff-hunks.mjs', 'skills/q-flow/scripts/git-snapshot.mjs', 'skills/q-flow/scripts/revision-diff.mjs',
    'skills/q-flow/scripts/impact.mjs', 'skills/q-flow/scripts/impact-analysis.mjs', 'skills/q-flow/scripts/write-outputs.mjs',
    'skills/q-flow/scripts/task.mjs', 'skills/q-flow/scripts/task-review.mjs',
    'skills/q-flow/scripts/task-preview.mjs',
    'skills/q-flow/scripts/anchor-check.mjs',
    'skills/q-flow/scripts/verify-calls.mjs', 'skills/q-flow/scripts/java-calls.mjs', 'skills/q-flow/scripts/CallProbe.java',
    'skills/q-flow/scripts/java-impact.mjs',
    'skills/q-flow/scripts/generate-viewer.mjs', 'skills/q-flow/scripts/validate-graph.mjs',
    'skills/q-flow/assets/viewer/src/radix-colors.js',
    'skills/q-flow/assets/viewer/src/edge-routing.js', 'skills/q-flow/assets/viewer/src/diagrams/registry.js',
    'skills/q-flow/assets/viewer/src/export-svg.js', 'skills/q-flow/assets/viewer/src/node-svg.js',
    'README.md', 'README.en.md', ...guides, 'bin/qgraphflow.mjs'
  ]) assert.ok(files.has(required), `Missing packaged file: ${required}`);
  assert.ok(![...files].some(file => file.startsWith('examples/')), 'Example corpora stay in the repository');
  assert.ok(!files.has('docs/images/order-flow.svg'));
  // Fixed ELK runtime adds about 1.6MB; retain a bounded total install budget.
  assert.ok(packed.unpackedSize < 4_000_000, `Unexpected install size: ${packed.unpackedSize}`);
  assert.deepEqual([...files].filter(file => file.startsWith('skills/q-flow/references/')).sort(),
    [...['acceptance', 'evidence-sources', 'graph-common', 'graph-schema', 'guided-intake', 'layout-routing', 'review-workflows'], ...['architecture', 'class', 'dataflow', 'deployment', 'er', 'flowchart', 'sequence', 'state', 'usecase'].map(type => `types/${type}`), 'viewer-development', 'visual-contract']
      .map(name => `skills/q-flow/references/${name}.md`).sort());
  assert.ok(![...files].some(file => file.startsWith('docs/readme/') || /^docs\/clients\.(?!zh-CN)[^.]+\.md$/.test(file)), 'Only the Chinese and English READMEs and guides are published');
  for (const file of files) {
    assert.ok(!/(^|\/)(node_modules|\.git|\.idea|\.DS_Store)(\/|$)/.test(file), file);
    assert.ok(!/^(tests|openspec|docs\/(qa|qgraphflow|superpowers|references))\//.test(file), file);
    assert.ok(!/\.(tgz|zip|jar|class)$/.test(file), file);
    if (file.endsWith('.java')) assert.equal(file, 'skills/q-flow/scripts/CallProbe.java');
    assert.ok(!/\.(gif|mp4|test\.mjs|jsx)$/.test(file), file);
    assert.ok(!file.endsWith('browser-interactions.mjs'), file);
  }

  const installed = path.join(temp, '安装目录 with spaces');
  fs.mkdirSync(installed);
  run('tar', ['-xzf', path.join(temp, packed.filename), '-C', installed]);
  const plugin = path.join(installed, 'package');
  const codexMarket = readJson(path.join(plugin, '.agents/plugins/marketplace.json'));
  assert.deepEqual(codexMarket, {
    name: 'supermax92', interface: { displayName: 'QGraphFlow Local' },
    plugins: [{ name: pkg.name, source: { source: 'local', path: './' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }]
  });
  for (const document of ['README.md', 'README.en.md', ...guides]) {
    assert.deepEqual(fs.readFileSync(path.join(plugin, document)), fs.readFileSync(path.join(root, document)), document);
  }
  // Compare the shared payload, including transitive JS imports, with the source being packaged.
  for (const file of files) {
    if (file.startsWith('skills/')) {
      assert.deepEqual(fs.readFileSync(path.join(plugin, file)), fs.readFileSync(path.join(root, file)), file);
    }
  }
  const installedManifest = readJson(path.join(plugin, 'package.json'));
  fs.writeFileSync(path.join(temp, 'source.txt'), 'known bytes');
  run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { createSourceSnapshot } from './skills/q-flow/scripts/source-snapshot.mjs';
    import { compareSources } from './skills/q-flow/scripts/revision-diff.mjs';
    import { createSelection } from './skills/q-flow/assets/viewer/src/task-context.js';
    assert.equal(typeof createSelection, 'function');
    assert.equal(typeof compareSources, 'function');
    const snapshot = createSourceSnapshot(process.argv[1]);
    assert.deepEqual(snapshot.read('source.txt').bytes, Buffer.from('known bytes'));
    snapshot.assertUnchanged();
  `, temp], plugin);
  run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { enumerateAnchors, indexGraph } from './skills/q-flow/assets/viewer/src/graph-evidence.js';
    const node = { id: 'api', source: { file: 'A.java', lineStart: 1 } };
    const graph = { nodes: [node] };
    const [ref] = enumerateAnchors(graph);
    assert.equal(indexGraph(graph).find(ref), node);
  `], plugin);
  assert.deepEqual([installedManifest.bin, installedManifest.engines], [pkg.bin, pkg.engines], 'npx and npm resolve the command and the Node range');
  assert.match(run(process.execPath, ['bin/qgraphflow.mjs', 'validate', path.join(root, 'examples/jeepay/flowchart.graph.json'), '--input-only'], plugin), /"valid":true/);
  const graphPath = path.join(temp, '输入 graph.json');
  fs.copyFileSync(path.join(root, 'examples/jeepay/flowchart.graph.json'), graphPath);
  const scripts = path.join(plugin, 'skills/q-flow/scripts');
  const cli = path.join(plugin, 'bin/qgraphflow.mjs');
  assert.match(run(process.execPath, [cli,'impact','--help'],temp), /--comparison/);
  assert.match(run(process.execPath, [cli,'impact','--help'],temp), /--java-file/);
  assert.match(run(process.execPath, [cli,'task','--help'],temp), /--freeze-code/);
  assert.match(run(process.execPath, [cli,'task','review','--help'],temp), /--preview/);
  for (const command of ['validate', 'generate']) {
    assert.match(run(process.execPath, [cli, command, '--help'], temp), /--verify-calls/);
  }
  const verify = [cli, 'validate', graphPath, '--input-only', '--verify-calls'];
  assert.equal(JSON.parse(run(process.execPath, verify, temp)).claimVerification.counts.declared, 0);
  // The installed probe needs neither the checkout nor a Java project on disk.
  fs.writeFileSync(path.join(temp, 'Client.java'), 'import api.Pay; class Client { void run() { Pay p = null; p.pay(); } }');
  fs.writeFileSync(path.join(temp, 'Pay.java'), 'package api; interface Pay { void pay(); }');
  fs.writeFileSync(path.join(temp, 'Other.java'), 'package api; interface Other { void pay(); }');
  const graph = {
    meta: { title: 'Payments', sourceRef: 'test' },
    nodes: ['Client', 'Pay', 'Other'].map(id => ({
      id, label: id, kind: 'component', source: { file: id + '.java', lineStart: 1, kind: 'source' }
    })),
    edges: ['Other', 'Pay'].map(target => ({
      id: 'to' + target, source: 'Client', target, label: 'pay', kind: 'call', evidence: 'source',
      site: { file: 'Client.java', lineStart: 1 },
      claim: { kind: 'java.call', caller: 'run', callerArity: 0, method: 'pay', arity: 0 }
    }))
  };
  const calls = path.join(temp, '调用 claims.json');
  fs.writeFileSync(calls, JSON.stringify(graph));
  const verifyCalls = [cli, 'validate', calls, '--input-only', '--verify-calls', '--repo-root', temp];
  const missing = spawnSync(process.execPath, verifyCalls, { cwd: temp, encoding: 'utf8', env: { ...process.env, PATH: '' } });
  assert.equal(missing.status, 0, missing.stderr);
  const codes = json => JSON.parse(json).claimVerification.items.map(item => item.code);
  assert.deepEqual(codes(missing.stdout), ['JDK_UNAVAILABLE', 'JDK_UNAVAILABLE']);
  const actual = codes(run(process.execPath, verifyCalls, temp));
  if (process.env.QGF_TEST_REQUIRE_JDK === '1' || !actual.every(code => code === 'JDK_UNAVAILABLE')) {
    assert.deepEqual(actual, ['RECEIVER_MISMATCH', 'DECLARATION_MATCH']);
  }
  run(process.execPath, [path.join(scripts, 'validate-graph.mjs'), graphPath, '--input-only'], temp);
  const output = path.join(temp, '项目输出');
  const args = [path.join(scripts, 'generate-viewer.mjs'), graphPath, output];
  run(process.execPath, args, temp);
  assert.deepEqual(fs.readdirSync(output).sort(), ['diagram.svg', 'graph.json', 'index.html'], 'the installed package renders SVG without a build');
  run(process.execPath, [path.join(scripts, 'generate-viewer.mjs'), path.join(root, 'examples/jeepay/collection.graph.json'), path.join(temp, 'jeepay')], temp);
  assert.equal(readJson(path.join(temp, 'jeepay/graph.json')).diagrams.length, 9);
  const before = fs.readdirSync(output).map(file => fs.readFileSync(path.join(output, file)));
  const again = spawnSync(process.execPath, args, { cwd: temp, encoding: 'utf8', timeout: 30_000 });
  assert.equal(again.status, 1, again.stderr);
  assert.match(again.stderr, /exist|overwrite|force/i);
  fs.readdirSync(output).forEach((file, index) => assert.deepEqual(fs.readFileSync(path.join(output, file)), before[index]));

  const zip = path.join(temp, packed.zip);
  const zippedFiles = run('unzip', ['-Z1', zip]).split('\n');
  assert.deepEqual(zippedFiles.filter(file => file && !file.endsWith('/')).sort(), [...files].sort(), 'ZIP and TGZ must contain the same files');
  assert.deepEqual(JSON.parse(run('unzip', ['-p', zip, '.agents/plugins/marketplace.json'])), codexMarket);
  for (const directory of manifests) assert.ok(zippedFiles.includes(`${directory}/plugin.json`));
  for (const guide of guides) assert.ok(zippedFiles.includes(guide), guide);
  assert.ok(!zippedFiles.some(file => file.startsWith('package/')), 'ZIP must start at the plugin root');

  const localConfig = path.join(source, '.agents/plugins/marketplace.json');
  fs.mkdirSync(path.dirname(localConfig), { recursive: true });
  fs.writeFileSync(localConfig, '{"name":"private-developer-marketplace"}');
  fs.writeFileSync(path.join(source, '.agents/plugins/private.json'), '{"private":true}');
  const dirtyOutput = path.join(temp, 'with-local-config');
  const dirty = JSON.parse(run(process.execPath, ['scripts/package.mjs', dirtyOutput], source));
  assert.equal(fs.readFileSync(localConfig, 'utf8'), '{"name":"private-developer-marketplace"}');
  assert.deepEqual(dirty.files.map(file => file.path), packed.files.map(file => file.path));
  assert.deepEqual(JSON.parse(run('tar', ['-xOf', path.join(dirtyOutput, dirty.filename), 'package/.agents/plugins/marketplace.json'])), codexMarket);
  assert.deepEqual(JSON.parse(run('unzip', ['-p', path.join(dirtyOutput, dirty.zip), '.agents/plugins/marketplace.json'])), codexMarket);

  const prepare = path.join(root, 'scripts/prepare-github-npm.mjs');
  const originalRuntime = new Map([...files].map(file => [file, fs.readFileSync(path.join(plugin, file))]));
  const manifestBefore = fs.readFileSync(path.join(plugin, 'package.json'));
  for (const version of ['wrong-version', '999.999.999']) {
    const invalid = spawnSync(process.execPath, [prepare, plugin, version], { encoding: 'utf8' });
    assert.notEqual(invalid.status, 0);
    assert.deepEqual(fs.readFileSync(path.join(plugin, 'package.json')), manifestBefore);
  }
  const sourceBefore = fs.readFileSync(path.join(root, 'package.json'));
  const wrongDirectory = spawnSync(process.execPath, [prepare, root, pkg.version], { encoding: 'utf8' });
  assert.notEqual(wrongDirectory.status, 0);
  assert.deepEqual(fs.readFileSync(path.join(root, 'package.json')), sourceBefore);
  run(process.execPath, [prepare, plugin, pkg.version]);
  const expectedNpm = { ...pkg, name: '@supermax92/qgraphflow', publishConfig: { registry: 'https://npm.pkg.github.com' } };
  delete expectedNpm.scripts;
  assert.deepEqual(readJson(path.join(plugin, 'package.json')), expectedNpm);
  const [scoped] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temp], plugin));
  assert.deepEqual(scoped.files.map(file => file.path).sort(), [...files].sort(), 'npm must retain every runtime file, including hidden client metadata');
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-github-npm.yml'), 'utf8');
  const publishCommand = workflow.match(/^\s+run: (npm publish .+)$/m)?.[1];
  assert.ok(publishCommand, 'The workflow must expose its explicit npm publish command');
  fs.mkdirSync(path.join(temp, 'publish'));
  fs.copyFileSync(path.join(temp, scoped.filename), path.join(temp, 'publish', scoped.filename));
  const publishOutput = JSON.parse(run('env', [`VERSION=${pkg.version}`, 'bash', '-e', '-c', `${publishCommand} --dry-run --json`], temp));
  // npm 11 (bundled with Node 24) keys `npm publish --json` by package name; npm 10 prints the package itself.
  const published = publishOutput['@supermax92/qgraphflow'] ?? publishOutput;
  assert.equal(published.name, '@supermax92/qgraphflow');
  assert.equal(published.version, pkg.version);
  assert.deepEqual(published.files.map(file => file.path).sort(), [...files].sort());
  const npmjsCommand = workflow.split('\n  npmjs:\n')[1].match(/^\s+(npm publish .+)$/m)?.[1];
  assert.ok(npmjsCommand, 'The npmjs job must expose its explicit npm publish command');
  fs.mkdirSync(path.join(temp, 'release'));
  fs.copyFileSync(path.join(temp, packed.filename), path.join(temp, 'release', packed.filename));
  // Provenance needs the Actions OIDC token; the dry run proves npm reads the path as the local Release tarball.
  const npmjsOutput = JSON.parse(run('env', [`VERSION=${pkg.version}`, 'bash', '-e', '-c', `${npmjsCommand.replace(' --provenance', '')} --dry-run --json`], temp));
  assert.equal((npmjsOutput.qgraphflow ?? npmjsOutput).version, pkg.version);
  const npmInstall = path.join(temp, 'npm-installed');
  run('npm', ['install', '--prefix', npmInstall, '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', path.join(temp, scoped.filename)], temp);
  const npmPlugin = path.join(npmInstall, 'node_modules/@supermax92/qgraphflow');
  for (const file of files) {
    assert.deepEqual(fs.readFileSync(path.join(npmPlugin, file)), fs.readFileSync(path.join(plugin, file)), file);
    if (file !== 'package.json') assert.deepEqual(fs.readFileSync(path.join(npmPlugin, file)), originalRuntime.get(file), file);
  }
  run(process.execPath, [path.join(npmPlugin, 'skills/q-flow/scripts/generate-viewer.mjs'), path.join(root, 'examples/jeepay/flowchart.graph.json'), path.join(temp, 'npm-graph')], temp);
  assert.deepEqual(fs.readdirSync(path.join(temp, 'npm-graph')).sort(), ['diagram.svg', 'graph.json', 'index.html']);
});
