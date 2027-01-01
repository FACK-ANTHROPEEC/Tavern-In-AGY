import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveStoryKey, StoryLogStore } from '../src/core/story-log.js';
import { mergeNarrativeIntoDisplayNarrative } from '../src/core/mvu-engine.js';

describe('inline floor display data', () => {
  const tmp = fs.realpathSync(os.tmpdir());
  const dataDir = fs.mkdtempSync(path.join(tmp, 'tavern-floor-display-'));
  const client = new Client({ name: 'offline-floor-test', version: '1' });
  let plugin: typeof import('../src/agy/mcp-server.js');
  let cardId: string;

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    return result.structuredContent as Record<string, any>;
  }

  beforeAll(async () => {
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    plugin = await import('../src/agy/mcp-server.js');
    const [host, app] = InMemoryTransport.createLinkedPair();
    await Promise.all([plugin.server.connect(host), client.connect(app)]);
    routeAppToolCalls(client);
    const imported = await call('story_app_import_card', {
      filename: 'floor.json', setActive: true, jsonText: JSON.stringify({ name: 'Floor fixture', first_mes: 'Opening' }),
    });
    cardId = imported.config.activeCardId;
  });
  afterAll(async () => {
    await client.close();
    await plugin?.server.close();
    vi.unstubAllEnvs();
    if (path.dirname(fs.realpathSync(dataDir)) === tmp) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('preserves original regex captures while editing, including floors with only an update block', async () => {
    const block = '<UpdateVariable><Analysis>Rain begins</Analysis><JSONPatch>[{"op":"add","path":"/weather","value":"rain"}]</JSONPatch></UpdateVariable>';
    const result = await call('story_commit_turn', { narrative: 'Street.\n' + block + '\n<memory_summary>Brief.</memory_summary>' });
    const floor = result.committedTurn;
    expect(floor).toMatchObject({ narrative: 'Street.', displayNarrative: 'Street.\n' + block, memorySummary: 'Brief.' });
    const lookup = { cardId, chatSlot: 'default', turnId: floor.turnId };
    expect(await call('story_app_get_turn_stat_data', lookup)).toMatchObject({ found: true, statData: { weather: 'rain' } });
    for (const mismatch of [{ cardId: 'another-card' }, { chatSlot: 'another-slot' }, { turnId: 'another-turn' }]) {
      expect(await call('story_app_get_turn_stat_data', { ...lookup, ...mismatch })).toEqual({ found: false });
    }

    const editedBlock = block.replace('Rain begins', 'Different analysis').replace('"rain"', '"sun"');
    const edited = await call('story_app_edit_turn', { turnId: floor.turnId, narrative: editedBlock });
    expect(edited.storyTurns.find((t: { turnId: string }) => t.turnId === floor.turnId)).toMatchObject({
      narrative: '', displayNarrative: editedBlock, memorySummary: 'Brief.',
    });
    expect(await call('story_app_get_turn_stat_data', lookup)).toMatchObject({ statData: { weather: 'rain' } });
    const plain = await call('story_app_edit_turn', { turnId: floor.turnId, narrative: 'Clear skies.' });
    const plainFloor = plain.storyTurns.find((t: { turnId: string }) => t.turnId === floor.turnId);
    expect(plainFloor.narrative).toBe('Clear skies.');
    expect(plainFloor.displayNarrative).toBeUndefined();
  });

  it('merges clean extension edits back around hidden MVU blocks and rejects unsafe edits', () => {
    const mvuBlock = '<UpdateVariable><Analysis>Keep</Analysis><JSONPatch>[{"op":"add","path":"/hp","value":5}]</JSONPatch></UpdateVariable>';
    // Trailing block (most common layout)
    expect(mergeNarrativeIntoDisplayNarrative(
      'Scene one.\nScene two.',
      'Scene one.\n<tag>img</tag>\nScene two.',
      'Scene one.\nScene two.\n' + mvuBlock,
    )).toBe('Scene one.\n<tag>img</tag>\nScene two.\n' + mvuBlock);
    // Leading block
    expect(mergeNarrativeIntoDisplayNarrative(
      'Scene one.',
      'Scene one.\n<tag>img</tag>',
      mvuBlock + '\nScene one.',
    )).toBe(mvuBlock + '\nScene one.\n<tag>img</tag>');
    // Single interior block (edit confined cleanly to one side)
    expect(mergeNarrativeIntoDisplayNarrative(
      'Head.\n\nTail.',
      'Head.\n\nTail.\n<tag>img</tag>',
      'Head.\n' + mvuBlock + '\nTail.',
    )).toBe('Head.\n' + mvuBlock + '\nTail.\n<tag>img</tag>');
    expect(mergeNarrativeIntoDisplayNarrative(
      'Head.\n\nTail.',
      'Head.\n<tag>img</tag>\n\nTail.',
      'Head.\n' + mvuBlock + '\nTail.',
    )).toBe('Head.\n<tag>img</tag>\n' + mvuBlock + '\nTail.');
    // Ambiguous boundary edit or multiple non-contiguous blocks fail closed
    expect(mergeNarrativeIntoDisplayNarrative(
      'Head.\n\nTail.',
      'Head.\n<tag>img</tag>\nTail.',
      'Head.\n' + mvuBlock + '\nTail.',
    )).toBeUndefined();
    expect(mergeNarrativeIntoDisplayNarrative(
      'A.\n\nB.\n\nC.',
      'A.\n\nB.\n\nC.\n<tag>img</tag>',
      'A.\n' + mvuBlock + '\nB.\n' + mvuBlock + '\nC.',
    )).toBeUndefined();
    // Introducing a new MVU block fails closed
    expect(mergeNarrativeIntoDisplayNarrative(
      'Scene.',
      'Scene.\n' + mvuBlock,
      'Scene.\n' + mvuBlock,
    )).toBeUndefined();
  });

  it('allows expected-checked REST/context edits on MVU floors while preserving displayNarrative, summary and statData', async () => {
    const slot = await call('story_app_new_chat_slot', {});
    const slotId = slot.activeChatSlot as string;
    try {
      const block = '<UpdateVariable><Analysis>Rain begins</Analysis><JSONPatch>[{"op":"add","path":"/mood","value":"calm"}]</JSONPatch></UpdateVariable>';
      const originalNarrative = 'Street scene.\n<summary>Hero arrived.</summary>';
      const committed = await call('story_commit_turn', {
        narrative: originalNarrative + '\n' + block + '\n<memory_summary>Brief recap.</memory_summary>',
      });
      const floor = committed.committedTurn;
      const scope = { cardId, chatSlot: slotId, revision: committed.storyRevision as string };
      const editWithExpected = (nextNarrative: string, revision = scope.revision) =>
        client.callTool({
          name: 'story_app_edit_turn',
          arguments: {
            turnId: floor.turnId,
            narrative: nextNarrative,
            expected: { ...scope, revision, index: floor.index, previous: originalNarrative },
          },
        });

      // Reject injecting <memory_summary>, injecting <UpdateVariable>, or altering <summary>
      for (const unsafe of [
        originalNarrative + '\n<memory_summary>tampered</memory_summary>',
        originalNarrative + '\n' + block,
        'Street scene.\n<summary>Tampered.</summary>',
        'Street scene.',
      ]) {
        const rejected = (await editWithExpected(unsafe)).structuredContent as Record<string, any>;
        expect(rejected).toEqual({ saved: false, unsupported: true });
      }
      const unchanged = await call('story_app_get_turn_stat_data', { cardId, chatSlot: slotId, turnId: floor.turnId });
      expect(unchanged).toMatchObject({ found: true, statData: { mood: 'calm' } });

      // Inserting markup into visible prose preserves MVU block, preset <summary>, memorySummary and statData
      const tagged = 'Street scene.\n<div data-slot="1"></div>\n<summary>Hero arrived.</summary>';
      const ok = (await editWithExpected(tagged)).structuredContent as Record<string, any>;
      expect(ok.saved).toBe(true);
      const updated = ok.storyTurns.find((t: { turnId: string }) => t.turnId === floor.turnId);
      expect(updated).toMatchObject({
        narrative: tagged,
        displayNarrative: tagged + '\n' + block,
        memorySummary: 'Brief recap.',
      });
      expect(await call('story_app_get_turn_stat_data', { cardId, chatSlot: slotId, turnId: floor.turnId }))
        .toMatchObject({ found: true, statData: { mood: 'calm' } });
    } finally {
      await call('story_app_switch_chat_slot', { slotId: 'default' });
      await call('story_app_delete_chat_slot', { slotId });
    }
  });

  it('marks the opening preview so a delayed launch cannot replace the transcript', async () => {
    const log = new StoryLogStore(dataDir);
    const turn = log.appendTurn(cardId, { narrative: 'Already saved.' });
    const preview = await call('story_open_panel', {});
    expect(preview).toMatchObject({ panelPreview: true, storyTurns: [] });
    const full = await call('story_app_bootstrap', {});
    expect(full.panelPreview).toBeUndefined();
    expect(full.storyTurns.some((row: { turnId: string }) => row.turnId === turn.turnId)).toBe(true);
  });

  it('preserves empty snapshots and reports an older turn without a snapshot as missing', async () => {
    const log = new StoryLogStore(dataDir);
    const legacy = log.appendTurn(cardId, { narrative: 'Legacy.' });
    const empty = log.appendTurn(cardId, { narrative: 'Empty state.', statData: {} });
    const lookup = { cardId, chatSlot: 'default' };
    expect(await call('story_app_get_turn_stat_data', { ...lookup, turnId: legacy.turnId })).toEqual({ found: false });
    expect(await call('story_app_get_turn_stat_data', { ...lookup, turnId: empty.turnId })).toEqual({ found: true, statData: {} });
  });

  it('persists chat metadata per slot, accepts retries and rejects stale writes', async () => {
    const scope = { cardId, chatSlot: 'default' };
    const save = (previous: object, variables: object, chatSlot = scope.chatSlot) =>
      client.callTool({ name: 'story_app_set_chat_variables', arguments: { ...scope, chatSlot, previous, variables } });
    const value = { settled: 2, notes: ['done'] };
    expect((await call('story_app_bootstrap', {})).chatVariables).toEqual({});
    expect((await save({}, value)).structuredContent).toEqual({ saved: true });
    expect((await save({}, { notes: ['done'], settled: 2 })).structuredContent).toEqual({ saved: true });
    expect((await save({}, { settled: 0 })).isError).toBe(true);
    const other = await call('story_app_new_chat_slot', {});
    expect(other.chatVariables).toEqual({});
    expect((await save(value, {})).isError).toBe(true);
    expect((await save({}, { other: true }, other.activeChatSlot)).structuredContent).toEqual({ saved: true });
    expect((await call('story_app_switch_chat_slot', { slotId: 'default' })).chatVariables).toEqual(value);
    await call('story_app_delete_chat_slot', { slotId: other.activeChatSlot });
  });

  it('returns only readable MVU state when the caller asks for a save receipt', async () => {
    const state = { statData: { hp: 3, $meta: { extensible: true } } };
    expect(await call('story_app_set_stat_data', { ...state, receiptOnly: true })).toEqual({ statData: { hp: 3 } });
    expect(await call('story_app_set_stat_data', state)).toMatchObject({ config: { activeCardId: cardId }, storyTurns: expect.any(Array) });
  });

  it('pages past the 200-turn boot window by original turn ID and counts unpaired floors correctly', async () => {
    const { activeChatSlot: slot } = await call('story_app_new_chat_slot', {});
    const log = new StoryLogStore(dataDir);
    const key = resolveStoryKey(cardId, slot);
    for (let i = 1; i <= 205; i++) {
      log.appendTurn(key, { userMessage: i % 2 ? 'Prompt' : undefined, narrative: String(i), statData: { value: i } });
    }
    const boot = await call('story_app_bootstrap', {});
    expect(boot.storyTurns).toHaveLength(200);
    expect(boot.earlierFloorCount).toBe(8);
    const request = { cardId, chatSlot: slot, beforeTurnId: boot.storyTurns[0].turnId, floorCount: 3 };
    const page = await call('story_app_get_earlier_turns', request);
    expect(page.earlierFloorCount).toBe(5);
    expect(page.turns.map((turn: { narrative: string }) => turn.narrative)).toEqual(['4', '5']);
    expect(page.turns[0]).not.toHaveProperty('statData');
    const odd = await call('story_app_get_earlier_turns', { ...request, beforeTurnId: page.turns[0].turnId, floorCount: 1 });
    expect(odd).toMatchObject({ earlierFloorCount: 3, turns: [{ narrative: '3', userMessage: 'Prompt' }] });
    for (const change of [{ chatSlot: 'default' }, { beforeTurnId: 'missing' }]) {
      expect((await client.callTool({ name: 'story_app_get_earlier_turns', arguments: { ...request, ...change } })).isError).toBe(true);
    }
    await call('story_app_delete_chat_slot', { slotId: slot });
  }, 15_000);
});
