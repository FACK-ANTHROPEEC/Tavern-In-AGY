import fs from 'node:fs';
import path from 'node:path';
import {
  compareVersions,
  MAX_RELEASE_NOTES_CHARS,
  normalizeUpdateChannel,
  parseSemVer,
  type UpdateAsset,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateLatestRecord,
  type UpdateSnapshot,
  type UpdateStatus,
} from '../core/update-check.js';
import { renameWithRetry } from '../core/storage.js';
import { checkForUpdates } from './update-service.js';

export const UPDATE_CACHE_FILE = 'update-check.json';
export const DEFAULT_UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000;
export const UNINSTALLABLE_UPDATE_RETRY_MS = 15 * 60 * 1000;
export const RATE_LIMITED_RETRY_MS = 60 * 60 * 1000;

const CACHE_FORMAT = 1;
const CHANNELS: UpdateChannel[] = ['stable', 'beta'];
const VALID_STATUSES: UpdateStatus[] = [
  'available',
  'current',
  'no-release',
  'unsupported-release',
  'rate-limited',
  'unconfigured',
  'invalid-config',
  'error',
];

interface StoredChannelState {
  checkedAtMs: number;
  dismissedVersion: string;
  latest: UpdateLatestRecord | null;
}

interface StoredFile {
  format: typeof CACHE_FORMAT;
  channels: Record<UpdateChannel, StoredChannelState>;
}

export interface UpdateAutoCheckOptions {
  currentVersion: string;
  channel?: UpdateChannel | string;
  force?: boolean;
  autoEnabled?: boolean;
  signal?: AbortSignal;
}

export interface UpdateCheckStoreDeps {
  now?: () => number;
  check?: typeof checkForUpdates;
  defaultReleaseUrl?: string | (() => string);
}

export interface UpdateCheckStore {
  snapshot(currentVersion: string, channel?: UpdateChannel | string): UpdateSnapshot;
  autoCheck(opts: UpdateAutoCheckOptions): Promise<UpdateSnapshot>;
  recordResult(
    result: UpdateCheckResult,
    opts: { currentVersion: string; channel?: UpdateChannel | string },
  ): UpdateSnapshot;
  dismiss(version: string, currentVersion?: string, channel?: UpdateChannel | string): UpdateSnapshot;
}

function emptyChannel(): StoredChannelState {
  return { checkedAtMs: 0, dismissedVersion: '', latest: null };
}

function emptyFile(): StoredFile {
  return {
    format: CACHE_FORMAT,
    channels: { stable: emptyChannel(), beta: emptyChannel() },
  };
}

function sanitizeAsset(raw: unknown): UpdateAsset | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (typeof record.name !== 'string' || !record.name) return undefined;
  if (typeof record.url !== 'string' || !record.url) return undefined;
  const sha256 = typeof record.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(record.sha256) ? record.sha256.toLowerCase() : undefined;
  const checksumUrl = typeof record.checksumUrl === 'string' && record.checksumUrl ? record.checksumUrl : undefined;
  return {
    name: record.name,
    url: record.url,
    ...(sha256 ? { sha256 } : {}),
    ...(checksumUrl ? { checksumUrl } : {}),
  };
}

function sanitizeLatest(raw: unknown): UpdateLatestRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const status =
    typeof record.status === 'string' && (VALID_STATUSES as string[]).includes(record.status)
      ? (record.status as UpdateStatus)
      : null;
  if (!status) return null;
  const asset = sanitizeAsset(record.asset);
  return {
    status,
    ...(typeof record.version === 'string' && record.version ? { version: record.version } : {}),
    ...(typeof record.prerelease === 'boolean' ? { prerelease: record.prerelease } : {}),
    ...(typeof record.releaseUrl === 'string' && record.releaseUrl ? { releaseUrl: record.releaseUrl } : {}),
    ...(typeof record.notes === 'string' ? { notes: record.notes.slice(0, MAX_RELEASE_NOTES_CHARS) } : {}),
    canInstall: record.canInstall === true,
    ...(asset ? { asset } : {}),
  };
}

function sanitizeChannelState(raw: unknown): StoredChannelState {
  if (!raw || typeof raw !== 'object') return emptyChannel();
  const record = raw as Record<string, unknown>;
  const checkedAtMs =
    typeof record.checkedAtMs === 'number' && Number.isFinite(record.checkedAtMs) && record.checkedAtMs >= 0
      ? record.checkedAtMs
      : 0;
  return {
    checkedAtMs,
    dismissedVersion: typeof record.dismissedVersion === 'string' ? record.dismissedVersion : '',
    latest: sanitizeLatest(record.latest),
  };
}

/** Writes a JSON file atomically with 0o600 permissions; throws on failure so callers can decide. */
export function writePrivateJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmpPath, filePath);
  } catch (error) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw error;
  }
}

function isVersionAtLeast(currentVersion: string, targetVersion: string): boolean {
  if (!currentVersion || !targetVersion) return false;
  const comparison = compareVersions(currentVersion, targetVersion);
  return comparison !== null && comparison >= 0;
}

