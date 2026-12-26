import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probeActivity } from '../lib/activity-probe.mjs';

const NOW = 1_800_000_000_000;
const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-activity-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

function writeRaw(dir: string, rel: string, content: string): void {
  const full = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function writeJson(dir: string, rel: string, value: unknown): void {
  writeRaw(dir, rel, JSON.stringify(value));
}

function seedDefault(dir: string, overrides: Record<string, unknown> = {}): void {
  writeJson(dir, 'sessions/default.json', { conversationId: 'default', turnCount: 0, ...overrides });
}

type ProbeItem = { id: string; level: 'block' | 'warn'; label: string };
type ProbeResult = { busy: boolean; items: ProbeItem[] };

function blockItem(result: ProbeResult, id: string): ProbeItem | undefined {
  return result.items.find((item) => item.id === id && item.level === 'block');
}

function expectBlock(result: ProbeResult, id: string): void {
  expect(result.busy).toBe(true);
  expect(blockItem(result, id)).toBeTruthy();
}

function expectNoBlock(result: ProbeResult, id: string): void {
  expect(blockItem(result, id)).toBeUndefined();
}

describe('director-turn-dispatched', () => {
  it('blocks while a dispatched turn is fresh', () => {
    const dir = makeDir();
    seedDefault(dir, {
      directorTurnState: 'dispatched',
      lastTurnPersona: { startedAt: NOW - 60_000, storyKey: 'card', userName: 'u', userPersona: '' },
    });
    expectBlock(probeActivity(dir, NOW), 'director-turn-dispatched');
  });

  it('does not appear after the turn is committed', () => {
    const dir = makeDir();
    seedDefault(dir, { directorTurnState: 'committed' });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'director-turn-dispatched');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the dispatch window expired', () => {
    const dir = makeDir();
    seedDefault(dir, {
      directorTurnState: 'dispatched',
      lastTurnPersona: { startedAt: NOW - 10 * 60_000 - 1, storyKey: 'card', userName: 'u', userPersona: '' },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'director-turn-dispatched');
    expect(result.busy).toBe(false);
  });
});

describe('turn-in-progress', () => {
  it('blocks while lastTurnPersona.startedAt is within 10 minutes', () => {
    const dir = makeDir();
    seedDefault(dir, {
      lastTurnPersona: { startedAt: NOW - 9 * 60_000, storyKey: 'card', userName: 'u', userPersona: '' },
    });
    expectBlock(probeActivity(dir, NOW), 'turn-in-progress');
  });

  it('does not appear after commit clears lastTurnPersona', () => {
    const dir = makeDir();
    seedDefault(dir, { lastTurnPersona: undefined });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'turn-in-progress');
    expect(result.busy).toBe(false);
  });

  it('does not appear once lastTurnPersona.startedAt is older than 10 minutes', () => {
    const dir = makeDir();
    seedDefault(dir, {
      lastTurnPersona: { startedAt: NOW - 10 * 60_000 - 1, storyKey: 'card', userName: 'u', userPersona: '' },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'turn-in-progress');
    expect(result.busy).toBe(false);
  });
});

describe('staged-input', () => {
  it('blocks while pendingDirectorInput is present and fresh', () => {
    const dir = makeDir();
    seedDefault(dir, { pendingDirectorInput: 'hello', pendingDirectorInputAt: NOW - 60_000 });
    expectBlock(probeActivity(dir, NOW), 'staged-input');
  });

  it('blocks while stagedSidePaneInput is present and fresh', () => {
    const dir = makeDir();
    seedDefault(dir, { stagedSidePaneInput: 'side pane text', stagedSidePaneInputAt: NOW - 4 * 60_000 });
    expectBlock(probeActivity(dir, NOW), 'staged-input');
  });

  it('does not appear after both staged inputs are consumed', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingDirectorInput: undefined,
      pendingDirectorInputAt: undefined,
      stagedSidePaneInput: undefined,
      stagedSidePaneInputAt: undefined,
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'staged-input');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the 5-minute input window expired', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingDirectorInput: 'old pending',
      pendingDirectorInputAt: NOW - 5 * 60_000 - 1,
      stagedSidePaneInput: 'old staged',
      stagedSidePaneInputAt: NOW - 5 * 60_000 - 1,
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'staged-input');
    expect(result.busy).toBe(false);
  });
});

