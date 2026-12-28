import type { CharacterCard, Lorebook, Preset, SessionRuntime, TavernConfig } from '../core/types.js';
import { TavernStorage } from '../core/storage.js';
import { getActiveStoryKey, StoryLogStore } from '../core/story-log.js';
import { clearStagedSubmission } from '../core/story-turn-handoff.js';
import { layoutExtensionPrompts } from '../core/extension-prompt-layout.js';
import { matchesPromptSnapshot } from './submission-scope.js';
import { LORE_SCAN_RECENT_TURNS, scanLorebooks } from '../core/lorebook-engine.js';
import { CURRENT_USER_INPUT_NOTICE, formatCompactState } from '../core/prompt-assembler.js';
import { evaluateMacros, type MacroContext } from '../core/macro-engine.js';
import { renderEjsTemplate } from '../core/ejs-engine.js';
import { mergeChatAnalysisLorebooks } from '../core/analyzer-engine.js';
import { buildMemoryPromptInstruction } from '../core/memory-engine.js';
import { buildStoryInput } from '../core/story-input.js';
import { resolvePeriodicAnalyzerConfig } from '../core/types.js';
import {
  computeStaticPromptDigest,
  constantEntryToken,
  recalledEntryToken,
} from '../core/writer-lease.js';
import { formatDirectorLedgerText } from '../core/story-director.js';
import { loadActiveTableDbLorebook } from './table-db-runner.js';

const DEFAULT_SESSION_ID = 'default';

export interface TurnDelta {
  /** The turn id the reused writer must present to `story_commit_turn`. */
  turnId: string;
  /** The user input of this turn. */
  userInput?: string;
  /** Pre-generation plot guidance staged for this turn. */
  plotPlanText?: string;
  /** World-book entries the planner promoted for this turn. */
  promotedLoreText?: string;
  /** World-book entries newly triggered by this turn. */
  triggeredLoreText?: string;
  /** Constant entries of the dynamic memory books (TableDB / analyzer archive) that are new or changed. */
  updatedLoreText?: string;
  /** Chronicle rows the planner recalled (`<recall>AMxxxx</recall>`), delivered on this turn only. */
  recalledLoreText?: string;
  /** Compact live state snapshot. */
  stateText?: string;
  /** The delta rendered as one prompt block. */
  text: string;
  /** Entry keys included in `triggeredLoreText` / `recalledLoreText`, so the caller can remember them. */
  seenLorebookKeys: string[];
  /** Digest of the static prompt blocks (Author's Note + memory contract) this delta carried. */
  staticPromptDigest: string;
  /** True when the Author's Note / memory contract were re-sent because they changed. */
  staticPromptsDelivered: boolean;
  /** True when script-injected prompts were delivered and should not be sent again this turn. */
  scriptPromptsDelivered: boolean;
}

export interface BuildTurnDeltaParams {
  storage: TavernStorage;
  /** Story key (card#slot) of the active playthrough. */
  storyKey: string;
  /** Entry keys the leased writer has already seen in its cached context. */
  seenLorebookKeys?: string[];
}

/**
 * Builds the per-turn delta for a REUSED story-writer subagent.
 *
 * A fresh writer receives the whole world through its SessionStart bundle. A reused writer keeps
 * that world in its own conversation, so it only needs what changed since its last turn: the user
 * input, the plot guidance, the world-book entries that just triggered, the promoted lore, the
 * chronicle rows the planner recalled, and the current live state.
 */
