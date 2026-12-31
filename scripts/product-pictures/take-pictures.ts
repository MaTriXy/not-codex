// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A host-side script.
/**
 * Takes the pictures for the website and the README, and needs a ready `demo-server.ts`.
 * Usage: `node scripts/product-pictures/take-pictures.ts /demo/folder [/folder/for/png]`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { chromium, type Page } from "playwright-core";
import sharp from "sharp";

import { LOOP } from "./demo.ts";

const repo = NodePath.resolve(import.meta.dirname, "../..");
const website = NodePath.join(repo, "apps/marketing/public");
const [folder, pngFolder] = process.argv.slice(2);
if (!folder || !NodePath.isAbsolute(folder)) throw new Error("Give the folder of the demo server.");
if (pngFolder && !NodePath.isAbsolute(pngFolder)) throw new Error("Give an absolute PNG folder.");

const demo = JSON.parse(NodeFS.readFileSync(NodePath.join(folder, "demo.json"), "utf8")) as {
  readonly origin: string;
  readonly home: string;
  readonly offline: string;
  readonly approval: string;
  readonly release: string;
};

interface Size {
  readonly width: number;
  readonly height: number;
}
const desktop: Size = { width: 1280, height: 840 };
const browser = await chromium.launch();
const about = await browser.newPage();
await about.goto(`${demo.origin}/.well-known/notcodex/environment`);
const { environmentId } = JSON.parse(await about.innerText("body")) as {
  readonly environmentId: string;
};
const threadPath = (id: string) => `/${environmentId}/${encodeURIComponent(id)}`;

/** Opens the app in a new browser that is paired with the demo server. */
async function openApp(colorScheme: "light" | "dark", viewport: Size, phone = false) {
  const { credential } = JSON.parse(
    NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.join(repo, "apps/server/dist/bin.mjs"),
        "auth",
        "pairing",
        "create",
        "--base-dir",
        demo.home,
        "--json",
      ],
      { encoding: "utf8", env: { HOME: demo.home, PATH: process.env.PATH, DO_NOT_TRACK: "1" } },
    ),
  ) as { readonly credential: string };
  const context = await browser.newContext({
    viewport,
    colorScheme,
    deviceScaleFactor: 2,
    locale: "en-US",
    timezoneId: "UTC",
    ...(phone ? { hasTouch: true, isMobile: true } : {}),
  });
  await context.addInitScript(() => {
    if (localStorage.getItem("notcodex:client-settings:v1")) return;
    localStorage.setItem(
      "notcodex:client-settings:v1",
      JSON.stringify({
        fontFamilySans: "Inter Variable",
        fontFamilyCode: "JetBrainsMono Nerd Font",
      }),
    );
  });
  const page = await context.newPage();
  await page.goto(`${demo.origin}/pair#token=${credential}`);
  await page.waitForURL((url) => !url.pathname.startsWith("/pair"));
  return page;
}

async function go(page: Page, path: string, size?: Size) {
  if (size) await page.setViewportSize(size);
  await page.goto(`${demo.origin}${path}`);
  // The pictures must show the finished page, with its icons and fonts.
  await page.waitForTimeout(3_000);
}

async function save(page: Page, name: string, clip?: Size & { x: number; y: number }) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  const png = await page.screenshot({
    animations: "disabled",
    caret: "hide",
    ...(clip && { clip }),
  });
  if (pngFolder) {
    NodeFS.mkdirSync(pngFolder, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(pngFolder, `${name}.png`), png);
  }
  return png;
}

async function publish(page: Page, name: string) {
  const png = await save(page, name);
  await sharp(png)
    .webp({ quality: 84, effort: 6, smartSubsample: true })
    .toFile(NodePath.join(website, "product", `${name}.webp`));
  console.log(name);
  return png;
}

async function showWorkingThreads(page: Page) {
  const heading = page.getByRole("button", { name: /^Working/ }).first();
  if ((await heading.getAttribute("aria-expanded")) !== "true") await heading.click();
}

async function toggleSidebar(page: Page) {
  await page.getByRole("button", { name: "Toggle main sidebar" }).first().click();
  await page.waitForTimeout(1_000);
}

