import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  getQuickJS,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import type { CharacterCard, Lorebook, Preset } from './types.js';

export interface EjsTemplateContext {
  statData: Record<string, unknown>;
  vars: Record<string, string>;
  /** Structured non-string scoped variables (chat/character/preset/global) for getvar(..., { scope }) */
  scopedVariables?: {
    chat?: Record<string, unknown>;
    character?: Record<string, unknown>;
    preset?: Record<string, unknown>;
    global?: Record<string, unknown>;
  };
  /** Optional extra data bindings passed via EjsTemplate.evalTemplate(code, context) */
  extraContext?: Record<string, unknown>;
  card?: CharacterCard | null;
  lorebooks?: Lorebook[];
  userName?: string;
  lastMessageId?: number;
}

export interface EjsRenderDetailedResult {
  ok: boolean;
  output: string;
  error?: string;
}

const UNSAFE_VAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EJS_TIMEOUT_MS = 800;
const EJS_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
const EJS_MAX_STACK_BYTES = 512 * 1024;
const EJS_VM_MAX_REUSE = 50;

let cachedQuickJS: QuickJSWASMModule | null = null;
let cachedBootstrapScript: string | null = null;
let initPromise: Promise<void> | null = null;

interface PooledSandboxVm {
  runtime: QuickJSRuntime;
  context: QuickJSContext;
  uses: number;
}

let pooledVm: PooledSandboxVm | null = null;
const EJS_MAX_QUARANTINED_RUNTIMES = 4;
const quarantinedRuntimes: QuickJSRuntime[] = [];
let warnedNotInitialized = false;

export function hasEjsTemplate(text?: string | null): boolean {
  return typeof text === 'string' && text.includes('<%');
}

export function hasEjsInAssets(
  card?: CharacterCard | null,
  preset?: Preset | null,
  lorebooks?: Lorebook[],
  extraTexts?: ReadonlyArray<string | null | undefined>,
): boolean {
  if (card) {
    if (
      hasEjsTemplate(card.description) ||
      hasEjsTemplate(card.personality) ||
      hasEjsTemplate(card.scenario) ||
      hasEjsTemplate(card.messageExample) ||
      hasEjsTemplate(card.systemPrompt) ||
      hasEjsTemplate(card.postHistoryInstructions) ||
      hasEjsTemplate(card.firstMessage)
    ) {
      return true;
    }
    for (const alt of card.alternateGreetings ?? []) {
      if (hasEjsTemplate(alt)) return true;
    }
    for (const entry of card.embeddedLorebook?.entries ?? []) {
      if (hasEjsTemplate(entry.content)) return true;
    }
  }
  if (preset) {
    for (const prompt of preset.prompts ?? []) {
      if (hasEjsTemplate(prompt.content)) return true;
    }
  }
  for (const book of lorebooks ?? []) {
    for (const entry of book.entries ?? []) {
      if (hasEjsTemplate(entry.content)) return true;
    }
  }
  for (const extra of extraTexts ?? []) {
    if (hasEjsTemplate(extra)) return true;
  }
  return false;
}

export function isEjsSandboxReady(): boolean {
  return cachedQuickJS !== null && cachedBootstrapScript !== null;
}

function resolveVendorFilePaths(): { lodashPath: string; ejsPath: string } {
  const require = createRequire(import.meta.url);
  const lodashPath = require.resolve('lodash/lodash.min.js');
  const ejsEntry = require.resolve('ejs');
  const candidates = [
    path.resolve(path.dirname(ejsEntry), '../../ejs.min.js'),
    path.resolve(path.dirname(ejsEntry), '../ejs.min.js'),
    path.resolve(path.dirname(ejsEntry), 'ejs.min.js'),
  ];
  const ejsPath = candidates.find((p) => fs.existsSync(p));
  if (!ejsPath) {
    throw new Error(`Could not locate ejs.min.js near ${ejsEntry}`);
  }
  return { lodashPath, ejsPath };
}

declare const __TAVERN_INLINE_VENDOR__: { lodash: string; ejs: string } | undefined;

function loadVendorScripts(): { lodashSrc: string; ejsSrc: string } {
  if (typeof __TAVERN_INLINE_VENDOR__ !== 'undefined' && __TAVERN_INLINE_VENDOR__) {
    return {
      lodashSrc: __TAVERN_INLINE_VENDOR__.lodash,
      ejsSrc: __TAVERN_INLINE_VENDOR__.ejs,
    };
  }
  const paths = resolveVendorFilePaths();
  return {
    lodashSrc: fs.readFileSync(paths.lodashPath, 'utf8'),
    ejsSrc: fs.readFileSync(paths.ejsPath, 'utf8'),
  };
}

