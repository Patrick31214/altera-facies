/**
 * Escape hand-off between toasts and overlays.
 *
 * Every Radix toast is a dismissable layer. A toast that appears while a sheet or modal is open
 * (the "Alterações salvas" after a nested save, for example) becomes the top layer, so Radix gives
 * it the Escape key and the overlay the user is working in no longer closes. When focus is inside
 * a dismissible overlay and not on the toast, the toast hands the key over instead: it marks the
 * event here, and the overlay that contains the focus closes itself.
 */
const handedOver = new WeakSet<Event>();

/** Attribute an overlay's content carries while Escape may close it. */
export const ESCAPE_CLOSES_ATTR = 'data-af-escape-closes';

/** Called by a toast on Escape: true when the key belongs to the overlay that has the focus. */
export function handOverEscape(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  const overlay = target.closest('[role="dialog"], [role="alertdialog"]');
  if (!overlay || !overlay.hasAttribute(ESCAPE_CLOSES_ATTR)) return false;
  handedOver.add(event);
  return true;
}

/** Called by an overlay on keydown: true when a toast handed this Escape over to it. */
export function wasEscapeHandedOver(event: KeyboardEvent): boolean {
  return event.key === 'Escape' && handedOver.has(event);
}
