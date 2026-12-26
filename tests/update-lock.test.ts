import { describe, expect, it } from 'vitest';
import {
  isAbandonedSelfLock,
  isProcessAlive,
  isUnreadableLockFresh,
  isUpdateLockLongRunning,
  isUpdateWorkerRunning,
  SELF_LOCK_GRACE_MS,
  UNREADABLE_LOCK_FRESH_MS,
  UPDATE_LOCK_LONG_RUNNING_MS,
} from '../src/agy/update-lock';

const SELF = 4242;
const OTHER_ALIVE = process.pid; // the test runner is certainly alive
const OTHER_DEAD = 99999999;

function lock(pid: number, startedAt: number) {
  return { pid, nonce: 'n', startedAt };
}

describe('update lock liveness', () => {
  it('treats a live worker pid as running regardless of age', () => {
    expect(isProcessAlive(OTHER_ALIVE)).toBe(true);
    expect(isUpdateWorkerRunning(lock(OTHER_ALIVE, Date.now() - 60 * 60 * 1000), SELF)).toBe(true);
    expect(isUpdateWorkerRunning(lock(OTHER_DEAD, Date.now()), SELF)).toBe(false);
    expect(isUpdateWorkerRunning(null, SELF)).toBe(false);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(-1)).toBe(false);
    expect(isProcessAlive(1.5)).toBe(false);
  });

  it('keeps our own fresh lock busy and releases it after the takeover grace', () => {
    const at = 1_000_000_000;
    expect(isUpdateWorkerRunning(lock(SELF, at - 1000), SELF, at)).toBe(true);
    expect(isAbandonedSelfLock(lock(SELF, at - 1000), SELF, at)).toBe(false);
    const expired = lock(SELF, at - SELF_LOCK_GRACE_MS);
    expect(isUpdateWorkerRunning(expired, SELF, at)).toBe(false);
    expect(isAbandonedSelfLock(expired, SELF, at)).toBe(true);
    expect(isAbandonedSelfLock(lock(OTHER_ALIVE, at - SELF_LOCK_GRACE_MS), SELF, at)).toBe(false);
    expect(isAbandonedSelfLock(null, SELF, at)).toBe(false);
  });

  it('only hints about long-running locks that still belong to a live worker', () => {
    const at = 2_000_000_000;
    const longAgo = at - UPDATE_LOCK_LONG_RUNNING_MS - 1;
    expect(isUpdateLockLongRunning(lock(OTHER_ALIVE, longAgo), SELF, at)).toBe(true);
    expect(isUpdateLockLongRunning(lock(OTHER_DEAD, longAgo), SELF, at)).toBe(false);
    expect(isUpdateLockLongRunning(lock(OTHER_ALIVE, at - 1000), SELF, at)).toBe(false);
    expect(isUpdateLockLongRunning(null, SELF, at)).toBe(false);
  });

  it('never steals an unreadable lock file that was just written', () => {
    const at = 3_000_000_000;
    expect(isUnreadableLockFresh(at - 1000, at)).toBe(true);
    expect(isUnreadableLockFresh(at - UNREADABLE_LOCK_FRESH_MS, at)).toBe(false);
    expect(isUnreadableLockFresh(null, at)).toBe(false);
    expect(isUnreadableLockFresh(undefined, at)).toBe(false);
    expect(isUnreadableLockFresh(0, at)).toBe(false);
  });
});
