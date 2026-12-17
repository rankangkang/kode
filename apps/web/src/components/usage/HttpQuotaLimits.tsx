import type { HttpQuotaAccount, HttpQuotaWindow } from "@t3tools/contracts";
import { collectHttpQuotaSources, safeHttpUrl } from "@t3tools/shared/usageLimits";
import { formatResetsIn, httpQuotaDisplay } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GlobeIcon } from "lucide-react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

function quotaBarTone(remainingPercent: number | null) {
  if (remainingPercent === null) return "bg-foreground/75";
  if (remainingPercent <= 10) return "bg-error";
  if (remainingPercent <= 30) return "bg-warning";
  return "bg-foreground/75";
}

function HttpQuotaWindowRow({
  window,
  now,
  showUsed,
}: {
  readonly window: HttpQuotaWindow;
  readonly now: number;
  readonly showUsed: boolean;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const display = httpQuotaDisplay(window, showUsed, locale, m);
  const reset = formatResetsIn(window, now, m);
  const percent = display.percent;
  const hasProgress = percent !== null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-foreground">{window.label}</span>
        {hasProgress ? (
          <span className="flex shrink-0 items-baseline gap-1.5">
            <span className="text-xl leading-none font-semibold text-foreground tabular-nums">
              {percent}%
            </span>
            <span className="text-xs text-muted-foreground">
              {showUsed ? (
                <T context="consumed usage percentage">used</T>
              ) : (
                <T context="remaining usage percentage">left</T>
              )}
            </span>
          </span>
        ) : display.status ? (
          <span className="w-fit shrink-0 rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
            {display.status}
          </span>
        ) : null}
      </div>
      {hasProgress ? (
        <>
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", quotaBarTone(display.remainingPercent))}
              style={{ width: `${Math.max(0, Math.min(100, percent ?? 0))}%` }}
            />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 tabular-nums">
              {display.amountValue ? (
                <span className="text-base font-medium text-foreground">{display.amountValue}</span>
              ) : null}
              {display.amountValue && display.amountDetail ? (
                <span
                  aria-hidden
                  className="hidden h-3 w-px self-center bg-border sm:inline-block"
                />
              ) : null}
              {display.amountDetail ? (
                <span className="text-sm text-muted-foreground">{display.amountDetail}</span>
              ) : null}
            </div>
            {reset ? (
              <span className="ms-auto text-xs text-muted-foreground tabular-nums">{reset}</span>
            ) : null}
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 tabular-nums">
            {display.amountValue ? (
              <span className="text-base font-medium text-foreground">{display.amountValue}</span>
            ) : null}
            {display.amountDetail ? (
              <span className="text-sm text-muted-foreground">{display.amountDetail}</span>
            ) : null}
          </div>
          {reset ? (
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">{reset}</span>
          ) : null}
        </div>
      )}
      {hasProgress && display.status ? (
        <span className="w-fit rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
          {display.status}
        </span>
      ) : null}
      {window.description ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{window.description}</p>
      ) : null}
    </div>
  );
}

function HttpQuotaAccountCard({
  account,
  now,
  showUsed,
}: {
  readonly account: HttpQuotaAccount;
  readonly now: number;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const externalUrl = safeHttpUrl(account.externalUrl);
  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="text-sm font-medium text-foreground">{account.label}</h3>
          {account.subtitle ? (
            <span className="text-xs break-words text-muted-foreground">{account.subtitle}</span>
          ) : null}
        </div>
        {externalUrl ? (
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void ensureLocalApi().shell.openExternal(externalUrl)}
          >
            {gt`Manage usage`}
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-4 border-t border-border/50 px-4 py-4">
        {account.windows.map((window) => (
          <HttpQuotaWindowRow key={window.id} window={window} now={now} showUsed={showUsed} />
        ))}
      </div>
    </div>
  );
}

export function HttpQuotaSourceSection({
  source,
  now,
  showUsed,
}: {
  readonly source: ReturnType<typeof collectHttpQuotaSources>[number];
  readonly now: number;
  readonly showUsed: boolean;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/70">
          <GlobeIcon className="size-3.5 text-foreground/70" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-medium text-foreground">{source.label}</h2>
      </div>
      <div className="flex flex-col gap-4">
        {source.quotaAccounts?.map((account) => (
          <HttpQuotaAccountCard key={account.id} account={account} now={now} showUsed={showUsed} />
        ))}
      </div>
    </section>
  );
}
