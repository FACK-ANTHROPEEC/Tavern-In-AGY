export interface LorebookEntry {
  uid: string;
  /** Original World Info metadata, without duplicating large entry texts. */
  nativeFields?: Record<string, unknown>;
  nativeKey?: string;
  keys: string[];
  secondaryKeys: string[];
  selective: boolean;
  /** 0 = AND_ANY, 1 = NOT_ALL, 2 = NOT_ANY, 3 = AND_ALL */
  selectiveLogic: 0 | 1 | 2 | 3;
  constant: boolean;
  content: string;
  comment: string;
  enabled: boolean;
  order: number;
  position: 'before_char' | 'after_char' | 'in_chat';
  depth?: number;
  /** SillyTavern in-chat injection role (0=system, 1=user, 2=assistant) */
  role?: 'system' | 'user' | 'assistant';
  caseSensitive?: boolean;
  matchWholeWords?: boolean;
  excludeRecursion?: boolean;
  preventRecursion?: boolean;
  delayUntilRecursion?: boolean;
  scanDepth?: number;
  /**
   * Derived only (never persisted): the chronicle codes (`AM0001` …) that promoted this TableDB
   * row to a constant entry because the plot planner named them in `<recall>`.
   */
  recallCodes?: string[];
}

export interface Lorebook {
  id: string;
  nativeFields?: Record<string, unknown>;
  name: string;
  description?: string;
  scanDepth: number;
  tokenBudget: number;
  recursiveScanning: boolean;
  maxRecursionSteps: number;
  entries: LorebookEntry[];
  importedAt: string;
}

export interface TavernHelperScriptButton {
  name: string;
  visible: boolean;
}

export interface TavernHelperScript {
  id?: string;
  name: string;
  content: string;
  enabled: boolean;
  info?: string;
  data?: Record<string, unknown>;
  source?: 'global' | 'preset' | 'card';
  /** 仅由侧栏手动指定，随全局脚本停用而暂停。导入助手 JSON 时忽略。 */
  writerAdapter?: 'twintail';
  button?: { enabled: boolean; buttons: TavernHelperScriptButton[] };
}

import type {
  PendingPlotPlan,
  PlotPlannerConfig,
  TableDatabaseConfig,
} from './table-db-types.js';
export * from './table-db-types.js';

export interface CharacterCard {
  id: string;
  name: string;
  creator?: string;
  characterVersion?: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings?: string[];
  messageExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
  tags: string[];
  avatar?: string;
  avatarDataUrl?: string;
  embeddedLorebook?: Lorebook;
  regexScripts?: RegexScript[];
  tavernHelperScripts?: TavernHelperScript[];
  /** Preserved character-scoped variables from extensions.tavern_helper.variables */
  tavernHelperVariables?: Record<string, unknown>;
  customExtensions?: Record<string, unknown>;
  resourceOrigins?: string[];
  importedAt: string;
}

export interface PresetPromptItem {
  identifier: string;
  name: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  enabled: boolean;
  marker: boolean;
  injectionPosition: number;
  injectionDepth: number;
  injectionOrder: number;
  isSectionHeader: boolean;
  forbidOverrides?: boolean;
  /** True when the prompt exists in the preset library (`prompts_unused`) rather than active `prompt_order`. */
  unused?: boolean;
  /** Extra metadata attached by TavernHelper / community preset scripts. */
  extra?: Record<string, unknown>;
}

export interface RegexScript {
  id?: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  disabled: boolean;
  placement: number[];
  /** Preserve a standalone import's explicit empty source list. */
  strictPlacement?: boolean;
  trimStrings?: string[];
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  minDepth?: number | null;
  maxDepth?: number | null;
  /** 0 = NONE, 1 = RAW, 2 = ESCAPED */
  substituteRegex?: number;
}

export interface Preset {
  id: string;
  name: string;
  prompts: PresetPromptItem[];
  regexScripts: RegexScript[];
  tavernHelperScripts?: TavernHelperScript[];
  /** Preserved arbitrary preset.extensions keys (excluding regex_scripts/tavern_helper.scripts) and tavern_helper.variables. */
  extensions?: Record<string, unknown>;
  resourceOrigins?: string[];
  samplingMeta: Record<string, unknown>;
  importedAt: string;
}

export interface LiveCharacterState {
  location: string;
  timeOfDay: string;
  mood: string;
  outfit: string;
  affection: number;
  inventory: string[];
  activeGoals: string[];
  customFields: Record<string, string>;
  summary: string;
  updatedAt: string;
}

export interface StoryTurn {
  /** Imported player input not followed by an assistant message. */
  userOnly?: true;
  turnId: string;
  index: number;
  userMessage?: string;
  /** Speaker at the time of the turn. Older logs use the pre-migration name. */
  userName?: string;
  narrative: string;
  /** Original floor text for display regexes that consume MVU markup. */
  displayNarrative?: string;
  /** Parsed commands for the live MVU event. Older turns predate this field. */
  mvuCommands?: MvuCommand[];
  thought?: string;
  /** Per-turn concise plot summary (~200 chars) used when this floor falls outside the full-prose window */
  memorySummary?: string;
  /** Optional fields keep existing JSONL snapshots readable after a plugin upgrade. */
  statsSnapshot?: Partial<LiveCharacterState>;
  /** Per-floor MVU stat_data snapshot for exact rollback on Swipe/Re-roll */
  statData?: Record<string, unknown>;
  /** Explicit message-variable replacement, including intentionally removed or empty data. */
  statDataReplaced?: boolean;
  /** When true, this floor stays in the log and UI but is omitted from prompt history sent to the model. */
  hidden?: boolean;
  options?: Array<{ label: string; category: string; text: string }>;
  createdAt: string;
}

export interface MvuCommand {
  type: 'set' | 'insert' | 'delete' | 'add';
  args: string[];
  full_match: string;
  reason: string;
}

export interface MemoryPluginConfig {
  /** Enable sliding-window history with per-turn summaries. */
  enabled: boolean;
  /** Let the preset alone decide whether and how to write a summary. */
  usePresetSummary?: boolean;
  /** Read verified multi-turn summaries on resume. Never generate them. */
  pairedHistory?: boolean;
  /** Number of latest floors (each user input = 1 floor, each assistant narrative = 1 floor) sent in full prose */
  recentFullFloors: number;
  /** Target character length hint for the per-turn summary (default 200) */
  summaryLengthHint: number;
  /** Optional custom instruction prompt overriding the built-in summary contract */
  customPrompt?: string;
  /** How <memory_summary> is displayed in the side-pane reader: 'fold' (collapsible chip) or 'hide' */
  summaryDisplayMode?: 'fold' | 'hide';
}

export interface SensitiveWordFilterConfig {
  /** Master toggle for pre-prompt sensitive-word to Taiwan Bopomofo (注音符号) filtering */
  enabled: boolean;
  /** Whether to include the built-in common single-char & two-char sensitive word list (default true) */
  useBuiltInWords: boolean;
  /** User custom rules, one per line: `词` (auto Bopomofo) or `词=自定义注音` (`#` lines are comments) */
  customWordsText: string;
  /** Whitelist of words exempted from replacement, one per line */
  excludeWordsText: string;
  /** Whether to inject a brief system hint so the model naturally understands Bopomofo terms (default true) */
  injectHint: boolean;
}

