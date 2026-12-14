import { useStopPhase } from "@t3tools/client-ui/stop-phase";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { minuteTick } from "@t3tools/client-runtime/clock";
import * as DateTime from "effect/DateTime";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed, snoozeWakeLabel } from "@t3tools/client-runtime/state/thread-settled";
import {
  sortPinnedThreadsByOrderKey,
  sortThreads,
} from "@t3tools/client-runtime/state/thread-sort";
import { relativeTime } from "@t3tools/client-runtime/state/thread-list";
import { AttachmentPicker, AttachmentStrip } from "./AttachmentPicker";
import { CopyButton } from "./CopyButton";
import { ModelPicker } from "./ModelPicker";
import {
  buildModelOptions,
  serverConfigForCwd,
  resolveNewTaskModelSelection,
  resolveDefaultableModelSelection,
} from "@t3tools/client-runtime/model-options";
import {
  type ComposerDraft,
  draftScope,
  readDraft,
  updateDraft,
  subscribeDraft,
  finishDraftSend,
  retainDraftScopes,
} from "./drafts";
import { ProviderPackageIcon } from "@t3tools/client-ui/provider-icon";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { Button } from "@t3tools/client-ui/button";
import { Input } from "@t3tools/client-ui/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "@t3tools/client-ui/select";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Folder,
  GitBranch,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  Plus,
  SquarePen,
  X,
} from "lucide-react";
import { assetUrlStateFromResult } from "@t3tools/client-runtime/state/assets";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { T, useGT, useMessages } from "gt-react";
import {
  EnvironmentId,
  ThreadId,
  MessageId,
  type OrchestrationV2ThreadProjection,
  type ModelSelection,
  type RuntimeMode,
  sessionGrantsScope,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
  type ChatAttachment,
} from "@t3tools/contracts";
import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { KodeConnectService } from "@t3tools/client-runtime/connect/v1";
import { parseKodeConnectReference } from "@t3tools/contracts/kode-connect";
import {
  canForkProjectedAssistantItem,
  deriveThreadQueueWorkflowState,
  type QueuedThreadRun,
} from "@t3tools/client-runtime/state/thread-workflows";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  connect,
  deviceAccess,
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
import { Markdown } from "./Markdown";
import { ApprovalCard, Question } from "./Requests";
import { useNavigation, navigate } from "./navigation";
import { Dialog } from "./Dialog";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { connectionStatusText } from "@t3tools/client-runtime/connection";

