// oxlint-disable effecttsgo/node-builtin-import -- exercises the dependency-free filesystem guard.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it, expect } from "vite-plus/test";
import { assertSeparateKodeHome } from "./kodeHome.ts";

it("allows independent homes but does not accept overlapping physical state or runtime directories", () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kode-home-isolation-"));
  const original = NodePath.join(home, ".t3");
  const kode = NodePath.join(home, ".kode");
  const sharedRuntime = NodePath.join(original, "runtime", "versions");
  try {
    expect(() => assertSeparateKodeHome(kode, home)).not.toThrow();
    NodeFS.mkdirSync(sharedRuntime, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(kode, "runtime"), { recursive: true });
    expect(() => assertSeparateKodeHome(kode, home)).not.toThrow();
    expect(() => assertSeparateKodeHome(original, home)).toThrow("separate from ~/.t3");
    const notes = NodePath.join(home, "notes");
    NodeFS.mkdirSync(notes);
    for (const root of [original, kode]) {
      NodeFS.symlinkSync(notes, NodePath.join(root, "personal-notes"), "junction");
    }
    expect(() => assertSeparateKodeHome(kode, home)).not.toThrow();
    NodeFS.symlinkSync(sharedRuntime, NodePath.join(kode, "runtime", "versions"), "junction");
    expect(() => assertSeparateKodeHome(kode, home)).toThrow("separate from ~/.t3");
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
});

it("refuses shared database files even when the two homes are separate directories", () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kode-home-files-"));
  try {
    const original = NodePath.join(home, ".t3", "userdata");
    const kode = NodePath.join(home, ".kode", "userdata");
    NodeFS.mkdirSync(original, { recursive: true });
    NodeFS.mkdirSync(kode, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(original, "statev2.sqlite"), "fixture");
    NodeFS.linkSync(
      NodePath.join(original, "statev2.sqlite"),
      NodePath.join(kode, "statev2.sqlite"),
    );
    expect(() => assertSeparateKodeHome(NodePath.dirname(kode), home)).toThrow(
      "separate from ~/.t3",
    );
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
});
