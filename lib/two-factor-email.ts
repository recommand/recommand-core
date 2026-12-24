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
