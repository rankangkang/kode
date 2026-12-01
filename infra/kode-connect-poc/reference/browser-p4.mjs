import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const assert = NodeAssert.default;
const { createHash, X509Certificate } = NodeCrypto;
const { execFileSync } = NodeChildProcess;
const { readFileSync } = NodeFS;
const { createRequire } = NodeModule;
const { join, resolve } = NodePath;
const { pathToFileURL } = NodeURL;

const repo = resolve(process.argv[2]);
const manifest = JSON.parse(readFileSync(process.argv[3], "utf8"));
const output = resolve(process.argv[4]);
const require = createRequire(join(repo, "apps/web/package.json"));
const { chromium } = require("playwright");
const { AuthAdministrativeClientScopes } = await import(
  pathToFileURL(join(repo, "packages/contracts/src/index.ts")).href
);
const employee = "employee-a";
const password = JSON.parse(readFileSync(manifest.accountsPath, "utf8")).accounts[employee]
  .testPassword;
const fixtureKey = new X509Certificate(readFileSync(manifest.pem)).publicKey.export({
  type: "spki",
  format: "der",
});
const pin = createHash("sha256").update(fixtureKey).digest("base64");
const browser = await chromium.launch({
  // Only the newly generated fixture certificate is pinned in this disposable test browser.
  // No production client option or global CA/keychain is changed.
  args: ["--ignore-certificate-errors-spki-list=" + pin],
});
const context = await browser.newContext({
  ignoreHTTPSErrors: false,
  viewport: { width: 1280, height: 850 },
  locale: "en-US",
});
const a = manifest.services[0],
  b = manifest.services[1],
  collision = manifest.services[2];
