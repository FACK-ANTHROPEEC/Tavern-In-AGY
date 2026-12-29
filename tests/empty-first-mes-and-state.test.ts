import { describe, expect, it } from 'vitest';
import { resolveActiveGreetingIndex, resolveActiveOpeningGreeting } from '../src/core/analyzer-engine.js';
import { assembleSessionStart } from '../src/core/prompt-assembler.js';
import { createDefaultConfig, createDefaultState, type CharacterCard } from '../src/core/types.js';

function makeEmptyFirstMesCard(): CharacterCard {
  return {
    id: 'card-empty-first',
    name: 'TestCard',
    description: '',
    personality: '',
    scenario: '',
    firstMessage: '',
    alternateGreetings: [
      'Usage guide note',
      'Formal opening 1\n<update>_.set("mood", "calm")</update>',
      'Formal opening 2',
    ],
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    embeddedLorebook: {
      id: 'embedded-1',
      name: 'Embedded Book',
      entries: [
        {
          id: 'e1',
          keys: [],
          secondaryKeys: [],
          content: 'World rule: always-on constant lore.',
          comment: 'World Rule',
          enabled: true,
          constant: true,
          selective: false,
          insertionOrder: 100,
          position: 'before_char',
          depth: 4,
          role: 'system',
        },
        {
          id: 'e2',
          keys: [],
          secondaryKeys: [],
          content: 'Disabled constant lore.',
          comment: 'Disabled',
          enabled: false,
          constant: true,
          selective: false,
          insertionOrder: 100,
          position: 'before_char',
          depth: 4,
          role: 'system',
        },
      ],
    },
    importedAt: new Date().toISOString(),
  };
}

describe('empty first_mes greeting fallback and constant embedded lorebook', () => {
  it('auto-selects first non-empty alternate greeting when first_mes is blank and no index is saved', () => {
    const card = makeEmptyFirstMesCard();
    expect(resolveActiveGreetingIndex(card, undefined)).toBe(1);
    expect(resolveActiveOpeningGreeting(card, undefined)).toBe('Usage guide note');

    // Explicitly saved index 0 is still honored when the user intentionally switches back
    expect(resolveActiveGreetingIndex(card, 0)).toBe(0);
    expect(resolveActiveOpeningGreeting(card, 0)).toBe('');

    // Explicit alternate index is honored and clamped
    expect(resolveActiveGreetingIndex(card, 2)).toBe(2);
    expect(resolveActiveGreetingIndex(card, 99)).toBe(3);
  });

  it('keeps index 0 when firstMessage is non-empty or all greetings are empty', () => {
    const normal = { firstMessage: 'Hello!', alternateGreetings: ['Alt 1'] };
    expect(resolveActiveGreetingIndex(normal, undefined)).toBe(0);
    expect(resolveActiveOpeningGreeting(normal, undefined)).toBe('Hello!');

    const allEmpty = { firstMessage: '   ', alternateGreetings: ['', '  '] };
    expect(resolveActiveGreetingIndex(allEmpty, undefined)).toBe(0);
    expect(resolveActiveOpeningGreeting(allEmpty, undefined)).toBe('');
  });

  it('injects the auto-selected alternate greeting and constant embedded lorebook in SessionStart', () => {
    const card = makeEmptyFirstMesCard();
    const config = createDefaultConfig();
    config.activeCardId = card.id;
    const session = {
      conversationId: 'test',
      turnCount: 0,
      state: createDefaultState(),
      statData: {},
      variables: {},
      injectedLorebookTurns: {},
      lastPostHistoryTurn: 0,
      updatedAt: new Date().toISOString(),
    };

    const bundle = assembleSessionStart({
      config,
      card,
      preset: null,
      lorebooks: [],
      session,
      storyTurns: [],
      currentUserInput: 'hello',
    });

    expect(bundle.systemMessage).toContain('Usage guide note');
    expect(bundle.systemMessage).toContain('World rule: always-on constant lore.');
    expect(bundle.systemMessage).not.toContain('Disabled constant lore.');
  });
});
