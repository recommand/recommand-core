import { PageTemplate } from "@core/components/page-template";
import { ButtonLink } from "@core/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@core/components/ui/empty";
import { useTranslation } from "@core/hooks/use-translation";
import { useActiveTeam, usePermissionChecker, useUser } from "@core/hooks/user";
import { useFirstPermittedPage } from "@core/lib/menu-store";
import { meetsRequirement, type RequiredPermission } from "@core/lib/required-permission";
import { LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router";

/** Shown in the work area instead of a page the user has no permission for. */
export function NoAccess() {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const { pathname } = useLocation();

  return (
    <PageTemplate breadcrumbs={[{ label: t`No access` }]}>
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LockKeyhole />
          </EmptyMedia>
          <EmptyTitle>{t`You don't have access to this page`}</EmptyTitle>
          <EmptyDescription>{t`Someone who manages ${activeTeam?.name ?? ""} can give you access.`}</EmptyDescription>
        </EmptyHeader>
        {pathname === "/" ? null : (
          <EmptyContent>
            <ButtonLink render={<Link to="/" />}>{t`Go to the home page`}</ButtonLink>
          </EmptyContent>
        )}
      </Empty>
    </PageTemplate>
  );
}

/**
 * A page that needs a permission: without it the page is not rendered, so it
 * requests nothing the server would refuse. Until the user is known the page
 * shows, in its own loading state.
 *
 * The server checks every request itself; this only decides what is shown.
 */
export function RequirePermission({
  children,
  fallback = <NoAccess />,
  permission,
}: {
  children: ReactNode;
  fallback?: ReactNode;
  permission: RequiredPermission;
}) {
  const user = useUser();
  const activeTeam = useActiveTeam();
  const hasPermission = usePermissionChecker();

  return !user || !activeTeam || meetsRequirement(permission, hasPermission) ? children : fallback;
}

/**
 * For the home page, where everyone lands, as the fallback of
 * `RequirePermission`: goes to the first page the user does have access to.
 */
export function GoToPermittedPage() {
  const page = useFirstPermittedPage();

  return page ? <Navigate replace to={page} /> : <NoAccess />;
}
