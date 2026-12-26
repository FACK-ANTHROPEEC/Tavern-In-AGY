import fs from 'node:fs';
import path from 'node:path';

const TURN_IN_PROGRESS_WINDOW_MS = 10 * 60_000;
const STAGED_INPUT_WINDOW_MS = 5 * 60_000;
const ANALYZER_QUEUE_WINDOW_MS = 30 * 60_000;
const ACTIVE_ANALYZER_WINDOW_MS = 120_000;
const PLOT_PLAN_WINDOW_MS = 5 * 60_000;
const PENDING_FORK_WINDOW_MS = 30 * 60_000;
const IM_PENDING_QUEUE_WINDOW_MS = 30 * 60_000;

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function maxOf(...values) {
  let result;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (result === undefined || value > result) result = value;
    }
  }
  return result;
}

function isFreshTimestamp(timestamp, now, windowMs) {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0 && now - timestamp <= windowMs;
}

function parseTimeValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function dispatchTimestamp(session) {
  if (!isObject(session)) return undefined;
  const persona = isObject(session.lastTurnPersona) ? finiteNumber(session.lastTurnPersona.startedAt) : undefined;
  return maxOf(
    persona,
    finiteNumber(session.pendingDirectorInputAt),
    finiteNumber(session.lastDispatchedStagedAt),
  );
}

function readJsonState(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { status: 'missing' };
  }
  if (!stat.isFile()) return { status: 'missing' };
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const value = JSON.parse(raw);
    if (!isObject(value)) return { status: 'invalid', mtimeMs: stat.mtimeMs };
    return { status: 'ok', value, mtimeMs: stat.mtimeMs };
  } catch {
    return { status: 'invalid', mtimeMs: stat.mtimeMs };
  }
}