export function buildTurnDelta(params: BuildTurnDeltaParams): TurnDelta | null {
  const { storage, storyKey } = params;
  const config = storage.getConfig();
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const turnId = shared.lastIssuedCommitId;
  if (!turnId) return null;
  const scope = shared.pendingDirectorPromptScope;
  const storyLog = new StoryLogStore(storage.rootDir);
  if (scope && (scope.submissionId !== shared.activeSubmissionId || scope.text !== shared.lastUserInputForCommit ||
      getActiveStoryKey(config) !== storyKey || !matchesPromptSnapshot(config, storyLog, scope))) return null;
  const extension = layoutExtensionPrompts(shared.pendingDirectorScriptPrompts);

  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const lease = shared.writerLease;

  const turns = (() => {
    try {
      // Keep one extra turn to resolve a choice at the start of the scan window.
      return storyLog.readTurns(storyKey).slice(-LORE_SCAN_RECENT_TURNS - 1);
    } catch {
      return [];
    }
  })();
  const { userInput, scanMessages } = buildStoryInput(turns, shared.lastUserInputForCommit ?? '', config, card, storyKey);
  const parts: string[] = [];
  parts.push(`[Current Story Turn · Delta]\nturnId: ${turnId}`);
  // The leased writer already has the card and history. Preserve the ST positions as
  // labelled additions around the one real input, without replaying or editing history.
  parts.push(...extension.before, ...extension.after, ...extension.preUser.map(p => p.text));
  if (userInput) parts.push(`${CURRENT_USER_INPUT_NOTICE}\n[User Input]\n${userInput}`);
  parts.push(...extension.postUser);

  const plan = shared.pendingPlotPlan;
  const activePlan = plan && (!plan.storyKey || plan.storyKey === storyKey) ? plan : undefined;
  const directorLedgerText = formatDirectorLedgerText(storage.getStoryDirectorState(storyKey));
  if (directorLedgerText) parts.push(directorLedgerText);
  if (activePlan?.planText?.trim()) {
    parts.push(`[Director Plot Guidance]\n${activePlan.planText.trim()}`);
  }

  // Script-injected prompts staged for this turn (the same blocks a fresh writer gets at SessionStart).
  const { books, tableDbLorebook, chatAnalysisLorebook } = collectLorebooks(
    storage,
    config,
    card,
    preset,
    storyKey,
    activePlan?.recalledCodes,
  );
  const scopedForEjs = buildScopedVariablesForEjs(shared, storyKey, card, preset);

  const scriptPromptsText = renderScriptPrompts(
    shared.pendingDirectorScriptPrompts,
    config,
    card,
    shared,
    preset,
    books,
    scopedForEjs,
  );
  if (scriptPromptsText) parts.push(`[Script Injected Prompts]\n${scriptPromptsText}`);

  const alreadySeen = new Set(params.seenLorebookKeys ?? []);
  const promoted = activePlan?.promotedLore?.length
    ? buildPromotedLoreText(config, card, books, activePlan.promotedLore, scanMessages, shared, alreadySeen, scopedForEjs, extension.scanText)
    : { text: '', keys: [] as string[] };
  if (promoted.text) parts.push(`[Promoted Lore]\n${promoted.text}`);

  const scan = scanLorebooks(books, {
    lorebookBudgetFloor: config.lorebookBudgetFloor,
    recentMessages: scanMessages,
    injectedText: extension.scanText,
    currentTurn: (shared.turnCount ?? 0) + 1,
    cooldownTurns: 0,
    injectedLorebookTurns: {},
  });
  const fresh = scan.triggered.filter((item) => !alreadySeen.has(item.entryKey));
  const ctx = buildMacroContext(config, card, shared, preset);
  let triggeredLoreText: string | undefined;
  if (fresh.length > 0) {
    triggeredLoreText = fresh
      .map((item) => `[Lore: ${item.entry.comment}]\n${renderLoreText(item.entry.content, ctx, card, books, config, scopedForEjs)}`)
      .join('\n\n');
    parts.push(`[Triggered World Info]\n${triggeredLoreText}`);
  }

  // Dynamic memory layers (the TableDB worldbook and the analyzer's chat archive) change after the
  // writer has spawned: a fresh bundle carries their constant entries, so a reused writer must
  // receive the ones that are new or whose text changed since its last pull.
  const updatedLoreItems: Array<{ token: string; entry: Lorebook['entries'][number] }> = [];
  for (const book of [tableDbLorebook, chatAnalysisLorebook]) {
    if (!book) continue;
    for (const entry of book.entries) {
      if (!entry.enabled || !entry.constant || !entry.content.trim()) continue;
      // Rows promoted by this turn's `<recall>` are delivered by the [Recalled Chronicle] section.
      if (entry.recallCodes?.length) continue;
      const token = constantEntryToken(book.id, entry);
      if (alreadySeen.has(token)) continue;
      updatedLoreItems.push({ token, entry });
    }
  }
  let updatedLoreText: string | undefined;
  if (updatedLoreItems.length > 0) {
    updatedLoreText = updatedLoreItems
      .map(({ entry }) => `[Lore: ${entry.comment}]\n${renderLoreText(entry.content, ctx, card, books, config, scopedForEjs)}`)
      .join('\n\n');
    parts.push(`[Updated World Info]\n${updatedLoreText}`);
  }

  // Recalled chronicle rows: the planner named `<recall>AMxxxx</recall>` codes, which the TableDB
  // lorebook promotes to constant entries — a fresh writer's bundle carries them as constants, but
  // a reused writer only gets this delta. Deliver the recalled rows here, once: their tokens join
  // seenLorebookKeys so a recall never re-sends a row the writer already holds.
  const recalledItems: Array<{ token: string; entry: Lorebook['entries'][number]; codes: string[] }> = [];
  if (activePlan?.recalledCodes?.length && tableDbLorebook) {
    const wanted = new Set(
      activePlan.recalledCodes.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean),
    );
    for (const entry of tableDbLorebook.entries) {
      if (!entry.enabled || !entry.content.trim() || !entry.recallCodes?.length) continue;
      const codes = entry.recallCodes.filter((c) => wanted.has(c.toUpperCase()));
      if (codes.length === 0) continue;
      const token = recalledEntryToken(codes, entry.content);
      if (alreadySeen.has(token)) continue;
      recalledItems.push({ token, entry, codes });
    }
  }
  let recalledLoreText: string | undefined;
  if (recalledItems.length > 0) {
    recalledLoreText = recalledItems
      .map(({ entry, codes }) => `[Chronicle ${codes.join(', ')}]\n${renderLoreText(entry.content, ctx, card, books, config, scopedForEjs)}`)
      .join('\n\n');
    parts.push(`[Recalled Chronicle]\n${recalledLoreText}`);
  }
  const seenLorebookKeys = [
    ...alreadySeen,
    ...promoted.keys,
    ...fresh.map((item) => item.entryKey),
    ...updatedLoreItems.map((item) => item.token),
    ...recalledItems.map((item) => item.token),
  ];

  // Static prompt blocks ride along with the writer's first bundle; only a change since then is
  // re-sent (the lease remembers the digest it already holds).
  const staticPromptDigest = computeStaticPromptDigest(config);
  let staticPromptsDelivered = false;
  if (!lease || lease.staticPromptDigest !== staticPromptDigest) {
    const staticBlocks: string[] = [];
    if (config.authorsNoteEnabled && config.authorsNote?.trim()) {
      staticBlocks.push(
        `[Author's Note]\n${renderText(config.authorsNote.trim(), config, card, shared, preset, books, scopedForEjs)}`,
      );
    }
    const memContract = buildMemoryPromptInstruction(config.memoryPlugin);
    if (memContract) staticBlocks.push(memContract);
    if (staticBlocks.length > 0) {
      parts.push(staticBlocks.join('\n\n'));
      staticPromptsDelivered = true;
    }
  }

  const stateText = formatCompactState(shared.state, card?.name ?? '');
  if (stateText.trim()) parts.push(`[Live State]\n${stateText.trim()}`);

  return {
    turnId,
    userInput: shared.lastUserInputForCommit,
    plotPlanText: activePlan?.planText,
    promotedLoreText: promoted.text || undefined,
    triggeredLoreText,
    updatedLoreText,
    recalledLoreText,
    stateText: stateText.trim() || undefined,
    text: parts.join('\n\n'),
    seenLorebookKeys,
    staticPromptDigest,
    staticPromptsDelivered,
    scriptPromptsDelivered: Boolean(scriptPromptsText || shared.pendingDirectorScriptPrompts?.some(p => p.native)),
  };
}

