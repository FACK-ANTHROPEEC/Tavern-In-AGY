import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { initEjsSandbox, renderEjsTemplate } from '../src/core/ejs-engine.js';
import { parseCharacterCardJson } from '../src/core/card-parser.js';
import { parseSillyTavernChatJsonl } from '../src/core/st-chat-importer.js';
import {
  applyRewriteText,
  buildSimpleTargetPattern,
  compileRewritePlan,
  createDeterministicRewriteRng,
  expandRandomMacros,
  normalizeRewriteDocument,
  summarizeRewriteDocument,
  VERIDIS_REWRITE_COMPAT_VERSION,
  type RewriteDocument,
} from '../src/core/rewrite-engine.js';
import { BLOCKED_COMPANION_ACTIONS } from '../src/agy/companion-web.js';
import { commitStoryTurn } from '../src/agy/commit-turn.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { applyRegexScripts, sanitizeStaticHtml, splitFloorSegments } from '../src/core/regex-engine.js';
import { isHelperScriptImportJson, parseHelperScriptImportJson } from '../src/core/tavern-helper-compat.js';
import { buildSandboxedSrcDoc } from '../src/ui/sandbox-shim.js';
import {
  createAutoCardUpdaterBridge,
  createResilientPublicReadFetch,
  createStApiFetch,
  PUBLIC_READONLY_RETRY_HOSTS,
  resolveEffectiveHostBaseUrl,
  rewriteManagedExtensionModuleJs,
  rewriteStInternalModuleScript,
} from '../src/ui/st-api-proxy.js';
import {
  isChunkedRequestEnvelope,
  isChunkedResponseEnvelope,
  MCP_REQUEST_CHUNK_ACTION,
  MCP_RESPONSE_CHUNK_ACTION,
  McpRequestReassembler,
  McpResponseChunker,
  reassembleChunkedResponse,
  sliceBootstrapStoryTurns,
  splitParamsIntoRequestChunks,
} from '../src/core/mcp-response-chunker.js';
import { callAppTool, type AppRpcClient, type AppToolResult } from '../src/ui/app-rpc.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SillyTavern full compatibility upgrades', () => {
  beforeAll(async () => {
    await initEjsSandbox();
  });

  it('supports 2-arg getwi(book, title), nested EJS inside getwi, and structured scoped object getvar', () => {
    const lorebooks = [
      {
        id: 'ac8-wb',
        name: 'ACE COMBAT 8 世界书 2.2.3',
        scanDepth: 4,
        tokenBudget: 2048,
        recursiveScanning: false,
        maxRecursionSteps: 0,
        importedAt: new Date().toISOString(),
        entries: [
          {
            uid: '10',
            keys: ['k'],
            secondaryKeys: [],
            selective: false,
            selectiveLogic: 0 as const,
            constant: true,
            comment: '[数据] 作战',
            content: '当前机师=<%- getvar("ac8_pilot", { scope: "local", defaults: { callsign: "N/A" } }).callsign %>',
            enabled: true,
            order: 100,
            position: 'before_char' as const,
          },
          {
            uid: '11',
            keys: ['k2'],
            secondaryKeys: [],
            selective: false,
            selectiveLogic: 0 as const,
            constant: true,
            comment: '[剧情] 调度正文',
            content: '作战简报:<%- getwi("", "[数据] 作战") %>',
            enabled: true,
            order: 101,
            position: 'before_char' as const,
          },
        ],
      },
    ];

    const out = renderEjsTemplate(
      '<%- getwi("", "[剧情] 调度正文") %>|has=<%- hasvar("ac8_pilot", { scope: "local" }) %>|book=<%- getchatbook() %>',
      {
        statData: {},
        vars: {},
        scopedVariables: {
          chat: { ac8_pilot: { callsign: 'Raven-01', squad: 'Joker' } },
        },
        lorebooks,
        userName: '渡鸦',
      },
    );

    expect(out).toBe('作战简报:当前机师=Raven-01|has=true|book=ACE COMBAT 8 世界书 2.2.3');
  });

  it('preserves character-level tavern_helper.variables on card import (object and tuple shapes)', () => {
    const cardObj = parseCharacterCardJson({
      spec: 'chara_card_v3',
      data: {
        name: 'AC8',
        extensions: {
          tavern_helper: {
            scripts: [],
            variables: { ac8_mode: 'campaign', difficulty: 3 },
          },
        },
      },
    });
    expect(cardObj.tavernHelperVariables).toEqual({ ac8_mode: 'campaign', difficulty: 3 });

    const cardTuple = parseCharacterCardJson({
      spec: 'chara_card_v3',
      data: {
        name: 'TupleCard',
        extensions: {
          tavern_helper: [
            ['scripts', []],
            ['variables', { flag: true }],
          ],
        },
      },
    });
    expect(cardTuple.tavernHelperVariables).toEqual({ flag: true });
  });

  it('recovers chat_metadata.variables in parseSillyTavernChatJsonl', () => {
    const jsonl = [
      JSON.stringify({
        user_name: '渡鸦',
        character_name: '明日方舟',
        chat_metadata: { variables: { ac8_pilot: { name: 'Raven' }, step: 5 } },
      }),
      JSON.stringify({ name: '渡鸦', is_user: true, mes: '出发！' }),
      JSON.stringify({ name: '明日方舟', is_user: false, mes: '引擎启动。' }),
    ].join('\n');

    const res = parseSillyTavernChatJsonl(jsonl);
    expect(res.turns).toHaveLength(1);
    expect(res.chatVariables).toEqual({ ac8_pilot: { name: 'Raven' }, step: 5 });
  });

  it('runs Veridis-Rewrite programmatic rules while protecting MVU, CoT, and StatusPlaceHolder tags', () => {
    const doc: RewriteDocument = {
      activePreset: '测试集',
      scopeTagMode: 'protect',
      scopeTags: [
        { id: '1', startTag: '<UpdateVariable>', endTag: '</UpdateVariable>', enabled: true },
        { id: '2', startTag: '<think>', endTag: '</think>', enabled: true },
      ],
      presets: {
        测试集: {
          rules: [
            {
              name: '去AI味',
              enabled: true,
              subRules: [
                {
                  enabled: true,
                  mode: 'simple',
                  rewriteMode: 'program',
                  targets: ['{几不,微不}{可查,可察}{的,地}', '{不可,难以}{置疑,质疑}{的,地}'],
                  replacements: [''],
                },
                {
                  enabled: true,
                  mode: 'text',
                  rewriteMode: 'program',
                  targets: ['一抹'],
                  replacements: ['一丝'],
                },
                {
                  enabled: true,
                  mode: 'regex',
                  rewriteMode: 'program',
                  targets: ['/(\\S)了(\\S)/gu'],
                  replacements: ['$1着$2'],
                },
              ],
            },
          ],
        },
      },
    };

    const summary = summarizeRewriteDocument(doc);
    expect(summary.hasDocument).toBe(true);
    expect(summary.simpleCount).toBe(2);
    expect(summary.textTargetCount).toBe(1);
    expect(summary.regexCount).toBe(1);

    const plan = compileRewritePlan(doc);
    const input = [
      '<think>这里面几不可察地出现了一抹不可置疑的念头。</think>',
      '她几不可察地点了点头，嘴角露出一抹难以质疑的微笑。',
      '<UpdateVariable>_.set("描述", "几不可察地微笑");</UpdateVariable>',
      '<StatusPlaceHolderImpl/>',
    ].join('\n');

    const result = applyRewriteText(input, plan, { rng: () => 0 });
    expect(result.text).toContain('<think>这里面几不可察地出现了一抹不可置疑的念头。</think>');
    expect(result.text).toContain('<UpdateVariable>_.set("描述", "几不可察地微笑");</UpdateVariable>');
    expect(result.text).toContain('<StatusPlaceHolderImpl/>');
    expect(result.text).toContain('她点着点头，嘴角露出一丝微笑。');
    expect(result.replacements).toBeGreaterThanOrEqual(3);
  });

  it('matches Veridis-Rewrite v3.6.3 semantics: cleanse-inside, random macros, simple ?/{} escaping, scope groups, XML/HTML protection, and standalone preset import', () => {
    expect(VERIDIS_REWRITE_COMPAT_VERSION).toBe('3.6.3');
    expect(expandRandomMacros('{{random::轻声::低声}}说道{{random::。::……}}', () => 0.9)).toBe('低声说道……');
    expect(expandRandomMacros('{{random::单项}}')).toBe('单项');

    // v3.6.3 simple-mode `?` optional atom, literal `*?` guard, and `{a+b, c|d}` metacharacter escaping
    const simpleOptional = new RegExp(buildSimpleTargetPattern('微?微一笑'), 'gmu');
    expect('微微一笑'.match(simpleOptional)?.[0]).toBe('微微一笑');
    expect('微一笑'.match(simpleOptional)?.[0]).toBe('微一笑');
    const simpleEscaped = new RegExp(buildSimpleTargetPattern('{A+B, C|D}*?'), 'gmu');
    expect('A+B你好?'.match(simpleEscaped)?.[0]).toBe('A+B你好?');
    expect('AAAB你好?'.match(simpleEscaped)).toBeNull();

    // cleanse-inside mode must only rewrite inside closed tag bodies without corrupting tag delimiters
    const cleanseInsideDoc: RewriteDocument = {
      activePreset: 'v363',
      scopeTagMode: 'cleanse-inside',
      scopeTagGroups: [
        { id: 'grp-on', name: '启用组', enabled: true },
        { id: 'grp-off', name: '关闭组', enabled: false },
      ],
      scopeTags: [
        { id: 't1', startTag: '<story>', endTag: '</story>', enabled: true, groupId: 'grp-on' },
        { id: 't2', startTag: '<horea>', enabled: true, groupId: 'grp-on' },
        { id: 't3', startTag: '<ignored>', endTag: '</ignored>', enabled: true, groupId: 'grp-off' },
      ],
      aiRewrite: { protectXmlComments: true },
      presets: {
        v363: {
          rules: [
            {
              name: 'v363组',
              enabled: true,
              subRules: [
                {
                  enabled: true,
                  mode: 'text',
                  rewriteMode: 'program',
                  targets: ['story', '一抹'],
                  replacements: ['{{random::一丝::一缕}}'],
                },
              ],
            },
          ],
        },
      },
    };
    const summary = summarizeRewriteDocument(cleanseInsideDoc);
    expect(summary.compatVersion).toBe('3.6.3');
    expect(summary.scopeTagMode).toBe('cleanse-inside');
    expect(summary.protectXmlComments).toBe(true);
    expect(summary.scopeTagCount).toBe(2); // grp-off tag excluded

    const plan = compileRewritePlan(cleanseInsideDoc);
    expect(plan.scopeTags.some((t) => t.startTag === '<horaeevent>' && t.enabled)).toBe(true);
    const bodyInput = [
      '外部一抹不动。',
      '<story>内部一抹<!-- 注释内一抹不动 -->```html\n<div>一抹</div>\n```</story>',
      '<ignored>关闭分组内一抹不动</ignored>',
      '<horaeevent>迁移标签内一抹要改</horaeevent>',
      '<story>未闭合一抹应受保护',
    ].join('\n');
    const out = applyRewriteText(bodyInput, plan, { rng: () => 0 });
    expect(out.text).toContain('外部一抹不动。');
    expect(out.text).toContain('<story>内部一丝<!-- 注释内一抹不动 -->```html\n<div>一抹</div>\n```</story>');
    expect(out.text).toContain('<ignored>关闭分组内一抹不动</ignored>');
    expect(out.text).toContain('<horaeevent>迁移标签内一丝要改</horaeevent>');
    expect(out.text).toContain('<story>未闭合一抹应受保护');

    // Standalone v3.6.3 preset array & wrapped `__content__` imports normalize cleanly
    const standalone = normalizeRewriteDocument(
      { __content__: [{ name: '单预设导入', enabled: true, subRules: [{ enabled: true, mode: 'text', targets: ['旧词'], replacements: ['新词'] }] }] },
      { presetName: '导入集' },
    );
    expect(summarizeRewriteDocument(standalone).activePreset).toBe('导入集');
    expect(applyRewriteText('旧词测试', compileRewritePlan(standalone)).text).toBe('新词测试');
  });

  it('persists extension-settings.json, rewrite-rules.json, user-media, and managed extensions in TavernStorage', () => {
    const dir = makeTempDir('tavern-compat-store-');
    const storage = new TavernStorage(dir);

    storage.saveExtensionSettings({ ark_statusbar_settings: { theme: 'rhodes' }, btnManagerV7: { folded: true } });
    expect(storage.getExtensionSettings()).toEqual({
      ark_statusbar_settings: { theme: 'rhodes' },
      btnManagerV7: { folded: true },
    });

    storage.saveExtensionSettings({ twintail: { enabled: true } });
    expect(storage.getExtensionSettings()).toMatchObject({
      ark_statusbar_settings: { theme: 'rhodes' },
      twintail: { enabled: true },
    });

    const saved = storage.saveUserMedia('images', '../evil/../../avatar.png', Buffer.from('PNGDATA'));
    expect(saved.relativePath).toBe('user/media/images/avatar.png');
    expect(fs.existsSync(saved.fullPath)).toBe(true);
    expect(storage.deleteUserMedia('images', 'avatar.png')).toBe(true);

    // Managed extension discovery
    const extDir = path.join(dir, 'managed-extensions', 'st-yuzi-phone');
    fs.mkdirSync(path.join(extDir, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(extDir, 'manifest.json'),
      JSON.stringify({ display_name: 'Yuzi Phone', version: '2.3.0', js: 'dist/app.js', css: 'dist/app.css' }),
    );
    fs.writeFileSync(path.join(extDir, 'dist', 'app.js'), 'console.log("yuzi");');
    fs.writeFileSync(path.join(extDir, 'dist', 'app.css'), '.yuzi{display:block}');

    const listed = storage.listManagedExtensions();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: 'st-yuzi-phone', displayName: 'Yuzi Phone', enabled: false });
    const bundle = storage.getManagedExtensionAssets('st-yuzi-phone');
    expect(bundle?.js).toContain('yuzi');
    expect(bundle?.css).toContain('.yuzi');
  });

  it('exposes new global/chat worldbook, generation stop, saveChat, and slash APIs in sandbox-shim srcDoc', () => {
    const html = buildSandboxedSrcDoc('<div>ok</div>', {
      widgetId: 'w-compat',
      charName: '明日方舟',
      userName: '渡鸦',
      statData: {},
      worldbookNames: ['明日方舟v0.6', '明日方舟剧情世界书'],
      globalWorldbookNames: ['明日方舟剧情世界书'],
      chatWorldbookName: '对话世界书',
      lorebookSettings: { scan_depth: 6 },
    });
    for (const sym of [
      'getGlobalWorldbookNames',
      'rebindGlobalWorldbooks',
      'getChatWorldbookName',
      'rebindChatWorldbook',
      'getOrCreateChatWorldbook',
      'setLorebookSettings',
      'stopGenerationById',
      'stopAllGeneration',
      'saveChat',
      'saveChatConditional',
      'deleteLastMessage',
      'executeSlashCommandsWithOptions',
      'updateExtension',
      'registerMvuSchema',
      'AutoCardUpdaterAPI',
    ]) {
      expect(html).toContain(sym);
    }
  });

  it('intercepts ST REST endpoints via createStApiFetch and bridges TableDB via createAutoCardUpdaterBridge', async () => {
    let savedBook: { name: string; data: unknown } | null = null;
    const fakeOriginal = (async () => new Response('not-handled', { status: 404 })) as typeof fetch;
    const wrapped = createStApiFetch(
      fakeOriginal,
      {
        getApp: () => null,
        readWorldInfo: async (name) => (name === 'BookA' ? { entries: { '0': { comment: 'A' } } } : null),
        saveWorldInfo: async (name, data) => { savedBook = { name, data }; },
        getActiveCard: () => ({ id: 'ark', name: '明日方舟', description: 'desc' }),
        getChatSlots: () => [{ slotId: 'default', title: '主线', turnCount: 12 }],
        getChatBuffer: () => [{ name: '明日方舟', is_user: false, mes: 'hello' }],
      },
      'https://local.tavern/',
    );

    const wiGet = await wrapped('/api/worldinfo/get', { method: 'POST', body: JSON.stringify({ name: 'BookA' }) });
    expect(wiGet.status).toBe(200);
    expect(await wiGet.json()).toEqual({ entries: { '0': { comment: 'A' } } });

    const wiEdit = await wrapped('/api/worldinfo/edit', {
      method: 'POST',
      body: JSON.stringify({ name: 'BookA', data: { entries: {} } }),
    });
    expect(wiEdit.status).toBe(200);
    expect(savedBook).toEqual({ name: 'BookA', data: { entries: {} } });

    const chatsRes = await wrapped('/api/characters/chats', { method: 'POST', body: '{}' });
    expect(chatsRes.status).toBe(200);
    const chats = await chatsRes.json();
    expect(chats[0]).toMatchObject({ file_id: 'default', chat_items: 12 });

    const extUpd = await wrapped('/api/extensions/update', { method: 'POST', body: '{}' });
    expect(extUpd.status).toBe(200);
    expect((await extUpd.json()).unsupported).toBe(true);

    const bridge = createAutoCardUpdaterBridge({
      getApp: () => null,
      getCachedTables: () => [{ uid: 'sheet_1', name: '角色表', content: [['row_id', '姓名'], ['1', '阿米娅']] }],
    });
    expect(bridge.isReady()).toBe(true);
    expect(bridge.getTableByName('角色表')).toMatchObject({ uid: 'sheet_1', name: '角色表' });
    expect(bridge.getAllTables()).toHaveLength(1);
  });

  it('auto-chunks oversized MCP responses with UTF-8 fidelity and releases memory once read', async () => {
    const chunker = new McpResponseChunker({ thresholdBytes: 2048, chunkRawBytes: 900, ttlMs: 60_000 });

    const small = { content: [{ type: 'text' as const, text: 'ok' }], structuredContent: { hello: '世界' } };
    expect(chunker.maybeChunk(small)).toBe(small);
    expect(chunker.activeEntryCount).toBe(0);

    const largeText = '罗德岛干员档案✨🎉'.repeat(400);
    const large = {
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: { title: '明日方舟', payload: largeText, nested: [1, 2, { ok: true }] },
    };
    const wire = chunker.maybeChunk(large);
    const env = isChunkedResponseEnvelope(wire);
    expect(env).not.toBeNull();
    expect(env!.totalChunks).toBeGreaterThan(5);
    expect(chunker.activeEntryCount).toBe(1);

    // Every single chunk frame stays bounded well under threshold
    const restored = await reassembleChunkedResponse<typeof large>(env!, async (id, idx) => {
      const part = chunker.readChunk(id, idx);
      expect(Buffer.byteLength(JSON.stringify(part), 'utf8')).toBeLessThan(1500);
      return part;
    });
    expect(restored).toEqual(large);
    expect(chunker.activeEntryCount).toBe(0);
    expect(() => chunker.readChunk(env!.chunkId, 0)).toThrow();
  });

  it('transparently reassembles chunked story_app_call responses via callAppTool', async () => {
    const chunker = new McpResponseChunker({ thresholdBytes: 1024, chunkRawBytes: 600 });
    const bigResult = {
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: { big: '玉子手机数据🚀'.repeat(300) },
    };
    const maxWireBytes = { value: 0 };

    const mockApp: AppRpcClient = {
      async callServerTool({ name, arguments: args }) {
        expect(name).toBe('story_app_call');
        const action = args?.action as string;
        const params = (args?.params ?? {}) as Record<string, unknown>;
        const out =
          action === MCP_RESPONSE_CHUNK_ACTION
            ? { content: [], structuredContent: chunker.readChunk(String(params.chunkId), Number(params.index)) }
            : chunker.maybeChunk(bigResult);
        const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
        if (bytes > maxWireBytes.value) maxWireBytes.value = bytes;
        return out as Awaited<ReturnType<AppRpcClient['callServerTool']>>;
      },
    };

    const finalRes = await callAppTool(mockApp, 'story_app_get_card_frontend', { cardId: 'ark' });
    expect(maxWireBytes.value).toBeLessThan(1200);
    expect(finalRes).toEqual(bigResult);
  });

  it('slices heavy bootstrap storyTurns by byte budget while preserving 200-turn cap for short histories', () => {
    const shortTurns = Array.from({ length: 205 }, (_, i) => ({
      turnId: `s-${i + 1}`,
      narrative: `turn-${i + 1}`,
      statData: { v: i },
      mvuCommands: [{ op: 'set', i }],
    }));
    const shortRes = sliceBootstrapStoryTurns(shortTurns, 200, 900 * 1024);
    expect(shortRes.keptTurns).toHaveLength(200);
    expect(shortRes.earlierTurns).toHaveLength(5);
    expect(shortRes.keptTurns.at(-1)?.mvuCommands).toEqual([{ op: 'set', i: 204 }]);
    expect(shortRes.keptTurns[0]).not.toHaveProperty('statData');
    expect(shortRes.keptTurns[0]).not.toHaveProperty('mvuCommands');

    const heavyTurns = Array.from({ length: 50 }, (_, i) => ({
      turnId: `h-${i + 1}`,
      narrative: '甲'.repeat(30_000), // ~90 KB UTF-8 each
      statData: { big: true },
    }));
    const heavyRes = sliceBootstrapStoryTurns(heavyTurns, 200, 300 * 1024);
    expect(heavyRes.keptTurns.length).toBeGreaterThanOrEqual(1);
    expect(heavyRes.keptTurns.length).toBeLessThanOrEqual(4);
    expect(heavyRes.keptTurns.length + heavyRes.earlierTurns.length).toBe(50);
    expect(heavyRes.keptTurns.at(-1)?.turnId).toBe('h-50');
  });

  it('round-trips >300 KB bidirectional chunked requests/responses with every frame <= 350 KB and omits preset on receiptOnly replace_preset', async () => {
    const MAX_FRAME_BYTES = 350 * 1024;
    const bigContent = '双马尾预设长条目✨罗德岛终端协议🚀'.repeat(10_500); // > 450 KB UTF-8
    const bigPresetPayload = {
      name: 'GiantTwintailPreset',
      createIfMissing: true,
      receiptOnly: true,
      preset: {
        temperature: 0.95,
        prompts: [
          {
            identifier: 'main_heavy_prompt',
            name: '超长主系统提示词',
            role: 'system',
            content: bigContent,
            enabled: true,
          },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [{ identifier: 'main_heavy_prompt', enabled: true }],
          },
        ],
      },
    };

    // 1. Unit verification of splitParamsIntoRequestChunks + McpRequestReassembler
    const split = splitParamsIntoRequestChunks(bigPresetPayload);
    expect(split).not.toBeNull();
    expect(isChunkedRequestEnvelope(split!.envelope)).not.toBeNull();
    expect(split!.chunks.length).toBeGreaterThanOrEqual(2);

    const reassembler = new McpRequestReassembler();
    for (const chunk of split!.chunks) {
      expect(Buffer.byteLength(JSON.stringify(chunk), 'utf8')).toBeLessThanOrEqual(MAX_FRAME_BYTES);
      reassembler.writeChunk(chunk);
    }
    expect(reassembler.activeEntryCount).toBe(1);
    const reassembled = reassembler.consumeReassembled<typeof bigPresetPayload>(split!.envelope);
    expect(reassembled).toEqual(bigPresetPayload);
    expect(reassembler.activeEntryCount).toBe(0);

    // 2. End-to-end MCP transport verification via routeAppToolCalls + real mcp-server
    vi.resetModules();
    const dataDir = makeTempDir('tavern-bidir-chunk-');
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    const serverModule = await import('../src/agy/mcp-server.js');
    const client = new Client({ name: 'bidir-chunk-test', version: '1.0.0' });
    const [hostTransport, appTransport] = InMemoryTransport.createLinkedPair();

    let maxClientToServerBytes = 0;
    let maxServerToClientBytes = 0;
    let requestChunkFramesSeen = 0;
    let responseChunkFramesSeen = 0;

    const origAppSend = appTransport.send.bind(appTransport);
    appTransport.send = async (message, options) => {
      const serialized = JSON.stringify(message);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > maxClientToServerBytes) maxClientToServerBytes = bytes;
      if (serialized.includes(MCP_REQUEST_CHUNK_ACTION)) requestChunkFramesSeen += 1;
      return origAppSend(message, options);
    };

    const origHostSend = hostTransport.send.bind(hostTransport);
    hostTransport.send = async (message, options) => {
      const serialized = JSON.stringify(message);
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > maxServerToClientBytes) maxServerToClientBytes = bytes;
      if (serialized.includes('__tavernChunkedResponse')) responseChunkFramesSeen += 1;
      return origHostSend(message, options);
    };

    try {
      await serverModule.server.connect(hostTransport);
      await client.connect(appTransport);
      routeAppToolCalls(client);

      const replaceRes = await client.callTool({
        name: 'story_app_replace_preset',
        arguments: bigPresetPayload,
      });
      expect(replaceRes.isError).not.toBe(true);
      const replaceSc = replaceRes.structuredContent as Record<string, unknown>;
      expect(replaceSc.ok).toBe(true);
      expect(replaceSc.changed).toBe(true);
      expect(replaceSc.name).toBe('GiantTwintailPreset');
      expect(replaceSc).not.toHaveProperty('preset');
      expect(requestChunkFramesSeen).toBeGreaterThanOrEqual(2);

      // Load and fetch full preset (>450 KB) to exercise response auto-chunking on return path
      await client.callTool({
        name: 'story_app_load_preset_by_name',
        arguments: { name: 'GiantTwintailPreset' },
      });
      const fullRes = await client.callTool({
        name: 'story_app_get_preset_full',
        arguments: { name: 'in_use' },
      });
      expect(fullRes.isError).not.toBe(true);
      const fullSc = fullRes.structuredContent as { name: string; preset: { prompts: Array<{ content: string }> } };
      expect(fullSc.name).toBe('GiantTwintailPreset');
      expect(fullSc.preset.prompts.some((p) => p.content === bigContent)).toBe(true);
      expect(responseChunkFramesSeen).toBeGreaterThanOrEqual(1);

      // Verify dead 6.87 MB activePresetData payload is nulled out on card frontend
      const frontendRes = await client.callTool({
        name: 'story_app_get_card_frontend',
        arguments: {},
      });
      expect((frontendRes.structuredContent as Record<string, unknown>).activePresetData).toBeNull();

      expect(maxClientToServerBytes).toBeGreaterThan(200 * 1024);
      expect(maxClientToServerBytes).toBeLessThanOrEqual(MAX_FRAME_BYTES);
      expect(maxServerToClientBytes).toBeGreaterThan(200 * 1024);
      expect(maxServerToClientBytes).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    } finally {
      await client.close();
      await serverModule.server.close();
      vi.unstubAllEnvs();
    }
  });

  it('hits StoryLogStore revision LRU cache without caller array mutation pollution and invalidates on writes', () => {
    const dir = makeTempDir('tavern-storylog-cache-');
    const store = new StoryLogStore(dir);
    const storyKey = resolveStoryKey('ark-0185ed', 'default');

    const t1 = store.appendTurn(storyKey, {
      userMessage: '博士醒了',
      narrative: '阿米娅握住了你的手。',
      statData: { hp: 100 },
    });
    const t2 = store.appendTurn(storyKey, {
      userMessage: '查看终端',
      narrative: '罗德岛舰桥状态正常。',
      statData: { hp: 95 },
    });

    const readSpy = vi.spyOn(fs, 'readFileSync');
    try {
      // First read parses from disk once and populates revision cache
      const first = store.readTurns(storyKey);
      expect(first).toHaveLength(2);
      expect(readSpy).toHaveBeenCalledTimes(1);

      // Mutating the returned array must NOT pollute the internal cache
      first.reverse();
      first.push({ ...t1, turnId: 'polluted-turn' });
      first.splice(0, 1);

      // Subsequent readTurns, listSlots, and readSnapshots on unchanged revision hit cache (0 extra readFileSync)
      const second = store.readTurns(storyKey);
      expect(second.map((t) => t.turnId)).toEqual([t1.turnId, t2.turnId]);
      const slots = store.listSlots('ark-0185ed', 'default');
      expect(slots[0]?.turnCount).toBe(2);
      const snaps = store.readSnapshots(storyKey, [t1.turnId, t2.turnId]);
      expect(snaps.get(t2.turnId)).toEqual({ hp: 95 });
      expect(readSpy).toHaveBeenCalledTimes(1);

      // Appending a new turn invalidates cache and reflects updated data immediately
      const t3 = store.appendTurn(storyKey, {
        userMessage: '出发',
        narrative: '行动开始。',
        statData: { hp: 90 },
      });
      const afterAppendReadsBefore = readSpy.mock.calls.length;
      const third = store.readTurns(storyKey);
      expect(third.map((t) => t.turnId)).toEqual([t1.turnId, t2.turnId, t3.turnId]);
      expect(readSpy.mock.calls.length).toBe(afterAppendReadsBefore + 1);
      // Hit cache again after append
      expect(store.readTurns(storyKey)).toHaveLength(3);
      expect(readSpy.mock.calls.length).toBe(afterAppendReadsBefore + 1);

      // Editing a turn invalidates cache and serves updated narrative without stale entries
      store.editTurn(storyKey, t2.turnId, '罗德岛舰桥已进入战备状态。');
      const afterEdit = store.readTurns(storyKey);
      expect(afterEdit[1]?.narrative).toBe('罗德岛舰桥已进入战备状态。');
    } finally {
      readSpy.mockRestore();
    }
  });

  it('rewrites managed extension import.meta.url so relative URL resolution and bundle regex detection succeed', async () => {
    const sampleYuziBundleSource = [
      'export const resolvedParent = new URL("../", String(import.meta.url || "")).href;',
      'export const isSingleBundle = /\\/dist\\/yuzi-phone\\.bundle\\.js(?:[?#].*)?$/.test(import.meta.url);',
      'export const rawMetaUrl = import.meta.url;',
    ].join('\n');

    const rewrittenFallback = rewriteManagedExtensionModuleJs(
      sampleYuziBundleSource,
      { id: 'st-yuzi-phone', jsFile: './dist/yuzi-phone.bundle.js' },
      'null',
    );
    expect(rewrittenFallback.syntheticMetaUrl).toBe(
      'https://tavern.local/scripts/extensions/third-party/st-yuzi-phone/dist/yuzi-phone.bundle.js',
    );
    expect(rewrittenFallback.patchedJs).not.toMatch(/\bimport\.meta\.url\b/);

    // Execute patchedJs as a real ES module via data: URI (where native import.meta.url would have failed new URL("../", ...))
    const dataModuleUri = `data:text/javascript;base64,${Buffer.from(rewrittenFallback.patchedJs, 'utf8').toString('base64')}`;
    const mod = (await import(dataModuleUri)) as {
      resolvedParent: string;
      isSingleBundle: boolean;
      rawMetaUrl: string;
    };
    expect(mod.rawMetaUrl).toBe(
      'https://tavern.local/scripts/extensions/third-party/st-yuzi-phone/dist/yuzi-phone.bundle.js',
    );
    expect(mod.resolvedParent).toBe(
      'https://tavern.local/scripts/extensions/third-party/st-yuzi-phone/',
    );
    expect(mod.isSingleBundle).toBe(true);

    const rewrittenHttp = rewriteManagedExtensionModuleJs(
      sampleYuziBundleSource,
      { id: 'st-yuzi-phone', jsFile: '/dist/yuzi-phone.bundle.js' },
      'http://127.0.0.1:43123',
    );
    expect(rewrittenHttp.syntheticMetaUrl).toBe(
      'http://127.0.0.1:43123/scripts/extensions/third-party/st-yuzi-phone/dist/yuzi-phone.bundle.js',
    );

    // Also verify SPreset inline <script type="module"> relative SillyTavern import rewriting
    const spresetInlineModule = [
      'import { promptManager, MessageCollection, Message, sendOpenAIRequest } from "./scripts/openai.js";',
      'import { streamingProcessor, displayVersion } from "./script.js";',
      'export const check = { displayVersion, hasPrepare: typeof promptManager?.preparePrompt === "function", streamingProcessor };',
    ].join('\n');
    const patchedInline = rewriteStInternalModuleScript(spresetInlineModule);
    expect(patchedInline).not.toBeNull();
    const inlineMod = (await import(
      `data:text/javascript;base64,${Buffer.from(patchedInline!, 'utf8').toString('base64')}`
    )) as { check: { displayVersion: string; hasPrepare: boolean; streamingProcessor: unknown } };
    expect(inlineMod.check).toEqual({
      displayVersion: '1.13.5',
      hasPrepare: true,
      streamingProcessor: null,
    });
  });

  it('proxies /api/files list and /user/media/{files,images}/* reads while blocking path traversal and illegal filenames', async () => {
    vi.resetModules();
    const dataDir = makeTempDir('tavern-st-media-proxy-');
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    const serverModule = await import('../src/agy/mcp-server.js');
    const client = new Client({ name: 'st-media-proxy-test', version: '1.0.0' });
    const [hostTransport, appTransport] = InMemoryTransport.createLinkedPair();

    try {
      await serverModule.server.connect(hostTransport);
      await client.connect(appTransport);

      // Write a sensitive root file in dataDir to confirm traversal can never read it
      fs.writeFileSync(path.join(dataDir, 'secret-check.json'), '{"topSecret":true}', 'utf8');

      const appRpc: AppRpcClient = {
        callServerTool: async (params) =>
          (await client.callTool({
            name: params.name,
            arguments: params.arguments,
          })) as unknown as AppToolResult,
      };

      const fakeOriginal = (async () => new Response('unhandled', { status: 404 })) as typeof fetch;
      const stFetch = createStApiFetch(
        fakeOriginal,
        {
          getApp: () => appRpc,
          readWorldInfo: async () => null,
          saveWorldInfo: async () => {},
          getActiveCard: () => ({ id: 'ark', name: '明日方舟' }),
          getChatSlots: () => [],
          getChatBuffer: () => [],
        },
        'https://tavern.local/',
      );

      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);
      const jsonBytes = Buffer.from(JSON.stringify({ episode: 'EP15', bgm: 'babel' }), 'utf8');

      const verRes = await stFetch('https://tavern.local/version', { method: 'GET' });
      expect(verRes.status).toBe(200);
      expect((await verRes.json()).pkgVersion).toBe('1.13.5');

      const upImgRes = await stFetch('https://tavern.local/api/images/upload', {
        method: 'POST',
        body: JSON.stringify({
          name: 'cg_amiya.png',
          image: Buffer.from(pngBytes).toString('base64'),
        }),
      });
      expect(upImgRes.status).toBe(200);

      const upFileRes = await stFetch('https://tavern.local/api/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          name: 'ark_chapter_15.json',
          data: jsonBytes.toString('base64'),
        }),
      });
      expect(upFileRes.status).toBe(200);

      // List via /api/files and /api/images
      const listFilesRes = await stFetch('https://tavern.local/api/files', { method: 'GET' });
      expect(listFilesRes.status).toBe(200);
      const listedFiles = (await listFilesRes.json()) as Array<{
        name: string;
        path: string;
        size: number;
        type: string;
      }>;
      expect(listedFiles).toEqual([
        expect.objectContaining({
          name: 'ark_chapter_15.json',
          path: 'user/media/files/ark_chapter_15.json',
          size: jsonBytes.byteLength,
          type: 'file',
        }),
      ]);

      const listImagesRes = await stFetch('https://tavern.local/api/images/list', { method: 'POST' });
      expect(listImagesRes.status).toBe(200);
      const listedImages = (await listImagesRes.json()) as Array<{ name: string; path: string; size: number }>;
      expect(listedImages).toEqual([
        expect.objectContaining({
          name: 'cg_amiya.png',
          path: 'user/media/images/cg_amiya.png',
          size: pngBytes.byteLength,
        }),
      ]);

      // Read back exact bytes and Content-Type via /user/media/{images,files}/* and /user/files/*
      const readImgRes = await stFetch('https://tavern.local/user/media/images/cg_amiya.png', { method: 'GET' });
      expect(readImgRes.status).toBe(200);
      expect(readImgRes.headers.get('Content-Type')).toBe('image/png');
      expect(new Uint8Array(await readImgRes.arrayBuffer())).toEqual(pngBytes);

      const readFileRes = await stFetch('https://tavern.local/user/files/ark_chapter_15.json', { method: 'GET' });
      expect(readFileRes.status).toBe(200);
      expect(readFileRes.headers.get('Content-Type')).toBe('application/json');
      expect(Buffer.from(await readFileRes.arrayBuffer()).toString('utf8')).toBe(jsonBytes.toString('utf8'));

      // Missing file returns 404
      const missingRes = await stFetch('https://tavern.local/user/media/files/nonexistent.json', { method: 'GET' });
      expect(missingRes.status).toBe(404);

      // Path traversal & illegal filenames are strictly blocked at proxy AND backend layers
      for (const evilUrl of [
        'https://tavern.local/user/media/files/../secret-check.json',
        'https://tavern.local/user/media/files/%2e%2e%2fsecret-check.json',
        'https://tavern.local/user/media/files/..%5csecret-check.json',
        'https://tavern.local/user/media/files/sub%2fnested.json',
      ]) {
        const blocked = await stFetch(evilUrl, { method: 'GET' });
        expect(blocked.status).toBe(400);
      }

      const directTraversal = await callAppTool(appRpc, 'story_app_st_media', {
        action: 'read',
        kind: 'files',
        filename: '../secret-check.json',
      });
      expect(directTraversal?.isError).toBe(true);

      const disallowedExt = await callAppTool(appRpc, 'story_app_st_media', {
        action: 'read',
        kind: 'files',
        filename: 'payload.exe',
      });
      expect(disallowedExt?.isError).toBe(true);
    } finally {
      await client.close();
      await serverModule.server.close();
      vi.unstubAllEnvs();
    }
  });

  it('blocks sibling-prefix directory escapes in managed extension manifests', () => {
    const dir = makeTempDir('tavern-ext-escape-');
    const storage = new TavernStorage(dir);
    const extDir = path.join(dir, 'managed-extensions', 'foo');
    const siblingEvilDir = path.join(dir, 'managed-extensions', 'foo-evil');
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(siblingEvilDir, { recursive: true });
    fs.writeFileSync(path.join(siblingEvilDir, 'evil.js'), 'console.log("pwned");', 'utf8');
    fs.writeFileSync(path.join(siblingEvilDir, 'evil.css'), 'body{}', 'utf8');
    fs.writeFileSync(
      path.join(extDir, 'manifest.json'),
      JSON.stringify({
        display_name: 'Prefix Escape Probe',
        js: '../foo-evil/evil.js',
        css: '../foo-evil/evil.css',
      }),
      'utf8',
    );

    expect(storage.listManagedExtensions()).toEqual([]);
    expect(storage.getManagedExtensionAssets('foo')).toBeNull();
  });

  it('blocks newly added desktop-privileged ST actions on the remote Companion Web RPC endpoint', () => {
    for (const action of [
      'story_app_managed_extension',
      'story_app_st_media',
      'story_app_save_extension_settings',
      'story_app_merge_card_attributes',
    ]) {
      expect(BLOCKED_COMPANION_ACTIONS.has(action)).toBe(true);
    }
  });

  it('keeps random rewrite choices identical across narrative and displayNarrative on commit', async () => {
    const dir = makeTempDir('tavern-rewrite-sync-');
    const storage = new TavernStorage(dir);
    const storyLog = new StoryLogStore(dir);
    storage.saveConfig({
      enabled: true,
      rewriteEngine: { enabled: true, applyOnCommit: true, activePreset: 'default' },
    });
    storage.saveRewriteDocument(
      normalizeRewriteDocument({
        activePreset: 'default',
        presets: {
          default: {
            rules: [
              {
                name: 'random-cliche',
                enabled: true,
                subRules: [
                  {
                    enabled: true,
                    mode: 'text',
                    targets: ['一丝不易察觉的'],
                    replacements: ['{{random::轻微的::淡淡的::隐约的::细微的::微弱的::浅淡的}}'],
                  },
                ],
              },
            ],
          },
        },
      }),
    );

    // Run multiple floors to rule out coincidental RNG collisions.
    for (let i = 0; i < 6; i++) {
      const res = await commitStoryTurn(
        {
          narrative:
            '她眼底闪过一丝不易察觉的笑意，嘴角又浮起一丝不易察觉的弧度，连指尖都带着一丝不易察觉的颤意。' +
            '\n<UpdateVariable>\n_.set("mood", "calm");\n</UpdateVariable>',
        },
        storage,
        storyLog,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.turn.displayNarrative).toBeDefined();
      expect(res.turn.displayNarrative).toContain('<UpdateVariable>');
      const displayWithoutMvu = res.turn.displayNarrative!.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '').trim();
      expect(displayWithoutMvu).toBe(res.turn.narrative.trim());
      expect(res.turn.narrative).not.toContain('一丝不易察觉的');
    }

    // Verify deterministic RNG helper repeatability directly.
    const rngA = createDeterministicRewriteRng(42);
    const rngB = createDeterministicRewriteRng(42);
    expect([rngA(), rngA(), rngA()]).toEqual([rngB(), rngB(), rngB()]);
  });

  it('still protects both <UpdateVariable> and trailing <update> blocks even when custom scopeTags omit them', () => {
    const doc = normalizeRewriteDocument({
      activePreset: 'custom',
      presets: {
        custom: {
          scopeTagMode: 'protect',
          scopeTags: [{ id: 'only-cot', startTag: '<cot>', endTag: '</cot>', enabled: true }],
          rules: [
            {
              name: 'cliche',
              enabled: true,
              subRules: [
                { enabled: true, mode: 'text', targets: ['嘴角勾起'], replacements: ['轻笑'] },
              ],
            },
          ],
        },
      },
    });
    const plan = compileRewritePlan(doc, { presetName: 'custom' });
    const sample = [
      '她嘴角勾起，转身看向窗外。',
      '<UpdateVariable>\n_.set("note", "嘴角勾起");\n</UpdateVariable>',
      '<update>\n_.set("note2", "嘴角勾起");\n</update>',
    ].join('\n');
    const out = applyRewriteText(sample, plan);
    expect(out.text).toContain('她轻笑，转身看向窗外。');
    expect(out.text).toContain('<UpdateVariable>\n_.set("note", "嘴角勾起");\n</UpdateVariable>');
    expect(out.text).toContain('<update>\n_.set("note2", "嘴角勾起");\n</update>');
    expect(out.replacements).toBe(1);
  });

  it('renders inline beautifier regexes (bilingual >350B style, AC8 span+webp avatars, placement=1 user panels) and imports ST extensions (.zip / .js) & nested helper exports', () => {
    // 1. Bilingual inline <style> (>350B) interleaved with prose stays inline `html` without swallowing prose
    const bilingualStyle = `<style>.bi-b{display:inline-flex;flex-direction:column;align-items:center}.bi-o{font-size:13px}.bi-t{font-size:11px}@keyframes bi-in{from{opacity:0}to{opacity:1}}${'/*pad*/'.repeat(80)}</style>`;
    expect(bilingualStyle.length).toBeGreaterThan(600);
    const bilingualOutput = [
      '前一段正常正文。',
      `<div class="bi-b"><span class="bi-o">Hello</span><span class="bi-t">你好</span></div>\n${bilingualStyle}`,
      '后一段正常正文。',
    ].join('\n\n');
    const biSegs = splitFloorSegments(bilingualOutput);
    expect(biSegs.map((s) => s.kind)).toEqual(['text', 'html', 'text']);

    // 2. Inline <span style="..."><img src="data:image/webp;base64,..."> radio portrait lines render as sanitized HTML
    const ac8Sample = [
      '雷达屏幕上闪过微光。',
      '<span style="display:inline-flex;gap:8px;"><img src="data:image/webp;base64,UklGRg=="><span>巴克斯塔：收到！</span></span>',
      '引擎再度轰鸣。',
    ].join('\n');
    const ac8Segs = splitFloorSegments(ac8Sample);
    expect(ac8Segs.map((s) => s.kind)).toEqual(['text', 'html', 'text']);
    expect(ac8Segs[1].kind === 'html' && ac8Segs[1].html).toContain('data:image/webp;base64,UklGRg==');

    // 3. placement=1 user-message beautifier regex transforms user input cleanly
    const userMsg = '以下是用户输入：\n<recall>记忆</recall>';
    const userOut = applyRegexScripts(
      userMsg,
      [{
        scriptName: '用户面板',
        findRegex: '/以下是用户([\\s\\S]*)$/m',
        replaceString: '<div class="ctx-panel">$1</div>',
        placement: [1],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        substituteRegex: 0,
        minDepth: null,
        maxDepth: null,
      }],
      { placement: 1, target: 'display', depth: 0 },
    );
    expect(userOut).toContain('<div class="ctx-panel">');

    // 4. Nested ST tavern_helper export ({ script: { scripts: [...] } }) is accepted by isHelperScriptImportJson
    const nestedStHelper = { script: { scripts: [{ name: '测试全局助手', content: 'console.log(1);', enabled: true }] } };
    expect(isHelperScriptImportJson(nestedStHelper)).toBe(true);
    expect(parseHelperScriptImportJson(nestedStHelper)[0]?.name).toBe('测试全局助手');

    // 5. Managed native ST extension install (raw files + delete + internal import rewriting)
    const dir = makeTempDir('tavern-ext-install-');
    const storage = new TavernStorage(dir);
    const installed = storage.installManagedExtensionFiles(
      [
        { name: 'manifest.json', content: JSON.stringify({ display_name: 'Demo ST Ext', version: '1.2.0', js: 'index.js', css: 'style.css' }) },
        { name: 'index.js', content: 'import { getContext } from "../../../extensions.js"; export const base = new URL("../", import.meta.url).href; console.log(getContext);' },
        { name: 'style.css', content: '.demo{color:red}' },
      ],
      'demo-st-ext',
    );
    expect(installed.info.id).toBe('demo-st-ext');
    expect(installed.info.enabled).toBe(false);
    const assets = storage.getManagedExtensionAssets('demo-st-ext');
    expect(assets?.js).toContain('extensions.js');
    const rewritten = rewriteManagedExtensionModuleJs(assets!.js, installed.info, 'https://tavern.local');
    expect(rewritten.patchedJs).not.toMatch(/from\s*["']\.\.\/\.\.\/\.\.\/extensions\.js["']/);
    expect(rewritten.patchedJs).toContain('__TAVERN_ST_MODULE_STUB__');
    expect(rewritten.patchedJs).toContain('__TAVERN_EXT_META_URL__');
    expect(storage.deleteManagedExtension('demo-st-ext')).toBe(true);
    expect(storage.listManagedExtensions()).toHaveLength(0);
  });

  it('enforces file-count/drive-letter limits on raw extension import and strips quoted semicolons in CSS @import', () => {
    const dir = makeTempDir('tavern-ext-limits-');
    const storage = new TavernStorage(dir);

    // Reject Windows drive-letter paths when no valid files remain
    expect(() =>
      storage.installManagedExtensionFiles([
        { name: 'C:\\Windows\\System32\\evil.js', content: 'console.log(1);' },
      ]),
    ).toThrow(/未发现有效/);

    // Reject excessive file counts (> 600)
    const tooMany = Array.from({ length: 601 }, (_, i) => ({
      name: `f${i}.js`,
      content: 'export {};',
    }));
    expect(() => storage.installManagedExtensionFiles(tooMany)).toThrow(/上限/);

    // Strip @import containing quoted semicolons while keeping safe scoped CSS
    const dirtyHtml = '<style>@import url("https://evil.example/a;b.css"); .ok { color: #333; }</style><div class="ok">hi</div>';
    const clean = sanitizeStaticHtml(dirtyHtml);
    expect(clean).not.toContain('@import');
    expect(clean).not.toContain('evil.example');
    expect(clean).toContain('.ok { color: #333; }');
  });

  it('returns world_names from /api/settings/get and HTTP 200 empty entries from /api/worldinfo/get for missing books', async () => {
    const fakeOriginal = (async () => new Response('not-handled', { status: 404 })) as typeof fetch;
    const books = new Map<string, Record<string, unknown>>([
      ['ExistingBook', { entries: { '0': { uid: 0, comment: 'Entry0', content: 'hello' } } }],
    ]);

    const wrappedWithNames = createStApiFetch(
      fakeOriginal,
      {
        getApp: () => null,
        readWorldInfo: async (name) => (books.get(name) as any) ?? null,
        saveWorldInfo: async (name, data) => {
          books.set(name, data as unknown as Record<string, unknown>);
        },
        getWorldbookNames: () => Array.from(books.keys()),
        getActiveCard: () => ({ id: 'ark', name: '明日方舟' }),
        getChatSlots: () => [],
        getChatBuffer: () => [],
      },
      'https://local.tavern/',
    );

    const settingsRes = await wrappedWithNames('/api/settings/get', { method: 'POST', body: '{}' });
    expect(settingsRes.status).toBe(200);
    const settingsJson = (await settingsRes.json()) as { settings: string; world_names: string[] };
    expect(Array.isArray(settingsJson.world_names)).toBe(true);
    expect(settingsJson.world_names).toEqual(['ExistingBook']);
    expect(() => JSON.parse(settingsJson.settings)).not.toThrow();

    // Missing book must return HTTP 200 { entries: {} } (matching native SillyTavern)
    const missingWiRes = await wrappedWithNames('/api/worldinfo/get', {
      method: 'POST',
      body: JSON.stringify({ name: 'NonExistentBook' }),
    });
    expect(missingWiRes.status).toBe(200);
    expect(await missingWiRes.json()).toEqual({ entries: {} });

    // Existing book still returns its entries payload
    const foundWiRes = await wrappedWithNames('/api/worldinfo/get', {
      method: 'POST',
      body: JSON.stringify({ name: 'ExistingBook' }),
    });
    expect(foundWiRes.status).toBe(200);
    expect(await foundWiRes.json()).toEqual({
      entries: { '0': { uid: 0, comment: 'Entry0', content: 'hello' } },
    });

    // Omitting getWorldbookNames still returns an empty array for world_names
    const wrappedWithoutNames = createStApiFetch(
      fakeOriginal,
      {
        getApp: () => null,
        readWorldInfo: async () => null,
        saveWorldInfo: async () => {},
        getActiveCard: () => null,
        getChatSlots: () => [],
        getChatBuffer: () => [],
      },
      'https://local.tavern/',
    );
    const defaultSettingsRes = await wrappedWithoutNames('/api/settings/get', { method: 'POST', body: '{}' });
    expect(defaultSettingsRes.status).toBe(200);
    expect((await defaultSettingsRes.json()).world_names).toEqual([]);
  });

  it('resolves effective host base URL across about:srcdoc, scf.usercontent.goog origins, and null fallback', () => {
    expect(resolveEffectiveHostBaseUrl('about:srcdoc', 'https://abc.scf.usercontent.goog')).toBe(
      'https://abc.scf.usercontent.goog/',
    );
    expect(resolveEffectiveHostBaseUrl('about:srcdoc', 'null')).toBe('https://tavern.local/');
    expect(resolveEffectiveHostBaseUrl('about:srcdoc', undefined)).toBe('https://tavern.local/');
    expect(resolveEffectiveHostBaseUrl('', '')).toBe('https://tavern.local/');
    expect(resolveEffectiveHostBaseUrl('http://127.0.0.1:43123/app/index.html', 'null')).toBe(
      'http://127.0.0.1:43123/app/index.html',
    );
  });

  it('routes full URLs and worldinfo/list, worldinfo/delete, and settings/get when createStApiFetch is initialized with about:srcdoc', async () => {
    const passthroughUrls: string[] = [];
    const fakeOriginal = (async (input: RequestInfo | URL) => {
      passthroughUrls.push(String(input));
      return new Response('passthrough', { status: 200 });
    }) as typeof fetch;

    const books = new Map<string, Record<string, unknown>>([
      ['明日方舟剧情世界书', { entries: { '0': { uid: 0, comment: '年表', content: 'v1.4' } } }],
      ['明日方舟v0.6', { entries: { '0': { uid: 0, comment: '干员', content: '阿米娅' } } }],
    ]);
    const deletedNames: string[] = [];

    const stFetch = createStApiFetch(
      fakeOriginal,
      {
        getApp: () => null,
        readWorldInfo: async (name) => (books.get(name) as any) ?? null,
        saveWorldInfo: async (name, data) => {
          books.set(name, data as unknown as Record<string, unknown>);
        },
        deleteWorldInfo: async (name) => {
          deletedNames.push(name);
          return books.delete(name);
        },
        getWorldbookNames: () => Array.from(books.keys()),
        getPresetNames: () => ['双马尾预设', '纯净写作预设'],
        getActiveCard: () => ({ id: 'ark', name: '明日方舟' }),
        getChatSlots: () => [],
        getChatBuffer: () => [],
      },
      'about:srcdoc',
    );

    // Full synthetic https://tavern.local/api/* URLs route cleanly even with baseUrl = 'about:srcdoc'
    const wiGetRes = await stFetch('https://tavern.local/api/worldinfo/get', {
      method: 'POST',
      body: JSON.stringify({ name: '明日方舟剧情世界书' }),
    });
    expect(wiGetRes.status).toBe(200);
    expect(await wiGetRes.json()).toEqual({
      entries: { '0': { uid: 0, comment: '年表', content: 'v1.4' } },
    });

    const wiListRes = await stFetch('https://tavern.local/api/worldinfo/list', {
      method: 'POST',
      body: '{}',
    });
    expect(wiListRes.status).toBe(200);
    expect(await wiListRes.json()).toEqual([
      { file_id: '明日方舟剧情世界书', name: '明日方舟剧情世界书', extensions: {} },
      { file_id: '明日方舟v0.6', name: '明日方舟v0.6', extensions: {} },
    ]);

    const settingsRes = await stFetch('https://tavern.local/api/settings/get', {
      method: 'POST',
      body: '{}',
    });
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      settings: string;
      world_names: string[];
      openai_setting_names: string[];
      enable_extensions: boolean;
    };
    expect(settingsBody.world_names).toEqual(['明日方舟剧情世界书', '明日方舟v0.6']);
    expect(settingsBody.openai_setting_names).toEqual(['双马尾预设', '纯净写作预设']);
    expect(settingsBody.enable_extensions).toBe(true);

    const badDeleteRes = await stFetch('/api/worldinfo/delete', {
      method: 'POST',
      body: JSON.stringify({ name: '   ' }),
    });
    expect(badDeleteRes.status).toBe(400);

    const okDeleteRes = await stFetch('https://tavern.local/api/worldinfo/delete', {
      method: 'POST',
      body: JSON.stringify({ name: '明日方舟v0.6' }),
    });
    expect(okDeleteRes.status).toBe(200);
    expect(await okDeleteRes.text()).toBe('OK');
    expect(deletedNames).toEqual(['明日方舟v0.6']);

    // Also verify window.origin ('https://abc.scf.usercontent.goog') full URL routing when baseUrl = 'about:srcdoc'
    vi.stubGlobal('window', { origin: 'https://abc.scf.usercontent.goog', extension_settings: { demo: 1 } });
    try {
      const scfListRes = await stFetch('https://abc.scf.usercontent.goog/api/worldinfo/list', {
        method: 'POST',
        body: '{}',
      });
      expect(scfListRes.status).toBe(200);
      expect(await scfListRes.json()).toEqual([
        { file_id: '明日方舟剧情世界书', name: '明日方舟剧情世界书', extensions: {} },
      ]);

      const scfGetRes = await stFetch('https://abc.scf.usercontent.goog/api/worldinfo/get', {
        method: 'POST',
        body: JSON.stringify({ name: '明日方舟剧情世界书' }),
      });
      expect(scfGetRes.status).toBe(200);
      expect(await scfGetRes.json()).toEqual({
        entries: { '0': { uid: 0, comment: '年表', content: 'v1.4' } },
      });

      // External CDN/GitHub URLs are passed straight through untouched
      const extRes = await stFetch('https://raw.githubusercontent.com/org/repo/main/meta.json', {
        method: 'GET',
      });
      expect(extRes.status).toBe(200);
      expect(passthroughUrls).toEqual(['https://raw.githubusercontent.com/org/repo/main/meta.json']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries transient 503 Backend.max_conn reached on trusted public GET/HEAD without retrying POST, 404, or untrusted hosts', async () => {
    expect(PUBLIC_READONLY_RETRY_HOSTS).toContain('raw.githubusercontent.com');
    expect(PUBLIC_READONLY_RETRY_HOSTS).toContain('api.github.com');

    // 1. Transient 503 Backend.max_conn reached on raw.githubusercontent.com GET -> succeeds on retry
    const seenCalls: Array<{ url: string; init?: RequestInit }> = [];
    let rawAttempt = 0;
    const resilientOk = createResilientPublicReadFetch(
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        seenCalls.push({ url: String(input), init });
        rawAttempt += 1;
        if (rawAttempt === 1) {
          return new Response('Error 503 Backend.max_conn reached', {
            status: 503,
            statusText: 'Backend.max_conn reached',
          });
        }
        return Response.json({ version: '3.23', ok: true });
      }) as typeof fetch,
      { maxRetries: 2, delaysMs: [5, 10] },
    );

    const customInit: RequestInit = { method: 'GET', headers: { Accept: 'application/json' } };
    const recovered = await resilientOk(
      'https://raw.githubusercontent.com/Author/Repo/main/release.json',
      customInit,
    );
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({ version: '3.23', ok: true });
    expect(seenCalls).toHaveLength(2);
    expect(seenCalls[0].init).toBe(customInit);
    expect(seenCalls[1].init).toBe(customInit);

    // 2. Does NOT retry POST even on 503 to raw.githubusercontent.com
    let postCalls = 0;
    const resilientPost = createResilientPublicReadFetch(
      (async () => {
        postCalls += 1;
        return new Response('503', { status: 503 });
      }) as typeof fetch,
      { maxRetries: 2, delaysMs: [5, 10] },
    );
    const postRes = await resilientPost('https://raw.githubusercontent.com/Author/Repo/main/release.json', {
      method: 'POST',
      body: '{}',
    });
    expect(postRes.status).toBe(503);
    expect(postCalls).toBe(1);

    // 3. Does NOT retry 404 on raw.githubusercontent.com
    let notFoundCalls = 0;
    const resilient404 = createResilientPublicReadFetch(
      (async () => {
        notFoundCalls += 1;
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
      { maxRetries: 2, delaysMs: [5, 10] },
    );
    const res404 = await resilient404('https://raw.githubusercontent.com/Author/Repo/main/missing.json');
    expect(res404.status).toBe(404);
    expect(notFoundCalls).toBe(1);

    // 4. Does NOT retry untrusted hosts or non-HTTPS URLs even on 503
    let untrustedCalls = 0;
    const resilientUntrusted = createResilientPublicReadFetch(
      (async () => {
        untrustedCalls += 1;
        return new Response('503', { status: 503 });
      }) as typeof fetch,
      { maxRetries: 2, delaysMs: [5, 10] },
    );
    expect((await resilientUntrusted('https://untrusted.example.com/data.json')).status).toBe(503);
    expect((await resilientUntrusted('http://raw.githubusercontent.com/Author/Repo/main/release.json')).status).toBe(503);
    expect(untrustedCalls).toBe(2);

    // 5. Aborts immediately during retry delay when caller AbortSignal fires
    let abortCalls = 0;
    const abortCtrl = new AbortController();
    const resilientAbort = createResilientPublicReadFetch(
      (async () => {
        abortCalls += 1;
        setTimeout(() => abortCtrl.abort(new Error('caller-cancelled')), 5);
        return new Response('503', { status: 503 });
      }) as typeof fetch,
      { maxRetries: 2, delaysMs: [200, 500] },
    );
    await expect(
      resilientAbort('https://raw.githubusercontent.com/Author/Repo/main/release.json', {
        signal: abortCtrl.signal,
      }),
    ).rejects.toThrow(/caller-cancelled|aborted/i);
    expect(abortCalls).toBe(1);
  });
});
