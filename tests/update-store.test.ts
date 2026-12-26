import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createUpdateCheckStore,
  readCachedUpdateAsset,
  RATE_LIMITED_RETRY_MS,
  UPDATE_CACHE_FILE,
  type UpdateCheckStoreDeps,
} from '../src/agy/update-store.js';
import type { UpdateCheckResult } from '../src/core/update-check.js';
import type { CheckForUpdatesOptions } from '../src/agy/update-service.js';

const HEX = 'a'.repeat(64);
const T0 = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const TTL = 12 * HOUR;

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-update-store-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

function makeResult(overrides: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    status: 'available',
    channel: 'stable',
    currentVersion: '0.14.2',
    version: '0.15.0',
    prerelease: false,
    releaseUrl: 'https://github.com/o/r/releases/tag/v0.15.0',
    notes: 'release notes',
    canInstall: true,
    asset: {
      name: 'tavern-in-agy-v0.15.0.bundle.gz',
      url: 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz',
      sha256: HEX,
      checksumUrl: 'https://github.com/o/r/releases/download/v0.15.0/tavern-in-agy-v0.15.0.bundle.gz.sha256',
    },
    ...overrides,
  };
}

function createClock(start = T0) {
  let current = start;
  return {
    now: () => current,
    set: (value: number) => {
      current = value;
    },
    advance: (delta: number) => {
      current += delta;
    },
  };
}

function createFakeCheck(handler: (opts: CheckForUpdatesOptions, call: number) => UpdateCheckResult | Promise<UpdateCheckResult>) {
  const state = { calls: 0 };
  const fn = async (opts: CheckForUpdatesOptions) => {
    state.calls += 1;
    return handler(opts, state.calls);
  };
  return { fn: fn as unknown as NonNullable<UpdateCheckStoreDeps['check']>, state };
}

describe('update-store: snapshot and TTL', () => {
  it('returns an idle pure-read snapshot and never calls the checker', () => {
    const dir = tempDir();
    const checker = createFakeCheck(() => makeResult());
    const store = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    const snapshot = store.snapshot('0.14.2', 'stable');
    expect(snapshot).toEqual({
      status: 'idle',
      channel: 'stable',
      currentVersion: '0.14.2',
      version: '',
      prerelease: false,
      releaseUrl: '',
      notes: '',
      canInstall: false,
      dismissedVersion: '',
      checkedAtMs: 0,
      cached: true,
    });
    expect(checker.state.calls).toBe(0);
    expect(fs.existsSync(path.join(dir, UPDATE_CACHE_FILE))).toBe(false);
  });

  it('throttles autoCheck for 12 hours and lets force bypass the cache', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck(() => makeResult());
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    const first = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(first).toMatchObject({ status: 'available', version: '0.15.0', cached: false, checkedAtMs: T0 });

    clock.set(T0 + HOUR);
    const cached = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(cached).toMatchObject({ status: 'available', version: '0.15.0', cached: true, checkedAtMs: T0 });

    const forced = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true, force: true });
    expect(checker.state.calls).toBe(2);
    expect(forced).toMatchObject({ status: 'available', cached: false, checkedAtMs: T0 + HOUR });

    clock.set(T0 + HOUR + TTL - 1);
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);

    clock.set(T0 + HOUR + TTL);
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(3);
  });

  it('skips automatic checks when autoEnabled is false unless forced', async () => {
    const dir = tempDir();
    const checker = createFakeCheck(() => makeResult());
    const store = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    const skipped = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: false });
    expect(skipped.status).toBe('idle');
    expect(skipped.cached).toBe(true);
    expect(checker.state.calls).toBe(0);

    const forced = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: false, force: true });
    expect(forced.status).toBe('available');
    expect(checker.state.calls).toBe(1);
  });

  it('retries uninstallable updates after 15 minutes', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck(() => makeResult({ canInstall: false, asset: undefined }));
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    const first = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(first).toMatchObject({ status: 'available', canInstall: false, cached: false });

    clock.set(T0 + 10 * MINUTE);
    const cached = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(cached.cached).toBe(true);

    clock.set(T0 + 16 * MINUTE);
    const refetched = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
    expect(refetched.cached).toBe(false);
    expect(refetched.checkedAtMs).toBe(T0 + 16 * MINUTE);
  });

  it('retries available updates with empty notes after 15 minutes and populates notes', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck((_opts, call) =>
      call === 1 ? makeResult({ notes: '' }) : makeResult({ notes: 'Fetched notes' }),
    );
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    const first = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(first.notes).toBe('');

    clock.set(T0 + 10 * MINUTE);
    const cached = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(cached.cached).toBe(true);

    clock.set(T0 + 16 * MINUTE);
    const refetched = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
    expect(refetched.cached).toBe(false);
    expect(refetched.notes).toBe('Fetched notes');
  });
});

