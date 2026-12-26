import type { NativeWorldInfo } from './world-info';
import { callAppTool, type AppRpcClient } from './app-rpc';
import { getCapturedBlobForUrl } from './export-bridge';

export interface StApiProxyDeps {
  getApp: () => AppRpcClient | null;
  readWorldInfo: (name: string) => Promise<NativeWorldInfo | null>;
  saveWorldInfo: (name: string, data: NativeWorldInfo) => Promise<string | void>;
  deleteWorldInfo?: (name: string) => Promise<boolean | void>;
  getWorldbookNames?: () => string[];
  getPresetNames?: () => string[];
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

export function resolveEffectiveHostBaseUrl(baseUri?: string, winOrigin?: string): string {
  for (const candidate of [baseUri, winOrigin]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) continue;
    try {
      const u = new URL(trimmed);
      if (u.origin && u.origin !== 'null') {
        return u.href;
      }
    } catch {
      // try next candidate
    }
  }
  return 'https://tavern.local/';
}

export const PUBLIC_READONLY_RETRY_HOSTS: readonly string[] = [
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'cdn.jsdelivr.net',
  'testingcf.jsdelivr.net',
  'fastly.jsdelivr.net',
  'gcore.jsdelivr.net',
  'unpkg.com',
  'esm.sh',
];

const PUBLIC_READONLY_RETRY_HOST_SET = new Set(PUBLIC_READONLY_RETRY_HOSTS);

async function waitWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
    throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  }
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createResilientPublicReadFetch(
  nativeFetch: typeof fetch,
  opts?: { maxRetries?: number; delaysMs?: readonly number[] },
): typeof fetch {
  const maxRetries = Math.max(0, Math.trunc(opts?.maxRetries ?? 2));
  const delays = opts?.delaysMs ?? [400, 1000];
  return async (input, init) => {
    if (
      typeof Request !== 'undefined' &&
      typeof input === 'object' &&
      input instanceof Request &&
      input.bodyUsed
    ) {
      return nativeFetch(input, init);
    }

    const requestObj =
      typeof Request !== 'undefined' && typeof input === 'object' && input instanceof Request
        ? input
        : typeof input === 'object' && input !== null && 'url' in input && !(input instanceof URL)
          ? (input as Request)
          : undefined;
    const method = String(init?.method ?? requestObj?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return nativeFetch(input, init);
    }

    const rawUrl = input instanceof URL ? input.href : (requestObj ? requestObj.url : String(input));
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = input instanceof URL ? input : new URL(rawUrl);
    } catch {
      parsedUrl = null;
    }
    if (
      !parsedUrl ||
      parsedUrl.protocol !== 'https:' ||
      !PUBLIC_READONLY_RETRY_HOST_SET.has(parsedUrl.hostname.toLowerCase())
    ) {
      return nativeFetch(input, init);
    }

    const signal = init?.signal ?? requestObj?.signal ?? undefined;
    for (let attempt = 0; ; attempt += 1) {
      const res = await nativeFetch(input, init);
      if (
        attempt >= maxRetries ||
        (res.status !== 502 && res.status !== 503 && res.status !== 504)
      ) {
        return res;
      }
      if (signal?.aborted) {
        if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
        throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      }
      let delayMs = delays.length > 0 ? delays[Math.min(attempt, delays.length - 1)] : 400;
      const retryAfterRaw = res.headers?.get?.('Retry-After')?.trim();
      if (retryAfterRaw && /^\d+$/.test(retryAfterRaw)) {
        const seconds = Number.parseInt(retryAfterRaw, 10);
        if (seconds > 0 && seconds <= 3) {
          delayMs = seconds * 1000;
        }
      }
      try {
        void res.body?.cancel?.()?.catch?.(() => {});
      } catch {
        // ignore body cancel failure
      }
      await waitWithAbort(delayMs, signal);
    }
  };
}

function isAcceptedTargetUrl(target: URL, effectiveBase: URL, rawBaseUrl: string): boolean {
  const lower = target.origin.toLowerCase();
  if (
    lower !== 'null' &&
    (lower === effectiveBase.origin.toLowerCase() ||
      lower === 'https://tavern.local' ||
      lower === 'http://tavern.local')
  ) {
    return true;
  }
  if (target.protocol && target.host) {
    try {
      const rawBase = new URL(rawBaseUrl);
      if (
        rawBase.protocol &&
        rawBase.host &&
        target.protocol.toLowerCase() === rawBase.protocol.toLowerCase() &&
        target.host.toLowerCase() === rawBase.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // ignore invalid rawBaseUrl
    }
  }
  return false;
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
  const effectiveBase = resolveEffectiveHostBaseUrl(
    baseUrl,
    typeof window !== 'undefined' && typeof window.origin === 'string' ? window.origin : undefined,
  );
  try {
    const base = new URL(effectiveBase);
    const target = new URL(raw, base);
    if (!isAcceptedTargetUrl(target, base, baseUrl)) return null;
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
  const effectiveBase = resolveEffectiveHostBaseUrl(
    baseUrl,
    typeof window !== 'undefined' && typeof window.origin === 'string' ? window.origin : undefined,
  );
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    try {
      return new URL(raw, effectiveBase).pathname;
    } catch {
      return raw.split(/[?#]/, 1)[0];
    }
  }
  try {
    const base = new URL(effectiveBase);
    const target = new URL(raw, base);
    if (isAcceptedTargetUrl(target, base, baseUrl)) return target.pathname;
    return null;
  } catch {
    return null;
  }
}

interface ManagedExtensionStaticRouteMatch {
  badRequest: boolean;
  extId: string;
  relPath: string;
}

function extractManagedExtensionStaticCandidatePath(raw: string, baseUrl: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  // 1. Direct relative `scripts/extensions/...` or `./scripts/extensions/...`
  const relStripped = trimmed.replace(/^(?:\.\/)+/, '');
  if (/^scripts\/extensions(?:\/|$)/i.test(relStripped)) {
    return `/${relStripped.split(/[?#]/, 1)[0]}`;
  }

  // 2. Leading single-slash absolute path `/scripts/extensions/...`
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    const rawPath = trimmed.split(/[?#]/, 1)[0];
    return /^\/scripts\/extensions(?:\/|$)/i.test(rawPath) ? rawPath : null;
  }

  // 3. Full URL on synthetic `tavern.local` origin OR same origin as `baseUrl`
  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):\/\/([^/?#]*)([^?#]*)/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const authority = schemeMatch[2].toLowerCase();
    const rawPath = schemeMatch[3] || '/';
    if (!/^\/scripts\/extensions(?:\/|$)/i.test(rawPath)) {
      return null;
    }
    if ((scheme === 'https' || scheme === 'http') && authority === 'tavern.local') {
      return rawPath;
    }
    const effectiveBase = resolveEffectiveHostBaseUrl(
      baseUrl,
      typeof window !== 'undefined' && typeof window.origin === 'string' ? window.origin : undefined,
    );
    for (const candidateBase of [effectiveBase, baseUrl]) {
      if (!candidateBase) continue;
      try {
        const base = new URL(candidateBase);
        if (
          (base.origin !== 'null' && `${scheme}://${authority}` === base.origin.toLowerCase()) ||
          (Boolean(base.host) &&
            `${scheme}:` === base.protocol.toLowerCase() &&
            authority === base.host.toLowerCase())
        ) {
          return rawPath;
        }
      } catch {
        // ignore invalid baseUrl
      }
    }
  }

  return null;
}

function matchManagedExtensionStaticRoute(
  raw: string,
  baseUrl: string,
): ManagedExtensionStaticRouteMatch | null {
  const rawPath = extractManagedExtensionStaticCandidatePath(raw, baseUrl);
  if (!rawPath) return null;

  if (
    hasPathTraversalSegment(rawPath) ||
    rawPath.includes('\\') ||
    /%5c/i.test(rawPath) ||
    /%00/i.test(rawPath)
  ) {
    return { badRequest: true, extId: '', relPath: '' };
  }

  let tail = '';
  if (/^\/scripts\/extensions\/third-party\//i.test(rawPath)) {
    tail = rawPath.slice('/scripts/extensions/third-party/'.length);
  } else if (/^\/scripts\/extensions\//i.test(rawPath)) {
    tail = rawPath.slice('/scripts/extensions/'.length);
    if (/^third-party(?:\/|$)/i.test(tail)) {
      return { badRequest: true, extId: '', relPath: '' };
    }
  } else {
    return null;
  }

  const slashIdx = tail.indexOf('/');
  if (slashIdx <= 0 || slashIdx >= tail.length - 1) {
    return { badRequest: true, extId: '', relPath: '' };
  }

  let extId = '';
  const rawExtId = tail.slice(0, slashIdx);
  const rawRel = tail.slice(slashIdx + 1);
  try {
    extId = decodeURIComponent(rawExtId).trim();
  } catch {
    return { badRequest: true, extId: '', relPath: '' };
  }
  if (
    !extId ||
    extId === '.' ||
    extId === '..' ||
    extId.includes('..') ||
    /[^a-zA-Z0-9_\-\.]/.test(extId)
  ) {
    return { badRequest: true, extId: '', relPath: '' };
  }

  const rawSegments = rawRel.split('/');
  const cleanSegments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (!rawSeg) return { badRequest: true, extId: '', relPath: '' };
    let seg = '';
    try {
      seg = decodeURIComponent(rawSeg);
    } catch {
      return { badRequest: true, extId: '', relPath: '' };
    }
    if (
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('\\') ||
      /[\x00-\x1f]/.test(seg)
    ) {
      return { badRequest: true, extId: '', relPath: '' };
    }
    cleanSegments.push(seg);
  }

  if (
    cleanSegments.length === 0 ||
    cleanSegments[cleanSegments.length - 1] === '.tavern-source.json'
  ) {
    return { badRequest: true, extId: '', relPath: '' };
  }

  return {
    badRequest: false,
    extId,
    relPath: cleanSegments.map((seg) => encodeURIComponent(seg)).join('/'),
  };
}

const ST_KNOWN_EXPORT_NAMES = [
  'displayVersion',
  'streamingProcessor',
  'promptManager',
  'MessageCollection',
  'Message',
  'sendOpenAIRequest',
  'getPresetManager',
  'equalsIgnoreCaseAndAccents',
  'getSanitizedFilename',
  'getRequestHeaders',
  'generateRaw',
  'generateQuietPrompt',
  'renderExtensionTemplateAsync',
  'callGenericPopup',
  'callPopup',
  'Popup',
  'POPUP_TYPE',
  'POPUP_RESULT',
  'extension_prompt_types',
  'extension_prompt_roles',
  'oai_settings',
  'extension_settings',
  'extensionNames',
  'EjsTemplate',
  'event_types',
  'this_chid',
  'chat_metadata',
  'power_user',
  'delay',
  'debounce',
  'translate',
  'getContext',
] as const;

const ST_MODULE_STUB_PREAMBLE = [
  "const __TAVERN_HOST_WIN__ = typeof window !== 'undefined' ? window : globalThis;",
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
  '  getRequestHeaders: () => __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.getRequestHeaders?.() ?? ({ "Content-Type": "application/json" }),',
  '  generateRaw: (...args) => {',
  '    const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.generateRaw;',
  "    if (typeof fn === 'function') return fn(...args);",
  "    return Promise.reject(new Error('generateRaw 需要先在扩展内填写第三方外部模型 API 地址，并在「状态与设置 → 外部连接」中开启外部模型 API 转发开关。'));",
  '  },',
  '  generateQuietPrompt: (...args) => {',
  '    const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.generateQuietPrompt;',
  "    if (typeof fn === 'function') return fn(...args);",
  "    return Promise.reject(new Error('generateQuietPrompt 需要先在扩展内填写第三方外部模型 API 地址，并在「状态与设置 → 外部连接」中开启外部模型 API 转发开关。'));",
  '  },',
  '  renderExtensionTemplateAsync: (...args) => {',
  '    const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.renderExtensionTemplateAsync;',
  "    return typeof fn === 'function' ? fn(...args) : Promise.resolve('<div></div>');",
  '  },',
  '  callGenericPopup: (...args) => {',
  '    const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.callGenericPopup;',
  "    return typeof fn === 'function' ? fn(...args) : Promise.resolve(0);",
  '  },',
  '  callPopup: (...args) => {',
  '    const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.callGenericPopup;',
  "    return typeof fn === 'function' ? fn(...args) : Promise.resolve(0);",
  '  },',
  '  Popup: class Popup {',
  '    constructor(content, type, inputValue, customInputs) {',
  '      this.content = content; this.type = type; this.inputValue = inputValue; this.customInputs = customInputs; this.result = 0;',
  '    }',
  '    async show() {',
  '      const fn = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.callGenericPopup;',
  "      this.result = typeof fn === 'function' ? await fn(this.content, this.type, this.inputValue, this.customInputs) : 0;",
  '      return this.result;',
  '    }',
  '  },',
  '  get POPUP_TYPE() { return __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.POPUP_TYPE ?? ({ TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4, CROP: 5 }); },',
  '  POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null, CUSTOM1: 2, CUSTOM2: 3, CUSTOM3: 4 },',
  '  extension_prompt_types: { NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 },',
  '  extension_prompt_roles: { SYSTEM: 0, USER: 1, ASSISTANT: 2 },',
  '  get oai_settings() { return __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.chatCompletionSettings ?? {}; },',
  '  get extension_settings() { return __TAVERN_HOST_WIN__.extension_settings ?? __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.extensionSettings ?? {}; },',
  '  get extensionNames() { return __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.extensionNames ?? ["third-party/ST-Prompt-Template", "third-party/JS-Slash-Runner", "third-party/MagVarUpdate"]; },',
  '  get EjsTemplate() { return __TAVERN_HOST_WIN__.EjsTemplate; },',
  '  get event_types() { return __TAVERN_HOST_WIN__.event_types ?? __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.eventTypes ?? {}; },',
  '  get this_chid() { return __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.characterId; },',
  '  get chat_metadata() { return __TAVERN_HOST_WIN__.SillyTavern?.getContext?.()?.chatMetadata ?? {}; },',
  '  power_user: {},',
  '  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),',
  '  debounce: (fn, timeout = 300) => {',
  '    let timer;',
  '    return function (...args) { clearTimeout(timer); timer = setTimeout(() => fn.apply(this, args), timeout); };',
  '  },',
  "  translate: (text) => String(text ?? ''),",
  '  getContext: () => __TAVERN_HOST_WIN__.SillyTavern?.getContext?.(),',
  '};',
  'const __TAVERN_ST_MODULE_STUB__ = new Proxy(__TAVERN_ST_KNOWN_EXPORTS__, {',
  '  get(target, prop, receiver) {',
  '    if (prop in target) return target[prop];',
  "    if (prop === '__esModule') return true;",
  "    if (prop === 'default') return receiver;",
  "    if (typeof prop === 'symbol') return undefined;",
  '    const ctx = __TAVERN_HOST_WIN__.SillyTavern?.getContext?.();',
  '    if (ctx && prop in ctx) return ctx[prop];',
  '    return undefined;',
  '  },',
  '});',
].join('\n');

function decodeJsStringLiteral(raw: string): string {
  if (raw.length < 2) return raw;
  const quote = raw[0];
  if (quote === '"') {
    try {
      return JSON.parse(raw) as string;
    } catch {
      // fall through to manual unescape
    }
  }
  let out = '';
  for (let i = 1; i < raw.length - 1; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= raw.length - 1) break;
    const esc = raw[i];
    if (esc === '\r') {
      if (raw[i + 1] === '\n') i += 1;
      continue;
    }
    if (esc === '\n') continue;
    switch (esc) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': {
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else {
          out += esc;
        }
        break;
      }
      case 'u': {
        if (raw[i + 1] === '{') {
          const closeIdx = raw.indexOf('}', i + 2);
          if (closeIdx > i + 2) {
            const cp = parseInt(raw.slice(i + 2, closeIdx), 16);
            if (!Number.isNaN(cp) && cp <= 0x10ffff) {
              out += String.fromCodePoint(cp);
              i = closeIdx;
              break;
            }
          }
        }
        const hex4 = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
          out += String.fromCharCode(parseInt(hex4, 16));
          i += 4;
        } else {
          out += esc;
        }
        break;
      }
      default:
        out += esc;
        break;
    }
  }
  return out;
}

