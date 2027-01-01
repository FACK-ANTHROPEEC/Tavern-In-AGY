// 桌面侧栏和 Companion 共用这个入口，负责初始化、组合页面和协调跨页状态。
// 新控件优先放在对应页面，跨页保留的状态可参考 settings/useSettingsDrafts.ts。
// 例如新增阅读操作，按钮放在 reader/ReaderToolbar.tsx，可用条件放在 reader/reader-controls.ts。
// 发送消息和恢复候选回复时，请复用 sendTextToChat 和 restoreSwipe，不要为新按钮另写一套流程。

import { syncCompletionSettings } from './completion-settings';
import { flushSync } from 'react-dom';
import { useScopedVariables } from './useScopedVariables';
import { useWorldbookBridge } from './useWorldbookBridge';
import { useExtensionSession, useManagedExtensions } from './useManagedExtensions';
import { createExtensionMacros } from './compat/extension-macros';
import { createExtensionPromptRegistry } from './compat/extension-prompts';
import { finishExtensionGeneration, hasGenerationListeners, waitForPreparation } from './compat/extension-generation';
import { beginExtensionCapture } from './compat/extension-effects';
import { BUILTIN_EXTENSION_NAMES } from './compat/extension-lifecycle';
import { useExtensionSettings } from './useExtensionSettings';
import { useExtensionHistory } from './compat/book-summaries';
import { useChatMetadata } from './useChatMetadata';
import { useHostModulePatch } from './useHostModulePatch';
import { useHelperControl } from './useHelperControl';
import { useSettingsDrafts } from './settings/useSettingsDrafts';
import { MemoryPanel, type MemoryTab } from './settings/MemoryPanel';
import { SettingsTabs, type SettingsTab } from './settings/SettingsTabs';
import { RuntimeDiagnostics } from './settings/RuntimeDiagnostics';
import { recordDiagnostic, recordGenerationStage, recordScriptFailure, updateDiagnosticInventory } from './runtime-diagnostics';
import { SettingsOverview } from './settings/SettingsOverview';
import { TextSettings } from './settings/TextSettings';
import { ConnectionSettings } from './settings/ConnectionSettings';
import { ExtensionSettings, ExtensionSettingsSlots } from './settings/ExtensionSettings';
import { AppearanceSettings } from './settings/AppearanceSettings';
import { RuntimeSettings } from './settings/RuntimeSettings';
import { CardsTab, useCardLibrary } from './library/CardsTab';
import { PresetsTab, usePresetEditor } from './library/PresetsTab';
import { WorldbooksTab, useWorldbookBrowser } from './library/WorldbooksTab';
import { useScriptLibrary } from './library/useScriptLibrary';
import {
  ST_POPUP_TYPE, ST_POPUP_RESULT, extractPopupMessageText, hostUuidv4, hostTranslateTag,
  createHostSlashCommandRegistry, ensureHostDomCompatShims, extractLatestImageUrls,
} from './host-compat';
import {
  UPLOAD_CHUNK_SIZE, CHAT_HISTORY_IMPORT_TIMEOUT_MS, normalizeAppToolTimeout,
  resolveImportedChatTurnCount, stageUploadTextWithApp,
} from './upload';
import { usePluginUpdate } from './usePluginUpdate';
import type {
  AppToolCall, BootstrapData, HistoryPage, LiveState, StoryTurnItem, TabKey, WaveOption,
} from './app-model';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App } from '@modelcontextprotocol/ext-apps';
import { readerArrowAction } from './reader-arrows';
import { ReaderStream } from './reader/ReaderStream';
import { chatSlotSummary } from '../core/chat-slots';
import { createMessageFormatter } from './compat/message-formatting';
import { useReaderScroll } from './reader/useReaderScroll';
import { ReaderExtensionMenu } from './reader/ReaderExtensionMenu';
import { ReaderComposer } from './reader/ReaderComposer';
import { useTurnVisibility, updateEarlierVisibility } from './reader/TurnVisibility';
import { readerControls } from './reader/reader-controls';
import { useReaderEdits } from './reader/useReaderEdits';
import * as zod4 from 'zod4';
import * as lodash from 'lodash-es';
import * as jsYaml from 'js-yaml';
import type {
  ImQueuedInboundMessage, ImTargetRef, ScriptInjectedPrompt, TavernHelperScriptButton,
  UserPersonaChange,
} from '../core/types';
import { UserPersonas, type PersonaSnapshot } from './UserPersonas';
import { type ImBridgeStatusSummary } from './ImBridgeSettings';
import { usePanelFullscreen } from './PanelFullscreen';
import { CompanionMobileHeader, CompanionMobileToast } from './CompanionMobileChrome';
import {
  CompanionAppClient, consumeHashPairCode, getCompanionBootMeta, isCompanionWebMode,
} from './companion-client';
import type { CompanionWebStatusSummary } from '../core/types';
import { type TableDatabaseStatusSummary } from './TableDatabaseSettings';
import {
  createAutoCardUpdaterBridge, createResilientPublicReadFetch, createStApiFetch,
  resolveEffectiveHostBaseUrl,
} from './st-api-proxy';
import { createChatApiFetch, type SandboxApiProxy, type SandboxProxyResult } from './sandbox-api-proxy';
import { installWindowExportBridge, type SandboxExportHandler } from './export-bridge';
import { normalizeWorldInfoSortOrder, type WorldInfoSortOrder } from './world-info';
import { stableStringify } from './stable-json';
import { useMessageBlocks } from './compat/useMessageBlocks';
import { saveContextEdit, type EditScope } from './compat/context-chat-edit';
import { callAppTool } from './app-rpc';
import { UpdateAboutCard, UpdateBanner, UpdateProgressNotice } from './UpdatePanel';
import {
  blockingActivityItems, describeUpdateStatus, isMajorVersionChange, resolveUpdateStatus,
  warningActivityItems,
} from './update-view';
import { createContextEventSource, createFunctionToolRegistry, getRequestHeaders, ST_EVENT_TYPES } from './st-context';
import { prepareWriterInput } from './compat/writer-adapters';
import { countStoryFloors, splitTurnsByRecentFloors } from '../core/memory-engine';
import { TavernFrontendHost, type CardFrontendPayload } from './TavernFrontendHost';
import { MvuZodRuntimeHost, type MvuZodRuntimeHandle } from './MvuZodRuntimeHost';
import { loadFrontendWithScriptCache, type HelperScriptCache } from './helper-script-cache';
import { preferredPanelHeight } from './panel-height';
import { buildChatRows, type ChatRow } from './chat-rows';
import {
  isProseBeautifierScript, type SandboxMessageMutator, type SandboxMessageOp,
  type SandboxMessageResult, type SandboxStatUpdate, reloadSandboxDefaults,
} from './sandbox-shim';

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

// Preserve imports used by existing consumers of the panel entry point.
export * from './upload';

