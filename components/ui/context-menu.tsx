import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu';
import { DropdownMenuContent } from '@core/components/ui/dropdown-menu';
import type * as React from 'react';

/**
 * A menu that opens at the pointer on right click or long press. Its popup is
 * `ContextMenuContent`; for its items, groups, labels, separators and
 * submenus use the `DropdownMenu*` parts, which it shares.
 */
function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

/** The area that opens the menu. Renders a `<div>` unless `render` is given. */
function ContextMenuTrigger({ ...props }: ContextMenuPrimitive.Trigger.Props) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
}

function ContextMenuContent({
  align = 'start',
  side = 'bottom',
  sideOffset = 0,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  return (
    <DropdownMenuContent
      data-slot="context-menu-content"
      align={align}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export { ContextMenu, ContextMenuContent, ContextMenuTrigger };
