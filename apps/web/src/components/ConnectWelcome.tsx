import { T } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  DownloadIcon,
  GlobeIcon,
  SlidersHorizontalIcon,
  TerminalIcon,
} from "lucide-react";
import type { SetupLinks } from "../cloud/connectServer";
import { T3Wordmark } from "./T3Wordmark";
import { DefaultServiceSignIn, downloadPlatforms } from "./settings/ConnectManagement";
import { Button } from "./ui/button";

function ConnectWorkspacePreview({ host }: { readonly host: string }) {
  return (
    <section aria-hidden className="mt-12 w-full max-w-4xl text-start sm:mt-14">
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="grid sm:grid-cols-[224px_1fr]">
          <aside className="hidden flex-col justify-between border-r border-border/70 bg-muted/25 p-3.5 sm:flex">
            <div>
              <div className="flex items-center justify-between px-2 py-1 text-xs text-muted-foreground">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example host name in decorative preview */}
                <span className="font-medium text-foreground">MacBook Pro</span>
                <span className="size-1.5 rounded-full bg-success" />
              </div>
              <div className="mt-3 space-y-0.5 text-xs">
                <div className="flex items-center justify-between gap-2 rounded-md bg-accent px-2 py-1.5 font-medium text-foreground">
                  <span className="truncate">feat/connect-ui</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    2m
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
                  <span className="truncate">fix/tunnel-retry</span>
                  <span className="shrink-0 font-mono text-2xs tabular-nums">1h</span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
                  <span className="truncate">chore/release-notes</span>
                  <span className="shrink-0 font-mono text-2xs tabular-nums">3h</span>
                </div>
              </div>
            </div>
            <div className="px-2 pt-4 font-mono text-2xs text-muted-foreground/80">{host}</div>
          </aside>

          <div className="flex min-w-0 flex-col justify-between">
            <div className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5 text-xs sm:px-5">
              <span className="truncate font-medium text-foreground">feat/connect-ui</span>
              <span className="truncate font-mono text-2xs text-muted-foreground sm:hidden">
                {host}
              </span>
            </div>

            <div className="min-w-0 space-y-4 p-4 sm:p-6">
              <div className="max-w-xl rounded-lg bg-muted/45 px-3.5 py-2.5 text-xs leading-relaxed text-foreground sm:text-sm">
                <T>Verify the tunnel reconnect path and run the test suite.</T>
              </div>

              <div className="space-y-2 border-l-2 border-border pl-3.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-muted-foreground">
                    <TerminalIcon className="size-3.5 shrink-0" />
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example CLI command in decorative preview */}
                    <span className="truncate">vp test run tunnel.test.ts</span>
                  </span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    12/12
                  </span>
                </div>
                <div className="space-y-0.5 font-mono text-2xs leading-relaxed">
                  <div className="truncate text-muted-foreground">src/connection/tunnel.ts</div>
                  <div className="truncate text-foreground/85">
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- example code diff line in decorative preview */}
                    + await reconnectWithBackoff(session, proofKey);
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-background px-3 py-2 text-xs text-muted-foreground">
                <span className="truncate">
                  <T>Send a follow-up from any browser…</T>
                </span>
                <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <ArrowUpIcon className="size-3.5" />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ConnectHighlights() {
  return (
    <section className="mt-12 w-full max-w-4xl border-t border-border/70 pt-9 text-start sm:mt-16 sm:pt-11">
      <div className="grid gap-8 sm:grid-cols-3 sm:gap-10">
        <div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">01</span>
          <h2 className="mt-2 text-sm font-medium text-foreground">
            <T>Runs on your computer</T>
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            <T>Repositories, credentials, and coding agents stay on your own machine.</T>
          </p>
        </div>

        <div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">02</span>
          <h2 className="mt-2 text-sm font-medium text-foreground">
            <T>Continue anywhere</T>
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            <T>
              Check progress, review diffs, and send follow-ups from any desktop or mobile browser.
            </T>
          </p>
        </div>

        <div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">03</span>
          <h2 className="mt-2 text-sm font-medium text-foreground">
            <T>Private by default</T>
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            <T>
              Protected by your Connect service with signed host identity and per-device approval.
            </T>
          </p>
        </div>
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
      <div className="flex min-h-full flex-col">
        <header className="border-b border-border/60">
          <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-6 sm:px-10">
            <a
              href="/"
              className="flex items-center gap-2 text-base font-semibold tracking-tight"
              aria-label="Kode"
            >
              <T3Wordmark className="h-4 w-auto" aria-hidden />
              <span>Kode</span>
            </a>

            <nav className="flex items-center gap-4 sm:gap-6">
              {hasDownloads ? (
                <a
                  href="/download"
                  aria-current={download ? "page" : undefined}
                  className={
                    download
                      ? "py-1.5 text-sm font-medium text-foreground"
                      : "py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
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
                  className="py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                >
                  <T>Setup guide</T>
                </a>
              ) : null}
              {links?.deployment ? (
                <a
                  href={links.deployment}
                  target="_blank"
                  rel="noreferrer"
                  className="hidden items-center gap-1 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground md:inline-flex"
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

        <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-center px-6 pt-12 pb-16 text-center sm:px-10 sm:pt-16 sm:pb-24">
          {download ? (
            <>
              <div className="max-w-xl">
                <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
                  <T>Download Kode</T>
                </h1>
                <p className="mt-3 text-base leading-relaxed text-balance text-muted-foreground">
                  <T>
                    Install Kode on the computer where your coding agents run, then sign in to
                    connect from any browser.
                  </T>
                </p>
                {!links?.stable ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {links?.desktop ? <T>Stable release unavailable</T> : <T>Unavailable</T>}
                  </p>
                ) : null}
              </div>

              <div
                className={
                  links?.stable && links.desktop
                    ? "mt-8 grid w-full max-w-2xl gap-6 text-start sm:grid-cols-2"
                    : "mt-8 w-full max-w-md text-start"
                }
              >
                {links?.stable ? <Downloads builds={links.stable} stable /> : null}
                {links?.desktop ? <Downloads builds={links.desktop} /> : null}
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <Button render={<a href="/app" />} size="xl">
                  <T>Open Web App</T>
                  <ArrowRightIcon aria-hidden />
                </Button>
                <Button render={<a href="/connect-services" />} size="xl" variant="ghost-muted">
                  <SlidersHorizontalIcon aria-hidden />
                  <T>Other connection options</T>
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex max-w-xl flex-col items-center">
                <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
                  <T>Kode Connect</T>
                </h1>
                <p className="mt-4 text-base leading-relaxed text-balance text-muted-foreground sm:text-lg">
                  <T>
                    Continue your coding sessions in any browser. Your agents keep running on your
                    computer.
                  </T>
                </p>
                <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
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
              </div>

              <ConnectWorkspacePreview host={host} />
              <ConnectHighlights />
            </>
          )}
        </main>

        <footer className="border-t border-border/60">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-5 text-xs text-muted-foreground sm:px-10 sm:py-6">
            <span className="flex min-w-0 items-center gap-2">
              <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
              <bdi className="wrap-anywhere select-text">{host}</bdi>
            </span>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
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
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-baseline justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <h2 className="text-sm font-medium text-foreground">
          {stable ? <T>Stable (recommended)</T> : <T>Nightly (early access)</T>}
        </h2>
        {!builds.versions ? (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {builds.version}
          </span>
        ) : null}
      </div>
      <ul className="divide-y divide-border/60">
        {downloadPlatforms.map(([label, key]) => (
          <li key={key}>
            {builds[key] ? (
              <a
                href={builds[key]}
                rel="noreferrer"
                className="group flex items-center justify-between gap-3 px-5 py-3.5 text-sm transition-colors hover:bg-accent/50"
              >
                <span className="min-w-0">
                  <span className="block text-foreground group-hover:text-primary">{label}</span>
                  {builds.versions?.[key] ? (
                    <span className="block font-mono text-xs text-muted-foreground tabular-nums">
                      {builds.versions[key]}
                    </span>
                  ) : null}
                </span>
                <DownloadIcon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                />
              </a>
            ) : (
              <div className="flex items-center justify-between gap-2 px-5 py-3.5 text-sm text-muted-foreground">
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
