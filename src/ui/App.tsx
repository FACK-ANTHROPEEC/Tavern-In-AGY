import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App } from '@modelcontextprotocol/ext-apps';
import { readerArrowAction } from './reader-arrows';
import * as zod4 from 'zod4';
import * as lodash from 'lodash-es';
import * as jsYaml from 'js-yaml';
import type {
  ImBridgeConfig,
  ImQueuedInboundMessage,
  ImTargetRef,
  ManagedExtensionInfo,
  ManagedExtensionUpdateCheck,
  MemoryPluginConfig,
  PromptPaddingConfig,
  RegexScript,
  RewriteEngineSettings,
  SensitiveWordFilterConfig,
  ScriptInjectedPrompt,
  TavernHelperScript,
  TavernHelperScriptButton,
  UserPersonaChange,
} from '../core/types';
import { UserPersonas, type PersonaSnapshot } from './UserPersonas';
import { CharacterCardLibrary } from './CharacterCardLibrary';
import { ImBridgeSettings, type ImBridgeStatusSummary } from './ImBridgeSettings';
import { CompanionWebSettings } from './CompanionWebSettings';
import { CompanionMobileHeader, CompanionMobileToast } from './CompanionMobileChrome';
import {
  CompanionAppClient,
  consumeHashPairCode,
  getCompanionBootMeta,
  isCompanionWebMode,
} from './companion-client';
import type { CompanionWebConfig, CompanionWebStatusSummary } from '../core/types';
import {
  PeriodicAnalyzerSettings,
  SharedExecutorSettings,
  type AnalyzerStatusSummary,
} from './PeriodicAnalyzerSettings';
import {
  TableDatabaseSettings,
  type TableDatabaseStatusSummary,
} from './TableDatabaseSettings';
import {
  SensitiveFilterSettings,
  type SensitiveFilterPreviewResult,
} from './SensitiveFilterSettings';
import {
  PromptPaddingSettings,
  type PromptPaddingPreviewResult,
} from './PromptPaddingSettings';
import { RewriteSettings, type RewriteSummary } from './RewriteSettings';
import { ManagedExtensionsSettings } from './ManagedExtensionsSettings';
import {
  createAutoCardUpdaterBridge,
  createResilientPublicReadFetch,
  createStApiFetch,
  executeManagedExtensionModuleGraph,
  resolveEffectiveHostBaseUrl,
  rewriteStInternalModuleScript,
} from './st-api-proxy';
import { createChatApiFetch, type SandboxApiProxy, type SandboxProxyResult } from './sandbox-api-proxy';
import { installWindowExportBridge, type SandboxExportHandler } from './export-bridge';
import {
  extractWorldInfoDisplayIndex,
  normalizeWorldInfoSortOrder,
  readWorldbook,
  sortWorldInfoItems,
  WORLD_INFO_SORT_OPTIONS,
  type NativeWorldInfo,
  type WorldInfoSortOrder,
  type WorldbookTarget,
} from './world-info';
import { createWorldbookWriteQueue } from './worldbook-write-queue';
import { stableStringify } from './stable-json';
import { callAppTool, type AppRpcClient } from './app-rpc';
import { UpdateAboutCard, UpdateBanner, UpdateProgressNotice } from './UpdatePanel';
import {
  blockingActivityItems,
  describeInstallStatus,
  describeUpdateStatus,
  isInstallInProgress,
  isMajorVersionChange,
  isUpdateSnapshotStale,
  resolveUpdateStatus,
  warningActivityItems,
  type UpdateActivityItem,
  type UpdateChannel,
  type UpdateInstallState,
  type UpdateSnapshot,
} from './update-view';
import { createContextEventSource, createFunctionToolRegistry, ST_EVENT_TYPES } from './st-context';
import { countStoryFloors, resolveMemoryPluginConfig, splitTurnsByRecentFloors } from '../core/memory-engine';
import { applyRegexScripts } from '../core/regex-engine';
import { MvuTreeView } from './MvuTreeView';
import { TavernFrontendHost, type CardFrontendPayload } from './TavernFrontendHost';
import { MvuZodRuntimeHost, type MvuZodRuntimeHandle } from './MvuZodRuntimeHost';
import { FloorRenderer } from './FloorRenderer';
import { loadFrontendWithScriptCache, type HelperScriptCache } from './helper-script-cache';
import { GlobalHelperManager, prepareGlobalHelperImport } from './GlobalHelperManager';
import { RegexManager, type RegexImportMode, type RegexMutation, type RegexSummary } from './RegexManager';
import { ExternalWorldbookEditor } from './ExternalWorldbookEditor';
import { EmbeddedWorldbookEntryEditor } from './WorldbookEntryEditor';
import { isRegexImportJson, parseRegexImportJson } from '../core/regex-parser';
import { StoryFloor } from './StoryFloor';
import { preferredPanelHeight } from './panel-height';
import { buildChatRows, type ChatRowTarget } from './chat-rows';
import {
  ensureHostJQuery,
  isProseBeautifierScript,
  type SandboxHelperControlHandler,
  type SandboxMessageMutator,
  type SandboxMessageOp,
  type SandboxMessageResult,
  type SandboxScopedVariables,
  type SandboxStatUpdate,
  reloadSandboxDefaults,
  type SandboxWorldbookEntry,
} from './sandbox-shim';
import { unpackCharacterCardPng } from './png-unpack';

if (typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  w.__TAVERN_ZOD4__ = zod4;
  w.__TAVERN_RELOAD_DEFAULTS__ = reloadSandboxDefaults;
  w.__TAVERN_LODASH__ = lodash;
  w.__TAVERN_YAML__ = {
    ...jsYaml,
    parse: jsYaml.load,
    stringify: jsYaml.dump,
  };
}

const ST_POPUP_TYPE = {
  TEXT: 1,
  CONFIRM: 2,
  INPUT: 3,
  DISPLAY: 4,
  CROP: 5,
} as const;

const ST_POPUP_RESULT = {
  AFFIRMATIVE: 1,
  NEGATIVE: 0,
  CANCELLED: null,
} as const;

function extractPopupMessageText(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') {
    if (/<[a-z][\s\S]*>/i.test(content) && typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(
          content.replace(/<br\s*\/?>/gi, '\n'),
          'text/html',
        );
        const txt = doc.body?.textContent?.trim();
        if (txt) return txt;
      } catch {
        // fall back to raw string
      }
    }
    return content;
  }
  if (typeof Node !== 'undefined' && content instanceof Node) {
    return content.textContent?.trim() ?? '';
  }
  if (typeof content === 'object') {
    const jqLike = content as { text?: () => unknown; 0?: unknown };
    if (typeof jqLike.text === 'function') {
      const t = jqLike.text();
      if (typeof t === 'string') return t.trim();
    }
    if (typeof Node !== 'undefined' && jqLike[0] instanceof Node) {
      return (jqLike[0] as Node).textContent?.trim() ?? '';
    }
  }
  return String(content);
}

function hostUuidv4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function hostTranslateTag(strings: TemplateStringsArray | string, ...vals: unknown[]): string {
  return typeof strings === 'string' ? strings : String.raw({ raw: strings }, ...vals);
}

const ST_ARGUMENT_TYPE = {
  STRING: 'string',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  LIST: 'list',
  RANGE: 'range',
  SUBCOMMAND: 'subcommand',
  VARIABLE_NAME: 'variable_name',
  CLOSURE: 'closure',
  DICTIONARY: 'dictionary',
} as const;

interface HostSlashCommandObject {
  name: string;
  aliases?: string[];
  callback?: (namedArgs: Record<string, unknown>, unnamedArgs: unknown) => unknown;
  helpString?: string;
  [key: string]: unknown;
}

function createHostSlashCommandRegistry() {
  const commands: Record<string, HostSlashCommandObject> = {};
  const SlashCommand = {
    fromProps(props: HostSlashCommandObject): HostSlashCommandObject {
      return { ...props };
    },
  };
  const SlashCommandArgument = {
    fromProps(props: Record<string, unknown>): Record<string, unknown> {
      return { ...props };
    },
  };
  const SlashCommandNamedArgument = {
    fromProps(props: Record<string, unknown>): Record<string, unknown> {
      return { ...props };
    },
  };
  const addCommandObject = (cmd: HostSlashCommandObject) => {
    if (!cmd || typeof cmd.name !== 'string' || !cmd.name.trim()) return;
    commands[cmd.name] = cmd;
    if (Array.isArray(cmd.aliases)) {
      for (const alias of cmd.aliases) {
        if (typeof alias === 'string' && alias.trim()) {
          commands[alias] = cmd;
        }
      }
    }
  };
  const removeCommand = (name: string) => {
    if (!name || !(name in commands)) return;
    const target = commands[name];
    delete commands[name];
    for (const [k, v] of Object.entries(commands)) {
      if (v === target) delete commands[k];
    }
  };
  const registerSlashCommand = (
    name: string,
    callback: (namedArgs: Record<string, unknown>, unnamedArgs: unknown) => unknown,
    aliases: string[] = [],
    helpString = '',
  ) => {
    addCommandObject({ name, callback, aliases, helpString });
  };
  const SlashCommandParser = {
    commands,
    addCommandObject,
    removeCommand,
  };
  return {
    ARGUMENT_TYPE: ST_ARGUMENT_TYPE,
    SlashCommand,
    SlashCommandArgument,
    SlashCommandNamedArgument,
    SlashCommandParser,
    registerSlashCommand,
  };
}

function ensureHostDomCompatShims(): void {
  if (typeof window === 'undefined') return;
  ensureHostJQuery();
  type HostJQueryStatic = {
    fn?: Record<string, unknown>;
    ajaxTransport?: (
      dataType: string,
      handler: (options: {
        url?: string;
        type?: string;
        headers?: Record<string, string>;
      }) =>
        | {
            send: (
              reqHeaders: Record<string, string>,
              completeCallback: (
                status: number,
                statusText: string,
                responses?: Record<string, unknown>,
                headers?: string,
              ) => void,
            ) => void;
            abort: () => void;
          }
        | undefined,
    ) => void;
    __tavernExtTransportInstalled?: boolean;
  };
  const host = window as unknown as {
    jQuery?: HostJQueryStatic;
    $?: HostJQueryStatic;
    toastr?: Record<string, unknown>;
  };
  for (const jq of [host.jQuery, host.$]) {
    if (jq && jq.fn) {
      for (const pluginName of ['sortable', 'draggable', 'resizable'] as const) {
        if (typeof jq.fn[pluginName] !== 'function') {
          jq.fn[pluginName] = function jqueryUiNoop(this: unknown) {
            return this;
          };
        }
      }
    }
    if (jq && typeof jq.ajaxTransport === 'function' && !jq.__tavernExtTransportInstalled) {
      jq.__tavernExtTransportInstalled = true;
      jq.ajaxTransport('+script +*', (options) => {
        const rawUrl = String(options?.url ?? '').trim();
        const normalized = rawUrl.replace(/^(?:\.\/)+/, '');
        let isExtAsset = /^\/?scripts\/extensions\//i.test(normalized);
        if (!isExtAsset) {
          const fullMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):\/\/([^/?#]*)(\/[^?#]*)/.exec(normalized);
          if (fullMatch && /^\/scripts\/extensions\//i.test(fullMatch[3])) {
            const scheme = fullMatch[1].toLowerCase();
            const authority = fullMatch[2].toLowerCase();
            if ((scheme === 'https' || scheme === 'http') && authority === 'tavern.local') {
              isExtAsset = true;
            } else {
              try {
                const base = new URL(
                  resolveEffectiveHostBaseUrl(
                    document.baseURI,
                    typeof window.origin === 'string' ? window.origin : undefined,
                  ),
                );
                isExtAsset =
                  `${scheme}://${authority}` === base.origin.toLowerCase() ||
                  (`${scheme}:` === base.protocol.toLowerCase() &&
                    authority === base.host.toLowerCase());
              } catch {
                // ignore unparseable document.baseURI
              }
            }
          }
        }
        if (!isExtAsset) return undefined;

        let controller: AbortController | null = null;
        return {
          send(reqHeaders, complete) {
            controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            void window
              .fetch(rawUrl, {
                method: options.type || 'GET',
                headers: reqHeaders,
                signal: controller?.signal,
              })
              .then(async (res) => {
                const text = await res.text();
                const contentType = res.headers.get('Content-Type') || '';
                complete(
                  res.status,
                  res.statusText || (res.ok ? 'OK' : 'Error'),
                  { text },
                  contentType ? `Content-Type: ${contentType}` : '',
                );
              })
              .catch((err) => {
                if (controller?.signal.aborted) return;
                complete(
                  500,
                  err instanceof Error ? err.message : 'Extension Asset Fetch Error',
                );
              });
          },
          abort() {
            controller?.abort();
          },
        };
      });
    }
  }
  if (!host.toastr) {
    const noopToast = () => undefined;
    try {
      Object.defineProperty(host, 'toastr', {
        value: {
          info: noopToast,
          success: noopToast,
          warning: noopToast,
          error: noopToast,
          clear: noopToast,
          remove: noopToast,
          options: {},
        },
        writable: true,
        configurable: true,
      });
    } catch {
      // ignore if non-configurable
    }
  }
}

const ST_COMPAT_IMAGE_RE =
  /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;

function extractLatestImageUrls(text: string): string[] {
  const urls: string[] = [];
  if (!text) return urls;
  ST_COMPAT_IMAGE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ST_COMPAT_IMAGE_RE.exec(text))) {
    const url = (match[1] || match[2] || '').trim();
    if (/^(?:https?:\/\/|\/\/|blob:|data:image\/(?:png|webp|jpe?g|avif);)/i.test(url)) urls.push(url);
  }
  return urls;
}

interface EmbeddedLoreEntrySummary {
  entryKey?: string;
  uid: string;
  comment: string;
  keys: string[];
  constant: boolean;
  enabled: boolean;
  order: number;
  displayIndex?: number;
}

interface HelperScriptSummary extends Pick<TavernHelperScript, 'id' | 'button'> {
  index: number;
  name: string;
  enabled: boolean;
  charLength: number;
}

interface CardSummary {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  allGreetings?: string[];
  activeGreetingIndex?: number;
  renderedOpening?: string;
  tags: string[];
  /** Full card fields for the ACTIVE card only, consumed by in-floor sandbox widgets. */
  charData?: CardFrontendPayload['charData'];
  avatarDataUrl?: string;
  avatarSize?: number;
  importedAt?: string;
  avatar?: string;
  hasEmbeddedLorebook: boolean;
  embeddedLorebookName?: string;
  charWorldbookName?: string;
  embeddedLorebookCount: number;
  embeddedLorebookEntries?: EmbeddedLoreEntrySummary[];
  hasFrontendHtml?: boolean;
  hasHelperScripts?: boolean;
  regexScripts?: RegexSummary[];
  regexRevision?: string;
  helperScripts?: HelperScriptSummary[];
}

interface PresetPromptSummary {
  identifier: string;
  name: string;
  role: string;
  enabled: boolean;
  marker: boolean;
  isSectionHeader: boolean;
  charLength: number;
}

interface PresetSummary {
  id: string;
  name: string;
  regexCount: number;
  samplingMeta: Record<string, unknown>;
  prompts: PresetPromptSummary[];
  regexScripts?: RegexSummary[];
  regexRevision?: string;
  helperScripts?: HelperScriptSummary[];
}

interface LorebookSummary {
  id: string;
  name: string;
  entryCount: number;
  constantCount: number;
  scanDepth: number;
  tokenBudget: number;
}

interface LiveState {
  location: string;
  timeOfDay: string;
  mood: string;
  outfit: string;
  affection: number;
  inventory: string[];
  activeGoals: string[];
  summary: string;
}

interface WaveOption {
  label: string;
  category: string;
  text: string;
}

interface StoryTurnItem {
  userOnly?: true;
  turnId: string;
  index: number;
  userMessage?: string;
  userName?: string;
  narrative: string;
  displayNarrative?: string;
  memorySummary?: string;
  statsSnapshot?: {
    location?: string;
    mood?: string;
    outfit?: string;
    affection?: number;
  };
  createdAt: string;
}

interface ChatSlotSummary {
  slotId: string;
  storyKey: string;
  label: string;
  turnCount: number;
  updatedAt: string;
}

interface HistoryPage {
  turns: StoryTurnItem[];
  earlierFloorCount: number;
}

interface TavernConfig {
  enabled: boolean;
  allowExternalApiProxy?: boolean;
  allowHostDomHelperMount?: boolean;
  userName: string;
  userPersona: string;
  legacyUserName?: string;
  activeCardId: string | null;
  activePresetId: string | null;
  activeLorebookIds: string[];
  cooldownTurns: number;
  postHistoryRefreshInterval: number;
  enablePostHistoryInjection: boolean;
  statelessPerTurn?: boolean;
  directorMode?: boolean;
  directorSubagentType?: 'self' | 'story-writer' | 'story-writer-enhanced';
  writerCommitMode?: 'mcp_tool' | 'plain_text_stop_hook';
  writerModel?: 'flash' | 'flash_lite' | 'pro' | 'inherit';
  writerLeaseMaxTurns?: number;
  writerLeaseMaxContextTokens?: number;
  enhancedSubagentAcknowledged?: boolean;
  uiScale?: number;
  proseFontSize?: number;
  proseLineHeight?: number;
  maxReadingWidth?: number;
  enableRegexBeautify?: boolean;
  unknownTagMode?: 'fold' | 'keep' | 'hide';
  authorsNote?: string;
  authorsNoteEnabled?: boolean;
  visibleFloorLimit?: number;
  memoryPlugin?: MemoryPluginConfig;
  sensitiveWordFilter?: SensitiveWordFilterConfig;
  promptPadding?: PromptPaddingConfig;
  rewriteEngine?: RewriteEngineSettings;
  imBridge?: ImBridgeConfig;
  companionWeb?: CompanionWebConfig;
  lorebookSettings?: Record<string, unknown>;
}

interface BootstrapData {
  pendingSwipe?: string;
  swipe?: { changed: boolean; prompt?: string; index?: number; count?: number };
  earlierFloorCount?: number;
  chatVariables?: Record<string, unknown>;
  statBeforePreview?: Record<string, unknown>;
  panelPreview?: true;
  rpRelayToken?: string;
  addedResourceOrigins?: string[];
  config: TavernConfig;
  cards: CardSummary[];
  presets: PresetSummary[];
  lorebooks: LorebookSummary[];
  sessionState: LiveState;
  statData?: Record<string, unknown>;
  scopedVariables?: SandboxScopedVariables;
  latestOptions: WaveOption[];
  storyTurns: StoryTurnItem[];
  chatSlots?: ChatSlotSummary[];
  activeChatSlot?: string;
  storyRevision?: string;
  globalRegexScripts?: RegexSummary[];
  globalRegexRevision?: string;
  globalHelperScripts?: Array<HelperScriptSummary & { id: string; contentHash: string }>;
  activeDisplayRegexScripts?: RegexScript[];
  imBridgeStatus?: ImBridgeStatusSummary;
  companionWebStatus?: CompanionWebStatusSummary;
  analyzerStatus?: AnalyzerStatusSummary;
  tableDbStatus?: TableDatabaseStatusSummary;
  rewriteSummary?: RewriteSummary;
  managedExtensions?: ManagedExtensionInfo[];
  globalWorldbookNames?: string[];
  chatWorldbookName?: string | null;
  lorebookSettings?: Record<string, unknown>;
  dataDir: string;
  versionInfo?: {
    runtimeVersion: string;
    manifestVersion?: string;
  };
  updateInfo?: UpdateSnapshot;
}

interface InstallUpdateResponse {
  status: 'preparing' | 'busy' | 'version-changed';
  version?: string;
  attemptId?: string;
  items?: UpdateActivityItem[];
  updateInfo?: UpdateSnapshot;
}

const UI_VERSION = '0.14.5';

export const UPLOAD_CHUNK_SIZE = 64 * 1024;
export const UPLOAD_CHUNK_CONCURRENCY = 4;
export const MAX_UPLOAD_TOTAL_BYTES = 384 * 1024 * 1024;
export const CHAT_HISTORY_IMPORT_TIMEOUT_MS = 600_000;

function computeUtf8ByteLengthZeroCopy(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function normalizeAppToolTimeout(timeout?: number): { timeout: number } | undefined {
  return typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0
    ? { timeout }
    : undefined;
}

export function resolveImportedChatTurnCount(
  ok: Pick<BootstrapData, 'activeChatSlot' | 'chatSlots' | 'storyTurns'>,
): number {
  const activeSlotId = ok.activeChatSlot || 'default';
  const activeSlot = ok.chatSlots?.find((slot) => slot.slotId === activeSlotId);
  return activeSlot?.turnCount ?? ok.storyTurns?.length ?? 0;
}

/**
 * Splits a string into UTF-16 index ranges of at most `chunkSize` code units without
 * splitting valid UTF-16 surrogate pairs across chunk boundaries (which would otherwise be
 * corrupted to U+FFFD by UTF-8 JSON intermediaries such as Go's `encoding/json`).
 */
export function buildUploadChunkRanges(
  text: string,
  chunkSize = UPLOAD_CHUNK_SIZE,
): Array<[number, number]> {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const ranges: Array<[number, number]> = [];
  for (let offset = 0; offset < text.length; ) {
    let end = Math.min(offset + safeSize, text.length);
    if (end - offset > 1 && end < text.length) {
      const lastCode = text.charCodeAt(end - 1);
      const nextCode = text.charCodeAt(end);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff && nextCode >= 0xdc00 && nextCode <= 0xdfff) {
        end -= 1;
      }
    }
    ranges.push([offset, end]);
    offset = end;
  }
  return ranges;
}

export async function stageUploadTextWithApp(
  app: AppRpcClient,
  text: string,
  label: string,
  onStatus: (msg: string) => void,
  opts?: { chunkSize?: number; concurrency?: number; uploadId?: string; maxBytes?: number },
): Promise<{ jsonText?: string; uploadId?: string } | null> {
  const maxBytes = opts?.maxBytes ?? MAX_UPLOAD_TOTAL_BYTES;
  if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0) {
    // Fast-path: UTF-8 byte length is always in [text.length, text.length * 3], so only
    // scan when the file could actually exceed `maxBytes` (zero extra buffer allocation).
    const exceeds =
      text.length > maxBytes ||
      (text.length * 3 > maxBytes && computeUtf8ByteLengthZeroCopy(text) > maxBytes);
    if (exceeds) {
      const limitMiB = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
      onStatus(`上传失败: ${label}超过 ${limitMiB} MiB 安全上限，请拆分后再导入`);
      return null;
    }
  }
  const chunkSize = Math.max(1, Math.floor(opts?.chunkSize ?? UPLOAD_CHUNK_SIZE));
  if (text.length <= chunkSize) {
    return { jsonText: text };
  }
  const ranges = buildUploadChunkRanges(text, chunkSize);
  const totalChunks = ranges.length;
  const uploadId =
    opts?.uploadId ?? `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const concurrency = Math.max(
    1,
    Math.min(Math.floor(opts?.concurrency ?? UPLOAD_CHUNK_CONCURRENCY), totalChunks),
  );
  let nextIndex = 0;
  let completedChunks = 0;
  let failureMessage: string | null = null;
  // Track only currently in-flight chunk controllers: MCP SDK's Protocol.request never removes
  // abort listeners on completion, so sharing a single AbortController across thousands of chunks
  // leaks every chunk closure and blasts spurious `notifications/cancelled` frames on error.
  const inFlightControllers = new Set<AbortController>();

  const abortInFlight = () => {
    for (const controller of inFlightControllers) {
      controller.abort();
    }
    inFlightControllers.clear();
  };

  onStatus(`正在分片上传${label} (0/${totalChunks})...`);

  const uploadWorker = async (): Promise<void> => {
    while (!failureMessage) {
      const chunkIndex = nextIndex++;
      if (chunkIndex >= totalChunks) return;
      const [start, end] = ranges[chunkIndex];
      const slice = text.slice(start, end);
      const chunkController = new AbortController();
      inFlightControllers.add(chunkController);
      try {
        const res = await callAppTool(
          app,
          'story_app_upload_chunk',
          {
            uploadId,
            chunkIndex,
            totalChunks,
            data: slice,
          },
          { signal: chunkController.signal },
        );
        inFlightControllers.delete(chunkController);
        if (res?.isError) {
          const errText =
            (res.content ?? [])
              .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
              .filter(Boolean)
              .join(' ') || '分片上传失败';
          if (!failureMessage) {
            failureMessage = `上传失败: ${errText}`;
            abortInFlight();
          }
          return;
        }
        completedChunks += 1;
        if (!failureMessage) {
          onStatus(`正在分片上传${label} (${completedChunks}/${totalChunks})...`);
        }
      } catch (err) {
        inFlightControllers.delete(chunkController);
        if (!failureMessage) {
          failureMessage = `分片上传失败 (${chunkIndex + 1}/${totalChunks}): ${String(err)}`;
          abortInFlight();
        }
        return;
      } finally {
        inFlightControllers.delete(chunkController);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => uploadWorker()));
  if (failureMessage) {
    onStatus(failureMessage);
    return null;
  }
  return { uploadId };
}

type TabKey = 'chat' | 'personas' | 'cards' | 'presets' | 'lorebooks' | 'memory' | 'state';
type RegexScope = 'global' | 'preset' | 'card';

interface RegexTarget {
  scope: RegexScope;
  targetId?: string;
}

interface PendingRegexImport extends RegexTarget {
  fileName: string;
  jsonText: string;
  count: number;
}

/**
 * Hard cap for a single persisted scoped-variable bucket. Protects `sessions/default.json`
 * from being inflated by base64 blobs, battle logs, or runaway tick state. 256 KB is far above
 * anything a normal card stores in chat/script scope, and far below anything that would make the
 * full-file `saveSession` rewrite hurt.
 */
const MAX_SCOPED_VARS_JSON_CHARS = 256_000;
/** Warn once per bucket so a per-tick writer cannot flood the console. */
const scopedOversizeWarned = new Set<string>();

export function AppView() {
  const companionMode = isCompanionWebMode();
  const appRef = useRef<App | CompanionAppClient | null>(null);
  const [companionDesktopOnline, setCompanionDesktopOnline] = useState<boolean>(
    () => getCompanionBootMeta()?.desktopRelayOnline ?? true,
  );
  const [companionNeedsPair, setCompanionNeedsPair] = useState<boolean>(false);
  const [companionPairError, setCompanionPairError] = useState<string>('');
  const [companionPairDraft, setCompanionPairDraft] = useState<string>('');
  const [companionPairingBusy, setCompanionPairingBusy] = useState<boolean>(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState<boolean>(false);
  const [loadedManagedExtIds, setLoadedManagedExtIds] = useState<string[]>([]);
  const [managedExtErrors, setManagedExtErrors] = useState<Record<string, string>>({});
  const [managedExtUpdateChecks, setManagedExtUpdateChecks] = useState<
    Record<string, ManagedExtensionUpdateCheck>
  >({});
  const managedExtLoadedRef = useRef<Set<string>>(new Set());
  const managedExtLoadingRef = useRef<Set<string>>(new Set());
  const managedExtAttemptedRef = useRef<Set<string>>(new Set());
  const managedExtGraphCleanupsRef = useRef<Map<string, () => void>>(new Map());
  const managedExtMountedRef = useRef(true);
  const hostMountEnabledRef = useRef(false);
  const disposeManagedExtGraphs = useCallback((extId?: string) => {
    if (!extId) {
      for (const cleanup of managedExtGraphCleanupsRef.current.values()) {
        try {
          cleanup();
        } catch {
          // ignore
        }
      }
      managedExtGraphCleanupsRef.current.clear();
      return;
    }
    const cleanup = managedExtGraphCleanupsRef.current.get(extId);
    if (cleanup) {
      try {
        cleanup();
      } catch {
        // ignore
      }
      managedExtGraphCleanupsRef.current.delete(extId);
    }
  }, []);
  const removeManagedExtStyleTags = useCallback((extId?: string) => {
    if (typeof document === 'undefined') return;
    const styles = document.head.querySelectorAll<HTMLStyleElement>(
      'style[data-tavern-managed-ext]',
    );
    styles.forEach((el) => {
      if (!extId || el.dataset.tavernManagedExt === extId) {
        el.remove();
      }
    });
  }, []);
  useEffect(() => {
    managedExtMountedRef.current = true;
    return () => {
      managedExtMountedRef.current = false;
      disposeManagedExtGraphs();
      removeManagedExtStyleTags();
    };
  }, [disposeManagedExtGraphs, removeManagedExtStyleTags]);
  const clearManagedExtAttempted = useCallback((extId?: string) => {
    if (!extId) {
      managedExtAttemptedRef.current.clear();
      return;
    }
    const prefix = `${extId}:`;
    for (const key of Array.from(managedExtAttemptedRef.current)) {
      if (key.startsWith(prefix)) {
        managedExtAttemptedRef.current.delete(key);
      }
    }
  }, []);
  const extensionSettingsRef = useRef<Record<string, unknown>>({
    regex: [],
    regexBinding: {},
    variables: { global: {} },
    prompt_template: {
      enabled: true,
      render_enabled: true,
      generate_enabled: true,
      debug_enabled: false,
      with_context: true,
      preprocess_enabled: true,
      ejs_enabled: true,
    },
  });
  const extSettingsHydratedRef = useRef<boolean>(false);
  const extSettingsReadyRef = useRef<boolean>(false);
  const extSettingsDirtyBeforeReadyRef = useRef<boolean>(false);
  const extSettingsSaveTimerRef = useRef<number | null>(null);
  // SSE can beat the HTTP response that identifies this client's queued send.
  const earlyCompanionFailures = useRef(new Map<string, string>());
  const companionPendingIdRef = useRef<string | null>(null);
  const paneIdRef = useRef<string>(
    (() => {
      const key = 'tavern:relay-pane-id';
      try {
        const existing = window.sessionStorage?.getItem(key)?.trim();
        if (existing) return existing;
      } catch {
        // sessionStorage may be blocked in strict sandboxed frames
      }
      const created =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      try {
        window.sessionStorage?.setItem(key, created);
      } catch {
        // ignore storage errors
      }
      return created;
    })(),
  );
  const rpRelayTokenRef = useRef<string | null>(
    (() => {
      try {
        return window.sessionStorage?.getItem('tavern:rp-relay-token')?.trim() || null;
      } catch {
        return null;
      }
    })(),
  );
  const [relayAuthorized, setRelayAuthorized] = useState<boolean | null>(null);
  const [relayTokenEpoch, setRelayTokenEpoch] = useState<number>(0);
  const floorStatCacheRef = useRef<Map<string, Map<string, Record<string, unknown>>>>(new Map());
  const scopedVarsRef = useRef<SandboxScopedVariables>({
    chat: {},
    character: {},
    preset: {},
    global: {},
    script: {},
  });
  const scopedVarsRevRef = useRef<number>(0);
  const scopedContextKeyRef = useRef<string>('');
  const scopedTargetRef = useRef<{ cardId: string; chatSlot: string; presetId: string }>({
    cardId: 'default',
    chatSlot: 'default',
    presetId: 'default',
  });
  const scopedPersistedJsonRef = useRef<Map<string, string>>(new Map());
  const scopedPendingRef = useRef<
    Map<
      string,
      {
        scope: 'chat' | 'character' | 'preset' | 'global' | 'script';
        scriptId?: string;
        data: Record<string, unknown>;
        json: string;
        target: { cardId: string; chatSlot: string; presetId: string };
      }
    >
  >(new Map());
  const scopedPersistTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerTextRef = useRef<string>('');
  const [data, setData] = useState<BootstrapData | null>(null);
  const [extMenuOpen, setExtMenuOpen] = useState(false);
  const [extMenuHasItems, setExtMenuHasItems] = useState(false);
  const extMenuRef = useRef<HTMLDivElement | null>(null);
  const slashRegistry = useMemo(createHostSlashCommandRegistry, []);
  const latestDataForProxyRef = useRef<BootstrapData | null>(null);
  latestDataForProxyRef.current = data;
  const [tab, setTab] = useState<TabKey>('chat');
  const [cardLibraryEpoch, setCardLibraryEpoch] = useState(0);
  const [cardAvatarRefresh, setCardAvatarRefresh] = useState(0);
  const loadCardAvatars = useCallback(async (ids: string[], signal: AbortSignal) => {
    const app = appRef.current;
    if (!app) return [];
    const response = await callAppTool(app, 'story_app_card_avatars', { ids }, { signal });
    const result = response.structuredContent as { avatars?: Array<{ id: string; dataUrl: string }> } | undefined;
    return response.isError ? [] : result?.avatars ?? [];
  }, []);
  // A player can leave the card tab before a star write returns. Make the
  // reopened shelf wait for that write rather than displaying an old snapshot.
  const favoriteWriteTail = useRef<Promise<void>>(Promise.resolve());
  const requestCardFavorites = useCallback((change?: { id: string; favorite: boolean }, signal?: AbortSignal) => {
    const work = favoriteWriteTail.current.then(async () => {
      signal?.throwIfAborted();
      const app = appRef.current;
      if (!app) throw new Error('插件尚未连接');
      const response = await callAppTool(app, 'story_app_card_favorites', change ? { change } : {}, { signal });
      const data = response.structuredContent as { favoriteIds?: string[] } | undefined;
      if (response.isError || !Array.isArray(data?.favoriteIds)) {
        throw new Error(response.content.find((item) => item.type === 'text')?.text || '无法读取角色卡收藏');
      }
      return data.favoriteIds;
    });
    if (change) favoriteWriteTail.current = work.then(() => undefined, () => undefined);
    return work;
  }, []);
  const [memorySubTab, setMemorySubTab] = useState<'window' | 'table_db' | 'plot_planner'>('window');
  const [stateSubTab, setStateSubTab] = useState<'overview' | 'appearance' | 'text' | 'runtime' | 'extensions' | 'connect' | 'about'>('overview');
  const [personaRefresh, setPersonaRefresh] = useState(0);
  const requestPersonas = useCallback(async (change?: UserPersonaChange, revision?: string) => {
    const app = appRef.current;
    if (!app) throw new Error('面板尚未连接');
    const res = await callAppTool(app, 'story_app_user_personas', change ? { change, revision } : {});
    if (res.isError) throw new Error(res.content.find(c => c.type === 'text')?.text || '读取人设失败');
    const snapshot = res.structuredContent as unknown as PersonaSnapshot;
    if (!snapshot.profiles.some(p => p.id === snapshot.activeId)) throw new Error('未找到当前玩家');
    return snapshot;
  }, []);
  const onPersonaSnapshot = useCallback((snapshot: PersonaSnapshot) => {
    const active = snapshot.profiles.find(p => p.id === snapshot.activeId);
    if (!active) return;
    setData(prev => prev && ({
      ...prev,
      config: { ...prev.config, userName: active.name, userPersona: active.description, legacyUserName: snapshot.legacyUserName },
    }));
  }, []);
  const [statusMsg, setStatusMsg] = useState<string>('正在连接 TavernInAGY 本地引擎...');
  const [helperNotice, setHelperNotice] = useState('');
  const noticeDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (helperNotice && noticeDialog.current && !noticeDialog.current.open) noticeDialog.current.showModal();
  }, [helperNotice]);
  const [scriptModal, setScriptModal] = useState<{
    kind: 'confirm' | 'prompt' | 'notice';
    message: string;
    asyncResolve: (val: unknown) => void;
  } | null>(null);
  const [scriptPromptDraft, setScriptPromptDraft] = useState('');
  const scriptModalDialog = useRef<HTMLDialogElement>(null);
  const activeScriptModalRef = useRef<typeof scriptModal>(null);
  activeScriptModalRef.current = scriptModal;
  const openOrReplaceScriptModal = useCallback(
    (
      next: {
        kind: 'confirm' | 'prompt' | 'notice';
        message: string;
        asyncResolve: (val: unknown) => void;
      } | null,
    ) => {
      setScriptModal((prev) => {
        if (prev && prev !== next) {
          prev.asyncResolve(
            prev.kind === 'prompt'
              ? ST_POPUP_RESULT.CANCELLED
              : prev.kind === 'notice'
                ? ST_POPUP_RESULT.AFFIRMATIVE
                : ST_POPUP_RESULT.NEGATIVE,
          );
        }
        return next;
      });
    },
    [],
  );
  useEffect(() => {
    const dialog = scriptModalDialog.current;
    if (scriptModal && dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
  }, [scriptModal]);
  useEffect(() => {
    return () => {
      const pending = activeScriptModalRef.current;
      if (pending) {
        pending.asyncResolve(
          pending.kind === 'prompt'
            ? ST_POPUP_RESULT.CANCELLED
            : pending.kind === 'notice'
              ? ST_POPUP_RESULT.AFFIRMATIVE
              : ST_POPUP_RESULT.NEGATIVE,
        );
      }
    };
  }, []);
  const [enhancedConfirmOpen, setEnhancedConfirmOpen] = useState(false);
  const [enhancedConfirmBusy, setEnhancedConfirmBusy] = useState(false);
  const [subagentSwitching, setSubagentSwitching] = useState(false);
  const enhancedConfirmDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (enhancedConfirmOpen && enhancedConfirmDialog.current && !enhancedConfirmDialog.current.open) {
      enhancedConfirmDialog.current.showModal();
    }
  }, [enhancedConfirmOpen]);
  const [presetSearch, setPresetSearch] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const readOnly = false;
  const [hostCanMessage, setHostCanMessage] = useState(false);
  const canMessage = hostCanMessage;
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [editingOpening, setEditingOpening] = useState<boolean>(false);
  const [editingOpeningDraft, setEditingOpeningDraft] = useState<string>('');
  const [extraFloors, setExtraFloors] = useState(0);
  const [earlierPage, setEarlierPage] = useState<HistoryPage | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const historyRequest = useRef<symbol | null>(null);
  const [showSavedOpening, setShowSavedOpening] = useState(false);
  const [composerText, setComposerText] = useState<string>('');
  const [pendingSend, setPendingSend] = useState<string | null>(null);
  const sendingRef = useRef<boolean>(false);
  const pendingBaseLastTurnIdRef = useRef<string | null>(null);
  const [cardFrontend, setCardFrontend] = useState<{ signature: string; payload: CardFrontendPayload } | null>(null);
  const helperScriptCache = useRef<HelperScriptCache>(new Map());
  const [frontendRetry, setFrontendRetry] = useState(0);
  const runtimeRef = useRef<MvuZodRuntimeHandle>(null);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const frontendRef = useRef<CardFrontendPayload | null>(null);
  const callToolRef = useRef<
    ((
      name: string,
      args: Record<string, unknown>,
      options?: { throwOnError?: boolean; timeout?: number },
    ) => Promise<BootstrapData | undefined>) | null
  >(null);
  const collectAvailableWorldbookNames = useCallback((overrideData?: BootstrapData | null): string[] => {
    const curData = overrideData ?? latestDataForProxyRef.current;
    const curFrontend = frontendRef.current;
    const names = new Set<string>();
    const add = (value: string | null | undefined) => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (trimmed) names.add(trimmed);
    };
    if (curData) {
      const curCard = curData.config.activeCardId
        ? curData.cards.find((c) => c.id === curData.config.activeCardId) ?? null
        : null;
      if (curCard?.hasEmbeddedLorebook) add(curCard.embeddedLorebookName);
      add(curCard?.charWorldbookName);
      for (const name of curData.globalWorldbookNames ?? []) add(name);
      add(curData.chatWorldbookName);
      for (const lb of curData.lorebooks ?? []) add(lb.name);
    }
    if (!overrideData) {
      for (const name of curFrontend?.worldbookNames ?? []) add(name);
      add(curFrontend?.charWorldbookName);
    }
    return Array.from(names);
  }, []);
  const syncWorldbookNamesState = useCallback(
    (names?: string[], globalNames?: string[]) => {
      const nextNames = Array.isArray(names) ? names : undefined;
      const nextGlobal = Array.isArray(globalNames) ? globalNames : undefined;
      if (!nextNames && !nextGlobal) return;
      if (frontendRef.current) {
        frontendRef.current = {
          ...frontendRef.current,
          ...(nextNames ? { worldbookNames: nextNames } : {}),
          ...(nextGlobal ? { globalWorldbookNames: nextGlobal } : {}),
        };
      }
      setCardFrontend((prev) =>
        prev
          ? {
              ...prev,
              payload: {
                ...prev.payload,
                ...(nextNames ? { worldbookNames: nextNames } : {}),
                ...(nextGlobal ? { globalWorldbookNames: nextGlobal } : {}),
              },
            }
          : prev,
      );
      if (nextNames) {
        runtimeRef.current?.syncWorldbookNames?.(nextNames, nextGlobal);
      } else if (nextGlobal) {
        runtimeRef.current?.syncWorldbookNames?.(collectAvailableWorldbookNames(), nextGlobal);
      }
    },
    [collectAvailableWorldbookNames],
  );
  const swiping = useRef(false);
  const selectingGreeting = useRef(false);
  const [rollingBack, setRollingBack] = useState(false);
  const pendingUserTextRef = useRef<string | null>(null);
  const submissionIdRef = useRef<string | null>(null);
  const [buttonOverrides, setButtonOverrides] = useState(() => new Map<string, TavernHelperScriptButton[]>());
  const [newOrigins, setNewOrigins] = useState<string[]>([]);
  const [pendingProxySetting, setPendingProxySetting] = useState<boolean | null>(null);
  const proxyScope = JSON.stringify([data?.config.activeCardId, data?.activeChatSlot]);
  const generationSequence = useRef(0);
  const [generationReceipt, setGenerationReceipt] = useState<{
    scope: string; time: string; status?: number; excerpt: string;
  } | null>(null);
  const eventSource = useMemo(createContextEventSource, []);
  const completionSettingsPresetIdRef = useRef<string | null | undefined>(undefined);
  const completionSettingsRef = useRef<Record<string, unknown>>({
    preset_settings_openai: 'Default',
    prompts: [],
    prompt_order: [
      { character_id: 100000, order: [] },
      { character_id: 100001, order: [] },
    ],
    extensions: { regex_scripts: [] },
  });
  const toolRegistry = useMemo(() => createFunctionToolRegistry(() => completionSettingsRef.current), []);
  const worldbookCacheRef = useRef(new Map<string, Promise<unknown>>());
  const handleButtonsSync = useCallback((id: string, buttons: TavernHelperScriptButton[]) => {
    setButtonOverrides(previous => new Map(previous).set(id, buttons));
  }, []);
  const [worldInfoSortOrder, setWorldInfoSortOrder] = useState<WorldInfoSortOrder>(() => {
    try {
      return normalizeWorldInfoSortOrder(window.localStorage.getItem('tavern:worldInfoSortOrder'));
    } catch {
      return 'default';
    }
  });
  const [scriptWorldInfoSort, setScriptWorldInfoSort] = useState<{ value?: string; disabled?: boolean } | null>(null);
  const handleWorldInfoSortSync = useCallback((sync: { value?: string; disabled?: boolean } | null) => {
    setScriptWorldInfoSort(sync);
  }, []);
  const effectiveWorldInfoSortOrder = scriptWorldInfoSort?.value
    ? normalizeWorldInfoSortOrder(scriptWorldInfoSort.value)
    : worldInfoSortOrder;
  const worldInfoSortLocked = Boolean(scriptWorldInfoSort?.disabled);
  const handleApiProxy = useCallback<SandboxApiProxy>(async (mode, payload, signal) => {
    const sequence = mode === 'generate' ? ++generationSequence.current : undefined;
    if (sequence !== undefined) setGenerationReceipt(null);
    let response: SandboxProxyResult | undefined;
    try {
      const result = appRef.current
        ? await callAppTool(
            appRef.current,
            'story_app_proxy_chat_api',
            { mode, payload },
            { timeout: mode === 'generate' ? 185_000 : (mode === 'embeddings' || mode === 'rerank' ? 65_000 : 35_000), signal },
          )
        : undefined;
      const value = result?.structuredContent as SandboxProxyResult | undefined;
      if (!result?.isError && value && Number.isInteger(value.status)) response = value;
    } finally {
      if (sequence === generationSequence.current) {
        const body = response?.body as { choices?: Array<{ message?: { content?: unknown }; text?: string }> } | null;
        const choice = body?.choices?.[0];
        const content = choice?.message?.content ?? choice?.text;
        const reply = typeof content === 'string' ? content :
          Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('') : '';
        setGenerationReceipt({ scope: proxyScope, time: new Date().toLocaleTimeString(), status: response?.status,
          excerpt: reply.length > 300 ? reply.slice(0, 300) + '…' : reply });
      }
    }
    if (!response) {
      return { status: 502, body: { error: { message: '侧栏无法连接模型转发工具' } } };
    }
    return response;
  }, [proxyScope]);

  const PRESET_FULL_CACHE_TTL_MS = 5_000;
  const presetFullCacheRef = useRef<Map<string, { data: Record<string, unknown>; expiresAt: number }>>(new Map());
  const presetFullInFlightRef = useRef<Map<string, Promise<Record<string, unknown> | null>>>(new Map());
  const presetCacheEpochRef = useRef<number>(0);
  const invalidatePresetFullCache = useCallback(() => {
    presetCacheEpochRef.current += 1;
    presetFullCacheRef.current.clear();
    presetFullInFlightRef.current.clear();
  }, []);
  useEffect(() => {
    invalidatePresetFullCache();
  }, [data?.config.activePresetId, invalidatePresetFullCache]);

  const BOOTSTRAP_SYNC_DEBOUNCE_MS = 250;
  const bootstrapSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (bootstrapSyncTimerRef.current !== null) {
        clearTimeout(bootstrapSyncTimerRef.current);
        bootstrapSyncTimerRef.current = null;
      }
    };
  }, []);
  const scheduleBootstrapSync = useCallback(() => {
    if (bootstrapSyncTimerRef.current !== null) {
      clearTimeout(bootstrapSyncTimerRef.current);
    }
    bootstrapSyncTimerRef.current = setTimeout(() => {
      bootstrapSyncTimerRef.current = null;
      const currentApp = appRef.current;
      if (!currentApp) return;
      void callAppTool(currentApp, 'story_app_bootstrap', {})
        .then((res) => {
          if (appRef.current !== currentApp) return;
          const next = res?.structuredContent as BootstrapData | undefined;
          if (!res?.isError && next && next.config) {
            setData((prev) => (prev ? { ...prev, ...next } : next));
          }
        })
        .catch(() => {});
    }, BOOTSTRAP_SYNC_DEBOUNCE_MS);
  }, []);

  const handleHelperControl = useCallback<SandboxHelperControlHandler>(async ({ op, payload }) => {
    const app = appRef.current;
    if (!app) return { ok: false, error: '侧栏尚未连接后端服务' };

    try {
      if (op === 'regexGet') {
        const res = await callAppTool(app, 'story_app_get_regexes', {
          scope: payload.scope,
          targetName: typeof payload.targetName === 'string' ? payload.targetName : undefined,
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        return res?.isError ? { ok: false, error: '读取正则失败' } : { ok: true, data: sc };
      }
      if (op === 'regexReplace') {
        if (payload.scope === 'preset') invalidatePresetFullCache();
        const res = await callAppTool(app, 'story_app_replace_regexes', {
          scope: payload.scope,
          targetName: typeof payload.targetName === 'string' ? payload.targetName : undefined,
          regexes: Array.isArray(payload.regexes) ? payload.regexes : [],
          receiptOnly: true,
        });
        if (payload.scope === 'preset') invalidatePresetFullCache();
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '保存正则失败' };
        if (sc.changed) {
          if (Array.isArray(sc.regexes)) {
            const nextRegexes = sc.regexes as Record<string, unknown>[];
            const rawScope = String(payload.scope ?? sc.scope ?? '');
            const field: 'globalRegexes' | 'presetRegexes' | 'charRegexes' | null =
              rawScope === 'global'
                ? 'globalRegexes'
                : rawScope === 'preset'
                  ? 'presetRegexes'
                  : rawScope === 'character' || rawScope === 'char' || rawScope === 'scoped'
                    ? 'charRegexes'
                    : null;
            if (field) {
              if (frontendRef.current) {
                frontendRef.current = { ...frontendRef.current, [field]: nextRegexes };
              }
              setCardFrontend((prev) =>
                prev ? { ...prev, payload: { ...prev.payload, [field]: nextRegexes } } : prev,
              );
            }
          }
          scheduleBootstrapSync();
        }
        return { ok: true, data: sc };
      }
      if (op === 'worldbookCreate') {
        const res = await callAppTool(app, 'story_app_create_worldbook', {
          name: String(payload.name ?? ''),
          entries: Array.isArray(payload.entries) ? payload.entries : undefined,
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '创建世界书失败' };
        if (Array.isArray(sc.worldbookNames)) {
          syncWorldbookNamesState(sc.worldbookNames as string[]);
        }
        if (sc.created) scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'worldbookDelete') {
        const targetName = String(payload.name ?? '').trim();
        const res = await callAppTool(app, 'story_app_delete_worldbook', {
          name: targetName,
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '删除世界书失败' };
        for (const k of Array.from(worldbookCacheRef.current.keys())) {
          if (k.endsWith(`\0${targetName}`)) worldbookCacheRef.current.delete(k);
        }
        if (Array.isArray(sc.worldbookNames)) {
          syncWorldbookNamesState(sc.worldbookNames as string[]);
        }
        if (sc.deleted) scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'worldbookRebind') {
        const res = await callAppTool(app, 'story_app_rebind_char_worldbooks', {
          primary: payload.primary === null ? null : (typeof payload.primary === 'string' ? payload.primary : undefined),
          additional: Array.isArray(payload.additional) ? payload.additional.map(String) : undefined,
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '重绑世界书失败' };
        scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'worldbookGlobalRebind') {
        const res = await callAppTool(app, 'story_app_rebind_global_worldbooks', {
          names: Array.isArray(payload.names) ? payload.names.map(String) : [],
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '重绑全局世界书失败' };
        if (Array.isArray(sc.worldbookNames) || Array.isArray(sc.globalWorldbookNames)) {
          syncWorldbookNamesState(
            Array.isArray(sc.worldbookNames) ? (sc.worldbookNames as string[]) : undefined,
            Array.isArray(sc.globalWorldbookNames) ? (sc.globalWorldbookNames as string[]) : undefined,
          );
        }
        scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'worldbookChatGet' || op === 'worldbookChatRebind' || op === 'worldbookChatGetOrCreate') {
        const action = op === 'worldbookChatGet' ? 'get' : op === 'worldbookChatRebind' ? 'rebind' : 'getOrCreate';
        const res = await callAppTool(app, 'story_app_chat_worldbook', {
          action,
          name: payload.name === null ? null : (typeof payload.name === 'string' ? payload.name : undefined),
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '操作对话世界书失败' };
        if (action !== 'get') scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'lorebookSettingsSet') {
        const res = await callAppTool(app, 'story_app_set_lorebook_settings', {
          settings: payload.settings && typeof payload.settings === 'object' ? (payload.settings as Record<string, unknown>) : {},
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '保存世界书设置失败' };
        return { ok: true, data: sc };
      }
      if (op === 'switchCharacter') {
        const res = await callAppTool(app, 'story_app_switch_character_by_name', {
          name: String(payload.name ?? ''),
        });
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError || !sc.ok) return { ok: false, error: String(sc.error || '切换角色失败') };
        scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'saveChat') {
        scheduleBootstrapSync();
        return { ok: true, data: { ok: true } };
      }
      if (op === 'presetGet') {
        const reqName = String(payload.name ?? 'in_use');
        const curActiveId = latestDataForProxyRef.current?.config.activePresetId ?? '';
        const cacheKey = `${curActiveId}\0${reqName}`;
        const now = Date.now();
        const cached = presetFullCacheRef.current.get(cacheKey);
        if (cached) {
          if (cached.expiresAt > now) {
            return { ok: true, data: cached.data };
          }
          presetFullCacheRef.current.delete(cacheKey);
        }
        let inflight = presetFullInFlightRef.current.get(cacheKey);
        if (!inflight) {
          const startEpoch = presetCacheEpochRef.current;
          inflight = callAppTool(app, 'story_app_get_preset_full', {
            name: reqName,
          })
            .then((res) => {
              if (res?.isError) return null;
              const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
              if (presetCacheEpochRef.current === startEpoch) {
                presetFullCacheRef.current.set(cacheKey, {
                  data: sc,
                  expiresAt: Date.now() + PRESET_FULL_CACHE_TTL_MS,
                });
              }
              return sc;
            })
            .finally(() => {
              if (presetFullInFlightRef.current.get(cacheKey) === inflight) {
                presetFullInFlightRef.current.delete(cacheKey);
              }
            });
          presetFullInFlightRef.current.set(cacheKey, inflight);
        }
        const sc = await inflight;
        return sc ? { ok: true, data: sc } : { ok: false, error: '读取预设失败' };
      }
      if (op === 'presetReplace') {
        invalidatePresetFullCache();
        const res = await callAppTool(app, 'story_app_replace_preset', {
          name: String(payload.name ?? 'in_use'),
          preset: payload.preset && typeof payload.preset === 'object' ? payload.preset : {},
          createIfMissing: Boolean(payload.createIfMissing),
          receiptOnly: true,
        });
        invalidatePresetFullCache();
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '保存预设失败' };
        if (sc.changed) scheduleBootstrapSync();
        return { ok: true, data: sc };
      }
      if (op === 'presetLoad') {
        invalidatePresetFullCache();
        const res = await callAppTool(app, 'story_app_load_preset_by_name', {
          name: String(payload.name ?? ''),
        });
        invalidatePresetFullCache();
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '切换预设失败' };
        scheduleBootstrapSync();
        return { ok: true, data: { ok: true, name: String(payload.name ?? ''), ...sc } };
      }
      if (op === 'presetDelete') {
        invalidatePresetFullCache();
        const res = await callAppTool(app, 'story_app_delete_preset_by_name', {
          name: String(payload.name ?? ''),
        });
        invalidatePresetFullCache();
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '删除预设失败' };
        scheduleBootstrapSync();
        return { ok: true, data: { ok: true, ...sc } };
      }
      if (op === 'presetRename') {
        invalidatePresetFullCache();
        const res = await callAppTool(app, 'story_app_rename_preset', {
          oldName: String(payload.oldName ?? ''),
          newName: String(payload.newName ?? ''),
        });
        invalidatePresetFullCache();
        const sc = (res?.structuredContent ?? {}) as Record<string, unknown>;
        if (res?.isError) return { ok: false, error: '重命名预设失败' };
        scheduleBootstrapSync();
        return { ok: true, data: { ok: true, ...sc } };
      }
      return { ok: false, error: `未知控制操作: ${String(op)}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [invalidatePresetFullCache, scheduleBootstrapSync, syncWorldbookNamesState]);
  const handleExportFile = useCallback<SandboxExportHandler>(async (payload) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callAppTool(app, 'story_app_save_export', {
        filename: payload.filename,
        content: payload.content,
        encoding: payload.encoding ?? 'utf8',
        mimeType: payload.mimeType,
      });
      const sc = res?.structuredContent as { ok?: boolean; savedPath?: string; filename?: string; bytes?: number } | undefined;
      if (!res?.isError && sc?.savedPath) {
        const kb = Math.max(0.1, (sc.bytes ?? payload.content.length) / 1024).toFixed(1);
        setStatusMsg(`已导出文件至本地：${sc.savedPath} (${kb} KB)`);
      } else {
        setStatusMsg(`导出文件失败：请检查侧栏连接或稍后重试`);
      }
    } catch (err) {
      setStatusMsg(`导出文件失败：${String(err)}`);
    }
  }, []);
  const [mvuSchemaCount, setMvuSchemaCount] = useState<number>(0);
  const [scriptErrors, setScriptErrors] = useState<Array<{ scriptName: string; message: string; detail?: string; at: string }>>([]);
  const [jumpingGreeting, setJumpingGreeting] = useState<boolean>(false);
  const [jumpGreetingInput, setJumpGreetingInput] = useState<string>('');
  const [pendingRegexImport, setPendingRegexImport] = useState<PendingRegexImport | null>(null);
  const [regexBusy, setRegexBusy] = useState(false);
  const regexBusyRef = useRef(false);
  const regexFileRequestRef = useRef(0);
  const [showPresetHelperList, setShowPresetHelperList] = useState<boolean>(false);
  const [showCardHelperList, setShowCardHelperList] = useState<boolean>(false);
  const [showEmbeddedLore, setShowEmbeddedLore] = useState<boolean>(true);
  const embeddedEditorId = useId();
  const [editingEmbeddedLore, setEditingEmbeddedLore] = useState<{ cardId: string; entryKey: string; locked: boolean } | null>(null);
  const [openExternalBookId, setOpenExternalBookId] = useState<string | null>(null);
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
  const [editingPromptContent, setEditingPromptContent] = useState<string>('');
  const [editingPromptRole, setEditingPromptRole] = useState<'system' | 'user' | 'assistant'>('system');
  const [draftUiScale, setDraftUiScale] = useState<number | null>(null);
  const [draftFontSize, setDraftFontSize] = useState<number | null>(null);
  const [draftLineHeight, setDraftLineHeight] = useState<number | null>(null);
  const [authorsNoteDraft, setAuthorsNoteDraft] = useState<string>('');
  const [memoryPromptDraft, setMemoryPromptDraft] = useState<string>('');
  const [recentFloorsDraft, setRecentFloorsDraft] = useState<string>('10');
  const [summaryLengthDraft, setSummaryLengthDraft] = useState<string>('200');
  const [visibleFloorLimitDraft, setVisibleFloorLimitDraft] = useState<string>('10');
  const [editingSummaryTurnId, setEditingSummaryTurnId] = useState<string | null>(null);
  const [editingSummaryDraft, setEditingSummaryDraft] = useState<string>('');
  const [dismissedVersionWarning, setDismissedVersionWarning] = useState<boolean>(false);

  // ── 插件内更新（banner / 「关于与更新」/ 安装流程）────────────────────────────
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateCheckMessage, setUpdateCheckMessage] = useState('');
  const [updateInstall, setUpdateInstall] = useState<UpdateInstallState>({ status: 'idle' });
  const [updateSubmitting, setUpdateSubmitting] = useState(false);
  const [updateConfirmOpen, setUpdateConfirmOpen] = useState(false);
  const [updateConfirmItems, setUpdateConfirmItems] = useState<UpdateActivityItem[]>([]);
  const updateConfirmDialog = useRef<HTMLDialogElement>(null);
  const updateHydratedRef = useRef(false);
  const updateOpenCheckRef = useRef(false);
  const updateAboutCheckRef = useRef(false);
  const updateChannel: UpdateChannel = data?.config.updateChannel === 'beta' ? 'beta' : 'stable';
  const updateFlowLocked = updateSubmitting || isInstallInProgress(updateInstall.status);
  const updateFlowLockedRef = useRef(updateFlowLocked);
  updateFlowLockedRef.current = updateFlowLocked;
  useEffect(() => {
    if (updateConfirmOpen && updateConfirmDialog.current && !updateConfirmDialog.current.open) {
      updateConfirmDialog.current.showModal();
    }
  }, [updateConfirmOpen]);

  // Re-adopt an in-flight / ready update started before the pane was reopened.
  useEffect(() => {
    if (companionMode || !data || updateHydratedRef.current) return;
    updateHydratedRef.current = true;
    void (async () => {
      const sc = await syncUpdateStatusOnce();
      if (sc && sc.status !== 'idle') applyUpdateStatusPayload(sc);
    })();
  }, [Boolean(data), companionMode]);

  // Sidebar open: stale-only check when auto checking is enabled.
  useEffect(() => {
    if (companionMode || !data || updateOpenCheckRef.current) return;
    updateOpenCheckRef.current = true;
    if (data.config.autoCheckUpdates === false) return;
    if (isUpdateSnapshotStale(data.updateInfo)) void refreshUpdateInfo(false);
  }, [Boolean(data), companionMode]);

  // Switching to 「关于与更新」: stale-only check once per visit.
  useEffect(() => {
    if (companionMode || tab !== 'state' || stateSubTab !== 'about') {
      if (tab !== 'state' || stateSubTab !== 'about') updateAboutCheckRef.current = false;
      return;
    }
    if (updateAboutCheckRef.current || !data) return;
    updateAboutCheckRef.current = true;
    if (data.config.autoCheckUpdates === false) return;
    if (isUpdateSnapshotStale(data.updateInfo)) void refreshUpdateInfo(false);
  }, [tab, stateSubTab, Boolean(data), companionMode]);

  // Progress poll every 1.5 s (skipped while a start/install RPC is still in flight);
  // while `ready`, refresh activity immediately and every 5 s.
  useEffect(() => {
    if (companionMode || updateSubmitting) return;
    const status = updateInstall.status;
    if (isInstallInProgress(status)) {
      let cancelled = false;
      const poll = async () => {
        if (cancelled) return;
        const sc = await syncUpdateStatusOnce();
        if (!cancelled && sc) applyUpdateStatusPayload(sc);
      };
      const timer = window.setInterval(() => {
        void poll();
      }, 1500);
      void poll();
      return () => {
        cancelled = true;
        window.clearInterval(timer);
      };
    }
    if (status === 'ready') {
      let cancelled = false;
      const refreshActivity = async () => {
        if (cancelled) return;
        await refreshUpdateActivity();
      };
      const timer = window.setInterval(() => {
        void refreshActivity();
      }, 5000);
      void refreshActivity();
      return () => {
        cancelled = true;
        window.clearInterval(timer);
      };
    }
    return;
  }, [updateInstall.status, updateSubmitting, companionMode]);

  useEffect(() => {
    if (companionMode) {
      const client = new CompanionAppClient();
      appRef.current = client;
      setHostCanMessage(true);
      client.onAuthLost = (reason) => {
        if (appRef.current !== client) return;
        setData(null);
        setPendingSend(null);
        companionPendingIdRef.current = null;
        setCompanionPairError(reason ?? '');
        setCompanionNeedsPair(true);
      };
      client.onRemoteEvent = (ev) => {
        if (appRef.current !== client) return;
        if (typeof ev.desktopRelayOnline === 'boolean') {
          setCompanionDesktopOnline(ev.desktopRelayOnline);
        }
        if (ev.type === 'send_failed') {
          if (!ev.id) return;
          const error = ev.error || '电脑端未能发起演绎，请返回聊天核对。';
          if (sendingRef.current) {
            earlyCompanionFailures.current.set(ev.id, error);
            return;
          }
          if (ev.id !== companionPendingIdRef.current || !imPendingRef.current) return;
          setHelperNotice(error);
          const prevText = imPendingRef.current;
          companionPendingIdRef.current = null;
          setPendingSend(null);
          if (prevText && !composerTextRef.current.trim()) {
            composerTextRef.current = prevText;
            setComposerText(prevText);
          }
          setStatusMsg(error);
          return;
        }
        if (ev.type === 'revision') {
          void callAppTool(client, 'story_app_bootstrap', {})
            .then((res) => {
              if (appRef.current !== client) return;
              const sc = res?.structuredContent as BootstrapData | undefined;
              if (sc && sc.config) {
                setData((prev) => ({
                  ...sc,
                  activeDisplayRegexScripts: sc.activeDisplayRegexScripts ?? prev?.activeDisplayRegexScripts,
                  cards: sc.cards.map((c) => {
                    const old = prev?.cards.find((x) => x.id === c.id);
                    return {
                      ...c,
                      avatarDataUrl: c.avatarDataUrl ?? (c.id === sc.config.activeCardId ? old?.avatarDataUrl : undefined),
                      embeddedLorebookEntries: c.embeddedLorebookEntries ?? old?.embeddedLorebookEntries,
                    };
                  }),
                }));
                const latestTurn = sc.storyTurns?.[sc.storyTurns.length - 1];
                const latestId = latestTurn?.turnId ?? null;
                if (imPendingRef.current) {
                  if (latestId && latestId !== pendingBaseLastTurnIdRef.current) {
                    companionPendingIdRef.current = null;
                    setPendingSend(null);
                    setStatusMsg(`已同步第 #${latestTurn.index} 楼与最新状态`);
                  } else if (!latestId && pendingBaseLastTurnIdRef.current) {
                    // Switched to an empty slot or cleared history on desktop
                    companionPendingIdRef.current = null;
                    setPendingSend(null);
                  }
                }
              }
            })
            .catch(() => undefined);
        }
      };

      const startAuthenticated = async () => {
        if (appRef.current !== client) return;
        setCompanionNeedsPair(false);
        setCompanionPairError('');
        await client.connect();
        if (appRef.current !== client) return;
        await callTool('story_app_bootstrap', {});
        if (appRef.current === client) setStatusMsg('已连接电脑 · 端到端加密');
      };

      const hashCode = consumeHashPairCode();
      if (hashCode) {
        setStatusMsg('正在通过加密通道完成配对...');
        void client
          .pairWithCode(hashCode)
          .then(async (res) => {
            if (appRef.current !== client) return;
            if (!res.ok) {
              setCompanionPairError(res.error ?? '扫码配对失败，请核对配对密钥');
              setCompanionNeedsPair(true);
              return;
            }
            if (typeof res.desktopRelayOnline === 'boolean') {
              setCompanionDesktopOnline(res.desktopRelayOnline);
            }
            await startAuthenticated();
          })
          .catch((err) => {
            if (appRef.current !== client) return;
            setCompanionPairError(`配对失败: ${String(err)}`);
            setCompanionNeedsPair(true);
          });
      } else if (client.hasReadyCredentials()) {
        void startAuthenticated().catch((err) => {
          if (appRef.current === client) setStatusMsg(`连接失败: ${String(err)}`);
        });
      } else {
        setCompanionNeedsPair(true);
      }
      return () => {
        if (appRef.current === client) appRef.current = null;
        void client.close().catch(() => {});
      };
    }

    const app = new App({ name: 'TavernInAGY', version: UI_VERSION }, {}, { autoResize: false });
    appRef.current = app;
    let lastRequestedHeight: number | undefined;
    const syncHost = () => {
      if (appRef.current !== app) return;
      const caps = app.getHostCapabilities();
      setHostCanMessage(Boolean(caps?.message));
      const height = preferredPanelHeight(app.getHostContext());
      if (height === lastRequestedHeight) return;
      lastRequestedHeight = height;
      if (height !== undefined) void app.sendSizeChanged({ height }).catch(() => {
        if (lastRequestedHeight === height) lastRequestedHeight = undefined;
      });
    };

    app.ontoolresult = async (result) => {
      const sc = result?.structuredContent as
        | (BootstrapData & { delta?: false })
        | {
            delta: true;
            committedTurn?: StoryTurnItem;
            sessionState?: LiveState;
            statData?: Record<string, unknown>;
            latestOptions?: WaveOption[];
          }
        | undefined;
      if (!sc) return;

      if ('delta' in sc && sc.delta) {
        setData((prev) => {
          if (!prev) return prev;
          const nextTurns = sc.committedTurn
            ? [
                ...prev.storyTurns.filter((t) => t.turnId !== sc.committedTurn!.turnId),
                sc.committedTurn,
              ]
            : prev.storyTurns;
          return {
            ...prev,
            pendingSwipe: sc.committedTurn ? undefined : prev.pendingSwipe,
            storyTurns: nextTurns.length > 200 ? nextTurns.slice(-200) : nextTurns,
            earlierFloorCount: prev.earlierFloorCount === undefined ? undefined : prev.earlierFloorCount + countStoryFloors(nextTurns.slice(0, -200)),
            statBeforePreview: undefined,
            sessionState: sc.sessionState ?? prev.sessionState,
            statData: sc.statData ?? prev.statBeforePreview ?? prev.statData,
            latestOptions: sc.latestOptions ?? prev.latestOptions,
          };
        });
        setPendingSend(null);
        setStatusMsg(
          sc.committedTurn
            ? `已同步第 #${sc.committedTurn.index} 楼与最新状态`
            : '正文与 MVU 状态已同步',
        );
        return;
      }

      if ('config' in sc && sc.config) {
        if (typeof sc.rpRelayToken === 'string' && sc.rpRelayToken.trim()) {
          const nextToken = sc.rpRelayToken.trim();
          if (rpRelayTokenRef.current !== nextToken) {
            rpRelayTokenRef.current = nextToken;
            try {
              window.sessionStorage?.setItem('tavern:rp-relay-token', nextToken);
            } catch {
              // ignore storage errors
            }
            setRelayTokenEpoch((n) => n + 1);
          }
        }
        // Older story_open_panel results omit display regexes as well as the transcript.
        // A launch notification may be delivered again after the full bootstrap.
        if (sc.panelPreview || (sc.activeDisplayRegexScripts === undefined && sc.storyTurns?.length === 0)) {
          setData(prev => prev ?? { ...sc, panelPreview: true });
          return;
        }
        setData((prev) => ({
          ...sc,
          updateInfo: sc.updateInfo ?? prev?.updateInfo,
          activeDisplayRegexScripts: sc.activeDisplayRegexScripts ?? prev?.activeDisplayRegexScripts,
          cards: sc.cards.map((c) => {
            const old = prev?.cards.find((x) => x.id === c.id);
            return {
              ...c,
              avatarDataUrl: c.avatarDataUrl ?? (c.id === sc.config.activeCardId ? old?.avatarDataUrl : undefined),
              embeddedLorebookEntries: c.embeddedLorebookEntries ?? old?.embeddedLorebookEntries,
            };
          }),
        }));
        setPendingSend(null);
        setStatusMsg('正文与 MVU 状态已同步');
      }
    };

    app.onhostcontextchanged = syncHost;

    app
      .connect()
      .then(async () => {
        if (appRef.current !== app) return;
        syncHost();
        await callTool('story_app_bootstrap', {});
      })
      .catch((err) => {
        if (appRef.current === app) setStatusMsg(`连接失败: ${String(err)}`);
      });
    return () => {
      if (appRef.current === app) appRef.current = null;
      void app.close().catch(() => {});
    };
  }, []);

  // Sync controlled text & numeric drafts whenever persisted config updates
  useEffect(() => {
    if (!data?.config) return;
    setAuthorsNoteDraft(data.config.authorsNote ?? '');
    setMemoryPromptDraft(data.config.memoryPlugin?.customPrompt ?? '');
    setRecentFloorsDraft(String(data.config.memoryPlugin?.recentFullFloors ?? 10));
    setSummaryLengthDraft(String(data.config.memoryPlugin?.summaryLengthHint ?? 200));
    setVisibleFloorLimitDraft(String(data.config.visibleFloorLimit ?? 10));
  }, [
    data?.config.authorsNote,
    data?.config.memoryPlugin?.customPrompt,
    data?.config.memoryPlugin?.recentFullFloors,
    data?.config.memoryPlugin?.summaryLengthHint,
    data?.config.visibleFloorLimit,
  ]);

  // Reset transient editing & pagination state whenever active card or playthrough slot switches
  useEffect(() => {
    setEditingTurnId(null);
    setEditingOpening(false);
    setEditingSummaryTurnId(null);
    setJumpingGreeting(false);
    setShowSavedOpening(false);
  }, [data?.config.activeCardId, data?.activeChatSlot]);

  // Keep composerTextRef synced and bridge native `input` events dispatched by preset option widgets
  useEffect(() => {
    composerTextRef.current = composerText;
  }, [composerText]);

  useEffect(() => {
    ensureHostDomCompatShims();
  }, []);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const onNativeInput = () => {
      composerTextRef.current = el.value;
      setComposerText(el.value);
    };
    el.addEventListener('input', onNativeInput);
    el.addEventListener('change', onNativeInput);
    return () => {
      el.removeEventListener('input', onNativeInput);
      el.removeEventListener('change', onNativeInput);
    };
  }, [tab, Boolean(data)]);

  // Reset pagination when switching active card or chat slot
  useEffect(() => {
    setEditingOpening(false);
    setEditingTurnId(null);
  }, [data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  useLayoutEffect(() => {
    historyRequest.current = null;
    setExtraFloors(0);
    setEarlierPage(null);
    setLoadingEarlier(false);
    return () => { historyRequest.current = null; };
  }, [data?.storyTurns, data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  // Auto-scroll to bottom: jump immediately on first load / tab switch so off-screen lazy iframes
  // above the viewport are never swept by a long smooth scroll; smooth-scroll only for live turns.
  const prevChatScrollRef = useRef<{ tab: typeof tab; lastTurnId?: string; pendingSend: boolean; hadData: boolean }>({
    tab,
    lastTurnId: undefined,
    pendingSend: false,
    hadData: false,
  });
  const latestTurnIdForScroll = data?.storyTurns?.[data.storyTurns.length - 1]?.turnId;
  const hasRealChatData = Boolean(data && !data.panelPreview);
  useLayoutEffect(() => {
    const prev = prevChatScrollRef.current;
    const isInitialOrTabEnter =
      tab === 'chat' &&
      hasRealChatData &&
      (!prev.hadData || prev.tab !== 'chat');
    const isPendingSendNow = Boolean(pendingSend);
    const isLiveTurnUpdate =
      tab === 'chat' &&
      hasRealChatData &&
      prev.hadData &&
      prev.tab === 'chat' &&
      (latestTurnIdForScroll !== prev.lastTurnId || (isPendingSendNow && !prev.pendingSend));

    prevChatScrollRef.current = {
      tab,
      lastTurnId: latestTurnIdForScroll,
      pendingSend: isPendingSendNow,
      hadData: hasRealChatData,
    };

    if (isInitialOrTabEnter) {
      chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
    } else if (isLiveTurnUpdate) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [latestTurnIdForScroll, pendingSend, tab, hasRealChatData]);

  // Adaptive auto-poll while waiting for a reply (2.5s for first 3 min, then 5s up to 20 min)
  useEffect(() => {
    if (!pendingSend) return;
    let cancelled = false;
    const startedAt = Date.now();
    const MAX_POLL_MS = 20 * 60 * 1000;
    let timer = 0;
    let knownStoryRevision = data?.storyRevision;

    const pollOnce = async () => {
      if (cancelled) return;
      if (Date.now() - startedAt > MAX_POLL_MS) {
        setPendingSend(null);
        setStatusMsg('等待同步超时，如左侧已完成回复，请点击右上角「刷新」同步。');
        return;
      }
      const app = appRef.current;
      if (app) {
        try {
          const res = await callAppTool(app, 'story_app_bootstrap', knownStoryRevision ? { knownStoryRevision } : {});
          const sc = res?.structuredContent as BootstrapData | undefined;
          if (!cancelled && sc && sc.config) {
            knownStoryRevision = sc.storyRevision;
            const turns = sc.storyTurns ?? [];
            const latestTurn = turns[turns.length - 1];
            const latestId = latestTurn?.turnId ?? null;
            if (latestId && latestId !== pendingBaseLastTurnIdRef.current) {
              setData((prev) => ({ ...sc, updateInfo: sc.updateInfo ?? prev?.updateInfo }));
              setPendingSend(null);
              setStatusMsg(`已自动同步第 #${latestTurn.index} 楼正文`);
              return;
            }
          }
        } catch {
          // ignore transient poll errors
        }
      }
      if (!cancelled) {
        const delay = Date.now() - startedAt < 180_000 ? 2500 : 5000;
        timer = window.setTimeout(pollOnce, delay);
      }
    };

    timer = window.setTimeout(pollOnce, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Keep this wait's initial revision; a render or manual refresh must not reset its timeout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSend]);

  // Sidebar Relay loop: refreshes relay heartbeat and receives queued external IM inbound messages
  // whenever Sidecar is offline (in 'auto' or 'relay' inbound mode).
  const imRelayActive = Boolean(
    !companionMode &&
      data?.config.imBridge?.enabled &&
      data.config.imBridge.inboundEnabled &&
      (data.config.imBridge.inboundMode === 'auto' || data.config.imBridge.inboundMode === 'relay') &&
      canMessage,
  );
  const sendTextToChatRef = useRef<
    ((text: string, origin?: { source?: 'ui' | 'im'; imTarget?: ImTargetRef; companionId?: string }) => Promise<boolean>) | null
  >(null);

  const imPendingRef = useRef(pendingSend);
  imPendingRef.current = pendingSend;
  useEffect(() => {
    if (!imRelayActive) return;
    let cancelled = false;
    let timer = 0;

    const pollInbox = async () => {
      if (cancelled) return;
      const app = appRef.current;
      if (app && !sendingRef.current) {
        try {
          // While a local turn is pending or an update is running, keep heartbeat without taking off the queue.
          const res = await callAppTool(app, 'story_app_im_poll_inbox', {
            takeMessage: !imPendingRef.current && !updateFlowLockedRef.current,
            paneId: paneIdRef.current,
            ...(rpRelayTokenRef.current ? { rpRelayToken: rpRelayTokenRef.current } : {}),
          });
          const sc = res?.structuredContent as
            | {
                message?: ImQueuedInboundMessage | null;
                relayAuthorized?: boolean;
                imBridgeStatus?: ImBridgeStatusSummary;
              }
            | undefined;
          if (!cancelled && sc) {
            if (typeof sc.relayAuthorized === 'boolean') {
              setRelayAuthorized(sc.relayAuthorized);
            }
            if (sc.imBridgeStatus) {
              setData((prev) => (prev ? { ...prev, imBridgeStatus: sc.imBridgeStatus } : prev));
            }
            if (sc.message && !imPendingRef.current && !sendingRef.current && sendTextToChatRef.current) {
              setStatusMsg(`收到外部 IM 指令（${sc.message.provider}），正在触发演绎...`);
              void sendTextToChatRef.current(sc.message.text, {
                source: 'im',
                imTarget: {
                  provider: sc.message.provider,
                  chatId: sc.message.chatId,
                  receiveIdType: sc.message.receiveIdType,
                  replyToMessageId: sc.message.messageId,
                },
              });
            }
          }
        } catch {
          // ignore transient poll errors
        }
      }
      if (!cancelled) {
        timer = window.setTimeout(pollInbox, imPendingRef.current ? 5000 : 2500);
      }
    };

    timer = window.setTimeout(pollInbox, relayTokenEpoch > 0 ? 150 : 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [imRelayActive, relayTokenEpoch]);

  // Companion Web relay loop (desktop sidebar only): keeps desktop relay heartbeat alive,
  // refreshes tunnel startup status, and forwards turns submitted from the paired mobile PWA.
  const companionTunnelPending =
    data?.companionWebStatus?.tunnelState === 'downloading' ||
    data?.companionWebStatus?.tunnelState === 'starting';
  const companionRelayActive = Boolean(
    !companionMode && data?.config.companionWeb?.enabled && (canMessage || companionTunnelPending),
  );
  useEffect(() => {
    if (!companionRelayActive) return;
    let cancelled = false;
    let timer = 0;

    const pollCompanion = async () => {
      if (cancelled) return;
      const app = appRef.current;
      if (app && !sendingRef.current) {
        try {
          const res = await callAppTool(app, 'story_app_companion_poll_inbox', {
            takeMessage: canMessage && !imPendingRef.current && !updateFlowLockedRef.current,
            heartbeat: canMessage,
            paneId: paneIdRef.current,
            ...(rpRelayTokenRef.current ? { rpRelayToken: rpRelayTokenRef.current } : {}),
          });
          const sc = res?.structuredContent as
            | {
                message?: { id: string; text: string; createdAt: number } | null;
                relayAuthorized?: boolean;
                companionWebStatus?: CompanionWebStatusSummary;
              }
            | undefined;
          if (!cancelled && sc) {
            if (typeof sc.relayAuthorized === 'boolean') {
              setRelayAuthorized(sc.relayAuthorized);
            }
            if (sc.companionWebStatus) {
              setData((prev) => (prev ? { ...prev, companionWebStatus: sc.companionWebStatus } : prev));
            }
            if (sc.message && !imPendingRef.current && !sendingRef.current && sendTextToChatRef.current) {
              setStatusMsg('收到手机伴侣消息，正在触发演绎...');
              void sendTextToChatRef.current(sc.message.text, {
                source: 'ui',
                companionId: sc.message.id,
              });
            }
          }
        } catch {
          // ignore transient poll errors
        }
      }
      if (!cancelled) {
        timer = window.setTimeout(pollCompanion, imPendingRef.current ? 4000 : 2000);
      }
    };

    timer = window.setTimeout(pollCompanion, relayTokenEpoch > 0 ? 150 : 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [companionRelayActive, relayTokenEpoch]);

  async function callTool(
    name: string, args: Record<string, unknown>, options?: { throwOnError?: boolean; timeout?: number },
  ): Promise<BootstrapData | undefined> {
    const app = appRef.current;
    if (!app) {
      if (options?.throwOnError) throw new Error('酒馆面板尚未连接');
      return undefined;
    }
    const caps = app.getHostCapabilities();
    if (caps) {
      setHostCanMessage(Boolean(caps.message));
    }
    try {
      const isPresetMutation =
        name === 'story_app_bootstrap' ||
        name.includes('preset') ||
        (name === 'story_app_update_config' && 'activePresetId' in args) ||
        (name === 'story_app_delete_asset' && args.kind === 'preset') ||
        ((name === 'story_app_edit_regex' || name === 'story_app_import_regex' || name === 'story_app_manage_regex') &&
          args.scope === 'preset');
      if (isPresetMutation) {
        invalidatePresetFullCache();
      }
      const callOptions = normalizeAppToolTimeout(options?.timeout);
      const res = await callAppTool(app, name, args, callOptions);
      if (isPresetMutation) {
        invalidatePresetFullCache();
      }
      if (res?.isError) {
        const errText =
          (res.content ?? [])
            .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join(' ') || '未知工具错误';
        if (options?.throwOnError) throw new Error(errText);
        setStatusMsg(`操作失败: ${errText}`);
        return undefined;
      }
      const sc = res?.structuredContent as BootstrapData | undefined;
      if (sc && sc.config) {
        if (name === 'story_app_bootstrap' || name === 'story_app_replace_worldbook' || name === 'story_app_save_worldinfo' || name.includes('lorebook') || name.startsWith('story_app_import_') || name.startsWith('story_app_delete_')) {
          worldbookCacheRef.current.clear();
        }
        const merged: BootstrapData = {
          ...sc,
          updateInfo: sc.updateInfo ?? latestDataForProxyRef.current?.updateInfo,
        };
        latestDataForProxyRef.current = merged;
        setData((prev) => ({ ...sc, updateInfo: sc.updateInfo ?? prev?.updateInfo }));
        if (name === 'story_app_bootstrap') {
          setCardAvatarRefresh((rev) => rev + 1);
          setStatusMsg((prev) => (prev === '正在连接 TavernInAGY 本地引擎...' ? '正文与 MVU 状态已同步' : prev));
        }
        if (sc.addedResourceOrigins?.length) {
          const added = sc.addedResourceOrigins;
          setNewOrigins(previous => [...new Set([...previous, ...added])]);
        }
        const latestId = sc.storyTurns?.[sc.storyTurns.length - 1]?.turnId ?? null;
        if (
          name === 'story_app_bootstrap' ||
          name === 'story_app_rollback_turn' ||
          (latestId && latestId !== pendingBaseLastTurnIdRef.current)
        ) {
          setPendingSend(null);
        }
      }
      return sc;
    } catch (err) {
      if (options?.throwOnError) throw err;
      setStatusMsg(`操作失败: ${String(err)}`);
      return undefined;
    }
  }
  callToolRef.current = callTool;

  function appToolErrorText(res: unknown): string {
    const content = (res as { content?: Array<{ text?: unknown }> } | null)?.content ?? [];
    const text = content
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .filter(Boolean)
      .join(' ');
    return text || '未知工具错误';
  }

  async function refreshUpdateInfo(force: boolean): Promise<UpdateSnapshot | undefined> {
    const app = appRef.current;
    if (!app) return undefined;
    setUpdateChecking(true);
    try {
      const res = await callAppTool(app, 'story_app_check_update', force ? { force: true } : {});
      if (res?.isError) {
        setUpdateCheckMessage(`检查失败：${appToolErrorText(res)}`);
        return undefined;
      }
      const sc = res?.structuredContent as UpdateSnapshot | undefined;
      if (!sc || typeof sc.status !== 'string') return undefined;
      setData((prev) => (prev ? { ...prev, updateInfo: sc } : prev));
      setUpdateCheckMessage(
        describeUpdateStatus(resolveUpdateStatus(sc), {
          version: sc.version,
          currentVersion: sc.currentVersion || UI_VERSION,
        }),
      );
      return sc;
    } catch (err) {
      setUpdateCheckMessage(`检查失败：${String(err)}`);
      return undefined;
    } finally {
      setUpdateChecking(false);
    }
  }

  /** One-shot status read; `null` when the backend answer is unreadable (fail-open). */
  async function syncUpdateStatusOnce(): Promise<UpdateInstallState | null> {
    const app = appRef.current;
    if (!app) return null;
    try {
      const res = await callAppTool(app, 'story_app_update_status', {});
      if (res?.isError) return null;
      const sc = res?.structuredContent as UpdateInstallState | undefined;
      return sc && typeof sc.status === 'string' ? sc : null;
    } catch {
      // fail-open: update status is optional metadata
      return null;
    }
  }

  function applyUpdateStatusPayload(sc: UpdateInstallState) {
    if (sc.status === 'idle') {
      setUpdateInstall({ status: 'idle' });
      return;
    }
    setUpdateInstall({
      status: sc.status,
      version: sc.version,
      attemptId: sc.attemptId,
      error: sc.error,
      busyItems: sc.busyItems,
      at: sc.at,
    });
    if (sc.status === 'completed') {
      setStatusMsg('更新完成，请重启 Antigravity 以启用新版本');
    } else if (sc.status === 'failed' || sc.status === 'rolled-back') {
      setStatusMsg(describeInstallStatus(sc.status, { version: sc.version, error: sc.error }));
    }
  }

  async function refreshUpdateActivity() {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callAppTool(app, 'story_app_check_activity', {});
      if (res?.isError) return;
      const sc = res?.structuredContent as { items?: UpdateActivityItem[] } | undefined;
      if (sc && Array.isArray(sc.items)) {
        setUpdateInstall((prev) =>
          prev.status === 'ready' ? { ...prev, busyItems: sc.items } : prev,
        );
      }
    } catch {
      // transient activity probe errors are ignored
    }
  }

  async function startUpdateConfirm() {
    const info = data?.updateInfo;
    if (!info || info.status !== 'available' || !info.canInstall || !info.version) {
      void refreshUpdateInfo(true);
      return;
    }
    if (pendingSend) {
      setStatusMsg('侧栏有消息正在发送，请等本轮完成后再更新');
      return;
    }
    if (updateFlowLocked) return;
    setUpdateConfirmItems([]);
    const app = appRef.current;
    if (app) {
      try {
        const res = await callAppTool(app, 'story_app_check_activity', {});
        if (!res?.isError) {
          const sc = res?.structuredContent as { items?: UpdateActivityItem[] } | undefined;
          if (sc && Array.isArray(sc.items)) setUpdateConfirmItems(sc.items);
        }
      } catch {
        // activity pre-check is advisory; the backend re-checks on install
      }
    }
    setUpdateConfirmOpen(true);
  }

  async function submitUpdateInstall(
    version: string,
    intent: 'update' | 'install',
    readyFallback?: { busyItems?: UpdateActivityItem[] },
  ) {
    const app = appRef.current;
    if (!app || updateSubmitting) return;
    setUpdateSubmitting(true);
    try {
      const res = await callAppTool(app, 'story_app_install_update', { version, intent });
      if (res?.isError) {
        setUpdateInstall({ status: 'failed', version, error: appToolErrorText(res) });
        return;
      }
      const sc = res?.structuredContent as InstallUpdateResponse | undefined;
      if (!sc || typeof sc.status !== 'string') {
        setUpdateInstall(
          intent === 'install'
            ? { status: 'ready', version, busyItems: readyFallback?.busyItems }
            : { status: 'idle' },
        );
        return;
      }
      if (sc.status === 'version-changed') {
        setUpdateInstall({ status: 'idle' });
        if (sc.updateInfo) {
          setData((prev) => (prev ? { ...prev, updateInfo: sc.updateInfo } : prev));
          setUpdateCheckMessage(
            describeUpdateStatus(resolveUpdateStatus(sc.updateInfo), {
              version: sc.updateInfo.version,
              currentVersion: sc.updateInfo.currentVersion || UI_VERSION,
            }),
          );
        } else {
          void refreshUpdateInfo(true);
        }
        setStatusMsg('更新版本已变化，请重新确认更新');
        return;
      }
      if (sc.status === 'busy') {
        const liveStatus = await syncUpdateStatusOnce();
        const warnLabels = warningActivityItems(sc.items ?? []).map((item) => item.label);
        const busyHint = warnLabels.length > 0 ? `已有更新进程在运行：${warnLabels.join('；')}` : '';
        if (intent === 'update') {
          if (liveStatus && liveStatus.status !== 'idle') {
            applyUpdateStatusPayload(liveStatus);
            if (isInstallInProgress(liveStatus.status) || liveStatus.status === 'ready') {
              setStatusMsg(busyHint || '已有更新进程在运行，已同步当前进度');
            }
            return;
          }
          setUpdateInstall({ status: 'preparing', version: sc.version || version });
          setStatusMsg(busyHint || '已有更新进程在运行，正在同步进度…');
          return;
        }
        if (
          liveStatus &&
          (isInstallInProgress(liveStatus.status) ||
            liveStatus.status === 'completed' ||
            liveStatus.status === 'failed' ||
            liveStatus.status === 'rolled-back')
        ) {
          applyUpdateStatusPayload(liveStatus);
          if (isInstallInProgress(liveStatus.status)) {
            setStatusMsg(busyHint || '已有更新进程在运行，已同步当前进度');
          }
          return;
        }
        setUpdateInstall({
          status: 'ready',
          version: sc.version || version,
          busyItems: sc.items,
        });
        setStatusMsg(
          blockingActivityItems(sc.items ?? []).length > 0
            ? '仍有进行中的任务，暂未安装'
            : '已有更新进程在运行，暂未安装',
        );
        return;
      }
      setUpdateInstall({
        status: 'preparing',
        version: sc.version || version,
        attemptId: sc.attemptId,
      });
      const warnLabels = warningActivityItems(sc.items ?? []).map((item) => item.label);
      if (warnLabels.length > 0) {
        setStatusMsg(`已开始更新（提示：${warnLabels.join('；')}）`);
      }
    } catch (err) {
      setUpdateInstall({ status: 'failed', version, error: String(err) });
    } finally {
      setUpdateSubmitting(false);
    }
  }

  async function confirmStartUpdate() {
    const info = data?.updateInfo;
    if (!info?.version) return;
    const version = info.version;
    updateConfirmDialog.current?.close();
    setUpdateConfirmOpen(false);
    if (pendingSend) {
      setStatusMsg('侧栏有消息正在发送，请等本轮完成后再更新');
      return;
    }
    await submitUpdateInstall(version, 'update');
  }

  async function installDownloadedUpdate() {
    const installState = updateInstall;
    if (installState.status !== 'ready') return;
    if (pendingSend) {
      setStatusMsg('侧栏有消息正在发送，请等本轮完成后再安装');
      return;
    }
    if (blockingActivityItems(installState.busyItems ?? []).length > 0) {
      setStatusMsg('仍有进行中的任务，请等任务结束后再安装');
      return;
    }
    const version = installState.version || data?.updateInfo?.version || '';
    if (!version) return;
    await submitUpdateInstall(version, 'install', { busyItems: installState.busyItems });
  }

  async function dismissUpdateVersion() {
    const version = data?.updateInfo?.version;
    if (!version) return;
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callAppTool(app, 'story_app_dismiss_update', { version });
      if (res?.isError) {
        setStatusMsg(`忽略此版本失败：${appToolErrorText(res)}`);
        return;
      }
      const sc = res?.structuredContent as UpdateSnapshot | undefined;
      if (sc && typeof sc.status === 'string') {
        setData((prev) => (prev ? { ...prev, updateInfo: sc } : prev));
        setUpdateCheckMessage('');
      }
    } catch (err) {
      setStatusMsg(`忽略此版本失败：${String(err)}`);
    }
  }

  async function handleSelectDirectorSubagent(raw: string): Promise<void> {
    const currentType: 'self' | 'story-writer' | 'story-writer-enhanced' =
      data?.config.directorSubagentType === 'self'
        ? 'self'
        : data?.config.directorSubagentType === 'story-writer-enhanced'
          ? 'story-writer-enhanced'
          : 'story-writer';
    const nextType: 'self' | 'story-writer' | 'story-writer-enhanced' =
      raw === 'self'
        ? 'self'
        : raw === 'story-writer-enhanced'
          ? 'story-writer-enhanced'
          : 'story-writer';
    if (nextType === currentType || subagentSwitching || enhancedConfirmBusy || Boolean(pendingSend)) {
      return;
    }
    if (
      nextType === 'story-writer-enhanced' &&
      !data?.config.enhancedSubagentAcknowledged
    ) {
      setEnhancedConfirmOpen(true);
      return;
    }
    setSubagentSwitching(true);
    try {
      const ok = await callTool('story_app_update_config', {
        directorSubagentType: nextType,
      });
      setStatusMsg(
        ok
          ? nextType === 'self'
            ? '已切换为内置 self 子智能体'
            : nextType === 'story-writer-enhanced'
              ? '已切换为加强版子智能体（内置破甲词 · 同步联动写作与分析子体）'
              : '已切换为插件 story-writer 纯净子智能体（默认）'
          : '切换写作子智能体类型失败，请查看下方错误提示',
      );
    } finally {
      setSubagentSwitching(false);
    }
  }

  async function stageUploadText(
    text: string,
    label: string,
  ): Promise<{ jsonText?: string; uploadId?: string } | null> {
    if (text.length <= UPLOAD_CHUNK_SIZE) {
      return { jsonText: text };
    }
    const app = appRef.current;
    if (!app) {
      setStatusMsg('上传失败: 酒馆面板尚未连接');
      return null;
    }
    return stageUploadTextWithApp(app, text, label, setStatusMsg);
  }

  async function sendTextToChat(
    rawText: string,
    origin?: { source?: 'ui' | 'im'; imTarget?: ImTargetRef; companionId?: string; helper?: boolean },
    swipeBase?: BootstrapData,
  ) {
    const text = rawText.trim();
    if (updateFlowLocked) {
      const msg = '插件更新进行中，请等更新完成后或重启后再发送消息';
      setStatusMsg(msg);
      if (origin?.helper) setHelperNotice(msg);
      if (origin?.companionId && appRef.current) {
        void callAppTool(appRef.current, 'story_app_companion_report_result', {
          id: origin.companionId,
          ok: false,
          error: msg,
        }).catch(() => undefined);
      }
      return false;
    }
    if (!text) return false;
    if (sendingRef.current || pendingSend || (swiping.current && !swipeBase)) {
      if (origin?.helper) setHelperNotice('上一轮仍在处理中，本次行动未发送。');
      return false;
    }
    const app = appRef.current;
    if (!app || !canMessage) {
      const msg = '左侧尚未建立对话：请先在左侧发送第一句，再重开或刷新此面板以启用直聊。';
      setStatusMsg(msg);
      if (origin?.helper) setHelperNotice(msg);
      if (origin?.companionId && app) {
        void callAppTool(app, 'story_app_companion_report_result', {
          id: origin.companionId,
          ok: false,
          error: msg,
        }).catch(() => undefined);
      }
      return false;
    }
    sendingRef.current = true;
    const useDirector = Boolean(data?.config.directorMode);
    const useStateless = !useDirector && Boolean(data?.config.statelessPerTurn);
    composerTextRef.current = '';
    setComposerText('');
    if (composerRef.current) {
      composerRef.current.value = '';
    }
    const currentTurns = swipeBase?.storyTurns ?? data?.storyTurns ?? [];
    pendingBaseLastTurnIdRef.current = currentTurns[currentTurns.length - 1]?.turnId ?? null;
    pendingUserTextRef.current = text;
    let submissionId: string | null = null;
    setPendingSend(text);
    try {
      if (app instanceof CompanionAppClient) {
        companionPendingIdRef.current = null;
        setStatusMsg('正在向电脑端提交输入…');
        const delivery = await app.sendCompanionInput(text);
        if (!delivery.ok) {
          throw new Error(delivery.error ?? '电脑端未能接收消息，原指令已放回输入框');
        }
        const failure = delivery.id && earlyCompanionFailures.current.get(delivery.id);
        if (failure) throw new Error(failure);
        companionPendingIdRef.current = delivery.id ?? null;
        setStatusMsg('已加入电脑端队列，等待侧栏发起演绎。');
        return true;
      }
      if (useDirector) {
        // getRandomValues also works in restricted/non-secure iframe contexts where randomUUID is absent.
        const bytes = window.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const id = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
        submissionId = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
      }
      submissionIdRef.current = submissionId;
      let injectedPrompts: ScriptInjectedPrompt[] = [];
      if (frontend && frontend.helperScripts.length > 0 && runtimeReady && runtimeRef.current) {
        setStatusMsg('正在运行卡片战前脚本与副模型解析...');
        try {
          injectedPrompts = await runtimeRef.current.prepareGeneration(text, swipeBase ? 'swipe' : 'normal');
        } catch {
          injectedPrompts = [];
        }
      }
      setStatusMsg(
        useDirector
          ? data?.config.directorSubagentType === 'story-writer-enhanced'
            ? '已交由导演派发加强版子智能体落笔（写手复用中，用满轮数或上下文超限后销毁并同步）...'
            : data?.config.directorSubagentType === 'self'
              ? '已交由导演派发内置 self 子智能体落笔（写手复用中，用满轮数或上下文超限后销毁并同步）...'
              : '已交由导演派发 story-writer 子智能体落笔（写手复用中，用满轮数或上下文超限后销毁并同步）...'
          : '已发送，等待角色落笔回应（完成后将自动同步）...',
      );
      let outboundText = text;
      if (submissionId) {
        const stageRes = await callAppTool(app, 'story_app_stage_director_input', {
          text,
          submissionId,
          paneId: paneIdRef.current,
          ...(origin?.companionId ? { companionId: origin.companionId } : {}),
          source: origin?.source ?? 'ui',
          ...(origin?.imTarget ? { imTarget: origin.imTarget } : {}),
          injectedPrompts,
        });
        if (stageRes?.isError || !stageRes?.structuredContent) throw new Error('未能准备这轮输入');
        const staged = stageRes.structuredContent as { nextTurnIndex?: unknown };
        // Older runtimes omit nextTurnIndex; the pane only holds the latest 200 turns, so that
        // fallback under-counts on long stories. It is display-only and never gates the turn.
        const nextTurnIndex =
          typeof staged.nextTurnIndex === 'number' && Number.isInteger(staged.nextTurnIndex) && staged.nextTurnIndex >= 1
            ? staged.nextTurnIndex
            : currentTurns.length + 1;
        outboundText = `第 #${nextTurnIndex} 楼 · 开始演绎 [${submissionId}]`;
      } else if (injectedPrompts.length > 0 || origin?.source === 'im') {
        try {
          await callAppTool(app, 'story_app_stage_director_input', {
            promptsOnly: origin?.source !== 'im',
            ...(origin?.source === 'im' ? { text, source:'im', imTarget: origin.imTarget } : {}),
            injectedPrompts,
          });
        } catch {
          // Preserve the native non-director path even if helper prompt staging fails.
        }
      }
      const payload = useStateless
        ? ({
            role: 'user',
            content: [{ type: 'text', text: outboundText }],
            _meta: { 'com.google.antigravity/message': { target: 'new' } },
          } as Parameters<App['sendMessage']>[0])
        : {
            role: 'user' as const,
            content: [{ type: 'text' as const, text: outboundText }],
          };
      const delivery = await app.sendMessage(payload);
      if (delivery.isError) throw new Error('宿主未接收消息');
      return true;
    } catch (err) {
      if (submissionId) await callAppTool(app, 'story_app_cancel_submission', { submissionId }).catch(() => {});
      if (submissionIdRef.current === submissionId) submissionIdRef.current = null;
      setPendingSend(null);
      const restored = swipeBase && await restoreSwipe(swipeBase);
      if (!restored) {
        composerTextRef.current = text;
        setComposerText(text);
      }
      const errText = err instanceof Error ? err.message : String(err);
      setStatusMsg(restored ? `发送失败，已恢复原回复（${errText}）` : `发送失败: ${errText}`);
      if (origin?.helper) setHelperNotice('发送未确认。' + errText + ' 请返回聊天核对后再试。');
      if (origin?.companionId) {
        void callAppTool(app, 'story_app_companion_report_result', {
          id: origin.companionId,
          ok: false,
          error: `电脑端发送失败：${errText}`,
        }).catch(() => undefined);
      }
      emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
      return false;
    } finally {
      earlyCompanionFailures.current.clear();
      pendingUserTextRef.current = null;
      sendingRef.current = false;
    }
  }
  sendTextToChatRef.current = sendTextToChat;

  async function restorePendingInput() {
    const app = appRef.current;
    const submissionId = submissionIdRef.current;
    if (!pendingSend || sendingRef.current) return;
    if (!submissionId) {
      // Ordinary host chat doesn't provide a submission handle. This clears UI waiting only.
      setPendingSend(null);
      setStatusMsg('已结束侧栏等待，未取消左侧生成；如果要重发，请先在左侧停止原回复。');
      return;
    }
    if (!app) return;
    sendingRef.current = true;
    try {
      const result = await callAppTool(app, 'story_app_cancel_submission', { submissionId });
      if (result?.isError || !result?.structuredContent) throw new Error('取消未确认');
      if (submissionIdRef.current !== submissionId) return;
      submissionIdRef.current = null;
      setPendingSend(null);
      if (result.structuredContent.canceled && data?.pendingSwipe && await restoreSwipe(data)) {
        emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
        setStatusMsg('已取消重 Roll，恢复原回复。');
        return;
      }
      if (result.structuredContent.canceled && !composerTextRef.current.trim()) {
        composerTextRef.current = pendingSend;
        setComposerText(pendingSend);
      }
      setStatusMsg(result.structuredContent.canceled ? '已撤销本轮落盘资格，可编辑后重发。' : '这轮已结束或不再有效。');
      emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
    } catch {
      setStatusMsg('暂时无法取消这轮，请稍后重试。');
    } finally {
      sendingRef.current = false;
    }
  }

  async function prepareReplay(turn: StoryTurnItem | undefined) {
    if (!turn || !canMessage || rollingBack || pendingSend || sendingRef.current || swiping.current || updateFlowLocked) return;
    setRollingBack(true);
    try {
      const ok = await callTool('story_app_rollback_turn', { turnId: turn.turnId, inclusive: false });
      if (!ok) return;
      const prompt = turn.userMessage ?? '';
      composerTextRef.current = prompt;
      setComposerText(prompt);
      composerRef.current?.focus();
      setStatusMsg(prompt.trim()
        ? `已撤回第 #${turn.index} 楼并将原指令填回输入框，按 Enter 即可重发`
        : `已撤回第 #${turn.index} 楼，请输入新指令`);
    } finally {
      setRollingBack(false);
    }
  }

  async function uploadCardFile(file: File, replaceTarget?: { id: string; name: string }) {
    const actionLabel = replaceTarget ? `更新角色卡「${replaceTarget.name}」` : `导入角色卡 ${file.name}`;
    setStatusMsg(`正在解析 ${file.name}...`);
    try {
      const isPng = file.name.toLowerCase().endsWith('.png');
      let jsonText: string;
      let avatarDataUrl: string | undefined;
      if (isPng) {
        const unpacked = await unpackCharacterCardPng(file);
        jsonText = unpacked.jsonText;
        avatarDataUrl = unpacked.avatarDataUrl;
      } else {
        jsonText = await file.text();
        JSON.parse(jsonText);
      }
      const staged = await stageUploadText(jsonText, `角色卡 ${file.name}`);
      if (!staged) return;
      setStatusMsg(`正在保存 ${file.name}...`);
      const ok = await callTool('story_app_import_card', {
        filename: file.name,
        ...staged,
        avatarDataUrl,
        isPng: false,
        setActive: replaceTarget ? false : true,
        ...(replaceTarget ? { replaceCardId: replaceTarget.id } : {}),
      });
      if (ok) {
        if (replaceTarget) {
          setCardAvatarRefresh((rev) => rev + 1);
          setStatusMsg(`已更新角色卡「${replaceTarget.name}」（原聊天记录与存档已保留）`);
        } else {
          setCardLibraryEpoch((rev) => rev + 1);
          setStatusMsg(`已导入并启用角色卡: ${file.name}`);
        }
      }
    } catch (err) {
      setStatusMsg(`${actionLabel}失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleCardUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await uploadCardFile(file);
    } finally {
      e.target.value = '';
    }
  }

  async function handleCardReplace(id: string, name: string, file: File) {
    await uploadCardFile(file, { id, name });
  }

  async function handlePresetUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    e.currentTarget.value = '';
    const targetId = activePreset?.id;
    const request = ++regexFileRequestRef.current;
    setStatusMsg(`正在解析社区预设 ${file.name}...`);
    try {
      const jsonText = await file.text();
      if (request !== regexFileRequestRef.current) return;
      const raw: unknown = JSON.parse(jsonText);
      if (isRegexImportJson(raw)) {
        stageRegexImport({ scope: 'preset', targetId }, file.name, jsonText, raw);
        return;
      }
      const staged = await stageUploadText(jsonText, `预设 ${file.name}`);
      if (!staged) return;
      const ok = await callTool('story_app_import_preset', {
        filename: file.name,
        ...staged,
        setActive: true,
      });
      if (ok) {
        setStatusMsg(`已导入并启用预设: ${file.name}`);
      }
    } catch (err) {
      if (request === regexFileRequestRef.current) {
        setStatusMsg(`导入预设失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async function importGlobalHelpers(file: File) {
    let saved = false;
    await runScriptMutation(async () => {
      try {
        const text = prepareGlobalHelperImport(await file.text(), file.name);
        const staged = await stageUploadText(text, '全局助手');
        if (!staged) return;
        const result = await callTool('story_app_import_helper_script', { filename: file.name, mode: 'append', ...staged });
        if (result?.config) {
          saved = true;
          setStatusMsg('全局助手已导入，请手动启用可信脚本。');
        }
      } catch (err) {
        setStatusMsg(`导入助手脚本失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    return saved;
  }

  async function importManagedExtensions(fileList: FileList) {
    const app = appRef.current;
    if (!app) {
      setStatusMsg('导入托管扩展失败: 酒馆侧栏尚未连接');
      return;
    }
    const files = Array.from(fileList);
    if (files.length === 0) return;
    try {
      const zipFile = files.find((f) => /\.zip$/i.test(f.name));
      if (zipFile) {
        const buf = await zipFile.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const b64 = btoa(bin);
        const staged = await stageUploadText(b64, `扩展包 ${zipFile.name}`);
        if (!staged) return;
        const res = await callAppTool(app, 'story_app_managed_extension', {
          action: 'installZip',
          filename: zipFile.name,
          ...(staged.uploadId ? { uploadId: staged.uploadId } : { zipBase64: staged.jsonText }),
        });
        const sc = res?.structuredContent as {
          ok?: boolean;
          installed?: ManagedExtensionInfo;
          warning?: string;
          extensions?: ManagedExtensionInfo[];
        } | undefined;
        if (res?.isError || !sc?.ok) {
          const msg = (res?.content ?? []).map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join(' ');
          throw new Error(msg || '扩展包安装失败');
        }
        if (sc.extensions) {
          setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
        }
        setStatusMsg(
          sc.warning
            ? `已导入扩展「${sc.installed?.displayName ?? zipFile.name}」（默认关闭）· 提示：${sc.warning}`
            : `已导入托管扩展「${sc.installed?.displayName ?? zipFile.name}」（默认关闭，请手动启用）`,
        );
        return;
      }

      const fileEntries: Array<{ name: string; content: string; encoding: 'utf8' }> = [];
      for (const f of files) {
        fileEntries.push({
          name: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          content: await f.text(),
          encoding: 'utf8',
        });
      }
      const payloadJson = JSON.stringify(fileEntries);
      const staged = await stageUploadText(payloadJson, `扩展文件 (${files.length})`);
      if (!staged) return;
      const res = await callAppTool(app, 'story_app_managed_extension', {
        action: 'installFiles',
        filename: files[0]?.name || 'custom-extension',
        ...(staged.uploadId ? { uploadId: staged.uploadId } : { files: fileEntries }),
      });
      const sc = res?.structuredContent as {
        ok?: boolean;
        installed?: ManagedExtensionInfo;
        warning?: string;
        extensions?: ManagedExtensionInfo[];
      } | undefined;
      if (res?.isError || !sc?.ok) {
        const msg = (res?.content ?? []).map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join(' ');
        throw new Error(msg || '扩展文件安装失败');
      }
      if (sc.extensions) {
        setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
      }
      setStatusMsg(
        sc.warning
          ? `已导入扩展「${sc.installed?.displayName ?? files[0].name}」（默认关闭）· 提示：${sc.warning}`
          : `已导入托管扩展「${sc.installed?.displayName ?? files[0].name}」（默认关闭，请手动启用）`,
      );
    } catch (err) {
      setStatusMsg(`导入托管扩展失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function installManagedExtensionFromUrl(url: string, branch?: string): Promise<boolean> {
    const app = appRef.current;
    if (!app) {
      setStatusMsg('在线安装托管扩展失败: 酒馆侧栏尚未连接');
      return false;
    }
    const cleanUrl = url.trim();
    if (!cleanUrl) return false;
    try {
      setStatusMsg(`正在下载托管扩展: ${cleanUrl} ...`);
      const res = await callAppTool(
        app,
        'story_app_managed_extension',
        {
          action: 'installUrl',
          url: cleanUrl,
          ...(branch?.trim() ? { branch: branch.trim() } : {}),
        },
        { timeout: 120_000 },
      );
      const sc = res?.structuredContent as
        | {
            ok?: boolean;
            installed?: ManagedExtensionInfo;
            warning?: string;
            extensions?: ManagedExtensionInfo[];
          }
        | undefined;
      if (res?.isError || !sc?.ok) {
        const msg = (res?.content ?? [])
          .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
          .filter(Boolean)
          .join(' ');
        throw new Error(msg || '在线下载扩展失败');
      }
      if (sc.extensions) {
        setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
      }
      if (sc.installed?.id) {
        const installedId = sc.installed.id;
        clearManagedExtAttempted(installedId);
        setManagedExtUpdateChecks((prev) => {
          if (!(installedId in prev)) return prev;
          const next = { ...prev };
          delete next[installedId];
          return next;
        });
      }
      setStatusMsg(
        sc.warning
          ? `已在线安装扩展「${sc.installed?.displayName ?? cleanUrl}」（默认关闭）· 提示：${sc.warning}`
          : `已在线安装托管扩展「${sc.installed?.displayName ?? cleanUrl}」（默认关闭，请手动启用）`,
      );
      return true;
    } catch (err) {
      setStatusMsg(`在线安装托管扩展失败: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  async function checkManagedExtensionUpdates(id?: string): Promise<void> {
    const app = appRef.current;
    if (!app) {
      setStatusMsg('检查扩展更新失败: 酒馆侧栏尚未连接');
      return;
    }
    try {
      setStatusMsg('正在检查托管扩展更新...');
      const res = await callAppTool(
        app,
        'story_app_managed_extension',
        {
          action: 'checkUpdate',
          ...(id ? { id } : {}),
        },
        { timeout: 120_000 },
      );
      const sc = res?.structuredContent as
        | {
            ok?: boolean;
            checks?: ManagedExtensionUpdateCheck[];
          }
        | undefined;
      if (res?.isError || !sc?.ok) {
        const msg = (res?.content ?? [])
          .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
          .filter(Boolean)
          .join(' ');
        throw new Error(msg || '检查更新失败');
      }
      const list = sc.checks ?? [];
      setManagedExtUpdateChecks((prev) => {
        const next = { ...prev };
        for (const item of list) {
          next[item.id] = item;
        }
        return next;
      });
      const hasUpdateCount = list.filter((c) => c.hasUpdate).length;
      const errCount = list.filter((c) => Boolean(c.error)).length;
      if (hasUpdateCount > 0) {
        setStatusMsg(
          `检查完成：发现 ${hasUpdateCount} 个托管扩展可更新${errCount > 0 ? `（${errCount} 个检查异常）` : ''}`,
        );
      } else if (errCount > 0) {
        setStatusMsg(`检查完成：${errCount} 个扩展检查失败，其余未发现更新`);
      } else {
        setStatusMsg('检查完成：所有可检测的托管扩展均已是最新版本');
      }
    } catch (err) {
      setStatusMsg(`检查托管扩展更新失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function applyManagedExtensionUpdate(opts: { id?: string; all?: boolean }): Promise<void> {
    const app = appRef.current;
    if (!app) {
      setStatusMsg('更新托管扩展失败: 酒馆侧栏尚未连接');
      return;
    }
    try {
      setStatusMsg(opts.all ? '正在批量更新托管扩展...' : `正在更新托管扩展 ${opts.id ?? ''} ...`);
      const res = await callAppTool(
        app,
        'story_app_managed_extension',
        {
          action: 'update',
          ...(opts.all ? { all: true } : { id: opts.id }),
        },
        { timeout: 120_000 },
      );
      const sc = res?.structuredContent as
        | {
            ok?: boolean;
            updated?: ManagedExtensionInfo[];
            errors?: string[];
            extensions?: ManagedExtensionInfo[];
          }
        | undefined;
      if (res?.isError || !sc?.ok) {
        const msg = (res?.content ?? [])
          .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
          .filter(Boolean)
          .join(' ');
        throw new Error(msg || '更新扩展失败');
      }
      if (sc.extensions) {
        setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
      }
      const updatedList = sc.updated ?? [];
      let anyCurrentlyLoaded = false;
      for (const item of updatedList) {
        clearManagedExtAttempted(item.id);
        if (managedExtLoadedRef.current.has(item.id)) {
          anyCurrentlyLoaded = true;
        }
      }
      setManagedExtUpdateChecks((prev) => {
        const next = { ...prev };
        for (const item of updatedList) {
          next[item.id] = {
            id: item.id,
            checkable: true,
            hasUpdate: false,
            currentVersion: item.version,
            remoteVersion: item.version,
            currentCommitSha: item.commitSha,
            remoteCommitSha: item.commitSha,
            repoUrl: item.repoUrl,
            branch: item.branch,
          };
        }
        return next;
      });
      const partialErrors = sc.errors ?? [];
      if (updatedList.length === 0) {
        setStatusMsg(
          partialErrors.length > 0
            ? `批量更新失败: ${partialErrors.join('；')}`
            : '未发现需要更新的托管扩展',
        );
      } else {
        const names = updatedList.map((u) => `${u.displayName} v${u.version}`).join('、');
        const partialSuffix =
          partialErrors.length > 0 ? `；部分失败：${partialErrors.join('；')}` : '';
        setStatusMsg(
          anyCurrentlyLoaded
            ? `已更新 ${names}（刷新侧栏后加载新版脚本）${partialSuffix}`
            : `已更新托管扩展：${names}${partialSuffix}`,
        );
      }
    } catch (err) {
      setStatusMsg(`更新托管扩展失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function updateManagedExtension(id: string): Promise<void> {
    await applyManagedExtensionUpdate({ id });
  }

  async function updateAllManagedExtensions(): Promise<void> {
    await applyManagedExtensionUpdate({ all: true });
  }

  async function deleteManagedExtension(id: string) {
    const app = appRef.current;
    if (!app) return;
    try {
      clearManagedExtAttempted(id);
      disposeManagedExtGraphs(id);
      removeManagedExtStyleTags(id);
      const res = await callAppTool(app, 'story_app_managed_extension', { action: 'delete', id });
      const sc = res?.structuredContent as { ok?: boolean; extensions?: ManagedExtensionInfo[] } | undefined;
      if (!res?.isError && sc?.extensions) {
        setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
        setManagedExtErrors((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setManagedExtUpdateChecks((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setStatusMsg(`已移除托管扩展 ${id}（刷新侧栏后完全卸载）`);
      }
    } catch (err) {
      setStatusMsg(`移除托管扩展失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function stageRegexImport(target: RegexTarget, fileName: string, jsonText: string, raw: unknown) {
    const count = parseRegexImportJson(raw).length;
    setPendingRegexImport({ ...target, fileName, jsonText, count });
    setStatusMsg(target.scope === 'preset' && !target.targetId
      ? '已识别正则 JSON。请先激活要导入的预设。'
      : '已识别正则 JSON。请选择追加合并或覆盖替换。');
  }

  async function handleRegexFile(target: RegexTarget, file: File) {
    const request = ++regexFileRequestRef.current;
    try {
      const jsonText = await file.text();
      if (request !== regexFileRequestRef.current) return;
      stageRegexImport(target, file.name, jsonText, JSON.parse(jsonText));
    } catch (error) {
      if (request === regexFileRequestRef.current) {
        setStatusMsg(`读取正则失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  async function runScriptMutation(operation: () => Promise<void>) {
    if (regexBusyRef.current) return;
    regexBusyRef.current = true;
    setRegexBusy(true);
    try {
      await operation();
    } finally {
      regexBusyRef.current = false;
      setRegexBusy(false);
    }
  }

  async function loadRegexRule(target: RegexTarget, index: number, revision: string): Promise<RegexScript> {
    const app = appRef.current;
    if (!app) throw new Error('酒馆面板尚未连接');
    let offset = 0;
    const parts: string[] = [];
    for (;;) {
      const result = await callAppTool(app, 'story_app_get_regex', { ...target, revision, index, offset });
      if (result.isError) {
        throw new Error(result.content?.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ') || '读取正则失败');
      }
      const page = result.structuredContent as { chunk?: string; next?: number | null } | undefined;
      if (!page || typeof page.chunk !== 'string' || !page.chunk.length) throw new Error('正则内容读取不完整');
      parts.push(page.chunk);
      if (page.next === null) break;
      if (page.next !== offset + page.chunk.length) throw new Error('正则分页位置无效');
      offset = page.next;
    }
    return JSON.parse(parts.join('')) as RegexScript;
  }

  function renderRegexManager(
    title: string, target: RegexTarget, revision: string | undefined, rules: RegexSummary[] = [],
  ) {
    const pending = pendingRegexImport?.scope === target.scope &&
      (pendingRegexImport.targetId === target.targetId ||
        (target.scope === 'preset' && pendingRegexImport.targetId === undefined))
      ? pendingRegexImport : undefined;
    return (
      <RegexManager
        key={`${target.scope}:${target.targetId ?? ''}`}
        title={title}
        rules={rules}
        revision={revision}
        disabled={regexBusy || !revision}
        pendingImport={pending}
        loadRule={(index, loadedRevision) => loadRegexRule(target, index, loadedRevision)}
        saveRule={async (index, loadedRevision, patch) => {
          if (regexBusyRef.current) throw new Error('另一项正则操作正在执行，请稍后重试');
          await runScriptMutation(async () => {
            const staged = await stageUploadText(JSON.stringify(patch), '正则修改');
            if (!staged) throw new Error('正则修改上传未完成');
            const result = await callTool('story_app_edit_regex', {
              ...target, revision: loadedRevision, index, ...staged,
            }, { throwOnError: true });
            if (!result?.config) throw new Error('未收到正则保存确认，请刷新列表后重试');
            setStatusMsg('正则脚本已保存。');
          });
        }}
        onPickFile={file => handleRegexFile(target, file)}
        onCancelImport={() => setPendingRegexImport(null)}
        onImport={(mode: RegexImportMode) => {
          if (!pending || !revision) return;
          void runScriptMutation(async () => {
            const staged = await stageUploadText(pending.jsonText, `正则 ${pending.fileName}`);
            if (!staged) return;
            setStatusMsg(`正在导入正则 ${pending.fileName}...`);
            const ok = await callTool('story_app_import_regex', { ...target, revision, mode, ...staged });
            if (!ok) return;
            setPendingRegexImport(current => current === pending ? null : current);
            setStatusMsg(`已${mode === 'replace' ? '覆盖导入' : '追加导入'} ${pending.count} 条正则到${title}。`);
          });
        }}
        onManage={(mutation: RegexMutation) => {
          if (!revision) return;
          void runScriptMutation(async () => {
            const ok = await callTool('story_app_manage_regex', { ...target, revision, ...mutation });
            if (!ok) return;
            const action = mutation.action === 'clear' ? '清空'
              : mutation.action === 'delete' ? '删除' : mutation.disabled ? '停用' : '启用';
            setStatusMsg(`已${action}${title}${mutation.action === 'clear' ? '' : '中的一条规则'}。`);
          });
        }}
      />
    );
  }

  async function handleLorebookUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg(`正在导入世界书 ${file.name}...`);
    try {
      const jsonText = await file.text();
      JSON.parse(jsonText);
      const staged = await stageUploadText(jsonText, `世界书 ${file.name}`);
      if (!staged) return;
      const ok = await callTool('story_app_import_lorebook', {
        filename: file.name,
        ...staged,
        activate: true,
      });
      if (ok) {
        setStatusMsg(`已导入世界书: ${file.name}`);
      }
    } catch (err) {
      setStatusMsg(`导入世界书失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  async function handleImportChatHistory(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setStatusMsg(`正在解析并上传聊天记录 ${file.name}...`);
      const text = await file.text();
      const staged = await stageUploadText(text, `聊天记录 ${file.name}`);
      if (!staged) return;
      setStatusMsg(`正在导入并保存聊天记录 ${file.name}...`);
      const ok = await callTool(
        'story_app_import_chat_history',
        {
          filename: file.name,
          ...staged,
        },
        { timeout: CHAT_HISTORY_IMPORT_TIMEOUT_MS },
      );
      if (ok) {
        const totalTurns = resolveImportedChatTurnCount(ok);
        setStatusMsg(`已导入聊天记录: ${file.name}（共 ${totalTurns} 轮）`);
      }
    } catch (err) {
      setStatusMsg(`导入聊天记录失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  async function handleForkBranch() {
    await callTool('story_app_prepare_fork', {});
    const app = appRef.current;
    if (app && canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: '请从当前分支点无缝续写下一轮剧情。' }],
          _meta: { 'com.google.antigravity/message': { target: 'new' } },
        } as Parameters<App['sendMessage']>[0]);
        setStatusMsg('已拉起全新分支会话，新窗口将自动接力修剪后的楼层！');
        return;
      } catch {
        // Fallback to manual new chat
      }
    }
    setStatusMsg('分支状态已就绪！请新建对话，系统将自动接力修剪后的楼层。');
  }

  const activeCard = useMemo(() => {
    if (!data?.config.activeCardId) return null;
    return data.cards.find((c) => c.id === data.config.activeCardId) ?? null;
  }, [data]);
  const activeEmbeddedEdit = editingEmbeddedLore?.cardId === activeCard?.id ? editingEmbeddedLore : null;

  const activePreset = useMemo(() => {
    if (!data?.config.activePresetId) return null;
    return data.presets.find((p) => p.id === data.config.activePresetId) ?? null;
  }, [data]);
  {
    const target = completionSettingsRef.current;
    const nextPresetId = data ? (activePreset?.id ?? null) : completionSettingsPresetIdRef.current;
    const prevPresetId = completionSettingsPresetIdRef.current;
    const switchedRealPreset =
      typeof prevPresetId === 'string' &&
      prevPresetId.length > 0 &&
      nextPresetId !== prevPresetId;
    if (data) {
      completionSettingsPresetIdRef.current = nextPresetId;
    }

    if (switchedRealPreset) {
      for (const k of Object.keys(target)) {
        delete target[k];
      }
    }
    if (activePreset?.samplingMeta && typeof activePreset.samplingMeta === 'object') {
      Object.assign(target, activePreset.samplingMeta);
    }
    target.preset_settings_openai = activePreset?.name ?? 'Default';

    const presetPrompts = activePreset?.prompts ?? [];
    const presetIds = new Set(presetPrompts.map((p) => p.identifier));
    const prevPrompts =
      !switchedRealPreset && Array.isArray(target.prompts)
        ? (target.prompts as Array<Record<string, unknown>>)
        : [];
    const existingById = new Map<string, Record<string, unknown>>();
    const extraRuntimePrompts: Array<Record<string, unknown>> = [];
    for (const item of prevPrompts) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.identifier === 'string' ? item.identifier : '';
      if (id && presetIds.has(id)) {
        existingById.set(id, item);
      } else {
        extraRuntimePrompts.push(item);
      }
    }
    const nextPrompts: Array<Record<string, unknown>> = presetPrompts.map((p) => {
      const existing = existingById.get(p.identifier);
      if (existing) {
        existing.name = p.name;
        existing.role = p.role || (typeof existing.role === 'string' && existing.role ? existing.role : 'system');
        existing.enabled = p.enabled;
        existing.marker = p.marker;
        if (!('system_prompt' in existing)) existing.system_prompt = false;
        if (typeof existing.content !== 'string') existing.content = '';
        return existing;
      }
      return {
        identifier: p.identifier,
        name: p.name,
        role: p.role || 'system',
        enabled: p.enabled,
        marker: p.marker,
        system_prompt: false,
        content: '',
      };
    });
    nextPrompts.push(...extraRuntimePrompts);
    if (Array.isArray(target.prompts)) {
      (target.prompts as Array<Record<string, unknown>>).splice(
        0,
        (target.prompts as Array<Record<string, unknown>>).length,
        ...nextPrompts,
      );
    } else {
      target.prompts = nextPrompts;
    }

    const baseOrder = presetPrompts.map((p) => ({ identifier: p.identifier, enabled: p.enabled }));
    const prevPromptOrder =
      !switchedRealPreset && Array.isArray(target.prompt_order)
        ? (target.prompt_order as Array<{ character_id?: number; order?: Array<{ identifier: string; enabled: boolean }> }>)
        : [];
    const prevGlobalSlot = prevPromptOrder.find((entry) => entry && entry.character_id === 100001);
    const extraOrderItems = (Array.isArray(prevGlobalSlot?.order) ? prevGlobalSlot!.order! : []).filter(
      (o) => o && typeof o.identifier === 'string' && !presetIds.has(o.identifier),
    );
    const mergedOrder = [...baseOrder, ...extraOrderItems];
    if (Array.isArray(target.prompt_order) && target.prompt_order.length >= 2) {
      const arr = target.prompt_order as Array<Record<string, unknown>>;
      if (!arr[0] || typeof arr[0] !== 'object') arr[0] = { character_id: 100000, order: [] };
      if (!Array.isArray(arr[0].order)) arr[0].order = [];
      if (!arr[1] || typeof arr[1] !== 'object') arr[1] = { character_id: 100001, order: mergedOrder };
      else {
        arr[1].character_id = 100001;
        arr[1].order = mergedOrder;
      }
    } else {
      target.prompt_order = [
        { character_id: 100000, order: [] },
        { character_id: 100001, order: mergedOrder },
      ];
    }

    if (
      switchedRealPreset ||
      !target.extensions ||
      typeof target.extensions !== 'object' ||
      Array.isArray(target.extensions)
    ) {
      target.extensions = { regex_scripts: [] };
    } else {
      const extObj = target.extensions as Record<string, unknown>;
      if (!Array.isArray(extObj.regex_scripts)) {
        extObj.regex_scripts = [];
      }
    }
  }

  // Include backend content hashes so equal-length edits invalidate the stage.
  // Disabled global imports should not restart existing card or preset scripts.
  const enabledHelperSig = useMemo(() => JSON.stringify([
    activeCard?.id, activePreset?.id, activeCard?.helperScripts, activePreset?.helperScripts,
    data?.globalHelperScripts?.filter(script => script.enabled),
  ]), [activeCard, activePreset, data?.globalHelperScripts]);
  const needsFrontend = !data?.panelPreview && Boolean(
    activeCard?.hasHelperScripts || activeCard?.hasFrontendHtml ||
    activePreset?.helperScripts?.some(s => s.enabled) || data?.globalHelperScripts?.some(s => s.enabled)
  );
  const frontend = needsFrontend && cardFrontend?.signature === enabledHelperSig &&
    cardFrontend.payload.cardId === (activeCard?.id ?? '') &&
    (!('presetId' in cardFrontend.payload) || (cardFrontend.payload.presetId ?? null) === (activePreset?.id ?? null))
    ? cardFrontend.payload : null;
  frontendRef.current = frontend;
  const cardKey = data?.config.activeCardId ?? '';
  const slotKey = data?.activeChatSlot ?? 'default';
  const savedSnapshots = useMemo(() => new Map<string, Record<string, unknown> | null>(), [cardKey, slotKey]);
  // A new turn can notify scripts before the saved snapshots arrive. Keep the last two
  // observed assistant states available until their persisted versions have been read.
  const recentSnapshots = useMemo(() => new Map<string, Record<string, unknown>>(), [cardKey, slotKey]);
  const newestTurnId = data?.storyTurns?.at(-1)?.turnId;
  useLayoutEffect(() => {
    if (!newestTurnId || !data?.statData) return;
    recentSnapshots.delete(newestTurnId);
    recentSnapshots.set(newestTurnId, data.statData);
    if (recentSnapshots.size > 2) recentSnapshots.delete(recentSnapshots.keys().next().value!);
  }, [newestTurnId, data?.statData, recentSnapshots]);
  const [hydratedSnapshots, setHydratedSnapshots] = useState<typeof savedSnapshots | null>(null);
  const historicalIds = JSON.stringify((data?.storyTurns ?? []).slice(0, -1).map(turn => turn.turnId));
  const needsScriptHistory = Boolean(frontend?.helperScripts.length);
  useEffect(() => {
    if (!needsScriptHistory || !appRef.current) return;
    const app = appRef.current;
    const ids: string[] = JSON.parse(historicalIds);
    const currentIds = new Set(ids);
    for (const id of savedSnapshots.keys()) if (!currentIds.has(id)) savedSnapshots.delete(id);
    const missing = ids.filter(id => !savedSnapshots.has(id));
    let cancelled = false;
    async function preload() {
      for (let start = 0; start < missing.length && !cancelled;) {
        const turnIds = missing.slice(start, start + 16);
        const result = await callAppTool(app, 'story_app_get_turn_stat_data', { cardId: cardKey, chatSlot: slotKey, turnIds });
        const snapshots = result.structuredContent?.snapshots as Record<string, Record<string, unknown> | null> | undefined;
        if (result.isError || !snapshots) throw new Error('读取历史楼层变量失败');
        const received = turnIds.filter(id => Object.hasOwn(snapshots, id));
        if (!received.length) throw new Error('历史楼层变量响应缺失');
        if (!cancelled) for (const id of received) {
          if (!savedSnapshots.has(id)) savedSnapshots.set(id, snapshots[id]);
        }
        start += received.length;
      }
    }
    void preload().catch(() => {
      if (!cancelled) setStatusMsg('部分历史楼层变量未能读取');
    }).finally(() => {
      if (!cancelled) setHydratedSnapshots(savedSnapshots);
    });
    return () => { cancelled = true; };
  }, [cardKey, slotKey, historicalIds, needsScriptHistory, savedSnapshots, runtimeRevision]);
  const floorCharacter = activeCard?.charData ?? frontend?.charData;
  const floorAvatar = activeCard?.avatar ?? frontend?.charData?.avatar;
  const floorExtensions = frontend?.customExtensions;
  const presetNames = useMemo(
    () => (data?.presets ?? []).map((p) => p.name),
    [data?.presets],
  );
  const activePresetName = activePreset?.name ?? null;
  // Bootstrap polling returns fresh objects for unchanged character data. Preserve the
  // frame when only object identity changes, including for cards without helper scripts.
  const floorCardContext = useMemo(() => ({
    cardId: cardKey,
    chatSlot: slotKey,
    charData: floorCharacter && { ...floorCharacter, avatar: floorAvatar },
    customExtensions: floorExtensions,
    presetNames,
    activePresetName,
  }), [cardKey, slotKey, floorExtensions, floorCharacter?.name, floorAvatar,
    floorCharacter?.description, floorCharacter?.personality, floorCharacter?.scenario,
    floorCharacter?.first_mes, JSON.stringify(floorCharacter?.tags),
    JSON.stringify(presetNames), activePresetName]);
  const loadFloorSnapshot = useCallback(async (turnId: string) => {
    if (savedSnapshots.has(turnId)) return savedSnapshots.get(turnId) ?? null;
    const result = appRef.current
      ? await callAppTool(appRef.current, 'story_app_get_turn_stat_data', { cardId: cardKey, chatSlot: slotKey, turnId })
      : undefined;
    const snapshot = result?.structuredContent as { found: boolean; statData?: Record<string, unknown> } | undefined;
    if (result?.isError || !snapshot) throw new Error('读取楼层变量失败');
    const value = snapshot.found ? snapshot.statData ?? {} : null;
    if (!savedSnapshots.has(turnId)) savedSnapshots.set(turnId, value);
    return savedSnapshots.get(turnId) ?? null;
  }, [cardKey, slotKey, savedSnapshots]);
  const revisions = useMemo(() => new Map<string, string>(), [cardKey, slotKey]);
  const opening = activeCard?.allGreetings?.[activeCard.activeGreetingIndex ?? 0] ?? activeCard?.firstMessage;
  const chatBuffer = useMemo(() => [] as Array<{ name: string; is_user: boolean; is_system: boolean; mes: string; message: string }>, [cardKey, slotKey]);
  const chatBufferRef = useRef(chatBuffer);
  chatBufferRef.current = chatBuffer;
  const chatView = useMemo(() => buildChatRows({
    opening,
    characterName: activeCard?.name || 'Character',
    userName: data?.config.legacyUserName || data?.config.userName || 'User',
    activeGreetingIndex: activeCard?.activeGreetingIndex ?? 0,
    greetings: activeCard?.allGreetings?.length ? activeCard.allGreetings : [opening ?? ''],
    turns: data?.storyTurns ?? [],
    statData: data?.statData,
    savedSnapshots,
    recentSnapshots,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [opening, activeCard?.name, activeCard?.activeGreetingIndex, activeCard?.allGreetings,
    data?.config.legacyUserName, data?.config.userName, data?.storyTurns, data?.statData, savedSnapshots, recentSnapshots]);
  const storedChat = chatView.rows as unknown as Array<{ name: string; is_user: boolean; is_system: boolean; mes: string; message: string }>;
  const chatViewRef = useRef(chatView);
  chatViewRef.current = chatView;
  function readWorldbookCached(name: string, format: 'native' | 'helper') {
    const app = appRef.current;
    if (!app) return Promise.reject(new Error('酒馆面板尚未连接'));
    const cacheKey = `${cardKey}\0${format}\0${name}`;
    const existing = worldbookCacheRef.current.get(cacheKey);
    if (existing) {
      return existing as Promise<Awaited<ReturnType<typeof readWorldbook>>>;
    }
    const pending = readWorldbook(app, { bookName: name, cardId: cardKey }, format).then(
      (result) => {
        if (!result) worldbookCacheRef.current.delete(cacheKey);
        return result;
      },
      (err) => {
        worldbookCacheRef.current.delete(cacheKey);
        throw err;
      },
    );
    worldbookCacheRef.current.set(cacheKey, pending);
    return pending;
  }
  function invalidateWorldbookCache(name?: string) {
    if (!name) {
      worldbookCacheRef.current.clear();
      return;
    }
    worldbookCacheRef.current.delete(`${cardKey}\0native\0${name}`);
    worldbookCacheRef.current.delete(`${cardKey}\0helper\0${name}`);
  }
  async function loadWorldInfo(name: string) {
    const result = await readWorldbookCached(name, 'native');
    if (!result) return null;
    revisions.set(name, result.revision);
    return result.value as NativeWorldInfo;
  }
  async function persistWorldbookWithReceipt(
    target: WorldbookTarget,
    name: string,
    document: NativeWorldInfo,
    opts: { revision?: string; createIfMissing?: boolean },
  ): Promise<{
    saved: true;
    created?: boolean;
    bookId?: string;
    bookName?: string;
    revision: string;
    worldbookNames?: string[];
  }> {
    const app = appRef.current;
    if (!app) throw new Error('酒馆面板尚未连接');
    const payload = await stageUploadText(JSON.stringify(document), '世界书 ' + name);
    if (!payload) throw new Error('世界书上传未完成');
    const result = await callAppTool(app, 'story_app_save_worldinfo', {
      ...target,
      ...(opts.revision ? { revision: opts.revision } : {}),
      ...(opts.createIfMissing ? { createIfMissing: true } : {}),
      ...payload,
    });
    const receipt = result.structuredContent as
      | {
          saved?: boolean;
          created?: boolean;
          bookId?: string;
          bookName?: string;
          revision?: string;
          worldbookNames?: string[];
        }
      | undefined;
    if (result.isError || !receipt?.saved || !receipt.revision) {
      throw new Error(
        result.content?.flatMap(x => x.type === 'text' ? [x.text] : []).join(' ') || '世界书保存失败',
      );
    }
    return { ...receipt, saved: true, revision: receipt.revision };
  }
  async function persistWorldbook(target: WorldbookTarget, name: string, document: NativeWorldInfo, revision: string) {
    const receipt = await persistWorldbookWithReceipt(target, name, document, { revision });
    return receipt.revision;
  }
  async function saveWorldInfo(name: string, document: NativeWorldInfo, _immediately = false) {
    if (!revisions.has(name)) await loadWorldInfo(name);
    const revision = revisions.get(name);
    const receipt = revision
      ? await persistWorldbookWithReceipt({ bookName: name, cardId: cardKey }, name, document, { revision })
      : await persistWorldbookWithReceipt({ bookName: name, cardId: cardKey }, name, document, { createIfMissing: true });
    revisions.set(name, receipt.revision);
    invalidateWorldbookCache(name);
    if (receipt.created || Array.isArray(receipt.worldbookNames)) {
      const nextNames = Array.isArray(receipt.worldbookNames)
        ? receipt.worldbookNames
        : Array.from(new Set([...collectAvailableWorldbookNames(), name]));
      syncWorldbookNamesState(nextNames);
      if (receipt.created) {
        scheduleBootstrapSync();
      } else {
        await reloadWorldInfoEditor(name);
      }
    } else {
      await reloadWorldInfoEditor(name);
    }
  }
  async function deleteWorldInfo(name: string): Promise<boolean> {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) return false;
    const app = appRef.current;
    if (!app) throw new Error('酒馆面板尚未连接');
    const res = await callAppTool(app, 'story_app_delete_worldbook', { name: trimmed });
    if (res?.isError) {
      throw new Error(
        res.content?.flatMap((x) => (x.type === 'text' ? [x.text] : [])).join(' ') || '删除世界书失败',
      );
    }
    const sc = (res?.structuredContent ?? {}) as {
      deleted?: boolean;
      worldbookNames?: string[];
    };
    revisions.delete(trimmed);
    invalidateWorldbookCache(trimmed);
    const nextNames = Array.isArray(sc.worldbookNames)
      ? sc.worldbookNames
      : collectAvailableWorldbookNames().filter((n) => n !== trimmed);
    syncWorldbookNamesState(nextNames);
    if (sc.deleted !== false) {
      scheduleBootstrapSync();
    }
    return Boolean(sc.deleted);
  }
  async function loadEditableWorldbook(target: WorldbookTarget) {
    const app = appRef.current;
    if (!app) throw new Error('酒馆面板尚未连接');
    const result = await readWorldbook(app, target, 'native');
    if (!result || Array.isArray(result.value)) throw new Error('找不到这本世界书');
    return { document: result.value, revision: result.revision };
  }
  async function saveExternalWorldbook(book: LorebookSummary, document: NativeWorldInfo, revision: string) {
    const savedRevision = await persistWorldbook({ bookId: book.id }, book.name, document, revision);
    invalidateWorldbookCache();
    const entries = Object.values(document.entries);
    setData(current => current && {
      ...current,
      lorebooks: current.lorebooks.map(item => item.id === book.id ? {
        ...item, entryCount: entries.length,
        constantCount: entries.filter(entry => entry.constant === true && entry.disable !== true).length,
      } : item),
    });
    return savedRevision;
  }
  async function saveEmbeddedWorldbookEntry(card: CardSummary, entryKey: string, document: NativeWorldInfo, revision: string) {
    const edited = document.entries[entryKey];
    if (!edited) throw new Error('找不到要保存的词条');
    const savedRevision = await persistWorldbook({ embeddedCardId: card.id, entryKey }, card.embeddedLorebookName || card.name, document, revision);
    invalidateWorldbookCache();
    setData(current => current && {
      ...current,
      cards: current.cards.map(item => item.id === card.id && item.embeddedLorebookEntries ? {
        ...item,
        embeddedLorebookEntries: item.embeddedLorebookEntries.map(entry => (entry.entryKey ?? entry.uid) === entryKey ? {
          ...entry,
          comment: typeof edited.comment === 'string' ? edited.comment : entry.comment,
          keys: Array.isArray(edited.key) ? edited.key.filter(value => typeof value === 'string') : entry.keys,
          constant: typeof edited.constant === 'boolean' ? edited.constant : entry.constant,
          enabled: typeof edited.disable === 'boolean' ? !edited.disable : entry.enabled,
          order: typeof edited.order === 'number' && Number.isFinite(edited.order) ? edited.order : entry.order,
          displayIndex: extractWorldInfoDisplayIndex(edited) ?? entry.displayIndex,
        } : entry),
      } : item),
    });
    return savedRevision;
  }
  async function reloadWorldInfoEditor(name: string) {
    const fresh = await handleGetWorldbook(name);
    if (!fresh.found) throw new Error('刷新世界书失败');
    setData(current => current && current.config.activeCardId === cardKey ? {
      ...current,
      cards: current.cards.map(card => card.id === cardKey && [card.embeddedLorebookName, card.charWorldbookName].includes(name)
        ? { ...card, embeddedLorebookCount: fresh.entries.length, embeddedLorebookEntries: fresh.entries.map(entry => ({
          entryKey: entry.entryKey, uid: String(entry.uid), comment: entry.comment ?? entry.name ?? '', keys: entry.keys ?? [],
          constant: entry.constant ?? false, enabled: entry.enabled ?? !entry.disable, order: entry.order ?? 100,
          displayIndex: entry.displayIndex,
        })) } : card),
      lorebooks: current.lorebooks.map(book => book.id === name || book.name === name ? { ...book, entryCount: fresh.entries.length } : book),
    } : current);
    await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, name, fresh.entries);
  }
  const persistExtensionSettingsNow = useCallback(async () => {
    if (companionMode) return;
    const app = appRef.current;
    if (!app) return;
    if (!extSettingsReadyRef.current) {
      extSettingsDirtyBeforeReadyRef.current = true;
      return;
    }
    try {
      const jsonText = JSON.stringify(extensionSettingsRef.current);
      if (jsonText.length <= 240_000) {
        await callAppTool(app, 'story_app_save_extension_settings', { jsonText, replace: true });
      } else {
        const chunkSize = 220_000;
        const totalChunks = Math.ceil(jsonText.length / chunkSize);
        const uploadId = `extset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        for (let i = 0; i < totalChunks; i += 1) {
          await callAppTool(app, 'story_app_upload_chunk', {
            uploadId,
            chunkIndex: i,
            totalChunks,
            data: jsonText.slice(i * chunkSize, (i + 1) * chunkSize),
          });
        }
        await callAppTool(app, 'story_app_save_extension_settings', { uploadId, replace: true });
      }
    } catch {
      // ignore transient save error
    }
  }, [companionMode]);
  const saveSettingsDebounced = useCallback(() => {
    if (extSettingsSaveTimerRef.current !== null) {
      window.clearTimeout(extSettingsSaveTimerRef.current);
    }
    extSettingsSaveTimerRef.current = window.setTimeout(() => {
      extSettingsSaveTimerRef.current = null;
      void persistExtensionSettingsNow();
    }, 450);
  }, [persistExtensionSettingsNow]);
  useEffect(() => {
    if (!data || extSettingsHydratedRef.current) return;
    const app = appRef.current;
    if (!app) return;
    extSettingsHydratedRef.current = true;
    void (async () => {
      try {
        let offset: number | undefined = 0;
        const parts: string[] = [];
        let loaded: Record<string, unknown> | null = null;
        let failed = false;
        while (offset !== undefined) {
          const res = await callAppTool(app, 'story_app_get_extension_settings', { offset });
          if (res?.isError) {
            failed = true;
            break;
          }
          const sc = (res?.structuredContent ?? {}) as { settings?: Record<string, unknown>; chunk?: string; next?: number | null };
          if (sc.settings && typeof sc.settings === 'object') {
            loaded = sc.settings;
            break;
          }
          if (typeof sc.chunk === 'string') parts.push(sc.chunk);
          offset = typeof sc.next === 'number' ? sc.next : undefined;
        }
        if (failed) {
          extSettingsHydratedRef.current = false;
          return;
        }
        if (!loaded && parts.length > 0) {
          loaded = JSON.parse(parts.join('')) as Record<string, unknown>;
        }
        if (loaded && typeof loaded === 'object') {
          const target = extensionSettingsRef.current;
          for (const [k, v] of Object.entries(loaded)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const cur = target[k];
            const isDefaultPlaceholder =
              cur === undefined ||
              (k === 'regex' && Array.isArray(cur) && cur.length === 0) ||
              (k === 'regexBinding' && cur && typeof cur === 'object' && Object.keys(cur as Record<string, unknown>).length === 0) ||
              (k === 'prompt_template' && !extSettingsDirtyBeforeReadyRef.current) ||
              (k === 'variables' &&
                cur &&
                typeof cur === 'object' &&
                Object.keys(cur as Record<string, unknown>).length === 1 &&
                (cur as { global?: unknown }).global &&
                typeof (cur as { global?: unknown }).global === 'object' &&
                Object.keys((cur as { global: Record<string, unknown> }).global).length === 0);
            if (isDefaultPlaceholder) {
              target[k] = v;
            }
          }
        }
        if (!Array.isArray(extensionSettingsRef.current.regex)) {
          extensionSettingsRef.current.regex = [];
        }
        if (
          !extensionSettingsRef.current.prompt_template ||
          typeof extensionSettingsRef.current.prompt_template !== 'object'
        ) {
          extensionSettingsRef.current.prompt_template = {
            enabled: true,
            render_enabled: true,
            generate_enabled: true,
            debug_enabled: false,
            with_context: true,
            preprocess_enabled: true,
            ejs_enabled: true,
          };
        }
        extSettingsReadyRef.current = true;
        if (extSettingsDirtyBeforeReadyRef.current) {
          extSettingsDirtyBeforeReadyRef.current = false;
          void persistExtensionSettingsNow();
        }
      } catch {
        extSettingsHydratedRef.current = false;
      }
    })();
  }, [data, persistExtensionSettingsNow]);
  const extensionSettings = extensionSettingsRef.current;
  const rowExtras = useMemo(() => new Map<string | object, Record<string, unknown>>(), [cardKey, slotKey]);
  const readContext = () => {
    const chatId = data?.activeChatSlot || 'default';
    const name1 = data?.config.userName || 'User';
    const name2 = activeCard?.name || 'Character';
    const charData = {
      name: name2, description: activeCard?.description, personality: activeCard?.personality,
      scenario: activeCard?.scenario, first_mes: activeCard?.firstMessage, tags: activeCard?.tags,
      ...frontend?.charData,
      extensions: {
        ...frontend?.customExtensions,
        world: frontend?.customExtensions.world || activeCard?.charWorldbookName || frontend?.charWorldbookName || activeCard?.embeddedLorebookName || '',
      },
    };
    const draft = pendingUserTextRef.current;
    // ST keeps the chat array identity until the user switches character or slot.
    if (chatBuffer[0] !== storedChat[0] || chatBuffer.length !== storedChat.length + (draft ? 1 : 0) ||
        (draft && chatBuffer.at(-1)?.mes !== draft)) {
      chatBuffer.splice(0, chatBuffer.length, ...storedChat);
      if (draft) chatBuffer.push({ name: name1, is_user: true, is_system: false, mes: draft, message: draft });
    }
    if (!Array.isArray(extensionSettings.regex)) {
      extensionSettings.regex = [];
    }
    const enabledManagedNames = (data?.managedExtensions ?? [])
      .filter((ext) => ext.enabled)
      .map((ext) => `third-party/${ext.id}`);
    const extensionNames = Array.from(
      new Set([
        'third-party/ST-Prompt-Template',
        'third-party/JS-Slash-Runner',
        'third-party/MagVarUpdate',
        ...enabledManagedNames,
      ]),
    );
    const syncChatZeroSwipeIfMutated = async (): Promise<boolean> => {
      const curData = latestDataForProxyRef.current;
      const curCard = curData?.config.activeCardId
        ? curData.cards.find((c) => c.id === curData.config.activeCardId) ?? null
        : null;
      if (!curCard) return false;
      const greetings =
        curCard.allGreetings && curCard.allGreetings.length > 0
          ? curCard.allGreetings
          : [curCard.firstMessage];
      const row0 = chatBuffer[0] as { swipe_id?: unknown } | undefined;
      const requestedSwipe =
        typeof row0?.swipe_id === 'number' && Number.isInteger(row0.swipe_id)
          ? row0.swipe_id
          : null;
      const currentIdx = Math.max(0, Math.min(greetings.length - 1, curCard.activeGreetingIndex ?? 0));
      if (
        requestedSwipe === null ||
        requestedSwipe < 0 ||
        requestedSwipe >= greetings.length ||
        requestedSwipe === currentIdx
      ) {
        return false;
      }
      await handleSelectGreeting(requestedSwipe);
      return true;
    };
    const updateWorldInfoList = async (): Promise<string[]> => {
      const freshData = await callToolRef.current?.('story_app_bootstrap', {});
      const sourceData = freshData ?? latestDataForProxyRef.current;
      const freshNames = collectAvailableWorldbookNames(sourceData);
      const freshGlobalNames = sourceData?.globalWorldbookNames ?? [];
      syncWorldbookNamesState(freshNames, freshGlobalNames);
      return freshNames;
    };
    return {
      name1, name2, chatId, getCurrentChatId: () => chatId, characterId: activeCard ? 0 : undefined, groupId: null,
      characters: activeCard ? [{ ...charData, avatar: frontend?.charData?.avatar || activeCard.avatar || name2 + '.png', data: charData }] : [],
      chat: chatBuffer, loadWorldInfo, saveWorldInfo, deleteWorldInfo, reloadWorldInfoEditor, updateWorldInfoList,
      getWorldInfoNames: () => collectAvailableWorldbookNames(),
      writeExtensionField: async (characterId: unknown, key: string, value: unknown): Promise<void> => {
        if (!key || typeof key !== 'string') return;
        const app = appRef.current;
        if (!app || String(characterId ?? '0') !== '0') return;
        const res = await callAppTool(app, 'story_app_merge_card_attributes', {
          patch: { data: { extensions: { [key]: value } } },
        });
        if (!res?.isError) {
          if (frontendRef.current) {
            frontendRef.current = {
              ...frontendRef.current,
              customExtensions: { ...frontendRef.current.customExtensions, [key]: value },
            };
          }
          scheduleBootstrapSync();
        }
      },
      writeExtensionFieldBulk: async (
        characterId: unknown,
        fields: Record<string, unknown>,
      ): Promise<void> => {
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return;
        const app = appRef.current;
        if (!app || String(characterId ?? '0') !== '0') return;
        const res = await callAppTool(app, 'story_app_merge_card_attributes', {
          patch: { data: { extensions: fields } },
        });
        if (!res?.isError) {
          if (frontendRef.current) {
            frontendRef.current = {
              ...frontendRef.current,
              customExtensions: { ...frontendRef.current.customExtensions, ...fields },
            };
          }
          scheduleBootstrapSync();
        }
      },
      rowTarget: (row: typeof chatBuffer[number]) => chatView.targets[chatBuffer.indexOf(row)],
      rowExtras, extensionSettings, extensionNames, saveSettingsDebounced, onlineStatus: 'connected',
      saveChat: async () => {
        await persistExtensionSettingsNow();
        await syncChatZeroSwipeIfMutated();
        return true;
      },
      saveChatConditional: async () => {
        await persistExtensionSettingsNow();
        await syncChatZeroSwipeIfMutated();
        return true;
      },
      deleteLastMessage: async () => {
        const lastIdx = chatBuffer.length - 1;
        if (lastIdx > 0) {
          await handleMutateMessages([{ kind: 'delete', message_ids: [lastIdx] }]);
          return true;
        }
        return false;
      },
      executeSlashCommandsWithOptions: async (cmd: string) => {
        const hostWin = window as unknown as { triggerSlash?: (c: string) => Promise<unknown> };
        const res = typeof hostWin.triggerSlash === 'function' ? await hostWin.triggerSlash(cmd) : '';
        return { pipe: res == null ? '' : String(res), isAborted: false };
      },
      chatCompletionSettings: completionSettingsRef.current,
      // The AGY model's tokenizer is not exposed here. UTF-8 bytes give card budget checks a conservative estimate.
      getTokenCountAsync: async (value: string) => new TextEncoder().encode(String(value)).length,
      chatMetadata: { variables: scopedVarsRef.current.chat ?? {} },
      replaceChatVariables: (value: Record<string, unknown>, scope: { cardId?: string; chatSlot: string }) => {
        if (scope.cardId !== cardKey || scope.chatSlot !== slotKey) throw new Error('聊天存档已切换');
        const nextData = value && typeof value === 'object' && !Array.isArray(value) ? structuredClone(value) : {};
        scopedVarsRef.current.chat = nextData;
        window.postMessage({ type: 'tavern:updateScopedVars', widgetId: '', scope: 'chat', data: nextData }, '*');
      },
      eventSource, eventTypes: ST_EVENT_TYPES, getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
      ToolManager: toolRegistry.ToolManager,
      registerFunctionTool: toolRegistry.registerFunctionTool,
      unregisterFunctionTool: toolRegistry.unregisterFunctionTool,
      canPerformToolCalls: toolRegistry.canPerformToolCalls,
      uuidv4: hostUuidv4,
      isMobile: () => false,
      POPUP_TYPE: ST_POPUP_TYPE,
      POPUP_RESULT: ST_POPUP_RESULT,
      callGenericPopup: async (
        content: unknown,
        type?: number,
        inputValue?: string,
      ): Promise<unknown> => {
        if (companionMode) {
          return type === ST_POPUP_TYPE.INPUT ? ST_POPUP_RESULT.CANCELLED : ST_POPUP_RESULT.NEGATIVE;
        }
        const message = extractPopupMessageText(content);
        const kind: 'confirm' | 'prompt' | 'notice' =
          type === ST_POPUP_TYPE.CONFIRM
            ? 'confirm'
            : type === ST_POPUP_TYPE.INPUT
              ? 'prompt'
              : 'notice';
        const initialDraft = inputValue == null ? '' : String(inputValue);
        if (kind === 'prompt') {
          setScriptPromptDraft(initialDraft);
        }
        return new Promise<unknown>((resolve) => {
          let settled = false;
          const settle = (val: unknown) => {
            if (settled) return;
            settled = true;
            resolve(val);
          };
          openOrReplaceScriptModal({
            kind,
            message,
            asyncResolve: settle,
          });
        });
      },
      reloadCurrentChat: async () => {
        const switched = await syncChatZeroSwipeIfMutated();
        const freshChatId = latestDataForProxyRef.current?.activeChatSlot || chatId;
        if (!switched) {
          await callToolRef.current?.('story_app_bootstrap', {});
          emitHostEvent(ST_EVENT_TYPES.CHAT_CHANGED, [latestDataForProxyRef.current?.activeChatSlot || freshChatId]);
          emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [0]);
        } else {
          emitHostEvent(ST_EVENT_TYPES.CHAT_CHANGED, [freshChatId]);
        }
      },
      substituteParams: (s: unknown) => String(s ?? ''),
      substituteParamsExtended: (s: unknown) => String(s ?? ''),
      renderExtensionTemplateAsync: async (
        extensionName?: unknown,
        templateId?: unknown,
        templateData?: unknown,
      ) => {
        const cleanExtName = String(extensionName ?? '')
          .trim()
          .replace(/^\/+|\/+$/g, '')
          .replace(/^scripts\/extensions\//i, '');
        const cleanTplId = String(templateId ?? '')
          .trim()
          .replace(/^\/+/, '');
        if (!cleanExtName || !cleanTplId) return '<div></div>';
        const tplFile = /\.html?$/i.test(cleanTplId) ? cleanTplId : `${cleanTplId}.html`;
        try {
          const res = await window.fetch(`/scripts/extensions/${cleanExtName}/${tplFile}`, {
            method: 'GET',
          });
          if (!res.ok) return '<div></div>';
          let html = await res.text();
          if (templateData && typeof templateData === 'object' && !Array.isArray(templateData)) {
            const dict = templateData as Record<string, unknown>;
            html = html
              .replace(/\{\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\}/g, (full, key: string) =>
                key in dict && dict[key] != null ? String(dict[key]) : full,
              )
              .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (full, key: string) =>
                key in dict && dict[key] != null
                  ? String(dict[key])
                      .replace(/&/g, '&amp;')
                      .replace(/</g, '&lt;')
                      .replace(/>/g, '&gt;')
                      .replace(/"/g, '&quot;')
                      .replace(/'/g, '&#39;')
                  : full,
              );
          }
          return html;
        } catch {
          return '<div></div>';
        }
      },
      t: hostTranslateTag,
      generateRaw: async (options: unknown) => {
        const req = (typeof options === 'string' ? { prompt: options } : (options && typeof options === 'object' ? options : {})) as Record<string, unknown>;
        const customApi = (req.custom_api && typeof req.custom_api === 'object' ? req.custom_api : null) as Record<string, unknown> | null;
        const customUrl = String(
          customApi?.apiurl ??
            customApi?.api_url ??
            customApi?.custom_url ??
            customApi?.url ??
            customApi?.baseUrl ??
            customApi?.base_url ??
            customApi?.endpoint ??
            req.custom_url ??
            req.reverse_proxy ??
            req.apiurl ??
            req.api_url ??
            req.baseUrl ??
            req.base_url ??
            '',
        ).trim();
        if (!customUrl) {
          throw new Error('generateRaw 需要在扩展中填写自定义第三方外部模型 API 地址（TavernInAGY 不通过 AGY 主模型自动代跑扩展请求）。');
        }
        const apiKey = String(
          customApi?.key ?? customApi?.apiKey ?? customApi?.api_key ?? req.proxy_password ?? req.apiKey ?? req.api_key ?? '',
        ).trim();
        const model = String(customApi?.model ?? req.model ?? '').trim();
        const messages: Array<{ role: string; content: string }> = [];
        const sysPrompt = typeof req.systemPrompt === 'string' ? req.systemPrompt : (typeof req.system_prompt === 'string' ? req.system_prompt : '');
        if (sysPrompt.trim()) messages.push({ role: 'system', content: sysPrompt });
        if (Array.isArray(req.messages)) {
          for (const m of req.messages) {
            if (m && typeof m === 'object' && typeof (m as { content?: unknown }).content === 'string') {
              const role = (m as { role?: unknown }).role;
              messages.push({
                role: role === 'system' || role === 'assistant' ? role : 'user',
                content: String((m as { content: string }).content),
              });
            }
          }
        } else {
          const promptText = typeof req.prompt === 'string' ? req.prompt : (typeof req.quietPrompt === 'string' ? req.quietPrompt : '');
          if (promptText.trim()) messages.push({ role: 'user', content: promptText });
        }
        if (typeof req.prefill === 'string' && req.prefill.length > 0) {
          messages.push({ role: 'assistant', content: req.prefill });
        }
        if (messages.length === 0) {
          throw new Error('generateRaw 缺少可发送的 prompt 或 messages。');
        }
        const payload: Record<string, unknown> = { custom_url: customUrl, model, messages, stream: false };
        if (apiKey) payload.proxy_password = apiKey;
        if (typeof req.maxLength === 'number' && req.maxLength > 0) payload.max_tokens = req.maxLength;
        for (const field of [
          'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'top_k',
          'presence_penalty', 'frequency_penalty', 'stop', 'response_format', 'seed',
          'reasoning_effort', 'thinking',
        ] as const) {
          if (req[field] !== undefined) payload[field] = req[field];
        }
        const signal = req.signal instanceof AbortSignal ? req.signal : undefined;
        signal?.throwIfAborted();
        const res = await handleApiProxy('generate', payload, signal);
        const body = (res.body && typeof res.body === 'object' ? res.body : null) as Record<string, unknown> | null;
        if (res.status < 200 || res.status >= 300) {
          const errMsg = (body?.error as { message?: string } | undefined)?.message || `HTTP ${res.status}`;
          throw new Error(errMsg);
        }
        const choices = Array.isArray(body?.choices) ? body.choices : [];
        const first = choices[0] as { message?: { content?: unknown }; text?: unknown } | undefined;
        const rawContent = first?.message?.content ?? first?.text ?? body?.text ?? '';
        if (Array.isArray(rawContent)) {
          return rawContent.map((part) => (part && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '')).join('');
        }
        return typeof rawContent === 'string' ? rawContent : '';
      },
      generateQuietPrompt: async (options: unknown) => {
        const req = (typeof options === 'string' ? { prompt: options } : (options && typeof options === 'object' ? options : {})) as Record<string, unknown>;
        return contextReader.current().generateRaw(req);
      },
      registerSlashCommand: slashRegistry.registerSlashCommand,
      SlashCommandParser: slashRegistry.SlashCommandParser,
      SlashCommand: slashRegistry.SlashCommand,
      SlashCommandArgument: slashRegistry.SlashCommandArgument,
      SlashCommandNamedArgument: slashRegistry.SlashCommandNamedArgument,
      ARGUMENT_TYPE: slashRegistry.ARGUMENT_TYPE,
    };
  };
  const contextReader = useRef(readContext);
  useLayoutEffect(() => { contextReader.current = readContext; });
  useLayoutEffect(() => {
    ensureHostDomCompatShims();
    const host = window as Window & {
      SillyTavern?: { getContext: () => unknown };
      extension_settings?: Record<string, unknown>;
      EjsTemplate?: Record<string, unknown>;
      event_types?: typeof ST_EVENT_TYPES;
      tavern_events?: typeof ST_EVENT_TYPES;
      AutoCardUpdaterAPI?: Record<string, unknown>;
      SlashCommandParser?: unknown;
      SlashCommand?: unknown;
    };
    const previous = host.SillyTavern;
    const previousEjsTemplate = host.EjsTemplate;
    const originalFetch = window.fetch;
    const api = { getContext: () => contextReader.current() };
    for (const key of [
      'extensionSettings', 'extensionNames', 'saveSettingsDebounced', 'saveChat', 'saveChatConditional',
      'deleteLastMessage', 'executeSlashCommandsWithOptions',
      'name1', 'name2', 'chatId', 'characterId', 'groupId',
      'onlineStatus', 'getCurrentChatId', 'characters', 'chat', 'chatMetadata', 'chatCompletionSettings',
      'eventSource', 'eventTypes', 'getRequestHeaders', 'ToolManager', 'registerFunctionTool',
      'unregisterFunctionTool', 'canPerformToolCalls',
      'uuidv4', 'isMobile', 'POPUP_TYPE', 'POPUP_RESULT', 'callGenericPopup',
      'reloadCurrentChat', 'updateWorldInfoList', 'getWorldInfoNames',
      'loadWorldInfo', 'saveWorldInfo', 'reloadWorldInfoEditor',
      'writeExtensionField', 'writeExtensionFieldBulk',
      'substituteParams', 'substituteParamsExtended', 'renderExtensionTemplateAsync', 't',
      'generateRaw', 'generateQuietPrompt',
      'registerSlashCommand', 'SlashCommandParser', 'SlashCommand',
      'SlashCommandArgument', 'SlashCommandNamedArgument', 'ARGUMENT_TYPE',
    ] as const) Object.defineProperty(api, key, { get: () => contextReader.current()[key] });
    host.SillyTavern = api;
    host.extension_settings = extensionSettingsRef.current;
    host.EjsTemplate = {
      enabled: true,
      isEnabled: () => true,
      getSettings: () => ({
        ...((extensionSettingsRef.current.prompt_template as Record<string, unknown> | undefined) ?? {
          enabled: true,
          render_enabled: true,
          generate_enabled: true,
          preprocess_enabled: true,
          ejs_enabled: true,
        }),
      }),
      allVariables: () => {
        const scoped = scopedVarsRef.current;
        const stat = latestDataForProxyRef.current?.statData ?? {};
        return {
          ...(scoped.global ?? {}),
          ...(scoped.preset ?? {}),
          ...(scoped.character ?? {}),
          ...(scoped.chat ?? {}),
          stat_data: stat,
          display_data: stat,
          delta_data: {},
        };
      },
      prepareContext: async (additionalContext?: Record<string, unknown>, lastMessageId?: number) => {
        const cur = latestDataForProxyRef.current;
        const vars = (host.EjsTemplate as { allVariables: () => Record<string, unknown> }).allVariables();
        return {
          user: cur?.config.userName || 'User',
          char: cur?.cards.find((c) => c.id === cur.config.activeCardId)?.name || '',
          variables: vars,
          stat_data: vars.stat_data,
          display_data: vars.display_data,
          delta_data: {},
          is_group: false,
          lastMessageId: typeof lastMessageId === 'number' ? lastMessageId : (cur?.storyTurns?.length ?? 0),
          ...(additionalContext && typeof additionalContext === 'object' ? additionalContext : {}),
        };
      },
      evalTemplate: async (code: unknown) => String(code ?? ''),
      getSyntaxErrorInfo: async () => '',
    };
    host.event_types = ST_EVENT_TYPES;
    host.tavern_events = ST_EVENT_TYPES;
    if (!host.SlashCommandParser) host.SlashCommandParser = slashRegistry.SlashCommandParser;
    if (!host.SlashCommand) host.SlashCommand = slashRegistry.SlashCommand;
    if (!host.AutoCardUpdaterAPI || (host.AutoCardUpdaterAPI as { __tavernInAgyBridge?: boolean }).__tavernInAgyBridge) {
      host.AutoCardUpdaterAPI = createAutoCardUpdaterBridge({
        getApp: () => appRef.current,
        getCachedTables: () => latestDataForProxyRef.current?.tableDbStatus?.sheets ?? null,
        onRefreshTableDb: () => {
          const app = appRef.current;
          if (!app) return;
          void callAppTool(app, 'story_app_get_table_db_status', {}).then((res) => {
            const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
            if (sc?.tableDbStatus) {
              setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
            }
          }).catch(() => {});
        },
      });
    }
    const effectiveBaseUrl = resolveEffectiveHostBaseUrl(
      document.baseURI,
      typeof window.origin === 'string' ? window.origin : undefined,
    );
    const resilientFetch = createResilientPublicReadFetch(originalFetch.bind(window));
    const stFetch = createStApiFetch(
      resilientFetch,
      {
        getApp: () => appRef.current,
        readWorldInfo: (name) => contextReader.current().loadWorldInfo(name),
        saveWorldInfo: (name, doc) => contextReader.current().saveWorldInfo(name, doc),
        deleteWorldInfo: (name) => contextReader.current().deleteWorldInfo(name),
        getWorldbookNames: collectAvailableWorldbookNames,
        getPresetNames: () => (latestDataForProxyRef.current?.presets ?? []).map((p) => p.name),
        getActiveCard: () => {
          const cur = latestDataForProxyRef.current;
          if (!cur?.config.activeCardId) return null;
          const card = cur.cards.find((c) => c.id === cur.config.activeCardId);
          return card ? {
            id: card.id,
            name: card.name,
            avatar: card.avatar,
            description: card.charData?.description ?? card.description,
            personality: card.charData?.personality ?? card.personality,
            scenario: card.charData?.scenario ?? card.scenario,
            firstMessage: card.firstMessage,
            tags: card.tags,
          } : null;
        },
        getChatSlots: () => (latestDataForProxyRef.current?.chatSlots ?? []).map((s) => ({
          slotId: s.slotId,
          title: s.label,
          turnCount: s.turnCount,
          updatedAt: s.updatedAt,
        })),
        getChatBuffer: () => contextReader.current().chat as unknown as Array<Record<string, unknown>>,
        onAfterSaveChat: () => { saveSettingsDebounced(); },
      },
      effectiveBaseUrl,
    );
    window.fetch = createChatApiFetch(stFetch, handleApiProxy, effectiveBaseUrl);
    const uninstallExportBridge = installWindowExportBridge(window, handleExportFile);

    return () => {
      uninstallExportBridge();
      if (previous) host.SillyTavern = previous; else delete host.SillyTavern;
      if (previousEjsTemplate) host.EjsTemplate = previousEjsTemplate; else delete host.EjsTemplate;
      window.fetch = originalFetch;
    };
  }, [handleApiProxy, handleExportFile, saveSettingsDebounced, collectAvailableWorldbookNames]);

  const hostMountEnabled = !companionMode && Boolean(data) && !data!.panelPreview && data!.config.allowHostDomHelperMount !== false;
  hostMountEnabledRef.current = hostMountEnabled;
  const hostDomModulePatchEnabled = hostMountEnabled;
  const userDisplayRegexScripts = useMemo(
    () =>
      (data?.activeDisplayRegexScripts ?? []).filter(
        (s) =>
          !s.disabled &&
          Boolean(s.findRegex?.trim()) &&
          !(s.promptOnly && !s.markdownOnly) &&
          (s.strictPlacement || s.placement?.length ? s.placement?.includes(1) : true),
      ),
    [data?.activeDisplayRegexScripts],
  );
  useLayoutEffect(() => {
    if (!hostDomModulePatchEnabled) return;

    // Opt-in only: intercept inline `<script type="module">` dynamically appended by ST community
    // scripts (e.g. SPreset `regex_bind/inject.js` `importFromModule`) when host DOM mount is enabled.
    const guardDeferredScriptText = (el: HTMLScriptElement) => {
      const marker = el as HTMLScriptElement & { __tavernModuleTextGuarded__?: boolean };
      if (marker.__tavernModuleTextGuarded__) return;
      Object.defineProperty(marker, '__tavernModuleTextGuarded__', { value: true, configurable: true });
      const nodeTextDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
      const scriptTextDesc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'text');
      const elemHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      const maybeRewrite = (val: unknown): string => {
        const str = val == null ? '' : String(val);
        if (
          el.dataset?.tavernManagedExtModule === '1' ||
          el.getAttribute?.('data-tavern-managed-ext-module') === '1'
        ) {
          return str;
        }
        const typeAttr = (el.type || el.getAttribute?.('type') || '').trim().toLowerCase();
        if (typeAttr !== 'module' || el.src || el.getAttribute?.('src')) return str;
        return rewriteStInternalModuleScript(str) ?? str;
      };
      if (nodeTextDesc?.set && nodeTextDesc.get) {
        Object.defineProperty(el, 'textContent', {
          configurable: true,
          get() { return nodeTextDesc.get!.call(this); },
          set(v: unknown) { nodeTextDesc.set!.call(this, maybeRewrite(v)); },
        });
      }
      if (scriptTextDesc?.set && scriptTextDesc.get) {
        Object.defineProperty(el, 'text', {
          configurable: true,
          get() { return scriptTextDesc.get!.call(this); },
          set(v: unknown) { scriptTextDesc.set!.call(this, maybeRewrite(v)); },
        });
      }
      if (elemHtmlDesc?.set && elemHtmlDesc.get) {
        Object.defineProperty(el, 'innerHTML', {
          configurable: true,
          get() { return elemHtmlDesc.get!.call(this); },
          set(v: unknown) { elemHtmlDesc.set!.call(this, maybeRewrite(v)); },
        });
      }
    };
    const patchInlineStModuleScriptsInNode = (node: Node | null | undefined): void => {
      if (!node) return;
      const patchOne = (el: HTMLScriptElement) => {
        if (
          el.dataset?.tavernManagedExtModule === '1' ||
          el.getAttribute?.('data-tavern-managed-ext-module') === '1'
        ) {
          return;
        }
        if (el.src || el.getAttribute?.('src')) return;
        const typeAttr = (el.type || el.getAttribute?.('type') || '').trim().toLowerCase();
        const raw = el.textContent || el.text || '';
        if (!raw) {
          guardDeferredScriptText(el);
          return;
        }
        if (typeAttr !== 'module') return;
        const patched = rewriteStInternalModuleScript(raw);
        if (patched !== null) {
          el.textContent = patched;
        }
      };
      if (node.nodeName === 'SCRIPT') {
        patchOne(node as HTMLScriptElement);
        return;
      }
      if ((node.nodeType === 1 || node.nodeType === 11) && 'querySelectorAll' in node) {
        const scripts = (node as ParentNode).querySelectorAll('script');
        scripts.forEach((s) => patchOne(s as HTMLScriptElement));
      }
    };
    const origAppendChild = Node.prototype.appendChild;
    const origInsertBefore = Node.prototype.insertBefore;
    const origElementAppend = Element.prototype.append;
    const origElementPrepend = Element.prototype.prepend;
    Node.prototype.appendChild = function patchedAppendChild<T extends Node>(newChild: T): T {
      patchInlineStModuleScriptsInNode(newChild);
      return origAppendChild.call(this, newChild) as T;
    };
    Node.prototype.insertBefore = function patchedInsertBefore<T extends Node>(
      newNode: T,
      referenceNode: Node | null,
    ): T {
      patchInlineStModuleScriptsInNode(newNode);
      return origInsertBefore.call(this, newNode, referenceNode) as T;
    };
    Element.prototype.append = function patchedElementAppend(...nodes: (Node | string)[]): void {
      for (const n of nodes) {
        if (typeof n === 'object' && n !== null) patchInlineStModuleScriptsInNode(n);
      }
      return origElementAppend.apply(this, nodes);
    };
    Element.prototype.prepend = function patchedElementPrepend(...nodes: (Node | string)[]): void {
      for (const n of nodes) {
        if (typeof n === 'object' && n !== null) patchInlineStModuleScriptsInNode(n);
      }
      return origElementPrepend.apply(this, nodes);
    };

    return () => {
      Node.prototype.appendChild = origAppendChild;
      Node.prototype.insertBefore = origInsertBefore;
      Element.prototype.append = origElementAppend;
      Element.prototype.prepend = origElementPrepend;
    };
  }, [hostDomModulePatchEnabled]);

  const enabledManagedExtSig = useMemo(
    () =>
      (data?.managedExtensions ?? [])
        .filter((e) => e.enabled)
        .map((e) => `${e.id}:${e.version}:${e.sizeBytes}:${e.commitSha ?? ''}:${e.updatedAt ?? ''}`)
        .join('|'),
    [data?.managedExtensions],
  );

  // Load enabled managed native SillyTavern third-party extensions (single bundle or multi-file ESM graph) when host DOM mount is allowed
  useEffect(() => {
    const allExts = latestDataForProxyRef.current?.managedExtensions ?? [];
    for (const ext of allExts) {
      if (!ext.enabled) {
        clearManagedExtAttempted(ext.id);
        disposeManagedExtGraphs(ext.id);
        removeManagedExtStyleTags(ext.id);
      }
    }
    if (!hostMountEnabled) {
      clearManagedExtAttempted();
      disposeManagedExtGraphs();
      removeManagedExtStyleTags();
      return;
    }
    if (!enabledManagedExtSig) return;
    const app = appRef.current;
    if (!app) return;
    ensureHostDomCompatShims();
    const isExtStillDesired = (targetId: string): boolean => {
      if (!managedExtMountedRef.current || !hostMountEnabledRef.current) return false;
      const list = latestDataForProxyRef.current?.managedExtensions ?? [];
      return list.some((item) => item.id === targetId && item.enabled);
    };
    const enabledList = allExts.filter((e) => e.enabled);
    for (const ext of enabledList) {
      const attemptKey = `${ext.id}:${ext.version}:${ext.sizeBytes}:${ext.commitSha ?? ''}:${ext.updatedAt ?? ''}`;
      if (
        managedExtLoadedRef.current.has(ext.id) ||
        managedExtLoadingRef.current.has(ext.id) ||
        managedExtAttemptedRef.current.has(attemptKey)
      ) {
        continue;
      }
      managedExtAttemptedRef.current.add(attemptKey);
      managedExtLoadingRef.current.add(ext.id);
      void (async () => {
        try {
          const res = await callAppTool(app, 'story_app_managed_extension', {
            action: 'readModules',
            id: ext.id,
          });
          if (!isExtStillDesired(ext.id)) {
            return;
          }
          const sc = (res?.structuredContent ?? {}) as {
            ok?: boolean;
            entryJsFile?: string;
            modules?: Record<string, string>;
            css?: string;
          };
          if (res?.isError || !sc.ok || !sc.modules) {
            throw new Error(`读取 ${ext.id} 模块包失败`);
          }
          if (sc.css) {
            let existingStyle: HTMLStyleElement | null = null;
            document.head
              .querySelectorAll<HTMLStyleElement>('style[data-tavern-managed-ext]')
              .forEach((el) => {
                if (el.dataset.tavernManagedExt === ext.id) {
                  existingStyle = el;
                }
              });
            if (existingStyle) {
              (existingStyle as HTMLStyleElement).textContent = sc.css;
            } else {
              const style = document.createElement('style');
              style.dataset.tavernManagedExt = ext.id;
              style.textContent = sc.css;
              document.head.appendChild(style);
            }
          }
          disposeManagedExtGraphs(ext.id);
          const executed = await executeManagedExtensionModuleGraph(
            { id: ext.id, jsFile: sc.entryJsFile || ext.jsFile },
            sc.modules,
            new URL(
              resolveEffectiveHostBaseUrl(
                document.baseURI,
                typeof window.origin === 'string' ? window.origin : undefined,
              ),
            ).origin,
          );
          if (!isExtStillDesired(ext.id)) {
            executed.dispose();
            removeManagedExtStyleTags(ext.id);
            return;
          }
          managedExtGraphCleanupsRef.current.set(ext.id, executed.dispose);
          managedExtLoadedRef.current.add(ext.id);
          setLoadedManagedExtIds((prev) => (prev.includes(ext.id) ? prev : [...prev, ext.id]));
          setManagedExtErrors((prev) => {
            if (!(ext.id in prev)) return prev;
            const next = { ...prev };
            delete next[ext.id];
            return next;
          });
          void eventSource.emit(ST_EVENT_TYPES.APP_READY);
        } catch (err) {
          if (isExtStillDesired(ext.id)) {
            setManagedExtErrors((prev) => ({ ...prev, [ext.id]: err instanceof Error ? err.message : String(err) }));
          }
        } finally {
          managedExtLoadingRef.current.delete(ext.id);
        }
      })();
    }
  }, [
    hostMountEnabled,
    enabledManagedExtSig,
    clearManagedExtAttempted,
    disposeManagedExtGraphs,
    removeManagedExtStyleTags,
    eventSource,
  ]);

  useEffect(() => {
    if (!hostMountEnabled || tab !== 'chat') {
      setExtMenuHasItems(false);
      setExtMenuOpen(false);
      return;
    }
    const el = extMenuRef.current;
    if (!el) return;
    const sync = () => {
      const hasItems = el.childElementCount > 0 || Boolean(el.textContent?.trim());
      setExtMenuHasItems(hasItems);
      if (!hasItems) setExtMenuOpen(false);
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [hostMountEnabled, tab]);

  const cardRegexRevision = activeCard?.regexRevision;

  useEffect(() => {
    setCardFrontend(null);
    setMvuSchemaCount(0);
    setScriptErrors([]);
    toolRegistry.clear();
  }, [enabledHelperSig, toolRegistry]);
  useEffect(() => {
    return () => {
      toolRegistry.clear();
    };
  }, [enabledHelperSig, runtimeRevision, toolRegistry]);
  useEffect(() => {
    worldbookCacheRef.current.clear();
  }, [cardKey]);
  useEffect(() => { setButtonOverrides(new Map()); }, [enabledHelperSig, data?.config.userName]);
  useEffect(() => { setScriptWorldInfoSort(null); }, [cardKey, enabledHelperSig]);

  // Extract enabled SillyTavern `#chat .mes .mes_text` prose-beautifier scripts for FloorRenderer
  const activeProseBeautifierScripts = useMemo(() => {
    return (frontend?.helperScripts ?? []).filter(
      (s) => s.enabled && isProseBeautifierScript(s.content),
    );
  }, [frontend]);

  // Auto-load global, preset and character helpers into the same background sandbox.
  useEffect(() => {
    if (!needsFrontend) {
      setCardFrontend(null);
      setMvuSchemaCount(0);
      return;
    }
    let cancelled = false;
    const app = appRef.current;
    if (!app) return;
    // Some transports turn an undefined field into null; omit cardId entirely
    // when loading global/preset helpers without an active character.
    const targetCardId = activeCard?.id;
    const targetPresetId = activePreset?.id ?? null;
    void loadFrontendWithScriptCache(async skipScriptHashes => {
      const res = await callAppTool(app, 'story_app_get_card_frontend', {
        ...(targetCardId === undefined ? {} : { cardId: targetCardId }),
        ...(skipScriptHashes ? { skipScriptHashes } : {}),
      });
      const sc = res?.structuredContent as CardFrontendPayload | undefined;
      if (res.isError || !sc || sc.cardId !== (targetCardId ?? '') ||
          ('presetId' in sc && (sc.presetId ?? null) !== targetPresetId)) {
        throw new Error('前端目标已切换或资源未能读取');
      }
      return sc;
    }, helperScriptCache.current)
      .then(({ payload, cache }) => {
        if (cancelled) return;
        helperScriptCache.current = cache;
        setCardFrontend({ signature: enabledHelperSig, payload });
      })
      .catch(() => {
        if (!cancelled) setStatusMsg('前端资源加载失败，请在「状态与设置 → 状态总览」重新加载。');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledHelperSig, cardRegexRevision, activeCard?.hasFrontendHtml, needsFrontend, frontendRetry]);

  const statWriteQueue = useRef(Promise.resolve());
  const statWriteVersion = useRef(0);
  const greetingIndex = activeCard?.activeGreetingIndex ?? 0;
  const showSettlementPreview = useCallback<SandboxStatUpdate>((statData, origin) => {
    setData(prev => {
      if (!prev || !origin || prev.config.activeCardId !== origin.cardId ||
          prev.activeChatSlot !== origin.chatSlot || prev.storyTurns.at(-1)?.turnId !== origin.turnId) return prev;
      return { ...prev, statData, statBeforePreview: prev.statBeforePreview ?? prev.statData ?? {} };
    });
  }, []);
  const handleSilentStatUpdate = useCallback<SandboxStatUpdate>((statData, origin) => {
    const app = appRef.current;
    if (!app || readOnly) return;
    const expected = { cardId: cardKey || 'default', chatSlot: slotKey, turnId: newestTurnId ?? null, greetingIndex };
    if (origin && ((origin.cardId !== undefined && origin.cardId !== expected.cardId) ||
        (origin.chatSlot !== undefined && origin.chatSlot !== expected.chatSlot) ||
        (origin.turnId !== undefined && origin.turnId !== expected.turnId) ||
        (origin.greetingIndex !== undefined && origin.greetingIndex !== expected.greetingIndex))) {
      setStatusMsg('楼层或存档已切换，已取消过期的变量写入');
      return;
    }
    const version = ++statWriteVersion.current;
    statWriteQueue.current = statWriteQueue.current.then(async () => {
      const result = await callAppTool(app, 'story_app_set_stat_data', {
        statData,
        expected,
        messageVariables: origin?.messageVariables,
        receiptOnly: true,
      });
      if (result.isError) throw new Error(result.content?.find(item => item.type === 'text')?.text || '变量保存失败');
      const currentStat = result.structuredContent?.statData as Record<string, unknown> | undefined;
      if (origin?.messageVariables && newestTurnId && currentStat) savedSnapshots.set(newestTurnId, currentStat);
      if (!currentStat || version !== statWriteVersion.current) return;
      setData(prev => {
        const card = prev?.cards.find(item => item.id === prev.config.activeCardId);
        if (!prev || (prev.config.activeCardId || 'default') !== expected.cardId ||
            (prev.activeChatSlot || 'default') !== expected.chatSlot ||
            (prev.storyTurns.at(-1)?.turnId ?? null) !== expected.turnId ||
            (card?.activeGreetingIndex ?? 0) !== expected.greetingIndex) return prev;
        if (stableStringify(prev.statData ?? {}) === stableStringify(currentStat)) return prev;
        return { ...prev, statData: currentStat };
      });
    }).catch(error => setStatusMsg(error instanceof Error ? error.message : '变量保存失败'));
  }, [cardKey, slotKey, newestTurnId, greetingIndex, savedSnapshots, readOnly]);

  const broadcastScopedVars = useCallback(
    (payload: Record<string, unknown>) => {
      const frames = document.querySelectorAll('iframe');
      frames.forEach((frame) => {
        try {
          frame.contentWindow?.postMessage(payload, '*');
        } catch {
          // ignore cross-origin or detached frames
        }
      });
    },
    [],
  );

  const emitHostEvent = useCallback(
    (event: string, args: unknown[] = [], originWidgetId = '') => {
      if (!event) return;
      broadcastScopedVars({
        type: 'tavern:hostEvent',
        originWidgetId,
        event,
        args,
      });
      void eventSource.emit(event, ...args).catch(() => {});
    },
    [broadcastScopedVars, eventSource],
  );

  const handleSelectGreeting = useCallback(
    async (targetIdx: number) => {
      if (!Number.isFinite(targetIdx) || selectingGreeting.current) return;
      const curData = latestDataForProxyRef.current;
      const curCard = curData?.config.activeCardId
        ? curData.cards.find((c) => c.id === curData.config.activeCardId) ?? null
        : null;
      if (!curCard) return;
      const greetings =
        curCard.allGreetings && curCard.allGreetings.length > 0
          ? curCard.allGreetings
          : [curCard.firstMessage];
      if (greetings.length === 0) return;
      const prevIdx = Math.max(0, Math.min(greetings.length - 1, curCard.activeGreetingIndex ?? 0));
      const prevOpening = greetings[prevIdx] || curCard.firstMessage || '';
      const wrapped = ((Math.trunc(targetIdx) % greetings.length) + greetings.length) % greetings.length;
      selectingGreeting.current = true;
      setJumpingGreeting(false);
      setEditingOpening(false);
      try {
        const ok = await callToolRef.current?.('story_app_select_greeting', { index: wrapped });
        if (ok) {
          latestDataForProxyRef.current = ok;
          const nextOpening = greetings[wrapped] || '';
          const row0 = chatBufferRef.current[0] as
            | { swipe_id?: number; mes?: string; message?: string }
            | undefined;
          if (row0) {
            row0.swipe_id = wrapped;
            row0.mes = nextOpening;
            row0.message = nextOpening;
          }
          const updatedCard =
            ok.cards.find((c) => c.id === ok.config.activeCardId) ?? {
              ...curCard,
              activeGreetingIndex: wrapped,
            };
          emitHostEvent(ST_EVENT_TYPES.MESSAGE_SWIPED, [0]);
          emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [0]);
          emitHostEvent(ST_EVENT_TYPES.CHARACTER_FIRST_MESSAGE_SELECTED, [
            {
              input: prevOpening,
              output: nextOpening,
              character: updatedCard,
            },
          ]);
          setStatusMsg(`已切换至第 ${wrapped + 1}/${greetings.length} 个开场白`);
        }
      } finally {
        selectingGreeting.current = false;
      }
    },
    [emitHostEvent],
  );

  // Global cross-iframe event relay: forward eventEmit() from one sandbox iframe to all peer iframes & host eventSource
  useEffect(() => {
    const onBroadcast = (evt: MessageEvent) => {
      const msg = evt.data;
      if (!msg || typeof msg !== 'object' || msg.type !== 'tavern:eventBroadcast') return;
      if (typeof msg.event !== 'string' || !msg.event) return;
      const originWidgetId = typeof msg.widgetId === 'string' ? msg.widgetId : '';
      const args = Array.isArray(msg.args) ? msg.args : [];
      emitHostEvent(msg.event, args, originWidgetId);
    };
    window.addEventListener('message', onBroadcast);
    return () => window.removeEventListener('message', onBroadcast);
  }, [emitHostEvent]);

  // Broadcast CHAT_CHANGED ('chat_id_changed') to all mounted iframes when active card or chat slot switches
  const prevBroadcastScopeRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const slot = data?.activeChatSlot;
    if (!slot) return;
    const scopeKey = `${data?.config.activeCardId || ''}:${slot}`;
    if (prevBroadcastScopeRef.current !== undefined && prevBroadcastScopeRef.current !== scopeKey) {
      broadcastScopedVars({ type: 'tavern:chatChanged', chatId: slot });
      void eventSource.emit(ST_EVENT_TYPES.CHAT_CHANGED, slot).catch(() => {});
    }
    prevBroadcastScopeRef.current = scopeKey;
  }, [data?.config.activeCardId, data?.activeChatSlot, broadcastScopedVars, eventSource]);

  const persistScopedBucket = useCallback(
    (
      bucketKey: string,
      entry: {
        scope: 'chat' | 'character' | 'preset' | 'global' | 'script';
        scriptId?: string;
        data: Record<string, unknown>;
        json: string;
        target: { cardId: string; chatSlot: string; presetId: string };
      },
    ) => {
      const app = appRef.current;
      if (!app) return;
      // Oversized payloads are dropped BEFORE they reach the MCP tool: the tool call would be
      // rejected server-side anyway, but marking it persisted here stops the 1500ms debounce from
      // retrying (and re-warning) forever while a card keeps ticking.
      if (entry.json.length > MAX_SCOPED_VARS_JSON_CHARS) {
        scopedPersistedJsonRef.current.set(bucketKey, entry.json);
        if (!scopedOversizeWarned.has(bucketKey)) {
          scopedOversizeWarned.add(bucketKey);
          console.warn(
            `[TavernInAGY] scoped variables "${bucketKey}" are ${entry.json.length} chars (limit ${MAX_SCOPED_VARS_JSON_CHARS}); kept in memory only, not persisted.`,
          );
        }
        return;
      }
      scopedPersistedJsonRef.current.set(bucketKey, entry.json);
      callAppTool(app, 'story_app_set_scoped_vars', {
        scope: entry.scope,
        ...(entry.scriptId ? { scriptId: entry.scriptId } : {}),
        cardId: entry.target.cardId,
        chatSlot: entry.target.chatSlot,
        presetId: entry.target.presetId,
        data: entry.data,
      })
        .catch(() => {
          // Allow retry on next mutation if transient IPC failure occurred
          if (scopedPersistedJsonRef.current.get(bucketKey) === entry.json) {
            scopedPersistedJsonRef.current.delete(bucketKey);
          }
        });
    },
    [],
  );

  const flushPendingScopedVars = useCallback(() => {
    scopedPersistTimersRef.current.forEach((timer) => clearTimeout(timer));
    scopedPersistTimersRef.current.clear();
    const pendingEntries = Array.from(scopedPendingRef.current.entries());
    scopedPendingRef.current.clear();
    for (const [bucketKey, entry] of pendingEntries) {
      if (scopedPersistedJsonRef.current.get(bucketKey) === entry.json) continue;
      persistScopedBucket(bucketKey, entry);
    }
  }, [persistScopedBucket]);

  // Sync initial / slot-switched scopedVariables from backend into memory & live iframes
  const activeScopedContextKey = data
    ? `${data.config.activeCardId || 'default'}|${data.activeChatSlot || 'default'}|${data.config.activePresetId || 'default'}`
    : '';
  useEffect(() => {
    if (!data || !data.scopedVariables) return;
    const contextChanged = scopedContextKeyRef.current !== activeScopedContextKey;
    if (contextChanged) {
      if (scopedContextKeyRef.current) {
        flushPendingScopedVars();
      }
      scopedContextKeyRef.current = activeScopedContextKey;
      scopedTargetRef.current = {
        cardId: data.config.activeCardId || 'default',
        chatSlot: data.activeChatSlot || 'default',
        presetId: data.config.activePresetId || 'default',
      };
      scopedPersistedJsonRef.current.clear();
      const nextScoped: SandboxScopedVariables = {
        chat: data.scopedVariables.chat ?? {},
        character: data.scopedVariables.character ?? {},
        preset: data.scopedVariables.preset ?? {},
        global: data.scopedVariables.global ?? {},
        script: data.scopedVariables.script ?? {},
      };
      scopedVarsRef.current = nextScoped;
      const rev = ++scopedVarsRevRef.current;
      broadcastScopedVars({
        type: 'tavern:scopedVarsSync',
        rev,
        scopedVariables: nextScoped,
      });
    }
  }, [activeScopedContextKey, data, broadcastScopedVars, flushPendingScopedVars]);

  // Global hub: listen to sandbox scoped variable writes, hot-broadcast with origin+rev, and debounce persist
  useEffect(() => {
    const validScopes = new Set(['chat', 'character', 'preset', 'global', 'script']);
    const onMessage = (evt: MessageEvent) => {
      const msg = evt.data;
      if (!msg || typeof msg !== 'object' || msg.type !== 'tavern:updateScopedVars') return;
      if (typeof msg.scope !== 'string' || !validScopes.has(msg.scope)) return;
      if (!msg.data || typeof msg.data !== 'object' || Array.isArray(msg.data)) return;

      const scope = msg.scope as 'chat' | 'character' | 'preset' | 'global' | 'script';
      const scriptId = scope === 'script' ? String(msg.scriptId || '__default__') : undefined;
      const nextData = msg.data as Record<string, unknown>;
      const originWidgetId = typeof msg.widgetId === 'string' ? msg.widgetId : '';

      // 1. Update in-memory truth immediately
      const cur = scopedVarsRef.current;
      if (scope === 'script') {
        cur.script = { ...(cur.script ?? {}), [scriptId!]: nextData };
      } else {
        cur[scope] = nextData;
      }

      // 2. Hot-broadcast to all mounted iframes with monotonic rev & originWidgetId to prevent loops
      const rev = ++scopedVarsRevRef.current;
      broadcastScopedVars({
        type: 'tavern:scopedVarsSync',
        originWidgetId,
        rev,
        scope,
        scriptId,
        data: nextData,
      });

      // 3. Content deduplication + 1500ms trailing debounce before disk persistence
      let serialized = '';
      try {
        serialized = stableStringify(nextData);
      } catch {
        return;
      }
      const bucketKey = scope === 'script' ? `script:${scriptId}` : scope;
      if (scopedPersistedJsonRef.current.get(bucketKey) === serialized) {
        const existingTimer = scopedPersistTimersRef.current.get(bucketKey);
        if (existingTimer) {
          clearTimeout(existingTimer);
          scopedPersistTimersRef.current.delete(bucketKey);
        }
        scopedPendingRef.current.delete(bucketKey);
        return;
      }

      scopedPendingRef.current.set(bucketKey, {
        scope,
        scriptId,
        data: nextData,
        json: serialized,
        target: { ...scopedTargetRef.current },
      });
      const prevTimer = scopedPersistTimersRef.current.get(bucketKey);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        scopedPersistTimersRef.current.delete(bucketKey);
        const pending = scopedPendingRef.current.get(bucketKey);
        if (!pending) return;
        scopedPendingRef.current.delete(bucketKey);
        if (scopedPersistedJsonRef.current.get(bucketKey) === pending.json) return;
        persistScopedBucket(bucketKey, pending);
      }, 1500);
      scopedPersistTimersRef.current.set(bucketKey, timer);
    };

    const onPageHide = () => flushPendingScopedVars();
    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('pagehide', onPageHide);
      flushPendingScopedVars();
    };
  }, [broadcastScopedVars, flushPendingScopedVars, persistScopedBucket]);

  const handleGetWorldbook = useCallback(
    async (bookName: string): Promise<{ found: boolean; entries: SandboxWorldbookEntry[] }> => {
      if (!appRef.current) return { found: false, entries: [] };
      try {
        const book = await readWorldbookCached(bookName, 'helper');
        return { found: Boolean(book), entries: book?.value as SandboxWorldbookEntry[] ?? [] };
      } catch {
        return { found: false, entries: [] };
      }
    },
    [cardKey],
  );

  const persistWorldbookBatchRef = useRef<
    (batch: { bookName: string; entries: SandboxWorldbookEntry[]; allowEmpty: boolean; cardId: string }) => Promise<void>
  >(async () => {});

  persistWorldbookBatchRef.current = async ({ bookName, entries, allowEmpty, cardId }) => {
    const app = appRef.current;
    if (!app) return;
    invalidateWorldbookCache(bookName);
    try {
      const serialized = JSON.stringify(entries);
      let replaceArgs: Record<string, unknown>;
      if (serialized.length > 240_000) {
        const staged = await stageUploadText(serialized, '世界书 ' + bookName);
        if (!staged) {
          setStatusMsg((prev) =>
            prev.startsWith('上传失败') || prev.startsWith('分片上传失败')
              ? prev
              : `操作失败: 世界书 ${bookName} 上传未完成`,
          );
          return;
        }
        replaceArgs = staged.uploadId
          ? { bookName, uploadId: staged.uploadId, allowEmpty, cardId, receiptOnly: true }
          : { bookName, entries, allowEmpty, cardId, receiptOnly: true };
      } else {
        replaceArgs = { bookName, entries, allowEmpty, cardId, receiptOnly: true };
      }
      const res = await callAppTool(app, 'story_app_replace_worldbook', replaceArgs);
      if (res?.isError) {
        const errText =
          (res.content ?? [])
            .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join(' ') || '未知工具错误';
        setStatusMsg(`操作失败: ${errText}`);
        return;
      }
      const receipt = res?.structuredContent as
        | {
            saved?: boolean;
            changed?: boolean;
            bookName?: string;
            bookId?: string;
            embeddedCardId?: string;
            entryCount?: number;
            constantCount?: number;
            embeddedEntries?: EmbeddedLoreEntrySummary[];
          }
        | undefined;
      if (receipt?.changed === false) return;
      if (receipt?.saved) {
        setData((current) => {
          if (!current) return current;
          if (receipt.embeddedCardId) {
            return {
              ...current,
              cards: current.cards.map((card) =>
                card.id === receipt.embeddedCardId
                  ? {
                      ...card,
                      embeddedLorebookCount: receipt.entryCount ?? card.embeddedLorebookCount,
                      embeddedLorebookEntries: receipt.embeddedEntries ?? card.embeddedLorebookEntries,
                    }
                  : card,
              ),
            };
          }
          if (receipt.bookId) {
            return {
              ...current,
              lorebooks: current.lorebooks.map((book) =>
                book.id === receipt.bookId
                  ? {
                      ...book,
                      entryCount: receipt.entryCount ?? book.entryCount,
                      constantCount: receipt.constantCount ?? book.constantCount,
                    }
                  : book,
              ),
            };
          }
          return current;
        });
      }
      try {
        await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, bookName, entries);
      } catch (err) {
        handleScriptError('runtime', String(err));
      }
    } catch (err) {
      setStatusMsg(`操作失败: ${String(err)}`);
    }
  };

  const worldbookWriteQueue = useMemo(
    () =>
      createWorldbookWriteQueue<SandboxWorldbookEntry>(
        (batch) => persistWorldbookBatchRef.current(batch),
        64,
      ),
    [],
  );

  useEffect(() => {
    const onPageHide = () => worldbookWriteQueue.flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      worldbookWriteQueue.dispose();
    };
  }, [worldbookWriteQueue]);

  useEffect(() => {
    return () => {
      worldbookWriteQueue.flush();
    };
  }, [cardKey, worldbookWriteQueue]);

  const handleReplaceWorldbook = useCallback(
    (bookName: string, entries: SandboxWorldbookEntry[], allowEmpty?: boolean) => {
      worldbookWriteQueue.enqueue({
        bookName,
        entries,
        allowEmpty: Boolean(allowEmpty),
        cardId: cardKey,
      });
    },
    [cardKey, worldbookWriteQueue],
  );

  /**
   * Applies floor mutations requested by card scripts (TavernHelper.setChatMessages /
   * createChatMessages / deleteChatMessages). The real chat is derived from the JSONL story log,
   * so every write goes through an MCP tool and then a bootstrap refresh.
   */
  const handleMutateMessages = useCallback<SandboxMessageMutator>(async (ops: SandboxMessageOp[]) => {
    const results: SandboxMessageResult[] = [];
    for (const op of ops) {
      results.push(await applySandboxMessageOp(op));
    }
    return results;

    async function applySandboxMessageOp(op: SandboxMessageOp): Promise<SandboxMessageResult> {
      const currentChatView = chatViewRef.current;
      const targets = currentChatView.targets;
      try {
        if (op.kind === 'edit') {
          const messageId = op.message_id;
          const target = typeof messageId === 'number' ? targets[messageId] : null;
          if (!target) return { ok: false, reason: '楼层不存在或尚未加载' };
          const text = op.message ?? '';
          if (target.kind === 'greeting') {
            const res = await callTool('story_app_edit_greeting', { index: target.greetingIndex, content: text });
            if (!res) return { ok: false, reason: '开场白写入失败' };
          } else if (target.kind === 'assistant') {
            const res = await callTool('story_app_edit_turn', { turnId: target.turnId, narrative: text });
            if (!res) return { ok: false, reason: '正文写入失败' };
          } else {
            const res = await callTool('story_app_edit_turn', { turnId: target.turnId, userMessage: text });
            if (!res) return { ok: false, reason: '用户消息写入失败' };
          }
          if (typeof messageId === 'number') emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [messageId]);
          return { ok: true };
        }
        if (op.kind === 'create') {
          const text = op.message ?? '';
          if (op.role === 'user') {
            // Matches SillyTavern: the text only lands in the input box, no generation is started.
            composerTextRef.current = text;
            setComposerText(text);
            return { ok: true };
          }
          if (op.role === 'assistant') {
            const res = await callTool('story_app_append_turn', { narrative: text });
            return res ? { ok: true } : { ok: false, reason: '追加楼层失败' };
          }
          return { ok: false, reason: '暂不支持插入 system 楼层' };
        }
        if (op.kind === 'delete') {
          const ids = op.message_ids ?? [];
          const lastIndex = currentChatView.lastTurnIndex;
          const assistantTurnIds = new Set<string>();
          const userTurnIds = new Set<string>();
          for (const id of ids) {
            const target = targets[id];
            if (!target) return { ok: false, reason: '楼层不存在或尚未加载' };
            if (target.kind === 'greeting') return { ok: false, reason: '开场白楼层不可删除' };
            if (lastIndex === null || target.index !== lastIndex) {
              return { ok: false, reason: '仅支持删除最新楼层，历史楼层请用回滚' };
            }
            if (target.kind === 'assistant') assistantTurnIds.add(target.turnId);
            else userTurnIds.add(target.turnId);
          }
          for (const turnId of assistantTurnIds) {
            const res = await callTool('story_app_rollback_turn', { turnId, inclusive: false });
            if (!res) return { ok: false, reason: '删除楼层失败' };
            userTurnIds.delete(turnId);
          }
          for (const turnId of userTurnIds) {
            const res = await callTool('story_app_edit_turn', { turnId, userMessage: '' });
            if (!res) return { ok: false, reason: '删除用户楼层失败' };
          }
          return { ok: true };
        }
        return { ok: false, reason: '未知操作' };
      } catch (err) {
        return { ok: false, reason: String(err) };
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardKey]);

  const handleScriptError = useCallback((scriptName: string, message: string, detail?: string) => {
    setScriptErrors((prev) => {
      const idx = prev.findIndex((e) => e.scriptName === scriptName && e.message === message);
      if (idx >= 0) {
        if (!detail || prev[idx].detail) return prev;
        const next = prev.slice();
        next[idx] = { ...prev[idx], detail };
        return next;
      }
      return [
        { scriptName, message, ...(detail ? { detail } : {}), at: new Date().toLocaleTimeString() },
        ...prev,
      ].slice(0, 10);
    });
  }, []);

  const groupedPresetSections = useMemo(() => {
    if (!activePreset) return [];
    const query = presetSearch.trim().toLowerCase();
    const groups: Array<{ title: string; id: string; items: PresetPromptSummary[] }> = [];
    let current = { title: '通用模块', id: '__default__', items: [] as PresetPromptSummary[] };

    for (const item of activePreset.prompts) {
      if (item.isSectionHeader) {
        if (current.items.length > 0) groups.push(current);
        current = { title: item.name, id: item.identifier, items: [] };
        continue;
      }
      if (
        query &&
        !item.name.toLowerCase().includes(query) &&
        !item.identifier.toLowerCase().includes(query)
      ) {
        continue;
      }
      current.items.push(item);
    }
    if (current.items.length > 0) groups.push(current);
    return groups;
  }, [activePreset, presetSearch]);

  const runtimeFrontend =
    needsScriptHistory && historicalIds !== '[]' && hydratedSnapshots !== savedSnapshots ? null : frontend;
  const panelScope =
    hostMountEnabled && activeCard && runtimeFrontend?.helperScripts.length
      ? JSON.stringify([enabledHelperSig, slotKey, runtimeRevision, data?.config.userName])
      : undefined;
  const currentTurns = data?.storyTurns ?? [];
  const allStoryTurns = earlierPage ? [...earlierPage.turns, ...currentTurns] : currentTurns;
  let panelNarrative = opening ?? '';
  if (panelScope) {
    for (let i = allStoryTurns.length - 1; i >= 0; i--) {
      if (!allStoryTurns[i].userOnly) {
        panelNarrative = allStoryTurns[i].narrative;
        break;
      }
    }
  }
  const compatMesTextRef = useRef<HTMLDivElement | null>(null);
  const [compatMesTextHasExternalUi, setCompatMesTextHasExternalUi] = useState(false);

  useEffect(() => {
    if (!panelScope) return;
    const host = compatMesTextRef.current;
    if (!host) return;
    host.querySelectorAll('img[data-tavern-probe-img="1"]').forEach((node) => node.remove());
    for (const url of extractLatestImageUrls(panelNarrative)) {
      const img = document.createElement('img');
      img.dataset.tavernProbeImg = '1';
      img.loading = 'lazy';
      img.alt = '';
      img.src = url;
      img.style.display = 'none';
      host.appendChild(img);
    }
  }, [panelScope, panelNarrative]);

  useEffect(() => {
    setCompatMesTextHasExternalUi(false);
    if (!panelScope) return;
    const host = compatMesTextRef.current;
    if (!host) return;
    const checkExternalUi = () =>
      Array.from(host.children).some((el) => el.getAttribute('data-tavern-probe-img') !== '1');
    setCompatMesTextHasExternalUi(checkExternalUi());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setCompatMesTextHasExternalUi(checkExternalUi());
    });
    observer.observe(host, { childList: true });
    return () => observer.disconnect();
  }, [panelScope]);

  const allGreetings = activeCard?.allGreetings?.length ? activeCard.allGreetings : [activeCard?.firstMessage ?? ''];
  const gIdx = Math.max(0, Math.min(allGreetings.length - 1, activeCard?.activeGreetingIndex ?? 0));

  function restoreSwipe(base: BootstrapData) {
    if (!base.pendingSwipe) return;
    return callTool('story_app_swipe_reply', {
      cardId: base.config.activeCardId, chatSlot: base.activeChatSlot || 'default',
      turnId: base.storyTurns.at(-1)?.turnId ?? null, direction: 'restore', restoreId: base.pendingSwipe,
    });
  }

  async function swipeReply(direction: -1 | 1) {
    if (!data || swiping.current || pendingSend || sendingRef.current || updateFlowLocked) return;
    swiping.current = true;
    setRollingBack(true);
    try {
      if (data.pendingSwipe) {
        if (await restoreSwipe(data)) setStatusMsg('已恢复原回复');
        return;
      }
      const result = await callTool('story_app_swipe_reply', {
        cardId: cardKey, chatSlot: slotKey, turnId: data.storyTurns.at(-1)?.turnId ?? null,
        direction: direction === -1 ? 'left' : 'right',
      });
      if (!result?.swipe?.changed) return;
      if (result.swipe.prompt) {
        // A single trusted ArrowRight requests one new candidate, never a background retry.
        await sendTextToChat(result.swipe.prompt, undefined, result);
      } else {
        emitHostEvent(ST_EVENT_TYPES.MESSAGE_SWIPED, [chatView.rows.length - 1]);
        setStatusMsg(`已切换至第 ${(result.swipe.index ?? 0) + 1}/${result.swipe.count} 条回复`);
      }
    } finally {
      swiping.current = false;
      setRollingBack(false);
    }
  }

  const readerArrowEnabled = Boolean(
    tab === 'chat' && data && !data.panelPreview && activeCard && canMessage &&
    !pendingSend && !rollingBack && !updateFlowLocked && !editingOpening && !editingTurnId && !jumpingGreeting,
  );
  const readerArrowHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  readerArrowHandlerRef.current = (event: KeyboardEvent) => {
    if (!readerArrowEnabled || !data) return;
    if (sendingRef.current || swiping.current || selectingGreeting.current || composerTextRef.current) return;
    const latest = data.storyTurns.at(-1);
    const restore = data.pendingSwipe;
    const canCycle = Boolean(opening && !data.earlierFloorCount && allGreetings.length > 1);
    const direction = readerArrowAction(event, composerRef.current);
    if (!direction) return;
    if (restore && direction !== -1) return;
    if (!restore && (latest ? latest.userOnly : !canCycle)) return;
    event.preventDefault();
    if (latest || restore) void swipeReply(direction);
    else void handleSelectGreeting(gIdx + direction);
  };
  useEffect(() => {
    if (!readerArrowEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => readerArrowHandlerRef.current(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readerArrowEnabled]);

  if (companionMode && companionNeedsPair) {
    const submitPair = async (e: React.FormEvent) => {
      e.preventDefault();
      const client = appRef.current;
      if (!(client instanceof CompanionAppClient) || companionPairingBusy) return;
      setCompanionPairingBusy(true);
      setCompanionPairError('');
      try {
        const res = await client.pairWithCode(companionPairDraft);
        if (!res.ok) {
          setCompanionPairError(res.error ?? '配对失败，请核对电脑端密钥');
          return;
        }
        if (typeof res.desktopRelayOnline === 'boolean') {
          setCompanionDesktopOnline(res.desktopRelayOnline);
        }
        setCompanionPairDraft('');
        setCompanionNeedsPair(false);
        await client.connect();
        await callTool('story_app_bootstrap', {});
      } catch (err) {
        setCompanionPairError(`配对失败: ${String(err)}`);
      } finally {
        setCompanionPairingBusy(false);
      }
    };
    return (
      <div className="app-shell is-companion-web companion-pair-screen">
        <form className="card-box companion-pair-box" onSubmit={(e) => void submitPair(e)}>
          <div className="row" style={{ justifyContent: 'flex-start', gap: 10 }}>
            <img src="/icon.svg" alt="TavernInAGY" style={{ width: 38, height: 38, borderRadius: 8 }} />
            <div>
              <strong style={{ fontSize: 17 }}>TavernInAGY · 手机伴侣</strong>
              <div className="muted" style={{ fontSize: 12 }}>ChaCha20-Poly1305 端到端加密通道</div>
            </div>
          </div>
          {companionPairError && (
            <div className="companion-alert-error" role="alert">
              {companionPairError}
            </div>
          )}
          <div className="muted" style={{ fontSize: 13, lineHeight: 1.6 }}>
            请用手机扫描电脑端「状态与设置 → 外部连接 → 手机伴侣」的二维码一键连接，或手动输入 8 位数字配对码（仅首次需要，配对后自动记住 30 天）：
          </div>
          <input
            className="input companion-pair-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="例如 4829-1736"
            value={companionPairDraft}
            disabled={companionPairingBusy}
            onChange={(e) => setCompanionPairDraft(e.currentTarget.value)}
            required
          />
          <button type="submit" className="btn btn-primary" disabled={companionPairingBusy}>
            {companionPairingBusy ? '正在加密握手...' : '建立加密连接'}
          </button>
          <div className="muted" style={{ fontSize: 11, lineHeight: 1.5 }}>
            密钥仅在本地用于加密与 HMAC 握手，不会以明文发送到网络。
          </div>
        </form>
      </div>
    );
  }

  if (!data || data.panelPreview) {
    return (
      <div className="app-shell">
        <div className="card-box">
          <strong>{activeCard?.name || 'TavernInAGY'}</strong>
          <div className="muted">{statusMsg}</div>
          {data?.panelPreview && <button className="btn" onClick={() => void callTool('story_app_bootstrap', {})}>刷新</button>}
        </div>
      </div>
    );
  }

  const hasMvuInfo = Boolean(
    data.sessionState.timeOfDay ||
      data.sessionState.location ||
      data.sessionState.mood ||
      data.sessionState.outfit ||
      data.sessionState.affection !== 0,
  );

  const enableRegexBeautify = data.config.enableRegexBeautify !== false;
  const unknownTagMode = data.config.unknownTagMode ?? 'fold';
  const visibleFloorLimit = Math.max(2, Math.min(200, data.config.visibleFloorLimit ?? 10));
  const floorScopeKey = `${data.config.activeCardId ?? ''}:${data.activeChatSlot ?? 'default'}`;
  const floorStatMap = (() => {
    let bucket = floorStatCacheRef.current.get(floorScopeKey);
    if (!bucket) {
      bucket = new Map<string, Record<string, unknown>>();
      floorStatCacheRef.current.set(floorScopeKey, bucket);
    }
    // Prune stale turnIds from rolled-back or re-rolled branches so old timeline state never resurrects.
    const validKeys = new Set<string>(['__opening__']);
    for (const t of allStoryTurns) validKeys.add(t.turnId);
    for (const key of Array.from(bucket.keys())) {
      if (!validKeys.has(key)) bucket.delete(key);
    }
    const latestFloorKey = allStoryTurns.length > 0 ? allStoryTurns[allStoryTurns.length - 1].turnId : '__opening__';
    if (data.statData && Object.keys(data.statData).length > 0) {
      bucket.set(latestFloorKey, data.statData);
    }
    return bucket;
  })();
  const turnsWithCachedStat = allStoryTurns.map((t) => {
    const cached = floorStatMap.get(t.turnId);
    return cached ? { ...t, statData: cached } : t;
  });
  const remainingOnServer = earlierPage?.earlierFloorCount ?? data.earlierFloorCount ?? 0;
  const recent = splitTurnsByRecentFloors(allStoryTurns, visibleFloorLimit);
  const budget = visibleFloorLimit + extraFloors;
  const visible = extraFloors ? splitTurnsByRecentFloors(allStoryTurns, budget) : recent;
  const hiddenFloors = Math.max(0, remainingOnServer + visible.totalFloors + (opening ? 1 : 0) - budget);
  async function loadEarlierFloors() {
    if (historyRequest.current) return;
    const needed = budget + visibleFloorLimit - visible.totalFloors;
    if (needed <= 0 || remainingOnServer === 0) {
      setExtraFloors(n => n + visibleFloorLimit);
      return;
    }
    const request = Symbol();
    historyRequest.current = request;
    setLoadingEarlier(true);
    try {
      const result = appRef.current
        ? await callAppTool(appRef.current, 'story_app_get_earlier_turns', {
            cardId: cardKey,
            chatSlot: slotKey,
            beforeTurnId: allStoryTurns[0].turnId,
            floorCount: Math.min(needed, 200),
          })
        : undefined;
      if (historyRequest.current !== request) return;
      const page = result?.structuredContent as unknown as HistoryPage | undefined;
      if (!page?.turns?.length) throw new Error('未能读取更早的楼层，请刷新后重试');
      setEarlierPage({ turns: [...page.turns, ...(earlierPage?.turns ?? [])], earlierFloorCount: page.earlierFloorCount });
      setExtraFloors(n => n + visibleFloorLimit);
    } catch (error) {
      if (historyRequest.current === request) setStatusMsg(String(error));
    } finally {
      if (historyRequest.current === request) {
        historyRequest.current = null;
        setLoadingEarlier(false);
      }
    }
  }
  const uiScale = Math.max(80, Math.min(130, draftUiScale ?? data.config.uiScale ?? 100));
  const proseFontSize = Math.max(12, Math.min(22, draftFontSize ?? data.config.proseFontSize ?? 14));
  const proseLineHeight = Math.max(1.4, Math.min(2.2, draftLineHeight ?? data.config.proseLineHeight ?? 1.7));
  const maxReadingWidth = data.config.maxReadingWidth ?? 0;

  const shellStyle = {
    zoom: uiScale / 100,
    height: `${(10000 / uiScale).toFixed(2)}vh`,
    '--prose-font-size': `${proseFontSize}px`,
    '--prose-line-height': String(proseLineHeight),
    '--reading-max-width': maxReadingWidth > 0 ? `${maxReadingWidth}px` : '100%',
  } as React.CSSProperties;

  const activeScopedVars: SandboxScopedVariables =
    scopedContextKeyRef.current === activeScopedContextKey
      ? scopedVarsRef.current
      : (data.scopedVariables ?? scopedVarsRef.current);

  const updateStatusText = updateChecking
    ? '正在检查更新…'
    : updateCheckMessage ||
      describeUpdateStatus(resolveUpdateStatus(data.updateInfo), {
        version: data.updateInfo?.version,
        currentVersion: data.updateInfo?.currentVersion || UI_VERSION,
      });
  const updateConfirmBlocking = blockingActivityItems(updateConfirmItems);
  const updateConfirmWarnings = warningActivityItems(updateConfirmItems);

  return (
    <div className={`app-shell${companionMode ? ' is-companion-web' : ''}`} style={shellStyle}>
      {helperNotice && (
        <dialog ref={noticeDialog} aria-label="卡片提示" className="card-box helper-notice" onClose={() => setHelperNotice('')}>
          <p>{helperNotice}</p>
          <button className="btn" onClick={() => noticeDialog.current?.close()}>关闭</button>
        </dialog>
      )}
      {scriptModal && (
        <dialog
          ref={scriptModalDialog}
          aria-label={
            scriptModal.kind === 'confirm'
              ? '脚本操作确认'
              : scriptModal.kind === 'prompt'
                ? '脚本输入提示'
                : '脚本提示'
          }
          className="card-box helper-notice"
          onClose={() => {
            if (scriptModalDialog.current?.open) return;
            setScriptModal((prev) => {
              if (prev) {
                prev.asyncResolve(
                  prev.kind === 'prompt'
                    ? ST_POPUP_RESULT.CANCELLED
                    : prev.kind === 'notice'
                      ? ST_POPUP_RESULT.AFFIRMATIVE
                      : ST_POPUP_RESULT.NEGATIVE,
                );
              }
              return null;
            });
          }}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>
            {scriptModal.kind === 'confirm'
              ? '脚本操作确认'
              : scriptModal.kind === 'prompt'
                ? '脚本输入提示'
                : '脚本提示'}
          </strong>
          <p style={{ margin: '0 0 12px', lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {scriptModal.message}
          </p>
          {scriptModal.kind === 'prompt' && (
            <input
              className="input"
              type="text"
              autoFocus
              style={{ width: '100%', marginBottom: 12 }}
              value={scriptPromptDraft}
              onChange={(e) => setScriptPromptDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  scriptModal.asyncResolve(scriptPromptDraft);
                  if (scriptModalDialog.current?.open && typeof scriptModalDialog.current.close === 'function') {
                    scriptModalDialog.current.close();
                  }
                  setScriptModal(null);
                }
              }}
            />
          )}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            {scriptModal.kind !== 'notice' && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  scriptModal.asyncResolve(
                    scriptModal.kind === 'prompt'
                      ? ST_POPUP_RESULT.CANCELLED
                      : ST_POPUP_RESULT.NEGATIVE,
                  );
                  if (scriptModalDialog.current?.open && typeof scriptModalDialog.current.close === 'function') {
                    scriptModalDialog.current.close();
                  }
                  setScriptModal(null);
                }}
              >
                取消
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                scriptModal.asyncResolve(
                  scriptModal.kind === 'prompt' ? scriptPromptDraft : ST_POPUP_RESULT.AFFIRMATIVE,
                );
                if (scriptModalDialog.current?.open && typeof scriptModalDialog.current.close === 'function') {
                  scriptModalDialog.current.close();
                }
                setScriptModal(null);
              }}
            >
              {scriptModal.kind === 'confirm'
                ? '确认执行'
                : scriptModal.kind === 'notice'
                  ? '关闭'
                  : '确定'}
            </button>
          </div>
        </dialog>
      )}
      {enhancedConfirmOpen && (
        <dialog
          ref={enhancedConfirmDialog}
          aria-label="加强版子智能体风险提示"
          className="card-box helper-notice"
          onCancel={(e) => {
            if (enhancedConfirmBusy) e.preventDefault();
          }}
          onClose={() => {
            if (!enhancedConfirmBusy) setEnhancedConfirmOpen(false);
          }}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>风险提示</strong>
          <p style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
            与默认的纯净子智能体不同，本套子智能体内置了较为强力的破甲词，效果较好，请注意使用风险
          </p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              className="btn"
              disabled={enhancedConfirmBusy}
              onClick={() => {
                enhancedConfirmDialog.current?.close();
                setEnhancedConfirmOpen(false);
              }}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={enhancedConfirmBusy}
              onClick={async () => {
                setEnhancedConfirmBusy(true);
                try {
                  const ok = await callTool('story_app_update_config', {
                    directorSubagentType: 'story-writer-enhanced',
                    enhancedSubagentAcknowledged: true,
                  });
                  setStatusMsg(
                    ok
                      ? '已切换为加强版子智能体（内置破甲词 · 同步联动写作与分析子体）'
                      : '切换加强版子智能体失败，请查看下方错误提示',
                  );
                } finally {
                  setEnhancedConfirmBusy(false);
                  enhancedConfirmDialog.current?.close();
                  setEnhancedConfirmOpen(false);
                }
              }}
            >
              {enhancedConfirmBusy ? '正在切换...' : '我已知晓'}
            </button>
          </div>
        </dialog>
      )}
      {updateConfirmOpen && (
        <dialog
          ref={updateConfirmDialog}
          aria-label="确认更新插件"
          className="card-box helper-notice"
          onCancel={() => setUpdateConfirmOpen(false)}
          onClose={() => setUpdateConfirmOpen(false)}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>确认更新插件</strong>
          <p style={{ margin: '0 0 10px', lineHeight: 1.6 }}>
            将下载 v{data?.updateInfo?.version}；没有进行中的任务时直接安装，完成后需重启 Antigravity。
          </p>
          {isMajorVersionChange(
            data?.updateInfo?.currentVersion || UI_VERSION,
            data?.updateInfo?.version,
          ) && (
            <p className="muted" style={{ margin: '0 0 10px' }}>
              本次更新跨越大版本号，请先确认更新说明与兼容性。
            </p>
          )}
          {updateConfirmBlocking.map((item) => (
            <div key={item.id} className="muted">
              进行中的任务：{item.label}（本次将只下载，不安装）
            </div>
          ))}
          {updateConfirmWarnings.map((item) => (
            <div key={item.id} className="muted">
              提示：{item.label}
            </div>
          ))}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <button
              className="btn"
              onClick={() => {
                updateConfirmDialog.current?.close();
                setUpdateConfirmOpen(false);
              }}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                void confirmStartUpdate();
              }}
            >
              开始下载
            </button>
          </div>
        </dialog>
      )}
      <div id="form_sheld" style={{ display: 'contents' }} />
      {hostMountEnabled && <div id="sheld" style={{ display: 'contents' }} />}
      <MvuZodRuntimeHost
        ref={runtimeRef}
        onNotice={setHelperNotice}
        onSetInput={readOnly ? undefined : (text) => {
          composerTextRef.current = text;
          setComposerText(text);
        }}
        onSendMessage={readOnly ? undefined : (text) => sendTextToChat(text, { helper: true })}
        onRestartRequested={() => setRuntimeRevision((r) => r + 1)}
        runtimeRevision={runtimeRevision}
        onReadyChange={setRuntimeReady}
        frontend={runtimeFrontend}
        panelScope={panelScope}
        onScriptButtonsSync={handleButtonsSync}
        onWorldInfoSortSync={handleWorldInfoSortSync}
        onApiProxy={handleApiProxy}
        onHelperControl={handleHelperControl}
        onExportFile={handleExportFile}
        presetNames={presetNames}
        activePresetName={activePresetName}
        statData={data.statData ?? {}}
        scopedVariables={activeScopedVars}
        userName={data.config.userName || 'User'}
        chatSlot={data.activeChatSlot}
        activeGreetingIndex={greetingIndex}
        storyTurns={turnsWithCachedStat}
        regexScripts={data.activeDisplayRegexScripts ?? []}
        onUpdateStatData={handleSilentStatUpdate}
        onSettlementPreview={readOnly ? showSettlementPreview : undefined}
        onGetWorldbook={handleGetWorldbook}
        onReplaceWorldbook={handleReplaceWorldbook}
        onSelectGreeting={handleSelectGreeting}
        onMutateMessages={readOnly ? undefined : handleMutateMessages}
        onSchemaCountChange={setMvuSchemaCount}
        onScriptError={handleScriptError}
      />
      {companionMode ? (
        <CompanionMobileHeader
          tab={tab}
          onSelectTab={setTab}
          cardName={activeCard ? activeCard.name : 'TavernInAGY'}
          avatarDataUrl={activeCard?.avatarDataUrl}
          rpEnabled={data.config.enabled}
          desktopOnline={companionDesktopOnline}
          turnCount={data.storyTurns?.length ?? 0}
          cardCount={data.cards.length}
          userName={data.config.userName || 'User'}
          presetCount={data.presets.length}
          lorebookCount={data.lorebooks.length + (activeCard?.hasEmbeddedLorebook ? 1 : 0)}
          memoryActive={Boolean(
            data.config.memoryPlugin?.enabled ||
              data.tableDbStatus?.config.enabled ||
              data.tableDbStatus?.plotPlannerEffectivelyActive,
          )}
          onRefresh={() => {
            if (tab === 'personas') setPersonaRefresh((n) => n + 1);
            void callTool('story_app_bootstrap', {});
          }}
          onToggleRp={() => {
            void callTool('story_app_update_config', { enabled: !data.config.enabled });
          }}
          onLogout={
            appRef.current instanceof CompanionAppClient
              ? () => {
                  if (appRef.current instanceof CompanionAppClient) {
                    void appRef.current.logout();
                  }
                }
              : undefined
          }
        />
      ) : (
      <div className="header">
        <div className="header-title">
          {activeCard?.avatarDataUrl ? (
            <img
              src={activeCard.avatarDataUrl}
              alt={activeCard.name}
              style={{ width: 22, height: 22, borderRadius: 2, objectFit: 'cover' }}
            />
          ) : (
            <span>🕯️</span>
          )}
          <span>{activeCard ? activeCard.name : 'TavernInAGY'}</span>
          <span className="badge">{data.config.enabled ? 'RP 运行中' : '已暂停'}</span>
        </div>
        <div className="row" style={{ gap: 4 }}>
          {readOnly && newestTurnId && frontend?.helperScripts.some(script => script.enabled) && (
            <button className="btn btn-xs" disabled={!runtimeReady || Boolean(data.statBeforePreview)}
              title="让当前助手用本楼数据结算一次，仅在此阅读器预览"
              onClick={() => runtimeRef.current?.previewSettlement(newestTurnId)}>
              {data.statBeforePreview ? '已预览本楼结算' : '预览本楼结算'}
            </button>
          )}
          <button
            className="btn btn-xs"
            onClick={() => {
              if (tab === 'personas') setPersonaRefresh(n => n + 1);
              void callTool('story_app_bootstrap', {});
            }}
            title="手动同步最新楼层与状态"
          >
            刷新
          </button>
          <button
            className={`btn btn-xs ${data.config.enabled ? '' : 'btn-primary'}`}
            onClick={() =>
              callTool('story_app_update_config', { enabled: !data.config.enabled })
            }
          >
            {data.config.enabled ? '暂停' : '启用'}
          </button>
        </div>
      </div>
      )}

      {(() => {
        if (dismissedVersionWarning) return null;
        const manifestVersion = data.versionInfo?.manifestVersion;
        const runtimeVersion = data.versionInfo?.runtimeVersion;
        const hasMismatch = Boolean(
          (manifestVersion && manifestVersion !== UI_VERSION) ||
          (manifestVersion && runtimeVersion && manifestVersion !== runtimeVersion) ||
          (runtimeVersion && runtimeVersion !== UI_VERSION),
        );
        if (!hasMismatch) return null;
        const builtLabel =
          runtimeVersion && runtimeVersion !== UI_VERSION
            ? `后端 v${runtimeVersion} / 前端 v${UI_VERSION}`
            : `v${runtimeVersion || UI_VERSION}`;
        return (
          <aside className="resource-notice" role="status">
            <div>
              <strong>检测到插件配置与已编译产物版本不一致</strong>
              <div>
                {manifestVersion
                  ? `plugin.json 为 v${manifestVersion}，但当前运行的 dist/ 仍为 ${builtLabel}（通常是更新时漏掉了重新构建）。`
                  : `当前运行的构建产物版本不一致（${builtLabel}）。`}
                请在仓库目录运行 <code>npm run update</code>（或 <code>npm run build &amp;&amp; npm run install:plugin</code>），然后刷新 MCP 并重开侧栏。
              </div>
            </div>
            <button
              className="btn btn-xs"
              onClick={() => setDismissedVersionWarning(true)}
              aria-label="关闭版本不一致提示"
            >
              关闭
            </button>
          </aside>
        );
      })()}

      {updateInstall.status === 'idle' && (
        <UpdateBanner
          updateInfo={data.updateInfo}
          companionMode={companionMode}
          updateDisabled={Boolean(pendingSend) || updateFlowLocked}
          checking={updateChecking}
          onLoadNotes={() => {
            void refreshUpdateInfo(true);
          }}
          onUpdate={() => {
            void startUpdateConfirm();
          }}
          onDismiss={() => {
            void dismissUpdateVersion();
          }}
        />
      )}

      <UpdateProgressNotice
        install={updateInstall}
        updateInfo={data.updateInfo}
        pendingSend={Boolean(pendingSend) || updateSubmitting}
        companionMode={companionMode}
        onInstallReady={() => {
          void installDownloadedUpdate();
        }}
        onRefreshActivity={() => {
          void refreshUpdateActivity();
        }}
        onUpdate={() => {
          void startUpdateConfirm();
        }}
      />

      {newOrigins.length > 0 && (
        <aside className="resource-notice" role="status">
          <div>
            <strong>检测到新的第三方资源域名</strong>
            <div className="resource-domains">{newOrigins.join('、')}</div>
            图片或媒体加载失败时，请关闭并重新打开 TavernInAGY 侧栏以更新浏览器 CSP。右上角「刷新」仅同步数据。
          </div>
          <button className="btn btn-xs" onClick={() => setNewOrigins([])} aria-label="关闭资源域名提示">关闭</button>
        </aside>
      )}
      {!companionMode && (
      <div className="tabs">
        <button className={`tab-btn ${tab === 'chat' ? 'active' : ''}`} onClick={() => setTab('chat')}>
          正文<span className="tab-extra"> ({data.storyTurns?.length ?? 0})</span>
        </button>
        <button className={`tab-btn ${tab === 'cards' ? 'active' : ''}`} onClick={() => setTab('cards')}>
          角色<span className="tab-extra"> ({data.cards.length})</span>
        </button>
        <button className={`tab-btn ${tab === 'personas' ? 'active' : ''}`} onClick={() => setTab('personas')}
          title={`玩家人设：${data.config.userName || 'User'}`}>
          玩家
        </button>
        <button className={`tab-btn ${tab === 'presets' ? 'active' : ''}`} onClick={() => setTab('presets')}>
          预设<span className="tab-extra"> ({data.presets.length})</span>
        </button>
        <button className={`tab-btn ${tab === 'lorebooks' ? 'active' : ''}`} onClick={() => setTab('lorebooks')}>
          世界书<span className="tab-extra"> ({data.lorebooks.length + (activeCard?.hasEmbeddedLorebook ? 1 : 0)})</span>
        </button>
        <button className={`tab-btn ${tab === 'memory' ? 'active' : ''}`} onClick={() => setTab('memory')}>
          记忆<span className="tab-extra">{(data.config.memoryPlugin?.enabled || data.tableDbStatus?.config.enabled || data.tableDbStatus?.plotPlannerEffectivelyActive) ? ' ●' : ''}</span>
        </button>
        <button className={`tab-btn ${tab === 'state' ? 'active' : ''}`} onClick={() => setTab('state')}>
          <span className="tab-extra">状态与</span>设置
        </button>
      </div>
      )}

      {tab === 'chat' && (
        <>
          {hasMvuInfo && (
            <div className="mvu-strip">
              {data.sessionState.timeOfDay && (
                <span>时辰：<strong>{data.sessionState.timeOfDay}</strong></span>
              )}
              {data.sessionState.location && (
                <span>地点：<strong>{data.sessionState.location}</strong></span>
              )}
              {data.sessionState.mood && (
                <span>情绪：<strong>{data.sessionState.mood}</strong></span>
              )}
              {data.sessionState.outfit && (
                <span>衣着：<strong>{data.sessionState.outfit}</strong></span>
              )}
              {data.sessionState.affection !== 0 && (
                <span>好感：<strong>{data.sessionState.affection}</strong></span>
              )}
            </div>
          )}

        </>
      )}
      {(tab === 'chat' || panelScope) && (() => {
        const showOpeningChrome = tab === 'chat' && hiddenFloors === 0 && Boolean(activeCard && opening);
        const allOpeningGreetings = activeCard
          ? (activeCard.allGreetings && activeCard.allGreetings.length > 0
              ? activeCard.allGreetings
              : [activeCard.firstMessage])
          : [];
        const openingGreetingIdx = allOpeningGreetings.length > 0
          ? Math.max(0, Math.min(allOpeningGreetings.length - 1, activeCard?.activeGreetingIndex ?? 0))
          : 0;
        const currentOpeningText = allOpeningGreetings[openingGreetingIdx] || activeCard?.firstMessage || '';
        const displayOpeningText = activeCard?.renderedOpening ?? currentOpeningText;
        const hidePlaceholderOpening =
          compatMesTextHasExternalUi &&
          openingGreetingIdx === 0 &&
          (/\[开局占位符\]|请检测是否正确安装酒馆助手/.test(currentOpeningText) ||
            (currentOpeningText.length < 300 && /占位|酒馆助手/.test(currentOpeningText)));
        return (
          <div className="chat-stream" style={tab === 'chat' ? undefined : { display: 'none' }}>
            {tab === 'chat' && !activeCard && (
              <div className="story-paper">
                <div className="story-prose">
                  <p>欢迎来到暖墨书房。请先前往顶部「角色」与「预设」页导入角色卡与社区预设，即可在此直接落笔开演。</p>
                </div>
                <div className="row" style={{ justifyContent: 'flex-start' }}>
                  <button className="btn btn-primary" onClick={() => setTab('cards')}>
                    去导入角色卡
                  </button>
                  <button className="btn" onClick={() => setTab('presets')}>
                    去导入社区预设
                  </button>
                </div>
              </div>
            )}

            {tab === 'chat' && hiddenFloors > 0 && (
              <button
                className="load-more-floors-btn"
                disabled={loadingEarlier}
                onClick={loadEarlierFloors}
              >
                ↑ 点击加载更早的 {Math.min(visibleFloorLimit, hiddenFloors)} 楼（还有 {hiddenFloors} 楼未显示）
              </button>
            )}

            {/* Keep #chat > .mes[mesid="0"] .mes_text alive & visible in chat even when hiddenFloors > 0. */}
            {(showOpeningChrome || panelScope) && (
              <div
                className={showOpeningChrome ? 'story-paper' : 'st-compat-opening-shell'}
                style={tab === 'chat' ? undefined : { display: 'none' }}
              >
                {showOpeningChrome && activeCard && (
                  <div className="row">
                    <span className="muted">#0 · 开场白 · {activeCard.name}</span>
                    <div className="floor-actions floor-actions-visible">
                      <span className="badge">
                        {allOpeningGreetings.length > 1
                          ? `Opening ${openingGreetingIdx + 1}/${allOpeningGreetings.length}`
                          : 'Opening'}
                      </span>
                      {!editingOpening ? (
                        <button
                          className="pencil-btn"
                          title="编辑本层开场白正文"
                          onClick={() => {
                            setEditingOpening(true);
                            setEditingOpeningDraft(currentOpeningText);
                          }}
                        >
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                            <path d="m15 5 4 4" />
                          </svg>
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn btn-xs btn-primary"
                            onClick={async () => {
                              const ok = await callTool('story_app_edit_greeting', {
                                index: openingGreetingIdx,
                                content: editingOpeningDraft,
                              });
                              if (ok) {
                                setEditingOpening(false);
                                setStatusMsg('已保存开场白修改');
                                emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [0]);
                                emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [0]);
                              }
                            }}
                          >
                            保存
                          </button>
                          <button
                            className="btn btn-xs"
                            onClick={() => setEditingOpening(false)}
                          >
                            取消
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                <div className="st-opening-body">
                  {panelScope && (
                    <div key={panelScope} id="chat" className="st-compat-chat-host">
                      <div
                        className="mes"
                        {...{ mesid: '0', is_user: 'false', is_system: 'false', ch_name: activeCard?.name ?? '' }}
                      >
                        <div className="mes_block">
                          <div ref={compatMesTextRef} className="mes_text" />
                        </div>
                      </div>
                    </div>
                  )}

                  {showOpeningChrome && activeCard && (
                    editingOpening ? (
                      <textarea
                        className="textarea"
                        style={{ minHeight: 140 }}
                        value={editingOpeningDraft}
                        onChange={(e) => setEditingOpeningDraft(e.target.value)}
                      />
                    ) : allStoryTurns.length > 0 && !showSavedOpening ? (
                      <button className="btn btn-xs" onClick={() => setShowSavedOpening(true)}>展开开场白</button>
                    ) : hidePlaceholderOpening ? null : (
                      <FloorRenderer
                        cardContext={floorCardContext}
                        onApiProxy={handleApiProxy}
                        onHelperControl={handleHelperControl}
                        onExportFile={handleExportFile}
                        key={`opening-${activeCard.id}-${openingGreetingIdx}`}
                        narrative={displayOpeningText
                          .replace(/\{\{char\}\}|<char>/gi, activeCard.name)
                          .replace(/\{\{user\}\}|<user>/gi, data.config.userName || 'User')}
                        messageId={0}
                        depth={allStoryTurns.length}
                        regexScripts={data.activeDisplayRegexScripts ?? []}
                        enableRegex={enableRegexBeautify}
                        proseBeautifierScripts={activeProseBeautifierScripts}
                        unknownTagMode={unknownTagMode}
                        charName={activeCard.name}
                        userName={data.config.userName || 'User'}
                        statData={data.statData ?? {}}
                        scopedVariables={activeScopedVars}
                        storyTurns={turnsWithCachedStat}
                        greetings={allOpeningGreetings}
                        activeGreetingIndex={openingGreetingIdx}
                        worldbookNames={frontend?.worldbookNames}
                        charWorldbookName={activeCard.charWorldbookName || frontend?.charWorldbookName}
                        onSendMessage={sendTextToChat}
                        onSetInput={(txt) => {
                          composerTextRef.current = txt;
                          setComposerText(txt);
                          setStatusMsg('已将选项填入下方输入框');
                        }}
                        onUpdateStatData={handleSilentStatUpdate}
                        onGetWorldbook={handleGetWorldbook}
                        onReplaceWorldbook={handleReplaceWorldbook}
                        onMutateMessages={handleMutateMessages}
                        onSelectGreeting={handleSelectGreeting}
                      />
                    )
                  )}
                </div>

                {showOpeningChrome && allOpeningGreetings.length > 1 && (
                  <div className="greeting-swipe-bar">
                    <button
                      className="btn btn-xs"
                      title="上一个开场白"
                      onClick={() => void handleSelectGreeting(openingGreetingIdx - 1)}
                    >
                      ‹
                    </button>
                    {jumpingGreeting ? (
                      <form
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const n = parseInt(jumpGreetingInput, 10);
                          if (Number.isFinite(n) && n >= 1 && n <= allOpeningGreetings.length) {
                            void handleSelectGreeting(n - 1);
                          } else {
                            setJumpingGreeting(false);
                          }
                        }}
                      >
                        <input
                          type="number"
                          className="input"
                          style={{ width: 54, height: 22, padding: '1px 5px', fontSize: 11, textAlign: 'center' }}
                          min={1}
                          max={allOpeningGreetings.length}
                          autoFocus
                          value={jumpGreetingInput}
                          onChange={(e) => setJumpGreetingInput(e.target.value)}
                          onBlur={() => setJumpingGreeting(false)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setJumpingGreeting(false);
                          }}
                        />
                        <span className="muted">/ {allOpeningGreetings.length}</span>
                      </form>
                    ) : (
                      <button
                        className="greeting-counter-btn"
                        title="点击输入序号直接跳转到指定开场白"
                        onClick={() => {
                          setJumpGreetingInput(String(openingGreetingIdx + 1));
                          setJumpingGreeting(true);
                        }}
                      >
                        {openingGreetingIdx + 1}/{allOpeningGreetings.length}
                      </button>
                    )}
                    <button
                      className="btn btn-xs"
                      title="下一个开场白"
                      onClick={() => void handleSelectGreeting(openingGreetingIdx + 1)}
                    >
                      ›
                    </button>
                  </div>
                )}
              </div>
            )}

            {tab === 'chat' && (
              <>

            {visible.fullEntries.map(({ turn: t, includeUserFull }, idx, arr) => {
              const isEditing = editingTurnId === t.turnId;
              const depth = arr.length - 1 - idx;
              const userDisplayName = t.userName || data.config.legacyUserName || data.config.userName || 'User';
              const displayRegexList = data.activeDisplayRegexScripts ?? [];
              const userText = t.userMessage ?? '';
              const userRegexHit =
                includeUserFull &&
                enableRegexBeautify &&
                userText.length > 0 &&
                userDisplayRegexScripts.length > 0 &&
                applyRegexScripts(userText, userDisplayRegexScripts, {
                  placement: 1,
                  target: 'display',
                  depth,
                  macroCtx: {
                    char: activeCard?.name ?? '角色',
                    user: userDisplayName,
                    vars: {},
                    statData: floorStatMap.get(t.turnId) ?? data.statData ?? {},
                  },
                }) !== userText;
              return (
                <React.Fragment key={t.turnId}>
                  {includeUserFull && (
                    <div className="user-bubble">
                      <span className="muted">{userDisplayName}：</span>
                      {userRegexHit ? (
                        <FloorRenderer
                          cardContext={floorCardContext}
                          onApiProxy={handleApiProxy}
                          onHelperControl={handleHelperControl}
                          onExportFile={handleExportFile}
                          narrative={userText}
                          placement={1}
                          messageId={t.index}
                          depth={depth}
                          regexScripts={displayRegexList}
                          enableRegex={enableRegexBeautify}
                          allowSandboxIframe={depth < Math.min(10, recent.fullEntries.length)}
                          widgetsReady
                          unknownTagMode="keep"
                          charName={activeCard?.name ?? '角色'}
                          userName={userDisplayName}
                          statData={floorStatMap.get(t.turnId) ?? data.statData ?? {}}
                          scopedVariables={activeScopedVars}
                          storyTurns={turnsWithCachedStat}
                          worldbookNames={frontend?.worldbookNames}
                          charWorldbookName={activeCard?.charWorldbookName || frontend?.charWorldbookName}
                          onSendMessage={sendTextToChat}
                          onSetInput={(txt) => {
                            composerTextRef.current = txt;
                            setComposerText(txt);
                            setStatusMsg('已将内容填入下方输入框');
                          }}
                          onUpdateStatData={handleSilentStatUpdate}
                          onGetWorldbook={handleGetWorldbook}
                          onReplaceWorldbook={handleReplaceWorldbook}
                          onMutateMessages={handleMutateMessages}
                        />
                      ) : (
                        t.userMessage
                      )}
                    </div>
                  )}
                  {!t.userOnly && <div className="story-paper">
                    <div className="row">
                      <span className="muted">
                        #{t.index} · {activeCard?.name ?? '角色'}
                        {t.statsSnapshot?.location ? ` · ${t.statsSnapshot.location}` : ''}
                      </span>
                      <div className="floor-actions floor-actions-visible">
                        {!isEditing ? (
                          <button
                            className="pencil-btn"
                            title="编辑本层正文"
                            onClick={() => {
                              setEditingTurnId(t.turnId);
                              setEditingDraft(t.displayNarrative ?? t.narrative);
                            }}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                              <path d="m15 5 4 4" />
                            </svg>
                          </button>
                        ) : (
                          <>
                            <button
                              className="btn btn-xs btn-primary"
                              onClick={async () => {
                                const ok = await callTool('story_app_edit_turn', {
                                  turnId: t.turnId,
                                  narrative: editingDraft,
                                });
                                if (ok) {
                                  setEditingTurnId(null);
                                  setStatusMsg(`已保存第 #${t.index} 楼修改`);
                                  const msgIdx = storedChat.findIndex(
                                    (row) => !row.is_user && (row as { tavernTurnIndex?: number }).tavernTurnIndex === t.index,
                                  );
                                  const messageId = msgIdx >= 0 ? msgIdx : Math.max(0, storedChat.length - 1);
                                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [messageId]);
                                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [messageId]);
                                }
                              }}
                            >
                              保存
                            </button>
                            <button
                              className="btn btn-xs"
                              onClick={() => setEditingTurnId(null)}
                            >
                              取消
                            </button>
                          </>
                        )}
                        <button
                          className="btn btn-xs"
                          onClick={async () => {
                            const ok = await callTool('story_app_rollback_turn', {
                              turnId: t.turnId,
                              inclusive: true,
                            });
                            if (ok) setStatusMsg(`已保留至第 #${t.index} 楼（可点分支续写）`);
                          }}
                        >
                          保留至此
                        </button>
                        <button
                          className="btn btn-xs btn-danger"
                          disabled={!canMessage || rollingBack || Boolean(pendingSend)}
                          title={canMessage ? '撤回本楼及后续楼层，把本楼原指令填回输入框' : '在已绑定对话的可写酒馆中重发'}
                          onClick={() => prepareReplay(t)}
                        >
                          重Roll
                        </button>
                      </div>
                    </div>
                    {isEditing ? (
                      <textarea
                        className="textarea"
                        style={{ minHeight: 110 }}
                        value={editingDraft}
                        onChange={(e) => setEditingDraft(e.target.value)}
                      />
                    ) : (
                      <StoryFloor
                        cardContext={floorCardContext}
                        turnId={t.turnId}
                        loadSnapshot={loadFloorSnapshot}
                        onApiProxy={handleApiProxy}
                        onHelperControl={handleHelperControl}
                        onExportFile={handleExportFile}
                        narrative={t.narrative}
                        displayNarrative={t.displayNarrative}
                        messageId={t.index}
                        depth={depth}
                        regexScripts={data.activeDisplayRegexScripts ?? []}
                        enableRegex={enableRegexBeautify}
                        proseBeautifierScripts={activeProseBeautifierScripts}
                        allowSandboxIframe={depth < Math.min(10, recent.fullEntries.length)}
                        unknownTagMode={unknownTagMode}
                        memorySummary={t.memorySummary}
                        memorySummaryDisplayMode={data.config.memoryPlugin?.summaryDisplayMode ?? 'fold'}
                        charName={activeCard?.name ?? '角色'}
                        userName={t.userName || data.config.legacyUserName || data.config.userName || 'User'}
                        statData={floorStatMap.get(t.turnId) ?? data.statData ?? {}}
                        scopedVariables={activeScopedVars}
                        storyTurns={turnsWithCachedStat}
                        worldbookNames={frontend?.worldbookNames}
                        charWorldbookName={activeCard?.charWorldbookName || frontend?.charWorldbookName}
                        onSendMessage={sendTextToChat}
                        onSetInput={(txt) => {
                          composerTextRef.current = txt;
                          setComposerText(txt);
                          setStatusMsg('已将选项填入下方输入框');
                        }}
                        onUpdateStatData={handleSilentStatUpdate}
                        onGetWorldbook={handleGetWorldbook}
                        onReplaceWorldbook={handleReplaceWorldbook}
                        onMutateMessages={handleMutateMessages}
                      />
                    )}
                  </div>}
                </React.Fragment>
              );
            })}

            {pendingSend && (
              <>
                <div className="user-bubble">
                  <span className="muted">{data.config.userName || 'User'}：</span>
                  {pendingSend}
                </div>
                <div className="story-paper">
                  <div className="muted">🕯️ {activeCard?.name ?? '角色'} 正在落笔构思中……（若主界面已回复完，可点右上角「刷新」）</div>
                  <button className="btn btn-xs" type="button" onClick={() => void restorePendingInput()}>
                    {submissionIdRef.current ? '取消等待并恢复输入' : '结束侧栏等待'}
                  </button>
                </div>
              </>
            )}

              </>
            )}
            {tab === 'chat' && <div ref={chatEndRef} />}
          </div>
        );
      })()}
      {tab === 'chat' && (
        <>
          <div id="send_form" className={`composer-dock${companionMode && mobileToolsOpen ? ' cm-tools-open' : ''}`}>
            <div id="qr--bar" className="script-shortcuts">
              {hostMountEnabled && (
                <button
                  type="button"
                  id="extensionsMenuButton"
                  className="btn btn-xs"
                  title="打开宿主扩展菜单 (#extensionsMenu)"
                  aria-expanded={extMenuOpen}
                  hidden={!extMenuHasItems}
                  style={extMenuHasItems ? undefined : { display: 'none' }}
                  onClick={() => setExtMenuOpen((v) => !v)}
                >
                  🧩 扩展菜单
                </button>
              )}
              {frontend?.helperScripts.flatMap(script => {
                if (!script.enabled || script.button?.enabled === false || !script.id) return [];
                const id = script.id;
                return (buttonOverrides.get(id) ?? script.button?.buttons ?? []).filter(button => button.visible).map((button, index) => (
                  <button key={JSON.stringify([id, button.name, index])} className="btn btn-xs" title={script.name}
                    disabled={!runtimeReady || Boolean(pendingSend) || sendingRef.current}
                    onClick={() => {
                      if (!runtimeReady || pendingSend || sendingRef.current) return;
                      runtimeRef.current?.clickButton(id, button.name);
                    }}>
                    {button.name}
                  </button>
                ));
              })}
            </div>
            {hostMountEnabled && (
              <div
                ref={extMenuRef}
                id="extensionsMenu"
                hidden={!extMenuOpen || !extMenuHasItems}
                style={{
                  display: extMenuOpen && extMenuHasItems ? 'flex' : 'none',
                  flexDirection: 'column',
                  gap: 4,
                  padding: '6px 8px',
                  marginBottom: 4,
                  borderRadius: 6,
                  border: '1px solid var(--border, rgba(128,128,128,.25))',
                  background: 'var(--bg-card, rgba(0,0,0,.06))',
                  maxHeight: 220,
                  overflowY: 'auto',
                }}
              />
            )}
            {generationReceipt?.scope === proxyScope && (
              <details className="muted">
                <summary>最近一次副模型返回 · {generationReceipt.status ? `HTTP ${generationReceipt.status}` : '转发工具未返回'} · {generationReceipt.time}</summary>
                <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{generationReceipt.excerpt || '没有可显示的模型回复正文。'}</div>
              </details>
            )}
            <div className="composer-row">
              {companionMode && (
                <button
                  type="button"
                  className={`cm-tools-toggle ${mobileToolsOpen ? 'is-open' : ''}`}
                  onClick={() => setMobileToolsOpen((v) => !v)}
                  title={mobileToolsOpen ? '收起工具栏' : '展开存档 / 重Roll / 模式工具栏'}
                  aria-label={mobileToolsOpen ? '收起工具栏' : '展开工具栏'}
                  aria-expanded={mobileToolsOpen}
                >
                  {mobileToolsOpen ? '✕' : '⚙'}
                </button>
              )}
              <textarea
                id="send_textarea"
                ref={composerRef}
                className="composer-input"
                rows={companionMode ? 1 : undefined}
                placeholder={
                  canMessage
                    ? companionMode
                      ? '输入对话或行动...'
                      : '请在本框内直接输入发送'
                    : readOnly
                      ? '只读预览中，重开面板并点「载入酒馆」即可编辑'
                      : '请从已有对话打开酒馆侧栏以发送消息'
                }
                value={composerText}
                disabled={!canMessage || rollingBack || updateFlowLocked}
                onChange={(e) => {
                  composerTextRef.current = e.target.value;
                  setComposerText(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    setMobileToolsOpen(false);
                    sendTextToChat(composerRef.current?.value ?? composerTextRef.current);
                  }
                }}
              />
              <button
                id="send_but"
                className="btn btn-primary composer-send"
                disabled={!canMessage || Boolean(pendingSend) || updateFlowLocked}
                style={{ opacity: composerText.trim() ? 1 : 0.65 }}
                onClick={() => {
                  setMobileToolsOpen(false);
                  sendTextToChat(composerRef.current?.value ?? composerTextRef.current);
                }}
              >
                发送
              </button>
            </div>

            <div className="composer-toolbar">
              <div className="composer-toolbar-group">
                {data.pendingSwipe && !pendingSend && !rollingBack && canMessage && (
                  <button className="btn composer-tool-btn" onClick={() => void swipeReply(-1)}>← 恢复原回复</button>
                )}
                {activeCard && (data.chatSlots?.length ?? 0) > 0 && (
                  <select
                    className="input composer-tool-select"
                    style={{ minWidth: 96 }}
                    value={data.activeChatSlot || 'default'}
                    disabled={Boolean(pendingSend)}
                    onChange={(e) =>
                      callTool('story_app_switch_chat_slot', { slotId: e.target.value }).then(() =>
                        setStatusMsg('已切换至选定存档'),
                      )
                    }
                    title="切换该角色卡的历史聊天存档（旧记录全部保留）"
                  >
                    {(data.chatSlots ?? []).map((slot) => (
                      <option key={slot.slotId} value={slot.slotId}>
                        {slot.label}
                      </option>
                    ))}
                  </select>
                )}
                {activeCard && (
                  <button
                    className="btn composer-tool-btn"
                    disabled={Boolean(pendingSend)}
                    onClick={async () => {
                      await callTool('story_app_new_chat_slot', {});
                      setStatusMsg('已开启新存档（旧记录完好保留，随时可在下拉栏切回）');
                    }}
                    title="保留旧聊天记录，新建一个干净存档并重置初始状态"
                  >
                    + 新存档
                  </button>
                )}
                {activeCard && (
                  <label
                    className={`btn composer-tool-btn${pendingSend ? ' is-disabled' : ''}`}
                    title="导入 SillyTavern 导出的 .jsonl 聊天记录（当前存档非空时自动创建新存档，绝不覆盖旧记录）"
                  >
                    导入ST记录
                    <input
                      type="file"
                      accept=".jsonl,application/x-ndjson,text/plain"
                      disabled={Boolean(pendingSend)}
                      style={{ display: 'none' }}
                      onChange={handleImportChatHistory}
                    />
                  </label>
                )}
                <button
                  className="btn composer-tool-btn"
                  disabled={!canMessage || rollingBack || Boolean(pendingSend) || (data.storyTurns?.length ?? 0) === 0}
                  onClick={() => prepareReplay(data.storyTurns.at(-1))}
                  title={canMessage ? '撤回最新一楼并将原指令填回输入框，按 Enter 重发' : '在已绑定对话的可写酒馆中重发'}
                >
                  {rollingBack ? '撤回中...' : '↻ 重Roll本楼'}
                </button>
              </div>

              <div className="composer-toolbar-group">
                <select
                  className="input composer-tool-select"
                  aria-label="写作子智能体类型"
                  value={data.config.directorSubagentType ?? 'story-writer'}
                  disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                  onChange={(e) => {
                    void handleSelectDirectorSubagent(e.target.value);
                  }}
                  title="切换写作子智能体（同步联动后台分析子体）：纯净默认版 / 加强破甲版 / 内置 self"
                >
                  <option value="story-writer">纯净子体</option>
                  <option value="story-writer-enhanced">加强破甲</option>
                  <option value="self">内置 self</option>
                </select>
                <select
                  className="input composer-tool-select"
                  aria-label="写手模型档位"
                  value={data.config.writerModel ?? 'inherit'}
                  disabled={
                    Boolean(pendingSend) ||
                    enhancedConfirmBusy ||
                    subagentSwitching ||
                    data.config.directorSubagentType === 'self'
                  }
                  onChange={(e) => {
                    void callTool('story_app_update_config', { writerModel: e.target.value });
                  }}
                  title="写手子智能体的模型档位：inherit 跟随主窗口模型（默认）；内置 self 始终跟随主窗口，不受此项影响"
                >
                  <option value="inherit">写手 · 跟随主窗</option>
                  <option value="pro">写手 · pro</option>
                  <option value="flash">写手 · flash</option>
                  <option value="flash_lite">写手 · flash_lite</option>
                </select>
                <button
                  className="btn composer-tool-btn"
                  disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                  onClick={() => {
                    const currentMax = data.config.writerLeaseMaxTurns ?? 8;
                    const nextMax = currentMax === 1 ? 8 : 1;
                    void callTool('story_app_update_config', { writerLeaseMaxTurns: nextMax });
                  }}
                  title={
                    (data.config.writerLeaseMaxTurns ?? 8) === 1
                      ? '当前已关闭写手复用（每轮新建干净写手）。点击开启跨轮复用（默认 8 轮，可在 设置 → 运行与存档 调整上限）'
                      : `当前已开启写手跨轮复用（上限 ${(data.config.writerLeaseMaxTurns ?? 8) === 0 ? '不限' : `${data.config.writerLeaseMaxTurns ?? 8} 轮`}）。点击关闭并切回每轮新建`
                  }
                >
                  {(data.config.writerLeaseMaxTurns ?? 8) === 1 ? '复用：关' : '复用：开'}
                </button>
                <button
                  className="btn composer-tool-btn"
                  onClick={() =>
                    callTool('story_app_update_config', {
                      enableRegexBeautify: !enableRegexBeautify,
                    })
                  }
                  title="切换全局、预设和角色卡的正则美化（已持久化）"
                >
                  {enableRegexBeautify ? '正则：开' : '正则：关'}
                </button>
              </div>
            </div>

            {!companionMode && (
              <div className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {statusMsg}
              </div>
            )}
          </div>
        </>
      )}
      {companionMode && <CompanionMobileToast message={statusMsg} />}

      <UserPersonas open={tab === 'personas'} request={requestPersonas} onSnapshot={onPersonaSnapshot}
        refresh={personaRefresh} pending={Boolean(pendingSend)} />

      {tab !== 'chat' && tab !== 'personas' && (
        <div className="main-scroll">
          {tab === 'cards' && (
            <div className="card-box">
              <div className="row">
                <strong>角色卡库（PNG V2/V3 & JSON）</strong>
                <label className="btn btn-primary">
                  + 导入
                  <input type="file" accept=".png,.json" hidden onChange={handleCardUpload} />
                </label>
              </div>
              <div className="muted">
                💡 在对话中发送 <code>/rp</code> 即可绑定单窗口导演模式（也可选择{' '}
                <strong>story-director</strong>
                ），在此一键切卡即刻生效。
              </div>
              <CharacterCardLibrary
                key={cardLibraryEpoch}
                cards={data.cards}
                avatarRefresh={cardAvatarRefresh}
                activeId={data.config.activeCardId}
                activateDisabled={regexBusy || Boolean(pendingSend)}
                deleteDisabled={regexBusy}
                replaceDisabled={regexBusy || Boolean(pendingSend)}
                loadAvatars={loadCardAvatars}
                requestFavorites={requestCardFavorites}
                onSelect={(id) => void callTool('story_app_update_config', { activeCardId: id })}
                onReplace={(id, name, file) => void handleCardReplace(id, name, file)}
                onDelete={(id) => void callTool('story_app_delete_asset', { kind: 'card', id })}
              />

              {activeCard && renderRegexManager(
                `角色卡正则脚本（${activeCard.name}）`,
                { scope: 'card', targetId: activeCard.id },
                activeCard.regexRevision,
                activeCard.regexScripts,
              )}

              {activeCard && activeCard.helperScripts && activeCard.helperScripts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    className="section-header"
                    onClick={() => setShowCardHelperList((v) => !v)}
                  >
                    <span>
                      {showCardHelperList ? '▾' : '▸'} 角色卡助手脚本（{activeCard.name}）
                    </span>
                    <span className="muted">
                      {activeCard.helperScripts.filter((s) => s.enabled).length}/{activeCard.helperScripts.length}
                    </span>
                  </div>
                  {showCardHelperList && (
                    <div className="st-prompt-list">
                      {activeCard.helperScripts.map((s) => (
                        <div
                          key={s.index}
                          className={`st-prompt-row ${s.enabled ? '' : 'disabled'}`}
                        >
                          <div className="st-prompt-left">
                            <span className="st-star">⚙</span>
                            <span className="st-prompt-name" title={s.name}>
                              {s.name}
                            </span>
                            <span className="badge">{Math.max(1, Math.round(s.charLength / 1024))} KB</span>
                          </div>
                          <div className="st-prompt-right">
                            <label className="st-switch">
                              <input
                                type="checkbox"
                                checked={s.enabled}
                                onChange={(e) =>
                                  callTool('story_app_toggle_card_helper', {
                                    cardId: activeCard.id,
                                    index: s.index,
                                    enabled: e.target.checked,
                                  })
                                }
                              />
                              <span className="st-slider" />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'presets' && (
            <div className="card-box">
              <div className="row">
                <strong>社区预设（Prompt Manager）</strong>
                <label className="btn btn-primary">
                  + 导入 JSON
                  <input type="file" accept=".json" hidden disabled={regexBusy} onChange={handlePresetUpload} />
                </label>
              </div>
              {data.presets.length > 0 && (
                <div className="row">
                  <select
                    className="input"
                    value={data.config.activePresetId ?? ''}
                    disabled={regexBusy}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        activePresetId: e.target.value || null,
                      })
                    }
                  >
                    <option value="">（不使用预设，仅角色卡默认拼装）</option>
                    {data.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}（{p.prompts.length} 条 / 正则 {p.regexCount}）
                      </option>
                    ))}
                  </select>
                  {activePreset && (
                    <button
                      className="btn btn-danger"
                      disabled={regexBusy}
                      onClick={() => callTool('story_app_delete_asset', { kind: 'preset', id: activePreset.id })}
                    >
                      删
                    </button>
                  )}
                </div>
              )}

              {pendingRegexImport?.scope === 'preset' && !pendingRegexImport.targetId && !activePreset && (
                <div className="regex-import-choice">
                  <div>已识别 <strong>{pendingRegexImport.fileName}</strong> 中的 {pendingRegexImport.count} 条正则。请先导入或激活一个预设，再选择导入方式。</div>
                  <div className="regex-manager-actions">
                    <button type="button" className="btn btn-xs" onClick={() => setPendingRegexImport(null)}>取消</button>
                  </div>
                </div>
              )}

              {renderRegexManager('全局正则脚本', { scope: 'global' }, data.globalRegexRevision, data.globalRegexScripts)}

              {data.globalHelperScripts && (
                <GlobalHelperManager
                  scripts={data.globalHelperScripts}
                  busy={regexBusy || !!data.panelPreview}
                  onImport={importGlobalHelpers}
                  onToggle={({ id, index }, enabled) => void runScriptMutation(async () => {
                    if (await callTool('story_app_toggle_global_helper', { id, index, enabled })) {
                      setStatusMsg(enabled ? '已启用全局助手。' : '已停用全局助手。');
                    }
                  })}
                  onDelete={({ id, index }) => void runScriptMutation(async () => {
                    if (await callTool('story_app_delete_global_helper', { id, index })) setStatusMsg('已移除全局助手。');
                  })}
                />
              )}

              {activePreset && (
                <>
                  <div className="muted">采样参数由 AGY 宿主托管。点击提示词名称可编辑正文。</div>

                  {renderRegexManager(
                    `预设正则脚本（${activePreset.name}）`,
                    { scope: 'preset', targetId: activePreset.id },
                    activePreset.regexRevision,
                    activePreset.regexScripts,
                  )}

                  {activePreset.helperScripts && activePreset.helperScripts.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div
                        className="section-header"
                        onClick={() => setShowPresetHelperList((v) => !v)}
                      >
                        <span>
                          {showPresetHelperList ? '▾' : '▸'} 预设助手脚本（Helper Scripts）
                        </span>
                        <span className="muted">
                          {activePreset.helperScripts.filter((s) => s.enabled).length}/{activePreset.helperScripts.length}
                        </span>
                      </div>
                      {showPresetHelperList && (
                        <div className="st-prompt-list">
                          {activePreset.helperScripts.map((s) => (
                            <div
                              key={s.index}
                              className={`st-prompt-row ${s.enabled ? '' : 'disabled'}`}
                            >
                              <div className="st-prompt-left">
                                <span className="st-star">⚙</span>
                                <span className="st-prompt-name" title={s.name}>
                                  {s.name}
                                </span>
                                <span className="badge">{Math.max(1, Math.round(s.charLength / 1024))} KB</span>
                              </div>
                              <div className="st-prompt-right">
                                <label className="st-switch">
                                  <input
                                    type="checkbox"
                                    checked={s.enabled}
                                    onChange={(e) =>
                                      callTool('story_app_toggle_preset_helper', {
                                        presetId: activePreset.id,
                                        index: s.index,
                                        enabled: e.target.checked,
                                      })
                                    }
                                  />
                                  <span className="st-slider" />
                                </label>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <input
                    className="input"
                    placeholder="搜索预设条目名称或 ID..."
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                  />
                  {groupedPresetSections.map((sec) => {
                    const collapsed = Boolean(collapsedSections[sec.id]);
                    const enabledInSec = sec.items.filter((i) => i.enabled).length;
                    return (
                      <div key={sec.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div
                          className="section-header"
                          onClick={() =>
                            setCollapsedSections((prev) => ({ ...prev, [sec.id]: !prev[sec.id] }))
                          }
                        >
                          <span>
                            {collapsed ? '▸' : '▾'} {sec.title}
                          </span>
                          <span className="muted">
                            {enabledInSec}/{sec.items.length}
                          </span>
                        </div>
                        {!collapsed && (
                          <div className="st-prompt-list">
                            {sec.items.map((item) => {
                              const estTokens =
                                item.charLength > 0 ? Math.max(1, Math.round(item.charLength / 2.5)) : 0;
                              const isEditingPrompt = editingPromptId === item.identifier;
                              return (
                                <div key={item.identifier}>
                                  <div className={`st-prompt-row ${item.enabled ? '' : 'disabled'}`}>
                                    <div
                                      className="st-prompt-left"
                                      style={{ cursor: item.marker ? 'default' : 'pointer' }}
                                      onClick={async () => {
                                        if (item.marker) return;
                                        if (isEditingPrompt) {
                                          setEditingPromptId(null);
                                          return;
                                        }
                                        const app = appRef.current;
                                        if (!app) return;
                                        const res = await callAppTool(app, 'story_app_get_preset_prompt', {
                                          presetId: activePreset.id,
                                          identifier: item.identifier,
                                        });
                                        const sc = res?.structuredContent as
                                          | { item?: { content: string; role: 'system' | 'user' | 'assistant' } }
                                          | undefined;
                                        if (sc?.item) {
                                          setEditingPromptId(item.identifier);
                                          setEditingPromptContent(sc.item.content);
                                          setEditingPromptRole(sc.item.role);
                                        }
                                      }}
                                    >
                                      <span className="st-star">{item.marker ? '▤' : '✳'}</span>
                                      <span className="st-prompt-name" title={item.identifier}>
                                        {item.name}
                                      </span>
                                      {item.marker ? <span className="badge">插槽</span> : null}
                                      {item.role !== 'system' ? <span className="badge">{item.role}</span> : null}
                                    </div>
                                    <div className="st-prompt-right">
                                      <label className="st-switch">
                                        <input
                                          type="checkbox"
                                          checked={item.enabled}
                                          onChange={(e) =>
                                            callTool('story_app_toggle_preset_prompt', {
                                              presetId: activePreset.id,
                                              identifier: item.identifier,
                                              enabled: e.target.checked,
                                            })
                                          }
                                        />
                                        <span className="st-slider" />
                                      </label>
                                      <span className="st-token-num">{estTokens > 0 ? estTokens : '-'}</span>
                                    </div>
                                  </div>
                                  {isEditingPrompt && (
                                    <div className="prompt-inline-editor">
                                      <div className="row">
                                        <span className="muted">角色（Role）</span>
                                        <select
                                          className="input"
                                          style={{ width: 120 }}
                                          value={editingPromptRole}
                                          onChange={(e) =>
                                            setEditingPromptRole(
                                              e.target.value as 'system' | 'user' | 'assistant',
                                            )
                                          }
                                        >
                                          <option value="system">system</option>
                                          <option value="user">user</option>
                                          <option value="assistant">assistant</option>
                                        </select>
                                      </div>
                                      <textarea
                                        className="textarea"
                                        style={{ minHeight: 120 }}
                                        value={editingPromptContent}
                                        onChange={(e) => setEditingPromptContent(e.target.value)}
                                      />
                                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                                        <button
                                          className="btn btn-xs"
                                          onClick={() => setEditingPromptId(null)}
                                        >
                                          取消
                                        </button>
                                        <button
                                          className="btn btn-xs btn-primary"
                                          onClick={async () => {
                                            const ok = await callTool('story_app_edit_preset_prompt', {
                                              presetId: activePreset.id,
                                              identifier: item.identifier,
                                              content: editingPromptContent,
                                              role: editingPromptRole,
                                            });
                                            if (ok) {
                                              setEditingPromptId(null);
                                              setStatusMsg(`已保存预设条目「${item.name}」`);
                                            }
                                          }}
                                        >
                                          保存条目
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {tab === 'lorebooks' && (
            <div className="card-box">
              <div className="row">
                <strong>世界书（World Info）</strong>
                <label className="btn btn-primary">
                  + 导入 JSON
                  <input type="file" accept=".json" hidden onChange={handleLorebookUpload} />
                </label>
              </div>
              <div className="row">
                <span className="muted">条目排序</span>
                <select
                  className="input"
                  aria-label="世界书条目排序"
                  style={{ width: 'auto', minWidth: 180 }}
                  value={effectiveWorldInfoSortOrder}
                  disabled={worldInfoSortLocked}
                  title={worldInfoSortLocked ? '已由助手脚本锁定排序方式' : undefined}
                  onChange={(e) => {
                    const next = normalizeWorldInfoSortOrder(e.target.value);
                    setWorldInfoSortOrder(next);
                    try {
                      window.localStorage.setItem('tavern:worldInfoSortOrder', next);
                    } catch {
                      // ignore storage errors
                    }
                  }}
                >
                  {WORLD_INFO_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {worldInfoSortLocked && (
                  <span className="badge" title="当前排序模式已由活跃助手脚本通过 #world_info_sort_order 桥接锁定">
                    脚本已锁定
                  </span>
                )}
              </div>
              <div className="row">
                <span className="muted">AGY 冷却去重窗口（轮）</span>
                <input
                  type="number"
                  className="input"
                  style={{ width: 80 }}
                  min={0}
                  max={100}
                  value={data.config.cooldownTurns}
                  onChange={(e) =>
                    callTool('story_app_update_config', {
                      cooldownTurns: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
              {activeCard && activeCard.hasEmbeddedLorebook && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button
                    type="button"
                    className="section-header"
                    aria-expanded={showEmbeddedLore}
                    disabled={activeEmbeddedEdit?.locked}
                    onClick={() => {
                      setShowEmbeddedLore(value => !value);
                      setEditingEmbeddedLore(null);
                    }}
                  >
                    <span>
                      {showEmbeddedLore ? '▾' : '▸'} 角色卡自带世界书：{activeCard.embeddedLorebookName || activeCard.name}
                    </span>
                    <span className="muted">
                      {(activeCard.embeddedLorebookEntries ?? []).filter((e) => e.enabled).length}/{activeCard.embeddedLorebookCount}
                    </span>
                  </button>
                  {showEmbeddedLore && (
                    <div className="st-prompt-list">
                      {sortWorldInfoItems(
                        activeCard.embeddedLorebookEntries ?? [],
                        effectiveWorldInfoSortOrder,
                        (entry) => ({
                          uid: entry.uid,
                          order: entry.order,
                          comment: entry.comment,
                          displayIndex: entry.displayIndex,
                        }),
                      ).map(entry => {
                        const entryKey = entry.entryKey ?? entry.uid;
                        const entryName = entry.comment || `词条 #${entry.uid}`;
                        const selected = activeEmbeddedEdit?.entryKey === entryKey;
                        const target = { embeddedCardId: activeCard.id, entryKey };
                        return (
                          <div key={entryKey}>
                            <div className={`st-prompt-row${entry.enabled ? '' : ' disabled'}`}>
                              <button
                                type="button"
                                className="st-prompt-left worldbook-disclosure"
                                aria-label={`${selected ? '收起' : '编辑'} ${entryName}`}
                                aria-expanded={selected}
                                aria-controls={selected ? embeddedEditorId : undefined}
                                disabled={activeEmbeddedEdit?.locked}
                                onClick={() => setEditingEmbeddedLore(current => {
                                  if (current?.cardId === activeCard.id && current.locked) return current;
                                  return selected ? null : { cardId: activeCard.id, entryKey, locked: false };
                                })}
                              >
                                <span className="st-star" aria-hidden="true">{entry.constant ? '📌' : '🔑'}</span>
                                <span className="worldbook-disclosure-text">
                                  <span className="st-prompt-name" title={entryName}>{entryName}</span>
                                  <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {entry.constant ? '常驻词条（开局自动注入）' : `关键词：${entry.keys.slice(0, 4).join('、') || '无'}`}
                                  </span>
                                </span>
                                <span className="muted" aria-hidden="true" style={{ marginInlineStart: 'auto', flexShrink: 0 }}>{selected ? '收起' : '编辑'}</span>
                              </button>
                              <div className="st-prompt-right">
                                <label className="st-switch">
                                  <input
                                    type="checkbox"
                                    aria-label={`启用词条 ${entryName}`}
                                    checked={entry.enabled}
                                    disabled={selected}
                                    onChange={event => callTool('story_app_toggle_card_lore_entry', {
                                      cardId: activeCard.id, uid: entry.uid, entryKey, enabled: event.currentTarget.checked,
                                    })}
                                  />
                                  <span className="st-slider" />
                                </label>
                              </div>
                            </div>
                            {selected && (
                              <EmbeddedWorldbookEntryEditor
                                key={`${activeCard.id}:${entryKey}`}
                                id={embeddedEditorId}
                                entryKey={entryKey}
                                load={() => loadEditableWorldbook(target)}
                                save={(document, revision) => saveEmbeddedWorldbookEntry(activeCard, entryKey, document, revision)}
                                onClose={() => setEditingEmbeddedLore(null)}
                                onDraftStateChange={locked => setEditingEmbeddedLore(current => current?.cardId === activeCard.id &&
                                  current.entryKey === entryKey && current.locked !== locked ? { ...current, locked } : current)}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {data.lorebooks.length === 0 && !activeCard?.hasEmbeddedLorebook && (
                <div className="muted">暂未导入外部世界书（角色卡内嵌的 character_book 会自动生效）。</div>
              )}
              {data.lorebooks.map((book) => {
                const active = data.config.activeLorebookIds.includes(book.id);
                return (
                  <ExternalWorldbookEditor
                    key={book.id}
                    bookName={book.name}
                    summary={`共 ${book.entryCount} 条 · 常驻 ${book.constantCount} 条 · 深度 ${book.scanDepth}`}
                    active={active}
                    sortOrder={effectiveWorldInfoSortOrder}
                    open={openExternalBookId === book.id}
                    onToggle={() => setOpenExternalBookId(id => id === book.id ? null : book.id)}
                    load={() => loadEditableWorldbook({ bookId: book.id })}
                    save={(document, revision) => saveExternalWorldbook(book, document, revision)}
                  >
                    <label className="st-switch">
                      <input
                        type="checkbox"
                        aria-label={`启用世界书 ${book.name}`}
                        checked={active}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...data.config.activeLorebookIds, book.id]
                            : data.config.activeLorebookIds.filter((x) => x !== book.id);
                          callTool('story_app_update_config', { activeLorebookIds: next });
                        }}
                      />
                      <span className="st-slider" />
                    </label>
                    <button
                      className="btn btn-danger"
                      onClick={() => callTool('story_app_delete_asset', { kind: 'lorebook', id: book.id })}
                    >
                      删
                    </button>
                  </ExternalWorldbookEditor>
                );
              })}
            </div>
          )}

          {tab === 'memory' && (() => {
            const memCfg = resolveMemoryPluginConfig(data.config.memoryPlugin);
            const turns = data.storyTurns ?? [];
            const split = splitTurnsByRecentFloors(turns, memCfg.recentFullFloors);
            const summarizedIds = new Set(split.summarizedTurns.map((t) => t.turnId));
            const summarizedWithText = turns.filter((t) => Boolean(t.memorySummary?.trim())).length;
            const tableDbEnabled = Boolean(data.tableDbStatus?.config.enabled);
            const plotActive = Boolean(data.tableDbStatus?.plotPlannerEffectivelyActive);

            const patchMemory = (patch: Partial<MemoryPluginConfig>, msg?: string) =>
              callTool('story_app_update_config', { memoryPlugin: patch }).then(() => {
                if (msg) setStatusMsg(msg);
              });

            const updateTableDbConfig = async (payload: Record<string, unknown>, msg?: string) => {
              const app = appRef.current;
              if (!app) return;
              const res = await callAppTool(app, 'story_app_update_table_db_config', payload);
              const sc = res?.structuredContent as
                | { tableDbStatus?: TableDatabaseStatusSummary; analyzerStatus?: AnalyzerStatusSummary }
                | undefined;
              if (sc?.tableDbStatus || sc?.analyzerStatus) {
                setData((prev) =>
                  prev
                    ? {
                        ...prev,
                        ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                        ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                        ...(payload.enableDirectorMode ? { config: { ...prev.config, directorMode: true } } : {}),
                      }
                    : prev,
                );
              }
              setStatusMsg(msg || (res?.isError ? '配置保存失败' : '记忆库/规划配置已保存'));
            };

            // 周期档案分析（上层动态档案）并入「结构化数据库」栏，与底层表库共用同一套状态/执行器。
            const saveAnalyzerConfig = async (payload: Record<string, unknown>) => {
              const app = appRef.current;
              if (!app) return;
              const res = await callAppTool(app, 'story_app_update_analyzer_config', payload);
              const sc = res?.structuredContent as
                | { analyzerStatus?: AnalyzerStatusSummary; tableDbStatus?: TableDatabaseStatusSummary }
                | undefined;
              if (sc?.analyzerStatus || sc?.tableDbStatus) {
                setData((prev) =>
                  prev
                    ? {
                        ...prev,
                        ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                        ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                      }
                    : prev,
                );
              }
              setStatusMsg(res?.isError ? '周期分析配置保存失败' : '周期分析配置已保存');
            };

            const fetchAnalyzerModels = async (params: { url?: string; apiKey?: string }) => {
              const app = appRef.current;
              if (!app) return [];
              const res = await callAppTool(
                app,
                'story_app_fetch_analyzer_models',
                params as Record<string, unknown>,
                { timeout: 35_000 },
              );
              const sc = res?.structuredContent as
                | { ok?: boolean; models?: string[]; error?: string }
                | undefined;
              setStatusMsg(
                sc?.ok
                  ? `已拉取 ${sc.models?.length ?? 0} 个可用模型`
                  : `拉取模型失败：${sc?.error || '请检查地址与密钥'}`,
              );
              return sc?.models ?? [];
            };

            // 共享后台执行器（执行器选择 / 子智能体档位 / 外部 API）放在「结构化记忆数据库」主卡片内。
            const executorSettingsNode = (
              <SharedExecutorSettings
                status={data.analyzerStatus}
                onSaveConfig={saveAnalyzerConfig}
                onFetchModels={fetchAnalyzerModels}
              />
            );

            const analyzerSettingsNode = (
              <PeriodicAnalyzerSettings
                status={data.analyzerStatus}
                onSaveConfig={saveAnalyzerConfig}
                onRunTasks={async (params) => {
                  if (pendingSend) {
                    setStatusMsg('当前正在落笔生成正文，请等本轮完成后再手动触发后台分析');
                    return;
                  }
                  if (updateFlowLocked) {
                    setStatusMsg('插件更新进行中，请等更新完成后再手动触发后台分析');
                    return;
                  }
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(
                    app,
                    'story_app_run_analyzer',
                    params as Record<string, unknown>,
                    { timeout: 185_000 },
                  );
                  const sc = res?.structuredContent as
                    | {
                        result?: {
                          ok?: boolean;
                          mode?: string;
                          summary?: string;
                          triggerPlaceholder?: string;
                        };
                        analyzerStatus?: AnalyzerStatusSummary;
                      }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  if (sc?.result?.ok && sc.result.mode === 'subagent' && sc.result.triggerPlaceholder) {
                    try {
                      await app.sendMessage({
                        role: 'user',
                        content: [{ type: 'text', text: sc.result.triggerPlaceholder }],
                      });
                      setStatusMsg(sc.result.summary || '已触发子智能体后台档案分析');
                    } catch {
                      setStatusMsg(
                        `${sc.result.summary || '已排队子智能体任务'}（请在主对话发送：${sc.result.triggerPlaceholder}）`,
                      );
                    }
                  } else {
                    setStatusMsg(sc?.result?.summary || (res?.isError ? '分析执行失败' : '分析执行完成'));
                  }
                }}
                onRollback={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_rollback_analyzer', {});
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  setStatusMsg(res?.isError ? '回滚失败：无可用快照' : '已回滚上一版动态档案快照');
                }}
                onUpdateEntry={async (params) => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(
                    app,
                    'story_app_update_analyzer_entry',
                    params as Record<string, unknown>,
                  );
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  setStatusMsg(params.deleteEntry ? '已删除动态档案条目' : '动态档案条目已更新');
                }}
                onRefresh={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_get_analyzer_status', {});
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                }}
                onEnableTableDb={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_update_table_db_config', {
                    tableDatabase: { enabled: true },
                  });
                  const sc = res?.structuredContent as
                    | { tableDbStatus?: TableDatabaseStatusSummary; analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.tableDbStatus || sc?.analyzerStatus) {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                            ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                          }
                        : prev,
                    );
                  }
                  setStatusMsg('已一键开启结构化记忆数据库');
                }}
              />
            );

            return (
              <>
                <div className="card-box" style={{ padding: '8px 10px' }}>
                  <div className="row-actions" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'window' ? 'btn-primary' : ''}`}
                      onClick={() => setMemorySubTab('window')}
                    >
                      🪟 滑动窗口与摘要{memCfg.enabled ? ' ●' : ''}
                    </button>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'table_db' ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setMemorySubTab('table_db');
                        const app = appRef.current;
                        if (app) {
                          void callAppTool(app, 'story_app_get_table_db_status', {}).then((res) => {
                            const sc = res?.structuredContent as
                              | { tableDbStatus?: TableDatabaseStatusSummary; analyzerStatus?: AnalyzerStatusSummary }
                              | undefined;
                            if (sc?.tableDbStatus || sc?.analyzerStatus) {
                              setData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                                      ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                                    }
                                  : prev,
                              );
                            }
                          });
                        }
                      }}
                    >
                      🗄️ 结构化数据库{tableDbEnabled || data.analyzerStatus?.config?.enabled ? ' ●' : ''}
                    </button>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'plot_planner' ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setMemorySubTab('plot_planner');
                        const app = appRef.current;
                        if (app && !data.tableDbStatus) {
                          void callAppTool(app, 'story_app_get_table_db_status', {}).then((res) => {
                            const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
                            if (sc?.tableDbStatus) {
                              setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                            }
                          });
                        }
                      }}
                    >
                      🎬 剧情导演（阶段目标）{plotActive ? ' ●' : ''}
                    </button>
                  </div>
                </div>

                {memorySubTab !== 'window' ? (
                  <div
                    style={
                      updateFlowLocked ? { pointerEvents: 'none', opacity: 0.55 } : undefined
                    }
                  >
                  <TableDatabaseSettings
                    mode={memorySubTab}
                    status={data.tableDbStatus}
                    onSaveConfig={(payload) => updateTableDbConfig(payload)}
                    onRunFill={async (targetSheetKeys) => {
                      if (pendingSend) {
                        setStatusMsg('当前正在落笔生成正文，请等本轮完成后再手动触发填表');
                        return;
                      }
                      if (updateFlowLocked) {
                        setStatusMsg('插件更新进行中，请等更新完成后再手动触发填表');
                        return;
                      }
                      const app = appRef.current;
                      if (!app) return;
                      const res = await callAppTool(
                        app,
                        'story_app_run_table_db',
                        { ...(targetSheetKeys ? { targetSheetKeys } : {}) },
                        { timeout: 185_000 },
                      );
                      const sc = res?.structuredContent as
                        | {
                            result?: {
                              ok?: boolean;
                              mode?: string;
                              summary?: string;
                              triggerPlaceholder?: string;
                            };
                            tableDbStatus?: TableDatabaseStatusSummary;
                          }
                        | undefined;
                      if (sc?.tableDbStatus) {
                        setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                      }
                      if (sc?.result?.ok && sc.result.mode === 'subagent' && sc.result.triggerPlaceholder) {
                        try {
                          await app.sendMessage({
                            role: 'user',
                            content: [{ type: 'text', text: sc.result.triggerPlaceholder }],
                          });
                        } catch {
                          // fallback: user can trigger manually
                        }
                      }
                      setStatusMsg(sc?.result?.summary || '填表任务已触发');
                    }}
                    onMutateRow={async (payload) => {
                      const app = appRef.current;
                      if (!app) return;
                      const res = await callAppTool(app, 'story_app_mutate_table_db_row', payload);
                      const sc = res?.structuredContent as
                        | { result?: { message?: string }; tableDbStatus?: TableDatabaseStatusSummary }
                        | undefined;
                      if (sc?.tableDbStatus) {
                        setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                      }
                      setStatusMsg(sc?.result?.message || '表格已更新');
                    }}
                    onImportTemplate={async (payload) => {
                      const app = appRef.current;
                      if (!app) return false;
                      const res = await callAppTool(app, 'story_app_import_table_db_template', payload);
                      const sc = res?.structuredContent as
                        | { result?: { ok?: boolean; templateName?: string; error?: string }; tableDbStatus?: TableDatabaseStatusSummary }
                        | undefined;
                      if (sc?.tableDbStatus) {
                        setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                      }
                      const ok = Boolean(!res?.isError && sc?.result?.ok);
                      setStatusMsg(
                        ok
                          ? `模板已应用：${sc?.result?.templateName}`
                          : (sc?.result?.error || '模板导入失败'),
                      );
                      return ok;
                    }}
                    onExportTemplate={async (includeDataRows) => {
                      const app = appRef.current;
                      if (!app) return null;
                      const res = await callAppTool(app, 'story_app_export_table_db_template', { includeDataRows });
                      const sc = res?.structuredContent as { json?: string } | undefined;
                      setStatusMsg('已导出 shujuku 兼容模板 JSON');
                      return sc?.json ?? null;
                    }}
                    onRefresh={async () => {
                      const app = appRef.current;
                      if (!app) return;
                      const res = await callAppTool(app, 'story_app_get_table_db_status', {});
                      const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
                      if (sc?.tableDbStatus) {
                        setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                      }
                    }}
                    afterOverview={memorySubTab === 'table_db' ? analyzerSettingsNode : undefined}
                    executorSection={memorySubTab === 'table_db' ? executorSettingsNode : undefined}
                  />
                  </div>
                ) : (
              <>
                <div className="card-box">
                  <div className="row" style={{ alignItems: 'center' }}>
                    <div>
                      <strong>🧠 滑动窗口与逐楼小总结（第一层记忆）</strong>
                      <div className="muted" style={{ marginTop: 2 }}>
                        发送上下文时仅最新 {memCfg.recentFullFloors} 楼喂完整正文，更早楼层每轮一行小总结。写手每轮在正文末尾附带小总结；结构化数据库是独立的第二层，不替代这一层。
                      </div>
                    </div>
                    <label className="st-switch" title="滑动窗口记忆开关">
                      <input
                        type="checkbox"
                        checked={memCfg.enabled}
                        onChange={(e) => {
                          const enabled = e.currentTarget.checked;
                          void patchMemory(
                            { enabled },
                            enabled ? '滑动窗口记忆已开启' : '滑动窗口记忆已关闭（恢复全量历史）',
                          );
                        }}
                      />
                      <span className="st-slider" />
                    </label>
                  </div>

                  <div className="mem-stats-bar">
                    <span>
                      当前存档：<strong>{split.totalFloors}</strong> 楼（{turns.length} 轮）
                    </span>
                    <span>
                      全量正文窗口：<strong>{memCfg.enabled ? split.fullFloorCount : split.totalFloors}</strong> 楼
                    </span>
                    <span>
                      摘要压缩：<strong>{memCfg.enabled ? split.summarizedFloorCount : 0}</strong> 楼
                    </span>
                    <span>
                      已有小总结：<strong>{summarizedWithText}/{turns.length}</strong> 轮
                    </span>
                  </div>
                </div>

                <div className="card-box">
                  <div className="row" style={{ alignItems: 'center', marginBottom: 8 }}>
                    <div>
                      <strong>完整正文保留楼层数</strong>
                      <div className="muted">
                        玩家输入与 AI 正文各算 1 楼（例如 10 楼 = 最近 5 轮完整对话）
                      </div>
                    </div>
                    <div className="row-actions" style={{ alignItems: 'center', gap: 6 }}>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        className="input"
                        style={{ width: 72, textAlign: 'center', padding: '4px 6px' }}
                        value={recentFloorsDraft}
                        onChange={(e) => setRecentFloorsDraft(e.target.value)}
                        onBlur={() => {
                          const v = parseInt(recentFloorsDraft, 10);
                          if (Number.isFinite(v)) {
                            const clamped = Math.max(1, Math.min(200, v));
                            setRecentFloorsDraft(String(clamped));
                            if (clamped !== memCfg.recentFullFloors) {
                              patchMemory({ recentFullFloors: clamped }, `完整正文窗口已设为最新 ${clamped} 楼`);
                            }
                          } else {
                            setRecentFloorsDraft(String(memCfg.recentFullFloors));
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                      />
                      <span className="muted">楼</span>
                    </div>
                  </div>
                  <div className="row-actions" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                    {[6, 7, 8, 10, 12, 16, 20].map((n) => (
                      <button
                        key={n}
                        className={`btn btn-xs ${memCfg.recentFullFloors === n ? 'btn-primary' : ''}`}
                        onClick={() => patchMemory({ recentFullFloors: n }, `完整正文窗口已设为最新 ${n} 楼`)}
                      >
                        {n} 楼
                      </button>
                    ))}
                  </div>

                  <div className="row" style={{ alignItems: 'center', marginBottom: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                    <div>
                      <strong>小总结目标字数</strong>
                      <div className="muted">提示词中建议模型每轮总结的字数（默认 200 字）</div>
                    </div>
                    <div className="row-actions" style={{ alignItems: 'center', gap: 6 }}>
                      {[120, 200, 300].map((len) => (
                        <button
                          key={len}
                          className={`btn btn-xs ${memCfg.summaryLengthHint === len ? 'btn-primary' : ''}`}
                          onClick={() => patchMemory({ summaryLengthHint: len })}
                        >
                          {len}字
                        </button>
                      ))}
                      <input
                        type="number"
                        min={50}
                        max={800}
                        step={20}
                        className="input"
                        style={{ width: 68, textAlign: 'center', padding: '4px 6px' }}
                        value={summaryLengthDraft}
                        onChange={(e) => setSummaryLengthDraft(e.target.value)}
                        onBlur={() => {
                          const v = parseInt(summaryLengthDraft, 10);
                          if (Number.isFinite(v)) {
                            const clamped = Math.max(50, Math.min(800, v));
                            setSummaryLengthDraft(String(clamped));
                            if (clamped !== memCfg.summaryLengthHint) {
                              patchMemory({ summaryLengthHint: clamped });
                            }
                          } else {
                            setSummaryLengthDraft(String(memCfg.summaryLengthHint));
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                      />
                    </div>
                  </div>

                  <div className="row" style={{ alignItems: 'center', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                    <div>
                      <strong>正文阅读器内显示方式</strong>
                      <div className="muted">控制每楼末尾 <code>&lt;memory_summary&gt;</code> 在正文区的展示</div>
                    </div>
                    <div className="row-actions" style={{ gap: 6 }}>
                      <button
                        className={`btn btn-xs ${memCfg.summaryDisplayMode !== 'hide' ? 'btn-primary' : ''}`}
                        onClick={() => patchMemory({ summaryDisplayMode: 'fold' })}
                      >
                        折叠小条
                      </button>
                      <button
                        className={`btn btn-xs ${memCfg.summaryDisplayMode === 'hide' ? 'btn-primary' : ''}`}
                        onClick={() => patchMemory({ summaryDisplayMode: 'hide' })}
                      >
                        正文内隐藏
                      </button>
                    </div>
                  </div>

                  <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                    <div className="row" style={{ alignItems: 'center', marginBottom: 4 }}>
                      <strong>自定义摘要提示词（可选）</strong>
                      <button
                        className="btn btn-xs btn-primary"
                        onClick={() =>
                          patchMemory({ customPrompt: memoryPromptDraft }, '记忆摘要提示词已保存')
                        }
                      >
                        保存提示词
                      </button>
                    </div>
                    <div className="muted" style={{ marginBottom: 6 }}>
                      留空将使用内置标准中文约束（支持 <code>{'{{length}}'}</code> 占位符引用目标字数）。
                    </div>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 68 }}
                      placeholder="留空则使用内置标准约束：要求模型在每轮末尾输出约 {{length}} 字的 <memory_summary>...</memory_summary> 客观剧情小总结。"
                      value={memoryPromptDraft}
                      onChange={(e) => setMemoryPromptDraft(e.target.value)}
                    />
                  </div>
                </div>

                <div className="card-box">
                  <div className="row" style={{ alignItems: 'center', marginBottom: 8 }}>
                    <strong>📜 逐楼记忆时间线（{turns.length} 轮）</strong>
                    <span className="muted">可手动修改或为历史旧楼补写小总结</span>
                  </div>
                  {turns.length === 0 ? (
                    <div className="muted">当前存档还没有楼层记录，开始演绎后每轮摘要会自动汇总在这里。</div>
                  ) : (
                    <div className="mem-timeline">
                      {turns.map((t) => {
                        const isCompressed = memCfg.enabled && summarizedIds.has(t.turnId);
                        const isEditingMem = editingSummaryTurnId === t.turnId;
                        return (
                          <div key={t.turnId} className="mem-turn-item">
                            <div className="row" style={{ alignItems: 'center', marginBottom: 4 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <strong>#{t.index}</strong>
                                <span className={`mem-badge ${isCompressed ? 'compressed' : 'full'}`}>
                                  {isCompressed ? '已摘要压缩' : '全量正文窗口'}
                                </span>
                                {!t.memorySummary?.trim() && (
                                  <span className="mem-badge missing">待补写（自动摘录降级）</span>
                                )}
                              </div>
                              <div className="row-actions" style={{ gap: 4 }}>
                                {isEditingMem ? (
                                  <>
                                    <button
                                      className="btn btn-xs btn-primary"
                                      onClick={async () => {
                                        const ok = await callTool('story_app_edit_turn_summary', {
                                          turnId: t.turnId,
                                          memorySummary: editingSummaryDraft,
                                        });
                                        if (ok) {
                                          setEditingSummaryTurnId(null);
                                          setStatusMsg(`已保存第 #${t.index} 楼记忆摘要`);
                                        }
                                      }}
                                    >
                                      保存
                                    </button>
                                    <button
                                      className="btn btn-xs"
                                      onClick={() => setEditingSummaryTurnId(null)}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    className="btn btn-xs"
                                    onClick={() => {
                                      setEditingSummaryTurnId(t.turnId);
                                      setEditingSummaryDraft(t.memorySummary ?? '');
                                    }}
                                  >
                                    {t.memorySummary?.trim() ? '编辑' : '补写'}
                                  </button>
                                )}
                              </div>
                            </div>
                            {isEditingMem ? (
                              <textarea
                                className="textarea"
                                style={{ minHeight: 72 }}
                                placeholder="输入本楼约 200 字客观剧情小总结..."
                                value={editingSummaryDraft}
                                onChange={(e) => setEditingSummaryDraft(e.target.value)}
                              />
                            ) : (
                              <div className="mem-turn-text">
                                {t.memorySummary?.trim() || (
                                  <span className="muted">
                                    暂无独立摘要；超出全量窗口时将自动截取本楼精简要点喂给模型。
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
                )}
              </>
            );
          })()}

          {tab === 'state' && (
            <>
              <div className="card-box" style={{ padding: '8px 10px' }}>
                <div className="row-actions" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button
                    className={`btn btn-xs ${stateSubTab === 'overview' ? 'btn-primary' : ''}`}
                    onClick={() => setStateSubTab('overview')}
                  >
                    📊 状态总览
                  </button>
                  <button
                    className={`btn btn-xs ${stateSubTab === 'appearance' ? 'btn-primary' : ''}`}
                    onClick={() => setStateSubTab('appearance')}
                  >
                    🎨 外观与阅读
                  </button>
                  <button
                    className={`btn btn-xs ${stateSubTab === 'text' ? 'btn-primary' : ''}`}
                    onClick={() => setStateSubTab('text')}
                  >
                    🧹 文本处理{data.config.sensitiveWordFilter?.enabled || data.config.promptPadding?.enabled ? ' ●' : ''}
                  </button>
                  <button
                    className={`btn btn-xs ${stateSubTab === 'runtime' ? 'btn-primary' : ''}`}
                    onClick={() => setStateSubTab('runtime')}
                  >
                    🧠 运行与存档
                  </button>
                  {!companionMode && (
                    <button
                      className={`btn btn-xs ${stateSubTab === 'extensions' ? 'btn-primary' : ''}`}
                      onClick={() => setStateSubTab('extensions')}
                    >
                      🧩 扩展与插件{hostMountEnabled ? ' ●' : ''}
                    </button>
                  )}
                  <button
                    className={`btn btn-xs ${stateSubTab === 'connect' ? 'btn-primary' : ''}`}
                    onClick={() => setStateSubTab('connect')}
                  >
                    🔌 外部连接{data.config.imBridge?.enabled ? ' ●' : ''}
                  </button>
                  {!companionMode && (
                    <button
                      className={`btn btn-xs ${stateSubTab === 'about' ? 'btn-primary' : ''}`}
                      onClick={() => setStateSubTab('about')}
                    >
                      🔄 关于与更新
                    </button>
                  )}
                </div>
              </div>

              {stateSubTab === 'overview' && (
                <>
              {needsFrontend && (
                frontend ? (
                  <TavernFrontendHost
                    onApiProxy={handleApiProxy}
                    onHelperControl={handleHelperControl}
                    onExportFile={handleExportFile}
                    presetNames={presetNames}
                    activePresetName={activePresetName}
                    chatSlot={data.activeChatSlot}
                    activeGreetingIndex={greetingIndex}
                    frontend={frontend}
                    helperRuntimeReady={runtimeReady}
                    onRestartHelperRuntime={() => {
                      setRuntimeRevision((r) => r + 1);
                      setStatusMsg('已重启后台脚本运行环境');
                    }}
                    statData={data.statData ?? {}}
                    scopedVariables={activeScopedVars}
                    userName={data.config.userName || 'User'}
                    storyTurns={turnsWithCachedStat}
                    regexScripts={data.activeDisplayRegexScripts ?? []}
                    onSendSlashOrMessage={(txt) => sendTextToChat(txt)}
                    onUpdateStatData={handleSilentStatUpdate}
                    onGetWorldbook={handleGetWorldbook}
                    onReplaceWorldbook={handleReplaceWorldbook}
                    onMutateMessages={handleMutateMessages}
                    onScriptError={handleScriptError}
                  />
                ) : (
                  <div className="card-box">
                    <div className="row">
                      <div>
                        <strong>正在加载前端资源与助手脚本</strong>
                        <div className="muted">如果长时间没有响应，可重新加载。</div>
                      </div>
                      <button className="btn btn-primary" onClick={() => setFrontendRetry(n => n + 1)}>
                        重新加载
                      </button>
                    </div>
                  </div>
                )
              )}

              {scriptErrors.length > 0 && (
                <div className="card-box">
                  <details>
                    <summary className="row" style={{ cursor: 'pointer' }}>
                      <strong>⚠️ 助手脚本运行异常 ({scriptErrors.length})</strong>
                      <button
                        className="btn btn-xs"
                        onClick={(e) => {
                          e.preventDefault();
                          setScriptErrors([]);
                        }}
                      >
                        清空
                      </button>
                    </summary>
                    <div className="muted" style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5 }}>
                      {scriptErrors.map((err, idx) => (
                        <div key={idx} style={{ marginBottom: 4, wordBreak: 'break-word' }}>
                          <code>[{err.at}] {err.scriptName}</code>：{err.message}
                          {err.detail && (
                            <pre style={{ margin: '2px 0 0', padding: '4px 6px', fontSize: 11, opacity: 0.85, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: 'rgba(0,0,0,0.2)', borderRadius: 4 }}>
                              {err.detail}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                </div>
              )}

              <div className="card-box">
                <div className="row">
                  <strong>MVU 变量树（stat_data）</strong>
                  {mvuSchemaCount > 0 && (
                    <span className="badge">MVU Zod Schema 已就绪 ({mvuSchemaCount})</span>
                  )}
                </div>
                <MvuTreeView data={data.statData ?? {}} />
              </div>

              <div className="card-box">
                <strong>基础状态栏</strong>
                <div className="muted">时辰：{data.sessionState.timeOfDay || '未记录'} · 地点：{data.sessionState.location || '未记录'}</div>
                <div className="muted">情绪：{data.sessionState.mood || '未记录'} · 好感：{data.sessionState.affection}</div>
                <div className="muted">衣着：{data.sessionState.outfit || '未记录'}</div>
                {data.sessionState.inventory.length > 0 && (
                  <div className="muted">背包：{data.sessionState.inventory.join('、')}</div>
                )}
                {data.sessionState.summary && (
                  <div className="muted">摘要：{data.sessionState.summary}</div>
                )}
              </div>
                </>
              )}

              {stateSubTab === 'text' && (
                <>
              <SensitiveFilterSettings
                config={data.config.sensitiveWordFilter}
                onSave={async (patch, toast) => {
                  const ok = await callTool('story_app_update_config', {
                    sensitiveWordFilter: patch,
                  });
                  if (ok && toast) {
                    setStatusMsg(toast);
                  }
                }}
                onPreview={async (text, draftConfig) => {
                  const app = appRef.current;
                  if (!app) return null;
                  const res = await callAppTool(app, 'story_app_preview_sensitive_filter', {
                    text,
                    config: draftConfig,
                  });
                  const sc = res?.structuredContent as SensitiveFilterPreviewResult | undefined;
                  return sc ?? null;
                }}
              />

              <PromptPaddingSettings
                config={data.config.promptPadding}
                onSave={async (patch, toast) => {
                  const ok = await callTool('story_app_update_config', {
                    promptPadding: patch,
                  });
                  if (ok && toast) {
                    setStatusMsg(toast);
                  }
                }}
                onPreview={async (draftConfig) => {
                  const app = appRef.current;
                  if (!app) return null;
                  const res = await callAppTool(app, 'story_app_preview_prompt_padding', {
                    config: draftConfig,
                  });
                  const sc = res?.structuredContent as PromptPaddingPreviewResult | undefined;
                  return sc ?? null;
                }}
              />

              <RewriteSettings
                config={data.config.rewriteEngine}
                summary={data.rewriteSummary}
                onUpdateConfig={async (patch, toast) => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_rewrite_control', {
                    action: 'updateConfig',
                    ...patch,
                  });
                  const sc = res?.structuredContent as { config?: RewriteEngineSettings; summary?: RewriteSummary } | undefined;
                  if (!res?.isError && sc) {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            config: { ...prev.config, rewriteEngine: sc.config ?? prev.config.rewriteEngine },
                            rewriteSummary: sc.summary ?? prev.rewriteSummary,
                          }
                        : prev,
                    );
                    if (toast) setStatusMsg(toast);
                  }
                }}
                onImportRules={async (jsonText, filename) => {
                  const app = appRef.current;
                  if (!app) return;
                  try {
                    const res = await callAppTool(app, 'story_app_rewrite_control', {
                      action: 'importRules',
                      jsonText,
                    });
                    const sc = res?.structuredContent as { config?: RewriteEngineSettings; summary?: RewriteSummary } | undefined;
                    if (!res?.isError && sc?.summary) {
                      setData((prev) =>
                        prev
                          ? {
                              ...prev,
                              config: { ...prev.config, rewriteEngine: sc.config ?? prev.config.rewriteEngine },
                              rewriteSummary: sc.summary,
                            }
                          : prev,
                      );
                      setStatusMsg(`已导入词汇映射规则 ${filename}（${sc.summary.processorCount} 个处理器）`);
                    } else {
                      const errText = res?.content?.find((c) => c.type === 'text' && 'text' in c)?.text;
                      setStatusMsg(errText ? `导入词汇映射规则失败：${errText}` : '导入词汇映射规则失败，请确认文件为有效 JSON');
                    }
                  } catch (err) {
                    setStatusMsg(`导入词汇映射规则失败：${err instanceof Error ? err.message : String(err)}`);
                  }
                }}
                onApplyNow={async (scope) => {
                  const app = appRef.current;
                  if (!app) return;
                  try {
                    const res = await callAppTool(app, 'story_app_rewrite_control', {
                      action: scope === 'latest' ? 'applyLatestFloor' : 'applyAllFloors',
                    });
                    const sc = res?.structuredContent as { touchedFloors?: number; totalReplacements?: number } | undefined;
                    if (!res?.isError && sc) {
                      setStatusMsg(`词汇映射完成：净化 ${sc.touchedFloors ?? 0} 层，替换 ${sc.totalReplacements ?? 0} 处`);
                      await callTool('story_app_bootstrap', {});
                    } else {
                      const errText = res?.content?.find((c) => c.type === 'text' && 'text' in c)?.text;
                      setStatusMsg(errText ? `词汇映射执行失败：${errText}` : '词汇映射执行失败');
                    }
                  } catch (err) {
                    setStatusMsg(`词汇映射执行失败：${err instanceof Error ? err.message : String(err)}`);
                  }
                }}
              />
                </>
              )}

              {!companionMode && stateSubTab === 'extensions' && (
                <>
                  <div className="card-box">
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong>🧩 扩展与宿主挂载总开关</strong>
                      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {hostMountEnabled ? '已开启' : '已关闭'}
                        </span>
                        <label className="st-switch" title="扩展与宿主挂载总开关">
                          <input
                            type="checkbox"
                            checked={hostMountEnabled}
                            onChange={e => void callTool('story_app_update_config', { allowHostDomHelperMount: e.currentTarget.checked })}
                          />
                          <span className="st-slider" />
                        </label>
                      </div>
                    </div>
                    <div className="muted" style={{ marginTop: 6, lineHeight: 1.55 }}>
                      功能说明：一键控制原生 SillyTavern 前端扩展与角色卡助手脚本的宿主挂载能力（正文下方交互面板、扩展菜单与扩展设置槽）；关闭后将完全停用第三方扩展加载与宿主模块改写。
                    </div>
                    <div className="muted" style={{ marginTop: 4, lineHeight: 1.55 }}>
                      性能提示：开启本开关本身几乎无额外开销；实际内存与帧率占用取决于你启用的扩展数量及扩展自身的复杂度，不需要时可随时一键关闭。
                    </div>
                  </div>

                  <ManagedExtensionsSettings
                    extensions={data.managedExtensions ?? []}
                    hostMountEnabled={hostMountEnabled}
                    loadedIds={loadedManagedExtIds}
                    errors={managedExtErrors}
                    updateChecks={managedExtUpdateChecks}
                    busy={regexBusy || Boolean(data.panelPreview)}
                    onImportFiles={importManagedExtensions}
                    onInstallUrl={installManagedExtensionFromUrl}
                    onCheckUpdates={checkManagedExtensionUpdates}
                    onUpdateExtension={updateManagedExtension}
                    onUpdateAll={updateAllManagedExtensions}
                    onDelete={deleteManagedExtension}
                    onToggle={async (id, enabled) => {
                      const app = appRef.current;
                      if (!app) return;
                      clearManagedExtAttempted(id);
                      if (!enabled) {
                        removeManagedExtStyleTags(id);
                        setManagedExtErrors((prev) => {
                          if (!(id in prev)) return prev;
                          const next = { ...prev };
                          delete next[id];
                          return next;
                        });
                      }
                      const res = await callAppTool(app, 'story_app_managed_extension', {
                        action: 'toggle',
                        id,
                        enabled,
                      });
                      const sc = res?.structuredContent as { extensions?: ManagedExtensionInfo[] } | undefined;
                      if (!res?.isError && sc?.extensions) {
                        setData((prev) => (prev ? { ...prev, managedExtensions: sc.extensions } : prev));
                        setStatusMsg(enabled ? `已启用托管扩展 ${id}` : `已关闭托管扩展 ${id}（刷新侧栏后完全卸载）`);
                      } else {
                        const errText = res?.content?.find((c) => c.type === 'text' && 'text' in c)?.text;
                        setStatusMsg(errText ? `切换托管扩展失败：${errText}` : '切换托管扩展失败');
                      }
                    }}
                  />
                  {hostMountEnabled && (
                    <>
                      <div id="extensions_settings" />
                      <div id="extensions_settings2" />
                    </>
                  )}
                </>
              )}

              {stateSubTab === 'connect' && (
                <>
              <div className="card-box">
                <div className="row">
                  <span className="muted">允许卡片脚本与托管 ST 扩展转发自定义外部模型 API（对话 / 向量 / 重排，仅使用你自填的第三方接口，不消耗 AGY 额度）</span>
                  <label className="st-switch" title="允许卡片脚本与托管 ST 扩展转发自定义外部模型 API">
                    <input type="checkbox" checked={pendingProxySetting ?? Boolean(data.config.allowExternalApiProxy)}
                      disabled={pendingProxySetting !== null}
                      onChange={async e => {
                        const enabled = e.currentTarget.checked;
                        setPendingProxySetting(enabled);
                        try { await callTool('story_app_update_config', { allowExternalApiProxy: enabled }); }
                        finally { setPendingProxySetting(null); }
                      }} />
                    <span className="st-slider" />
                  </label>
                </div>
              </div>

              {!companionMode ? (
                <>
                  <CompanionWebSettings
                    config={data.config.companionWeb}
                    status={data.companionWebStatus}
                    relayAuthorized={relayAuthorized}
                    onSave={async (patch) => {
                      const ok = await callTool('story_app_update_companion_web', patch as Record<string, unknown>);
                      if (ok) {
                        setStatusMsg(
                          patch.enabled === false
                            ? '手机伴侣（PWA）服务已关闭'
                            : '手机伴侣（PWA）配置已更新',
                        );
                      }
                    }}
                    onRotateSecret={async () => {
                      const app = appRef.current;
                      if (!app) return;
                      const res = await callAppTool(app, 'story_app_rotate_companion_secret', {});
                      const sc = res?.structuredContent as
                        | { companionWebStatus?: CompanionWebStatusSummary }
                        | undefined;
                      if (sc?.companionWebStatus) {
                        setData((prev) =>
                          prev ? { ...prev, companionWebStatus: sc.companionWebStatus } : prev,
                        );
                      }
                      setStatusMsg('配对码已重置，旧设备登录会话已全部失效');
                    }}
                  />

                  <ImBridgeSettings
                    config={data.config.imBridge}
                    status={data.imBridgeStatus}
                    onSave={async (payload) => {
                      const ok = await callTool('story_app_update_im_bridge', payload as Record<string, unknown>);
                      if (ok) {
                        setStatusMsg('外部 IM 双向通道配置已保存');
                      }
                    }}
                    onTestSend={async () => {
                      const app = appRef.current;
                      if (!app) return;
                      const res = await callAppTool(app, 'story_app_im_test_send', {});
                      const sc = res?.structuredContent as
                        | { ok?: boolean; detail?: string; imBridgeStatus?: ImBridgeStatusSummary }
                        | undefined;
                      if (sc?.imBridgeStatus) {
                        setData((prev) => (prev ? { ...prev, imBridgeStatus: sc.imBridgeStatus } : prev));
                      }
                      setStatusMsg(sc?.detail ? `IM 测试：${sc.detail}` : res?.isError ? 'IM 测试发送失败' : 'IM 测试发送成功');
                    }}
                  />
                </>
              ) : (
                <div className="card-box">
                  <div className="muted">
                    手机伴侣连接、配对码与外部 IM 密钥配置仅支持在电脑端 Antigravity 侧边栏中修改。
                  </div>
                </div>
              )}
                </>
              )}

              {stateSubTab === 'about' && (
                <UpdateAboutCard
                  uiVersion={UI_VERSION}
                  versionInfo={data.versionInfo}
                  updateInfo={data.updateInfo}
                  channel={updateChannel}
                  autoCheckUpdates={data.config.autoCheckUpdates !== false}
                  checking={updateChecking}
                  statusText={updateStatusText}
                  install={updateInstall}
                  pendingSend={Boolean(pendingSend) || updateSubmitting}
                  companionMode={companionMode}
                  onChannelChange={(nextChannel) => {
                    void (async () => {
                      const ok = await callTool('story_app_update_config', {
                        updateChannel: nextChannel,
                      });
                      if (ok !== undefined) void refreshUpdateInfo(false);
                    })();
                  }}
                  onAutoCheckChange={(enabled) => {
                    void callTool('story_app_update_config', { autoCheckUpdates: enabled });
                  }}
                  onCheckNow={() => {
                    void refreshUpdateInfo(true);
                  }}
                  onUpdate={() => {
                    void startUpdateConfirm();
                  }}
                  onInstallReady={() => {
                    void installDownloadedUpdate();
                  }}
                  onDismiss={() => {
                    void dismissUpdateVersion();
                  }}
                  onRefreshActivity={() => {
                    void refreshUpdateActivity();
                  }}
                />
              )}

              {stateSubTab === 'appearance' && (
                <>
              <div className="card-box">
                <div className="row">
                  <strong>外观与页面尺寸</strong>
                  <button
                    className="btn btn-xs"
                    onClick={() => {
                      setDraftUiScale(null);
                      setDraftFontSize(null);
                      setDraftLineHeight(null);
                      callTool('story_app_update_config', {
                        uiScale: 100,
                        proseFontSize: 14,
                        proseLineHeight: 1.7,
                        maxReadingWidth: 0,
                      });
                    }}
                  >
                    恢复默认
                  </button>
                </div>
                <div className="row">
                  <span className="muted">页面整体缩放：{uiScale}%</span>
                  <input
                    type="range"
                    min={80}
                    max={130}
                    step={5}
                    value={uiScale}
                    onChange={(e) => setDraftUiScale(Number(e.target.value))}
                    onPointerUp={() => {
                      if (draftUiScale !== null) {
                        const val = draftUiScale;
                        setDraftUiScale(null);
                        callTool('story_app_update_config', { uiScale: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftUiScale !== null) {
                        const val = draftUiScale;
                        setDraftUiScale(null);
                        callTool('story_app_update_config', { uiScale: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">正文字号：{proseFontSize}px</span>
                  <input
                    type="range"
                    min={12}
                    max={22}
                    step={1}
                    value={proseFontSize}
                    onChange={(e) => setDraftFontSize(Number(e.target.value))}
                    onPointerUp={() => {
                      if (draftFontSize !== null) {
                        const val = draftFontSize;
                        setDraftFontSize(null);
                        callTool('story_app_update_config', { proseFontSize: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftFontSize !== null) {
                        const val = draftFontSize;
                        setDraftFontSize(null);
                        callTool('story_app_update_config', { proseFontSize: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">正文行距：{proseLineHeight.toFixed(1)}</span>
                  <input
                    type="range"
                    min={1.4}
                    max={2.2}
                    step={0.1}
                    value={proseLineHeight}
                    onChange={(e) => setDraftLineHeight(Number(Number(e.target.value).toFixed(1)))}
                    onPointerUp={() => {
                      if (draftLineHeight !== null) {
                        const val = draftLineHeight;
                        setDraftLineHeight(null);
                        callTool('story_app_update_config', { proseLineHeight: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftLineHeight !== null) {
                        const val = draftLineHeight;
                        setDraftLineHeight(null);
                        callTool('story_app_update_config', { proseLineHeight: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">阅读版心宽度</span>
                  <select
                    className="input"
                    style={{ width: 150 }}
                    value={maxReadingWidth}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        maxReadingWidth: Number(e.target.value),
                      })
                    }
                  >
                    <option value={0}>自适应全宽</option>
                    <option value={720}>书卷窄版 (720px)</option>
                    <option value={860}>书卷标准 (860px)</option>
                    <option value={1000}>书卷宽版 (1000px)</option>
                  </select>
                </div>
              </div>

              <div className="card-box">
                <div className="row">
                  <strong>作者注释（Author&apos;s Note）</strong>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(data.config.authorsNoteEnabled)}
                      onChange={(e) =>
                        callTool('story_app_update_config', {
                          authorsNoteEnabled: e.target.checked,
                        })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="muted">
                  不改角色卡或预设原文，随时注入短期导演提醒/文风微调（自动置于历史楼层末尾，支持宏与 EJS）。
                </div>
                <textarea
                  className="textarea"
                  placeholder="例如：接下来几轮保持舒缓温馨的日常互动节奏，重点刻画细节与眼神交流..."
                  value={authorsNoteDraft}
                  onChange={(e) => setAuthorsNoteDraft(e.target.value)}
                  onBlur={() =>
                    callTool('story_app_update_config', { authorsNote: authorsNoteDraft })
                  }
                />
              </div>

              <div className="card-box">
                <strong>剧情渲染与世界书设置</strong>
                <div className="row">
                  <span className="muted">启用预设/角色卡正则美化（持久化）</span>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={enableRegexBeautify}
                      onChange={(e) =>
                        callTool('story_app_update_config', {
                          enableRegexBeautify: e.target.checked,
                        })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="row">
                  <div>
                    <div>漏网未知标签兜底</div>
                    <div className="muted">
                      作者正则始终最先执行；仅当某自定义标签未被任何正则匹配时，按此策略兜底。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 130, flexShrink: 0 }}
                    value={unknownTagMode}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        unknownTagMode: e.target.value as 'fold' | 'keep' | 'hide',
                      })
                    }
                  >
                    <option value="fold">自动折叠（推荐）</option>
                    <option value="keep">原样保留</option>
                    <option value="hide">静默隐藏</option>
                  </select>
                </div>
                <div className="row">
                  <span className="muted">默认渲染最近楼层数（点击顶部按此步长加载更早楼层）</span>
                  <input
                    type="number"
                    className="input"
                    style={{ width: 72 }}
                    min={2}
                    max={200}
                    step={1}
                    value={visibleFloorLimitDraft}
                    onChange={(e) => setVisibleFloorLimitDraft(e.target.value)}
                    onBlur={() => {
                      const v = parseInt(visibleFloorLimitDraft, 10);
                      if (Number.isFinite(v)) {
                        const clamped = Math.max(2, Math.min(200, v));
                        setVisibleFloorLimitDraft(String(clamped));
                        if (clamped !== visibleFloorLimit) {
                          callTool('story_app_update_config', { visibleFloorLimit: clamped });
                        }
                      } else {
                        setVisibleFloorLimitDraft(String(visibleFloorLimit));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">世界书触发冷却回合（0 = 每次命中均触发）</span>
                  <input
                    type="number"
                    className="input"
                    style={{ width: 72 }}
                    min={0}
                    max={50}
                    value={data.config.cooldownTurns}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        cooldownTurns: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </div>
              </div>
                </>
              )}

              {stateSubTab === 'runtime' && (
                <>
              {activeCard && (data.chatSlots?.length ?? 0) > 0 && (
                <div className="card-box">
                  <div className="row">
                    <strong>多周目存档管理（{activeCard.name}）</strong>
                    <button
                      className="btn btn-xs btn-primary"
                      disabled={Boolean(pendingSend)}
                      onClick={async () => {
                        await callTool('story_app_new_chat_slot', {});
                        setStatusMsg('已开启新周目（旧周目记录完好保留）');
                      }}
                    >
                      + 开启新周目
                    </button>
                  </div>
                  {(data.chatSlots ?? []).map((slot) => {
                    const isCurrent = (data.activeChatSlot || 'default') === slot.slotId;
                    return (
                      <div key={slot.slotId} className="row">
                        <span className={isCurrent ? '' : 'muted'}>
                          {isCurrent ? '● ' : ''}
                          {slot.label}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {!isCurrent && (
                            <button
                              className="btn btn-xs"
                              disabled={Boolean(pendingSend)}
                              onClick={() =>
                                callTool('story_app_switch_chat_slot', { slotId: slot.slotId })
                              }
                            >
                              切换
                            </button>
                          )}
                          {slot.slotId !== 'default' && (
                            <button
                              className="btn btn-xs btn-danger"
                              onClick={() =>
                                callTool('story_app_delete_chat_slot', { slotId: slot.slotId })
                              }
                            >
                              删档
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="card-box">
                <strong>运行架构（单窗口导演模式）</strong>
                <div className="row">
                  <div>
                    <div>单窗口导演模式（已启用 · 推荐默认 Agent + <code>/rp</code>）</div>
                    <div className="muted">
                      主窗口零注入、不刷屏左侧列表；写手子智能体跨轮复用，只在用满轮数、上下文超限或故事上下文变更（换卡、换人设、改楼层、回滚）时才销毁重建。后台分析子智能体仍然用完即毁。
                    </div>
                  </div>
                  <span className="mem-badge full" style={{ flexShrink: 0 }}>
                    {data.config.directorSubagentType === 'self'
                      ? '内置 self'
                      : data.config.directorSubagentType === 'story-writer-enhanced'
                        ? '加强版子智能体'
                        : 'story-writer'}
                  </span>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>写作子智能体类型</div>
                    <div className="muted">
                      默认使用插件纯净子智能体 <code>story-writer</code>（无破甲词、无编程助手系统提示干扰）；可选切换为加强版子智能体（同步联动写作与后台分析子体）或内置 <code>self</code>。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 210, flexShrink: 0 }}
                    value={data.config.directorSubagentType ?? 'story-writer'}
                    disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                    onChange={(e) => {
                      void handleSelectDirectorSubagent(e.target.value);
                    }}
                  >
                    <option value="story-writer">插件 story-writer（默认 · 纯净隔离）</option>
                    <option value="story-writer-enhanced">插件 加强版子智能体（内置破甲词）</option>
                    <option value="self">内置 self（可选备选）</option>
                  </select>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>子智能体落盘方式</div>
                    <div className="muted">
                      默认使用「纯文本直出 + Stop 钩子自动落盘」：子智能体全程零工具调用，直接流式输出纯文本正文，由本地 Stop 钩子自动落盘至侧边栏再返回极简 1 行回执；也可随时切回经典 <code>story_commit_turn</code> 工具提交。跨轮复用的写手在两种方式下都同样有效。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 210, flexShrink: 0 }}
                    value={data.config.writerCommitMode ?? 'plain_text_stop_hook'}
                    disabled={Boolean(pendingSend)}
                    onChange={async (e) => {
                      const nextMode =
                        e.target.value === 'mcp_tool'
                          ? 'mcp_tool'
                          : 'plain_text_stop_hook';
                      const ok = await callTool('story_app_update_config', {
                        writerCommitMode: nextMode,
                      });
                      setStatusMsg(
                        ok
                          ? nextMode === 'plain_text_stop_hook'
                            ? '已切换为「纯文本直出 + Stop 钩子自动落盘」（默认 · 零工具调用）'
                            : '已切换为「MCP 工具提交（story_commit_turn）」'
                          : '切换子智能体落盘方式失败',
                      );
                    }}
                  >
                    <option value="plain_text_stop_hook">纯文本直出 + Stop 钩子自动落盘（默认 · 零工具调用）</option>
                    <option value="mcp_tool">MCP 工具提交（经典 · story_commit_turn）</option>
                  </select>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>写手模型档位</div>
                    <div className="muted">
                      传给 <code>invoke_subagent</code> 的 <code>Model</code>：默认 <code>inherit</code> 跟随主窗口所选模型；也可让写手单独用 <code>pro</code> / <code>flash</code> / <code>flash_lite</code>，主窗口保持轻量模型。内置 <code>self</code> 始终跟随主窗口，此项不生效。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 210, flexShrink: 0 }}
                    value={data.config.writerModel ?? 'inherit'}
                    disabled={
                      Boolean(pendingSend) ||
                      enhancedConfirmBusy ||
                      subagentSwitching ||
                      data.config.directorSubagentType === 'self'
                    }
                    onChange={(e) => {
                      void callTool('story_app_update_config', { writerModel: e.target.value });
                    }}
                  >
                    <option value="inherit">inherit（默认 · 跟随主窗口）</option>
                    <option value="pro">pro（强推理）</option>
                    <option value="flash">flash（轻量快速）</option>
                    <option value="flash_lite">flash_lite（极速低耗）</option>
                  </select>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>写手复用上限（轮）</div>
                    <div className="muted">
                      同一个写手子智能体最多连续服务多少轮。达到上限后，下一轮会销毁旧写手、重新派发一个干净写手（上下文全量重拼）。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 150, flexShrink: 0 }}
                    value={String(data.config.writerLeaseMaxTurns ?? 8)}
                    disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                    onChange={(e) => {
                      void callTool('story_app_update_config', { writerLeaseMaxTurns: Number(e.target.value) });
                    }}
                  >
                    <option value="1">关闭复用（每轮新建）</option>
                    <option value="2">2 轮</option>
                    <option value="4">4 轮</option>
                    <option value="8">8 轮（默认）</option>
                    <option value="16">16 轮</option>
                    <option value="32">32 轮</option>
                  </select>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>写手复用上限（上下文）</div>
                    <div className="muted">
                      写手子智能体的上下文占用上限（token）。达到上限后，下一轮同样销毁重建，避免上下文越滚越厚拖慢落笔。
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 150, flexShrink: 0 }}
                    value={String(data.config.writerLeaseMaxContextTokens ?? 100000)}
                    disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                    onChange={(e) => {
                      void callTool('story_app_update_config', {
                        writerLeaseMaxContextTokens: Number(e.target.value),
                      });
                    }}
                  >
                    <option value="50000">5 万 token</option>
                    <option value="100000">10 万 token（默认）</option>
                    <option value="200000">20 万 token</option>
                    <option value="400000">40 万 token</option>
                  </select>
                </div>
              </div>
                </>
              )}
            </>
          )}

          <div className="status-banner">{statusMsg}</div>
        </div>
      )}
    </div>
  );
}
