import crypto from 'node:crypto';
import { cleanAnalyzerBodyText, extractAnalyzerBodyContent } from './analyzer-engine.js';
import { scanLorebooks } from './lorebook-engine.js';
import { stripThinkingBlocks } from './table-db-engine.js';
import type { PlotPlannerConfig } from './table-db-types.js';
import type { CharacterCard, LiveCharacterState, Lorebook, StoryTurn } from './types.js';

/** One world-book entry whose full text is shown to the planner this turn. */
export interface PlannerMatchedLoreEntry {
  /** World-book index id shown to the planner (`L001` …). */
  id: string;
  /** Rendered block (`### L001 标题\n正文`). */
  text: string;
  /** `${bookId}:${uid}#${content digest}` — identifies the entry text for cross-turn dedupe. */
  token: string;
}

/** What a reused planner already holds from its previous task prompt. */
export interface PlannerIncrementalState {
  /** Section digests the planner has already received (e.g. `index`). */
  digests: Record<string, string>;
  /** Entry / row tokens the planner has already read. */
  seenEntries: ReadonlyArray<string>;
  /** Last story turn index the planner has already seen. */
  lastTurnIndex: number;
}

/** State after this prompt was delivered; stored on the planner lease when the plan is committed. */
export interface PlannerPromptState {
  digests: Record<string, string>;
  seenEntries: string[];
  lastTurnIndex: number;
}

export interface PlotPlannerPromptBundle {
  systemPrompt: string;
  userPrompt: string;
  /** Cross-turn bookkeeping for a reused planner's incremental tasks. */
  state: PlannerPromptState;
}

