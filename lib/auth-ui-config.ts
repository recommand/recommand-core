/**
 * Lets an app give the sign-in pages a panel next to the form, under the
 * `auth.aside` UI config. Without it the form is shown on its own.
 */
export const AUTH_ASIDE_UI_CONFIG = 'auth.aside';

export type AuthAsideUIConfig = {
  /** An image that fills the panel, such as brand artwork. */
  imageSrc?: string;
  /** Links at the foot of the panel, such as the docs and the privacy policy. */
  links?: { label: string; href: string; external?: boolean }[];
};
