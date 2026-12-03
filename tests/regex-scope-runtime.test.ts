import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { parseCharacterCardJson } from '../src/core/card-parser.js';
import { parsePresetJson } from '../src/core/preset-parser.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import type { RegexScript } from '../src/core/types.js';

function appendMarker(scope: string): RegexScript {
  return {
    scriptName: scope,
    findRegex: '$',
    replaceString: `[${scope}]`,
    disabled: false,
    placement: [1, 2],
    promptOnly: true,
  };
}

it('persists global rules and applies Global → Preset → Card in both prompt resume hooks', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-regex-scope-'));
  try {
    const writer = new TavernStorage(tempDir);
    expect(writer.getGlobalRegexScripts()).toEqual([]);
    writer.saveGlobalRegexScripts([appendMarker('global')]);

    const card = parseCharacterCardJson({ name: 'Test Card' });
    writer.saveCard({ ...card, regexScripts: [appendMarker('card')] });
    const preset = parsePresetJson({ name: 'Test Preset', prompts: [] });
    writer.savePreset({ ...preset, regexScripts: [appendMarker('preset')] });
    writer.saveConfig({
      enabled: true,
      activeCardId: card.id,
      activePresetId: preset.id,
      directorMode: false,
      statelessPerTurn: true,
    });
    new StoryLogStore(tempDir).appendTurn(card.id, { userMessage: 'resume user', narrative: 'resume story' });

    const reader = new TavernStorage(tempDir);
    const resumed = handleSessionStart({ conversationId: 'started' }, reader);
    const fallback = handlePreInvocation({ conversationId: 'fallback', lastUserInput: 'continue' }, reader);
    for (const result of [resumed, fallback]) {
      const prompt = (result.injectSteps ?? []).map((step) => step.systemMessage.systemMessage).join('\n');
      expect(prompt).toContain('resume user[global][preset][card]');
      expect(prompt).toContain('resume story[global][preset][card]');
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