// Light pictures for the light parts of the website
const light = await openApp("light", desktop);
await go(light, threadPath(demo.offline));
for (const title of ["Fix path-traversal", "Fix GPX start times"]) {
  // A thread that was seen shows its age. A new one shows "Done".
  await light.getByText(title).first().click();
  await light.waitForTimeout(1_500);
}
await go(light, threadPath(demo.offline));
await showWorkingThreads(light);
const workspace = await publish(light, "workspace");

await go(light, threadPath(demo.release));
await publish(light, "child-threads");
await go(light, threadPath(demo.approval));
await save(light, "approval");

await go(light, threadPath(demo.offline));
await light.getByText("Changes", { exact: true }).first().click();
await light.waitForTimeout(2_500);
await light.getByRole("button", { name: "Expand all files" }).click();
await toggleSidebar(light);
await light.setViewportSize({ width: 1120, height: 840 });
await light.waitForTimeout(1_500);
await publish(light, "repository-workflow");
await toggleSidebar(light);

await go(light, "/settings/providers", { width: 860, height: 760 });
await light.getByRole("button", { name: "Add provider" }).click();
await light.waitForTimeout(2_500);
await publish(light, "providers");
await go(light, "/settings/scheduled-tasks", { width: 940, height: 760 });
await publish(light, "scheduled-tasks");
await go(light, "/security", { width: 1080, height: 760 });
await toggleSidebar(light);
await light.setViewportSize({ width: 880, height: 700 });
await light.getByText("Findings: 2").click();
await light.waitForTimeout(2_000);
await publish(light, "security-scan");

// Dark pictures for the dark part about loops
const dark = await openApp("dark", desktop);
await go(dark, "/settings/agent-integrations", { width: 1080, height: 950 });
const editor = dark.getByRole("textbox", { name: "Loop", exact: true });
await editor.fill(LOOP);
await dark.getByRole("button", { name: "Check loop" }).click();
await dark.waitForTimeout(4_000);
// Show the loop from its first line down to the button that runs it.
await editor.evaluate((element) => {
  element.scrollTop = 0;
  element.style.scrollMarginTop = "195px";
  element.scrollIntoView({ block: "start" });
});
await publish(dark, "loopy-authoring");
await go(dark, "/integration-runs", { width: 1080, height: 760 });
await toggleSidebar(dark);
await dark.setViewportSize({ width: 880, height: 740 });
await dark.getByText("Fix and review", { exact: true }).last().click();
await dark.waitForTimeout(2_000);
await publish(dark, "loopy-run");
await dark.setViewportSize(desktop);
await toggleSidebar(dark);
await go(dark, threadPath(demo.offline));
await showWorkingThreads(dark);
await save(dark, "workspace-dark");

const phone = await openApp("light", { width: 390, height: 844 }, true);
await go(phone, threadPath(demo.approval));
await publish(phone, "mobile-run");
await toggleSidebar(phone);
await showWorkingThreads(phone);
await save(phone, "mobile-threads");

// The picture that other sites show beside a link to the website
const social = await browser.newPage({ viewport: { width: 1200, height: 630 } });
const logo = NodeFS.readFileSync(NodePath.join(website, "icon.png")).toString("base64");
const font = NodeFS.readFileSync(
  NodePath.join(
    repo,
    "apps/web/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  ),
).toString("base64");
await social.setContent(`<style>
  @font-face { font-family: Inter; font-weight: 100 900;
    src: url("data:font/woff2;base64,${font}") format("woff2"); }
  body { margin: 0; height: 630px; overflow: hidden; background: #f4f0e7; color: #181713;
    font-family: Inter, sans-serif; }
  header { display: flex; align-items: center; gap: 20px; padding: 40px 60px 0; }
  header img { width: 64px; height: 64px; border-radius: 14px; }
  h1 { margin: 0; font-size: 46px; font-weight: 600; letter-spacing: -0.04em; }
  p { margin: 0 0 0 auto; font-size: 25px; color: #716c61; }
  main { margin: 34px 60px 0; border: 8px solid #171813; border-radius: 20px; overflow: hidden; }
  main img { display: block; width: 100%; }
</style>
<header><img src="data:image/png;base64,${logo}" alt="" /><h1>Not Codex</h1>
<p>One workspace for your coding agents</p></header>
<main><img src="data:image/png;base64,${workspace.toString("base64")}" alt="" /></main>`);
await social.evaluate(() => document.fonts.ready.then(() => undefined));
await sharp(await social.screenshot())
  .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
  .toFile(NodePath.join(website, "social.jpg"));

await browser.close();
