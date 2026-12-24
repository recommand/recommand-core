import { FormDialog } from "@core/components/form-dialog";
import { Section } from "@core/components/section";
import { Button } from "@core/components/ui/button";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { toast } from "@core/components/ui/sonner";
import { useDateFormat } from "@core/hooks/use-date-format";
import { useTranslation } from "@core/hooks/use-translation";
import { isOwnTeam, useTeams } from "@core/hooks/user";
import { useUserStore } from "@core/lib/user-store";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { type FunctionComponent, type ReactNode, useEffect, useState } from "react";
import { AddPasskeyDialog } from "./add-passkey-dialog";
import { AddTotpDialog } from "./add-totp-dialog";
import { RecoveryCodesDialog } from "./recovery-codes-dialog";
import { type SecondFactor, twoFactorClient, type TwoFactorState } from "./types";
import { useConfirmation } from "./use-confirmation";

type FactorType = "passkey" | "totp";

const MAX_NAMED_TEAMS = 3;

const Row: FunctionComponent<{ action?: ReactNode; children: ReactNode; description: ReactNode; title: ReactNode }> = ({
  action,
  children,
  description,
  title,
}) => (
  <div className="flex flex-col gap-3 border-t pt-4">
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="text-sm">{title}</h3>
        <p className="text-xs text-pretty text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
    {children}
  </div>
);

/**
 * The user's passkeys, authenticator apps and recovery codes: the second factors they log in with. Shown
 * on the account page, and in a team that requires them to a user who has none.
 */
