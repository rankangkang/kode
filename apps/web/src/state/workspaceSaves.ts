import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

const saveCounts = Atom.family((_workspace: string) => Atom.make(0));

export function workspaceSaveCount(environmentId: EnvironmentId | null, cwd: string | null) {
  return saveCounts(JSON.stringify([environmentId, cwd]));
}

export function workingTreeRevision(agentRevision: string | null, saveCount: number) {
  return saveCount ? JSON.stringify([agentRevision, saveCount]) : agentRevision;
}