export interface PromptPaddingConfig {
  /** Master toggle for prepending a calibration corpus entry to assembled prompts */
  enabled: boolean;
  /** Selection mode: 'random' picks a random entry each turn; 'fixed' pins one entry for KV-Cache prefix stability */
  mode?: 'random' | 'fixed';
  /** Entry ID pinned when mode === 'fixed' (e.g. 'builtin-1' or 'custom-1') */
  fixedEntryId?: string;
  /** Whether to include the built-in corpus pool (default true) */
  useBuiltInPool: boolean;
  /** Optional user custom corpus entries separated by a standalone `---` line */
  customCorpusText: string;
  /** Optional custom ignore directive placed at the top of the isolation tag (blank = built-in directive) */
  customIgnoreInstruction?: string;
}

export interface PendingForkContext {
  cardId: string;
  /** 同一份外部 JSONL 可以反复导入到不同槽位，回复 ID 并不跨存档唯一。 */
  storyKey?: string;
  turns: StoryTurn[];
  state: LiveCharacterState;
  statData?: Record<string, unknown>;
  createdAt: string;
}

export interface ScopedVariablesSnapshot {
  chat: Record<string, unknown>;
  character: Record<string, unknown>;
  preset: Record<string, unknown>;
  global: Record<string, unknown>;
  script: Record<string, Record<string, unknown>>;
}

export interface ScopedVariablesBuckets {
  pairedHistoryByStoryKey?: Record<string, import('./paired-history.js').PairedHistory>;
  messageFieldsByStoryKey?: Record<string, Record<string, Record<string, unknown>>>;
  metadataByStoryKey?: Record<string, Record<string, unknown>>;
  chatByStoryKey?: Record<string, Record<string, unknown>>;
  scriptByStoryKey?: Record<string, Record<string, Record<string, unknown>>>;
  characterByCardId?: Record<string, Record<string, unknown>>;
  presetById?: Record<string, Record<string, unknown>>;
  global?: Record<string, unknown>;
}

export interface ScriptInjectedPrompt {
  id: string;
  content: string;
  /** Managed ST extensions use native position, role and scan semantics. */
  native?: boolean;
  /** Interceptor edits already have an explicit message order at the same depth. */
  preserveOrder?: boolean;
  position?: 'in_chat' | 'before_char' | 'after_char' | 'none' | string;
  depth?: number;
  role?: 'system' | 'user' | 'assistant';
  should_scan?: boolean;
}

export interface ScriptPromptScope {
  cardId: string;
  chatSlot: string;
  turnId: string | null;
  submissionId: string;
  text: string;
  /** 仅供本轮写手展示。快照、世界书与存档始终依据 text 原文。 */
  writerInput?: string;
}

/** Which reusable subagent role a lease belongs to. The background analyzer is deliberately absent: it is disposable. */
export type LeaseRole = 'writer' | 'planner';

/**
 * A reusable subagent lease: the subagent survives across story turns and is retired only when
 * the policy threshold is reached or the story context it was opened with changes.
 */
export interface AgentLease {
  role: LeaseRole;
  /** AGY conversation id of the leased subagent. */
  conversationId: string;
  /** Root (director window) conversation the subagent was spawned from. */
  rootConversationId?: string;
  /** Turns this subagent has already served. */
  turnsServed: number;
  /** Latest measured context size (tokens) of the subagent. */
  contextTokens: number;
  /** Story key (card#slot) the lease was opened for. */
  storyKey: string;
  /** Signature of the story context the lease was opened with; a change invalidates the lease. */
  contextSignature: string;
  /** Rolling hash of the floors the lease has already served; an edit/rollback invalidates it. */
  servedFloorsHash: string;
  /** World-book entry keys the leased subagent has already seen, so the delta only sends new ones. */
  seenLorebookKeys?: string[];
  pairedPromptDigest?: string;
  /** Digest of the static prompt blocks (Author's Note + memory contract) the lease already holds. */
  staticPromptDigest?: string;
  /** Planner lease only: section digests (e.g. `index`) of the task prompt it already holds, for incremental tasks. */
  plannerPromptDigests?: Record<string, string>;
  /** Highest floor index this lease has already committed. */
  servedFloor: number;
  /** Epoch (ms) when the lease was opened. */
  spawnedAt: number;
  /** Epoch (ms) of the latest dispatch to this lease. */
  lastUsedAt: number;
  /** Turn id of the latest reuse wake-up (`send_message`), cleared once that turn commits. */
  pendingReuseTurnId?: string;
  /** Writer lease only: committed floor count when `pendingReuseTurnId` was dispatched. */
  pendingReuseFloorCount?: number;
}

