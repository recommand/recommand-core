import { upsertFirstPartyClient } from "@core/data/oauth-clients";

/** The Recommand CLI's `client_id`, the same on every deployment. */
export const CLI_CLIENT_ID = "recommand_cli";

/**
 * Registers the Recommand CLI as a first-party public client, so it logs in
 * through the browser on any deployment without registering first. It receives
 * the code on a loopback address, on whichever port it picked (RFC 8252,
 * section 7.3), and keeps the user logged in with refresh tokens. Without
 * `allowedPermissions`, it can be granted the team permissions any app can,
 * and never a global one.
 *
 * @see https://www.rfc-editor.org/rfc/rfc8252#section-7.3
 */
export const ensureCliOAuthClient = () =>
  upsertFirstPartyClient({
    allowedPermissions: null,
    grantTypes: ["authorization_code", "refresh_token"],
    id: CLI_CLIENT_ID,
    name: "Recommand CLI",
    redirectUris: ["http://127.0.0.1/callback", "http://[::1]/callback"],
  });