/**
 * Records that the leased writer received this turn's delta. Shared by the `story_get_state` pull
 * and by the wake-up injection, so both leave the lease and the commit gate in the same state.
 */
export function markTurnDeltaDelivered(storage: TavernStorage, delta: TurnDelta): void {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  if (shared.lastIssuedCommitId !== delta.turnId) return;
  // Remember what the leased writer has seen, and which turn it received, so the commit gate can
  // verify the writer loaded this turn's delta before it writes.
  shared.lastDeltaPullTurnId = delta.turnId;
  if (shared.writerLease) {
    shared.writerLease.seenLorebookKeys = delta.seenLorebookKeys;
    if (delta.staticPromptsDelivered) shared.writerLease.staticPromptDigest = delta.staticPromptDigest;
    shared.writerLease.lastUsedAt = Date.now();
  }
  // Script prompts belong to this turn only: drop them once handed over so a second delivery does not repeat them.
  if (delta.scriptPromptsDelivered) {
    shared.pendingDirectorScriptPrompts = undefined;
    const scope = shared.pendingDirectorPromptScope;
    shared.pendingDirectorPromptScope = undefined;
    if (scope && scope.submissionId === shared.stagedSubmissionId) clearStagedSubmission(shared);
  }
  storage.saveSession(shared);
}

