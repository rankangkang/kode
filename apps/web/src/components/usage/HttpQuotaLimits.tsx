import type { HttpQuotaAccount, HttpQuotaWindow } from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  paceOf,
  paceRemainingPercent,
  safeHttpUrl,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import {
  formatResetsIn,
  httpQuotaDisplay,
  type HttpQuotaDisplay,
} from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GlobeIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { usePaceMark } from "./UsageLimits";
import { UsageWindowCard } from "./UsageWindowCard";

function quotaAccentColor(remainingPercent: number | null) {
  if (remainingPercent === null) return "var(--foreground)";
  if (remainingPercent <= 10) return "var(--error)";
  if (remainingPercent <= 30) return "var(--warning)";
  return "var(--foreground)";
}

function ManageUsageButton({ url }: { readonly url: string }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

function HttpQuotaBar({
  display,
  reset,
  showUsed,
  timeLeft,
}: {
  readonly display: HttpQuotaDisplay;
  readonly reset: string | null;
  readonly showUsed: boolean;
  readonly timeLeft: number | null;
}) {
  const percent = Math.max(0, Math.min(100, display.percent ?? 0));
  const remaining = Math.max(0, Math.min(100, display.remainingPercent ?? 0));
  const color = quotaAccentColor(display.remainingPercent);
  const showHatch = !showUsed && Boolean(reset) && remaining < 100;
  const hatchPattern = {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
  };
  const [barRef, paceMark] = usePaceMark(
    timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed),
  );
  return (
    <div className="@container/pool min-w-0">
      <div ref={barRef} className="relative h-5 min-w-0 rounded-md @2xl/pool:h-8">
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          <div className="absolute inset-0" style={paceMark?.gap}>
            <div className="absolute inset-0 bg-muted" />
            <div
              className="absolute inset-y-0 left-0 overflow-hidden rounded-md"
              style={{ width: `${percent}%` }}
            >
              <div className="absolute inset-0 opacity-35" style={{ backgroundColor: color }} />
            </div>
            {showHatch ? (
              <div
                className="absolute inset-y-0 right-0 opacity-20"
                style={{ width: `${100 - remaining}%`, ...hatchPattern }}
              />
            ) : null}
          </div>
        </div>
        {paceMark ? (
          <span
            aria-hidden
            className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={paceMark.tick}
          />
        ) : null}
        {reset ? (
          <div className="relative flex h-full min-w-0 items-center justify-end px-2">
            <span className="flex min-w-0 items-center overflow-hidden rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs whitespace-nowrap text-foreground tabular-nums">
              {reset}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function HttpQuotaStaticBar({
  detail,
  reset,
}: {
  readonly detail: string | null;
  readonly reset: string | null;
}) {
  return (
    <div className="@container/pool min-w-0">
      <div className="flex h-5 min-w-0 items-center gap-2 overflow-hidden rounded-md border border-dashed border-border px-2 text-2xs text-muted-foreground @2xl/pool:h-8 @2xl/pool:text-xs">
        {detail ? <span className="min-w-0 truncate tabular-nums">{detail}</span> : null}
        {reset ? (
          <span className="ms-auto flex shrink-0 rounded-sm bg-background/85 px-1.5 py-0.5 whitespace-nowrap text-foreground tabular-nums">
            {reset}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function httpQuotaDetails(
  display: HttpQuotaDisplay,
  description: string | undefined,
  hasProgress: boolean,
): ReactNode {
  const parts: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (hasProgress && display.amountValue) {
    parts.push({
      key: "amount",
      node: <span className="font-medium text-foreground tabular-nums">{display.amountValue}</span>,
    });
  }
  if (display.amountDetail) {
    parts.push({
      key: "detail",
      node: <span className="tabular-nums">{display.amountDetail}</span>,
    });
  }
  if (hasProgress && display.status) {
    parts.push({ key: "status", node: <span>{display.status}</span> });
  }
  if (description) {
    parts.push({ key: "description", node: <span>{description}</span> });
  }
  if (parts.length === 0) return null;
  return (
    <span>
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? " · " : null}
          {part.node}
        </Fragment>
      ))}
    </span>
  );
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
  const reset = formatResetsIn(window, now, m, "refill");
  const hasProgress = display.percent !== null;
  const timeLeft = paceRemainingPercent(window, now);
  const remainingPercent =
    display.remainingPercent === null ? null : Math.round(display.remainingPercent);
  const hasStaticBar = Boolean(reset || display.amountDetail);
  const description = httpQuotaDetails(display, window.description, hasProgress);
  const headline =
    !hasProgress && (display.amountValue || display.status) ? (
      <>
        <span>{display.amountValue ?? display.status}</span>
        {display.amountValue && display.status ? (
          <span className="text-xs font-medium text-muted-foreground">{display.status}</span>
        ) : null}
      </>
    ) : null;
  return (
    <UsageWindowCard
      label={window.label}
      remainingPercent={remainingPercent}
      headline={headline}
      pace={hasProgress ? paceOf(window, now) : null}
      now={now}
      description={description}
    >
      {hasProgress ? (
        <HttpQuotaBar display={display} reset={reset} showUsed={showUsed} timeLeft={timeLeft} />
      ) : hasStaticBar ? (
        <HttpQuotaStaticBar detail={display.amountDetail} reset={reset} />
      ) : null}
    </UsageWindowCard>
  );
}

function AccountHeading({
  account,
  externalUrl,
}: {
  readonly account: HttpQuotaAccount;
  readonly externalUrl: string | undefined;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 className="text-sm font-medium text-foreground">{account.label}</h3>
        {account.subtitle ? (
          <span className="text-xs break-words text-muted-foreground">{account.subtitle}</span>
        ) : null}
      </div>
      {externalUrl ? <ManageUsageButton url={externalUrl} /> : null}
    </div>
  );
}

function HttpQuotaAccountGroup({
  account,
  now,
  showUsed,
  showHeading,
  showExternalLink,
}: {
  readonly account: HttpQuotaAccount;
  readonly now: number;
  readonly showUsed: boolean;
  readonly showHeading: boolean;
  readonly showExternalLink: boolean;
}) {
  const externalUrl = safeHttpUrl(account.externalUrl);
  return (
    <div className="flex flex-col gap-3">
      {showHeading ? (
        <AccountHeading
          account={account}
          externalUrl={showExternalLink ? externalUrl : undefined}
        />
      ) : null}
      {account.windows.map((window) => (
        <HttpQuotaWindowRow key={window.id} window={window} now={now} showUsed={showUsed} />
      ))}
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
  const accounts = source.quotaAccounts ?? [];
  const single = accounts.length === 1 ? accounts[0] : undefined;
  const externalUrls = accounts
    .map((account) => safeHttpUrl(account.externalUrl))
    .filter((url): url is string => url !== undefined);
  const sharedUrl =
    single !== undefined
      ? safeHttpUrl(single.externalUrl)
      : externalUrls.length === accounts.length &&
          externalUrls.length > 1 &&
          externalUrls.every((url) => url === externalUrls[0])
        ? externalUrls[0]
        : undefined;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <GlobeIcon className="size-5 shrink-0 text-foreground/70" aria-hidden="true" />
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h2 className="text-sm font-medium text-foreground">{source.label}</h2>
            {single ? (
              <>
                <span aria-hidden className="text-muted-foreground/60">
                  ·
                </span>
                <span className="text-xs text-muted-foreground">{single.label}</span>
                {single.subtitle ? (
                  <>
                    <span aria-hidden className="text-muted-foreground/50">
                      ·
                    </span>
                    <span className="text-xs text-muted-foreground">{single.subtitle}</span>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
        {sharedUrl ? <ManageUsageButton url={sharedUrl} /> : null}
      </div>
      {single ? (
        <HttpQuotaAccountGroup
          account={single}
          now={now}
          showUsed={showUsed}
          showHeading={false}
          showExternalLink={false}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {accounts.map((account) => (
            <HttpQuotaAccountGroup
              key={account.id}
              account={account}
              now={now}
              showUsed={showUsed}
              showHeading
              showExternalLink={!sharedUrl}
            />
          ))}
        </div>
      )}
    </section>
  );
}
