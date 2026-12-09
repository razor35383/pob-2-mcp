import fs from "fs";
import os from "os";
import path from "path";

/** Where the Lua engine lives and how to reach its modules. */
interface PoBLayout {
  kind: "checkout" | "macos-app";
  /** Directory holding HeadlessWrapper.lua; the cwd for the Lua process. */
  src: string;
  luaPath: string[];
  luaCPath: string[];
}

const exists = (p: string): boolean => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};

function appBundleCandidates(): string[] {
  const home = os.homedir();
  return [
    "/Applications/Path of Building.app",
    "/Applications/PathOfBuilding.app",
    path.join(home, "Applications", "Path of Building.app"),
    path.join(home, "Applications", "PathOfBuilding.app"),
  ];
}

/** A bundle only counts if it carries the pure-Lua modules. */
function findAppBundle(): string | null {
  return appBundleCandidates().find((b) => exists(path.join(b, "Contents", "Resources", "lua"))) ?? null;
}

/** The launcher's updater keeps the Application Support copy current, so prefer it. */
function macAppSrcCandidates(bundle: string): string[] {
  return [
    path.join(os.homedir(), "Library", "Application Support", "PathOfBuildingMac", "src"),
    path.join(bundle, "Contents", "Resources", "src"),
  ];
}

const stripSrc = (p: string): string =>
  p.endsWith(`${path.sep}src`) || p.endsWith("/src") ? p.slice(0, -4) : p;

function checkoutLayout(src: string): PoBLayout {
  const base = stripSrc(src);
  const runtime = path.join(base, "runtime");
  const runtimeLua = path.join(runtime, "lua");
  const luaRocks = path.join(os.homedir(), ".luarocks", "lib", "lua", "5.1");
  const ext = process.platform === "win32" ? "dll" : "so";

  return {
    kind: "checkout",
    src,
    luaPath: [path.join(runtimeLua, "?.lua"), path.join(runtimeLua, "?", "init.lua")],
    // runtime/ first so a checkout's own modules win over luarocks
    luaCPath: [path.join(runtime, `?.${ext}`), path.join(luaRocks, `?.${ext}`)],
  };
}

function macAppLayout(bundle: string, src: string): PoBLayout {
  const lua = path.join(bundle, "Contents", "Resources", "lua");
  const macos = path.join(bundle, "Contents", "MacOS");

  return {
    kind: "macos-app",
    src,
    // sha1 is a directory module, hence the ?/init.lua entry
    luaPath: [path.join(lua, "?.lua"), path.join(lua, "?", "init.lua")],
    // the bundle ships .dylib rather than .so
    luaCPath: [path.join(macos, "?.dylib")],
  };
}

/**
 * An explicit src wins, treated as a checkout unless it has no sibling runtime/ and an
 * app is installed. Otherwise prefer an installed app: no setup, and always the same
 * PoB the user runs.
 */
export function resolvePoBLayout(explicitSrc?: string): PoBLayout {
  const bundle = process.platform === "darwin" ? findAppBundle() : null;

  if (explicitSrc) {
    return !exists(path.join(stripSrc(explicitSrc), "runtime")) && bundle
      ? macAppLayout(bundle, explicitSrc)
      : checkoutLayout(explicitSrc);
  }

  if (bundle) {
    const src = macAppSrcCandidates(bundle).find((s) => exists(path.join(s, "HeadlessWrapper.lua")));
    if (src) return macAppLayout(bundle, src);
  }

  // Windows: the PoE2 installer puts the engine data (TreeData, Data,
  // GameVersions.lua) straight into %APPDATA%. It has no HeadlessWrapper.lua,
  // so the Lua bridge still needs a checkout, but XML-mode tree analysis works.
  const installed = windowsPoE2Install();
  if (installed) return checkoutLayout(installed);

  return checkoutLayout(path.join(os.homedir(), "Projects", "PathOfBuilding", "src"));
}

/** The PoB this server is configured to use: POB_PATH, else the installed app. */
export const resolveConfiguredPoBLayout = (): PoBLayout =>
  resolvePoBLayout(process.env.POB_PATH || process.env.POB_FORK_PATH);

const POE2_FOLDER = "Path of Building (PoE2)";

function windowsPoE2Install(): string | null {
  if (process.platform !== "win32" || !process.env.APPDATA) return null;
  const dir = path.join(process.env.APPDATA, "Path of Building Community (PoE2)");
  return exists(path.join(dir, "TreeData")) ? dir : null;
}

/**
 * PoE2's PoB writes builds to "<Documents>\Path of Building (PoE2)\Builds".
 * Documents is often redirected into OneDrive and its folder name is
 * localized there (e.g. "Документы"), so look one level under the home and
 * OneDrive roots for any folder that holds a PoE2 builds directory.
 */
function windowsPoE2BuildsDirectory(): string | null {
  const roots = [os.homedir(), process.env.OneDrive, process.env.OneDriveConsumer].filter(Boolean) as string[];
  for (const root of roots) {
    let children: string[] = [];
    try {
      children = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    for (const child of children) {
      const builds = path.join(root, child, POE2_FOLDER, "Builds");
      if (exists(builds)) return builds;
    }
  }
  return null;
}

/** Where the installed PoB actually writes builds. */
export function defaultBuildsDirectory(): string {
  const home = os.homedir();
  if (process.platform === "win32") {
    return windowsPoE2BuildsDirectory() ?? path.join(home, "Documents", POE2_FOLDER, "Builds");
  }
  if (process.platform !== "darwin") {
    return path.join(home, "Documents", POE2_FOLDER, "Builds");
  }
  // current port uses Application Support; the older Qt port used ~/Path of Building
  const appSupport = path.join(home, "Library", "Application Support", "Path of Building", "Builds");
  const legacy = path.join(home, "Path of Building", "Builds");
  if (exists(appSupport)) return appSupport;
  return exists(legacy) ? legacy : appSupport;
}
