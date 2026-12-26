import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { atomicWriteJson, atomicWriteFile } from './atomic-fs.mjs';
import { decodePackage, releaseName, sha256 } from './package.mjs';
import {
  installPlugin,
  maintenancePaths,
  recoverInterruptedInstall,
  removeTreeEntries,
} from './lifecycle.mjs';

export const UPDATE_STATE_NAME = 'update-state.json';
export const UPDATE_LOCK_NAME = 'update.lock';
export const UPDATE_LOG_NAME = 'update-worker.log';
export const UPDATE_CACHE_DIR = 'update-cache';
export const UPDATE_JOBS_DIR = 'jobs';

const IN_FLIGHT = new Set(['preparing', 'downloading', 'verifying', 'installing']);
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 90 * 1000;
const DOWNLOAD_RETRIES = 1;
const HEADER_TIMEOUT_MS = 30 * 1000;
const WORKER_WATCHDOG_MS = 10 * 60 * 1000;
/** A live worker is only reported as timed out after its own watchdog cap plus a margin. */
const LIVE_WORKER_TIMEOUT_MS = WORKER_WATCHDOG_MS + 2 * 60 * 1000;
const DEAD_PROCESS_GRACE_MS = 5 * 1000;
const TERMINAL_RETENTION_MS = 10 * 60 * 1000;
const MAX_ERROR_LENGTH = 240;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const BOOTSTRAP_REQUIRED_FILES = [
  'package.json',
  'project.json',
  'scripts/update-worker.mjs',
  'lib/atomic-fs.mjs',
  'lib/activity-probe.mjs',
  'lib/proxy-detect.mjs',
  'lib/proxy-fetch.mjs',
  'lib/package.mjs',
  'lib/lifecycle.mjs',
  'lib/update-manager.mjs',
];

function defaultPluginRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function statePathOf(dataDir) {
  return join(resolve(dataDir), UPDATE_STATE_NAME);
}

function lockPathOf(dataDir) {
  return join(resolve(dataDir), UPDATE_LOCK_NAME);
}

function logPathOf(dataDir) {
  return join(resolve(dataDir), UPDATE_LOG_NAME);
}

function readJsonFile(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return null;
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function writeState(dataDir, state) {
  atomicWriteJson(statePathOf(dataDir), state, { mode: 0o600 });
}

function readState(dataDir) {
  return readJsonFile(statePathOf(dataDir));
}

function clearState(dataDir) {
  try {
    const target = statePathOf(dataDir);
    if (existsSync(target)) unlinkSync(target);
  } catch {
    // ignore state cleanup failure
  }
}

function safeLstat(target) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function appendLog(logPath, message) {
  if (!logPath) return;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    const text = String(message ?? '').replace(/\r?\n/g, ' ').slice(0, 500);
    appendFileSync(logPath, '[' + new Date().toISOString() + '] ' + text + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // logging must never break updates
  }
}

function lastLogLine(logPath) {
  try {
    const buffer = readFileSync(logPath);
    if (!buffer.length) return '';
    const tail = buffer.slice(Math.max(0, buffer.length - 8192)).toString('utf8');
    const lines = tail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return (lines[lines.length - 1] || '').slice(0, 200);
  } catch {
    return '';
  }
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  };
}

export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (va.core[i] !== vb.core[i]) return va.core[i] > vb.core[i] ? 1 : -1;
  }
  if (!va.pre.length && !vb.pre.length) return 0;
  if (!va.pre.length) return 1;
  if (!vb.pre.length) return -1;
  const length = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < length; i += 1) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const dx = Number(x);
      const dy = Number(y);
      if (dx !== dy) return dx > dy ? 1 : -1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

function isCurrentAtLeast(currentVersion, targetVersion) {
  const result = compareVersions(currentVersion, targetVersion);
  return result !== null && result >= 0;
}

function normalizeDigest(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : '';
}

function publicState(state) {
  const out = { status: state.status };
  if (state.version !== undefined) out.version = state.version;
  if (state.attemptId !== undefined) out.attemptId = state.attemptId;
  if (state.error !== undefined) out.error = state.error;
  if (state.busyItems !== undefined) out.busyItems = state.busyItems;
  if (state.at !== undefined) out.at = state.at;
  return out;
}

function readExpectedGithubRepo(pluginRoot) {
  const root = resolve(pluginRoot || defaultPluginRoot());
  const project = readJsonFile(join(root, 'project.json'));
  const rawUrl = typeof project?.githubUrl === 'string' ? project.githubUrl.trim() : '';
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname.replace(/\.git$/i, '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    return { owner: parts[0].toLowerCase(), repo: parts[1].toLowerCase() };
  } catch {
    return null;
  }
}

