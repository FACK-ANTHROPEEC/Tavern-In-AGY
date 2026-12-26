import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StoryLogStore } from '../src/core/story-log.js';

describe('swipe cleanup for non-ASCII story keys', () => {
  const key = '灯塔图书馆';
  let dir: string;
  let file: string;
  let swipes: string;
  let log: StoryLogStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-swipes-'));
    log = new StoryLogStore(dir);
    file = path.join(dir, 'stories', key + '.jsonl');
    swipes = file + '.swipes';
  });

  afterEach(() => {
    // Avoid the same Windows rmSync failure during cleanup.
    const stories = path.join(dir, 'stories');
    for (const entry of fs.readdirSync(stories, { withFileTypes: true })) {
      const item = path.join(stories, entry.name);
      if (entry.isDirectory()) fs.rmdirSync(item);
      else fs.unlinkSync(item);
    }
    fs.rmdirSync(stories);
    fs.rmdirSync(dir);
  });

  describe.each([false, true])('existing swipe file: %s', (existing) => {
    beforeEach(() => {
      const turn = log.appendTurn(key, { userMessage: '开门', narrative: '门开了。' });
      if (existing) {
        log.swipeReply(key, turn.turnId, 'right');
        log.swipeReply(key, null, 'restore', turn.turnId);
      }
      expect(fs.existsSync(swipes)).toBe(existing);
    });

    it('rolls back the selected turn', () => {
      const [first] = log.readTurns(key);
      const second = log.appendTurn(key, { narrative: '灯亮了。' });
      log.rollbackToTurn(key, second.turnId, false);
      expect(fs.existsSync(swipes)).toBe(false);
      expect(log.readTurns(key)).toEqual([first]);
    });

    it('replaces the story', () => {
      const replacement = { ...log.readTurns(key)[0], narrative: '门锁着。' };
      log.replaceTurns(key, [replacement]);
      expect(fs.existsSync(swipes)).toBe(false);
      expect(log.readTurns(key)).toEqual([replacement]);
    });

    it('deletes the slot', () => {
      log.deleteSlot(key);
      expect(fs.existsSync(swipes)).toBe(false);
      expect(fs.existsSync(file)).toBe(false);
    });
  });

  it('propagates cleanup errors other than a missing file', () => {
    log.appendTurn(key, { narrative: '门开了。' });
    fs.mkdirSync(swipes);
    expect(() => log.deleteSlot(key)).toThrow();
    expect(fs.existsSync(file)).toBe(true);
  });
});