describe('stop-hook-turn', () => {
  function seedActiveDispatch(dir: string, startedAt = NOW - 60_000): void {
    seedDefault(dir, {
      lastIssuedCommitId: 'turn-1',
      directorTurnState: 'dispatched',
      lastTurnPersona: { startedAt, storyKey: 'card', userName: 'u', userPersona: '' },
    });
  }

  it('blocks when a writer session has an uncommitted stopHookTurnId for the active dispatch', () => {
    const dir = makeDir();
    seedActiveDispatch(dir);
    writeJson(dir, 'sessions/writer-1.json', {
      conversationId: 'writer-1',
      isWriterSubagent: true,
      stopHookTurnId: 'turn-1',
    });
    expectBlock(probeActivity(dir, NOW), 'stop-hook-turn');
  });

  it('does not appear after stopHookCommittedTurnId matches stopHookTurnId', () => {
    const dir = makeDir();
    seedActiveDispatch(dir);
    writeJson(dir, 'sessions/writer-1.json', {
      conversationId: 'writer-1',
      isWriterSubagent: true,
      stopHookTurnId: 'turn-1',
      stopHookCommittedTurnId: 'turn-1',
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'stop-hook-turn');
    expect(result.busy).toBe(true);
  });

  it('does not appear once the dispatch activity window expired', () => {
    const dir = makeDir();
    seedActiveDispatch(dir, NOW - 10 * 60_000 - 1);
    writeJson(dir, 'sessions/writer-1.json', {
      conversationId: 'writer-1',
      isWriterSubagent: true,
      stopHookTurnId: 'turn-1',
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'stop-hook-turn');
    expect(result.busy).toBe(false);
  });

  it('ignores stale writer sessions whose turnId is not the currently issued handoff', () => {
    const dir = makeDir();
    seedDefault(dir, {
      lastIssuedCommitId: 'turn-2',
      lastTurnPersona: { startedAt: NOW - 60_000, storyKey: 'card', userName: 'u', userPersona: '' },
    });
    writeJson(dir, 'sessions/writer-old.json', {
      conversationId: 'writer-old',
      isWriterSubagent: true,
      stopHookTurnId: 'turn-1',
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'stop-hook-turn');
  });

  it('does not block after round-2 Stop hook clears stopHookCommittedTurnId on a committed turn', () => {
    const dir = makeDir();
    seedDefault(dir, {
      lastIssuedCommitId: 'turn-1',
      directorTurnState: 'committed',
      lastDispatchedStagedAt: NOW - 10_000,
    });
    writeJson(dir, 'sessions/writer-1.json', {
      conversationId: 'writer-1',
      isWriterSubagent: true,
      stopHookTurnId: 'turn-1',
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'stop-hook-turn');
    expect(result.busy).toBe(false);
  });
});

describe('subagent-reuse', () => {
  it('blocks while writerLease.pendingReuseTurnId is fresh', () => {
    const dir = makeDir();
    seedDefault(dir, {
      writerLease: {
        role: 'writer',
        pendingReuseTurnId: 'turn-1',
        lastUsedAt: NOW - 60_000,
        spawnedAt: NOW - 5 * 60_000,
      },
    });
    expectBlock(probeActivity(dir, NOW), 'subagent-reuse');
  });

  it('blocks while plannerLease.pendingReuseTurnId is fresh', () => {
    const dir = makeDir();
    seedDefault(dir, {
      plannerLease: {
        role: 'planner',
        pendingReuseTurnId: 'turn-1',
        lastUsedAt: NOW - 60_000,
        spawnedAt: NOW - 5 * 60_000,
      },
    });
    expectBlock(probeActivity(dir, NOW), 'subagent-reuse');
  });

  it('does not appear after commit clears pendingReuseTurnId', () => {
    const dir = makeDir();
    seedDefault(dir, {
      writerLease: { role: 'writer', lastUsedAt: NOW - 60_000, spawnedAt: NOW - 5 * 60_000 },
      plannerLease: { role: 'planner', lastUsedAt: NOW - 60_000, spawnedAt: NOW - 5 * 60_000 },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'subagent-reuse');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the lease activity window expired', () => {
    const dir = makeDir();
    seedDefault(dir, {
      writerLease: {
        role: 'writer',
        pendingReuseTurnId: 'turn-1',
        lastUsedAt: NOW - 10 * 60_000 - 1,
        spawnedAt: NOW - 20 * 60_000,
      },
      plannerLease: {
        role: 'planner',
        pendingReuseTurnId: 'turn-1',
        lastUsedAt: NOW - 10 * 60_000 - 1,
        spawnedAt: NOW - 20 * 60_000,
      },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'subagent-reuse');
    expect(result.busy).toBe(false);
  });
});

describe('analyzer-activity', () => {
  it('blocks while a queued analyzer job is within 30 minutes', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingAnalyzerQueue: [{ jobId: 'j1', createdAt: NOW - 29 * 60_000 }],
    });
    expectBlock(probeActivity(dir, NOW), 'analyzer-activity');
  });

  it('blocks while an active analyzer job is within 120 seconds', () => {
    const dir = makeDir();
    seedDefault(dir, {
      activeAnalyzerJob: { jobId: 'j1', createdAt: NOW - 100_000 },
    });
    expectBlock(probeActivity(dir, NOW), 'analyzer-activity');
  });

  it('does not appear after the queue is consumed and active job cleared', () => {
    const dir = makeDir();
    seedDefault(dir, { pendingAnalyzerQueue: [], activeAnalyzerJob: undefined });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'analyzer-activity');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the queue job is older than 30 minutes', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingAnalyzerQueue: [{ jobId: 'j1', createdAt: NOW - 30 * 60_000 - 1 }],
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'analyzer-activity');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the active analyzer job is older than 120 seconds', () => {
    const dir = makeDir();
    seedDefault(dir, {
      activeAnalyzerJob: { jobId: 'j1', createdAt: NOW - 120_000 - 1 },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'analyzer-activity');
    expect(result.busy).toBe(false);
  });
});

describe('plot-plan-pending', () => {
  it('blocks while pendingPlotPlan exists and is fresh', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingPlotPlan: { inputHash: 'h', planText: 'plan', recalledCodes: [], createdAt: NOW - 60_000, storyKey: 'card' },
    });
    expectBlock(probeActivity(dir, NOW), 'plot-plan-pending');
  });

  it('does not appear after the plan is consumed', () => {
    const dir = makeDir();
    seedDefault(dir, { pendingPlotPlan: undefined });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'plot-plan-pending');
    expect(result.busy).toBe(false);
  });

  it('does not appear once the plan is older than the 5-minute consume TTL', () => {
    const dir = makeDir();
    seedDefault(dir, {
      pendingPlotPlan: { inputHash: 'h', planText: 'plan', recalledCodes: [], createdAt: NOW - 5 * 60_000 - 1, storyKey: 'card' },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'plot-plan-pending');
    expect(result.busy).toBe(false);
  });
});

