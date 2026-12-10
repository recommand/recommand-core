const INTERACTIVE_SELECTOR = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(', ');

/**
 * Whether an event comes from a control of its own, such as a button or a
 * link inside a clickable row, so the row should leave it alone.
 *
 * With `container`, the row or card that handles the event, only controls
 * inside it count, and anything outside it in the page does too: React passes
 * events from portals, such as a dialog opened from the row, up to the row.
 */
export function isInteractiveTarget(target: EventTarget | null, container?: Element | null) {
  if (!(target instanceof Element)) return false;
  if (container && !container.contains(target)) return true;
  const control = target.closest(INTERACTIVE_SELECTOR);
  if (!control || control === container) return false;
  return !container || container.contains(control);
}

/** Whether the focus is in a field that takes typing, where keys such as Escape belong to the field. */
export function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
  );
}

/** Whether a dialog is open, which then owns keys such as Escape. */
export function isDialogOpen() {
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}
