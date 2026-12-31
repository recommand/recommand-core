import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@core/components/ui/alert-dialog";
import { Button } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { useUserStore } from "@core/lib/user-store";
import { appIdentity } from "@recommand/lib/app-identity-client";
import { Copy, Download } from "lucide-react";
import type { FunctionComponent } from "react";

/**
 * Shows new recovery codes, which can't be shown again. So it only closes with its button, not with
 * Escape or a click beside it.
 */
export const RecoveryCodesDialog: FunctionComponent<{ codes: string[] | null; onSaved: () => void }> = ({ codes, onSaved }) => {
  const { t } = useTranslation();
  const hasPassword = useUserStore((state) => state.hasPassword);
  const text = (codes ?? []).join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t`Recovery codes copied to clipboard`);
    } catch {
      toast.error(t`Failed to copy the recovery codes`);
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${appIdentity.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-recovery-codes.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <AlertDialog open={codes !== null}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Save your recovery codes`}</AlertDialogTitle>
          <AlertDialogDescription>
            {hasPassword
              ? t`With one of these codes you can log in when you lose your device. Each code works once. Keep them somewhere safe, such as a password manager: they are shown only now.`
              : t`If you lose your passkey, choose "Forgot your password?" on the login page to set a password, then log in with that and one of these codes. Each code works once. Keep them somewhere safe: they are shown only now.`}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-lg bg-muted p-4 font-mono text-sm sm:grid-cols-2">
          {(codes ?? []).map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>

        <div className="flex gap-2">
          <Button onClick={copy} size="sm" variant="outline">
            <Copy className="size-3.5" />
            {t`Copy`}
          </Button>

          <Button onClick={download} size="sm" variant="outline">
            <Download className="size-3.5" />
            {t`Download`}
          </Button>
        </div>

        <AlertDialogFooter>
          <Button onClick={onSaved}>{t`I saved these codes`}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
