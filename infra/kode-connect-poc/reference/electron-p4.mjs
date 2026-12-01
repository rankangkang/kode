import { app, BrowserWindow, ipcMain } from "electron";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const assert = NodeAssert.default;
const { mkdirSync, readFileSync, writeFileSync } = NodeFS;
const { createServer } = NodeHttp;
const { createRequire } = NodeModule;
const { join } = NodePath;
const { pathToFileURL } = NodeURL;

const repo = process.env.KODE_P4_REPO;
const home = process.env.KODE_P4_ELECTRON_HOME;
const manifest = JSON.parse(readFileSync(process.env.KODE_CONNECT_TEST_MANIFEST, "utf8"));
const service = manifest.services[0];
const employee = "employee-a";
const password = JSON.parse(readFileSync(manifest.accountsPath, "utf8")).accounts[employee]
  .testPassword;
const state = join(home, "electron-userdata");
mkdirSync(state, { recursive: true, mode: 0o700 });
app.setName("Kode P4 isolated IPC verification");
app.setPath("userData", state);
app.setPath("sessionData", state);
app.commandLine.appendSwitch("use-mock-keychain");
const require = createRequire(join(repo, "apps/desktop/package.json"));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const fromRepo = (name) => import(pathToFileURL(join(repo, name)).href);

