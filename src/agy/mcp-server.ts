// 这里负责 MCP 启动、协议网关和模块注册，桌面侧栏与 Companion 共用这套动作。
// 新增侧栏操作先查 mcp/actions.ts。已有业务直接在对应模块注册，参考 mcp/cards.ts 的 registerCardActions。
// 新业务可以单独建模块，在这里传入所需服务。不要在注册时启动后台引擎，以免拖慢握手。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isDirectMain } from './is-direct-main.js';
import { resolveActiveGreetingIndex, resolveActiveOpeningGreeting } from '../core/analyzer-engine.js';
import { normalizeUpdateChannel } from '../core/update-check.js';
import { readDefaultReleasesUrl } from './update-service.js';
import { createUpdateCheckStore } from './update-store.js';
import { recoverInterruptedInstall } from './update-runtime.js';
import { runWithInProcessActivity } from './update-activity.js';
import { isUpdateWorkerRunning } from './update-lock.js';
import type * as AnalyzerRunnerModule from './analyzer-runner.js';
import type * as TableDbRunnerModule from './table-db-runner.js';
import type * as CommitTurnModule from './commit-turn.js';
import type * as ImDispatcherModule from './im-dispatcher.js';
import type * as TurnDeltaModule from './turn-delta.js';
import type * as ImProgressModule from './im-progress.js';
import type * as PromptAssemblerModule from '../core/prompt-assembler.js';
import type { TavernStorage as TavernStorageType } from '../core/storage.js';
import type {
  CharacterCard,
  Lorebook,
  RegexScript,
  ScopedVariablesSnapshot,
  SessionRuntime,
  TavernConfig,
  TavernHelperScript,
} from '../core/types.js';
import type { HeavySubsystems } from './mcp/context.js';

export const RUNTIME_VERSION = '0.16.0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let activeCrashLogDir =
  process.env.TAVERN_DATA_DIR ||
  process.env.PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'tavern-in-agy');

function isIgnorablePipeError(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const err = reason as { code?: unknown; message?: unknown };
  const code = typeof err.code === 'string' ? err.code : '';
  if (code === 'EPIPE' || code === 'EOF' || code === 'ERR_STREAM_DESTROYED' || code === 'ECONNRESET') {
    return true;
  }
  const msg = typeof err.message === 'string' ? err.message : '';
  return /\b(?:EPIPE|EOF|ERR_STREAM_DESTROYED|pipe has been ended)\b/i.test(msg);
}

function recordDaemonCrashShield(kind: string, reason: unknown): void {
  if (isIgnorablePipeError(reason)) return;
  const ts = new Date().toISOString();
  const detail =
    reason instanceof Error
      ? (reason.stack || `${reason.name}: ${reason.message}`)
      : typeof reason === 'string'
        ? reason
        : (() => {
            try {
              return JSON.stringify(reason);
            } catch {
              return String(reason);
            }
          })();
  const summary = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(detail).slice(0, 240);
  try {
    fs.mkdirSync(activeCrashLogDir, { recursive: true });
    fs.appendFileSync(path.join(activeCrashLogDir, 'mcp-crash.log'), `[${ts}] [${kind}] ${detail}\n`, 'utf8');
  } catch {
    // never throw from crash log writer
  }
  try {
    console.error(`[TavernInAGY] [${kind}] ${summary}`);
  } catch {
    // ignore stderr write failures
  }
}

function installDaemonProcessGuards(): void {
  process.stdout?.on?.('error', (err) => {
    recordDaemonCrashShield('stdout.error', err);
  });
  process.stdin?.on?.('error', (err) => {
    recordDaemonCrashShield('stdin.error', err);
  });
  process.on('uncaughtException', (err) => {
    recordDaemonCrashShield('uncaughtException', err);
  });
  process.on('unhandledRejection', (reason) => {
    recordDaemonCrashShield('unhandledRejection', reason);
  });
}

const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
];
const LATEST_MCP_PROTOCOL_VERSION = '2025-11-25';

interface EarlyStdioBridge {
  stdin: PassThrough;
  stdout: PassThrough;
  markHandedOff: () => void;
  waitForFirstTurnOrTimeout: (ms: number) => Promise<void>;
}

function createEarlyStdioBridge(): EarlyStdioBridge {
  const proxyStdin = new PassThrough();
  const proxyStdout = new PassThrough();
  let handedOff = false;
  let earlyScanBuf: Buffer = Buffer.alloc(0);
  let earlyInitId: string | number | null = null;
  let suppressedSdkDuplicateInit = false;
  let stdoutFilterBuf = '';
  let releaseGate: (() => void) | null = null;
  const firstFrameGate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });

  proxyStdout.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (earlyInitId === null || (suppressedSdkDuplicateInit && stdoutFilterBuf.length === 0)) {
      process.stdout.write(text);
      return;
    }
    stdoutFilterBuf += text;
    let nl = stdoutFilterBuf.indexOf('\n');
    while (nl !== -1) {
      const line = stdoutFilterBuf.slice(0, nl);
      stdoutFilterBuf = stdoutFilterBuf.slice(nl + 1);
      let suppress = false;
      if (!suppressedSdkDuplicateInit) {
        const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
        if (trimmed.length > 0) {
          try {
            const parsed = JSON.parse(trimmed) as {
              id?: unknown;
              result?: { serverInfo?: { name?: unknown }; protocolVersion?: unknown };
            };
            if (
              parsed &&
              parsed.id === earlyInitId &&
              parsed.result &&
              typeof parsed.result === 'object' &&
              parsed.result.serverInfo?.name === 'tavern-in-agy' &&
              typeof parsed.result.protocolVersion === 'string'
            ) {
              suppressedSdkDuplicateInit = true;
              suppress = true;
            }
          } catch {
            // forward non-JSON or malformed frame unchanged
          }
        }
      }
      if (!suppress) {
        process.stdout.write(line + '\n');
      }
      nl = stdoutFilterBuf.indexOf('\n');
    }
  });

  process.stdin.on('data', (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    // Always preserve exact raw byte stream in FIFO order for StdioServerTransport
    proxyStdin.write(buf);

    if (handedOff || earlyInitId !== null) {
      return;
    }
    earlyScanBuf = earlyScanBuf.length === 0 ? buf : Buffer.concat([earlyScanBuf, buf]);
    let nl = earlyScanBuf.indexOf(0x0a);
    while (nl !== -1) {
      const rawLine = earlyScanBuf.subarray(0, nl);
      earlyScanBuf = earlyScanBuf.subarray(nl + 1);
      const lineStr = rawLine.toString('utf8').replace(/\r$/, '');
      if (lineStr.length > 0) {
        try {
          const msg = JSON.parse(lineStr) as {
            jsonrpc?: unknown;
            id?: unknown;
            method?: unknown;
            params?: { protocolVersion?: unknown } | null;
          };
          if (
            msg &&
            typeof msg === 'object' &&
            msg.jsonrpc === '2.0' &&
            msg.method === 'initialize' &&
            (typeof msg.id === 'string' || typeof msg.id === 'number') &&
            msg.params &&
            typeof msg.params === 'object' &&
            !Array.isArray(msg.params)
          ) {
            earlyInitId = msg.id;
            earlyScanBuf = Buffer.alloc(0);
            const reqVer = typeof msg.params.protocolVersion === 'string' ? msg.params.protocolVersion : '';
            const protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(reqVer)
              ? reqVer
              : LATEST_MCP_PROTOCOL_VERSION;
            const fastReply =
              JSON.stringify({
                result: {
                  protocolVersion,
                  capabilities: {
                    resources: { listChanged: true },
                    tools: { listChanged: true },
                  },
                  serverInfo: {
                    name: 'tavern-in-agy',
                    version: RUNTIME_VERSION,
                  },
                },
                jsonrpc: '2.0',
                id: msg.id,
              }) + '\n';
            process.stdout.write(fastReply);
            releaseGate?.();
            releaseGate = null;
            return;
          }
        } catch {
          // defer malformed frame handling to SDK
        }
      }
      nl = earlyScanBuf.indexOf(0x0a);
    }
  });

  process.stdin.once('end', () => {
    proxyStdin.end();
  });

  return {
    stdin: proxyStdin,
    stdout: proxyStdout,
    markHandedOff: () => {
      handedOff = true;
      earlyScanBuf = Buffer.alloc(0);
      releaseGate?.();
      releaseGate = null;
    },
    waitForFirstTurnOrTimeout: (ms: number) =>
      new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, ms);
        timer.unref?.();
        void firstFrameGate.then(done);
      }),
  };
}

const runningAsDirectMain = isDirectMain(import.meta.url);
let earlyStdioBridge: EarlyStdioBridge | null = null;
if (runningAsDirectMain) {
  installDaemonProcessGuards();
  earlyStdioBridge = createEarlyStdioBridge();
  // Yield to libuv I/O poll once before synchronous ESM chunk linking so an already-queued
  // stdio `initialize` frame is answered in < 80 ms instead of waiting behind V8 module compile.
  await earlyStdioBridge.waitForFirstTurnOrTimeout(180);
}