function buildSandboxBootstrapScript(lodashSrc: string, ejsSrc: string): string {
  return `
var window = globalThis;
var self = globalThis;
${lodashSrc}
;
${ejsSrc}
;
(function () {
  var UNSAFE_KEYS = { '__proto__': true, 'constructor': true, 'prototype': true };
  var RESERVED_VIEW_KEYS = { 'stat_data': true, 'display_data': true, 'delta_data': true };

  function isArrayIndexSegment(seg) {
    return /^\\d+$/.test(seg);
  }

  function parseLodashPath(pathStr) {
    if (!pathStr) return [];
    var parts = [];
    var i = 0;
    var buf = '';
    function flush() {
      if (buf.length > 0) {
        parts.push(buf);
        buf = '';
      }
    }
    while (i < pathStr.length) {
      var ch = pathStr[i];
      if (ch === '.') {
        flush();
        i += 1;
        continue;
      }
      if (ch === '[') {
        flush();
        var close = pathStr.indexOf(']', i + 1);
        if (close === -1) {
          buf += pathStr.slice(i);
          break;
        }
        var inner = pathStr.slice(i + 1, close).trim();
        if (
          inner.length >= 2 &&
          ((inner[0] === "'" && inner[inner.length - 1] === "'") ||
            (inner[0] === '"' && inner[inner.length - 1] === '"'))
        ) {
          inner = inner.slice(1, -1).replace(/\\\\(['"\\\\])/g, '$1');
        }
        if (inner.length > 0) parts.push(inner);
        i = close + 1;
        continue;
      }
      buf += ch;
      i += 1;
    }
    flush();
    return parts;
  }

  function getByDotPath(obj, dotPath) {
    if (!dotPath) return obj;
    var parts = parseLodashPath(dotPath);
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (UNSAFE_KEYS[part]) return undefined;
      if (cur === null || cur === undefined || typeof cur !== 'object') {
        return undefined;
      }
      if (Array.isArray(cur) && isArrayIndexSegment(part)) {
        cur = cur[Number(part)];
      } else if (Object.prototype.hasOwnProperty.call(cur, part)) {
        cur = cur[part];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  function setByDotPath(obj, dotPath, value) {
    var parts = parseLodashPath(dotPath);
    if (parts.length === 0) return obj;
    for (var k = 0; k < parts.length; k++) {
      if (UNSAFE_KEYS[parts[k]]) return obj;
    }
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var seg = parts[i];
      var nextSeg = parts[i + 1];
      if (Array.isArray(cur) && isArrayIndexSegment(seg)) {
        var idx = Number(seg);
        if (!cur[idx] || typeof cur[idx] !== 'object') {
          cur[idx] = isArrayIndexSegment(nextSeg) ? [] : {};
        }
        cur = cur[idx];
      } else if (cur && typeof cur === 'object') {
        if (
          !Object.prototype.hasOwnProperty.call(cur, seg) ||
          cur[seg] === null ||
          cur[seg] === undefined ||
          typeof cur[seg] !== 'object'
        ) {
          cur[seg] = isArrayIndexSegment(nextSeg) ? [] : {};
        }
        cur = cur[seg];
      } else {
        return obj;
      }
    }
    var last = parts[parts.length - 1];
    if (Array.isArray(cur) && isArrayIndexSegment(last)) {
      cur[Number(last)] = value;
    } else if (cur && typeof cur === 'object') {
      cur[last] = value;
    }
    return obj;
  }

  globalThis.__tavernEjsState = null;

  globalThis.__tavernCheckEjsSyntax = function (payloadJson) {
    var payload = JSON.parse(payloadJson);
    var tpl = typeof payload.template === 'string' ? payload.template : '';
    var maxLines = typeof payload.maxLines === 'number' && payload.maxLines > 0 ? Math.floor(payload.maxLines) : 4;
    try {
      globalThis.ejs.compile(tpl, { outputFunctionName: 'print', async: true });
      return '';
    } catch (err) {
      var msg = err && err.message ? String(err.message) : String(err);
      var lines = msg.split(/\\r?\\n/).slice(0, maxLines);
      return lines.join('\\n');
    }
  };

  globalThis.__tavernStartRenderEjs = function (payloadJson) {
    globalThis.__tavernEjsState = { done: false, ok: false, payload: '', error: '' };
    var payload = JSON.parse(payloadJson);
    var statData = payload.statData && typeof payload.statData === 'object' ? payload.statData : {};
    var vars = payload.vars && typeof payload.vars === 'object' ? payload.vars : {};
    var scoped = payload.scoped && typeof payload.scoped === 'object' ? payload.scoped : {};
    var chatVars = scoped.chat && typeof scoped.chat === 'object' ? scoped.chat : {};
    var charVars = scoped.character && typeof scoped.character === 'object' ? scoped.character : {};
    var presetVars = scoped.preset && typeof scoped.preset === 'object' ? scoped.preset : {};
    var globalVars = scoped.global && typeof scoped.global === 'object' ? scoped.global : {};
    var wiMap = payload.wiMap && typeof payload.wiMap === 'object' ? payload.wiMap : {};
    var wiByBook = payload.wiByBook && typeof payload.wiByBook === 'object' ? payload.wiByBook : {};
    var primaryBookName = typeof payload.primaryBookName === 'string' ? payload.primaryBookName : '';
    var charObj = payload.charObj && typeof payload.charObj === 'object' ? payload.charObj : {
      name: '',
      description: '',
      personality: '',
      scenario: '',
    };

    var variables = {};
    var copySafe = function (src) {
      var ks = Object.keys(src);
      for (var k = 0; k < ks.length; k++) {
        var key = ks[k];
        if (!UNSAFE_KEYS[key] && !RESERVED_VIEW_KEYS[key]) {
          variables[key] = src[key];
        }
      }
    };
    copySafe(globalVars);
    copySafe(presetVars);
    copySafe(charVars);
    copySafe(chatVars);
    var varKeys = Object.keys(vars);
    for (var i = 0; i < varKeys.length; i++) {
      var vk = varKeys[i];
      if (!UNSAFE_KEYS[vk]) {
        variables[vk] = vars[vk];
      }
    }
    variables.stat_data = statData;
    variables.display_data = statData;
    variables.delta_data = {};

    function readFromBuckets(pathStr, scopeHint) {
      var buckets;
      if (scopeHint === 'global') {
        buckets = [globalVars];
      } else if (scopeHint === 'character') {
        buckets = [charVars, chatVars];
      } else if (scopeHint === 'preset') {
        buckets = [presetVars];
      } else if (scopeHint === 'local' || scopeHint === 'chat') {
        buckets = [chatVars, charVars, vars, globalVars];
      } else {
        buckets = [chatVars, vars, charVars, presetVars, globalVars];
      }
      for (var b = 0; b < buckets.length; b++) {
        var bucket = buckets[b];
        if (!bucket || typeof bucket !== 'object') continue;
        if (Object.prototype.hasOwnProperty.call(bucket, pathStr)) {
          return bucket[pathStr];
        }
        var nested = getByDotPath(bucket, pathStr);
        if (nested !== undefined) return nested;
      }
      return undefined;
    }

    function getvar(key, opts) {
      var trimmed = String(key || '').trim();
      var fallback = opts && typeof opts === 'object' ? opts.defaults : undefined;
      var scopeHint = opts && typeof opts === 'object' && typeof opts.scope === 'string' ? opts.scope.toLowerCase() : '';
      if (!trimmed || UNSAFE_KEYS[trimmed]) return fallback;

      if (trimmed === 'stat_data' || trimmed === 'display_data') {
        return statData;
      }
      if (trimmed === 'delta_data') {
        return {};
      }
      if (trimmed.indexOf('stat_data.') === 0) {
        var subVal = getByDotPath(statData, trimmed.slice(10));
        return subVal !== undefined ? subVal : fallback;
      }
      if (trimmed.indexOf('display_data.') === 0) {
        var dispVal = getByDotPath(statData, trimmed.slice(13));
        return dispVal !== undefined ? dispVal : fallback;
      }
      var fromBucket = readFromBuckets(trimmed, scopeHint);
      if (fromBucket !== undefined) return fromBucket;
      var direct = getByDotPath(statData, trimmed);
      if (direct !== undefined) return direct;
      return fallback;
    }

    function setvar(key, value, opts) {
      var trimmed = String(key || '').trim();
      if (!trimmed || UNSAFE_KEYS[trimmed]) return;
      if (trimmed === 'stat_data' && value && typeof value === 'object' && !Array.isArray(value)) {
        var entries = Object.keys(value);
        for (var j = 0; j < entries.length; j++) {
          var ek = entries[j];
          if (!UNSAFE_KEYS[ek]) {
            statData[ek] = value[ek];
          }
        }
        return;
      }
      if (trimmed.indexOf('stat_data.') === 0) {
        setByDotPath(statData, trimmed.slice(10), value);
        return;
      }
      var scopeHint = opts && typeof opts === 'object' && typeof opts.scope === 'string' ? opts.scope.toLowerCase() : '';
      if (scopeHint === 'global') {
        setByDotPath(globalVars, trimmed, value);
      } else if (value !== null && typeof value === 'object') {
        setByDotPath(chatVars, trimmed, value);
      } else {
        var strVal = String(value === null || value === undefined ? '' : value);
        vars[trimmed] = strVal;
        if (!RESERVED_VIEW_KEYS[trimmed]) {
          variables[trimmed] = strVal;
        }
      }
    }

    function hasvar(key, opts) {
      return getvar(key, opts) !== undefined;
    }

    function delvar(key) {
      var trimmed = String(key || '').trim();
      if (!trimmed || UNSAFE_KEYS[trimmed]) return;
      delete vars[trimmed];
      delete chatVars[trimmed];
      if (!RESERVED_VIEW_KEYS[trimmed]) delete variables[trimmed];
    }

    function addvar(key, delta, opts) {
      var cur = Number(getvar(key, opts));
      var inc = Number(delta);
      var next = (Number.isFinite(cur) ? cur : 0) + (Number.isFinite(inc) ? inc : 0);
      setvar(key, next, opts);
      return next;
    }

    function incvar(key, opts) { return addvar(key, 1, opts); }
    function decvar(key, opts) { return addvar(key, -1, opts); }
    function getglobalvar(key, opts) {
      var o = Object.assign({}, opts && typeof opts === 'object' ? opts : {}, { scope: 'global' });
      return getvar(key, o);
    }
    function setglobalvar(key, value) { return setvar(key, value, { scope: 'global' }); }
    function getmessagevar(key, opts) {
      var o = Object.assign({}, opts && typeof opts === 'object' ? opts : {}, { scope: 'local' });
      return getvar(key, o);
    }
    function setmessagevar(key, value) { return setvar(key, value, { scope: 'local' }); }
    function getchatbook() { return primaryBookName; }

    var getwiDepth = 0;
    var renderScope = null;
    function lookupWiRaw(bookArg, titleArg) {
      var bookNeedle = String(bookArg || '').trim().toLowerCase();
      var titleNeedle = String(titleArg || '').trim().toLowerCase();
      if (!titleNeedle) return '';
      if (bookNeedle && Object.prototype.hasOwnProperty.call(wiByBook, bookNeedle)) {
        var bMap = wiByBook[bookNeedle];
        if (bMap && Object.prototype.hasOwnProperty.call(bMap, titleNeedle)) {
          return bMap[titleNeedle];
        }
      }
      return Object.prototype.hasOwnProperty.call(wiMap, titleNeedle) ? wiMap[titleNeedle] : '';
    }

    function mergeExtraData(baseScope, extraObj) {
      if (!extraObj || typeof extraObj !== 'object') return baseScope;
      var merged = Object.assign({}, baseScope);
      var ks = Object.keys(extraObj);
      for (var k = 0; k < ks.length; k++) {
        var key = ks[k];
        if (!UNSAFE_KEYS[key] && key !== 'raw') {
          merged[key] = extraObj[key];
        }
      }
      return merged;
    }

    function renderSubTemplate(raw, extraObj) {
      var cleanedSub = String(raw || '').replace(/^\\s*@@preprocessing\\s*\\r?\\n?/i, '');
      if (cleanedSub.indexOf('<%') === -1 || getwiDepth >= 8 || !renderScope) {
        return cleanedSub;
      }
      var subScope = mergeExtraData(renderScope, extraObj);
      var usesAwait = /\\bawait\\b/.test(cleanedSub);
      getwiDepth += 1;
      if (usesAwait) {
        try {
          return Promise.resolve(
            globalThis.ejs.render(cleanedSub, subScope, { outputFunctionName: 'print', async: true })
          ).then(
            function (sub) {
              getwiDepth -= 1;
              return sub === null || sub === undefined ? '' : String(sub);
            },
            function () {
              getwiDepth -= 1;
              return raw;
            }
          );
        } catch (e) {
          getwiDepth -= 1;
          return raw;
        }
      }
      try {
        var sub = globalThis.ejs.render(cleanedSub, subScope, { outputFunctionName: 'print' });
        return sub === null || sub === undefined ? '' : String(sub);
      } catch (e) {
        return raw;
      } finally {
        getwiDepth -= 1;
      }
    }

    function getwi(arg1, arg2, arg3) {
      var raw = '';
      var opts = null;
      if (arguments.length >= 2 && (typeof arg2 === 'string' || typeof arg2 === 'number')) {
        raw = lookupWiRaw(arg1, arg2);
        if (arg3 && typeof arg3 === 'object') opts = arg3;
      } else {
        raw = lookupWiRaw('', arg1);
        if (arg2 && typeof arg2 === 'object') opts = arg2;
      }
      if (!raw) return '';
      if (opts && opts.raw === true) return raw;
      if (raw.indexOf('<%') !== -1 && getwiDepth < 8 && renderScope) {
        return renderSubTemplate(raw, opts);
      }
      return raw;
    }

    function evalTemplateInline(code, extraObj) {
      return Promise.resolve(renderSubTemplate(String(code === null || code === undefined ? '' : code), extraObj));
    }

    function getchar() {
      return {
        name: charObj.name || '',
        description: charObj.description || '',
        personality: charObj.personality || '',
        scenario: charObj.scenario || '',
      };
    }

    renderScope = {
      getvar: getvar,
      setvar: setvar,
      hasvar: hasvar,
      delvar: delvar,
      addvar: addvar,
      incvar: incvar,
      decvar: decvar,
      getglobalvar: getglobalvar,
      setglobalvar: setglobalvar,
      getmessagevar: getmessagevar,
      setmessagevar: setmessagevar,
      getchatbook: getchatbook,
      getwi: getwi,
      getWorldInfo: getwi,
      evalTemplate: evalTemplateInline,
      getchar: getchar,
      variables: variables,
      stat_data: statData,
      display_data: statData,
      delta_data: {},
      user: payload.user,
      char: payload.char,
      is_group: false,
      lastMessageId: typeof payload.lastMessageId === 'number' ? payload.lastMessageId : 0,
      _: globalThis._,
    };
    renderScope.define = function (name, fn) {
      var key = String(name || '').trim();
      if (key && !UNSAFE_KEYS[key] && typeof fn === 'function') {
        renderScope[key] = fn;
      }
      return fn;
    };

    var extraContext = payload.extraContext && typeof payload.extraContext === 'object' ? payload.extraContext : null;
    if (extraContext) {
      var extraKeys = Object.keys(extraContext);
      for (var ek = 0; ek < extraKeys.length; ek++) {
        var eKey = extraKeys[ek];
        if (!UNSAFE_KEYS[eKey] && !Object.prototype.hasOwnProperty.call(renderScope, eKey)) {
          renderScope[eKey] = extraContext[eKey];
        } else if (eKey === 'variables' && extraContext.variables && typeof extraContext.variables === 'object') {
          copySafe(extraContext.variables);
        }
      }
    }

    try {
      var renderedOrPromise = globalThis.ejs.render(
        payload.template,
        renderScope,
        {
          outputFunctionName: 'print',
          async: true,
        }
      );
      Promise.resolve(renderedOrPromise).then(
        function (rendered) {
          globalThis.__tavernEjsState = {
            done: true,
            ok: true,
            payload: JSON.stringify({
              output: rendered === null || rendered === undefined ? '' : String(rendered),
              statData: statData,
              vars: vars,
            }),
            error: '',
          };
        },
        function (err) {
          globalThis.__tavernEjsState = {
            done: true,
            ok: false,
            payload: '',
            error: err && err.message ? String(err.message) : String(err),
          };
        }
      );
    } catch (err) {
      globalThis.__tavernEjsState = {
        done: true,
        ok: false,
        payload: '',
        error: err && err.message ? String(err.message) : String(err),
      };
    }
  };
})();
`;
}