async function run() {
  const [
    Effect,
    Layer,
    Option,
    NodeServices,
    NodeCrypto,
    FetchHttpClient,
    Ipc,
    IpcMethods,
    Window,
    Shell,
    Channels,
    Store,
    Environment,
    Config,
    Saved,
    Safe,
    Persistence,
    Keys,
    Persistent,
    Dpop,
  ] = await Promise.all([
    load("effect/Effect"),
    load("effect/Layer"),
    load("effect/Option"),
    load("@effect/platform-node/NodeServices"),
    load("@effect/platform-node/NodeCrypto"),
    load("effect/http/FetchHttpClient"),
    fromRepo("apps/desktop/src/ipc/DesktopIpc.ts"),
    fromRepo("apps/desktop/src/ipc/methods/connectAuth.ts"),
    fromRepo("apps/desktop/src/electron/ElectronWindow.ts"),
    fromRepo("apps/desktop/src/electron/ElectronShell.ts"),
    fromRepo("apps/desktop/src/ipc/channels.ts"),
    fromRepo("apps/desktop/src/app/DesktopConnectionCatalogStore.ts"),
    fromRepo("apps/desktop/src/app/DesktopEnvironment.ts"),
    fromRepo("apps/desktop/src/app/DesktopConfig.ts"),
    fromRepo("apps/desktop/src/settings/DesktopSavedEnvironments.ts"),
    fromRepo("apps/desktop/src/electron/ElectronSafeStorage.ts"),
    fromRepo("packages/client-runtime/src/connect/catalogStore.ts"),
    fromRepo("packages/client-runtime/src/connect/proofKeys.ts"),
    fromRepo("packages/client-runtime/src/connect/persistentSessions.ts"),
    fromRepo("packages/client-runtime/src/relay/dpopProof.ts"),
  ]);
  const preload = join(home, "preload.cjs");
  writeFileSync(
    preload,
    `const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("authTest",{
reserve:()=>ipcRenderer.invoke(${JSON.stringify(Channels.RESERVE_CONNECT_AUTH_CHANNEL)}),
receive:(input)=>ipcRenderer.invoke(${JSON.stringify(Channels.RECEIVE_CONNECT_AUTH_CHANNEL)},input),
cancel:(id)=>ipcRenderer.invoke(${JSON.stringify(Channels.CANCEL_CONNECT_AUTH_CHANNEL)},id),
});`,
  );
  const server = createServer((_req, res) =>
    res
      .writeHead(200, { "content-type": "text/html" })
      .end("<!doctype html><title>Isolated renderer</title>"),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const options = {
    show: false,
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  };
  const main = new BrowserWindow(options);
  const guest = new BrowserWindow(options);
  await Promise.all([main.loadURL(origin + "/main"), guest.loadURL(origin + "/guest")]);
  const invoke = (window, method, input) =>
    window.webContents.executeJavaScript(
      "window.authTest[" +
        JSON.stringify(method) +
        "](" +
        (input === undefined ? "" : JSON.stringify(input)) +
        ")",
    );
  const navigate = async (authorizationUrl) => {
    let url = new URL(authorizationUrl);
    const jar = new Map();
    for (let hop = 0; hop < 20; hop++) {
      if (url.origin !== service.issuer) {
        assert.equal((await fetch(url, { redirect: "error" })).status, 200);
        return true;
      }
      const cookie = [...jar.values()]
        .filter((item) => url.pathname.startsWith(item.path))
        .map((item) => item.value)
        .join("; ");
      const headers = cookie ? { cookie } : {};
      if (url.pathname.startsWith("/interaction/"))
        headers.authorization =
          "Basic " + Buffer.from(employee + ":" + password).toString("base64");
      const res = await fetch(url, { headers, redirect: "manual" });
      for (const value of res.headers.getSetCookie()) {
        const [entry, ...attrs] = value.split(";").map((s) => s.trim());
        const path = attrs.find((s) => s.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
        const key = entry.split("=")[0] + ":" + path;
        if (attrs.some((s) => s.toLowerCase() === "max-age=0")) jar.delete(key);
        else jar.set(key, { value: entry, path });
      }
      assert([302, 303].includes(res.status));
      url = new URL(res.headers.get("location"), url);
    }
    throw new Error("OAuth redirect limit");
  };
  let completeBrowser = false;
  const windows = Layer.mock(Window.ElectronWindow, {
    main: Effect.succeedSome(main),
    currentMainOrFirst: Effect.succeedSome(main),
    reveal: () => Effect.void,
  });
  // The OS browser launch is controlled only at this boundary. The actual AS and callback HTTP are real.
  const shell = Layer.mock(Shell.ElectronShell, {
    openExternal: (url) =>
      completeBrowser ? Effect.promise(() => navigate(url)) : Effect.succeed(true),
  });
  const HostProcess = await fromRepo("packages/shared/src/HostProcess.ts");
  const platform = await Effect.runPromise(HostProcess.Platform);
  const architecture = await Effect.runPromise(HostProcess.Architecture);
  const env = Environment.layer({
    dirname: join(repo, "apps/desktop/src"),
    homeDirectory: home,
    platform,
    processArch: architecture,
    appVersion: "1.0.0",
    appPath: repo,
    isPackaged: true,
    resourcesPath: home,
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, Config.layerTest({ T3CODE_HOME: home }))),
  );
  const deps = Layer.mergeAll(env, Safe.layer, NodeServices.layer, NodeCrypto.layer);
  const storeLayer = Store.layer.pipe(
    Layer.provideMerge(Saved.layer.pipe(Layer.provideMerge(deps))),
    Layer.provideMerge(deps),
  );
  const layer = Layer.mergeAll(
    storeLayer,
    NodeCrypto.layer,
    FetchHttpClient.layer,
    windows,
    shell,
    Ipc.layer(ipcMain).pipe(Layer.provide(windows)),
  );
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ipc = yield* Ipc.DesktopIpc;
          yield* ipc.handle(IpcMethods.reserveConnectAuth);
          yield* ipc.handle(IpcMethods.receiveConnectAuth);
          yield* ipc.handle(IpcMethods.cancelConnectAuth);
          const store = yield* Store.DesktopConnectionCatalogStore;
          assert.equal(yield* store.storageMode, "v2");
          const catalog = Persistence.makeConnectCatalogStore(
            {
              read: store.readV2,
              readLegacy: store.readLegacyForV2,
              compareAndSet: store.compareAndSetV2,
              markMigrated: store.markMigratedV2,
            },
            null,
          );
          const proofKey = (keyId, publicJwk) => ({
            publicJwk,
            sign: (data) =>
              store
                .signConnectProof(keyId, data)
                .pipe(
                  Effect.mapError(
                    () => new Dpop.DpopProofError({ message: "isolated desktop sign failed" }),
                  ),
                ),
          });
          const keys = Keys.ConnectProofKeyStore.of({
            create: store.createConnectKey.pipe(
              Effect.map(({ keyId, publicJwk }) => ({ keyId, key: proofKey(keyId, publicJwk) })),
            ),
            load: (keyId) =>
              store
                .loadConnectKey(keyId)
                .pipe(
                  Effect.map((key) => (key ? Option.some(proofKey(keyId, key)) : Option.none())),
                ),
            remove: store.removeConnectKey,
          });
          const sessions = yield* Persistent.makePersistentConnectSessions(catalog, keys);
          const trusted = yield* sessions.discover(service.origin, "desktop");
          yield* sessions.configure({
            instanceId: "electron-a",
            name: "Electron A",
            service: trusted,
            platform: "desktop",
          });
          yield* Effect.promise(async () => {
            await assert.rejects(invoke(guest, "reserve"));
            const reservation = await invoke(main, "reserve");
            await assert.rejects(invoke(guest, "cancel", reservation.id));
            await main.loadURL(origin + "/new-document");
            await assert.rejects(fetch(reservation.redirectUri));
          });
          const cancelled = yield* Effect.promise(() => invoke(main, "reserve"));
          const pending = yield* sessions.beginLogin({
            instanceId: "electron-a",
            ownerId: cancelled.id,
            redirectUri: cancelled.redirectUri,
          });
          yield* Effect.promise(async () => {
            const received = invoke(main, "receive", {
              id: cancelled.id,
              authorizationUrl: pending.authorizationUrl,
              issuer: service.issuer,
            });
            const terminal = assert.rejects(received);
            await invoke(main, "cancel", cancelled.id);
            await terminal;
          });
          yield* sessions.cancelPending((tx) => tx.state === pending.state);
          assert.equal((yield* catalog.read).pendingLogins.length, 0);
          completeBrowser = true;
          const reservation = yield* Effect.promise(() => invoke(main, "reserve"));
          const login = yield* sessions.beginLogin({
            instanceId: "electron-a",
            ownerId: reservation.id,
            redirectUri: reservation.redirectUri,
          });
          const callbackUrl = yield* Effect.promise(() =>
            invoke(main, "receive", {
              id: reservation.id,
              authorizationUrl: login.authorizationUrl,
              issuer: service.issuer,
            }),
          );
          yield* sessions.finishLogin({ ownerId: reservation.id, callbackUrl });
          const saved = yield* catalog.read;
          assert.equal(saved.instances[0].account.subject, employee);
          assert.equal(saved.instances[0].account.issuer, service.issuer);
          assert.equal(saved.pendingLogins.length, 0);
          assert.equal(Option.isSome(yield* keys.load(saved.instances[0].account.keyId)), true);
          console.log(
            "Real Electron main IPC + sandboxed renderer: untrusted second window rejected, navigation closed reservation, cancel retired transaction, resumed fresh actual OAuth callback and persisted account using real safeStorage (controlled test keyring and external browser launch boundary).",
          );
        }).pipe(Effect.provide(layer)),
      ),
    );
  } finally {
    main.destroy();
    guest.destroy();
    server.closeAllConnections();
    server.close();
  }
}
void app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error("Electron P4 check failed:", error?.message ?? String(error));
      app.exit(1);
    },
  );
