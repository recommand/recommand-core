import { useState, type FormEvent } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { toast } from "@core/components/ui/sonner";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { useActiveTeam } from "@core/hooks/user";
import { useTranslation } from "@core/hooks/use-translation";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { Auth } from "@core/api/auth";

const client = rc<Auth>("core");

/** Names the team that signing up created, which starts out with a placeholder name. */
export default function TeamNameOnboarding({ onComplete }: { onComplete: () => Promise<void> }) {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const fetchUser = useUserStore((x) => x.fetchUser);
  const setActiveTeam = useUserStore((x) => x.setActiveTeam);
  const [name, setName] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!activeTeam || !trimmed) {
      return;
    }
    setIsSaving(true);
    try {
      const response = await client.auth.teams[":teamId"].$put({
        param: { teamId: activeTeam.id },
        json: { name: trimmed },
      });
      const json = await response.json();
      if (!json.success) {
        toast.error(stringifyActionFailure(json.errors));
        return;
      }
      // The new name shows wherever the team does, such as a playground made from it.
      setActiveTeam({ ...activeTeam, name: trimmed });
      await fetchUser();
      await onComplete();
    } catch {
      toast.error(t`Failed to save the team name`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col items-start gap-6">
      <div className="flex w-full flex-col gap-2">
        <Label htmlFor="team-name">{t`Team name`}</Label>
        <Input
          id="team-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
          autoComplete="organization"
          maxLength={100}
          aria-describedby="team-name-hint"
        />
        <p id="team-name-hint" className="text-xs text-muted-foreground">
          {t`Usually your company's name. You can change it later in team settings.`}
        </p>
      </div>
      <Button type="submit" size="lg" disabled={!name.trim() || isSaving}>
        {isSaving ? <Loader2 className="size-4 animate-spin" /> : null}
        {t`Continue`}
        {isSaving ? null : <ArrowRight className="size-4" />}
      </Button>
    </form>
  );
}
