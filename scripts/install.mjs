import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPlugin } from '../lib/lifecycle.mjs';
import { decodePackage } from '../lib/package.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(here, '..');

function parseArgs(argv) {
  const opts = { home: undefined, bundlePath: undefined, sourceDir: defaultRoot, json: false, buildUi: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--home' && i + 1 < argv.length) opts.home = path.resolve(argv[++i]);
    else if (arg.startsWith('--home=')) opts.home = path.resolve(arg.slice(7));
    else if (arg === '--bundle' && i + 1 < argv.length) opts.bundlePath = path.resolve(argv[++i]);
    else if (arg.startsWith('--bundle=')) opts.bundlePath = path.resolve(arg.slice(9));
    else if (arg === '--source' && i + 1 < argv.length) opts.sourceDir = path.resolve(argv[++i]);
    else if (arg === '--skip-ui-build') opts.buildUi = false;
  }
  return opts;
}

function isSourceCheckout(dir) {
  return fs.existsSync(path.join(dir, 'src', 'agy', 'mcp-server.ts')) &&
    fs.existsSync(path.join(dir, 'scripts', 'build-release.mjs'));
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20) {
  console.error(`安装失败：需要 Node.js 20 或更高版本（当前 v${major}.${minor}）。`);
  process.exit(1);
}

const opts = parseArgs(process.argv.slice(2));
try {
  let result;
  if (opts.bundlePath) {
    const bundle = decodePackage(fs.readFileSync(opts.bundlePath));
    result = await installPlugin({ home: opts.home, bundle });
  } else if (isSourceCheckout(opts.sourceDir)) {
    // Source checkout: produce the SAME self-contained esbuild bundle used by GitHub Releases.
    // Never relies on node_modules junctions inside the installed plugin directory.
    const { buildReleaseBundle } = await import('./build-release.mjs');
    const bundle = await buildReleaseBundle({ projectRoot: opts.sourceDir, buildUi: opts.buildUi });
    result = await installPlugin({ home: opts.home, bundle });
  } else {
    // Extracted release ZIP (or an already-prebuilt package directory).
    result = await installPlugin({ home: opts.home, source: opts.sourceDir });
  }

  if (opts.json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(`已安装 TavernInAGY v${result.version} 到：${result.destination}`);
    console.log(`安装模式：${result.replacement === 'in-place' ? '原位安全覆盖' : '整目录原子替换'}${result.backup ? `（旧版本备份：${result.backup}）` : ''}`);
    console.log('插件为免 node_modules 独立包，不会修改或链接你的源码目录；个人角色卡、存档与设置均保留在 plugin_data 数据目录。');
    console.log('插件已在安装过程中重新启用，但安装过程没有关闭 Antigravity。');
    console.log('请前往 Antigravity 的「MCP Servers」刷新 tavern-in-agy 并重开右侧边栏（或直接重启 Antigravity）以加载新版本。');
  }
} catch (error) {
  console.error(`安装失败：${error.message}`);
  if (error.rolledBack) console.error('已自动回滚到旧版本插件。');
  else if (error.rollbackError) console.error(`自动回滚时遇到问题：${error.rollbackError}`);
  process.exitCode = 1;
}
