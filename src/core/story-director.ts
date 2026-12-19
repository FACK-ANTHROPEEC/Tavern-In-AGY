import { stripThinkingBlocks } from './table-db-engine.js';
import { extractPromotedLoreCodes, extractRecalledChronicleCodes } from './plot-planner.js';
import type { DirectorGoalSet, StoryDirectorState } from './types.js';

/**
 * Story director (阶段目标生成器) core: scheduling, output parsing and the goal ledger.
 *
 * The director replaces the old per-turn QRF scene planner. Like RUBY's director it runs on a cycle
 * (fixed interval in committed floors, or an adaptive interval the model picks itself) and keeps a
 * persistent product: the goal ledger (long / mid / short term + next step) and the latest directive.
 */

/** Same default cycle as RUBY's director (`cycleLength: 20`). */
export const DEFAULT_DIRECTOR_INTERVAL = 20;
/** Same upper bound as RUBY's aggressive interval range (2..60). */
export const DEFAULT_DIRECTOR_MAX_INTERVAL = 60;
/** Same retry count as RUBY's `retryLimit`. */
export const DEFAULT_DIRECTOR_RETRY_LIMIT = 2;

const DIRECTOR_HISTORY_MAX = 20;
const RECEIPT_MAX = 12;
const DIRECTOR_BLOCK_RE = /<\s*director\b[^>]*>([\s\S]*?)<\/\s*director\s*>/i;
const PLOT_BLOCK_RE = /<\s*plot\b[^>]*>([\s\S]*?)<\/\s*plot\s*>/i;

export interface ParsedDirectorOutput {
  ok: boolean;
  /** Format failure that a retry may fix (missing block / fields). */
  retryable: boolean;
  reason?: string;
  phase?: string;
  goals?: DirectorGoalSet;
  /** The directive block handed to the writer this turn (advance + foreshadow + forbid). */
  directive: string;
  /** Adaptive next interval, already clamped to [2, maxInterval]. */
  nextRefresh?: number;
  recalledCodes: string[];
  promotedLoreCodes: string[];
}

export function createDirectorState(floors: number): StoryDirectorState {
  return {
    anchor: Math.max(0, Math.floor(floors)),
    // First run happens as soon as the director is enabled (at the next dispatch).
    nextDirectorFloor: 0,
    lastDirectorFloor: -1,
    history: [],
    updatedAt: new Date().toISOString(),
  };
}

export function ensureDirectorState(state: StoryDirectorState | null, floors: number): StoryDirectorState {
  if (!state) return createDirectorState(floors);
  return {
    ...state,
    anchor: Number.isFinite(state.anchor) ? state.anchor : Math.max(0, floors),
    nextDirectorFloor: Number.isFinite(state.nextDirectorFloor) ? state.nextDirectorFloor : 0,
    lastDirectorFloor: Number.isFinite(state.lastDirectorFloor) ? state.lastDirectorFloor : -1,
    history: Array.isArray(state.history) ? state.history : [],
    receipts: Array.isArray(state.receipts) ? state.receipts : [],
    updatedAt: state.updatedAt || new Date().toISOString(),
  };
}

/** True when the director should run at this committed-floor count (and has not run for it yet). */
export function isDirectorDue(state: StoryDirectorState, floors: number): boolean {
  return floors >= state.nextDirectorFloor && state.lastDirectorFloor !== floors;
}

export function clampDirectorInterval(value: unknown, maxInterval: number): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  const upper = Math.max(2, Math.floor(maxInterval));
  return Math.max(2, Math.min(upper, Math.floor(n)));
}

