import { type LimitPace, usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { T, Var, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { PaceIcon } from "./UsageLimits";

export function UsageWindowCard({
  label,
  remainingPercent,
  headline,
  pace,
  now,
  refill,
  description,
  children,
}: {
  readonly label?: string | null;
  readonly remainingPercent?: number | null;
  readonly headline?: ReactNode;
  readonly pace?: LimitPace | null;
  readonly now: number;
  readonly refill?: { readonly restoresPercent: number; readonly at: number } | null;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const m = useMessages();
  const hasProgress = remainingPercent !== null && remainingPercent !== undefined;
  const hasBar = children !== null && children !== undefined;
  return (
    <div
      className={cn(
        "grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 p-4",
        hasBar && "md:grid-cols-[11rem_minmax(0,1fr)]",
      )}
    >
      <div className="flex flex-col gap-1">
        {label !== null && label !== undefined && label !== "" ? (
          <span className="text-sm font-medium text-foreground">{label}</span>
        ) : null}
        {hasProgress ? (
          <span className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold text-foreground tabular-nums">
              {usageLimitDisplayPercent(remainingPercent, showUsed)}%
            </span>
            <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              <span>
                {showUsed ? (
                  <T context="consumed usage percentage">used</T>
                ) : (
                  <T context="remaining usage percentage">left</T>
                )}
              </span>
              {pace ? <PaceIcon pace={pace} /> : null}
            </span>
          </span>
        ) : headline ? (
          <span className="flex min-w-0 flex-col gap-0.5 text-lg leading-snug font-semibold text-foreground tabular-nums">
            {headline}
          </span>
        ) : null}
        {refill && hasProgress ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            <T context="usage limit refill">
              <span className="font-medium text-foreground">
                ↻ +<Var>{refill.restoresPercent}</Var>%
              </span>{" "}
              in <Var>{formatDuration(refill.at - now, m)}</Var>
            </T>
          </span>
        ) : null}
      </div>
      {hasBar ? children : null}
      {description ? (
        <div className="text-xs text-muted-foreground md:col-span-2">{description}</div>
      ) : null}
    </div>
  );
}
