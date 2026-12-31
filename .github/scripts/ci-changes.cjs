// Unknown paths run every job; recognized packages pull in their dependents.
// scripts/check-changed.ts shares these decisions so local checks match CI.
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");

const INERT = [
  /^docs\//,
  /^\.(agents|cursor|vscode|devcontainer|macroscope|repos)\//,
  /^[^/]+\.md$/,
  /^LICENSE$/,
];

// Shared test setup and vendored mobile dependencies affect every package.
const RUNS_EVERYTHING = [
  /^packages\/shared\/src\/(HostProcess|testing\/(longTempDir|providerEnv|gitEnv|gitRepositoryEnv))\.ts$/,
  /^apps\/mobile\/deps\//,
];

// Includes cross-package reads absent from package.json dependencies.
const EXTRA_OWNERS = [
  // Vite configs and tsconfigs of these apps import scripts/lib directly.
  [/^scripts\/lib\//, ["@notcodex/desktop", "@notcodex/mobile", "@notcodex/web", "notcodex"]],
  // scripts/build-desktop-artifact.ts reads the GNOME extension manifest.
  [/^apps\/desktop\/gnome-extension\//, ["@notcodex/scripts"]],
  [/^native\/browser-secret\//, ["@notcodex/desktop"]],
  [/^native\/kde-snap-shot\//, ["@notcodex/desktop"]],
  [/^native\/mac-modifier-pair\//, ["@notcodex/desktop"]],
  [/^native\/libghostty-vt\//, ["@notcodex/web", "@notcodex/mobile-nitro"]],
  // apps/server/src/cloud/ConnectReachability.test.ts checks the guide's headings.
  [/^docs\/user\/notcodex-connect-troubleshooting\.md$/, ["notcodex"]],
  // apps/mobile-nitro imports/bundles/symlinks shared catalogs, assets, browser streams, and native sources from apps/mobile.
  [/^apps\/mobile\/gt\.config\.json$/, ["@notcodex/mobile-nitro"]],
  [/^apps\/mobile\/src\/i18n\/translations\//, ["@notcodex/mobile-nitro"]],
  [/^apps\/mobile\/assets\//, ["@notcodex/mobile-nitro"]],
  [
    /^apps\/mobile\/src\/features\/(browser\/preview-stream|devices\/device-stream)\.browser\.ts$/,
    ["@notcodex/mobile-nitro"],
  ],
  [/^apps\/mobile\/modules\/(notcodex-highlights|notcodex-terminal)\//, ["@notcodex/mobile-nitro"]],
  [
    /^apps\/mobile\/modules\/notcodex-preview-tunnel\/ios\/NotCodexSocksListener\.swift$/,
    ["@notcodex/mobile-nitro"],
  ],
  [
    /^apps\/mobile\/modules\/notcodex-native-controls\/android\/src\/main\/java\/com\/notcodex\/media\//,
    ["@notcodex/mobile-nitro"],
  ],
];
const RUST = /^native\/(resource-monitor|kde-snap-shot|hyprland-snap-shot)\//;

// These tests read other packages without declaring dependencies.
const TEST_ONLY_DEPS = {
  // Evals import the server's source to test its real model-facing text, and each client's search
  // order to test where results land.
  "@notcodex/evals": [
    "notcodex",
    "@notcodex/client-runtime",
    "@notcodex/mobile",
    "@notcodex/mobile-nitro",
    "@notcodex/web",
  ],
  "@notcodex/provider-pi": ["@notcodex/client-runtime"],
  "@notcodex/scripts": [
    "@notcodex/desktop",
    "@notcodex/mobile",
    "@notcodex/web",
    "notcodex",
    "@notcodex/provider-cursor",
  ],
};
// The server bundles the web build without importing it.
const BUILD_ONLY_DEPS = { notcodex: ["@notcodex/web"] };

const MOBILE_NATIVE =
  /^apps\/mobile\/.*\.(swift|kt|kts)$|^apps\/mobile\/(\.swiftlint\.yml|detekt\.yml|\.editorconfig|Brewfile)$|^scripts\/mobile-native-static-check\.ts$|^package\.json$|^\.github\/workflows\/ci\.yml$|^\.github\/scripts\/ci-changes\.cjs$|^\.github\/actions\/ci-changes\//s;

// Startup, migration, settlement, and sidebar paths that decide whether an upgraded user's
// threads show after launch. Build runs scripts/smoke-desktop-app.ts for them, so they do not
// first fail in the release launch check.
const DESKTOP_LAUNCH = [
  /^apps\/desktop\/src\/((main|boot|compileCache|serverCompileCache)\.ts$|(app|backend|window)\/)/,
  /^apps\/desktop\/src\/electron\/(ElectronApp|ElectronProtocol|ElectronWindow)\.ts$/,
  /^apps\/web\/src\/((main|AppRoot|appInit)\.tsx|(bootstrap|router)\.ts)$/,
  /^apps\/web\/src\/.*sidebar/is,
  /^apps\/server\/src\/(bin|binMain|server|serverRuntimeStartup)\.ts$/,
  /^apps\/server\/src\/persistence\/Migrations/,
  /^apps\/server\/src\/orchestration-v2\/((ThreadSettlementService|ProjectionStore)\.ts$|legacy\/)/,
  /^packages\/contracts\/src\/settings\.ts$/,
  /^scripts\/(smoke-desktop-app\.ts|fixtures\/desktop-launch\/)/,
];

// The vendored terminal library, and what builds it or checks it.
const GHOSTTY =
  /^native\/libghostty-vt\/|^packages\/terminal-ghostty\/src\/vendor\/|^apps\/mobile\/modules\/notcodex-terminal\/(Vendor|scripts|android\/src\/main\/jniLibs)\/|^apps\/web\/scripts\/(build-libghostty-wasm\.sh|ghostty-write-pty\.zig)$|^\.github\/scripts\/ghostty-binaries\.sh$/;

const OWN_TEST_JOB = new Set(["notcodex", "@notcodex/web", "@notcodex/monorepo"]);
// Packages whose `test` task lives in vite.config.ts (for Vite+ caching) rather than package.json scripts.
const VITE_TASK_TEST_PACKAGES = new Set([
  "@notcodex/client-runtime",
  "@notcodex/contracts",
  "@notcodex/desktop",
  "@notcodex/evals",
  "@notcodex/issue-tracker-jira",
  "@notcodex/issue-tracker-linear",
  "@notcodex/marketing",
  "@notcodex/mobile",
  "@notcodex/oxlint-plugin-notcodex",
  "@notcodex/provider-acp",
  "@notcodex/provider-acp-registry",
  "@notcodex/provider-copilot",
  "@notcodex/provider-core",
  "@notcodex/provider-cursor",
  "@notcodex/provider-fx",
  "@notcodex/provider-kiro",
  "@notcodex/provider-muse",
  "@notcodex/provider-opencode",
  "@notcodex/provider-pi",
  "@notcodex/provider-testing",
  "@notcodex/secret-provider-core",
  "@notcodex/secret-provider-onepassword",
  "@notcodex/shared",
  "@notcodex/source-control-azure-devops",
  "@notcodex/source-control-bitbucket",
  "@notcodex/source-control-bitbucket-data-center",
  "@notcodex/source-control-core",
  "@notcodex/source-control-cursor-origin",
  "@notcodex/source-control-forgejo",
  "@notcodex/source-control-gitcafe",
  "@notcodex/source-control-github",
  "@notcodex/source-control-gitlab",
  "@notcodex/source-control-tanstack-source",
  "@notcodex/ssh",
  "@notcodex/tailscale",
  "@notcodex/task-cache",
  "effect-acp",
  "effect-codex-app-server",
  "notcodex-relay",
]);

function readWorkspace() {
  const patterns = [];
  let inPackages = false;
  for (const line of fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8").split("\n")) {
    if (/^\S/.test(line)) inPackages = line.startsWith("packages:");
    const entry = inPackages && line.match(/^\s+-\s+["']?([^"'\s]+)/);
    if (entry) patterns.push(entry[1]);
  }

  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);
    return fs.readdirSync(path.join(root, parent)).map((name) => `${parent}/${name}`);
  });

  const packages = [];
  for (const dir of dirs) {
    const manifestPath = path.join(root, dir, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const deps = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    packages.push({
      name: manifest.name,
      dir,
      hasTest: Boolean(manifest.scripts?.test) || VITE_TASK_TEST_PACKAGES.has(manifest.name),
      deps: Object.keys(deps).filter(
        (dep) =>
          String(deps[dep]).startsWith("workspace:") &&
          !BUILD_ONLY_DEPS[manifest.name]?.includes(dep),
      ),
    });
  }
  return packages;
}

// [] means inert; null means unknown and requires every job.
function ownersOf(file, roots) {
  const extra = EXTRA_OWNERS.flatMap(([pattern, names]) => (pattern.test(file) ? names : []));
  if (INERT.some((pattern) => pattern.test(file))) return extra;
  // A manifest can change dependencies or versions other packages read.
  if (path.posix.basename(file) === "package.json") return null;
  if (RUNS_EVERYTHING.some((pattern) => pattern.test(file))) return null;
  // scripts/build-desktop-artifact.test.ts reads the crates' sources.
  if (RUST.test(file)) return ["@notcodex/scripts", ...extra];

  let end = file.lastIndexOf("/");
  while (end > 0) {
    const owner = roots.get(file.slice(0, end));
    if (owner) return [owner.name, ...extra];
    end = file.lastIndexOf("/", end - 1);
  }
  return extra.length > 0 ? extra : null;
}

function decide(files, packages, full) {
  const all = new Set(packages.map((pkg) => pkg.name));
  const roots = new Map(packages.map((pkg) => [pkg.dir, pkg]));
  let affected = new Set();
  let everything = full || files === null;
  let rust = false;

  for (const file of files ?? []) {
    if (RUST.test(file)) rust = true;
    const owners = ownersOf(file, roots);
    if (owners === null) {
      everything = true;
      console.error(`Runs everything: ${file}`);
    } else {
      for (const owner of owners) affected.add(owner);
    }
  }

  // Release smoke reads scripts/ itself, not what the scripts tests read.
  let scriptsChanged = everything;
  if (everything) {
    affected = all;
  } else {
    let grew = true;
    while (grew) {
      grew = false;
      for (const pkg of packages) {
        if (!affected.has(pkg.name) && pkg.deps.some((dep) => affected.has(dep))) {
          affected.add(pkg.name);
          grew = true;
        }
      }
    }
    scriptsChanged = affected.has("@notcodex/scripts");
    for (const [name, deps] of Object.entries(TEST_ONLY_DEPS)) {
      if (deps.some((dep) => affected.has(dep))) affected.add(name);
    }
  }

  const tested = packages.filter(
    (pkg) => pkg.hasTest && !OWN_TEST_JOB.has(pkg.name) && affected.has(pkg.name),
  );
  const has = (name) => affected.has(name);
  const desktopLaunch =
    everything ||
    files.some(
      (file) => !/\.test\.tsx?$/.test(file) && DESKTOP_LAUNCH.some((pattern) => pattern.test(file)),
    );

  return {
    affected: [...affected].sort(),
    outputs: {
      build: has("@notcodex/desktop") || has("notcodex") || has("@notcodex/web") || desktopLaunch,
      desktop_launch: desktopLaunch,
      test: tested.length > 0,
      // Empty means every package the Test job covers.
      test_packages: everything ? "" : tested.map((pkg) => pkg.name).join(" "),
      test_web: has("@notcodex/web"),
      test_server: has("notcodex"),
      rust: everything || rust,
      release_smoke: scriptsChanged,
      ghostty: files === null || files.some((file) => GHOSTTY.test(file)),
      mobile_native: files === null || files.some((file) => MOBILE_NATIVE.test(file)),
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const pathsIndex = args.indexOf("--paths");
  // NUL-separated (`git diff -z`): newline-separated output quotes unusual paths.
  const files =
    pathsIndex === -1
      ? null
      : fs
          .readFileSync(args[pathsIndex + 1], "utf8")
          .split("\0")
          .filter(Boolean);
  const { affected, outputs } = decide(files, readWorkspace(), args.includes("--full"));

  console.error(`Affected packages: ${affected.join(", ") || "none"}`);
  for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
}

module.exports = { readWorkspace, decide };

if (require.main === module) main();
