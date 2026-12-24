import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { PasswordInput } from "../../../components/form/password-input";
import { toast } from "../../../components/ui/sonner";
import { type FormEvent, useEffect, useState } from "react";
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, WebAuthnAbortService } from "@simplewebauthn/browser";
import { KeyRound } from "lucide-react";
import { AsyncButton } from "@core/components/async-button";
import { describePasskeyError, isPasskeyPromptDismissed } from "@core/lib/passkey-errors";
import { LoginRefusedError, loginWithPasskey, loginWithSuggestedPasskey, type PendingLogin } from "@core/lib/sign-in";
import { cn } from "../../../lib/utils";
import { useUserStore } from "../../../lib/user-store";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toLocalPath } from "@core/lib/return-to";
import { useTranslation } from "@core/hooks/use-translation";
import { usePublicSignupEnabled } from "@core/hooks/use-manifest";
import { SESSION_EXPIRED_REASON } from "@core/lib/auth-session-expiry";
import { SecondFactorStep } from "./second-factor-step";

export function LoginForm({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"div">) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { fetchUser, login } = useUserStore();
  // Set once the password is right and a second factor has to finish the login
  const [pendingLogin, setPendingLogin] = useState<PendingLogin | null>(null);
  // Counts up to offer the passkeys in the email field again, after something ended that
  const [suggestion, setSuggestion] = useState(0);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const { publicSignupEnabled } = usePublicSignupEnabled();

  const enterApp = () => navigate(toLocalPath(searchParams.get("returnTo"), window.location.origin) ?? "/");

  const handleSignedIn = async () => {
    await fetchUser();
    enterApp();
  };

  // The browser suggests the user's passkeys in the email field, for as long as the form is there
  useEffect(() => {
    if (pendingLogin) {
      return;
    }

    let cancelled = false;
    const suggest = async () => {
      if (!(await browserSupportsWebAuthnAutofill()) || cancelled) {
        return;
      }

      if (await loginWithSuggestedPasskey(() => cancelled)) {
        await handleSignedIn();
      }
    };
    suggest().catch((error) => {
      if (cancelled || isPasskeyPromptDismissed(error)) {
        return;
      }

      // Whoever picked a passkey hears why it didn't work, and can pick again. Without a passkey the form works as before.
      if (error instanceof LoginRefusedError) {
        toast.error(t`Login failed`, { description: error.message });
        setSuggestion((count) => count + 1);
      } else {
        console.error("Failed to log in with a suggested passkey", error);
      }
    });

    return () => {
      cancelled = true;
      WebAuthnAbortService.cancelCeremony();
    };
  }, [pendingLogin, suggestion]);

  const handlePasskeyLogin = async () => {
    try {
      await loginWithPasskey();
      await handleSignedIn();
    } catch (error) {
      if (!isPasskeyPromptDismissed(error)) {
        toast.error(t`Login failed`, { description: describePasskeyError(error, t) });
      }

      // The prompt replaced the suggestions in the email field
      setSuggestion((count) => count + 1);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const pending = await login(email, password);
      if (pending) {
        setPendingLogin(pending);
      } else {
        enterApp();
      }
    } catch (error) {
      toast.error(t`Login failed`, {
        description:
          error instanceof Error
            ? t(error.message)
            : t`An unexpected error occurred`,
      });
    }
  };

  if (pendingLogin) {
    return (
      <SecondFactorStep
        login={pendingLogin}
        onBack={() => {
          setPassword("");
          setPendingLogin(null);
        }}
        onSignedIn={handleSignedIn}
      />
    );
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <div className="flex flex-col gap-2">
        <h1 className="text-page-title">{t`Log in`}</h1>
        <p className="text-sm text-foreground/80">
          {t`Enter your email below to log in to your account.`}
        </p>
      </div>
      {searchParams.get("reason") === SESSION_EXPIRED_REASON && (
        <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">
          {t`Your session expired. Sign in again to continue.`}
        </p>
      )}
      <form onSubmit={handleSubmit} className="flex flex-col gap-5">
        <div className="grid gap-2">
          <Label htmlFor="email">{t`Email`}</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username webauthn"
            placeholder="m@example.com"
            required
            className="h-11 border-input px-3"
            value={email}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setEmail(e.target.value)
            }
          />
        </div>
        <div className="grid gap-2">
          <div className="flex items-center">
            <Label htmlFor="password">{t`Password`}</Label>
            <Link
              to="/reset-password"
              className="ml-auto text-[13px] underline underline-offset-4 hover:text-foreground/80"
            >
              {t`Forgot your password?`}
            </Link>
          </div>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            required
            className="h-11 border-input px-3"
            value={password}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setPassword(e.target.value)
            }
          />
        </div>
        <div className="flex flex-col gap-2">
          <Button type="submit" size="lg" className="h-11 w-full">
            {t`Log in`}
          </Button>
          {browserSupportsWebAuthn() && (
            <AsyncButton type="button" variant="outline" size="lg" className="h-11 w-full" onClick={handlePasskeyLogin}>
              <KeyRound className="size-4" />
              {t`Log in with passkey`}
            </AsyncButton>
          )}
        </div>
      </form>
      {publicSignupEnabled && (
        <p className="text-center text-sm text-foreground/80">
          {t`Don't have an account?`}{" "}
          <Link
            to="/signup"
            className="font-semibold text-foreground underline underline-offset-4"
          >
            {t`Sign up`}
          </Link>
        </p>
      )}
    </div>
  );
}
