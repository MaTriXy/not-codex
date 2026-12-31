import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const productDir = NodePath.join(root, "public", "product");

const budgets = new Map([
  ["workspace.webp", 220_000],
  ["providers.webp", 180_000],
  ["repository-workflow.webp", 220_000],
  ["child-threads.webp", 180_000],
  ["scheduled-tasks.webp", 180_000],
  ["loopy-authoring.webp", 180_000],
  ["loopy-run.webp", 180_000],
  ["security-scan.webp", 180_000],
  ["mobile-run.webp", 120_000],
]);

const requiredSourceText = [
  "Codex",
  "Claude Code",
  "Grok Build",
  "GitHub Copilot",
  "OpenCode",
  "Pi",
  "Scheduled tasks",
  "Monkey D. Loopy",
  "Open Kritt is a separate program under AGPL-3.0",
  "Signed packages and a hosted app are not available yet",
  "support@notcodex.bpro.dev",
  "privacy@notcodex.bpro.dev",
  "security@notcodex.bpro.dev",
  "not affiliated with, sponsored by, or endorsed by",
];

const forbiddenSourceText = [
  "Automations",
  "Illustration of the Not Codex workspace",
  "03 SESSIONS",
  "production-ready",
];

const failures = [];

async function assertBudget(file, limit) {
  const filePath = NodePath.join(productDir, file);
  const size = (await NodeFSP.stat(filePath)).size;
  if (size > limit) failures.push(`${file} is ${size} bytes; budget is ${limit} bytes.`);
}

const [
  indexSource,
  layoutSource,
  downloadSource,
  siteSource,
  siteScript,
  builtIndex,
  sitemap,
  productFiles,
] = await Promise.all([
  NodeFSP.readFile(NodePath.join(root, "src", "pages", "index.astro"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "src", "layouts", "Layout.astro"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "src", "pages", "download.astro"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "src", "lib", "site.ts"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "public", "site.js")),
  NodeFSP.readFile(NodePath.join(root, "dist", "index.html"), "utf8"),
  NodeFSP.readFile(NodePath.join(root, "dist", "sitemap.xml"), "utf8"),
  NodeFSP.readdir(productDir),
]);

const combinedSource = `${indexSource}\n${layoutSource}\n${siteSource}`;

for (const text of requiredSourceText) {
  if (!combinedSource.includes(text))
    failures.push(`Required marketing disclosure is missing: ${text}`);
}

for (const text of forbiddenSourceText) {
  if (combinedSource.includes(text))
    failures.push(`Forbidden placeholder or overclaim remains: ${text}`);
}

for (const [file, limit] of budgets) {
  if (!productFiles.includes(file)) failures.push(`Required product capture is missing: ${file}`);
  else await assertBudget(file, limit);

  if (!indexSource.includes(`/product/${file}`)) {
    failures.push(`Product capture is not referenced by the homepage: ${file}`);
  }
}

const socialPicture = NodePath.join(root, "public", "social.jpg");
if ((await NodeFSP.stat(socialPicture)).size > 200_000) failures.push("social.jpg is too large.");
if (!builtIndex.includes("/social.jpg"))
  failures.push("The page does not name its social picture.");

const duplicatePngs = productFiles.filter((file) => file.endsWith(".png"));
if (duplicatePngs.length > 0) {
  failures.push(`Unoptimized duplicate product captures remain: ${duplicatePngs.join(", ")}`);
}

if (siteScript.byteLength > 8_192) {
  failures.push(`site.js is ${siteScript.byteLength} bytes; budget is 8192 bytes.`);
}

if (
  !layoutSource.includes("--ink-on-dark:") ||
  !downloadSource.includes("color: var(--ink-on-dark)")
) {
  failures.push(
    "The download command block must use the dedicated light-on-dark foreground token.",
  );
}

for (const route of [
  "/#providers",
  "/#workflow",
  "/#scheduled-tasks",
  "/#loopy",
  "/#security-scans",
  "/#workspace",
  "/#trust",
  "/legal/",
  "/mobile/",
]) {
  if (!builtIndex.includes(route))
    failures.push(`Built homepage is missing required route: ${route}`);
}

// A folder page without the last slash costs each visitor a redirect.
for (const [, href] of `${builtIndex}${sitemap}`.matchAll(
  /(?:href="|bpro\.dev)(\/[a-z-]+)["<]/gu,
)) {
  failures.push(`Link needs a slash at the end: ${href}`);
}

for (const [, id] of builtIndex.matchAll(/href="\/#([a-z-]+)"/gu)) {
  if (!builtIndex.includes(`id="${id}"`)) failures.push(`Menu link has no section: #${id}`);
}

if (!builtIndex.includes("/product/workspace.webp")) {
  failures.push("Built homepage does not contain the primary product capture.");
}

if (failures.length > 0) {
  console.error("Marketing verification failed:\n");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log(
    `Marketing verification passed (${budgets.size} product captures, ${siteScript.byteLength} B JavaScript).`,
  );
}
