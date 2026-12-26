import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { fromTavernRegex } from '../src/core/tavern-helper-compat.js';
import { TavernStorage } from '../src/core/storage.js';

function findLocalChromeBinary(): string | null {
  const candidates: string[] = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LocalAppData || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localApp ? [path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  return null;
}

describe('Plot Manager & Helper Host MCP backend integration', () => {
  const appUri = 'ui://story-studio/app.html';
  let client: Client;
  let serverModule: typeof import('../src/agy/mcp-server.js');
  let dataDir: string;

  beforeEach(async () => {
    vi.resetModules();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-pm-mcp-'));
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    serverModule = await import('../src/agy/mcp-server.js');
    client = new Client({ name: 'helper-host-plot-manager-test', version: '1.0.0' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await serverModule.server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });

  afterEach(async () => {
    await client?.close();
    await serverModule?.server.close();
    vi.unstubAllEnvs();
    if (dataDir) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, `Expected ${name} to succeed, got: ${JSON.stringify(result.content)}`).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  }

  async function callRaw(name: string, args: Record<string, unknown> = {}) {
    return client.callTool({ name, arguments: args });
  }

  async function readResourceDomains(): Promise<string[]> {
    const listed = await client.listResources();
    const res = listed.resources.find((r) => r.uri === appUri) as Record<string, any> | undefined;
    return (res?._meta?.ui?.csp?.resourceDomains as string[]) ?? [];
  }

  it('includes GitHub release-assets origin in TRUSTED_CONNECT_DOMAINS and normalizes string trim_strings in fromTavernRegex', () => {
    expect(serverModule.TRUSTED_CONNECT_DOMAINS).toContain('https://release-assets.githubusercontent.com');

    const emptyTrim = fromTavernRegex({
      id: 'pm-tri-tag',
      script_name: '三标签正则',
      enabled: true,
      find_regex: '/<cot>[\\s\\S]*?<\\/cot>/g',
      replace_string: '',
      trim_strings: '',
      source: { user_input: false, ai_output: true, slash_command: false, world_info: false },
      destination: { display: true, prompt: false },
    });
    expect(emptyTrim.trimStrings).toBeUndefined();

    const multiTrim = fromTavernRegex({
      id: 'pm-multi',
      script_name: '多行修剪',
      enabled: true,
      find_regex: '/foo/g',
      replace_string: 'bar',
      trim_strings: ' alpha \r\n\n beta \n  ',
    });
    expect(multiTrim.trimStrings).toEqual(['alpha', 'beta']);
  });

  it('supports story_app_save_worldinfo createIfMissing (standalone creation, revision checks, worldbookNames) and story_app_replace_worldbook with chunked uploadId', async () => {
    const cardImport = await call('story_app_import_card', {
      filename: 'ark-card.json',
      jsonText: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: '明日方舟',
          first_mes: '开场白0',
          alternate_greetings: ['开场白1'],
        },
      }),
    });
    const cardId = cardImport.config.activeCardId as string;
    expect(cardId).toBeTruthy();

    const nativeDoc = {
      entries: {
        '0': {
          uid: 0,
          key: ['切尔诺伯格', '整合运动'],
          keysecondary: ['序章'],
          comment: '序章设定',
          content: '罗德岛营救行动开始。',
          constant: true,
          selective: true,
          selectiveLogic: 0,
          order: 120,
          position: 1,
          disable: false,
          extensions: { display_index: 3, custom_flag: 'keep-me' },
        },
      },
    };

    // Without createIfMissing, saving a non-existent worldbook must fail
    const missingErr = await callRaw('story_app_save_worldinfo', {
      bookName: '明日方舟剧情世界书',
      cardId,
      revision: 'fake-rev',
      jsonText: JSON.stringify(nativeDoc),
    });
    expect(missingErr.isError).toBe(true);

    // With createIfMissing: true via chunked uploadId, creates a standalone book cleanly
    const serializedDoc = JSON.stringify(nativeDoc);
    const splitAt = Math.floor(serializedDoc.length / 2);
    await call('story_app_upload_chunk', {
      uploadId: 'wb-create-1',
      chunkIndex: 0,
      totalChunks: 2,
      data: serializedDoc.slice(0, splitAt),
    });
    await call('story_app_upload_chunk', {
      uploadId: 'wb-create-1',
      chunkIndex: 1,
      totalChunks: 2,
      data: serializedDoc.slice(splitAt),
    });

    const created = await call('story_app_save_worldinfo', {
      bookName: '明日方舟剧情世界书',
      cardId,
      createIfMissing: true,
      uploadId: 'wb-create-1',
    });
    expect(created.saved).toBe(true);
    expect(created.created).toBe(true);
    expect(typeof created.bookId).toBe('string');
    expect(created.bookName).toBe('明日方舟剧情世界书');
    expect(typeof created.revision).toBe('string');
    expect(created.worldbookNames).toContain('明日方舟剧情世界书');

    // Read back via story_app_get_worldbook (native paged + direct) and verify native fields preserved
    const loadedPage = await call('story_app_get_worldbook', {
      bookName: '明日方舟剧情世界书',
      cardId,
      format: 'native',
      offset: 0,
    });
    expect(loadedPage.revision).toBe(created.revision);
    const loadedNative = await call('story_app_get_worldbook', {
      bookName: '明日方舟剧情世界书',
      cardId,
      format: 'native',
    });
    expect(loadedNative.found).toBe(true);
    expect(loadedNative.entries.entries['0']).toMatchObject({
      uid: 0,
      comment: '序章设定',
      content: '罗德岛营救行动开始。',
      constant: true,
      order: 120,
      disable: false,
    });
    expect(loadedNative.entries.entries['0'].key).toEqual(['切尔诺伯格', '整合运动']);

    // Updating an existing book without revision or with stale revision must fail
    expect(
      (
        await callRaw('story_app_save_worldinfo', {
          bookName: '明日方舟剧情世界书',
          cardId,
          createIfMissing: true,
          jsonText: JSON.stringify(nativeDoc),
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await callRaw('story_app_save_worldinfo', {
          bookName: '明日方舟剧情世界书',
          cardId,
          revision: 'stale-revision',
          jsonText: JSON.stringify(nativeDoc),
        })
      ).isError,
    ).toBe(true);

    // Updating with valid revision succeeds and returns updated revision + worldbookNames
    const updatedDoc = {
      entries: {
        ...nativeDoc.entries,
        '1': {
          uid: 1,
          key: ['龙门'],
          comment: '龙门近卫局',
          content: '陈sir巡逻中。',
          constant: false,
          order: 130,
          position: 1,
          disable: false,
        },
      },
    };
    const updated = await call('story_app_save_worldinfo', {
      bookName: '明日方舟剧情世界书',
      cardId,
      revision: created.revision,
      jsonText: JSON.stringify(updatedDoc),
    });
    expect(updated.saved).toBe(true);
    expect(updated.revision).not.toBe(created.revision);
    expect(updated.bookName).toBe('明日方舟剧情世界书');
    expect(updated.worldbookNames).toContain('明日方舟剧情世界书');

    // story_app_replace_worldbook with chunked uploadId
    const replacementEntries = [
      {
        uid: 0,
        name: '分片条目A',
        enabled: true,
        strategy: { type: 'constant', keys: ['关键词A'], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' },
        position: { type: 'before_character_definition', role: 'system', depth: 4, order: 100 },
        content: '分片上传内容A'.repeat(200),
      },
      {
        uid: 1,
        name: '分片条目B',
        enabled: true,
        strategy: { type: 'selective', keys: ['关键词B'], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' },
        position: { type: 'after_character_definition', role: 'system', depth: 4, order: 105 },
        content: '分片上传内容B'.repeat(200),
      },
    ];
    const entriesJson = JSON.stringify(replacementEntries);
    const chunkMid = Math.floor(entriesJson.length / 2);
    await call('story_app_upload_chunk', {
      uploadId: 'wb-replace-1',
      chunkIndex: 0,
      totalChunks: 2,
      data: entriesJson.slice(0, chunkMid),
    });
    await call('story_app_upload_chunk', {
      uploadId: 'wb-replace-1',
      chunkIndex: 1,
      totalChunks: 2,
      data: entriesJson.slice(chunkMid),
    });

    const replaced = await call('story_app_replace_worldbook', {
      bookName: '明日方舟剧情世界书',
      uploadId: 'wb-replace-1',
      cardId,
      receiptOnly: true,
    });
    expect(replaced.saved).toBe(true);
    expect(replaced.changed).toBe(true);
    expect(replaced.entryCount).toBe(2);

    const wbRead = await call('story_app_get_worldbook', { bookName: '明日方舟剧情世界书' });
    expect(wbRead.found).toBe(true);
    expect(wbRead.entries).toHaveLength(2);
    expect(wbRead.entries.map((e: any) => e.name)).toEqual(['分片条目A', '分片条目B']);

    // Invalid non-array payload via uploadId must be rejected cleanly
    await call('story_app_upload_chunk', {
      uploadId: 'wb-bad-1',
      chunkIndex: 0,
      totalChunks: 1,
      data: JSON.stringify({ notAnArray: true }),
    });
    expect(
      (
        await callRaw('story_app_replace_worldbook', {
          bookName: '明日方舟剧情世界书',
          uploadId: 'wb-bad-1',
          cardId,
        })
      ).isError,
    ).toBe(true);
  });

  it('handles story_app_get_script_trees & story_app_replace_script_trees across global/preset/character with stable IDs, folder flattening, and uploadId', async () => {
    // Seed global, preset, and character scripts including colliding un-ID'd scripts so ID ordering is verified
    const diskStorage = new TavernStorage(dataDir);
    diskStorage.saveGlobalHelperScripts([
      { name: 'Global NoId', content: 'console.log("global-0");', enabled: true },
    ]);

    await call('story_app_import_preset', {
      filename: 'PresetScripts.json',
      setActive: true,
      jsonText: JSON.stringify({
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'sys' }],
        extensions: {
          tavern_helper: {
            scripts: [
              { id: 'script-0', name: 'Preset Explicit Zero', content: 'console.log("preset-0");', enabled: true },
              { name: 'Preset NoId', content: 'console.log("preset-1");', enabled: true },
            ],
          },
        },
      }),
    });

    await call('story_app_import_card', {
      filename: 'CardScripts.json',
      jsonText: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: '测试角色',
          first_mes: 'hello',
          extensions: {
            tavern_helper: {
              scripts: [
                { id: 'pm-id-1', name: '剧情管理器', content: '// v2.8\nconsole.log("pm");', enabled: true },
                { name: 'Card NoId', content: 'console.log("card-1");', enabled: true },
              ],
            },
          },
        },
      }),
    });

    // Compare IDs from story_app_get_script_trees against story_app_get_card_frontend (exact withHelperScriptIds order)
    const frontend = await call('story_app_get_card_frontend', {});
    const globalTrees = await call('story_app_get_script_trees', { type: 'global' });
    const presetTrees = await call('story_app_get_script_trees', { type: 'preset' });
    const charTrees = await call('story_app_get_script_trees', { type: 'character' });

    const treeIds = [
      ...globalTrees.trees.map((t: any) => t.id),
      ...presetTrees.trees.map((t: any) => t.id),
      ...charTrees.trees.map((t: any) => t.id),
    ];
    const frontendIds = frontend.helperScripts.map((s: any) => s.id);
    expect(treeIds).toEqual(frontendIds);
    expect(charTrees.trees[0]).toMatchObject({
      type: 'script',
      id: 'pm-id-1',
      name: '剧情管理器',
      enabled: true,
    });

    // Idempotent replace with unchanged trees returns changed: false
    const unchanged = await call('story_app_replace_script_trees', {
      type: 'character',
      trees: charTrees.trees,
      receiptOnly: true,
    });
    expect(unchanged.ok).toBe(true);
    expect(unchanged.changed).toBe(false);
    expect(unchanged).not.toHaveProperty('trees');

    // Folder flattening across nested scripts/children + disabled parent propagation + button normalization + uploadId
    const nextCharTrees = [
      {
        type: 'folder',
        name: 'Core Folder',
        enabled: true,
        scripts: [
          {
            type: 'script',
            id: 'pm-id-1',
            name: '剧情管理器',
            content: '// v2.9\nfetch("https://cdn-script-tree-test.example/meta.json");',
            info: 'updated info',
            enabled: true,
            button: {
              enabled: true,
              buttons: [
                { name: '打开面板', visible: true },
                { name: '', visible: true },
              ],
            },
            data: { version: '2.9' },
          },
        ],
      },
      {
        type: 'folder',
        name: 'Disabled Folder',
        enabled: false,
        children: [
          {
            type: 'script',
            id: 'child-disabled-1',
            name: 'Nested Child',
            content: 'console.log("disabled via folder");',
            enabled: true,
          },
        ],
      },
    ];
    const serializedTrees = JSON.stringify(nextCharTrees);
    const half = Math.floor(serializedTrees.length / 2);
    await call('story_app_upload_chunk', {
      uploadId: 'st-up-1',
      chunkIndex: 0,
      totalChunks: 2,
      data: serializedTrees.slice(0, half),
    });
    await call('story_app_upload_chunk', {
      uploadId: 'st-up-1',
      chunkIndex: 1,
      totalChunks: 2,
      data: serializedTrees.slice(half),
    });

    const replacedChar = await call('story_app_replace_script_trees', {
      type: 'character',
      uploadId: 'st-up-1',
    });
    expect(replacedChar.ok).toBe(true);
    expect(replacedChar.changed).toBe(true);
    expect(replacedChar.count).toBe(2);
    expect(replacedChar.trees).toHaveLength(2);
    expect(replacedChar.trees[0]).toMatchObject({
      type: 'script',
      id: 'pm-id-1',
      name: '剧情管理器',
      info: 'updated info',
      enabled: true,
      button: { enabled: true, buttons: [{ name: '打开面板', visible: true }] },
      data: { version: '2.9' },
    });
    expect(replacedChar.trees[1]).toMatchObject({
      type: 'script',
      id: 'child-disabled-1',
      name: 'Nested Child',
      enabled: false,
    });
    expect(await readResourceDomains()).toContain('https://cdn-script-tree-test.example');

    // Global & preset replace also work cleanly
    const replacedGlobal = await call('story_app_replace_script_trees', {
      type: 'global',
      trees: [
        {
          type: 'folder',
          name: 'GFolder',
          enabled: true,
          scripts: [{ type: 'script', id: 'g-flat-1', name: 'GFlat', content: 'console.log("gf")', enabled: true }],
        },
      ],
    });
    expect(replacedGlobal.changed).toBe(true);
    expect((await call('story_app_get_script_trees', { type: 'global' })).trees).toMatchObject([
      { type: 'script', id: 'g-flat-1', name: 'GFlat', enabled: true },
    ]);

    const replacedPreset = await call('story_app_replace_script_trees', {
      type: 'preset',
      trees: [{ type: 'script', id: 'p-new-1', name: 'PNew', content: 'console.log("pn")', enabled: true }],
    });
    expect(replacedPreset.changed).toBe(true);
    expect((await call('story_app_get_script_trees', { type: 'preset' })).trees).toMatchObject([
      { type: 'script', id: 'p-new-1', name: 'PNew', enabled: true },
    ]);
  });
});

