import { isDirectMain } from './is-direct-main.js';
import { activePersonaSignature, readTurnPersona } from '../core/user-personas.js';
import { formatTurnHandoff, formatWriterDispatch } from '../core/story-turn-handoff.js';
import { TavernStorage } from '../core/storage.js';
import { assembleSessionStart, splitIntoInjectChunks } from '../core/prompt-assembler.js';
import { hasEjsInAssets, initEjsSandbox } from '../core/ejs-engine.js';
import { resolveRegexScripts, stripPromptOptionBlocks } from '../core/regex-engine.js';
import { stripMemorySummaryTags } from '../core/memory-engine.js';
import { StoryLogStore, countHistoryMessages, resolveStoryKey } from '../core/story-log.js';
import { mergeChatAnalysisLorebooks } from '../core/analyzer-engine.js';
import {
  getFreshAnalyzerQueueInfo,
  isAnalyzerSubagentPromptText,
  popAndBuildNextSubagentJob,
} from './analyzer-runner.js';
import {
  buildPromotedLorebook,
  consumePendingPlotPlan,
  isPlotPlannerEffectivelyEnabled,
  loadActiveTableDbLorebook,
} from './table-db-runner.js';
import { readRecentTranscriptTexts } from './transcript-reader.js';
import { computeLeaseContentKey, computeLeaseSignature, computeServedFloorsHash, computeStaticPromptDigest, constantEntryToken } from '../core/writer-lease.js';
import { formatDirectorLedgerText } from '../core/story-director.js';
import {
  resolvePeriodicAnalyzerConfig,
  resolvePlotPlannerConfig,
  resolveTableDatabaseConfig,
  type Lorebook,
  type ScriptInjectedPrompt,
} from '../core/types.js';
import { LORE_SCAN_RECENT_TURNS } from '../core/lorebook-engine.js';

export interface SessionStartInput {
  conversationId?: string;
  rootConversationId?: string;
  lastUserInput?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  modelName?: string;
}

export interface HookOutput {
  injectSteps?: Array<{ systemMessage: { systemMessage: string } }>;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function handleSessionStart(
  payload: SessionStartInput,
  storage = new TavernStorage(),
): HookOutput {
  let config = storage.getConfig();

  if (!config.enabled || !config.activeCardId) {
    return {};
  }

  const card = storage.getCard(config.activeCardId);
  if (!card) {
    return {};
  }

  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lorebooks: Lorebook[] = config.activeLorebookIds
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);

  const convId = payload.conversationId || 'default';
  const session = storage.getSession(convId);
  // Sync latest live state & MVU statData written by MCP server ('default' shared store)
  let pendingDirectorInput = '';
  let turnId: string | undefined;
  let hostBoundWriter = false;
  let scriptInjectedPrompts: ScriptInjectedPrompt[] | undefined;
  const shared = convId === 'default' ? session : storage.getSession('default');
  if (convId !== 'default') {
    session.state = { ...session.state, ...shared.state };
    session.statData = { ...(shared.statData ?? {}) };
  }

  // In Director Mode, only the freshly spawned story-writer subagent unlocks when PreInvocation
  // (after verifying rpModeActive) has promoted pendingDirectorInput within the last 5 minutes.
  // Unrelated windows or subagents never unlock from stagedSidePaneInput alone.
  const hasFreshDirectorInput =
    Boolean(shared.pendingDirectorInput) &&
    Date.now() - (shared.pendingDirectorInputAt ?? 0) <= 300_000;
  const pendingForkPeek = storage.peekPendingFork();
  const hasMatchingPendingFork = Boolean(pendingForkPeek && pendingForkPeek.cardId === card.id);

