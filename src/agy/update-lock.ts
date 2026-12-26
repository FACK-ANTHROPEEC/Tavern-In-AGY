import type { UpdateLockRecord } from './update-runtime.js';

/**
 * Lock-liveness rules shared by the MCP server's update actions.
 *
 * A live worker pid is never touched: recovery and new attempts both wait for it to exit. The
 * worker has its own 10-minute watchdog, so it cannot hold the lock forever.
 */

/** Only used for the "update process has been running for a long time" hint; never for takeover. */
export const UPDATE_LOCK_LONG_RUNNING_MS = 15 * 60 * 1000;

/**
 * Right after an attempt is launched the lock still carries the server's own pid until the worker
 * takes it over (normally within a second). Past this grace window the worker never started (bad
 * plan, import failure, unsupported Node), so the lock is a leftover that must not block recovery
 * or new attempts for the whole server lifetime.
 */
export const SELF_LOCK_GRACE_MS = 90 * 1000;

/** An unreadable lock file younger than this is treated as "still being written" and never stolen. */
export const UNREADABLE_LOCK_FRESH_MS = 60 * 1000;

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/** True while the lock belongs to a worker process that is still alive (or about to take over). */
export function isUpdateWorkerRunning(
  lock: UpdateLockRecord | null,
  selfPid: number = process.pid,
  at: number = Date.now(),
): boolean {
  if (!lock) return false;
  if (lock.pid === selfPid) return at - lock.startedAt < SELF_LOCK_GRACE_MS;
  return isProcessAlive(lock.pid);
}

/** True for a lock this server wrote whose worker never took it over. */
export function isAbandonedSelfLock(
  lock: UpdateLockRecord | null,
  selfPid: number = process.pid,
  at: number = Date.now(),
): boolean {
  return !!lock && lock.pid === selfPid && at - lock.startedAt >= SELF_LOCK_GRACE_MS;
}

export function isUpdateLockLongRunning(
  lock: UpdateLockRecord | null,
  selfPid: number = process.pid,
  at: number = Date.now(),
): boolean {
  if (!lock || !isUpdateWorkerRunning(lock, selfPid, at)) return false;
  return at - lock.startedAt > UPDATE_LOCK_LONG_RUNNING_MS;
}

export function isUnreadableLockFresh(mtimeMs: number | null | undefined, at: number = Date.now()): boolean {
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs) || mtimeMs <= 0) return false;
  return at - mtimeMs < UNREADABLE_LOCK_FRESH_MS;
}
