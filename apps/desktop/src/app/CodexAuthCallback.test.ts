// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Tests exercise the real native loopback listener without an OpenAI account.
import * as NodeHttp from "node:http";
import { describe, expect, it, vi } from "vite-plus/test";
import { codexAuthDeliveryUrl, readCodexAuthDelivery } from "@t3tools/shared/codexAuthHandoff";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { receiveCodexAuthCallback, cancelCodexAuthCallback } from "./CodexAuthCallback.ts";
import { receiveOAuthCallback, cancelOAuthCallback } from "@t3tools/shared/codexAuthCallback";
import { loopbackAuthorizationRequest } from "@t3tools/shared/oauthCallback";

// Holds every probe socket until all ports are read, so one call never returns the same port twice.
async function freePorts(count: number) {
  const servers = Array.from({ length: count }, () => NodeHttp.createServer());
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))),
  );
  const ports = servers.map((server) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("address");
    return address.port;
  });
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  return ports;
}
async function freePort() {
  const [port] = await freePorts(1);
  return port!;
}
function request(port: number, state = "a".repeat(43)) {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: `http://127.0.0.1:${port}/auth/callback`,
    state,
    code_challenge_method: "S256",
    code_challenge: "b".repeat(43),
  }).toString();
  return url.toString();
}
function callback(authorizationUrl: string) {
  const request = new URL(authorizationUrl);
  const url = new URL(request.searchParams.get("redirect_uri")!);
  url.search = new URLSearchParams({
    state: request.searchParams.get("state")!,
    code: "test-code",
    client_id: "oaiapp_test",
  }).toString();
  return url.toString();
}

function mcpRequest(port: number) {
  const url = new URL(request(port));
  url.hostname = "mcp.example.com";
  url.pathname = "/oauth2/authorize";
  url.searchParams.set("client_id", "mcp-client");
  url.searchParams.set("redirect_uri", `http://127.0.0.1:${port}/callback`);
  return url.toString();
}