export function applyDirectorSuccess(
  state: StoryDirectorState,
  params: {
    runFloor: number;
    goals?: DirectorGoalSet;
    directive: string;
    nextRefresh?: number;
    interval: number;
    adaptive: boolean;
    maxInterval: number;
  },
): StoryDirectorState {
  const fixed = Math.max(1, Math.floor(params.interval) || DEFAULT_DIRECTOR_INTERVAL);
  const adaptiveGap = params.adaptive ? clampDirectorInterval(params.nextRefresh, params.maxInterval) : undefined;
  const gap = adaptiveGap ?? fixed;
  const history = [...(state.history ?? []), { floor: params.runFloor, ok: true, nextRefresh: gap }].slice(
    -DIRECTOR_HISTORY_MAX,
  );
  return {
    ...state,
    lastDirectorFloor: params.runFloor,
    nextDirectorFloor: params.runFloor + gap,
    ...(params.goals ? { goals: params.goals } : {}),
    directive: params.directive,
    directiveFloor: params.runFloor,
    // Receipts up to this floor have been reviewed by this run.
    receipts: (state.receipts ?? []).filter((r) => r.floor > params.runFloor),
    history,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * A failed director run: remember the floor so the same floor is not retried in a loop, and keep the
 * schedule untouched — the next floor is due again, which gives the parse failure a natural retry.
 */
export function applyDirectorFailure(
  state: StoryDirectorState,
  params: { runFloor: number; reason: string },
): StoryDirectorState {
  const history = [
    ...(state.history ?? []),
    { floor: params.runFloor, ok: false, reason: params.reason },
  ].slice(-DIRECTOR_HISTORY_MAX);
  return {
    ...state,
    lastDirectorFloor: params.runFloor,
    history,
    updatedAt: new Date().toISOString(),
  };
}

/** Records a writer receipt ("what did this floor advance?"). */
export function appendDirectorReceipt(
  state: StoryDirectorState,
  params: { floor: number; note: string },
): StoryDirectorState {
  const note = String(params.note || '').trim();
  if (!note) return state;
  const floor = Math.max(0, Math.floor(params.floor));
  const receipts = [...(state.receipts ?? []).filter((r) => r.floor !== floor), { floor, note }].slice(-RECEIPT_MAX);
  return { ...state, receipts, updatedAt: new Date().toISOString() };
}

/**
 * Floor-shift rule copied from RUBY's director: a deleted floor only shifts a target when it lies
 * before it and no longer exists after the deletion (re-generating the last floor keeps indexes).
 */
export function directorFloorShift(deletedOldIndexes: ReadonlyArray<number>, floor: number, floorsAfter: number): number {
  if (floor < 0) return floor;
  const shifted = deletedOldIndexes.filter((d) => d < floor && d <= floorsAfter).length;
  return floor - shifted;
}

/** Shifts the whole director state after story turns were deleted (rollback). */
export function shiftDirectorStateOnRollback(
  state: StoryDirectorState,
  deletedOldIndexes: ReadonlyArray<number>,
  floorsAfter: number,
): StoryDirectorState {
  if (deletedOldIndexes.length === 0) return state;
  const move = (f: number | undefined): number | undefined =>
    f === undefined ? undefined : directorFloorShift(deletedOldIndexes, f, floorsAfter);
  return {
    ...state,
    anchor: move(state.anchor) ?? state.anchor,
    nextDirectorFloor: move(state.nextDirectorFloor) ?? state.nextDirectorFloor,
    lastDirectorFloor: move(state.lastDirectorFloor) ?? state.lastDirectorFloor,
    directiveFloor: move(state.directiveFloor),
    receipts: (state.receipts ?? [])
      .map((r) => ({ ...r, floor: move(r.floor) ?? r.floor }))
      .filter((r) => r.floor >= 0),
    updatedAt: new Date().toISOString(),
  };
}

/** Text block injected into the writer's context every turn (from the ledger the director keeps). */
export function formatDirectorLedgerText(state: StoryDirectorState | null | undefined): string {
  const g = state?.goals;
  if (!g) return '';
  const lines: string[] = ['[Director Ledger]'];
  if (g.long) lines.push(`长期目标: ${g.long}`);
  if (g.mid) lines.push(`中期目标: ${g.mid}`);
  if (g.short) lines.push(`短期目标: ${g.short}`);
  if (g.next) lines.push(`下一步: ${g.next}`);
  return lines.length > 1 ? lines.join('\n') : '';
}

function parseDirectorFields(block: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const raw of block.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[-*•]\s*/, '').replace(/\*\*/g, '').trim();
    const m = /^([^:：]{1,14})\s*[:：]\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim();
    if (!key || !val) continue;
    fields[key] = fields[key] ? `${fields[key]}\n${val}` : val;
  }
  return fields;
}