function parseNamedClauseItemsFromText(
  braceExpr: string,
): Array<{ imported: string; local: string }> {
  const inner = braceExpr.trim().replace(/^\{/, '').replace(/\}$/, '');
  const items: Array<{ imported: string; local: string }> = [];
  let pos = 0;
  const len = inner.length;
  const skipLocalWs = () => {
    while (pos < len && /[ \t\r\n\f\v]/.test(inner[pos])) pos += 1;
  };
  const readName = (): string | null => {
    skipLocalWs();
    if (pos >= len) return null;
    if (inner[pos] === '"' || inner[pos] === "'") {
      const q = inner[pos];
      const start = pos;
      pos += 1;
      while (pos < len) {
        if (inner[pos] === '\\') {
          pos += 2;
          continue;
        }
        if (inner[pos] === q) {
          pos += 1;
          break;
        }
        pos += 1;
      }
      return decodeJsStringLiteral(inner.slice(start, pos));
    }
    const cp = inner.codePointAt(pos) ?? 0;
    const cpStr = cp > 0xffff ? String.fromCodePoint(cp) : inner[pos];
    if (!/^[\p{ID_Start}_$]$/u.test(cpStr)) return null;
    const start = pos;
    pos += cpStr.length;
    while (pos < len) {
      const ncp = inner.codePointAt(pos) ?? 0;
      const nStr = ncp > 0xffff ? String.fromCodePoint(ncp) : inner[pos];
      if (!/^[\p{ID_Continue}$]$/u.test(nStr)) break;
      pos += nStr.length;
    }
    return inner.slice(start, pos);
  };
  while (pos < len) {
    skipLocalWs();
    if (pos >= len) break;
    if (inner[pos] === ',') {
      pos += 1;
      continue;
    }
    const first = readName();
    if (first == null) break;
    skipLocalWs();
    let second = first;
    const savePos = pos;
    const maybeAs = readName();
    if (maybeAs === 'as') {
      const aliased = readName();
      if (aliased != null) second = aliased;
    } else {
      pos = savePos;
    }
    items.push({ imported: first, local: second });
    skipLocalWs();
    if (pos < len && inner[pos] === ',') pos += 1;
  }
  return items;
}

function convertNamedImportBraces(braceExpr: string): string {
  const items = parseNamedClauseItemsFromText(braceExpr);
  if (items.length === 0) return '';
  const parts = items.map(({ imported, local }) => {
    const isSimpleIdent = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(imported);
    if (isSimpleIdent && imported === local && imported !== 'default') {
      return local;
    }
    return `${isSimpleIdent ? imported : JSON.stringify(imported)}: ${local}`;
  });
  return `{ ${parts.join(', ')} }`;
}

function convertImportClauseToTargetExpr(
  rawClause: string,
  targetExpr: string,
  exactDefault = false,
): string {
  const clause = rawClause.trim();
  const defaultExpr = exactDefault
    ? `(${targetExpr}).default`
    : `(${targetExpr}).default ?? ${targetExpr}`;
  if (clause.startsWith('{') && clause.endsWith('}')) {
    const destruct = convertNamedImportBraces(clause);
    return destruct ? `const ${destruct} = ${targetExpr};` : `void ${targetExpr};`;
  }
  const starMatch = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(clause);
  if (starMatch) {
    return `const ${starMatch[1]} = ${targetExpr};`;
  }
  const commaIdx = clause.indexOf(',');
  if (commaIdx > 0) {
    const defPart = clause.slice(0, commaIdx).trim();
    const restPart = clause.slice(commaIdx + 1).trim();
    const stmts = [`const ${defPart} = ${defaultExpr};`];
    if (restPart.startsWith('{') && restPart.endsWith('}')) {
      const destruct = convertNamedImportBraces(restPart);
      if (destruct) stmts.push(`const ${destruct} = ${targetExpr};`);
    } else {
      const restStar = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(restPart);
      if (restStar) {
        stmts.push(`const ${restStar[1]} = ${targetExpr};`);
      }
    }
    return stmts.join(' ');
  }
  if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(clause)) {
    return `const ${clause} = ${defaultExpr};`;
  }
  return `void ${targetExpr};`;
}

function convertCyclicImportClause(rawClause: string, targetRelJson: string): string {
  const clause = rawClause.trim();
  const bindNamedList = (braceExpr: string): string => {
    const items = parseNamedClauseItemsFromText(braceExpr);
    if (items.length === 0) return `void __TAVERN_CYCLE_NS__(${targetRelJson});`;
    return items
      .map(
        ({ imported, local }) =>
          `const ${local} = __TAVERN_CYCLE_BIND__(${targetRelJson}, ${JSON.stringify(imported)});`,
      )
      .join(' ');
  };

  if (clause.startsWith('{') && clause.endsWith('}')) {
    return bindNamedList(clause);
  }
  const starMatch = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(clause);
  if (starMatch) {
    return `const ${starMatch[1]} = __TAVERN_CYCLE_NS__(${targetRelJson});`;
  }
  const commaIdx = clause.indexOf(',');
  if (commaIdx > 0) {
    const defPart = clause.slice(0, commaIdx).trim();
    const restPart = clause.slice(commaIdx + 1).trim();
    const stmts = [`const ${defPart} = __TAVERN_CYCLE_BIND__(${targetRelJson}, "default");`];
    if (restPart.startsWith('{') && restPart.endsWith('}')) {
      stmts.push(bindNamedList(restPart));
    } else {
      const restStar = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(restPart);
      if (restStar) {
        stmts.push(`const ${restStar[1]} = __TAVERN_CYCLE_NS__(${targetRelJson});`);
      }
    }
    return stmts.join(' ');
  }
  if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(clause)) {
    return `const ${clause} = __TAVERN_CYCLE_BIND__(${targetRelJson}, "default");`;
  }
  return `void __TAVERN_CYCLE_NS__(${targetRelJson});`;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'await',
  'yield',
  'else',
  'do',
]);

const CONTROL_HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'catch']);

interface JsMaskAnalysis {
  /** Same-length string with comments & template literal static text blanked to spaces (newlines preserved) */
  commentAndTemplateMasked: string;
  /** Non-code spans (comments, strings, regex literals, template literal static text) */
  nonCodeSpans: Array<[number, number]>;
  /** Exact UTF-16 start offsets of top-level `export` keywords (braceDepth === 0, outside parens/brackets/templates/dot-access) */
  topLevelExportOffsets: number[];
  /** Exact UTF-16 start offsets of top-level `import` keywords (braceDepth === 0, outside parens/brackets/templates/dot-access) */
  topLevelImportOffsets: number[];
}

/**
 * Single-pass JS lexical scanner that masks comments and records non-code spans
 * plus exact top-level `import`/`export` keyword offsets so module rewriters never
 * corrupt comments, strings, regexes, template literals, or nested blocks.
 */
