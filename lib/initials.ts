/**
 * Up to two letters for an avatar, from the first two words of a name or email
 * address: "jane.doe@example.com" gives "JD", "Acme" gives "A".
 */
export function initials(value: string): string {
  const words = value
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2);
  return words.map((word) => word[0]).join("").toUpperCase() || "?";
}
