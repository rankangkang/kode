// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Local OAuth listener; the reservation owns its timer and socket.
import * as NodeHttp from "node:http";

const { createServer } = NodeHttp;

const CONNECT_LOOPBACK_PATH = "/kode-connect/callback";

export async function reserveConnectLoopback(port = 0, timeoutMs = 10 * 60_000) {
  let redirectUri = "";
  let expected: { state: string; issuer: string } | undefined;
  let closed = false;
  const result = Promise.withResolvers<string>();
  void result.promise.catch(() => undefined);
  const server = createServer((request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.setHeader("x-content-type-options", "nosniff");
    try {
      const redirect = new URL(redirectUri);
      const url = new URL(request.url ?? "/", redirect);
      const matches = (key: string, value: string) =>
        url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value;
      const codes = url.searchParams.getAll("code");
      const errors = url.searchParams.getAll("error");
      if (
        closed ||
        !expected ||
        request.method !== "GET" ||
        request.headers.host !== redirect.host ||
        !request.url?.startsWith(CONNECT_LOOPBACK_PATH + "?") ||
        url.origin !== redirect.origin ||
        url.pathname !== redirect.pathname ||
        url.hash ||
        !matches("state", expected.state) ||
        !matches("iss", expected.issuer) ||
        !(
          (codes.length === 1 && !!codes[0] && errors.length === 0) ||
          (errors.length === 1 && !!errors[0] && codes.length === 0)
        )
      )
        throw new Error("Invalid reply");
      closed = true;
      clearTimeout(timer);
      response.once("close", () => server.closeAllConnections());
      response.writeHead(200).end("Sign-in response received. Return to Kode to finish.");
      server.close();
      result.resolve(url.href);
    } catch {
      response.writeHead(400).end("This response does not belong to the active sign-in.");
    }
  });
  const cancel = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    result.reject(new Error("Connect sign-in cancelled or expired."));
  };
  const timer = setTimeout(cancel, timeoutMs);
  timer.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string" || closed)
      throw new Error("No loopback callback port.");
    redirectUri = `http://127.0.0.1:${address.port}${CONNECT_LOOPBACK_PATH}`;
    return {
      redirectUri,
      cancel,
      result: result.promise,
      receive: async (
        authorizationUrl: string,
        issuer: string,
        openBrowser: (url: string) => Promise<boolean>,
      ) => {
        try {
          const auth = new URL(authorizationUrl);
          const states = auth.searchParams.getAll("state");
          if (
            closed ||
            expected ||
            auth.protocol !== "https:" ||
            auth.origin !== new URL(issuer).origin ||
            auth.username ||
            auth.password ||
            auth.hash ||
            auth.searchParams.getAll("redirect_uri").length !== 1 ||
            auth.searchParams.get("redirect_uri") !== redirectUri ||
            states.length !== 1 ||
            !states[0]
          )
            throw new Error("Invalid Connect authorization request.");
          expected = { state: states[0], issuer };
          if (!(await openBrowser(auth.href)))
            throw new Error("Could not open the system browser.");
          return await result.promise;
        } finally {
          cancel();
        }
      },
    };
  } catch {
    cancel();
    throw new Error("Could not reserve the local Connect callback.");
  }
}
