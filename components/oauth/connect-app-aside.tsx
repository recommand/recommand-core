import { AuthAsideCard } from "@core/components/auth-layout";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@core/components/ui/tooltip";
import { useTranslation } from "@core/hooks/use-translation";
import { Power, UserRound } from "lucide-react";
import type { FunctionComponent, ReactNode } from "react";

type Props = {
  appName: string;
  connectsTo: ("api" | "mcp")[];
  /** Whether the app could reach more than the teams the user picks: it asks for global permissions. */
  reachesAccount?: boolean;
};

const Assurance: FunctionComponent<{ description: string; icon: ReactNode; title: string }> = ({ description, icon, title }) => (
  <li className="flex items-start gap-3">
    <span className="flex size-6 shrink-0 items-center justify-center border border-sidebar-border-strong bg-sidebar-accent text-sidebar-primary [&>svg]:size-3">
      {icon}
    </span>

    <div className="flex flex-col gap-1 pt-0.5">
      <span className="text-sm font-semibold text-sidebar-accent-foreground">{title}</span>

      <span className="text-[13px] text-sidebar-muted-foreground">{description}</span>
    </div>
  </li>
);

/** What connecting an app means, beside the consent screen. Everything here is also on the screen itself or in the account. */
export const ConnectAppAside: FunctionComponent<Props> = ({ appName, connectsTo, reachesAccount = false }) => {
  const { t } = useTranslation();

  return (
    <AuthAsideCard title={t`Connecting an app`}>
      <div className="flex items-center gap-3 py-2" aria-hidden>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger
              render={
                <div className="flex min-w-0 items-center gap-2.5 border border-sidebar-border-strong bg-sidebar-accent py-2.5 pr-3.5 pl-2.5" />
              }
            >
              <span className="flex size-7 shrink-0 items-center justify-center bg-sidebar-accent-foreground text-[15px] font-semibold text-sidebar">
                {appName.charAt(0).toUpperCase()}
              </span>

              <span className="truncate text-sm font-semibold text-sidebar-accent-foreground">{appName}</span>
            </TooltipTrigger>
            <TooltipContent>{appName}</TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <div className="flex min-w-14 grow items-center gap-1.5">
          <span className="h-px grow border-t border-dashed border-sidebar-border-strong" />

          <span className="shrink-0 border border-sidebar-border-strong px-1.5 py-px font-mono text-micro tracking-wide text-sidebar-primary">
            {connectsTo.map((target) => (target === "mcp" ? "MCP" : "API")).join(" · ")}
          </span>

          <span className="h-px grow border-t border-dashed border-sidebar-border-strong" />
        </div>

        <div className="flex shrink-0 items-center gap-2.5 bg-sidebar-primary py-2.5 pr-3.5 pl-2.5">
          <span className="flex size-7 items-center justify-center bg-sidebar">
            <span className="size-2 rounded-full bg-sidebar-primary" />
          </span>

          <span className="text-sm font-semibold whitespace-nowrap text-sidebar-primary-foreground">
            {reachesAccount ? t`Your account` : t`Your teams`}
          </span>
        </div>
      </div>

      <ul className="flex flex-col gap-6">
        <Assurance
          description={reachesAccount ? t`Only with the permissions you pick` : t`Only in the teams you pick`}
          icon={<UserRound strokeWidth={2.25} />}
          title={t`The app acts as you`}
        />

        <Assurance
          description={t`Under Account → Connected apps`}
          icon={<Power strokeWidth={2.25} />}
          title={t`Disconnect any time`}
        />
      </ul>
    </AuthAsideCard>
  );
};