const [
  { CARD_AVATAR_RESPONSE_BUDGET },
  { clearTurnHandoff },
  { claimPendingRpRelayToken },
  { McpServer },
  { StdioServerTransport },
  { z },
  { validateExternalProxyTargetUrl },
  { publishRuntimeDataDirPointer, TavernStorage },
  { addCardMediaOrigins },
  { isRegexSection },
  { withHelperScriptIds },
  { readableMvuData },
  { worldInfoEntryKey },
  { scanLorebooks },
  { StoryLogStore, resolveStoryKey },
  {
    applyMvuUpdates,
    extractInitVarFromLorebooks,
    extractInitVarFromText,
    mergeInitVarDefaults,
  },
  { resolveRegexScripts },
  { summarizeRewriteDocument },
  { countStoryFloors },
  {
    isChunkedRequestEnvelope,
    MCP_REQUEST_CHUNK_ACTION,
    MCP_RESPONSE_CHUNK_ACTION,
    McpRequestReassembler,
    McpResponseChunker,
    sliceBootstrapStoryTurns,
  },
  { createDefaultState, resolvePeriodicAnalyzerConfig, resolveTableDatabaseConfig },
  { DEFAULT_SESSION_ID, getActiveStoryKey },
  { APP_ONLY_META, createAppActionRegistry },
  {
    getCachedHelperOrigins,
    getEntryDisplayIndex,
    helperContentHash,
    isHtmlBeautifyRegex,
    regexResourceOrigins,
    regexRevision,
  },
  actions,
] = await Promise.all([
  import('../core/card-library.js'),
  import('../core/story-turn-handoff.js'),
  import('../core/relay-lease.js'),
  import('@modelcontextprotocol/sdk/server/mcp.js'),
  import('@modelcontextprotocol/sdk/server/stdio.js'),
  import('zod'),
  import('./external-api-client.js'),
  import('../core/storage.js'),
  import('../core/card-parser.js'),
  import('../core/regex-parser.js'),
  import('../core/helper-scripts.js'),
  import('../core/mvu-data.js'),
  import('../core/world-info.js'),
  import('../core/lorebook-engine.js'),
  import('../core/story-log.js'),
  import('../core/mvu-engine.js'),
  import('../core/regex-engine.js'),
  import('../core/rewrite-engine.js'),
  import('../core/memory-engine.js'),
  import('../core/mcp-response-chunker.js'),
  import('../core/types.js'),
  import('./mcp/context.js'),
  import('./mcp/registry.js'),
  import('./mcp/asset-metadata.js'),
  import('./mcp/actions.js'),
]);

export { validateExternalProxyTargetUrl };

const APP_URI = 'ui://story-studio/app.html';

const storage = new TavernStorage();
activeCrashLogDir = storage.rootDir;
const storyLog = new StoryLogStore(storage.rootDir);
const updateStore = createUpdateCheckStore(storage.rootDir, {
  defaultReleaseUrl: () => readDefaultReleasesUrl(),
});
const currentUpdateChannel = () => normalizeUpdateChannel(storage.getConfig().updateChannel);

function loadAppIconSvg(): string {
  const candidates = [
    path.resolve(__dirname, '../../assets/logo.svg'),
    path.resolve(__dirname, '../../plugin/assets/logo.svg'),
    path.resolve(__dirname, '../assets/logo.svg'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf8');
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#8b5e3c"/><text x="32" y="42" text-anchor="middle" font-size="30" fill="#fffdf8" font-family="Georgia,serif">T</text></svg>';
}

let heavySubsystems: HeavySubsystems | null = null;
let heavySubsystemsPromise: Promise<HeavySubsystems> | null = null;

function getHeavySubsystems(): HeavySubsystems {
  if (!heavySubsystems) {
    throw new Error('Heavy MCP subsystems accessed before ensureHeavySubsystems() completed');
  }
  return heavySubsystems;
}

// 注册动作时只引用类型，执行时再取这里加载的引擎。把重依赖移到顶层会拖慢 MCP 握手，
// 即使用户只打开面板、从未调用新增动作，也要付出启动成本。
async function ensureHeavySubsystems(): Promise<HeavySubsystems> {
  if (heavySubsystems) return heavySubsystems;
  if (!heavySubsystemsPromise) {
    heavySubsystemsPromise = (async () => {
      const [
        analyzerRunner,
        tableDbRunner,
        commitTurn,
        companionWeb,
        imDispatcher,
        turnDelta,
        imProgress,
        promptAssembler,
        bopomofoFilter,
      ] = await Promise.all([
        import('./analyzer-runner.js'),
        import('./table-db-runner.js'),
        import('./commit-turn.js'),
        import('./companion-web.js'),
        import('./im-dispatcher.js'),
        import('./turn-delta.js'),
        import('./im-progress.js'),
        import('../core/prompt-assembler.js'),
        import('../core/bopomofo-filter.js'),
      ]);
      const relayMgr = new imDispatcher.ImRelayManager(storage);
      const webMgr = new companionWeb.CompanionWebManager({
        storage,
        getRuntimeVersion: () => RUNTIME_VERSION,
        loadAppHtml,
        loadIconSvg: loadAppIconSvg,
        dispatchAppAction: async (action, params, signal) => {
          await ensureHeavySubsystems();
          const entry = appActions.get(action);
          if (!entry) {
            throw new Error(`Unknown app action: ${action}`);
          }
          let effectiveParams: unknown = params ?? {};
          if (action !== MCP_REQUEST_CHUNK_ACTION && action !== MCP_RESPONSE_CHUNK_ACTION) {
            const reqEnv = isChunkedRequestEnvelope(params);
            if (reqEnv) {
              effectiveParams = appRequestReassembler.consumeReassembled(reqEnv);
            }
          }
          const parsed = entry.getSchema().parse(effectiveParams ?? {});
          return entry.handler(parsed, { signal });
        },
        getStoryRevision: () => getActiveStoryRevision(storage.getConfig()).revision ?? '',
      });
      const loaded: HeavySubsystems = {
        analyzerRunner,
        tableDbRunner,
        commitTurn,
        companionWeb,
        imDispatcher,
        turnDelta,
        imProgress,
        promptAssembler,
        bopomofoFilter,
        imRelayManager: relayMgr,
        companionWebManager: webMgr,
      };
      heavySubsystems = loaded;
      return loaded;
    })().catch((err) => {
      heavySubsystemsPromise = null;
      throw err;
    });
  }
  return heavySubsystemsPromise;
}

const buildAnalyzerStatusSnapshot: typeof AnalyzerRunnerModule.buildAnalyzerStatusSnapshot = (...args) =>
  getHeavySubsystems().analyzerRunner.buildAnalyzerStatusSnapshot(...args);
const commitSubagentAnalysisResult: typeof AnalyzerRunnerModule.commitSubagentAnalysisResult = (...args) =>
  getHeavySubsystems().analyzerRunner.commitSubagentAnalysisResult(...args);
const getBackgroundDispatchBudget: typeof AnalyzerRunnerModule.getBackgroundDispatchBudget = (...args) =>
  getHeavySubsystems().analyzerRunner.getBackgroundDispatchBudget(...args);
const popAndBuildNextSubagentJob: typeof AnalyzerRunnerModule.popAndBuildNextSubagentJob = (...args) =>
  getHeavySubsystems().analyzerRunner.popAndBuildNextSubagentJob(...args);
const getTableDatabaseStatusSnapshot: typeof TableDbRunnerModule.getTableDatabaseStatusSnapshot = (...args) =>
  getHeavySubsystems().tableDbRunner.getTableDatabaseStatusSnapshot(...args);
const loadActiveTableDbLorebook: typeof TableDbRunnerModule.loadActiveTableDbLorebook = (...args) =>
  getHeavySubsystems().tableDbRunner.loadActiveTableDbLorebook(...args);
const runExternalApiPlotPlan: typeof TableDbRunnerModule.runExternalApiPlotPlan = (...args) =>
  getHeavySubsystems().tableDbRunner.runExternalApiPlotPlan(...args);
const commitStoryTurn: typeof CommitTurnModule.commitStoryTurn = (...args) =>
  getHeavySubsystems().commitTurn.commitStoryTurn(...args);
const buildSanitizedImBridgeStatus: typeof ImDispatcherModule.buildSanitizedImBridgeStatus = (...args) =>
  getHeavySubsystems().imDispatcher.buildSanitizedImBridgeStatus(...args);
const buildTurnDelta: typeof TurnDeltaModule.buildTurnDelta = (...args) =>
  getHeavySubsystems().turnDelta.buildTurnDelta(...args);
const markTurnDeltaDelivered: typeof TurnDeltaModule.markTurnDeltaDelivered = (...args) =>
  getHeavySubsystems().turnDelta.markTurnDeltaDelivered(...args);
const emitImProcessStage: typeof ImProgressModule.emitImProcessStage = (...args) =>
  getHeavySubsystems().imProgress.emitImProcessStage(...args);
const splitIntoInjectChunks: typeof PromptAssemblerModule.splitIntoInjectChunks = (...args) =>
  getHeavySubsystems().promptAssembler.splitIntoInjectChunks(...args);

type EjsEngineModule = typeof import('../core/ejs-engine.js');
let loadedEjsEngine: EjsEngineModule | null = null;
let ejsEnginePromise: Promise<EjsEngineModule> | null = null;

async function ensureEjsEngineLoaded(): Promise<EjsEngineModule> {
  if (loadedEjsEngine) return loadedEjsEngine;
  if (!ejsEnginePromise) {
    ejsEnginePromise = import('../core/ejs-engine.js')
      .then((mod) => {
        loadedEjsEngine = mod;
        return mod;
      })
      .catch((err) => {
        ejsEnginePromise = null;
        throw err;
      });
  }
  return ejsEnginePromise;
}

async function ensureEjsReadyForActiveOpening(): Promise<void> {
  const config = storage.getConfig();
  if (!config.activeCardId) return;
  const card = storage.getCard(config.activeCardId);
  if (!card) return;
  const allGreetings = [card.firstMessage, ...(card.alternateGreetings ?? [])];
  const storyKey = getActiveStoryKey(config);
  const idx = resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[storyKey]);
  const activeOpening = allGreetings[idx] ?? '';
  if (!activeOpening.includes('<%')) return;
  const mod = await ensureEjsEngineLoaded();
  await mod.initEjsSandbox();
}

async function ensureEjsReadyForTurnDelta(storyKey: string): Promise<void> {
  const config = storage.getConfig();
  if (!config.activeCardId) return;
  const card = storage.getCard(config.activeCardId);
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lorebooks: Lorebook[] = (config.activeLorebookIds ?? [])
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);
  const chatAnalysis = storage.getChatAnalysisLorebook(storyKey);
  if (chatAnalysis) lorebooks.push(chatAnalysis);
  const session = storage.getSession(DEFAULT_SESSION_ID);
  const extraTexts = [
    config.userPersona,
    config.authorsNote,
    ...(session.pendingDirectorScriptPrompts ?? []).map((p) => p?.content),
  ];
  const mod = await ensureEjsEngineLoaded();
  if (mod.hasEjsInAssets(card, preset, lorebooks, extraTexts)) {
    await mod.initEjsSandbox();
  }
}

