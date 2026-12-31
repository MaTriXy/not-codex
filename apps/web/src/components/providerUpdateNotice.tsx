import { cn } from "~/lib/utils";
import {
  formatProviderUpdateVersions,
  type ProviderUpdateCandidate,
} from "./ProviderUpdateLaunchNotification.logic";
import type { ThreadToastData } from "./ui/toast";

/**
 * One line for each provider with its current and new version. These are spans
 * because the toast draws its description inside a paragraph.
 */
export function ProviderUpdateVersionList({
  providers,
  className,
}: {
  readonly providers: ReadonlyArray<ProviderUpdateCandidate>;
  readonly className?: string;
}) {
  return (
    <span className={cn("block min-w-0 text-muted-foreground", className)}>
      {providers.map((provider) => (
        <span key={provider.instanceId} className="block wrap-break-word">
          {formatProviderUpdateVersions(provider)}
        </span>
      ))}
    </span>
  );
}

export function ProviderUpdateLaterHint() {
  return <span className="mt-1 block text-xs">Later or closing this hides it for 1 day.</span>;
}

/** The buttons every update notice shares, shown before its main action. */
export function providerUpdateNoticeActions(input: {
  readonly updateCount: number;
  readonly onLater: () => void;
  readonly onSkip: () => void;
  readonly onSettings?: () => void;
}): Pick<ThreadToastData, "additionalActions" | "secondaryActionProps" | "secondaryActionVariant"> {
  return {
    additionalActions: [
      {
        id: "skip",
        props: {
          children: input.updateCount === 1 ? "Skip this version" : "Skip these versions",
          onClick: input.onSkip,
        },
      },
      ...(input.onSettings
        ? [{ id: "settings", props: { children: "Settings", onClick: input.onSettings } }]
        : []),
    ],
    secondaryActionProps: { children: "Later", onClick: input.onLater },
    secondaryActionVariant: "outline",
  };
}
