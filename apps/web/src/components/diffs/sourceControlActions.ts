import type { GitWorkingTreeMutationResult } from "@t3tools/contracts/git";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";

export function reportWorkingTreeMutationResult(
  result:
    | { readonly _tag: "Success"; readonly value: GitWorkingTreeMutationResult }
    | { readonly _tag: "Failure" },
) {
  if (result._tag === "Failure") {
    toastManager.add({
      type: "error",
      title: m(msg("Changes could not be applied. Refresh and try again.")),
    });
    return false;
  }
  if (result.value.status !== "applied") {
    toastManager.add({
      type: "error",
      title:
        result.value.status === "stale"
          ? m(msg("Changes updated. Review the latest diff and try again."))
          : result.value.status === "locked"
            ? m(msg("Git is busy. Try again after the other Git operation finishes."))
            : m(msg("Some changes could not be applied. The diff has been refreshed.")),
    });
    return false;
  }
  return true;
}