let cachedAppHtml: { filePath: string; mtimeMs: number; size: number; html: string } | null = null;

function loadAppHtml(): string {
  const envPath = process.env.TAVERN_APP_HTML;
  const candidates = [
    envPath ? path.resolve(envPath) : null,
    path.resolve(__dirname, '../ui/index.html'),
    path.resolve(__dirname, '../../dist/ui/index.html'),
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      if (
        cachedAppHtml &&
        cachedAppHtml.filePath === p &&
        cachedAppHtml.mtimeMs === st.mtimeMs &&
        cachedAppHtml.size === st.size
      ) {
        return cachedAppHtml.html;
      }
      const html = fs.readFileSync(p, 'utf8');
      cachedAppHtml = { filePath: p, mtimeMs: st.mtimeMs, size: st.size, html };
      return html;
    } catch {
      continue;
    }
  }
  return '<!doctype html><html><body><h2>TavernInAGY UI not built yet</h2><p>Run <code>npm run build:ui</code>.</p></body></html>';
}

// Mainstream, trusted image hosts & public frontend/font CDNs commonly used by ST cards
const STATIC_RESOURCE_DOMAINS: readonly string[] = [
  // Global image hosts
  'https://files.catbox.moe',
  'https://litter.catbox.moe',
  'https://catbox.moe',
  'https://i.ibb.co',
  'https://ibb.co',
  'https://i.postimg.cc',
  'https://postimg.cc',
  'https://i.imgur.com',
  'https://imgur.com',
  'https://iili.io',
  'https://cdn.discordapp.com',
  'https://media.discordapp.net',
  'https://telegra.ph',
  'https://i.redd.it',
  'https://preview.redd.it',
  'https://i.pximg.net',
  'https://i.pixiv.re',
  'https://i.pixiv.cat',
  'https://pomf2.lain.la',
  'https://res.cloudinary.com',
  'https://utfs.io',
  'https://files.edgestore.dev',
  // CN / community image hosts
  'https://s2.loli.net',
  'https://s1.ax1x.com',
  'https://s21.ax1x.com',
  'https://z1.ax1x.com',
  'https://s3.bmp.ovh',
  'https://pic.imgdb.cn',
  'https://s1.imagehub.cc',
  'https://img.picui.cn',
  'https://img.picgo.net',
  'https://image.dooo.ng',
  'https://img2.imgtp.com',
  'https://p.sda1.dev',
  'https://i.miji.bid',
  'https://tc.z.wiki',
  'https://pleak.win',
  'https://i0.hdslb.com',
  'https://i1.hdslb.com',
  'https://i2.hdslb.com',
  'https://wx1.sinaimg.cn',
  'https://wx2.sinaimg.cn',
  'https://wx3.sinaimg.cn',
  'https://wx4.sinaimg.cn',
  // Git & public frontend / font CDNs
  'https://*.github.io',
  'https://*.gitlab.io',
  'https://*.pages.dev',
  'https://*.r2.dev',
  'https://*.r2.cloudflarestorage.com',
  'https://*.workers.dev',
  'https://*.vercel.app',
  'https://*.netlify.app',
  'https://raw.githubusercontent.com',
  'https://avatars.githubusercontent.com',
  'https://user-images.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://gitgud.io',
  'https://gitee.com',
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://testingcf.jsdelivr.net',
  'https://fastly.jsdelivr.net',
  'https://gcore.jsdelivr.net',
  'https://unpkg.com',
  'https://esm.sh',
  'https://cdn.bootcdn.net',
  'https://cdn.staticfile.org',
  'https://lib.baomitu.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://fonts.loli.net',
  'https://gstatic.loli.net',
  'https://tupian.li',
  'https://esm.run',
  'https://cdn.skypack.dev',
  'https://ga.jspm.io',
  'https://cdn.tailwindcss.com',
  'https://cdn.staticfile.net',
  'https://s4.zstatic.net',
  'https://at.alicdn.com',
  'https://fontsapi.zeoseven.com',
  'https://*.imgckr.com',
  'https://*.xieka.icu',
  'https://*.jurieo.com',
];

let cachedDynamicDomainsFingerprint: string | null = null;
let cachedDynamicDomainsResult: string[] | null = null;
const lorebookFileDomainsCache = new Map<string, { mtimeMs: number; size: number; domains: string[] }>();

function addValidatedResourceOrigin(rawOrigin: string, origins: Set<string>): void {
  if (!rawOrigin || rawOrigin.includes('..')) return;
  try {
    const u = new URL(rawOrigin);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') && !/^\.|\.$/.test(u.hostname)) {
      origins.add(u.origin);
    }
  } catch {
    // skip invalid origin
  }
}

export function collectDynamicResourceDomains(
  store: Pick<TavernStorageType, 'listCards' | 'listPresets'> &
    Partial<
      Pick<
        TavernStorageType,
        | 'rootDir'
        | 'listCardSummaries'
        | 'listLorebooks'
        | 'getGlobalRegexScripts'
        | 'getGlobalHelperScripts'
        | 'getAssetsFingerprint'
      >
    > = storage,
): string[] {
  const fingerprint =
    typeof store.getAssetsFingerprint === 'function'
      ? `${store.rootDir ?? ''}::${store.getAssetsFingerprint()}`
      : null;
  if (
    fingerprint !== null &&
    fingerprint === cachedDynamicDomainsFingerprint &&
    cachedDynamicDomainsResult !== null
  ) {
    return [...cachedDynamicDomainsResult];
  }

  const origins = new Set<string>(STATIC_RESOURCE_DOMAINS);
  const useCardSummaries = typeof store.listCardSummaries === 'function';
  const cardSummaries = useCardSummaries ? store.listCardSummaries!() : null;
  const cards = useCardSummaries ? [] : store.listCards();
  const presets = store.listPresets();
  regexResourceOrigins(store.getGlobalRegexScripts?.() ?? [], origins);
  for (const helper of store.getGlobalHelperScripts?.() ?? []) {
    for (const o of getCachedHelperOrigins(helper)) origins.add(o);
  }

  if (typeof store.rootDir === 'string') {
    const lorebooksDir = path.join(store.rootDir, 'lorebooks');
    if (fs.existsSync(lorebooksDir)) {
      const seenPaths = new Set<string>();
      for (const file of fs.readdirSync(lorebooksDir)) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(lorebooksDir, file);
        let st: fs.Stats;
        try {
          st = fs.statSync(filePath);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        seenPaths.add(filePath);
        const hit = lorebookFileDomainsCache.get(filePath);
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          for (const d of hit.domains) origins.add(d);
          continue;
        }
        const fileOrigins = new Set<string>();
        try {
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Lorebook;
          if (parsed && typeof parsed === 'object') {
            addCardMediaOrigins(parsed, undefined, fileOrigins);
          }
        } catch {
          // skip unreadable or mid-write lorebook file
        }
        const domainList = Array.from(fileOrigins);
        lorebookFileDomainsCache.set(filePath, {
          mtimeMs: st.mtimeMs,
          size: st.size,
          domains: domainList,
        });
        for (const d of domainList) origins.add(d);
      }
      for (const cachedPath of lorebookFileDomainsCache.keys()) {
        if (cachedPath.startsWith(lorebooksDir) && !seenPaths.has(cachedPath)) {
          lorebookFileDomainsCache.delete(cachedPath);
        }
      }
    }
  } else {
    for (const book of store.listLorebooks?.() ?? []) {
      addCardMediaOrigins(book, undefined, origins);
    }
  }

  if (cardSummaries) {
    for (const summary of cardSummaries) {
      for (const o of summary.allResourceOrigins) {
        addValidatedResourceOrigin(o, origins);
      }
    }
  } else {
    for (const card of cards) {
      if (Array.isArray(card.resourceOrigins)) {
        // Reuse persisted card.resourceOrigins (which already indexes embeddedLorebook);
        // still scan lightweight customExtensions for pre-index legacy cards.
        if (card.customExtensions) {
          addCardMediaOrigins(undefined, card.customExtensions, origins);
        }
      } else {
        addCardMediaOrigins(card.embeddedLorebook, card.customExtensions, origins);
      }
    }
  }
  for (const asset of [...cards, ...presets]) {
    if (Array.isArray(asset.resourceOrigins)) {
      for (const o of asset.resourceOrigins) {
        addValidatedResourceOrigin(o, origins);
      }
    } else {
      regexResourceOrigins(asset.regexScripts ?? [], origins);
    }
    for (const helper of asset.tavernHelperScripts ?? []) {
      for (const origin of getCachedHelperOrigins(helper)) origins.add(origin);
    }
  }

  const result = Array.from(origins);
  if (fingerprint !== null) {
    cachedDynamicDomainsFingerprint = fingerprint;
    cachedDynamicDomainsResult = result;
  }
  return [...result];
}

export function isOriginCoveredByResourceDomains(origin: string, domains: Iterable<string>): boolean {
  let target: URL;
  try { target = new URL(origin); } catch { return false; }
  if (!['http:', 'https:'].includes(target.protocol)) return false;
  for (const domain of domains) {
    if (target.origin === domain) return true;
    try {
      const allowed = new URL(domain);
      if (target.origin === allowed.origin) return true;
      if (allowed.hostname.startsWith('*.') && target.protocol === allowed.protocol &&
          target.port === allowed.port && target.hostname.endsWith(allowed.hostname.slice(1))) return true;
    } catch { /* Ignore malformed CSP entries. */ }
  }
  return false;
}

