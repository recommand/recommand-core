/** The name of the keys issued for a team's signed assertion. With their type, it is how one is recognized. */
export const CLIENT_ASSERTION_KEY_NAME = "OAuth2 JWT Bearer Token With Assertion";

/**
 * Whether a key was issued for a team's signed assertion. The team picks which of its members such a key
 * acts for, and anyone can be made a member. So it reaches only the team it was issued for, never what its
 * user has beyond that: admin access, global permissions, other teams, or a new key that would have those.
 */
export const isClientAssertionKey = ({ name, type }: { name: string; type: "basic" | "jwt" }) =>
  type === "jwt" && name === CLIENT_ASSERTION_KEY_NAME;
