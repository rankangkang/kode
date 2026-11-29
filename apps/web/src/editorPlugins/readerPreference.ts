import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const preference = Schema.NullOr(Schema.String);
export function useReaderPreference(environmentId: EnvironmentId | null) {
  return useLocalStorage(`editor-plugin:${environmentId}`, null, preference);
}