function resolveCardBaseInitVar(
  card: CharacterCard,
  userName: string,
  greetingIndex = 0,
  extraLorebooks: Lorebook[] = [],
): { base: Record<string, unknown>; selectedGreeting: string } {
  const books = [...(card.embeddedLorebook ? [card.embeddedLorebook] : []), ...extraLorebooks];
  const fromBooks = extractInitVarFromLorebooks(books, userName, card.name);
  const allGreetings = [card.firstMessage, ...(card.alternateGreetings ?? [])];
  const clamped = Math.max(0, Math.min(Math.max(0, allGreetings.length - 1), greetingIndex));
  const selectedGreeting = allGreetings[clamped] ?? '';
  const fromGreeting = selectedGreeting ? extractInitVarFromText(selectedGreeting, userName, card.name) : null;
  const base =
    fromBooks && fromGreeting
      ? mergeInitVarDefaults(fromBooks, fromGreeting)
      : (fromBooks ?? fromGreeting ?? {});
  return { base, selectedGreeting };
}

function initCardMvuIfEmpty(
  card: CharacterCard,
  userName: string,
  greetingIndex = 0,
  extraLorebooks: Lorebook[] = [],
): Record<string, unknown> {
  const { base, selectedGreeting } = resolveCardBaseInitVar(card, userName, greetingIndex, extraLorebooks);
  return applyMvuUpdates(base, selectedGreeting, { userName, charName: card.name }).statData;
}

function syncSessionToStoryKey(config: TavernConfig, storyKey: string): void {
  const session = storage.getSession(DEFAULT_SESSION_ID);
  const turns = storyLog.readTurns(storyKey);
  const lastTurn = turns[turns.length - 1];
  const lastState = [...turns].reverse().find(t => t.statsSnapshot)?.statsSnapshot;
  const lastTurnWithStat = [...turns].reverse().find((t) => t.statData && (t.statDataReplaced || Object.keys(t.statData).length > 0));

  if (lastTurnWithStat?.statData) {
    session.statData = lastTurnWithStat.statData;
    if (config.activeCardId && !lastTurnWithStat.statDataReplaced) {
      const card = storage.getCard(config.activeCardId);
      if (card) {
        const greetingIdx = resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[storyKey]);
        const activeLorebooks = (config.activeLorebookIds ?? [])
          .map((id) => storage.getLorebook(id))
          .filter((b): b is Lorebook => b !== null);
        const { base } = resolveCardBaseInitVar(card, config.userName || 'User', greetingIdx, activeLorebooks);
        if (Object.keys(base).some((k) => !(k in (session.statData ?? {})))) {
          session.statData = mergeInitVarDefaults(base, session.statData ?? {});
        }
      }
    }
  } else if (config.activeCardId) {
    const card = storage.getCard(config.activeCardId);
    const greetingIdx = card ? resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[storyKey]) : 0;
    const activeLorebooks = (config.activeLorebookIds ?? [])
      .map((id) => storage.getLorebook(id))
      .filter((b): b is Lorebook => b !== null);
    session.statData = card
      ? initCardMvuIfEmpty(card, config.userName || 'User', greetingIdx, activeLorebooks)
      : {};
  } else {
    session.statData = {};
  }

  session.state = { ...createDefaultState(), ...lastState };
  session.latestOptions = lastTurn?.options ?? [];
  session.turnCount = turns.length;
  session.storyContextEpoch = (session.storyContextEpoch ?? 0) + 1;
  clearTurnHandoff(session);
  storage.saveSession(session);
}

function extractActiveScopedVariables(
  session: SessionRuntime,
  storyKey: string,
  cardId: string,
  presetId: string,
  cardDefaults?: Record<string, unknown>,
): ScopedVariablesSnapshot {
  const buckets = session.scopedVariables;
  return {
    chat: buckets?.chatByStoryKey?.[storyKey] ?? {},
    character: {
      ...(cardDefaults ?? {}),
      ...(buckets?.characterByCardId?.[cardId] ?? {}),
    },
    preset: buckets?.presetById?.[presetId] ?? {},
    global: buckets?.global ?? {},
    script: buckets?.scriptByStoryKey?.[storyKey] ?? {},
  };
}

function summarizeHelperScript(script: TavernHelperScript, index: number) {
  const contentHash = helperContentHash(script.content);
  return {
    index, id: script.id, name: script.name, enabled: script.enabled,
    button: script.button, charLength: script.content.length, contentHash, writerAdapter: script.writerAdapter,
  };
}

function summarizeRegexScript(script: RegexScript, index: number) {
  return {
    index,
    scriptName: script.scriptName,
    disabled: script.disabled,
    placement: script.placement,
    markdownOnly: Boolean(script.markdownOnly),
    promptOnly: Boolean(script.promptOnly),
    minDepth: script.minDepth ?? null,
    maxDepth: script.maxDepth ?? null,
    isSectionHeader: isRegexSection(script),
  };
}

// Match bootstrap's fallback for an empty or externally removed playthrough.
function getActiveStoryRevision(config: TavernConfig) {
  const cardId = config.activeCardId || 'default';
  const slot = config.activeCardId ? (config.activeChatSlots?.[cardId] || 'default') : 'default';
  let key = resolveStoryKey(cardId, slot);
  let stamp = storyLog.getFileRevision(key);
  if (stamp?.exists === false && slot !== 'default') {
    key = resolveStoryKey(cardId);
    stamp = storyLog.getFileRevision(key);
  }
  return { key, revision: stamp?.revision };
}

