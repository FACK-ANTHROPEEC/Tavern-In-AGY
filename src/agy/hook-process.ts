import { TavernStorage } from '../core/storage.js';
import { recordDiagnostic } from './runtime-diagnostics.js';

type Event = 'SessionStart' | 'PreInvocation' | 'PreToolUse' | 'Stop';
type HookResult = { injectSteps?: unknown[]; decision?: string; overwrite?: unknown };

// 四个钩子的标准输出必须只包含宿主协议结果。仅记录与酒馆有关的有效动作，
// 普通窗口的空结果和所有消息、工具载荷都不写入诊断。
export async function runHookProcess<T>(
  event: Event,
  handle: (payload: T, storage: TavernStorage) => HookResult | Promise<HookResult>,
): Promise<void> {
  let storage: TavernStorage | undefined;
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    storage = new TavernStorage();
    const start = Date.now();
    const input = Buffer.concat(chunks).toString('utf8').trim();
    const result = await handle(input ? JSON.parse(input) : {}, storage);
    const count = result.injectSteps?.length;
    const reason = count ? 'injected' : result.decision === 'continue' ? 'committed'
      : result.decision === 'deny' ? 'deny' : result.overwrite ? 'overwrite' : undefined;
    if (reason) recordDiagnostic(storage.rootDir, {
      source: 'hook', event, reason, count, durationMs: Date.now() - start,
      level: reason === 'deny' ? 'warn' : 'info',
    });
    process.stdout.write(JSON.stringify(result));
  } catch (error) {
    if (storage) recordDiagnostic(storage.rootDir, { source: 'hook', event, level: 'error', reason: 'exception', error });
    // 某个钩子失败不能中断宿主业务，保留各自的放行约定。
    process.stdout.write(event === 'PreToolUse' ? '{"decision":"allow"}' : '{}');
  }
}
