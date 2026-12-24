import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';

it('bootstraps 100 cards without bulk thumbnails and loads the requested page through App RPC', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-card-library-'));
  const client = new Client({ name: 'card-library-test', version: '1' });
  const [host, transport] = InMemoryTransport.createLinkedPair();
  let server: (typeof import('../src/agy/mcp-server.js'))['server'] | undefined;
  try {
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    const storage = new TavernStorage(dir);
    const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVdUAAAAASUVORK5CYII=';
    const ids = Array.from({ length: 100 }, (_, i) => `card-${i}`);
    ids.forEach((id, i) => storage.saveCard({
      id,
      name: i % 2 ? `云岚 ${i}` : `Evelyn ${i}`,
      description: '', personality: '', scenario: 'test', firstMessage: 'Hi', messageExample: '',
      systemPrompt: '', postHistoryInstructions: '', creatorNotes: '',
      tags: ['test'],
      avatarDataUrl: dataUrl,
      importedAt: new Date(i * 1000).toISOString(),
    }));
    storage.saveConfig({ activeCardId: ids[0] });
    ({ server } = await import('../src/agy/mcp-server.js'));
    await server.connect(host);
    await client.connect(transport);
    routeAppToolCalls(client);

    const result = await client.callTool({ name: 'story_app_bootstrap', arguments: {} });
    const summaries = result.structuredContent?.cards as Array<{ id: string; avatarDataUrl?: string; avatarSize: number }>;
    expect(summaries).toHaveLength(100);
    expect(summaries.filter((card) => card.avatarDataUrl).map((card) => card.id)).toEqual([ids[0]]);
    expect(summaries.every((card) => card.avatarSize === dataUrl.length)).toBe(true);

    const page = ids.slice(80);
    const thumbnails = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: page } });
    expect(thumbnails.structuredContent?.avatars).toEqual(page.map((id) => ({ id, dataUrl })));
    const missing = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: ['missing', ids[99], ids[99]] } });
    expect(missing.structuredContent?.avatars).toEqual([{ id: ids[99], dataUrl }]);
    expect((await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: ids.slice(0, 21) } })).isError).toBe(true);


    const favoritesCall = (change?: { id: string; favorite: boolean }) => client.callTool({
      name: 'story_app_card_favorites', arguments: change ? { change } : {},
    });
    const configFile = path.join(dir, 'config.json');
    const configBefore = fs.readFileSync(configFile, 'utf8');
    expect((await favoritesCall()).structuredContent?.favoriteIds).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'card-favorites.json'))).toBe(false);
    expect((await favoritesCall({ id: ids[94], favorite: true })).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect((await favoritesCall({ id: ids[94], favorite: true })).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect((await favoritesCall({ id: 'missing', favorite: true })).isError).toBe(true);
    await Promise.all([favoritesCall({ id: ids[99], favorite: true }), favoritesCall({ id: ids[95], favorite: true })]);
    expect(new Set(new TavernStorage(dir).listCardFavoriteIds())).toEqual(new Set([ids[94], ids[95], ids[99]]));
    expect(fs.readFileSync(configFile, 'utf8')).toBe(configBefore);
    await favoritesCall({ id: ids[95], favorite: false });

    const removed = await client.callTool({ name: 'story_app_delete_asset', arguments: { kind: 'card', id: ids[99] } });
    expect(removed.structuredContent?.cards).toHaveLength(99);
    expect((await favoritesCall()).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect(new TavernStorage(dir).listCardFavoriteIds()).toEqual([ids[94]]);
    const deletedAvatar = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: [ids[99]] } });
    expect(deletedAvatar.structuredContent?.avatars).toEqual([]);
  } finally {
    await client.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('replaces a character card in place while preserving chats, favorites, portrait fallback, and active card selection', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-card-replace-'));
  const client = new Client({ name: 'card-replace-test', version: '1' });
  const [host, transport] = InMemoryTransport.createLinkedPair();
  let server: (typeof import('../src/agy/mcp-server.js'))['server'] | undefined;
  try {
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    const storage = new TavernStorage(dir);
    const storyLog = new StoryLogStore(dir);
    const oldAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVdUAAAAASUVORK5CYII=';
    const newAvatar = 'data:image/png;base64,NEWPORTRAITDATAURL==';

    storage.saveCard({
      id: 'card-a',
      name: 'Alice v1',
      description: 'old description',
      personality: 'old',
      scenario: 'old scenario',
      firstMessage: 'Hello v1',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: ['v1'],
      avatarDataUrl: oldAvatar,
      importedAt: '2026-01-01T00:00:00.000Z',
    });
    storage.saveCard({
      id: 'card-b',
      name: 'Bob v1',
      description: 'bob old',
      personality: '',
      scenario: '',
      firstMessage: 'Hi Bob',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: [],
      avatarDataUrl: oldAvatar,
      importedAt: '2026-01-02T00:00:00.000Z',
    });
    storage.saveConfig({ activeCardId: 'card-a' });
    storage.setCardFavorite('card-a', true);
    storyLog.appendTurn(resolveStoryKey('card-a'), {
      turnId: 'turn-1',
      index: 1,
      timestamp: '2026-02-01T00:00:00.000Z',
      userMessage: 'hi',
      narrative: 'preserved narrative',
      statData: { affection: 77 },
    });
    const sessionBefore = storage.getSession('default');
    sessionBefore.writerLease = {
      conversationId: 'writer-old',
      agentType: 'story-writer',
      model: 'inherit',
      startedAt: Date.now(),
      turnsServed: 1,
      signature: 'sig',
      contentKey: 'key',
      lastFloorsHash: 'hash',
      lastTurnCount: 1,
      totalTokens: 100,
    };
    storage.saveSession(sessionBefore);

    ({ server } = await import('../src/agy/mcp-server.js'));
    await server.connect(host);
    await client.connect(transport);
    routeAppToolCalls(client);

    // 1) Replace active card with imageless JSON -> keeps id, importedAt, portrait, chats, favorites, and clears writerLease
    const replacedA = await client.callTool({
      name: 'story_app_import_card',
      arguments: {
        filename: 'alice-v2.json',
        jsonText: JSON.stringify({
          spec: 'chara_card_v2',
          spec_version: '2.0',
          data: {
            name: 'Alice v2',
            description: 'new description',
            scenario: 'new scenario',
            first_mes: 'Hello v2',
            tags: ['v2'],
          },
        }),
        replaceCardId: 'card-a',
        setActive: false,
      },
    });
    expect(replacedA.isError).not.toBe(true);

    const freshStorage = new TavernStorage(dir);
    const updatedA = freshStorage.getCard('card-a');
    expect(updatedA?.name).toBe('Alice v2');
    expect(updatedA?.description).toBe('new description');
    expect(updatedA?.importedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(updatedA?.avatarDataUrl).toBe(oldAvatar);
    expect(freshStorage.listCards()).toHaveLength(2);
    expect(freshStorage.listCardFavoriteIds()).toEqual(['card-a']);
    expect(storyLog.readTurns(resolveStoryKey('card-a'))).toHaveLength(1);
    expect(storyLog.readTurns(resolveStoryKey('card-a'))[0].narrative).toBe('preserved narrative');
    expect(freshStorage.getSession('default').writerLease).toBeUndefined();
    expect(freshStorage.getSession('default').statData).toEqual({ affection: 77 });

    // 2) Replace inactive card with PNG portrait -> updates portrait and keeps activeCardId on card-a
    const replacedB = await client.callTool({
      name: 'story_app_import_card',
      arguments: {
        filename: 'bob-v2.png',
        jsonText: JSON.stringify({
          spec: 'chara_card_v2',
          spec_version: '2.0',
          data: {
            name: 'Bob v2',
            description: 'bob new',
            first_mes: 'Hello Bob v2',
          },
        }),
        avatarDataUrl: newAvatar,
        replaceCardId: 'card-b',
        setActive: false,
      },
    });
    expect(replacedB.isError).not.toBe(true);
    expect(freshStorage.getConfig().activeCardId).toBe('card-a');
    const updatedB = freshStorage.getCard('card-b');
    expect(updatedB?.name).toBe('Bob v2');
    expect(updatedB?.avatarDataUrl).toBe(newAvatar);
    expect(updatedB?.importedAt).toBe('2026-01-02T00:00:00.000Z');

    // 3) Replacing a non-existent card fails cleanly without creating a new card
    const missingReplace = await client.callTool({
      name: 'story_app_import_card',
      arguments: {
        filename: 'ghost.json',
        jsonText: JSON.stringify({ name: 'Ghost', description: 'nope' }),
        replaceCardId: 'non-existent-id',
      },
    });
    expect(missingReplace.isError).toBe(true);
    expect(freshStorage.listCards()).toHaveLength(2);
  } finally {
    await client.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