export interface SessionRuntime {
  conversationId: string;
  turnCount: number;
  lastUserInputHash: string;
  /** Tracks which card & preset had SessionStart injected into this conversation */
  sessionStartCardId?: string;
  sessionStartStoryKey?: string;
  sessionStartContextEpoch?: number;
  /** 有隐藏楼层时，非导演模式从存档读取扫描窗口，宿主转录仍含隐藏前的原文。 */
  sessionStartHasHiddenTurns?: boolean;
  /** Changes when the active save or its history is replaced. */
  storyContextEpoch?: number;
  sessionStartPresetId?: string;
  sessionStartPersonaSignature?: string;
  /** Lorebook entry key (`${bookId}:${uid}`) -> last turn injected */
  injectedLorebookTurns: Record<string, number>;
  lastStateInjectedHash: string;
  lastPostHistoryTurn: number;
  recentMessages: string[];
  variables: Record<string, string>;
  /** True MVU stat_data tree (initialized from [initvar] & updated via RFC 6902 JSON Patch) */
  statData: Record<string, unknown>;
  /** Isolated non-message TavernHelper variable scopes (chat/script/character/preset/global), kept cleanly separate from MVU statData */
  scopedVariables?: ScopedVariablesBuckets;
  state: LiveCharacterState;
  latestOptions: Array<{ label: string; category: string; text: string }>;
  /** Latest user input cached by PreInvocation in directorMode for the spawned subagent's SessionStart lorebook scan */
  pendingDirectorInput?: string;
  pendingDirectorInputAt?: number;
  /** Real user input staged by the side-pane reader so the main chat only receives a minimal floor-trigger signal */
  stagedSidePaneInput?: string;
  stagedSidePaneInputAt?: number;
  stagedSubmissionId?: string;
  activeSubmissionId?: string;
  /** Desktop side-pane instance id that staged `stagedSidePaneInput` (used to verify or reject relay ownership) */
  stagedPaneId?: string;
  /** Mobile Companion queued input id associated with `stagedSidePaneInput` (for cross-process error feedback) */
  stagedCompanionId?: string;
  /** Prompt blocks injected by helper scripts (e.g. `injectPrompts`) during side-pane pre-generation hooks */
  stagedScriptPrompts?: ScriptInjectedPrompt[];
  stagedScriptPromptsAt?: number;
  stagedScriptPromptScope?: ScriptPromptScope;
  /** Script-injected prompt blocks promoted by PreInvocation for the spawned writer subagent's SessionStart */
  pendingDirectorScriptPrompts?: ScriptInjectedPrompt[];
  pendingDirectorPromptScope?: ScriptPromptScope;
  /** Fallback user message captured by PreInvocation in case story_commit_turn omits userMessage */
  lastUserInputForCommit?: string;
  /** 写手拿到过替换文本，提交时忽略其回显的 userMessage。 */
  writerInputReplaced?: boolean;
  /** Last issued handoff ID, retained after consumption so untagged/delayed writes cannot bypass it. */
  lastIssuedCommitId?: string;
  /** Assigned by the RP origin hook, not provided by the writer. */
  directorOriginConversationId?: string;
  /** An immutable, per-child binding after seeing the parent's dispatch marker in host metadata. */
  writerTurnBinding?: {
    turnId: string;
    rootConversationId: string;
    requiresDelta?: boolean;
    /** Only the host's PreToolUse hook can mark this child as the submitter. Rebinding drops both fields. */
    mcpSubmitted?: true;
    receipt?: { floor: number; savedId: string; revision: string; notice: string; stopped?: true };
  };
  /** Bound turnId for plain-text Stop hook auto-commit (works with or without rootConversationId). */
  stopHookTurnId?: string;
  /** Turn ID already auto-committed by the Stop hook so the 2nd-round receipt turn never double-commits or loops. */
  stopHookCommittedTurnId?: string;
  /** Persona that was active when lastUserInputForCommit entered the RP hooks. */
  lastTurnPersona?: {
    storyKey: string;
    userName: string;
    userPersona: string;
    startedAt: number;
  };
  /** Older sessions store true for the built-in or custom summary instruction. */
  memoryContractInjected?: boolean | 'preset';
  /**
   * Stream-scoped MVU signature (`${cardId}#${slotId}|${computeMvuBlockSignature}`) of the blocks
   * applied by the latest `story_commit_turn`. Scoping by card+slot prevents a byte-identical
   * `<update>` payload from another card or another playthrough being mistaken for "already applied".
   * PreInvocation uses it to avoid re-applying non-idempotent ops (`_.add` / `_.insert`) twice.
   */
  lastCommittedMvuSignature?: string;
  /** Stream-scoped signature of MVU blocks the PreInvocation fallback already applied. */
  lastFallbackMvuSignature?: string;
  /** Marks a subagent session unlocked by SessionStart as story-writer so PreInvocation never injects director prompts into it */
  isWriterSubagent?: boolean;
  /** Director Mode per-turn handshake state stored on the shared 'default' session to prevent duplicate dispatch on subagent wakeup */
  directorTurnState?: 'idle' | 'dispatched' | 'committed';
  /** Timestamp when story_commit_turn finished the latest director turn (used to suppress post-commit kill-tool PreInvocation echoes) */
  directorCommittedAt?: number;
  /** Unique USER_INPUT step stamp from transcript.jsonl (`step_index|created_at`) for exact per-turn PreInvocation deduplication */
  lastDispatchedUserStep?: string;
  /** The RP window expects one verified receipt, scoped to its last dispatched input. */
  mcpOnceTurnId?: string;
  /** One dispatch on the current mcpOnceTurnId, optionally replacing a spent writer. */
  pendingWriterWait?: { storyKey: string; recipient?: string; retire?: string };
  /** USER_INPUT step stamp of the latest `/rp` bind so follow-up tool invocations in the same `/rp` turn never rotate activeRpRelayToken */
  lastRpBindStepStamp?: string;
  /** Timestamp (`stagedSidePaneInputAt`) of the side-pane staged input already dispatched by PreInvocation */
  lastDispatchedStagedAt?: number;
  /** Per-conversation RP activation flag set by `/rp` and cleared by `/rp off`, keeping normal AGY chats 100% isolated */
  rpModeActive?: boolean;
  /** Most recently `/rp`-bound Antigravity conversationId so external IM Sidecar can invoke `agentapi send-message` */
  activeRpConversationId?: string;
  /** Active RP relay lease token issued by `/rp` so only the RP window's side-pane can relay Companion/IM inputs */
  activeRpRelayToken?: string;
  /** Short-lived one-time claim consumed by the `story_open_panel` call immediately following `/rp` */
  pendingRpRelayClaim?: { token: string; expiresAt: number };
  /** Desktop side-pane instance id verified by PreInvocation or token handshake for the active `/rp` window */
  verifiedRelayPaneId?: string;
  /** Bounded list of desktop pane ids observed triggering side-pane turns in unbound (non-`/rp`) windows */
  rejectedRelayPaneIds?: string[];
  /** Latest Companion send rejected by an unbound window hook so Companion Web can unblock the mobile UI */
  lastRejectedCompanionSend?: { id: string; error: string; at: number };
  /** Origin of the currently staged/dispatched turn ('im' | 'ui' | 'chat') */
  lastTurnSource?: 'im' | 'ui' | 'chat';
  /** IM target that triggered the current/pending turn (for reply-to-origin routing & onlyReplyToImTurns) */
  lastTurnImTarget?: ImTargetRef;
  /** Marks a subagent session unlocked by SessionStart as story-analyzer so PreInvocation never injects director prompts into it */
  isAnalyzerSubagent?: boolean;
  /** Queued background periodic-analyzer jobs staged for story-analyzer subagent execution (5-min TTL) */
  pendingAnalyzerQueue?: PendingAnalyzerTaskJob[];
  /** Currently popped job being executed by an active story-analyzer subagent */
  activeAnalyzerJob?: PendingAnalyzerTaskJob;
  /** Parts of the active job's task prompt when it exceeds one tool result (served one at a time via jobPart). */
  activeAnalyzerJobParts?: string[];
  /** Background jobs dispatched through the queue since the current turn's post-commit phase began (code-enforced cap) */
  analyzerDispatchCount?: number;
  /** Pre-generation QRF plot plan staged for the upcoming story-writer SessionStart */
  pendingPlotPlan?: PendingPlotPlan;
  /** Reusable story-writer subagent: it survives turns and is retired by the lease policy. */
  writerLease?: AgentLease;
  /** Reusable story-plot-planner subagent: it survives turns and is retired by the lease policy. */
  plannerLease?: AgentLease;
  /** Turn id whose per-turn delta a reused writer has already pulled. */
  lastDeltaPullTurnId?: string;
}

export type PeriodicAnalyzerExecutor = 'subagent' | 'external_api';
export type PeriodicAnalyzerSubagentModel = 'flash' | 'flash_lite' | 'pro' | 'inherit';

export interface PeriodicAnalyzerExternalApiConfig {
  /** OpenAI-compatible base URL (e.g. https://api.deepseek.com or http://127.0.0.1:11434/v1) */
  url: string;
  /** Exact model ID for external auxiliary API */
  model: string;
  /** Optional DeepSeek / provider thinking toggle */
  thinkingEnabled?: boolean;
  /** Optional sampling overrides (only sent when explicitly configured) */
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high' | '';
}

export type PeriodicAnalyzerSummarySource = 'auto' | 'off' | 'memory_summary' | 'table_db';

export interface PeriodicAnalyzerConfig {
  /** Master enable switch for card-embedded periodic analyzer configs (e.g. RUBY v3) */
  enabled: boolean;
  /** Execution backend: AGY disposable subagent (zero extra API key) or external OpenAI-compatible API */
  executor: PeriodicAnalyzerExecutor;
  /** Model tier passed to invoke_subagent when executor === 'subagent' (default 'flash') */
  subagentModel: PeriodicAnalyzerSubagentModel;
  /** External OpenAI-compatible auxiliary model endpoint settings (API key stored separately in analyzer-secrets.json) */
  externalApi: PeriodicAnalyzerExternalApiConfig;
  /** Apply clean-room mechanical anti-cliche filter to analyzer outputs only (default true) */
  enableSanitizer: boolean;
  /** Honor card-embedded framing/format instructions (`jailbreak.items`) when enabled on task (default true) */
  respectCardFraming: boolean;
  /** Replace older story turns with TavernInAGY memorySummary when available (default false) */
  useMemorySummary: boolean;
  /** Unified summary data source ('auto' | 'off' | 'memory_summary' | 'table_db') */
  summarySource?: PeriodicAnalyzerSummarySource;
  /** Disable the 200,000-character incremental body cap (default false) */
  unlimitedInputChars: boolean;
  /** Per-card selected analyzer preset override (`cardId -> presetId`) */
  activePresetByCard?: Record<string, string>;
}

