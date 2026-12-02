import type { KodeConnectReference } from "@t3tools/contracts/kode-connect";
import { Atom } from "effect/reactivity";

export const connectHostReferenceAtom = Atom.make<Extract<
  KodeConnectReference,
  { kind: "host" }
> | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:connect-host-reference"));
