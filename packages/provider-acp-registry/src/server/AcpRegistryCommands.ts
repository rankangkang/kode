import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts/server";

const MAX_ID_LENGTH = 128;
const MAX_DESCRIPTION_LENGTH = 1_024;

const boundedText = (value: string, maximumLength: number): string =>
  value.trim().slice(0, maximumLength);

const boundedOpaqueValue = (value: string, maximumLength: number): string | undefined =>
  value.length > 0 && value === value.trim() && value.length <= maximumLength ? value : undefined;

export interface AcpRegistryAvailableCommand {
  readonly name: string;
  readonly description: string;
  readonly input?: { readonly type?: string; readonly hint: string } | null;
  readonly _meta?: Readonly<Record<string, unknown>> | null;
}

export interface AcpRegistryAvailableCommands {
  readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
}

export function normalizeAcpRegistryCommands(
  commands: ReadonlyArray<AcpRegistryAvailableCommand>,
): AcpRegistryAvailableCommands {
  const seen = new Set<string>();
  const slashCommands: Array<ServerProviderSlashCommand> = [];
  const skills: Array<ServerProviderSkill> = [];
  for (const command of commands) {
    const name = boundedOpaqueValue(command.name, MAX_ID_LENGTH);
    if (name === undefined) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description = boundedText(command.description, MAX_DESCRIPTION_LENGTH);
    const hint = command.input ? boundedText(command.input.hint, MAX_DESCRIPTION_LENGTH) : "";
    const isDollarSkill = name.startsWith("$");
    if (isDollarSkill || command._meta?.["cognition.ai/category"] === "Skills") {
      const skillName = isDollarSkill ? boundedOpaqueValue(name.slice(1), MAX_ID_LENGTH) : name;
      if (skillName === undefined) continue;
      skills.push({
        name: skillName,
        ...(description ? { description } : {}),
        path: `acp://skill/${encodeURIComponent(skillName)}`,
        scope: "agent",
        enabled: true,
      });
    } else {
      slashCommands.push({
        name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      });
    }
  }
  return { slashCommands, skills };
}
