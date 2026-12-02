import { describe, expect, it } from 'vitest';
import { buildChatRows, type ChatRowSourceTurn } from '../src/ui/chat-rows.js';

const emptyMap = () => new Map<string, Record<string, unknown> | null>();

function baseInput(turns: ChatRowSourceTurn[], extra: Partial<Parameters<typeof buildChatRows>[0]> = {}) {
  return {
    characterName: 'Alice',
    userName: 'Master',
    activeGreetingIndex: 0,
    greetings: ['opening'],
    turns,
    statData: { hp: 1 },
    savedSnapshots: emptyMap(),
    recentSnapshots: emptyMap(),
    ...extra,
  };
}

describe('buildChatRows floor alignment', () => {
  it('keeps rows and targets index-for-index when every turn has a user message', () => {
    const { rows, targets, lastTurnIndex } = buildChatRows(baseInput([
      { turnId: 't1', index: 1, userMessage: 'ask one', narrative: 'reply one' },
      { turnId: 't2', index: 2, userMessage: 'ask two', narrative: 'reply two' },
    ], { opening: 'opening' }));

    expect(rows.map((row) => row.mes)).toEqual(['opening', 'ask one', 'reply one', 'ask two', 'reply two']);
    expect(rows).toHaveLength(targets.length);
    expect(targets).toEqual([
      { kind: 'greeting', greetingIndex: 0 },
      { kind: 'user', turnId: 't1', index: 1 },
      { kind: 'assistant', turnId: 't1', index: 1 },
      { kind: 'user', turnId: 't2', index: 2 },
      { kind: 'assistant', turnId: 't2', index: 2 },
    ]);
    expect(lastTurnIndex).toBe(2);
  });

  it('shifts ids correctly when a turn has no user message', () => {
    const { rows, targets } = buildChatRows(baseInput([
      { turnId: 't1', index: 1, userMessage: 'ask one', narrative: 'reply one' },
      { turnId: 't2', index: 2, narrative: 'script-authored floor' },
      { turnId: 't3', index: 3, userMessage: 'ask three', narrative: 'reply three' },
    ], { opening: 'opening' }));

    expect(rows.map((row) => row.mes)).toEqual([
      'opening', 'ask one', 'reply one', 'script-authored floor', 'ask three', 'reply three',
    ]);
    expect(rows).toHaveLength(targets.length);
    // The floor a card would address as #3 is the script-authored one, not t3's user message.
    expect(targets[3]).toEqual({ kind: 'assistant', turnId: 't2', index: 2 });
    expect(targets[4]).toEqual({ kind: 'user', turnId: 't3', index: 3 });
  });

  it('omits the greeting row for cards without a first message but keeps alignment', () => {
    const { rows, targets, lastTurnIndex } = buildChatRows(baseInput([
      { turnId: 't1', index: 1, userMessage: 'ask', narrative: 'reply' },
    ], { opening: undefined, greetings: [''] }));

    expect(rows.map((row) => row.mes)).toEqual(['ask', 'reply']);
    expect(targets).toEqual([
      { kind: 'user', turnId: 't1', index: 1 },
      { kind: 'assistant', turnId: 't1', index: 1 },
    ]);
    expect(lastTurnIndex).toBe(1);
  });

  it('is empty-safe and reports no last turn when the slot has no floors', () => {
    const { rows, targets, lastTurnIndex } = buildChatRows(baseInput([], { opening: undefined, greetings: [''] }));
    expect(rows).toEqual([]);
    expect(targets).toEqual([]);
    expect(lastTurnIndex).toBeNull();
  });

  it('resolves per-floor variables from the newest stat or the cached snapshot', () => {
    const saved = new Map<string, Record<string, unknown> | null>([['t1', { hp: 7 }]]);
    const recent = new Map<string, Record<string, unknown> | null>([['t2', { hp: 8 }]]);
    const { rows } = buildChatRows(baseInput([
      { turnId: 't1', index: 1, userMessage: 'ask one', narrative: 'reply one' },
      { turnId: 't2', index: 2, userMessage: 'ask two', narrative: 'reply two' },
      { turnId: 't3', index: 3, userMessage: 'ask three', narrative: 'reply three' },
    ], { opening: 'opening', statData: { hp: 9 }, savedSnapshots: saved, recentSnapshots: recent }));

    const statOf = (id: number) => (rows[id] as { variables: Array<{ stat_data?: unknown }> }).variables[0].stat_data;
    expect(statOf(2)).toEqual({ hp: 7 });   // saved snapshot
    expect(statOf(4)).toEqual({ hp: 8 });   // recent snapshot
    expect(statOf(6)).toEqual({ hp: 9 });   // newest floor reads live statData
  });
});