import { RemoteRequest } from "./RemoteRequests";
import { ActivityBar } from "./Activity";
import { Dictation, CommandMenu } from "./ComposerTools";
import { readAttachments, prepareAttachments } from "./uploads";
import { ProposedPlan, WorkspaceTools, WorktreePicker } from "./WorkspaceTools";
import { useAction } from "./useAction";
import { ConversationMenu, ArchiveList } from "./Conversations";
import {
  Archive,
  CheckSquare,
  Square,
  Pin,
  Clock,
  GitFork,
  Share2,
  CornerUpRight,
  Pencil,
} from "lucide-react";
export function App({
  startupError,
  defaultService,
}: {
  startupError: string;
  defaultService: string;
}) {
  const instances = useAtomValue(connect.instances);
  const available = useAtomValue(connect.managementAvailable);
  // The catalog must finish hydrating before deciding which accounts have signed out.
  useEffect(() => {
    if (available)
      retainDraftScopes(
        new Set(
          instances.flatMap((instance) => (instance.account ? [draftScope(instance, "")] : [])),
        ),
      );
  }, [instances, available]);
  const gt = useGT();
  const route = useNavigation();
  const initialLogin = useAction();
  const hostedHere = defaultService === location.origin && location.protocol === "https:";
  const needsHostedService =
    hostedHere && !instances.some((instance) => instance.serviceId === defaultService);
  const [adding, setAdding] = useState(false);
  const selectedInstance = instances.find((i) => i.id === route.service);
  const selectedHost = selectedInstance?.environments.find(
    (e) => e.environmentId === route.host && e.selected,
  );
  const lastRoutes = useRef(new Map<string, { project: string; thread: ThreadId | null }>());
  const choose = (instance: string, id: EnvironmentId) => {
    if (route.service && route.host)
      lastRoutes.current.set(JSON.stringify([route.service, route.host]), {
        project: route.project,
        thread: route.thread,
      });
    navigate({
      service: instance,
      host: id,
      ...lastRoutes.current.get(JSON.stringify([instance, id])),
    });
  };
  return (
    <main className="fixed inset-x-0 top-[var(--app-top,0px)] flex h-[var(--app-height,100dvh)] min-h-0 flex-col overflow-hidden">
      {!selectedHost && (
        <header className="flex h-16 shrink-0 items-center justify-between px-5 pt-[env(safe-area-inset-top)]">
          <h1 className="text-title font-semibold">
            <T>Connect</T>
          </h1>
          <Button
            variant="ghost"
            size="icon-xl"
            aria-label={gt`Add service`}
            onClick={() => setAdding(true)}
            disabled={!available}
          >
            <Plus />
          </Button>
        </header>
      )}
      {startupError && (
        <p
          role="alert"
          className="my-3 rounded-xl border border-danger-border bg-danger p-3 text-footnote text-danger-foreground whitespace-pre-wrap wrap-anywhere"
        >
          {startupError}
        </p>
      )}
      {selectedHost && selectedInstance?.account ? (
        <Workspace
          key={`${selectedInstance.id}:${selectedInstance.generation}:${selectedHost.environmentId}`}
          id={selectedHost.environmentId}
          draftAuthority={draftScope(selectedInstance, selectedHost.environmentId)}
          hostSwitcher={<HostSwitcher choose={choose} />}
          onChooseHost={choose}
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
        <section className="mx-auto min-h-0 w-full max-w-2xl flex-1 overflow-y-auto px-4 py-4">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="px-2 text-footnote font-medium text-foreground-muted">
              <T>Connect services</T>
            </h2>
          </div>
          {hostedHere && (
            <p className="mb-4 px-2 text-caption text-foreground-muted">
              <a href="/onboarding" className="underline underline-offset-4">
                <T>Installation and setup guide</T>
              </a>
            </p>
          )}
          <ErrorLine>{initialLogin.error}</ErrorLine>
          {available && needsHostedService && (
            <section className="mb-6 space-y-3 rounded-(--mobile-group-radius) bg-grouped-card p-4">
              <h2 className="text-headline font-medium">{new URL(defaultService).hostname}</h2>
              <p className="text-footnote text-foreground-muted">
                <T>Sign in to access your shared computers.</T>
              </p>
              <Button
                size="sm-touch"
                disabled={initialLogin.busy}
                onClick={() =>
                  void initialLogin.act(async () => {
                    const service = await run(connect.discover, {
                      origin: defaultService,
                      platform: "web",
                    });
                    const instanceId = await run(connect.add, {
                      name: new URL(defaultService).hostname,
                      service,
                      platform: "web",
                    });
                    const login = await run(connect.beginLogin, {
                      instanceId,
                      ownerId: owner(),
                      redirectUri: new URL("/connect-callback", location.origin).href,
                    });
                    location.assign(login.authorizationUrl);
                  })
                }
              >
                <T>Sign in</T>
              </Button>
            </section>
          )}
          {!available && (
            <p className="text-caption text-foreground-muted">
              <T>Opening secure browser storage… Use HTTPS and allow website storage.</T>
            </p>
          )}
          {instances
            .filter((i) => i.providerId === "kode-connect")
            .map((instance) => (
              <Service key={instance.id} instance={instance} choose={choose} />
            ))}
          {available &&
            !needsHostedService &&
            instances.filter((i) => i.providerId === "kode-connect").length === 0 && (
              <div className="flex flex-col items-center gap-4 px-6 py-12 text-center text-footnote text-foreground-muted">
                <h2>
                  <T>No Connect services</T>
                </h2>
                <p>
                  <T>Add a trusted Connect service to find your computers.</T>
                </p>
                <Button variant="default" size="sm-touch" onClick={() => setAdding(true)}>
                  <T>Add Connect service</T>
                </Button>
              </div>
            )}
        </section>
      )}
      {adding && <AddService initialAddress={defaultService} close={() => setAdding(false)} />}
    </main>
  );
}
function HostSwitcher({
  choose,
  compact = false,
}: {
  choose: (instance: string, id: EnvironmentId) => void;
  compact?: boolean;
}) {
  const instances = useAtomValue(connect.instances);
  const route = useNavigation();
  const action = useAction();
  const gt = useGT();
  const hosts = instances
    .filter((instance) => instance.providerId === "kode-connect" && instance.account)
    .flatMap((instance) =>
      instance.environments.map((host) => ({
        value: JSON.stringify([instance.id, host.environmentId]),
        label: host.label,
        instance,
        host,
      })),
    );
  return (
    <>
      <Select
        items={hosts}
        value={JSON.stringify([route.service, route.host])}
        disabled={action.busy}
        onValueChange={(value) => {
          const target = hosts.find((item) => item.value === value);
          if (!target || value === JSON.stringify([route.service, route.host])) return;
          void action.act(async () => {
            await run(connect.select, {
              providerId: "kode-connect",
              instanceId: target.instance.id,
              environmentId: target.host.environmentId,
            });
            choose(target.instance.id, target.host.environmentId);
          });
        }}
      >
        <SelectTrigger
          variant="ghost"
          size={compact ? "icon" : "touch"}
          aria-label={gt`Switch computer`}
        >
          {compact ? <Monitor /> : <SelectValue />}
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {hosts.map((item) => (
            <SelectItem key={item.value} value={item.value} size="touch">
              <span className="block max-w-72">
                <span className="block truncate">{item.label}</span>
                <span className="block truncate text-caption text-foreground-muted">
                  {item.instance.name} ·{" "}
                  {item.host.availability === "online" ? <T>Online</T> : <T>Offline</T>}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <ErrorLine>{action.error}</ErrorLine>
    </>
  );
}
function AddService({ close, initialAddress }: { close: () => void; initialAddress: string }) {
  const [address, setAddress] = useState(initialAddress);
  const [review, setReview] = useState<KodeConnectService | null>(null);
  const action = useAction();
  const gt = useGT();
  return (
    <Dialog label={gt`Add Connect service`} close={close}>
      <form
        className="space-y-5 [&_label]:grid [&_label]:gap-2 [&_label]:text-footnote"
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
          <Input
            size="lg"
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
          <div className="mt-5 space-y-3 text-caption leading-relaxed [&_dt]:text-foreground-muted [&_dd]:mb-3 [&_dd]:font-mono [&_dd]:break-all">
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
        <Button type="submit" variant="default" size="sm-touch" disabled={action.busy}>
          {review ? <T>Trust and add service</T> : <T>Check service</T>}
        </Button>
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
  const [removing, setRemoving] = useState(false);
  const [managing, setManaging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(instance.name);
  return (
    <section className="mb-6">
      <div className="mb-2 flex items-center justify-between gap-3 px-2">
        <div className="min-w-0">
          <h2 className="truncate text-footnote font-medium text-foreground-muted">
            {instance.name}
          </h2>
          <p className="truncate text-caption text-foreground-muted">
            {instance.account?.subject ?? instance.serviceId}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-xl"
          aria-label={gt`Manage service`}
          onClick={() => setManaging(true)}
        >
          <MoreHorizontal />
        </Button>
      </div>
      <div className="overflow-hidden rounded-(--mobile-group-radius) bg-grouped-card">
        {instance.account ? (
          instance.environments.map((host) => (
            <button
              type="button"
              key={host.environmentId}
              disabled={a.busy}
              className="flex min-h-18 w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-row-hover disabled:opacity-45 [&+button]:border-t [&+button]:border-separator"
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
              <Monitor aria-hidden className="size-6 shrink-0 text-icon" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base">{host.label}</span>
                <span className="mt-1 flex items-center gap-1.5 text-caption text-foreground-muted">
                  <span
                    className={
                      host.availability === "online"
                        ? "size-1.5 rounded-full bg-[#059669] dark:bg-[#34d399]"
                        : "size-1.5 rounded-full bg-foreground-muted"
                    }
                  />
                  {host.availability === "online" ? <T>Online</T> : <T>Offline</T>}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 text-chevron" />
            </button>
          ))
        ) : (
          <div className="flex items-center justify-between gap-3 p-4">
            <span className="text-footnote text-foreground-muted">
              <T>Signed out</T>
            </span>
            <Button
              variant="default"
              size="sm-touch"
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
              <T>Sign in</T>
            </Button>
          </div>
        )}
        {instance.account && instance.environments.length === 0 && (
          <p className="p-4 text-footnote text-foreground-muted">
            <T>No shared computers found. Sign in with the account that owns your host.</T>
          </p>
        )}
      </div>
      <ErrorLine>{a.error || instance.error?.detail}</ErrorLine>
      {managing && (
        <Dialog label={instance.name} close={() => setManaging(false)}>
          <p className="mb-4 break-all text-footnote text-foreground-muted">{instance.serviceId}</p>
          <div className="flex flex-col gap-2">
            {instance.account && (
              <>
                <Button
                  variant="secondary"
                  size="sm-touch"
                  disabled={a.busy}
                  onClick={() => void a.act(() => run(connect.refresh, instance.id))}
                >
                  <T>Refresh</T>
                </Button>
                <Button
                  variant="secondary"
                  size="sm-touch"
                  disabled={a.busy}
                  onClick={() =>
                    void a.act(async () => {
                      await run(connect.signOut, instance.id);
                      setManaging(false);
                    })
                  }
                >
                  <T>Sign out</T>
                </Button>
              </>
            )}
            <Button
              variant="secondary"
              size="sm-touch"
              onClick={() => {
                setManaging(false);
                setName(instance.name);
                setRenaming(true);
              }}
            >
              <T>Rename service</T>
            </Button>
            <Button
              variant="ghost-destructive"
              size="sm-touch"
              disabled={a.busy}
              onClick={() => {
                setManaging(false);
                setRemoving(true);
              }}
            >
              <T>Remove service</T>
            </Button>
          </div>
          <ErrorLine>{a.error}</ErrorLine>
        </Dialog>
      )}
      {removing && (
        <Dialog
          label={gt`Remove service`}
          close={() => {
            if (!a.busy) setRemoving(false);
          }}
        >
          <p className="mb-4 wrap-anywhere">{instance.serviceId}</p>
          <p className="text-footnote">
            <T>
              Removing this service signs you out and forgets this device key. You may need approval
              to reconnect.
            </T>
          </p>
          <ErrorLine>{a.error}</ErrorLine>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" disabled={a.busy} onClick={() => setRemoving(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              variant="destructive"
              disabled={a.busy}
              onClick={() =>
                void a.act(async () => {
                  await run(connect.remove, instance.id);
                  setRemoving(false);
                })
              }
            >
              <T>Remove service</T>
            </Button>
          </div>
        </Dialog>
      )}
      {renaming && (
        <Dialog label={gt`Rename service`} close={() => setRenaming(false)}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void a.act(async () => {
                await run(connect.rename, { id: instance.id, name: name.trim() });
                setRenaming(false);
              });
            }}
          >
            <label className="grid gap-2 text-footnote">
              <T>Name</T>
              <Input
                size="lg"
                autoFocus
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <ErrorLine>{a.error}</ErrorLine>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm-touch" onClick={() => setRenaming(false)}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="sm-touch" disabled={a.busy || !name.trim()}>
                <T>Save</T>
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
function Workspace({
  draftAuthority,
  id,
  hostSwitcher,
  onChooseHost,
  threadId,
  onThread,
  onBack,
  projectId,
  onProject,
}: {
  draftAuthority: string;
  projectId: string;
  onProject: (id: string) => void;
  id: EnvironmentId;
  hostSwitcher: ReactNode;
  onChooseHost: (instance: string, id: EnvironmentId) => void;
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
  const now = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  const allThreads = new Map(older.reads.flatMap((page) => page.threads).map((t) => [t.id, t]));
  for (const t of snapshot?.threads ?? []) allThreads.set(t.id, t);
  const sortedRows = sortThreads(
    [...allThreads.values()]
      .filter((t) => t.projectId === project?.id && !t.archivedAt)
      .map((thread) => presentThreadShell(id, thread)),
    "updated_at",
  );

  const awake = sortedRows.filter((row) => !effectiveSnoozed(row, { now: `${now}Z` }));
  const rows = [
    ...sortPinnedThreadsByOrderKey(awake.filter((row) => row.pinnedAt)),
    ...awake.filter((row) => !row.pinnedAt),
    ...sortedRows.filter((row) => effectiveSnoozed(row, { now: `${now}Z` })),
  ];
  const [selected, setSelected] = useState<ThreadId[] | null>(null);
  const selectedRows = selected ? rows.filter((row) => selected.includes(row.id)) : [];
  const [menu, setMenu] = useState<typeof rows | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const modelConfig = serverConfigForCwd(config, project?.workspaceRoot ?? null);
  const models = buildModelOptions(modelConfig, null, undefined, project?.id ?? null);
  const [chosenModel, setChosenModel] = useState<ModelSelection | null>(null);
  const [chosenRuntimeMode, setChosenRuntimeMode] = useState<RuntimeMode>("approval-required");
  const [choosingNewModel, setChoosingNewModel] = useState(false);
  const selectedModel = resolveNewTaskModelSelection({
    draftSelection: chosenModel,
    projectDefaultSelection: resolveDefaultableModelSelection(
      modelConfig,
      project?.defaultModelSelection ?? null,
      project?.id ?? null,
    ),
    stickySelection: null,
    modelOptions: models,
  });
  const selectedModelLabel =
    models.find(
      (model) =>
        model.selection.instanceId === selectedModel?.instanceId &&
        model.selection.model === selectedModel?.model,
    )?.label ?? selectedModel?.model;
  const [newPrompt, setNewPrompt] = useState("");
  const [newAttachments, setNewAttachments] = useState<ComposerDraft["attachments"]>([]);
  const [newPlan, setNewPlan] = useState(false);
  const attachFirst = (files: File[]) => {
    if (!mayOperate || !files.length) return;
    void a.act(async () => {
      const additions = await readAttachments(files, newAttachments);
      setNewAttachments((current) => [...current, ...additions]);
    });
  };
  const [base, setBase] = useState<{ project: string; branch: string } | null>(null);
  const baseRef = base?.project === project?.id ? (base?.branch ?? "") : "";
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const filteredRows = rows.filter((t) =>
    t.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[320px_minmax(0,1fr)]">
      <aside
        className={
          threadId
            ? "hidden min-h-0 flex-col border-r border-separator md:flex md:bg-drawer"
            : "flex min-h-0 flex-col md:border-r md:border-separator md:bg-drawer"
        }
      >
        <header className="flex h-16 shrink-0 items-center gap-2 px-2 pt-[env(safe-area-inset-top)]">
          <Button variant="ghost" size="icon-xl" onClick={onBack} aria-label={gt`Hosts`}>
            <ChevronLeft />
          </Button>
          <div className="min-w-0 flex-1">
            {hostSwitcher}
            <p className="truncate text-caption text-foreground-muted" role="status">
              {presentation ? connectionStatusText(presentation.connection, m) : state.status}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-xl"
            disabled={!project || !mayOperate}
            onClick={() => setCreating(true)}
            aria-label={gt`New conversation`}
          >
            <SquarePen />
          </Button>
        </header>
        <div className="space-y-3 px-4 pb-3 pt-2">
          <Select
            items={projects.map((p) => ({ value: p.id, label: p.title }))}
            value={project?.id ?? ""}
            onValueChange={(value) => {
              if (value) {
                setSelected(null);
                setSearch("");
                onProject(value);
                setChosenModel(null);
              }
            }}
          >
            <SelectTrigger size="touch" aria-label={gt`Project`}>
              <Folder />
              <SelectValue />
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {projects.map((p) => (
                <SelectItem size="touch" key={p.id} value={p.id}>
                  {p.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <div className="flex items-center gap-1">
            <Input
              type="search"
              aria-label={gt`Search conversations`}
              placeholder={gt`Search conversations`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {mayOperate && (
              <>
                <Button
                  variant="ghost-muted"
                  size="icon-xl"
                  aria-label={gt`Select conversations`}
                  title={gt`Select conversations`}
                  aria-pressed={!!selected}
                  onClick={() => setSelected(selected ? null : [])}
                >
                  <CheckSquare />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-xl"
                  aria-label={gt`Archived conversations`}
                  title={gt`Archived conversations`}
                  onClick={() => setShowArchive(true)}
                >
                  <Archive />
                </Button>
              </>
            )}
          </div>
          {selected && (
            <div className="flex justify-between">
              <Button variant="ghost" size="sm-touch" onClick={() => setSelected(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                variant="secondary"
                size="sm-touch"
                disabled={!selectedRows.length}
                onClick={() => setMenu(selectedRows)}
              >
                <T>Actions</T> ({selectedRows.length})
              </Button>
            </div>
          )}
          <ErrorLine>
            {a.error ||
              (!presentation?.connection.awaitingApproval &&
                (presentation?.connection.error || Option.getOrNull(state.error)))}
          </ErrorLine>
          {presentation?.connection.verificationCode && (
            <div className="space-y-1 text-sm">
              <p>
                <T>Match this code on the host or an approved device.</T>
              </p>
              <strong className="font-mono tracking-widest">
                {presentation.connection.verificationCode}
              </strong>
            </div>
          )}
          {presentation?.connection.phase !== "connected" && (
            <Button
              variant="secondary"
              size="sm-touch"
              onClick={() => void a.act(() => run(catalog.retryNow, id))}
              disabled={a.busy}
            >
              <T>Retry connection</T>
            </Button>
          )}
          {access &&
            sessionGrantsScope(access, AuthAccessWriteScope) &&
            presentation?.connection.phase === "connected" && <DeviceRequests environmentId={id} />}
          {access && !mayOperate && (
            <p className="text-caption text-foreground-muted">
              <T>This session is read only.</T>
            </p>
          )}
        </div>
        <nav
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4 md:px-2"
          aria-label={gt`Conversations`}
        >
          {filteredRows.map((t) => (
            <div
              className="group relative"
              key={t.id}
              onContextMenu={(event) => {
                if (mayOperate && !selected) {
                  event.preventDefault();
                  setMenu([t]);
                }
              }}
            >
              <button
                type="button"
                key={t.id}
                aria-current={t.id === threadId ? "page" : undefined}
                className={
                  t.id === threadId
                    ? "block w-full cursor-pointer bg-thread-selected px-5 py-2.5 text-left text-thread-selected-foreground md:rounded-xl md:px-3"
                    : "block w-full cursor-pointer px-5 py-2.5 text-left hover:bg-row-hover md:rounded-xl md:px-3"
                }
                aria-pressed={selected ? selected.includes(t.id) : undefined}
                onClick={() => {
                  if (selected) {
                    setSelected(
                      selected.includes(t.id)
                        ? selected.filter((id) => id !== t.id)
                        : [...selected, t.id],
                    );
                    return;
                  }
                  if (mayOperate && hasUnseenCompletion(t))
                    void a.act(() =>
                      run(threads.visit, {
                        environmentId: id,
                        input: {
                          threadId: t.id,
                          visitedAt: DateTime.formatIso(DateTime.nowUnsafe()),
                          opened: true,
                        },
                      }),
                    );
                  onThread(t.id);
                }}
              >
                <span className="flex items-start gap-2">
                  {selected &&
                    (selected.includes(t.id) ? (
                      <CheckSquare aria-hidden className="mt-1 size-4 shrink-0 text-primary-text" />
                    ) : (
                      <Square aria-hidden className="mt-1 size-4 shrink-0 text-foreground-muted" />
                    ))}
                  {hasUnseenCompletion(t) && (
                    <span
                      className="mt-2 size-2 shrink-0 rounded-full bg-primary"
                      aria-label={gt`Unread`}
                    />
                  )}
                  {t.source.pinnedAt && (
                    <Pin className="mt-1 size-3.5 shrink-0 text-primary-text" />
                  )}
                  {t.snoozedUntil && effectiveSnoozed(t, { now: `${now}Z` }) && (
                    <span className="mt-1 flex items-center gap-1 text-caption text-foreground-muted">
                      <Clock className="size-3.5" />
                      {snoozeWakeLabel(t.snoozedUntil, { now: `${now}Z` }, m)}
                    </span>
                  )}
                  <span className="line-clamp-2 min-w-0 flex-1 text-base font-medium">
                    {t.title}
                  </span>
                  <time
                    dateTime={t.updatedAt}
                    className="shrink-0 text-caption text-foreground-muted"
                  >
                    {relativeTime(t.updatedAt, Date.parse(`${now}Z`), m)}
                  </time>
                  {t.source.pendingRuntimeRequest && (
                    <span
                      className="mt-1 size-2 shrink-0 rounded-full bg-warning-foreground"
                      aria-label={gt`Action needed`}
                    />
                  )}
                </span>
                <span className="mt-1 flex items-center gap-2 pr-8 text-caption text-foreground-muted">
                  <ThreadStatus
                    status={t.source.status}
                    pending={Boolean(t.source.pendingRuntimeRequest)}
                  />
                  {t.branch && (
                    <>
                      <span aria-hidden>·</span>
                      <GitBranch aria-hidden className="size-3" />
                      <span className="truncate">{t.branch}</span>
                    </>
                  )}
                </span>
                <span className="mt-2.5 block h-px bg-separator md:hidden" />
              </button>
              {mayOperate && !selected && (
                <div className="absolute right-2 bottom-1">
                  <Button
                    size="icon-sm-pill"
                    variant="ghost-muted"
                    aria-label={gt`Conversation actions`}
                    onClick={() => setMenu([t])}
                  >
                    <MoreHorizontal />
                  </Button>
                </div>
              )}
            </div>
          ))}
          {snapshot && filteredRows.length === 0 && (
            <div className="px-6 py-10 text-center text-footnote text-foreground-muted">
              {search ? (
                <T>No matching conversations</T>
              ) : (
                <T>No conversations yet. Start a new task.</T>
              )}
            </div>
          )}
          {older.frontier && (
            <div className="px-4 py-2">
              <Button
                variant="ghost"
                size="sm-touch"
                disabled={older.status === "pending"}
                onClick={() => {
                  if (older.status === "failed")
                    olderThreads.retryPages(registry, scope, pageCount);
                  else if (project)
                    setPagesByProject((old) => ({ ...old, [project.id]: pageCount + 1 }));
                }}
              >
                {older.status === "failed" ? <T>Retry</T> : <T>Load older conversations</T>}
              </Button>
            </div>
          )}
          {!snapshot && (
            <p className="px-6 py-10 text-center text-footnote text-foreground-muted">
              <T>Connecting to your host…</T>
            </p>
          )}
        </nav>
        {project && (
          <ActivityBar
            key={project.id}
            environmentId={id}
            projectId={project.id}
            attention={rows.filter((t) => t.source.pendingRuntimeRequest).map((t) => t.id)}
          />
        )}
      </aside>
      {threadId ? (
        <Chat
          key={`${id}:${threadId}`}
          environmentId={id}
          draftAuthority={draftAuthority}
          threadId={threadId}
          projects={projects}
          mayOperate={mayOperate}
          onThread={onThread}
          onBack={() => onThread(null)}
          hostSwitcher={<HostSwitcher choose={onChooseHost} compact />}
        />
      ) : (
        <div className="hidden flex-col items-center justify-center gap-4 px-8 text-center md:flex">
          <MessageSquare aria-hidden className="size-9 text-foreground-muted" />
          <h2 className="text-title font-medium">
            <T>No conversation selected</T>
          </h2>
          <p className="max-w-sm text-footnote text-foreground-muted">
            <T>Choose a conversation or start a new task on your computer.</T>
          </p>
          <Button
            variant="secondary"
            size="sm-touch"
            disabled={!project || !mayOperate}
            onClick={() => setCreating(true)}
          >
            <SquarePen />
            <T>New conversation</T>
          </Button>
        </div>
      )}
      {menu && (
        <ConversationMenu
          items={menu}
          now={`${now}Z`}
          environmentId={id}
          close={() => {
            setMenu(null);
            setSelected(null);
          }}
          removed={(removed) => {
            if (removed === threadId) onThread(null);
          }}
        />
      )}
      {showArchive && <ArchiveList environmentId={id} close={() => setShowArchive(false)} />}
      {creating && (
        <Dialog
          label={gt`New conversation`}
          close={() => {
            if (!a.busy) setCreating(false);
          }}
        >
          <form
            className="space-y-5"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              if (event.dataTransfer.files.length) {
                event.preventDefault();
                attachFirst(Array.from(event.dataTransfer.files));
              }
            }}
            onSubmit={(event) => {
              event.preventDefault();
              void a.act(async () => {
                if (!project || !selectedModel || !mayOperate) return;
                const routeAtLaunch = location.hash;
                const newId = ThreadId.make(crypto.randomUUID());
                const prompt = newPrompt.trim();
                const start = Boolean(prompt || newAttachments.length);
                if (baseRef && !start) return;
                const initial = {
                  projectId: project.id,
                  title: prompt.slice(0, 80) || gt`New conversation`,
                  modelSelection: selectedModel,
                  runtimeMode: chosenRuntimeMode,
                  interactionMode: newPlan ? ("plan" as const) : ("default" as const),
                  branch: null,
                  worktreePath: null,
                };
                if (start) {
                  await run(threads.startTurn, {
                    environmentId: id,
                    input: {
                      threadId: newId,
                      message: {
                        messageId: MessageId.make(crypto.randomUUID()),
                        role: "user",
                        text: prompt,
                        attachments: await prepareAttachments(id, newAttachments),
                      },
                      modelSelection: selectedModel,
                      runtimeMode: chosenRuntimeMode,
                      interactionMode: initial.interactionMode,
                      resendAfterSocketLoss: false,
                      bootstrap: {
                        createThread: {
                          ...initial,
                          createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
                        },
                        ...(baseRef
                          ? {
                              prepareWorktree: {
                                projectCwd: project.workspaceRoot,
                                baseBranch: baseRef,
                                requireWorktree: true,
                              },
                            }
                          : {}),
                      },
                    },
                  });
                } else
                  await run(threads.create, {
                    environmentId: id,
                    input: { ...initial, threadId: newId },
                  });
                setNewPrompt("");
                setNewAttachments([]);
                setNewPlan(false);
                setBase(null);
                setCreating(false);
                if (location.hash === routeAtLaunch) onThread(newId);
              });
            }}
          >
            <div className="space-y-2">
              <p className="text-footnote text-foreground-muted">
                <T>Project</T>
              </p>
              <Select
                disabled={a.busy}
                items={projects.map((p) => ({ value: p.id, label: p.title }))}
                value={project?.id ?? ""}
                onValueChange={(value) => {
                  if (value) {
                    onProject(value);
                    setChosenModel(null);
                  }
                }}
              >
                <SelectTrigger size="touch" aria-label={gt`Project`}>
                  <Folder />
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {projects.map((p) => (
                    <SelectItem size="touch" key={p.id} value={p.id}>
                      {p.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="space-y-2">
              <p className="text-footnote text-foreground-muted">
                <T>Model for new tasks</T>
              </p>
              <Button
                variant="secondary"
                size="sm-touch"
                disabled={!selectedModel || a.busy}
                onClick={() => setChoosingNewModel(true)}
              >
                {selectedModelLabel ?? <T>No available models</T>}
                <ChevronRight />
              </Button>
            </div>
            {project && access && sessionGrantsScope(access, AuthSourceControlWriteScope) && (
              <WorktreePicker
                key={project.id}
                environmentId={id}
                cwd={project.workspaceRoot}
                value={baseRef}
                change={(branch) => setBase({ project: project.id, branch })}
              />
            )}
            <AttachmentStrip
              attachments={newAttachments}
              disabled={a.busy}
              remove={(id) => setNewAttachments((items) => items.filter((item) => item.id !== id))}
            />
            <textarea
              disabled={a.busy}
              onPaste={(event) => {
                if (event.clipboardData.files.length) {
                  event.preventDefault();
                  attachFirst(Array.from(event.clipboardData.files));
                }
              }}
              rows={3}
              className="w-full resize-y rounded-xl border border-border bg-composer-surface p-3"
              value={newPrompt}
              onChange={(event) => setNewPrompt(event.target.value)}
              placeholder={gt`Describe your task…`}
              aria-label={gt`First message`}
            />
            <ErrorLine>{a.error}</ErrorLine>
            <div className="flex flex-wrap items-center gap-2">
              <AttachmentPicker disabled={a.busy || !mayOperate} attach={attachFirst} />
              <label className="mr-auto flex min-h-11 items-center gap-2 text-footnote">
                <input
                  type="checkbox"
                  checked={newPlan}
                  disabled={a.busy}
                  onChange={(event) => setNewPlan(event.target.checked)}
                />
                <T>Plan mode</T>
              </label>
              <Button
                type="submit"
                size="sm-touch"
                disabled={
                  !project ||
                  !selectedModel ||
                  !mayOperate ||
                  a.busy ||
                  (!!baseRef && !newPrompt.trim() && !newAttachments.length)
                }
              >
                <SquarePen />
                <T>New conversation</T>
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {creating && choosingNewModel && selectedModel && (
        <ModelPicker
          models={models}
          selection={selectedModel}
          runtimeMode={chosenRuntimeMode}
          prompt={newPrompt}
          environmentId={id}
          cwd={project?.workspaceRoot ?? ""}
          config={modelConfig ?? null}
          close={() => setChoosingNewModel(false)}
          apply={(selection, mode, prompt) => {
            setNewPrompt(prompt);
            setChosenModel(selection);
            setChosenRuntimeMode(mode);
            setChoosingNewModel(false);
          }}
        />
      )}
    </div>
  );
}
function ThreadStatus({ status, pending }: { status: string; pending: boolean }) {
  if (pending)
    return (
      <span className="text-warning-foreground">
        <T>Action needed</T>
      </span>
    );
  switch (status) {
    case "preparing":
      return <T>Setting up</T>;
    case "queued":
      return <T>Queued</T>;
    case "starting":
    case "running":
      return (
        <span className="text-primary-text">
          <T>Working</T>
        </span>
      );
    case "waiting":
      return <T>Waiting</T>;
    case "failed":
      return (
        <span className="text-danger-foreground">
          <T>Failed</T>
        </span>
      );
    case "completed":
      return <T>Done</T>;
    case "interrupted":
    case "cancelled":
      return <T>Stopped</T>;
    default:
      return <T>Ready</T>;
  }
}

function Chat({
  hostSwitcher,
  draftAuthority,
  environmentId,
  threadId,
  mayOperate,
  onBack,
  onThread,
  projects,
}: {
  hostSwitcher: ReactNode;
  draftAuthority: string;
  projects: ReadonlyArray<{ id: string; workspaceRoot: string }>;
  onThread: (id: ThreadId) => void;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  mayOperate: boolean;
  onBack: () => void;
}) {
  const config = useAtomValue(server.configValueAtom(environmentId));
  const connection = useAtomValue(presentations.presentationAtom(environmentId));
  const resolve = useMessages();
  const result = useAtomValue(details.stateAtom(environmentId, threadId));
  const state = AsyncResult.getOrElse(result, () => null);
  const projection = state ? Option.getOrNull(state.data) : null;
  const draft = useSyncExternalStore(
    (changed) => subscribeDraft(draftAuthority, threadId, changed),
    () => readDraft(draftAuthority, threadId),
  );
  const text = draft.text;
  const setText = (text: string) =>
    updateDraft(draftAuthority, threadId, (draft) => ({
      ...draft,
      text,
      revision: draft.revision + 1,
    }));
  const [composerFocused, setComposerFocused] = useState(false);
  const [editing, setEditing] = useState<{ id: QueuedThreadRun["run"]["id"]; text: string } | null>(
    null,
  );
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [file, setFile] = useState<string | null>(null);
  const attachments = draft.attachments;
  const setAttachments = (
    change: (attachments: typeof draft.attachments) => typeof draft.attachments,
  ) =>
    updateDraft(draftAuthority, threadId, (draft) => ({
      ...draft,
      attachments: change(draft.attachments),
    }));
  const action = useAction();
  const gt = useGT();
  const attach = (files: File[]) =>
    void action.act(async () => {
      if (!mayOperate || files.length === 0) return;
      const additions = await readAttachments(files, attachments);
      setAttachments((current) => [...current, ...additions]);
    });
  const scroll = useRef<HTMLDivElement>(null);
  const beforeHistory = useRef<{ height: number; top: number } | null>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  function jumpToLatest() {
    following.current = true;
    setShowJump(false);
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }
  // Keep the visible message anchored when history arrives or the agent streams a reply.
  useEffect(() => {
    if (!projection || !scroll.current) return;
    if (beforeHistory.current) {
      scroll.current.scrollTop =
        beforeHistory.current.top + scroll.current.scrollHeight - beforeHistory.current.height;
      beforeHistory.current = null;
    } else if (following.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [projection]);
  const thread = projection?.thread;
  const cwd = projects.find((project) => project.id === thread?.projectId)?.workspaceRoot ?? "";
  const modelConfig = serverConfigForCwd(config, thread?.worktreePath ?? cwd);
  const currentSelection = draft.modelSelection ?? thread?.modelSelection;
  const models = buildModelOptions(
    modelConfig,
    currentSelection ?? null,
    undefined,
    thread?.projectId ?? null,
  );
  const currentModel = models.find(
    (model) =>
      model.selection.instanceId === currentSelection?.instanceId &&
      model.selection.model === currentSelection?.model,
  );

  const composerExpanded =
    composerFocused || modelMenuOpen || text.length > 0 || attachments.length > 0;
  const provider = modelConfig?.providers.find(
    (provider) => provider.instanceId === currentSelection?.instanceId,
  );
  const providerIcon = provider ? providerClients.get(provider.driver)?.icon : undefined;
  const queue = projection ? deriveThreadQueueWorkflowState(projection) : null;
  const running = queue?.activeRun != null;
  const activeEdit =
    editing && queue?.queuedRuns.some((q) => q.run.id === editing.id) ? editing : null;
  const [stopPhase, setStopPhase] = useStopPhase({
    runId: queue?.activeRun?.id ?? null,
    canInterrupt: running,
    canOperateThread: mayOperate,
  });
  const hasSendableContent = Boolean(text.trim() || attachments.length);
  const showStop =
    (running && !hasSendableContent) || stopPhase === "pending" || stopPhase === "timedOut";
  const pending = projection
    ? derivePendingThreadRequests(projection)
    : { approvals: [], userInputs: [] };
  function pickCommand(choice: string) {
    if (!thread || !mayOperate || action.busy) return;
    if (choice === "/model") {
      setText("");
      setModelMenuOpen(true);
    } else if (choice === "/plan")
      void action.act(async () => {
        await run(threads.setInteractionMode, {
          environmentId,
          input: {
            threadId,
            interactionMode: thread.interactionMode === "plan" ? "default" : "plan",
          },
        });
        if (readDraft(draftAuthority, threadId).revision === draft.revision) setText("");
      });
    else {
      setText(choice);
      editor.current?.focus();
    }
  }
  const submit = (steer = false) => {
    if (!mayOperate) return;
    if (text === "/plan" || text === "/model") return pickCommand(text);
    return action.act(async () => {
      if (stopPhase === "landed") return;
      if (!thread || (!text.trim() && !attachments.length)) return;
      const sent = readDraft(draftAuthority, threadId);
      const input = sent.text;
      await run(threads.startTurn, {
        environmentId,
        input: {
          threadId,
          message: {
            messageId: MessageId.make(crypto.randomUUID()),
            role: "user",
            text: input,
            attachments: await prepareAttachments(environmentId, sent.attachments),
          },
          modelSelection: sent.modelSelection ?? thread.modelSelection,
          runtimeMode: sent.runtimeMode ?? thread.runtimeMode,
          interactionMode: thread.interactionMode,
          dispatchMode: running ? (steer ? "steer" : "queue") : "start",
          resendAfterSocketLoss: false,
        },
      });
      updateDraft(draftAuthority, threadId, (current) => finishDraftSend(current, sent));
      if (editor.current && readDraft(draftAuthority, threadId).text === "")
        editor.current.style.height = "auto";
      jumpToLatest();
    });
  };
  return (
    <section className="flex min-h-0 min-w-0 flex-col">
      <header className="flex min-h-16 shrink-0 items-center gap-2 px-3 pt-[env(safe-area-inset-top)]">
        <span className="md:hidden">
          <Button variant="ghost" size="icon-xl" aria-label={gt`Conversations`} onClick={onBack}>
            <ChevronLeft />
          </Button>
        </span>
        <div className="min-w-0 flex-1 px-1">
          <h2 className="truncate text-headline font-semibold">
            {thread?.title ?? <T>Loading conversation…</T>}
          </h2>
          <p className="truncate text-caption text-foreground-muted" role="status">
            {connection && connection.connection.phase !== "connected" ? (
              connectionStatusText(connection.connection, resolve)
            ) : pending.approvals.length > 0 ? (
              <T>Approval needed</T>
            ) : pending.userInputs.length > 0 ? (
              <T>Your input is needed</T>
            ) : running ? (
              <T>Agent is working</T>
            ) : (
              cwd.split(/[\\/]/).filter(Boolean).at(-1)
            )}
          </p>
        </div>
        {thread && (
          <WorkspaceTools
            environmentId={environmentId}
            threadId={threadId}
            cwd={thread.worktreePath ?? cwd}
            openFile={setFile}
            {...(mayOperate
              ? {
                  insert: (path: string) => {
                    const separator = text && !/\s$/.test(text) ? " " : "";
                    setText(
                      text +
                        separator +
                        "@" +
                        (/\s/.test(path) ? JSON.stringify(path) : path) +
                        " ",
                    );
                    editor.current?.focus();
                  },
                }
              : {})}
          />
        )}
        <span className="md:hidden">{hostSwitcher}</span>
      </header>
      {connection && connection.connection.phase !== "connected" && (
        <div className="px-4 pb-2">
          <Button
            variant="secondary"
            size="sm-touch"
            onClick={() => void action.act(() => run(catalog.retryNow, environmentId))}
            disabled={action.busy}
          >
            <T>Retry connection</T>
          </Button>
        </div>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 md:px-[max(24px,calc((100%-760px)/2))]"
        ref={scroll}
        onScroll={() => {
          const el = scroll.current;
          if (!el) return;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
          if (atEnd !== following.current) {
            following.current = atEnd;
            setShowJump(!atEnd);
          }
        }}
      >
        {state?.history.hasMoreHistory && (
          <Button
            variant="secondary"
            size="sm-touch"
            disabled={action.busy}
            onClick={() =>
              void action.act(async () => {
                const el = scroll.current;
                if (el) beforeHistory.current = { height: el.scrollHeight, top: el.scrollTop };
                try {
                  await run(threads.loadEarlierHistory, { environmentId, input: { threadId } });
                } catch (error) {
                  beforeHistory.current = null;
                  throw error;
                }
              })
            }
          >
            <T>Load earlier messages</T>
          </Button>
        )}
        {projection?.visibleTurnItems.map((projectedItem) => {
          const { item } = projectedItem;
          return (
            <TurnItem
              key={item.id}
              item={item}
              cwd={thread?.worktreePath ?? cwd}
              local={projectedItem.visibility === "local"}
              fork={
                mayOperate &&
                item.type === "assistant_message" &&
                item.runId &&
                canForkProjectedAssistantItem({
                  projectedItem,
                  capabilities: projection.providerSessions.at(-1)?.capabilities,
                })
                  ? () => {
                      const runId = item.runId;
                      if (!runId) return;
                      void action.act(async () => {
                        const routeAtFork = location.hash;
                        const targetThreadId = ThreadId.make(crypto.randomUUID());
                        await run(threads.forkFromRun, {
                          environmentId,
                          input: {
                            sourceThreadId: projectedItem.sourceThreadId,
                            targetThreadId,
                            runId,
                          },
                        });
                        if (location.hash === routeAtFork) onThread(targetThreadId);
                      });
                    }
                  : undefined
              }
              threadId={threadId}
              environmentId={environmentId}
              openFile={setFile}
            />
          );
        })}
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
        {mayOperate && queue?.isHeld && queue.queuedRuns.length > 0 && (
          <Button
            size="sm-touch"
            disabled={action.busy}
            onClick={() =>
              void action.act(() =>
                run(threads.resumeThreadQueue, { environmentId, input: { threadId } }),
              )
            }
          >
            <T>Resume queue</T>
          </Button>
        )}
        {queue?.queuedRuns.map((queued) => (
          <article
            key={queued.run.id}
            className="mb-6 text-base leading-relaxed wrap-anywhere rounded-(--mobile-group-radius) bg-grouped-card p-4"
          >
            <small>
              <T>Queued message</T>
            </small>
            {editing?.id === queued.run.id ? (
              <textarea
                className="w-full rounded-lg border border-border p-2"
                aria-label={gt`Edit queued message`}
                value={editing.text}
                onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              />
            ) : (
              <Markdown text={queued.text} onOpenFile={setFile} />
            )}
            {queued.attachments.map((attachment) => (
              <Attachment
                key={attachment.id}
                attachment={attachment}
                environmentId={environmentId}
              />
            ))}
            <div className="mt-2 flex flex-wrap gap-2">
              {editing?.id === queued.run.id ? (
                <>
                  <Button
                    size="sm-touch"
                    disabled={action.busy || !editing.text.trim() || !mayOperate}
                    onClick={() =>
                      void action.act(async () => {
                        await run(threads.editQueuedRun, {
                          environmentId,
                          input: { threadId, runId: queued.run.id, text: editing.text },
                        });
                        setEditing(null);
                      })
                    }
                  >
                    <T>Save</T>
                  </Button>
                  <Button
                    size="sm-touch"
                    variant="secondary"
                    disabled={action.busy}
                    onClick={() => setEditing(null)}
                  >
                    <T>Cancel</T>
                  </Button>
                </>
              ) : (
                <>
                  {!queued.context && (
                    <Button
                      variant="secondary"
                      size="sm-touch"
                      disabled={!mayOperate || action.busy || !!activeEdit}
                      onClick={() => setEditing({ id: queued.run.id, text: queued.text })}
                    >
                      <Pencil />
                      <T>Edit</T>
                    </Button>
                  )}
                  {(queue.canSendNow ||
                    (queue.activeRun &&
                      queue.canPromoteToSteer &&
                      !queued.stopBlocksPromotion &&
                      (!queued.startsOwnTurn || queue.promoteSkipsCompaction))) && (
                    <Button
                      size="sm-touch"
                      variant="secondary"
                      disabled={!mayOperate || action.busy}
                      onClick={() =>
                        void action.act(async () => {
                          if (queue.canSendNow)
                            await run(threads.resumeThreadQueue, {
                              environmentId,
                              input: { threadId, runId: queued.run.id },
                            });
                          else if (queue.activeRun)
                            await run(threads.promoteQueuedRun, {
                              environmentId,
                              input: {
                                threadId,
                                queuedRunId: queued.run.id,
                                targetRunId: queue.activeRun.id,
                              },
                            });
                        })
                      }
                    >
                      {queue.canSendNow ? <T>Send now</T> : <T>Steer now</T>}
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm-touch"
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
                  </Button>
                </>
              )}
            </div>
          </article>
        ))}
        {!projection && (
          <p className="text-caption text-foreground-muted">
            <T>Loading messages…</T>
          </p>
        )}
      </div>
      {file && thread && (thread.worktreePath || cwd) && (
        <FilePreview
          environmentId={environmentId}
          threadId={threadId}
          cwd={thread.worktreePath ?? cwd}
          path={file}
          close={() => setFile(null)}
        />
      )}
      {modelMenuOpen && currentSelection && thread && (
        <ModelPicker
          models={models}
          selection={currentSelection}
          runtimeMode={draft.runtimeMode ?? thread.runtimeMode}
          prompt={text}
          environmentId={environmentId}
          cwd={thread.worktreePath ?? cwd}
          config={modelConfig ?? null}
          close={() => setModelMenuOpen(false)}
          apply={(modelSelection, runtimeMode, prompt) => {
            updateDraft(draftAuthority, threadId, (draft) => ({
              ...draft,
              modelSelection,
              runtimeMode,
              text: prompt,
              revision: draft.text === prompt ? draft.revision : draft.revision + 1,
            }));
            setModelMenuOpen(false);
          }}
        />
      )}
      <footer className="relative mx-auto w-full max-w-[808px] shrink-0 px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))] md:px-6">
        {showJump && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-2">
            <Button
              size="icon-xl"
              variant="secondary"
              aria-label={gt`Jump to latest`}
              onClick={jumpToLatest}
            >
              <ArrowDown />
            </Button>
          </div>
        )}
        <ErrorLine>{action.error || (state ? Option.getOrNull(state.error) : "")}</ErrorLine>
        {draft.saveFailed && (
          <p className="mb-2 text-caption text-warning-foreground">
            <T>Browser storage is unavailable. Keep this tab open to retain your draft.</T>
          </p>
        )}
        {thread && mayOperate && !action.busy && (
          <CommandMenu
            text={text}
            cwd={thread.worktreePath ?? cwd}
            provider={provider}
            plan={thread.interactionMode === "plan"}
            onPick={pickCommand}
          />
        )}
        {thread?.interactionMode === "plan" && (
          <Button
            variant="secondary"
            size="sm-touch"
            disabled={!mayOperate || action.busy}
            onClick={() =>
              void action.act(() =>
                run(threads.setInteractionMode, {
                  environmentId,
                  input: { threadId, interactionMode: "default" },
                }),
              )
            }
          >
            <T>Plan mode</T> <X />
          </Button>
        )}
        <form
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length) {
              event.preventDefault();
              attach(Array.from(event.dataTransfer.files));
            }
          }}
          className="overflow-hidden rounded-[27px] border border-composer-border bg-composer-surface p-1 shadow-[0_6px_28px_var(--mobile-drawer-shadow)]"
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setComposerFocused(false);
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <AttachmentStrip
            attachments={attachments}
            disabled={action.busy}
            remove={(id) => setAttachments((items) => items.filter((item) => item.id !== id))}
          />
          <div className="grid grid-cols-[44px_minmax(0,1fr)_auto_auto] items-end gap-1">
            <textarea
              ref={editor}
              onFocus={() => setComposerFocused(true)}
              className={
                composerExpanded
                  ? "col-span-4 col-start-1 row-start-1 block max-h-40 min-h-11 w-full resize-none bg-transparent px-3 pt-2 pb-1 text-base leading-relaxed outline-none placeholder:text-foreground-muted"
                  : "col-start-2 row-start-1 block h-11 min-w-0 w-full resize-none bg-transparent py-2 text-base leading-relaxed outline-none placeholder:text-foreground-muted"
              }
              aria-label={gt`Message`}
              onPaste={(event) => {
                if (event.clipboardData.files.length) {
                  event.preventDefault();
                  attach(Array.from(event.clipboardData.files));
                }
              }}
              placeholder={gt`Message your agent…`}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
              }}
              disabled={!mayOperate}
              rows={1}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.metaKey ||
                    e.ctrlKey ||
                    (!e.shiftKey && (text === "/plan" || text === "/model"))) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <div className="contents">
              <AttachmentPicker
                expanded={composerExpanded}
                disabled={action.busy || !mayOperate}
                attach={attach}
              />
              <div
                className={
                  composerExpanded
                    ? "col-span-2 col-start-2 row-start-2 min-w-0 self-center"
                    : "col-start-3 row-start-1 min-w-0 self-center"
                }
              >
                <Button
                  variant="ghost"
                  size={composerExpanded ? "sm-touch" : "icon-xl"}
                  aria-label={gt`Model and reasoning settings`}
                  disabled={!mayOperate || !thread || action.busy || running}
                  onClick={() => setModelMenuOpen(true)}
                >
                  {providerIcon ? (
                    <ProviderPackageIcon icon={providerIcon} aria-hidden className="size-5" />
                  ) : (
                    <MoreHorizontal />
                  )}
                  {composerExpanded && (
                    <span className="max-w-40 truncate">
                      {currentModel?.label ?? currentSelection?.model}
                    </span>
                  )}
                </Button>
              </div>
              <div
                className={
                  composerExpanded
                    ? "col-start-4 row-start-2 flex gap-1"
                    : "col-start-4 row-start-1 flex gap-1"
                }
              >
                {mayOperate && !action.busy && !running && !hasSendableContent && (
                  <Dictation
                    append={(words) => {
                      const draft = readDraft(draftAuthority, threadId);
                      setText(draft.text + words);
                      editor.current?.focus();
                    }}
                  />
                )}
                {queue?.canPromoteToSteer && running && hasSendableContent && (
                  <Button
                    type="button"
                    size="icon-xl"
                    variant="ghost"
                    title={gt`Steer now`}
                    aria-label={gt`Steer now`}
                    disabled={!mayOperate || action.busy || showStop}
                    onClick={() => void submit(true)}
                  >
                    <CornerUpRight />
                  </Button>
                )}
                {(!showStop || hasSendableContent) && (
                  <Button
                    type="submit"
                    size="icon-xl"
                    aria-label={running ? gt`Queue` : gt`Send`}
                    disabled={
                      !mayOperate ||
                      !thread ||
                      action.busy ||
                      !hasSendableContent ||
                      stopPhase === "landed"
                    }
                  >
                    <ArrowUp />
                  </Button>
                )}
                {showStop && (
                  <Button
                    variant="destructive"
                    size="icon-xl"
                    aria-label={stopPhase === "pending" ? gt`Stopping` : gt`Stop generation`}
                    title={stopPhase === "pending" ? gt`Stopping…` : gt`Stop generation`}
                    disabled={!mayOperate || action.busy || stopPhase === "pending"}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setStopPhase("pending");
                      void action
                        .act(() =>
                          run(threads.interruptTurn, { environmentId, input: { threadId } }),
                        )
                        .then((ok) => {
                          if (!ok) setStopPhase(null);
                        });
                    }}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <rect x="2" y="2" width="8" height="8" rx="1.5" />
                    </svg>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </form>
      </footer>
    </section>
  );
}
function TurnItem({
  cwd,
  item,
  fork,
  local,
  environmentId,
  threadId,
  openFile,
}: {
  threadId: ThreadId;
  cwd: string;
  local: boolean;
  fork: (() => void) | undefined;
  item: OrchestrationV2ThreadProjection["turnItems"][number];
  environmentId: EnvironmentId;
  openFile: (path: string) => void;
}) {
  const gt = useGT();
  if (item.type === "user_message" || item.type === "assistant_message")
    return (
      <article
        className={
          item.type === "user_message"
            ? "mb-6 ml-auto w-fit max-w-[90%] rounded-[20px] bg-user-bubble px-3.5 py-2.5 text-base leading-relaxed text-user-bubble-foreground wrap-anywhere"
            : "mb-6 text-base leading-relaxed wrap-anywhere"
        }
      >
        <Markdown text={item.text} onOpenFile={openFile} />
        {"attachments" in item &&
          item.attachments?.map((a) => (
            <Attachment key={a.id} attachment={a} environmentId={environmentId} />
          ))}
        <div className="mt-2 flex items-center gap-2 text-caption text-foreground-muted">
          <CopyButton text={item.text} />
          {item.type === "assistant_message" && typeof navigator.share === "function" && (
            <Button
              size="icon-sm-pill"
              variant="ghost-muted"
              aria-label={gt`Share response`}
              onClick={() => void navigator.share({ text: item.text }).catch(() => undefined)}
            >
              <Share2 />
            </Button>
          )}
          {fork && (
            <Button
              size="icon-sm-pill"
              variant="ghost-muted"
              title={gt`Fork from this response`}
              aria-label={gt`Fork from this response`}
              onClick={fork}
            >
              <GitFork />
            </Button>
          )}
          <time dateTime={DateTime.formatIso(item.startedAt ?? item.updatedAt)}>
            {DateTime.toDateUtc(item.startedAt ?? item.updatedAt).toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </div>
      </article>
    );
  if (item.type === "reasoning")
    return (
      <details className="mb-3 rounded-xl border border-border px-3 py-2 text-footnote text-foreground-secondary [&_summary]:cursor-pointer [&_summary]:truncate [&_summary]:py-1 [&_pre]:max-h-80">
        <summary>
          <T>Thinking</T>
        </summary>
        <Markdown text={item.text} />
      </details>
    );
  if (item.type === "proposed_plan")
    return (
      <ProposedPlan
        environmentId={environmentId}
        cwd={cwd}
        markdown={item.markdown}
        openFile={openFile}
      />
    );
  if (item.type === "file_change")
    return (
      <details className="mb-3 rounded-xl border border-border px-3 py-2 text-footnote text-foreground-secondary [&_summary]:cursor-pointer [&_summary]:truncate [&_summary]:py-1 [&_pre]:max-h-80">
        <summary>
          {item.fileName}{" "}
          <span className="text-caption text-foreground-muted">
            +{item.additions ?? 0} −{item.deletions ?? 0}
          </span>
        </summary>
        <Button variant="secondary" size="sm-touch" onClick={() => openFile(item.fileName)}>
          <T>Open file</T>
        </Button>
        {item.changes?.map((change) => (
          <Button
            variant="secondary"
            size="sm-touch"
            key={change.path}
            onClick={() => openFile(change.path)}
          >
            {change.operation} · {change.path}
          </Button>
        ))}
        <pre>{item.diffStr ?? item.newStr ?? item.oldStr ?? ""}</pre>
      </details>
    );
  if (item.type === "command_execution" || item.type === "dynamic_tool")
    return <ToolActivity item={item} environmentId={environmentId} threadId={threadId} />;
  if (item.type === "todo_list")
    return (
      <ul className="mb-3 rounded-xl border border-border px-3 py-2 text-footnote text-foreground-secondary [&_summary]:cursor-pointer [&_summary]:truncate [&_summary]:py-1 [&_pre]:max-h-80">
        {item.steps.map((step) => (
          <li key={step.id}>
            {step.status} · {step.text}
          </li>
        ))}
      </ul>
    );
  if (item.type === "error") return <ErrorLine>{item.failure.message}</ErrorLine>;
  if (item.type === "system_notice" || item.type === "run_interrupt_result")
    return <p className="my-2 text-caption text-foreground-muted">{item.message}</p>;
  if (item.type === "subagent")
    return (
      <details className="mb-3 rounded-xl border border-border px-3 py-2 text-footnote text-foreground-secondary [&_summary]:cursor-pointer [&_summary]:truncate [&_summary]:py-1 [&_pre]:max-h-80">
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
    (item.type === "browser_open_request" && item.browserStatus === "pending")
  )
    return local ? (
      <RemoteRequest item={item} environmentId={environmentId} />
    ) : (
      <p className="text-footnote">
        <T>Answer this request in the original conversation.</T>
      </p>
    );
  if (item.type === "feedback_request" && item.feedbackStatus === "pending")
    return (
      <article className="my-4 space-y-3 border border-border text-footnote [&_h3]:font-medium [&_pre]:max-h-56 rounded-(--mobile-group-radius) bg-grouped-card p-4">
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
    <details
      className="mb-3 rounded-xl border border-border px-3 py-2 text-footnote text-foreground-secondary [&_summary]:cursor-pointer [&_summary]:truncate [&_summary]:py-1 [&_pre]:max-h-80"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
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
function DeviceRequests({ environmentId }: { environmentId: EnvironmentId }) {
  const action = useAction();
  const result = useAtomValue(deviceAccess.accessChanges({ environmentId, input: null }));
  const event = AsyncResult.getOrElse(result, () => null);
  const request =
    event?.type === "snapshot"
      ? event.payload.pairingLinks.find((link) => link.connectDeviceRequest)
      : undefined;
  if (!request?.connectDeviceRequest) return null;
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p>
        <T>Only approve if this code matches your new device.</T>
      </p>
      <strong className="font-mono tracking-widest">
        {request.connectDeviceRequest.verificationCode}
      </strong>
      <div className="flex gap-2">
        <Button
          size="sm-touch"
          variant="secondary"
          disabled={action.busy}
          onClick={() =>
            void action.act(() =>
              run(deviceAccess.revokePairingLink, { environmentId, input: { id: request.id } }),
            )
          }
        >
          <T>Deny</T>
        </Button>
        <Button
          size="sm-touch"
          disabled={action.busy}
          onClick={() =>
            void action.act(() =>
              run(deviceAccess.approveConnectDevice, {
                environmentId,
                input: { pairingLinkId: request.id },
              }),
            )
          }
        >
          <T>Approve</T>
        </Button>
      </div>
      <ErrorLine>{action.error}</ErrorLine>
    </div>
  );
}

function ErrorLine({ children }: { children: ReactNode }) {
  return children ? (
    <p
      className="my-3 rounded-xl border border-danger-border bg-danger p-3 text-footnote text-danger-foreground whitespace-pre-wrap wrap-anywhere"
      role="alert"
    >
      {children}
    </p>
  ) : null;
}
function Attachment({
  attachment,
  environmentId,
}: {
  attachment: ChatAttachment;
  environmentId: EnvironmentId;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const gt = useGT();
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
    <>
      <button
        type="button"
        className="mt-3 block cursor-zoom-in"
        aria-label={gt`Open image`}
        onClick={() => setPreview(value.url)}
      >
        <img className="max-h-64 max-w-full rounded-2xl" src={value.url} alt={attachment.name} />
      </button>
      {preview && (
        <Dialog fullScreen label={attachment.name} close={() => setPreview(null)}>
          <img
            className="mx-auto h-full max-h-[80dvh] max-w-full object-contain"
            src={preview}
            alt={attachment.name}
          />
        </Dialog>
      )}
    </>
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
    <Dialog fullScreen label={path} close={close}>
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
      <pre className="overflow-auto rounded-xl bg-code-bg p-4 font-mono text-footnote">
        {result.value.contents}
      </pre>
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
    <img className="mx-auto max-h-[80dvh] max-w-full object-contain" src={value.url} alt={path} />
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
