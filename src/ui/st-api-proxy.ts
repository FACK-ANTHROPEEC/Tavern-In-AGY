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
    try {
      const base = new URL(baseUrl);
      if (
        `${scheme}://${authority}` === base.origin.toLowerCase() ||
        (`${scheme}:` === base.protocol.toLowerCase() && authority === base.host.toLowerCase())
      ) {
        return rawPath;
      }
    } catch {
      // ignore invalid baseUrl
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

function convertNamedImportBraces(braceExpr: string): string {
  const inner = braceExpr.trim().replace(/^\{/, '').replace(/\}$/, '');
  const items = inner
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^([\p{ID_Start}_$][\p{ID_Continue}$]*|default)\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(part);
      return m ? `${m[1]}: ${m[2]}` : part;
    });
  return `{ ${items.join(', ')} }`;
}

function convertImportClauseToTargetExpr(rawClause: string, targetExpr: string): string {
  const clause = rawClause.trim();
  if (clause.startsWith('{') && clause.endsWith('}')) {
    return `const ${convertNamedImportBraces(clause)} = ${targetExpr};`;
  }
  const starMatch = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(clause);
  if (starMatch) {
    return `const ${starMatch[1]} = ${targetExpr};`;
  }
  const commaIdx = clause.indexOf(',');
  if (commaIdx > 0) {
    const defPart = clause.slice(0, commaIdx).trim();
    const restPart = clause.slice(commaIdx + 1).trim();
    const stmts = [`const ${defPart} = (${targetExpr}).default ?? ${targetExpr};`];
    if (restPart.startsWith('{') && restPart.endsWith('}')) {
      stmts.push(`const ${convertNamedImportBraces(restPart)} = ${targetExpr};`);
    } else {
      const restStar = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(restPart);
      if (restStar) {
        stmts.push(`const ${restStar[1]} = ${targetExpr};`);
      }
    }
    return stmts.join(' ');
  }
  if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(clause)) {
    return `const ${clause} = (${targetExpr}).default ?? ${targetExpr};`;
  }
  return `void ${targetExpr};`;
}

