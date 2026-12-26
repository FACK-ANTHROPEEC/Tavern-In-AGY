import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  collectPackage,
  encodePackage,
  encodeZip,
  releaseName,
  releaseZipName,
  sha256,
} from '../lib/package.mjs';

const BACKEND_ENTRIES = [
  'mcp-server',
  'hook-pre-invocation',
  'hook-pre-tool-use',
  'hook-session-start',
  'hook-stop',
  'im-bridge-sidecar',
];

const PLUGIN_COPY_ITEMS = [
  'plugin.json',
  'hooks.json',
  'mcp_config.json',
  'agents',
  'assets',
  'skills',
  'sidecars',
];

const INSTALLER_COPY_FILES = [
  'install.ps1',
  'install.sh',
  'uninstall.ps1',
  'uninstall.sh',
  'scripts/install.mjs',
  'scripts/uninstall.mjs',
  'lib/atomic-fs.mjs',
  'lib/package.mjs',
  'lib/lifecycle.mjs',
  'lib/proxy-detect.mjs',
  'lib/proxy-fetch.mjs',
  'lib/activity-probe.mjs',
  'lib/update-manager.mjs',
  'scripts/update-worker.mjs',
];

function copyItem(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`拒绝打包符号链接: ${from}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from).sort()) {
      if (entry === '.DS_Store') continue;
      copyItem(path.join(from, entry), path.join(to, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function runUiBuild(projectRoot) {
  const npmExecPath = process.env.npm_execpath;
  const result = npmExecPath
    ? spawnSync(process.execPath, [npmExecPath, 'run', 'build:ui'], {
        cwd: projectRoot,
        stdio: 'inherit',
      })
    : spawnSync('npm run build:ui', {
        cwd: projectRoot,
        stdio: 'inherit',
        shell: true,
      });
  if (result.error || result.status !== 0) {
    throw new Error(`前端构建失败（exit ${result.status ?? result.error?.message}）`);
  }
}

function createQuickJsSyncOnlyPlugin(projectRoot) {
  return {
    name: 'quickjs-sync-only',
    setup(build) {
      build.onResolve({ filter: /^quickjs-emscripten$/ }, () => ({
        path: 'quickjs-emscripten-sync-shim',
        namespace: 'tavern-quickjs-shim',
      }));
      build.onLoad({ filter: /.*/, namespace: 'tavern-quickjs-shim' }, () => ({
        contents: [
          "import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';",
          "import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';",
          "export { shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';",
          'let singletonPromise;',
          'export function getQuickJS() {',
          '  return singletonPromise ?? (singletonPromise = newQuickJSWASMModuleFromVariant(RELEASE_SYNC));',
          '}',
        ].join('\n'),
        resolveDir: projectRoot,
        loader: 'js',
      }));
    },
  };
}

export function getBackendBundleOptions(projectRoot) {
  const root = path.resolve(projectRoot);
  return {
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    logLevel: 'warning',
    banner: {
      // Allow bundled CJS dependencies to require node builtins and read __dirname/__filename in ESM.
      // `var` redeclaration is safe when our own modules declare their own __dirname/__filename below.
      js: [
        "import { createRequire as __tavernCreateRequire } from 'node:module';",
        "import { fileURLToPath as __tavernFileURLToPath } from 'node:url';",
        "import { dirname as __tavernPathDirname } from 'node:path';",
        'const require = __tavernCreateRequire(import.meta.url);',
        'var __filename = __tavernFileURLToPath(import.meta.url);',
        'var __dirname = __tavernPathDirname(__filename);',
      ].join('\n'),
    },
    plugins: [createQuickJsSyncOnlyPlugin(root)],
    define: {
      __TAVERN_INLINE_VENDOR__: JSON.stringify({
        lodash: fs.readFileSync(path.join(root, 'node_modules', 'lodash', 'lodash.min.js'), 'utf8'),
        ejs: fs.readFileSync(path.join(root, 'node_modules', 'ejs', 'ejs.min.js'), 'utf8'),
      }),
    },
  };
}

export async function buildReleaseBundle({ projectRoot, buildUi = true, outDir } = {}) {
  const root = path.resolve(projectRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin', 'plugin.json'), 'utf8'));
  if (pkg.version !== manifest.version) {
    throw new Error(`版本不一致：package.json=${pkg.version}，plugin.json=${manifest.version}。请先统一版本号（可用 npm run bump:version）。`);
  }

  if (buildUi || !fs.existsSync(path.join(root, 'dist', 'ui', 'index.html'))) {
    runUiBuild(root);
  }

  const ownsWorkDir = !outDir;
  const prebuiltDir = outDir
    ? path.resolve(outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), `tavern-release-${pkg.version}-`));
  fs.rmSync(prebuiltDir, { recursive: true, force: true });
  fs.mkdirSync(prebuiltDir, { recursive: true });

  try {
    const { build } = await import('esbuild');
    const result = await build({
      ...getBackendBundleOptions(root),
      entryPoints: BACKEND_ENTRIES.map((name) => path.join(root, 'src', 'agy', `${name}.ts`)),
      outdir: path.join(prebuiltDir, 'dist', 'agy'),
      outbase: path.join(root, 'src', 'agy'),
      entryNames: '[name]',
      metafile: true,
    });

    // Surface esbuild warnings without failing unless something serious appears.
    for (const warning of result.warnings || []) {
      console.warn(`[esbuild warn] ${warning.text}`);
    }

    // QuickJS wasm is resolved by emscripten relative to its chunk's import.meta.url.
    const wasmSrc = path.join(
      root,
      'node_modules',
      '@jitl',
      'quickjs-wasmfile-release-sync',
      'dist',
      'emscripten-module.wasm',
    );
    fs.copyFileSync(wasmSrc, path.join(prebuiltDir, 'dist', 'agy', 'chunks', 'emscripten-module.wasm'));
    fs.copyFileSync(wasmSrc, path.join(prebuiltDir, 'dist', 'agy', 'emscripten-module.wasm'));

    copyItem(path.join(root, 'dist', 'ui'), path.join(prebuiltDir, 'dist', 'ui'));
    for (const item of PLUGIN_COPY_ITEMS) {
      copyItem(path.join(root, 'plugin', item), path.join(prebuiltDir, item));
    }
    for (const file of INSTALLER_COPY_FILES) {
      copyItem(path.join(root, file), path.join(prebuiltDir, file));
    }

    // Minimal package.json: ESM marker + version only, NO dependencies (no node_modules needed).
    fs.writeFileSync(
      path.join(prebuiltDir, 'package.json'),
      `${JSON.stringify({ name: 'tavern-in-agy', version: pkg.version, private: true, type: 'module' }, null, 2)}\n`,
      'utf8',
    );

    const projectJsonPath = path.join(root, 'project.json');
    const projectJson = fs.existsSync(projectJsonPath)
      ? JSON.parse(fs.readFileSync(projectJsonPath, 'utf8'))
      : { name: 'TavernInAGY', githubUrl: 'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY' };
    fs.writeFileSync(path.join(prebuiltDir, 'project.json'), `${JSON.stringify(projectJson, null, 2)}\n`, 'utf8');

    return collectPackage(prebuiltDir);
  } finally {
    if (ownsWorkDir) {
      fs.rmSync(prebuiltDir, { recursive: true, force: true });
    }
  }
}

export function writeReleaseArtifacts(bundle, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const bundleBytes = encodePackage(bundle);
  const zipBytes = encodeZip(bundle, `tavern-in-agy-v${bundle.version}`);
  const bName = releaseName(bundle.version);
  const zName = releaseZipName(bundle.version);
  fs.writeFileSync(path.join(outDir, bName), bundleBytes);
  fs.writeFileSync(path.join(outDir, `${bName}.sha256`), `${sha256(bundleBytes)}  ${bName}\n`);
  fs.writeFileSync(path.join(outDir, zName), zipBytes);
  fs.writeFileSync(path.join(outDir, `${zName}.sha256`), `${sha256(zipBytes)}  ${zName}\n`);
  return { bundle: bName, bundleSha256: `${bName}.sha256`, zip: zName, zipSha256: `${zName}.sha256` };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    const argv = process.argv.slice(2);
    const outFlag = argv.indexOf('--out');
    const outDir = outFlag >= 0
      ? path.resolve(argv[outFlag + 1])
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist-release');
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const bundle = await buildReleaseBundle({ projectRoot });
    const outputs = writeReleaseArtifacts(bundle, outDir);
    console.log(JSON.stringify({ version: bundle.version, files: bundle.files.length, outDir, ...outputs }, null, 2));
  } catch (error) {
    console.error(`构建发行包失败：${error.message}`);
    process.exitCode = 1;
  }
}
