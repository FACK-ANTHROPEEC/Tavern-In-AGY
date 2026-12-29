import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDiagnostic, sanitizeDiagnostic } from '../src/core/runtime-diagnostics.js';
import {
  getRuntimeDiagnostics, recordDiagnostic, recordGenerationStage,
  recordScriptFailure, updateDiagnosticInventory,
} from '../src/ui/runtime-diagnostics.js';
import { createContextEventSource, ST_EVENT_TYPES } from '../src/ui/st-context.js';
import { beginExtensionCapture } from '../src/ui/compat/extension-effects.js';
import { callAppTool } from '../src/ui/app-rpc.js';

afterEach(() => {
  vi.restoreAllMocks();
  updateDiagnosticInventory(undefined);
});

describe('runtime diagnostic snapshots', () => {
  it('retains only the last 200 events in order and bounds the inventory separately', () => {
    for (let count = 0; count < 207; count++) recordDiagnostic({ source: 'ui', event: 'generation.sent', count });
    const events = getRuntimeDiagnostics();
    expect(events.map(row => row.count)).toEqual(Array.from({ length: 200 }, (_, i) => i + 7));
    const helpers = Array.from({ length: 55 }, (_, index) => ({
      index, enabled: index > 0, name: 'Helper ' + index, charLength: 8,
    }));
    updateDiagnosticInventory(undefined, helpers);
    expect(getRuntimeDiagnostics().slice(200)).toHaveLength(51);
    expect(getRuntimeDiagnostics().at(-1)).toMatchObject({ event: 'inventory.omitted', count: 4 });
    expect(getRuntimeDiagnostics().some(x => x.name === 'Helper 0')).toBe(false);
    updateDiagnosticInventory(undefined);
    expect(getRuntimeDiagnostics()).toEqual(events);
  });

  it('keeps positions and error class, never paths, payloads, credentials or dynamic names', () => {
    const stack = [
      'TypeError: PRIVATE_CHAT',
      '    at PRIVATE_NAME (https://private.invalid/?key=PRIVATE_KEY:21:4)',
      '    at C:\\Users\\PRIVATE_USER\\addon.js:19:33',
      '    at PRIVATE_URL (blob:https://example.invalid/PRIVATE_PAIR:3:17)',
    ].join('\n');
    const entry = createDiagnostic({
      source: 'extension', event: 'runGenerationInterceptors', level: 'error',
      name: 'Bearer PRIVATE_TOKEN', error: { name: 'TypeError', message: 'PRIVATE_BODY', stack },
    });
    expect(entry).toMatchObject({ errorType: 'TypeError', stack: ['21:4', '19:33', '3:17'] });
    const stored = sanitizeDiagnostic({ ...entry, url: 'PRIVATE_URL', apiKey: 'PRIVATE',
      stack: [...entry.stack!, 'PRIVATE'], count: Infinity, action: 'sk-PRIVATE_KEY', reason: 'PRIVATE chat' });
    expect(stored).toEqual(entry);
    expect(JSON.stringify(stored)).not.toMatch(/PRIVATE|https|Users|apiKey/);
    for (const name of ['sk-PRIVATE', 'key=PRIVATE', '配对码 123456', 'C:\\PRIVATE\\file', 'PRIVATE\ntext']) {
      expect(createDiagnostic({ source: 'helper', event: 'enabled', name }).name).toBe('[redacted]');
    }
    expect(sanitizeDiagnostic({ ...entry, at: 9e15 })).toBeUndefined();
    expect(sanitizeDiagnostic({ ...entry, event: 'PRIVATE content' })).toBeUndefined();
    expect(sanitizeDiagnostic({ ...entry, source: 'PRIVATE' })).toBeUndefined();
  });

  it('records a real listener failure with its owner without changing dispatch', async () => {
    const source = createContextEventSource();
    const owner = beginExtensionCapture('sample');
    source.on(ST_EVENT_TYPES.GENERATION_STARTED, () => { throw new TypeError('PRIVATE_CHAT'); });
    owner.finish();
    const next = vi.fn();
    source.on(ST_EVENT_TYPES.GENERATION_STARTED, next);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await source.emit(ST_EVENT_TYPES.GENERATION_STARTED, 'PRIVATE_EVENT_ARGS');
    expect(next).toHaveBeenCalledOnce();
    const row = getRuntimeDiagnostics().at(-1);
    expect(row).toMatchObject({ event: 'generation_started', name: 'sample', reason: 'listener_error', errorType: 'TypeError' });
    owner.dispose();
    source.on('PRIVATE_EVENT', () => { throw 'PRIVATE_ERROR'; });
    await source.emit('PRIVATE_EVENT');
    expect(getRuntimeDiagnostics().at(-1)?.event).toBe('custom_event');
    expect(JSON.stringify(getRuntimeDiagnostics().slice(-2))).not.toContain('PRIVATE');
  });

  it('reports only registered helper names, structured diff counts and failed RPC metadata', async () => {
    updateDiagnosticInventory(undefined, [{ name: '演示助手', enabled: true, index: 0, charLength: 120 }]);
    recordScriptFailure('演示助手', 'SyntaxError: PRIVATE\n    at source:9:2');
    recordScriptFailure('PRIVATE_SPOOFED_NAME', 'PRIVATE');
    recordGenerationStage('diffInterceptorChat', { source: 'extension', beforeCount: 4, count: 3, reason: 'missing_or_changed' });
    const error = new Error('PRIVATE_FAILURE');
    const client = { callServerTool: async () => { throw error; } };
    await expect(callAppTool(client, 'story_app_bootstrap', { text: 'PRIVATE_INPUT' })).rejects.toBe(error);
    const result = { isError: true, content: [{ type: 'text' as const, text: 'PRIVATE_RESPONSE' }] };
    expect(await callAppTool({ callServerTool: async () => result }, 'story_app_get_story')).toBe(result);
    const rows = getRuntimeDiagnostics().slice(-6);
    expect(rows[0]).toMatchObject({ name: '演示助手', errorType: 'SyntaxError', stack: ['9:2'] });
    expect(rows[1]).not.toHaveProperty('name');
    expect(rows[2]).toMatchObject({ beforeCount: 4, count: 3, reason: 'missing_or_changed', level: 'error' });
    expect(rows[3]).toMatchObject({ action: 'story_app_bootstrap', reason: 'transport' });
    expect(rows[4]).toMatchObject({ action: 'story_app_get_story', reason: 'error_result' });
    expect(JSON.stringify(rows)).not.toContain('PRIVATE');
  });

  it('never rethrows an exception from a third-party error getter', () => {
    const error = { get stack() { throw Error('PRIVATE'); } };
    expect(createDiagnostic({ source: 'helper', event: 'script.failed', error })).toMatchObject({ errorType: 'Error' });
  });
});
