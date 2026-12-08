'use strict';

const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

// npm install copies the extension version into the dependency lockfile.
const path = join(__dirname, '..', 'package-lock.json');
if (existsSync(path)) {
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  const rootPackage = lock.packages?.[''];
  if (lock.version !== undefined || rootPackage?.version !== undefined) {
    delete lock.version;
    delete rootPackage?.version;
    writeFileSync(path, JSON.stringify(lock, null, 2) + '\n');
  }
}
