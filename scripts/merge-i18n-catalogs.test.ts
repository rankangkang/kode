import { assert, describe, it } from "@effect/vitest";

import { mergeCatalogs } from "./merge-i18n-catalogs.ts";

describe("merge-i18n-catalogs", () => {
  it("applies upstream additions, updates, and removals while keeping Kode-only keys", () => {
    const result = mergeCatalogs(
      {
        unchanged: "base",
        updated: "old",
        removed: "old",
        kode: "base",
      },
      {
        unchanged: "base",
        updated: "old",
        removed: "old",
        kode: "Kode",
        kodeAdded: "only Kode",
      },
      {
        unchanged: "base",
        updated: "new",
        upstreamAdded: ["Hallo ", ["name"]],
        kode: "base",
      },
    );

    assert.deepStrictEqual(result.conflicts, []);
    assert.deepStrictEqual(result.catalog, {
      unchanged: "base",
      updated: "new",
      upstreamAdded: ["Hallo ", ["name"]],
      kode: "Kode",
      kodeAdded: "only Kode",
    });
  });

  it("reports dual edits and delete/modify conflicts for manual resolution", () => {
    const result = mergeCatalogs(
      { both: "base", theirsDeleted: "base", oursDeleted: "base" },
      { both: "ours", theirsDeleted: "ours" },
      { both: "theirs", oursDeleted: "theirs" },
    );

    assert.deepStrictEqual(result.conflicts, ["both", "oursDeleted", "theirsDeleted"]);
  });
});
