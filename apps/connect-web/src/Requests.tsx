import { Button } from "@t3tools/client-ui/button";
import { Textarea } from "@t3tools/client-ui/textarea";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import type { ProviderApprovalDecision } from "@t3tools/contracts";
import {
  approvalTextParts,
  fullAccessOverrideExplanation,
  pushHooksApprovalRows,
  seedUserInputDraftAnswers,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";

export function ApprovalCard({
  approval,
  disabled,
  respond,
}: {
  approval: ThreadPendingApproval;
  disabled: boolean;
  respond: (decision: ProviderApprovalDecision) => Promise<unknown>;
}) {
  const gt = useGT();
  const m = useMessages();
  const detail = approvalTextParts(approval.detail ?? approval.requestKind);
  const options = approval.options ?? [
    { decision: "accept" as const, label: gt`Allow once` },
    { decision: "acceptForSession" as const, label: gt`Allow session` },
    { decision: "decline" as const, label: gt`Decline` },
  ];
  return (
    <article className="my-4 space-y-3 border border-border text-footnote [&_h3]:font-medium [&_pre]:max-h-56 rounded-[20px] bg-card-alt p-4">
      <h3 className="text-caption font-semibold uppercase tracking-[1.1px] text-foreground-secondary">
        <T>Approval needed</T>
      </h3>
      <p className="text-headline font-semibold">{approval.appName ?? approval.requestKind}</p>
      {approval.pushHooks ? (
        pushHooksApprovalRows(approval.pushHooks, m).map((row) => (
          <div key={`${row.label}:${row.name}:${row.code}`}>
            <small>
              {row.label} {row.name}
            </small>
            <pre>{row.code}</pre>
          </div>
        ))
      ) : (
        <>
          <pre>{detail.parts.map((part) => part.text).join("")}</pre>
          {detail.hiddenLength > 0 && (
            <>
              <p>
                <T>The middle of this long request is hidden. The text ends with:</T>
              </p>
              <pre>{detail.tail.map((part) => part.text).join("")}</pre>
            </>
          )}
        </>
      )}
      {approval.reason && <p>{approval.reason}</p>}
      {approval.fullAccessOverride && (
        <p>{fullAccessOverrideExplanation(approval.fullAccessOverride, m)}</p>
      )}
      {options.map((option) => (
        <div className="[&>button]:w-full" key={option.decision}>
          {option.warning && <p>{option.warning}</p>}
          <Button
            size="sm-touch"
            variant={
              option.decision === "accept"
                ? "default"
                : option.decision === "decline"
                  ? "destructive-outline"
                  : "secondary"
            }
            disabled={disabled || approval.responseCapability !== "live"}
            onClick={() => void respond(option.decision)}
          >
            {option.label}
          </Button>
        </div>
      ))}
      {approval.responseCapability !== "live" && (
        <p>
          <T>
            The provider process for this request is no longer available. Interrupt or restart the
            run to continue.
          </T>
        </p>
      )}
    </article>
  );
}
export function Question({
  request,
  disabled,
  answer,
  dismiss,
}: {
  request: ThreadPendingUserInput;
  disabled: boolean;
  answer: (answers: Record<string, string | ReadonlyArray<string>>) => Promise<unknown>;
  dismiss: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>(() =>
    seedUserInputDraftAnswers(request.questions, {}),
  );
  const answers = buildPendingUserInputAnswers(request.questions, drafts);
  const blocked = disabled || request.responseCapability === "not_resumable";
  return (
    <form
      className="my-4 space-y-3 border border-border text-footnote [&_h3]:font-medium [&_pre]:max-h-56 rounded-[20px] bg-card-alt p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (answers) void answer(answers);
      }}
    >
      <h3>
        <T>Your input is needed</T>
      </h3>
      <fieldset disabled={blocked}>
        {request.questions.map((q) => (
          <fieldset className="mb-5 min-w-0 space-y-3" key={q.id}>
            <legend className="mb-3 font-medium">{q.question}</legend>
            {q.options.map((option) => (
              <label
                className="mb-2 flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-checked:border-primary has-checked:bg-secondary [&_input]:mt-1 [&_input]:size-4 [&_input]:accent-primary [&_small]:mt-1 [&_small]:block [&_small]:text-foreground-muted"
                key={option.value ?? option.label}
              >
                <input
                  type={q.multiSelect ? "checkbox" : "radio"}
                  name={q.id}
                  checked={isPendingUserInputOptionSelected(
                    q,
                    drafts[q.id],
                    option.value ?? option.label,
                  )}
                  onChange={() =>
                    setDrafts((old) => ({
                      ...old,
                      [q.id]: togglePendingUserInputOptionSelection(
                        q,
                        old[q.id],
                        option.value ?? option.label,
                      ),
                    }))
                  }
                />
                <span>
                  {option.label}
                  <small>{option.description}</small>
                  {option.preview && <pre>{option.preview}</pre>}
                </span>
              </label>
            ))}
            {q.allowCustomAnswer !== false && (
              <Textarea
                aria-label={q.question}
                placeholder={gt`Write an answer…`}
                value={drafts[q.id]?.customAnswer ?? ""}
                onChange={(event) =>
                  setDrafts((old) => ({
                    ...old,
                    [q.id]: setPendingUserInputCustomAnswer(q, old[q.id], event.target.value),
                  }))
                }
              />
            )}
          </fieldset>
        ))}
      </fieldset>
      <Button
        size="sm-touch"
        variant="default"
        type="submit"
        disabled={blocked || answers === null}
      >
        <T>Submit answer</T>
      </Button>
      {request.dismissible && (
        <Button
          size="sm-touch"
          variant="secondary"
          type="button"
          disabled={disabled}
          onClick={() => void dismiss()}
        >
          <T>Dismiss</T>
        </Button>
      )}
      {request.responseCapability === "not_resumable" && (
        <p>
          <T>
            The provider process for this request is no longer available. Interrupt or restart the
            run to continue.
          </T>
        </p>
      )}
    </form>
  );
}