describe('pending-fork', () => {
  it('blocks while a fresh pending-fork.json exists', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeJson(dir, 'pending-fork.json', {
      cardId: 'card',
      turns: [],
      state: {},
      createdAt: new Date(NOW - 60_000).toISOString(),
    });
    expectBlock(probeActivity(dir, NOW), 'pending-fork');
  });

  it('does not appear once pending-fork.json is consumed (absent)', () => {
    const dir = makeDir();
    seedDefault(dir);
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'pending-fork');
    expect(result.busy).toBe(false);
    expect(result.items).toEqual([]);
  });

  it('does not appear once pending-fork.json is older than the window', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeJson(dir, 'pending-fork.json', {
      cardId: 'card',
      turns: [],
      state: {},
      createdAt: new Date(NOW - 30 * 60_000 - 1).toISOString(),
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'pending-fork');
    expect(result.busy).toBe(false);
  });
});

describe('im-pending-queue', () => {
  it('blocks while im-runtime.json has a fresh pendingQueue message', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeJson(dir, 'im-runtime.json', {
      connectionState: 'connected',
      sidecarHeartbeatAt: NOW - 1000,
      pendingQueue: [
        {
          id: 'm1',
          provider: 'telegram',
          chatId: 'chat-1',
          messageId: 'msg-1',
          text: 'hello',
          receivedAt: NOW - 60_000,
        },
      ],
    });
    expectBlock(probeActivity(dir, NOW), 'im-pending-queue');
  });

  it('does not block for an online but idle IM bridge', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeJson(dir, 'im-runtime.json', {
      connectionState: 'connected',
      sidecarHeartbeatAt: NOW - 1000,
      relayHeartbeatAt: NOW - 1000,
      activeInboundOwner: 'sidecar',
      pendingQueue: [],
      progress: { provider: 'telegram', chatId: 'c', editable: true, stage: 'started', text: 'x', updatedAt: NOW - 1000 },
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'im-pending-queue');
    expect(result.busy).toBe(false);
    expect(result.items).toEqual([]);
  });

  it('does not appear once the queued message is older than the window', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeJson(dir, 'im-runtime.json', {
      connectionState: 'connected',
      pendingQueue: [
        {
          id: 'm1',
          provider: 'telegram',
          chatId: 'chat-1',
          messageId: 'msg-1',
          text: 'old',
          receivedAt: NOW - 30 * 60_000 - 1,
        },
      ],
    });
    const result = probeActivity(dir, NOW);
    expectNoBlock(result, 'im-pending-queue');
    expect(result.busy).toBe(false);
  });
});