function quarantineInterruptedRuntime(runtime: QuickJSRuntime): void {
  quarantinedRuntimes.push(runtime);
  while (quarantinedRuntimes.length > EJS_MAX_QUARANTINED_RUNTIMES) {
    quarantinedRuntimes.shift();
  }
}

export function disposeEjsSandbox(interrupted = false): void {
  if (!pooledVm) return;
  const vm = pooledVm;
  pooledVm = null;
  try {
    vm.runtime.removeInterruptHandler();
  } catch {
    // ignore
  }
  if (interrupted) {
    // When execution was aborted by deadline interrupt or stack overflow, QuickJS stack
    // unwinding can leave unreachable GC entries on rt->gc_obj_list; calling JS_FreeRuntime
    // in that state triggers a C assert/WASM abort that poisons the Emscripten module.
    // Dispose the JSContext to reclaim global heap objects and quarantine the empty runtime shell.
    try {
      vm.runtime.setMaxStackSize(0);
      vm.runtime.setMemoryLimit(-1);
    } catch {
      // ignore
    }
    try {
      vm.context.dispose();
    } catch {
      // ignore cleanup errors
    }
    quarantineInterruptedRuntime(vm.runtime);
    return;
  }
  try {
    const clearRes = vm.context.evalCode('delete globalThis.__tavernPayload;', 'ejs-dispose-cleanup.js');
    if (clearRes.error) clearRes.error.dispose();
    else clearRes.value.dispose();
  } catch {
    // ignore
  }
  try {
    while (vm.runtime.hasPendingJob()) {
      const pending = vm.runtime.executePendingJobs();
      if (pending.error) {
        pending.error.dispose();
        break;
      }
    }
  } catch {
    // ignore
  }
  try {
    vm.runtime.setMaxStackSize(0);
    vm.runtime.setMemoryLimit(-1);
  } catch {
    // ignore
  }
  try {
    vm.context.dispose();
  } catch {
    // ignore cleanup errors
  }
  try {
    vm.runtime.dispose();
  } catch {
    // ignore cleanup errors
  }
}

