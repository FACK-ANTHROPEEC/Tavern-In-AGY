import { cleanAnalyzerBodyText, extractAnalyzerBodyContent } from './analyzer-engine.js';
import { scanLorebooks } from './lorebook-engine.js';
import { stripThinkingBlocks } from './table-db-engine.js';
import type { PlotPlannerConfig } from './table-db-types.js';
import type { CharacterCard, LiveCharacterState, Lorebook, StoryTurn } from './types.js';

export interface PlotPlannerPromptBundle {
  systemPrompt: string;
  userPrompt: string;
}

export interface ParsedPlotPlanOutput {
  planText: string;
  recalledCodes: string[];
  /** World-book index ids the planner asked to hand to the writer (`<lore>L001, L003</lore>`) */
  promotedLoreCodes: string[];
}

const CHRONICLE_CODE_RE = /\bAM\d{4}\b/gi;
const LORE_CODE_RE = /\bL\d{3,5}\b/gi;
const LORE_BLOCK_RE = /<\s*lore\b[^>]*>([\s\S]*?)<\/\s*lore\s*>/gi;
const LORE_OPEN_RE = /<\s*lore\b[^>]*>([^\n<]*)/gi;

/** The planner names at most this many world-book entries per turn. */
export const PLANNER_LORE_MAX_PROMOTIONS = 6;
const LORE_INDEX_MAX_ENTRIES = 150;
const LORE_INDEX_MAX_CHARS = 8_000;
const LORE_MATCHED_MAX_ENTRY_CHARS = 800;
const LORE_MATCHED_MAX_CHARS = 8_000;

export function extractRecalledChronicleCodes(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();

  // Prefer explicit <recall>...</recall> block when present, else scan full output
  const recallMatch = text.match(/<\s*recall\b[^>]*>([\s\S]*?)<\/\s*recall\s*>/i);
  const scanTarget = recallMatch ? recallMatch[1] : text;
  for (const m of scanTarget.matchAll(CHRONICLE_CODE_RE)) {
    found.add(m[0].toUpperCase());
  }
  return Array.from(found);
}

/**
 * Ids named inside `<lore>...</lore>` only. Unlike chronicle codes, an id is never taken from the
 * plan prose: the planner has not read those entries, so a stray "L003" in a sentence is not a request.
 */
export function extractPromotedLoreCodes(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const block of text.matchAll(LORE_BLOCK_RE)) {
    for (const m of block[1].matchAll(LORE_CODE_RE)) {
      found.add(m[0].toUpperCase());
    }
  }
  // An unclosed `<lore>` at the end of the output still names entries; take them up to the line end.
  for (const block of text.replace(LORE_BLOCK_RE, '').matchAll(LORE_OPEN_RE)) {
    for (const m of block[1].matchAll(LORE_CODE_RE)) {
      found.add(m[0].toUpperCase());
    }
  }
  return Array.from(found);
}

/** Strips the `<lore>` block, closed or not, so it never reaches the writer's directive. */
function stripLoreBlocks(text: string): string {
  return text.replace(LORE_BLOCK_RE, '').replace(LORE_OPEN_RE, '').trim();
}

export function parsePlotPlanOutput(
  rawText: string,
  enableChronicleRecall = true,
): ParsedPlotPlanOutput {
  const cleaned = stripThinkingBlocks(rawText);
  if (!cleaned) return { planText: '', recalledCodes: [], promotedLoreCodes: [] };

  const recalledCodes = enableChronicleRecall ? extractRecalledChronicleCodes(cleaned) : [];
  const promotedLoreCodes = extractPromotedLoreCodes(cleaned);

  // Extract <plot>...</plot> when present; strip <recall>/<lore> wrappers from final directive text
  const plotMatch = cleaned.match(/<\s*plot\b[^>]*>([\s\S]*?)<\/\s*plot\s*>/i);
  let planText = plotMatch ? plotMatch[1].trim() : cleaned;
  planText = stripLoreBlocks(
    planText.replace(/<\s*recall\b[^>]*>[\s\S]*?<\/\s*recall\s*>/gi, ''),
  );

  return { planText, recalledCodes, promotedLoreCodes };
}

export interface PlannerLoreEntry {
  id: string;
  bookId: string;
  uid: string;
  comment: string;
}