function validateGithubReleaseUrl(raw, expectedFileName, label, expectedRepo = null) {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    throw new Error(label + '无效');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'github.com' ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(label + '必须是 github.com 的 HTTPS 下载地址');
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 6 || segments[2] !== 'releases' || segments[3] !== 'download') {
    throw new Error(label + '格式无效');
  }
  const [owner, repo, , , tag, fileName] = segments;
  for (const part of [owner, repo, tag]) {
    if (!part || part.startsWith('.') || part.includes('..')) throw new Error(label + '格式无效');
  }
  if (expectedRepo && (owner.toLowerCase() !== expectedRepo.owner || repo.toLowerCase() !== expectedRepo.repo)) {
    throw new Error(label + '不属于当前项目仓库');
  }
  let decoded;
  try {
    decoded = decodeURIComponent(fileName);
  } catch {
    decoded = fileName;
  }
  if (decoded !== expectedFileName) throw new Error(label + '文件名不匹配');
}

function validateResponseUrl(responseUrl, label) {
  if (!responseUrl || typeof responseUrl !== 'string') return;
  let parsed;
  try {
    parsed = new URL(responseUrl);
  } catch {
    throw new Error(label + '最终地址无效');
  }
  if (parsed.protocol !== 'https:') throw new Error(label + '最终地址不是 HTTPS');
  if (parsed.port || parsed.username || parsed.password || parsed.hash) {
    throw new Error(label + '最终地址包含非法端口、凭据或片段');
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    host === 'github.com' ||
    (host.endsWith('.githubusercontent.com') && host.length > '.githubusercontent.com'.length);
  if (!allowed) throw new Error(label + '最终地址不受信任: ' + host);
}

function normalizeAsset(asset, version, expectedRepo = null) {
  if (!asset || typeof asset !== 'object') throw new Error('更新资产信息无效');
  const name = typeof asset.name === 'string' ? asset.name : '';
  if (name !== releaseName(version)) return null;
  validateGithubReleaseUrl(asset.url, name, '安装包下载地址', expectedRepo);
  let digest = '';
  if (asset.sha256 !== undefined && asset.sha256 !== null && asset.sha256 !== '') {
    digest = normalizeDigest(asset.sha256);
    if (!digest) throw new Error('安装包 sha256 校验值无效');
  }
  let checksumUrl;
  if (asset.checksumUrl !== undefined && asset.checksumUrl !== null && asset.checksumUrl !== '') {
    checksumUrl = String(asset.checksumUrl);
    validateGithubReleaseUrl(checksumUrl, name + '.sha256', '校验文件下载地址', expectedRepo);
  }
  if (!digest && !checksumUrl) throw new Error('缺少安装包校验信息');
  const normalized = { name, url: String(asset.url) };
  if (digest) normalized.sha256 = digest;
  if (checksumUrl) normalized.checksumUrl = checksumUrl;
  return normalized;
}

function validatePlan(plan, expectedRepo = null) {
  if (!plan || typeof plan !== 'object' || plan.format !== 1) throw new Error('更新计划无效');
  if (plan.mode !== 'download' && plan.mode !== 'install') throw new Error('更新模式无效');
  if (typeof plan.version !== 'string' || !VERSION_PATTERN.test(plan.version)) throw new Error('更新版本号无效');
  if (typeof plan.home !== 'string' || !plan.home) throw new Error('更新安装位置无效');
  const normalized = normalizeAsset(plan.asset, plan.version, expectedRepo);
  if (!normalized) throw new Error('更新资产与版本不匹配');
}

function readLockFile(lockPath) {
  return readJsonFile(lockPath);
}

function isStaleLock(lock, nowMs, fileMtimeMs, { selfPid = process.pid, selfLockGraceMs = 0 } = {}) {
  if (!lock) return fileMtimeMs ? nowMs - fileMtimeMs > 60 * 1000 : true;
  if (
    selfLockGraceMs > 0 &&
    Number(lock.pid) === selfPid &&
    nowMs - Number(lock.startedAt || 0) >= selfLockGraceMs
  ) {
    return true;
  }
  // Only a dead worker pid makes a lock stale, whatever the timestamp says: an age-only rule could
  // roll back (or double-start) while a hung worker is still alive. The worker has its own watchdog
  // so it cannot hold the lock forever.
  return !isPidAlive(Number(lock.pid));
}

function acquireUpdateLock(dataDir, nowMs, staleOptions = {}) {
  const lockPath = lockPathOf(dataDir);
  mkdirSync(resolve(dataDir), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const lock = { pid: process.pid, nonce: randomUUID(), startedAt: nowMs };
    try {
      writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      try {
        chmodSync(lockPath, 0o600);
      } catch {
        // best-effort permission tightening
      }
      return lock;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const existing = readLockFile(lockPath);
      const stat = safeLstat(lockPath);
      if (!isStaleLock(existing, nowMs, stat ? stat.mtimeMs : 0, staleOptions)) {
        throw new Error('更新正在进行');
      }
      // Re-read right before unlinking: never remove a lock that changed since it was judged stale.
      const latest = readLockFile(lockPath);
      const latestStat = safeLstat(lockPath);
      if (!isStaleLock(latest, nowMs, latestStat ? latestStat.mtimeMs : 0, staleOptions)) {
        throw new Error('更新正在进行');
      }
      if ((existing?.nonce ?? null) !== (latest?.nonce ?? null)) {
        throw new Error('更新正在进行');
      }
      try {
        unlinkSync(lockPath);
      } catch {
        // another process may have refreshed it; retry loop handles conflict
      }
    }
  }
  throw new Error('更新正在进行');
}

function releaseLockIfOwner(dataDir, nonce) {
  if (!nonce) return;
  const lockPath = lockPathOf(dataDir);
  try {
    const existing = readLockFile(lockPath);
    if (!existing) return;
    if (existing.nonce !== nonce) return;
    unlinkSync(lockPath);
  } catch {
    // ignore lock release failure
  }
}

function takeoverUpdateLock(dataDir, nonce, nowMs) {
  const lockPath = lockPathOf(dataDir);
  mkdirSync(resolve(dataDir), { recursive: true });
  const existing = readLockFile(lockPath);
  const hasNonce = typeof nonce === 'string' && nonce.length > 0;
  // Any lock that is not ours (including one without a nonce) must be stale before we take over.
  if (existing && existing.nonce !== nonce) {
    const stat = safeLstat(lockPath);
    if (!isStaleLock(existing, nowMs, stat ? stat.mtimeMs : 0)) {
      throw new Error('更新正在进行');
    }
  } else if (!existing) {
    // A lock file that is still being written (unreadable and recent) must not be overwritten.
    const stat = safeLstat(lockPath);
    if (stat && nowMs - stat.mtimeMs <= 60 * 1000) {
      throw new Error('更新正在进行');
    }
  }
  const effectiveNonce = hasNonce ? nonce : randomUUID();
  const lock = {
    pid: process.pid,
    nonce: effectiveNonce,
    // Keep the attempt start only for our own lock; a stale foreign lock starts the clock anew.
    startedAt: existing && existing.nonce === effectiveNonce ? Number(existing.startedAt) || nowMs : nowMs,
  };
  atomicWriteJson(lockPath, lock, { mode: 0o600 });
  return {
    nonce: effectiveNonce,
    release: () => releaseLockIfOwner(dataDir, effectiveNonce),
  };
}

function copyStagedFile(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  try {
    chmodSync(dst, 0o600);
  } catch {
    // chmod is best-effort on Windows
  }
}

function stageBootstrap(pluginRoot, bootstrapDir) {
  const root = resolve(pluginRoot);
  for (const rel of BOOTSTRAP_REQUIRED_FILES) {
    const src = join(root, ...rel.split('/'));
    if (!existsSync(src)) throw new Error('缺少更新所需文件: ' + rel);
    copyStagedFile(src, join(bootstrapDir, ...rel.split('/')));
  }
}

export function launchWorker({
  workerPath,
  planPath,
  execPath = process.execPath,
  dataDir,
  logPath,
  spawnImpl = nodeSpawn,
  onError,
  onEarlyExit,
}) {
  const resolvedLog = resolve(logPath || logPathOf(dataDir));
  mkdirSync(dirname(resolvedLog), { recursive: true });
  let logFd;
  try {
    logFd = openSync(resolvedLog, 'a', 0o600);
    try {
      chmodSync(resolvedLog, 0o600);
    } catch {
      // best-effort permission tightening
    }
    const spawnFn = typeof spawnImpl === 'function' ? spawnImpl : nodeSpawn;
    const child = spawnFn(execPath, [workerPath, planPath], {
      detached: true,
      windowsHide: true,
      cwd: tmpdir(),
      stdio: ['ignore', 'ignore', logFd],
      env: process.env,
    });
    if (child && typeof child.unref === 'function') child.unref();
    if (child && typeof child.on === 'function') {
      child.on('error', (error) => {
        appendLog(resolvedLog, '无法启动更新进程: ' + (error?.message || error));
        if (typeof onError === 'function') {
          try {
            onError(error);
          } catch {
            // ignore callback failure
          }
        }
      });
      if (typeof onEarlyExit === 'function') {
        const handleExit = (code, signal) => {
          try {
            onEarlyExit(code, signal);
          } catch {
            // ignore callback failure
          }
        };
        if (typeof child.once === 'function') child.once('exit', handleExit);
        else child.on('exit', handleExit);
      }
    }
    return child;
  } finally {
    if (logFd !== undefined) {
      try {
        closeSync(logFd);
      } catch {
        // ignore fd close failure
      }
    }
  }
}

function pruneAbandonedJobDirs(dataDir, nowMs, olderThanMs = 60 * 60 * 1000) {
  const jobsDir = join(resolve(dataDir), UPDATE_JOBS_DIR);
  let entries = [];
  try {
    entries = readdirSync(jobsDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const jobDir = join(jobsDir, name);
    try {
      const stat = safeLstat(jobDir);
      if (!stat || !stat.isDirectory() || nowMs - stat.mtimeMs <= olderThanMs) continue;
      removeTreeEntries(jobDir, { maxRetries: 5, retryDelayMs: 80 });
    } catch {
      // best-effort cleanup of abandoned job directories
    }
  }
}

export function clearReadyState(dataDir, expectedVersion) {
  const resolvedDataDir = resolve(dataDir);
  const state = readState(resolvedDataDir);
  if (!state || state.status !== 'ready') return false;
  if (expectedVersion !== undefined && state.version !== expectedVersion) return false;
  clearState(resolvedDataDir);
  return true;
}

export async function startUpdate(options = {}) {
  const {
    dataDir,
    home = homedir(),
    version,
    asset,
    mode = 'install',
    attemptId = randomUUID(),
    execPath = process.execPath,
    pluginRoot,
    confirmedVersion,
    selfLockGraceMs = 0,
    recoverBeforeStage = false,
    spawn: spawnImpl,
    env = {},
  } = options || {};
  const now = typeof env?.now === 'function' ? env.now : Date.now;
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) throw new Error('更新版本号无效');
  if (mode !== 'download' && mode !== 'install') throw new Error('更新模式无效');
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('更新数据目录无效');
  if (confirmedVersion !== undefined && confirmedVersion !== null && confirmedVersion !== version) {
    return { status: 'version-changed', version };
  }
  const expectedRepo = readExpectedGithubRepo(pluginRoot || defaultPluginRoot());
  const normalizedAsset = normalizeAsset(asset, version, expectedRepo);
  if (!normalizedAsset) return { status: 'version-changed', version };
  if (typeof attemptId !== 'string' || !attemptId) throw new Error('更新尝试 ID 无效');

  const resolvedDataDir = resolve(dataDir);
  const lock = acquireUpdateLock(resolvedDataDir, now(), {
    selfPid: process.pid,
    selfLockGraceMs,
  });
  const paths = maintenancePaths(home);
  const jobId = randomUUID();
  const jobDir = join(resolvedDataDir, UPDATE_JOBS_DIR, jobId);
  const bootstrapDir = join(jobDir, 'bootstrap');
  const planPath = join(jobDir, 'plan.json');
  let launched = false;
  try {
    if (recoverBeforeStage) {
      try {
        recoverInterruptedInstall(paths);
      } catch {
        // best-effort recovery before staging a new job
      }
    }
    pruneAbandonedJobDirs(resolvedDataDir, now());
    mkdirSync(bootstrapDir, { recursive: true });
    stageBootstrap(pluginRoot || defaultPluginRoot(), bootstrapDir);
    const plan = {
      format: 1,
      mode,
      home: paths.home,
      expectedRoot: paths.root,
      version,
      asset: normalizedAsset,
      job: jobDir,
      lockNonce: lock.nonce,
      attemptId,
      nodePath: execPath || process.execPath,
    };
    atomicWriteJson(planPath, plan, { mode: 0o600 });
    writeState(resolvedDataDir, {
      status: 'preparing',
      version,
      attemptId,
      at: now(),
    });
    const workerPath = join(bootstrapDir, 'scripts', 'update-worker.mjs');
    launchWorker({
      workerPath,
      planPath,
      execPath: plan.nodePath,
      dataDir: resolvedDataDir,
      spawnImpl: typeof spawnImpl === 'function' ? spawnImpl : nodeSpawn,
      onError: (error) => {
        try {
          writeState(resolvedDataDir, {
            status: 'failed',
            version,
            attemptId,
            error: ('无法启动更新进程：' + (error?.message || error)).slice(0, MAX_ERROR_LENGTH),
            at: now(),
          });
        } catch {
          // ignore state write failure during spawn error
        }
        releaseLockIfOwner(resolvedDataDir, lock.nonce);
      },
      onEarlyExit: (code, signal) => {
        // Only intervene if the worker died before calling takeoverUpdateLock (lock still holds our PID + nonce).
        const currentLock = readLock(resolvedDataDir);
        if (!currentLock || currentLock.nonce !== lock.nonce || currentLock.pid !== process.pid) return;
        const reason = signal ? `信号 ${signal}` : `退出码 ${code ?? 'unknown'}`;
        appendLog(logPathOf(resolvedDataDir), `更新进程在接管锁前提前退出 (${reason})`);
        try {
          writeState(resolvedDataDir, {
            status: 'failed',
            version,
            attemptId,
            error: `更新进程未能正常启动（${reason}），请稍后重试或改用手动脚本更新`,
            at: now(),
          });
        } catch {
          // ignore state write failure
        }
        releaseLockIfOwner(resolvedDataDir, lock.nonce);
      },
    });
    launched = true;
  } catch (error) {
    if (!launched) {
      releaseLockIfOwner(resolvedDataDir, lock.nonce);
      try {
        removeJobDir(resolvedDataDir, jobDir);
      } catch {
        // best-effort job cleanup
      }
    }
    throw error;
  }
  return { status: 'preparing', version, attemptId };
}

function removeJobDir(dataDir, jobDir) {
  if (!jobDir || typeof jobDir !== 'string') return;
  const resolvedData = resolve(dataDir);
  const candidate =
    isAbsolute(jobDir) || jobDir.includes('/') || jobDir.includes('\\')
      ? resolve(jobDir)
      : join(resolvedData, UPDATE_JOBS_DIR, jobDir);
  const rel = relative(resolvedData, candidate);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return;
  const segments = rel.split(sep);
  if (segments.length !== 2 || segments[0] !== UPDATE_JOBS_DIR) return;
  if (safeLstat(candidate)) removeTreeEntries(candidate, { maxRetries: 5, retryDelayMs: 80 });
}

function persistFailureState(dataDir, state, error, nowMs) {
  const next = { status: 'failed' };
  if (state.version !== undefined) next.version = state.version;
  if (state.attemptId !== undefined) next.attemptId = state.attemptId;
  next.error = String(error || '更新失败').slice(0, MAX_ERROR_LENGTH);
  next.at = nowMs;
  try {
    writeState(dataDir, next);
  } catch {
    // ignore persistence failure
  }
  return publicState(next);
}

export function updateStatus(dataDir, currentVersion, attemptId) {
  let current = currentVersion;
  let attempt = attemptId;
  let nowOverride;
  if (currentVersion && typeof currentVersion === 'object') {
    const statusOptions = currentVersion;
    current = typeof statusOptions.currentVersion === 'string' ? statusOptions.currentVersion : '';
    if (attempt === undefined && typeof statusOptions.attemptId === 'string') {
      attempt = statusOptions.attemptId;
    }
    if (typeof statusOptions.now === 'number' && Number.isFinite(statusOptions.now)) {
      nowOverride = statusOptions.now;
    }
  }
  const resolvedDataDir = resolve(dataDir);
  const state = readState(resolvedDataDir);
  if (!state || typeof state.status !== 'string') return { status: 'idle' };
  if (
    attempt !== undefined &&
    attempt !== null &&
    state.attemptId !== undefined &&
    state.attemptId !== attempt
  ) {
    return { status: 'idle' };
  }
  const nowMs = nowOverride ?? Date.now();
  const at = Number(state.at) || 0;
  const status = state.status;

  if (IN_FLIGHT.has(status)) {
    const lock = readLockFile(lockPathOf(resolvedDataDir));
    const alive = Boolean(lock) && isPidAlive(Number(lock.pid));
    const age = nowMs - at;
    if (alive) {
      // A live worker owns its own lifetime (10-minute watchdog). Failing it earlier would
      // report a still-downloading or still-installing update as timed out.
      if (age > LIVE_WORKER_TIMEOUT_MS) {
        return persistFailureState(resolvedDataDir, state, '更新超时', nowMs);
      }
      return publicState(state);
    }
    if (age > DEAD_PROCESS_GRACE_MS) {
      const line = lastLogLine(logPathOf(resolvedDataDir));
      const error = line ? '更新进程异常退出：' + line : '更新进程异常退出';
      return persistFailureState(resolvedDataDir, state, error, nowMs);
    }
    return publicState(state);
  }

  if (status === 'completed') {
    if (isCurrentAtLeast(current, state.version)) {
      clearState(resolvedDataDir);
      return { status: 'idle' };
    }
    return publicState(state);
  }

  if (status === 'ready') {
    if (isCurrentAtLeast(current, state.version)) {
      clearState(resolvedDataDir);
      return { status: 'idle' };
    }
    return publicState(state);
  }

  if (status === 'failed' || status === 'rolled-back') {
    if (nowMs - at > TERMINAL_RETENTION_MS) {
      clearState(resolvedDataDir);
      return { status: 'idle' };
    }
    return publicState(state);
  }

  return publicState(state);
}

async function resolveFetcher(fetcher) {
  if (typeof fetcher === 'function') return fetcher;
  if (fetcher && typeof fetcher.fetch === 'function') return fetcher.fetch.bind(fetcher);
  try {
    const mod = await import('./proxy-fetch.mjs');
    if (typeof mod.createUpdateFetcher === 'function') {
      const candidate = await mod.createUpdateFetcher();
      if (typeof candidate === 'function') return candidate;
    }
  } catch {
    // fall back to built-in fetch when proxy layer is unavailable
  }
  if (typeof globalThis.fetch === 'function') {
    return async (url, init = {}) => {
      let currentUrl = String(url);
      for (let hops = 0; hops <= 5; hops += 1) {
        validateResponseUrl(currentUrl, '下载请求');
        const res = await globalThis.fetch(currentUrl, { ...init, redirect: 'manual' });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers?.get?.('location');
          if (!location) return res;
          try {
            await res.body?.cancel?.();
          } catch {}
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        return res;
      }
      throw new Error('下载重定向次数过多');
    };
  }
  throw new Error('没有可用的下载通道');
}

function normalizeProbeResult(result) {
  const rawItems = Array.isArray(result?.items) ? result.items : [];
  const items = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const level = item.level === 'block' ? 'block' : 'warn';
    items.push({
      id: typeof item.id === 'string' ? item.id : String(item.id ?? ''),
      level,
      label: typeof item.label === 'string' ? item.label : String(item.label ?? ''),
      source: item.source === 'process' || item.source === 'ui' ? item.source : 'disk',
    });
  }
  const blocks = items.filter((item) => item.level === 'block');
  const blocked = result?.busy === true || blocks.length > 0;
  const busyItems = blocks.length > 0 ? blocks : result?.busy === true ? items : [];
  return { busy: blocked, blocked, busyItems, items };
}

