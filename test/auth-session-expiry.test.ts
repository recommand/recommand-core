import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import {
  redirectIfSessionExpired,
  rememberSignOut,
  sessionEndedLoginUrl,
} from '../lib/auth-session-expiry';

describe('sessionEndedLoginUrl', () => {
  test('says the session expired and leads back to the page', () => {
    expect(sessionEndedLoginUrl('/documents?document=doc_1#xml', false)).toBe(
      '/login?reason=session-expired&returnTo=%2Fdocuments%3Fdocument%3Ddoc_1%23xml',
    );
  });

  test('leaves out the way back from the dashboard', () => {
    expect(sessionEndedLoginUrl('/', false)).toBe('/login?reason=session-expired');
  });

  test('starts the next person at the dashboard after signing out', () => {
    expect(sessionEndedLoginUrl('/documents?document=doc_1', true)).toBe('/login');
  });
});

describe('redirectIfSessionExpired', () => {
  const originals = {
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    location: globalThis.location,
  };
  let assigned: string[] = [];
  let stored = new Map<string, string>();

  beforeEach(() => {
    jest.useFakeTimers();
    assigned = [];
    stored = new Map();
    globalThis.fetch = Object.assign(async () => new Response(null, { status: 401 }), {
      preconnect: originals.fetch.preconnect,
    });
    globalThis.localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => {
        stored.delete(key);
      },
      setItem: (key: string, value: string) => {
        stored.set(key, value);
      },
    } as Storage;
    globalThis.location = {
      assign: (url: string) => {
        assigned.push(url);
      },
      hash: '',
      pathname: '/documents',
      search: '?document=doc_1',
    } as unknown as Location;
  });

  afterEach(() => {
    // Lets a check that left the page settle, so the next test starts afresh.
    jest.runAllTimers();
    jest.useRealTimers();
    globalThis.fetch = originals.fetch;
    globalThis.localStorage = originals.localStorage;
    globalThis.location = originals.location;
  });

  test('stays when the user signed out while the session was checked', async () => {
    let signedIn = true;
    const done = redirectIfSessionExpired(() => signedIn);
    signedIn = false;
    await done;

    expect(assigned).toEqual([]);
  });

  test('sends a user who signed out in another tab to the login page without the way back', async () => {
    rememberSignOut(true);
    await redirectIfSessionExpired(() => true);

    expect(assigned).toEqual(['/login']);
  });

  test('redirects once for requests refused at the same time', async () => {
    await Promise.all([redirectIfSessionExpired(() => true), redirectIfSessionExpired(() => true)]);

    expect(assigned).toEqual(['/login?reason=session-expired&returnTo=%2Fdocuments%3Fdocument%3Ddoc_1']);
  });

  test('redirects again when the user stayed on the page', async () => {
    await redirectIfSessionExpired(() => true);
    jest.advanceTimersByTime(1_000);
    await redirectIfSessionExpired(() => true);

    expect(assigned).toEqual([
      '/login?reason=session-expired&returnTo=%2Fdocuments%3Fdocument%3Ddoc_1',
      '/login?reason=session-expired&returnTo=%2Fdocuments%3Fdocument%3Ddoc_1',
    ]);
  });
});
