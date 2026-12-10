const PREFERRED_LANGUAGE_KEY = "preferred-language";

// The choice for as long as the page lives, for when storage is unavailable.
let chosenOnThisPage: string | null = null;

function asLanguageCode(value: string | null): string | null {
  return value && /^[a-z]{2}$/.test(value) ? value : null;
}

/**
 * The language someone picked while not signed in, such as on the login page,
 * as a two-letter code; null when they never picked one. It is kept in local
 * storage, so it survives a reload. Where storage is unavailable, such as in
 * some private modes, it lasts until the page is reloaded.
 */
export function getPreferredLanguage(): string | null {
  try {
    const stored = asLanguageCode(localStorage.getItem(PREFERRED_LANGUAGE_KEY));
    if (stored) return stored;
  } catch {
    // Fall through to the choice made on this page.
  }
  return chosenOnThisPage;
}

/** Remembers a two-letter language code as the visitor's choice. */
export function storePreferredLanguage(language: string) {
  chosenOnThisPage = asLanguageCode(language);
  try {
    localStorage.setItem(PREFERRED_LANGUAGE_KEY, language);
  } catch {
    // Kept in memory only.
  }
}

/**
 * Request headers that tell the server which language the visitor picked.
 *
 * Without a session the server takes the language from `Accept-Language`,
 * which the browser fills from its own settings. Requests made before signing
 * in (sign-up, password reset and the like) send the picked language in that
 * header instead, so the account is created in it and the emails and messages
 * that follow use it. Empty when nothing was picked: the browser's header
 * then applies as before.
 */
export function preferredLanguageHeaders(): Record<string, string> {
  const language = getPreferredLanguage();
  return language ? { "Accept-Language": language } : {};
}
