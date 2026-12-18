import { describe, expect, it } from 'bun:test';
import {
  applyRememberedParams,
  MAX_REMEMBERED_SCOPES,
  paramsToRestore,
  readRememberedParams,
  rememberedParamsKey,
  writeRememberedParams,
} from '../lib/remembered-table-params';

class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
}

class FailingStorage extends MemoryStorage {
  override getItem(): string | null {
    throw new Error('unavailable');
  }
  override setItem(): void {
    throw new Error('quota exceeded');
  }
}

const IDS = ['status', 'companyId', 'view'];

describe('remembered table params', () => {
  it('restores what was remembered for the same table and team', () => {
    const storage = new MemoryStorage();
    writeRememberedParams(storage, 'documents', 'team_1', {
      status: ['failed'],
      companyId: ['c_1', 'c_2'],
    });

    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({
      status: ['failed'],
      companyId: ['c_1', 'c_2'],
    });
    expect(readRememberedParams(storage, 'documents', 'team_2', IDS)).toEqual({});
    expect(readRememberedParams(storage, 'companies', 'team_1', IDS)).toEqual({});
  });

  it("keeps each team's parameters apart", () => {
    const storage = new MemoryStorage();
    writeRememberedParams(storage, 'documents', 'team_1', { companyId: ['c_1'] });
    writeRememberedParams(storage, 'documents', 'team_2', { companyId: ['c_9'] });
    writeRememberedParams(storage, 'documents', 'team_1', { view: ['sent'] });

    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({ view: ['sent'] });
    expect(readRememberedParams(storage, 'documents', 'team_2', IDS)).toEqual({
      companyId: ['c_9'],
    });
  });

  it("forgets a team's parameters once its filters are cleared", () => {
    const storage = new MemoryStorage();
    writeRememberedParams(storage, 'documents', 'team_1', { status: ['failed'] });
    writeRememberedParams(storage, 'documents', 'team_2', { status: ['delivered'] });

    writeRememberedParams(storage, 'documents', 'team_1', {});
    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({});
    expect(readRememberedParams(storage, 'documents', 'team_2', IDS)).toEqual({
      status: ['delivered'],
    });

    writeRememberedParams(storage, 'documents', 'team_2', {});
    expect(storage.getItem(rememberedParamsKey('documents'))).toBeNull();
  });

  it('keeps only the most recently used teams', () => {
    const storage = new MemoryStorage();
    for (let i = 0; i <= MAX_REMEMBERED_SCOPES; i++) {
      writeRememberedParams(storage, 'documents', `team_${i}`, { status: [String(i)] });
    }
    // Using the oldest team again keeps it over the next oldest
    writeRememberedParams(storage, 'documents', 'team_1', { status: ['1'] });
    writeRememberedParams(storage, 'documents', 'team_new', { status: ['new'] });

    expect(readRememberedParams(storage, 'documents', 'team_0', IDS)).toEqual({});
    expect(readRememberedParams(storage, 'documents', 'team_2', IDS)).toEqual({});
    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({ status: ['1'] });
    expect(readRememberedParams(storage, 'documents', 'team_new', IDS)).toEqual({
      status: ['new'],
    });
    expect(JSON.parse(storage.getItem(rememberedParamsKey('documents')) ?? '[]')).toHaveLength(
      MAX_REMEMBERED_SCOPES,
    );
  });

  it('ignores malformed stored values', () => {
    const storage = new MemoryStorage();
    const key = rememberedParamsKey('documents');
    for (const raw of [
      'not json',
      'null',
      '{}',
      '{"team_1":{"status":["failed"]}}',
      '[["team_1"]]',
      '[["team_1",["failed"]]]',
    ]) {
      storage.setItem(key, raw);
      expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({});
    }

    storage.setItem(key, 'not json');
    writeRememberedParams(storage, 'documents', 'team_1', { status: ['failed'] });
    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({
      status: ['failed'],
    });
  });

  it('drops parameters the table no longer keeps and values that are not strings', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      rememberedParamsKey('documents'),
      JSON.stringify([
        [
          'team_1',
          {
            status: ['failed', 3, '', null, { from: '2026-01-01' }],
            companyId: 'c_1',
            removedFilter: ['x'],
            view: [],
          },
        ],
      ]),
    );

    expect(readRememberedParams(storage, 'documents', 'team_1', IDS)).toEqual({
      status: ['failed'],
    });
  });

  it('works without storage, or with storage that fails', () => {
    expect(readRememberedParams(null, 'documents', 'team_1', IDS)).toEqual({});
    expect(() =>
      writeRememberedParams(null, 'documents', 'team_1', { status: ['failed'] }),
    ).not.toThrow();

    const failing = new FailingStorage();
    expect(readRememberedParams(failing, 'documents', 'team_1', IDS)).toEqual({});
    expect(() =>
      writeRememberedParams(failing, 'documents', 'team_1', { status: ['failed'] }),
    ).not.toThrow();
  });

  it('restores only when the URL has none of the parameters', () => {
    const remembered = { status: ['failed'], view: ['sent'] };

    expect(paramsToRestore({}, remembered)).toEqual(remembered);
    expect(paramsToRestore({ status: ['delivered'] }, remembered)).toBeNull();
    expect(paramsToRestore({ view: ['received'] }, remembered)).toBeNull();
    expect(paramsToRestore({}, {})).toBeNull();
  });

  it('writes the parameters into a URL, leaving the others', () => {
    const restored = new URLSearchParams('status=delivered&document=d_1');
    applyRememberedParams(restored, IDS, { companyId: ['c_1', 'c_2'], view: ['sent'] });
    expect(restored.getAll('status')).toEqual([]);
    expect(restored.getAll('companyId')).toEqual(['c_1', 'c_2']);
    expect(restored.get('view')).toBe('sent');
    expect(restored.get('document')).toBe('d_1');
  });
});
