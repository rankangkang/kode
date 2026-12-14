import { useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { T, useMessages, useGT } from "gt-react";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import {
  AuthPreviewOperateScope,
  sessionGrantsScope,
  type AuthMcpClientAccess,
  type EnvironmentId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  createThreadHandoffEnvironmentAtoms,
  createPeerLinkEnvironmentAtoms,
} from "@t3tools/client-runtime/state/peerLinks";
import { createPreviewEnvironmentAtoms } from "@t3tools/client-runtime/state/preview";
import { linkRequestAnswerInput } from "@t3tools/client-runtime/link-request";
import {
  secretRequestInputs,
  secretRequestAnswerInput,
  secretRequestPrivacyNote,
} from "@t3tools/client-runtime/secret-request";
import { runtime, server, run, session } from "./runtime";

const handoff = createThreadHandoffEnvironmentAtoms(runtime);
const peer = createPeerLinkEnvironmentAtoms(runtime);
const preview = createPreviewEnvironmentAtoms(runtime);
type Request = Extract<
  OrchestrationV2TurnItem,
  { type: "secret_request" | "link_request" | "browser_open_request" | "handoff_request" }
>;
type Handoff = Extract<Request, { type: "handoff_request" }>;
type Props = { environmentId: EnvironmentId; item: Request };

function Destinations({
  item,
  environmentId,
  disabled,
  submit,
}: {
  item: Handoff;
  environmentId: EnvironmentId;
  disabled: boolean;
  submit: (send: () => Promise<unknown>) => void;
}) {
  const options = useAtomValue(
    handoff.options({ environmentId, input: { threadId: item.threadId } }),
  );
  const targets = AsyncResult.getOrElse(options, () => null)?.options;
  const allowed = useAtomValue(handoff.start.permissionAtom(environmentId));
  return (
    <>
      <strong>
        <T>Move conversation</T>
      </strong>
      {!targets ? (
        options._tag === "Failure" ? (
          <T>Could not load destinations.</T>
        ) : (
          <T>Loading…</T>
        )
      ) : targets.length === 0 ? (
        <T>No linked computers available.</T>
      ) : (
        targets.map((target) => (
          <div key={target.environmentId} className="grid gap-2">
            <span>{target.label}</span>
            {target.projectSelectionRequired ? (
              target.projectChoices?.map((project) => (
                <Button
                  key={project.id}
                  disabled={!allowed || disabled}
                  variant="secondary"
                  size="sm-touch"
                  onClick={() =>
                    submit(() =>
                      run(handoff.start, {
                        environmentId,
                        input: {
                          threadId: item.threadId,
                          environmentId: target.environmentId,
                          turnItemId: item.id,
                          projectId: project.id,
                        },
                      }),
                    )
                  }
                >
                  {project.title} · {project.workspaceRoot}
                </Button>
              ))
            ) : target.reason ? (
              <p>{target.reason}</p>
            ) : (
              <Button
                disabled={!allowed || disabled}
                size="sm-touch"
                onClick={() =>
                  submit(() =>
                    run(handoff.start, {
                      environmentId,
                      input: {
                        threadId: item.threadId,
                        environmentId: target.environmentId,
                        turnItemId: item.id,
                        ...(target.projectId ? { projectId: target.projectId } : {}),
                      },
                    }),
                  )
                }
              >
                <T>Move here</T>
              </Button>
            )}
          </div>
        ))
      )}
    </>
  );
}

export function RemoteRequest({ environmentId, item }: Props) {
  const gt = useGT();
  const m = useMessages();
  const [values, setValues] = useState<Record<string, string>>({});
  const [address, setAddress] = useState(item.type === "link_request" ? (item.url ?? "") : "");
  const [access, setAccess] = useState<AuthMcpClientAccess>("read-only");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const current = useAtomValue(session.sessionStateValueAtom(environmentId));
  const canSecret = useAtomValue(server.answerSecretRequest.permissionAtom(environmentId));
  const canLink = useAtomValue(peer.answerRequest.permissionAtom(environmentId));
  const canCancel = useAtomValue(handoff.cancel.permissionAtom(environmentId));
  const canAnswer =
    item.type === "secret_request"
      ? canSecret
      : item.type === "link_request"
        ? canLink
        : item.type === "handoff_request"
          ? canCancel
          : current && sessionGrantsScope(current, AuthPreviewOperateScope);
  const submit = async (send: () => Promise<unknown>) => {
    if (active.current) return;
    active.current = true;
    setFailed(false);
    setBusy(true);
    try {
      await send();
      setValues({});
      setCode("");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      active.current = false;
    }
  };
  const decline = async () => {
    const input = {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" as const },
    };
    switch (item.type) {
      case "browser_open_request":
        return run(preview.answerBrowserOpen, { environmentId, input });
      case "link_request":
        return run(peer.answerRequest, { environmentId, input });
      case "secret_request":
        return run(server.answerSecretRequest, { environmentId, input });
      case "handoff_request":
        return run(handoff.cancel, {
          environmentId,
          input: { threadId: item.threadId, turnItemId: item.id },
        });
    }
  };
  const save =
    item.type === "secret_request"
      ? secretRequestAnswerInput(item, { type: "save", values })
      : null;
  const link =
    item.type === "link_request"
      ? linkRequestAnswerInput(item, {
          type: "link",
          target: { url: address },
          access,
          pairingCode: code,
        })
      : null;
  return (
    <section className="mb-4 grid gap-3 rounded-2xl border border-border bg-grouped-card p-4 text-footnote wrap-anywhere">
      {item.type === "secret_request" && (
        <>
          <strong>{item.label}</strong>
          <p>{item.reason}</p>
          <p className="text-foreground-muted">{secretRequestPrivacyNote(item, m)}</p>
          <p>
            <T>
              Only enter a secret if you trust this Connect service and the requesting computer.
            </T>
          </p>
          {secretRequestInputs(item, m).map((field) => (
            <label className="grid gap-1" key={field.key}>
              {field.label}
              <Input
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                disabled={!canAnswer || busy}
                placeholder={field.placeholder}
                value={values[field.key] ?? ""}
                onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
              />
            </label>
          ))}
          <Button
            size="sm-touch"
            disabled={!canAnswer || busy || !save}
            onClick={() =>
              save &&
              void submit(() => run(server.answerSecretRequest, { environmentId, input: save }))
            }
          >
            <T>Save</T>
          </Button>
        </>
      )}
      {item.type === "link_request" && (
        <>
          <strong>
            <T>Link a computer</T>
          </strong>
          <label>
            <T>Computer address</T>
            <Input
              type="url"
              autoComplete="off"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <label>
            <T>Pairing code</T>
            <Input
              type="password"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <select
            className="min-h-11 rounded-lg border border-border bg-grouped-card px-2"
            aria-label={gt`Access`}
            value={access}
            onChange={(e) =>
              setAccess(e.target.value === "approval-required" ? "approval-required" : "read-only")
            }
          >
            <option value="read-only">{gt`Read only`}</option>
            <option value="approval-required">{gt`Supervised`}</option>
          </select>
          <Button
            size="sm-touch"
            disabled={busy || !link || !canAnswer}
            onClick={() =>
              link && void submit(() => run(peer.answerRequest, { environmentId, input: link }))
            }
          >
            <T>Link computer</T>
          </Button>
        </>
      )}
      {item.type === "browser_open_request" && (
        <>
          <strong>
            <T>Browser access requested</T>
          </strong>
          <p>
            {item.hostLabel} {item.url}
          </p>
          <T>Open this conversation in the desktop app to allow browser access.</T>
        </>
      )}
      {item.type === "handoff_request" && (
        <Destinations item={item} environmentId={environmentId} disabled={busy} submit={submit} />
      )}
      {failed && (
        <p role="alert" className="text-danger-foreground">
          <T>Could not answer the request. Check your access and try again.</T>
        </p>
      )}
      <Button
        size="sm-touch"
        variant="secondary"
        disabled={!canAnswer || busy}
        onClick={() => void submit(decline)}
      >
        <T>Decline</T>
      </Button>
    </section>
  );
}
