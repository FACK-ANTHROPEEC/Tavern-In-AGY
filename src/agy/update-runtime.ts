import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface FetchHeadersLike {
  get(name: string): string | null | undefined;
}

export interface FetchResponseLike {
  status: number;
  ok?: boolean;
  url?: string;
  redirected?: boolean;
  headers?: FetchHeadersLike | Record<string, unknown> | null;
  body?: unknown;
  text?: () => Promise<string>;
}

export interface UpdateFetchInit {
  method?: string;
  headers?: Record<string, string>;
  redirect?: 'follow' | 'manual' | 'error';
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type UpdateFetchLike = (url: string, init?: UpdateFetchInit) => Promise<FetchResponseLike>;

export interface ActivityItem {
  id: string;
  level: 'block' | 'warn';
  label: string;
  source: 'disk' | 'process';
}

export interface ActivityProbeResult {
  busy: boolean;
  items: ActivityItem[];
}

export interface MaintenancePathsLike {
  home: string;
  root: string;
  installed: string;
  data: string;
  config?: string;
  hooksConfig?: string;
  [key: string]: unknown;
}

export interface UpdateInstallAsset {
  name: string;
  url: string;
  sha256?: string;
  checksumUrl?: string;
}

export interface UpdateInstallPlan {
  format: 1;
  mode: 'install' | 'download';
  home: string;
  expectedRoot: string;
  version: string;
  asset: UpdateInstallAsset;
  job: string;
  lockNonce: string;
  attemptId: string;
  nodePath: string;
}

export interface UpdateLockRecord {
  pid: number;
  nonce: string;
  startedAt: number;
}

export interface StartUpdateOptions {
  dataDir: string;
  home: string;
  version: string;
  asset: UpdateInstallAsset;
  mode: 'install' | 'download';
  attemptId: string;
  pluginRoot: string;
  confirmedVersion?: string;
  selfLockGraceMs?: number;
  recoverBeforeStage?: boolean;
  execPath?: string;
}

export interface StartUpdateResult {
  status: 'preparing' | 'version-changed';
  version?: string;
  attemptId?: string;
}

export interface UpdateStatusPayload {
  status:
    | 'idle'
    | 'preparing'
    | 'downloading'
    | 'verifying'
    | 'ready'
    | 'installing'
    | 'completed'
    | 'failed'
    | 'rolled-back';
  version?: string;
  attemptId?: string;
  error?: string;
  busyItems?: ActivityItem[];
  at?: number;
}

type LibModule = Record<string, unknown>;

const libModuleCache = new Map<string, Promise<LibModule | null>>();

function libCandidates(fileName: string): string[] {
  const candidates: string[] = [];
  const envRoot = (process.env.TAVERN_PLUGIN_ROOT || '').trim();
  if (envRoot) candidates.push(path.resolve(envRoot, 'lib', fileName));
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(path.resolve(baseDir, '../../lib', fileName));
  candidates.push(path.resolve(baseDir, '../../../lib', fileName));
  return Array.from(new Set(candidates));
}

function importLibModule(fileName: string): Promise<LibModule | null> {
  const cached = libModuleCache.get(fileName);
  if (cached) return cached;
  const task = (async (): Promise<LibModule | null> => {
    for (const candidate of libCandidates(fileName)) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const loaded = (await import(pathToFileURL(candidate).href)) as unknown;
        if (loaded && typeof loaded === 'object') return loaded as LibModule;
      } catch {
        // try the next candidate
      }
    }
    return null;
  })();
  libModuleCache.set(fileName, task);
  return task;
}

function defaultMaintenancePaths(home?: string): MaintenancePathsLike {
  const resolvedHome = path.resolve(home || os.homedir());
  const root = path.join(resolvedHome, '.gemini');
  return {
    home: resolvedHome,
    root,
    config: path.join(root, 'config', 'config.json'),
    hooksConfig: path.join(root, 'config', 'hooks.json'),
    installed: path.join(root, 'config', 'plugins', 'tavern-in-agy'),
    data: path.join(root, 'antigravity', 'plugin_data', 'tavern-in-agy'),
  };
}

