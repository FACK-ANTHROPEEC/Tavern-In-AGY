import { runHookProcess } from './hook-process.js';
import { isDirectMain } from './is-direct-main.js';
import { activePersonaSignature } from '../core/user-personas.js';
import {
  beginTurnHandoff, clearPlotHandoff, clearStagedSubmission, clearTurnHandoff,
  formatTurnHandoff, formatWriterDispatch, usesMcpOnce,
} from '../core/story-turn-handoff.js';
import { handleWriterReceipt } from './writer-receipt.js';
import { writerAction } from './director-instructions.js';
import { skipDirectorWait } from './director-wait.js';
import { isFreshSubmission, matchesPromptSnapshot } from './submission-scope.js';
import {
  clearRpRelayLease,
  issueRpRelayLease,
  rejectUnboundRelayPane,
  verifyRelayPaneFromRpTurn,
} from '../core/relay-lease.js';
import { publishRuntimeDataDirPointer, TavernStorage } from '../core/storage.js';
import {
  assemblePreInvocation,
  assembleSessionStart,
  hashText,
  splitIntoInjectChunks,
} from '../core/prompt-assembler.js';
import { hasEjsInAssets, initEjsSandbox } from '../core/ejs-engine.js';
import { applyMvuUpdates, computeMvuBlockSignature } from '../core/mvu-engine.js';
import { pairedSpans } from '../core/st-history.js';
import { resolveRegexScripts } from '../core/regex-engine.js';
import { buildStoryInput, choiceNumber, cleanAssistantHistory, recentStoryMessages, withSelectedAction } from '../core/story-input.js';
import { StoryLogStore, countHistoryMessages, resolveStoryKey } from '../core/story-log.js';
import { mergeChatAnalysisLorebooks } from '../core/analyzer-engine.js';
import {
  resolveDirectorSubagentTypes,
  resolvePeriodicAnalyzerConfig,
  resolveTableDatabaseConfig,
  type Lorebook,
} from '../core/types.js';
import {
  enqueuePlotPlanSubagentJob,
  isPlotPlannerEffectivelyEnabled,
  isTableDbTriggerPlaceholder,
  loadActiveTableDbLorebook,
} from './table-db-runner.js';
import {
  ANALYZER_PROMPT_MARKER,
  clearPendingAnalyzerQueue,
  getFreshAnalyzerQueueInfo,
  hasActiveAnalyzerJobInFlight,
  isAnalyzerResumeCommand,
  isAnalyzerStopCommand,
  isAnalyzerSubagentPromptText,
  isAnalyzerTriggerPlaceholder,
  PLOT_PROMPT_MARKER,
  popAndBuildNextSubagentJob,
} from './analyzer-runner.js';
import { extractWaveOptions, hasConversationTranscriptLayout, measureConversationContextTokens, readLastUserInputStamp, readRecentTranscriptMessages, resolveConversationTranscriptPath } from './transcript-reader.js';
import {
  clearAllLeases,
  computeLeaseContentKey,
  computeLeaseSignature,
  computeServedFloorsHash,
  evaluateLease,
  formatLeaseRetire,
  formatLeaseWakeUp,
  isLeaseOwnedByWindow,
  resolveLeaseAgents,
  resolveLeasePolicy,
} from '../core/writer-lease.js';
import type { HookOutput } from './hook-session-start.js';
import { ensureDirectorState, isDirectorDue } from '../core/story-director.js';
import { buildTurnDelta, markTurnDeltaDelivered } from './turn-delta.js';

export interface PreInvocationInput {
  conversationId?: string;
  rootConversationId?: string;
  lastUserInput?: string;
  transcriptPath?: string;
  invocationNum?: number;
}

const SIDE_PANE_PLACEHOLDER_RE = /^第\s*#\d+\s*楼\s*·\s*开始演绎(?: \[([0-9a-f-]{36})\])?$/;

/**
 * Rides on every dispatch marker: the interim notes the director writes in the main window are
 * read by the player. The director's own definition says the same; this keeps the rule in force
 * even in a window opened before that definition was installed.
 */
const PROGRESS_NOTE_HINT =
  ' If you post a progress note in the main window, emit it ONLY once right alongside the `invoke_subagent` / `send_message` call, and after the tool returns end the turn silently with no visible text (never repeat or post a second progress note while waiting). Write it warm and playful — one emoji at the start and a cute ending such as `喵～` (for example `🎨 正在进行剧情规划喵～，请稍等一下下～`) — and leave out internals: no ids (jobId, turnId), no tool, agent or type names (story-writer-enhanced, story-plot-planner, send_message, pullAnalyzerJob, story_update_state), no tags (PLOT_READY, PENDING_ANALYSIS …), no file paths.';

function isSidePanePlaceholder(text: string): boolean {
  return SIDE_PANE_PLACEHOLDER_RE.test(text.trim());
}

