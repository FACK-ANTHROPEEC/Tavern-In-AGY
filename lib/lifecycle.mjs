import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, relative, dirname, isAbsolute, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { renameWithRetry, sleepSync, atomicWriteJson, atomicWriteFile } from './atomic-fs.mjs';
import { collectPackage, validatePackage, writePackage, sha256, PACKAGE_ID } from './package.mjs';

export const RECEIPT_NAME = '.tavern-install.json';
export const RECOVERY_NAME = 'install-recovery.json';

function safeLstat(target) {
  try {
    return lstatSync(target);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function isLinkStat(stat) {
  return Boolean(stat?.isSymbolicLink());
}

export function installationPaths(home = homedir()) {
  const resolvedHome = resolve(home);
  const root = join(resolvedHome, '.gemini');
  return {
    home: resolvedHome,
    root,
    config: join(root, 'config', 'config.json'),
    hooksConfig: join(root, 'config', 'hooks.json'),
    installed: join(root, 'config', 'plugins', PACKAGE_ID),
    data: join(root, 'antigravity', 'plugin_data', PACKAGE_ID),
  };
}

function realpathIfExists(target) {
  try {
    return realpathSync.native ? realpathSync.native(target) : realpathSync(target);
  } catch {
    return null;
  }
}

export function maintenancePaths(home = homedir()) {
  const logical = installationPaths(home);
  // If ~/.gemini itself is a junction/symlink (dotfiles setups), operate on the canonical target
  // so assertOwnedPath checks and realpath checks agree.
  const realRoot = realpathIfExists(logical.root);
  const root = realRoot || logical.root;
  return {
    ...logical,
    root,
    config: join(root, 'config', 'config.json'),
    hooksConfig: join(root, 'config', 'hooks.json'),
    installed: join(root, 'config', 'plugins', PACKAGE_ID),
    data: join(root, 'antigravity', 'plugin_data', PACKAGE_ID),
  };
}

export function assertOwnedPath(root, target) {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`拒绝操作插件根目录之外的路径: ${resolvedTarget}`);
  }
  return resolvedTarget;
}

// Verify existing ancestors of target (up to root) are real directories and not symlink escapes.
function assertNoEscapingLinks(root, target) {
  const rel = relative(resolve(root), resolve(target));
  const parts = rel ? rel.split(sep) : [];
  let current = resolve(root);
  for (const part of parts) {
    current = join(current, part);
    const stat = safeLstat(current);
    if (!stat) return;
    if (isLinkStat(stat)) throw new Error(`路径包含符号链接或目录联接，已中止以防误删外部文件: ${current}`);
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

function acquireMaintenanceLock(paths, timeoutMs = 20000) {
  const lockDir = join(paths.root, 'antigravity', '.tavern-in-agy-maintenance.lock');
  assertOwnedPath(paths.root, lockDir);
  mkdirSync(dirname(lockDir), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token, at: Date.now() }), 'utf8');
      return () => {
        try {
          const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
          if (owner.token === token) removeTreeEntries(lockDir);
        } catch {
          try {
            removeTreeEntries(lockDir);
          } catch {
            // ignore lock cleanup failures
          }
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const owner = JSON.parse(readFileSync(join(lockDir, 'owner.json'), 'utf8'));
        if (Date.now() - Number(owner.at || 0) > 10 * 60 * 1000) stale = true;
        else if (owner.pid && !isPidAlive(Number(owner.pid))) stale = true;
      } catch {
        const stat = safeLstat(lockDir);
        if (stat && Date.now() - stat.mtimeMs > 60 * 1000) stale = true;
      }
      if (stale) {
        try {
          removeTreeEntries(lockDir);
          continue;
        } catch {
          // another process may hold it; retry
        }
      }
      if (Date.now() > deadline) throw new Error('插件安装/卸载锁正忙，请稍后重试。');
      sleepSync(150);
    }
  }
}

