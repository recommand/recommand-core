/** Set on the login URL when a session ran out, so the login page can say why the user is there. */
export const SESSION_EXPIRED_REASON = "session-expired";

// Shared by the browser's tabs, so a tab still showing a user who signed out
// in another one knows the session did not simply run out.
const SIGNED_OUT_STORAGE_KEY = "recommand-signed-out";

// Long enough for the page to unload after leaving it. A page still there by
// then was kept, such as when the user chose to stay over unsaved changes.
const STAYED_AFTER_REDIRECT_MS = 1_000;

let check: Promise<void> | null = null;

/**
 * Records that the user signs out on purpose, before the sign-out request is
 * sent, or forgets it again once someone signs in or the sign-out failed.
 */
export const rememberSignOut = (signedOut: boolean) => {
  try {
    if (signedOut) {
      localStorage.setItem(SIGNED_OUT_STORAGE_KEY, "1");
    } else {
      localStorage.removeItem(SIGNED_OUT_STORAGE_KEY);
    }
  } catch {
    // Without storage, a sign-out in another tab looks like an expired session.
  }
};

const hasSignedOut = () => {
  try {
    return localStorage.getItem(SIGNED_OUT_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
};

/**
 * Where a page goes once its session ended. After an expiry the login page
 * says why and leads back to the page; after signing out, the next person to
 * sign in starts at the dashboard instead of at the previous user's page.
 */
export const sessionEndedLoginUrl = (currentPath: string, signedOut: boolean) => {
  if (signedOut) {
    return "/login";
  }

  const params = new URLSearchParams({ reason: SESSION_EXPIRED_REASON });
  if (currentPath !== "/") {
    params.set("returnTo", currentPath);
  }

  return `/login?${params}`;
};

/**
 * Sends a signed-in user to the login page, and back here afterwards, when a
 * request was refused because their session expired or was revoked.
 *
 * A 401 can also mean something else while the session is fine, such as a team
 * the user is no longer a member of, so the session itself is checked first.
 * Requests refused at the same time share that check, and the page is left at
 * most once, unless the user chose to stay on it. A full page load rather than a client-side navigation clears all
 * state of the old session, and lets the browser ask first about unsaved changes.
 * Returns that check, which settles once it is done, or nothing for no user.
 */
export function redirectIfSessionExpired(isSignedIn: () => boolean) {
  // Nobody signed in, such as on the login, sign-up or verification pages: a
  // 401 there is an answer to show, and pages that need a user already send
  // visitors to the login page.
  if (!isSignedIn()) {
    return;
  }

  check ??= (async () => {
    try {
      // Plain fetch: a 401 here must not start another check.
      const response = await fetch("/api/core/auth/me");
      if (response.status !== 401) {
        check = null;
        return;
      }
    } catch {
      check = null;
      return;
    }

    // The user signed out while the session was checked: signing out leads to
    // the login page itself.
    if (!isSignedIn()) {
      check = null;
      return;
    }

    // `check` stays set, so nothing else redirects while the page unloads. If
    // the page stays, a later refused request may try again.
    location.assign(
      sessionEndedLoginUrl(`${location.pathname}${location.search}${location.hash}`, hasSignedOut()),
    );
    setTimeout(() => {
      check = null;
    }, STAYED_AFTER_REDIRECT_MS);
  })();

  return check;
}
