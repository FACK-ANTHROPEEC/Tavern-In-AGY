import { expect, it, vi } from 'vitest';
import { createContextEventSource, ST_EVENT_TYPES as e } from '../src/ui/st-context';
import { prepareExtensionGeneration, waitForPreparation, type HelperGenerationBridge } from '../src/ui/compat/extension-generation';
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

function mixedTurn(onEvent: (event: string, payload: any) => void) {
  const { controller, source, registry } = createTurn();
  const rows = [{ mes: 'first (extra) line', is_user: false }, { mes: 'current', is_user: true }];
  const helper: HelperGenerationBridge = {
    begin: () => 1, cancel: vi.fn(), prompts: async () => [],
    emit: async (event, payload) => onEvent(event, payload),
  };
  const onDiagnostic = vi.fn();
  const prepare = () => prepareExtensionGeneration({
    source, helper, rows, runtime: new ManagedExtensionRuntime(), type: 'normal', text: 'current',
    signal: controller.signal, contextSize: 2048, resolvePrompts: registry.resolve, onDiagnostic,
  });
  return { source, rows, prepare, onDiagnostic };
}

it.each([true, false])('keeps helper cleanup local while preserving both sides’ additions (copy: %s)', async copy => {
  const observed: string[][] = [];
  const { source, prepare, rows } = mixedTurn((event, payload) => {
    if (event === e.CHAT_COMPLETION_PROMPT_READY) {
      if (copy) payload.chat = payload.chat.map((row: any) => ({ ...row }));
      payload.chat[0].content = 'first line';
      payload.chat.splice(1, 0, { role: 'system', content: 'helper insertion' });
    }
    if (event === e.CHAT_COMPLETION_SETTINGS_READY) {
      observed.push(payload.messages.map((m: any) => m.content));
      payload.messages.at(-1).content += ' helper suffix';
      if (copy) payload.messages = structuredClone(payload.messages);
    }
  });
  source.on(e.CHAT_COMPLETION_PROMPT_READY, (payload: any) => {
    observed.push(payload.chat.map((m: any) => m.content));
    payload.chat[0].content = 'extension prefix ' + payload.chat[0].content;
  });
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => {
    observed.push(request.messages.map((m: any) => m.content));
    request.messages.at(-1).content += ' extension suffix';
  });
  const prompts = await prepare();
  expect(observed).toEqual([
    ['first (extra) line', 'current'],
    ['first line', 'helper insertion', 'current'],
    ['extension prefix first (extra) line', 'current'],
  ]);
  expect(prompts).toMatchObject([
    { content: 'extension prefix', depth: 2 },
    { content: 'helper insertion', depth: 1 },
    { content: 'helper suffix', depth: 0 },
    { content: 'extension suffix', depth: 0 },
  ]);
  expect(new Set(prompts.map(p => p.id)).size).toBe(4);
  expect(rows.map(row => row.mes)).toEqual(['first (extra) line', 'current']);
});

it('ignores helper stripping in settings but still rejects the same destructive change by the extension', async () => {
  const { source, prepare, onDiagnostic } = mixedTurn((event, request) => {
    if (event === e.CHAT_COMPLETION_SETTINGS_READY) request.messages[0].content = 'first line';
  });
  const read = vi.fn();
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => read(request.messages[0].content));
  await expect(prepare()).resolves.toEqual([]);
  expect(read).toHaveBeenCalledWith('first (extra) line');
  source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => { request.messages[0].content = 'first line'; });
  await expect(prepare()).rejects.toThrow(/AGY/);
  expect(onDiagnostic).toHaveBeenCalledWith('diffInterceptorChat', {
    source: 'extension', beforeCount: 2, count: 2, reason: 'missing_or_changed',
  });
  expect(onDiagnostic.mock.calls.some(([stage]) => stage === e.GENERATION_STARTED)).toBe(true);
  expect(onDiagnostic.mock.calls.some(([stage]) => stage === e.CHAT_COMPLETION_SETTINGS_READY)).toBe(true);
  expect(JSON.stringify(onDiagnostic.mock.calls)).not.toContain('first');
});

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
