export interface SandboxWorldbookEntry {
  uid: string | number;
  name?: string;
  comment?: string;
  enabled?: boolean;
  disable?: boolean;
  content: string;
  keys?: string[];
  secondary_keys?: string[];
  constant?: boolean;
  selective?: boolean;
  selective_logic?: number;
  order?: number;
  position?: string;
  depth?: number;
  role?: string;
  case_sensitive?: boolean;
  match_whole_words?: boolean;
  exclude_recursion?: boolean;
  prevent_recursion?: boolean;
  delay_until_recursion?: boolean;
  strategy?: {
    type?: 'constant' | 'selective' | 'vectorized';
    keys?: string[];
    keys_secondary?: { logic?: string; keys?: string[] };
    scan_depth?: number | 'same_as_global';
  };
}

export interface SandboxWorldbookSnapshot {
  id: string;
  name: string;
  isEmbedded?: boolean;
  entries: SandboxWorldbookEntry[];
}

export interface SandboxCharData {
  name: string;
  description?: string;
  personality?: string;
  scenario?: string;
  first_mes?: string;
  tags?: string[];
}

export interface SandboxRegexScript {
  findRegex: string;
  replaceString: string;
  disabled?: boolean;
  placement?: number[];
  trimStrings?: string[];
  markdownOnly?: boolean;
  promptOnly?: boolean;
  minDepth?: number | null;
  maxDepth?: number | null;
}

export interface SandboxScopedVariables {
  chat?: Record<string, unknown>;
  character?: Record<string, unknown>;
  preset?: Record<string, unknown>;
  global?: Record<string, unknown>;
  script?: Record<string, Record<string, unknown>>;
}

export interface SandboxShimOptions {
  widgetId: string;
  charName: string;
  userName: string;
  statData: Record<string, unknown>;
  /** Initial non-message scoped variables (chat/script/character/preset/global) synced from parent & backend */
  scopedVariables?: SandboxScopedVariables;
  /** Current floor message_id (e.g. 0 for opening, 1..N for turns) */
  currentMessageId?: number;
  /** Raw narrative of the current floor so preset widgets reading current message get original tags */
  currentNarrative?: string;
  /** All opening greetings ([firstMessage, ...alternateGreetings]) for message #0 swipes */
  greetings?: string[];
  /** Currently active opening greeting index (0-based) */
  activeGreetingIndex?: number;
  storyTurns?: Array<{
    index: number;
    userMessage?: string;
    narrative: string;
    statData?: Record<string, unknown>;
  }>;
  customExtensions?: Record<string, unknown>;
  /** Active worldbooks (optional preloaded snapshots for tests/inline widgets) */
  worldbooks?: SandboxWorldbookSnapshot[];
  /** Lightweight list of active worldbook names for on-demand async getWorldbook() */
  worldbookNames?: string[];
  /** Name of the active character's primary (embedded) worldbook, if any */
  charWorldbookName?: string | null;
  /** Active character metadata for getCharData() */
  charData?: SandboxCharData;
  /** Active display regex scripts backing `formatAsTavernRegexedString()` inside the sandbox */
  regexScripts?: SandboxRegexScript[];
  /** Lightweight mode for per-floor prose beautifiers: omits full storyTurns/greetings serialization */
  liteProseMode?: boolean;
}

export interface ParsedSlashAction {
  action: 'send' | 'setInput' | 'selectGreeting';
  text: string;
  index?: number;
}

/**
 * Parses SillyTavern / JS-Slash-Runner slash commands triggered by preset/card buttons:
 * - `/send ...` or `/sendas ...` -> `{ action: 'send', text }`
 * - `/setinput ...` -> `{ action: 'setInput', text }`
 */
