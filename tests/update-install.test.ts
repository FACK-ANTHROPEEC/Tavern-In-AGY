import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installPlugin,
  maintenancePaths,
  RECEIPT_NAME,
  RECOVERY_NAME,
} from '../lib/lifecycle.mjs';
import {
  collectPackage,
  encodePackage,
  releaseName,
  sha256,
} from '../lib/package.mjs';
import {
  startUpdate,
  updateStatus,
  runUpdateJob,
  runUpdateWorkerCli,
} from '../lib/update-manager.mjs';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function makeSource(version: string, extraFiles: Record<string, string> = {}): string {
  const dir = makeTempDir('tavern-up-src-');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'tavern-in-agy', version, private: true, type: 'module' }),
    'plugin.json': JSON.stringify({ name: 'tavern-in-agy', version }),
    'mcp_config.json': '{"mcpServers":{}}',
    'hooks.json': '{"tavern-rp-context":{}}',
    'dist/agy/mcp-server.js': "export const v = '" + version + "';",
    'dist/ui/index.html': '<html>' + version + '</html>',
    ...extraFiles,
  };
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  return dir;
}

function makePluginRoot(omit: string[] = []): string {
  const root = makeTempDir('tavern-up-root-');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'tavern-in-agy', version: '1.0.0', private: true, type: 'module' }),
    'project.json': JSON.stringify({ name: 'TavernInAGY', githubUrl: 'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY' }),
    'scripts/update-worker.mjs': '// worker placeholder\n',
    'lib/atomic-fs.mjs': '// placeholder\n',
    'lib/activity-probe.mjs': '// placeholder\n',
    'lib/proxy-detect.mjs': '// placeholder\n',
    'lib/proxy-fetch.mjs': '// placeholder\n',
    'lib/package.mjs': '// placeholder\n',
    'lib/lifecycle.mjs': '// placeholder\n',
    'lib/update-manager.mjs': '// placeholder\n',
  };
  for (const rel of omit) delete files[rel];
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  return root;
}

function assetFor(version: string, digest: string) {
  const name = releaseName(version);
  return {
    name,
    url: 'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/download/v' + version + '/' + name,
    sha256: digest,
  };
}

function makePlan(opts: {
  home: string;
  version: string;
  digest: string;
  mode?: 'download' | 'install';
  attemptId?: string;
  lockNonce?: string;
  expectedRoot?: string;
  job?: string;
}) {
  const paths = maintenancePaths(opts.home);
  return {
    format: 1,
    mode: opts.mode || 'install',
    home: opts.home,
    expectedRoot: opts.expectedRoot ?? paths.root,
    version: opts.version,
    asset: assetFor(opts.version, opts.digest),
    job: opts.job ?? path.join(paths.data, 'jobs', 'unit-job-' + Math.random().toString(36).slice(2)),
    lockNonce: opts.lockNonce || 'unit-nonce',
    attemptId: opts.attemptId || 'unit-attempt',
    nodePath: process.execPath,
  };
}

function binaryResponse(bytes: Buffer, url: string) {
  const copy = Buffer.from(bytes);
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: () => null },
    arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
  };
}

