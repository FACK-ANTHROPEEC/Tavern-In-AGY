import { describe, expect, it } from 'vitest';
import { matchesFullscreenKey } from '../src/ui/PanelFullscreen';
import { BLOCKED_COMPANION_ACTIONS } from '../src/agy/companion-web';

describe('panel fullscreen', () => {
  const key = { code: 'KeyF', altKey: true, shiftKey: true } as KeyboardEvent;
  it('only responds to the selected shortcut', () => {
    expect(matchesFullscreenKey(key, 'Alt+Shift+F')).toBe(true);
    expect(matchesFullscreenKey(key, '')).toBe(false);
    expect(matchesFullscreenKey(key, 'Ctrl+Shift+F')).toBe(false);
    expect(matchesFullscreenKey({ code: 'F9' } as KeyboardEvent, 'F9')).toBe(true);
  });

  it('leaves text editing, composition, held keys and consumed events alone', () => {
    for (const patch of [{ isComposing: true }, { repeat: true }, { metaKey: true }, { defaultPrevented: true },
      { target: { isContentEditable: true } }, { target: { closest: () => true } }]) {
      expect(matchesFullscreenKey({ ...key, ...patch } as KeyboardEvent, 'Alt+Shift+F')).toBe(false);
    }
  });

  it('blocks remote desktop window changes from Companion Web', () => {
    expect(BLOCKED_COMPANION_ACTIONS.has('story_app_toggle_fullscreen')).toBe(true);
  });
});