export function parseSlashCommandAction(rawCmd: string): ParsedSlashAction | null {
  const trimmed = String(rawCmd || '').trim();
  if (!trimmed) return null;

  const parts = trimmed.split(/\|\|/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^\/trigger\b/i.test(part)) continue;
    const swipesGoMatch = part.match(/^\/swipes-go\s+(\d+)$/i);
    if (swipesGoMatch?.[1]) {
      const idx = Math.max(0, Number(swipesGoMatch[1]) - 1);
      return { action: 'selectGreeting', text: '', index: idx };
    }
    const setInputMatch = part.match(/^\/setinput\s+([\s\S]+)$/i);
    if (setInputMatch?.[1]?.trim()) {
      return { action: 'setInput', text: setInputMatch[1].trim() };
    }
    const sendMatch = part.match(/^\/send\s+([\s\S]+)$/i);
    if (sendMatch?.[1]?.trim()) {
      return { action: 'send', text: sendMatch[1].trim() };
    }
    const sendAsMatch = part.match(/^\/sendas\s+(?:name=(?:"[^"]*"|'[^']*'|\S+)\s+)?([\s\S]+)$/i);
    if (sendAsMatch?.[1]?.trim()) {
      return { action: 'send', text: sendAsMatch[1].trim() };
    }
  }

  if (!trimmed.startsWith('/')) {
    return { action: 'send', text: trimmed };
  }
  return null;
}

/** Back-compat helper returning only send text */
export function parseSlashCommandToMessage(rawCmd: string): string | null {
  const parsed = parseSlashCommandAction(rawCmd);
  return parsed?.text ?? null;
}

/**
 * Safely serializes arbitrary JSON for embedding inside an HTML `<script>` tag.
 * Escapes `<`, `>`, `&`, and JS line separators so embedded `</script>` or `<!--`
 * inside card extensions, greetings, or story turns can never break out of `<script>`.
 */
export function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Detects SillyTavern prose-beautifier helper scripts that style/enhance `#chat .mes .mes_text`
 * (e.g. manuscript typography, bilingual dialogue frames, interactive glossary popups),
 * excluding MVU schema scripts and massive standalone full-screen frontend hosts.
 */
export function isProseBeautifierScript(content: string): boolean {
  if (!content || content.length > 200_000) return false;
  if (/\b(?:registerMvuSchema|registerVariableSchema)\b/.test(content)) return false;
  const stylesMesText =
    /#chat\b[\s\S]{0,80}\.mes(?:_text)?\b/.test(content) ||
    /\.mes_text(?:\.[a-zA-Z0-9_-]+|\s*\{|\s+[a-zA-Z.#[]|['"`])/.test(content);
  const touchesDom =
    /\bcreateElement\b|\bMutationObserver\b|\bquerySelector(?:All)?\b|\bgetElementById\b|\bappendChild\b|\binsertAdjacentHTML\b|\binnerHTML\b|\$\s*\(|\bjQuery\b|<style\b/i.test(content);
  return stylesMesText && touchesDom;
}

function escapeHtmlBasic(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function proseTextToStMesHtml(text: string): string {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks: string[] = [];
  let para: string[] = [];

  const flushPara = () => {
    if (para.length === 0) return;
    const joined = para
      .map((line) =>
        escapeHtmlBasic(line)
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
          .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>'),
      )
      .join('<br>');
    blocks.push(`<p>${joined}</p>`);
    para = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushPara();
      blocks.push('<hr>');
      continue;
    }
    para.push(trimmed);
  }
  flushPara();
  return blocks.join('\n');
}

/**
 * Builds an isolated SillyTavern-compatible prose stage (`#chat > .mes > .mes_block > .mes_text`)
 * so card prose-beautifier scripts run safely inside `sandbox="allow-scripts"` with full DOM/CSS/event support.
 */
export function buildProseBeautifierSrcDoc(
  proseText: string,
  scripts: Array<{ name: string; content: string }>,
  opts: SandboxShimOptions,
): string {
  const mesId = opts.currentMessageId ?? 0;
  const safeChar = escapeHtmlBasic(opts.charName || 'Character');
  const mesHtml = proseTextToStMesHtml(proseText);
  const scriptTags = scripts
    .map((sc, idx) => {
      const sanitized = sc.content
        .replace(/^\s*import\s+(?:[^'"]+\s+from\s+)?['"]https?:\/\/[^'"]+['"]\s*;?\s*$/gm, '// [local Mvu/Zod runtime active]')
        .replace(/<\/script>/gi, '<\\/script>');
      const safeName = sc.name.replace(/-->/g, '').replace(/\r?\n/g, ' ');
      const stableScriptId = `${safeName}#${idx}`;
      return `<script>\n// ${safeName}\n(function(){\nwindow.__TAVERN_CURRENT_SCRIPT__ = ${safeJsonForInlineScript(stableScriptId)};\ntry {\n${sanitized}\n} catch (e) { console.error('[ProseBeautifier:' + ${safeJsonForInlineScript(safeName)} + ']', e); if (typeof window.__tavernReportScriptError === 'function') window.__tavernReportScriptError(${safeJsonForInlineScript(safeName)}, e); }\n})();\n</script>`;
    })
    .join('\n');

  const bodyHtml = `<style>
#chat { width: 100%; }
#chat .mes { width: 100%; }
#chat .mes_text { font-size: 14.5px; line-height: 1.85; color: #e5d9c3; word-break: break-word; }
#chat .mes_text p { margin: 0 0 0.85em 0; }
#chat .mes_text p:last-child { margin-bottom: 0; }
</style>
<div id="chat">
  <div class="mes" mesid="${mesId}" is_user="false" ch_name="${safeChar}">
    <div class="mes_block">
      <div class="mes_text">${mesHtml}</div>
    </div>
  </div>
</div>
${scriptTags}
<script>
window.addEventListener('DOMContentLoaded', function(){
  try {
    if (typeof window.eventEmit === 'function' && window.tavern_events) {
      window.eventEmit(window.tavern_events.CHARACTER_MESSAGE_RENDERED, ${mesId});
    }
  } catch (e) {}
});
</script>`;

  return buildSandboxedSrcDoc(bodyHtml, { ...opts, liteProseMode: true });
}

/**
 * Wraps card/preset helper scripts into safe async IIFEs for an isolated iframe stage,
 * stripping external CDN static `import 'https://...'` lines (since the local sandbox shim
 * already provides `window.z` (Zod v4), `window.Mvu`, `window.registerMvuSchema`, and `window._`).
 */
export function buildHelperScriptsStageHtml(
  scripts: Array<{ name: string; content: string }>,
): string {
  const scriptTags = scripts
    .map((sc, idx) => {
      const sanitized = sc.content
        .replace(/^\s*import\s+(?:[^'"]+\s+from\s+)?['"]https?:\/\/[^'"]+['"]\s*;?\s*$/gm, '// [local Mvu/Zod runtime active]')
        .replace(/<\/script>/gi, '<\\/script>');
      const safeName = sc.name.replace(/-->/g, '').replace(/\r?\n/g, ' ');
      const stableScriptId = `${safeName}#${idx}`;
      return `<script>\n// ${safeName}\n(async function(){\nwindow.__TAVERN_CURRENT_SCRIPT__ = ${safeJsonForInlineScript(stableScriptId)};\ntry {\n${sanitized}\n} catch (e) { console.error('[HelperScript:' + ${safeJsonForInlineScript(safeName)} + ']', e); if (typeof window.__tavernReportScriptError === 'function') window.__tavernReportScriptError(${safeJsonForInlineScript(safeName)}, e); }\n})();\n</script>`;
    })
    .join('\n');
  return `<div id="tavern-helper-stage" style="min-height:1px;position:relative;"></div>\n${scriptTags}`;
}

/**
 * Builds a self-contained HTML `srcDoc` with a rich, CSP-safe runtime shim supporting
 * `getCurrentMessageId()`, range-aware `getChatMessages(range)`, `getLastMessageId()`,
 * `triggerSlash('/send ...' | '/setinput ...')`, `replaceVariables`, `_` (lodash), `toastr`,
 * `window.z` (Zod v4), `window.Mvu`, `registerMvuSchema`, and `waitGlobalInitialized`.
 */
export function buildSandboxedSrcDoc(rawHtml: string, opts: SandboxShimOptions): string {
  const chatMessages = opts.liteProseMode
    ? []
    : (opts.storyTurns ?? []).map((t) => ({
        message_id: t.index,
        name: opts.charName,
        role: 'assistant',
        is_user: false,
        is_hidden: false,
        message: t.narrative,
        data: { stat_data: t.statData ?? opts.statData },
        extra: {},
      }));

  const currentId =
    typeof opts.currentMessageId === 'number'
      ? opts.currentMessageId
      : chatMessages.length > 0
        ? chatMessages[chatMessages.length - 1].message_id
        : 0;

  const allGreetings = opts.liteProseMode
    ? []
    : Array.isArray(opts.greetings) && opts.greetings.length > 0
      ? opts.greetings
      : typeof opts.currentNarrative === 'string' && currentId === 0
        ? [opts.currentNarrative]
        : [];
  const activeGreetingIdx =
    typeof opts.activeGreetingIndex === 'number'
      ? Math.max(0, Math.min(Math.max(0, allGreetings.length - 1), opts.activeGreetingIndex))
      : 0;

  // Ensure message #0 (opening) always exists with swipes[] & swipe_id for multi-greeting cards
  if (allGreetings.length > 0) {
    const existingZero = chatMessages.findIndex((m) => m.message_id === 0);
    const zeroStatData = existingZero >= 0 ? chatMessages[existingZero].data.stat_data : opts.statData;
    const zeroObj = {
      message_id: 0,
      name: opts.charName,
      role: 'assistant',
      is_user: false,
      is_hidden: false,
      message: allGreetings[activeGreetingIdx] ?? allGreetings[0] ?? '',
      swipe_id: activeGreetingIdx,
      swipes: allGreetings,
      data: { stat_data: zeroStatData },
      extra: {},
    };
    if (existingZero >= 0) {
      chatMessages[existingZero] = zeroObj;
    } else {
      chatMessages.unshift(zeroObj);
    }
  }

  // Ensure the current floor message is always present in CHAT with its raw narrative
  if (typeof opts.currentNarrative === 'string' && currentId !== 0) {
    const existingIdx = chatMessages.findIndex((m) => m.message_id === currentId);
    const currentStatData = existingIdx >= 0 ? chatMessages[existingIdx].data.stat_data : opts.statData;
    const currentObj = {
      message_id: currentId,
      name: opts.charName,
      role: 'assistant',
      is_user: false,
      is_hidden: false,
      message: opts.currentNarrative,
      data: { stat_data: currentStatData },
      extra: {},
    };
    if (existingIdx >= 0) {
      chatMessages[existingIdx] = currentObj;
    } else {
      chatMessages.push(currentObj);
      chatMessages.sort((a, b) => a.message_id - b.message_id);
    }
  }

  const bridgeScript = `<script>
(function(){
  const WID = ${safeJsonForInlineScript(opts.widgetId)};
  let STAT = ${safeJsonForInlineScript(opts.statData ?? {})};
  const INITIAL_SCOPED_VARS = ${safeJsonForInlineScript(opts.scopedVariables ?? {})};
  const CHAR = ${safeJsonForInlineScript(opts.charName || 'Character')};
  const USER = ${safeJsonForInlineScript(opts.userName || 'User')};
  const CHAT = ${safeJsonForInlineScript(chatMessages)};
  const CURRENT_ID = ${safeJsonForInlineScript(currentId)};
  let LAST_MESSAGE_ID = CHAT.length > 0 ? CHAT[CHAT.length - 1].message_id : CURRENT_ID;
  let LAST_PUSHED_STAT_JSON = '';
  const EXT = ${safeJsonForInlineScript(opts.customExtensions ?? {})};
  let WORLDBOOKS = ${safeJsonForInlineScript(opts.liteProseMode ? [] : (opts.worldbooks ?? []))};
  let WORLDBOOK_NAMES = ${safeJsonForInlineScript(
    opts.liteProseMode
      ? []
      : Array.isArray(opts.worldbookNames)
        ? opts.worldbookNames
        : (opts.worldbooks ?? []).map((b) => b.name),
  )};
  const CHAR_WORLDBOOK_NAME = ${safeJsonForInlineScript(opts.charWorldbookName ?? null)};
  const CHAR_DATA = ${safeJsonForInlineScript(opts.charData ?? { name: opts.charName || 'Character' })};
  const REGEX_SCRIPTS = ${safeJsonForInlineScript(
    (opts.regexScripts ?? []).map((r) => ({
      findRegex: r.findRegex,
      replaceString: r.replaceString,
      disabled: Boolean(r.disabled),
      placement: Array.isArray(r.placement) ? r.placement : [],
      trimStrings: Array.isArray(r.trimStrings) ? r.trimStrings : [],
          markdownOnly: Boolean(r.markdownOnly),
          promptOnly: Boolean(r.promptOnly),
          minDepth: typeof r.minDepth === 'number' ? r.minDepth : null,
          maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
        })),
  )};
  const WORLDBOOK_CACHE = new Map();
  const PENDING_WB_REQS = new Map();
  let wbReqSeq = 0;
  if (Array.isArray(WORLDBOOKS)) {
    for (let i = 0; i < WORLDBOOKS.length; i++) {
      const b = WORLDBOOKS[i];
      if (b && b.name) {
        WORLDBOOK_CACHE.set(b.name, cloneDeep(b.entries || []));
        if (WORLDBOOK_NAMES.indexOf(b.name) === -1) WORLDBOOK_NAMES.push(b.name);
      }
    }
  }
  const LISTENERS = new Map();

  function reportScriptError(scriptName, err){
    try {
      const msg = (err && typeof err === 'object' && err.message) ? String(err.message) : String(err || 'Unknown script error');
      window.parent.postMessage({ widgetId: WID, type: 'tavern:scriptError', scriptName: String(scriptName || window.__TAVERN_CURRENT_SCRIPT__ || 'script'), message: msg }, '*');
    } catch(e){}
  }
  window.__tavernReportScriptError = reportScriptError;
  window.addEventListener('error', function(evt){
    if (evt && evt.message) reportScriptError(window.__TAVERN_CURRENT_SCRIPT__ || 'runtime', evt.error || evt.message);
  });
  window.addEventListener('unhandledrejection', function(evt){
    if (evt && evt.reason) reportScriptError(window.__TAVERN_CURRENT_SCRIPT__ || 'async', evt.reason);
  });

  function cloneDeep(v){
    try { return JSON.parse(JSON.stringify(v)); } catch(e){ return v; }
  }
  function getByPath(obj, path, def){
    if (obj == null || !path) return obj === undefined ? def : obj;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length; i++){
      if (cur == null || typeof cur !== 'object') return def;
      cur = cur[parts[i]];
    }
    return cur === undefined ? def : cur;
  }
  function setByPath(obj, path, val){
    if (obj == null || !path) return obj;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++){
      const k = parts[i];
      if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    if (parts.length > 0) cur[parts[parts.length - 1]] = val;
    return obj;
  }
  function mergeDeep(target){
    for (let i = 1; i < arguments.length; i++){
      const src = arguments[i];
      if (!src || typeof src !== 'object') continue;
      Object.keys(src).forEach(function(k){
        if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
          mergeDeep(target[k], src[k]);
        } else {
          target[k] = cloneDeep(src[k]);
        }
      });
    }
    return target;
  }

  function unsetByPath(obj, path){
    if (obj == null || !path) return false;
    const parts = Array.isArray(path) ? path : String(path).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++){
      if (cur == null || typeof cur !== 'object') return false;
      cur = cur[parts[i]];
    }
    if (cur == null || typeof cur !== 'object' || parts.length === 0) return false;
    const last = parts[parts.length - 1];
    if (Array.isArray(cur)) {
      const idx = Number(last);
      if (Number.isNaN(idx) || idx < 0 || idx >= cur.length) return false;
      cur.splice(idx, 1);
      return true;
    }
    if (last in cur) { delete cur[last]; return true; }
    return false;
  }

  // Expose authentic full Lodash, Zod v4 & js-yaml from parent MCP App bundle (zero external CDN dependency)
  try {
    if (!window._ && window.parent && window.parent.__TAVERN_LODASH__) {
      window._ = window.parent.__TAVERN_LODASH__;
    }
    if (!window.z && window.parent && window.parent.__TAVERN_ZOD4__) {
      window.z = window.parent.__TAVERN_ZOD4__;
    }
    if (!window.YAML && window.parent && window.parent.__TAVERN_YAML__) {
      window.YAML = window.parent.__TAVERN_YAML__;
    }
  } catch(e){}

  if (!window._) {
    window._ = {
      get: getByPath,
      set: setByPath,
      unset: unsetByPath,
      add: function(a, b){ return (Number(a) || 0) + (Number(b) || 0); },
      has: function(o, p){ return getByPath(o, p, Symbol.for('__missing__')) !== Symbol.for('__missing__'); },
      cloneDeep: cloneDeep,
      merge: mergeDeep,
      assign: Object.assign,
      isEmpty: function(v){ return v == null || (Array.isArray(v) || typeof v === 'string' ? v.length === 0 : typeof v === 'object' ? Object.keys(v).length === 0 : false); },
      isObject: function(v){ return v !== null && typeof v === 'object'; },
      isArray: Array.isArray,
      isString: function(v){ return typeof v === 'string'; },
      isNumber: function(v){ return typeof v === 'number' && !Number.isNaN(v); },
      clamp: function(n, min, max){ return Math.min(Math.max(n, min), max); },
      debounce: function(fn, wait){ let t; return function(){ const a = arguments, c = this; clearTimeout(t); t = setTimeout(function(){ fn.apply(c, a); }, wait || 100); }; },
      throttle: function(fn, wait){ let last = 0; return function(){ const now = Date.now(); if (now - last >= (wait || 100)) { last = now; return fn.apply(this, arguments); } }; },
    };
  }

  if (!window.toastr) {
    const showToast = function(msg){
      try { window.parent.postMessage({ widgetId: WID, type: 'tavern:toast', text: String(msg || '') }, '*'); } catch(e){}
    };
    window.toastr = { info: showToast, success: showToast, warning: showToast, error: showToast };
  }

  function eventEmit(evt){
    const args = Array.prototype.slice.call(arguments, 1);
    const list = (LISTENERS.get(evt) || []).slice();
    for (let i = 0; i < list.length; i++){
      try { list[i].apply(null, args); } catch(e){ reportScriptError('event:' + String(evt), e); }
    }
  }
  function eventOn(evt, fn){
    if (typeof fn !== 'function') return { stop: function(){} };
    const list = LISTENERS.get(evt) || [];
    list.push(fn);
    LISTENERS.set(evt, list);
    return { stop: function(){ eventRemoveListener(evt, fn); } };
  }
  function eventMakeLast(evt, fn){
    if (typeof fn !== 'function') return { stop: function(){} };
    eventRemoveListener(evt, fn);
    return eventOn(evt, fn);
  }
  function eventMakeFirst(evt, fn){
    if (typeof fn !== 'function') return { stop: function(){} };
    eventRemoveListener(evt, fn);
    const list = LISTENERS.get(evt) || [];
    list.unshift(fn);
    LISTENERS.set(evt, list);
    return { stop: function(){ eventRemoveListener(evt, fn); } };
  }
  function eventOnce(evt, fn){
    if (typeof fn !== 'function') return { stop: function(){} };
    const wrapper = function(){
      eventRemoveListener(evt, wrapper);
      return fn.apply(null, arguments);
    };
    return eventOn(evt, wrapper);
  }
  function eventRemoveListener(evt, fn){
    const list = LISTENERS.get(evt) || [];
    LISTENERS.set(evt, list.filter(function(x){ return x !== fn; }));
  }
  function eventClearEvent(evt){
    LISTENERS.delete(evt);
  }
  function eventClearAll(){
    LISTENERS.clear();
  }

  function normalizeVarPath(path){
    if (Array.isArray(path)) return path[0] === 'stat_data' ? path.slice(1) : path;
    const s = String(path || '').trim();
    if (s === 'stat_data') return '';
    return s.startsWith('stat_data.') ? s.slice('stat_data.'.length) : s;
  }
  function insertMissingDeep(target, src){
    if (!src || typeof src !== 'object') return target;
    Object.keys(src).forEach(function(k){
      if (!(k in target) || target[k] === undefined) {
        target[k] = cloneDeep(src[k]);
      } else if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        insertMissingDeep(target[k], src[k]);
      }
    });
    return target;
  }

  let LAST_SCOPED_REV = 0;
  const SCOPED_VARS = {
    global: cloneDeep(INITIAL_SCOPED_VARS.global || {}),
    preset: cloneDeep(INITIAL_SCOPED_VARS.preset || {}),
    character: cloneDeep(INITIAL_SCOPED_VARS.character || {}),
    chat: cloneDeep(INITIAL_SCOPED_VARS.chat || {}),
    script: Object.assign(Object.create(null), cloneDeep(INITIAL_SCOPED_VARS.script || {})),
  };
  function getScriptScopeBucket(scriptId){
    const key = String(scriptId || getScriptId() || '__default__');
    if (!Object.prototype.hasOwnProperty.call(SCOPED_VARS.script, key)) {
      SCOPED_VARS.script[key] = {};
    }
    return SCOPED_VARS.script[key];
  }
  function setScriptScopeBucket(scriptId, nextObj){
    const key = String(scriptId || getScriptId() || '__default__');
    SCOPED_VARS.script[key] = nextObj;
    return key;
  }
  function pushScopedVarUpdate(scope, data, scriptId){
    try {
      window.parent.postMessage({
        widgetId: WID,
        type: 'tavern:updateScopedVars',
        scope: scope,
        scriptId: scriptId,
        data: cloneDeep(data || {}),
      }, '*');
    } catch(e){}
    eventEmit('VARIABLES_UPDATED', STAT);
  }
  function resolveMessageIndex(messageId){
    if (messageId === undefined || messageId === null || messageId === '' || messageId === 'latest' || messageId === -1 || messageId === '-1') {
      return CHAT.length > 0 ? CHAT.length - 1 : -1;
    }
    const num = Number(messageId);
    if (Number.isNaN(num)) return CHAT.length > 0 ? CHAT.length - 1 : -1;
    if (num < 0) {
      const idx = CHAT.length + num;
      return idx >= 0 && idx < CHAT.length ? idx : -1;
    }
    return CHAT.findIndex(function(m){ return m.message_id === num; });
  }
  function isScopeOption(val){
    return Boolean(val && typeof val === 'object' && !Array.isArray(val) && typeof val.type === 'string');
  }
  function readScopeTarget(option){
    if (!isScopeOption(option) || option.type === 'message') {
      if (isScopeOption(option) && option.message_id !== undefined && option.message_id !== 'latest' && option.message_id !== -1 && option.message_id !== '-1') {
        const idx = resolveMessageIndex(option.message_id);
        if (idx >= 0 && CHAT[idx] && CHAT[idx].data && typeof CHAT[idx].data.stat_data === 'object') {
          return {
            kind: 'message',
            chatIdx: idx,
            isLive: CHAT[idx].message_id === LAST_MESSAGE_ID || CHAT[idx].message_id === CURRENT_ID,
            data: CHAT[idx].data.stat_data,
          };
        }
        return { kind: 'message', chatIdx: -1, isLive: false, data: {} };
      }
      const latestIdx = CHAT.length > 0 ? CHAT.length - 1 : -1;
      return { kind: 'message', chatIdx: latestIdx, isLive: true, data: STAT };
    }
    const t = option.type;
    if (t === 'script') {
      return { kind: 'script', scriptId: option.script_id, data: getScriptScopeBucket(option.script_id) };
    }
    if (t === 'chat' || t === 'global' || t === 'character' || t === 'preset') {
      return { kind: t, data: SCOPED_VARS[t] };
    }
    return { kind: 'chat', data: SCOPED_VARS.chat };
  }
  function writeScopeTarget(target, nextObj){
    const cleaned = cloneDeep(nextObj && typeof nextObj === 'object' ? nextObj : {});
    if (target.kind === 'message') {
      const unwrapped = (cleaned.stat_data && typeof cleaned.stat_data === 'object') ? cleaned.stat_data : cleaned;
      if (Object.prototype.hasOwnProperty.call(unwrapped, 'stat_data')) {
        delete unwrapped.stat_data;
      }
      if (target.chatIdx >= 0 && CHAT[target.chatIdx]) {
        if (!CHAT[target.chatIdx].data || typeof CHAT[target.chatIdx].data !== 'object') {
          CHAT[target.chatIdx].data = {};
        }
        CHAT[target.chatIdx].data.stat_data = cloneDeep(unwrapped);
      }
      if (target.isLive) {
        pushStatUpdate(unwrapped);
      }
      const snap = cloneDeep(unwrapped);
      return Object.assign({ stat_data: snap }, snap);
    }
    if (target.kind === 'script') {
      const resolvedKey = setScriptScopeBucket(target.scriptId, cleaned);
      pushScopedVarUpdate('script', cleaned, resolvedKey);
      return cloneDeep(cleaned);
    }
    SCOPED_VARS[target.kind] = cleaned;
    pushScopedVarUpdate(target.kind, cleaned, undefined);
    return cloneDeep(cleaned);
  }

  function getVariables(option){
    const target = readScopeTarget(option);
    const snap = cloneDeep(target.data || {});
    if (target.kind === 'message') {
      return Object.assign({ stat_data: snap }, snap);
    }
    return snap;
  }
  function getAllVariables(){
    const statSnap = cloneDeep(STAT);
    return Object.assign(
      {},
      cloneDeep(SCOPED_VARS.global),
      cloneDeep(SCOPED_VARS.preset),
      cloneDeep(SCOPED_VARS.character),
      cloneDeep(SCOPED_VARS.chat),
      statSnap,
      { stat_data: statSnap },
    );
  }
  function getVariable(path, defOrOption, maybeDef){
    const hasOpt = isScopeOption(defOrOption);
    const target = hasOpt ? readScopeTarget(defOrOption) : readScopeTarget(undefined);
    const def = hasOpt ? maybeDef : defOrOption;
    const norm = target.kind === 'message' ? normalizeVarPath(path) : (Array.isArray(path) ? path : String(path || '').trim());
    if (!norm || (Array.isArray(norm) && norm.length === 0)) return cloneDeep(target.data || {});
    return getByPath(target.data || {}, norm, def);
  }
  function pushStatUpdate(nextStat){
    const cleaned = cloneDeep(nextStat || {});
    if (cleaned && typeof cleaned === 'object' && Object.prototype.hasOwnProperty.call(cleaned, 'stat_data')) {
      delete cleaned.stat_data;
    }
    STAT = cleaned;
    if (CHAT.length > 0) {
      const latest = CHAT[CHAT.length - 1];
      if (latest && (!latest.data || typeof latest.data !== 'object')) latest.data = {};
      if (latest) latest.data.stat_data = cloneDeep(STAT);
    }
    LAST_PUSHED_STAT_JSON = JSON.stringify(STAT);
    try {
      window.parent.postMessage({ widgetId: WID, type: 'tavern:updateStat', statData: STAT }, '*');
    } catch(e){}
    eventEmit('VARIABLES_UPDATED', STAT);
    eventEmit(MVU_EVENTS.VARIABLE_UPDATE_ENDED, makeMvuSnapshot(STAT));
  }
  function replaceVariables(next, option){
    const target = readScopeTarget(option);
    return writeScopeTarget(target, next || {});
  }
  function insertVariables(patch, option){
    const target = readScopeTarget(option);
    const raw = (target.kind === 'message' && patch && typeof patch === 'object' && patch.stat_data && typeof patch.stat_data === 'object')
      ? patch.stat_data
      : (patch || {});
    const merged = insertMissingDeep(cloneDeep(target.data || {}), raw);
    return writeScopeTarget(target, merged);
  }
  function insertOrAssignVariables(patchOrPath, maybeValOrOption, maybeOption){
    if (typeof patchOrPath === 'string') {
      const target = readScopeTarget(maybeOption);
      const norm = target.kind === 'message' ? normalizeVarPath(patchOrPath) : patchOrPath.trim();
      const next = cloneDeep(target.data || {});
      if (!norm && maybeValOrOption && typeof maybeValOrOption === 'object') {
        return writeScopeTarget(target, maybeValOrOption);
      } else if (norm) {
        setByPath(next, norm, cloneDeep(maybeValOrOption));
        return writeScopeTarget(target, next);
      }
      return getVariables(maybeOption);
    }
    const target = readScopeTarget(maybeValOrOption);
    const raw = (target.kind === 'message' && patchOrPath && typeof patchOrPath === 'object' && patchOrPath.stat_data && typeof patchOrPath.stat_data === 'object')
      ? patchOrPath.stat_data
      : (patchOrPath || {});
    const merged = mergeDeep(cloneDeep(target.data || {}), raw);
    return writeScopeTarget(target, merged);
  }
  function deleteVariable(path, option){
    const target = readScopeTarget(option);
    const norm = target.kind === 'message' ? normalizeVarPath(path) : (Array.isArray(path) ? path : String(path || '').trim());
    if (!norm || (Array.isArray(norm) && norm.length === 0)) {
      return { variables: getVariables(option), delete_occurred: false };
    }
    const next = cloneDeep(target.data || {});
    const occurred = unsetByPath(next, norm);
    if (occurred) writeScopeTarget(target, next);
    return { variables: getVariables(option), delete_occurred: occurred };
  }
  function updateVariablesWith(updater, option){
    const target = readScopeTarget(option);
    const prevSnap = cloneDeep(target.data || {});
    const prevJson = JSON.stringify(prevSnap);
    if (target.kind !== 'message') {
      const draft = cloneDeep(prevSnap);
      try {
        const res = typeof updater === 'function' ? updater(draft) : draft;
        const nextObj = (res && typeof res === 'object') ? res : draft;
        return writeScopeTarget(target, nextObj);
      } catch(e){
        reportScriptError('updateVariablesWith', e);
        return getVariables(option);
      }
    }
    const draft = Object.assign({ stat_data: cloneDeep(prevSnap) }, cloneDeep(prevSnap));
    try {
      const res = typeof updater === 'function' ? updater(draft) : draft;
      const targetObj = (res && typeof res === 'object') ? res : draft;
      const topClone = cloneDeep(targetObj);
      const sd = (targetObj.stat_data && typeof targetObj.stat_data === 'object') ? cloneDeep(targetObj.stat_data) : null;
      delete topClone.stat_data;
      // Prefer explicit stat_data edits when stat_data changed; otherwise honor top-level edits on draft
      const sdChanged = sd !== null && JSON.stringify(sd) !== prevJson;
      const nextStat = sdChanged ? sd : topClone;
      return writeScopeTarget(target, nextStat);
    } catch(e){
      reportScriptError('updateVariablesWith', e);
      return getVariables(option);
    }
  }

  function getCurrentMessageId(){
    return CURRENT_ID;
  }
  function getLastMessageId(){
    return LAST_MESSAGE_ID;
  }
  function getChatMessages(range, option){
    let result;
    if (range === undefined || range === null || range === '') {
      result = CHAT.slice();
    } else {
      const raw = String(range).trim();
      if (raw === '-1' || raw === '{{lastMessageId}}') {
        result = CHAT.length > 0 ? [CHAT[CHAT.length - 1]] : [];
      } else if (raw === '{{currentMessageId}}') {
        const cur = CHAT.find(function(m){ return m.message_id === CURRENT_ID; });
        result = cur ? [cur] : (CHAT.length > 0 ? [CHAT[CHAT.length - 1]] : []);
      } else {
        const rangeMatch = raw.match(/^(-?\\d+)\\s*-\\s*(-?\\d+)$/);
        if (rangeMatch) {
          const start = Number(rangeMatch[1]);
          const end = Number(rangeMatch[2]);
          result = CHAT.filter(function(m){ return m.message_id >= start && m.message_id <= end; });
        } else {
          const num = Number(raw);
          if (!Number.isNaN(num)) {
            if (num < 0) {
              const idx = CHAT.length + num;
              result = idx >= 0 && idx < CHAT.length ? [CHAT[idx]] : [];
            } else {
              const found = CHAT.find(function(m){ return m.message_id === num; });
              result = found ? [found] : [];
            }
          } else {
            result = CHAT.slice();
          }
        }
      }
    }
    if (option && typeof option === 'object') {
      if (option.role && option.role !== 'all') {
        result = result.filter(function(m){ return m.role === option.role; });
      }
      if (option.hide_state === 'hidden') {
        result = result.filter(function(m){ return Boolean(m.is_hidden); });
      } else if (option.hide_state === 'unhidden') {
        result = result.filter(function(m){ return !m.is_hidden; });
      }
    }
    return result.map(function(m){
      const out = Object.assign({ extra: {} }, m);
      if (option && option.include_swipes && !Array.isArray(out.swipes)) {
        out.swipes = [out.message || ''];
        out.swipe_id = typeof out.swipe_id === 'number' ? out.swipe_id : 0;
      }
      return out;
    });
  }

  function setChatMessages(messages){
    if (Array.isArray(messages)) {
      for (let i = 0; i < messages.length; i++){
        const item = messages[i];
        if (!item || typeof item !== 'object') continue;
        if (item.message_id === 0 && typeof item.swipe_id === 'number') {
          try {
            window.parent.postMessage({ widgetId: WID, type: 'tavern:selectGreeting', index: item.swipe_id }, '*');
          } catch(e){}
        }
        if (item.data && typeof item.data === 'object' && item.data.stat_data && typeof item.data.stat_data === 'object') {
          replaceVariables(item.data.stat_data);
        }
      }
    }
    return Promise.resolve();
  }

  function substitudeMacros(text){
    const raw = String(text ?? '');
    const lastMsg = CHAT.length > 0 ? String(CHAT[CHAT.length - 1].message || '') : '';
    return raw.replace(/\\{\\{([^{}]+)\\}\\}/g, function(full, inner){
      const key = String(inner || '').trim();
      const lower = key.toLowerCase();
      if (lower === 'char') return CHAR;
      if (lower === 'user') return USER;
      if (lower === 'lastmessageid') return String(getLastMessageId());
      if (lower === 'currentmessageid') return String(CURRENT_ID);
      if (lower === 'lastmessage' || lower === 'lastcharmessage') return lastMsg;
      if (lower === 'newline') return '\\n';
      const getVarMatch = key.match(/^(?:getvar|getglobalvar|get_message_variable|get_chat_variable)::(.*)$/i);
      if (getVarMatch) {
        const val = getVariable(getVarMatch[1].trim(), '');
        if (val === undefined || val === null) return '';
        return typeof val === 'object' ? JSON.stringify(val) : String(val);
      }
      return full;
    });
  }
  const substituteMacros = substitudeMacros;

  function triggerSlash(cmd){
    const raw = String(cmd || '').trim();
    if (!raw) return Promise.resolve('');
    const parts = raw.split(/\\|\\|/).map(function(p){ return p.trim(); }).filter(Boolean);
    let lastResult = '';
    const forwarded = [];
    for (let i = 0; i < parts.length; i++){
      const part = parts[i];
      const setVarNamed = part.match(/^\\/setvar\\s+key=([^\\s]+)\\s+([\\s\\S]+)$/i);
      const setVarSimple = !setVarNamed && part.match(/^\\/setvar\\s+([^\\s=]+)\\s+([\\s\\S]+)$/i);
      if (setVarNamed || setVarSimple) {
        const m = setVarNamed || setVarSimple;
        const k = m[1].replace(/^["']|["']$/g, '');
        const vRaw = substitudeMacros(m[2].trim());
        const num = Number(vRaw);
        const val = (vRaw !== '' && !Number.isNaN(num) && /^-?\\d+(?:\\.\\d+)?$/.test(vRaw)) ? num : vRaw;
        insertOrAssignVariables(k, val);
        lastResult = String(val);
        continue;
      }
      const addVarMatch = part.match(/^\\/addvar\\s+(?:key=)?([^\\s]+)\\s+([\\s\\S]+)$/i);
      if (addVarMatch) {
        const k = addVarMatch[1].replace(/^["']|["']$/g, '');
        const delta = Number(substitudeMacros(addVarMatch[2].trim()));
        const prev = Number(getVariable(k, 0)) || 0;
        const nextVal = Number.isNaN(delta) ? prev : prev + delta;
        insertOrAssignVariables(k, nextVal);
        lastResult = String(nextVal);
        continue;
      }
      const getVarMatch = part.match(/^\\/getvar\\s+(?:key=)?([^\\s]+)$/i);
      if (getVarMatch) {
        const k = getVarMatch[1].replace(/^["']|["']$/g, '');
        const val = getVariable(k, '');
        lastResult = val == null ? '' : (typeof val === 'object' ? JSON.stringify(val) : String(val));
        continue;
      }
      const echoMatch = part.match(/^\\/echo\\s+([\\s\\S]+)$/i);
      if (echoMatch) {
        const msgText = substitudeMacros(echoMatch[1].trim());
        if (window.toastr && typeof window.toastr.info === 'function') window.toastr.info(msgText);
        lastResult = msgText;
        continue;
      }
      if (part.startsWith('/') && !/^\\/(?:send|sendas|setinput|swipes-go|trigger)\\b/i.test(part)) {
        console.warn('[TavernSlash] Unsupported slash command:', part);
      }
      forwarded.push(part);
    }
    if (forwarded.length > 0) {
      try {
        window.parent.postMessage({ widgetId: WID, type: 'tavern:slash', cmd: forwarded.join(' || ') }, '*');
      } catch(e){}
    }
    return Promise.resolve(lastResult);
  }
  function parseSandboxRegex(rawPattern){
    if (!rawPattern) return null;
    const trimmed = String(rawPattern).trim();
    if (!trimmed) return null;
    const m = trimmed.match(/^\\/([\\s\\S]+)\\/([gimsuyd]*)$/);
    try {
      return m ? new RegExp(m[1], m[2]) : new RegExp(trimmed, 'g');
    } catch {
      return null;
    }
  }
  const regex_placement = {
    MD_DISPLAY: 0,
    USER_INPUT: 1,
    AI_OUTPUT: 2,
    SLASH_COMMAND: 3,
    WORLD_INFO: 5,
    REASONING: 6,
  };
  function resolveRegexPlacement(placement){
    if (typeof placement === 'number' && !Number.isNaN(placement)) return placement;
    if (typeof placement === 'string') {
      const k = placement.trim().toUpperCase();
      if (Object.prototype.hasOwnProperty.call(regex_placement, k)) return regex_placement[k];
      const num = Number(k);
      if (!Number.isNaN(num)) return num;
    }
    return regex_placement.AI_OUTPUT;
  }
  function formatAsTavernRegexedString(str, placement, viewOrOption, maybeOption){
    let out = String(str ?? '');
    if (!out || !Array.isArray(REGEX_SCRIPTS) || REGEX_SCRIPTS.length === 0) return out;
    const targetPlacement = resolveRegexPlacement(placement);
    const option = (typeof viewOrOption === 'object' && viewOrOption !== null)
      ? viewOrOption
      : (typeof maybeOption === 'object' && maybeOption !== null ? maybeOption : {});
    const isPrompt = typeof viewOrOption === 'string'
      ? viewOrOption.trim().toLowerCase() === 'prompt'
      : Boolean(option.is_prompt);
    const depth = typeof option.depth === 'number' ? option.depth : 0;
    for (let i = 0; i < REGEX_SCRIPTS.length; i++){
      const sc = REGEX_SCRIPTS[i];
      if (!sc || sc.disabled || !sc.findRegex) continue;
      if (Array.isArray(sc.placement) && sc.placement.length > 0 && sc.placement.indexOf(targetPlacement) === -1) continue;
      if (!isPrompt && sc.promptOnly && !sc.markdownOnly) continue;
      if (isPrompt && sc.markdownOnly && !sc.promptOnly) continue;
      if (typeof sc.minDepth === 'number' && depth < sc.minDepth) continue;
      if (typeof sc.maxDepth === 'number' && depth > sc.maxDepth) continue;
      const re = parseSandboxRegex(sc.findRegex);
      if (!re) continue;
      const rawReplace = String(sc.replaceString ?? '');
      const trims = Array.isArray(sc.trimStrings) ? sc.trimStrings : [];
      try {
        out = out.replace(re, function(){
          const args = Array.prototype.slice.call(arguments);
          let matched = String(args[0] ?? '');
          for (let t = 0; t < trims.length; t++){
            if (trims[t]) matched = matched.split(trims[t]).join('');
          }
          let rep = rawReplace.split('{{match}}').join(matched);
          rep = rep.replace(/\\$(\\d+)/g, function(full, gIdx){
            const idx = Number(gIdx);
            if (idx === 0) return matched;
            const val = args[idx];
            return typeof val === 'string' ? val : '';
          });
          return substitudeMacros(rep);
        });
      } catch(e){
        reportScriptError('formatAsTavernRegexedString', e);
      }
    }
    return out;
  }

  function resolveWorldbookName(name){
    const target = String(name || '').trim();
    if (target) return target;
    if (CHAR_WORLDBOOK_NAME) return CHAR_WORLDBOOK_NAME;
    return WORLDBOOK_NAMES.length > 0 ? WORLDBOOK_NAMES[0] : '';
  }
  function normalizeWorldbookEntryInput(raw, fallbackUid){
    const obj = (raw && typeof raw === 'object') ? cloneDeep(raw) : {};
    const uid = obj.uid !== undefined && obj.uid !== null && String(obj.uid) !== '' ? obj.uid : String(fallbackUid);
    const name = typeof obj.name === 'string' ? obj.name : (typeof obj.comment === 'string' ? obj.comment : '');
    const comment = typeof obj.comment === 'string' ? obj.comment : name;
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : (typeof obj.disable === 'boolean' ? !obj.disable : true);
    const stratKeys = obj.strategy && Array.isArray(obj.strategy.keys) ? obj.strategy.keys : null;
    const keys = Array.isArray(obj.keys) ? obj.keys.map(String) : (stratKeys ? stratKeys.map(String) : []);
    const stratSec = obj.strategy && obj.strategy.keys_secondary && Array.isArray(obj.strategy.keys_secondary.keys) ? obj.strategy.keys_secondary.keys : null;
    const secondaryKeys = Array.isArray(obj.secondary_keys) ? obj.secondary_keys.map(String) : (stratSec ? stratSec.map(String) : []);
    const constant = typeof obj.constant === 'boolean' ? obj.constant : (obj.strategy && obj.strategy.type === 'constant');
    return Object.assign({}, obj, {
      uid: uid,
      name: name,
      comment: comment,
      enabled: enabled,
      disable: !enabled,
      content: typeof obj.content === 'string' ? obj.content : '',
      keys: keys,
      secondary_keys: secondaryKeys,
      constant: Boolean(constant),
      selective: obj.selective !== undefined ? Boolean(obj.selective) : !constant,
      order: typeof obj.order === 'number' ? obj.order : 100,
      strategy: Object.assign({ type: constant ? 'constant' : 'selective', keys: keys, keys_secondary: { logic: 'and_any', keys: secondaryKeys } }, obj.strategy || {}),
    });
  }
  function getWorldbookNames(){
    return WORLDBOOK_NAMES.slice();
  }
  function getCharWorldbookNames(){
    const primary = CHAR_WORLDBOOK_NAME || null;
    const additional = WORLDBOOK_NAMES.filter(function(n){ return n !== primary; });
    return { primary: primary, additional: additional };
  }
  function getCharLorebooks(){
    return getCharWorldbookNames();
  }
  function getLorebookSettings(){
    return {
      selected_global_lorebooks: WORLDBOOK_NAMES.slice(),
      scan_depth: 4,
      context_percentage: 25,
      budget_cap: 0,
      min_activations: 0,
      max_depth: 0,
      max_recursion_steps: 2,
      insertion_strategy: 'character_first',
      include_names: true,
      recursive: true,
      case_sensitive: false,
      match_whole_words: false,
      use_group_scoring: false,
      overflow_alert: false,
    };
  }
  function getTavernHelperVersion(){
    return '4.12.2';
  }
  function getTavernVersion(){
    return '1.12.14';
  }
  function getWorldbook(name){
    const target = resolveWorldbookName(name);
    if (!target) return Promise.reject(new Error('Worldbook name is empty'));
    if (WORLDBOOK_CACHE.has(target)) {
      return Promise.resolve(cloneDeep(WORLDBOOK_CACHE.get(target)));
    }
    if (!window.parent || window.parent === window) {
      return Promise.reject(new Error('Worldbook host bridge unavailable: ' + target));
    }
    return new Promise(function(resolve, reject){
      const reqId = 'wb-' + (++wbReqSeq) + '-' + Date.now();
      const timer = setTimeout(function(){
        PENDING_WB_REQS.delete(reqId);
        reject(new Error('Timed out loading worldbook: ' + target));
      }, 12000);
      PENDING_WB_REQS.set(reqId, {
        bookName: target,
        resolve: function(entries, found){
          clearTimeout(timer);
          if (found && Array.isArray(entries)) {
            WORLDBOOK_CACHE.set(target, cloneDeep(entries));
            resolve(cloneDeep(entries));
          } else {
            reject(new Error('Worldbook not found: ' + target));
          }
        },
      });
      try {
        window.parent.postMessage({
          widgetId: WID,
          type: 'tavern:worldbookGet',
          requestId: reqId,
          bookName: target,
        }, '*');
      } catch(e){
        clearTimeout(timer);
        PENDING_WB_REQS.delete(reqId);
        reject(e);
      }
    });
  }
  function replaceWorldbook(name, entries, options){
    const target = resolveWorldbookName(name);
    if (!target) return Promise.reject(new Error('Worldbook name is required'));
    if (!Array.isArray(entries)) {
      return Promise.reject(new Error('replaceWorldbook requires an array of entries'));
    }
    if (!WORLDBOOK_CACHE.has(target)) {
      return Promise.reject(new Error('Worldbook must be loaded via getWorldbook() before replacing: ' + target));
    }
    const prevEntries = WORLDBOOK_CACHE.get(target);
    const allowEmpty = Boolean(options && options.allowEmpty === true);
    if (entries.length === 0 && Array.isArray(prevEntries) && prevEntries.length > 0 && !allowEmpty) {
      return Promise.reject(new Error('Refusing to empty non-empty worldbook "' + target + '" without { allowEmpty: true }'));
    }
    const normalized = entries.map(function(e, idx){
      return normalizeWorldbookEntryInput(e, 'wb-' + Date.now() + '-' + idx);
    });
    WORLDBOOK_CACHE.set(target, cloneDeep(normalized));
    try {
      window.parent.postMessage({
        widgetId: WID,
        type: 'tavern:worldbookReplace',
        bookName: target,
        entries: normalized,
        allowEmpty: allowEmpty,
      }, '*');
    } catch(e){}
    return Promise.resolve(cloneDeep(normalized));
  }
  async function updateWorldbookWith(name, updater){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    if (typeof updater !== 'function') return current;
    const next = await updater(current);
    const finalEntries = Array.isArray(next) ? next : current;
    return replaceWorldbook(target, finalEntries);
  }
  async function createWorldbookEntries(name, newEntries){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    const added = (Array.isArray(newEntries) ? newEntries : []).map(function(e, idx){
      return normalizeWorldbookEntryInput(e, 'wb-' + Date.now() + '-' + idx + '-' + Math.random().toString(36).slice(2, 6));
    });
    const next = current.concat(added);
    const saved = await replaceWorldbook(target, next);
    return { worldbook: saved, new_entries: cloneDeep(added) };
  }
  async function deleteWorldbookEntries(name, predicateOrUids){
    const target = resolveWorldbookName(name);
    const current = await getWorldbook(target);
    const isFn = typeof predicateOrUids === 'function';
    const uidSet = !isFn && Array.isArray(predicateOrUids) ? new Set(predicateOrUids.map(String)) : null;
    const kept = [];
    const deleted = [];
    for (let i = 0; i < current.length; i++){
      const entry = current[i];
      const shouldDelete = isFn ? Boolean(predicateOrUids(entry)) : (uidSet ? uidSet.has(String(entry.uid)) : false);
      if (shouldDelete) deleted.push(entry);
      else kept.push(entry);
    }
    const saved = await replaceWorldbook(target, kept, { allowEmpty: deleted.length > 0 });
    return { worldbook: saved, deleted_entries: cloneDeep(deleted) };
  }

  function getScriptId(){ return WID; }
  function getScriptName(){ return String(window.__TAVERN_CURRENT_SCRIPT__ || 'tavern-helper'); }
  function getIframeName(){ return WID; }
  function getCurrentCharacterName(){ return CHAR; }
  function getCharData(){
    return {
      name: CHAR,
      description: CHAR_DATA.description || '',
      personality: CHAR_DATA.personality || '',
      scenario: CHAR_DATA.scenario || '',
      first_mes: CHAR_DATA.first_mes || '',
      tags: Array.isArray(CHAR_DATA.tags) ? CHAR_DATA.tags.slice() : [],
      data: {
        name: CHAR,
        description: CHAR_DATA.description || '',
        personality: CHAR_DATA.personality || '',
        scenario: CHAR_DATA.scenario || '',
        first_mes: CHAR_DATA.first_mes || '',
        tags: Array.isArray(CHAR_DATA.tags) ? CHAR_DATA.tags.slice() : [],
        extensions: cloneDeep(EXT),
      },
    };
  }

  const TavernHelper = {
    getVariables,
    getAllVariables,
    getVariable,
    replaceVariables,
    insertVariables,
    insertOrAssignVariables,
    deleteVariable,
    updateVariablesWith,
    getChatMessages,
    setChatMessages,
    getCurrentMessageId,
    getLastMessageId,
    triggerSlash,
    substitudeMacros,
    substituteMacros,
    eventOn,
    eventOnce,
    eventEmit,
    eventMakeLast,
    eventMakeFirst,
    eventRemoveListener,
    eventClearEvent,
    eventClearAll,
    formatAsTavernRegexedString,
    getWorldbookNames,
    getCharWorldbookNames,
    getCharLorebooks,
    getLorebookSettings,
    getTavernHelperVersion,
    getTavernVersion,
    getWorldbook,
    replaceWorldbook,
    updateWorldbookWith,
    createWorldbookEntries,
    deleteWorldbookEntries,
    getLorebookEntries: getWorldbook,
    setLorebookEntries: replaceWorldbook,
    createLorebookEntries: createWorldbookEntries,
    deleteLorebookEntries: deleteWorldbookEntries,
    registerVariableSchema: registerVariableSchemaUiOnly,
    getScriptId,
    getScriptName,
    getIframeName,
    getCurrentCharacterName,
    getCharData,
  };
  // ST exposes chat-level variables through chatMetadata.variables. Cards read/write this as a
  // shared persistent store (insertOrAssignVariables with type 'chat' on the write path).
  // Merge the isolated chat scope ON TOP of the message/stat_data view so:
  //   - keys written via type:'chat' are readable here (the path real cards use)
  //   - legacy scripts still reading .stat_data / top-level MVU keys keep working
  function buildChatMetadataSnapshot(){
    return { variables: Object.assign({}, getVariables(), cloneDeep(SCOPED_VARS.chat)) };
  }
  const SillyTavern = {
    name1: USER,
    name2: CHAR,
    characterId: 0,
    groupId: null,
    chatId: 'default',
    onlineStatus: 'connected',
    isSendPress: false,
    getCurrentChatId: function(){ return 'default'; },
    get characters(){ return [getCharData()]; },
    get chat(){ return CHAT; },
    get chatMetadata(){ return buildChatMetadataSnapshot(); },
    getContext: function(){
      return {
        name1: USER,
        name2: CHAR,
        characterId: 0,
        groupId: null,
        chatId: 'default',
        onlineStatus: 'connected',
        isSendPress: false,
        getCurrentChatId: function(){ return 'default'; },
        characters: [getCharData()],
        chat: CHAT,
        chatMetadata: buildChatMetadataSnapshot(),
      };
    },
  };

  const REGISTERED_SCHEMAS = [];
  function runRegisteredSchemas(inputStat, emitUpdateIfChanged){
    if (REGISTERED_SCHEMAS.length === 0 || !inputStat || typeof inputStat !== 'object') return inputStat;
    let current = cloneDeep(inputStat);
    const beforeJson = JSON.stringify(current);
    for (let i = 0; i < REGISTERED_SCHEMAS.length; i++){
      const schema = REGISTERED_SCHEMAS[i];
      if (!schema || typeof schema.safeParse !== 'function') continue;
      try {
        const res = schema.safeParse(current);
        if (res && res.success && res.data && typeof res.data === 'object') {
          current = res.data;
        }
      } catch(e){
        console.error('[MVU Zod schema]', e);
      }
    }
    const afterJson = JSON.stringify(current);
    if (afterJson !== beforeJson) {
      STAT = cloneDeep(current);
      if (emitUpdateIfChanged) {
        try {
          window.parent.postMessage({ widgetId: WID, type: 'tavern:updateStat', statData: STAT }, '*');
        } catch(e){}
      }
    }
    return current;
  }

  const MVU_EVENTS = {
    BEFORE_MESSAGE_UPDATE: 'mag_before_message_update',
    COMMAND_PARSED: 'mag_command_parsed',
    VARIABLE_INITIALIZED: 'mag_variable_initiailized',
    VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
    SINGLE_VARIABLE_UPDATED: 'mag_single_variable_updated',
    VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
    MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
    MESSAGE_SENT: 'MESSAGE_SENT',
  };

  function makeMvuSnapshot(statObj){
    const s = cloneDeep(statObj || {});
    return {
      stat_data: s,
      display_data: cloneDeep(s),
      delta_data: {},
      initialized_lorebooks: {},
    };
  }

  function emitMvuEvent(evtName, detailObj){
    const extra = Array.prototype.slice.call(arguments, 1);
    eventEmit.apply(null, [evtName].concat(extra));
    try {
      if (typeof document !== 'undefined' && typeof CustomEvent !== 'undefined') {
        document.dispatchEvent(new CustomEvent(evtName, { detail: detailObj }));
      }
    } catch(e){}
  }

  let mvuInitEmitted = false;
  function registerMvuSchema(schemaOrFactory){
    let schema = schemaOrFactory;
    if (typeof schemaOrFactory === 'function') {
      try { schema = schemaOrFactory(); } catch(e){ console.error('[MVU Zod schema factory]', e); return false; }
    }
    if (!schema || typeof schema.safeParse !== 'function') return false;
    REGISTERED_SCHEMAS.push(schema);
    try {
      window.parent.postMessage({ widgetId: WID, type: 'tavern:schemaRegistered', count: REGISTERED_SCHEMAS.length }, '*');
    } catch(e){}
    if (STAT && Object.keys(STAT).length > 0) {
      runRegisteredSchemas(STAT, true);
      if (!mvuInitEmitted) {
        mvuInitEmitted = true;
        emitMvuEvent(MVU_EVENTS.VARIABLE_INITIALIZED, makeMvuSnapshot(STAT), CURRENT_ID);
      }
    }
    return true;
  }

  // SillyTavern's registerVariableSchema(schema, {type}) only feeds the variable-manager
  // panel's JSON editor; it never takes part in runtime variable updates. Forwarding it to
  // registerMvuSchema used to push a { stat_data: ... }-shaped schema into REGISTERED_SCHEMAS,
  // where a successful safeParse would replace STAT with a zod-stripped clone. Keep it an
  // explicit no-op instead (registerMvuSchema remains the only runtime schema entry point).
  function registerVariableSchemaUiOnly(schema, option){
    try {
      console.debug('[TavernInAGY] registerVariableSchema is UI-only in SillyTavern; ignored at runtime.',
        option && typeof option === 'object' && option.type ? '(type=' + option.type + ')' : '');
    } catch(e){}
    return true;
  }

  const Mvu = {
    events: MVU_EVENTS,
    registerMvuSchema: registerMvuSchema,
    getMvuData: function(){
      return makeMvuSnapshot(STAT);
    },
    replaceMvuData: function(next){
      const prevSnap = makeMvuSnapshot(STAT);
      const unwrapped = (next && typeof next === 'object' && next.stat_data && typeof next.stat_data === 'object') ? next.stat_data : next;
      const derived = runRegisteredSchemas(unwrapped || {}, false);
      pushStatUpdate(derived);
      const nextSnap = makeMvuSnapshot(STAT);
      emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_ENDED, nextSnap, prevSnap);
      return nextSnap;
    },
    setMvuVariable: function(mvuData, path, value){
      const target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      if (target && typeof target === 'object') setByPath(target, path, value);
      return mvuData;
    },
    getRecordFromMvuData: function(mvuData, path){
      const target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      return getByPath(target, path);
    },
  };

  function waitGlobalInitialized(name){
    if (name && window[name] !== undefined) return Promise.resolve(window[name]);
    return Promise.resolve(true);
  }

  function errorCatched(fn){
    if (typeof fn !== 'function') return fn;
    return function(){
      try {
        const res = fn.apply(this, arguments);
        if (res && typeof res.catch === 'function') {
          return res.catch(function(err){ console.error('[Sandbox errorCatched]', err); });
        }
        return res;
      } catch (err) {
        console.error('[Sandbox errorCatched]', err);
      }
    };
  }

  // Lightweight jQuery-compatible shim for SillyTavern status bars & cards
  function createJQueryShim(){
    function toEls(sel, root){
      if (!sel) return [];
      if (sel._isJq) return sel._els.slice();
      if (sel instanceof Element || sel === window || sel === document) return [sel];
      if (Array.isArray(sel) || sel instanceof NodeList || sel instanceof HTMLCollection) return Array.from(sel);
      if (typeof sel === 'string') {
        const s = sel.trim();
        if (s.startsWith('<')) {
          const tpl = document.createElement('template');
          tpl.innerHTML = s;
          return Array.from(tpl.content.children);
        }
        try { return Array.from((root || document).querySelectorAll(s)); } catch { return []; }
      }
      return [];
    }
    function camelToKebab(k){ return String(k).replace(/[A-Z]/g, function(m){ return '-' + m.toLowerCase(); }); }
    function wrap(els){
      const arr = Array.isArray(els) ? els.filter(Boolean) : [];
      const obj = {
        _isJq: true,
        _els: arr,
        length: arr.length,
        get: function(i){ return i === undefined ? arr.slice() : arr[i < 0 ? arr.length + i : i]; },
        eq: function(i){ const idx = i < 0 ? arr.length + i : i; return wrap(arr[idx] ? [arr[idx]] : []); },
        first: function(){ return wrap(arr.length ? [arr[0]] : []); },
        last: function(){ return wrap(arr.length ? [arr[arr.length - 1]] : []); },
        each: function(fn){ for (let i = 0; i < arr.length; i++){ if (fn.call(arr[i], i, arr[i]) === false) break; } return obj; },
        map: function(fn){ return wrap(arr.map(function(el, i){ return fn.call(el, i, el); }).filter(function(x){ return x !== null && x !== undefined; })); },
        find: function(sel){
          const out = [];
          for (const el of arr) { if (el && el.querySelectorAll) out.push(...Array.from(el.querySelectorAll(sel))); }
          return wrap(Array.from(new Set(out)));
        },
        children: function(sel){
          const out = [];
          for (const el of arr) {
            for (const c of Array.from((el && el.children) || [])) {
              if (!sel || (c.matches && c.matches(sel))) out.push(c);
            }
          }
          return wrap(out);
        },
        parent: function(sel){
          const out = [];
          for (const el of arr) {
            const p = el && el.parentElement;
            if (p && (!sel || (p.matches && p.matches(sel)))) out.push(p);
          }
          return wrap(Array.from(new Set(out)));
        },
        closest: function(sel){
          const out = [];
          for (const el of arr) {
            const c = el && el.closest ? el.closest(sel) : null;
            if (c) out.push(c);
          }
          return wrap(Array.from(new Set(out)));
        },
        siblings: function(sel){
          const out = [];
          for (const el of arr) {
            const p = el && el.parentElement;
            if (!p) continue;
            for (const c of Array.from(p.children)) {
              if (c !== el && (!sel || (c.matches && c.matches(sel)))) out.push(c);
            }
          }
          return wrap(Array.from(new Set(out)));
        },
        text: function(val){
          if (val === undefined) return arr.map(function(el){ return el.textContent || ''; }).join('');
          for (const el of arr) el.textContent = String(val);
          return obj;
        },
        html: function(val){
          if (val === undefined) return arr[0] ? arr[0].innerHTML : '';
          for (const el of arr) el.innerHTML = String(val);
          return obj;
        },
        val: function(val){
          if (val === undefined) return arr[0] ? arr[0].value : undefined;
          for (const el of arr) el.value = val;
          return obj;
        },
        attr: function(name, val){
          if (typeof name === 'object' && name) {
            for (const [k, v] of Object.entries(name)) obj.attr(k, v);
            return obj;
          }
          if (val === undefined) return arr[0] && arr[0].getAttribute ? arr[0].getAttribute(name) : undefined;
          for (const el of arr) { if (el.setAttribute) el.setAttribute(name, String(val)); }
          return obj;
        },
        removeAttr: function(name){ for (const el of arr){ if (el.removeAttribute) el.removeAttribute(name); } return obj; },
        prop: function(name, val){
          if (val === undefined) return arr[0] ? arr[0][name] : undefined;
          for (const el of arr) el[name] = val;
          return obj;
        },
        data: function(key, val){
          if (key === undefined) return arr[0] && arr[0].dataset ? Object.assign({}, arr[0].dataset) : {};
          const attrName = 'data-' + camelToKebab(key);
          if (val === undefined) {
            const el = arr[0];
            if (!el) return undefined;
            if (el._jqData && key in el._jqData) return el._jqData[key];
            const raw = el.getAttribute ? el.getAttribute(attrName) : null;
            if (raw === null) return undefined;
            if (raw === 'true') return true;
            if (raw === 'false') return false;
            if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
            return raw;
          }
          for (const el of arr) {
            if (!el._jqData) el._jqData = {};
            el._jqData[key] = val;
            if (typeof val !== 'object' && el.setAttribute) el.setAttribute(attrName, String(val));
          }
          return obj;
        },
        css: function(prop, val){
          if (typeof prop === 'object' && prop) {
            for (const [k, v] of Object.entries(prop)) obj.css(k, v);
            return obj;
          }
          if (val === undefined) return arr[0] ? window.getComputedStyle(arr[0]).getPropertyValue(camelToKebab(prop)) : '';
          for (const el of arr) { if (el.style) el.style[prop] = String(val); }
          return obj;
        },
        addClass: function(cls){
          const parts = String(cls || '').trim().split(/\s+/).filter(Boolean);
          for (const el of arr) { if (el.classList) parts.forEach(function(c){ el.classList.add(c); }); }
          return obj;
        },
        removeClass: function(cls){
          const parts = String(cls || '').trim().split(/\s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.classList) continue;
            if (parts.length === 0) el.className = '';
            else parts.forEach(function(c){ el.classList.remove(c); });
          }
          return obj;
        },
        toggleClass: function(cls, force){
          const parts = String(cls || '').trim().split(/\s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.classList) continue;
            parts.forEach(function(c){ force === undefined ? el.classList.toggle(c) : el.classList.toggle(c, Boolean(force)); });
          }
          return obj;
        },
        hasClass: function(cls){ return arr.some(function(el){ return el.classList && el.classList.contains(cls); }); },
        on: function(evts, selOrFn, maybeFn){
          const delegate = typeof selOrFn === 'string' ? selOrFn : null;
          const handler = delegate ? maybeFn : selOrFn;
          if (typeof handler !== 'function') return obj;
          const names = String(evts || '').trim().split(/\s+/).filter(Boolean);
          for (const el of arr) {
            if (!el.addEventListener) continue;
            if (!el._jqListeners) el._jqListeners = [];
            for (const rawName of names) {
              const evtName = rawName.split('.')[0];
              const listener = delegate
                ? function(e){
                    const matched = e.target && e.target.closest ? e.target.closest(delegate) : null;
                    if (matched && el.contains(matched)) handler.call(matched, e);
                  }
                : function(e){ handler.call(el, e); };
              el.addEventListener(evtName, listener);
              el._jqListeners.push({ rawName, evtName, handler, listener });
            }
          }
          return obj;
        },
        off: function(evts, handler){
          const names = evts ? String(evts).trim().split(/\s+/).filter(Boolean) : null;
          for (const el of arr) {
            if (!el._jqListeners) continue;
            el._jqListeners = el._jqListeners.filter(function(item){
              const nameMatch = !names || names.some(function(n){ return n === item.rawName || n === item.evtName; });
              const fnMatch = !handler || item.handler === handler;
              if (nameMatch && fnMatch) {
                el.removeEventListener(item.evtName, item.listener);
                return false;
              }
              return true;
            });
          }
          return obj;
        },
        one: function(evts, fn){
          if (typeof fn !== 'function') return obj;
          const wrapped = function(e){ obj.off(evts, wrapped); return fn.call(this, e); };
          return obj.on(evts, wrapped);
        },
        click: function(fn){ return typeof fn === 'function' ? obj.on('click', fn) : obj.trigger('click'); },
        trigger: function(evtName){
          for (const el of arr) { if (el.dispatchEvent) el.dispatchEvent(new Event(evtName, { bubbles: true })); }
          return obj;
        },
        empty: function(){ for (const el of arr) el.innerHTML = ''; return obj; },
        append: function(content){
          for (const el of arr) {
            if (typeof content === 'string') el.insertAdjacentHTML('beforeend', content);
            else for (const child of toEls(content)) el.appendChild(child);
          }
          return obj;
        },
        prepend: function(content){
          for (const el of arr) {
            if (typeof content === 'string') el.insertAdjacentHTML('afterbegin', content);
            else for (const child of toEls(content).reverse()) el.insertBefore(child, el.firstChild);
          }
          return obj;
        },
        remove: function(){ for (const el of arr){ if (el.parentNode) el.parentNode.removeChild(el); } return obj; },
        show: function(){ for (const el of arr){ if (el.style) el.style.display = ''; } return obj; },
        hide: function(){ for (const el of arr){ if (el.style) el.style.display = 'none'; } return obj; },
        toggle: function(force){
          for (const el of arr) {
            if (!el.style) continue;
            const hidden = force !== undefined ? !force : window.getComputedStyle(el).display === 'none';
            el.style.display = hidden ? '' : 'none';
          }
          return obj;
        },
        is: function(sel){ return arr.some(function(el){ return el.matches && el.matches(sel); }); },
      };
      for (let i = 0; i < arr.length; i++) obj[i] = arr[i];
      return obj;
    }
    function jQ(sel, ctx){
      if (typeof sel === 'function') {
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', function(){ sel(jQ); }, { once: true });
        } else {
          sel(jQ);
        }
        return wrap([document]);
      }
      return wrap(toEls(sel, ctx));
    }
    jQ.fn = {};
    jQ.extend = Object.assign;
    return jQ;
  }

  const jQueryShim = typeof window.jQuery === 'function' ? window.jQuery : createJQueryShim();

  // Safe in-memory localStorage fallback inside opaque-origin sandbox="allow-scripts" iframes
  try {
    window.localStorage.getItem('__tavern_ls_probe__');
  } catch {
    const memStore = new Map();
    const fakeStorage = {
      getItem: function(k){ return memStore.has(String(k)) ? memStore.get(String(k)) : null; },
      setItem: function(k, v){ memStore.set(String(k), String(v)); },
      removeItem: function(k){ memStore.delete(String(k)); },
      clear: function(){ memStore.clear(); },
      key: function(i){ return Array.from(memStore.keys())[i] ?? null; },
      get length(){ return memStore.size; },
    };
    try { Object.defineProperty(window, 'localStorage', { value: fakeStorage, configurable: true }); } catch {}
  }

  const tavern_events = {
    MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
    MESSAGE_SENT: 'MESSAGE_SENT',
    MESSAGE_SWIPED: 'MESSAGE_SWIPED',
    MESSAGE_EDITED: 'MESSAGE_EDITED',
    MESSAGE_DELETED: 'MESSAGE_DELETED',
    USER_MESSAGE_RENDERED: 'USER_MESSAGE_RENDERED',
    CHARACTER_MESSAGE_RENDERED: 'CHARACTER_MESSAGE_RENDERED',
    CHAT_CHANGED: 'CHAT_CHANGED',
    GENERATION_STARTED: 'GENERATION_STARTED',
    GENERATION_ENDED: 'GENERATION_ENDED',
    GENERATION_STOPPED: 'GENERATION_STOPPED',
  };
  const iframe_events = {
    MESSAGE_IFRAME_RENDER_STARTED: 'MESSAGE_IFRAME_RENDER_STARTED',
    MESSAGE_IFRAME_RENDER_ENDED: 'MESSAGE_IFRAME_RENDER_ENDED',
    GENERATION_STARTED: 'GENERATION_STARTED',
    GENERATION_ENDED: 'GENERATION_ENDED',
    STREAM_TOKEN_RECEIVED_FULLY: 'STREAM_TOKEN_RECEIVED_FULLY',
    STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'STREAM_TOKEN_RECEIVED_INCREMENTALLY',
  };
  TavernHelper.tavern_events = tavern_events;
  TavernHelper.iframe_events = iframe_events;

  window.triggerSlash = triggerSlash;
  window.getVariables = getVariables;
  window.getAllVariables = getAllVariables;
  window.getVariable = getVariable;
  window.replaceVariables = replaceVariables;
  window.insertVariables = insertVariables;
  window.insertOrAssignVariables = insertOrAssignVariables;
  window.deleteVariable = deleteVariable;
  window.updateVariablesWith = updateVariablesWith;
  window.getChatMessages = getChatMessages;
  window.setChatMessages = setChatMessages;
  window.getCurrentMessageId = getCurrentMessageId;
  window.getLastMessageId = getLastMessageId;
  window.substitudeMacros = substitudeMacros;
  window.substituteMacros = substituteMacros;
  window.eventOn = eventOn;
  window.eventOnce = eventOnce;
  window.eventEmit = eventEmit;
  window.eventMakeLast = eventMakeLast;
  window.eventMakeFirst = eventMakeFirst;
  window.eventRemoveListener = eventRemoveListener;
  window.eventClearEvent = eventClearEvent;
  window.eventClearAll = eventClearAll;
  window.getWorldbookNames = getWorldbookNames;
  window.getCharWorldbookNames = getCharWorldbookNames;
  window.getCharLorebooks = getCharLorebooks;
  window.getLorebookSettings = getLorebookSettings;
  window.getTavernHelperVersion = getTavernHelperVersion;
  window.getTavernVersion = getTavernVersion;
  window.getWorldbook = getWorldbook;
  window.replaceWorldbook = replaceWorldbook;
  window.updateWorldbookWith = updateWorldbookWith;
  window.createWorldbookEntries = createWorldbookEntries;
  window.deleteWorldbookEntries = deleteWorldbookEntries;
  window.getLorebookEntries = getWorldbook;
  window.setLorebookEntries = replaceWorldbook;
  window.createLorebookEntries = createWorldbookEntries;
  window.deleteLorebookEntries = deleteWorldbookEntries;
  window.getScriptId = getScriptId;
  window.getScriptName = getScriptName;
  window.getIframeName = getIframeName;
  window.getCurrentCharacterName = getCurrentCharacterName;
  window.getCharData = getCharData;
  window.TavernHelper = TavernHelper;
  window.SillyTavern = SillyTavern;
  window.Mvu = Mvu;
  window.registerMvuSchema = registerMvuSchema;
  window.registerVariableSchema = registerVariableSchemaUiOnly;
  window.waitGlobalInitialized = waitGlobalInitialized;
  window.errorCatched = errorCatched;
  window.tavern_events = tavern_events;
  window.iframe_events = iframe_events;
  window.regex_placement = regex_placement;
  TavernHelper.regex_placement = regex_placement;
  window.jQuery = jQueryShim;
  window.$ = jQueryShim;

  window.addEventListener('message', function(evt){
    const msg = evt && evt.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'tavern:worldbookResponse' && typeof msg.requestId === 'string') {
      const pending = PENDING_WB_REQS.get(msg.requestId);
      if (pending) {
        PENDING_WB_REQS.delete(msg.requestId);
        pending.resolve(Array.isArray(msg.entries) ? msg.entries : [], Boolean(msg.found));
      }
      return;
    }
    if (msg.type === 'tavern:worldbookSync') {
      if (Array.isArray(msg.worldbookNames)) {
        WORLDBOOK_NAMES = msg.worldbookNames.slice();
      }
      if (Array.isArray(msg.worldbooks)) {
        WORLDBOOKS = cloneDeep(msg.worldbooks);
        for (let i = 0; i < WORLDBOOKS.length; i++) {
          const b = WORLDBOOKS[i];
          if (b && b.name) WORLDBOOK_CACHE.set(b.name, cloneDeep(b.entries || []));
        }
      } else if (typeof msg.bookName === 'string' && Array.isArray(msg.entries)) {
        WORLDBOOK_CACHE.set(msg.bookName, cloneDeep(msg.entries));
      }
      return;
    }
    if (msg.type === 'tavern:chatChanged') {
      eventEmit(tavern_events.CHAT_CHANGED, msg.chatId || 'default');
      return;
    }
    if (msg.type === 'tavern:scopedVarsSync') {
      if (typeof msg.rev === 'number') {
        if (msg.rev <= LAST_SCOPED_REV) return;
        LAST_SCOPED_REV = msg.rev;
      }
      const isSelfOrigin = typeof msg.originWidgetId === 'string' && msg.originWidgetId === WID;
      if (msg.scopedVariables && typeof msg.scopedVariables === 'object') {
        if (msg.scopedVariables.global && typeof msg.scopedVariables.global === 'object') SCOPED_VARS.global = cloneDeep(msg.scopedVariables.global);
        if (msg.scopedVariables.preset && typeof msg.scopedVariables.preset === 'object') SCOPED_VARS.preset = cloneDeep(msg.scopedVariables.preset);
        if (msg.scopedVariables.character && typeof msg.scopedVariables.character === 'object') SCOPED_VARS.character = cloneDeep(msg.scopedVariables.character);
        if (msg.scopedVariables.chat && typeof msg.scopedVariables.chat === 'object') SCOPED_VARS.chat = cloneDeep(msg.scopedVariables.chat);
        if (msg.scopedVariables.script && typeof msg.scopedVariables.script === 'object') {
          SCOPED_VARS.script = Object.assign(Object.create(null), cloneDeep(msg.scopedVariables.script));
        }
        if (!isSelfOrigin) eventEmit('VARIABLES_UPDATED', STAT);
      } else if (typeof msg.scope === 'string' && msg.data && typeof msg.data === 'object') {
        if (msg.scope === 'script') {
          const key = String(msg.scriptId || '__default__');
          SCOPED_VARS.script[key] = cloneDeep(msg.data);
        } else if (msg.scope === 'chat' || msg.scope === 'global' || msg.scope === 'character' || msg.scope === 'preset') {
          SCOPED_VARS[msg.scope] = cloneDeep(msg.data);
        }
        if (!isSelfOrigin) eventEmit('VARIABLES_UPDATED', STAT);
      }
      return;
    }
    if (msg.type === 'tavern:statSync' && msg.statData && typeof msg.statData === 'object') {
      // P1-1: Sync latest turn into mutable CHAT & LAST_MESSAGE_ID before firing turn events
      const prevLastId = LAST_MESSAGE_ID;
      if (msg.latestTurn && typeof msg.latestTurn === 'object' && typeof msg.latestTurn.index === 'number') {
        const lt = msg.latestTurn;
        const turnObj = {
          message_id: lt.index,
          name: CHAR,
          role: 'assistant',
          is_user: false,
          is_hidden: false,
          message: typeof lt.narrative === 'string' ? lt.narrative : '',
          data: { stat_data: cloneDeep(msg.statData) },
          extra: {},
        };
        const existingIdx = CHAT.findIndex(function(m){ return m.message_id === lt.index; });
        if (existingIdx >= 0) CHAT[existingIdx] = turnObj;
        else {
          CHAT.push(turnObj);
          CHAT.sort(function(a, b){ return a.message_id - b.message_id; });
        }
        if (lt.index > LAST_MESSAGE_ID) LAST_MESSAGE_ID = lt.index;
      } else if (typeof msg.lastMessageId === 'number' && msg.lastMessageId > LAST_MESSAGE_ID) {
        LAST_MESSAGE_ID = msg.lastMessageId;
      }

      const incomingLastId = typeof msg.lastMessageId === 'number' ? msg.lastMessageId : LAST_MESSAGE_ID;
      const isNewTurn = Boolean(msg.turnCountChanged) && incomingLastId > prevLastId;

      // P1-2: Skip duplicate variable events when incoming statData matches current state or local echo
      const curStatJson = JSON.stringify(STAT);
      const incomingStatJson = JSON.stringify(msg.statData);
      const isLocalEcho = incomingStatJson === LAST_PUSHED_STAT_JSON;
      if (isLocalEcho) LAST_PUSHED_STAT_JSON = '';
      const statChanged = incomingStatJson !== curStatJson && !isLocalEcho;

      if (statChanged) {
        const prevSnap = makeMvuSnapshot(STAT);
        STAT = cloneDeep(msg.statData);
        const incomingSnap = makeMvuSnapshot(STAT);
        if (!mvuInitEmitted && Object.keys(STAT).length > 0) {
          mvuInitEmitted = true;
          runRegisteredSchemas(STAT, true);
          emitMvuEvent(MVU_EVENTS.VARIABLE_INITIALIZED, makeMvuSnapshot(STAT), CURRENT_ID);
        } else {
          const latestMsgText =
            (msg.latestTurn && typeof msg.latestTurn.narrative === 'string' ? msg.latestTurn.narrative : '') ||
            (CHAT.length > 0 ? String(CHAT[CHAT.length - 1].message || '') : '');
          emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_STARTED, prevSnap);
          emitMvuEvent(MVU_EVENTS.BEFORE_MESSAGE_UPDATE, latestMsgText);
          runRegisteredSchemas(STAT, true);
          const finalSnap = makeMvuSnapshot(STAT);
          emitMvuEvent(MVU_EVENTS.VARIABLE_UPDATE_ENDED, finalSnap, prevSnap);
        }
        eventEmit('VARIABLES_UPDATED', STAT);
      }

      if (isNewTurn) {
        eventEmit(tavern_events.MESSAGE_RECEIVED, incomingLastId);
        eventEmit(tavern_events.GENERATION_ENDED, incomingLastId);
        eventEmit(tavern_events.CHARACTER_MESSAGE_RENDERED, incomingLastId);
      }
      if (statChanged || isNewTurn) postH();
    }
  });

  let lastSentH = -1;
  function measureContentHeight(){
    const body = document.body;
    if (!body) return 0;
    const cs = window.getComputedStyle(body);
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const vh = window.innerHeight || 0;
    let maxBottom = 0;
    let hasViewportElement = false;
    for (let i = 0; i < body.children.length; i++){
      const el = body.children[i];
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
      const ecs = window.getComputedStyle(el);
      // Skip fixed overlays so they never cause viewport-height growth feedback loops
      if (ecs.position === 'fixed') {
        hasViewportElement = true;
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        // Avoid feedback loop when an element stretches to 100vh of the iframe viewport
        if (vh > 0 && Math.abs(rect.height - vh) <= 2 && /100vh|100dvh/i.test(el.getAttribute('style') || '')) {
          hasViewportElement = true;
          continue;
        }
        const mb = parseFloat(ecs.marginBottom) || 0;
        maxBottom = Math.max(maxBottom, rect.bottom + scrollY + mb);
      }
    }
    if (maxBottom > 0) return Math.ceil(maxBottom + padBottom);
    const fallback = Math.ceil(body.offsetHeight || 0);
    // Full-viewport (position: fixed or 100vh) frontends have no flow height; return a
    // constant non-viewport-dependent height so they remain visible without causing feedback loops.
    if (hasViewportElement && fallback < 120) return 520;
    return fallback;
  }
  function postH(){
    try {
      const h = measureContentHeight();
      if (h > 0 && h !== lastSentH) {
        lastSentH = h;
        window.parent.postMessage({ widgetId: WID, type: 'tavern:resize', height: h }, '*');
      }
    } catch(e){}
  }
  let measurementPending = false;
  function schedulePostH(){
    if (measurementPending) return;
    measurementPending = true;
    const measure = () => { measurementPending = false; postH(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);
    else setTimeout(measure, 0);
  }
  window.addEventListener('load', schedulePostH);
  window.addEventListener('resize', schedulePostH);
  document.addEventListener('load', schedulePostH, true);
  document.addEventListener('click', schedulePostH, true);
  document.addEventListener('transitionend', schedulePostH, true);
  document.addEventListener('animationend', schedulePostH, true);
  window.addEventListener('DOMContentLoaded', function(){
    if (document.body) {
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePostH) : null;
      let observing = false;
      function updateSizeObserver(){
        if (!ro) return;
        // Nested card frames can set their own height inside a ResizeObserver. Observing
        // their ancestors in the same delivery makes Chromium defer those notifications.
        // Their height/style mutations already reach our outer MutationObserver.
        const enabled = !document.body.querySelector('iframe');
        if (enabled === observing) return;
        observing = enabled;
        if (!enabled) { ro.disconnect(); return; }
        ro.observe(document.body);
        for (let i = 0; i < document.body.children.length; i++){
          const el = document.body.children[i];
          if (el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE') ro.observe(el);
        }
      }
      updateSizeObserver();
      if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(records => {
          if (records.some(record => record.type === 'childList')) updateSizeObserver();
          schedulePostH();
        }).observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'height', 'width', 'open', 'hidden', 'aria-expanded'],
        });
      }
      document.fonts?.addEventListener('loadingdone', schedulePostH);
    }
    schedulePostH();
  });
})();
</script>`;

  const baseStyle = `<meta name="referrer" content="no-referrer" /><style>
html,body{margin:0;padding:4px;height:auto!important;min-height:0!important;background:transparent;color:#e5d9c3;font-family:"Noto Serif SC","Source Han Serif SC",system-ui,sans-serif;box-sizing:border-box;}
*,*::before,*::after{box-sizing:inherit;}
</style>`;

  if (/<head\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head\b[^>]*>/i, (m) => `${m}${baseStyle}${bridgeScript}`);
  }
  if (/<html\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html\b[^>]*>/i, (m) => `${m}<head><meta charset="utf-8" />${baseStyle}${bridgeScript}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${baseStyle}${bridgeScript}</head><body>${rawHtml}</body></html>`;
}
