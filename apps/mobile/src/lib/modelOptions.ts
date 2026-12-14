export * from "@t3tools/client-runtime/model-options";
import { describeUnavailableModelSelection as describe } from "@t3tools/client-runtime/model-options";
import { m } from "../i18n/messages";

export function describeUnavailableModelSelection(...args: Parameters<typeof describe>) {
  return describe(args[0], args[1], args[2], m);
}
