import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { buildSandboxedSrcDoc } from '../src/ui/sandbox-shim.js';
import { createWorldbookWriteQueue } from '../src/ui/worldbook-write-queue.js';
import { stableStringify } from '../src/ui/stable-json.js';
import { z as zod4 } from 'zod4';

describe('worldbook write diffing, coalescing, and server no-op guards', () => {
  it('skips tavern:worldbookReplace postMessage when updateWorldbookWith makes no actual change', async () => {
    const posted: Array<Record<string, unknown>> = [];
    const doc = buildSandboxedSrcDoc('<div></div>', {
      widgetId: 'wb-noop',
      charName: 'Alice',
      userName: 'User',
      statData: {},
      worldbooks: [
        {
          name: 'PlotBook',
          entries: [
            { uid: '1', name: 'A1_C1', comment: 'A1_C1', enabled: false, content: 'c1', keys: [] },
            { uid: '2', name: 'A1_C2', comment: 'A1_C2', enabled: true, content: 'c2', keys: [] },
          ],
        },
      ],
      worldbookNames: ['PlotBook'],
      charWorldbookName: 'PlotBook',
    });
    const shimJs = doc.slice(doc.indexOf('<script>') + '<script>'.length, doc.indexOf('</script>'));
    const parent = {
      postMessage(msg: Record<string, unknown>) {
        posted.push(msg);
      },
    };
    const frame = vm.createContext({
      parent,
      document: Object.assign(new EventTarget(), { readyState: 'complete', body: { children: [], offsetHeight: 0 }, querySelectorAll: () => [] }),
      addEventListener: () => {},
      console,
      setTimeout,
      clearTimeout,
      URL,
      Headers,
      Request,
      Response,
    });
    frame.window = frame;
    vm.runInContext(shimJs, frame);

    const TH = frame.TavernHelper as {
      updateWorldbookWith: (name: string, fn: (entries: Array<Record<string, unknown>>) => Array<Record<string, unknown>>) => Promise<unknown>;
    };

    // 20 no-op updates (setting already-false entry to false, or touching missing names) emit 0 messages
    for (let i = 0; i < 20; i += 1) {
      await TH.updateWorldbookWith('PlotBook', (entries) =>
        entries.map((entry) => (entry.name === 'A1_C1' ? { ...entry, enabled: false } : entry)),
      );
    }
    expect(posted.filter((m) => m.type === 'tavern:worldbookReplace')).toHaveLength(0);

    // Real mutation emits exactly once; repeating the same mutation emits 0 more times
    await TH.updateWorldbookWith('PlotBook', (entries) =>
      entries.map((entry) => (entry.name === 'A1_C2' ? { ...entry, enabled: false } : entry)),
    );
    await TH.updateWorldbookWith('PlotBook', (entries) =>
      entries.map((entry) => (entry.name === 'A1_C2' ? { ...entry, enabled: false } : entry)),
    );
    const replaces = posted.filter((m) => m.type === 'tavern:worldbookReplace');
    expect(replaces).toHaveLength(1);
    const entries = replaces[0].entries as Array<{ name: string; enabled: boolean }>;
    expect(entries.find((e) => e.name === 'A1_C2')?.enabled).toBe(false);
  });

  it('coalesces 86 rapid worldbook writes into 1 RPC and enforces single-flight serialization', async () => {
    let active = 0;
    let maxActive = 0;
    const persisted: Array<{ bookName: string; marker: number }> = [];
    let releaseFirst!: () => void;

    const queue = createWorldbookWriteQueue<{ marker: number }>(async (batch) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      persisted.push({ bookName: batch.bookName, marker: batch.entries[0].marker });
      if (persisted.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      active -= 1;
    }, 10);

    // Burst of 86 mutations in the same tick collapses into a single write carrying #86
    for (let i = 1; i <= 86; i += 1) {
      queue.enqueue({ bookName: 'BookA', entries: [{ marker: i }], allowEmpty: false, cardId: 'c1' });
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(persisted).toEqual([{ bookName: 'BookA', marker: 86 }]);
    expect(maxActive).toBe(1);

    // While #86 is still in flight, 10 more updates coalesce into a single follow-up (#96)
    for (let i = 87; i <= 96; i += 1) {
      queue.enqueue({ bookName: 'BookA', entries: [{ marker: i }], allowEmpty: false, cardId: 'c1' });
    }
    expect(persisted).toHaveLength(1);
    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));

    expect(persisted).toEqual([
      { bookName: 'BookA', marker: 86 },
      { bookName: 'BookA', marker: 96 },
    ]);
    expect(maxActive).toBe(1);
    queue.dispose();
  });

  it('ignores Go/host alphabetical key reordering vs Zod schema key order in runRegisteredSchemas and statSync', () => {
    expect(stableStringify({ z: 1, a: { c: 3, b: 2, u: undefined } })).toBe(
      stableStringify({ a: { b: 2, c: 3 }, z: 1 }),
    );

    const events = new EventTarget();
    const posted: Array<Record<string, unknown>> = [];
    // Simulate Go language_server returning alphabetically sorted keys
    const goSortedStat = {
      calendar: { day: 6, year: 2024 },
      game_mode: '1',
      world_info: { location: 'cell', time: '08:00' },
    };
    const parent = {
      __TAVERN_ZOD4__: zod4,
      postMessage(msg: Record<string, unknown>) {
        posted.push(msg);
      },
    };
    const doc = buildSandboxedSrcDoc('<div></div>', {
      helperRuntime: true,
      widgetId: 'key-order-test',
      charName: 'Alice',
      userName: 'User',
      statData: goSortedStat,
    });
    const shimJs = doc.slice(doc.indexOf('<script>') + '<script>'.length, doc.indexOf('</script>'));
    const frame = vm.createContext({
      parent,
      document: Object.assign(new EventTarget(), {
        readyState: 'complete',
        body: { children: [], offsetHeight: 0 },
        querySelectorAll: () => [],
      }),
      addEventListener: events.addEventListener.bind(events),
      console,
      setTimeout,
      clearTimeout,
      URL,
      Headers,
      Request,
      Response,
    });
    frame.window = frame;
    vm.runInContext(shimJs, frame);

    let updateEndedCount = 0;
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, () => {
      updateEndedCount += 1;
    });

    // Zod schema defines keys in non-alphabetical order (game_mode -> world_info -> calendar)
    const Schema = zod4.object({
      game_mode: zod4.enum(['1', '2']),
      world_info: zod4.object({
        time: zod4.string(),
        location: zod4.string(),
      }),
      calendar: zod4.object({
        year: zod4.number(),
        day: zod4.number(),
      }),
    });
    frame.registerMvuSchema(Schema);

    // Schema key order differs from Go-sorted input, but values are identical -> 0 writes, 0 events
    expect(posted.filter((m) => m.type === 'tavern:updateStat')).toHaveLength(0);
    expect(updateEndedCount).toBe(0);

    // Host echoes same data with Go-sorted keys via statSync -> still 0 writes, 0 events
    events.dispatchEvent(
      Object.assign(new Event('message'), {
        source: parent,
        data: { type: 'tavern:statSync', statData: goSortedStat },
      }),
    );
    expect(posted.filter((m) => m.type === 'tavern:updateStat')).toHaveLength(0);
    expect(updateEndedCount).toBe(0);

    // When a schema adds a genuinely missing prefault field, it emits once; Go-sorted echo is treated as local echo
    const SchemaWithDefault = Schema.extend({
      extra_flag: zod4.boolean().prefault(true),
    });
    frame.registerMvuSchema(SchemaWithDefault);
    expect(posted.filter((m) => m.type === 'tavern:updateStat')).toHaveLength(1);

    const goSortedEcho = {
      calendar: { day: 6, year: 2024 },
      extra_flag: true,
      game_mode: '1',
      world_info: { location: 'cell', time: '08:00' },
    };
    events.dispatchEvent(
      Object.assign(new Event('message'), {
        source: parent,
        data: { type: 'tavern:statSync', statData: goSortedEcho },
      }),
    );
    expect(posted.filter((m) => m.type === 'tavern:updateStat')).toHaveLength(1);
    expect(updateEndedCount).toBe(0);
  });

  describe('MCP server no-op disk write guards and receiptOnly mode', () => {
    let dataDir: string;
    let client: Client;
    let serverModule: typeof import('../src/agy/mcp-server.js');
    let cardId: string;

    beforeAll(async () => {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-wb-coalesce-'));
      vi.stubEnv('TAVERN_DATA_DIR', dataDir);
      vi.resetModules();
      serverModule = await import('../src/agy/mcp-server.js');
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await serverModule.server.connect(st);
      client = new Client({ name: 'test-wb-coalesce', version: '1.0.0' });
      routeAppToolCalls(client);
      await client.connect(ct);
      const imported = await client.callTool({
        name: 'story_app_import_card',
        arguments: {
          filename: 'chapter-card.json',
          setActive: true,
          jsonText: JSON.stringify({
            name: 'Chapter Card',
            first_mes: 'hello',
            character_book: {
              name: 'ChapterBook',
              entries: [
                { id: 1, comment: 'A1_C1', content: 'plot 1', enabled: true },
                { id: 2, comment: 'A1_C2', content: 'plot 2', enabled: false },
              ],
            },
          }),
        },
      });
      cardId = (imported.structuredContent as { config: { activeCardId: string } }).config.activeCardId;
    });

    afterAll(async () => {
      await client.close();
      await serverModule?.server.close();
      vi.unstubAllEnvs();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('skips rewriting the card file on identical worldbook writes and returns a slim receipt when receiptOnly is set', async () => {
      const cardPath = path.join(dataDir, 'cards', `${cardId}.json`);
      const nextEntries = [
        { uid: 1, name: 'A1_C1', comment: 'A1_C1', content: 'plot 1', enabled: false, keys: [] },
        { uid: 2, name: 'A1_C2', comment: 'A1_C2', content: 'plot 2', enabled: false, keys: [] },
      ];

      const first = await client.callTool({
        name: 'story_app_replace_worldbook',
        arguments: { bookName: 'ChapterBook', entries: nextEntries, cardId, receiptOnly: true },
      });
      expect(first.isError).not.toBe(true);
      const firstSc = first.structuredContent as Record<string, unknown>;
      expect(firstSc).toMatchObject({
        saved: true,
        changed: true,
        bookName: 'ChapterBook',
        embeddedCardId: cardId,
        entryCount: 2,
      });
      expect(firstSc).not.toHaveProperty('config');
      expect(firstSc).not.toHaveProperty('storyTurns');

      // Backdate mtime to detect any redundant write cleanly across coarse filesystems
      const past = new Date(Date.now() - 60_000);
      fs.utimesSync(cardPath, past, past);
      const mtimeBefore = fs.statSync(cardPath).mtimeMs;

      const second = await client.callTool({
        name: 'story_app_replace_worldbook',
        arguments: { bookName: 'ChapterBook', entries: nextEntries, cardId, receiptOnly: true },
      });
      expect(second.isError).not.toBe(true);
      expect(second.structuredContent).toMatchObject({
        saved: true,
        changed: false,
        bookName: 'ChapterBook',
        embeddedCardId: cardId,
        entryCount: 2,
      });
      expect(fs.statSync(cardPath).mtimeMs).toBe(mtimeBefore);

      // Stale cardId guard
      const stale = await client.callTool({
        name: 'story_app_replace_worldbook',
        arguments: { bookName: 'ChapterBook', entries: nextEntries, cardId: 'other-card', receiptOnly: true },
      });
      expect(stale.isError).toBe(true);
    });

    it('skips rewriting sessions/default.json when story_app_set_stat_data receives identical statData', async () => {
      const stat = { game_mode: '2', hp: 100 };
      const first = await client.callTool({
        name: 'story_app_set_stat_data',
        arguments: { statData: stat, receiptOnly: true },
      });
      expect(first.isError).not.toBe(true);
      expect(first.structuredContent).toEqual({ statData: stat });

      const sessPath = path.join(dataDir, 'sessions', 'default.json');
      const past = new Date(Date.now() - 60_000);
      fs.utimesSync(sessPath, past, past);
      const mtimeBefore = fs.statSync(sessPath).mtimeMs;

      const second = await client.callTool({
        name: 'story_app_set_stat_data',
        arguments: { statData: { game_mode: '2', hp: 100 }, receiptOnly: true },
      });
      expect(second.isError).not.toBe(true);
      expect(second.structuredContent).toEqual({ statData: stat });
      expect(fs.statSync(sessPath).mtimeMs).toBe(mtimeBefore);
    });
  });
});