function readState(dataDir: string) {
  const file = path.join(dataDir, 'update-state.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readStateStatus(dataDir: string): string {
  const state = readState(dataDir);
  return state ? state.status : 'missing';
}

async function prepareInstalled(home: string, version = '1.0.0') {
  return installPlugin({ source: makeSource(version), home });
}

describe('runUpdateJob install flow', () => {
  it('completes a normal install in order and restores config registration', async () => {
    const home = makeTempDir('tavern-up-normal-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const plan = makePlan({
      home,
      version: '1.1.0',
      digest,
      attemptId: 'att-normal',
      lockNonce: 'nonce-normal',
    });
    const observed: string[] = [];
    let installingSeen = '';
    const fetcher = async (url: string) => {
      observed.push(readStateStatus(p.data));
      return binaryResponse(bundleBytes, url);
    };
    const probe = () => {
      observed.push(readStateStatus(p.data));
      return { busy: false, items: [] };
    };
    const installWrap = async (options: any) => {
      installingSeen = readStateStatus(p.data);
      return installPlugin(options);
    };

    const result = await runUpdateJob(plan, { fetcher, probe, install: installWrap });
    expect(result.status).toBe('completed');
    expect(observed).toEqual(['downloading', 'verifying', 'installing']);
    expect(installingSeen).toBe('installing');
    expect(readStateStatus(p.data)).toBe('completed');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.1.0');
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy'].enabled).toBe(true);
    expect(fs.existsSync(path.join(p.installed, RECEIPT_NAME))).toBe(true);
    expect(fs.existsSync(path.join(p.data, 'update.lock'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'update-cache', releaseName('1.1.0')))).toBe(false);
    expect(fs.existsSync(plan.job)).toBe(false);
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
  });

  it('fails when sha256 does not match without touching the installation', async () => {
    const home = makeTempDir('tavern-up-sha-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const plan = makePlan({ home, version: '1.1.0', digest: '0'.repeat(64) });
    let installCalled = false;

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(bytes, url),
      probe: () => ({ busy: false, items: [] }),
      install: async (options: any) => {
        installCalled = true;
        return installPlugin(options);
      },
    });

    expect(result.status).toBe('failed');
    expect(result.error).toContain('sha256');
    expect(installCalled).toBe(false);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(readStateStatus(p.data)).toBe('failed');
    expect(fs.existsSync(path.join(p.data, 'update-cache', releaseName('1.1.0')))).toBe(false);
  });

  it('fails when decodePackage rejects the downloaded bundle', async () => {
    const home = makeTempDir('tavern-up-decode-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const garbage = Buffer.from('not a gzip bundle');
    const plan = makePlan({ home, version: '1.1.0', digest: sha256(garbage) });

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(garbage, url),
      probe: () => ({ busy: false, items: [] }),
    });

    expect(result.status).toBe('failed');
    expect(result.error).toContain('安装包');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(readStateStatus(p.data)).toBe('failed');
    expect(fs.existsSync(path.join(p.data, 'update-cache', releaseName('1.1.0')))).toBe(false);
  });

  it('stops at ready for mode download and keeps a verified cache', async () => {
    const home = makeTempDir('tavern-up-download-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const plan = makePlan({ home, version: '1.1.0', digest, mode: 'download', attemptId: 'att-dl' });
    let fetchCalls = 0;

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => {
        fetchCalls += 1;
        return binaryResponse(bundleBytes, url);
      },
      probe: () => ({ busy: false, items: [] }),
    });

    expect(result.status).toBe('ready');
    expect(result.busyItems).toBeUndefined();
    expect(fetchCalls).toBe(1);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    const cachePath = path.join(p.data, 'update-cache', releaseName('1.1.0'));
    expect(fs.existsSync(cachePath)).toBe(true);
    expect(sha256(fs.readFileSync(cachePath))).toBe(digest);
    expect(fs.existsSync(path.join(p.data, 'update.lock'))).toBe(false);
    expect(fs.existsSync(plan.job)).toBe(false);
    expect(readStateStatus(p.data)).toBe('ready');
  });

  it('stops at ready when activity probe blocks during verifying', async () => {
    const home = makeTempDir('tavern-up-busy-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const plan = makePlan({ home, version: '1.1.0', digest, mode: 'install' });
    let installCalled = false;

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(bundleBytes, url),
      probe: () => ({
        busy: true,
        items: [{ id: 'director-dispatched', level: 'block', label: '回合进行中' }],
      }),
      install: async (options: any) => {
        installCalled = true;
        return installPlugin(options);
      },
    });

    expect(result.status).toBe('ready');
    expect(result.busyItems).toEqual([
      { id: 'director-dispatched', level: 'block', label: '回合进行中', source: 'disk' },
    ]);
    expect(installCalled).toBe(false);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.data, 'update-cache', releaseName('1.1.0')))).toBe(true);
    expect(readStateStatus(p.data)).toBe('ready');
  });

  it('aborts before promote and returns to ready when the last probe detects activity', async () => {
    const home = makeTempDir('tavern-up-promote-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const plan = makePlan({ home, version: '1.1.0', digest, mode: 'install' });
    let probeCalls = 0;

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(bundleBytes, url),
      probe: () => {
        probeCalls += 1;
        if (probeCalls === 1) return { busy: false, items: [] };
        return { busy: true, items: [{ id: 'turn-inflight', level: 'block', label: '回合进行中' }] };
      },
    });

    expect(result.status).toBe('ready');
    expect(probeCalls).toBeGreaterThanOrEqual(2);
    expect(result.busyItems).toEqual([
      { id: 'turn-inflight', level: 'block', label: '回合进行中', source: 'disk' },
    ]);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy'].enabled).toBe(true);
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(readStateStatus(p.data)).toBe('ready');
  });

  it('reuses the verified cache on a second install without downloading again', async () => {
    const home = makeTempDir('tavern-up-cache-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const downloadPlan = makePlan({
      home,
      version: '1.1.0',
      digest,
      mode: 'download',
      attemptId: 'att-dl',
      lockNonce: 'nonce-dl',
    });
    let downloadFetches = 0;
    const first = await runUpdateJob(downloadPlan, {
      fetcher: async (url: string) => {
        downloadFetches += 1;
        return binaryResponse(bundleBytes, url);
      },
      probe: () => ({ busy: false, items: [] }),
    });
    expect(first.status).toBe('ready');
    expect(downloadFetches).toBe(1);
    const cachePath = path.join(p.data, 'update-cache', releaseName('1.1.0'));
    expect(fs.existsSync(cachePath)).toBe(true);

    const installPlan = makePlan({
      home,
      version: '1.1.0',
      digest,
      mode: 'install',
      attemptId: 'att-install',
      lockNonce: 'nonce-install',
    });
    let secondFetches = 0;
    const second = await runUpdateJob(installPlan, {
      fetcher: async () => {
        secondFetches += 1;
        throw new Error('不应重新下载');
      },
      probe: () => ({ busy: false, items: [] }),
    });
    expect(second.status).toBe('completed');
    expect(secondFetches).toBe(0);
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.1.0');
    expect(fs.existsSync(cachePath)).toBe(false);
  });

  it('marks rolled-back and keeps the old version when install fails after promotion', async () => {
    const home = makeTempDir('tavern-up-rollback-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const plan = makePlan({ home, version: '1.1.0', digest, mode: 'install' });

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(bundleBytes, url),
      probe: () => ({ busy: false, items: [] }),
      install: async (options: any) =>
        installPlugin({
          ...options,
          afterPromote: () => {
            throw new Error('模拟安装后失败');
          },
        }),
    });

    expect(result.status).toBe('rolled-back');
    expect(result.error).toContain('模拟安装后失败');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    const cfg = JSON.parse(fs.readFileSync(p.config, 'utf8'));
    expect(cfg.plugins['tavern-in-agy'].enabled).toBe(true);
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);
    expect(readStateStatus(p.data)).toBe('rolled-back');
  });

  it('rejects installation when expectedRoot does not match the actual root', async () => {
    const home = makeTempDir('tavern-up-rootpin-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const wrongRoot = path.join(home, 'other-root');
    const plan = makePlan({
      home,
      version: '1.1.0',
      digest,
      mode: 'install',
      expectedRoot: wrongRoot,
    });

    const result = await runUpdateJob(plan, {
      fetcher: async (url: string) => binaryResponse(bundleBytes, url),
      probe: () => ({ busy: false, items: [] }),
    });

    expect(result.status).toBe('failed');
    expect(result.error).toContain('安装路径');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('1.0.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(false);

    await expect(
      installPlugin({ source: makeSource('1.2.0'), home, expectedRoot: wrongRoot }),
    ).rejects.toThrow('安装路径');
  });
});