export const TwoFactorSection: FunctionComponent = () => {
  const { t } = useTranslation();
  const { format, formatDateTime } = useDateFormat();
  const teams = useTeams();
  const fetchUser = useUserStore((store) => store.fetchUser);
  const hasPassword = useUserStore((store) => store.hasPassword);
  // Null until it has loaded, so the section doesn't claim that two-factor authentication is off
  const [state, setState] = useState<TwoFactorState | null>(null);
  const [adding, setAdding] = useState<FactorType | null>(null);
  const [removing, setRemoving] = useState<{ factor: SecondFactor; type: FactorType } | null>(null);
  const [isRemoveOpen, setIsRemoveOpen] = useState(false);
  const [isRegenerateOpen, setIsRegenerateOpen] = useState(false);
  const confirmationMethods = state?.confirmationMethods ?? [];
  const confirmation = useConfirmation(confirmationMethods);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const load = async () => {
    try {
      const response = await twoFactorClient.account["two-factor"].$get();
      const data = await response.json();
      if (data.success) {
        setState({
          confirmationMethods: data.confirmationMethods,
          passkeys: data.passkeys,
          recoveryCodesLeft: data.recoveryCodesLeft,
          totpAuthenticators: data.totpAuthenticators,
        });
      } else {
        toast.error(stringifyActionFailure(data.errors));
      }
    } catch {
      toast.error(t`Failed to load two-factor authentication`);
    }
  };

  // Again once the user has a password, which they can then confirm with
  useEffect(() => {
    load();
  }, [hasPassword]);

  // The rest of the app follows whether two-factor authentication is on, such as a team that requires it
  const refreshUser = () => fetchUser().catch((error) => console.error("Failed to refresh the user", error));

  const handleAdded = async (codes: string[] | null) => {
    await load();
    // With new recovery codes, the user is refreshed once those are saved: until then this has to stay on the page
    if (codes) {
      setRecoveryCodes(codes);
    } else {
      await refreshUser();
    }
  };

  const remove = async () => {
    if (!removing) {
      return false;
    }

    const { factor, type } = removing;
    const json = { confirmation: await confirmation.confirm() };
    const response =
      type === "totp"
        ? await twoFactorClient.account["two-factor"].totp[":authenticatorId"].remove.$post({
            json,
            param: { authenticatorId: factor.id },
          })
        : await twoFactorClient.account.passkeys[":passkeyId"].remove.$post({ json, param: { passkeyId: factor.id } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    toast.success(type === "totp" ? t`Authenticator app removed` : t`Passkey removed`);
    await load();
    await refreshUser();
  };

  const regenerate = async () => {
    const response = await twoFactorClient.account["two-factor"]["recovery-codes"].$post({ json: { confirmation: await confirmation.confirm() } });
    const data = await response.json();
    if (!data.success) {
      throw new Error(stringifyActionFailure(data.errors));
    }

    await load();
    setRecoveryCodes(data.recoveryCodes);
  };

  const factorCount = state ? state.passkeys.length + state.totpAuthenticators.length : 0;
  // Without a password, the last passkey is the only way to log in
  const isOnlyLogin = (type: FactorType) => type === "passkey" && !hasPassword && state?.passkeys.length === 1;
  // An admin's teams are everyone's, so their own come first and only a few are named
  const requiringTeams = teams
    .filter((team) => team.requireTwoFactor)
    .toSorted((a, b) => Number(isOwnTeam(b)) - Number(isOwnTeam(a)));
  // One more than the maximum is named too, so the rest is always several
  const namedTeams = requiringTeams.length > MAX_NAMED_TEAMS + 1 ? requiringTeams.slice(0, MAX_NAMED_TEAMS) : requiringTeams;
  const requiringTeamNames = [
    ...namedTeams.map((team) => team.name),
    ...(requiringTeams.length > namedTeams.length ? [t`${requiringTeams.length - namedTeams.length} other teams`] : []),
  ];

  const renderFactors = (type: FactorType, factors: SecondFactor[]) =>
    factors.length > 0 ? (
      <ul className="flex flex-col divide-y rounded-md border">
        {factors.map((factor) => (
          <li className="flex items-center justify-between gap-3 px-3 py-2" key={factor.id}>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-sm">{factor.name}</span>
              <span className="text-xs text-muted-foreground">
                {t`Added ${format(factor.createdAt, "date")}`} ·{" "}
                {factor.lastUsedAt ? t`Last used ${formatDateTime(factor.lastUsedAt)}` : t`Never used`}
              </span>
            </div>
            <Button
              aria-label={t`Remove ${factor.name}`}
              disabled={isOnlyLogin(type)}
              onClick={() => {
                setRemoving({ factor, type });
                setIsRemoveOpen(true);
              }}
              size="sm"
              variant="ghost-destructive"
            >
              {t`Remove`}
            </Button>
          </li>
        ))}
      </ul>
    ) : null;

  return (
    <Section
      action={
        state ? (
          factorCount > 0 ? (
            <StatusLabel tone="positive">{t`On`}</StatusLabel>
          ) : (
            <StatusLabel shape="outline">{t`Off`}</StatusLabel>
          )
        ) : undefined
      }
      description={
        hasPassword
          ? t`Once you add a passkey or an authenticator app, your password alone is no longer enough to log in.`
          : t`You log in with a passkey, which counts as two factors: your device, and your fingerprint, face or PIN.`
      }
      title={t`Two-factor authentication`}
    >
      {state ? (
        <>
          <Row
            action={
              <Button disabled={!browserSupportsWebAuthn()} onClick={() => setAdding("passkey")} size="sm" variant="outline">
                {t`Add passkey`}
              </Button>
            }
            description={
              browserSupportsWebAuthn()
                ? t`Log in with your fingerprint, face, device PIN or security key, without your password`
                : t`This browser doesn't support passkeys`
            }
            title={t`Passkeys`}
          >
            {renderFactors("passkey", state.passkeys)}
            {isOnlyLogin("passkey") ? (
              <p className="text-xs text-pretty text-muted-foreground">
                {t`This is the only way you log in. To remove it, first add another passkey or set a password.`}
              </p>
            ) : null}
          </Row>

          <Row
            action={
              <Button onClick={() => setAdding("totp")} size="sm" variant="outline">
                {t`Add app`}
              </Button>
            }
            description={t`Enter a code from an app on your phone or computer after your password`}
            title={t`Authenticator apps`}
          >
            {renderFactors("totp", state.totpAuthenticators)}
          </Row>

          {factorCount > 0 ? (
            <Row
              action={
                <Button onClick={() => setIsRegenerateOpen(true)} size="sm" variant="outline">
                  {t`Make new codes`}
                </Button>
              }
              description={
                state.recoveryCodesLeft === 1
                  ? t`1 code left to log in with when you lose your device`
                  : t`${state.recoveryCodesLeft} codes left to log in with when you lose your device`
              }
              title={t`Recovery codes`}
            >
              {null}
            </Row>
          ) : null}
        </>
      ) : null}

      <AddPasskeyDialog
        confirmationMethods={confirmationMethods}
        onAdded={handleAdded}
        onOpenChange={(open) => setAdding(open ? "passkey" : null)}
        open={adding === "passkey"}
      />

      <AddTotpDialog
        confirmationMethods={confirmationMethods}
        onAdded={handleAdded}
        onOpenChange={(open) => setAdding(open ? "totp" : null)}
        open={adding === "totp"}
      />

      <FormDialog
        canSubmit={confirmation.isFilled}
        description={
          factorCount > 1
            ? t`You can no longer log in with ${removing?.factor.name ?? ""}.`
            : t`This turns off two-factor authentication: your password alone is enough to log in again, and your recovery codes stop working.`
        }
        onClosed={confirmation.reset}
        onOpenChange={setIsRemoveOpen}
        onSubmit={remove}
        open={isRemoveOpen}
        size="sm"
        submitLabel={t`Remove`}
        submitVariant="destructive-solid"
        title={removing?.type === "totp" ? t`Remove authenticator app` : t`Remove passkey`}
      >
        <p className="text-sm text-muted-foreground">{t`Every other browser signed in to your account will be signed out.`}</p>
        {factorCount <= 1 && requiringTeamNames.length > 0 ? (
          <p className="text-sm text-warning-foreground">
            {t`You lose access to ${requiringTeamNames.join(", ")} until you turn it on again, because it is required there.`}
          </p>
        ) : null}
        {confirmation.field}
      </FormDialog>

      <FormDialog
        canSubmit={confirmation.isFilled}
        description={t`You get 10 new recovery codes. The ones you have now stop working.`}
        onClosed={confirmation.reset}
        onOpenChange={setIsRegenerateOpen}
        onSubmit={regenerate}
        open={isRegenerateOpen}
        size="sm"
        submitLabel={t`Make new codes`}
        title={t`Make new recovery codes`}
      >
        {confirmation.field}
      </FormDialog>

      <RecoveryCodesDialog
        codes={recoveryCodes}
        onSaved={() => {
          setRecoveryCodes(null);
          refreshUser();
        }}
      />
    </Section>
  );
};
