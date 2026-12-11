import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { PasswordInput } from "../../../components/form/password-input";
import { toast } from "../../../components/ui/sonner";
import { type FormEvent, useState } from "react";
import { cn } from "../../../lib/utils";
import { useUserStore } from "../../../lib/user-store";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toLocalPath } from "@core/lib/return-to";
import { useTranslation } from "@core/hooks/use-translation";
import { usePublicSignupEnabled } from "@core/hooks/use-manifest";
import { SESSION_EXPIRED_REASON } from "@core/lib/auth-session-expiry";

export function LoginForm({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"div">) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { login } = useUserStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const { publicSignupEnabled } = usePublicSignupEnabled();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await login(email, password);
      navigate(toLocalPath(searchParams.get("returnTo"), window.location.origin) ?? "/");
    } catch (error) {
      toast.error(t`Login failed`, {
        description:
          error instanceof Error
            ? t(error.message)
            : t`An unexpected error occurred`,
      });
    }
  };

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
            autoComplete="email"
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
            <a
              href="/reset-password"
              className="ml-auto text-[13px] underline underline-offset-4 hover:text-foreground/80"
            >
              {t`Forgot your password?`}
            </a>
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
        <Button type="submit" size="lg" className="h-11 w-full">
          {t`Log in`}
        </Button>
      </form>
      {publicSignupEnabled && (
        <p className="text-center text-sm text-foreground/80">
          {t`Don't have an account?`}{" "}
          <a
            href="/signup"
            className="font-semibold text-foreground underline underline-offset-4"
          >
            {t`Sign up`}
          </a>
        </p>
      )}
    </div>
  );
}
