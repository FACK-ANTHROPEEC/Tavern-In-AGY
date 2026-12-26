import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ChatSlotSummary, MemoryPluginConfig, RegexScript, StoryTurn } from './types.js';
import { applyRegexScripts, stripPromptOptionBlocks } from './regex-engine.js';
import { renameWithRetry } from './storage.js';
import { splitMvuNarrative } from './mvu-engine.js';
import {
  buildFallbackSummary,
  extractMemorySummary,
  resolveMemoryPluginConfig,
  splitTurnsByRecentFloors,
  stripMemorySummaryTags,
} from './memory-engine.js';

interface ReplySwipes {
  parent: string | null;
  choices: StoryTurn[];
  pending?: string;
}

function safeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
}

export function storyTurnText(cleanedText: string, displayText?: string) {
  const memory = extractMemorySummary(cleanedText);
  return {
    narrative: memory.strippedText,
    displayNarrative: displayText === undefined || memory.matchedTag !== 'memory_summary'
      ? displayText
      : stripMemorySummaryTags(displayText),
    memorySummary: memory.summary || undefined,
  };
}

export function resolveStoryKey(cardId: string, slotId?: string): string {
  const base = cardId || 'default';
  if (!slotId || slotId === 'default') return base;
  return `${base}__slot_${slotId}`;
}

export function estimateContextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.1 + other / 3.8);
}

export interface ResumeBudgetOptions {
  /** Max estimated context tokens for resumed history (default: 150_000). */
  maxContextTokens?: number;
  /** Hard UTF-8 byte safety ceiling for resumed history (default: 480_000). */
  maxContextBytes?: number;
  /** Optional explicit turn cap; 0 or omitted means unlimited (bounded only by context budget). */
  maxTurns?: number;
  /** Optional memory plugin config; when enabled, only recentFullFloors are sent in full prose and earlier turns are condensed to memorySummary. */
  memoryPlugin?: Partial<MemoryPluginConfig>;
  /**
   * Starting SillyTavern message depth for the most recent historical message (default: 0).
   * Pass `1` when a new current-turn user input follows the history so the previous AI floor
   * receives `depth = 1` and `minDepth: 1` promptOnly cleanup regexes match as in SillyTavern.
   */
  depthOffset?: number;
}

/**
 * Counts how many SillyTavern chat messages (user + assistant) are represented by `turns`,
 * used to compute the accurate depth of Turn #0 (opening greeting) before `turns`.
 */
export function countHistoryMessages(turns: readonly StoryTurn[]): number {
  let count = 0;
  for (const t of turns) {
    if (t.userMessage) count += 1;
    if (!t.userOnly) count += 1;
  }
  return count;
}

function sanitizeAiTurnForPrompt(
  narrative: string,
  regexScripts: RegexScript[],
  aiDepth: number,
  macroCtx: {
    char: string;
    user: string;
    persona: string;
    scenario: string;
    vars: Record<string, string>;
  },
): string {
  const withoutMemory = stripMemorySummaryTags(narrative);
  const afterRegex =
    regexScripts.length > 0
      ? applyRegexScripts(withoutMemory, regexScripts, {
          placement: 2,
          target: 'prompt',
          depth: aiDepth,
          macroCtx,
        })
      : withoutMemory;
  return stripPromptOptionBlocks(afterRegex);
}

// Keep at most one recently-read archive's snapshots; large archives use the uncached path.
const SNAPSHOT_CACHE_MAX_FILE_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_CACHE_TTL_MS = 10_000;
const TURNS_LRU_CACHE_CAPACITY = 3;

export class StoryLogStore {
  private readonly storiesDir: string;
  private readonly turnsCache = new Map<string, { revision: string; turns: StoryTurn[] }>();
  private snapshotCache?: {
    storyKey: string;
    revision: string;
    snapshots: Map<string, StoryTurn['statData']>;
    timer: ReturnType<typeof setTimeout>;
  };

  constructor(dataDir: string) {
    this.storiesDir = path.join(dataDir, 'stories');
    if (!fs.existsSync(this.storiesDir)) {
      fs.mkdirSync(this.storiesDir, { recursive: true });
    }
  }