export interface PeriodicAnalyzerSecrets {
  externalApiKey?: string;
}

export type BackgroundAnalyzerJobKind = 'ruby_archive' | 'table_db' | 'plot_plan';

/** The goal ledger the story director (阶段目标生成器) maintains for a playthrough. */
export interface DirectorGoalSet {
  long: string;
  mid: string;
  short: string;
  next: string;
}

/**
 * Per-playthrough scheduling + goal state of the story director. Floors are committed-turn counts
 * (the story log length); the director runs only when `floors >= nextDirectorFloor`.
 */
export interface StoryDirectorState {
  /** Floor count when the director was first armed. */
  anchor: number;
  /** Absolute floor count at which the director should run next. */
  nextDirectorFloor: number;
  /** Floor count of the last director run (-1 = never ran). */
  lastDirectorFloor: number;
  goals?: DirectorGoalSet;
  /** Floor at which the current short-term goal was last set / rewritten (stall clock start). */
  goalSetFloor?: number;
  /** Directive the writer follows (most recent director run). */
  directive?: string;
  directiveFloor?: number;
  /** Writer receipts since the last director run: what the writer reports it advanced. */
  receipts?: Array<{ floor: number; note: string }>;
  history: Array<{ floor: number; ok: boolean; reason?: string; nextRefresh?: number; warnings?: string[] }>;
  updatedAt: string;
}

export interface PendingAnalyzerTaskJob {
  jobId: string;
  /** Unified background job kind (defaults to 'ruby_archive' for backward compatibility) */
  kind?: BackgroundAnalyzerJobKind;
  storyKey: string;
  cardId: string;
  presetId: string;
  taskKey: string;
  displayName: string;
  source: 'auto' | 'manual';
  endOrdinal: number;
  createdAt: number;
  /** TableDB batch payload when kind === 'table_db' */
  tableGroup?: {
    groupId: number;
    sheetKeys: string[];
    sheetNames: string[];
    startOrdinal: number;
    endOrdinal: number;
    batchSize: number;
    contextDepth: number;
  };
  /** QRF plot-planner payload when kind === 'plot_plan' */
  plotRequest?: {
    userInput: string;
    inputHash: string;
  };
  /**
   * World-book index ids exactly as shown to the plot planner when its prompt was built. Ids are
   * positional, so resolving the planner's answer against this snapshot keeps a world-book edit
   * made while the planner ran from pointing an id at a different entry.
   */
  loreSnapshot?: Array<{ id: string; bookId: string; uid: string; comment: string }>;
  /** Floor count (committed turns) at which this director run was scheduled. */
  runFloor?: number;
  /** Retries of a director task whose output could not be parsed. */
  directorAttempts?: number;
  /**
   * State of the (incremental) task prompt built for this job: applied to the planner lease when
   * the plan is committed, so the next task only carries what changed since.
   */
  plannerContext?: {
    digests: Record<string, string>;
    seenEntries: string[];
    lastTurnIndex: number;
  };
}

export type ImProvider = 'telegram' | 'feishu' | 'discord' | 'matrix';
export type ImInboundMode = 'auto' | 'sidecar' | 'relay' | 'outbound_only';
export type ImOutputContentMode = 'clean' | 'raw' | 'summary';
export type ImStatsDetailLevel = 'mvu' | 'basic';

export interface ImOutputFormatConfig {
  /** 'clean' = stripped prose, 'raw' = full original output with all tags/thinking, 'summary' = memorySummary only */
  mode: ImOutputContentMode;
  /** In clean mode, extract and prepend <think>/<thinking>/<thought> blocks */
  includeThinking: boolean;
  /** Prepend header line (e.g. "✦ 角色名 · 第 #N 楼") */
  includeHeader: boolean;
  /** Append live state snapshot / MVU status bar */
  includeStats: boolean;
  /** 'mvu' = render structured MVU statData status bar when present (default); 'basic' = 5-field live state summary only */
  statsDetail?: ImStatsDetailLevel;
  /** Append structured turn options if present */
  includeOptions: boolean;
  /** Append memorySummary footer when available (outside summary-only mode) */
  includeSummary: boolean;
  /** Strip <style>/<script>/HTML widget blocks & <details> wrappers in clean mode */
  stripHtmlWidgets: boolean;
  /** Strip unknown leftover custom XML tags in clean mode */
  stripCustomTags: boolean;
  /** Maximum characters per IM message chunk before auto-splitting (500 - 4096) */
  maxChunkChars: number;
}

export interface ImTelegramConfig {
  /** Base URL for Telegram Bot API (default https://api.telegram.org; supports reverse proxy) */
  apiBaseUrl: string;
  /** Default chat_id for outbound pushes when turn was not triggered by IM */
  defaultChatId: string;
  /** Whitelist of Telegram chat_ids allowed to trigger inbound turns (empty = allow defaultChatId only) */
  allowedChatIds: string[];
  /** Long-polling timeout in seconds (5 - 50, default 25) */
  pollTimeoutSec?: number;
}

export interface ImFeishuConfig {
  /** 'feishu' (open.feishu.cn) or 'lark' (open.larksuite.com) */
  domain: 'feishu' | 'lark';
  /** Feishu self-built app App ID */
  appId: string;
  /** Default chat_id (oc_xxx) or open_id (ou_xxx) for outbound pushes */
  defaultChatId: string;
  /** receive_id_type for defaultChatId ('chat_id' | 'open_id', default 'chat_id') */
  defaultReceiveIdType?: 'chat_id' | 'open_id';
  /** Whitelist of Feishu chat_ids/open_ids allowed to trigger inbound turns */
  allowedChatIds: string[];
}

export type ImDiscordDisplayStyle = 'prose' | 'embed' | 'plain';

export interface ImDiscordConfig {
  /** Base REST API URL (default https://discord.com/api/v10; supports reverse proxy) */
  apiBaseUrl: string;
  /** Optional custom Gateway WSS URL (leave empty to auto-discover via /gateway/bot) */
  gatewayUrl?: string;
  /** Default Discord channel_id (DM channel or private guild channel) for outbound pushes */
  defaultChannelId: string;
  /** Whitelist of channel_ids allowed to trigger inbound turns */
  allowedChannelIds: string[];
  /** Optional whitelist of Discord user_ids allowed to trigger inbound turns */
  allowedUserIds: string[];
  /** Visual style: 'prose' = full-width large-font Markdown + buttons (default), 'embed' = narrow Embed card, 'plain' = minimal plain text */
  displayStyle?: ImDiscordDisplayStyle;
  /** Legacy alias kept for backward compatibility (mapped to displayStyle) */
  useEmbeds?: boolean;
  /** Format standalone dialogue lines (「...」/“...”) as Discord quote blocks (default true) */
  quoteDialogue?: boolean;
  /** Wrap thinking blocks in Discord native ||spoiler|| tags when includeThinking is enabled (default true) */
  spoilerThinking?: boolean;
  /** Attach active card avatar as Embed thumbnail via multipart upload (default true, embed style only) */
  attachAvatar?: boolean;
  /** Attach interactive Action Row buttons (options / MVU / thinking / rollback) (default true) */
  enableButtons?: boolean;
  /** Show ⏳/✅ reactions and typing indicator while generating (default true) */
  enableTypingFeedback?: boolean;
  /** Embed sidebar accent color integer (default warm amber 0xC9A26B) */
  embedColor?: number;
}

