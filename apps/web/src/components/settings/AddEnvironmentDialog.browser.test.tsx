import { Atom, AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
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
  refresh: () => {},
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectSshEnvironment: mocks.connectSshEnvironment as never,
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

import { AddEnvironmentDialog } from "./AddEnvironmentDialog";

const savedSshTarget = {
  alias: "devbox",
  hostname: "devbox.example.com",
  username: "maria",
  port: 2222,
};
const oldEnvironmentId = "old-ssh" as EnvironmentId;

function Owner({ migration = false }: { migration?: boolean } = {}) {
  const [open, setOpen] = useState(migration);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppAtomRegistryProvider>
      <AddEnvironmentDialog
        open={open}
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

  it("drops an SSH error when switching to Remote link", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);

    mocks.connectSshEnvironment.mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new Error("ssh: connection refused"))),
    );
    await openDialogOnSsh();
    await userEvent.type(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );
    await expect.element(page.getByText(/connection refused/)).toBeInTheDocument();

    await userEvent.click(remoteCard());
    await expect.element(page.getByText(/connection refused/)).not.toBeInTheDocument();
  });

  it("clears the form after dismissing it on SSH", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);

    await openDialogOnSsh();
    await userEvent.click(remoteCard());
    await userEvent.fill(page.getByPlaceholder("backend.example.com"), "devbox.example.com");
    await userEvent.fill(page.getByPlaceholder("PAIRCODE"), "PAIRCODE");
    await userEvent.click(sshCard());
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.fill(page.getByPlaceholder("root"), "maria");
    await userEvent.fill(page.getByPlaceholder("22"), "2222");
    await userEvent.keyboard("{Escape}");

    await expectDefaultModeAfterReopen();
    await expect.element(page.getByPlaceholder("backend.example.com")).toHaveValue("");
    await expect.element(page.getByPlaceholder("PAIRCODE")).toHaveValue("");
    await userEvent.click(sshCard());
    await expect.element(page.getByPlaceholder("Search hosts or type devbox")).toHaveValue("");
    await expect.element(page.getByPlaceholder("root")).toHaveValue("");
    await expect.element(page.getByPlaceholder("22")).toHaveValue("");

    let finishConnection!: (result: AtomCommandResult<EnvironmentId, Error>) => void;
    const pending = new Promise<AtomCommandResult<EnvironmentId, Error>>((resolve) => {
      finishConnection = resolve;
    });
    mocks.connectSshEnvironment.mockImplementationOnce(() => pending);
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );
    await userEvent.keyboard("{Escape}");
    await expectDefaultModeAfterReopen();
    finishConnection(AsyncResult.failure(Cause.fail(new Error("dismissed SSH attempt"))));
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "Add environment" }))
      .toBeEnabled();
    await expect.element(page.getByText(/dismissed SSH attempt/)).not.toBeInTheDocument();
  });

  it("keeps a reopened dialog open when a dismissed SSH attempt succeeds", async () => {
    using _bridge = setup();
    await using _screen = await render(<Owner />);

    let finishConnection!: (result: AtomCommandResult<EnvironmentId, Error>) => void;
    mocks.connectSshEnvironment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishConnection = resolve;
        }),
    );
    await openDialogOnSsh();
    await userEvent.fill(page.getByPlaceholder("Search hosts or type devbox"), "devbox");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Add environment" }),
    );
    await userEvent.keyboard("{Escape}");
    await expectDefaultModeAfterReopen();

    finishConnection(AsyncResult.success("ssh-fixture" as EnvironmentId));
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "Add environment" }))
      .toBeEnabled();
    await expect.element(page.getByRole("dialog")).toBeInTheDocument();
    await expect.element(page.getByText("Environment connected")).not.toBeInTheDocument();
  });
});