function buildBootstrapPayload(opts?: { omitAvatars?: boolean; slimForPanelOpen?: boolean }) {
  // Inactive personas are private to the dedicated app action, not every bootstrap.
  const { userPersonas: _omitPersonas, chatSlotNames, ...config } = storage.getConfig();
  // Stamp before reading so a concurrent append cannot give old text a new revision.
  const observedStory = opts?.slimForPanelOpen ? undefined : getActiveStoryRevision(config);
  const cardSummaries = storage.listCardSummaries();
  const presets = storage.listPresets();
  const globalScripts = storage.getGlobalRegexScripts();
  const lorebooks = storage.listLorebooks();
  const snapshots = opts?.slimForPanelOpen ? [] : storage.listSnapshots();
  const session = storage.getSession(DEFAULT_SESSION_ID);
  const cardId = config.activeCardId || 'default';
  const configuredSlot = config.activeChatSlots?.[cardId] || 'default';
  const chatSlots = config.activeCardId ? storyLog.listSlots(config.activeCardId, configuredSlot, chatSlotNames) : [];
  // Fall back to 'default' when the configured slot file is gone (manual delete / stale config),
  // otherwise the UI <select> would point at a non-existent option and render blank.
  const activeChatSlot =
    configuredSlot === 'default' || chatSlots.some((s) => s.slotId === configuredSlot)
      ? configuredSlot
      : 'default';
  const storyKey = resolveStoryKey(cardId, activeChatSlot);
  const storyTurns = opts?.slimForPanelOpen ? [] : storyLog.readTurns(storyKey);
  const { keptTurns: bootstrapStoryTurns, earlierTurns: bootstrapEarlierTurns } =
    sliceBootstrapStoryTurns(storyTurns);

  let activeCardObj = config.activeCardId ? storage.getCard(config.activeCardId) ?? undefined : undefined;
  if (!activeCardObj && config.activeCardId && cardSummaries.some((s) => s.id === config.activeCardId)) {
    activeCardObj = storage.listCards().find((c) => c.id === config.activeCardId);
  }
  const activePresetObj = config.activePresetId ? presets.find((p) => p.id === config.activePresetId) : undefined;
  const globalHelpers = storage.getGlobalHelperScripts();
  const presetHelpers = activePresetObj?.tavernHelperScripts ?? [];
  const activeHelpers = withHelperScriptIds([
    ...globalHelpers,
    ...presetHelpers,
    ...(activeCardObj?.tavernHelperScripts ?? []),
  ]);
  const activeDisplayRegexScripts = opts?.omitAvatars
    ? undefined
    : resolveRegexScripts(globalScripts, activePresetObj, activeCardObj)
        .filter((r) => !r.disabled && !isRegexSection(r) && (r.markdownOnly || !r.promptOnly));

  const resolvedActiveCard = activeCardObj;

  return {
    config,
    cards: cardSummaries.map((summary) => {
      if (!resolvedActiveCard || summary.id !== resolvedActiveCard.id) {
        return {
          id: summary.id,
          name: summary.name,
          description: '',
          personality: '',
          scenario: summary.scenarioPreview,
          firstMessage: '',
          allGreetings: undefined,
          activeGreetingIndex: 0,
          tags: summary.tags,
          avatar: summary.avatar,
          charData: undefined,
          avatarDataUrl: undefined,
          avatarSize: summary.avatarSize,
          hasEmbeddedLorebook: summary.hasEmbeddedLorebook,
          embeddedLorebookName: summary.embeddedLorebookName,
          charWorldbookName: summary.charWorldbookName,
          embeddedLorebookCount: summary.embeddedLorebookCount,
          embeddedLorebookEntries: undefined,
          hasFrontendHtml: summary.hasFrontendHtml,
          hasHelperScripts: summary.hasHelperScripts,
          regexScripts: undefined,
          regexRevision: undefined,
          helperScripts: undefined,
          importedAt: summary.importedAt,
        };
      }
      const c = resolvedActiveCard;
      const avatarSize = c.avatarDataUrl?.length ?? 0;
      const avatarDataUrl = !opts?.omitAvatars && avatarSize <= CARD_AVATAR_RESPONSE_BUDGET
        ? c.avatarDataUrl
        : undefined;
      const allGreetings = [c.firstMessage, ...(c.alternateGreetings ?? [])];
      const activeGreetingIndex = resolveActiveGreetingIndex(c, config.activeGreetingIndices?.[storyKey]);
      const activeOpening = allGreetings[activeGreetingIndex] ?? '';
      let renderedOpening: string | undefined;
      if (
        !opts?.slimForPanelOpen &&
        activeOpening.includes('<%') &&
        loadedEjsEngine?.isEjsSandboxReady()
      ) {
        const activeLorebooks = (config.activeLorebookIds ?? [])
          .map((id) => storage.getLorebook(id))
          .filter((b): b is Lorebook => b !== null);
        const booksForEjs = [
          ...(c.embeddedLorebook ? [c.embeddedLorebook] : []),
          ...activeLorebooks,
        ];
        const scopedForEjs = extractActiveScopedVariables(
          session,
          storyKey,
          c.id,
          config.activePresetId || 'default',
          c.tavernHelperVariables,
        );
        const rendered = loadedEjsEngine.renderEjsTemplate(activeOpening, {
          statData: { ...(session.statData ?? {}) },
          vars: { ...(session.variables ?? {}) },
          scopedVariables: scopedForEjs,
          card: c,
          lorebooks: booksForEjs,
          userName: config.userName || 'User',
          lastMessageId: session.turnCount ?? 0,
        });
        if (rendered !== activeOpening) {
          renderedOpening = rendered;
        }
      }
      return {
        id: c.id,
        name: c.name,
        description: '',
        personality: '',
        scenario: c.scenario.slice(0, 120),
        firstMessage: c.firstMessage,
        allGreetings,
        activeGreetingIndex,
        renderedOpening,
        tags: c.tags,
        avatar: c.avatar,
        // Full card payload for the ACTIVE card only: in-floor sandbox widgets call
        // `getCharData()`, which previously returned a bare name because FloorRenderer never
        // received it. `customExtensions` intentionally stays out of bootstrap (it can embed
        // base64 portraits) and is delivered through `story_app_get_card_frontend` instead.
        charData: {
          name: c.name,
          description: c.description,
          personality: c.personality,
          scenario: c.scenario,
          first_mes: c.firstMessage,
          tags: c.tags,
        },
        avatarDataUrl,
        avatarSize,
        hasEmbeddedLorebook: Boolean(c.embeddedLorebook),
        embeddedLorebookName: c.embeddedLorebook?.name,
        charWorldbookName: (typeof c.customExtensions?.world === 'string' && c.customExtensions.world) || c.embeddedLorebook?.name,
        embeddedLorebookCount: c.embeddedLorebook?.entries.length ?? 0,
        embeddedLorebookEntries: (c.embeddedLorebook?.entries ?? []).map((e) => {
          const displayIndex = getEntryDisplayIndex(e);
          return {
            uid: e.uid,
            entryKey: worldInfoEntryKey(e),
            comment: e.comment,
            keys: e.keys,
            constant: e.constant,
            enabled: e.enabled,
            order: e.order,
            ...(displayIndex !== undefined ? { displayIndex } : {}),
          };
        }),
        hasFrontendHtml: Boolean(
          c.regexScripts?.some((r) => !r.disabled && isHtmlBeautifyRegex(r.replaceString)),
        ),
        hasHelperScripts: Boolean(c.tavernHelperScripts?.some((s) => s.enabled)),
        regexScripts: (c.regexScripts ?? []).map(summarizeRegexScript),
        regexRevision: regexRevision(c.regexScripts ?? []),
        helperScripts: activeHelpers.slice(globalHelpers.length + presetHelpers.length).map(summarizeHelperScript),
        importedAt: c.importedAt,
      };
    }),
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      regexCount: p.regexScripts.length,
      samplingMeta: p.samplingMeta,
      prompts: p.prompts.map((item) => {
        // Estimate realistic post-macro length for prompts containing huge {{random::...}} tables
        const hasRandom = item.content.includes('{{random::');
        const effectiveChars = hasRandom
          ? Math.max(100, Math.round(item.content.length / 80))
          : item.content.length;
        return {
          identifier: item.identifier,
          name: item.name,
          role: item.role,
          enabled: item.enabled,
          marker: item.marker,
          isSectionHeader: item.isSectionHeader,
          charLength: effectiveChars,
        };
      }),
      regexScripts: p.regexScripts.map(summarizeRegexScript),
      regexRevision: regexRevision(p.regexScripts),
      helperScripts: (p.id === config.activePresetId
        ? activeHelpers.slice(globalHelpers.length, globalHelpers.length + presetHelpers.length)
        : withHelperScriptIds(p.tavernHelperScripts ?? [])).map(summarizeHelperScript),
      importedAt: p.importedAt,
    })),
    globalRegexScripts: globalScripts.map(summarizeRegexScript),
    globalRegexRevision: regexRevision(globalScripts),
    globalHelperScripts: activeHelpers.slice(0, globalHelpers.length).map(summarizeHelperScript),
    activeDisplayRegexScripts,
    lorebooks: lorebooks.map((b) => ({
      id: b.id,
      name: b.name,
      entryCount: b.entries.length,
      constantCount: b.entries.filter((e) => e.constant && e.enabled).length,
      scanDepth: b.scanDepth,
      tokenBudget: b.tokenBudget,
      importedAt: b.importedAt,
    })),
    snapshots,
    sessionState: session.state,
    statData: readableMvuData(session.statData ?? {}),
    scopedVariables: opts?.slimForPanelOpen
      ? undefined
      : extractActiveScopedVariables(
          session,
          storyKey,
          cardId,
          config.activePresetId || 'default',
          activeCardObj?.tavernHelperVariables,
        ),
    latestOptions: session.latestOptions,
    earlierFloorCount: countStoryFloors(bootstrapEarlierTurns),
    storyTurns: bootstrapStoryTurns,
    hiddenTurnCount: opts?.slimForPanelOpen ? undefined : storyTurns.reduce((count, turn) => count + (turn.hidden ? 1 : 0), 0),
    pendingSwipe: opts?.slimForPanelOpen ? undefined : storyLog.pendingSwipe(storyKey, storyTurns),
    chatSlots,
    activeChatSlot,
    storyRevision: observedStory?.key === storyKey ? observedStory.revision : undefined,
    messageFields: opts?.slimForPanelOpen ? undefined : session.scopedVariables?.messageFieldsByStoryKey?.[storyKey],
    chatMetadata: opts?.slimForPanelOpen ? undefined : session.scopedVariables?.metadataByStoryKey?.[storyKey],
    chatVariables: opts?.slimForPanelOpen
      ? undefined
      : (session.scopedVariables?.chatByStoryKey?.[storyKey] ?? {}),
    imBridgeStatus:
      opts?.slimForPanelOpen && !heavySubsystems ? undefined : buildSanitizedImBridgeStatus(storage),
    companionWebStatus:
      opts?.slimForPanelOpen && !heavySubsystems ? undefined : getHeavySubsystems().companionWebManager.getStatus(),
    analyzerStatus:
      opts?.slimForPanelOpen && !heavySubsystems ? undefined : buildAnalyzerStatusSnapshot(storage),
    ...(opts?.slimForPanelOpen
      ? {}
      : { tableDbStatus: getTableDatabaseStatusSnapshot(storage, { skipDiskIfDisabled: true }) }),
    rewriteSummary: opts?.slimForPanelOpen
      ? undefined
      : summarizeRewriteDocument(storage.getRewriteDocument(), config.rewriteEngine?.activePreset),
    managedExtensions: opts?.slimForPanelOpen ? [] : storage.listManagedExtensions(),
    globalWorldbookNames: config.activeLorebookIds
      .map((id) => lorebooks.find((b) => b.id === id)?.name)
      .filter((n): n is string => Boolean(n)),
    chatWorldbookName: (() => {
      const boundId = config.chatLorebookIdsByStoryKey?.[storyKey];
      return boundId ? (lorebooks.find((b) => b.id === boundId || b.name === boundId)?.name ?? null) : null;
    })(),
    lorebookSettings: config.lorebookSettings ?? {},
    dataDir: storage.rootDir,
    versionInfo: readInstalledVersionInfo(),
    updateInfo: updateStore.snapshot(RUNTIME_VERSION, currentUpdateChannel()),
  };
}

export interface InstalledVersionInfo {
  runtimeVersion: string;
  manifestVersion?: string;
}

export function readInstalledVersionInfo(
  manifestPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugin.json'),
): InstalledVersionInfo {
  try {
    if (!fs.existsSync(manifestPath)) {
      return { runtimeVersion: RUNTIME_VERSION };
    }
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    const manifestVersion = typeof raw?.version === 'string' ? raw.version.trim() : '';
    return manifestVersion
      ? { runtimeVersion: RUNTIME_VERSION, manifestVersion }
      : { runtimeVersion: RUNTIME_VERSION };
  } catch {
    return { runtimeVersion: RUNTIME_VERSION };
  }
}

export const server = new McpServer({
  name: 'tavern-in-agy',
  version: RUNTIME_VERSION,
});

// Static allowlist of trusted read-only public CDNs for CSP `connectDomains`.
// Intentionally excludes dynamically scanned card origins so untrusted cards cannot exfiltrate
// story/state data via `fetch()`/`XHR` to arbitrary external endpoints, while still allowing
// mainstream cards to fetch JSON manifests, fonts, or ESM/WASM modules from public CDNs.
export const TRUSTED_CONNECT_DOMAINS: readonly string[] = [
  'https://raw.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://testingcf.jsdelivr.net',
  'https://fastly.jsdelivr.net',
  'https://gcore.jsdelivr.net',
  'https://unpkg.com',
  'https://esm.sh',
  'https://cdn.bootcdn.net',
  'https://cdn.staticfile.org',
  'https://lib.baomitu.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://fonts.loli.net',
  'https://gstatic.loli.net',
  'https://fonts.font.im',
  'https://api.github.com',
];

