import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  isChunkedResponseEnvelope,
  MCP_REQUEST_CHUNK_ACTION,
  MCP_RESPONSE_CHUNK_ACTION,
  reassembleChunkedResponse,
  splitParamsIntoRequestChunks,
  type ChunkReadPayload,
} from '../../src/core/mcp-response-chunker.js';

const REQUEST_CHUNK_CONCURRENCY = 4;

function extractAbortSignal(rest: unknown[]): AbortSignal | undefined {
  for (const arg of rest) {
    if (arg && typeof arg === 'object' && 'signal' in arg) {
      const sig = (arg as { signal?: unknown }).signal;
      if (sig && typeof (sig as AbortSignal).aborted === 'boolean') {
        return sig as AbortSignal;
      }
    }
  }
  return undefined;
}

/**
 * Route `story_app_*` calls in integration tests through the unified
 * `story_app_call` MCP tool so existing test assertions exercise the
 * exact same wire protocol as the side-pane UI, including transparent
 * bidirectional chunking for oversized requests and responses.
 */
export function routeAppToolCalls(client: Client): void {
  const originalCallTool = client.callTool.bind(client);
  client.callTool = (async (params, ...rest) => {
    const signal = extractAbortSignal(rest);

    let targetAction: string | null = null;
    let targetParams: Record<string, unknown> | null = null;

    if (params.name.startsWith('story_app_') && params.name !== 'story_app_call') {
      targetAction = params.name;
      targetParams = (params.arguments ?? {}) as Record<string, unknown>;
    } else if (
      params.name === 'story_app_call' &&
      params.arguments &&
      typeof params.arguments === 'object' &&
      typeof (params.arguments as Record<string, unknown>).action === 'string'
    ) {
      const rawArgs = params.arguments as Record<string, unknown>;
      const innerParams = rawArgs.params;
      if (innerParams === undefined || (innerParams && typeof innerParams === 'object' && !Array.isArray(innerParams))) {
        targetAction = rawArgs.action as string;
        targetParams = (innerParams ?? {}) as Record<string, unknown>;
      }
    }

    if (
      targetAction &&
      targetParams &&
      targetAction.startsWith('story_app_') &&
      targetAction !== MCP_REQUEST_CHUNK_ACTION &&
      targetAction !== MCP_RESPONSE_CHUNK_ACTION
    ) {
      const split = splitParamsIntoRequestChunks(targetParams);
      if (split) {
        const { envelope, chunks } = split;
        const concurrency = Math.max(1, Math.min(REQUEST_CHUNK_CONCURRENCY, chunks.length));
        let nextIndex = 0;
        let failed = false;

        const uploadWorker = async (): Promise<void> => {
          while (!failed) {
            if (signal?.aborted) {
              failed = true;
              throw new Error('Request chunk upload aborted');
            }
            const idx = nextIndex++;
            if (idx >= chunks.length) return;
            const chunk = chunks[idx];
            const writeRes = await originalCallTool(
              {
                name: 'story_app_call',
                arguments: {
                  action: MCP_REQUEST_CHUNK_ACTION,
                  params: chunk as unknown as Record<string, unknown>,
                },
              },
              ...rest,
            );
            if (writeRes && typeof writeRes === 'object' && 'isError' in writeRes && writeRes.isError) {
              failed = true;
              throw new Error(`Request chunk ${chunk.index}/${chunk.totalChunks} write failed`);
            }
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => uploadWorker()));
        if (signal?.aborted) {
          throw new Error('Request chunk upload aborted');
        }
        targetParams = envelope;
      }
    }

    const initial =
      targetAction && targetParams
        ? await originalCallTool(
            { name: 'story_app_call', arguments: { action: targetAction, params: targetParams } },
            ...rest,
          )
        : await originalCallTool(params, ...rest);

    const envelope = isChunkedResponseEnvelope(initial);
    if (!envelope) {
      return initial;
    }

    return reassembleChunkedResponse(
      envelope,
      async (chunkId, index) => {
        const partRes = await originalCallTool(
          {
            name: 'story_app_call',
            arguments: { action: MCP_RESPONSE_CHUNK_ACTION, params: { chunkId, index } },
          },
          ...rest,
        );
        if (partRes && typeof partRes === 'object' && 'isError' in partRes && partRes.isError) {
          throw new Error(`Chunk ${index} read failed`);
        }
        return (partRes as { structuredContent?: unknown })?.structuredContent as ChunkReadPayload;
      },
      { signal },
    );
  }) as Client['callTool'];
}
