import { listActiveTeamManagers } from "@core/data/permissions";
import { users } from "@core/db/schema";
import { getEmailTemplate } from "@core/emails";
import type { TwoFactorChange } from "@core/emails/two-factor-changed-email";
import { sendEmail } from "@core/lib/email";
import { createServerT } from "@core/lib/translations-server";
import { db } from "@recommand/db";
import { eq } from "drizzle-orm";

/**
 * Tells the user that how they log in was changed, in their own language: what a stolen session would
 * change to keep access. The change is already made, so a failure to send is only logged. `factorName` is
 * the name of the passkey or authenticator app that was added or removed.
 */
export const sendTwoFactorChangedEmail = async (userId: string, change: TwoFactorChange, factorName?: string): Promise<void> => {
  try {
    const [user] = await db.select({ email: users.email, language: users.language, passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user) {
      return;
    }

    const template = await getEmailTemplate("two-factor-changed-email");
    const props = {
      accountLink: `${process.env.BASE_URL}/account`,
      change,
      factorName,
      hasPassword: !!user.passwordHash,
      t: await createServerT(user.language),
    };
    await sendEmail({ email: template.render(props), subject: template.subject(props), to: user.email });
  } catch (error) {
    console.error(`Failed to email a user that two-factor authentication changed (${change})`, error);
  }
};

/**
 * Tells a team's managers that its members no longer need two-factor authentication, in their own
 * language: what a stolen session of one of them would change. The change is already made, so a
 * failure to send is only logged.
 */
export const sendTwoFactorRequirementOffEmails = async (team: { id: string; name: string }, changedByUserId: string): Promise<void> => {
  try {
    const [[changedBy], managers, template] = await Promise.all([
      db.select({ email: users.email }).from(users).where(eq(users.id, changedByUserId)).limit(1),
      listActiveTeamManagers(team.id),
      getEmailTemplate("two-factor-requirement-off-email"),
    ]);
    await Promise.all(
      managers.map(async (manager) => {
        const props = {
          changedBy: changedBy?.email ?? null,
          t: await createServerT(manager.language),
          teamLink: `${process.env.BASE_URL}/team`,
          teamName: team.name,
        };
        await sendEmail({ email: template.render(props), subject: template.subject(props), to: manager.email });
      })
    );
  } catch (error) {
    console.error(`Failed to email the managers of team ${team.id} that two-factor authentication is no longer required`, error);
  }
};
