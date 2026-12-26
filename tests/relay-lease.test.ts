import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { resolveImBridgeConfig } from '../src/core/types.js';
import { TavernStorage } from '../src/core/storage.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { enqueueInboundImMessage } from '../src/agy/im-dispatcher.js';
import { authorizeRelayPane, claimPendingRpRelayToken, issueRpRelayLease, rejectUnboundRelayPane, verifyRelayPaneFromRpTurn } from '../src/core/relay-lease.js';

describe('multi-window RP relay lease isolation', () => {
  let dataDir: string;
  let storage: TavernStorage;
  let client: Client;
  let server: (typeof import('../src/agy/mcp-server.js'))['server'];

  const tool = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool(
      name.startsWith('story_app_')
        ? { name: 'story_app_call', arguments: { action: name, params: args } }
        : { name, arguments: args },
    );

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await tool(name, args);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  };

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-relay-lease-'));
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', path.resolve('src/ui/index.html'));
    storage = new TavernStorage(dataDir);
    storage.saveCard({
      id: 'cage',
      name: '笼中雀',
      description: '测试角色卡',
      personality: '',
      scenario: '',
      firstMessage: '开场白',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: [],
      importedAt: new Date().toISOString(),
    });
    storage.saveConfig({
      userName: '主人',
      activeCardId: 'cage',
      enabled: true,
      directorMode: true,
      companionWeb: {
        enabled: true,
        bindMode: 'loopback',
        port: 29700 + Math.floor(Math.random() * 500),
        publicTunnel: false,
      },
      imBridge: resolveImBridgeConfig({
        enabled: true,
        inboundEnabled: true,
        inboundMode: 'relay',
        outboundEnabled: false,
      }),
    });
    ({ server } = await import('../src/agy/mcp-server.js'));
    client = new Client({ name: 'relay-lease-test', version: '1' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
  });

  afterEach(async () => {
    try {
      await call('story_app_update_companion_web', { enabled: false });
    } catch {
      // ignore teardown errors
    }
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('prevents an unbound coding window side-pane from stealing IM or Companion turns from the /rp window', async () => {
    const codingPaneId = 'pane-coding-window';
    const rpPaneId = 'pane-rp-window';

    // Before /rp is ever invoked, a coding window side-pane cannot become online or pop inbound messages.
    enqueueInboundImMessage(storage, {
      id: 'im-1',
      provider: 'telegram',
      chatId: 'chat-1',
      messageId: 'm-1',
      text: '手机发来的第19楼',
      receivedAt: Date.now(),
    });
    const beforeCodingIm = await call('story_app_im_poll_inbox', {
      takeMessage: true,
      paneId: codingPaneId,
    });
    expect(beforeCodingIm.relayAuthorized).toBe(false);
    expect(beforeCodingIm.relayReason).toBe('rp_not_bound');
    expect(beforeCodingIm.message).toBeNull();

    const beforeCodingCompanion = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: codingPaneId,
    });
    expect(beforeCodingCompanion.relayAuthorized).toBe(false);
    expect(beforeCodingCompanion.companionWebStatus.desktopRelayOnline).toBe(false);

    // User runs `/rp` in the RP conversation. In live AGY, PreInvocation fires multiple times
    // for the same `/rp` turn (before read_file, before story_open_panel, and after story_open_panel).
    // Follow-up invocations must NOT rotate activeRpRelayToken and invalidate the claimed token.
    handlePreInvocation({ conversationId: 'conv-rp', lastUserInput: '/rp', invocationNum: 1 }, storage);
    handlePreInvocation({ conversationId: 'conv-rp', lastUserInput: '/rp', invocationNum: 2 }, storage);
    const rpOpen = await call('story_open_panel', {});
    expect(typeof rpOpen.rpRelayToken).toBe('string');
    const rpToken = rpOpen.rpRelayToken as string;
    handlePreInvocation({ conversationId: 'conv-rp', lastUserInput: '/rp', invocationNum: 3 }, storage);

    // A second `story_open_panel` (e.g. clicking '+' in a coding window) must NOT receive the consumed token.
    const codingOpen = await call('story_open_panel', {});
    expect(codingOpen.rpRelayToken).toBeUndefined();

    // Coding window races first on both IM and Companion inboxes — strictly rejected.
    const codingImRace = await call('story_app_im_poll_inbox', {
      takeMessage: true,
      paneId: codingPaneId,
    });
    expect(codingImRace.relayAuthorized).toBe(false);
    expect(codingImRace.relayReason).toBe('unbound_pane');
    expect(codingImRace.message).toBeNull();

    const codingCompanionRace = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: codingPaneId,
    });
    expect(codingCompanionRace.relayAuthorized).toBe(false);
    expect(codingCompanionRace.companionWebStatus.desktopRelayOnline).toBe(false);

    // RP window polls with its claimed token — authorized, heartbeats online, and receives the queued message.
    const rpCompanionPoll = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: rpPaneId,
      rpRelayToken: rpToken,
    });
    expect(rpCompanionPoll.relayAuthorized).toBe(true);
    expect(rpCompanionPoll.companionWebStatus.desktopRelayOnline).toBe(true);

    const rpImPoll = await call('story_app_im_poll_inbox', {
      takeMessage: true,
      paneId: rpPaneId,
      rpRelayToken: rpToken,
    });
    expect(rpImPoll.relayAuthorized).toBe(true);
    expect(rpImPoll.message?.text).toBe('手机发来的第19楼');

    // Coding window polling while RP window is online must NOT clear RP window's online heartbeat.
    const codingAfterOnline = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: codingPaneId,
    });
    expect(codingAfterOnline.relayAuthorized).toBe(false);
    expect(codingAfterOnline.companionWebStatus.desktopRelayOnline).toBe(true);

    // `/rp off` revokes relay ownership and immediately clears desktopRelayOnline on next poll.
    handlePreInvocation({ conversationId: 'conv-rp', lastUserInput: '/rp off', invocationNum: 1 }, storage);
    const afterOff = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: rpPaneId,
      rpRelayToken: rpToken,
    });
    expect(afterOff.relayAuthorized).toBe(false);
    expect(afterOff.relayReason).toBe('rp_not_bound');
    expect(afterOff.companionWebStatus.desktopRelayOnline).toBe(false);
  });

  it('auto-promotes a restarted RP side-pane once it dispatches a turn in an /rp-bound window, and bans unbound panes', async () => {
    const codingPaneId = 'pane-coding-after-restart';
    const restartedRpPaneId = 'pane-rp-after-restart';

    // Bind RP window once (simulating session persisted before AGY restart).
    handlePreInvocation({ conversationId: 'conv-rp', lastUserInput: '/rp', invocationNum: 1 }, storage);
    // Consume the initial claim so neither restarted pane holds rpRelayToken.
    await call('story_open_panel', {});

    // Neither restarted pane is authorized yet until verified.
    const unverifiedRp = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: restartedRpPaneId,
    });
    expect(unverifiedRp.relayAuthorized).toBe(false);

    // User sends one turn from the restarted RP window's side-pane.
    const rpSubmissionId = crypto.randomUUID();
    await call('story_app_stage_director_input', {
      text: '从重启后的 RP 侧边栏发出一楼',
      submissionId: rpSubmissionId,
      paneId: restartedRpPaneId,
      source: 'ui',
    });
    const rpHookOut = handlePreInvocation(
      {
        conversationId: 'conv-rp',
        lastUserInput: `第 #1 楼 · 开始演绎 [${rpSubmissionId}]`,
        invocationNum: 1,
      },
      storage,
    );
    expect(JSON.stringify(rpHookOut)).toContain('Story Director');

    // Now the restarted RP pane is verified and authorized without retyping `/rp`, while coding pane stays blocked.
    const verifiedRp = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: restartedRpPaneId,
    });
    expect(verifiedRp.relayAuthorized).toBe(true);
    expect(verifiedRp.companionWebStatus.desktopRelayOnline).toBe(true);

    const codingStillBlocked = await call('story_app_companion_poll_inbox', {
      takeMessage: true,
      heartbeat: true,
      paneId: codingPaneId,
    });
    expect(codingStillBlocked.relayAuthorized).toBe(false);

    // A stale placeholder with a DIFFERENT submissionId in an unbound window must NEVER wipe or ban
    // a newer legitimate RP turn staged by the RP window.
    const newerRpSubmissionId = crypto.randomUUID();
    const staleSubmissionId = crypto.randomUUID();
    await call('story_app_stage_director_input', {
      text: '合法 RP 窗口刚暂存的新消息',
      submissionId: newerRpSubmissionId,
      paneId: restartedRpPaneId,
      source: 'ui',
    });
    handlePreInvocation(
      {
        conversationId: 'conv-coding',
        lastUserInput: `第 #9 楼 · 开始演绎 [${staleSubmissionId}]`,
        invocationNum: 1,
      },
      storage,
    );
    const sharedStillSafe = storage.getSession('default');
    expect(sharedStillSafe.stagedSubmissionId).toBe(newerRpSubmissionId);
    expect(sharedStillSafe.verifiedRelayPaneId).toBe(restartedRpPaneId);
    expect(sharedStillSafe.rejectedRelayPaneIds ?? []).not.toContain(restartedRpPaneId);

    // Safety net: if an unbound coding window ever triggers a staged side-pane placeholder,
    // PreInvocation disqualifies that pane and records the companion rejection for mobile feedback.
    const badSubmissionId = crypto.randomUUID();
    await call('story_app_stage_director_input', {
      text: '误发到开发窗口的消息',
      submissionId: badSubmissionId,
      paneId: codingPaneId,
      companionId: 'cmp-err-1',
      source: 'ui',
    });
    const unboundHookOut = handlePreInvocation(
      {
        conversationId: 'conv-coding',
        lastUserInput: `第 #2 楼 · 开始演绎 [${badSubmissionId}]`,
        invocationNum: 1,
      },
      storage,
    );
    expect(unboundHookOut).toEqual({});

    const sharedAfter = storage.getSession('default');
    expect(sharedAfter.rejectedRelayPaneIds).toContain(codingPaneId);
    expect(sharedAfter.lastRejectedCompanionSend?.id).toBe('cmp-err-1');
    const codingCheck = authorizeRelayPane(sharedAfter, storage.getConfig(), { paneId: codingPaneId });
    expect(codingCheck.authorized).toBe(false);
    expect(codingCheck.reason).toBe('rejected_pane');
  });

  it('handles claim expiry and pure stateless mode cleanly in relay-lease helpers', () => {
    const shared = storage.getSession('default');
    const now = 1_000_000;
    const token = issueRpRelayLease(shared, now);
    expect(claimPendingRpRelayToken(shared, now + 120_000)).toEqual({ dirty: true });
    expect(shared.pendingRpRelayClaim).toBeUndefined();

    // Pure stateless mode (directorMode: false, statelessPerTurn: true) does not require `/rp`.
    const statelessConfig = { ...storage.getConfig(), directorMode: false, statelessPerTurn: true };
    expect(authorizeRelayPane(shared, statelessConfig, { paneId: 'stateless-pane' }).authorized).toBe(true);

    // Rejected pane stays rejected until explicitly re-verified by an RP turn.
    rejectUnboundRelayPane(shared, 'pane-x', undefined, now);
    expect(authorizeRelayPane(shared, statelessConfig, { paneId: 'pane-x' }).reason).toBe('rejected_pane');
    expect(verifyRelayPaneFromRpTurn(shared, 'pane-x')).toBe(true);
    expect(authorizeRelayPane(shared, storage.getConfig(), { paneId: 'pane-x' }).authorized).toBe(true);
    expect(authorizeRelayPane(shared, storage.getConfig(), { paneId: 'pane-y', rpRelayToken: token }).authorized).toBe(true);
  });
});