export function resolvePluginRoot(baseDir?: string): string {
  const envRoot = (process.env.TAVERN_PLUGIN_ROOT || '').trim();
  if (envRoot) return path.resolve(envRoot);
  const dir = baseDir || path.dirname(fileURLToPath(import.meta.url));
  const twoUp = path.resolve(dir, '../..');
  if (fs.existsSync(path.join(twoUp, 'project.json')) || fs.existsSync(path.join(twoUp, 'lib'))) {
    return twoUp;
  }
  const threeUp = path.resolve(dir, '../../..');
  if (fs.existsSync(path.join(threeUp, 'project.json')) || fs.existsSync(path.join(threeUp, 'lib'))) {
    return threeUp;
  }
  return twoUp;
}

const directFetch: UpdateFetchLike = async (url, init) => {
  const fetchFn = (
    globalThis as unknown as {
      fetch?: (input: string, init?: Record<string, unknown>) => Promise<unknown>;
    }
  ).fetch;
  if (typeof fetchFn !== 'function') throw new Error('fetch is unavailable');
  const { timeoutMs: _timeoutMs, ...rest } = init ?? {};
  const response = await fetchFn(url, rest as Record<string, unknown>);
  return response as FetchResponseLike;
};

/** System-proxy-aware fetch when lib/proxy-fetch.mjs is present, otherwise plain fetch. */
export async function createUpdateFetcher(): Promise<UpdateFetchLike> {
  try {
    const mod = await importLibModule('proxy-fetch.mjs');
    const factory = mod?.createUpdateFetcher;
    if (typeof factory === 'function') {
      const fetcher = await (factory as () => unknown)();
      if (typeof fetcher === 'function') return fetcher as UpdateFetchLike;
    }
  } catch {
    // fall back to direct fetch
  }
  return directFetch;
}

function normalizeActivityItems(rawItems: unknown, source: 'disk' | 'process'): ActivityItem[] {
  if (!Array.isArray(rawItems)) return [];
  const items: ActivityItem[] = [];
  const seen = new Set<string>();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 120) : '';
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 240) : '';
    const level = r.level === 'block' ? 'block' : r.level === 'warn' ? 'warn' : null;
    if (!id || !label || !level || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, level, label, source });
  }
  return items;
}

/** Disk activity probe via lib/activity-probe.mjs; import failure yields an empty (fail-open) result. */
export async function probeActivity(dataDir: string, now = Date.now()): Promise<ActivityProbeResult> {
  try {
    const mod = await importLibModule('activity-probe.mjs');
    const fn = mod?.probeActivity;
    if (typeof fn === 'function') {
      const raw = await Promise.resolve((fn as (dir: string, at: number) => unknown)(dataDir, now));
      const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const items = normalizeActivityItems(record.items, 'disk');
      const busy = record.busy === true || items.some((item) => item.level === 'block');
      if (busy && !items.some((item) => item.level === 'block')) {
        items.push({ id: 'disk:busy', level: 'block', label: '存在进行中的任务', source: 'disk' });
      }
      return { busy, items };
    }
  } catch {
    // fail-open
  }
  return { busy: false, items: [] };
}

export async function getMaintenancePaths(home?: string): Promise<MaintenancePathsLike> {
  try {
    const mod = await importLibModule('lifecycle.mjs');
    const fn = mod?.maintenancePaths;
    if (typeof fn === 'function') {
      const paths = (fn as (home?: string) => unknown)(home);
      if (paths && typeof paths === 'object') {
        const p = paths as MaintenancePathsLike;
        if (typeof p.home === 'string' && typeof p.root === 'string' && typeof p.installed === 'string') {
          return p;
        }
      }
    }
  } catch {
    // fall through to builtin paths
  }
  return defaultMaintenancePaths(home);
}

