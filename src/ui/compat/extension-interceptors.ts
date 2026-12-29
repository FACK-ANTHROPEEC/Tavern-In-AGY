import type { ManagedExtensionInfo, ScriptInjectedPrompt } from '../../core/types';
import { captureExtensionCallback } from './extension-effects';

type Row = Record<string, unknown>;
type Role = NonNullable<ScriptInjectedPrompt['role']>;
type Abort = (immediately?: boolean) => void;
interface ChatDiff {
  prompts: ScriptInjectedPrompt[];
  unsupported?: string;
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

// Map each preserved row back to its original index. Unmapped rows are insertions.
// 先从末尾定位各条原文最迟的匹配位置，防止把同前缀的插入消息当成原文的追加。
function alignChat(old: Message[], next: Message[]) {
  const matches = (i: number, j: number) =>
    next[j]!.role === old[i]!.role && next[j]!.content.startsWith(old[i]!.content);
  const latest: number[] = [];
  let j = next.length;
  for (let i = old.length - 1; i >= 0; i--) {
    while (--j >= 0 && !matches(i, j)) { /* 跳过新增消息 */ }
    if (j < 0) return;
    latest[i] = j;
  }
  const indices = new Map<number, number>();
  j = 0;
  for (let i = 0; i < old.length; i++) {
    let match = latest[i];
    for (let k = j; k <= latest[i]; k++) {
      if (!matches(i, k)) continue;
      match = Math.min(match, k);
      if (next[k]!.content === old[i]!.content) { match = k; break; }
    }
    indices.set(match, i);
    j = match + 1;
  }
  return indices;
}

// completion 的消息可能同时包含拦截器追加和最终请求追加。沿两次匹配回到原始聊天，
// 让所有深度只数真实楼层，保留插入顺序，并且只扫描世界书执行前就存在的追加内容。
export function diffInterceptorChat(
  before: readonly Row[], after: readonly Row[], idPrefix = 'interceptor', beforeInterception?: readonly Row[],
): ChatDiff {
  const initial = beforeInterception?.map(interceptorMessage);
  const previous = before.map(interceptorMessage);
  const current = after.map(interceptorMessage);
  if (initial?.includes(undefined) || previous.includes(undefined) || current.includes(undefined)) {
    return { prompts: [], unsupported: '扩展返回了无法转换的消息。当前仅支持系统、用户和助手的文本消息。' };
  }
  const old = previous as Message[];
  const next = current as Message[];
  const originals = initial && alignChat(initial as Message[], old);
  const preserved = alignChat(old, next);
  if (!preserved || (initial && !originals)) {
    return { prompts: [], unsupported: '扩展尝试替换、删除、调序已有消息或更改角色，AGY 仅支持插入消息或向原文末尾追加内容。' };
  }
  const prompts: ScriptInjectedPrompt[] = [];
  let depth = initial?.length ?? old.length;
  const add = (prefix: string, at: number, role: Role, text: string) => {
    const content = text.trim();
    if (content) prompts.push({
      id: prefix + '-' + at, content, role, depth, position: 'in_chat',
      native: true, should_scan: prefix === 'interceptor', preserveOrder: true,
    });
  };
  for (const [at, row] of next.entries()) {
    const prior = preserved.get(at);
    const base = prior === undefined ? undefined : originals ? originals.get(prior) : prior;
    if (base !== undefined) depth--;
    if (initial && prior !== undefined) {
      const offset = base === undefined ? 0 : initial[base]!.content.length;
      add('interceptor', prior, row.role, old[prior].content.slice(offset));
    }
    add(idPrefix, at, row.role, row.content.slice(prior === undefined ? 0 : old[prior].content.length));
  }
  return { prompts };
}

// Card/preset helper scripts may strip placeholders or rewrite messages in place during
// CHAT_COMPLETION_* events without blocking sends (matching standalone prepareGeneration).
// Extract insertions and trailing suffixes while ignoring non-additive in-place rewrites.
export function diffHelperCompletionChat(
  before: readonly Row[], after: unknown, refs: ReadonlyMap<object, number>,
  idPrefix = 'helper-completion', beforeInterception?: readonly Row[],
): ScriptInjectedPrompt[] {
  if (!Array.isArray(after)) return [];
  const initial = beforeInterception?.map(interceptorMessage);
  const old = before.map(interceptorMessage) as Message[];
  const originals = initial && !initial.includes(undefined) ? alignChat(initial as Message[], old) : undefined;
  const claimed = new Set<number>();
  const matched = new Map<number, number>();
  for (const [at, raw] of after.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const prior = refs.get(raw);
    if (prior !== undefined && !claimed.has(prior)) {
      claimed.add(prior);
      matched.set(at, prior);
    }
  }
  let cursor = 0;
  for (const [at, raw] of after.entries()) {
    if (matched.has(at) || !raw || typeof raw !== 'object') continue;
    const msg = interceptorMessage(raw as Row);
    if (!msg) continue;
    for (let i = cursor; i < old.length; i++) {
      if (claimed.has(i)) continue;
      if (msg.role === old[i]!.role && msg.content.startsWith(old[i]!.content)) {
        claimed.add(i);
        matched.set(at, i);
        cursor = i + 1;
        break;
      }
    }
  }
  const prompts: ScriptInjectedPrompt[] = [];
  let depth = initial?.length ?? old.length;
  for (const [at, raw] of after.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const msg = interceptorMessage(raw as Row);
    if (!msg) continue;
    const prior = matched.get(at);
    const base = prior === undefined ? undefined : originals ? originals.get(prior) : prior;
    if (base !== undefined) depth = Math.max(0, depth - 1);
    const addition = prior === undefined
      ? msg.content
      : msg.content.startsWith(old[prior]!.content)
        ? msg.content.slice(old[prior]!.content.length)
        : '';
    const content = addition.trim();
    if (content) {
      prompts.push({ id: idPrefix + '-' + at, content, role: msg.role, depth, position: 'in_chat' });
    }
  }
  return prompts;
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
      console.error('扩展生成拦截异常', interceptor.manifest.displayName, error);
    }
  }
  if (signal.aborted || aborted) return { aborted: true, chat: [], prompts: [] };
  return { aborted: false, chat, ...diffInterceptorChat(before, chat) };
}
