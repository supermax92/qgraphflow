import fs from 'node:fs';
import path from 'node:path';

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
