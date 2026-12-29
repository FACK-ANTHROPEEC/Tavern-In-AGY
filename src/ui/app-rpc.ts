import { recordDiagnostic } from './runtime-diagnostics';
import type { App } from '@modelcontextprotocol/ext-apps';
import {
  isChunkedResponseEnvelope,
  MCP_REQUEST_CHUNK_ACTION,
  MCP_RESPONSE_CHUNK_ACTION,
  reassembleChunkedResponse,
  splitParamsIntoRequestChunks,
  type ChunkReadPayload,
} from '../core/mcp-response-chunker';

export type AppToolResult = Awaited<ReturnType<App['callServerTool']>>;
export type AppCallOptions = Parameters<App['callServerTool']>[1];

export interface AppRpcClient {
  callServerTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: AppCallOptions,
  ): Promise<AppToolResult>;
}

const REQUEST_CHUNK_CONCURRENCY = 4;

function extractToolErrorText(res: AppToolResult | undefined, fallback: string): string {
  const found = res?.content?.find(
    (c): c is Extract<NonNullable<AppToolResult['content']>[number], { type: 'text' }> =>
      c.type === 'text' && 'text' in c && typeof (c as { text?: unknown }).text === 'string',
  );
  return found?.text ? String(found.text) : fallback;
}

/**
 * Invoke a TavernInAGY MCP tool from the side-pane UI or Companion Web PWA.
 * All internal `story_app_*` actions are routed through the unified
 * `story_app_call` dispatcher so the plugin only registers 7 MCP tools total.
 * Oversized `story_app_call` requests (> 256 KiB) and responses are
 * symmetrically split and reassembled from bounded stdio-safe chunks.
 */
export async function callAppTool(
  app: AppRpcClient,
  action: string,
  params?: Record<string, unknown>,
  options?: AppCallOptions,
): Promise<AppToolResult> {
  try {
    const result = await sendAppTool(app, action, params, options);
    if (result?.isError) recordDiagnostic({ source: 'ui', event: 'rpc.failed', level: 'error', action, reason: 'error_result' });
    return result;
  } catch (error) {
    recordDiagnostic({ source: 'ui', event: 'rpc.failed', level: options?.signal?.aborted ? 'warn' : 'error',
      action, reason: options?.signal?.aborted ? 'aborted' : 'transport', error });
    throw error;
  }
}

async function sendAppTool(
  app: AppRpcClient, action: string, params?: Record<string, unknown>, options?: AppCallOptions,
): Promise<AppToolResult> {
  // 有的侧栏中转把显式 undefined 变成 null，导致可选参数校验失败。
  // 与 JSON 分片路径一致，省略未提供的字段，保留调用方明确传入的 null。
  const normalizedParams = Object.fromEntries(Object.entries(params ?? {}).filter(([, value]) => value !== undefined));
  let wireParams: Record<string, unknown> = normalizedParams;

  if (
    action.startsWith('story_app_') &&
    action !== 'story_app_call' &&
    action !== MCP_REQUEST_CHUNK_ACTION &&
    action !== MCP_RESPONSE_CHUNK_ACTION
  ) {
    const split = splitParamsIntoRequestChunks(normalizedParams);
    if (split) {
      const { envelope, chunks } = split;
      const concurrency = Math.max(1, Math.min(REQUEST_CHUNK_CONCURRENCY, chunks.length));
      let nextIndex = 0;
      let failed = false;

      const uploadWorker = async (): Promise<void> => {
        while (!failed) {
          if (options?.signal?.aborted) {
            failed = true;
            throw new Error('分片请求发送已取消');
          }
          const idx = nextIndex++;
          if (idx >= chunks.length) return;
          const chunk = chunks[idx];
          const writeRes = await app.callServerTool(
            {
              name: 'story_app_call',
              arguments: {
                action: MCP_REQUEST_CHUNK_ACTION,
                params: chunk as unknown as Record<string, unknown>,
              },
            },
            options,
          );
          if (writeRes?.isError) {
            failed = true;
            throw new Error(
              extractToolErrorText(
                writeRes,
                `Failed to write request chunk ${chunk.index}/${chunk.totalChunks}`,
              ),
            );
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => uploadWorker()));
      if (options?.signal?.aborted) {
        throw new Error('分片请求发送已取消');
      }
      wireParams = envelope;
    }
  }

  const initial = action.startsWith('story_app_')
    ? await app.callServerTool(
        { name: 'story_app_call', arguments: { action, params: wireParams } },
        options,
      )
    : await app.callServerTool({ name: action, arguments: wireParams }, options);

  const envelope = isChunkedResponseEnvelope(initial);
  if (!envelope) {
    return initial;
  }

  return reassembleChunkedResponse<AppToolResult>(
    envelope,
    async (chunkId, index) => {
      const partRes = await app.callServerTool(
        {
          name: 'story_app_call',
          arguments: { action: MCP_RESPONSE_CHUNK_ACTION, params: { chunkId, index } },
        },
        options,
      );
      if (partRes?.isError) {
        throw new Error(extractToolErrorText(partRes, `Failed to read response chunk ${index}`));
      }
      return partRes?.structuredContent as unknown as ChunkReadPayload;
    },
    { signal: options?.signal },
  );
}
