import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  createEnvironmentProjectAtoms,
  createProjectEnvironmentAtoms,
} from "@t3tools/client-runtime/state/projects";
import { createAssetEnvironmentAtoms } from "@t3tools/client-runtime/state/assets";
import { WS_METHODS, ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts";
import { createBrowserDpop } from "@t3tools/client-browser/dpop";
import { createBrowserStorage } from "@t3tools/client-browser/storage";
import { createBrowserLifecycle } from "@t3tools/client-browser/lifecycle";
import { clientPresentationMetadata } from "@t3tools/client-browser/metadata";
import { Connection, ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import {
  ClientCapabilities,
  PlatformConnectionSource,
  makeThreadTriageOutboxStore,
  ThreadTriageOutboxStorageError,
} from "@t3tools/client-runtime/platform";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { createAuthEnvironmentAtoms } from "@t3tools/client-runtime/state/auth";
import { createConnectAtoms } from "@t3tools/client-runtime/state/connect";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentPresentationAtoms } from "@t3tools/client-runtime/state/presentation";
import { createOlderSettledThreadAtoms } from "@t3tools/client-runtime/state/threads";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import {
  createEnvironmentShellAtoms,
  createEnvironmentSnapshotAtom,
  ShellSnapshotLoader,
} from "@t3tools/client-runtime/state/shell";
import {
  createEnvironmentThreadStateAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  isAtomCommandOutcomeUnknown,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import { m } from "./i18n/messages";
import { msg } from "gt-react";
import { Atom, AtomRegistry } from "effect/reactivity";

const namespace = "kode-connect-web";
const dpop = createBrowserDpop({ namespace, m });
const triage = makeThreadTriageOutboxStore((next) =>
  Effect.try({
    try: () => {
      const value = next(localStorage.getItem(`${namespace}:triage`));
      if (value !== null) localStorage.setItem(`${namespace}:triage`, value);
    },
    catch: (cause) => new ThreadTriageOutboxStorageError({ cause }),
  }),
);
const storage = createBrowserStorage({
  namespace,
  m,
  makeConnectProofKeyStore: dpop.makeConnectProofKeyStore,
  triage,
});
const { layerConnectivity, layerWakeups } = createBrowserLifecycle();
const unsupported = () =>
  Effect.fail(
    new ConnectionBlockedError({
      reason: "unsupported",
      detail: "This client connects through a Connect service.",
    }),
  );
const capabilities = Layer.mergeAll(
  Layer.succeed(ClientCapabilities.CloudSession, {
    identity: Effect.succeedNone,
    clerkToken: unsupported(),
  }),
  Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, { bearerToken: Effect.succeedNone }),
  Layer.succeed(ClientCapabilities.RelayDeviceIdentity, { deviceId: Effect.succeedNone }),
  Layer.succeed(ClientCapabilities.ClientPresentation, {
    metadata: {
      ...clientPresentationMetadata({
        appVersion: "0.1.0",
        hosted: true,
        identity: {
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          maxTouchPoints: navigator.maxTouchPoints,
        },
        desktopBridge: undefined,
      }),
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Product identity sent to the host.
      label: "Kode Connect Web",
    },
  }),
  Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
    provision: unsupported,
    prepare: unsupported,
    disconnect: Effect.fn("ClientCapabilities.disconnect")(() => Effect.void),
  }),
  Layer.succeed(PlatformConnectionSource.PlatformConnectionSource, {
    registrations: Stream.succeed([]),
  }),
  layerConnectivity,
  layerWakeups,
  storage.layer,
);
const http = layerRemoteHttpClient((input, init) => fetch(input, init));
const relay = ManagedRelay.layer({
  relayUrl: "https://connect.invalid",
  clientId: RelayWebClientId,
}).pipe(
  Layer.provideMerge(
    DpopProof.layerSigner({ keyStore: "indexed-db", loadOrCreateKey: dpop.loadOrCreateProofKey() }),
  ),
  Layer.provideMerge(http),
  Layer.provideMerge(dpop.layer),
);
const options = {
  omitKeybindings: true,
  sparseSettings: true,
  providerCatalogsOnDemand: false,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
  pingInterval: "10 seconds",
} as const;
export const runtime = Atom.runtime(
  Layer.mergeAll(
    ShellSnapshotLoader.layer,
    BoundedThreadSnapshotLoader.layer,
    ThreadHistoryController.layer,
  ).pipe(
    Layer.provideMerge(Connection.layerWithOptions(options)),
    Layer.provideMerge(capabilities),
    Layer.provideMerge(relay),
    Layer.provideMerge(Socket.layerWebSocketConstructorGlobal),
  ),
);
export const registry = AtomRegistry.make();
import.meta.hot?.dispose(() => registry.dispose());
export const connect = createConnectAtoms(runtime);
export const catalog = createEnvironmentCatalogAtoms(runtime);
export const deviceAccess = createAuthEnvironmentAtoms(runtime);
export const session = createEnvironmentSessionAtoms(runtime);
export const server = createServerEnvironmentAtoms(runtime, {
  initialConfigValueAtom: session.initialConfigValueAtom,
  ...options,
});
export const shell = createEnvironmentShellAtoms(runtime);
const projects = createEnvironmentProjectAtoms({
  catalogValueAtom: catalog.catalogValueAtom,
  snapshotAtom: createEnvironmentSnapshotAtom(shell.stateAtom),
  serverConfigValueAtom: server.configValueAtom,
});
export const { writeFile } = createProjectEnvironmentAtoms(runtime, {
  projectAtom: projects.projectAtom,
});
export const families = createThreadFamilyAtoms(runtime, shell.stateAtom);
export const threads = createThreadEnvironmentAtoms(
  runtime,
  families.snapshotAtom,
  shell.statusAtom,
  shell.commandHistoryAtom,
);
export const details = createEnvironmentThreadStateAtoms(runtime);
export const olderThreads = createOlderSettledThreadAtoms(runtime, shell.stateAtom);
export const presentations = createEnvironmentPresentationAtoms({
  catalogValueAtom: catalog.catalogValueAtom,
  stateAtom: catalog.stateAtom,
  serverConfigValueAtom: server.configValueAtom,
});
export async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(registry, command, input, {
    reportFailure: false,
    reportDefect: false,
  });
  if (result._tag === "Success") return result.value;
  if (isAtomCommandOutcomeUnknown(result))
    throw new Error(
      m(
        msg(
          "The connection was lost before confirmation. Check the conversation before sending again; the task may already be running.",
        ),
      ),
    );
  throw squashAtomCommandFailure(result);
}

