import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readUserPersonas } from './user-personas.js';
import {
  addCardMediaOrigins,
  extractOriginsFromText,
  extractTavernHelperScripts,
  mergeTavernHelperScripts,
} from './card-parser.js';
import {
  checkRemoteExtensionUpdate,
  downloadExtensionPayloadFromUrl,
  EXT_MAX_ARCHIVE_BYTES,
  extractGitRepoFromHomePage,
  extractZipBufferSafe,
  scopeExtensionArchiveEntries,
  type ExtensionInstallOptions,
} from './ext-installer.js';
import {
  createDefaultConfig,
  createDefaultState,
  type CharacterCard,
  type ImBridgeRuntimeState,
  type ImBridgeSecrets,
  type Lorebook,
  type ManagedExtensionInfo,
  type ManagedExtensionSourceMeta,
  type ManagedExtensionUpdateCheck,
  type PendingForkContext,
  type PeriodicAnalyzerSecrets,
  type Preset,
  type RegexScript,
  type SessionRuntime,
  type SessionSnapshot,
  type StoryDirectorState,
  type TavernConfig,
  type TavernHelperScript,
} from './types.js';
import type { StoryAnalyzerState } from './analyzer-engine.js';
import type { RewriteDocument } from './rewrite-engine.js';
import type { StoryTableDatabaseState } from './table-db-types.js';

export class ManagedExtensionPathTraversalError extends Error {
  readonly statusCode = 400;
  constructor(message = '非法扩展资源路径（禁止路径穿越）') {
    super(message);
    this.name = 'ManagedExtensionPathTraversalError';
  }
}

const MANAGED_EXT_SOURCE_FILE = '.tavern-source.json';

const MANAGED_EXT_TEXT_MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
};

const MANAGED_EXT_BINARY_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
};

function sanitizeManifestHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export const DEFAULT_PLUGIN_DATA_DIR = path.join(
  os.homedir(),
  '.gemini',
  'antigravity',
  'plugin_data',
  'tavern-in-agy',
);

const LEGACY_INSTALL_DATA_DIR = path.join(
  os.homedir(),
  '.gemini',
  'config',
  'plugins',
  'tavern-in-agy',
  'data',
);

// Stored OUTSIDE the installed program directory so atomic directory-swap updates never strand it.
const RUNTIME_DATA_DIR_POINTER = path.join(DEFAULT_PLUGIN_DATA_DIR, '.runtime-data-dir');
const LEGACY_INSTALL_DIR_POINTER = path.join(
  os.homedir(),
  '.gemini',
  'config',
  'plugins',
  'tavern-in-agy',
  '.runtime-data-dir',
);

function hasLegacyStoreData(dir: string): boolean {
  try {
    if (!fs.existsSync(dir)) return false;
    return (
      fs.existsSync(path.join(dir, 'config.json')) ||
      fs.existsSync(path.join(dir, 'cards')) ||
      fs.existsSync(path.join(dir, 'stories'))
    );
  } catch {
    return false;
  }
}

export function resolveDataDir(override?: string): string {
  if (override) return path.resolve(override);
  if (process.env.TAVERN_DATA_DIR) return path.resolve(process.env.TAVERN_DATA_DIR);
  if (process.env.PLUGIN_DATA) return path.resolve(process.env.PLUGIN_DATA);
  if (!process.env.VITEST) {
    for (const pointerPath of [RUNTIME_DATA_DIR_POINTER, LEGACY_INSTALL_DIR_POINTER]) {
      if (!fs.existsSync(pointerPath)) continue;
      try {
        const pointed = fs.readFileSync(pointerPath, 'utf8').trim();
        if (pointed) {
          ensureDir(pointed);
          return path.resolve(pointed);
        }
      } catch {
        // try next pointer candidate
      }
    }
  }
  // Continue using legacy install-dir data only when it already holds real user data
  // (the lifecycle installer migrates it to DEFAULT_PLUGIN_DATA_DIR before swapping).
  if (!process.env.VITEST && hasLegacyStoreData(LEGACY_INSTALL_DATA_DIR)) {
    return path.resolve(LEGACY_INSTALL_DATA_DIR);
  }
  return path.resolve(DEFAULT_PLUGIN_DATA_DIR);
}

/**
 * Publishes the active plugin data directory path so detached plugin sidecars
 * (which do not always inherit PLUGIN_DATA) resolve the exact same store as MCP & hooks.
 */
export function publishRuntimeDataDirPointer(dataDir: string): void {
  if (process.env.VITEST) return;
  try {
    const resolved = path.resolve(dataDir);
    for (const pointerPath of [RUNTIME_DATA_DIR_POINTER, LEGACY_INSTALL_DIR_POINTER]) {
      try {
        if (fs.existsSync(pointerPath) && fs.readFileSync(pointerPath, 'utf8').trim() === resolved) continue;
        ensureDir(path.dirname(pointerPath));
        const tmp = `${pointerPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, resolved + '\n', 'utf8');
        renameWithRetry(tmp, pointerPath);
      } catch {
        // best-effort for individual pointer location
      }
    }
  } catch {
    // non-fatal best-effort hint for sidecar discovery
  }
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback spin for environments without SharedArrayBuffer
    }
  }
}

/**
 * Windows-safe atomic rename with brief retry backoff on transient EPERM/EACCES/EBUSY
 * caused by concurrent MCP/hook processes or antivirus/indexer locks, plus guaranteed `.tmp` cleanup.
 */
export function renameWithRetry(tmpPath: string, filePath: string, maxAttempts = 6): void {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        sleepSync(12 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  const tmpPath = `${filePath}.${nonce}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  renameWithRetry(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')) as T;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (attempt < 3 && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || err instanceof SyntaxError)) {
        sleepSync(10 * (attempt + 1));
        continue;
      }
      return null;
    }
  }
  return null;
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
}

function hydrateLegacyCardHelperScripts(card: CharacterCard): CharacterCard {
  const ext = card.customExtensions;
  if (!ext || typeof ext !== 'object') return card;
  const legacyKeys = ['TavernHelper', 'TavernHelper_scripts', 'tavern_helper_scripts'] as const;
  const legacyRaw = legacyKeys
    .map((key) => ext[key])
    .filter((entry) => entry !== undefined);
  if (legacyRaw.length === 0) return card;

  const extraOrigins = new Set<string>(card.resourceOrigins ?? []);
  const extracted = legacyRaw.flatMap((entry) => extractTavernHelperScripts(entry, extraOrigins));
  const cleanedEntries = Object.entries(ext).filter(
    ([key]) =>
      key !== 'TavernHelper' &&
      key !== 'TavernHelper_scripts' &&
      key !== 'tavern_helper_scripts',
  );
  const nextCustomExtensions =
    cleanedEntries.length > 0 ? Object.fromEntries(cleanedEntries) : undefined;
  const mergedScripts =
    extracted.length > 0
      ? mergeTavernHelperScripts(card.tavernHelperScripts, extracted)
      : card.tavernHelperScripts;
  const nextOrigins = extraOrigins.size > 0 ? Array.from(extraOrigins) : card.resourceOrigins;
  return {
    ...card,
    tavernHelperScripts: mergedScripts && mergedScripts.length > 0 ? mergedScripts : card.tavernHelperScripts,
    customExtensions: nextCustomExtensions,
    ...(nextOrigins ? { resourceOrigins: nextOrigins } : {}),
  };
}

const CARD_INDEX_VERSION = 1;
const CARD_INDEX_FILENAME = '.card-index.json';

export interface CardSummaryRecord {
  id: string;
  name: string;
  scenarioPreview: string;
  tags: string[];
  avatar?: string;
  avatarSize: number;
  hasEmbeddedLorebook: boolean;
  embeddedLorebookName?: string;
  charWorldbookName?: string;
  embeddedLorebookCount: number;
  hasFrontendHtml: boolean;
  hasHelperScripts: boolean;
  importedAt: string;
  /** Complete deduplicated CSP resource origins derived identically to collectDynamicResourceDomains(). */
  allResourceOrigins: string[];
}

interface CardIndexDiskEntry {
  mtimeMs: number;
  size: number;
  summary: CardSummaryRecord;
}

interface CardIndexDiskFile {
  version: number;
  entries: Record<string, CardIndexDiskEntry>;
}

function addValidatedOriginToSet(rawOrigin: string, origins: Set<string>): void {
  if (!rawOrigin || rawOrigin.includes('..')) return;
  try {
    const u = new URL(rawOrigin);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') && !/^\.|\.$/.test(u.hostname)) {
      origins.add(u.origin);
    }
  } catch {
    // skip invalid origin
  }
}

