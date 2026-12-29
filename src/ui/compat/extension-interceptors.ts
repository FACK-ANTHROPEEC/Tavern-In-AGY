import type { ManagedExtensionInfo, ScriptInjectedPrompt } from '../../core/types';
import { captureExtensionCallback } from './extension-effects';

type Row = Record<string, unknown>;
type Role = NonNullable<ScriptInjectedPrompt['role']>;
type Abort = (immediately?: boolean) => void;
interface ChatDiff {
  prompts: ScriptInjectedPrompt[];
  unsupported?: string;
  unsupportedReason?: 'invalid_message' | 'missing_or_changed';
}

export function interceptorMessage(row: Row): { role: Role; content: string } | undefined {
  if (!row || typeof row !== 'object') return;
  const role = row.is_system ? 'system' : row.is_user ? 'user' : row.role ?? 'assistant';
  if (role !== 'system' && role !== 'user' && role !== 'assistant') return;
  const text = 'mes' in row ? row.mes : 'content' in row ? row.content : row.message;
  if (typeof text === 'string') return { role, content: text };
  if (Array.isArray(text) && text.every(part => part?.type === 'text' && typeof part.text === 'string')) {
    return { role, content: text.map(part => part.text).join('') };
  }
}

type Message = NonNullable<ReturnType<typeof interceptorMessage>>;

// 浅拷贝会丢失对象身份。只在助手副本中按字符顺序识别任意位置的删减，
// 不依赖卡片的标记语法。删减后的内容不能作为一条新提示词重新注入。
function isStripped(original: string, text: string) {
  if (text.length >= original.length) return false;
  let cursor = 0;
  for (let i = 0; i < text.length; i++) {
    cursor = original.indexOf(text[i], cursor);
    if (cursor < 0) return false;
    cursor++;
  }
  return true;
}

// 每条原文在新数组中的位置。先从末尾定位最迟的匹配，再优先保留完全相同的行，
// 防止把包含原文的插入消息当成前后追加。助手原地修改的行首先按对象身份定位。
function alignChat(old: Message[], next: Message[], helperIds?: (number | undefined)[]) {
  const known = helperIds && new Set(helperIds);
  const rank = (i: number, j: number) => {
    const previous = old[i], current = next[j];
    if (current.role !== previous.role) return 0;
    if (known?.has(i) || helperIds?.[j] !== undefined) return helperIds?.[j] === i ? 3 : 0;
    if (current.content === previous.content) return 3;
    if (current.content.includes(previous.content)) return 2;
    // 新插入的短句也可能是原文的子序列，能找到完整的原文时不能把它当成删减。
    return helperIds && isStripped(previous.content, current.content) ? 1 : 0;
  };
  const latest: number[] = [];
  let j = next.length;
  for (let i = old.length - 1; i >= 0; i--) {
    while (--j >= 0 && !rank(i, j)) { /* 跳过新增消息 */ }
    if (j < 0) return;
    latest[i] = j;
  }
  const indices: number[] = [];
  j = 0;
  for (let i = 0; i < old.length; i++) {
    let best = 0;
    for (let k = j; k <= latest[i]; k++) {
      const score = rank(i, k);
      if (score <= best) continue;
      best = score;
      indices[i] = k;
      if (best === 3) break;
    }
    j = indices[i] + 1;
  }
  return indices;
}

function wrapper(original: string, text: string) {
  if (text === original) return;
  const start = text.indexOf(original);
  if (start < 0) return; // 助手对原楼层的删改只在其副本中有效。
  return { before: text.slice(0, start), after: text.slice(start + original.length) };
}

// completion 的消息可能同时包含拦截器追加和最终请求追加。沿两次匹配回到原始聊天，
// 让所有深度只数真实楼层，保留插入顺序，并且只扫描世界书执行前就存在的追加内容。
export function diffInterceptorChat(
  before: readonly Row[], after: readonly Row[], idPrefix = 'interceptor', beforeInterception?: readonly Row[],
  helper?: { messages: readonly Row[]; originals: ReadonlyMap<Row, number> },
): ChatDiff {
  const initial = beforeInterception?.map(interceptorMessage);
  const previous = before.map(interceptorMessage);
  const current = after.map(interceptorMessage);
  if (initial?.includes(undefined) || previous.includes(undefined) || current.includes(undefined)) {
    return { prompts: [], unsupportedReason: 'invalid_message',
      unsupported: '扩展返回了无法转换的消息。当前仅支持系统、用户和助手的文本消息。' };
  }
  const old = previous as Message[];
  const next = current as Message[];
  const originals = initial && alignChat(initial as Message[], old);
  const preserved = alignChat(old, next);
  if (!preserved || (initial && !originals)) {
    return { prompts: [], unsupportedReason: 'missing_or_changed',
      unsupported: '扩展尝试替换、删除、调序已有消息或更改角色，AGY 仅支持插入消息或在完整原文前后追加内容。' };
  }
  // 两份 completion 分别相对于拦截器的输出比较，不能各自再注入一次拦截器提示。
  const layers = [{ rows: next, matches: preserved, prefix: idPrefix }];
  if (helper && Array.isArray(helper.messages)) {
    const rows = helper.messages.map(interceptorMessage);
    if (!rows.includes(undefined)) {
      const matches = alignChat(old, rows as Message[], helper.messages.map(row => helper.originals.get(row)));
      if (matches) layers.unshift({ rows: rows as Message[], matches, prefix: 'helper' });
    }
  }
  const prompts: ScriptInjectedPrompt[] = [];
  let depth = initial?.length ?? old.length;
  const add = (prefix: string, at: number, role: Role, text: string, prepend = false) => {
    const content = text.trim();
    if (content) prompts.push({
      id: prefix + '-' + at + (prepend ? '-before' : ''), content, role, depth, position: 'in_chat',
      native: true, should_scan: prefix === 'interceptor', preserveOrder: true,
    });
  };
  let base = 0;
  for (let i = 0; i <= old.length; i++) {
    for (const { rows, matches, prefix } of layers) {
      const start = i === 0 ? 0 : matches[i - 1] + 1;
      const end = matches[i] ?? rows.length;
      for (let at = start; at < end; at++) add(prefix, at, rows[at].role, rows[at].content);
    }
    if (i === old.length) break;
    const row = old[i];
    const edits = layers.map(({ rows, matches }) => wrapper(row.content, rows[matches[i]].content));
    for (const [k, edit] of edits.entries()) {
      if (edit?.before) add(layers[k].prefix, layers[k].matches[i], row.role, edit.before, true);
    }
    if (originals && originals[base] !== i) {
      add('interceptor', i, row.role, row.content);
    } else {
      const inner = initial && wrapper(initial[base]!.content, row.content);
      if (inner?.before) add('interceptor', i, row.role, inner.before, true);
      depth--;
      base++;
      if (inner?.after) add('interceptor', i, row.role, inner.after);
    }
    for (const [k, edit] of edits.entries()) {
      if (edit?.after) add(layers[k].prefix, layers[k].matches[i], row.role, edit.after);
    }
  }
  return { prompts };
}

