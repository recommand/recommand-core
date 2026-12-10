import { useState } from "react";
import { AuthHeading } from "@core/components/auth-layout";
import { Button } from "../../../../components/ui/button";
import { PasswordInput } from "../../../../components/form/password-input";
import { Label } from "../../../../components/ui/label";
import { rc } from "@recommand/lib/client";
import type { Auth } from "api/auth";
import { toast } from "../../../../components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useTranslation } from "@core/hooks/use-translation";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";

const client = rc<Auth>("core");

interface ResetPasswordFormProps {
  token: string;
}

export default function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { t } = useTranslation();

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
        toast.success(t`Password reset successfully`);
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
        title={t`Reset password`}
        description={t`Enter a new password for your account.`}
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
          <Label htmlFor="confirmPassword">{t`Confirm Password`}</Label>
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
        <Button type="submit" size="lg" className="h-11 w-full" disabled={isSubmitting}>
          {isSubmitting ? t`Resetting...` : t`Reset Password`}
        </Button>
      </form>
    </div>
  );
}
