import { useState, useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { AuthHeading } from "@core/components/auth-layout";
import { Button } from "../../../../components/ui/button";
import { rc } from "@recommand/lib/client";
import type { Auth } from "api/auth";
import { toast } from "../../../../components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useNavigate } from "react-router-dom";
import { useUserStore } from "../../../../lib/user-store";
import { useTranslation } from "@core/hooks/use-translation";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";
import { Input } from "../../../../components/ui/input";
import { Label } from "../../../../components/ui/label";
import { ResendConfirmationButton } from "@core/components/resend-confirmation-button";

const client = rc<Auth>("core");

interface EmailConfirmationFormProps {
  token: string;
}

export default function EmailConfirmationForm({
  token,
}: EmailConfirmationFormProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [isConfirmed, setIsConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState("");
  const navigate = useNavigate();
  const { fetchUser } = useUserStore();
  const { t } = useTranslation();

  // A confirmation link works once, so send it once even when the effect runs
  // twice, as it does in development.
  const confirmedToken = useRef<string | null>(null);
  useEffect(() => {
    if (token && confirmedToken.current !== token) {
      confirmedToken.current = token;
      confirmEmail();
    }
  }, [token]);

  const confirmEmail = async () => {
    if (!token) {
      setError(t`Invalid confirmation link`);
      return;
    }

    setIsConfirming(true);
    setError(null);

    try {
      const res = await client.auth["confirm-email"].$post(
        { json: { token } },
        { headers: preferredLanguageHeaders() }
      );
      const data = await res.json();

      if (data.success) {
        setIsConfirmed(true);
        // Fetch user data after successful confirmation
        await fetchUser();
        toast.success(t`Email confirmed successfully!`);
        // Redirect to dashboard after a short delay
        setTimeout(() => {
          navigate("/");
        }, 2000);
      } else {
        setError(stringifyActionFailure(data.errors));
      }
    } catch (err) {
      setError(
        err instanceof Error ? t(err.message) : t`An unexpected error occurred`
      );
    } finally {
      setIsConfirming(false);
    }
  };

  if (isConfirming) {
    return (
      <div className="flex flex-col gap-6">
        <AuthHeading
          title={t`Confirming your email`}
          description={t`Please wait while we confirm your email address...`}
        />
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      </div>
    );
  }

  if (isConfirmed) {
    return (
      <div className="flex flex-col gap-6">
        <AuthHeading
          title={t`Email confirmed`}
          description={t`Your email address is confirmed and you are signed in. Next, set up your account.`}
        />
        <Button onClick={() => navigate("/")} size="lg" className="h-11 w-full">
          {t`Continue`}
        </Button>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col gap-6">
        <AuthHeading
          title={t`Confirmation failed`}
          description={
            <>
              <span className="mb-1 block text-destructive">{error}</span>
              {t`Your confirmation link may have expired or been used already.`}
            </>
          }
        />
        <div className="flex flex-col gap-3">
          <div className="grid gap-2">
            <Label htmlFor="resend-email">{t`Email`}</Label>
            <Input
              id="resend-email"
              type="email"
              placeholder="m@example.com"
              value={resendEmail}
              onChange={(event) => setResendEmail(event.target.value)}
            />
          </div>
          <ResendConfirmationButton email={resendEmail.trim()} label={t`Send a new confirmation link`} />
          <Button onClick={() => navigate("/login")} size="lg" className="h-11 w-full">
            {t`Log in`}
          </Button>
          <Button
            onClick={() => navigate("/signup")}
            variant="outline"
            size="lg"
            className="h-11 w-full"
          >
            {t`Create a new account`}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <AuthHeading
        title={t`Invalid link`}
        description={t`The confirmation link appears to be invalid or missing.`}
      />
      <Button onClick={() => navigate("/login")} size="lg" className="h-11 w-full">
        {t`Log in`}
      </Button>
    </div>
  );
}
