import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const pluginTarget = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'tavern-in-agy');

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Source path not found: ${src}`);
  }
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

console.log(`Installing TavernInAGY plugin to: ${pluginTarget}`);
fs.mkdirSync(pluginTarget, { recursive: true });

// Clean stale agents/skills before copying so renamed manifests never linger.
// Antigravity keeps these files open while it is running, which makes the delete fail with a
// trash/lock error. That must NOT abort the install: `copyRecursive` overwrites in place, so we
// degrade to a warning and still refresh every manifest.
for (const sub of ['agents', 'skills']) {
  const dir = path.join(pluginTarget, sub);
  if (fs.existsSync(dir)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn(
        `[warn] Could not clean ${sub}/ (${err?.code || err?.message || err}); overwriting in place.`,
      );
    }
  }
}

// 1. Copy plugin manifests, skills, assets
copyRecursive(path.join(projectRoot, 'plugin'), pluginTarget);

// 2. Copy compiled dist/ (backend + singlefile UI)
const distSrc = path.join(projectRoot, 'dist');
if (!fs.existsSync(distSrc)) {
  console.error('Error: dist/ not found. Run `npm run build` first.');
  process.exit(1);
}
copyRecursive(distSrc, path.join(pluginTarget, 'dist'));

// 3. Copy package.json (for ESM "type": "module") and sync runtime node_modules
const srcPkgPath = path.join(projectRoot, 'package.json');
const targetPkgPath = path.join(pluginTarget, 'package.json');
let prevDepsJson = '';
try {
  if (fs.existsSync(targetPkgPath)) {
    const prevPkg = JSON.parse(fs.readFileSync(targetPkgPath, 'utf8'));
    prevDepsJson = JSON.stringify(prevPkg.dependencies ?? {});
  }
} catch {
  prevDepsJson = '';
}
const nextPkg = JSON.parse(fs.readFileSync(srcPkgPath, 'utf8'));
const nextDeps = nextPkg.dependencies ?? {};
const nextDepsJson = JSON.stringify(nextDeps);
fs.copyFileSync(srcPkgPath, targetPkgPath);

const nodeModulesTarget = path.join(pluginTarget, 'node_modules');
const nodeModulesSrc = path.join(pluginTarget === projectRoot ? '' : projectRoot, 'node_modules');
const tmpRoot = path.resolve(os.tmpdir()).toLowerCase();
const isInTempDir =
  projectRoot.toLowerCase().startsWith(tmpRoot) ||
  /(?:^|[\\/])(tmp|temp)(?:[\\/]|$)/i.test(projectRoot);
const forceCopy = process.argv.includes('--copy') || isInTempDir;

// Detect broken/dangling symlink or stale real node_modules directory when dependencies change
let targetIsSymlink = false;
try {
  const lstat = fs.lstatSync(nodeModulesTarget);
  targetIsSymlink = lstat.isSymbolicLink();
  if (targetIsSymlink && (!fs.existsSync(nodeModulesTarget) || forceCopy)) {
    fs.rmSync(nodeModulesTarget, { recursive: true, force: true });
    targetIsSymlink = false;
  }
} catch {
  // target does not exist yet
}

const hasMissingRuntimeDep =
  !targetIsSymlink &&
  fs.existsSync(nodeModulesTarget) &&
  Object.keys(nextDeps).some((dep) => !fs.existsSync(path.join(nodeModulesTarget, ...dep.split('/'))));

const needsRealDirResync =
  !targetIsSymlink &&
  fs.existsSync(nodeModulesTarget) &&
  (prevDepsJson !== nextDepsJson || hasMissingRuntimeDep);

if (needsRealDirResync && nodeModulesSrc && fs.existsSync(nodeModulesSrc)) {
  console.log('Detected updated/missing runtime dependencies in copied node_modules; syncing...');
  try {
    fs.rmSync(nodeModulesTarget, { recursive: true, force: true });
  } catch (err) {
    console.warn(
      `[warn] Could not remove old node_modules cleanly (${err?.code || err?.message || err}); overlaying in place.`,
    );
  }
}

if ((!fs.existsSync(nodeModulesTarget) || needsRealDirResync) && nodeModulesSrc && fs.existsSync(nodeModulesSrc)) {
  if (forceCopy || needsRealDirResync) {
    console.log('Copying node_modules for standalone safety...');
    copyRecursive(nodeModulesSrc, nodeModulesTarget);
  } else {
    try {
      fs.symlinkSync(nodeModulesSrc, nodeModulesTarget, 'junction');
      console.log('Linked node_modules via directory junction.');
    } catch {
      console.log('Symlink failed; copying node_modules...');
      copyRecursive(nodeModulesSrc, nodeModulesTarget);
    }
  }
}

console.log('Done! TavernInAGY plugin is installed and ready for Antigravity.');
