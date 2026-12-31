import { useEffect, useState } from "react";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { AsyncButton } from "@core/components/async-button";
import { AuthHeading } from "@core/components/auth-layout";
import { CHOOSE_PASSKEY } from "@core/components/two-factor/choose-login";
import { Button } from "../../../../components/ui/button";
import { PasswordInput } from "../../../../components/form/password-input";
import { Label } from "../../../../components/ui/label";
import { rc } from "@recommand/lib/client";
import type { Auth } from "api/auth";
import { toast } from "../../../../components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useTranslation } from "@core/hooks/use-translation";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";
import { useUserStore } from "@core/lib/user-store";

const client = rc<Auth>("core");

interface ResetPasswordFormProps {
  token: string;
}

export default function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Whether the link is of an invitation, or of an account whose owner never chose how to log in
  const [isNewAccount, setIsNewAccount] = useState(false);
  const navigate = useNavigate();
  const fetchUser = useUserStore((state) => state.fetchUser);
  const { t } = useTranslation();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await client.auth["reset-password"].link.$post({ json: { token } });
        const data = await res.json();
        if (!cancelled && data.success) setIsNewAccount(data.isNewAccount);
      } catch {
        // Setting a password works without knowing this
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // The app then has them create their passkey
  const continueWithPasskey = async () => {
    try {
      const res = await client.auth["reset-password"]["log-in"].$post(
        { json: { token } },
        { headers: preferredLanguageHeaders() }
      );
      const data = await res.json();
      if (!data.success) {
        toast.error(t`Something went wrong. Try again.`, {
          description: stringifyActionFailure(data.errors),
        });
        return;
      }
      await fetchUser();
      navigate("/", { state: CHOOSE_PASSKEY });
    } catch (err) {
      toast.error(t`Something went wrong. Try again.`, {
        description:
          err instanceof Error ? t(err.message) : t`An unexpected error occurred`,
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    if (password !== confirmPassword) {
      toast.error(t`Passwords do not match`);
      setIsSubmitting(false);
      return;
    }

    if (password.length < 8) {
      toast.error(t`Password must be at least 8 characters long`);
      setIsSubmitting(false);
      return;
    }

    try {
      const res = await client.auth["reset-password"].$post(
        { json: { token, password } },
        { headers: preferredLanguageHeaders() }
      );
      const data = await res.json();

      if (data.success) {
        toast.success(isNewAccount ? t`Password set` : t`Password reset successfully`);
        // Redirect to login page on success
        window.location.href = "/login";
      } else {
        toast.error(t`Failed to reset password`, {
          description: stringifyActionFailure(data.errors),
        });
      }
    } catch (err) {
      toast.error(t`Failed to reset password`, {
        description:
          err instanceof Error ? t(err.message) : t`An unexpected error occurred`,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <AuthHeading
        title={isNewAccount ? t`Set your password` : t`Reset password`}
        description={
          isNewAccount
            ? t`You log in with your email address and this password from now on.`
            : t`Enter a new password for your account.`
        }
      />
      <form onSubmit={handleSubmit} className="flex flex-col gap-5">
        <div className="grid gap-2">
          <Label htmlFor="password">{t`Password`}</Label>
          <PasswordInput
            name="password"
            autoComplete="new-password"
            placeholder={t`Enter new password`}
            className="h-11 border-input px-3"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="confirmPassword">{t`Confirm password`}</Label>
          <PasswordInput
            name="confirmPassword"
            autoComplete="new-password"
            placeholder={t`Confirm new password`}
            className="h-11 border-input px-3"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Button type="submit" size="lg" className="h-11 w-full" disabled={isSubmitting}>
            {isNewAccount ? t`Set password` : isSubmitting ? t`Resetting...` : t`Reset password`}
          </Button>
          {isNewAccount && browserSupportsWebAuthn() && (
            <AsyncButton
              type="button"
              variant="outline"
              size="lg"
              className="h-11 w-full"
              onClick={continueWithPasskey}
            >
              <KeyRound className="size-4" />
              {t`Use a passkey instead`}
            </AsyncButton>
          )}
        </div>
      </form>
    </div>
  );
}
