import { useEffect, useState } from "react";
import { rc } from "@recommand/lib/client";
import type { Auth } from "api/auth";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { Button } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";

const client = rc<Auth>("core");

export const RESEND_COOLDOWN_SECONDS = 60;

export function ResendConfirmationButton({
  email,
  label,
  cooldownOnMount = false,
}: {
  email: string;
  label?: string;
  cooldownOnMount?: boolean;
}) {
  const { t } = useTranslation();
  const [isResending, setIsResending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(cooldownOnMount ? RESEND_COOLDOWN_SECONDS : 0);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setTimeout(() => setSecondsLeft((seconds) => seconds - 1), 1_000);
    return () => clearTimeout(timer);
  }, [secondsLeft]);

  const resend = async () => {
    setIsResending(true);
    try {
      const res = await client.auth["resend-confirmation"].$post(
        { json: { email } },
        { headers: preferredLanguageHeaders() }
      );
      const retryAfter = Number(res.headers.get("Retry-After"));
      const data = await res.json();
      if (data.success) {
        toast.success(t`Confirmation email sent!`, { description: t(data.message) });
        setSecondsLeft(RESEND_COOLDOWN_SECONDS);
      } else {
        toast.error(t`Failed to resend confirmation`, { description: stringifyActionFailure(data.errors) });
        if (res.status === 429) setSecondsLeft(retryAfter > 0 ? retryAfter : RESEND_COOLDOWN_SECONDS);
      }
    } catch (error) {
      toast.error(t`Failed to resend confirmation`, {
        description: error instanceof Error ? t(error.message) : t`An unexpected error occurred`,
      });
    } finally {
      setIsResending(false);
    }
  };

  return (
    <Button
      type="button"
      onClick={resend}
      disabled={isResending || secondsLeft > 0 || !email}
      variant="outline"
      size="lg"
      className="h-11 w-full"
    >
      {isResending
        ? t`Sending...`
        : secondsLeft > 0
          ? t`Resend available in ${secondsLeft}s`
          : (label ?? t`Resend confirmation email`)}
    </Button>
  );
}
