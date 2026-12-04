import vm from 'node:vm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { createContextEventSource, createFunctionToolRegistry } from '../src/ui/st-context';
import { buildHelperScriptsStageHtml, buildSandboxedSrcDoc } from '../src/ui/sandbox-shim';

describe('SillyTavern FunctionTool / ToolManager shim', () => {
  it('registers, exposes toFunctionOpenAI, checks canPerformToolCalls, and unregisters in place', () => {
    let settings: Record<string, unknown> = {};
    const registry = createFunctionToolRegistry(() => settings);
    const toolsRef = registry.ToolManager.tools;

    expect(toolsRef).toEqual([]);
    expect(registry.canPerformToolCalls('normal')).toBe(true);
    expect(registry.canPerformToolCalls('regenerate')).toBe(true);
    expect(registry.canPerformToolCalls('swipe')).toBe(true);
    expect(registry.canPerformToolCalls('quiet')).toBe(false);
    expect(registry.canPerformToolCalls('impersonate')).toBe(false);
    expect(registry.canPerformToolCalls('continue')).toBe(false);

    settings = { function_calling: false };
    expect(registry.canPerformToolCalls('normal')).toBe(false);
    settings = { function_calling: true };

    const registered = registry.registerFunctionTool({
      name: 'wave_context_reference',
      description: 'Reference context',
      parameters: { type: 'object', properties: { acknowledged: { type: 'boolean' } } },
      displayName: '浪潮资料（无需调用）',
      shouldRegister: () => false,
    });

    expect(registry.ToolManager.tools).toBe(toolsRef);
    expect(toolsRef).toHaveLength(1);
    expect(registered.toFunctionOpenAI()).toEqual({
      type: 'function',
      function: {
        name: 'wave_context_reference',
        description: 'Reference context',
        parameters: { type: 'object', properties: { acknowledged: { type: 'boolean' } } },
      },
    });

    registry.unregisterFunctionTool('wave_context_reference');
    expect(registry.ToolManager.tools).toBe(toolsRef);
    expect(toolsRef).toHaveLength(0);

    registry.registerFunctionTool({ name: 'temp_tool' });
    expect(toolsRef).toHaveLength(1);
    registry.clear();
    expect(toolsRef).toHaveLength(0);
  });

  it('forwards ToolManager and registerFunctionTool through SillyTavern.getContext in the helper stage', () => {
    const posted: Array<Record<string, unknown>> = [];
    const windowEvents = new EventTarget();
    const documentEvents = new EventTarget();
    const eventSource = createContextEventSource();
    const registry = createFunctionToolRegistry(() => ({ custom_prompt_post_processing: '' }));
    const parent = {
      postMessage: (msg: Record<string, unknown>) => posted.push(structuredClone(msg)),
      SillyTavern: {
        getContext: () => ({
          eventSource,
          chatCompletionSettings: { custom_prompt_post_processing: '' },
          ...registry,
        }),
      },
    };
    const frame = vm.createContext({
      parent,
      document: Object.assign(documentEvents, { readyState: 'loading', baseURI: 'https://pane.example/', body: null }),
      fetch: vi.fn(async () => new Response('ok')),
      Headers, Response, Request, URL, console, setTimeout, clearTimeout,
      addEventListener: windowEvents.addEventListener.bind(windowEvents),
    });
    frame.window = frame;

    const html = buildSandboxedSrcDoc(
      buildHelperScriptsStageHtml([
        {
          id: 'wave-check',
          name: 'wave-check',
          enabled: true,
          content: `
            const ctx = window.SillyTavern.getContext();
            if (!ctx || typeof ctx.registerFunctionTool !== 'function' || typeof ctx.unregisterFunctionTool !== 'function' || typeof ctx.canPerformToolCalls !== 'function' || !Array.isArray(ctx.ToolManager?.tools)) {
              throw new Error('missing ToolManager interface');
            }
            ctx.registerFunctionTool({
              name: 'wave_context_reference',
              description: 'ok',
              parameters: { type: 'object', properties: {} },
            });
            const found = ctx.ToolManager.tools.find(t => t.toFunctionOpenAI?.().function?.name === 'wave_context_reference');
            if (!found || !ctx.canPerformToolCalls('normal') || ctx.canPerformToolCalls('quiet')) {
              throw new Error('tool registration check failed');
            }
            window.__waveVerified = true;
          `,
        },
      ]),
      {
        widgetId: 'stage-wave',
        helperRuntime: true,
        charName: 'Char',
        userName: 'User',
        statData: {},
        storyTurns: [],
      },
    );

    for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(js).runInContext(frame);
    }

    expect(posted.filter((m) => m.type === 'tavern:scriptError')).toEqual([]);
    expect(frame.__waveVerified).toBe(true);
    expect(registry.ToolManager.tools).toHaveLength(1);
    registry.unregisterFunctionTool('wave_context_reference');
    expect(registry.ToolManager.tools).toHaveLength(0);
  });
});