function getOrCreateSandboxVm(): PooledSandboxVm {
  if (pooledVm && pooledVm.uses < EJS_VM_MAX_REUSE) {
    return pooledVm;
  }
  disposeEjsSandbox(false);
  if (!cachedQuickJS || !cachedBootstrapScript) {
    throw new Error('EJS sandbox not initialized');
  }
  const runtime = cachedQuickJS.newRuntime();
  runtime.setMemoryLimit(EJS_MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(EJS_MAX_STACK_BYTES);
  const context = runtime.newContext();
  const bootResult = context.evalCode(cachedBootstrapScript, 'ejs-sandbox-bootstrap.js');
  if (bootResult.error) {
    const errText = context.dump(bootResult.error);
    bootResult.error.dispose();
    try {
      context.dispose();
    } catch {
      // ignore
    }
    quarantineInterruptedRuntime(runtime);
    throw new Error(`Failed to bootstrap EJS sandbox: ${String(errText)}`);
  }
  bootResult.value.dispose();
  pooledVm = { runtime, context, uses: 0 };
  return pooledVm;
}

/**
 * Asynchronously initializes the QuickJS WASM sandbox for EJS rendering.
 * Idempotent and concurrency-safe. Call before synchronous `renderEjsTemplate()`
 * whenever a card/preset/lorebook may contain `<%` templates.
 */
export async function initEjsSandbox(): Promise<void> {
  if (isEjsSandboxReady()) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const [qjs, scripts] = await Promise.all([
      getQuickJS(),
      Promise.resolve().then(() => loadVendorScripts()),
    ]);
    cachedBootstrapScript = buildSandboxBootstrapScript(scripts.lodashSrc, scripts.ejsSrc);
    cachedQuickJS = qjs;
  })();
  try {
    await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function sanitizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeJsonValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_VAR_KEYS.has(k)) continue;
      out[k] = sanitizeJsonValue(v);
    }
    return out;
  }
  return value;
}

