import { ST_EVENT_TYPES } from '../st-context';
import { extractInitVarFromLorebooks, mergeInitVarDefaults } from '../../core/mvu-engine';

// 这里定义宿主与卡片 iframe 的消息格式及输入转换。新增命令时同时核对宿主回执与 sandbox-shim 内的发送端。

// 只接受固定阶段名，避免卡片把自由文本写入诊断。
const preparationStages = new Set<string>([
  ST_EVENT_TYPES.GENERATION_STARTED, ST_EVENT_TYPES.CHAT_COMPLETION_PROMPT_READY,
  ST_EVENT_TYPES.CHAT_COMPLETION_SETTINGS_READY,
]);
export function isPreparationStage(value: unknown): value is string {
  return typeof value === 'string' && preparationStages.has(value);
}

export interface SandboxWorldbookEntry {
  uid: string | number;
  entryKey?: string;
  name?: string;
  comment?: string;
  enabled?: boolean;
  disable?: boolean;
  content: string;
  keys?: string[];
  secondary_keys?: string[];
  constant?: boolean;
  selective?: boolean;
  selective_logic?: number;
  order?: number;
  displayIndex?: number;
  position?: string;
  depth?: number;
  role?: string;
  case_sensitive?: boolean;
  match_whole_words?: boolean;
  exclude_recursion?: boolean;
  prevent_recursion?: boolean;
  delay_until_recursion?: boolean;
  strategy?: {
    type?: 'constant' | 'selective' | 'vectorized';
    keys?: string[];
    keys_secondary?: { logic?: string; keys?: string[] };
    scan_depth?: number | 'same_as_global';
  };
}

// The iframe passes only the active worldbooks fetched through the existing cache.
// Reuse the core parser for JSONC/YAML, ordering, macros and safe merge semantics.
export function reloadSandboxDefaults(
  books: { name: string; entries: SandboxWorldbookEntry[] }[],
  user: string, char: string, current: Record<string, unknown>,
) {
  const initialized: string[] = [];
  let defaults: Record<string, unknown> = {};
  for (const book of books) {
    const entries = book.entries.map(entry => ({
      comment: entry.comment || entry.name || '',
      keys: entry.keys ?? entry.strategy?.keys ?? [],
      order: entry.order ?? 0,
      content: entry.content,
    }));
    const parsed = extractInitVarFromLorebooks([{ entries }], user, char);
    if (!parsed) continue;
    const data = parsed.stat_data;
    const unwrapped = Object.keys(parsed).length === 1 && data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown> : parsed;
    defaults = mergeInitVarDefaults(defaults, unwrapped);
    initialized.push(book.name);
  }
  return { initialized, stat: mergeInitVarDefaults(defaults, current) };
}

export interface SandboxWorldbookSnapshot {
  id: string;
  name: string;
  isEmbedded?: boolean;
  entries: SandboxWorldbookEntry[];
}

export interface SandboxCharData {
  name: string;
  avatar?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  first_mes?: string;
  tags?: string[];
}

export interface SandboxRegexScript {
  findRegex: string;
  replaceString: string;
  disabled?: boolean;
  placement?: number[];
  trimStrings?: string[];
  markdownOnly?: boolean;
  promptOnly?: boolean;
  minDepth?: number | null;
  maxDepth?: number | null;
}

export interface SandboxScopedVariables {
  chat?: Record<string, unknown>;
  character?: Record<string, unknown>;
  preset?: Record<string, unknown>;
  global?: Record<string, unknown>;
  script?: Record<string, Record<string, unknown>>;
}

export interface StatWriteScope {
  cardId?: string;
  chatSlot?: string;
  turnId?: string | null;
  greetingIndex?: number;
  messageVariables?: boolean;
}
export type SandboxStatUpdate = (statData: Record<string, unknown>, scope?: StatWriteScope) => void;

