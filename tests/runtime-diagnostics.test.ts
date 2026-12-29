import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DIAGNOSTIC_ENTRIES,
  appendRuntimeDiagnostic,
  diagnosticLogPath,
  readRuntimeDiagnostics,
} from '../src/agy/runtime-diagnostics.js';
import { prepareExtensionGeneration, waitForPreparation } from '../src/ui/compat/extension-generation.js';
import { diffInterceptorChat } from '../src/ui/compat/extension-interceptors.js';
import { ManagedExtensionRuntime } from '../src/ui/compat/extension-lifecycle.js';
import { createExtensionPromptRegistry } from '../src/ui/compat/extension-prompts.js';
import { ST_EVENT_TYPES as e, createContextEventSource } from '../src/ui/st-context.js';

describe('runtime diagnostics log', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-diag-'));
    dirs.push(dir);
    return dir;
  }

  it('appends bounded JSONL entries and caps retention at MAX_DIAGNOSTIC_ENTRIES', () => {
    const dir = tempDir();
    for (let i = 0; i < MAX_DIAGNOSTIC_ENTRIES + 5; i++) {
      const res = appendRuntimeDiagnostic(dir, {
        category: 'test',
        message: `msg-${i}`,
        detail: { seq: i },
      });
      expect(res.ok).toBe(true);
    }
    expect(fs.existsSync(diagnosticLogPath(dir))).toBe(true);
    const all = readRuntimeDiagnostics(dir, MAX_DIAGNOSTIC_ENTRIES);
    expect(all).toHaveLength(MAX_DIAGNOSTIC_ENTRIES);
    expect(all[0].message).toBe('msg-5');
    expect(all.at(-1)?.message).toBe(`msg-${MAX_DIAGNOSTIC_ENTRIES + 4}`);

    const recent = readRuntimeDiagnostics(dir, 3);
    expect(recent.map(r => r.message)).toEqual([
      `msg-${MAX_DIAGNOSTIC_ENTRIES + 2}`,
      `msg-${MAX_DIAGNOSTIC_ENTRIES + 3}`,
      `msg-${MAX_DIAGNOSTIC_ENTRIES + 4}`,
    ]);
  });

  it('attaches structured diff diagnostics when diffInterceptorChat rejects an edit', () => {
    const diff = diffInterceptorChat(
      [{ role: 'assistant', content: 'Hello world' }, { role: 'user', content: 'hi' }],
      [{ role: 'assistant', content: 'Hello world' }, { role: 'user', content: 'replaced' }],
      'completion',
    );
    expect(diff.unsupported).toBeTruthy();
    expect(diff.diagnostic).toMatchObject({
      idPrefix: 'completion',
      beforeLen: 2,
      afterLen: 2,
      preservedMatched: false,
    });
    const rows = (diff.diagnostic as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows[0]).toMatchObject({ index: 0, role: 'assistant', matched: true });
    expect(rows[1]).toMatchObject({ index: 1, role: 'user', matched: false, oldLen: 2, newLen: 8, diffAt: 0 });
  });

  it('reports listener counts and diff detail via onDiagnostic when extension generation fails', async () => {
    const source = createContextEventSource();
    const registry = createExtensionPromptRegistry();
    const controller = new AbortController();
    const onDiagnostic = vi.fn();
    source.on(e.CHAT_COMPLETION_SETTINGS_READY, (request: any) => {
      request.messages[1].content = 'mutated';
    });

    await expect(waitForPreparation(controller, () =>
      prepareExtensionGeneration({
        source,
        runtime: new ManagedExtensionRuntime(),
        rows: [{ mes: 'greeting', is_user: false }, { mes: 'current', is_user: true }],
        type: 'normal',
        text: 'current',
        contextSize: 2048,
        signal: controller.signal,
        resolvePrompts: registry.resolve,
        onDiagnostic,
      }))).rejects.toThrow(/AGY/);

    expect(onDiagnostic).toHaveBeenCalledOnce();
    expect(onDiagnostic.mock.calls[0][0]).toMatchObject({
      category: 'extension-generation',
      detail: {
        phase: 'completion',
        type: 'normal',
        hasHelper: false,
        listenerCounts: {
          [e.CHAT_COMPLETION_SETTINGS_READY]: 1,
        },
        diff: {
          idPrefix: 'completion',
          beforeLen: 2,
          afterLen: 2,
        },
      },
    });
  });
});
