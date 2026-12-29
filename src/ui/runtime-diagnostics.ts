import { createDiagnostic, type DiagnosticInput, type RuntimeDiagnostic } from '../core/runtime-diagnostics';
import type { BootstrapData, HelperScriptSummary } from './app-model';

// 缓冲只属于当前侧栏页面。关闭页面即释放，不持有原始错误对象、脚本或聊天记录。
const entries: RuntimeDiagnostic[] = [];
const limit = 200;
let cursor = 0;
let enabled: RuntimeDiagnostic[] = [];
let helperNames = new Set<string>();

export function recordDiagnostic(input: DiagnosticInput) {
  entries[cursor] = createDiagnostic(input);
  cursor = (cursor + 1) % limit;
}

export function getRuntimeDiagnostics(): RuntimeDiagnostic[] {
  return [...entries.slice(cursor), ...entries.slice(0, cursor), ...enabled];
}

export function updateDiagnosticInventory(
  extensions: BootstrapData['managedExtensions'],
  global?: HelperScriptSummary[], preset?: HelperScriptSummary[], card?: HelperScriptSummary[],
) {
  const list: RuntimeDiagnostic[] = [];
  helperNames = new Set();
  let total = 0;
  function include(input: DiagnosticInput) {
    if (++total <= 50) list.push(createDiagnostic(input));
  }
  for (const ext of extensions ?? []) {
    if (ext.enabled) include({ source: 'extension', event: 'enabled', name: ext.id });
  }
  for (const [scope, scripts] of [['global', global], ['preset', preset], ['card', card]] as const) {
    for (const script of scripts ?? []) {
      if (!script.enabled) continue;
      if (script.name?.length <= 72 && helperNames.size < limit) helperNames.add(script.name);
      include({ source: 'helper', event: 'enabled', reason: scope, name: script.name });
    }
  }
  enabled = list;
  if (total > 50) enabled.push(createDiagnostic({ source: 'ui', event: 'inventory.omitted', count: total - 50 }));
}

export function recordScriptFailure(scriptName: string, detail?: string) {
  // iframe 消息中的名称也可能是脚本传入的任意文本，仅接受实际启用的名称。
  recordDiagnostic({
    source: 'helper', level: 'error', event: 'script.failed',
    name: helperNames.has(scriptName) ? scriptName : undefined,
    error: { name: detail?.match(/(?:^|\n)(\w+Error):/)?.[1], stack: detail },
  });
}

export function recordGenerationStage(
  stage: string, details: Pick<DiagnosticInput, 'count' | 'reason' | 'error' | 'name' | 'beforeCount'> & { source?: string } = {},
) {
  recordDiagnostic({
    source: details.source === 'helper' ? 'helper' : 'extension',
    event: stage, name: details.name, beforeCount: details.beforeCount,
    count: details.count, reason: details.reason, error: details.error,
    level: details.reason === 'aborted' ? 'warn' : details.reason ? 'error' : 'info',
  });
}