describe("desktop Codex callback helper", () => {
  it("expires the MCP listener without reopening an already opened browser", async ({
    onTestFinished,
  }) => {
    const request = loopbackAuthorizationRequest(mcpRequest(await freePort()));
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const opened = Promise.withResolvers<void>();
    const openBrowser = vi.fn(async () => {
      opened.resolve();
      return true;
    });
    const receiving = receiveOAuthCallback(request, openBrowser, undefined, undefined, undefined, {
      timeoutMs: 120_000,
      openBrowserOnBindError: true,
    });
    const expired = expect(receiving).rejects.toThrow("expired");
    await opened.promise;
    await vi.advanceTimersByTimeAsync(120_000);
    await expired;
    expect(openBrowser).toHaveBeenCalledTimes(1);
  });
  it("opens the browser for manual completion if the MCP callback port is already owned", async ({
    onTestFinished,
  }) => {
    const busy = NodeHttp.createServer();
    await new Promise<void>((resolve) => busy.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => busy.close(() => resolve())));
    const address = busy.address();
    if (!address || typeof address === "string") throw new Error("address");
    const authorizationUrl = mcpRequest(address.port);
    const opened: Array<string> = [];
    for (const fallback of [false, true]) {
      await expect(
        receiveOAuthCallback(
          loopbackAuthorizationRequest(authorizationUrl),
          async (url) => {
            opened.push(url);
            return true;
          },
          undefined,
          undefined,
          undefined,
          { openBrowserOnBindError: fallback },
        ),
      ).rejects.toThrow("port is in use");
      expect(opened).toEqual(fallback ? [authorizationUrl] : []);
    }
    const request = loopbackAuthorizationRequest(authorizationUrl);
    await expect(
      receiveOAuthCallback(
        request,
        () => {
          cancelOAuthCallback(request.state);
          return new Promise<boolean>(() => undefined);
        },
        undefined,
        undefined,
        undefined,
        { openBrowserOnBindError: true },
      ),
    ).rejects.toThrow("cancelled");
  });
  it("receives an MCP callback locally without taking over the environment's token exchange", async () => {
    const authorizationUrl = mcpRequest(await freePort());
    const expected = callback(authorizationUrl);
    let opening!: Promise<boolean>;
    const received = await receiveOAuthCallback(
      loopbackAuthorizationRequest(authorizationUrl),
      () =>
        (opening = (async () => {
          const foreign = new URL(expected);
          foreign.searchParams.set("state", "another-sign-in");
          expect((await fetch(foreign)).status).toBe(400);
          const response = await fetch(expected);
          expect(response.status).toBe(200);
          expect(await response.text()).not.toContain("test-code");
          return true;
        })()),
    );
    await opening;
    expect(received).toBe(expected);
  });

  it("rejects unsafe MCP callback requests before opening a browser or a listener", () => {
    const valid = mcpRequest(54213);
    expect(loopbackAuthorizationRequest(valid).redirectUri).toBe("http://127.0.0.1:54213/callback");
    for (const [name, value] of [
      ["redirect_uri", "https://attacker.example/callback"],
      ["redirect_uri", "http://127.0.0.1:80/callback"],
      ["redirect_uri", "http://127.0.0.1:54213/callback?extra=1"],
      ["state", "short"],
      ["code_challenge_method", "plain"],
      ["code_challenge", "short"],
      ["response_type", "token"],
    ]) {
      const invalid = new URL(valid);
      invalid.searchParams.set(name!, value!);
      expect(() => loopbackAuthorizationRequest(invalid.toString()), name).toThrow();
    }
    expect(() => loopbackAuthorizationRequest(`${valid}&state=another`)).toThrow();
    expect(() => loopbackAuthorizationRequest(valid.replace("https:", "http:"))).toThrow();
  });

  it("cancels an MCP callback and releases the port for another attempt", async () => {
    const authorizationUrl = mcpRequest(await freePort());
    const request = loopbackAuthorizationRequest(authorizationUrl);
    await expect(
      receiveOAuthCallback(request, async () => {
        cancelOAuthCallback(request.state);
        return true;
      }),
    ).rejects.toThrow("cancelled");
    let opening!: Promise<boolean>;
    const received = await receiveOAuthCallback(
      request,
      () =>
        (opening = (async () => {
          await fetch(callback(authorizationUrl));
          return true;
        })()),
    );
    await opening;
    expect(received).toBe(callback(authorizationUrl));
  });

  it("binds before opening sign-in, ignores a foreign response, and returns only the code callback", async ({
    onTestFinished,
  }) => {
    const authorizationUrl = request(await freePort());
    const expected = callback(authorizationUrl);
    const opening = Promise.withResolvers<boolean>();
    onTestFinished(() => opening.resolve(true));
    const checkResponse = async () => {
      const invalid = new URL(expected);
      invalid.searchParams.set("state", "foreign");
      expect((await fetch(invalid)).status).toBe(400);
      const response = await fetch(expected);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("test-code");
    };
    let responseChecked!: Promise<void>;
    const received = await receiveCodexAuthCallback(authorizationUrl, () => {
      responseChecked = checkResponse();
      return responseChecked.then(() => opening.promise);
    });
    await responseChecked;
    expect(received).toBe(expected);
  });
  it("returns hosted web to the exact instance and environment without putting the code in its query", async () => {
    const authorizationUrl = request(await freePort());
    const expected = callback(authorizationUrl);
    const input = {
      authorizationUrl,
      returnUrl: "https://app.t3.codes/settings/providers?environmentId=remote-one&instanceId=work",
      environmentId: EnvironmentId.make("remote-one"),
      instanceId: ProviderInstanceId.make("work"),
      flowId: "flow-one",
    };
    const openBrowser = async () => {
      const response = await fetch(expected, { redirect: "manual" });
      expect(response.status).toBe(303);
      const delivery = response.headers.get("location")!;
      expect(new URL(delivery).searchParams.has("code")).toBe(false);
      expect(readCodexAuthDelivery(delivery)?.callbackUrl).toBe(expected);
      expect(readCodexAuthDelivery(delivery)?.returnUrl).toBe(input.returnUrl);
      return true;
    };
    let opening!: Promise<boolean>;
    await receiveCodexAuthCallback(
      authorizationUrl,
      () => (opening = openBrowser()),
      (url) => codexAuthDeliveryUrl(input, url),
    );
    await opening;
  });
  it("cancels and releases its listener so exact-port reauthorization can run again", async ({
    onTestFinished,
    signal,
  }) => {
    for (const external of [false, true]) {
      const authorizationUrl = request(await freePort());
      const abort = new AbortController();
      const opening = Promise.withResolvers<boolean>();
      onTestFinished(() => opening.resolve(true));
      await expect(
        receiveCodexAuthCallback(
          authorizationUrl,
          async () => {
            if (external) abort.abort();
            else cancelCodexAuthCallback(authorizationUrl);
            return opening.promise;
          },
          undefined,
          abort.signal,
        ),
      ).rejects.toThrow("cancelled");
      if (signal.aborted) return;
      expect(
        await receiveCodexAuthCallback(authorizationUrl, async () => {
          await fetch(callback(authorizationUrl));
          return true;
        }),
      ).toBe(callback(authorizationUrl));
    }
  });
});
