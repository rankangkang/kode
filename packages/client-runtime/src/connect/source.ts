import { KodeConnectEndpoint, KodeConnectOrigin } from "@t3tools/contracts/kode-connect";
import * as Schema from "effect/Schema";

/** Stable credential ownership, not a login generation or a bare environment id. */
export const KodeConnectSource = Schema.Struct({
  instanceId: Schema.String,
  serviceId: KodeConnectOrigin,
  serviceKeyId: Schema.String,
  issuer: Schema.String,
  subject: Schema.String,
  bindingId: Schema.String,
  hostKeyId: Schema.String,
  proofKeyThumbprint: Schema.String,
});
export type KodeConnectSource = typeof KodeConnectSource.Type;

export function kodeConnectSourceKey(source: KodeConnectSource): string {
  return JSON.stringify([
    source.instanceId,
    source.serviceId,
    source.serviceKeyId,
    source.issuer,
    source.subject,
    source.bindingId,
    source.hostKeyId,
    source.proofKeyThumbprint,
  ]);
}

// The independent catalog stores only source/endpoint; runtime generations never go to disk.
export const KodeConnectRouteReference = {
  source: KodeConnectSource,
  generation: Schema.String,
  selectionId: Schema.optionalKey(Schema.String),
  endpoint: KodeConnectEndpoint,
};
