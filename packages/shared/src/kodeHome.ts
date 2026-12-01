// @effect-diagnostics nodeBuiltinImport:off -- also used by the dependency-free npm launcher and service launcher.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const KODE_HOME_CONFLICT_MESSAGE =
  "Kode needs its own data and runtime directories, separate from ~/.t3.";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function canonicalPath(location: string, depth = 0): string {
  if (depth >= 64) throw new Error("Could not resolve Kode home: too many symbolic links.");
  const absolute = NodePath.isAbsolute(location) ? location : NodePath.resolve(location);
  try {
    return NodeFS.realpathSync.native(absolute);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const parent = NodePath.dirname(absolute);
  if (parent === absolute) throw new Error("Could not resolve Kode home.");
  const resolvedParent = canonicalPath(parent, depth + 1);
  const resolved = NodePath.join(resolvedParent, NodePath.basename(absolute));
  if (NodeFS.lstatSync(resolved, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const target = NodeFS.readlinkSync(resolved);
    return canonicalPath(
      NodePath.isAbsolute(target) ? target : `${resolvedParent}${NodePath.sep}${target}`,
      depth + 1,
    );
  }
  return resolved;
}

const inside = (root: string, file: string) => {
  const relative = NodePath.relative(root, file);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
};

function entries(directory: string): NodeFS.Dirent[] {
  try {
    return NodeFS.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (missing(error) || (error as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw error;
  }
}

function stateLocations(baseDir: string) {
  const locations = [canonicalPath(baseDir)];
  const files: string[] = [];
  const runtimeParents = ["runtime/versions", "runtime/archives", "ssh-launch", "wsl-runtime"];
  const folders = [
    "",
    "userdata",
    "userdata/secrets",
    "userdata/themes",
    "runtime",
    ...runtimeParents,
    ...runtimeParents.flatMap((parent) =>
      entries(NodePath.join(baseDir, parent))
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => NodePath.join(parent, entry.name)),
    ),
  ];
  for (const folder of folders) {
    for (const entry of entries(NodePath.join(baseDir, folder))) {
      const relative = NodePath.join(folder, entry.name);
      const file = NodePath.join(baseDir, relative);
      if (entry.isSymbolicLink()) locations.push(canonicalPath(file));
      if (entry.isFile() && folder !== "") files.push(relative);
    }
  }
  return { locations, files };
}

/** Check before writing to a home or replacing a runtime, even when a link target is still missing. */
export function assertSeparateKodeHome(baseDir: string, homeDir: string): void {
  const original = NodePath.join(homeDir, ".t3");
  const originalExists = NodeFS.lstatSync(original, { throwIfNoEntry: false }) !== undefined;
  const kode = stateLocations(baseDir);
  const t3 = stateLocations(original);
  for (const location of kode.locations) {
    if (
      t3.locations.some(
        (source) => inside(source, location) || (originalExists && inside(location, source)),
      )
    ) {
      throw new Error(KODE_HOME_CONFLICT_MESSAGE);
    }
  }
  for (const relative of kode.files) {
    const file = NodeFS.statSync(NodePath.join(baseDir, relative), { throwIfNoEntry: false });
    if (!file || file.nlink < 2 || file.ino === 0) continue;
    const source = NodeFS.statSync(NodePath.join(original, relative), { throwIfNoEntry: false });
    if (source && source.dev === file.dev && source.ino === file.ino) {
      throw new Error(KODE_HOME_CONFLICT_MESSAGE);
    }
  }
}
