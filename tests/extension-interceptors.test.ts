import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TavernStorage } from '../src/core/storage.js';
import type { ManagedExtensionInfo } from '../src/core/types.js';
import { beginExtensionCapture, hasExtensionCapture, trackExtensionEffect } from '../src/ui/compat/extension-effects.js';
import { diffInterceptorChat } from '../src/ui/compat/extension-interceptors.js';
import { ManagedExtensionRuntime, type ExtensionHost } from '../src/ui/compat/extension-lifecycle.js';

function ext(id: string, patch: Partial<ManagedExtensionInfo> = {}): ManagedExtensionInfo {
  return {
    id, displayName: id, version: '1', enabled: true, jsFile: 'index.js', sizeBytes: 1,
    generateInterceptor: 'p2_' + id, ...patch,
  };
}

const runtime = new ManagedExtensionRuntime();
let moduleId = 0;
function fixture(sources: Record<string, string>): ExtensionHost {
  return {
    origin: 'https://local.test', beginExtensionCapture, publish: vi.fn(), ready: async () => {},
    // 浏览器每次激活有独立的 Blob URL。Node 以源码生成 data URL，需要避免跨用例复用 ESM 缓存。
    readModules: async id => ({ modules: { 'index.js': sources[id] + '\n// test module ' + ++moduleId } }),
  };
}