async function collectProbe(probe, dataDir, nowMs) {
  try {
    if (typeof probe === 'function') {
      return normalizeProbeResult(await probe(dataDir, nowMs));
    }
    let mod = null;
    try {
      mod = await import('./activity-probe.mjs');
    } catch {
      mod = null;
    }
    if (mod && typeof mod.probeActivity === 'function') {
      return normalizeProbeResult(await mod.probeActivity(dataDir, nowMs));
    }
    return {
      busy: false,
      blocked: false,
      busyItems: [],
      items: [
        {
          id: 'activity-probe-unavailable',
          level: 'warn',
          label: '任务探测模块不可用',
          source: 'disk',
        },
      ],
    };
  } catch (error) {
    return {
      busy: false,
      blocked: false,
      busyItems: [],
      items: [
        {
          id: 'activity-probe-error',
          level: 'warn',
          label: '任务探测失败：' + (error?.message || error),
          source: 'disk',
        },
      ],
    };
  }
}

async function readResponseBytes(response, maxBytes, label) {
  const body = response?.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const step = await reader.read();
        if (step?.done) break;
        if (step?.value === undefined || step?.value === null) continue;
        const chunk = Buffer.from(step.value);
        total += chunk.length;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel failure
          }
          const error = new Error(label + '超过大小限制');
          error.nonRetryable = true;
          throw error;
        }
        chunks.push(chunk);
      }
    } finally {
      try {
        if (typeof reader.releaseLock === 'function') reader.releaseLock();
      } catch {
        // ignore release failure
      }
    }
    return Buffer.concat(chunks, total);
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const value of body) {
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        const error = new Error(label + '超过大小限制');
        error.nonRetryable = true;
        throw error;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }
  if (typeof response?.arrayBuffer === 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      const error = new Error(label + '超过大小限制');
      error.nonRetryable = true;
      throw error;
    }
    return buffer;
  }
  throw new Error(label + '响应无法读取');
}