export interface ImMatrixConfig {
  /** Matrix Homeserver URL (e.g. https://matrix.org, https://matrix.example.com, or http://127.0.0.1:8008) */
  homeserverUrl: string;
  /** Optional bot Matrix user ID (@bot:example.com); auto-resolved via /whoami if omitted */
  botUserId?: string;
  /** Default Matrix room_id (!xxx:example.com) for outbound pushes */
  defaultRoomId: string;
  /** Whitelist of room_ids allowed to trigger inbound turns */
  allowedRoomIds: string[];
  /** Optional whitelist of Matrix sender user_ids (@user:example.com) */
  allowedSenderIds: string[];
  /** /sync long-polling timeout in ms (5000 - 50000, default 25000) */
  syncTimeoutMs?: number;
}

export interface ImBridgeConfig {
  enabled: boolean;
  provider: ImProvider;
  inboundMode: ImInboundMode;
  inboundEnabled: boolean;
  outboundEnabled: boolean;
  /** When true, only reply to turns triggered from IM; when false, push every committed turn */
  onlyReplyToImTurns: boolean;
  /**
   * Send short, self-updating progress lines to the IM channel while a turn is being generated
   * (e.g. 规划已完成 / 后台整理中 → 已完成). Default true; Discord / Telegram update one message
   * in place and remove it when the reply lands, other channels only get finished milestones.
   */
  processOutput?: boolean;
  outputFormat: ImOutputFormatConfig;
  telegram: ImTelegramConfig;
  feishu: ImFeishuConfig;
  discord: ImDiscordConfig;
  matrix: ImMatrixConfig;
}

export interface ImBridgeSecrets {
  telegramBotToken?: string;
  feishuAppSecret?: string;
  discordBotToken?: string;
  matrixAccessToken?: string;
}

export interface ImTargetRef {
  provider: ImProvider;
  chatId: string;
  receiveIdType?: 'chat_id' | 'open_id';
  replyToMessageId?: string;
}

export interface ImQueuedInboundMessage {
  id: string;
  provider: ImProvider;
  chatId: string;
  receiveIdType?: 'chat_id' | 'open_id';
  senderId?: string;
  senderName?: string;
  messageId: string;
  text: string;
  receivedAt: number;
}

export interface ImProcessProgressState {
  provider: ImProvider;
  chatId: string;
  receiveIdType?: 'chat_id' | 'open_id';
  /** Provider message id when the channel supports in-place edit / delete (Discord / Telegram) */
  messageId?: string;
  editable: boolean;
  stage: 'started' | 'planning' | 'background' | 'background_done';
  text: string;
  /** Latest director progress note mirrored from the main conversation transcript (when one was used) */
  noteText?: string;
  /** Committed floor this progress line belongs to (when known) */
  floor?: number;
  /** Post-commit background work counted for the final 完成 line */
  background?: { tableDb: number; ruby: number };
  updatedAt: number;
}

export interface ImBridgeRuntimeState {
  sidecarHeartbeatAt?: number;
  sidecarPid?: number;
  relayHeartbeatAt?: number;
  activeInboundOwner?: 'sidecar' | 'relay' | 'none';
  connectionState?: 'idle' | 'connecting' | 'connected' | 'error';
  connectionError?: string;
  telegramLastUpdateId?: number;
  matrixNextBatch?: string;
  processedMessageIds?: string[];
  pendingQueue?: ImQueuedInboundMessage[];
  lastInboundAt?: number;
  lastInboundPreview?: string;
  lastOutboundAt?: number;
  lastOutboundStatus?: 'ok' | 'error' | 'skipped';
  lastOutboundDetail?: string;
  lastOutboundTurnId?: string;
  lastOutboundChunks?: number;
  /** In-flight IM process output line (see im-progress.ts) */
  progress?: ImProcessProgressState;
  /** Timestamp of a background_done signal that arrived before the reply's settle() ran (consumed by settle) */
  progressBackgroundDoneAt?: number;
}

export interface SessionSnapshot {
  id: string;
  title: string;
  cardId: string | null;
  presetId: string | null;
  state: LiveCharacterState;
  variables: Record<string, string>;
  recentMessages: string[];
  createdAt: string;
}

export interface ChatSlotSummary {
  customName?: string;
  revision?: string;
  slotId: string;
  storyKey: string;
  label: string;
  turnCount: number;
  updatedAt: string;
}

export interface UserPersona {
  id: string;
  name: string;
  description: string;
}

export interface UserPersonaLibrary {
  activeId: string;
  profiles: UserPersona[];
  /** Optional map of cardId -> personaId for automatic persona switching when changing cards. */
  cardBindings?: Record<string, string>;
}

export type UserPersonaChange =
  | { type: 'create'; name: string; description: string }
  | { type: 'edit'; id: string; name: string; description: string }
  | { type: 'activate' | 'delete'; id: string }
  | { type: 'bind'; id: string; cardId: string }
  | { type: 'unbind'; cardId: string };

export const READING_WIDTH_PERCENTAGES = ['60%', '70%', '80%', '90%', '100%'] as const;

