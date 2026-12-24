import path from 'node:path';
import { tmpdir } from 'node:os';
import { uninstallPlugin } from '../lib/lifecycle.mjs';

function parseArgs(argv) {
  const opts = { home: undefined, purge: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--purge-data' || arg === '--purge') opts.purge = true;
    else if (arg === '--keep-settings' || arg === '--keep-data') opts.purge = false;
    else if (arg === '--home' && i + 1 < argv.length) opts.home = path.resolve(argv[++i]);
    else if (arg.startsWith('--home=')) opts.home = path.resolve(arg.slice(7));
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
try {
  // Must leave the plugin directory before deleting it (Windows cwd lock).
  process.chdir(tmpdir());
  const result = await uninstallPlugin({ home: opts.home, purge: opts.purge });

  if (opts.json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(result.unregistered
      ? 'TavernInAGY 已卸载并从 Antigravity 插件与 Sidecar 配置中注销。'
      : 'TavernInAGY 插件目录清理完成。');
    if (result.purged) {
      console.log('已按 --purge-data 清理插件数据目录中的角色卡与存档。');
    } else {
      console.log(`已保留你的角色卡、周目存档与设置，数据目录：${result.dataDir}`);
      console.log('（如确认以后不再使用，可手动删除上述目录，或重新执行卸载时加 --purge-data。）');
    }
    if (result.lockedPaths.length) {
      console.log('以下路径仍被其他进程占用（请先完全退出 Antigravity 并关闭位于该目录的终端，再手动删除）：');
      for (const p of result.lockedPaths) console.log(`- ${p}`);
    }
    for (const warning of result.warnings || []) {
      console.log(`提示：${warning}`);
    }
    console.log('重启 Antigravity 后卸载完全生效；你的原生聊天记录与其他插件不受影响。');
  }
} catch (error) {
  console.error(`卸载失败：${error.message}`);
  process.exitCode = 1;
}
