import { Atom, AsyncResult } from "effect/reactivity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { ConnectRuntime, type ConnectInstanceView } from "../connect/runtime.ts";
import { createRuntimeCommand } from "./runtime.ts";

type Runtime = ConnectRuntime["Service"];

export function createConnectAtoms<R, E>(runtime: Atom.AtomRuntime<ConnectRuntime | R, E>) {
  const snapshot = runtime.atom<ReadonlyArray<ConnectInstanceView>, never>(
    Stream.unwrap(ConnectRuntime.pipe(Effect.map((connect) => connect.changes))),
    { initialValue: [] as ReadonlyArray<ConnectInstanceView> },
  );
  const managementAvailable = runtime.atom<boolean, never>(
    ConnectRuntime.pipe(Effect.map((connect) => connect.managementAvailable)),
  );
  const command = <W, A, F>(
    label: string,
    execute: (connect: Runtime, input: W) => Effect.Effect<A, F>,
  ) =>
    createRuntimeCommand(runtime, {
      label: "connect:" + label,
      execute: (input: W) =>
        ConnectRuntime.pipe(Effect.flatMap((connect) => execute(connect, input))),
    });
  return {
    instances: Atom.make((get): ReadonlyArray<ConnectInstanceView> =>
      AsyncResult.getOrElse(get(snapshot), () => []),
    ),
    officialEnabled: runtime.atom<boolean, never>(
      Stream.unwrap(ConnectRuntime.pipe(Effect.map((connect) => connect.t3.enabledChanges))),
    ),
    managementAvailable: Atom.make((get) =>
      AsyncResult.getOrElse(get(managementAvailable), () => false),
    ),
    discover: command(
      "discover",
      (
        connect,
        input: {
          origin: string;
          platform: Parameters<Runtime["kodeConnect"]["discover"]>[1];
        },
      ) => connect.kodeConnect.discover(input.origin, input.platform),
    ),
    add: command("add", (connect, input: Parameters<Runtime["kodeConnect"]["add"]>[0]) =>
      connect.kodeConnect.add(input),
    ),
    rename: command("rename", (connect, input: { id: string; name: string }) =>
      connect.kodeConnect.rename(input.id, input.name),
    ),
    beginLogin: command(
      "begin-login",
      (connect, input: Parameters<Runtime["kodeConnect"]["beginLogin"]>[0]) =>
        connect.kodeConnect.beginLogin(input),
    ),
    finishLogin: command(
      "finish-login",
      (connect, input: Parameters<Runtime["kodeConnect"]["finishLogin"]>[0]) =>
        connect.kodeConnect.finishLogin(input),
    ),
    cancelLogin: command(
      "cancel-login",
      (connect, input: { id: string; ownerId?: string; state?: string }) =>
        connect.kodeConnect.cancelLogin(input.id, input.ownerId, input.state),
    ),
    refresh: command("refresh", (connect, id: string) => connect.kodeConnect.refresh(id)),
    signOut: command("sign-out", (connect, id: string) => connect.kodeConnect.signOut(id)),
    remove: command("remove", (connect, id: string) => connect.kodeConnect.remove(id)),
    setEnabled: command("enabled", (connect, input: { id: string; enabled: boolean }) =>
      input.id === "t3"
        ? connect.t3.setEnabled(input.enabled)
        : connect.kodeConnect.setEnabled(input.id, input.enabled),
    ),
    select: command("select", (connect, input: Parameters<Runtime["select"]>[0]) =>
      connect.select(input),
    ),
  };
}