export function handlePreInvocation(
  payload: PreInvocationInput,
  storage = new TavernStorage(),
): HookOutput {
  const config = storage.getConfig();

  // Tool completions and parent wake-ups can both arrive without lastUserInput.
  const receipt = handleWriterReceipt(storage, config, payload);
  if (receipt) return receipt;
  const wait = skipDirectorWait(storage, config, payload);
  if (wait) return wait;

  const lastUserInput = (payload.lastUserInput ?? '').trim();
  const convId = payload.conversationId || 'default';
  if (!lastUserInput) {
    // Allow leased subagents (writer / planner) through even when the live host delivers
    // `send_message` out-of-band without populating `lastUserInput`.
    const sharedPeek = storage.getSession('default');
    const isLeasedSubagent =
      config.enabled &&
      config.directorMode &&
      convId !== 'default' &&
      (sharedPeek.writerLease?.conversationId === convId ||
        sharedPeek.plannerLease?.conversationId === convId);
    if (!isLeasedSubagent) {
      return {};
    }
  }

  // `/rp` / `/rp off` per-conversation binding: activates RP ONLY for this conversation window
  // (even before a card is selected), leaving all other normal AGY chats 100% untouched.
  const rpCmdMatch = /^\/rp(?:\s+(.*))?$/i.exec(lastUserInput);
  if (rpCmdMatch) {
    const arg = (rpCmdMatch[1] ?? '').trim().toLowerCase();
    const session = storage.getSession(convId);
    if (arg === 'off' || arg === 'stop' || arg === 'exit' || arg === 'close') {
      session.rpModeActive = false;
      storage.saveSession(session);
      const sharedOnUnbind = convId === 'default' ? session : storage.getSession('default');
      if (sharedOnUnbind.activeRpConversationId === convId || convId === 'default') {
        if (sharedOnUnbind.activeRpConversationId === convId) sharedOnUnbind.activeRpConversationId = undefined;
        clearRpRelayLease(sharedOnUnbind);
        clearTurnHandoff(sharedOnUnbind);
        clearPlotHandoff(sharedOnUnbind);
        // Leaving RP mode retires every leased subagent: its cached context must not survive the
        // window it was opened for.
        clearAllLeases(sharedOnUnbind);
        storage.saveSession(sharedOnUnbind);
      }
    } else {
      const rpStepStamp = readLastUserInputStamp(payload.transcriptPath);
      const isFollowUpRpInvocation =
        Boolean(rpStepStamp && session.lastRpBindStepStamp === rpStepStamp) ||
        (typeof payload.invocationNum === 'number' && payload.invocationNum > 1);
      session.rpModeActive = true;
      if (rpStepStamp) {
        session.lastRpBindStepStamp = rpStepStamp;
      }
      storage.saveSession(session);
      // Clear any orphaned side-pane staged input left behind from an unbound window
      // and publish activeRpConversationId so the external IM sidecar can target this RP window.
      // Only issue a fresh relay lease on the first invocation of a `/rp` turn; follow-up
      // invocations (e.g. after `read_file` or `story_open_panel`) must NEVER rotate the token
      // that `story_open_panel` just handed to the RP side-pane.
      const sharedOnBind = convId === 'default' ? session : storage.getSession('default');
      let dirtyShared = false;
      if (!isFollowUpRpInvocation) {
        issueRpRelayLease(sharedOnBind);
        dirtyShared = true;
      }
      if (convId !== 'default') {
        // A new /rp owner supersedes the old handoff even before its first story turn.
        // Keep lastIssuedCommitId as a stale-id guard and preserve unrelated archive jobs.
        const owner = sharedOnBind.directorOriginConversationId || sharedOnBind.activeRpConversationId;
        if (owner && owner !== convId) {
          clearTurnHandoff(sharedOnBind);
          clearPlotHandoff(sharedOnBind);
          dirtyShared = true;
        }
        if (sharedOnBind.activeRpConversationId !== convId) {
          sharedOnBind.activeRpConversationId = convId;
          dirtyShared = true;
        }
        // Drop leases owned by a different root window so this window never wakes or kills them.
        if (sharedOnBind.writerLease && !isLeaseOwnedByWindow(sharedOnBind.writerLease, convId)) {
          sharedOnBind.writerLease = undefined;
          dirtyShared = true;
        }
        if (sharedOnBind.plannerLease && !isLeaseOwnedByWindow(sharedOnBind.plannerLease, convId)) {
          sharedOnBind.plannerLease = undefined;
          dirtyShared = true;
        }
      }
      if (
        sharedOnBind.stagedSidePaneInput ||
        sharedOnBind.stagedSidePaneInputAt ||
        sharedOnBind.stagedPaneId ||
        sharedOnBind.stagedCompanionId ||
        sharedOnBind.stagedScriptPrompts ||
        sharedOnBind.stagedScriptPromptsAt
      ) {
        clearStagedSubmission(sharedOnBind);
        dirtyShared = true;
      }
      if (dirtyShared) {
        storage.saveSession(sharedOnBind);
      }
      if (!config.enabled) {
        storage.saveConfig({ enabled: true });
      }
    }
    return {};
  }

  // Skip other slash commands (e.g. /compact, /plan) so invoking a skill or command never triggers RP injection
  if (/^\/[a-z0-9_-]+(?:\s|$)/i.test(lastUserInput)) {
    return {};
  }

  if (!config.enabled || !config.activeCardId) {
    return {};
  }

  const card = storage.getCard(config.activeCardId);
  if (!card) {
    return {};
  }

  const session = storage.getSession(convId);
  const shared = convId === 'default' ? session : storage.getSession('default');

  // Sync latest live state & MVU statData written by MCP server ('default' shared store)
  if (convId !== 'default') {
    session.state = { ...session.state, ...shared.state };
    session.statData = { ...(shared.statData ?? {}) };
    // The commit signature lives on the shared store: without it a non-default conversation would
    // lose the "already applied" marker and re-apply the last turn's MVU blocks.
    if (shared.lastCommittedMvuSignature) {
      session.lastCommittedMvuSignature = shared.lastCommittedMvuSignature;
    }
  }

  // ---- Leased subagent woken by the director -------------------------------------------------
  // This turn's material (the planner's task prompt, the writer's delta) rides on the hook
  // injection channel — the same chunked path a fresh subagent's SessionStart uses. Handing it over
  // as a tool result instead can exceed the host's inline tool-output limit, which spills the text
  // to a file the subagent has no tool to read. The `story_get_state` pulls stay as a fallback.
  const wakeMatch = /\[Tavern RP lease wake-up: ([0-9a-f-]{36})\]/.exec(lastUserInput);
  const activeTurnId = shared.lastIssuedCommitId;
  const hasStaleWakeMarker = Boolean(wakeMatch && wakeMatch[1] !== activeTurnId);
  const isWakeForActiveTurn = Boolean(wakeMatch && wakeMatch[1] === activeTurnId);
  // In the live host, `send_message` wake-ups may be delivered as an internal [Message] note
  // instead of `lastUserInput`. Fall back to the active conversationId + turn binding so
  // `plain_text_stop_hook` writers (which cannot call `story_get_state`) still receive their delta.
  const isHostBoundLeasedWriter = Boolean(
    !hasStaleWakeMarker &&
      activeTurnId &&
      shared.directorTurnState === 'dispatched' &&
      shared.writerLease?.conversationId === convId &&
      session.writerTurnBinding?.turnId === activeTurnId &&
      shared.lastDeltaPullTurnId !== activeTurnId,
  );
  const isHostBoundLeasedPlanner = Boolean(
    !hasStaleWakeMarker &&
      activeTurnId &&
      shared.directorTurnState === 'dispatched' &&
      shared.plannerLease?.conversationId === convId &&
      getFreshAnalyzerQueueInfo(storage).count > 0,
  );
  if (
    config.directorMode &&
    activeTurnId &&
    (isWakeForActiveTurn || isHostBoundLeasedWriter || isHostBoundLeasedPlanner)
  ) {
    const inject = (text: string): HookOutput => {
      const chunks = splitIntoInjectChunks(text, 20480);
      if (chunks.length === 0) return {};
      return { injectSteps: chunks.map((chunk) => ({ systemMessage: { systemMessage: chunk } })) };
    };
    if (shared.plannerLease?.conversationId === convId && (isWakeForActiveTurn || isHostBoundLeasedPlanner)) {
      if (!isLeaseOwnedByWindow(shared.plannerLease, payload.rootConversationId)) return {};
      // Pops this turn's plot job (the director enqueued it at the front of the queue); once the
      // queue is empty — later model calls of the same turn — nothing is injected again.
      const rescued = popAndBuildNextSubagentJob(storage, { conversationId: convId });
      return rescued ? inject(rescued.systemMessage) : {};
    }
    if (shared.writerLease?.conversationId === convId && (isWakeForActiveTurn || isHostBoundLeasedWriter)) {
      if (!isLeaseOwnedByWindow(shared.writerLease, payload.rootConversationId)) return {};
      if (shared.lastDeltaPullTurnId === activeTurnId) return {};
      const delta = buildTurnDelta({
        storage,
        storyKey: resolveStoryKey(card.id, config.activeChatSlots?.[card.id] || 'default'),
        seenLorebookKeys: shared.writerLease.seenLorebookKeys ?? [],
      });
      if (!delta) return {};
      markTurnDeltaDelivered(storage, delta);
      return inject(delta.text);
    }
  }

  if (!lastUserInput) {
    return {};
  }

  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const analyzerEnabled = analyzerCfg.enabled;
  const tableDbEnabled = resolveTableDatabaseConfig(config.tableDatabase).enabled;
  const plotPlannerActive = isPlotPlannerEffectivelyEnabled(config);
  const anyBackgroundJobEnabled = analyzerEnabled || tableDbEnabled || plotPlannerActive;

  // In Director Mode, story-writer / story-analyzer subagent sessions are unlocked by SessionStart.
  // Never inject [Story Director] prompts into the subagent itself or overwrite shared dispatch fields.
  if (session.isAnalyzerSubagent) {
    return {};
  }
  // Self-rescue for story-analyzer subagent: active whenever any background engine is enabled OR a manual job is queued.
  if (
    (anyBackgroundJobEnabled || getFreshAnalyzerQueueInfo(storage).count > 0) &&
    !session.rpModeActive &&
    isAnalyzerSubagentPromptText(lastUserInput)
  ) {
    const rescued = popAndBuildNextSubagentJob(storage);
    session.isAnalyzerSubagent = true;
    session.isWriterSubagent = true;
    storage.saveSession(session);
    if (rescued) {
      const chunks = splitIntoInjectChunks(rescued.systemMessage, 20480);
      if (chunks.length > 0) {
        return {
          injectSteps: chunks.map((chunk) => ({
            systemMessage: { systemMessage: chunk },
          })),
        };
      }
    }
    return {};
  }
  if (config.directorMode && session.isWriterSubagent) {
    return {};
  }

  // Per-conversation isolation: only conversations explicitly bound via `/rp` (or a freshly forked branch / stateless turn) run RP hooks.
  // Normal AGY coding/Q&A windows remain 100% untouched even while the global switch is enabled.
  const pendingForkPeek = storage.peekPendingFork();
  if (!session.rpModeActive && pendingForkPeek && pendingForkPeek.cardId === card.id) {
    session.rpModeActive = true;
    storage.saveSession(session);
  }
  if (!session.rpModeActive && (config.directorMode || !config.statelessPerTurn)) {
    // Discard orphaned side-pane staged input if triggered from an unbound window so it can never hijack a later turn,
    // and disqualify that pane from acting as a Companion/IM relay so coding windows can never steal phone turns.
    // Match submissionId when present so a stale placeholder from an unbound window can never ban or wipe a newer RP turn.
    const unboundPlaceholder = SIDE_PANE_PLACEHOLDER_RE.exec(lastUserInput);
    const unboundSubmissionId = unboundPlaceholder?.[1];
    const matchesCurrentStage =
      !unboundSubmissionId ||
      !shared.stagedSubmissionId ||
      unboundSubmissionId === shared.stagedSubmissionId;
    if (
      unboundPlaceholder &&
      matchesCurrentStage &&
      (shared.stagedSidePaneInput ||
        shared.stagedSidePaneInputAt ||
        shared.stagedPaneId ||
        shared.stagedCompanionId ||
        shared.stagedScriptPrompts ||
        shared.stagedScriptPromptsAt)
    ) {
      rejectUnboundRelayPane(shared, shared.stagedPaneId, shared.stagedCompanionId);
      clearStagedSubmission(shared);
      storage.saveSession(shared);
    }
    return {};
  }

  // Deduplicate multiple model invocations ONLY within the SAME user turn (explicit invocationNum > 1),
  // so sending the same short message (e.g. "继续") across consecutive turns never drops pendingDirectorInput.
  const placeholder = SIDE_PANE_PLACEHOLDER_RE.exec(lastUserInput);
  const submissionId = placeholder?.[1];
  const promptScope = shared.stagedScriptPromptScope;
  if (config.directorMode && placeholder && promptScope && submissionId === shared.stagedSubmissionId &&
      (promptScope.submissionId !== submissionId || promptScope.text !== shared.stagedSidePaneInput ||
       !matchesPromptSnapshot(config, new StoryLogStore(storage.rootDir), promptScope))) {
    clearStagedSubmission(shared);
    storage.saveSession(shared);
    return {};
  }
  const hasFreshStagedInput = Boolean(placeholder && shared.stagedSidePaneInput &&
    shared.stagedSubmissionId === submissionId && isFreshSubmission(shared.stagedSidePaneInputAt));
  // A late or canceled sidebar wakeup must never pick up a newer staged message.
  if (submissionId && (!config.directorMode || !hasFreshStagedInput)) return {};
  const inputHash = hashText(lastUserInput);
  const currentUserStepStamp = readLastUserInputStamp(payload.transcriptPath);
  const newUserStep = Boolean(currentUserStepStamp && session.lastDispatchedUserStep &&
    currentUserStepStamp !== session.lastDispatchedUserStep);
  if (
    !newUserStep && session.lastUserInputHash === inputHash &&
    typeof payload.invocationNum === 'number' &&
    payload.invocationNum > 1
  ) {
    return {};
  }

  // Director Mode: main window acts as a lightweight dispatcher (story-director) and spawns a fresh
  // story-writer subagent per turn. Never inject RP prose/lore into the main window; cache the user input
  // with a 5-min TTL so the spawned story-writer subagent's SessionStart unlocks and injects full context.
  if (config.directorMode) {
    const isFromSidePanePlaceholder = Boolean(placeholder);

    // 1. Exact same-turn deduplication via transcript USER_INPUT step stamp:
    // suppresses ALL follow-up PreInvocation calls within the same user turn
    // (after invoke_subagent, on subagent wakeup, and after manage_subagents kill)
    // without ever touching staged/pending writer input.
    if (currentUserStepStamp && session.lastDispatchedUserStep === currentUserStepStamp) {
      if (shared.directorTurnState === 'committed') {
        shared.directorTurnState = 'idle';
        storage.saveSession(shared);
      }
      return {};
    }

    // 2. Exact same-stage deduplication: if this exact side-pane staged input was already dispatched
    // (e.g. Call 2 after invoke_subagent returns, BEFORE writer SessionStart consumes it), return {} immediately!
    if (
      hasFreshStagedInput &&
      shared.stagedSidePaneInputAt !== undefined &&
      session.lastDispatchedStagedAt === shared.stagedSidePaneInputAt
    ) {
      return {};
    }

    // 3. Fallback same-turn deduplication when transcriptPath is absent:
    // - While directorTurnState === 'dispatched' with same inputHash (even if SessionStart has NOT yet
    //   consumed pendingDirectorInput!), return {} immediately so follow-up tool calls NEVER overwrite
    //   staged input or inject duplicate router prompts.
    // - On reactive wakeup after commit or post-commit kill-tool return (within 30s and no fresh stage),
    //   return {} cleanly.
    const sameInputAsLast = session.lastUserInputHash === inputHash;
    if (!newUserStep && sameInputAsLast && !hasFreshStagedInput) {
      if (shared.directorTurnState === 'dispatched' &&
          Date.now() - (shared.lastTurnPersona?.startedAt ?? shared.pendingDirectorInputAt ?? 0) <= 300_000) {
        return {};
      }
      if (shared.directorTurnState === 'committed') {
        shared.directorTurnState = 'idle';
        storage.saveSession(shared);
        return {};
      }
      if (
        shared.directorCommittedAt &&
        Date.now() - shared.directorCommittedAt <= 30_000
      ) {
        return {};
      }
    }

    // Manual trigger placeholders must NEVER fall through to story-writer as literal story prose
    // even when auto switches are OFF!
    const isManualBgPlaceholder =
      isAnalyzerTriggerPlaceholder(lastUserInput) || isTableDbTriggerPlaceholder(lastUserInput);
    const freshBgQueue = anyBackgroundJobEnabled || isManualBgPlaceholder
      ? getFreshAnalyzerQueueInfo(storage)
      : { count: 0, newestCreatedAt: 0, oldestCreatedAt: 0 };

    if (anyBackgroundJobEnabled || isManualBgPlaceholder) {
      // OOC stop/cancel analysis command: clear queued jobs without treating it as RP input
      if (anyBackgroundJobEnabled && isAnalyzerStopCommand(lastUserInput)) {
        const cleared = clearPendingAnalyzerQueue(storage);
        session.lastUserInputHash = inputHash;
        session.lastDispatchedUserStep = currentUserStepStamp ?? undefined;
        storage.saveSession(session);
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage:
                  `[Story Director · OOC] The user asked to stop background archive analysis / table tasks. Cleared ${cleared} pending job(s). Do NOT dispatch story-writer or story-analyzer; reply concisely confirming the queue has been cleared.`,
              },
            },
          ],
        };
      }

      // Direct manual trigger or OOC resume command for background analyzer / TableDB subagent
      if (
        isManualBgPlaceholder ||
        (freshBgQueue.count > 0 && isAnalyzerResumeCommand(lastUserInput))
      ) {
        // Guard: if a story-analyzer subagent is ALREADY actively running this turn (e.g. PreInvocation
        // fired on invocationNum=1 right after invoke_subagent returned), do NOT inject a second router
        // prompt that could trick the director into killing the in-flight subagent!
        if (hasActiveAnalyzerJobInFlight(storage)) {
          return {};
        }
        if (freshBgQueue.count <= 0) {
          return {};
        }
        // Clear any stale writer input so story-analyzer is never hijacked
        shared.pendingDirectorInput = undefined;
        shared.pendingDirectorInputAt = undefined;
        // A manual trigger starts a fresh batch, so it starts with a fresh dispatch budget.
        shared.analyzerDispatchCount = 0;
        storage.saveSession(shared);

        const analyzerModel = analyzerCfg.subagentModel;
        const { analyzerType } = resolveDirectorSubagentTypes(config.directorSubagentType);
        session.lastUserInputHash = inputHash;
        session.lastDispatchedUserStep = currentUserStepStamp ?? undefined;
        storage.saveSession(session);
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage:
                  `[Story Director · Analysis Router] There are ${freshBgQueue.count} queued background archive analysis task(s). Do NOT dispatch story-writer. Dispatch \`${analyzerType}\` via invoke_subagent(TypeName="${analyzerType}", Role="Story Background Analyzer", Model="${analyzerModel}", Prompt="${ANALYZER_PROMPT_MARKER} 执行当前待处理的后台档案分析任务，并通过 story_update_state 提交结果。"), wait for completion, kill the subagent, repeat while [REMAINING:N] > 0 and the reply does not carry [BUDGET_EXHAUSTED], then reply with a concise 1-line summary.${PROGRESS_NOTE_HINT}`,
              },
            },
          ],
        };
      }
    }

    // OOC panel-open request inside an active RP window -> open reader directly without dispatching a writer
    if (
      /^(?:帮我|请)?(?:打开|呼出|显示|重开|开启).*(?:侧边栏|面板|阅读器)|^open\s+(?:the\s+)?(?:side[- ]?pane|panel|reader)\b/i.test(
        lastUserInput,
      )
    ) {
      session.lastUserInputHash = inputHash;
      session.lastDispatchedUserStep = currentUserStepStamp ?? undefined;
      storage.saveSession(session);
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                '[Story Director · OOC] The user is asking to open the side-pane story reader. Call call_mcp_tool(ServerName="tavern-in-agy_tavern-in-agy", ToolName="story_open_panel", Arguments={}) directly. Do NOT dispatch a writer subagent.',
            },
          },
        ],
      };
    }

    // Direct channel: if side-pane staged the real input, NEVER delete or overwrite it here—
    // SessionStart is the sole consumer of stagedSidePaneInput/pendingDirectorInput, and
    // story_commit_turn is the sole consumer of lastUserInputForCommit.
    if (hasFreshStagedInput) {
      const staged = shared.stagedSidePaneInput!;
      shared.pendingDirectorInput = staged;
      shared.pendingDirectorInputAt = shared.stagedSidePaneInputAt ?? Date.now();
      const hasFreshScriptPrompts =
        Array.isArray(shared.stagedScriptPrompts) &&
        shared.stagedScriptPrompts.length > 0 &&
        isFreshSubmission(shared.stagedScriptPromptsAt);
      shared.pendingDirectorScriptPrompts = hasFreshScriptPrompts ? shared.stagedScriptPrompts : undefined;
      shared.pendingDirectorPromptScope = hasFreshScriptPrompts || promptScope?.writerInput ? promptScope : undefined;
      verifyRelayPaneFromRpTurn(shared, shared.stagedPaneId);
      shared.stagedPaneId = undefined;
      shared.stagedCompanionId = undefined;
    } else if (isFromSidePanePlaceholder) {
      // P0-3 guard: an orphaned/expired side-pane placeholder must NEVER be treated as literal story input
      return {};
    } else {
      // User typed a real message directly in the main chatbox: never let stale stagedSidePaneInput hijack it
      if (
        shared.stagedSidePaneInput ||
        shared.stagedSidePaneInputAt ||
        shared.stagedPaneId ||
        shared.stagedCompanionId ||
        shared.stagedScriptPrompts ||
        shared.stagedScriptPromptsAt
      ) {
        clearStagedSubmission(shared);
      }
      shared.pendingDirectorInput = lastUserInput;
      shared.pendingDirectorInputAt = Date.now();
      shared.pendingDirectorScriptPrompts = undefined;
      shared.pendingDirectorPromptScope = undefined;
      shared.lastTurnSource = 'chat';
      shared.lastTurnImTarget = undefined;
    }

    if (convId !== 'default') {
      shared.activeRpConversationId = convId;
    }
    const directorStoryKey = resolveStoryKey(card.id, config.activeChatSlots?.[card.id]);
    const turnId = beginTurnHandoff(
      shared, config, directorStoryKey, shared.pendingDirectorInput, Boolean(shared.pendingDirectorPromptScope?.writerInput),
    );
    // Keep the shared turn counter anchored to the story log (committed floors), so the turn being
    // issued is `turnCount + 1`: the same meaning legacy PreInvocation gives it. Derived from the log
    // rather than incremented, so a failed or retried dispatch never inflates the count.
    shared.turnCount = new StoryLogStore(storage.rootDir).readTurns(directorStoryKey).length;
    shared.directorOriginConversationId = convId;
    shared.activeSubmissionId = hasFreshStagedInput ? submissionId : undefined;
    shared.directorTurnState = 'dispatched';
    shared.directorCommittedAt = undefined;
    session.lastUserInputHash = inputHash;
    session.lastDispatchedUserStep = currentUserStepStamp ?? undefined;
    session.mcpOnceTurnId = usesMcpOnce(config) && currentUserStepStamp && convId !== 'default'
      ? turnId : undefined;
    session.pendingWriterWait = undefined;
    session.lastDispatchedStagedAt = hasFreshStagedInput ? shared.stagedSidePaneInputAt : undefined;
    storage.saveSession(shared);
    if (convId !== 'default') {
      storage.saveSession(session);
    }
    const { writerType, analyzerType, plannerType, writerModel, plotModel, writerKey, plannerKey } = resolveLeaseAgents(config);
    const writerModelArg = writerModel ? `, Model=${JSON.stringify(writerModel)}` : '';
    const writerDispatchPrompt = formatWriterDispatch(turnId, config.writerCommitMode ?? 'plain_text_stop_hook');

    // ---- Writer lease ---------------------------------------------------------------------
    // The writer subagent is NOT killed after every turn. It keeps its context and serves the next
    // turns until the lease policy retires it (turn count / context size), or until the story
    // context it was opened with changes (card, slot, persona, preset, edited or rolled back floor).
    const leaseStoryKey = resolveStoryKey(card.id, config.activeChatSlots?.[card.id]);
    // Content fingerprint of the story material: editing the card, the preset or a lorebook (or
    // changing the active lorebook set) retires the lease instead of leaving the writer on old text.
    const leasePreset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
    const leaseLorebooks = (config.activeLorebookIds ?? [])
      .map((id) => storage.getLorebook(id))
      .filter((b): b is Lorebook => b !== null);
    const leaseContentKey = computeLeaseContentKey({ card, preset: leasePreset, lorebooks: leaseLorebooks });
    const existingStoryTurns = (() => {
      try {
        return new StoryLogStore(storage.rootDir).readTurns(leaseStoryKey);
      } catch {
        return [];
      }
    })();
    const existingLease = shared.writerLease;
    const writerOwnedByThisWindow = isLeaseOwnedByWindow(existingLease, convId);
    const measuredContextTokens = existingLease
      ? measureConversationContextTokens(existingLease.conversationId)
      : 0;
    // A subagent that already served a turn but has no transcript on disk was closed by the host:
    // it cannot be woken up again, so the lease is retired instead of reused. Only trusted when the
    // host transcript layout is actually present; otherwise fall back to the turn budget.
    const transcriptLayoutKnown = hasConversationTranscriptLayout();
    const isConversationAlive = (lease: { turnsServed: number; conversationId: string }): boolean =>
      lease.turnsServed === 0 ||
      !transcriptLayoutKnown ||
      Boolean(resolveConversationTranscriptPath(lease.conversationId));
    const leaseVerdict = evaluateLease({
      lease: existingLease,
      policy: resolveLeasePolicy(config, 'writer'),
      storyKey: leaseStoryKey,
      contextSignature: computeLeaseSignature({
        storyKey: leaseStoryKey,
        cardId: card.id,
        personaKey: `${config.userName}|${config.userPersona}`,
        presetId: config.activePresetId ?? '',
        contextEpoch: shared.storyContextEpoch ?? 0,
        extra: writerKey,
        contentKey: leaseContentKey,
      }),
      servedFloorsHash: computeServedFloorsHash(
        existingStoryTurns,
        existingLease?.servedFloor ?? 0,
      ),
      measuredContextTokens,
      rootConversationId: convId,
      currentFloorCount: existingStoryTurns.length,
      conversationAlive: existingLease ? isConversationAlive(existingLease) : true,
    });
    const reuseWriter = leaseVerdict.usable && Boolean(existingLease);
    // Only leases owned by THIS root window can be killed via manage_subagents; a stale lease from
    // another window is discarded silently so the new window spawns a fresh subagent directly.
    const retiredWriterLease = !reuseWriter && existingLease && writerOwnedByThisWindow ? existingLease : undefined;
    if (reuseWriter && existingLease) {
      // Rebind the leased writer to THIS turn. The reused writer must pull the per-turn delta
      // before it writes, so the binding remembers that requirement.
      const writerSession = storage.getSession(existingLease.conversationId);
      writerSession.writerTurnBinding = {
        turnId,
        rootConversationId: existingLease.rootConversationId ?? convId,
        requiresDelta: true,
      };
      // Plain-text Stop-hook delivery reads the bound turn id from here when the reused writer stops.
      writerSession.stopHookTurnId = turnId;
      writerSession.stopHookCommittedTurnId = undefined;
      storage.saveSession(writerSession);
      shared.writerLease = {
        ...existingLease,
        contextTokens: Math.max(existingLease.contextTokens ?? 0, measuredContextTokens),
        lastUsedAt: Date.now(),
        pendingReuseTurnId: turnId,
        pendingReuseFloorCount: existingStoryTurns.length,
      };
      storage.saveSession(shared);
    } else if (existingLease) {
      // The lease is retired: forget it, so the next turn does not try to kill it a second time.
      shared.writerLease = undefined;
      storage.saveSession(shared);
    }

    // ---- Story director schedule -----------------------------------------------------------
    // The director runs on a cycle (fixed interval in committed floors, or an adaptive interval it
    // chooses itself), not every turn like the old QRF planner.
    const directorFloors = existingStoryTurns.length;
    const directorState = ensureDirectorState(storage.getStoryDirectorState(leaseStoryKey), directorFloors);
    const directorDue = plotPlannerActive && isDirectorDue(directorState, directorFloors);

    // ---- Planner lease --------------------------------------------------------------------
    // The story director subagent is leased the same way as the writer; the background analyzer stays disposable.
    const plannerSubagentActive = plotPlannerActive && analyzerCfg.executor !== 'external_api';
    const existingPlannerLease = shared.plannerLease;
    const plannerOwnedByThisWindow = isLeaseOwnedByWindow(existingPlannerLease, convId);
    const plannerMeasured = existingPlannerLease
      ? measureConversationContextTokens(existingPlannerLease.conversationId)
      : 0;
    const plannerVerdict = evaluateLease({
      lease: existingPlannerLease,
      policy: resolveLeasePolicy(config, 'planner'),
      storyKey: leaseStoryKey,
      contextSignature: computeLeaseSignature({
        storyKey: leaseStoryKey,
        cardId: card.id,
        personaKey: `${config.userName}|${config.userPersona}`,
        presetId: config.activePresetId ?? '',
        contextEpoch: shared.storyContextEpoch ?? 0,
        extra: plannerKey,
        contentKey: leaseContentKey,
      }),
      servedFloorsHash: computeServedFloorsHash([], 0),
      measuredContextTokens: plannerMeasured,
      rootConversationId: convId,
      conversationAlive: existingPlannerLease ? isConversationAlive(existingPlannerLease) : true,
    });
    const reusePlanner = plannerSubagentActive && plannerVerdict.usable && Boolean(existingPlannerLease);
    const retiredPlannerLease =
      !reusePlanner && existingPlannerLease && plannerOwnedByThisWindow ? existingPlannerLease : undefined;
    // Set only when the retired planner is not named by a two-stage subagent marker below: the
    // director still has to kill it (planner switched off, external_api executor, or no run this turn).
    let plannerRetireNote = '';
    if (!reusePlanner && existingPlannerLease) {
      // Forget it, so the next turn does not try to kill it twice.
      shared.plannerLease = undefined;
      storage.saveSession(shared);
      if (retiredPlannerLease && (!plannerSubagentActive || !shared.pendingDirectorInput || !directorDue)) {
        plannerRetireNote = ` First retire the spent story-plot-planner subagent: ${formatLeaseRetire('planner', retiredPlannerLease.conversationId)}.`;
      }
    }

    // A replacement needs proof of both retirement and dispatch. Keep the
    // existing router for planning, planner retirement and background work.
    if (session.mcpOnceTurnId === turnId && payload.rootConversationId === convId &&
        writerType === 'story-writer' && !plannerRetireNote && !directorDue &&
        !shared.activeAnalyzerJob && !shared.pendingAnalyzerQueue?.length) {
      const recipient = reuseWriter ? existingLease?.conversationId : undefined;
      const retire = retiredWriterLease?.conversationId;
      const { message } = writerAction(config, turnId, recipient, retire);
      session.pendingWriterWait = { storyKey: leaseStoryKey, recipient, retire };
      storage.saveSession(session);
      return { injectSteps: [{ systemMessage: { systemMessage: message } }] };
    }

    const writerStep = reuseWriter && existingLease
      ? `Reuse the running story-writer subagent for this turn: send_message(Recipient="${existingLease.conversationId}", Message=${JSON.stringify(formatLeaseWakeUp('writer', turnId))}), wait for its reply, and reply with only the 1-line floor index. Do NOT kill it — the plugin retires it once it served too many turns or grew past its context budget.`
      : retiredWriterLease
        ? `The previous story-writer subagent is spent: first ${formatLeaseRetire('writer', retiredWriterLease.conversationId)}, then delegate this story turn to \`${writerType}\` via invoke_subagent(TypeName="${writerType}", Role="Story Turn Writer"${writerModelArg}, Prompt=${JSON.stringify(writerDispatchPrompt)}), wait for completion, and reply with only the 1-line floor index.`
        : `Delegate this story turn to \`${writerType}\` via invoke_subagent(TypeName="${writerType}", Role="Story Turn Writer"${writerModelArg}, Prompt=${JSON.stringify(writerDispatchPrompt)}), wait for completion, and reply with only the 1-line floor index. Keep this writer alive for the following turns; the plugin retires it automatically.`;
    const routerHeader = reuseWriter
      ? '[Story Director · Turn Router · Reuse]'
      : retiredWriterLease
        ? '[Story Director · Turn Router · Replace]'
        : '[Story Director · Turn Router]';

    // The per-turn dispatch cap is enforced by the queue itself (popAndBuildNextSubagentJob), which
    // answers [BUDGET_EXHAUSTED] once it is spent; the prompt only has to say how to read that tag.
    const postCommitAnalysisNote =
      (analyzerEnabled || tableDbEnabled) && analyzerCfg.executor === 'subagent'
        ? ` If the writer reply includes [PENDING_ANALYSIS:<count> model=<tier>...] (optional type=<agent>), dispatch \`${analyzerType}\` (or the specified type) via invoke_subagent(TypeName="${analyzerType}", Role="Story Background Analyzer", Model="<tier>", Prompt="${ANALYZER_PROMPT_MARKER} 执行当前待处理的后台档案分析任务，并通过 story_update_state 提交结果。"), wait for completion, kill it, repeat while [REMAINING:N] > 0 and the reply does not carry [BUDGET_EXHAUSTED], then strip the tag and reply with only the 1-line floor index.`
        : '';
    if (directorDue && shared.pendingDirectorInput) {
      const activeSlotForPlot = config.activeChatSlots?.[card.id] || 'default';
      const storyKeyForPlot = resolveStoryKey(card.id, activeSlotForPlot);
      if (analyzerCfg.executor === 'external_api') {
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage:
                  `[Story Director · Two-Stage Plot + Turn Router] Step 1: Run pre-generation plot planning via call_mcp_tool(ServerName="tavern-in-agy_tavern-in-agy", ToolName="story_get_state", Arguments={"runPlotPlan": true}). Step 2: ${writerStep}${plannerRetireNote}${PROGRESS_NOTE_HINT}`,
              },
            },
          ],
        };
      }
      enqueuePlotPlanSubagentJob(storage, {
        storyKey: storyKeyForPlot,
        cardId: card.id,
        userInput: shared.pendingDirectorInput,
        inputHash: hashText(shared.pendingDirectorInput),
        runFloor: directorFloors,
      });
      if (reusePlanner && existingPlannerLease) {
        const latestShared = storage.getSession('default');
        if (latestShared.plannerLease?.conversationId === existingPlannerLease.conversationId) {
          latestShared.plannerLease = {
            ...latestShared.plannerLease,
            contextTokens: Math.max(latestShared.plannerLease.contextTokens ?? 0, plannerMeasured),
            lastUsedAt: Date.now(),
            pendingReuseTurnId: turnId,
          };
          storage.saveSession(latestShared);
        }
      }
      const plannerStep = reusePlanner && existingPlannerLease
        ? `Reuse the running story-plot-planner subagent: send_message(Recipient="${existingPlannerLease.conversationId}", Message=${JSON.stringify(formatLeaseWakeUp('planner', turnId))}), wait for its reply, and do NOT kill it — the plugin retires it automatically.`
        : retiredPlannerLease
          ? `The previous story-plot-planner subagent is spent: first ${formatLeaseRetire('planner', retiredPlannerLease.conversationId)}, then dispatch \`${plannerType}\` via invoke_subagent(TypeName="${plannerType}", Role="Story Plot Planner", Model="${plotModel}", Prompt="${PLOT_PROMPT_MARKER} 执行前置剧情规划并通过 story_update_state 提交结果。"), and wait for completion.`
          : `Dispatch \`${plannerType}\` via invoke_subagent(TypeName="${plannerType}", Role="Story Plot Planner", Model="${plotModel}", Prompt="${PLOT_PROMPT_MARKER} 执行前置剧情规划并通过 story_update_state 提交结果。"), wait for completion, and keep it alive for the following turns; the plugin retires it automatically.`;
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                `[Story Director · Two-Stage Plot + Turn Router] Step 1: ${plannerStep} Step 2: ${writerStep}${postCommitAnalysisNote}${PROGRESS_NOTE_HINT}`,
            },
          },
        ],
      };
    }
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage:
              `${routerHeader} ${writerStep}${plannerRetireNote}${postCommitAnalysisNote}${PROGRESS_NOTE_HINT}`,
          },
        },
      ],
    };
  }

  // Director Mode is off: any leased subagent is stale and must not be reused later on.
  if (shared.writerLease || shared.plannerLease) {
    clearAllLeases(shared);
    storage.saveSession(shared);
  }

  // Non-director same-turn deduplication via transcript USER_INPUT step stamp
  // prevents a 2nd PreInvocation injection right after story_commit_turn returns within the same user turn.
  const nonDirectorUserStep = currentUserStepStamp;
  if (nonDirectorUserStep && session.lastDispatchedUserStep === nonDirectorUserStep) {
    return {};
  }

  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lorebooks: Lorebook[] = config.activeLorebookIds
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);

  const activeSlot = config.activeChatSlots?.[card.id] || 'default';
  const storyKey = resolveStoryKey(card.id, activeSlot);
  const chatAnalysisLorebook = analyzerEnabled
    ? storage.getChatAnalysisLorebook(storyKey)
    : null;
  const tableDbLorebook = tableDbEnabled
    ? loadActiveTableDbLorebook(storage, storyKey)
    : null;
  const mergedBooks = chatAnalysisLorebook
    ? mergeChatAnalysisLorebooks(card.embeddedLorebook, lorebooks, chatAnalysisLorebook)
    : { embeddedLorebook: card.embeddedLorebook, lorebooks };
  const effectivePreLorebooks = tableDbLorebook
    ? [...mergedBooks.lorebooks, tableDbLorebook]
    : mergedBooks.lorebooks;
  const effectiveCard =
    mergedBooks.embeddedLorebook !== card.embeddedLorebook
      ? { ...card, embeddedLorebook: mergedBooks.embeddedLorebook }
      : card;

  const scopeSwitched = session.sessionStartCardId !== card.id ||
    (session.sessionStartStoryKey !== undefined && session.sessionStartStoryKey !== storyKey) ||
    session.sessionStartContextEpoch !== shared.storyContextEpoch;
  // Host transcript belongs to the conversation, not the selected save.
  // On a save change ignore its tail and rebuild from the selected JSONL instead.
  const loadedTurns = scopeSwitched ? new StoryLogStore(storage.rootDir).readTurns(storyKey) : undefined;
  if (loadedTurns) {
    session.injectedLorebookTurns = {};
    session.lastStateInjectedHash = '';
    session.lastFallbackMvuSignature = undefined;
  }
  // Defensively merge transcript texts with local recentMessages cache
  const transcript = loadedTurns ? [] : readRecentTranscriptMessages(payload.transcriptPath, 30);
  const transcriptTexts = transcript.map(message => message.text);
  const latestOptions = extractWaveOptions(transcriptTexts);
  if (latestOptions.length > 0) {
    session.latestOptions = latestOptions;
  }

  // Fallback ONLY: apply `<update>` blocks that `story_commit_turn` has not already applied.
  // `story_commit_turn` is the primary delivery channel and remembers the signature of what it
  // applied; re-applying here would double-count non-idempotent ops (`_.add` / `_.insert`) each turn.
  //
  // Three scope guards, because the transcript is conversation-scoped and keeps the PREVIOUS
  // playthrough's assistant text after switching card OR chat slot:
  //   1. `scopeSwitched` — never apply a tail that belongs to the card we just left.
  //   2. `tailFromOtherScope` — covers the turn after the switch (e.g. user sends twice before the
  //      model replies): the last COMMITTED payload names its card#slot, so a mismatch proves the
  //      tail is still the old playthrough's text.
  //   3. Signatures are scoped by card#slot, so an identical `<update>` payload from another
  //      playthrough (common with template MVU cards) is not mistaken for "already applied".
  const streamScope = `${card.id}#${activeSlot}`;
  const committedSig = session.lastCommittedMvuSignature ?? '';
  const sigSep = committedSig.indexOf('|');
  const committedScope = sigSep > 0 ? committedSig.slice(0, sigSep) : '';
  const committedHash = sigSep > 0 ? committedSig.slice(sigSep + 1) : '';
  const lastText = transcriptTexts[transcriptTexts.length - 1];
  const lastMvuSig = lastText ? computeMvuBlockSignature(lastText) : '';
  const lastMvuKey = lastMvuSig ? `${streamScope}|${lastMvuSig}` : '';
  // Only suppress a cross-scope tail when it still carries the exact payload committed under that
  // other scope; once a fresh distinct `<update>` appears in the new playthrough, clear the stale
  // marker so non-director fallback never gets locked out permanently.
  const tailFromOtherScope =
    Boolean(committedScope) &&
    committedScope !== streamScope &&
    Boolean(committedHash) &&
    lastMvuSig === committedHash;
  let clearedStaleCommittedSig = false;
  if (!scopeSwitched && !tailFromOtherScope && lastText && lastMvuKey) {
    if (committedScope && committedScope !== streamScope) {
      session.lastCommittedMvuSignature = undefined;
      clearedStaleCommittedSig = true;
    }
    const alreadyApplied =
      lastMvuKey === session.lastCommittedMvuSignature ||
      lastMvuKey === session.lastFallbackMvuSignature;
    if (!alreadyApplied) {
      const mvuRes = applyMvuUpdates(session.statData, lastText);
      if (mvuRes.appliedCount > 0) {
        session.statData = mvuRes.statData;
        session.lastFallbackMvuSignature = lastMvuKey;
      }
    }
  }

  const personaSignature = activePersonaSignature(config);
  const currentPresetId = preset?.id ?? '';
  const needsStart = scopeSwitched || session.sessionStartPresetId !== currentPresetId ||
    session.sessionStartPersonaSignature !== personaSignature;
  const pendingFork = needsStart && pendingForkPeek?.cardId === card.id ? storage.consumePendingFork() : null;
  const storyLog = new StoryLogStore(storage.rootDir);
  // 转录在隐藏后仍保留原文。仅有隐藏楼层的存档需要每轮从 JSONL 取扫描窗口。
  const selection = choiceNumber(lastUserInput);
  const turns = pendingFork?.turns ?? loadedTurns ??
    (needsStart || selection || session.sessionStartHasHiddenTurns ? storyLog.readTurns(storyKey) : undefined);
  const context = turns && buildStoryInput(turns, lastUserInput, config, card, storyKey, { recentOnly: !needsStart });
  if (needsStart && context && turns) session.sessionStartHasHiddenTurns = context.history.length !== turns.length;
  let promptInput = context?.userInput ?? lastUserInput;
  if (promptInput === lastUserInput && selection && !pendingFork && !turns?.length) {
    const previous = [...transcript].reverse().find(message => message.assistant);
    if (previous) promptInput = withSelectedAction(lastUserInput, undefined, previous.text);
  }
  if ((scopeSwitched || pendingFork) && context) session.recentMessages = recentStoryMessages(context.history, 10);
  const nextRecent = [...session.recentMessages, promptInput].slice(-20);
  const scanMessages = session.sessionStartHasHiddenTurns && context
    ? context.scanMessages
    : transcript.length && !pendingFork
      ? [...transcript.slice(-10).map(m => m.assistant ? cleanAssistantHistory(m.text) : m.text).filter(Boolean), promptInput]
      : nextRecent;

  const hasFreshNonDirectorScriptPrompts =
    Array.isArray(shared.stagedScriptPrompts) &&
    shared.stagedScriptPrompts.length > 0 &&
    isFreshSubmission(shared.stagedScriptPromptsAt) &&
    (!promptScope || (promptScope.text === lastUserInput && matchesPromptSnapshot(config, storyLog, promptScope)));
  const scriptInjectedPrompts = hasFreshNonDirectorScriptPrompts ? shared.stagedScriptPrompts : undefined;
  let sessionStartPrefix = '';
  if (needsStart && context) {
    const activeRegexScripts = resolveRegexScripts(storage.getGlobalRegexScripts(), preset, card);
    if (pendingFork) {
      session.state = { ...session.state, ...pendingFork.state };
      if (pendingFork.statData) session.statData = { ...pendingFork.statData };
    }
    const greetingDepth = countHistoryMessages(context.history) + 1;
    const sameSlot = !pendingFork || pendingFork.storyKey === storyKey;
    const paired = pairedSpans(config, sameSlot ? shared.scopedVariables : undefined, storyKey,
      turns ?? [], scriptInjectedPrompts);
    const resumedStoryBlock = (depthPrompts: { depth: number; text: string }[]) => storyLog.formatForForkResume(
      context.history,
      card.name,
      config.legacyUserName || config.userName || 'User',
      { maxContextTokens: 150_000, memoryPlugin: config.memoryPlugin,
        pairedSpans: paired.spans,
        depthOffset: 1, depthPrompts },
      activeRegexScripts,
    );

    const startBundle = assembleSessionStart({
      config,
      card: effectiveCard,
      preset,
      lorebooks: effectivePreLorebooks,
      session,
      resumedStoryBlock,
      // Scan with the same buffer PreInvocation is about to use, so this fallback bundle honors
      // keyword-triggered entries and their SillyTavern slots instead of injecting constants only.
      recentTurnTexts: scanMessages,
      scriptInjectedPrompts: scriptInjectedPrompts?.filter(p => p.native),
      regexScripts: activeRegexScripts,
      greetingDepth,
    });
    session.variables = startBundle.variables;
    session.statData = startBundle.statData;
    session.sessionStartCardId = card.id;
    session.sessionStartPresetId = currentPresetId;
    session.sessionStartPersonaSignature = personaSignature;
    if (config.enablePostHistoryInjection) {
      session.lastPostHistoryTurn = session.turnCount + 1;
    }
    // Record what this bundle injected so the PreInvocation scan right below honors the cooldown
    // instead of appending the same entries again as `[Triggered World Info]`.
    for (const key of startBundle.triggeredLorebookKeys) {
      session.injectedLorebookTurns[key] = session.turnCount + 1;
    }
    sessionStartPrefix = startBundle.systemMessage;
  }

  const bundle = assemblePreInvocation({
    config,
    card: effectiveCard,
    preset,
    lorebooks: effectivePreLorebooks,
    session,
    recentMessages: scanMessages,
    scriptInjectedPrompts: sessionStartPrefix ? scriptInjectedPrompts?.filter(p => !p.native) : scriptInjectedPrompts,
  });

  session.sessionStartStoryKey = storyKey;
  session.sessionStartContextEpoch = shared.storyContextEpoch;
  session.turnCount += 1;
  session.lastUserInputHash = inputHash;
  session.lastDispatchedUserStep = nonDirectorUserStep ?? undefined;
  session.recentMessages = nextRecent;
  session.variables = bundle.variables;
  for (const key of bundle.triggeredLorebookKeys) {
    session.injectedLorebookTurns[key] = session.turnCount;
  }
  if (bundle.injectedPostHistory) {
    session.lastPostHistoryTurn = session.turnCount;
  }
  if (bundle.injectedState) {
    session.lastStateInjectedHash = bundle.stateHash;
  }

  storage.saveSession(session);
  const sharedForCommit = storage.getSession('default');
  const turnId = beginTurnHandoff(sharedForCommit, config, storyKey, lastUserInput);
  sharedForCommit.activeSubmissionId = hasFreshNonDirectorScriptPrompts ? promptScope?.submissionId : undefined;
  if (promptScope && sharedForCommit.stagedScriptPromptScope?.submissionId === promptScope.submissionId) {
    clearStagedSubmission(sharedForCommit);
  } else if (!sharedForCommit.stagedScriptPromptScope) {
    sharedForCommit.stagedScriptPrompts = undefined;
    sharedForCommit.stagedScriptPromptsAt = undefined;
  }
  if (clearedStaleCommittedSig && sharedForCommit.lastCommittedMvuSignature === committedSig) {
    sharedForCommit.lastCommittedMvuSignature = undefined;
  }
  storage.saveSession(sharedForCommit);

  const scopeNote = scopeSwitched
    ? '[Active Playthrough] Continue only from the selected save below. Ignore story details from any older save earlier in this host conversation.'
    : '';
  const choiceNote = promptInput === lastUserInput ? '' : promptInput.slice(lastUserInput.length).trim();
  const combinedMessage = [scopeNote, sessionStartPrefix, bundle.systemMessage, choiceNote, formatTurnHandoff(turnId)]
    .filter((s) => s && s.trim().length > 0)
    .join('\n\n---\n\n');

  const chunks = splitIntoInjectChunks(combinedMessage, 20480);
  if (chunks.length === 0) {
    return {};
  }

  return {
    injectSteps: chunks.map((chunk) => ({
      systemMessage: {
        systemMessage: chunk,
      },
    })),
  };
}

async function warmupEjsIfNeeded(storage: TavernStorage): Promise<void> {
  const config = storage.getConfig();
  if (!config.enabled || !config.activeCardId) return;
  const card = storage.getCard(config.activeCardId);
  if (!card) return;
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lorebooks: Lorebook[] = config.activeLorebookIds
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);
  const session = storage.getSession('default');
  const extraTexts = [
    config.userPersona,
    config.authorsNote,
    ...(session.pendingDirectorScriptPrompts ?? []).map((p) => p?.content),
  ];
  if (hasEjsInAssets(card, preset, lorebooks, extraTexts)) {
    await initEjsSandbox();
  }
}

if (isDirectMain(import.meta.url)) {
  void runHookProcess<PreInvocationInput>('PreInvocation', async (payload, storage) => {
    publishRuntimeDataDirPointer(storage.rootDir);
    await warmupEjsIfNeeded(storage);
    return handlePreInvocation(payload, storage);
  });
}