describe('update-store: rate limiting and failures', () => {
  it('backs off about an hour on rate-limited results while keeping a known update', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck((_opts, call) =>
      call === 2 ? makeResult({ status: 'rate-limited', version: undefined, asset: undefined, canInstall: false }) : makeResult(),
    );
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);

    clock.set(T0 + 13 * HOUR);
    const limited = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
    expect(limited).toMatchObject({
      status: 'available',
      version: '0.15.0',
      checkStatus: 'rate-limited',
      cached: false,
      checkedAtMs: T0 + 13 * HOUR - (TTL - RATE_LIMITED_RETRY_MS),
    });

    clock.set(T0 + 13 * HOUR + 30 * MINUTE);
    const throttled = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
    expect(throttled.status).toBe('available');
    expect(throttled.version).toBe('0.15.0');

    clock.set(T0 + 13 * HOUR + RATE_LIMITED_RETRY_MS + 1000);
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(3);
  });

  it('backs off about an hour even when no update was cached yet', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck(() =>
      makeResult({ status: 'rate-limited', version: undefined, asset: undefined, canInstall: false }),
    );
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    const limited = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(limited).toMatchObject({
      status: 'idle',
      checkStatus: 'rate-limited',
      cached: false,
      version: '',
      checkedAtMs: T0 - (TTL - RATE_LIMITED_RETRY_MS),
    });

    clock.set(T0 + 30 * MINUTE);
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);

    clock.set(T0 + RATE_LIMITED_RETRY_MS + 1000);
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
  });

  it('keeps the cached snapshot and reports checkStatus error when the check throws', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck((_opts, call) => {
      if (call === 1) return makeResult();
      throw new Error('network down');
    });
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });

    clock.set(T0 + 13 * HOUR);
    const failed = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(failed).toMatchObject({
      status: 'available',
      version: '0.15.0',
      checkStatus: 'error',
      cached: true,
      checkedAtMs: T0,
    });
  });

  it('reports non-storing statuses without wiping cached data', async () => {
    const dir = tempDir();
    const clock = createClock();
    const checker = createFakeCheck((_opts, call) =>
      call === 1
        ? makeResult()
        : makeResult({ status: 'no-release', version: undefined, asset: undefined, canInstall: false, notes: undefined }),
    );
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });

    clock.set(T0 + 13 * HOUR);
    const result = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(result).toMatchObject({
      status: 'available',
      version: '0.15.0',
      checkStatus: 'no-release',
      cached: false,
      checkedAtMs: T0,
    });

    const fresh = createUpdateCheckStore(tempDir(), {
      now: () => T0,
      check: createFakeCheck(() =>
        makeResult({ status: 'unsupported-release', version: undefined, asset: undefined, canInstall: false }),
      ).fn,
    });
    const freshSnap = await fresh.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(freshSnap).toMatchObject({ status: 'idle', checkStatus: 'unsupported-release' });
  });
});

