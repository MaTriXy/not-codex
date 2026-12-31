/** The demo project, agents and turns of the product pictures. All of it is made up. */

export type Step =
  | { readonly say: string }
  | { readonly think: string }
  | { readonly read: string }
  | { readonly search: string }
  | { readonly run: string; readonly output?: string }
  | { readonly write: string; readonly text: string }
  | { readonly plan: ReadonlyArray<string>; readonly done: number }
  | {
      readonly delegate: string;
      readonly task: string;
      readonly to: string;
      readonly model: string;
    }
  | { readonly ask: string }
  /** Time that seems to pass before the next step. */
  | { readonly minutes: number }
  | { readonly hold: true };

/** Ids of the ACP Registry. The demo agent runs in place of the real program. */
export const AGENTS = [
  { id: "codex-acp", name: "Codex", models: [["gpt-6.3-astra", "GPT-6.3 Astra"]] },
  {
    id: "claude-acp",
    name: "Claude Code",
    models: [
      ["claude-opus-5-6", "Claude Opus 5.6"],
      ["claude-sonnet-5-6", "Claude Sonnet 5.6"],
    ],
  },
  { id: "grok-build", name: "Grok Build", models: [["grok-4.6", "Grok 4.6"]] },
  { id: "opencode", name: "OpenCode", models: [["kimi-k3", "Kimi K3"]] },
  { id: "pi-acp", name: "Pi", models: [["gemini-4-carbon", "Gemini 4 Carbon"]] },
] as const satisfies ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly models: ReadonlyArray<readonly [id: string, name: string]>;
}>;

const TILE_SOURCE = `export interface TileId {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

const TILE_SERVER = "https://tiles.trailhead.example";

export async function loadTile({ x, y, zoom }: TileId): Promise<Blob> {
  const response = await fetch(\`\${TILE_SERVER}/\${zoom}/\${x}/\${y}.webp\`);
  if (!response.ok) throw new Error(\`Tile \${zoom}/\${x}/\${y} is not available.\`);
  return response.blob();
}
`;

const TRAIL_PAGE = `import { TrailMap } from "../map/TrailMap";
import type { Trail } from "../trails";

export function TrailPage({ trail }: { trail: Trail }) {
  return (
    <main>
      <h1>{trail.name}</h1>
      <p>
        {trail.distanceKm} km, {trail.climbM} m up
      </p>
      <TrailMap route={trail.route} />
    </main>
  );
}
`;

const GPX = `import { readFile } from "node:fs/promises";
import { join } from "node:path";

const EXPORTS = "/var/lib/trailhead/gpx";

export async function sendGpx(request: Request): Promise<Response> {
  const name = new URL(request.url).searchParams.get("file") ?? "";
  const gpx = await readFile(join(EXPORTS, name), "utf8");
  return new Response(gpx, { headers: { "content-type": "application/gpx+xml" } });
}
`;

export const GPX_FIXED = `import { readFile } from "node:fs/promises";
import { join } from "node:path";

const EXPORTS = "/var/lib/trailhead/gpx";
const FILE_NAME = /^[a-z0-9-]+\\.gpx$/;

export async function sendGpx(request: Request): Promise<Response> {
  const name = new URL(request.url).searchParams.get("file") ?? "";
  if (!FILE_NAME.test(name)) return new Response("Unknown export", { status: 404 });
  const gpx = await readFile(join(EXPORTS, name), "utf8");
  return new Response(gpx, { headers: { "content-type": "application/gpx+xml" } });
}
`;