/** A single cross-frame floor mutation requested by card scripts (setChatMessages & friends). */
export interface SandboxMessageOp {
  kind: 'edit' | 'create' | 'delete';
  message_id?: number;
  message?: string;
  role?: 'user' | 'assistant' | 'system';
  message_ids?: number[];
}
export interface SandboxMessageResult {
  ok: boolean;
  reason?: string;
}
export type SandboxMessageMutator = (ops: SandboxMessageOp[]) => Promise<SandboxMessageResult[]>;

const MAX_SCRIPT_MESSAGE_CHARS = 200_000;

/** Validates postMessage payloads coming from card iframes before they reach the MCP tools. */
export function normalizeSandboxMessageOps(raw: unknown): SandboxMessageOp[] {
  if (!Array.isArray(raw)) return [];
  const out: SandboxMessageOp[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const op = item as Record<string, unknown>;
    if (op.kind === 'edit' && Number.isInteger(op.message_id) && typeof op.message === 'string') {
      out.push({ kind: 'edit', message_id: op.message_id as number, message: op.message.slice(0, MAX_SCRIPT_MESSAGE_CHARS) });
    } else if (op.kind === 'create' && typeof op.message === 'string'
      && (op.role === 'user' || op.role === 'assistant' || op.role === 'system')) {
      out.push({ kind: 'create', role: op.role, message: op.message.slice(0, MAX_SCRIPT_MESSAGE_CHARS) });
    } else if (op.kind === 'delete' && Array.isArray(op.message_ids)) {
      const ids = op.message_ids.filter((value): value is number => Number.isInteger(value)).slice(0, 200);
      if (ids.length > 0) out.push({ kind: 'delete', message_ids: ids });
    }
  }
  return out;
}

export type SandboxHelperControlOp =
  | 'regexGet'
  | 'regexReplace'
  | 'worldbookCreate'
  | 'worldbookDelete'
  | 'worldbookRebind'
  | 'worldbookGlobalRebind'
  | 'worldbookChatGet'
  | 'worldbookChatRebind'
  | 'worldbookChatGetOrCreate'
  | 'lorebookSettingsSet'
  | 'switchCharacter'
  | 'saveChat'
  | 'presetGet'
  | 'presetReplace'
  | 'presetLoad'
  | 'presetDelete'
  | 'presetRename';

export interface SandboxHelperControlRequest {
  op: SandboxHelperControlOp;
  payload: Record<string, unknown>;
}

export interface SandboxHelperControlResponse {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

export type SandboxHelperControlHandler = (
  req: SandboxHelperControlRequest,
) => Promise<SandboxHelperControlResponse>;

export function replyToHelperControl(
  targetWindow: Window | null | undefined,
  msg: Record<string, unknown>,
  handler?: SandboxHelperControlHandler,
): void {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
  const widgetId = typeof msg.widgetId === 'string' ? msg.widgetId : '';
  const op = typeof msg.op === 'string' ? (msg.op as SandboxHelperControlOp) : null;
  const payload =
    msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload)
      ? (msg.payload as Record<string, unknown>)
      : {};
  if (!requestId || !op || !targetWindow) return;

  const send = (res: SandboxHelperControlResponse) => {
    try {
      targetWindow.postMessage(
        {
          widgetId,
          type: 'tavern:helperControlResult',
          requestId,
          ok: res.ok,
          data: res.data,
          error: res.error,
        },
        '*',
      );
    } catch {
      // ignore closed frame
    }
  };

  if (!handler) {
    send({ ok: false, error: `Host does not support helper control op: ${op}` });
    return;
  }

