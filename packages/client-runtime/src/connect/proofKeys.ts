import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { ConnectionAttemptError } from "../connection/model.ts";
import type { DpopProofKey } from "../relay/dpopProof.ts";

export class ConnectProofKeyStore extends Context.Service<
  ConnectProofKeyStore,
  {
    readonly create: Effect.Effect<
      { readonly keyId: string; readonly key: DpopProofKey },
      ConnectionAttemptError
    >;
    readonly load: (
      keyId: string,
    ) => Effect.Effect<Option.Option<DpopProofKey>, ConnectionAttemptError>;
    readonly remove: (keyId: string) => Effect.Effect<void, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/connect/proofKeys/ConnectProofKeyStore") {}
