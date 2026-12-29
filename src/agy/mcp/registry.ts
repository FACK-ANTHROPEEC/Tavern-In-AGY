import { z } from 'zod';
import {
  isChunkedRequestEnvelope, MCP_REQUEST_CHUNK_ACTION, MCP_RESPONSE_CHUNK_ACTION, type McpRequestReassembler,
} from '../../core/mcp-response-chunker.js';
import { recordDiagnostic } from '../runtime-diagnostics.js';

export const APP_ONLY_META = { ui: { visibility: ['app'] as const } };

type AppActionExtra = { signal: AbortSignal };
type AppActionResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

interface RegisteredAppAction {
  getSchema: () => z.ZodObject<z.ZodRawShape>;
  handler: (args: Record<string, unknown>, extra: AppActionExtra) => Promise<AppActionResult> | AppActionResult;
}

// 每个 MCP 服务实例拥有自己的表，避免不同数据目录共享上次挂载的处理器。
export function createAppActionRegistry() {
  const appActions = new Map<string, RegisteredAppAction>();

  // 侧栏专用操作从这里注册，UI 通过 callAppTool 调用。story_app_call 统一校验参数并处理大载荷分片。
  // 接入新操作前先查已有 action。多个入口共用的业务规则放在对应业务模块，避免各自实现。
  function registerAppAction<TShape extends z.ZodRawShape>(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema: TShape;
      _meta?: typeof APP_ONLY_META;
    },
    handler: (
      args: z.infer<z.ZodObject<TShape>>,
      extra: AppActionExtra,
    ) => Promise<AppActionResult> | AppActionResult,
  ) {
    let compiledSchema: z.ZodObject<z.ZodRawShape> | null = null;
    appActions.set(name, {
      getSchema: () => (compiledSchema ??= z.object(config.inputSchema)),
      handler: handler as RegisteredAppAction['handler'],
    });
  }
  return { appActions, registerAppAction };
}

export type RegisterAppAction = ReturnType<typeof createAppActionRegistry>['registerAppAction'];

// 桌面和 Companion 走同一条参数还原、校验与执行路径。只记录注册表中的操作名，
// 不把未知 action、Zod 问题描述、工具返回文本或代理响应体写入诊断。
export function createAppDispatcher(
  appActions: Map<string, RegisteredAppAction>,
  dataDir: string,
  requests: McpRequestReassembler,
  ensureReady: () => Promise<unknown>,
) {
  return async (action: string, params: Record<string, unknown> | undefined, signal: AbortSignal) => {
    const entry = appActions.get(action);
    if (!entry) {
      recordDiagnostic(dataDir, { source: 'mcp', event: 'action.failed', level: 'error', reason: 'unknown_action' });
      throw new Error(`Unknown app action: ${action}`);
    }
    let reason = 'initialization';
    try {
      let effective: unknown = params ?? {};
      const chunk = action === MCP_REQUEST_CHUNK_ACTION || action === MCP_RESPONSE_CHUNK_ACTION;
      // 即使子系统无法完成初始化，也应能读取本机最近的错误。
      if (!chunk && action !== 'story_app_get_runtime_diagnostics') await ensureReady();
      reason = 'validation';
      if (!chunk) {
        const envelope = isChunkedRequestEnvelope(params);
        if (envelope) effective = requests.consumeReassembled(envelope);
      }
      const parsed = entry.getSchema().parse(effective ?? {});
      reason = 'handler';
      const result = await entry.handler(parsed, { signal });
      if (result.isError) {
        recordDiagnostic(dataDir, { source: 'mcp', event: 'action.failed', level: 'error', action, reason: 'error_result' });
      }
      return result;
    } catch (error) {
      recordDiagnostic(dataDir, { source: 'mcp', event: 'action.failed', level: 'error', action, reason, error });
      throw error;
    }
  };
}
