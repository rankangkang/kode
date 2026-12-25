import type { KodeConnectReference } from "@t3tools/contracts/kode-connect";
import * as Atom from "effect/reactivity/Atom";

export const connectHostReferenceAtom = Atom.make<Extract<
  KodeConnectReference,
  { kind: "host" }
> | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:connect-host-reference"));
