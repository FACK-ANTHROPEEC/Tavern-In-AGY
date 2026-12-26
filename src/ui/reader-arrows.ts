/** Only handle intentional key presses in the reader or its empty composer. */
export function readerArrowAction(
  event: KeyboardEvent,
  composer: HTMLTextAreaElement | null,
): -1 | 1 | undefined {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (!event.isTrusted || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !composer || composer.value) return;

  const doc = composer.ownerDocument;
  const target = event.target;
  if (target !== doc.body && target !== composer &&
      !(target instanceof HTMLButtonElement && target.matches('.greeting-swipe-bar button, #send_but'))) return;
  if (doc.querySelector('dialog[open], [aria-modal="true"]') || doc.getSelection()?.isCollapsed === false) return;

  return event.key === 'ArrowLeft' ? -1 : 1;
}
