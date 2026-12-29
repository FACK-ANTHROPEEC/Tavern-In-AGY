import type { ScriptInjectedPrompt } from '../../core/types';
import { ST_EVENT_TYPES as events, type createContextEventSource } from '../st-context';
import type { ManagedExtensionRuntime } from './extension-lifecycle';
import { diffInterceptorChat, interceptorMessage } from './extension-interceptors';

type Row = Record<string, unknown>;
type Source = Pick<ReturnType<typeof createContextEventSource>, 'emit' | 'events' | 'emitGeneration'>;

export interface HelperGenerationBridge {
  begin(text: string): number;
  emit(event: string, ...args: unknown[]): Promise<void>;
  prompts(): Promise<ScriptInjectedPrompt[]>;
  cancel(): void;
}

export function hasGenerationListeners(source: Source) {
  return [events.GENERATION_STARTED, events.GENERATION_AFTER_COMMANDS, events.MESSAGE_SENT,
    events.USER_MESSAGE_RENDERED, events.CHAT_COMPLETION_PROMPT_READY, events.CHAT_COMPLETION_SETTINGS_READY]
    .some(event => source.events[event]?.length);
}

// A listener may never settle. Stop waiting immediately, and check the signal between
// phases so its eventual return cannot resume the old send after a switch or retry.
export async function waitForPreparation<T>(controller: AbortController, run: () => Promise<T>): Promise<T> {
  const { signal } = controller;
  // Leave the helper-only bridge its existing 195s timeout and empty-result fallback.
  const timeout = setTimeout(() => controller.abort(new Error('生成准备超时，未发送本轮输入')), 196_000);
  let abort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([run(), stopped]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort!);
  }
}

interface Preparation {
  source: Source;
  helper?: HelperGenerationBridge;
  runtime: Pick<ManagedExtensionRuntime, 'runGenerationInterceptors'>;
  resolvePrompts(signal: AbortSignal): Promise<ScriptInjectedPrompt[]>;
  rows: readonly Row[];
  type: 'normal' | 'swipe';
  text: string;
  contextSize: number;
  signal: AbortSignal;
  onDiagnostic?: (entry: { category: string; message: string; detail?: Record<string, unknown> }) => void;
}

export async function prepareExtensionGeneration({
  source, helper, runtime, resolvePrompts, rows, type, text, contextSize, signal, onDiagnostic,
}: Preparation): Promise<ScriptInjectedPrompt[]> {
  const emit = async (target: Pick<Source, 'emit'> | undefined, event: string, ...args: unknown[]) => {
    signal.throwIfAborted();
    if (target === source) await source.emitGeneration(signal, event, ...args);
    else await target?.emit(event, ...args);
    signal.throwIfAborted();
  };
  const options = { automatic_trigger: false, quiet_prompt: false, quietToLoud: false, signal,
    force_name2: undefined, skipWIAN: undefined, force_chid: undefined, quietImage: undefined };
  // ST Generate starts before sendMessageAsUser. Keep the existing local helper order
  // (including replay) without the iframe's legacy relay back into the same host.
  const localId = helper?.begin(text);
  await emit(helper, events.MESSAGE_SENT, localId);
  await emit(helper, events.USER_MESSAGE_RENDERED, localId);
  for (const event of [events.GENERATION_STARTED, events.GENERATION_AFTER_COMMANDS]) {
    await emit(helper, event, type, options, false);
    await emit(source, event, type, options, false);
  }
  if (type !== 'swipe') {
    await emit(source, events.MESSAGE_SENT, rows.length - 1);
    await emit(source, events.USER_MESSAGE_RENDERED, rows.length - 1);
  }

  const result = await runtime.runGenerationInterceptors(rows, contextSize, type, signal);
  signal.throwIfAborted();
  if (result.aborted) throw new Error('扩展已中止本轮生成');
  if (result.unsupported) {
    onDiagnostic?.({
      category: 'extension-generation',
      message: result.unsupported,
      detail: { phase: 'interceptor', type, hasHelper: Boolean(helper), diff: result.diagnostic },
    });
    throw new Error(result.unsupported);
  }
  const local = await helper?.prompts() ?? [];
  signal.throwIfAborted();
  const native = await resolvePrompts(signal);
  signal.throwIfAborted();

  // These events see the visible chat, not AGY's private instructions or cached history.
  // Compare against the intercepted chat so a copied request cannot inject additions twice.
  const original = result.chat.map(row => interceptorMessage(row)!);
  const payload = { chat: structuredClone(original), dryRun: false };
  await emit(helper, events.CHAT_COMPLETION_PROMPT_READY, payload);
  await emit(source, events.CHAT_COMPLETION_PROMPT_READY, payload);
  const request = { type, messages: payload.chat };
  await emit(helper, events.CHAT_COMPLETION_SETTINGS_READY, request);
  await emit(source, events.CHAT_COMPLETION_SETTINGS_READY, request, { customProviderId: undefined });
  if (!Array.isArray(request.messages)) throw new Error('扩展返回的消息列表无效');
  const changes = diffInterceptorChat(original, request.messages, 'completion',
    result.prompts.length ? rows.filter(row => !row.is_system) : undefined);
  if (changes.unsupported) {
    const listenerCounts = Object.fromEntries(
      [events.GENERATION_STARTED, events.GENERATION_AFTER_COMMANDS, events.MESSAGE_SENT,
        events.USER_MESSAGE_RENDERED, events.CHAT_COMPLETION_PROMPT_READY, events.CHAT_COMPLETION_SETTINGS_READY]
        .map(ev => [ev, source.events[ev]?.length ?? 0]),
    );
    onDiagnostic?.({
      category: 'extension-generation',
      message: changes.unsupported,
      detail: { phase: 'completion', type, hasHelper: Boolean(helper), listenerCounts, diff: changes.diagnostic },
    });
    throw new Error(changes.unsupported);
  }
  return [...local, ...native, ...changes.prompts];
}

export async function finishExtensionGeneration(
  source: Source, messageCount: number, type: 'normal' | 'swipe', isCurrent: () => boolean,
) {
  // statSync already emits the corresponding local iframe events. A delivery receipt
  // alone does not mean the story was committed.
  if (isCurrent()) await source.emit(events.MESSAGE_RECEIVED, messageCount - 1, type);
  if (isCurrent()) await source.emit(events.CHARACTER_MESSAGE_RENDERED, messageCount - 1, type);
  if (isCurrent()) await source.emit(events.GENERATION_ENDED, messageCount);
}