export interface TavernConfig {
  enabled: boolean;
  allowExternalApiProxy?: boolean;
  /** Allows TavernHelper scripts and managed ST extensions to mount host DOM widgets/popups/extensions menu (default true) */
  allowHostDomHelperMount?: boolean;
  userName: string;
  userPersona: string;
  userPersonas?: UserPersonaLibrary;
  legacyUserName?: string;
  activeCardId: string | null;
  activePresetId: string | null;
  activeLorebookIds: string[];
  cooldownTurns: number;
  stateRefreshInterval: number;
  postHistoryRefreshInterval: number;
  enablePostHistoryInjection: boolean;
  /** When true, every side-pane send spawns a fresh background conversation with full re-assembled context */
  statelessPerTurn?: boolean;
  /** When true, main window PreInvocation skips heavy injection and relays user input to a disposable writer subagent */
  directorMode?: boolean;
  /** Which subagent type Director Mode dispatches per turn: pure `story-writer` (default), enhanced `story-writer-enhanced`, or built-in `self` */
  directorSubagentType?: DirectorSubagentType;
  /** Plain text by default. MCP can use the writer's own confirmation or a verified local receipt. */
  writerCommitMode?: WriterCommitMode;
  /** Tier or picker display name requested on writer dispatch. The host decides availability. */
  writerModel?: DirectorWriterModel;
  /** Turns one story-writer subagent may serve before it is retired and respawned (default 8, 0 = unlimited) */
  writerLeaseMaxTurns?: number;
  /** Context size (tokens) one story-writer subagent may reach before it is retired and respawned (default 100000, 0 = unlimited) */
  writerLeaseMaxContextTokens?: number;
  /** Turns one story-plot-planner subagent may serve before it is retired and respawned (default 8, 0 = unlimited) */
  plannerLeaseMaxTurns?: number;
  /** Context size (tokens) one story-plot-planner subagent may reach before it is retired and respawned (default 100000, 0 = unlimited) */
  plannerLeaseMaxContextTokens?: number;
  /** Whether the user has acknowledged the one-time risk notice for the enhanced subagent suite */
  enhancedSubagentAcknowledged?: boolean;
  /** UI visual scale percentage (80 - 130, default 100) */
  uiScale?: number;
  uiTheme?: 'classic' | 'day' | 'agy';
  /** Narrative prose font size in px (12 - 22, default 14) */
  proseFontSize?: number;
  /** Narrative prose line height (1.4 - 2.2, default 1.7) */
  proseLineHeight?: number;
  /** Panel width percentage. Older profiles store a pixel limit, with 0 for full width. */
  maxReadingWidth?: number | typeof READING_WIDTH_PERCENTAGES[number];
  /** Align newly generated replies with the top of the reading pane. */
  scrollToReplyStart?: boolean;
  /** Missing uses the legacy Webview setting. An explicit empty string disables it on all Windows panels. */
  panelFullscreenShortcut?: string;
  /** Persistent toggle for ST display regex beautification */
  enableRegexBeautify?: boolean;
  /** Fallback handling ONLY for leftover custom XML tags not consumed by any preset/card regex */
  unknownTagMode?: 'fold' | 'keep' | 'hide';
  /** SillyTavern-style Author's Note injected near the end of story history */
  authorsNote?: string;
  authorsNoteEnabled?: boolean;
  /** Per-card active multi-playthrough chat slot id (`cardId -> slotId`, default `'default'`) */
  activeChatSlots?: Record<string, string>;
  /** 用户自定义的显示名，按 storyKey 保存，不改变存档文件名。 */
  chatSlotNames?: Record<string, string>;
  /** Selected opening greeting index per storyKey (0 = firstMessage, 1..N = alternateGreetings) */
  activeGreetingIndices?: Record<string, number>;
  /** Number of recent floors (user + assistant messages) shown by default before clicking "load earlier" (default 10 = 5 turns) */
  visibleFloorLimit?: number;
  /** Memory & sliding-window summary plugin configuration */
  memoryPlugin?: MemoryPluginConfig;
  /** Pre-prompt sensitive-word to Taiwan Bopomofo (注音符号) filter configuration */
  sensitiveWordFilter?: SensitiveWordFilterConfig;
  /** Optional random prefix calibration corpus injection configuration */
  promptPadding?: PromptPaddingConfig;
  /** External IM two-way bridge configuration (non-secret settings; secrets live in im-secrets.json) */
  imBridge?: ImBridgeConfig;
  /** Optional local Companion Web (PWA) server for phone/tablet access on LAN or private VPN */
  companionWeb?: CompanionWebConfig;
  /** Periodic character/worldbook background analyzer configuration (compatible with card-embedded RUBY configs) */
  periodicAnalyzer?: PeriodicAnalyzerConfig;
  /** Structured multi-sheet memory database (clean-room shujuku compatible) */
  tableDatabase?: TableDatabaseConfig;
  /** Release channel used by in-plugin update checks (default 'stable') */
  updateChannel?: 'stable' | 'beta';
  /** Whether the plugin checks GitHub Releases for updates in the background (default true) */
  autoCheckUpdates?: boolean;
  /** Pre-generation QRF plot planner configuration (requires directorMode) */
  plotPlanner?: PlotPlannerConfig;
  /** Native Veridis-Rewrite programmatic vocabulary purification configuration */
  rewriteEngine?: RewriteEngineSettings;
  /** Per-story chat-bound worldbook ID (`storyKey -> lorebookId`) for getChatWorldbookName / rebindChatWorldbook */
  chatLorebookIdsByStoryKey?: Record<string, string>;
  /** Persisted SillyTavern-compatible world info settings for getLorebookSettings / setLorebookSettings */
  lorebookSettings?: Record<string, unknown>;
  /** Enabled toggle map for managed native SillyTavern third-party extensions (e.g. st-yuzi-phone) */
  managedExtensions?: Record<string, { enabled: boolean }>;
}

export interface RewriteEngineSettings {
  enabled: boolean;
  activePreset?: string;
  applyOnCommit?: boolean;
  applyOnDisplay?: boolean;
  skipUserMessages?: boolean;
}

export type ManagedExtensionSourceType = 'git' | 'zip-url' | 'js-url' | 'local';

export interface ManagedExtensionSourceMeta {
  sourceType: ManagedExtensionSourceType;
  repoUrl?: string;
  downloadUrl?: string;
  branch?: string;
  commitSha?: string;
  etag?: string;
  installedAt: string;
  updatedAt: string;
}

// 与 /version、脚本代理使用同一兼容基线。上游源码审计的版本不等于已实现的 API 版本。
export const ST_COMPAT_VERSION = '1.13.5';

export interface ManagedExtensionInfo {
  id: string;
  displayName: string;
  version: string;
  author?: string;
  description?: string;
  homePage?: string;
  jsFile: string;
  cssFile?: string;
  loadingOrder?: number;
  dependencies?: string[];
  requires?: string[];
  minimumClientVersion?: string;
  generateInterceptor?: string;
  hooks?: Partial<Record<'activate' | 'enable' | 'disable' | 'delete' | 'clean' | 'update' | 'install', string>>;
  enabled: boolean;
  sizeBytes: number;
  moduleCount?: number;
  sourceType?: ManagedExtensionSourceType;
  repoUrl?: string;
  downloadUrl?: string;
  branch?: string;
  commitSha?: string;
  installedAt?: string;
  updatedAt?: string;
}

export interface ManagedExtensionUpdateCheck {
  id: string;
  checkable: boolean;
  hasUpdate: boolean;
  currentVersion: string;
  remoteVersion?: string;
  currentCommitSha?: string;
  remoteCommitSha?: string;
  repoUrl?: string;
  branch?: string;
  error?: string;
}

export type CompanionBindMode = 'lan' | 'loopback';

export type CompanionTunnelState = 'off' | 'downloading' | 'starting' | 'running' | 'error';

export interface CompanionWebConfig {
  enabled: boolean;
  bindMode: CompanionBindMode;
  port: number;
  /** Optional Cloudflare Quick Tunnel (cloudflared) for zero-firewall HTTPS access */
  publicTunnel?: boolean;
}

export interface CompanionWebStatusSummary {
  enabled: boolean;
  running: boolean;
  bindMode: CompanionBindMode;
  host: string;
  port: number;
  lanUrls: string[];
  localUrl: string;
  pairUrl: string | null;
  pairCode: string | null;
  qrSvg: string | null;
  connectedClients: number;
  desktopRelayOnline: boolean;
  publicTunnelEnabled: boolean;
  tunnelState: CompanionTunnelState;
  tunnelUrl: string | null;
  tunnelBinaryReady: boolean;
  tunnelError?: string;
  lastError?: string;
}

export const DEFAULT_COMPANION_WEB_PORT = 18765;

export function createDefaultCompanionWebConfig(): CompanionWebConfig {
  return {
    enabled: false,
    bindMode: 'lan',
    port: DEFAULT_COMPANION_WEB_PORT,
    publicTunnel: false,
  };
}

export function resolveCompanionWebConfig(partial?: Partial<CompanionWebConfig>): CompanionWebConfig {
  const def = createDefaultCompanionWebConfig();
  if (!partial) return def;
  const rawPort = partial.port;
  const port =
    typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
      ? rawPort
      : def.port;
  const bindMode: CompanionBindMode = partial.bindMode === 'loopback' ? 'loopback' : 'lan';
  return {
    enabled: Boolean(partial.enabled),
    bindMode,
    port,
    publicTunnel: Boolean(partial.publicTunnel),
  };
}

export function createDefaultImOutputFormat(): ImOutputFormatConfig {
  return {
    mode: 'clean',
    includeThinking: false,
    includeHeader: true,
    includeStats: false,
    statsDetail: 'mvu',
    includeOptions: true,
    includeSummary: false,
    stripHtmlWidgets: true,
    stripCustomTags: true,
    maxChunkChars: 3800,
  };
}

