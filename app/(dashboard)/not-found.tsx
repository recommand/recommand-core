import { PageTemplate } from '@core/components/page-template';
import { ButtonLink } from '@core/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@core/components/ui/empty';
import { useTranslation } from '@core/hooks/use-translation';
import { FileQuestion } from 'lucide-react';
import { Link } from 'react-router';

/** Shown in the work area for a path that matches no page. */
export default function NotFound() {
  const { t } = useTranslation();
  return (
    <PageTemplate breadcrumbs={[{ label: t`Page not found` }]}>
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileQuestion />
          </EmptyMedia>
          <EmptyTitle>{t`This page does not exist`}</EmptyTitle>
          <EmptyDescription>
            {t`The link may be wrong, or the page has moved. Check the address or use the menu.`}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <ButtonLink render={<Link to="/" />}>{t`Go to the home page`}</ButtonLink>
        </EmptyContent>
      </Empty>
    </PageTemplate>
  );
}
