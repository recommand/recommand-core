import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { Hono } from 'hono';

process.env.JWT_SECRET = 'test-only-session-signing-key-not-for-deployment';

type StoredUser = { id: string; isAdmin: boolean; emailVerified: boolean; language: string; passwordHash: string };

const passwordHash = await bcrypt.hash('correct-password', 10);
// The one user the database holds, whatever email address is asked for
let existing: StoredUser | null;
const db = {
  select: () => ({
    from: () => ({
      where: async () => (existing ? [{ ...existing, email: 'taken@example.com', password: existing.passwordHash }] : []),
    }),
  }),
  insert: () => ({
    values: () => ({
      // The unique email constraint: a taken address inserts nothing
      onConflictDoNothing: () => ({
        returning: async () => (existing ? [] : [{ id: 'user_new', isAdmin: false }]),
      }),
    }),
  }),
  update: () => ({ set: () => ({ where: async () => {} }) }),
};
let sendEmail = mock(async (_: { to: string; subject: string }) => ({ success: true, messageId: 'msg' }));
mock.module('@recommand/db', () => ({ db }));
mock.module('@core/lib/email', () => ({ sendEmail: (options: { to: string; subject: string }) => sendEmail(options) }));
mock.module('@core/emails', () => ({
  getEmailTemplate: async (name: string) => ({ subject: () => name, render: () => name }),
}));
mock.module('@core/lib/audit', () => ({ audit: async () => {}, hashAuditIdentifier: () => '' }));
mock.module('@core/lib/translation-middleware', () => ({
  withTranslation: () => async (c: any, next: () => Promise<void>) => {
    c.set('t', (parts: TemplateStringsArray) => parts.join(''));
    await next();
  },
}));
mock.module('@core/lib/translations-server', () => ({
  createServerT: async () => (parts: TemplateStringsArray) => parts.join(''),
  resolveSupportedLanguage: async () => 'en',
  toSupportedLanguage: async () => 'en',
}));
const { default: auth } = await import('../api/auth');
const app = new Hono().route('/', auth);

function post(path: string, body: Record<string, string>) {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}
function verifiedUser(): StoredUser {
  return { id: 'user_taken', isAdmin: false, emailVerified: true, language: 'en', passwordHash };
}

beforeEach(() => {
  existing = null;
  sendEmail = mock(async () => ({ success: true, messageId: 'msg' }));
});

describe('signup', () => {
  test('a taken email address answers like a free one', async () => {
    const free = await answer(await post('/auth/signup', { email: 'new@example.com', password: 'a-new-password' }));
    existing = verifiedUser();
    const taken = await answer(await post('/auth/signup', { email: 'taken@example.com', password: 'a-new-password' }));

    expect(free.status).toBe(200);
    expect(taken).toEqual(free);
  });

  test('the owner of a taken email address is told by email, and no confirmation is sent', async () => {
    existing = { ...verifiedUser(), emailVerified: false };
    await post('/auth/signup', { email: 'Taken@Example.com', password: 'a-new-password' });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: 'taken@example.com', subject: 'account-exists' });
  });

  test('a free email address gets a confirmation email', async () => {
    await post('/auth/signup', { email: 'new@example.com', password: 'a-new-password' });

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ subject: 'signup-confirmation' });
  });
});

describe('login', () => {
  test('an unknown email address answers like a wrong password', async () => {
    const unknown = await answer(await post('/auth/login', { email: 'nobody@example.com', password: 'whatever' }));
    existing = verifiedUser();
    const wrongPassword = await answer(await post('/auth/login', { email: 'taken@example.com', password: 'whatever' }));

    expect(unknown.status).toBe(401);
    expect(unknown).toEqual(wrongPassword);
  });

  test('an unknown email address still checks a password hash', async () => {
    const compare = spyOn(bcrypt, 'compare');
    try {
      await post('/auth/login', { email: 'nobody@example.com', password: 'whatever' });
      expect(compare).toHaveBeenCalledTimes(1);
    } finally {
      compare.mockRestore();
    }
  });
});

describe('resend confirmation', () => {
  test('a verified account answers like an unknown one', async () => {
    const unknown = await answer(await post('/auth/resend-confirmation', { email: 'nobody@example.com' }));
    existing = verifiedUser();
    const verified = await answer(await post('/auth/resend-confirmation', { email: 'taken@example.com' }));
    existing = { ...verifiedUser(), emailVerified: false };
    const unverified = await answer(await post('/auth/resend-confirmation', { email: 'taken@example.com' }));

    expect(unknown.status).toBe(200);
    expect(verified).toEqual(unknown);
    expect(unverified).toEqual(unknown);
  });
});

describe('the response does not wait on the mail service', () => {
  for (const [path, emailVerified] of [
    ['/auth/resend-confirmation', false],
    ['/auth/request-password-reset', true],
  ] as const) {
    test(path, async () => {
      existing = { ...verifiedUser(), emailVerified };
      sendEmail = mock(() => new Promise<never>(() => {}));
      const response = await post(path, { email: 'taken@example.com' });

      expect(response.status).toBe(200);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    }, 2_000);
  }
});
