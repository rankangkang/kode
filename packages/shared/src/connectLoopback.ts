// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Local OAuth listener; the reservation owns its timer and socket.
import * as NodeHttp from "node:http";

const { createServer } = NodeHttp;

const CONNECT_LOOPBACK_PATH = "/kode-connect/callback";

const LOOPBACK_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function renderLoopbackHtml(input: {
  readonly ok: boolean;
  readonly title: string;
  readonly message: string;
}): string {
  const icon = input.ok
    ? `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 10.5L8.2 14.2L15.5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    : `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 6.5V10.5M10 13.75H10.01M17.5 10A7.5 7.5 0 1 1 2.5 10A7.5 7.5 0 0 1 17.5 10Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${input.title} · Kode</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#fafafa,#09090b);--card:light-dark(#fff,#111113);--ink:light-dark(#18181b,#fafafa);--muted:light-dark(#71717a,#a1a1aa);--line:light-dark(#e4e4e7,#27272a);--accent:${input.ok ? "light-dark(#16a34a,#22c55e)" : "light-dark(#dc2626,#ef4444)"};--shadow:light-dark(0 1px 2px rgba(0,0,0,.04),0 1px 2px rgba(0,0,0,.4))}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Inter","SF Pro Text","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;display:grid;place-items:center;padding:24px 16px}
main{width:100%;max-width:360px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px 24px;text-align:center;box-shadow:var(--shadow)}
.badge{display:inline-grid;place-items:center;width:42px;height:42px;border-radius:50%;background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent);margin-bottom:14px}
h1{margin:0;font-size:18px;font-weight:600;letter-spacing:-.02em}
p{margin:6px 0 0;color:var(--muted);font-size:13px}
</style>
</head>
<body>
<main>
  <div class="badge">${icon}</div>
  <h1>${input.title}</h1>
  <p>${input.message}</p>
</main>
</body>
</html>`;
}

export async function reserveConnectLoopback(port = 0, timeoutMs = 10 * 60_000) {
  let redirectUri = "";
  let expected: { state: string; issuer: string } | undefined;
  let closed = false;
  const result = Promise.withResolvers<string>();
  void result.promise.catch(() => undefined);
  const server = createServer((request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("content-security-policy", LOOPBACK_CSP);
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
      const hasCode = codes.length === 1 && !!codes[0];
      response.writeHead(200).end(
        renderLoopbackHtml(
          hasCode
            ? {
                ok: true,
                title: "Sign-in complete",
                message: "You can close this tab and return to Kode.",
              }
            : {
                ok: false,
                title: "Sign-in did not complete",
                message: "Return to Kode to view details or try again.",
              },
        ),
      );
      server.close();
      result.resolve(url.href);
    } catch {
      response.writeHead(400).end(
        renderLoopbackHtml({
          ok: false,
          title: "Invalid sign-in response",
          message: "This link does not belong to an active sign-in. Return to Kode and try again.",
        }),
      );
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
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", () => {
      cancel();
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
        if (closed || expected) {
          throw new Error("Invalid Connect authorization request.");
        }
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
            authorizationUrl.includes("#") ||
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
