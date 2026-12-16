import { T } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  DownloadIcon,
  GlobeIcon,
  LaptopIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TerminalIcon,
} from "lucide-react";
import type { SetupLinks } from "../cloud/connectServer";
import { T3Wordmark } from "./T3Wordmark";
import { DefaultServiceSignIn, downloadPlatforms } from "./settings/ConnectManagement";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

function ConnectWorkspacePreview({ host }: { readonly host: string }) {
  return (
    <section aria-hidden className="mt-10 w-full max-w-4xl text-start sm:mt-14">
      <div className="overflow-hidden rounded-2xl border border-border/80 bg-card shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-border/70 bg-muted/40 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full bg-border" />
              <span className="size-2.5 rounded-full bg-border" />
              <span className="size-2.5 rounded-full bg-border" />
            </div>
            <span className="truncate font-mono text-xs text-muted-foreground">{host}</span>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-2xs font-medium text-foreground">
            <span className="size-1.5 rounded-full bg-success" />
            <T>Online</T>
          </span>
        </div>

        <div className="grid sm:grid-cols-[210px_1fr]">
          <aside className="hidden flex-col border-r border-border/70 bg-muted/20 p-3 sm:flex">
            <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground">
              <LaptopIcon className="size-3.5" />
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example host name in decorative preview */}
              <span>MacBook Pro</span>
            </div>
            <div className="mt-2 space-y-1 font-mono text-xs">
              <div className="flex items-center justify-between rounded-md bg-accent/80 px-2.5 py-1.5 font-medium text-foreground">
                <span className="truncate">feat/connect-ui</span>
                <span className="size-1.5 shrink-0 rounded-full bg-success" />
              </div>
              <div className="truncate rounded-md px-2.5 py-1.5 text-muted-foreground">
                fix/tunnel-retry
              </div>
              <div className="truncate rounded-md px-2.5 py-1.5 text-muted-foreground">
                chore/release-notes
              </div>
            </div>
          </aside>

          <div className="flex min-w-0 flex-col justify-between gap-4 p-4 sm:p-5">
            <div className="min-w-0 space-y-3">
              <div className="rounded-xl bg-muted/50 px-3.5 py-2.5 text-xs leading-relaxed text-foreground sm:text-sm">
                <T>Verify the tunnel reconnect path and run the test suite.</T>
              </div>

              <div className="space-y-2.5 rounded-xl border border-border/70 bg-background/70 p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-muted-foreground">
                    <TerminalIcon className="size-3.5 shrink-0 text-primary" />
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example CLI command in decorative preview */}
                    <span className="truncate">vp test run tunnel.test.ts</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs font-medium text-success">
                    <CheckIcon className="size-3" />
                    12/12
                  </span>
                </div>
                <div className="space-y-1 border-t border-border/60 pt-2.5 font-mono text-2xs leading-relaxed">
                  <div className="truncate text-muted-foreground">src/connection/tunnel.ts</div>
                  <div className="truncate rounded bg-success/10 px-2 py-0.5 text-success">
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example code diff line in decorative preview */}
                    + await reconnectWithBackoff(session, proofKey);
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <LaptopIcon className="size-3.5" />
                <T>Agents run on your computer</T>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <SmartphoneIcon className="size-3.5" />
                <T>Live in any browser</T>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ConnectHighlights() {
  return (
    <section className="mt-6 grid w-full max-w-4xl gap-4 text-start sm:mt-8 sm:grid-cols-3">
      <div className="rounded-xl border border-border/70 bg-card/70 p-5">
        <div className="inline-flex size-8 items-center justify-center rounded-lg border border-border/70 bg-background text-foreground">
          <LaptopIcon className="size-4" aria-hidden />
        </div>
        <h2 className="mt-3.5 text-sm font-semibold text-foreground">
          <T>Runs on your computer</T>
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <T>Repositories, credentials, and coding agents stay on your own machine.</T>
        </p>
      </div>

      <div className="rounded-xl border border-border/70 bg-card/70 p-5">
        <div className="inline-flex size-8 items-center justify-center rounded-lg border border-border/70 bg-background text-foreground">
          <SmartphoneIcon className="size-4" aria-hidden />
        </div>
        <h2 className="mt-3.5 text-sm font-semibold text-foreground">
          <T>Continue anywhere</T>
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <T>
            Check progress, review diffs, and send follow-ups from any desktop or mobile browser.
          </T>
        </p>
      </div>

      <div className="rounded-xl border border-border/70 bg-card/70 p-5">
        <div className="inline-flex size-8 items-center justify-center rounded-lg border border-border/70 bg-background text-foreground">
          <ShieldCheckIcon className="size-4" aria-hidden />
        </div>
        <h2 className="mt-3.5 text-sm font-semibold text-foreground">
          <T>Private by default</T>
        </h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <T>
            Protected by your Connect service with signed host identity and per-device approval.
          </T>
        </p>
      </div>
    </section>
  );
}

