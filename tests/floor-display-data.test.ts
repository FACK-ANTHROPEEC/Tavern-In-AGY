import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StoryLogStore } from '../src/core/story-log.js';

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
});
