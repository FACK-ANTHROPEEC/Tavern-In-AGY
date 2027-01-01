import { stripLiteralDetailed } from 'strip-literal';
import { withHelperScriptIds } from '../../core/helper-scripts';
import type { TavernHelperScript } from '../../core/types';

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

// 正文美化和后台助手共用脚本生成器，保留脚本 ID 及安装顺序。嵌入脚本的动态数据统一走 safeJsonForInlineScript。

export type InlineHelperScript = Pick<TavernHelperScript, 'name' | 'content' | 'id' | 'button' | 'info'> & {
  /** 仅在组装运行时传入，让脚本把酒馆侧栏视为最外层窗口。 */
  useHostWindow?: boolean;
  /** 仅手动绑定的写手适配脚本可导出接口。 */
  allowHostExport?: boolean;
};

type BuiltinHelperModule = 'zod' | 'lodash' | 'jquery' | 'yaml' | 'mvu_zod' | 'mvu';

function getBuiltinHelperModule(specifier: string): BuiltinHelperModule | undefined {
  function npmPackage(path: string): BuiltinHelperModule | undefined {
    if (/^zod4?(?:@[\w.+~-]+)?(?:\/v4)?(?:\/\+esm)?$/.test(path)) return 'zod';
    if (/^lodash(?:-es)?(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return 'lodash';
    if (/^jquery(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return 'jquery';
    if (/^(?:js-)?yaml(?:@[\w.+~-]+)?(?:\/\+esm)?$/.test(path)) return 'yaml';
    return undefined;
  }
  if (specifier === 'mvu_zod') return 'mvu_zod';
  const bare = npmPackage(specifier);
  if (bare) return bare;
  let url: URL;
  try { url = new URL(specifier); } catch { return undefined; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return undefined;
  if (['cdn.jsdelivr.net', 'testingcf.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'].includes(url.hostname)) {
    if (/^\/gh\/StageDog\/tavern_resource(?:@[^/]+)?\/dist\/util\/mvu_zod\.js$/i.test(url.pathname)) return 'mvu_zod';
    if (/^\/gh\/[\w.-]+\/MagVarUpdate(?:@[^/]+)?\/(?:artifact\/)?(?:bundle|index)(?:\.min)?\.m?js$/i.test(url.pathname)) return 'mvu';
    return url.pathname.startsWith('/npm/') ? npmPackage(url.pathname.slice(5)) : undefined;
  }
  if (url.hostname === 'esm.sh' || url.hostname === 'unpkg.com') return npmPackage(url.pathname.slice(1));
  return undefined;
}

/** Uses only declared identifiers from the masked source, never executable text from module URLs. */
function bindHelperImport(clause: string, expression: (member: string) => string): string[] | undefined {
  const importId = /^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u;
  const bindings: string[] = [];
  function bind(local: string, member: string) {
    bindings.push('const ' + local + ' = ' + expression(member) + ';');
  }
  let remaining = clause.trim();
  if (!remaining) return bindings;
  if (!remaining.startsWith('{') && !remaining.startsWith('*')) {
    const comma = remaining.indexOf(',');
    const name = (comma < 0 ? remaining : remaining.slice(0, comma)).trim();
    if (!importId.test(name)) return undefined;
    bind(name, 'default');
    if (comma < 0) return bindings;
    remaining = remaining.slice(comma + 1).trim();
  }
  if (remaining.startsWith('*')) {
    const name = /^\*\s*as\s+(.+)$/.exec(remaining)?.[1];
    if (!name || !importId.test(name)) return undefined;
    bind(name, '*');
  } else if (remaining.startsWith('{') && remaining.endsWith('}')) {
    const members = remaining.slice(1, -1).trim().replace(/,\s*$/, '');
    if (!members) return bindings;
    for (const entry of members.split(',')) {
      const [member, alias, ...extra] = entry.trim().split(/\s+as\s+/);
      const local = alias ?? member;
      if (extra.length || !importId.test(member) || !importId.test(local)) return undefined;
      bind(local, member);
    }
  } else {
    return undefined;
  }
  return bindings;
}

// This runs in the existing per-script scope. $ is the owner-aware jQuery callback wrapper.
const INLINE_HELPER_MODULE_RESOLVER = `(module, member) => {
  let library;
  let extra;
  if (module === 'zod') { library = window.z; extra = { z: library, Zod: library }; }
  else if (module === 'lodash') { library = window._; extra = { _: library, lodash: library }; }
  else if (module === 'jquery') { library = $; extra = { $: library, jQuery: library }; }
  else if (module === 'yaml') { library = window.YAML; extra = { YAML: library, yaml: library }; }
  else if (module === 'mvu') { library = window.Mvu; extra = { Mvu: library }; }
  else if (module === 'mvu_zod') { extra = { registerMvuSchema: window.registerMvuSchema }; }
  if (!extra || (module === 'mvu_zod' ? typeof extra.registerMvuSchema !== 'function' : !library)) {
    throw new Error('Tavern Helper: built-in module unavailable: ' + module);
  }
  const defaultExport = module === 'lodash' && typeof library.default === 'function' ? library.default : library;
  if (member === '*') {
    return Object.freeze(library ? { ...library, ...extra, default: defaultExport } : { ...extra });
  }
  if (member === 'default' && library) return defaultExport;
  if (Object.hasOwn(extra, member)) return extra[member];
  if (library && Object.hasOwn(library, member)) return library[member];
  throw new Error('Tavern Helper: ' + module + ' does not provide export ' + member);
}`;

function maskScriptLiterals(content: string, fillChar = '_'): string {
  // strip-literal 3.1.0 only matches a single regex flag (`\w?`) and slices TemplateTail from 0..-2.
  // Multi-flag regexes containing unbalanced brackets then leave the depth counter non-zero, so
  // top-level `export` declarations are skipped and throw `SyntaxError: Unexpected token 'export'`.
  const { tokens } = stripLiteralDetailed(content, { fillChar });
  let out = '';
  for (const token of tokens) {
    if (token.type === 'SingleLineComment') {
      out += ' '.repeat(token.value.length);
    } else if (token.type === 'MultiLineComment') {
      out += token.value.replace(/[^\n]/g, ' ');
    } else if (token.type === 'StringLiteral') {
      if (!token.closed) out += token.value;
      else {
        const body = token.value.slice(1, -1);
        out += token.value[0] + fillChar.repeat(body.length) + token.value[token.value.length - 1];
      }
    } else if (token.type === 'NoSubstitutionTemplate') {
      if (!token.closed) out += token.value;
      else out += '`' + token.value.slice(1, -1).replace(/[^\n]/g, fillChar) + '`';
    } else if (token.type === 'RegularExpressionLiteral') {
      if (!token.closed) out += token.value;
      else out += token.value.replace(/^\/(.*)\/(\w*)$/, (_m, body: string, flags: string) => `/${fillChar.repeat(body.length)}/${flags}`);
    } else if (token.type === 'TemplateHead') {
      out += '`' + token.value.slice(1, -2).replace(/[^\n]/g, fillChar) + '${';
    } else if (token.type === 'TemplateMiddle') {
      out += '}' + token.value.slice(1, -2).replace(/[^\n]/g, fillChar) + '${';
    } else if (token.type === 'TemplateTail') {
      if (!token.closed) out += token.value;
      else out += '}' + token.value.slice(1, -1).replace(/[^\n]/g, fillChar) + '`';
    } else {
      out += token.value;
    }
  }
  return out;
}

/** Only rewrite module declarations. Cards often embed example scripts in template strings. */
export function sanitizeHelperScriptForInlineStage(content: string, resolver = '__tavernImport'): string {
  // Some community cards accidentally paste scripts wrapped in Markdown code fences (```js ... ```).
  const fenceMatch = /^\s*```(?:[a-zA-Z0-9_-]+)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/.exec(content);
  if (fenceMatch) {
    content = fenceMatch[1];
  }
  const imports: string[] = [];
  let result = '';
  let cursor = 0;
  if (/(?<![\w$.])(?:import|export)\b/.test(content)) {
    const code = maskScriptLiterals(content, '_');
    // Must also catch `...;import{...}from'...'` and `import*as e from'...'` inside minified scripts.
    const tokens = /(?<![\w$.])(?:import|export)\b|[()[\]{}]/gm;
    const dynamicImport = /import\s*\(\s*(['"])([^'"\r\n]+)\1\s*\)/y;
    const staticImport = /import\s*(?:((?:[$\p{ID_Continue}]+\s*,?\s*)?(?:\{[^}]*\}|\*\s*as\s+[$\p{ID_Continue}]+)?)\s*from\s*)?(['"])([^'"\r\n]*)\2(?:\s*(?:with|assert)\s*\{[^}]*\})?[ \t]*;?/uy;
    const exportPrefix = /export\s*(?:(\{[^}]*\}[ \t]*;?)|(type\s+[$\p{ID_Continue}]+\s*=[^;\r\n]*;?)|(default\b)\s*|(?=(?:const|let|var|function|async\s+function|class)\b))/uy;
    const namedDeclaration = /^(?:(?:async\s+)?function\b\s*\*?\s*|class\s+)(?!extends\b)[$_\p{ID_Start}]/u;
    let depth = 0;
    for (const match of code.matchAll(tokens)) {
      if (match.index < cursor) continue;
      const token = match[0].trimStart();
      if (token.length === 1) {
        depth += '([{'.includes(token) ? 1 : -1;
        continue;
      }
      // Resolve literal imports of bundled modules, including inside async functions.
      // Leave expressions, unknown URLs and native blob imports to the browser.
      if (token === 'import') {
        dynamicImport.lastIndex = match.index;
        const literal = dynamicImport.exec(code);
        if (literal) {
          const offset = match.index + literal[0].indexOf(literal[1]) + 1;
          const builtin = getBuiltinHelperModule(content.slice(offset, offset + literal[2].length));
          if (builtin) {
            result += content.slice(cursor, match.index) + 'Promise.resolve(' + resolver + '(' + JSON.stringify(builtin) + ', "*"))';
            cursor = dynamicImport.lastIndex;
            continue;
          }
        }
      }
      if (depth !== 0) continue;
      const index = match.index + match[0].length - token.length;
      const isImport = code.startsWith('import', index);
      const pattern = isImport ? staticImport : exportPrefix;
      pattern.lastIndex = index;
      const statement = pattern.exec(code);
      if (!statement) continue;
      const end = pattern.lastIndex;
      let replacement = '';
      if (isImport) {
        const offset = index + statement[0].indexOf(statement[2]) + 1;
        const specifier = content.slice(offset, offset + statement[3].length);
        const builtin = getBuiltinHelperModule(specifier);
        const clause = statement[1] ?? '';
        const bindings = builtin && bindHelperImport(clause, member =>
          resolver + '(' + JSON.stringify(builtin) + ', ' + JSON.stringify(member) + ')');
        if (bindings) {
          // Module bindings are available before the script body, including before a later import.
          imports.push(...bindings);
          replacement = '\n';
        } else if (!/^https?:\/\//i.test(specifier)) {
          continue;
        } else {
          let url: URL | undefined;
          try { url = new URL(specifier); } catch { /* report a malformed URL in this script only */ }
          if (url && url.protocol === 'https:' && !url.username && !url.password) {
            // Keep default/named/namespace/side-effect forms with validated bindings and a single awaited load.
            const local = resolver + 'Module' + imports.length;
            const remote = bindHelperImport(clause, member =>
              member === '*' ? local : local + '[' + JSON.stringify(member) + ']');
            if (remote) imports.push('const ' + local + ' = await window.__tavernImportModule(' + safeJsonForInlineScript(url.href) + ');', ...remote);
            else imports.push("throw new Error('Invalid helper import');");
          } else if (clause) {
            imports.push('throw new Error(' + safeJsonForInlineScript('无效的模块来源 ' + specifier) + ');');
          }
        }
      } else if (statement[1] || statement[2]) {
        replacement = '// [stripped export]\n';
      } else if (statement[3] && !namedDeclaration.test(code.slice(end))) {
        let binding = '__tavernDefaultExport';
        while (code.includes(binding)) binding += '_';
        replacement = 'const ' + binding + ' = ';
      }
      result += content.slice(cursor, index) + replacement;
      cursor = end;
    }
  }
  return ((imports.length ? imports.join('\n') + '\n' : '') + result + content.slice(cursor)).replace(/<\/script(?=[\s/>])/gi, tag => '<\\/' + tag.slice(2));
}

export interface HelperStageMacroOptions {
  userName?: string;
  charName?: string;
}

function substituteHelperScriptMacros(content: string, macros?: HelperStageMacroOptions): string {
  if (!macros || !content.includes('{{')) return content;
  let out = content;
  if (typeof macros.userName === 'string' && macros.userName) {
    out = out.replace(/\{\{user\}\}/gi, () => macros.userName!);
  }
  if (typeof macros.charName === 'string' && macros.charName) {
    out = out.replace(/\{\{char\}\}/gi, () => macros.charName!);
  }
  return out;
}

// 这个函数会序列化到 iframe 内。浏览器不允许重定义 window.top，因此只为指定脚本
// 提供局部窗口。沿用沙箱的 parent 代理，宿主监听器和写入仍由原有的卸载流程清理。
function helperWindow(frame: Window & { __tavernScriptHostWindow?: () => Window | undefined }): Window {
  const host = frame.__tavernScriptHostWindow?.();
  if (!host) return frame; // 隔离模式保留浏览器原有的窗口边界。
  const methods = new WeakMap<Function, Function>();
  for (const key of [
    'addEventListener', 'removeEventListener', 'dispatchEvent', 'postMessage', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
    'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'matchMedia', 'atob', 'btoa',
    'queueMicrotask', 'structuredClone', 'getSelection', 'open', 'scroll', 'scrollTo', 'scrollBy',
  ]) {
    const method = Reflect.get(frame, key);
    if (typeof method === 'function') methods.set(method, method.bind(frame));
  }
  const view: Window = new Proxy(frame, {
    get(target, key) {
      if (key === 'parent' || key === 'top') return host;
      if (key === 'window' || key === 'self' || key === 'globalThis' || key === 'frames') return view;
      const value = Reflect.get(target, key, target);
      return methods.get(value) ?? value;
    },
    set: (target, key, value) => Reflect.set(target, key, value, target),
  });
  return view;
}

export function buildInlineHelperTags(scripts: InlineHelperScript[], macros?: HelperStageMacroOptions): string {
  const resolved = withHelperScriptIds(scripts);
  // In Tavern Helper each installer receives its own window. Preserve its private teardown slot
  // if two installers use the same literal in our shared stage; parent-window singletons stay shared.
  const registrations = resolved.map(({ content }) => {
    const declaration = /^[\t ]*const slot\s*=\s*(['"])(__[\w$]+__)\1;/m.exec(content);
    return declaration && /\bW\[slot\]\?\.(?:destroy|dispose)\(/.test(content) &&
      /\bW\[slot\]\s*=/.test(content) && /\b\w+\(window,/.test(content) ? declaration : null;
  });
  const slotCounts = new Map<string, number>();
  for (const match of registrations) if (match) slotCounts.set(match[2], (slotCounts.get(match[2]) ?? 0) + 1);
  const metadata = resolved.map(({ id, name, button, info, useHostWindow, allowHostExport }) => [
    id,
    { id, name, info: typeof info === 'string' ? info : '', inferButtons: !button, buttons: button?.buttons ?? [], useHostWindow, allowHostExport },
  ]);
  const tags = [`<script>window.__TAVERN_SCRIPT_REGISTRY__ = new Map(${safeJsonForInlineScript(metadata)});</script>`];
  for (const [index, script] of resolved.entries()) {
    const match = registrations[index];
    let content = substituteHelperScriptMacros(script.content, macros);
    if (match && (slotCounts.get(match[2]) ?? 0) > 1) {
      content = content.slice(0, match.index) + 'const slot = ' + JSON.stringify(match[2] + ':' + script.id) + ';' +
        content.slice(match.index + match[0].length);
    }
    const id = safeJsonForInlineScript(script.id);
    const name = safeJsonForInlineScript(script.name);
    let resolver = '__tavernImport';
    while (content.includes(resolver)) resolver += '_';
    const body = sanitizeHelperScriptForInlineStage(content, resolver);
    const run = `(async function(){
  const getScriptId = () => ${id};
  const getScriptName = () => ${name};
  const getScriptInfo = () => window.__tavernGetScriptInfo(${id});
  const replaceScriptInfo = (info) => window.__tavernReplaceScriptInfo(${id}, info);
  const getButtonEvent = (name) => window.__tavernGetButtonEvent(${id}, name);
  const getScriptButtons = () => window.__tavernGetScriptButtons(${id});
  const replaceScriptButtons = (buttons) => window.__tavernReplaceScriptButtons(${id}, buttons);
  const appendInexistentScriptButtons = (buttons) => window.__tavernAppendInexistentScriptButtons(${id}, buttons);
  const updateScriptButtonsWith = (updater) => window.__tavernUpdateScriptButtonsWith(${id}, updater);
  const { eventOn, eventOnButton, eventOnce, eventMakeFirst, eventMakeLast, $, jQuery } = window.__tavernScriptCallbacks(${name}, ${id});
  const TavernHelper = Object.assign(Object.create(window.TavernHelper), {
    getScriptId, getScriptName, getScriptInfo, replaceScriptInfo, getButtonEvent, getScriptButtons, replaceScriptButtons, appendInexistentScriptButtons, updateScriptButtonsWith,
    eventOn, eventOnButton, eventOnce, eventMakeFirst, eventMakeLast,
  });
  ${body.includes(resolver + '(') ? 'const ' + resolver + ' = ' + INLINE_HELPER_MODULE_RESOLVER + ';' : ''}
  try {
${body}
  } catch (e) { window.__tavernReportScriptError(${name}, e); }
})`;
    const invoke = script.useHostWindow === true
      ? `((window) => {
  const self = window, globalThis = window, parent = window.parent, top = window.top;
  ${run}.call(window);
})((${helperWindow.toString()})(window));`
      : `${run}();`;
    tags.push(
      `<script>window.__TAVERN_CURRENT_SCRIPT__ = ${name}; window.__TAVERN_CURRENT_SCRIPT_ID__ = ${id};</script>`,
      `<script>\n${invoke}\n</script>`,
      "<script>window.__TAVERN_CURRENT_SCRIPT__ = ''; window.__TAVERN_CURRENT_SCRIPT_ID__ = '';</script>",
    );
  }
  return tags.join('\n');
}

export function buildHelperScriptsStageHtml(
  scripts: InlineHelperScript[],
  macros?: HelperStageMacroOptions,
): string {
  return `<div id="tavern-helper-stage" style="min-height:1px;position:relative;"></div>\n${buildInlineHelperTags(scripts, macros)}`;
}
