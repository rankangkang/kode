import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { GitCommitHorizontalIcon } from "lucide-react";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import type { EditorLocation } from "./editorLocation";

export function EditorBlame(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly location: EditorLocation;
  readonly line: number;
  readonly dirty: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const line = useDebouncedValue(props.line, 200);
  const { path, revision } = props.location;
  const available = !props.dirty && line === props.line;
  const blame = useEnvironmentQuery(
    available
      ? serverEnvironment.readerBlame({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, path, line, ...(revision ? { revision } : {}) },
        })
      : null,
    messages,
  );
  useWorkspaceMutationRefresh({
    enabled: available && !revision,
    mutationId: props.workspaceMutationId,
    refresh: blame.refresh,
    resourceKey: path,
  });
  if (props.dirty || !available || blame.isPending) return null;
  if (!blame.data) {
    return (
      <span className="shrink-0">
        <T>Blame unavailable</T>
      </span>
    );
  }
  const { author, date, commit, summary, uncommitted } = blame.data;
  const when = date ? new Date(date).toLocaleDateString() : null;
  const description = [author, when, commit?.slice(0, 8), summary].filter(Boolean).join(" · ");
  return (
    <SharedTooltipTrigger
      render={<span className="flex min-w-0 max-w-80 shrink items-center gap-1.5" />}
      label={uncommitted ? gt`Uncommitted line` : description}
    >
      <GitCommitHorizontalIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{uncommitted ? gt`Uncommitted line` : description}</span>
    </SharedTooltipTrigger>
  );
}