function collectLorebooks(
  storage: TavernStorage,
  config: TavernConfig,
  card: CharacterCard | null,
  preset: Preset | null,
  storyKey: string,
  recalledCodes?: string[],
): { books: Lorebook[]; tableDbLorebook: Lorebook | null; chatAnalysisLorebook: Lorebook | null } {
  const activeLorebooks = (config.activeLorebookIds ?? [])
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);
  const analyzerEnabled = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer).enabled;
  const chatAnalysisLorebook = analyzerEnabled
    ? storage.getChatAnalysisLorebook(storyKey)
    : null;
  const merged = chatAnalysisLorebook
    ? mergeChatAnalysisLorebooks(card?.embeddedLorebook, activeLorebooks, chatAnalysisLorebook)
    : { embeddedLorebook: card?.embeddedLorebook, lorebooks: activeLorebooks };
  const tableDbLorebook = loadActiveTableDbLorebook(storage, storyKey, { recalledCodes });
  // The card's embedded world book belongs to the scan too: a fresh writer's bundle scans it, so a
  // reused writer must still receive the entries it triggers on later turns.
  const all: Array<Lorebook | undefined | null> = [merged.embeddedLorebook, tableDbLorebook, ...merged.lorebooks];
  return { books: all.filter((b): b is Lorebook => Boolean(b)), tableDbLorebook, chatAnalysisLorebook };
}

function buildScopedVariablesForEjs(
  session: SessionRuntime,
  storyKey: string,
  card: CharacterCard | null,
  preset: Preset | null,
) {
  return {
    chat: session.scopedVariables?.chatByStoryKey?.[storyKey] ?? {},
    character: {
      ...(card?.tavernHelperVariables ?? {}),
      ...(card ? (session.scopedVariables?.characterByCardId?.[card.id] ?? {}) : {}),
    },
    preset: preset ? (session.scopedVariables?.presetById?.[preset.id] ?? {}) : {},
    global: session.scopedVariables?.global ?? {},
  };
}

/** Renders text with the same EJS + macro pipeline the SessionStart bundle uses. */
function renderText(
  raw: string,
  config: TavernConfig,
  card: CharacterCard | null,
  session: SessionRuntime,
  preset: Preset | null,
  books: Lorebook[],
  scopedVariables?: ReturnType<typeof buildScopedVariablesForEjs>,
): string {
  const ctx = buildMacroContext(config, card, session, preset);
  const userName = config.userName || 'User';
  try {
    const ejs = renderEjsTemplate(raw, {
      statData: ctx.statData ?? {},
      vars: ctx.vars,
      scopedVariables,
      card: card ?? undefined,
      lorebooks: books,
      userName,
      lastMessageId: ctx.lastMessageId,
    });
    return evaluateMacros(ejs, ctx);
  } catch {
    return raw;
  }
}