export function createDefaultImBridgeConfig(): ImBridgeConfig {
  return {
    enabled: false,
    provider: 'telegram',
    inboundMode: 'auto',
    inboundEnabled: true,
    outboundEnabled: true,
    onlyReplyToImTurns: false,
    processOutput: true,
    outputFormat: createDefaultImOutputFormat(),
    telegram: {
      apiBaseUrl: 'https://api.telegram.org',
      defaultChatId: '',
      allowedChatIds: [],
      pollTimeoutSec: 25,
    },
    feishu: {
      domain: 'feishu',
      appId: '',
      defaultChatId: '',
      defaultReceiveIdType: 'chat_id',
      allowedChatIds: [],
    },
    discord: {
      apiBaseUrl: 'https://discord.com/api/v10',
      gatewayUrl: '',
      defaultChannelId: '',
      allowedChannelIds: [],
      allowedUserIds: [],
      displayStyle: 'prose',
      useEmbeds: false,
      quoteDialogue: true,
      spoilerThinking: true,
      attachAvatar: true,
      enableButtons: true,
      enableTypingFeedback: true,
      embedColor: 0xc9a26b,
    },
    matrix: {
      homeserverUrl: 'https://matrix.org',
      botUserId: '',
      defaultRoomId: '',
      allowedRoomIds: [],
      allowedSenderIds: [],
      syncTimeoutMs: 25_000,
    },
  };
}

export function resolveImBridgeConfig(partial?: Partial<ImBridgeConfig>): ImBridgeConfig {
  const def = createDefaultImBridgeConfig();
  if (!partial) return def;
  const rawMaxChunk = partial.outputFormat?.maxChunkChars;
  const maxChunkChars =
    typeof rawMaxChunk === 'number' && Number.isFinite(rawMaxChunk)
      ? Math.max(500, Math.min(4096, Math.round(rawMaxChunk)))
      : def.outputFormat.maxChunkChars;
  const rawPollTimeout = partial.telegram?.pollTimeoutSec;
  const pollTimeoutSec =
    typeof rawPollTimeout === 'number' && Number.isFinite(rawPollTimeout)
      ? Math.max(5, Math.min(50, Math.round(rawPollTimeout)))
      : def.telegram.pollTimeoutSec;
  const rawSyncTimeout = partial.matrix?.syncTimeoutMs;
  const syncTimeoutMs =
    typeof rawSyncTimeout === 'number' && Number.isFinite(rawSyncTimeout)
      ? Math.max(5_000, Math.min(50_000, Math.round(rawSyncTimeout)))
      : def.matrix.syncTimeoutMs;
  const provider: ImProvider =
    partial.provider === 'feishu' ||
    partial.provider === 'discord' ||
    partial.provider === 'matrix'
      ? partial.provider
      : 'telegram';
  return {
    enabled: Boolean(partial.enabled),
    provider,
    inboundMode:
      partial.inboundMode === 'sidecar' ||
      partial.inboundMode === 'relay' ||
      partial.inboundMode === 'outbound_only'
        ? partial.inboundMode
        : 'auto',
    inboundEnabled: partial.inboundEnabled ?? def.inboundEnabled,
    outboundEnabled: partial.outboundEnabled ?? def.outboundEnabled,
    onlyReplyToImTurns: Boolean(partial.onlyReplyToImTurns),
    processOutput: partial.processOutput ?? def.processOutput,
    outputFormat: {
      mode:
        partial.outputFormat?.mode === 'raw' || partial.outputFormat?.mode === 'summary'
          ? partial.outputFormat.mode
          : 'clean',
      includeThinking: Boolean(partial.outputFormat?.includeThinking),
      includeHeader: partial.outputFormat?.includeHeader ?? def.outputFormat.includeHeader,
      includeStats: Boolean(partial.outputFormat?.includeStats),
      statsDetail: partial.outputFormat?.statsDetail === 'basic' ? 'basic' : 'mvu',
      includeOptions: partial.outputFormat?.includeOptions ?? def.outputFormat.includeOptions,
      includeSummary: Boolean(partial.outputFormat?.includeSummary),
      stripHtmlWidgets: partial.outputFormat?.stripHtmlWidgets ?? def.outputFormat.stripHtmlWidgets,
      stripCustomTags: partial.outputFormat?.stripCustomTags ?? def.outputFormat.stripCustomTags,
      maxChunkChars,
    },
    telegram: {
      apiBaseUrl: (partial.telegram?.apiBaseUrl || def.telegram.apiBaseUrl).trim().replace(/\/+$/, ''),
      defaultChatId: (partial.telegram?.defaultChatId ?? '').trim(),
      allowedChatIds: Array.isArray(partial.telegram?.allowedChatIds)
        ? partial.telegram.allowedChatIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      pollTimeoutSec,
    },
    feishu: {
      domain: partial.feishu?.domain === 'lark' ? 'lark' : 'feishu',
      appId: (partial.feishu?.appId ?? '').trim(),
      defaultChatId: (partial.feishu?.defaultChatId ?? '').trim(),
      defaultReceiveIdType: partial.feishu?.defaultReceiveIdType === 'open_id' ? 'open_id' : 'chat_id',
      allowedChatIds: Array.isArray(partial.feishu?.allowedChatIds)
        ? partial.feishu.allowedChatIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
    },
    discord: (() => {
      const explicitStyle = partial.discord?.displayStyle;
      const displayStyle: ImDiscordDisplayStyle =
        explicitStyle === 'prose' || explicitStyle === 'embed' || explicitStyle === 'plain'
          ? explicitStyle
          : partial.discord?.useEmbeds === true
            ? 'embed'
            : partial.discord?.useEmbeds === false
              ? 'plain'
              : def.discord.displayStyle!;
      return {
        apiBaseUrl: (partial.discord?.apiBaseUrl || def.discord.apiBaseUrl).trim().replace(/\/+$/, ''),
        gatewayUrl: (partial.discord?.gatewayUrl ?? '').trim(),
        defaultChannelId: (partial.discord?.defaultChannelId ?? '').trim(),
        allowedChannelIds: Array.isArray(partial.discord?.allowedChannelIds)
          ? partial.discord.allowedChannelIds.map((id) => String(id).trim()).filter(Boolean)
          : [],
        allowedUserIds: Array.isArray(partial.discord?.allowedUserIds)
          ? partial.discord.allowedUserIds.map((id) => String(id).trim()).filter(Boolean)
          : [],
        displayStyle,
        useEmbeds: displayStyle === 'embed',
        quoteDialogue: partial.discord?.quoteDialogue ?? def.discord.quoteDialogue,
        spoilerThinking: partial.discord?.spoilerThinking ?? def.discord.spoilerThinking,
        attachAvatar: partial.discord?.attachAvatar ?? def.discord.attachAvatar,
        enableButtons: partial.discord?.enableButtons ?? def.discord.enableButtons,
        enableTypingFeedback: partial.discord?.enableTypingFeedback ?? def.discord.enableTypingFeedback,
        embedColor:
          typeof partial.discord?.embedColor === 'number' && Number.isFinite(partial.discord.embedColor)
            ? Math.max(0, Math.min(0xffffff, Math.round(partial.discord.embedColor)))
            : def.discord.embedColor,
      };
    })(),
    matrix: {
      homeserverUrl: (partial.matrix?.homeserverUrl || def.matrix.homeserverUrl).trim().replace(/\/+$/, ''),
      botUserId: (partial.matrix?.botUserId ?? '').trim(),
      defaultRoomId: (partial.matrix?.defaultRoomId ?? '').trim(),
      allowedRoomIds: Array.isArray(partial.matrix?.allowedRoomIds)
        ? partial.matrix.allowedRoomIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      allowedSenderIds: Array.isArray(partial.matrix?.allowedSenderIds)
        ? partial.matrix.allowedSenderIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      syncTimeoutMs,
    },
  };
}

