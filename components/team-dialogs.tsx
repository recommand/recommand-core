import type { Auth } from '@core/api/auth';
import type { Languages } from '@core/api/languages';
import { FormDialog } from '@core/components/form-dialog';
import { FormField } from '@core/components/form-section';
import { Input } from '@core/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@core/components/ui/select';
import { toast } from '@core/components/ui/sonner';
import type { Team } from '@core/data/teams';
import { useTranslation } from '@core/hooks/use-translation';
import { languageOptionLabel, sortByLanguageOptionLabel } from '@core/lib/languages';
import { useUserStore } from '@core/lib/user-store';
import { rc } from '@recommand/lib/client';
import { stringifyActionFailure } from '@recommand/lib/utils';
import { type ReactElement, useEffect, useState } from 'react';

const client = rc<Auth>('core');
const languagesClient = rc<Languages>('core');

type Language = { code: string; name: string };

/**
 * Creates a team and switches to it. Open it with a `trigger`, or with
 * `open` and `onOpenChange`.
 */
export function CreateTeamDialog({
  trigger,
  open,
  onOpenChange,
}: {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const fetchUser = useUserStore((state) => state.fetchUser);
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);
  const [name, setName] = useState('');

  const handleSubmit = async () => {
    const response = await client.auth.teams.$post({ json: { name: name.trim() } });
    const json = await response.json();
    if (!json.success) throw new Error(stringifyActionFailure(json.errors));
    const team = {
      ...json.data,
      createdAt: new Date(json.data.createdAt),
      updatedAt: new Date(json.data.updatedAt || json.data.createdAt),
    };
    // The whole user, not only the teams: the new team's permissions come with it.
    await fetchUser();
    setActiveTeam(team);
    toast.success(t`Team created successfully`);
  };

  return (
    <FormDialog
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      onClosed={() => setName('')}
      size="sm"
      title={t`Create team`}
      description={t`Add a new team to collaborate with others.`}
      submitLabel={t`Create team`}
      canSubmit={name.trim() !== ''}
      onSubmit={handleSubmit}
    >
      <FormField label={t`Team name`} htmlFor="create-team-name">
        <Input
          id="create-team-name"
          required
          autoFocus
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </FormField>
    </FormDialog>
  );
}

/**
 * Changes a team's name and notification language. The logo is managed on the
 * team settings page, where it is uploaded or removed right away.
 */
export function EditTeamDialog({
  team,
  open,
  onOpenChange,
  onSaved,
}: {
  team: Team | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { t, language } = useTranslation();
  const fetchTeams = useUserStore((state) => state.fetchTeams);
  const [name, setName] = useState(team?.name ?? '');
  const [teamLanguage, setTeamLanguage] = useState(team?.language ?? 'en');
  const [languages, setLanguages] = useState<Language[]>([]);

  useEffect(() => {
    if (!open) return;
    setName(team?.name ?? '');
    setTeamLanguage(team?.language ?? 'en');
  }, [open, team?.name, team?.language]);

  useEffect(() => {
    if (!open || languages.length > 0) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await languagesClient.languages.$get();
        const data = await response.json();
        if (!cancelled && data.success) setLanguages(data.languages);
      } catch {
        console.error('Failed to load languages');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, languages.length]);

  const changes: { name?: string; language?: string } = {};
  if (name.trim() && name.trim() !== team?.name) changes.name = name.trim();
  if (teamLanguage !== team?.language) changes.language = teamLanguage;

  const handleSubmit = async () => {
    if (!team || Object.keys(changes).length === 0) return;
    const response = await client.auth.teams[':teamId'].$put({
      param: { teamId: team.id },
      json: changes,
    });
    const json = await response.json();
    if (!json.success) throw new Error(t(stringifyActionFailure(json.errors)));
    await fetchTeams();
    onSaved?.();
    toast.success(t`Team updated successfully`);
  };

  const languageOptions = sortByLanguageOptionLabel(languages, language);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={t`Edit team`}
      description={t`These settings apply to everyone in this team.`}
      submitLabel={t`Save`}
      canSubmit={Boolean(team) && name.trim() !== '' && Object.keys(changes).length > 0}
      onSubmit={handleSubmit}
    >
      <FormField label={t`Team name`} htmlFor="edit-team-name">
        <Input
          id="edit-team-name"
          required
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </FormField>
      <FormField
        label={t`Notification language`}
        htmlFor="edit-team-language"
        help={t`The team's default language, used for emails to addresses configured on this team and for other content when no language is chosen. Emails addressed to a team member use their own language instead.`}
      >
        <Select value={teamLanguage} onValueChange={setTeamLanguage}>
          <SelectTrigger
            id="edit-team-language"
            className="w-full"
            aria-describedby="edit-team-language-help"
          >
            <SelectValue placeholder={t`Select a language`} />
          </SelectTrigger>
          <SelectContent>
            {languageOptions.length === 0 && team?.language && (
              <SelectItem value={team.language}>
                {languageOptionLabel(team.language, language)}
              </SelectItem>
            )}
            {languageOptions.map((option) => (
              <SelectItem key={option.code} value={option.code}>
                {languageOptionLabel(option.code, language, option.name)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
    </FormDialog>
  );
}