export interface PlannerLoreIndex {
  /** Title-and-keyword lines only; empty when there is no enabled entry. */
  indexText: string;
  entries: Map<string, PlannerLoreEntry>;
  total: number;
  listed: number;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Lists every enabled world-book entry as `id | 常驻/触发 | title | keywords`, without any body text.
 * Ids are assigned in book order and are only stable for as long as the books are unchanged;
 * they are resolved back to `bookId + uid` at commit time, so an unknown id is simply dropped.
 */
export function buildPlannerLoreIndex(
  books: ReadonlyArray<Lorebook | null | undefined>,
): PlannerLoreIndex {
  const entries = new Map<string, PlannerLoreEntry>();
  const lines: string[] = [];
  let total = 0;
  let used = 0;
  let capped = false;

  for (const book of books) {
    if (!book) continue;
    for (const entry of book.entries) {
      if (!entry.enabled || !entry.content.trim()) continue;
      total += 1;
      if (capped) continue;

      const id = `L${String(total).padStart(3, '0')}`;
      const title = truncate(entry.comment.trim() || entry.keys[0]?.trim() || '未命名词条', 40);
      const mode = entry.constant
        ? '常驻'
        : entry.selective && entry.secondaryKeys.length > 0
          ? '触发+次级词'
          : '触发';
      const keywords = entry.constant
        ? '—'
        : entry.keys
            .slice(0, 6)
            .map((k) => truncate(k.trim(), 24))
            .filter(Boolean)
            .join('、') || '无关键词';
      const line = `- ${id} | ${mode} | ${title} | ${keywords}`;
      if (lines.length >= LORE_INDEX_MAX_ENTRIES || used + line.length > LORE_INDEX_MAX_CHARS) {
        capped = true;
        continue;
      }
      lines.push(line);
      used += line.length;
      entries.set(id, { id, bookId: book.id, uid: entry.uid, comment: entry.comment.trim() || title });
    }
  }

  if (capped) {
    lines.push(`（其余 ${total - entries.size} 条词条因长度上限未列出）`);
  }
  return { indexText: lines.join('\n'), entries, total, listed: entries.size };
}

/**
 * Full text of the entries the same keyword scan the writer uses would activate for these messages
 * (constants plus matches), capped per entry and in total. Everything else stays index-only.
 */
export function buildPlannerMatchedLoreText(
  books: ReadonlyArray<Lorebook | null | undefined>,
  scanMessages: ReadonlyArray<string>,
  index: PlannerLoreIndex,
): string {
  const usable = books.filter((b): b is Lorebook => Boolean(b));
  if (usable.length === 0 || index.total === 0) return '';

  const idByKey = new Map<string, string>();
  for (const entry of index.entries.values()) {
    idByKey.set(`${entry.bookId}:${entry.uid}`, entry.id);
  }

  const scan = scanLorebooks(usable, {
    recentMessages: [...scanMessages],
    currentTurn: 1,
    cooldownTurns: 0,
    injectedLorebookTurns: {},
  });
  const active = [...scan.constantBefore, ...scan.constantAfter, ...scan.triggered];

  const sections: string[] = [];
  let used = 0;
  let skipped = 0;
  for (const item of active) {
    const id = idByKey.get(`${item.bookId}:${item.entry.uid}`);
    if (!id) continue;
    const body = item.entry.content.trim().slice(0, LORE_MATCHED_MAX_ENTRY_CHARS);
    const section = `### ${id} ${item.entry.comment.trim() || '未命名词条'}${item.entry.constant ? '（常驻）' : ''}\n${body}`;
    if (used + section.length > LORE_MATCHED_MAX_CHARS) {
      skipped += 1;
      continue;
    }
    used += section.length;
    sections.push(section);
  }
  if (skipped > 0) {
    sections.push(`（另有 ${skipped} 条命中词条因长度上限未展开，见索引）`);
  }
  return sections.join('\n\n');
}

/** Maps ids the planner named back to entries; unknown ids and duplicates are dropped. */
export function resolvePromotedLoreFromEntries(
  codes: ReadonlyArray<string>,
  entries: Iterable<PlannerLoreEntry>,
  max = PLANNER_LORE_MAX_PROMOTIONS,
): Array<{ bookId: string; uid: string; comment: string }> {
  const byId = new Map<string, PlannerLoreEntry>();
  for (const entry of entries) byId.set(entry.id, entry);

  const resolved: Array<{ bookId: string; uid: string; comment: string }> = [];
  const seen = new Set<string>();
  for (const raw of codes) {
    const hit = byId.get(String(raw || '').trim().toUpperCase());
    if (!hit) continue;
    const key = `${hit.bookId}:${hit.uid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push({ bookId: hit.bookId, uid: hit.uid, comment: hit.comment });
    if (resolved.length >= max) break;
  }
  return resolved;
}

export function buildPlotPlannerPrompt(params: {
  config: PlotPlannerConfig;
  userInput: string;
  card: CharacterCard | null;
  userName: string;
  turns: ReadonlyArray<StoryTurn>;
  liveState?: LiveCharacterState;
  tableDbOverview?: string;
  hasChronicleCodes?: boolean;
  rubyArchiveLorebook?: Lorebook | null;
  /** Title-and-keyword lines for every enabled world-book entry (see `buildPlannerLoreIndex`) */
  loreIndexText?: string;
  /** Full text of the entries this turn's keyword scan already activates */
  loreMatchedText?: string;
}): PlotPlannerPromptBundle {
  const {
    config,
    userInput,
    card,
    userName,
    turns,
    liveState,
    tableDbOverview,
    hasChronicleCodes,
    rubyArchiveLorebook,
    loreIndexText,
    loreMatchedText,
  } = params;

  const charName = card?.name || '角色';
  const hasLoreIndex = Boolean(loreIndexText && loreIndexText.trim());
  const defaultSystem = [
    '[System Rule]',
    '本轮前置剧情规划：在正文写手落笔之前，结合当前状态、近期剧情与本轮玩家行动，拟定一份简洁、高信息密度的本轮剧情推进提纲，严格遵循以下输出规范：',
    '1. 将本轮推进提纲完整包裹在 `<plot>...</plot>` 标签内（建议 180-450 字），包含：',
    '   - 本轮场景承接与即时反应（承接玩家输入，不越权替玩家做新决定）',
    '   - 关键角色情绪/潜台词与互动张力点',
    '   - 场景细节、节奏推进方向与可自然带出的伏笔/线索',
    '   - 需严格避免的 OOC 或设定冲突点',
    hasChronicleCodes && config.enableChronicleRecall
      ? '2. 如本轮剧情需要回溯【纪要索引】中某几条较早的完整历史细节，请额外输出 `<recall>AM0001, AM0003</recall>`（仅列出确有必要回溯的 1-4 个编码；无需回溯则不要输出 `<recall>`）。'
      : '2. 不要输出正文小说段落，不要替写手写对话全文，仅输出结构化导演提纲。',
  ].join('\n');

  const systemPrompt = config.customPrompt.trim() || defaultSystem;

  const recentSlice = turns.slice(-config.contextTurns);
  const recentLines: string[] = [];
  for (const t of recentSlice) {
    const parts: string[] = [];
    if (t.userMessage?.trim()) {
      parts.push(`【${userName || 'User'}】${cleanAnalyzerBodyText(t.userMessage)}`);
    }
    const ai = cleanAnalyzerBodyText(extractAnalyzerBodyContent(t.narrative || ''));
    if (ai) {
      parts.push(`【${charName}】${ai.slice(0, 1200)}`);
    }
    if (parts.length > 0) {
      recentLines.push(`--- Turn #${t.index} ---\n${parts.join('\n')}`);
    }
  }