export const readFile = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:read-file",
  tag: WS_METHODS.projectsReadFile,
  staleTimeMs: 0,
});
export const assets = createAssetEnvironmentAtoms(runtime);

export const turnItem = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:turn-item",
  tag: ORCHESTRATION_V2_WS_METHODS.getTurnItem,
  staleTimeMs: 0,
});

export const archived = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:archived",
  tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

export const fileEntries = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:files",
  tag: WS_METHODS.projectsListEntries,
  staleTimeMs: 2000,
});
export const fileSearch = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:file-search",
  tag: WS_METHODS.projectsSearchEntries,
  staleTimeMs: 2000,
});
export const workspaceDiff = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:changes",
  tag: WS_METHODS.reviewGetDiffPreview,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
export const refs = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:branches",
  tag: WS_METHODS.vcsListRefs,
  staleTimeMs: 0,
});
export const pullRequests = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:pr-list",
  tag: WS_METHODS.pullRequestsList,
  staleTimeMs: 15000,
});
export const pullRequestDetail = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "connect-web:pr-detail",
  tag: WS_METHODS.pullRequestsDetail,
  staleTimeMs: 5000,
});
export const commentPullRequest = createEnvironmentRpcCommand(runtime, {
  label: "connect-web:pr-comment",
  tag: WS_METHODS.pullRequestsComment,
});