/** Joins the helper-script prompt blocks staged for this turn, mirroring the bundle's filter. */
function renderScriptPrompts(
  prompts: SessionRuntime['pendingDirectorScriptPrompts'],
  config: TavernConfig,
  card: CharacterCard | null,
  session: SessionRuntime,
  preset: Preset | null,
  books: Lorebook[],
  scopedVariables?: ReturnType<typeof buildScopedVariablesForEjs>,
): string {
  const blocks: string[] = [];
  for (const prompt of prompts ?? []) {
    if (!prompt || prompt.native || prompt.position === 'none') continue;
    const text = typeof prompt.content === 'string' ? prompt.content.trim() : '';
    if (!text) continue;
    blocks.push(renderText(text, config, card, session, preset, books, scopedVariables));
  }
  return blocks.join('\n\n');
}

function buildMacroContext(
  config: TavernConfig,
  card: CharacterCard | null,
  session: SessionRuntime,
  preset: Preset | null,
): MacroContext {
  const userName = config.userName || 'User';
  return {
    char: card?.name ?? '',
    user: userName,
    persona: config.userPersona,
    scenario: card?.scenario ?? '',
    vars: { ...session.variables },
    statData: { ...(session.statData ?? {}) },
    lastUserMessage: session.lastUserInputForCommit ?? '',
    lastCharMessage: '',
    lastMessage: session.lastUserInputForCommit ?? '',
    lastMessageId: (session.turnCount ?? 0) + 1,
    original: card?.postHistoryInstructions ?? '',
  };
}

function renderLoreText(
  content: string,
  ctx: MacroContext,
  card: CharacterCard | null,
  books: Lorebook[],
  config: TavernConfig,
  scopedVariables?: ReturnType<typeof buildScopedVariablesForEjs>,
): string {
  const userName = config.userName || 'User';
  try {
    const ejs = renderEjsTemplate(content, {
      statData: ctx.statData ?? {},
      vars: ctx.vars,
      scopedVariables,
      card: card ?? undefined,
      lorebooks: books,
      userName,
      lastMessageId: ctx.lastMessageId,
    });
    return evaluateMacros(ejs, ctx);
  } catch {
    return content;
  }
}

/**
 * Renders the world-book entries the planner promoted for this turn, skipping the ones the writer's
 * own keyword scan would already activate (so nothing is injected twice).
 */
function buildPromotedLoreText(
  config: TavernConfig,
  card: CharacterCard | null,
  books: Lorebook[],
  promoted: ReadonlyArray<{ bookId: string; uid: string; comment: string }>,
  scanMessages: string[],
  session: SessionRuntime,
  seenKeys: Set<string>,
  scopedVariables?: ReturnType<typeof buildScopedVariablesForEjs>,
  injectedText?: string,
): { text: string; keys: string[] } {
  const scan = scanLorebooks(books, {
    lorebookBudgetFloor: config.lorebookBudgetFloor,
    recentMessages: scanMessages,
    injectedText,
    currentTurn: 1,
    cooldownTurns: 0,
    injectedLorebookTurns: {},
  });
  const alreadyActive = new Set(
    [...scan.constantBefore, ...scan.constantAfter, ...scan.triggered].map(
      (item) => `${item.bookId}:${item.entry.uid}`,
    ),
  );
  const ctx = buildMacroContext(config, card, session, null);
  const chunks: string[] = [];
  const included = new Set<string>();
  for (const item of promoted) {
    const key = `${item.bookId}:${item.uid}`;
    if (alreadyActive.has(key) || included.has(key)) continue;
    // The leased writer already holds this entry in its cached context.
    if (seenKeys.has(key)) continue;
    const book = books.find((b) => b.id === item.bookId);
    const entry = book?.entries.find((e) => e.uid === item.uid);
    if (!entry || !entry.enabled || !entry.content.trim()) continue;
    included.add(key);
    chunks.push(`[Lore: ${entry.comment}]\n${renderLoreText(entry.content, ctx, card, books, config, scopedVariables)}`);
  }
  return { text: chunks.join('\n\n'), keys: [...included] };
}
