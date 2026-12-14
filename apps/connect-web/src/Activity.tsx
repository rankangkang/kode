import { useEffect, useRef, useState } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { Activity, Bell, BellRing, GitCompareArrows, RefreshCw } from "lucide-react";
import {
  type EnvironmentId,
  type ProjectId,
  type PullRequestRef,
  UsageDay,
  AuthDiagnosticsReadScope,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import { Dialog } from "./Dialog";
import { useAction } from "./useAction";
import { Markdown } from "./Markdown";
import {
  server,
  session,
  pullRequests,
  pullRequestDetail,
  commentPullRequest,
  run,
} from "./runtime";

type Props = { environmentId: EnvironmentId; projectId: ProjectId };
function PullRequests({ environmentId, projectId }: Props) {
  const gt = useGT();
  const [state, setState] = useState<"open" | "merged" | "closed">("open");
  const [selected, setSelected] = useState<PullRequestRef | null>(null);
  const [query, setQuery] = useState("");
  const atom = pullRequests({ environmentId, input: { projectId, state, limit: 100 } });
  const result = useAtomValue(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  const refresh = useAtomRefresh(atom);
  const rows = data?.entries.filter((entry) =>
    (entry.title + " #" + entry.number + " " + entry.headBranch)
      .toLocaleLowerCase()
      .includes(query.toLocaleLowerCase()),
  );
  if (selected)
    return <Review environmentId={environmentId} input={selected} back={() => setSelected(null)} />;
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <select
          className="rounded-xl bg-grouped-card px-2"
          value={state}
          aria-label={gt`Status`}
          onChange={(e) =>
            setState(
              e.target.value === "merged"
                ? "merged"
                : e.target.value === "closed"
                  ? "closed"
                  : "open",
            )
          }
        >
          <option value="open">{gt`Open`}</option>
          <option value="merged">{gt`Merged`}</option>
          <option value="closed">{gt`Closed`}</option>
        </select>
        <Input
          type="search"
          aria-label={gt`Search pull requests`}
          placeholder={gt`Search pull requests`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button size="icon-xl" variant="ghost" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCw />
        </Button>
      </div>
      {result._tag === "Failure" ? (
        <T>Could not load pull requests.</T>
      ) : !data ? (
        <T>Loading…</T>
      ) : (
        <>
          {data.errors.map((error) => (
            <p role="alert" key={error.projectId}>
              {error.message}
            </p>
          ))}
          {!rows?.length && !data.errors.length && <T>No matching pull requests</T>}
          {rows?.map((row) => (
            <button
              key={row.url}
              onClick={() =>
                setSelected({
                  projectId: row.projectId,
                  number: row.number,
                  host: row.host,
                  repository: row.repository,
                })
              }
              className="block w-full cursor-pointer space-y-1 rounded-xl bg-grouped-card p-3 text-left wrap-anywhere hover:bg-row-hover"
            >
              <strong>
                #{row.number} {row.title}
              </strong>
              <p className="text-caption text-foreground-muted">
                {row.repository} · {row.headBranch} → {row.baseBranch}
              </p>
            </button>
          ))}
          {data.truncated && <T>Showing the first 100 results.</T>}
        </>
      )}
    </div>
  );
}
function Usage({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const [days, setDays] = useState(7);
  const [today] = useState(() => DateTime.nowUnsafe());
  const day = (offset: number) =>
    UsageDay.make(
      new Intl.DateTimeFormat("sv-SE").format(
        DateTime.toDateUtc(DateTime.subtract(today, { days: offset })),
      ),
    );
  const atom = server.usageSummary({
    environmentId,
    input: {
      sinceDay: day(days - 1),
      untilDay: day(0),
      timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });
  const result = useAtomValue(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  const refresh = useAtomRefresh(atom);
  const models = new Map<
    string,
    { input: number; output: number; cost: number; partial: boolean }
  >();
  for (const bucket of data?.buckets ?? []) {
    const name = bucket.provider + " · " + bucket.model;
    const total = models.get(name) ?? { input: 0, output: 0, cost: 0, partial: false };
    total.input +=
      bucket.totals.uncachedInputTokens +
      bucket.totals.cachedInputTokens +
      bucket.totals.cacheCreationTokens;
    total.output += bucket.totals.outputTokens;
    total.cost += bucket.costUsd;
    total.partial ||= bucket.unpricedRecords > 0;
    models.set(name, total);
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[1, 7, 30].map((n) => (
          <Button
            key={n}
            size="sm-touch"
            variant={n === days ? "default" : "secondary"}
            onClick={() => setDays(n)}
          >
            {n === 1 ? <T>Today</T> : n === 7 ? <T>7 days</T> : <T>30 days</T>}
          </Button>
        ))}
        <Button size="icon-xl" variant="ghost" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCw />
        </Button>
      </div>
      {result._tag === "Failure" ? (
        <T>Could not load usage.</T>
      ) : !data ? (
        <T>Loading…</T>
      ) : (
        <>
          {data.accessRequests?.length ? (
            <p>
              <T>Some provider data needs permission on the host.</T>
            </p>
          ) : null}
          {models.size === 0 && <T>No usage in this period.</T>}
          {[...models.entries()].map(([model, total]) => (
            <div key={model} className="rounded-xl bg-grouped-card p-3 text-footnote">
              <strong>{model}</strong>
              <p className="mt-2 text-foreground-muted">
                <T>Input tokens</T> {total.input.toLocaleString()} · <T>Output tokens</T>{" "}
                {total.output.toLocaleString()}
              </p>
              <p>
                <T>Estimated cost</T>{" "}
                {total.partial ? (
                  <T>Unavailable</T>
                ) : (
                  total.cost.toLocaleString(undefined, { style: "currency", currency: "USD" })
                )}
              </p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
export function ActivityBar({
  environmentId,
  projectId,
  attention,
}: Props & { attention: readonly string[] }) {
  const gt = useGT();
  const [panel, setPanel] = useState<"prs" | "usage" | null>(null);
  const auth = useAtomValue(session.sessionStateValueAtom(environmentId));
  const [enabled, setEnabled] = useState(false);
  const [notice, setNotice] = useState("");
  const previous = useRef(new Set<string>());
  const label = gt`A conversation needs your attention`;
  // Notify only on newly pending requests in the selected workspace while the tab is hidden.
  useEffect(() => {
    if (enabled && document.hidden && attention.some((id) => !previous.current.has(id))) {
      try {
        const notification = new Notification(label, { tag: environmentId });
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
      } catch {
        // Permission may be revoked while the tab is hidden.
        return;
      }
    }
    previous.current = new Set(attention);
  }, [attention, enabled, environmentId, label]);
  return (
    <div className="shrink-0 border-t border-separator p-2 pb-[max(8px,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-evenly">
        <Button size="sm-touch" variant="ghost-muted" onClick={() => setPanel("prs")}>
          <GitCompareArrows />
          <T>PRs</T>
        </Button>
        {auth && sessionGrantsScope(auth, AuthDiagnosticsReadScope) && (
          <Button size="sm-touch" variant="ghost-muted" onClick={() => setPanel("usage")}>
            <Activity />
            <T>Usage</T>
          </Button>
        )}
        {typeof Notification !== "undefined" && (
          <Button
            size="icon-xl"
            variant="ghost-muted"
            aria-label={gt`Tab notifications`}
            title={gt`Tab notifications`}
            aria-pressed={enabled}
            onClick={async () => {
              if (enabled) {
                setEnabled(false);
                setNotice("");
                return;
              }
              try {
                if ((await Notification.requestPermission()) === "granted") {
                  setEnabled(true);
                  setNotice(gt`Alerts are on while this tab stays open.`);
                  return;
                }
              } catch {}
              setNotice(gt`Notifications are unavailable in this browser.`);
            }}
          >
            {enabled ? <BellRing /> : <Bell />}
          </Button>
        )}
      </div>
      {notice && (
        <p className="text-center text-caption text-foreground-muted" role="status">
          {notice}
        </p>
      )}
      {panel && (
        <Dialog
          label={panel === "usage" ? gt`Usage` : gt`Pull requests`}
          close={() => setPanel(null)}
        >
          {panel === "usage" ? (
            <Usage environmentId={environmentId} />
          ) : (
            <PullRequests environmentId={environmentId} projectId={projectId} />
          )}
        </Dialog>
      )}
    </div>
  );
}

function Review({
  environmentId,
  input,
  back,
}: {
  environmentId: EnvironmentId;
  input: PullRequestRef;
  back: () => void;
}) {
  const gt = useGT();
  const a = useAction();
  const [comment, setComment] = useState("");
  const [posted, setPosted] = useState(false);
  const canComment = useAtomValue(commentPullRequest.permissionAtom(environmentId));
  const atom = pullRequestDetail({ environmentId, input });
  const state = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const detail = AsyncResult.getOrElse(state, () => null);
  return (
    <div className="space-y-4 text-footnote wrap-anywhere">
      <div className="flex justify-between">
        <Button variant="secondary" size="sm-touch" onClick={back}>
          <T>Back to list</T>
        </Button>
        <Button variant="ghost" size="icon-xl" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCw />
        </Button>
      </div>
      {state._tag === "Failure" ? (
        <T>Could not load pull requests.</T>
      ) : !detail ? (
        <T>Loading…</T>
      ) : (
        <>
          <a
            href={/^https?:\/\//i.test(detail.url) ? detail.url : undefined}
            target="_blank"
            rel="noreferrer"
            className="block text-base font-semibold text-primary-text"
          >
            #{detail.number} {detail.title} ↗
          </a>
          <p>
            {detail.repository} · {detail.headBranch} → {detail.baseBranch}
          </p>
          <p>
            <span className="text-green-600">+{detail.additions}</span>{" "}
            <span className="text-red-500">−{detail.deletions}</span> · {detail.changedFiles}{" "}
            <T>changed files</T>
          </p>
          <Markdown text={detail.body} />
          {detail.checks.length > 0 && (
            <details open>
              <summary className="cursor-pointer font-semibold">
                <T>Checks</T>
              </summary>
              {detail.checks.map((check) => (
                <p
                  key={check.name + "-" + check.url}
                  className="flex justify-between gap-2 border-b border-separator py-2"
                >
                  <span>{check.name}</span>
                  <span>{check.status}</span>
                </p>
              ))}
            </details>
          )}
          {detail.viewerPermissions.comment && canComment && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!comment.trim()) return;
                void a.act(async () => {
                  await run(commentPullRequest, {
                    environmentId,
                    input: { ...input, body: comment.trim() },
                  });
                  setComment("");
                  setPosted(true);
                  refresh();
                });
              }}
            >
              <textarea
                disabled={a.busy}
                rows={3}
                aria-label={gt`Comment`}
                placeholder={gt`Comment`}
                className="w-full rounded-xl border border-border bg-composer-surface p-3"
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  setPosted(false);
                }}
              />
              {posted && (
                <p role="status">
                  <T>Comment posted</T>
                </p>
              )}
              {a.error && <p role="alert">{a.error}</p>}
              <Button type="submit" disabled={!comment.trim() || a.busy}>
                <T>Post comment</T>
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