/** Launch the detached update worker through lib/update-manager.mjs startUpdate. */
export async function startUpdate(options: StartUpdateOptions): Promise<StartUpdateResult> {
  const mod = await importLibModule('update-manager.mjs');
  const fn = mod?.startUpdate;
  if (typeof fn !== 'function') throw new Error('更新组件不可用');
  const result = await Promise.resolve((fn as (opts: StartUpdateOptions) => unknown)(options));
  if (result === false) throw new Error('更新进程启动失败');
  if (result && typeof result === 'object') {
    const record = result as Record<string, unknown>;
    if (record.ok === false) {
      throw new Error(typeof record.error === 'string' && record.error ? record.error : '更新进程启动失败');
    }
    if (record.status === 'version-changed') {
      return {
        status: 'version-changed',
        ...(typeof record.version === 'string' ? { version: record.version } : {}),
      };
    }
    return {
      status: 'preparing',
      ...(typeof record.version === 'string' ? { version: record.version } : {}),
      ...(typeof record.attemptId === 'string' ? { attemptId: record.attemptId } : {}),
    };
  }
  return { status: 'preparing', version: options.version, attemptId: options.attemptId };
}

/** Clears a stale `ready` update-state.json record when a newer version supersedes it. */
export async function clearReadyState(dataDir: string, expectedVersion?: string): Promise<boolean> {
  try {
    const mod = await importLibModule('update-manager.mjs');
    const fn = mod?.clearReadyState;
    if (typeof fn === 'function') {
      return (fn as (dir: string, version?: string) => boolean)(dataDir, expectedVersion) === true;
    }
  } catch {
    // fail-open
  }
  return false;
}

const UPDATE_STATUS_SET = new Set<string>([
  'idle',
  'preparing',
  'downloading',
  'verifying',
  'ready',
  'installing',
  'completed',
  'failed',
  'rolled-back',
]);

function normalizeUpdateStatusPayload(raw: unknown): UpdateStatusPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const status = typeof record.status === 'string' ? record.status : '';
  if (!UPDATE_STATUS_SET.has(status)) return null;
  if (status === 'idle') return { status: 'idle' };
  const payload: UpdateStatusPayload = { status: status as UpdateStatusPayload['status'] };
  if (typeof record.version === 'string' && record.version) payload.version = record.version;
  if (typeof record.attemptId === 'string' && record.attemptId) payload.attemptId = record.attemptId;
  if (typeof record.error === 'string' && record.error) payload.error = record.error.slice(0, 500);
  if (Array.isArray(record.busyItems)) {
    payload.busyItems = normalizeActivityItems(record.busyItems, 'disk');
  }
  if (typeof record.at === 'number' && Number.isFinite(record.at)) payload.at = record.at;
  return payload;
}

export async function updateStatus(
  dataDir: string,
  opts: { currentVersion?: string; now?: number } = {},
): Promise<UpdateStatusPayload> {
  try {
    const mod = await importLibModule('update-manager.mjs');
    const fn = mod?.updateStatus;
    if (typeof fn === 'function') {
      const raw = await Promise.resolve(
        (fn as (dir: string, options: { currentVersion?: string; now: number }) => unknown)(dataDir, {
          currentVersion: opts.currentVersion ?? '',
          now: opts.now ?? Date.now(),
        }),
      );
      const normalized = normalizeUpdateStatusPayload(raw);
      if (normalized) return normalized;
    }
  } catch {
    // fail-open
  }
  return { status: 'idle' };
}

/** Best-effort recovery of an install interrupted mid-replacement. Never throws. */
export async function recoverInterruptedInstall(home?: string): Promise<boolean> {
  try {
    const mod = await importLibModule('lifecycle.mjs');
    const recover = mod?.recoverInterruptedInstall;
    if (typeof recover !== 'function') return false;
    const paths = await getMaintenancePaths(home);
    const result = await Promise.resolve((recover as (paths: MaintenancePathsLike) => unknown)(paths));
    if (typeof result === 'boolean') return result;
    if (result && typeof result === 'object') {
      return (result as { recovered?: unknown }).recovered === true;
    }
    return false;
  } catch {
    return false;
  }
}