// UI Resource (SEP-1865 MCP App) with dynamic image/script/module CSP domains
// automatically collected from imported cards, presets, and helper scripts.
export function buildAppResourceMetadata(resourceDomains = collectDynamicResourceDomains()) {
  const httpsDomains = resourceDomains.filter(d => d.startsWith('https://'));
  return {
    description: 'TavernInAGY interactive Roleplay console',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
        csp: {
          resourceDomains: [...new Set([...resourceDomains, 'blob:'])],
          connectDomains: [...new Set([...TRUSTED_CONNECT_DOMAINS, ...httpsDomains])],
        },
      },
    },
  };
}

// Initialize UI resource with static trusted domains only (zero disk I/O during module load / MCP handshake).
let lastServedResourceDomains: string[] = [];
const tavernAppResource = server.resource(
  'tavern-app', APP_URI, buildAppResourceMetadata([...STATIC_RESOURCE_DOMAINS, ...lastServedResourceDomains]),
  async () => {
    const metadata = buildAppResourceMetadata();
    const text = loadAppHtml();
    lastServedResourceDomains = metadata._meta.ui.csp.resourceDomains;
    tavernAppResource.metadata = metadata;
    return { contents: [{ uri: APP_URI, mimeType: metadata.mimeType, text, _meta: metadata._meta }] };
  },
);

function syncAppResourceMetadata() {
  tavernAppResource.update({ metadata: buildAppResourceMetadata() });
}

function importBootstrapPayload(asset: { resourceOrigins?: string[] }) {
  syncAppResourceMetadata();
  const addedResourceOrigins = (asset.resourceOrigins ?? []).filter(
    (origin) => !isOriginCoveredByResourceDomains(origin, lastServedResourceDomains),
  );
  return { ...buildBootstrapPayload(), addedResourceOrigins };
}

// Side-pane & Global Entrypoint Tool
server.registerTool(
  'story_open_panel',
  {
    title: 'TavernInAGY',
    description: 'Open the TavernInAGY Roleplay console in the side pane.',
    inputSchema: {},
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'TavernInAGY' },
          { type: 'global', title: 'TavernInAGY' },
        ],
      },
    },
  },
  async () => {
    // Warm up heavy subsystems in the background without blocking panel open; the mounted UI
    // immediately fetches full live state via `story_app_bootstrap` right after first paint.
    void ensureHeavySubsystems().catch((err) => {
      recordDaemonCrashShield('panel.prewarm', err);
    });
    const payload = buildBootstrapPayload({ omitAvatars: true, slimForPanelOpen: true });
    const shared = storage.getSession(DEFAULT_SESSION_ID);
    const claimedRelay = claimPendingRpRelayToken(shared);
    if (claimedRelay.dirty) {
      storage.saveSession(shared);
    }
    const activeCard = payload.cards.find((c) => c.id === payload.config.activeCardId);
    const activePreset = payload.presets.find((p) => p.id === payload.config.activePresetId);
    return {
      content: [
        {
          type: 'text',
          text: `TavernInAGY panel opened. Active card: ${activeCard?.name ?? 'None'}, Active preset: ${activePreset?.name ?? 'None'}, Lorebooks: ${payload.config.activeLorebookIds.length}.`,
        },
      ],
      structuredContent: {
        ...payload,
        panelPreview: true,
        ...(claimedRelay.token ? { rpRelayToken: claimedRelay.token } : {}),
      },
    };
  },
);

// --- Model-Visible RP Engine Tools ---

server.registerTool(
  'story_commit_turn',
  {
    title: 'Commit RP Turn & Refresh MVU Panel',
    description:
      'Primary single-delivery channel for TavernInAGY RP turns. Pass the complete turn output (including all preset/card CoT, option tags, MVU <update> blocks, <StatusPlaceHolderImpl/>, and story prose) in `narrative` so the side-pane renderer applies preset & card display regexes faithfully, persists the JSONL floor, and applies MVU updates. Do not duplicate story prose in the main chat reply—reply with only a 1-line status index after calling this tool.',
    inputSchema: {
      conversationId: z.string().nullish(),
      turnId: z.string().nullish().describe('Copy the current [Current Story Turn] turnId from the hook context.'),
      userMessage: z.string().nullish(),
      narrative: z.string(),
      thought: z.string().nullish(),
      location: z.string().nullish(),
      timeOfDay: z.string().nullish(),
      mood: z.string().nullish(),
      outfit: z.string().nullish(),
      affection: z.union([z.number(), z.string()]).nullish(),
      affectionDelta: z.union([z.number(), z.string()]).nullish(),
      inventory: z.array(z.union([z.string(), z.number()])).nullish(),
      activeGoals: z.array(z.union([z.string(), z.number()])).nullish(),
      summary: z.string().nullish(),
      plotAdvance: z.string().nullish().describe('One-line receipt for the story director: what did this floor advance or fulfil against the short-term goal?'),
      customFields: z.record(z.unknown()).nullish(),
      options: z
        .array(
          z.union([
            z.string(),
            z.object({
              label: z.string().nullish(),
              category: z.string().nullish(),
              text: z.string().nullish(),
            }),
          ]),
        )
        .nullish(),
    },
  },
  async (args) => {
    await ensureHeavySubsystems();
    const committed = await commitStoryTurn(args, storage, storyLog);
    if (!committed.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: committed.errorMessage }],
      };
    }
    getHeavySubsystems().companionWebManager.notifyStateChanged();

    // Return a slim delta payload (~1 KB instead of full bootstrap) to keep conversation trajectory lean;
    // omit per-turn statData snapshot from wire payload (already persisted to JSONL for rollback and returned once at top-level).
    return {
      content: [
        {
          type: 'text',
          text: committed.summaryText,
        },
      ],
      structuredContent: {
        delta: true,
        committedTurn: committed.slimCommittedTurn,
        storyScope: committed.storyScope,
        storyRevision: committed.storyRevision,
        sessionState: committed.sessionState,
        statData: committed.statData,
        latestOptions: committed.latestOptions,
        ...(committed.analyzerEval.queuedCount > 0 ? { pendingAnalysis: committed.analyzerEval } : {}),
      },
    };
  },
);

/** UTF-8 byte budget per chunk when a task prompt must be split across tool results. */
const JOB_PROMPT_PART_BYTES = 20000;

/** Appends the part marker a woken planner/analyzer follows to fetch the remaining parts. */
function formatJobPartText(chunk: string, part: number, total: number): string {
  if (total <= 1) return chunk;
  const footer =
    part < total
      ? `[Task instructions · Part ${part}/${total} — more parts follow. Fetch the next part now with story_get_state {"pullAnalyzerJob": true, "jobPart": ${part + 1}}; act on the task only after the final part.]`
      : `[Task instructions · Part ${part}/${total} — final part. The complete task instructions are now in your context; proceed.]`;
  return `${chunk}\n\n---\n${footer}`;
}