describe('update-store: dismiss, channels and normalization', () => {
  it('dismisses a version across reloads and clears it when the installed version catches up', async () => {
    const dir = tempDir();
    const checker = createFakeCheck(() => makeResult());
    const store = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    store.recordResult(makeResult(), { currentVersion: '0.14.2', channel: 'stable' });

    const dismissed = store.dismiss('v0.15.0', '0.14.2', 'stable');
    expect(dismissed.dismissedVersion).toBe('0.15.0');
    expect(dismissed.status).toBe('available');

    const reloaded = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    expect(reloaded.snapshot('0.14.2', 'stable').dismissedVersion).toBe('0.15.0');
    expect(reloaded.dismiss('not-a-version', '0.14.2', 'stable').dismissedVersion).toBe('');
    expect(reloaded.dismiss('0.15.0', '0.14.2', 'stable').dismissedVersion).toBe('0.15.0');

    const upgraded = reloaded.snapshot('0.15.0', 'stable');
    expect(upgraded.status).toBe('current');
    expect(upgraded.dismissedVersion).toBe('');
  });

  it('keeps channels isolated in separate cache entries', async () => {
    const dir = tempDir();
    const checker = createFakeCheck((opts) =>
      opts.channel === 'beta'
        ? makeResult({
            channel: 'beta',
            version: '0.16.0-beta.1',
            prerelease: true,
            asset: { name: 'tavern-in-agy-v0.16.0-beta.1.bundle.gz', url: 'https://github.com/o/r/releases/download/v0.16.0-beta.1/x' },
          })
        : makeResult(),
    );
    const store = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(store.snapshot('0.14.2', 'beta')).toMatchObject({ status: 'idle', version: '', checkedAtMs: 0 });

    await store.autoCheck({ currentVersion: '0.14.2', channel: 'beta', autoEnabled: true });
    expect(store.snapshot('0.14.2', 'stable')).toMatchObject({ status: 'available', version: '0.15.0' });
    expect(store.snapshot('0.14.2', 'beta')).toMatchObject({ status: 'available', version: '0.16.0-beta.1', prerelease: true });

    const raw = JSON.parse(fs.readFileSync(path.join(dir, UPDATE_CACHE_FILE), 'utf8'));
    expect(raw.format).toBe(1);
    expect(raw.channels.stable.latest.version).toBe('0.15.0');
    expect(raw.channels.beta.latest.version).toBe('0.16.0-beta.1');
  });

  it('normalizes available down to current and hides canInstall once installed version catches up', () => {
    const dir = tempDir();
    const store = createUpdateCheckStore(dir, { now: () => T0, check: createFakeCheck(() => makeResult()).fn });
    store.recordResult(makeResult({ version: '0.14.1', asset: undefined }), { currentVersion: '0.14.2', channel: 'stable' });
    const snapshot = store.snapshot('0.14.2', 'stable');
    expect(snapshot).toMatchObject({ status: 'current', version: '0.14.1', canInstall: false });
  });

  it('truncates notes and drops malformed cached assets on load', () => {
    const dir = tempDir();
    const store = createUpdateCheckStore(dir, { now: () => T0, check: createFakeCheck(() => makeResult()).fn });
    store.recordResult(makeResult({ notes: 'n'.repeat(13_000), asset: { name: 'x', url: 'https://github.com/o/r/x', sha256: 'bad' } }), {
      currentVersion: '0.14.2',
      channel: 'stable',
    });
    const snapshot = store.snapshot('0.14.2', 'stable');
    expect(snapshot.notes).toHaveLength(12_000);
    expect(snapshot.canInstall).toBe(true);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, UPDATE_CACHE_FILE), 'utf8'));
    expect(raw.channels.stable.latest.asset.sha256).toBeUndefined();
  });
});