function syncRecordInPlace(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(source, key)) {
      delete target[key];
    }
  }
  for (const [k, v] of Object.entries(source)) {
    if (UNSAFE_VAR_KEYS.has(k)) continue;
    target[k] = sanitizeJsonValue(v);
  }
}

function buildLorebookLookup(lorebooks?: Lorebook[]): {
  wiMap: Record<string, string>;
  wiByBook: Record<string, Record<string, string>>;
} {
  const wiMap: Record<string, string> = {};
  const wiByBook: Record<string, Record<string, string>> = {};
  for (const book of lorebooks ?? []) {
    const bookKey = (book.name || '').trim().toLowerCase();
    const bookMap = bookKey && !UNSAFE_VAR_KEYS.has(bookKey)
      ? (wiByBook[bookKey] ?? (wiByBook[bookKey] = {}))
      : null;
    for (const entry of book.entries) {
      const commentNeedle = (entry.comment || '').trim().toLowerCase();
      const uidNeedle = String(entry.uid ?? '').trim().toLowerCase();
      if (commentNeedle && !UNSAFE_VAR_KEYS.has(commentNeedle)) {
        if (!Object.hasOwn(wiMap, commentNeedle)) wiMap[commentNeedle] = entry.content;
        if (bookMap && !Object.hasOwn(bookMap, commentNeedle)) bookMap[commentNeedle] = entry.content;
      }
      if (uidNeedle && !UNSAFE_VAR_KEYS.has(uidNeedle)) {
        if (!Object.hasOwn(wiMap, uidNeedle)) wiMap[uidNeedle] = entry.content;
        if (bookMap && !Object.hasOwn(bookMap, uidNeedle)) bookMap[uidNeedle] = entry.content;
      }
    }
  }
  return { wiMap, wiByBook };
}

