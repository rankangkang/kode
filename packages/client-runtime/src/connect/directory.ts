import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConnectionCatalogEntry, ConnectionRoute } from "../connection/catalog.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "../connection/model.ts";
import type { KodeConnectSource } from "./source.ts";

export type ConnectDirectoryConflict = "unverified-legacy-identity" | "host-key-mismatch";
export interface ConnectDirectoryView {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly endpoint: { readonly httpBaseUrl: string; readonly wsBaseUrl: string };
  readonly availability: "checking" | "online" | "offline" | "error";
  readonly source:
    | {
        readonly providerId: "t3";
        readonly instanceId: "t3";
        readonly serviceId: string;
        readonly accountId: string;
      }
    | ({ readonly providerId: "kode-connect" } & KodeConnectSource);
  readonly local?: boolean;
  readonly conflict?: ConnectDirectoryConflict;
  readonly savedConnection?: ConnectionRoute;
  readonly selected?: boolean;
  readonly transport?: "direct" | "relay";
}

export interface ConnectPendingSelection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly enabled: boolean;
  readonly source: KodeConnectSource;
}

export const isLocalPlatformEntry = (entry: ConnectionCatalogEntry | undefined) =>
  entry !== undefined &&
  (entry.platformManaged === true || entry.target._tag === "PrimaryConnectionTarget");

export interface ConnectInstanceView {
  readonly id: string;
  readonly name: string;
  readonly providerId: "t3" | "kode-connect";
  readonly serviceId: string;
  readonly enabled: boolean;
  readonly account?: { readonly subject: string; readonly issuer?: string };
  readonly reauthRequired?: boolean;
  readonly reauthAccount?: { readonly subject: string; readonly issuer: string };
  readonly pendingSelections?: ReadonlyArray<ConnectPendingSelection>;
  readonly generation?: string | number;
  readonly signingKeyId?: string;
  readonly hostTunnelUrl?: string;
  readonly peerRelaySupported?: boolean;
  readonly scopes?: ReadonlyArray<string>;
  readonly issuer?: string;
  readonly loginPending?: boolean;
  readonly environments: ReadonlyArray<ConnectDirectoryView>;
  readonly listed: boolean;
  readonly refreshing: boolean;
  readonly error?: ConnectionAttemptError;
}

export const notRegistered = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The selected Connect registration is unavailable.",
  });
