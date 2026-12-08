'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');

function installTagHook() {
  const root = resolve(__dirname, '..');
  if (process.env.CI || !existsSync(join(root, '.git'))) return;

  const options = { cwd: root, encoding: 'utf8' };
  const customHooks = spawnSync('git', ['config', '--get', 'core.hooksPath'], options);
  if (customHooks.status !== 1) return;

  const gitPath = execFileSync('git', ['rev-parse', '--git-path', 'hooks/reference-transaction'], options);
  const hookPath = resolve(root, gitPath.trimEnd());
  const header = '#!/bin/sh\n# Managed by tactik-vscode-csv-viewer\n';
  const previousHeader = '#!/bin/sh\n# Managed by CSV Dual Viewer\n';
  const nodePath = process.platform === 'win32' ? process.execPath.replaceAll('\\', '/') : process.execPath;
  const quotedNode = "'" + nodePath.replaceAll("'", "'\\''") + "'";
  const launcher = header +
    'if [ "$1" = committed ] && [ -f scripts/tag-transaction.sh ]; then\n' +
    `  exec sh scripts/tag-transaction.sh ${quotedNode}\n` +
    'fi\n';

  mkdirSync(dirname(hookPath), { recursive: true });
  try {
    writeFileSync(hookPath, launcher, { flag: 'wx', mode: 0o755 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!lstatSync(hookPath).isFile()) return;
    const existing = readFileSync(hookPath, 'utf8');
    if (!existing.startsWith(header) && !existing.startsWith(previousHeader)) return;
    if (existing !== launcher) writeFileSync(hookPath, launcher);
    chmodSync(hookPath, 0o755);
  }
}

installTagHook();
