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

// Computed on first use: page modules import this file while the route
// module that imports them is still being evaluated.
let publicPaths: string[] | null = null;

/** Whether a path belongs to a page that needs no signed-in user, such as the login page. */
export function isPublicPath(pathname: string) {
  publicPaths ??= collectPublicPaths(routes);
  return publicPaths.some((route) => pathname.startsWith(route));
}
