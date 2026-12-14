import * as DateTime from "effect/DateTime";
import { useState } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { Archive, ArchiveRestore, Clock, Mail, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import { Dialog } from "./Dialog";
import { archived, threads, run } from "./runtime";
import { useAction } from "./useAction";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  canSnooze,
  effectiveSnoozed,
  resolveSnoozePresets,
  resolveCustomSnooze,
} from "@t3tools/client-runtime/state/thread-settled";
type Props = { environmentId: EnvironmentId; close: () => void };

export function ConversationMenu({
  environmentId,
  items,
  now,
  close,
  removed,
}: Props & {
  items: readonly EnvironmentThreadShell[];
  now: string;
  removed: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const a = useAction();
  const [mode, setMode] = useState<"rename" | "delete" | "archive" | "snooze" | null>(null);
  const [title, setTitle] = useState(items[0]?.title ?? "");
  const [done, setDone] = useState<ThreadId[]>([]);
  const m = useMessages();
  const [custom, setCustom] = useState("");
  const first = items[0];
  if (!first) return null;
  const single = items.length === 1;
  const pinned = items.every((t) => t.pinnedAt);
  const sleeping = items.every((t) => effectiveSnoozed(t, { now }));
  const date = DateTime.toDateUtc(DateTime.nowUnsafe());
  const customTime = resolveCustomSnooze(
    { mode: "date", date: custom.slice(0, 10), time: custom.slice(11) },
    date,
  );
  function snooze(snoozedUntil: string) {
    apply((threadId) => run(threads.snooze, { environmentId, input: { threadId, snoozedUntil } }));
  }
  function apply(send: (threadId: ThreadId) => Promise<unknown>, hide = false) {
    void a.act(async () => {
      for (const { id } of items) {
        if (done.includes(id)) continue;
        await send(id);
        setDone((prev) => [...prev, id]);
        if (hide) removed(id);
      }
      close();
    });
  }
  const confirm = mode === "delete" || mode === "archive";
  return (
    <Dialog
      label={single ? first.title : gt`Selected conversations` + " (" + items.length + ")"}
      close={() => {
        if (!a.busy) close();
      }}
    >
      <div className="grid gap-2">
        {mode === "rename" ? (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (title.trim())
                apply((threadId) =>
                  run(threads.updateMetadata, {
                    environmentId,
                    input: { threadId, title: title.trim() },
                  }),
                );
            }}
          >
            <Input
              aria-label={gt`Conversation title`}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Button type="submit" disabled={a.busy || !title.trim()}>
              <T>Save</T>
            </Button>
          </form>
        ) : mode === "snooze" ? (
          <>
            {resolveSnoozePresets(date, {}, m).map((preset) => (
              <Button
                key={preset.id}
                variant="secondary"
                size="sm-touch"
                disabled={a.busy}
                onClick={() => snooze(preset.snoozedUntil)}
              >
                {preset.label} <span className="text-foreground-muted">{preset.whenLabel}</span>
              </Button>
            ))}
            <label className="grid gap-2 text-footnote">
              <T>Custom time</T>
              <Input
                type="datetime-local"
                value={custom}
                onChange={(event) => setCustom(event.target.value)}
              />
            </label>
            <Button
              disabled={a.busy || !customTime}
              onClick={() => customTime && snooze(customTime)}
            >
              <T>Snooze</T>
            </Button>
          </>
        ) : confirm ? (
          <>
            <p className="mb-2 text-footnote">
              {mode === "delete" ? (
                <T>Delete these conversations permanently? This cannot be undone.</T>
              ) : (
                <T>Move these conversations to the archive?</T>
              )}
            </p>
            <Button
              variant={mode === "delete" ? "destructive" : "default"}
              disabled={a.busy}
              onClick={() =>
                apply(
                  (threadId) =>
                    mode === "delete"
                      ? run(threads.delete, { environmentId, input: { threadId } })
                      : run(threads.archive, { environmentId, input: { threadId } }),
                  true,
                )
              }
            >
              {mode === "delete" ? <T>Delete</T> : <T>Archive</T>}
            </Button>
          </>
        ) : (
          <>
            {single && (
              <Button
                variant="secondary"
                size="sm-touch"
                disabled={a.busy}
                onClick={() => setMode("rename")}
              >
                <Pencil />
                <T>Rename conversation</T>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm-touch"
              disabled={a.busy}
              onClick={() =>
                apply((threadId) =>
                  pinned
                    ? run(threads.unpin, { environmentId, input: { threadId } })
                    : run(threads.pin, { environmentId, input: { threadId } }),
                )
              }
            >
              {pinned ? (
                <>
                  <PinOff />
                  <T>Unpin</T>
                </>
              ) : (
                <>
                  <Pin />
                  <T>Pin</T>
                </>
              )}
            </Button>
            {items.every(
              (t) =>
                t.latestRun?.completedAt &&
                t.latestRun.status !== "interrupted" &&
                t.latestRun.status !== "cancelled",
            ) && (
              <Button
                variant="secondary"
                size="sm-touch"
                disabled={a.busy}
                onClick={() =>
                  apply((threadId) =>
                    run(threads.markUnread, { environmentId, input: { threadId } }),
                  )
                }
              >
                <Mail />
                <T>Mark unread</T>
              </Button>
            )}
            {(sleeping || items.every((t) => canSnooze(t, { now }))) && (
              <Button
                variant="secondary"
                size="sm-touch"
                disabled={a.busy}
                onClick={() =>
                  sleeping
                    ? apply((threadId) =>
                        run(threads.unsnooze, {
                          environmentId,
                          input: { threadId, reason: "user" },
                        }),
                      )
                    : setMode("snooze")
                }
              >
                <Clock />
                {sleeping ? <T>Wake</T> : <T>Snooze</T>}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm-touch"
              disabled={a.busy}
              onClick={() => setMode("archive")}
            >
              <Archive />
              <T>Archive</T>
            </Button>
            <Button
              variant="ghost-destructive"
              size="sm-touch"
              disabled={a.busy}
              onClick={() => setMode("delete")}
            >
              <Trash2 />
              <T>Delete</T>
            </Button>
          </>
        )}
        {mode && (
          <Button variant="ghost" disabled={a.busy} onClick={close}>
            <T>Cancel</T>
          </Button>
        )}
        {a.error && (
          <p role="alert" className="text-danger-foreground">
            {a.error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function ArchiveList({ environmentId, close }: Props) {
  const gt = useGT();
  const atom = archived({ environmentId, input: {} });
  const state = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const a = useAction();
  const rows = AsyncResult.getOrElse(state, () => null)?.threads;
  return (
    <Dialog label={gt`Archived conversations`} close={close}>
      {rows ? (
        rows.length ? (
          rows.map((thread) => (
            <div
              key={thread.id}
              className="flex items-center justify-between gap-3 border-b border-separator py-2"
            >
              <span className="min-w-0 wrap-anywhere">{thread.title}</span>
              <Button
                size="sm-touch"
                variant="secondary"
                disabled={a.busy}
                onClick={() =>
                  void a.act(async () => {
                    await run(threads.unarchive, { environmentId, input: { threadId: thread.id } });
                    refresh();
                  })
                }
              >
                <ArchiveRestore />
                <T>Restore</T>
              </Button>
            </div>
          ))
        ) : (
          <T>No archived conversations</T>
        )
      ) : state._tag === "Failure" ? (
        <Button variant="secondary" onClick={() => refresh()}>
          <T>Retry</T>
        </Button>
      ) : (
        <T>Loading…</T>
      )}
      {a.error && <p role="alert">{a.error}</p>}
    </Dialog>
  );
}
