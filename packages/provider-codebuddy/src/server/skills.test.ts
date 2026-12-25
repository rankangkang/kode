import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { normalizeAcpRegistryCommands } from "@t3tools/provider-acp-registry/server/AcpRegistryCommands";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { makeCodeBuddySkillPreparation, normalizeCodeBuddyCommands } from "./skills.ts";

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
      const prepare = yield* makeCodeBuddySkillPreparation(instanceId);
      expect(yield* prepare("Price $5", { runtimePolicy: { cwd } })).toEqual({
        text: "Price $5",
        content: [],
      });
      const pending = yield* prepare("$project-review --fix $5", {
        runtimePolicy: { cwd },
      }).pipe(Effect.forkChild);
      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [skill],
        slashCommands: [],
      });
      expect(yield* Fiber.join(pending)).toEqual({ text: "/project-review --fix $5", content: [] });

      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [skill, { name: "plugin:scan", path: "acp://skill/plugin%3Ascan", enabled: true }],
        slashCommands: [],
      });
      const pluginSelection = {
        type: "resource_link",
        name: "plugin:scan",
        uri: "skill://plugin%3Ascan",
        _meta: { skillName: "plugin:scan", autoAttached: true },
      };
      expect(
        yield* prepare("Use $project-review and $plugin:scan with $HOME", {
          runtimePolicy: { cwd },
        }),
      ).toEqual({
        text: "Use /project-review and /plugin:scan with $HOME",
        content: [
          {
            type: "resource_link",
            name: "project-review",
            uri: "skill://project-review",
            _meta: { skillName: "project-review", autoAttached: true },
          },
          pluginSelection,
        ],
      });
      expect(
        yield* prepare("$project-review --fix $plugin:scan $plugin:scan", {
          runtimePolicy: { cwd },
        }),
      ).toEqual({
        text: "/project-review --fix /plugin:scan /plugin:scan",
        content: [pluginSelection],
      });

      yield* coordinator.publishAvailableCommands(instanceId, cwd, {
        skills: [],
        slashCommands: [],
      });
      const removed = yield* prepare("$project-review", { runtimePolicy: { cwd } }).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(removed)).toEqual({ text: "$project-review", content: [] });
    }).pipe(Effect.provide(AcpRegistryRuntimeCoordinator.layer)),
  );
});
