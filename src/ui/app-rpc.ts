import type { App } from '@modelcontextprotocol/ext-apps';

export type AppToolResult = Awaited<ReturnType<App['callServerTool']>>;
export type AppCallOptions = Parameters<App['callServerTool']>[1];

export interface AppRpcClient {
  callServerTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: AppCallOptions,
  ): Promise<AppToolResult>;
}

/**
 * Invoke a TavernInAGY MCP tool from the side-pane UI or Companion Web PWA.
 * All internal `story_app_*` actions are routed through the unified
 * `story_app_call` dispatcher so the plugin only registers 7 MCP tools total.
 */
export function callAppTool(
  app: AppRpcClient,
  action: string,
  params?: Record<string, unknown>,
  options?: AppCallOptions,
): Promise<AppToolResult> {
  if (action.startsWith('story_app_')) {
    return app.callServerTool(
      { name: 'story_app_call', arguments: { action, params: params ?? {} } },
      options,
    );
  }
  return app.callServerTool({ name: action, arguments: params ?? {} }, options);
}
