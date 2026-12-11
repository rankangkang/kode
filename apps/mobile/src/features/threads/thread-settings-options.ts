export * from "@t3tools/client-runtime/runtime-mode-choices";
import {
  withManagedRuntimeModeLimits as managed,
  withProviderRuntimeModeLimits as provider,
} from "@t3tools/client-runtime/runtime-mode-choices";
import { m } from "../../i18n/messages";
export function withManagedRuntimeModeLimits(...args: Parameters<typeof managed>) {
  return managed(args[0], args[1], args[2] ?? m);
}
export function withProviderRuntimeModeLimits(...args: Parameters<typeof provider>) {
  return provider(args[0], args[1], args[2] ?? m);
}