async function attemptGet(fetchImpl, url, { maxBytes, timeoutMs, label }) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // ignore abort failure
      }
      reject(new Error(label + '超时'));
    }, timeoutMs);
  });
  const work = Promise.resolve().then(async () => {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      // Proxy-aware fetchers cap connect + response headers separately from the body deadline.
      timeoutMs: Math.min(timeoutMs, HEADER_TIMEOUT_MS),
    });
    if (!response) throw new Error(label + '无响应');
    const cancelBody = async () => {
      try {
        await response.body?.cancel?.();
      } catch {
        // ignore body cancel failure
      }
    };
    const status = typeof response.status === 'number' ? response.status : 200;
    const ok = typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300;
    if (!ok) {
      await cancelBody();
      const error = new Error(label + '失败（HTTP ' + status + '）');
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) error.nonRetryable = true;
      throw error;
    }
    try {
      validateResponseUrl(response.url, label);
    } catch (error) {
      await cancelBody();
      throw error;
    }
    const headerValue =
      typeof response.headers?.get === 'function'
        ? response.headers.get('content-length')
        : response.headers?.['content-length'];
    const declared = Number(headerValue);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await cancelBody();
      const error = new Error(label + '超过大小限制');
      error.nonRetryable = true;
      throw error;
    }
    const bytes = await readResponseBytes(response, maxBytes, label);
    if (bytes.length === 0) throw new Error(label + '返回空内容');
    return bytes;
  });
  work.catch(() => {});
  try {
    return await Promise.race([work, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadWithRetry(fetchImpl, url, { maxBytes, timeoutMs, retries = 1, label }) {
  const retryCount = Number.isInteger(retries) && retries > 0 ? retries : 0;
  const totalAttempts = 1 + retryCount;
  let lastError;
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    try {
      return await attemptGet(fetchImpl, url, { maxBytes, timeoutMs, label });
    } catch (error) {
      lastError = error;
      if (error?.nonRetryable || attempt === totalAttempts - 1) break;
    }
  }
  throw lastError || new Error(label + '失败');
}

async function resolveExpectedDigest(plan, fetchImpl, { timeoutMs, retries }) {
  const digest = normalizeDigest(plan.asset?.sha256);
  if (digest) return digest;
  const checksumUrl = plan.asset?.checksumUrl;
  if (!checksumUrl) throw new Error('缺少安装包校验信息');
  const bytes = await downloadWithRetry(fetchImpl, checksumUrl, {
    maxBytes: 4096,
    timeoutMs,
    retries,
    label: '校验文件下载',
  });
  const text = bytes.toString('utf8').trim();
  const match = /^([a-fA-F0-9]{64})\s+\*?([^\r\n]+)$/.exec(text);
  if (!match || match[2].trim() !== plan.asset.name) {
    throw new Error('校验文件格式无效或文件名不匹配');
  }
  return match[1].toLowerCase();
}

function cleanupOldCache(cacheDir, keepName) {
  try {
    for (const entry of readdirSync(cacheDir)) {
      if (entry === keepName) continue;
      const target = join(cacheDir, entry);
      try {
        const stat = lstatSync(target);
        if (stat.isFile() || stat.isSymbolicLink()) unlinkSync(target);
      } catch {
        // ignore individual cleanup failure
      }
    }
  } catch {
    // ignore missing cache directory
  }
}

export async function runUpdateJob(plan, deps = {}) {
  const expectedRepo = readExpectedGithubRepo(defaultPluginRoot());
  validatePlan(plan, expectedRepo);
  const env = deps.env && typeof deps.env === 'object' ? deps.env : {};
  const now = typeof env.now === 'function' ? env.now : Date.now;
  const paths = maintenancePaths(plan.home);
  const dataDir = deps.dataDir ? resolve(deps.dataDir) : paths.data;
  const logPath = deps.logPath || logPathOf(dataDir);
  const log = typeof deps.log === 'function' ? deps.log : (message) => appendLog(logPath, message);
  const install = typeof deps.install === 'function' ? deps.install : installPlugin;
  const cacheName = releaseName(plan.version);
  const cacheDir = join(dataDir, UPDATE_CACHE_DIR);
  const cachePath = join(cacheDir, cacheName);
  const maxBytes =
    Number(env.maxDownloadBytes) > 0 ? Number(env.maxDownloadBytes) : MAX_DOWNLOAD_BYTES;
  const timeoutMs =
    Number(env.downloadTimeoutMs) > 0 ? Number(env.downloadTimeoutMs) : DOWNLOAD_TIMEOUT_MS;
  const retries = Number.isInteger(env.downloadRetries) ? env.downloadRetries : DOWNLOAD_RETRIES;
  const base = { version: plan.version, attemptId: plan.attemptId };

  const setState = (status, extra = {}) => {
    const state = { status, ...base };
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) state[key] = value;
    }
    state.at = now();
    writeState(dataDir, state);
    log('状态切换: ' + status + (state.error ? ' (' + state.error + ')' : ''));
    return publicState(state);
  };

  log('更新任务开始: v' + plan.version + ' mode=' + plan.mode + ' attempt=' + plan.attemptId);
  const lock = takeoverUpdateLock(dataDir, plan.lockNonce, now());
  try {
    try {
      const recovery = recoverInterruptedInstall(paths);
      if (recovery?.recovered) log('已回滚上次中断的安装');
    } catch (error) {
      log('检查中断恢复标记失败: ' + (error?.message || error));
    }
    setState('downloading');
    const fetchImpl = await resolveFetcher(deps.fetcher);
    const expectedDigest = await resolveExpectedDigest(plan, fetchImpl, { timeoutMs, retries });
    let bundleBytes = null;
    if (existsSync(cachePath)) {
      try {
        const cached = readFileSync(cachePath);
        if (
          cached.length > 0 &&
          cached.length <= maxBytes &&
          sha256(cached) === expectedDigest
        ) {
          bundleBytes = cached;
          log('命中已校验缓存，跳过下载');
        }
      } catch {
        // ignore unreadable cache
      }
    }
    if (!bundleBytes) {
      log('开始下载安装包');
      bundleBytes = await downloadWithRetry(fetchImpl, plan.asset.url, {
        maxBytes,
        timeoutMs,
        retries,
        label: '安装包下载',
      });
    }

    setState('verifying');
    const actualDigest = sha256(bundleBytes);
    if (actualDigest !== expectedDigest) throw new Error('安装包 sha256 校验失败');
    if (bundleBytes.length > maxBytes) throw new Error('安装包超过大小限制');
    let bundle;
    try {
      bundle = decodePackage(bundleBytes, plan.version, { crossVersion: true });
    } catch (error) {
      const message = String(error?.message || '安装包无效');
      throw new Error(message.startsWith('安装包') ? message : '安装包解析失败：' + message);
    }
    atomicWriteFile(cachePath, bundleBytes, { mode: 0o600 });
    cleanupOldCache(cacheDir, cacheName);
    log('安装包校验通过');

    const firstProbe = await collectProbe(deps.probe, dataDir, now());
    if (plan.mode === 'download' || firstProbe.blocked) {
      const extra = firstProbe.busyItems.length ? { busyItems: firstProbe.busyItems } : {};
      log(plan.mode === 'download' ? '仅下载模式，停在 ready' : '检测到进行中的任务，停在 ready');
      return setState('ready', extra);
    }

    setState('installing');
    try {
      await install({
        home: plan.home,
        bundle,
        crossVersion: true,
        expectedRoot: plan.expectedRoot,
        recoverOnInterrupt: true,
        beforePromote: async () => {
          const again = await collectProbe(deps.probe, dataDir, now());
          if (again.blocked) {
            const error = new Error('检测到进行中的任务，已暂停安装');
            error.code = 'UPDATE_BUSY';
            error.updateBusy = true;
            error.busyItems = again.busyItems;
            throw error;
          }
        },
      });
    } catch (error) {
      if (error && (error.updateBusy || error.code === 'UPDATE_BUSY')) {
        const items = Array.isArray(error.busyItems) ? error.busyItems : [];
        const extra = items.length ? { busyItems: items } : {};
        log('替换前复查发现进行中的任务，回到 ready');
        return setState('ready', extra);
      }
      throw error;
    }

    const completed = setState('completed');
    try {
      if (existsSync(cachePath)) unlinkSync(cachePath);
    } catch {
      // best-effort cache cleanup after completion
    }
    return completed;
  } catch (error) {
    const status = error?.rolledBack ? 'rolled-back' : 'failed';
    const message = String(error?.message || '更新失败').slice(0, MAX_ERROR_LENGTH);
    log('更新失败: ' + message);
    try {
      return setState(status, { error: message });
    } catch {
      return { status, ...base, error: message, at: now() };
    }
  } finally {
    lock.release();
    try {
      removeJobDir(dataDir, deps.jobDir || plan.job);
    } catch {
      // best-effort job cleanup
    }
  }
}