export function ConnectWelcome({
  origin,
  links,
  download,
  signIn,
  hasHost,
}: {
  readonly origin: string;
  readonly links: SetupLinks | undefined;
  readonly download: boolean;
  readonly signIn: boolean;
  readonly hasHost: boolean;
}) {
  const host = new URL(origin).host;
  const hasDownloads = Boolean(links?.stable || links?.desktop);

  return (
    <div className="h-full overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="relative flex min-h-full flex-col">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-gradient-to-b from-primary/[0.045] via-primary/[0.015] to-transparent dark:from-primary/[0.09] dark:via-primary/[0.03]"
        />

        <header className="sticky top-0 z-20 border-b border-border/60 bg-background/80 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-5 sm:px-8">
            <a
              href="/"
              className="flex items-center gap-2 text-base font-semibold tracking-tight"
              aria-label="Kode"
            >
              <T3Wordmark className="h-4 w-auto" aria-hidden />
              <span>Kode</span>
              <span className="hidden text-border sm:inline" aria-hidden>
                /
              </span>
              <span className="hidden text-sm font-normal text-muted-foreground sm:inline">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
                Connect
              </span>
            </a>

            <nav className="flex items-center gap-1 sm:gap-5">
              {hasDownloads ? (
                <a
                  href="/download"
                  aria-current={download ? "page" : undefined}
                  className={
                    download
                      ? "rounded-md px-2 py-1.5 text-sm font-medium text-foreground"
                      : "rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                  }
                >
                  <T>Download</T>
                </a>
              ) : null}
              {links?.guide ? (
                <a
                  href={links.guide}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                >
                  <BookOpenIcon className="size-3.5" aria-hidden />
                  <T>Setup guide</T>
                </a>
              ) : null}
              {links?.deployment ? (
                <a
                  href={links.deployment}
                  target="_blank"
                  rel="noreferrer"
                  className="hidden items-center gap-1 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground md:inline-flex"
                >
                  <T>Self-host</T>
                  <ArrowUpRightIcon className="size-3.5" aria-hidden />
                </a>
              ) : null}
              {!signIn ? (
                <div className="hidden sm:block">
                  <Button
                    render={<a href="/app" />}
                    size="sm"
                    variant={download ? "default" : "outline"}
                  >
                    <T>Open Web App</T>
                  </Button>
                </div>
              ) : null}
            </nav>
          </div>
        </header>

        <main className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col items-center px-5 pt-12 pb-14 text-center sm:px-8 sm:pt-16 sm:pb-20">
          {download ? (
            <>
              <Badge variant="outline" size="lg">
                <DownloadIcon aria-hidden />
                <T>Desktop app</T>
              </Badge>
              <h1 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
                <T>Download Kode</T>
              </h1>
              <p className="mt-3 max-w-lg text-sm leading-relaxed text-balance text-muted-foreground sm:text-base">
                <T>
                  Install Kode on the computer where your coding agents run, then sign in to connect
                  from any browser.
                </T>
              </p>
              {!links?.stable ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {links?.desktop ? <T>Stable release unavailable</T> : <T>Unavailable</T>}
                </p>
              ) : null}
              <div
                className={
                  links?.stable && links.desktop
                    ? "mt-8 grid w-full max-w-2xl gap-5 text-start sm:grid-cols-2"
                    : "mt-8 w-full max-w-md text-start"
                }
              >
                {links?.stable ? <Downloads builds={links.stable} stable /> : null}
                {links?.desktop ? <Downloads builds={links.desktop} /> : null}
              </div>
              <div className="mt-8 flex flex-wrap justify-center gap-3">
                <Button render={<a href="/app" />} size="xl">
                  <T>Open Web App</T>
                  <ArrowRightIcon aria-hidden />
                </Button>
                <Button render={<a href="/connect-services" />} size="xl" variant="outline">
                  <SlidersHorizontalIcon aria-hidden />
                  <T>Other connection options</T>
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-xs text-muted-foreground shadow-xs/5">
                <span className="size-1.5 rounded-full bg-success" aria-hidden />
                <bdi className="font-mono text-2xs text-foreground/80 select-text">{host}</bdi>
              </div>
              <h1 className="mt-5 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
                <T>Kode Connect</T>
              </h1>
              <p className="mt-4 max-w-lg text-base leading-relaxed text-balance text-muted-foreground sm:text-lg">
                <T>
                  Continue your coding sessions in any browser. Your agents keep running on your
                  computer.
                </T>
              </p>
              <div className="mt-7 flex flex-wrap justify-center gap-3">
                {signIn ? (
                  <DefaultServiceSignIn prominent origin={origin} />
                ) : (
                  <Button render={<a href="/app" />} size="xl">
                    {hasHost ? <T>Open workspace</T> : <T>Connect a computer</T>}
                    <ArrowRightIcon aria-hidden />
                  </Button>
                )}
                {hasDownloads ? (
                  <Button render={<a href="/download" />} size="xl" variant="outline">
                    <DownloadIcon aria-hidden />
                    <T>Download Kode</T>
                  </Button>
                ) : null}
              </div>
              <div className="mt-3">
                <Button
                  render={<a href="/connect-services" />}
                  size="sm-touch"
                  variant="ghost-muted"
                >
                  <SlidersHorizontalIcon aria-hidden />
                  <T>Other connection options</T>
                </Button>
              </div>

              <ConnectWorkspacePreview host={host} />
              <ConnectHighlights />
            </>
          )}
        </main>

        <footer className="border-t border-border/60">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-x-6 gap-y-2 px-5 py-5 text-xs text-muted-foreground sm:justify-between sm:px-8 sm:py-6">
            <span className="flex min-w-0 items-center gap-2">
              <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
              <bdi className="wrap-anywhere select-text">{host}</bdi>
            </span>
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
              {links?.guide ? (
                <a
                  href={links.guide}
                  target="_blank"
                  rel="noreferrer"
                  className="py-1 transition-colors hover:text-foreground"
                >
                  <T>Setup guide</T>
                </a>
              ) : null}
              <a href="/connect-services" className="py-1 transition-colors hover:text-foreground">
                <T>Other connection options</T>
              </a>
              {links?.deployment ? (
                <a
                  href={links.deployment}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 py-1 transition-colors hover:text-foreground"
                >
                  <T>Host your own Connect service</T>
                  <ArrowUpRightIcon className="size-3.5" aria-hidden />
                </a>
              ) : null}
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

function Downloads({
  builds,
  stable = false,
}: {
  readonly builds: NonNullable<SetupLinks["desktop"]>;
  readonly stable?: boolean;
}) {
  return (
    <section className="rounded-2xl border border-border/80 bg-card p-5 shadow-xs/5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {stable ? <T>Stable (recommended)</T> : <T>Nightly (early access)</T>}
        </h2>
        {!builds.versions ? (
          <Badge variant={stable ? "info" : "secondary"} size="sm">
            {builds.version}
          </Badge>
        ) : null}
      </div>
      <ul className="mt-3 divide-y divide-border/60">
        {downloadPlatforms.map(([label, key]) => (
          <li key={key} className="py-1 first:pt-0 last:pb-0">
            {builds[key] ? (
              <a
                href={builds[key]}
                rel="noreferrer"
                className="group -mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-sm transition-colors hover:bg-accent/60"
              >
                <span className="min-w-0">
                  <span className="block font-medium text-foreground group-hover:text-primary">
                    {label}
                  </span>
                  {builds.versions?.[key] ? (
                    <span className="block font-mono text-xs text-muted-foreground tabular-nums">
                      {builds.versions[key]}
                    </span>
                  ) : null}
                </span>
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background text-muted-foreground transition-colors group-hover:border-primary/40 group-hover:text-primary">
                  <DownloadIcon aria-hidden className="size-4" />
                </span>
              </a>
            ) : (
              <div className="flex items-center justify-between gap-2 py-2.5 text-sm text-muted-foreground">
                <span>{label}</span>
                <span className="text-xs">
                  <T>Unavailable</T>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
