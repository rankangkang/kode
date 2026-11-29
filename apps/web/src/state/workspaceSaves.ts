import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

const saveCounts = Atom.family((_workspace: string) => Atom.make(0));

export function workspaceSaveCount(environmentId: EnvironmentId | null, cwd: string | null) {
  return saveCounts(JSON.stringify([environmentId, cwd]));
}

export function workingTreeRevision(agentRevision: string | null, saveCount: number) {
  return saveCount ? JSON.stringify([agentRevision, saveCount]) : agentRevision;
}