const UI_VERSION = '0.16.1';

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
  const extensionSession = useExtensionSession();
  const { hostMountEnabledRef } = extensionSession;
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
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerTextRef = useRef<string>('');
  const [data, setData] = useState<BootstrapData | null>(null);
  const [extMenuHasItems, setExtMenuHasItems] = useState(false);
  const latestDataForProxyRef = useRef<BootstrapData | null>(null);
  latestDataForProxyRef.current = data;
  const [tab, setTab] = useState<TabKey>('chat');
  const cardLibrary = useCardLibrary(appRef);
  const { setCardAvatarRefresh } = cardLibrary;
  const [memorySubTab, setMemorySubTab] = useState<MemoryTab>('window');
  const [stateSubTab, setStateSubTab] = useState<SettingsTab>('overview');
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
    setData(prev => {
      if (!prev || (snapshot.activeCardId !== undefined && snapshot.activeCardId !== prev.config.activeCardId)) return prev;
      return {
        ...prev,
        config: { ...prev.config, userName: active.name, userPersona: active.description, legacyUserName: snapshot.legacyUserName },
      };
    });
  }, []);
  const [statusMsg, setStatusMsg] = useState<string>('正在连接 TavernInAGY 本地引擎...');
  const fullscreenSettings = usePanelFullscreen(
    appRef,
    companionMode,
    setStatusMsg,
    data?.config.panelFullscreenShortcut,
    async (panelFullscreenShortcut) => {
      const result = await callTool('story_app_update_config', { panelFullscreenShortcut }, { throwOnError: true });
      return result?.config?.panelFullscreenShortcut;
    },
  );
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
  const presetEditor = usePresetEditor();
  const readOnly = false;
  const [hostCanMessage, setHostCanMessage] = useState(false);
  const canMessage = hostCanMessage;
  const readerEdits = useReaderEdits();
  const {
    playerEdit, setPlayerEdit, playerEditor, editingTurnId, setEditingTurnId,
    editingOpening, setEditingOpening, jumpingGreeting, setJumpingGreeting, setShowSavedOpening,
  } = readerEdits;
  const replayLock = useRef(false);
  const confirmedReplay = useRef<{ scope: string; parent?: string; text: string } | null>(null);

  const [extraFloors, setExtraFloors] = useState(0);
  const [earlierPage, setEarlierPage] = useState<HistoryPage | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const historyRequest = useRef<symbol | null>(null);
  const preserveHistoryPage = useRef<StoryTurnItem[] | null>(null);

  const [composerText, setComposerText] = useState<string>('');
  const stageHelperInput = useCallback((text: string) => {
    // A second message can trigger generation before React paints this draft.
    composerTextRef.current = text;
    if (composerRef.current) composerRef.current.value = text;
    setComposerText(text);
  }, []);
  const [pendingSend, setPendingSend] = useState<string | null>(null);
  const sendingRef = useRef<boolean>(false);
  const pendingBaseLastTurnIdRef = useRef<string | null>(null);
  const [cardFrontend, setCardFrontend] = useState<{ signature: string; payload: CardFrontendPayload } | null>(null);
  const helperScriptCache = useRef<HelperScriptCache>(new Map());
  const [frontendRetry, setFrontendRetry] = useState(0);
  const runtimeRef = useRef<MvuZodRuntimeHandle>(null);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [failedFrontendSig, setFailedFrontendSig] = useState<string>();
  const frontendRef = useRef<CardFrontendPayload | null>(null);
  const callToolRef = useRef<AppToolCall | null>(null);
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
  const pendingSwipeView = useRef<ReturnType<typeof buildChatRows> | null>(null);
  const submissionIdRef = useRef<string | null>(null);
  const [buttonOverrides, setButtonOverrides] = useState(() => new Map<string, TavernHelperScriptButton[]>());
  const [newOrigins, setNewOrigins] = useState<string[]>([]);
  const [pendingProxySetting, setPendingProxySetting] = useState<boolean | null>(null);
  const [chatReset, setChatReset] = useState(0);
  const proxyScope = JSON.stringify([data?.config.activeCardId, data?.activeChatSlot, chatReset]);
  const generationSequence = useRef(0);
  const [generationReceipt, setGenerationReceipt] = useState<{
    scope: string; time: string; status?: number; excerpt: string;
  } | null>(null);
  const eventSource = useMemo(createContextEventSource, []);
  const extensionMacros = useMemo(() => createExtensionMacros(() => {
    const current = latestDataForProxyRef.current;
    const name = current?.cards.find(card => card.id === current.config.activeCardId)?.name;
    return { user: current?.config.userName || 'User', char: name || 'Character' };
  }, hostUuidv4), []);
  const extensionPrompts = useMemo(() => createExtensionPromptRegistry(extensionMacros.substituteParams), [extensionMacros]);
  const preparingRef = useRef<AbortController | null>(null);
  const slashRegistry = useMemo(() => createHostSlashCommandRegistry(() => !!preparingRef.current), []);
  const [preparing, setPreparing] = useState(false);
  const waitingGeneration = useRef<{
    scope: string; previousIndex: number; type: 'normal' | 'swipe'; submissionId: string | null;
  } | null>(null);
  const stopGeneration = useCallback(() => {
    if (!preparingRef.current) return false;
    preparingRef.current.abort(new Error('已取消本轮发送'));
    return true;
  }, []);
  useLayoutEffect(() => () => {
    preparingRef.current?.abort(new Error('角色卡或存档已切换，已取消发送'));
    pendingUserTextRef.current = null;
    pendingSwipeView.current = null;
    extensionPrompts.clear();
  }, [proxyScope, extensionPrompts]);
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
            { timeout: mode === 'generate' || mode === 'novelai' ? 185_000 : (mode === 'embeddings' || mode === 'rerank' ? 65_000 : 35_000), signal },
          )
        : undefined;
      const value = result?.structuredContent as SandboxProxyResult | undefined;
      if (!result?.isError && value && Number.isInteger(value.status)) response = value;
    } finally {
      if (!response || response.status >= 400) {
        recordDiagnostic({ source: 'proxy', event: 'request.failed', level: signal?.aborted ? 'warn' : 'error',
          action: mode, status: response?.status, reason: signal?.aborted ? 'aborted' : response ? 'http' : 'unavailable' });
      }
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
  const { handleHelperControl, invalidatePresetFullCache, scheduleBootstrapSync } = useHelperControl({
    appRef, data, setData, latestDataForProxyRef, frontendRef, setCardFrontend, worldbookCacheRef, syncWorldbookNamesState,
  });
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

  const worldbookBrowser = useWorldbookBrowser();
  const settingsDrafts = useSettingsDrafts(data);
  const [dismissedVersionWarning, setDismissedVersionWarning] = useState<boolean>(false);

  const {
    updateChecking, updateCheckMessage, updateInstall, updateSubmitting,
    updateConfirmOpen, setUpdateConfirmOpen, updateConfirmItems, updateConfirmDialog,
    updateChannel, updateFlowLocked, updateFlowLockedRef, refreshUpdateInfo, refreshUpdateActivity,
    startUpdateConfirm, dismissUpdateVersion, installDownloadedUpdate, confirmStartUpdate,
  } = usePluginUpdate({
    appRef, data, setData, setStatusMsg, companionMode, tab, stateSubTab, pendingSend, uiVersion: UI_VERSION,
  });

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
          const prevText = imPendingRef.current;
          companionPendingIdRef.current = null;
          setPendingSend(null);
          const curData = latestDataForProxyRef.current;
          if (curData?.pendingSwipe) {
            void (async () => {
              const restored = await restoreSwipe(curData).catch(() => undefined);
              if (restored) {
                setStatusMsg(`发送失败，已恢复原回复（${error}）`);
                setHelperNotice(`发送失败，已恢复原回复：${error}`);
                return;
              }
              setHelperNotice(error);
              if (prevText && !composerTextRef.current.trim()) {
                composerTextRef.current = prevText;
                setComposerText(prevText);
              }
              setStatusMsg(error);
            })();
            return;
          }
          setHelperNotice(error);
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
                const prevCardId = latestDataForProxyRef.current?.config.activeCardId;
                const prevSlot = latestDataForProxyRef.current?.activeChatSlot;
                const scopeChanged =
                  (prevCardId !== undefined && sc.config.activeCardId !== prevCardId) ||
                  (prevSlot !== undefined && sc.activeChatSlot !== prevSlot);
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
                  } else if (scopeChanged || (!latestId && pendingBaseLastTurnIdRef.current)) {
                    // Switched cards/slots or cleared history on desktop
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
            storyScope?: { cardId: string; chatSlot: string; previousRevision?: string };
            storyRevision?: string;
            sessionState?: LiveState;
            statData?: Record<string, unknown>;
            latestOptions?: WaveOption[];
          }
        | undefined;
      if (!sc) return;

      if ('delta' in sc && sc.delta) {
        // 不让旧档或上一轮迟到的回执解除当前等待，也不能给有缺页的历史贴上新版本号。
        const scope = sc.storyScope;
        const accepts = (view: BootstrapData) =>
          !scope || ((view.config.activeCardId || 'default') === scope.cardId &&
            (view.activeChatSlot || 'default') === scope.chatSlot);
        const current = latestDataForProxyRef.current;
        if (scope && current) {
          if (!accepts(current) || (sc.storyRevision && sc.storyRevision === current.storyRevision)) return;
          // A single-submit receipt carries no prose. Fetch the saved floor before advancing the reader revision.
          if (!sc.committedTurn || !scope.previousRevision || current.storyRevision !== scope.previousRevision) {
            void callToolRef.current?.('story_app_bootstrap', {});
            return;
          }
        }
        setData((prev) => {
          if (!prev || !accepts(prev) || (scope && prev.storyRevision !== scope.previousRevision)) return prev;
          const turn = sc.committedTurn;
          const nextTurns = turn
            ? [...prev.storyTurns.filter(t => t.turnId !== turn.turnId), turn]
            : prev.storyTurns;
          return {
            ...prev,
            pendingSwipe: sc.committedTurn ? undefined : prev.pendingSwipe,
            storyRevision: scope ? sc.storyRevision : prev.storyRevision,
            chatSlots: scope && sc.storyRevision && turn
              ? prev.chatSlots?.map((slot, index) => slot.slotId === scope.chatSlot
                ? chatSlotSummary(index + 1, slot.slotId, slot.storyKey, turn.index, turn.createdAt, sc.storyRevision, slot.customName)
                : slot)
              : prev.chatSlots,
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


  // Reset transient editing & pagination state whenever active card or playthrough slot switches
  useEffect(() => {
    setPlayerEdit(null);
    setEditingTurnId(null);
    setEditingOpening(false);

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

  const hasRealChatData = Boolean(data && !data.panelPreview);
  const hostMountEnabled = !companionMode && Boolean(data) && !data!.panelPreview && data!.config.allowHostDomHelperMount !== false;
  const hasManagedExtensions = hostMountEnabled && data?.managedExtensions?.some(ext => ext.enabled);
  // ST 扩展会长期持有楼层和输入区节点，切页时卸载会丢失按钮、监听和插图。
  const keepReader = tab === 'chat' || hasManagedExtensions;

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
  }, [keepReader, hasRealChatData, companionNeedsPair]);

  // Reset pagination when switching active card or chat slot
  useEffect(() => {
    setEditingOpening(false);
    setEditingTurnId(null);
  }, [data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  useLayoutEffect(() => {
    historyRequest.current = null;
    if (preserveHistoryPage.current !== data?.storyTurns) {
      setExtraFloors(0);
      setEarlierPage(null);
    }
    preserveHistoryPage.current = null;
    setLoadingEarlier(false);
    return () => { historyRequest.current = null; };
  }, [data?.storyTurns, data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  const { chatEndRef, latestReplyRef } = useReaderScroll(
    tab === 'chat' && hasRealChatData ? proxyScope : null, data, Boolean(pendingSend),
  );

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
            if (sc.config.activeCardId !== data?.config.activeCardId || sc.activeChatSlot !== data?.activeChatSlot) {
              setData(prev => ({ ...sc, updateInfo: sc.updateInfo ?? prev?.updateInfo }));
              setPendingSend(null);
              return;
            }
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
  const playerEditActiveRef = useRef(false);
  playerEditActiveRef.current = Boolean(playerEdit);
  useEffect(() => {
    if (!imRelayActive) return;
    let cancelled = false;
    let timer = 0;

    const pollInbox = async () => {
      if (cancelled) return;
      const app = appRef.current;
      if (app && !sendingRef.current) {
        try {
          // While a local turn is pending, editing a player message, or an update is running, keep heartbeat without taking off the queue.
          const res = await callAppTool(app, 'story_app_im_poll_inbox', {
            takeMessage: !imPendingRef.current && !updateFlowLockedRef.current && !playerEditActiveRef.current,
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
            if (sc.message && !imPendingRef.current && !playerEditActiveRef.current && !sendingRef.current && sendTextToChatRef.current) {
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
        timer = window.setTimeout(pollInbox, imPendingRef.current || playerEditActiveRef.current ? 5000 : 2500);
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
            takeMessage: canMessage && !imPendingRef.current && !updateFlowLockedRef.current && !playerEditActiveRef.current,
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
            if (sc.message && !imPendingRef.current && !playerEditActiveRef.current && !sendingRef.current && sendTextToChatRef.current) {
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
        timer = window.setTimeout(pollCompanion, imPendingRef.current || playerEditActiveRef.current ? 4000 : 2000);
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
    const isAllowedDuringUpdateLock =
      name === 'story_app_bootstrap' ||
      name.startsWith('story_app_get_') ||
      name.startsWith('story_app_check_') ||
      name.startsWith('story_app_update_status') ||
      name === 'story_app_install_update' ||
      name === 'story_app_dismiss_update' ||
      name === 'story_app_im_poll_inbox' ||
      name === 'story_app_companion_poll_inbox' ||
      name === 'story_app_companion_report_result' ||
      name === 'story_app_cancel_submission';
    if (updateFlowLockedRef.current && !isAllowedDuringUpdateLock) {
      const msg = '插件更新进行中，请等待更新完成或重启后再执行写操作';
      setStatusMsg(msg);
      if (options?.throwOnError) throw new Error(msg);
      return undefined;
    }
    const caps = app.getHostCapabilities();
    if (caps) {
      setHostCanMessage(Boolean(caps.message));
    }
    try {
      // 扩展可能已改动消息附加字段，还在等自己的延迟保存。离开旧档前只刷附加数据，
      // 不把预览或生成过程中临时修改的正文写入历史。
      const leavingCard = cardKey && (
        (name === 'story_app_update_config' && 'activeCardId' in args && args.activeCardId !== cardKey) ||
        (name === 'story_app_import_card' && (args.setActive || args.replaceCardId === cardKey)) ||
        (name === 'story_app_delete_asset' && args.kind === 'card' && args.id === cardKey)
      );
      const copyingActiveSlot = name === 'story_app_duplicate_chat_slot' && args.slotId === slotKey;
      if (copyingActiveSlot) {
        await scoped.flushForCopy();
        await metadata.flushBeforeSwitch();
      } else if (hasManagedExtensions && cardKey && (leavingCard || name === 'story_app_new_chat_slot' ||
          name === 'story_app_import_chat_history' ||
          (name === 'story_app_switch_chat_slot' && args.slotId !== slotKey))) {
        await metadata.flushBeforeSwitch();
      }
      // MCP 只允许保存当前角色的内嵌书，切卡回执后再刷新队列已经太晚。
      if (leavingCard) await flushWorldbookWrites();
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
        if (name === 'story_app_rename_chat_slot' || name === 'story_app_duplicate_chat_slot') {
          // 两个动作都不切档。只替换列表，避免让较早的正文快照重置翻页、编辑状态或新收到的楼层。
          setData(prev => prev && prev.config.activeCardId === sc.config.activeCardId
            ? { ...prev, chatSlots: sc.chatSlots }
            : prev);
          return sc;
        }
        if (name === 'story_app_set_hidden_turns') {
          const current = latestDataForProxyRef.current;
          // 保存期间切了卡、切了档或收到了更新的楼层时，旧回执不能覆盖当前正文。
          if (!current || current.config.activeCardId !== sc.config.activeCardId ||
              current.activeChatSlot !== sc.activeChatSlot || current.storyRevision !== data?.storyRevision) return;
          preserveHistoryPage.current = sc.storyTurns;
          setEarlierPage(page => updateEarlierVisibility(page, sc.hiddenChangedIndices ?? [], args.hidden === true));
        }
        const prevCardId = latestDataForProxyRef.current?.config.activeCardId;
        const prevSlot = latestDataForProxyRef.current?.activeChatSlot;
        // 清空默认档后仍叫 default。撤销旧聊天的延迟写入，并让扩展重新取上下文。
        if (name === 'story_app_delete_chat_slot' && prevCardId && prevSlot && args.slotId === prevSlot) {
          scoped.discardDeletedChat(prevCardId, prevSlot);
          if (prevCardId === sc.config.activeCardId && prevSlot === sc.activeChatSlot) setChatReset(n => n + 1);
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
        const scopeChanged =
          (prevCardId !== undefined && sc.config.activeCardId !== prevCardId) ||
          (prevSlot !== undefined && sc.activeChatSlot !== prevSlot);
        if (
          name === 'story_app_rollback_turn' ||
          name === 'story_app_swipe_reply' ||
          scopeChanged ||
          (!latestId && Boolean(pendingBaseLastTurnIdRef.current)) ||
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

  // 侧栏、IM、手机中转和助手共用这个发送入口。新入口只需转换输入和回执。
  // 返回 true 表示当前通道已接收请求，正文可能还在生成。等同步到新楼层再显示完成。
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
    if (sendingRef.current || visibility.writing.current || pendingSend || (swiping.current && !swipeBase)) {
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
    const base = swipeBase ?? latestDataForProxyRef.current;
    const startCardId = base?.config.activeCardId;
    const startSlot = base?.activeChatSlot ?? 'default';
    const inScope = () => latestDataForProxyRef.current?.config.activeCardId === startCardId &&
      (latestDataForProxyRef.current?.activeChatSlot ?? 'default') === startSlot;
    const useDirector = Boolean(base?.config.directorMode);
    const useStateless = !useDirector && Boolean(base?.config.statelessPerTurn);
    composerTextRef.current = '';
    setComposerText('');
    if (composerRef.current) {
      composerRef.current.value = '';
    }
    const currentTurns = base?.storyTurns ?? [];
    pendingBaseLastTurnIdRef.current = currentTurns[currentTurns.length - 1]?.turnId ?? null;
    const type = swipeBase ? 'swipe' : 'normal';
    const expected = { cardId: startCardId || 'default', chatSlot: startSlot, turnId: pendingBaseLastTurnIdRef.current };
    const controller = new AbortController();
    const checkCurrent = () => {
      controller.signal.throwIfAborted();
      if (!inScope() || (latestDataForProxyRef.current?.storyTurns.at(-1)?.turnId ?? null) !== expected.turnId) {
        throw new Error('角色卡、存档或楼层已切换，已取消发送');
      }
    };
    const helperRuntime = frontend?.helperScripts.length && runtimeReady ? runtimeRef.current : null;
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
      preparingRef.current = controller;
      recordDiagnostic({ source: 'ui', event: 'generation.prepare', action: type, count: text.length });
      setPreparing(true);
      submissionIdRef.current = null;
      const runtime = extensionSession.runtime;
      const loading = activation.current;
      if (loading && !origin?.helper) {
        setStatusMsg('正在等待扩展初始化…');
        await waitForPreparation(controller, () => loading.ready);
        checkCurrent();
      }
      pendingUserTextRef.current = text;
      const needsHost = hasGenerationListeners(eventSource) || extensionPrompts.hasPrompts() || runtime.hasGenerationInterceptors();
      let injectedPrompts: ScriptInjectedPrompt[] = [];
      if (helperRuntime || needsHost) {
        setStatusMsg('正在运行卡片脚本与扩展…');
        // A swipe can arrive before React renders its rolled-back turn list. Both
        // getContext().chat and the temporary interceptor chat must see that same list.
        if (swipeBase) pendingSwipeView.current = buildVisibleChat(swipeBase);
        syncChatBuffer();
        injectedPrompts = await waitForPreparation(controller, async () => {
          if (helperRuntime && !needsHost) {
            // Keep the original helper-only timeout, prompt format and request diff.
            return helperRuntime.prepareGeneration(text, type).catch(() => []);
          }
          const helper = helperRuntime?.generationBridge();
          if (helperRuntime && !helper) throw new Error('卡片助手尚未就绪，请稍后重试');
          const rows = (pendingSwipeView.current ?? chatViewRef.current.view).rows;
          return extensionHistory.prepare({
            source: eventSource, helper, runtime, resolvePrompts: extensionPrompts.resolve,
            onDiagnostic: recordGenerationStage,
            rows: [...rows, { name: base?.config.userName || 'User', is_user: true, is_system: false, mes: text, message: text }],
            text, type, contextSize: base?.config.writerLeaseMaxContextTokens || 100_000, signal: controller.signal,
          }, checkCurrent);
        });
      }
      checkCurrent();
      const writerInput = prepareWriterInput(
        text, type, base, latestDataForProxyRef.current, frontendRef.current?.helperScripts,
        helperRuntime && runtimeRef.current === helperRuntime && hostMountEnabledRef.current ? helperRuntime : null,
      );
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
      if (useDirector || injectedPrompts.length || origin?.source === 'im') {
        // Legacy IM without injections does not carry a submission id. Its delivery
        // target is still staged, but remains independent of the director's handoff.
        if (useDirector || injectedPrompts.length) submissionId = hostUuidv4();
        const stageRes = await callAppTool(app, 'story_app_stage_director_input', {
          text, ...(submissionId ? { submissionId } : {}),
          ...(injectedPrompts.length || writerInput ? { expected } : {}),
          ...(writerInput ? { writerInput } : {}),
          ...(useDirector ? { paneId: paneIdRef.current } : { promptsOnly: origin?.source !== 'im' }),
          ...(origin?.companionId ? { companionId: origin.companionId } : {}),
          source: origin?.source ?? 'ui',
          ...(origin?.imTarget ? { imTarget: origin.imTarget } : {}),
          injectedPrompts,
        }).catch(error => {
          if (submissionId) throw error;
          return undefined;
        });
        checkCurrent();
        if (submissionId && (stageRes?.isError || !stageRes?.structuredContent?.ok)) throw new Error('未能准备这轮输入');
        if (writerInput && stageRes?.structuredContent?.writerInputApplied !== true) {
          throw new Error('宿主未接收写手适配文本，请更新插件并重启 AGY');
        }
        if (useDirector) {
          submissionIdRef.current = submissionId;
          const staged = stageRes?.structuredContent as { nextTurnIndex?: unknown };
          const nextTurnIndex =
            typeof staged.nextTurnIndex === 'number' && Number.isInteger(staged.nextTurnIndex) && staged.nextTurnIndex >= 1
              ? staged.nextTurnIndex : currentTurns.length + 1;
          outboundText = `第 #${nextTurnIndex} 楼 · 开始演绎 [${submissionId}]`;
        }
      }
      preparingRef.current = null;
      setPreparing(false);
      waitingGeneration.current = { scope: proxyScope, previousIndex: currentTurns.at(-1)?.index ?? 0, type, submissionId };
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
      recordDiagnostic({ source: 'ui', event: 'generation.sent', action: type, count: injectedPrompts.length });
      if (writerInput && inScope()) setStatusMsg(`已提交写手文本（${text.length} → ${writerInput.length} 字符），等待演绎…`);
      return true;
    } catch (err) {
      recordDiagnostic({ source: 'ui', event: 'generation.failed', action: type,
        level: controller.signal.aborted ? 'warn' : 'error', reason: controller.signal.aborted ? 'aborted' : 'exception', error: err });
      if (!controller.signal.aborted) controller.abort(err);
      if (inScope()) helperRuntime?.generationBridge()?.cancel();
      pendingUserTextRef.current = null;
      waitingGeneration.current = null;
      if (submissionId) await callAppTool(app, 'story_app_cancel_submission', { submissionId }).catch(() => {});
      if (submissionIdRef.current === submissionId) submissionIdRef.current = null;
      setPendingSend(null);
      const restored = inScope() && swipeBase && await restoreSwipe(swipeBase);
      if (!restored && inScope() && !composerTextRef.current.trim()) {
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
      if (inScope()) {
        contextReader.current();
        emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
      }
      return false;
    } finally {
      if (preparingRef.current === controller) {
        preparingRef.current = null;
        setPreparing(false);
      }
      earlyCompanionFailures.current.clear();
      pendingUserTextRef.current = null;
      pendingSwipeView.current = null;
      sendingRef.current = false;
    }
  }
  sendTextToChatRef.current = sendTextToChat;

  // Consume the explicit submit once, after scripts and the send handler see the rolled-back history.
  useEffect(() => {
    const replay = confirmedReplay.current;
    if (!replay || rollingBack || playerEdit) return;
    confirmedReplay.current = null;
    replayLock.current = false;
    if (proxyScope !== replay.scope || data?.storyTurns.at(-1)?.turnId !== replay.parent ||
        !appRef.current || !canMessage || sendingRef.current || swiping.current || updateFlowLocked ||
        pendingSend || composerTextRef.current.trim()) {
      if (proxyScope === replay.scope && !composerTextRef.current.trim()) {
        composerTextRef.current = replay.text;
        setComposerText(replay.text);
      }
      setStatusMsg(updateFlowLocked ? '插件更新进行中，已将修改后的内容保留在底部输入框。' : '当前存档或连接已变化，请核对楼层。未重发。');
      return;
    }
    void sendTextToChatRef.current?.(replay.text);
  }, [rollingBack, playerEdit, proxyScope, data, canMessage, pendingSend, updateFlowLocked]);

  // Refreshing or re-paginating can hide the row being edited.
  useEffect(() => {
    if (!playerEdit || tab !== 'chat' || replayLock.current) return;
    if (!playerEditor.current) setPlayerEdit(null);
    else playerEditor.current.scrollIntoView({ block: 'nearest' });
  }, [tab, playerEdit?.turnId, playerEdit?.confirm, data?.storyTurns, data?.config.visibleFloorLimit]);

  async function submitPlayerEdit(turn: StoryTurnItem, later: number) {
    if (!playerEdit || playerEdit.turnId !== turn.turnId || !data || !canMessage || !appRef.current ||
        pendingSend || sendingRef.current || rollingBack || swiping.current || updateFlowLocked ||
        Boolean(data.pendingSwipe) || replayLock.current || composerTextRef.current.trim()) return;
    const text = playerEdit.text.trim();
    if (!text) return;
    if (later > 0 && !playerEdit.confirm) {
      setPlayerEdit({ ...playerEdit, confirm: true });
      return;
    }
    replayLock.current = true;
    setRollingBack(true);
    try {
      const next = await callTool('story_app_rollback_turn', {
        turnId: turn.turnId, inclusive: false,
        expected: { cardId: cardKey, chatSlot: slotKey, lastTurnId: playerEdit.lastTurnId, userMessage: playerEdit.original },
      }, { throwOnError: true });
      const parent = next?.storyTurns?.at(-1);
      if (!next?.storyTurns || (next.config.activeCardId ?? '') !== cardKey || (next.activeChatSlot || 'default') !== slotKey ||
          (parent?.index ?? 0) !== turn.index - 1) {
        throw new Error('存档或楼层与预期不一致');
      }
      confirmedReplay.current = { scope: proxyScope, parent: parent?.turnId, text };
      setPlayerEdit(null);
    } catch (error) {
      // Never retry a write when the host may have lost its acknowledgement.
      setStatusMsg('未重发，请先复制草稿并核对存档。' + String(error));
    } finally {
      if (!confirmedReplay.current) replayLock.current = false;
      setRollingBack(false);
    }
  }

  async function restorePendingInput() {
    if (stopGeneration()) return;
    const app = appRef.current;
    const submissionId = submissionIdRef.current;
    if (!pendingSend || sendingRef.current) return;
    if (!submissionId) {
      // Ordinary host chat doesn't provide a submission handle. This clears UI waiting only.
      waitingGeneration.current = null;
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
      waitingGeneration.current = null;
      if (result.structuredContent.canceled) runtimeRef.current?.generationBridge()?.cancel();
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
    // 卡片可以直接写入 #send_textarea，甚至在等待撤回时写入。同步到 React，避免提示刷新时冲掉草稿。
    function syncDraft() {
      const input = composerRef.current?.value;
      if (input?.trim() && input !== composerTextRef.current) stageHelperInput(input);
      return composerTextRef.current.trim();
    }
    if (syncDraft()) {
      setStatusMsg('底部有草稿，未撤回楼层。请先保存或清空草稿。');
      return;
    }
    setRollingBack(true);
    try {
      const ok = await callTool('story_app_rollback_turn', { turnId: turn.turnId, inclusive: false });
      const draft = syncDraft();
      if (!ok) return;
      if (draft) {
        setStatusMsg(`已撤回第 #${turn.index} 楼，保留了新草稿，未填回原指令。`);
        return;
      }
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
    const ok = await callTool('story_app_prepare_fork', {});
    if (!ok) return;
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

  const activePreset = useMemo(() => {
    if (!data?.config.activePresetId) return null;
    return data.presets.find((p) => p.id === data.config.activePresetId) ?? null;
  }, [data]);
  useEffect(() => {
    updateDiagnosticInventory(data?.managedExtensions, data?.globalHelperScripts, activePreset?.helperScripts, activeCard?.helperScripts);
  }, [data?.managedExtensions, data?.globalHelperScripts, activePreset?.helperScripts, activeCard?.helperScripts]);
  const libraryActions = { appRef, callTool, setStatusMsg, stageUploadText };
  const scriptLibrary = useScriptLibrary(libraryActions, activePreset);
  const { regexBusy } = scriptLibrary;
  {
    const nextPresetId = data ? (activePreset?.id ?? null) : completionSettingsPresetIdRef.current;
    const prevPresetId = completionSettingsPresetIdRef.current;
    const switchedRealPreset =
      typeof prevPresetId === 'string' &&
      prevPresetId.length > 0 &&
      nextPresetId !== prevPresetId;
    if (data) {
      completionSettingsPresetIdRef.current = nextPresetId;
    }
    syncCompletionSettings(completionSettingsRef.current, activePreset, switchedRealPreset);
  }

  // Include backend content hashes so equal-length edits invalidate the stage.
  // Disabled global imports should not restart existing card or preset scripts.
  const enabledHelperSig = useMemo(() => JSON.stringify([
    activeCard?.id, activePreset?.id, activeCard?.helperScripts, activePreset?.helperScripts,
    data?.globalHelperScripts?.filter(script => script.enabled),
  ]), [activeCard, activePreset, data?.globalHelperScripts]);
  // 普通卡没有脚本时，托管扩展也可以通过同一个后台 iframe 访问角色和世界书。
  const extensionHelper = Boolean(hasManagedExtensions && activeCard);
  const needsFrontend = !data?.panelPreview && Boolean(
    extensionHelper ||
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
  const opening = activeCard?.allGreetings?.[activeCard.activeGreetingIndex ?? 0] ?? activeCard?.firstMessage;
  // 模块只执行一次。和酒馆 script.js 一样原地更新 chat，否则命名导入在换档后永远读旧数组。
  const chatBufferRef = useRef<ChatRow[]>([]);
  const chatBuffer = chatBufferRef.current;
  const buildVisibleChat = (source: BootstrapData | null) => buildChatRows({
    opening,
    characterName: activeCard?.name || 'Character',
    userName: source?.config.legacyUserName || source?.config.userName || 'User',
    activeGreetingIndex: activeCard?.activeGreetingIndex ?? 0,
    greetings: activeCard?.allGreetings?.length ? activeCard.allGreetings : [opening ?? ''],
    turns: source?.storyTurns ?? [],
    statData: source?.statData,
    savedSnapshots,
    recentSnapshots,
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const chatView = useMemo(() => buildVisibleChat(data), [cardKey, slotKey, data?.panelPreview, opening, activeCard?.name, activeCard?.activeGreetingIndex, activeCard?.allGreetings,
    data?.config.legacyUserName, data?.config.userName, data?.storyTurns, data?.statData, savedSnapshots, recentSnapshots]);
  const storedChat = chatView.rows;
  const { blocks, updateMessageBlock } = useMessageBlocks(chatView, proxyScope, Boolean(hasManagedExtensions));
  // 消息编号由可见聊天数组决定。跳过未映射的更早历史，避免扩展把插图挂到同楼号的另一条回复。
  const extensionRows = useMemo(() => {
    if (!hasManagedExtensions) return;
    const ids = new Map<string, number>();
    chatView.targets.forEach((target, id) => {
      if (target && target.kind !== 'greeting') ids.set(target.kind + ':' + target.turnId, id);
    });
    return ids;
  }, [hasManagedExtensions, chatView]);
  const chatViewRef = useRef({ view: chatView, data, hasManagedExtensions });
  chatViewRef.current = { view: chatView, data, hasManagedExtensions };
  const lastTurn = data?.storyTurns.at(-1);
  useLayoutEffect(() => {
    const waiting = waitingGeneration.current;
    if (!waiting) return;
    if (waiting.scope !== proxyScope) {
      waitingGeneration.current = null;
      submissionIdRef.current = null;
      const app = appRef.current;
      if (waiting.submissionId && app) {
        void callAppTool(app, 'story_app_cancel_submission', { submissionId: waiting.submissionId }).catch(() => {});
      }
      return;
    }
    // Switching candidates or rolling back changes the id without adding a reply.
    if (!lastTurn || lastTurn.index <= waiting.previousIndex || lastTurn.userOnly) return;
    waitingGeneration.current = null;
    submissionIdRef.current = null;
    pendingUserTextRef.current = null;
    // Wait for the current context reader to reflect the committed reply.
    queueMicrotask(() => void finishExtensionGeneration(eventSource, chatView.rows.length, waiting.type,
      () => {
        const current = latestDataForProxyRef.current;
        return current?.storyTurns.at(-1)?.turnId === lastTurn.turnId &&
          current?.config.activeCardId === data?.config.activeCardId && current?.activeChatSlot === data?.activeChatSlot;
      }));
  }, [lastTurn, proxyScope, eventSource, chatView.rows.length]);
  const {
    displayRules, extensionSettingsRef, settingsState, saveSettings, saveSettingsDebounced, persistExtensionSettingsNow, saveExtensionSettings,
  } = useExtensionSettings(appRef, data, companionMode, eventSource);
  const extensionSettings = extensionSettingsRef.current;
  const rowExtras = useMemo(() => new Map<string | object, Record<string, unknown>>(), [proxyScope]);
  function syncChatBuffer() {
    const draft = pendingUserTextRef.current ?? (waitingGeneration.current && pendingSend);
    const visible = (draft && pendingSwipeView.current) || chatView;
    if (chatBuffer[0] !== visible.rows[0] || chatBuffer.length !== visible.rows.length + (draft ? 1 : 0) ||
        (draft && chatBuffer.at(-1)?.mes !== draft)) {
      chatBuffer.splice(0, chatBuffer.length, ...visible.rows);
      if (draft) chatBuffer.push({ name: data?.config.userName || 'User', is_user: true, is_system: false, mes: draft, message: draft });
    }
    return visible;
  }
  // MESSAGE_RECEIVED / CHAT_CHANGED 的订阅方可以直接读 chat[id]，不一定会再调用 getContext。
  useLayoutEffect(() => { syncChatBuffer(); }, [chatView, pendingSend]);
  const acceptChatEdit = (scope: EditScope, next: BootstrapData) => {
    // 插件可能在 await save 后立即 get。先提交新行映射，但不让迟到的回执切回旧档。
    flushSync(() => setData(prev => {
      if (!prev || prev.config.activeCardId !== scope.cardId || prev.activeChatSlot !== scope.chatSlot ||
          prev.storyRevision !== scope.revision || next.config.activeCardId !== scope.cardId ||
          next.activeChatSlot !== scope.chatSlot) return prev;
      return {
        ...prev, storyTurns: next.storyTurns, storyRevision: next.storyRevision,
        chatSlots: next.chatSlots, earlierFloorCount: next.earlierFloorCount,
      };
    }));
  };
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
    const visible = syncChatBuffer();
    extensionHistory.sync(visible.rows);
    if (!Array.isArray(extensionSettings.regex)) {
      extensionSettings.regex = [];
    }
    const enabledManagedNames = (data?.managedExtensions ?? [])
      .filter((ext) => ext.enabled)
      .map((ext) => `third-party/${ext.id}`);
    const extensionNames = Array.from(
      new Set([
        ...BUILTIN_EXTENSION_NAMES,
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
    const saveChat = async (includeText: boolean) => {
      const active = () => metadata.isCurrent() && latestDataForProxyRef.current?.config.activeCardId === data?.config.activeCardId &&
        latestDataForProxyRef.current?.activeChatSlot === data?.activeChatSlot;
      if (!active()) return false;
      // chat 数组会原地更新，扩展也常在启动时保存方法引用。行映射与修订号必须来自同一次渲染。
      const current = chatViewRef.current;
      if (includeText && current.hasManagedExtensions && current.data && !pendingSwipeView.current) {
        await saveContextEdit(appRef.current, current.data, current.view, chatBuffer,
          Boolean(companionMode || waitingGeneration.current || pendingUserTextRef.current ||
            sendingRef.current || updateFlowLockedRef.current), acceptChatEdit);
        if (!active()) return false;
      }
      await metadata.save();
      // 旧版 saveChat 同时提交扩展设置。单独保存元数据时不覆盖无关的全局配置。
      if (includeText) await persistExtensionSettingsNow();
      if (!active()) return false;
      await syncChatZeroSwipeIfMutated();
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
      chat: chatBuffer, updateMessageBlock, loadWorldInfo, saveWorldInfo, deleteWorldInfo, reloadWorldInfoEditor, updateWorldInfoList,
      messageFormatting: createMessageFormatter({
        chat: chatBuffer, name1, name2, scripts: data?.config.enableRegexBeautify === false ? [] : readerRegexScripts,
        substituteParams: extensionMacros.substituteParams,
      }),
      getWorldInfoNames: () => collectAvailableWorldbookNames(),
      globalWorldbookNames: [...(data?.globalWorldbookNames ?? [])],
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
      rowTarget: (row: typeof chatBuffer[number]) => visible.targets[chatBuffer.indexOf(row)],
      rowExtras, extensionSettings, extensionNames, saveSettingsDebounced, onlineStatus: 'connected',
      saveSettings, saveChat: () => saveChat(true), saveChatConditional: () => saveChat(true),
      saveMetadata: () => saveChat(false), saveMetadataDebounced: metadata.saveDebounced,
      deleteLastMessage: async () => {
        const latest = latestDataForProxyRef.current;
        if (latest?.config.activeCardId !== data?.config.activeCardId || latest?.activeChatSlot !== data?.activeChatSlot) return false;
        const lastIdx = chatBuffer.length - 1;
        if (lastIdx > 0) {
          await handleMutateMessages([{ kind: 'delete', message_ids: [lastIdx] }]);
          return true;
        }
        return false;
      },
      executeSlashCommandsWithOptions: extensionHistory.executeSlash,
      executeSlashCommands: slashRegistry.executeSlashCommands,
      chatCompletionSettings: completionSettingsRef.current,
      // The AGY model's tokenizer is not exposed here. UTF-8 bytes give card budget checks a conservative estimate.
      getTokenCountAsync: async (value: string) => new TextEncoder().encode(String(value)).length,
      chatMetadata: metadata.read(),
      replaceChatVariables: (value: Record<string, unknown>, scope: { cardId?: string; chatSlot: string }) => {
        const current = latestDataForProxyRef.current;
        if (!current || scope.cardId !== cardKey || scope.chatSlot !== slotKey ||
            (current.config.activeCardId ?? '') !== cardKey || (current.activeChatSlot ?? 'default') !== slotKey) {
          throw new Error('聊天存档已切换');
        }
        const nextData = value && typeof value === 'object' && !Array.isArray(value) ? structuredClone(value) : {};
        scopedVarsRef.current.chat = nextData;
        window.postMessage({ type: 'tavern:updateScopedVars', widgetId: '', scope: 'chat', data: nextData,
          target: { cardId: cardKey || 'default', chatSlot: slotKey } }, '*');
      },
      eventSource, eventTypes: ST_EVENT_TYPES, getRequestHeaders,
      ...extensionPrompts.api, stopGeneration,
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
      ...extensionMacros,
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
      SlashCommandEnumValue: slashRegistry.SlashCommandEnumValue,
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
      'extensionSettings', 'extensionNames', 'saveSettings', 'saveSettingsDebounced', 'saveMetadata', 'saveMetadataDebounced', 'saveChat', 'saveChatConditional',
      'deleteLastMessage', 'executeSlashCommandsWithOptions', 'executeSlashCommands',
      'name1', 'name2', 'chatId', 'characterId', 'groupId',
      'onlineStatus', 'getCurrentChatId', 'characters', 'chat', 'updateMessageBlock', 'messageFormatting', 'chatMetadata', 'chatCompletionSettings',
      'eventSource', 'eventTypes', 'getRequestHeaders', 'ToolManager', 'registerFunctionTool',
      'extensionPrompts', 'extension_prompts', 'setExtensionPrompt', 'getExtensionPrompt', 'stopGeneration',
      'getExtensionPromptByName', 'getExtensionPromptMaxDepth', 'getExtensionPromptRoleByName',
      'extension_prompt_types', 'extension_prompt_roles', 'MAX_INJECTION_DEPTH',
      'unregisterFunctionTool', 'canPerformToolCalls',
      'uuidv4', 'isMobile', 'POPUP_TYPE', 'POPUP_RESULT', 'callGenericPopup',
      'reloadCurrentChat', 'updateWorldInfoList', 'getWorldInfoNames',
      'loadWorldInfo', 'saveWorldInfo', 'reloadWorldInfoEditor',
      'writeExtensionField', 'writeExtensionFieldBulk',
      'MacrosParser', 'macros', 'substituteParams', 'substituteParamsExtended', 'renderExtensionTemplateAsync', 't',
      'generateRaw', 'generateQuietPrompt',
      'registerSlashCommand', 'SlashCommandParser', 'SlashCommand',
      'SlashCommandArgument', 'SlashCommandNamedArgument', 'SlashCommandEnumValue', 'ARGUMENT_TYPE',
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
    const resilientFetch = createResilientPublicReadFetch(originalFetch.bind(window), {
      readLibrary: url => extensionSession.runtime.resources.readLibrary(url),
    });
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
        getExtensionSettings: () => extensionSettingsRef.current,
        saveExtensionSettings,
        getChatState: () => {
          const cur = latestDataForProxyRef.current;
          const cardId = cur?.config.activeCardId;
          if (!cardId || !cur?.storyRevision || companionMode || pendingUserTextRef.current ||
              cur.pendingSwipe || updateFlowLockedRef.current) return null;
          const chatSlot = cur.activeChatSlot || 'default';
          const view = chatViewRef.current.view;
          const buffer = contextReader.current().chat;
          // 扩展可以自行重排 chat。即使两条消息文字相同，也不能沿用重排前的楼层下标。
          if (buffer.length !== view.rows.length || view.rows.some((row, i) => row !== buffer[i])) return null;
          const variables = readChatVariables(cardId, chatSlot);
          return variables && { cardId, chatSlot, variables, revision: cur.storyRevision, targets: view.targets };
        },
        acceptChatVariables,
        acceptChatEdit,
      },
      effectiveBaseUrl,
    );
    window.fetch = createChatApiFetch(stFetch, handleApiProxy, effectiveBaseUrl);
    // 手机浏览器直接下载。Companion 禁止写入桌面导出目录，拦截会重复上传并误报失败。
    const uninstallExportBridge = companionMode ? undefined : installWindowExportBridge(window, handleExportFile);

    return () => {
      uninstallExportBridge?.();
      if (previous) host.SillyTavern = previous; else delete host.SillyTavern;
      if (previousEjsTemplate) host.EjsTemplate = previousEjsTemplate; else delete host.EjsTemplate;
      if (host.SlashCommandParser === slashRegistry.SlashCommandParser) delete host.SlashCommandParser;
      if (host.SlashCommand === slashRegistry.SlashCommand) delete host.SlashCommand;
      window.fetch = originalFetch;
    };
  }, [handleApiProxy, handleExportFile, saveExtensionSettings, collectAvailableWorldbookNames, companionMode]);

  hostMountEnabledRef.current = hostMountEnabled;
  const readerRegexScripts = useMemo(() => {
    const base = data?.activeDisplayRegexScripts ?? [];
    if (!hasManagedExtensions || !displayRules.length) return base;
    const ids = new Set(base.map(rule => rule.id).filter(Boolean));
    return [...displayRules.filter(rule => !rule.id || !ids.has(rule.id)), ...base];
  }, [data?.activeDisplayRegexScripts, hasManagedExtensions, displayRules]);
  const userDisplayRegexScripts = useMemo(
    () =>
      readerRegexScripts.filter(
        (s) =>
          !s.disabled &&
          Boolean(s.findRegex?.trim()) &&
          !(s.promptOnly && !s.markdownOnly) &&
          (s.strictPlacement || s.placement?.length ? s.placement?.includes(1) : true),
      ),
    [readerRegexScripts],
  );
  // 扩展可在启动后才注册显示正则。等真实楼层提交到 DOM，再通知它们重新扫描占位元素。
  useEffect(() => {
    if (hasManagedExtensions && tab === 'chat' && displayRules.length) {
      void eventSource.emit(ST_EVENT_TYPES.MORE_MESSAGES_LOADED);
    }
  }, [hasManagedExtensions, tab, displayRules, eventSource]);
  useHostModulePatch(hostMountEnabled && (needsScriptHistory || !!hasManagedExtensions), hasManagedExtensions ? extensionSession.runtime.resources : undefined);

  const {
    activation, loadedManagedExtIds, managedExtErrors, managedExtUpdateChecks, managedExtStatuses,
    importManagedExtensions, installManagedExtensionFromUrl, installingCatalogUrl, checkManagedExtensionUpdates,
    updateManagedExtension, updateAllManagedExtensions, deleteManagedExtension,
  } = useManagedExtensions(extensionSession, {
    appRef, data, setData, latestDataForProxyRef, setStatusMsg, eventSource, stageUploadText, beginExtensionCapture,
    hostMountEnabled, settingsState,
    waitingForHelper: !extensionHelper || failedFrontendSig === enabledHelperSig ? false
      : !frontend ? 'frontend' : !runtimeReady ? 'iframe' : false,
  });

  const cardRegexRevision = activeCard?.regexRevision;

  useEffect(() => {
    setCardFrontend(null);
    setMvuSchemaCount(0);
    setScriptErrors([]);
    toolRegistry.clearHelperTools();
  }, [enabledHelperSig, toolRegistry]);
  useEffect(() => {
    return () => {
      toolRegistry.clearHelperTools();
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
    setFailedFrontendSig(undefined);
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
        if (cancelled) return;
        setFailedFrontendSig(enabledHelperSig);
        setStatusMsg('前端资源加载失败，请在「状态与设置 → 状态总览」重新加载。');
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
      const { previousRevision, storyRevision } = result.structuredContent ?? {};
      if (!currentStat || (version !== statWriteVersion.current && !storyRevision)) return;
      setData(prev => {
        const card = prev?.cards.find(item => item.id === prev.config.activeCardId);
        if (!prev || (prev.config.activeCardId || 'default') !== expected.cardId ||
            (prev.activeChatSlot || 'default') !== expected.chatSlot ||
            (prev.storyTurns.at(-1)?.turnId ?? null) !== expected.turnId ||
            (card?.activeGreetingIndex ?? 0) !== expected.greetingIndex) return prev;
        // 脚本改楼层变量会重写当前记录。只衔接本窗口已知的版本，避免把别处的正文改动误当成已读取。
        const advance = typeof storyRevision === 'string' && previousRevision === prev.storyRevision;
        const next = advance ? {
          ...prev, storyRevision, chatSlots: prev.chatSlots?.map(slot =>
            slot.slotId === expected.chatSlot ? { ...slot, revision: storyRevision } : slot),
        } : prev;
        if (version !== statWriteVersion.current || stableStringify(prev.statData ?? {}) === stableStringify(currentStat)) return next;
        return { ...next, statData: currentStat };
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
      if (
        !Number.isFinite(targetIdx) ||
        selectingGreeting.current ||
        swiping.current ||
        Boolean(imPendingRef.current) ||
        updateFlowLockedRef.current
      ) {
        return;
      }
      const curData = latestDataForProxyRef.current;
      if (curData?.pendingSwipe) return;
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
          const row0 = chatBufferRef.current[0];
          if (row0) {
            row0.swipe_id = wrapped;
            row0.mes = nextOpening;
            row0.message = nextOpening;
          } else {
            chatBufferRef.current[0] = {
              name: curCard.name,
              is_user: false,
              is_system: false,
              mes: nextOpening,
              message: nextOpening,
              swipe_id: wrapped,
              swipes: greetings.slice(),
            };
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

  // 先切换变量，再通知插件。CHAT_CHANGED 回调可能在第一个 await 前就读取并写回聊天变量。
  const scoped = useScopedVariables(appRef, data, broadcastScopedVars);
  const { scopedVarsRef, activeScopedVars, readChatVariables, acceptChatVariables } = scoped;
  const metadata = useChatMetadata(appRef, data, scoped, chatView, chatReset);
  const extensionHistory = useExtensionHistory({
    scope: proxyScope, rows: chatView.rows, buffer: chatBuffer, runtime: extensionSession.runtime,
    execute: slashRegistry.executeSlashCommandsWithOptions, metadata, uuid: hostUuidv4,
    current: () => metadata.isCurrent() && !pendingSwipeView.current && chatViewRef.current.hasManagedExtensions
      ? { ...chatViewRef.current, settings: extensionSettingsRef.current, name: activeCard?.name } : undefined,
  });

  // 只比较已提交的楼层总数。翻页、取消输入和临时候选都不是删除。
  // 助手 iframe 已在同步历史时自行发出本地事件，宿主只通知 ST 扩展。
  const lastHistory = useRef<{ cardKey: string; slotKey: string; count: number } | undefined>(undefined);
  useEffect(() => {
    const previous = lastHistory.current;
    if (!data || data.panelPreview || data.pendingSwipe) {
      lastHistory.current = undefined;
      return;
    }
    const count = (data.earlierFloorCount ?? 0) + countStoryFloors(data.storyTurns);
    lastHistory.current = { cardKey, slotKey, count };
    if (previous && previous.cardKey === cardKey && previous.slotKey === slotKey && count < previous.count) {
      void eventSource.emit(ST_EVENT_TYPES.MESSAGE_DELETED, chatView.rows.length);
    }
  }, [cardKey, slotKey, data?.panelPreview, data?.pendingSwipe, data?.storyTurns, data?.earlierFloorCount, chatView, eventSource]);

  // Broadcast CHAT_CHANGED ('chat_id_changed') to all mounted iframes when active card or chat slot switches
  const prevBroadcastScopeRef = useRef<string | undefined>(undefined);
  const pendingChatChange = useRef(false);
  useEffect(() => {
    const slot = data?.activeChatSlot;
    if (!slot) return;
    const scopeKey = proxyScope;
    if (prevBroadcastScopeRef.current !== undefined && prevBroadcastScopeRef.current !== scopeKey) {
      broadcastScopedVars({ type: 'tavern:chatChanged', chatId: slot, variables: scopedVarsRef.current.chat ?? {} });
      pendingChatChange.current = true;
    }
    prevBroadcastScopeRef.current = scopeKey;
    if (!pendingChatChange.current) return;
    // 切档会重建助手 iframe。上一帧的 ready 仍可能为真，扩展此时拿不到新档的世界书接口。
    // 等当前窗口就绪再通知扩展。资源加载失败时仍让其它订阅者收到切档事件。
    if (extensionHelper && failedFrontendSig !== enabledHelperSig &&
        (!runtimeReady || !runtimeRef.current?.generationBridge())) return;
    pendingChatChange.current = false;
    void eventSource.emit(ST_EVENT_TYPES.CHAT_CHANGED, slot).catch(() => {});
  }, [proxyScope, broadcastScopedVars, eventSource,
    extensionHelper, enabledHelperSig, failedFrontendSig, runtimeReady]);

  const handleScriptError = useCallback((scriptName: string, message: string, detail?: string) => {
    recordScriptFailure(scriptName, detail);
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

  const {
    loadWorldInfo, saveWorldInfo, deleteWorldInfo, reloadWorldInfoEditor, persistWorldbook, invalidateWorldbookCache,
    handleGetWorldbook, handleReplaceWorldbook, flushWorldbookWrites,
  } = useWorldbookBridge({
    appRef, cardKey, slotKey, setData, setStatusMsg, stageUploadText, worldbookCacheRef,
    syncWorldbookNamesState, collectAvailableWorldbookNames, eventSource, scheduleBootstrapSync, handleScriptError,
  });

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
      const currentChatView = chatViewRef.current.view;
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
            stageHelperInput(text);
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

  const runtimeFrontend =
    needsScriptHistory && historicalIds !== '[]' && hydratedSnapshots !== savedSnapshots ? null : frontend;
  const bridgeScope =
    hostMountEnabled && activeCard && runtimeFrontend && (runtimeFrontend.helperScripts.length || extensionHelper)
      ? JSON.stringify([enabledHelperSig, slotKey, runtimeRevision, data?.config.userName])
      : undefined;
  const panelScope = runtimeFrontend?.helperScripts.length ? bridgeScope : undefined;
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
  const compatProbeSigRef = useRef<string>('');
  const [compatMesTextHasExternalUi, setCompatMesTextHasExternalUi] = useState(false);

  useEffect(() => {
    if (!panelScope) {
      compatProbeSigRef.current = '';
      return;
    }
    const host = compatMesTextRef.current;
    if (!host) return;
    const urls = extractLatestImageUrls(panelNarrative);
    const sig = JSON.stringify([panelScope, urls]);
    if (compatProbeSigRef.current === sig) return;
    compatProbeSigRef.current = sig;
    host.querySelectorAll('img[data-tavern-probe-img="1"]').forEach((node) => node.remove());
    for (const url of urls) {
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
      Array.from(host.childNodes).some((node) => {
        if (node.nodeType === 1) return (node as Element).getAttribute('data-tavern-probe-img') !== '1';
        if (node.nodeType === 3) return Boolean(node.textContent && node.textContent.trim().length > 0);
        return false;
      });
    setCompatMesTextHasExternalUi(checkExternalUi());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setCompatMesTextHasExternalUi(checkExternalUi());
    });
    observer.observe(host, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [panelScope]);

  const allGreetings = activeCard?.allGreetings?.length ? activeCard.allGreetings : [activeCard?.firstMessage ?? ''];
  const gIdx = Math.max(0, Math.min(allGreetings.length - 1, activeCard?.activeGreetingIndex ?? 0));

  function restoreSwipe(base: BootstrapData) {
    if (!base.pendingSwipe) return Promise.resolve(undefined);
    return callTool('story_app_swipe_reply', {
      cardId: base.config.activeCardId, chatSlot: base.activeChatSlot || 'default',
      turnId: base.storyTurns.at(-1)?.turnId ?? null, direction: 'restore', restoreId: base.pendingSwipe,
    });
  }

  async function swipeReply(direction: -1 | 1) {
    if (!data || visibility.writing.current || swiping.current || pendingSend || sendingRef.current || updateFlowLocked) return;
    const restoreFocus = typeof document !== 'undefined' && document.activeElement === composerRef.current;
    let triggeredGeneration = false;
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
        triggeredGeneration = true;
        // A single trusted ArrowRight requests one new candidate, never a background retry.
        await sendTextToChat(result.swipe.prompt, undefined, result);
      } else {
        emitHostEvent(ST_EVENT_TYPES.MESSAGE_SWIPED, [chatView.rows.length - 1]);
        setStatusMsg(`已切换至第 ${(result.swipe.index ?? 0) + 1}/${result.swipe.count} 条回复`);
      }
    } finally {
      swiping.current = false;
      setRollingBack(false);
      if (restoreFocus && !triggeredGeneration && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          if (!document.querySelector('dialog[open]')) composerRef.current?.focus();
        });
      }
    }
  }

  const visibility = useTurnVisibility(data, callTool, setStatusMsg,
    () => sendingRef.current || swiping.current || selectingGreeting.current || Boolean(pendingSend));
  const controls = readerControls({
    savingVisibility: visibility.saving,
    canMessage, rollingBack, updateFlowLocked, waiting: Boolean(pendingSend),
    editingPlayer: Boolean(playerEdit), editingTurn: Boolean(editingTurnId),
    editingOpening, jumpingGreeting, pendingSwipe: Boolean(data?.pendingSwipe),
  });
  const readerArrowEnabled = Boolean(
    tab === 'chat' && data && !data.panelPreview && activeCard && controls.allowArrows,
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
  const { uiScale, uiTheme, proseFontSize, proseLineHeight, readingWidth } = settingsDrafts.appearance;
  const settingsActions = { appRef, callTool, setStatusMsg, setData };


  const shellStyle = {
    zoom: uiScale / 100,
    height: `${(10000 / uiScale).toFixed(2)}vh`,
    '--prose-font-size': `${proseFontSize}px`,
    '--prose-line-height': String(proseLineHeight),
    '--reading-max-width': readingWidth,
  } as React.CSSProperties;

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
    <div className={`app-shell${companionMode ? ' is-companion-web' : ''}`} data-ui-theme={uiTheme} style={shellStyle}>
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
        onSetInput={readOnly ? undefined : stageHelperInput}
        onSendMessage={readOnly ? undefined : (text) => {
          const draft = text ?? composerRef.current?.value ?? composerTextRef.current;
          if (!draft.trim()) {
            setHelperNotice('未收到待发送的文本，请先输入内容或重新选择选项。');
            return Promise.resolve(false);
          }
          return sendTextToChat(draft, { helper: true });
        }}
        onRestartRequested={() => setRuntimeRevision((r) => r + 1)}
        runtimeRevision={runtimeRevision}
        onReadyChange={setRuntimeReady}
        frontend={runtimeFrontend && data.chatWorldbookName !== undefined
          ? { ...runtimeFrontend, chatWorldbookName: data.chatWorldbookName }
          : runtimeFrontend}
        panelScope={bridgeScope}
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
        const completedPendingRestart =
          updateInstall.status === 'completed' &&
          Boolean(updateInstall.version) &&
          manifestVersion === updateInstall.version;
        const hasMismatch = !completedPendingRestart && Boolean(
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
        pendingSend={Boolean(pendingSend)}
        submitting={updateSubmitting}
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
      {(keepReader || panelScope) && (
        <ReaderStream
          visible={tab === 'chat'}
          view={{
            extensionRows, blocks, data, activeCard, edits: readerEdits, callTool, setStatusMsg, unknownTagMode,
            proseBeautifierScripts: activeProseBeautifierScripts,
            renderer: {
              cardContext: floorCardContext, onApiProxy: handleApiProxy, onHelperControl: handleHelperControl,
              onExportFile: handleExportFile, regexScripts: readerRegexScripts,
              enableRegex: enableRegexBeautify, scopedVariables: activeScopedVars, storyTurns: turnsWithCachedStat,
              worldbookNames: frontend?.worldbookNames,
              charWorldbookName: activeCard?.charWorldbookName || frontend?.charWorldbookName,
              onSendMessage: sendTextToChat, onUpdateStatData: handleSilentStatUpdate,
              onGetWorldbook: handleGetWorldbook, onReplaceWorldbook: handleReplaceWorldbook,
              onMutateMessages: handleMutateMessages,
            },
            onEdited(messageId) {
              emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [messageId]);
              emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [messageId]);
            },
            onFill(text, source) {
              composerTextRef.current = text;
              setComposerText(text);
              setStatusMsg(source === 'user' ? '已将内容填入下方输入框' : '已将选项填入下方输入框');
            },
          }}
          opening={{
            hasOpening: Boolean(activeCard && opening), panelScope, compatMesTextRef, compatMesTextHasExternalUi,
            allOpeningGreetings: allGreetings, openingGreetingIdx: gIdx, onSelectGreeting: handleSelectGreeting,
          }}
          history={{ hiddenFloors, visibleFloorLimit, loadingEarlier, loadEarlierFloors }}
          turns={{
            changeVisibility: visibility.change,
            entries: visible.fullEntries, recentCount: recent.fullEntries.length, companionMode, controls, latestReplyRef,
            hasDraft: Boolean(composerText.trim()), userDisplayRegexScripts, floorStatMap, storedChat,
            loadFloorSnapshot, submitPlayerEdit, prepareReplay,
          }}
          pendingSend={pendingSend}
          hasSubmission={preparing || Boolean(submissionIdRef.current)}
          restorePendingInput={restorePendingInput}
          chatEndRef={chatEndRef}
          setTab={setTab}
        />
      )}
      {hostMountEnabled && <ReaderExtensionMenu inChat={tab === 'chat'} onItemsChange={setExtMenuHasItems} />}
      {keepReader && (
        <ReaderComposer
          visible={tab === 'chat'}
          controls={controls}
          readOnly={readOnly}
          companionMode={companionMode}
          mobileToolsOpen={mobileToolsOpen}
          setMobileToolsOpen={setMobileToolsOpen}
          draft={{ composerRef, composerTextRef, composerText, setComposerText, sendTextToChat }}
          shortcuts={{
            helperScripts: frontend?.helperScripts, buttonOverrides, runtimeReady, sendingRef, runtimeRef,
          }}
          generationReceipt={generationReceipt?.scope === proxyScope ? generationReceipt : undefined}
          toolbar={{
            data, hasCard: Boolean(activeCard), statusMsg, setStatusMsg, callTool, appRef, changeVisibility: visibility.change,
            extensionMenu: hostMountEnabled ? extMenuHasItems : undefined,
            handleImportChatHistory, prepareReplay, handleSelectDirectorSubagent,
            switchingWriter: enhancedConfirmBusy || subagentSwitching,
          }}
          onRestore={() => void swipeReply(-1)}
        />
      )}
      {companionMode && <CompanionMobileToast message={statusMsg} />}

      <UserPersonas open={tab === 'personas'} request={requestPersonas} onSnapshot={onPersonaSnapshot}
        activeCardId={data.config.activeCardId} cards={data.cards}
        refresh={personaRefresh} pending={Boolean(pendingSend)} />

        <div className="main-scroll" style={tab === 'chat' || tab === 'personas' ? { display: 'none' } : undefined}>
          {tab === 'cards' && (
            <CardsTab actions={libraryActions} library={cardLibrary} scripts={scriptLibrary}
              data={data} activeCard={activeCard} busy={regexBusy || Boolean(pendingSend) || updateFlowLocked} />
          )}

          {tab === 'presets' && (
            <PresetsTab actions={libraryActions} editor={presetEditor} scripts={scriptLibrary}
              data={data} activePreset={activePreset} />
          )}

          {tab === 'lorebooks' && (
            <WorldbooksTab actions={libraryActions} browser={worldbookBrowser} data={data} activeCard={activeCard}
              setData={setData} persistWorldbook={persistWorldbook} invalidateWorldbookCache={invalidateWorldbookCache}
              effectiveWorldInfoSortOrder={effectiveWorldInfoSortOrder} setWorldInfoSortOrder={setWorldInfoSortOrder}
              worldInfoSortLocked={worldInfoSortLocked} />
          )}

          {tab === 'memory' && (
            <MemoryPanel
              data={data} actions={settingsActions} drafts={settingsDrafts.memory}
              memorySubTab={memorySubTab} setMemorySubTab={setMemorySubTab}
              pendingSend={Boolean(pendingSend)} updateFlowLocked={updateFlowLocked}
            />
          )}

          {tab === 'state' && (
            <>
              <SettingsTabs
                stateSubTab={stateSubTab} setStateSubTab={setStateSubTab}
                companionMode={companionMode} hostMountEnabled={hostMountEnabled} config={data.config}
              />
              {stateSubTab === 'overview' && (
                <RuntimeDiagnostics appRef={appRef} companionMode={companionMode} onExportFile={handleExportFile} />
              )}
              {stateSubTab === 'overview' && (
                <SettingsOverview
                  data={data} mvuSchemaCount={mvuSchemaCount} scriptErrors={scriptErrors}
                  onClearErrors={() => setScriptErrors([])}
                  needsFrontend={needsFrontend} onRetry={() => setFrontendRetry(n => n + 1)}
                >
                  {frontend && (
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
                  )}
                </SettingsOverview>
              )}
              {stateSubTab === 'text' && <TextSettings data={data} actions={settingsActions} />}
              {!companionMode && stateSubTab === 'extensions' && (
                <ExtensionSettings
                  actions={settingsActions}
                  statuses={managedExtStatuses}
                  extensions={data.managedExtensions ?? []}
                  hostMountEnabled={hostMountEnabled}
                  loadedIds={loadedManagedExtIds}
                  errors={managedExtErrors}
                  updateChecks={managedExtUpdateChecks}
                  busy={regexBusy || Boolean(data.panelPreview)}
                  onImportFiles={importManagedExtensions}
                  helpers={data.globalHelperScripts}
                  onToggleHelper={scriptLibrary.toggleGlobalHelper}
                  onSetWriterAdapter={scriptLibrary.setWriterAdapter}
                  onImportHelper={scriptLibrary.importGlobalHelpers}
                  onInstallUrl={installManagedExtensionFromUrl}
                  installingCatalogUrl={installingCatalogUrl}
                  onCheckUpdates={checkManagedExtensionUpdates}
                  onUpdateExtension={updateManagedExtension}
                  onUpdateAll={updateAllManagedExtensions}
                  onDelete={deleteManagedExtension}
                />
              )}
              {stateSubTab === 'connect' && (
                <ConnectionSettings
                  data={data} actions={settingsActions} companionMode={companionMode}
                  relayAuthorized={relayAuthorized} pendingProxySetting={pendingProxySetting}
                  setPendingProxySetting={setPendingProxySetting}
                />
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
                  pendingSend={Boolean(pendingSend)}
                  submitting={updateSubmitting}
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
                <AppearanceSettings
                  config={data.config} drafts={settingsDrafts.appearance} callTool={callTool}
                  updateFlowLocked={updateFlowLocked} visibleFloorLimit={visibleFloorLimit}
                  fullscreenSettings={fullscreenSettings}
                />
              )}
              {stateSubTab === 'runtime' && (
                <RuntimeSettings
                  data={data} activeCard={activeCard} actions={settingsActions}
                  blockSlotChanges={controls.blockVisibility}
                  pendingSend={Boolean(pendingSend)} updateFlowLocked={updateFlowLocked}
                  writerSwitchLocked={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                  handleSelectDirectorSubagent={handleSelectDirectorSubagent}
                />
              )}
            </>
          )}

          {hostMountEnabled && <ExtensionSettingsSlots visible={tab === 'state' && stateSubTab === 'extensions'} />}
          {tab !== 'chat' && tab !== 'personas' && <div className="status-banner">{statusMsg}</div>}
        </div>
    </div>
  );
}
