import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { recordDiagnostic } from './runtime-diagnostics';
import { isPreparationStage } from './compat/sandbox-protocol';
import { normalizeScriptButtons } from '../core/helper-scripts';
import type { ScriptInjectedPrompt, TavernHelperScriptButton } from '../core/types';
import { replyToApiProxy, type SandboxApiProxy } from './sandbox-api-proxy';
import { stableStringify } from './stable-json';
import type { SandboxExportHandler } from './export-bridge';
import {
  buildHelperScriptsStageHtml,
  installPanelBridge,
  buildSandboxedSrcDoc,
  parseSlashCommandAction,
  normalizeSandboxMessageOps,
  replyToHelperControl,
  type SandboxHelperControlHandler,
  type SandboxMessageMutator,
  type SandboxRegexScript,
  type SandboxScopedVariables,
  type SandboxWorldbookEntry,
  type SandboxStatUpdate,
} from './sandbox-shim';
import type { CardFrontendPayload } from './TavernFrontendHost';
import type { HelperGenerationBridge } from './compat/extension-generation';

export interface MvuZodRuntimeHandle {
  generationBridge: () => HelperGenerationBridge | undefined;
  getScriptHostExport: (scriptId: string, key: string) => unknown;
  previewSettlement: (turnId: string) => void;
  clickButton: (scriptId: string, buttonName: string) => void;
  prepareGeneration: (userText: string, generationType?: string) => Promise<ScriptInjectedPrompt[]>;
  syncWorldbookNames: (names: string[], globalNames?: string[]) => void;
}

interface MvuZodRuntimeHostProps {
  ref?: React.Ref<MvuZodRuntimeHandle>;
  runtimeRevision?: number;
  panelScope?: string;
  onScriptButtonsSync?: (scriptId: string, buttons: TavernHelperScriptButton[]) => void;
  onWorldInfoSortSync?: (sync: { value?: string; disabled?: boolean } | null) => void;
  onApiProxy?: SandboxApiProxy;
  onHelperControl?: SandboxHelperControlHandler;
  onExportFile?: SandboxExportHandler;
  presetNames?: string[];
  activePresetName?: string | null;
  onReadyChange?: (ready: boolean) => void;
  frontend: CardFrontendPayload | null;
  statData: Record<string, unknown>;
  scopedVariables?: SandboxScopedVariables;
  userName: string;
  chatSlot?: string;
  activeGreetingIndex?: number;
  storyTurns: Array<{ index: number; turnId?: string; userMessage?: string; narrative: string; statData?: Record<string, unknown> }>;
  regexScripts?: SandboxRegexScript[];
  onUpdateStatData: SandboxStatUpdate;
  onSettlementPreview?: SandboxStatUpdate;
  onGetWorldbook?: (bookName: string) => Promise<{ found: boolean; entries: SandboxWorldbookEntry[] }>;
  onReplaceWorldbook?: (bookName: string, entries: SandboxWorldbookEntry[], allowEmpty?: boolean) => void;
  onMutateMessages?: SandboxMessageMutator;
  onSelectGreeting?: (index: number) => void;
  onSchemaCountChange?: (count: number) => void;
  onScriptError?: (scriptName: string, message: string, detail?: string) => void;
  /** No explicit text means a bare /trigger on the live composer. */
  onSendMessage?: (text?: string) => Promise<boolean>;
  onSetInput?: (text: string) => void;
  onNotice?: (text: string) => void;
  onRestartRequested?: () => void;
}

/**
 * Silent background sandbox iframe that auto-runs enabled card/preset helper scripts
 * (such as MVU Zod `registerMvuSchema` scripts) so Zod validation and derived fields
 * stay active automatically across turns without requiring manual stage mounting.
 */
