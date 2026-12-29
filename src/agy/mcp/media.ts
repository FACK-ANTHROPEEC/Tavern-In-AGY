import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { resolveActiveGreetingIndex } from '../../core/analyzer-engine.js';
import { serializeSillyTavernChat } from '../../core/st-chat-exporter.js';
import { DEFAULT_SESSION_ID, getActiveStoryKey, type ActionContext } from './context.js';
import { APP_ONLY_META } from './registry.js';

type Dependencies = Pick<ActionContext, 'registerAppAction' | 'storage' | 'storyLog'> & {
  sanitizeExportFilename(raw: string): string;
  resolveExportDir(): string;
};

export function registerMediaActions(deps: Dependencies) {
  const { registerAppAction, storage, sanitizeExportFilename, resolveExportDir } = deps;

  function exportHistory(expectedStoryKey: string) {
    const config = storage.getConfig();
    const card = config.activeCardId && storage.getCard(config.activeCardId);
    const key = getActiveStoryKey(config);
    if (!card || key !== expectedStoryKey) throw new Error('当前存档已变化，请刷新后重新导出。');
    const turns = deps.storyLog.readTurns(key);
    if (deps.storyLog.pendingSwipe(key, turns)) throw new Error('请先恢复或完成重 Roll 再导出。');
    const jsonl = serializeSillyTavernChat({
      characterName: card.name, userName: config.userName || 'User', legacyUserName: config.legacyUserName,
      greetings: [card.firstMessage, ...(card.alternateGreetings ?? [])],
      greetingIndex: resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[key]), turns,
      choices: deps.storyLog.exportReplyChoices(key, turns),
      slotName: config.chatSlotNames?.[key],
      variables: storage.getSession(DEFAULT_SESSION_ID).scopedVariables?.chatByStoryKey?.[key],
    });
    const filename = `chat-${sanitizeExportFilename(card.name).slice(0, 60)}-${Date.now()}.jsonl`;
    return { filename, jsonl };
  }

  // Companion 可以下载当前存档，但不能要求服务器在主机上写文件。
  registerAppAction('story_app_export_chat_history', {
    title: 'Download SillyTavern chat history', description: 'Return the full current playthrough as JSONL.',
    inputSchema: { storyKey: z.string() }, _meta: APP_ONLY_META,
  }, async ({ storyKey }) => ({
    content: [{ type: 'text', text: 'Chat exported' }], structuredContent: exportHistory(storyKey),
  }));

  registerAppAction('story_app_save_chat_history', {
    title: 'Save SillyTavern chat history', description: 'Save the full current playthrough in the local export directory.',
    inputSchema: { storyKey: z.string() }, _meta: APP_ONLY_META,
  }, async ({ storyKey }) => {
    const { filename, jsonl } = exportHistory(storyKey);
    const dir = resolveExportDir();
    fs.mkdirSync(dir, { recursive: true });
    const savedPath = path.join(dir, filename);
    fs.writeFileSync(savedPath, jsonl, { encoding: 'utf8', flag: 'wx' });
    return { content: [{ type: 'text', text: 'Chat saved' }], structuredContent: { savedPath } };
  });

  const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
  const ALLOWED_EXPORT_EXTENSIONS = new Set([
    '.json',
    '.txt',
    '.md',
    '.csv',
    '.yaml',
    '.yml',
    '.log',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.gif',
    '.pdf',
    '.zip',
  ]);

  registerAppAction(
    'story_app_save_export',
    {
      title: 'Save Exported Card/Diagnostic File Locally',
      description:
        'Saves a user-triggered export file (e.g. character profile JSON, battle diagnostic JSON, backup JSON) into the local Downloads or exports directory when the host webview omits allow-downloads.',
      inputSchema: {
        filename: z.string(),
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']).optional(),
        mimeType: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ filename, content, encoding }) => {
      const safeName = sanitizeExportFilename(filename);
      const ext = path.extname(safeName).toLowerCase();
      if (!ALLOWED_EXPORT_EXTENSIONS.has(ext)) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `拒绝导出不安全或不支持的文件类型 (${ext || '无扩展名'})，仅允许导出 ${[...ALLOWED_EXPORT_EXTENSIONS].join(', ')}`,
            },
          ],
        };
      }
      const buf = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
      if (buf.byteLength > MAX_EXPORT_BYTES) {
        return {
          isError: true,
          content: [{ type: 'text', text: `导出文件超过 20MB 上限 (${buf.byteLength} bytes)` }],
        };
      }
      const dir = resolveExportDir();
      fs.mkdirSync(dir, { recursive: true });
      const parsed = path.parse(safeName);
      let candidate = safeName;
      let targetPath = path.join(dir, candidate);
      for (let i = 1; i < 1000 && fs.existsSync(targetPath); i++) {
        candidate = `${parsed.name} (${i})${parsed.ext}`;
        targetPath = path.join(dir, candidate);
      }
      fs.writeFileSync(targetPath, buf);
      return {
        content: [{ type: 'text', text: `已保存导出文件: ${targetPath}` }],
        structuredContent: { ok: true, savedPath: targetPath, filename: candidate, bytes: buf.byteLength },
      };
    },
  );

  const ALLOWED_MEDIA_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.json', '.txt', '.md', '.mp3', '.wav', '.ogg', '.m4a', '.css',
  ]);

  function inferMediaMimeType(filename: string): string {
    switch (path.extname(filename).toLowerCase()) {
      case '.png':
        return 'image/png';
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.webp':
        return 'image/webp';
      case '.gif':
        return 'image/gif';
      case '.svg':
        return 'image/svg+xml';
      case '.json':
        return 'application/json';
      case '.txt':
      case '.md':
        return 'text/plain; charset=utf-8';
      case '.css':
        return 'text/css; charset=utf-8';
      case '.mp3':
        return 'audio/mpeg';
      case '.wav':
        return 'audio/wav';
      case '.ogg':
        return 'audio/ogg';
      case '.m4a':
        return 'audio/mp4';
      default:
        return 'application/octet-stream';
    }
  }

  registerAppAction(
    'story_app_st_media',
    {
      title: 'Upload, Read, List, or Delete Local ST Media/File Asset',
      description: 'Backends SillyTavern /api/files and /api/images (list, read, upload, delete) into sandboxed user-media storage.',
      inputSchema: {
        action: z.enum(['upload', 'delete', 'list', 'read', 'folders']),
        folder: z.string().max(140).optional(),
        kind: z.enum(['files', 'images']).optional().default('files'),
        filename: z.string().optional(),
        dataBase64: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ action, kind, filename, dataBase64, folder }) => {
      if (action === 'folders') {
        return { content: [], structuredContent: { ok: true, folders: storage.listImageFolders() } };
      }
      if (action === 'list') {
        const files = storage.listUserMedia(kind, folder);
        return {
          content: [{ type: 'text', text: `listed ${files.length}` }],
          structuredContent: { ok: true, files },
        };
      }

      const trimmedFilename = typeof filename === 'string' ? filename.trim() : '';
      if (!trimmedFilename) {
        return {
          isError: true,
          content: [{ type: 'text', text: '文件名不能为空' }],
          structuredContent: { ok: false, error: '文件名不能为空' },
        };
      }
      const ext = path.extname(trimmedFilename).toLowerCase();
      if (ext && !ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
        return {
          isError: true,
          content: [{ type: 'text', text: `不支持的文件扩展名: ${ext}` }],
        };
      }

      if (action === 'read') {
        let item: { buffer: Buffer; filename: string } | null = null;
        try {
          item = storage.readUserMedia(kind, trimmedFilename, folder);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [{ type: 'text', text: msg }],
            structuredContent: { ok: false, error: msg },
          };
        }
        if (!item) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'not found' }],
            structuredContent: { ok: false, notFound: true },
          };
        }
        const mimeType = inferMediaMimeType(item.filename);
        return {
          content: [{ type: 'text', text: `read ${item.filename}` }],
          structuredContent: {
            ok: true,
            filename: item.filename,
            mimeType,
            dataBase64: item.buffer.toString('base64'),
            bytes: item.buffer.byteLength,
          },
        };
      }

      if (action === 'delete') {
        const deleted = storage.deleteUserMedia(kind, trimmedFilename, folder);
        return {
          content: [{ type: 'text', text: deleted ? 'deleted' : 'not found' }],
          structuredContent: { ok: true, deleted },
        };
      }
      const rawB64 = String(dataBase64 ?? '').replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.byteLength > 15 * 1024 * 1024) {
        return { isError: true, content: [{ type: 'text', text: '媒体文件超过 15MB 上限' }] };
      }
      const saved = storage.saveUserMedia(kind, trimmedFilename, buf, folder);
      return {
        content: [{ type: 'text', text: `uploaded ${saved.relativePath}` }],
        structuredContent: { ok: true, path: saved.relativePath, bytes: saved.bytes },
      };
    },
  );
}
