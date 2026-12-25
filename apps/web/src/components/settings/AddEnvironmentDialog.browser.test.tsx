import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  connectSshEnvironment: vi.fn<
    (
      input: unknown,
      options?: { signal: AbortSignal },
    ) => Promise<AtomCommandResult<EnvironmentId, Error>>
  >(async () => AsyncResult.success("ssh-fixture" as EnvironmentId)),
  onEnvironmentAdded: vi.fn(),
  connectPairing: vi.fn<(input: unknown) => Promise<AtomCommandResult<void, Error>>>(async () =>
    AsyncResult.success(undefined),
  ),
  refresh: () => {},
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectSshEnvironment: mocks.connectSshEnvironment as never,
  connectPairing: mocks.connectPairing as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: [],
    isPending: false,
    error: null,
    refresh: mocks.refresh,
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useRelayEnvironmentDiscovery: (() => ({ environments: new Map() })) as never,
}));
vi.mock(import("~/state/server"), async (original) => ({
  ...(await original()),
  primaryServerKeybindingsAtom: Atom.make([]) as never,
}));

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { AddEnvironmentDialog } from "./AddEnvironmentDialog";
import * as Cause from "effect/Cause";

const savedSshTarget = {
  alias: "devbox",
  hostname: "devbox.example.com",
  username: "maria",
  port: 2222,
};
const oldEnvironmentId = "old-ssh" as EnvironmentId;

function Owner({
  migration = false,
  prefill = null,
}: { migration?: boolean; prefill?: AddEnvironmentPrefill | null } = {}) {
  const [open, setOpen] = useState(migration || prefill !== null);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppAtomRegistryProvider>
      <AddEnvironmentDialog
        open={open}
        prefill={prefill}
        routeTarget={null}
        error={error}
        savedEnvironments={[]}
        onOpenChange={setOpen}
        onErrorChange={setError}
        onEnvironmentAdded={mocks.onEnvironmentAdded}
        sshMigration={
          migration ? { environmentId: oldEnvironmentId, target: savedSshTarget } : null
        }
      />
    </AppAtomRegistryProvider>
  );
}

function setup() {
  mocks.connectSshEnvironment.mockClear();
  mocks.onEnvironmentAdded.mockClear();
  mocks.connectPairing.mockClear();
  return stubGlobal("desktopBridge", {});
}

const remoteCard = () => page.getByRole("button", { name: /Remote link/ });
const sshCard = () => page.getByRole("button", { name: /^SSH/ });

async function openDialogOnSsh() {
  await userEvent.click(page.getByRole("button", { name: "Add environment" }));
  await userEvent.click(sshCard());
  await expect.element(sshCard()).toHaveAttribute("aria-pressed", "true");
}

async function expectDefaultModeAfterReopen() {
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Add environment" }));
  await expect.element(remoteCard()).toHaveAttribute("aria-pressed", "true");
  await expect.element(sshCard()).toHaveAttribute("aria-pressed", "false");
  await expect.element(page.getByPlaceholder("backend.example.com")).toBeInTheDocument();
}

describe("AddEnvironmentDialog", () => {
  it("pairs an old SSH host separately, without reusing its environment identity", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner migration />);
    await expect
      .element(page.getByRole("heading", { name: "Connect as new environment" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByPlaceholder("Search hosts or type devbox"))
      .toHaveValue("devbox");
    await expect.element(page.getByPlaceholder("root")).toHaveValue("maria");
    await expect.element(page.getByPlaceholder("22")).toHaveValue("2222");
    expect(mocks.connectSshEnvironment).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Connect as new environment" }));
    expect(mocks.connectSshEnvironment).toHaveBeenCalledExactlyOnceWith(
      {
        target: savedSshTarget,
        label: "",
        previousEnvironmentId: oldEnvironmentId,
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(mocks.onEnvironmentAdded).toHaveBeenCalledExactlyOnceWith("ssh-fixture");
  });

  it("cancels pending SSH migration when the dialog closes", async () => {
    using _bridge = setup();
    const pending = Promise.withResolvers<AtomCommandResult<EnvironmentId, Error>>();
    mocks.connectSshEnvironment.mockReturnValueOnce(pending.promise);
    await using _screen = await render(<Owner migration />);
    await userEvent.click(page.getByRole("button", { name: "Connect as new environment" }));
    const signal = mocks.connectSshEnvironment.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(signal?.aborted).toBe(true);
    pending.resolve(AsyncResult.failure(Cause.fail(new Error("cancelled"))));
    expect(mocks.onEnvironmentAdded).not.toHaveBeenCalled();
  });
  it("pairs with a machine chosen elsewhere only if it answers as that machine", async () => {
    using _bridge = setup();
    const vm = EnvironmentId.make("vm");
    await using _screen = await render(
      <Owner prefill={{ environmentId: vm, label: "vm", host: "vm.example.ts.net" }} />,
    );

    await userEvent.fill(page.getByPlaceholder("PAIRCODE"), "PAIRCODE");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await vi.waitFor(() => expect(mocks.connectPairing).toHaveBeenCalledOnce());
    expect(mocks.connectPairing.mock.calls[0]![0]).toMatchObject({ expectedEnvironmentId: vm });
  });

  it("connects over SSH to a machine chosen elsewhere only if it answers as that machine", async () => {
    using _bridge = setup();
    const vm = EnvironmentId.make("vm");
    await using _screen = await render(
      <Owner prefill={{ environmentId: vm, label: "vm", host: "vm.example.ts.net" }} />,
    );

    await userEvent.click(sshCard());
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );

    await vi.waitFor(() => expect(mocks.connectSshEnvironment).toHaveBeenCalledOnce());
    expect(mocks.connectSshEnvironment.mock.calls[0]![0]).toMatchObject({
      expectedEnvironmentId: vm,
    });
  });

  it("reopens on Remote link after adding an SSH environment", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);

    await openDialogOnSsh();
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );
    expect(mocks.connectSshEnvironment).toHaveBeenCalledOnce();
    expect(mocks.onEnvironmentAdded).toHaveBeenCalledExactlyOnceWith("ssh-fixture");

    await expectDefaultModeAfterReopen();
  });
});
