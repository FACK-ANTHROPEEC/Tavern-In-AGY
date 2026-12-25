import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Updates all 4 version fields enforced by tests/version-mismatch.test.ts in one go.
const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('用法: node scripts/bump-version.mjs <x.y.z 或 x.y.z-beta.n>');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function updateJson(relPath) {
  const full = path.join(root, relPath);
  const json = JSON.parse(fs.readFileSync(full, 'utf8'));
  json.version = version;
  fs.writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

updateJson('package.json');
updateJson('plugin/plugin.json');

const backendPath = path.join(root, 'src', 'agy', 'mcp-server.ts');
const backend = fs.readFileSync(backendPath, 'utf8');
if (!/export const RUNTIME_VERSION = '[^']+';/.test(backend)) throw new Error('未找到 RUNTIME_VERSION');
fs.writeFileSync(
  backendPath,
  backend.replace(/export const RUNTIME_VERSION = '[^']+';/, `export const RUNTIME_VERSION = '${version}';`),
  'utf8',
);

const uiPath = path.join(root, 'src', 'ui', 'App.tsx');
const ui = fs.readFileSync(uiPath, 'utf8');
if (!/const UI_VERSION = '[^']+';/.test(ui)) throw new Error('未找到 UI_VERSION');
fs.writeFileSync(uiPath, ui.replace(/const UI_VERSION = '[^']+';/, `const UI_VERSION = '${version}';`), 'utf8');

console.log(`已将 package.json、plugin/plugin.json、RUNTIME_VERSION、UI_VERSION 统一为 ${version}`);