  private filePath(storyKey: string): string {
    return path.join(this.storiesDir, `${safeKey(storyKey)}.jsonl`);
  }

  private invalidateStoryCache(storyKey: string): void {
    this.turnsCache.delete(storyKey);
    if (this.snapshotCache && this.snapshotCache.storyKey === storyKey) {
      clearTimeout(this.snapshotCache.timer);
      this.snapshotCache = undefined;
    }
  }

  getFileRevision(storyKey: string): { revision: string; exists: boolean; size: number } | null {
    try {
      const stat = fs.statSync(this.filePath(storyKey), { bigint: true });
      return {
        revision: JSON.stringify([storyKey, ...[stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].map(String)]),
        exists: true,
        size: Number(stat.size),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      return { revision: JSON.stringify([storyKey, 'missing']), exists: false, size: 0 };
    }
  }

  /**
   * Lists all playthrough chat slots for a given card (backward-compatible with legacy `<cardId>.jsonl` as `'default'`).
   */
  listSlots(cardId: string, activeSlotId = 'default'): ChatSlotSummary[] {
    const safeCard = safeKey(cardId || 'default');
    const prefix = `${safeCard}__slot_`;
    const files = fs.existsSync(this.storiesDir) ? fs.readdirSync(this.storiesDir) : [];

    const slotIds = new Set<string>(['default']);
    if (activeSlotId) {
      // Only surface the active slot when its file actually exists. Registering it blindly would
      // materialise a stale/typo'd id as an empty, undeletable "ghost" playthrough.
      const activePath = this.filePath(resolveStoryKey(cardId, activeSlotId));
      if (fs.existsSync(activePath)) slotIds.add(activeSlotId);
    }

    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const stem = f.slice(0, -6);
      if (stem === safeCard) {
        slotIds.add('default');
      } else if (stem.startsWith(prefix)) {
        slotIds.add(stem.slice(prefix.length));
      }
    }

    const items: ChatSlotSummary[] = [];
    let extraIndex = 2;
    const orderedIds = Array.from(slotIds).sort((a, b) => {
      if (a === 'default') return -1;
      if (b === 'default') return 1;
      return a.localeCompare(b);
    });

    for (const slotId of orderedIds) {
      const storyKey = resolveStoryKey(cardId, slotId);
      const p = this.filePath(storyKey);
      const turns = this.readTurns(storyKey);
      const stat = fs.existsSync(p) ? fs.statSync(p) : null;
      const updatedAt = turns[turns.length - 1]?.createdAt ?? stat?.mtime.toISOString() ?? '';
      const label =
        slotId === 'default'
          ? `存档 1 · ${turns.length}轮`
          : `存档 ${extraIndex++} · ${turns.length}轮`;
      items.push({
        slotId,
        storyKey,
        label,
        turnCount: turns.length,
        updatedAt,
      });
    }

    return items;
  }