export function createUpdateCheckStore(dataDir: string, deps: UpdateCheckStoreDeps = {}): UpdateCheckStore {
  const rootDir = path.resolve(dataDir);
  const filePath = path.join(rootDir, UPDATE_CACHE_FILE);
  const now = deps.now ?? (() => Date.now());
  const check = deps.check ?? checkForUpdates;
  const fallbackReleaseUrl = (): string => {
    try {
      const value = typeof deps.defaultReleaseUrl === 'function' ? deps.defaultReleaseUrl() : deps.defaultReleaseUrl;
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  };
  const inflight = new Map<string, Promise<UpdateSnapshot>>();

  function loadFile(): StoredFile {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyFile();
      const record = parsed as Record<string, unknown>;
      if (record.format !== CACHE_FORMAT) return emptyFile();
      const channels =
        record.channels && typeof record.channels === 'object' && !Array.isArray(record.channels)
          ? (record.channels as Record<string, unknown>)
          : {};
      const file = emptyFile();
      for (const channel of CHANNELS) {
        file.channels[channel] = sanitizeChannelState(channels[channel]);
      }
      return file;
    } catch {
      return emptyFile();
    }
  }

  function saveFile(file: StoredFile): void {
    try {
      writePrivateJsonAtomic(filePath, { format: CACHE_FORMAT, channels: file.channels });
    } catch {
      // cache writes are best-effort and must never break the caller
    }
  }

  function formatSnapshot(
    state: StoredChannelState,
    channel: UpdateChannel,
    currentVersion: string,
    opts: { cached: boolean; checkStatus?: UpdateStatus; fallbackReleaseUrl?: string },
  ): UpdateSnapshot {
    let latest = state.latest;
    if (latest?.version && isVersionAtLeast(currentVersion, latest.version)) {
      latest = { ...latest, status: 'current' };
    }
    const status: UpdateSnapshot['status'] =
      latest?.status === 'available' ? 'available' : latest?.status === 'current' ? 'current' : 'idle';
    const dismissedVersion =
      state.dismissedVersion && isVersionAtLeast(currentVersion, state.dismissedVersion)
        ? ''
        : state.dismissedVersion;
    return {
      status,
      channel,
      currentVersion,
      version: latest?.version ?? '',
      prerelease: Boolean(latest?.prerelease),
      releaseUrl: latest?.releaseUrl || opts.fallbackReleaseUrl || fallbackReleaseUrl(),
      notes: latest?.notes ?? '',
      canInstall: Boolean(latest?.canInstall && status === 'available'),
      dismissedVersion,
      checkedAtMs: state.checkedAtMs || 0,
      cached: opts.cached,
      ...(opts.checkStatus ? { checkStatus: opts.checkStatus } : {}),
    };
  }

  function compactLatest(result: UpdateCheckResult, existing: StoredChannelState): UpdateLatestRecord | null {
    if (!result || !['available', 'current'].includes(result.status)) return null;
    const version = typeof result.version === 'string' ? result.version : '';
    const previous = existing.latest;
    const notes =
      (typeof result.notes === 'string' ? result.notes.slice(0, MAX_RELEASE_NOTES_CHARS) : '') ||
      (previous?.version && previous.version === version && typeof previous.notes === 'string'
        ? previous.notes.slice(0, MAX_RELEASE_NOTES_CHARS)
        : '');
    const asset = sanitizeAsset(result.asset);
    return {
      status: result.status,
      ...(version ? { version } : {}),
      prerelease: Boolean(result.prerelease),
      ...(typeof result.releaseUrl === 'string' && result.releaseUrl ? { releaseUrl: result.releaseUrl } : {}),
      notes,
      canInstall: Boolean(result.canInstall),
      ...(asset ? { asset } : {}),
    };
  }

  function effectiveTtlMs(state: StoredChannelState): number {
    return state.latest?.status === 'available' && (state.latest.canInstall === false || !state.latest.notes)
      ? Math.min(DEFAULT_UPDATE_CHECK_TTL_MS, UNINSTALLABLE_UPDATE_RETRY_MS)
      : DEFAULT_UPDATE_CHECK_TTL_MS;
  }

  function applyCheckResult(
    channel: UpdateChannel,
    result: UpdateCheckResult,
    currentVersion: string,
  ): { state: StoredChannelState; checkStatus?: UpdateStatus; fallbackReleaseUrl?: string } {
    const file = loadFile();
    const state = file.channels[channel];
    const ts = now();
    const nextLatest = compactLatest(result, state);
    if (nextLatest) {
      state.checkedAtMs = ts;
      state.latest = nextLatest;
    } else if (result?.status === 'rate-limited') {
      // Backdate so the next automatic retry happens about one hour later, keeping any known update.
      state.checkedAtMs = ts - Math.max(0, effectiveTtlMs(state) - RATE_LIMITED_RETRY_MS);
    }
    if (state.dismissedVersion && isVersionAtLeast(currentVersion, state.dismissedVersion)) {
      state.dismissedVersion = '';
    }
    file.channels[channel] = state;
    saveFile(file);
    const checkStatus: UpdateStatus | undefined = nextLatest
      ? undefined
      : typeof result?.status === 'string'
        ? result.status
        : 'error';
    const resultFallbackUrl =
      !nextLatest && typeof result?.releaseUrl === 'string' && result.releaseUrl
        ? result.releaseUrl
        : undefined;
    return { state, checkStatus, fallbackReleaseUrl: resultFallbackUrl };
  }

  return {
    snapshot(currentVersion, channelInput = 'stable') {
      const channel = normalizeUpdateChannel(channelInput);
      const file = loadFile();
      const version = typeof currentVersion === 'string' ? currentVersion : '';
      return formatSnapshot(file.channels[channel], channel, version, { cached: true });
    },

    recordResult(result, opts) {
      const channel = normalizeUpdateChannel(opts?.channel ?? result?.channel);
      const currentVersion = typeof opts?.currentVersion === 'string' ? opts.currentVersion : '';
      const applied = applyCheckResult(channel, result, currentVersion);
      return formatSnapshot(applied.state, channel, currentVersion, {
        cached: false,
        ...(applied.checkStatus ? { checkStatus: applied.checkStatus } : {}),
        ...(applied.fallbackReleaseUrl ? { fallbackReleaseUrl: applied.fallbackReleaseUrl } : {}),
      });
    },

    dismiss(version, currentVersion = '', channelInput = 'stable') {
      const channel = normalizeUpdateChannel(channelInput);
      const file = loadFile();
      const state = file.channels[channel];
      const clean = typeof version === 'string' ? version.trim().replace(/^v/i, '') : '';
      state.dismissedVersion = parseSemVer(clean) ? clean : '';
      file.channels[channel] = state;
      saveFile(file);
      return formatSnapshot(state, channel, typeof currentVersion === 'string' ? currentVersion : '', {
        cached: true,
      });
    },

    async autoCheck(opts) {
      const channel = normalizeUpdateChannel(opts?.channel);
      const currentVersion = typeof opts?.currentVersion === 'string' ? opts.currentVersion : '';
      const force = opts?.force === true;
      const autoEnabled = opts?.autoEnabled !== false;
      const file = loadFile();
      const state = file.channels[channel];
      if (state.latest?.version && isVersionAtLeast(currentVersion, state.latest.version)) {
        state.latest = { ...state.latest, status: 'current' };
      }
      if (state.dismissedVersion && isVersionAtLeast(currentVersion, state.dismissedVersion)) {
        state.dismissedVersion = '';
      }
      const ts = now();
      const elapsed = state.checkedAtMs ? ts - state.checkedAtMs : Infinity;
      const cacheTtlMs = effectiveTtlMs(state);
      const shouldFetch = Boolean(force || (autoEnabled && (!state.checkedAtMs || elapsed >= cacheTtlMs)));
      if (!shouldFetch) {
        return formatSnapshot(state, channel, currentVersion, { cached: true });
      }
      const inflightKey = `${channel}\u0000${currentVersion}`;
      const pending = inflight.get(inflightKey);
      if (pending) return pending;
      const task = (async (): Promise<UpdateSnapshot> => {
        try {
          // Do not bind a shared in-flight request to the first caller's AbortSignal;
          // checkForUpdates enforces its own timeout budget so closing one caller never
          // cancels a concurrent manual or install-time check.
          const result = await check({ currentVersion, channel });
          const applied = applyCheckResult(channel, result, currentVersion);
          return formatSnapshot(applied.state, channel, currentVersion, {
            cached: false,
            ...(applied.checkStatus ? { checkStatus: applied.checkStatus } : {}),
            ...(applied.fallbackReleaseUrl ? { fallbackReleaseUrl: applied.fallbackReleaseUrl } : {}),
          });
        } catch {
          const recovered = loadFile();
          return formatSnapshot(recovered.channels[channel], channel, currentVersion, {
            cached: true,
            checkStatus: 'error',
          });
        }
      })().finally(() => {
        if (inflight.get(inflightKey) === task) inflight.delete(inflightKey);
      });
      inflight.set(inflightKey, task);
      return task;
    },
  };
}

/** Reads the cached, installable asset for a version (used to build the worker plan). */
export function readCachedUpdateAsset(
  dataDir: string,
  channelInput: UpdateChannel | string,
  version: string,
): UpdateAsset | null {
  try {
    const filePath = path.join(path.resolve(dataDir), UPDATE_CACHE_FILE);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.format !== CACHE_FORMAT) return null;
    const channels =
      record.channels && typeof record.channels === 'object'
        ? (record.channels as Record<string, unknown>)
        : {};
    const state = sanitizeChannelState(channels[normalizeUpdateChannel(channelInput)]);
    const latest = state.latest;
    if (!latest || latest.version !== version || !latest.canInstall || !latest.asset) return null;
    return latest.asset;
  } catch {
    return null;
  }
}