export function MvuZodRuntimeHost({
  ref,
  runtimeRevision = 0,
  panelScope,
  onScriptButtonsSync,
  onWorldInfoSortSync,
  onApiProxy,
  onHelperControl,
  onExportFile,
  presetNames,
  activePresetName,
  onReadyChange,
  frontend,
  statData,
  scopedVariables,
  userName,
  chatSlot,
  activeGreetingIndex,
  storyTurns,
  regexScripts,
  onUpdateStatData,
  onSettlementPreview,
  onGetWorldbook,
  onReplaceWorldbook,
  onMutateMessages,
  onSelectGreeting,
  onSchemaCountChange,
  onScriptError,
  onSendMessage,
  onSetInput,
  onNotice,
  onRestartRequested,
}: MvuZodRuntimeHostProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const bridgeCleanupRef = useRef<(() => void) | null>(null);
  const helperStage = useRef<{ frame: HTMLIFrameElement; cardId: string } | null>(null);
  const iframeLoadedRef = useRef<boolean>(false);
  const pendingPreparesRef = useRef(new Map<string, { resolve: (prompts: ScriptInjectedPrompt[]) => void; timer: number }>());
  const prepareSeqRef = useRef(0);
  useImperativeHandle(ref, () => ({
    generationBridge() {
      const target = iframeRef.current?.contentWindow;
      return (target as (Window & { __tavernGenerationBridge?: HelperGenerationBridge }) | null)?.__tavernGenerationBridge;
    },
    getScriptHostExport(scriptId, key) {
      const target = iframeRef.current?.contentWindow as (Window & {
        __tavernGetScriptHostExport?: (scriptId: string, key: string) => unknown;
      }) | null;
      if (!target || !iframeLoadedRef.current) return;
      try {
        const exported = target.__tavernGetScriptHostExport?.(scriptId, key);
        // 其它脚本或扩展可能已从 iframe 外部接管同名字段，不触发未知的 getter。
        if (Object.getOwnPropertyDescriptor(window, key)?.value === exported) return exported;
      } catch {
        // 忽略已卸载或跨域的 iframe。
      }
    },
    previewSettlement(turnId) {
      if (onSettlementPreview) iframeRef.current?.contentWindow?.postMessage({ type: 'tavern:previewSettlement', turnId }, '*');
    },
    clickButton(scriptId, buttonName) {
      iframeRef.current?.contentWindow?.postMessage({ type: 'tavern:scriptButtonClick', scriptId, buttonName }, '*');
    },
    syncWorldbookNames(names, globalNames) {
      const target = iframeRef.current?.contentWindow;
      if (!target) return;
      try {
        (target as Window & { __tavernSyncWorldbookNames?: (n?: string[], g?: string[]) => void })
          .__tavernSyncWorldbookNames?.(names, globalNames);
      } catch {
        // ignore cross-origin or detached frame
      }
      try {
        target.postMessage(
          {
            type: 'tavern:worldbookNamesSync',
            worldbookNames: names,
            ...(globalNames ? { globalWorldbookNames: globalNames } : {}),
          },
          '*',
        );
      } catch {
        // ignore
      }
    },
    prepareGeneration(userText, generationType = 'normal') {
      const target = iframeRef.current?.contentWindow;
      if (!target || !iframeLoadedRef.current) return Promise.resolve([]);
      const requestId = `prep-${++prepareSeqRef.current}-${Date.now()}`;
      return new Promise<ScriptInjectedPrompt[]>((resolve) => {
        const timer = window.setTimeout(() => {
          pendingPreparesRef.current.delete(requestId);
          recordDiagnostic({ source: 'helper', event: 'prepare.failed', level: 'warn', reason: 'timeout' });
          resolve([]);
        }, 195_000);
        pendingPreparesRef.current.set(requestId, { resolve, timer });
        try {
          target.postMessage({ type: 'tavern:prepareGeneration', requestId, userText, generationType }, '*');
        } catch (error) {
          recordDiagnostic({ source: 'helper', event: 'prepare.failed', level: 'error', reason: 'transport', error });
          window.clearTimeout(timer);
          pendingPreparesRef.current.delete(requestId);
          resolve([]);
        }
      });
    },
  }), [onSettlementPreview]);
  const lastPushedJsonRef = useRef<string>('');
  const bakedStatJsonRef = useRef<string>('');
  const latestStatDataRef = useRef<Record<string, unknown>>(statData ?? {});
  const lastTurnIndex = storyTurns.at(-1)?.index ?? 0;
  const scopeKey = JSON.stringify([chatSlot, activeGreetingIndex, storyTurns.at(-1)?.turnId]);
  const prevScopeRef = useRef(scopeKey);
  const prevTurnIndexRef = useRef(lastTurnIndex);
  const prevChatSlotRef = useRef<string | undefined>(chatSlot);
  const widgetId = useMemo(() => `mvuzod-${Math.random().toString(36).slice(2, 9)}`, []);

  latestStatDataRef.current = statData ?? {};

  const enabledScripts = frontend?.helperScripts ?? [];
  const scriptsSignature = useMemo(
    () =>
      frontend
        ? JSON.stringify([frontend.cardId, frontend.presetId, runtimeRevision, panelScope, enabledScripts.map(s => [s.id, s.name, s.source, s.contentHash, s.content.length, s.button, s.writerAdapter])])
        : '',
    [frontend, enabledScripts, runtimeRevision, panelScope],
  );

  useLayoutEffect(() => {
    for (const pending of pendingPreparesRef.current.values()) {
      window.clearTimeout(pending.timer);
      pending.resolve([]);
    }
    pendingPreparesRef.current.clear();
    onReadyChange?.(false);
    onSchemaCountChange?.(0);
    onWorldInfoSortSync?.(null);
    iframeLoadedRef.current = false;
    lastPushedJsonRef.current = '';
    prevTurnIndexRef.current = lastTurnIndex;
    prevScopeRef.current = scopeKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptsSignature, userName, onSchemaCountChange, onReadyChange]);

  useEffect(() => {
    const onMessage = (evt: MessageEvent) => {
      if (evt.source !== iframeRef.current?.contentWindow) return;
      const msg = evt.data;
      if (!msg || typeof msg !== 'object' || msg.widgetId !== widgetId) return;
      if (msg.type === 'tavern:alert' && typeof msg.text === 'string') {
        onNotice?.(msg.text);
      } else if (msg.type === 'tavern:slash' && typeof msg.cmd === 'string') {
        // The helper runtime owns its own iframe, separate from the floor renderers.
        const action = typeof msg.triggerText === 'string' && msg.triggerText.trim()
          ? { action: 'send' as const, text: msg.triggerText }
          : parseSlashCommandAction(msg.cmd);
        const source = evt.source as Window;
        const reply = (ok: boolean) => {
          if (typeof msg.requestId !== 'string' || source !== iframeRef.current?.contentWindow) return;
          source.postMessage({ type: 'tavern:slashResult', widgetId, requestId: msg.requestId, ok }, '*');
        };
        if (msg.chatSlot && msg.chatSlot !== (chatSlot || 'default')) {
          reply(false);
          return;
        }
        // 独立 /trigger 省略参数，让宿主读实时草稿。用户清空后不能再发送旧文本。
        // 同链 /setinput A || /trigger 则直接传 A，避免等 UI 刷新。见 helper-message-writeback.test.ts。
        if (msg.triggerComposer === true && onSendMessage) {
          void onSendMessage().then(reply, () => reply(false));
        } else if (action?.action === 'send' && onSendMessage) {
          void onSendMessage(action.text).then(reply, () => reply(false));
        } else if (action?.action === 'setInput' && onSetInput) {
          onSetInput(action.text);
        } else if (action?.action === 'selectGreeting' && typeof action.index === 'number' && onSelectGreeting) {
          onSelectGreeting(action.index);
          reply(true);
        } else {
          if (typeof msg.requestId === 'string' || action?.action === 'send' || action?.action === 'setInput') {
            onNotice?.('当前面板无法执行这条助手指令。');
          }
          reply(false);
        }
      } else if (msg.type === 'tavern:restartHelperRuntime') {
        onRestartRequested?.();
      } else if (msg.type === 'tavern:apiProxy') {
        void replyToApiProxy(evt.source as Window, msg, onApiProxy);
      } else if (msg.type === 'tavern:helperControl') {
        replyToHelperControl(evt.source as Window, msg, onHelperControl);
      } else if (msg.type === 'tavern:exportFile' && typeof msg.filename === 'string' && typeof msg.content === 'string') {
        void onExportFile?.({
          filename: msg.filename,
          content: msg.content,
          encoding: msg.encoding === 'base64' ? 'base64' : 'utf8',
          mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : undefined,
        });
      } else if (msg.type === 'tavern:prepareGenerationStage') {
        if (pendingPreparesRef.current.has(msg.preparationId) && isPreparationStage(msg.stage)) {
          recordDiagnostic({ source: 'helper', event: msg.stage });
        }
      } else if (msg.type === 'tavern:prepareGenerationResult' && typeof msg.requestId === 'string') {
        const pending = pendingPreparesRef.current.get(msg.requestId);
        if (pending) {
          window.clearTimeout(pending.timer);
          pendingPreparesRef.current.delete(msg.requestId);
          const prompts = Array.isArray(msg.prompts) ? (msg.prompts as ScriptInjectedPrompt[]) : [];
          pending.resolve(prompts);
        }
      } else if (msg.type === 'tavern:scriptButtonsSync' && typeof msg.scriptId === 'string' && Array.isArray(msg.buttons)) {
        onScriptButtonsSync?.(msg.scriptId, normalizeScriptButtons(msg.buttons));
      } else if (msg.type === 'tavern:worldInfoSortSync') {
        onWorldInfoSortSync?.({
          value: typeof msg.value === 'string' ? msg.value : undefined,
          disabled: typeof msg.disabled === 'boolean' ? msg.disabled : undefined,
        });
      } else if (msg.type === 'tavern:schemaRegistered' && typeof msg.count === 'number') {
        onSchemaCountChange?.(msg.count);
      } else if (msg.type === 'tavern:settlementPreview' && msg.statData && typeof msg.statData === 'object') {
        onSettlementPreview?.(msg.statData, msg.scope);
      } else if (msg.type === 'tavern:updateStat' && msg.statData && typeof msg.statData === 'object') {
        const nextJson = stableStringify(msg.statData);
        if (msg.scope?.messageVariables || nextJson !== lastPushedJsonRef.current) {
          lastPushedJsonRef.current = nextJson;
          onUpdateStatData(msg.statData as Record<string, unknown>, msg.scope);
        }
      } else if (msg.type === 'tavern:worldbookGet' && typeof msg.requestId === 'string' && typeof msg.bookName === 'string') {
        const reqId = msg.requestId;
        const bName = msg.bookName;
        if (onGetWorldbook) {
          onGetWorldbook(bName).then((res) => {
            try {
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'tavern:worldbookResponse', requestId: reqId, bookName: bName, found: res.found, entries: res.entries },
                '*',
              );
            } catch {
              // ignore
            }
          });
        } else {
          try {
            iframeRef.current?.contentWindow?.postMessage(
              { type: 'tavern:worldbookResponse', requestId: reqId, bookName: bName, found: false, entries: [] },
              '*',
            );
          } catch {
            // ignore
          }
        }
      } else if (msg.type === 'tavern:worldbookReplace' && typeof msg.bookName === 'string' && Array.isArray(msg.entries)) {
        onReplaceWorldbook?.(msg.bookName, msg.entries as SandboxWorldbookEntry[], Boolean(msg.allowEmpty));
      } else if (msg.type === 'tavern:mutateMessages' && typeof msg.requestId === 'string') {
        const requestId = msg.requestId;
        const ops = normalizeSandboxMessageOps(msg.ops);
        const reply = (results: Array<{ ok: boolean; reason?: string }>) => {
          try {
            iframeRef.current?.contentWindow?.postMessage(
              { widgetId, type: 'tavern:mutateMessagesResult', requestId, results },
              '*',
            );
          } catch {
            // ignore
          }
        };
        if (!onMutateMessages) {
          reply(ops.map(() => ({ ok: false, reason: '宿主暂不支持楼层写回' })));
        } else if (ops.length === 0) {
          reply([]);
        } else {
          void onMutateMessages(ops).then(reply, (error) => {
            reply(ops.map(() => ({ ok: false, reason: String(error) })));
          });
        }
      } else if (msg.type === 'tavern:selectGreeting' && typeof msg.index === 'number') {
        onSelectGreeting?.(msg.index);
      } else if (msg.type === 'tavern:scriptError' && typeof msg.message === 'string') {
        onScriptError?.(
          typeof msg.scriptName === 'string' ? msg.scriptName : 'script',
          msg.message,
          typeof msg.detail === 'string' ? msg.detail : undefined,
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [widgetId, chatSlot, onUpdateStatData, onGetWorldbook, onReplaceWorldbook, onMutateMessages, onSelectGreeting, onSchemaCountChange, onScriptError, onApiProxy, onHelperControl, onExportFile, onScriptButtonsSync, onWorldInfoSortSync, onNotice, onSendMessage, onSetInput, onSettlementPreview]);

  // Only abort in-flight prepareGeneration calls when the host actually unmounts,
  // never when callback props re-bind during a turn or stat update.
  useEffect(() => {
    return () => {
      for (const pending of pendingPreparesRef.current.values()) {
        window.clearTimeout(pending.timer);
        pending.resolve([]);
      }
      pendingPreparesRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!scriptsSignature || !iframeLoadedRef.current) return;
    const curJson = stableStringify(statData ?? {});
    const turnCountChanged = lastTurnIndex !== prevTurnIndexRef.current;
    const scopeChanged = scopeKey !== prevScopeRef.current;
    prevTurnIndexRef.current = lastTurnIndex;
    prevScopeRef.current = scopeKey;
    if (curJson === lastPushedJsonRef.current && !turnCountChanged && !scopeChanged) return;
    lastPushedJsonRef.current = curJson;
    const latestTurn = storyTurns.length > 0 ? storyTurns[storyTurns.length - 1] : null;
    const lastMessageId = latestTurn ? latestTurn.index : 0;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'tavern:statSync', statData, turnCountChanged, lastMessageId, latestTurn, chatSlot, activeGreetingIndex },
        '*',
      );
    } catch {
      // ignore if iframe not yet ready
    }
  }, [statData, storyTurns, lastTurnIndex, scriptsSignature, scopeKey, chatSlot, activeGreetingIndex]);

  useEffect(() => {
    if (!scriptsSignature || !iframeLoadedRef.current || !frontend?.worldbooks) return;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'tavern:worldbookSync', worldbooks: frontend.worldbooks },
        '*',
      );
    } catch {
      // ignore
    }
  }, [frontend?.worldbooks, scriptsSignature]);

  useEffect(() => {
    if (!scriptsSignature || !iframeLoadedRef.current || !frontend) return;
    if (
      !Array.isArray(frontend.globalRegexes) &&
      !Array.isArray(frontend.presetRegexes) &&
      !Array.isArray(frontend.charRegexes)
    ) {
      return;
    }
    try {
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: 'tavern:regexSync',
          ...(Array.isArray(frontend.globalRegexes) ? { global: frontend.globalRegexes } : {}),
          ...(Array.isArray(frontend.presetRegexes) ? { preset: frontend.presetRegexes } : {}),
          ...(Array.isArray(frontend.charRegexes) ? { character: frontend.charRegexes } : {}),
        },
        '*',
      );
    } catch {
      // ignore
    }
  }, [frontend?.globalRegexes, frontend?.presetRegexes, frontend?.charRegexes, scriptsSignature]);

  useEffect(() => {
    if (!scriptsSignature || !iframeLoadedRef.current || !frontend) return;
    if (frontend.worldbookNames === undefined && frontend.globalWorldbookNames === undefined) return;
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    try {
      (target as Window & { __tavernSyncWorldbookNames?: (n?: string[], g?: string[]) => void })
        .__tavernSyncWorldbookNames?.(frontend.worldbookNames, frontend.globalWorldbookNames);
    } catch {
      // ignore cross-origin or detached frame
    }
    try {
      target.postMessage(
        {
          type: 'tavern:worldbookNamesSync',
          ...(frontend.worldbookNames ? { worldbookNames: frontend.worldbookNames } : {}),
          ...(frontend.globalWorldbookNames ? { globalWorldbookNames: frontend.globalWorldbookNames } : {}),
        },
        '*',
      );
    } catch {
      // ignore
    }
  }, [frontend?.worldbookNames, frontend?.globalWorldbookNames, scriptsSignature]);

  // Note: `tavern:chatChanged` is broadcast uniformly to all mounted iframes by App.tsx.
  useEffect(() => {
    prevChatSlotRef.current = chatSlot;
  }, [chatSlot]);

  const srcDoc = useMemo(() => {
    if (!frontend || (!panelScope && enabledScripts.length === 0)) return '';
    bakedStatJsonRef.current = stableStringify(statData ?? {});
    // 嵌套侧栏的外层窗口可能跨域。全局助手在注册菜单时就会查找 top，
    // 此时用户还没选择写手适配。只在外层不可读时替换普通全局助手的窗口。
    let needsSidebarWindow = false;
    if (panelScope && window.top !== window) {
      try { void window.top?.document; } catch { needsSidebarWindow = true; }
    }
    const stageScripts = enabledScripts.map(script => ({
      ...script,
      useHostWindow: Boolean(panelScope && script.source === 'global' && (script.writerAdapter || needsSidebarWindow)),
      allowHostExport: Boolean(panelScope && script.source === 'global' && script.writerAdapter),
    }));
    const html = buildHelperScriptsStageHtml(stageScripts, {
      userName,
      charName: frontend.cardName,
    });
    return buildSandboxedSrcDoc(html, {
      helperRuntime: true,
      previewSettlement: Boolean(onSettlementPreview),
      widgetId,
      cardId: frontend.cardId,
      charName: frontend.cardName,
      userName,
      chatSlot,
      activeGreetingIndex,
      statData,
      scopedVariables,
      storyTurns,
      customExtensions: frontend.customExtensions,
      worldbooks: frontend.worldbooks,
      worldbookNames: frontend.worldbookNames,
      globalWorldbookNames: frontend.globalWorldbookNames,
      chatWorldbookName: frontend.chatWorldbookName,
      lorebookSettings: frontend.lorebookSettings,
      charWorldbookName: frontend.charWorldbookName,
      charData: frontend.charData,
      regexScripts,
      scopedRegexes: {
        global: frontend.globalRegexes ?? [],
        preset: frontend.presetRegexes ?? [],
        character: frontend.charRegexes ?? [],
      },
      presetNames,
      activePresetName,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptsSignature, widgetId, userName]);

  const handleIframeRef = useCallback((node: HTMLIFrameElement | null) => {
    if (!node && bridgeCleanupRef.current) {
      const dispose = bridgeCleanupRef.current;
      bridgeCleanupRef.current = null;
      dispose();
    }
    iframeRef.current = node;
  }, []);

  useLayoutEffect(() => {
    bridgeCleanupRef.current?.();
    bridgeCleanupRef.current = null;
    if (panelScope && frontend && iframeRef.current) {
      const stage = { frame: iframeRef.current, cardId: frontend.cardId };
      helperStage.current = stage;
      const uninstall = installPanelBridge(stage.frame, () => helperStage.current?.cardId === stage.cardId
        ? helperStage.current.frame : null);
      const dispose = () => {
        if (helperStage.current === stage) helperStage.current = null;
        uninstall();
      };
      bridgeCleanupRef.current = dispose;
      return () => {
        if (bridgeCleanupRef.current === dispose) bridgeCleanupRef.current = null;
        dispose();
      };
    }
  }, [panelScope, scriptsSignature, Boolean(srcDoc)]);

  if (!srcDoc) return null;

  return (
    <iframe
      key={scriptsSignature}
      ref={handleIframeRef}
      title="MVU Zod Background Sandbox"
      sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
      srcDoc={srcDoc}
      onLoad={() => {
        iframeLoadedRef.current = true;
        onReadyChange?.(true);
        const turnCountChanged = lastTurnIndex !== prevTurnIndexRef.current;
        const scopeChanged = scopeKey !== prevScopeRef.current;
        prevTurnIndexRef.current = lastTurnIndex;
        prevScopeRef.current = scopeKey;
        const latest = latestStatDataRef.current;
        const curJson = stableStringify(latest ?? {});
        // Only push statSync if state changed since srcDoc was baked; otherwise record baked baseline
        // so stale onLoad snapshots never rebound over newer state.
        if (turnCountChanged || scopeChanged || (curJson !== bakedStatJsonRef.current && curJson !== lastPushedJsonRef.current)) {
          lastPushedJsonRef.current = curJson;
          try {
            iframeRef.current?.contentWindow?.postMessage(
              { type: 'tavern:statSync', statData: latest, turnCountChanged, lastMessageId: lastTurnIndex, latestTurn: storyTurns.at(-1), chatSlot, activeGreetingIndex },
              '*',
            );
          } catch {
            // ignore
          }
        } else if (!lastPushedJsonRef.current) {
          lastPushedJsonRef.current = curJson;
        }
      }}
      style={{ display: 'none', width: 0, height: 0, border: 0 }}
    />
  );
}