  createSlot(cardId: string): { slotId: string; storyKey: string } {
    const slotId = `${Date.now()}`;
    const storyKey = resolveStoryKey(cardId, slotId);
    const p = this.filePath(storyKey);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, '', 'utf8');
      this.invalidateStoryCache(storyKey);
    }
    return { slotId, storyKey };
  }

  deleteSlot(storyKey: string): void {
    const p = this.filePath(storyKey);
    try {
      this.clearSwipes(storyKey);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    } finally {
      this.invalidateStoryCache(storyKey);
    }
  }

  readTurns(storyKey: string): StoryTurn[] {
    const stamp = this.getFileRevision(storyKey);
    if (!stamp || !stamp.exists) {
      this.invalidateStoryCache(storyKey);
      return [];
    }

    const cached = this.turnsCache.get(storyKey);
    if (cached && cached.revision === stamp.revision) {
      // Promote to MRU and return a shallow array copy so caller mutations do not pollute cache.
      this.turnsCache.delete(storyKey);
      this.turnsCache.set(storyKey, cached);
      return cached.turns.slice();
    }

    this.turnsCache.delete(storyKey);
    const p = this.filePath(storyKey);
    let raw: string;
    try {
      raw = fs.readFileSync(p, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const turns: StoryTurn[] = [];
    for (const line of lines) {
      try {
        turns.push(JSON.parse(line) as StoryTurn);
      } catch {
        // Skip corrupted line defensively
      }
    }

    // Only publish to LRU cache when the file did not change mid-read.
    const afterStamp = this.getFileRevision(storyKey);
    if (afterStamp?.exists && afterStamp.revision === stamp.revision) {
      while (this.turnsCache.size >= TURNS_LRU_CACHE_CAPACITY) {
        const oldestKey = this.turnsCache.keys().next().value;
        if (oldestKey === undefined) break;
        this.turnsCache.delete(oldestKey);
      }
      this.turnsCache.set(storyKey, { revision: stamp.revision, turns });
    }

    return turns.slice();
  }

  readSnapshots(storyKey: string, turnIds: string[]): Map<string, StoryTurn['statData']> {
    const stamp = this.getFileRevision(storyKey);
    if (this.snapshotCache && this.snapshotCache.revision !== stamp?.revision) {
      clearTimeout(this.snapshotCache.timer);
      this.snapshotCache = undefined;
    }
    if (!this.snapshotCache) {
      const wanted = new Set(turnIds);
      const snapshots = new Map<string, StoryTurn['statData']>();
      const cacheable = stamp?.exists && stamp.size <= SNAPSHOT_CACHE_MAX_FILE_BYTES;
      for (const turn of this.readTurns(storyKey)) {
        if (cacheable || wanted.has(turn.turnId)) snapshots.set(turn.turnId, turn.statData);
      }
      // Do not publish a cache for a file that changed during the synchronous read.
      if (cacheable && this.getFileRevision(storyKey)?.revision === stamp.revision) {
        const timer = setTimeout(() => { this.snapshotCache = undefined; }, SNAPSHOT_CACHE_TTL_MS);
        timer.unref();
        this.snapshotCache = { storyKey, revision: stamp.revision, snapshots, timer };
      } else {
        return new Map(turnIds.map(id => [id, snapshots.get(id)]));
      }
    }
    const snapshots = this.snapshotCache.snapshots;
    return new Map(turnIds.map(id => [id, snapshots.get(id)]));
  }

  // Only the selected reply belongs in history, prompt assembly and MCP payloads.
  private readSwipes(storyKey: string): ReplySwipes | undefined {
    const file = this.filePath(storyKey) + '.swipes';
    if (!fs.existsSync(file)) return;
    try {
      const bank = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(bank?.choices)) return bank;
    } catch {
      // An unreadable sidecar must never prevent opening the story.
    }
  }

  private saveSwipes(storyKey: string, swipes: ReplySwipes) {
    this.replaceLogFile(this.filePath(storyKey) + '.swipes', JSON.stringify(swipes));
  }

  private clearSwipes(storyKey: string): void {
    // Node 24 on Windows can abort in rmSync on non-ASCII paths, even for missing files.
    try {
      fs.unlinkSync(this.filePath(storyKey) + '.swipes');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  pendingSwipe(storyKey: string, turns: StoryTurn[]) {
    const saved = this.readSwipes(storyKey);
    if (saved?.pending && saved.parent === (turns.at(-1)?.turnId ?? null) &&
        saved.choices.at(-1)?.index === turns.length + 1) return saved.pending;
  }

  private recordSwipe(storyKey: string, previous: StoryTurn[], turn: StoryTurn) {
    const bank = this.readSwipes(storyKey);
    if (!bank?.pending) return;
    const original = bank.choices.at(-1);
    if (!turn.userOnly && bank.parent === (previous.at(-1)?.turnId ?? null) &&
        original?.index === turn.index && original.userMessage?.trim() === turn.userMessage?.trim()) {
      bank.choices.push(turn);
    }
    delete bank.pending;
    this.saveSwipes(storyKey, bank);
  }

  swipeReply(storyKey: string, expectedId: string | null, direction: 'left' | 'right' | 'restore', restoreId?: string) {
    const turns = this.readTurns(storyKey);
    const latest = turns.at(-1);
    if ((latest?.turnId ?? null) !== expectedId || !this.checkLatestSnapshot(storyKey, expectedId)) {
      throw new Error('最新一楼已变化，请刷新后再试');
    }
    const saved = this.readSwipes(storyKey);
    if (direction === 'restore') {
      const old = saved?.choices.at(-1);
      if (!saved || !old || !restoreId || saved.pending !== restoreId || old.turnId !== restoreId ||
          saved.parent !== expectedId || old.index !== turns.length + 1) throw new Error('待恢复的回复已变化');
      this.rewrite(storyKey, [...turns, old]);
      delete saved.pending;
      this.saveSwipes(storyKey, saved);
      return { changed: true };
    }
    if (saved?.pending && saved.parent === expectedId) throw new Error('请先恢复未完成的重 Roll');
    if (!latest || latest.userOnly) return { changed: false };
    const parent = turns.at(-2)?.turnId ?? null;
    const found = saved?.parent === parent
      ? saved.choices.findIndex(t => t.turnId === latest.turnId && t.userMessage === latest.userMessage) : -1;
    const choices = saved && found >= 0 ? saved.choices : [latest];
    const index = Math.max(0, found);
    // Preserve edits and late MVU writes when switching away from this reply.
    choices[index] = latest;
    const next = direction === 'left' ? (index + choices.length - 1) % choices.length : index + 1;
    if (next === index) return { changed: false };
    const generate = next === choices.length;
    if (generate && !latest.userMessage?.trim()) throw new Error('缺少原指令，无法重 Roll');
    this.saveSwipes(storyKey, { parent, choices, pending: generate ? latest.turnId : undefined });
    turns.pop();
    if (!generate) turns.push(choices[next]);
    this.rewrite(storyKey, turns);
    return generate ? { changed: true, prompt: latest.userMessage } : { changed: true, index: next, count: choices.length };
  }

  appendTurn(
    storyKey: string,
    input: Omit<StoryTurn, 'turnId' | 'index' | 'createdAt'>,
  ): StoryTurn {
    const existing = this.readTurns(storyKey);
    const turn: StoryTurn = {
      ...input,
      turnId: `turn-${Date.now()}-${existing.length + 1}`,
      index: existing.length + 1,
      createdAt: new Date().toISOString(),
    };
    const p = this.filePath(storyKey);
    let prefix = '';
    if (fs.existsSync(p)) {
      const stat = fs.statSync(p);
      if (stat.size > 0) {
        const fd = fs.openSync(p, 'r');
        try {
          const buf = Buffer.alloc(1);
          fs.readSync(fd, buf, 0, 1, stat.size - 1);
          if (buf[0] !== 0x0a) prefix = '\n';
        } finally {
          fs.closeSync(fd);
        }
      }
    }
    try {
      fs.appendFileSync(p, prefix + JSON.stringify(turn) + '\n', 'utf8');
    } finally {
      this.invalidateStoryCache(storyKey);
    }
    try {
      this.recordSwipe(storyKey, existing, turn);
    } catch {
      // The turn itself has already committed. Never invite a duplicate submission.
      console.warn('Failed to update reply swipes');
    }
    return turn;
  }

  /** Verify the version of the active floor before applying an iframe's queued write. */
  checkLatestSnapshot(storyKey: string, expectedTurnId: string | null, next?: Record<string, unknown>): boolean {
    const file = this.filePath(storyKey);
    if (!fs.existsSync(file)) return expectedTurnId === null;
    const bytes = fs.readFileSync(file);
    let end = bytes.length;
    // Preserve everything outside the final JSON object, including corrupt older lines,
    // CRLFs, and any trailing whitespace. Only the final record needs parsing.
    while (end && [0x0a, 0x0d, 0x20, 0x09].includes(bytes[end - 1])) end--;
    if (!end) return expectedTurnId === null;
    const start = bytes.lastIndexOf(0x0a, end - 1) + 1;
    let latest: StoryTurn;
    try {
      latest = JSON.parse(bytes.toString('utf8', start, end));
    } catch {
      return false;
    }
    if (typeof latest?.turnId !== 'string' || latest.turnId !== expectedTurnId) return false;
    if (next !== undefined && (!isDeepStrictEqual(latest.statData, next) || !latest.statDataReplaced)) {
      const updated = Buffer.from(JSON.stringify({ ...latest, statData: next, statDataReplaced: true }));
      try {
        this.replaceLogFile(file, Buffer.concat([bytes.subarray(0, start), updated, bytes.subarray(end)]));
      } finally {
        this.invalidateStoryCache(storyKey);
      }
    }
    return true;
  }

  editTurn(storyKey: string, turnId: string, narrative: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx !== -1) {
      const { cleanedText, displayText } = splitMvuNarrative(narrative);
      const text = storyTurnText(displayText === undefined ? narrative : cleanedText, displayText);
      const target: StoryTurn = {
        ...turns[idx],
        narrative: text.narrative,
        displayNarrative: text.displayNarrative,
      };
      if (text.memorySummary) target.memorySummary = text.memorySummary;
      turns[idx] = target;
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  editTurnUserMessage(storyKey: string, turnId: string, userMessage: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx !== -1) {
      const target: StoryTurn = { ...turns[idx] };
      const cleaned = userMessage.trim();
      if (cleaned) {
        target.userMessage = cleaned;
      } else {
        delete target.userMessage;
      }
      turns[idx] = target;
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  editTurnSummary(storyKey: string, turnId: string, memorySummary: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx !== -1) {
      const target: StoryTurn = { ...turns[idx] };
      const cleaned = memorySummary.trim();
      if (cleaned) {
        target.memorySummary = cleaned;
      } else {
        delete target.memorySummary;
      }
      turns[idx] = target;
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  /**
   * Counts non-empty JSONL turn lines by scanning raw UTF-8 bytes directly without JSON.parse.
   */
  countTurns(storyKey: string): number {
    const p = this.filePath(storyKey);
    if (!fs.existsSync(p)) return 0;
    try {
      const buf = fs.readFileSync(p);
      let count = 0;
      let hasNonWhitespace = false;
      for (let i = 0; i < buf.length; i++) {
        const b = buf[i];
        if (b === 0x0a) {
          if (hasNonWhitespace) count += 1;
          hasNonWhitespace = false;
        } else if (b !== 0x0d && b !== 0x20 && b !== 0x09) {
          hasNonWhitespace = true;
        }
      }
      if (hasNonWhitespace) count += 1;
      return count;
    } catch {
      return 0;
    }
  }

  /**
   * Rolls back the JSONL story log:
   * - inclusive=true: keeps turns up to and including `turnId` (drops everything after)
   * - inclusive=false: deletes `turnId` and everything after (for re-rolling that turn)
   */
  rollbackToTurn(storyKey: string, turnId: string, inclusive: boolean): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx === -1) return turns;
    const kept = inclusive ? turns.slice(0, idx + 1) : turns.slice(0, idx);
    const reindexed = kept.map((t, i) => ({ ...t, index: i + 1 }));
    this.rewrite(storyKey, reindexed);
    if (kept.length < turns.length) this.clearSwipes(storyKey);
    return reindexed;
  }

  formatForForkResume(
    turns: StoryTurn[],
    charName: string,
    userName: string,
    budgetOrMaxTurns: number | ResumeBudgetOptions = {},
    regexScripts: RegexScript[] = [],
  ): string {
    if (turns.length === 0) return '';
    const opts: ResumeBudgetOptions =
      typeof budgetOrMaxTurns === 'number'
        ? { maxTurns: budgetOrMaxTurns }
        : budgetOrMaxTurns;
    const maxContextTokens = opts.maxContextTokens ?? 150_000;
    const maxContextBytes = opts.maxContextBytes ?? 480_000;
    const candidateTurns =
      opts.maxTurns && opts.maxTurns > 0 ? turns.slice(-opts.maxTurns) : turns;

    const memCfg = resolveMemoryPluginConfig(opts.memoryPlugin);
    const resumeMacroCtx = (turn: StoryTurn) => ({
      char: charName,
      user: turn.userName || userName,
      persona: '',
      scenario: '',
      vars: {} as Record<string, string>,
    });

    // Memory plugin mode: older floors are compressed to per-turn summaries, latest N floors stay in full prose.
    if (memCfg.enabled) {
      const split = splitTurnsByRecentFloors(candidateTurns, memCfg.recentFullFloors);

      // 1. Build full-prose blocks for the latest N floors first (highest priority in token budget)
      const fullBlocks: string[] = [];
      let usedTokens = 0;
      let usedBytes = 0;
      let msgDepth = Math.max(0, Math.floor(opts.depthOffset ?? 0));

      for (let i = split.fullEntries.length - 1; i >= 0; i--) {
        const { turn: t, includeUserFull } = split.fullEntries[i];
        const aiDepth = msgDepth;
        if (!t.userOnly) msgDepth++;
        const userDepth = t.userMessage && includeUserFull ? msgDepth++ : aiDepth + 1;
        const parts: string[] = [];
        if (t.userMessage && includeUserFull) {
          const userText =
            regexScripts.length > 0
              ? applyRegexScripts(t.userMessage, regexScripts, {
                  placement: 1,
                  target: 'prompt',
                  depth: userDepth,
                  macroCtx: resumeMacroCtx(t),
                })
              : t.userMessage;
          parts.push(`\n### Turn ${t.index} (${t.userName || userName})\n${userText}`);
        }
        if (!t.userOnly) {
          const aiText = sanitizeAiTurnForPrompt(t.narrative, regexScripts, aiDepth, resumeMacroCtx(t));
          parts.push(`\n### Turn ${t.index} (${charName})\n${aiText}`);
        }

        const block = parts.join('\n');
        const blockTokens = estimateContextTokens(block);
        const blockBytes = Buffer.byteLength(block, 'utf8');

        if (
          fullBlocks.length > 0 &&
          (usedTokens + blockTokens > maxContextTokens || usedBytes + blockBytes > maxContextBytes)
        ) {
          break;
        }
        fullBlocks.push(block);
        usedTokens += blockTokens;
        usedBytes += blockBytes;
      }
      fullBlocks.reverse();

      // 2. Build compact summary lines for all earlier turns (newest-first budget check, emitted chronologically)
      // Also preserve boundary turn's userMessage when recentFullFloors is odd (includeUserFull === false)
      const boundaryEntry = split.fullEntries[0];
      const boundaryUserLine =
        boundaryEntry && !boundaryEntry.includeUserFull && boundaryEntry.turn.userMessage?.trim()
          ? `- [Turn #${boundaryEntry.turn.index} · ${boundaryEntry.turn.userName || userName}] ${boundaryEntry.turn.userMessage.trim()}`
          : '';

      const summaryLines: string[] = [];

      if (boundaryUserLine) {
        const bTokens = estimateContextTokens(boundaryUserLine);
        const bBytes = Buffer.byteLength(boundaryUserLine, 'utf8');
        if (usedTokens + bTokens <= maxContextTokens && usedBytes + bBytes <= maxContextBytes) {
          summaryLines.push(boundaryUserLine);
          usedTokens += bTokens;
          usedBytes += bBytes;
        }
      }
      // Older floors are one line each; the structured database is layer 2 and does not replace
      // them, so every turn outside the window keeps its per-turn summary here.
      for (let i = split.summarizedTurns.length - 1; i >= 0; i--) {
        const t = split.summarizedTurns[i];
        const text =
          (t.memorySummary && t.memorySummary.trim()) ||
          extractMemorySummary(t.narrative).summary ||
          buildFallbackSummary(t, Math.max(160, memCfg.summaryLengthHint));
        const line = `- [Turn #${t.index}${t.userOnly ? ` · ${t.userName || userName}` : ''}] ${text}`;
        const lineTokens = estimateContextTokens(line);
        const lineBytes = Buffer.byteLength(line, 'utf8');
        if (usedTokens + lineTokens > maxContextTokens || usedBytes + lineBytes > maxContextBytes) {
          break;
        }
        summaryLines.push(line);
        usedTokens += lineTokens;
        usedBytes += lineBytes;
      }
      summaryLines.reverse();

      const sections: string[] = [];
      if (summaryLines.length > 0) {
        const condensedCount = split.summarizedTurns.length;
        const header =
          condensedCount > 0
            ? `[Earlier Story Memory · Turns #${split.summarizedTurns[0]?.index ?? 1}–#${split.summarizedTurns[split.summarizedTurns.length - 1]?.index ?? condensedCount} (${condensedCount} Turns Condensed)]`
            : '[Earlier Story Memory · Boundary User Input]';
        sections.push([header, ...summaryLines].join('\n'));
      }
      if (fullBlocks.length > 0) {
        sections.push(
          [
            `[Recent Story History · Latest ${split.fullFloorCount} Floors in Full Prose]`,
            'Continue seamlessly from the exact story state below:',
            ...fullBlocks,
          ].join('\n'),
        );
      }
      return sections.join('\n\n');
    }

    // Standard full-history mode (memory plugin disabled): walk backward from the latest turn within 150k budget.
    const selectedBlocks: string[] = [];
    let usedTokens = 0;
    let usedBytes = 0;
    let msgDepth = Math.max(0, Math.floor(opts.depthOffset ?? 0));

    for (let i = candidateTurns.length - 1; i >= 0; i--) {
      const t = candidateTurns[i];
      const aiDepth = msgDepth;
      if (!t.userOnly) msgDepth++;
      const userDepth = t.userMessage ? msgDepth++ : aiDepth + 1;
      const parts: string[] = [];
      if (t.userMessage) {
        const userText =
          regexScripts.length > 0
            ? applyRegexScripts(t.userMessage, regexScripts, {
                placement: 1,
                target: 'prompt',
                depth: userDepth,
                macroCtx: resumeMacroCtx(t),
              })
            : t.userMessage;
        parts.push(`\n### Turn ${t.index} (${t.userName || userName})\n${userText}`);
      }
      if (!t.userOnly) {
        const aiText = sanitizeAiTurnForPrompt(t.narrative, regexScripts, aiDepth, resumeMacroCtx(t));
        parts.push(`\n### Turn ${t.index} (${charName})\n${aiText}`);
      }

      const block = parts.join('\n');
      const blockTokens = estimateContextTokens(block);
      const blockBytes = Buffer.byteLength(block, 'utf8');

      if (
        selectedBlocks.length > 0 &&
        (usedTokens + blockTokens > maxContextTokens || usedBytes + blockBytes > maxContextBytes)
      ) {
        break;
      }
      selectedBlocks.push(block);
      usedTokens += blockTokens;
      usedBytes += blockBytes;
    }

    if (selectedBlocks.length === 0) return '';
    selectedBlocks.reverse();
    const header = [
      `[Resumed Story Branch · Last ${selectedBlocks.length} Turns]`,
      'Continue seamlessly from the exact edited/rolled-back story state below:',
    ];
    return [...header, ...selectedBlocks].join('\n');
  }

  replaceTurns(storyKey: string, turns: StoryTurn[]): StoryTurn[] {
    const normalized = turns.map((t, i) => ({ ...t, index: i + 1 }));
    this.rewrite(storyKey, normalized);
    this.clearSwipes(storyKey);
    return normalized;
  }

  private rewrite(storyKey: string, turns: StoryTurn[]): void {
    const body = turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : '');
    try {
      this.replaceLogFile(this.filePath(storyKey), body);
    } finally {
      this.invalidateStoryCache(storyKey);
    }
  }

  private replaceLogFile(p: string, body: string | Buffer): void {
    const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
    const tmp = `${p}.${nonce}.tmp`;
    fs.writeFileSync(tmp, body);
    renameWithRetry(tmp, p);
  }
}