afterEach(() => {
  runtime.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SillyTavern generate_interceptor', () => {
  it('preserves final mixed-role order and uses saved rows for depth across both event phases', () => {
    const user = { role: 'user', content: 'input' };
    const system = { role: 'system', content: 'from interceptor' };
    const result = diffInterceptorChat(
      [system, user],
      [system, { role: 'assistant', content: 'added later' }, { ...user, content: 'input suffix' }],
      'completion', [user],
    );
    expect(result.prompts).toMatchObject([
      { content: 'from interceptor', depth: 1, should_scan: true, preserveOrder: true },
      { content: 'added later', depth: 1, should_scan: false, preserveOrder: true },
      { content: 'suffix', depth: 0, should_scan: false, preserveOrder: true },
    ]);
  });

  it('reads the ST manifest field, prefers it to the alternate spelling and ignores invalid declarations', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-interceptor-'));
    try {
      const storage = new TavernStorage(dir);
      const install = (manifest: object) => storage.installManagedExtensionFiles([
        { name: 'manifest.json', content: JSON.stringify({ id: 'phase-two', js: 'index.js', ...manifest }) },
        { name: 'index.js', content: 'export const value = 1' },
      ]).info;
      expect(install({ generate_interceptor: ' callback ', generation_interceptor: 'wrong' }).generateInterceptor).toBe('callback');
      expect(install({ generation_interceptor: 'alias' }).generateInterceptor).toBe('alias');
      expect(install({ generate_interceptor: true }).generateInterceptor).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('awaits in manifest order, isolates failures and shares only the temporary chat among callbacks', async () => {
    const host = fixture({
      a: `globalThis.p2_a = async (chat, size, abort, type) => {
        await Promise.resolve();
        chat[0].variables[0].n++;
        chat[0].mes += ' ' + [chat[0].index, chat[0].original_mes, size, type].join('/');
      }`,
      b: 'globalThis.p2_b = () => { throw Error("test") }',
      c: `globalThis.p2_c = chat => chat.unshift({ is_system: true, mes: 'n=' + chat[0].variables[0].n })`,
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runtime.reconcile([ext('c', { loadingOrder: 10 }), ext('b'), ext('a', { dependencies: ['c'] })], true, host);
    const rows = [{ mes: 'hidden', is_system: true }, { mes: 'hello', is_user: true, variables: [{ n: 1 }], fn() {} }];
    const onError = vi.fn();
    const result = await runtime.runGenerationInterceptors(rows, 8192, 'swipe', undefined, onError);
    expect(error).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith('b', expect.any(Error));
    expect(result.aborted).toBe(false);
    expect(result.chat).toHaveLength(2);
    expect(result.prompts).toMatchObject([
      { role: 'system', depth: 1, content: 'n=2', native: true, should_scan: true, position: 'in_chat' },
      { role: 'user', depth: 0, content: '0/hello/8192/swipe', native: true },
    ]);
    expect(rows[1]).toMatchObject({ mes: 'hello', variables: [{ n: 1 }] });
    expect(rows[1]).not.toHaveProperty('index');
  });

  it.each([true, false])('discards pending prompts on abort(%s), stopping only when immediate', async immediate => {
    const next = vi.fn();
    vi.stubGlobal('nextInterceptor', next);
    const host = fixture({
      a: 'globalThis.p2_a = (chat, _, abort) => { chat.push({mes: "ignore"}); abort(' + immediate + ') }',
      b: 'globalThis.p2_b = globalThis.nextInterceptor',
    });
    await runtime.reconcile([ext('a'), ext('b')], true, host);
    expect(await runtime.runGenerationInterceptors([], 20, 'normal')).toMatchObject({ aborted: true, prompts: [] });
    expect(next).toHaveBeenCalledTimes(immediate ? 0 : 1);
  });

  it('disposes scoped effects and globals on failed activation, disable, global shutdown and unload', async () => {
    const cleanup = vi.fn();
    const previous = vi.fn();
    vi.stubGlobal('p2_a', previous);
    vi.stubGlobal('addEffect', () => trackExtensionEffect(cleanup));
    const host = fixture({
      a: 'globalThis.p2_a = () => globalThis.addEffect(); export function stop(){}',
      b: 'globalThis.p2_b = () => {}; throw Error("activation failed")',
    });
    const list = [ext('a', { hooks: { disable: 'stop' } }), ext('b')];
    await runtime.reconcile(list, true, host);
    expect(globalThis).not.toHaveProperty('p2_b');
    expect(runtime.hasGenerationInterceptors()).toBe(true);
    await runtime.runGenerationInterceptors([], 30, 'continue');
    const disabled = runtime.reconcile([ext('a', { enabled: false })], true, host);
    expect(runtime.hasGenerationInterceptors()).toBe(false);
    await disabled;
    expect(globalThis).toHaveProperty('p2_a', previous);
    expect(cleanup).toHaveBeenCalledOnce();
    await runtime.reconcile(list, true, host);
    expect(runtime.hasGenerationInterceptors()).toBe(true);
    expect(globalThis).not.toHaveProperty('p2_a', previous);
    await runtime.reconcile(list, false, host);
    expect(runtime.hasGenerationInterceptors()).toBe(false);
    expect(globalThis).toHaveProperty('p2_a', previous);
    await runtime.reconcile(list, true, host);
    runtime.dispose();
    expect(globalThis).toHaveProperty('p2_a', previous);
  });

  it.each(['cancel', 'disable'])('releases a pending callback on %s without leaking effects into another turn', async action => {
    const controller = new AbortController();
    const host = fixture({ a: 'globalThis.p2_a = () => new Promise(() => {})' });
    await runtime.reconcile([ext('a')], true, host);
    const pending = runtime.runGenerationInterceptors([], 20, 'normal', controller.signal);
    expect(hasExtensionCapture()).toBe(true);
    if (action === 'cancel') controller.abort();
    else await runtime.reconcile([], false, host);
    expect(await pending).toEqual({ aborted: true, chat: [], prompts: [] });
    expect(hasExtensionCapture()).toBe(false);
  });

  it('releases an unused APP_READY callback without overwriting a later assignment', async () => {
    vi.stubGlobal('p2_b', undefined);
    const host = fixture({ a: 'export const init = true', b: 'globalThis.p2_b = () => {}' });
    host.ready = async () => { vi.stubGlobal('p2_a', vi.fn()); };
    await runtime.reconcile([ext('a'), ext('b')], true, host);
    const other = vi.fn();
    vi.stubGlobal('p2_b', other);
    await runtime.reconcile([], false, host);
    expect(globalThis).not.toHaveProperty('p2_a');
    expect(globalThis).toHaveProperty('p2_b', other);
  });

  it('drops a late async result on cancellation without running later callbacks, and starts fresh on retry', async () => {
    let release!: () => void;
    const next = vi.fn();
    vi.stubGlobal('nextInterceptor', next);
    vi.stubGlobal('delayInterceptor', new Promise<void>(resolve => { release = resolve; }));
    const host = fixture({
      a: 'globalThis.p2_a = async chat => { await globalThis.delayInterceptor; chat.push({ mes: "once" }); }',
      b: 'globalThis.p2_b = globalThis.nextInterceptor',
    });
    await runtime.reconcile([ext('a'), ext('b')], true, host);
    const controller = new AbortController();
    const pending = runtime.runGenerationInterceptors([], 20, 'normal', controller.signal);
    controller.abort();
    const stopped = await pending;
    release();
    await Promise.resolve();
    expect(stopped).toEqual({ aborted: true, chat: [], prompts: [] });
    expect(next).not.toHaveBeenCalled();
    const retry = await runtime.runGenerationInterceptors([], 20, 'swipe');
    expect(retry.prompts.map(prompt => prompt.content)).toEqual(['once']);
    expect(next).toHaveBeenCalledOnce();
  });

  it('leaves snapshot getters alone when only completion events need the text', async () => {
    const rows = [{ mes: 'text', is_user: true, get variables() { throw Error('expensive snapshot'); } }];
    const result = await runtime.runGenerationInterceptors(rows, 20, 'normal');
    expect(result.chat).toMatchObject([{ mes: 'text', is_user: true }]);
    expect(result.prompts).toEqual([]);
  });
});

describe('temporary generation chat diff', () => {
  const a = { role: 'user', content: 'A' };
  const b = { role: 'assistant', content: 'B' };
  it('places wrappers on both sides of a saved row while counting only real floors for depth', () => {
    const system = { role: 'system', content: 'inserted' };
    const first = { ...a, content: 'one A two' };
    const after = [{ ...system, content: 'before inserted after' }, { ...a, content: 'three one A two four' }, b];
    const result = diffInterceptorChat([system, first, b], after, 'completion', [a, b]);
    expect(result.prompts).toMatchObject([
      { content: 'before', depth: 2, should_scan: false },
      { content: 'inserted', depth: 2, should_scan: true },
      { content: 'after', depth: 2, should_scan: false },
      { content: 'three', depth: 2, should_scan: false },
      { content: 'one', depth: 2, should_scan: true },
      { content: 'two', depth: 1, should_scan: true },
      { content: 'four', depth: 1, should_scan: false },
    ]);
    expect(new Set(result.prompts.map(p => p.id)).size).toBe(7);
    expect(diffInterceptorChat([a], [first]).prompts).toMatchObject([
      { content: 'one', depth: 1, should_scan: true }, { content: 'two', depth: 0, should_scan: true },
    ]);
  });
  it('still rejects a change in the middle of a preserved row', () => {
    const result = diffInterceptorChat([{ role: 'user', content: 'word' }], [{ role: 'user', content: 'wo!rd' }]);
    expect(result.unsupported).toMatch(/AGY/);
    expect(result.prompts).toEqual([]);
  });
  it('anchors repeated rows and wrapped messages even if a shorter insertion resembles a cleaned copy', () => {
    const user = (content: string) => ({ role: 'user', content });
    const side = [user('part'), user('prefix part one'), user('part one')];
    const original = [user('part one'), user('part one')];
    const changes = diffInterceptorChat(original, original, 'completion', undefined,
      { messages: side, originals: new Map() });
    expect(changes.prompts).toMatchObject([
      { content: 'part', depth: 2 }, { content: 'prefix', depth: 2 },
    ]);
  });
  it('anchors in-place cleanup when an identical copy was inserted on the other side of the row', () => {
    const original = [{ role: 'assistant', content: 'original' }];
    const row = { role: 'assistant', content: 'orig' };
    const changes = diffInterceptorChat(original, original, 'completion', undefined,
      { messages: [row, ...original], originals: new Map([[row, 0]]) });
    expect(changes.prompts).toMatchObject([{ content: 'original', depth: 0 }]);
  });
  it('distinguishes insertions with a shared prefix from suffixes, including repeated messages and text parts', () => {
    const extra = { role: 'user', content: 'A inserted' };
    const suffix = { role: 'assistant', content: [{ type: 'text', text: 'B' }, { type: 'text', text: ' added' }] };
    const result = diffInterceptorChat([a, a, b], [a, extra, a, suffix], 'completion');
    expect(result.prompts).toMatchObject([
      { id: 'completion-1', role: 'user', content: 'A inserted', depth: 2, should_scan: false, native: true },
      { id: 'completion-3', role: 'assistant', content: 'added', depth: 0, should_scan: false, native: true },
    ]);
  });
  it.each([
    { after: [a] }, { after: [b, a] }, { after: [a, { ...b, content: 'replacement' }] },
    { after: [a, { ...b, role: 'user' }] }, { after: [a, b, { role: 'user', content: [{ type: 'image' }] }] },
  ])('rejects non-additive edits without returning partial prompts ($after)', ({ after }) => {
    const result = diffInterceptorChat([a, b], [{ role: 'system', content: 'inserted' }, ...after]);
    expect(result.unsupported).toBeTruthy();
    expect(result.prompts).toEqual([]);
  });
});
