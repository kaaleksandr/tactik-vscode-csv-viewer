'use strict';

const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { applyEdits, modify } = require('jsonc-parser');
const compareDescending = require('semver/functions/rcompare');
const validVersion = require('semver/functions/valid');

process.chdir(resolve(__dirname, '..'));

function isVersion(value) {
  return typeof value === 'string' && /^\d/.test(value) && value === value.trim() && validVersion(value);
}

function versionFromCheckout() {
  const storedVersion = require('../package.json').version;
  if (!existsSync('.git')) return storedVersion;

  const tags = execFileSync('git', ['tag', '--points-at', 'HEAD', '--sort=refname', '--list', 'v*'], {
    encoding: 'utf8'
  });
  const versions = tags.split(/\r?\n/).map(tag => tag.slice(1)).filter(isVersion);
  if (versions.includes(storedVersion)) return storedVersion;
  return versions.sort(compareDescending)[0] ?? storedVersion;
}

function releaseVersion() {
  const tag = process.argv[2] ?? (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined);
  if (tag !== undefined) {
    if (!tag.startsWith('v') || !isVersion(tag.slice(1))) {
      throw new Error(`Invalid release tag "${tag}". Expected v followed by a semantic version.`);
    }
    return tag.slice(1);
  }
  const version = versionFromCheckout();
  if (!isVersion(version)) throw new Error('package.json must specify a semantic version.');
  return version;
}

const version = releaseVersion();

const manifest = readFileSync('package.json', 'utf8');
const updated = applyEdits(manifest, modify(manifest, ['version'], version, {}));
if (updated !== manifest) {
  writeFileSync('package.json', updated);
}
