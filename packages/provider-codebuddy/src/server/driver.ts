import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  makeAcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@t3tools/provider-acp-registry/server/driver";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import type { ProviderDriver } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CodeBuddySettings } from "../settings.ts";
import { makeCodeBuddySkillPreparation, normalizeCodeBuddyCommands } from "./skills.ts";

const DRIVER_KIND = ProviderDriverKind.make("codebuddy");
const decodeSettings = Schema.decodeSync(CodeBuddySettings);
const decodeAcpSettings = Schema.decodeSync(AcpRegistrySettings);

export type CodeBuddyDriverEnv = AcpRegistryDriverEnv;

export const CodeBuddyDriver: ProviderDriver<CodeBuddySettings, CodeBuddyDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "CodeBuddy",
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: CodeBuddySettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("CodeBuddyDriver.create")(function* (input) {
    const binaryPath = expandHomePath(
      input.config.binaryPath || "codebuddy",
      yield* HostProcess.HomeDirectory,
    );
    const coordinator = yield* Effect.serviceOption(
      AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
    );
    if (Option.isNone(coordinator)) {
      return yield* new ProviderDriverError({
        driver: DRIVER_KIND,
        instanceId: input.instanceId,
        detail: "CodeBuddy requires the ACP workspace catalog service.",
      });
    }
    const prepareUserMessage = yield* makeCodeBuddySkillPreparation(input.instanceId).pipe(
      Effect.provideService(
        AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
        coordinator.value,
      ),
    );
    return yield* makeAcpRegistryDriver({
      driverKind: DRIVER_KIND,
      metadata: CodeBuddyDriver.metadata,
      normalizeCommands: normalizeCodeBuddyCommands,
      prepareUserMessage,
    }).create({
      ...input,
      config: decodeAcpSettings({
        source: "local",
        enabled: input.enabled,
        commandPath: binaryPath,
        commandArgs: ["--acp"],
        customModels: input.config.customModels,
      }),
    });
  }),
};
