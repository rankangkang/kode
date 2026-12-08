import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../../test/render";
import { useMcpSignInDialog, type McpSignInStep } from "./McpSignInDialog";
import "~/index.css";

const openExternal = vi.hoisted(() => vi.fn());
vi.mock("../../localApi", () => ({
  ensureLocalApi: () => ({ shell: { openExternal } }),
}));

const authorizationUrl = `https://mcp.example.com/authorize?${new URLSearchParams({
  response_type: "code",
  client_id: "mcp-client",
  redirect_uri: "http://127.0.0.1:54213/callback",
  state: "a".repeat(22),
  code_challenge: "b".repeat(43),
  code_challenge_method: "S256",
}).toString()}`;
const localhostAuthorizationUrl = authorizationUrl.replace(
  encodeURIComponent("http://127.0.0.1:54213/callback"),
  encodeURIComponent("http://localhost:54213/callback"),
);
const callbackUrl = `http://127.0.0.1:54213/callback?state=${"a".repeat(22)}&code=test-code`;
const manualUrl = callbackUrl.replace("test-code", "manual-code");
const success = { ok: true as const, value: undefined };
const failure = { ok: false as const, message: "Could not verify this response" };

function desktopCallbacks() {
  const pending: Array<ReturnType<typeof Promise.withResolvers<string>>> = [];
  return {
    receiveMcpAuthCallback: vi.fn(() => {
      const callback = Promise.withResolvers<string>();
      pending.push(callback);
      return callback.promise;
    }),
    cancelMcpAuthCallback: vi.fn(async () => {
      for (const callback of pending.splice(0)) callback.reject(new Error("Cancelled"));
    }),
    deliver: (url: string) => {
      const callback = pending.shift();
      if (!callback) throw new Error("No callback receiver is waiting");
      callback.resolve(url);
    },
  };
}

function SignIn({
  complete,
  url = authorizationUrl,
}: {
  readonly complete: (url: string) => Promise<McpSignInStep<unknown>>;
  readonly url?: string;
}) {
  const { begin, dialog } = useMcpSignInDialog({
    server: "test-mcp",
    start: async () => ({ ok: true, value: url }),
    complete,
  });
  return (
    <>
      <button onClick={() => void begin()}>Sign in</button>
      {dialog}
    </>
  );
}

it("finishes a desktop MCP sign-in automatically without re-arming or showing a paste field", async () => {
  const desktop = desktopCallbacks();
  const verifying = Promise.withResolvers<McpSignInStep<unknown>>();
  const complete = vi.fn(() => verifying.promise);
  using _desktop = stubGlobal("desktopBridge", desktop);
  await using screen = await render(<SignIn complete={complete} />);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent("Waiting for sign-in…");
  expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledWith(
    authorizationUrl,
    true,
    expect.any(Number),
  );
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  await act(async () => {
    desktop.deliver(callbackUrl);
  });
  await vi.waitFor(() => expect(complete).toHaveBeenCalledWith(callbackUrl));
  await expect.element(page.getByRole("status")).toHaveTextContent("Finishing sign-in...");
  await act(async () => {
    verifying.resolve(success);
  });
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(1);
  expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
});

it.each(["cancel", "unmount"])(
  "releases the callback on %s and ignores a late result",
  async (action) => {
    const callback = Promise.withResolvers<string>();
    const cancel = vi.fn(async () => undefined);
    const complete = vi.fn(async () => ({ ok: true as const, value: undefined }));
    using _desktop = stubGlobal("desktopBridge", {
      receiveMcpAuthCallback: () => callback.promise,
      cancelMcpAuthCallback: cancel,
    });
    await using screen = await render(<SignIn complete={complete} />);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.element(page.getByRole("status")).toBeVisible();
    if (action === "cancel")
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    else await screen.unmount();
    expect(cancel).toHaveBeenCalledWith(authorizationUrl);
    await act(async () => {
      callback.resolve(callbackUrl);
    });
    expect(complete).not.toHaveBeenCalled();
  },
);

it.each(["web", "receiver-failure", "unsupported-url", "manual-fallback"])(
  "keeps manual completion and browser open available for %s",
  async (mode) => {
    openExternal.mockReset();
    const desktop = desktopCallbacks();
    if (mode === "receiver-failure")
      desktop.receiveMcpAuthCallback.mockRejectedValue(new Error("Callback unavailable"));
    const complete = vi.fn(async () => ({ ok: true as const, value: undefined }));
    using _desktop = stubGlobal("desktopBridge", mode === "web" ? undefined : desktop);
    await using screen = await render(
      <SignIn
        complete={complete}
        url={mode === "unsupported-url" ? localhostAuthorizationUrl : authorizationUrl}
      />,
    );
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    if (mode === "receiver-failure") {
      await expect.element(page.getByRole("alert")).toBeVisible();
      await page.getByRole("button", { name: "Open sign-in page", exact: true }).click();
      expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(1);
      expect(openExternal).toHaveBeenCalledWith(authorizationUrl);
    }
    if (mode === "unsupported-url") {
      expect(desktop.receiveMcpAuthCallback).not.toHaveBeenCalled();
      await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Open sign-in page", exact: true }).click();
      expect(openExternal).toHaveBeenCalledWith(localhostAuthorizationUrl);
    }
    if (mode === "manual-fallback")
      await page.getByRole("button", { name: "Paste redirect URL instead", exact: true }).click();
    expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
    await page.getByRole("textbox").fill(callbackUrl);
    await page.getByRole("button", { name: "Finish sign-in", exact: true }).click();
    await vi.waitFor(() => expect(complete).toHaveBeenCalledWith(callbackUrl));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  },
);

