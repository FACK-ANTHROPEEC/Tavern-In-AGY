import { expect, it, vi } from 'vitest';
import { createContextEventSource, ST_EVENT_TYPES as e } from '../src/ui/st-context';
import { prepareExtensionGeneration, waitForPreparation } from '../src/ui/compat/extension-generation';
import { ManagedExtensionRuntime } from '../src/ui/compat/extension-lifecycle';
import { createExtensionPromptRegistry } from '../src/ui/compat/extension-prompts';
import { beginExtensionCapture, hasExtensionCapture } from '../src/ui/compat/extension-effects';

function createTurn() {
  const source = createContextEventSource();
  const registry = createExtensionPromptRegistry();
  const controller = new AbortController();
  const rows = [{ mes: 'greeting', is_user: false }, { mes: 'current', is_user: true }];
  const prepare = (type: 'normal' | 'swipe') => waitForPreparation(controller, () =>
    prepareExtensionGeneration({
      source, runtime: new ManagedExtensionRuntime(), rows, type, text: 'current',
      signal: controller.signal, contextSize: 2048, resolvePrompts: registry.resolve,
    }));
  return { controller, source, rows, prepare, registry };
}

it('uses the rolled-back chat on swipe and does not send the same user message event twice', async () => {
  const { source, prepare, registry } = createTurn();
  const logs: unknown[] = [];
  source.on(e.GENERATION_STARTED, (type, options, dry) => logs.push([type, !!(options as any).signal, dry]));
  source.on(e.GENERATION_AFTER_COMMANDS, async () => {
    await Promise.resolve();
    registry.api.setExtensionPrompt('only', 'once', 1, 0);
  });
  source.on(e.MESSAGE_SENT, () => logs.push('sent'));
  source.on(e.USER_MESSAGE_RENDERED, () => logs.push('rendered'));
  source.on(e.CHAT_COMPLETION_PROMPT_READY, (payload: any) => {
    logs.push(payload.chat.map((row: any) => row.content));
    payload.chat[1].content += ' suffix';
  });
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => {
    logs.push(request.type);
    request.messages = structuredClone(request.messages);
  });
  expect((await prepare('swipe')).map(p => p.content)).toEqual(['once', 'suffix']);
  expect(logs).toEqual([['swipe', true, false], ['greeting', 'current'], 'swipe']);
});

it('stops a stalled listener without waiting and skips later listeners when it returns', async () => {
  const { source, prepare, controller } = createTurn();
  let release!: () => void;
  const next = vi.fn();
  const owner = beginExtensionCapture('stalled');
  source.on(e.GENERATION_STARTED, () => new Promise<void>(resolve => { release = resolve; }));
  owner.finish();
  source.on(e.GENERATION_STARTED, next);
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, next);
  const pending = prepare('normal');
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  controller.abort(new Error('slot changed'));
  await expect(pending).rejects.toThrow('slot changed');
  await vi.waitFor(() => expect(hasExtensionCapture()).toBe(false));
  release();
  owner.dispose();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(next).not.toHaveBeenCalled();
});

it.each(['replace', 'delete', 'reorder'])('rejects unsupported %s in completion events without editing saved rows', async kind => {
  const { source, prepare, rows } = createTurn();
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => {
    if (kind === 'replace') request.messages[1].content = 'other';
    if (kind === 'delete') request.messages.shift();
    if (kind === 'reorder') request.messages.reverse();
  });
  await expect(prepare('normal')).rejects.toThrow(/AGY/);
  expect(rows.map(row => row.mes)).toEqual(['greeting', 'current']);
});

it('isolates in-place helper message rewrites from strict managed extension validation', async () => {
  const source = createContextEventSource();
  const registry = createExtensionPromptRegistry();
  const controller = new AbortController();
  const rows = [
    { mes: 'Opening scene.', is_user: false },
    { mes: 'current', is_user: true },
  ];
  const helperListeners = new Map<string, Array<(...args: any[]) => unknown>>();
  const helper = {
    begin: () => 1,
    emit: async (event: string, ...args: unknown[]) => {
      for (const fn of helperListeners.get(event) ?? []) await fn(...args);
    },
    prompts: async () => [],
    cancel: () => {},
  };
  helperListeners.set(e.CHAT_COMPLETION_PROMPT_READY, [
    (payload: any) => { payload.chat.unshift({ role: 'system', content: 'helper-insert' }); },
  ]);
  helperListeners.set(e.CHAT_COMPLETION_SETTINGS_READY, [
    (request: any) => {
      request.messages[1].content = '<prefix>current</prefix>\n\nOpening scene.';
      request.messages[2].content = 'completely rewritten user turn';
    },
  ]);

  let sourceSawOriginalUser = false;
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => {
    sourceSawOriginalUser = request.messages.at(-1)?.content === 'current';
    request.messages.push({ role: 'system', content: 'source-insert' });
  });

  const prompts = await waitForPreparation(controller, () =>
    prepareExtensionGeneration({
      source, helper, runtime: new ManagedExtensionRuntime(), rows, type: 'normal', text: 'current',
      signal: controller.signal, contextSize: 2048, resolvePrompts: registry.resolve,
    }));

  expect(sourceSawOriginalUser).toBe(true);
  expect(prompts.map(p => ({ content: p.content, depth: p.depth, native: Boolean(p.native) }))).toEqual([
    { content: 'helper-insert', depth: 2, native: false },
    { content: 'source-insert', depth: 0, native: true },
  ]);
});
