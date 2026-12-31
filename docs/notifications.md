# Notifications

Status: the first version is implemented (see [Phasing](#phasing)): kinds,
`notify` and `withdrawNotifications`, the email channel, action links, the
choices per user, their summaries and the delivery record. Team defaults and chat
channels are not. [Implementation notes](#implementation-notes-first-version)
records the choices this document left open.

This document describes how a package tells a user that something needs their
attention, and how the user can act on it from the message. Examples are an
approval request, a document that needs review, or a reminder that a task is
still open.

## Goals

- Packages send notifications without knowing the channel.
- Each user chooses their channels: email first, chat tools such as Slack later.
- A user can act from the message when that is safe, for example approve or
  reject.
- New channels need no change in the packages that send notifications.
- Every notification and every delivery attempt is recorded.

## Non-goals

- Marketing or bulk email.
- Integrations that a team configures itself. These use event rules, see
  [Relation to event rules](#relation-to-event-rules).

## Terms

| Term                  | What it is                                                   | Registered by       |
| --------------------- | ------------------------------------------------------------ | ------------------- |
| **Notification kind** | A type of message: its content, its actions and its defaults | A package           |
| **Channel**           | A way to deliver a message, for example email                | Core or a package   |
| **Notification**      | One message for one user about one subject                   | Created at run time |
| **Action**            | An outcome the user can choose from the message              | Part of a kind      |
| **Summary**           | An email on a schedule the user set, about what came up since the previous one | Core |

## Notification kinds

A kind is one reason to send a user a message. A new task, a reminder about
it and an escalation of it are three kinds, not one kind with three variants. A user can then choose a channel for
each, or turn one off, for example reminders.

A package registers a kind in code, like an event type:

```ts
registerNotificationKind({
  kind: "example.approval.requested",
  ui: { label: "Approval requests", group: "Approvals" },
  defaultChannels: ["email"],
  render: async ({ t, user, team }, notification) => {
    // Return channel-neutral content in the user's language.
    return { eyebrow, title, subject, summary, fields, note, link, explanation };
  },
  actions: [
    { action: "approve", label: "Approve", reason: "optional" },
    { action: "reject", label: "Reject", reason: "required" },
  ],
  onAction: async ({ notification, action, userId, channel, reason }) => {
    // Apply the choice in the package. Check again that the user may do it.
    return { status: "done" }; // or "alreadyHandled" or "denied"
  },
});
```

- **Content is channel-neutral.** `render` returns a title, a summary, a list
  of label and value fields, optional attachments (for example a PDF preview)
  and a link into the app. Each channel turns this into its own format. A kind
  can add a template for one channel when the generic layout is not enough.
- **Choice per account or per team.** `preferenceScope: "team"` lets a user
  choose channels for the kind in each team separately. Use it for kinds about
  the state of a team, such as failing webhooks: a user can want them for one
  team and not for another. The default, `"account"`, is one choice for every
  team, for example for requests that are addressed to the user.
- **Permission.** A per-team kind can name the team `permission` a user needs.
  Without it the user does not see the kind and gets no notification.
- **Team.** A per-team kind can have an `appliesTo(teamId)`, for a kind that
  makes no sense in some teams, such as billing in a team that is not billed.
- **Summary.** With `supportsSummary: true` a user can also get a per-team kind
  in their [summaries](#summaries). Leave it out for a kind that can't wait, such as
  a request to approve.
- **Language.** `render` gets a translator for the user's language.
- **Actions are optional.** A kind without actions only informs and links to
  the app.
- **Grouping.** A kind that can come in bursts, such as failed deliveries, has
  a `renderGroup`. A user then gets one message about many of them instead of
  one each. See [Grouping](#grouping).
- **The package decides.** `onAction` does the work, for example it closes a
  task through the package's own API. Core does not know what an action means.

## Sending

```ts
await notify({
  teamId,
  userIds,
  kind: "example.approval.requested",
  subject: { type: "invoice", id },
  key: requestId, // groups all messages about the same thing
  data, // input for render and onAction
  actions: { enabled: true, requireLogin: false },
  idempotencyKey,
  tx, // optional: write in the caller's transaction
});

await withdrawNotifications({ teamId, key: requestId, tx });
```

- **`key`** groups the messages about one thing, across kinds. A reminder uses
  the same key as the request, so a chat channel can reply to the first message
  instead of starting a new one.
- **`withdrawNotifications`** says that the thing no longer needs the user, for
  example because someone else handled it. Pending deliveries stop, summaries
  leave it out, and its action links stop working. It sends no message. A package that
  wants to tell the user sends a separate kind for that, which the user can
  turn on or off. Often it is better to withdraw silently, because the extra
  messages are noise in the users' inboxes.
- **`requireLogin`** is set by the sender. Core does not know amounts or risk,
  so the package decides when acting from a message needs a login.
- **Idempotency.** The same `idempotencyKey` never sends a second message.
- **`notifyTeam`** is `notify` for all members of the team, for kinds about the
  state of a team. As with `notify`, only members who turned the kind on, and
  hold the permission it needs, get it.
- **Once, when it happens.** Record the notification where the problem occurs,
  in the same transaction where possible. A member who turns the kind on later
  then gets nothing about older problems. For a problem that is only the absence
  of something, a job can look at each case once and mark it as looked at,
  whether or not anyone had the kind on.

## Channels

```ts
registerNotificationChannel({
  channel: "email",
  ui: { label: "Email" },
  supportsActions: true,
  send: async (delivery) => {
    // Turn delivery.content and delivery.actions (with their links) into this
    // channel's format and deliver it to delivery.user. Throw on failure.
  },
});
```

- Core ships the email channel, built on the existing email templates.
- A chat channel, for example Slack, has `needsAccountLink`. The user links
  their account once. The channel never acts for an external account that is
  not linked to a user.
- A channel that can update a sent message, for example to show "Approved by
  Anna", gets the withdrawal and the action result.

## Preferences

- **Per user and kind:** the channels that tell the user right away, and which
  of their summaries the kind is in. One, both or neither. A kind has one choice
  for the account, or one per team.
- **Per user and team:** their summaries, each with a name and a schedule.
- **Per team:** the allowed channels and the defaults for new users.
- A kind's `defaultChannels` apply when neither the user nor the team chose.
  An empty list means the kind is off until the user turns it on.
- The preferences screen shows kinds per `ui.group`, for example all approval
  kinds together.

A summary is not a channel: a channel is where a message goes, a summary is
when. A user can set up several in a team, for example a daily one for failed deliveries
and a weekly one for everything. Each comes on its own schedule, every weekday or
every week, as one email about that team. It says what came up since the
previous one, also what the user was told about right away or in another summary,
and leaves out what was withdrawn. When there is nothing to report, it is not
sent.

## Actions from a message

- **A link does not change state.** Mail scanners open links. A link opens a
  short confirmation page. The action happens on a POST from that page. When
  the action requires a reason, the page asks for it.
- **A link is a scoped token.** It is signed, bound to one notification and one
  user, single use, and expires. It stops working when the notification is
  withdrawn.
- **Login when the sender asks for it.** With `requireLogin`, the link leads to
  the normal login before the confirmation page.
- **Chat buttons.** The channel verifies the request of the chat tool and maps
  the external account to the linked user before it calls `onAction`.
- **The package checks again.** `onAction` checks that the user may still act.
  When the thing was handled already, the page or chat message says so.

Every action records the user, the channel and the time, and is passed to the
package. The package records it in its own history.

## Delivery

Deliveries use the same queue and retry mechanism as event rule actions. Each
attempt is recorded with its channel, status and error, so that it is known if
and when a user was notified. No route or screen shows this record yet.

## Relation to event rules

| Need                                          | Use           |
| --------------------------------------------- | ------------- |
| Tell the user who must act, in their channel  | Notifications |
| Send events to a system that the team chooses | Event rules   |

Event rules are not used for notifications:

- A rule's email action sends to a fixed list of addresses. A notification goes
  to different users each time.
- Action links are security tokens for one user, made when the message is sent.
  A generic rule action must not make them.
- Rules are optional team configuration. A disabled rule must not stop work
  that waits for a person.

## Data model (sketch)

| Table                           | Purpose                                                          |
| ------------------------------- | ---------------------------------------------------------------- |
| `notifications`                 | One row per notification: team, user, kind, subject, key, status |
| `notification_deliveries`       | Delivery attempts per channel, with status and retries           |
| `notification_preferences`      | Channels per user and kind; team defaults                        |
| `notification_team_preferences` | The same per team                                                |
| `notification_summaries`        | The summaries each user set up in a team: name and schedule      |
| `notification_summary_kinds`    | The kinds in each summary                                        |
| `notification_summary_items`    | The notifications in each summary, waiting or in a delivery      |
| `notification_summary_deliveries` | Every time a summary was sent, with status and retries         |
| `notification_channel_accounts` | Links between users and external accounts, per channel           |
| `notification_action_tokens`    | Action tokens: notification, user, expiry, used at               |

## Phasing

1. **First version.** Kinds, `notify` and `withdrawNotifications`, the email
   channel, action links, the choices per user, their summaries, the delivery
   record.
2. **Second version.** Team defaults and allowed channels, a chat channel with
   account links.
3. **Later, when needed.** More chat tools, an in-app inbox, mobile push.

## Implementation notes (first version)

These notes record what the first version built and the choices this document
left open. The sections above stay the design, including the second version.

### Where the code is

| Part                                     | File                                                   |
| ---------------------------------------- | ------------------------------------------------------ |
| Tables                                   | `db/notification-schema.ts`                            |
| Types, registry, channel choice, tokens, `usersWhoDidNotAct` | `lib/notifications/` |
| Email channel and its layout             | `lib/notifications/email-channel.ts`, `emails/notification-email.tsx` |
| `notify`, `withdrawNotifications`        | `data/notifications/notify.ts`                         |
| Delivery worker and its cron job         | `data/notifications/deliveries.ts`, `cron.ts`          |
| Summaries: setting up, collecting and sending | `data/notifications/summaries.ts`, `summary-deliveries.ts`, `lib/notifications/summary-schedule.ts` |
| Summary email                            | `emails/notification-summary-email.tsx`                |
| Action links                             | `data/notifications/actions.ts`                        |
| Preferences                              | `data/notifications/preferences.ts`                    |
| What other packages import               | `data/notifications/index.ts` (`@core/data/notifications`) |
| API routes                               | `api/notifications/`                                   |
| Confirmation page                        | `app/(public)/notification-action/[token]/`            |
| Preferences screens                      | `app/(dashboard)/settings/notifications/` per team; `components/notifications/notification-preferences-card.tsx` in the account settings |

### Data model

Nine tables: `notifications`, `notification_deliveries`,
`notification_preferences`, `notification_team_preferences`,
`notification_summaries`, `notification_summary_kinds`,
`notification_summary_items`, `notification_summary_deliveries` and
`notification_action_tokens`. There is no `notification_channel_accounts` table
and there are no team defaults: they belong to the second version. Notifications cascade on the team and the
user. Choices and summaries per team cascade on the team membership, so a user
who leaves a team gets no more summaries of it, and starts without choices when
they come back.

### Registration

- Kinds and channels are registered in code. A kind with actions must have an
  `onAction`.
- A kind with a `permission` must have `preferenceScope: "team"`, because the
  account settings have no team to check the permission in. Registering it
  otherwise throws. A permission that is not registered is held by nobody.
- Core's email channel is registered when the registry loads, so it always
  exists.
- A kind with `supportsSummary` must have `preferenceScope: "team"` too, because
  the summaries are chosen on the page with the choices per team.
- `ui.label`, `ui.group`, `ui.description` and the action labels are English.
  Core translates them with the key form of `t`, so a package puts these
  strings in its own translation files.

### Sending

- `notify` only writes rows: one notification per user, one pending delivery per
  channel, and one row per summary it waits for. It never calls a channel. It takes an optional `tx`,
  so a package can call it inside its own transaction.
- Users who are not members of the team are left out, and so are users without
  the kind's `permission` in the team. As elsewhere, an admin holds every
  permission.
- Channel choice: the user's choice for the kind (in this team, for a per-team
  kind), else the kind's `defaultChannels`, limited to registered channels. A user with no channel
  and without the kind in a summary gets no notification row.
- Idempotency is unique per team, idempotency key and user. A repeated key
  never notifies a user twice. A later call with the same key can still notify
  users the first call did not include.
- Action links are on only when `actions.enabled` is true and the kind has
  actions. `requireLogin` defaults to true.
- `withdrawNotifications` marks the notifications withdrawn, marks their
  pending and failed deliveries `skipped`, and returns the withdrawn
  notifications (ID, user, kind, `acted`). It takes an optional `userIds` and
  `tx`. A delivery that is being sent at that moment can still go out, but its
  link no longer works.
- A notification stays active after the user acted from its link, so a
  withdrawal also withdraws it. `acted` is true when the user used a link of
  the notification, also while `onAction` still runs (a package that closes
  the task in `onAction` and withdraws in the same call gets `true` for the
  acting user). The result has one row per notification, and one key can carry
  several kinds (a request, a reminder, an escalation): a user who acted from
  the reminder has a row with `acted: true` and a row with `acted: false`. A
  package that tells users that the task is no longer needed sends that only
  to the users for whom no row has `acted: true`, each once.
  `usersWhoDidNotAct(withdrawn)` returns them. Core does not know who acted in
  the app, so the package also leaves out the user who closed the task there.

### Content

`render` returns `eyebrow`, `title`, `subject` (the email subject; defaults to
the title), `summary`, `fields` (label, one or more lines, an optional `strong`
or `mono` style), `note` (title and text), `link` and `explanation` (why the
user gets it). Core adds the `list` of a grouped message. The first version has no attachments, so no PDF preview. There
are no templates per kind: every kind uses the one email layout. A deployment
can still override that layout with its own `notification-email` template,
through the existing email template override. The action buttons have the
same width and sit side by side when they fit; on a phone each is on its own
row. This uses no media query, because not every mail app supports one.

`render` gets the user's translator (`users.language`), the user (ID and email)
and the team (ID and name). It runs when a delivery is sent and when the
confirmation page opens.

### Delivery

- A cron job (`RUN_CRON=true`, every 10 seconds) takes due deliveries with a
  five minute lease, as the event rule deliveries do. The backoff is the same:
  after a failed attempt the next one comes 30 seconds, 1, 5 or 30 minutes, or
  2 hours later. The sixth failed attempt sets `giving_up`.
- A worker that stops during a send leaves the delivery `in_flight`. When its
  lease runs out, the next run records that as a failed attempt ("The delivery
  did not finish"), so the backoff and `giving_up` apply to it too.
- There is one delivery row per notification and channel. Its `attempt_log`
  records every attempt with its time, result and error.
- A delivery is `skipped` when the notification was withdrawn, or when the user
  left the team or lost the kind's `permission` before it was sent.
- The email channel sends through `setNotificationEmailSender`, which tests
  replace with a fake. By default it uses `sendEmail` (Postmark).

### Grouping

```ts
registerNotificationKind({
  kind: "example.delivery_problem",
  render, // one problem
  renderGroup: async ({ t, team }, notifications) => ({
    title: t`${notifications.length} deliveries failed`,
    link: { label: t`Open the full list`, url: "/documents?view=failed" },
  }),
  ...
});
```

- `renderGroup` turns grouping on. A user gets at most one message per team,
  kind and channel every 15 minutes. The first notification is sent at once.
  What comes up in the 15 minutes after a message goes into the next one.
- `renderGroup` writes the message when there are two or more, and gets all of
  them, newest first. Core adds the titles and links of the newest five, from
  `render`, and how many more there are. One notification uses `render` as
  usual.
- Notifications with the same `key` count once: the newest one says how things
  are now.
- There is still one delivery row per notification. The deliveries of a message
  get the same `sent_at` and attempt, in one update. When the message fails,
  all of them fail and are retried, so none of them was sent.
- The previous message is found through `sent_at`. One worker at a time takes
  groups (an advisory lock), and a group with a delivery `in_flight` waits.
- A notification that `render` throws for fails on its own, and does not stop
  the others. Only the newest five are rendered, so an older one is counted
  without being rendered.
- When the user turns the kind off, what is still waiting is `skipped`.
- A kind with actions can't be grouped: registering it throws. An action link
  belongs to one notification.

### Summaries

- **Recorded when it happens.** `notify` adds the notification to every summary
  the user has the kind in (`notification_summary_items`). A kind chosen later
  does not bring in older notifications.
- **Starting.** A cron job (`RUN_CRON=true`, every minute) takes the summaries
  that are due. In one transaction it creates a delivery, assigns everything that
  waits for that summary to it (`delivery_id`), and sets when it comes next. A
  notification is therefore told once per summary, also when it is recorded at
  that moment. With nothing waiting it only sets the next time.
- **Time.** `next_at` follows the clock of the schedule's time zone, also when
  the clock changes. Another schedule still covers everything since the previous
  delivery.
- **Sending.** With the lease and the backoff of other deliveries. When a summary
  comes next does not depend on how this delivery goes. What a delivery that gives
  up would have told is not added to the next.
- **One team.** A summary is about the team it was set up in, and only holds kinds
  of that team. The title of the email names the team.
- **Content.** Per kind the number of notifications, the titles and
  links of the newest three (from `render`), and the `link` of `renderGroup` when
  there are more. As in a grouped message, notifications with the same `key`
  count once. A notification that can't be rendered is left out, and recorded in
  the attempt log; when none can be, the attempt fails.
- **Checked again.** What the user can no longer see or no longer chose is left
  out when the summary is sent. With nothing left it is `skipped`.
- **Links** open in the team they are about: core adds `?team=` to links to the
  app, and the dashboard makes that team the active one.
- **Removing** a summary deletes the choice of kinds in it, what was waiting and
  its deliveries. Without summaries the user only gets what they chose right away.
- **Limit.** A user can have 10 summaries in each team.
- **Test.** The user can ask for a test of a summary. It shows what waits, or that nothing
  does, and changes nothing. It is limited to 5 every 10 minutes.
- **Email only.** The subject starts with the name of the summary. A deployment can override the layout with its own
  `notification-summary-email` template.

### Action links

- **Format.** A token is `<random id>.<signature>`: 24 random bytes, and an
  HMAC-SHA256 of the id with `JWT_SECRET`. The database stores only the
  SHA-256 hash of the id.
- **One token per notification.** A notification belongs to one user, so this
  is one token per notification and user. The token is made when the message
  is sent, because only the message carries it. A resend after a failed
  attempt replaces an unused token, which disables the link in the earlier
  message. The token row records the channel of the message.
- **Expiry and single use.** A token works for 72 hours. Any action uses it,
  whatever `onAction` answers. When `onAction` throws, the token works again.
  Withdrawal stops it.
- **Link.** `/notification-action/<token>?action=<action>` opens a public page.
  The page reads the link through `GET /api/core/notification-actions/{token}`,
  which changes nothing. The page shows the content, asks for a reason when the
  action needs one, and lets the user choose another action ("Reject
  instead"). It acts through `POST` on the same path.
- **Login.** With `requireLogin`, the GET returns no content and the page sends
  the user to the login page, which returns to the link afterwards
  (`/login?redirect=…`, only paths on the same site). The POST then requires a
  browser session of the token's user; an API key never counts. Both routes
  read the session with the middleware `optionalAuth({ cookieOnly: true })`
  (`lib/auth-middleware.ts`), which lets a request without a session through.
  Without `requireLogin`, the token alone is enough.
- **Checks in core.** Before it calls `onAction`, core checks the signature, the
  token, its expiry, the withdrawal, the login when required, and that the user
  is still a member of the team and holds the kind's `permission`. `onAction` must still check that the user may
  act.
- **Record.** Core records the action, the channel, the time and the result on
  the notification. It does not store the reason: the package records it in its
  own history.
- `onAction` gets one object (`notification`, `action`, `userId`, `channel`,
  `reason`) and no separate context.

### API

| Route                                               | Who                                    |
| --------------------------------------------------- | -------------------------------------- |
| `GET /api/core/notification-actions/{token}`        | Anyone with the link (read only)       |
| `POST /api/core/notification-actions/{token}`       | Anyone with the link, or the signed-in token user with `requireLogin` |
| `GET /api/core/account/notification-preferences`    | The signed-in user                     |
| `PUT /api/core/account/notification-preferences/{kind}` | The signed-in user                 |
| `GET /api/core/account/teams/notification-preferences` | The signed-in user, in a browser session |
| `GET /api/core/account/teams/{teamId}/notification-preferences` | A member of the team, in a browser session |
| `PUT /api/core/account/teams/{teamId}/notification-preferences/{kind}` | A member of the team, in a browser session |
| `GET /api/core/account/teams/{teamId}/notification-summaries` | A member of the team, in a browser session |
| `POST /api/core/account/teams/{teamId}/notification-summaries` | A member of the team, in a browser session |
| `PUT /api/core/account/teams/{teamId}/notification-summaries/{summaryId}` | A member of the team, in a browser session |
| `DELETE /api/core/account/teams/{teamId}/notification-summaries/{summaryId}` | A member of the team, in a browser session |
| `POST /api/core/account/teams/{teamId}/notification-summaries/{summaryId}/test` | A member of the team, in a browser session |

Like the other core routes, the preference routes are in
`openapi.internal.json`, not in the published document. The two action-link
routes are listed there without a description: only the confirmation page calls
them.

### Preferences

Preferences are per user and kind. For most kinds they are the same in every
team. The account settings show a card with these kinds per group and a checkbox
per channel. The card is hidden while there is no such kind.

A kind with `preferenceScope: "team"` has a choice per team, and is not on that
card. Its routes return and change only the signed-in user's own choices in one
team. A kind whose permission the user lacks is left out, and setting it
answers as for an unknown kind. An admin can open every team, but has choices
only in the teams they are a member of.

The member chooses at `/settings/notifications`, for the active team or the
one in `?team=`.

- Per kind it has two blocks: the channels that tell the member right away, and
  their summaries. With one summary that is a checkbox, with several a menu to
  tick which. Without any it can't be ticked. A kind without `supportsSummary`
  has a dash there.
- Next to it is a list of the member's summaries in the team. A dialog
  sets the name and schedule of a new or existing one. The menu of each sends a
  test or removes it.
- The page is in core, but has no tab by itself: an app with such kinds
  registers the menu item `settings.notifications` with that path. Its
  `notification-settings` UI config adds a sentence about what the
  notifications cover and what is shown next to the choices.
- With that tab, the account settings say per team whether the user has a
  notification on, right away or in a summary, with a link to the page.
- The email footer links to where the kind is set: this page for the
  notification's team, or the account settings.

### Not in the first version

Team defaults and allowed channels, chat channels with account links, saying in
a summary which problems are still open,
attachments, updating a sent message after an action, and an in-app inbox.
Lists of notifications with their delivery record (for the user, and for a
team manager) were removed until a screen needs them.