/**
 * Static syntax validation for EJS templates inside the isolated QuickJS WASM sandbox.
 * Compiles the template without executing it; returns '' when valid or an error snippet.
 */
export function checkEjsSyntax(template: string, maxLines = 4): string {
  if (!template || !template.includes('<%')) {
    return '';
  }
  const cleaned = template.replace(/^\s*@@preprocessing\s*\r?\n?/i, '');
  if (!isEjsSandboxReady()) {
    return '';
  }
  let vm: PooledSandboxVm;
  try {
    vm = getOrCreateSandboxVm();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const payloadJson = JSON.stringify({
    template: cleaned,
    maxLines: Number.isFinite(maxLines) && maxLines > 0 ? Math.min(20, Math.floor(maxLines)) : 4,
  });
  vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + EJS_TIMEOUT_MS));
  let payloadHandle: ReturnType<QuickJSContext['newString']> | null = null;
  let evalResult: ReturnType<QuickJSContext['evalCode']> | null = null;
  let interrupted = false;
  try {
    payloadHandle = vm.context.newString(payloadJson);
    vm.context.setProp(vm.context.global, '__tavernPayload', payloadHandle);
    payloadHandle.dispose();
    payloadHandle = null;

    evalResult = vm.context.evalCode(
      'globalThis.__tavernCheckEjsSyntax(globalThis.__tavernPayload)',
      'ejs-syntax-check.js',
    );
    if (evalResult.error) {
      interrupted = true;
      const errVal = vm.context.dump(evalResult.error);
      evalResult.error.dispose();
      evalResult = null;
      return String(errVal ?? 'EJS syntax check error');
    }
    const out = vm.context.getString(evalResult.value);
    evalResult.value.dispose();
    evalResult = null;
    vm.uses += 1;
    return out;
  } catch (err) {
    interrupted = true;
    return err instanceof Error ? err.message : String(err);
  } finally {
    if (payloadHandle) {
      try { payloadHandle.dispose(); } catch { /* ignore */ }
    }
    if (evalResult) {
      try {
        if ('value' in evalResult && evalResult.value) evalResult.value.dispose();
        if ('error' in evalResult && evalResult.error) evalResult.error.dispose();
      } catch { /* ignore */ }
    }
    try { vm.runtime.removeInterruptHandler(); } catch { /* ignore */ }
    if (interrupted) {
      disposeEjsSandbox(true);
    } else {
      try {
        const clearRes = vm.context.evalCode('globalThis.__tavernPayload = "";', 'ejs-cleanup.js');
        if (clearRes.error) {
          clearRes.error.dispose();
          disposeEjsSandbox(true);
        } else {
          clearRes.value.dispose();
        }
      } catch {
        disposeEjsSandbox(true);
      }
    }
  }
}

