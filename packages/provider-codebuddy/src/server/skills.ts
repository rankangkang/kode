import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  normalizeAcpRegistryCommands,
  type AcpRegistryAvailableCommands,
} from "@t3tools/provider-acp-registry/server/AcpRegistryCommands";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export const normalizeCodeBuddyCommands: typeof normalizeAcpRegistryCommands = (commands) => {
  const advertised = new Map<string, (typeof commands)[number]>();
  for (const command of commands) {
    const key = command.name.toLowerCase();
    if (!advertised.has(key)) advertised.set(key, command);
  }
  const normalized = normalizeAcpRegistryCommands(commands);
  const skills = [...normalized.skills];
  const slashCommands = normalized.slashCommands.filter((command) => {
    const meta = advertised.get(command.name.toLowerCase())?._meta;
    if (meta?.type !== "skill") return true;
    skills.push({
      name: command.name,
      ...(command.description ? { description: command.description } : {}),
      path: `acp://skill/${encodeURIComponent(command.name)}`,
      scope: meta.source === "project" || meta.source === "user" ? meta.source : "agent",
      enabled: true,
    });
    return false;
  });
  return { slashCommands, skills };
};

export const makeCodeBuddySkillPreparation = Effect.fn("CodeBuddySkills.makePreparation")(
  function* (instanceId: ProviderInstanceId) {
    const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
    return Effect.fn("CodeBuddySkills.prepareUserMessage")(function* (
      text: string,
      input: { readonly runtimePolicy: { readonly cwd: string | null } },
    ) {
      const mentions = Array.from(text.matchAll(SKILL_MENTION_PATTERN));
      const names = new Set(mentions.flatMap((match) => match[2] ?? []));
      if (names.size === 0) return { text, content: [] };
      const cwd = input.runtimePolicy.cwd ?? process.cwd();
      const ready = yield* Deferred.make<AcpRegistryAvailableCommands>();
      const catalog = yield* Effect.gen(function* () {
        yield* coordinator
          .watchAvailableCommands(instanceId, (update) =>
            update.cwd === cwd && update.commands.skills.some((skill) => names.has(skill.name))
              ? Deferred.succeed(ready, update.commands).pipe(Effect.asVoid)
              : Effect.void,
          )
          .pipe(Effect.forkScoped);
        return yield* Deferred.await(ready);
      }).pipe(Effect.scoped, Effect.timeoutOption("5 seconds"));
      // A session can advertise built-ins before its project skills finish loading.
      const available = Option.isSome(catalog)
        ? catalog.value.skills
        : (Option.getOrUndefined(yield* coordinator.getAvailableCommands(instanceId, cwd))?.commands
            .skills ?? []);
      const known = new Set(available.map((skill) => skill.name));
      const leading = mentions.find(
        (match) =>
          known.has(match[2] ?? "") &&
          text.slice(0, (match.index ?? 0) + (match[1]?.length ?? 0)).trim().length === 0,
      )?.[2];
      return {
        text: text.replace(SKILL_MENTION_PATTERN, (match, prefix: string, name: string) =>
          known.has(name) ? `${prefix}/${name}` : match,
        ),
        // CodeBuddy only expands a leading slash; resource links select inline and additional skills.
        content: [...names].flatMap((name) =>
          known.has(name) && name !== leading
            ? [
                {
                  type: "resource_link" as const,
                  name,
                  uri: `skill://${encodeURIComponent(name)}`,
                  _meta: { skillName: name, autoAttached: true },
                },
              ]
            : [],
        ),
      };
    });
  },
);
