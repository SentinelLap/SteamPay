#!/usr/bin/env node
// Creates .env from .env.example with a fresh AUTH_JWT_SECRET.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const examplePath = path.join(root, '.env.example');
const targetPath = path.join(root, '.env');
const force = process.argv.includes('--force');

if (!existsSync(examplePath)) {
  console.error('Missing .env.example');
  process.exit(1);
}

if (existsSync(targetPath) && !force) {
  console.log('.env already exists — pass --force to overwrite it.');
  process.exit(0);
}

const secret = randomBytes(32).toString('hex');
const contents = readFileSync(examplePath, 'utf8').replace(
  /^AUTH_JWT_SECRET=.*$/m,
  `AUTH_JWT_SECRET=${secret}`,
);

writeFileSync(targetPath, contents);
console.log('Wrote .env with a fresh AUTH_JWT_SECRET.');
