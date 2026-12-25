import type { NativeWorldInfo } from './world-info';
import { callAppTool, type AppRpcClient } from './app-rpc';

export interface StApiProxyDeps {
  getApp: () => AppRpcClient | null;
  readWorldInfo: (name: string) => Promise<NativeWorldInfo | null>;
  saveWorldInfo: (name: string, data: NativeWorldInfo) => Promise<string | void>;
  getActiveCard: () => {
    id: string;
    name: string;
    avatar?: string;
    description?: string;
    personality?: string;
    scenario?: string;
    firstMessage?: string;
    tags?: string[];
  } | null;
  getChatSlots: () => Array<{ slotId: string; title?: string; turnCount: number; updatedAt?: string }>;
  getChatBuffer: () => Array<Record<string, unknown>>;
  onAfterSaveChat?: () => void;
}

const USER_MEDIA_ROUTE_PREFIXES: Array<{ prefix: string; kind: 'files' | 'images' }> = [
  { prefix: '/user/media/files/', kind: 'files' },
  { prefix: '/user/media/images/', kind: 'images' },
  { prefix: '/user/files/', kind: 'files' },
  { prefix: '/user/images/', kind: 'images' },
];

function matchUserMediaRoute(pathname: string): { kind: 'files' | 'images'; rawTail: string } | null {
  for (const { prefix, kind } of USER_MEDIA_ROUTE_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return { kind, rawTail: pathname.slice(prefix.length) };
    }
  }
  return null;
}