describe('startUpdate', () => {
  it('returns version-changed and does not launch a worker when the version differs from confirmation', async () => {
    const home = makeTempDir('tavern-up-home-');
    const dataDir = makeTempDir('tavern-up-data-');
    const pluginRoot = makePluginRoot();
    const spawnCalls: any[] = [];
    const spawn = (...args: any[]) => {
      spawnCalls.push(args);
      return { unref() {}, on() {} };
    };
    const digest = sha256(Buffer.from('bundle'));

    const res = await startUpdate({
      dataDir,
      home,
      version: '1.1.0',
      confirmedVersion: '1.0.0',
      mode: 'install',
      asset: assetFor('1.1.0', digest),
      attemptId: 'att-vc',
      pluginRoot,
      spawn,
    });
    expect(res).toEqual({ status: 'version-changed', version: '1.1.0' });
    expect(spawnCalls.length).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'update.lock'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'update-state.json'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'jobs'))).toBe(false);

    const res2 = await startUpdate({
      dataDir,
      home,
      version: '1.1.0',
      mode: 'install',
      asset: assetFor('1.2.0', digest),
      attemptId: 'att-vc2',
      pluginRoot,
      spawn,
    });
    expect(res2.status).toBe('version-changed');
    expect(spawnCalls.length).toBe(0);
  });

  it('starts a detached worker once and rejects repeated clicks while the lock is held', async () => {
    const home = makeTempDir('tavern-up-home-');
    const dataDir = makeTempDir('tavern-up-data-');
    const pluginRoot = makePluginRoot();
    const calls: any[] = [];
    const spawn = (...args: any[]) => {
      calls.push(args);
      return { unref() {}, on() {} };
    };
    const asset = assetFor('1.1.0', sha256(Buffer.from('bundle')));

    const res = await startUpdate({
      dataDir,
      home,
      version: '1.1.0',
      mode: 'install',
      asset,
      attemptId: 'att-1',
      execPath: process.execPath,
      pluginRoot,
      spawn,
    });
    expect(res).toEqual({ status: 'preparing', version: '1.1.0', attemptId: 'att-1' });
    expect(calls.length).toBe(1);

    const [execPath, argv, options] = calls[0];
    expect(execPath).toBe(process.execPath);
    expect(Array.isArray(argv)).toBe(true);
    expect(argv.length).toBe(2);
    const workerPath = argv[0];
    const planPath = argv[1];
    expect(workerPath.endsWith(path.join('bootstrap', 'scripts', 'update-worker.mjs'))).toBe(true);
    expect(path.basename(planPath)).toBe('plan.json');
    expect(options.detached).toBe(true);
    expect(options.windowsHide).toBe(true);
    expect(options.cwd).toBe(os.tmpdir());
    expect(options.stdio[0]).toBe('ignore');
    expect(options.stdio[1]).toBe('ignore');
    expect(typeof options.stdio[2]).toBe('number');

    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    expect(plan.format).toBe(1);
    expect(plan.mode).toBe('install');
    expect(plan.home).toBe(maintenancePaths(home).home);
    expect(plan.version).toBe('1.1.0');
    expect(plan.attemptId).toBe('att-1');
    expect(plan.nodePath).toBe(process.execPath);
    expect(plan.expectedRoot).toBe(maintenancePaths(home).root);
    expect(plan.asset.name).toBe(releaseName('1.1.0'));
    expect(plan.asset.sha256).toBe(asset.sha256);
    expect(plan.lockNonce).toBeTruthy();
    expect(plan.job).toBe(path.dirname(planPath));
    expect(fs.existsSync(path.join(plan.job, 'bootstrap', 'package.json'))).toBe(true);
    expect(fs.existsSync(path.join(plan.job, 'bootstrap', 'project.json'))).toBe(true);
    expect(fs.existsSync(path.join(plan.job, 'bootstrap', 'scripts', 'update-worker.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(plan.job, 'bootstrap', 'lib', 'update-manager.mjs'))).toBe(true);

    const state = readState(dataDir);
    expect(state.status).toBe('preparing');
    expect(state.version).toBe('1.1.0');
    expect(state.attemptId).toBe('att-1');
    const lock = JSON.parse(fs.readFileSync(path.join(dataDir, 'update.lock'), 'utf8'));
    expect(lock.pid).toBe(process.pid);
    expect(lock.nonce).toBe(plan.lockNonce);
    expect(typeof lock.startedAt).toBe('number');
    expect(fs.existsSync(path.join(dataDir, 'update-worker.log'))).toBe(true);

    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(dataDir, 'update.lock')).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(dataDir, 'update-state.json')).mode & 0o777).toBe(0o600);
      expect(fs.statSync(planPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(dataDir, 'update-worker.log')).mode & 0o777).toBe(0o600);
    }

    await expect(
      startUpdate({
        dataDir,
        home,
        version: '1.1.0',
        mode: 'install',
        asset,
        attemptId: 'att-2',
        pluginRoot,
        spawn,
      }),
    ).rejects.toThrow('更新正在进行');
    expect(calls.length).toBe(1);
    expect(readState(dataDir).attemptId).toBe('att-1');
  });

  it('takes over an abandoned self-lock when selfLockGraceMs expires and prunes old job dirs', async () => {
    const home = makeTempDir('tavern-up-self-home-');
    const dataDir = makeTempDir('tavern-up-self-data-');
    const pluginRoot = makePluginRoot();
    const staleJobDir = path.join(dataDir, 'jobs', 'old-job');
    fs.mkdirSync(staleJobDir, { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(staleJobDir, twoHoursAgo, twoHoursAgo);
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'stale-self', startedAt: Date.now() - 120_000 }),
      'utf8',
    );
    const calls: any[] = [];
    const spawn = (...args: any[]) => {
      calls.push(args);
      return { unref() {}, on() {} };
    };
    const asset = assetFor('1.1.0', sha256(Buffer.from('bundle')));

    const res = await startUpdate({
      dataDir,
      home,
      version: '1.1.0',
      mode: 'install',
      asset,
      attemptId: 'att-self-grace',
      pluginRoot,
      selfLockGraceMs: 90_000,
      recoverBeforeStage: true,
      spawn,
    });
    expect(res).toEqual({ status: 'preparing', version: '1.1.0', attemptId: 'att-self-grace' });
    expect(calls.length).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'update.lock'), 'utf8')).nonce).not.toBe('stale-self');
    expect(fs.existsSync(staleJobDir)).toBe(false);
  });

  it('replaces a stale lock from a dead process but never touches a live pid', async () => {
    const home = makeTempDir('tavern-up-home-');
    const pluginRoot = makePluginRoot();
    const spawn = () => ({ unref() {}, on() {} });
    const asset = assetFor('1.1.0', sha256(Buffer.from('bundle')));

    const deadDataDir = makeTempDir('tavern-up-dead-');
    fs.writeFileSync(
      path.join(deadDataDir, 'update.lock'),
      JSON.stringify({ pid: 99999999, nonce: 'old-nonce', startedAt: Date.now() }),
      'utf8',
    );
    const res1 = await startUpdate({
      dataDir: deadDataDir,
      home,
      version: '1.1.0',
      mode: 'download',
      asset,
      attemptId: 'att-dead',
      pluginRoot,
      spawn,
    });
    expect(res1.status).toBe('preparing');
    const lock1 = JSON.parse(fs.readFileSync(path.join(deadDataDir, 'update.lock'), 'utf8'));
    expect(lock1.nonce).not.toBe('old-nonce');
    expect(lock1.pid).toBe(process.pid);

    // A live worker pid is never taken over, even when the timestamp looks expired:
    // rolling back or double-starting while a hung worker is alive is worse than waiting.
    const expiredDataDir = makeTempDir('tavern-up-expired-');
    const expiredLock = { pid: process.pid, nonce: 'expired-nonce', startedAt: Date.now() - 16 * 60 * 1000 };
    fs.writeFileSync(path.join(expiredDataDir, 'update.lock'), JSON.stringify(expiredLock), 'utf8');
    await expect(
      startUpdate({
        dataDir: expiredDataDir,
        home,
        version: '1.1.0',
        mode: 'download',
        asset,
        attemptId: 'att-expired',
        pluginRoot,
        spawn,
      }),
    ).rejects.toThrow('更新正在进行');
    const lock2 = JSON.parse(fs.readFileSync(path.join(expiredDataDir, 'update.lock'), 'utf8'));
    expect(lock2).toEqual(expiredLock);
    expect(fs.existsSync(path.join(expiredDataDir, 'update-state.json'))).toBe(false);
    expect(fs.existsSync(path.join(expiredDataDir, 'jobs'))).toBe(false);
  });

  it('refuses to stage when a required bootstrap file is missing and leaves no lock behind', async () => {
    const home = makeTempDir('tavern-up-home-');
    const dataDir = makeTempDir('tavern-up-data-');
    const pluginRoot = makePluginRoot(['lib/proxy-fetch.mjs']);
    const calls: any[] = [];
    const spawn = (...args: any[]) => {
      calls.push(args);
      return { unref() {}, on() {} };
    };
    const asset = assetFor('1.1.0', sha256(Buffer.from('bundle')));

    await expect(
      startUpdate({
        dataDir,
        home,
        version: '1.1.0',
        mode: 'install',
        asset,
        attemptId: 'att-missing',
        pluginRoot,
        spawn,
      }),
    ).rejects.toThrow('缺少更新所需文件: lib/proxy-fetch.mjs');
    expect(calls.length).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'update.lock'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'update-state.json'))).toBe(false);
    const jobsDir = path.join(dataDir, 'jobs');
    expect(fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir) : []).toEqual([]);
  });

  it('does not steal an unreadable lock file that was just written', async () => {
    const home = makeTempDir('tavern-up-home-');
    const dataDir = makeTempDir('tavern-up-fresh-');
    const pluginRoot = makePluginRoot();
    const spawn = () => ({ unref() {}, on() {} });
    const asset = assetFor('1.1.0', sha256(Buffer.from('bundle')));
    fs.writeFileSync(path.join(dataDir, 'update.lock'), '{ not json', 'utf8');

    await expect(
      startUpdate({
        dataDir,
        home,
        version: '1.1.0',
        mode: 'download',
        asset,
        attemptId: 'att-fresh',
        pluginRoot,
        spawn,
      }),
    ).rejects.toThrow('更新正在进行');
    expect(fs.readFileSync(path.join(dataDir, 'update.lock'), 'utf8')).toBe('{ not json');
  });
});