function warnId(prefix, relPath) {
  return prefix + '-' + relPath.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function warnItem(id, relPath) {
  return { id, level: 'warn', label: '状态文件读不到：' + relPath };
}

function leaseReuseFresh(lease, now) {
  if (!isObject(lease)) return false;
  const turnId = lease.pendingReuseTurnId;
  if (typeof turnId !== 'string' || !turnId.trim()) return false;
  const timestamp = maxOf(finiteNumber(lease.lastUsedAt), finiteNumber(lease.spawnedAt));
  return isFreshTimestamp(timestamp, now, TURN_IN_PROGRESS_WINDOW_MS);
}

function stopHookTurnFresh(session, shared, now, sharedReadable) {
  if (!isObject(session)) return false;
  const turnId = session.stopHookTurnId;
  if (typeof turnId !== 'string' || !turnId.trim()) return false;
  if (session.stopHookCommittedTurnId === turnId) return false;
  if (!sharedReadable || !isObject(shared)) return false;
  if (shared.directorTurnState === 'committed') return false;
  const personaStartedAt = isObject(shared.lastTurnPersona)
    ? finiteNumber(shared.lastTurnPersona.startedAt)
    : undefined;
  if (shared.directorTurnState === 'idle' && !isFreshTimestamp(personaStartedAt, now, TURN_IN_PROGRESS_WINDOW_MS)) {
    return false;
  }
  const issuedTurnId =
    typeof shared.lastIssuedCommitId === 'string' && shared.lastIssuedCommitId.trim()
      ? shared.lastIssuedCommitId
      : undefined;
  if (issuedTurnId && issuedTurnId !== turnId) return false;
  return isFreshTimestamp(dispatchTimestamp(shared), now, TURN_IN_PROGRESS_WINDOW_MS);
}

/**
 * Read-only, synchronous pre-update activity probe over the plugin data directory.
 * Never throws and never writes. Unreadable state files are reported as `warn`
 * (never as a permanent block).
 *
 * @param {string} dataDir
 * @param {number} [now]
 * @returns {{ busy: boolean, items: Array<{ id: string, level: 'block' | 'warn', label: string }> }}
 */
export function probeActivity(dataDir, now = Date.now()) {
  const items = [];
  const currentNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const pushBlock = (id, label) => {
    items.push({ id, level: 'block', label });
  };
  try {
    if (typeof dataDir !== 'string' || !dataDir.trim()) {
      items.push(warnItem('unreadable-data-dir', '数据目录'));
      return { busy: false, items };
    }
    const root = path.resolve(dataDir);
    const sessionsDir = path.join(root, 'sessions');
    const defaultRel = 'sessions/default.json';
    const defaultState = readJsonState(path.join(sessionsDir, 'default.json'));
    let defaultSession = null;
    const defaultReadable = defaultState.status === 'ok';
    if (defaultReadable) {
      defaultSession = defaultState.value;
    } else {
      items.push(warnItem(warnId('unreadable', defaultRel), defaultRel));
    }

    if (defaultReadable) {
      // 1. Director turn dispatched but not committed yet. `directorTurnState` is not
      // cleared when a dispatched turn is abandoned, so it is paired with a fresh dispatch timestamp.
      if (
        defaultSession.directorTurnState === 'dispatched' &&
        isFreshTimestamp(dispatchTimestamp(defaultSession), currentNow, TURN_IN_PROGRESS_WINDOW_MS)
      ) {
        pushBlock('director-turn-dispatched', '剧情回合已派发未落盘');
      }

      // 2. Turn in progress (lastTurnPersona is cleared on commit / stale SessionStart cleanup).
      const personaStartedAt = isObject(defaultSession.lastTurnPersona)
        ? finiteNumber(defaultSession.lastTurnPersona.startedAt)
        : undefined;
      if (isFreshTimestamp(personaStartedAt, currentNow, TURN_IN_PROGRESS_WINDOW_MS)) {
        pushBlock('turn-in-progress', '回合进行中');
      }

      // 3. Staged input not consumed yet (each field is bounded by its own *At timestamp).
      const pendingDirectorFresh =
        typeof defaultSession.pendingDirectorInput === 'string' &&
        defaultSession.pendingDirectorInput.trim().length > 0 &&
        isFreshTimestamp(finiteNumber(defaultSession.pendingDirectorInputAt), currentNow, STAGED_INPUT_WINDOW_MS);
      const stagedSidePaneFresh =
        typeof defaultSession.stagedSidePaneInput === 'string' &&
        defaultSession.stagedSidePaneInput.trim().length > 0 &&
        isFreshTimestamp(finiteNumber(defaultSession.stagedSidePaneInputAt), currentNow, STAGED_INPUT_WINDOW_MS);
      if (pendingDirectorFresh || stagedSidePaneFresh) {
        pushBlock('staged-input', '暂存输入未消费');
      }

      // 5. Reused writer/planner subagent woken up but turn not committed yet.
      // `pendingReuseTurnId` is cleared on commit, but can linger if the turn is abandoned,
      // so the lease's last activity timestamp bounds the signal.
      if (leaseReuseFresh(defaultSession.writerLease, currentNow) || leaseReuseFresh(defaultSession.plannerLease, currentNow)) {
        pushBlock('subagent-reuse', '复用子智能体已唤醒未落盘');
      }

      // 6. Analyzer queue / in-flight job (queue TTL 30 min, active job freshness 120 s).
      const analyzerQueue = Array.isArray(defaultSession.pendingAnalyzerQueue) ? defaultSession.pendingAnalyzerQueue : [];
      const queueFresh = analyzerQueue.some(
        (job) =>
          isObject(job) &&
          isFreshTimestamp(finiteNumber(job.createdAt), currentNow, ANALYZER_QUEUE_WINDOW_MS),
      );
      const activeJobFresh =
        isObject(defaultSession.activeAnalyzerJob) &&
        isFreshTimestamp(finiteNumber(defaultSession.activeAnalyzerJob.createdAt), currentNow, ACTIVE_ANALYZER_WINDOW_MS);
      if (queueFresh || activeJobFresh) {
        pushBlock('analyzer-activity', '分析器排队或在途');
      }

      // 7. Pre-generation plot plan waiting to be consumed (consume TTL is 5 minutes).
      const pendingPlotPlan = isObject(defaultSession.pendingPlotPlan) ? defaultSession.pendingPlotPlan : null;
      if (pendingPlotPlan && isFreshTimestamp(finiteNumber(pendingPlotPlan.createdAt), currentNow, PLOT_PLAN_WINDOW_MS)) {
        pushBlock('plot-plan-pending', '剧情规划待消费');
      }
    }

    // 4. Plain-text Stop hook turn not committed yet. `stopHookTurnId` is never cleared
    // on non-default writer sessions, so it is paired with the shared default session's
    // fresh dispatch timestamp (and the currently issued handoff id when available).
    let stopHookPending = false;
    if (defaultReadable && stopHookTurnFresh(defaultSession, defaultSession, currentNow, defaultReadable)) {
      stopHookPending = true;
    }
    let sessionFiles = [];
    try {
      if (fs.existsSync(sessionsDir)) {
        sessionFiles = fs.readdirSync(sessionsDir);
      } else {
        sessionFiles = [];
      }
    } catch {
      items.push(warnItem('unreadable-sessions-dir', 'sessions'));
      sessionFiles = [];
    }
    for (const fileName of sessionFiles.sort()) {
      const relPath = 'sessions/' + fileName;
      if (!fileName.endsWith('.json') || fileName === 'default.json') continue;
      const state = readJsonState(path.join(sessionsDir, fileName));
      if (state.status === 'missing') continue;
      if (state.status === 'invalid') {
        items.push(warnItem(warnId('unreadable', relPath), relPath));
        continue;
      }
      if (!stopHookPending && stopHookTurnFresh(state.value, defaultSession, currentNow, defaultReadable)) {
        stopHookPending = true;
      }
    }
    if (stopHookPending) {
      pushBlock('stop-hook-turn', '纯文本 Stop 钩子回合未落盘');
    }

    // 8. Pending branch fork. Fork payloads stay on disk until a matching SessionStart
    // consumes them, so createdAt (falling back to file mtime) bounds the signal.
    const forkRel = 'pending-fork.json';
    const forkState = readJsonState(path.join(root, 'pending-fork.json'));
    if (forkState.status === 'ok') {
      const createdAt = parseTimeValue(forkState.value.createdAt);
      const forkTimestamp = createdAt ?? finiteNumber(forkState.mtimeMs);
      if (isFreshTimestamp(forkTimestamp, currentNow, PENDING_FORK_WINDOW_MS)) {
        pushBlock('pending-fork', '待处理分支');
      }
    } else if (forkState.status === 'invalid') {
      items.push(warnItem('unreadable-pending-fork', forkRel));
    }

    // 9. IM pending delivery queue. IM bridge / companion being online but idle does not count;
    // only a non-empty, fresh pendingQueue blocks.
    const imRel = 'im-runtime.json';
    const imState = readJsonState(path.join(root, 'im-runtime.json'));
    if (imState.status === 'ok') {
      const queue = Array.isArray(imState.value.pendingQueue) ? imState.value.pendingQueue : [];
      const freshMessage = queue.some(
        (message) =>
          isObject(message) &&
          isFreshTimestamp(finiteNumber(message.receivedAt), currentNow, IM_PENDING_QUEUE_WINDOW_MS),
      );
      if (freshMessage) {
        pushBlock('im-pending-queue', 'IM 待投递消息');
      }
    } else if (imState.status === 'invalid') {
      items.push(warnItem('unreadable-im-runtime', imRel));
    }
  } catch {
    items.push({ id: 'probe-error', level: 'warn', label: '状态文件读不到：任务探测异常' });
  }
  const busy = items.some((item) => item.level === 'block');
  return { busy, items };
}
