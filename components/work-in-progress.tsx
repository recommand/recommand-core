import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@core/components/ui/empty';
import { useTranslation } from '@core/hooks/use-translation';
import { cn } from '@core/lib/utils';
import { Construction } from 'lucide-react';

/**
 * Stands in for a view that is linked to already but still being built, such
 * as a page or a tab, so the link is not a dead end in the meantime.
 */
export function WorkInProgress({ description, className }: { description?: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <Empty className={cn('border', className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Construction />
        </EmptyMedia>
        <EmptyTitle>{t`Under construction`}</EmptyTitle>
        <EmptyDescription>{description ?? t`This view is not available yet. It is being built.`}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