export function createDefaultPeriodicAnalyzerConfig(): PeriodicAnalyzerConfig {
  return {
    enabled: false,
    executor: 'subagent',
    subagentModel: 'flash',
    externalApi: {
      url: '',
      model: '',
      thinkingEnabled: false,
      reasoningEffort: '',
    },
    enableSanitizer: true,
    respectCardFraming: true,
    useMemorySummary: false,
    summarySource: 'auto',
    unlimitedInputChars: false,
    activePresetByCard: {},
  };
}

export function resolvePeriodicAnalyzerConfig(
  partial?: Partial<PeriodicAnalyzerConfig> | null,
): PeriodicAnalyzerConfig {
  const def = createDefaultPeriodicAnalyzerConfig();
  if (!partial) return def;
  const executor: PeriodicAnalyzerExecutor =
    partial.executor === 'external_api' ? 'external_api' : 'subagent';
  const subagentModel: PeriodicAnalyzerSubagentModel =
    partial.subagentModel === 'flash_lite' ||
    partial.subagentModel === 'pro' ||
    partial.subagentModel === 'inherit'
      ? partial.subagentModel
      : 'flash';
  const ext = partial.externalApi;
  const temp = typeof ext?.temperature === 'number' && Number.isFinite(ext.temperature)
    ? Math.max(0, Math.min(2, ext.temperature))
    : undefined;
  const topP = typeof ext?.topP === 'number' && Number.isFinite(ext.topP) && ext.topP > 0 && ext.topP <= 1
    ? ext.topP
    : undefined;
  const maxTokens = typeof ext?.maxTokens === 'number' && Number.isFinite(ext.maxTokens) && ext.maxTokens >= 1
    ? Math.round(ext.maxTokens)
    : undefined;
  const reasoningEffort =
    ext?.reasoningEffort === 'low' || ext?.reasoningEffort === 'medium' || ext?.reasoningEffort === 'high'
      ? ext.reasoningEffort
      : '';
  return {
    enabled: partial.enabled ?? def.enabled,
    executor,
    subagentModel,
    externalApi: {
      url: String(ext?.url ?? '').trim().replace(/\/+$/, ''),
      model: String(ext?.model ?? '').trim(),
      thinkingEnabled: ext?.thinkingEnabled === true,
      ...(temp !== undefined ? { temperature: temp } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      reasoningEffort,
    },
    enableSanitizer: partial.enableSanitizer ?? def.enableSanitizer,
    respectCardFraming: partial.respectCardFraming ?? def.respectCardFraming,
    useMemorySummary: Boolean(partial.useMemorySummary),
    summarySource:
      partial.summarySource === 'off' ||
      partial.summarySource === 'memory_summary' ||
      partial.summarySource === 'table_db' ||
      partial.summarySource === 'auto'
        ? partial.summarySource
        : partial.useMemorySummary
          ? 'memory_summary'
          : 'auto',
    unlimitedInputChars: Boolean(partial.unlimitedInputChars),
    activePresetByCard:
      partial.activePresetByCard && typeof partial.activePresetByCard === 'object'
        ? { ...partial.activePresetByCard }
        : {},
  };
}

export function createDefaultState(): LiveCharacterState {
  return {
    location: '',
    timeOfDay: '',
    mood: '',
    outfit: '',
    affection: 0,
    inventory: [],
    activeGoals: [],
    customFields: {},
    summary: '',
    updatedAt: new Date().toISOString(),
  };
}

export type DirectorSubagentType = 'story-writer' | 'story-writer-enhanced' | 'self';
export type WriterCommitMode = 'mcp_tool' | 'mcp_once' | 'plain_text_stop_hook';
// Display names are client-dependent. Keep names separate from planner/analyzer tiers.
export type DirectorWriterModel = string;
export const WRITER_TIERS = ['inherit', 'pro', 'flash', 'flash_lite'] as const;
export const WRITER_MODEL_NAMES = ['Carbon', 'Neon', 'Hydrogen', 'Helium'].flatMap(family =>
  (family === 'Carbon' ? ['Low', 'Medium', 'High'] : ['Low', 'Medium', 'High', 'Extra'])
    .map(level => 'Gemini ' + family + ' (' + level + ')'),
);

// This value is quoted in director instructions. Check label syntax here.
// The host's picker determines which names are actually available.
export function isWriterModel(value: unknown): value is DirectorWriterModel {
  return typeof value === 'string' && value.length <= 80 && value.trim() === value &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]*(?: [A-Za-z0-9][A-Za-z0-9._+-]*){0,6}(?: \([A-Za-z0-9][A-Za-z0-9 ._+-]{0,19}\))?$/.test(value);
}
export type DirectorPlannerType = 'story-plot-planner' | 'story-plot-planner-enhanced';

export function resolveDirectorSubagentTypes(
  type?: DirectorSubagentType | string,
): {
  writerType: DirectorSubagentType;
  analyzerType: 'story-analyzer' | 'story-analyzer-enhanced';
  plannerType: DirectorPlannerType;
} {
  // The enhanced suite is all-or-nothing: picking the enhanced writer switches the background
  // analyzer and the pre-generation plot planner to their enhanced definitions as well.
  if (type === 'story-writer-enhanced') {
    return {
      writerType: 'story-writer-enhanced',
      analyzerType: 'story-analyzer-enhanced',
      plannerType: 'story-plot-planner-enhanced',
    };
  }
  if (type === 'self') {
    return { writerType: 'self', analyzerType: 'story-analyzer', plannerType: 'story-plot-planner' };
  }
  return { writerType: 'story-writer', analyzerType: 'story-analyzer', plannerType: 'story-plot-planner' };
}

export function resolveDirectorWriterModel(raw?: string): DirectorWriterModel {
  return isWriterModel(raw) ? raw : 'inherit';
}

export function createDefaultConfig(): TavernConfig {
  return {
    enabled: true,
    allowExternalApiProxy: false,
    allowHostDomHelperMount: true,
    userName: 'User',
    userPersona: '',
    activeCardId: null,
    activePresetId: null,
    activeLorebookIds: [],
    cooldownTurns: 3,
    stateRefreshInterval: 3,
    postHistoryRefreshInterval: 0,
    enablePostHistoryInjection: true,
    statelessPerTurn: false,
    directorMode: true,
    directorSubagentType: 'story-writer',
    writerCommitMode: 'plain_text_stop_hook',
    writerModel: 'inherit',
    writerLeaseMaxTurns: 8,
    writerLeaseMaxContextTokens: 100000,
    plannerLeaseMaxTurns: 8,
    plannerLeaseMaxContextTokens: 100000,
    enhancedSubagentAcknowledged: false,
    uiScale: 100,
    uiTheme: 'classic',
    proseFontSize: 14,
    proseLineHeight: 1.7,
    maxReadingWidth: 0,
    scrollToReplyStart: false,
    enableRegexBeautify: true,
    unknownTagMode: 'fold',
    authorsNote: '',
    authorsNoteEnabled: false,
    activeChatSlots: {},
    updateChannel: 'stable',
    autoCheckUpdates: true,
  };
}
