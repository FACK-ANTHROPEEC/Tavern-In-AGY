import { createHash } from 'node:crypto';
import { parseLorebookJson } from './lorebook-engine.js';
import type { Lorebook, LorebookEntry } from './types.js';

export type WorldInfoDocument = Record<string, unknown> & { entries: Record<string, Record<string, unknown>> };

function nativeEntry(entry: LorebookEntry): Record<string, unknown> {
  const original = entry.nativeFields ?? {};
  const uid = /^(0|[1-9]\d*)$/.test(entry.uid) && Number.isSafeInteger(Number(entry.uid)) ? Number(entry.uid) : entry.uid;
  const position = entry.position === 'before_char' ? 0 : entry.position === 'in_chat' ? 4 : 1;
  const originalPosition = typeof original.position === 'number' ? original.position : undefined;
  return {
    ...original,
    uid: original.uid ?? uid, key: entry.keys, keysecondary: entry.secondaryKeys,
    comment: entry.comment, content: entry.content, disable: !entry.enabled,
    constant: entry.constant, selective: entry.selective, selectiveLogic: entry.selectiveLogic,
    order: entry.order, position: position === 1 && originalPosition !== 0 && originalPosition !== 4 ? originalPosition ?? 1 : position,
    depth: entry.depth, role: entry.role === 'user' ? 1 : entry.role === 'assistant' ? 2 : 0,
    caseSensitive: entry.caseSensitive, matchWholeWords: entry.matchWholeWords,
    excludeRecursion: entry.excludeRecursion, preventRecursion: entry.preventRecursion,
    delayUntilRecursion: entry.delayUntilRecursion, scanDepth: entry.scanDepth,
  };
}

export function nativeWorldInfo(book: Lorebook): WorldInfoDocument {
  return {
    ...(book.nativeFields ?? { name: book.name, description: book.description, scan_depth: book.scanDepth,
      token_budget: book.tokenBudget, recursive_scanning: book.recursiveScanning, max_recursion_steps: book.maxRecursionSteps }),
    entries: Object.fromEntries(book.entries.map(entry => [entry.nativeKey ?? entry.uid, nativeEntry(entry)])),
  };
}

export function worldInfoRevision(json: string): string {
  return createHash('sha256').update(json).digest('hex');
}

export function applyNativeWorldInfo(book: Lorebook, data: WorldInfoDocument) {
  if (!data?.entries || Array.isArray(data.entries) || typeof data.entries !== 'object'
    || Object.values(data.entries).some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error('世界书 entries 必须是按 UID 索引的条目对象');
  }
  const parsed = parseLorebookJson(data, book.name, book.id);
  if (new Set(parsed.entries.map(entry => entry.uid)).size !== parsed.entries.length) throw new Error('世界书含重复 UID');
  return { ...book, ...parsed, name: book.name, importedAt: book.importedAt };
}
