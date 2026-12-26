import { describe, expect, it } from 'vitest';
import { readerArrowAction } from '../src/ui/reader-arrows';

describe('reader arrows', () => {
  const doc = { body: {}, querySelector: () => null, getSelection: () => null };
  const composer = { value: '', ownerDocument: doc } as unknown as HTMLTextAreaElement;
  const press = (props: Partial<KeyboardEvent> = {}) => readerArrowAction({
    target: composer, key: 'ArrowRight', isTrusted: true, ...props,
  } as KeyboardEvent, composer);

  it('accepts one plain arrow in the reader or its empty composer', () => {
    expect(press()).toBe(1);
    expect(press({ key: 'ArrowLeft', target: composer.ownerDocument.body })).toBe(-1);
  });

  it('ignores drafts, IME, modified, synthetic, held and already handled keys', () => {
    for (const props of [
      { key: 'Enter' }, { isTrusted: false }, { repeat: true }, { isComposing: true }, { keyCode: 229 },
      { altKey: true }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { defaultPrevented: true },
    ]) expect(press(props)).toBeUndefined();
    composer.value = 'draft';
    expect(press()).toBeUndefined();
    composer.value = '';
  });
});