describe('MCP paged worldbook serialization cache', () => {
  const client = new Client({ name: 'wb-cache-tests', version: '1' });
  let serverModule: typeof import('../src/agy/mcp-server.js');
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(fileURLToPath(new URL('./.wb-cache-data-', import.meta.url)));
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    vi.resetModules();
    serverModule = await import('../src/agy/mcp-server.js');
    const [host, app] = InMemoryTransport.createLinkedPair();
    await serverModule.server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });

  afterAll(async () => {
    await client.close();
    await serverModule?.server.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  }

  it('reuses serialized worldbook pages until mutated by save_worldinfo or replace_worldbook_entries', async () => {
    const imported = await call('story_app_import_card', {
      filename: 'big-wb.json',
      setActive: true,
      jsonText: JSON.stringify({
        name: 'Big WB',
        first_mes: 'open',
        character_book: {
          name: 'LargeBook',
          entries: [
            { id: 1, comment: 'Part 1', content: 'A'.repeat(120000), enabled: true },
            { id: 2, comment: 'Part 2', content: 'B'.repeat(120000), enabled: true },
          ],
        },
      }),
    });

    const baseArgs = { cardId: imported.config.activeCardId, bookName: 'LargeBook', format: 'native' };
    const worldInfoMod = await import('../src/core/world-info.js');
    const nativeSpy = vi.spyOn(worldInfoMod, 'nativeWorldInfo');
    const hashSpy = vi.spyOn(worldInfoMod, 'worldInfoRevision');

    const p0 = await call('story_app_get_worldbook', { ...baseArgs, offset: 0 });
    expect(p0.next).toBeGreaterThan(0);
    const p1 = await call('story_app_get_worldbook', { ...baseArgs, offset: p0.next, revision: p0.revision });
    const p2 = await call('story_app_get_worldbook', { ...baseArgs, offset: p1.next, revision: p0.revision });
    expect(p2.next).toBeNull();

    // Only page 0 converted and hashed the whole worldbook; pages 1 and 2 hit cache.
    expect(nativeSpy).toHaveBeenCalledTimes(1);
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const parsed = JSON.parse(p0.chunk + p1.chunk + p2.chunk);
    parsed.entries['1'].content = 'updated';
    const saved = await call('story_app_save_worldinfo', {
      bookName: 'LargeBook',
      cardId: imported.config.activeCardId,
      revision: p0.revision,
      jsonText: JSON.stringify(parsed),
    });
    expect(saved.revision).not.toBe(p0.revision);

    const fresh = await call('story_app_get_worldbook', { ...baseArgs, offset: 0 });
    expect(fresh.revision).toBe(saved.revision);
    expect(fresh.chunk).toContain('updated');

    nativeSpy.mockRestore();
    hashSpy.mockRestore();
  });
});
