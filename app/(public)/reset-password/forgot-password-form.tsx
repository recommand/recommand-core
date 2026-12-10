import { useState } from "react";
import { AuthHeading } from "@core/components/auth-layout";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { rc } from "@recommand/lib/client";
import type { Auth } from "api/auth";
import { toast } from "../../../components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useTranslation } from "@core/hooks/use-translation";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";

const client = rc<Auth>("core");

export default function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const { t } = useTranslation();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const res = await client.auth["request-password-reset"].$post(
        { json: { email } },
        { headers: preferredLanguageHeaders() }
      );
      const data = await res.json();

      if (data.success) {
        setIsSubmitted(true);
      } else {
        toast.error(t`Failed to send reset link`, {
          description: stringifyActionFailure(data.errors),
        });
      }
    } catch (err) {
      toast.error(t`Failed to send reset link`, {
        description:
          err instanceof Error ? t(err.message) : t`An unexpected error occurred`,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isSubmitted) {
    return (
      <div className="flex flex-col gap-6">
        <AuthHeading
          title={t`Reset link sent`}
          description={t`A password reset link has been sent to your email address. Please check your inbox and follow the instructions to reset your password.`}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <AuthHeading
        title={t`Forgot password`}
        description={t`Enter your email address below and we'll send you a link to reset your password.`}
      />
      <form onSubmit={handleSubmit} className="flex flex-col gap-5">
        <div className="grid gap-2">
          <Label htmlFor="email">{t`Email`}</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="m@example.com"
            className="h-11 border-input px-3"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <Button type="submit" size="lg" className="h-11 w-full" disabled={isSubmitting}>
          {isSubmitting ? t`Sending...` : t`Send reset link`}
        </Button>
      </form>
    </div>
  );
}