function analyzeJsNonCodeSpans(src: string): JsMaskAnalysis {
  // Note: JS strings are UTF-16 code units; iterate by code unit index for exact offset alignment!
  const len = src.length;
  const masked = new Array<string>(len);
  for (let k = 0; k < len; k += 1) masked[k] = src[k];

  const nonCodeSpans: Array<[number, number]> = [];
  const topLevelExportOffsets: number[] = [];
  const topLevelImportOffsets: number[] = [];
  const blankRange = (start: number, end: number) => {
    for (let k = start; k < end; k += 1) {
      const ch = src[k];
      if (ch !== '\n' && ch !== '\r') masked[k] = ' ';
    }
  };

  let canStartRegex = true;
  let pendingControlParen = false;
  let afterDot = false;
  const parenStack: boolean[] = [];
  const templateBraceDepthStack: number[] = [];
  let braceDepth = 0;
  let bracketDepth = 0;

  let i = 0;
  while (i < len) {
    const ch = src[i];
    const next = i + 1 < len ? src[i + 1] : '';

    // Resume template literal after matching `}` of `${ ... }`
    if (
      ch === '}' &&
      templateBraceDepthStack.length > 0 &&
      braceDepth === templateBraceDepthStack[templateBraceDepthStack.length - 1]
    ) {
      templateBraceDepthStack.pop();
      const spanStart = i;
      i += 1;
      while (i < len) {
        const tc = src[i];
        if (tc === '\\') {
          i += src[i + 1] === '\r' && src[i + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (tc === '`') {
          i += 1;
          nonCodeSpans.push([spanStart, i]);
          blankRange(spanStart, i);
          canStartRegex = false;
          afterDot = false;
          break;
        }
        if (tc === '$' && src[i + 1] === '{') {
          i += 2;
          nonCodeSpans.push([spanStart, i]);
          blankRange(spanStart, i);
          templateBraceDepthStack.push(braceDepth);
          canStartRegex = true;
          afterDot = false;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Whitespace
    if (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\r' ||
      ch === '\n' ||
      ch === '\f' ||
      ch === '\v' ||
      ch === '\uFEFF'
    ) {
      i += 1;
      continue;
    }

    // Line comment `//...`
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i += 1;
      nonCodeSpans.push([start, i]);
      blankRange(start, i);
      continue;
    }

    // Block comment `/*...*/`
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i = Math.min(len, i + 2);
      nonCodeSpans.push([start, i]);
      blankRange(start, i);
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        const sc = src[i];
        if (sc === '\\') {
          i += src[i + 1] === '\r' && src[i + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (sc === quote || sc === '\n' || sc === '\r') {
          if (sc === quote) i += 1;
          break;
        }
        i += 1;
      }
      nonCodeSpans.push([start, i]);
      canStartRegex = false;
      pendingControlParen = false;
      afterDot = false;
      continue;
    }

    // Template literal `` `...` ``
    if (ch === '`') {
      const start = i;
      i += 1;
      while (i < len) {
        const tc = src[i];
        if (tc === '\\') {
          i += src[i + 1] === '\r' && src[i + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (tc === '`') {
          i += 1;
          nonCodeSpans.push([start, i]);
          blankRange(start, i);
          canStartRegex = false;
          pendingControlParen = false;
          afterDot = false;
          break;
        }
        if (tc === '$' && src[i + 1] === '{') {
          i += 2;
          nonCodeSpans.push([start, i]);
          blankRange(start, i);
          templateBraceDepthStack.push(braceDepth);
          canStartRegex = true;
          pendingControlParen = false;
          afterDot = false;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Regex literal `/.../`
    if (ch === '/' && canStartRegex) {
      const start = i;
      i += 1;
      let inCharClass = false;
      while (i < len) {
        const rc = src[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') {
          inCharClass = true;
          i += 1;
          continue;
        }
        if (rc === ']' && inCharClass) {
          inCharClass = false;
          i += 1;
          continue;
        }
        if (rc === '/' && !inCharClass) {
          i += 1;
          while (i < len && /[a-z]/i.test(src[i])) i += 1;
          break;
        }
        if (rc === '\n' || rc === '\r') {
          break;
        }
        i += 1;
      }
      nonCodeSpans.push([start, i]);
      canStartRegex = false;
      pendingControlParen = false;
      afterDot = false;
      continue;
    }

    // Identifier / keyword (including Unicode ES identifiers)
    const cp = src.codePointAt(i) ?? 0;
    const cpStr = cp > 0xffff ? String.fromCodePoint(cp) : ch;
    if (/^[\p{ID_Start}_$]$/u.test(cpStr)) {
      const start = i;
      i += cpStr.length;
      while (i < len) {
        const nextCp = src.codePointAt(i) ?? 0;
        const nextStr = nextCp > 0xffff ? String.fromCodePoint(nextCp) : src[i];
        if (!/^[\p{ID_Continue}$]$/u.test(nextStr)) break;
        i += nextStr.length;
      }
      const word = src.slice(start, i);
      if (
        !afterDot &&
        braceDepth === 0 &&
        parenStack.length === 0 &&
        bracketDepth === 0 &&
        templateBraceDepthStack.length === 0
      ) {
        if (word === 'export') {
          topLevelExportOffsets.push(start);
        } else if (word === 'import') {
          topLevelImportOffsets.push(start);
        }
      }
      if (!afterDot && CONTROL_HEADER_KEYWORDS.has(word)) {
        pendingControlParen = true;
        canStartRegex = true;
      } else if (!afterDot && REGEX_PRECEDING_KEYWORDS.has(word)) {
        pendingControlParen = false;
        canStartRegex = true;
      } else {
        pendingControlParen = false;
        canStartRegex = false;
      }
      afterDot = false;
      continue;
    }

    // Number (including leading-dot decimals like `.5` and exponents like `1e+2`)
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      i = readNumericLiteralEnd(src, i);
      canStartRegex = false;
      pendingControlParen = false;
      afterDot = false;
      continue;
    }

    // Punctuation / operators
    if (ch === '(') {
      parenStack.push(pendingControlParen);
      pendingControlParen = false;
      canStartRegex = true;
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === ')') {
      const wasControl = parenStack.pop() ?? false;
      canStartRegex = wasControl;
      pendingControlParen = false;
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      canStartRegex = true;
      pendingControlParen = false;
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      canStartRegex = true;
      pendingControlParen = false;
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      canStartRegex = true;
      pendingControlParen = false;
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      canStartRegex = false;
      pendingControlParen = false;
      afterDot = false;
      i += 1;
      continue;
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      canStartRegex = false;
      pendingControlParen = false;
      afterDot = false;
      i += 2;
      continue;
    }
    if (ch === '.') {
      afterDot = true;
      canStartRegex = false;
      pendingControlParen = false;
      i += 1;
      continue;
    }

    canStartRegex = true;
    pendingControlParen = false;
    afterDot = false;
    i += 1;
  }

  return {
    commentAndTemplateMasked: masked.join(''),
    nonCodeSpans,
    topLevelExportOffsets,
    topLevelImportOffsets,
  };
}

function findSpanAtOffset(
  offset: number,
  spans: Array<[number, number]>,
): [number, number] | null {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (offset < span[0]) {
      hi = mid - 1;
    } else if (offset >= span[1]) {
      lo = mid + 1;
    } else {
      return span;
    }
  }
  return null;
}

function isOffsetInSpans(offset: number, spans: Array<[number, number]>): boolean {
  return findSpanAtOffset(offset, spans) !== null;
}

function skipWs(masked: string, pos: number): number {
  let i = pos;
  const len = masked.length;
  while (i < len) {
    const ch = masked[i];
    if (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\r' ||
      ch === '\n' ||
      ch === '\f' ||
      ch === '\v' ||
      ch === '\uFEFF'
    ) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function skipWsNoNewline(masked: string, pos: number): number {
  let i = pos;
  const len = masked.length;
  while (i < len) {
    const ch = masked[i];
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v' || ch === '\uFEFF') {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function readIdentAt(
  masked: string,
  pos: number,
): { text: string; start: number; end: number } | null {
  const len = masked.length;
  if (pos >= len) return null;
  const cp = masked.codePointAt(pos) ?? 0;
  const cpStr = cp > 0xffff ? String.fromCodePoint(cp) : masked[pos];
  if (!/^[\p{ID_Start}_$]$/u.test(cpStr)) return null;
  let i = pos + cpStr.length;
  while (i < len) {
    const ncp = masked.codePointAt(i) ?? 0;
    const nStr = ncp > 0xffff ? String.fromCodePoint(ncp) : masked[i];
    if (!/^[\p{ID_Continue}$]$/u.test(nStr)) break;
    i += nStr.length;
  }
  return { text: masked.slice(pos, i), start: pos, end: i };
}

function isJsIdentContinueChar(str: string, pos: number): boolean {
  if (pos < 0 || pos >= str.length) return false;
  const code = str.charCodeAt(pos);
  // Handle trailing low surrogate by stepping back to its high surrogate
  let cp: number;
  if (code >= 0xdc00 && code <= 0xdfff && pos > 0) {
    const prev = str.charCodeAt(pos - 1);
    cp = prev >= 0xd800 && prev <= 0xdbff ? (str.codePointAt(pos - 1) ?? code) : code;
  } else {
    cp = str.codePointAt(pos) ?? code;
  }
  const ch = cp > 0xffff ? String.fromCodePoint(cp) : String.fromCharCode(cp);
  return /^[\p{ID_Continue}$]$/u.test(ch);
}

function isPrecededByDotOrIdentPart(masked: string, startIdx: number): boolean {
  if (startIdx > 0 && isJsIdentContinueChar(masked, startIdx - 1)) {
    return true;
  }
  let prevIdx = startIdx - 1;
  while (prevIdx >= 0 && /[ \t\r\n\f\v\uFEFF]/.test(masked[prevIdx])) prevIdx -= 1;
  return prevIdx >= 0 && masked[prevIdx] === '.';
}

function isFollowedByIdentPart(masked: string, endIdx: number): boolean {
  return endIdx < masked.length && isJsIdentContinueChar(masked, endIdx);
}

function readNumericLiteralEnd(src: string, pos: number): number {
  const len = src.length;
  let i = pos;
  if (i >= len) return i;
  if (src[i] === '0' && i + 1 < len && /[xXoObB]/.test(src[i + 1])) {
    i += 2;
    while (i < len && /[0-9a-fA-F_]/.test(src[i])) i += 1;
    if (i < len && src[i] === 'n') i += 1;
    return i;
  }
  while (i < len && /[0-9_]/.test(src[i])) i += 1;
  if (i < len && src[i] === '.') {
    i += 1;
    while (i < len && /[0-9_]/.test(src[i])) i += 1;
  }
  if (i < len && (src[i] === 'e' || src[i] === 'E')) {
    let j = i + 1;
    if (j < len && (src[j] === '+' || src[j] === '-')) j += 1;
    if (j < len && /[0-9]/.test(src[j])) {
      i = j;
      while (i < len && /[0-9_]/.test(src[i])) i += 1;
    }
  }
  if (i < len && src[i] === 'n') i += 1;
  return i;
}

function formatModuleExportNameForClause(name: string): string {
  return /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(name) ? name : JSON.stringify(name);
}

function readStringLiteralAt(
  src: string,
  spans: Array<[number, number]>,
  pos: number,
): { value: string; raw: string; start: number; end: number } | null {
  if (pos >= src.length) return null;
  const ch = src[pos];
  if (ch !== "'" && ch !== '"') return null;
  const span = findSpanAtOffset(pos, spans);
  if (!span || span[0] !== pos) return null;
  const raw = src.slice(span[0], span[1]);
  return {
    value: decodeJsStringLiteral(raw),
    raw,
    start: span[0],
    end: span[1],
  };
}

function readModuleExportNameAt(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  pos: number,
): { value: string; isString: boolean; start: number; end: number } | null {
  const str = readStringLiteralAt(src, spans, pos);
  if (str) {
    return { value: str.value, isString: true, start: str.start, end: str.end };
  }
  const id = readIdentAt(masked, pos);
  if (id) {
    return { value: id.text, isString: false, start: id.start, end: id.end };
  }
  return null;
}

function skipBalancedDelim(
  src: string,
  spans: Array<[number, number]>,
  pos: number,
  openCh: string,
  closeCh: string,
): number {
  if (pos >= src.length || src[pos] !== openCh) return -1;
  let depth = 1;
  let i = pos + 1;
  const len = src.length;
  while (i < len && depth > 0) {
    const span = findSpanAtOffset(i, spans);
    if (span) {
      i = span[1];
      continue;
    }
    const ch = src[i];
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) depth -= 1;
    i += 1;
  }
  return depth === 0 ? i : -1;
}

function skipOptionalImportAttributes(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  pos: number,
): number {
  const afterWs = skipWsNoNewline(masked, pos);
  const id = readIdentAt(masked, afterWs);
  if (!id || (id.text !== 'with' && id.text !== 'assert')) return pos;
  const bracePos = skipWs(masked, id.end);
  if (masked[bracePos] !== '{') return pos;
  const afterBrace = skipBalancedDelim(src, spans, bracePos, '{', '}');
  return afterBrace > 0 ? afterBrace : pos;
}

function skipOptionalSemicolon(masked: string, pos: number): number {
  const next = skipWs(masked, pos);
  return masked[next] === ';' ? next + 1 : pos;
}

function parseNamedListRange(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  innerStart: number,
  innerEnd: number,
): Array<{ first: string; second: string }> {
  const items: Array<{ first: string; second: string }> = [];
  let pos = innerStart;
  while (pos < innerEnd) {
    pos = skipWs(masked, pos);
    if (pos >= innerEnd) break;
    if (masked[pos] === ',') {
      pos += 1;
      continue;
    }
    const first = readModuleExportNameAt(src, masked, spans, pos);
    if (!first) break;
    pos = skipWs(masked, first.end);
    let second = first.value;
    const maybeAs = readIdentAt(masked, pos);
    if (maybeAs && maybeAs.text === 'as') {
      const aliased = readModuleExportNameAt(src, masked, spans, skipWs(masked, maybeAs.end));
      if (aliased) {
        second = aliased.value;
        pos = aliased.end;
      } else {
        pos = maybeAs.end;
      }
    }
    items.push({ first: first.value, second });
    pos = skipWs(masked, pos);
    if (pos < innerEnd && masked[pos] === ',') pos += 1;
  }
  return items;
}

function replaceRanges(
  src: string,
  edits: Array<{ start: number; end: number; replacement: string }>,
): string {
  if (edits.length === 0) return src;
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor) continue;
    parts.push(src.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }
  parts.push(src.slice(cursor));
  return parts.join('');
}

function normalizePosixExtPath(rawPath: string): string {
  const clean = String(rawPath || '')
    .split(/[?#]/, 1)[0]
    .replace(/\\/g, '/');
  const out: string[] = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join('/');
}

type ClassifiedModuleSpec =
  | { kind: 'external' }
  | { kind: 'st-host' }
  | { kind: 'internal'; candidateRelPath: string; resolvedRelPath: string | null };

function classifyManagedExtSpecifier(
  extId: string,
  fromRelPath: string,
  rawSpec: string,
  moduleMap: Record<string, string>,
): ClassifiedModuleSpec {
  const trimmed = String(rawSpec || '').trim();
  let rawWithoutQuery = trimmed.split(/[?#]/, 1)[0];
  if (!rawWithoutQuery) return { kind: 'external' };

  const extRootPrefix = `/scripts/extensions/third-party/${extId}/`;
  if (/^https?:\/\//i.test(rawWithoutQuery)) {
    try {
      const parsedUrl = new URL(rawWithoutQuery);
      if (
        parsedUrl.pathname.startsWith(extRootPrefix) ||
        parsedUrl.pathname.startsWith(`/scripts/extensions/${extId}/`)
      ) {
        rawWithoutQuery = parsedUrl.pathname.startsWith(extRootPrefix)
          ? parsedUrl.pathname
          : `${extRootPrefix}${parsedUrl.pathname.slice(`/scripts/extensions/${extId}/`.length)}`;
      } else {
        return { kind: 'external' };
      }
    } catch {
      return { kind: 'external' };
    }
  } else if (/^(?:data:|blob:|node:)/i.test(rawWithoutQuery)) {
    return { kind: 'external' };
  }
  const withoutQuery = rawWithoutQuery;

  const extRootParts = ['scripts', 'extensions', 'third-party', extId];
  const extShortRootParts = ['scripts', 'extensions', extId];

  const resolveCandidateInMap = (relCandidate: string): string | null => {
    const candidates = [
      relCandidate,
      `${relCandidate}.js`,
      `${relCandidate}.mjs`,
      `${relCandidate}/index.js`,
      `${relCandidate}/index.mjs`,
    ];
    for (const c of candidates) {
      if (Object.prototype.hasOwnProperty.call(moduleMap, c)) {
        return c;
      }
    }
    return null;
  };

  if (withoutQuery.startsWith('/')) {
    const absParts: string[] = [];
    for (const seg of withoutQuery.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        absParts.pop();
      } else {
        absParts.push(seg);
      }
    }
    const isInsideExt =
      absParts.length > extRootParts.length &&
      extRootParts.every((seg, idx) => absParts[idx] === seg);
    const isInsideShortExt =
      !isInsideExt &&
      absParts.length > extShortRootParts.length &&
      extShortRootParts.every((seg, idx) => absParts[idx] === seg);
    if (isInsideExt || isInsideShortExt) {
      const prefixLen = isInsideExt ? extRootParts.length : extShortRootParts.length;
      const candidateRel = absParts.slice(prefixLen).join('/');
      return {
        kind: 'internal',
        candidateRelPath: candidateRel,
        resolvedRelPath: resolveCandidateInMap(candidateRel),
      };
    }
    if (/^\/(?:script\.js|scripts\/|lib\/)/i.test(withoutQuery)) {
      return { kind: 'st-host' };
    }
    return { kind: 'external' };
  }

  if (!/^\.\.?(?:\/|$)/.test(withoutQuery)) {
    return { kind: 'external' };
  }

  const fromParts = fromRelPath.split('/').filter(Boolean);
  const dirParts = [...extRootParts, ...fromParts.slice(0, -1)];
  for (const seg of withoutQuery.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (dirParts.length > 0) dirParts.pop();
    } else {
      dirParts.push(seg);
    }
  }

  const staysInsideExt =
    dirParts.length > extRootParts.length &&
    extRootParts.every((seg, idx) => dirParts[idx] === seg);

  if (!staysInsideExt) {
    return { kind: 'st-host' };
  }

  const candidateRelPath = dirParts.slice(extRootParts.length).join('/');
  return {
    kind: 'internal',
    candidateRelPath,
    resolvedRelPath: resolveCandidateInMap(candidateRelPath),
  };
}

interface ScannedModuleStatement {
  kind:
    | 'static-import'
    | 'side-effect-import'
    | 'export-from'
    | 'dynamic-import'
    | 'dynamic-import-expr';
  start: number;
  end: number;
  specStart: number;
  specEnd: number;
  spec: string;
  clause?: string;
}

type ParsedTopLevelExport =
  | {
      kind: 'export-star-from';
      start: number;
      end: number;
      specStart: number;
      specEnd: number;
      spec: string;
    }
  | {
      kind: 'export-star-as-from';
      start: number;
      end: number;
      specStart: number;
      specEnd: number;
      spec: string;
      exported: string;
    }
  | {
      kind: 'export-named-from';
      start: number;
      end: number;
      specStart: number;
      specEnd: number;
      spec: string;
      items: Array<{ imported: string; exported: string }>;
    }
  | {
      kind: 'export-named-local';
      start: number;
      end: number;
      items: Array<{ local: string; exported: string }>;
    }
  | {
      kind: 'export-function';
      start: number;
      declStart: number;
      name: string;
    }
  | {
      kind: 'export-class';
      start: number;
      declStart: number;
      name: string;
    }
  | {
      kind: 'export-var';
      start: number;
      declStart: number;
      names: string[];
    }
  | {
      kind: 'export-default-function';
      start: number;
      declStart: number;
      name: string | null;
      insertNameAt?: number;
    }
  | {
      kind: 'export-default-class';
      start: number;
      declStart: number;
      name: string | null;
      insertNameAt?: number;
    }
  | {
      kind: 'export-default-expr';
      start: number;
      defaultEnd: number;
    };

const INIT_CONTINUATION_PREV_KEYWORDS = new Set([
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'yield',
  'return',
  'throw',
]);
const INIT_CONTINUATION_NEXT_KEYWORDS = new Set(['in', 'instanceof']);
const TOP_LEVEL_DECL_STOP_CHARS = new Set([',', ';']);
const ARRAY_PATTERN_STOP_CHARS = new Set([',', ']']);
const OBJECT_PATTERN_STOP_CHARS = new Set([',', '}']);

function skipInitializerUntil(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  startPos: number,
  stopChars: Set<string>,
  allowAsi: boolean,
): number {
  const len = src.length;
  let i = startPos;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let templateDepth = 0;
  let lastTokenKind: 'none' | 'value' | 'op' = 'none';
  let afterDot = false;

  const shouldStopAtAsi = (afterNewlinePos: number): boolean => {
    if (!allowAsi) return false;
    if (parenDepth !== 0 || braceDepth !== 0 || bracketDepth !== 0 || templateDepth !== 0) {
      return false;
    }
    if (lastTokenKind !== 'value') return false;
    const nextPos = skipWs(masked, afterNewlinePos);
    if (nextPos >= len) return true;
    const nextCh = masked[nextPos];
    if (nextCh === ',' || nextCh === ';') return false;
    // Per ES grammar, `[no LineTerminator here] ++` / `--` forces ASI before prefix update expressions
    if (
      (nextCh === '+' && masked[nextPos + 1] === '+') ||
      (nextCh === '-' && masked[nextPos + 1] === '-')
    ) {
      return true;
    }
    const nextIdent = readIdentAt(masked, nextPos);
    if (nextIdent) {
      return !INIT_CONTINUATION_NEXT_KEYWORDS.has(nextIdent.text);
    }
    if (nextCh === '{' || nextCh === '}' || nextCh === '~') return true;
    if (nextCh === '!' && masked[nextPos + 1] !== '=') return true;
    if (nextCh === "'" || nextCh === '"' || /[0-9]/.test(nextCh)) return true;
    return false;
  };

  while (i < len) {
    const span = findSpanAtOffset(i, spans);
    if (span && span[0] === i) {
      const [s, e] = span;
      const first = src[s];
      const second = s + 1 < len ? src[s + 1] : '';
      if (first === '/' && (second === '/' || second === '*')) {
        const hasNewline =
          second === '*' && (src.slice(s, e).includes('\n') || src.slice(s, e).includes('\r'));
        if (hasNewline && shouldStopAtAsi(e)) {
          return s;
        }
        i = e;
        continue;
      }
      if (first === '`' || first === '}') {
        const closesInterp = first === '}';
        const opensInterp = e - s >= 2 && src[e - 2] === '$' && src[e - 1] === '{';
        if (closesInterp) templateDepth = Math.max(0, templateDepth - 1);
        if (opensInterp) templateDepth += 1;
        lastTokenKind = opensInterp ? 'op' : 'value';
        afterDot = false;
        i = e;
        continue;
      }
      // String or regex literal
      lastTokenKind = 'value';
      afterDot = false;
      i = e;
      continue;
    }

    const ch = masked[i];
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v' || ch === '\uFEFF') {
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (shouldStopAtAsi(i + 1)) {
        return i;
      }
      i += 1;
      continue;
    }

    const atZero =
      parenDepth === 0 && braceDepth === 0 && bracketDepth === 0 && templateDepth === 0;
    if (atZero && stopChars.has(ch)) {
      return i;
    }

    if (ch === '(') {
      parenDepth += 1;
      lastTokenKind = 'op';
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) return i;
      parenDepth -= 1;
      lastTokenKind = 'value';
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      lastTokenKind = 'op';
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (braceDepth === 0) return i;
      braceDepth -= 1;
      lastTokenKind = 'value';
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      lastTokenKind = 'op';
      afterDot = false;
      i += 1;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth === 0) return i;
      bracketDepth -= 1;
      lastTokenKind = 'value';
      afterDot = false;
      i += 1;
      continue;
    }

    const id = readIdentAt(masked, i);
    if (id) {
      lastTokenKind = !afterDot && INIT_CONTINUATION_PREV_KEYWORDS.has(id.text) ? 'op' : 'value';
      afterDot = false;
      i = id.end;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(masked[i + 1]))) {
      i = readNumericLiteralEnd(masked, i);
      lastTokenKind = 'value';
      afterDot = false;
      continue;
    }

    if ((ch === '+' && masked[i + 1] === '+') || (ch === '-' && masked[i + 1] === '-')) {
      lastTokenKind = lastTokenKind === 'value' ? 'value' : 'op';
      afterDot = false;
      i += 2;
      continue;
    }

    if (ch === '.') {
      lastTokenKind = 'op';
      afterDot = true;
      i += 1;
      continue;
    }

    lastTokenKind = 'op';
    afterDot = false;
    i += 1;
  }

  return i;
}

function parseBindingPattern(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  startPos: number,
  outNames: string[],
): number {
  const len = src.length;
  let pos = skipWs(masked, startPos);
  if (pos >= len) return pos;

  const id = readIdentAt(masked, pos);
  if (id) {
    outNames.push(id.text);
    return id.end;
  }

  if (masked[pos] === '[') {
    pos += 1;
    while (pos < len) {
      pos = skipWs(masked, pos);
      if (pos >= len) break;
      if (masked[pos] === ']') return pos + 1;
      if (masked[pos] === ',') {
        pos += 1;
        continue;
      }
      if (masked.startsWith('...', pos)) {
        const nextPos = parseBindingPattern(src, masked, spans, pos + 3, outNames);
        if (nextPos <= pos + 3) break;
        pos = skipWs(masked, nextPos);
        if (masked[pos] === ',') pos += 1;
        continue;
      }
      const nextPos = parseBindingPattern(src, masked, spans, pos, outNames);
      if (nextPos <= pos) break;
      pos = skipWs(masked, nextPos);
      if (masked[pos] === '=') {
        pos = skipInitializerUntil(src, masked, spans, pos + 1, ARRAY_PATTERN_STOP_CHARS, false);
      }
      if (masked[pos] === ',') pos += 1;
    }
    return pos;
  }

  if (masked[pos] === '{') {
    pos += 1;
    while (pos < len) {
      pos = skipWs(masked, pos);
      if (pos >= len) break;
      if (masked[pos] === '}') return pos + 1;
      if (masked[pos] === ',') {
        pos += 1;
        continue;
      }
      if (masked.startsWith('...', pos)) {
        const nextPos = parseBindingPattern(src, masked, spans, pos + 3, outNames);
        if (nextPos <= pos + 3) break;
        pos = skipWs(masked, nextPos);
        if (masked[pos] === ',') pos += 1;
        continue;
      }
      const propStart = pos;
      if (masked[pos] === '[') {
        const afterComputed = skipBalancedDelim(src, spans, pos, '[', ']');
        if (afterComputed < 0) break;
        pos = skipWs(masked, afterComputed);
        if (masked[pos] === ':') {
          pos = parseBindingPattern(src, masked, spans, pos + 1, outNames);
        }
      } else {
        const strKey = readStringLiteralAt(src, spans, pos);
        if (strKey) {
          pos = skipWs(masked, strKey.end);
          if (masked[pos] === ':') {
            pos = parseBindingPattern(src, masked, spans, pos + 1, outNames);
          }
        } else if (
          /[0-9]/.test(masked[pos]) ||
          (masked[pos] === '.' && pos + 1 < len && /[0-9]/.test(masked[pos + 1]))
        ) {
          pos = readNumericLiteralEnd(masked, pos);
          pos = skipWs(masked, pos);
          if (masked[pos] === ':') {
            pos = parseBindingPattern(src, masked, spans, pos + 1, outNames);
          }
        } else {
          const propId = readIdentAt(masked, pos);
          if (!propId) break;
          pos = skipWs(masked, propId.end);
          if (masked[pos] === ':') {
            pos = parseBindingPattern(src, masked, spans, pos + 1, outNames);
          } else {
            outNames.push(propId.text);
          }
        }
      }
      if (pos <= propStart) break;
      pos = skipWs(masked, pos);
      if (masked[pos] === '=') {
        pos = skipInitializerUntil(src, masked, spans, pos + 1, OBJECT_PATTERN_STOP_CHARS, false);
      }
      if (masked[pos] === ',') pos += 1;
    }
    return pos;
  }

  return pos;
}

function parseVariableDeclarationListNames(
  src: string,
  masked: string,
  spans: Array<[number, number]>,
  startPos: number,
): string[] {
  const names: string[] = [];
  const len = src.length;
  let pos = skipWs(masked, startPos);

  while (pos < len) {
    const nextPos = parseBindingPattern(src, masked, spans, pos, names);
    if (nextPos <= pos) break;
    pos = skipWs(masked, nextPos);
    if (masked[pos] === '=') {
      pos = skipInitializerUntil(src, masked, spans, pos + 1, TOP_LEVEL_DECL_STOP_CHARS, true);
      pos = skipWs(masked, pos);
    }
    if (masked[pos] === ',') {
      pos = skipWs(masked, pos + 1);
      continue;
    }
    break;
  }

  return names;
}

function parseTopLevelExports(
  src: string,
  analysis: JsMaskAnalysis,
): ParsedTopLevelExport[] {
  const masked = analysis.commentAndTemplateMasked;
  const spans = analysis.nonCodeSpans;
  const parsed: ParsedTopLevelExport[] = [];

  for (const kwIdx of analysis.topLevelExportOffsets) {
    let pos = skipWs(masked, kwIdx + 'export'.length);
    if (pos >= src.length) continue;

    // 1. `export * from '...'` or `export * as ns from '...'`
    if (masked[pos] === '*') {
      pos = skipWs(masked, pos + 1);
      const maybeAs = readIdentAt(masked, pos);
      if (maybeAs && maybeAs.text === 'as') {
        const nsName = readModuleExportNameAt(src, masked, spans, skipWs(masked, maybeAs.end));
        if (!nsName) continue;
        const fromKw = readIdentAt(masked, skipWs(masked, nsName.end));
        if (!fromKw || fromKw.text !== 'from') continue;
        const specLit = readStringLiteralAt(src, spans, skipWs(masked, fromKw.end));
        if (!specLit) continue;
        const afterAttrs = skipOptionalImportAttributes(src, masked, spans, specLit.end);
        const end = skipOptionalSemicolon(masked, afterAttrs);
        parsed.push({
          kind: 'export-star-as-from',
          start: kwIdx,
          end,
          specStart: specLit.start,
          specEnd: specLit.end,
          spec: specLit.value,
          exported: nsName.value,
        });
      } else {
        if (!maybeAs || maybeAs.text !== 'from') continue;
        const specLit = readStringLiteralAt(src, spans, skipWs(masked, maybeAs.end));
        if (!specLit) continue;
        const afterAttrs = skipOptionalImportAttributes(src, masked, spans, specLit.end);
        const end = skipOptionalSemicolon(masked, afterAttrs);
        parsed.push({
          kind: 'export-star-from',
          start: kwIdx,
          end,
          specStart: specLit.start,
          specEnd: specLit.end,
          spec: specLit.value,
        });
      }
      continue;
    }

    // 2. `export { ... }` or `export { ... } from '...'`
    if (masked[pos] === '{') {
      const afterBrace = skipBalancedDelim(src, spans, pos, '{', '}');
      if (afterBrace < 0) continue;
      const rawItems = parseNamedListRange(src, masked, spans, pos + 1, afterBrace - 1);
      const maybeFrom = readIdentAt(masked, skipWs(masked, afterBrace));
      if (maybeFrom && maybeFrom.text === 'from') {
        const specLit = readStringLiteralAt(src, spans, skipWs(masked, maybeFrom.end));
        if (!specLit) continue;
        const afterAttrs = skipOptionalImportAttributes(src, masked, spans, specLit.end);
        const end = skipOptionalSemicolon(masked, afterAttrs);
        parsed.push({
          kind: 'export-named-from',
          start: kwIdx,
          end,
          specStart: specLit.start,
          specEnd: specLit.end,
          spec: specLit.value,
          items: rawItems.map(({ first, second }) => ({ imported: first, exported: second })),
        });
      } else {
        const end = skipOptionalSemicolon(masked, afterBrace);
        parsed.push({
          kind: 'export-named-local',
          start: kwIdx,
          end,
          items: rawItems.map(({ first, second }) => ({ local: first, exported: second })),
        });
      }
      continue;
    }

    const nextIdent = readIdentAt(masked, pos);
    if (!nextIdent) continue;

    // 3. `export default ...`
    if (nextIdent.text === 'default') {
      const afterDefault = skipWs(masked, nextIdent.end);
      const defNext = readIdentAt(masked, afterDefault);

      // 3a. `export default [async] function [*] [Name](...)`
      let fnKw: { text: string; start: number; end: number } | null = null;
      if (defNext?.text === 'function') {
        fnKw = defNext;
      } else if (defNext?.text === 'async') {
        const maybeFn = readIdentAt(masked, skipWsNoNewline(masked, defNext.end));
        if (maybeFn?.text === 'function') {
          fnKw = maybeFn;
        }
      }
      if (fnKw) {
        let p = skipWs(masked, fnKw.end);
        if (masked[p] === '*') {
          p = skipWs(masked, p + 1);
        }
        const fnName = readIdentAt(masked, p);
        if (fnName) {
          parsed.push({
            kind: 'export-default-function',
            start: kwIdx,
            declStart: afterDefault,
            name: fnName.text,
          });
        } else {
          parsed.push({
            kind: 'export-default-function',
            start: kwIdx,
            declStart: afterDefault,
            name: null,
            insertNameAt: p,
          });
        }
        continue;
      }

      // 3b. `export default class [Name] [extends ...] { ... }`
      if (defNext?.text === 'class') {
        const afterClass = skipWs(masked, defNext.end);
        const clsName = readIdentAt(masked, afterClass);
        if (clsName && clsName.text !== 'extends') {
          parsed.push({
            kind: 'export-default-class',
            start: kwIdx,
            declStart: afterDefault,
            name: clsName.text,
          });
        } else {
          parsed.push({
            kind: 'export-default-class',
            start: kwIdx,
            declStart: afterDefault,
            name: null,
            insertNameAt: defNext.end,
          });
        }
        continue;
      }

      // 3c. `export default <AssignmentExpression>`
      parsed.push({
        kind: 'export-default-expr',
        start: kwIdx,
        defaultEnd: nextIdent.end,
      });
      continue;
    }

    // 4. `export [async] function [*] Name(...)`
    let declFnKw: { text: string; start: number; end: number } | null = null;
    if (nextIdent.text === 'function') {
      declFnKw = nextIdent;
    } else if (nextIdent.text === 'async') {
      const maybeFn = readIdentAt(masked, skipWsNoNewline(masked, nextIdent.end));
      if (maybeFn?.text === 'function') {
        declFnKw = maybeFn;
      }
    }
    if (declFnKw) {
      let p = skipWs(masked, declFnKw.end);
      if (masked[p] === '*') {
        p = skipWs(masked, p + 1);
      }
      const fnName = readIdentAt(masked, p);
      if (fnName) {
        parsed.push({
          kind: 'export-function',
          start: kwIdx,
          declStart: nextIdent.start,
          name: fnName.text,
        });
      }
      continue;
    }

    // 5. `export class Name ...`
    if (nextIdent.text === 'class') {
      const clsName = readIdentAt(masked, skipWs(masked, nextIdent.end));
      if (clsName) {
        parsed.push({
          kind: 'export-class',
          start: kwIdx,
          declStart: nextIdent.start,
          name: clsName.text,
        });
      }
      continue;
    }

    // 6. `export const / let / var <VariableDeclarationList>`
    if (nextIdent.text === 'const' || nextIdent.text === 'let' || nextIdent.text === 'var') {
      const names = parseVariableDeclarationListNames(src, masked, spans, nextIdent.end);
      parsed.push({
        kind: 'export-var',
        start: kwIdx,
        declStart: nextIdent.start,
        names,
      });
      continue;
    }
  }

  return parsed;
}

function scanModuleImportExportStatements(
  src: string,
  analysis?: JsMaskAnalysis,
): {
  analysis: JsMaskAnalysis;
  statements: ScannedModuleStatement[];
  exports: ParsedTopLevelExport[];
} {
  const maskInfo = analysis ?? analyzeJsNonCodeSpans(src);
  const masked = maskInfo.commentAndTemplateMasked;
  const spans = maskInfo.nonCodeSpans;
  const statements: ScannedModuleStatement[] = [];
  const occupied: Array<[number, number]> = [];

  const overlapsOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  // 1 & 2. Top-level static `import <clause> from 'spec'` and side-effect `import 'spec'`
  for (const kwIdx of maskInfo.topLevelImportOffsets) {
    let pos = skipWs(masked, kwIdx + 'import'.length);
    if (pos >= src.length) continue;
    // Skip dynamic `import(...)` and `import.meta`
    if (masked[pos] === '(' || masked[pos] === '.') continue;

    // 2. Side-effect `import 'spec'`
    const sideLit = readStringLiteralAt(src, spans, pos);
    if (sideLit) {
      const afterAttrs = skipOptionalImportAttributes(src, masked, spans, sideLit.end);
      const fullEnd = skipOptionalSemicolon(masked, afterAttrs);
      statements.push({
        kind: 'side-effect-import',
        start: kwIdx,
        end: fullEnd,
        specStart: sideLit.start,
        specEnd: sideLit.end,
        spec: sideLit.value,
      });
      occupied.push([kwIdx, fullEnd]);
      continue;
    }

    // 1. Static `import <clause> from 'spec'`
    const clauseStart = pos;
    let validClause = false;
    if (masked[pos] === '*') {
      const asKw = readIdentAt(masked, skipWs(masked, pos + 1));
      if (asKw && asKw.text === 'as') {
        const nsId = readIdentAt(masked, skipWs(masked, asKw.end));
        if (nsId) {
          pos = nsId.end;
          validClause = true;
        }
      }
    } else if (masked[pos] === '{') {
      const afterBrace = skipBalancedDelim(src, spans, pos, '{', '}');
      if (afterBrace > 0) {
        pos = afterBrace;
        validClause = true;
      }
    } else {
      const defId = readIdentAt(masked, pos);
      if (defId) {
        pos = skipWs(masked, defId.end);
        validClause = true;
        if (masked[pos] === ',') {
          pos = skipWs(masked, pos + 1);
          if (masked[pos] === '*') {
            const asKw = readIdentAt(masked, skipWs(masked, pos + 1));
            if (asKw && asKw.text === 'as') {
              const nsId = readIdentAt(masked, skipWs(masked, asKw.end));
              if (nsId) {
                pos = nsId.end;
              } else {
                validClause = false;
              }
            } else {
              validClause = false;
            }
          } else if (masked[pos] === '{') {
            const afterBrace = skipBalancedDelim(src, spans, pos, '{', '}');
            if (afterBrace > 0) {
              pos = afterBrace;
            } else {
              validClause = false;
            }
          } else {
            validClause = false;
          }
        }
      }
    }

    if (!validClause) continue;
    const clauseEnd = pos;
    const fromKw = readIdentAt(masked, skipWs(masked, pos));
    if (!fromKw || fromKw.text !== 'from') continue;
    const specLit = readStringLiteralAt(src, spans, skipWs(masked, fromKw.end));
    if (!specLit) continue;
    const afterAttrs = skipOptionalImportAttributes(src, masked, spans, specLit.end);
    const fullEnd = skipOptionalSemicolon(masked, afterAttrs);
    statements.push({
      kind: 'static-import',
      start: kwIdx,
      end: fullEnd,
      specStart: specLit.start,
      specEnd: specLit.end,
      spec: specLit.value,
      clause: masked.slice(clauseStart, clauseEnd).trim(),
    });
    occupied.push([kwIdx, fullEnd]);
  }

  // 3. Parse all top-level ES2024 `export` declarations (including `export ... from 'spec'`)
  const exports = parseTopLevelExports(src, maskInfo);
  for (const exp of exports) {
    if (
      exp.kind === 'export-star-from' ||
      exp.kind === 'export-star-as-from' ||
      exp.kind === 'export-named-from'
    ) {
      let clause: string;
      if (exp.kind === 'export-star-from') {
        clause = '*';
      } else if (exp.kind === 'export-star-as-from') {
        clause = `* as ${formatModuleExportNameForClause(exp.exported)}`;
      } else {
        clause = `{ ${exp.items
          .map((it) => {
            const impName = formatModuleExportNameForClause(it.imported);
            const expName = formatModuleExportNameForClause(it.exported);
            return it.imported === it.exported ? impName : `${impName} as ${expName}`;
          })
          .join(', ')} }`;
      }
      statements.push({
        kind: 'export-from',
        start: exp.start,
        end: exp.end,
        specStart: exp.specStart,
        specEnd: exp.specEnd,
        spec: exp.spec,
        clause,
      });
      occupied.push([exp.start, exp.end]);
    }
  }

  // 4. Dynamic `import('spec')` (allows inline comments & optional trailing comma)
  let m: RegExpExecArray | null;
  const dynamicImportRe = /\bimport\s*\(\s*(['"])([^'"\r\n]+)\1\s*,?\s*\)/g;
  while ((m = dynamicImportRe.exec(masked))) {
    const fullEnd = m.index + m[0].length;
    if (overlapsOccupied(m.index, fullEnd)) continue;
    if (isOffsetInSpans(m.index, spans)) continue;
    // Ignore `obj.import('...')`, `obj?.import('...')`, `$import('...')`, `foo$import('...')`, `中文import('...')`
    if (isPrecededByDotOrIdentPart(masked, m.index)) continue;
    const quote = m[1];
    const spec = m[2];
    const quotedSpec = `${quote}${spec}${quote}`;
    const relSpecIdx = m[0].lastIndexOf(quotedSpec);
    if (relSpecIdx < 0) continue;
    statements.push({
      kind: 'dynamic-import',
      start: m.index,
      end: fullEnd,
      specStart: m.index + relSpecIdx,
      specEnd: m.index + relSpecIdx + quotedSpec.length,
      spec,
    });
    occupied.push([m.index, fullEnd]);
  }

  // 5. Dynamic computed `import(<expr>)` (e.g. `await import(`./locales/${lang}.js`)`), excluding `{ import(x) {} }` method definitions
  const dynamicImportExprRe = /\bimport\s*\(/g;
  while ((m = dynamicImportExprRe.exec(masked))) {
    const kwEnd = m.index + 'import'.length;
    if (overlapsOccupied(m.index, m.index + m[0].length)) continue;
    if (isOffsetInSpans(m.index, spans)) continue;
    if (isPrecededByDotOrIdentPart(masked, m.index)) continue;

    // Scan to matching `)` to confirm it is NOT an object/class method definition `import(arg) { ... }`
    const openParenIdx = m.index + m[0].length - 1;
    const afterCloseParen = skipBalancedDelim(src, spans, openParenIdx, '(', ')');
    if (afterCloseParen < 0) continue;
    const afterClose = skipWs(masked, afterCloseParen);
    if (afterClose < masked.length && masked[afterClose] === '{') continue;

    statements.push({
      kind: 'dynamic-import-expr',
      start: m.index,
      end: kwEnd,
      specStart: m.index,
      specEnd: kwEnd,
      spec: '',
    });
    occupied.push([m.index, kwEnd]);
  }

  return { analysis: maskInfo, statements, exports };
}

function collectDeclaredExportBindings(
  exports: ParsedTopLevelExport[],
): {
  hoistedFunctions: Array<{ exported: string; local: string }>;
  deferredBindings: Array<{ exported: string; local: string }>;
  anonymousDefaultFnParenOffset?: number;
} {
  const hoistedFunctions: Array<{ exported: string; local: string }> = [];
  const deferredBindings: Array<{ exported: string; local: string }> = [];
  let anonymousDefaultFnParenOffset: number | undefined;
  const seen = new Set<string>();

  const add = (
    target: Array<{ exported: string; local: string }>,
    exported: string,
    local: string,
  ) => {
    const key = `${exported}:${local}`;
    if (seen.has(key)) return;
    seen.add(key);
    target.push({ exported, local });
  };

  for (const exp of exports) {
    switch (exp.kind) {
      case 'export-function':
        add(hoistedFunctions, exp.name, exp.name);
        break;
      case 'export-default-function':
        if (exp.name) {
          add(hoistedFunctions, 'default', exp.name);
        } else if (exp.insertNameAt !== undefined) {
          anonymousDefaultFnParenOffset = exp.insertNameAt;
        }
        break;
      case 'export-class':
        add(deferredBindings, exp.name, exp.name);
        break;
      case 'export-default-class':
        if (exp.name) {
          add(deferredBindings, 'default', exp.name);
        }
        break;
      case 'export-var':
        for (const name of exp.names) {
          add(deferredBindings, name, name);
        }
        break;
      case 'export-named-local':
        for (const item of exp.items) {
          add(deferredBindings, item.exported, item.local);
        }
        break;
      default:
        break;
    }
  }

  return { hoistedFunctions, deferredBindings, anonymousDefaultFnParenOffset };
}

function encodeUtf8ToBase64(text: string): string {
  const g = globalThis as {
    Buffer?: { from(input: string, encoding: string): { toString(enc: string): string } };
  };
  if (g.Buffer) {
    return g.Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export type ManagedExtensionUrlMode = 'inline-script' | 'blob' | 'data';

interface InlineModPending {
  modRel: string;
  resolve: (ns: Record<string, unknown>) => void;
  reject: (err: unknown) => void;
  markStarted: () => void;
  cleanup: () => void;
}

interface CompiledInlineModule {
  modRel: string;
  code: string;
  runToken: string;
  sourceUrl: string;
}

interface GlobalExtGraphRegistryEntry {
  urlMode: ManagedExtensionUrlMode;
  urls: Record<string, string>;
  ns: Record<string, Record<string, unknown>>;
  modulePromises: Map<string, Promise<Record<string, unknown>>>;
  blobImportPromises: Map<string, Promise<Record<string, unknown>>>;
  pendingInlineRuns: Map<string, InlineModPending>;
  starExportListeners: Map<string, Array<(ns: Record<string, unknown>) => void>>;
  resolvedModules: Set<string>;
  blobUrls: string[];
  import: (relPath: string, callerRel?: string) => Promise<Record<string, unknown>>;
  dynamicImport: (
    fromRel: string,
    rawSpec: unknown,
    stStub?: unknown,
  ) => Promise<unknown>;
  markStarted: (runToken: string) => void;
  resolveMod: (runToken: string, ns: Record<string, unknown>) => void;
  rejectMod: (runToken: string, err: unknown) => void;
  onModuleResolved: (relPath: string, cb: (ns: Record<string, unknown>) => void) => void;
  dispose: () => void;
}

let extGraphCounter = 0;
let inlineRunCounter = 0;
let inlineCompileGate: Promise<void> = Promise.resolve();

function acquireInlineCompileSlot(): Promise<() => void> {
  const prev = inlineCompileGate;
  let releaseFn!: () => void;
  const next = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  inlineCompileGate = prev.then(() => next);
  return prev.then(() => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseFn();
    };
  });
}

function decodeDataUrlJsSource(dataUrl: string): string | null {
  const match = /^data:([^;,]*)(?:;charset=[^;,]+)?(;base64)?,([\s\S]*)$/i.exec(dataUrl);
  if (!match) return null;
  const mime = (match[1] || '').trim().toLowerCase();
  if (
    mime &&
    mime !== 'text/javascript' &&
    mime !== 'application/javascript' &&
    mime !== 'text/ecmascript' &&
    mime !== 'application/ecmascript'
  ) {
    return null;
  }
  const isBase64 = Boolean(match[2]);
  const raw = match[3] || '';
  if (isBase64) {
    let cleaned = raw;
    try {
      cleaned = decodeURIComponent(raw);
    } catch {
      cleaned = raw;
    }
    try {
      const bytes = base64ToUint8Array(cleaned.replace(/\s+/g, ''));
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return null;
    }
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function collectSourceMapStripEdits(
  src: string,
  spans: Array<[number, number]>,
): Array<{ start: number; end: number; replacement: string }> {
  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  for (const [start, end] of spans) {
    if (src[start] === '/' && src[start + 1] === '/') {
      const comment = src.slice(start, end);
      if (/^\/\/[#@][ \t]*sourceMappingURL=/i.test(comment)) {
        edits.push({ start, end, replacement: '' });
      }
    }
  }
  return edits;
}

function buildInlineSourceUrl(extId: string, modRel: string, runToken: string): string {
  const safeExt = encodeURIComponent(extId);
  const safeRel = modRel
    .replace(/[\r\n]/g, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `tavern-ext://${safeExt}/${safeRel}?run=${encodeURIComponent(runToken)}`;
}

async function executeInlineModuleScript(
  compiled: CompiledInlineModule,
  graphEntry: GlobalExtGraphRegistryEntry,
): Promise<Record<string, unknown>> {
  if (typeof document === 'undefined') {
    throw new Error('inline-script 托管扩展执行模式需要浏览器 DOM 环境');
  }
  const mountTarget = document.head || document.documentElement || document.body;
  if (!mountTarget) {
    throw new Error('文档缺少可挂载节点，无法执行托管扩展模块');
  }

  const releaseCompileSlot = await acquireInlineCompileSlot();

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    let settled = false;
    let started = false;
    let scriptEl: HTMLScriptElement | null = null;
    let unstartedTimer: ReturnType<typeof setTimeout> | null = null;

    const detachCompileListeners = () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('error', onWindowError, true);
      }
      document.removeEventListener('securitypolicyviolation', onCspViolation, true);
      if (unstartedTimer !== null) {
        clearTimeout(unstartedTimer);
        unstartedTimer = null;
      }
      releaseCompileSlot();
    };

    const cleanup = () => {
      detachCompileListeners();
      if (scriptEl) {
        try {
          scriptEl.remove();
        } catch {
          // ignore DOM removal failure
        }
        scriptEl = null;
      }
    };

    const settleResolve = (ns: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      graphEntry.pendingInlineRuns.delete(compiled.runToken);
      cleanup();
      resolve(ns);
    };

    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      graphEntry.pendingInlineRuns.delete(compiled.runToken);
      cleanup();
      reject(err);
    };

    const onWindowError = (ev: Event) => {
      if (settled || started) return;
      const errEv = ev as ErrorEvent;
      const filename = typeof errEv.filename === 'string' ? errEv.filename : '';
      const message = typeof errEv.message === 'string' ? errEv.message : '';
      const errObj = errEv.error;
      const stack = errObj instanceof Error && typeof errObj.stack === 'string' ? errObj.stack : '';

      const matchesSourceUrl =
        filename === compiled.sourceUrl ||
        (stack.length > 0 && stack.includes(compiled.sourceUrl));
      const isSyntaxLike =
        (typeof SyntaxError !== 'undefined' && errObj instanceof SyntaxError) ||
        /\bSyntaxError\b/i.test(message);
      const docUrl = typeof window !== 'undefined' ? window.location?.href ?? '' : '';
      const baseUri = document.baseURI ?? '';
      const matchesInlineDoc =
        !filename || filename === docUrl || filename === baseUri;

      if (matchesSourceUrl || (isSyntaxLike && matchesInlineDoc)) {
        if (typeof errEv.preventDefault === 'function') {
          errEv.preventDefault();
        }
        const err =
          errObj instanceof Error
            ? errObj
            : new SyntaxError(message || `模块编译失败: ${compiled.modRel}`);
        settleReject(err);
      }
    };

    const onCspViolation = (ev: Event) => {
      if (settled || started) return;
      const cspEv = ev as SecurityPolicyViolationEvent;
      const directive = String(cspEv.effectiveDirective || cspEv.violatedDirective || '').toLowerCase();
      const blocked = String(cspEv.blockedURI || '').toLowerCase();
      if (
        (directive.startsWith('script-src') || directive.startsWith('default-src')) &&
        (blocked === 'inline' || blocked === '' || blocked === 'eval')
      ) {
        settleReject(
          new Error(
            `CSP 拦截了内联模块脚本 (${compiled.modRel}): ${directive} blocked ${blocked || 'inline'}`,
          ),
        );
      }
    };

    graphEntry.pendingInlineRuns.set(compiled.runToken, {
      modRel: compiled.modRel,
      resolve: settleResolve,
      reject: settleReject,
      markStarted: () => {
        if (started || settled) return;
        started = true;
        detachCompileListeners();
      },
      cleanup,
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('error', onWindowError, true);
    }
    document.addEventListener('securitypolicyviolation', onCspViolation, true);

    unstartedTimer = setTimeout(() => {
      if (!started && !settled) {
        settleReject(
          new Error(`托管扩展模块 ${compiled.modRel} 编译或启动超时（可能存在语法错误或被宿主拦截）`),
        );
      }
    }, 15_000);

    try {
      scriptEl = document.createElement('script');
      scriptEl.type = 'module';
      scriptEl.dataset.tavernManagedExtModule = '1';
      scriptEl.textContent = compiled.code;
      mountTarget.appendChild(scriptEl);
    } catch (domErr) {
      settleReject(domErr);
    }
  });
}

export function disposeManagedExtensionGraph(graphId: string): void {
  const g = globalThis as unknown as {
    __TAVERN_EXT_GRAPHS__?: Record<string, GlobalExtGraphRegistryEntry>;
  };
  const entry = g.__TAVERN_EXT_GRAPHS__?.[graphId];
  if (entry) {
    entry.dispose();
    delete g.__TAVERN_EXT_GRAPHS__![graphId];
  }
}

export interface LinkedManagedExtensionGraph {
  graphId: string;
  entryRelPath: string;
  entryUrl: string;
  blobUrls: string[];
  entryMetaUrl: string;
  moduleUrls: Record<string, string>;
  rewrittenModules: Record<string, string>;
  eagerPostOrder: string[];
  urlMode: ManagedExtensionUrlMode;
  dispose: () => void;
}

export interface ExecutedManagedExtensionGraph {
  graphId: string;
  entryRelPath: string;
  entryMetaUrl: string;
  namespace: Record<string, unknown>;
  urlMode: ManagedExtensionUrlMode;
  blobUrls: string[];
  dispose: () => void;
}

interface InternalLinkedGraphBundle {
  linked: LinkedManagedExtensionGraph;
  graphEntry: GlobalExtGraphRegistryEntry;
  precompiledInlineModules: Map<string, CompiledInlineModule>;
}

function buildManagedExtensionModuleGraphInternal(
  ext: { id: string; jsFile: string },
  modules: Record<string, string>,
  rawOrigin?: string,
  opts?: { urlMode?: ManagedExtensionUrlMode },
): InternalLinkedGraphBundle {
  const origin =
    rawOrigin && rawOrigin !== 'null' && /^https?:\/\//i.test(rawOrigin)
      ? rawOrigin
      : 'https://tavern.local';

  const normalizedModules: Record<string, string> = {};
  for (const [rawKey, code] of Object.entries(modules)) {
    const cleanKey = normalizePosixExtPath(rawKey);
    if (cleanKey) {
      normalizedModules[cleanKey] = String(code ?? '').replace(/^\uFEFF/, '');
    }
  }

  const entryRel = normalizePosixExtPath(ext.jsFile);
  if (!entryRel || !Object.prototype.hasOwnProperty.call(normalizedModules, entryRel)) {
    throw new Error(`托管扩展 ${ext.id} 缺少入口模块: ${entryRel || ext.jsFile}`);
  }

  const isNodeWithoutDom =
    typeof document === 'undefined' &&
    typeof process !== 'undefined' &&
    Boolean((process as { versions?: { node?: string } }).versions?.node);
  const urlMode: ManagedExtensionUrlMode =
    opts?.urlMode ?? (isNodeWithoutDom ? 'data' : 'inline-script');

  const parsedCache = new Map<
    string,
    {
      analysis: JsMaskAnalysis;
      statements: ScannedModuleStatement[];
      exports: ParsedTopLevelExport[];
    }
  >();
  const getParsed = (relPath: string) => {
    let cached = parsedCache.get(relPath);
    if (!cached) {
      cached = scanModuleImportExportStatements(normalizedModules[relPath]);
      parsedCache.set(relPath, cached);
    }
    return cached;
  };

  const discoverStaticSubgraph = (
    rootRel: string,
    alreadyReady: Set<string>,
    includeLiteralDynamicForBlob: boolean,
    isWaitCycleTarget?: (targetRel: string) => boolean,
  ): {
    postOrder: string[];
    cyclicBackEdges: Set<string>;
    cycleTargetModules: Set<string>;
    prereqReadyDeps: Set<string>;
  } => {
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const postOrder: string[] = [];
    const cyclicBackEdges = new Set<string>();
    const cycleTargetModules = new Set<string>();
    const prereqReadyDeps = new Set<string>();
    const literalDynamicCandidates: string[] = [];

    const dfs = (modRel: string) => {
      visiting.add(modRel);
      const { statements } = getParsed(modRel);
      for (const stmt of statements) {
        if (stmt.kind === 'dynamic-import-expr') continue;
        const classified = classifyManagedExtSpecifier(
          ext.id,
          modRel,
          stmt.spec,
          normalizedModules,
        );
        if (classified.kind !== 'internal') continue;
        if (!classified.resolvedRelPath) {
          if (stmt.kind === 'dynamic-import') {
            continue;
          }
          throw new Error(
            `托管扩展 ${ext.id} 模块 ${modRel} 引用的子模块不存在: ${stmt.spec}`,
          );
        }
        const targetRel = classified.resolvedRelPath;
        if (stmt.kind === 'dynamic-import') {
          if (includeLiteralDynamicForBlob) {
            literalDynamicCandidates.push(targetRel);
          }
          continue;
        }
        if (alreadyReady.has(targetRel)) {
          if (isWaitCycleTarget?.(targetRel)) {
            cyclicBackEdges.add(`${modRel}=>${targetRel}`);
            cycleTargetModules.add(targetRel);
          } else {
            prereqReadyDeps.add(targetRel);
          }
          continue;
        }
        if (visiting.has(targetRel)) {
          cyclicBackEdges.add(`${modRel}=>${targetRel}`);
          cycleTargetModules.add(targetRel);
        } else if (!visited.has(targetRel)) {
          dfs(targetRel);
        }
      }
      visiting.delete(modRel);
      visited.add(modRel);
      postOrder.push(modRel);
    };

    dfs(rootRel);

    // Backwards-compatible legacy `blob` mode pre-links valid literal `import('./lazy.js')` targets
    // without executing them (and without failing boot if a lazy target has missing deps).
    if (includeLiteralDynamicForBlob && literalDynamicCandidates.length > 0) {
      for (const dynTarget of literalDynamicCandidates) {
        if (alreadyReady.has(dynTarget) || visited.has(dynTarget)) continue;
        const snapVisited = new Set(visited);
        const snapPostLen = postOrder.length;
        const snapBackEdges = new Set(cyclicBackEdges);
        const snapCycleTargets = new Set(cycleTargetModules);
        try {
          dfs(dynTarget);
        } catch {
          visiting.clear();
          visited.clear();
          for (const v of snapVisited) visited.add(v);
          postOrder.length = snapPostLen;
          cyclicBackEdges.clear();
          for (const e of snapBackEdges) cyclicBackEdges.add(e);
          cycleTargetModules.clear();
          for (const t of snapCycleTargets) cycleTargetModules.add(t);
        }
      }
    }

    return { postOrder, cyclicBackEdges, cycleTargetModules, prereqReadyDeps };
  };

  const graphId = `${ext.id}-${Date.now()}-${++extGraphCounter}`;
  const moduleUrls: Record<string, string> = {};
  const rewrittenModules: Record<string, string> = {};
  const blobUrls: string[] = [];
  const linkedUrlModules = new Set<string>();
  const precompiledInlineModules = new Map<string, CompiledInlineModule>();

  const compileInlineModuleSource = (
    modRel: string,
    src: string,
    syntheticMetaUrl: string,
    cyclicBackEdges: Set<string>,
    parsedInput?: {
      analysis: JsMaskAnalysis;
      statements: ScannedModuleStatement[];
      exports: ParsedTopLevelExport[];
    },
    isSyntheticBlobModule = false,
  ): CompiledInlineModule => {
    const { analysis, statements, exports: parsedExports } =
      parsedInput ?? scanModuleImportExportStatements(src);

    const edits: Array<{ start: number; end: number; replacement: string }> = [
      ...collectSourceMapStripEdits(src, analysis.nonCodeSpans),
    ];

    let needsStStub = false;
    let needsDynamicExprHelper = false;
    let needsCycleHelpers = false;
    let needsExportStarHelper = false;
    let extImpCounter = 0;

    const hoistedFunctionGetters: string[] = [];
    const deferredExportGetters: string[] = [];
    const hoistedImportStmts: string[] = [];
    const starExportStmts: string[] = [];
    const ownExplicitExportNames = new Set<string>();
    const seenGetterNames = new Set<string>();

    const pushGetter = (targetList: string[], exported: string, getterExpr: string) => {
      ownExplicitExportNames.add(exported);
      if (seenGetterNames.has(exported)) return;
      seenGetterNames.add(exported);
      targetList.push(
        `__TAVERN_EXPORT_GET__(${JSON.stringify(exported)}, ${getterExpr});`,
      );
    };

    // Rewrite `import.meta.url` outside comments/strings/regexes/dot-access/identifiers
    const metaRe = /\bimport\.meta\.url\b/g;
    let mm: RegExpExecArray | null;
    while ((mm = metaRe.exec(analysis.commentAndTemplateMasked))) {
      if (isOffsetInSpans(mm.index, analysis.nonCodeSpans)) continue;
      if (isPrecededByDotOrIdentPart(analysis.commentAndTemplateMasked, mm.index)) continue;
      if (isFollowedByIdentPart(analysis.commentAndTemplateMasked, mm.index + mm[0].length)) continue;
      edits.push({
        start: mm.index,
        end: mm.index + mm[0].length,
        replacement: '__TAVERN_EXT_META_URL__',
      });
    }

    const isInlineSyntheticSpec = (spec: string): boolean =>
      /^(?:blob:|data:)/i.test(spec.trim());

    // 1. Rewrite import statements & dynamic imports
    for (const stmt of statements) {
      if (stmt.kind === 'export-from') continue;

      if (stmt.kind === 'dynamic-import-expr') {
        needsStStub = true;
        needsDynamicExprHelper = true;
        edits.push({
          start: stmt.start,
          end: stmt.end,
          replacement: `__TAVERN_DYN_IMPORT__(${JSON.stringify(modRel)})`,
        });
        continue;
      }

      const classified = classifyManagedExtSpecifier(
        ext.id,
        modRel,
        stmt.spec,
        normalizedModules,
      );

      if (classified.kind === 'external') {
        const useInlineSynthetic = isInlineSyntheticSpec(stmt.spec);
        if (useInlineSynthetic) {
          needsStStub = true;
          needsDynamicExprHelper = true;
        }
        const loadExpr = useInlineSynthetic
          ? `__TAVERN_DYN_IMPORT__(${JSON.stringify(modRel)})(${JSON.stringify(stmt.spec)})`
          : `import(${JSON.stringify(stmt.spec)})`;
        if (stmt.kind === 'static-import') {
          const tmp = `__tavern_ext_imp_${extImpCounter++}__`;
          hoistedImportStmts.push(
            `const ${tmp} = await ${loadExpr};`,
            convertImportClauseToTargetExpr(stmt.clause ?? '', tmp, true),
          );
          edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
        } else if (stmt.kind === 'side-effect-import') {
          hoistedImportStmts.push(`await ${loadExpr};`);
          edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
        } else if (stmt.kind === 'dynamic-import' && useInlineSynthetic) {
          edits.push({
            start: stmt.start,
            end: stmt.end,
            replacement: loadExpr,
          });
        }
        continue;
      }

      if (classified.kind === 'st-host') {
        needsStStub = true;
        if (stmt.kind === 'static-import') {
          hoistedImportStmts.push(
            convertImportClauseToTargetExpr(stmt.clause ?? '', '__TAVERN_ST_MODULE_STUB__', false),
          );
          edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
        } else if (stmt.kind === 'side-effect-import') {
          hoistedImportStmts.push('void __TAVERN_ST_MODULE_STUB__;');
          edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
        } else if (stmt.kind === 'dynamic-import') {
          edits.push({
            start: stmt.start,
            end: stmt.end,
            replacement: 'Promise.resolve(__TAVERN_ST_MODULE_STUB__)',
          });
        }
        continue;
      }

      // Internal extension module
      const targetRel = classified.resolvedRelPath;
      if (!targetRel) {
        if (stmt.kind === 'dynamic-import') {
          edits.push({
            start: stmt.start,
            end: stmt.end,
            replacement: `Promise.reject(new Error(${JSON.stringify(
              `托管扩展 ${ext.id} 子模块不存在: ${classified.candidateRelPath}`,
            )}))`,
          });
        } else {
          throw new Error(
            `托管扩展 ${ext.id} 模块 ${modRel} 引用的子模块不存在: ${stmt.spec}`,
          );
        }
        continue;
      }

      if (stmt.kind === 'dynamic-import') {
        edits.push({
          start: stmt.start,
          end: stmt.end,
          replacement: `__TAVERN_GRAPH_REG__.import(${JSON.stringify(targetRel)}, ${JSON.stringify(modRel)})`,
        });
        continue;
      }

      const targetJson = JSON.stringify(targetRel);
      const isCycleEdge = !isSyntheticBlobModule && cyclicBackEdges.has(`${modRel}=>${targetRel}`);
      if (!isCycleEdge) {
        if (isSyntheticBlobModule) {
          // A dynamically created Blob module statically importing an extension submodule loads it via graph.import
          const tmp = `__tavern_ext_imp_${extImpCounter++}__`;
          hoistedImportStmts.push(
            `const ${tmp} = await __TAVERN_GRAPH_REG__.import(${targetJson}, ${JSON.stringify(modRel)});`,
          );
          if (stmt.kind === 'static-import') {
            hoistedImportStmts.push(convertImportClauseToTargetExpr(stmt.clause ?? '', tmp, true));
          }
        } else {
          const targetExpr = `__TAVERN_GRAPH_REG__.ns[${targetJson}]`;
          if (stmt.kind === 'static-import') {
            hoistedImportStmts.push(
              convertImportClauseToTargetExpr(stmt.clause ?? '', targetExpr, true),
            );
          } else if (stmt.kind === 'side-effect-import') {
            hoistedImportStmts.push(`void ${targetExpr};`);
          }
        }
        edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
      } else {
        needsCycleHelpers = true;
        if (stmt.kind === 'static-import') {
          hoistedImportStmts.push(convertCyclicImportClause(stmt.clause ?? '', targetJson));
        } else if (stmt.kind === 'side-effect-import') {
          hoistedImportStmts.push(`void __TAVERN_CYCLE_NS__(${targetJson});`);
        }
        edits.push({ start: stmt.start, end: stmt.end, replacement: ';' });
      }
    }

    // 2. Rewrite ALL ES2024 top-level `export` forms into live getter namespace bindings
    for (const exp of parsedExports) {
      switch (exp.kind) {
        case 'export-function': {
          edits.push({ start: exp.start, end: exp.declStart, replacement: '' });
          pushGetter(hoistedFunctionGetters, exp.name, `() => ${exp.name}`);
          break;
        }
        case 'export-default-function': {
          edits.push({ start: exp.start, end: exp.declStart, replacement: '' });
          if (exp.name) {
            pushGetter(hoistedFunctionGetters, 'default', `() => ${exp.name}`);
          } else {
            if (exp.insertNameAt !== undefined) {
              edits.push({
                start: exp.insertNameAt,
                end: exp.insertNameAt,
                replacement: ' __tavern_default_export__',
              });
            }
            pushGetter(hoistedFunctionGetters, 'default', '() => __tavern_default_export__');
          }
          break;
        }
        case 'export-class': {
          edits.push({ start: exp.start, end: exp.declStart, replacement: '' });
          pushGetter(deferredExportGetters, exp.name, `() => ${exp.name}`);
          break;
        }
        case 'export-default-class': {
          edits.push({ start: exp.start, end: exp.declStart, replacement: '' });
          if (exp.name) {
            pushGetter(deferredExportGetters, 'default', `() => ${exp.name}`);
          } else {
            if (exp.insertNameAt !== undefined) {
              edits.push({
                start: exp.insertNameAt,
                end: exp.insertNameAt,
                replacement: ' __tavern_default_export__',
              });
            }
            pushGetter(deferredExportGetters, 'default', '() => __tavern_default_export__');
          }
          break;
        }
        case 'export-var': {
          edits.push({ start: exp.start, end: exp.declStart, replacement: '' });
          for (const name of exp.names) {
            pushGetter(deferredExportGetters, name, `() => ${name}`);
          }
          break;
        }
        case 'export-default-expr': {
          edits.push({
            start: exp.start,
            end: exp.defaultEnd,
            replacement: 'const __tavern_default_export__ = ',
          });
          pushGetter(deferredExportGetters, 'default', '() => __tavern_default_export__');
          break;
        }
        case 'export-named-local': {
          edits.push({ start: exp.start, end: exp.end, replacement: ';' });
          for (const item of exp.items) {
            pushGetter(deferredExportGetters, item.exported, `() => ${item.local}`);
          }
          break;
        }
        case 'export-star-as-from':
        case 'export-named-from':
        case 'export-star-from': {
          edits.push({ start: exp.start, end: exp.end, replacement: ';' });
          const classified = classifyManagedExtSpecifier(
            ext.id,
            modRel,
            exp.spec,
            normalizedModules,
          );
          let targetExpr: string;
          let cycleTargetRel: string | null = null;

          if (classified.kind === 'st-host') {
            needsStStub = true;
            targetExpr = '__TAVERN_ST_MODULE_STUB__';
          } else if (classified.kind === 'external') {
            const tmp = `__tavern_ext_imp_${extImpCounter++}__`;
            const useInlineSynthetic = isInlineSyntheticSpec(exp.spec);
            if (useInlineSynthetic) {
              needsStStub = true;
              needsDynamicExprHelper = true;
            }
            const loadExpr = useInlineSynthetic
              ? `__TAVERN_DYN_IMPORT__(${JSON.stringify(modRel)})(${JSON.stringify(exp.spec)})`
              : `import(${JSON.stringify(exp.spec)})`;
            hoistedImportStmts.push(`const ${tmp} = await ${loadExpr};`);
            targetExpr = tmp;
          } else {
            const targetRel = classified.resolvedRelPath;
            if (!targetRel) {
              throw new Error(
                `托管扩展 ${ext.id} 模块 ${modRel} 重导出的子模块不存在: ${exp.spec}`,
              );
            }
            const targetJson = JSON.stringify(targetRel);
            if (isSyntheticBlobModule) {
              const tmp = `__tavern_ext_imp_${extImpCounter++}__`;
              hoistedImportStmts.push(
                `const ${tmp} = await __TAVERN_GRAPH_REG__.import(${targetJson}, ${JSON.stringify(modRel)});`,
              );
              targetExpr = tmp;
            } else if (cyclicBackEdges.has(`${modRel}=>${targetRel}`)) {
              needsCycleHelpers = true;
              cycleTargetRel = targetRel;
              targetExpr = `__TAVERN_CYCLE_NS__(${targetJson})`;
            } else {
              targetExpr = `__TAVERN_GRAPH_REG__.ns[${targetJson}]`;
            }
          }

          if (exp.kind === 'export-star-as-from') {
            pushGetter(deferredExportGetters, exp.exported, `() => ${targetExpr}`);
          } else if (exp.kind === 'export-named-from') {
            for (const item of exp.items) {
              pushGetter(
                deferredExportGetters,
                item.exported,
                `() => ${targetExpr}[${JSON.stringify(item.imported)}]`,
              );
            }
          } else {
            // `export * from '...'`
            needsExportStarHelper = true;
            if (cycleTargetRel) {
              const targetParsed = getParsed(cycleTargetRel);
              const targetBindings = collectDeclaredExportBindings(targetParsed.exports);
              const targetJson = JSON.stringify(cycleTargetRel);
              for (const b of [
                ...targetBindings.hoistedFunctions,
                ...targetBindings.deferredBindings,
              ]) {
                if (b.exported === 'default' || ownExplicitExportNames.has(b.exported)) continue;
                starExportStmts.push(
                  `if (!Object.prototype.hasOwnProperty.call(__TAVERN_SELF_NS__, ${JSON.stringify(b.exported)})) __TAVERN_EXPORT_GET__(${JSON.stringify(b.exported)}, () => __TAVERN_GRAPH_REG__.ns[${targetJson}][${JSON.stringify(b.exported)}]);`,
                );
              }
              starExportStmts.push(
                `__TAVERN_GRAPH_REG__.onModuleResolved(${targetJson}, __TAVERN_EXPORT_STAR__);`,
              );
            } else {
              starExportStmts.push(`__TAVERN_EXPORT_STAR__(${targetExpr});`);
            }
          }
          break;
        }
      }
    }

    const rewrittenBody = replaceRanges(src, edits);
    const runToken = `${graphId}::${modRel}::${++inlineRunCounter}`;
    const sourceUrl = buildInlineSourceUrl(ext.id, modRel, runToken);
    const graphJson = JSON.stringify(graphId);
    const modRelJson = JSON.stringify(modRel);
    const runTokenJson = JSON.stringify(runToken);

    const outerPreamble: string[] = [
      `const __TAVERN_GRAPH_REG__ = globalThis.__TAVERN_EXT_GRAPHS__?.[${graphJson}];`,
      'if (__TAVERN_GRAPH_REG__) {',
      `const __TAVERN_EXT_META_URL__ = ${JSON.stringify(syntheticMetaUrl)};`,
      `const __TAVERN_SELF_NS__ = (__TAVERN_GRAPH_REG__.ns[${modRelJson}] ||= Object.create(null));`,
      'const __TAVERN_EXPORT_GET__ = (k, fn) => { Object.defineProperty(__TAVERN_SELF_NS__, k, { enumerable: true, configurable: true, get: fn }); };',
    ];
    if (needsExportStarHelper) {
      outerPreamble.push(
        [
          'const __TAVERN_EXPORT_STAR__ = (sourceNs) => {',
          "  if (!sourceNs || typeof sourceNs !== 'object') return;",
          '  for (const key of Object.keys(sourceNs)) {',
          "    if (key === 'default' || Object.prototype.hasOwnProperty.call(__TAVERN_SELF_NS__, key)) continue;",
          '    __TAVERN_EXPORT_GET__(key, () => sourceNs[key]);',
          '  }',
          '};',
        ].join('\n'),
      );
    }
    if (needsStStub) {
      outerPreamble.push(ST_MODULE_STUB_PREAMBLE);
    }
    if (needsDynamicExprHelper) {
      outerPreamble.push(
        'const __TAVERN_DYN_IMPORT__ = (fromRel) => (spec) => __TAVERN_GRAPH_REG__.dynamicImport(fromRel, spec, __TAVERN_ST_MODULE_STUB__);',
      );
    }
    if (needsCycleHelpers) {
      outerPreamble.push(
        [
          'const __TAVERN_CYCLE_NS__ = (rel) => {',
          '  const bag = (__TAVERN_GRAPH_REG__.ns[rel] ||= Object.create(null));',
          '  return new Proxy(bag, { get(t, p) { return t[p]; } });',
          '};',
          'const __TAVERN_CYCLE_BIND__ = (rel, key) => {',
          '  const bag = (__TAVERN_GRAPH_REG__.ns[rel] ||= Object.create(null));',
          '  return new Proxy(function () {}, {',
          '    apply(_t, thisArg, args) {',
          '      const fn = bag[key];',
          "      if (typeof fn !== 'function') throw new TypeError(`${rel}.${key} is not initialized yet`);",
          '      return Reflect.apply(fn, thisArg, args);',
          '    },',
          '    construct(_t, args, newTarget) {',
          '      const Ctor = bag[key];',
          "      if (typeof Ctor !== 'function') throw new TypeError(`${rel}.${key} is not initialized yet`);",
          '      return Reflect.construct(Ctor, args, newTarget);',
          '    },',
          '    get(_t, prop) {',
          '      const val = bag[key];',
          '      if (val == null) return undefined;',
          '      const member = val[prop];',
          "      return typeof member === 'function' && prop !== 'constructor' ? member.bind(val) : member;",
          '    },',
          '    set(_t, prop, value) {',
          '      const val = bag[key];',
          "      if (val == null || (typeof val !== 'object' && typeof val !== 'function')) return false;",
          '      return Reflect.set(val, prop, value);',
          '    },',
          '    has(_t, prop) {',
          '      const val = bag[key];',
          "      return val != null && (typeof val === 'object' || typeof val === 'function') ? prop in val : false;",
          '    },',
          '    ownKeys(_t) {',
          '      const val = bag[key];',
          "      const keys = val != null && (typeof val === 'object' || typeof val === 'function') ? Reflect.ownKeys(val) : [];",
          "      return keys.includes('prototype') ? keys : [...keys, 'prototype'];",
          '    },',
          '    getOwnPropertyDescriptor(_t, prop) {',
          "      if (prop === 'prototype') return Reflect.getOwnPropertyDescriptor(_t, prop);",
          '      const val = bag[key];',
          "      if (val == null || (typeof val !== 'object' && typeof val !== 'function')) return undefined;",
          '      const desc = Reflect.getOwnPropertyDescriptor(val, prop);',
          '      return desc ? { ...desc, configurable: true } : undefined;',
          '    },',
          '  });',
          '};',
        ].join('\n'),
      );
    }

    const tryBodyParts: string[] = [
      `__TAVERN_GRAPH_REG__.markStarted(${runTokenJson});`,
      ...hoistedFunctionGetters,
      ...deferredExportGetters,
      ...hoistedImportStmts,
      ...starExportStmts,
      rewrittenBody,
      ';',
      `__TAVERN_GRAPH_REG__.resolveMod(${runTokenJson}, __TAVERN_SELF_NS__);`,
    ];

    const finalCode = [
      ...outerPreamble,
      'try {',
      ...tryBodyParts,
      '} catch (__tavern_mod_err__) {',
      `__TAVERN_GRAPH_REG__.rejectMod(${runTokenJson}, __tavern_mod_err__);`,
      '}',
      '}',
      `//# sourceURL=${sourceUrl}`,
      '',
    ].join('\n');

    return { modRel, code: finalCode, runToken, sourceUrl };
  };

  // Helper to rewrite & mint URLs for legacy `blob` / `data` modes (also used lazily on dynamic import!)
  const linkSubgraphUrlMode = (
    postOrder: string[],
    cyclicBackEdges: Set<string>,
    cycleTargetModules: Set<string>,
  ) => {
    for (const modRel of postOrder) {
      if (linkedUrlModules.has(modRel)) continue;
      const src = normalizedModules[modRel];
      const { analysis, statements, exports: parsedExports } = getParsed(modRel);
      const ownBindings = collectDeclaredExportBindings(parsedExports);
      const ownExportedNames = new Set<string>([
        ...ownBindings.hoistedFunctions.map((b) => b.exported),
        ...ownBindings.deferredBindings.map((b) => b.exported),
        ...(ownBindings.anonymousDefaultFnParenOffset !== undefined ? ['default'] : []),
      ]);
      const syntheticMetaUrl = new URL(
        `/scripts/extensions/third-party/${ext.id}/${modRel}`,
        origin,
      ).href;

      const edits: Array<{ start: number; end: number; replacement: string }> = [
        ...collectSourceMapStripEdits(src, analysis.nonCodeSpans),
      ];
      let needsStStub = false;
      let needsGraphRuntime = cycleTargetModules.has(modRel);
      let needsDynamicExprHelper = false;
      let reexportCounter = 0;

      if (
        cycleTargetModules.has(modRel) &&
        ownBindings.anonymousDefaultFnParenOffset !== undefined
      ) {
        edits.push({
          start: ownBindings.anonymousDefaultFnParenOffset,
          end: ownBindings.anonymousDefaultFnParenOffset + 1,
          replacement: ' __tavern_cycle_default_fn__(',
        });
        ownBindings.hoistedFunctions.push({
          exported: 'default',
          local: '__tavern_cycle_default_fn__',
        });
      }

      // Rewrite `import.meta.url` outside comments/strings/regexes/dot-access/identifiers
      const metaRe = /\bimport\.meta\.url\b/g;
      let mm: RegExpExecArray | null;
      while ((mm = metaRe.exec(analysis.commentAndTemplateMasked))) {
        if (isOffsetInSpans(mm.index, analysis.nonCodeSpans)) continue;
        if (isPrecededByDotOrIdentPart(analysis.commentAndTemplateMasked, mm.index)) continue;
        if (isFollowedByIdentPart(analysis.commentAndTemplateMasked, mm.index + mm[0].length)) continue;
        edits.push({
          start: mm.index,
          end: mm.index + mm[0].length,
          replacement: '__TAVERN_EXT_META_URL__',
        });
      }

      for (const stmt of statements) {
        if (stmt.kind === 'dynamic-import-expr') {
          needsStStub = true;
          needsGraphRuntime = true;
          needsDynamicExprHelper = true;
          edits.push({
            start: stmt.start,
            end: stmt.end,
            replacement: `__TAVERN_DYN_IMPORT__(${JSON.stringify(modRel)})`,
          });
          continue;
        }

        const classified = classifyManagedExtSpecifier(
          ext.id,
          modRel,
          stmt.spec,
          normalizedModules,
        );
        if (classified.kind === 'external') continue;

        if (classified.kind === 'st-host') {
          needsStStub = true;
          if (stmt.kind === 'static-import') {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: convertImportClauseToTargetExpr(
                stmt.clause ?? '',
                '__TAVERN_ST_MODULE_STUB__',
              ),
            });
          } else if (stmt.kind === 'side-effect-import') {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: 'void __TAVERN_ST_MODULE_STUB__;',
            });
          } else if (stmt.kind === 'dynamic-import') {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: 'Promise.resolve(__TAVERN_ST_MODULE_STUB__)',
            });
          } else if (stmt.kind === 'export-from') {
            const clause = (stmt.clause ?? '').trim();
            const starAs = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*|"[^"]*"|'[^']*')$/u.exec(
              clause,
            );
            if (starAs) {
              const rawName = starAs[1];
              if (rawName.startsWith('"') || rawName.startsWith("'")) {
                const tmp = `__tavern_st_reexp_${reexportCounter++}__`;
                edits.push({
                  start: stmt.start,
                  end: stmt.end,
                  replacement: `const ${tmp} = __TAVERN_ST_MODULE_STUB__; export { ${tmp} as ${rawName} };`,
                });
              } else {
                edits.push({
                  start: stmt.start,
                  end: stmt.end,
                  replacement: `export const ${rawName} = __TAVERN_ST_MODULE_STUB__;`,
                });
              }
            } else if (clause === '*') {
              const destructureItems: string[] = [];
              const exportItems: string[] = [];
              for (const key of ST_KNOWN_EXPORT_NAMES) {
                if (ownExportedNames.has(key)) continue;
                ownExportedNames.add(key);
                const tmp = `__tavern_st_reexp_${reexportCounter++}__`;
                destructureItems.push(`${key}: ${tmp}`);
                exportItems.push(`${tmp} as ${key}`);
              }
              edits.push({
                start: stmt.start,
                end: stmt.end,
                replacement:
                  destructureItems.length > 0
                    ? `const { ${destructureItems.join(', ')} } = __TAVERN_ST_MODULE_STUB__; export { ${exportItems.join(', ')} };`
                    : 'void __TAVERN_ST_MODULE_STUB__;',
              });
            } else if (clause.startsWith('{') && clause.endsWith('}')) {
              const items = parseNamedClauseItemsFromText(clause);
              const destructureItems: string[] = [];
              const exportItems: string[] = [];
              for (const { imported, local: exported } of items) {
                const tmp = `__tavern_st_reexp_${reexportCounter++}__`;
                const isSimple = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(imported);
                destructureItems.push(`${isSimple ? imported : JSON.stringify(imported)}: ${tmp}`);
                const expKey = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(exported)
                  ? exported
                  : JSON.stringify(exported);
                exportItems.push(`${tmp} as ${expKey}`);
              }
              edits.push({
                start: stmt.start,
                end: stmt.end,
                replacement:
                  destructureItems.length > 0
                    ? `const { ${destructureItems.join(', ')} } = __TAVERN_ST_MODULE_STUB__; export { ${exportItems.join(', ')} };`
                    : 'void __TAVERN_ST_MODULE_STUB__;',
              });
            }
          }
          continue;
        }

        // Internal extension module
        const targetRel = classified.resolvedRelPath;
        if (!targetRel) {
          edits.push({
            start: stmt.start,
            end: stmt.end,
            replacement: `Promise.reject(new Error(${JSON.stringify(
              `托管扩展 ${ext.id} 子模块不存在: ${classified.candidateRelPath}`,
            )}))`,
          });
          continue;
        }

        if (stmt.kind === 'dynamic-import') {
          const readyUrl = moduleUrls[targetRel];
          if (readyUrl) {
            edits.push({
              start: stmt.specStart,
              end: stmt.specEnd,
              replacement: JSON.stringify(readyUrl),
            });
          } else {
            needsGraphRuntime = true;
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: `globalThis.__TAVERN_EXT_GRAPHS__[${JSON.stringify(graphId)}].import(${JSON.stringify(targetRel)})`,
            });
          }
          continue;
        }

        const isCycleEdge = cyclicBackEdges.has(`${modRel}=>${targetRel}`);
        if (!isCycleEdge) {
          const targetUrl = moduleUrls[targetRel];
          edits.push({
            start: stmt.specStart,
            end: stmt.specEnd,
            replacement: JSON.stringify(targetUrl),
          });
        } else {
          needsGraphRuntime = true;
          const targetJson = JSON.stringify(targetRel);
          if (stmt.kind === 'static-import') {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: convertCyclicImportClause(stmt.clause ?? '', targetJson),
            });
          } else if (stmt.kind === 'side-effect-import') {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: `void __TAVERN_CYCLE_NS__(${targetJson});`,
            });
          } else if (stmt.kind === 'export-from') {
            const clause = (stmt.clause ?? '').trim();
            const starAs = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*|"[^"]*"|'[^']*')$/u.exec(
              clause,
            );
            if (starAs) {
              const rawName = starAs[1];
              if (rawName.startsWith('"') || rawName.startsWith("'")) {
                const tmp = `__tavern_cyc_reexp_${reexportCounter++}__`;
                edits.push({
                  start: stmt.start,
                  end: stmt.end,
                  replacement: `const ${tmp} = __TAVERN_CYCLE_NS__(${targetJson}); export { ${tmp} as ${rawName} };`,
                });
              } else {
                edits.push({
                  start: stmt.start,
                  end: stmt.end,
                  replacement: `export const ${rawName} = __TAVERN_CYCLE_NS__(${targetJson});`,
                });
              }
            } else if (clause === '*') {
              const targetParsed = getParsed(targetRel);
              const targetBindings = collectDeclaredExportBindings(targetParsed.exports);
              const targetNames = [
                ...targetBindings.hoistedFunctions.map((b) => b.exported),
                ...targetBindings.deferredBindings.map((b) => b.exported),
              ].filter((name) => name !== 'default' && !ownExportedNames.has(name));
              const bindStmts: string[] = [];
              const exportItems: string[] = [];
              for (const exportedName of new Set(targetNames)) {
                ownExportedNames.add(exportedName);
                const tmp = `__tavern_cyc_reexp_${reexportCounter++}__`;
                bindStmts.push(
                  `const ${tmp} = __TAVERN_CYCLE_BIND__(${targetJson}, ${JSON.stringify(exportedName)});`,
                );
                exportItems.push(`${tmp} as ${formatModuleExportNameForClause(exportedName)}`);
              }
              edits.push({
                start: stmt.start,
                end: stmt.end,
                replacement:
                  exportItems.length > 0
                    ? `${bindStmts.join(' ')} export { ${exportItems.join(', ')} };`
                    : `void __TAVERN_CYCLE_NS__(${targetJson});`,
              });
            } else if (clause.startsWith('{') && clause.endsWith('}')) {
              const items = parseNamedClauseItemsFromText(clause);
              const bindStmts: string[] = [];
              const exportItems: string[] = [];
              for (const { imported, local: exported } of items) {
                const tmp = `__tavern_cyc_reexp_${reexportCounter++}__`;
                bindStmts.push(
                  `const ${tmp} = __TAVERN_CYCLE_BIND__(${targetJson}, ${JSON.stringify(imported)});`,
                );
                exportItems.push(`${tmp} as ${formatModuleExportNameForClause(exported)}`);
              }
              edits.push({
                start: stmt.start,
                end: stmt.end,
                replacement: `${bindStmts.join(' ')} export { ${exportItems.join(', ')} };`,
              });
            }
          }
        }
      }

      const rewrittenBody = replaceRanges(src, edits);
      const preambleParts: string[] = [
        `const __TAVERN_EXT_META_URL__ = ${JSON.stringify(syntheticMetaUrl)};`,
      ];
      if (needsStStub) {
        preambleParts.push(ST_MODULE_STUB_PREAMBLE);
      }
      if (needsGraphRuntime) {
        const graphJson = JSON.stringify(graphId);
        preambleParts.push(
          [
            `const __TAVERN_GRAPH_REG__ = globalThis.__TAVERN_EXT_GRAPHS__[${graphJson}];`,
            ...(needsDynamicExprHelper
              ? [
                  'const __TAVERN_DYN_IMPORT__ = (fromRel) => (spec) => __TAVERN_GRAPH_REG__.dynamicImport(fromRel, spec, __TAVERN_ST_MODULE_STUB__);',
                ]
              : []),
            'const __TAVERN_CYCLE_NS__ = (rel) => {',
            '  const bag = (__TAVERN_GRAPH_REG__.ns[rel] ||= {});',
            '  return new Proxy(bag, { get(t, p) { return t[p]; } });',
            '};',
            'const __TAVERN_CYCLE_BIND__ = (rel, key) => {',
            '  const bag = (__TAVERN_GRAPH_REG__.ns[rel] ||= {});',
            '  return new Proxy(function () {}, {',
            '    apply(_t, thisArg, args) {',
            '      const fn = bag[key];',
            "      if (typeof fn !== 'function') throw new TypeError(`${rel}.${key} is not initialized yet`);",
            '      return Reflect.apply(fn, thisArg, args);',
            '    },',
            '    construct(_t, args, newTarget) {',
            '      const Ctor = bag[key];',
            "      if (typeof Ctor !== 'function') throw new TypeError(`${rel}.${key} is not initialized yet`);",
            '      return Reflect.construct(Ctor, args, newTarget);',
            '    },',
            '    get(_t, prop) {',
            '      const val = bag[key];',
            '      if (val == null) return undefined;',
            '      const member = val[prop];',
            "      return typeof member === 'function' && prop !== 'constructor' ? member.bind(val) : member;",
            '    },',
            '    set(_t, prop, value) {',
            '      const val = bag[key];',
            "      if (val == null || (typeof val !== 'object' && typeof val !== 'function')) return false;",
            '      return Reflect.set(val, prop, value);',
            '    },',
            '    has(_t, prop) {',
            '      const val = bag[key];',
            "      return val != null && (typeof val === 'object' || typeof val === 'function') ? prop in val : false;",
            '    },',
            '    ownKeys(_t) {',
            '      const val = bag[key];',
            "      const keys = val != null && (typeof val === 'object' || typeof val === 'function') ? Reflect.ownKeys(val) : [];",
            "      return keys.includes('prototype') ? keys : [...keys, 'prototype'];",
            '    },',
            '    getOwnPropertyDescriptor(_t, prop) {',
            "      if (prop === 'prototype') return Reflect.getOwnPropertyDescriptor(_t, prop);",
            '      const val = bag[key];',
            "      if (val == null || (typeof val !== 'object' && typeof val !== 'function')) return undefined;",
            '      const desc = Reflect.getOwnPropertyDescriptor(val, prop);',
            '      return desc ? { ...desc, configurable: true } : undefined;',
            '    },',
            '  });',
            '};',
          ].join('\n'),
        );
      }

      const epilogueParts: string[] = [];
      if (cycleTargetModules.has(modRel)) {
        const { hoistedFunctions, deferredBindings } = ownBindings;
        const modRelJson = JSON.stringify(modRel);
        preambleParts.push(
          `const __TAVERN_SELF_CYCLE_BAG__ = (__TAVERN_GRAPH_REG__.ns[${modRelJson}] ||= {});`,
        );
        if (hoistedFunctions.length > 0) {
          preambleParts.push(
            `Object.assign(__TAVERN_SELF_CYCLE_BAG__, { ${hoistedFunctions
              .map((b) => `${JSON.stringify(b.exported)}: ${b.local}`)
              .join(', ')} });`,
          );
        }
        if (deferredBindings.length > 0) {
          epilogueParts.push(
            `\nObject.assign(__TAVERN_SELF_CYCLE_BAG__, { ${deferredBindings
              .map((b) => `${JSON.stringify(b.exported)}: ${b.local}`)
              .join(', ')} });`,
          );
        }
        epilogueParts.push(
          `\nPromise.resolve().then(() => __TAVERN_GRAPH_REG__.import(${modRelJson})).catch(() => {});`,
        );
      }

      const finalCode = `${preambleParts.join('\n')}\n${rewrittenBody}${epilogueParts.join('\n')}`;
      rewrittenModules[modRel] = finalCode;

      let mintedUrl: string;
      if (urlMode === 'blob') {
        const blob = new Blob([finalCode], { type: 'text/javascript' });
        mintedUrl = URL.createObjectURL(blob);
        blobUrls.push(mintedUrl);
      } else {
        mintedUrl = `data:text/javascript;charset=utf-8;base64,${encodeUtf8ToBase64(finalCode)}`;
      }
      moduleUrls[modRel] = mintedUrl;
      graphEntry.urls[modRel] = mintedUrl;
      linkedUrlModules.add(modRel);
    }
  };

  // Register graph entry in global registry (used by lazy dynamic imports, cycles, and inline execution)
  const g = globalThis as unknown as {
    __TAVERN_EXT_GRAPHS__?: Record<string, GlobalExtGraphRegistryEntry>;
  };
  if (!g.__TAVERN_EXT_GRAPHS__) {
    g.__TAVERN_EXT_GRAPHS__ = {};
  }

  const ns: Record<string, Record<string, unknown>> = Object.create(null);
  const modulePromises = new Map<string, Promise<Record<string, unknown>>>();
  const blobImportPromises = new Map<string, Promise<Record<string, unknown>>>();
  const pendingInlineRuns = new Map<string, InlineModPending>();
  const starExportListeners = new Map<string, Array<(ns: Record<string, unknown>) => void>>();
  const resolvedModules = new Set<string>();
  const waitingEdges = new Map<string, Set<string>>();

  const addWaitEdge = (waiter: string, waitee: string) => {
    if (!waiter || !waitee || waiter === waitee) return;
    let set = waitingEdges.get(waiter);
    if (!set) {
      set = new Set<string>();
      waitingEdges.set(waiter, set);
    }
    set.add(waitee);
  };

  const removeWaitEdge = (waiter: string, waitee: string) => {
    const set = waitingEdges.get(waiter);
    if (!set) return;
    set.delete(waitee);
    if (set.size === 0) waitingEdges.delete(waiter);
  };

  const canReachWaitTarget = (fromRel: string, targetRel: string): boolean => {
    if (!fromRel || !targetRel) return false;
    if (fromRel === targetRel) return true;
    const seen = new Set<string>([fromRel]);
    const queue: string[] = [fromRel];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const nexts = waitingEdges.get(cur);
      if (!nexts) continue;
      for (const nxt of nexts) {
        if (nxt === targetRel) return true;
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return false;
  };

  const notifyModuleResolved = (modRel: string, modNs: Record<string, unknown>) => {
    resolvedModules.add(modRel);
    const listeners = starExportListeners.get(modRel);
    if (listeners && listeners.length > 0) {
      starExportListeners.delete(modRel);
      for (const cb of listeners) {
        try {
          cb(modNs);
        } catch {
          // ignore listener errors
        }
      }
    }
  };

  const loadInternalInline = (
    rootRel: string,
    callerRel?: string,
  ): Promise<Record<string, unknown>> => {
    const existing = modulePromises.get(rootRel);
    if (existing) {
      // If the caller is dynamically importing an in-flight ancestor that is already waiting on the caller,
      // return its live namespace bag immediately rather than deadlocking the Promise chain.
      if (
        callerRel &&
        !resolvedModules.has(rootRel) &&
        canReachWaitTarget(rootRel, callerRel)
      ) {
        const liveBag = (ns[rootRel] ||= Object.create(null));
        return Promise.resolve(liveBag);
      }
      if (callerRel && !resolvedModules.has(rootRel)) {
        addWaitEdge(callerRel, rootRel);
        existing.finally(() => removeWaitEdge(callerRel, rootRel)).catch(() => {});
      }
      return existing;
    }
    if (!Object.prototype.hasOwnProperty.call(normalizedModules, rootRel)) {
      return Promise.reject(new Error(`托管扩展 ${ext.id} 子模块不存在: ${rootRel}`));
    }

    if (callerRel) {
      addWaitEdge(callerRel, rootRel);
    }

    let discovered: ReturnType<typeof discoverStaticSubgraph>;
    try {
      const queued = new Set<string>(modulePromises.keys());
      discovered = discoverStaticSubgraph(rootRel, queued, false, (targetRel) => {
        if (resolvedModules.has(targetRel)) return false;
        if (callerRel && (targetRel === callerRel || canReachWaitTarget(targetRel, callerRel))) {
          return true;
        }
        return canReachWaitTarget(targetRel, rootRel);
      });
    } catch (err) {
      if (callerRel) removeWaitEdge(callerRel, rootRel);
      return Promise.reject(err);
    }

    const prereqPromises: Array<Promise<unknown>> = [];
    const activePrereqRels: string[] = [];
    for (const depRel of discovered.prereqReadyDeps) {
      const p = modulePromises.get(depRel);
      if (p) {
        prereqPromises.push(p);
        if (!resolvedModules.has(depRel)) {
          activePrereqRels.push(depRel);
          for (const mRel of discovered.postOrder) {
            addWaitEdge(mRel, depRel);
          }
        }
      }
    }

    let chain: Promise<unknown> =
      prereqPromises.length > 0 ? Promise.all(prereqPromises) : Promise.resolve();

    for (const mRel of discovered.postOrder) {
      if (modulePromises.has(mRel)) continue;
      const modPromise = chain.then(() => {
        const precompiled = precompiledInlineModules.get(mRel);
        if (precompiled) {
          precompiledInlineModules.delete(mRel);
          return executeInlineModuleScript(precompiled, graphEntry);
        }
        const syntheticMetaUrl = new URL(
          `/scripts/extensions/third-party/${ext.id}/${mRel}`,
          origin,
        ).href;
        const compiled = compileInlineModuleSource(
          mRel,
          normalizedModules[mRel],
          syntheticMetaUrl,
          discovered.cyclicBackEdges,
          getParsed(mRel),
        );
        rewrittenModules[mRel] = compiled.code;
        return executeInlineModuleScript(compiled, graphEntry);
      });
      modPromise.catch(() => {});
      modPromise
        .finally(() => {
          for (const depRel of activePrereqRels) {
            removeWaitEdge(mRel, depRel);
          }
        })
        .catch(() => {});
      modulePromises.set(mRel, modPromise);
      chain = modPromise;
    }

    const rootPromise =
      modulePromises.get(rootRel) ??
      Promise.reject(new Error(`托管扩展 ${ext.id} 模块调度失败: ${rootRel}`));
    if (callerRel) {
      rootPromise.finally(() => removeWaitEdge(callerRel, rootRel)).catch(() => {});
    }
    return rootPromise;
  };

  const loadInternalUrlMode = (rootRel: string): Promise<Record<string, unknown>> => {
    const existing = modulePromises.get(rootRel);
    if (existing) return existing;
    if (!Object.prototype.hasOwnProperty.call(normalizedModules, rootRel)) {
      return Promise.reject(new Error(`托管扩展 ${ext.id} 子模块不存在: ${rootRel}`));
    }

    const p = (async () => {
      if (!linkedUrlModules.has(rootRel)) {
        const discovered = discoverStaticSubgraph(rootRel, linkedUrlModules, false);
        linkSubgraphUrlMode(
          discovered.postOrder,
          discovered.cyclicBackEdges,
          discovered.cycleTargetModules,
        );
      }
      const targetUrl = graphEntry.urls[rootRel];
      if (!targetUrl) {
        throw new Error(`未找到托管扩展子模块 URL: ${rootRel}`);
      }
      const loaded = (await import(/* @vite-ignore */ targetUrl)) as Record<string, unknown>;
      ns[rootRel] = Object.assign(ns[rootRel] ?? {}, loaded);
      notifyModuleResolved(rootRel, ns[rootRel]);
      return loaded;
    })();
    p.catch(() => {});
    modulePromises.set(rootRel, p);
    return p;
  };

  const executeInlineSyntheticSource = (
    cacheKey: string,
    virtualRel: string,
    sourceText: string,
    metaUrl: string,
    callerRel?: string,
  ): Promise<Record<string, unknown>> => {
    const existing = blobImportPromises.get(cacheKey);
    if (existing) return existing;
    if (callerRel) addWaitEdge(callerRel, virtualRel);
    const p = (async () => {
      const cleanSrc = String(sourceText ?? '').replace(/^\uFEFF/, '');
      const compiled = compileInlineModuleSource(
        virtualRel,
        cleanSrc,
        metaUrl,
        new Set<string>(),
        undefined,
        true,
      );
      return executeInlineModuleScript(compiled, graphEntry);
    })();
    p.catch(() => {
      blobImportPromises.delete(cacheKey);
    });
    if (callerRel) {
      p.finally(() => removeWaitEdge(callerRel, virtualRel)).catch(() => {});
    }
    blobImportPromises.set(cacheKey, p);
    return p;
  };

  const graphEntry: GlobalExtGraphRegistryEntry = {
    urlMode,
    urls: moduleUrls,
    ns,
    modulePromises,
    blobImportPromises,
    pendingInlineRuns,
    starExportListeners,
    resolvedModules,
    blobUrls,
    import: urlMode === 'inline-script' ? loadInternalInline : loadInternalUrlMode,
    dynamicImport: async (fromRel: string, rawSpec: unknown, stStub?: unknown) => {
      const specStr = String(rawSpec ?? '').trim();
      if (!specStr) {
        throw new Error(`托管扩展 ${ext.id} 动态导入路径为空`);
      }

      if (urlMode === 'inline-script') {
        if (/^blob:/i.test(specStr)) {
          const cached = blobImportPromises.get(specStr);
          if (cached) return cached;
          const capturedBlob = getCapturedBlobForUrl(specStr);
          if (capturedBlob) {
            const blobSource = await capturedBlob.text();
            const virtualRel = `__blob__/${++inlineRunCounter}.mjs`;
            return executeInlineSyntheticSource(specStr, virtualRel, blobSource, specStr, fromRel);
          }
        }
        if (/^data:/i.test(specStr)) {
          const cached = blobImportPromises.get(specStr);
          if (cached) return cached;
          const decoded = decodeDataUrlJsSource(specStr);
          if (decoded !== null) {
            const virtualRel = `__data__/${++inlineRunCounter}.mjs`;
            return executeInlineSyntheticSource(specStr, virtualRel, decoded, specStr, fromRel);
          }
        }
      }

      const classified = classifyManagedExtSpecifier(ext.id, fromRel, specStr, normalizedModules);
      if (classified.kind === 'st-host') {
        return stStub ?? {};
      }
      if (classified.kind === 'internal') {
        if (!classified.resolvedRelPath) {
          throw new Error(`托管扩展 ${ext.id} 动态导入子模块不存在: ${specStr}`);
        }
        return graphEntry.import(classified.resolvedRelPath, fromRel);
      }
      return import(/* @vite-ignore */ specStr);
    },
    markStarted: (runToken: string) => {
      pendingInlineRuns.get(runToken)?.markStarted();
    },
    resolveMod: (runToken: string, modNs: Record<string, unknown>) => {
      const pending = pendingInlineRuns.get(runToken);
      if (!pending) return;
      notifyModuleResolved(pending.modRel, modNs);
      pending.resolve(modNs);
    },
    rejectMod: (runToken: string, err: unknown) => {
      const pending = pendingInlineRuns.get(runToken);
      if (!pending) return;
      pending.reject(err);
    },
    onModuleResolved: (relPath: string, cb: (modNs: Record<string, unknown>) => void) => {
      if (resolvedModules.has(relPath) && ns[relPath]) {
        cb(ns[relPath]);
        return;
      }
      const list = starExportListeners.get(relPath);
      if (list) list.push(cb);
      else starExportListeners.set(relPath, [cb]);
    },
    dispose: () => {
      for (const pending of Array.from(pendingInlineRuns.values())) {
        pending.reject(new Error(`托管扩展 ${ext.id} 运行图谱已释放`));
      }
      pendingInlineRuns.clear();
      for (const u of blobUrls) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // ignore
        }
      }
      blobUrls.length = 0;
      starExportListeners.clear();
      waitingEdges.clear();
      blobImportPromises.clear();
      resolvedModules.clear();
      modulePromises.clear();
      for (const k of Object.keys(ns)) delete ns[k];
      for (const k of Object.keys(moduleUrls)) delete moduleUrls[k];
    },
  };

  g.__TAVERN_EXT_GRAPHS__[graphId] = graphEntry;

  // Pass 1: Static-only DFS from entry module (strictly lazy for dynamic imports in `inline-script` and `data` modes)
  const initialDiscovery = discoverStaticSubgraph(
    entryRel,
    new Set<string>(),
    urlMode === 'blob',
  );

  // Pass 2: Compile / link initial static post-order modules
  if (urlMode === 'inline-script') {
    for (const modRel of initialDiscovery.postOrder) {
      const syntheticMetaUrl = new URL(
        `/scripts/extensions/third-party/${ext.id}/${modRel}`,
        origin,
      ).href;
      const compiled = compileInlineModuleSource(
        modRel,
        normalizedModules[modRel],
        syntheticMetaUrl,
        initialDiscovery.cyclicBackEdges,
        getParsed(modRel),
      );
      rewrittenModules[modRel] = compiled.code;
      moduleUrls[modRel] = `tavern-ext://${ext.id}/${modRel}`;
      precompiledInlineModules.set(modRel, compiled);
    }
  } else {
    linkSubgraphUrlMode(
      initialDiscovery.postOrder,
      initialDiscovery.cyclicBackEdges,
      initialDiscovery.cycleTargetModules,
    );
  }

  const entryMetaUrl = new URL(
    `/scripts/extensions/third-party/${ext.id}/${entryRel}`,
    origin,
  ).href;

  const dispose = () => {
    disposeManagedExtensionGraph(graphId);
  };

  const linked: LinkedManagedExtensionGraph = {
    graphId,
    entryRelPath: entryRel,
    entryUrl: moduleUrls[entryRel],
    blobUrls,
    entryMetaUrl,
    moduleUrls,
    rewrittenModules,
    eagerPostOrder: initialDiscovery.postOrder,
    urlMode,
    dispose,
  };

  return { linked, graphEntry, precompiledInlineModules };
}

