import { Button, ButtonLink } from '@core/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@core/components/ui/empty';
import { useTranslation } from '@core/hooks/use-translation';
import { TriangleAlert } from 'lucide-react';
import { useEffect } from 'react';
import { useRouteError } from 'react-router';

/**
 * Shown by the router in place of a page that failed to render. Inside the
 * dashboard it takes the place of the page, so the menu stays available.
 */
export function RouteError() {
  const error = useRouteError();
  const { t } = useTranslation();

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex min-h-full flex-1 items-center justify-center p-gutter">
      <Empty className="max-w-lg border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TriangleAlert />
          </EmptyMedia>
          <EmptyTitle>{t`Something went wrong`}</EmptyTitle>
          <EmptyDescription>
            {t`This page could not be shown. Reload it to try again. If that does not help, go to the home page.`}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row flex-wrap justify-center">
          <Button onClick={() => window.location.reload()}>{t`Reload page`}</Button>
          {/* A full page load, so nothing of the failed page's state is kept. */}
          <ButtonLink variant="outline" href="/">
            {t`Go to the home page`}
          </ButtonLink>
        </EmptyContent>
      </Empty>
    </div>
  );
}
