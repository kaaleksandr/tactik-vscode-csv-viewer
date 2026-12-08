'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('tagging HEAD updates the working copy and packaging honors the pushed tag', t => {
  const root = join(__dirname, '..');
  const cwd = mkdtempSync(join(tmpdir(), 'csv-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'scripts'));
  for (const file of ['package.json', 'package-lock.json', 'scripts/clean-lock-version.js', 'scripts/install-tag-hook.js',
    'scripts/tag-transaction.sh', 'scripts/sync-version.js']) {
    copyFileSync(join(root, file), join(cwd, file));
  }

  const env = {
    ...process.env,
    CI: '',
    GITHUB_REF_TYPE: '',
    GIT_CONFIG_GLOBAL: join(cwd, 'empty-git-config'),
    GIT_CONFIG_NOSYSTEM: '1',
    NODE_PATH: join(root, 'node_modules')
  };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const node = (...args) => execFileSync(process.execPath, args, { cwd, env, encoding: 'utf8' }).trim();
  const manifestPath = join(cwd, 'package.json');
  const lockPath = join(cwd, 'package-lock.json');
  const originalLock = readFileSync(lockPath, 'utf8');
  function checkVersion(expected) {
    assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).version, expected);
    assert.equal(readFileSync(lockPath, 'utf8'), originalLock);
    assert.equal(existsSync(join(cwd, 'version.js')), false);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = '1.2.3-beta.1';
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  node('scripts/sync-version.js');
  checkVersion(manifest.version);

  git('init', '--quiet', '--template=');
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'release@example.test');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Initial version');
  const initialCommit = git('rev-parse', 'HEAD');
  git('commit', '--quiet', '--allow-empty', '-m', 'Release changes');
  node('scripts/install-tag-hook.js');

  const hookPath = join(cwd, git('rev-parse', '--git-path', 'hooks/reference-transaction'));
  const launcher = readFileSync(hookPath, 'utf8');
  assert.ok(launcher.startsWith('#!/bin/sh\n# Managed by tactik-vscode-csv-viewer\n'));
  const customHook = '#!/bin/sh\n# Custom hook\n';
  writeFileSync(hookPath, customHook);
  node('scripts/install-tag-hook.js');
  assert.equal(readFileSync(hookPath, 'utf8'), customHook);
  writeFileSync(hookPath, '#!/bin/sh\n# Managed by CSV Dual Viewer\n');
  node('scripts/install-tag-hook.js');
  assert.equal(readFileSync(hookPath, 'utf8'), launcher);

  git('tag', 'v7.1.0');
  checkVersion('7.1.0');
  git('tag', '-a', 'v7.2.0', '-m', 'Annotated release');
  checkVersion('7.2.0');
  git('tag', 'v6.0.0', initialCommit);
  git('tag', '-d', 'v6.0.0');
  checkVersion('7.2.0');

  env.GITHUB_REF_TYPE = 'tag';
  env.GITHUB_REF_NAME = 'v7.1.0';
  node('scripts/sync-version.js');
  checkVersion('7.1.0');

  const lock = JSON.parse(originalLock);
  lock.version = '7.1.0';
  lock.packages[''].version = '7.1.0';
  writeFileSync(lockPath, JSON.stringify(lock, null, 2));
  node('scripts/clean-lock-version.js');
  assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), JSON.parse(originalLock));
});
