import { assetUrlStateFromResult } from "@t3tools/client-runtime/state/assets";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { T, useGT, useMessages } from "gt-react";
import {
  EnvironmentId,
  ThreadId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  type UploadChatAttachment,
  sessionGrantsScope,
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  type ChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
} from "@t3tools/contracts";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { parseKodeConnectReference } from "@t3tools/contracts/kode-connect";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  connect,
  catalog,
  session,
  server,
  shell,
  threads,
  details,
  run,
  readFile,
  assets,
  olderThreads,
  presentations,
  registry,
  turnItem,
} from "./runtime";
import { owner } from "./auth";
import { m } from "./i18n/messages";
import { msg } from "gt-react";
import { Markdown } from "./Markdown";
import { ApprovalCard, Question } from "./Requests";
import { useNavigation, navigate } from "./navigation";
import { Dialog } from "./Dialog";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { connectionStatusText } from "@t3tools/client-runtime/connection";

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function act(action: () => Promise<unknown>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await action();
      return true;
    } catch (error) {
      setError(errorText(error));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, act };
}
export function App({
  startupError,
  defaultService,
}: {
  startupError: string;
  defaultService: string;
}) {
  const instances = useAtomValue(connect.instances);
  const available = useAtomValue(connect.managementAvailable);
  const route = useNavigation();
  const [adding, setAdding] = useState(false);
  const selectedInstance = instances.find((i) => i.id === route.service);
  const selectedHost = selectedInstance?.environments.find(
    (e) => e.environmentId === route.host && e.selected,
  );
  const choose = (instance: string, id: EnvironmentId) => navigate({ service: instance, host: id });
  return (
    <main className="app">
      <header className="brand">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate(null);
          }}
        >
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Product name. */}
          Kode Connect
        </a>
      </header>
      {startupError && (
        <p role="alert" className="error">
          {startupError}
        </p>
      )}
      {selectedHost && selectedInstance?.account ? (
        <Workspace
          key={`${selectedInstance.id}:${selectedInstance.generation}:${selectedHost.environmentId}`}
          id={selectedHost.environmentId}
          label={selectedHost.label}
          threadId={route.thread}
          projectId={route.project}
          onProject={(project) =>
            navigate({ service: selectedInstance.id, host: selectedHost.environmentId, project })
          }
          onThread={(thread) =>
            navigate({
              service: selectedInstance.id,
              host: selectedHost.environmentId,
              project: route.project,
              thread,
            })
          }
          onBack={() => navigate(null)}
        />
      ) : (
        <section className="home">
          <div className="section-heading">
            <h2>
              <T>Connect services</T>
            </h2>
            <button onClick={() => setAdding(true)} disabled={!available}>
              <T>Add service</T>
            </button>
          </div>
          {!available && (
            <p className="muted">
              <T>Opening secure browser storage… Use HTTPS and allow website storage.</T>
            </p>
          )}
          {instances
            .filter((i) => i.providerId === "kode-connect")
            .map((instance) => (
              <Service key={instance.id} instance={instance} choose={choose} />
            ))}
          {available && instances.filter((i) => i.providerId === "kode-connect").length === 0 && (
            <div className="empty">
              <h2>
                <T>No Connect services</T>
              </h2>
              <p>
                <T>Add a trusted Connect service to find your computers.</T>
              </p>
              <button className="primary" onClick={() => setAdding(true)}>
                <T>Add Connect service</T>
              </button>
            </div>
          )}
        </section>
      )}
      {adding && <AddService initialAddress={defaultService} close={() => setAdding(false)} />}
    </main>
  );
}
function AddService({ close, initialAddress }: { close: () => void; initialAddress: string }) {
  const [address, setAddress] = useState(initialAddress);
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const action = useAction();
  const gt = useGT();
  return (
    <Dialog label={gt`Add Connect service`} close={close}>
      <div className="section-heading">
        <h2 id="add-title">
          <T>Add Connect service</T>
        </h2>
        <button onClick={close} aria-label={gt`Close`}>
          ×
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void action.act(async () => {
            if (!review) {
              const ref = parseKodeConnectReference(address.trim());
              if (!ref) throw new Error(gt`Enter a valid HTTPS service address.`);
              setReview(await run(connect.discover, { origin: ref.origin, platform: "web" }));
            } else {
              await run(connect.add, {
                name: new URL(review.discovery.serviceId).hostname,
                service: review,
                platform: "web",
              });
              close();
            }
          });
        }}
      >
        <label>
          <T>Service address</T>
          <input
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            required
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setReview(null);
            }}
            placeholder="https://connect.example.com"
            autoFocus
          />
        </label>
        {review && (
          <div className="identity">
            <p>
              <T>Confirm these details with the service administrator before continuing.</T>
            </p>
            <dl>
              <dt>
                <T>Service</T>
              </dt>
              <dd>{review.discovery.serviceId}</dd>
              <dt>
                <T>Identity issuer</T>
              </dt>
              <dd>{review.version.authentication.issuer}</dd>
              <dt>
                <T>Signing key</T>
              </dt>
              <dd>{review.discovery.signingIdentity.keyId}</dd>
            </dl>
          </div>
        )}
        <ErrorLine>{action.error}</ErrorLine>
        <button className="primary" disabled={action.busy}>
          {review ? <T>Trust and add service</T> : <T>Check service</T>}
        </button>
      </form>
    </Dialog>
  );
}
function Service({
  instance,
  choose,
}: {
  instance: ConnectInstanceView;
  choose: (instance: string, id: EnvironmentId) => void;
}) {
  const a = useAction();
  const gt = useGT();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(instance.name);
  return (
    <article className="service card">
      <div className="section-heading">
        <div>
          <h3>{instance.name}</h3>
          <p className="muted address">{instance.serviceId}</p>
        </div>
        <span className="badge">
          {instance.account ? instance.account.subject : <T>Signed out</T>}
        </span>
      </div>
      {instance.account ? (
        <>
          <div className="service-actions">
            <button
              disabled={a.busy}
              onClick={() => void a.act(() => run(connect.refresh, instance.id))}
            >
              <T>Refresh</T>
            </button>
            <button
              disabled={a.busy}
              onClick={() => void a.act(() => run(connect.signOut, instance.id))}
            >
              <T>Sign out</T>
            </button>
          </div>
          {instance.environments.map((host) => (
            <div className="host" key={host.environmentId}>
              <div className="host-name">
                <strong>{host.label}</strong>
                <small>{host.availability}</small>
              </div>
              <button
                disabled={a.busy}
                onClick={() =>
                  void a.act(async () => {
                    await run(connect.select, {
                      providerId: "kode-connect",
                      instanceId: instance.id,
                      environmentId: host.environmentId,
                    });
                    choose(instance.id, host.environmentId);
                  })
                }
              >
                <T>Open</T> →
              </button>
            </div>
          ))}
          {instance.environments.length === 0 && (
            <p className="muted">
              <T>No shared computers found. Sign in with the account that owns your host.</T>
            </p>
          )}
        </>
      ) : (
        <button
          className="primary"
          disabled={a.busy}
          onClick={() =>
            void a.act(async () => {
              if (!isSecureContext) throw new Error(gt`Sign-in requires HTTPS.`);
              const login = await run(connect.beginLogin, {
                instanceId: instance.id,
                ownerId: owner(),
                redirectUri: new URL("/connect-callback", location.origin).href,
              });
              location.assign(login.authorizationUrl);
            })
          }
        >
          <T>Sign in</T> →
        </button>
      )}
      <ErrorLine>{a.error || instance.error?.detail}</ErrorLine>
      <button
        className="text-button"
        onClick={() => {
          setName(instance.name);
          setRenaming(true);
        }}
      >
        <T>Rename service</T>
      </button>
      {renaming && (
        <Dialog label={gt`Rename service`} close={() => setRenaming(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void a.act(async () => {
                await run(connect.rename, { id: instance.id, name: name.trim() });
                setRenaming(false);
              });
            }}
          >
            <label>
              <T>Name</T>
              <input
                autoFocus
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <ErrorLine>{a.error}</ErrorLine>
            <button className="primary" disabled={a.busy || !name.trim()}>
              <T>Save</T>
            </button>
            <button type="button" onClick={() => setRenaming(false)}>
              <T>Cancel</T>
            </button>
          </form>
        </Dialog>
      )}

      <button
        className="text-button remove-service"
        disabled={a.busy}
        onClick={() => void a.act(() => run(connect.remove, instance.id))}
      >
        <T>Remove service</T>
      </button>
    </article>
  );
}
function Workspace({
  id,
  label,
  threadId,
  onThread,
  onBack,
  projectId,
  onProject,
}: {
  projectId: string;
  onProject: (id: string) => void;
  id: EnvironmentId;
  label: string;
  threadId: ThreadId | null;
  onThread: (id: ThreadId | null) => void;
  onBack: () => void;
}) {
  const state = useAtomValue(shell.stateValueAtom(id));
  const config = useAtomValue(server.configValueAtom(id));
  const access = useAtomValue(session.sessionStateValueAtom(id));
  const mayOperate = access !== null && sessionGrantsScope(access, AuthOrchestrationOperateScope);
  const snapshot = Option.getOrNull(state.snapshot);
  const m = useMessages();
  const gt = useGT();
  const presentation = useAtomValue(presentations.presentationAtom(id));
  const a = useAction();
  const projects = snapshot?.projects.filter((p) => !p.archivedAt) ?? [];
  const project =
    projects.find(
      (p) => p.id === (projectId || snapshot?.threads.find((t) => t.id === threadId)?.projectId),
    ) ?? projects[0];
  const [pagesByProject, setPagesByProject] = useState<Record<string, number>>({});
  const pageCount = pagesByProject[project?.id ?? ""] ?? 0;
  const scope = { environmentId: id, projectIds: project ? [project.id] : null };
  const older = useAtomValue(olderThreads.pagesAtom(scope, pageCount));
  const allThreads = new Map(older.reads.flatMap((page) => page.threads).map((t) => [t.id, t]));
  for (const t of snapshot?.threads ?? []) allThreads.set(t.id, t);
  const rows = [...allThreads.values()].filter((t) => t.projectId === project?.id && !t.archivedAt);

  const models =
    config?.providers.flatMap((p) =>
      p.models.map((model) => ({
        selection: { instanceId: p.instanceId, model: model.slug },
        label: `${p.displayName ?? p.driver} · ${model.name}`,
      })),
    ) ?? [];
  const [chosenModel, setChosenModel] = useState("");
  const selectedModel =
    models.find((m) => JSON.stringify(m.selection) === chosenModel)?.selection ??
    models.find(
      (m) =>
        m.selection.instanceId === project?.defaultModelSelection?.instanceId &&
        m.selection.model === project.defaultModelSelection.model,
    )?.selection ??
    models[0]?.selection;
  return (
    <div className={`workspace ${threadId ? "has-chat" : ""}`}>
      <aside className="thread-list">
        <div className="workspace-heading">
          <button className="text-button" onClick={onBack}>
            ← <T>Hosts</T>
          </button>
          <h2>{label}</h2>
          <small className="muted" role="status">
            {presentation ? connectionStatusText(presentation.connection, m) : state.status}
          </small>
        </div>
        <label className="project-picker">
          <T>Project</T>
          <select
            value={project?.id ?? ""}
            onChange={(e) => {
              onProject(e.target.value);
              setChosenModel("");
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <label className="project-picker">
          <T>Model for new tasks</T>
          <select
            value={selectedModel ? JSON.stringify(selectedModel) : ""}
            onChange={(e) => setChosenModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={JSON.stringify(m.selection)} value={JSON.stringify(m.selection)}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="primary new-thread"
          disabled={!project || !selectedModel || !mayOperate || a.busy}
          onClick={() =>
            void a.act(async () => {
              if (!project || !selectedModel) return;
              const newId = ThreadId.make(crypto.randomUUID());
              await run(threads.create, {
                environmentId: id,
                input: {
                  threadId: newId,
                  projectId: project.id,
                  title: gt`New conversation`,
                  modelSelection: selectedModel,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                },
              });
              onThread(newId);
            })
          }
        >
          + <T>New conversation</T>
        </button>
        <ErrorLine>
          {a.error ||
            (!presentation?.connection.awaitingApproval &&
              (presentation?.connection.error || Option.getOrNull(state.error)))}
        </ErrorLine>
        {presentation?.connection.phase !== "connected" && (
          <button onClick={() => void a.act(() => run(catalog.retryNow, id))} disabled={a.busy}>
            <T>Retry connection</T>
          </button>
        )}
        {access && !mayOperate && (
          <p className="notice">
            <T>This session is read only.</T>
          </p>
        )}
        <nav aria-label={gt`Conversations`}>
          {rows.map((t) => (
            <button
              key={t.id}
              className={`thread-row ${t.id === threadId ? "selected" : ""}`}
              onClick={() => onThread(t.id)}
            >
              <span>{t.title}</span>
              <small>
                {t.status}
                {t.pendingRuntimeRequest ? " · !" : ""}
              </small>
            </button>
          ))}
        </nav>
        {older.frontier && (
          <button
            disabled={older.status === "pending"}
            onClick={() => {
              if (older.status === "failed") olderThreads.retryPages(registry, scope, pageCount);
              else if (project)
                setPagesByProject((old) => ({ ...old, [project.id]: pageCount + 1 }));
            }}
          >
            {older.status === "failed" ? <T>Retry</T> : <T>Load older conversations</T>}
          </button>
        )}
        {!snapshot && (
          <div className="empty compact">
            <T>Connecting to your host…</T>
          </div>
        )}
      </aside>
      {threadId ? (
        <Chat
          key={`${id}:${threadId}`}
          environmentId={id}
          threadId={threadId}
          cwd={project?.workspaceRoot ?? ""}
          mayOperate={mayOperate}
          onBack={() => onThread(null)}
        />
      ) : (
        <div className="conversation-placeholder">
          <h2>
            <T>No conversation selected</T>
          </h2>
          <p>
            <T>Choose a conversation or start a new task on your computer.</T>
          </p>
        </div>
      )}
    </div>
  );
}
function Chat({
  environmentId,
  threadId,
  mayOperate,
  onBack,
  cwd,
}: {
  cwd: string;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  mayOperate: boolean;
  onBack: () => void;
}) {
  const result = useAtomValue(details.stateAtom(environmentId, threadId));
  const state = AsyncResult.getOrElse(result, () => null);
  const projection = state ? Option.getOrNull(state.data) : null;
  const [text, setText] = useState("");
  const [file, setFile] = useState<string | null>(null);
  const [images, setImages] = useState<UploadChatAttachment[]>([]);
  const action = useAction();
  const gt = useGT();
  const scroll = useRef<HTMLDivElement>(null);
  const beforeHistory = useRef<{ height: number; top: number } | null>(null);
  const following = useRef(true);
  useEffect(() => {
    if (!projection || !scroll.current) return;
    if (beforeHistory.current) {
      scroll.current.scrollTop =
        beforeHistory.current.top + scroll.current.scrollHeight - beforeHistory.current.height;
      beforeHistory.current = null;
    } else if (following.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [projection]);
  const thread = projection?.thread;
  const queue = projection ? deriveThreadQueueWorkflowState(projection) : null;
  const running = queue?.activeRun != null;
  const pending = projection
    ? derivePendingThreadRequests(projection)
    : { approvals: [], userInputs: [] };
  const submit = () =>
    action.act(async () => {
      if (!thread || (!text.trim() && !images.length)) return;
      const input = text;
      await run(threads.startTurn, {
        environmentId,
        input: {
          threadId,
          message: {
            messageId: MessageId.make(crypto.randomUUID()),
            role: "user",
            text: input,
            attachments: images,
          },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          dispatchMode: running ? "queue" : "start",
          resendAfterSocketLoss: false,
        },
      });
      setText("");
      setImages([]);
      following.current = true;
    });
  return (
    <section className="chat">
      <div className="chat-heading">
        <button className="mobile-back" onClick={onBack}>
          ←{" "}
          <span>
            <T>Conversations</T>
          </span>
        </button>
        <div>
          <h2>{thread?.title ?? <T>Loading conversation…</T>}</h2>
          <small className="muted">{thread?.modelSelection.model}</small>
        </div>
        {running && (
          <button
            disabled={action.busy || !mayOperate}
            onClick={() =>
              void action.act(() =>
                run(threads.interruptTurn, { environmentId, input: { threadId } }),
              )
            }
          >
            <T>Stop</T> ■
          </button>
        )}
      </div>
      <div
        className="messages"
        ref={scroll}
        onScroll={() => {
          const el = scroll.current;
          if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
        }}
      >
        {state?.history.hasMoreHistory && (
          <button
            disabled={action.busy}
            onClick={() =>
              void action.act(async () => {
                const el = scroll.current;
                if (el) beforeHistory.current = { height: el.scrollHeight, top: el.scrollTop };
                await run(threads.loadEarlierHistory, { environmentId, input: { threadId } });
              })
            }
          >
            <T>Load earlier messages</T>
          </button>
        )}
        {projection?.visibleTurnItems.map(({ item }) => (
          <TurnItem
            key={item.id}
            item={item}
            threadId={threadId}
            environmentId={environmentId}
            openFile={setFile}
          />
        ))}
        {pending.approvals.map((approval) => (
          <ApprovalCard
            key={approval.requestId}
            approval={approval}
            disabled={!mayOperate || action.busy}
            respond={(decision) =>
              action.act(() =>
                run(threads.respondToApproval, {
                  environmentId,
                  input: { threadId, requestId: approval.requestId, decision },
                }),
              )
            }
          />
        ))}
        {pending.userInputs.map((request) => (
          <Question
            key={request.requestId}
            request={request}
            disabled={!mayOperate || action.busy}
            dismiss={() =>
              action.act(() =>
                run(threads.dismissUserInput, {
                  environmentId,
                  input: { threadId, requestId: request.requestId },
                }),
              )
            }
            answer={(answers) =>
              action.act(() =>
                run(threads.respondToUserInput, {
                  environmentId,
                  input: { threadId, requestId: request.requestId, answers },
                }),
              )
            }
          />
        ))}
        {queue?.queuedRuns.map((queued) => (
          <article key={queued.run.id} className="message card">
            <small>
              <T>Queued message</T>
            </small>
            <Markdown text={queued.text} onOpenFile={setFile} />
            {queued.attachments.map((attachment) => (
              <Attachment
                key={attachment.id}
                attachment={attachment}
                environmentId={environmentId}
              />
            ))}
            <button
              disabled={!mayOperate || action.busy}
              onClick={() =>
                void action.act(() =>
                  run(threads.cancelQueuedRun, {
                    environmentId,
                    input: { threadId, runId: queued.run.id },
                  }),
                )
              }
            >
              <T>Cancel queued message</T>
            </button>
          </article>
        ))}
        {!projection && (
          <p className="muted">
            <T>Loading messages…</T>
          </p>
        )}
      </div>
      {file && thread && (
        <FilePreview
          environmentId={environmentId}
          threadId={threadId}
          cwd={thread.worktreePath ?? cwd}
          path={file}
          close={() => setFile(null)}
        />
      )}
      <footer className="composer">
        <ErrorLine>{action.error || (state ? Option.getOrNull(state.error) : "")}</ErrorLine>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            aria-label={gt`Message`}
            placeholder={gt`Message your agent…`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={!mayOperate}
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-actions">
            <label className="file-button">
              + <T>Image</T>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                disabled={action.busy || !mayOperate}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void action.act(async () => {
                    const limit = getProviderAttachmentLimitError([
                      ...images,
                      ...files.map((file) => ({
                        type: "image" as const,
                        mimeType: file.type,
                        sizeBytes: file.size,
                      })),
                    ]);
                    if (limit) throw new Error(limit);
                    const next = await Promise.all(files.map(readImage));
                    setImages([...images, ...next]);
                  });
                }}
              />
            </label>
            <span className="muted">
              {running ? <T>Agent is working</T> : <T>Runs on your computer</T>}
            </span>
            <button
              className="primary"
              disabled={!mayOperate || !thread || action.busy || (!text.trim() && !images.length)}
            >
              {running ? <T>Queue</T> : <T>Send</T>} ↑
            </button>
          </div>
          {images.length > 0 && (
            <button type="button" className="text-button" onClick={() => setImages([])}>
              <T>Remove attached images</T> ({images.length})
            </button>
          )}
        </form>
      </footer>
    </section>
  );
}
function TurnItem({
  item,
  environmentId,
  threadId,
  openFile,
}: {
  threadId: ThreadId;
  item: OrchestrationV2ThreadProjection["turnItems"][number];
  environmentId: EnvironmentId;
  openFile: (path: string) => void;
}) {
  if (item.type === "user_message" || item.type === "assistant_message")
    return (
      <article className={`message ${item.type === "user_message" ? "user" : "assistant"}`}>
        <div className="message-role">
          {item.type === "user_message" ? <T>You</T> : <T>Agent</T>}
        </div>
        <Markdown text={item.text} onOpenFile={openFile} />
        {"attachments" in item &&
          item.attachments?.map((a) => (
            <Attachment key={a.id} attachment={a} environmentId={environmentId} />
          ))}
      </article>
    );
  if (item.type === "reasoning")
    return (
      <details className="activity">
        <summary>
          <T>Thinking</T>
        </summary>
        <Markdown text={item.text} />
      </details>
    );
  if (item.type === "proposed_plan")
    return (
      <article className="message">
        <Markdown text={item.markdown} />
      </article>
    );
  if (item.type === "file_change")
    return (
      <details className="activity">
        <summary>
          {item.fileName}{" "}
          <span className="muted">
            +{item.additions ?? 0} −{item.deletions ?? 0}
          </span>
        </summary>
        <button onClick={() => openFile(item.fileName)}>
          <T>Open file</T>
        </button>
        {item.changes?.map((change) => (
          <button key={change.path} onClick={() => openFile(change.path)}>
            {change.operation} · {change.path}
          </button>
        ))}
        <pre>{item.diffStr ?? item.newStr ?? item.oldStr ?? ""}</pre>
      </details>
    );
  if (item.type === "command_execution" || item.type === "dynamic_tool")
    return <ToolActivity item={item} environmentId={environmentId} threadId={threadId} />;
  if (item.type === "todo_list")
    return (
      <ul className="activity">
        {item.steps.map((step) => (
          <li key={step.id}>
            {step.status} · {step.text}
          </li>
        ))}
      </ul>
    );
  if (item.type === "error") return <ErrorLine>{item.failure.message}</ErrorLine>;
  if (item.type === "system_notice" || item.type === "run_interrupt_result")
    return <p className="notice">{item.message}</p>;
  if (item.type === "subagent")
    return (
      <details className="activity">
        <summary>
          {item.title ?? item.driver} · {item.status}
        </summary>
        <Markdown text={item.result ?? item.progress ?? item.prompt} onOpenFile={openFile} />
      </details>
    );
  if (
    (item.type === "secret_request" && item.secretStatus === "pending") ||
    (item.type === "link_request" && item.linkStatus === "pending") ||
    (item.type === "handoff_request" && item.handoffStatus === "pending") ||
    (item.type === "feedback_request" && item.feedbackStatus === "pending") ||
    (item.type === "browser_open_request" && item.browserStatus === "pending")
  )
    return (
      <article className="request card">
        <h3>
          <T>Action needed</T>
        </h3>
        <p>
          <T>Open this conversation in Kode on your computer to handle this request.</T>
        </p>
      </article>
    );
  return null;
}
function ToolActivity({
  item,
  environmentId,
  threadId,
}: {
  item: Extract<
    OrchestrationV2ThreadProjection["turnItems"][number],
    { type: "command_execution" | "dynamic_tool" }
  >;
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="activity" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {item.title ?? (item.type === "command_execution" ? item.input : item.toolName)} ·{" "}
        {item.status}
      </summary>
      {open && <ToolOutput item={item} environmentId={environmentId} threadId={threadId} />}
    </details>
  );
}
function ToolOutput({
  item,
  environmentId,
  threadId,
}: {
  item: Extract<
    OrchestrationV2ThreadProjection["turnItems"][number],
    { type: "command_execution" | "dynamic_tool" }
  >;
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  if (item.outputOmitted)
    return <FullToolOutput item={item} environmentId={environmentId} threadId={threadId} />;
  return (
    <pre>
      {typeof item.output === "string"
        ? item.output
        : JSON.stringify(item.output ?? item.input, null, 2)}
    </pre>
  );
}
function FullToolOutput({
  item,
  environmentId,
  threadId,
}: {
  item: OrchestrationV2ThreadProjection["turnItems"][number];
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const result = useAtomValue(turnItem({ environmentId, input: { threadId, itemId: item.id } }));
  if (result._tag === "Failure")
    return (
      <p role="alert">
        <T>Could not load tool output.</T>
      </p>
    );
  if (result._tag !== "Success")
    return (
      <p>
        <T>Loading…</T>
      </p>
    );
  const full = result.value.item;
  if (full?.type !== "command_execution" && full?.type !== "dynamic_tool") return null;
  return (
    <pre>
      {typeof full.output === "string"
        ? full.output
        : JSON.stringify(full.output ?? full.input, null, 2)}
    </pre>
  );
}
function ErrorLine({ children }: { children: ReactNode }) {
  return children ? (
    <p className="error" role="alert">
      {children}
    </p>
  ) : null;
}
async function readImage(file: File): Promise<UploadChatAttachment> {
  if (!isProviderSendTurnSupportedImageMimeType(file.type))
    throw new Error(m(msg("Choose a PNG, JPEG, WebP or GIF image.")));
  if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
    throw new Error(m(msg("Choose an image smaller than 10 MB.")));
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error(m(msg("Could not read image."))));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { type: "image", name: file.name, mimeType: file.type, sizeBytes: file.size, dataUrl };
}

function Attachment({
  attachment,
  environmentId,
}: {
  attachment: ChatAttachment;
  environmentId: EnvironmentId;
}) {
  const result = useAtomValue(
    assets.createUrl({
      environmentId,
      input: {
        resource: {
          _tag: "attachment",
          attachmentId: attachment.id,
          fileName: attachment.name,
          mimeType: attachment.mimeType,
          disposition: "inline",
        },
      },
    }),
  );
  const connection = useAtomValue(session.preparedConnectionValueAtom(environmentId));
  const value = assetUrlStateFromResult(
    result,
    Option.isSome(connection) ? connection.value.httpBaseUrl : null,
  );
  if (value._tag !== "Success") return <small>{attachment.name}</small>;
  return attachment.type === "image" ? (
    <a href={value.url} target="_blank" rel="noopener noreferrer">
      <img className="attachment" src={value.url} alt={attachment.name} />
    </a>
  ) : (
    <a href={value.url} target="_blank" rel="noopener noreferrer">
      {attachment.name}
    </a>
  );
}
function FilePreview({
  environmentId,
  cwd,
  path,
  close,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  cwd: string;
  path: string;
  close: () => void;
}) {
  const access = useAtomValue(session.sessionStateValueAtom(environmentId));
  return (
    <Dialog label={path} close={close} className="file-preview">
      <div className="section-heading">
        <h2>{path}</h2>
        <button onClick={close}>
          <T>Close</T>
        </button>
      </div>
      {!access || !sessionGrantsScope(access, AuthFilesystemReadScope) ? (
        <p>
          <T>File access is not available for this session.</T>
        </p>
      ) : isWorkspaceImagePreviewPath(path) ? (
        <WorkspaceImage environmentId={environmentId} threadId={threadId} path={path} />
      ) : (
        <FileContents key={path} environmentId={environmentId} cwd={cwd} path={path} />
      )}
    </Dialog>
  );
}
function FileContents({
  environmentId,
  cwd,
  path,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  path: string;
}) {
  const result = useAtomValue(
    readFile({ environmentId, input: { cwd, relativePath: path.replace(/:\d+(?::\d+)?$/u, "") } }),
  );
  return result._tag === "Success" ? (
    <>
      {result.value.truncated && (
        <p>
          <T>This file is truncated.</T>
        </p>
      )}
      <pre>{result.value.contents}</pre>
    </>
  ) : result._tag === "Failure" ? (
    <p role="alert">
      <T>Could not read this file.</T>
    </p>
  ) : (
    <p>
      <T>Loading file…</T>
    </p>
  );
}
function WorkspaceImage({
  environmentId,
  threadId,
  path,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  path: string;
}) {
  const result = useAtomValue(
    assets.createUrl({
      environmentId,
      input: { resource: { _tag: "workspace-file", threadId, path } },
    }),
  );
  const connection = useAtomValue(session.preparedConnectionValueAtom(environmentId));
  const value = assetUrlStateFromResult(
    result,
    Option.isSome(connection) ? connection.value.httpBaseUrl : null,
  );
  return value._tag === "Success" ? (
    <img className="attachment" src={value.url} alt={path} />
  ) : value._tag === "Failure" ? (
    <p role="alert">
      <T>Could not read this file.</T>
    </p>
  ) : (
    <p>
      <T>Loading file…</T>
    </p>
  );
}
