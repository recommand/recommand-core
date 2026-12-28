import { z } from "zod";
import { isTimeZone, MAX_SUMMARY_NAME_LENGTH, SUMMARY_FREQUENCIES } from "@core/lib/notifications/summary-schedule";
import "zod-openapi/extend";

export const NOTIFICATIONS_TAG = "Notifications";

export const takeActionBody = z.object({
  action: z.string().min(1),
  reason: z.string().max(2000).nullish(),
});

export const tokenParam = z.object({ token: z.string().min(1).max(200) });

const preferenceKind = z
  .object({
    kind: z.string(),
    label: z.string(),
    description: z.string().nullable(),
    channels: z.array(z.string()).openapi({ description: "The channels that tell the user right away. Empty: none." }),
    supportsSummary: z.boolean().openapi({ description: "Whether the user can get this kind in their summaries." }),
    summaryIds: z.array(z.string()).openapi({ description: "The user's summaries that this kind is in." }),
    isDefault: z.boolean().openapi({ description: "True when the user chose nothing and the kind's defaults apply." }),
  })
  .openapi({ ref: "NotificationPreference" });

const preferenceGroup = z
  .object({ group: z.string(), kinds: z.array(preferenceKind) })
  .openapi({ ref: "NotificationPreferenceGroup" });

const channelOption = z.object({ channel: z.string(), label: z.string() }).openapi({ ref: "NotificationChannelOption" });

export const preferencesResponse = z.object({
  channels: z.array(channelOption),
  groups: z.array(preferenceGroup),
});

export const notifiedTeamsResponse = z.object({
  teamIds: z.array(z.string()).openapi({ description: "The teams where the user gets at least one notification, right away or in a summary." }),
});

export const preferenceParam = z.object({ kind: z.string().min(1) });
export const teamPreferencesParam = z.object({ teamId: z.string().min(1) });
export const teamPreferenceParam = teamPreferencesParam.merge(preferenceParam);
export const preferenceBody = z.object({
  channels: z.array(z.string()).openapi({ description: "The channels to use. An empty list turns the kind off." }),
});
export const teamPreferenceBody = z.object({
  channels: z.array(z.string()).openapi({ description: "The channels that tell the user right away. An empty list: none." }),
  summaryIds: z.array(z.string()).openapi({ description: "The user's summaries to put the kind in. An empty list: none." }),
});

const summarySettings = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SUMMARY_NAME_LENGTH)
    // It is in the subject of an email, which is one line
    .refine((name) => !/\p{Cc}/u.test(name), "Use a single line")
    .openapi({ description: "What the user calls the summary. The subject of its emails starts with it." }),
  frequency: z.enum(SUMMARY_FREQUENCIES).openapi({
    description: "How often it comes. `weekdays` is Monday to Friday.",
    ref: "NotificationSummaryFrequency",
  }),
  weekday: z.number().int().min(1).max(7).openapi({ description: "The day of a weekly summary: 1 is Monday and 7 is Sunday." }),
  hour: z.number().int().min(0).max(23).openapi({ description: "The hour it is sent, by the clock of the time zone." }),
  timeZone: z
    .string()
    .max(100)
    .refine(isTimeZone, "Unknown time zone")
    .openapi({ description: "An IANA time zone, such as `Europe/Brussels`." }),
};

const summary = z
  .object({
    id: z.string(),
    ...summarySettings,
    nextAt: z.string().datetime().openapi({ description: "When the summary comes next." }),
  })
  .openapi({ ref: "NotificationSummary" });

export const summariesParam = teamPreferencesParam;
export const summaryParam = summariesParam.extend({ summaryId: z.string().min(1) });
export const summaryBody = z.object(summarySettings);
export const summaryResponse = z.object({ summary });
export const summariesResponse = z.object({ summaries: z.array(summary) });