  void handler({ op, payload }).then(send, (err) => {
    send({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
}

export interface SandboxShimOptions {
  widgetId: string;
  cardId?: string;
  charName: string;
  userName: string;
  chatSlot?: string;
  statData: Record<string, unknown>;
  /** Initial non-message scoped variables (chat/script/character/preset/global) synced from parent & backend */
  scopedVariables?: SandboxScopedVariables;
  /** Current floor message_id (e.g. 0 for opening, 1..N for turns) */
  currentMessageId?: number;
  /** Raw narrative of the current floor so preset widgets reading current message get original tags */
  currentNarrative?: string;
  /** All opening greetings ([firstMessage, ...alternateGreetings]) for message #0 swipes */
  greetings?: string[];
  /** Currently active opening greeting index (0-based) */
  activeGreetingIndex?: number;
  storyTurns?: Array<{ turnId?: string; index: number; userMessage?: string; userName?: string; userOnly?: true; narrative: string; statData?: Record<string, unknown> }>;
  customExtensions?: Record<string, unknown>;
  /** Active worldbooks (optional preloaded snapshots for tests/inline widgets) */
  worldbooks?: SandboxWorldbookSnapshot[];
  /** Lightweight list of active worldbook names for on-demand async getWorldbook() */
  worldbookNames?: string[];
  /** Active global external worldbook names for getGlobalWorldbookNames() */
  globalWorldbookNames?: string[];
  /** Active chat-bound worldbook name for getChatWorldbookName() */
  chatWorldbookName?: string | null;
  /** Persisted SillyTavern-compatible lorebook settings for getLorebookSettings() */
  lorebookSettings?: Record<string, unknown>;
  /** Name of the active character's primary (embedded) worldbook, if any */
  charWorldbookName?: string | null;
  /** Active character metadata for getCharData() */
  charData?: SandboxCharData;
  /** Active display regex scripts backing `formatAsTavernRegexedString()` inside the sandbox */
  regexScripts?: SandboxRegexScript[];
  /** Scoped TavernHelper regex caches enabling synchronous `getTavernRegexes()` */
  scopedRegexes?: { global?: unknown[]; preset?: unknown[]; character?: unknown[] };
  /** Available preset names for synchronous `getPresetNames()` */
  presetNames?: string[];
  /** Currently active preset name for synchronous `getLoadedPresetName()` */
  activePresetName?: string | null;
  /** Lightweight mode for per-floor prose beautifiers: omits full storyTurns/greetings serialization */
  liteProseMode?: boolean;
  helperRuntime?: boolean;
  previewSettlement?: boolean;
}

export interface ParsedSlashAction {
  action: 'send' | 'setInput' | 'selectGreeting';
  text: string;
  index?: number;
}

/**
 * Parses SillyTavern / JS-Slash-Runner slash commands triggered by preset/card buttons:
 * - `/send ...` or `/sendas ...` -> `{ action: 'send', text }`
 * - `/setinput ...` -> `{ action: 'setInput', text }`
 */
export function parseSlashCommandAction(rawCmd: string): ParsedSlashAction | null {
  const trimmed = String(rawCmd || '').trim();
  if (!trimmed) return null;

  const parts = trimmed.split(/\|\|/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^\/trigger\b/i.test(part)) continue;
    const swipesGoMatch = part.match(/^\/swipes-go\s+(\d+)$/i);
    if (swipesGoMatch?.[1]) {
      const idx = Math.max(0, Number(swipesGoMatch[1]) - 1);
      return { action: 'selectGreeting', text: '', index: idx };
    }
    const setInputMatch = part.match(/^\/setinput\s+([\s\S]+)$/i);
    if (setInputMatch?.[1]?.trim()) {
      return { action: 'setInput', text: setInputMatch[1].trim() };
    }
    const sendMatch = part.match(/^\/send\s+([\s\S]+)$/i);
    if (sendMatch?.[1]?.trim()) {
      return { action: 'send', text: sendMatch[1].trim() };
    }
    const sendAsMatch = part.match(/^\/sendas\s+(?:name=(?:"[^"]*"|'[^']*'|\S+)\s+)?([\s\S]+)$/i);
    if (sendAsMatch?.[1]?.trim()) {
      return { action: 'send', text: sendAsMatch[1].trim() };
    }
  }

  if (!trimmed.startsWith('/')) {
    return { action: 'send', text: trimmed };
  }
  return null;
}

/** Back-compat helper returning only send text */
export function parseSlashCommandToMessage(rawCmd: string): string | null {
  const parsed = parseSlashCommandAction(rawCmd);
  return parsed?.text ?? null;
}
