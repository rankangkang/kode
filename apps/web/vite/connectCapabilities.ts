// oxlint-disable effecttsgo/node-builtin-import -- Vite emits the Connect build manifest outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { KODE_CONNECT_PROTOCOL_CAPABILITIES } from "@t3tools/client-runtime/connect/protocol-capabilities";
import type { Plugin } from "vite-plus";

const CAPABILITY_MANIFEST_PATH = "assets/kode-connect-capabilities.webmanifest";
const HOST_TUNNEL_CA_EXPORT = "kodeConnectHostTunnelCaMatches";

export function connectProtocolCapabilitiesPlugin({
  sourceVersion,
  buildId = NodeCrypto.randomUUID(),
  builtAt = new Date().toISOString(),
}: {
  readonly sourceVersion: string;
  readonly buildId?: string;
  readonly builtAt?: string;
}): Plugin {
  let capabilityModuleId = "";
  return {
    name: "t3code:connect-protocol-capabilities",
    apply: "build",
    configResolved(config) {
      capabilityModuleId = NodePath.resolve(
        config.root,
        "../../packages/client-runtime/src/connect/protocolCapabilities.ts",
      );
    },
    generateBundle(_options, bundle) {
      const renderedExports = new Map<string, Set<string>>();
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const [id, module] of Object.entries(output.modules)) {
          if (module.renderedLength === 0) continue;
          const normalized = NodePath.resolve(id);
          let exports = renderedExports.get(normalized);
          if (exports === undefined) {
            exports = new Set();
            renderedExports.set(normalized, exports);
          }
          for (const name of module.renderedExports) exports.add(name);
        }
      }
      const protocolCapabilities =
        renderedExports.get(capabilityModuleId)?.has(HOST_TUNNEL_CA_EXPORT) === true
          ? { ...KODE_CONNECT_PROTOCOL_CAPABILITIES }
          : {};
      this.emitFile({
        type: "asset",
        fileName: CAPABILITY_MANIFEST_PATH,
        source:
          JSON.stringify(
            {
              manifestVersion: 1,
              sourceVersion,
              buildId,
              builtAt,
              protocolCapabilities,
            },
            null,
            2,
          ) + "\n",
      });
    },
  };
}