describe('unreadable or corrupt state files', () => {
  it('reports only warns when the data directory has no state files', () => {
    const dir = makeDir();
    const result = probeActivity(dir, NOW);
    expect(result.busy).toBe(false);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((item) => item.level === 'warn')).toBe(true);
  });

  it('reports only a warn when sessions/default.json is corrupt', () => {
    const dir = makeDir();
    writeRaw(dir, 'sessions/default.json', '{not valid json');
    const result = probeActivity(dir, NOW);
    expect(result.busy).toBe(false);
    expect(result.items.every((item) => item.level === 'warn')).toBe(true);
    expect(result.items.some((item) => item.id.includes('sessions-default'))).toBe(true);
  });

  it('reports only a warn for a corrupt non-default session file', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeRaw(dir, 'sessions/writer-corrupt.json', '{broken');
    const result = probeActivity(dir, NOW);
    expect(result.busy).toBe(false);
    expect(result.items.every((item) => item.level === 'warn')).toBe(true);
    expect(result.items.some((item) => item.id.includes('writer-corrupt'))).toBe(true);
  });

  it('reports only a warn when pending-fork.json is corrupt', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeRaw(dir, 'pending-fork.json', 'not-json');
    const result = probeActivity(dir, NOW);
    expect(result.busy).toBe(false);
    expect(result.items.every((item) => item.level === 'warn')).toBe(true);
    expect(result.items.some((item) => item.id === 'unreadable-pending-fork')).toBe(true);
  });

  it('reports only a warn when im-runtime.json is corrupt', () => {
    const dir = makeDir();
    seedDefault(dir);
    writeRaw(dir, 'im-runtime.json', '{oops');
    const result = probeActivity(dir, NOW);
    expect(result.busy).toBe(false);
    expect(result.items.every((item) => item.level === 'warn')).toBe(true);
    expect(result.items.some((item) => item.id === 'unreadable-im-runtime')).toBe(true);
  });

  it('never throws for invalid dataDir values', () => {
    for (const value of [undefined, '', '   ']) {
      const result = probeActivity(value as unknown as string, NOW) as ProbeResult;
      expect(result.busy).toBe(false);
      expect(result.items.every((item) => item.level === 'warn')).toBe(true);
    }
  });

  it('ignores missing optional files without warns when default session is readable', () => {
    const dir = makeDir();
    seedDefault(dir);
    const result = probeActivity(dir, NOW);
    expect(result).toEqual({ busy: false, items: [] });
  });
});
