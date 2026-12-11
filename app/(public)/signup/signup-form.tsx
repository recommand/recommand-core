import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { PasswordInput } from "../../../components/form/password-input";
import { type FormEvent, useState } from "react";
import { toast } from "../../../components/ui/sonner";
import { cn } from "../../../lib/utils";
import { useUserStore } from "../../../lib/user-store";
import { useTranslation } from "@core/hooks/use-translation";
import { Checkbox } from "../../../components/ui/checkbox";
import { useLegalDocuments } from "@core/hooks/use-legal-documents";
import { usePublicSignupEnabled } from "@core/hooks/use-manifest";
import { AuthHeading } from "@core/components/auth-layout";
import { ResendConfirmationButton } from "@core/components/resend-confirmation-button";

export default function SignupForm({
  className,
  onSignupComplete,
  ...props
}: React.ComponentPropsWithoutRef<"div"> & { onSignupComplete?: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSignupComplete, setIsSignupComplete] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const { signup } = useUserStore();
  const { t } = useTranslation();
  const {
    hasLegalDocuments,
    hasTermsOfUse,
    hasPrivacyPolicy,
    termsOfUseUrls,
    privacyPolicyUrls,
  } = useLegalDocuments();
  const { publicSignupEnabled, isLoaded: isManifestLoaded } = usePublicSignupEnabled();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (hasLegalDocuments && !acceptedTerms) {
      toast.error(t`You must accept the terms to continue`);
      return;
    }
    try {
      const response = await signup(email, password);
      if (response?.success) {
        setIsSignupComplete(true);
        onSignupComplete?.();
        toast.success(t`Account created successfully!`, {
          description:
            response.message ||
            t`Please check your email to confirm your account.`,
        });
      }
    } catch (error) {
      toast.error(t`Signup failed`, {
        description:
          error instanceof Error
            ? t(error.message)
            : t`An unexpected error occurred`,
      });
    }
  };

  const loginLink = (
    <p className="text-center text-sm text-foreground/80">
      {t`Already have an account?`}{" "}
      <a
        href="/login"
        className="font-semibold text-foreground underline underline-offset-4"
      >
        {t`Log in`}
      </a>
    </p>
  );

  if (isManifestLoaded && !publicSignupEnabled) {
    return (
      <div className={cn("flex flex-col gap-6", className)} {...props}>
        <AuthHeading
          title={t`Signup by invitation only`}
          description={t`Public signup is disabled. Ask an existing user to invite you to their team.`}
        />
        {loginLink}
      </div>
    );
  }

  if (isSignupComplete) {
    return (
      <div className={cn("flex flex-col gap-6", className)} {...props}>
        <AuthHeading
          title={t`Check your email`}
          description={
            <>
              {t`We've sent a confirmation link to`}{" "}
              <strong className="font-semibold text-foreground">{email}</strong>
            </>
          }
        />
        <p className="text-sm text-foreground/80">
          {t`Please check your email and click the confirmation link to activate your account.`}
        </p>
        <ResendConfirmationButton email={email} cooldownOnMount />
        {loginLink}
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <AuthHeading
        title={t`Sign up`}
        description={t`Enter your email below to create your account.`}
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
            required
            className="h-11 border-input px-3"
            value={email}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setEmail(e.target.value)
            }
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="password">{t`Password`}</Label>
          <PasswordInput
            name="password"
            autoComplete="new-password"
            required
            className="h-11 border-input px-3"
            value={password}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setPassword(e.target.value)
            }
          />
        </div>
        {hasLegalDocuments && (
          <div className="flex items-start gap-2">
            <Checkbox
              id="terms"
              checked={acceptedTerms}
              onCheckedChange={(checked) => setAcceptedTerms(checked === true)}
            />
            <label
              htmlFor="terms"
              className="cursor-pointer text-[13px] leading-snug text-foreground/80"
            >
              {t`I agree to the`}{" "}
              {hasTermsOfUse && (
                <a
                  href={termsOfUseUrls[0]}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline underline-offset-4"
                >
                  {t`Terms of Use`}
                </a>
              )}
              {hasTermsOfUse && hasPrivacyPolicy && ` ${t`and`} `}
              {hasPrivacyPolicy && (
                <a
                  href={privacyPolicyUrls[0]}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline underline-offset-4"
                >
                  {t`Privacy Policy`}
                </a>
              )}
            </label>
          </div>
        )}
        <Button
          type="submit"
          size="lg"
          className="h-11 w-full"
          disabled={hasLegalDocuments && !acceptedTerms}
        >
          {t`Sign up`}
        </Button>
      </form>
      {loginLink}
    </div>
  );
}
