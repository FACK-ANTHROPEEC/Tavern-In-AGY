import type { ActivityItem } from './update-runtime.js';

export type InProcessActivityKind = 'analyzer' | 'table-db' | 'plot-plan' | 'background-api';

const KIND_META: Record<InProcessActivityKind, { id: string; label: string }> = {
  analyzer: { id: 'process:analyzer', label: '手动分析器任务正在执行' },
  'table-db': { id: 'process:table-db', label: '表格数据库任务正在执行' },
  'plot-plan': { id: 'process:plot-plan', label: '剧情规划任务正在执行' },
  'background-api': { id: 'process:background-api', label: '后台外部模型任务正在执行' },
};

const ACTIVE_KINDS: InProcessActivityKind[] = ['analyzer', 'table-db', 'plot-plan', 'background-api'];
const activeCounts = new Map<InProcessActivityKind, number>();

export function beginInProcessActivity(kind: InProcessActivityKind): () => void {
  activeCounts.set(kind, (activeCounts.get(kind) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeCounts.get(kind) ?? 1) - 1;
    if (next > 0) activeCounts.set(kind, next);
    else activeCounts.delete(kind);
  };
}

export async function runWithInProcessActivity<T>(
  kind: InProcessActivityKind,
  fn: () => Promise<T> | T,
): Promise<T> {
  const release = beginInProcessActivity(kind);
  try {
    return await fn();
  } finally {
    release();
  }
}

export function getInProcessActivityCounts(): Record<InProcessActivityKind, number> {
  return {
    analyzer: activeCounts.get('analyzer') ?? 0,
    'table-db': activeCounts.get('table-db') ?? 0,
    'plot-plan': activeCounts.get('plot-plan') ?? 0,
    'background-api': activeCounts.get('background-api') ?? 0,
  };
}

export function getInProcessActivityItems(): ActivityItem[] {
  const items: ActivityItem[] = [];
  for (const kind of ACTIVE_KINDS) {
    if ((activeCounts.get(kind) ?? 0) <= 0) continue;
    const meta = KIND_META[kind];
    items.push({ id: meta.id, level: 'block', label: meta.label, source: 'process' });
  }
  return items;
}