const names = ["Company A", "Company B"];
const errors = [];
const cli = (host, args) =>
  execFileSync(
    process.execPath,
    [join(repo, "apps/server/dist/bin.mjs"), ...args, "--base-dir", host.hostBaseDir],
    {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        HOME: join(manifest.root, "p4-cli-home"),
        TMPDIR: manifest.root,
        NODE_EXTRA_CA_CERTS: manifest.pem,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_OTEL_SDK_DISABLED: "true",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
const region = (page, name) => page.getByRole("region", { name, exact: true });
const connectPage = async (origin) => {
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.name + ": " + error.message.split("\n")[0]));
  await page.goto(origin + "/connect-services");
  await page.getByRole("button", { name: "Add Connect service" }).waitFor();
  return page;
};
async function addService(page, service, name) {
  await page.getByRole("button", { name: "Add Connect service" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "Service address", exact: true }).fill(service.origin);
  await page.getByRole("button", { name: "Review service" }).click();
  await page.getByRole("button", { name: "Confirm and add" }).waitFor({ timeout: 20_000 });
  assert((await page.locator("body").innerText()).includes(service.issuer));
  await page.getByRole("button", { name: "Confirm and add" }).click();
  await region(page, name).getByRole("button", { name: "Sign in", exact: true }).waitFor();
}
async function signIn(page, service, name, origin) {
  await region(page, name).getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("heading", { name: "Isolated Connect sign-in" })
    .waitFor({ timeout: 30_000 });
  assert.equal(new URL(page.url()).origin, service.issuer);
  await page.getByRole("textbox", { name: "Account" }).fill(employee);
  await page.getByLabel("Password").fill(password);
  const events = [];
  const log = (res) => {
    const url = new URL(res.url());
    if (url.origin === service.issuer || url.pathname === "/connect-callback")
      events.push({
        method: res.request().method(),
        path: url.pathname.startsWith("/interaction") ? "/interaction" : url.pathname,
        status: res.status(),
      });
  };
  page.on("response", log);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  try {
    await page.waitForURL(origin + "/connect-services", { timeout: 20_000 });
  } catch (error) {
    const url = new URL(page.url());
    console.error(
      "Callback did not reach app:",
      url.origin + (url.pathname.startsWith("/interaction") ? "/interaction" : url.pathname),
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(0, 500),
      JSON.stringify(events),
    );
    throw error;
  }
  await region(page, name)
    .getByText(/Signed in · employee-a/)
    .waitFor({ timeout: 30_000 });
  assert(!new URL(page.url()).search, "code must be stripped before routing");
}
async function connectHost(page, service, name) {
  const socket = page.waitForEvent("websocket", {
    predicate: (value) =>
      value.url().startsWith(service.endpoint.replace("https:", "wss:") + "/ws"),
    timeout: 40_000,
  });
  const frames = socket.then((connected) =>
    connected.waitForEvent("framereceived", { timeout: 20_000 }),
  );
  void frames.catch(() => undefined);
  const tokenResponse = page.waitForResponse(
    (response) =>
      response.url() === service.endpoint + "/oauth/token" &&
      [200, 409, 403, 400, 428].includes(response.status()),
    { timeout: 30_000 },
  );
  await region(page, name).getByRole("button", { name: "Use this source" }).click();
  await region(page, name)
    .getByText("Selected source", { exact: true })
    .waitFor({ timeout: 30_000 });
  const first = await tokenResponse;
  if (first.status() !== 200) {
    const requests = JSON.parse(cli(service, ["auth", "connect-device", "list", "--json"]));
    assert(requests.waiting.length > 0, "real host should have a waiting device");
    for (const request of requests.waiting)
      cli(service, ["auth", "connect-device", "approve", request.verificationCode]);
  }
  await frames;
  return socket;
}
try {
  // Paired self-hosted app, via the real HTTPS reverse proxy.
  const page = await connectPage(manifest.webOrigin);
  const credentialResponse = await fetch(a.adminOrigin + "/api/auth/pairing-token", {
    method: "POST",
    headers: { authorization: "Bearer " + a.adminToken, "content-type": "application/json" },
    body: JSON.stringify({
      label: "P4 isolated web admin",
      scopes: AuthAdministrativeClientScopes,
    }),
  });
  assert.equal(credentialResponse.status, 200);
  const { credential } = await credentialResponse.json();
  assert.equal(
    await page.evaluate(
      async (credential) =>
        (
          await fetch("/api/auth/browser-session", {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ credential }),
          })
        ).status,
      credential,
    ),
    200,
  );
  await page.reload();
  await addService(page, a, names[0]);
  const other = await connectPage(manifest.webOrigin);
  await addService(other, b, names[1]);
  await Promise.all([
    signIn(page, a, names[0], manifest.webOrigin),
    signIn(other, b, names[1], manifest.webOrigin),
  ]);
  await page.getByRole("region", { name: names[1] }).waitFor({ timeout: 20_000 });
  await region(page, names[0]).getByText("Saved connection identity is not verified").waitFor();
  assert.equal(
    await region(page, names[0]).getByRole("button", { name: "Use this source" }).count(),
    0,
  );
  await page.screenshot({ path: join(output, "selfhosted-dual-services.png") });
  console.log(
    "Actual Chromium self-hosted HTTPS app: two same-origin tabs, separate service logins, real redirect, CORS/DPoP, callback URL stripped.",
  );
  // Static hosted Web has a different origin and its own catalog.
  const hosted = await connectPage(manifest.hostedOrigin);
  await addService(hosted, a, names[0]);
  await signIn(hosted, a, names[0], manifest.hostedOrigin);
  await addService(hosted, b, names[1]);
  await signIn(hosted, b, names[1], manifest.hostedOrigin);
  await hosted.screenshot({ path: join(output, "hosted-dual-services.png") });
  console.log(
    "Actual hosted static HTTPS app: separate origin/storage, two real registered browser callbacks and actual nonce-bearing service sessions.",
  );
  // Selection of both independent host directories, actual approval and WSS traffic.
  for (const [service, name] of [
    [a, names[0]],
    [b, names[1]],
  ]) {
    await connectHost(hosted, service, name);
  }
  await hosted.getByRole("button", { name: "Continue to workspace" }).click();
  await hosted.goto(manifest.hostedOrigin + "/settings/connections");
  await hosted.getByRole("heading", { name: "Connect services" }).waitFor({ timeout: 30_000 });
  for (const name of names)
    await region(hosted, name)
      .getByText("Selected source", { exact: true })
      .waitFor({ timeout: 45_000 });
  await hosted.screenshot({ path: join(output, "hosted-selected.png") });
  console.log(
    "Actual hosted Chromium selected two trusted hosts, completed real host device approval and received WSS RPC frames.",
  );
  await addService(hosted, collision, "Conflicting identity");
  await signIn(hosted, collision, "Conflicting identity", manifest.hostedOrigin);
  await region(hosted, "Conflicting identity")
    .getByText("Host identity conflict", { exact: true })
    .waitFor({ timeout: 30_000 });
  assert.equal(
    await region(hosted, "Conflicting identity")
      .getByRole("button", { name: "Use this source" })
      .count(),
    0,
  );
  await region(hosted, names[1]).getByText("Selected source", { exact: true }).waitFor();
  await hosted.screenshot({ path: join(output, "hosted-identity-conflict.png") });
  await hosted.getByRole("button", { name: "Add Connect service" }).click();
  await hosted.getByRole("textbox", { name: "Name", exact: true }).fill("Unavailable service");
  await hosted
    .getByRole("textbox", { name: "Service address", exact: true })
    .fill(manifest.unavailableOrigin);
  await hosted.getByRole("button", { name: "Review service" }).click();
  await hosted
    .getByText("Connect service request failed", { exact: true })
    .waitFor({ timeout: 30_000 });
  assert.equal(await hosted.getByRole("button", { name: "Confirm and add" }).count(), 0);
  await hosted.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await region(hosted, "Unavailable service").count(), 0);
  console.log(
    "Actual Web identity conflicts and unavailable service diagnosis: legacy and different-key same-ID hosts cannot be selected; selected source preserved, unavailable service not configured.",
  );
  // On the independently paired self-hosted admin, unlink and rebind the real local host.
  await page.goto(manifest.webOrigin + "/settings/access");
  await page
    .getByText("Kode Connect V1 host binding", { exact: true })
    .waitFor({ timeout: 30_000 });
  const beforeLink = await fetch(a.adminOrigin + "/api/kode-connect/v1/link", {
    headers: { authorization: "Bearer " + a.adminToken },
  }).then((r) => r.json());
  await page.getByRole("button", { name: "Unlink host" }).click();
  await page.getByRole("button", { name: "Retry remote unlink" }).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: names[0], exact: true }).click();
  await page.getByRole("textbox", { name: "Approved host HTTPS origin" }).fill(a.endpoint);
  await page.getByRole("button", { name: "Review host binding" }).click();
  await page.getByRole("button", { name: "Confirm binding" }).click();
  await page.getByRole("button", { name: "Unlink host" }).waitFor({ timeout: 30_000 });
  const afterLink = await fetch(a.adminOrigin + "/api/kode-connect/v1/link", {
    headers: { authorization: "Bearer " + a.adminToken },
  }).then((r) => r.json());
  assert.equal(afterLink.link.state, "active");
  assert.notEqual(afterLink.link.binding.bindingId, beforeLink.link.binding.bindingId);
  const approvalRow = page
    .locator('[data-slot="settings-row"]')
    .filter({ hasText: "Require approval for new devices" });
  assert.equal(await approvalRow.getByRole("switch").getAttribute("aria-checked"), "true");
  await page.screenshot({ path: join(output, "selfhosted-host-binding.png") });
  console.log(
    "Actual self-hosted Sharing & access UI unlinked and rebound the exact local host with the chosen signed-in account.",
  );

  await page.goto(manifest.webOrigin + "/connect-services");
  await region(page, names[1]).getByRole("button", { name: "Edit", exact: true }).click();
  await region(page, names[1])
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Company B renamed");
  await region(page, names[1]).getByRole("button", { name: "Save", exact: true }).click();
  const renamed = "Company B renamed";
  await region(page, renamed).getByRole("button", { name: "Disable", exact: true }).click();
  await region(page, renamed).getByText("Disabled", { exact: true }).waitFor();
  await region(page, renamed).getByRole("button", { name: "Enable", exact: true }).click();
  await region(page, renamed).getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Isolated Connect sign-in" }).waitFor();
  await page.goto(manifest.webOrigin + "/connect-services");
  await region(page, renamed).getByRole("button", { name: "Cancel sign-in" }).click();
  await region(page, renamed).getByRole("button", { name: "Sign in", exact: true }).waitFor();
  await signIn(page, b, renamed, manifest.webOrigin);
  await region(page, renamed).getByRole("button", { name: "Sign out", exact: true }).click();
  await region(page, renamed).getByText("Signed out", { exact: true }).waitFor();
  await region(page, renamed).getByRole("button", { name: "Remove", exact: true }).click();
  await region(page, renamed).getByRole("button", { name: "Remove service", exact: true }).click();
  await region(page, renamed).waitFor({ state: "detached", timeout: 30_000 });
  await region(page, names[0])
    .getByText(/Signed in · employee-a/)
    .waitFor();
  assert.equal(
    await page.evaluate(
      async () => (await (await fetch("/api/auth/session")).json()).authenticated,
    ),
    true,
  );
  await region(hosted, names[1]).getByText("Selected source", { exact: true }).waitFor();
  console.log(
    "Actual instance rename, disable/enable, browser cancellation, relogin, sign-out and remove: other service, hosted source, independent pairing preserved.",
  );
  assert.deepEqual(errors, []);
} finally {
  await context.close();
  await browser.close();
}
