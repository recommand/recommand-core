/** Set on the login URL when a session ran out, so the login page can say why the user is there. */
export const SESSION_EXPIRED_REASON = "session-expired";

let check: Promise<void> | null = null;

/**
 * Sends a signed-in user to the login page, and back here afterwards, when a
 * request was refused because their session expired or was revoked.
 *
 * A 401 can also mean something else while the session is fine, such as a team
 * the user is no longer a member of, so the session itself is checked first.
 * Requests refused at the same time share that check, and the page is left at
 * most once. A full page load rather than a client-side navigation clears all
 * state of the old session, and lets the browser ask first about unsaved changes.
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

    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    const params = new URLSearchParams({ reason: SESSION_EXPIRED_REASON });
    if (returnTo !== "/") {
      params.set("returnTo", returnTo);
    }
    // `check` stays set, so nothing else redirects while the page unloads.
    location.assign(`/login?${params}`);
  })();
}