// Recursively remove a directory WITHOUT following symlinks/junctions. Retries Windows file locks.
export function removeTreeEntries(target, { maxRetries = 8, retryDelayMs = 120 } = {}) {
  const rootStat = safeLstat(target);
  if (!rootStat) return true;
  if (isLinkStat(rootStat)) {
    // Remove only the link itself.
    try {
      unlinkSync(target);
    } catch {
      rmdirSync(target);
    }
    return true;
  }
  if (!rootStat.isDirectory()) {
    unlinkSync(target);
    return true;
  }

  for (const entry of readdirSync(target)) {
    const child = join(target, entry);
    const stat = safeLstat(child);
    if (!stat) continue;
    if (isLinkStat(stat)) {
      let removed = false;
      for (let i = 0; i < maxRetries && !removed; i += 1) {
        try {
          unlinkSync(child);
          removed = true;
        } catch (error) {
          if (error?.code === 'EISDIR' || error?.code === 'EPERM') {
            try {
              rmdirSync(child);
              removed = true;
              break;
            } catch {}
          }
          if (i === maxRetries - 1 || !['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'].includes(error?.code)) {
            try { unlinkSync(child); removed = true; } catch { throw error; }
          } else {
            sleepSync(retryDelayMs);
          }
        }
      }
      continue;
    }
    removeTreeEntries(child, { maxRetries, retryDelayMs });
  }

  for (let i = 0; i < maxRetries; i += 1) {
    try {
      rmdirSync(target);
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      if (!['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'].includes(error?.code) || i === maxRetries - 1) throw error;
      sleepSync(retryDelayMs * 2);
    }
  }
  return false;
}

function pruneBestEffort(target) {
  const stat = safeLstat(target);
  if (!stat) return true;
  if (isLinkStat(stat)) {
    try { unlinkSync(target); return true; } catch { return false; }
  }
  if (!stat.isDirectory()) {
    try { unlinkSync(target); return true; } catch { return false; }
  }
  let allRemoved = true;
  for (const name of readdirSync(target)) {
    if (!pruneBestEffort(join(target, name))) allRemoved = false;
  }
  try {
    rmdirSync(target);
    return true;
  } catch {
    return false;
  }
}

function copyFileWithRetry(src, dst, { maxRetries = 5, retryDelayMs = 80 } = {}) {
  for (let i = 0; i < maxRetries; i += 1) {
    try {
      copyFileSync(src, dst);
      return;
    } catch (error) {
      if (i === maxRetries - 1 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) {
        throw error;
      }
      sleepSync(retryDelayMs);
    }
  }
}

function copyTree(from, to) {
  const stat = safeLstat(from);
  if (!stat) return;
  if (isLinkStat(stat)) throw new Error(`拒绝复制符号链接: ${from}`);
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    const src = join(from, entry);
    const dst = join(to, entry);
    const childStat = safeLstat(src);
    if (isLinkStat(childStat)) {
      // Skip node_modules junctions from legacy installs rather than linking/copying targets.
      continue;
    }
    if (childStat.isDirectory()) copyTree(src, dst);
    else copyFileWithRetry(src, dst);
  }
}

function copyMissingTree(from, to) {
  const stat = safeLstat(from);
  if (!stat || isLinkStat(stat)) return 0;
  let copied = 0;
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) {
      copied += copyMissingTree(join(from, entry), join(to, entry));
    }
    return copied;
  }
  if (!existsSync(to)) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    copied += 1;
  }
  return copied;
}

function readJsonObject(filePath) {
  if (!existsSync(filePath)) return {};
  const value = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`配置文件格式无效（不是 JSON 对象）: ${filePath}`);
  }
  return value;
}

function writeJsonObject(filePath, value) {
  atomicWriteJson(filePath, value, { mode: 0o600 });
}

function setPluginConfigEntry(paths, entry, existedBefore) {
  const config = readJsonObject(paths.config);
  config.plugins = config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins)
    ? config.plugins
    : {};
  if (entry === undefined && !existedBefore) delete config.plugins[PACKAGE_ID];
  else if (entry === undefined) delete config.plugins[PACKAGE_ID];
  else config.plugins[PACKAGE_ID] = entry;
  writeJsonObject(paths.config, config);
}

function mergeConfigDeregister(paths, { disableOnly = false } = {}) {
  const config = readJsonObject(paths.config);
  config.plugins = config.plugins && typeof config.plugins === 'object' ? config.plugins : {};
  if (config.plugins[PACKAGE_ID]) {
    config.plugins[PACKAGE_ID] = { ...config.plugins[PACKAGE_ID], enabled: false };
  }
  if (!disableOnly) {
    delete config.plugins[PACKAGE_ID];
    if (config.sidecars && typeof config.sidecars === 'object' && !Array.isArray(config.sidecars)) {
      for (const key of Object.keys(config.sidecars)) {
        if (key === PACKAGE_ID || key.startsWith(`${PACKAGE_ID}/`)) delete config.sidecars[key];
      }
    }
  }
  writeJsonObject(paths.config, config);
}

