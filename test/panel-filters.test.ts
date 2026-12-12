import { describe, expect, test } from 'bun:test';
import type { PanelListState, ShownUnder } from '../lib/panel-filters';
import { panelAfterListChange } from '../lib/panel-filters';

/** Runs the list through its states in order, and says when the panel closed. */
const closesAt = (states: PanelListState[]) =>
  states.reduce<{ closedAt: number[]; shownUnder: ShownUnder | null }>(
    ({ closedAt, shownUnder }, state, index) => {
      const next = panelAfterListChange(shownUnder, state);

      return { closedAt: next.close ? [...closedAt, index] : closedAt, shownUnder: next.shownUnder };
    },
    { closedAt: [], shownUnder: null },
  ).closedAt;

describe('panelAfterListChange', () => {
  test('keeps an item opened from a link open when it is not on the page loaded', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_9', visibility: 'loading' },
        { filters: 'all', openId: 'doc_9', visibility: 'hidden' },
      ]),
    ).toEqual([]);
  });

  test('keeps an item open when going to a page without it', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_1', visibility: 'shown' },
        { filters: 'all', openId: 'doc_1', visibility: 'hidden' },
      ]),
    ).toEqual([]);
  });

  test('closes once when a change of the filters leaves the item out', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_1', visibility: 'shown' },
        { filters: 'failed', openId: 'doc_1', visibility: 'hidden' },
        { filters: 'failed', openId: 'doc_1', visibility: 'hidden' },
      ]),
    ).toEqual([1]);
  });

  test('closes an item opened from a link once the filters change without it', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_9', visibility: 'hidden' },
        { filters: 'failed', openId: 'doc_9', visibility: 'loading' },
        { filters: 'failed', openId: 'doc_9', visibility: 'hidden' },
      ]),
    ).toEqual([2]);
  });

  test('keeps the item open when the new filters still show it', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_1', visibility: 'shown' },
        { filters: 'sent', openId: 'doc_1', visibility: 'shown' },
        { filters: 'sent', openId: 'doc_1', visibility: 'hidden' },
      ]),
    ).toEqual([]);
  });

  test('starts afresh for an item opened again', () => {
    expect(
      closesAt([
        { filters: 'all', openId: 'doc_1', visibility: 'shown' },
        { filters: 'all', openId: null, visibility: 'shown' },
        { filters: 'failed', openId: 'doc_1', visibility: 'hidden' },
      ]),
    ).toEqual([]);
  });
});
