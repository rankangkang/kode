import { ProviderInstanceId } from "@t3tools/contracts";
import { normalizeAcpRegistryCommands } from "@t3tools/provider-acp-registry/server";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { makeCodeBuddySkillRewriter, normalizeCodeBuddyCommands } from "./skills.ts";

describe("CodeBuddy skills", () => {
  it("recognizes CodeBuddy's advertised skills without changing generic ACP classification", () => {
    // CodeBuddy 2.188.0 advertises skills in this shape after its initial built-in list.
    const commands = [
      {
        name: "project-review",
        description: "Review this project",
        _meta: { type: "skill", source: "project", isBuiltIn: false },
      },
      {
        name: "personal-review",
        description: "Personal review",
        _meta: { type: "skill", source: "user", isBuiltIn: false },
      },
      { name: "compact", description: "Compact context" },
      { name: "custom-command", description: "A command", _meta: { type: "command" } },
    ];
    const catalog = normalizeCodeBuddyCommands(commands);
    expect(catalog.skills).toEqual([
      {
        name: "project-review",
        description: "Review this project",
        path: "acp://skill/project-review",
        scope: "project",
        enabled: true,
      },
      {
        name: "personal-review",
        description: "Personal review",
        path: "acp://skill/personal-review",
        scope: "user",
        enabled: true,
      },
    ]);
    expect(catalog.slashCommands.map((command) => command.name)).toEqual([
      "compact",
      "custom-command",
    ]);
    expect(normalizeAcpRegistryCommands(commands).skills).toEqual([]);
    expect(
      normalizeAcpRegistryCommands(commands).slashCommands.map((command) => command.name),
    ).toEqual(commands.map((command) => command.name));
  });

  it.effect("waits for this instance and workspace's skill before invoking its native form", () =>
    Effect.gen(function* () {
      const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
      const instanceId = ProviderInstanceId.make("codebuddy_test");
      const other = ProviderInstanceId.make("codebuddy_other");
      const cwd = "/project-a";
      const skill = { name: "project-review", path: "acp://skill/project-review", enabled: true };
      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [],
        slashCommands: [],
      });
      yield* coordinator.publishAvailableCommands(instanceId, "/project-b", {
        skills: [skill],
        slashCommands: [],
      });
      yield* coordinator.publishAvailableCommands(other, cwd, {
        skills: [skill],
        slashCommands: [],
      });
      const rewrite = yield* makeCodeBuddySkillRewriter(instanceId);
      expect(yield* rewrite("Price $5", { runtimePolicy: { cwd } })).toBe("Price $5");
      const pending = yield* rewrite("$project-review --fix $5", {
        runtimePolicy: { cwd },
      }).pipe(Effect.forkChild);
      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [skill],
        slashCommands: [],
      });
      expect(yield* Fiber.join(pending)).toBe("/project-review --fix $5");

      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [],
        slashCommands: [],
      });
      const removed = yield* rewrite("$project-review", { runtimePolicy: { cwd } }).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(removed)).toBe("$project-review");
    }).pipe(Effect.provide(AcpRegistryRuntimeCoordinator.layer)),
  );
});
