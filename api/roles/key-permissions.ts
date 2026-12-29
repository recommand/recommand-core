import { NotAuthorizedError } from "@core/data/permissions";
import { hasStoredPrincipalPermission } from "@core/data/principal-permissions";

/** A request made with an API key only gives or takes the permissions the key holds itself. */
export const assertKeyHolds = async (apiKey: { id: string } | null, permissionIds: string[]) => {
  if (apiKey === null) {
    return;
  }

  for (const permissionId of new Set(permissionIds)) {
    if (!(await hasStoredPrincipalPermission("api_key", apiKey.id, permissionId))) {
      throw new NotAuthorizedError("API keys cannot give or take permissions they do not have");
    }
  }
};

/** The ids a change adds or takes away. */
export const symmetricDifference = (before: string[], after: string[]) => [
  ...before.filter((id) => !after.includes(id)),
  ...after.filter((id) => !before.includes(id)),
];