  // Detect story-analyzer subagent boot BEFORE story-writer routing so stale pendingDirectorInput
  // from earlier OOC chat messages (or QRF pre-planning staged input) can never hijack a booting
  // story-analyzer subagent. When all 3 optional engines are disabled, skip ALL queue checks cleanly.
  const analyzerEnabled = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer).enabled;
  const tableDbEnabled = resolveTableDatabaseConfig(config.tableDatabase).enabled;
  const plotPlannerActive = isPlotPlannerEffectivelyEnabled(config);
  const anyBackgroundJobEnabled = analyzerEnabled || tableDbEnabled || plotPlannerActive;
  const analyzerQueueInfo =
    !session.rpModeActive && !hasMatchingPendingFork
      ? getFreshAnalyzerQueueInfo(storage)
      : { count: 0, newestCreatedAt: 0, oldestCreatedAt: 0 };

  const analyzerRootId = payload.rootConversationId;
  const analyzerOriginId = shared.directorOriginConversationId;
  const analyzerRootMismatch = Boolean(
    analyzerRootId && analyzerOriginId && (analyzerRootId !== analyzerOriginId || convId === analyzerRootId),
  );

  if (
    (anyBackgroundJobEnabled || analyzerQueueInfo.count > 0) &&
    !session.rpModeActive &&
    !hasMatchingPendingFork &&
    !analyzerRootMismatch &&
    analyzerQueueInfo.count > 0
  ) {
    const recentBootTexts = payload.transcriptPath
      ? readRecentTranscriptTexts(payload.transcriptPath, 6)
      : [];
    const explicitAnalyzerBoot =
      isAnalyzerSubagentPromptText(payload.lastUserInput) ||
      recentBootTexts.some((t) => isAnalyzerSubagentPromptText(t));
    // Never hijack an explicit story-writer boot even if a queued backlog job happens to have a newer timestamp!
    const isWriterBootText = (t?: string) =>
      Boolean(
        t &&
          (t.startsWith('[Tavern RP dispatch:') || t.includes('story_commit_turn')) &&
          !isAnalyzerSubagentPromptText(t),
      );
    const explicitWriterBoot =
      !explicitAnalyzerBoot &&
      (isWriterBootText(payload.lastUserInput) || recentBootTexts.some((t) => isWriterBootText(t)));
    const analyzerQueueIsNewerOrSole =
      !explicitWriterBoot &&
      (!hasFreshDirectorInput ||
        explicitAnalyzerBoot ||
        analyzerQueueInfo.newestCreatedAt >= (shared.pendingDirectorInputAt ?? 0));

    if (analyzerQueueIsNewerOrSole) {
      // A subagent that already ran a job must never pop a second one when SessionStart re-fires.
      if (session.isAnalyzerSubagent) return {};
      const analyzerJob = popAndBuildNextSubagentJob(storage, { conversationId: convId });
      if (analyzerJob) {
        session.isAnalyzerSubagent = true;
        session.isWriterSubagent = true;
        storage.saveSession(session);
        // The plot planner is leased: it keeps its context across turns and is retired by the lease
        // policy. The background archive analyzer stays disposable and is never leased.
        if (analyzerJob.job.kind === 'plot_plan') {
          const leaseSession = storage.getSession('default');
          const leaseStoryKey = resolveStoryKey(card.id, config.activeChatSlots?.[card.id]);
          leaseSession.plannerLease = {
            role: 'planner',
            conversationId: convId,
            rootConversationId: payload.rootConversationId || shared.directorOriginConversationId,
            turnsServed: 0,
            contextTokens: 0,
            storyKey: leaseStoryKey,
            contextSignature: computeLeaseSignature({
              storyKey: leaseStoryKey,
              cardId: card.id,
              personaKey: `${config.userName}|${config.userPersona}`,
              presetId: config.activePresetId ?? '',
              contextEpoch: leaseSession.storyContextEpoch ?? 0,
              extra: resolvePlotPlannerConfig(config.plotPlanner).subagentModel ?? 'inherit',
              contentKey: computeLeaseContentKey({ card, preset, lorebooks }),
            }),
            servedFloorsHash: computeServedFloorsHash([], 0),
            servedFloor: 0,
            spawnedAt: Date.now(),
            lastUsedAt: Date.now(),
          };
          storage.saveSession(leaseSession);
        }
        const analyzerChunks = splitIntoInjectChunks(analyzerJob.systemMessage, 20480);
        if (analyzerChunks.length > 0) {
          return {
            injectSteps: analyzerChunks.map((chunk) => ({
              systemMessage: { systemMessage: chunk },
            })),
          };
        }
      }
    }
  }

  if (config.directorMode) {
    if (!hasFreshDirectorInput) {
      if (shared.pendingDirectorInput || shared.pendingDirectorScriptPrompts) {
        if (shared.pendingDirectorInput && shared.pendingDirectorInput === shared.lastUserInputForCommit) {
          shared.lastUserInputForCommit = undefined;
          shared.lastTurnPersona = undefined;
        }
        shared.pendingDirectorInput = undefined;
        shared.pendingDirectorInputAt = undefined;
        shared.pendingDirectorScriptPrompts = undefined;
        storage.saveSession(shared);
      }
      // If the user just clicked "Fork Branch" into a new conversation, bind this window to RP mode
      // so the first message in the forked window dispatches normally.
      if (hasMatchingPendingFork && !session.rpModeActive) {
        session.rpModeActive = true;
        storage.saveSession(session);
      }
      return {};
    }
    const rootId = payload.rootConversationId;
    const originId = shared.directorOriginConversationId;
    const id = shared.lastIssuedCommitId;
    const hasMarker = payload.lastUserInput?.startsWith('[Tavern RP dispatch: ');
    // Real modern host metadata must match this dispatch's root and distinguish the child.
    // A marked call from an earlier round is rejected, never retagged with the current ID.
    if (rootId && originId && (rootId !== originId || convId === rootId)) return {};
    const trimmedInput = payload.lastUserInput?.trim();
    const matchesCurrentDispatch =
      typeof id === 'string' &&
      id.length > 0 &&
      (trimmedInput === formatWriterDispatch(id, 'mcp_tool') ||
        trimmedInput === formatWriterDispatch(id, 'plain_text_stop_hook'));
    if (hasMarker && !matchesCurrentDispatch) return {};
    if (session.isWriterSubagent) return {};
    pendingDirectorInput = shared.pendingDirectorInput!;
    const dispatchedPersona = pendingDirectorInput === shared.lastUserInputForCommit
      ? readTurnPersona(shared, resolveStoryKey(card.id, config.activeChatSlots?.[card.id])) : undefined;
    if (dispatchedPersona) {
      turnId = shared.lastIssuedCommitId;
      if (turnId) {
        session.stopHookTurnId = turnId;
        session.stopHookCommittedTurnId = undefined;
      }
      // The live host delivers the dispatch prompt as a `[Message]` system note rather than as the
      // hook's `lastUserInput`, so the root metadata — this child was spawned from the director
      // window for the turn being handed off — is what binds it, not the marker text.
      if (turnId && rootId && rootId === originId && convId !== rootId) {
        session.writerTurnBinding = { turnId, rootConversationId: rootId };
        hostBoundWriter = true;
      }
      config = { ...config, userName: dispatchedPersona.userName, userPersona: dispatchedPersona.userPersona };
    }
    scriptInjectedPrompts = shared.pendingDirectorScriptPrompts;
    shared.pendingDirectorInput = undefined;
    shared.pendingDirectorInputAt = undefined;
    shared.stagedSidePaneInput = undefined;
    shared.stagedSidePaneInputAt = undefined;
    shared.stagedSubmissionId = undefined;
    shared.pendingDirectorScriptPrompts = undefined;
    shared.stagedScriptPrompts = undefined;
    shared.stagedScriptPromptsAt = undefined;
    storage.saveSession(shared);
    session.isWriterSubagent = true;
  } else {
    const hasFreshStagedPrompts =
      Array.isArray(shared.stagedScriptPrompts) &&
      shared.stagedScriptPrompts.length > 0 &&
      Date.now() - (shared.stagedScriptPromptsAt ?? 0) <= 300_000;
    if (config.statelessPerTurn && hasFreshStagedPrompts) {
      scriptInjectedPrompts = shared.stagedScriptPrompts;
    }
    if (
      shared.pendingDirectorInput ||
      shared.stagedSidePaneInput ||
      shared.pendingDirectorScriptPrompts ||
      (config.statelessPerTurn && (shared.stagedScriptPrompts || shared.stagedScriptPromptsAt))
    ) {
      shared.pendingDirectorInput = undefined;
      shared.pendingDirectorInputAt = undefined;
      shared.stagedSidePaneInput = undefined;
      shared.stagedSidePaneInputAt = undefined;
      shared.stagedSubmissionId = undefined;
      shared.pendingDirectorScriptPrompts = undefined;
      if (config.statelessPerTurn) {
        shared.stagedScriptPrompts = undefined;
        shared.stagedScriptPromptsAt = undefined;
      }
      storage.saveSession(shared);
    }
    // Non-director isolation: only inject into conversations bound via `/rp`, stateless per-turn mode,
    // or a freshly forked story branch; normal coding windows stay 100% untouched.
    if (hasMatchingPendingFork && !session.rpModeActive) {
      session.rpModeActive = true;
    }
    if (!session.rpModeActive && !config.statelessPerTurn) {
      return {};
    }
  }

  const activeSlotForAnalysis = config.activeChatSlots?.[card.id] || 'default';
  const storyKeyForAnalysis = resolveStoryKey(card.id, activeSlotForAnalysis);
  const pendingPlotPlan = plotPlannerActive
    ? consumePendingPlotPlan(storage, storyKeyForAnalysis)
    : null;
  const tableDbLorebook = tableDbEnabled
    ? loadActiveTableDbLorebook(storage, storyKeyForAnalysis, {
        recalledCodes: pendingPlotPlan?.recalledCodes,
      })
    : null;

  // Always auto-resume existing story turns for the active card (or pending fork if staged)
  let resumedStoryBlock = '';
  const recentTurnTexts: string[] = [];
  const storyLog = new StoryLogStore(storage.rootDir);
  const activeRegexScripts = resolveRegexScripts(storage.getGlobalRegexScripts(), preset, card);
  const resumeDepthOffset = pendingDirectorInput ? 1 : 0;
  let greetingDepth = resumeDepthOffset;
  // Peek before consuming: a fork staged for a DIFFERENT card must stay on disk so switching back
  // to that card can still resume it. Consuming unconditionally silently destroyed the payload.
  const pendingForkNow = storage.peekPendingFork();
  const pendingFork =
    pendingForkNow && pendingForkNow.cardId === card.id ? storage.consumePendingFork() : null;
  if (pendingFork) {
    session.state = { ...session.state, ...pendingFork.state };
    if (pendingFork.statData) {
      session.statData = { ...pendingFork.statData };
    }
    // The session's counter tracks the floors committed so far, so the bundle's turn-scoped
    // bookkeeping (scan turn, post-history / cooldown marks) uses the real turn number.
    session.turnCount = pendingFork.turns.length;
    greetingDepth = countHistoryMessages(pendingFork.turns) + resumeDepthOffset;
    for (const t of pendingFork.turns.slice(-LORE_SCAN_RECENT_TURNS)) {
      if (t.userMessage) recentTurnTexts.push(t.userMessage);
      if (t.narrative) {
        const cleanNarrative = stripPromptOptionBlocks(stripMemorySummaryTags(t.narrative));
        if (cleanNarrative) recentTurnTexts.push(cleanNarrative);
      }
    }
    resumedStoryBlock = storyLog.formatForForkResume(
      pendingFork.turns,
      card.name,
      config.legacyUserName || config.userName || 'User',
      {
        maxContextTokens: 150_000,
        memoryPlugin: config.memoryPlugin,
        depthOffset: resumeDepthOffset,
      },
      activeRegexScripts,
    );
  } else {
    const existingTurns = storyLog.readTurns(storyKeyForAnalysis);
    session.turnCount = existingTurns.length;
    greetingDepth = countHistoryMessages(existingTurns) + resumeDepthOffset;
    if (existingTurns.length > 0) {
      for (const t of existingTurns.slice(-LORE_SCAN_RECENT_TURNS)) {
        if (t.userMessage) recentTurnTexts.push(t.userMessage);
        if (t.narrative) {
          const cleanNarrative = stripPromptOptionBlocks(stripMemorySummaryTags(t.narrative));
          if (cleanNarrative) recentTurnTexts.push(cleanNarrative);
        }
      }
      resumedStoryBlock = storyLog.formatForForkResume(
        existingTurns,
        card.name,
        config.legacyUserName || config.userName || 'User',
        {
          maxContextTokens: 150_000,
          memoryPlugin: config.memoryPlugin,
          depthOffset: resumeDepthOffset,
        },
        activeRegexScripts,
      );
    }
  }
  if (pendingDirectorInput) {
    recentTurnTexts.push(pendingDirectorInput);
  }

  const chatAnalysisLorebook = analyzerEnabled
    ? storage.getChatAnalysisLorebook(storyKeyForAnalysis)
    : null;
  const mergedBooks = chatAnalysisLorebook
    ? mergeChatAnalysisLorebooks(card.embeddedLorebook, lorebooks, chatAnalysisLorebook)
    : { embeddedLorebook: card.embeddedLorebook, lorebooks };
  const effectiveCard =
    mergedBooks.embeddedLorebook !== card.embeddedLorebook
      ? { ...card, embeddedLorebook: mergedBooks.embeddedLorebook }
      : card;
  // Entries the plot planner named in <lore>: injected in full for this turn's writer only.
  // The same keyword scan the bundle is about to run decides which of them are not already in play.
  const promotedLorebook =
    pendingPlotPlan?.promotedLore && pendingPlotPlan.promotedLore.length > 0
      ? buildPromotedLorebook({
          card: effectiveCard,
          lorebooks: mergedBooks.lorebooks,
          promoted: pendingPlotPlan.promotedLore,
          scanMessages: recentTurnTexts,
        })
      : null;
  const effectiveLorebooks = [tableDbLorebook, promotedLorebook].reduce<Lorebook[]>(
    (books, extra) => (extra ? [...books, extra] : books),
    mergedBooks.lorebooks,
  );

  const bundle = assembleSessionStart({
    config,
    card: effectiveCard,
    preset,
    lorebooks: effectiveLorebooks,
    session,
    resumedStoryBlock,
    recentTurnTexts,
    currentUserInput: pendingDirectorInput || undefined,
    scriptInjectedPrompts,
    plotPlanText: pendingPlotPlan?.planText,
    directorLedgerText: formatDirectorLedgerText(storage.getStoryDirectorState(storyKeyForAnalysis)),
    regexScripts: activeRegexScripts,
    greetingDepth,
  });

  session.variables = bundle.variables;
  session.statData = bundle.statData;
  session.sessionStartCardId = card.id;
  session.sessionStartStoryKey = resolveStoryKey(card.id, config.activeChatSlots?.[card.id]);
  session.sessionStartContextEpoch = shared.storyContextEpoch;
  session.sessionStartPresetId = preset?.id ?? '';
  session.sessionStartPersonaSignature = activePersonaSignature(config);
  // Register the lease of this freshly spawned writer: the subagent stays alive across the coming
  // turns and is only retired by the lease policy (turn count / context size / context change).
  if (hostBoundWriter && turnId && payload.rootConversationId) {
    // Re-read the shared session: the plot plan was consumed after `shared` was loaded, so writing
    // the stale object back would resurrect it.
    const leaseSession = storage.getSession('default');
    const leaseStoryKey = session.sessionStartStoryKey;
    const existingTurns = storyLog.readTurns(leaseStoryKey);
    const servedFloor = existingTurns.length > 0 ? existingTurns[existingTurns.length - 1].index : 0;
    // Remember the constant entries of the dynamic memory books (TableDB / analyzer archive) the
    // bundle just carried, so the reused writer's delta re-sends them only when the data changes.
    const dynamicConstKeys: string[] = [];
    for (const book of [tableDbLorebook, chatAnalysisLorebook]) {
      if (!book) continue;
      for (const entry of book.entries) {
        if (!entry.enabled || !entry.constant || !entry.content.trim()) continue;
        dynamicConstKeys.push(constantEntryToken(book.id, entry));
      }
    }
    leaseSession.writerLease = {
      role: 'writer',
      conversationId: convId,
      rootConversationId: payload.rootConversationId,
      turnsServed: 0,
      contextTokens: 0,
      storyKey: leaseStoryKey,
      contextSignature: computeLeaseSignature({
        storyKey: leaseStoryKey,
        cardId: card.id,
        personaKey: `${config.userName}|${config.userPersona}`,
        presetId: preset?.id ?? '',
        contextEpoch: leaseSession.storyContextEpoch ?? 0,
        extra: config.writerModel ?? '',
        contentKey: computeLeaseContentKey({ card, preset, lorebooks }),
      }),
      servedFloorsHash: computeServedFloorsHash(existingTurns, servedFloor),
      seenLorebookKeys: [...bundle.triggeredLorebookKeys, ...dynamicConstKeys],
      staticPromptDigest: computeStaticPromptDigest(config),
      servedFloor,
      spawnedAt: Date.now(),
      lastUsedAt: Date.now(),
    };
    storage.saveSession(leaseSession);
  }
  if (config.enablePostHistoryInjection) {
    session.lastPostHistoryTurn = session.turnCount + 1;
  }
  // Record injected lorebook entries so the next PreInvocation honors the cooldown instead of
  // re-injecting the same keyword-triggered entries it already received from this bundle.
  for (const key of bundle.triggeredLorebookKeys) {
    session.injectedLorebookTurns[key] = session.turnCount + 1;
  }
  storage.saveSession(session);
  // Sync newly initialized MVU statData (e.g. from external active lorebook [initvar]) back to shared 'default' store
  // so story_commit_turn on turn #1 never wipes statData back to {}.
  if (
    convId !== 'default' &&
    Object.keys(shared.statData ?? {}).length === 0 &&
    Object.keys(bundle.statData ?? {}).length > 0
  ) {
    const latestShared = storage.getSession('default');
    if (Object.keys(latestShared.statData ?? {}).length === 0) {
      latestShared.statData = { ...bundle.statData };
      storage.saveSession(latestShared);
    }
  }

  const plainTextStopMode =
    (config.writerCommitMode ?? 'plain_text_stop_hook') === 'plain_text_stop_hook' &&
    Boolean(session.isWriterSubagent);
  const handoff = plainTextStopMode
    ? '[Plain-Text Stop-Hook Delivery Mode Active] Override any default instruction to call `story_commit_turn`. Do NOT call `story_commit_turn` or any other tool in this turn. Keep internal thinking brief (key outline only) and output the complete story turn—including all preset/card tags, `<update>`, `<StatusPlaceHolderImpl/>`, `<memory_summary>`, and prose—directly as normal plain-text assistant output. A local Stop hook will automatically commit your reply to the side-pane and prompt you for a 1-line receipt.'
    : turnId
      ? hostBoundWriter
        ? `The host normally attaches this turn ID. Omit it on the first tool call. Only if the hook was unavailable and this exact turn is still active, use its fixed fallback: ${turnId}. Do not retry a stale reply.`
        : formatTurnHandoff(turnId)
      : '';
  const systemMessage = [bundle.systemMessage, handoff].filter(Boolean).join('\n\n');
  const chunks = splitIntoInjectChunks(systemMessage, 20480);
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
  let config = storage.getConfig();
  if (!config.enabled || !config.activeCardId) return;
  const card = storage.getCard(config.activeCardId);
  if (!card) return;
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lorebooks: Lorebook[] = config.activeLorebookIds
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);
  if (hasEjsInAssets(card, preset, lorebooks)) {
    await initEjsSandbox();
  }
}

async function main(): Promise<void> {
  const raw = (await readStdin()).trim();
  const payload: SessionStartInput = raw ? JSON.parse(raw) : {};
  const storage = new TavernStorage();
  await warmupEjsIfNeeded(storage);
  const result = handleSessionStart(payload, storage);
  process.stdout.write(JSON.stringify(result));
}

if (isDirectMain(import.meta.url)) {
  main().catch(() => {
    // Never crash the agent loop on hook error; fail open cleanly
    process.stdout.write(JSON.stringify({}));
  });
}
