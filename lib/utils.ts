import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge only knows Tailwind's own type scale. Without these entries
 * it reads the theme contract's type roles (THEMING.md) as text colours and
 * drops the real colour class next to them.
 */
const twMerge = extendTailwindMerge({
  extend: {
    // The theme's named spacing tokens (--spacing-*). Without them a class such
    // as `w-drawer` is not seen as a width, so it is kept next to a width the
    // caller passes and whichever comes later in the stylesheet wins.
    theme: {
      spacing: [
        'card',
        'card-gap',
        'control',
        'control-lg',
        'control-sm',
        'drawer',
        'drawer-head',
        'gutter',
        'sidebar',
        'table-head',
        'table-row',
        'table-row-compact',
        'tabs',
        'topbar',
      ],
    },
    classGroups: {
      'font-size': [{ text: ['button-sm', 'micro', 'table-head', 'page-title', 'kpi'] }],
      'font-weight': [{ font: ['button', 'title'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