export function linkManagedExtensionModuleGraph(
  ext: { id: string; jsFile: string },
  modules: Record<string, string>,
  rawOrigin?: string,
  opts?: { urlMode?: ManagedExtensionUrlMode },
): LinkedManagedExtensionGraph {
  return buildManagedExtensionModuleGraphInternal(ext, modules, rawOrigin, opts).linked;
}

/**
 * Executes a managed SillyTavern extension module graph in a CSP-safe way:
 * - In browser/WebView environments (`urlMode: 'inline-script'`), compiles static dependencies
 *   in topological post-order and executes them via inline `<script type="module">` tags
 *   (zero `blob:` import, zero `data:` import, zero `eval`/`new Function`), while keeping
 *   dynamic `import(...)` strictly lazy & memoized and supporting `blob:`/`data:` dynamic
 *   module fallbacks via `getCapturedBlobForUrl`.
 * - In Node/Vitest environments without a DOM (`urlMode: 'data'`), executes via data URLs.
 */
export async function executeManagedExtensionModuleGraph(
  ext: { id: string; jsFile: string },
  modules: Record<string, string>,
  rawOrigin?: string,
  opts?: { urlMode?: ManagedExtensionUrlMode },
): Promise<ExecutedManagedExtensionGraph> {
  const { linked, graphEntry } = buildManagedExtensionModuleGraphInternal(
    ext,
    modules,
    rawOrigin,
    opts,
  );

  try {
    let entryNs: Record<string, unknown>;
    if (linked.urlMode === 'inline-script') {
      if (typeof document === 'undefined') {
        throw new Error('inline-script 模式需要浏览器 DOM 环境');
      }
      entryNs = await graphEntry.import(linked.entryRelPath);
    } else {
      entryNs = await graphEntry.import(linked.entryRelPath);
    }
    return {
      graphId: linked.graphId,
      entryRelPath: linked.entryRelPath,
      entryMetaUrl: linked.entryMetaUrl,
      namespace: entryNs,
      urlMode: linked.urlMode,
      blobUrls: linked.blobUrls,
      dispose: linked.dispose,
    };
  } catch (err) {
    linked.dispose();
    throw err;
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
  const cleanJsFile = ext.jsFile.split(/[?#]/, 1)[0].replace(/^(?:\.\/|\/)+/, '');
  const syntheticMetaUrl = new URL(
    `/scripts/extensions/third-party/${ext.id}/${cleanJsFile}`,
    origin,
  ).href;
  const cleanSource = String(jsText ?? '').replace(/^\uFEFF/, '');
  const withMeta = cleanSource.replace(/\bimport\.meta\.url\b/g, '__TAVERN_EXT_META_URL__');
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
    /(?<=^|[;\r\n\}])[ \t\uFEFF]*import(?:\s+(?=[A-Za-z_$*\{])|\s*(?=[*\{]))([A-Za-z0-9_$\s,*{}]+?)(?:\s+|(?<=\}))from\s*(['"])([^'"\r\n]+)\2/g,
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

  return `${ST_MODULE_STUB_PREAMBLE}\n${next}`;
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

    // 0. Managed extension static files (`/scripts/extensions/third-party/<extId>/<relPath>` & `/scripts/extensions/<extId>/<relPath>`)
    const extStaticRoute = matchManagedExtensionStaticRoute(raw, baseUrl);
    if (extStaticRoute) {
      const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
      const signal = init?.signal ?? request?.signal;
      signal?.throwIfAborted();
      if (extStaticRoute.badRequest) {
        return Response.json({ error: '非法扩展资源路径' }, { status: 400 });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        return Response.json({ error: '扩展静态资源仅支持只读访问' }, { status: 405 });
      }
      const app = deps.getApp();
      if (!app) return Response.json({ error: '侧栏未连接' }, { status: 503 });
      const res = await callAppTool(app, 'story_app_managed_extension', {
        action: 'readFile',
        id: extStaticRoute.extId,
        relPath: extStaticRoute.relPath,
      });
      const sc = (res?.structuredContent ?? {}) as {
        ok?: boolean;
        badRequest?: boolean;
        notFound?: boolean;
        status?: number;
        mimeType?: string;
        encoding?: 'utf8' | 'base64';
        content?: string;
        error?: string;
      };
      if (sc.badRequest || sc.status === 400) {
        return Response.json({ error: sc.error || '非法扩展资源路径' }, { status: 400 });
      }
      if (sc.notFound || sc.status === 404 || res?.isError || !sc.ok || typeof sc.content !== 'string') {
        return Response.json({ error: '扩展资源不存在' }, { status: 404 });
      }
      if (sc.encoding === 'base64') {
        const bytes = base64ToUint8Array(sc.content);
        return new Response(method === 'HEAD' ? null : bytes, {
          status: 200,
          headers: {
            'Content-Type': sc.mimeType || 'application/octet-stream',
            'Content-Length': String(bytes.byteLength),
          },
        });
      }
      return new Response(method === 'HEAD' ? null : sc.content, {
        status: 200,
        headers: {
          'Content-Type': sc.mimeType || 'text/plain; charset=utf-8',
        },
      });
    }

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
    // Leave external model backend endpoints to createChatApiFetch downstream.
    if (
      pathname.startsWith('/api/backends/chat-completions/') ||
      pathname.startsWith('/api/backends/embeddings/') ||
      pathname.startsWith('/api/backends/rerank/')
    ) {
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

    // 1. World Info list / get / edit / delete
    if (pathname === '/api/worldinfo/list' && method === 'POST') {
      return Response.json(
        (deps.getWorldbookNames?.() ?? []).map((name) => ({
          file_id: name,
          name,
          extensions: {},
        })),
      );
    }
    if (pathname === '/api/worldinfo/get' && method === 'POST') {
      const body = await readJsonBody(input, init);
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return Response.json({ error: '缺少世界书名称' }, { status: 400 });
      }
      const value = await deps.readWorldInfo(body.name);
      return value ? Response.json(value) : Response.json({ entries: {} });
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
    if (pathname === '/api/worldinfo/delete' && method === 'POST') {
      const body = await readJsonBody(input, init);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return Response.json({ error: '缺少世界书名称' }, { status: 400 });
      }
      try {
        await deps.deleteWorldInfo?.(name);
        return new Response('OK', { status: 200 });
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
        world_names: deps.getWorldbookNames ? deps.getWorldbookNames() : [],
        openai_setting_names: deps.getPresetNames ? deps.getPresetNames() : [],
        enable_extensions: true,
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