function buildCardSummaryRecord(card: CharacterCard): CardSummaryRecord {
  const origins = new Set<string>();
  if (Array.isArray(card.resourceOrigins)) {
    if (card.customExtensions) {
      addCardMediaOrigins(undefined, card.customExtensions, origins);
    }
    for (const o of card.resourceOrigins) {
      addValidatedOriginToSet(o, origins);
    }
  } else {
    addCardMediaOrigins(card.embeddedLorebook, card.customExtensions, origins);
    for (const script of card.regexScripts ?? []) {
      if (script.replaceString) extractOriginsFromText(script.replaceString, origins);
    }
  }
  for (const helper of card.tavernHelperScripts ?? []) {
    if (helper.content) extractOriginsFromText(helper.content, origins);
  }

  return {
    id: card.id,
    name: card.name,
    scenarioPreview: typeof card.scenario === 'string' ? card.scenario.slice(0, 120) : '',
    tags: Array.isArray(card.tags) ? card.tags : [],
    avatar: card.avatar,
    avatarSize: typeof card.avatarDataUrl === 'string' ? card.avatarDataUrl.length : 0,
    hasEmbeddedLorebook: Boolean(card.embeddedLorebook),
    embeddedLorebookName: card.embeddedLorebook?.name,
    charWorldbookName:
      (typeof card.customExtensions?.world === 'string' && card.customExtensions.world) ||
      card.embeddedLorebook?.name,
    embeddedLorebookCount: Array.isArray(card.embeddedLorebook?.entries) ? card.embeddedLorebook.entries.length : 0,
    hasFrontendHtml: Boolean(
      card.regexScripts?.some(
        (r) => !r.disabled && typeof r.replaceString === 'string' && /<!doctype|<html|<style|<div|<script/i.test(r.replaceString),
      ),
    ),
    hasHelperScripts: Boolean(card.tavernHelperScripts?.some((s) => s.enabled)),
    importedAt: card.importedAt,
    allResourceOrigins: Array.from(origins),
  };
}

export class TavernStorage {
  readonly rootDir: string;
  private readonly jsonCache = new Map<string, { mtimeMs: number; size: number; data: unknown }>();

  constructor(dataDir?: string) {
    this.rootDir = resolveDataDir(dataDir);
    ensureDir(this.rootDir);
  }

  private subPath(...parts: string[]): string {
    return path.join(this.rootDir, ...parts);
  }