describe('update-store: persistence, corruption and concurrency', () => {
  it('treats corrupt or foreign-format cache files as empty and rewrites them', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, UPDATE_CACHE_FILE), '{not valid json', 'utf8');
    const checker = createFakeCheck(() => makeResult());
    const store = createUpdateCheckStore(dir, { now: () => T0, check: checker.fn });
    expect(store.snapshot('0.14.2', 'stable').status).toBe('idle');
    await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, UPDATE_CACHE_FILE), 'utf8')).format).toBe(1);

    const dir2 = tempDir();
    fs.writeFileSync(path.join(dir2, UPDATE_CACHE_FILE), JSON.stringify({ format: 99, channels: {} }), 'utf8');
    const store2 = createUpdateCheckStore(dir2, { now: () => T0, check: checker.fn });
    expect(store2.snapshot('0.14.2', 'stable').status).toBe('idle');
  });

  it('deduplicates concurrent in-flight checks for the same channel and version', async () => {
    const dir = tempDir();
    const clock = createClock();
    let resolveFirst: ((result: UpdateCheckResult) => void) | null = null;
    const checker = createFakeCheck((_opts, call) => {
      if (call === 1) {
        return new Promise<UpdateCheckResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return makeResult();
    });
    const store = createUpdateCheckStore(dir, { now: clock.now, check: checker.fn });

    const first = store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    const second = store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(1);
    expect(resolveFirst).not.toBeNull();
    resolveFirst!(makeResult());
    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatchObject({ status: 'available', version: '0.15.0', cached: false });
    expect(b).toMatchObject({ status: 'available', version: '0.15.0', cached: false });
    expect(checker.state.calls).toBe(1);

    clock.set(T0 + 13 * HOUR);
    const third = await store.autoCheck({ currentVersion: '0.14.2', channel: 'stable', autoEnabled: true });
    expect(checker.state.calls).toBe(2);
    expect(third.cached).toBe(false);
  });

  it('writes atomically without leaving temp files and creates a missing nested data dir', () => {
    const root = tempDir();
    const dataDir = path.join(root, 'nested', 'plugin_data');
    const store = createUpdateCheckStore(dataDir, { now: () => T0, check: createFakeCheck(() => makeResult()).fn });
    store.recordResult(makeResult(), { currentVersion: '0.14.2', channel: 'stable' });
    store.dismiss('0.15.0', '0.14.2', 'stable');
    const entries = fs.readdirSync(dataDir);
    expect(entries).toEqual([UPDATE_CACHE_FILE]);
    expect(entries.some((name) => name.endsWith('.tmp'))).toBe(false);
    expect(readCachedUpdateAsset(dataDir, 'stable', '0.15.0')?.sha256).toBe(HEX);
    expect(readCachedUpdateAsset(dataDir, 'beta', '0.15.0')).toBeNull();
    expect(readCachedUpdateAsset(dataDir, 'stable', '0.14.9')).toBeNull();
  });

  it('recordResult preserves cached data for non-storable statuses and returns checkStatus', () => {
    const dir = tempDir();
    const store = createUpdateCheckStore(dir, { now: () => T0, check: createFakeCheck(() => makeResult()).fn });
    const stored = store.recordResult(makeResult(), { currentVersion: '0.14.2', channel: 'stable' });
    expect(stored).toMatchObject({ status: 'available', cached: false, checkedAtMs: T0 });

    const failed = store.recordResult(
      makeResult({ status: 'error', version: undefined, asset: undefined, canInstall: false }),
      { currentVersion: '0.14.2', channel: 'stable' },
    );
    expect(failed).toMatchObject({ status: 'available', version: '0.15.0', checkStatus: 'error', cached: false, checkedAtMs: T0 });
  });

  it('populates defaultReleaseUrl when idle and does not bind shared in-flight checks to the first caller signal', async () => {
    const dir = tempDir();
    let seenSignal: AbortSignal | undefined = new AbortController().signal;
    const checker = async (opts: CheckForUpdatesOptions) => {
      seenSignal = opts.signal;
      return makeResult();
    };
    const store = createUpdateCheckStore(dir, {
      now: () => T0,
      check: checker,
      defaultReleaseUrl: () => 'https://github.com/o/r/releases',
    });
    expect(store.snapshot('0.14.2', 'stable').releaseUrl).toBe('https://github.com/o/r/releases');

    const controller = new AbortController();
    controller.abort();
    const res = await store.autoCheck({
      currentVersion: '0.14.2',
      channel: 'stable',
      autoEnabled: true,
      signal: controller.signal,
    });
    expect(seenSignal).toBeUndefined();
    expect(res.status).toBe('available');
  });
});