function extractRawSameOriginPath(raw: string, baseUrl: string): string | null {
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    return raw.split(/[?#]/, 1)[0];
  }
  try {
    const base = new URL(baseUrl);
    const target = new URL(raw, base);
    if (target.origin !== base.origin) return null;
    if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(raw)) {
      return raw.replace(/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\/[^/?#]*/, '').split(/[?#]/, 1)[0] || '/';
    }
    return target.pathname;
  } catch {
    return null;
  }
}

function hasPathTraversalSegment(rawPath: string): boolean {
  return /(?:^|[\\/]|%2f|%5c)(?:\.\.|%2e%2e|\.%2e|%2e\.)(?:[\\/]|%2f|%5c|$)/i.test(rawPath);
}

function extractPathname(raw: string, baseUrl: string): string | null {
  try {
    const base = new URL(baseUrl);
    const target = new URL(raw, base);
    if (target.origin === base.origin) return target.pathname;
    return null;
  } catch {
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw.split(/[?#]/, 1)[0];
    return null;
  }
}

export function rewriteManagedExtensionModuleJs(
  jsText: string,
  ext: { id: string; jsFile: string },
  rawOrigin?: string,
): { syntheticMetaUrl: string; patchedJs: string } {
  const origin =
    rawOrigin && rawOrigin !== 'null' && /^https?:\/\//i.test(rawOrigin)
      ? rawOrigin
      : 'https://tavern.local';
  const cleanJsFile = ext.jsFile.replace(/^(?:\.\/|\/)+/, '');
  const syntheticMetaUrl = new URL(
    `/scripts/extensions/third-party/${ext.id}/${cleanJsFile}`,
    origin,
  ).href;
  const withMeta = jsText.replace(/\bimport\.meta\.url\b/g, '__TAVERN_EXT_META_URL__');
  const rewrittenImports = rewriteStInternalModuleScript(withMeta);
  const patchedJs =
    `const __TAVERN_EXT_META_URL__ = ${JSON.stringify(syntheticMetaUrl)};\n` +
    (rewrittenImports ?? withMeta);
  return { syntheticMetaUrl, patchedJs };
}

function isStInternalModuleSpecifier(spec: string): boolean {
  const clean = spec.trim().split(/[?#]/, 1)[0];
  if (!clean) return false;
  if (/^\.\.?\//.test(clean)) return true;
  if (/^\/(?:script\.js|scripts\/|lib\/)/i.test(clean)) return true;
  return false;
}

/**
 * Rewrites dynamically injected inline `<script type="module">` blocks used by SillyTavern
 * community scripts (e.g. SPreset `regex_bind/inject.js` `importFromModule`) that attempt
 * relative imports like `from "./script.js"` or `from "./scripts/openai.js"` into an
 * in-memory stub backed by `window.SillyTavern.getContext()`, preventing 404 / module
 * resolution `pageerror`s inside single-file WebView hosts.
 */
export function rewriteStInternalModuleScript(jsText: string): string | null {
  if (!jsText || !/\bimport\b/.test(jsText)) return null;
  let touched = false;

  const convertNamedBraces = (braceExpr: string): string => {
    const inner = braceExpr.trim().replace(/^\{/, '').replace(/\}$/, '');
    const items = inner
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const m = /^([A-Za-z_$][\w$]*|default)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
        return m ? `${m[1]}: ${m[2]}` : part;
      });
    return `{ ${items.join(', ')} }`;
  };

  const convertImportClause = (rawClause: string): string => {
    const clause = rawClause.trim();
    if (clause.startsWith('{') && clause.endsWith('}')) {
      return `const ${convertNamedBraces(clause)} = __TAVERN_ST_MODULE_STUB__;`;
    }
    const starMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
    if (starMatch) {
      return `const ${starMatch[1]} = __TAVERN_ST_MODULE_STUB__;`;
    }
    const commaIdx = clause.indexOf(',');
    if (commaIdx > 0) {
      const defPart = clause.slice(0, commaIdx).trim();
      const restPart = clause.slice(commaIdx + 1).trim();
      const stmts = [`const ${defPart} = __TAVERN_ST_MODULE_STUB__;`];
      if (restPart.startsWith('{') && restPart.endsWith('}')) {
        stmts.push(`const ${convertNamedBraces(restPart)} = __TAVERN_ST_MODULE_STUB__;`);
      } else {
        const restStar = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(restPart);
        if (restStar) {
          stmts.push(`const ${restStar[1]} = __TAVERN_ST_MODULE_STUB__;`);
        }
      }
      return stmts.join(' ');
    }
    if (/^[A-Za-z_$][\w$]*$/.test(clause)) {
      return `const ${clause} = __TAVERN_ST_MODULE_STUB__;`;
    }
    return 'void __TAVERN_ST_MODULE_STUB__;';
  };

  let next = jsText.replace(
    /(?<=^|[;\r\n])[ \t]*import(?:\s+|\s*(?=[{*]))((?:(?!\bimport\b)[\s\S])+?)(?:\s+|(?<=\}))from\s*(['"])([^'"]+)\2/g,
    (full, clause: string, _q: string, spec: string) => {
      if (!isStInternalModuleSpecifier(spec)) return full;
      touched = true;
      return convertImportClause(clause);
    },
  );

  next = next.replace(
    /(?<=^|[;\r\n])[ \t]*import\s*(['"])([^'"]+)\1/g,
    (full, _q: string, spec: string) => {
      if (!isStInternalModuleSpecifier(spec)) return full;
      touched = true;
      return 'void __TAVERN_ST_MODULE_STUB__;';
    },
  );

  next = next.replace(
    /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
    (full, _q: string, spec: string) => {
      if (!isStInternalModuleSpecifier(spec)) return full;
      touched = true;
      return 'Promise.resolve(__TAVERN_ST_MODULE_STUB__)';
    },
  );

  if (!touched) return null;

  const stubPreamble = [
    'const __TAVERN_ST_KNOWN_EXPORTS__ = {',
    "  displayVersion: '1.13.5',",
    '  streamingProcessor: null,',
    '  promptManager: {',
    '    preparePrompt: (p) => p,',
    '    setChatCompletion: () => {},',
    '    getPromptOrderForCharacter: () => [],',
    '    getActiveGroupCharacters: () => [],',
    '  },',
    '  MessageCollection: class MessageCollection {},',
    '  Message: class Message {},',
    '  sendOpenAIRequest: async () => ({}),',
    '  getPresetManager: () => null,',
    "  equalsIgnoreCaseAndAccents: (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase(),",
    "  getSanitizedFilename: (s) => String(s ?? '').replace(/[^a-z0-9_\\-\\u4e00-\\u9fa5]/gi, '_'),",
    '  get oai_settings() { return window.SillyTavern?.getContext?.()?.chatCompletionSettings ?? {}; },',
    '  get extension_settings() { return window.extension_settings ?? window.SillyTavern?.getContext?.()?.extensionSettings ?? {}; },',
    '  get event_types() { return window.event_types ?? window.SillyTavern?.getContext?.()?.eventTypes ?? {}; },',
    '  getContext: () => window.SillyTavern?.getContext?.(),',
    '};',
    'const __TAVERN_ST_MODULE_STUB__ = new Proxy(__TAVERN_ST_KNOWN_EXPORTS__, {',
    '  get(target, prop) {',
    '    if (prop in target) return target[prop];',
    "    if (prop === '__esModule') return true;",
    "    if (prop === 'default') return target;",
    "    if (typeof prop === 'symbol') return undefined;",
    '    const ctx = window.SillyTavern?.getContext?.();',
    '    if (ctx && prop in ctx) return ctx[prop];',
    '    return undefined;',
    '  },',
    '});',
  ].join('\n');

  return `${stubPreamble}\n${next}`;
}

async function readJsonBody(input: RequestInfo | URL, init?: RequestInit): Promise<Record<string, unknown>> {
  try {
    if (init?.body != null) {
      if (typeof FormData !== 'undefined' && init.body instanceof FormData) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of init.body.entries()) {
          out[k] = v;
        }
        return out;
      }
      const text = await new Response(init.body).text();
      if (!text.trim()) return {};
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    }
    if (typeof input === 'object' && 'clone' in input && typeof input.clone === 'function') {
      const text = await input.clone().text();
      if (!text.trim()) return {};
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    }
  } catch {
    // ignore malformed body
  }
  return {};
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/^data:[^;]+;base64,/, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const g = globalThis as { Buffer?: { from(input: string, encoding: string): Uint8Array } };
  if (g.Buffer) {
    const buf = g.Buffer.from(clean, 'base64');
    const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
    out.set(buf);
    return out;
  }
  return new Uint8Array(new ArrayBuffer(0));
}

/**
 * Intercepts SillyTavern backend REST routes used by advanced community scripts
 * (e.g. Arknights V2.9 Story Player, Ark Story Player, Yuzi Phone, Xuanhu preset)
 * and routes them to TavernInAGY's local MCP backend instead of failing with 404.
 */
export function createStApiFetch(
  original: typeof fetch,
  deps: StApiProxyDeps,
  baseUrl: string,
): typeof fetch {
  return async (input, init) => {
    const request = typeof input === 'object' && 'url' in input ? input : undefined;
    const raw = request?.url ?? String(input);
    const rawSameOriginPath = extractRawSameOriginPath(raw, baseUrl);
    if (
      rawSameOriginPath &&
      (matchUserMediaRoute(rawSameOriginPath) ||
        rawSameOriginPath.startsWith('/user/media/') ||
        rawSameOriginPath.startsWith('/user/files/') ||
        rawSameOriginPath.startsWith('/user/images/')) &&
      hasPathTraversalSegment(rawSameOriginPath)
    ) {
      return Response.json({ error: '非法文件路径' }, { status: 400 });
    }
    const pathname = extractPathname(raw, baseUrl);
    const mediaRoute = pathname ? matchUserMediaRoute(pathname) : null;
    if (!pathname || (!pathname.startsWith('/api/') && pathname !== '/version' && !mediaRoute)) {
      return original(input, init);
    }
    // Leave chat-completions to createChatApiFetch downstream.
    if (pathname.startsWith('/api/backends/chat-completions/')) {
      return original(input, init);
    }

    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();

    if (pathname === '/version' && (method === 'GET' || method === 'POST')) {
      return Response.json({
        pkgVersion: '1.13.5',
        gitBranch: 'release',
        commitHash: 'tavern-in-agy',
      });
    }

    // 1. World Info get / edit
    if (pathname === '/api/worldinfo/get' && method === 'POST') {
      const body = await readJsonBody(input, init);
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return Response.json({ error: '缺少世界书名称' }, { status: 400 });
      }
      const value = await deps.readWorldInfo(body.name);
      return value ? Response.json(value) : Response.json({ error: '找不到世界书' }, { status: 404 });
    }
    if (pathname === '/api/worldinfo/edit' && method === 'POST') {
      const body = await readJsonBody(input, init);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const data = body.data && typeof body.data === 'object' ? (body.data as NativeWorldInfo) : null;
      if (!name || !data) {
        return Response.json({ error: '缺少世界书名称或数据' }, { status: 400 });
      }
      try {
        await deps.saveWorldInfo(name, data);
        return Response.json({ ok: true });
      } catch (err) {
        return Response.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
      }
    }

    // 2. Character metadata / chats / attribute merge
    if (pathname === '/api/characters/get' && method === 'POST') {
      const card = deps.getActiveCard();
      if (!card) return Response.json({ error: '当前未选择角色卡' }, { status: 404 });
      return Response.json({
        name: card.name,
        avatar: card.avatar || `${card.name}.png`,
        description: card.description ?? '',
        personality: card.personality ?? '',
        scenario: card.scenario ?? '',
        first_mes: card.firstMessage ?? '',
        tags: card.tags ?? [],
        data: {
          name: card.name,
          description: card.description ?? '',
          personality: card.personality ?? '',
          scenario: card.scenario ?? '',
          first_mes: card.firstMessage ?? '',
          tags: card.tags ?? [],
        },
      });
    }
    if (pathname === '/api/characters/chats' && method === 'POST') {
      const slots = deps.getChatSlots();
      const rows = slots.map((slot) => ({
        file_name: `${slot.slotId}.jsonl`,
        file_id: slot.slotId,
        chat_items: slot.turnCount,
        last_mes: slot.updatedAt ?? new Date().toISOString(),
        mes: slot.title ?? slot.slotId,
      }));
      return Response.json(rows);
    }
    if (pathname === '/api/characters/merge-attributes' && method === 'POST') {
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      const body = await readJsonBody(input, init);
      const res = await callAppTool(app, 'story_app_merge_card_attributes', { patch: body });
      return res?.isError
        ? Response.json({ ok: false, error: '合并角色属性失败' }, { status: 500 })
        : Response.json({ ok: true });
    }

    // 3. Chats get / save
    if (pathname === '/api/chats/get' && method === 'POST') {
      const card = deps.getActiveCard();
      const header = {
        user_name: 'User',
        character_name: card?.name ?? 'Character',
        create_date: new Date().toISOString(),
        chat_metadata: {},
      };
      return Response.json([header, ...deps.getChatBuffer()]);
    }
    if (pathname === '/api/chats/save' && method === 'POST') {
      deps.onAfterSaveChat?.();
      return Response.json({ result: 'ok' });
    }

    // 4. Local user files / images list, read, upload & delete
    if (
      (pathname === '/api/files' ||
        pathname === '/api/files/list' ||
        pathname === '/api/images' ||
        pathname === '/api/images/list') &&
      (method === 'GET' || method === 'POST')
    ) {
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      const kind = pathname.startsWith('/api/images') ? 'images' : 'files';
      const res = await callAppTool(app, 'story_app_st_media', {
        action: 'list',
        kind,
      });
      const sc = (res?.structuredContent ?? {}) as {
        ok?: boolean;
        files?: Array<{ name: string; relativePath: string; sizeBytes: number; updatedAt: string }>;
      };
      if (res?.isError || sc.ok === false) {
        return Response.json({ error: '读取文件列表失败' }, { status: 500 });
      }
      return Response.json(
        (sc.files ?? []).map((f) => ({
          ...f,
          path: f.relativePath,
          size: f.sizeBytes,
          type: 'file',
        })),
      );
    }
    if (mediaRoute && (method === 'GET' || method === 'HEAD')) {
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      let filename = '';
      try {
        filename = decodeURIComponent(mediaRoute.rawTail).trim();
      } catch {
        return Response.json({ error: '无效的文件名编码' }, { status: 400 });
      }
      if (
        !filename ||
        filename === '.' ||
        filename === '..' ||
        filename.includes('/') ||
        filename.includes('\\') ||
        /[\x00-\x1f]/.test(filename)
      ) {
        return Response.json({ error: '非法文件名' }, { status: 400 });
      }
      const res = await callAppTool(app, 'story_app_st_media', {
        action: 'read',
        kind: mediaRoute.kind,
        filename,
      });
      const sc = (res?.structuredContent ?? {}) as {
        ok?: boolean;
        notFound?: boolean;
        filename?: string;
        mimeType?: string;
        dataBase64?: string;
        bytes?: number;
      };
      if (sc.notFound || res?.isError || sc.ok === false || typeof sc.dataBase64 !== 'string') {
        return Response.json({ error: '文件不存在' }, { status: 404 });
      }
      const bytes = base64ToUint8Array(sc.dataBase64);
      const headers = {
        'Content-Type': sc.mimeType || 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
      };
      return new Response(method === 'HEAD' ? null : bytes, { status: 200, headers });
    }
    if ((pathname === '/api/files/upload' || pathname === '/api/images/upload') && method === 'POST') {
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      const kind = pathname.startsWith('/api/images/') ? 'images' : 'files';
      const body = await readJsonBody(input, init);
      let filename = typeof body.name === 'string'
        ? body.name
        : typeof body.filename === 'string'
          ? body.filename
          : '';
      let dataBase64 = typeof body.data === 'string'
        ? body.data
        : typeof body.image === 'string'
          ? body.image
          : '';
      if (!dataBase64 && body.file instanceof Blob) {
        if (!filename && 'name' in body.file && typeof (body.file as File).name === 'string') {
          filename = (body.file as File).name;
        }
        dataBase64 = await blobToBase64(body.file);
      }
      if (!filename) {
        const format = typeof body.format === 'string' ? body.format.replace(/^\./, '') : (kind === 'images' ? 'png' : 'bin');
        filename = `upload-${Date.now()}.${format}`;
      }
      const res = await callAppTool(app, 'story_app_st_media', {
        action: 'upload',
        kind,
        filename,
        dataBase64,
      });
      const sc = (res?.structuredContent ?? {}) as { ok?: boolean; path?: string };
      if (res?.isError || !sc.ok) {
        return Response.json({ error: '文件上传失败' }, { status: 500 });
      }
      return Response.json({ path: sc.path ?? '' });
    }
    if ((pathname === '/api/files/delete' || pathname === '/api/images/delete') && method === 'POST') {
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      const kind = pathname.startsWith('/api/images/') ? 'images' : 'files';
      const body = await readJsonBody(input, init);
      const rawPath = String(body.path ?? body.filename ?? body.name ?? '').trim();
      if (!rawPath) return Response.json({ ok: true, deleted: false });
      const res = await callAppTool(app, 'story_app_st_media', {
        action: 'delete',
        kind,
        filename: rawPath,
      });
      const sc = (res?.structuredContent ?? {}) as { ok?: boolean; deleted?: boolean };
      return Response.json({ ok: Boolean(sc.ok), deleted: Boolean(sc.deleted) });
    }

    // 5. Graceful compatibility responses for ST server-only plugin/extension & settings endpoints
    if (pathname === '/api/extensions/version') {
      return Response.json({
        currentBranchName: 'main',
        currentCommitHash: 'tavern-in-agy',
        isUpToDate: true,
        remoteUrl: '',
      });
    }
    if (pathname === '/api/settings/get' && method === 'POST') {
      const extSettings =
        typeof window !== 'undefined'
          ? ((window as unknown as { extension_settings?: Record<string, unknown> }).extension_settings ?? {})
          : {};
      return Response.json({
        settings: JSON.stringify({ extension_settings: extSettings }),
      });
    }
    if (pathname === '/api/settings/save' && method === 'POST') {
      deps.onAfterSaveChat?.();
      return Response.json({ result: 'ok' });
    }
    if (pathname === '/api/extensions/update' || pathname.startsWith('/api/plugins/') || pathname === '/api/characters/import' || pathname === '/api/characters/delete') {
      return Response.json({
        ok: false,
        unsupported: true,
        isUpToDate: true,
        message: `TavernInAGY 暂未开放原生 SillyTavern 服务端接口 ${pathname}`,
      });
    }

    return original(input, init);
  };
}

export interface AutoCardUpdaterBridgeDeps {
  getApp: () => AppRpcClient | null;
  getCachedTables: () => Array<{ uid: string; name: string; content: string[][]; enable?: boolean }> | null;
  onRefreshTableDb?: () => void;
}

/**
 * Provides a shujuku/ACU-compatible `window.AutoCardUpdaterAPI` bridge backed by
 * TavernInAGY's built-in TableDB when the remote shujuku userscript is not active.
 * Scripts that install the real shujuku runtime can freely replace `window.AutoCardUpdaterAPI`.
 */
export function createAutoCardUpdaterBridge(deps: AutoCardUpdaterBridgeDeps) {
  let cachedExportJson: Record<string, unknown> = {};

  async function fetchFreshExport(): Promise<Record<string, unknown>> {
    const app = deps.getApp();
    if (!app) return cachedExportJson;
    try {
      const res = await callAppTool(app, 'story_app_export_table_db', { includeDataRows: true });
      const sc = (res?.structuredContent ?? {}) as { jsonText?: string };
      if (!res?.isError && typeof sc.jsonText === 'string' && sc.jsonText.trim()) {
        const parsed = JSON.parse(sc.jsonText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          cachedExportJson = parsed as Record<string, unknown>;
        }
      }
    } catch {
      // fall back to cached snapshot
    }
    return cachedExportJson;
  }

  function buildSyncSnapshot(): Record<string, unknown> {
    const sheets = deps.getCachedTables();
    if (!sheets || sheets.length === 0) return cachedExportJson;
    const out: Record<string, unknown> = {};
    for (const s of sheets) {
      out[s.uid] = {
        uid: s.uid,
        name: s.name,
        enable: s.enable !== false,
        content: s.content,
      };
    }
    out.mate = { type: 'chatSheets', version: 1 };
    cachedExportJson = out;
    return out;
  }

  return {
    __tavernInAgyBridge: true,
    version: 'tavern-in-agy-tabledb-bridge',
    isReady: () => true,
    exportTableAsJson: () => buildSyncSnapshot(),
    exportTableAsJsonAsync: () => fetchFreshExport(),
    getTableData: () => buildSyncSnapshot(),
    getAllTables: () => {
      const snap = buildSyncSnapshot();
      return Object.values(snap).filter(
        (v): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && 'content' in (v as Record<string, unknown>)),
      );
    },
    getTableByName: (name: string) => {
      const needle = String(name || '').trim();
      const snap = buildSyncSnapshot();
      return (
        Object.values(snap).find(
          (v): v is Record<string, unknown> =>
            Boolean(v && typeof v === 'object' && (v as Record<string, unknown>).name === needle),
        ) ?? null
      );
    },
    importTableFromJson: async (json: unknown) => {
      const app = deps.getApp();
      if (!app) return false;
      const jsonText = typeof json === 'string' ? json : JSON.stringify(json);
      const res = await callAppTool(app, 'story_app_import_table_db_template', { jsonText, templateName: 'ACU Bridge Import' });
      if (!res?.isError) deps.onRefreshTableDb?.();
      return !res?.isError;
    },
    refresh: () => {
      deps.onRefreshTableDb?.();
      return fetchFreshExport();
    },
  };
}
