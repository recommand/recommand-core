/** The open item of a list's side panel, and the filters under which the list last had it, or under which it was opened. */
export interface ShownUnder {
  filters: string | undefined;
  id: string;
}

export interface PanelListState {
  filters: string | undefined;
  openId: string | null;
  /** Whether the list for `filters` has the open item, or `loading` while it loads. */
  visibility: 'hidden' | 'loading' | 'shown';
}

/**
 * Whether a change of the list's search or filters left the open item out,
 * so its panel should close, and what to remember for the next change. An
 * item only missing from the page shown, such as one opened from a link or
 * left behind by going to another page, stays open: closing it is up to the
 * user. A panel that cannot close yet, such as one with unsaved changes, keeps
 * the state it had, so it closes once it can.
 */
export const panelAfterListChange = (
  shownUnder: ShownUnder | null,
  { filters, openId, visibility }: PanelListState,
): { close: boolean; shownUnder: ShownUnder | null } => {
  if (openId === null) {
    return { close: false, shownUnder: null };
  }

  if (visibility === 'loading') {
    return { close: false, shownUnder };
  }

  if (shownUnder?.id !== openId || visibility === 'shown') {
    return { close: false, shownUnder: { filters, id: openId } };
  }

  if (filters === shownUnder.filters) {
    return { close: false, shownUnder };
  }

  // Remembered as handled, so the panel is closed once while the URL catches up.
  return { close: true, shownUnder: { filters, id: openId } };
};
