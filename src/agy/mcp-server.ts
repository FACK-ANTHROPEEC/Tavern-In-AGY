import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isDirectMain } from './is-direct-main.js';
import { normalizeUpdateChannel } from '../core/update-check.js';
import { readDefaultReleasesUrl } from './update-service.js';
import { createUpdateCheckStore, readCachedUpdateAsset, writePrivateJsonAtomic } from './update-store.js';
import {
  clearReadyState,
  getMaintenancePaths,
  probeActivity,
  recoverInterruptedInstall,
  resolvePluginRoot,
  startUpdate,
  updateStatus,
  type ActivityItem,
  type UpdateLockRecord,
  type UpdateStatusPayload,
} from './update-runtime.js';
import { getInProcessActivityItems, runWithInProcessActivity } from './update-activity.js';
import {
  isAbandonedSelfLock,
  isUpdateLockLongRunning,
  isUpdateWorkerRunning,
  SELF_LOCK_GRACE_MS,
} from './update-lock.js';
import type { z as ZodNS } from 'zod';
import type * as AnalyzerRunnerModule from './analyzer-runner.js';
import type * as TableDbRunnerModule from './table-db-runner.js';
import type * as CommitTurnModule from './commit-turn.js';
import type * as CompanionWebModule from './companion-web.js';
import type * as ImDispatcherModule from './im-dispatcher.js';
import type * as TurnDeltaModule from './turn-delta.js';
import type * as ImProgressModule from './im-progress.js';
import type * as PromptAssemblerModule from '../core/prompt-assembler.js';
import type * as BopomofoFilterModule from '../core/bopomofo-filter.js';
import type { TavernStorage as TavernStorageType } from '../core/storage.js';
import type { RewriteDocument } from '../core/rewrite-engine.js';
import type {
  CharacterCard,
  ImBridgeConfig,
  Lorebook,
  LorebookEntry,
  ManagedExtensionInfo,
  MvuCommand,
  Preset,
  RegexScript,
  ScopedVariablesSnapshot,
  SessionRuntime,
  TavernConfig,
  TavernHelperScript,
} from '../core/types.js';

export const RUNTIME_VERSION = '0.14.5';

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
  { CARD_AVATAR_RESPONSE_BUDGET, CARD_LIBRARY_PAGE_SIZE, mergeReplacedCharacterCard },
  { clearPlotHandoff, clearTurnHandoff },
  { authorizeRelayPane, claimPendingRpRelayToken },
  { McpServer },
  { StdioServerTransport },
  { z },
  { createEmptyChatAnalysisLorebook },
  { proxyChatApi, validateExternalProxyTargetUrl },
  { enqueueStoryWork },
  { appendDirectorReceipt, ensureDirectorState, shiftDirectorStateOnRollback },
  { clearAllLeases, computeServedFloorsHash },
  { publishRuntimeDataDirPointer, TavernStorage },
  { addCardMediaOrigins, extractOriginsFromText, parseCharacterCardJson, parseCharacterCardPng },
  { changeUserPersona, personaRevision, readTurnPersona, readUserPersonas },
  { parsePresetJson },
  { isRegexSection, parseRegexImportJson },
  { convertTavernRegexList, fromTavernPreset, parseHelperScriptImportJson, toTavernPreset, toTavernRegex },
  { withHelperScriptIds },
  { readableMvuData },
  worldInfoMod,
  { parseLorebookJson, scanLorebooks },
  { parseSillyTavernChatJsonl },
  { StoryLogStore, resolveStoryKey, storyTurnText },
  { applyMvuUpdates, computeMvuBlockSignature, extractInitVarFromLorebooks, extractInitVarFromText, mergeInitVarDefaults },
  { closeDanglingCotTags, resolveRegexScripts },
  {
    applyRewriteText,
    compileRewritePlan,
    createDeterministicRewriteRng,
    normalizeRewriteDocument,
    summarizeRewriteDocument,
  },
  { countStoryFloors, resolveMemoryPluginConfig, splitTurnsByRecentFloors },
  {
    isChunkedRequestEnvelope,
    MCP_REQUEST_CHUNK_ACTION,
    MCP_RESPONSE_CHUNK_ACTION,
    McpRequestReassembler,
    McpResponseChunker,
    sliceBootstrapStoryTurns,
  },
  { buildPromptPaddingBlock, resolvePromptPaddingConfig },
  {
    createDefaultState,
    resolveCompanionWebConfig,
    resolveDirectorSubagentTypes,
    resolveDirectorWriterModel,
    resolveImBridgeConfig,
    resolvePeriodicAnalyzerConfig,
    resolvePlotPlannerConfig,
    resolveTableDatabaseConfig,
  },
] = await Promise.all([
  import('../core/card-library.js'),
  import('../core/story-turn-handoff.js'),
  import('../core/relay-lease.js'),
  import('@modelcontextprotocol/sdk/server/mcp.js'),
  import('@modelcontextprotocol/sdk/server/stdio.js'),
  import('zod'),
  import('../core/analyzer-engine.js'),
  import('./external-api-client.js'),
  import('./background-api-utils.js'),
  import('../core/story-director.js'),
  import('../core/writer-lease.js'),
  import('../core/storage.js'),
  import('../core/card-parser.js'),
  import('../core/user-personas.js'),
  import('../core/preset-parser.js'),
  import('../core/regex-parser.js'),
  import('../core/tavern-helper-compat.js'),
  import('../core/helper-scripts.js'),
  import('../core/mvu-data.js'),
  import('../core/world-info.js'),
  import('../core/lorebook-engine.js'),
  import('../core/st-chat-importer.js'),
  import('../core/story-log.js'),
  import('../core/mvu-engine.js'),
  import('../core/regex-engine.js'),
  import('../core/rewrite-engine.js'),
  import('../core/memory-engine.js'),
  import('../core/mcp-response-chunker.js'),
  import('../core/prompt-padding.js'),
  import('../core/types.js'),
]);

export { validateExternalProxyTargetUrl };

const applyNativeWorldInfo: typeof worldInfoMod.applyNativeWorldInfo = (...args) =>
  worldInfoMod.applyNativeWorldInfo(...args);
const applyNativeWorldInfoEntry: typeof worldInfoMod.applyNativeWorldInfoEntry = (...args) =>
  worldInfoMod.applyNativeWorldInfoEntry(...args);
const nativeWorldInfo: typeof worldInfoMod.nativeWorldInfo = (...args) =>
  worldInfoMod.nativeWorldInfo(...args);
const nativeWorldInfoEntry: typeof worldInfoMod.nativeWorldInfoEntry = (...args) =>
  worldInfoMod.nativeWorldInfoEntry(...args);
const worldInfoEntryKey: typeof worldInfoMod.worldInfoEntryKey = (...args) =>
  worldInfoMod.worldInfoEntryKey(...args);
const worldInfoRevision: typeof worldInfoMod.worldInfoRevision = (...args) =>
  worldInfoMod.worldInfoRevision(...args);

const APP_URI = 'ui://story-studio/app.html';
const DEFAULT_SESSION_ID = 'default';
/** Keep in sync with MAX_SCOPED_VARS_JSON_CHARS in src/ui/App.tsx (front-end pre-check). */
const MAX_SCOPED_VARS_JSON_CHARS = 256_000;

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

interface HeavySubsystems {
  analyzerRunner: typeof AnalyzerRunnerModule;
  tableDbRunner: typeof TableDbRunnerModule;
  commitTurn: typeof CommitTurnModule;
  companionWeb: typeof CompanionWebModule;
  imDispatcher: typeof ImDispatcherModule;
  turnDelta: typeof TurnDeltaModule;
  imProgress: typeof ImProgressModule;
  promptAssembler: typeof PromptAssemblerModule;
  bopomofoFilter: typeof BopomofoFilterModule;
  imRelayManager: InstanceType<typeof ImDispatcherModule.ImRelayManager>;
  companionWebManager: InstanceType<typeof CompanionWebModule.CompanionWebManager>;
}

let heavySubsystems: HeavySubsystems | null = null;
let heavySubsystemsPromise: Promise<HeavySubsystems> | null = null;

function getHeavySubsystems(): HeavySubsystems {
  if (!heavySubsystems) {
    throw new Error('Heavy MCP subsystems accessed before ensureHeavySubsystems() completed');
  }
  return heavySubsystems;
}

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
const clearPendingAnalyzerQueue: typeof AnalyzerRunnerModule.clearPendingAnalyzerQueue = (...args) =>
  getHeavySubsystems().analyzerRunner.clearPendingAnalyzerQueue(...args);
const commitSubagentAnalysisResult: typeof AnalyzerRunnerModule.commitSubagentAnalysisResult = (...args) =>
  getHeavySubsystems().analyzerRunner.commitSubagentAnalysisResult(...args);
const fetchAnalyzerExternalModels: typeof AnalyzerRunnerModule.fetchAnalyzerExternalModels = (...args) =>
  getHeavySubsystems().analyzerRunner.fetchAnalyzerExternalModels(...args);
const getBackgroundDispatchBudget: typeof AnalyzerRunnerModule.getBackgroundDispatchBudget = (...args) =>
  getHeavySubsystems().analyzerRunner.getBackgroundDispatchBudget(...args);
const popAndBuildNextSubagentJob: typeof AnalyzerRunnerModule.popAndBuildNextSubagentJob = (...args) =>
  getHeavySubsystems().analyzerRunner.popAndBuildNextSubagentJob(...args);
const rollbackAnalyzerOutput: typeof AnalyzerRunnerModule.rollbackAnalyzerOutput = (...args) =>
  getHeavySubsystems().analyzerRunner.rollbackAnalyzerOutput(...args);
const runManualAnalyzerTasks: typeof AnalyzerRunnerModule.runManualAnalyzerTasks = (...args) =>
  getHeavySubsystems().analyzerRunner.runManualAnalyzerTasks(...args);
const syncAnalyzerOnHistoryMutation: typeof AnalyzerRunnerModule.syncAnalyzerOnHistoryMutation = (...args) =>
  getHeavySubsystems().analyzerRunner.syncAnalyzerOnHistoryMutation(...args);

const applyCustomTemplateToTableDb: typeof TableDbRunnerModule.applyCustomTemplateToTableDb = (...args) =>
  getHeavySubsystems().tableDbRunner.applyCustomTemplateToTableDb(...args);
const exportActiveTableDbTemplateJson: typeof TableDbRunnerModule.exportActiveTableDbTemplateJson = (...args) =>
  getHeavySubsystems().tableDbRunner.exportActiveTableDbTemplateJson(...args);
const getTableDatabaseStatusSnapshot: typeof TableDbRunnerModule.getTableDatabaseStatusSnapshot = (...args) =>
  getHeavySubsystems().tableDbRunner.getTableDatabaseStatusSnapshot(...args);
const loadActiveTableDbLorebook: typeof TableDbRunnerModule.loadActiveTableDbLorebook = (...args) =>
  getHeavySubsystems().tableDbRunner.loadActiveTableDbLorebook(...args);
const mutateStoryTableDbRow: typeof TableDbRunnerModule.mutateStoryTableDbRow = (...args) =>
  getHeavySubsystems().tableDbRunner.mutateStoryTableDbRow(...args);
const runExternalApiPlotPlan: typeof TableDbRunnerModule.runExternalApiPlotPlan = (...args) =>
  getHeavySubsystems().tableDbRunner.runExternalApiPlotPlan(...args);
const runManualTableDbUpdate: typeof TableDbRunnerModule.runManualTableDbUpdate = (...args) =>
  getHeavySubsystems().tableDbRunner.runManualTableDbUpdate(...args);
const syncTableDbAfterRollback: typeof TableDbRunnerModule.syncTableDbAfterRollback = (...args) =>
  getHeavySubsystems().tableDbRunner.syncTableDbAfterRollback(...args);

const commitStoryTurn: typeof CommitTurnModule.commitStoryTurn = (...args) =>
  getHeavySubsystems().commitTurn.commitStoryTurn(...args);

const buildSanitizedImBridgeStatus: typeof ImDispatcherModule.buildSanitizedImBridgeStatus = (...args) =>
  getHeavySubsystems().imDispatcher.buildSanitizedImBridgeStatus(...args);
const popNextReadyInboundMessage: typeof ImDispatcherModule.popNextReadyInboundMessage = (...args) =>
  getHeavySubsystems().imDispatcher.popNextReadyInboundMessage(...args);
const sendImTestMessage: typeof ImDispatcherModule.sendImTestMessage = (...args) =>
  getHeavySubsystems().imDispatcher.sendImTestMessage(...args);

const buildTurnDelta: typeof TurnDeltaModule.buildTurnDelta = (...args) =>
  getHeavySubsystems().turnDelta.buildTurnDelta(...args);
const markTurnDeltaDelivered: typeof TurnDeltaModule.markTurnDeltaDelivered = (...args) =>
  getHeavySubsystems().turnDelta.markTurnDeltaDelivered(...args);

const emitImProcessStage: typeof ImProgressModule.emitImProcessStage = (...args) =>
  getHeavySubsystems().imProgress.emitImProcessStage(...args);
const syncImProgressFromTranscript: typeof ImProgressModule.syncImProgressFromTranscript = (...args) =>
  getHeavySubsystems().imProgress.syncImProgressFromTranscript(...args);

const splitIntoInjectChunks: typeof PromptAssemblerModule.splitIntoInjectChunks = (...args) =>
  getHeavySubsystems().promptAssembler.splitIntoInjectChunks(...args);

const filterSensitiveWordsToBopomofo: typeof BopomofoFilterModule.filterSensitiveWordsToBopomofo = (...args) =>
  getHeavySubsystems().bopomofoFilter.filterSensitiveWordsToBopomofo(...args);
const resolveSensitiveWordFilterConfig: typeof BopomofoFilterModule.resolveSensitiveWordFilterConfig = (...args) =>
  getHeavySubsystems().bopomofoFilter.resolveSensitiveWordFilterConfig(...args);

const imRelayManager = {
  startWatchLoop: () => getHeavySubsystems().imRelayManager.startWatchLoop(),
  syncNow: () => getHeavySubsystems().imRelayManager.syncNow(),
  stop: () => heavySubsystems?.imRelayManager.stop(),
};

const companionWebManager = {
  getStatus: () => getHeavySubsystems().companionWebManager.getStatus(),
  notifyStateChanged: () => getHeavySubsystems().companionWebManager.notifyStateChanged(),
  syncFromConfig: (...args: Parameters<InstanceType<typeof CompanionWebModule.CompanionWebManager>['syncFromConfig']>) =>
    getHeavySubsystems().companionWebManager.syncFromConfig(...args),
  rotateSecret: () => getHeavySubsystems().companionWebManager.rotateSecret(),
  recordDesktopRelayHeartbeat: () => getHeavySubsystems().companionWebManager.recordDesktopRelayHeartbeat(),
  clearDesktopRelayHeartbeat: () => heavySubsystems?.companionWebManager.clearDesktopRelayHeartbeat(),
  popNextPendingInput: () => getHeavySubsystems().companionWebManager.popNextPendingInput(),
  reportDesktopSendOutcome: (
    ...args: Parameters<InstanceType<typeof CompanionWebModule.CompanionWebManager>['reportDesktopSendOutcome']>
  ) => getHeavySubsystems().companionWebManager.reportDesktopSendOutcome(...args),
  stop: () => (heavySubsystems ? heavySubsystems.companionWebManager.stop() : Promise.resolve()),
};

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
  const rawIdx = config.activeGreetingIndices?.[storyKey] ?? 0;
  const idx = Math.max(0, Math.min(allGreetings.length - 1, rawIdx));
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

const globalHelperOriginsCache = new Map<string, string[]>();

const MAX_UPLOAD_CHUNK_CHARS = 512 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 384 * 1024 * 1024;
const MAX_UPLOAD_GLOBAL_BYTES = 512 * 1024 * 1024;
const MAX_PENDING_UPLOADS = 16;

function helperContentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function assertJsonTextByteLimit(raw: string): string {
  if (Buffer.byteLength(raw, 'utf8') > MAX_UPLOAD_TOTAL_BYTES) {
    throw new Error(
      `JSON payload exceeds safe byte limit of ${Math.round(MAX_UPLOAD_TOTAL_BYTES / (1024 * 1024))} MiB`,
    );
  }
  return raw;
}