export const PROJECT_FILES: Readonly<Record<string, string>> = {
  "README.md": "# Trailhead\n\nFind a hike, look at the route and take the map with you.\n",
  "package.json": `${JSON.stringify(
    {
      name: "trailhead",
      private: true,
      type: "module",
      scripts: { dev: "vite", test: "vitest run", build: "vite build" },
    },
    null,
    2,
  )}\n`,
  "public/favicon.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1f6f54"/><path d="M8 50 25 21l9 15 6-9 16 23z" fill="#fff"/><circle cx="46" cy="17" r="5" fill="#f6c453"/></svg>`,
  "src/map/tileSource.ts": TILE_SOURCE,
  "src/map/TrailMap.tsx": "export function TrailMap(_: { route: ReadonlyArray<unknown> }) {}\n",
  "src/map/mercator.ts": "export const tilesNear = (_: unknown, __: number) => [];\n",
  "src/pages/TrailPage.tsx": TRAIL_PAGE,
  "src/server/gpx.ts": GPX,
  "src/search/searchTrails.ts": "export const searchTrails = (_: string) => [];\n",
};

const OFFLINE_PLAN = [
  "Find where the map loads its tiles",
  "Keep tiles on the device",
  "Download the tiles around a route",
  "Add the button to the trail page",
  "Run the tests",
];

const offlineTurn: ReadonlyArray<Step> = [
  {
    think: "The map asks the tile server directly. A store between the two is the smallest change.",
  },
  { plan: OFFLINE_PLAN, done: 0 },
  { search: "loadTile" },
  { read: "src/map/tileSource.ts" },
  { read: "src/pages/TrailPage.tsx" },
  { minutes: 1 },
  { plan: OFFLINE_PLAN, done: 1 },
  {
    write: "src/map/tileStore.ts",
    text: `import type { TileId } from "./tileSource";

const STORE = "trail-tiles";
const LIMIT_BYTES = 250 * 1024 * 1024;

const keyOf = ({ x, y, zoom }: TileId) => \`/\${zoom}/\${x}/\${y}\`;

/** Null when this tile was never saved. */
export async function readTile(tile: TileId): Promise<Blob | null> {
  const store = await caches.open(STORE);
  const saved = await store.match(keyOf(tile));
  return saved ? saved.blob() : null;
}

export async function saveTile(tile: TileId, image: Blob): Promise<void> {
  const { usage = 0 } = await navigator.storage.estimate();
  if (usage + image.size > LIMIT_BYTES) throw new Error("Saved maps are full.");
  const store = await caches.open(STORE);
  await store.put(keyOf(tile), new Response(image));
}
`,
  },
  {
    write: "src/map/tileSource.ts",
    text: TILE_SOURCE.replace(
      "export interface",
      'import { readTile } from "./tileStore";\n\nexport interface',
    ).replace(
      "  const response = await fetch",
      "  const saved = await readTile({ x, y, zoom });\n  if (saved) return saved;\n  const response = await fetch",
    ),
  },
  { plan: OFFLINE_PLAN, done: 2 },
  { minutes: 2 },
  {
    write: "src/map/downloadTrail.ts",
    text: `import type { Point } from "../trails";
import { tilesAround } from "./tileMath";
import { loadTile } from "./tileSource";
import { saveTile } from "./tileStore";

const MARGIN_KM = 1;
const AVERAGE_TILE_BYTES = 18_000;

export const estimateBytes = (route: ReadonlyArray<Point>) =>
  tilesAround(route, MARGIN_KM).length * AVERAGE_TILE_BYTES;

export async function downloadTrail(
  route: ReadonlyArray<Point>,
  onProgress: (part: number) => void,
): Promise<void> {
  const tiles = tilesAround(route, MARGIN_KM);
  for (const [index, tile] of tiles.entries()) {
    await saveTile(tile, await loadTile(tile));
    onProgress((index + 1) / tiles.length);
  }
}
`,
  },
  {
    write: "src/map/tileMath.ts",
    text: `import type { Point } from "../trails";
import { tilesNear } from "./mercator";
import type { TileId } from "./tileSource";

export function tilesAround(route: ReadonlyArray<Point>, marginKm: number): TileId[] {
  const tiles = new Map<string, TileId>();
  for (const point of route) {
    for (const tile of tilesNear(point, marginKm)) {
      tiles.set(\`\${tile.zoom}/\${tile.x}/\${tile.y}\`, tile);
    }
  }
  return [...tiles.values()];
}
`,
  },
  { plan: OFFLINE_PLAN, done: 3 },
  { minutes: 1 },
  {
    write: "src/pages/TrailPage.tsx",
    text: TRAIL_PAGE.replace(
      'import { TrailMap } from "../map/TrailMap";',
      'import { SaveOfflineButton } from "../map/SaveOfflineButton";\nimport { TrailMap } from "../map/TrailMap";',
    ).replace("    </main>", "      <SaveOfflineButton route={trail.route} />\n    </main>"),
  },
  {
    write: "src/map/SaveOfflineButton.tsx",
    text: `import { useState } from "react";

import type { Point } from "../trails";
import { downloadTrail, estimateBytes } from "./downloadTrail";

export function SaveOfflineButton({ route }: { route: ReadonlyArray<Point> }) {
  const [progress, setProgress] = useState<number | null>(null);
  const megabytes = Math.ceil(estimateBytes(route) / 1_000_000);
  if (progress === 1) return <p>Saved on this phone</p>;
  return (
    <button disabled={progress !== null} onClick={() => downloadTrail(route, setProgress)}>
      {progress === null
        ? \`Save for offline (\${megabytes} MB)\`
        : \`Saving, \${Math.round(progress * 100)}%\`}
    </button>
  );
}
`,
  },
  { plan: OFFLINE_PLAN, done: 4 },
  { minutes: 1 },
  { run: "npm test", output: "Test Files  14 passed (14)\n     Tests  86 passed (86)" },
  { plan: OFFLINE_PLAN, done: 5 },
  {
    say: `Hikers can now save a trail and open its map without a signal.

- **Save for offline** is on the trail page. It shows the size before the download starts.
- The app keeps the tiles up to **1 km** on each side of the route.
- Saved maps can use **250 MB**. After that the app asks which trail to remove.

| Trail | Tiles | Size |
| --- | ---: | ---: |
| Lake loop, 8 km | 412 | 7 MB |
| Ridge traverse, 24 km | 1,310 | 24 MB |

All 86 tests pass. I tried both trails with the network off.`,
  },
];

