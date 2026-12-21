import type { App } from '@modelcontextprotocol/ext-apps';
import type { SandboxWorldbookEntry } from './sandbox-shim';
import { callAppTool } from './app-rpc';

export interface NativeWorldInfo {
  entries: Record<string, Record<string, unknown>>;
  [field: string]: unknown;
}

export type WorldInfoSortOrder = 'default' | '13' | 'order_desc' | 'order_asc' | 'title' | 'uid';

export const WORLD_INFO_SORT_OPTIONS: Array<{ value: WorldInfoSortOrder; label: string }> = [
  { value: 'default', label: '默认（原始顺序）' },
  { value: '13', label: '自定义排序（displayIndex）' },
  { value: 'order_desc', label: '优先级降序（Order ↓）' },
  { value: 'order_asc', label: '优先级升序（Order ↑）' },
  { value: 'title', label: '标题 A→Z' },
  { value: 'uid', label: 'UID 升序' },
];

export function normalizeWorldInfoSortOrder(raw: unknown): WorldInfoSortOrder {
  const value = String(raw ?? '').trim();
  return WORLD_INFO_SORT_OPTIONS.some((opt) => opt.value === value)
    ? (value as WorldInfoSortOrder)
    : 'default';
}

export function extractWorldInfoDisplayIndex(raw: Record<string, unknown> | undefined): number | undefined {
  if (!raw) return undefined;
  const direct = raw.displayIndex;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const ext = raw.extensions;
  if (ext && typeof ext === 'object' && !Array.isArray(ext)) {
    const nested = (ext as Record<string, unknown>).display_index;
    if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
  }
  return undefined;
}

export function sortWorldInfoItems<T>(
  items: T[],
  sortOrder: WorldInfoSortOrder,
  getMeta: (item: T) => { uid: string | number; order?: number; comment?: string; displayIndex?: number },
): T[] {
  if (sortOrder === 'default' || items.length <= 1) return items;
  return items
    .map((item, idx) => ({ item, idx, meta: getMeta(item) }))
    .sort((a, b) => {
      if (sortOrder === '13') {
        const ai = a.meta.displayIndex ?? Number.MAX_SAFE_INTEGER;
        const bi = b.meta.displayIndex ?? Number.MAX_SAFE_INTEGER;
        if (ai !== bi) return ai - bi;
        return a.idx - b.idx;
      }
      if (sortOrder === 'order_desc') {
        const diff = (b.meta.order ?? 100) - (a.meta.order ?? 100);
        return diff !== 0 ? diff : a.idx - b.idx;
      }
      if (sortOrder === 'order_asc') {
        const diff = (a.meta.order ?? 100) - (b.meta.order ?? 100);
        return diff !== 0 ? diff : a.idx - b.idx;
      }
      if (sortOrder === 'title') {
        const diff = String(a.meta.comment ?? '').localeCompare(String(b.meta.comment ?? ''), 'zh-CN');
        return diff !== 0 ? diff : a.idx - b.idx;
      }
      if (sortOrder === 'uid') {
        const an = Number(a.meta.uid);
        const bn = Number(b.meta.uid);
        if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
        const diff = String(a.meta.uid).localeCompare(String(b.meta.uid), 'en');
        return diff !== 0 ? diff : a.idx - b.idx;
      }
      return a.idx - b.idx;
    })
    .map(({ item }) => item);
}

export type WorldbookTarget = { bookName: string; cardId: string } | { bookId: string } | { embeddedCardId: string; entryKey: string };

export async function readWorldbook(app: App, target: WorldbookTarget, format: 'helper' | 'native') {
  let offset = 0;
  let revision: string | undefined;
  const parts: string[] = [];
  for (;;) {
    const result = await callAppTool(app, 'story_app_get_worldbook', { ...target, format, offset, revision });
    if (result.isError) throw new Error(result.content?.flatMap(x => x.type === 'text' ? [x.text] : []).join(' '));
    const page = result.structuredContent as { found?: boolean; entries?: SandboxWorldbookEntry[]; chunk?: string; next?: number | null; revision?: string } | undefined;
    if (!page?.found) return null;
    if (format === 'helper' && offset === 0 && Array.isArray(page.entries)) return { value: page.entries, revision: '' };
    if (typeof page.chunk !== 'string' || !page.revision || (revision && revision !== page.revision)) throw new Error('世界书分页不完整或已变更');
    revision = page.revision;
    parts.push(page.chunk);
    if (page.next === null) break;
    if (!page.chunk.length || page.next !== offset + page.chunk.length) throw new Error('世界书分页位置无效');
    offset = page.next;
  }
  return { value: JSON.parse(parts.join('')) as NativeWorldInfo | SandboxWorldbookEntry[], revision };
}

export function createWorldInfoFetch(original: typeof fetch, read: (name: string) => Promise<NativeWorldInfo | null>, baseUrl: string): typeof fetch {
  return async (input, init) => {
    const request = typeof input === 'object' && 'url' in input ? input : undefined;
    const raw = request?.url ?? String(input);
    let isWorldInfo = false;
    try {
      const base = new URL(baseUrl);
      const target = new URL(raw, base);
      isWorldInfo = target.origin === base.origin && target.pathname === '/api/worldinfo/get';
    } catch {
      isWorldInfo = raw.split(/[?#]/, 1)[0] === '/api/worldinfo/get';
    }
    if (!isWorldInfo || (init?.method ?? request?.method ?? 'GET').toUpperCase() !== 'POST') return original(input, init);
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    const body = init?.body != null ? await new Response(init.body).json() : await request?.clone().json();
    if (!body || typeof body.name !== 'string') return Response.json({ error: '缺少世界书名称' }, { status: 400 });
    const value = await read(body.name);
    signal?.throwIfAborted();
    return value ? Response.json(value) : Response.json({ error: '找不到世界书' }, { status: 404 });
  };
}