it("re-arms automatic sign-in after a failed callback and allows retrying the same callback URL", async () => {
  const desktop = desktopCallbacks();
  const complete = vi.fn().mockResolvedValueOnce(failure).mockResolvedValue(success);
  using _desktop = stubGlobal("desktopBridge", desktop);
  await using screen = await render(<SignIn complete={complete} />);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await act(async () => desktop.deliver(callbackUrl));
  await expect.element(page.getByRole("alert")).toHaveTextContent(failure.message);
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(desktop.receiveMcpAuthCallback).toHaveBeenNthCalledWith(
      2,
      authorizationUrl,
      false,
      expect.any(Number),
    ),
  );
  await act(async () => desktop.deliver(callbackUrl));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(complete.mock.calls).toEqual([[callbackUrl], [callbackUrl]]);
  expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
});

it("keeps automatic completion active while the manual field is open and after a failed submission", async () => {
  const desktop = desktopCallbacks();
  const complete = vi.fn().mockResolvedValueOnce(failure).mockResolvedValue(success);
  using _desktop = stubGlobal("desktopBridge", desktop);
  await using screen = await render(<SignIn complete={complete} />);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Paste redirect URL instead", exact: true }).click();
  await page.getByRole("textbox").fill(manualUrl);
  await page.getByRole("button", { name: "Finish sign-in", exact: true }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(failure.message);
  expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
  await act(async () => desktop.deliver(callbackUrl));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(complete.mock.calls).toEqual([[manualUrl], [callbackUrl]]);
  expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
});

it.each([
  { first: "automatic", result: success },
  { first: "automatic", result: failure },
  { first: "manual", result: success },
  { first: "manual", result: failure },
])(
  "serializes $first verification and discards a queued response only on success ($result.ok)",
  async ({ first, result }) => {
    const desktop = desktopCallbacks();
    const verifying = Promise.withResolvers<McpSignInStep<unknown>>();
    const complete = vi
      .fn()
      .mockImplementationOnce(() => verifying.promise)
      .mockResolvedValue(success);
    using _desktop = stubGlobal("desktopBridge", desktop);
    await using screen = await render(<SignIn complete={complete} />);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Paste redirect URL instead", exact: true }).click();
    if (first === "automatic") {
      await act(async () => desktop.deliver(callbackUrl));
      await vi.waitFor(() => expect(complete).toHaveBeenCalledWith(callbackUrl));
    }
    await page.getByRole("textbox").fill(manualUrl);
    await page.getByRole("button", { name: "Finish sign-in", exact: true }).click();
    if (first === "manual") await act(async () => desktop.deliver(callbackUrl));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
    await act(async () => verifying.resolve(result));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    const urls = first === "automatic" ? [callbackUrl, manualUrl] : [manualUrl, callbackUrl];
    expect(complete.mock.calls).toEqual((result.ok ? urls.slice(0, 1) : urls).map((url) => [url]));
    expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(1);
    expect(desktop.cancelMcpAuthCallback).not.toHaveBeenCalled();
  },
);

it("keeps the original deadline across retries and starts a fresh attempt after expiry", async () => {
  const desktop = desktopCallbacks();
  const complete = vi.fn().mockResolvedValue(failure);
  using _desktop = stubGlobal("desktopBridge", desktop);
  await using screen = await render(<SignIn complete={complete} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(1000);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(desktop.receiveMcpAuthCallback).toHaveBeenLastCalledWith(authorizationUrl, true, 600_000);
  now.mockReturnValue(1000 + 8 * 60_000);
  await act(async () => desktop.deliver(callbackUrl));
  await vi.waitFor(() => expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(2));
  expect(desktop.receiveMcpAuthCallback).toHaveBeenLastCalledWith(authorizationUrl, false, 120_000);
  now.mockReturnValue(1000 + 10 * 60_000);
  await act(async () => desktop.deliver(callbackUrl));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Sign-in expired. Try again.");
  expect(complete).toHaveBeenCalledTimes(1);
  expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(2);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await vi.waitFor(() => expect(desktop.receiveMcpAuthCallback).toHaveBeenCalledTimes(3));
  expect(desktop.receiveMcpAuthCallback).toHaveBeenLastCalledWith(authorizationUrl, true, 600_000);
});

it.each([success, failure])(
  "settles an in-flight manual verification when the listener expires ($ok)",
  async (result) => {
    const callback = Promise.withResolvers<string>();
    const verifying = Promise.withResolvers<McpSignInStep<unknown>>();
    const complete = vi.fn(() => verifying.promise);
    using _desktop = stubGlobal("desktopBridge", {
      receiveMcpAuthCallback: () => callback.promise,
      cancelMcpAuthCallback: vi.fn(async () => undefined),
    });
    await using screen = await render(<SignIn complete={complete} />);
    using now = vi.spyOn(Date, "now").mockReturnValue(1000);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Paste redirect URL instead", exact: true }).click();
    await page.getByRole("textbox").fill(manualUrl);
    await page.getByRole("button", { name: "Finish sign-in", exact: true }).click();
    now.mockReturnValue(601_000);
    await act(async () => callback.reject(new Error("Listener expired")));
    await expect.element(page.getByRole("status")).toHaveTextContent("Finishing sign-in...");
    await act(async () => verifying.resolve(result));
    if (result.ok) await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    else {
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("Sign-in expired. Try again.");
      await expect
        .element(page.getByRole("button", { name: "Try again", exact: true }))
        .toBeVisible();
    }
    expect(complete).toHaveBeenCalledTimes(1);
  },
);
