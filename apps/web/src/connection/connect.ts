import { createConnectHostAtoms } from "@t3tools/client-runtime/state/connect-host";
import { createConnectAtoms } from "@t3tools/client-runtime/state/connect";
import { connectionAtomRuntime } from "./runtime";

export const connectManagement = createConnectAtoms(connectionAtomRuntime);
export const connectHost = createConnectHostAtoms(connectionAtomRuntime);
