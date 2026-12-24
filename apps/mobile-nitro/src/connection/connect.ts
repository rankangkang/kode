import { createConnectAtoms } from "@t3tools/client-runtime/state/connect";
import { createConnectHostAtoms } from "@t3tools/client-runtime/state/connect-host";

import { connectionAtomRuntime } from "./runtime.ts";

export const connectManagement = createConnectAtoms(connectionAtomRuntime);
export const connectHost = createConnectHostAtoms(connectionAtomRuntime);