server.registerTool(
  'story_get_state',
  {
    title: 'Get Live RP State & MVU stat_data',
    description:
      'Read the active character card summary, current live RP state, MVU `stat_data`, and active preset name. Pass `pullAnalyzerJob: true` inside a woken plot planner / analyzer to pull this turn\'s queued job; a job whose task prompt is longer than one tool result is split into parts — the reply ends with `[Task instructions · Part 1/N …]` and the remaining parts are fetched with `{"pullAnalyzerJob": true, "jobPart": 2}`, 3, …, until the final part. Pass `runPlotPlan: true` inside `story-director` to run QRF pre-generation plot planning, or `pullTurnContext: true` inside a REUSED `story-writer` to fetch this turn\'s delta (user input, plot guidance, script-injected prompts, newly triggered world info including the card\'s embedded book, promoted lore, recalled chronicle rows, the Author\'s Note and memory contract when they changed, live state and the current turnId).',
    inputSchema: {
      conversationId: z.string().optional(),
      pullAnalyzerJob: z.boolean().optional(),
      jobPart: z.number().int().min(1).optional().describe('1-based part of a chunked task prompt (see [Task instructions · Part k/N]); omit or 1 to pull a new job'),
      runPlotPlan: z.boolean().optional(),
      pullTurnContext: z.boolean().optional(),
    },
  },
  async (args, { signal }) => {
    await ensureHeavySubsystems();
    if (args.runPlotPlan) {
      const plotRes = await runWithInProcessActivity('plot-plan', () => runExternalApiPlotPlan(storage, { signal }));
      return {
        content: [{ type: 'text', text: `${plotRes.summary} [PLOT_READY]` }],
        structuredContent: { plotPlan: plotRes },
      };
    }
    if (args.pullTurnContext) {
      const shared = storage.getSession(DEFAULT_SESSION_ID);
      const config = storage.getConfig();
      const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
      const storyKey = card
        ? resolveStoryKey(card.id, config.activeChatSlots?.[card.id] || 'default')
        : 'default';
      await ensureEjsReadyForTurnDelta(storyKey);
      const delta = buildTurnDelta({
        storage,
        storyKey,
        seenLorebookKeys: shared.writerLease?.seenLorebookKeys ?? [],
      });
      if (!delta) {
        return {
          content: [{ type: 'text', text: 'No active story turn. Do not write prose; report that the turn is not ready.' }],
          structuredContent: { turnDelta: null },
        };
      }
      // Remember what the leased writer has seen, and which turn it pulled, so the commit gate can
      // verify the writer loaded this turn's delta before it writes.
      markTurnDeltaDelivered(storage, delta);
      return {
        content: [{ type: 'text', text: delta.text }],
        structuredContent: { turnDelta: delta },
      };
    }
    if (args.pullAnalyzerJob) {
      const requestedPart = typeof args.jobPart === 'number' && Number.isFinite(args.jobPart)
        ? Math.max(1, Math.floor(args.jobPart))
        : 1;
      if (requestedPart > 1) {
        // Continuation of a chunked task prompt: serve the next part of the active job.
        const shared = storage.getSession(DEFAULT_SESSION_ID);
        const parts = shared.activeAnalyzerJobParts ?? [];
        const active = shared.activeAnalyzerJob;
        const budget = getBackgroundDispatchBudget(storage);
        if (!active || parts.length === 0 || requestedPart > parts.length) {
          const text = active && parts.length > 0
            ? `No part ${requestedPart} for the current task (it has ${parts.length} part(s)).`
            : 'No chunked task is in progress. Call story_get_state with {"pullAnalyzerJob": true} (no jobPart) to pull a job.';
          return {
            content: [{ type: 'text', text }],
            structuredContent: {
              analyzerJob: null,
              jobPart: requestedPart,
              jobParts: parts.length,
              dispatchBudget: budget,
            },
          };
        }
        return {
          content: [{ type: 'text', text: formatJobPartText(parts[requestedPart - 1], requestedPart, parts.length) }],
          structuredContent: {
            analyzerJob: {
              jobId: active.jobId,
              taskKey: active.taskKey,
              displayName: active.displayName,
            },
            jobPart: requestedPart,
            jobParts: parts.length,
            dispatchBudget: budget,
          },
        };
      }
      const popped = popAndBuildNextSubagentJob(storage);
      if (!popped) {
        // Read the budget after the pop: every other "nothing to hand out" path drains the queue,
        // so a non-empty queue here means the per-turn cap stopped it. [BUDGET_EXHAUSTED] tells the
        // director to stop instead of dispatching again.
        const budget = getBackgroundDispatchBudget(storage);
        const text = budget.exhausted && budget.queued > 0
          ? `This turn's background dispatch budget is spent (${budget.used}/${budget.limit}); ${budget.queued} job(s) stay queued for the next turn. [REMAINING:${budget.queued}] [BUDGET_EXHAUSTED]`
          : 'No pending background archive analysis job in queue. [REMAINING:0]';
        return {
          content: [{ type: 'text', text }],
          structuredContent: {
            analyzerJob: null,
            remainingAfterPop: budget.exhausted ? budget.queued : 0,
            dispatchBudget: budget,
          },
        };
      }
      // A reused planner's task prompt can run past one tool result (the host spills oversized tool
      // outputs): split it like a SessionStart injection and serve the parts one call at a time.
      const parts = splitIntoInjectChunks(popped.systemMessage, JOB_PROMPT_PART_BYTES);
      const jobSession = storage.getSession(DEFAULT_SESSION_ID);
      jobSession.activeAnalyzerJobParts = parts.length > 1 ? parts : undefined;
      storage.saveSession(jobSession);
      return {
        content: [{ type: 'text', text: formatJobPartText(parts[0] ?? popped.systemMessage, 1, parts.length) }],
        structuredContent: {
          analyzerJob: {
            jobId: popped.job.jobId,
            taskKey: popped.job.taskKey,
            displayName: popped.job.displayName,
            remainingAfterPop: popped.remainingAfterPop,
          },
          jobPart: 1,
          jobParts: parts.length,
          dispatchBudget: getBackgroundDispatchBudget(storage),
        },
      };
    }
    const config = storage.getConfig();
    const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const storyKey = getActiveStoryKey(config);
    const activeGreetingIndex = card
      ? resolveActiveGreetingIndex(card, config.activeGreetingIndices?.[storyKey])
      : 0;
    const activeGreeting = card
      ? resolveActiveOpeningGreeting(card, activeGreetingIndex).slice(0, 4000)
      : '';
    // Surface enabled constant embedded lorebook entries when cards store their core
    // world/character settings in character_book instead of description/scenario.
    const constantLorebookEntries: Array<{ comment: string; content: string }> = [];
    if (card?.embeddedLorebook?.entries?.length) {
      let budget = 12_000;
      for (const entry of card.embeddedLorebook.entries) {
        if (!entry.enabled || !entry.constant) continue;
        const content = String(entry.content ?? '').trim();
        if (!content || budget <= 0) continue;
        const clipped = content.length > budget ? content.slice(0, budget) : content;
        constantLorebookEntries.push({
          comment: String(entry.comment ?? '').trim(),
          content: clipped,
        });
        budget -= clipped.length;
      }
    }
    const data = {
      enabled: config.enabled,
      activeCard: card
        ? {
          id: card.id,
          name: card.name,
          scenario: card.scenario,
          activeGreetingIndex,
          ...(activeGreeting ? { activeGreeting } : {}),
          ...(constantLorebookEntries.length > 0 ? { constantLorebookEntries } : {}),
        }
        : null,
      activePreset: preset ? { id: preset.id, name: preset.name } : null,
      state: session.state,
      statData: readableMvuData(session.statData ?? {}),
      turnCount: session.turnCount,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      structuredContent: data,
    };
  },
);

server.registerTool(
  'story_update_state',
  {
    title: 'Update Live RP State',
    description:
      'Persist updates to live Roleplay state (location, timeOfDay, mood, outfit, affection, inventory, activeGoals, summary, customFields).',
    inputSchema: {
      conversationId: z.string().optional(),
      location: z.string().optional(),
      timeOfDay: z.string().optional(),
      mood: z.string().optional(),
      outfit: z.string().optional(),
      affection: z.number().optional(),
      affectionDelta: z.number().optional(),
      inventory: z.array(z.string()).optional(),
      activeGoals: z.array(z.string()).optional(),
      summary: z.string().optional(),
      customFields: z.record(z.string()).optional(),
      analysisCommit: z
        .object({
          jobId: z.string(),
          content: z.string(),
        })
        .optional(),
    },
  },
  async (args) => {
    await ensureHeavySubsystems();
    if (args.analysisCommit) {
      // A plot task carries the incremental state of the prompt it was built from; the job is
      // cleared on commit, so keep it for the lease bookkeeping below.
      const activeJobBeforeCommit = storage.getSession(DEFAULT_SESSION_ID).activeAnalyzerJob;
      const committed = commitSubagentAnalysisResult(storage, args.analysisCommit);
      const isPlotCommit = committed.jobKind === 'plot_plan';
      // The job is over: drop any chunked task parts kept for jobPart continuations.
      const afterCommit = storage.getSession(DEFAULT_SESSION_ID);
      if (afterCommit.activeAnalyzerJobParts) {
        afterCommit.activeAnalyzerJobParts = undefined;
        storage.saveSession(afterCommit);
      }
      // Lease bookkeeping for the plot planner: a committed plan is one served turn, exactly like a
      // committed floor is for the writer. Without this bump the planner's turn threshold never fires.
      if (isPlotCommit && committed.ok) {
        const leaseSession = storage.getSession(DEFAULT_SESSION_ID);
        if (leaseSession.plannerLease) {
          leaseSession.plannerLease.turnsServed = (leaseSession.plannerLease.turnsServed ?? 0) + 1;
          leaseSession.plannerLease.lastUsedAt = Date.now();
          leaseSession.plannerLease.pendingReuseTurnId = undefined;
          const ctx = activeJobBeforeCommit?.plannerContext;
          if (ctx) {
            // So the next task for this planner only carries what changed since this one.
            leaseSession.plannerLease.seenLorebookKeys = ctx.seenEntries;
            leaseSession.plannerLease.plannerPromptDigests = ctx.digests;
            leaseSession.plannerLease.servedFloor = ctx.lastTurnIndex;
          }
          storage.saveSession(leaseSession);
        }
      }
      // IM process output: the last queued background job for this turn just committed → finish
      // the "后台整理中…" progress line (no-op when no progress line is in flight).
      if (!isPlotCommit && committed.ok && committed.remainingCount === 0) {
        void emitImProcessStage(storage, 'background_done').catch(() => undefined);
      }
      // The queue stops handing out jobs at the per-turn cap; flag that here too so the analyzer's
      // 1-line reply carries it and the director does not dispatch once more. `queued` already
      // excludes pre-generation plot plans, which never count against the budget.
      const budget = getBackgroundDispatchBudget(storage);
      const budgetTag = !isPlotCommit && budget.exhausted && budget.queued > 0
        ? ' [BUDGET_EXHAUSTED]'
        : '';
      return {
        content: [
          {
            type: 'text',
            text: isPlotCommit
              ? committed.ok
                ? `Plot plan saved: ${committed.displayName ?? 'QRF'} [PLOT_READY]`
                : committed.retryable
                  ? `Plot plan failed: ${committed.reason ?? 'unknown error'}. Fix the problem (one valid <director>...</director> block with 本轮推进; a stalled 短期目标 must be rewritten, not repeated) and submit the same jobId again; do not reply [PLOT_READY] until it is saved.`
                  : `Plot plan failed: ${committed.reason ?? 'unknown error'} [PLOT_READY]`
              : committed.ok
                ? `Archive analysis saved: ${committed.displayName ?? committed.outputKey ?? 'done'} [REMAINING:${committed.remainingCount}]${budgetTag}`
                : `Archive analysis failed: ${committed.reason ?? 'unknown error'} [REMAINING:${committed.remainingCount}]${budgetTag}`,
          },
        ],
        structuredContent: { analysisCommit: committed, dispatchBudget: budget },
        ...(committed.ok ? {} : { isError: true }),
      };
    }

    // Always write to canonical shared 'default' session so UI and hooks stay consistent
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const st = session.state;
    if (args.location !== undefined) st.location = args.location;
    if (args.timeOfDay !== undefined) st.timeOfDay = args.timeOfDay;
    if (args.mood !== undefined) st.mood = args.mood;
    if (args.outfit !== undefined) st.outfit = args.outfit;
    if (args.affection !== undefined) st.affection = args.affection;
    if (args.affectionDelta !== undefined) st.affection += args.affectionDelta;
    if (args.inventory !== undefined) st.inventory = args.inventory;
    if (args.activeGoals !== undefined) st.activeGoals = args.activeGoals;
    if (args.summary !== undefined) st.summary = args.summary;
    if (args.customFields !== undefined) {
      st.customFields = { ...st.customFields, ...args.customFields };
    }
    st.updatedAt = new Date().toISOString();
    storage.saveSession(session);

    return {
      content: [{ type: 'text', text: `Live RP state updated: ${JSON.stringify(st)}` }],
      structuredContent: { state: st },
    };
  },
);

