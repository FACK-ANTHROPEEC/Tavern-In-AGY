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
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';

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

    // Withdrawn script_trees MCP actions must NOT be accepted
    expect((await callRaw('story_app_get_script_trees', { type: 'character' })).isError).toBe(true);
    expect((await callRaw('story_app_replace_script_trees', { type: 'character', trees: [] })).isError).toBe(true);
  });
});

describe('Helper host DOM mount & Plot Manager flows: real headless Chrome strict-CSP E2E', () => {
  const chromeBin = findLocalChromeBinary();
  const itWithChrome = chromeBin ? it : it.skip;
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const strictCsp = [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
  ].join('; ');

  function getEsbuildWithRawPlugin() {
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
    return { esbuild, rawPlugin };
  }

  async function runHeadlessChromePage(opts: {
    outerHtml: string;
    timeoutMs: number;
    tmpPrefix: string;
    handleRoute?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean;
  }): Promise<{ parsed: Record<string, any>; expectedOrigin: string }> {
    let settled = false;
    let resolveReport!: (body: string) => void;
    const reportPromise = new Promise<string>((r) => {
      resolveReport = r;
    });

    const httpServer = http.createServer((req, res) => {
      if (opts.handleRoute?.(req, res)) return;
      if (req.url === '/report' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('ok');
          settled = true;
          resolveReport(body);
        });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': strictCsp,
      });
      res.end(opts.outerHtml);
    });

    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const expectedOrigin = `http://127.0.0.1:${port}`;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), opts.tmpPrefix));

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

    let rejectChild!: (err: Error) => void;
    const childFailurePromise = new Promise<never>((_, reject) => {
      rejectChild = reject;
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        rejectChild(err instanceof Error ? err : new Error(String(err)));
      }
    });
    child.on('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        rejectChild(new Error(`Headless Chrome exited prematurely before /report (code=${code}, signal=${signal})`));
      }
    });

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        reportPromise,
        childFailurePromise,
        new Promise<string>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error(`Headless Chrome strict-CSP E2E timed out after ${opts.timeoutMs}ms`)),
            opts.timeoutMs,
          );
        }),
      ]);
      return { parsed: JSON.parse(raw) as Record<string, any>, expectedOrigin };
    } finally {
      settled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      try {
        child.kill();
      } catch {
        // ignore
      }
      httpServer.close();
      const cleanupTimer = setTimeout(() => {
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }, 250);
      cleanupTimer.unref();
    }
  }

  itWithChrome(
    'runs inside a TRUE nested about:srcdoc host iframe WITHOUT allow-modals: virtual Location/localStorage, cleanup_protector, async callGenericPopup Top-Layer dialog, style penetration, swipe switch, and Plot Manager flows under strict CSP',
    async () => {
      const { esbuild, rawPlugin } = getEsbuildWithRawPlugin();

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
<dialog id="host-script-modal" aria-label="脚本弹窗">
  <p id="host-script-modal-msg"></p>
  <input id="host-script-modal-input" type="text" hidden />
  <button type="button" id="host-script-modal-cancel">取消</button>
  <button type="button" id="host-script-modal-confirm">确认</button>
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

    // Async Top-Layer <dialog> for SillyTavern.callGenericPopup (no window.confirm override, no DOM click replay)
    const modalDialog = document.getElementById('host-script-modal');
    const modalMsgEl = document.getElementById('host-script-modal-msg');
    const modalInputEl = document.getElementById('host-script-modal-input');
    const modalCancelBtn = document.getElementById('host-script-modal-cancel');
    const modalConfirmBtn = document.getElementById('host-script-modal-confirm');
    const POPUP_TYPE = { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4 };
    const POPUP_RESULT = { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null };
    let activePopup = null;
    const popupSnapshots = [];

    const finishActivePopup = (confirmed) => {
      const popup = activePopup;
      activePopup = null;
      if (modalDialog.open) modalDialog.close();
      if (!popup) return;
      if (!confirmed) {
        popup.resolve(popup.type === POPUP_TYPE.INPUT ? false : POPUP_RESULT.NEGATIVE);
        return;
      }
      if (popup.type === POPUP_TYPE.INPUT) {
        popup.resolve(modalInputEl.value);
      } else {
        popup.resolve(POPUP_RESULT.AFFIRMATIVE);
      }
    };
    modalConfirmBtn.addEventListener('click', () => finishActivePopup(true));
    modalCancelBtn.addEventListener('click', () => finishActivePopup(false));
    modalDialog.addEventListener('cancel', (evt) => {
      evt.preventDefault();
      finishActivePopup(false);
    });

    const openHostPopup = (content, type, inputValue) => new Promise((resolve) => {
      const resolvedType = typeof type === 'number' ? type : POPUP_TYPE.CONFIRM;
      const text = typeof content === 'string'
        ? content
        : (content && typeof content === 'object' && 'textContent' in content ? String(content.textContent || '') : String(content ?? ''));
      modalMsgEl.textContent = text;
      modalInputEl.hidden = resolvedType !== POPUP_TYPE.INPUT;
      modalInputEl.value = resolvedType === POPUP_TYPE.INPUT ? String(inputValue ?? '') : '';
      activePopup = { type: resolvedType, resolve };
      if (!modalDialog.open) modalDialog.showModal();
      popupSnapshots.push({
        type: resolvedType,
        message: text,
        dialogOpen: Boolean(modalDialog.open),
        dialogIsTopLayerModal: Boolean(modalDialog.matches(':modal')),
      });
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
      POPUP_TYPE,
      POPUP_RESULT,
      callGenericPopup: (content, type, inputValue) => openHostPopup(content, type, inputValue),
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
    const protectorSimContent = \`
      window.parent.__CUSTOM_LOCK__ = 1;
      const customDiv = window.parent.document.createElement('div');
      customDiv.id = 'protector-custom-div';
      customDiv.textContent = 'Created via parentDocumentProxy';
      window.parent.document.body.appendChild(customDiv);

      const shadowHost = window.parent.document.createElement('div');
      shadowHost.id = 'pm-shadow-host';
      const sr = shadowHost.attachShadow({ mode: 'open' });
      const badge = window.parent.document.createElement('span');
      badge.textContent = 'Shadow DOM Child';
      sr.appendChild(badge);
      window.parent.document.body.appendChild(shadowHost);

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
        return res;
      })();

      // Async callGenericPopup Top-Layer <dialog> flow driven from inside helper iframe
      window.parent.__RUN_ASYNC_POPUPS__ = async () => {
        const confirmOk = await SillyTavern.callGenericPopup(
          '确认更新《明日方舟剧情世界书》至 v1.42？',
          SillyTavern.POPUP_TYPE.CONFIRM,
        );
        const inputVal = await SillyTavern.getContext().callGenericPopup(
          '输入版本备注',
          SillyTavern.POPUP_TYPE.INPUT,
          'v1.42',
        );
        const confirmCancel = await SillyTavern.callGenericPopup(
          '取消测试弹窗',
          SillyTavern.POPUP_TYPE.CONFIRM,
        );
        return { confirmOk, inputVal, confirmCancel };
      };
    \`;

    const stageHtml = H.buildHelperScriptsStageHtml(
      [
        { id: 'ark-sim-1', name: 'ARK Sim', content: arkSimContent },
        { id: 'protector-sim-1', name: 'Protector Sim', content: protectorSimContent },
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

    // Exercise async callGenericPopup Top-Layer <dialog> inside no-allow-modals about:srcdoc host
    const waitDialogOpen = async () => {
      for (let i = 0; i < 40; i += 1) {
        if (modalDialog.open) return true;
        await new Promise((r) => setTimeout(r, 10));
      }
      return false;
    };
    const popupPromise = window.__RUN_ASYNC_POPUPS__();
    await waitDialogOpen();
    modalConfirmBtn.click();
    await waitDialogOpen();
    modalInputEl.value = 'v1.42-ok';
    modalConfirmBtn.click();
    await waitDialogOpen();
    modalCancelBtn.click();
    const asyncPopupResults = await popupPromise;
    const dialogOpenAfterPopups = Boolean(modalDialog.open);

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
      remainingShadowHost: Boolean(document.getElementById('pm-shadow-host')),
      remainingStageTaggedNodes: document.querySelectorAll('[data-th-stage-id="e2e-helper-1"]').length,
      remainingScriptStyleDivs: document.head.querySelectorAll('div[script_id]').length,
      remainingMountedEl: Boolean(document.querySelector('.ark-e2e-card')),
    };

    reportToOuter({
      rawHostEnv,
      rawHostLocalStorageThrows,
      effectiveHostBaseUrl,
      popupSnapshots,
      asyncPopupResults,
      dialogOpenAfterPopups,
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

      const { parsed, expectedOrigin } = await runHeadlessChromePage({
        outerHtml: outerPageHtml,
        timeoutMs: 30_000,
        tmpPrefix: 'tavern-e2e-chrome-',
      });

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

      // Verify async callGenericPopup Top-Layer <dialog> inside no-allow-modals about:srcdoc host
      expect(parsed.popupSnapshots).toEqual([
        {
          type: 2,
          message: '确认更新《明日方舟剧情世界书》至 v1.42？',
          dialogOpen: true,
          dialogIsTopLayerModal: true,
        },
        {
          type: 3,
          message: '输入版本备注',
          dialogOpen: true,
          dialogIsTopLayerModal: true,
        },
        {
          type: 2,
          message: '取消测试弹窗',
          dialogOpen: true,
          dialogIsTopLayerModal: true,
        },
      ]);
      expect(parsed.asyncPopupResults).toEqual({
        confirmOk: 1,
        inputVal: 'v1.42-ok',
        confirmCancel: 0,
      });
      expect(parsed.dialogOpenAfterPopups).toBe(false);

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
    45_000,
  );

  itWithChrome(
    'real AppView + styles.css in nested about:srcdoc Chrome: keeps #chat > .mes[mesid="0"] .mes_text mounted UI visible when hiddenFloors > 0 (>10 floors), preserves DOM identity across hiddenFloors > 0 <-> 0 toggles, collapses empty/probe-only shell to 0px, handles async callGenericPopup, and keeps host valHooks.textarea leak-free across card switch',
    async () => {
      const { esbuild, rawPlugin } = getEsbuildWithRawPlugin();
      const bundled = await esbuild.build({
        entryPoints: [path.join(repoRoot, 'src/ui/main.tsx')],
        bundle: true,
        write: false,
        outdir: 'out',
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        jsx: 'automatic',
        plugins: [rawPlugin],
      });
      const jsOut = bundled.outputFiles.find((f) => f.path.endsWith('.js'));
      const cssOut = bundled.outputFiles.find((f) => f.path.endsWith('.css'));
      expect(jsOut, 'Expected esbuild JS output for src/ui/main.tsx').toBeDefined();
      expect(cssOut, 'Expected esbuild CSS output for src/ui/styles.css').toBeDefined();
      const appJs = jsOut!.text.replace(/<\/script/gi, '<\\/script');
      const appCss = cssOut!.text.replace(/<\/style/gi, '<\\/style');

      // Spin up a REAL mcp-server with 2 cards and 6 turns (>10 floors => hiddenFloors > 0)
      const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-real-app-e2e-'));
      let serverModule: typeof import('../src/agy/mcp-server.js') | undefined;
      let client: Client | undefined;
      let parsed: Record<string, any>;

      try {
        vi.resetModules();
        vi.stubEnv('TAVERN_DATA_DIR', tempDataDir);
        vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
        serverModule = await import('../src/agy/mcp-server.js');
        client = new Client({ name: 'real-app-hidden-floors-e2e', version: '1.0.0' });
        const [hostTransport, appTransport] = InMemoryTransport.createLinkedPair();
        await serverModule.server.connect(hostTransport);
        await client.connect(appTransport);
        routeAppToolCalls(client);

      const probePngDataUri =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

      const emptyCardImport = (
        await client.callTool({
          name: 'story_app_import_card',
          arguments: {
            filename: 'empty-card.json',
            jsonText: JSON.stringify({
              spec: 'chara_card_v2',
              data: {
                name: '无扩展角色',
                first_mes: '空白角色开场白正文',
                extensions: {
                  tavern_helper: {
                    scripts: [
                      {
                        id: 'noop-helper-1',
                        name: 'Noop Helper',
                        content: 'window.parent.__NOOP_HELPER_LOADED__ = true;',
                        enabled: true,
                      },
                    ],
                  },
                },
              },
            }),
          },
        })
      ).structuredContent as Record<string, any>;
      const emptyCardId = emptyCardImport.config.activeCardId as string;

      const arkCardImport = (
        await client.callTool({
          name: 'story_app_import_card',
          arguments: {
            filename: 'ark-hidden-floors.json',
            jsonText: JSON.stringify({
              spec: 'chara_card_v2',
              data: {
                name: '明日方舟',
                first_mes: '开场白0正文_应该折叠隐藏',
                alternate_greetings: ['开场白1正文_备用开场'],
                extensions: {
                  tavern_helper: {
                    scripts: [
                      {
                        id: 'ark-ui-hidden-floors-sim',
                        name: 'ARK_UI Sim',
                        content: `
                          const $mesText = $('#chat > .mes[mesid="0"] .mes_text');
                          const $panel = $('<div class="ark-ui-mounted" style="display:block;height:120px;background:rgb(20,60,100);color:#fff;">ARK_UI Live</div>');
                          $mesText.append($panel);
                          $(window).on('pagehide', () => { $panel.remove(); });
                        `,
                        enabled: true,
                      },
                    ],
                  },
                },
              },
            }),
          },
        })
      ).structuredContent as Record<string, any>;
      const arkCardId = arkCardImport.config.activeCardId as string;

      // Seed 6 turns on both cards => 12 message floors + 1 opening = 13 floors > visibleFloorLimit (10) => hiddenFloors = 3
      const storyLog = new StoryLogStore(tempDataDir);
      const arkKey = resolveStoryKey(arkCardId, 'default');
      const emptyKey = resolveStoryKey(emptyCardId, 'default');
      for (let i = 1; i <= 6; i += 1) {
        storyLog.appendTurn(arkKey, {
          userMessage: `博士指令 ${i}`,
          narrative: `罗德岛第 ${i} 回合剧情推进。`,
        });
        storyLog.appendTurn(emptyKey, {
          userMessage: `空白角色输入 ${i}`,
          narrative: i === 6 ? `终章画面 ![cg](${probePngDataUri})` : `空白角色第 ${i} 回合正文。`,
        });
      }

      const appSrcDocHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Real AppView about:srcdoc Host</title>
<style>${appCss}</style>
</head>
<body>
<div id="root"></div>
<script>${appJs}</script>
</body>
</html>`;

      const outerHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Real AppView E2E Outer Harness</title></head>
<body>
<iframe id="real-app-frame" sandbox="allow-scripts allow-same-origin" style="width:1280px;height:900px;border:0"></iframe>
<script>
(async () => {
  const appFrame = document.getElementById('real-app-frame');
  const cspViolations = [];
  const pageErrors = [];
  window.addEventListener('securitypolicyviolation', (e) => {
    cspViolations.push({ doc: 'outer', directive: e.effectiveDirective, blocked: e.blockedURI });
  });

  // Bridge MCP App JSON-RPC 2.0 protocol to the real Node mcp-server
  window.addEventListener('message', async (evt) => {
    if (evt.source !== appFrame.contentWindow) return;
    const msg = evt.data;
    if (!msg || msg.jsonrpc !== '2.0' || !msg.method) return;
    if (msg.method === 'ui/initialize') {
      appFrame.contentWindow.postMessage({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2026-01-26',
          hostInfo: { name: 'real-app-e2e-host', version: '1.0.0' },
          hostCapabilities: { serverTools: {} },
          hostContext: { theme: 'dark' },
        },
      }, '*');
      return;
    }
    if (msg.method === 'tools/call') {
      try {
        const resp = await fetch('/mcp-rpc', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msg.params),
        });
        const result = await resp.json();
        appFrame.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
      } catch (err) {
        appFrame.contentWindow.postMessage({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: String(err) },
        }, '*');
      }
    }
  });

  const waitFor = async (predicate, label, timeoutMs = 10000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const val = predicate();
        if (val) return val;
      } catch {}
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('Timed out waiting for: ' + label);
  };

  try {
    await new Promise((resolve) => {
      appFrame.onload = () => {
        const w = appFrame.contentWindow;
        w.addEventListener('error', (e) => pageErrors.push({ doc: 'app', message: e.message }));
        w.addEventListener('unhandledrejection', (e) => pageErrors.push({ doc: 'app-rej', message: String(e.reason?.message || e.reason) }));
        w.addEventListener('securitypolicyviolation', (e) => cspViolations.push({ doc: 'app', directive: e.effectiveDirective, blocked: e.blockedURI }));
        resolve();
      };
      appFrame.srcdoc = ${JSON.stringify(appSrcDocHtml).replace(/<\/script/gi, '<\\/script')};
    });

    const win = appFrame.contentWindow;
    const doc = appFrame.contentDocument;

    // Wait for real AppView bootstrap + helper script mount inside #chat > .mes[mesid="0"] .mes_text while hiddenFloors > 0
    await waitFor(
      () => doc.querySelector('.load-more-floors-btn') && doc.querySelector('#chat > .mes[mesid="0"] .mes_text .ark-ui-mounted'),
      'initial hiddenFloors > 0 with ARK_UI mounted',
    );

    const mesTextRef = doc.querySelector('#chat > .mes[mesid="0"] .mes_text');
    const arkMountedRef = mesTextRef.querySelector('.ark-ui-mounted');
    const shellWhenHidden = doc.querySelector('.st-compat-opening-shell');
    const loadMoreBtn1 = doc.querySelector('.load-more-floors-btn');
    const valHookBeforeSwitch = win.jQuery?.valHooks?.textarea || null;
    const valHookInstalledBefore = Boolean(win.jQuery?.__tavernComposerValHookInstalled);
    const tempValHookStateBefore = Boolean(win.jQuery?.__tavernTempValHookState);

    const stateHiddenInitial = {
      loadMoreText: loadMoreBtn1?.textContent?.trim() || '',
      hasOpeningHeader: doc.body.textContent.includes('#0 · 开场白'),
      hasOpeningProse: doc.body.textContent.includes('开场白0正文_应该折叠隐藏'),
      hasExpandOpeningBtn: doc.body.textContent.includes('展开开场白'),
      hasSwipeBar: Boolean(doc.querySelector('.greeting-swipe-bar')),
      hasShellClass: Boolean(shellWhenHidden),
      shellDisplay: shellWhenHidden ? win.getComputedStyle(shellWhenHidden).display : null,
      shellHeight: shellWhenHidden ? Math.round(shellWhenHidden.getBoundingClientRect().height) : 0,
      mesTextDisplay: win.getComputedStyle(mesTextRef).display,
      arkDisplay: win.getComputedStyle(arkMountedRef).display,
      arkHeight: Math.round(arkMountedRef.getBoundingClientRect().height),
    };

    // Click load-more button to transition hiddenFloors > 0 -> hiddenFloors === 0
    loadMoreBtn1.click();
    await waitFor(
      () => !doc.querySelector('.load-more-floors-btn') && doc.body.textContent.includes('#0 · 开场白'),
      'transition to hiddenFloors === 0',
    );

    const mesTextWhenZero = doc.querySelector('#chat > .mes[mesid="0"] .mes_text');
    const arkWhenZero = doc.querySelector('.ark-ui-mounted');
    const stateZeroFloors = {
      hasLoadMoreBtn: Boolean(doc.querySelector('.load-more-floors-btn')),
      hasOpeningHeader: doc.body.textContent.includes('#0 · 开场白'),
      hasSwipeBar: Boolean(doc.querySelector('.greeting-swipe-bar')),
      mesTextPreserved: mesTextWhenZero === mesTextRef,
      arkNodePreserved: arkWhenZero === arkMountedRef,
      arkDisplay: arkWhenZero ? win.getComputedStyle(arkWhenZero).display : null,
      arkHeight: arkWhenZero ? Math.round(arkWhenZero.getBoundingClientRect().height) : 0,
    };

    // Append turn #7 on server and push fresh tool-result => transitions hiddenFloors === 0 -> hiddenFloors > 0 again
    const appendResp = await fetch('/append-ark-turn', { method: 'POST' });
    const freshArkBootstrap = await appendResp.json();
    win.postMessage({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: freshArkBootstrap,
    }, '*');
    await waitFor(
      () => doc.querySelector('.load-more-floors-btn') && !doc.body.textContent.includes('#0 · 开场白'),
      'transition back to hiddenFloors > 0 after turn 7',
    );

    const mesTextHiddenAgain = doc.querySelector('#chat > .mes[mesid="0"] .mes_text');
    const arkHiddenAgain = doc.querySelector('.ark-ui-mounted');
    const stateHiddenAgain = {
      loadMoreText: doc.querySelector('.load-more-floors-btn')?.textContent?.trim() || '',
      hasOpeningHeader: doc.body.textContent.includes('#0 · 开场白'),
      hasSwipeBar: Boolean(doc.querySelector('.greeting-swipe-bar')),
      mesTextPreserved: mesTextHiddenAgain === mesTextRef,
      arkNodePreserved: arkHiddenAgain === arkMountedRef,
      mesTextDisplay: mesTextHiddenAgain ? win.getComputedStyle(mesTextHiddenAgain).display : null,
      arkDisplay: arkHiddenAgain ? win.getComputedStyle(arkHiddenAgain).display : null,
      arkHeight: arkHiddenAgain ? Math.round(arkHiddenAgain.getBoundingClientRect().height) : 0,
    };

    // Verify real AppView async callGenericPopup Top-Layer <dialog> inside no-allow-modals about:srcdoc
    const confirmPromise = win.SillyTavern.callGenericPopup('真实AppView确认测试', win.SillyTavern.POPUP_TYPE.CONFIRM);
    const confirmDialog = await waitFor(
      () => {
        const d = doc.querySelector('dialog[aria-label="脚本操作确认"]');
        return d && d.open ? d : null;
      },
      'AppView confirm dialog',
    );
    const confirmDialogIsModal = Boolean(confirmDialog.matches(':modal'));
    confirmDialog.querySelector('.btn-primary').click();
    const confirmResult = await confirmPromise;

    const inputPromise = win.SillyTavern.callGenericPopup('真实AppView输入测试', win.SillyTavern.POPUP_TYPE.INPUT, 'init');
    const inputDialog = await waitFor(
      () => {
        const d = doc.querySelector('dialog[aria-label="脚本输入提示"]');
        return d && d.open ? d : null;
      },
      'AppView input dialog',
    );
    const inputDialogIsModal = Boolean(inputDialog.matches(':modal'));
    const inputEl = inputDialog.querySelector('input');
    const nativeInputSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
    nativeInputSetter.call(inputEl, 'real-popup-value');
    inputEl.dispatchEvent(new win.Event('input', { bubbles: true }));
    inputDialog.querySelector('.btn-primary').click();
    const inputResult = await inputPromise;

    // Switch to card-empty (which has 6 turns => hiddenFloors > 0, no mounted UI, only probe img)
    const switchResp = await fetch('/select-empty-card', { method: 'POST' });
    const emptyBootstrap = await switchResp.json();
    win.postMessage({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: emptyBootstrap,
    }, '*');

    await waitFor(
      () =>
        !doc.querySelector('.ark-ui-mounted') &&
        doc.querySelector('.load-more-floors-btn') &&
        doc.querySelector('#chat > .mes[mesid="0"] .mes_text img[data-tavern-probe-img="1"]'),
      'empty card with hiddenFloors > 0 and probe img',
    );

    const emptyShell = doc.querySelector('.st-compat-opening-shell');
    const emptyMesText = doc.querySelector('#chat > .mes[mesid="0"] .mes_text');
    const probeCountBeforeClear = emptyMesText.querySelectorAll('img[data-tavern-probe-img="1"]').length;
    const shellWithProbe = {
      exists: Boolean(emptyShell),
      probeCount: probeCountBeforeClear,
      display: emptyShell ? win.getComputedStyle(emptyShell).display : null,
      height: emptyShell ? Math.round(emptyShell.getBoundingClientRect().height) : -1,
    };

    // Remove probe img so .mes_text has 0 children -> shell must still occupy 0px
    emptyMesText.innerHTML = '';
    const shellTrulyEmpty = {
      childCount: emptyMesText.childNodes.length,
      display: emptyShell ? win.getComputedStyle(emptyShell).display : null,
      height: emptyShell ? Math.round(emptyShell.getBoundingClientRect().height) : -1,
    };

    // Verify host jQuery.valHooks.textarea remained identical & leak-free across real card switch
    const valHookAfterSwitch = win.jQuery?.valHooks?.textarea || null;
    win.jQuery('#send_textarea').val('synced-after-card-switch');
    await new Promise((r) => setTimeout(r, 30));
    const composerValueAfterValHook = doc.getElementById('send_textarea')?.value || '';

    await fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stateHiddenInitial,
        stateZeroFloors,
        stateHiddenAgain,
        popupCheck: {
          confirmDialogIsModal,
          confirmResult,
          inputDialogIsModal,
          inputResult,
        },
        shellWithProbe,
        shellTrulyEmpty,
        valHookCheck: {
          installedBefore: valHookInstalledBefore,
          tempStateBefore: tempValHookStateBefore,
          sameReferenceAcrossCardSwitch: Boolean(valHookBeforeSwitch && valHookAfterSwitch === valHookBeforeSwitch),
          installedAfter: Boolean(win.jQuery?.__tavernComposerValHookInstalled),
          tempStateAfter: Boolean(win.jQuery?.__tavernTempValHookState),
          composerValueAfterValHook,
        },
        pageErrors,
        cspViolations,
      }),
    });
  } catch (err) {
    await fetch('/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fatal: String(err?.stack || err), pageErrors, cspViolations }),
    });
  }
})();
</script>
</body>
</html>`;

        const mcpClient = client;
        const result = await runHeadlessChromePage({
          outerHtml,
          timeoutMs: 45_000,
          tmpPrefix: 'tavern-e2e-realapp-',
          handleRoute(req, res) {
            if (req.url === '/mcp-rpc' && req.method === 'POST') {
              let body = '';
              req.on('data', (chunk) => {
                body += String(chunk);
              });
              req.on('end', async () => {
                try {
                  const params = JSON.parse(body) as { name: string; arguments?: Record<string, unknown> };
                  const rpcResult = await mcpClient.callTool({
                    name: params.name,
                    arguments: params.arguments ?? {},
                  });
                  res.writeHead(200, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify(rpcResult));
                } catch (err) {
                  res.writeHead(500, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ isError: true, content: [{ type: 'text', text: String(err) }] }));
                }
              });
              return true;
            }
            if (req.url === '/append-ark-turn' && req.method === 'POST') {
              (async () => {
                storyLog.appendTurn(arkKey, {
                  userMessage: '博士指令 7',
                  narrative: '罗德岛第 7 回合剧情推进。',
                });
                const boot = await mcpClient.callTool({ name: 'story_app_bootstrap', arguments: {} });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(boot));
              })().catch((err) => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: String(err) }));
              });
              return true;
            }
            if (req.url === '/select-empty-card' && req.method === 'POST') {
              (async () => {
                const switched = await mcpClient.callTool({
                  name: 'story_app_update_config',
                  arguments: { activeCardId: emptyCardId },
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(switched));
              })().catch((err) => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: String(err) }));
              });
              return true;
            }
            return false;
          },
        });
        parsed = result.parsed;
      } finally {
        await client?.close();
        await serverModule?.server.close();
        vi.unstubAllEnvs();
        const cleanupTimer = setTimeout(() => {
          try {
            fs.rmSync(tempDataDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }, 250);
        cleanupTimer.unref();
      }

      expect(parsed.fatal).toBeUndefined();
      expect(parsed.pageErrors).toEqual([]);
      expect(parsed.cspViolations).toEqual([]);

      // (i) & (ii) When hiddenFloors > 0 (>10 floors), #0 chrome is folded while mounted UI stays genuinely visible
      expect(parsed.stateHiddenInitial).toMatchObject({
        hasOpeningHeader: false,
        hasOpeningProse: false,
        hasExpandOpeningBtn: false,
        hasSwipeBar: false,
        hasShellClass: true,
        mesTextDisplay: expect.not.stringMatching(/^none$/),
        arkDisplay: expect.not.stringMatching(/^none$/),
        arkHeight: 120,
      });
      expect(parsed.stateHiddenInitial.loadMoreText).toContain('还有 3 楼未显示');
      expect(parsed.stateHiddenInitial.shellDisplay).not.toBe('none');
      expect(parsed.stateHiddenInitial.shellHeight).toBeGreaterThanOrEqual(120);

      // Toggling hiddenFloors > 0 -> 0 shows opening chrome WITHOUT unmounting/rebuilding .mes_text or mounted UI
      expect(parsed.stateZeroFloors).toEqual({
        hasLoadMoreBtn: false,
        hasOpeningHeader: true,
        hasSwipeBar: true,
        mesTextPreserved: true,
        arkNodePreserved: true,
        arkDisplay: 'block',
        arkHeight: 120,
      });

      // Toggling hiddenFloors === 0 -> > 0 folds opening chrome back WITHOUT unmounting/rebuilding .mes_text or mounted UI
      expect(parsed.stateHiddenAgain).toMatchObject({
        hasOpeningHeader: false,
        hasSwipeBar: false,
        mesTextPreserved: true,
        arkNodePreserved: true,
        arkDisplay: 'block',
        arkHeight: 120,
      });
      expect(parsed.stateHiddenAgain.loadMoreText).toContain('还有 5 楼未显示');
      expect(parsed.stateHiddenAgain.mesTextDisplay).not.toBe('none');

      // Real AppView async callGenericPopup Top-Layer <dialog> works cleanly in no-allow-modals about:srcdoc
      expect(parsed.popupCheck).toEqual({
        confirmDialogIsModal: true,
        confirmResult: 1,
        inputDialogIsModal: true,
        inputResult: 'real-popup-value',
      });

      // (iii) When .mes_text has only [data-tavern-probe-img="1"] or is empty while hiddenFloors > 0, .st-compat-opening-shell takes 0px
      expect(parsed.shellWithProbe).toEqual({
        exists: true,
        probeCount: 1,
        display: 'none',
        height: 0,
      });
      expect(parsed.shellTrulyEmpty).toEqual({
        childCount: 0,
        display: 'none',
        height: 0,
      });

      // Host jQuery.valHooks.textarea stayed identical & leak-free across real card switch
      expect(parsed.valHookCheck).toEqual({
        installedBefore: true,
        tempStateBefore: false,
        sameReferenceAcrossCardSwitch: true,
        installedAfter: true,
        tempStateAfter: false,
        composerValueAfterValHook: 'synced-after-card-switch',
      });
    },
    60_000,
  );
});