const RELEASE_TURN: ReadonlyArray<Step> = [
  { read: "README.md" },
  { think: "Three parts do not depend on each other. Each can go to its own agent." },
  {
    delegate: "Slow pages",
    task: "Measure the trail page and the search on a slow phone. The limit is 1 second.",
    to: "codex",
    model: "gpt-6.3-astra",
  },
  {
    delegate: "Old trails",
    task: "Open trails that were saved with version 2 and report what breaks.",
    to: "opencode",
    model: "kimi-k3",
  },
  {
    delegate: "Release notes",
    task: "Write release notes from the changes since version 2.4.",
    to: "pi",
    model: "gemini-4-carbon",
  },
  { minutes: 2 },
  {
    say: `Three questions are open before version 2.5. They do not depend on each other, so I gave each one to its own agent.

| Question | Agent |
| --- | --- |
| Do all pages open in 1 second on a slow phone? | Codex |
| Do trails from version 2 still open? | OpenCode |
| What do we tell people about the changes? | Pi |

I will put the answers together when all three are ready.`,
  },
];

export const TURNS: ReadonlyArray<{ readonly match: string; readonly steps: ReadonlyArray<Step> }> =
  [
    { match: "Hikers lose the map", steps: offlineTurn },
    { match: "Plan version 2.5", steps: RELEASE_TURN },
    {
      match: "Measure the trail page",
      steps: [
        { plan: ["Build the app", "Measure the trail page", "Measure the search"], done: 0 },
        { run: "npm run build", output: "built in 3.1s" },
        { plan: ["Build the app", "Measure the trail page", "Measure the search"], done: 1 },
        { run: "npm run measure -- trail-page", output: "ready after 0.7 s" },
        { plan: ["Build the app", "Measure the trail page", "Measure the search"], done: 2 },
        {
          say: "The trail page opens in **0.7 seconds**, so it is inside the limit.\n\nThe search needs more time. It sorts all 9,200 trails before it shows the first one. I am measuring how much of the time that takes.",
        },
        { hold: true },
      ],
    },
    {
      match: "saved with version 2",
      steps: [
        { search: "readSavedTrail" },
        { run: "npm test -- savedTrails", output: "Tests  40 passed (40)" },
        {
          say: "All 40 old files open. I am looking at the distances now, because version 2 kept them in miles.",
        },
        { hold: true },
      ],
    },
    {
      match: "Write release notes",
      steps: [
        { run: "git log --oneline v2.4..HEAD" },
        { say: "I read 31 changes. Nine of them matter to hikers, and I am writing those down." },
        { hold: true },
      ],
    },
    {
      match: "The search feels slow",
      steps: [
        { search: "searchTrails" },
        { read: "src/search/searchTrails.ts" },
        { run: "npm run bench -- search", output: "1.8 s for 9,200 trails" },
        {
          say: "The search sorts every trail before it filters. I am changing the order, and I keep an index of the names.",
        },
        { minutes: 3 },
        { hold: true },
      ],
    },
    {
      match: "Move the map to the new renderer",
      steps: [
        { read: "package.json" },
        {
          say: "The new renderer needs one package update. It changes the lockfile, so I need your approval first.",
        },
        { ask: "npm install maplibre-gl@6" },
        { say: "Installed." },
      ],
    },
    {
      match: "GPX files start an hour late",
      steps: [
        { search: "parseTime" },
        { run: "npm test -- importGpx", output: "Tests  12 passed (12)" },
        {
          say: "Fixed. The import read times without a zone as local time. It now reads them as UTC, and a test covers both cases.",
        },
      ],
    },
    {
      match: "Find the most important open bug",
      steps: [
        { read: "src/pages/TrailPage.tsx" },
        { run: "npm test", output: "Tests  86 passed (86)" },
        {
          say: "The distance shows as `8.000000001 km` for some trails. I now round it to one decimal place and added a test.",
        },
      ],
    },
    {
      match: "Review the last change",
      steps: [
        { run: "git diff HEAD" },
        { run: "npm test", output: "Tests  87 passed (87)" },
        {
          say: "**Approved.** The distance is now rounded in one place, and the new test fails without the change.\n\n- Checked: trail page, search results and GPX export\n- Tests: 87 passed\n- Nothing else changed",
        },
      ],
    },
    {
      match: "security finding from an Open Kritt scan",
      steps: [
        { read: "src/server/gpx.ts" },
        { write: "src/server/gpx.ts", text: GPX_FIXED },
        { run: "npm test -- gpx", output: "Tests  9 passed (9)" },
        {
          say: "The finding is real. A file name such as `../../secrets.env` left the export folder. The route now accepts plain `.gpx` names only, and a test tries four bad names.",
        },
      ],
    },
    {
      match: "Read the issues that are new",
      steps: [
        {
          say: "Four new issues. One is urgent: **search returns nothing for names with accents**. I labelled the other three and answered one question.",
        },
      ],
    },
    {
      match: "Update the dependencies",
      steps: [
        { run: "npm outdated" },
        {
          say: "Six small updates, and all tests pass. I left the map renderer out, because its new major version needs a decision.",
        },
      ],
    },
    {
      match: "Run the test suite five times",
      steps: [
        { run: "npm test -- --retry=0" },
        { say: "All five runs passed. No flaky test today." },
      ],
    },
    {
      match: "Collect the merged changes",
      steps: [
        { run: "git log --oneline --since=1.week" },
        { say: "The draft has five entries. Two need a better title." },
      ],
    },
  ];