function cleanGlobalHooksIfOwned(paths, warnings) {
  if (!existsSync(paths.hooksConfig)) return;
  try {
    const hooks = readJsonObject(paths.hooksConfig);
    let dirty = false;
    for (const key of Object.keys(hooks)) {
      const serialized = JSON.stringify(hooks[key]);
      const isOurs =
        (key === 'tavern-rp-context' && /hook-(session-start|pre-invocation|stop)\.js/.test(serialized)) ||
        key.startsWith(`${PACKAGE_ID}/`);
      if (isOurs) {
        delete hooks[key];
        dirty = true;
      }
    }
    if (dirty) writeJsonObject(paths.hooksConfig, hooks);
  } catch (error) {
    warnings.push(`未能清理全局 hooks.json 中的插件注册项（不影响插件卸载）: ${error.message}`);
  }
}

function hasGitMarker(target) {
  return Boolean(safeLstat(join(target, '.git')));
}

function isSourceDestination(paths) {
  if (hasGitMarker(paths.installed)) return true;
  const markerParent = join(paths.root, 'config', 'plugins');
  // Protect against installing over a git repository directory by mistake.
  let cursor = paths.installed;
  while (cursor !== paths.root && cursor !== dirname(cursor) && cursor !== markerParent) {
    if (hasGitMarker(cursor)) return true;
    cursor = dirname(cursor);
  }
  return false;
}

// Legacy installs kept user data in <installed>/data. Copy missing files into plugin_data
// so directory-swap updates and uninstalls never strand or destroy user saves/cards.
export function migrateLegacyData(paths) {
  const legacyData = join(paths.installed, 'data');
  const stat = safeLstat(legacyData);
  if (!stat || !stat.isDirectory() || isLinkStat(stat)) return 0;
  if (resolve(legacyData) === resolve(paths.data)) return 0;
  assertNoEscapingLinks(paths.root, legacyData);
  return copyMissingTree(legacyData, paths.data);
}

function writeDataDirPointers(paths) {
  const resolvedData = resolve(paths.data);
  const externalPointer = join(paths.data, '.runtime-data-dir');
  atomicWriteFile(externalPointer, `${resolvedData}\n`, 'utf8');
  return resolvedData + '\n';
}

function verifyInstalledHashes(installedDir, manifestFiles) {
  for (const file of manifestFiles) {
    const abs = join(installedDir, ...file.path.split('/'));
    const bytes = readFileSync(abs);
    if (sha256(bytes) !== file.sha256) {
      throw new Error(`安装后文件哈希校验失败: ${file.path}`);
    }
  }
}

function removeFilesNotInManifest(installedDir, previousFiles, nextFiles) {
  const keep = new Set(nextFiles.map((f) => f.path.toLowerCase()));
  for (const item of previousFiles || []) {
    if (typeof item?.path !== 'string') continue;
    if (!keep.has(item.path.toLowerCase())) {
      const abs = join(installedDir, ...item.path.split('/'));
      if (existsSync(abs)) {
        try { unlinkSync(abs); } catch {}
      }
    }
  }
  // Remove now-empty directories bottom-up (never remove root).
  function pruneEmpty(dir) {
    if (resolve(dir) === resolve(installedDir) || !existsSync(dir)) return;
    try {
      for (const entry of readdirSync(dir)) pruneEmpty(join(dir, entry));
      rmdirSync(dir);
    } catch {
      // not empty
    }
  }
  pruneEmpty(installedDir);
}

function pruneOldBackups(paths, keep = 3) {
  const backupsRoot = join(paths.data, 'backups');
  try {
    const entries = readdirSync(backupsRoot)
      .map((name) => ({ name, path: join(backupsRoot, name), stat: safeLstat(join(backupsRoot, name)) }))
      .filter((e) => e.stat && e.stat.isDirectory() && !isLinkStat(e.stat))
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    for (const old of entries.slice(keep)) {
      removeTreeEntries(old.path);
    }
  } catch {
    // best-effort cleanup
  }
}

