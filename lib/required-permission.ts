/** The permission something needs, or several of which any one will do. */
export type RequiredPermission = string | readonly string[];

/** Whether a user who holds the permissions `hasPermission` answers for has one that is needed. */
export function meetsRequirement(
  required: RequiredPermission | undefined,
  hasPermission: (permissionId: string) => boolean
): boolean {
  if (required === undefined) {
    return true;
  }

  return typeof required === "string" ? hasPermission(required) : required.some(hasPermission);
}