export const FALLBACK_TURN: ReadonlyArray<Step> = [{ say: "Done." }];

export const LOOP = `loopspec: "0.1"
id: fix-and-review
meta:
  name: Fix and review
pattern: react
state:
  store: journal
  vars:
    reviews: { type: int, init: 0 }
body:
  - id: fix
    kind: agent
    harness: not-codex
    prompt: Find the most important open bug and fix it. Add a test.
  - id: review
    kind: agent
    harness: not-codex
    prompt: Review the last change. Correct what is wrong.
    on_done: { incr: reviews }
terminate:
  signal: state-predicate
  until: "\${state.reviews >= 2}"
caps:
  max_iterations: 3
  budget: { tokens: 200000 }
  on_cap_exceeded: fail
schedule: { mode: manual }
`;

/** What the fake Open Kritt server finds. The first one is gone after the fix. */
export const FINDINGS = [
  {
    severity: "high",
    vulnerability_type: "path-traversal",
    file_path: "src/server/gpx.ts",
    line: 8,
    summary: "A file name in the address can leave the folder with GPX exports.",
    explanation:
      "sendGpx joins the file parameter to the export folder and does not check it. A name with ../ reads any file that the server can read.",
    trigger_flow: ["GET /gpx?file=", "join(EXPORTS, name)", "readFile()"],
    malicious_input_example: "../../../etc/passwd",
    malicious_actor: "a person without an account",
    postScriptAnswer: { severity: "high", cwe: "CWE-22", cvss: 7.5 },
    bountyRank: { rootBug: "file name is not checked" },
  },
  {
    severity: "medium",
    vulnerability_type: "missing-rate-limit",
    file_path: "src/search/searchTrails.ts",
    line: 14,
    summary: "One client can send searches without a limit.",
    explanation:
      "Each search reads the full list of trails. A client that repeats long searches can make the server slow for all other people.",
    trigger_flow: ["GET /search?q=", "searchTrails()", "sort of all trails"],
    malicious_input_example: "q=a, sent 500 times each second",
    malicious_actor: "a person without an account",
    postScriptAnswer: { severity: "medium", cwe: "CWE-770", cvss: 5.3 },
    bountyRank: { rootBug: "no limit for each client" },
  },
  {
    severity: "low",
    vulnerability_type: "verbose-error",
    file_path: "src/server/app.ts",
    line: 31,
    summary: "An error page shows folder names of the server.",
    explanation: "The error handler sends the message of the exception to the browser.",
    trigger_flow: ["any failed request", "onError()", "response body"],
    malicious_input_example: "GET /trails/%00",
    malicious_actor: "a person without an account",
    postScriptAnswer: { severity: "low", cwe: "CWE-209", cvss: 3.1 },
    bountyRank: { rootBug: "raw error text in the answer" },
  },
];