function shortDigest(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function tableLineToken(sectionTitle: string, line: string): string {
  return `tbl:${shortDigest(sectionTitle)}:${shortDigest(line)}`;
}

function tableSectionTitle(section: string): { title: string; body: string } {
  const nl = section.indexOf('\n');
  return nl >= 0
    ? { title: section.slice(0, nl).trim(), body: section.slice(nl + 1) }
    : { title: section.trim(), body: '' };
}

function rubyArchiveEntriesOf(book: Lorebook | null | undefined): Array<{ token: string; text: string }> {
  if (!book || book.entries.length === 0) return [];
  return book.entries
    .filter((e) => e.enabled && e.content.trim())
    .slice(0, 8)
    .map((e) => {
      const text = `### ${e.comment}\n${e.content.slice(0, 800)}`;
      return { token: `ruby:${e.uid}#${shortDigest(text)}`, text };
    });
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
 * Structured full-text blocks for the entries the same keyword scan the writer uses would activate
 * for these messages (constants plus matches), capped per entry and in total.
 */
export function buildPlannerMatchedLoreEntries(
  books: ReadonlyArray<Lorebook | null | undefined>,
  scanMessages: ReadonlyArray<string>,
  index: PlannerLoreIndex,
): { entries: PlannerMatchedLoreEntry[]; skipped: number } {
  const usable = books.filter((b): b is Lorebook => Boolean(b));
  if (usable.length === 0 || index.total === 0) return { entries: [], skipped: 0 };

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

  const entries: PlannerMatchedLoreEntry[] = [];
  let used = 0;
  let skipped = 0;
  for (const item of active) {
    const id = idByKey.get(`${item.bookId}:${item.entry.uid}`);
    if (!id) continue;
    const body = item.entry.content.trim().slice(0, LORE_MATCHED_MAX_ENTRY_CHARS);
    const text = `### ${id} ${item.entry.comment.trim() || '未命名词条'}${item.entry.constant ? '（常驻）' : ''}\n${body}`;
    if (used + text.length > LORE_MATCHED_MAX_CHARS) {
      skipped += 1;
      continue;
    }
    used += text.length;
    entries.push({ id, text, token: `${item.bookId}:${item.entry.uid}#${shortDigest(text)}` });
  }
  return { entries, skipped };
}

/** Joins matched-lore blocks into the text a full (fresh planner) task prompt shows. */
export function formatPlannerMatchedLoreBlocks(
  entries: ReadonlyArray<PlannerMatchedLoreEntry>,
  skipped = 0,
): string {
  const sections = entries.map((e) => e.text);
  if (skipped > 0) sections.push(`（另有 ${skipped} 条命中词条因长度上限未展开，见索引）`);
  return sections.join('\n\n');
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
  const { entries, skipped } = buildPlannerMatchedLoreEntries(books, scanMessages, index);
  return formatPlannerMatchedLoreBlocks(entries, skipped);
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
  /** Structured matched-lore blocks (enables cross-turn dedupe for a reused planner) */
  matchedLoreEntries?: PlannerMatchedLoreEntry[];
  /** TableDB overview split into its 【…】 sections (enables row-level dedupe) */
  tableDbSections?: string[];
  /** Set for a reused planner: render only what changed since its previous task */
  incremental?: PlannerIncrementalState;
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
    matchedLoreEntries,
    tableDbSections,
    incremental,
  } = params;

  const charName = card?.name || '角色';
  const hasLoreIndex = Boolean(loreIndexText && loreIndexText.trim());
  const loreIndexDigest = hasLoreIndex ? shortDigest(loreIndexText!.trim()) : '';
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

  const renderTurnLines = (slice: ReadonlyArray<StoryTurn>): string[] => {
    const lines: string[] = [];
    for (const t of slice) {
      const parts: string[] = [];
      if (t.userMessage?.trim()) {
        parts.push(`【${userName || 'User'}】${cleanAnalyzerBodyText(t.userMessage)}`);
      }
      const ai = cleanAnalyzerBodyText(extractAnalyzerBodyContent(t.narrative || ''));
      if (ai) {
        parts.push(`【${charName}】${ai.slice(0, 1200)}`);
      }
      if (parts.length > 0) {
        lines.push(`--- Turn #${t.index} ---\n${parts.join('\n')}`);
      }
    }
    return lines;
  };

  const sections = tableDbSections && tableDbSections.length > 0
    ? tableDbSections
    : tableDbOverview ? [tableDbOverview] : [];
  const rubyEntries = rubyArchiveEntriesOf(rubyArchiveLorebook);
  const liveStateLines = liveState
    ? [
        liveState.timeOfDay ? `时间: ${liveState.timeOfDay}` : '',
        liveState.location ? `地点: ${liveState.location}` : '',
        liveState.mood ? `情绪: ${liveState.mood}` : '',
        liveState.outfit ? `着装: ${liveState.outfit}` : '',
        liveState.activeGoals?.length ? `目标: ${liveState.activeGoals.join('；')}` : '',
      ].filter(Boolean)
    : [];

  const digests: Record<string, string> = { ...(incremental?.digests ?? {}) };
  if (hasLoreIndex) digests.index = loreIndexDigest;
  const lastTurnIndex = turns.length > 0
    ? turns[turns.length - 1].index
    : incremental?.lastTurnIndex ?? 0;
  const seen = new Set<string>(incremental?.seenEntries ?? []);
  const addSeen = (token: string) => { seen.add(token); };
  const addTableLines = (onlyFreshOf?: ReadonlySet<string>): Array<{ title: string; lines: string[] }> => {
    const changed: Array<{ title: string; lines: string[] }> = [];
    for (const section of sections) {
      const { title, body } = tableSectionTitle(section);
      if (!title) continue;
      const freshLines: string[] = [];
      for (const raw of body.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const token = tableLineToken(title, line);
        if (!onlyFreshOf || !onlyFreshOf.has(token)) freshLines.push(line);
        addSeen(token);
      }
      if (onlyFreshOf && freshLines.length > 0) changed.push({ title, lines: freshLines });
      else if (onlyFreshOf) changed.push({ title, lines: [] });
    }
    return changed;
  };
  const renderRuby = (onlyFreshOf?: ReadonlySet<string>): string[] => {
    const fresh: string[] = [];
    for (const entry of rubyEntries) {
      if (!onlyFreshOf || !onlyFreshOf.has(entry.token)) fresh.push(entry.text);
      addSeen(entry.token);
    }
    return fresh;
  };
  const finishState = (): PlannerPromptState => ({
    digests,
    seenEntries: Array.from(seen),
    lastTurnIndex,
  });

  // ---- incremental task for a reused planner: only what changed since its previous task ----
  if (incremental) {
    const prevSeen = new Set(incremental.seenEntries ?? []);
    const parts: string[] = [
      '【本轮增量任务】\n这是你的本轮任务增量：下面只列出与上一条任务相比新增或变化的部分；未列出的内容（角色基础信息、未变化的世界书索引、已读词条、未变化的表与档案、此前楼层）与上一条任务一致，仍然有效。',
    ];
    if (hasLoreIndex && incremental.digests?.index !== loreIndexDigest) {
      parts.push(
        `【世界书索引（已更新；全部启用词条的标题与关键词；未读全文）】\n${loreIndexText!.trim()}\n` +
          `（未命中的其余词条仍只提供索引：若本轮需要其中某条的设定、角色、地点或线索登场或被引用，请在输出末尾加 \`<lore>L003, L017</lore>\` 点名，最多 ${PLANNER_LORE_MAX_PROMOTIONS} 条；只写方向，不要编造其中细节。）`,
      );
    }
    if (matchedLoreEntries && matchedLoreEntries.length > 0) {
      const freshEntries = matchedLoreEntries.filter((e) => !prevSeen.has(e.token));
      for (const e of matchedLoreEntries) addSeen(e.token);
      if (freshEntries.length > 0) {
        parts.push(`【本轮新增或变化的已命中世界书词条（全文）】\n${freshEntries.map((e) => e.text).join('\n\n')}`);
      }
    } else if (loreMatchedText && loreMatchedText.trim()) {
      parts.push(`【本轮已命中的世界书词条（全文）】\n${loreMatchedText.trim()}`);
    }
    if (liveStateLines.length > 0) {
      parts.push(`【实时状态】\n${liveStateLines.join(' | ')}`);
    }
    if (config.includeTableDbContext && sections.length > 0) {
      for (const { title, lines } of addTableLines(prevSeen)) {
        if (lines.length > 0) parts.push(`${title}（仅新增或变化的行）\n${lines.join('\n')}`);
      }
    }
    const freshArchive = renderRuby(prevSeen);
    if (freshArchive.length > 0) {
      parts.push(`【动态角色/剧情档案（新增或更新）】\n${freshArchive.join('\n\n')}`);
    }
    const newTurns = turns.filter((t) => t.index > incremental.lastTurnIndex).slice(-config.contextTurns);
    const newLines = renderTurnLines(newTurns);
    if (newLines.length > 0) {
      parts.push(`【近期剧情（新增 ${newTurns.length} 轮）】\n${newLines.join('\n\n')}`);
    }
    parts.push(`【本轮玩家输入】\n${userInput}`);
    parts.push(
      `请输出本轮 \`<plot>...</plot>\` 推进提纲（及必要时的 \`<recall>...</recall>\`${hasLoreIndex ? '、`<lore>L00x</lore>`' : ''}）：`,
    );
    return {
      systemPrompt: [
        '[System Rule]',
        '本轮前置剧情规划（增量任务）：沿用此前已给出的输出规范——只输出 `<plot>...</plot>` 推进提纲（180-450 字），必要时附 `<recall>…</recall>` / `<lore>…</lore>`，不写正文、不续写场景；以下是本轮新增或变化的信息。',
      ].join('\n'),
      userPrompt: parts.join('\n\n'),
      state: finishState(),
    };
  }

  // ---- full task (fresh planner / external API / direct callers) ----------------------------
  const recentLines = renderTurnLines(turns.slice(-config.contextTurns));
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

  if (liveStateLines.length > 0) {
    userParts.push(`【实时状态】\n${liveStateLines.join(' | ')}`);
  }

  if (tableDbOverview && config.includeTableDbContext) {
    userParts.push(`【结构化记忆数据库视图】\n${tableDbOverview}`);
  }

  if (rubyEntries.length > 0) {
    userParts.push(`【动态角色/剧情档案】\n${rubyEntries.map((e) => e.text).join('\n\n')}`);
  }

  if (recentLines.length > 0) {
    userParts.push(`【近期剧情（最近 ${recentLines.length} 轮）】\n${recentLines.join('\n\n')}`);
  }

  userParts.push(`【本轮玩家输入】\n${userInput}`);
  userParts.push(
    `请输出本轮 \`<plot>...</plot>\` 推进提纲（及必要时的 \`<recall>...</recall>\`${hasLoreIndex ? '、`<lore>L00x</lore>`' : ''}）：`,
  );

  // Record what this full task showed so the next task of the same lease can be incremental.
  if (matchedLoreEntries) for (const e of matchedLoreEntries) addSeen(e.token);
  if (config.includeTableDbContext) addTableLines();
  renderRuby();

  return {
    systemPrompt,
    userPrompt: userParts.join('\n\n'),
    state: finishState(),
  };
}
