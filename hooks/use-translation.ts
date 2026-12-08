import { useEffect } from "react";
import { useTranslationStore } from "@core/lib/translation-store";
import { useUser } from "@core/hooks/user";

const DEFAULT_LANGUAGE = "en";

/**
 * Reduce a language tag to a bare two-letter code, falling back to English.
 *
 * The stored user language is only validated as a short string server-side, and
 * navigator.language can be absent or empty, so anything reaching Intl.* must be
 * normalised first — Intl throws a RangeError on a structurally invalid tag.
 */
function normalizeLanguage(value: string | null | undefined): string {
  const base = value?.split("-")[0]?.toLowerCase() ?? "";
  return /^[a-z]{2}$/.test(base) ? base : DEFAULT_LANGUAGE;
}

const PREFERRED_LANGUAGE_KEY = "preferred-language";

/**
 * The language for someone who is not signed in: the one they picked, such as
 * on the login page, or else the browser's.
 */
function getBrowserLanguage(): string {
  try {
    const preferred = localStorage.getItem(PREFERRED_LANGUAGE_KEY);
    if (preferred) return normalizeLanguage(preferred);
  } catch {
    // Storage can be unavailable, such as in some private modes.
  }
  return normalizeLanguage(
    typeof navigator === "undefined" ? undefined : navigator.language
  );
}

/**
 * Remembers the language picked by someone who is not signed in. A signed-in
 * user's own language still wins.
 */
export function setPreferredLanguage(language: string) {
  const normalized = normalizeLanguage(language);
  try {
    localStorage.setItem(PREFERRED_LANGUAGE_KEY, normalized);
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
  return useTranslationStore.getState().loadTranslations(normalized);
}

export function useTranslation() {
  const user = useUser();
  const { t, language, isLoaded, loadTranslations } = useTranslationStore();

  const userLanguage = user?.language
    ? normalizeLanguage(user.language)
    : getBrowserLanguage();

  useEffect(() => {
    if (userLanguage !== language || !isLoaded) {
      loadTranslations(userLanguage);
    }
  }, [userLanguage, language, isLoaded, loadTranslations]);

  return { t, language: userLanguage, isLoaded };
}