server.registerTool(
  'story_search_lorebook',
  {
    title: 'Search Active Lorebooks',
    description: 'Search active World Info / Lorebooks and embedded character book by query text.',
    inputSchema: {
      query: z.string(),
    },
  },
  async ({ query }) => {
    await ensureHeavySubsystems();
    const config = storage.getConfig();
    const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    const books: Lorebook[] = config.activeLorebookIds
      .map((id) => storage.getLorebook(id))
      .filter((b): b is Lorebook => b !== null);
    if (card && resolvePeriodicAnalyzerConfig(config.periodicAnalyzer).enabled) {
      const chatAnalysisBook = storage.getChatAnalysisLorebook(getActiveStoryKey(config));
      if (chatAnalysisBook) books.push(chatAnalysisBook);
    }
    if (card && resolveTableDatabaseConfig(config.tableDatabase).enabled) {
      const tableDbBook = loadActiveTableDbLorebook(storage, getActiveStoryKey(config));
      if (tableDbBook) books.push(tableDbBook);
    }
    if (card?.embeddedLorebook) books.unshift(card.embeddedLorebook);

    const res = scanLorebooks(books, {
      recentMessages: [query],
      currentTurn: 1,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
    });

    const hits = res.triggered.map((x) => ({
      comment: x.entry.comment,
      keys: x.entry.keys,
      content: x.entry.content,
    }));

    return {
      content: [
        {
          type: 'text',
          text: hits.length > 0 ? JSON.stringify(hits, null, 2) : 'No matching lorebook entries found.',
        },
      ],
      structuredContent: { hits },
    };
  },
);

server.registerTool(
  'story_save_snapshot',
  {
    title: 'Save Story Snapshot',
    description:
      'Save a checkpoint snapshot of current RP state and recent summary for branching or resuming in a fresh conversation.',
    inputSchema: {
      title: z.string(),
      summary: z.string().optional(),
      conversationId: z.string().optional(),
    },
  },
  async ({ title, summary }) => {
    await ensureHeavySubsystems();
    const config = storage.getConfig();
    const session = storage.getSession(DEFAULT_SESSION_ID);
    if (summary) {
      session.state.summary = summary;
      storage.saveSession(session);
    }
    const snap = storage.saveSnapshot({
      id: `snap-${Date.now()}`,
      title,
      cardId: config.activeCardId,
      presetId: config.activePresetId,
      state: { ...session.state },
      variables: { ...session.variables },
      recentMessages: session.recentMessages.slice(-10),
      createdAt: new Date().toISOString(),
    });
    return {
      content: [{ type: 'text', text: `Saved snapshot "${snap.title}" (${snap.id}).` }],
      structuredContent: { snapshot: snap },
    };
  },
);

// --- App-Only Tools (hidden from model, called by Side-Pane MCP App) ---

const { appActions, registerAppAction } = createAppActionRegistry();

const appResponseChunker = new McpResponseChunker();
const appRequestReassembler = new McpRequestReassembler();

registerAppAction(
  MCP_REQUEST_CHUNK_ACTION,
  {
    title: 'Write Chunked App Request',
    description: 'Upload a single base64-utf8 slice of an oversized story_app_call request.',
    inputSchema: {
      requestChunkId: z.string().min(1),
      index: z.number().int().min(0),
      totalChunks: z.number().int().min(1),
      totalBytes: z.number().int().min(0),
      data: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  (part) => {
    const status = appRequestReassembler.writeChunk(part);
    return {
      content: [],
      structuredContent: { ok: true, ...status },
    };
  },
);

registerAppAction(
  MCP_RESPONSE_CHUNK_ACTION,
  {
    title: 'Read Chunked App Response',
    description: 'Fetch a single base64-utf8 slice of an oversized story_app_call response.',
    inputSchema: {
      chunkId: z.string().min(1),
      index: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  ({ chunkId, index }) => {
    const part = appResponseChunker.readChunk(chunkId, index);
    return {
      content: [],
      structuredContent: part as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'story_app_call',
  {
    title: 'TavernInAGY App Action',
    description: 'Unified side-pane action dispatcher for TavernInAGY MCP App.',
    inputSchema: {
      action: z.string(),
      params: z.record(z.string(), z.unknown()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ action, params }, extra) => {
    const entry = appActions.get(action);
    if (!entry) {
      throw new Error(`Unknown app action: ${action}`);
    }
    if (action !== MCP_REQUEST_CHUNK_ACTION && action !== MCP_RESPONSE_CHUNK_ACTION) {
      await ensureHeavySubsystems();
    }
    let effectiveParams: unknown = params ?? {};
    if (action !== MCP_REQUEST_CHUNK_ACTION && action !== MCP_RESPONSE_CHUNK_ACTION) {
      const reqEnv = isChunkedRequestEnvelope(params);
      if (reqEnv) {
        effectiveParams = appRequestReassembler.consumeReassembled(reqEnv);
      }
    }
    const parsed = entry.getSchema().parse(effectiveParams ?? {});
    const result = await entry.handler(parsed, extra);
    if (action === MCP_REQUEST_CHUNK_ACTION || action === MCP_RESPONSE_CHUNK_ACTION) {
      return result;
    }
    return appResponseChunker.maybeChunk(result);
  },
);

export function sanitizeExportFilename(raw: string): string {
  const base = path.basename(String(raw || '').replace(/\\/g, '/')).trim();
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `tavern-export-${Date.now()}.json`;
  }
  return cleaned.slice(0, 120);
}

export function resolveExportDir(storageRoot = storage.rootDir): string {
  if (process.env.TAVERN_EXPORT_DIR?.trim()) {
    return path.resolve(process.env.TAVERN_EXPORT_DIR.trim());
  }
  const downloads = path.join(os.homedir(), 'Downloads');
  if (fs.existsSync(downloads)) {
    return downloads;
  }
  return path.join(storageRoot, 'exports');
}

// 仅在网关注册分片动作。其他动作按业务域注册，桌面与 Companion 共用这一份映射。
// 外部入口目录由这里传入，不能使用打包后 mcp 分块文件所处的目录。
const actionContext = {
  registerAppAction,
  storage,
  storyLog,
  getHeavySubsystems,
  buildBootstrapPayload,
  importBootstrapPayload,
  syncAppResourceMetadata,
  syncSessionToStoryKey,
  ensureEjsReadyForActiveOpening,
};
const consumeUploadPayload = actions.registerUploadActions(registerAppAction);
actions.registerPanelActions({ ...actionContext, serverDir: __dirname, getActiveStoryRevision });
actions.registerCardActions(actionContext);
actions.registerWorldbookActions(actionContext, consumeUploadPayload);
actions.registerMediaActions({ ...actionContext, sanitizeExportFilename, resolveExportDir });
actions.registerImportActions(actionContext, consumeUploadPayload);
actions.registerRegexActions(actionContext, consumeUploadPayload);
actions.registerPresetActions(actionContext, consumeUploadPayload);
actions.registerContextPreviewAction(actionContext);
actions.registerHelperActions(actionContext, consumeUploadPayload);
actions.registerSettingsActions(actionContext, consumeUploadPayload);
actions.registerUpdateActions({
  ...actionContext,
  serverDir: __dirname,
  runtimeVersion: RUNTIME_VERSION,
  updateStore,
  currentUpdateChannel,
});
actions.registerSlotActions(actionContext);
actions.registerVariableActions(actionContext);
actions.registerHistoryActions(actionContext);
actions.registerSubmissionActions(actionContext);
actions.registerImActions(actionContext);
actions.registerAnalyzerActions(actionContext);
actions.registerTableActions(actionContext);
actions.registerCompanionActions(actionContext);
actions.registerExtensionActions(actionContext, consumeUploadPayload);

async function main() {
  const transport = earlyStdioBridge
    ? new StdioServerTransport(earlyStdioBridge.stdin, earlyStdioBridge.stdout)
    : new StdioServerTransport();
  earlyStdioBridge?.markHandedOff();
  await server.connect(transport);

  try {
    const bootConfig = storage.getConfig();
    void updateStore
      .autoCheck({
        currentVersion: RUNTIME_VERSION,
        channel: normalizeUpdateChannel(bootConfig.updateChannel),
        force: false,
        autoEnabled: bootConfig.autoCheckUpdates !== false,
      })
      .catch(() => {});
  } catch {
    // fail-open: update checks must never affect MCP startup
  }
  try {
    const bootLockState = actions.readUpdateLockState(storage.rootDir);
    if (!bootLockState.unreadableFresh && !isUpdateWorkerRunning(bootLockState.lock)) {
      void recoverInterruptedInstall().catch(() => {});
    }
  } catch {
    // fail-open: interrupted-install recovery is best-effort
  }

  let stopping = false;
  const stopBackgroundServices = () => {
    stopping = true;
    heavySubsystems?.imRelayManager.stop();
    void heavySubsystems?.companionWebManager.stop();
  };
  process.once('SIGINT', stopBackgroundServices);
  process.once('SIGTERM', stopBackgroundServices);

  const deferredBoot = setTimeout(() => {
    if (stopping) return;
    publishRuntimeDataDirPointer(storage.rootDir);
    void ensureHeavySubsystems()
      .then(async (subsystems) => {
        if (stopping) return;
        subsystems.imRelayManager.startWatchLoop();
        await subsystems.companionWebManager.syncFromConfig();
      })
      .catch((err) => {
        recordDaemonCrashShield('background.init', err);
      });
  }, 50);
  deferredBoot.unref?.();
}

if (runningAsDirectMain) {
  main().catch((err) => {
    recordDaemonCrashShield('main.reject', err);
  });
}
