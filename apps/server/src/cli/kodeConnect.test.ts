import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpClient from "effect/http/HttpClient";
import * as TestConsole from "effect/testing/TestConsole";

import { runCliWith } from "../binCli.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
  type PersistedServerRuntimeState,
} from "../serverRuntimeState.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "kode connect v1 runtime state validation",
  (it) => {
    const deadPid = 4_194_305;
    const runStatus = (baseDir: string, requests: Array<string>, hostState: unknown) =>
      Effect.gen(function* () {
        yield* runCliWith(["connect", "status-v1", "--base-dir", baseDir], {
          version: "0.0.0",
          cloudEnabled: true,
        });
        return (yield* TestConsole.logLines).join("\n");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => {
                requests.push(request.url);
                return Effect.succeed(
                  HttpClientResponse.fromWeb(request, Response.json(hostState)),
                );
              }),
            ),
          ),
        ),
      );
    const messageOf = (error: unknown) =>
      typeof error === "object" && error !== null && "message" in error
        ? String(error.message)
        : String(error);
    const writeRuntime = (baseDir: string, state: PersistedServerRuntimeState) =>
      persistServerRuntimeState({
        path: `${baseDir}/userdata/server-runtime.json`,
        state,
      });

    it.effect("ignores a stale runtime record without contacting its origin", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v1-stale-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 43210,
        });
        yield* writeRuntime(baseDir, { ...state, pid: deadPid });
        const requests: Array<string> = [];
        const printed = yield* runStatus(baseDir, requests, {});
        assert.equal(JSON.parse(printed).host, null);
        assert.deepEqual(requests, []);
      }),
    );

    it.effect("refuses group- or world-writable runtime state", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v1-mode-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 43210,
        });
        yield* writeRuntime(baseDir, { ...state, pid: process.pid });
        yield* fs.chmod(`${baseDir}/userdata/server-runtime.json`, 0o666);
        const requests: Array<string> = [];
        const error = yield* Effect.flip(runStatus(baseDir, requests, {}));
        assert.include(messageOf(error), "writable by other users");
        assert.deepEqual(requests, []);
      }),
    );

    it.effect("refuses a runtime origin with a path or unexpected form", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v1-origin-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 43210,
        });
        yield* writeRuntime(baseDir, {
          ...state,
          pid: process.pid,
          origin: "http://127.0.0.1:43210/not-an-origin",
        });
        const requests: Array<string> = [];
        const error = yield* Effect.flip(runStatus(baseDir, requests, {}));
        assert.include(messageOf(error), "unexpected origin");
        assert.deepEqual(requests, []);
      }),
    );

    it.effect("accepts an explicit default port and rejects a mismatched host identity", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v1-identity-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 80,
        });
        yield* writeRuntime(baseDir, {
          ...state,
          pid: process.pid,
          origin: "http://127.0.0.1:80",
        });
        const requests: Array<string> = [];
        const error = yield* Effect.flip(
          runStatus(baseDir, requests, {
            environmentId: "another-host",
            hostIdentity: {
              keyId: "A".repeat(43),
              publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
            },
            link: null,
          }),
        );
        assert.include(messageOf(error), "host identity does not match");
        assert.deepEqual(requests, ["http://127.0.0.1/api/kode-connect/v1/link"]);
      }),
    );

    it.effect("reports active tunnel status without initializing UI i18n", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v1-tunnel-" });
        const environmentId = "11111111-1111-4111-8111-111111111111";
        yield* fs.makeDirectory(`${baseDir}/userdata`, { recursive: true });
        yield* fs.writeFileString(`${baseDir}/userdata/environment-id`, `${environmentId}\n`);
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 43210,
        });
        yield* writeRuntime(baseDir, {
          ...state,
          pid: process.pid,
          origin: "http://127.0.0.1:43210",
        });
        const checkedAt = "2026-12-30T02:30:00.000Z";
        const requests: Array<string> = [];
        const hostIdentity = {
          keyId: "A".repeat(43),
          publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
        };
        const printed = yield* runStatus(baseDir, requests, {
          environmentId,
          hostIdentity,
          tunnelStatus: { state: "connected", checkedAt },
          link: {
            state: "active",
            revocations: [],
            binding: {
              bindingId: "bnd_test",
              environmentId,
              label: "dev-host",
              hostIdentity,
              endpoint: {
                httpBaseUrl: "https://connect.example.com/e/bnd_test",
                wsBaseUrl: "wss://connect.example.com/e/bnd_test",
              },
              serviceId: "https://connect.example.com",
              serviceIdentity: {
                keyId: "B".repeat(43),
                publicKey: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
              },
              owner: { issuer: "https://connect.example.com", subject: "alice" },
              hostTunnelUrl: "wss://connect.example.com/v1/host-tunnel",
            },
          },
        });
        assert.deepEqual(JSON.parse(printed).tunnelStatus, {
          state: "connected",
          checkedAt,
        });
      }),
    );
  },
);