// 在激活作用域内创建包装器，回调内经宿主注册的资源也随这个扩展一起卸载。
// 酒馆按清单中的全局函数名动态查找，允许扩展在 APP_READY 才注册。
export function captureGenerationInterceptor(manifest: ManagedExtensionInfo) {
  const key = manifest.generateInterceptor;
  if (!key) return;
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  const lookup = () => Object.getOwnPropertyDescriptor(globalThis, key)?.value;
  const controller = new AbortController();
  let installed: unknown;
  const invoke = captureExtensionCallback(async (
    chat: Row[], size: number, abort: Abort, type: string, signal: AbortSignal,
  ) => {
    const callback = lookup();
    if (typeof callback !== 'function' || signal.aborted) return;
    installed ??= callback;
    // 取消要让捕获帧随即退出，即使第三方 Promise 不再返回，也不能影响下次发送。
    let cancel!: () => void;
    const cancelled = new Promise<void>(resolve => { cancel = resolve; });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await Promise.race([callback.call(globalThis, chat, size, abort, type), cancelled]);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  });
  return {
    manifest, invoke, controller,
    ready: () => typeof lookup() === 'function',
    activated() { installed ??= lookup(); },
    dispose() {
      controller.abort();
      // 仅还原这个扩展写入的函数，不能把其他扩展后来写入的同名函数删掉。
      if (typeof installed !== 'function' || installed === previous?.value || installed !== lookup()) return;
      if (previous) Reflect.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    },
  };
}

export type GenerationInterceptor = NonNullable<ReturnType<typeof captureGenerationInterceptor>>;

export async function runGenerationInterceptors(
  interceptors: GenerationInterceptor[], rows: readonly Row[], contextSize: number, type: string, external?: AbortSignal,
  onError?: (id: string, error: unknown) => void,
): Promise<ChatDiff & { aborted: boolean; chat: Row[] }> {
  if (external?.aborted) return { aborted: true, chat: [], prompts: [] };
  const visible = rows.filter(row => !row.is_system);
  // 只有生成事件或提示词注册时，后续只需角色、正文。不要为此读取每层的 variables 快照。
  const before = visible.map(({ mes, message, is_user, role, content }) => ({ mes: mes ?? content ?? message, role, is_user }));
  if (!interceptors.length) return { aborted: false, chat: before, prompts: [] };
  const signals = interceptors.map(item => item.controller.signal);
  if (external) signals.push(external);
  const signal = AbortSignal.any(signals);
  // variables、swipes 可能来自真实存档。与 REST 保存一样按 JSON 隔离，还能跳过扩展临时挂的函数。
  const copy: Row[] = JSON.parse(JSON.stringify(visible));
  const chat: Row[] = copy.map((row, index) => ({ ...row, original_mes: row.mes, index }));
  let aborted = false;
  let immediate = false;
  const abort: Abort = stop => { aborted = true; immediate = Boolean(stop); };
  // 依赖顺序与生成顺序可能不同。按 ST sortManifestsByOrder，任一方缺少顺序时比较显示名。
  interceptors.sort(({ manifest: a }, { manifest: b }) =>
    Number(a.loadingOrder) - Number(b.loadingOrder) || a.displayName.localeCompare(b.displayName));
  for (const interceptor of interceptors) {
    if (immediate || signal.aborted) break;
    try {
      await interceptor.invoke(chat, contextSize, abort, type, signal);
    } catch (error) {
      onError?.(interceptor.manifest.id, error);
      console.error('扩展生成拦截异常', interceptor.manifest.displayName, error);
    }
  }
  if (signal.aborted || aborted) return { aborted: true, chat: [], prompts: [] };
  return { aborted: false, chat, ...diffInterceptorChat(before, chat) };
}
