import { Switch } from "@core/components/ui/switch";
import type { NotificationPreferences } from "@core/hooks/use-notification-preferences";

/**
 * Per notification kind, a switch for each channel. `showHeadings` names the
 * groups and channels; leave it out when there is one of each.
 */
export function NotificationPreferenceList({
  onToggle,
  preferences,
  showHeadings,
}: {
  onToggle: (kind: string, channel: string, on: boolean) => void;
  preferences: NotificationPreferences;
  showHeadings: boolean;
}) {
  return preferences.groups.map((group) => (
    <section key={group.group}>
      {showHeadings && (
        <div className="flex items-end justify-between gap-4 border-b pb-2">
          <h3 className="text-sm font-title">{group.group}</h3>
          <div className="flex gap-6 text-xs text-muted-foreground">
            {preferences.channels.map((channel) => (
              <span key={channel.channel} className="w-10 text-center">
                {channel.label}
              </span>
            ))}
          </div>
        </div>
      )}
      <ul className="divide-y">
        {group.kinds.map((kind) => (
          <li key={kind.kind} className="flex items-center justify-between gap-4 py-3">
            <div className="min-w-0">
              <p className="text-sm">{kind.label}</p>
              {kind.description && <p className="text-xs text-muted-foreground">{kind.description}</p>}
            </div>
            <div className="flex shrink-0 gap-6">
              {preferences.channels.map((channel) => (
                <div key={channel.channel} className="flex w-10 justify-center">
                  <Switch
                    checked={kind.channels.includes(channel.channel)}
                    onCheckedChange={(on) => onToggle(kind.kind, channel.channel, on)}
                    aria-label={`${kind.label}: ${channel.label}`}
                  />
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  ));
}