  const userParts: string[] = [];
  if (card) {
    const cardBrief = [
      `角色名: ${card.name}`,
      card.scenario ? `当前情景: ${card.scenario.slice(0, 600)}` : '',
      card.personality ? `核心性格: ${card.personality.slice(0, 500)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    if (cardBrief) userParts.push(`【角色基础信息】\n${cardBrief}`);
  }

  if (hasLoreIndex) {
    // The instruction lives with the index, not in the system prompt, so it also reaches a planner
    // running a custom system prompt.
    userParts.push(
      `【世界书索引（全部启用词条的标题与关键词；未读全文）】\n${loreIndexText!.trim()}\n` +
        `（除【本轮已命中的世界书词条】外，你没有读过其他词条的正文。若本轮需要其中某条尚未命中的设定、角色、地点或线索登场或被引用，请在输出末尾加 \`<lore>L003, L017</lore>\` 点名，最多 ${PLANNER_LORE_MAX_PROMOTIONS} 条，系统会把它们的全文临时交给写手。只写方向，不要编造其中细节；无需点名则不要输出 \`<lore>\`。）`,
    );
  }
  if (loreMatchedText && loreMatchedText.trim()) {
    userParts.push(`【本轮已命中的世界书词条（全文）】\n${loreMatchedText.trim()}`);
  }

  if (liveState) {
    const stLines = [
      liveState.timeOfDay ? `时间: ${liveState.timeOfDay}` : '',
      liveState.location ? `地点: ${liveState.location}` : '',
      liveState.mood ? `情绪: ${liveState.mood}` : '',
      liveState.outfit ? `着装: ${liveState.outfit}` : '',
      liveState.activeGoals?.length ? `目标: ${liveState.activeGoals.join('；')}` : '',
    ].filter(Boolean);
    if (stLines.length > 0) {
      userParts.push(`【实时状态】\n${stLines.join(' | ')}`);
    }
  }

  if (tableDbOverview && config.includeTableDbContext) {
    userParts.push(`【结构化记忆数据库视图】\n${tableDbOverview}`);
  }

  if (rubyArchiveLorebook && rubyArchiveLorebook.entries.length > 0) {
    const archiveLines = rubyArchiveLorebook.entries
      .filter((e) => e.enabled && e.content.trim())
      .slice(0, 8)
      .map((e) => `### ${e.comment}\n${e.content.slice(0, 800)}`);
    if (archiveLines.length > 0) {
      userParts.push(`【动态角色/剧情档案】\n${archiveLines.join('\n\n')}`);
    }
  }

  if (recentLines.length > 0) {
    userParts.push(`【近期剧情（最近 ${recentLines.length} 轮）】\n${recentLines.join('\n\n')}`);
  }

  userParts.push(`【本轮玩家输入】\n${userInput}`);
  userParts.push(
    `请输出本轮 \`<plot>...</plot>\` 推进提纲（及必要时的 \`<recall>...</recall>\`${hasLoreIndex ? '、`<lore>L00x</lore>`' : ''}）：`,
  );

  return {
    systemPrompt,
    userPrompt: userParts.join('\n\n'),
  };
}