/**
 * Detailed ST-Prompt-Template (EJS) renderer executed inside an isolated QuickJS WASM sandbox.
 * Supports `<% ... %>`, `<%- ... %>`, `<%_ ... _%>`, `async`/`await` (including `await getwi(...)`),
 * `print(...)`, `@@preprocessing`, `getvar`/`setvar`, `getwi`, `getchar`, `evalTemplate`, and `_` (lodash).
 *
 * Security invariants:
 * - Zero host function bridges or host object references exposed to templates.
 * - Strict 800ms execution deadline, 64MB memory limit, and 512KB stack limit.
 * - Never falls back to host `ejs.render` / `new Function` if uninitialized.
 */
export function renderEjsTemplateDetailed(template: string, ctx: EjsTemplateContext): EjsRenderDetailedResult {
  if (!template || !template.includes('<%')) {
    return { ok: true, output: template };
  }

  // Strip ST-Prompt-Template `@@preprocessing` marker line if present
  const cleaned = template.replace(/^\s*@@preprocessing\s*\r?\n?/i, '');

  if (!isEjsSandboxReady()) {
    if (!warnedNotInitialized) {
      warnedNotInitialized = true;
      console.warn('[TavernInAGY] EJS sandbox is not initialized; skipping EJS evaluation.');
    }
    return { ok: false, output: cleaned, error: 'EJS sandbox is not initialized' };
  }

  let vm: PooledSandboxVm;
  try {
    vm = getOrCreateSandboxVm();
  } catch (err) {
    return {
      ok: false,
      output: cleaned,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const needsWi = cleaned.includes('getwi') || cleaned.includes('getWorldInfo') || cleaned.includes('evalTemplate');
  const wiLookup = needsWi ? buildLorebookLookup(ctx.lorebooks) : { wiMap: {}, wiByBook: {} };
  const sanitizedExtra = ctx.extraContext && typeof ctx.extraContext === 'object'
    ? sanitizeJsonValue(ctx.extraContext)
    : undefined;
  const payloadJson = JSON.stringify({
    template: cleaned,
    statData: ctx.statData ?? {},
    vars: ctx.vars ?? {},
    scoped: ctx.scopedVariables ?? {},
    extraContext: sanitizedExtra,
    wiMap: wiLookup.wiMap,
    wiByBook: wiLookup.wiByBook,
    primaryBookName: ctx.card?.embeddedLorebook?.name ?? ctx.lorebooks?.[0]?.name ?? '',
    charObj: {
      name: ctx.card?.name ?? '',
      description: ctx.card?.description ?? '',
      personality: ctx.card?.personality ?? '',
      scenario: ctx.card?.scenario ?? '',
    },
    user: ctx.userName ?? 'User',
    char: ctx.card?.name ?? '',
    lastMessageId: typeof ctx.lastMessageId === 'number' ? ctx.lastMessageId : 0,
  });

  const deadline = Date.now() + EJS_TIMEOUT_MS;
  vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  let payloadHandle: ReturnType<QuickJSContext['newString']> | null = null;
  let evalResult: ReturnType<QuickJSContext['evalCode']> | null = null;
  let stateResult: ReturnType<QuickJSContext['evalCode']> | null = null;
  let vmInterrupted = false;
  let templateErrored = false;

  try {
    payloadHandle = vm.context.newString(payloadJson);
    vm.context.setProp(vm.context.global, '__tavernPayload', payloadHandle);
    payloadHandle.dispose();
    payloadHandle = null;

    evalResult = vm.context.evalCode(
      'globalThis.__tavernStartRenderEjs(globalThis.__tavernPayload)',
      'ejs-render.js',
    );
    if (evalResult.error) {
      vmInterrupted = true;
      const errVal = vm.context.dump(evalResult.error);
      evalResult.error.dispose();
      evalResult = null;
      return { ok: false, output: cleaned, error: String(errVal ?? 'EJS execution aborted') };
    }
    evalResult.value.dispose();
    evalResult = null;

    let jobBatches = 0;
    while (vm.runtime.hasPendingJob()) {
      jobBatches += 1;
      if (jobBatches > 2000 || Date.now() > deadline) {
        vmInterrupted = true;
        return { ok: false, output: cleaned, error: 'EJS async evaluation timed out' };
      }
      const pending = vm.runtime.executePendingJobs(32);
      if (pending.error) {
        vmInterrupted = true;
        pending.error.dispose();
        return { ok: false, output: cleaned, error: 'EJS async execution aborted' };
      }
    }

    stateResult = vm.context.evalCode('JSON.stringify(globalThis.__tavernEjsState)', 'ejs-read-state.js');
    if (stateResult.error) {
      vmInterrupted = true;
      stateResult.error.dispose();
      stateResult = null;
      return { ok: false, output: cleaned, error: 'Failed to read EJS render state' };
    }
    const rawState = vm.context.getString(stateResult.value);
    stateResult.value.dispose();
    stateResult = null;

    const state = JSON.parse(rawState) as {
      done?: boolean;
      ok?: boolean;
      payload?: string;
      error?: string;
    } | null;

    if (!state || !state.done) {
      vmInterrupted = true;
      return { ok: false, output: cleaned, error: 'EJS template returned an unsettled Promise' };
    }
    if (!state.ok) {
      templateErrored = true;
      return { ok: false, output: cleaned, error: state.error || 'EJS evaluation failed' };
    }

    const parsed = JSON.parse(state.payload || '{}') as {
      output?: unknown;
      statData?: unknown;
      vars?: unknown;
    };

    if (parsed.statData && typeof parsed.statData === 'object' && !Array.isArray(parsed.statData)) {
      syncRecordInPlace(ctx.statData, parsed.statData as Record<string, unknown>);
    }
    if (parsed.vars && typeof parsed.vars === 'object' && !Array.isArray(parsed.vars)) {
      const nextVars: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.vars as Record<string, unknown>)) {
        if (UNSAFE_VAR_KEYS.has(k)) continue;
        nextVars[k] = String(v ?? '');
      }
      for (const k of Object.keys(ctx.vars)) {
        if (!Object.hasOwn(nextVars, k)) {
          delete ctx.vars[k];
        }
      }
      for (const [k, v] of Object.entries(nextVars)) {
        ctx.vars[k] = v;
      }
    }

    vm.uses += 1;
    return {
      ok: true,
      output: typeof parsed.output === 'string' ? parsed.output : cleaned,
    };
  } catch (err) {
    vmInterrupted = true;
    return {
      ok: false,
      output: cleaned,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (payloadHandle) {
      try {
        payloadHandle.dispose();
      } catch {
        // ignore
      }
    }
    if (evalResult) {
      try {
        if ('value' in evalResult && evalResult.value) evalResult.value.dispose();
        if ('error' in evalResult && evalResult.error) evalResult.error.dispose();
      } catch {
        // ignore
      }
    }
    if (stateResult) {
      try {
        if ('value' in stateResult && stateResult.value) stateResult.value.dispose();
        if ('error' in stateResult && stateResult.error) stateResult.error.dispose();
      } catch {
        // ignore
      }
    }
    try {
      vm.runtime.removeInterruptHandler();
    } catch {
      // ignore
    }
    if (vmInterrupted) {
      // Discard potentially polluted/interrupted VM immediately without triggering JS_FreeRuntime C assert
      disposeEjsSandbox(true);
    } else if (templateErrored) {
      // Cleanly recycle VM after template runtime/syntax errors to prevent any prototype mutation carryover
      disposeEjsSandbox(false);
    } else {
      try {
        const clearRes = vm.context.evalCode(
          'globalThis.__tavernPayload = ""; globalThis.__tavernEjsState = null;',
          'ejs-cleanup.js',
        );
        if (clearRes.error) {
          clearRes.error.dispose();
          disposeEjsSandbox(true);
        } else {
          clearRes.value.dispose();
        }
      } catch {
        disposeEjsSandbox(true);
      }
    }
  }
}

export function renderEjsTemplate(template: string, ctx: EjsTemplateContext): string {
  return renderEjsTemplateDetailed(template, ctx).output;
}
