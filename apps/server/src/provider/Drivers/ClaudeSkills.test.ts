import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";

import { discoverClaudeSkills } from "./ClaudeSkills.ts";

const encodeJson = Schema.encodeSync(Schema.UnknownFromJsonString);

const writeSkill = Effect.fn(function* (
  skillsDir: string,
  directoryName: string,
  contents: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skillDir = path.join(skillsDir, directoryName);
  yield* fs.makeDirectory(skillDir, { recursive: true });
  yield* fs.writeFileString(path.join(skillDir, "SKILL.md"), contents);
});

it.layer(NodeServices.layer)("discoverClaudeSkills", (it) => {
  it.effect("discovers user and project skills with frontmatter metadata", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const workspace = path.join(tempDir, "workspace");

      yield* writeSkill(
        path.join(configDir, "skills"),
        "codex-review",
        [
          "---",
          "name: codex-review",
          "description: Ask Codex for a review.",
          "---",
          "",
          "# Body",
        ].join("\n"),
      );
      yield* writeSkill(
        path.join(workspace, ".claude", "skills"),
        "deploy",
        ["---", "name: deploy", "description: Deploy the app.", "---", "", "# Deploy"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, workspace);

      assert.deepEqual(skills, [
        {
          name: "codex-review",
          path: path.join(configDir, "skills", "codex-review", "SKILL.md"),
          enabled: true,
          scope: "user",
          description: "Ask Codex for a review.",
        },
        {
          name: "deploy",
          path: path.join(workspace, ".claude", "skills", "deploy", "SKILL.md"),
          enabled: true,
          scope: "project",
          description: "Deploy the app.",
        },
      ]);
    }),
  );

  it.effect("discovers project skills from the workspace .agents directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const workspace = path.join(tempDir, "workspace");

      yield* writeSkill(
        path.join(workspace, ".agents", "skills"),
        "review",
        ["---", "name: review", "description: Review the changes.", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, workspace);

      assert.deepEqual(skills, [
        {
          name: "review",
          path: path.join(workspace, ".agents", "skills", "review", "SKILL.md"),
          enabled: true,
          scope: "project",
          description: "Review the changes.",
        },
      ]);
    }),
  );

  it.effect("prefers workspace .claude skills on three-way name collisions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const workspace = path.join(tempDir, "workspace");

      yield* writeSkill(
        path.join(configDir, "skills"),
        "deploy",
        ["---", "name: deploy", "description: User deploy.", "---"].join("\n"),
      );
      yield* writeSkill(
        path.join(workspace, ".agents", "skills"),
        "deploy",
        ["---", "name: deploy", "description: Agents deploy.", "---"].join("\n"),
      );
      yield* writeSkill(
        path.join(workspace, ".claude", "skills"),
        "deploy",
        ["---", "name: deploy", "description: Claude deploy.", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, workspace);

      assert.deepEqual(skills, [
        {
          name: "deploy",
          path: path.join(workspace, ".claude", "skills", "deploy", "SKILL.md"),
          enabled: true,
          scope: "project",
          description: "Claude deploy.",
        },
      ]);
    }),
  );

  it.effect("prefers workspace .agents skills over user skills on name collisions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const workspace = path.join(tempDir, "workspace");

      yield* writeSkill(
        path.join(configDir, "skills"),
        "deploy",
        ["---", "name: deploy", "description: User deploy.", "---"].join("\n"),
      );
      yield* writeSkill(
        path.join(workspace, ".agents", "skills"),
        "deploy",
        ["---", "name: deploy", "description: Agents deploy.", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, workspace);

      assert.deepEqual(skills, [
        {
          name: "deploy",
          path: path.join(workspace, ".agents", "skills", "deploy", "SKILL.md"),
          enabled: true,
          scope: "project",
          description: "Agents deploy.",
        },
      ]);
    }),
  );

  it.effect("prefers project skills over user skills on name collisions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const workspace = path.join(tempDir, "workspace");

      yield* writeSkill(
        path.join(configDir, "skills"),
        "deploy",
        ["---", "name: deploy", "description: User deploy.", "---"].join("\n"),
      );
      yield* writeSkill(
        path.join(workspace, ".claude", "skills"),
        "deploy",
        ["---", "name: deploy", "description: Project deploy.", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, workspace);

      assert.equal(skills.length, 1);
      assert.equal(skills[0]?.scope, "project");
      assert.equal(skills[0]?.description, "Project deploy.");
    }),
  );

  it.effect("falls back to the directory name and skips malformed frontmatter", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const skillsDir = path.join(configDir, "skills");

      yield* writeSkill(skillsDir, "no-frontmatter", "# Just a heading\n");
      yield* writeSkill(skillsDir, "broken-yaml", "---\nname: [unclosed\n---\n");
      // A stray file (not a directory with SKILL.md) must be skipped.
      yield* fs.makeDirectory(skillsDir, { recursive: true });
      yield* fs.writeFileString(path.join(skillsDir, "README.md"), "not a skill");

      const skills = yield* discoverClaudeSkills({ homePath: configDir }, undefined);

      // A skill with no frontmatter falls back to its directory name; a skill
      // whose frontmatter fails to parse is skipped entirely (Claude Code
      // won't load it either).
      assert.deepEqual(
        skills.map((skill) => skill.name),
        ["no-frontmatter"],
      );
      assert.equal(skills[0]?.description, undefined);
    }),
  );

  it.effect("honors CLAUDE_CONFIG_DIR from the environment when homePath is unset", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const environmentConfigDir = path.join(tempDir, "env-config");

      yield* writeSkill(
        path.join(environmentConfigDir, "skills"),
        "env-skill",
        ["---", "name: env-skill", "description: From env config dir.", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: "" }, undefined, {
        CLAUDE_CONFIG_DIR: environmentConfigDir,
      });

      assert.deepEqual(
        skills.map((skill) => skill.name),
        ["env-skill"],
      );

      // An explicit homePath wins over the environment variable, matching
      // makeClaudeEnvironment which overwrites CLAUDE_CONFIG_DIR for the CLI.
      const explicitHome = path.join(tempDir, "explicit-home");
      yield* writeSkill(
        path.join(explicitHome, "skills"),
        "explicit-skill",
        ["---", "name: explicit-skill", "---"].join("\n"),
      );
      const explicitSkills = yield* discoverClaudeSkills({ homePath: explicitHome }, undefined, {
        CLAUDE_CONFIG_DIR: environmentConfigDir,
      });
      assert.deepEqual(
        explicitSkills.map((skill) => skill.name),
        ["explicit-skill"],
      );
    }),
  );

  it.effect("resolves a relative CLAUDE_CONFIG_DIR against the workspace cwd", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const workspace = path.join(tempDir, "workspace");
      yield* fs.makeDirectory(workspace, { recursive: true });

      // The spawned CLI resolves a relative CLAUDE_CONFIG_DIR against its own
      // cwd (the workspace), so discovery must do the same.
      yield* writeSkill(
        path.join(workspace, "relative-config", "skills"),
        "relative-skill",
        ["---", "name: relative-skill", "---"].join("\n"),
      );

      const skills = yield* discoverClaudeSkills({ homePath: "" }, workspace, {
        CLAUDE_CONFIG_DIR: "relative-config",
      });

      assert.deepEqual(
        skills.map((skill) => skill.name),
        ["relative-skill"],
      );
      assert.equal(skills[0]?.scope, "user");
    }),
  );

  it.effect("returns an empty list when no skill roots exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });

      const skills = yield* discoverClaudeSkills(
        { homePath: path.join(tempDir, "missing-home") },
        path.join(tempDir, "missing-workspace"),
      );

      assert.deepEqual(skills, []);
    }),
  );
  it.effect("discovers unregistered plugins inside the personal skills directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const live = path.join(tempDir, "live");
      const plugin = path.join(configDir, "skills", "demo-wrapper");
      yield* writeSkill(live, "review", "---\ndescription: Review changes.\n---\n");
      yield* fs.makeDirectory(path.join(plugin, ".claude-plugin"), { recursive: true });
      yield* fs.writeFileString(
        path.join(plugin, ".claude-plugin", "plugin.json"),
        '{"name":"demo-tools"}',
      );
      yield* fs.makeDirectory(path.join(plugin, "skills"));
      yield* fs.symlink(path.join(live, "review"), path.join(plugin, "skills", "review"));

      const skills = yield* discoverClaudeSkills({ homePath: configDir });
      assert.deepEqual(
        skills.map(({ name, enabled, scope }) => ({ name, enabled, scope })),
        [{ name: "demo-tools:review", enabled: true, scope: "user" }],
      );
    }),
  );

  it.effect("adopts only the skills-directory plugins Claude loads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-claude-skills-" });
      const configDir = path.join(tempDir, "claude-home");
      const writePlugin = Effect.fn(function* (root: string, skill: string, manifest: string) {
        yield* writeSkill(path.join(root, "skills"), skill, "# Skill");
        yield* fs.makeDirectory(path.join(root, ".claude-plugin"));
        yield* fs.writeFileString(path.join(root, ".claude-plugin", "plugin.json"), manifest);
      });
      for (const [folder, manifest] of [
        ["default-off", '{"name":"default-off","defaultEnabled":false}'],
        ["invalid-default", '{"name":"invalid-default","defaultEnabled":"no"}'],
        ["opted-in", '{"name":"opted-in","defaultEnabled":false}'],
        ["root-skill", '{"name":"rooted","skills":["./"]}'],
        ["taken", '{"name":"taken"}'],
        ["turned-off", '{"name":"turned-off"}'],
        ["unnamed", "{}"],
      ] as const) {
        yield* writePlugin(path.join(configDir, "skills", folder), "review", manifest);
      }
      yield* writeSkill(path.join(configDir, "skills"), "root-skill", "# Root");
      const installPath = path.join(tempDir, "installed");
      yield* writePlugin(installPath, "installed", '{"name":"taken"}');
      yield* fs.makeDirectory(path.join(configDir, "plugins"));
      yield* fs.writeFileString(
        path.join(configDir, "plugins", "installed_plugins.json"),
        encodeJson({ plugins: { "taken@shop": [{ scope: "user", installPath }] } }),
      );
      yield* fs.writeFileString(
        path.join(configDir, "settings.json"),
        encodeJson({
          enabledPlugins: {
            "opted-in@skills-dir": true,
            "taken@shop": true,
            "turned-off@skills-dir": false,
          },
        }),
      );
      const programFiles = path.join(tempDir, "program-files");
      const managedDir = path.join(programFiles, "ClaudeCode");
      yield* fs.makeDirectory(managedDir, { recursive: true });
      const namesUnder = Effect.fn(function* (managed: unknown) {
        yield* fs.writeFileString(
          path.join(managedDir, "managed-settings.json"),
          encodeJson(managed),
        );
        const skills = yield* discoverClaudeSkills({ homePath: configDir }, undefined, {
          ProgramFiles: programFiles,
        }).pipe(Effect.provideService(HostProcessPlatform, "win32"));
        return skills.map((skill) => skill.name);
      });

      const adopted = ["opted-in:review", "root-skill", "rooted:review", "taken:installed"];
      for (const managed of [
        {},
        { strictPluginOnlyCustomization: [] },
        { strictKnownMarketplaces: [{ source: "skills-dir" }] },
      ]) {
        assert.deepEqual(yield* namesUnder(managed), adopted, encodeJson(managed));
      }
      for (const managed of [
        { strictPluginOnlyCustomization: ["hooks"] },
        { strictPluginOnlyCustomization: true },
        { strictKnownMarketplaces: [] },
        { blockedMarketplaces: [{ source: "skills-dir" }] },
      ]) {
        assert.deepEqual(
          yield* namesUnder(managed),
          ["root-skill", "taken:installed"],
          encodeJson(managed),
        );
      }
      assert.deepEqual(yield* namesUnder({ enabledPlugins: { "rooted@shop": false } }), [
        "opted-in:review",
        "root-skill",
        "taken:installed",
      ]);
    }),
  );

  it.effect("resolves inline and project-relative --settings below managed plugin policy", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-launch-" });
      const cwd = path.join(root, "project");
      const plugin = path.join(root, "skills", "tools");
      yield* writeSkill(path.join(plugin, "skills"), "review", "# Skill");
      yield* fs.makeDirectory(path.join(plugin, ".claude-plugin"));
      yield* fs.writeFileString(
        path.join(plugin, ".claude-plugin", "plugin.json"),
        encodeJson({ name: "tools", defaultEnabled: false }),
      );
      yield* fs.makeDirectory(cwd);
      const enable = encodeJson({ enabledPlugins: { "tools@skills-dir": true } });
      yield* fs.writeFileString(path.join(cwd, "launch settings.json"), enable);
      const names = Effect.fn(function* (launchArgs: string) {
        const skills = yield* discoverClaudeSkills({ homePath: root, launchArgs }, cwd, {
          ProgramFiles: root,
        }).pipe(Effect.provideService(HostProcessPlatform, "win32"));
        return skills.map((s) => s.name);
      });
      assert.deepEqual(yield* names("--settings 'launch settings.json'"), ["tools:review"]);
      assert.deepEqual(yield* names("--settings='" + enable + "'"), ["tools:review"]);
      assert.deepEqual(yield* names("--settings " + enable), ["tools:review"]);
      assert.deepEqual(yield* names("--settings '{invalid'"), []);
      assert.deepEqual(yield* names("--settings missing.json"), []);
      yield* fs.makeDirectory(path.join(root, "ClaudeCode"));
      yield* fs.writeFileString(
        path.join(root, "ClaudeCode", "managed-settings.json"),
        encodeJson({ enabledPlugins: { "tools@skills-dir": false } }),
      );
      assert.deepEqual(yield* names("--settings '" + enable + "'"), []);
    }),
  );

  it.effect("keeps project overrides and rejects plugin manifests that escape their install", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-plugin-skills-" });
      const plugin = path.join(root, "skills", "plugin");
      yield* fs.makeDirectory(path.join(plugin, ".claude-plugin"), { recursive: true });
      yield* fs.writeFileString(
        path.join(plugin, ".claude-plugin", "plugin.json"),
        encodeJson({ name: "test", skills: ["../outside", "./link", "./custom"] }),
      );
      yield* writeSkill(path.join(root, "skills", "outside"), "escape", "# Escape");
      yield* fs.symlink(path.join(root, "skills", "outside"), path.join(plugin, "link"));
      yield* writeSkill(path.join(plugin, "custom"), "custom-skill", "# Custom");
      yield* writeSkill(path.join(plugin, "skills"), "review", "# Review");
      yield* writeSkill(
        path.join(root, "project", ".claude", "skills"),
        "local",
        "---\nname: test:review\n---\n",
      );
      const skills = yield* discoverClaudeSkills({ homePath: root }, path.join(root, "project"));
      assert.deepEqual(
        skills.map((s) => [s.name, s.scope]),
        [
          ["test:custom-skill", "user"],
          ["test:review", "project"],
        ],
      );
    }),
  );
});
