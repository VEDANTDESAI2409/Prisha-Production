'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const mode = process.argv[2] || 'backend';
const backendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(backendRoot, '..');

function hasPackage(rootDir, pkgSegments) {
  return fs.existsSync(path.join(rootDir, 'node_modules', ...pkgSegments));
}

function ensureDeps(rootDir, label, checks) {
  const ready = checks.every(seg => hasPackage(rootDir, seg));
  if (ready) return;
  console.log(`[ensure-build-deps] Installing ${label} dependencies (--include=dev) for build...`);
  execSync('npm ci --include=dev --no-audit --no-fund', {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development' },
  });
}

ensureDeps(backendRoot, 'backend', [
  ['express'],
  ['typescript'],
  ['@types', 'express'],
  ['@types', 'node'],
]);

if (mode === 'all') {
  ensureDeps(path.join(repoRoot, 'frontend'), 'frontend', [
    ['vite'],
    ['react'],
    ['typescript'],
  ]);
}