describe('updateStatus', () => {
  it('reports failed when the worker process died while in flight and appends the last log line', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    const at = Date.now() - 6000;
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'downloading', version: '2.0.0', attemptId: 'a1', at }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: 99999999, nonce: 'dead', startedAt: at }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update-worker.log'),
      '[t1] line one\n[t2] 下载中断\n',
      'utf8',
    );

    const status = updateStatus(dataDir, '1.0.0');
    expect(status.status).toBe('failed');
    expect(status.error).toContain('更新进程异常退出');
    expect(status.error).toContain('下载中断');
    expect(readState(dataDir).status).toBe('failed');
  });

  it('keeps in-flight status while the lock pid is alive within the grace window', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    const at = Date.now() - 6000;
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'downloading', version: '2.0.0', attemptId: 'a1', at }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'alive', startedAt: at }),
      'utf8',
    );
    const status = updateStatus(dataDir, '1.0.0');
    expect(status.status).toBe('downloading');
    expect(status.version).toBe('2.0.0');
  });

  it('never times out a live worker early and only fails it after the watchdog cap', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    const at = Date.now() - 181 * 1000;
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'verifying', version: '2.0.0', attemptId: 'a1', at }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'alive', startedAt: at }),
      'utf8',
    );
    // Still within the worker's own 10-minute watchdog: a slow download must not be failed.
    const status = updateStatus(dataDir, '1.0.0');
    expect(status.status).toBe('verifying');
    expect(readState(dataDir).status).toBe('verifying');

    const hungAt = Date.now() - 13 * 60 * 1000;
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'verifying', version: '2.0.0', attemptId: 'a1', at: hungAt }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'alive', startedAt: hungAt }),
      'utf8',
    );
    const hung = updateStatus(dataDir, '1.0.0');
    expect(hung.status).toBe('failed');
    expect(hung.error).toContain('更新超时');
  });

  it('clears completed and ready states once the current version catches up', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'completed', version: '2.0.0', attemptId: 'a1', at: Date.now() }),
      'utf8',
    );
    expect(updateStatus(dataDir, '1.9.0').status).toBe('completed');
    expect(updateStatus(dataDir, '2.0.0')).toEqual({ status: 'idle' });
    expect(fs.existsSync(path.join(dataDir, 'update-state.json'))).toBe(false);

    const busyItems = [{ id: 'turn', level: 'block', label: '回合进行中', source: 'disk' }];
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'ready', version: '2.0.0', attemptId: 'a2', busyItems, at: Date.now() }),
      'utf8',
    );
    const pending = updateStatus(dataDir, '1.9.0');
    expect(pending.status).toBe('ready');
    expect(pending.busyItems).toEqual(busyItems);
    expect(updateStatus(dataDir, '2.1.0')).toEqual({ status: 'idle' });
    expect(fs.existsSync(path.join(dataDir, 'update-state.json'))).toBe(false);
  });

  it('clears failed and rolled-back states after ten minutes', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({
        status: 'failed',
        version: '2.0.0',
        attemptId: 'a1',
        error: '安装包 sha256 校验失败',
        at: Date.now() - 11 * 60 * 1000,
      }),
      'utf8',
    );
    expect(updateStatus(dataDir, '1.0.0')).toEqual({ status: 'idle' });
    expect(fs.existsSync(path.join(dataDir, 'update-state.json'))).toBe(false);

    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({
        status: 'rolled-back',
        version: '2.0.0',
        attemptId: 'a2',
        error: '模拟失败',
        at: Date.now() - 60 * 1000,
      }),
      'utf8',
    );
    const recent = updateStatus(dataDir, '1.0.0');
    expect(recent.status).toBe('rolled-back');
    expect(recent.error).toBe('模拟失败');
  });

  it('accepts an options object as the second argument', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    const now = Date.now();
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'ready', version: '2.0.0', attemptId: 'a1', busyItems: [], at: now - 60000 }),
      'utf8',
    );
    expect(updateStatus(dataDir, { currentVersion: '1.9.0', now }).status).toBe('ready');
    expect(updateStatus(dataDir, { currentVersion: '2.0.0', now })).toEqual({ status: 'idle' });
    // No lock file at all: the worker is treated as gone after the 5 s grace window.
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'downloading', version: '2.0.0', attemptId: 'a2', at: 0 }),
      'utf8',
    );
    const gone = updateStatus(dataDir, { currentVersion: '1.0.0', now: 181 * 1000 });
    expect(gone.status).toBe('failed');
    expect(gone.error).toContain('更新进程异常退出');
  });

  it('returns idle when no state exists and filters by attemptId', () => {
    const dataDir = makeTempDir('tavern-up-status-');
    expect(updateStatus(dataDir, '1.0.0')).toEqual({ status: 'idle' });
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'ready', version: '2.0.0', attemptId: 'a1', at: Date.now() }),
      'utf8',
    );
    expect(updateStatus(dataDir, '1.0.0', 'other')).toEqual({ status: 'idle' });
    expect(updateStatus(dataDir, '1.0.0', 'a1').status).toBe('ready');
  });
});

