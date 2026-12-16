import { T } from "gt-react";
import { ArrowUpRightIcon, BookOpenIcon, GlobeIcon, SlidersHorizontalIcon } from "lucide-react";
import type { SetupLinks } from "../cloud/connectServer";
import { T3Wordmark } from "./T3Wordmark";
import { DefaultServiceSignIn, DesktopDownloadMenu } from "./settings/ConnectManagement";
import { Button } from "./ui/button";

function ConnectArtwork() {
  return (
    <div aria-hidden className="relative w-full max-w-sm">
      <svg
        viewBox="0 0 384 116"
        fill="none"
        className="w-full text-foreground"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          d="M113 58h180"
          stroke="currentColor"
          strokeOpacity=".28"
          strokeWidth="1.5"
          strokeDasharray="2 6"
        />
        <g stroke="currentColor" strokeWidth="2">
          <rect x="16" y="24" width="96" height="62" rx="6" className="fill-background" />
          <path d="M8 86h112l-4 5H12z" className="fill-muted" />
          <rect x="296" y="14" width="48" height="88" rx="9" className="fill-background" />
          <path d="M314 20h12m-12 76h12" />
        </g>
        <g stroke="currentColor" strokeOpacity=".16">
          <path d="M17 36h94M41 36v49M297 31h46" />
        </g>
        <g stroke="currentColor" strokeWidth="3" opacity=".25">
          <path d="M24 45h10m-10 7h7m-7 7h9M51 62h19m6 0h9M57 69h20M304 42h17m-17 7h10m-10 7h22" />
        </g>
        <g className="stroke-primary" strokeWidth="2.5">
          <path d="m52 45 5 5-5 5m10 0h10m238 19 5 5 12-13" />
          <circle cx="112" cy="58" r="3.5" className="fill-background" />
          <circle cx="296" cy="58" r="3.5" className="fill-background" />
        </g>
      </svg>
      <img
        src="/icon-192x192.png"
        alt=""
        width="72"
        height="72"
        className="absolute top-1/2 left-1/2 w-[19%] -translate-1/2 drop-shadow-lg"
      />
    </div>
  );
}

export function ConnectWelcome({
  origin,
  links,
  onManage,
}: {
  readonly origin: string;
  readonly links: SetupLinks | undefined;
  readonly onManage: () => void;
}) {
  return (
    <div className="h-full overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto flex min-h-full max-w-6xl flex-col px-6 sm:px-10">
        <header className="flex items-center justify-between gap-4 py-6 sm:py-8">
          <span
            className="flex items-center gap-2 text-xl font-semibold tracking-tight"
            role="img"
            aria-label="Kode"
          >
            <T3Wordmark className="h-4 w-auto" aria-hidden />
            Kode
          </span>
          {links?.guide ? (
            <a
              href={links.guide}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 py-2 text-sm text-muted-foreground hover:text-foreground"
            >
              <BookOpenIcon className="size-4" aria-hidden />
              <T>Setup guide</T>
            </a>
          ) : null}
        </header>
        <main className="flex flex-1 flex-col items-center justify-center py-10 text-center sm:pb-20">
          <ConnectArtwork />
          <h1 className="mt-7 text-4xl font-semibold tracking-tight sm:text-5xl">
            <T>Kode Connect</T>
          </h1>
          <p className="mt-4 max-w-md text-base leading-relaxed text-balance text-muted-foreground sm:text-lg">
            <T>
              Continue your coding sessions in any browser. Your agents keep running on your
              computer.
            </T>
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <DefaultServiceSignIn prominent origin={origin} />
            {links ? <DesktopDownloadMenu links={links} prominent /> : null}
          </div>
          <div className="mt-4">
            <Button size="sm-touch" variant="ghost-muted" onClick={onManage}>
              <SlidersHorizontalIcon aria-hidden />
              <T>Other connection options</T>
            </Button>
          </div>
        </main>
        <footer className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 border-t py-5 text-xs text-muted-foreground sm:justify-between sm:py-6">
          <span className="flex min-w-0 items-center gap-2">
            <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
            <bdi className="wrap-anywhere select-text">{new URL(origin).host}</bdi>
          </span>
          {links?.deployment ? (
            <a
              href={links.deployment}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 py-2 hover:text-foreground"
            >
              <T>Host your own Connect service</T>
              <ArrowUpRightIcon className="size-3.5" aria-hidden />
            </a>
          ) : null}
        </footer>
      </div>
    </div>
  );
}