function convertCyclicImportClause(rawClause: string, targetRelJson: string): string {
  const clause = rawClause.trim();
  const bindNamedList = (braceExpr: string): string => {
    const inner = braceExpr.trim().replace(/^\{/, '').replace(/\}$/, '');
    const stmts: string[] = [];
    for (const rawPart of inner.split(',')) {
      const part = rawPart.trim();
      if (!part) continue;
      const m = /^([\p{ID_Start}_$][\p{ID_Continue}$]*|default)\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(part);
      const imported = m ? m[1] : part;
      const local = m ? m[2] : part;
      stmts.push(`const ${local} = __TAVERN_CYCLE_BIND__(${targetRelJson}, ${JSON.stringify(imported)});`);
    }
    return stmts.join(' ');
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
}

/**
 * Single-pass JS lexical scanner that masks comments and records non-code spans
 * so import/export/import.meta.url rewriters never corrupt comments or strings.
 */
function analyzeJsNonCodeSpans(src: string): JsMaskAnalysis {
  // Note: JS strings are UTF-16 code units; iterate by code unit index for exact regex offset alignment!
  const len = src.length;
  const masked = new Array<string>(len);
  for (let k = 0; k < len; k += 1) masked[k] = src[k];

  const nonCodeSpans: Array<[number, number]> = [];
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
          i += 2;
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
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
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
          i += 2;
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

    // Number
    if (/[0-9]/.test(ch)) {
      i += 1;
      while (i < len && /[\w.]/.test(src[i])) i += 1;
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
    if (ch === ']') {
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
  };
}

function isOffsetInSpans(offset: number, spans: Array<[number, number]>): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = spans[mid];
    if (offset < start) {
      hi = mid - 1;
    } else if (offset >= end) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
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

function scanModuleImportExportStatements(
  src: string,
  analysis?: JsMaskAnalysis,
): { analysis: JsMaskAnalysis; statements: ScannedModuleStatement[] } {
  const maskInfo = analysis ?? analyzeJsNonCodeSpans(src);
  const masked = maskInfo.commentAndTemplateMasked;
  const spans = maskInfo.nonCodeSpans;
  const statements: ScannedModuleStatement[] = [];
  const occupied: Array<[number, number]> = [];

  const overlapsOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  // 1. Static `import <clause> from 'spec'` (Unicode-aware, comment-safe start=kwIdx & masked clause)
  const staticImportRe =
    /(?<=^|[;\r\n\}])[ \t\uFEFF]*import(?:\s+(?=[\p{ID_Start}_$*\{])|\s*(?=[*\{]))([\p{ID_Start}\p{ID_Continue}_$\s,*{}]+?)(?:\s+|(?<=\}))from\s*(['"])([^'"\r\n]+)\2/gu;
  let m: RegExpExecArray | null;
  while ((m = staticImportRe.exec(masked))) {
    const kwRel = m[0].search(/\bimport\b/);
    if (kwRel < 0) continue;
    const kwIdx = m.index + kwRel;
    if (isOffsetInSpans(kwIdx, spans)) continue;
    const fullEnd = m.index + m[0].length;
    const quote = m[2];
    const spec = m[3];
    const quotedSpec = `${quote}${spec}${quote}`;
    const relSpecIdx = m[0].lastIndexOf(quotedSpec);
    if (relSpecIdx < 0) continue;
    const specStart = m.index + relSpecIdx;
    const specEnd = specStart + quotedSpec.length;
    statements.push({
      kind: 'static-import',
      start: kwIdx,
      end: fullEnd,
      specStart,
      specEnd,
      spec,
      clause: masked
        .slice(kwIdx, fullEnd)
        .replace(/^import\s*/, '')
        .replace(/\s*from\s*(['"])[^'"\r\n]+\1$/, ''),
    });
    occupied.push([kwIdx, fullEnd]);
  }

  // 2. Side-effect `import 'spec'`
  const sideEffectImportRe = /(?<=^|[;\r\n\}])[ \t\uFEFF]*import\s*(['"])([^'"\r\n]+)\1/g;
  while ((m = sideEffectImportRe.exec(masked))) {
    const kwRel = m[0].search(/\bimport\b/);
    if (kwRel < 0) continue;
    const kwIdx = m.index + kwRel;
    const fullEnd = m.index + m[0].length;
    if (overlapsOccupied(kwIdx, fullEnd)) continue;
    if (isOffsetInSpans(kwIdx, spans)) continue;
    const quote = m[1];
    const spec = m[2];
    const quotedSpec = `${quote}${spec}${quote}`;
    const relSpecIdx = m[0].lastIndexOf(quotedSpec);
    if (relSpecIdx < 0) continue;
    statements.push({
      kind: 'side-effect-import',
      start: kwIdx,
      end: fullEnd,
      specStart: m.index + relSpecIdx,
      specEnd: m.index + relSpecIdx + quotedSpec.length,
      spec,
    });
    occupied.push([kwIdx, fullEnd]);
  }

  // 3. Re-exports `export * from 'spec'`, `export * as ns from 'spec'`, `export { ... } from 'spec'`
  const exportFromRe =
    /(?<=^|[;\r\n\}])[ \t\uFEFF]*export(?:\s+(?=[*\{])|\s*(?=[*\{]))(\*(?:\s*as\s+[\p{ID_Start}_$][\p{ID_Continue}$]*)?|\{[^}]*\})\s*from\s*(['"])([^'"\r\n]+)\2/gu;
  while ((m = exportFromRe.exec(masked))) {
    const kwRel = m[0].search(/\bexport\b/);
    if (kwRel < 0) continue;
    const kwIdx = m.index + kwRel;
    const fullEnd = m.index + m[0].length;
    if (overlapsOccupied(kwIdx, fullEnd)) continue;
    if (isOffsetInSpans(kwIdx, spans)) continue;
    const quote = m[2];
    const spec = m[3];
    const quotedSpec = `${quote}${spec}${quote}`;
    const relSpecIdx = m[0].lastIndexOf(quotedSpec);
    if (relSpecIdx < 0) continue;
    statements.push({
      kind: 'export-from',
      start: kwIdx,
      end: fullEnd,
      specStart: m.index + relSpecIdx,
      specEnd: m.index + relSpecIdx + quotedSpec.length,
      spec,
      clause: m[1].trim(),
    });
    occupied.push([kwIdx, fullEnd]);
  }

  // 4. Dynamic `import('spec')` (allows inline comments & optional trailing comma)
  const dynamicImportRe = /\bimport\s*\(\s*(['"])([^'"\r\n]+)\1\s*,?\s*\)/g;
  while ((m = dynamicImportRe.exec(masked))) {
    const fullEnd = m.index + m[0].length;
    if (overlapsOccupied(m.index, fullEnd)) continue;
    if (isOffsetInSpans(m.index, spans)) continue;
    // Ignore `obj.import('...')` / `obj?.import('...')` method calls!
    let prevIdx = m.index - 1;
    while (prevIdx >= 0 && /[ \t\r\n]/.test(masked[prevIdx])) prevIdx -= 1;
    if (prevIdx >= 0 && masked[prevIdx] === '.') continue;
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
    let prevIdx = m.index - 1;
    while (prevIdx >= 0 && /[ \t\r\n]/.test(masked[prevIdx])) prevIdx -= 1;
    if (prevIdx >= 0 && masked[prevIdx] === '.') continue;

    // Scan to matching `)` to confirm it is NOT an object/class method definition `import(arg) { ... }`
    const openParenIdx = m.index + m[0].length - 1;
    let depth = 1;
    let cursor = openParenIdx + 1;
    while (cursor < src.length && depth > 0) {
      if (!isOffsetInSpans(cursor, spans)) {
        if (src[cursor] === '(') depth += 1;
        else if (src[cursor] === ')') depth -= 1;
      }
      cursor += 1;
    }
    if (depth !== 0) continue;
    let afterClose = cursor;
    while (afterClose < masked.length && /[ \t\r\n]/.test(masked[afterClose])) afterClose += 1;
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

  return { analysis: maskInfo, statements };
}

function collectDeclaredExportBindings(
  _src: string,
  analysis: JsMaskAnalysis,
): {
  hoistedFunctions: Array<{ exported: string; local: string }>;
  deferredBindings: Array<{ exported: string; local: string }>;
  anonymousDefaultFnParenOffset?: number;
} {
  const masked = analysis.commentAndTemplateMasked;
  const spans = analysis.nonCodeSpans;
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

  let m: RegExpExecArray | null;
  const fnRe =
    /(?<=^|[;\r\n\}])[ \t]*export\s+(default\s+)?(?:async\s+)?function\s*\*?\s*([\p{ID_Start}_$][\p{ID_Continue}$]*)/gu;
  while ((m = fnRe.exec(masked))) {
    const kwIdx = m.index + m[0].search(/\bexport\b/);
    if (isOffsetInSpans(kwIdx, spans)) continue;
    add(hoistedFunctions, m[1] ? 'default' : m[2], m[2]);
  }

  const anonFnRe = /(?<=^|[;\r\n\}])[ \t]*export\s+default\s+(?:async\s+)?function\s*\*?\s*\(/g;
  while ((m = anonFnRe.exec(masked))) {
    const kwIdx = m.index + m[0].search(/\bexport\b/);
    if (isOffsetInSpans(kwIdx, spans)) continue;
    anonymousDefaultFnParenOffset = m.index + m[0].length - 1;
    break;
  }

  const clsRe = /(?<=^|[;\r\n\}])[ \t]*export\s+(default\s+)?class\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/gu;
  while ((m = clsRe.exec(masked))) {
    const kwIdx = m.index + m[0].search(/\bexport\b/);
    if (isOffsetInSpans(kwIdx, spans)) continue;
    add(deferredBindings, m[1] ? 'default' : m[2], m[2]);
  }

  const varRe = /(?<=^|[;\r\n\}])[ \t]*export\s+(?:const|let|var)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)/gu;
  while ((m = varRe.exec(masked))) {
    const kwIdx = m.index + m[0].search(/\bexport\b/);
    if (isOffsetInSpans(kwIdx, spans)) continue;
    add(deferredBindings, m[1], m[1]);
  }

  const listRe = /(?<=^|[;\r\n\}])[ \t]*export\s*\{([^}]*)\}(?!\s*from\b)/g;
  while ((m = listRe.exec(masked))) {
    const kwIdx = m.index + m[0].search(/\bexport\b/);
    if (isOffsetInSpans(kwIdx, spans)) continue;
    for (const rawPart of m[1].split(',')) {
      const part = rawPart.trim();
      if (!part) continue;
      const asMatch = /^([\p{ID_Start}_$][\p{ID_Continue}$]*)\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*|default)$/u.exec(part);
      if (asMatch) {
        add(deferredBindings, asMatch[2], asMatch[1]);
      } else if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(part)) {
        add(deferredBindings, part, part);
      }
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

interface GlobalExtGraphRegistryEntry {
  urls: Record<string, string>;
  ns: Record<string, Record<string, unknown>>;
  import: (relPath: string) => Promise<unknown>;
  dynamicImport: (
    fromRel: string,
    rawSpec: unknown,
    stStub?: unknown,
  ) => Promise<unknown>;
}

let extGraphCounter = 0;

function ensureGlobalExtGraphEntry(
  graphId: string,
  extId: string,
  moduleMap: Record<string, string>,
): GlobalExtGraphRegistryEntry {
  const g = globalThis as unknown as {
    __TAVERN_EXT_GRAPHS__?: Record<string, GlobalExtGraphRegistryEntry>;
  };
  if (!g.__TAVERN_EXT_GRAPHS__) {
    g.__TAVERN_EXT_GRAPHS__ = {};
  }
  if (!g.__TAVERN_EXT_GRAPHS__[graphId]) {
    const urls: Record<string, string> = {};
    const ns: Record<string, Record<string, unknown>> = {};
    const loadInternal = async (relPath: string) => {
      const targetUrl = urls[relPath];
      if (!targetUrl) {
        throw new Error(`未找到托管扩展子模块 URL: ${relPath}`);
      }
      const loaded = (await import(/* @vite-ignore */ targetUrl)) as Record<string, unknown>;
      ns[relPath] = Object.assign(ns[relPath] ?? {}, loaded);
      return loaded;
    };
    g.__TAVERN_EXT_GRAPHS__[graphId] = {
      urls,
      ns,
      import: loadInternal,
      dynamicImport: async (fromRel: string, rawSpec: unknown, stStub?: unknown) => {
        const specStr = String(rawSpec ?? '').trim();
        const classified = classifyManagedExtSpecifier(extId, fromRel, specStr, moduleMap);
        if (classified.kind === 'st-host') {
          return stStub ?? {};
        }
        if (classified.kind === 'internal') {
          if (!classified.resolvedRelPath) {
            throw new Error(`托管扩展 ${extId} 动态导入子模块不存在: ${specStr}`);
          }
          return loadInternal(classified.resolvedRelPath);
        }
        return import(/* @vite-ignore */ specStr);
      },
    };
  }
  return g.__TAVERN_EXT_GRAPHS__[graphId];
}

export interface LinkedManagedExtensionGraph {
  entryUrl: string;
  blobUrls: string[];
  entryMetaUrl: string;
  moduleUrls: Record<string, string>;
  rewrittenModules: Record<string, string>;
  urlMode: 'blob' | 'data';
}

export function linkManagedExtensionModuleGraph(
  ext: { id: string; jsFile: string },
  modules: Record<string, string>,
  rawOrigin?: string,
  opts?: { urlMode?: 'blob' | 'data' },
): LinkedManagedExtensionGraph {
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
  const urlMode: 'blob' | 'data' = opts?.urlMode ?? (isNodeWithoutDom ? 'data' : 'blob');

  const parsedCache = new Map<
    string,
    { analysis: JsMaskAnalysis; statements: ScannedModuleStatement[] }
  >();
  const getParsed = (relPath: string) => {
    let cached = parsedCache.get(relPath);
    if (!cached) {
      cached = scanModuleImportExportStatements(normalizedModules[relPath]);
      parsedCache.set(relPath, cached);
    }
    return cached;
  };

  // Pass 1: DFS dependency discovery, topological post-order, and cycle detection
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const postOrder: string[] = [];
  const cyclicBackEdges = new Set<string>();
  const cycleTargetModules = new Set<string>();
  let hasDynamicExprImport = false;

  const dfs = (modRel: string) => {
    visiting.add(modRel);
    const { statements } = getParsed(modRel);
    for (const stmt of statements) {
      if (stmt.kind === 'dynamic-import-expr') {
        hasDynamicExprImport = true;
        continue;
      }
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
        // Dynamic imports can still pull reachable lazy submodules into the graph
        if (!visited.has(targetRel) && !visiting.has(targetRel)) {
          dfs(targetRel);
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

  dfs(entryRel);
  if (hasDynamicExprImport) {
    // Include all unvisited modules in the bundle so runtime template/computed `import(...)` can resolve them
    for (const extraRel of Object.keys(normalizedModules).sort()) {
      if (!visited.has(extraRel)) {
        dfs(extraRel);
      }
    }
  }

  const graphId = `${ext.id}-${Date.now()}-${++extGraphCounter}`;
  let graphEntry: GlobalExtGraphRegistryEntry | null = null;

  const moduleUrls: Record<string, string> = {};
  const rewrittenModules: Record<string, string> = {};
  const blobUrls: string[] = [];

  // Pass 2: Rewrite each module in DFS post-order and mint Blob/data URLs
  for (const modRel of postOrder) {
    const src = normalizedModules[modRel];
    const { analysis, statements } = getParsed(modRel);
    const ownBindings = collectDeclaredExportBindings(src, analysis);
    const ownExportedNames = new Set<string>([
      ...ownBindings.hoistedFunctions.map((b) => b.exported),
      ...ownBindings.deferredBindings.map((b) => b.exported),
      ...(ownBindings.anonymousDefaultFnParenOffset !== undefined ? ['default'] : []),
    ]);
    const syntheticMetaUrl = new URL(
      `/scripts/extensions/third-party/${ext.id}/${modRel}`,
      origin,
    ).href;

    const edits: Array<{ start: number; end: number; replacement: string }> = [];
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

    // Rewrite `import.meta.url` outside comments/strings/regexes
    const metaRe = /\bimport\.meta\.url\b/g;
    let mm: RegExpExecArray | null;
    while ((mm = metaRe.exec(analysis.commentAndTemplateMasked))) {
      if (isOffsetInSpans(mm.index, analysis.nonCodeSpans)) continue;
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
          const starAs = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(clause);
          if (starAs) {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: `export const ${starAs[1]} = __TAVERN_ST_MODULE_STUB__;`,
            });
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
            const inner = clause.slice(1, -1);
            const destructureItems: string[] = [];
            const exportItems: string[] = [];
            for (const rawPart of inner.split(',')) {
              const part = rawPart.trim();
              if (!part) continue;
              const asMatch =
                /^([\p{ID_Start}_$][\p{ID_Continue}$]*|default)\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*|default)$/u.exec(
                  part,
                );
              const imported = asMatch ? asMatch[1] : part;
              const exported = asMatch ? asMatch[2] : part;
              const tmp = `__tavern_st_reexp_${reexportCounter++}__`;
              destructureItems.push(`${imported}: ${tmp}`);
              exportItems.push(`${tmp} as ${exported}`);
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
        // Only reachable for dynamic-import of a missing optional file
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
          const starAs = /^\*\s*as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u.exec(clause);
          if (starAs) {
            edits.push({
              start: stmt.start,
              end: stmt.end,
              replacement: `export const ${starAs[1]} = __TAVERN_CYCLE_NS__(${targetJson});`,
            });
          } else if (clause === '*') {
            const targetParsed = getParsed(targetRel);
            const targetBindings = collectDeclaredExportBindings(
              normalizedModules[targetRel],
              targetParsed.analysis,
            );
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
              exportItems.push(`${tmp} as ${exportedName}`);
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
            const inner = clause.slice(1, -1);
            const bindStmts: string[] = [];
            const exportItems: string[] = [];
            for (const rawPart of inner.split(',')) {
              const part = rawPart.trim();
              if (!part) continue;
              const asMatch =
                /^([\p{ID_Start}_$][\p{ID_Continue}$]*|default)\s+as\s+([\p{ID_Start}_$][\p{ID_Continue}$]*|default)$/u.exec(
                  part,
                );
              const imported = asMatch ? asMatch[1] : part;
              const exported = asMatch ? asMatch[2] : part;
              const tmp = `__tavern_cyc_reexp_${reexportCounter++}__`;
              bindStmts.push(
                `const ${tmp} = __TAVERN_CYCLE_BIND__(${targetJson}, ${JSON.stringify(imported)});`,
              );
              exportItems.push(`${tmp} as ${exported}`);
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
      graphEntry ??= ensureGlobalExtGraphEntry(graphId, ext.id, normalizedModules);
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
          '      return val != null ? val[prop] : undefined;',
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
    if (graphEntry) {
      graphEntry.urls[modRel] = mintedUrl;
    }
  }

  const entryMetaUrl = new URL(
    `/scripts/extensions/third-party/${ext.id}/${entryRel}`,
    origin,
  ).href;

  return {
    entryUrl: moduleUrls[entryRel],
    blobUrls,
    entryMetaUrl,
    moduleUrls,
    rewrittenModules,
    urlMode,
  };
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
