import { routes } from 'virtual:recommand-file-based-router';

type RouteNode = (typeof routes)[number];

function collectPublicPaths(routeTree: RouteNode[]): string[] {
  const publicPaths: string[] = [];
  for (const route of routeTree) {
    if (route.relativePath.startsWith('app/(public)/')) publicPaths.push(route.route);
    if (route.children.length > 0) publicPaths.push(...collectPublicPaths(route.children));
  }
  return publicPaths;
}

/** The paths of the pages under an app's `app/(public)/`, which need no signed-in user. */
export const publicPaths = collectPublicPaths(routes);

/** Whether a path belongs to a page that needs no signed-in user, such as the login page. */
export function isPublicPath(pathname: string) {
  return publicPaths.some((route) => pathname.startsWith(route));
}