  /**
   * Stat-validated in-memory JSON cache: avoids re-reading & re-parsing large card/preset
   * JSON files on every UI poll while automatically invalidating whenever mtimeMs or size changes.
   */
  private readJsonCached<T>(filePath: string): T | null {
    try {
      const st = fs.statSync(filePath);
      const hit = this.jsonCache.get(filePath);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
        return hit.data as T;
      }
      const parsed = readJsonSafe<T>(filePath);
      if (parsed !== null) {
        this.jsonCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, data: parsed });
      } else {
        this.jsonCache.delete(filePath);
      }
      return parsed;
    } catch {
      this.jsonCache.delete(filePath);
      return null;
    }
  }

  private invalidateCache(filePath: string): void {
    this.jsonCache.delete(filePath);
  }

  // --- Config ---
  getConfig(): TavernConfig {
    const saved = readJsonSafe<Partial<TavernConfig>>(this.subPath('config.json'));
    return { ...createDefaultConfig(), ...(saved ?? {}) };
  }

  saveConfig(patch: Partial<TavernConfig>): TavernConfig {
    const merged = { ...this.getConfig(), ...patch };
    if (merged.userPersonas && !patch.userPersonas && (patch.userName !== undefined || patch.userPersona !== undefined)) {
      // A legacy caller updated only the scalar projection; keep its selected profile in sync.
      merged.userPersonas = readUserPersonas(merged);
    }
    writeJsonAtomic(this.subPath('config.json'), merged);
    return merged;
  }

  // --- Global Regex Scripts ---
  getGlobalRegexScripts(): RegexScript[] {
    const scripts = this.readJsonCached<RegexScript[]>(this.subPath('global-regex.json'));
    return Array.isArray(scripts) ? [...scripts] : [];
  }

  saveGlobalRegexScripts(scripts: RegexScript[]): void {
    const filePath = this.subPath('global-regex.json');
    try {
      writeJsonAtomic(filePath, scripts);
    } finally {
      this.invalidateCache(filePath);
    }
  }

  // --- Global TavernHelper Scripts ---
  getGlobalHelperScripts(): TavernHelperScript[] {
    const scripts = this.readJsonCached<TavernHelperScript[]>(this.subPath('global-helper-scripts.json'));
    return Array.isArray(scripts) ? [...scripts] : [];
  }

  saveGlobalHelperScripts(scripts: TavernHelperScript[]): void {
    const filePath = this.subPath('global-helper-scripts.json');
    try {
      writeJsonAtomic(filePath, scripts);
    } finally {
      this.invalidateCache(filePath);
    }
  }

  // --- Character Cards ---
  private loadCardIndexEntries(): Record<string, CardIndexDiskEntry> {
    const indexPath = this.subPath(CARD_INDEX_FILENAME);
    const disk = this.readJsonCached<CardIndexDiskFile>(indexPath);
    if (disk && disk.version === CARD_INDEX_VERSION && disk.entries && typeof disk.entries === 'object') {
      return { ...disk.entries };
    }
    return {};
  }

  private persistCardIndexEntries(entries: Record<string, CardIndexDiskEntry>): void {
    const indexPath = this.subPath(CARD_INDEX_FILENAME);
    try {
      const payload: CardIndexDiskFile = { version: CARD_INDEX_VERSION, entries };
      writeJsonAtomic(indexPath, payload);
    } catch {
      // Best-effort cache write; never fail reads on read-only or transient disk errors.
    } finally {
      this.invalidateCache(indexPath);
    }
  }

  /**
   * Returns lightweight metadata + CSP origins for every card using a stat-validated disk index
   * (`.card-index.json`). Unchanged multi-MB card JSON files are skipped on cold start; any file
   * whose `mtimeMs` or `size` differs transparently falls back to full JSON parsing.
   */
  listCardSummaries(): CardSummaryRecord[] {
    const dir = this.subPath('cards');
    if (!fs.existsSync(dir)) return [];
    const indexEntries = this.loadCardIndexEntries();
    const nextEntries: Record<string, CardIndexDiskEntry> = {};
    const results: CardSummaryRecord[] = [];
    let dirty = false;

    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const filePath = path.join(dir, file);
      let st: fs.Stats;
      try {
        st = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;

      const hit = indexEntries[file];
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.summary?.id) {
        nextEntries[file] = hit;
        results.push(hit.summary);
        continue;
      }

      const raw = this.readJsonCached<CharacterCard>(filePath);
      if (!raw) continue;
      const card = hydrateLegacyCardHelperScripts(raw);
      const summary = buildCardSummaryRecord(card);
      nextEntries[file] = { mtimeMs: st.mtimeMs, size: st.size, summary };
      results.push(summary);
      dirty = true;
    }

    if (!dirty && Object.keys(indexEntries).length !== Object.keys(nextEntries).length) {
      dirty = true;
    }
    if (dirty) {
      this.persistCardIndexEntries(nextEntries);
    }
    return results;
  }

  listCards(): CharacterCard[] {
    return this.listCollection<CharacterCard>('cards').map(hydrateLegacyCardHelperScripts);
  }

  getCard(id: string): CharacterCard | null {
    const card = this.readJsonCached<CharacterCard>(this.subPath('cards', `${safeId(id)}.json`));
    return card ? hydrateLegacyCardHelperScripts(card) : null;
  }

  saveCard(card: CharacterCard): CharacterCard {
    const file = `${safeId(card.id)}.json`;
    const p = this.subPath('cards', file);
    try {
      writeJsonAtomic(p, card);
    } finally {
      this.invalidateCache(p);
    }
    try {
      const st = fs.statSync(p);
      const hydrated = hydrateLegacyCardHelperScripts(card);
      const entries = { ...this.loadCardIndexEntries() };
      entries[file] = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        summary: buildCardSummaryRecord(hydrated),
      };
      this.persistCardIndexEntries(entries);
    } catch {
      // ignore index refresh failure; next listCardSummaries() will stat-validate and rebuild
    }
    return card;
  }

  private readCardFavoriteIds(): string[] {
    const stored = this.readJsonCached<unknown>(this.subPath('card-favorites.json'));
    return Array.isArray(stored)
      ? [...new Set(stored.filter((item): item is string => typeof item === 'string'))]
      : [];
  }

  private writeCardFavoriteIds(ids: string[]): void {
    const p = this.subPath('card-favorites.json');
    try {
      writeJsonAtomic(p, ids);
    } finally {
      this.invalidateCache(p);
    }
  }

  listCardFavoriteIds(): string[] {
    return this.readCardFavoriteIds().filter((id) => this.getCard(id)?.id === id);
  }

  setCardFavorite(id: string, favorite: boolean): string[] {
    if (this.getCard(id)?.id !== id) throw new Error('该角色卡已不存在');
    const ids = this.listCardFavoriteIds();
    if (ids.includes(id) === favorite) return ids;
    const next = favorite ? [...ids, id] : ids.filter((entry) => entry !== id);
    this.writeCardFavoriteIds(next);
    return next;
  }

  deleteCard(id: string): boolean {
    const file = `${safeId(id)}.json`;
    const p = this.subPath('cards', file);
    if (!fs.existsSync(p)) return false;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
    const entries = this.loadCardIndexEntries();
    if (file in entries) {
      const next = { ...entries };
      delete next[file];
      this.persistCardIndexEntries(next);
    }
    const cfg = this.getConfig();
    const cfgPatch: Partial<TavernConfig> = {};
    if (cfg.activeCardId === id) {
      cfgPatch.activeCardId = null;
    }
    if (cfg.activeChatSlots && id in cfg.activeChatSlots) {
      const nextSlots = { ...cfg.activeChatSlots };
      delete nextSlots[id];
      cfgPatch.activeChatSlots = nextSlots;
    }
    if (Object.keys(cfgPatch).length > 0) {
      this.saveConfig(cfgPatch);
    }
    const favorites = this.readCardFavoriteIds();
    if (favorites.includes(id)) {
      try {
        this.writeCardFavoriteIds(favorites.filter((entry) => entry !== id));
      } catch {
        // A deleted card is excluded from the shelf even if its preference cannot be cleared yet.
      }
    }
    const pendingFork = this.peekPendingFork();
    if (pendingFork?.cardId === id) {
      this.consumePendingFork();
    }
    // Cascade-remove all per-playthrough artifacts belonging to this card (default + extra slots).
    this.deleteCardScopedFiles('stories', '.jsonl', id);
    this.deleteCardScopedFiles('stories', '.jsonl.swipes', id);
    this.deleteCardScopedFiles('chat-lorebooks', '.json', id);
    this.deleteCardScopedFiles('analyzer-state', '.json', id);
    this.deleteCardScopedFiles('director', '.json', id);
    this.deleteCardScopedFiles('table-db', '.json', id);
    this.pruneCardSessionData(id);
    return true;
  }

  private matchesCardStoryKey(storyKey: string, cardId: string): boolean {
    return storyKey === cardId || storyKey.startsWith(`${cardId}__slot_`);
  }

  private deleteCardScopedFiles(folder: string, ext: string, cardId: string): number {
    const dir = this.subPath(folder);
    if (!fs.existsSync(dir)) return 0;
    const safeCard = safeId(cardId);
    const exactName = `${safeCard}${ext}`;
    const slotPrefix = `${safeCard}__slot_`;
    let removed = 0;
    for (const file of fs.readdirSync(dir)) {
      if (file !== exactName && !(file.startsWith(slotPrefix) && file.endsWith(ext))) continue;
      const fp = path.join(dir, file);
      try {
        if (fs.statSync(fp).isFile()) {
          fs.unlinkSync(fp);
          removed += 1;
        }
      } finally {
        this.invalidateCache(fp);
      }
    }
    return removed;
  }

  private pruneCardSessionData(cardId: string): void {
    const sessionPath = this.subPath('sessions', 'default.json');
    if (!fs.existsSync(sessionPath)) return;
    const session = this.getSession('default');
    let dirty = false;
    const scoped = session.scopedVariables;
    if (scoped) {
      if (scoped.characterByCardId && cardId in scoped.characterByCardId) {
        delete scoped.characterByCardId[cardId];
        dirty = true;
      }
      for (const bucket of [scoped.chatByStoryKey, scoped.scriptByStoryKey]) {
        if (!bucket) continue;
        for (const key of Object.keys(bucket)) {
          if (this.matchesCardStoryKey(key, cardId)) {
            delete bucket[key];
            dirty = true;
          }
        }
      }
    }
    if (session.writerLease?.storyKey && this.matchesCardStoryKey(session.writerLease.storyKey, cardId)) {
      session.writerLease = undefined;
      dirty = true;
    }
    if (session.plannerLease?.storyKey && this.matchesCardStoryKey(session.plannerLease.storyKey, cardId)) {
      session.plannerLease = undefined;
      dirty = true;
    }
    if (Array.isArray(session.pendingAnalyzerQueue) && session.pendingAnalyzerQueue.length > 0) {
      const kept = session.pendingAnalyzerQueue.filter((job) => job.cardId !== cardId);
      if (kept.length !== session.pendingAnalyzerQueue.length) {
        session.pendingAnalyzerQueue = kept;
        dirty = true;
      }
    }
    if (dirty) {
      this.saveSession(session);
    }
  }

  // --- Presets ---
  listPresets(): Preset[] {
    return this.listCollection<Preset>('presets');
  }

  getPreset(id: string): Preset | null {
    return this.readJsonCached<Preset>(this.subPath('presets', `${safeId(id)}.json`));
  }

  savePreset(preset: Preset): Preset {
    const p = this.subPath('presets', `${safeId(preset.id)}.json`);
    try {
      writeJsonAtomic(p, preset);
    } finally {
      this.invalidateCache(p);
    }
    return preset;
  }

  deletePreset(id: string): boolean {
    const p = this.subPath('presets', `${safeId(id)}.json`);
    if (!fs.existsSync(p)) return false;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
    const cfg = this.getConfig();
    if (cfg.activePresetId === id) {
      this.saveConfig({ activePresetId: null });
    }
    return true;
  }

  // --- Lorebooks ---
  listLorebooks(): Lorebook[] {
    return this.listCollection<Lorebook>('lorebooks');
  }

  getLorebook(id: string): Lorebook | null {
    return this.readJsonCached<Lorebook>(this.subPath('lorebooks', `${safeId(id)}.json`));
  }

  saveLorebook(book: Lorebook): Lorebook {
    const p = this.subPath('lorebooks', `${safeId(book.id)}.json`);
    try {
      writeJsonAtomic(p, book);
    } finally {
      this.invalidateCache(p);
    }
    return book;
  }

  deleteLorebook(id: string): boolean {
    const p = this.subPath('lorebooks', `${safeId(id)}.json`);
    if (!fs.existsSync(p)) return false;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
    const cfg = this.getConfig();
    if (cfg.activeLorebookIds.includes(id)) {
      this.saveConfig({
        activeLorebookIds: cfg.activeLorebookIds.filter((x) => x !== id),
      });
    }
    return true;
  }

  // --- Session Runtime ---
  getSession(conversationId: string): SessionRuntime {
    const p = this.subPath('sessions', `${safeId(conversationId)}.json`);
    const existing = readJsonSafe<SessionRuntime>(p);
    if (existing) {
      return {
        ...existing,
        statData: existing.statData ?? {},
        state: { ...createDefaultState(), ...(existing.state ?? {}) },
      };
    }
    return {
      conversationId,
      turnCount: 0,
      lastUserInputHash: '',
      injectedLorebookTurns: {},
      lastStateInjectedHash: '',
      lastPostHistoryTurn: 0,
      recentMessages: [],
      variables: {},
      statData: {},
      state: createDefaultState(),
      latestOptions: [],
    };
  }

  saveSession(session: SessionRuntime): SessionRuntime {
    writeJsonAtomic(
      this.subPath('sessions', `${safeId(session.conversationId)}.json`),
      session,
    );
    return session;
  }

  // --- Snapshots ---
  listSnapshots(): SessionSnapshot[] {
    return this.listCollection<SessionSnapshot>('snapshots');
  }

  saveSnapshot(snapshot: SessionSnapshot): SessionSnapshot {
    writeJsonAtomic(this.subPath('snapshots', `${safeId(snapshot.id)}.json`), snapshot);
    return snapshot;
  }

  // --- Pending Branch Fork (consumed once on next SessionStart) ---
  setPendingFork(fork: PendingForkContext): void {
    writeJsonAtomic(this.subPath('pending-fork.json'), fork);
  }

  peekPendingFork(): PendingForkContext | null {
    return readJsonSafe<PendingForkContext>(this.subPath('pending-fork.json'));
  }

  consumePendingFork(): PendingForkContext | null {
    const p = this.subPath('pending-fork.json');
    const data = readJsonSafe<PendingForkContext>(p);
    if (data && fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
    return data;
  }

  // --- External IM Secrets (isolated from config.json & UI bootstrap payloads) ---
  getImSecrets(): ImBridgeSecrets {
    const saved = readJsonSafe<ImBridgeSecrets>(this.subPath('im-secrets.json'));
    return saved && typeof saved === 'object' ? saved : {};
  }

  saveImSecrets(patch: Partial<ImBridgeSecrets>): ImBridgeSecrets {
    const current = this.getImSecrets();
    const merged: ImBridgeSecrets = { ...current };
    if ('telegramBotToken' in patch) {
      const v = (patch.telegramBotToken ?? '').trim();
      if (v) merged.telegramBotToken = v;
      else delete merged.telegramBotToken;
    }
    if ('feishuAppSecret' in patch) {
      const v = (patch.feishuAppSecret ?? '').trim();
      if (v) merged.feishuAppSecret = v;
      else delete merged.feishuAppSecret;
    }
    if ('discordBotToken' in patch) {
      const v = (patch.discordBotToken ?? '').trim();
      if (v) merged.discordBotToken = v;
      else delete merged.discordBotToken;
    }
    if ('matrixAccessToken' in patch) {
      const v = (patch.matrixAccessToken ?? '').trim();
      if (v) merged.matrixAccessToken = v;
      else delete merged.matrixAccessToken;
    }
    const target = this.subPath('im-secrets.json');
    writeJsonAtomic(target, merged);
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      // chmod is best-effort on Windows
    }
    return merged;
  }

  // --- External IM Runtime State (heartbeats, dedupe, queue, delivery receipts) ---
  getImRuntime(): ImBridgeRuntimeState {
    const saved = readJsonSafe<ImBridgeRuntimeState>(this.subPath('im-runtime.json'));
    return saved && typeof saved === 'object' ? saved : {};
  }

  updateImRuntime(
    updater: (current: ImBridgeRuntimeState) => ImBridgeRuntimeState,
  ): ImBridgeRuntimeState {
    const next = updater(this.getImRuntime());
    writeJsonAtomic(this.subPath('im-runtime.json'), next);
    return next;
  }

  // --- Periodic Analyzer Secrets (isolated from config.json & UI bootstrap payloads) ---
  getAnalyzerSecrets(): PeriodicAnalyzerSecrets {
    const saved = readJsonSafe<PeriodicAnalyzerSecrets>(this.subPath('analyzer-secrets.json'));
    return saved && typeof saved === 'object' ? saved : {};
  }

  saveAnalyzerSecrets(patch: Partial<PeriodicAnalyzerSecrets>): PeriodicAnalyzerSecrets {
    const current = this.getAnalyzerSecrets();
    const merged: PeriodicAnalyzerSecrets = { ...current };
    if ('externalApiKey' in patch) {
      const v = (patch.externalApiKey ?? '').trim();
      if (v) merged.externalApiKey = v;
      else delete merged.externalApiKey;
    }
    const target = this.subPath('analyzer-secrets.json');
    writeJsonAtomic(target, merged);
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      // chmod is best-effort on Windows
    }
    return merged;
  }

  // --- Per-Playthrough Dynamic Analysis Lorebook (`chat-lorebooks/<storyKey>.json`) ---
  getChatAnalysisLorebook(storyKey: string): Lorebook | null {
    return this.readJsonCached<Lorebook>(this.subPath('chat-lorebooks', `${safeId(storyKey)}.json`));
  }

  saveChatAnalysisLorebook(storyKey: string, lorebook: Lorebook): Lorebook {
    const p = this.subPath('chat-lorebooks', `${safeId(storyKey)}.json`);
    try {
      writeJsonAtomic(p, lorebook);
    } finally {
      this.invalidateCache(p);
    }
    return lorebook;
  }

  deleteChatAnalysisLorebook(storyKey: string): void {
    const p = this.subPath('chat-lorebooks', `${safeId(storyKey)}.json`);
    if (!fs.existsSync(p)) return;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
  }

  // --- Per-Playthrough Analyzer Bookmarks, Snapshots & Logs (`analyzer-state/<storyKey>.json`) ---
  getStoryAnalyzerState(storyKey: string): StoryAnalyzerState | null {
    return this.readJsonCached<StoryAnalyzerState>(
      this.subPath('analyzer-state', `${safeId(storyKey)}.json`),
    );
  }

  saveStoryAnalyzerState(storyKey: string, state: StoryAnalyzerState): StoryAnalyzerState {
    const p = this.subPath('analyzer-state', `${safeId(storyKey)}.json`);
    try {
      writeJsonAtomic(p, state);
    } finally {
      this.invalidateCache(p);
    }
    return state;
  }

  deleteStoryAnalyzerState(storyKey: string): void {
    const p = this.subPath('analyzer-state', `${safeId(storyKey)}.json`);
    if (!fs.existsSync(p)) return;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
  }

  // --- Per-Playthrough Story Director state (`director/<storyKey>.json`) ---
  getStoryDirectorState(storyKey: string): StoryDirectorState | null {
    return this.readJsonCached<StoryDirectorState>(
      this.subPath('director', `${safeId(storyKey)}.json`),
    );
  }

  saveStoryDirectorState(storyKey: string, state: StoryDirectorState): StoryDirectorState {
    const p = this.subPath('director', `${safeId(storyKey)}.json`);
    try {
      writeJsonAtomic(p, state);
    } finally {
      this.invalidateCache(p);
    }
    return state;
  }

  deleteStoryDirectorState(storyKey: string): void {
    const p = this.subPath('director', `${safeId(storyKey)}.json`);
    if (!fs.existsSync(p)) return;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
  }

  // --- Per-Playthrough Structured Memory Database (`table-db/<storyKey>.json`) ---
  getStoryTableDatabase(storyKey: string): StoryTableDatabaseState | null {
    return this.readJsonCached<StoryTableDatabaseState>(
      this.subPath('table-db', `${safeId(storyKey)}.json`),
    );
  }

  saveStoryTableDatabase(
    storyKey: string,
    state: StoryTableDatabaseState,
  ): StoryTableDatabaseState {
    const p = this.subPath('table-db', `${safeId(storyKey)}.json`);
    try {
      writeJsonAtomic(p, state);
    } finally {
      this.invalidateCache(p);
    }
    return state;
  }

  deleteStoryTableDatabase(storyKey: string): void {
    const p = this.subPath('table-db', `${safeId(storyKey)}.json`);
    if (!fs.existsSync(p)) return;
    try {
      fs.unlinkSync(p);
    } finally {
      this.invalidateCache(p);
    }
  }

  // --- Persistent SillyTavern-compatible Extension Settings (`extension-settings.json`) ---
  getExtensionSettings(): Record<string, unknown> {
    const saved = this.readJsonCached<Record<string, unknown>>(this.subPath('extension-settings.json'));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
  }

  saveExtensionSettings(patch: Record<string, unknown>, replace = false): Record<string, unknown> {
    const filePath = this.subPath('extension-settings.json');
    const base = replace ? {} : this.getExtensionSettings();
    const next: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(patch)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    try {
      writeJsonAtomic(filePath, next);
    } finally {
      this.invalidateCache(filePath);
    }
    return next;
  }

  // --- Veridis-Rewrite Rules Document (`rewrite-rules.json`) ---
  getRewriteDocument(): RewriteDocument | null {
    const doc = this.readJsonCached<RewriteDocument>(this.subPath('rewrite-rules.json'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : null;
  }

  saveRewriteDocument(doc: RewriteDocument): RewriteDocument {
    const filePath = this.subPath('rewrite-rules.json');
    try {
      writeJsonAtomic(filePath, doc);
    } finally {
      this.invalidateCache(filePath);
    }
    return doc;
  }

  // --- Sandboxed User Media Storage (`user-media/<subdir>/<file>`) for ST /api/files & /api/images ---
  private resolveMediaPath(subdir: string, filename: string, ensure = true): string {
    const safeSub = String(subdir || '').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'files';
    const baseName = path
      .basename(String(filename || '').replace(/\\/g, '/'))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim();
    if (!baseName || baseName === '.' || baseName === '..') {
      throw new Error('无效的文件名');
    }
    const dir = this.subPath('user-media', safeSub);
    if (ensure) {
      ensureDir(dir);
    }
    return path.join(dir, baseName.slice(0, 140));
  }

  saveUserMedia(subdir: string, filename: string, content: Buffer): { relativePath: string; fullPath: string; bytes: number } {
    const fullPath = this.resolveMediaPath(subdir, filename, true);
    const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, content);
    renameWithRetry(tmpPath, fullPath);
    const safeSub = String(subdir || '').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'files';
    return {
      relativePath: `user/media/${safeSub}/${path.basename(fullPath)}`,
      fullPath,
      bytes: content.byteLength,
    };
  }

  deleteUserMedia(subdir: string, filename: string): boolean {
    const fullPath = this.resolveMediaPath(subdir, filename, false);
    if (!fs.existsSync(fullPath)) return false;
    fs.unlinkSync(fullPath);
    return true;
  }

  listUserMedia(subdir: string): Array<{ name: string; relativePath: string; sizeBytes: number; updatedAt: string }> {
    const safeSub = String(subdir || '').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'files';
    const dir = this.subPath('user-media', safeSub);
    if (!fs.existsSync(dir)) return [];
    let entries: string[];
    try {
      entries = fs.readdirSync(dir).sort();
    } catch {
      return [];
    }
    const resolvedDir = path.resolve(dir);
    const out: Array<{ name: string; relativePath: string; sizeBytes: number; updatedAt: string }> = [];
    for (const entry of entries) {
      if (!entry || entry === '.' || entry === '..' || entry.endsWith('.tmp')) continue;
      let fullPath: string;
      try {
        fullPath = this.resolveMediaPath(safeSub, entry, false);
      } catch {
        continue;
      }
      if (path.basename(fullPath) !== entry) continue;
      if (!path.resolve(fullPath).startsWith(resolvedDir + path.sep)) continue;
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile()) continue;
        out.push({
          name: entry,
          relativePath: `user/media/${safeSub}/${entry}`,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString(),
        });
      } catch {
        // skip concurrently removed or unreadable entry
      }
    }
    return out;
  }

  readUserMedia(subdir: string, filename: string): { buffer: Buffer; filename: string } | null {
    const raw = String(filename ?? '').trim();
    if (
      !raw ||
      raw === '.' ||
      raw === '..' ||
      raw.includes('/') ||
      raw.includes('\\') ||
      /[\x00-\x1f]/.test(raw)
    ) {
      throw new Error('无效的文件名');
    }
    const safeSub = String(subdir || '').replace(/[^a-zA-Z0-9_\-]/g, '_') || 'files';
    const resolvedDir = path.resolve(this.subPath('user-media', safeSub));
    const fullPath = this.resolveMediaPath(safeSub, raw, false);
    if (!path.resolve(fullPath).startsWith(resolvedDir + path.sep)) {
      throw new Error('无效的文件名');
    }
    if (!fs.existsSync(fullPath)) return null;
    try {
      const st = fs.statSync(fullPath);
      if (!st.isFile()) return null;
      return {
        buffer: fs.readFileSync(fullPath),
        filename: path.basename(fullPath),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * Computes a fast, deterministic stat-only fingerprint across root JSON configs,
   * `cards/`, `presets/`, `lorebooks/`, and `managed-extensions/` (including nested files)
   * using strictly `existsSync` + `readdirSync` + `statSync` (zero `readFileSync`, zero `JSON.parse`).
   */
  getAssetsFingerprint(): string {
    const parts: string[] = [];

    if (fs.existsSync(this.rootDir)) {
      try {
        for (const file of fs.readdirSync(this.rootDir).sort()) {
          if (!file.endsWith('.json') || file === 'im-runtime.json' || file === CARD_INDEX_FILENAME) continue;
          try {
            const st = fs.statSync(path.join(this.rootDir, file));
            if (st.isFile()) {
              parts.push(`root/${file}:${st.size}:${st.mtimeMs}`);
            }
          } catch {
            // ignore transient stat race
          }
        }
      } catch {
        // ignore unreadable rootDir
      }
    }

    for (const folder of ['cards', 'presets', 'lorebooks'] as const) {
      const dir = this.subPath(folder);
      if (!fs.existsSync(dir)) continue;
      let files: string[];
      try {
        files = fs.readdirSync(dir).sort();
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const st = fs.statSync(path.join(dir, file));
          if (st.isFile()) {
            parts.push(`${folder}/${file}:${st.size}:${st.mtimeMs}`);
          }
        } catch {
          // ignore transient stat race
        }
      }
    }

    const walkManagedExtDir = (absDir: string, relPrefix: string, depth: number): void => {
      if (depth > 6 || !fs.existsSync(absDir)) return;
      let names: string[];
      try {
        names = fs.readdirSync(absDir).sort();
      } catch {
        return;
      }
      for (const name of names) {
        if (
          !name ||
          name === '.' ||
          name === '..' ||
          name === '.git' ||
          name === 'node_modules' ||
          name.endsWith('.tmp') ||
          (depth === 0 && (name.startsWith('.tmp-') || name.startsWith('.bak-')))
        ) {
          continue;
        }
        const childAbs = path.join(absDir, name);
        const childRel = `${relPrefix}/${name}`;
        try {
          const st = fs.statSync(childAbs);
          if (st.isDirectory()) {
            walkManagedExtDir(childAbs, childRel, depth + 1);
          } else if (st.isFile()) {
            parts.push(`${childRel}:${st.size}:${st.mtimeMs}`);
          }
        } catch {
          // ignore transient stat race
        }
      }
    };
    walkManagedExtDir(this.subPath('managed-extensions'), 'managed-extensions', 0);

    return parts.join('|');
  }

  // --- Managed Native SillyTavern Third-Party Extensions (`managed-extensions/<id>/`) ---
  private static isPathInsideDir(baseDir: string, targetPath: string): boolean {
    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(targetPath);
    const rel = path.relative(resolvedBase, resolvedTarget);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  }

  private static isRealPathInsideDir(baseDir: string, targetPath: string): boolean {
    if (!TavernStorage.isPathInsideDir(baseDir, targetPath)) return false;
    try {
      const realBase = fs.realpathSync(baseDir);
      const realTarget = fs.realpathSync(targetPath);
      return TavernStorage.isPathInsideDir(realBase, realTarget);
    } catch {
      return false;
    }
  }

  private readonly managedExtScanCache = new Map<
    string,
    { stamp: string; cachedAt: number; moduleFiles: string[]; totalAssetBytes: number }
  >();
  private static readonly MANAGED_EXT_SCAN_CACHE_TTL_MS = 30_000;

  private getManagedExtensionScanStamp(extDir: string, dirMtimeMs: number): string {
    const statMtime = (p: string): number => {
      try {
        return fs.statSync(p).mtimeMs;
      } catch {
        return -1;
      }
    };
    return `${dirMtimeMs}:${statMtime(path.join(extDir, 'manifest.json'))}:${statMtime(path.join(extDir, MANAGED_EXT_SOURCE_FILE))}`;
  }

  private scanManagedExtensionFilesCached(
    extId: string,
    extDir: string,
    dirMtimeMs: number,
  ): { moduleFiles: string[]; totalAssetBytes: number } {
    const stamp = this.getManagedExtensionScanStamp(extDir, dirMtimeMs);
    const now = Date.now();
    const cached = this.managedExtScanCache.get(extId);
    if (
      cached &&
      cached.stamp === stamp &&
      now - cached.cachedAt < TavernStorage.MANAGED_EXT_SCAN_CACHE_TTL_MS
    ) {
      return { moduleFiles: cached.moduleFiles, totalAssetBytes: cached.totalAssetBytes };
    }
    const fresh = this.scanManagedExtensionFiles(extDir);
    this.managedExtScanCache.set(extId, { stamp, cachedAt: now, ...fresh });
    return fresh;
  }

  private scanManagedExtensionFiles(extDir: string): {
    moduleFiles: string[];
    totalAssetBytes: number;
  } {
    const moduleFiles: string[] = [];
    let totalAssetBytes = 0;

    const walk = (absDir: string, relPrefix: string) => {
      let names: string[];
      try {
        names = fs.readdirSync(absDir).sort();
      } catch {
        return;
      }
      for (const name of names) {
        if (
          !name ||
          name === '.' ||
          name === '..' ||
          name === '.git' ||
          name === '__MACOSX' ||
          name === 'node_modules' ||
          name === MANAGED_EXT_SOURCE_FILE
        ) {
          continue;
        }
        const absPath = path.join(absDir, name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(absPath);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;
        if (st.isDirectory()) {
          walk(absPath, relPath);
        } else if (st.isFile()) {
          if (relPath !== 'manifest.json') {
            totalAssetBytes += st.size;
          }
          if (/\.(?:js|mjs)$/i.test(name)) {
            moduleFiles.push(relPath);
          }
        }
      }
    };

    walk(extDir, '');
    return { moduleFiles, totalAssetBytes };
  }

  private readManagedExtensionSourceMeta(extDir: string): ManagedExtensionSourceMeta | null {
    return readJsonSafe<ManagedExtensionSourceMeta>(path.join(extDir, MANAGED_EXT_SOURCE_FILE));
  }

  listManagedExtensions(): ManagedExtensionInfo[] {
    const baseDir = this.subPath('managed-extensions');
    if (!fs.existsSync(baseDir)) return [];
    const cfgMap = this.getConfig().managedExtensions ?? {};
    const out: ManagedExtensionInfo[] = [];
    for (const entry of fs.readdirSync(baseDir).sort()) {
      if (!entry || entry === '.' || entry === '..' || entry.startsWith('.')) continue;
      const dir = path.resolve(baseDir, entry);
      if (!TavernStorage.isPathInsideDir(baseDir, dir)) continue;
      let dirStat: fs.Stats;
      try {
        dirStat = fs.lstatSync(dir);
      } catch {
        continue;
      }
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
      const manifest = readJsonSafe<Record<string, unknown>>(path.join(dir, 'manifest.json'));
      if (!manifest || typeof manifest.js !== 'string') continue;
      const jsClean = manifest.js.split('?')[0].replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
      if (!jsClean) continue;
      const jsPath = path.resolve(dir, jsClean);
      if (!TavernStorage.isRealPathInsideDir(dir, jsPath) || !fs.existsSync(jsPath) || !fs.statSync(jsPath).isFile()) {
        continue;
      }
      const cssClean =
        typeof manifest.css === 'string'
          ? manifest.css.split('?')[0].replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
          : undefined;
      const cssPath = cssClean ? path.resolve(dir, cssClean) : undefined;
      const validCss =
        cssClean &&
        cssPath &&
        TavernStorage.isRealPathInsideDir(dir, cssPath) &&
        fs.existsSync(cssPath) &&
        fs.statSync(cssPath).isFile()
          ? cssClean
          : undefined;

      const { moduleFiles, totalAssetBytes } = this.scanManagedExtensionFilesCached(
        entry,
        dir,
        dirStat.mtimeMs,
      );
      const fallbackBytes =
        fs.statSync(jsPath).size + (validCss && cssPath ? fs.statSync(cssPath).size : 0);
      const sizeBytes = totalAssetBytes > 0 ? totalAssetBytes : fallbackBytes;

      const homePage =
        sanitizeManifestHttpUrl(manifest.homePage) ?? sanitizeManifestHttpUrl(manifest.homepage);
      const sourceMeta = this.readManagedExtensionSourceMeta(dir);
      const isDirectUrlSource =
        sourceMeta?.sourceType === 'zip-url' || sourceMeta?.sourceType === 'js-url';
      const homeRepo = isDirectUrlSource ? null : extractGitRepoFromHomePage(homePage);
      const repoUrl = sourceMeta?.repoUrl || homeRepo?.repoUrl;
      const branch = sourceMeta?.branch || homeRepo?.branch;
      out.push({
        id: entry,
        displayName: String(manifest.display_name || entry),
        version: String(manifest.version || '1.0.0'),
        author: typeof manifest.author === 'string' ? manifest.author : undefined,
        description: typeof manifest.description === 'string' ? manifest.description : undefined,
        ...(homePage ? { homePage } : {}),
        jsFile: jsClean,
        cssFile: validCss,
        enabled: Boolean(cfgMap[entry]?.enabled),
        sizeBytes,
        moduleCount: Math.max(1, moduleFiles.length),
        ...(sourceMeta?.sourceType ? { sourceType: sourceMeta.sourceType } : {}),
        ...(repoUrl ? { repoUrl } : {}),
        ...(sourceMeta?.downloadUrl ? { downloadUrl: sourceMeta.downloadUrl } : {}),
        ...(branch ? { branch } : {}),
        ...(sourceMeta?.commitSha ? { commitSha: sourceMeta.commitSha } : {}),
        ...(sourceMeta?.installedAt ? { installedAt: sourceMeta.installedAt } : {}),
        ...(sourceMeta?.updatedAt ? { updatedAt: sourceMeta.updatedAt } : {}),
      });
    }
    return out;
  }

  getManagedExtensionAssets(id: string): { info: ManagedExtensionInfo; js: string; css: string } | null {
    const safeExtId = id.replace(/[^a-zA-Z0-9_\-\.]/g, '');
    if (!safeExtId || safeExtId.includes('..')) return null;
    const info = this.listManagedExtensions().find((item) => item.id === safeExtId);
    if (!info) return null;
    const dir = this.subPath('managed-extensions', safeExtId);
    const jsPath = path.resolve(dir, info.jsFile);
    if (!TavernStorage.isRealPathInsideDir(dir, jsPath)) return null;
    const js = fs.readFileSync(jsPath, 'utf8');
    let css = '';
    if (info.cssFile) {
      const cssPath = path.resolve(dir, info.cssFile);
      if (!TavernStorage.isRealPathInsideDir(dir, cssPath)) return null;
      css = fs.readFileSync(cssPath, 'utf8');
    }
    return { info, js, css };
  }

  getManagedExtensionModuleBundle(id: string): {
    info: ManagedExtensionInfo;
    entryJsFile: string;
    modules: Record<string, string>;
    css: string;
  } | null {
    const safeExtId = String(id || '').replace(/[^a-zA-Z0-9_\-\.]/g, '');
    if (!safeExtId || safeExtId !== id || safeExtId === '.' || safeExtId.includes('..')) {
      return null;
    }
    const info = this.listManagedExtensions().find((item) => item.id === safeExtId);
    if (!info) return null;
    const dir = path.resolve(this.subPath('managed-extensions', safeExtId));
    const { moduleFiles } = this.scanManagedExtensionFiles(dir);
    const modules: Record<string, string> = {};
    for (const rel of moduleFiles) {
      const abs = path.resolve(dir, rel);
      if (!TavernStorage.isRealPathInsideDir(dir, abs)) continue;
      modules[rel] = fs.readFileSync(abs, 'utf8');
    }
    const entryJsFile = info.jsFile.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
    if (!(entryJsFile in modules)) {
      const entryAbs = path.resolve(dir, entryJsFile);
      if (!TavernStorage.isRealPathInsideDir(dir, entryAbs) || !fs.existsSync(entryAbs)) return null;
      modules[entryJsFile] = fs.readFileSync(entryAbs, 'utf8');
    }
    let css = '';
    if (info.cssFile) {
      const cssPath = path.resolve(dir, info.cssFile);
      if (!TavernStorage.isRealPathInsideDir(dir, cssPath)) return null;
      css = fs.readFileSync(cssPath, 'utf8');
    }
    return { info, entryJsFile, modules, css };
  }

  readManagedExtensionStaticFile(
    id: string,
    relPath: string,
  ): { mimeType: string; encoding: 'utf8' | 'base64'; content: string } | null {
    const rawId = String(id ?? '').trim();
    if (
      !rawId ||
      rawId === '.' ||
      rawId === '..' ||
      rawId.includes('..') ||
      /[^a-zA-Z0-9_\-\.]/.test(rawId)
    ) {
      throw new ManagedExtensionPathTraversalError('非法扩展 ID');
    }

    const rawRel = String(relPath ?? '').trim();
    if (!rawRel) {
      throw new ManagedExtensionPathTraversalError('扩展资源相对路径不能为空');
    }
    const withoutQuery = rawRel.split(/[?#]/, 1)[0];
    if (
      !withoutQuery ||
      withoutQuery.includes('\\') ||
      /^[A-Za-z]:/.test(withoutQuery) ||
      withoutQuery.startsWith('/')
    ) {
      throw new ManagedExtensionPathTraversalError('非法扩展资源路径');
    }
    const rawSegments = withoutQuery.split('/');
    const segments: string[] = [];
    for (const rawSeg of rawSegments) {
      if (!rawSeg) {
        throw new ManagedExtensionPathTraversalError('非法扩展资源路径（禁止路径穿越）');
      }
      let seg: string;
      try {
        seg = decodeURIComponent(rawSeg);
      } catch {
        throw new ManagedExtensionPathTraversalError('扩展资源路径包含无效的 URL 编码');
      }
      if (
        !seg ||
        seg === '.' ||
        seg === '..' ||
        seg.includes('/') ||
        seg.includes('\\') ||
        /^[A-Za-z]:/.test(seg) ||
        /[\x00-\x1f]/.test(seg)
      ) {
        throw new ManagedExtensionPathTraversalError('非法扩展资源路径（禁止路径穿越）');
      }
      segments.push(seg);
    }
    if (segments.length === 0 || segments[segments.length - 1] === MANAGED_EXT_SOURCE_FILE) {
      throw new ManagedExtensionPathTraversalError('非法扩展资源路径（禁止路径穿越）');
    }

    const baseDir = path.resolve(this.subPath('managed-extensions'));
    let extDir = path.resolve(baseDir, rawId);
    if (!TavernStorage.isPathInsideDir(baseDir, extDir)) {
      throw new ManagedExtensionPathTraversalError('非法扩展目录');
    }
    if (!fs.existsSync(extDir) && fs.existsSync(baseDir)) {
      // Fallback when an extension imported from a branch archive (e.g. `MyExt-main.zip`)
      // or differing in casing hardcodes `scripts/extensions/third-party/MyExt/...`.
      const lowerId = rawId.toLowerCase();
      const candidates = this.listManagedExtensions().filter((item) => {
        const itemLower = item.id.toLowerCase();
        if (
          itemLower === lowerId ||
          itemLower === `${lowerId}-main` ||
          itemLower === `${lowerId}-master`
        ) {
          return true;
        }
        const repoTail = item.repoUrl?.split('/').pop()?.replace(/\.git$/i, '')?.toLowerCase();
        return Boolean(repoTail && repoTail === lowerId);
      });
      if (candidates.length === 1) {
        const resolvedCandidateDir = path.resolve(baseDir, candidates[0].id);
        if (TavernStorage.isPathInsideDir(baseDir, resolvedCandidateDir)) {
          extDir = resolvedCandidateDir;
        }
      }
    }
    const targetPath = path.resolve(extDir, segments.join('/'));
    if (!TavernStorage.isPathInsideDir(extDir, targetPath)) {
      throw new ManagedExtensionPathTraversalError('非法扩展资源路径（越出扩展根目录）');
    }
    if (!fs.existsSync(extDir) || !fs.existsSync(targetPath)) {
      return null;
    }

    const extLstat = fs.lstatSync(extDir);
    if (extLstat.isSymbolicLink() || !extLstat.isDirectory()) {
      throw new ManagedExtensionPathTraversalError('非法符号链接路径穿越');
    }
    const realBaseDir = fs.realpathSync(baseDir);
    const realExtDir = fs.realpathSync(extDir);
    if (!TavernStorage.isPathInsideDir(realBaseDir, realExtDir)) {
      throw new ManagedExtensionPathTraversalError('非法符号链接路径穿越');
    }
    const realTarget = fs.realpathSync(targetPath);
    if (!TavernStorage.isPathInsideDir(realExtDir, realTarget)) {
      throw new ManagedExtensionPathTraversalError('非法符号链接路径穿越');
    }
    if (!fs.statSync(realTarget).isFile()) {
      return null;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const textMime = MANAGED_EXT_TEXT_MIMES[ext];
    if (textMime) {
      return {
        mimeType: textMime,
        encoding: 'utf8',
        content: fs.readFileSync(targetPath, 'utf8'),
      };
    }
    const binMime = MANAGED_EXT_BINARY_MIMES[ext] ?? 'application/octet-stream';
    return {
      mimeType: binMime,
      encoding: 'base64',
      content: fs.readFileSync(targetPath).toString('base64'),
    };
  }

  private sanitizeManagedExtId(raw: string): string {
    const cleaned = String(raw || '')
      .replace(/\.(?:zip|js|mjs|css|json)$/i, '')
      .replace(/[^a-zA-Z0-9_\-\.]+/g, '-')
      .replace(/\.{2,}/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '')
      .slice(0, 64);
    return cleaned || `st-ext-${Date.now()}`;
  }

  /**
   * Minimal pure-Node ZIP reader supporting Store (method 0) and Deflate (method 8)
   * with strict path-traversal and 50 MB / 1200 files decompressed safety limits.
   */
  private extractZipEntriesSafe(zipBuf: Buffer): Array<{ relPath: string; data: Buffer }> {
    return extractZipBufferSafe(zipBuf);
  }

  installManagedExtensionZip(zipBase64: string, filename = 'extension.zip'): { info: ManagedExtensionInfo; warning?: string } {
    const cleanB64 = String(zipBase64 || '').replace(/^data:[^;]+;base64,/, '');
    const zipBuf = Buffer.from(cleanB64, 'base64');
    if (zipBuf.byteLength === 0) throw new Error('扩展压缩包内容为空');
    if (zipBuf.byteLength > EXT_MAX_ARCHIVE_BYTES) {
      throw new Error('扩展压缩包超过 50 MB 上限');
    }

    const rawEntries = this.extractZipEntriesSafe(zipBuf);
    if (rawEntries.length === 0) throw new Error('压缩包中未发现可安装的扩展文件');
    const scopedFiles = scopeExtensionArchiveEntries(rawEntries);
    const now = new Date().toISOString();

    return this.writeManagedExtensionBundle(scopedFiles, filename, {
      sourceMeta: {
        sourceType: 'local',
        installedAt: now,
        updatedAt: now,
      },
    });
  }

  installManagedExtensionFiles(
    files: Array<{ name: string; content: string; encoding?: 'utf8' | 'base64' }>,
    fallbackName = 'custom-extension',
  ): { info: ManagedExtensionInfo; warning?: string } {
    const MAX_TOTAL_BYTES = 30 * 1024 * 1024;
    const MAX_FILES = 600;
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('请选择至少一个扩展文件（.js / manifest.json / .css）');
    }
    if (files.length > MAX_FILES) {
      throw new Error(`扩展文件数量超过上限 (${MAX_FILES})`);
    }
    const rawEntries: Array<{ relPath: string; data: Buffer }> = [];
    let totalBytes = 0;
    for (const f of files) {
      const rawName = String(f.name || '').replace(/\\/g, '/').trim();
      if (!rawName || /^[A-Za-z]:/.test(rawName)) continue;
      const cleanRel = rawName
        .split('/')
        .filter((p) => p && p !== '.' && p !== '..' && !/^[A-Za-z]:$/.test(p))
        .join('/');
      if (
        !cleanRel ||
        cleanRel === MANAGED_EXT_SOURCE_FILE ||
        cleanRel.endsWith(`/${MANAGED_EXT_SOURCE_FILE}`)
      ) {
        continue;
      }
      const data = f.encoding === 'base64'
        ? Buffer.from(String(f.content || '').replace(/^data:[^;]+;base64,/, ''), 'base64')
        : Buffer.from(String(f.content || ''), 'utf8');
      totalBytes += data.byteLength;
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new Error('扩展文件总体积超过 30 MB 安全上限');
      }
      rawEntries.push({ relPath: cleanRel, data });
    }
    if (rawEntries.length === 0) {
      throw new Error('未发现有效的扩展文件');
    }
    const scopedFiles = scopeExtensionArchiveEntries(rawEntries);
    const now = new Date().toISOString();
    return this.writeManagedExtensionBundle(scopedFiles, fallbackName, {
      sourceMeta: {
        sourceType: 'local',
        installedAt: now,
        updatedAt: now,
      },
    });
  }

  async installManagedExtensionFromUrl(
    url: string,
    opts?: ExtensionInstallOptions,
  ): Promise<{ info: ManagedExtensionInfo; warning?: string }> {
    const payload = await downloadExtensionPayloadFromUrl(url, opts);
    return this.writeManagedExtensionBundle(payload.files, payload.fallbackName, {
      sourceMeta: payload.sourceMeta,
    });
  }

  async checkManagedExtensionUpdates(
    id?: string,
    opts?: ExtensionInstallOptions,
  ): Promise<ManagedExtensionUpdateCheck[]> {
    const all = this.listManagedExtensions();
    const targets = id ? all.filter((item) => item.id === id) : all;
    if (id && targets.length === 0) {
      throw new Error(`找不到托管扩展: ${id}`);
    }
    const checks: ManagedExtensionUpdateCheck[] = [];
    for (const item of targets) {
      const extDir = this.subPath('managed-extensions', item.id);
      const sourceMeta = this.readManagedExtensionSourceMeta(extDir);
      const result = await checkRemoteExtensionUpdate(item, {
        ...opts,
        sourceMeta,
      });
      checks.push(result);
    }
    return checks;
  }

  async updateManagedExtension(
    id: string,
    opts?: ExtensionInstallOptions,
  ): Promise<ManagedExtensionInfo> {
    const safeExtId = String(id || '').replace(/[^a-zA-Z0-9_\-\.]/g, '');
    if (!safeExtId || safeExtId !== id || safeExtId.includes('..')) {
      throw new Error(`非法的扩展 ID: ${id}`);
    }
    const existing = this.listManagedExtensions().find((item) => item.id === safeExtId);
    if (!existing) {
      throw new Error(`找不到托管扩展: ${id}`);
    }
    const extDir = this.subPath('managed-extensions', existing.id);
    const prevMeta = this.readManagedExtensionSourceMeta(extDir);
    const isDirectUrlSource =
      existing.sourceType === 'zip-url' || existing.sourceType === 'js-url';
    const sourceUrl = isDirectUrlSource
      ? existing.downloadUrl
      : existing.repoUrl || existing.downloadUrl;
    if (!sourceUrl) {
      throw new Error(`扩展「${existing.displayName}」缺少关联仓库或下载地址，无法在线更新`);
    }

    const payload = await downloadExtensionPayloadFromUrl(sourceUrl, {
      ...opts,
      branch: opts?.branch ?? existing.branch,
    });
    const now = new Date().toISOString();
    const mergedMeta: ManagedExtensionSourceMeta = {
      ...payload.sourceMeta,
      installedAt: prevMeta?.installedAt ?? existing.installedAt ?? payload.sourceMeta.installedAt,
      updatedAt: now,
    };
    const { info } = this.writeManagedExtensionBundle(payload.files, existing.id, {
      targetExtId: existing.id,
      preserveEnabled: true,
      sourceMeta: mergedMeta,
    });
    return info;
  }

  private writeManagedExtensionBundle(
    rawFiles: Array<{ relPath: string; data: Buffer }>,
    fallbackName: string,
    opts?: {
      targetExtId?: string;
      preserveEnabled?: boolean;
      sourceMeta?: ManagedExtensionSourceMeta;
    },
  ): { info: ManagedExtensionInfo; warning?: string } {
    const files = rawFiles.filter(
      (f) =>
        f.relPath !== MANAGED_EXT_SOURCE_FILE &&
        !f.relPath.endsWith(`/${MANAGED_EXT_SOURCE_FILE}`),
    );
    const manifestEntry = files.find((f) => f.relPath === 'manifest.json');
    let manifest: Record<string, unknown> | null = null;
    if (manifestEntry) {
      try {
        manifest = JSON.parse(manifestEntry.data.toString('utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      } catch {
        throw new Error('manifest.json 解析失败，请检查 JSON 语法');
      }
    }
    if (!manifest) {
      const jsFile = files.find((f) => /\.(?:js|mjs)$/i.test(f.relPath));
      if (!jsFile) throw new Error('扩展包缺少 manifest.json 且未找到 .js 入口脚本');
      const cssFile = files.find((f) => /\.css$/i.test(f.relPath));
      const baseName = fallbackName.replace(/\.(?:zip|js|mjs|json)$/i, '') || 'Imported Extension';
      manifest = {
        display_name: baseName,
        version: '1.0.0',
        js: jsFile.relPath,
        ...(cssFile ? { css: cssFile.relPath } : {}),
      };
      files.push({ relPath: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') });
    }

    const jsClean =
      typeof manifest.js === 'string'
        ? manifest.js.split('?')[0].replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
        : '';
    if (!jsClean || !files.some((f) => f.relPath === jsClean)) {
      throw new Error(`manifest.json 指定的入口脚本不存在: ${jsClean || '(空)'}`);
    }

    const baseIdHint =
      (opts?.targetExtId && opts.targetExtId.trim()) ||
      (typeof manifest.id === 'string' && manifest.id.trim()) ||
      fallbackName.replace(/\.(?:zip|js|mjs|json)$/i, '') ||
      String(manifest.display_name || 'st-extension');
    const extId = opts?.targetExtId
      ? opts.targetExtId.replace(/[^a-zA-Z0-9_\-\.]/g, '')
      : this.sanitizeManagedExtId(baseIdHint);
    if (!extId || extId.includes('..')) {
      throw new Error('非法的扩展 ID');
    }

    const prevCfgMap = this.getConfig().managedExtensions ?? {};
    const prevEnabled = Boolean(prevCfgMap[extId]?.enabled);

    const baseDir = this.subPath('managed-extensions');
    fs.mkdirSync(baseDir, { recursive: true });
    const targetDir = path.resolve(baseDir, extId);
    if (!TavernStorage.isPathInsideDir(baseDir, targetDir)) {
      throw new Error('非法的扩展 ID');
    }
    const prevSourceMeta = fs.existsSync(targetDir)
      ? this.readManagedExtensionSourceMeta(targetDir)
      : null;

    const swapNonce = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const stagingDir = path.resolve(baseDir, `.tmp-${extId}-${swapNonce}`);
    const backupDir = path.resolve(baseDir, `.bak-${extId}-${swapNonce}`);
    fs.mkdirSync(stagingDir, { recursive: true });
    let movedExistingToBackup = false;
    try {
      for (const f of files) {
        const dest = path.resolve(stagingDir, f.relPath);
        if (!TavernStorage.isPathInsideDir(stagingDir, dest)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.data);
      }
      if (opts?.sourceMeta) {
        const metaToWrite: ManagedExtensionSourceMeta = {
          ...opts.sourceMeta,
          installedAt: prevSourceMeta?.installedAt ?? opts.sourceMeta.installedAt,
        };
        fs.writeFileSync(
          path.join(stagingDir, MANAGED_EXT_SOURCE_FILE),
          JSON.stringify(metaToWrite, null, 2),
          'utf8',
        );
      } else if (prevSourceMeta) {
        fs.writeFileSync(
          path.join(stagingDir, MANAGED_EXT_SOURCE_FILE),
          JSON.stringify(prevSourceMeta, null, 2),
          'utf8',
        );
      }
      if (fs.existsSync(targetDir)) {
        renameWithRetry(targetDir, backupDir);
        movedExistingToBackup = true;
      }
      renameWithRetry(stagingDir, targetDir);
      if (movedExistingToBackup) {
        try {
          fs.rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // ignore best-effort backup cleanup
        }
      }
    } catch (err) {
      if (movedExistingToBackup && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
        try {
          renameWithRetry(backupDir, targetDir);
        } catch {
          // ignore rollback failure
        }
      }
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
      throw err;
    }

    const cfgMap = this.getConfig().managedExtensions ?? {};
    if (opts?.preserveEnabled) {
      this.saveConfig({ managedExtensions: { ...cfgMap, [extId]: { enabled: prevEnabled } } });
    } else if (!(extId in cfgMap)) {
      this.saveConfig({ managedExtensions: { ...cfgMap, [extId]: { enabled: false } } });
    }

    this.managedExtScanCache.delete(extId);
    const info = this.listManagedExtensions().find((item) => item.id === extId);
    if (!info) throw new Error('扩展写入完成但校验失败');

    return { info };
  }

  deleteManagedExtension(id: string): boolean {
    const safeExtId = id.replace(/[^a-zA-Z0-9_\-\.]/g, '');
    if (!safeExtId || safeExtId.includes('..')) return false;
    const baseDir = path.resolve(this.subPath('managed-extensions'));
    const targetDir = path.resolve(baseDir, safeExtId);
    if (!TavernStorage.isPathInsideDir(baseDir, targetDir)) return false;
    let deleted = false;
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      deleted = true;
    }
    this.managedExtScanCache.delete(safeExtId);
    const cfgMap = { ...(this.getConfig().managedExtensions ?? {}) };
    if (safeExtId in cfgMap) {
      delete cfgMap[safeExtId];
      this.saveConfig({ managedExtensions: cfgMap });
      deleted = true;
    }
    return deleted;
  }

  private listCollection<T>(folder: string): T[] {
    const dir = this.subPath(folder);
    if (!fs.existsSync(dir)) return [];
    const results: T[] = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const item = this.readJsonCached<T>(path.join(dir, file));
      if (item) results.push(item);
    }
    return results;
  }
}