function parseJsonText(raw: string): unknown {
  assertJsonTextByteLimit(raw);
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

function getCachedHelperOrigins(helper: { id?: string; content: string }): string[] {
  const sig = helperContentHash(helper.content);
  const cached = globalHelperOriginsCache.get(sig);
  if (cached) return cached;
  const set = new Set<string>();
  extractOriginsFromText(helper.content, set);
  const arr = Array.from(set);
  if (globalHelperOriginsCache.size > 64) globalHelperOriginsCache.clear();
  globalHelperOriginsCache.set(sig, arr);
  return arr;
}

function isHtmlBeautifyRegex(replaceString: string): boolean {
  return /<!doctype|<html|<style|<div|<script/i.test(replaceString);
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

function getActiveStoryKey(config: TavernConfig): string {
  const cardId = config.activeCardId || 'default';
  const slotId = config.activeChatSlots?.[cardId] || 'default';
  return resolveStoryKey(cardId, slotId);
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
        const greetingIdx = config.activeGreetingIndices?.[storyKey] ?? 0;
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
    const greetingIdx = config.activeGreetingIndices?.[storyKey] ?? 0;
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

function getEntryDisplayIndex(e: LorebookEntry): number | undefined {
  const direct = e.nativeFields?.displayIndex;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const ext = e.nativeFields?.extensions;
  if (ext && typeof ext === 'object' && !Array.isArray(ext)) {
    const nested = (ext as Record<string, unknown>).display_index;
    if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
  }
  return undefined;
}

function summarizeHelperScript(script: TavernHelperScript, index: number) {
  const contentHash = helperContentHash(script.content);
  return {
    index, id: script.id, name: script.name, enabled: script.enabled,
    button: script.button, charLength: script.content.length, contentHash,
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

function regexRevision(scripts: RegexScript[]): string {
  return createHash('sha256').update(JSON.stringify(scripts)).digest('hex');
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
  const { userPersonas: _omitPersonas, ...config } = storage.getConfig();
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
  const chatSlots = config.activeCardId ? storyLog.listSlots(config.activeCardId, configuredSlot) : [];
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
      const rawGreetingIdx = config.activeGreetingIndices?.[storyKey] ?? 0;
      const activeGreetingIndex = Math.max(0, Math.min(allGreetings.length - 1, rawGreetingIdx));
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
    pendingSwipe: opts?.slimForPanelOpen ? undefined : storyLog.pendingSwipe(storyKey, storyTurns),
    chatSlots,
    activeChatSlot,
    storyRevision: observedStory?.key === storyKey ? observedStory.revision : undefined,
    chatVariables: opts?.slimForPanelOpen
      ? undefined
      : (session.scopedVariables?.chatByStoryKey?.[storyKey] ?? {}),
    imBridgeStatus:
      opts?.slimForPanelOpen && !heavySubsystems ? undefined : buildSanitizedImBridgeStatus(storage),
    companionWebStatus:
      opts?.slimForPanelOpen && !heavySubsystems ? undefined : companionWebManager.getStatus(),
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

function regexResourceOrigins(scripts: readonly RegexScript[], origins = new Set<string>()): Set<string> {
  for (const script of scripts) extractOriginsFromText(script.replaceString, origins);
  return origins;
}

function withRegexScripts<T extends CharacterCard | Preset>(asset: T, regexScripts: RegexScript[]): T {
  // Rebuild the media index from the current rules and the asset's other media sources.
  const origins = regexResourceOrigins(regexScripts);
  for (const helper of asset.tavernHelperScripts ?? []) extractOriginsFromText(helper.content, origins);
  if ('firstMessage' in asset) {
    extractOriginsFromText(asset.firstMessage, origins);
    for (const greeting of asset.alternateGreetings ?? []) extractOriginsFromText(greeting, origins);
    addCardMediaOrigins(asset.embeddedLorebook, asset.customExtensions, origins);
  }
  const originList = Array.from(origins);
  return { ...asset, regexScripts, resourceOrigins: originList.length > 0 ? originList : undefined };
}

const regexTargetSchema = {
  scope: z.enum(['global', 'preset', 'card']),
  targetId: z.string().optional(),
  revision: z.string(),
};

const regexRuleSchema = {
  ...regexTargetSchema,
  index: z.number().int().nonnegative(),
};

const regexEditSchema = z.object({
  scriptName: z.string().refine(name => name.trim().length > 0, '正则名称不能为空'),
  findRegex: z.string(),
  replaceString: z.string(),
  disabled: z.boolean(),
  placement: z.array(z.number().int()),
  trimStrings: z.array(z.string()),
  markdownOnly: z.boolean(),
  promptOnly: z.boolean(),
  minDepth: z.number().int().nullable(),
  maxDepth: z.number().int().nullable(),
  substituteRegex: z.number().int().min(0).max(2),
  runOnEdit: z.boolean(),
}).partial().strict();

function resolveRegexTarget(scope: ZodNS.infer<typeof regexTargetSchema.scope>, id: string | undefined, revision: string) {
  let scripts: RegexScript[];
  let save: (next: RegexScript[]) => void;
  if (scope === 'global') {
    scripts = storage.getGlobalRegexScripts();
    save = (next) => storage.saveGlobalRegexScripts(next);
  } else {
    if (!id) throw new Error('请先选择正则的导入目标');
    if (scope === 'preset') {
      const preset = storage.getPreset(id);
      if (!preset || preset.id !== id) throw new Error('目标预设已不存在');
      scripts = preset.regexScripts;
      save = (next) => storage.savePreset(withRegexScripts(preset, next));
    } else {
      const card = storage.getCard(id);
      if (!card || card.id !== id) throw new Error('目标角色卡已不存在');
      scripts = card.regexScripts ?? [];
      save = (next) => storage.saveCard(withRegexScripts(card, next));
    }
  }
  if (regexRevision(scripts) !== revision) throw new Error('正则列表已经变更，请刷新后重试');
  return { scripts, save };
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
    companionWebManager.notifyStateChanged();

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
    const data = {
      enabled: config.enabled,
      activeCard: card ? { id: card.id, name: card.name, scenario: card.scenario } : null,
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

const APP_ONLY_META = { ui: { visibility: ['app'] as const } };

type AppActionExtra = { signal: AbortSignal };
type AppActionResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

interface RegisteredAppAction {
  getSchema: () => ZodNS.ZodObject<ZodNS.ZodRawShape>;
  handler: (args: Record<string, unknown>, extra: AppActionExtra) => Promise<AppActionResult> | AppActionResult;
}

const appActions = new Map<string, RegisteredAppAction>();

function registerAppAction<TShape extends ZodNS.ZodRawShape>(
  name: string,
  config: {
    title?: string;
    description?: string;
    inputSchema: TShape;
    _meta?: typeof APP_ONLY_META;
  },
  handler: (
    args: ZodNS.infer<ZodNS.ZodObject<TShape>>,
    extra: AppActionExtra,
  ) => Promise<AppActionResult> | AppActionResult,
) {
  let compiledSchema: ZodNS.ZodObject<ZodNS.ZodRawShape> | null = null;
  appActions.set(name, {
    getSchema: () => (compiledSchema ??= z.object(config.inputSchema)),
    handler: handler as RegisteredAppAction['handler'],
  });
}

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

registerAppAction('story_app_proxy_chat_api', {
  title: 'External Model API Proxy',
  description: 'Forward an opted-in card or managed ST extension request to its configured external model endpoint (chat, models, embeddings, or rerank).',
  inputSchema: {
    mode: z.enum(['status', 'generate', 'models_get', 'embeddings', 'rerank']),
    payload: z.record(z.unknown()).optional(),
    url: z.string().optional(),
    apiKey: z.string().optional(),
  },
  _meta: APP_ONLY_META,
}, (args, { signal }) => proxyChatApi(args, storage.getConfig().allowExternalApiProxy === true, signal));

registerAppAction(
  'story_app_bootstrap',
  {
    title: 'Bootstrap App Data',
    description: 'Fetch all side-pane UI data, or check a known story revision when waiting for a new turn.',
    inputSchema: { knownStoryRevision: z.string().optional() },
    _meta: APP_ONLY_META,
  },
  async ({ knownStoryRevision }) => {
    if (knownStoryRevision && knownStoryRevision === getActiveStoryRevision(storage.getConfig()).revision) {
      return { content: [], structuredContent: { storyUnchanged: true } };
    }
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_card_avatars',
  {
    title: 'Get Character Card Thumbnails',
    description: 'Fetch bounded thumbnails for the character cards visible on the current library page.',
    inputSchema: { ids: z.array(z.string().max(256)).max(CARD_LIBRARY_PAGE_SIZE) },
    _meta: APP_ONLY_META,
  },
  ({ ids }) => {
    const avatars: Array<{ id: string; dataUrl: string }> = [];
    let remainingBudget = CARD_AVATAR_RESPONSE_BUDGET;
    for (const id of new Set(ids)) {
      const card = storage.getCard(id);
      const dataUrl = card?.avatarDataUrl;
      if (card?.id !== id || !dataUrl || dataUrl.length > remainingBudget ||
          !/^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(dataUrl)) continue;
      avatars.push({ id, dataUrl });
      remainingBudget -= dataUrl.length;
    }
    return { content: [], structuredContent: { avatars } };
  },
);

registerAppAction(
  'story_app_card_favorites',
  {
    title: 'Read or Update Character Card Favorites',
    description: 'Read the favorites shelf, or set the favorite flag for one character card.',
    inputSchema: { change: z.object({ id: z.string().max(256), favorite: z.boolean() }).optional() },
    _meta: APP_ONLY_META,
  },
  ({ change }) => ({
    content: [],
    structuredContent: {
      favoriteIds: change
        ? storage.setCardFavorite(change.id, change.favorite)
        : storage.listCardFavoriteIds(),
    },
  }),
);

function serializeWorldbookEntryForSandbox(e: Lorebook['entries'][number]) {
  return {
    uid: /^(0|[1-9]\d*)$/.test(e.uid) && Number.isSafeInteger(Number(e.uid)) ? Number(e.uid) : e.uid,
    entryKey: worldInfoEntryKey(e),
    name: e.comment,
    comment: e.comment,
    enabled: e.enabled,
    disable: !e.enabled,
    content: e.content,
    keys: e.keys,
    secondary_keys: e.secondaryKeys,
    constant: e.constant,
    selective: e.selective,
    selective_logic: e.selectiveLogic,
    order: e.order,
    ...(getEntryDisplayIndex(e) !== undefined ? { displayIndex: getEntryDisplayIndex(e) } : {}),
    position: e.position,
    depth: e.depth,
    role: e.role,
    case_sensitive: e.caseSensitive,
    match_whole_words: e.matchWholeWords,
    exclude_recursion: e.excludeRecursion,
    prevent_recursion: e.preventRecursion,
    delay_until_recursion: e.delayUntilRecursion,
    strategy: {
      type: e.constant ? ('constant' as const) : ('selective' as const),
      keys: e.keys,
      keys_secondary: {
        logic:
          e.selectiveLogic === 3
            ? 'and_all'
            : e.selectiveLogic === 2
              ? 'not_any'
              : e.selectiveLogic === 1
                ? 'not_all'
                : 'and_any',
        keys: e.secondaryKeys,
      },
      scan_depth: e.scanDepth ?? ('same_as_global' as const),
    },
  };
}

function normalizeSandboxEntryToLorebookEntry(
  raw: Record<string, unknown>,
  fallbackIndex: number,
): Lorebook['entries'][number] {
  const strat =
    raw.strategy && typeof raw.strategy === 'object'
      ? (raw.strategy as Record<string, unknown>)
      : null;
  const stratSec =
    strat?.keys_secondary && typeof strat.keys_secondary === 'object'
      ? (strat.keys_secondary as Record<string, unknown>)
      : null;
  const keys = Array.isArray(raw.keys)
    ? raw.keys.map(String)
    : Array.isArray(strat?.keys)
      ? (strat.keys as unknown[]).map(String)
      : [];
  const secondaryKeys = Array.isArray(raw.secondary_keys)
    ? raw.secondary_keys.map(String)
    : Array.isArray(raw.secondaryKeys)
      ? raw.secondaryKeys.map(String)
      : Array.isArray(stratSec?.keys)
        ? (stratSec.keys as unknown[]).map(String)
        : [];
  const constant =
    typeof raw.constant === 'boolean'
      ? raw.constant
      : strat?.type === 'constant';
  const enabled =
    typeof raw.enabled === 'boolean'
      ? raw.enabled
      : typeof raw.disable === 'boolean'
        ? !raw.disable
        : true;
  const rawLogic = raw.selective_logic ?? raw.selectiveLogic;
  let selectiveLogic: 0 | 1 | 2 | 3 = 0;
  if (rawLogic === 1 || rawLogic === 2 || rawLogic === 3) {
    selectiveLogic = rawLogic;
  } else if (stratSec?.logic === 'and_all') {
    selectiveLogic = 3;
  } else if (stratSec?.logic === 'not_any') {
    selectiveLogic = 2;
  } else if (stratSec?.logic === 'not_all') {
    selectiveLogic = 1;
  }
  const posRaw = String(raw.position ?? 'after_char');
  const position: 'before_char' | 'after_char' | 'in_chat' =
    posRaw === 'before_char' || posRaw === 'in_chat' ? posRaw : 'after_char';
  const roleRaw = raw.role;
  const role: 'system' | 'user' | 'assistant' | undefined =
    roleRaw === 'system' || roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : undefined;
  return {
    uid:
      raw.uid !== undefined && raw.uid !== null && String(raw.uid) !== ''
        ? String(raw.uid)
        : `wb-${Date.now()}-${fallbackIndex}`,
    keys,
    secondaryKeys,
    selective: typeof raw.selective === 'boolean' ? raw.selective : !constant,
    selectiveLogic,
    constant,
    content: typeof raw.content === 'string' ? raw.content : '',
    comment:
      typeof raw.comment === 'string'
        ? raw.comment
        : typeof raw.name === 'string'
          ? raw.name
          : '',
    enabled,
    order: typeof raw.order === 'number' && !Number.isNaN(raw.order) ? raw.order : 100,
    position,
    depth: typeof raw.depth === 'number' ? raw.depth : undefined,
    role,
    caseSensitive:
      typeof raw.case_sensitive === 'boolean'
        ? raw.case_sensitive
        : typeof raw.caseSensitive === 'boolean'
          ? raw.caseSensitive
          : undefined,
    matchWholeWords:
      typeof raw.match_whole_words === 'boolean'
        ? raw.match_whole_words
        : typeof raw.matchWholeWords === 'boolean'
          ? raw.matchWholeWords
          : undefined,
    excludeRecursion:
      typeof raw.exclude_recursion === 'boolean'
        ? raw.exclude_recursion
        : typeof raw.excludeRecursion === 'boolean'
          ? raw.excludeRecursion
          : undefined,
    preventRecursion:
      typeof raw.prevent_recursion === 'boolean'
        ? raw.prevent_recursion
        : typeof raw.preventRecursion === 'boolean'
          ? raw.preventRecursion
          : undefined,
    delayUntilRecursion:
      typeof raw.delay_until_recursion === 'boolean'
        ? raw.delay_until_recursion
        : typeof raw.delayUntilRecursion === 'boolean'
          ? raw.delayUntilRecursion
          : undefined,
    scanDepth:
      typeof strat?.scan_depth === 'number'
        ? strat.scan_depth
        : typeof raw.scanDepth === 'number'
          ? raw.scanDepth
          : undefined,
  };
}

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

const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXPORT_EXTENSIONS = new Set([
  '.json',
  '.txt',
  '.md',
  '.csv',
  '.yaml',
  '.yml',
  '.log',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.zip',
]);

registerAppAction(
  'story_app_save_export',
  {
    title: 'Save Exported Card/Diagnostic File Locally',
    description:
      'Saves a user-triggered export file (e.g. character profile JSON, battle diagnostic JSON, backup JSON) into the local Downloads or exports directory when the host webview omits allow-downloads.',
    inputSchema: {
      filename: z.string(),
      content: z.string(),
      encoding: z.enum(['utf8', 'base64']).optional(),
      mimeType: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, content, encoding }) => {
    const safeName = sanitizeExportFilename(filename);
    const ext = path.extname(safeName).toLowerCase();
    if (!ALLOWED_EXPORT_EXTENSIONS.has(ext)) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `拒绝导出不安全或不支持的文件类型 (${ext || '无扩展名'})，仅允许导出 ${[...ALLOWED_EXPORT_EXTENSIONS].join(', ')}`,
          },
        ],
      };
    }
    const buf = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
    if (buf.byteLength > MAX_EXPORT_BYTES) {
      return {
        isError: true,
        content: [{ type: 'text', text: `导出文件超过 20MB 上限 (${buf.byteLength} bytes)` }],
      };
    }
    const dir = resolveExportDir();
    fs.mkdirSync(dir, { recursive: true });
    const parsed = path.parse(safeName);
    let candidate = safeName;
    let targetPath = path.join(dir, candidate);
    for (let i = 1; i < 1000 && fs.existsSync(targetPath); i++) {
      candidate = `${parsed.name} (${i})${parsed.ext}`;
      targetPath = path.join(dir, candidate);
    }
    fs.writeFileSync(targetPath, buf);
    return {
      content: [{ type: 'text', text: `已保存导出文件: ${targetPath}` }],
      structuredContent: { ok: true, savedPath: targetPath, filename: candidate, bytes: buf.byteLength },
    };
  },
);

registerAppAction(
  'story_app_get_card_frontend',
  {
    title: 'Get Active Card Frontend Assets',
    description: 'Fetch the active card HTML status-bar regexes, tavern_helper scripts, worldbook snapshots, and custom extensions for the side-pane TavernHelper shim.',
    inputSchema: {
      cardId: z.string().optional(),
      skipScriptIds: z.array(z.string()).optional(),
      skipScriptHashes: z.record(z.string(), z.string()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, skipScriptIds, skipScriptHashes }) => {
    const config = storage.getConfig();
    const explicitCardId = cardId !== undefined;
    const id = explicitCardId ? cardId : config.activeCardId;
    const card = id ? storage.getCard(id) : null;
    const activePreset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
    const globalHelpers = storage.getGlobalHelperScripts();
    const allPresets = storage.listPresets();
    const globalRegexes = storage.getGlobalRegexScripts().map((r, i) => toTavernRegex(r, i));
    if (!card && (explicitCardId || Boolean(id) || (!activePreset && globalHelpers.length === 0))) {
      return {
        content: [{ type: 'text', text: explicitCardId ? `card not found: ${cardId}` : 'no active card' }],
        structuredContent: {
          htmlTemplates: [],
          helperScripts: [],
          customExtensions: {},
          worldbookNames: [],
          charWorldbookName: null,
          presetNames: allPresets.map((p) => p.name),
          activePresetName: null,
          activePresetData: null,
          globalRegexes,
          presetRegexes: [],
          charRegexes: [],
        },
      };
    }
    const htmlTemplates = (card?.regexScripts ?? [])
      .filter((r) => !r.disabled && isHtmlBeautifyRegex(r.replaceString))
      .map((r) => ({
        name: r.scriptName,
        findRegex: r.findRegex,
        html: r.replaceString
          // A standalone preview has no regex match to supply the retained prose ($1).
          .replace(/^\s*(?:\$(?:\d+|&)\s*)+(?=```|<!doctype\b|<html\b)/i, '')
          .replace(/^\s*```(?:html)?\s*/i, '')
          .replace(/\s*```\s*$/i, ''),
      }));

    const skipSet = new Set(Array.isArray(skipScriptIds) ? skipScriptIds : []);
    const hasHashMap = skipScriptHashes !== undefined;
    const helperScripts = withHelperScriptIds([
      ...globalHelpers.map((s) => ({ ...s, source: 'global' as const })),
      ...(activePreset?.tavernHelperScripts ?? []).map((s) => ({ ...s, source: 'preset' as const })),
      ...(card?.tavernHelperScripts ?? []).map((s) => ({ ...s, source: 'card' as const })),
    ])
      .filter((script) => script.enabled)
      .map((script) => {
        const contentHash = helperContentHash(script.content);
        const shouldOmit = hasHashMap
          ? skipScriptHashes[script.id] === contentHash
          : skipSet.has(script.id);
        return shouldOmit
          ? { ...script, content: '', omittedContent: true, contentHash }
          : { ...script, contentHash };
      });

    // Send only lightweight worldbook names at bootstrap; full entries are fetched on-demand via
    // `story_app_get_worldbook` so huge worldbooks are never truncated or bloat startup payloads.
    const worldbookNames: string[] = [];
    if (card?.embeddedLorebook?.name) {
      worldbookNames.push(card.embeddedLorebook.name);
    }
    const globalWorldbookNames: string[] = [];
    for (const lbId of config.activeLorebookIds) {
      const lb = storage.getLorebook(lbId);
      if (lb?.name) {
        if (!globalWorldbookNames.includes(lb.name)) globalWorldbookNames.push(lb.name);
        if (!worldbookNames.includes(lb.name)) worldbookNames.push(lb.name);
      }
    }
    const activeSlotFe = config.activeChatSlots?.[card?.id || 'default'] || 'default';
    const storyKeyFe = resolveStoryKey(card?.id || 'default', activeSlotFe);
    const chatBookIdFe = config.chatLorebookIdsByStoryKey?.[storyKeyFe];
    const chatWorldbookName = chatBookIdFe
      ? (storage.listLorebooks().find((b) => b.id === chatBookIdFe || b.name === chatBookIdFe)?.name ?? null)
      : null;
    if (chatWorldbookName && !worldbookNames.includes(chatWorldbookName)) {
      worldbookNames.push(chatWorldbookName);
    }
    for (const lb of storage.listLorebooks()) {
      if (lb.name && !worldbookNames.includes(lb.name)) {
        worldbookNames.push(lb.name);
      }
    }

    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        cardId: card?.id ?? '',
        cardName: card?.name ?? 'Character',
        presetId: activePreset?.id ?? null,
        htmlTemplates,
        helperScripts,
        customExtensions: card?.customExtensions ?? {},
        worldbookNames,
        globalWorldbookNames,
        chatWorldbookName,
        lorebookSettings: config.lorebookSettings ?? {},
        charWorldbookName: card?.embeddedLorebook?.name ?? null,
        presetNames: allPresets.map((p) => p.name),
        activePresetName: activePreset?.name ?? null,
        activePresetData: null,
        globalRegexes,
        presetRegexes: (activePreset?.regexScripts ?? []).map((r, i) => toTavernRegex(r, i)),
        charRegexes: (card?.regexScripts ?? []).map((r, i) => toTavernRegex(r, i)),
        charData: card ? {
          name: card.name,
          avatar: card.avatar,
          description: card.description,
          personality: card.personality,
          scenario: card.scenario,
          first_mes: card.firstMessage,
          tags: card.tags,
        } : undefined,
      },
    };
  },
);

function findBoundWorldbook(name: string, expectedCardId?: string) {
  const cardId = storage.getConfig().activeCardId;
  if (expectedCardId !== undefined && (cardId ?? '') !== expectedCardId) throw new Error('角色已切换，请重新读取世界书');
  const card = cardId ? storage.getCard(cardId) : null;
  const embedded = card?.embeddedLorebook;
  if (card && embedded && [embedded.name, embedded.id, card.customExtensions?.world].includes(name)) {
    return { book: embedded, save(book: Lorebook) { card.embeddedLorebook = book; storage.saveCard(card); } };
  }
  const book = storage.listLorebooks().find(item => item.name === name || item.id === name);
  return book ? { book, save(next: Lorebook) { storage.saveLorebook(next); } } : null;
}

const worldbookSelectorSchema = {
  bookId: z.string().optional(),
  bookName: z.string().optional(),
  cardId: z.string().optional(),
  embeddedCardId: z.string().optional(),
  entryKey: z.string().optional(),
};

function embeddedWorldInfoIndex(book: Lorebook, entryKey: string): number {
  const index = book.entries.findIndex(entry => worldInfoEntryKey(entry) === entryKey);
  if (index === -1) throw new Error('找不到内嵌世界书条目');
  if (book.entries.some((entry, i) => i !== index && worldInfoEntryKey(entry) === entryKey)) {
    throw new Error('内嵌世界书含有重复的条目键');
  }
  return index;
}

function resolveEmbeddedWorldInfoTarget({
  embeddedCardId, entryKey, bookId, bookName, cardId,
}: ZodNS.infer<ZodNS.ZodObject<typeof worldbookSelectorSchema>>) {
  if (embeddedCardId === undefined && entryKey === undefined) return null;
  if (!embeddedCardId || entryKey === undefined) throw new Error('请提供内嵌世界书的角色 ID 和条目键');
  if (bookId !== undefined || bookName !== undefined || cardId !== undefined) {
    throw new Error('内嵌世界书条目须使用独立的条目定位字段');
  }
  if (storage.getConfig().activeCardId !== embeddedCardId) throw new Error('角色已切换，请重新读取世界书');
  const card = storage.getCard(embeddedCardId);
  if (card?.id !== embeddedCardId || !card.embeddedLorebook) throw new Error('找不到角色的内嵌世界书');
  const book = card.embeddedLorebook;
  const index = embeddedWorldInfoIndex(book, entryKey);
  return { card, book, index, entry: book.entries[index] };
}

function serializeEmbeddedWorldInfo(embeddedCardId: string, entry: Lorebook['entries'][number]) {
  const json = JSON.stringify(nativeWorldInfoEntry(entry));
  // Include the owner in the revision so identical entries on other cards cannot reuse it.
  return { json, revision: worldInfoRevision(JSON.stringify([embeddedCardId, json])) };
}

function resolveWorldInfoTarget({ bookId, bookName, cardId }: { bookId?: string; bookName?: string; cardId?: string }) {
  if (bookId !== undefined) {
    if (!bookId.trim()) throw new Error('世界书 ID 不能为空');
    const book = storage.getLorebook(bookId);
    return book?.id === bookId ? { book, save(next: Lorebook) { storage.saveLorebook(next); } } : null;
  }
  if (!bookName?.trim()) throw new Error('请提供世界书 ID 或名称');
  return findBoundWorldbook(bookName, cardId);
}

type WorldbookFormat = 'helper' | 'native';
const worldbookPageCache = new WeakMap<
  Lorebook['entries'],
  Partial<Record<WorldbookFormat, { json: string; revision: string }>>
>();

function getSerializedWorldbook(book: Lorebook, format: WorldbookFormat) {
  let perFormat = worldbookPageCache.get(book.entries);
  const cached = perFormat?.[format];
  if (cached) return cached;
  const value = format === 'native' ? nativeWorldInfo(book) : book.entries.map(serializeWorldbookEntryForSandbox);
  const json = JSON.stringify(value);
  const revision = worldInfoRevision(json);
  const entry = { json, revision };
  if (!perFormat) {
    perFormat = {};
    worldbookPageCache.set(book.entries, perFormat);
  }
  perFormat[format] = entry;
  return entry;
}

function worldbookPage(
  { json, revision }: { json: string; revision: string },
  offset: number,
  expectedRevision?: string,
) {
  if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('读取期间世界书已变更，请重新读取');
  const next = Math.min(offset + 96 * 1024, json.length);
  return { found: true, revision, chunk: json.slice(offset, next), next: next < json.length ? next : null };
}

registerAppAction(
  'story_app_get_worldbook',
  {
    title: 'Read Worldbook',
    description: 'Read by standalone worldbook ID, bound name, or exact embedded entry. Paged reads stay within the side-pane transport limit.',
    inputSchema: {
      ...worldbookSelectorSchema,
      format: z.enum(['helper', 'native']).optional(),
      offset: z.number().int().nonnegative().optional(), revision: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ format, offset, revision, ...selector }) => {
    const embedded = resolveEmbeddedWorldInfoTarget(selector);
    if (embedded) {
      if (format === 'helper') throw new Error('内嵌世界书条目编辑仅支持原生格式');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: worldbookPage(serializeEmbeddedWorldInfo(embedded.card.id, embedded.entry), offset ?? 0, revision),
      };
    }
    const { bookName, bookId, cardId } = selector;
    const target = resolveWorldInfoTarget({ bookId, bookName: bookName?.trim(), cardId });
    const book = target?.book;
    const content = [{ type: 'text' as const, text: book ? 'ok' : 'not found' }];
    if (!book) return { content, structuredContent: { found: false, bookName, bookId, entries: [] } };
    const resolvedFormat: WorldbookFormat = format === 'native' ? 'native' : 'helper';
    if (offset === undefined) {
      const value = resolvedFormat === 'native' ? nativeWorldInfo(book) : book.entries.map(serializeWorldbookEntryForSandbox);
      return { content, structuredContent: { found: true, bookName: book.name, entries: value } };
    }
    return { content, structuredContent: worldbookPage(getSerializedWorldbook(book, resolvedFormat), offset, revision || undefined) };
  },
);

registerAppAction(
  'story_app_save_worldinfo',
  {
    title: 'Save World Info',
    description: 'Save the native worldbook document after checking its revision and any card binding.',
    inputSchema: {
      ...worldbookSelectorSchema,
      revision: z.string().optional(),
      createIfMissing: z.boolean().optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ revision, createIfMissing, jsonText, uploadId, ...selector }) => {
    const embedded = resolveEmbeddedWorldInfoTarget(selector);
    if (embedded) {
      const { card, book, entry, index } = embedded;
      if (!revision) throw new Error('保存内嵌世界书条目时须提供 revision');
      if (serializeEmbeddedWorldInfo(card.id, entry).revision !== revision) throw new Error('世界书条目已被其他操作修改，请重新读取');
      const document = parseJsonText(uploadId ? consumeUploadPayload(uploadId) : jsonText ?? '') as Parameters<typeof applyNativeWorldInfoEntry>[2];
      const updated = applyNativeWorldInfoEntry(book, entry, document);
      const savedRevision = serializeEmbeddedWorldInfo(card.id, updated).revision;
      if (savedRevision !== revision) {
        const entries = [...book.entries];
        entries[index] = updated;
        storage.saveCard({ ...card, embeddedLorebook: { ...book, entries } });
      }
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: { saved: true, revision: savedRevision } };
    }
    const { bookName, bookId, cardId } = selector;
    const trimmedBookName = typeof bookName === 'string' ? bookName.trim() : undefined;
    const target = resolveWorldInfoTarget({ bookId, bookName: trimmedBookName, cardId });
    if (!target) {
      if (createIfMissing === true && bookId === undefined && trimmedBookName) {
        const document = parseJsonText(uploadId ? consumeUploadPayload(uploadId) : jsonText ?? '') as Parameters<typeof applyNativeWorldInfo>[1];
        const baseBook = parseLorebookJson({ name: trimmedBookName, entries: {} }, trimmedBookName);
        const created = applyNativeWorldInfo(baseBook, document);
        storage.saveLorebook(created);
        syncAppResourceMetadata();
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            saved: true,
            created: true,
            bookId: created.id,
            bookName: created.name,
            revision: worldInfoRevision(JSON.stringify(nativeWorldInfo(created))),
            worldbookNames: listAvailableWorldbookNames(),
          },
        };
      }
      if (bookId === undefined && cardId === undefined) throw new Error('按名称保存世界书时须提供当前角色 ID');
      throw new Error('找不到要保存的世界书');
    }
    if (bookId === undefined && cardId === undefined) throw new Error('按名称保存世界书时须提供当前角色 ID');
    if (!revision) throw new Error('保存现有世界书时须提供 revision');
    if (worldInfoRevision(JSON.stringify(nativeWorldInfo(target.book))) !== revision) throw new Error('世界书已被其他操作修改，请重新预览');
    const document = parseJsonText(uploadId ? consumeUploadPayload(uploadId) : jsonText ?? '') as Parameters<typeof applyNativeWorldInfo>[1];
    const next = applyNativeWorldInfo(target.book, document);
    target.save(next);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        saved: true,
        bookName: target.book.name,
        revision: worldInfoRevision(JSON.stringify(nativeWorldInfo(next))),
        worldbookNames: listAvailableWorldbookNames(),
      },
    };
  },
);

registerAppAction(
  'story_app_replace_worldbook',
  {
    title: 'Replace Worldbook Entries from Sandbox Script',
    description: 'Persist worldbook entry updates triggered by JS-Slash-Runner worldbook APIs (replaceWorldbook / updateWorldbookWith / createWorldbookEntries / deleteWorldbookEntries).',
    inputSchema: {
      bookName: z.string(),
      entries: z.array(z.record(z.string(), z.unknown())).optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      allowEmpty: z.boolean().optional(),
      cardId: z.string().optional(),
      receiptOnly: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ bookName, entries, jsonText, uploadId, allowEmpty, cardId, receiptOnly }) => {
    const config = storage.getConfig();
    if (cardId !== undefined && (config.activeCardId ?? '') !== cardId) {
      return {
        isError: true,
        content: [{ type: 'text', text: '角色已切换，已取消过期的世界书写入' }],
      };
    }
    const rawEntries = uploadId
      ? parseJsonText(consumeUploadPayload(uploadId))
      : jsonText !== undefined
        ? parseJsonText(jsonText)
        : entries;
    if (
      !Array.isArray(rawEntries) ||
      rawEntries.some((item) => !item || typeof item !== 'object' || Array.isArray(item))
    ) {
      throw new Error('世界书条目数据无效：entries 必须为对象数组');
    }
    const entryRecords = rawEntries as Record<string, unknown>[];
    const previous = findBoundWorldbook(bookName)?.book.entries ?? [];
    const byUid = new Map(previous.map(e => [e.uid, e]));
    const normalizedEntries = JSON.parse(
      JSON.stringify(
        entryRecords.map((e, idx) => {
          const normalized = normalizeSandboxEntryToLorebookEntry(e, idx);
          const prior = byUid.get(normalized.uid);
          return { ...prior, ...normalized };
        }),
      ),
    ) as Lorebook['entries'];
    const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    if (
      bookName &&
      card?.embeddedLorebook &&
      (card.embeddedLorebook.name === bookName || card.embeddedLorebook.id === bookName)
    ) {
      if (normalizedEntries.length === 0 && card.embeddedLorebook.entries.length > 0 && allowEmpty !== true) {
        return {
          isError: true,
          content: [{ type: 'text', text: `refused to wipe non-empty embedded worldbook ${card.embeddedLorebook.name} without allowEmpty=true` }],
        };
      }
      const changed = !isDeepStrictEqual(card.embeddedLorebook.entries, normalizedEntries);
      if (changed) {
        card.embeddedLorebook.entries = normalizedEntries;
        storage.saveCard(card);
      }
      const constantCount = normalizedEntries.filter((e) => e.constant && e.enabled).length;
      return {
        content: [{ type: 'text', text: `${changed ? 'updated' : 'unchanged'} embedded worldbook ${card.embeddedLorebook.name}` }],
        structuredContent: receiptOnly
          ? {
              saved: true,
              changed,
              bookName: card.embeddedLorebook.name,
              embeddedCardId: card.id,
              entryCount: normalizedEntries.length,
              constantCount,
              embeddedEntries: changed
                ? normalizedEntries.map((e) => {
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
                  })
                : undefined,
            }
          : buildBootstrapPayload(),
      };
    }
    const allBooks = storage.listLorebooks();
    const matched = allBooks.find((b) => b.name === bookName || b.id === bookName);
    if (matched) {
      if (normalizedEntries.length === 0 && matched.entries.length > 0 && allowEmpty !== true) {
        return {
          isError: true,
          content: [{ type: 'text', text: `refused to wipe non-empty worldbook ${matched.name} without allowEmpty=true` }],
        };
      }
      const changed = !isDeepStrictEqual(matched.entries, normalizedEntries);
      if (changed) {
        matched.entries = normalizedEntries;
        storage.saveLorebook(matched);
      }
      const constantCount = normalizedEntries.filter((e) => e.constant && e.enabled).length;
      return {
        content: [{ type: 'text', text: `${changed ? 'updated' : 'unchanged'} worldbook ${matched.name}` }],
        structuredContent: receiptOnly
          ? {
              saved: true,
              changed,
              bookName: matched.name,
              bookId: matched.id,
              entryCount: normalizedEntries.length,
              constantCount,
            }
          : buildBootstrapPayload(),
      };
    }
    return {
      content: [{ type: 'text', text: `worldbook not found: ${bookName}` }],
      isError: true,
    };
  },
);

function listAvailableWorldbookNames(): string[] {
  const cfg = storage.getConfig();
  const card = cfg.activeCardId ? storage.getCard(cfg.activeCardId) : null;
  const names: string[] = [];
  if (card?.embeddedLorebook?.name) names.push(card.embeddedLorebook.name);
  for (const book of storage.listLorebooks()) {
    if (book.name && !names.includes(book.name)) names.push(book.name);
  }
  return names;
}

registerAppAction(
  'story_app_create_worldbook',
  {
    title: 'Create External Worldbook from Helper Script',
    description: 'Create a new standalone lorebook from TavernHelper createWorldbook / createLorebook.',
    inputSchema: {
      name: z.string(),
      entries: z.array(z.record(z.string(), z.unknown())).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name, entries }) => {
    const trimmed = name.trim();
    if (!trimmed) {
      return {
        content: [{ type: 'text', text: 'worldbook name cannot be empty' }],
        structuredContent: { ok: false, created: false, error: '世界书名称不能为空', worldbookNames: listAvailableWorldbookNames() },
      };
    }
    const existing = storage.listLorebooks().find((b) => b.name === trimmed || b.id === trimmed);
    const cfg = storage.getConfig();
    const card = cfg.activeCardId ? storage.getCard(cfg.activeCardId) : null;
    if (existing || (card?.embeddedLorebook && card.embeddedLorebook.name === trimmed)) {
      return {
        content: [{ type: 'text', text: `worldbook already exists: ${trimmed}` }],
        structuredContent: { ok: true, created: false, name: trimmed, worldbookNames: listAvailableWorldbookNames() },
      };
    }
    const book = parseLorebookJson({ name: trimmed, entries: [] }, trimmed);
    if (Array.isArray(entries) && entries.length > 0) {
      book.entries = entries.map((e, idx) => normalizeSandboxEntryToLorebookEntry(e, idx));
    }
    storage.saveLorebook(book);
    return {
      content: [{ type: 'text', text: `created worldbook ${book.name}` }],
      structuredContent: {
        ok: true,
        created: true,
        bookId: book.id,
        name: book.name,
        worldbookNames: listAvailableWorldbookNames(),
      },
    };
  },
);

registerAppAction(
  'story_app_delete_worldbook',
  {
    title: 'Delete External Worldbook from Helper Script',
    description: 'Delete a standalone lorebook from TavernHelper deleteWorldbook / deleteLorebook.',
    inputSchema: {
      name: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name }) => {
    const trimmed = name.trim();
    if (!trimmed) {
      return {
        content: [{ type: 'text', text: 'worldbook name cannot be empty' }],
        structuredContent: { ok: false, deleted: false, name: '', worldbookNames: listAvailableWorldbookNames() },
      };
    }
    const matched = storage.listLorebooks().find((b) => b.name === trimmed || b.id === trimmed);
    if (!matched) {
      return {
        content: [{ type: 'text', text: `worldbook not found: ${trimmed}` }],
        structuredContent: { ok: true, deleted: false, name: trimmed, worldbookNames: listAvailableWorldbookNames() },
      };
    }
    const deleted = storage.deleteLorebook(matched.id);
    return {
      content: [{ type: 'text', text: deleted ? `deleted worldbook ${matched.name}` : `worldbook not deleted: ${trimmed}` }],
      structuredContent: {
        ok: true,
        deleted,
        bookId: matched.id,
        name: matched.name,
        worldbookNames: listAvailableWorldbookNames(),
      },
    };
  },
);

registerAppAction(
  'story_app_rebind_char_worldbooks',
  {
    title: 'Rebind Character Worldbooks from Helper Script',
    description: 'Update active external lorebooks bound to the current character (TavernHelper rebindCharWorldbooks).',
    inputSchema: {
      primary: z.string().nullable().optional(),
      additional: z.array(z.string()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ primary, additional }) => {
    const cfg = storage.getConfig();
    const card = cfg.activeCardId ? storage.getCard(cfg.activeCardId) : null;
    const allBooks = storage.listLorebooks();
    const resolveExternalId = (name: string | null | undefined): string | null => {
      if (!name || !name.trim()) return null;
      const t = name.trim();
      const found = allBooks.find((b) => b.name === t || b.id === t);
      return found ? found.id : null;
    };

    const nextActiveIds: string[] = [];
    const pushUnique = (id: string | null) => {
      if (id && !nextActiveIds.includes(id)) nextActiveIds.push(id);
    };

    const primaryExtId = resolveExternalId(primary);
    pushUnique(primaryExtId);
    for (const addName of additional ?? []) {
      pushUnique(resolveExternalId(addName));
    }

    if (!isDeepStrictEqual(cfg.activeLorebookIds, nextActiveIds)) {
      storage.saveConfig({ activeLorebookIds: nextActiveIds });
    }

    const resolvedPrimary =
      primary === null
        ? null
        : primary && card?.embeddedLorebook?.name === primary.trim()
          ? card.embeddedLorebook.name
          : primaryExtId
            ? (allBooks.find((b) => b.id === primaryExtId)?.name ?? null)
            : (card?.embeddedLorebook?.name ?? null);
    const resolvedAdditional = nextActiveIds
      .map((id) => allBooks.find((b) => b.id === id)?.name)
      .filter((n): n is string => Boolean(n && n !== resolvedPrimary));

    return {
      content: [{ type: 'text', text: 'rebound character worldbooks' }],
      structuredContent: {
        ok: true,
        primary: resolvedPrimary,
        additional: resolvedAdditional,
        activeLorebookIds: nextActiveIds,
        worldbookNames: listAvailableWorldbookNames(),
      },
    };
  },
);

const pendingUploads = new Map<
  string,
  {
    chunks: Map<number, string>;
    chunkBytes: Map<number, number>;
    totalBytes: number;
    total: number;
    createdAt: number;
    updatedAt: number;
  }
>();

const abortedUploadIds = new Map<string, number>();
const ABORTED_UPLOAD_TTL_MS = 60_000;

let pendingUploadSweepTimer: NodeJS.Timeout | null = null;

function syncPendingUploadSweepTimer(): void {
  if (pendingUploads.size === 0 && abortedUploadIds.size === 0) {
    if (pendingUploadSweepTimer) {
      clearInterval(pendingUploadSweepTimer);
      pendingUploadSweepTimer = null;
    }
    return;
  }
  if (!pendingUploadSweepTimer) {
    pendingUploadSweepTimer = setInterval(() => {
      cleanupExpiredUploads();
    }, 60_000);
    pendingUploadSweepTimer.unref?.();
  }
}

function cleanupExpiredUploads(): void {
  const now = Date.now();
  const cutoff = now - 5 * 60_000;
  for (const [id, rec] of pendingUploads.entries()) {
    if (rec.updatedAt < cutoff) pendingUploads.delete(id);
  }
  for (const [id, expiresAt] of abortedUploadIds.entries()) {
    if (expiresAt <= now) abortedUploadIds.delete(id);
  }
  syncPendingUploadSweepTimer();
}

function consumeUploadPayload(uploadId: string): string {
  cleanupExpiredUploads();
  const rec = pendingUploads.get(uploadId);
  if (!rec) {
    throw new Error(`Upload session not found or expired: ${uploadId}`);
  }
  if (rec.chunks.size < rec.total) {
    for (let i = 0; i < rec.total; i += 1) {
      if (!rec.chunks.has(i)) {
        throw new Error(`Upload incomplete: missing chunk ${i + 1}/${rec.total}`);
      }
    }
  }
  const ordered = new Array<string>(rec.total);
  for (let i = 0; i < rec.total; i += 1) {
    const part = rec.chunks.get(i);
    if (typeof part !== 'string') {
      throw new Error(`Upload incomplete: missing chunk ${i + 1}/${rec.total}`);
    }
    ordered[i] = part;
  }
  pendingUploads.delete(uploadId);
  syncPendingUploadSweepTimer();
  return ordered.join('');
}

registerAppAction(
  'story_app_upload_chunk',
  {
    title: 'Upload Asset Chunk',
    description: 'Upload a single chunk of a large card, preset, lorebook, chat history, or regex payload.',
    inputSchema: {
      uploadId: z.string(),
      chunkIndex: z.number().int().min(0),
      totalChunks: z.number().int().min(1),
      data: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ uploadId, chunkIndex, totalChunks, data }) => {
    if (!uploadId.trim()) {
      throw new Error('Upload ID cannot be empty');
    }
    if (chunkIndex >= totalChunks) {
      throw new Error(`Invalid chunk index ${chunkIndex} for total ${totalChunks}`);
    }
    if (data.length > MAX_UPLOAD_CHUNK_CHARS) {
      throw new Error(`Upload chunk exceeds limit of ${MAX_UPLOAD_CHUNK_CHARS} characters`);
    }
    cleanupExpiredUploads();
    const abortedUntil = abortedUploadIds.get(uploadId);
    if (abortedUntil && abortedUntil > Date.now()) {
      throw new Error(`Upload session ${uploadId} was aborted due to exceeding safe byte limit`);
    }
    const existing = pendingUploads.get(uploadId);
    if (!existing && pendingUploads.size >= MAX_PENDING_UPLOADS) {
      throw new Error(`Too many active upload sessions (max ${MAX_PENDING_UPLOADS})`);
    }

    const incomingBytes = Buffer.byteLength(data, 'utf8');
    let currentGlobalBytes = 0;
    for (const r of pendingUploads.values()) currentGlobalBytes += r.totalBytes;

    const now = Date.now();
    const resetSession = !existing || existing.total !== totalChunks;
    const removedBytes = resetSession
      ? (existing?.totalBytes ?? 0)
      : (existing.chunkBytes.get(chunkIndex) ?? 0);
    const nextSessionBytes = (resetSession ? 0 : existing.totalBytes - removedBytes) + incomingBytes;
    const nextGlobalBytes = currentGlobalBytes - removedBytes + incomingBytes;
    if (nextSessionBytes > MAX_UPLOAD_TOTAL_BYTES || nextGlobalBytes > MAX_UPLOAD_GLOBAL_BYTES) {
      if (existing && existing.chunks.size < existing.total) {
        pendingUploads.delete(uploadId);
      }
      abortedUploadIds.set(uploadId, now + ABORTED_UPLOAD_TTL_MS);
      syncPendingUploadSweepTimer();
      const limitMiB = Math.round(
        (nextSessionBytes > MAX_UPLOAD_TOTAL_BYTES ? MAX_UPLOAD_TOTAL_BYTES : MAX_UPLOAD_GLOBAL_BYTES) /
          (1024 * 1024),
      );
      throw new Error(`Upload payload exceeds safe byte limit of ${limitMiB} MiB`);
    }

    let rec = existing;
    if (!rec || resetSession) {
      rec = {
        chunks: new Map<number, string>(),
        chunkBytes: new Map<number, number>(),
        totalBytes: 0,
        total: totalChunks,
        createdAt: now,
        updatedAt: now,
      };
      pendingUploads.set(uploadId, rec);
    } else {
      rec.updatedAt = now;
    }
    rec.totalBytes = nextSessionBytes;
    rec.chunkBytes.set(chunkIndex, incomingBytes);
    rec.chunks.set(chunkIndex, data);
    syncPendingUploadSweepTimer();
    return {
      content: [{ type: 'text', text: `chunk ${chunkIndex + 1}/${totalChunks}` }],
      structuredContent: { uploadId, received: rec.chunks.size, totalChunks },
    };
  },
);

registerAppAction(
  'story_app_import_card',
  {
    title: 'Import Character Card',
    description: 'Import or in-place replace a Character Card PNG or JSON character card (supports direct JSON, base64, or chunked uploadId).',
    inputSchema: {
      filename: z.string(),
      contentBase64: z.string().optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      avatarDataUrl: z.string().optional(),
      isPng: z.boolean().optional(),
      setActive: z.boolean().optional(),
      replaceCardId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, contentBase64, jsonText, uploadId, avatarDataUrl, isPng, setActive, replaceCardId }) => {
    const trimmedReplaceId = replaceCardId?.trim();
    const existingCard = trimmedReplaceId ? storage.getCard(trimmedReplaceId) : null;
    if (trimmedReplaceId && !existingCard) {
      throw new Error(`Character card not found: ${trimmedReplaceId}`);
    }

    const fallbackName = filename.replace(/\.(png|json)$/i, '');
    let card: CharacterCard;
    if (uploadId || jsonText !== undefined) {
      const resolvedJson = uploadId ? consumeUploadPayload(uploadId) : jsonText!;
      card = parseCharacterCardJson(parseJsonText(resolvedJson), {
        fallbackName,
        avatarDataUrl,
      });
    } else if (contentBase64) {
      const buf = Buffer.from(contentBase64, 'base64');
      card = isPng
        ? parseCharacterCardPng(buf, fallbackName)
        : parseCharacterCardJson(parseJsonText(buf.toString('utf8')), { fallbackName, avatarDataUrl });
    } else {
      throw new Error('Missing card payload (expected jsonText, uploadId, or contentBase64)');
    }

    if (existingCard) {
      card = mergeReplacedCharacterCard(existingCard, card);
    }

    storage.saveCard(card);
    if (existingCard) {
      const cfg = storage.getConfig();
      if (cfg.activeCardId === card.id) {
        const shared = storage.getSession(DEFAULT_SESSION_ID);
        clearAllLeases(shared);
        storage.saveSession(shared);
        syncSessionToStoryKey(cfg, getActiveStoryKey(cfg));
      }
    } else if (setActive !== false) {
      const cfg = storage.saveConfig({ activeCardId: card.id });
      syncSessionToStoryKey(cfg, getActiveStoryKey(cfg));
    }
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: existingCard ? `Updated card ${card.name}` : `Imported card ${card.name}` }],
      structuredContent: importBootstrapPayload(card),
    };
  },
);

registerAppAction(
  'story_app_import_preset',
  {
    title: 'Import Community Preset',
    description: 'Import a Character Card Chat Completion Preset JSON.',
    inputSchema: {
      filename: z.string(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      setActive: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, jsonText, uploadId, setActive }) => {
    const resolvedJson = uploadId ? consumeUploadPayload(uploadId) : jsonText;
    if (!resolvedJson) throw new Error('Missing preset payload');
    const raw = parseJsonText(resolvedJson);
    const name = filename.replace(/\.json$/i, '');
    const preset = parsePresetJson(raw, { name });
    storage.savePreset(preset);
    if (setActive !== false) {
      storage.saveConfig({ activePresetId: preset.id });
    }
    return {
      content: [{ type: 'text', text: `Imported preset ${preset.name}` }],
      structuredContent: importBootstrapPayload(preset),
    };
  },
);

registerAppAction(
  'story_app_import_regex',
  {
    title: 'Import Regex Scripts',
    description: 'Append or replace regex scripts in the global, preset, or character scope.',
    inputSchema: {
      ...regexTargetSchema,
      mode: z.enum(['append', 'replace']),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetId, revision, mode, jsonText, uploadId }) => {
    const target = resolveRegexTarget(scope, targetId, revision);
    const payload = uploadId ? consumeUploadPayload(uploadId) : jsonText;
    if (!payload) throw new Error('缺少正则 JSON 文件内容');
    const imported = parseRegexImportJson(parseJsonText(payload));
    target.save(mode === 'append' ? [...target.scripts, ...imported] : imported);
    return {
      content: [{ type: 'text', text: `已导入 ${imported.length} 条正则` }],
      structuredContent: importBootstrapPayload({ resourceOrigins: Array.from(regexResourceOrigins(imported)) }),
    };
  },
);

registerAppAction(
  'story_app_get_regex',
  {
    title: 'Read Regex Script',
    description: 'Read one stored regex script in pages at the supplied list revision.',
    inputSchema: {
      ...regexRuleSchema,
      offset: z.number().int().nonnegative(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetId, revision, index, offset }) => {
    const { scripts } = resolveRegexTarget(scope, targetId, revision);
    const rule = scripts[index];
    if (!rule) throw new Error('未找到此条正则');
    const json = JSON.stringify(rule);
    const next = Math.min(offset + 96 * 1024, json.length);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { chunk: json.slice(offset, next), next: next < json.length ? next : null },
    };
  },
);

registerAppAction(
  'story_app_edit_regex',
  {
    title: 'Edit Regex Script',
    description: 'Update editable fields on one regex script at the supplied list revision.',
    inputSchema: {
      ...regexRuleSchema,
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetId, revision, index, jsonText, uploadId }) => {
    const { scripts, save } = resolveRegexTarget(scope, targetId, revision);
    const current = scripts[index];
    if (!current) throw new Error('未找到此条正则');
    const payload = uploadId ? consumeUploadPayload(uploadId) : jsonText;
    if (!payload) throw new Error('缺少正则修改内容');
    const patch = regexEditSchema.parse(parseJsonText(payload));
    const edited = { ...current, ...patch };
    if (patch.placement && !isDeepStrictEqual(patch.placement, current.placement)) {
      if (patch.placement.length === 0) edited.strictPlacement = true;
      else delete edited.strictPlacement;
    }
    if (!isDeepStrictEqual(edited, current)) {
      const next = [...scripts];
      next[index] = edited;
      save(next);
    }
    return {
      content: [{ type: 'text', text: '正则已更新' }],
      structuredContent: importBootstrapPayload({ resourceOrigins: Array.from(regexResourceOrigins([edited])) }),
    };
  },
);

registerAppAction(
  'story_app_manage_regex',
  {
    title: 'Manage Regex Scripts',
    description: 'Clear a scope or remove, enable or disable one regex at the specified revision.',
    inputSchema: {
      ...regexTargetSchema,
      action: z.enum(['clear', 'delete', 'toggle']),
      index: z.number().int().nonnegative().optional(),
      disabled: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetId, revision, action, index, disabled }) => {
    const { scripts, save } = resolveRegexTarget(scope, targetId, revision);
    const next = action === 'clear' ? [] : [...scripts];
    if (action !== 'clear') {
      if (index === undefined || !scripts[index]) throw new Error('未找到此条正则');
      if (action === 'delete') {
        next.splice(index, 1);
      } else {
        if (disabled === undefined || isRegexSection(scripts[index])) throw new Error('无法切换此条正则');
        next[index] = { ...scripts[index], disabled };
      }
    }
    save(next);
    if (action !== 'toggle') syncAppResourceMetadata();
    return {
      content: [{ type: 'text', text: '正则列表已更新' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_import_lorebook',
  {
    title: 'Import World Info Lorebook',
    description: 'Import a Character Card World Info JSON.',
    inputSchema: {
      filename: z.string(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      activate: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, jsonText, uploadId, activate }) => {
    const resolvedJson = uploadId ? consumeUploadPayload(uploadId) : jsonText;
    if (!resolvedJson) throw new Error('Missing lorebook payload');
    const raw = parseJsonText(resolvedJson);
    const name = filename.replace(/\.json$/i, '');
    const book = parseLorebookJson(raw, name);
    storage.saveLorebook(book);
    const origins = new Set<string>();
    addCardMediaOrigins(book, undefined, origins);
    if (activate !== false) {
      const cfg = storage.getConfig();
      if (!cfg.activeLorebookIds.includes(book.id)) {
        storage.saveConfig({ activeLorebookIds: [...cfg.activeLorebookIds, book.id] });
      }
    }
    return {
      content: [{ type: 'text', text: `Imported lorebook ${book.name}` }],
      structuredContent: importBootstrapPayload({ resourceOrigins: Array.from(origins) }),
    };
  },
);

registerAppAction(
  'story_app_toggle_preset_prompt',
  {
    title: 'Toggle Preset Prompt Item',
    description: 'Enable or disable a single prompt item inside a preset.',
    inputSchema: {
      presetId: z.string(),
      identifier: z.string(),
      enabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ presetId, identifier, enabled }) => {
    const preset = storage.getPreset(presetId);
    if (!preset) throw new Error(`Preset not found: ${presetId}`);
    const idx = preset.prompts.findIndex((p) => p.identifier === identifier);
    if (idx >= 0) {
      const nextItem = { ...preset.prompts[idx], enabled };
      if (enabled) delete nextItem.unused;
      const nextPrompts = [...preset.prompts];
      nextPrompts[idx] = nextItem;
      storage.savePreset({ ...preset, prompts: nextPrompts });
    }
    return {
      content: [{ type: 'text', text: 'updated' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_get_preset_prompt',
  {
    title: 'Get Preset Prompt Full Content',
    description: 'Fetch the full content and metadata of a single prompt item inside a preset for inline editing.',
    inputSchema: {
      presetId: z.string(),
      identifier: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ presetId, identifier }) => {
    const preset = storage.getPreset(presetId);
    if (!preset) throw new Error(`Preset not found: ${presetId}`);
    const item = preset.prompts.find((p) => p.identifier === identifier);
    if (!item) throw new Error(`Prompt item not found: ${identifier}`);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { presetId, item },
    };
  },
);

registerAppAction(
  'story_app_edit_preset_prompt',
  {
    title: 'Edit Preset Prompt Content',
    description: 'Update the content or role of a single prompt item inside a preset.',
    inputSchema: {
      presetId: z.string(),
      identifier: z.string(),
      content: z.string(),
      role: z.enum(['system', 'user', 'assistant']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ presetId, identifier, content, role }) => {
    const preset = storage.getPreset(presetId);
    if (!preset) throw new Error(`Preset not found: ${presetId}`);
    const idx = preset.prompts.findIndex((p) => p.identifier === identifier);
    if (idx >= 0) {
      const current = preset.prompts[idx];
      const nextPrompts = [...preset.prompts];
      nextPrompts[idx] = {
        ...current,
        content,
        isSectionHeader: !current.marker && content.trim().length === 0,
        ...(role ? { role } : {}),
      };
      storage.savePreset({ ...preset, prompts: nextPrompts });
    }
    return {
      content: [{ type: 'text', text: 'prompt updated' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_toggle_preset_regex',
  {
    title: 'Toggle Preset Regex Script',
    description: 'Enable or disable a regex script inside a preset.',
    inputSchema: {
      presetId: z.string(),
      index: z.number().int().nonnegative(),
      disabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ presetId, index, disabled }) => {
    const preset = storage.getPreset(presetId);
    if (!preset) throw new Error(`Preset not found: ${presetId}`);
    if (index < 0 || index >= preset.regexScripts.length) {
      throw new Error(`Preset regex index out of range: ${index}`);
    }
    const nextRegexes = preset.regexScripts.map((r, i) => (i === index ? { ...r, disabled } : r));
    storage.savePreset({ ...preset, regexScripts: nextRegexes });
    return {
      content: [{ type: 'text', text: 'regex toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_toggle_preset_helper',
  {
    title: 'Toggle Preset Helper Script',
    description: 'Enable or disable a helper script inside a preset.',
    inputSchema: {
      presetId: z.string(),
      index: z.number().int().nonnegative(),
      enabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ presetId, index, enabled }) => {
    const preset = storage.getPreset(presetId);
    if (!preset) throw new Error(`Preset not found: ${presetId}`);
    if (!preset.tavernHelperScripts || index < 0 || index >= preset.tavernHelperScripts.length) {
      throw new Error(`Preset helper script index out of range: ${index}`);
    }
    const nextHelpers = preset.tavernHelperScripts.map((s, i) => (i === index ? { ...s, enabled } : s));
    storage.savePreset({ ...preset, tavernHelperScripts: nextHelpers });
    return {
      content: [{ type: 'text', text: 'preset helper script toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_import_helper_script',
  {
    title: 'Import Standalone TavernHelper Script',
    description: 'Import a standalone TavernHelper script JSON (type: script / folder / array) into global helper scripts.',
    inputSchema: {
      filename: z.string(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      mode: z.enum(['append', 'replace']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, jsonText, uploadId, mode }) => {
    const resolvedJson = uploadId ? consumeUploadPayload(uploadId) : jsonText;
    if (!resolvedJson) throw new Error('Missing helper script payload');
    const raw = parseJsonText(resolvedJson);
    const fallbackName = filename.replace(/\.json$/i, '');
    const imported = parseHelperScriptImportJson(raw, fallbackName, { preserveMissingId: true });
    const existing = mode === 'replace' ? [] : storage.getGlobalHelperScripts();
    const merged = [...existing];
    const preExistingCount = existing.length;
    const replacedIndices = new Set<number>();
    const addedIndices = new Set<number>();
    const updatedPreExisting = new Set<number>();
    const batchTs = Date.now();
    let batchSeq = 0;
    for (const script of imported) {
      const seq = batchSeq++;
      const hasExplicitId = Boolean(script.id);
      // When the imported script carries an explicit id, deduplicate strictly by id (never overwrite a differently-ID'd script by name).
      // Only scripts without an explicit id fall back to matching pre-existing entries by name.
      let idx = hasExplicitId ? merged.findIndex((cur) => cur.id && cur.id === script.id) : -1;
      if (!hasExplicitId && script.name) {
        idx = merged.findIndex(
          (cur, i) => i < preExistingCount && !replacedIndices.has(i) && cur.name === script.name,
        );
      }
      const resolvedScript: TavernHelperScript = hasExplicitId
        ? script
        : {
            ...script,
            id: (idx >= 0 && merged[idx].id) ? merged[idx].id : `global-script-${batchTs}-${seq}`,
          };
      if (idx >= 0) {
        merged[idx] = resolvedScript;
        replacedIndices.add(idx);
        if (idx < preExistingCount) updatedPreExisting.add(idx);
      } else {
        const newIdx = merged.length;
        merged.push(resolvedScript);
        addedIndices.add(newIdx);
      }
    }
    const origins = new Set<string>();
    for (const idx of [...addedIndices, ...updatedPreExisting]) {
      const sc = merged[idx];
      if (sc) {
        for (const o of getCachedHelperOrigins(sc)) origins.add(o);
      }
    }
    const effectiveCount = addedIndices.size + updatedPreExisting.size;
    storage.saveGlobalHelperScripts(merged);
    return {
      content: [{ type: 'text', text: `Imported ${effectiveCount} global helper script(s)` }],
      structuredContent: {
        ...importBootstrapPayload({ resourceOrigins: Array.from(origins) }),
        importedCount: effectiveCount,
        addedCount: addedIndices.size,
        updatedCount: updatedPreExisting.size,
      },
    };
  },
);

function resolveGlobalHelperScriptIndex(
  scripts: TavernHelperScript[],
  id: string | undefined,
  index: number | undefined,
): number {
  if (id !== undefined) {
    const directIdx = scripts.findIndex((s) => s.id === id);
    if (directIdx >= 0) return directIdx;
    const config = storage.getConfig();
    const activePreset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
    const activeCard = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    const globalWithIds = withHelperScriptIds([
      ...scripts,
      ...(activePreset?.tavernHelperScripts ?? []),
      ...(activeCard?.tavernHelperScripts ?? []),
    ]).slice(0, scripts.length);
    if (index !== undefined && index >= 0 && index < scripts.length) {
      if (globalWithIds[index]?.id === id || (!scripts[index].id && /^script-\d+(?:#\d+)?$/.test(id))) {
        return index;
      }
    }
    const synthIdx = globalWithIds.findIndex((s) => s.id === id);
    if (synthIdx >= 0) return synthIdx;
    throw new Error(`Global helper script not found: ${id}`);
  }
  if (index !== undefined) {
    if (index < 0 || index >= scripts.length) {
      throw new Error(`Global helper script index out of range: ${index}`);
    }
    return index;
  }
  throw new Error('Missing global helper script id or index');
}

registerAppAction(
  'story_app_toggle_global_helper',
  {
    title: 'Toggle Global Helper Script',
    description: 'Enable or disable a global TavernHelper script.',
    inputSchema: {
      index: z.number().int().nonnegative().optional(),
      id: z.string().optional(),
      enabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ index, id, enabled }) => {
    const scripts = storage.getGlobalHelperScripts();
    const targetIdx = resolveGlobalHelperScriptIndex(scripts, id, index);
    const next = scripts.map((s, i) => (i === targetIdx ? { ...s, enabled } : s));
    storage.saveGlobalHelperScripts(next);
    syncAppResourceMetadata();
    return {
      content: [{ type: 'text', text: 'global helper script toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_delete_global_helper',
  {
    title: 'Delete Global Helper Script',
    description: 'Delete a global TavernHelper script by id or index.',
    inputSchema: {
      index: z.number().int().nonnegative().optional(),
      id: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ index, id }) => {
    const scripts = storage.getGlobalHelperScripts();
    const targetIdx = resolveGlobalHelperScriptIndex(scripts, id, index);
    const next = scripts.filter((_, i) => i !== targetIdx);
    storage.saveGlobalHelperScripts(next);
    syncAppResourceMetadata();
    return {
      content: [{ type: 'text', text: 'global helper script deleted' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

function findPresetByNameOrInUse(name: string): Preset | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (trimmed.length === 0) return null;
  const config = storage.getConfig();
  if (trimmed === 'in_use') {
    return config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  }
  const presets = storage.listPresets();
  return presets.find((p) => p.name === trimmed) ?? presets.find((p) => p.id === trimmed) ?? null;
}

registerAppAction(
  'story_app_get_preset_full',
  {
    title: 'Get Full Preset in TavernHelper Format',
    description: 'Fetch full preset prompts, settings, and regexes in TavernHelper Preset format.',
    inputSchema: {
      name: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name }) => {
    const trimmed = name.trim();
    const preset = findPresetByNameOrInUse(trimmed);
    if (!preset) {
      return {
        content: [{ type: 'text', text: 'not found' }],
        structuredContent: { found: false, name: trimmed, preset: null },
      };
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        found: true,
        presetId: preset.id,
        name: preset.name,
        preset: toTavernPreset(preset, { includeHelperScriptContents: true }),
      },
    };
  },
);

registerAppAction(
  'story_app_replace_preset',
  {
    title: 'Replace Preset from TavernHelper Script',
    description: 'Persist updates to a preset made by TavernHelper preset APIs (replacePreset / updatePresetWith / savePreset).',
    inputSchema: {
      name: z.string(),
      preset: z.record(z.string(), z.unknown()).optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      createIfMissing: z.boolean().optional(),
      receiptOnly: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name, preset: rawPresetInput, jsonText, uploadId, createIfMissing, receiptOnly }) => {
    const rawPayload = uploadId
      ? parseJsonText(consumeUploadPayload(uploadId))
      : jsonText !== undefined
        ? parseJsonText(jsonText)
        : rawPresetInput;
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      throw new Error('Missing or invalid preset payload (expected JSON object)');
    }
    const rawPreset = rawPayload as Record<string, unknown>;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) {
      throw new Error('Preset name cannot be empty');
    }
    const existing = findPresetByNameOrInUse(trimmed);
    if (!existing) {
      if (trimmed === 'in_use') {
        throw new Error('No active preset is currently in use');
      }
      if (!createIfMissing) {
        throw new Error(`Preset not found: ${trimmed}`);
      }
    }
    const cfg = storage.getConfig();
    const active = cfg.activePresetId ? storage.getPreset(cfg.activePresetId) : null;
    const allPresets = storage.listPresets();
    const collected: TavernHelperScript[] = [];
    if (existing) {
      if (existing.tavernHelperScripts?.length) {
        collected.push(...existing.tavernHelperScripts);
      }
      for (const p of allPresets) {
        if (p.id === existing.id || (active && p.id === active.id)) continue;
        if (p.tavernHelperScripts?.length) {
          collected.push(...p.tavernHelperScripts);
        }
      }
      if (active && active.id !== existing.id && active.tavernHelperScripts?.length) {
        collected.push(...active.tavernHelperScripts);
      }
    } else {
      if (active?.tavernHelperScripts?.length) {
        collected.push(...active.tavernHelperScripts);
      }
      for (const p of allPresets) {
        if (active && p.id === active.id) continue;
        if (p.tavernHelperScripts?.length) {
          collected.push(...p.tavernHelperScripts);
        }
      }
    }
    const fallbackHelperScripts = collected.length > 0 ? collected : undefined;
    const targetName = existing?.name ?? trimmed;
    const parsedNext = fromTavernPreset(rawPreset, existing ?? undefined, {
      id: existing?.id,
      name: targetName,
      fallbackHelperScripts,
    });
    const next = withRegexScripts(parsedNext, parsedNext.regexScripts);
    const normalizeForCompare = (p: Preset) => {
      const cloned = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
      if (Array.isArray(cloned.resourceOrigins) && cloned.resourceOrigins.length === 0) {
        delete cloned.resourceOrigins;
      }
      if (Array.isArray(cloned.tavernHelperScripts) && cloned.tavernHelperScripts.length === 0) {
        delete cloned.tavernHelperScripts;
      }
      return cloned;
    };
    const changed = !existing || !isDeepStrictEqual(normalizeForCompare(existing), normalizeForCompare(next));
    if (changed) {
      storage.savePreset(next);
      syncAppResourceMetadata();
    }
    const presetNames = storage.listPresets().map((p) => p.name);
    if (receiptOnly) {
      return {
        content: [{ type: 'text', text: changed ? 'preset saved' : 'preset unchanged' }],
        structuredContent: { ok: true, changed, presetId: next.id, name: next.name, presetNames },
      };
    }
    const canonical = toTavernPreset(next);
    return {
      content: [{ type: 'text', text: changed ? 'preset saved' : 'preset unchanged' }],
      structuredContent: { ...buildBootstrapPayload(), preset: canonical, presetNames },
    };
  },
);

registerAppAction(
  'story_app_load_preset_by_name',
  {
    title: 'Load Preset by Name',
    description: 'Switch the active preset by preset name (TavernHelper loadPreset).',
    inputSchema: {
      name: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name }) => {
    const trimmed = name.trim();
    const presetNames = storage.listPresets().map((p) => p.name);
    const preset = findPresetByNameOrInUse(trimmed);
    if (!preset) {
      return {
        content: [{ type: 'text', text: 'not found' }],
        structuredContent: { ok: false, found: false, name: trimmed, presetNames },
      };
    }
    storage.saveConfig({ activePresetId: preset.id });
    return {
      content: [{ type: 'text', text: `loaded preset ${preset.name}` }],
      structuredContent: { ...buildBootstrapPayload(), presetNames },
    };
  },
);

registerAppAction(
  'story_app_delete_preset_by_name',
  {
    title: 'Delete Preset by Name',
    description: 'Delete a preset by name (TavernHelper deletePreset).',
    inputSchema: {
      name: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name }) => {
    const currentNames = () => storage.listPresets().map((p) => p.name);
    const trimmed = name.trim();
    if (!trimmed || trimmed === 'in_use') {
      return {
        content: [{ type: 'text', text: 'cannot delete in_use' }],
        structuredContent: { ok: false, deleted: false, presetNames: currentNames() },
      };
    }
    const preset = findPresetByNameOrInUse(trimmed);
    if (!preset) {
      return {
        content: [{ type: 'text', text: 'not found' }],
        structuredContent: { ok: false, deleted: false, presetNames: currentNames() },
      };
    }
    const deleted = storage.deletePreset(preset.id);
    const config = storage.getConfig();
    if (deleted && config.activePresetId === preset.id) {
      storage.saveConfig({ activePresetId: null });
    }
    if (deleted) {
      syncAppResourceMetadata();
    }
    return {
      content: [{ type: 'text', text: deleted ? 'deleted' : 'not deleted' }],
      structuredContent: { ok: deleted, deleted, presetId: preset.id, presetNames: currentNames() },
    };
  },
);

registerAppAction(
  'story_app_rename_preset',
  {
    title: 'Rename Preset',
    description: 'Rename a preset by name (TavernHelper renamePreset).',
    inputSchema: {
      name: z.string(),
      newName: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name, newName }) => {
    const currentNames = () => storage.listPresets().map((p) => p.name);
    const trimmed = name.trim();
    const trimmedNew = newName.trim();
    if (!trimmed || trimmed === 'in_use' || !trimmedNew || trimmedNew === 'in_use') {
      return {
        content: [{ type: 'text', text: 'invalid preset rename' }],
        structuredContent: { ok: false, presetNames: currentNames() },
      };
    }
    const preset = findPresetByNameOrInUse(trimmed);
    if (!preset) {
      return {
        content: [{ type: 'text', text: 'not found' }],
        structuredContent: { ok: false, presetNames: currentNames() },
      };
    }
    const conflict = storage.listPresets().find((p) => p.id !== preset.id && p.name === trimmedNew);
    if (conflict) {
      return {
        content: [{ type: 'text', text: `preset already exists: ${trimmedNew}` }],
        structuredContent: { ok: false, presetNames: currentNames() },
      };
    }
    storage.savePreset({ ...preset, name: trimmedNew });
    return {
      content: [{ type: 'text', text: 'renamed' }],
      structuredContent: { ok: true, presetId: preset.id, name: trimmedNew, presetNames: currentNames() },
    };
  },
);

registerAppAction(
  'story_app_get_regexes',
  {
    title: 'Get Tavern Regexes by Scope',
    description: 'Fetch global, preset, or character regex scripts in TavernHelper TavernRegex format.',
    inputSchema: {
      scope: z.enum(['global', 'preset', 'character']),
      targetName: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetName }) => {
    if (scope === 'global') {
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { found: true, scope, regexes: storage.getGlobalRegexScripts().map((r, i) => toTavernRegex(r, i)) },
      };
    }
    if (scope === 'preset') {
      const preset = findPresetByNameOrInUse(targetName ?? 'in_use');
      if (!preset) {
        return { content: [{ type: 'text', text: 'not found' }], structuredContent: { found: false, scope, regexes: [] } };
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { found: true, scope, name: preset.name, regexes: (preset.regexScripts ?? []).map((r, i) => toTavernRegex(r, i)) },
      };
    }
    const config = storage.getConfig();
    const card =
      !targetName || targetName === 'current'
        ? (config.activeCardId ? storage.getCard(config.activeCardId) : null)
        : storage.listCards().find((c) => c.name === targetName || c.avatar === targetName || `${c.name}.png` === targetName) ?? null;
    if (!card) {
      return { content: [{ type: 'text', text: 'not found' }], structuredContent: { found: false, scope, regexes: [] } };
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { found: true, scope, name: card.name, regexes: (card.regexScripts ?? []).map((r, i) => toTavernRegex(r, i)) },
    };
  },
);

registerAppAction(
  'story_app_replace_regexes',
  {
    title: 'Replace Tavern Regexes from Helper Script',
    description: 'Persist updates to global, preset, or character regex scripts from TavernHelper replaceTavernRegexes.',
    inputSchema: {
      scope: z.enum(['global', 'preset', 'character']),
      targetName: z.string().optional(),
      regexes: z.array(z.record(z.string(), z.unknown())).optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      receiptOnly: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, targetName, regexes, jsonText, uploadId, receiptOnly }) => {
    const rawList = uploadId
      ? parseJsonText(consumeUploadPayload(uploadId))
      : jsonText !== undefined
        ? parseJsonText(jsonText)
        : regexes;
    if (!Array.isArray(rawList)) {
      throw new Error('Missing or invalid regexes payload (expected JSON array)');
    }
    const norm = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    const convertWithFallback = (existing: RegexScript[]) => convertTavernRegexList(rawList, existing);

    let changed = false;
    let normalizedOut: ReturnType<typeof toTavernRegex>[] = [];
    if (scope === 'global') {
      const existing = storage.getGlobalRegexScripts();
      const next = convertWithFallback(existing);
      changed = !isDeepStrictEqual(norm(existing), norm(next));
      if (changed) {
        storage.saveGlobalRegexScripts(next);
        syncAppResourceMetadata();
      }
      normalizedOut = next.map((r, i) => toTavernRegex(r, i));
    } else if (scope === 'preset') {
      const preset = findPresetByNameOrInUse(targetName ?? 'in_use');
      if (!preset) throw new Error(`Preset not found: ${targetName ?? 'in_use'}`);
      const existing = preset.regexScripts ?? [];
      const next = convertWithFallback(existing);
      changed = !isDeepStrictEqual(norm(existing), norm(next));
      if (changed) {
        storage.savePreset(withRegexScripts(preset, next));
        syncAppResourceMetadata();
      }
      normalizedOut = next.map((r, i) => toTavernRegex(r, i));
    } else {
      const config = storage.getConfig();
      const card =
        !targetName || targetName === 'current'
          ? (config.activeCardId ? storage.getCard(config.activeCardId) : null)
          : storage.listCards().find((c) => c.name === targetName || c.avatar === targetName || `${c.name}.png` === targetName) ?? null;
      if (!card) throw new Error(`Character not found: ${targetName ?? 'current'}`);
      const existing = card.regexScripts ?? [];
      const next = convertWithFallback(existing);
      changed = !isDeepStrictEqual(norm(existing), norm(next));
      if (changed) {
        storage.saveCard(withRegexScripts(card, next));
        syncAppResourceMetadata();
      }
      normalizedOut = next.map((r, i) => toTavernRegex(r, i));
    }

    if (receiptOnly) {
      return {
        content: [{ type: 'text', text: changed ? 'regexes saved' : 'regexes unchanged' }],
        structuredContent: { ok: true, changed, scope, count: normalizedOut.length, regexes: normalizedOut },
      };
    }
    return {
      content: [{ type: 'text', text: changed ? 'regexes saved' : 'regexes unchanged' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_toggle_card_regex',
  {
    title: 'Toggle Character Card Regex Script',
    description: 'Enable or disable a regex script inside a character card.',
    inputSchema: {
      cardId: z.string(),
      index: z.number().int().nonnegative(),
      disabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, index, disabled }) => {
    const card = storage.getCard(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);
    if (!card.regexScripts || index < 0 || index >= card.regexScripts.length) {
      throw new Error(`Card regex index out of range: ${index}`);
    }
    const nextRegexes = card.regexScripts.map((r, i) => (i === index ? { ...r, disabled } : r));
    storage.saveCard({ ...card, regexScripts: nextRegexes });
    return {
      content: [{ type: 'text', text: 'card regex toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_toggle_card_helper',
  {
    title: 'Toggle Character Card Helper Script',
    description: 'Enable or disable a helper script inside a character card.',
    inputSchema: {
      cardId: z.string(),
      index: z.number().int().nonnegative(),
      enabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, index, enabled }) => {
    const card = storage.getCard(cardId);
    if (!card) throw new Error(`Card not found: ${cardId}`);
    if (!card.tavernHelperScripts || index < 0 || index >= card.tavernHelperScripts.length) {
      throw new Error(`Card helper script index out of range: ${index}`);
    }
    const nextHelpers = card.tavernHelperScripts.map((s, i) => (i === index ? { ...s, enabled } : s));
    storage.saveCard({ ...card, tavernHelperScripts: nextHelpers });
    return {
      content: [{ type: 'text', text: 'card helper script toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_update_config',
  {
    title: 'Update Tavern Config',
    description: 'Update active card, preset, lorebooks, user persona, or injection settings.',
    inputSchema: {
      enabled: z.boolean().optional(),
      allowExternalApiProxy: z.boolean().optional(),
      allowHostDomHelperMount: z.boolean().optional(),
      updateChannel: z.enum(['stable', 'beta']).optional(),
      autoCheckUpdates: z.boolean().optional(),
      userName: z.string().optional(),
      userPersona: z.string().optional(),
      activeCardId: z.string().nullable().optional(),
      activePresetId: z.string().nullable().optional(),
      activeLorebookIds: z.array(z.string()).optional(),
      cooldownTurns: z.number().optional(),
      postHistoryRefreshInterval: z.number().optional(),
      enablePostHistoryInjection: z.boolean().optional(),
      statelessPerTurn: z.boolean().optional(),
      directorMode: z.boolean().optional(),
      directorSubagentType: z.enum(['self', 'story-writer', 'story-writer-enhanced']).optional(),
      writerCommitMode: z.enum(['mcp_tool', 'plain_text_stop_hook']).optional(),
      writerModel: z.enum(['flash', 'flash_lite', 'pro', 'inherit']).optional(),
      writerLeaseMaxTurns: z.number().int().min(0).max(200).optional(),
      writerLeaseMaxContextTokens: z.number().int().min(0).max(1_000_000).optional(),
      plannerLeaseMaxTurns: z.number().int().min(0).max(200).optional(),
      plannerLeaseMaxContextTokens: z.number().int().min(0).max(1_000_000).optional(),
      enhancedSubagentAcknowledged: z.boolean().optional(),
      uiScale: z.number().min(80).max(130).optional(),
      proseFontSize: z.number().min(12).max(22).optional(),
      proseLineHeight: z.number().min(1.4).max(2.2).optional(),
      maxReadingWidth: z.number().min(0).max(1400).optional(),
      enableRegexBeautify: z.boolean().optional(),
      unknownTagMode: z.enum(['fold', 'keep', 'hide']).optional(),
      authorsNote: z.string().optional(),
      authorsNoteEnabled: z.boolean().optional(),
      visibleFloorLimit: z.number().int().min(2).max(200).optional(),
      memoryPlugin: z
        .object({
          enabled: z.boolean().optional(),
          recentFullFloors: z.number().int().min(1).max(200).optional(),
          summaryLengthHint: z.number().int().min(50).max(800).optional(),
          customPrompt: z.string().optional(),
          summaryDisplayMode: z.enum(['fold', 'hide']).optional(),
        })
        .optional(),
      sensitiveWordFilter: z
        .object({
          enabled: z.boolean().optional(),
          useBuiltInWords: z.boolean().optional(),
          customWordsText: z.string().max(200_000).optional(),
          excludeWordsText: z.string().max(100_000).optional(),
          injectHint: z.boolean().optional(),
        })
        .optional(),
      promptPadding: z
        .object({
          enabled: z.boolean().optional(),
          mode: z.enum(['random', 'fixed']).optional(),
          fixedEntryId: z.string().max(120).optional(),
          useBuiltInPool: z.boolean().optional(),
          customCorpusText: z.string().max(500_000).optional(),
          customIgnoreInstruction: z.string().max(2_000).optional(),
        })
        .optional(),
      rewriteEngine: z
        .object({
          enabled: z.boolean().optional(),
          activePreset: z.string().max(200).optional(),
          applyOnCommit: z.boolean().optional(),
          applyOnDisplay: z.boolean().optional(),
          skipUserMessages: z.boolean().optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (patch) => {
    const prev = storage.getConfig();
    const mergedPatch: Partial<TavernConfig> = { ...patch } as Partial<TavernConfig>;
    if (patch.memoryPlugin) {
      mergedPatch.memoryPlugin = resolveMemoryPluginConfig({
        ...prev.memoryPlugin,
        ...patch.memoryPlugin,
      });
    }
    if (patch.sensitiveWordFilter) {
      mergedPatch.sensitiveWordFilter = resolveSensitiveWordFilterConfig({
        ...prev.sensitiveWordFilter,
        ...patch.sensitiveWordFilter,
      });
    }
    if (patch.promptPadding) {
      mergedPatch.promptPadding = resolvePromptPaddingConfig({
        ...prev.promptPadding,
        ...patch.promptPadding,
      });
    }
    if (patch.rewriteEngine) {
      mergedPatch.rewriteEngine = {
        enabled: prev.rewriteEngine?.enabled ?? false,
        applyOnCommit: prev.rewriteEngine?.applyOnCommit ?? true,
        applyOnDisplay: prev.rewriteEngine?.applyOnDisplay ?? false,
        skipUserMessages: prev.rewriteEngine?.skipUserMessages ?? true,
        ...prev.rewriteEngine,
        ...patch.rewriteEngine,
      };
    }
    if (patch.writerModel !== undefined) {
      mergedPatch.writerModel = resolveDirectorWriterModel(patch.writerModel);
    }
    const next = storage.saveConfig(mergedPatch);
    if ((patch.enabled === false && prev.enabled) ||
        (patch.directorMode !== undefined && patch.directorMode !== prev.directorMode)) {
      const session = storage.getSession(DEFAULT_SESSION_ID);
      clearTurnHandoff(session);
      storage.saveSession(session);
    }
    if (patch.directorMode === false) {
      const shared = storage.getSession(DEFAULT_SESSION_ID);
      clearPlotHandoff(shared);
      clearAllLeases(shared);
      storage.saveSession(shared);
    }
    // When switching active card, restore active chat slot's statData or card [initvar]
    if (patch.activeCardId !== undefined && patch.activeCardId !== prev.activeCardId) {
      if (patch.activeCardId) {
        syncSessionToStoryKey(next, getActiveStoryKey(next));
      } else {
        const session = storage.getSession(DEFAULT_SESSION_ID);
        session.statData = {};
        session.state = createDefaultState();
        session.latestOptions = [];
        session.storyContextEpoch = (session.storyContextEpoch ?? 0) + 1;
        clearTurnHandoff(session);
        storage.saveSession(session);
      }
    }
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: 'config updated' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

// --- In-plugin update actions (Phase 1 checks + Phase 2 install handoff) ---

function readUpdateLock(dataDir: string): UpdateLockRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'update.lock'), 'utf8')) as Record<string, unknown>;
    const pid = Number(raw?.pid);
    const startedAt = Number(raw?.startedAt);
    const nonce = typeof raw?.nonce === 'string' ? raw.nonce : '';
    if (!Number.isInteger(pid) || pid <= 0 || !nonce || !Number.isFinite(startedAt)) return null;
    return { pid, nonce, startedAt };
  } catch {
    return null;
  }
}

const UPDATE_IN_FLIGHT_STATUSES = new Set(['preparing', 'downloading', 'verifying', 'installing']);

/**
 * The worker we launched never took the lock over (unreadable plan, import failure, unsupported
 * Node): fail the attempt and drop our own lock instead of leaving it pending for the whole
 * server lifetime.
 */
function settleAbandonedUpdateAttempt(lock: UpdateLockRecord): void {
  const statePath = path.join(storage.rootDir, 'update-state.json');
  try {
    const raw = fs.existsSync(statePath)
      ? (JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>)
      : null;
    if (raw && typeof raw.status === 'string' && UPDATE_IN_FLIGHT_STATUSES.has(raw.status)) {
      writePrivateJsonAtomic(statePath, {
        status: 'failed',
        ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
        ...(typeof raw.attemptId === 'string' ? { attemptId: raw.attemptId } : {}),
        error: '更新进程未能启动（锁未被接管）',
        at: Date.now(),
      });
    }
  } catch {
    // ignore state settle failure
  }
  try {
    const current = readUpdateLock(storage.rootDir);
    if (current?.nonce === lock.nonce) fs.unlinkSync(path.join(storage.rootDir, 'update.lock'));
  } catch {
    // ignore lock cleanup failure
  }
}

async function collectUpdateActivity(): Promise<{ busy: boolean; items: ActivityItem[] }> {
  const items: ActivityItem[] = [];
  const push = (item: ActivityItem) => {
    if (!items.some((existing) => existing.id === item.id)) items.push(item);
  };
  try {
    const disk = await probeActivity(storage.rootDir, Date.now());
    for (const item of disk.items) push(item);
  } catch {
    // fail-open: disk probe failures never block the update flow
  }
  try {
    for (const item of getInProcessActivityItems()) push(item);
  } catch {
    // ignore in-process counter failures
  }
  return { busy: items.some((item) => item.level === 'block'), items };
}

registerAppAction(
  'story_app_check_update',
  {
    title: 'Check for Plugin Updates',
    description: 'Check GitHub Releases for a newer TavernInAGY build (cached unless force).',
    inputSchema: { force: z.boolean().optional() },
    _meta: APP_ONLY_META,
  },
  async ({ force }, { signal }) => {
    const snapshot = await updateStore.autoCheck({
      currentVersion: RUNTIME_VERSION,
      channel: currentUpdateChannel(),
      force: force === true,
      autoEnabled: storage.getConfig().autoCheckUpdates !== false,
      signal,
    });
    return {
      content: [{ type: 'text', text: snapshot.status }],
      structuredContent: snapshot as unknown as Record<string, unknown>,
    };
  },
);

registerAppAction(
  'story_app_dismiss_update',
  {
    title: 'Dismiss Update Notice',
    description: 'Hide the update banner for one version until a newer release appears.',
    inputSchema: { version: z.string().max(64) },
    _meta: APP_ONLY_META,
  },
  ({ version }) => ({
    content: [],
    structuredContent: updateStore.dismiss(version, RUNTIME_VERSION, currentUpdateChannel()) as unknown as Record<
      string,
      unknown
    >,
  }),
);

registerAppAction(
  'story_app_check_activity',
  {
    title: 'Check In-Flight Update Blockers',
    description: 'List background jobs and pending story work that would block installing a downloaded update.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    try {
      const activity = await collectUpdateActivity();
      return {
        content: [{ type: 'text', text: activity.busy ? 'busy' : 'idle' }],
        structuredContent: { busy: activity.busy, items: activity.items },
      };
    } catch {
      return { content: [{ type: 'text', text: 'idle' }], structuredContent: { busy: false, items: [] } };
    }
  },
);

registerAppAction(
  'story_app_install_update',
  {
    title: 'Download or Install Plugin Update',
    description: 'Start the background update worker for a confirmed release (downloads only while tasks are in flight).',
    inputSchema: {
      version: z.string().max(64),
      intent: z.enum(['update', 'install']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ version, intent }) => {
    const actionIntent: 'update' | 'install' = intent === 'install' ? 'install' : 'update';
    let activity: { busy: boolean; items: ActivityItem[] } = { busy: false, items: [] };
    try {
      activity = await collectUpdateActivity();
    } catch {
      // fail-open: an unreadable disk probe must not block the update button
    }
    if (activity.busy && actionIntent === 'install') {
      return {
        content: [{ type: 'text', text: 'busy' }],
        structuredContent: { status: 'busy', version, items: activity.items },
      };
    }
    const mode: 'download' | 'install' = activity.busy ? 'download' : 'install';
    let snapshot = updateStore.snapshot(RUNTIME_VERSION, currentUpdateChannel());
    try {
      snapshot = await updateStore.autoCheck({
        currentVersion: RUNTIME_VERSION,
        channel: currentUpdateChannel(),
        force: true,
        autoEnabled: storage.getConfig().autoCheckUpdates !== false,
      });
    } catch {
      // fall back to the cached snapshot; the version check below rejects stale data
    }
    const requestedVersion = typeof version === 'string' ? version.trim() : '';
    if (snapshot.status !== 'available' || snapshot.version !== requestedVersion || !snapshot.canInstall) {
      await clearReadyState(storage.rootDir);
      return {
        content: [{ type: 'text', text: 'version-changed' }],
        structuredContent: { status: 'version-changed', updateInfo: snapshot },
      };
    }
    const asset = readCachedUpdateAsset(storage.rootDir, snapshot.channel, snapshot.version);
    if (!asset) {
      await clearReadyState(storage.rootDir);
      return {
        content: [{ type: 'text', text: 'version-changed' }],
        structuredContent: { status: 'version-changed', updateInfo: snapshot },
      };
    }
    const attemptId = randomUUID();
    const warnItems = activity.items.filter((item) => item.level === 'warn');
    try {
      const paths = await getMaintenancePaths();
      const started = await startUpdate({
        dataDir: storage.rootDir,
        home: paths.home,
        version: snapshot.version,
        asset: {
          name: asset.name,
          url: asset.url,
          ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
          ...(asset.checksumUrl ? { checksumUrl: asset.checksumUrl } : {}),
        },
        mode,
        attemptId,
        pluginRoot: resolvePluginRoot(__dirname),
        confirmedVersion: requestedVersion,
        selfLockGraceMs: SELF_LOCK_GRACE_MS,
        recoverBeforeStage: true,
        execPath: process.execPath,
      });
      if (started.status === 'version-changed') {
        await clearReadyState(storage.rootDir);
        return {
          content: [{ type: 'text', text: 'version-changed' }],
          structuredContent: { status: 'version-changed', updateInfo: snapshot },
        };
      }
      return {
        content: [{ type: 'text', text: 'preparing' }],
        structuredContent: {
          status: 'preparing',
          version: started.version || snapshot.version,
          attemptId: started.attemptId || attemptId,
          ...(warnItems.length > 0 ? { items: warnItems } : {}),
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('更新正在进行')) {
        const busyItems = [...activity.items];
        if (isUpdateLockLongRunning(readUpdateLock(storage.rootDir))) {
          busyItems.push({
            id: 'process:update-worker-long',
            level: 'warn',
            label: '已有更新进程运行超过 15 分钟；若确认它已卡死，可结束 update-worker 进程后重试',
            source: 'process',
          });
        }
        return {
          content: [{ type: 'text', text: 'busy' }],
          structuredContent: { status: 'busy', version: snapshot.version, items: busyItems },
        };
      }
      const safeMessage = message.slice(0, 240);
      if (!isUpdateWorkerRunning(readUpdateLock(storage.rootDir))) {
        try {
          writePrivateJsonAtomic(path.join(storage.rootDir, 'update-state.json'), {
            status: 'failed',
            version: snapshot.version,
            attemptId,
            error: safeMessage,
            at: Date.now(),
          });
        } catch {
          // ignore state write failure
        }
      }
      return {
        isError: true,
        content: [{ type: 'text', text: `更新启动失败：${safeMessage}` }],
        structuredContent: { status: 'failed', version: snapshot.version, attemptId, error: safeMessage },
      };
    }
  },
);

registerAppAction(
  'story_app_update_status',
  {
    title: 'Get Plugin Update Status',
    description: 'Return background update worker progress and recover an interrupted install when no worker is running.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    try {
      const lock = readUpdateLock(storage.rootDir);
      if (lock && isAbandonedSelfLock(lock)) {
        settleAbandonedUpdateAttempt(lock);
      } else if (!isUpdateWorkerRunning(lock)) {
        await recoverInterruptedInstall();
      }
    } catch {
      // fail-open: recovery is best-effort
    }
    let result: UpdateStatusPayload;
    try {
      result = await updateStatus(storage.rootDir, { currentVersion: RUNTIME_VERSION, now: Date.now() });
    } catch {
      result = { status: 'idle' };
    }
    return {
      content: [{ type: 'text', text: result.status }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

registerAppAction(
  'story_app_preview_sensitive_filter',
  {
    title: 'Preview Sensitive Word Bopomofo Filter',
    description: 'Preview how text is converted to Taiwan Bopomofo using the current or draft filter config.',
    inputSchema: {
      text: z.string().max(20_000),
      config: z
        .object({
          enabled: z.boolean().optional(),
          useBuiltInWords: z.boolean().optional(),
          customWordsText: z.string().max(200_000).optional(),
          excludeWordsText: z.string().max(100_000).optional(),
          injectHint: z.boolean().optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ text, config: draftConfig }) => {
    const current = resolveSensitiveWordFilterConfig(storage.getConfig().sensitiveWordFilter);
    const effective = resolveSensitiveWordFilterConfig({
      ...current,
      ...draftConfig,
    });
    const result = filterSensitiveWordsToBopomofo(text, effective, { forceEnable: true });
    return {
      content: [{ type: 'text', text: result.text }],
      structuredContent: {
        filteredText: result.text,
        hitCount: result.hitCount,
        matchedWords: result.matchedWords,
        activeWordCount: result.activeWordCount,
        builtInCount: getHeavySubsystems().bopomofoFilter.BUILTIN_SENSITIVE_WORDS.length,
      },
    };
  },
);

registerAppAction(
  'story_app_preview_prompt_padding',
  {
    title: 'Preview Random Prompt Prefix Padding',
    description: 'Randomly draws one entry from the active calibration corpus pool and returns the wrapped block.',
    inputSchema: {
      config: z
        .object({
          enabled: z.boolean().optional(),
          mode: z.enum(['random', 'fixed']).optional(),
          fixedEntryId: z.string().max(120).optional(),
          useBuiltInPool: z.boolean().optional(),
          customCorpusText: z.string().max(500_000).optional(),
          customIgnoreInstruction: z.string().max(2_000).optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ config: draftConfig }) => {
    const current = resolvePromptPaddingConfig(storage.getConfig().promptPadding);
    const effective = resolvePromptPaddingConfig({
      ...current,
      ...draftConfig,
    });
    const res = buildPromptPaddingBlock(effective, { forceEnable: true });
    return {
      content: [{ type: 'text', text: res.block }],
      structuredContent: {
        block: res.block,
        title: res.entry?.title ?? '',
        charLength: res.entry?.content.length ?? 0,
        poolSize: res.poolSize,
        builtInCount: res.builtInCount,
      },
    };
  },
);

registerAppAction(
  'story_app_user_personas',
  {
    title: 'Manage Player Personas',
    inputSchema: {
      revision: z.string().optional(),
      change: z.discriminatedUnion('type', [
        z.object({ type: z.literal('create'), name: z.string(), description: z.string() }),
        z.object({ type: z.literal('edit'), id: z.string(), name: z.string(), description: z.string() }),
        z.object({ type: z.literal('activate'), id: z.string() }),
        z.object({ type: z.literal('delete'), id: z.string() }),
      ]).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ change, revision }) => {
    const current = storage.getConfig();
    const next = change ? storage.saveConfig(changeUserPersona(current, change, revision)) : current;
    const library = readUserPersonas(next);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ...library, revision: personaRevision(library), legacyUserName: next.legacyUserName,
      },
    };
  },
);

registerAppAction(
  'story_app_select_greeting',
  {
    title: 'Select Opening Greeting (Alternate Greetings)',
    description: 'Switch the active opening greeting index (0 = first_mes, 1..N = alternate_greetings) for the current card/slot.',
    inputSchema: {
      index: z.number().int().min(0),
    },
    _meta: APP_ONLY_META,
  },
  async ({ index }) => {
    const config = storage.getConfig();
    if (!config.activeCardId) {
      return {
        content: [{ type: 'text', text: 'no active card' }],
        structuredContent: buildBootstrapPayload(),
      };
    }
    const card = storage.getCard(config.activeCardId);
    const total = card ? 1 + (card.alternateGreetings?.length ?? 0) : 1;
    const clamped = Math.max(0, Math.min(total - 1, index));
    const storyKey = getActiveStoryKey(config);
    const nextConfig = storage.saveConfig({
      activeGreetingIndices: {
        ...(config.activeGreetingIndices ?? {}),
        [storyKey]: clamped,
      },
    });
    // When no turns have been committed yet, re-initialize MVU stat_data with this opening's embedded <update> patch
    if (storyLog.readTurns(storyKey).length === 0) {
      syncSessionToStoryKey(nextConfig, storyKey);
    }
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: `selected greeting ${clamped + 1}/${total}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_edit_greeting',
  {
    title: 'Edit Active Opening Greeting Content',
    description: 'Edit the text of the currently selected opening greeting (firstMessage or alternateGreeting) on the active card.',
    inputSchema: {
      index: z.number().int().min(0),
      content: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ index, content }) => {
    const config = storage.getConfig();
    if (!config.activeCardId) {
      throw new Error('No active character card');
    }
    const card = storage.getCard(config.activeCardId);
    if (!card) {
      throw new Error(`Card not found: ${config.activeCardId}`);
    }
    if (index === 0) {
      card.firstMessage = content;
    } else {
      const alts = [...(card.alternateGreetings ?? [])];
      if (index - 1 >= 0 && index - 1 < alts.length) {
        alts[index - 1] = content;
        card.alternateGreetings = alts;
      }
    }
    storage.saveCard(card);
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: `edited greeting #${index}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_new_chat_slot',
  {
    title: 'Start New Playthrough Chat Slot',
    description:
      'Create a brand-new playthrough chat log for the active card without deleting previous playthroughs, and reset MVU stat_data from [initvar].',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const config = storage.getConfig();
    if (!config.activeCardId) {
      return {
        content: [{ type: 'text', text: 'no active card' }],
        structuredContent: buildBootstrapPayload(),
      };
    }
    const { slotId, storyKey } = storyLog.createSlot(config.activeCardId);
    const next = storage.saveConfig({
      activeChatSlots: {
        ...(config.activeChatSlots ?? {}),
        [config.activeCardId]: slotId,
      },
    });
    syncSessionToStoryKey(next, storyKey);
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: `created new playthrough slot ${slotId}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_import_chat_history',
  {
    title: 'Import SillyTavern Chat History',
    description:
      'Import a SillyTavern .jsonl chat export into the active character card (reuses current empty slot or creates a new playthrough slot so existing chats are never overwritten).',
    inputSchema: {
      filename: z.string(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      cardId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ filename, jsonText, uploadId, cardId }) => {
    const config = storage.getConfig();
    const targetCardId = cardId || config.activeCardId;
    if (!targetCardId) {
      throw new Error('No active character card. Please select or import a character card first.');
    }
    const card = storage.getCard(targetCardId);
    if (!card) {
      throw new Error(`Card not found: ${targetCardId}`);
    }
    const rawText = uploadId
      ? consumeUploadPayload(uploadId)
      : jsonText !== undefined
        ? assertJsonTextByteLimit(jsonText)
        : undefined;
    if (!rawText) {
      throw new Error('Missing chat history payload (expected jsonText or uploadId).');
    }

    const greetings = [card.firstMessage, ...(card.alternateGreetings ?? [])];
    const parsed = parseSillyTavernChatJsonl(rawText, { greetings, fallbackUserName: config.userName || 'User' });

    const currentSlotId = config.activeChatSlots?.[targetCardId] || 'default';
    const currentStoryKey = resolveStoryKey(targetCardId, currentSlotId);
    const currentCount = storyLog.countTurns(currentStoryKey);

    let slotId = currentSlotId;
    let storyKey = currentStoryKey;
    if (currentCount > 0) {
      const created = storyLog.createSlot(targetCardId);
      slotId = created.slotId;
      storyKey = created.storyKey;
    }

    storyLog.replaceTurns(storyKey, parsed.turns.map(turn => ({
      ...turn, userName: turn.userName || parsed.userName || config.userName || 'User',
    })));
    // Reset old TableDB snapshots on this replaced slot so unrelated snapshots never contaminate imported history
    storage.deleteStoryTableDatabase(storyKey);

    const nextPatch: Partial<TavernConfig> = {
      activeCardId: targetCardId,
      activeChatSlots: {
        ...(config.activeChatSlots ?? {}),
        [targetCardId]: slotId,
      },
    };
    if (parsed.greetingIndex !== undefined) {
      nextPatch.activeGreetingIndices = {
        ...(config.activeGreetingIndices ?? {}),
        [storyKey]: parsed.greetingIndex,
      };
    }

    const nextConfig = storage.saveConfig(nextPatch);
    syncSessionToStoryKey(nextConfig, storyKey);
    if (parsed.chatVariables && Object.keys(parsed.chatVariables).length > 0) {
      const session = storage.getSession(DEFAULT_SESSION_ID);
      const buckets = session.scopedVariables ?? {};
      const chatByStoryKey = { ...(buckets.chatByStoryKey ?? {}) };
      chatByStoryKey[storyKey] = { ...(chatByStoryKey[storyKey] ?? {}), ...parsed.chatVariables };
      session.scopedVariables = { ...buckets, chatByStoryKey };
      storage.saveSession(session);
    }

    const summaryBits = [
      `Imported ${parsed.turns.length} turns from ${filename}`,
      parsed.greetingIndex !== undefined ? `greeting #${parsed.greetingIndex}` : null,
      parsed.statDataTurnCount > 0 ? `${parsed.statDataTurnCount} MVU snapshots` : null,
    ].filter(Boolean);

    return {
      content: [{ type: 'text', text: summaryBits.join(' · ') }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_switch_chat_slot',
  {
    title: 'Switch Playthrough Chat Slot',
    description: 'Switch the active character card to an existing saved playthrough chat slot.',
    inputSchema: {
      slotId: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ slotId }) => {
    const config = storage.getConfig();
    if (!config.activeCardId) {
      return {
        content: [{ type: 'text', text: 'no active card' }],
        structuredContent: buildBootstrapPayload(),
      };
    }
    const target = slotId || 'default';
    // Reject unknown slot ids instead of persisting them: a stale id in `activeChatSlots` would
    // point every later read at a file that does not exist.
    const knownSlots = storyLog.listSlots(
      config.activeCardId,
      config.activeChatSlots?.[config.activeCardId] || 'default',
    );
    if (!knownSlots.some((s) => s.slotId === target)) {
      return {
        content: [{ type: 'text', text: `slot not found: ${target}` }],
        structuredContent: buildBootstrapPayload(),
      };
    }
    if (target === (config.activeChatSlots?.[config.activeCardId] || 'default')) {
      return { content: [{ type: 'text', text: 'slot already active' }], structuredContent: buildBootstrapPayload() };
    }
    const next = storage.saveConfig({
      activeChatSlots: {
        ...(config.activeChatSlots ?? {}),
        [config.activeCardId]: target,
      },
    });
    syncSessionToStoryKey(next, getActiveStoryKey(next));
    await ensureEjsReadyForActiveOpening();
    return {
      content: [{ type: 'text', text: `switched to slot ${target}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_delete_chat_slot',
  {
    title: 'Delete Playthrough Chat Slot',
    description: 'Permanently delete a specific playthrough chat slot for the active card.',
    inputSchema: {
      slotId: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ slotId }) => {
    const config = storage.getConfig();
    if (!config.activeCardId) {
      return {
        content: [{ type: 'text', text: 'no active card' }],
        structuredContent: buildBootstrapPayload(),
      };
    }
    const storyKey = resolveStoryKey(config.activeCardId, slotId);
    storyLog.deleteSlot(storyKey);
    storage.deleteChatAnalysisLorebook(storyKey);
    storage.deleteStoryAnalyzerState(storyKey);
    storage.deleteStoryDirectorState(storyKey);
    storage.deleteStoryTableDatabase(storyKey);
    const sessionForCleanup = storage.getSession(DEFAULT_SESSION_ID);
    if (sessionForCleanup.scopedVariables) {
      let cleaned = false;
      if (sessionForCleanup.scopedVariables.chatByStoryKey && storyKey in sessionForCleanup.scopedVariables.chatByStoryKey) {
        delete sessionForCleanup.scopedVariables.chatByStoryKey[storyKey];
        cleaned = true;
      }
      if (sessionForCleanup.scopedVariables.scriptByStoryKey && storyKey in sessionForCleanup.scopedVariables.scriptByStoryKey) {
        delete sessionForCleanup.scopedVariables.scriptByStoryKey[storyKey];
        cleaned = true;
      }
      if (cleaned) storage.saveSession(sessionForCleanup);
    }
    const currentSlot = config.activeChatSlots?.[config.activeCardId] || 'default';
    let next = config;
    if (currentSlot === slotId) {
      next = storage.saveConfig({
        activeChatSlots: {
          ...(config.activeChatSlots ?? {}),
          [config.activeCardId]: 'default',
        },
      });
    }
    if (currentSlot === slotId) syncSessionToStoryKey(next, getActiveStoryKey(next));
    return {
      content: [{ type: 'text', text: `deleted slot ${slotId}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_set_chat_variables',
  {
    title: 'Save Playthrough Chat Variables',
    description: 'Replace the active chat metadata variables if the previous value still matches.',
    inputSchema: {
      cardId: z.string(), chatSlot: z.string(), previous: z.record(z.unknown()), variables: z.record(z.unknown()),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, chatSlot, previous, variables }) => {
    const config = storage.getConfig();
    if (cardId !== config.activeCardId || chatSlot !== (config.activeChatSlots?.[cardId] || 'default')) {
      throw new Error('聊天存档已切换');
    }
    const key = getActiveStoryKey(config);
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const current = session.scopedVariables?.chatByStoryKey?.[key] ?? {};
    if (!isDeepStrictEqual(current, variables)) {
      if (!isDeepStrictEqual(current, previous)) throw new Error('聊天变量已变更，请刷新后重试');
      session.scopedVariables ??= {};
      session.scopedVariables.chatByStoryKey ??= {};
      session.scopedVariables.chatByStoryKey[key] = variables;
      storage.saveSession(session);
    }
    return { content: [], structuredContent: { saved: true } };
  },
);

registerAppAction(
  'story_app_set_stat_data',
  {
    title: 'Update MVU stat_data from Side-Pane Shim',
    description: 'Persist stat_data changes triggered by a card frontend or TavernHelper shim.',
    inputSchema: {
      statData: z.record(z.unknown()),
      expected: z.object({
        cardId: z.string(), chatSlot: z.string(), turnId: z.string().nullable(), greetingIndex: z.number().int().min(0),
      }).optional(),
      messageVariables: z.boolean().optional(),
      receiptOnly: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ statData, expected, messageVariables, receiptOnly }) => {
    if (messageVariables && !expected) {
      return { isError: true, content: [{ type: 'text', text: 'Message writes require the active card, slot and turn.' }] };
    }
    if (expected) {
      const config = storage.getConfig();
      const cardId = config.activeCardId || 'default';
      const chatSlot = config.activeChatSlots?.[cardId] || 'default';
      const storyKey = getActiveStoryKey(config);
      const card = config.activeCardId ? storage.getCard(config.activeCardId) : undefined;
      const greetingIndex = Math.max(0, Math.min(card?.alternateGreetings?.length ?? 0, config.activeGreetingIndices?.[storyKey] ?? 0));
      if (cardId !== expected.cardId || chatSlot !== expected.chatSlot || greetingIndex !== expected.greetingIndex ||
          !storyLog.checkLatestSnapshot(storyKey, expected.turnId, messageVariables ? statData : undefined)) {
        return { isError: true, content: [{ type: 'text', text: '楼层或存档已切换，已取消过期的变量写入' }] };
      }
    }
    const session = storage.getSession(DEFAULT_SESSION_ID);
    if (!isDeepStrictEqual(session.statData ?? {}, statData)) {
      session.statData = statData;
      storage.saveSession(session);
    }
    return {
      content: [{ type: 'text', text: 'stat_data saved' }],
      structuredContent: receiptOnly ? { statData: readableMvuData(statData) } : buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_get_earlier_turns',
  {
    title: 'Read Earlier Story Floors',
    description: 'Page backwards from a saved turn in the active chat without sending MVU snapshots.',
    inputSchema: { cardId: z.string(), chatSlot: z.string(), beforeTurnId: z.string(), floorCount: z.number().int().min(1).max(200) },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, chatSlot, beforeTurnId, floorCount }) => {
    const config = storage.getConfig();
    if (config.activeCardId !== cardId || (config.activeChatSlots?.[cardId] || 'default') !== chatSlot) {
      throw new Error('聊天存档已切换');
    }
    const history = storyLog.readTurns(getActiveStoryKey(config));
    const end = history.findIndex(turn => turn.turnId === beforeTurnId);
    if (end < 0) throw new Error('历史楼层已变更，请刷新后重试');
    const page = splitTurnsByRecentFloors(history.slice(0, end), floorCount);
    return { content: [], structuredContent: {
      turns: page.fullEntries.map(({ turn: { statData, mvuCommands, ...text } }) => text),
      earlierFloorCount: countStoryFloors(page.summarizedTurns),
    } };
  },
);

registerAppAction(
  'story_app_get_turn_stat_data',
  {
    title: 'Read Floor MVU Snapshot',
    description: 'Read a saved MVU snapshot by turnId, or preload a batch of floor snapshots by turnIds.',
    inputSchema: {
      cardId: z.string(), chatSlot: z.string(),
      turnId: z.string().optional(), turnIds: z.array(z.string()).min(1).max(16).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, chatSlot, turnId, turnIds }) => {
    if ((turnId === undefined) === (turnIds === undefined)) {
      return { isError: true, content: [{ type: 'text', text: 'Supply either turnId or turnIds.' }] };
    }
    const config = storage.getConfig();
    const activeId = config.activeCardId || 'default';
    const slot = config.activeChatSlots?.[activeId] || 'default';
    const byId = cardId === activeId && chatSlot === slot
      ? storyLog.readSnapshots(getActiveStoryKey(config), turnIds ?? [turnId!])
      : undefined;
    if (turnIds) {
      const snapshots: Record<string, Record<string, unknown> | null> = Object.create(null);
      let bytes = 0;
      for (const id of turnIds) {
        const raw = byId?.get(id);
        const snapshot = raw == null ? null : readableMvuData(raw);
        const size = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
        // Always return one snapshot, even if it exceeds the usual batch size.
        if (bytes && bytes + size > 256 * 1024) break;
        snapshots[id] = snapshot;
        bytes += size;
      }
      return { content: [], structuredContent: { snapshots } };
    }
    const statData = byId?.get(turnId!);
    return {
      content: [],
      structuredContent: statData === undefined ? { found: false } : { found: true, statData: readableMvuData(statData) },
    };
  },
);

registerAppAction(
  'story_app_set_scoped_vars',
  {
    title: 'Update Isolated Scoped Variables from Side-Pane Shim',
    description:
      'Persist non-message TavernHelper variable scopes (chat/script/character/preset/global) cleanly separate from MVU stat_data.',
    inputSchema: {
      scope: z.enum(['chat', 'character', 'preset', 'global', 'script']),
      scriptId: z.string().optional(),
      cardId: z.string().optional(),
      chatSlot: z.string().optional(),
      presetId: z.string().optional(),
      data: z.record(z.unknown()),
    },
    _meta: APP_ONLY_META,
  },
  async ({ scope, scriptId, cardId: targetCardId, chatSlot: targetChatSlot, presetId: targetPresetId, data }) => {
    // Defence in depth: the side-pane drops oversized payloads before calling, but any other
    // caller could still hand us something that would bloat sessions/default.json.
    let serializedChars = 0;
    try {
      serializedChars = JSON.stringify(data ?? {}).length;
    } catch {
      return {
        content: [{ type: 'text', text: `scoped_vars(${scope}) rejected: payload is not serializable` }],
        isError: true,
      };
    }
    if (serializedChars > MAX_SCOPED_VARS_JSON_CHARS) {
      return {
        content: [
          {
            type: 'text',
            text: `scoped_vars(${scope}) rejected: ${serializedChars} chars exceeds limit ${MAX_SCOPED_VARS_JSON_CHARS}`,
          },
        ],
        isError: true,
      };
    }
    const config = storage.getConfig();
    const cardId = targetCardId?.trim() || config.activeCardId || 'default';
    const slotId = targetChatSlot?.trim() || config.activeChatSlots?.[cardId] || 'default';
    const presetId = targetPresetId?.trim() || config.activePresetId || 'default';
    const storyKey = resolveStoryKey(cardId, slotId);
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const buckets = (session.scopedVariables ??= {});
    if (scope === 'chat') {
      (buckets.chatByStoryKey ??= {})[storyKey] = data;
    } else if (scope === 'character') {
      (buckets.characterByCardId ??= {})[cardId] = data;
    } else if (scope === 'preset') {
      (buckets.presetById ??= {})[presetId] = data;
    } else if (scope === 'global') {
      buckets.global = data;
    } else if (scope === 'script') {
      const key = (scriptId && scriptId.trim()) || '__default__';
      const byStory = (buckets.scriptByStoryKey ??= {});
      (byStory[storyKey] ??= {})[key] = data;
    }
    storage.saveSession(session);
    return {
      content: [{ type: 'text', text: `scoped_vars(${scope}) saved` }],
    };
  },
);

registerAppAction(
  'story_app_edit_turn',
  {
    title: 'Edit Story Turn Narrative',
    description: 'Edit a committed turn narrative and/or its user message in the local JSONL story log.',
    inputSchema: {
      turnId: z.string(),
      narrative: z.string().optional(),
      userMessage: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ turnId, narrative, userMessage }) => {
    const config = storage.getConfig();
    const storyKey = getActiveStoryKey(config);
    if (narrative === undefined && userMessage === undefined) {
      throw new Error('narrative 与 userMessage 至少需要提供一个');
    }
    if (narrative !== undefined) {
      storyLog.editTurn(storyKey, turnId, narrative);
    }
    if (userMessage !== undefined) {
      storyLog.editTurnUserMessage(storyKey, turnId, userMessage);
    }
    return {
      content: [{ type: 'text', text: 'turn edited' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_append_turn',
  {
    title: 'Append Assistant Floor',
    description: 'Append an assistant floor from script-supplied text without a model round-trip (TavernHelper.createChatMessages).',
    inputSchema: {
      narrative: z.string(),
      userMessage: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ narrative, userMessage }) => {
    const config = storage.getConfig();
    const storyKey = getActiveStoryKey(config);
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const text = storyTurnText(narrative);
    const turn = storyLog.appendTurn(storyKey, {
      narrative: text.narrative,
      userName: config.userName || 'User',
      ...(text.displayNarrative !== undefined ? { displayNarrative: text.displayNarrative } : {}),
      ...(text.memorySummary ? { memorySummary: text.memorySummary } : {}),
      ...(userMessage?.trim() ? { userMessage: userMessage.trim() } : {}),
      statData: session.statData,
    });
    session.turnCount = storyLog.readTurns(storyKey).length;
    // The leased writer never saw this floor and the delta carries no floors, so its cached story
    // is stale: retire it; the next turn starts a fresh writer whose bundle resumes the log.
    if (session.writerLease) session.writerLease = undefined;
    storage.saveSession(session);
    return {
      content: [{ type: 'text', text: `appended turn #${turn.index}` }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_edit_turn_summary',
  {
    title: 'Edit Story Turn Memory Summary',
    description: 'Edit or backfill the concise memorySummary for a specific turn in the JSONL story log.',
    inputSchema: {
      turnId: z.string(),
      memorySummary: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ turnId, memorySummary }) => {
    const config = storage.getConfig();
    const storyKey = getActiveStoryKey(config);
    storyLog.editTurnSummary(storyKey, turnId, memorySummary);
    // Editing a floor the leased writer already served is caught by the served-floors hash at the
    // next PreInvocation; a floor beyond it was never in the writer's context at all, so retire it.
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const edited = storyLog.readTurns(storyKey).find((t) => t.turnId === turnId);
    if (session.writerLease && edited && edited.index > (session.writerLease.servedFloor ?? 0)) {
      session.writerLease = undefined;
      storage.saveSession(session);
    }
    return {
      content: [{ type: 'text', text: 'turn memory summary updated' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

function syncAfterHistoryChange(
  config: TavernConfig, storyKey: string,
  beforeRollback: ReturnType<typeof storyLog.readTurns>, remainingAfterRollback: ReturnType<typeof storyLog.readTurns>,
) {
  // Only dropped floors shift the director schedule. Switching candidates preserves floor numbers.
  const survivingIds = new Set(remainingAfterRollback.map((t) => t.turnId));
  const deletedOldIndexes = beforeRollback.filter((t) => t.index > remainingAfterRollback.length && !survivingIds.has(t.turnId)).map((t) => t.index);
  const directorStateBeforeRollback = storage.getStoryDirectorState(storyKey);
  if (directorStateBeforeRollback && deletedOldIndexes.length > 0) {
    storage.saveStoryDirectorState(
      storyKey,
      shiftDirectorStateOnRollback(directorStateBeforeRollback, deletedOldIndexes, remainingAfterRollback.length),
    );
  }
  const activeCardForRollback = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  syncAnalyzerOnHistoryMutation(storage, activeCardForRollback, storyKey, remainingAfterRollback);
  syncTableDbAfterRollback(storage, storyKey, remainingAfterRollback, activeCardForRollback);

  // Restore MVU stat_data (including alternate greeting index), live state, and latestOptions atomically
  syncSessionToStoryKey(config, storyKey);
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  clearTurnHandoff(shared);
  shared.directorTurnState = 'idle';
  shared.stagedSidePaneInput = undefined;
  shared.stagedSidePaneInputAt = undefined;
  shared.pendingDirectorInput = undefined;
  shared.pendingDirectorInputAt = undefined;
  shared.stagedScriptPrompts = undefined;
  shared.stagedScriptPromptsAt = undefined;
  shared.pendingDirectorScriptPrompts = undefined;
  shared.pendingAnalyzerQueue = undefined;
  shared.activeAnalyzerJob = undefined;
  shared.analyzerDispatchCount = 0;
  storage.saveSession(shared);
}

registerAppAction(
  'story_app_swipe_reply',
  {
    title: 'Select or regenerate the latest reply',
    inputSchema: {
      cardId: z.string(), chatSlot: z.string(), turnId: z.string().nullable(),
      direction: z.enum(['left', 'right', 'restore']), restoreId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  ({ cardId, chatSlot, turnId, direction, restoreId }) => {
    const config = storage.getConfig();
    if (!cardId || config.activeCardId !== cardId || (config.activeChatSlots?.[cardId] || 'default') !== chatSlot ||
        getHeavySubsystems().imDispatcher.isDirectorBusy(storage)) {
      throw new Error('当前存档已切换或正在生成，请稍后刷新');
    }
    const storyKey = getActiveStoryKey(config);
    const before = storyLog.readTurns(storyKey);
    const swipe = storyLog.swipeReply(storyKey, turnId, direction, restoreId);
    if (swipe.changed) syncAfterHistoryChange(config, storyKey, before, storyLog.readTurns(storyKey));
    return { content: [], structuredContent: { ...buildBootstrapPayload(), swipe } };
  },
);

registerAppAction(
  'story_app_rollback_turn',
  {
    title: 'Rollback or Delete Story Turn (with MVU stat_data restore)',
    description:
      'Roll back JSONL story log to a specific turn and automatically restore MVU stat_data to that exact floor.',
    inputSchema: {
      turnId: z.string(),
      inclusive: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ turnId, inclusive }) => {
    const config = storage.getConfig();
    const storyKey = getActiveStoryKey(config);
    const beforeRollback = storyLog.readTurns(storyKey);
    storyLog.rollbackToTurn(storyKey, turnId, inclusive);
    const remainingAfterRollback = storyLog.readTurns(storyKey);
    syncAfterHistoryChange(config, storyKey, beforeRollback, remainingAfterRollback);

    return {
      content: [{ type: 'text', text: 'story and stat_data rolled back' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_prepare_fork',
  {
    title: 'Prepare Branched Session Fork',
    description: 'Stage the current edited/rolled-back JSONL story log and MVU stat_data so the next new conversation resumes seamlessly.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const config = storage.getConfig();
    const cardId = config.activeCardId || 'default';
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const turns = storyLog.readTurns(getActiveStoryKey(config));
    storage.setPendingFork({
      cardId,
      turns,
      state: { ...session.state },
      statData: session.statData ?? {},
      createdAt: new Date().toISOString(),
    });
    return {
      content: [{ type: 'text', text: 'pending fork staged' }],
      structuredContent: {
        ...buildBootstrapPayload(),
        forkReady: true,
        turnCount: turns.length,
      },
    };
  },
);

registerAppAction(
  'story_app_toggle_card_lore_entry',
  {
    title: 'Toggle Embedded Card Lorebook Entry',
    description: 'Enable or disable a single entry inside a character card embedded lorebook.',
    inputSchema: {
      cardId: z.string(),
      uid: z.string().optional(),
      entryKey: z.string().optional(),
      enabled: z.boolean(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, uid, entryKey, enabled }) => {
    const card = storage.getCard(cardId);
    if (!card || !card.embeddedLorebook) throw new Error(`Embedded lorebook not found for card: ${cardId}`);
    if (entryKey === undefined && uid === undefined) throw new Error('请提供条目键或 UID');
    const book = card.embeddedLorebook;
    if (entryKey !== undefined && card.id !== cardId) throw new Error('找不到角色卡');
    const entry = entryKey === undefined
      ? book.entries.find(e => e.uid === uid)
      : book.entries[embeddedWorldInfoIndex(book, entryKey)];
    if (entry) {
      entry.enabled = enabled;
      storage.saveCard(card);
    }
    return {
      content: [{ type: 'text', text: 'embedded lore entry toggled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_stage_director_input',
  {
    title: 'Stage Real User Input for Director Mode',
    description:
      'Stages the real user turn text and any pre-generation helper-script prompt injections locally so the side-pane reader can send only a minimal floor-trigger signal to the main director chat.',
    inputSchema: {
      text: z.string().optional(),
      submissionId: z.string().uuid().optional(),
      paneId: z.string().optional(),
      companionId: z.string().optional(),
      promptsOnly: z.boolean().optional(),
      source: z.enum(['ui', 'im']).optional(),
      imTarget: z.object({
        provider: z.enum(['telegram', 'feishu', 'discord', 'matrix']),
        chatId: z.string(),
        receiveIdType: z.enum(['chat_id', 'open_id']).optional(),
        replyToMessageId: z.string().optional(),
      }).optional(),
      injectedPrompts: z.array(z.object({
        id: z.string(),
        content: z.string(),
        position: z.string().optional(),
        depth: z.number().optional(),
        role: z.enum(['system', 'user', 'assistant']).optional(),
        should_scan: z.boolean().optional(),
      })).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ text, submissionId, paneId, companionId, promptsOnly, source, imTarget, injectedPrompts }) => {
    const trimmed = (text ?? '').trim();
    const now = Date.now();
    const session = storage.getSession(DEFAULT_SESSION_ID);
    // Stage ONLY into stagedSidePaneInput (never pendingDirectorInput directly) so unbound / failed sends
    // can never hijack unrelated sessions or subagents; PreInvocation promotes it only after verifying rpModeActive.
    if (!promptsOnly) {
      session.stagedSidePaneInput = trimmed || undefined;
      session.stagedSidePaneInputAt = trimmed ? now : undefined;
      session.stagedSubmissionId = trimmed ? submissionId : undefined;
      session.stagedPaneId = trimmed ? paneId?.trim() || undefined : undefined;
      session.stagedCompanionId = trimmed ? companionId?.trim() || undefined : undefined;
      session.lastTurnSource = source ?? 'ui';
      session.lastTurnImTarget = source === 'im' ? imTarget : undefined;
    }
    const cleanedPrompts = (injectedPrompts ?? []).filter((p) => p && typeof p.content === 'string' && p.content.trim().length > 0);
    session.stagedScriptPrompts = cleanedPrompts.length > 0 ? cleanedPrompts : undefined;
    session.stagedScriptPromptsAt = cleanedPrompts.length > 0 ? now : undefined;
    storage.saveSession(session);
    // The side pane only holds the latest 200 turns, so it cannot number the next floor on its own.
    // Count the whole log here so its trigger signal matches the index the next commit will get.
    const nextTurnIndex = promptsOnly ? undefined : storyLog.readTurns(getActiveStoryKey(storage.getConfig())).length + 1;
    // IM process output (relay / sidebar path): post the quiet "正在构思…" placeholder for this floor.
    if (!promptsOnly && source === 'im' && imTarget) {
      void emitImProcessStage(storage, 'started', { target: imTarget, ...(nextTurnIndex ? { floor: nextTurnIndex } : {}) }).catch(
        () => undefined,
      );
    }
    return {
      content: [{ type: 'text', text: 'staged' }],
      structuredContent: {
        ok: true,
        promptCount: cleanedPrompts.length,
        ...(nextTurnIndex !== undefined ? { nextTurnIndex } : {}),
      },
    };
  },
);

registerAppAction(
  'story_app_cancel_submission',
  {
    title: 'Cancel precisely one sidebar submission',
    inputSchema: { submissionId: z.string().uuid() },
    _meta: APP_ONLY_META,
  },
  async ({ submissionId }) => {
    const session = storage.getSession(DEFAULT_SESSION_ID);
    const activeMatches = submissionId === session.activeSubmissionId;
    const stagedMatches = submissionId === session.stagedSubmissionId;
    // An old pane or a delayed click must not invalidate a newer/other turn.
    const canceled = (activeMatches && (!session.stagedSubmissionId || stagedMatches)) ||
      (stagedMatches && (!session.activeSubmissionId || activeMatches));
    if (canceled) {
      clearTurnHandoff(session);
      storage.saveSession(session);
    }
    return {
      content: [{ type: 'text', text: canceled ? 'submission canceled' : 'submission no longer active' }],
      structuredContent: { canceled },
    };
  },
);

registerAppAction(
  'story_app_delete_asset',
  {
    title: 'Delete Tavern Asset',
    description: 'Delete a card, preset, or lorebook by id.',
    inputSchema: {
      kind: z.enum(['card', 'preset', 'lorebook']),
      id: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ kind, id }) => {
    const prevCardId = storage.getConfig().activeCardId;
    if (kind === 'card') {
      storage.deleteCard(id);
      if (prevCardId === id) {
        const session = storage.getSession(DEFAULT_SESSION_ID);
        session.statData = {};
        session.state = createDefaultState();
        session.latestOptions = [];
        session.storyContextEpoch = (session.storyContextEpoch ?? 0) + 1;
        clearTurnHandoff(session);
        storage.saveSession(session);
      }
    }
    if (kind === 'preset') storage.deletePreset(id);
    if (kind === 'lorebook') storage.deleteLorebook(id);
    syncAppResourceMetadata();
    return {
      content: [{ type: 'text', text: 'deleted' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_update_im_bridge',
  {
    title: 'Update External IM Bridge Config & Secrets',
    description:
      'Persist external IM two-way bridge settings (Telegram/Feishu/Discord/Matrix) in config.json and isolate tokens/secrets in im-secrets.json.',
    inputSchema: {
      imBridge: z.object({
        enabled: z.boolean().optional(),
        provider: z.enum(['telegram', 'feishu', 'discord', 'matrix']).optional(),
        inboundMode: z.enum(['auto', 'sidecar', 'relay', 'outbound_only']).optional(),
        inboundEnabled: z.boolean().optional(),
        outboundEnabled: z.boolean().optional(),
        onlyReplyToImTurns: z.boolean().optional(),
        processOutput: z.boolean().optional(),
        outputFormat: z.object({
          mode: z.enum(['clean', 'raw', 'summary']).optional(),
          includeThinking: z.boolean().optional(),
          includeHeader: z.boolean().optional(),
          includeStats: z.boolean().optional(),
          statsDetail: z.enum(['mvu', 'basic']).optional(),
          includeOptions: z.boolean().optional(),
          includeSummary: z.boolean().optional(),
          stripHtmlWidgets: z.boolean().optional(),
          stripCustomTags: z.boolean().optional(),
          maxChunkChars: z.number().int().min(500).max(4096).optional(),
        }).optional(),
        telegram: z.object({
          apiBaseUrl: z.string().optional(),
          defaultChatId: z.string().optional(),
          allowedChatIds: z.array(z.string()).optional(),
          pollTimeoutSec: z.number().int().min(5).max(50).optional(),
        }).optional(),
        feishu: z.object({
          domain: z.enum(['feishu', 'lark']).optional(),
          appId: z.string().optional(),
          defaultChatId: z.string().optional(),
          defaultReceiveIdType: z.enum(['chat_id', 'open_id']).optional(),
          allowedChatIds: z.array(z.string()).optional(),
        }).optional(),
        discord: z.object({
          apiBaseUrl: z.string().optional(),
          gatewayUrl: z.string().optional(),
          defaultChannelId: z.string().optional(),
          allowedChannelIds: z.array(z.string()).optional(),
          allowedUserIds: z.array(z.string()).optional(),
          displayStyle: z.enum(['prose', 'embed', 'plain']).optional(),
          useEmbeds: z.boolean().optional(),
          quoteDialogue: z.boolean().optional(),
          spoilerThinking: z.boolean().optional(),
          attachAvatar: z.boolean().optional(),
          enableButtons: z.boolean().optional(),
          enableTypingFeedback: z.boolean().optional(),
          embedColor: z.number().int().min(0).max(0xffffff).optional(),
        }).optional(),
        matrix: z.object({
          homeserverUrl: z.string().optional(),
          botUserId: z.string().optional(),
          defaultRoomId: z.string().optional(),
          allowedRoomIds: z.array(z.string()).optional(),
          allowedSenderIds: z.array(z.string()).optional(),
          syncTimeoutMs: z.number().int().min(5000).max(50000).optional(),
        }).optional(),
      }).optional(),
      telegramBotToken: z.string().optional(),
      clearTelegramBotToken: z.boolean().optional(),
      feishuAppSecret: z.string().optional(),
      clearFeishuAppSecret: z.boolean().optional(),
      discordBotToken: z.string().optional(),
      clearDiscordBotToken: z.boolean().optional(),
      matrixAccessToken: z.string().optional(),
      clearMatrixAccessToken: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({
    imBridge,
    telegramBotToken,
    clearTelegramBotToken,
    feishuAppSecret,
    clearFeishuAppSecret,
    discordBotToken,
    clearDiscordBotToken,
    matrixAccessToken,
    clearMatrixAccessToken,
  }) => {
    if (imBridge) {
      const current = resolveImBridgeConfig(storage.getConfig().imBridge);
      const merged: ImBridgeConfig = resolveImBridgeConfig({
        ...current,
        ...imBridge,
        outputFormat: { ...current.outputFormat, ...(imBridge.outputFormat ?? {}) },
        telegram: { ...current.telegram, ...(imBridge.telegram ?? {}) },
        feishu: { ...current.feishu, ...(imBridge.feishu ?? {}) },
        discord: { ...current.discord, ...(imBridge.discord ?? {}) },
        matrix: { ...current.matrix, ...(imBridge.matrix ?? {}) },
      });
      storage.saveConfig({ imBridge: merged });
    }
    if (clearTelegramBotToken) {
      storage.saveImSecrets({ telegramBotToken: '' });
    } else if (telegramBotToken !== undefined && telegramBotToken.trim().length > 0) {
      storage.saveImSecrets({ telegramBotToken: telegramBotToken.trim() });
    }
    if (clearFeishuAppSecret) {
      storage.saveImSecrets({ feishuAppSecret: '' });
    } else if (feishuAppSecret !== undefined && feishuAppSecret.trim().length > 0) {
      storage.saveImSecrets({ feishuAppSecret: feishuAppSecret.trim() });
    }
    if (clearDiscordBotToken) {
      storage.saveImSecrets({ discordBotToken: '' });
    } else if (discordBotToken !== undefined && discordBotToken.trim().length > 0) {
      storage.saveImSecrets({ discordBotToken: discordBotToken.trim() });
    }
    if (clearMatrixAccessToken) {
      storage.saveImSecrets({ matrixAccessToken: '' });
    } else if (matrixAccessToken !== undefined && matrixAccessToken.trim().length > 0) {
      storage.saveImSecrets({ matrixAccessToken: matrixAccessToken.trim() });
    }
    imRelayManager.syncNow();
    return {
      content: [{ type: 'text', text: 'im bridge updated' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_im_test_send',
  {
    title: 'Send External IM Connectivity Test',
    description: 'Send a test message to the configured Telegram/Feishu/Discord/Matrix target and return the delivery result.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const result = await sendImTestMessage(storage);
    return {
      content: [{ type: 'text', text: result.detail }],
      structuredContent: {
        ok: result.ok,
        detail: result.detail,
        chunksSent: result.chunksSent,
        imBridgeStatus: buildSanitizedImBridgeStatus(storage),
      },
      ...(result.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_im_poll_inbox',
  {
    title: 'Poll External IM Inbound Relay Queue',
    description:
      'Refreshes sidebar relay heartbeat; pops the next queued inbound only when the sidebar belongs to the active /rp window and is ready.',
    inputSchema: {
      takeMessage: z.boolean().default(false),
      paneId: z.string().optional(),
      rpRelayToken: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ takeMessage, paneId, rpRelayToken }) => {
    const shared = storage.getSession(DEFAULT_SESSION_ID);
    const auth = authorizeRelayPane(shared, storage.getConfig(), { paneId, rpRelayToken });
    if (auth.sessionDirty) {
      storage.saveSession(shared);
    }
    if (auth.authorized) {
      storage.updateImRuntime((cur) => ({
        ...cur,
        relayHeartbeatAt: Date.now(),
      }));
    }
    imRelayManager.syncNow();
    // Mirror the story-director's latest playful progress note onto the IM progress line (relay poll tick).
    await syncImProgressFromTranscript(storage).catch(() => undefined);
    const status = buildSanitizedImBridgeStatus(storage);
    const shouldPopForRelay = auth.authorized && takeMessage && status.effectiveOwner === 'relay';
    const message = shouldPopForRelay ? popNextReadyInboundMessage(storage) : null;
    return {
      content: [{ type: 'text', text: message ? 'message' : 'empty' }],
      structuredContent: {
        message,
        relayAuthorized: auth.authorized,
        ...(auth.reason ? { relayReason: auth.reason } : {}),
        imBridgeStatus: buildSanitizedImBridgeStatus(storage),
      },
    };
  },
);

registerAppAction(
  'story_app_get_analyzer_status',
  {
    title: 'Get Periodic Analyzer Status',
    description: 'Return current card periodic-analyzer config, bookmarks, dynamic archive entries, and logs.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const analyzerStatus = buildAnalyzerStatusSnapshot(storage);
    return {
      content: [{ type: 'text', text: analyzerStatus.hasCardConfig ? 'ready' : 'none' }],
      structuredContent: { analyzerStatus },
    };
  },
);

registerAppAction(
  'story_app_update_analyzer_config',
  {
    title: 'Update Periodic Analyzer Configuration',
    description: 'Persist periodic-analyzer executor, model tier, external API settings, and isolated API key.',
    inputSchema: {
      enabled: z.boolean().optional(),
      executor: z.enum(['subagent', 'external_api']).optional(),
      subagentModel: z.enum(['flash', 'flash_lite', 'pro', 'inherit']).optional(),
      enableSanitizer: z.boolean().optional(),
      respectCardFraming: z.boolean().optional(),
      useMemorySummary: z.boolean().optional(),
      summarySource: z.enum(['auto', 'off', 'memory_summary', 'table_db']).optional(),
      unlimitedInputChars: z.boolean().optional(),
      activePresetId: z.string().optional(),
      externalApi: z
        .object({
          url: z.string().optional(),
          model: z.string().optional(),
          thinkingEnabled: z.boolean().optional(),
          temperature: z.number().nullable().optional(),
          topP: z.number().nullable().optional(),
          maxTokens: z.number().nullable().optional(),
          reasoningEffort: z.enum(['low', 'medium', 'high', '']).optional(),
        })
        .optional(),
      externalApiKey: z.string().optional(),
      clearExternalApiKey: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const cfg = storage.getConfig();
    const current = resolvePeriodicAnalyzerConfig(cfg.periodicAnalyzer);
    const nextPresets = { ...(current.activePresetByCard ?? {}) };
    if (args.activePresetId !== undefined && cfg.activeCardId) {
      nextPresets[cfg.activeCardId] = args.activePresetId.trim();
    }

    const nextExt = { ...current.externalApi };
    if (args.externalApi) {
      if (args.externalApi.url !== undefined) nextExt.url = args.externalApi.url.trim().replace(/\/+$/, '');
      if (args.externalApi.model !== undefined) nextExt.model = args.externalApi.model.trim();
      if (args.externalApi.thinkingEnabled !== undefined) nextExt.thinkingEnabled = args.externalApi.thinkingEnabled;
      if (args.externalApi.reasoningEffort !== undefined) nextExt.reasoningEffort = args.externalApi.reasoningEffort;
      if ('temperature' in args.externalApi) {
        nextExt.temperature = args.externalApi.temperature ?? undefined;
      }
      if ('topP' in args.externalApi) {
        nextExt.topP = args.externalApi.topP ?? undefined;
      }
      if ('maxTokens' in args.externalApi) {
        nextExt.maxTokens = args.externalApi.maxTokens ?? undefined;
      }
    }

    const nextAnalyzer = resolvePeriodicAnalyzerConfig({
      ...current,
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.executor !== undefined ? { executor: args.executor } : {}),
      ...(args.subagentModel !== undefined ? { subagentModel: args.subagentModel } : {}),
      ...(args.enableSanitizer !== undefined ? { enableSanitizer: args.enableSanitizer } : {}),
      ...(args.respectCardFraming !== undefined ? { respectCardFraming: args.respectCardFraming } : {}),
      ...(args.useMemorySummary !== undefined ? { useMemorySummary: args.useMemorySummary } : {}),
      ...(args.summarySource !== undefined ? { summarySource: args.summarySource } : {}),
      ...(args.unlimitedInputChars !== undefined ? { unlimitedInputChars: args.unlimitedInputChars } : {}),
      externalApi: nextExt,
      activePresetByCard: nextPresets,
    });

    storage.saveConfig({ periodicAnalyzer: nextAnalyzer });
    if (!nextAnalyzer.enabled) {
      // Remove only queued ruby_archive jobs when periodicAnalyzer is turned off (keep table_db/plot_plan intact!)
      const shared = storage.getSession(DEFAULT_SESSION_ID);
      if (shared.pendingAnalyzerQueue) {
        const kept = shared.pendingAnalyzerQueue.filter((j) => (j.kind ?? 'ruby_archive') !== 'ruby_archive');
        shared.pendingAnalyzerQueue = kept.length > 0 ? kept : undefined;
      }
      if (shared.activeAnalyzerJob && (shared.activeAnalyzerJob.kind ?? 'ruby_archive') === 'ruby_archive') {
        shared.activeAnalyzerJob = undefined;
      }
      storage.saveSession(shared);
      if (!resolveTableDatabaseConfig(cfg.tableDatabase).enabled && !resolvePlotPlannerConfig(cfg.plotPlanner).enabled) {
        clearPendingAnalyzerQueue(storage);
      }
    }
    if (args.clearExternalApiKey) {
      storage.saveAnalyzerSecrets({ externalApiKey: '' });
    } else if (args.externalApiKey !== undefined && args.externalApiKey.trim()) {
      storage.saveAnalyzerSecrets({ externalApiKey: args.externalApiKey.trim() });
    }

    return {
      content: [{ type: 'text', text: 'analyzer config updated' }],
      structuredContent: {
        analyzerStatus: buildAnalyzerStatusSnapshot(storage),
        tableDbStatus: getTableDatabaseStatusSnapshot(storage, { skipDiskIfDisabled: true }),
      },
    };
  },
);

registerAppAction(
  'story_app_run_analyzer',
  {
    title: 'Run Periodic Analyzer Task(s)',
    description: 'Manually trigger one or all periodic analyzer tasks via external API or stage subagent jobs.',
    inputSchema: {
      taskSpec: z.string().optional(),
      runAll: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ taskSpec, runAll }, { signal }) => {
    const result = await runWithInProcessActivity('analyzer', () => runManualAnalyzerTasks(storage, { taskSpec, runAll, signal }));
    return {
      content: [{ type: 'text', text: result.summary }],
      structuredContent: {
        result,
        analyzerStatus: buildAnalyzerStatusSnapshot(storage),
      },
      ...(result.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_rollback_analyzer',
  {
    title: 'Rollback Last Analyzer Output Snapshot',
    description: 'Restore the single-slot pre-overwrite snapshot of the most recently updated dynamic archive entry.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const res = rollbackAnalyzerOutput(storage);
    return {
      content: [{ type: 'text', text: res.ok ? `已回滚档案条目：${res.outputKey}` : (res.reason ?? '回滚失败') }],
      structuredContent: {
        result: res,
        analyzerStatus: buildAnalyzerStatusSnapshot(storage),
      },
      ...(res.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_fetch_analyzer_models',
  {
    title: 'Fetch External Analyzer API Models',
    description: 'Probe configured OpenAI-compatible external auxiliary API endpoint and list available models.',
    inputSchema: {
      url: z.string().optional(),
      apiKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ url, apiKey }, { signal }) => {
    const res = await fetchAnalyzerExternalModels(storage, { url, apiKey, signal });
    return {
      content: [{ type: 'text', text: res.ok ? `找到 ${res.models.length} 个模型` : (res.error ?? '拉取失败') }],
      structuredContent: res,
      ...(res.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_update_analyzer_entry',
  {
    title: 'Edit, Toggle, or Delete Dynamic Analysis Lorebook Entry',
    description: 'Modify content, enabled state, or remove an entry in the current playthrough dynamic archive lorebook.',
    inputSchema: {
      uid: z.string(),
      content: z.string().optional(),
      enabled: z.boolean().optional(),
      deleteEntry: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ uid, content, enabled, deleteEntry }) => {
    const config = storage.getConfig();
    const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
    if (!card) {
      return {
        content: [{ type: 'text', text: '未激活角色卡' }],
        structuredContent: { analyzerStatus: buildAnalyzerStatusSnapshot(storage) },
        isError: true,
      };
    }
    const storyKey = getActiveStoryKey(config);
    const book =
      storage.getChatAnalysisLorebook(storyKey) ??
      createEmptyChatAnalysisLorebook(storyKey, card.name);
    const idx = book.entries.findIndex((e) => e.uid === uid);
    if (idx >= 0) {
      if (deleteEntry) {
        book.entries.splice(idx, 1);
      } else {
        book.entries[idx] = {
          ...book.entries[idx],
          ...(content !== undefined ? { content } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
        };
      }
      storage.saveChatAnalysisLorebook(storyKey, book);
    }
    return {
      content: [{ type: 'text', text: deleteEntry ? 'entry deleted' : 'entry updated' }],
      structuredContent: { analyzerStatus: buildAnalyzerStatusSnapshot(storage) },
    };
  },
);

registerAppAction(
  'story_app_get_table_db_status',
  {
    title: 'Get Structured Memory Database, Story Director & Periodic Analyzer Status',
    description: 'Read structured memory database tables, locks, snapshots, logs, story director configuration, and periodic analyzer status.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    return {
      content: [{ type: 'text', text: 'table db status loaded' }],
      structuredContent: {
        tableDbStatus: getTableDatabaseStatusSnapshot(storage),
        analyzerStatus: buildAnalyzerStatusSnapshot(storage),
      },
    };
  },
);

registerAppAction(
  'story_app_update_table_db_config',
  {
    title: 'Update Structured Memory Database & Story Director Config',
    description: 'Persist TableDB settings, story director (剧情导演) settings, or optional directorMode linkage.',
    inputSchema: {
      tableDatabase: z
        .object({
          enabled: z.boolean().optional(),
          autoUpdateFrequency: z.number().int().min(1).max(50).optional(),
          autoUpdateThreshold: z.number().int().min(1).max(50).optional(),
          updateBatchSize: z.number().int().min(1).max(20).optional(),
          skipUpdateFloors: z.number().int().min(0).max(20).optional(),
          recentChronicleBlueLightCount: z.number().int().min(0).max(30).optional(),
          specialIndexLockEnabled: z.boolean().optional(),
          externalModelOverride: z.string().optional(),
          worldbookTokenBudget: z.number().int().min(2048).max(65536).optional(),
        })
        .optional(),
      plotPlanner: z
        .object({
          enabled: z.boolean().optional(),
          contextTurns: z.number().int().min(1).max(30).optional(),
          includeTableDbContext: z.boolean().optional(),
          enableChronicleRecall: z.boolean().optional(),
          customPrompt: z.string().optional(),
          subagentModel: z.enum(['flash', 'flash_lite', 'pro', 'inherit']).optional(),
          externalModelOverride: z.string().optional(),
          interval: z.number().int().min(1).max(200).optional(),
          adaptive: z.boolean().optional(),
          maxInterval: z.number().int().min(2).max(60).optional(),
          retryLimit: z.number().int().min(0).max(5).optional(),
          minSpacing: z.number().int().min(0).max(60).optional(),
          stallFloors: z.number().int().min(0).max(200).optional(),
        })
        .optional(),
      enableDirectorMode: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const cfg = storage.getConfig();
    const patch: Partial<TavernConfig> = {};

    if (args.enableDirectorMode === true) {
      patch.directorMode = true;
    }

    if (args.tableDatabase) {
      const nextDb = resolveTableDatabaseConfig({
        ...cfg.tableDatabase,
        ...args.tableDatabase,
      });
      patch.tableDatabase = nextDb;
      if (!nextDb.enabled) {
        const shared = storage.getSession(DEFAULT_SESSION_ID);
        if (shared.pendingAnalyzerQueue) {
          const kept = shared.pendingAnalyzerQueue.filter((j) => j.kind !== 'table_db');
          shared.pendingAnalyzerQueue = kept.length > 0 ? kept : undefined;
        }
        if (shared.activeAnalyzerJob?.kind === 'table_db') {
          shared.activeAnalyzerJob = undefined;
        }
        storage.saveSession(shared);
      }
    }

    if (args.plotPlanner) {
      const nextPlot = resolvePlotPlannerConfig({
        ...cfg.plotPlanner,
        ...args.plotPlanner,
      });
      patch.plotPlanner = nextPlot;
      if (!nextPlot.enabled) {
        const shared = storage.getSession(DEFAULT_SESSION_ID);
        clearPlotHandoff(shared);
        storage.saveSession(shared);
      }
    }

    storage.saveConfig(patch);
    return {
      content: [{ type: 'text', text: 'table database config updated' }],
      structuredContent: {
        tableDbStatus: getTableDatabaseStatusSnapshot(storage),
        analyzerStatus: buildAnalyzerStatusSnapshot(storage),
      },
    };
  },
);

registerAppAction(
  'story_app_run_table_db',
  {
    title: 'Manually Run Structured Memory Table Fill',
    description: 'Trigger manual table fill via external API or queue subagent jobs.',
    inputSchema: {
      targetSheetKeys: z.array(z.string()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ targetSheetKeys }, { signal }) => {
    const result = await runWithInProcessActivity('table-db', () => runManualTableDbUpdate(storage, { targetSheetKeys, signal }));
    return {
      content: [{ type: 'text', text: result.summary }],
      structuredContent: {
        result,
        tableDbStatus: getTableDatabaseStatusSnapshot(storage),
      },
      ...(result.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_mutate_table_db_row',
  {
    title: 'Edit, Add, Delete, Lock Row or Restore TableDB Snapshot',
    description: 'Mutate a row or restore a floor snapshot in the active story structured memory database.',
    inputSchema: {
      action: z.enum(['update_row', 'add_row', 'delete_row', 'toggle_lock', 'clear_sheet', 'restore_snapshot']),
      sheetUid: z.string().optional(),
      rowIndex: z.number().int().optional(),
      cells: z.array(z.string()).optional(),
      rowId: z.string().optional(),
      ordinal: z.number().int().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const res = mutateStoryTableDbRow(storage, args);
    return {
      content: [{ type: 'text', text: res.message }],
      structuredContent: {
        result: res,
        tableDbStatus: getTableDatabaseStatusSnapshot(storage),
      },
      ...(res.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_import_table_db_template',
  {
    title: 'Import Shujuku Table Template JSON',
    description: 'Import a community shujuku template JSON (or reset to built-in 8 default sheets).',
    inputSchema: {
      templateJson: z.string().optional(),
      templateName: z.string().optional(),
      resetToDefault: z.boolean().optional(),
      applyToCurrentStory: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    const res = applyCustomTemplateToTableDb(storage, args);
    return {
      content: [{ type: 'text', text: res.ok ? `已应用模板：${res.templateName} (${res.sheetCount} 表)` : (res.error ?? '导入失败') }],
      structuredContent: {
        result: res,
        tableDbStatus: getTableDatabaseStatusSnapshot(storage),
      },
      ...(res.ok ? {} : { isError: true }),
    };
  },
);

registerAppAction(
  'story_app_export_table_db_template',
  {
    title: 'Export Shujuku Table Template JSON',
    description: 'Export current structured memory database schema (optionally with data rows) in shujuku template JSON format.',
    inputSchema: {
      includeDataRows: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ includeDataRows }) => {
    const res = exportActiveTableDbTemplateJson(storage, Boolean(includeDataRows));
    return {
      content: [{ type: 'text', text: res.json }],
      structuredContent: res,
    };
  },
);

registerAppAction(
  'story_app_update_companion_web',
  {
    title: 'Update Companion Web PWA Server Settings',
    description: 'Enable/disable or reconfigure the optional Companion PWA web server and public HTTPS tunnel.',
    inputSchema: {
      enabled: z.boolean().optional(),
      bindMode: z.enum(['lan', 'loopback']).optional(),
      port: z.number().int().min(1024).max(65535).optional(),
      publicTunnel: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ enabled, bindMode, port, publicTunnel }) => {
    const current = resolveCompanionWebConfig(storage.getConfig().companionWeb);
    const next = resolveCompanionWebConfig({
      ...current,
      ...(enabled !== undefined ? { enabled } : {}),
      ...(bindMode !== undefined ? { bindMode } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(publicTunnel !== undefined ? { publicTunnel } : {}),
    });
    storage.saveConfig({ companionWeb: next });
    await companionWebManager.syncFromConfig(next);
    return {
      content: [{ type: 'text', text: next.enabled ? 'Companion web enabled' : 'Companion web disabled' }],
      structuredContent: buildBootstrapPayload(),
    };
  },
);

registerAppAction(
  'story_app_rotate_companion_secret',
  {
    title: 'Rotate Companion Web Pairing Code',
    description: 'Generate a new pairing code and invalidate all existing paired phone sessions.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const companionWebStatus = companionWebManager.rotateSecret();
    return {
      content: [{ type: 'text', text: 'rotated' }],
      structuredContent: { companionWebStatus },
    };
  },
);

let lastReportedRejectedCompanionId = '';

registerAppAction(
  'story_app_companion_poll_inbox',
  {
    title: 'Poll Companion Web Inbound Queue',
    description:
      'Refreshes desktop sidebar heartbeat for Companion Web and pops the next queued phone turn only for the active /rp window.',
    inputSchema: {
      takeMessage: z.boolean().default(false),
      heartbeat: z.boolean().default(true),
      paneId: z.string().optional(),
      rpRelayToken: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ takeMessage, heartbeat, paneId, rpRelayToken }) => {
    const shared = storage.getSession(DEFAULT_SESSION_ID);
    if (
      shared.lastRejectedCompanionSend &&
      shared.lastRejectedCompanionSend.id !== lastReportedRejectedCompanionId
    ) {
      lastReportedRejectedCompanionId = shared.lastRejectedCompanionSend.id;
      companionWebManager.reportDesktopSendOutcome(
        shared.lastRejectedCompanionSend.id,
        false,
        shared.lastRejectedCompanionSend.error,
      );
    }
    const auth = authorizeRelayPane(shared, storage.getConfig(), { paneId, rpRelayToken });
    if (auth.sessionDirty) {
      storage.saveSession(shared);
    }
    if (auth.authorized && heartbeat) {
      companionWebManager.recordDesktopRelayHeartbeat();
    } else if (!auth.authorized && auth.reason === 'rp_not_bound') {
      companionWebManager.clearDesktopRelayHeartbeat();
    }
    const message =
      auth.authorized && takeMessage && heartbeat
        ? companionWebManager.popNextPendingInput()
        : null;
    return {
      content: [{ type: 'text', text: message ? 'message' : 'empty' }],
      structuredContent: {
        message,
        relayAuthorized: auth.authorized,
        ...(auth.reason ? { relayReason: auth.reason } : {}),
        companionWebStatus: companionWebManager.getStatus(),
      },
    };
  },
);

registerAppAction(
  'story_app_companion_report_result',
  {
    title: 'Report Companion Turn Relay Outcome',
    description: 'Reports desktop delivery failure back to the paired mobile PWA so it can unblock its composer.',
    inputSchema: {
      id: z.string(),
      ok: z.boolean(),
      error: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ id, ok, error }) => {
    companionWebManager.reportDesktopSendOutcome(id, ok, error);
    return {
      content: [{ type: 'text', text: ok ? 'ok' : 'reported_error' }],
      structuredContent: { ok: true },
    };
  },
);

// --- Extended SillyTavern Compatibility Backend Actions ---

registerAppAction(
  'story_app_get_extension_settings',
  {
    title: 'Read Persisted SillyTavern Extension Settings',
    description: 'Reads persisted extension-settings.json (supports paged chunks for large extension payloads).',
    inputSchema: {
      offset: z.number().int().nonnegative().optional(),
      chunkSize: z.number().int().min(16384).max(262144).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ offset, chunkSize }) => {
    const settings = storage.getExtensionSettings();
    const json = JSON.stringify(settings);
    if (offset === undefined && json.length <= 96 * 1024) {
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ok: true, settings, totalBytes: json.length },
      };
    }
    const start = offset ?? 0;
    const size = chunkSize ?? 96 * 1024;
    const end = Math.min(start + size, json.length);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ok: true,
        chunk: json.slice(start, end),
        next: end < json.length ? end : null,
        totalLength: json.length,
      },
    };
  },
);

registerAppAction(
  'story_app_save_extension_settings',
  {
    title: 'Persist SillyTavern Extension Settings',
    description: 'Persists SillyTavern.getContext().extensionSettings changes triggered by saveSettingsDebounced().',
    inputSchema: {
      patch: z.record(z.string(), z.unknown()).optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
      replace: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ patch, jsonText, uploadId, replace }) => {
    let payload: Record<string, unknown>;
    if (uploadId) {
      const parsed = JSON.parse(consumeUploadPayload(uploadId));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('extensionSettings 载荷必须是对象');
      }
      payload = parsed as Record<string, unknown>;
    } else if (jsonText !== undefined) {
      const parsed = JSON.parse(assertJsonTextByteLimit(jsonText));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('extensionSettings 载荷必须是对象');
      }
      payload = parsed as Record<string, unknown>;
    } else {
      payload = patch ?? {};
    }
    const saved = storage.saveExtensionSettings(payload, Boolean(replace));
    return {
      content: [{ type: 'text', text: `saved ${Object.keys(payload).length} extension setting keys` }],
      structuredContent: { ok: true, keyCount: Object.keys(saved).length },
    };
  },
);

registerAppAction(
  'story_app_rebind_global_worldbooks',
  {
    title: 'Rebind Global Worldbooks from Helper Script',
    description: 'Updates active global lorebooks (TavernHelper rebindGlobalWorldbooks).',
    inputSchema: {
      names: z.array(z.string()),
    },
    _meta: APP_ONLY_META,
  },
  async ({ names }) => {
    const allBooks = storage.listLorebooks();
    const nextActiveIds: string[] = [];
    const resolvedNames: string[] = [];
    for (const rawName of names) {
      const trimmed = String(rawName || '').trim();
      if (!trimmed) continue;
      const found = allBooks.find((b) => b.name === trimmed || b.id === trimmed);
      if (found && !nextActiveIds.includes(found.id)) {
        nextActiveIds.push(found.id);
        resolvedNames.push(found.name);
      }
    }
    storage.saveConfig({ activeLorebookIds: nextActiveIds });
    return {
      content: [{ type: 'text', text: `rebound ${resolvedNames.length} global worldbooks` }],
      structuredContent: {
        ok: true,
        globalWorldbookNames: resolvedNames,
        activeLorebookIds: nextActiveIds,
        worldbookNames: listAvailableWorldbookNames(),
      },
    };
  },
);

registerAppAction(
  'story_app_chat_worldbook',
  {
    title: 'Get or Rebind Chat Worldbook from Helper Script',
    description: 'Supports TavernHelper getChatWorldbookName / rebindChatWorldbook / getOrCreateChatWorldbook.',
    inputSchema: {
      action: z.enum(['get', 'rebind', 'getOrCreate']),
      name: z.string().nullable().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ action, name }) => {
    const cfg = storage.getConfig();
    const storyKey = getActiveStoryKey(cfg);
    const map = { ...(cfg.chatLorebookIdsByStoryKey ?? {}) };
    const allBooks = storage.listLorebooks();

    if (action === 'get') {
      const boundId = map[storyKey];
      const book = boundId ? allBooks.find((b) => b.id === boundId || b.name === boundId) : undefined;
      return {
        content: [{ type: 'text', text: book?.name ?? '' }],
        structuredContent: { ok: true, chatWorldbookName: book?.name ?? null, worldbookNames: listAvailableWorldbookNames() },
      };
    }

    if (action === 'rebind') {
      const target = typeof name === 'string' ? name.trim() : '';
      if (!target) {
        delete map[storyKey];
        storage.saveConfig({ chatLorebookIdsByStoryKey: map });
        return {
          content: [{ type: 'text', text: 'cleared chat worldbook' }],
          structuredContent: { ok: true, chatWorldbookName: null, worldbookNames: listAvailableWorldbookNames() },
        };
      }
      const matched = allBooks.find((b) => b.name === target || b.id === target);
      if (!matched) {
        return {
          content: [{ type: 'text', text: `worldbook not found: ${target}` }],
          structuredContent: { ok: false, error: `找不到世界书: ${target}`, chatWorldbookName: null, worldbookNames: listAvailableWorldbookNames() },
        };
      }
      map[storyKey] = matched.id;
      storage.saveConfig({ chatLorebookIdsByStoryKey: map });
      return {
        content: [{ type: 'text', text: `bound chat worldbook ${matched.name}` }],
        structuredContent: { ok: true, chatWorldbookName: matched.name, worldbookNames: listAvailableWorldbookNames() },
      };
    }

    // getOrCreate
    const existingId = map[storyKey];
    const existingBook = existingId ? allBooks.find((b) => b.id === existingId || b.name === existingId) : undefined;
    if (existingBook) {
      return {
        content: [{ type: 'text', text: existingBook.name }],
        structuredContent: { ok: true, chatWorldbookName: existingBook.name, created: false, worldbookNames: listAvailableWorldbookNames() },
      };
    }
    const activeCard = cfg.activeCardId ? storage.getCard(cfg.activeCardId) : null;
    const desiredName = (typeof name === 'string' && name.trim()) || `${activeCard?.name || 'Chat'} - 对话世界书`;
    let book = allBooks.find((b) => b.name === desiredName);
    let created = false;
    if (!book) {
      book = parseLorebookJson({ name: desiredName, entries: [] }, desiredName);
      storage.saveLorebook(book);
      created = true;
    }
    map[storyKey] = book.id;
    storage.saveConfig({ chatLorebookIdsByStoryKey: map });
    return {
      content: [{ type: 'text', text: book.name }],
      structuredContent: { ok: true, chatWorldbookName: book.name, created, worldbookNames: listAvailableWorldbookNames() },
    };
  },
);

registerAppAction(
  'story_app_set_lorebook_settings',
  {
    title: 'Persist Lorebook Settings from Helper Script',
    description: 'Persists SillyTavern-compatible worldbook scan/budget settings from setLorebookSettings().',
    inputSchema: {
      settings: z.record(z.string(), z.unknown()),
    },
    _meta: APP_ONLY_META,
  },
  async ({ settings }) => {
    const prev = storage.getConfig().lorebookSettings ?? {};
    const next = { ...prev, ...settings };
    storage.saveConfig({ lorebookSettings: next });
    return {
      content: [{ type: 'text', text: 'saved lorebook settings' }],
      structuredContent: { ok: true, lorebookSettings: next },
    };
  },
);

registerAppAction(
  'story_app_switch_character_by_name',
  {
    title: 'Switch Active Character Card by Name',
    description: 'Supports /go <charName> slash command from helper scripts.',
    inputSchema: {
      name: z.string(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ name }) => {
    const needle = name.trim().toLowerCase();
    if (!needle) {
      return { content: [{ type: 'text', text: 'empty character name' }], structuredContent: { ok: false, error: '角色名称不能为空' } };
    }
    const cards = storage.listCards();
    const matched =
      cards.find((c) => c.id.toLowerCase() === needle || c.name.toLowerCase() === needle) ??
      cards.find((c) => c.name.toLowerCase().includes(needle));
    if (!matched) {
      return { content: [{ type: 'text', text: `character not found: ${name}` }], structuredContent: { ok: false, error: `找不到角色卡: ${name}` } };
    }
    const nextConfig = storage.saveConfig({ activeCardId: matched.id });
    syncSessionToStoryKey(nextConfig, getActiveStoryKey(nextConfig));
    return {
      content: [{ type: 'text', text: `switched to ${matched.name}` }],
      structuredContent: { ok: true, cardId: matched.id, cardName: matched.name },
    };
  },
);

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.json', '.txt', '.md', '.mp3', '.wav', '.ogg', '.m4a', '.css',
]);

function inferMediaMimeType(filename: string): string {
  switch (path.extname(filename).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json';
    case '.txt':
    case '.md':
      return 'text/plain; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.ogg':
      return 'audio/ogg';
    case '.m4a':
      return 'audio/mp4';
    default:
      return 'application/octet-stream';
  }
}

registerAppAction(
  'story_app_st_media',
  {
    title: 'Upload, Read, List, or Delete Local ST Media/File Asset',
    description: 'Backends SillyTavern /api/files and /api/images (list, read, upload, delete) into sandboxed user-media storage.',
    inputSchema: {
      action: z.enum(['upload', 'delete', 'list', 'read']),
      kind: z.enum(['files', 'images']).optional().default('files'),
      filename: z.string().optional(),
      dataBase64: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ action, kind, filename, dataBase64 }) => {
    if (action === 'list') {
      const files = storage.listUserMedia(kind);
      return {
        content: [{ type: 'text', text: `listed ${files.length}` }],
        structuredContent: { ok: true, files },
      };
    }

    const trimmedFilename = typeof filename === 'string' ? filename.trim() : '';
    if (!trimmedFilename) {
      return {
        isError: true,
        content: [{ type: 'text', text: '文件名不能为空' }],
        structuredContent: { ok: false, error: '文件名不能为空' },
      };
    }
    const ext = path.extname(trimmedFilename).toLowerCase();
    if (ext && !ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `不支持的文件扩展名: ${ext}` }],
      };
    }

    if (action === 'read') {
      let item: { buffer: Buffer; filename: string } | null = null;
      try {
        item = storage.readUserMedia(kind, trimmedFilename);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
          structuredContent: { ok: false, error: msg },
        };
      }
      if (!item) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'not found' }],
          structuredContent: { ok: false, notFound: true },
        };
      }
      const mimeType = inferMediaMimeType(item.filename);
      return {
        content: [{ type: 'text', text: `read ${item.filename}` }],
        structuredContent: {
          ok: true,
          filename: item.filename,
          mimeType,
          dataBase64: item.buffer.toString('base64'),
          bytes: item.buffer.byteLength,
        },
      };
    }

    if (action === 'delete') {
      const deleted = storage.deleteUserMedia(kind, trimmedFilename);
      return {
        content: [{ type: 'text', text: deleted ? 'deleted' : 'not found' }],
        structuredContent: { ok: true, deleted },
      };
    }
    const rawB64 = String(dataBase64 ?? '').replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(rawB64, 'base64');
    if (buf.byteLength > 15 * 1024 * 1024) {
      return { isError: true, content: [{ type: 'text', text: '媒体文件超过 15MB 上限' }] };
    }
    const saved = storage.saveUserMedia(kind, trimmedFilename, buf);
    return {
      content: [{ type: 'text', text: `uploaded ${saved.relativePath}` }],
      structuredContent: { ok: true, path: saved.relativePath, bytes: saved.bytes },
    };
  },
);

registerAppAction(
  'story_app_merge_card_attributes',
  {
    title: 'Merge Character Card Attributes',
    description: 'Backends SillyTavern /api/characters/merge-attributes for active character cards.',
    inputSchema: {
      cardId: z.string().optional(),
      patch: z.record(z.string(), z.unknown()),
    },
    _meta: APP_ONLY_META,
  },
  async ({ cardId, patch }) => {
    const cfg = storage.getConfig();
    const targetId = cardId || cfg.activeCardId;
    if (!targetId) return { isError: true, content: [{ type: 'text', text: '当前未选中角色卡' }] };
    const card = storage.getCard(targetId);
    if (!card) return { isError: true, content: [{ type: 'text', text: `找不到角色卡: ${targetId}` }] };
    const nextCard = { ...card };
    const dataObj = (patch.data && typeof patch.data === 'object' ? patch.data : patch) as Record<string, unknown>;
    if (typeof dataObj.description === 'string') nextCard.description = dataObj.description;
    if (typeof dataObj.personality === 'string') nextCard.personality = dataObj.personality;
    if (typeof dataObj.scenario === 'string') nextCard.scenario = dataObj.scenario;
    if (typeof dataObj.first_mes === 'string') nextCard.firstMessage = dataObj.first_mes;
    if (Array.isArray(dataObj.alternate_greetings)) nextCard.alternateGreetings = dataObj.alternate_greetings.map(String);
    if (dataObj.extensions && typeof dataObj.extensions === 'object' && !Array.isArray(dataObj.extensions)) {
      const extPatch = dataObj.extensions as Record<string, unknown>;
      const filtered = Object.fromEntries(
        Object.entries(extPatch).filter(([k]) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && k !== 'regex_scripts' && k !== 'tavern_helper'),
      );
      nextCard.customExtensions = { ...(nextCard.customExtensions ?? {}), ...filtered };
    }
    storage.saveCard(nextCard);
    return {
      content: [{ type: 'text', text: `merged attributes on ${nextCard.name}` }],
      structuredContent: { ok: true, cardId: nextCard.id },
    };
  },
);

registerAppAction(
  'story_app_rewrite_control',
  {
    title: 'Manage Veridis-Rewrite Vocabulary Mapping Engine',
    description: 'Inspect, toggle, import, or immediately run Veridis-Rewrite programmatic vocabulary purification rules.',
    inputSchema: {
      action: z.enum(['status', 'updateConfig', 'importRules', 'applyLatestFloor', 'applyAllFloors']),
      enabled: z.boolean().optional(),
      activePreset: z.string().optional(),
      applyOnCommit: z.boolean().optional(),
      jsonText: z.string().optional(),
      uploadId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ action, enabled, activePreset, applyOnCommit, jsonText, uploadId }) => {
    const cfg = storage.getConfig();
    if (action === 'status') {
      const doc = storage.getRewriteDocument();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ok: true,
          config: cfg.rewriteEngine ?? { enabled: false, applyOnCommit: true, applyOnDisplay: false, skipUserMessages: true },
          summary: summarizeRewriteDocument(doc, cfg.rewriteEngine?.activePreset),
        },
      };
    }
    if (action === 'updateConfig') {
      const nextRewrite = {
        enabled: enabled ?? cfg.rewriteEngine?.enabled ?? false,
        activePreset: activePreset !== undefined ? activePreset : cfg.rewriteEngine?.activePreset,
        applyOnCommit: applyOnCommit ?? cfg.rewriteEngine?.applyOnCommit ?? true,
        applyOnDisplay: cfg.rewriteEngine?.applyOnDisplay ?? false,
        skipUserMessages: cfg.rewriteEngine?.skipUserMessages ?? true,
      };
      storage.saveConfig({ rewriteEngine: nextRewrite });
      return {
        content: [{ type: 'text', text: `rewrite engine ${nextRewrite.enabled ? 'enabled' : 'disabled'}` }],
        structuredContent: {
          ok: true,
          config: nextRewrite,
          summary: summarizeRewriteDocument(storage.getRewriteDocument(), nextRewrite.activePreset),
        },
      };
    }
    if (action === 'importRules') {
      const raw = uploadId ? consumeUploadPayload(uploadId) : assertJsonTextByteLimit(jsonText ?? '');
      const parsed = normalizeRewriteDocument(JSON.parse(raw), {
        existing: storage.getRewriteDocument(),
        presetName: activePreset,
      });
      storage.saveRewriteDocument(parsed);
      const summary = summarizeRewriteDocument(parsed, parsed.activePreset);
      const nextRewrite = {
        enabled: cfg.rewriteEngine?.enabled ?? false,
        activePreset: summary.activePreset || cfg.rewriteEngine?.activePreset,
        applyOnCommit: cfg.rewriteEngine?.applyOnCommit ?? true,
        applyOnDisplay: cfg.rewriteEngine?.applyOnDisplay ?? false,
        skipUserMessages: cfg.rewriteEngine?.skipUserMessages ?? true,
      };
      storage.saveConfig({ rewriteEngine: nextRewrite });
      return {
        content: [{ type: 'text', text: `imported rewrite rules (${summary.processorCount} processors)` }],
        structuredContent: { ok: true, config: nextRewrite, summary },
      };
    }
    // applyLatestFloor / applyAllFloors
    const doc = storage.getRewriteDocument();
    if (!doc) return { isError: true, content: [{ type: 'text', text: '尚未导入词汇映射规则集' }] };
    const plan = compileRewritePlan(doc, { presetName: activePreset ?? cfg.rewriteEngine?.activePreset });
    const storyKey = getActiveStoryKey(cfg);
    const turns = storyLog.readTurns(storyKey);
    if (turns.length === 0) {
      return { content: [{ type: 'text', text: '当前存档暂无楼层' }], structuredContent: { ok: true, touchedFloors: 0, totalReplacements: 0 } };
    }
    let touchedFloors = 0;
    let totalReplacements = 0;
    const startIdx = action === 'applyLatestFloor' ? turns.length - 1 : 0;
    const nextTurns = turns.map((turn, idx) => {
      if (idx < startIdx || turn.userOnly) return turn;
      const seed = Math.floor(Math.random() * 0xffffffff) >>> 0;
      const r1 = applyRewriteText(turn.narrative, plan, {
        rng: createDeterministicRewriteRng(seed),
      });
      const r2 =
        turn.displayNarrative === undefined
          ? null
          : turn.displayNarrative === turn.narrative
            ? r1
            : applyRewriteText(turn.displayNarrative, plan, {
                rng: createDeterministicRewriteRng(seed),
              });
      const hits = Math.max(r1.replacements, r2?.replacements ?? 0);
      if (hits === 0) return turn;
      touchedFloors += 1;
      totalReplacements += hits;
      return {
        ...turn,
        narrative: r1.text,
        ...(r2 ? { displayNarrative: r2.text } : {}),
      };
    });
    if (touchedFloors > 0) {
      storyLog.replaceTurns(storyKey, nextTurns);
      companionWebManager.notifyStateChanged();
    }
    return {
      content: [{ type: 'text', text: `已净化 ${touchedFloors} 层，替换 ${totalReplacements} 处` }],
      structuredContent: { ok: true, touchedFloors, totalReplacements },
    };
  },
);

registerAppAction(
  'story_app_managed_extension',
  {
    title: 'Manage Native ST Third-Party Extensions',
    description: 'Lists, installs (.zip, raw files, or remote HTTPS Git/ZIP/JS URLs), checks/applies updates, toggles, deletes, or loads multi-file module graphs and static assets for managed native ST third-party extensions.',
    inputSchema: {
      action: z.enum([
        'list',
        'toggle',
        'readAsset',
        'installZip',
        'installFiles',
        'delete',
        'installUrl',
        'checkUpdate',
        'update',
        'readModules',
        'readFile',
      ]),
      id: z.string().optional(),
      enabled: z.boolean().optional(),
      assetKind: z.enum(['js', 'css']).optional(),
      offset: z.number().int().nonnegative().optional(),
      chunkSize: z.number().int().min(32768).max(262144).optional(),
      filename: z.string().optional(),
      zipBase64: z.string().optional(),
      uploadId: z.string().optional(),
      url: z.string().optional(),
      branch: z.string().optional(),
      all: z.boolean().optional(),
      relPath: z.string().optional(),
      files: z
        .array(
          z.object({
            name: z.string(),
            content: z.string(),
            encoding: z.enum(['utf8', 'base64']).optional(),
          }),
        )
        .optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({
    action,
    id,
    enabled,
    assetKind,
    offset,
    chunkSize,
    filename,
    zipBase64,
    uploadId,
    url,
    branch,
    all,
    relPath,
    files,
  }) => {
    if (action === 'list') {
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ok: true, extensions: storage.listManagedExtensions() },
      };
    }
    if (action === 'installZip') {
      const payload = uploadId ? consumeUploadPayload(uploadId) : (zipBase64 ?? '');
      const { info, warning } = storage.installManagedExtensionZip(payload, filename || 'extension.zip');
      return {
        content: [{ type: 'text', text: `installed ${info.id}` }],
        structuredContent: {
          ok: true,
          installed: info,
          warning,
          extensions: storage.listManagedExtensions(),
        },
      };
    }
    if (action === 'installFiles') {
      const resolvedFiles = uploadId
        ? (JSON.parse(consumeUploadPayload(uploadId)) as Array<{ name: string; content: string; encoding?: 'utf8' | 'base64' }>)
        : (files ?? []);
      const { info, warning } = storage.installManagedExtensionFiles(resolvedFiles, filename || 'custom-extension');
      return {
        content: [{ type: 'text', text: `installed ${info.id}` }],
        structuredContent: {
          ok: true,
          installed: info,
          warning,
          extensions: storage.listManagedExtensions(),
        },
      };
    }
    if (action === 'installUrl') {
      if (!url || !url.trim()) {
        throw new Error('请输入扩展仓库地址或直链 URL');
      }
      const { info, warning } = await storage.installManagedExtensionFromUrl(url.trim(), {
        branch: branch?.trim() || undefined,
      });
      return {
        content: [{ type: 'text', text: `installed ${info.id}` }],
        structuredContent: {
          ok: true,
          installed: info,
          warning,
          extensions: storage.listManagedExtensions(),
        },
      };
    }
    if (action === 'checkUpdate') {
      const checks = await storage.checkManagedExtensionUpdates(id?.trim() || undefined);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { ok: true, checks },
      };
    }
    if (action === 'update') {
      const updated: ManagedExtensionInfo[] = [];
      const errors: string[] = [];
      if (all) {
        const checks = await storage.checkManagedExtensionUpdates();
        const targets = checks.filter((c) => c.hasUpdate).map((c) => c.id);
        for (const targetId of targets) {
          try {
            updated.push(await storage.updateManagedExtension(targetId));
          } catch (err) {
            errors.push(`${targetId}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (targets.length > 0 && updated.length === 0 && errors.length > 0) {
          throw new Error(`批量更新失败: ${errors.join('；')}`);
        }
      } else {
        if (!id || !id.trim()) throw new Error('缺少扩展 ID');
        updated.push(await storage.updateManagedExtension(id.trim()));
      }
      return {
        content: [{ type: 'text', text: `updated ${updated.length}` }],
        structuredContent: {
          ok: true,
          updated,
          ...(errors.length > 0 ? { errors } : {}),
          extensions: storage.listManagedExtensions(),
        },
      };
    }
    if (action === 'readModules') {
      if (!id || !id.trim()) throw new Error('缺少扩展 ID');
      const bundle = storage.getManagedExtensionModuleBundle(id.trim());
      if (!bundle) {
        return { isError: true, content: [{ type: 'text', text: `找不到托管扩展: ${id}` }] };
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ok: true,
          id: bundle.info.id,
          entryJsFile: bundle.entryJsFile,
          modules: bundle.modules,
          css: bundle.css,
        },
      };
    }
    if (action === 'readFile') {
      if (!id || relPath === undefined) {
        return {
          isError: true,
          content: [{ type: 'text', text: '缺少扩展 ID 或文件路径' }],
          structuredContent: { ok: false, badRequest: true, status: 400, error: '缺少扩展 ID 或文件路径' },
        };
      }
      try {
        const file = storage.readManagedExtensionStaticFile(id, relPath);
        if (!file) {
          return {
            content: [{ type: 'text', text: 'not found' }],
            structuredContent: { ok: false, notFound: true, status: 404 },
          };
        }
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: {
            ok: true,
            mimeType: file.mimeType,
            encoding: file.encoding,
            content: file.content,
          },
        };
      } catch (err) {
        const isTraversal =
          Boolean(err && typeof err === 'object') &&
          ((err as { statusCode?: unknown }).statusCode === 400 ||
            (err as { name?: unknown }).name === 'ManagedExtensionPathTraversalError');
        const msg = err instanceof Error ? err.message : String(err);
        if (isTraversal) {
          return {
            isError: true,
            content: [{ type: 'text', text: msg }],
            structuredContent: { ok: false, badRequest: true, status: 400, error: msg },
          };
        }
        throw err;
      }
    }
    if (action === 'delete') {
      if (!id) throw new Error('缺少扩展 ID');
      const deleted = storage.deleteManagedExtension(id);
      return {
        content: [{ type: 'text', text: deleted ? `deleted ${id}` : 'not found' }],
        structuredContent: { ok: true, deleted, extensions: storage.listManagedExtensions() },
      };
    }
    if (action === 'toggle') {
      if (!id) throw new Error('缺少扩展 ID');
      const prev = storage.getConfig().managedExtensions ?? {};
      const next = { ...prev, [id]: { enabled: Boolean(enabled) } };
      storage.saveConfig({ managedExtensions: next });
      return {
        content: [{ type: 'text', text: `extension ${id} ${enabled ? 'enabled' : 'disabled'}` }],
        structuredContent: { ok: true, extensions: storage.listManagedExtensions() },
      };
    }
    if (!id) throw new Error('缺少扩展 ID');
    const bundle = storage.getManagedExtensionAssets(id);
    if (!bundle) {
      return { isError: true, content: [{ type: 'text', text: `找不到托管扩展: ${id}` }] };
    }
    const text = assetKind === 'css' ? bundle.css : bundle.js;
    const start = offset ?? 0;
    const size = chunkSize ?? 196608;
    const end = Math.min(start + size, text.length);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ok: true,
        id: bundle.info.id,
        assetKind: assetKind ?? 'js',
        chunk: text.slice(start, end),
        next: end < text.length ? end : null,
        totalLength: text.length,
      },
    };
  },
);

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
    const bootLock = readUpdateLock(storage.rootDir);
    if (!isUpdateWorkerRunning(bootLock)) void recoverInterruptedInstall().catch(() => {});
  } catch {
    // fail-open: interrupted-install recovery is best-effort
  }

  let stopping = false;
  const stopBackgroundServices = () => {
    stopping = true;
    imRelayManager.stop();
    void companionWebManager.stop();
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