function pick(fields: Record<string, string>, keys: ReadonlyArray<string>): string {
  for (const key of keys) {
    const v = fields[key];
    if (v && v.trim()) return v.trim();
  }
  return '';
}

/**
 * Parses the director output. A `<director>…</director>` block is preferred; a legacy `<plot>…</plot>`
 * block (or plain key: value text) is accepted so older prompts and custom prompts keep working.
 */
export function parseDirectorOutput(
  rawText: string,
  opts: { enableChronicleRecall: boolean; adaptive?: boolean; maxInterval?: number },
): ParsedDirectorOutput {
  const cleaned = stripThinkingBlocks(String(rawText ?? '')).trim();
  const recalledCodes = opts.enableChronicleRecall ? extractRecalledChronicleCodes(cleaned) : [];
  const promotedLoreCodes = extractPromotedLoreCodes(cleaned);
  if (!cleaned) {
    return { ok: false, retryable: true, reason: '导演输出为空', directive: '', recalledCodes, promotedLoreCodes };
  }

  const directorMatch = cleaned.match(DIRECTOR_BLOCK_RE);
  const plotMatch = directorMatch ? null : cleaned.match(PLOT_BLOCK_RE);
  const block = directorMatch
    ? directorMatch[1].trim()
    : plotMatch
      ? plotMatch[1].trim()
      : cleaned;

  const fields = parseDirectorFields(block);
  const phase = pick(fields, ['阶段']);
  const long = pick(fields, ['长期目标', '长期']);
  const mid = pick(fields, ['中期目标', '中期']);
  const short = pick(fields, ['短期目标', '短期']);
  const next = pick(fields, ['下一步', '下一步行动']);
  const advance = pick(fields, ['本轮推进', '推进', '指令']);
  const foreshadow = pick(fields, ['伏笔']);
  const forbid = pick(fields, ['禁则']);
  const nextRefreshRaw = pick(fields, ['下次刷新', '下次刷新间隔', '下次间隔']);

  const hasStructuredDirective = Boolean(advance || foreshadow || forbid);
  const legacyText = plotMatch ? plotMatch[1].trim() : '';
  let directive = '';
  if (hasStructuredDirective) {
    directive = [
      advance ? `【本轮推进】${advance}` : '',
      foreshadow ? `【伏笔】${foreshadow}` : '',
      forbid ? `【禁则】${forbid}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  } else if (legacyText) {
    directive = legacyText;
  } else if (directorMatch) {
    // A <director> block without 推进 / 伏笔 / 禁则: fall back to 短期目标+下一步 as the directive.
    const fallback = [short ? `【短期目标】${short}` : '', next ? `【下一步】${next}` : ''].filter(Boolean).join('\n');
    directive = fallback;
  }

  if (!directive) {
    return {
      ok: false,
      retryable: true,
      reason: '缺少 <director> 块或其中的「本轮推进」字段',
      directive: '',
      recalledCodes,
      promotedLoreCodes,
    };
  }

  const goals: DirectorGoalSet | undefined =
    long || mid || short || next ? { long, mid, short, next } : undefined;
  const refreshMatch = nextRefreshRaw.match(/\d+/);
  const nextRefresh =
    opts.adaptive && refreshMatch
      ? clampDirectorInterval(Number(refreshMatch[0]), opts.maxInterval ?? DEFAULT_DIRECTOR_MAX_INTERVAL)
      : undefined;

  return {
    ok: true,
    retryable: false,
    ...(phase ? { phase } : {}),
    ...(goals ? { goals } : {}),
    directive,
    ...(nextRefresh !== undefined ? { nextRefresh } : {}),
    recalledCodes,
    promotedLoreCodes,
  };
}
