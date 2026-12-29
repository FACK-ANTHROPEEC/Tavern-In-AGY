import fs from 'node:fs';
import path from 'node:path';
import {
  createDiagnostic, sanitizeDiagnostic, type DiagnosticInput, type RuntimeDiagnostic,
} from '../core/runtime-diagnostics.js';

const KEEP = 200;
const MAX_BYTES = 2048;
const filename = /^\d{13}-\d+-\d{10}\.json$/;
let sequence = 0;

function directory(root: string, create: boolean) {
  let dir = root;
  for (const part of ['logs', 'runtime']) {
    dir = path.join(dir, part);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // 日志只读写自己的子目录，不跟随符号链接或 junction 清理其他文件。
    if (!fs.lstatSync(dir).isDirectory()) return;
  }
  return dir;
}

function records(dir: string) {
  return fs.readdirSync(dir).filter(file => filename.test(file)).sort();
}

// MCP 服务与多个短命钩子可能同时写入。每条独占一个文件，避免读改写同一份数组
// 造成事件丢失；先写后清理，清理时另一个进程已删掉同一旧记录也不影响本次写入。
export function recordDiagnostic(root: string, input: DiagnosticInput): void {
  try {
    const entry = createDiagnostic(input);
    const json = JSON.stringify(entry);
    if (Buffer.byteLength(json) > MAX_BYTES) return;
    const dir = directory(root, true);
    if (!dir) return;
    const name = [String(entry.at).padStart(13, '0'), process.pid, String(++sequence).padStart(10, '0')].join('-') + '.json';
    fs.writeFileSync(path.join(dir, name), json, { flag: 'wx', mode: 0o600 });
    for (const old of records(dir).slice(0, -KEEP)) {
      try { fs.unlinkSync(path.join(dir, old)); } catch { /* 另一进程已清理或文件暂时被占用。 */ }
    }
  } catch { /* 只读目录、磁盘满等情况不得改变调用结果或钩子输出。 */ }
}

export function readDiagnostics(root: string): RuntimeDiagnostic[] {
  const entries: RuntimeDiagnostic[] = [];
  try {
    const dir = directory(root, false);
    if (!dir) return entries;
    for (const name of records(dir).slice(-KEEP)) {
      try {
        const file = path.join(dir, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) continue;
        const entry = sanitizeDiagnostic(JSON.parse(fs.readFileSync(file, 'utf8')));
        if (entry) entries.push(entry);
      } catch { /* 跳过损坏、尚未写完或被并发轮换的单条记录。 */ }
    }
  } catch { /* 尚无日志时返回空列表。 */ }
  return entries;
}