describe('runUpdateWorkerCli', () => {
  it('does not clobber the state of a live worker that owns the lock', async () => {
    const dataDir = makeTempDir('tavern-up-cli-');
    const jobDir = path.join(dataDir, 'jobs', 'job-loser');
    fs.mkdirSync(jobDir, { recursive: true });
    const plan = makePlan({
      home: makeTempDir('tavern-up-cli-home-'),
      version: '1.1.0',
      digest: 'a'.repeat(64),
      job: jobDir,
      lockNonce: 'loser-nonce',
      attemptId: 'att-loser',
    });
    const planPath = path.join(jobDir, 'plan.json');
    fs.writeFileSync(planPath, JSON.stringify(plan), 'utf8');
    // Another live worker owns the lock and is still downloading.
    fs.writeFileSync(
      path.join(dataDir, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'winner-nonce', startedAt: Date.now() }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dataDir, 'update-state.json'),
      JSON.stringify({ status: 'downloading', version: '1.1.0', attemptId: 'att-winner', at: Date.now() }),
      'utf8',
    );

    const result = await runUpdateWorkerCli([planPath]);
    expect(result.status).toBe('failed');
    expect(readState(dataDir).status).toBe('downloading');
    expect(readState(dataDir).attemptId).toBe('att-winner');
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'update.lock'), 'utf8')).nonce).toBe('winner-nonce');
  });

  it('does not run recovery when losing the update.lock race', async () => {
    const home = makeTempDir('tavern-up-loser-rec-home-');
    await prepareInstalled(home, '1.0.0');
    const p = maintenancePaths(home);
    const id = 'winner-in-progress';
    const backupPlugin = path.join(p.data, 'backups', id, 'plugin');
    fs.mkdirSync(backupPlugin, { recursive: true });
    fs.cpSync(p.installed, backupPlugin, { recursive: true });
    fs.writeFileSync(
      path.join(p.installed, 'dist', 'agy', 'mcp-server.js'),
      "export const v = '2.0.0';",
      'utf8',
    );
    fs.writeFileSync(
      path.join(p.data, RECOVERY_NAME),
      JSON.stringify({
        id,
        previous: { enabled: true },
        replacement: 'directory',
        hadInstallation: true,
        phase: 'verifying',
        backupComplete: true,
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(p.data, 'update.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'winner-nonce', startedAt: Date.now() }),
      'utf8',
    );
    const plan = makePlan({
      home,
      version: '1.1.0',
      digest: 'a'.repeat(64),
      lockNonce: 'loser-nonce',
      attemptId: 'att-loser',
    });

    await expect(runUpdateJob(plan)).rejects.toThrow('更新正在进行');
    expect(fs.readFileSync(path.join(p.installed, 'dist', 'agy', 'mcp-server.js'), 'utf8')).toContain('2.0.0');
    expect(fs.existsSync(path.join(p.data, RECOVERY_NAME))).toBe(true);
  });

  it('rejects mismatched checksum filenames and unsafe final response URLs', async () => {
    const home = makeTempDir('tavern-up-sec-home-');
    await prepareInstalled(home, '1.0.0');
    const bundleBytes = encodePackage(collectPackage(makeSource('1.1.0')));
    const digest = sha256(bundleBytes);
    const name = releaseName('1.1.0');
    const checksumUrl =
      'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/download/v1.1.0/' + name + '.sha256';
    const basePlan = {
      format: 1,
      mode: 'download',
      home,
      expectedRoot: maintenancePaths(home).root,
      version: '1.1.0',
      asset: {
        name,
        url: 'https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY/releases/download/v1.1.0/' + name,
        checksumUrl,
      },
      job: path.join(maintenancePaths(home).data, 'jobs', 'sec-job'),
      lockNonce: 'sec-nonce',
      attemptId: 'att-sec',
      nodePath: process.execPath,
    };

    const badChecksum = await runUpdateJob(basePlan, {
      fetcher: async (url: string) =>
        url === checksumUrl
          ? binaryResponse(Buffer.from(digest + '  other-file.bundle.gz\n'), url)
          : binaryResponse(bundleBytes, url),
      probe: () => ({ busy: false, items: [] }),
    });
    expect(badChecksum.status).toBe('failed');
    expect(badChecksum.error).toContain('校验文件');

    const badPort = await runUpdateJob(
      { ...basePlan, asset: assetFor('1.1.0', digest), lockNonce: 'sec-port' },
      {
        fetcher: async () =>
          binaryResponse(bundleBytes, 'https://release-assets.githubusercontent.com:8443/asset.bin'),
        probe: () => ({ busy: false, items: [] }),
      },
    );
    expect(badPort.status).toBe('failed');
    expect(badPort.error).toContain('非法端口');

    await expect(
      runUpdateJob({
        ...basePlan,
        asset: {
          name,
          url: 'https://github.com/evil-attacker/hijack-repo/releases/download/v1.1.0/' + name,
          sha256: digest,
        },
        lockNonce: 'sec-repo',
      }),
    ).rejects.toThrow('不属于当前项目仓库');
  });
});