function normalizeInstallPaths(pathsInput) {
  if (typeof pathsInput === 'string') return maintenancePaths(pathsInput);
  if (pathsInput && typeof pathsInput === 'object') {
    if (pathsInput.data && pathsInput.installed && pathsInput.config) return pathsInput;
    if (typeof pathsInput.home === 'string') return maintenancePaths(pathsInput.home);
  }
  return maintenancePaths();
}

function readRecoveryMarker(paths) {
  const markerPath = join(paths.data, RECOVERY_NAME);
  const stat = safeLstat(markerPath);
  if (!stat || isLinkStat(stat)) return null;
  try {
    const value = JSON.parse(readFileSync(markerPath, 'utf8').replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function writeRecoveryMarker(paths, marker) {
  atomicWriteJson(join(paths.data, RECOVERY_NAME), marker, { mode: 0o600 });
}

function clearRecoveryMarker(paths, expectedId) {
  if (expectedId !== undefined) {
    const marker = readRecoveryMarker(paths);
    if (marker && marker.id !== expectedId) return;
  }
  try {
    const markerPath = join(paths.data, RECOVERY_NAME);
    if (safeLstat(markerPath)) unlinkSync(markerPath);
  } catch {
    // ignore marker cleanup failure
  }
}

function validRecoveryId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length < 120 &&
    !id.includes('/') &&
    !id.includes('\\') &&
    !/^\.+$/.test(id) &&
    !/[<>:"|?*\x00-\x1f]/.test(id)
  );
}

function restoreConfigEntry(paths, previous) {
  const hasPrevious = previous !== null && previous !== undefined;
  if (!hasPrevious && !existsSync(paths.config)) return;
  setPluginConfigEntry(paths, hasPrevious ? previous : undefined, hasPrevious);
}

function recoverInterruptedInstallLocked(paths) {
  const marker = readRecoveryMarker(paths);
  if (!marker) return { recovered: false, reason: 'none' };
  const id = marker.id;
  const phase = marker.phase;
  const replacement = marker.replacement === 'in-place' ? 'in-place' : 'directory';
  const previous = Object.prototype.hasOwnProperty.call(marker, 'previous') ? marker.previous : null;
  const removeStaging = () => {
    if (!validRecoveryId(id)) return;
    try {
      const stageDir = join(paths.data, 'staging', id);
      assertOwnedPath(paths.data, stageDir);
      if (safeLstat(stageDir)) removeTreeEntries(stageDir);
    } catch {
      // best-effort staging cleanup
    }
  };

  if (phase === 'verified') {
    // Files were already verified; never roll back a verified install, only settle registration
    // exactly like the tail of a successful install (user preference for enabled, default true).
    try {
      const previousEntry = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
      setPluginConfigEntry(paths, { ...previousEntry, enabled: previousEntry.enabled ?? true }, true);
    } catch {
      // best-effort registration settle
    }
    clearRecoveryMarker(paths);
    removeStaging();
    return { recovered: false, reason: 'verified', id, phase, replacement };
  }

  if (!validRecoveryId(id)) return { recovered: false, reason: 'invalid-marker', id };
  const backupDir = join(paths.data, 'backups', id);
  const backup = join(backupDir, 'plugin');
  const backupStat = safeLstat(backup);
  const backupExists = Boolean(backupStat && backupStat.isDirectory() && !isLinkStat(backupStat));
  if (phase === 'replacing') {
    // Directory mode renames the old tree into place, so an existing backup is complete by
    // construction; in-place mode copies it, so only an explicit `backupComplete` proves the copy
    // finished. A half-copied backup must never replace the still-intact installation.
    const backupUsable = backupExists && (replacement === 'directory' || marker.backupComplete === true);
    if (!backupUsable) {
      try {
        restoreConfigEntry(paths, previous);
      } catch {
        // best-effort config restoration
      }
      clearRecoveryMarker(paths);
      removeStaging();
      try {
        if (safeLstat(backupDir)) removeTreeEntries(backupDir);
      } catch {
        // best-effort partial backup cleanup
      }
      return {
        recovered: false,
        reason: backupExists ? 'backup-incomplete' : 'backup-missing',
        id,
        phase,
        replacement,
      };
    }
  } else if (!backupExists) {
    clearRecoveryMarker(paths);
    removeStaging();
    return { recovered: false, reason: 'backup-missing', id, phase, replacement };
  }

  assertOwnedPath(paths.data, backup);
  assertOwnedPath(paths.root, paths.installed);
  if (replacement === 'in-place') {
    if (safeLstat(paths.installed)) {
      assertNoEscapingLinks(paths.root, paths.installed);
      const currentFiles = listBackupRelativeFiles(paths.installed);
      const backupFiles = listBackupRelativeFiles(backup);
      removeFilesNotInManifest(paths.installed, currentFiles, backupFiles);
    } else {
      mkdirSync(paths.installed, { recursive: true });
    }
    copyTree(backup, paths.installed);
  } else {
    if (safeLstat(paths.installed)) {
      assertNoEscapingLinks(paths.root, paths.installed);
      removeTreeEntries(paths.installed, { maxRetries: 10, retryDelayMs: 120 });
    }
    mkdirSync(dirname(paths.installed), { recursive: true });
    try {
      renameWithRetry(backup, paths.installed, { maxRetries: 10, retryDelayMs: 120 });
    } catch {
      copyTree(backup, paths.installed);
    }
  }
  restoreConfigEntry(paths, previous);
  clearRecoveryMarker(paths);
  removeStaging();
  try {
    if (safeLstat(backupDir)) removeTreeEntries(backupDir);
  } catch {
    // best-effort backup cleanup
  }
  return { recovered: true, id, phase, replacement, hadInstallation: marker.hadInstallation !== false };
}

export function recoverInterruptedInstall(pathsInput, { timeoutMs = 0 } = {}) {
  const paths = normalizeInstallPaths(pathsInput);
  if (!readRecoveryMarker(paths)) return { recovered: false, reason: 'none' };
  let releaseLock;
  try {
    releaseLock = acquireMaintenanceLock(paths, timeoutMs);
  } catch (error) {
    if (String(error?.message || '').includes('插件安装/卸载锁正忙')) {
      return { recovered: false, reason: 'lock-busy' };
    }
    throw error;
  }
  try {
    return recoverInterruptedInstallLocked(paths);
  } finally {
    releaseLock();
  }
}

export async function installPlugin({
  source,
  bundle,
  home = homedir(),
  retainBackup = true,
  forceInPlace = false,
  crossVersion = false,
  expectedRoot,
  recoverOnInterrupt = false,
  beforePromote,
  afterPromote,
} = {}) {
  const paths = maintenancePaths(home);
  if (expectedRoot !== undefined && expectedRoot !== null) {
    const actualRoot = realpathIfExists(paths.root) || resolve(paths.root);
    const expectedResolved = realpathIfExists(expectedRoot) || resolve(expectedRoot);
    const sameRoot = process.platform === 'win32'
      ? actualRoot.toLowerCase() === expectedResolved.toLowerCase()
      : actualRoot === expectedResolved;
    if (!sameRoot) throw new Error('插件安装路径与预期不一致，已拒绝安装');
  }
  const payload = bundle
    ? validatePackage(bundle, undefined, { crossVersion })
    : collectPackage(resolve(source), { crossVersion });
  if (isSourceDestination(paths)) throw new Error('安装目录位于 Git 仓库内，已拒绝覆盖以保护源码。');

  const releaseLock = acquireMaintenanceLock(paths);
  try {
    if (recoverOnInterrupt) recoverInterruptedInstallLocked(paths);
    const configBefore = readJsonObject(paths.config);
    const previousEntry = configBefore.plugins?.[PACKAGE_ID];
    const existedBefore = Boolean(configBefore.plugins && Object.prototype.hasOwnProperty.call(configBefore.plugins, PACKAGE_ID));
    const configExistedBefore = existsSync(paths.config);

    const id = randomUUID();
    const stage = join(paths.data, 'staging', id);
    const backupDir = join(paths.data, 'backups', id);
    const backup = join(backupDir, 'plugin');
    assertOwnedPath(paths.data, stage);
    assertOwnedPath(paths.data, backupDir);

    let moved = false;
    let promoted = false;
    let inPlace = false;
    let disabledInConfig = false;
    let promotedReceiptFiles = [];
    let hadInstallation = false;
    const markRecovery = (phase, { replacement, backupComplete }) =>
      writeRecoveryMarker(paths, {
        id,
        previous: previousEntry ?? null,
        replacement,
        hadInstallation,
        phase,
        backupComplete,
      });

    try {
      const baseReceipt = writePackage(payload, stage, { crossVersion });
      const pointerContent = writeDataDirPointers(paths);
      writeFileSync(join(stage, '.runtime-data-dir'), pointerContent, 'utf8');
      const receipt = {
        ...baseReceipt,
        installedAt: new Date().toISOString(),
      };
      atomicWriteJson(join(stage, RECEIPT_NAME), receipt, { mode: 0o600 });

      if (typeof beforePromote === 'function') {
        await beforePromote({ paths, version: payload.version, stage });
      }

      // Preserve legacy in-install-dir user data by copying into plugin_data before touching installed/.
      migrateLegacyData(paths);

      mergeConfigDeregister(paths, { disableOnly: true });
      disabledInConfig = true;

      const prevReceiptPath = join(paths.installed, RECEIPT_NAME);
      let previousReceiptFiles = [];
      if (existsSync(prevReceiptPath)) {
        try {
          previousReceiptFiles = JSON.parse(readFileSync(prevReceiptPath, 'utf8')).files || [];
        } catch {}
      }

      hadInstallation = Boolean(safeLstat(paths.installed));
      markRecovery('replacing', {
        replacement: hadInstallation && forceInPlace ? 'in-place' : 'directory',
        backupComplete: false,
      });

      if (safeLstat(paths.installed)) {
        assertNoEscapingLinks(paths.root, paths.installed);
        mkdirSync(backupDir, { recursive: true });
        if (forceInPlace) {
          copyTree(paths.installed, backup);
          inPlace = true;
          moved = true;
        } else {
          try {
            renameWithRetry(paths.installed, backup, { maxRetries: 10, retryDelayMs: 120 });
            moved = true;
          } catch (error) {
            if (!['EPERM', 'EACCES', 'EBUSY', 'EXDEV'].includes(error?.code)) throw error;
            // Windows lock fallback: snapshot old tree to backup and update in place.
            markRecovery('replacing', { replacement: 'in-place', backupComplete: false });
            copyTree(paths.installed, backup);
            inPlace = true;
            moved = true;
          }
        }
      }

      if (moved) {
        // The backup only becomes trustworthy once it is complete: directory mode renames the old
        // tree atomically, in-place mode finishes its copy here.
        markRecovery('replacing', {
          replacement: inPlace ? 'in-place' : 'directory',
          backupComplete: true,
        });
      }

      if (inPlace) {
        writePackage(payload, paths.installed, { crossVersion });
        writeFileSync(join(paths.installed, '.runtime-data-dir'), pointerContent, 'utf8');
        atomicWriteJson(join(paths.installed, RECEIPT_NAME), receipt, { mode: 0o600 });
        removeFilesNotInManifest(paths.installed, previousReceiptFiles, payload.files);
        // Drop legacy node_modules junction left by older dev installers without following it.
        const nmPath = join(paths.installed, 'node_modules');
        const nmStat = safeLstat(nmPath);
        if (nmStat && isLinkStat(nmStat)) {
          try { unlinkSync(nmPath); } catch { try { rmdirSync(nmPath); } catch {} }
        }
        promotedReceiptFiles = payload.files;
        promoted = true;
      } else {
        mkdirSync(dirname(paths.installed), { recursive: true });
        try {
          renameWithRetry(stage, paths.installed, { maxRetries: 10, retryDelayMs: 120 });
        } catch (error) {
          if (error?.code !== 'EXDEV') throw error;
          copyTree(stage, paths.installed);
          writeFileSync(join(paths.installed, RECEIPT_NAME), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
        }
        promoted = true;
        promotedReceiptFiles = payload.files;
      }

      markRecovery('verifying', {
        replacement: inPlace ? 'in-place' : 'directory',
        backupComplete: true,
      });

      if (typeof afterPromote === 'function') {
        await afterPromote({ paths, version: payload.version });
      }

      verifyInstalledHashes(paths.installed, promotedReceiptFiles);
      chmodSyncIfNeeded(paths.installed, payload.files);
      markRecovery('verified', {
        replacement: inPlace ? 'in-place' : 'directory',
        backupComplete: true,
      });

      // Restore user preference for enabled (default true), never clobber other keys.
      setPluginConfigEntry(
        paths,
        { ...(previousEntry || {}), enabled: previousEntry?.enabled ?? true },
        true,
      );
      disabledInConfig = false;
      clearRecoveryMarker(paths, id);

      // Clean legacy pointer left inside install dir only if it points elsewhere; otherwise keep as local hint.
      pruneOldBackups(paths, 3);
      return {
        version: payload.version,
        destination: paths.installed,
        backup: moved && retainBackup ? backup : null,
        replacement: inPlace ? 'in-place' : 'directory',
        restartRequired: true,
      };
    } catch (error) {
      const touchedInstalled = moved || promoted || inPlace;
      try {
        if (touchedInstalled) {
          if (inPlace && existsSync(backup)) {
            const currentFiles = existsSync(paths.installed)
              ? listBackupRelativeFiles(paths.installed)
              : promotedReceiptFiles;
            removeFilesNotInManifest(paths.installed, currentFiles, listBackupRelativeFiles(backup));
            copyTree(backup, paths.installed);
          } else {
            if (promoted && existsSync(paths.installed)) {
              removeTreeEntries(paths.installed, { maxRetries: 5, retryDelayMs: 80 });
            }
            if (moved && existsSync(backup)) {
              mkdirSync(dirname(paths.installed), { recursive: true });
              try {
                renameWithRetry(backup, paths.installed, { maxRetries: 8, retryDelayMs: 100 });
              } catch {
                copyTree(backup, paths.installed);
              }
            }
          }
        }
        if (disabledInConfig && configExistedBefore) setPluginConfigEntry(paths, previousEntry, existedBefore);
        clearRecoveryMarker(paths, id);
        if (touchedInstalled) error.rolledBack = true;
      } catch (rollbackError) {
        error.rollbackError = rollbackError.message;
      }
      throw error;
    } finally {
      try {
        if (existsSync(stage)) removeTreeEntries(stage);
      } catch {
        // ignore stage cleanup failure
      }
      if (!retainBackup && moved) {
        try { removeTreeEntries(backupDir); } catch {}
      }
    }
  } finally {
    releaseLock();
  }
}

function chmodSyncIfNeeded(installedDir, files) {
  if (process.platform === 'win32') return;
  for (const file of files) {
    if (file.path.endsWith('.sh')) {
      try { chmodSync(join(installedDir, ...file.path.split('/')), 0o755); } catch {}
    }
  }
}

function listBackupRelativeFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    const stat = safeLstat(abs);
    if (!stat || isLinkStat(stat)) continue;
    if (stat.isDirectory()) out.push(...listBackupRelativeFiles(abs, base));
    else out.push({ path: relative(base, abs).replaceAll('\\', '/') });
  }
  return out;
}

export async function uninstallPlugin({ home = homedir(), purge = false } = {}) {
  const paths = maintenancePaths(home);

  // Change cwd out of the plugin directory before deleting it (Windows directory handle lock).
  const cwd = process.cwd();
  if (cwd === paths.installed || cwd.startsWith(paths.installed + sep)) {
    process.chdir(tmpdir());
  }

  const releaseLock = acquireMaintenanceLock(paths);
  try {
    const warnings = [];
    const lockedPaths = [];

    // 1. Disable first so a locked file never leaves the plugin active on restart.
    mergeConfigDeregister(paths, { disableOnly: true });

    // 2. Preserve legacy in-install-dir data unless explicitly purging data.
    if (!purge) migrateLegacyData(paths);

    // 3. Deregister plugins/sidecars in config.json and clean global hooks.json BEFORE deleting files.
    mergeConfigDeregister(paths, { disableOnly: false });
    cleanGlobalHooksIfOwned(paths, warnings);

    // 4. Remove program directory (never follows symlinks/junctions).
    const installedStat = safeLstat(paths.installed);
    if (installedStat) {
      if (isLinkStat(installedStat)) {
        lockedPaths.push(paths.installed);
      } else {
        assertNoEscapingLinks(paths.root, paths.installed);
        try {
          removeTreeEntries(paths.installed, { maxRetries: 10, retryDelayMs: 150 });
        } catch {
          // fall through to best-effort prune
        }
        if (existsSync(paths.installed)) {
          pruneBestEffort(paths.installed);
        }
        if (existsSync(paths.installed)) lockedPaths.push(paths.installed);
      }
    }

    // 5. User data is KEPT by default. Only --purge-data removes plugin_data.
    if (purge) {
      pruneBestEffort(paths.data);
      if (existsSync(paths.data)) lockedPaths.push(paths.data);
    }

    return {
      removed: !existsSync(paths.installed),
      unregistered: true,
      purged: purge,
      dataPreserved: !purge,
      dataDir: paths.data,
      lockedPaths,
      warnings,
    };
  } finally {
    releaseLock();
  }
}