function ownsLockOrFree(dataDir, nonce) {
  const existing = readLockFile(lockPathOf(dataDir));
  if (!existing) return true;
  return typeof nonce === 'string' && nonce.length > 0 && existing.nonce === nonce;
}

export async function runUpdateWorkerCli(argv = process.argv.slice(2)) {
  const planPath = Array.isArray(argv) ? argv[0] : undefined;
  if (!planPath || typeof planPath !== 'string') {
    return { status: 'failed', error: '缺少更新计划路径' };
  }
  const resolvedPlanPath = resolve(planPath);
  const jobDir = dirname(resolvedPlanPath);
  const jobsRoot = dirname(jobDir);
  const derivedDataDir = dirname(jobsRoot);
  const logPath = join(derivedDataDir, UPDATE_LOG_NAME);
  const log = (message) => appendLog(logPath, message);

  let plan = null;
  try {
    const raw = readFileSync(resolvedPlanPath, 'utf8').replace(/^\uFEFF/, '');
    plan = JSON.parse(raw);
  } catch (error) {
    log('读取更新计划失败: ' + (error?.message || error));
    return { status: 'failed', error: '读取更新计划失败' };
  }
  if (!plan || typeof plan !== 'object') {
    log('更新计划格式无效');
    return { status: 'failed', error: '更新计划格式无效' };
  }
  const dataDir =
    basename(jobsRoot) === UPDATE_JOBS_DIR
      ? derivedDataDir
      : maintenancePaths(plan.home).data;
  log('更新 worker 启动: plan=' + resolvedPlanPath);
  let result;
  // Hard cap so a hung worker cannot hold the lock forever. Unref'd: it never keeps the process
  // alive on its own, it only fires while the job is still pending.
  const watchdog = setTimeout(() => {
    try {
      log('更新 worker 看门狗超时，强制退出');
      writeState(dataDir, {
        status: 'failed',
        version: plan.version,
        attemptId: plan.attemptId,
        error: '更新进程超时（超过 10 分钟）',
        at: Date.now(),
      });
      releaseLockIfOwner(dataDir, plan.lockNonce);
    } catch {
      // ignore watchdog cleanup failure
    }
    process.exit(1);
  }, WORKER_WATCHDOG_MS);
  if (typeof watchdog.unref === 'function') watchdog.unref();
  try {
    result = await runUpdateJob(plan, { dataDir, logPath, log, jobDir });
  } catch (error) {
    const message = String(error?.message || '更新失败').slice(0, MAX_ERROR_LENGTH);
    log('更新任务异常退出: ' + message);
    const state = {
      status: 'failed',
      version: plan.version,
      attemptId: plan.attemptId,
      error: message,
      at: Date.now(),
    };
    // Only the attempt that owns the lock (or finds none) may write the shared state file:
    // a worker that lost the lock race must not clobber the winner's progress.
    if (ownsLockOrFree(dataDir, plan.lockNonce)) {
      try {
        writeState(dataDir, state);
      } catch {
        // ignore state write failure
      }
      releaseLockIfOwner(dataDir, plan.lockNonce);
    } else {
      log('锁已被其他更新进程持有，不写入状态');
    }
    result = publicState(state);
  } finally {
    clearTimeout(watchdog);
  }
  log('更新 worker 结束: ' + (result?.status || 'unknown'));
  return result;
}