describe('Helper host DOM mount & Plot Manager flows: real headless Chrome strict-CSP E2E', () => {
  const chromeBin = findLocalChromeBinary();
  const itWithChrome = chromeBin ? it : it.skip;

  itWithChrome(
    'runs inside a TRUE nested about:srcdoc host iframe WITHOUT allow-modals: virtual Location/localStorage, cleanup_protector, Top-Layer dialog confirm Shadow-DOM click replay, style penetration, swipe switch, and Plot Manager flows under strict CSP',
    async () => {
      const repoRoot = fileURLToPath(new URL('..', import.meta.url));
      const require = createRequire(path.join(repoRoot, 'package.json'));
      const esbuild = require('esbuild') as typeof import('esbuild');

      const rawPlugin: import('esbuild').Plugin = {
        name: 'vite-raw',
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, (args) => {
            const clean = args.path.replace(/\?raw$/, '');
            const resolved = require.resolve(clean, { paths: [args.resolveDir, repoRoot] });
            return { path: resolved, namespace: 'vite-raw' };
          });
          build.onLoad({ filter: /.*/, namespace: 'vite-raw' }, (args) => ({
            contents: fs.readFileSync(args.path, 'utf8'),
            loader: 'text',
          }));
        },
      };

      const bundled = await esbuild.build({
        stdin: {
          contents: [
            "import { buildHelperScriptsStageHtml, buildSandboxedSrcDoc, installPanelBridge, replyToHelperControl } from './src/ui/sandbox-shim.ts';",
            "import { createStApiFetch, resolveEffectiveHostBaseUrl } from './src/ui/st-api-proxy.ts';",
            'window.__E2E_HARNESS__ = { buildHelperScriptsStageHtml, buildSandboxedSrcDoc, installPanelBridge, replyToHelperControl, createStApiFetch, resolveEffectiveHostBaseUrl };',
          ].join('\n'),
          resolveDir: repoRoot,
          loader: 'ts',
        },
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        plugins: [rawPlugin],
      });
      const harnessJs = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

      // Inner host document loaded via <iframe sandbox="allow-scripts allow-same-origin" srcdoc="...">
      // WITHOUT allow-modals and WITHOUT <base>, reproducing Antigravity's real MCP App srcdoc host!
      const hostSrcDocHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Nested about:srcdoc Host (No allow-modals)</title></head>
<body>
<div id="chat" class="st-compat-chat-host">
  <div class="mes" mesid="0" is_user="false" is_system="false" ch_name="Amiya">
    <div class="mes_block">
      <div class="mes_text"></div>
    </div>
  </div>
</div>
<div id="send_form"><textarea id="send_textarea"></textarea><button id="send_but">Send</button></div>
<dialog id="host-script-modal" aria-label="脚本操作确认">
  <p id="host-script-modal-msg"></p>
  <button type="button" id="host-script-modal-cancel">取消</button>
  <button type="button" id="host-script-modal-confirm">确认执行</button>
</dialog>
<script>${harnessJs}</script>
<script>
(async () => {
  const reportToOuter = (payload) => {
    window.parent.postMessage({ type: 'e2e:report', payload }, '*');
  };
  const nativeFetch = window.fetch.bind(window);
  const cspViolations = [];
  const pageErrors = [];
  const scriptErrors = [];

  window.addEventListener('securitypolicyviolation', (e) => {
    cspViolations.push({ doc: 'host-srcdoc', directive: e.effectiveDirective, blocked: e.blockedURI });
  });
  window.addEventListener('error', (e) => {
    pageErrors.push({ doc: 'host-srcdoc', message: e.message });
  });
  window.addEventListener('unhandledrejection', (e) => {
    pageErrors.push({ doc: 'host-srcdoc-rej', message: String(e.reason?.message || e.reason) });
  });

  try {
    // Capture genuine about:srcdoc host properties BEFORE installing shims
    const rawHostEnv = {
      locationHref: window.location.href,
      locationOrigin: window.location.origin,
      documentUrl: document.URL,
      documentBaseUri: document.baseURI,
      windowOrigin: window.origin,
      nativeConfirmBlockedResult: window.confirm('native-modal-probe'),
    };

    // Simulate partitioned about:srcdoc SecurityError on raw host localStorage so fallbackHostStorage is verified in real Chrome
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Failed to read the localStorage property from Window: Access is denied for this document.', 'SecurityError');
      },
    });
    let rawHostLocalStorageThrows = false;
    try {
      void window.localStorage.getItem('x');
    } catch (e) {
      rawHostLocalStorageThrows = e && e.name === 'SecurityError';
    }

    // Install Top-Layer <dialog> window.confirm + composedPath() Shadow DOM button click replay (mirroring App.tsx)
    const modalDialog = document.getElementById('host-script-modal');
    const modalMsgEl = document.getElementById('host-script-modal-msg');
    const modalConfirmBtn = document.getElementById('host-script-modal-confirm');
    const approvedConfirmMap = new Map();
    let lastUserClick = null;
    let replayingModal = false;
    let activeModalState = null;

    const onCaptureClick = (evt) => {
      if (replayingModal) return;
      const path = typeof evt.composedPath === 'function' ? evt.composedPath() : [];
      if (modalDialog && path.includes(modalDialog)) return;
      let clickable = null;
      for (const node of path) {
        if (node instanceof HTMLElement) {
          if (!clickable) clickable = node;
          if (node.matches('button, a, [role="button"], input[type="button"], input[type="submit"], summary')) {
            clickable = node;
            break;
          }
        }
      }
      if (!clickable && evt.target instanceof HTMLElement) clickable = evt.target;
      if (clickable) lastUserClick = { element: clickable, at: Date.now() };
    };
    window.addEventListener('pointerdown', onCaptureClick, true);
    window.addEventListener('click', onCaptureClick, true);

    window.confirm = (rawMsg) => {
      const msg = rawMsg == null ? '' : String(rawMsg);
      const now = Date.now();
      const approvedUntil = approvedConfirmMap.get(msg);
      if (approvedUntil && approvedUntil > now) {
        approvedConfirmMap.delete(msg);
        return true;
      }
      const target = lastUserClick && (now - lastUserClick.at <= 15000) && lastUserClick.element.isConnected
        ? lastUserClick.element
        : null;
      activeModalState = { message: msg, replayTarget: target };
      modalMsgEl.textContent = msg;
      if (!modalDialog.open) modalDialog.showModal();
      return false;
    };

    modalConfirmBtn.addEventListener('click', () => {
      const modal = activeModalState;
      activeModalState = null;
      if (!modal) return;
      approvedConfirmMap.set(modal.message, Date.now() + 20000);
      modalDialog.close();
      window.setTimeout(() => {
        const target = modal.replayTarget;
        if (target && target.isConnected && !target.disabled) {
          replayingModal = true;
          try { target.click(); } finally { replayingModal = false; }
        }
      }, 0);
    });

    const H = window.__E2E_HARNESS__;
    const greetings = ['[开局占位符] 请检测是否正确安装酒馆助手', '第二开场白正文'];
    let activeGreetingIndex = 0;
    const swipeSwitches = [];
    const chatRow0 = {
      name: 'Amiya',
      is_user: false,
      is_system: false,
      mes: greetings[0],
      message: greetings[0],
      swipe_id: 0,
      swipes: greetings,
    };
    const chatBuffer = [chatRow0];
    const worldbooks = new Map([['ExistingLore', { entries: { '0': { uid: 0, comment: 'Base', content: 'ok' } } }]]);
    const savedRegexes = {
      global: [{ id: 'g-init', script_name: 'InitGlobal', enabled: true, scope: 'global' }],
      preset: [],
      character: [],
    };
    const scriptTrees = {
      global: [],
      preset: [],
      character: [
        { type: 'script', id: 'ark-sim-1', name: 'ARK Sim', content: '// ark', enabled: true },
        { type: 'script', id: 'protector-sim-1', name: 'Protector Sim', content: '// protector', enabled: true },
        { type: 'script', id: 'pm-sim-1', name: 'Plot Manager Sim', content: '// pm v2.8', enabled: true },
      ],
    };

    window.__tavernGetScriptTreesSync = (type) =>
      scriptTrees[type] ? structuredClone(scriptTrees[type]) : undefined;
    window.__tavernSetScriptTreesSync = (type, trees) => {
      if (Array.isArray(trees)) scriptTrees[type] = structuredClone(trees);
    };

    let iframeRef = null;
    const syncNamesToIframe = () => {
      const names = Array.from(worldbooks.keys());
      try {
        iframeRef?.contentWindow?.__tavernSyncWorldbookNames?.(names);
      } catch {}
      iframeRef?.contentWindow?.postMessage({
        type: 'tavern:worldbookNamesSync',
        worldbookNames: names,
      }, '*');
    };

    const syncSwipeIfMutated = () => {
      if (chatRow0.swipe_id !== activeGreetingIndex) {
        activeGreetingIndex = chatRow0.swipe_id;
        chatRow0.mes = greetings[activeGreetingIndex];
        chatRow0.message = greetings[activeGreetingIndex];
        swipeSwitches.push(activeGreetingIndex);
      }
    };

    const ctx = {
      name1: 'Doctor',
      name2: 'Amiya',
      chatId: 'default',
      characterId: 0,
      groupId: null,
      getCurrentChatId: () => 'default',
      characters: [{ name: 'Amiya', avatar: 'amiya.png', data: { name: 'Amiya' } }],
      chat: chatBuffer,
      extensionSettings: { regex: [] },
      saveSettingsDebounced: () => {},
      saveChat: async () => { syncSwipeIfMutated(); return true; },
      saveChatConditional: async () => { syncSwipeIfMutated(); return true; },
      reloadCurrentChat: async () => { syncSwipeIfMutated(); },
      getTokenCountAsync: async (v) => String(v ?? '').length,
      getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
      getWorldInfoNames: () => Array.from(worldbooks.keys()),
      POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
      loadWorldInfo: async (name) => worldbooks.get(name) || null,
      saveWorldInfo: async (name, doc) => {
        worldbooks.set(name, doc);
        syncNamesToIframe();
      },
      updateWorldInfoList: async () => {
        const names = Array.from(worldbooks.keys());
        syncNamesToIframe();
        return names;
      },
      reloadWorldInfoEditor: async () => {},
    };
    const stApi = { getContext: () => ctx };
    for (const k of Object.keys(ctx)) Object.defineProperty(stApi, k, { get: () => ctx[k] });
    window.SillyTavern = stApi;
    window.extension_settings = ctx.extensionSettings;

    const effectiveHostBaseUrl = H.resolveEffectiveHostBaseUrl(document.baseURI, window.origin);
    window.fetch = H.createStApiFetch(nativeFetch, {
      getApp: () => null,
      readWorldInfo: async (name) => worldbooks.get(name) || null,
      saveWorldInfo: async (name, doc) => ctx.saveWorldInfo(name, doc),
      deleteWorldInfo: async (name) => worldbooks.delete(name),
      getWorldbookNames: () => Array.from(worldbooks.keys()),
      getPresetNames: () => ['DefaultPreset'],
      getActiveCard: () => ({ id: 'ark', name: 'Amiya' }),
      getChatSlots: () => [],
      getChatBuffer: () => chatBuffer,
    }, effectiveHostBaseUrl);

    window.addEventListener('message', (evt) => {
      const d = evt.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'tavern:scriptError') {
        scriptErrors.push({ scriptName: d.scriptName, message: d.message });
      } else if (d.type === 'tavern:helperControl') {
        H.replyToHelperControl(evt.source, d, async ({ op, payload }) => {
          if (op === 'regexGet') {
            return { ok: true, data: { regexes: savedRegexes[payload.scope] || [] } };
          }
          if (op === 'regexReplace') {
            savedRegexes[payload.scope] = Array.isArray(payload.regexes) ? payload.regexes : [];
            return { ok: true, data: { regexes: savedRegexes[payload.scope] } };
          }
          if (op === 'scriptTreesGet') {
            return { ok: true, data: { ok: true, type: payload.type, trees: scriptTrees[payload.type] || [] } };
          }
          if (op === 'scriptTreesReplace') {
            scriptTrees[payload.type] = Array.isArray(payload.trees) ? payload.trees : [];
            window.__tavernSetScriptTreesSync(payload.type, scriptTrees[payload.type]);
            return { ok: true, data: { ok: true, changed: true, type: payload.type, trees: scriptTrees[payload.type] } };
          }
          return { ok: false, error: 'unsupported ' + op };
        });
      }
    });

    const arkSimContent = \`
      const s = document.createElement('style');
      s.textContent = '.ark-e2e-card { display: block; height: 140px; background: rgb(18, 52, 86); color: rgb(255, 255, 255); }';
      document.head.appendChild(s);

      window.parent.__ARK_STATUSBAR_ACTIVE_LOCK__ = true;
      window.parent.__ARK_PAGEHIDE_COUNT__ = 0;

      const styleWrap = $('<div>').attr('script_id', getScriptId()).append($('head > style', document).clone()).appendTo('head');
      const $mesText = $('#chat > .mes[mesid="0"] .mes_text');
      const $mount = $('<div class="ark-e2e-card">ARK E2E Mounted</div>');
      $mesText.append($mount);

      window.parent.__TRIGGER_SWIPE__ = async () => {
        SillyTavern.chat[0].swipe_id = 1;
        SillyTavern.chat[0].mes = SillyTavern.chat[0].swipes[1];
        await SillyTavern.saveChat();
        await SillyTavern.reloadCurrentChat();
      };

      $(window).on('pagehide', () => {
        window.parent.__ARK_PAGEHIDE_COUNT__ += 1;
        delete window.parent.__ARK_STATUSBAR_ACTIVE_LOCK__;
        $mount.remove();
        styleWrap.remove();
      });
    \`;

    // Intentionally omits pagehide cleanup to verify cleanup_protector automatically cleans
    // parent global writes (__CUSTOM_LOCK__), parent.document.createElement nodes, and Shadow DOM hosts!
    const protectorAndModalSimContent = \`
      window.parent.__CUSTOM_LOCK__ = 1;
      const customDiv = window.parent.document.createElement('div');
      customDiv.id = 'protector-custom-div';
      customDiv.textContent = 'Created via parentDocumentProxy';
      window.parent.document.body.appendChild(customDiv);

      const shadowHost = window.parent.document.createElement('div');
      shadowHost.id = 'pm-shadow-confirm-host';
      const sr = shadowHost.attachShadow({ mode: 'open' });
      const btn = window.parent.document.createElement('button');
      btn.id = 'pm-shadow-upgrade-btn';
      btn.textContent = '更新综合世界书至 v1.42';
      let confirmAttempts = 0;
      let confirmedRunCount = 0;
      btn.addEventListener('click', () => {
        confirmAttempts += 1;
        const view = window.parent.document.defaultView;
        if (!view.confirm('更新《明日方舟剧情世界书》至 v1.42？')) return;
        confirmedRunCount += 1;
      });
      sr.appendChild(btn);
      window.parent.document.body.appendChild(shadowHost);

      window.parent.__READ_MODAL_STATE__ = () => ({ confirmAttempts, confirmedRunCount });

      const leakyStyle = document.createElement('style');
      leakyStyle.textContent = '.leaky-sim { opacity: 0.9; }';
      document.head.appendChild(leakyStyle);
      $('<div>').attr('script_id', getScriptId()).append($('head > style', document).clone()).appendTo('head');
    \`;

    const pmSimContent = \`
      window.parent.__PM_PROMISE__ = (async () => {
        const res = {};
        const view = window.parent.document.defaultView;
        res.parentLocationHref = window.parent.location.href;
        res.viewLocationHref = view.location.href;
        res.parentOrigin = window.parent.origin;
        res.parentDocBaseUri = window.parent.document.baseURI;

        // Must construct relative URLs against view.location.href with ZERO Invalid URL in about:srcdoc!
        const apiBase = new URL('api/', view.location.href).href;
        res.constructedApiBase = apiBase;

        // view.localStorage setItem/getItem must succeed without SecurityError via fallbackHostStorage
        view.localStorage.setItem('pm_book_version', '1.42');
        res.storedBookVersion = view.localStorage.getItem('pm_book_version');

        const settingsResp = await view.fetch(new URL('settings/get', apiBase).href, { method: 'POST', body: '{}' });
        const settingsJson = await settingsResp.json();
        res.initialWorldNames = settingsJson.world_names;
        res.presetNames = settingsJson.openai_setting_names;
        res.enableExtensions = settingsJson.enable_extensions;

        const missingResp = await view.fetch(new URL('worldinfo/get', apiBase).href, {
          method: 'POST',
          body: JSON.stringify({ name: 'BrandNewPlotBook' }),
        });
        res.missingStatus = missingResp.status;
        res.missingBody = await missingResp.json();

        const pCtx = window.parent.SillyTavern.getContext();
        await pCtx.saveWorldInfo('BrandNewPlotBook', { entries: { '0': { uid: 0, comment: 'PlotEntry', content: 'saved' } } }, true);
        res.updatedWorldNames = await SillyTavern.updateWorldInfoList();
        res.sandboxWorldbookNames = TavernHelper.getWorldbookNames();
        res.forwardedWorldInfoNames = SillyTavern.getWorldInfoNames();

        const savedResp = await view.fetch(new URL('worldinfo/get', apiBase).href, {
          method: 'POST',
          body: JSON.stringify({ name: 'BrandNewPlotBook' }),
        });
        res.savedBookBody = await savedResp.json();

        // Synchronous getTavernRegexes({ type: 'global' }).find(...) + updateTavernRegexesWith
        const initialList = getTavernRegexes({ type: 'global' });
        res.syncIsArray = Array.isArray(initialList);
        res.foundInitialRegex = Boolean(initialList.find((r) => r.script_name === 'InitGlobal'));
        await updateTavernRegexesWith(
          (list) => [...list, { id: 'pm-tri', script_name: '三标签正则', enabled: true, find_regex: '/x/g', replace_string: 'y', trim_strings: '' }],
          { type: 'global' },
        );
        res.foundNewRegexSync = Boolean(getTavernRegexes({ type: 'global' }).find((r) => r.script_name === '三标签正则'));

        // Synchronous getScriptTrees({ type: 'character' }).filter(...) + updateScriptTreesWith round-trip
        const syncTrees = getScriptTrees({ type: 'character' });
        res.syncTreesIsArray = Array.isArray(syncTrees);
        res.locatedSelf = Boolean(syncTrees.filter((n) => n.enabled).find((n) => n.id === getScriptId()));
        await updateScriptTreesWith(
          (list) => list.map((n) => (n.id === getScriptId() ? { ...n, content: '// pm v2.9' } : n)),
          { type: 'character' },
        );
        const treesAfter = getScriptTrees({ type: 'character' });
        res.updatedTreeContent = treesAfter.find((n) => n.id === getScriptId())?.content || null;
        return res;
      })();
    \`;

    const stageHtml = H.buildHelperScriptsStageHtml(
      [
        { id: 'ark-sim-1', name: 'ARK Sim', content: arkSimContent },
        { id: 'protector-sim-1', name: 'Protector Sim', content: protectorAndModalSimContent },
        { id: 'pm-sim-1', name: 'Plot Manager Sim', content: pmSimContent },
      ],
      { userName: 'Doctor', charName: 'Amiya' },
    );

    const srcDoc = H.buildSandboxedSrcDoc(stageHtml, {
      helperRuntime: true,
      widgetId: 'e2e-helper-1',
      cardId: 'ark',
      charName: 'Amiya',
      userName: 'Doctor',
      chatSlot: 'default',
      activeGreetingIndex: 0,
      greetings,
      statData: {},
      storyTurns: [],
      worldbooks: [],
      worldbookNames: Array.from(worldbooks.keys()),
      globalWorldbookNames: [],
      charWorldbookName: 'ExistingLore',
      scopedRegexes: savedRegexes,
    });

    const iframe = document.createElement('iframe');
    iframe.sandbox = 'allow-scripts allow-same-origin';
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    iframeRef = iframe;
    const teardownBridge = H.installPanelBridge(iframe);

    await new Promise((resolve) => {
      iframe.onload = () => {
        iframe.contentWindow.addEventListener('securitypolicyviolation', (e) => {
          cspViolations.push({ doc: 'helper-iframe', directive: e.effectiveDirective, blocked: e.blockedURI });
        });
        resolve();
      };
      iframe.srcdoc = srcDoc;
    });

    await new Promise((r) => setTimeout(r, 150));

    // Exercise Top-Layer <dialog> window.confirm + Shadow DOM button click replay inside no-allow-modals about:srcdoc host
    const shadowHost = document.getElementById('pm-shadow-confirm-host');
    const shadowBtn = shadowHost?.shadowRoot?.getElementById('pm-shadow-upgrade-btn');
    shadowBtn?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true }));
    shadowBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));

    const modalAfterFirstClick = {
      dialogOpen: Boolean(modalDialog.open),
      dialogIsTopLayerModal: Boolean(modalDialog.matches(':modal')),
      dialogMessage: modalMsgEl.textContent || '',
      stateBeforeApprove: window.__READ_MODAL_STATE__?.() || null,
    };

    modalConfirmBtn.click();
    await new Promise((r) => setTimeout(r, 50));

    const modalAfterConfirmReplay = {
      dialogOpen: Boolean(modalDialog.open),
      stateAfterApprove: window.__READ_MODAL_STATE__?.() || null,
    };

    const mesText = document.querySelector('#chat > .mes[mesid="0"] .mes_text');
    const mountedEl = mesText?.querySelector('.ark-e2e-card');
    const mountedStyle = mountedEl ? window.getComputedStyle(mountedEl) : null;
    const customDiv = document.getElementById('protector-custom-div');
    const beforeTeardown = {
      mesTextHidden: Boolean(mesText?.hidden),
      hasMountedEl: Boolean(mountedEl),
      mountedHeight: mountedEl?.getBoundingClientRect?.().height || 0,
      mountedBg: mountedStyle?.backgroundColor || '',
      headScriptStyleDivs: document.head.querySelectorAll('div[script_id]').length,
      hasActiveLock: Boolean(window.__ARK_STATUSBAR_ACTIVE_LOCK__),
      hasCustomLock: window.__CUSTOM_LOCK__ === 1,
      hasCustomDiv: Boolean(customDiv),
      customDivStageId: customDiv?.getAttribute('data-th-stage-id') || null,
    };

    await window.__TRIGGER_SWIPE__();
    const pmFlow = await window.__PM_PROMISE__;

    teardownBridge();
    iframe.remove();
    await new Promise((r) => setTimeout(r, 50));

    const afterTeardown = {
      pagehideCount: window.__ARK_PAGEHIDE_COUNT__,
      hasActiveLock: '__ARK_STATUSBAR_ACTIVE_LOCK__' in window,
      hasCustomLock: '__CUSTOM_LOCK__' in window,
      remainingCustomDiv: Boolean(document.getElementById('protector-custom-div')),
      remainingShadowHost: Boolean(document.getElementById('pm-shadow-confirm-host')),
      remainingStageTaggedNodes: document.querySelectorAll('[data-th-stage-id="e2e-helper-1"]').length,
      remainingScriptStyleDivs: document.head.querySelectorAll('div[script_id]').length,
      remainingMountedEl: Boolean(document.querySelector('.ark-e2e-card')),
    };

    reportToOuter({
      rawHostEnv,
      rawHostLocalStorageThrows,
      effectiveHostBaseUrl,
      modalAfterFirstClick,
      modalAfterConfirmReplay,
      beforeTeardown,
      swipeSwitches,
      activeGreetingIndex,
      pmFlow,
      afterTeardown,
      scriptErrors,
      pageErrors,
      cspViolations,
    });
  } catch (err) {
    reportToOuter({
      fatal: String(err?.stack || err),
      scriptErrors,
      pageErrors,
      cspViolations,
    });
  }
})();
</script>
</body>
</html>`;

      const outerPageHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Outer Antigravity Shell</title></head>
<body>
<iframe id="agy-host-srcdoc" sandbox="allow-scripts allow-same-origin" style="width:1024px;height:768px;border:0"></iframe>
<script>
(() => {
  const outerCspViolations = [];
  window.addEventListener('securitypolicyviolation', (e) => {
    outerCspViolations.push({ doc: 'outer', directive: e.effectiveDirective, blocked: e.blockedURI });
  });
  window.addEventListener('message', async (evt) => {
    const d = evt.data;
    if (!d || typeof d !== 'object' || d.type !== 'e2e:report') return;
    const payload = d.payload || {};
    if (outerCspViolations.length > 0) {
      payload.cspViolations = [...(payload.cspViolations || []), ...outerCspViolations];
    }
    await fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  });
  const hostFrame = document.getElementById('agy-host-srcdoc');
  hostFrame.srcdoc = ${JSON.stringify(hostSrcDocHtml).replace(/<\/script/gi, '<\\/script')};
})();
</script>
</body>
</html>`;

      const strictCsp = [
        "default-src 'none'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
        "img-src 'self' data: blob:",
        "font-src 'self' data: blob:",
      ].join('; ');

      let resolveReport!: (body: string) => void;
      const reportPromise = new Promise<string>((r) => {
        resolveReport = r;
      });

      const server = http.createServer((req, res) => {
        if (req.url === '/report' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            body += String(chunk);
          });
          req.on('end', () => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('ok');
            resolveReport(body);
          });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': strictCsp,
        });
        res.end(outerPageHtml);
      });

      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const expectedOrigin = `http://127.0.0.1:${port}`;
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-e2e-chrome-'));

      const child = spawn(
        chromeBin!,
        [
          '--headless=new',
          '--disable-gpu',
          '--disable-extensions',
          '--no-sandbox',
          `--user-data-dir=${userDataDir}`,
          `${expectedOrigin}/`,
        ],
        { stdio: 'ignore' },
      );

      let parsed: Record<string, any>;
      try {
        const raw = await Promise.race([
          reportPromise,
          new Promise<string>((_, reject) =>
            setTimeout(() => reject(new Error('Headless Chrome strict-CSP E2E timed out')), 25_000),
          ),
        ]);
        parsed = JSON.parse(raw) as Record<string, any>;
      } finally {
        try {
          child.kill();
        } catch {
          // ignore
        }
        server.close();
        setTimeout(() => {
          try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }, 250);
      }

      expect(parsed.fatal).toBeUndefined();
      expect(parsed.scriptErrors).toEqual([]);
      expect(parsed.pageErrors).toEqual([]);
      expect(parsed.cspViolations).toEqual([]);

      // Verify host genuinely ran inside about:srcdoc WITHOUT allow-modals
      expect(parsed.rawHostEnv).toEqual({
        locationHref: 'about:srcdoc',
        locationOrigin: 'null',
        documentUrl: 'about:srcdoc',
        documentBaseUri: `${expectedOrigin}/`,
        windowOrigin: expectedOrigin,
        nativeConfirmBlockedResult: false,
      });
      expect(parsed.rawHostLocalStorageThrows).toBe(true);
      expect(parsed.effectiveHostBaseUrl).toBe(`${expectedOrigin}/`);

      // Verify Top-Layer <dialog> window.confirm + Shadow DOM click replay inside no-allow-modals about:srcdoc host
      expect(parsed.modalAfterFirstClick).toEqual({
        dialogOpen: true,
        dialogIsTopLayerModal: true,
        dialogMessage: '更新《明日方舟剧情世界书》至 v1.42？',
        stateBeforeApprove: { confirmAttempts: 1, confirmedRunCount: 0 },
      });
      expect(parsed.modalAfterConfirmReplay).toEqual({
        dialogOpen: false,
        stateAfterApprove: { confirmAttempts: 2, confirmedRunCount: 1 },
      });

      expect(parsed.beforeTeardown).toEqual({
        mesTextHidden: false,
        hasMountedEl: true,
        mountedHeight: 140,
        mountedBg: 'rgb(18, 52, 86)',
        headScriptStyleDivs: 2,
        hasActiveLock: true,
        hasCustomLock: true,
        hasCustomDiv: true,
        customDivStageId: 'e2e-helper-1',
      });

      expect(parsed.swipeSwitches).toEqual([1]);
      expect(parsed.activeGreetingIndex).toBe(1);

      expect(parsed.pmFlow).toEqual({
        parentLocationHref: `${expectedOrigin}/`,
        viewLocationHref: `${expectedOrigin}/`,
        parentOrigin: expectedOrigin,
        parentDocBaseUri: `${expectedOrigin}/`,
        constructedApiBase: `${expectedOrigin}/api/`,
        storedBookVersion: '1.42',
        initialWorldNames: ['ExistingLore'],
        presetNames: ['DefaultPreset'],
        enableExtensions: true,
        missingStatus: 200,
        missingBody: { entries: {} },
        updatedWorldNames: ['ExistingLore', 'BrandNewPlotBook'],
        sandboxWorldbookNames: ['ExistingLore', 'BrandNewPlotBook'],
        forwardedWorldInfoNames: ['ExistingLore', 'BrandNewPlotBook'],
        savedBookBody: { entries: { '0': { uid: 0, comment: 'PlotEntry', content: 'saved' } } },
        syncIsArray: true,
        foundInitialRegex: true,
        foundNewRegexSync: true,
        syncTreesIsArray: true,
        locatedSelf: true,
        updatedTreeContent: '// pm v2.9',
      });

      // Verify cleanup_protector automatically restored __CUSTOM_LOCK__ and removed all [data-th-stage-id] nodes
      expect(parsed.afterTeardown).toEqual({
        pagehideCount: 1,
        hasActiveLock: false,
        hasCustomLock: false,
        remainingCustomDiv: false,
        remainingShadowHost: false,
        remainingStageTaggedNodes: 0,
        remainingScriptStyleDivs: 0,
        remainingMountedEl: false,
      });
    },
    30_000,
  );
});
