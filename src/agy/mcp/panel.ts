import { z } from 'zod';
import type { TavernConfig } from '../../core/types.js';
import { proxyChatApi } from '../external-api-client.js';
import { readDiagnostics, recordDiagnostic } from '../runtime-diagnostics.js';
import type { ActionContext } from './context.js';
import { APP_ONLY_META } from './registry.js';

type Dependencies = Pick<
  ActionContext,
  'registerAppAction' | 'storage' | 'buildBootstrapPayload' | 'ensureEjsReadyForActiveOpening'
> & {
  serverDir: string;
  getActiveStoryRevision(config: TavernConfig): { revision?: string };
};

// 首次打开面板仍由 story_open_panel 快速返回。这里的 bootstrap 用于后续完整刷新和轮询。
export function registerPanelActions(deps: Dependencies) {
  const {
    registerAppAction,
    storage,
    buildBootstrapPayload,
    ensureEjsReadyForActiveOpening,
    serverDir,
    getActiveStoryRevision,
  } = deps;

  registerAppAction('story_app_get_runtime_diagnostics', {
    title: 'Read Recent Runtime Diagnostics',
    inputSchema: {},
    _meta: APP_ONLY_META,
  }, () => ({
    content: [],
    structuredContent: { entries: readDiagnostics(storage.rootDir) },
  }));

  registerAppAction('story_app_proxy_chat_api', {
    title: 'External Model API Proxy',
    description: 'Forward an opted-in card or managed ST extension request to its configured external model endpoint (chat, models, embeddings, or rerank).',
    inputSchema: {
      mode: z.enum(['status', 'generate', 'models_get', 'embeddings', 'rerank', 'novelai', 'novelai_get']),
      payload: z.record(z.unknown()).optional(),
      url: z.string().optional(),
      apiKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  }, async (args, { signal }) => {
    const result = await proxyChatApi(args, storage.getConfig().allowExternalApiProxy === true, signal);
    const { status } = result.structuredContent;
    if (status >= 400) {
      recordDiagnostic(storage.rootDir, {
        source: 'proxy', event: 'request.failed', level: 'error', action: 'story_app_proxy_chat_api', reason: 'http', status,
      });
    }
    return result;
  });

  registerAppAction(
    'story_app_bootstrap',
    {
      title: 'Bootstrap App Data',
      description: 'Fetch all side-pane UI data, or check a known story revision when waiting for a new turn.',
      inputSchema: { knownStoryRevision: z.string().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ knownStoryRevision }) => {
      if (knownStoryRevision && knownStoryRevision === getActiveStoryRevision(storage.getConfig()).revision) {
        return { content: [], structuredContent: { storyUnchanged: true } };
      }
      await ensureEjsReadyForActiveOpening();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: buildBootstrapPayload(),
      };
    },
  );

  registerAppAction(
    'story_app_toggle_fullscreen',
    {
      title: 'Toggle Windows panel fullscreen',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      const { toggleFullscreen } = await import('../panel-fullscreen.js');
      const active = await toggleFullscreen(serverDir);
      return { content: [{ type: 'text', text: active ? 'Fullscreen' : 'Restored' }], structuredContent: { active } };
    },
  );

  registerAppAction(
    'story_app_copy_clipboard',
    {
      title: 'Copy text to host system clipboard',
      description: 'Fallback clipboard write for sandboxed side-pane iframes where browser clipboard APIs are blocked.',
      inputSchema: { text: z.string().max(65536) },
      _meta: APP_ONLY_META,
    },
    async ({ text }) => {
      const { writeSystemClipboard } = await import('../clipboard.js');
      const ok = await writeSystemClipboard(text);
      return {
        content: [{ type: 'text', text: ok ? 'copied' : 'failed' }],
        structuredContent: { ok },
      };
    },
  );
}
